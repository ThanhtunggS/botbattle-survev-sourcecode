import { Cron } from "croner";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { App, SSLApp, type WebSocket } from "uWebSockets.js";
import { z } from "zod";
import pkgJson from "../../package.json" with { type: "json" };
import { GameConfig } from "../../shared/gameConfig.ts";
import { Config } from "./config.ts";
import { GameProcess, GameProcessManager, ProcState } from "./game/gameProcessManager.ts";
import { apiPrivateRouter } from "./utils/apiRouter.ts";
import { GIT_VERSION } from "./utils/gitRevision.ts";
import { logErrorToWebhook, ServerLogger } from "./utils/logger.ts";
import { HTTPRateLimit, WebSocketRateLimit } from "./utils/rateLimit.ts";
import {
    type CreateBotBattleGameBody,
    type CreateBotBattleGameRes,
    type FindGamePrivateBody,
    type FindGamePrivateRes,
    type SaveGameBody,
    type SpectateGamePrivateBody,
    type SpectateGamePrivateRes,
    zCommanderActionPrivateBody,
    zCreateBotBattleGameBody,
    zFindGamePrivateBody,
    zSpectateGamePrivateBody,
} from "./utils/types.ts";
import { uwsHelpers } from "./utils/uwsHelpers.ts";

process.on("unhandledRejection", (reason) => {
    console.error("[GameServer] Unhandled promise rejection:", reason);
    void logErrorToWebhook("server", "Game server unhandledRejection:", reason);
});

process.on("uncaughtException", async (err) => {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ERR_IPC_CHANNEL_CLOSED" || code === "EPIPE" || code === "ECONNRESET") {
        console.warn("[GameServer] Ignored transient network/IPC uncaughtException:", err.message);
        return;
    }

    console.error(err);

    await logErrorToWebhook("server", "Game server error:", err);

    process.exit(1);
});

class GameServer {
    readonly logger = new ServerLogger("GameServer");

    readonly region = Config.regions[Config.gameServer.thisRegion];
    readonly regionId = Config.gameServer.thisRegion;

    readonly manager = new GameProcessManager();

    getUrlsForGame(game: GameProcess) {
        const protocol = this.region.https ? "wss" : "ws";
        const mainPortUrl = new URL(`${protocol}://${this.region.address}/play`);

        const gamePortUrl = new URL(mainPortUrl.toString());
        gamePortUrl.port = game.port.toString();

        return [gamePortUrl.toString()];
    }

    async findGame(body: FindGamePrivateBody): Promise<FindGamePrivateRes> {
        if (body.version !== GameConfig.protocolVersion) {
            return { error: "invalid_protocol" };
        }

        if (body.region !== this.regionId) {
            return { error: "invalid_region" };
        }

        const game = await this.manager.findGame({
            region: body.region,
            version: body.version,
            autoFill: body.autoFill,
            mapName: body.mapName,
            teamMode: body.teamMode,
            playerData: body.playerData,
        });
        if (!game) {
            return {
                error: "full",
            };
        }

        return {
            urls: this.getUrlsForGame(game),
        };
    }

    async createBotBattleGame(body: CreateBotBattleGameBody): Promise<CreateBotBattleGameRes> {
        if (body.region !== this.regionId) {
            return { error: "invalid_region" };
        }
        const game = await this.manager.createBotBattleGame(body);
        if (!game) {
            return { error: "full" };
        }
        return {
            gameId: game.gameData.id,
            roomCode: body.roomCode,
            urls: this.getUrlsForGame(game),
        };
    }

    async findGameToSpectate(body: SpectateGamePrivateBody): Promise<SpectateGamePrivateRes> {
        const data = await this.manager.findGamesWithPlayer(body);

        return {
            players: data.map((d) => {
                return {
                    gameId: d.game.gameData.id,
                    mapName: d.game.gameData.mapName,
                    teamMode: d.game.gameData.teamMode,
                    data: {
                        joinToken: d.joinToken,
                        urls: this.getUrlsForGame(d.game),
                    },
                };
            }),
        };
    }

    async sendData() {
        try {
            await apiPrivateRouter.update_region.$post({
                json: {
                    data: {
                        playerCount: this.manager.getPlayerCount(),
                    },
                    regionId: Config.gameServer.thisRegion,
                },
            });
        } catch (err) {
            this.logger.error(`Failed to update region: `, err);
        }
    }

