@echo off
REM ===========================================================================
REM  start.bat - Launch all three tiers on Windows with one double-click
REM  (or run "start.bat" from a terminal). Opens three separate windows so you
REM  can see each service's logs. Close a window to stop that service.
REM ===========================================================================

cd /d "%~dp0"

echo ==============================================
echo  vLLM React Stack - starting all three tiers
echo ==============================================
echo.
echo Opening three windows (mock server, BFF, React)...
echo Close any window to stop that service.
echo.

REM --- Tier 1: mock inference server (Python) ---
start "vLLM Mock Server (port 8000)" cmd /k "cd mock_server && pip install -r requirements.txt && python mock_server.py"

REM Give the server a moment before the BFF starts polling it.
timeout /t 3 /nobreak >nul

REM --- Tier 2: Node BFF ---
start "vLLM Node BFF (port 8787)" cmd /k "cd bff && (if not exist node_modules npm install) && npm run dev"

REM --- Tier 3: React frontend ---
start "vLLM React (port 5173)" cmd /k "cd web && (if not exist node_modules npm install) && npm run dev"

echo.
echo ==============================================
echo  All three windows launched.
echo  Open your browser to:  http://localhost:5173
echo ==============================================
echo.
echo (If python/pip is not found, install Python from python.org.)
echo (If npm is not found, install Node.js 20 LTS from nodejs.org.)
pause
