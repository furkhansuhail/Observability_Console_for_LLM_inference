#!/usr/bin/env python3
"""
mock_server.py — GPU-free stand-in for server.py.

Implements the SAME four endpoints with the SAME SSE event shapes as the real
vLLM server, but generates fake tokens on a timer instead of running a model.
This lets you develop and demo the entire React + Node stack on any laptop
with no GPU, no CUDA, and no model downloads.

    POST /v1/generate         Stream fake tokens as SSE (metadata/token/done).
    GET  /health              ready | swapping | failed, model state.
    GET  /metrics             Synthetic scheduler counters that move while
                              requests are in flight (running/waiting/KV%).
    POST /admin/load_model    Simulate a ~6s model swap in the background.

Run:
    pip install -r requirements.txt
    python mock_server.py            # serves on 0.0.0.0:8000

The contract here is intentionally identical to the real server so that the
Node BFF and React client need zero changes to switch between them — point
UPSTREAM_URL at the real server.py when you have a GPU.
"""

from __future__ import annotations

import asyncio
import json
import random
import time
import uuid
from contextlib import asynccontextmanager
from typing import AsyncGenerator, Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

MODELS = {
    "qwen": "Qwen/Qwen2.5-3B-Instruct (mock)",
    "mistral": "solidrust/Mistral-7B-Instruct-v0.3-AWQ (mock)",
}

LOREM = (
    "the quick brown fox jumps over the lazy dog while a curious cat observes "
    "from the windowsill and the afternoon light filters through the leaves "
    "casting long shadows across the worn wooden floor of the quiet study "
    "where ideas slowly take shape one token at a time until the thought is "
    "complete and the stream comes gracefully to its natural end".split()
)


class State:
    model_key: str = "qwen"
    started_at: float = time.time()
    swap_in_progress: bool = False
    swap_target: Optional[str] = None
    swap_started_at: Optional[float] = None
    swap_error: Optional[str] = None
    # live request accounting for synthetic /metrics
    active_requests: int = 0
    completed: int = 0
    tokens_total: int = 0


state = State()


class GenerateRequest(BaseModel):
    prompt: str
    max_tokens: int = Field(256, ge=1, le=4096)
    temperature: float = 0.7
    top_p: float = 0.9
    request_id: Optional[str] = None


class LoadModelRequest(BaseModel):
    model_key: str


@asynccontextmanager
async def lifespan(app: FastAPI):
    state.started_at = time.time()
    yield


app = FastAPI(lifespan=lifespan, title="Mock vLLM Server")


# ---- /health ---------------------------------------------------------------

@app.get("/health")
async def health():
    available = list(MODELS.keys())
    if state.swap_in_progress:
        elapsed = time.time() - (state.swap_started_at or time.time())
        return {
            "status": "swapping",
            "model_key": None,
            "model_repo": None,
            "uptime_seconds": 0.0,
            "available_models": available,
            "swap_target": state.swap_target,
            "swap_elapsed_seconds": round(elapsed, 1),
            "swap_error": state.swap_error,
        }
    if state.swap_error:
        return {
            "status": "failed",
            "model_key": None,
            "available_models": available,
            "swap_error": state.swap_error,
        }
    return {
        "status": "ready",
        "model_key": state.model_key,
        "model_repo": MODELS[state.model_key],
        "uptime_seconds": time.time() - state.started_at,
        "available_models": available,
        "swap_error": None,
    }


# ---- /metrics --------------------------------------------------------------

