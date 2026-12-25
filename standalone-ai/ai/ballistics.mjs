// Pure World-Space Ballistics, Raycasting, Ricochet & Threat Evasion

import { collider, math, sameLayer, v2 } from "../geom.mjs";

export function isSolidWalkObstacle(obs, layer) {
    if (!obs || !obs.active || !obs.collider) return false;
    if (obs.dead && !obs.isWindow) return false;
    if ((!obs.collidable && !obs.isWindow) || obs.isBush) return false;
    return sameLayer(obs.layer || 0, layer);
}

export function isBulletBlockingObstacle(obs, layer) {
    if (!obs || !obs.active || obs.dead || !obs.collider) return false;
    if (!obs.collidable || obs.isBush || (obs.isWindow && obs.destructible)) return false;
    if (typeof obs.height === "number" && obs.height < 0.25) return false;
    return sameLayer(obs.layer || 0, layer);
}

export function canMeleeBreakObstacle(obs) {
    if (!obs || !obs.active || obs.dead) return false;
    if (!obs.destructible || obs.isDoor || obs.isWindow) return false;
    if (obs.explosive || obs.armorPlated || obs.stonePlated) return false;
    return true;
}

export function segmentIntersectsCollider(a, b, col, pad = 0) {
    if (!a || !b || !col) return null;
    const dx = b.x - a.x;
    const dy = b.y - a.y;

    if (col.type === collider.Type.Circle || (col.pos && typeof col.rad === "number")) {
        const r = (col.rad || 0) + pad;
        const fx = a.x - col.pos.x;
        const fy = a.y - col.pos.y;
        const A = dx * dx + dy * dy;
        const C = fx * fx + fy * fy - r * r;
        if (C <= 0) {
            const d = Math.hypot(fx, fy) || 1;
            return { t: 0, x: a.x, y: a.y, normal: { x: fx / d, y: fy / d } };
        }
        if (A < 1e-9) return null;
        const B = 2 * (fx * dx + fy * dy);
        const disc = B * B - 4 * A * C;
        if (disc < 0) return null;
        const sqrtD = Math.sqrt(disc);
        let t = (-B - sqrtD) / (2 * A);
        if (t < 0 || t > 1) {
            t = (-B + sqrtD) / (2 * A);
            if (t < 0 || t > 1) return null;
        }
        const hx = a.x + dx * t;
        const hy = a.y + dy * t;
        const nx = hx - col.pos.x;
        const ny = hy - col.pos.y;
        const nl = Math.hypot(nx, ny) || 1;
        return { t, x: hx, y: hy, normal: { x: nx / nl, y: ny / nl } };
    }

    if (col.type === collider.Type.Aabb || (col.min && col.max)) {
        const minX = col.min.x - pad;
        const maxX = col.max.x + pad;
        const minY = col.min.y - pad;
        const maxY = col.max.y + pad;

        let tmin = 0;
        let tmax = 1;
        let hitNx = 0;
        let hitNy = 0;

        if (Math.abs(dx) < 1e-9) {
            if (a.x < minX || a.x > maxX) return null;
        } else {
            const inv = 1 / dx;
            let t1 = (minX - a.x) * inv;
            let t2 = (maxX - a.x) * inv;
            let n1 = -1;
            if (t1 > t2) {
                const tmp = t1;
                t1 = t2;
                t2 = tmp;
                n1 = 1;
            }
            if (t1 > tmin) {
                tmin = t1;
                hitNx = n1;
                hitNy = 0;
            }
            tmax = Math.min(tmax, t2);
            if (tmin > tmax) return null;
        }

        if (Math.abs(dy) < 1e-9) {
            if (a.y < minY || a.y > maxY) return null;
        } else {
            const inv = 1 / dy;
            let t1 = (minY - a.y) * inv;
            let t2 = (maxY - a.y) * inv;
            let n1 = -1;
            if (t1 > t2) {
                const tmp = t1;
                t1 = t2;
                t2 = tmp;
                n1 = 1;
            }
            if (t1 > tmin) {
                tmin = t1;
                hitNx = 0;
                hitNy = n1;
            }
            tmax = Math.min(tmax, t2);
            if (tmin > tmax) return null;
        }

        if (hitNx === 0 && hitNy === 0) {
            const len = Math.hypot(dx, dy) || 1;
            hitNx = -dx / len;
            hitNy = -dy / len;
        }

        return {
            t: tmin,
            x: a.x + dx * tmin,
            y: a.y + dy * tmin,
            normal: { x: hitNx, y: hitNy },
        };
    }

    return null;
}

/**
 * Raycasts segment [a -> b] against bullet-blocking obstacles on `layer`.
 */
