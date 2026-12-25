#!/usr/bin/env bash
set -euo pipefail
if [ -d "$HOME/.local/node-v22/bin" ]; then
  export PATH="$HOME/.local/node-v22/bin:$PATH"
fi
cd "$(dirname "$0")"
if [ ! -d "client/dist" ]; then
  echo "[Survev] Building web spectate client (client/dist)..."
  pnpm --dir client build || true
fi
exec pnpm run dev:server
