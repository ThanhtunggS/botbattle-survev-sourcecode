import fs from "node:fs";
import { platform } from "node:os";
import path from "node:path";
import { App, SSLApp, type WebSocket } from "uWebSockets.js";
import type { GameWsDisconnectReason } from "../../../shared/types/api.ts";
import { Logger } from "../../../shared/utils/logger.ts";
import { Config } from "../config.ts";
import { apiPrivateRouter, checkIp } from "../utils/apiRouter.ts";
import { logErrorToWebhook } from "../utils/logger.ts";
import { HTTPRateLimit, WebSocketRateLimit } from "../utils/rateLimit.ts";
import type { SaveGameBody } from "../utils/types.ts";
import { uwsHelpers } from "../utils/uwsHelpers.ts";
import type { Client } from "./client.ts";
import { computePlayerVisionRad } from "./commanderEngine.ts";
import { Game } from "./game.ts";
import {
    type MatchCommanderSummary,
    type MatchSummaryData,
    type ProcessMsg,
    ProcessMsgType,
} from "./ipcTypes.ts";
import { ClientSocket } from "./socket.ts";

function sendMsg(msg: ProcessMsg) {
    if (!process.connected || !process.send) return;
    try {
        process.send(msg, undefined, undefined, (err: Error | null) => {
            if (err) {
                procLogger.warn(`IPC send to parent failed: ${err.message}`);
            }
        });
    } catch (err) {
        procLogger.warn(`IPC send exception: ${(err as Error)?.message ?? err}`);
    }
}

let game: ServerGame | undefined;
let gameWeakRef: WeakRef<ServerGame> | undefined;

const procLogger = new Logger(Config.logging, `GameProc-${process.pid}`);

function broadcastDisconnect(reason: GameWsDisconnectReason) {
    if (game) {
        for (const client of game.clientBarn.clients) {
            client.socket.close(reason);
        }
    }
}
process.on("disconnect", () => {
    broadcastDisconnect("server_restart");
    process.exit();
});

process.on("unhandledRejection", (reason) => {
    procLogger.error("Unhandled promise rejection in game process:", reason);
});

process.on("uncaughtException", async (err) => {
    console.error(err);
    broadcastDisconnect("server_crashed");

    game = undefined;
    await logErrorToWebhook("server", "Game process error", err);

    process.exit(1);
});

function stopGame() {
    game = undefined;

    // make sure game is properly free'd
    // we expose the gc on dev builds
    if (global.gc) {
        setImmediate(async () => {
            await global.gc!({
                execution: "async",
            });
            if (gameWeakRef?.deref()) {
                procLogger.warn("Possible memory leak found, something is keeping a reference to the game object!");
            }
        });
    }
}

//
// Keep saveGame and sendQuestProgress separated from the game class
// This ensures that waiting for the network request doesn't prevent the game instance from being GC'd
//

async function saveGame(gameId: string, values: SaveGameBody["matchData"]) {
    let res: Response | undefined = undefined;
    try {
        res = await apiPrivateRouter.save_game.$post({
            json: {
                matchData: values,
            },
        });
    } catch (err) {
        procLogger.error(`Failed to fetch API save game:`, err);
    }

    if (!res || !res.ok) {
        const region = Config.gameServer.thisRegion.toUpperCase();
        procLogger.error(
            `[${region}] Failed to save game data, saving locally instead`,
        );

        const dir = path.resolve("lost_game_data");
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir);
        }
        fs.writeFileSync(
            path.join(dir, `${gameId}.json`),
            JSON.stringify(values),
            "utf8",
        );
    }
}

async function sendQuestProgress(userId: string, progress: Array<{ id: string; delta: number }>) {
    try {
        const req = await apiPrivateRouter.quest_progress.$post({
            json: {
                userId,
                progress,
            },
        });
        const res = await req.json();
        if (!req.ok || !(res as { success: boolean }).success) {
            procLogger.error(`Failed to save quest progress`, res);
        }
    } catch (err) {
        procLogger.error(`Failed to save quest progress:`, err);
    }
}

/**
 * Implements methods only used when the game is actually running on a server
 */
class ServerGame extends Game {
    private _sentMapLayoutForGameId: string | null = null;
    private _lastUpdateDataMs = 0;
    private _lastSentPhase: string | null = null;