@app.get("/metrics")
async def metrics():
    # Synthetic scheduler stats. KV usage scales with active requests so the
    # scheduler timeline chart shows a believable ramp/drain on Case C.
    running = state.active_requests
    blocks_total = 4096
    usage = min(0.9, running * 0.18 + (0.04 if running else 0.0))
    blocks_used = int(usage * blocks_total)
    scheduler = (
        {
            "num_running_requests": running,
            "num_waiting_requests": max(0, running - 3),
            "gpu_blocks_total": blocks_total,
            "gpu_blocks_used": blocks_used,
            "gpu_blocks_free": blocks_total - blocks_used,
            "gpu_cache_usage_perc": round(usage * 100, 1),
            "block_size": 16,
            "step_counter": state.completed * 50 + running,
            "stats_age_seconds": 0.01,
            "prefix_cache_stats": None,
        }
        if True
        else {}
    )
    return {
        "model_key": state.model_key,
        "model_repo": MODELS[state.model_key],
        "uptime_seconds": time.time() - state.started_at,
        "requests_completed": state.completed,
        "requests_failed": 0,
        "tokens_generated_total": state.tokens_total,
        "throughput_tokens_per_sec_30s": round(random.uniform(40, 90), 2),
        "scheduler": scheduler,
    }


# ---- /admin/load_model -----------------------------------------------------

async def _perform_swap(target: str) -> None:
    try:
        await asyncio.sleep(6.0)  # pretend teardown + load
        state.model_key = target
        state.swap_error = None
    except Exception as e:  # pragma: no cover
        state.swap_error = f"{type(e).__name__}: {e}"
    finally:
        state.swap_in_progress = False
        state.swap_target = None
        state.swap_started_at = None


@app.post("/admin/load_model", status_code=202)
async def load_model(req: LoadModelRequest):
    if req.model_key not in MODELS:
        raise HTTPException(status_code=400, detail=f"Unknown model: {req.model_key}")
    if state.swap_in_progress:
        raise HTTPException(status_code=409, detail=f"Already swapping to {state.swap_target}")
    if state.model_key == req.model_key:
        return {"status": "already_loaded", "model_key": req.model_key}
    state.swap_in_progress = True
    state.swap_target = req.model_key
    state.swap_started_at = time.time()
    state.swap_error = None
    asyncio.create_task(_perform_swap(req.model_key))
    return {"status": "swap_started", "to": req.model_key, "estimated_seconds": 6}


# ---- /v1/generate (SSE) ----------------------------------------------------

def _sse(payload: dict) -> bytes:
    return f"data: {json.dumps(payload)}\n\n".encode("utf-8")


@app.post("/v1/generate")
async def generate(req: GenerateRequest):
    if state.swap_in_progress:
        raise HTTPException(status_code=503, detail=f"Engine is swapping to {state.swap_target}")

    request_id = req.request_id or str(uuid.uuid4())

    async def stream() -> AsyncGenerator[bytes, None]:
        state.active_requests += 1
        t_start = time.perf_counter()
        try:
            yield _sse({
                "type": "metadata",
                "request_id": request_id,
                "model_key": state.model_key,
                "server_received_at": time.time(),
            })

            # Simulate prefill latency: longer prompts take longer to first token.
            prefill = 0.12 + min(len(req.prompt) / 1600.0, 0.5)
            await asyncio.sleep(prefill)

            # Token budget: bounded by max_tokens but also a believable length.
            n = min(req.max_tokens, random.randint(40, 130))
            count = 0
            for i in range(n):
                word = LOREM[i % len(LOREM)]
                text = (word + " ")
                count += 1
                yield _sse({
                    "type": "token",
                    "request_id": request_id,
                    "text": text,
                    "token_count": count,
                })
                # Decode latency per token, with mild jitter.
                await asyncio.sleep(random.uniform(0.012, 0.035))

            duration = time.perf_counter() - t_start
            state.completed += 1
            state.tokens_total += count
            yield _sse({
                "type": "done",
                "request_id": request_id,
                "finish_reason": "length" if count >= n else "stop",
                "total_tokens": count,
                "duration_seconds": round(duration, 4),
            })
        finally:
            state.active_requests = max(0, state.active_requests - 1)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


if __name__ == "__main__":
    import uvicorn
    print("Mock vLLM server on http://0.0.0.0:8000 (no GPU required)")
    uvicorn.run(app, host="0.0.0.0", port=8000, log_level="info")
