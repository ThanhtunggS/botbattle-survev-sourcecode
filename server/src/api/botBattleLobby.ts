import type { Hono } from "hono";
import type { UpgradeWebSocket, WSContext } from "hono/ws";
import { randomUUID } from "node:crypto";
import { GameConfig } from "../../../shared/gameConfig.ts";
import { MapDefs } from "../../../shared/defs/mapDefs.ts";
import { buildFactionCommanderView, buildObserverBattleView } from "../game/commanderEngine.ts";
import type { LiveFactionStats, LivePlayerData, MatchSummaryData } from "../game/ipcTypes.ts";
import type { ApiServer } from "./apiServer.ts";

export type QueueMode = "ranked_war_general" | "casual_war_general" | "ranked_commander" | "casual_commander" | "casual_normal";
export type BotBattleMode = "war_general" | "commander" | "normal";
export type BotBattleMapSize = "default" | "large";

export function isTacticalMode(mode: BotBattleMode): boolean {
    return mode === "commander" || mode === "war_general";
}

export function queueModeToBattleMode(q: QueueMode): BotBattleMode {
    if (q === "ranked_war_general" || q === "casual_war_general") return "war_general";
    if (q === "casual_normal") return "normal";
    return "commander";
}

export function isRankedQueueMode(q: QueueMode): boolean {
    return q === "ranked_war_general" || q === "ranked_commander";
}

export function sanitizeBattleMode(raw: unknown, fallback: BotBattleMode = "normal"): BotBattleMode {
    if (raw === "war_general" || raw === "commander" || raw === "normal") return raw;
    return fallback;
}

export const MAX_ROOM_BOTS = 120;
export const RANKED_TEAM_BOTS = 60;
export const MAX_PARTY_MEMBERS = 5;
export const MATCH_CHECK_DURATION_MS = 10_000;
export const DRAFT_DURATION_MS = 45_000;
export const DRAFT_GRACE_MS = 2_000;
export const REVEAL_DURATION_MS = 3_000;
export const SURRENDER_COOLDOWN_MS = 120_000;
export const SURRENDER_VOTE_DURATION_MS = 20_000;
const RANKED_MAP_POOL = ["main", "woods", "desert", "savannah"];

export function surrenderVotesRequired(activeCount: number): number {
    const n = Math.max(1, Math.floor(activeCount));
    if (n <= 2) return n;
    return n - 1; // 3->2, 4->3, 5->4
}

export function maxAllowedBotsPerFaction(factionCount: number): number {
    const fc = Math.max(2, Math.min(5, Math.floor(Number(factionCount) || 2)));
    return Math.floor(MAX_ROOM_BOTS / fc);
}

export interface LobbyBotSlot {
    id: string;
    label: string;
    count: number;
    botRole: "rl" | "norl";
    commanderReady?: boolean;
}

export interface LobbyCommander {
    id: string;
    name: string;
    avatar: string;
    frame: string;
    factionId: number;
    ready: boolean;
    isHost: boolean;
    bots: LobbyBotSlot[];
    joinedAt: number;
    draftLocked?: boolean;
    draftQuota?: number;
    inMatch?: boolean;
}

export interface FactionSurrenderVote {
    factionId: number;
    initiatorId: string;
    initiatorName: string;
    memberIds: string[];
    votes: Map<string, "yes" | "no" | "pending">;
    required: number;
    total: number;
    startedAt: number;
    expiresAt: number;
    timer: NodeJS.Timeout | null;
}

export interface LobbyDraftMeta {
    startedAt: number;
    endsAt: number;
    durationSec: number;
    revealStartedAt?: number;
    revealEndsAt?: number;
}

export interface PendingMatchCheck {
    id: string;
    queueMode: QueueMode;
    partyAId: string;
    partyBId: string;
    commanderIds: string[];
    responses: Map<string, "pending" | "accepted" | "declined">;
    createdAt: number;
    expiresAt: number;
    timer: NodeJS.Timeout | null;
}

export interface LobbyFaction {
    id: number;
    name: string;
    color: string;
}

export interface LobbyMatchInfo {
    gameId: string;
    urls: string[];
    startedAt: number;
    over: boolean;
    winningTeamId: number;
    aliveCount: number;
    timeRunning: number;
    missingPollCount?: number;
    endReason?: string;
    fallenGeneralFactionId?: number;
    factionStats: LiveFactionStats[];
    livingPlayers: LivePlayerData[];
    matchSummary?: MatchSummaryData | null;
}

export interface LobbyRoom {
    code: string;
    title: string;
    mapName: string;
    mapSize: BotBattleMapSize;
    matchType: "ranked" | "casual" | "custom";
    battleMode: BotBattleMode;
    factionCount: number;
    maxBotsPerFaction: number;
    hostId: string;
    status: "lobby" | "drafting" | "revealing" | "starting" | "in_match" | "finished";
    factions: LobbyFaction[];
    commanders: Map<string, LobbyCommander>;
    match: LobbyMatchInfo | null;
    draft: LobbyDraftMeta | null;
    draftTimer?: NodeJS.Timeout | null;
    revealTimer?: NodeJS.Timeout | null;
    partyIds?: string[];
    surrenderVotes?: Map<number, FactionSurrenderVote>;
    surrenderCooldownUntil?: Map<number, number>;
    surrenderedFactions?: Set<number>;
    createdAt: number;
    updatedAt: number;
}

export interface LobbyRoomSnapshot {
    code: string;
    title: string;
    mapName: string;
    mapSize: BotBattleMapSize;
    matchType: "ranked" | "casual" | "custom";
    battleMode: BotBattleMode;
    factionCount: number;
    maxBotsPerFaction: number;
    hostId: string;
    status: LobbyRoom["status"];
    factions: Array<LobbyFaction & {
        usedBots: number;
        maxBots: number;
        commanders: LobbyCommander[];
    }>;
    totalBots: number;
    playerCount: number;
    match: LobbyMatchInfo | null;
    draft: LobbyDraftMeta | null;
    createdAt: number;
    updatedAt: number;
}

export interface OnlineCommander {
    id: string;
    name: string;
    avatar: string;
    frame: string;
    status: "online" | "in_party" | "searching" | "in_room" | "in_match";
    partyId: string | null;
    roomCode: string | null;
    friends: string[];
    updatedAt: number;
}

export interface PartyMember {
    id: string;
    name: string;
    avatar: string;
    frame: string;
    ready: boolean;
    isLeader: boolean;
    bots: LobbyBotSlot[];
    joinedAt: number;
    inMatch?: boolean;
}

export interface RankedParty {
    id: string;
    leaderId: string;
    queueMode: QueueMode;
    status: "forming" | "searching" | "match_found" | "in_match";
    queueStartedAt: number | null;
    pendingCheckId?: string | null;
    members: Map<string, PartyMember>;
    roomCode: string | null;
    createdAt: number;
    updatedAt: number;
}

export interface MatchDispatchToken {
    joinToken: string;
    botUnitId: string;
    botSlotId: string;
    label: string;
    factionId: number;
    botRole: "rl" | "norl";
}

export interface WsConnectionMeta {
    commanderId: string | null;
    roomCode: string | null;
    partyId: string | null;
    sentLayoutGames: Set<string>;
    ws: WSContext;
}

