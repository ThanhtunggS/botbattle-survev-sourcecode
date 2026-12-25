import { MapDefs } from "../../../shared/defs/mapDefs.ts";
import type { BuildingDef } from "../../../shared/defs/mapObjects/buildings/buildingDefs.ts";
import type { ObstacleDef } from "../../../shared/defs/mapObjects/obstacles/obstacleDefs.ts";
import { MapObjectDefs } from "../../../shared/defs/register.ts";
import { GameConfig } from "../../../shared/gameConfig.ts";
import type { GroundPatch } from "../../../shared/net/mapMsg.ts";
import type { FindGameMatchData } from "../../../shared/types/api.ts";
import type { Collider } from "../../../shared/utils/coldet.ts";
import { collider } from "../../../shared/utils/collider.ts";
import { mapHelpers } from "../../../shared/utils/mapHelpers.ts";
import { math } from "../../../shared/utils/math.ts";
import {
    generateJaggedAabbPoints,
    generateJaggedCirclePoints,
    generateTerrain,
} from "../../../shared/utils/terrainGen.ts";
import { util } from "../../../shared/utils/util.ts";
import { v2, type Vec2 } from "../../../shared/utils/v2.ts";
import { api } from "../api.ts";
import type { Game } from "../game.ts";

export interface RlV4Telemetry {
    active?: boolean;
    schemaVersion?: number;
    actionType?: string;
    actionId?: number;
    moveDir?: number;
    moveDx?: number;
    moveDy?: number;
    moveAngleDeg?: number;
    combatCmd?: number;
    combatMode?: string;
    combatName?: string;
    fragCooking?: boolean;
    healCmd?: number;
    healName?: string;
    healLabel?: string;
    mode?: string;
    optionKind?: string;
    label?: string;
    bcRecord?: boolean;
    bcRecorded?: number;
    target?: {
        type?: string;
        label?: string;
        x?: number;
        y?: number;
    } | null;
    navNextWp?: {
        x?: number;
        y?: number;
    } | null;
    moveVec?: { dx?: number; dy?: number } | null;
    episodeReward?: number;
    policyVersion?: number;
    safety?: string | null;
    safetyOverride?: boolean;
    inBunker?: boolean;
    stepCount?: number;
}

export interface AiTelemetryRecord {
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
    rlV4?: RlV4Telemetry | null;
    source?: string;
    updatedAt?: number;
}

export interface LiveMapLayout {
    mapName: string;
    seed: number;
    width: number;
    height: number;
    shoreInset: number;
    grassInset: number;
    rivers: Array<{
        width: number;
        looped: boolean;
        points: Vec2[];
    }>;
    places: Array<{
        name: string;
        pos: Vec2;
    }>;
    groundPatches: GroundPatch[];
    objects: Array<{
        pos: Vec2;
        scale: number;
        type: string;
        ori: number;
    }>;
}

export interface LivePlayerEntry {
    id: number;
    name: string;
    teamId: number;
    groupId: number;
    pos: { x: number; y: number };
    health: number;
    kills: number;
    layer: number;
    weapon: string;
    ai?: AiTelemetryRecord | null;
}

export interface LiveGameEntry {
    gameId: string;
    region: string;
    mapName: string;
    teamMode: number;
    aliveCount: number;
    startedTime: number;
    timeRunning: number;
    mapWidth: number;
    mapHeight: number;
    gas: {
        mode: number;
        currentPos: { x: number; y: number };
        currentRad: number;
        posNew: { x: number; y: number };
        radNew: number;
    };
    livingPlayers: LivePlayerEntry[];
    mapLayout?: LiveMapLayout | null;
}

export interface LiveSpectateCallbacks {
    onJoinSpectate: (gameId: string, playerId: number, matchData: FindGameMatchData) => void;
    onSwitchSpectateTarget: (playerId: number) => void;
    getActiveSpectateGameId: () => string;
    getActiveSpectatePlayerId: () => number;
    isCurrentlySpectating: () => boolean;
}

type SidebarFilter = "all" | "rl" | "norl" | "kills";

const MODE_LABELS: Record<number, string> = {
    1: "Solo",
    2: "Duo",
    4: "Squad",
};

const MAP_CANVAS_SIZE = 720;

function hexColor(num: number | undefined, fallback = "#80af49"): string {
    if (typeof num !== "number" || Number.isNaN(num)) return fallback;
    return `#${(num & 0xffffff).toString(16).padStart(6, "0")}`;
}

function fmtTime(sec: number): string {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem < 10 ? "0" : ""}${rem}`;
}

function escapeHtml(s: string): string {
    return String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function isRlType(botType: string | undefined): boolean {
    const bt = (botType || "").toUpperCase();
    return bt.startsWith("RL") || (bt.includes("RL") && !bt.includes("NORL"));
}

function isRlPlayer(p: LivePlayerEntry): boolean {
    if (p.ai?.rlV4 || p.ai?.rlV3) return true;
    if (isRlType(p.ai?.botType)) return true;
    return false;
}

function isNorlPlayer(p: LivePlayerEntry): boolean {
    const bt = (p.ai?.botType || "").toUpperCase();
    return !isRlPlayer(p) && (bt.includes("NORL") || bt.includes("BOT") || !!p.ai);
}

function moveDirToDeg(moveDir: number | undefined, mv?: { dx?: number; dy?: number } | null): number | null {
    if (mv && typeof mv.dx === "number" && typeof mv.dy === "number" && Math.hypot(mv.dx, mv.dy) > 0.05) {
        const deg = (Math.atan2(mv.dy, mv.dx) * 180) / Math.PI;
        return Math.round((deg + 360) % 360);
    }
    if (typeof moveDir === "number" && moveDir >= 0 && moveDir < 16) {
        return Math.round(moveDir * 22.5);
    }
    return null;
}

function resolveV4Fields(v4: RlV4Telemetry) {
    const modeStr = String(v4.mode || "").toLowerCase();
    const rawAt = String(v4.actionType || "").toUpperCase();
    const isDirect = rawAt === "DIRECT" || (rawAt === "" && (modeStr === "direct" || v4.actionId === 0));
    const optKind = String(v4.optionKind || (rawAt.startsWith("OPTION_") ? rawAt.slice(7) : "")).toUpperCase();
    const actionLabel = isDirect ? "DIRECT" : (rawAt || (optKind ? `OPTION_${optKind}` : "OPTION"));
    const dx = typeof v4.moveVec?.dx === "number" ? v4.moveVec.dx : (typeof v4.moveDx === "number" ? v4.moveDx : 0);
    const dy = typeof v4.moveVec?.dy === "number" ? v4.moveVec.dy : (typeof v4.moveDy === "number" ? v4.moveDy : 0);
    const healLabel = v4.healLabel || v4.healName || (v4.healCmd === 1 ? "USE_HEAL" : v4.healCmd === 2 ? "USE_BOOST" : v4.healCmd === 3 ? "CANCEL_HEAL" : "KEEP");
    const safety = v4.safety || (v4.safetyOverride ? "SAFETY_REFLEX" : null);
    return { isDirect, optKind, actionLabel, dx, dy, healLabel, safety };
}

function describeRlCmd(ai: AiTelemetryRecord | null | undefined): string {
    if (!ai) return "";
    const v4 = ai.rlV4;
    if (v4) {
        if (v4.bcRecord) {
            const st = ai.mode || v4.mode || "TEACHER";
            return `[BC] ${st}${ai.goal ? ` → ${ai.goal}` : ""}`;
        }
        const { isDirect, actionLabel, dx, dy } = resolveV4Fields(v4);
        if (isDirect) {
            if (v4.moveDir === 16) return "DIRECT · STOP";
            const deg = (typeof v4.moveAngleDeg === "number" && v4.moveAngleDeg >= 0)
                ? v4.moveAngleDeg
                : moveDirToDeg(v4.moveDir, { dx, dy });
            return deg !== null ? `DIRECT · ${deg}°` : "DIRECT";
        }
        const label = v4.target?.label || v4.label || ai.goal || "";
        return `${actionLabel}${label ? ` → ${label}` : ""}`;
    }
    const v3 = ai.rlV3;
    if (v3 && v3.active) {
        const cn = v3.cmdName || "MOVE";
        if (cn === "MOVE") {
            const dx = (v3.moveDx ?? 0).toFixed(2);
            const dy = (v3.moveDy ?? 0).toFixed(2);
            return `MOVE (${dx}, ${dy})`;
        }
        if (ai.goal) return `${cn} · ${ai.goal}`;
        return cn;
    }
    if (ai.goal) return `${ai.mode}: ${ai.goal}`;
    return ai.mode || "";
}

function dotColor(p: LivePlayerEntry): string {
    const ai = p.ai;
    if (ai?.rlV4) {
        const v4 = ai.rlV4;
        if (v4.bcRecord) return "#c084fc";
        const { isDirect, optKind, actionLabel } = resolveV4Fields(v4);
        if (isDirect) return "#22d3ee";
        const tag = optKind || actionLabel;
        if (tag.includes("MELEE")) return "#fb7185";
        if (tag.includes("LOOT")) return "#34d399";
        if (tag.includes("BREAK") || tag.includes("PUZZLE")) return "#fbbf24";
        if (tag.includes("EXIT")) return "#f472b6";
        if (tag.includes("SAFE")) return "#fb923c";
        if (tag.includes("TEAM")) return "#60a5fa";
        return "#22d3ee";
    }
    if (isRlType(ai?.botType)) {
        const cmd = ai?.rlV3?.cmdName || "";
        if (cmd.startsWith("LOOT")) return "#34d399";
        if (cmd.startsWith("BREAK")) return "#fbbf24";
        if (cmd === "EXIT") return "#f472b6";
        if (cmd === "TEAM") return "#38bdf8";
        return "#22d3ee";
    }
    if (isNorlPlayer(p)) return "#3b82f6";
    return "#fde047";
}

function playerBadgeText(ai: AiTelemetryRecord | null | undefined): { text: string; cls: string } {
    if (!ai) return { text: "PLAYER", cls: "human" };
    if (ai.rlV4) {
        const ver = ai.rlV4.policyVersion || ai.policyVersion || 0;
        const isV5 = ai.rlV4.schemaVersion === 5 || (ai.botType && ai.botType.includes("V5"));
        const tag = isV5 ? "RL V5" : "RL V4";
        if (ai.rlV4.bcRecord) {
            return { text: `${tag} · BC`, cls: "bc" };
        }
        return { text: `${tag}${ver ? ` · v${ver}` : ""}`, cls: "v4" };
    }
    if (isRlType(ai.botType)) {
        return {
            text: `${ai.botType}${ai.policyVersion ? ` · v${ai.policyVersion}` : ""}`,
            cls: "v4",
        };
    }
    return { text: ai.botType || "NORL", cls: "norl" };
}

function getKillLeader(players: LivePlayerEntry[]): LivePlayerEntry | null {
    if (players.length === 0) return null;
    let best = players[0];
    for (let i = 1; i < players.length; i++) {
        const p = players[i];
        if (p.kills > best.kills) {
            best = p;
        } else if (p.kills === best.kills) {
            if (p.health > best.health) {
                best = p;
            } else if (p.health === best.health && isRlPlayer(p) && !isRlPlayer(best)) {
                best = p;
            } else if (p.health === best.health && isRlPlayer(p) === isRlPlayer(best) && p.id < best.id) {
                best = p;
            }
        }
    }
    return best;
}

export class LiveSpectateManager {
    private modalEl!: HTMLDivElement;
    private listViewEl!: HTMLDivElement;
    private mapViewEl!: HTMLDivElement;
    private mapCanvas!: HTMLCanvasElement;
    private mapCtx!: CanvasRenderingContext2D;
    private tooltipEl!: HTMLDivElement;
    private statusLineEl!: HTMLDivElement;

    private hudEl!: HTMLDivElement;
    private hudCollapsed = false;
    private hudToggleBound = false;
    private overlayCanvas!: HTMLCanvasElement;
    private overlayCtx!: CanvasRenderingContext2D;

    private isOpen = false;
    private selectedGameId = "";
    private sidebarFilter: SidebarFilter = "all";
    private games: LiveGameEntry[] = [];
    private hoveredPlayer: LivePlayerEntry | null = null;
    private pollTimer: number | null = null;
    private fetchBusy = false;

    private telemetryByPid = new Map<number, AiTelemetryRecord>();
    private telemetryByName = new Map<string, AiTelemetryRecord[]>();
    private lastTelemetryFetchAt = 0;
    private telemetryBusy = false;

    private lastBgPollAt = 0;
    private toastEl!: HTMLDivElement;
    private toastTimer: number | null = null;

    private mapBgCache: { key: string; canvas: HTMLCanvasElement } | null = null;
    private dotScreenPositions: Array<{ x: number; y: number; r: number; player: LivePlayerEntry }> = [];

    constructor(private callbacks: LiveSpectateCallbacks) {
        this._injectStyles();
        this._buildDom();
        this._bindEvents();
    }

    private _injectStyles() {
        if (document.getElementById("live-spectate-styles")) return;
        const style = document.createElement("style");
        style.id = "live-spectate-styles";
        style.textContent = `
