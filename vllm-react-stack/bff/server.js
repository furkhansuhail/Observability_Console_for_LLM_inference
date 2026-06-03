/**
 * server.js — Node/Express backend-for-frontend (BFF) for the vLLM dashboard.
 *
 * Sits between the React app (browser) and the Python FastAPI vLLM server:
 *
 *     React (browser)  ->  Node BFF (this file)  ->  FastAPI / vLLM (GPU box)
 *
 * Why this layer exists:
 *   - CORS:        server.py has no CORS middleware, so the browser can't call
 *                  it directly. The BFF serves the React origin and talks to
 *                  the GPU box server-to-server, where CORS doesn't apply.
 *   - URL hiding:  the GPU box's address (UPSTREAM_URL) never reaches the
 *                  browser. The client only ever knows about the BFF.
 *   - Seam:        a natural place to later add auth, rate limiting, request
 *                  logging, or response caching without touching the engine.
 *
 * The one non-trivial endpoint is POST /api/generate: the upstream returns a
 * Server-Sent Events stream of tokens, and we must pipe that through to the
 * browser *unbuffered* so tokens appear live rather than all at once.
 */

import express from "express";
import cors from "cors";
import morgan from "morgan";

// ---- Config ---------------------------------------------------------------

const PORT = Number(process.env.PORT || 8787);
// The Python FastAPI vLLM server (server.py), or the mock_server for GPU-free dev.
const UPSTREAM_URL = (process.env.UPSTREAM_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
// Where the React dev server runs (Vite default). Comma-separate for multiple.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "http://localhost:5173")
  .split(",")
  .map((s) => s.trim());

const app = express();
app.use(morgan("dev"));
app.use(cors({ origin: ALLOWED_ORIGINS }));
app.use(express.json());

// ---- Helpers --------------------------------------------------------------

/**
 * Forward a simple JSON request to the upstream and relay status + body.
 * Used for /health, /metrics, /admin/load_model — anything that isn't SSE.
 */
async function proxyJson(req, res, { method, path, body }) {
  const upstream = `${UPSTREAM_URL}${path}`;
  try {
    const init = { method, headers: {} };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const r = await fetch(upstream, init);
    const text = await r.text();
    // Pass the upstream status through unchanged (e.g. 409 on a swap conflict,
    // 400 on an unknown model) so the client can react to it correctly.
    res.status(r.status);
    res.set("Content-Type", r.headers.get("content-type") || "application/json");
    res.send(text);
  } catch (err) {
    // Upstream unreachable (GPU box down / wrong URL). The dashboard treats
    // this exactly like server.py being offline.
    res.status(502).json({
      error: "bad_gateway",
      detail: `Cannot reach inference server at ${UPSTREAM_URL}: ${err.message}`,
    });
  }
}

// ---- Health / metrics (GET passthrough) -----------------------------------

app.get("/api/health", (req, res) =>
  proxyJson(req, res, { method: "GET", path: "/health" })
);

app.get("/api/metrics", (req, res) =>
  proxyJson(req, res, { method: "GET", path: "/metrics" })
);

// ---- Model swap (POST passthrough) ----------------------------------------

app.post("/api/load_model", (req, res) =>
  proxyJson(req, res, {
    method: "POST",
    path: "/admin/load_model",
    body: { model_key: req.body?.model_key },
  })
);

// ---- Generate (SSE streaming proxy) ---------------------------------------
//
// This is the heart of the BFF. We:
//   1. POST the prompt to upstream /v1/generate.
//   2. Set SSE response headers on OUR response to the browser.
//   3. Pump the upstream byte stream straight to the browser as it arrives.
//
// Critical detail: no buffering. We disable Nagle (res.flushHeaders) and write
// each chunk immediately, so a token produced on the GPU reaches the browser
// in the same tick. We also abort the upstream request if the browser
// disconnects, so a closed tab cancels the in-flight generation on the engine
// instead of letting it run to completion wastefully.

app.post("/api/generate", async (req, res) => {
  const controller = new AbortController();

  // If the browser hangs up (tab closed, navigated away), abort upstream.
  res.on("close", () => controller.abort());

  let upstream;
  try {
    upstream = await fetch(`${UPSTREAM_URL}/v1/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req.body),
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) return; // browser already gone
    res.status(502).json({
      error: "bad_gateway",
      detail: `Cannot reach inference server: ${err.message}`,
    });
    return;
  }

  // Upstream rejected before streaming (e.g. 503 while the engine is swapping).
  // Relay it as JSON so the client's retry logic can see the status code.
  if (!upstream.ok || !upstream.body) {
    const text = await upstream.text().catch(() => "");
    res.status(upstream.status || 502);
    res.set("Content-Type", upstream.headers.get("content-type") || "application/json");
    res.send(text || JSON.stringify({ error: `upstream status ${upstream.status}` }));
    return;
  }

  // Mirror the SSE headers to the browser and flush them immediately so the
  // EventSource-style reader on the client opens the stream without waiting.
  res.status(200);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no", // tell any nginx in front of us not to buffer
  });
  res.flushHeaders();

  // Pump bytes through verbatim. The upstream already frames events as
  // "data: {...}\n\n"; we don't parse or reshape them — the client does that.
  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value); // value is a Uint8Array chunk; write it as-is
    }
  } catch (err) {
    // Mid-stream upstream drop. Emit a synthetic SSE error event so the client
    // surfaces it the same way it would a server-sent error.
    if (!controller.signal.aborted) {
      res.write(
        `data: ${JSON.stringify({
          type: "error",
          message: `proxy stream error: ${err.message}`,
        })}\n\n`
      );
    }
  } finally {
    res.end();
  }
});

// ---- Misc -----------------------------------------------------------------

app.get("/api/_bff_health", (req, res) =>
  res.json({ status: "ok", upstream: UPSTREAM_URL })
);

app.listen(PORT, () => {
  console.log(`[bff] listening on http://localhost:${PORT}`);
  console.log(`[bff] proxying to upstream ${UPSTREAM_URL}`);
  console.log(`[bff] allowed origins: ${ALLOWED_ORIGINS.join(", ")}`);
});