    private _buildMapLayout() {
        const msg = this.map?.msg;
        if (!msg || !msg.width || !msg.height) return undefined;
        const r1 = (n: number) => Math.round(n * 10) / 10;
        return {
            mapName: String(msg.mapName || this.mapName),
            seed: Number(msg.seed || 0),
            width: Number(msg.width),
            height: Number(msg.height),
            shoreInset: Number(msg.shoreInset || 0),
            grassInset: Number(msg.grassInset || 0),
            rivers: (msg.rivers || []).map((r) => ({
                width: Number(r.width || 0),
                looped: !!r.looped,
                points: (r.points || []).map((pt) => ({ x: r1(pt.x), y: r1(pt.y) })),
            })),
            places: (msg.places || []).map((pl) => ({
                name: String(pl.name || ""),
                pos: { x: pl.pos.x, y: pl.pos.y },
            })),
            groundPatches: (msg.groundPatches || []).map((gp) => ({
                bound: gp.bound,
                color: Number(gp.color || 0),
                roughness: Number(gp.roughness || 0),
                offsetDist: Number(gp.offsetDist || 0),
                order: gp.order,
                useAsMapShape: gp.useAsMapShape,
            })),
            objects: (msg.objects || []).map((o) => ({
                pos: { x: r1(o.pos.x), y: r1(o.pos.y) },
                scale: Math.round(Number(o.scale || 1) * 100) / 100,
                type: String(o.type || ""),
                ori: Number(o.ori || 0),
            })),
        };
    }

