// Data-Driven Weapon Scoring, Loot Utility, and Tick-Rate-Independent Fire Controller

import {
    BAG_SIZES,
    BULLET_DEFS,
    GEAR_DEFS,
    GUN_DEFS,
    LOOT_ITEM_TYPES,
    MELEE_DEFS,
} from "../defsData.mjs";

export function getBackpackLevel(backpackType) {
    const def = GEAR_DEFS[backpackType];
    return def && def.level !== undefined ? def.level : 0;
}

export function getBagCap(itemType, backpackLevel) {
    const arr = BAG_SIZES[itemType];
    if (!arr) return 0;
    const idx = Math.max(0, Math.min(arr.length - 1, backpackLevel || 0));
    return arr[idx];
}

export function getGunBulletDef(gunType) {
    const g = GUN_DEFS[gunType];
    if (!g || !g.bulletType) return null;
    return BULLET_DEFS[g.bulletType] || null;
}

/**
 * Computes a tactical DPS/versatility score for a gun directly from GUN_DEFS & BULLET_DEFS.
 */
export function scoreGun(gunType, clipAmmo = 1, reserveAmmo = 0) {
    if (!gunType) return 0;
    const g = GUN_DEFS[gunType];
    if (!g) return 0;
    if (g.outsideOnly && gunType.includes("flare")) return 5; // flare gun has low combat score

    const b = BULLET_DEFS[g.bulletType];
    const dmgPerShot = ((b && b.damage) || 10) * (g.bulletCount || 1);
    const delay = Math.max(0.038, g.fireDelay || 0.12);
    const burst = g.fireMode === "burst" ? (g.burstCount || 3) : 1;
    const rawDps = (dmgPerShot * burst) / delay;
    const rangeFactor = Math.min(1.4, Math.max(0.5, ((b && b.distance) || 80) / 100));
    const autoBonus = g.fireMode === "auto" ? 1.15 : 1.0;
    const dualBonus = g.isDual ? 1.15 : 1.0;

    let score = Math.min(240, rawDps * 0.45) * rangeFactor * autoBonus * dualBonus;
    if (clipAmmo <= 0 && reserveAmmo <= 0) score *= 0.15;
    else if (clipAmmo <= 0 && reserveAmmo > 0) score *= 0.7;
    return score;
}

export function getWeaponIdealRange(gunType) {
    const g = GUN_DEFS[gunType];
    const b = g ? BULLET_DEFS[g.bulletType] : null;
    if (!g || !b) return 18;
    if (g.ammo === "12gauge") return 11;
    if (g.ammo === "9mm" || g.ammo === "45acp") return Math.min(22, b.distance * 0.45);
    return Math.min(34, b.distance * 0.35);
}

/**
 * Chooses the best weapon slot (0=primary, 1=secondary, 2=melee) for current state.
 */
export function chooseWeaponSlot(self, distToEnemy = Infinity, hasLineOfSight = true) {
    const weapons = self.weapons || [];
    const inv = self.inventory || {};

    let bestSlot = -1;
    let bestScore = -1;
    for (let slot = 0; slot <= 1; slot++) {
        const w = weapons[slot];
        if (!w || !w.type) continue;
        const g = GUN_DEFS[w.type];
        if (!g) continue;
        const reserve = inv[g.ammo] || 0;
        if (w.ammo <= 0 && reserve <= 0) continue;

        let s = scoreGun(w.type, w.ammo, reserve);
        // Prefer shotgun/SMG at very close range, rifle/DMR at medium-long range
        if (distToEnemy < 10 && g.ammo === "12gauge") s *= 1.35;
        if (distToEnemy > 26 && g.ammo === "12gauge") s *= 0.45;
        if (w.ammo === 0 && distToEnemy < 6) s *= 0.25;
        if (s > bestScore) {
            bestScore = s;
            bestSlot = slot;
        }
    }

    if (bestSlot !== -1 && (distToEnemy > 3.2 || !hasLineOfSight || bestScore > 25)) {
        return bestSlot;
    }
    return 2; // Melee fallback
}

/**
 * Evaluates utility of a ground Loot item for `self`. Returns <= 0 if unneeded.
 */
