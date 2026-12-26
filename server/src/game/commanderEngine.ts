import { GameConfig } from "../../../shared/gameConfig.ts";
import { coldet } from "../../../shared/utils/coldet.ts";
import { collider } from "../../../shared/utils/collider.ts";
import { math } from "../../../shared/utils/math.ts";
import { v2, type Vec2 } from "../../../shared/utils/v2.ts";
import type { CommanderActionPrivateBody } from "../utils/types.ts";
import type { Game } from "./game.ts";
import type {
    CommanderGameState,
    DeploymentZoneData,
    GameData,
    LiveMapLayout,
    LivePlayerData,
} from "./ipcTypes.ts";

export const COMMANDER_DEPLOY_DURATION_SEC = 120;
export const COMMANDER_READY_COUNTDOWN_SEC = 5.0;
export const COMMANDER_VISION_SCALE = 1.35;
export const COMMANDER_SHOT_REVEAL_SEC = 1.8;

const SCOPE_ZOOM_FALLBACK: Record<string, number> = {
    "1xscope": 28,
    "2xscope": 36,
    "4xscope": 48,
    "8xscope": 68,
    "15xscope": 104,
};

export function computePlayerVisionRad(zoom?: number, scope?: string): number {
    const baseZoom = (typeof zoom === "number" && zoom > 0)
        ? zoom
        : (SCOPE_ZOOM_FALLBACK[scope || "1xscope"] ?? 28);
    return Math.round(baseZoom * COMMANDER_VISION_SCALE * 10) / 10;
}

export function computeDeploymentZones(
    map: { width: number; height: number; shoreInset: number; factionModeSplitOri: 0 | 1 },
    factionCount: number,
): DeploymentZoneData[] {
    const count = math.clamp(Math.floor(factionCount || 2), 2, 5);
    const pad = (map.shoreInset || 16) + 18;
    const usableAabb = collider.createAabb(
        v2.create(pad, pad),
        v2.create(map.width - pad, map.height - pad),
    );
    const mapCenter = v2.create(map.width * 0.5, map.height * 0.5);
    const zones: DeploymentZoneData[] = [];

    if (count === 2) {
        const rad = math.oriToRad(map.factionModeSplitOri ^ 1);
        const vec = v2.create(Math.cos(rad), Math.sin(rad));
        const slices = coldet.divideAabb(usableAabb, vec, 10);

        const unionAabb = (a: { min: Vec2; max: Vec2 }, b: { min: Vec2; max: Vec2 }) => ({
            min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y) },
            max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y) },
        });

        const z1Box = unionAabb(unionAabb(slices[0], slices[1]), slices[2]);
        const z2Box = unionAabb(unionAabb(slices[7], slices[8]), slices[9]);

        const z1Center = v2.create((z1Box.min.x + z1Box.max.x) * 0.5, (z1Box.min.y + z1Box.max.y) * 0.5);
        const z2Center = v2.create((z2Box.min.x + z2Box.max.x) * 0.5, (z2Box.min.y + z2Box.max.y) * 0.5);

        zones.push({
            factionId: 1,
            shape: "aabb",
            min: z1Box.min,
            max: z1Box.max,
            forwardDir: v2.normalizeSafe(v2.sub(mapCenter, z1Center), { x: 1, y: 0 }),
        });
        zones.push({
            factionId: 2,
            shape: "aabb",
            min: z2Box.min,
            max: z2Box.max,
            forwardDir: v2.normalizeSafe(v2.sub(mapCenter, z2Center), { x: -1, y: 0 }),
        });
        return zones;
    }

    const usableRad = Math.min(map.width, map.height) * 0.5 - pad;
    const sectorRad = Math.max(40, usableRad * 0.24);
    for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
        const center = v2.create(
            math.clamp(mapCenter.x + Math.cos(angle) * usableRad * 0.70, pad + 20, map.width - pad - 20),
            math.clamp(mapCenter.y + Math.sin(angle) * usableRad * 0.70, pad + 20, map.height - pad - 20),
        );
        zones.push({
            factionId: i + 1,
            shape: "circle",
            center,
            rad: sectorRad,
            forwardDir: v2.normalizeSafe(v2.sub(mapCenter, center), { x: 0, y: 1 }),
        });
    }
    return zones;
}