    override updateData() {
        const nowMs = Date.now();
        const needsMapLayout = Boolean(this.map?.msg && this._sentMapLayoutForGameId !== this.id);
        const phaseChanged = this._lastSentPhase !== this.commanderPhase;
        if (
            !this.over
            && !this.stopped
            && !needsMapLayout
            && !phaseChanged
            && (nowMs - this._lastUpdateDataMs) < 75
        ) {
            return;
        }
        let mapLayout = undefined;
        if (needsMapLayout) {
            mapLayout = this._buildMapLayout();
            if (mapLayout) {
                this._sentMapLayoutForGameId = this.id;
            }
        }
        this._lastUpdateDataMs = nowMs;
        this._lastSentPhase = this.commanderPhase;
        sendMsg({
            type: ProcessMsgType.UpdateData,
            id: this.id,
            teamMode: this.teamMode,
            mapName: this.mapName,
            canJoin: this.canJoin,
            aliveCount: this.aliveCount,
            startedTime: this.startedTime,
            stopped: this.stopped,
            timeRunning: this.timeRunning,
            mapWidth: this.map ? this.map.width : 0,
            mapHeight: this.map ? this.map.height : 0,
            gas: this.gas
                ? {
                    mode: this.gas.mode,
                    currentPos: {
                        x: Math.round(this.gas.currentPos.x * 10) / 10,
                        y: Math.round(this.gas.currentPos.y * 10) / 10,
                    },
                    currentRad: Math.round(this.gas.currentRad * 10) / 10,
                    posNew: {
                        x: Math.round(this.gas.posNew.x * 10) / 10,
                        y: Math.round(this.gas.posNew.y * 10) / 10,
                    },
                    radNew: Math.round(this.gas.radNew * 10) / 10,
                }
                : {
                    mode: 0,
                    currentPos: { x: 0, y: 0 },
                    currentRad: 0,
                    posNew: { x: 0, y: 0 },
                    radNew: 0,
                },
            livingPlayers: this.playerBarn.livingPlayers.map(p => {
                return {
                    id: p.__id,
                    userId: p.userId,
                    name: p.name,
                    disconnected: p.disconnected,
                    teamId: p.teamId,
                    groupId: p.groupId,
                    pos: {
                        x: Math.round(p.pos.x * 10) / 10,
                        y: Math.round(p.pos.y * 10) / 10,
                    },
                    health: Math.round(p.health),
                    kills: p.kills,
                    layer: p.layer,
                    weapon: p.activeWeapon || "fists",
                    downed: p.downed,
                    commanderId: p.commanderId || undefined,
                    commanderName: p.commanderName || undefined,
                    botUnitId: p.botUnitId || undefined,
                    botLabel: p.botLabel || undefined,
                    isWarGeneral: p.isWarGeneral || undefined,
                    scope: p.scope || "1xscope",
                    zoom: Math.round((p.zoom || 28) * 10) / 10,
                    visionRad: computePlayerVisionRad(p.zoom, p.scope),
                    occupiedBuildingId: this.isCommanderMode ? p.occupiedBuildingId : undefined,
                    inBush: this.isCommanderMode ? p.inBush : undefined,
                    inSmoke: this.isCommanderMode ? p.inSmoke : undefined,
                    recentlyFired: this.botBattle ? (this.timeRunning - p.lastShotTime) <= 1.8 : undefined,
                    dir: this.botBattle
                        ? { x: Math.round(p.dir.x * 100) / 100, y: Math.round(p.dir.y * 100) / 100 }
                        : undefined,
                    order: this.isCommanderMode ? (p.commanderOrder ?? null) : undefined,
                };
            }),
            mapLayout,
            over: this.over,
            winningTeamId: this.winningTeamId,
            endReason: this.endReason || undefined,
            fallenGeneralFactionId: this.fallenGeneralFactionId || undefined,
            botBattleRoomCode: this.botBattle?.roomCode,
            battleMode: this.botBattle?.battleMode,
            commanderState: this.isCommanderMode
                ? {
                    phase: this.commanderPhase,
                    deployTimeLeft: Math.round(this.deployTimeLeft * 10) / 10,
                    readyCommanders: [...this.commanderReadySet],
                    deploymentZones: this.deploymentZones,
                    airdrops: this.airdropBarn.airdrops.map((ad) => ({
                        id: ad.__id,
                        pos: { x: Math.round(ad.pos.x * 10) / 10, y: Math.round(ad.pos.y * 10) / 10 },
                        landed: ad.landed,
                    })),
                    smokes: this.smokeBarn.smokes.map((sm) => ({
                        pos: { x: Math.round(sm.pos.x * 10) / 10, y: Math.round(sm.pos.y * 10) / 10 },
                        rad: Math.round(sm.rad * 10) / 10,
                        layer: sm.layer,
                    })),
                }
                : undefined,
            smokes: this.botBattle
                ? this.smokeBarn.smokes.map((sm) => ({
                    pos: { x: Math.round(sm.pos.x * 10) / 10, y: Math.round(sm.pos.y * 10) / 10 },
                    rad: Math.round(sm.rad * 10) / 10,
                    layer: sm.layer,
                }))
                : undefined,
            airdrops: this.botBattle
                ? this.airdropBarn.airdrops.map((ad) => ({
                    id: ad.__id,
                    pos: { x: Math.round(ad.pos.x * 10) / 10, y: Math.round(ad.pos.y * 10) / 10 },
                    landed: ad.landed,
                }))
                : undefined,
            factionStats: this.botBattle
                ? this.playerBarn.teams.map((t) => {
                    let alive = 0;
                    let downed = 0;
                    let dead = 0;
                    let kills = 0;
                    let damageDealt = 0;
                    let generalsAlive = 0;
                    let generalsTotal = 0;
                    for (const p of t.players) {
                        kills += p.kills;
                        damageDealt += Math.round(p.damageDealt || 0);
                        if (p.isWarGeneral) {
                            generalsTotal++;
                            if (!p.dead) generalsAlive++;
                        }
                        if (p.dead) {
                            dead++;
                        } else {
                            alive++;
                            if (p.downed) downed++;
                        }
                    }
                    return {
                        teamId: t.id,
                        alive,
                        downed,
                        dead,
                        total: t.players.length,
                        kills,
                        damageDealt,
                        generalsAlive: this.isWarGeneralMode ? generalsAlive : undefined,
                        generalsTotal: this.isWarGeneralMode ? generalsTotal : undefined,
                    };
                })
                : undefined,
            matchSummary: this.over && this.botBattle
                ? this._buildMatchSummary()
                : undefined,
        });
        if (this.stopped) {
            stopGame();
        }
    }

