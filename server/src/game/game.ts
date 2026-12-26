import type { MapDefKey } from "../../../shared/defs/mapDefs.ts";
import { GameConfig, TeamMode } from "../../../shared/gameConfig.ts";
import type { Loadout } from "../../../shared/utils/loadout.ts";
import { math } from "../../../shared/utils/math.ts";
import { v2 } from "../../../shared/utils/v2.ts";
import { Config } from "../config.ts";
import { ServerLogger } from "../utils/logger.ts";
import { type BotBattleGameConfig, type CommanderActionPrivateBody, type FindGamePrivateBody, type ServerGameConfig } from "../utils/types.ts";
import { ClientBarn } from "./client.ts";
import { ServerBotManager } from "./bots/botManager.ts";
import {
    applyCommanderActionToGame,
    COMMANDER_DEPLOY_DURATION_SEC,
    computeDeploymentZones,
    computePresetFormationPositions,
    findSafeDeployPos,
    getZoneCenterAndSpan,
} from "./commanderEngine.ts";
import { GameModeManager } from "./gameModeManager.ts";
import { Grid } from "./grid.ts";
import type { DeploymentZoneData } from "./ipcTypes.ts";
import { GameMap } from "./map.ts";
import { AirdropBarn } from "./objects/airdrop.ts";
import { BulletBarn } from "./objects/bullet.ts";
import { DeadBodyBarn } from "./objects/deadBody.ts";
import { DecalBarn } from "./objects/decal.ts";
import { ExplosionBarn } from "./objects/explosion.ts";
import { type GameObject, ObjectRegister } from "./objects/gameObject.ts";
import { Gas } from "./objects/gas.ts";
import { LootBarn } from "./objects/loot.ts";
import { MapIndicatorBarn } from "./objects/mapIndicator.ts";
import { PlaneBarn } from "./objects/plane.ts";
import { PlayerBarn } from "./objects/player.ts";
import { ProjectileBarn } from "./objects/projectile.ts";
import { SmokeBarn } from "./objects/smoke.ts";
import { Profiler } from "./profiler.ts";

export interface JoinTokenData {
    userId: string | null;
    findGameIp: string;
    loadout?: Loadout;
    quests?: string[];
    botRole?: "rl" | "norl" | "human";
    isWarGeneral?: boolean;
    factionId?: number;
    commanderId?: string;
    commanderName?: string;
    botUnitId?: string;
    botLabel?: string;
    groupData: {
        autoFill: boolean;
        playerCount: number;
        groupHashToJoin: string;
    };
}

export interface SpectateTokenData {
    playerId: number;
    specAnon: boolean;
    noSpecCooldown: boolean;
    allowedTeamId?: number;
}

type JoinToken = {
    type: "join";
    expiresAt: number;
    data: JoinTokenData;
} | {
    type: "spectate";
    expiresAt: number;
    data: SpectateTokenData;
};

export class Game {
    started = false;
    stopped = false;
    over = false;
    winningTeamId = 0;
    startedTime = 0;
    stopTicker = 0;
    timeRunning = 0;
    // used to stop the game if theres no connected players
    noPlayersTicker = 0;

    // Early room close when 0 RL bots remain alive (optional performance optimization)
    closeRoomWhenNoRl = Config.performance?.closeRoomWhenNoRl ?? false;
    closeRoomWatchName = String((Config.performance as any)?.closeRoomWatchName ?? "").trim();
    hadRlBot = false;
    noRlTicker = 0;

    // Commander Mode (2-minute deployment phase + server-authoritative Fog of War + RTS orders)
    isCommanderMode = false;
    isWarGeneralMode = false;
    commanderPhase: "deployment" | "combat" | "finished" = "combat";
    deployTimeLeft = 0;
    commanderReadySet = new Set<string>();
    deploymentZones: DeploymentZoneData[] = [];
    hadWarGeneralsByTeam = new Set<number>();
    endReason: "" | "general_fallen" | "eliminated" | "surrender" = "";
    fallenGeneralFactionId = 0;
    private _commanderDeployCursor = new Map<string, number>();
    private _commanderAirdropsDropped = 0;

    id: string;
    teamMode: TeamMode;
    mapName: MapDefKey;
    isTeamMode: boolean;
    config: ServerGameConfig;
    botBattle?: BotBattleGameConfig;
    modeManager: GameModeManager;