export function clampPosToZone(pos: Vec2, zone: DeploymentZoneData): Vec2 {
    if (zone.shape === "aabb" && zone.min && zone.max) {
        return {
            x: math.clamp(pos.x, zone.min.x + 2, zone.max.x - 2),
            y: math.clamp(pos.y, zone.min.y + 2, zone.max.y - 2),
        };
    }
    if (zone.shape === "circle" && zone.center && zone.rad) {
        const dx = pos.x - zone.center.x;
        const dy = pos.y - zone.center.y;
        const d = Math.hypot(dx, dy);
        const maxR = Math.max(4, zone.rad - 2);
        if (d <= maxR) return { x: pos.x, y: pos.y };
        const s = maxR / Math.max(1e-5, d);
        return {
            x: zone.center.x + dx * s,
            y: zone.center.y + dy * s,
        };
    }
    return { x: pos.x, y: pos.y };
}

export function isPosInZone(pos: Vec2, zone: DeploymentZoneData, margin = 0): boolean {
    if (zone.shape === "aabb" && zone.min && zone.max) {
        return (
            pos.x >= zone.min.x - margin
            && pos.x <= zone.max.x + margin
            && pos.y >= zone.min.y - margin
            && pos.y <= zone.max.y + margin
        );
    }
    if (zone.shape === "circle" && zone.center && zone.rad) {
        return Math.hypot(pos.x - zone.center.x, pos.y - zone.center.y) <= zone.rad + margin;
    }
    return false;
}

export function getZoneCenterAndSpan(zone: DeploymentZoneData): { center: Vec2; spanForward: number; spanSide: number } {
    if (zone.shape === "aabb" && zone.min && zone.max) {
        const w = zone.max.x - zone.min.x;
        const h = zone.max.y - zone.min.y;
        const isHoriz = Math.abs(zone.forwardDir.x) >= Math.abs(zone.forwardDir.y);
        return {
            center: { x: (zone.min.x + zone.max.x) * 0.5, y: (zone.min.y + zone.max.y) * 0.5 },
            spanForward: isHoriz ? w * 0.72 : h * 0.72,
            spanSide: isHoriz ? h * 0.78 : w * 0.78,
        };
    }
    const r = zone.rad || 80;
    return {
        center: zone.center ? { ...zone.center } : { x: 480, y: 480 },
        spanForward: r * 1.15,
        spanSide: r * 1.25,
    };
}

export function findSafeDeployPos(game: Game, desiredPos: Vec2, zone: DeploymentZoneData): Vec2 {
    const base = clampPosToZone(desiredPos, zone);
    if (game.map.canPlayerSpawn(base)) return base;

    const radii = [2, 4, 6, 9, 12, 16, 22, 30];
    for (const r of radii) {
        for (let i = 0; i < 12; i++) {
            const ang = (i / 12) * Math.PI * 2;
            const cand = clampPosToZone(
                { x: base.x + Math.cos(ang) * r, y: base.y + Math.sin(ang) * r },
                zone,
            );
            if (game.map.canPlayerSpawn(cand)) return cand;
        }
    }
    return base;
}

