# Distributed vLLM Inference — React + Node + FastAPI

A web rebuild of the Streamlit vLLM dashboard, restructured into a modern
three-tier stack:

```
  React (browser)  ──►  Node / Express BFF  ──►  Python FastAPI + vLLM (GPU)
     web/                     bff/                   server.py  (your GPU box)
                                                     mock_server/  (GPU-free dev)
```

Three prompts are fired **concurrently** against the inference server over
Server-Sent Events; tokens stream into three live columns; scheduler state
(`/metrics`) is polled throughout; and the batch is summarized with timing,
inter-token-latency, and scheduler-occupancy charts plus CSV export — the same
capabilities as the original Streamlit app.

## Why each tier exists

- **React frontend (`web/`)** — the user interface: status panel, model swap,
  case selector, sampling/telemetry controls, live token streaming, charts
  (recharts), and CSV export. Consumes the SSE stream in the browser via
  `fetch` + a `ReadableStream` reader (the POST `/v1/generate` endpoint can't
  use the browser's GET-only `EventSource`).
- **Node / Express BFF (`bff/`)** — sits in front of the Python server. It
  (a) adds **CORS** so the browser can talk to it (the FastAPI server has none),
  (b) **hides** the GPU box's address from the client, and (c) streams the SSE
  token stream straight through **unbuffered**, aborting the upstream
  generation if the browser disconnects. A natural seam for auth, rate
  limiting, and logging later.
- **Python FastAPI + vLLM** — the model-serving engine. This stays Python
  because vLLM is a Python/CUDA library with no JS equivalent. Use your real
  `server.py` on a GPU box, or the bundled **`mock_server/`** (no GPU, no CUDA,
  no model downloads) for development and demos. Both expose the identical
  endpoints and SSE event shapes, so the BFF and React need zero changes to
  switch between them.

## File structure

```
vllm-react-stack/
│
├── start.sh                 ◄── one-command launch  (macOS / Linux)
├── start.bat                ◄── one-command launch  (Windows)
├── README.md
├── .gitignore
│
├── mock_server/             TIER 3 (dev)  ·  Python · GPU-free inference stub
│   ├── mock_server.py            fake-token FastAPI server, same API as the
│   │                             real server.py (4 endpoints, same SSE shapes)
│   └── requirements.txt          fastapi, uvicorn  (no torch / no vllm)
│
├── bff/                     TIER 2  ·  Node / Express  ·  backend-for-frontend
│   ├── server.js                 CORS + URL hiding + unbuffered SSE proxy
│   ├── package.json
│   └── .env.example              UPSTREAM_URL, PORT, ALLOWED_ORIGINS
│
└── web/                     TIER 1  ·  React + Vite  ·  the dashboard UI
    ├── index.html
    ├── vite.config.js
    ├── package.json
    ├── .env.example              VITE_BFF_BASE
    └── src/
        ├── main.jsx              React entry point
        ├── App.jsx               top-level layout + shared settings state
        ├── styles.css            "lab instrument" dark console theme
        ├── api.js                fetch/SSE client + TTFT/ITL/throughput math
        │                         (browser port of inference_client.py)
        ├── poll.js               cancellable /metrics polling loop
        ├── cases.js              the three test cases (A / B / C)
        └── components/
            ├── Sidebar.jsx       status panel · model swap · sampling controls
            ├── SingleRun.jsx     concurrent run · live columns · batch analysis
            └── Charts.jsx        waterfall · inter-token latency · scheduler
```

Data flows top-to-bottom on request, bottom-to-top on response:

```
   Browser (web/, :5173)
        │  fetch / SSE
        ▼
   Node BFF (bff/, :8787)         ── adds CORS, hides upstream, streams SSE
        │  HTTP / SSE
        ▼
   FastAPI server (:8000)         ── mock_server.py  (dev, no GPU)
                                     or your server.py (real vLLM on a GPU box)
```

## Run it — the easy way (one command)

After installing **Python** and **Node.js 20 LTS** (see prerequisites below):

**macOS / Linux** — in a terminal at the project root:

```bash
chmod +x start.sh     # first time only
./start.sh
```

**Windows** — double-click **`start.bat`**, or run it from a terminal:

```bat
start.bat
```

The script installs any missing dependencies on first run, starts all three
services, and tells you when to open **http://localhost:5173**. On macOS/Linux,
press `Ctrl+C` once to stop everything; on Windows, close the three windows.

> First launch takes a minute while `npm install` runs. The status panel may
> briefly show "cannot reach server" while the Python server finishes booting —
> it flips to **READY** on its own within a few seconds.

## Prerequisites (one-time)

- **Python 3.9+** — check with `python --version` (or `python3 --version`).
- **Node.js 20 LTS** — from nodejs.org; check with `node --version`.

PyCharm alone is not enough: it runs the Python tier, but the BFF and frontend
are JavaScript and need Node.js. You can still run all three from PyCharm's
built-in Terminal panel once Node is installed.

## Run it — manually (GPU-free, three terminals)

```bash
# 1) Mock inference server  (terminal A)
cd mock_server
pip install -r requirements.txt
python mock_server.py                      # http://localhost:8000

# 2) Node BFF                (terminal B)
cd bff
npm install
cp .env.example .env                        # UPSTREAM_URL=http://127.0.0.1:8000
npm run dev                                 # http://localhost:8787

# 3) React frontend          (terminal C)
cd web
npm install
cp .env.example .env                        # VITE_BFF_BASE=http://localhost:8787/api
npm run dev                                 # http://localhost:5173
```

Open http://localhost:5173, confirm the status panel shows **READY**, pick a
case, and hit **Run**.

## Switching to the real GPU server

Point the BFF at your real server instead of the mock:

```bash
# terminal A — your existing server.py on the GPU box
python server.py --model qwen --host 0.0.0.0 --port 8000

# terminal B — BFF
UPSTREAM_URL=http://<gpu-box-ip>:8000 npm run dev
```

No frontend changes are needed. (If you ever want the browser to hit FastAPI
directly without the BFF, add `fastapi.middleware.cors.CORSMiddleware` to
`server.py` — but the BFF is the cleaner production pattern.)

## Layout

```
bff/          Node/Express backend-for-frontend (CORS + SSE proxy)
web/          React + Vite dashboard
  src/api.js          fetch/SSE client + derived-metric helpers
  src/poll.js         cancellable /metrics polling loop
  src/cases.js        the three test cases
  src/components/     Sidebar, SingleRun, Charts
mock_server/  GPU-free FastAPI server with identical endpoints + SSE shapes
```

## Notes / possible extensions

- The original Streamlit app also had a **Compare models** tab (run a case on
  both models with an automatic swap between phases). That isn't included here
  yet; the swap endpoint and per-batch analysis it needs are already wired up,
  so it's a straightforward addition on top of `SingleRun`.
- Timestamps in the client combine `performance.now()` with
  `performance.timeOrigin` to get wall-clock seconds, mirroring the Python
  client's `time.time()` so TTFT/ITL/throughput math matches.
```