    now!: number;
    profiler = new Profiler();
    perfTicker = 0;
    tickTimes: number[] = [];

    tickTimeWarnThreshold = (1000 / Config.gameTps) * 4;
    gameTickWarnings = 0;

    netSyncWarnThreshold = (1000 / Config.netSyncTps) * 4;
    netSyncWarnings = 0;

    joinTokens = new Map<string, JoinToken>();

    get aliveCount(): number {
        return this.playerBarn.livingPlayers.length;
    }

    grid: Grid<GameObject>;
    map: GameMap;
    gas: Gas;
    objectRegister: ObjectRegister;

    clientBarn: ClientBarn;
    playerBarn: PlayerBarn;
    lootBarn: LootBarn;
    deadBodyBarn: DeadBodyBarn;
    decalBarn: DecalBarn;
    projectileBarn: ProjectileBarn;
    bulletBarn: BulletBarn;
    smokeBarn: SmokeBarn;
    airdropBarn: AirdropBarn;
    explosionBarn: ExplosionBarn;
    planeBarn: PlaneBarn;
    mapIndicatorBarn: MapIndicatorBarn;
    botManager: ServerBotManager;

    logger: ServerLogger;

    // for debug
    preventStart = false;
    debugSpeedMulti = 1;

    constructor(id: string, config: ServerGameConfig) {
        const start = Date.now();
        this.id = id;
        this.logger = new ServerLogger(`Game #${this.id.substring(0, 4)}`);
        this.logger.info("Creating");

        this.config = config;
        this.botBattle = config.botBattle?.enabled ? config.botBattle : undefined;

        this.teamMode = this.botBattle ? TeamMode.Squad : config.teamMode;
        this.mapName = config.mapName;
        this.isTeamMode = this.botBattle ? true : this.teamMode !== TeamMode.Solo;

        this.map = new GameMap(this);
        this.grid = new Grid(this.map.width, this.map.height);
        this.objectRegister = new ObjectRegister(this.grid);

        this.clientBarn = new ClientBarn(this);
        this.playerBarn = new PlayerBarn(this);
        this.lootBarn = new LootBarn(this);
        this.deadBodyBarn = new DeadBodyBarn(this);
        this.decalBarn = new DecalBarn(this);
        this.projectileBarn = new ProjectileBarn(this);
        this.bulletBarn = new BulletBarn(this);
        this.smokeBarn = new SmokeBarn(this);
        this.airdropBarn = new AirdropBarn(this);
        this.explosionBarn = new ExplosionBarn(this);
        this.planeBarn = new PlaneBarn(this);
        this.mapIndicatorBarn = new MapIndicatorBarn();
        this.botManager = new ServerBotManager(this);

        this.gas = new Gas(this);

        this.modeManager = new GameModeManager(this);

        if (this.botBattle) {
            const count = math.clamp(this.botBattle.factionCount, 2, 5);
            for (let i = 1; i <= count; i++) {
                this.playerBarn.addTeam(i);
            }
        } else if (this.map.factionMode) {
            for (let i = 1; i <= this.map.mapDef.gameMode.factions!; i++) {
                this.playerBarn.addTeam(i);
            }
        }

        this.map.init();

        if (this.botBattle?.battleMode === "commander" || this.botBattle?.battleMode === "war_general") {
            this.isCommanderMode = true;
            this.isWarGeneralMode = this.botBattle.battleMode === "war_general";
            this.commanderPhase = "deployment";
            this.deployTimeLeft = COMMANDER_DEPLOY_DURATION_SEC;
            this.deploymentZones = computeDeploymentZones(this.map, this.botBattle.factionCount);
        }

        this.logger.info(`Created in ${Date.now() - start} ms`);

        this.updateData();
    }