export function raycastObstacles(obstacles, a, b, layer, ignoreObsId = 0, pad = 0) {
    if (!a || !b || !obstacles) return null;
    const segMinX = Math.min(a.x, b.x) - pad;
    const segMaxX = Math.max(a.x, b.x) + pad;
    const segMinY = Math.min(a.y, b.y) - pad;
    const segMaxY = Math.max(a.y, b.y) + pad;
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);

    let best = null;
    for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        if (obs.__id === ignoreObsId || !isBulletBlockingObstacle(obs, layer)) continue;
        const col = obs.collider;
        if (col.min && col.max) {
            if (col.max.x < segMinX || col.min.x > segMaxX || col.max.y < segMinY || col.min.y > segMaxY) {
                continue;
            }
        } else if (col.pos && typeof col.rad === "number") {
            const r = col.rad;
            if (col.pos.x + r < segMinX || col.pos.x - r > segMaxX || col.pos.y + r < segMinY || col.pos.y - r > segMaxY) {
                continue;
            }
        }

        const hit = segmentIntersectsCollider(a, b, col, pad);
        if (hit && (!best || hit.t < best.t)) {
            best = {
                obstacle: obs,
                t: hit.t,
                point: { x: hit.x, y: hit.y },
                normal: hit.normal,
                dist: hit.t * segLen,
            };
        }
    }
    return best;
}

/**
 * Exact quadratic ballistic intercept solver in world coordinates.
 * Returns predicted impact position { x, y } and lead time `t`.
 */
export function solveLeadIntercept(shooterPos, targetPos, targetVel, bulletSpeed, latencySec = 0.04) {
    if (!targetVel || bulletSpeed <= 1) {
        return { pos: v2.copy(targetPos), t: 0 };
    }
    const rx = targetPos.x + targetVel.x * latencySec - shooterPos.x;
    const ry = targetPos.y + targetVel.y * latencySec - shooterPos.y;
    const vx = targetVel.x;
    const vy = targetVel.y;

    const a = vx * vx + vy * vy - bulletSpeed * bulletSpeed;
    const b = 2 * (rx * vx + ry * vy);
    const c = rx * rx + ry * ry;

    let t = 0;
    if (Math.abs(a) < 1e-6) {
        t = b < -1e-6 ? -c / b : Math.sqrt(c) / bulletSpeed;
    } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
            const sqrtD = Math.sqrt(disc);
            const t1 = (-b - sqrtD) / (2 * a);
            const t2 = (-b + sqrtD) / (2 * a);
            if (t1 > 0 && t2 > 0) t = Math.min(t1, t2);
            else if (t1 > 0) t = t1;
            else if (t2 > 0) t = t2;
        }
    }
    t = math.clamp(t, 0, 1.5);
    return {
        pos: {
            x: targetPos.x + vx * (t + latencySec),
            y: targetPos.y + vy * (t + latencySec),
        },
        t,
    };
}

/**
 * Searches for an exact 1-bounce reflective shot off nearby `reflectBullets` surfaces
 * when direct line-of-sight to `targetPos` is blocked.
 */
