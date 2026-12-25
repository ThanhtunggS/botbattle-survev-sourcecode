#!/usr/bin/env bash
set -e
NODE_BIN="/home/tung/.local/node-v22/bin/node"
if [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="node"
fi
exec "$NODE_BIN" "$(cd "$(dirname "$0")" && pwd)/index.mjs" "$@"