    update(dt?: number) {
        if (this.stopped) return;
        this.profiler.flush();

        const now = performance.now();
        if (!this.now) this.now = now;
        dt ??= math.clamp((now - this.now) / 1000, 0.001, 1 / 8);

        this.timeRunning += dt;

        dt *= this.debugSpeedMulti;

        this.now = now;

        if (this.over) {
            if (this.isCommanderMode) {
                this.commanderPhase = "finished";
            }
            this.stopTicker -= dt;
            if (this.stopTicker <= 0) {
                this.stop();
                return;
            }
        }

        if (this.isCommanderMode && this.commanderPhase === "deployment" && !this.over) {
            const connected = this.playerBarn.players.reduce((a, b) => a + (b.disconnected ? 0 : 1), 0);
            if (connected === 0) {
                this.noPlayersTicker += dt;
                if (this.noPlayersTicker > 45) {
                    this.over = true;
                    this.commanderPhase = "finished";
                    this.stop();
                    return;
                }
            } else {
                this.noPlayersTicker = 0;
                if (this.playerBarn.getAliveTeams().length >= 2 || this.timeRunning >= 20) {
                    this.deployTimeLeft = Math.max(0, this.deployTimeLeft - dt);
                    if (this.deployTimeLeft <= 0) {
                        this.commanderPhase = "combat";
                        this.updateData();
                    }
                }
            }
        }

        if (!this.started && !this.preventStart && !(this.isCommanderMode && this.commanderPhase === "deployment")) {
            this.started = this.modeManager.isGameStarted();
            if (this.started) {
                this.gas.advanceGasStage();
            } else {
                const connected = this.playerBarn.players.reduce((a, b) => {
                    return a + (b.disconnected ? 0 : 1);
                }, 0);
                if (connected === 0) {
                    this.noPlayersTicker += dt;
                } else {
                    this.noPlayersTicker = 0;
                }
                // after 30 seconds of no connected players on a game that didn't start
                // we just force stop the game so it doesn't run forever...
                if (this.noPlayersTicker > 30) {
                    this.over = true;
                    this.stop();
                    return;
                }
            }
        }

        if (this.started) {
            this.startedTime += dt;
            // Mid-match tactical Airdrop hotspots in Commander Mode
            if (this.isCommanderMode && this.commanderPhase === "combat" && !this.over) {
                const nextDropAt = this._commanderAirdropsDropped === 0 ? 210 : (this._commanderAirdropsDropped === 1 ? 420 : Infinity);
                if (this.startedTime >= nextDropAt) {
                    this._commanderAirdropsDropped++;
                    const dropCenter = v2.add(
                        this.gas.posNew,
                        v2.create((Math.random() - 0.5) * 80, (Math.random() - 0.5) * 80),
                    );
                    this.airdropBarn.addAirdrop(dropCenter, "airdrop_crate_01");
                }
            }
        }

        //
        // Update modules
        //
        this.profiler.addSample("gas");
        this.gas.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("bots");
        this.botManager.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("players");
        this.playerBarn.update(dt);
        this.profiler.endSample();

        this.checkNoRlEarlyClose(dt);

        this.profiler.addSample("clients");
        this.clientBarn.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("map");
        this.map.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("loot");
        this.lootBarn.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("bullets");
        this.bulletBarn.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("projectiles");
        this.projectileBarn.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("explosions");
        this.explosionBarn.update();
        this.profiler.endSample();

        this.profiler.addSample("smoke");
        this.smokeBarn.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("airdrops");
        this.airdropBarn.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("deadBodies");
        this.deadBodyBarn.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("decals");
        this.decalBarn.update(dt);
        this.profiler.endSample();

        this.profiler.addSample("planes");
        this.planeBarn.update(dt);
        this.profiler.endSample();

        const tickTime = performance.now() - this.now;

        if (tickTime > 1000) {
            let errString = `Tick took over 1 second! ${tickTime.toFixed(2)}ms\n`;
            errString += "Profiler stats:\n";
            errString += this.profiler.getStats();
            this.logger.error(errString);
        } else if (tickTime > this.tickTimeWarnThreshold) {
            this.logger.warn(
                `Tick took over ${this.tickTimeWarnThreshold}ms! ${tickTime.toFixed(2)}ms`,
            );
            this.gameTickWarnings++;

            if (this.gameTickWarnings > 20) {
                let errString = `Server is overloaded! Increasing tickTimeWarnThreshold.\n`;
                errString += "Profiler stats:\n";
                errString += this.profiler.getStats();
                this.logger.warn(errString);

                this.gameTickWarnings = 0;
                this.tickTimeWarnThreshold *= 2;
            }
        }

        if (Config.logging.debugLogs) {
            this.tickTimes.push(tickTime);

            this.perfTicker += dt;
            if (this.perfTicker >= 15) {
                this.perfTicker = 0;
                const mspt = this.tickTimes.reduce((a, b) => a + b) / this.tickTimes.length;

                this.logger.debug(
                    `Avg ms/tick: ${mspt.toFixed(2)} | Load: ${((mspt / (1000 / Config.gameTps)) * 100).toFixed(1)}%`,
                );
                this.tickTimes = [];
            }
        }
    }