export function findRicochetShot(world, shooterPos, targetPos, layer, maxDist = 80) {
    const obstacles = world.obstacles;
    const candidates = [];
    for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        if (!obs.reflectBullets || !isBulletBlockingObstacle(obs, layer)) continue;
        if (v2.distance(shooterPos, obs.pos) > maxDist) continue;
        candidates.push(obs);
    }
    if (candidates.length === 0) return null;

    let best = null;
    const tryCandidateAim = (aimPt, expectedObsId) => {
        const dir = v2.sub(aimPt, shooterPos);
        const len = Math.hypot(dir.x, dir.y);
        if (len < 0.2 || len >= maxDist) return;
        const ux = dir.x / len;
        const uy = dir.y / len;
        const rayEnd = { x: shooterPos.x + ux * maxDist, y: shooterPos.y + uy * maxDist };
        const hit1 = raycastObstacles(obstacles, shooterPos, rayEnd, layer);
        if (!hit1 || !hit1.obstacle.reflectBullets) return;
        if (expectedObsId && hit1.obstacle.__id !== expectedObsId) return;

        const dot = ux * hit1.normal.x + uy * hit1.normal.y;
        const reflDir = {
            x: ux - 2 * dot * hit1.normal.x,
            y: uy - 2 * dot * hit1.normal.y,
        };
        const remDist = maxDist - hit1.dist;
        if (remDist <= 1) return;

        const bounceOrigin = {
            x: hit1.point.x + hit1.normal.x * 0.05,
            y: hit1.point.y + hit1.normal.y * 0.05,
        };
        const toTarget = v2.sub(targetPos, bounceOrigin);
        const proj = math.clamp(v2.dot(toTarget, reflDir), 0, remDist);
        if (proj <= 0.2) return;

        const closest = {
            x: bounceOrigin.x + reflDir.x * proj,
            y: bounceOrigin.y + reflDir.y * proj,
        };
        const missDist = v2.distance(closest, targetPos);
        if (missDist > 1.15) return;

        const hit2 = raycastObstacles(obstacles, bounceOrigin, closest, layer, hit1.obstacle.__id);
        if (hit2 && hit2.dist + 0.5 < proj) return;

        if (!best || missDist < best.missDist) {
            best = {
                aimPos: hit1.point,
                missDist,
                totalDist: hit1.dist + proj,
            };
        }
    };

    for (let i = 0; i < candidates.length; i++) {
        const obs = candidates[i];
        const col = obs.collider;
        if (col.min && col.max) {
            // Exact mirror-image intersection for each of the 4 AABB planes
            const planes = [
                { axis: "y", val: col.min.y, cond: shooterPos.y < col.min.y && targetPos.y < col.min.y },
                { axis: "y", val: col.max.y, cond: shooterPos.y > col.max.y && targetPos.y > col.max.y },
                { axis: "x", val: col.min.x, cond: shooterPos.x < col.min.x && targetPos.x < col.min.x },
                { axis: "x", val: col.max.x, cond: shooterPos.x > col.max.x && targetPos.x > col.max.x },
            ];
            for (const pl of planes) {
                if (!pl.cond) continue;
                const mirror = pl.axis === "y"
                    ? { x: targetPos.x, y: 2 * pl.val - targetPos.y }
                    : { x: 2 * pl.val - targetPos.x, y: targetPos.y };
                const denom = pl.axis === "y"
                    ? (mirror.y - shooterPos.y)
                    : (mirror.x - shooterPos.x);
                if (Math.abs(denom) < 1e-6) continue;
                const t = pl.axis === "y"
                    ? (pl.val - shooterPos.y) / denom
                    : (pl.val - shooterPos.x) / denom;
                if (t <= 0 || t >= 1) continue;
                const hitPt = {
                    x: shooterPos.x + (mirror.x - shooterPos.x) * t,
                    y: shooterPos.y + (mirror.y - shooterPos.y) * t,
                };
                tryCandidateAim(hitPt, obs.__id);
            }
        } else if (col.pos && typeof col.rad === "number") {
            const baseAng = Math.atan2(col.pos.y - shooterPos.y, col.pos.x - shooterPos.x);
            const d = Math.max(col.rad + 0.5, v2.distance(shooterPos, col.pos));
            const span = Math.asin(Math.min(1, col.rad / d));
            for (let s = -4; s <= 4; s++) {
                const ang = baseAng + (s / 4) * span;
                tryCandidateAim(
                    { x: shooterPos.x + Math.cos(ang) * d, y: shooterPos.y + Math.sin(ang) * d },
                    obs.__id,
                );
            }
        }
    }

    return best;
}

/**
 * Computes a perpendicular evade vector from incoming enemy bullets & nearby explosives.
 */
export function computeEvadeVector(world, self) {
    let evX = 0;
    let evY = 0;
    let urgency = 0;

    // 1. Incoming bullets
    for (let i = 0; i < world.bullets.length; i++) {
        const b = world.bullets[i];
        if (b.playerId === self.__id || !sameLayer(b.layer, self.layer)) continue;
        const toSelf = v2.sub(self.pos, b.pos);
        const forward = v2.dot(toSelf, b.dir);
        if (forward < -1 || forward > 36) continue;
        const closest = {
            x: b.pos.x + b.dir.x * forward,
            y: b.pos.y + b.dir.y * forward,
        };
        const perpVec = v2.sub(self.pos, closest);
        const perpDist = v2.length(perpVec);
        if (perpDist > 4.2) continue;

        const w = (4.2 - perpDist) / 4.2;
        if (perpDist > 0.05) {
            evX += (perpVec.x / perpDist) * w * 1.4;
            evY += (perpVec.y / perpDist) * w * 1.4;
        } else {
            const p = v2.perp(b.dir);
            evX += p.x * 1.4;
            evY += p.y * 1.4;
        }
        urgency = Math.max(urgency, w);
    }

    // 2. Live projectiles (frags/MIRVs/strobes)
    let grenadeThreat = null;
    for (let i = 0; i < world.projectiles.length; i++) {
        const pr = world.projectiles[i];
        if (!sameLayer(pr.layer, self.layer)) continue;
        if (pr.type === "smoke" || pr.type === "snowball") continue;
        const d = v2.distance(self.pos, pr.pos);
        if (d > 14) continue;
        const away = v2.normalizeSafe(v2.sub(self.pos, pr.pos), { x: 1, y: 0 });
        const w = (14 - d) / 14;
        evX += away.x * w * 2.8;
        evY += away.y * w * 2.8;
        urgency = Math.max(urgency, 0.9 + w);
        if (!grenadeThreat || d < grenadeThreat.dist) {
            grenadeThreat = { pos: pr.pos, dist: d, type: pr.type };
        }
    }

    const len = Math.hypot(evX, evY);
    return {
        active: len > 0.05,
        dir: len > 0.05 ? { x: evX / len, y: evY / len } : { x: 0, y: 0 },
        urgency,
        grenadeThreat,
    };
}