    private _buildMatchSummary(): MatchSummaryData {
        const cmdMap = new Map<string, MatchCommanderSummary>();
        const units = this.playerBarn.players.map((p) => {
            const cmdId = p.commanderId || p.name || `u_${p.__id}`;
            const cmdName = p.commanderName || p.name || "Chỉ huy";
            const key = `${p.teamId}:${cmdId}`;
            let cs = cmdMap.get(key);
            if (!cs) {
                cs = {
                    teamId: p.teamId,
                    commanderId: p.commanderId || "",
                    commanderName: cmdName,
                    generalName: undefined,
                    generalKills: 0,
                    generalDamage: 0,
                    generalAlive: false,
                    hasGeneral: false,
                    botKills: 0,
                    botDamage: 0,
                    botsAlive: 0,
                    botsTotal: 0,
                    totalKills: 0,
                    totalDamage: 0,
                    bestBotName: "",
                    bestBotKills: -1,
                    bestBotDamage: -1,
                };
                cmdMap.set(key, cs);
            }
            const dmg = Math.round(p.damageDealt || 0);
            if (p.isWarGeneral) {
                cs.hasGeneral = true;
                cs.generalName = p.name;
                cs.generalKills += p.kills;
                cs.generalDamage += dmg;
                if (!p.dead) cs.generalAlive = true;
            } else {
                cs.botsTotal += 1;
                if (!p.dead) cs.botsAlive += 1;
                cs.botKills += p.kills;
                cs.botDamage += dmg;
                const score = p.kills * 1000 + dmg;
                const bestScore = cs.bestBotKills * 1000 + cs.bestBotDamage;
                if (score > bestScore) {
                    cs.bestBotName = p.botLabel || p.name;
                    cs.bestBotKills = p.kills;
                    cs.bestBotDamage = dmg;
                }
            }
            cs.totalKills += p.kills;
            cs.totalDamage += dmg;

            return {
                id: p.__id,
                name: p.name,
                botLabel: p.botLabel || (p.isWarGeneral ? "Chủ Tướng" : p.name),
                teamId: p.teamId,
                commanderId: p.commanderId || "",
                commanderName: cmdName,
                isWarGeneral: Boolean(p.isWarGeneral),
                kills: p.kills,
                damageDealt: dmg,
                damageTaken: Math.round(p.damageTaken || 0),
                timeAlive: Math.round(p.timeAlive || 0),
                dead: Boolean(p.dead),
                weapon: p.activeWeapon || "fists",
            };
        });

        const commanders = [...cmdMap.values()].map((c) => ({
            ...c,
            bestBotKills: Math.max(0, c.bestBotKills),
            bestBotDamage: Math.max(0, c.bestBotDamage),
        })).sort((a, b) => (
            a.teamId - b.teamId
            || b.totalKills - a.totalKills
            || b.totalDamage - a.totalDamage
        ));

        const topUnits = units
            .sort((a, b) => (
                (b.kills * 1000 + b.damageDealt) - (a.kills * 1000 + a.damageDealt)
                || Number(b.isWarGeneral) - Number(a.isWarGeneral)
            ))
            .slice(0, 12);

        return {
            durationSec: Math.round(this.startedTime || this.timeRunning || 0),
            mapName: String(this.mapName || "main"),
            battleMode: this.botBattle?.battleMode || "normal",
            endReason: String(this.endReason || ""),
            fallenGeneralFactionId: Number(this.fallenGeneralFactionId || 0),
            commanders,
            topUnits,
        };
    }

    override _saveGameToDatabase() {
        // Skip database persistence & lost_game_data disk writes when DB is disabled
        if (!Config.database.enabled) return;

        // don't save games that never started
        if (!this.started) return;

        const players = this.modeManager.getPlayersSortedByRank();
        /**
         * teamTotal is for total teams that started the match, i hope?
         *
         * it also seems to be unused by the client so we could also remove it?
         */
        const teamTotal = new Set(players.map(({ player }) => player.teamId)).size;

        const teamKills = players.reduce(
            (acc, curr) => {
                acc[curr.player.teamId] = (acc[curr.player.teamId] ?? 0) + curr.player.kills;
                return acc;
            },
            {} as Record<string, number>,
        );

        const values: SaveGameBody["matchData"] = players.map(({ player, rank }) => {
            return {
                // *NOTE: userId is optional; we save the game stats for non logged users too
                userId: player.userId,
                region: Config.gameServer.thisRegion,
                username: player.name,
                playerId: player.matchDataId,
                teamMode: this.teamMode,
                teamCount: player.group?.players.length ?? 1,
                teamTotal: teamTotal,
                teamId: player.teamId,
                timeAlive: Math.round(player.timeAlive),
                died: player.dead,
                kills: player.kills,
                team_kills: teamKills[player.groupId] ?? 0,
                damageDealt: Math.round(player.damageDealt),
                damageTaken: Math.round(player.damageTaken),
                killerId: player.killedBy?.matchDataId || 0,
                gameId: this.id,
                mapId: this.map.mapId,
                mapSeed: this.map.seed,
                killedIds: player.killedIds,
                rank: rank,
                ip: player.client.ip,
                findGameIp: player.client.findGameIp,
                role: player.role,
            };
        });

        // only save the game if it has more than 2 players lol
        if (values.length < 2) return;
        saveGame(this.id, values);
    }

