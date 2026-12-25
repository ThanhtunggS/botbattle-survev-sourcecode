#!/usr/bin/env bash
set -euo pipefail

# One-command installer & launcher for botbattle-survev-sourcecode
# Supports Ubuntu 20.04 / 22.04 / 24.04 / 26.04, Debian 12/13 (x86_64 & ARM64 / Oracle Cloud)

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

INSTALL_ONLY=0
if [ "${1:-}" = "--install-only" ]; then
  INSTALL_ONLY=1
fi

echo "=== [Survev Bot Battle Server] Kiểm tra & Cài đặt môi trường ==="

# 1. System base packages (curl, git, tar, xz-utils, ca-certificates)
install_sys_pkgs() {
  local need=()
  for bin_pkg in "curl:curl" "git:git" "xz:xz-utils" "tar:tar"; do
    local b="${bin_pkg%%:*}"
    local p="${bin_pkg##*:}"
    if ! command -v "$b" >/dev/null 2>&1; then
      need+=("$p")
    fi
  done
  if [ ${#need[@]} -eq 0 ]; then
    return 0
  fi
  if command -v apt-get >/dev/null 2>&1; then
    echo "[1/4] Cài đặt công cụ hệ thống: ${need[*]} ca-certificates..."
    if [ "$(id -u)" -eq 0 ]; then
      apt-get update -y && apt-get install -y "${need[@]}" ca-certificates
    elif command -v sudo >/dev/null 2>&1; then
      sudo apt-get update -y && sudo apt-get install -y "${need[@]}" ca-certificates
    else
      echo "Cảnh báo: Không có sudo/root để cài ${need[*]}. Vui lòng cài thủ công nếu thiếu."
    fi
  fi
}
install_sys_pkgs

# 2. Ensure Node.js >= 22.18 (auto-install official Node 22 LTS into ~/.local/node-v22 for x64 / arm64)
if [ -d "$HOME/.local/node-v22/bin" ]; then
  export PATH="$HOME/.local/node-v22/bin:$PATH"
fi

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local ver major minor
  ver="$(node -v | sed 's/^v//')"
  major="${ver%%.*}"
  minor="$(echo "$ver" | cut -d. -f2)"
  [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 18 ]; }
}

if ! node_ok; then
  ARCH_RAW="$(uname -m)"
  case "$ARCH_RAW" in
    x86_64|amd64) NODE_ARCH="x64" ;;
    aarch64|arm64) NODE_ARCH="arm64" ;;
    *) echo "Lỗi: Kiến trúc CPU không hỗ trợ: $ARCH_RAW"; exit 1 ;;
  esac
  echo "[2/4] Đang tải Node.js v22 LTS (linux-$NODE_ARCH) vào ~/.local/node-v22..."
  NODE_FILE="$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -oE "node-v22\.[0-9]+\.[0-9]+-linux-${NODE_ARCH}\.tar\.xz" | head -n 1)"
  if [ -z "$NODE_FILE" ]; then
    echo "Lỗi: Không tìm thấy bản tải Node.js v22 cho linux-$NODE_ARCH."
    exit 1
  fi
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  curl -fL "https://nodejs.org/dist/latest-v22.x/$NODE_FILE" -o "$TMP_DIR/$NODE_FILE"
  mkdir -p "$HOME/.local"
  rm -rf "$HOME/.local/node-v22"
  tar -xJf "$TMP_DIR/$NODE_FILE" -C "$TMP_DIR"
  mv "$TMP_DIR/${NODE_FILE%.tar.xz}" "$HOME/.local/node-v22"
  export PATH="$HOME/.local/node-v22/bin:$PATH"
  if [ -f "$HOME/.bashrc" ] && ! grep -q '\.local/node-v22/bin' "$HOME/.bashrc"; then
    echo 'export PATH="$HOME/.local/node-v22/bin:$PATH"' >> "$HOME/.bashrc"
  fi
fi
echo "[2/4] Node.js: $(node -v) ($(which node))"

# 3. Ensure pnpm@12
if ! command -v pnpm >/dev/null 2>&1; then
  echo "[3/4] Đang kích hoạt pnpm@12.23.0..."
  if command -v corepack >/dev/null 2>&1; then
    corepack enable 2>/dev/null || true
    corepack prepare pnpm@12.23.0 --activate || npm install -g pnpm@12.23.0
  else
    npm install -g pnpm@12.23.0
  fi
fi
echo "[3/4] pnpm: $(pnpm -v)"

# 4. Install dependencies & build server (+ optional web spectate client)
echo "[4/4] Cài thư viện và build Survev Bot Battle Server..."
pnpm install --no-frozen-lockfile
pnpm --dir server build
if [ ! -d "client/dist" ]; then
  echo "[4/4] Đang build Web Spectate Client (tùy chọn)..."
  pnpm --dir client build || echo "Cảnh báo: Bỏ qua build Web Spectate Client (Server API & Game vẫn chạy bình thường)."
fi

chmod +x "$ROOT_DIR/start_local_server.sh" "$ROOT_DIR/start_train_server.sh" "$ROOT_DIR/setup_and_run_linux.sh" 2>/dev/null || true

if [ "$INSTALL_ONLY" -eq 1 ]; then
  echo "=== Cài đặt hoàn tất! Chạy server bằng: ./setup_and_run_linux.sh (hoặc PUBLIC_HOST=<IP> node docker-entrypoint.mjs) ==="
  exit 0
fi

echo "=== Khởi chạy Survev Bot Battle Server (PUBLIC_HOST=${PUBLIC_HOST:-127.0.0.1}, API=:${API_PORT:-8000}, GAME=:${GAME_PORT:-8001}) ==="
exec node "$ROOT_DIR/docker-entrypoint.mjs"