export const DEFAULT_FACTIONS: LobbyFaction[] = [
    { id: 1, name: "Phe Đỏ", color: "#ef4444" },
    { id: 2, name: "Phe Xanh", color: "#3b82f6" },
    { id: 3, name: "Phe Vàng", color: "#f59e0b" },
    { id: 4, name: "Phe Tím", color: "#a855f7" },
    { id: 5, name: "Phe Lục", color: "#10b981" },
];

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
    const n = Math.floor(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

function sanitizeText(value: unknown, maxLen: number, fallback = ""): string {
    const s = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    return (s || fallback).slice(0, maxLen);
}

function sanitizeAvatar(value: unknown): string {
    const s = String(value ?? "").trim();
    if (!s) return "crest_gold";
    if (s.startsWith("data:image/")) {
        return s.length <= 350000 ? s : "crest_gold";
    }
    return sanitizeText(s, 32, "crest_gold");
}

function sanitizeBots(raw: unknown): LobbyBotSlot[] {
    if (!Array.isArray(raw)) return [];
    const out: LobbyBotSlot[] = [];
    for (let i = 0; i < Math.min(raw.length, 16); i++) {
        const item = raw[i];
        if (!item || typeof item !== "object") continue;
        const id = sanitizeText((item as any).id, 64, `slot_${i + 1}`);
        const label = sanitizeText((item as any).label, 28, `Bot_${i + 1}`);
        const count = clampInt((item as any).count, 0, RANKED_TEAM_BOTS, 0);
        const botRole = (item as any).botRole === "norl" ? "norl" : "rl";
        const commanderReady = Boolean((item as any).commanderReady);
        if (count <= 0) continue;
        out.push({ id, label, count, botRole, commanderReady });
    }
    return out;
}

export function normalizePartyLoadout(bots: LobbyBotSlot[], quota: number): LobbyBotSlot[] {
    if (bots.length === 0 || quota <= 0) return [];
    const total = bots.reduce((s, b) => s + b.count, 0);
    if (total <= 0) return [];
    if (total === quota) return bots.map((b) => ({ ...b }));

    // Largest-remainder scaling so total ALWAYS equals exact quota
    const scaled = bots.map((b) => {
        const exact = (b.count / total) * quota;
        const floor = Math.floor(exact);
        return { b, floor, rem: exact - floor };
    });
    let sum = scaled.reduce((s, x) => s + x.floor, 0);
    const ordered = [...scaled].sort((a, c) => c.rem - a.rem);
    let idx = 0;
    while (sum < quota && ordered.length > 0) {
        ordered[idx % ordered.length].floor += 1;
        sum += 1;
        idx++;
    }
    return scaled
        .filter((x) => x.floor > 0)
        .map((x) => ({ ...x.b, count: x.floor }));
}

function normalizeQueueMode(raw: unknown): QueueMode {
    if (
        raw === "ranked_war_general"
        || raw === "casual_war_general"
        || raw === "casual_commander"
        || raw === "casual_normal"
        || raw === "ranked_commander"
    ) {
        return raw;
    }
    return "ranked_war_general";
}

export class BotBattleLobby {
    readonly rooms = new Map<string, LobbyRoom>();
    readonly onlineCommanders = new Map<string, OnlineCommander>();
    readonly parties = new Map<string, RankedParty>();
    readonly pendingChecks = new Map<string, PendingMatchCheck>();
    readonly queues: Record<QueueMode, string[]> = {
        ranked_war_general: [],
        casual_war_general: [],
        ranked_commander: [],
        casual_commander: [],
        casual_normal: [],
    };

    matchCheckDurationMs = MATCH_CHECK_DURATION_MS;
    draftDurationMs = DRAFT_DURATION_MS;
    draftGraceMs = DRAFT_GRACE_MS;
    revealDurationMs = REVEAL_DURATION_MS;
    surrenderCooldownMs = SURRENDER_COOLDOWN_MS;
    surrenderVoteDurationMs = SURRENDER_VOTE_DURATION_MS;
    missingPollsBeforeEnd = 15;
    get rankedQueue(): string[] {
        return this.queues.ranked_war_general;
    }

    private readonly _clients = new Map<string, WsConnectionMeta>();
    private _pollTimer: NodeJS.Timeout | null = null;
    private _pollTick = 0;
    private _pollBusy = false;
    private readonly _apiServer: ApiServer;

    constructor(apiServer: ApiServer) {
        this._apiServer = apiServer;
    }

    startPolling() {
        if (this._pollTimer) return;
        this._pollTimer = setInterval(() => {
            this._pollTick++;
            const hasActiveMatch = [...this.rooms.values()].some(
                (r) => r.status === "in_match" && r.match && !r.match.over,
            );
            if (hasActiveMatch || this._pollTick % 10 === 0) {
                void this.pollLiveMatches();
            }
        }, 100);
    }

    stopPolling() {
        if (this._pollTimer) {
            clearInterval(this._pollTimer);
            this._pollTimer = null;
        }
    }

    private _genRoomCode(): string {
        for (let attempt = 0; attempt < 100; attempt++) {
            let code = "";
            for (let i = 0; i < 6; i++) {
                code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
            }
            if (!this.rooms.has(code)) return code;
        }
        return randomUUID().slice(0, 6).toUpperCase();
    }

    private _makeFactions(count: number, custom?: Partial<LobbyFaction>[]): LobbyFaction[] {
        const out: LobbyFaction[] = [];
        for (let i = 0; i < count; i++) {
            const def = DEFAULT_FACTIONS[i];
            const ov = custom?.find((f) => f.id === i + 1);
            out.push({
                id: i + 1,
                name: sanitizeText(ov?.name, 24, def.name),
                color: sanitizeText(ov?.color, 16, def.color),
            });
        }
        return out;
    }

    /* ============================================================
       ONLINE PRESENCE & FRIENDS
       ============================================================ */
    registerCommander(params: {
        id: string;
        name?: string;
        avatar?: string;
        frame?: string;
        friends?: string[];
    }): OnlineCommander {
        const id = sanitizeText(params.id, 64, randomUUID());
        const existing = this.onlineCommanders.get(id);
        const rec: OnlineCommander = {
            id,
            name: sanitizeText(params.name, 24, existing?.name || "Chỉ huy"),
            avatar: params.avatar !== undefined ? sanitizeAvatar(params.avatar) : (existing?.avatar || "crest_gold"),
            frame: sanitizeText(params.frame, 16, existing?.frame || "gold"),
            status: existing?.status || "online",
            partyId: existing?.partyId || null,
            roomCode: existing?.roomCode || null,
            friends: Array.isArray(params.friends)
                ? params.friends.slice(0, 100).map((f) => sanitizeText(f, 64)).filter(Boolean)
                : (existing?.friends || []),
            updatedAt: Date.now(),
        };
        this.onlineCommanders.set(id, rec);
        this._broadcastPresence();
        return rec;
    }

    listOnlineCommanders() {
        return [...this.onlineCommanders.values()].map((c) => ({
            id: c.id,
            name: c.name,
            avatar: c.avatar,
            frame: c.frame,
            status: c.status,
            partyId: c.partyId,
            roomCode: c.roomCode,
            updatedAt: c.updatedAt,
        }));
    }

    private _setCommanderStatus(id: string, status: OnlineCommander["status"], extra?: { partyId?: string | null; roomCode?: string | null }) {
        const c = this.onlineCommanders.get(id);
        if (!c) return;
        c.status = status;
        if (extra && extra.partyId !== undefined) c.partyId = extra.partyId;
        if (extra && extra.roomCode !== undefined) c.roomCode = extra.roomCode;
        c.updatedAt = Date.now();
    }

    private _broadcastPresence() {
        const list = this.listOnlineCommanders();
        for (const meta of this._clients.values()) {
            this._sendJson(meta.ws, {
                type: "presence_update",
                online: list,
            });
        }
    }

    /* ============================================================
       RANKED 60v60 PARTY & SERVER-SIDE AUTO MATCHMAKING
       ============================================================ */
    createOrGetParty(params: {
        commanderId: string;
        name?: string;
        avatar?: string;
        frame?: string;
        queueMode?: QueueMode;
        forceNew?: boolean;
    }): RankedParty {
        const online = this.registerCommander({
            id: params.commanderId,
            name: params.name,
            avatar: params.avatar,
            frame: params.frame,
        });
        const requestedMode = params.queueMode ? normalizeQueueMode(params.queueMode) : undefined;

        // Leave any lingering custom/lobby room before joining matchmaking party
        if (online.roomCode) {
            const r = this.rooms.get(online.roomCode);
            if (r && r.status !== "in_match") {
                this.leaveRoom(online.roomCode, online.id);
            }
        }

        if (online.partyId) {
            const existing = this.parties.get(online.partyId);
            if (existing && existing.members.has(online.id)) {
                if (params.forceNew || (requestedMode && existing.queueMode !== requestedMode && existing.status === "forming")) {
                    this.leaveParty(online.id);
                } else {
                    if (requestedMode && existing.status === "forming" && existing.leaderId === online.id) {
                        existing.queueMode = requestedMode;
                        existing.updatedAt = Date.now();
                        this._broadcastPartyState(existing);
                    }
                    return existing;
                }
            } else {
                this._setCommanderStatus(online.id, "online", { partyId: null });
            }
        }
        const id = `pty_${randomUUID().slice(0, 8)}`;
        const now = Date.now();
        const member: PartyMember = {
            id: online.id,
            name: online.name,
            avatar: online.avatar,
            frame: online.frame,
            ready: true,
            isLeader: true,
            bots: [],
            joinedAt: now,
        };
        const party: RankedParty = {
            id,
            leaderId: online.id,
            queueMode: requestedMode || "ranked_war_general",
            status: "forming",
            queueStartedAt: null,
            members: new Map([[online.id, member]]),
            roomCode: null,
            createdAt: now,
            updatedAt: now,
        };
        this.parties.set(id, party);
        for (const meta of this._clients.values()) {
            if (meta.commanderId === online.id) meta.partyId = id;
        }
        this._setCommanderStatus(online.id, "in_party", { partyId: id, roomCode: null });
        this._broadcastPresence();
        this._broadcastPartyState(party);
        return party;
    }

    setPartyMode(commanderId: string, rawMode: unknown): { ok: true; party: RankedParty } | { error: string } {
        const partyId = this.onlineCommanders.get(commanderId)?.partyId;
        const party = partyId ? this.parties.get(partyId) : undefined;
        if (!party) return { error: "party_not_found" };
        if (party.leaderId !== commanderId) return { error: "leader_only" };
        if (party.status !== "forming") return { error: "party_locked" };
        party.queueMode = normalizeQueueMode(rawMode);
        party.updatedAt = Date.now();
        this._broadcastPartyState(party);
        return { ok: true, party };
    }

    private _rebalancePartyQuotas(party: RankedParty) {
        const quota = Math.floor(RANKED_TEAM_BOTS / Math.max(1, party.members.size));
        for (const m of party.members.values()) {
            if (m.bots.length > 0) {
                m.bots = normalizePartyLoadout(m.bots, quota);
            }
        }
    }

    addMemberToParty(partyId: string, params: { commanderId: string; name?: string; avatar?: string; frame?: string }): { ok: true; party: RankedParty } | { error: string } {
        const party = this.parties.get(partyId);
        if (!party) return { error: "party_not_found" };
        if (party.status !== "forming") return { error: "party_locked" };
        if (party.members.has(params.commanderId)) return { ok: true, party };
        if (party.members.size >= MAX_PARTY_MEMBERS) return { error: "party_full" };

        // Leave previous party & any lingering custom room cleanly
        this.leaveParty(params.commanderId);
        const existingCmd = this.onlineCommanders.get(params.commanderId);
        if (existingCmd?.roomCode) {
            this.leaveRoom(existingCmd.roomCode, params.commanderId);
        }

        const online = this.registerCommander({
            id: params.commanderId,
            name: params.name,
            avatar: params.avatar,
            frame: params.frame,
        });
        party.members.set(online.id, {
            id: online.id,
            name: online.name,
            avatar: online.avatar,
            frame: online.frame,
            ready: false,
            isLeader: false,
            bots: [],
            joinedAt: Date.now(),
        });
        this._rebalancePartyQuotas(party);
        party.updatedAt = Date.now();
        for (const meta of this._clients.values()) {
            if (meta.commanderId === online.id) meta.partyId = party.id;
        }
        this._setCommanderStatus(online.id, "in_party", { partyId: party.id, roomCode: null });
        this._broadcastPartyState(party);
        this._broadcastPresence();
        return { ok: true, party };
    }

    leaveParty(commanderId: string) {
        const cmd = this.onlineCommanders.get(commanderId);
        // Find party by onlineCommanders pointer OR full scan (prevents ghost members after reconnect/disconnect)
        let party = cmd?.partyId ? this.parties.get(cmd.partyId) : undefined;
        const foundParties: RankedParty[] = [];
        if (party) foundParties.push(party);
        for (const p of this.parties.values()) {
            if (p.members.has(commanderId) && !foundParties.includes(p)) {
                foundParties.push(p);
            }
        }

        for (const meta of this._clients.values()) {
            if (meta.commanderId === commanderId) meta.partyId = null;
        }
        if (cmd) {
            this._setCommanderStatus(commanderId, cmd.roomCode ? "in_room" : "online", { partyId: null });
        }

        if (foundParties.length === 0) return;

        for (const p of foundParties) {
            if (p.pendingCheckId) {
                this._cancelMatchCheck(p.pendingCheckId, "disconnected", commanderId);
            }
            this._removeFromQueue(p.id);
            if (p.status === "searching" || p.status === "match_found") {
                p.status = "forming";
                p.queueStartedAt = null;
                p.pendingCheckId = null;
                for (const m of p.members.values()) {
                    if (m.id !== commanderId) this._setCommanderStatus(m.id, "in_party");
                }
            }
            p.members.delete(commanderId);
            this._sendToCommander(commanderId, { type: "party_left", partyId: p.id });

            if (p.members.size === 0) {
                this.parties.delete(p.id);
            } else {
                if (p.leaderId === commanderId) {
                    const nextLeader = [...p.members.values()][0];
                    nextLeader.isLeader = true;
                    nextLeader.ready = true;
                    p.leaderId = nextLeader.id;
                }
                this._rebalancePartyQuotas(p);
                p.updatedAt = Date.now();
                this._broadcastPartyState(p);
            }
        }
        this._broadcastPresence();
    }

    setPartyMemberBots(commanderId: string, rawBots: unknown): { ok: true; quota: number; bots: LobbyBotSlot[] } | { error: string; quota?: number } {
        const partyId = this.onlineCommanders.get(commanderId)?.partyId;
        const party = partyId ? this.parties.get(partyId) : undefined;
        if (!party) return { error: "party_not_found" };
        if (party.status !== "forming") return { error: "party_locked" };
        const member = party.members.get(commanderId);
        if (!member) return { error: "member_not_found" };

        const quota = Math.floor(RANKED_TEAM_BOTS / Math.max(1, party.members.size));
        const clean = sanitizeBots(rawBots);
        const normalized = clean.length > 0 ? normalizePartyLoadout(clean, quota) : [];
        member.bots = normalized;
        party.updatedAt = Date.now();
        this._broadcastPartyState(party);
        return { ok: true, quota, bots: normalized };
    }

    setPartyMemberReady(commanderId: string, ready: boolean): { ok: true } | { error: string } {
        const partyId = this.onlineCommanders.get(commanderId)?.partyId;
        const party = partyId ? this.parties.get(partyId) : undefined;
        if (!party) return { error: "party_not_found" };
        const member = party.members.get(commanderId);
        if (!member) return { error: "member_not_found" };
        member.ready = Boolean(ready);
        party.updatedAt = Date.now();
        this._broadcastPartyState(party);
        return { ok: true };
    }

    private _removeFromQueue(partyId: string) {
        for (const mode of Object.keys(this.queues) as QueueMode[]) {
            const q = this.queues[mode];
            const idx = q.indexOf(partyId);
            if (idx >= 0) q.splice(idx, 1);
        }
    }

    async startRankedQueue(commanderId: string, overrideMode?: unknown): Promise<{ ok: true; matched: boolean; checkId?: string; gameId?: string; queueMode?: QueueMode } | { error: string }> {
        const partyId = this.onlineCommanders.get(commanderId)?.partyId;
        const party = partyId ? this.parties.get(partyId) : undefined;
        if (!party) return { error: "party_not_found" };
        if (party.leaderId !== commanderId) return { error: "leader_only" };
        if (party.status === "searching" || party.status === "match_found") {
            return { ok: true, matched: party.status === "match_found", checkId: party.pendingCheckId || undefined, queueMode: party.queueMode };
        }

        if (overrideMode !== undefined) {
            party.queueMode = normalizeQueueMode(overrideMode);
        }

        for (const m of party.members.values()) {
            if (!m.isLeader && !m.ready) return { error: "members_not_ready" };
            if (m.inMatch) return { error: "teammate_in_match" };
        }

        const qMode = party.queueMode;
        const q = this.queues[qMode];
        party.status = "searching";
        party.queueStartedAt = Date.now();
        party.pendingCheckId = null;
        party.updatedAt = Date.now();
        this._removeFromQueue(party.id);
        q.push(party.id);
        for (const m of party.members.values()) {
            this._setCommanderStatus(m.id, "searching");
        }
        this._broadcastPartyState(party);
        this._broadcastPresence();

        const matched = await this.tryMatchQueue(qMode);
        return { ok: true, matched: Boolean(matched), checkId: matched?.checkId, queueMode: qMode };
    }

    cancelRankedQueue(commanderId: string): { ok: true } | { error: string } {
        const partyId = this.onlineCommanders.get(commanderId)?.partyId;
        const party = partyId ? this.parties.get(partyId) : undefined;
        if (!party) return { error: "party_not_found" };
        if (party.pendingCheckId) {
            this._cancelMatchCheck(party.pendingCheckId, "declined", commanderId);
            return { ok: true };
        }
        this._removeFromQueue(party.id);
        if (party.status === "searching") {
            party.status = "forming";
            party.queueStartedAt = null;
            party.updatedAt = Date.now();
            for (const m of party.members.values()) {
                this._setCommanderStatus(m.id, "in_party");
            }
            this._broadcastPartyState(party);
            this._broadcastPresence();
        }
        return { ok: true };
    }

    async tryMatchRankedQueue(): Promise<{ checkId: string; queueMode: QueueMode; battleMode: BotBattleMode; matchType: "ranked" | "casual" } | null> {
        return await this.tryMatchQueue("ranked_war_general");
    }

    async tryMatchQueue(queueMode: QueueMode): Promise<{ checkId: string; queueMode: QueueMode; battleMode: BotBattleMode; matchType: "ranked" | "casual" } | null> {
        const q = this.queues[queueMode];
        for (let i = q.length - 1; i >= 0; i--) {
            const p = this.parties.get(q[i]);
            if (!p || p.status !== "searching" || p.queueMode !== queueMode) {
                q.splice(i, 1);
            }
        }
        if (q.length < 2) return null;

        const idA = q.shift()!;
        const pickIdx = q.length > 1
            ? Math.floor(Math.random() * q.length)
            : 0;
        const idB = q.splice(pickIdx, 1)[0];

        const partyA = this.parties.get(idA);
        const partyB = this.parties.get(idB);
        if (!partyA || !partyB) return null;

        const check = this._createPendingMatchCheck(queueMode, partyA, partyB);
        const matchType: "ranked" | "casual" = isRankedQueueMode(queueMode) ? "ranked" : "casual";
        const battleMode: BotBattleMode = queueModeToBattleMode(queueMode);
        return { checkId: check.id, queueMode, battleMode, matchType };
    }

    private _createPendingMatchCheck(queueMode: QueueMode, partyA: RankedParty, partyB: RankedParty): PendingMatchCheck {
        const now = Date.now();
        const id = `chk_${randomUUID().slice(0, 8)}`;
        const commanderIds = [...partyA.members.keys(), ...partyB.members.keys()];
        const responses = new Map<string, "pending" | "accepted" | "declined">();
        for (const cid of commanderIds) responses.set(cid, "pending");

        const check: PendingMatchCheck = {
            id,
            queueMode,
            partyAId: partyA.id,
            partyBId: partyB.id,
            commanderIds,
            responses,
            createdAt: now,
            expiresAt: now + this.matchCheckDurationMs,
            timer: null,
        };
        check.timer = setTimeout(() => {
            this._cancelMatchCheck(id, "timeout");
        }, this.matchCheckDurationMs);
        check.timer.unref?.();

        this.pendingChecks.set(id, check);
        for (const p of [partyA, partyB]) {
            p.status = "match_found";
            p.pendingCheckId = id;
            p.updatedAt = now;
            this._broadcastPartyState(p);
        }

        const durationSec = Math.max(1, Math.round(this.matchCheckDurationMs / 1000));
        for (const cid of commanderIds) {
            this._sendToCommander(cid, {
                type: "match_check_start",
                checkId: id,
                queueMode,
                total: commanderIds.length,
                accepted: 0,
                expiresAt: check.expiresAt,
                durationSec,
            });
        }
        return check;
    }

    respondMatchCheck(
        commanderId: string,
        checkId: string | undefined,
        accept: boolean,
    ): { ok: true; status: "accepted" | "declined" | "drafting"; accepted?: number; total?: number; roomCode?: string } | { error: string } {
        let check = checkId ? this.pendingChecks.get(checkId) : undefined;
        if (!check) {
            for (const c of this.pendingChecks.values()) {
                if (c.responses.has(commanderId)) {
                    check = c;
                    break;
                }
            }
        }
        if (!check || !check.responses.has(commanderId)) {
            return { error: "check_not_found" };
        }
        if (!accept) {
            check.responses.set(commanderId, "declined");
            this._cancelMatchCheck(check.id, "declined", commanderId);
            return { ok: true, status: "declined" };
        }

        check.responses.set(commanderId, "accepted");
        let accepted = 0;
        for (const st of check.responses.values()) {
            if (st === "accepted") accepted++;
        }
        const total = check.commanderIds.length;
        for (const cid of check.commanderIds) {
            this._sendToCommander(cid, {
                type: "match_check_update",
                checkId: check.id,
                accepted,
                total,
                expiresAt: check.expiresAt,
                myState: check.responses.get(cid) || "pending",
            });
        }

        if (accepted >= total) {
            if (check.timer) clearTimeout(check.timer);
            check.timer = null;
            this.pendingChecks.delete(check.id);
            const room = this._beginRankedDraft(check);
            if (!room) return { error: "draft_start_failed" };
            return { ok: true, status: "drafting", accepted, total, roomCode: room.code };
        }
        return { ok: true, status: "accepted", accepted, total };
    }

    private _cancelMatchCheck(checkId: string, reason: "declined" | "timeout" | "disconnected", culpritId?: string) {
        const check = this.pendingChecks.get(checkId);
        if (!check) return;
        if (check.timer) clearTimeout(check.timer);
        check.timer = null;
        this.pendingChecks.delete(checkId);

        const partyA = this.parties.get(check.partyAId);
        const partyB = this.parties.get(check.partyBId);
        const now = Date.now();

        const isPartyAtFault = (p: RankedParty): boolean => {
            if (culpritId && p.members.has(culpritId)) return true;
            for (const cid of p.members.keys()) {
                const st = check.responses.get(cid);
                if (reason === "timeout" && st !== "accepted") return true;
                if (st === "declined") return true;
            }
            return false;
        };

        for (const p of [partyA, partyB]) {
            if (!p) continue;
            p.pendingCheckId = null;
            const atFault = isPartyAtFault(p);
            if (atFault) {
                p.status = "forming";
                p.queueStartedAt = null;
                p.updatedAt = now;
                for (const m of p.members.values()) {
                    this._setCommanderStatus(m.id, "in_party");
                    this._sendToCommander(m.id, {
                        type: "match_check_cancelled",
                        checkId,
                        reason,
                        requeued: false,
                    });
                }
            } else {
                p.status = "searching";
                p.updatedAt = now;
                this._removeFromQueue(p.id);
                this.queues[check.queueMode].unshift(p.id);
                for (const m of p.members.values()) {
                    this._setCommanderStatus(m.id, "searching");
                    this._sendToCommander(m.id, {
                        type: "match_check_cancelled",
                        checkId,
                        reason,
                        requeued: true,
                    });
                }
            }
            this._broadcastPartyState(p);
        }
        this._broadcastPresence();
    }

    private _beginRankedDraft(check: PendingMatchCheck): LobbyRoom | null {
        const partyA = this.parties.get(check.partyAId);
        const partyB = this.parties.get(check.partyBId);
        if (!partyA || !partyB) return null;

        const queueMode = check.queueMode;
        const matchType: "ranked" | "casual" = isRankedQueueMode(queueMode) ? "ranked" : "casual";
        const battleMode: BotBattleMode = queueModeToBattleMode(queueMode);
        const roomTitle = queueMode === "ranked_war_general"
            ? "Đấu Hạng War General 60v60"
            : queueMode === "casual_war_general"
                ? "Đấu Thường War General 60v60"
                : queueMode === "ranked_commander"
                    ? "Đấu Hạng Commander 60v60"
                    : queueMode === "casual_commander"
                        ? "Đấu Thường Commander 60v60"
                        : "Normal Battle 60v60";

        const mapName = RANKED_MAP_POOL[Math.floor(Math.random() * RANKED_MAP_POOL.length)];
        const code = this._genRoomCode();
        const now = Date.now();
        const commanders = new Map<string, LobbyCommander>();
        const allLeaderId = partyA.leaderId;

        const addPartyToCommanders = (party: RankedParty, factionId: number) => {
            const quota = Math.floor(RANKED_TEAM_BOTS / Math.max(1, party.members.size));
            for (const m of party.members.values()) {
                commanders.set(m.id, {
                    id: m.id,
                    name: m.name,
                    avatar: m.avatar,
                    frame: m.frame,
                    factionId,
                    ready: true,
                    isHost: m.id === allLeaderId,
                    bots: [],
                    joinedAt: now,
                    draftLocked: false,
                    draftQuota: quota,
                });
            }
        };
        addPartyToCommanders(partyA, 1);
        addPartyToCommanders(partyB, 2);

        const room: LobbyRoom = {
            code,
            title: roomTitle,
            mapName,
            mapSize: "large",
            matchType,
            battleMode,
            factionCount: 2,
            maxBotsPerFaction: RANKED_TEAM_BOTS,
            hostId: allLeaderId,
            status: "drafting",
            factions: this._makeFactions(2, [
                { id: 1, name: "Phe Đỏ", color: "#ef4444" },
                { id: 2, name: "Phe Xanh", color: "#3b82f6" },
            ]),
            commanders,
            match: null,
            draft: {
                startedAt: now,
                endsAt: now + this.draftDurationMs,
                durationSec: Math.max(1, Math.round(this.draftDurationMs / 1000)),
            },
            draftTimer: null,
            revealTimer: null,
            partyIds: [partyA.id, partyB.id],
            createdAt: now,
            updatedAt: now,
        };
        this.rooms.set(code, room);

        for (const p of [partyA, partyB]) {
            p.status = "in_match";
            p.pendingCheckId = null;
            p.roomCode = code;
            p.queueStartedAt = null;
            for (const m of p.members.values()) {
                this._setCommanderStatus(m.id, "in_match", { roomCode: code });
            }
            this._broadcastPartyState(p);
        }

        for (const meta of this._clients.values()) {
            if (meta.commanderId && room.commanders.has(meta.commanderId)) {
                meta.roomCode = code;
            }
        }

        this._startDraftTimer(room);
        this._broadcastPresence();
        this._broadcastDraftState(room);
        return room;
    }

    private _startDraftTimer(room: LobbyRoom) {
        if (room.draftTimer) clearTimeout(room.draftTimer);
        room.draftTimer = setTimeout(() => {
            void this._onDraftTimeout(room.code);
        }, this.draftDurationMs + this.draftGraceMs);
        room.draftTimer.unref?.();
    }

    private _clearRoomTimers(room: LobbyRoom) {
        if (room.draftTimer) {
            clearTimeout(room.draftTimer);
            room.draftTimer = null;
        }
        if (room.revealTimer) {
            clearTimeout(room.revealTimer);
            room.revealTimer = null;
        }
        if (room.surrenderVotes) {
            for (const v of room.surrenderVotes.values()) {
                if (v.timer) clearTimeout(v.timer);
            }
            room.surrenderVotes.clear();
        }
    }

    serializeDraftFor(room: LobbyRoom, viewerFactionId: number, revealAll = false) {
        let lockedCommanders = 0;
        const totalCommanders = room.commanders.size;
        for (const c of room.commanders.values()) {
            if (c.draftLocked) lockedCommanders++;
        }

        const factions = room.factions.map((f) => {
            const cmds = [...room.commanders.values()].filter((c) => c.factionId === f.id);
            const visible = revealAll || f.id === viewerFactionId;
            const usedBots = visible
                ? cmds.reduce((acc, c) => acc + c.bots.reduce((s, b) => s + b.count, 0), 0)
                : 0;

            return {
                ...f,
                hidden: !visible,
                usedBots,
                maxBots: room.maxBotsPerFaction,
                commanders: cmds.map((c) => ({
                    id: c.id,
                    name: c.name,
                    avatar: c.avatar,
                    frame: c.frame,
                    factionId: c.factionId,
                    isHost: c.isHost,
                    draftLocked: Boolean(c.draftLocked),
                    draftQuota: c.draftQuota ?? room.maxBotsPerFaction,
                    bots: visible ? c.bots : [],
                    botCount: visible ? c.bots.reduce((s, b) => s + b.count, 0) : 0,
                })),
            };
        });

        return {
            code: room.code,
            title: room.title,
            mapName: room.mapName,
            mapSize: room.mapSize,
            matchType: room.matchType,
            battleMode: room.battleMode,
            status: room.status,
            factionCount: room.factionCount,
            maxBotsPerFaction: room.maxBotsPerFaction,
            viewerFactionId,
            revealed: revealAll,
            draft: room.draft,
            totalCommanders,
            lockedCommanders,
            factions,
        };
    }

    private _broadcastDraftState(room: LobbyRoom) {
        for (const meta of this._clients.values()) {
            if (meta.roomCode !== room.code || !meta.commanderId) continue;
            const cmd = room.commanders.get(meta.commanderId);
            if (!cmd) continue;
            this._sendJson(meta.ws, {
                type: "draft_state",
                draft: this.serializeDraftFor(room, cmd.factionId, room.status === "revealing"),
            });
        }
    }

    draftSetBots(
        roomCode: string,
        commanderId: string,
        rawBots: unknown,
    ): { ok: true; bots: LobbyBotSlot[]; maxAllowed: number } | { error: string; maxAllowed?: number } {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        if (room.status !== "drafting") return { error: "not_in_draft" };
        const cmd = room.commanders.get(commanderId);
        if (!cmd) return { error: "commander_not_found" };
        if (cmd.draftLocked) return { error: "already_locked" };

        const clean = sanitizeBots(rawBots);
        const requested = clean.reduce((sum, b) => sum + b.count, 0);
        const isExactQuota = room.matchType === "ranked" || room.matchType === "casual";
        const maxAllowed = isExactQuota
            ? (cmd.draftQuota ?? RANKED_TEAM_BOTS)
            : Math.max(0, room.maxBotsPerFaction - this.getFactionBotUsage(room, cmd.factionId, commanderId));

        if (requested > maxAllowed) {
            return { error: "faction_bot_cap_exceeded", maxAllowed };
        }
        cmd.bots = clean;
        room.updatedAt = Date.now();
        this._broadcastDraftState(room);
        return { ok: true, bots: clean, maxAllowed };
    }

    async draftLock(
        roomCode: string,
        commanderId: string,
        rawBots?: unknown,
    ): Promise<{ ok: true; allLocked: boolean; status: LobbyRoom["status"] } | { error: string; required?: number; current?: number; maxAllowed?: number }> {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        if (room.status !== "drafting") return { error: "not_in_draft" };
        const cmd = room.commanders.get(commanderId);
        if (!cmd) return { error: "commander_not_found" };
        if (cmd.draftLocked) {
            const allLocked = [...room.commanders.values()].every((c) => c.draftLocked);
            return { ok: true, allLocked, status: room.status };
        }

        const isExactQuota = room.matchType === "ranked" || room.matchType === "casual";
        const maxAllowed = isExactQuota
            ? (cmd.draftQuota ?? RANKED_TEAM_BOTS)
            : Math.max(0, room.maxBotsPerFaction - this.getFactionBotUsage(room, cmd.factionId, commanderId));

        if (rawBots !== undefined) {
            const clean = sanitizeBots(rawBots);
            const reqCount = clean.reduce((s, b) => s + b.count, 0);
            if (reqCount > maxAllowed) {
                return { error: "faction_bot_cap_exceeded", maxAllowed };
            }
            cmd.bots = clean;
        }

        const total = cmd.bots.reduce((s, b) => s + b.count, 0);
        if (isExactQuota) {
            const required = cmd.draftQuota ?? RANKED_TEAM_BOTS;
            if (total !== required) {
                return { error: "incomplete_bot_squad", required, current: total };
            }
        } else {
            if (total < 1) {
                return { error: "need_at_least_one_bot" };
            }
            if (total > maxAllowed) {
                return { error: "faction_bot_cap_exceeded", maxAllowed };
            }
        }

        cmd.draftLocked = true;
        room.updatedAt = Date.now();
        this._broadcastDraftState(room);

        const allLocked = [...room.commanders.values()].every((c) => c.draftLocked);
        if (allLocked) {
            await this._enterRevealAndLaunch(room);
        }
        return { ok: true, allLocked, status: room.status };
    }

    private async _onDraftTimeout(roomCode: string) {
        const room = this.rooms.get(roomCode);
        if (!room || room.status !== "drafting") return;
        room.draftTimer = null;

        const isExactQuota = room.matchType === "ranked" || room.matchType === "casual";
        for (const cmd of room.commanders.values()) {
            if (cmd.draftLocked) continue;
            const total = cmd.bots.reduce((s, b) => s + b.count, 0);
            if (isExactQuota) {
                const quota = cmd.draftQuota ?? RANKED_TEAM_BOTS;
                if (total > 0) {
                    cmd.bots = normalizePartyLoadout(cmd.bots, quota);
                    cmd.draftLocked = true;
                }
            } else if (total >= 1) {
                cmd.draftLocked = true;
            }
        }

        const activeFactions = new Set<number>();
        for (const cmd of room.commanders.values()) {
            const total = cmd.bots.reduce((s, b) => s + b.count, 0);
            if (cmd.draftLocked && total > 0) activeFactions.add(cmd.factionId);
        }
        const allLocked = [...room.commanders.values()].every((c) => c.draftLocked);

        if (allLocked && activeFactions.size >= 2) {
            await this._enterRevealAndLaunch(room);
        } else {
            this._cancelDraft(room, "draft_timeout");
        }
    }

    private _cancelDraft(room: LobbyRoom, reason: string, culpritId?: string) {
        this._clearRoomTimers(room);
        room.draft = null;

        if (room.matchType === "custom") {
            room.status = "lobby";
            for (const c of room.commanders.values()) {
                c.draftLocked = false;
                if (!c.isHost) c.ready = false;
            }
            room.updatedAt = Date.now();
            this._broadcastToRoom(room, {
                type: "draft_cancelled",
                roomCode: room.code,
                reason,
                culpritId,
                returnTo: "room",
            });
            this._broadcastRoomState(room);
            return;
        }

        this._broadcastToRoom(room, {
            type: "draft_cancelled",
            roomCode: room.code,
            reason,
            culpritId,
            returnTo: "ranked",
        });
        for (const meta of this._clients.values()) {
            if (meta.roomCode === room.code) meta.roomCode = null;
        }
        for (const pid of room.partyIds || []) {
            const p = this.parties.get(pid);
            if (!p) continue;
            p.status = "forming";
            p.roomCode = null;
            p.pendingCheckId = null;
            p.updatedAt = Date.now();
            for (const m of p.members.values()) {
                this._setCommanderStatus(m.id, "in_party", { roomCode: null });
            }
            this._broadcastPartyState(p);
        }
        this.rooms.delete(room.code);
        this._broadcastPresence();
    }

    private async _enterRevealAndLaunch(room: LobbyRoom) {
        if (room.status !== "drafting") return;
        if (room.draftTimer) {
            clearTimeout(room.draftTimer);
            room.draftTimer = null;
        }
        const now = Date.now();
        const revealMs = Math.max(0, this.revealDurationMs);
        room.status = "revealing";
        room.draft = {
            ...(room.draft || { startedAt: now, endsAt: now, durationSec: 45 }),
            revealStartedAt: now,
            revealEndsAt: now + revealMs,
        };
        room.updatedAt = now;

        for (const meta of this._clients.values()) {
            if (meta.roomCode !== room.code || !meta.commanderId) continue;
            const cmd = room.commanders.get(meta.commanderId);
            if (!cmd) continue;
            this._sendJson(meta.ws, {
                type: "draft_reveal",
                revealDurationMs: revealMs,
                draft: this.serializeDraftFor(room, cmd.factionId, true),
            });
        }

        const { playerData, tokensByCommander, generalTokensByCommander } = this.buildDispatchPlan(room);
        const createPromise = this._apiServer.createBotBattleGame({
            region: [...this._apiServer.regions.keys()][0] || "local",
            roomCode: room.code,
            mapName: room.mapName,
            mapSize: room.mapSize,
            factionCount: room.factionCount,
            maxBotsPerFaction: room.maxBotsPerFaction,
            generalCount: room.battleMode === "war_general" ? room.commanders.size : 0,
            matchType: room.matchType,
            battleMode: room.battleMode,
            factions: room.factions,
            playerData,
        });

        const finalize = async () => {
            room.revealTimer = null;
            if (!this.rooms.has(room.code) || room.status !== "revealing") return;
            const res = await createPromise;
            if (!this.rooms.has(room.code) || room.status !== "revealing") return;
            if ("error" in res) {
                this._cancelDraft(room, res.error);
                return;
            }
            room.status = "in_match";
            room.draft = null;
            room.surrenderVotes = new Map();
            room.surrenderCooldownUntil = new Map();
            room.surrenderedFactions = new Set();
            for (const cmd of room.commanders.values()) {
                cmd.inMatch = true;
            }
            for (const pid of room.partyIds || []) {
                const p = this.parties.get(pid);
                if (!p) continue;
                for (const m of p.members.values()) {
                    m.inMatch = true;
                }
                this._broadcastPartyState(p);
            }
            room.match = {
                gameId: res.gameId,
                urls: res.urls,
                startedAt: Date.now(),
                over: false,
                winningTeamId: 0,
                aliveCount: playerData.length,
                timeRunning: 0,
                missingPollCount: 0,
                endReason: "",
                fallenGeneralFactionId: 0,
                factionStats: [],
                livingPlayers: [],
                matchSummary: null,
            };
            room.updatedAt = Date.now();

            this._broadcastRoomState(room);
            for (const [cmdId, tokens] of tokensByCommander.entries()) {
                this._sendToCommander(cmdId, {
                    type: "match_start",
                    roomCode: room.code,
                    gameId: res.gameId,
                    urls: res.urls,
                    protocolVersion: GameConfig.protocolVersion,
                    battleMode: room.battleMode,
                    room: this.serializeRoom(room),
                    tokens,
                    generalToken: generalTokensByCommander.get(cmdId) || null,
                });
            }
        };

        if (revealMs === 0) {
            await finalize();
        } else {
            room.revealTimer = setTimeout(() => {
                void finalize();
            }, revealMs);
            room.revealTimer.unref?.();
        }
    }

    /* ============================================================
       SURRENDER VOTE (Team Majority + 120s Cooldown) & RETURN TO LOBBY
       ============================================================ */
    private _clearSurrenderVoteTimer(room: LobbyRoom, factionId: number) {
        const v = room.surrenderVotes?.get(factionId);
        if (v?.timer) {
            clearTimeout(v.timer);
            v.timer = null;
        }
        room.surrenderVotes?.delete(factionId);
    }

    private _broadcastSurrenderVote(room: LobbyRoom, vote: FactionSurrenderVote) {
        let yesCount = 0;
        let noCount = 0;
        const votesArr: Array<{ commanderId: string; vote: "yes" | "no" | "pending" }> = [];
        for (const id of vote.memberIds) {
            const st = vote.votes.get(id) || "pending";
            if (st === "yes") yesCount++;
            else if (st === "no") noCount++;
            votesArr.push({ commanderId: id, vote: st });
        }
        for (const cmd of room.commanders.values()) {
            if (cmd.factionId !== vote.factionId) continue;
            this._sendToCommander(cmd.id, {
                type: "surrender_vote_update",
                roomCode: room.code,
                factionId: vote.factionId,
                initiatorId: vote.initiatorId,
                initiatorName: vote.initiatorName,
                required: vote.required,
                total: vote.total,
                yesCount,
                noCount,
                myVote: vote.votes.get(cmd.id) || "pending",
                votes: votesArr,
                expiresAt: vote.expiresAt,
                durationMs: Math.max(1000, vote.expiresAt - vote.startedAt),
            });
        }
    }

    async requestSurrender(
        roomCode: string,
        commanderId: string,
    ): Promise<{ ok: true; immediate: boolean; required?: number; total?: number } | { error: string; remainingSec?: number }> {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        if (room.status !== "in_match" || !room.match || room.match.over) {
            return { error: "match_not_active" };
        }
        const cmd = room.commanders.get(commanderId);
        if (!cmd) return { error: "commander_not_found" };
        if (!room.surrenderedFactions) room.surrenderedFactions = new Set();
        if (!room.surrenderVotes) room.surrenderVotes = new Map();
        if (!room.surrenderCooldownUntil) room.surrenderCooldownUntil = new Map();

        if (room.surrenderedFactions.has(cmd.factionId)) {
            return { error: "already_surrendered" };
        }

        const active = [...room.commanders.values()].filter(
            (c) => c.factionId === cmd.factionId && c.inMatch !== false,
        );
        if (active.length <= 1) {
            await this._executeFactionSurrender(room, cmd.factionId, cmd.name);
            return { ok: true, immediate: true, required: 1, total: 1 };
        }

        const existingVote = room.surrenderVotes.get(cmd.factionId);
        if (existingVote) {
            this._broadcastSurrenderVote(room, existingVote);
            return { error: "surrender_vote_active" };
        }

        const now = Date.now();
        const cooldownUntil = room.surrenderCooldownUntil.get(cmd.factionId) || 0;
        if (now < cooldownUntil) {
            return {
                error: "surrender_cooldown",
                remainingSec: Math.ceil((cooldownUntil - now) / 1000),
            };
        }

        // Stamp 120s cooldown at the moment a vote starts
        room.surrenderCooldownUntil.set(cmd.factionId, now + this.surrenderCooldownMs);

        const required = surrenderVotesRequired(active.length);
        const memberIds = active.map((c) => c.id);
        const votes = new Map<string, "yes" | "no" | "pending">();
        for (const id of memberIds) {
            votes.set(id, id === commanderId ? "yes" : "pending");
        }
        const vote: FactionSurrenderVote = {
            factionId: cmd.factionId,
            initiatorId: commanderId,
            initiatorName: cmd.name,
            memberIds,
            votes,
            required,
            total: active.length,
            startedAt: now,
            expiresAt: now + this.surrenderVoteDurationMs,
            timer: null,
        };
        vote.timer = setTimeout(() => {
            void this._resolveSurrenderVote(room.code, cmd.factionId, true);
        }, this.surrenderVoteDurationMs);
        vote.timer.unref?.();

        room.surrenderVotes.set(cmd.factionId, vote);
        this._broadcastSurrenderVote(room, vote);
        return { ok: true, immediate: false, required, total: active.length };
    }

    async castSurrenderVote(
        roomCode: string,
        commanderId: string,
        agree: boolean,
    ): Promise<{ ok: true; yesCount: number; noCount: number; required: number; total: number } | { error: string }> {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        const cmd = room.commanders.get(commanderId);
        if (!cmd) return { error: "commander_not_found" };
        const vote = room.surrenderVotes?.get(cmd.factionId);
        if (!vote || !vote.votes.has(commanderId)) {
            return { error: "no_active_surrender_vote" };
        }
        vote.votes.set(commanderId, agree ? "yes" : "no");

        let yesCount = 0;
        let noCount = 0;
        for (const st of vote.votes.values()) {
            if (st === "yes") yesCount++;
            else if (st === "no") noCount++;
        }
        this._broadcastSurrenderVote(room, vote);

        if (yesCount >= vote.required) {
            await this._resolveSurrenderVote(room.code, cmd.factionId, false, "passed");
        } else if (noCount > vote.total - vote.required) {
            await this._resolveSurrenderVote(room.code, cmd.factionId, false, "rejected");
        }
        return { ok: true, yesCount, noCount, required: vote.required, total: vote.total };
    }

    private async _resolveSurrenderVote(
        roomCode: string,
        factionId: number,
        isTimeout: boolean,
        forcedOutcome?: "passed" | "rejected",
    ) {
        const room = this.rooms.get(roomCode);
        const vote = room?.surrenderVotes?.get(factionId);
        if (!room || !vote) return;
        this._clearSurrenderVoteTimer(room, factionId);

        let yesCount = 0;
        for (const st of vote.votes.values()) {
            if (st === "yes") yesCount++;
        }
        const passed = forcedOutcome === "passed" || (isTimeout && yesCount >= vote.required);
        const reason = passed ? "passed" : (isTimeout ? "timeout" : "rejected");

        for (const cmd of room.commanders.values()) {
            if (cmd.factionId !== factionId) continue;
            this._sendToCommander(cmd.id, {
                type: "surrender_vote_result",
                roomCode: room.code,
                factionId,
                passed,
                reason,
                yesCount,
                required: vote.required,
                total: vote.total,
            });
        }
        if (passed) {
            await this._executeFactionSurrender(room, factionId, vote.initiatorName);
        }
    }

    private async _executeFactionSurrender(room: LobbyRoom, factionId: number, _initiatorName?: string) {
        if (!room.surrenderedFactions) room.surrenderedFactions = new Set();
        if (room.surrenderedFactions.has(factionId)) return;
        room.surrenderedFactions.add(factionId);
        this._clearSurrenderVoteTimer(room, factionId);

        if (room.match?.gameId) {
            await this._apiServer.commanderAction({
                gameId: room.match.gameId,
                action: "surrender_faction",
                commanderId: "system",
                factionId,
            });
        }

        const factionMeta = room.factions.find((f) => f.id === factionId);
        this._broadcastToRoom(room, {
            type: "chat",
            from: "Hệ thống",
            commanderId: "system",
            factionId,
            text: `${factionMeta?.name || `Phe ${factionId}`} đã đầu hàng! Toàn bộ bot của phe đã rút khỏi trận.`,
            ts: Date.now(),
        });

        const isMatchmade = room.matchType === "ranked" || room.matchType === "casual";
        const returnTo = isMatchmade ? "ranked" : "room";
        const touchedParties = new Set<RankedParty>();

        for (const cmd of room.commanders.values()) {
            if (cmd.factionId !== factionId) continue;
            cmd.inMatch = false;

            if (isMatchmade) {
                for (const meta of this._clients.values()) {
                    if (meta.commanderId === cmd.id && meta.roomCode === room.code) {
                        meta.roomCode = null;
                    }
                }
                const pId = this.onlineCommanders.get(cmd.id)?.partyId;
                const party = pId ? this.parties.get(pId) : undefined;
                if (party) {
                    const pm = party.members.get(cmd.id);
                    if (pm) pm.inMatch = false;
                    touchedParties.add(party);
                    this._setCommanderStatus(cmd.id, "in_party", { roomCode: null });
                } else {
                    this._setCommanderStatus(cmd.id, "online", { roomCode: null });
                }
            }

            this._sendToCommander(cmd.id, {
                type: "faction_surrendered",
                roomCode: room.code,
                factionId,
                returnTo,
                room: isMatchmade ? null : this.serializeRoom(room),
            });
        }

        for (const p of touchedParties) {
            if (![...p.members.values()].some((m) => m.inMatch)) {
                p.status = "forming";
                p.roomCode = null;
                p.updatedAt = Date.now();
            }
            this._broadcastPartyState(p);
        }

        room.updatedAt = Date.now();
        this._broadcastRoomState(room);
        this._broadcastPresence();
    }

    returnToWaitingRoom(roomCode: string, commanderId: string): { ok: true; returnTo: "ranked" | "room" } | { error: string } {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) {
            const pId = this.onlineCommanders.get(commanderId)?.partyId;
            const party = pId ? this.parties.get(pId) : undefined;
            if (party) {
                const pm = party.members.get(commanderId);
                if (pm) pm.inMatch = false;
                if (![...party.members.values()].some((m) => m.inMatch)) {
                    party.status = "forming";
                    party.roomCode = null;
                }
                this._setCommanderStatus(commanderId, "in_party", { roomCode: null });
                this._broadcastPartyState(party);
                this._broadcastPresence();
            }
            return { ok: true, returnTo: "ranked" };
        }

        const cmd = room.commanders.get(commanderId);
        if (cmd) cmd.inMatch = false;
        const isMatchmade = room.matchType === "ranked" || room.matchType === "casual";

        if (isMatchmade) {
            for (const meta of this._clients.values()) {
                if (meta.commanderId === commanderId && meta.roomCode === room.code) {
                    meta.roomCode = null;
                }
            }
            const pId = this.onlineCommanders.get(commanderId)?.partyId;
            const party = pId ? this.parties.get(pId) : undefined;
            if (party) {
                const pm = party.members.get(commanderId);
                if (pm) pm.inMatch = false;
                if (![...party.members.values()].some((m) => m.inMatch)) {
                    party.status = "forming";
                    party.roomCode = null;
                    party.updatedAt = Date.now();
                }
                this._setCommanderStatus(commanderId, "in_party", { roomCode: null });
                this._broadcastPartyState(party);
            } else {
                this._setCommanderStatus(commanderId, "online", { roomCode: null });
            }
            this._broadcastPresence();
            return { ok: true, returnTo: "ranked" };
        }

        // Custom: keep commander in room and keep room socket attached
        const allOut = [...room.commanders.values()].every((c) => !c.inMatch);
        if (room.status === "finished" || allOut) {
            if (room.match && !room.match.over && room.match.gameId) {
                void this._apiServer.commanderAction({
                    gameId: room.match.gameId,
                    action: "force_stop",
                    commanderId: "system",
                });
            }
            this._clearRoomTimers(room);
            room.status = "lobby";
            room.match = null;
            for (const c of room.commanders.values()) {
                c.inMatch = false;
                if (!c.isHost) c.ready = false;
            }
        }
        room.updatedAt = Date.now();
        this._broadcastRoomState(room);
        return { ok: true, returnTo: "room" };
    }

    private _hasConnectedClient(commanderId: string): boolean {
        for (const c of this._clients.values()) {
            if (c.commanderId === commanderId) return true;
        }
        return false;
    }

    reattachCommanderToMatch(ws: any, meta: WsConnectionMeta, commanderId: string, preferredRoomCode?: string): LobbyRoom | null {
        const cleanCode = preferredRoomCode ? String(preferredRoomCode).toUpperCase() : "";
        let target: LobbyRoom | undefined;
        if (cleanCode) {
            const candidate = this.rooms.get(cleanCode);
            if (candidate && candidate.commanders.has(commanderId) && (candidate.status === "in_match" || candidate.status === "finished")) {
                target = candidate;
            }
        }
        if (!target) {
            for (const r of this.rooms.values()) {
                if (r.commanders.has(commanderId) && (r.status === "in_match" || r.status === "finished")) {
                    target = r;
                    break;
                }
            }
        }
        if (!target) return null;
        meta.roomCode = target.code;
        meta.partyId = this.onlineCommanders.get(commanderId)?.partyId ?? meta.partyId;
        if (target.match?.gameId) {
            meta.sentLayoutGames.delete(target.match.gameId);
        }
        this._sendJson(ws, {
            type: "room_state",
            room: this.serializeRoom(target),
        });
        return target;
    }

    private _onMatchOverCleanup(room: LobbyRoom) {
        this._clearRoomTimers(room);
        for (const cmd of room.commanders.values()) {
            cmd.inMatch = false;
        }
        const offlineIds = [...room.commanders.keys()].filter((cid) => !this._hasConnectedClient(cid));
        if (room.matchType === "ranked" || room.matchType === "casual") {
            for (const pid of room.partyIds || []) {
                const p = this.parties.get(pid);
                if (!p) continue;
                for (const m of p.members.values()) {
                    m.inMatch = false;
                    this._setCommanderStatus(m.id, "in_party", { roomCode: null });
                }
                p.status = "forming";
                p.roomCode = null;
                p.updatedAt = Date.now();
                this._broadcastPartyState(p);
            }
        }
        for (const cid of offlineIds) {
            this.leaveParty(cid);
            if (room.matchType === "custom") {
                room.commanders.delete(cid);
            }
            this.onlineCommanders.delete(cid);
        }
        if (room.matchType === "custom" && offlineIds.length > 0) {
            if (room.commanders.size === 0) {
                this.rooms.delete(room.code);
            } else if (!room.commanders.has(room.hostId)) {
                const nextHost = [...room.commanders.values()][0];
                nextHost.isHost = true;
                nextHost.ready = true;
                room.hostId = nextHost.id;
            }
        }
        this._broadcastPresence();
    }

    serializeParty(party: RankedParty) {
        const quota = Math.floor(RANKED_TEAM_BOTS / Math.max(1, party.members.size));
        const members = [...party.members.values()].map((m) => ({ ...m, inMatch: Boolean(m.inMatch) }));
        return {
            id: party.id,
            leaderId: party.leaderId,
            queueMode: party.queueMode,
            status: party.status,
            queueStartedAt: party.queueStartedAt,
            roomCode: party.roomCode,
            teamBotsTotal: RANKED_TEAM_BOTS,
            maxMembers: MAX_PARTY_MEMBERS,
            botsPerPlayer: quota,
            anyMemberInMatch: members.some((m) => m.inMatch),
            members,
        };
    }

    private _broadcastPartyState(party: RankedParty) {
        const snap = this.serializeParty(party);
        for (const m of party.members.values()) {
            this._sendToCommander(m.id, { type: "party_state", party: snap });
        }
    }

    /* ============================================================
       CUSTOM ROOMS (2..5 Factions, Global 120-Bot Cap)
       ============================================================ */
    getFactionBotUsage(room: LobbyRoom, factionId: number, excludeCommanderId?: string): number {
        let total = 0;
        for (const cmd of room.commanders.values()) {
            if (cmd.factionId !== factionId) continue;
            if (excludeCommanderId && cmd.id === excludeCommanderId) continue;
            for (const b of cmd.bots) total += b.count;
        }
        return total;
    }

    createRoom(params: {
        hostName?: string;
        commanderId?: string;
        avatar?: string;
        frame?: string;
        title?: string;
        mapName?: string;
        mapSize?: BotBattleMapSize;
        battleMode?: BotBattleMode;
        factionCount?: number;
        maxBotsPerFaction?: number;
    }): { room: LobbyRoom; commander: LobbyCommander } {
        const code = this._genRoomCode();
        const commanderId = sanitizeText(params.commanderId, 64, randomUUID());
        // Always leave any matchmaking party before creating a custom room
        this.leaveParty(commanderId);
        // Each player can only host 1 active custom room at a time
        for (const existing of [...this.rooms.values()]) {
            if (existing.matchType === "custom" && existing.hostId === commanderId && existing.status !== "in_match") {
                this.leaveRoom(existing.code, commanderId);
            }
        }
        const hostName = sanitizeText(params.hostName, 24, "Chủ Phòng");
        const factionCount = clampInt(params.factionCount, 2, 5, 2);
        const capPerFaction = maxAllowedBotsPerFaction(factionCount);
        const maxBotsPerFaction = clampInt(params.maxBotsPerFaction, 1, capPerFaction, Math.min(10, capPerFaction));
        const rawMap = sanitizeText(params.mapName, 32, "main");
        const mapName = rawMap in MapDefs ? rawMap : "main";
        const title = sanitizeText(params.title, 40, `Phòng của ${hostName}`);
        const now = Date.now();

        const commander: LobbyCommander = {
            id: commanderId,
            name: hostName,
            avatar: sanitizeAvatar(params.avatar),
            frame: sanitizeText(params.frame, 16, "gold"),
            factionId: 1,
            ready: true,
            isHost: true,
            bots: [],
            joinedAt: now,
        };

        const battleMode: BotBattleMode = sanitizeBattleMode(params.battleMode, "normal");
        const mapSize: BotBattleMapSize = params.mapSize === "default" ? "default" : "large";
        const room: LobbyRoom = {
            code,
            title,
            mapName,
            mapSize,
            matchType: "custom",
            battleMode,
            factionCount,
            maxBotsPerFaction,
            hostId: commanderId,
            status: "lobby",
            factions: this._makeFactions(factionCount),
            commanders: new Map([[commanderId, commander]]),
            match: null,
            draft: null,
            draftTimer: null,
            revealTimer: null,
            createdAt: now,
            updatedAt: now,
        };

        this.rooms.set(code, room);
        this._setCommanderStatus(commanderId, "in_room", { roomCode: code });
        return { room, commander };
    }

    joinRoom(params: {
        roomCode: string;
        commanderName?: string;
        commanderId?: string;
        avatar?: string;
        frame?: string;
        factionId?: number;
    }): { room: LobbyRoom; commander: LobbyCommander } | { error: string } {
        const code = sanitizeText(params.roomCode, 16).toUpperCase();
        const room = this.rooms.get(code);
        if (!room) return { error: "room_not_found" };

        const commanderId = sanitizeText(params.commanderId, 64, randomUUID());
        const existing = room.commanders.get(commanderId);
        if (existing) {
            if (params.commanderName) {
                existing.name = sanitizeText(params.commanderName, 24, existing.name);
            }
            room.updatedAt = Date.now();
            this._broadcastRoomState(room);
            return { room, commander: existing };
        }

        if (room.status === "starting" || room.status === "in_match") {
            return { error: "match_in_progress" };
        }
        // Leave any matchmaking party cleanly before joining a custom room
        this.leaveParty(commanderId);

        let factionId = clampInt(params.factionId, 1, room.factionCount, 0);
        if (!factionId) {
            let bestF = 1;
            let bestCount = Infinity;
            for (let f = 1; f <= room.factionCount; f++) {
                let cnt = 0;
                for (const c of room.commanders.values()) {
                    if (c.factionId === f) cnt++;
                }
                if (cnt < bestCount) {
                    bestCount = cnt;
                    bestF = f;
                }
            }
            factionId = bestF;
        }

        const commander: LobbyCommander = {
            id: commanderId,
            name: sanitizeText(params.commanderName, 24, `Chỉ huy ${room.commanders.size + 1}`),
            avatar: sanitizeAvatar(params.avatar),
            frame: sanitizeText(params.frame, 16, "gold"),
            factionId,
            ready: false,
            isHost: false,
            bots: [],
            joinedAt: Date.now(),
        };

        room.commanders.set(commanderId, commander);
        room.updatedAt = Date.now();
        this._setCommanderStatus(commanderId, "in_room", { roomCode: code });
        this._broadcastRoomState(room);
        return { room, commander };
    }

    updateConfig(
        roomCode: string,
        actorId: string,
        patch: {
            title?: string;
            mapName?: string;
            mapSize?: BotBattleMapSize;
            battleMode?: BotBattleMode;
            factionCount?: number;
            maxBotsPerFaction?: number;
            factionNames?: Record<number, string>;
        },
    ): { ok: true } | { error: string } {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        if (room.hostId !== actorId) return { error: "host_only" };
        if (room.status !== "lobby" && room.status !== "finished") return { error: "match_in_progress" };

        if (patch.title !== undefined) {
            room.title = sanitizeText(patch.title, 40, room.title);
        }
        if (patch.mapName !== undefined && patch.mapName in MapDefs) {
            room.mapName = patch.mapName;
        }
        if (patch.mapSize === "default" || patch.mapSize === "large") {
            room.mapSize = patch.mapSize;
        }
        if (patch.battleMode === "war_general" || patch.battleMode === "commander" || patch.battleMode === "normal") {
            room.battleMode = patch.battleMode;
        }
        if (patch.factionCount !== undefined) {
            const newCount = clampInt(patch.factionCount, 2, 5, room.factionCount);
            if (newCount !== room.factionCount) {
                room.factionCount = newCount;
                const oldMap = new Map(room.factions.map((f) => [f.id, f]));
                room.factions = this._makeFactions(newCount, [...oldMap.values()]);
                for (const cmd of room.commanders.values()) {
                    if (cmd.factionId > newCount) cmd.factionId = 1;
                }
            }
        }
        const capPerFaction = maxAllowedBotsPerFaction(room.factionCount);
        const requestedMax = patch.maxBotsPerFaction !== undefined ? patch.maxBotsPerFaction : room.maxBotsPerFaction;
        const newMax = clampInt(requestedMax, 1, capPerFaction, Math.min(room.maxBotsPerFaction, capPerFaction));
        if (newMax !== room.maxBotsPerFaction || patch.factionCount !== undefined) {
            room.maxBotsPerFaction = newMax;
            for (let f = 1; f <= room.factionCount; f++) {
                let remaining = newMax;
                for (const cmd of room.commanders.values()) {
                    if (cmd.factionId !== f) continue;
                    const kept: LobbyBotSlot[] = [];
                    for (const slot of cmd.bots) {
                        if (remaining <= 0) break;
                        const c = Math.min(slot.count, remaining);
                        if (c > 0) {
                            kept.push({ ...slot, count: c });
                            remaining -= c;
                        }
                    }
                    cmd.bots = kept;
                }
            }
        }
        if (patch.factionNames && typeof patch.factionNames === "object") {
            for (const f of room.factions) {
                const nextName = patch.factionNames[f.id];
                if (typeof nextName === "string" && nextName.trim()) {
                    f.name = sanitizeText(nextName, 24, f.name);
                }
            }
        }

        room.updatedAt = Date.now();
        this._broadcastRoomState(room);
        return { ok: true };
    }

    switchFaction(roomCode: string, commanderId: string, factionId: number): { ok: true } | { error: string } {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        if (room.status !== "lobby" && room.status !== "finished") return { error: "match_in_progress" };
        const cmd = room.commanders.get(commanderId);
        if (!cmd) return { error: "commander_not_found" };

        const targetFaction = clampInt(factionId, 1, room.factionCount, 0);
        if (!targetFaction) return { error: "invalid_faction" };
        if (cmd.factionId === targetFaction) return { ok: true };

        const otherUsed = this.getFactionBotUsage(room, targetFaction);
        const myBots = cmd.bots.reduce((sum, b) => sum + b.count, 0);
        if (otherUsed + myBots > room.maxBotsPerFaction) {
            let remaining = Math.max(0, room.maxBotsPerFaction - otherUsed);
            const trimmed: LobbyBotSlot[] = [];
            for (const slot of cmd.bots) {
                if (remaining <= 0) break;
                const c = Math.min(slot.count, remaining);
                if (c > 0) {
                    trimmed.push({ ...slot, count: c });
                    remaining -= c;
                }
            }
            cmd.bots = trimmed;
        }
        cmd.factionId = targetFaction;
        if (!cmd.isHost) cmd.ready = false;
        room.updatedAt = Date.now();
        this._broadcastRoomState(room);
        return { ok: true };
    }

    setCommanderBots(
        roomCode: string,
        commanderId: string,
        rawBots: unknown,
    ): { ok: true; bots: LobbyBotSlot[] } | { error: string; maxAllowed?: number } {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        if (room.status !== "lobby" && room.status !== "finished") return { error: "match_in_progress" };
        const cmd = room.commanders.get(commanderId);
        if (!cmd) return { error: "commander_not_found" };

        const clean = sanitizeBots(rawBots);
        const requested = clean.reduce((sum, b) => sum + b.count, 0);
        const usedByOthers = this.getFactionBotUsage(room, cmd.factionId, commanderId);
        const maxAllowed = Math.max(0, room.maxBotsPerFaction - usedByOthers);
        if (requested > maxAllowed) {
            return { error: "faction_bot_cap_exceeded", maxAllowed };
        }
        cmd.bots = clean;
        room.updatedAt = Date.now();
        this._broadcastRoomState(room);
        return { ok: true, bots: clean };
    }

    setReady(roomCode: string, commanderId: string, ready: boolean): { ok: true } | { error: string } {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        const cmd = room.commanders.get(commanderId);
        if (!cmd) return { error: "commander_not_found" };
        cmd.ready = Boolean(ready);
        room.updatedAt = Date.now();
        this._broadcastRoomState(room);
        return { ok: true };
    }

    kickCommander(roomCode: string, actorId: string, targetId: string): { ok: true } | { error: string } {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        if (room.hostId !== actorId) return { error: "host_only" };
        if (targetId === actorId) return { error: "cannot_kick_host" };
        if (!room.commanders.has(targetId)) return { error: "commander_not_found" };
        room.commanders.delete(targetId);
        room.updatedAt = Date.now();
        this._setCommanderStatus(targetId, "online", { roomCode: null });
        this._sendToCommander(targetId, { type: "kicked", roomCode: room.code });
        this._broadcastRoomState(room);
        return { ok: true };
    }

    leaveRoom(roomCode: string, commanderId: string) {
        const cleanCode = String(roomCode || "").toUpperCase();
        const room = this.rooms.get(cleanCode);
        for (const meta of this._clients.values()) {
            if (meta.commanderId === commanderId && meta.roomCode === cleanCode) {
                meta.roomCode = null;
            }
        }
        if (!room) {
            this._setCommanderStatus(commanderId, "online", { roomCode: null });
            return;
        }
        const wasDraftOrReveal = room.status === "drafting" || room.status === "revealing";
        room.commanders.delete(commanderId);
        if ((room.matchType === "ranked" || room.matchType === "casual") && (room.status === "in_match" || wasDraftOrReveal)) {
            this.leaveParty(commanderId);
        }
        this._setCommanderStatus(commanderId, this.onlineCommanders.get(commanderId)?.partyId ? "in_party" : "online", { roomCode: null });
        this._sendToCommander(commanderId, { type: "room_left", roomCode: room.code });
        if (room.commanders.size === 0) {
            if (room.match && !room.match.over && room.match.gameId) {
                void this._apiServer.commanderAction({
                    gameId: room.match.gameId,
                    action: "force_stop",
                    commanderId: "system",
                });
            }
            this._clearRoomTimers(room);
            this.rooms.delete(room.code);
            return;
        }
        if (wasDraftOrReveal) {
            this._cancelDraft(room, "player_left", commanderId);
            return;
        }
        if (room.hostId === commanderId) {
            const nextHost = [...room.commanders.values()][0];
            nextHost.isHost = true;
            nextHost.ready = true;
            room.hostId = nextHost.id;
        }
        room.updatedAt = Date.now();
        this._broadcastRoomState(room);
    }

    returnToLobby(roomCode: string, actorId: string): { ok: true } | { error: string } {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        if (room.matchType === "ranked" || room.matchType === "casual") {
            // Only detach the caller & reset their party if the match is finished; never nuke the opposing party's room!
            room.commanders.delete(actorId);
            for (const meta of this._clients.values()) {
                if (meta.commanderId === actorId && meta.roomCode === room.code) {
                    meta.roomCode = null;
                }
            }
            const partyId = this.onlineCommanders.get(actorId)?.partyId;
            const party = partyId ? this.parties.get(partyId) : undefined;
            if (party) {
                party.status = "forming";
                party.roomCode = null;
                this._setCommanderStatus(actorId, "in_party", { roomCode: null });
                this._broadcastPartyState(party);
            } else {
                this._setCommanderStatus(actorId, "online", { roomCode: null });
            }
            if (room.commanders.size === 0) {
                this.rooms.delete(room.code);
            }
            this._broadcastPresence();
            return { ok: true };
        }
        if (room.hostId !== actorId) return { error: "host_only" };
        room.status = "lobby";
        room.match = null;
        for (const cmd of room.commanders.values()) {
            if (!cmd.isHost) cmd.ready = false;
        }
        room.updatedAt = Date.now();
        this._broadcastRoomState(room);
        return { ok: true };
    }

    buildDispatchPlan(room: LobbyRoom): {
        playerData: Array<{
            joinToken: string;
            userId: null;
            ip: string;
            factionId: number;
            commanderId: string;
            commanderName: string;
            botUnitId: string;
            botLabel: string;
            botRole: "rl" | "norl" | "human";
            isWarGeneral?: boolean;
        }>;
        tokensByCommander: Map<string, MatchDispatchToken[]>;
        generalTokensByCommander: Map<string, string>;
    } {
        const playerData: Array<{
            joinToken: string;
            userId: null;
            ip: string;
            factionId: number;
            commanderId: string;
            commanderName: string;
            botUnitId: string;
            botLabel: string;
            botRole: "rl" | "norl" | "human";
            isWarGeneral?: boolean;
        }> = [];
        const tokensByCommander = new Map<string, MatchDispatchToken[]>();
        const generalTokensByCommander = new Map<string, string>();
        let unitSeq = 0;

        for (const cmd of room.commanders.values()) {
            if (room.battleMode === "war_general") {
                const genToken = randomUUID();
                playerData.push({
                    joinToken: genToken,
                    userId: null,
                    ip: "127.0.0.1",
                    factionId: cmd.factionId,
                    commanderId: cmd.id,
                    commanderName: cmd.name,
                    botUnitId: "",
                    botLabel: cmd.name,
                    botRole: "human",
                    isWarGeneral: true,
                });
                generalTokensByCommander.set(cmd.id, genToken);
            }
            const list: MatchDispatchToken[] = [];
            for (const slot of cmd.bots) {
                for (let i = 0; i < slot.count; i++) {
                    const joinToken = randomUUID();
                    const botUnitId = `u_${cmd.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8)}_${++unitSeq}`;
                    const botLabel = slot.count > 1 ? `${slot.label}_${i + 1}` : slot.label;
                    playerData.push({
                        joinToken,
                        userId: null,
                        ip: "127.0.0.1",
                        factionId: cmd.factionId,
                        commanderId: cmd.id,
                        commanderName: cmd.name,
                        botUnitId,
                        botLabel,
                        botRole: slot.botRole,
                    });
                    list.push({
                        joinToken,
                        botUnitId,
                        botSlotId: slot.id,
                        label: botLabel,
                        factionId: cmd.factionId,
                        botRole: slot.botRole,
                    });
                }
            }
            tokensByCommander.set(cmd.id, list);
        }
        return { playerData, tokensByCommander, generalTokensByCommander };
    }

    async startMatch(roomCode: string, actorId: string): Promise<{ ok: true; status: "drafting"; roomCode: string } | { error: string }> {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room) return { error: "room_not_found" };
        if (room.hostId !== actorId) return { error: "host_only" };
        if (room.status === "drafting" || room.status === "revealing" || room.status === "starting" || room.status === "in_match") {
            return { error: "match_in_progress" };
        }

        const activeFactions = new Set<number>();
        for (const cmd of room.commanders.values()) {
            activeFactions.add(cmd.factionId);
        }
        if (activeFactions.size < 2) {
            return { error: "need_at_least_two_factions" };
        }
        for (const cmd of room.commanders.values()) {
            if (!cmd.isHost && !cmd.ready) {
                return { error: "commanders_not_ready" };
            }
        }

        const now = Date.now();
        for (const cmd of room.commanders.values()) {
            cmd.draftLocked = false;
            cmd.draftQuota = room.maxBotsPerFaction;
        }
        room.status = "drafting";
        room.match = null;
        room.draft = {
            startedAt: now,
            endsAt: now + this.draftDurationMs,
            durationSec: Math.max(1, Math.round(this.draftDurationMs / 1000)),
        };
        room.updatedAt = now;

        this._startDraftTimer(room);
        this._broadcastRoomState(room);
        this._broadcastDraftState(room);
        return { ok: true, status: "drafting", roomCode: room.code };
    }

    async spectateRoom(roomCode: string, opts?: { commanderId?: string; playerId?: number }) {
        const room = this.rooms.get(roomCode.toUpperCase());
        if (!room || !room.match) return { error: "match_not_active" };
        let allowedTeamId: number | undefined;
        if (isTacticalMode(room.battleMode)) {
            const cid = sanitizeText(opts?.commanderId, 64);
            if (!cid) return { error: "commander_required" };
            const cmd = room.commanders.get(cid);
            if (!cmd) return { error: "commander_not_in_room" };
            allowedTeamId = cmd.factionId;
        }
        const region = [...this._apiServer.regions.keys()][0] || "local";
        return await this._apiServer.spectatePlayer(region, room.match.gameId, Number(opts?.playerId || 0), allowedTeamId);
    }

    async pollLiveMatches() {
        if (this._pollBusy) return;
        const activeRooms = [...this.rooms.values()].filter((r) => r.match && r.status === "in_match");
        if (activeRooms.length === 0) return;

        this._pollBusy = true;
        try {
            const live = await this._apiServer.getLiveGames();
            if ((live as any).ok === false) {
                return;
            }
            const byId = new Map<string, any>();
            for (const g of live.games || []) {
                if (g.gameId) byId.set(g.gameId, g);
            }

            for (const room of activeRooms) {
                const match = room.match!;
                const liveGame = byId.get(match.gameId);
                if (!liveGame) {
                    if (Date.now() - match.startedAt > 15000 && !match.over) {
                        match.missingPollCount = (match.missingPollCount || 0) + 1;
                        if (match.missingPollCount >= this.missingPollsBeforeEnd) {
                            match.over = true;
                            room.status = "finished";
                            room.updatedAt = Date.now();
                            this._onMatchOverCleanup(room);
                            this._broadcastToRoom(room, {
                                type: "match_over",
                                roomCode: room.code,
                                winningTeamId: match.winningTeamId,
                                endReason: match.endReason || "",
                                fallenGeneralFactionId: match.fallenGeneralFactionId || 0,
                                durationSec: Math.round(match.timeRunning || 0),
                                factionStats: match.factionStats,
                                livingPlayers: match.livingPlayers,
                                matchSummary: match.matchSummary ?? null,
                            });
                            this._broadcastRoomState(room);
                        }
                    }
                    continue;
                }

                match.missingPollCount = 0;

                match.aliveCount = Number(liveGame.aliveCount ?? match.aliveCount);
                match.timeRunning = Number(liveGame.timeRunning ?? match.timeRunning);
                match.winningTeamId = Number(liveGame.winningTeamId ?? match.winningTeamId);
                match.endReason = String(liveGame.endReason || match.endReason || "");
                match.fallenGeneralFactionId = Number(liveGame.fallenGeneralFactionId || match.fallenGeneralFactionId || 0);
                match.livingPlayers = Array.isArray(liveGame.livingPlayers) ? liveGame.livingPlayers : [];
                match.factionStats = Array.isArray(liveGame.factionStats) ? liveGame.factionStats : [];
                if (liveGame.matchSummary) {
                    match.matchSummary = liveGame.matchSummary;
                }

                if (liveGame.over && !match.over) {
                    match.over = true;
                    room.status = "finished";
                    room.updatedAt = Date.now();
                    this._onMatchOverCleanup(room);
                    this._broadcastToRoom(room, {
                        type: "match_over",
                        roomCode: room.code,
                        winningTeamId: match.winningTeamId,
                        endReason: match.endReason || "",
                        fallenGeneralFactionId: match.fallenGeneralFactionId || 0,
                        durationSec: Math.round(match.timeRunning || 0),
                        factionStats: match.factionStats,
                        livingPlayers: match.livingPlayers,
                        matchSummary: match.matchSummary ?? null,
                    });
                    this._broadcastRoomState(room);
                } else {
                    const isActiveCommander = isTacticalMode(room.battleMode) && !match.over;
                    for (const meta of this._clients.values()) {
                        if (meta.roomCode !== room.code || !meta.commanderId) continue;
                        const cmd = room.commanders.get(meta.commanderId);
                        if (!cmd) continue;
                        const includeLayout = !meta.sentLayoutGames.has(match.gameId) && Boolean(liveGame.mapLayout);
                        const view = isActiveCommander
                            ? buildFactionCommanderView(room.code, liveGame, cmd.factionId, includeLayout)
                            : buildObserverBattleView(room.code, liveGame, cmd.factionId, includeLayout);
                        if (includeLayout) {
                            meta.sentLayoutGames.add(match.gameId);
                        }
                        this._sendJson(meta.ws, view);
                    }
                }
            }
        } catch (err) {
            this._apiServer.logger.warn("BotBattle pollLiveMatches error:", err);
        } finally {
            this._pollBusy = false;
        }
    }

    serializeRoom(room: LobbyRoom): LobbyRoomSnapshot {
        let totalBots = 0;
        const factions = room.factions.map((f) => {
            const commanders = [...room.commanders.values()].filter((c) => c.factionId === f.id);
            const usedBots = commanders.reduce(
                (acc, c) => acc + c.bots.reduce((s, b) => s + b.count, 0),
                0,
            );
            totalBots += usedBots;
            return {
                ...f,
                usedBots,
                maxBots: room.maxBotsPerFaction,
                commanders,
            };
        });

        const safeMatch = room.match
            ? {
                ...room.match,
                livingPlayers: isTacticalMode(room.battleMode) && !room.match.over
                    ? []
                    : room.match.livingPlayers,
            }
            : null;

        return {
            code: room.code,
            title: room.title,
            mapName: room.mapName,
            mapSize: room.mapSize,
            matchType: room.matchType,
            battleMode: room.battleMode,
            factionCount: room.factionCount,
            maxBotsPerFaction: room.maxBotsPerFaction,
            hostId: room.hostId,
            status: room.status,
            factions,
            totalBots,
            playerCount: room.commanders.size,
            match: safeMatch,
            draft: room.draft,
            createdAt: room.createdAt,
            updatedAt: room.updatedAt,
        };
    }

    listRooms(): LobbyRoomSnapshot[] {
        return [...this.rooms.values()]
            .filter((r) => r.matchType === "custom")
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((r) => this.serializeRoom(r));
    }

    private _sendJson(ws: WSContext, payload: unknown) {
        try {
            ws.send(JSON.stringify(payload));
        } catch {
            // socket closed
        }
    }

    private _sendToCommander(commanderId: string, payload: unknown) {
        for (const meta of this._clients.values()) {
            if (meta.commanderId === commanderId) {
                this._sendJson(meta.ws, payload);
            }
        }
    }

    private _broadcastToRoom(room: LobbyRoom, payload: unknown) {
        for (const meta of this._clients.values()) {
            if (meta.roomCode === room.code) {
                this._sendJson(meta.ws, payload);
            }
        }
    }

    private _broadcastRoomState(room: LobbyRoom) {
        this._broadcastToRoom(room, {
            type: "room_state",
            room: this.serializeRoom(room),
        });
    }

    init(app: Hono, upgradeWebSocket: UpgradeWebSocket) {
        this.startPolling();

        app.get("/api/botbattle/health", (c) => {
            return c.json({
                ok: true,
                service: "survev-botbattle-server",
                protocolVersion: GameConfig.protocolVersion,
                maxRoomBots: MAX_ROOM_BOTS,
                rankedTeamBots: RANKED_TEAM_BOTS,
                rooms: this.rooms.size,
                online: this.onlineCommanders.size,
                queueSize: this.queues.ranked_war_general.length + this.queues.casual_war_general.length + this.queues.ranked_commander.length + this.queues.casual_commander.length + this.queues.casual_normal.length,
                queues: {
                    ranked_war_general: this.queues.ranked_war_general.length,
                    casual_war_general: this.queues.casual_war_general.length,
                    ranked_commander: this.queues.ranked_commander.length,
                    casual_commander: this.queues.casual_commander.length,
                    casual_normal: this.queues.casual_normal.length,
                },
                ts: Date.now(),
            });
        });

        app.get("/api/botbattle/online", (c) => {
            return c.json({ ok: true, online: this.listOnlineCommanders() });
        });

        app.get("/api/botbattle/rooms", (c) => {
            return c.json({ ok: true, rooms: this.listRooms() });
        });

        app.post("/api/botbattle/rooms/create", async (c) => {
            const body = await c.req.json().catch(() => ({}));
            const { room, commander } = this.createRoom({
                hostName: body.hostName,
                commanderId: body.commanderId,
                avatar: body.avatar,
                frame: body.frame,
                title: body.title,
                mapName: body.mapName,
                mapSize: body.mapSize === "default" ? "default" : "large",
                battleMode: sanitizeBattleMode(body.battleMode, "normal"),
                factionCount: body.factionCount,
                maxBotsPerFaction: body.maxBotsPerFaction,
            });
            return c.json({
                ok: true,
                roomCode: room.code,
                commanderId: commander.id,
                room: this.serializeRoom(room),
            });
        });

        app.post("/api/botbattle/rooms/join", async (c) => {
            const body = await c.req.json().catch(() => ({}));
            const res = this.joinRoom({
                roomCode: body.roomCode || "",
                commanderName: body.commanderName,
                commanderId: body.commanderId,
                avatar: body.avatar,
                frame: body.frame,
                factionId: body.factionId,
            });
            if ("error" in res) {
                return c.json({ ok: false, error: res.error }, res.error === "room_not_found" ? 404 : 400);
            }
            return c.json({
                ok: true,
                roomCode: res.room.code,
                commanderId: res.commander.id,
                room: this.serializeRoom(res.room),
            });
        });

        app.post("/api/botbattle/rooms/:code/spectate", async (c) => {
            const code = c.req.param("code");
            let body: { commanderId?: string; playerId?: number } = {};
            try {
                body = await c.req.json();
            } catch {
                // empty body allowed for non-commander rooms
            }
            const res = await this.spectateRoom(code, body);
            if ("error" in res && res.error) {
                return c.json({ ok: false, error: res.error }, 400);
            }
            return c.json({ ok: true, ...res });
        });

        app.get(
            "/api/botbattle/ws",
            upgradeWebSocket(() => {
                const clientKey = randomUUID();
                return {
                    onOpen: (_evt, ws) => {
                        this._clients.set(clientKey, {
                            commanderId: null,
                            roomCode: null,
                            partyId: null,
                            sentLayoutGames: new Set(),
                            ws,
                        });
                        this._sendJson(ws, {
                            type: "connected",
                            protocolVersion: GameConfig.protocolVersion,
                            maxRoomBots: MAX_ROOM_BOTS,
                            rankedTeamBots: RANKED_TEAM_BOTS,
                        });
                    },
                    onMessage: async (evt, ws) => {
                        const meta = this._clients.get(clientKey);
                        if (!meta) return;
                        let msg: any;
                        try {
                            msg = JSON.parse(typeof evt.data === "string" ? evt.data : String(evt.data));
                        } catch {
                            return;
                        }
                        if (!msg || typeof msg !== "object") return;

                        switch (msg.type) {
                            case "identify": {
                                const rec = this.registerCommander({
                                    id: msg.commanderId,
                                    name: msg.commanderName,
                                    avatar: msg.avatar,
                                    frame: msg.frame,
                                    friends: msg.friends,
                                });
                                meta.commanderId = rec.id;
                                this._sendJson(ws, {
                                    type: "identified",
                                    commander: rec,
                                    online: this.listOnlineCommanders(),
                                });
                                this.reattachCommanderToMatch(ws, meta, rec.id);
                                break;
                            }
                            case "reattach_room": {
                                const cid = sanitizeText(msg.commanderId, 64, meta.commanderId || "");
                                if (!cid) return;
                                if (!meta.commanderId) meta.commanderId = cid;
                                const code = sanitizeText(msg.roomCode, 16);
                                this.reattachCommanderToMatch(ws, meta, cid, code);
                                break;
                            }
                            case "friend_request": {
                                if (!meta.commanderId) return;
                                const from = this.onlineCommanders.get(meta.commanderId);
                                const targetId = sanitizeText(msg.targetId, 64);
                                if (!from || !targetId) return;
                                this._sendToCommander(targetId, {
                                    type: "friend_request",
                                    from: { id: from.id, name: from.name, avatar: from.avatar, frame: from.frame },
                                });
                                break;
                            }
                            case "friend_accept": {
                                if (!meta.commanderId) return;
                                const me = this.onlineCommanders.get(meta.commanderId);
                                const targetId = sanitizeText(msg.targetId, 64);
                                const target = this.onlineCommanders.get(targetId);
                                if (me && target) {
                                    if (!me.friends.includes(target.id)) me.friends.push(target.id);
                                    if (!target.friends.includes(me.id)) target.friends.push(me.id);
                                    this._sendToCommander(target.id, {
                                        type: "friend_added",
                                        friend: { id: me.id, name: me.name, avatar: me.avatar, frame: me.frame },
                                    });
                                    this._sendToCommander(me.id, {
                                        type: "friend_added",
                                        friend: { id: target.id, name: target.name, avatar: target.avatar, frame: target.frame },
                                    });
                                }
                                break;
                            }
                            case "party_create": {
                                const cid = sanitizeText(msg.commanderId, 64, meta.commanderId || "");
                                if (!cid) return;
                                meta.commanderId = cid;
                                const party = this.createOrGetParty({
                                    commanderId: cid,
                                    name: msg.commanderName,
                                    avatar: msg.avatar,
                                    frame: msg.frame,
                                    queueMode: msg.queueMode ? normalizeQueueMode(msg.queueMode) : undefined,
                                    forceNew: Boolean(msg.forceNew),
                                });
                                meta.partyId = party.id;
                                this._sendJson(ws, { type: "party_state", party: this.serializeParty(party) });
                                break;
                            }
                            case "party_set_mode": {
                                if (!meta.commanderId) return;
                                const res = this.setPartyMode(meta.commanderId, msg.queueMode);
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "party_invite": {
                                if (!meta.commanderId) return;
                                const me = this.onlineCommanders.get(meta.commanderId);
                                const partyId = me?.partyId;
                                const party = partyId ? this.parties.get(partyId) : undefined;
                                const targetId = sanitizeText(msg.targetId, 64);
                                if (!me || !party || !targetId) return;
                                this._sendToCommander(targetId, {
                                    type: "party_invite",
                                    partyId: party.id,
                                    queueMode: party.queueMode,
                                    from: { id: me.id, name: me.name, avatar: me.avatar, frame: me.frame },
                                });
                                break;
                            }
                            case "party_accept": {
                                const cid = sanitizeText(msg.commanderId, 64, meta.commanderId || "");
                                const partyId = sanitizeText(msg.partyId, 64);
                                if (!cid || !partyId) return;
                                meta.commanderId = cid;
                                const res = this.addMemberToParty(partyId, {
                                    commanderId: cid,
                                    name: msg.commanderName,
                                    avatar: msg.avatar,
                                    frame: msg.frame,
                                });
                                if ("error" in res) {
                                    this._sendJson(ws, { type: "error", error: res.error });
                                    return;
                                }
                                meta.partyId = res.party.id;
                                break;
                            }
                            case "party_leave": {
                                if (meta.commanderId) this.leaveParty(meta.commanderId);
                                meta.partyId = null;
                                break;
                            }
                            case "party_set_bots": {
                                if (!meta.commanderId) return;
                                const res = this.setPartyMemberBots(meta.commanderId, msg.bots);
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "party_set_ready": {
                                if (!meta.commanderId) return;
                                const res = this.setPartyMemberReady(meta.commanderId, Boolean(msg.ready));
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "queue_start": {
                                if (!meta.commanderId) return;
                                const res = await this.startRankedQueue(meta.commanderId, msg.queueMode);
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "queue_cancel": {
                                if (!meta.commanderId) return;
                                this.cancelRankedQueue(meta.commanderId);
                                break;
                            }
                            case "match_check_respond": {
                                if (!meta.commanderId) return;
                                const res = this.respondMatchCheck(meta.commanderId, msg.checkId, Boolean(msg.accept));
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "draft_set_bots": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = this.draftSetBots(meta.roomCode, meta.commanderId, msg.bots);
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error, maxAllowed: res.maxAllowed });
                                break;
                            }
                            case "draft_lock": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = await this.draftLock(meta.roomCode, meta.commanderId, msg.bots);
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error, maxAllowed: res.maxAllowed, required: res.required, current: res.current });
                                break;
                            }
                            case "draft_chat": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const room = this.rooms.get(meta.roomCode);
                                const cmd = room?.commanders.get(meta.commanderId);
                                if (!room || !cmd) return;
                                const text = sanitizeText(msg.text, 240);
                                if (!text) return;
                                const chatPayload = {
                                    type: "draft_chat",
                                    from: cmd.name,
                                    commanderId: cmd.id,
                                    factionId: cmd.factionId,
                                    text,
                                    ts: Date.now(),
                                };
                                for (const other of this._clients.values()) {
                                    if (other.roomCode !== room.code || !other.commanderId) continue;
                                    const otherCmd = room.commanders.get(other.commanderId);
                                    if (otherCmd && otherCmd.factionId === cmd.factionId) {
                                        this._sendJson(other.ws, chatPayload);
                                    }
                                }
                                break;
                            }
                            case "join_room": {
                                const code = sanitizeText(msg.roomCode, 16).toUpperCase();
                                const room = this.rooms.get(code);
                                if (!room) {
                                    this._sendJson(ws, { type: "error", error: "room_not_found" });
                                    return;
                                }
                                const commanderId = sanitizeText(msg.commanderId, 64);
                                if (!room.commanders.has(commanderId)) {
                                    const joined = this.joinRoom({
                                        roomCode: code,
                                        commanderId: commanderId || undefined,
                                        commanderName: msg.commanderName,
                                        avatar: msg.avatar,
                                        frame: msg.frame,
                                    });
                                    if ("error" in joined) {
                                        this._sendJson(ws, { type: "error", error: joined.error });
                                        return;
                                    }
                                    meta.commanderId = joined.commander.id;
                                } else {
                                    meta.commanderId = commanderId;
                                }
                                meta.roomCode = code;
                                this._sendJson(ws, {
                                    type: "room_state",
                                    room: this.serializeRoom(room),
                                });
                                if (room.status === "drafting") {
                                    const viewer = room.commanders.get(meta.commanderId);
                                    if (viewer) {
                                        this._sendJson(ws, {
                                            type: "draft_state",
                                            draft: this.serializeDraftFor(room, viewer.factionId, false),
                                        });
                                    }
                                } else if (room.status === "revealing") {
                                    const viewer = room.commanders.get(meta.commanderId);
                                    if (viewer) {
                                        this._sendJson(ws, {
                                            type: "draft_reveal",
                                            revealDurationMs: Math.max(0, (room.draft?.revealEndsAt || Date.now()) - Date.now()),
                                            draft: this.serializeDraftFor(room, viewer.factionId, true),
                                        });
                                    }
                                }
                                break;
                            }
                            case "update_config": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = this.updateConfig(meta.roomCode, meta.commanderId, msg);
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "switch_faction": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = this.switchFaction(meta.roomCode, meta.commanderId, Number(msg.factionId));
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "set_bots": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = this.setCommanderBots(meta.roomCode, meta.commanderId, msg.bots);
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error, maxAllowed: res.maxAllowed });
                                break;
                            }
                            case "set_ready": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = this.setReady(meta.roomCode, meta.commanderId, Boolean(msg.ready));
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "start_match": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = await this.startMatch(meta.roomCode, meta.commanderId);
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "kick_player": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = this.kickCommander(meta.roomCode, meta.commanderId, String(msg.targetId || ""));
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "return_to_lobby": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = this.returnToLobby(meta.roomCode, meta.commanderId);
                                if ("error" in res) this._sendJson(ws, { type: "error", error: res.error });
                                break;
                            }
                            case "chat": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const room = this.rooms.get(meta.roomCode);
                                const cmd = room?.commanders.get(meta.commanderId);
                                if (!room || !cmd) return;
                                const text = sanitizeText(msg.text, 240);
                                if (!text) return;
                                this._broadcastToRoom(room, {
                                    type: "chat",
                                    from: cmd.name,
                                    commanderId: cmd.id,
                                    factionId: cmd.factionId,
                                    text,
                                    ts: Date.now(),
                                });
                                break;
                            }
                            case "leave_room": {
                                if (meta.roomCode && meta.commanderId) {
                                    this.leaveRoom(meta.roomCode, meta.commanderId);
                                }
                                meta.roomCode = null;
                                break;
                            }
                            case "resign_match":
                            case "surrender_start": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = await this.requestSurrender(meta.roomCode, meta.commanderId);
                                if ("error" in res) {
                                    this._sendJson(ws, {
                                        type: "error",
                                        error: res.error,
                                        remainingSec: res.remainingSec,
                                    });
                                }
                                break;
                            }
                            case "surrender_vote": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const res = await this.castSurrenderVote(meta.roomCode, meta.commanderId, Boolean(msg.agree));
                                if ("error" in res) {
                                    this._sendJson(ws, { type: "error", error: res.error });
                                }
                                break;
                            }
                            case "return_to_waiting_room": {
                                if (!meta.commanderId) return;
                                const code = meta.roomCode || sanitizeText(msg.roomCode, 16);
                                const res = this.returnToWaitingRoom(code, meta.commanderId);
                                if (res && "ok" in res && res.returnTo === "ranked") {
                                    meta.roomCode = null;
                                }
                                break;
                            }
                            case "commander_deploy": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const room = this.rooms.get(meta.roomCode);
                                const cmd = room?.commanders.get(meta.commanderId);
                                if (!room || !cmd || !room.match || !isTacticalMode(room.battleMode)) return;
                                await this._apiServer.commanderAction({
                                    gameId: room.match.gameId,
                                    action: "deploy",
                                    commanderId: cmd.id,
                                    factionId: cmd.factionId,
                                    preset: msg.preset,
                                    spacing: ["tight", "normal", "wide"].includes(msg.spacing) ? msg.spacing : undefined,
                                    botUnitIds: Array.isArray(msg.botUnitIds) ? msg.botUnitIds : undefined,
                                    placements: Array.isArray(msg.placements) ? msg.placements : undefined,
                                });
                                break;
                            }
                            case "commander_deploy_ready": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const room = this.rooms.get(meta.roomCode);
                                const cmd = room?.commanders.get(meta.commanderId);
                                if (!room || !cmd || !room.match || !isTacticalMode(room.battleMode)) return;
                                await this._apiServer.commanderAction({
                                    gameId: room.match.gameId,
                                    action: "deploy_ready",
                                    commanderId: cmd.id,
                                    factionId: cmd.factionId,
                                    ready: msg.ready !== false,
                                    expectedCommanderIds: [...room.commanders.keys()],
                                });
                                break;
                            }
                            case "commander_order": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const room = this.rooms.get(meta.roomCode);
                                const cmd = room?.commanders.get(meta.commanderId);
                                if (!room || !cmd || !room.match || !isTacticalMode(room.battleMode)) return;
                                const unitOrders = Array.isArray(msg.unitOrders) ? msg.unitOrders : undefined;
                                const botUnitIds = Array.isArray(msg.botUnitIds) ? msg.botUnitIds : [];
                                const cancelAll = Boolean(msg.cancelAll);
                                await this._apiServer.commanderAction({
                                    gameId: room.match.gameId,
                                    action: "order",
                                    commanderId: cmd.id,
                                    factionId: cmd.factionId,
                                    botUnitIds,
                                    cancelAll,
                                    order: msg.order,
                                    unitOrders,
                                });
                                this._sendToCommander(cmd.id, {
                                    type: "commander_order_local",
                                    roomCode: room.code,
                                    botUnitIds,
                                    order: msg.order,
                                    unitOrders,
                                });
                                break;
                            }
                            case "commander_ping": {
                                if (!meta.roomCode || !meta.commanderId) return;
                                const room = this.rooms.get(meta.roomCode);
                                const cmd = room?.commanders.get(meta.commanderId);
                                if (!room || !cmd || !isTacticalMode(room.battleMode)) return;
                                const kind = ["attack", "danger", "rally", "scout"].includes(msg.kind) ? msg.kind : "rally";
                                const x = Number(msg.x);
                                const y = Number(msg.y);
                                if (!Number.isFinite(x) || !Number.isFinite(y)) return;
                                const pingPayload = {
                                    type: "commander_ping",
                                    id: randomUUID().slice(0, 8),
                                    kind,
                                    x: Math.round(x * 10) / 10,
                                    y: Math.round(y * 10) / 10,
                                    from: cmd.name,
                                    factionId: cmd.factionId,
                                    ts: Date.now(),
                                };
                                for (const other of this._clients.values()) {
                                    if (other.roomCode !== room.code || !other.commanderId) continue;
                                    const otherCmd = room.commanders.get(other.commanderId);
                                    if (otherCmd && otherCmd.factionId === cmd.factionId) {
                                        this._sendJson(other.ws, pingPayload);
                                    }
                                }
                                break;
                            }
                            case "ping": {
                                this._sendJson(ws, { type: "pong", ts: Date.now() });
                                break;
                            }
                        }
                    },
                    onClose: () => {
                        const meta = this._clients.get(clientKey);
                        this._clients.delete(clientKey);
                        if (meta?.commanderId) {
                            const stillConnected = [...this._clients.values()].some((c) => c.commanderId === meta.commanderId);
                            if (!stillConnected) {
                                const activeRoom = meta.roomCode ? this.rooms.get(meta.roomCode) : undefined;
                                const inActiveMatch = Boolean(
                                    activeRoom
                                    && activeRoom.status === "in_match"
                                    && activeRoom.match
                                    && !activeRoom.match.over
                                    && activeRoom.commanders.has(meta.commanderId),
                                );
                                if (!inActiveMatch) {
                                    // Cleanly eject disconnected player from any active room & party (eliminates ghost teammates!)
                                    if (meta.roomCode) {
                                        this.leaveRoom(meta.roomCode, meta.commanderId);
                                    }
                                    this.leaveParty(meta.commanderId);
                                    this.onlineCommanders.delete(meta.commanderId);
                                    this._broadcastPresence();
                                }
                            }
                        }
                    },
                };
            }),
        );
    }
}