    netSync() {
        if (this.stopped) return;

        const start = performance.now();

        // serialize objects and send msgs
        this.objectRegister.serializeObjs();
        this.clientBarn.sendMsgs();

        //
        // reset stuff
        //
        this.clientBarn.flush();
        this.playerBarn.flush();
        this.lootBarn.flush();
        this.planeBarn.flush();
        this.bulletBarn.flush();
        this.objectRegister.flush();
        this.explosionBarn.flush();
        this.gas.flush();
        this.mapIndicatorBarn.flush();

        const syncTime = performance.now() - start;
        if (syncTime > 1000) {
            this.logger.error(`Tick took over 1 second! ${syncTime.toFixed(2)}ms`);
        } else if (syncTime > this.netSyncWarnThreshold) {
            this.logger.warn(
                `Tick took over ${this.netSyncWarnThreshold}ms! ${syncTime.toFixed(2)}ms`,
            );
            this.netSyncWarnings++;

            if (this.netSyncWarnings > 20) {
                this.logger.warn(
                    `Server is overloaded! Increasing netSyncWarnThreshold.`,
                );

                this.netSyncWarnings = 0;
                this.netSyncWarnThreshold *= 2;
            }
        }
    }

    get maxAllowedPlayers(): number {
        if (this.botBattle) {
            const botCap = Math.min(120, this.botBattle.factionCount * this.botBattle.maxBotsPerFaction);
            const genCap = this.botBattle.battleMode === "war_general"
                ? Math.min(10, Math.max(this.botBattle.factionCount, this.botBattle.generalCount ?? 10))
                : 0;
            return botCap + genCap;
        }
        return this.map.mapDef.gameMode.maxPlayers;
    }

    get canJoin(): boolean {
        return (
            this.aliveCount < this.maxAllowedPlayers
            && !this.over
            && this.startedTime < 60
        );
    }

    getPendingJoinFactionIds(now = Date.now()): Set<number> {
        const pending = new Set<number>();
        for (const tok of this.joinTokens.values()) {
            if (tok.type === "join" && tok.expiresAt > now && tok.data.factionId) {
                pending.add(tok.data.factionId);
            }
        }
        return pending;
    }

    checkGameOver() {
        if (this.over) return;

        const didGameEnd = this.started && this.modeManager.aliveCount() <= 1;

        if (didGameEnd && this.botBattle && this.startedTime < 60 && this.joinTokens.size > 0) {
            const activeFactions = new Set<number>(
                this.playerBarn.getAliveTeams().map((t) => t.id),
            );
            for (const fid of this.getPendingJoinFactionIds()) {
                activeFactions.add(fid);
            }
            if (activeFactions.size > 1) {
                return;
            }
        }

        if (didGameEnd) {
            this.over = true;

            // send win emoji after 1 second
            this.playerBarn.sendWinEmoteTicker = 1;
            // stop game after 1.8s (3.5s for BotBattle so clients see final scoreboard cleanly)
            this.stopTicker = this.botBattle ? 3.5 : 1.8;

            const mvp = this.modeManager.getFactionMvp();
            this.playerBarn.factionsMvp = mvp;
            mvp?.questManager.trackEvent("be_mvp", { role: mvp.role });

            this.winningTeamId = this.modeManager.getWinningTeamId();
            // forcefully flush progress, because after this point, any unsynced updates are lost
            for (const player of this.playerBarn.players) {
                player.questManager.flushProgress(this.winningTeamId);
            }
            this.updateData();
        }
    }

