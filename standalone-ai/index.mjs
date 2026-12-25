#!/usr/bin/env node
// Standalone CLI Launcher for Survev AI with Integrated WebSocket

import readline from "readline";
import { GAME_CONFIG, PROTOCOL_VERSION } from "./defsData.mjs";
import { startMockServer } from "./mockServer.mjs";
import { fetchSiteInfo, findGame, IntegratedWebSocket } from "./ws.mjs";
import { WsBotClient } from "./wsBotClient.mjs";

const MAX_BOTS = 80;

const TEAM_MODE_LABELS = {
    1: "Solo",
    2: "Duo",
    4: "Squad",
};

const REGION_PRESETS = [
    ["local", "Local / Mặc định"],
    ["as", "Asia (Châu Á)"],
    ["na", "North America (Bắc Mỹ)"],
    ["eu", "Europe (Châu Âu)"],
    ["sa", "South America (Nam Mỹ)"],
    ["ru", "Russia (Nga)"],
    ["kr", "Korea (Hàn Quốc)"],
];

function printHelp() {
    console.log(`Survev Standalone AI (Zero Dependencies + Integrated RFC 6455 WebSocket)

Usage:
  node index.mjs                      Chế độ tương tác chọn server, chế độ chơi & bot
  node index.mjs [options]

Options:
  --api <url>             API server base URL (/api/find_game_v2)
                          (vd: http://127.0.0.1:8000 hoặc https://my-server.com)
  --ws <url>              WebSocket URL trực tiếp (bỏ qua /api/find_game_v2)
  --token <str>           Join token khi dùng --ws trực tiếp
  --mock                  Tự bật Mock Server tích hợp và cho bot kết nối vào
  --mock-host <ip>        Địa chỉ bind Mock Server (mặc định: 127.0.0.1, dùng 0.0.0.0 để mở LAN)
  --mock-port <port>      Cổng Mock Server (mặc định: 8000, đặt 0 để tự chọn cổng trống)
  --no-dummy              Tắt DummyTarget trong Mock Server tích hợp
  --region <id>           Region ID cho find_game_v2 (mặc định: "local")
  --mode <idx>            Game mode index cho find_game_v2 (0=Solo, 1=Duo, 2=Squad)
  --count <n>             Số lượng bot 1..${MAX_BOTS} (mặc định: 1)
  --name <str>            Tên bot (mặc định: "SurvevBot")
  --same-name             Giữ nguyên 1 tên chung cho mọi bot (không thêm _1, _2)
  --tick-hz <n>           Tần số AI tick Hz 5..33 (mặc định: 33)
  --join-delay <ms>       Độ trễ giữa các bot khi vào trận ms (mặc định: 150)
  --status-interval <ms>  Chu kỳ cập nhật bảng trạng thái live ms (mặc định: 2000, 0=tắt)
  --json-status           Xuất telemetry dạng NDJSON trên stdout (dùng cho AI_training)
  --interactive           Mở menu tương tác chọn chế độ chơi & địa chỉ server
  --touch-move            Gửi touchMoveDir 360 độ thay cho 8 hướng WASD
  --hunter <mode>         Hunter mode: none | sole | target (mặc định: "none")
  --targets <csv>         Danh sách target cách nhau bằng dấu phẩy
  --spare <csv>           Danh sách người chơi không bắn cách nhau bằng dấu phẩy
  --bot-flag              Đặt JoinMsg.bot = true (cần server bật debug.allowBots)
  --auto-rejoin           Tự động vào lại trận mới sau khi chết/hết trận (mặc định: BẬT)
  --no-rejoin             Tắt tự động vào lại trận mới
  --turnstile-token <str> Turnstile token (nếu server bật CAPTCHA)
  --origin <url>          Custom Origin header cho WebSocket handshake
  --user-agent <str>      Custom User-Agent header cho WebSocket handshake
  --ws-impl <mode>        WebSocket transport: integrated | native (mặc định: "integrated")
  --self-test             Chạy kiểm tra offline WebSocket & AI end-to-end
  --verbose               In thêm log chi tiết kết nối / rời trận
  -h, --help              Hiện hướng dẫn này
`);
}

