#!/usr/bin/env bash
set -e
export PATH="/home/tung/.local/node-v22/bin:$PATH"
cd "$(dirname "$0")"
exec pnpm run dev