    override sendQuestProgress(userId: string, progress: Array<{ id: string; delta: number }>) {
        if (!Config.database.enabled) return;
        sendQuestProgress(userId, progress);
    }
}

let lastMsgTime = Date.now();
let currentCloseRoomWhenNoRl = Config.performance?.closeRoomWhenNoRl ?? false;
let currentCloseRoomWatchName = String((Config.performance as any)?.closeRoomWatchName ?? "").trim();
process.on("message", (msg: ProcessMsg) => {
    lastMsgTime = Date.now();

    if (msg.type === ProcessMsgType.UpdatePerf) {
        currentCloseRoomWhenNoRl = Boolean(msg.closeRoomWhenNoRl);
        if (msg.closeRoomWatchName !== undefined) {
            currentCloseRoomWatchName = String(msg.closeRoomWatchName ?? "").trim();
        }
        if (game) {
            game.closeRoomWhenNoRl = currentCloseRoomWhenNoRl;
            game.closeRoomWatchName = currentCloseRoomWatchName;
        }
        return;
    }

    if (msg.type === ProcessMsgType.Create && !game) {
        if (msg.closeRoomWhenNoRl !== undefined) {
            currentCloseRoomWhenNoRl = Boolean(msg.closeRoomWhenNoRl);
        }
        if (msg.closeRoomWatchName !== undefined) {
            currentCloseRoomWatchName = String(msg.closeRoomWatchName ?? "").trim();
        }
        game = new ServerGame(msg.id, msg.config);
        game.closeRoomWhenNoRl = currentCloseRoomWhenNoRl;
        game.closeRoomWatchName = currentCloseRoomWatchName;
        gameWeakRef = new WeakRef(game);
    }

    if (!game) return;

    switch (msg.type) {
        case ProcessMsgType.AddJoinToken:
            game.addJoinTokens(msg.tokens, msg.autoFill);
            break;
        case ProcessMsgType.AddSpectateToken:
            game.addSpectateToken(msg.token, msg.data);
            break;
        case ProcessMsgType.CommanderAction:
            game.applyCommanderAction(msg.payload);
            break;
    }
});

setInterval(() => {
    const childKeepAliveTimeoutMs = Math.max(45000, (Config.performance?.keepAliveTimeoutMs ?? 30000) + 15000);
    if (Date.now() - lastMsgTime > childKeepAliveTimeoutMs) {
        console.log(`Game process has not received a message in ${Math.round(childKeepAliveTimeoutMs / 1000)} seconds, exiting`);
        process.exit();
    }

    if (game) {
        game?.updateData();
    } else {
        sendMsg({
            type: ProcessMsgType.KeepAlive,
        });
    }
}, 5000);

// Fast live-spectate snapshot update (10 Hz for all BotBattle rooms, 2 Hz otherwise)
let _snapshotTick = 0;
setInterval(() => {
    if (!game || game.stopped) return;
    _snapshotTick++;
    if (game.botBattle || _snapshotTick % 5 === 0) {
        game.updateData();
    }
}, 100);

let setGameInterval: (cb: () => void, time: number) => void = setInterval;
if (platform() === "win32") {
    const NanoTimer = (await import("nanotimer")).default;
    // setInterval on windows sucks
    // and doesn't give accurate timings
    setGameInterval = (cb: () => void, time: number) => {
        new NanoTimer().setInterval(cb, [], `${time}m`);
    };
}

setGameInterval(() => {
    game?.update();
}, 1000 / Config.gameTps);

setGameInterval(() => {
    game?.netSync();
}, 1000 / Config.netSyncTps);

interface GameSocketData {
    ip: string;
    rateLimit: Record<symbol, number>;
    disconnectReason?: GameWsDisconnectReason;
    clientSocket?: UwsSocket;
}

class UwsSocket extends ClientSocket<Client> {
    private _socket: WebSocket<GameSocketData>;
    private _ip: string;