#ls-modal-backdrop {
    display: none;
    position: fixed;
    inset: 0;
    z-index: 9500;
    background: rgba(11, 20, 10, 0.84);
    backdrop-filter: blur(5px);
    align-items: center;
    justify-content: center;
    font-family: "Roboto Condensed", system-ui, sans-serif;
    color: #edf5e6;
}
#ls-modal-backdrop.open { display: flex; }
#ls-modal-card {
    width: min(1360px, 96vw);
    max-height: 94vh;
    background: #162413;
    border: 1px solid rgba(128, 186, 82, 0.42);
    border-radius: 14px;
    box-shadow: 0 28px 72px rgba(0, 0, 0, 0.65);
    display: flex;
    flex-direction: column;
    overflow: hidden;
}
#ls-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 18px;
    background: #1b2e17;
    border-bottom: 1px solid rgba(128, 186, 82, 0.25);
    flex-wrap: wrap;
}
#ls-header h2 {
    margin: 0;
    font-size: 19px;
    font-weight: 800;
    letter-spacing: 0.3px;
    color: #f4faee;
}
.ls-badge-live {
    display: inline-block;
    margin-left: 8px;
    padding: 2px 8px;
    border-radius: 999px;
    background: #4f942c;
    color: #f8fff2;
    font-size: 11px;
    font-weight: 800;
    vertical-align: middle;
    letter-spacing: 0.4px;
}
.ls-btn {
    background: #253b20;
    color: #e6f2dc;
    border: 1px solid rgba(132, 189, 84, 0.34);
    border-radius: 7px;
    padding: 6px 12px;
    cursor: pointer;
    font-weight: 700;
    font-size: 13px;
    transition: background 0.12s, border-color 0.12s;
}
.ls-btn:hover { background: #31502a; border-color: rgba(154, 214, 102, 0.55); }
.ls-btn-leader {
    background: #7c5f17;
    border-color: #c29b38;
    color: #fffbe8;
}
.ls-btn-leader:hover { background: #94721d; }
.ls-btn-rl {
    background: #1d6447;
    border-color: #3db381;
    color: #ecfff7;
}
.ls-btn-rl:hover { background: #267d59; }
#ls-body {
    padding: 14px 18px;
    overflow-y: auto;
    flex: 1;
}
.ls-games-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
    gap: 14px;
}
.ls-game-card {
    background: #1f331b;
    border: 1px solid rgba(128, 186, 82, 0.28);
    border-radius: 10px;
    padding: 14px;
    cursor: pointer;
    transition: border-color 0.12s, transform 0.12s, background 0.12s;
}
.ls-game-card:hover {
    border-color: #7bc148;
    background: #253d20;
    transform: translateY(-2px);
}
.ls-card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
}
.ls-mode-pill {
    padding: 3px 9px;
    border-radius: 5px;
    font-size: 12px;
    font-weight: 800;
    background: #132110;
    color: #9be06c;
    border: 1px solid rgba(132, 189, 84, 0.25);
}
.ls-stat-row {
    font-size: 13.5px;
    color: #cfe0c2;
    margin-top: 5px;
    display: flex;
    justify-content: space-between;
}
.ls-map-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 10px;
}
.ls-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    font-size: 12px;
    color: #c2d7b4;
}
.ls-legend span { display: inline-flex; align-items: center; gap: 5px; }
.ls-map-layout {
    display: grid;
    grid-template-columns: minmax(320px, min(720px, 73vh)) minmax(280px, 1fr);
    gap: 16px;
    align-items: start;
}
@media (max-width: 960px) {
    .ls-map-layout { grid-template-columns: 1fr; }
}
#ls-map-wrap {
    position: relative;
    width: 100%;
    max-width: 720px;
}
#ls-map-canvas {
    width: 100%;
    aspect-ratio: 1 / 1;
    border-radius: 10px;
    border: 2px solid rgba(128, 186, 82, 0.42);
    cursor: crosshair;
    display: block;
    background: #326885;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
}
#ls-map-tooltip {
    display: none;
    position: absolute;
    pointer-events: none;
    background: rgba(18, 30, 15, 0.96);
    border: 1px solid rgba(132, 189, 84, 0.55);
    border-radius: 8px;
    padding: 8px 11px;
    font-size: 12.5px;
    color: #f2f8ec;
    max-width: 260px;
    z-index: 20;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
}
#ls-sidebar-panel {
    display: flex;
    flex-direction: column;
    background: #121f10;
    border: 1px solid rgba(128, 186, 82, 0.28);
    border-radius: 10px;
    overflow: hidden;
    max-height: min(720px, 73vh);
}
.ls-filter-bar {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 5px;
    padding: 8px;
    background: #192916;
    border-bottom: 1px solid rgba(128, 186, 82, 0.2);
}
.ls-filter-btn {
    background: #23371e;
    color: #c8dcba;
    border: 1px solid rgba(128, 186, 82, 0.22);
    border-radius: 6px;
    padding: 5px 6px;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
}
.ls-filter-btn:hover { background: #2e4827; color: #f2f8ec; }
.ls-filter-btn.active {
    background: #4f942c;
    border-color: #7bc148;
    color: #f8fff2;
}
#ls-player-sidebar {
    flex: 1;
    overflow-y: auto;
    padding: 6px 8px;
}
.ls-player-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 9px;
    margin-bottom: 4px;
    border-radius: 7px;
    cursor: pointer;
    font-size: 13px;
    background: rgba(31, 51, 27, 0.55);
    border: 1px solid transparent;
    transition: background 0.1s, border-color 0.1s;
}
.ls-player-row:hover {
    background: #264021;
    border-color: rgba(132, 189, 84, 0.5);
}
.ls-player-row.active {
    background: #2b4a25;
    border-color: #fde047;
}
.ls-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex-shrink: 0;
    border: 1px solid rgba(0,0,0,0.45);
}
.ls-hp-track {
    height: 4px;
    width: 100%;
    background: rgba(0, 0, 0, 0.45);
    border-radius: 99px;
    margin-top: 3px;
    overflow: hidden;
}
.ls-hp-fill {
    height: 100%;
    border-radius: 99px;
    background: #6cc946;
}
#ls-status-line {
    font-size: 12.5px;
    color: #b5cba6;
    padding: 7px 18px;
    border-top: 1px solid rgba(128, 186, 82, 0.22);
    background: #1a2c16;
}