export function computePresetFormationPositions(
    zone: DeploymentZoneData,
    count: number,
    preset: "arc" | "three_prong" | "spearhead" | "scatter",
    spacing: "tight" | "normal" | "wide" = "normal",
): Vec2[] {
    const n = Math.max(0, count);
    if (n === 0) return [];
    const { center, spanForward, spanSide } = getZoneCenterAndSpan(zone);
    const spMul = spacing === "tight" ? 0.65 : spacing === "wide" ? 1.35 : 1.0;
    const effForward = spanForward * spMul;
    const effSide = spanSide * spMul;
    const fwd = v2.normalizeSafe(zone.forwardDir, { x: 1, y: 0 });
    const right = { x: -fwd.y, y: fwd.x };
    const out: Vec2[] = [];

    const toWorld = (fOff: number, sOff: number): Vec2 =>
        clampPosToZone(
            {
                x: center.x + fwd.x * fOff + right.x * sOff,
                y: center.y + fwd.y * fOff + right.y * sOff,
            },
            zone,
        );

    if (preset === "arc") {
        const rows = Math.max(1, Math.min(3, Math.ceil(n / 22)));
        for (let i = 0; i < n; i++) {
            const row = i % rows;
            const colIdx = Math.floor(i / rows);
            const colsInRow = Math.ceil((n - row) / rows);
            const t = colsInRow <= 1 ? 0 : (colIdx / (colsInRow - 1)) * 2 - 1;
            const sOff = t * (effSide * 0.44);
            const arcCurve = (1 - t * t) * (effForward * 0.24);
            const fOff = effForward * 0.14 + arcCurve - row * (12 * spMul);
            out.push(toWorld(fOff, sOff));
        }
        // Order closest-to-center first so small/medium armies spawn right around the War General
        out.sort((a, b) => Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y));
    } else if (preset === "three_prong") {
        const wingOffsets = [-effSide * 0.34, 0, effSide * 0.34];
        for (let i = 0; i < n; i++) {
            const w = i % 3;
            const local = Math.floor(i / 3);
            const cols = 4;
            const col = local % cols;
            const row = Math.floor(local / cols);
            const sOff = wingOffsets[w] + (col - (cols - 1) * 0.5) * (6.5 * spMul);
            const fOff = (w === 1 ? effForward * 0.28 : effForward * 0.16) - row * (6.5 * spMul);
            out.push(toWorld(fOff, sOff));
        }
    } else if (preset === "spearhead") {
        let placed = 0;
        let row = 0;
        while (placed < n) {
            const inRow = Math.min(n - placed, 1 + row * 2);
            const fOff = effForward * 0.32 - row * (8.5 * spMul);
            for (let c = 0; c < inRow; c++) {
                const sOff = (c - (inRow - 1) * 0.5) * (7.5 * spMul);
                out.push(toWorld(fOff, sOff));
                placed++;
            }
            row++;
        }
    } else {
        // scatter evenly across zone
        const cols = Math.max(1, Math.ceil(Math.sqrt(n * (effSide / Math.max(1, effForward)))));
        const rows = Math.max(1, Math.ceil(n / cols));
        for (let i = 0; i < n; i++) {
            const r = Math.floor(i / cols);
            const c = i % cols;
            const sNorm = cols <= 1 ? 0 : c / (cols - 1) - 0.5;
            const fNorm = rows <= 1 ? 0 : r / (rows - 1) - 0.5;
            out.push(toWorld(fNorm * effForward * 0.88, sNorm * effSide * 0.88));
        }
    }
    return out;
}

