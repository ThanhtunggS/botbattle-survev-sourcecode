// Pure World-Space Radial Steering, Door/Breach Detection & Exploration Planner

import { sameLayer, v2 } from "../geom.mjs";
import { canMeleeBreakObstacle, isSolidWalkObstacle, raycastObstacles } from "./ballistics.mjs";

const NUM_RAYS = 16;
const RAY_DIRS = [];
for (let i = 0; i < NUM_RAYS; i++) {
    const a = (i / NUM_RAYS) * Math.PI * 2;
    RAY_DIRS.push({ x: Math.cos(a), y: Math.sin(a), angle: a });
}

function canOpenDoor(obs, playerPos) {
    if (!obs.isDoor || !obs.door) return false;
    if (obs.door.open) return true;
    if (obs.door.locked) return false;
    if (!obs.door.canUse && !obs.door.autoOpen) return false;
    if (obs.door.openOneWay && playerPos && obs.pos) {
        const dx = obs.pos.x - playerPos.x;
        const dy = obs.pos.y - playerPos.y;
        const rot = obs.rot || 0;
        const dot = dx * Math.cos(rot) + dy * Math.sin(rot);
        const side = dot < 0 ? -1 : 1;
        if (side !== obs.door.openOneWay) return false;
    }
    return true;
}

function checkWalkRay(obstacles, a, b, layer, playerPos) {
    let best = null;
    const segLen = v2.distance(a, b);
    for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        if (!isSolidWalkObstacle(obs, layer)) continue;
        // Treat unlocked doors we can open as passable when checking long steering rays
        if (obs.isDoor && canOpenDoor(obs, playerPos)) continue;
        const hit = raycastObstacles([obs], a, b, layer, 0, 0.95);
        if (hit && (!best || hit.t < best.t)) {
            best = { ...hit, dist: hit.t * segLen };
        }
    }
    return best;
}

/**
 * 16-ray radial world-space steering controller.
 * Returns `{ moveDir, wantInteract, breachTarget }`.
 */
export function computeSteering(world, self, goalPos, opts = {}) {
    if (!self || !self.pos) {
        return { moveDir: { x: 0, y: 0 }, wantInteract: false, breachTarget: null };
    }

    const desiredDir = goalPos
        ? v2.normalizeSafe(v2.sub(goalPos, self.pos), { x: 0, y: 0 })
        : { x: 0, y: 0 };
    const evadeDir = opts.evadeDir || { x: 0, y: 0 };
    const evadeWeight = opts.evadeWeight || 0;

    // 1. Check nearby closed unlocked doors within interaction range
    let wantInteract = false;
    for (let i = 0; i < world.obstacles.length; i++) {
        const obs = world.obstacles[i];
        if (!obs.isDoor || !obs.door || obs.door.open || obs.dead) continue;
        if (!sameLayer(obs.layer || 0, self.layer)) continue;
        if (!canOpenDoor(obs, self.pos)) continue;
        const rad = (obs.door.interactionRad || 3.5) + 0.5;
        if (v2.distance(self.pos, obs.pos) <= rad) {
            wantInteract = true;
            break;
        }
    }

    // 2. Score each of 16 radial directions
    const probeDist = 8.5;
    let bestDir = desiredDir;
    let bestScore = -Infinity;
    let breachCandidate = null;

    // Gather solid walk obstacles within 14u for fast probing
    const nearObs = [];
    for (let i = 0; i < world.obstacles.length; i++) {
        const obs = world.obstacles[i];
        if (!isSolidWalkObstacle(obs, self.layer)) continue;
        if (v2.distance(self.pos, obs.pos) <= 24) {
            nearObs.push(obs);
        }
    }

    for (let i = 0; i < NUM_RAYS; i++) {
        const rd = RAY_DIRS[i];
        const end = {
            x: self.pos.x + rd.x * probeDist,
            y: self.pos.y + rd.y * probeDist,
        };

        let score = 0;
        if (goalPos) {
            score += v2.dot(rd, desiredDir) * 3.0;
        }
        if (evadeWeight > 0) {
            score += v2.dot(rd, evadeDir) * evadeWeight;
        }

        // Penalize walking into ocean
        if (world.map.isInOcean(end)) {
            score -= 10.0;
        }
        // Penalize walking into gas when not already trying to exit it
        if (!opts.ignoreGasPenalty && world.isInGas(end, 4)) {
            score -= 4.5;
        }

        // Obstacle clearance check
        const hit = checkWalkRay(nearObs, self.pos, end, self.layer, self.pos);
        if (hit) {
            const clearance = hit.dist / probeDist;
            score -= (1 - clearance) * 5.2;
            if (
                hit.dist < 3.0 &&
                v2.dot(rd, desiredDir) > 0.65 &&
                canMeleeBreakObstacle(hit.obstacle)
            ) {
                breachCandidate = hit.obstacle;
            }
        }

        // Avoid hugging other players unless melee attacking
        for (let j = 0; j < world.players.length; j++) {
            const other = world.players[j];
            if (other.__id === self.__id || other.dead || !sameLayer(other.layer, self.layer)) continue;
            const d = v2.distance(end, other.pos);
            if (d < 2.0 && !opts.allowClosePlayer) {
                score -= (2.0 - d) * 1.5;
            }
        }

        if (score > bestScore) {
            bestScore = score;
            bestDir = { x: rd.x, y: rd.y };
        }
    }

    return {
        moveDir: bestDir,
        wantInteract,
        breachTarget: breachCandidate,
    };
}

/**
 * Finds the nearest non-loot-only stair center when needing to change layer.
 */
export function findNearestStair(world, pos) {
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < world.structures.length; i++) {
        const st = world.structures[i];
        if (!st.stairs) continue;
        for (let j = 0; j < st.stairs.length; j++) {
            const stair = st.stairs[j];
            if (stair.lootOnly || !stair.center) continue;
            const d = v2.distance(pos, stair.center);
            if (d < bestDist) {
                bestDist = d;
                best = stair.center;
            }
        }
    }
    return best;
}

/**
 * Picks an exploration landmark inside the map & safe zone.
 */
export function pickExploreGoal(world, self, visited, now) {
    const w = world.map.width || 512;
    const h = world.map.height || 512;
    const candidates = [];

    for (let i = 0; i < world.map.places.length; i++) {
        const pl = world.map.places[i];
        if (!pl || !pl.pos) continue;
        const px = pl.pos.x <= 1.05 ? pl.pos.x * w : pl.pos.x;
        const py = pl.pos.y <= 1.05 ? pl.pos.y * h : pl.pos.y;
        candidates.push({ key: `place_${pl.name}_${i}`, pos: { x: px, y: py } });
    }

    for (let i = 0; i < world.buildings.length; i++) {
        const b = world.buildings[i];
        if (!b.pos) continue;
        candidates.push({ key: `bld_${b.__id}`, pos: b.pos });
    }

    const safe = world.getSafeGasCircle();
    let best = null;
    let bestScore = Infinity;

    for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (world.map.isInOcean(c.pos)) continue;
        if (world.isBlacklisted(c.key, now)) continue;
        if (v2.distance(c.pos, safe.pos) > Math.max(12, safe.rad - 10)) continue;

        const d = v2.distance(self.pos, c.pos);
        if (d <= 14) {
            visited.set(c.key, now + 60000);
            continue;
        }
        const visExp = visited.get(c.key) || 0;
        const penalty = visExp > now ? 180 : 0;
        const eff = d + penalty;
        if (eff < bestScore) {
            bestScore = eff;
            best = c;
        }
    }

    if (best) return best;
    return { key: "safe_center", pos: safe.pos };
}
