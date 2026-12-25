# Hướng dẫn Triển khai Survev Bot Battle Server lên Cloud / VPS (Docker)

Mẫu Docker này đóng gói **API Server + BotBattle Lobby (`:8000`)**, **GameServer (`:8001` + dải trận `9000-9015`)** và **Web Spectate Client (`:3000`)** thành một container duy nhất sẵn sàng triển khai lên VPS (Ubuntu/Debian), Railway, Fly.io, hoặc Render.

## 1. Chạy nhanh trên VPS / Máy cá nhân

```bash
cd botbattle-survev-sourcecode
PUBLIC_HOST=IP_HOAC_DOMAIN_CUA_BAN MAX_GAMES=16 docker compose up -d --build
```

Kiểm tra server sống:
```bash
curl http://IP_HOAC_DOMAIN_CUA_BAN:8000/api/botbattle/health
```
Kết quả mong đợi: `{"ok":true,"service":"survev-botbattle-server",...}`

## 2. Mở cổng Firewall (UFW)

```bash
sudo ufw allow 3000/tcp
sudo ufw allow 8000/tcp
sudo ufw allow 8001/tcp
sudo ufw allow 9000:9015/tcp
```

> Nếu bạn dùng Nginx / Caddy để bọc HTTPS + WSS, đặt `USE_TLS=true` và `PUBLIC_HOST=arena.domain.com`.

## 3. Biến môi trường

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `PUBLIC_HOST` | `127.0.0.1` | IP/domain công khai trả về cho bot & người xem kết nối WebSocket |
| `USE_TLS` | `false` | Đặt `true` nếu đứng sau reverse proxy HTTPS/WSS |
| `MAX_GAMES` | `16` | Số phòng đấu chạy đồng thời tối đa (khớp dải port `9000..(9000+MAX_GAMES-1)`) |
| `REGION_ID` | `local` | Mã vùng server |
| `SURVEV_API_KEY` | tự sinh ngẫu nhiên | Khóa nội bộ giữa API Server & Game Server |
| `SURVEV_IP_SECRET` | tự sinh ngẫu nhiên | Khóa nội bộ ký IP |

## 4. Kết nối từ ứng dụng Electron `Survev Bot Battle`

1. Mở ứng dụng **Survev Bot Battle** trên máy người chơi / bạn bè.
2. Vào **Cài đặt** → nhập `Server API URL` là `http://IP_HOAC_DOMAIN_CUA_BAN:8000` (hoặc `https://...`).
3. Bấm **Kiểm tra kết nối**. Đèn xanh = sẵn sàng tạo phòng / vào phòng và nạp bot!
