import type { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { SiteInfoRes } from "../../../shared/types/api.ts";
import { Config } from "../config.ts";
import { TeamMenu } from "../teamMenu.ts";
import { GIT_VERSION } from "../utils/gitRevision.ts";
import { defaultLogger, ServerLogger } from "../utils/logger.ts";
import type {
    CreateBotBattleGameBody,
    CreateBotBattleGameRes,
    FindGamePrivateBody,
    FindGamePrivateRes,
} from "../utils/types.ts";

export interface AiTelemetryEntry {
    playerId: number;
    name: string;
    botType: string;
    policyVersion: number;
    mode: string;
    goal: string;
    goalPos: { x: number; y: number } | null;
    pos: { x: number; y: number } | null;
    hp: number | null;
    kills: number;
    weapon: string;
    rlReward: number;
    rlV3: {
        active?: boolean;
        cmd?: number;
        cmdName?: string;
        moveDx?: number;
        moveDy?: number;
        healMode?: number;
        healName?: string;
        inBunker?: boolean;
        bcRecord?: boolean;
    } | null;
    rlV4?: {
        actionType?: string;
        actionId?: number;
        moveDir?: number;
        healCmd?: number;
        healLabel?: string;
        mode?: string;
        bcRecord?: boolean;
        target?: {
            type?: string;
            label?: string;
            x?: number;
            y?: number;
        } | null;
        moveVec?: { dx?: number; dy?: number } | null;
        episodeReward?: number;
        policyVersion?: number;
        safety?: string | null;
        inBunker?: boolean;
        stepCount?: number;
    } | null;
    source: string;
    updatedAt: number;
}

class Region {
    data: (typeof Config)["regions"][string];
    playerCount = 0;

    lastUpdateTime = Date.now();

    constructor(readonly id: string) {
        this.data = Config.regions[this.id];
    }

    async fetch<Data extends object>(endPoint: string, body: object) {
        const url = `http${this.data.https ? "s" : ""}://${this.data.address}/${endPoint}`;

        try {
            const res = await fetch(url, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    "survev-api-key": Config.secrets.SURVEV_API_KEY,
                },
                body: JSON.stringify(body),
            });

            if (res.ok) {
                return (await res.json()) as Data;
            }

            defaultLogger.warn(`Region ${this.id} returned status ${res.statusText}`);
        } catch (err) {
            defaultLogger.error(`Error fetching region ${this.id}`, err);
        }
    }

    async fetchGet<Data extends object>(endPoint: string) {
        const url = `http${this.data.https ? "s" : ""}://${this.data.address}/${endPoint}`;
        try {
            const res = await fetch(url, {
                method: "GET",
                headers: {
                    "survev-api-key": Config.secrets.SURVEV_API_KEY,
                },
            });
            if (res.ok) {
                return (await res.json()) as Data;
            }
            defaultLogger.warn(`Region ${this.id} GET ${endPoint} returned ${res.statusText}`);
        } catch (err) {
            defaultLogger.error(`Error fetching region ${this.id} ${endPoint}`, err);
        }
    }

    async findGame(body: FindGamePrivateBody): Promise<FindGamePrivateRes> {
        const data = await this.fetch<FindGamePrivateRes>("api/find_game", body);
        if (!data) {
            return { error: "find_game_failed" };
        }
        return data;
    }

    async createBotBattleGame(body: CreateBotBattleGameBody): Promise<CreateBotBattleGameRes> {
        const data = await this.fetch<CreateBotBattleGameRes>("private/create_botbattle_game", body);
        if (!data) {
            return { error: "create_botbattle_game_failed" };
        }
        return data;
    }

    async commanderAction(body: Record<string, any>) {
        return await this.fetch<{ ok: boolean; error?: string }>("private/commander_action", body);
    }

    async getLiveGames() {
        return await this.fetchGet<{ games: any[]; ts: number }>("private/live_games");
    }

    async spectatePlayer(gameId: string, playerId: number, allowedTeamId?: number) {
        return await this.fetch<{
            joinToken?: string;
            urls?: string[];
            playerId?: number;
            gameId?: string;
            error?: string;
        }>("private/spectate_player", { gameId, playerId, allowedTeamId });
    }

    async getPerfStatus() {
        return await this.fetchGet<{ config: Record<string, any>; stats: Record<string, any>; ts: number }>("private/perf");
    }

    async updatePerfConfig(patch: Record<string, any>) {
        return await this.fetch<{ config: Record<string, any>; stats: Record<string, any>; ts: number }>("private/perf", patch);
    }

    async getRoomAvailability(teamMode: number, mapName: string) {
        return await this.fetch<{
            available: boolean;
            openSlots: number;
            canCreateNew: boolean;
            activeGames: number;
            maxConcurrentGames: number;
            modeActiveGames: number;
            totalPlayers: number;
            ts: number;
        }>("private/room_availability", { teamMode, mapName });
    }
}