    async tryToSaveLostGames() {
        if (!Config.database.enabled) return;

        const dir = path.resolve("lost_game_data");

        if (!existsSync(dir)) return;

        const allFiles = await fs.readdir(dir);
        const files = allFiles.slice(0, 50);
        const games: SaveGameBody["matchData"] = [];
        const validFiles: string[] = [];

        for (const fileName of files) {
            const filePath = path.resolve(dir, fileName);
            try {
                const raw = await fs.readFile(filePath, "utf8");
                const data = JSON.parse(raw);
                if (Array.isArray(data)) {
                    games.push(...data);
                    validFiles.push(filePath);
                }
            } catch (err) {
                this.logger.warn(`Skipping invalid lost game file ${fileName}:`, err);
            }
        }

        if (games.length < 2) return;

        this.logger.info(`${games.length} lost games found, trying to save...`);

        let res: Response | undefined = undefined;
        try {
            res = await apiPrivateRouter.save_game.$post({
                json: {
                    matchData: games,
                },
            });
        } catch (err) {
            this.logger.error(`Failed to fetch API save game:`, err);
        }

        if (res?.ok) {
            this.logger.info(`successfully saved lost games!`);
            // if we successfully saved the games we can remove them
            for (const filePath of validFiles) {
                try {
                    await fs.rm(filePath);
                } catch {
                    // ignore already removed
                }
            }
        }
    }
}

const server = new GameServer();

if (process.env.NODE_ENV !== "production") {
    server.manager.newGame(Config.modes[0]);
}

const app = Config.gameServer.ssl
    ? SSLApp({
        key_file_name: Config.gameServer.ssl.keyFile,
        cert_file_name: Config.gameServer.ssl.certFile,
    })
    : App();

app.get("/health", (res) => {
    res.onAborted(() => {
        res.aborted = true;
    });
    if (res.aborted) return;
    res.cork(() => {
        if (res.aborted) return;
        res.writeStatus("200 OK");
        res.write("OK");
        res.end();
    });
});

app.get("/private/status", (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });
    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }

    uwsHelpers.returnJson(res, {
        gameCount: server.manager.processes.length,
        games: server.manager.processes.map(p => {
            return {
                state: ProcState[p.state],
                reusedCount: p.reusedCount,
                avaliableSlots: p.avaliableSlots,
                port: p.port,
                gameData: p.gameData,
            };
        }),
    });
});

app.post("/api/find_game", async (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });

    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }

    try {
        const body = await uwsHelpers.getJsonBody(res, zFindGamePrivateBody);
        const result = await server.findGame(body);
        uwsHelpers.returnJson(res, result);
    } catch (error) {
        if ((error as Error)?.message !== "Request aborted") {
            server.logger.warn("/api/find_game error: ", error);
        }
        if (!res.aborted) {
            res.cork(() => {
                if (!res.aborted) {
                    res.writeStatus("500 Internal Server Error").end("500 Internal Server Error");
                }
            });
        }
    }
});

app.post("/api/spectate_game", async (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });

    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }

    try {
        const body = await uwsHelpers.getJsonBody(res, zSpectateGamePrivateBody);
        const result = await server.findGameToSpectate(body);
        uwsHelpers.returnJson(res, result);
    } catch (error) {
        if ((error as Error)?.message !== "Request aborted") {
            server.logger.warn("/api/spectate_game error: ", error);
        }
        if (!res.aborted) {
            res.cork(() => {
                if (!res.aborted) {
                    res.writeStatus("500 Internal Server Error").end("500 Internal Server Error");
                }
            });
        }
    }
});

app.get("/private/live_games", (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });
    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }
    uwsHelpers.returnJson(res, {
        games: server.manager.getLiveGames(),
        ts: Date.now(),
    });
});

app.get("/private/perf", (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });
    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }
    uwsHelpers.returnJson(res, server.manager.getPerfStatus());
});

const zUpdatePerfBody = z.object({
    maxConcurrentGames: z.number().int().min(0).max(64).optional(),
    fairModeSlots: z.boolean().optional(),
    maxProcessReuses: z.number().int().min(0).max(200).optional(),
    minIdleProcs: z.number().int().min(0).max(8).optional(),
    keepAliveTimeoutMs: z.number().int().min(10000).max(120000).optional(),
    closeRoomWhenNoRl: z.boolean().optional(),
    closeRoomWatchName: z.string().max(32).optional(),
});

app.post("/private/perf", async (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });
    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }
    try {
        const body = await uwsHelpers.getJsonBody(res, zUpdatePerfBody);
        server.manager.updatePerfConfig(body);
        uwsHelpers.returnJson(res, server.manager.getPerfStatus());
    } catch (error) {
        if ((error as Error)?.message !== "Request aborted") {
            server.logger.warn("/private/perf error: ", error);
        }
        if (!res.aborted) {
            res.cork(() => {
                if (!res.aborted) {
                    res.writeStatus("500 Internal Server Error").end("500 Internal Server Error");
                }
            });
        }
    }
});

const zRoomAvailBody = z.object({
    teamMode: z.number().int().min(1).max(4).default(1),
    mapName: z.string().default("main"),
});

app.post("/private/room_availability", async (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });
    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }
    try {
        const body = await uwsHelpers.getJsonBody(res, zRoomAvailBody);
        uwsHelpers.returnJson(res, server.manager.getRoomAvailability(body.teamMode, body.mapName));
    } catch (error) {
        if ((error as Error)?.message !== "Request aborted") {
            server.logger.warn("/private/room_availability error: ", error);
        }
        if (!res.aborted) {
            res.cork(() => {
                if (!res.aborted) {
                    res.writeStatus("500 Internal Server Error").end("500 Internal Server Error");
                }
            });
        }
    }
});

