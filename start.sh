#!/usr/bin/env bash
#
# start.sh — Launch all three tiers (mock server, Node BFF, React) with one
# command on macOS / Linux. Installs dependencies on first run, then starts
# every service. Press Ctrl+C once to stop all three.
#
#   chmod +x start.sh      # one time, makes it executable
#   ./start.sh
#

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

# Pick the right python command.
PY=python3
command -v python3 >/dev/null 2>&1 || PY=python

echo "=============================================="
echo " vLLM React Stack — starting all three tiers"
echo "=============================================="

# ---- Install dependencies (only what's missing) --------------------------

echo "[setup] installing Python deps for mock server..."
if ! ( cd mock_server && pip install -q -r requirements.txt ) 2>/dev/null; then
  # Newer macOS/Linux mark the system Python as externally managed.
  ( cd mock_server && pip install -q -r requirements.txt --break-system-packages )
fi

if [ ! -d bff/node_modules ]; then
  echo "[setup] installing Node deps for BFF (first run)..."
  ( cd bff && npm install )
fi

if [ ! -d web/node_modules ]; then
  echo "[setup] installing Node deps for React (first run)..."
  ( cd web && npm install )
fi

# ---- Launch services -----------------------------------------------------

PIDS=()
cleanup() {
  echo
  echo "[stop] shutting down all services..."
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null; done
  exit 0
}
trap cleanup INT TERM

echo "[1/3] mock inference server  -> http://localhost:8000"
( cd mock_server && exec "$PY" mock_server.py ) & PIDS+=($!)

echo "[2/3] node BFF               -> http://localhost:8787"
( cd bff && exec npm run dev ) & PIDS+=($!)

echo "[3/3] react frontend         -> http://localhost:5173"
( cd web && exec npm run dev ) & PIDS+=($!)

echo
echo "=============================================="
echo " All services starting. Open:"
echo "   http://localhost:5173"
echo " Press Ctrl+C here to stop everything."
echo "=============================================="

wait