function parseArgs(argv) {
    const opts = {
        api: "",
        ws: "",
        token: "",
        mock: false,
        mockHost: "127.0.0.1",
        mockPort: 8000,
        noDummy: false,
        region: "local",
        mode: 0,
        count: 1,
        name: "SurvevBot",
        sameName: false,
        tickHz: 33,
        joinDelay: 150,
        statusInterval: 2000,
        jsonStatus: false,
        interactive: false,
        touchMove: false,
        hunter: "none",
        targets: [],
        spare: [],
        botFlag: false,
        autoRejoin: true,
        turnstileToken: "",
        origin: "",
        userAgent: "",
        wsImpl: "integrated",
        selfTest: false,
        verbose: false,
        help: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const next = () => argv[++i];
        switch (a) {
            case "--api": opts.api = next() || ""; break;
            case "--ws": opts.ws = next() || ""; break;
            case "--token": opts.token = next() || ""; break;
            case "--mock": opts.mock = true; break;
            case "--mock-host": opts.mockHost = next() || "127.0.0.1"; break;
            case "--mock-port": {
                const p = parseInt(next(), 10);
                if (!Number.isNaN(p) && p >= 0) opts.mockPort = p;
                break;
            }
            case "--no-dummy": opts.noDummy = true; break;
            case "--region": opts.region = next() || "local"; break;
            case "--mode": opts.mode = parseInt(next(), 10) || 0; break;
            case "--count": opts.count = Math.max(1, Math.min(MAX_BOTS, parseInt(next(), 10) || 1)); break;
            case "--name": opts.name = next() || "SurvevBot"; break;
            case "--same-name": opts.sameName = true; break;
            case "--tick-hz": opts.tickHz = parseInt(next(), 10) || 33; break;
            case "--join-delay": opts.joinDelay = Math.max(0, parseInt(next(), 10) || 0); break;
            case "--status-interval": {
                const ms = parseInt(next(), 10);
                if (!Number.isNaN(ms) && ms >= 0) opts.statusInterval = ms;
                break;
            }
            case "--json-status": opts.jsonStatus = true; break;
            case "--interactive": opts.interactive = true; break;
            case "--touch-move": opts.touchMove = true; break;
            case "--hunter": opts.hunter = next() || "none"; break;
            case "--targets": opts.targets = (next() || "").split(",").map((s) => s.trim()).filter(Boolean); break;
            case "--spare": opts.spare = (next() || "").split(",").map((s) => s.trim()).filter(Boolean); break;
            case "--bot-flag": opts.botFlag = true; break;
            case "--auto-rejoin": opts.autoRejoin = true; break;
            case "--no-rejoin": opts.autoRejoin = false; break;
            case "--turnstile-token": opts.turnstileToken = next() || ""; break;
            case "--origin": opts.origin = next() || ""; break;
            case "--user-agent": opts.userAgent = next() || ""; break;
            case "--ws-impl": opts.wsImpl = next() || "integrated"; break;
            case "--self-test": opts.selfTest = true; break;
            case "--verbose": opts.verbose = true; break;
            case "-h":
            case "--help":
                opts.help = true;
                break;
            default:
                console.error(`Unknown argument: ${a}`);
                opts.help = true;
                break;
        }
    }
    return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function formatClock(dateObj) {
    const pad = (n) => (n < 10 ? "0" + n : String(n));
    return `${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
}

function formatModeLabel(modeObj, idx) {
    if (!modeObj) {
        if (idx === 0) return "Solo";
        if (idx === 1) return "Duo";
        if (idx === 2) return "Squad";
        return `Mode #${idx}`;
    }
    const teamLbl = TEAM_MODE_LABELS[modeObj.teamMode] || `${modeObj.teamMode}p`;
    return `${teamLbl} (${modeObj.mapName || "main"})${modeObj.enabled === false ? " [DISABLED]" : ""}`;
}

