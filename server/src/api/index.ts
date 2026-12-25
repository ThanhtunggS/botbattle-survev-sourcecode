import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Cron } from "croner";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pkgJson from "../../../package.json" with { type: "json" };
import { type FindGameResponse, type SiteInfoRes, zFindGameBody } from "../../../shared/types/api.ts";
import { Config, serverConfigPath } from "../config.ts";
import { saveConfig } from "../../../config.ts";
import { GIT_VERSION } from "../utils/gitRevision.ts";
import { logErrorToWebhook } from "../utils/logger.ts";
import { isBehindProxy } from "../utils/proxyCheck.ts";
import { HTTPRateLimit } from "../utils/rateLimit.ts";
import { getFindGamePlayerData } from "./apiHelpers.ts";
import { getHonoIp, verifyTurnsStile } from "./apiHelpers.ts";
import { server } from "./apiServer.ts";
import { BotBattleLobby } from "./botBattleLobby.ts";
import { deleteExpiredSessions, validateSessionToken } from "./auth/index.ts";
import { rateLimitMiddleware, validateParams } from "./auth/middleware.ts";
import type { SessionTableSelect, UsersTableSelect } from "./db/schema.ts";
import { cleanupOldLogs, isBanned } from "./routes/private/ModerationRouter.ts";
import { PrivateRouter } from "./routes/private/private.ts";
import { StatsRouter } from "./routes/stats/StatsRouter.ts";
import { AuthRouter } from "./routes/user/AuthRouter.ts";
import { UserRouter } from "./routes/user/UserRouter.ts";

export type Context = {
    Variables: {
        user: UsersTableSelect | null;
        session: SessionTableSelect | null;
    };
};

process.on("uncaughtException", async (err) => {
    console.error(err);

    await logErrorToWebhook("server", "API server error:", err);

    process.exit(1);
});

const app = new Hono();
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

app.onError((err: unknown, c) => {
    server.logger.error(`${c.req.path} Error:`, err);
    if (err instanceof HTTPException) {
        return err.getResponse();
    }
    return c.text("Internal Server Error", 500);
});

const QUIET_DEBUG_PATHS = new Set([
    "/api/ai_telemetry",
    "/api/room_availability",
    "/api/server_perf",
    "/api/live_games",
    "/private/update_region",
]);

if (server.logger.config.debugLogs) {
    app.use("*", async (ctx, next) => {
        const url = ctx.req.path;
        if (QUIET_DEBUG_PATHS.has(url)) {
            await next();
            return;
        }
        server.logger.debug(`start: ${url}`);
        const start = performance.now();
        await next();

        const time = Math.round(performance.now() - start);
        server.logger.debug(`end  : ${url} time: ${time}ms`);
    });
}

app.use(
    "/api/*",
    cors({
        origin: "*",
        credentials: true,
        allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allowHeaders: ["Origin", "Content-Type", "Accept", "X-Requested-With"],
        maxAge: 3600,
    }),
);

// @TODO: figure out the origins for this..
// app.use(csrf())

app.route("/api/user/", UserRouter);
app.route("/api/auth/", AuthRouter);
app.route("/api/", StatsRouter);
app.route("/private/", PrivateRouter);

server.init(app, upgradeWebSocket);
const botBattleLobby = new BotBattleLobby(server);
botBattleLobby.init(app, upgradeWebSocket);

app.get("/api/site_info", (c) => {
    return c.json<SiteInfoRes>(server.getSiteInfo(), 200);
});

app.get("/api/live_games", async (c) => {
    const region = c.req.query("region") || undefined;
    const data = await server.getLiveGames(region);
    // Anti-maphack: hide global livingPlayers during active Commander matches
    const sanitized = {
        ...data,
        games: (data.games || []).map((g: any) =>
            g && g.battleMode === "commander" && !g.over
                ? { ...g, livingPlayers: [] }
                : g,
        ),
    };
    return c.json(sanitized, 200);
});

app.post("/api/spectate_player", async (c) => {
    try {
        const body = (await c.req.json()) as { region?: string; gameId?: string; playerId?: number };
        const region = String(body.region || "local");
        const gameId = String(body.gameId || "");
        const playerId = Number(body.playerId || 0);
        if (!gameId) {
            return c.json({ type: "error", error: "missing_game_id" }, 400);
        }
        const res = await server.spectatePlayer(region, gameId, playerId);
        if (res.error || !res.joinToken || !res.urls?.length) {
            return c.json({ type: "error", error: res.error || "spectate_failed" }, 200);
        }
        return c.json({
            type: "success",
            res: {
                joinToken: res.joinToken,
                urls: res.urls,
                gameId: res.gameId || gameId,
                playerId: res.playerId || playerId,
            },
        }, 200);
    } catch (err) {
        server.logger.warn("/api/spectate_player error:", err);
        return c.json({ type: "error", error: "invalid_request" }, 400);
    }
});