    checkNoRlEarlyClose(dt: number) {
        if (this.botBattle || !this.closeRoomWhenNoRl || this.over || this.stopped || !this.started) {
            this.noRlTicker = 0;
            return;
        }
        // Guard 1: never close while room still accepts new players
        if (this.canJoin) {
            this.noRlTicker = 0;
            return;
        }
        // Guard 2: only close rooms that actually had at least 1 watched target (by name substring if set, else any RL bot)
        const watch = (this.closeRoomWatchName || "").trim().toLowerCase();
        if (watch) {
            let hadWatched = false;
            const allPlayers = this.playerBarn.players;
            for (let i = 0; i < allPlayers.length; i++) {
                const nm = (allPlayers[i].name || "").toLowerCase();
                if (nm.includes(watch)) {
                    hadWatched = true;
                    break;
                }
            }
            if (!hadWatched) {
                this.noRlTicker = 0;
                return;
            }
        } else if (!this.hadRlBot) {
            this.noRlTicker = 0;
            return;
        }
        const living = this.playerBarn.livingPlayers;
        if (living.length <= 1) {
            this.noRlTicker = 0;
            return;
        }
        // Guard 3: must have 0 living watched targets (or RL bots) and 0 living human players
        for (let i = 0; i < living.length; i++) {
            const p = living[i];
            if (p.botRole === "human") {
                this.noRlTicker = 0;
                return;
            }
            if (watch) {
                if ((p.name || "").toLowerCase().includes(watch)) {
                    this.noRlTicker = 0;
                    return;
                }
            } else if (p.botRole === "rl") {
                this.noRlTicker = 0;
                return;
            }
        }
        // Guard 4: do not close if an external human spectator is watching this room
        for (let i = 0; i < this.clientBarn.clients.length; i++) {
            const c = this.clientBarn.clients[i];
            if (!c.disconnected && !c.player && c.spectating) {
                this.noRlTicker = 0;
                return;
            }
        }

        this.noRlTicker += dt;
        if (this.noRlTicker < 5.0) return;

        this.finishEarlyNoRl();
    }

    finishEarlyNoRl() {
        if (this.over || this.stopped) return;
        const living = this.playerBarn.livingPlayers;
        if (living.length === 0) return;

        const useGroup = this.isTeamMode && !this.map.factionMode;
        const groupMap = new Map<
            number,
            { key: number; teamId: number; kills: number; health: number; rand: number; members: typeof living }
        >();
        for (const p of living) {
            const key = useGroup ? p.groupId : p.teamId;
            let entry = groupMap.get(key);
            if (!entry) {
                entry = { key, teamId: p.teamId, kills: 0, health: 0, rand: Math.random(), members: [] };
                groupMap.set(key, entry);
            }
            entry.kills += p.kills;
            entry.health += p.health;
            entry.members.push(p);
        }

        const ranked = [...groupMap.values()].sort((a, b) => {
            if (b.kills !== a.kills) return b.kills - a.kills;
            if (b.health !== a.health) return b.health - a.health;
            return a.rand - b.rand;
        });

        const winner = ranked[0];
        if (!winner) return;

        this.over = true;
        this.winningTeamId = winner.teamId;
        // 0.8s allows netSync to flush GameOverMsg to all bots cleanly before closing sockets
        this.stopTicker = 0.8;

        const rankByKey = new Map<number, number>();
        for (let i = 0; i < ranked.length; i++) {
            rankByKey.set(ranked[i].key, i + 1);
        }

        // Send exact GameOverMsg: rank=1 + VICTORY to the 1 winning surviving team,
        // rank=2..N + ELIMINATED to all other surviving teams (keeps NORL Win% 100% exact).
        for (const p of this.playerBarn.players) {
            if (p.sentGameOverMsg) continue;
            const key = useGroup ? p.groupId : p.teamId;
            const rank = rankByKey.get(key);
            if (rank === undefined) continue;
            const isWin = rank === 1;
            p.sendForcedGameOverMsg(rank, winner.teamId, isWin);
        }

        this.logger.info(
            `Early-closing room (0 RL bots left): awarded win to team ${winner.teamId} (${ranked.length} surviving teams)`,
        );
        this.updateData();
    }