async function runInteractivePrompt(opts) {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });
    const ask = (q) => new Promise((resolve) => rl.question(q, (ans) => resolve(ans.trim())));

    try {
        console.log("==============================================================");
        console.log("  SURVEV STANDALONE AI - WEBSOCKET LAUNCHER (NO CHROME)");
        console.log("==============================================================");
        console.log("Chọn server đích:");
        console.log("  [1] Mock Server tích hợp (tự khởi chạy, tùy chỉnh IP:Port)");
        console.log("  [2] Local Survev Server (http://127.0.0.1:8000)");
        console.log("  [3] survev.io (https://survev.io — chọn region as/na/eu/sa/ru/kr)");
        console.log("  [4] Nhập địa chỉ server khác (HTTP/HTTPS API hoặc WS/WSS trực tiếp)");

        const srvChoice = (await ask("Chọn [1/2/3/4, Enter = 1]: ")) || "1";
        let siteInfo = null;
        let isSurvevIoPreset = false;

        if (srvChoice === "1") {
            opts.mock = true;
            opts.api = "";
            opts.ws = "";
            const rawHost = await ask("Địa chỉ bind Mock Server (127.0.0.1 hoặc 0.0.0.0) [127.0.0.1]: ");
            if (rawHost && (rawHost.indexOf("://") !== -1 || rawHost.indexOf("/") !== -1)) {
                console.log("  [!] Mock Server chỉ nhận IP máy này (127.0.0.1 hoặc 0.0.0.0), không nhập URL ngoài — dùng mặc định 127.0.0.1.");
                opts.mockHost = "127.0.0.1";
            } else {
                opts.mockHost = rawHost || "127.0.0.1";
            }
            const rawPort = await ask("Cổng Mock Server (nhập 0 để chọn ngẫu nhiên) [8000]: ");
            if (rawPort !== "") {
                const parsedPort = parseInt(rawPort, 10);
                if (!Number.isNaN(parsedPort) && parsedPort >= 0) opts.mockPort = parsedPort;
            }
            const rawDummy = await ask("Thêm DummyTarget để bot luyện bắn? (Y/n) [Y]: ");
            opts.noDummy = rawDummy.toLowerCase() === "n";
        } else {
            let targetUrl = "http://127.0.0.1:8000";
            if (srvChoice === "3") {
                isSurvevIoPreset = true;
                targetUrl = "https://survev.io";
                if (!opts.origin) opts.origin = "https://survev.io";
                if (!opts.userAgent) {
                    opts.userAgent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
                }
            } else if (srvChoice === "4") {
                const custom = await ask("Nhập URL (vd http://192.168.1.50:8000 hoặc ws://127.0.0.1:8001/play): ");
                if (custom) targetUrl = custom;
            }
            if (!/^(https?|wss?):\/\//i.test(targetUrl)) {
                targetUrl = "http://" + targetUrl;
            }
            if (/^wss?:\/\//i.test(targetUrl)) {
                opts.ws = targetUrl;
                opts.api = "";
                opts.token = await ask("Join token (Enter để bỏ qua nếu server không yêu cầu): ");
            } else {
                opts.api = targetUrl.replace(/\/+$/, "");
                opts.ws = "";
                const checkHeaders = {};
                if (opts.origin) checkHeaders.Origin = opts.origin;
                if (opts.userAgent) checkHeaders["User-Agent"] = opts.userAgent;
                console.log(`Đang kiểm tra /api/site_info tại ${opts.api} ...`);
                try {
                    siteInfo = await fetchSiteInfo(opts.api, { timeoutMs: 3000, headers: checkHeaders });
                    console.log(`  -> Kết nối OK! Số chế độ trên server: ${(siteInfo.modes && siteInfo.modes.length) || 0}`);
                    if (siteInfo.captchaEnabled) {
                        console.log("  [!] CẢNH BÁO: Server đang bật Cloudflare Turnstile/CAPTCHA (WebSocket thuần sẽ bị invalid_captcha nếu không có --turnstile-token).");
                    }
                } catch (err) {
                    console.log(`  [!] Không kết nối được tới ${opts.api} (${err.message}).`);
                    if (srvChoice === "2") {
                        const fallback = await ask("  Bạn có muốn tự bật Mock Server tích hợp thay thế để chạy ngay không? (Y/n) [Y]: ");
                        if (fallback.toLowerCase() !== "n") {
                            opts.mock = true;
                            opts.api = "";
                            opts.mockHost = "127.0.0.1";
                            opts.mockPort = 8000;
                            console.log("  -> Đã chuyển sang Mock Server tích hợp tại 127.0.0.1:8000.");
                        }
                    } else {
                        console.log("  -> Tiếp tục giữ địa chỉ server đã chọn theo yêu cầu (dùng chế độ mặc định).");
                    }
                }
            }
        }

        while (true) {
            const rawCount = await ask(`Số lượng bot (1..${MAX_BOTS}) [2]: `);
            if (!rawCount) {
                opts.count = 2;
                break;
            }
            const parsed = parseInt(rawCount, 10);
            if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= MAX_BOTS) {
                opts.count = parsed;
                break;
            }
            console.log(`  -> Nhập số nguyên từ 1 đến ${MAX_BOTS}.`);
        }

        const rawName = await ask("Tên chung cho bot [BotTrain]: ");
        opts.name = rawName || "BotTrain";
        const rawSame = await ask("Giữ đúng 1 tên chung cho mọi bot (không thêm _1, _2)? (Y/n) [Y]: ");
        opts.sameName = rawSame.toLowerCase() !== "n";

        if (!opts.ws) {
            console.log("Chọn chế độ chơi:");
            if (siteInfo && Array.isArray(siteInfo.modes) && siteInfo.modes.length > 0) {
                for (let i = 0; i < siteInfo.modes.length; i++) {
                    console.log(`  [${i}] ${formatModeLabel(siteInfo.modes[i], i)}`);
                }
            } else {
                console.log("  [0] Solo (main)");
                console.log("  [1] Duo (main)");
                console.log("  [2] Squad (main)");
            }
            const rawMode = await ask("Chọn mode index [0]: ");
            opts.mode = rawMode !== "" ? (parseInt(rawMode, 10) || 0) : 0;

            if (!opts.mock) {
                const popKeys = siteInfo && siteInfo.pops ? Object.keys(siteInfo.pops) : [];
                if (popKeys.length > 0) {
                    console.log("Chọn region từ server:");
                    for (let i = 0; i < popKeys.length; i++) {
                        const k = popKeys[i];
                        const p = siteInfo.pops[k];
                        console.log(`  [${i + 1}] ${k} (players: ${p ? p.playerCount : 0})`);
                    }
                    const rawReg = await ask(`Chọn region [1-${popKeys.length} hoặc nhập mã, Enter=${popKeys[0]}]: `);
                    if (!rawReg) {
                        opts.region = popKeys[0];
                    } else {
                        const idx = parseInt(rawReg, 10);
                        opts.region = !Number.isNaN(idx) && popKeys[idx - 1] ? popKeys[idx - 1] : rawReg;
                    }
                } else {
                    const defaultReg = isSurvevIoPreset ? "as" : "local";
                    console.log("Chọn region:");
                    for (let i = 0; i < REGION_PRESETS.length; i++) {
                        console.log(`  [${i + 1}] ${REGION_PRESETS[i][1]} (${REGION_PRESETS[i][0]})`);
                    }
                    const rawReg = await ask(`Chọn region [Enter=${defaultReg}]: `);
                    const idx = parseInt(rawReg, 10);
                    opts.region = !Number.isNaN(idx) && REGION_PRESETS[idx - 1]
                        ? REGION_PRESETS[idx - 1][0]
                        : (rawReg || defaultReg);
                }
            }
        }

        const rawHunter = await ask("Chế độ Hunter: [0] Bình thường / [1] Sole Hunter / [2] Target Hunter [0]: ");
        opts.hunter = rawHunter === "1" ? "sole" : (rawHunter === "2" ? "target" : "none");
        if (opts.hunter === "sole" || opts.hunter === "target") {
            const rawTargets = await ask("Target List (cách nhau dấu phẩy): ");
            opts.targets = rawTargets.split(",").map((s) => s.trim()).filter(Boolean);
        }
        const rawSpare = await ask("Spare List — người chơi KHÔNG bắn (cách nhau dấu phẩy, Enter bỏ qua): ");
        opts.spare = rawSpare.split(",").map((s) => s.trim()).filter(Boolean);

        const rawRejoin = await ask("Tự động vào lại trận khi chết (Auto-Rejoin)? (Y/n) [Y]: ");
        opts.autoRejoin = rawRejoin.toLowerCase() !== "n";
        console.log("");
    } finally {
        rl.close();
    }
    return opts;
}