app.post("/api/ai_telemetry", async (c) => {
    try {
        const body = await c.req.json();
        const items = Array.isArray(body?.bots)
            ? body.bots
            : (Array.isArray(body) ? body : (body ? [body] : []));
        server.upsertAiTelemetry(items);
        return c.json({ ok: true, count: items.length }, 200);
    } catch (_) {
        return c.json({ ok: false, error: "invalid_json" }, 400);
    }
});

app.get("/api/ai_telemetry", (c) => {
    return c.json(server.getAiTelemetrySnapshot(), 200);
});

app.get("/api/room_availability", async (c) => {
    const region = c.req.query("region") || undefined;
    const modeIdx = parseInt(c.req.query("mode") || "0", 10) || 0;
    const data = await server.getRoomAvailability(region, modeIdx);
    return c.json(data, 200);
});

app.get("/api/server_perf", async (c) => {
    const region = c.req.query("region") || undefined;
    const data = await server.getServerPerf(region);
    if (!data) {
        return c.json({ ok: false, error: "game_server_unreachable", config: Config.performance }, 503);
    }
    return c.json({
        ok: true,
        ...data,
        stats: {
            ...data.stats,
            apiServerRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        },
    }, 200);
});

app.post("/api/server_perf", async (c) => {
    try {
        const body = (await c.req.json()) as Record<string, any>;
        const region = typeof body.region === "string" ? body.region : undefined;
        const persist = body.persist !== false;
        const patch: Record<string, any> = {};
        if (body.maxConcurrentGames !== undefined) patch.maxConcurrentGames = Number(body.maxConcurrentGames);
        if (body.fairModeSlots !== undefined) patch.fairModeSlots = Boolean(body.fairModeSlots);
        if (body.maxProcessReuses !== undefined) patch.maxProcessReuses = Number(body.maxProcessReuses);
        if (body.minIdleProcs !== undefined) patch.minIdleProcs = Number(body.minIdleProcs);
        if (body.keepAliveTimeoutMs !== undefined) patch.keepAliveTimeoutMs = Number(body.keepAliveTimeoutMs);
        if (body.closeRoomWhenNoRl !== undefined) patch.closeRoomWhenNoRl = Boolean(body.closeRoomWhenNoRl);
        if (body.closeRoomWatchName !== undefined) patch.closeRoomWatchName = String(body.closeRoomWatchName ?? "").trim().slice(0, 32);

        const updated = await server.updateServerPerf(patch, region);
        if (!updated) {
            return c.json({ ok: false, error: "game_server_unreachable" }, 503);
        }
        if (persist && updated.config) {
            Object.assign(Config.performance, updated.config);
            saveConfig(serverConfigPath, { performance: updated.config });
        }
        return c.json({
            ok: true,
            ...updated,
            stats: {
                ...updated.stats,
                apiServerRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
            },
        }, 200);
    } catch (err) {
        server.logger.warn("/api/server_perf error:", err);
        return c.json({ ok: false, error: "invalid_request" }, 400);
    }
});

// not using the middleware here to not add extra indentation... smh
const findGameRateLimit = new HTTPRateLimit(5, 3000);

app.post("/api/find_game", (c) => {
    return c.json({ error: "invalid_protocol" });
});

app.post("/api/find_game_v2", validateParams(zFindGameBody), async (c) => {
    const ip = getHonoIp(c, Config.apiServer.proxyIPHeader);

    if (!ip) {
        return c.json<FindGameResponse>({ type: "error", error: "invalid_ip" }, 500);
    }

    if (findGameRateLimit.isRateLimited(ip)) {
        return c.json<FindGameResponse>({ type: "error", error: "rate_limited" }, 429);
    }

    const banData = await isBanned(ip);
    if (banData) {
        return c.json<FindGameResponse>({
            type: "banned",
            reason: banData.reason,
            permanent: banData.permanent,
            expiresIn: banData.expiresIn,
        });
    }

    const joinToken = randomUUID();
    let user: UsersTableSelect | null = null;

    const sessionId = getCookie(c, "session") ?? null;

    if (sessionId) {
        try {
            const account = await validateSessionToken(sessionId);
            user = account.user;

            if (account.user?.banned) {
                user = null;
            }
        } catch (err) {
            server.logger.error("/api/find_game: Failed to validate session", err);
            user = null;
        }
    }

    if (await isBehindProxy(ip, !user)) {
        return c.json<FindGameResponse>({ type: "error", error: "behind_proxy" });
    }

    const body = c.req.valid("json");

    const mode = server.modes[body.gameModeIdx];
    if (!mode || !mode.enabled) {
        return c.json<FindGameResponse>({ type: "error", error: "mode_disabled" });
    }

    if (server.captchaEnabled && !user) {
        if (!body.turnstileToken) {
            return c.json<FindGameResponse>({ type: "error", error: "invalid_captcha" });
        }

        try {
            if (!(await verifyTurnsStile(body.turnstileToken, ip))) {
                return c.json<FindGameResponse>({ type: "error", error: "invalid_captcha" });
            }
        } catch (err) {
            server.logger.error("/api/find_game: Failed verifying turnstile: ", err);
            return c.json<FindGameResponse>({ type: "error", error: "invalid_captcha" }, 500);
        }
    }

    const playerData = await getFindGamePlayerData([
        {
            joinToken,
            userId: user?.id || null,
            ip,
            botRole: body.botRole,
        },
    ]);

    const data = await server.findGame({
        region: body.region,
        version: body.version,
        mapName: mode.mapName,
        teamMode: mode.teamMode,
        autoFill: true,
        playerData,
    });

    if ("error" in data) {
        return c.json<FindGameResponse>({ type: "error", error: data.error });
    }

    return c.json<FindGameResponse>({
        type: "success",
        res: {
            joinToken,
            urls: data.urls,
        },
    });
});