    addJoinTokens(tokens: FindGamePrivateBody["playerData"], autoFill: boolean) {
        const isBotBattle = Boolean(this.botBattle);
        const sharedGroupData = {
            playerCount: tokens.length,
            groupHashToJoin: "",
            autoFill,
        };
        const ttlMs = isBotBattle ? 120000 : 10000;

        for (const token of tokens) {
            const groupData = isBotBattle
                ? { playerCount: 1, groupHashToJoin: "", autoFill: false }
                : sharedGroupData;
            this.joinTokens.set(token.joinToken, {
                type: "join",
                expiresAt: Date.now() + ttlMs,
                data: {
                    userId: token.userId,
                    groupData,
                    findGameIp: token.ip,
                    loadout: token.loadout,
                    quests: token.quests,
                    botRole: token.botRole,
                    isWarGeneral: Boolean(token.isWarGeneral),
                    factionId: token.factionId,
                    commanderId: token.commanderId,
                    commanderName: token.commanderName,
                    botUnitId: token.botUnitId,
                    botLabel: token.botLabel,
                },
            });
        }
    }

    addSpectateToken(token: string, data: SpectateTokenData) {
        this.joinTokens.set(token, {
            type: "spectate",
            expiresAt: Date.now() + 180000,
            data,
        });
    }

    getInitialCommanderDeployPos(factionId: number, commanderId: string, isGeneral = false) {
        const zone = this.deploymentZones.find((z) => z.factionId === factionId) || this.deploymentZones[0];
        if (!zone) return this.map.getSpawnPos();
        if (isGeneral) {
            const { center } = getZoneCenterAndSpan(zone);
            return findSafeDeployPos(this, center, zone);
        }
        const key = `${factionId}_${commanderId}`;
        const idx = this._commanderDeployCursor.get(key) ?? 0;
        this._commanderDeployCursor.set(key, idx + 1);
        const slots = computePresetFormationPositions(zone, 60, "arc");
        const target = slots[idx % slots.length] || this.map.center;
        return findSafeDeployPos(this, target, zone);
    }

    onWarGeneralKilled(killedGeneral: { teamId: number; __id: number }) {
        if (!this.isWarGeneralMode || this.over) return;
        const teamId = killedGeneral.teamId;
        if (!teamId) return;

        // Check if any living (including downed-not-dead) General remains on this faction
        const aliveGenerals = this.playerBarn.players.filter(
            (p) => p.teamId === teamId && p.isWarGeneral && !p.dead && p.__id !== killedGeneral.__id,
        );
        if (aliveGenerals.length > 0) return;

        // Also check if another General of this same faction is still connecting early
        if (this.startedTime < 30) {
            const now = Date.now();
            for (const tok of this.joinTokens.values()) {
                if (tok.type === "join" && tok.expiresAt > now && tok.data.factionId === teamId && tok.data.isWarGeneral) {
                    return;
                }
            }
        }

        // All Generals of this faction have fallen -> instant faction defeat (Regicide)!
        this.endReason = "general_fallen";
        this.fallenGeneralFactionId = teamId;

        for (const [tokKey, tok] of [...this.joinTokens.entries()]) {
            if (tok.type === "join" && tok.data.factionId === teamId) {
                this.joinTokens.delete(tokKey);
            }
        }
        for (const p of [...this.playerBarn.players]) {
            if (p.teamId !== teamId || p.dead || p.__id === killedGeneral.__id) continue;
            p.downed = false;
            p.kill({
                damageType: GameConfig.DamageType.Gas,
                dir: v2.create(1, 0),
            });
        }

        this.started = true;
        this.checkGameOver();
        if (this.over) {
            this.commanderPhase = "finished";
        }
        this.updateData();
    }

    applyCommanderAction(msg: CommanderActionPrivateBody) {
        applyCommanderActionToGame(this, msg);
    }

    stop() {
        if (this.stopped) return;
        this.stopped = true;
        this.botManager.dispose();
        for (const client of this.clientBarn.clients) {
            client.disconnect();
        }
        this.logger.info("Game Ended");
        this._saveGameToDatabase();
        this.updateData();
    }

    // implementation of those is on gameProcess.ts
    // this keeps the base Game class free of nodejs imports and the ability to make network requests
    // to make offline mode and unit tests easier to maintain

    updateData() {}
    protected _saveGameToDatabase() {}
    sendQuestProgress(_userId: string, _progress: Array<{ id: string; delta: number }>) {}

    /**
     * Steps the game X seconds in the future
     * This is done in smaller steps of 0.1 seconds
     * To make sure everything updates properly
     *
     * Used for unit tests, don't call this on actual game code :p
     */
    step(seconds: number) {
        for (let i = 0, steps = seconds * 10; i < steps; i++) {
            this.update(0.1);
        }
    }
}