export function applyCommanderActionToGame(game: Game, msg: CommanderActionPrivateBody) {
    if (msg.action === "surrender_faction") {
        const targetTeamId = Number(msg.factionId || 0);
        if (!targetTeamId) return;

        // 1. Purge all pending join tokens for this faction so staggered bots cannot join late
        for (const [tokKey, tok] of [...game.joinTokens.entries()]) {
            if (tok.type === "join" && tok.data.factionId === targetTeamId) {
                game.joinTokens.delete(tokKey);
            }
        }

        // 2. Kill every living/downed player of this faction (even during deployment phase)
        for (const p of [...game.playerBarn.players]) {
            if (p.teamId !== targetTeamId) continue;
            if (!p.dead) {
                p.downed = false;
                p.kill({
                    damageType: GameConfig.DamageType.Gas,
                    dir: v2.create(1, 0),
                });
            }
        }

        // 3. Disconnect all bot sockets belonging to the surrendered faction
        for (const client of [...game.clientBarn.clients]) {
            if (client.player && client.player.teamId === targetTeamId) {
                try {
                    client.disconnect();
                } catch {
                    // ignore disconnected or mock sockets
                }
            }
        }

        // 4. Force game.started so checkGameOver declares the winner immediately even during deployment
        if (!game.endReason) game.endReason = "surrender";
        game.started = true;
        game.checkGameOver();
        if (game.over && game.isCommanderMode) {
            game.commanderPhase = "finished";
        }
        game.updateData();
        return;
    }

    if (msg.action === "force_stop") {
        game.joinTokens.clear();
        game.over = true;
        game.stopTicker = 0;
        if (game.isCommanderMode) {
            game.commanderPhase = "finished";
        }
        game.stop();
        return;
    }

    if (!game.isCommanderMode) return;

    if (msg.action === "deploy") {
        if (game.commanderPhase !== "deployment") return;
        const owned = game.playerBarn.players.filter(
            (p) => !p.dead && !p.isWarGeneral && p.commanderId === msg.commanderId && (!msg.factionId || p.teamId === msg.factionId),
        );
        if (owned.length === 0) return;

        const zone = game.deploymentZones.find((z) => z.factionId === owned[0].teamId);
        if (!zone) return;

        const movePlayerTo = (p: (typeof owned)[number], target: Vec2) => {
            const safe = findSafeDeployPos(game, target, zone);
            v2.set(p.pos, safe);
            v2.set(p.posOld, safe);
            v2.set(p.collider.pos, safe);
            // CRITICAL: Player.bounds is a LOCAL offset AABB centered at (0, 0) because
            // Grid.updateObject() adds (aabb + obj.pos). Passing world coords here doubled
            // the grid coordinates and made deployed bots invisible in visibleObjects!
            p.bounds = collider.createAabbExtents(
                v2.create(0, 0),
                v2.create(
                    GameConfig.player.maxVisualRadius * p.scale,
                    GameConfig.player.maxVisualRadius * p.scale,
                ),
            );
            game.grid.updateObject(p);
            p.setDirty();
        };

        if (msg.preset) {
            const targetUnits = Array.isArray(msg.botUnitIds) && msg.botUnitIds.length > 0
                ? owned.filter((p) => p.botUnitId && msg.botUnitIds!.includes(p.botUnitId))
                : owned;
            const positions = computePresetFormationPositions(zone, targetUnits.length, msg.preset, msg.spacing || "normal");
            for (let i = 0; i < targetUnits.length; i++) {
                movePlayerTo(targetUnits[i], positions[i]);
            }
        } else if (Array.isArray(msg.placements) && msg.placements.length > 0) {
            const byUnit = new Map<string, (typeof owned)[number]>();
            for (const p of owned) {
                if (p.botUnitId) byUnit.set(p.botUnitId, p);
            }
            for (const item of msg.placements) {
                const p = byUnit.get(item.botUnitId);
                if (!p) continue;
                movePlayerTo(p, { x: item.x, y: item.y });
            }
        }
        game.updateData();
        return;
    }

    if (msg.action === "deploy_ready") {
        if (game.commanderPhase !== "deployment") return;
        if (msg.ready === false) {
            game.commanderReadySet.delete(msg.commanderId);
        } else {
            game.commanderReadySet.add(msg.commanderId);
        }
        const expected = Array.isArray(msg.expectedCommanderIds) && msg.expectedCommanderIds.length > 0
            ? msg.expectedCommanderIds
            : [...new Set(game.playerBarn.players.map((p) => p.commanderId).filter(Boolean))];
        if (
            expected.length >= 2
            && expected.every((cid) => game.commanderReadySet.has(cid))
            && game.deployTimeLeft > COMMANDER_READY_COUNTDOWN_SEC
        ) {
            game.deployTimeLeft = COMMANDER_READY_COUNTDOWN_SEC;
        }
        game.updateData();
        return;
    }

    if (msg.action === "order") {
        // Global Cancel-All-Orders (e.g. Z hotkey): immediately release EVERY bot owned by this commander
        if (msg.cancelAll) {
            for (const p of game.playerBarn.players) {
                if (p.dead || p.isWarGeneral || p.commanderId !== msg.commanderId) continue;
                p.commanderOrder = null;
            }
            game.updateData();
            return;
        }
        if (Array.isArray(msg.unitOrders) && msg.unitOrders.length > 0) {
            const byUnit = new Map<string, (typeof game.playerBarn.players)[number]>();
            for (const p of game.playerBarn.players) {
                if (!p.dead && !p.isWarGeneral && p.commanderId === msg.commanderId && p.botUnitId) {
                    byUnit.set(p.botUnitId, p);
                }
            }
            for (const item of msg.unitOrders) {
                const p = byUnit.get(item.botUnitId);
                if (!p) continue;
                if (item.stance === "free") {
                    p.commanderOrder = null;
                } else if (typeof item.x === "number" && typeof item.y === "number") {
                    const tx = Math.round(item.x * 10) / 10;
                    const ty = Math.round(item.y * 10) / 10;
                    const d0 = Math.hypot(p.pos.x - tx, p.pos.y - ty);
                    p.commanderOrder = {
                        orderId: Number(item.orderId) || Date.now(),
                        stance: item.stance,
                        x: tx,
                        y: ty,
                        radius: Math.max(4, Number(item.radius) || (item.stance === "hold" ? 14 : 10)),
                        issuedAt: game.timeRunning,
                        bestDist: d0,
                        lastProgressAt: game.timeRunning,
                    };
                }
            }
            game.updateData();
            return;
        }
        if (!msg.order) return;
        const ids = Array.isArray(msg.botUnitIds) ? new Set(msg.botUnitIds) : null;
        if (!ids || ids.size === 0) return;
        for (const p of game.playerBarn.players) {
            if (p.dead || p.isWarGeneral || p.commanderId !== msg.commanderId) continue;
            if (!p.botUnitId || !ids.has(p.botUnitId)) continue;
            if (msg.order.stance === "free") {
                p.commanderOrder = null;
            } else if (typeof msg.order.x === "number" && typeof msg.order.y === "number") {
                const tx = Math.round(msg.order.x * 10) / 10;
                const ty = Math.round(msg.order.y * 10) / 10;
                const d0 = Math.hypot(p.pos.x - tx, p.pos.y - ty);
                p.commanderOrder = {
                    orderId: Number(msg.order.orderId) || Date.now(),
                    stance: msg.order.stance,
                    x: tx,
                    y: ty,
                    radius: Math.max(4, Number(msg.order.radius) || (msg.order.stance === "hold" ? 14 : 10)),
                    issuedAt: game.timeRunning,
                    bestDist: d0,
                    lastProgressAt: game.timeRunning,
                };
            }
        }
        game.updateData();
    }
}

