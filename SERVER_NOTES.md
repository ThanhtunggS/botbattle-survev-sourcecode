# Ghi Chú Cấu Hình Server (`SERVER_NOTES.md`)

Tài liệu này lưu lại các tính năng tạm thời bị tắt hoặc điều chỉnh hành vi mặc định trên server `botbattle-survev-sourcecode` để dễ dàng theo dõi và bật lại sau này.

---

## 1. Tạm tắt bot thả tín hiệu bản đồ (`!` / tập hợp / cảnh báo)

- **Trạng thái hiện tại:** **ĐANG TẮT** (`disableBotPings: true` mặc định).
- **Vị trí trong mã nguồn:**
  - `configType.ts`: `performance.disableBotPings?: boolean`
  - `config.ts`: `config.performance.disableBotPings = true`
  - `server/src/game/objects/player.ts` → `Player.emoteFromMsg(msg)`: chặn mọi gói `EmoteMsg` có `isPing === true` trước khi gọi `this.game.playerBarn.addMapPing(...)`.
- **Lý do tắt:**
  - Trong các trận đông bot (60–120 bot) và chế độ **Commander**, hàng chục bot liên tục gửi dấu `!` / ping tập hợp khi giao tranh làm rối bản đồ, rối màn hình Live Spectate, gây ồn âm thanh và át tín hiệu của người chơi Chỉ huy.
- **Lưu ý quan trọng:**
  - Ping chiến thuật do **người chơi Chỉ huy** thả vẫn hoạt động bình thường 100%, vì đi qua kênh `commander_ping` riêng của Lobby WebSocket (`server/src/api/botBattleLobby.ts`).
- **Cách bật lại sau này:**
  - Mở `survev-config.hjson` và đặt:
    ```hjson
    performance: {
      disableBotPings: false
    }
    ```
  - Hoặc khi muốn nâng cấp lọc thông minh (vd: chỉ tắt ở chế độ Commander, hoặc giới hạn cooldown ping mỗi đội), chỉnh trực tiếp tại nhánh `if (emoteMsg.isPing)` trong `server/src/game/objects/player.ts`.
