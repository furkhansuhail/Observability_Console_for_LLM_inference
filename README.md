# Distributed vLLM Inference — React + Node + FastAPI

A web rebuild of the original Streamlit vLLM dashboard, restructured into a
modern three-tier stack. Three prompts are fired **concurrently** at the
inference server over Server-Sent Events; tokens stream into three live
columns; scheduler state (`/metrics`) is polled throughout; and each batch is
summarized with timing, inter-token-latency, and scheduler-occupancy charts
plus CSV export.

```
  React (browser)  ──►  Node / Express BFF  ──►  Python FastAPI + vLLM
     web/                     bff/                 server/      (real, GPU)
                                                   mock_server/ (GPU-free dev)
```

---

## Contents

1. [Why each tier exists](#why-each-tier-exists)
2. [File structure](#file-structure)
3. [Prerequisites](#prerequisites-one-time)
4. [Run on a SINGLE machine](#run-on-a-single-machine) — laptop/PC, GPU-free demo
5. [Run on TWO machines](#run-on-two-machines) — CentOS GPU server + Windows client
6. [Troubleshooting](#troubleshooting)
7. [Notes](#notes--extensions)

---

## Why each tier exists

- **React frontend (`web/`)** — the UI: status panel, model swap, case selector,
  sampling/telemetry controls, live token streaming, charts, CSV export. Reads
  the SSE stream in the browser via `fetch` + a `ReadableStream` reader (the
  POST `/v1/generate` endpoint can't use the browser's GET-only `EventSource`).
- **Node / Express BFF (`bff/`)** — sits in front of the Python server and
  (a) adds **CORS** so the browser can call it (the FastAPI server has none),
  (b) **hides** the inference server's address from the client, and (c) streams
  the SSE token stream straight through **unbuffered**, aborting the upstream
  generation if the browser disconnects.
- **Python FastAPI + vLLM** — the model-serving engine, kept in Python because
  vLLM is a Python/CUDA library. Two interchangeable implementations:
  - `server/server.py` — the **real** vLLM server (needs a GPU).
  - `mock_server/mock_server.py` — a **GPU-free** stand-in that fakes tokens.

  Both expose the identical four endpoints and SSE event shapes, so the BFF and
  React need **zero changes** to switch between them.

---

## File structure

```
vllm-react-stack/
│
├── start.sh                 ◄── one-command launch  (macOS / Linux, single machine)
├── start.bat                ◄── one-command launch  (Windows, single machine)
├── README.md                this file
├── .gitignore
│
├── mock_server/             PYTHON · GPU-FREE inference stub (for single-machine dev/demo)
│   ├── mock_server.py            fake-token FastAPI server; same API + SSE shapes
│   └── requirements.txt          fastapi, uvicorn  (no torch / no vllm)
│
├── server/                  PYTHON · REAL inference server (runs on the GPU box)
│   ├── server.py                 FastAPI wrapper around vLLM AsyncLLMEngine
│   ├── requirements.txt          vllm, fastapi, uvicorn  (pulls in torch/CUDA)
│   ├── prefetch_models.py        one-time: download model weights to HF cache
│   └── smoke_test.py             verify the GPU + engine + model load
│
├── bff/                     NODE · backend-for-frontend (CORS + SSE proxy)
│   ├── server.js                 the proxy: CORS, URL hiding, unbuffered SSE
│   ├── package.json
│   ├── .env.example              UPSTREAM_URL, PORT, ALLOWED_ORIGINS
│   └── .env                      active config (copied from .env.example)
│
└── web/                     REACT + VITE · the dashboard UI
    ├── index.html
    ├── vite.config.js
    ├── package.json
    ├── .env.example              VITE_BFF_BASE
    ├── .env                      active config (copied from .env.example)
    └── src/
        ├── main.jsx              React entry point
        ├── App.jsx               top-level layout + shared settings state
        ├── styles.css            "lab instrument" dark console theme
        ├── api.js                fetch/SSE client + TTFT/ITL/throughput math
        ├── poll.js               cancellable /metrics polling loop
        ├── cases.js              the three test cases (A / B / C)
        └── components/
            ├── Sidebar.jsx       status panel · model swap · sampling controls
            ├── SingleRun.jsx     concurrent run · live columns · batch analysis
            └── Charts.jsx        waterfall · inter-token latency · scheduler
```

Request flows top→bottom, responses bottom→top:

```
   Browser (web/, :5173)
        │  fetch / SSE
        ▼
   Node BFF (bff/, :8787)        ── adds CORS, hides upstream, streams SSE through
        │  HTTP / SSE
        ▼
   FastAPI server (:8000)        ── mock_server.py  (no GPU)  OR  server/server.py (vLLM)
```

---

## Prerequisites (one-time)

Install these on whichever machine runs each tier:

| Tool            | Needed for            | Check command                        |
|-----------------|-----------------------|--------------------------------------|
| **Python 3.9+** | the server / mock     | `python --version` / `python3 --version` |
| **Node.js 20 LTS** | the BFF + React    | `node --version` and `npm --version` |

> PyCharm alone is **not** enough: it runs the Python tier, but the BFF and
> frontend are JavaScript and need Node.js installed. Once Node is installed you
> can run all tiers from PyCharm's built-in Terminal panel if you like.

---

## Run on a SINGLE machine

Everything runs on one computer against the **mock** server — no GPU required.
Perfect for development, demos, and screenshots.

### Option A — one command (recommended)

From the project root, after installing the prerequisites:

**macOS / Linux**
```bash
chmod +x start.sh      # first time only
./start.sh
```

**Windows**
```
start.bat
```
(or just double-click `start.bat` in the file explorer)

The script installs any missing dependencies on first run, launches all three
tiers, and tells you when to open **http://localhost:5173**.
Stop everything with `Ctrl+C` (macOS/Linux) or by closing the three windows
(Windows).

### Option B — manual, three terminals

Open three terminals at the project root.

```bash
# ── Terminal 1: mock inference server ──────────────────────────────
cd mock_server
pip install -r requirements.txt          # add --break-system-packages if pip complains
python mock_server.py                     # serves http://localhost:8000   (leave running)

# ── Terminal 2: Node BFF ───────────────────────────────────────────
cd bff
npm install
copy .env.example .env                     # Windows
# cp .env.example .env                     # macOS / Linux
npm run dev                                # serves http://localhost:8787   (leave running)

# ── Terminal 3: React frontend ─────────────────────────────────────
cd web
npm install
copy .env.example .env                     # Windows   (cp on macOS/Linux)
npm run dev                                # serves http://localhost:5173   (leave running)
```

Then open **http://localhost:5173**. The status panel should turn **READY**;
pick a case (A/B/C) and click **Run**.

For single-machine use the default `.env` files are already correct:
`bff/.env` → `UPSTREAM_URL=http://127.0.0.1:8000`,
`web/.env` → `VITE_BFF_BASE=http://localhost:8787/api`.

---

## Run on TWO machines

The intended production topology: the **CentOS box hosts the LLM** (it has the
GPU), and a **Windows PC is the client** (inputs + display). The BFF and React
both run on Windows, so there is **no CORS to configure on CentOS** — the only
network hop is the server-to-server Node→Python call, which is CORS-exempt.

```
   WINDOWS PC  (client)                          CENTOS BOX  (LLM host)
   ┌─────────────────────────────────┐           ┌──────────────────────┐
   │  Browser ──► React (:5173)       │           │                      │
   │                 │                │           │                      │
   │                 ▼                │  network  │                      │
   │           Node BFF (:8787) ──────┼──────────►│  server.py (:8000)   │
   │                                  │           │   real vLLM + GPU    │
   └─────────────────────────────────┘           └──────────────────────┘
```

### Step 1 — CentOS: install the real server (one time)

Copy the **`server/`** folder to the CentOS box, then:

```bash
cd server
pip install -r requirements.txt          # vllm + torch/CUDA — large, takes a while
python prefetch_models.py                # download model weights into the HF cache
python smoke_test.py                     # optional: confirm GPU + model load
```

Find the box's LAN IP (you'll need it on Windows):
```bash
hostname -I                              # e.g. 192.168.88.23   ← call this CENTOS_IP
```

Open the server port in the firewall:
```bash
sudo firewall-cmd --permanent --add-port=8000/tcp
sudo firewall-cmd --reload
```

### Step 2 — CentOS: start the server (every time)

```bash
cd server
python server.py --model qwen --host 0.0.0.0 --port 8000
```
`--host 0.0.0.0` is what makes it reachable from another machine. Leave running.

### Step 3 — Windows: configure the BFF to point at CentOS

Copy the **`bff/`** and **`web/`** folders to the Windows PC.
(You do **not** need `server/` or `mock_server/` on Windows.)

Edit **`bff/.env`** — change only `UPSTREAM_URL`:
```
PORT=8787
UPSTREAM_URL=http://CENTOS_IP:8000        # e.g. http://192.168.88.23:8000
ALLOWED_ORIGINS=http://localhost:5173
```

Leave **`web/.env`** as-is (the browser still talks to the local BFF):
```
VITE_BFF_BASE=http://localhost:8787/api
```

### Step 4 — Windows: start the client (two terminals)

```bat
REM ── Terminal 1: Node BFF ──
cd bff
npm install
npm run dev                              REM http://localhost:8787

REM ── Terminal 2: React frontend ──
cd web
npm install
npm run dev                              REM http://localhost:5173
```

Open **http://localhost:5173**. The status panel should show **READY** with
your real model name.

### Optional: run the BFF on CentOS instead

You can run `bff/` next to `server.py` on CentOS. Then open port **8787** on
CentOS (not 8000), set `web/.env` → `VITE_BFF_BASE=http://CENTOS_IP:8787/api`,
and add the Windows React origin to the BFF's `ALLOWED_ORIGINS`. It works, but
it's more to configure — BFF-on-Windows is the simpler default.

---

## Troubleshooting

**Status panel says "CANNOT REACH SERVER."**
The BFF can't reach the inference server. Single machine: is the mock/real
server terminal still running? Two machines: from the **Windows PC**, test the
network path directly:
```
curl http://CENTOS_IP:8000/health
```
- Returns JSON → path is fine; re-check `UPSTREAM_URL` in `bff/.env`.
- Times out / refused → check, in order: (1) firewall port 8000 open on CentOS
  (`firewall-cmd --list-ports`); (2) `server.py` running with `--host 0.0.0.0`;
  (3) both machines on the same network; (4) `CENTOS_IP` is correct.

**`npm: command not found` / `node: not recognized`.** Node.js isn't installed,
or the terminal predates the install. Install Node 20 LTS, open a fresh
terminal, re-check `node --version`.

**`pip install` error about an "externally managed environment."** Re-run with
`pip install -r requirements.txt --break-system-packages`.

**Port already in use (8000 / 8787 / 5173).** Another process holds the port.
Close it, or change the port (`PORT` in `bff/.env`; `server: { port }` in
`web/vite.config.js`; `--port` for the Python server).

**Status briefly red at startup, then READY.** Normal — the Python server boots
a few seconds slower than the JS tiers, and the dashboard polls health every 2s
and self-heals.

---

## Notes / extensions

- **Compare-models tab.** The original Streamlit app had a second tab that ran a
  case on both models with an automatic swap between phases. It isn't included
  yet; the swap endpoint and batch analysis it needs are already wired, so it's
  a clean addition on top of `SingleRun`.
- **Timing.** The client combines `performance.now()` with
  `performance.timeOrigin` for wall-clock seconds, mirroring the Python client's
  `time.time()` so the TTFT / ITL / throughput math matches the original.
- **Browser hitting FastAPI directly (no BFF).** Possible, but you'd then add
  `fastapi.middleware.cors.CORSMiddleware` to `server.py`. The BFF is the
  cleaner pattern and keeps the server CORS-free.