    _closed = false;
    constructor(socket: WebSocket<GameSocketData>, ip: string) {
        super();
        this._socket = socket;
        this._ip = ip;
    }

    ip(): string {
        return this._ip;
    }

    closed(): boolean {
        return this._closed;
    }

    send(data: Uint8Array<ArrayBuffer>): void {
        if (this._closed) return;
        this._socket.send(data, true, false);
    }

    close(reason?: GameWsDisconnectReason): void {
        if (this._closed) return;
        this._closed = true;
        this._socket.end(reason ? 3000 : 0, reason);
    }
}

const app = Config.gameServer.ssl
    ? SSLApp({
        key_file_name: Config.gameServer.ssl.keyFile,
        cert_file_name: Config.gameServer.ssl.certFile,
    })
    : App();

const gameHTTPRateLimit = new HTTPRateLimit(120, 1000);
const gameWsRateLimit = new WebSocketRateLimit(500, 1000, 256);

app.ws<GameSocketData>("/play", {
    idleTimeout: 30,
    maxPayloadLength: 1024,

    async upgrade(res, req, context): Promise<void> {
        res.onAborted((): void => {
            res.aborted = true;
        });
        const wskey = req.getHeader("sec-websocket-key");
        const wsProtocol = req.getHeader("sec-websocket-protocol");
        const wsExtensions = req.getHeader("sec-websocket-extensions");

        if (!game) {
            procLogger.warn("Websocket upgrade closed: process not running a game");
            if (!res.aborted) {
                res.cork(() => {
                    if (!res.aborted) res.end();
                });
            }
            return;
        }

        const ip = uwsHelpers.getIp(res, req, Config.gameServer.proxyIPHeader);

        if (!ip) {
            game.logger.warn("Invalid IP Found");
            if (!res.aborted) {
                res.cork(() => {
                    if (!res.aborted) res.end();
                });
            }
            return;
        }

        if (!game.botBattle && (gameHTTPRateLimit.isRateLimited(ip) || gameWsRateLimit.isIpRateLimited(ip))) {
            res.cork(() => {
                game!.logger.warn("Websocket upgrade closed: Rate limited");
                res.writeStatus("429 Too Many Requests");
                res.write("429 Too Many Requests");
                res.end();
            });
            return;
        }

        gameWsRateLimit.ipConnected(ip);

        let disconnectReason: GameWsDisconnectReason | undefined = undefined;

        const ipData = await checkIp(ip);

        if (ipData?.banned) {
            disconnectReason = "ip_banned";
        } else if (ipData?.behindProxy) {
            disconnectReason = "behind_proxy";
        }

        if (res.aborted) return;
        res.cork(() => {
            if (res.aborted) return;
            res.upgrade<GameSocketData>(
                {
                    rateLimit: {},
                    ip,
                    disconnectReason,
                    clientSocket: undefined as unknown as UwsSocket,
                },
                wskey,
                wsProtocol,
                wsExtensions,
                context,
            );
        });
    },

    open(socket: WebSocket<GameSocketData>) {
        const data = socket.getUserData();

        if (data.disconnectReason) {
            socket.end(3000, data.disconnectReason);
            return;
        }

        data.clientSocket = new UwsSocket(socket, data.ip);
    },

    message(socket: WebSocket<GameSocketData>, message) {
        const data = socket.getUserData();
        if (!game || !data.clientSocket) {
            if (data.clientSocket) {
                data.clientSocket.close();
            } else {
                socket.close();
            }
            return;
        }
        if (gameWsRateLimit.isRateLimited(socket.getUserData().rateLimit)) {
            procLogger.warn("Game websocket rate limited, closing socket.");
            socket.end(3000, "rate_limited");
            return;
        }
        game.clientBarn.handleMsg(message, data.clientSocket);
    },

    close(socket: WebSocket<GameSocketData>) {
        const data = socket.getUserData();
        gameWsRateLimit.ipDisconnected(data.ip);
        if (data.clientSocket) {
            data.clientSocket._closed = true;
            game?.clientBarn?.handleSocketClose(data.clientSocket);
        }
    },
});

const port = parseInt(process.argv[2]);

app.listen(Config.gameServer.host, port, 1, (socket) => {
    if (!socket) {
        throw new Error(`Port ${port} is already in use`);
    }

    procLogger.info(
        `Listening on ${Config.gameServer.host}:${port}`,
    );
});