export function isEnemyVisibleToFaction(
    enemy: LivePlayerData,
    allies: LivePlayerData[],
): boolean {
    for (let i = 0; i < allies.length; i++) {
        const ally = allies[i];
        if (ally.health <= 0 && !ally.downed) continue;

        const visionRad = ally.visionRad && ally.visionRad > 0
            ? ally.visionRad
            : computePlayerVisionRad(ally.zoom, ally.scope);

        const dist = Math.hypot(ally.pos.x - enemy.pos.x, ally.pos.y - enemy.pos.y);
        if (dist > visionRad) continue;

        // Underground bunker rule: layer 1 enemy requires ally underground (1) or on stairs (>= 2)
        if (enemy.layer === 1 && ally.layer < 1) continue;

        // Intact-roof building occlusion
        if (enemy.occupiedBuildingId && enemy.occupiedBuildingId > 0) {
            if (ally.occupiedBuildingId !== enemy.occupiedBuildingId && dist > 6.0) {
                continue;
            }
        }

        // Smoke occlusion (broken by close proximity or recent gunfire)
        if (enemy.inSmoke && dist > 6.5 && !enemy.recentlyFired) {
            continue;
        }

        // Bush occlusion (broken by close proximity or recent gunfire)
        if (enemy.inBush && dist > 8.5 && !enemy.recentlyFired) {
            continue;
        }

        return true;
    }
    return false;
}

