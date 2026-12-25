#!/usr/bin/env bash
# Lightweight Overnight Training Server for Survev AI
# - Runs compiled Node server (no tsx watch, no Vite dev server, no debug log flood)
# - Auto-restarts apiServer / gameServer if either exits unexpectedly
# - Keep using ./start_local_server.sh when you want interactive dev + Vite UI on :3000
set -euo pipefail

if [ -d "$HOME/.local/node-v22/bin" ]; then
    export PATH="$HOME/.local/node-v22/bin:$PATH"
fi
ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_DIR="$ROOT_DIR/server"

cd "$SERVER_DIR"

if [ ! -f "$SERVER_DIR/dist/index.js" ] || [ ! -f "$SERVER_DIR/dist/gameServer.js" ] || [ ! -f "$SERVER_DIR/dist/gameProcess.js" ] || [ "${REBUILD:-0}" = "1" ] || [ -n "$(find "$SERVER_DIR/src" "$SERVER_DIR/rolldown.config.ts" "$ROOT_DIR/config.ts" -newer "$SERVER_DIR/dist/gameServer.js" 2>/dev/null | head -n 1)" ]; then
    echo "[TrainServer] Building server production bundle..."
    pnpm run build
fi

export NODE_ENV=production
export SURVEV_DEBUG_LOGS="${SURVEV_DEBUG_LOGS:-0}"
NODE_HEAP_OPTS="--max-old-space-size=${SERVER_MAX_HEAP_MB:-1024}"

API_PID=""
GAME_PID=""

cleanup() {
    echo ""
    echo "[TrainServer] Stopping API & Game servers..."
    [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null || true
    [ -n "$GAME_PID" ] && kill "$GAME_PID" 2>/dev/null || true
    wait 2>/dev/null || true
    exit 0
}
trap cleanup INT TERM

run_supervised() {
    local label="$1"
    local entry="$2"
    while true; do
        echo "[TrainServer] Starting $label ($entry)..."
        node $NODE_HEAP_OPTS --expose-gc "$entry" || true
        echo "[TrainServer] $label exited — restarting in 2s..."
        sleep 2
    done
}

run_supervised "ApiServer" "dist/index.js" &
API_PID=$!

run_supervised "GameServer" "dist/gameServer.js" &
GAME_PID=$!

echo "[TrainServer] Running (API :8000, Game :8001, debugLogs=$SURVEV_DEBUG_LOGS). Press Ctrl+C to stop."
wait
