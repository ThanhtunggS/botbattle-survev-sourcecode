// Pure World-Space Tactical AI Brain (Zero DOM / Zero Screen-Pixel Simulation)

import { GAME_CONFIG, GEAR_DEFS, GUN_DEFS, MELEE_DEFS } from "../defsData.mjs";
import { sameLayer, v2 } from "../geom.mjs";
import {
    canMeleeBreakObstacle,
    computeEvadeVector,
    findRicochetShot,
    raycastObstacles,
    solveLeadIntercept,
} from "./ballistics.mjs";
import {
    chooseWeaponSlot,
    FireController,
    getGunBulletDef,
    getWeaponIdealRange,
    scoreLoot,
} from "./combat.mjs";
import { computeSteering, findNearestStair, pickExploreGoal } from "./navigation.mjs";

const SCOPE_ORDER = ["15xscope", "8xscope", "4xscope", "2xscope"];

function getNow() {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export class WorldSpaceBrain {
    /**
     * @param {object} [opts]
     * @param {"none"|"sole"|"target"} [opts.hunterMode]
     * @param {string[]} [opts.targetNames]
     * @param {string[]} [opts.spareNames]
     * @param {number} [opts.latencyMs]
     */
    constructor(opts = {}) {
        this.hunterMode = opts.hunterMode || "none";
        this.targetNames = new Set((opts.targetNames || []).map((s) => s.toLowerCase()));
        this.spareNames = new Set((opts.spareNames || []).map((s) => s.toLowerCase()));
        this.latencyMs = opts.latencyMs || 45;

        this.fireCtrl = new FireController();
        this.visitedLandmarks = new Map();
        this.lastPosCheckAt = 0;
        this.lastPosCheckVec = null;
        this.unstuckUntil = 0;
        this.unstuckDir = { x: 1, y: 0 };

        this.lastActionAt = {
            equip: 0,
            interact: 0,
            reload: 0,
            use: 0,
            scope: 0,
            ping: 0,
        };
    }

    configureHunter(hunterMode = "none", targetNames = [], spareNames = []) {
        this.hunterMode = hunterMode || "none";
        this.targetNames = new Set((targetNames || []).map((s) => s.toLowerCase()));
        this.spareNames = new Set((spareNames || []).map((s) => s.toLowerCase()));
    }

    reset() {
        this.fireCtrl.reset();
        this.visitedLandmarks.clear();
        this.lastPosCheckAt = 0;
        this.lastPosCheckVec = null;
        this.unstuckUntil = 0;
    }

    _selectEnemy(world, self) {
        const enemies = world.getEnemies();
        let best = null;
        let bestScore = -Infinity;

        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            const lname = (e.name || "").toLowerCase();
            if (this.spareNames.has(lname)) continue;
            if (this.hunterMode === "sole" && this.targetNames.size > 0 && !this.targetNames.has(lname)) {
                continue;
            }
            const d = v2.distance(self.pos, e.pos);
            const sameL = sameLayer(e.layer, self.layer);
            let score = 200 - d;
            if (!sameL) score -= 90;
            if (e.downed) score -= 35;
            if (this.hunterMode === "target" && this.targetNames.has(lname)) score += 500;
            if (score > bestScore) {
                bestScore = score;
                best = e;
            }
        }
        return best;
    }

    _pickBestLoot(world, self, now, maxDist = 48) {
        let best = null;
        let bestScore = 0;
        for (let i = 0; i < world.loots.length; i++) {
            const l = world.loots[i];
            if (!sameLayer(l.layer, self.layer)) continue;
            if (l.ownerId !== 0 && l.ownerId !== self.__id) continue;
            if (world.isBlacklisted(`loot_${l.__id}`, now)) continue;
            const d = v2.distance(self.pos, l.pos);
            if (d > maxDist) continue;
            if (world.isInGas(l.pos, 2)) continue;
            const u = scoreLoot(self, l);
            if (u <= 0) continue;
            const s = u - d * 1.1;
            if (s > bestScore) {
                bestScore = s;
                best = l;
            }
        }
        return best;
    }

    _pickBreakableCrate(world, self, now) {
        let best = null;
        let bestD = 26;
        for (let i = 0; i < world.obstacles.length; i++) {
            const obs = world.obstacles[i];
            if (!sameLayer(obs.layer || 0, self.layer)) continue;
            if (!canMeleeBreakObstacle(obs)) continue;
            if (world.isBlacklisted(`obs_${obs.__id}`, now)) continue;
            const d = v2.distance(self.pos, obs.pos);
            if (d < bestD) {
                bestD = d;
                best = obs;
            }
        }
        return best;
    }

    /**
     * Computes one native world-space BrainCommand for the current tick.
     */
    tick(world, now = getNow()) {
        const self = world.getSelf();
        if (!self || self.dead || !world.map.loaded) return null;

        world.stepBullets(now);

        const inputs = [];
        let useItem = "";
        let emote = null;
        let ping = null;
        let mode = "ROAM";
        let goal = "";
        let goalPos = null;
        let wantFire = false;
        let aimDir = v2.copy(self.dir || { x: 1, y: 0 });
        let aimDist = 20;

        const addInput = (inp) => {
            if (inputs.length < 7 && !inputs.includes(inp)) {
                inputs.push(inp);
            }
        };

        const evade = computeEvadeVector(world, self);
        const enemy = this._selectEnemy(world, self);
        const enemyDist = enemy ? v2.distance(self.pos, enemy.pos) : Infinity;

        // 1. Check active healing/reloading state
        const actionType = self.actionType || 0;
        const isHealing = actionType === GAME_CONFIG.Action.UseItem;
        const isReloading = actionType === GAME_CONFIG.Action.Reload || actionType === GAME_CONFIG.Action.ReloadAlt;

        // 2. Gas & Grenade Priority
        const inGas = world.isInGas(self.pos, 3);
        const safeCircle = world.getSafeGasCircle();

        // 3. Health / Boost management
        const inv = self.inventory || {};
        const hp = self.health !== undefined ? self.health : 100;
        const boost = self.boost !== undefined ? self.boost : 0;
        const nearThreat = enemy && enemyDist < 16;

        if (!isHealing && now - this.lastActionAt.use >= 450) {
            if (hp < 70 && (!nearThreat || hp < 40)) {
                if ((inv.healthkit || 0) > 0 && hp < 55) {
                    useItem = "healthkit";
                    this.lastActionAt.use = now;
                } else if ((inv.bandage || 0) > 0) {
                    useItem = "bandage";
                    this.lastActionAt.use = now;
                }
            } else if (boost < 60 && !nearThreat) {
                if ((inv.painkiller || 0) > 0 && boost < 50) {
                    useItem = "painkiller";
                    this.lastActionAt.use = now;
                } else if ((inv.soda || 0) > 0) {
                    useItem = "soda";
                    this.lastActionAt.use = now;
                }
            }
        }

        // Upgrade scope only if useItem isn't needed for healing/boosting this tick
        if (!useItem && now - this.lastActionAt.scope >= 1100) {
            for (let i = 0; i < SCOPE_ORDER.length; i++) {
                const sc = SCOPE_ORDER[i];
                if ((inv[sc] || 0) > 0 && self.scope !== sc) {
                    useItem = sc;
                    this.lastActionAt.scope = now;
                    break;
                }
            }
        }

        // 4. Weapon selection & Reloading
        const curSlot = self.curWeapIdx !== undefined ? self.curWeapIdx : 2;
        const weapons = self.weapons || [];
        const curWeapon = weapons[curSlot] || { type: "fists", ammo: 0 };
        const curGunDef = curSlot <= 1 ? GUN_DEFS[curWeapon.type] : null;

        let targetHit = null;
        let hasLOS = false;
        let ricochetShot = null;

        if (enemy) {
            const bDef = curGunDef ? getGunBulletDef(curWeapon.type) : null;
            const speed = (bDef && bDef.speed) || 95;
            const lead = solveLeadIntercept(self.pos, enemy.pos, enemy.vel, speed, this.latencyMs / 1000);
            const directBlock = raycastObstacles(world.obstacles, self.pos, lead.pos, self.layer);
            hasLOS = !directBlock || directBlock.dist >= v2.distance(self.pos, lead.pos) - 0.5;
            targetHit = lead.pos;

            if (!hasLOS && curSlot <= 1 && enemyDist <= 55) {
                ricochetShot = findRicochetShot(world, self.pos, enemy.pos, self.layer, (bDef && bDef.distance) || 75);
            }
        }

        const desiredSlot = chooseWeaponSlot(self, enemyDist, hasLOS || !!ricochetShot);
        if (desiredSlot !== curSlot && now - this.lastActionAt.equip >= 160) {
            const slotInputs = [
                GAME_CONFIG.Input.EquipPrimary,
                GAME_CONFIG.Input.EquipSecondary,
                GAME_CONFIG.Input.EquipMelee,
                GAME_CONFIG.Input.EquipThrowable,
            ];
            addInput(slotInputs[desiredSlot]);
            this.lastActionAt.equip = now;
        }

        // Auto-reload when safe or empty
        if (curSlot <= 1 && curGunDef && !isReloading && now - this.lastActionAt.reload >= 400) {
            const reserve = inv[curGunDef.ammo] || 0;
            const needUrgent = curWeapon.ammo === 0 && reserve > 0;
            const needTopOff = !enemy && curWeapon.ammo < curGunDef.maxClip && reserve > 0;
            if (needUrgent || needTopOff) {
                addInput(GAME_CONFIG.Input.Reload);
                this.lastActionAt.reload = now;
            }
        }

        // 5. High-level Goal & Mode Arbitration
        const nearbyLoot = this._pickBestLoot(world, self, now, enemy ? 14 : 48);

        if (evade.grenadeThreat) {
            mode = "GRENADE_EVADE";
            goal = evade.grenadeThreat.type;
            goalPos = {
                x: self.pos.x + evade.dir.x * 16,
                y: self.pos.y + evade.dir.y * 16,
            };
        } else if (inGas) {
            mode = "GAS_ROTATE";
            goal = "safe_zone";
            goalPos = safeCircle.pos;
        } else if (isHealing || (hp < 45 && useItem)) {
            mode = "HEAL_RETREAT";
            goal = useItem || "healing";
            if (enemy) {
                const away = v2.normalizeSafe(v2.sub(self.pos, enemy.pos), { x: 1, y: 0 });
                goalPos = { x: self.pos.x + away.x * 20, y: self.pos.y + away.y * 20 };
            } else {
                goalPos = nearbyLoot ? nearbyLoot.pos : safeCircle.pos;
            }
        } else if (enemy && (hasLOS || ricochetShot || enemyDist <= 38)) {
            mode = "COMBAT";
            goal = enemy.name || `player_${enemy.__id}`;

            // Team danger ping when entering combat with far teammates
            const teammates = world.getTeammates();
            if (teammates.length > 0 && now - this.lastActionAt.ping >= 12000) {
                const farMate = teammates.some((m) => v2.distance(self.pos, m.pos) > 26);
                if (farMate) {
                    ping = { type: "ping_danger", pos: v2.copy(enemy.pos) };
                    this.lastActionAt.ping = now;
                }
            }

            if (!sameLayer(enemy.layer, self.layer)) {
                goalPos = findNearestStair(world, self.pos) || enemy.pos;
            } else if (desiredSlot === 2) {
                // Melee rush
                goalPos = enemy.pos;
                aimDir = v2.normalizeSafe(v2.sub(enemy.pos, self.pos), aimDir);
                aimDist = Math.min(8, enemyDist);
                const mDef = MELEE_DEFS[curWeapon.type];
                const reach = ((mDef && mDef.rad) || 1.0) + 2.3;
                if (enemyDist <= reach && curSlot === 2) {
                    wantFire = true;
                }
            } else {
                // Firearm combat spacing & strafing
                const idealRange = getWeaponIdealRange(curWeapon.type);
                const toEnemy = v2.normalizeSafe(v2.sub(enemy.pos, self.pos), { x: 1, y: 0 });
                const strafeSign = Math.floor(now / 900) % 2 === 0 ? 1 : -1;
                const perp = { x: -toEnemy.y * strafeSign, y: toEnemy.x * strafeSign };
                let radial = 0;
                if (enemyDist > idealRange + 3) radial = 0.85;
                else if (enemyDist < idealRange - 4) radial = -0.75;

                goalPos = {
                    x: self.pos.x + (toEnemy.x * radial + perp.x * 0.75) * 10,
                    y: self.pos.y + (toEnemy.y * radial + perp.y * 0.75) * 10,
                };

                if (hasLOS && targetHit) {
                    aimDir = v2.normalizeSafe(v2.sub(targetHit, self.pos), aimDir);
                    aimDist = Math.min(60, v2.distance(self.pos, targetHit));
                    if (curSlot <= 1 && curWeapon.ammo > 0) {
                        wantFire = true;
                    }
                } else if (ricochetShot) {
                    aimDir = v2.normalizeSafe(v2.sub(ricochetShot.aimPos, self.pos), aimDir);
                    aimDist = Math.min(60, v2.distance(self.pos, ricochetShot.aimPos));
                    if (curSlot <= 1 && curWeapon.ammo > 0) {
                        wantFire = true;
                    }
                } else {
                    aimDir = toEnemy;
                    aimDist = Math.min(40, enemyDist);
                }
            }
        } else if (nearbyLoot) {
            mode = "LOOT";
            goal = nearbyLoot.type;
            goalPos = nearbyLoot.pos;
            aimDir = v2.normalizeSafe(v2.sub(nearbyLoot.pos, self.pos), aimDir);
            aimDist = 12;
        } else {
            const hasGun = !!((weapons[0] && weapons[0].type) || (weapons[1] && weapons[1].type));
            const crate = !hasGun ? this._pickBreakableCrate(world, self, now) : null;
            if (crate) {
                mode = "BREACH";
                goal = crate.type;
                goalPos = crate.pos;
                const dCrate = v2.distance(self.pos, crate.pos);
                aimDir = v2.normalizeSafe(v2.sub(crate.pos, self.pos), aimDir);
                aimDist = Math.min(10, dCrate);
                if (dCrate <= 3.6 && curSlot === 2) {
                    wantFire = true;
                }
            } else {
                const explore = pickExploreGoal(world, self, this.visitedLandmarks, now);
                mode = "ROAM";
                goal = explore.key;
                goalPos = explore.pos;
                aimDir = v2.normalizeSafe(v2.sub(explore.pos, self.pos), aimDir);
                aimDist = 20;
            }
        }

        // 6. Stuck detection & recovery
        if (this.lastPosCheckAt === 0) {
            this.lastPosCheckAt = now;
            this.lastPosCheckVec = v2.copy(self.pos);
        } else if (now - this.lastPosCheckAt >= 1100) {
            const moved = v2.distance(self.pos, this.lastPosCheckVec);
            if (moved < 0.7 && goalPos && v2.distance(self.pos, goalPos) > 2.5) {
                const ang = Math.atan2(goalPos.y - self.pos.y, goalPos.x - self.pos.x) + (Math.random() < 0.5 ? 1.35 : -1.35);
                this.unstuckDir = { x: Math.cos(ang), y: Math.sin(ang) };
                this.unstuckUntil = now + 750;
            }
            this.lastPosCheckAt = now;
            this.lastPosCheckVec = v2.copy(self.pos);
        }

        if (now < this.unstuckUntil) {
            goalPos = {
                x: self.pos.x + this.unstuckDir.x * 12,
                y: self.pos.y + this.unstuckDir.y * 12,
            };
        }

        // 7. Compute radial steering & door/breach interactions
        const steering = computeSteering(world, self, goalPos, {
            evadeDir: evade.dir,
            evadeWeight: evade.active ? 2.5 * evade.urgency : 0,
            ignoreGasPenalty: inGas,
            allowClosePlayer: desiredSlot === 2 && mode === "COMBAT",
        });

        // Break crate blocking our path if safe
        if (!wantFire && steering.breachTarget && !enemy) {
            const obs = steering.breachTarget;
            aimDir = v2.normalizeSafe(v2.sub(obs.pos, self.pos), aimDir);
            aimDist = 4;
            if (curSlot !== 2 && now - this.lastActionAt.equip >= 160) {
                addInput(GAME_CONFIG.Input.EquipMelee);
                this.lastActionAt.equip = now;
            } else if (curSlot === 2) {
                wantFire = true;
            }
        }

        // 8. Interact with closest loot or unlocked closed door
        const closestLoot = world.getClosestLoot();
        if (
            closestLoot &&
            !world.isBlacklisted(`loot_${closestLoot.__id}`, now) &&
            scoreLoot(self, closestLoot) > 0 &&
            now - this.lastActionAt.interact >= 120
        ) {
            addInput(GAME_CONFIG.Input.Interact);
            this.lastActionAt.interact = now;
        } else if (steering.wantInteract && now - this.lastActionAt.interact >= 220) {
            addInput(GAME_CONFIG.Input.Interact);
            this.lastActionAt.interact = now;
        }

        // 9. Tick-rate-independent firing signal
        const activeWeaponType = (weapons[curSlot] && weapons[curSlot].type) || "fists";
        const fire = this.fireCtrl.compute(wantFire, activeWeaponType, curSlot === 2, now);

        return {
            moveDir: steering.moveDir,
            aimDir,
            aimDist,
            shootStart: fire.shootStart,
            shootHold: fire.shootHold,
            inputs,
            useItem,
            emote,
            ping,
            mode,
            goal,
        };
    }
}