export function scoreLoot(self, loot) {
    if (!loot || !loot.type) return 0;
    const id = loot.type;
    const cat = LOOT_ITEM_TYPES[id];
    if (!cat) return 0;

    const inv = self.inventory || {};
    const packLvl = getBackpackLevel(self.backpack);
    const weapons = self.weapons || [];

    if (cat === "gun") {
        const newScore = scoreGun(id, 10, 30);
        if (newScore <= 8) return 0;
        const w0 = weapons[0] && weapons[0].type;
        const w1 = weapons[1] && weapons[1].type;
        if (!w0 || !w1) {
            return 75 + newScore * 0.25;
        }
        const g0 = GUN_DEFS[w0];
        const g1 = GUN_DEFS[w1];
        const cur0 = scoreGun(w0, weapons[0].ammo, (g0 && inv[g0.ammo]) || 0);
        const cur1 = scoreGun(w1, weapons[1].ammo, (g1 && inv[g1.ammo]) || 0);
        const weaker = Math.min(cur0, cur1);
        if (w0 === id || w1 === id) {
            if (GUN_DEFS[id] && GUN_DEFS[id].dualWieldType) return 60;
            return 0;
        }
        return newScore > weaker * 1.18 ? 45 + (newScore - weaker) * 0.2 : 0;
    }

    if (cat === "helmet") {
        const curLvl = (GEAR_DEFS[self.helmet] && GEAR_DEFS[self.helmet].level) || 0;
        const newLvl = (GEAR_DEFS[id] && GEAR_DEFS[id].level) || 0;
        return newLvl > curLvl ? 55 + (newLvl - curLvl) * 18 : 0;
    }
    if (cat === "chest") {
        const curLvl = (GEAR_DEFS[self.chest] && GEAR_DEFS[self.chest].level) || 0;
        const newLvl = (GEAR_DEFS[id] && GEAR_DEFS[id].level) || 0;
        return newLvl > curLvl ? 58 + (newLvl - curLvl) * 18 : 0;
    }
    if (cat === "backpack") {
        const newLvl = (GEAR_DEFS[id] && GEAR_DEFS[id].level) || 0;
        return newLvl > packLvl ? 52 + (newLvl - packLvl) * 15 : 0;
    }
    if (cat === "scope") {
        if (id === "1xscope" || self.scope === id || (inv[id] || 0) > 0) return 0;
        const lvl = (GEAR_DEFS[id] && GEAR_DEFS[id].level) || 1;
        return 35 + Math.min(30, lvl * 3);
    }
    if (cat === "heal") {
        const cap = getBagCap(id, packLvl);
        const cur = inv[id] || 0;
        if (cur >= cap) return 0;
        const needMult = self.health < 70 ? 1.8 : 1.0;
        return (id === "healthkit" ? 48 : 34) * needMult;
    }
    if (cat === "boost") {
        const cap = getBagCap(id, packLvl);
        const cur = inv[id] || 0;
        if (cur >= cap) return 0;
        return id === "painkiller" ? 36 : 28;
    }
    if (cat === "ammo") {
        const cap = getBagCap(id, packLvl);
        const cur = inv[id] || 0;
        if (cur >= cap) return 0;
        const g0 = weapons[0] && weapons[0].type && GUN_DEFS[weapons[0].type];
        const g1 = weapons[1] && weapons[1].type && GUN_DEFS[weapons[1].type];
        const matchesEquipped = (g0 && g0.ammo === id) || (g1 && g1.ammo === id);
        return matchesEquipped ? (cur < 30 ? 50 : 28) : 12;
    }
    if (cat === "throwable") {
        const cap = getBagCap(id, packLvl);
        const cur = inv[id] || 0;
        if (cur >= cap) return 0;
        return id === "frag" || id === "mirv" ? 26 : 14;
    }

    return 0;
}

/**
 * Tick-rate-independent firing controller for auto, single, burst, and melee weapons.
 */
export class FireController {
    constructor() {
        this.holding = false;
        this.nextPulseAt = 0;
        this.pulseDown = false;
    }

    reset() {
        this.holding = false;
        this.nextPulseAt = 0;
        this.pulseDown = false;
    }

    compute(wantFire, weaponType, isMelee, now) {
        if (!wantFire) {
            this.reset();
            return { shootStart: false, shootHold: false };
        }

        if (isMelee) {
            const mDef = MELEE_DEFS[weaponType];
            const rawCd = mDef && mDef.cooldownTime !== undefined ? mDef.cooldownTime : 0.25;
            const cdMs = Math.max(80, rawCd * 1000 * 0.9);
            if (!this.pulseDown && now >= this.nextPulseAt) {
                this.pulseDown = true;
                this.nextPulseAt = now + cdMs;
                return { shootStart: true, shootHold: true };
            }
            this.pulseDown = false;
            return { shootStart: false, shootHold: false };
        }

        const gDef = GUN_DEFS[weaponType];
        if (!gDef || gDef.fireMode === "auto") {
            const start = !this.holding;
            this.holding = true;
            return { shootStart: start, shootHold: true };
        }

        // Single / burst weapons: clean pulse respecting fireDelay across any tick rate
        const burstExtra = gDef.fireMode === "burst" ? ((gDef.burstCount || 3) * (gDef.burstDelay || 0.05)) : 0;
        const cycleMs = Math.max(70, (gDef.fireDelay + burstExtra) * 1000 * 0.95);
        if (!this.pulseDown && now >= this.nextPulseAt) {
            this.pulseDown = true;
            this.nextPulseAt = now + cycleMs;
            return { shootStart: true, shootHold: true };
        }
        this.pulseDown = false;
        return { shootStart: false, shootHold: false };
    }
}