interface RegionData {
    playerCount: number;
}

const AI_TELEMETRY_TTL_MS = 8000;

export class ApiServer {
    readonly logger = new ServerLogger("Server");

    teamMenu = new TeamMenu(this);

    regions = new Map<string, Region>();

    modes = [...Config.modes];
    clientTheme = Config.clientTheme;

    captchaEnabled = Config.captchaEnabled;

    aiTelemetryByPid = new Map<number, AiTelemetryEntry>();
    aiTelemetryByName = new Map<string, AiTelemetryEntry[]>();

    constructor() {
        for (const region in Config.regions) {
            this.regions.set(region, new Region(region));
        }
    }

    upsertAiTelemetry(rawItems: any[]) {
        const now = Date.now();
        for (const raw of rawItems) {
            if (!raw || typeof raw !== "object") continue;
            const playerId = Number(raw.playerId || 0);
            const name = String(raw.name || "").slice(0, 32);
            if (!playerId && !name) continue;
            const entry: AiTelemetryEntry = {
                playerId,
                name,
                botType: String(raw.botType || "AI").slice(0, 24),
                policyVersion: Number(raw.policyVersion || 0),
                mode: String(raw.mode || "IDLE").slice(0, 48),
                goal: String(raw.goal || "").slice(0, 80),
                goalPos: raw.goalPos && typeof raw.goalPos.x === "number" && typeof raw.goalPos.y === "number"
                    ? { x: raw.goalPos.x, y: raw.goalPos.y }
                    : null,
                pos: raw.pos && typeof raw.pos.x === "number" && typeof raw.pos.y === "number"
                    ? { x: raw.pos.x, y: raw.pos.y }
                    : null,
                hp: typeof raw.hp === "number" ? raw.hp : null,
                kills: Number(raw.kills || 0),
                weapon: String(raw.weapon || "fists").slice(0, 32),
                rlReward: Number(raw.rlReward || 0),
                rlV3: raw.rlV3 && typeof raw.rlV3 === "object" ? raw.rlV3 : null,
                rlV4: raw.rlV4 && typeof raw.rlV4 === "object" ? raw.rlV4 : null,
                source: String(raw.source || "").slice(0, 32),
                updatedAt: now,
            };
            if (playerId > 0) {
                this.aiTelemetryByPid.set(playerId, entry);
            }
            if (name) {
                const list = (this.aiTelemetryByName.get(name) || []).filter(
                    (e) => now - e.updatedAt < AI_TELEMETRY_TTL_MS && (playerId > 0 ? e.playerId !== playerId : true),
                );
                list.push(entry);
                if (list.length > 128) list.splice(0, list.length - 128);
                this.aiTelemetryByName.set(name, list);
            }
        }
        this._pruneAiTelemetry(now);
    }

    _pruneAiTelemetry(now = Date.now()) {
        for (const [pid, e] of this.aiTelemetryByPid.entries()) {
            if (now - e.updatedAt >= AI_TELEMETRY_TTL_MS) {
                this.aiTelemetryByPid.delete(pid);
            }
        }
        for (const [name, list] of this.aiTelemetryByName.entries()) {
            const alive = list.filter((e) => now - e.updatedAt < AI_TELEMETRY_TTL_MS);
            if (alive.length === 0) {
                this.aiTelemetryByName.delete(name);
            } else {
                this.aiTelemetryByName.set(name, alive);
            }
        }
    }

    matchAiTelemetry(playerId: number, name: string, pos?: { x: number; y: number }): AiTelemetryEntry | null {
        const now = Date.now();
        if (playerId > 0) {
            const exact = this.aiTelemetryByPid.get(playerId);
            if (exact && now - exact.updatedAt < AI_TELEMETRY_TTL_MS) {
                return exact;
            }
        }
        if (name) {
            const list = this.aiTelemetryByName.get(name);
            if (list && list.length > 0) {
                let best: AiTelemetryEntry | null = null;
                let bestDist = 45;
                for (const e of list) {
                    if (now - e.updatedAt >= AI_TELEMETRY_TTL_MS) continue;
                    if (pos && e.pos) {
                        const d = Math.hypot(e.pos.x - pos.x, e.pos.y - pos.y);
                        if (d < bestDist) {
                            bestDist = d;
                            best = e;
                        }
                    } else if (!best) {
                        best = e;
                    }
                }
                if (best) return best;
            }
        }
        return null;
    }

    getAiTelemetrySnapshot() {
        const now = Date.now();
        this._pruneAiTelemetry(now);
        const byPid: Record<string, AiTelemetryEntry> = {};
        const byName: Record<string, AiTelemetryEntry[]> = {};
        for (const [pid, e] of this.aiTelemetryByPid.entries()) {
            byPid[String(pid)] = e;
        }
        for (const [name, list] of this.aiTelemetryByName.entries()) {
            byName[name] = list;
        }
        return { bots: Object.values(byPid), byPid, byName, ts: now };
    }

