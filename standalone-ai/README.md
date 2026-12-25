# Survev Standalone AI (Pure World-Space AI + Integrated WebSocket)

Hệ thống AI Survev độc lập hoàn toàn (`standalone-ai/`) viết lại theo kiến trúc **Pure World-Space AI (Phương án 2)**:
- **Không còn lớp giả lập DOM / `window` / camera pixel 1280×720** từ browser extension.
- **Không cần `npm install` / `pnpm install` / `node_modules`**: chỉ dùng Node.js built-ins (`>= 12.22`).
- **Tích hợp sẵn WebSocket RFC 6455 (`wsFrame.mjs` + `ws.mjs`)**: tự xử lý HTTP Upgrade (`ws://` và `wss://`), frame masking, fragmentation, ping/pong, close handshake, custom `Origin`/`User-Agent`.
- **Tích hợp giao thức nhị phân Survev (`protocol.mjs` + `defsData.mjs`)**: đồng bộ trực tiếp thông số súng/vật cản/giáp/scope/đạn từ `shared/defs/*`.
- **Não AI thuần world-space (`ai/`)**:
  - `ai/worldState.mjs`: tái dựng trực tiếp world state từ WebSocket, ước lượng vận tốc địch, check biên biển `isInOcean`, xử lý `PickupMsg` từ chối -> blacklist.
  - `ai/ballistics.mjs`: raycast collider chính xác, quadratic lead prediction, ricochet 1-bounce, né đạn & lựu đạn.
  - `ai/combat.mjs`: chấm điểm súng/loot trực tiếp theo `GUN_DEFS`/`GEAR_DEFS`, `FireController` bắn auto/single/burst/melee chuẩn ở mọi tick rate.
  - `ai/navigation.mjs`: radial steering 16 tia tránh vật cản, mở cửa, phá thùng an toàn, chuyển tầng cầu thang & tuần tra vùng an toàn.
  - `ai/brain.mjs`: điều phối mục tiêu (Combat, Loot, Heal/Boost, Gas Rotate, Grenade Evade, Team Support, Roam) và xuất trực tiếp `BrainCommand` sang `InputMsg`.

## Chế độ tương tác chọn game mode & địa chỉ server + cập nhật live

Chạy trực tiếp không cần tham số để mở menu chọn Mock Server (tùy chỉnh IP:Port), Local/LAN Server hoặc URL khác, chọn chế độ chơi (đọc từ `/api/site_info`) và xem bảng trạng thái cập nhật mỗi 2 giây:

```bash
cd standalone-ai
node index.mjs
```

Hoặc dùng giao diện huấn luyện hợp nhất từ `AI_training` (hỗ trợ cả **WebSocket Standalone tới 80 bot** lẫn Chrome CDP):

```bash
/home/tung/survev-ai/AI_training/run.sh
# hoặc chạy thẳng bằng CLI:
python3 /home/tung/survev-ai/AI_training/launch_bots.py --ws-bot --mock --mock-host 127.0.0.1 --mock-port 8000 --count 4 --name BotTrain --mode 0
```

## Chạy Mock Server độc lập trên địa chỉ / cổng tùy chỉnh

```bash
node mockServer.mjs --host 0.0.0.0 --port 8000 --public-host 192.168.1.50:8000
# Hỗ trợ: GET /api/site_info, POST /api/find_game_v2, GET /health, WebSocket /play
```

## Chạy self-test offline (không cần server thật hay internet)

```bash
cd standalone-ai
node selfTest.mjs
# hoặc
node index.mjs --self-test
```

## Kết nối vào server Survev thật (qua `/api/find_game_v2`)

```bash
node index.mjs --api http://127.0.0.1:8000 --region local --mode 0 --count 5 --name BotAI --verbose
```

## Kết nối trực tiếp vào WebSocket URL

```bash
node index.mjs --ws ws://127.0.0.1:9000/play --token <joinToken> --name BotAI
```

## Tùy chọn CLI chính

- `--api <url>`: URL API server để gọi `POST /api/find_game_v2`
- `--ws <url>`: Kết nối thẳng vào WebSocket URL
- `--mock` / `--mock-host <ip>` / `--mock-port <port>` / `--no-dummy`: Tự bật Mock Server tích hợp theo địa chỉ IP:Port tùy chọn
- `--count <n>`: Số lượng bot (`1..80`)
- `--same-name`: Giữ nguyên 1 tên chung cho tất cả bot
- `--status-interval <ms>`: Chu kỳ cập nhật bảng telemetry live (mặc định `2000` ms, `0` để tắt)
- `--json-status`: Xuất telemetry dạng NDJSON (`type: ready|status|event|error`)
- `--interactive`: Mở menu tương tác chọn chế độ chơi & server
- `--tick-hz <n>`: Tần số tick AI (5..33 Hz, mặc định 25)
- `--touch-move`: Gửi vector di chuyển analog 360° (`touchMoveDir`) thay cho WASD 8 hướng
- `--hunter <none|sole|target>` & `--targets <name1,name2>` & `--spare <name1,name2>`
- `--bot-flag`: Đặt `JoinMsg.bot = true` (mặc định `false`)
- `--auto-rejoin`: Tự động tìm trận mới sau khi chết hoặc kết thúc trận
- `--origin <url>` / `--user-agent <str>`: Header tùy chỉnh khi handshake WebSocket
- `--ws-impl <integrated|native>`: Dùng WebSocket tích hợp sẵn (`integrated`) hoặc `globalThis.WebSocket` (`native`)

## Cập nhật `defsData.mjs` khi `shared/defs` thay đổi

```bash
python3 tools/extractDefs.py
```