function formatBotStatusLine(slot) {
    const label = `Bot #${slot.index} (${slot.name})`;
    const bot = slot.bot;
    if (!bot) {
        if (slot.status === "REJOINING") {
            return `  ${label}: REJOINING | ${slot.error || "đang tìm trận mới..."}`;
        }
        if (slot.status === "FAILED") {
            return `  ${label}: ERROR | ${slot.error || "kết nối thất bại"}`;
        }
        return `  ${label}: CONNECTING`;
    }
    const snap = bot.getStatusSnapshot();
    if (snap.state === "ERROR") {
        return `  ${label}: ERROR | ${snap.error || "WS error"}`;
    }
    if (snap.state !== "IN_GAME") {
        const extra = snap.error ? ` (${snap.error})` : "";
        return `  ${label}: ${snap.state}${extra} | Updates:${snap.updatesRecv} | Ping:${snap.pingMs}ms`;
    }
    const hpStr = snap.hp !== null ? `${snap.hp}%` : "?";
    const weapStr = snap.ammo !== null ? `${snap.weapon}(${snap.ammo})` : snap.weapon;
    const goalPart = snap.goal ? `:${snap.goal.slice(0, 18)}` : "";
    return `  ${label}: IN_GAME | ${snap.mode}${goalPart} | HP:${hpStr} | ${weapStr} | Địch:${snap.enemies} | Kills:${snap.kills} | Ping:${snap.pingMs}ms | Ticks:${snap.ticks}`;
}