    async getLiveGames(regionId?: string) {
        const targets = regionId && this.regions.has(regionId)
            ? [this.regions.get(regionId)!]
            : [...this.regions.values()];
        const games: any[] = [];
        const now = Date.now();
        this._pruneAiTelemetry(now);

        let failedRegions = 0;
        for (const reg of targets) {
            const res = await reg.getLiveGames();
            if (!res || !Array.isArray(res.games)) {
                failedRegions++;
                continue;
            }
            for (const g of res.games) {
                const players = Array.isArray(g.livingPlayers) ? g.livingPlayers : [];
                const enrichedPlayers = players.map((p: any) => {
                    const ai = this.matchAiTelemetry(Number(p.id || 0), String(p.name || ""), p.pos);
                    return { ...p, ai };
                });
                games.push({ ...g, region: reg.id, livingPlayers: enrichedPlayers });
            }
        }
        return { games, ok: targets.length > 0 && failedRegions === 0, failedRegions, ts: now };
    }

    async spectatePlayer(regionId: string, gameId: string, playerId: number, allowedTeamId?: number) {
        const reg = this.regions.get(regionId) || [...this.regions.values()][0];
        if (!reg) return { error: "invalid_region" };
        const res = await reg.spectatePlayer(gameId, playerId, allowedTeamId);
        if (!res) return { error: "spectate_failed" };
        return res;
    }

    async getServerPerf(regionId?: string) {
        const reg = (regionId && this.regions.get(regionId)) || [...this.regions.values()][0];
        if (!reg) return null;
        return await reg.getPerfStatus();
    }

    async updateServerPerf(patch: Record<string, any>, regionId?: string) {
        const reg = (regionId && this.regions.get(regionId)) || [...this.regions.values()][0];
        if (!reg) return null;
        return await reg.updatePerfConfig(patch);
    }

    async getRoomAvailability(regionId: string | undefined, modeIdx: number) {
        const reg = (regionId && this.regions.get(regionId)) || [...this.regions.values()][0];
        const mode = this.modes[modeIdx] || this.modes[0];
        if (!reg || !mode) {
            return { available: false, openSlots: 0, canCreateNew: false, activeGames: 0, maxConcurrentGames: 0, modeActiveGames: 0, totalPlayers: 0, ts: Date.now() };
        }
        const res = await reg.getRoomAvailability(mode.teamMode, mode.mapName);
        if (!res) {
            return { available: false, openSlots: 0, canCreateNew: false, activeGames: 0, maxConcurrentGames: 0, modeActiveGames: 0, totalPlayers: 0, ts: Date.now() };
        }
        return res;
    }

    init(app: Hono, upgradeWebSocket: UpgradeWebSocket) {
        this.teamMenu.init(app, upgradeWebSocket);
    }

    getSiteInfo(): SiteInfoRes {
        const data: SiteInfoRes = {
            modes: this.modes,
            pops: {},
            youtube: { name: "", link: "" },
            twitch: [],
            country: "US",
            gitRevision: GIT_VERSION,
            captchaEnabled: this.captchaEnabled,
            clientTheme: this.clientTheme,
        };

        for (const [regionId, region] of this.regions.entries()) {
            data.pops[regionId] = {
                playerCount: region.playerCount,
                l10n: Config.regions[regionId].l10n,
            };
        }
        return data;
    }

    updateRegion(regionId: string, regionData: RegionData) {
        const region = this.regions.get(regionId);
        if (!region) {
            this.logger.warn("updateRegion: Invalid region", regionId);
            return;
        }
        region.playerCount = regionData.playerCount;
        region.lastUpdateTime = Date.now();
    }

    async findGame(body: FindGamePrivateBody): Promise<FindGamePrivateRes> {
        const region = this.regions.get(body.region);
        if (region) {
            return await region.findGame(body);
        }
        return { error: "invalid_region" };
    }

    async createBotBattleGame(body: CreateBotBattleGameBody): Promise<CreateBotBattleGameRes> {
        const region = this.regions.get(body.region) || [...this.regions.values()][0];
        if (!region) {
            return { error: "invalid_region" };
        }
        return await region.createBotBattleGame({ ...body, region: region.id });
    }

    async commanderAction(body: Record<string, any>, regionId?: string) {
        const region = (regionId && this.regions.get(regionId)) || [...this.regions.values()][0];
        if (!region) {
            return { ok: false, error: "invalid_region" };
        }
        return (await region.commanderAction(body)) || { ok: false, error: "commander_action_failed" };
    }
}

export const server = new ApiServer();