export interface FactionCommanderView {
    type: "commander_view";
    observerOnly?: boolean;
    isWarGeneralMode?: boolean;
    endReason?: string;
    fallenGeneralFactionId?: number;
    roomCode: string;
    gameId: string;
    phase: CommanderGameState["phase"];
    deployTimeLeft: number;
    readyCommanders: string[];
    timeRunning: number;
    startedTime: number;
    mapWidth: number;
    mapHeight: number;
    gas: GameData["gas"];
    factionId: number;
    deploymentZone: DeploymentZoneData | null;
    factionStats: GameData["factionStats"];
    winningTeamId: number;
    over: boolean;
    allies: Array<{
        id: number;
        teamId?: number;
        name: string;
        botLabel?: string;
        botUnitId?: string;
        isWarGeneral?: boolean;
        commanderId?: string;
        commanderName?: string;
        pos: { x: number; y: number };
        dir?: { x: number; y: number };
        health: number;
        downed?: boolean;
        kills: number;
        layer: number;
        weapon: string;
        scope?: string;
        visionRad: number;
        order?: LivePlayerData["order"];
        recentlyFired?: boolean;
    }>;
    visibleEnemies: Array<{
        id: number;
        teamId: number;
        name: string;
        botLabel?: string;
        isWarGeneral?: boolean;
        pos: { x: number; y: number };
        dir?: { x: number; y: number };
        health: number;
        downed?: boolean;
        kills: number;
        layer: number;
        weapon: string;
        recentlyFired?: boolean;
    }>;
    smokes: Array<{ pos: { x: number; y: number }; rad: number; layer: number }>;
    airdrops: Array<{ id: number; pos: { x: number; y: number }; landed: boolean }>;
    mapLayout?: LiveMapLayout | null;
}

export function buildFactionCommanderView(
    roomCode: string,
    gameData: Partial<GameData> & { gameId?: string; id?: string; mapLayout?: LiveMapLayout | null },
    factionId: number,
    includeLayout = false,
): FactionCommanderView {
    const cs = gameData.commanderState;
    const rawPlayers = Array.isArray(gameData.livingPlayers) ? gameData.livingPlayers : [];

    const alliesRaw: LivePlayerData[] = [];
    const enemiesRaw: LivePlayerData[] = [];
    for (let i = 0; i < rawPlayers.length; i++) {
        const p = rawPlayers[i];
        if (p.disconnected) continue;
        if (p.teamId === factionId) alliesRaw.push(p);
        else enemiesRaw.push(p);
    }

    const allies = alliesRaw.map((p) => ({
        id: p.id,
        name: p.name,
        botLabel: p.botLabel,
        botUnitId: p.botUnitId,
        isWarGeneral: Boolean(p.isWarGeneral),
        commanderId: p.commanderId,
        commanderName: p.commanderName,
        pos: p.pos,
        dir: p.dir,
        health: p.health,
        downed: p.downed,
        kills: p.kills,
        layer: p.layer,
        weapon: p.weapon,
        scope: p.scope || "1xscope",
        visionRad: p.visionRad && p.visionRad > 0
            ? p.visionRad
            : computePlayerVisionRad(p.zoom, p.scope),
        order: p.order
            ? {
                orderId: p.order.orderId,
                stance: p.order.stance,
                x: p.order.x,
                y: p.order.y,
                radius: p.order.radius,
            }
            : null,
        recentlyFired: Boolean(p.recentlyFired),
    }));

    const visibleEnemies: FactionCommanderView["visibleEnemies"] = [];
    for (let i = 0; i < enemiesRaw.length; i++) {
        const e = enemiesRaw[i];
        if (!isEnemyVisibleToFaction(e, alliesRaw)) continue;
        // Strip internal occlusion flags, orders, and owner IDs (anti-maphack)
        visibleEnemies.push({
            id: e.id,
            teamId: e.teamId,
            name: e.name,
            botLabel: e.botLabel,
            isWarGeneral: Boolean(e.isWarGeneral),
            pos: e.pos,
            dir: e.dir,
            health: e.health,
            downed: e.downed,
            kills: e.kills,
            layer: e.layer,
            weapon: e.weapon,
            recentlyFired: Boolean(e.recentlyFired),
        });
    }

    const smokes = (cs?.smokes || gameData.smokes || []).filter((sm) =>
        allies.some((a) => Math.hypot(a.pos.x - sm.pos.x, a.pos.y - sm.pos.y) <= a.visionRad + sm.rad),
    );
    const airdrops = (cs?.airdrops || gameData.airdrops || []).filter((ad) =>
        ad.landed || allies.some((a) => Math.hypot(a.pos.x - ad.pos.x, a.pos.y - ad.pos.y) <= a.visionRad + 12),
    );

    const view: FactionCommanderView = {
        type: "commander_view",
        isWarGeneralMode: gameData.battleMode === "war_general",
        endReason: gameData.endReason || "",
        fallenGeneralFactionId: Number(gameData.fallenGeneralFactionId || 0),
        roomCode,
        gameId: String(gameData.gameId || gameData.id || ""),
        phase: cs?.phase || "combat",
        deployTimeLeft: Math.max(0, Math.round((cs?.deployTimeLeft ?? 0) * 10) / 10),
        readyCommanders: cs?.readyCommanders || [],
        timeRunning: Number(gameData.timeRunning || 0),
        startedTime: Number(gameData.startedTime || 0),
        mapWidth: Number(gameData.mapWidth || 960),
        mapHeight: Number(gameData.mapHeight || 960),
        gas: gameData.gas || {
            mode: 0,
            currentPos: { x: 480, y: 480 },
            currentRad: 480,
            posNew: { x: 480, y: 480 },
            radNew: 480,
        },
        factionId,
        deploymentZone: cs?.deploymentZones?.find((z) => z.factionId === factionId) || null,
        factionStats: gameData.factionStats || [],
        winningTeamId: Number(gameData.winningTeamId || 0),
        over: Boolean(gameData.over),
        allies,
        visibleEnemies,
        smokes,
        airdrops,
    };

    if (includeLayout && gameData.mapLayout) {
        view.mapLayout = gameData.mapLayout;
    }
    return view;
}