app.post("/api/report_error", rateLimitMiddleware(5, 60 * 1000), async (c) => {
    const content = await c.req.json();

    let stackTrace: string | undefined;
    if (
        typeof content.data === "object"
        && "stacktrace" in content.data
        && typeof content.data.stacktrace === "string"
        && content.data.stacktrace
    ) {
        stackTrace = `### Stacktrace:\n \`\`\`${content.data.stacktrace.replaceAll("`", "\\`")}\`\`\``;
        delete content.data.stacktrace;
    }

    if (stackTrace) {
        logErrorToWebhook("client", content, stackTrace);
    } else {
        logErrorToWebhook("client", content);
    }
    return c.json({ success: true }, 200);
});

const CLIENT_DIST_CANDIDATES = [
    path.resolve(process.cwd(), "client/dist"),
    path.resolve(import.meta.dirname, "../../../client/dist"),
    path.resolve(import.meta.dirname, "../../client/dist"),
];
const STATIC_MIME_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".wasm": "application/wasm",
    ".ico": "image/x-icon",
};

function resolveClientDistDir(): string | null {
    for (const dir of CLIENT_DIST_CANDIDATES) {
        if (fs.existsSync(path.join(dir, "index.html"))) return dir;
    }
    return null;
}

app.get("*", (c) => {
    const reqPath = c.req.path;
    if (
        reqPath.startsWith("/api/")
        || reqPath.startsWith("/private/")
        || reqPath.startsWith("/team_v2")
    ) {
        return c.text("Not Found", 404);
    }
    const distDir = resolveClientDistDir();
    if (!distDir) {
        return c.text("Web spectate client not built (run: pnpm --dir client build)", 404);
    }
    const rel = reqPath === "/" ? "index.html" : decodeURIComponent(reqPath).replace(/^\/+/, "");
    const resolved = path.resolve(distDir, rel);
    if (!resolved.startsWith(distDir + path.sep) && resolved !== distDir) {
        return c.text("Forbidden", 403);
    }
    let filePath = resolved;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        const indexPath = path.join(filePath, "index.html");
        if (fs.existsSync(indexPath)) {
            filePath = indexPath;
        } else if (!path.extname(rel)) {
            filePath = path.join(distDir, "index.html");
        } else {
            return c.text("Not Found", 404);
        }
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = STATIC_MIME_TYPES[ext] || "application/octet-stream";
    const buf = fs.readFileSync(filePath);
    return new Response(buf, {
        status: 200,
        headers: {
            "Content-Type": mime,
            "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
        },
    });
});

// reset player count to 0 if region seems to be down
setInterval(() => {
    for (const [regionId, region] of server.regions.entries()) {
        if (Date.now() - region.lastUpdateTime > 60000) {
            server.logger.warn(
                `Region ${regionId} has not sent player count in more than 60 seconds`,
            );
            region.playerCount = 0;
        }
    }
}, 60000);

const honoServer = serve({
    fetch: app.fetch,
    port: Config.apiServer.port,
});
injectWebSocket(honoServer);

// run clean up scripts every midnight
new Cron("0 0 * * *", async () => {
    try {
        await cleanupOldLogs();
        await deleteExpiredSessions();
        server.logger.info("Deleted old logs and expired sessions");
    } catch (err) {
        server.logger.error("Failed to run cleanup script", err);
    }
});

server.logger.info(`Survev API Server v${pkgJson.version} - GIT ${GIT_VERSION}`);
server.logger.info(`Listening on ${Config.apiServer.host}:${Config.apiServer.port}`);
server.logger.info("Press Ctrl+C to exit.");
