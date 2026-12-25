# Survev Bot Battle Server (`botbattle-survev-sourcecode`)

Server chuyên dụng cho **Survev Bot Battle** — hỗ trợ **Đấu Hạng & Đấu Thường Commander Mode** (dàn trận 2 phút, Fog of War phía server theo ống ngắm, bo 15 phút), **Normal Battle 60 vs 60**, **Custom Battle 2–5 phe (tối đa 120 bot)**, bản đồ mở rộng `960×960`, không yêu cầu PostgreSQL hay cấu hình thủ công.

---

## Chạy Ngay 1-Click trên Windows

Chỉ cần **bấm đúp (double-click)** vào file:
- **`ChayServer_Windows.bat`**

Script tự động kiểm tra & cài **Node.js v22 LTS** (qua `winget` nếu thiếu), kích hoạt **pnpm**, chạy `pnpm install`, build `server` (+ Web Spectate `client`), tự tạo `survev-config.hjson` và chạy server ngay.

> **Host cho bạn bè qua mạng LAN / IP công khai (CMD):**
> ```bat
> set PUBLIC_HOST=<IP_HOAC_DOMAIN_CUA_BAN> && set FORCE_REWRITE_CONFIG=true && ChayServer_Windows.bat
> ```

---

## Chạy Ngay (Máy Đã Cài Sẵn — 1 Lệnh Linux)

- **Chỉ bật Server Local:**
```bash
PATH="$HOME/.local/node-v22/bin:$PATH" node docker-entrypoint.mjs
```
- **Bật Server Local + Mở Game cùng lúc** *(giả sử `survev-bot-battle` nằm cùng thư mục cha; tự tắt server khi đóng game)*:
```bash
(PATH="$HOME/.local/node-v22/bin:$PATH" node docker-entrypoint.mjs) & SRV_PID=$!; trap "kill $SRV_PID 2>/dev/null" EXIT; sleep 2 && ../survev-bot-battle/MoGame_Linux.sh
```

> Nếu vừa `git pull` cập nhật mã nguồn mới, chạy lại build + mở ngay bằng 1 lệnh:
> ```bash
> PATH="$HOME/.local/node-v22/bin:$PATH" bash -c 'pnpm --dir server build && pnpm --dir client build && node docker-entrypoint.mjs'
> ```
> Host cho bạn bè / VPS / Oracle Cloud (đổi IP công khai):
> ```bash
> PUBLIC_HOST=<IP_HOAC_DOMAIN_CUA_BAN> FORCE_REWRITE_CONFIG=true PATH="$HOME/.local/node-v22/bin:$PATH" node docker-entrypoint.mjs
> ```

---

## Cài đặt lần đầu (Máy Trắng Tinh — 1 Lệnh, Ubuntu 22 / 24 / 26 / Debian / Oracle ARM)

Không cần tự cài Node.js, pnpm hay PostgreSQL. Chạy đúng 1 lệnh này từ máy trắng tinh:

```bash
git clone <URL_REPO_CUA_BAN> botbattle-survev-sourcecode && cd botbattle-survev-sourcecode && chmod +x setup_and_run_linux.sh && ./setup_and_run_linux.sh
```

> Nếu đã clone sẵn repo rồi, chỉ cần chạy:
> ```bash
> cd botbattle-survev-sourcecode && chmod +x setup_and_run_linux.sh && ./setup_and_run_linux.sh
> ```

**Script tự động làm toàn bộ:**
1. Cài công cụ hệ thống còn thiếu (`curl`, `git`, `xz-utils`, `tar`, `ca-certificates`).
2. Tự tải **Node.js v22 LTS** (tự nhận diện `x86_64` hoặc `ARM64` Oracle Cloud) vào `~/.local/node-v22` nếu máy chưa có hoặc bản Node cũ.
3. Tự kích hoạt `pnpm`, cài toàn bộ thư viện (`pnpm install`) và build `server` (+ Web Spectate `client`).
4. Tự tạo `survev-config.hjson` chuẩn Bot Battle (tắt database, bật region `local`, sinh khóa bảo mật ngẫu nhiên) và khởi chạy đồng thời **API/Lobby (`:8000`) + GameServer (`:8001` & `9000–9015`) + Web Spectate (`:3000`)**.

- **Chỉ cài đặt chưa chạy ngay:** `./setup_and_run_linux.sh --install-only`
- **Chạy cho bạn bè / VPS / Oracle Cloud (truyền IP công khai):**
  ```bash
  PUBLIC_HOST=<IP_HOAC_DOMAIN_CUA_BAN> FORCE_REWRITE_CONFIG=true ./setup_and_run_linux.sh
  ```
- **Kiểm tra server đã sẵn sàng:**
  ```bash
  curl http://127.0.0.1:8000/api/botbattle/health
  ```
  Trả về `{"ok":true,"service":"survev-botbattle-server",...}` là thành công!

---

## Chạy bằng Docker (1 Lệnh — VPS / Cloud)

```bash
PUBLIC_HOST=<IP_HOAC_DOMAIN_CUA_BAN> MAX_GAMES=16 docker compose up -d --build
```

Mở cổng tường lửa nếu host cho người ngoài kết nối (xem chi tiết tại [DEPLOY_CLOUD.md](./DEPLOY_CLOUD.md)):
```bash
sudo ufw allow 3000/tcp && sudo ufw allow 8000/tcp && sudo ufw allow 8001/tcp && sudo ufw allow 9000:9015/tcp
```

---

## Cài đặt & Chạy Chế Độ Phát Triển (Dev)

```bash
pnpm install
pnpm run dev:server
```

File cấu hình `survev-config.hjson` tự động được tạo ở thư mục gốc ngay lần chạy đầu tiên (không cần cài PostgreSQL hay chạy `setup.ts`).

---

## Kiến trúc Cổng Mạng

| Cổng | Dịch vụ |
| --- | --- |
| `8000` | API Server, BotBattle Realtime Lobby (`/api/botbattle/ws`) & Web Spectate tích hợp |
| `8001` | GameServer điều phối phòng đấu |
| `9000–9015` | Các tiến trình phòng đấu Survev thực chiến |
| `3000` | Web Spectate Client dự phòng (tùy chọn — đã phục vụ trực tiếp trên cổng `8000`) |