app.post("/private/create_botbattle_game", async (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });

    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }

    try {
        const body = await uwsHelpers.getJsonBody(res, zCreateBotBattleGameBody);
        const result = await server.createBotBattleGame(body);
        uwsHelpers.returnJson(res, result);
    } catch (error) {
        if ((error as Error)?.message !== "Request aborted") {
            server.logger.warn("/private/create_botbattle_game error: ", error);
        }
        if (!res.aborted) {
            res.cork(() => {
                if (!res.aborted) {
                    res.writeStatus("500 Internal Server Error").end("500 Internal Server Error");
                }
            });
        }
    }
});

const zSpectatePlayerPrivateBody = z.object({
    gameId: z.string(),
    playerId: z.number().optional().default(0),
    allowedTeamId: z.number().int().min(1).max(5).optional(),
});

app.post("/private/commander_action", async (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });
    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }
    try {
        const body = await uwsHelpers.getJsonBody(res, zCommanderActionPrivateBody);
        const result = server.manager.sendCommanderAction(body);
        uwsHelpers.returnJson(res, result);
    } catch (error) {
        if ((error as Error)?.message !== "Request aborted") {
            server.logger.warn("/private/commander_action error: ", error);
        }
        if (!res.aborted) {
            res.cork(() => {
                if (!res.aborted) {
                    res.writeStatus("500 Internal Server Error").end("500 Internal Server Error");
                }
            });
        }
    }
});

app.post("/private/spectate_player", async (res, req) => {
    res.onAborted(() => {
        res.aborted = true;
    });

    if (req.getHeader("survev-api-key") !== Config.secrets.SURVEV_API_KEY) {
        uwsHelpers.forbidden(res);
        return;
    }

    try {
        const body = await uwsHelpers.getJsonBody(res, zSpectatePlayerPrivateBody);
        const result = server.manager.spectatePlayerInGame(body.gameId, body.playerId, body.allowedTeamId);
        if ("error" in result) {
            uwsHelpers.returnJson(res, { error: result.error });
            return;
        }
        uwsHelpers.returnJson(res, {
            joinToken: result.joinToken,
            urls: server.getUrlsForGame(result.game),
            playerId: result.playerId,
            gameId: body.gameId,
        });
    } catch (error) {
        if ((error as Error)?.message !== "Request aborted") {
            server.logger.warn("/private/spectate_player error: ", error);
        }
        if (!res.aborted) {
            res.cork(() => {
                if (!res.aborted) {
                    res.writeStatus("500 Internal Server Error").end("500 Internal Server Error");
                }
            });
        }
    }
});

const pingHTTPRateLimit = new HTTPRateLimit(1, 3000);
const pingWsRateLimit = new WebSocketRateLimit(50, 1000, 10);

interface pingSocketData {
    rateLimit: Record<symbol, number>;
    ip: string;
}

// ping test
app.ws<pingSocketData>("/ptc", {
    idleTimeout: 10,
    maxPayloadLength: 2,

    upgrade(res, req, context) {
        res.onAborted((): void => {});

        const ip = uwsHelpers.getIp(res, req, Config.gameServer.proxyIPHeader);

        if (!ip) {
            server.logger.warn("Invalid IP Found:", ip);
            res.end();
            return;
        }

        if (pingHTTPRateLimit.isRateLimited(ip) || pingWsRateLimit.isIpRateLimited(ip)) {
            res.writeStatus("429 Too Many Requests");
            res.write("429 Too Many Requests");
            res.end();
            return;
        }
        pingWsRateLimit.ipConnected(ip);

        res.upgrade(
            {
                rateLimit: {},
                ip,
            },
            req.getHeader("sec-websocket-key"),
            req.getHeader("sec-websocket-protocol"),
            req.getHeader("sec-websocket-extensions"),
            context,
        );
    },

    message(socket: WebSocket<pingSocketData>, message) {
        if (pingWsRateLimit.isRateLimited(socket.getUserData().rateLimit)) {
            server.logger.warn("Ping websocket rate limited, closing socket.");
            socket.close();
            return;
        }
        socket.send(message, true, false);
    },

    close(ws) {
        pingWsRateLimit.ipDisconnected(ws.getUserData().ip);
    },
});

server.sendData();
setInterval(() => {
    server.sendData();
}, 20 * 1000);

app.listen(Config.gameServer.host, Config.gameServer.port, 1, (socket) => {
    if (!socket) {
        throw new Error(`Port ${Config.gameServer.port} is already in use`);
    }
    server.logger.info(`Survev Game Server v${pkgJson.version} - GIT ${GIT_VERSION}`);
    server.logger.info(
        `Listening on ${Config.gameServer.host}:${Config.gameServer.port}`,
    );
    server.logger.info("Press Ctrl+C to exit.");
});

// try to save lost games every hour
new Cron("0 * * * *", async () => {
    try {
        await server.tryToSaveLostGames();
    } catch (err) {
        server.logger.error("Failed to save lost games", err);
    }
});
