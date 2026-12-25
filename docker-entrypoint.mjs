import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT = process.cwd();
const SERVER_DIR = path.join(ROOT, "server");
const CLIENT_DIST = path.join(ROOT, "client", "dist");
const CONFIG_PATH = path.join(SERVER_DIR, "survev-config.hjson");

const PUBLIC_HOST = process.env.PUBLIC_HOST || "127.0.0.1";
const USE_TLS = process.env.USE_TLS === "true";
const API_PORT = Number(process.env.API_PORT || 8000);
const GAME_PORT = Number(process.env.GAME_PORT || 8001);
const CLIENT_PORT = Number(process.env.CLIENT_PORT || 3000);
const FIRST_GAME_PORT = Number(process.env.FIRST_GAME_PORT || 9000);
const MAX_GAMES = Number(process.env.MAX_GAMES || 16);
const REGION_ID = process.env.REGION_ID || "local";
const API_KEY = process.env.SURVEV_API_KEY || crypto.randomBytes(32).toString("base64");
const IP_SECRET = process.env.SURVEV_IP_SECRET || crypto.randomBytes(24).toString("base64");

function ensureConfig() {
    if (fs.existsSync(CONFIG_PATH) && process.env.FORCE_REWRITE_CONFIG !== "true") {
        console.log(`[botbattle-entrypoint] Using existing ${CONFIG_PATH}`);
        return;
    }

    const config = {
        apiServer: {
            host: "0.0.0.0",
            port: API_PORT,
        },
        gameServer: {
            host: "0.0.0.0",
            port: GAME_PORT,
            apiServerUrl: `http://127.0.0.1:${API_PORT}`,
            thisRegion: REGION_ID,
            firstGamePort: FIRST_GAME_PORT,
            maxGames: MAX_GAMES,
        },
        regions: {
            [REGION_ID]: {
                https: USE_TLS,
                address: `${PUBLIC_HOST}:${GAME_PORT}`,
                l10n: "index-local",
            },
        },
        database: {
            enabled: false,
            host: "127.0.0.1",
            user: "survev",
            password: "survev",
            database: "survev",
            port: 5432,
        },
        secrets: {
            SURVEV_API_KEY: API_KEY,
            SURVEV_IP_SECRET: IP_SECRET,
        },
        captchaEnabled: false,
        rateLimitsEnabled: false,
        uniqueInGameNames: true,
        logging: {
            logDate: true,
            infoLogs: true,
            debugLogs: false,
            warnLogs: true,
            errorLogs: true,
        },
        bots: {
            enabled: false,
        },
        performance: {
            maxConcurrentGames: MAX_GAMES,
            fairModeSlots: true,
            maxProcessReuses: 10,
            minIdleProcs: 1,
            keepAliveTimeoutMs: 25000,
            closeRoomWhenNoRl: false,
        },
    };

    fs.mkdirSync(SERVER_DIR, { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");
    console.log(`[botbattle-entrypoint] Generated ${CONFIG_PATH} (host=${PUBLIC_HOST}, api=${API_PORT}, game=${GAME_PORT})`);
}

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".ico": "image/x-icon",
};

function startStaticClientServer() {
    if (!fs.existsSync(CLIENT_DIST)) {
        console.log(`[botbattle-entrypoint] client/dist not found, skipping static spectate server`);
        return null;
    }

    const server = http.createServer((req, res) => {
        const rawUrl = (req.url || "/").split("?")[0];
        if (rawUrl.startsWith("/api/") || rawUrl === "/health") {
            const proxyReq = http.request(
                {
                    hostname: "127.0.0.1",
                    port: API_PORT,
                    path: req.url,
                    method: req.method,
                    headers: { ...req.headers, host: `127.0.0.1:${API_PORT}` },
                },
                (proxyRes) => {
                    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
                    proxyRes.pipe(res, { end: true });
                },
            );
            proxyReq.on("error", () => {
                if (!res.headersSent) res.writeHead(502);
                res.end("API unavailable");
            });
            req.pipe(proxyReq, { end: true });
            return;
        }

        const safePath = path.normalize(rawUrl).replace(/^(\.\.(\/|\\|$))+/, "");
        let filePath = path.join(CLIENT_DIST, safePath === "/" ? "index.html" : safePath);
        if (!filePath.startsWith(CLIENT_DIST)) {
            res.writeHead(403);
            res.end("Forbidden");
            return;
        }
        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            filePath = path.join(CLIENT_DIST, "index.html");
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { "content-type": MIME_TYPES[ext] || "application/octet-stream" });
        fs.createReadStream(filePath).pipe(res);
    });

    server.listen(CLIENT_PORT, "0.0.0.0", () => {
        console.log(`[botbattle-entrypoint] Spectate client serving on 0.0.0.0:${CLIENT_PORT}`);
    });
    return server;
}

ensureConfig();

const children = [];
function spawnService(name, script) {
    const child = spawn(process.execPath, ["--enable-source-maps", script], {
        cwd: SERVER_DIR,
        stdio: "inherit",
        env: { ...process.env, NODE_ENV: "production" },
    });
    child.on("exit", (code, signal) => {
        console.log(`[botbattle-entrypoint] ${name} exited (code=${code}, signal=${signal})`);
        if (!shuttingDown && code !== 0) {
            shutdown(code || 1);
        }
    });
    children.push(child);
    return child;
}

let shuttingDown = false;
let staticServer = null;

function shutdown(exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("[botbattle-entrypoint] Shutting down...");
    if (staticServer) {
        try { staticServer.close(); } catch { /* ignore */ }
    }
    for (const c of children) {
        try { c.kill("SIGTERM"); } catch { /* ignore */ }
    }
    setTimeout(() => {
        for (const c of children) {
            try { c.kill("SIGKILL"); } catch { /* ignore */ }
        }
        process.exit(exitCode);
    }, 5000).unref();
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

spawnService("api-server", "dist/index.js");
setTimeout(() => {
    if (!shuttingDown) {
        spawnService("game-server", "dist/gameServer.js");
    }
}, 800);
staticServer = startStaticClientServer();