/* In-game AI Spectate Overlay */
#ai-spectate-canvas {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    pointer-events: none;
    z-index: 120;
    display: none;
}
#ui-ai-spectate-hud {
    display: none;
    position: fixed;
    top: 12px;
    left: 234px;
    z-index: 350;
    width: 268px;
    background: rgba(18, 30, 15, 0.88);
    border: 1px solid rgba(132, 189, 84, 0.44);
    border-left: 4px solid #6ec244;
    border-radius: 10px;
    padding: 9px 11px;
    pointer-events: none;
    backdrop-filter: blur(6px);
    font-family: "Roboto Condensed", system-ui, sans-serif;
    color: #f2f7ec;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
}
#ui-ai-spectate-hud.bc { border-left-color: #c084fc; }
#ui-ai-spectate-hud.norl { border-left-color: #3b82f6; }
#ui-ai-spectate-hud.human { border-left-color: #eab308; }
#ui-ai-spectate-hud.collapsed { width: auto; min-width: 196px; padding: 6px 10px; }
#ui-ai-spectate-hud.collapsed .ai-hud-body { display: none; }
.ai-hud-title {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
}
.ai-hud-name {
    font-size: 15px;
    font-weight: 800;
    color: #f8fff2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
}
.ai-hud-badge {
    padding: 2px 6px;
    border-radius: 5px;
    font-size: 10.5px;
    font-weight: 800;
    background: #2b7a4b;
    color: #ecfff4;
    white-space: nowrap;
    border: 1px solid rgba(110, 231, 183, 0.45);
}
.ai-hud-badge.bc {
    background: #6b21a8;
    border-color: rgba(216, 180, 254, 0.5);
    color: #faf5ff;
}
.ai-hud-badge.norl {
    background: #1d4ed8;
    border-color: rgba(147, 197, 253, 0.45);
}
.ai-hud-badge.human {
    background: #854d0e;
    border-color: rgba(253, 224, 71, 0.45);
}
.ai-hud-toggle {
    pointer-events: auto;
    background: rgba(255, 255, 255, 0.08);
    color: #d7e8ca;
    border: 1px solid rgba(132, 189, 84, 0.35);
    border-radius: 5px;
    width: 20px;
    height: 20px;
    line-height: 16px;
    text-align: center;
    font-size: 14px;
    font-weight: 800;
    cursor: pointer;
    padding: 0;
}
.ai-hud-toggle:hover { background: rgba(132, 189, 84, 0.28); color: #fff; }
.ai-hud-cmd {
    margin-top: 7px;
    padding: 5px 8px;
    border-radius: 6px;
    background: rgba(79, 148, 44, 0.24);
    border: 1px solid rgba(132, 198, 86, 0.52);
    font-size: 12.5px;
    font-weight: 800;
    color: #e6ffd4;
    word-break: break-word;
}
.ai-hud-cmd.bc {
    background: rgba(168, 85, 247, 0.2);
    border-color: rgba(192, 132, 252, 0.5);
    color: #f3e8ff;
}
.ai-hud-cmd.norl {
    background: rgba(59, 130, 246, 0.18);
    border-color: rgba(96, 165, 250, 0.45);
    color: #dbeafe;
}
.ai-hud-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px 10px;
    margin-top: 7px;
}
.ai-hud-cell {
    display: flex;
    flex-direction: column;
    font-size: 11px;
    color: #aac29a;
}
.ai-hud-cell b {
    font-size: 12.5px;
    color: #f4faee;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.ai-hud-cell b.warn { color: #fde047; }
.ai-hud-cell b.pos { color: #86efac; }
.ai-hud-cell b.neg { color: #fca5a5; }
#ls-toast {
    display: none;
    position: fixed;
    top: 16px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 9600;
    background: rgba(20, 34, 17, 0.94);
    border: 1px solid rgba(132, 189, 84, 0.6);
    color: #f3faec;
    font-family: "Roboto Condensed", system-ui, sans-serif;
    font-size: 14px;
    font-weight: 700;
    padding: 7px 16px;
    border-radius: 999px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    pointer-events: none;
}
@media (max-width: 900px) {
    #ui-ai-spectate-hud {
        top: 66px;
        left: auto;
        right: 10px;
        width: 224px;
    }
}
`;
        document.head.appendChild(style);
    }

    private _buildDom() {
        this.modalEl = document.createElement("div");
        this.modalEl.id = "ls-modal-backdrop";
        this.modalEl.innerHTML = `
            <div id="ls-modal-card">
                <div id="ls-header">
                    <div>
                        <h2 id="ls-title">Live Matches<span class="ls-badge-live">SPECTATE</span></h2>
                    </div>
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <button type="button" class="ls-btn ls-btn-leader" id="ls-btn-leader" style="display:none;">👑 Kill Leader</button>
                        <button type="button" class="ls-btn ls-btn-rl" id="ls-btn-rl" style="display:none;">🤖 Watch RL</button>
                        <button type="button" class="ls-btn" id="ls-btn-back" style="display:none;">← Danh sách trận</button>
                        <button type="button" class="ls-btn" id="ls-btn-refresh">Làm mới</button>
                        <button type="button" class="ls-btn" id="ls-btn-close">Đóng</button>
                    </div>
                </div>
                <div id="ls-body">
                    <div id="ls-list-view"></div>
                    <div id="ls-map-view" style="display:none;">
                        <div class="ls-map-toolbar">
                            <div class="ls-legend">
                                <span><i class="ls-dot" style="background:#22d3ee"></i>V4 DIRECT</span>
                                <span><i class="ls-dot" style="background:#34d399"></i>V4 LOOT</span>
                                <span><i class="ls-dot" style="background:#fbbf24"></i>V4 BREAK</span>
                                <span><i class="ls-dot" style="background:#f472b6"></i>V4 EXIT</span>
                                <span><i class="ls-dot" style="background:#fb923c"></i>V4 SAFE</span>
                                <span><i class="ls-dot" style="background:#60a5fa"></i>V4 TEAM</span>
                                <span><i class="ls-dot" style="background:#fb7185"></i>V4 MELEE</span>
                                <span><i class="ls-dot" style="background:#c084fc"></i>BC Record</span>
                                <span><i class="ls-dot" style="background:#3b82f6"></i>NORL Bot</span>
                                <span><i class="ls-dot" style="background:#fde047"></i>Human</span>
                            </div>
                        </div>
                        <div class="ls-map-layout">
                            <div id="ls-map-wrap">
                                <canvas id="ls-map-canvas" width="${MAP_CANVAS_SIZE}" height="${MAP_CANVAS_SIZE}"></canvas>
                                <div id="ls-map-tooltip"></div>
                            </div>
                            <div id="ls-sidebar-panel">
                                <div class="ls-filter-bar">
                                    <button type="button" class="ls-filter-btn active" data-filter="all">Tất cả</button>
                                    <button type="button" class="ls-filter-btn" data-filter="rl">RL</button>
                                    <button type="button" class="ls-filter-btn" data-filter="norl">NORL</button>
                                    <button type="button" class="ls-filter-btn" data-filter="kills">Top Kills</button>
                                </div>
                                <div id="ls-player-sidebar"></div>
                            </div>
                        </div>
                    </div>
                </div>
                <div id="ls-status-line">Đang tải danh sách trận...</div>
            </div>
        `;
        document.body.appendChild(this.modalEl);
        this.listViewEl = this.modalEl.querySelector("#ls-list-view")!;
        this.mapViewEl = this.modalEl.querySelector("#ls-map-view")!;
        this.mapCanvas = this.modalEl.querySelector("#ls-map-canvas")!;
        this.mapCtx = this.mapCanvas.getContext("2d")!;
        this.tooltipEl = this.modalEl.querySelector("#ls-map-tooltip")!;
        this.statusLineEl = this.modalEl.querySelector("#ls-status-line")!;

        this.overlayCanvas = document.createElement("canvas");
        this.overlayCanvas.id = "ai-spectate-canvas";
        document.body.appendChild(this.overlayCanvas);
        this.overlayCtx = this.overlayCanvas.getContext("2d")!;

        this.hudEl = document.createElement("div");
        this.hudEl.id = "ui-ai-spectate-hud";
        document.body.appendChild(this.hudEl);

        this.toastEl = document.createElement("div");
        this.toastEl.id = "ls-toast";
        document.body.appendChild(this.toastEl);
    }

    private _bindEvents() {
        this.modalEl.querySelector("#ls-btn-close")!.addEventListener("click", () => this.close());
        this.modalEl.querySelector("#ls-btn-refresh")!.addEventListener("click", () => {
            this.fetchLiveGames();
        });
        this.modalEl.querySelector("#ls-btn-back")!.addEventListener("click", () => {
            this.selectedGameId = "";
            this._renderModal();
        });
        this.modalEl.querySelector("#ls-btn-leader")!.addEventListener("click", () => {
            const g = this._getActiveOrSelectedGame();
            if (!g) return;
            const kl = getKillLeader(g.livingPlayers);
            if (kl) this._spectateSelected(g.gameId, kl);
        });
        this.modalEl.querySelector("#ls-btn-rl")!.addEventListener("click", () => {
            const g = this._getActiveOrSelectedGame();
            if (!g) return;
            const rls = g.livingPlayers.filter(isRlPlayer).sort((a, b) => a.id - b.id);
            if (rls.length === 0) {
                this._showToast("Chưa có RL bot nào đang sống trong trận này");
                return;
            }
            const cur = this.callbacks.getActiveSpectatePlayerId();
            const idx = rls.findIndex((p) => p.id === cur);
            const target = rls[(idx + 1) % rls.length];
            this._spectateSelected(g.gameId, target);
        });
        this.modalEl.querySelectorAll<HTMLButtonElement>(".ls-filter-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
                this.sidebarFilter = (btn.dataset.filter as SidebarFilter) || "all";
                this.modalEl.querySelectorAll(".ls-filter-btn").forEach((b) => b.classList.remove("active"));
                btn.classList.add("active");
                const g = this.games.find((x) => x.gameId === this.selectedGameId);
                if (g) this._renderSidebar(g);
            });
        });
        this.modalEl.addEventListener("click", (e) => {
            if (e.target === this.modalEl) this.close();
        });

        this.mapCanvas.addEventListener("mousemove", (e) => {
            const rect = this.mapCanvas.getBoundingClientRect();
            const sx = ((e.clientX - rect.left) / rect.width) * this.mapCanvas.width;
            const sy = ((e.clientY - rect.top) / rect.height) * this.mapCanvas.height;
            let best: LivePlayerEntry | null = null;
            let bestD = 16;
            for (const item of this.dotScreenPositions) {
                const d = Math.hypot(item.x - sx, item.y - sy);
                if (d < bestD) {
                    bestD = d;
                    best = item.player;
                }
            }
            this.hoveredPlayer = best;
            if (best) {
                const badge = playerBadgeText(best.ai);
                const goalStr = describeRlCmd(best.ai);
                this.tooltipEl.style.display = "block";
                const tx = Math.min(rect.width - 240, Math.max(8, e.clientX - rect.left + 14));
                const ty = Math.min(rect.height - 96, Math.max(8, e.clientY - rect.top - 12));
                this.tooltipEl.style.left = `${tx}px`;
                this.tooltipEl.style.top = `${ty}px`;
                this.tooltipEl.innerHTML = `
                    <div style="font-weight:800;color:#fff;">${escapeHtml(best.name)} <span style="color:#86efac;font-size:11px;">[${escapeHtml(badge.text)}]</span></div>
                    <div style="color:#cfe0c2;margin-top:2px;">HP: <b>${best.health}</b> · Kills: <b>${best.kills}</b> · ${escapeHtml(best.weapon)}${best.layer > 0 ? " · <b>Hầm</b>" : ""}</div>
                    ${goalStr ? `<div style="color:#a3e635;margin-top:3px;font-weight:700;">${escapeHtml(goalStr)}</div>` : ""}
                    <div style="color:#9db68c;font-size:11px;margin-top:3px;">Click để Spectate ngay</div>
                `;
            } else {
                this.tooltipEl.style.display = "none";
            }
        });
        this.mapCanvas.addEventListener("mouseleave", () => {
            this.hoveredPlayer = null;
            this.tooltipEl.style.display = "none";
        });
        this.mapCanvas.addEventListener("click", (e) => {
            const rect = this.mapCanvas.getBoundingClientRect();
            const sx = ((e.clientX - rect.left) / rect.width) * this.mapCanvas.width;
            const sy = ((e.clientY - rect.top) / rect.height) * this.mapCanvas.height;
            let best: LivePlayerEntry | null = null;
            let bestD = 18;
            for (const item of this.dotScreenPositions) {
                const d = Math.hypot(item.x - sx, item.y - sy);
                if (d < bestD) {
                    bestD = d;
                    best = item.player;
                }
            }
            if (best && this.selectedGameId) {
                this._spectateSelected(this.selectedGameId, best);
            }
        });
    }

    private _showToast(msg: string) {
        this.toastEl.textContent = msg;
        this.toastEl.style.display = "block";
        if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
        this.toastTimer = window.setTimeout(() => {
            this.toastEl.style.display = "none";
            this.toastTimer = null;
        }, 2100);
    }

    private _getActiveOrSelectedGame(): LiveGameEntry | null {
        const gid = this.selectedGameId || this.callbacks.getActiveSpectateGameId();
        if (gid) {
            const found = this.games.find((g) => g.gameId === gid);
            if (found) return found;
        }
        return this.games[0] || null;
    }

    spectateStep(delta: 1 | -1): boolean {
        const g = this._getActiveOrSelectedGame();
        if (!g || g.livingPlayers.length === 0) return false;
        const sorted = [...g.livingPlayers].sort((a, b) => a.id - b.id);
        const cur = this.callbacks.getActiveSpectatePlayerId();
        const idx = sorted.findIndex((p) => p.id === cur);
        const nextIdx = idx < 0
            ? (delta > 0 ? 0 : sorted.length - 1)
            : (idx + delta + sorted.length) % sorted.length;
        const target = sorted[nextIdx];
        this.callbacks.onSwitchSpectateTarget(target.id);
        this._showToast(`${target.name} (${nextIdx + 1}/${sorted.length} · ${target.kills}K)`);
        return true;
    }

    spectateKillLeader(): boolean {
        const g = this._getActiveOrSelectedGame();
        if (!g || g.livingPlayers.length === 0) {
            this._showToast("Đang đồng bộ danh sách người sống...");
            this.fetchLiveGames(true);
            return false;
        }
        const kl = getKillLeader(g.livingPlayers);
        if (!kl) return false;
        this.callbacks.onSwitchSpectateTarget(kl.id);
        this._showToast(`👑 Kill Leader: ${kl.name} (${kl.kills}K · HP ${kl.health})`);
        return true;
    }

    spectateNextRlBot(): boolean {
        const g = this._getActiveOrSelectedGame();
        if (!g || g.livingPlayers.length === 0) {
            this._showToast("Đang đồng bộ danh sách RL Bot...");
            this.fetchLiveGames(true);
            return false;
        }
        const rls = g.livingPlayers.filter(isRlPlayer).sort((a, b) => a.id - b.id);
        if (rls.length === 0) {
            this._showToast("Không có RL Bot nào đang sống");
            return false;
        }
        const cur = this.callbacks.getActiveSpectatePlayerId();
        const idx = rls.findIndex((p) => p.id === cur);
        const nextIdx = idx < 0 ? 0 : (idx + 1) % rls.length;
        const target = rls[nextIdx];
        this.callbacks.onSwitchSpectateTarget(target.id);
        const badge = playerBadgeText(target.ai);
        this._showToast(`🤖 ${target.name} [${badge.text}] (${nextIdx + 1}/${rls.length})`);
        return true;
    }

    private _updateSpectateButtonLabels() {
        const g = this._getActiveOrSelectedGame();
        const klBtn = document.getElementById("btn-spectate-kill-leader");
        const rlBtn = document.getElementById("btn-spectate-next-rl");
        if (!g || g.livingPlayers.length === 0) return;
        if (klBtn) {
            const kl = getKillLeader(g.livingPlayers);
            klBtn.textContent = kl ? `👑 Kill Leader (${kl.kills}K)` : "👑 Kill Leader";
        }
        if (rlBtn) {
            const rlCnt = g.livingPlayers.filter(isRlPlayer).length;
            rlBtn.textContent = rlCnt > 0 ? `🤖 Next RL Bot (${rlCnt})` : "🤖 Next RL Bot (0)";
        }
    }

    open(jumpToGameId?: string) {
        this.isOpen = true;
        this.selectedGameId = jumpToGameId || "";
        this.modalEl.classList.add("open");
        this.fetchLiveGames();
        if (this.pollTimer !== null) {
            window.clearInterval(this.pollTimer);
        }
        this.pollTimer = window.setInterval(() => {
            if (this.isOpen) this.fetchLiveGames();
        }, 650);
    }

    close() {
        this.isOpen = false;
        this.modalEl.classList.remove("open");
        this.tooltipEl.style.display = "none";
        if (this.pollTimer !== null) {
            window.clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }

    hideInGameOverlay() {
        this.hudEl.style.display = "none";
        this.overlayCanvas.style.display = "none";
    }

    private async fetchLiveGames(silent = false) {
        if (this.fetchBusy) return;
        this.fetchBusy = true;
        try {
            const resp = await fetch(api.resolveUrl("/api/live_games"), { cache: "no-store" });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const data = await resp.json();
            this.games = Array.isArray(data?.games) ? data.games : [];
            if (this.selectedGameId && !this.games.some((g) => g.gameId === this.selectedGameId)) {
                this.selectedGameId = "";
            }
            this._updateSpectateButtonLabels();
            if (this.isOpen) {
                this._renderModal();
            }
        } catch (err) {
            if (!silent && this.isOpen) {
                this.statusLineEl.textContent = `Không tải được danh sách trận: ${String(err)}`;
            }
        } finally {
            this.fetchBusy = false;
        }
    }

    private async _spectateSelected(gameId: string, player: LivePlayerEntry) {
        const activeGid = this.callbacks.getActiveSpectateGameId();
        if (this.callbacks.isCurrentlySpectating() && activeGid && activeGid === gameId) {
            this.callbacks.onSwitchSpectateTarget(player.id);
            this.close();
            this._showToast(`Đang xem ${player.name} (${player.kills}K)`);
            return;
        }
        const game = this.games.find((g) => g.gameId === gameId);
        const region = game?.region || "local";
        this.statusLineEl.textContent = `Đang kết nối spectate ${player.name}...`;
        try {
            const resp = await fetch(api.resolveUrl("/api/spectate_player"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ region, gameId, playerId: player.id }),
            });
            const data = await resp.json();
            if (data?.type === "success" && data?.res?.joinToken && data?.res?.urls?.length) {
                this.close();
                this.callbacks.onJoinSpectate(gameId, player.id, {
                    joinToken: data.res.joinToken,
                    urls: data.res.urls,
                });
            } else {
                this.statusLineEl.textContent = `Không thể spectate: ${data?.error || "unknown_error"}`;
            }
        } catch (err) {
            this.statusLineEl.textContent = `Lỗi kết nối spectate: ${String(err)}`;
        }
    }

    private _renderModal() {
        const backBtn = this.modalEl.querySelector<HTMLButtonElement>("#ls-btn-back")!;
        const leaderBtn = this.modalEl.querySelector<HTMLButtonElement>("#ls-btn-leader")!;
        const rlBtn = this.modalEl.querySelector<HTMLButtonElement>("#ls-btn-rl")!;
        const titleEl = this.modalEl.querySelector<HTMLHeadingElement>("#ls-title")!;
        if (!this.selectedGameId) {
            backBtn.style.display = "none";
            leaderBtn.style.display = "none";
            rlBtn.style.display = "none";
            titleEl.innerHTML = `Các trận đấu đang diễn ra<span class="ls-badge-live">ARENA</span>`;
            this.listViewEl.style.display = "block";
            this.mapViewEl.style.display = "none";
            this._renderGameList();
            const totalPlayers = this.games.reduce((acc, g) => acc + g.aliveCount, 0);
            this.statusLineEl.textContent = `${this.games.length} trận đang chạy · ${totalPlayers} người sống (tự cập nhật mỗi 0.65s)`;
        } else {
            backBtn.style.display = "inline-block";
            leaderBtn.style.display = "inline-block";
            rlBtn.style.display = "inline-block";
            const g = this.games.find((x) => x.gameId === this.selectedGameId);
            if (!g) {
                this.selectedGameId = "";
                this._renderModal();
                return;
            }
            const ml = MODE_LABELS[g.teamMode] || `${g.teamMode}p`;
            titleEl.innerHTML = `Bản đồ live: ${ml} (${escapeHtml(g.mapName)}) · #${escapeHtml(g.gameId.slice(0, 6))}<span class="ls-badge-live">${g.aliveCount} SỐNG</span>`;
            this.listViewEl.style.display = "none";
            this.mapViewEl.style.display = "block";
            this._renderLiveMap(g);
            this._renderSidebar(g);
            const hasDetail = !!g.mapLayout;
            this.statusLineEl.textContent = hasDetail
                ? `Bản đồ chi tiết (${g.mapLayout!.objects.length} công trình/vật thể) · Click chấm hoặc tên để Spectate ngay.`
                : `Chưa có dữ liệu địa hình chi tiết (khởi động lại local server để bật full map). Click chấm hoặc tên để Spectate.`;
        }
    }

    private _renderGameList() {
        if (this.games.length === 0) {
            this.listViewEl.innerHTML = `
                <div style="text-align:center;padding:44px 16px;color:#b2c9a3;">
                    <div style="font-size:19px;font-weight:800;color:#f1f8eb;margin-bottom:6px;">Chưa có trận đấu nào đang diễn ra</div>
                    <div>Hãy thả bot từ <b>AI_training Studio</b> hoặc bấm Play để tạo trận mới.</div>
                </div>
            `;
            return;
        }
        const html = this.games
            .map((g) => {
                const ml = MODE_LABELS[g.teamMode] || `${g.teamMode}p`;
                let rlCnt = 0;
                let norlCnt = 0;
                let otherCnt = 0;
                for (const p of g.livingPlayers) {
                    if (isRlPlayer(p)) rlCnt++;
                    else if (isNorlPlayer(p)) norlCnt++;
                    else otherCnt++;
                }
                const kl = getKillLeader(g.livingPlayers);
                return `
                    <div class="ls-game-card" data-gid="${escapeHtml(g.gameId)}">
                        <div class="ls-card-top">
                            <span class="ls-mode-pill">${escapeHtml(ml)} · ${escapeHtml(g.mapName)}</span>
                            <span style="color:#86efac;font-weight:800;">${g.aliveCount} sống</span>
                        </div>
                        <div class="ls-stat-row">
                            <span>Mã trận</span>
                            <span style="color:#f4faee;font-weight:700;">#${escapeHtml(g.gameId.slice(0, 8))}</span>
                        </div>
                        <div class="ls-stat-row">
                            <span>Thời gian</span>
                            <span>${fmtTime(g.timeRunning)}</span>
                        </div>
                        <div class="ls-stat-row">
                            <span>Kill Leader</span>
                            <span style="color:#fde047;font-weight:700;">${kl ? `${escapeHtml(kl.name)} (${kl.kills}K)` : "—"}</span>
                        </div>
                        <div class="ls-stat-row">
                            <span>Phân loại</span>
                            <span>
                                <b style="color:#67e8f9">${rlCnt} RL</b> ·
                                <b style="color:#93c5fd">${norlCnt} NORL</b> ·
                                <b style="color:#fde047">${otherCnt} Khác</b>
                            </span>
                        </div>
                    </div>
                `;
            })
            .join("");
        this.listViewEl.innerHTML = `<div class="ls-games-grid">${html}</div>`;
        this.listViewEl.querySelectorAll<HTMLDivElement>(".ls-game-card").forEach((el) => {
            el.addEventListener("click", () => {
                this.selectedGameId = el.dataset.gid || "";
                this._renderModal();
            });
        });
    }

    private _tracePoly(ctx: CanvasRenderingContext2D, pts: Vec2[] | undefined, mapH: number, scale: number) {
        if (!pts || pts.length < 3) return;
        ctx.moveTo(pts[0].x * scale, (mapH - pts[0].y) * scale);
        for (let i = 1; i < pts.length; i++) {
            ctx.lineTo(pts[i].x * scale, (mapH - pts[i].y) * scale);
        }
        ctx.closePath();
    }

    private _traceGroundPatch(
        ctx: CanvasRenderingContext2D,
        patch: GroundPatch,
        seed: number,
        mapH: number,
        scale: number,
    ) {
        const bound = patch.bound as Collider;
        if (!bound) return;
        const offset = math.max(patch.offsetDist, 0.001);
        const roughness = patch.roughness;
        const seededRand = util.seededRand(seed);

        if (bound.type === collider.Type.Aabb) {
            const width = bound.max.x - bound.min.x;
            const height = bound.max.y - bound.min.y;
            const divisionsX = Math.round((width * roughness) / offset);
            const divisionsY = Math.round((height * roughness) / offset);
            const pts = roughness > 0
                ? generateJaggedAabbPoints(bound, divisionsX, divisionsY, offset, seededRand)
                : [
                    { x: bound.min.x, y: bound.min.y },
                    { x: bound.max.x, y: bound.min.y },
                    { x: bound.max.x, y: bound.max.y },
                    { x: bound.min.x, y: bound.max.y },
                ];
            ctx.beginPath();
            this._tracePoly(ctx, pts, mapH, scale);
            ctx.fill();
        } else if (bound.type === collider.Type.Circle) {
            if (roughness > 0) {
                const divisions = Math.round((2 * Math.PI * bound.rad * roughness) / offset);
                const pts = generateJaggedCirclePoints(bound.pos, bound.rad, divisions, offset, seededRand);
                ctx.beginPath();
                this._tracePoly(ctx, pts, mapH, scale);
                ctx.fill();
            } else {
                ctx.beginPath();
                ctx.arc(bound.pos.x * scale, (mapH - bound.pos.y) * scale, bound.rad * scale, 0, Math.PI * 2);
                ctx.fill();
            }
        }
    }

    private _buildMapBgCache(g: LiveGameEntry, W: number, H: number): HTMLCanvasElement | null {
        const layout = g.mapLayout;
        if (!layout || !layout.width || !layout.height) return null;
        const key = `${g.gameId}:${layout.seed}:${W}`;
        if (this.mapBgCache && this.mapBgCache.key === key) {
            return this.mapBgCache.canvas;
        }

        const off = document.createElement("canvas");
        off.width = W;
        off.height = H;
        const ctx = off.getContext("2d");
        if (!ctx) return null;

        const mapW = layout.width;
        const mapH = layout.height;
        const scale = W / mapW;

        const mapDef = MapDefs[layout.mapName as keyof typeof MapDefs] || MapDefs.main;
        const colors = mapDef.biome.colors;

        // 1. Ocean background
        ctx.fillStyle = hexColor(colors.water, "#326885");
        ctx.fillRect(0, 0, W, H);

        try {
            const terrain = generateTerrain(
                mapW,
                mapH,
                layout.shoreInset,
                layout.grassInset,
                layout.rivers || [],
                layout.seed,
            );

            // 2. Sandy beach shore
            ctx.fillStyle = hexColor(colors.beach, "#cdb35b");
            ctx.beginPath();
            this._tracePoly(ctx, terrain.shore, mapH, scale);
            ctx.fill();

            // 3. Lush grass island interior
            ctx.fillStyle = hexColor(colors.grass, "#80af49");
            ctx.beginPath();
            this._tracePoly(ctx, terrain.grass, mapH, scale);
            ctx.fill();

            // 4. Order 0 ground patches
            const patches = layout.groundPatches || [];
            for (const patch of patches) {
                if (patch.order === 0 && patch.useAsMapShape) {
                    ctx.fillStyle = hexColor(patch.color, "#80af49");
                    this._traceGroundPatch(ctx, patch, layout.seed, mapH, scale);
                }
            }

            // 5. Rivers & lakes (muddy bank then water)
            for (const river of terrain.rivers) {
                ctx.fillStyle = hexColor(river.looped ? (colors.lakeRiverbank ?? colors.riverbank) : colors.riverbank, "#905e26");
                ctx.beginPath();
                this._tracePoly(ctx, river.shorePoly, mapH, scale);
                ctx.fill();
            }
            for (const river of terrain.rivers) {
                ctx.fillStyle = hexColor(river.looped ? (colors.lakeWater ?? colors.water) : colors.water, "#326885");
                ctx.beginPath();
                this._tracePoly(ctx, river.waterPoly, mapH, scale);
                ctx.fill();
            }

            // 6. Subtle Survev grid
            const gridSize = GameConfig.map.gridSize || 16;
            ctx.strokeStyle = "rgba(0, 0, 0, 0.13)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let x = 0; x <= mapW; x += gridSize) {
                const cx = x * scale;
                ctx.moveTo(cx, 0);
                ctx.lineTo(cx, H);
            }
            for (let y = 0; y <= mapH; y += gridSize) {
                const cy = (mapH - y) * scale;
                ctx.moveTo(0, cy);
                ctx.lineTo(W, cy);
            }
            ctx.stroke();

            // 7. Order 1 ground patches
            for (const patch of patches) {
                if (patch.order === 1 && patch.useAsMapShape) {
                    ctx.fillStyle = hexColor(patch.color, "#80af49");
                    this._traceGroundPatch(ctx, patch, layout.seed, mapH, scale);
                }
            }

            // 8. Map objects (buildings, roofs, bridges, trees, rocks, bushes, crates) sorted by zIdx
            const renders: Array<{
                obj: LiveMapLayout["objects"][number];
                zIdx: number;
                shapes: Array<{ scale?: number; color: number; collider: Collider }>;
            }> = [];

            for (const obj of layout.objects || []) {
                let def: ObstacleDef | BuildingDef | undefined;
                try {
                    def = MapObjectDefs.typeToDef(obj.type) as ObstacleDef | BuildingDef;
                } catch (_) {
                    continue;
                }
                if (!def || !def.map) continue;
                const zIdx = def.type === "building" ? 750 + (def.zIdx || 0) : (def.img?.zIdx || 0);
                let shapes: Array<{ scale?: number; color: number; collider: Collider }> = [];
                if ("shapes" in def.map && def.map.shapes) {
                    shapes = def.map.shapes;
                } else {
                    const col = def.type === "obstacle"
                        ? def.collision
                        : (def.ceiling?.zoomRegions?.length > 0 && def.ceiling.zoomRegions[0].zoomIn
                            ? def.ceiling.zoomRegions[0].zoomIn
                            : mapHelpers.getBoundingCollider(obj.type));
                    if (col) {
                        shapes.push({
                            collider: collider.copy(col),
                            scale: def.map.scale || 1,
                            color: def.map.color!,
                        });
                    }
                }
                if (shapes.length > 0) {
                    renders.push({ obj, zIdx, shapes });
                }
            }
            renders.sort((a, b) => a.zIdx - b.zIdx);

            for (const r of renders) {
                const { obj } = r;
                const rad = math.oriToRad(obj.ori);
                for (const sh of r.shapes) {
                    const col = collider.transform(sh.collider, obj.pos, rad, obj.scale);
                    const s = sh.scale !== undefined ? sh.scale : 1;
                    ctx.fillStyle = hexColor(sh.color, "#666666");
                    if (col.type === collider.Type.Circle) {
                        ctx.beginPath();
                        ctx.arc(
                            col.pos.x * scale,
                            (mapH - col.pos.y) * scale,
                            Math.max(1.1, col.rad * s * scale),
                            0,
                            Math.PI * 2,
                        );
                        ctx.fill();
                    } else if (col.type === collider.Type.Aabb) {
                        const half = v2.mul(v2.sub(col.max, col.min), 0.5);
                        const mid = v2.add(col.min, half);
                        const hs = v2.mul(half, s);
                        ctx.fillRect(
                            (mid.x - hs.x) * scale,
                            (mapH - (mid.y + hs.y)) * scale,
                            Math.max(1.2, hs.x * 2 * scale),
                            Math.max(1.2, hs.y * 2 * scale),
                        );
                    }
                }
            }

            // 9. Border frame
            ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
            ctx.lineWidth = 2;
            ctx.strokeRect(1, 1, W - 2, H - 2);

            // 10. Landmark place names (just like pressing M in Survev!)
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.font = "800 13px 'Roboto Condensed', system-ui, sans-serif";
            for (const place of layout.places || []) {
                if (!place.name) continue;
                const px = place.pos.x * mapW * scale;
                const py = (1 - place.pos.y) * mapH * scale;
                ctx.lineWidth = 3.5;
                ctx.strokeStyle = "rgba(18, 28, 14, 0.78)";
                ctx.strokeText(place.name.toUpperCase(), px, py);
                ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
                ctx.fillText(place.name.toUpperCase(), px, py);
            }
        } catch (_) {
            return null;
        }

        this.mapBgCache = { key, canvas: off };
        return off;
    }

    private _renderLiveMap(g: LiveGameEntry) {
        const ctx = this.mapCtx;
        const W = this.mapCanvas.width;
        const H = this.mapCanvas.height;
        const mapW = Math.max(100, g.mapWidth || g.mapLayout?.width || 720);
        const mapH = Math.max(100, g.mapHeight || g.mapLayout?.height || 720);

        const toCanvas = (x: number, y: number) => ({
            cx: (x / mapW) * W,
            cy: H - (y / mapH) * H,
        });

        const bg = this._buildMapBgCache(g, W, H);
        if (bg) {
            ctx.drawImage(bg, 0, 0, W, H);
        } else {
            // Clean fallback when server hasn't sent mapLayout yet
            ctx.fillStyle = "#326885";
            ctx.fillRect(0, 0, W, H);
            const pad = 22;
            ctx.fillStyle = "#cdb35b";
            ctx.fillRect(pad - 6, pad - 6, W - (pad - 6) * 2, H - (pad - 6) * 2);
            ctx.fillStyle = "#80af49";
            ctx.fillRect(pad, pad, W - pad * 2, H - pad * 2);
            ctx.strokeStyle = "rgba(0,0,0,0.14)";
            ctx.lineWidth = 1;
            const step = W / 8;
            for (let i = 1; i < 8; i++) {
                ctx.beginPath();
                ctx.moveTo(i * step, 0);
                ctx.lineTo(i * step, H);
                ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(0, i * step);
                ctx.lineTo(W, i * step);
                ctx.stroke();
            }
        }

        // Red gas overlay outside current circle
        if (g.gas && g.gas.mode !== 0 && g.gas.currentRad > 0) {
            const gc = toCanvas(g.gas.currentPos.x, g.gas.currentPos.y);
            const gr = (g.gas.currentRad / mapW) * W;
            ctx.save();
            ctx.fillStyle = "rgba(220, 38, 38, 0.30)";
            ctx.beginPath();
            ctx.rect(0, 0, W, H);
            ctx.arc(gc.cx, gc.cy, gr, 0, Math.PI * 2, true);
            ctx.fill("evenodd");
            ctx.strokeStyle = "rgba(255, 100, 100, 0.92)";
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.arc(gc.cx, gc.cy, gr, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }

        // Next safe circle
        if (g.gas && g.gas.mode !== 0 && g.gas.radNew > 0) {
            const sc = toCanvas(g.gas.posNew.x, g.gas.posNew.y);
            const sr = (g.gas.radNew / mapW) * W;
            ctx.save();
            ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
            ctx.setLineDash([7, 5]);
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(sc.cx, sc.cy, sr, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }

        // Draw RL target vectors/arrows on the overview map
        for (const p of g.livingPlayers) {
            const ai = p.ai;
            if (!isRlPlayer(p)) continue;
            const a = toCanvas(p.pos.x, p.pos.y);

            const v4 = ai?.rlV4;
            if (v4) {
                const { isDirect, dx, dy } = resolveV4Fields(v4);
                const tgt = v4.target || (!isDirect && ai?.goalPos ? { x: ai.goalPos.x, y: ai.goalPos.y } : null);
                if (!isDirect && tgt && typeof tgt.x === "number" && typeof tgt.y === "number") {
                    const b = toCanvas(tgt.x, tgt.y);
                    ctx.save();
                    ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
                    ctx.setLineDash([3, 3]);
                    ctx.lineWidth = 1.3;
                    ctx.beginPath();
                    ctx.moveTo(a.cx, a.cy);
                    ctx.lineTo(b.cx, b.cy);
                    ctx.stroke();
                    ctx.restore();
                } else if (isDirect) {
                    const mag = Math.hypot(dx, dy);
                    if (mag > 0.1) {
                        const len = 18;
                        ctx.save();
                        ctx.strokeStyle = "#22d3ee";
                        ctx.lineWidth = 1.6;
                        ctx.beginPath();
                        ctx.moveTo(a.cx, a.cy);
                        ctx.lineTo(a.cx + (dx / mag) * len, a.cy - (dy / mag) * len);
                        ctx.stroke();
                        ctx.restore();
                    }
                }
                continue;
            }

            const gp = ai?.goalPos;
            if (gp && (ai?.rlV3?.cmd || 0) !== 0) {
                const b = toCanvas(gp.x, gp.y);
                ctx.save();
                ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
                ctx.setLineDash([3, 3]);
                ctx.lineWidth = 1.1;
                ctx.beginPath();
                ctx.moveTo(a.cx, a.cy);
                ctx.lineTo(b.cx, b.cy);
                ctx.stroke();
                ctx.restore();
            }
        }

        // Draw player dots
        this.dotScreenPositions = [];
        const activePid = this.callbacks.getActiveSpectatePlayerId();
        const kl = getKillLeader(g.livingPlayers);
        for (const p of g.livingPlayers) {
            const pt = toCanvas(p.pos.x, p.pos.y);
            const col = dotColor(p);
            const isHovered = this.hoveredPlayer && this.hoveredPlayer.id === p.id;
            const isActive = activePid > 0 && activePid === p.id && this.callbacks.getActiveSpectateGameId() === g.gameId;
            const isKl = kl && kl.id === p.id && p.kills > 0;
            const r = isHovered ? 8.5 : (isActive ? 8 : (isKl ? 7 : 6));

            if (isActive || isHovered || isKl) {
                ctx.beginPath();
                ctx.arc(pt.cx, pt.cy, r + 4, 0, Math.PI * 2);
                ctx.strokeStyle = isActive ? "#ffffff" : (isKl ? "#fde047" : "#a3e635");
                ctx.lineWidth = isActive ? 2.6 : 2;
                ctx.stroke();
            }

            ctx.beginPath();
            ctx.arc(pt.cx, pt.cy, r, 0, Math.PI * 2);
            ctx.fillStyle = col;
            ctx.fill();
            ctx.strokeStyle = "#0e1a0c";
            ctx.lineWidth = 1.8;
            ctx.stroke();

            if (isKl) {
                ctx.font = "bold 11px sans-serif";
                ctx.textAlign = "center";
                ctx.fillText("👑", pt.cx, pt.cy - r - 6);
            }

            this.dotScreenPositions.push({ x: pt.cx, y: pt.cy, r: 12, player: p });
        }
    }

    private _renderSidebar(g: LiveGameEntry) {
        const sb = this.modalEl.querySelector<HTMLDivElement>("#ls-player-sidebar")!;
        const activePid = this.callbacks.getActiveSpectatePlayerId();
        const activeGid = this.callbacks.getActiveSpectateGameId();
        const kl = getKillLeader(g.livingPlayers);

        let list = [...g.livingPlayers];
        if (this.sidebarFilter === "rl") {
            list = list.filter(isRlPlayer);
        } else if (this.sidebarFilter === "norl") {
            list = list.filter(isNorlPlayer);
        }

        list.sort((a, b) => {
            if (this.sidebarFilter === "kills") {
                if (b.kills !== a.kills) return b.kills - a.kills;
                return b.health - a.health;
            }
            const ar = isRlPlayer(a) ? 0 : 1;
            const br = isRlPlayer(b) ? 0 : 1;
            if (ar !== br) return ar - br;
            if (b.kills !== a.kills) return b.kills - a.kills;
            return a.name.localeCompare(b.name);
        });

        if (list.length === 0) {
            sb.innerHTML = `<div style="text-align:center;padding:24px 8px;color:#9db68c;font-size:13px;">Không có người chơi phù hợp bộ lọc.</div>`;
            return;
        }

        sb.innerHTML = list
            .map((p) => {
                const col = dotColor(p);
                const badge = playerBadgeText(p.ai);
                const goalStr = describeRlCmd(p.ai);
                const isAct = activeGid === g.gameId && activePid === p.id;
                const isKl = kl && kl.id === p.id && p.kills > 0;
                const hpPct = Math.max(0, Math.min(100, p.health));
                const hpCol = hpPct < 35 ? "#ef4444" : (hpPct < 65 ? "#f59e0b" : "#6cc946");
                return `
                    <div class="ls-player-row${isAct ? " active" : ""}" data-pid="${p.id}">
                        <span class="ls-dot" style="background:${col}"></span>
                        <div style="flex:1;min-width:0;">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                                <span style="font-weight:800;color:#f4faee;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${isKl ? "👑 " : ""}${escapeHtml(p.name)}</span>
                                <span style="color:#b7d9a1;font-size:10.5px;font-weight:700;white-space:nowrap;">${escapeHtml(badge.text)}</span>
                            </div>
                            <div style="font-size:11.5px;color:#c2d7b4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px;">
                                <b>${p.kills}K</b> · ${escapeHtml(p.weapon)}${goalStr ? ` · ${escapeHtml(goalStr)}` : ""}
                            </div>
                            <div class="ls-hp-track"><div class="ls-hp-fill" style="width:${hpPct}%;background:${hpCol};"></div></div>
                        </div>
                    </div>
                `;
            })
            .join("");
        sb.querySelectorAll<HTMLDivElement>(".ls-player-row").forEach((el) => {
            el.addEventListener("click", () => {
                const pid = Number(el.dataset.pid || 0);
                const p = g.livingPlayers.find((x) => x.id === pid);
                if (p) this._spectateSelected(g.gameId, p);
            });
        });
    }

    private async _pollTelemetryIfNeeded() {
        const now = performance.now();
        if (this.telemetryBusy || now - this.lastTelemetryFetchAt < 350) return;
        this.telemetryBusy = true;
        this.lastTelemetryFetchAt = now;
        try {
            const resp = await fetch(api.resolveUrl("/api/ai_telemetry"), { cache: "no-store" });
            if (!resp.ok) return;
            const data = await resp.json();
            this.telemetryByPid.clear();
            this.telemetryByName.clear();
            if (data?.byPid && typeof data.byPid === "object") {
                for (const [k, v] of Object.entries(data.byPid)) {
                    this.telemetryByPid.set(Number(k), v as AiTelemetryRecord);
                }
            }
            if (data?.byName && typeof data.byName === "object") {
                for (const [name, list] of Object.entries(data.byName)) {
                    this.telemetryByName.set(name, list as AiTelemetryRecord[]);
                }
            }
        } catch (_) {
            // ignore transient network errors
        } finally {
            this.telemetryBusy = false;
        }
    }

    private _resolveAiForActive(game: Game): AiTelemetryRecord | null {
        const activeId = game.m_activeId;
        const exact = this.telemetryByPid.get(activeId);
        if (exact) return exact;
        const p = game.m_activePlayer;
        if (!p) return null;
        const name = game.m_playerBarn.getPlayerName(activeId, game.m_localId, false);
        const list = this.telemetryByName.get(name);
        if (!list || list.length === 0) return null;
        let best: AiTelemetryRecord | null = null;
        let bestDist = 45;
        for (const rec of list) {
            if (rec.pos && p.m_pos) {
                const d = Math.hypot(rec.pos.x - p.m_pos.x, rec.pos.y - p.m_pos.y);
                if (d < bestDist) {
                    bestDist = d;
                    best = rec;
                }
            } else if (!best) {
                best = rec;
            }
        }
        return best;
    }

    private _drawArrow(
        ctx: CanvasRenderingContext2D,
        sx: number,
        sy: number,
        ex: number,
        ey: number,
        color: string,
        label: string,
    ) {
        const ang = Math.atan2(ey - sy, ex - sx);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 3.5;
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        const head = 11;
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - head * Math.cos(ang - 0.45), ey - head * Math.sin(ang - 0.45));
        ctx.lineTo(ex - head * Math.cos(ang + 0.45), ey - head * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();

        ctx.shadowBlur = 0;
        ctx.font = "bold 12px 'Roboto Condensed', sans-serif";
        const tw = ctx.measureText(label).width + 12;
        ctx.fillStyle = "rgba(18, 30, 15, 0.9)";
        ctx.fillRect(ex - tw / 2, ey - 28, tw, 19);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.strokeRect(ex - tw / 2, ey - 28, tw, 19);
        ctx.fillStyle = "#f4faee";
        ctx.fillText(label, ex - tw / 2 + 6, ey - 14);
        ctx.restore();
    }

    private _drawTargetLine(
        ctx: CanvasRenderingContext2D,
        sx: number,
        sy: number,
        tx: number,
        ty: number,
        color: string,
        label: string,
        viaScr?: { x: number; y: number } | null,
    ) {
        const pulse = 12 + Math.sin(performance.now() * 0.009) * 4;
        ctx.save();
        if (viaScr) {
            // Leg 1: Solid bright segment from bot -> actual A* / Off-Mesh Link next waypoint
            ctx.strokeStyle = "#38f8c4";
            ctx.lineWidth = 3.0;
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(viaScr.x, viaScr.y);
            ctx.stroke();

            // Waypoint node marker
            ctx.fillStyle = "#38f8c4";
            ctx.beginPath();
            ctx.arc(viaScr.x, viaScr.y, 4.2, 0, Math.PI * 2);
            ctx.fill();

            // Leg 2: Dashed segment from next waypoint -> final goal target
            ctx.strokeStyle = color;
            ctx.lineWidth = 2.2;
            ctx.setLineDash([7, 6]);
            ctx.beginPath();
            ctx.moveTo(viaScr.x, viaScr.y);
            ctx.lineTo(tx, ty);
            ctx.stroke();
        } else {
            ctx.strokeStyle = color;
            ctx.lineWidth = 2.6;
            ctx.setLineDash([8, 6]);
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(tx, ty);
            ctx.stroke();
        }

        ctx.setLineDash([]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(tx, ty, pulse, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(tx, ty, 4, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();

        ctx.font = "bold 12px 'Roboto Condensed', sans-serif";
        const tw = ctx.measureText(label).width + 12;
        ctx.fillStyle = "rgba(18, 30, 15, 0.9)";
        ctx.fillRect(tx - tw / 2, ty - pulse - 23, tw, 19);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.strokeRect(tx - tw / 2, ty - pulse - 23, tw, 19);
        ctx.fillStyle = "#f4faee";
        ctx.fillText(label, tx - tw / 2 + 6, ty - pulse - 9);
        ctx.restore();
    }

    updateInGame(game: Game) {
        if (!game.m_spectating || !game.m_activePlayer) {
            this.hideInGameOverlay();
            return;
        }

        // Hook full-map prev/next cycling onto UiManager once per Game instance
        if (game.m_uiManager && !game.m_uiManager.onSpectateNext) {
            game.m_uiManager.onSpectateNext = () => this.spectateStep(1);
            game.m_uiManager.onSpectatePrev = () => this.spectateStep(-1);
        }

        // Keep live game list fresh while spectating (for Kill Leader / Next RL / Next / Prev)
        const now = performance.now();
        if (!this.isOpen && now - this.lastBgPollAt > 1500) {
            this.lastBgPollAt = now;
            this.fetchLiveGames(true);
        }

        this._pollTelemetryIfNeeded();

        const p = game.m_activePlayer;
        const name = game.m_playerBarn.getPlayerName(game.m_activeId, game.m_localId, false);
        const ai = this._resolveAiForActive(game);
        const badge = playerBadgeText(ai);
        const isV4 = !!ai?.rlV4;
        const isRl = isV4 || isRlType(ai?.botType);
        const isNorl = !isRl && !!ai;

        // Update HUD Card
        this.hudEl.style.display = "block";
        const clsList = [];
        if (ai?.rlV4?.bcRecord) clsList.push("bc");
        else if (isNorl) clsList.push("norl");
        else if (!ai) clsList.push("human");
        if (this.hudCollapsed) clsList.push("collapsed");
        this.hudEl.className = clsList.join(" ");

        let bodyHtml = "";
        if (ai && isV4 && ai.rlV4) {
            const v4 = ai.rlV4;
            const { healLabel, safety } = resolveV4Fields(v4);
            const cmdDesc = describeRlCmd(ai);
            const cmdCls = v4.bcRecord ? "ai-hud-cmd bc" : "ai-hud-cmd";
            const rewardVal = typeof v4.episodeReward === "number" ? v4.episodeReward : (ai.rlReward ?? 0);
            const rewardCls = rewardVal > 0 ? "pos" : (rewardVal < 0 ? "neg" : "");
            const safetyText = safety || "OK";
            const inBunker = v4.inBunker ?? p.layer > 0;
            const combatCell = v4.combatName
                ? `<div class="ai-hud-cell"><span>Chiến đấu</span><b class="${v4.combatMode === "frag" ? "warn" : ""}">${escapeHtml(v4.combatName)}${v4.fragCooking ? " 🔥" : ""}</b></div>`
                : `<div class="ai-hud-cell"><span>Safety</span><b class="${safetyText !== "OK" ? "warn" : ""}">${escapeHtml(safetyText)}</b></div>`;
            bodyHtml = `
                <div class="${cmdCls}">${escapeHtml(cmdDesc)}</div>
                <div class="ai-hud-grid">
                    <div class="ai-hud-cell"><span>Trạng thái</span><b>${escapeHtml(ai.mode || v4.mode || "IDLE")}</b></div>
                    <div class="ai-hud-cell"><span>Heal</span><b class="${healLabel !== "KEEP" ? "warn" : ""}">${escapeHtml(healLabel)}</b></div>
                    <div class="ai-hud-cell"><span>Vị trí</span><b>${inBunker ? "Trong hầm" : "Mặt đất"}</b></div>
                    ${combatCell}
                    <div class="ai-hud-cell"><span>Reward</span><b class="${rewardCls}">${rewardVal >= 0 ? "+" : ""}${rewardVal.toFixed(2)}</b></div>
                    <div class="ai-hud-cell"><span>Vũ khí · Kills</span><b>${escapeHtml(ai.weapon)} · ${ai.kills}K</b></div>
                </div>
            `;
        } else if (ai && isRl && ai.rlV3) {
            const v3 = ai.rlV3;
            const cmdName = v3.cmdName || "MOVE";
            const cmdDesc = cmdName === "MOVE"
                ? `MOVE (${(v3.moveDx ?? 0).toFixed(2)}, ${(v3.moveDy ?? 0).toFixed(2)})`
                : `${cmdName}${ai.goal ? ` → ${ai.goal}` : ""}`;
            const rewardVal = ai.rlReward ?? 0;
            bodyHtml = `
                <div class="ai-hud-cmd">${escapeHtml(cmdDesc)}</div>
                <div class="ai-hud-grid">
                    <div class="ai-hud-cell"><span>Trạng thái</span><b>${escapeHtml(ai.mode)}</b></div>
                    <div class="ai-hud-cell"><span>Heal</span><b>${escapeHtml(v3.healName || "AUTO")}</b></div>
                    <div class="ai-hud-cell"><span>Vị trí</span><b>${v3.inBunker ? "Trong hầm" : "Mặt đất"}</b></div>
                    <div class="ai-hud-cell"><span>Reward</span><b>${rewardVal >= 0 ? "+" : ""}${rewardVal.toFixed(2)}</b></div>
                    <div class="ai-hud-cell" style="grid-column:1 / -1;"><span>Vũ khí · Kills</span><b>${escapeHtml(ai.weapon)} · ${ai.kills}K</b></div>
                </div>
            `;
        } else if (ai) {
            bodyHtml = `
                <div class="ai-hud-cmd norl">${escapeHtml(ai.mode)}${ai.goal ? ` → ${escapeHtml(ai.goal)}` : ""}</div>
                <div class="ai-hud-grid">
                    <div class="ai-hud-cell"><span>Vũ khí · Kills</span><b>${escapeHtml(ai.weapon)} · ${ai.kills}K</b></div>
                    <div class="ai-hud-cell"><span>Vị trí</span><b>${p.layer > 0 ? "Trong hầm" : "Mặt đất"}</b></div>
                </div>
            `;
        } else {
            bodyHtml = `<div class="ai-hud-grid"><div class="ai-hud-cell" style="grid-column:1 / -1;"><span>Telemetry</span><b style="color:#a9bf99;">Không phải bot báo cáo</b></div></div>`;
        }

        this.hudEl.innerHTML = `
            <div class="ai-hud-title">
                <span class="ai-hud-name">${escapeHtml(name)}</span>
                <span class="ai-hud-badge ${badge.cls}">${escapeHtml(badge.text)}</span>
                <button type="button" class="ai-hud-toggle" id="ai-hud-collapse-btn" title="Thu gọn / Mở rộng">${this.hudCollapsed ? "+" : "−"}</button>
            </div>
            <div class="ai-hud-body">${bodyHtml}</div>
        `;
        const toggleBtn = this.hudEl.querySelector("#ai-hud-collapse-btn");
        if (toggleBtn && !this.hudToggleBound) {
            this.hudToggleBound = true;
            this.hudEl.addEventListener("click", (e) => {
                const target = e.target as HTMLElement;
                if (target && target.id === "ai-hud-collapse-btn") {
                    e.stopPropagation();
                    this.hudCollapsed = !this.hudCollapsed;
                }
            });
        }

        // Draw RL visual target overlay on full-screen transparent canvas
        const w = window.innerWidth;
        const h = window.innerHeight;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (this.overlayCanvas.width !== Math.round(w * dpr) || this.overlayCanvas.height !== Math.round(h * dpr)) {
            this.overlayCanvas.width = Math.round(w * dpr);
            this.overlayCanvas.height = Math.round(h * dpr);
        }
        this.overlayCanvas.style.display = "block";
        const ctx = this.overlayCtx;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        if (!ai || !isRl) return;

        const botScr = game.m_camera.m_pointToScreen(p.m_pos);

        // RL V4 overlay
        if (ai.rlV4) {
            const v4 = ai.rlV4;
            if (v4.bcRecord) return;
            const { isDirect, optKind, actionLabel, dx, dy } = resolveV4Fields(v4);
            const tgt = v4.target || (!isDirect && ai.goalPos ? { x: ai.goalPos.x, y: ai.goalPos.y, label: v4.label || ai.goal } : null);
            if (!isDirect && tgt && typeof tgt.x === "number" && typeof tgt.y === "number") {
                const tgtScr = game.m_camera.m_pointToScreen({ x: tgt.x, y: tgt.y });
                let viaScr: { x: number; y: number } | null = null;
                if (
                    v4.navNextWp &&
                    typeof v4.navNextWp.x === "number" &&
                    typeof v4.navNextWp.y === "number"
                ) {
                    const dWpToTgt = Math.hypot(v4.navNextWp.x - tgt.x, v4.navNextWp.y - tgt.y);
                    const dWpToBot = Math.hypot(v4.navNextWp.x - p.m_pos.x, v4.navNextWp.y - p.m_pos.y);
                    if (dWpToTgt > 1.5 && dWpToBot > 0.8) {
                        viaScr = game.m_camera.m_pointToScreen({ x: v4.navNextWp.x, y: v4.navNextWp.y });
                    }
                }
                const tag = optKind || actionLabel;
                const col = tag.includes("MELEE")
                    ? "#fb7185"
                    : (tag.includes("LOOT")
                        ? "#34d399"
                        : (tag.includes("BREAK") || tag.includes("PUZZLE")
                            ? "#fbbf24"
                            : (tag.includes("COVER")
                                ? "#38bdf8"
                                : (tag.includes("EXIT") ? "#f472b6" : (tag.includes("SAFE") || tag.includes("ROTATE") ? "#fb923c" : "#60a5fa")))));
                const verPrefix = ai.botType && ai.botType.includes("V5") ? "V5" : "V4";
                const lbl = `${verPrefix} ${actionLabel}${(tgt as any).label ? ` · ${(tgt as any).label}` : ""}`;
                this._drawTargetLine(ctx, botScr.x, botScr.y, tgtScr.x, tgtScr.y, col, lbl, viaScr);
                return;
            }
            if (isDirect) {
                const mag = Math.hypot(dx, dy);
                if (mag >= 0.08) {
                    const arrowWorldLen = Math.min(18, 6 + mag * 12);
                    const endScr = game.m_camera.m_pointToScreen({
                        x: p.m_pos.x + (dx / mag) * arrowWorldLen,
                        y: p.m_pos.y + (dy / mag) * arrowWorldLen,
                    });
                    const deg = (typeof v4.moveAngleDeg === "number" && v4.moveAngleDeg >= 0)
                        ? v4.moveAngleDeg
                        : moveDirToDeg(v4.moveDir, { dx, dy });
                    const lbl = deg !== null ? `V4 DIRECT · ${deg}°` : "V4 DIRECT";
                    this._drawArrow(ctx, botScr.x, botScr.y, endScr.x, endScr.y, "#22d3ee", lbl);
                }
            }
            return;
        }

        // Legacy RL V3 overlay
        if (!ai.rlV3) return;
        const v3 = ai.rlV3;
        const cmdName = v3.cmdName || "MOVE";
        if (cmdName === "MOVE") {
            const dx = v3.moveDx || 0;
            const dy = v3.moveDy || 0;
            const mag = Math.hypot(dx, dy);
            if (mag >= 0.08) {
                const arrowWorldLen = Math.min(18, 6 + mag * 12);
                const endScr = game.m_camera.m_pointToScreen({
                    x: p.m_pos.x + (dx / mag) * arrowWorldLen,
                    y: p.m_pos.y + (dy / mag) * arrowWorldLen,
                });
                this._drawArrow(
                    ctx,
                    botScr.x,
                    botScr.y,
                    endScr.x,
                    endScr.y,
                    "#22d3ee",
                    `RL MOVE (${dx.toFixed(2)}, ${dy.toFixed(2)})`,
                );
            }
        } else if (ai.goalPos) {
            const tgtScr = game.m_camera.m_pointToScreen(ai.goalPos);
            const col = cmdName.startsWith("LOOT")
                ? "#34d399"
                : (cmdName.startsWith("BREAK") ? "#fbbf24" : (cmdName === "EXIT" ? "#f472b6" : "#38bdf8"));
            this._drawTargetLine(
                ctx,
                botScr.x,
                botScr.y,
                tgtScr.x,
                tgtScr.y,
                col,
                `${cmdName}${ai.goal ? ` · ${ai.goal}` : ""}`,
            );
        }
    }
}