/**
 * Full-map read-only observer snapshot for Normal & Custom battles (no Fog of War, zero orders).
 * NEVER use for Commander Mode (which strictly uses buildFactionCommanderView with Fog of War).
 */
export function buildObserverBattleView(
    roomCode: string,
    gameData: Partial<GameData> & { gameId?: string; id?: string; mapLayout?: LiveMapLayout | null },
    viewerFactionId: number,
    includeLayout = false,
): FactionCommanderView {
    const rawPlayers = Array.isArray(gameData.livingPlayers) ? gameData.livingPlayers : [];
    const allPlayers = rawPlayers
        .filter((p) => !p.disconnected)
        .map((p) => ({
            id: p.id,
            teamId: p.teamId,
            name: p.name,
            botLabel: p.botLabel,
            botUnitId: p.botUnitId,
            isWarGeneral: Boolean(p.isWarGeneral),
            commanderId: p.commanderId,
            commanderName: p.commanderName,
            pos: p.pos,
            dir: p.dir,
            health: p.health,
            downed: p.downed,
            kills: p.kills,
            layer: p.layer,
            weapon: p.weapon,
            scope: p.scope || "1xscope",
            visionRad: p.visionRad && p.visionRad > 0
                ? p.visionRad
                : computePlayerVisionRad(p.zoom, p.scope),
            order: null,
            recentlyFired: Boolean(p.recentlyFired),
        }));

    const view: FactionCommanderView = {
        type: "commander_view",
        observerOnly: true,
        roomCode,
        gameId: String(gameData.gameId || gameData.id || ""),
        phase: "combat",
        deployTimeLeft: 0,
        readyCommanders: [],
        timeRunning: Number(gameData.timeRunning || 0),
        startedTime: Number(gameData.startedTime || 0),
        mapWidth: Number(gameData.mapWidth || 960),
        mapHeight: Number(gameData.mapHeight || 960),
        gas: gameData.gas || {
            mode: 0,
            currentPos: { x: 480, y: 480 },
            currentRad: 480,
            posNew: { x: 480, y: 480 },
            radNew: 480,
        },
        factionId: viewerFactionId,
        deploymentZone: null,
        factionStats: gameData.factionStats || [],
        winningTeamId: Number(gameData.winningTeamId || 0),
        over: Boolean(gameData.over),
        allies: allPlayers,
        visibleEnemies: [],
        smokes: gameData.smokes || [],
        airdrops: gameData.airdrops || [],
    };
    if (includeLayout && gameData.mapLayout) {
        view.mapLayout = gameData.mapLayout;
    }
    return view;
}
