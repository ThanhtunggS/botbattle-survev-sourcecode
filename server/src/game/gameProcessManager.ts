import { type ChildProcess, fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { type MapDefKey, MapDefs } from "../../../shared/defs/mapDefs.ts";
import type { TeamMode } from "../../../shared/gameConfig.ts";
import { util } from "../../../shared/utils/util.ts";
import { Config } from "../config.ts";
import { ServerLogger } from "../utils/logger.ts";
import {
    type CommanderActionPrivateBody,
    type CreateBotBattleGameBody,
    type FindGamePrivateBody,
    type ServerGameConfig,
    type SpectateGamePrivateBody,
} from "../utils/types.ts";
import type { SpectateTokenData } from "./game.ts";
import { type GameData, type LiveMapLayout, type ProcessMsg, ProcessMsgType } from "./ipcTypes.ts";

let procFile: string;
let procArgv: string[];

if (import.meta.filename.endsWith(".ts")) {
    procFile = "src/game/gameProcess.ts";
    procArgv = ["--expose-gc", "--import", "tsx"];
} else {
    procArgv = ["--expose-gc"];
    procFile = "dist/gameProcess.js";
}

export enum ProcState {
    Idle,
    CreatingGame,
    Running,
}

export class GameProcess {
    process: ChildProcess;
    port: number;

    gameData: GameData = {
        id: "",
        teamMode: 0 as TeamMode,
        mapName: "" as MapDefKey,
        canJoin: false,
        aliveCount: 0,
        startedTime: 0,
        stopped: false,
        timeRunning: 0,
        mapWidth: 0,
        mapHeight: 0,
        gas: {
            mode: 0,
            currentPos: { x: 0, y: 0 },
            currentRad: 0,
            posNew: { x: 0, y: 0 },
            radNew: 0,
        },
        livingPlayers: [],
    };

    mapLayout?: LiveMapLayout;

    state = ProcState.Idle;

    createdTime = Date.now();

    stoppedTime = Date.now();
    lastMsgTime = Date.now();

    manager: GameProcessManager;

    onCreatedCbs: Array<(_proc: GameProcess | undefined) => void> = [];

    avaliableSlots = 0;

    reusedCount = 0;

    disposed = false;
    portReleased = false;

    constructor(
        manager: GameProcessManager,
        id: string,
        config: ServerGameConfig,
        port: number,
    ) {
        this.manager = manager;
        this.port = port;

        this.process = fork(procFile, [port.toString()], {
            serialization: "advanced",
            execArgv: procArgv,
        });

        this.process.on("error", (err) => {
            this.manager.logger.error(
                `GameProcess PID ${this.process.pid ?? "unknown"} error:`,
                err,
            );
            this.manager.killProcess(this);
        });

        this.process.on("message", (msg: ProcessMsg) => {
            this._onProcessMsg(msg);
        });

        this.create(id, config);
    }

    flushCreatedWaiters(result: GameProcess | undefined) {
        if (this.onCreatedCbs.length === 0) return;
        const cbs = this.onCreatedCbs.splice(0, this.onCreatedCbs.length);
        for (const cb of cbs) {
            try {
                cb(result);
            } catch (err) {
                this.manager.logger.warn("onCreatedCb error:", err);
            }
        }
    }

    private _onProcessMsg(msg: ProcessMsg) {
        if (msg.type) {
            this.lastMsgTime = Date.now();
        }

        switch (msg.type) {
            case ProcessMsgType.UpdateData:
                if (this.state === ProcState.CreatingGame && (msg.canJoin || Boolean(msg.botBattleRoomCode))) {
                    this.state = ProcState.Running;
                    this.flushCreatedWaiters(this);
                    if (this.reusedCount === 1) {
                        this.manager.logger.info(
                            `Process ${this.process.pid} created in ${Date.now() - this.createdTime}ms`,
                        );
                    }
                }

                if (this.gameData.id !== msg.id) {
                    this.manager.processById.delete(this.gameData.id);
                    this.gameData.id = msg.id;
                    this.mapLayout = undefined;
                    this.manager.processById.set(this.gameData.id, this);
                }
                if (msg.mapLayout) {
                    this.mapLayout = msg.mapLayout;
                }
                this.gameData = msg;
                if (this.gameData.stopped) {
                    this.stoppedTime = Date.now();
                    this.state = ProcState.Idle;
                    this.mapLayout = undefined;
                    const maxReuses = this.manager.perf.maxProcessReuses;
                    if (maxReuses > 0 && this.reusedCount >= maxReuses) {
                        this.manager.recycledTotal += 1;
                        this.manager.logger.info(
                            `Recycling process ${this.process.pid} after ${this.reusedCount} matches to reclaim RAM`,
                        );
                        this.manager.killProcess(this, "SIGTERM");
                    }
                }
                break;
        }
    }

    send(msg: ProcessMsg): boolean {
        if (
            this.disposed
            || this.process.killed
            || !this.process.connected
            || !this.process.channel
        ) {
            return false;
        }
        try {
            return this.process.send(msg, (err) => {
                if (err) {
                    this.manager.logger.warn(
                        `IPC send error for PID ${this.process.pid ?? "unknown"}: ${err.message}`,
                    );
                    this.manager.killProcess(this);
                }
            });
        } catch (err) {
            this.manager.logger.warn(
                `IPC send exception for PID ${this.process.pid ?? "unknown"}:`,
                err,
            );
            this.manager.killProcess(this);
            return false;
        }
    }

    create(id: string, config: ServerGameConfig) {
        this.lastMsgTime = Date.now();
        this.send({
            type: ProcessMsgType.Create,
            id,
            config,
            closeRoomWhenNoRl: this.manager.perf.closeRoomWhenNoRl,
            closeRoomWatchName: this.manager.perf.closeRoomWatchName,
        });
        this.gameData.id = id;
        this.gameData.teamMode = config.teamMode;
        this.gameData.mapName = config.mapName;
        this.gameData.botBattleRoomCode = config.botBattle?.roomCode;
        this.gameData.battleMode = config.botBattle?.battleMode;
        this.gameData.commanderState = undefined;
        this.gameData.livingPlayers = [];
        this.gameData.aliveCount = 0;
        this.gameData.startedTime = 0;
        this.gameData.timeRunning = 0;
        this.gameData.over = false;
        this.gameData.winningTeamId = 0;
        this.gameData.factionStats = undefined;
        this.gameData.matchSummary = undefined;
        this.gameData.stopped = false;
        this.mapLayout = undefined;
        this.state = ProcState.CreatingGame;

        if (config.botBattle?.enabled) {
            const botCap = Math.min(120, config.botBattle.factionCount * config.botBattle.maxBotsPerFaction);
            const genCap = config.botBattle.battleMode === "war_general"
                ? Math.min(10, Math.max(config.botBattle.factionCount, config.botBattle.generalCount ?? 10))
                : 0;
            this.avaliableSlots = botCap + genCap;
        } else {
            const mapDef = MapDefs[this.gameData.mapName as MapDefKey];
            this.avaliableSlots = mapDef.gameMode.maxPlayers;
        }

        this.reusedCount++;
    }

    addJoinTokens(tokens: FindGamePrivateBody["playerData"], autoFill: boolean) {
        this.send({
            type: ProcessMsgType.AddJoinToken,
            autoFill,
            tokens,
        });
        this.avaliableSlots = Math.max(0, this.avaliableSlots - tokens.length);
    }

    addSpectateToken(token: string, data: SpectateTokenData) {
        this.send({
            type: ProcessMsgType.AddSpectateToken,
            token,
            data,
        });
    }
}

export interface ServerPerfConfig {
    maxConcurrentGames: number;
    fairModeSlots: boolean;
    maxProcessReuses: number;
    minIdleProcs: number;
    keepAliveTimeoutMs: number;
    closeRoomWhenNoRl: boolean;
    closeRoomWatchName: string;
}

export class GameProcessManager {
    readonly processById = new Map<string, GameProcess>();
    readonly processes: GameProcess[] = [];

    readonly logger = new ServerLogger("Game Process Manager");

    private readonly _freePorts: number[] = [];

    perf: ServerPerfConfig = {
        maxConcurrentGames: Config.performance?.maxConcurrentGames ?? 6,
        fairModeSlots: Config.performance?.fairModeSlots ?? true,
        maxProcessReuses: Config.performance?.maxProcessReuses ?? 10,
        minIdleProcs: Config.performance?.minIdleProcs ?? 1,
        keepAliveTimeoutMs: Math.max(45000, Config.performance?.keepAliveTimeoutMs ?? 60000),
        closeRoomWhenNoRl: Config.performance?.closeRoomWhenNoRl ?? false,
        closeRoomWatchName: String((Config.performance as any)?.closeRoomWatchName ?? "").trim(),
    };

    recycledTotal = 0;

    // Track recently requested teamModes (teamMode -> timestamp) for fair room quota allocation
    private readonly _recentModeDemand = new Map<number, number>();

    getNextPort() {
        return this._freePorts.shift();
    }

    getEffectiveMaxConcurrentGames(): number {
        const cap = this.perf.maxConcurrentGames;
        if (cap <= 0) return Config.gameServer.maxGames;
        return Math.max(1, Math.min(cap, Config.gameServer.maxGames));
    }

    getActiveGameProcesses(): GameProcess[] {
        return this.processes.filter(
            (p) => !p.disposed && (p.state === ProcState.Running || p.state === ProcState.CreatingGame) && !p.gameData.stopped,
        );
    }

    private _recordModeDemand(teamMode: number) {
        this._recentModeDemand.set(teamMode, Date.now());
    }

    private _getActiveDemandModes(now = Date.now()): Set<number> {
        const modes = new Set<number>();
        for (const [m, ts] of this._recentModeDemand.entries()) {
            if (now - ts <= 30000) {
                modes.add(m);
            } else {
                this._recentModeDemand.delete(m);
            }
        }
        for (const p of this.getActiveGameProcesses()) {
            if (p.gameData.teamMode) modes.add(p.gameData.teamMode);
        }
        return modes;
    }

    canCreateRoomForMode(teamMode: number): boolean {
        const active = this.getActiveGameProcesses();
        const maxTotal = this.getEffectiveMaxConcurrentGames();
        if (active.length >= maxTotal) return false;
        if (this._freePorts.length === 0 && !this.processes.some((p) => !p.disposed && p.process.connected && p.gameData.stopped)) {
            return false;
        }
        if (!this.perf.fairModeSlots || maxTotal <= 1) return true;

        const demandModes = this._getActiveDemandModes();
        demandModes.add(teamMode);
        if (demandModes.size <= 1) return true;

        const modeCounts = new Map<number, number>();
        for (const m of demandModes) modeCounts.set(m, 0);
        for (const p of active) {
            const tm = p.gameData.teamMode;
            modeCounts.set(tm, (modeCounts.get(tm) || 0) + 1);
        }

        const curModeCount = modeCounts.get(teamMode) || 0;
        const fairCap = Math.max(1, Math.ceil(maxTotal / demandModes.size));
        if (curModeCount >= fairCap) {
            // Only block if another actively demanding mode currently has fewer rooms than its fair share
            for (const [m, cnt] of modeCounts.entries()) {
                if (m !== teamMode && cnt < fairCap) {
                    return false;
                }
            }
        }

        // Also reserve the very last global slot if another demanding mode currently has 0 active rooms
        if (active.length === maxTotal - 1 && curModeCount >= 1) {
            for (const [m, cnt] of modeCounts.entries()) {
                if (m !== teamMode && cnt === 0) {
                    return false;
                }
            }
        }

        return true;
    }

    updatePerfConfig(patch: Partial<ServerPerfConfig>): ServerPerfConfig {
        if (patch.maxConcurrentGames !== undefined) {
            const v = Math.floor(Number(patch.maxConcurrentGames));
            if (Number.isFinite(v)) {
                this.perf.maxConcurrentGames = Math.max(0, Math.min(Config.gameServer.maxGames, v));
            }
        }
        if (patch.fairModeSlots !== undefined) {
            this.perf.fairModeSlots = Boolean(patch.fairModeSlots);
        }
        if (patch.maxProcessReuses !== undefined) {
            const v = Math.floor(Number(patch.maxProcessReuses));
            if (Number.isFinite(v)) {
                this.perf.maxProcessReuses = Math.max(0, Math.min(200, v));
            }
        }
        if (patch.minIdleProcs !== undefined) {
            const v = Math.floor(Number(patch.minIdleProcs));
            if (Number.isFinite(v)) {
                this.perf.minIdleProcs = Math.max(0, Math.min(8, v));
            }
        }
        if (patch.keepAliveTimeoutMs !== undefined) {
            const v = Math.floor(Number(patch.keepAliveTimeoutMs));
            if (Number.isFinite(v)) {
                this.perf.keepAliveTimeoutMs = Math.max(15000, Math.min(180000, v));
            }
        }
        if (patch.closeRoomWhenNoRl !== undefined || patch.closeRoomWatchName !== undefined) {
            if (patch.closeRoomWhenNoRl !== undefined) {
                this.perf.closeRoomWhenNoRl = Boolean(patch.closeRoomWhenNoRl);
            }
            if (patch.closeRoomWatchName !== undefined) {
                this.perf.closeRoomWatchName = String(patch.closeRoomWatchName ?? "").trim().slice(0, 32);
            }
            for (const proc of [...this.processes]) {
                if (!proc.disposed) {
                    proc.send({
                        type: ProcessMsgType.UpdatePerf,
                        closeRoomWhenNoRl: this.perf.closeRoomWhenNoRl,
                        closeRoomWatchName: this.perf.closeRoomWatchName,
                    });
                }
            }
        }
        this.logger.info("Updated performance config:", JSON.stringify(this.perf));
        return { ...this.perf };
    }

    getPerfStatus() {
        const active = this.getActiveGameProcesses();
        const idle = this.processes.filter((p) => !p.disposed && p.gameData.stopped);
        const gamesByMode: Record<string, number> = { solo: 0, duo: 0, squad: 0 };
        for (const p of active) {
            if (p.gameData.teamMode === 1) gamesByMode.solo++;
            else if (p.gameData.teamMode === 2) gamesByMode.duo++;
            else if (p.gameData.teamMode === 4) gamesByMode.squad++;
        }
        return {
            config: { ...this.perf },
            stats: {
                activeGames: active.length,
                effectiveMaxGames: this.getEffectiveMaxConcurrentGames(),
                totalProcs: this.processes.length,
                idleProcs: idle.length,
                freePorts: this._freePorts.length,
                maxPorts: Config.gameServer.maxGames,
                totalPlayers: this.getPlayerCount(),
                recycledTotal: this.recycledTotal,
                gamesByMode,
                gameServerRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
            },
            ts: Date.now(),
        };
    }

    getRoomAvailability(teamMode: number, mapName: string) {
        this._recordModeDemand(teamMode);
        const active = this.getActiveGameProcesses();
        const joinable = active.filter(
            (p) =>
                !p.gameData.botBattleRoomCode
                && (p.gameData.canJoin || p.state === ProcState.CreatingGame)
                && p.avaliableSlots > 0
                && p.gameData.teamMode === teamMode
                && p.gameData.mapName === mapName,
        );
        const openSlots = joinable.reduce((acc, p) => acc + Math.max(0, p.avaliableSlots), 0);
        const canCreateNew = this.canCreateRoomForMode(teamMode);
        const modeActiveGames = active.filter((p) => p.gameData.teamMode === teamMode).length;
        return {
            available: openSlots > 0 || canCreateNew,
            openSlots,
            canCreateNew,
            activeGames: active.length,
            maxConcurrentGames: this.getEffectiveMaxConcurrentGames(),
            modeActiveGames,
            totalPlayers: this.getPlayerCount(),
            ts: Date.now(),
        };
    }

    constructor() {
        for (let i = 0; i < Config.gameServer.maxGames; i++) {
            this._freePorts.push(Config.gameServer.firstGamePort + i);
        }

        setInterval(() => {
            const snapshot = [...this.processes];
            const now = Date.now();
            const keepAliveTimeout = this.perf.keepAliveTimeoutMs;
            for (const proc of snapshot) {
                if (proc.disposed) continue;

                const sent = proc.send({
                    type: ProcessMsgType.KeepAlive,
                });
                if (!sent) {
                    this.killProcess(proc);
                    continue;
                }

                // kill processes that didn't send a keep alive msg within timeout
                // because this usually means they are frozen in an infinite loop
                if (now - proc.lastMsgTime > keepAliveTimeout) {
                    const id = proc.gameData.id.substring(0, 4);
                    this.logger.warn(
                        `Process ${proc.process.pid} - #${id} did not send a message in more than ${Math.round(keepAliveTimeout / 1000)} seconds, killing`,
                    );
                    this.killProcess(proc, "SIGTERM");
                    continue;
                }
            }

            const minIdleProcs = this.perf.minIdleProcs;
            const idleProcs = this.processes.filter(p => {
                return !p.disposed && p.gameData.stopped && (Date.now() - p.stoppedTime) > 30000;
            });

            // kill stale processes if there's too many
            if (idleProcs.length > minIdleProcs) {
                idleProcs.sort((a, b) => a.createdTime - b.createdTime);

                const procsToKill = idleProcs.length - minIdleProcs;
                for (let i = 0; i < procsToKill; i++) {
                    const proc = idleProcs[i];
                    this.logger.info(`Killing ${proc.process.pid} because we have too many stale processes`);
                    this.killProcess(proc);
                }
            }
        }, 5000);
    }

    getPlayerCount(): number {
        return this.processes.reduce((a, b) => {
            return a + b.gameData.aliveCount;
        }, 0);
    }

    newGame(config: ServerGameConfig): GameProcess | undefined {
        if (!this.canCreateRoomForMode(config.teamMode)) {
            return undefined;
        }

        let gameProc: GameProcess | undefined;

        for (let i = 0; i < this.processes.length; i++) {
            const p = this.processes[i];
            if (!p.disposed && p.process.connected && p.gameData.stopped) {
                gameProc = p;
                break;
            }
        }

        const id = crypto.randomUUID();
        if (!gameProc) {
            const port = this.getNextPort();
            if (port === undefined) {
                return undefined;
            }
            gameProc = new GameProcess(this, id, config, port);

            this.processes.push(gameProc);

            const releasePort = (proc: GameProcess) => {
                if (proc.portReleased) return;
                proc.portReleased = true;
                if (!this._freePorts.includes(proc.port)) {
                    this._freePorts.push(proc.port);
                }
            };

            gameProc.process.on("exit", () => {
                this.killProcess(gameProc!);
                releasePort(gameProc!);
            });

            gameProc.process.on("close", () => {
                this.killProcess(gameProc!);
                releasePort(gameProc!);
            });
            gameProc.process.on("disconnect", () => {
                this.killProcess(gameProc!);
            });
            this.logger.info("Created new process with PID", gameProc.process.pid);
        } else {
            this.processById.delete(gameProc.gameData.id);
            gameProc.create(id, config);
        }

        this.processById.set(id, gameProc);

        return gameProc;
    }

    killProcess(gameProc: GameProcess, signal: NodeJS.Signals = "SIGTERM"): void {
        if (gameProc.disposed) return;
        gameProc.disposed = true;

        util.removeFrom(this.processes, gameProc);
        this.processById.delete(gameProc.gameData.id);
        gameProc.flushCreatedWaiters(undefined);

        const proc = gameProc.process;
        const alreadyExited = proc.exitCode !== null || proc.signalCode !== null;

        if (!alreadyExited) {
            // send SIGTERM, if still hasn't terminated after 5 seconds, send SIGKILL
            try {
                proc.kill(signal);
            } catch {
                // process already exited (ESRCH)
            }
            setTimeout(() => {
                if (proc.exitCode === null && proc.signalCode === null) {
                    try {
                        proc.kill("SIGKILL");
                    } catch {
                        // ignore
                    }
                }
                if (!gameProc.portReleased && (proc.exitCode !== null || proc.signalCode !== null || proc.killed)) {
                    gameProc.portReleased = true;
                    if (!this._freePorts.includes(gameProc.port)) {
                        this._freePorts.push(gameProc.port);
                    }
                }
            }, 5000);
        } else if (!gameProc.portReleased) {
            gameProc.portReleased = true;
            if (!this._freePorts.includes(gameProc.port)) {
                this._freePorts.push(gameProc.port);
            }
        }
    }

    getById(id: string): GameProcess | undefined {
        return this.processById.get(id);
    }

    async findGame(body: FindGamePrivateBody): Promise<GameProcess | undefined> {
        this._recordModeDemand(body.teamMode);
        let proc: GameProcess | undefined = this.processes
            .filter((proc) => {
                if (proc.disposed) return false;
                const game = proc.gameData;
                if (game.botBattleRoomCode) return false;
                return (
                    (game.canJoin || proc.state === ProcState.CreatingGame)
                    && proc.avaliableSlots > 0
                    && game.teamMode === body.teamMode
                    && game.mapName === body.mapName
                );
            })
            .sort((a, b) => {
                return a.gameData.startedTime - b.gameData.startedTime;
            })[0];

        if (!proc) {
            proc = this.newGame({
                teamMode: body.teamMode,
                mapName: body.mapName as MapDefKey,
            });
        }

        if (!proc) {
            return undefined;
        }

        // if the game has not finished creating
        // wait for it to be created to send the find game response
        if (proc.state !== ProcState.Running) {
            const targetProc = proc;
            return await new Promise<GameProcess | undefined>((resolve) => {
                let settled = false;
                const finish = (readyProc: GameProcess | undefined) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    if (readyProc && !readyProc.disposed) {
                        readyProc.addJoinTokens(body.playerData, body.autoFill);
                        resolve(readyProc);
                    } else {
                        resolve(undefined);
                    }
                };
                const timer = setTimeout(() => finish(undefined), 15000);
                targetProc.onCreatedCbs.push(finish);
            });
        }

        proc.addJoinTokens(body.playerData, body.autoFill);

        return proc;
    }

    async createBotBattleGame(body: CreateBotBattleGameBody): Promise<GameProcess | undefined> {
        const mapName = (body.mapName in MapDefs ? body.mapName : "main") as MapDefKey;
        const proc = this.newGame({
            teamMode: 4 as TeamMode,
            mapName,
            botBattle: {
                enabled: true,
                roomCode: body.roomCode,
                factionCount: body.factionCount,
                maxBotsPerFaction: body.maxBotsPerFaction,
                generalCount: body.generalCount,
                matchType: body.matchType,
                battleMode: body.battleMode,
                mapSize: body.mapSize,
                factions: body.factions,
            },
        });
        if (!proc) return undefined;

        const tokens: FindGamePrivateBody["playerData"] = body.playerData.map((p) => ({
            joinToken: p.joinToken,
            userId: p.userId ?? null,
            ip: p.ip || "127.0.0.1",
            botRole: p.botRole ?? "rl",
            isWarGeneral: Boolean(p.isWarGeneral),
            factionId: p.factionId,
            commanderId: p.commanderId,
            commanderName: p.commanderName,
            botUnitId: p.botUnitId,
            botLabel: p.botLabel,
        }));

        if (proc.state !== ProcState.Running) {
            return await new Promise<GameProcess | undefined>((resolve) => {
                let settled = false;
                const finish = (readyProc: GameProcess | undefined) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    if (readyProc && !readyProc.disposed) {
                        readyProc.addJoinTokens(tokens, false);
                        resolve(readyProc);
                    } else {
                        resolve(undefined);
                    }
                };
                const timer = setTimeout(() => finish(undefined), 15000);
                proc.onCreatedCbs.push(finish);
            });
        }

        proc.addJoinTokens(tokens, false);
        return proc;
    }

    async findGamesWithPlayer(body: SpectateGamePrivateBody): Promise<{ joinToken: string; game: GameProcess }[]> {
        const filterFn = (p: GameData["livingPlayers"][0]) => {
            if (body.filter.type === "user_id") {
                return p.userId === body.filter.value;
            } else {
                return p.name === body.filter.value;
            }
        };

        const res = [];
        for (const proc of this.processes) {
            if (proc.state !== ProcState.Running) continue;

            for (const player of proc.gameData.livingPlayers) {
                if (player.disconnected) continue;
                if (!filterFn(player)) continue;

                // use slightly shorter join tokens for this...
                // since for the discord bot long URLs make the message run out of characters kinda fast
                const joinToken = randomBytes(16).toString("base64url");
                proc.addSpectateToken(joinToken, {
                    playerId: player.id,
                    specAnon: true,
                    noSpecCooldown: true,
                });

                res.push({
                    joinToken,
                    game: proc,
                });
            }
        }

        return res;
    }

    getLiveGames() {
        return this.processes
            .filter((proc) => proc.state === ProcState.Running && !proc.gameData.stopped)
            .map((proc) => {
                const g = proc.gameData;
                return {
                    gameId: g.id,
                    mapName: g.mapName,
                    teamMode: g.teamMode,
                    aliveCount: g.aliveCount,
                    startedTime: g.startedTime,
                    timeRunning: g.timeRunning,
                    mapWidth: g.mapWidth,
                    mapHeight: g.mapHeight,
                    gas: g.gas,
                    livingPlayers: g.livingPlayers.filter((p) => !p.disconnected),
                    mapLayout: proc.mapLayout ?? null,
                    over: g.over ?? false,
                    winningTeamId: g.winningTeamId ?? 0,
                    endReason: g.endReason ?? "",
                    fallenGeneralFactionId: g.fallenGeneralFactionId ?? 0,
                    botBattleRoomCode: g.botBattleRoomCode ?? null,
                    battleMode: g.battleMode ?? null,
                    commanderState: g.commanderState ?? null,
                    factionStats: g.factionStats ?? null,
                    matchSummary: g.matchSummary ?? null,
                };
            });
    }

    sendCommanderAction(body: CommanderActionPrivateBody): { ok: boolean; error?: string } {
        const proc = this.getById(body.gameId);
        if (!proc || proc.state !== ProcState.Running || proc.gameData.stopped) {
            return { ok: false, error: "game_not_found" };
        }
        const sent = proc.send({
            type: ProcessMsgType.CommanderAction,
            payload: body,
        });
        return sent ? { ok: true } : { ok: false, error: "ipc_send_failed" };
    }

    spectatePlayerInGame(
        gameId: string,
        playerId: number,
        allowedTeamId?: number,
    ): { joinToken: string; game: GameProcess; playerId: number } | { error: string } {
        const proc = this.getById(gameId);
        if (!proc || proc.state !== ProcState.Running || proc.gameData.stopped) {
            return { error: "game_not_found" };
        }
        const alive = proc.gameData.livingPlayers.filter(
            (p) => !p.disconnected && (!allowedTeamId || p.teamId === allowedTeamId),
        );
        const target = (playerId > 0 ? alive.find((p) => p.id === playerId) : undefined) || alive[0];
        if (!target) {
            return { error: "player_not_found" };
        }
        const joinToken = randomBytes(16).toString("base64url");
        proc.addSpectateToken(joinToken, {
            playerId: target.id,
            specAnon: true,
            noSpecCooldown: true,
            allowedTeamId,
        });
        return { joinToken, game: proc, playerId: target.id };
    }
}