async function main() {
    const major = parseInt((process.versions && process.versions.node ? process.versions.node : "12").split(".")[0], 10) || 12;
    if (major < 16) {
        console.error(`Lỗi: Node.js ${process.versions.node} quá cũ. Hãy chạy bằng /home/tung/.local/node-v22/bin/node hoặc ./run.sh`);
        process.exit(1);
    }
    const rawArgv = process.argv.slice(2);
    const opts = parseArgs(rawArgv);
    if (opts.help) {
        printHelp();
        return;
    }

    if (opts.selfTest) {
        const { runSelfTest } = await import("./selfTest.mjs");
        await runSelfTest();
        return;
    }

    if (rawArgv.length === 0 || opts.interactive) {
        await runInteractivePrompt(opts);
    }

    if (!opts.mock && !opts.api && !opts.ws) {
        console.error("Error: specify --mock, --api <url>, --ws <url>, --interactive, or --self-test (see --help)");
        process.exitCode = 1;
        return;
    }

    const emitJson = (obj) => {
        if (opts.jsonStatus) {
            process.stdout.write(JSON.stringify(obj) + "\n");
        }
    };

    let mockServer = null;
    if (opts.mock) {
        mockServer = await startMockServer({
            host: opts.mockHost,
            port: opts.mockPort,
            addDummyTarget: !opts.noDummy,
        });
        opts.api = mockServer.apiUrl;
        opts.ws = "";
        opts.region = "local";
    }

    const targetLabel = opts.ws || opts.api;
    const modeLabel = TEAM_MODE_LABELS[opts.mode === 1 ? 2 : (opts.mode === 2 ? 4 : 1)] || `Mode ${opts.mode}`;

    if (opts.jsonStatus) {
        emitJson({
            type: "ready",
            ts: Date.now(),
            mock: !!mockServer,
            apiUrl: opts.api || null,
            wsUrl: opts.ws || (mockServer ? mockServer.wsUrl : null),
            target: targetLabel,
            mode: opts.mode,
            modeLabel,
            region: opts.region,
            count: opts.count,
        });
    } else {
        console.log("==============================================================");
        if (mockServer) {
            console.log(`[MockServer] Đang chạy tại ${mockServer.apiUrl} (WS: ${mockServer.wsUrl})`);
        }
        console.log(`Khởi động ${opts.count} WebSocket AI bot | Tên: "${opts.name}" | Server: ${targetLabel}`);
        console.log(`Chế độ: ${modeLabel} (idx=${opts.mode}) | Region: ${opts.region} | Tick: ${opts.tickHz}Hz | Auto-Rejoin: ${opts.autoRejoin ? "BẬT" : "TẮT"}`);
        if (opts.hunter !== "none") {
            console.log(`  Hunter: ${opts.hunter.toUpperCase()} | Targets: ${opts.targets.length ? opts.targets.join(", ") : "(mặc định)"}`);
        }
        if (opts.spare.length > 0) {
            console.log(`  Spare List (không bắn): ${opts.spare.join(", ")}`);
        }
        console.log("Nhấn Ctrl+C bất kỳ lúc nào để dừng tất cả bot.\n");
    }

    const activeBots = new Set();
    const botSlots = [];
    for (let i = 0; i < opts.count; i++) {
        const botName = (opts.sameName || opts.count === 1) ? opts.name : `${opts.name}_${i + 1}`;
        botSlots.push({
            index: i + 1,
            name: botName.slice(0, 16),
            bot: null,
            status: "CONNECTING",
            error: "",
            rejoinTimer: null,
        });
    }

    let shuttingDown = false;

    const emitLog = (level, msg) => {
        if (opts.jsonStatus) {
            emitJson({ type: level === "error" ? "error" : "event", ts: Date.now(), message: msg });
        } else if (level === "error" || opts.verbose) {
            console.log(`[${formatClock(new Date())}] ${msg}`);
        }
    };

    const scheduleRejoin = (idx, delayMs = 1500) => {
        if (!opts.autoRejoin || shuttingDown || !(opts.api || opts.ws)) return;
        const slot = botSlots[idx];
        if (!slot || slot.rejoinTimer) return;
        slot.status = "REJOINING";
        slot.rejoinTimer = setTimeout(() => {
            slot.rejoinTimer = null;
            if (shuttingDown) return;
            spawnSlot(idx).catch((err) => {
                slot.status = "REJOINING";
                slot.error = err.message;
                emitLog("error", `[${slot.name}] Rejoin failed: ${err.message}`);
                if (!err.message || err.message.indexOf("ECONNREFUSED") === -1) {
                    scheduleRejoin(idx, 3000);
                }
            });
        }, delayMs);
    };

    const spawnSlot = async (idx) => {
        if (shuttingDown) return;
        const slot = botSlots[idx];
        slot.status = "CONNECTING";
        slot.error = "";

        let wsUrl = opts.ws;
        let joinToken = opts.token;

        if (!wsUrl) {
            const headers = {};
            if (opts.origin) headers.Origin = opts.origin;
            if (opts.userAgent) headers["User-Agent"] = opts.userAgent;

            const res = await findGame(opts.api, {
                region: opts.region,
                zones: [opts.region],
                version: PROTOCOL_VERSION,
                playerCount: 1,
                autoFill: true,
                gameModeIdx: opts.mode,
                turnstileToken: opts.turnstileToken || undefined,
                headers,
            });
            if (res.type !== "success") {
                throw new Error(`find_game_v2 failed: ${JSON.stringify(res)}`);
            }
            wsUrl = res.res.urls[0];
            joinToken = res.res.joinToken;
        }

        const botName = slot.name;
        const bot = new WsBotClient({
            wsUrl,
            joinToken,
            name: botName,
            botFlag: opts.botFlag,
            touchMove: opts.touchMove,
            tickRateHz: opts.tickHz,
            hunterMode: opts.hunter,
            targetNames: opts.targets,
            spareNames: opts.spare,
            createConnection: (url, cOpts) => new IntegratedWebSocket(url, cOpts),
            connectionOpts: {
                impl: opts.wsImpl,
                origin: opts.origin || undefined,
                userAgent: opts.userAgent || undefined,
            },
            onLog: (level, msg) => {
                if (level === "error" || opts.verbose || msg.includes("Joined") || msg.includes("closed")) {
                    emitLog(level, msg);
                }
            },
            onGameOver: (msg) => {
                const outcome = msg.gameOver ? "VICTORY" : "ELIMINATED";
                emitLog("info", `[${botName}] Match ended: ${outcome} | rank=${msg.teamRank} | kills=${bot.stats.kills}`);
                if (opts.autoRejoin && !shuttingDown && (opts.api || opts.ws)) {
                    activeBots.delete(bot);
                    if (slot.bot === bot) {
                        slot.bot = null;
                        slot.status = "REJOINING";
                        slot.error = `${outcome} (rank=${msg.teamRank})`;
                    }
                    bot.dispose();
                    emitLog("info", `[${botName}] Auto-rejoining next match...`);
                    scheduleRejoin(idx, 1200);
                }
            },
            onDisconnect: () => {
                activeBots.delete(bot);
                if (slot.bot === bot) {
                    slot.bot = null;
                    slot.status = opts.autoRejoin && !shuttingDown && (opts.api || opts.ws) ? "REJOINING" : "DISCONNECTED";
                }
                scheduleRejoin(idx, 1500);
            },
        });

        slot.bot = bot;
        activeBots.add(bot);
        try {
            await bot.connect();
            slot.status = "CONNECTED";
            bot.startLoop();
        } catch (err) {
            activeBots.delete(bot);
            slot.bot = null;
            slot.status = "FAILED";
            slot.error = err.message;
            throw err;
        }
    };

    const printStatusSnapshot = () => {
        if (shuttingDown) return;
        let alive = 0;
        const snapshots = [];
        for (let i = 0; i < botSlots.length; i++) {
            const slot = botSlots[i];
            if (slot.bot) {
                const snap = slot.bot.getStatusSnapshot();
                if (snap.connected && !snap.dead && !snap.gameOver) alive += 1;
                snapshots.push({ index: slot.index, ...snap });
            } else {
                snapshots.push({
                    index: slot.index,
                    name: slot.name,
                    connected: false,
                    joined: false,
                    mapLoaded: false,
                    gameOver: false,
                    dead: false,
                    won: false,
                    rank: 0,
                    state: slot.status === "REJOINING" ? "REJOINING" : (slot.status === "FAILED" ? "ERROR" : "CONNECTING"),
                    mode: "IDLE",
                    goal: "",
                    hp: null,
                    boost: 0,
                    weapon: "fists",
                    ammo: null,
                    enemies: 0,
                    kills: 0,
                    pingMs: 0,
                    ticks: 0,
                    updatesRecv: 0,
                    pos: null,
                    error: slot.error || "",
                });
            }
        }

        if (opts.jsonStatus) {
            emitJson({
                type: "status",
                ts: Date.now(),
                target: targetLabel,
                mode: opts.mode,
                modeLabel,
                region: opts.region,
                total: botSlots.length,
                alive,
                bots: snapshots,
            });
            return;
        }

        const ts = formatClock(new Date());
        console.log(`[${ts}] Hoạt động: ${alive}/${botSlots.length} | Server: ${targetLabel} | Chế độ: ${modeLabel}`);
        for (let i = 0; i < botSlots.length; i++) {
            console.log(formatBotStatusLine(botSlots[i]));
        }
        console.log("--------------------------------------------------------------");
    };

    let statsTimer = null;
    if (opts.statusInterval > 0) {
        statsTimer = setInterval(printStatusSnapshot, opts.statusInterval);
        if (typeof statsTimer.unref === "function") statsTimer.unref();
    }

    const shutdown = async () => {
        if (shuttingDown) return;
        shuttingDown = true;
        if (statsTimer) clearInterval(statsTimer);
        for (let i = 0; i < botSlots.length; i++) {
            if (botSlots[i].rejoinTimer) {
                clearTimeout(botSlots[i].rejoinTimer);
                botSlots[i].rejoinTimer = null;
            }
        }
        for (const bot of activeBots) {
            bot.dispose();
        }
        activeBots.clear();
        if (mockServer) {
            try {
                await mockServer.stop();
            } catch (_) {
                // ignore close errors during exit
            }
        }
        process.exit(0);
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    for (let i = 0; i < opts.count; i++) {
        try {
            await spawnSlot(i);
        } catch (err) {
            botSlots[i].status = "FAILED";
            botSlots[i].error = err.message;
            emitLog("error", `Failed spawning bot #${i + 1}: ${err.message}`);
            if (i === 0 && !opts.mock && err.message && err.message.indexOf("ECONNREFUSED") !== -1) {
                emitLog(
                    "error",
                    `Không có server Survev nào đang lắng nghe tại ${targetLabel}. Hãy chọn Mock Server (--mock) hoặc bật server local trong survev-master trước.`,
                );
                if (statsTimer) clearInterval(statsTimer);
                process.exitCode = 1;
                return;
            }
        }
        if (i + 1 < opts.count && opts.joinDelay > 0) {
            await sleep(opts.joinDelay);
        }
    }

    if (opts.statusInterval > 0) {
        await sleep(250);
        printStatusSnapshot();
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
