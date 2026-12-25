// Pure World-Space World State for Survev Standalone AI
// Reconstructs live match state directly from Survev binary WebSocket messages.

import {
    BAG_SIZES,
    BUILDING_DEFS,
    BULLET_DEFS,
    FACTION_MAPS,
    GAME_CONFIG,
    LOOT_ITEM_TYPES,
    OBSTACLE_DEFS,
    STRUCTURE_DEFS,
} from "../defsData.mjs";
import { coldet, collider, math, sameLayer, v2 } from "../geom.mjs";
import { ObjectType, PickupMsgType } from "../protocol.mjs";

const PICKUP_MESSAGE_TEXT = {
    [PickupMsgType.Full]: "Not enough space!",
    [PickupMsgType.AlreadyOwned]: "Already owned!",
    [PickupMsgType.AlreadyEquipped]: "Already equipped!",
    [PickupMsgType.BetterItemEquipped]: "Better item equipped!",
    [PickupMsgType.GunCannotFire]: "Cannot pick up!",
    [PickupMsgType.MaxPerks]: "Max perks reached!",
};

function getNow() {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export class WorldState {
    constructor() {
        this.reset();
    }

    reset() {
        this.joined = false;
        this.gameOver = false;
        this.teamMode = 1;
        this.localId = 0;
        this.activeId = 0;
        this.factionMode = false;

        this.map = {
            loaded: false,
            mapLoaded: false,
            name: "",
            mapName: "",
            seed: 0,
            width: 512,
            height: 512,
            shoreInset: 16,
            grassInset: 8,
            places: [],
            objects: [],
            rivers: [],
            mapData: {
                mapName: "",
                places: [],
                objects: [],
            },
            isInOcean: (pos) => {
                if (!pos || !this.map.loaded) return false;
                const pad = this.map.shoreInset || 16;
                return (
                    pos.x < pad ||
                    pos.x > this.map.width - pad ||
                    pos.y < pad ||
                    pos.y > this.map.height - pad
                );
            },
        };

        this.gas = {
            mode: 0,
            duration: 0,
            circleOld: { pos: { x: 256, y: 256 }, rad: 400 },
            circleNew: { pos: { x: 256, y: 256 }, rad: 400 },
            circleT: 0,
        };

        this.idToObj = new Map();
        this.players = [];
        this.obstacles = [];
        this.buildings = [];
        this.structures = [];
        this.loots = [];
        this.projectiles = [];
        this.airdrops = [];
        this.bullets = [];

        this.playerInfo = Object.create(null);
        this.teamInfo = Object.create(null);
        this.groupInfo = Object.create(null);
        this.playerStatus = Object.create(null);
        this.teamPings = [];
        this.blacklist = new Map();

        this.lastBulletStepAt = 0;
        this.lastSimStepAt = 0;
        this.pickupMessage = null;
        this.kills = 0;
        this.dead = false;
    }

    onJoined(msg) {
        this.joined = true;
        this.teamMode = msg.teamMode;
        this.localId = msg.playerId;
        this.activeId = msg.playerId;
    }

    onMap(msg) {
        this.factionMode = FACTION_MAPS.includes(msg.mapName);
        this.map.loaded = true;
        this.map.mapLoaded = true;
        this.map.name = msg.mapName;
        this.map.mapName = msg.mapName;
        this.map.seed = msg.seed;
        this.map.width = msg.width;
        this.map.height = msg.height;
        this.map.shoreInset = msg.shoreInset || 16;
        this.map.grassInset = msg.grassInset || 8;
        this.map.places = msg.places || [];
        this.map.objects = msg.objects || [];
        this.map.rivers = msg.rivers || [];
        this.map.mapData = {
            mapName: msg.mapName,
            places: this.map.places,
            objects: this.map.objects,
        };
    }

    onKill(msg) {
        if (msg.killCreditId === this.localId && msg.killed && msg.targetId !== this.localId) {
            this.kills = msg.killerKills;
        }
        if (msg.targetId === this.localId && msg.killed) {
            this.dead = true;
        }
    }

    onPickup(msg, now = getNow()) {
        const text = PICKUP_MESSAGE_TEXT[msg.type];
        if (!text) return;
        this.pickupMessage = {
            text,
            expiresAt: now + 1600,
        };
        const closest = this.getClosestLoot();
        if (closest) {
            this.markUnreachable(`loot_${closest.__id}`, now, 10000);
        }
    }

    onGameOver(msg) {
        this.gameOver = true;
        if (!msg.gameOver) {
            this.dead = true;
        }
    }

    markUnreachable(key, now = getNow(), ttlMs = 10000) {
        this.blacklist.set(key, now + ttlMs);
    }

    isBlacklisted(key, now = getNow()) {
        const exp = this.blacklist.get(key);
        if (!exp) return false;
        if (now >= exp) {
            this.blacklist.delete(key);
            return false;
        }
        return true;
    }

    onUpdate(msg, now = getNow()) {
        if (msg.activePlayerIdDirty) {
            this.activeId = msg.activePlayerId;
        }

        let infoChanged = false;
        for (let i = 0; i < msg.playerInfos.length; i++) {
            const info = msg.playerInfos[i];
            this.playerInfo[info.playerId] = info;
            infoChanged = true;
        }
        for (let i = 0; i < msg.deletedPlayerIds.length; i++) {
            const pid = msg.deletedPlayerIds[i];
            delete this.playerInfo[pid];
            delete this.playerStatus[pid];
            infoChanged = true;
        }
        if (infoChanged) {
            this._recomputeTeamData();
        }

        if (msg.playerStatusDirty) {
            const activeInfo = this.playerInfo[this.activeId];
            if (activeInfo) {
                this._updatePlayerStatus(activeInfo.teamId, msg.playerStatus);
            }
        }
        if (msg.groupStatusDirty) {
            const activeInfo = this.playerInfo[this.activeId];
            if (activeInfo) {
                this._updateGroupStatus(activeInfo.groupId, msg.groupStatus);
            }
        }

        for (let i = 0; i < msg.delObjIds.length; i++) {
            const delId = msg.delObjIds[i];
            const oldObj = this.idToObj.get(delId);
            if (oldObj) oldObj.active = false;
            this.idToObj.delete(delId);
        }

        for (let i = 0; i < msg.fullObjects.length; i++) {
            const raw = msg.fullObjects[i];
            this._applyObject(raw.__type, raw.__id, raw, true, now);
        }
        for (let i = 0; i < msg.partObjects.length; i++) {
            const raw = msg.partObjects[i];
            this._applyObject(raw.__type, raw.__id, raw, false, now);
        }

        const self = this.getSelf();
        if (self) {
            this._applyActivePlayerData(self, msg.activePlayerData);
        }

        if (msg.gasDirty && msg.gasData) {
            this.gas.mode = msg.gasData.mode;
            this.gas.duration = msg.gasData.duration;
            this.gas.circleOld = { pos: v2.copy(msg.gasData.posOld), rad: msg.gasData.radOld };
            this.gas.circleNew = { pos: v2.copy(msg.gasData.posNew), rad: msg.gasData.radNew };
        }
        if (msg.gasTDirty) {
            this.gas.circleT = msg.gasT;
        }

        if (msg.bullets.length > 0) {
            for (let i = 0; i < msg.bullets.length; i++) {
                const b = msg.bullets[i];
                const bDef = BULLET_DEFS[b.bulletType];
                if (!bDef || bDef.addFlare) continue;
                const variance = 1 + b.varianceT * (bDef.variance || 0);
                const distAdj = math.remap(b.distAdjIdx, 0, 16, -1, 1);
                let maxDist = bDef.distance / Math.pow(GAME_CONFIG.bulletReflectDistDecay, b.reflectCount || 0);
                if (b.clipDistance) maxDist = b.distance;
                maxDist = Math.max(1, maxDist * variance + distAdj) * (b.distanceMult || 1);
                const speed = bDef.speed * variance * (b.speedMult || 1);
                this.bullets.push({
                    alive: true,
                    collided: false,
                    isNew: true,
                    scale: 1,
                    playerId: b.playerId,
                    startPos: v2.copy(b.pos),
                    pos: v2.copy(b.pos),
                    dir: v2.normalize(b.dir),
                    layer: b.layer,
                    speed,
                    distance: maxDist,
                    damageSelf: !!bDef.damageSelf,
                    reflectCount: b.reflectCount || 0,
                    reflectObjId: b.reflectObjId || 0,
                    traveled: 0,
                    spawnedAt: now,
                    deadAt: 0,
                });
            }
        }

        if (msg.emotes.length > 0) {
            const myInfo = this.playerInfo[this.activeId];
            for (let i = 0; i < msg.emotes.length; i++) {
                const e = msg.emotes[i];
                if (!e.isPing || !e.pos || e.playerId === this.activeId) continue;
                const senderInfo = this.playerInfo[e.playerId];
                const sameTeam = !myInfo || !senderInfo ||
                    (myInfo.teamId && myInfo.teamId === senderInfo.teamId) ||
                    (myInfo.groupId && myInfo.groupId === senderInfo.groupId);
                if (!sameTeam) continue;
                this.teamPings.push({
                    id: `${e.type}_${e.playerId}_${Math.round(e.pos.x)}_${Math.round(e.pos.y)}`,
                    type: e.type,
                    pos: v2.copy(e.pos),
                    playerId: e.playerId,
                    receivedAt: now,
                });
                if (this.teamPings.length > 24) {
                    this.teamPings.shift();
                }
            }
        }

        this._rebuildPools();
    }

    stepSimulation(now = getNow()) {
        const dtSim = this.lastSimStepAt > 0
            ? Math.min(0.1, Math.max(0.001, (now - this.lastSimStepAt) / 1000))
            : 0.03;
        this.lastSimStepAt = now;

        const self = this.getSelf();
        if (self && self.action && self.actionType !== 0) {
            self.action.type = self.actionType;
            self.action.item = self.actionItem || "";
            if (self.action.duration > 0) {
                self.action.time = Math.min(self.action.duration + 0.05, (self.action.time || 0) + dtSim);
            }
        }

        this.stepBullets(now);
    }

    stepBullets(now = getNow()) {
        if (this.lastBulletStepAt <= 0) {
            this.lastBulletStepAt = now;
            return;
        }
        const dt = Math.min(0.1, Math.max(0.001, (now - this.lastBulletStepAt) / 1000));
        this.lastBulletStepAt = now;
        if (this.bullets.length === 0) return;

        const kept = [];
        for (let i = 0; i < this.bullets.length; i++) {
            const b = this.bullets[i];
            if (!b.alive || b.collided) {
                if (b.collided && now - (b.deadAt || now) < 400) {
                    kept.push(b);
                }
                continue;
            }

            const step = b.speed * dt;
            const nextPos = {
                x: b.pos.x + b.dir.x * step,
                y: b.pos.y + b.dir.y * step,
            };

            let bestT = 1.1;
            let hitPos = null;

            for (let j = 0; j < this.obstacles.length; j++) {
                const obs = this.obstacles[j];
                if (!obs || !obs.active || obs.dead || !obs.collidable || obs.isBush) continue;
                if (typeof obs.height === "number" && obs.height < 0.25) continue;
                if (!sameLayer(obs.layer || 0, b.layer || 0)) continue;
                if (!obs.collider) continue;
                const hit = collider.intersectSegment(obs.collider, b.pos, nextPos);
                if (hit) {
                    const t = Math.hypot(hit.point.x - b.pos.x, hit.point.y - b.pos.y) / Math.max(1e-5, step);
                    if (t < bestT) {
                        bestT = t;
                        hitPos = hit.point;
                    }
                }
            }

            for (let j = 0; j < this.players.length; j++) {
                const pl = this.players[j];
                if (!pl || pl.dead) continue;
                if (pl.__id === b.playerId && !b.damageSelf) continue;
                if (!sameLayer(pl.layer || 0, b.layer || 0)) continue;
                const hit = coldet.intersectSegmentCircle(b.pos, nextPos, pl.pos, 1.0);
                if (hit) {
                    const t = Math.hypot(hit.point.x - b.pos.x, hit.point.y - b.pos.y) / Math.max(1e-5, step);
                    if (t < bestT) {
                        bestT = t;
                        hitPos = hit.point;
                    }
                }
            }

            if (hitPos) {
                b.pos.x = hitPos.x;
                b.pos.y = hitPos.y;
                b.alive = false;
                b.collided = true;
                b.deadAt = now;
                kept.push(b);
                continue;
            }

            b.traveled += step;
            b.pos.x = nextPos.x;
            b.pos.y = nextPos.y;
            if (b.traveled >= b.distance) {
                b.alive = false;
                continue;
            }
            kept.push(b);
        }
        this.bullets = kept;
    }

    getCurrentGasCircle() {
        const t = math.clamp(this.gas.circleT, 0, 1);
        return {
            pos: {
                x: math.lerp(t, this.gas.circleOld.pos.x, this.gas.circleNew.pos.x),
                y: math.lerp(t, this.gas.circleOld.pos.y, this.gas.circleNew.pos.y),
            },
            rad: math.lerp(t, this.gas.circleOld.rad, this.gas.circleNew.rad),
        };
    }

    getSafeGasCircle() {
        if (this.gas.mode === GAME_CONFIG.GasMode.Inactive) {
            return { pos: { x: this.map.width * 0.5, y: this.map.height * 0.5 }, rad: this.map.width };
        }
        return {
            pos: v2.copy(this.gas.circleNew.pos),
            rad: Math.max(12, this.gas.circleNew.rad),
        };
    }

    isInGas(pos, margin = 0) {
        if (this.gas.mode === GAME_CONFIG.GasMode.Inactive) return false;
        const cur = this.getCurrentGasCircle();
        const rad = Math.max(0, cur.rad - margin);
        return v2.distance(pos, cur.pos) > rad;
    }

    getSelf() {
        return this.idToObj.get(this.activeId) || this.idToObj.get(this.localId) || null;
    }

    isTeammate(playerId) {
        const self = this.getSelf();
        if (!self) return false;
        if (playerId === self.__id) return true;
        const myInfo = this.playerInfo[self.__id];
        const otherInfo = this.playerInfo[playerId];
        if (!myInfo || !otherInfo) return false;
        return (
            (myInfo.teamId > 0 && myInfo.teamId === otherInfo.teamId) ||
            (myInfo.groupId > 0 && myInfo.groupId === otherInfo.groupId)
        );
    }

    getEnemies() {
        const self = this.getSelf();
        if (!self) return [];
        const out = [];
        for (let i = 0; i < this.players.length; i++) {
            const p = this.players[i];
            if (p.__id === self.__id || p.dead) continue;
            if (this.isTeammate(p.__id)) continue;
            out.push(p);
        }
        return out;
    }

    getTeammates() {
        const self = this.getSelf();
        if (!self) return [];
        const out = [];
        for (const [pidStr, st] of Object.entries(this.playerStatus)) {
            const pid = parseInt(pidStr, 10);
            if (pid === self.__id || st.dead) continue;
            if (!this.isTeammate(pid)) continue;
            const live = this.idToObj.get(pid);
            out.push({
                id: pid,
                pos: live ? live.pos : st.pos,
                downed: live ? live.downed : st.downed,
                health: st.health !== undefined ? st.health : 100,
                layer: live ? live.layer : 0,
            });
        }
        return out;
    }

    getClosestLoot() {
        const self = this.getSelf();
        if (!self || self.dead) return null;
        let closest = null;
        let bestDistSq = Number.MAX_VALUE;
        for (let i = 0; i < this.loots.length; i++) {
            const l = this.loots[i];
            if (!sameLayer(l.layer, self.layer)) continue;
            if (l.ownerId !== 0 && l.ownerId !== self.__id) continue;
            const rad = l.rad || 1;
            const dx = self.pos.x - l.pos.x;
            const dy = self.pos.y - l.pos.y;
            const dSq = dx * dx + dy * dy;
            if (dSq < rad * rad && dSq < bestDistSq) {
                bestDistSq = dSq;
                closest = l;
            }
        }
        return closest;
    }

    _recomputeTeamData() {
        this.teamInfo = Object.create(null);
        this.groupInfo = Object.create(null);
        for (const info of Object.values(this.playerInfo)) {
            if (!this.teamInfo[info.teamId]) {
                this.teamInfo[info.teamId] = { teamId: info.teamId, playerIds: [] };
            }
            this.teamInfo[info.teamId].playerIds.push(info.playerId);
            if (!this.groupInfo[info.groupId]) {
                this.groupInfo[info.groupId] = { groupId: info.groupId, playerIds: [] };
            }
            this.groupInfo[info.groupId].playerIds.push(info.playerId);
        }
        for (const t of Object.values(this.teamInfo)) t.playerIds.sort((a, b) => a - b);
        for (const g of Object.values(this.groupInfo)) g.playerIds.sort((a, b) => a - b);
    }

    _updatePlayerStatus(teamId, playerStatus) {
        let playerIds;
        if (this.factionMode) {
            playerIds = Object.keys(this.playerInfo).map((k) => parseInt(k, 10)).sort((a, b) => a - b);
        } else {
            const team = this.teamInfo[teamId];
            if (!team) return;
            playerIds = team.playerIds;
        }
        if (playerIds.length !== playerStatus.length) return;
        for (let i = 0; i < playerIds.length; i++) {
            const pid = playerIds[i];
            const st = playerStatus[i];
            if (!st.hasData) continue;
            const prev = this.playerStatus[pid];
            this.playerStatus[pid] = {
                playerId: pid,
                pos: v2.copy(st.pos),
                visible: st.visible,
                dead: st.dead,
                downed: st.downed,
                role: st.role || "",
                health: prev && prev.health !== undefined ? prev.health : 100,
                disconnected: prev && prev.disconnected !== undefined ? prev.disconnected : false,
            };
        }
    }

    _updateGroupStatus(groupId, groupStatus) {
        const group = this.groupInfo[groupId];
        if (!group || group.playerIds.length !== groupStatus.length) return;
        for (let i = 0; i < group.playerIds.length; i++) {
            const st = this.playerStatus[group.playerIds[i]];
            if (st) {
                st.health = groupStatus[i].health;
                st.disconnected = groupStatus[i].disconnected;
            }
        }
    }

    _applyObject(type, id, raw, isFull, now) {
        let obj = this.idToObj.get(id);
        const isNew = !obj;
        if (!obj) {
            obj = { __id: id, __type: type, active: true };
            this.idToObj.set(id, obj);
        }

        switch (type) {
            case ObjectType.Player: {
                const prevPos = obj.pos ? v2.copy(obj.pos) : null;
                const prevAt = obj._posAt || 0;
                obj.pos = v2.copy(raw.pos);
                obj.dir = v2.normalize(raw.dir);
                obj._posAt = now;
                const info = this.playerInfo[id];
                obj.name = (info && info.name) || obj.name || "";

                if (!obj.vel) obj.vel = { x: 0, y: 0 };
                if (prevPos && prevAt > 0 && now > prevAt) {
                    const dt = (now - prevAt) / 1000;
                    if (dt > 0.004 && dt < 0.5) {
                        const vx = (obj.pos.x - prevPos.x) / dt;
                        const vy = (obj.pos.y - prevPos.y) / dt;
                        const speed = Math.hypot(vx, vy);
                        if (speed <= 26) {
                            const alpha = 0.45;
                            obj.vel.x = obj.vel.x * (1 - alpha) + vx * alpha;
                            obj.vel.y = obj.vel.y * (1 - alpha) + vy * alpha;
                        } else {
                            obj.vel.x = 0;
                            obj.vel.y = 0;
                        }
                    }
                }

                if (isFull) {
                    obj.outfit = raw.outfit;
                    obj.backpack = raw.backpack;
                    obj.helmet = raw.helmet;
                    obj.chest = raw.chest;
                    obj.activeWeapon = raw.activeWeapon;
                    obj.layer = raw.layer;
                    obj.dead = raw.dead;
                    obj.downed = raw.downed;
                    obj.active = !raw.dead;
                    obj.actionType = raw.actionType;
                    obj.actionItem = raw.actionItem;
                    obj.scale = raw.scale || 1;
                    if (!obj.action) obj.action = { time: 0, duration: 0, targetId: 0 };
                    if (raw.actionType === 0) {
                        obj.action.time = 0;
                        obj.action.duration = 0;
                    }
                } else if (obj.layer === undefined) {
                    obj.layer = 0;
                    obj.dead = false;
                    obj.downed = false;
                    obj.scale = 1;
                }
                break;
            }
            case ObjectType.Obstacle: {
                if (isFull) {
                    obj.type = raw.type;
                    obj.layer = raw.layer;
                    obj.healthT = raw.healthT;
                    obj.dead = raw.dead;
                    obj.isSkin = raw.isSkin;
                    obj.skinPlayerId = raw.skinPlayerId || 0;
                }
                obj.pos = v2.copy(raw.pos);
                obj.ori = raw.ori;
                obj.rot = math.oriToRad(raw.ori);
                obj.scale = raw.scale;
                obj.active = true;

                const def = OBSTACLE_DEFS[obj.type];
                if (def) {
                    obj.collider = collider.transform(def.collision, obj.pos, obj.rot, obj.scale);
                    obj.collidable = def.collidable && !obj.isSkin;
                    obj.destructible = def.destructible;
                    obj.height = def.height;
                    obj.isWall = def.isWall;
                    obj.isWindow = def.isWindow;
                    obj.isBush = def.isBush;
                    obj.reflectBullets = def.reflectBullets;
                    obj.explosive = def.explosive;
                    obj.armorPlated = def.armorPlated;
                    obj.stonePlated = def.stonePlated;
                    obj.isDoor = !!def.door;
                    obj.isButton = !!def.button;

                    obj.isPuzzlePiece = !!raw.isPuzzlePiece;
                    obj.parentBuildingId = raw.parentBuildingId || 0;
                    if (def.door && raw.door) {
                        if (!obj.door) {
                            obj.door = {
                                openOneWay: def.door.openOneWay,
                                closedPos: v2.copy(obj.pos),
                                autoOpen: def.door.autoOpen,
                                interactionRad: def.door.interactionRad,
                                seq: raw.door.seq,
                                seqOld: raw.door.seq,
                                open: raw.door.open,
                                wasOpen: raw.door.open,
                                locked: raw.door.locked,
                                wasLocked: raw.door.locked,
                                canUse: raw.door.canUse,
                            };
                        } else {
                            obj.door.wasOpen = obj.door.open;
                            obj.door.wasLocked = obj.door.locked;
                            obj.door.seqOld = obj.door.seq;
                            obj.door.open = raw.door.open;
                            obj.door.locked = raw.door.locked;
                            obj.door.canUse = raw.door.canUse;
                            obj.door.seq = raw.door.seq;
                        }
                    }
                    if (def.button && raw.button) {
                        if (!obj.button) {
                            obj.button = {
                                interactionRad: def.button.interactionRad,
                                interactionText: "game-use",
                                onOff: raw.button.onOff,
                                canUse: raw.button.canUse,
                                seq: raw.button.seq,
                                seqOld: raw.button.seq,
                                useOnce: def.button.useOnce,
                            };
                        } else {
                            obj.button.seqOld = obj.button.seq;
                            obj.button.onOff = raw.button.onOff;
                            obj.button.canUse = raw.button.canUse;
                            obj.button.seq = raw.button.seq;
                        }
                    }
                } else {
                    obj.collider = collider.createCircle(obj.pos, obj.scale || 1);
                    obj.collidable = !obj.isSkin;
                    obj.destructible = false;
                    obj.height = 1;
                    obj.isWall = false;
                    obj.isWindow = false;
                    obj.isBush = false;
                    obj.reflectBullets = false;
                    obj.explosive = false;
                    obj.armorPlated = false;
                    obj.stonePlated = false;
                    obj.isDoor = false;
                    obj.isButton = false;
                }
                break;
            }
            case ObjectType.Building: {
                if (isFull) {
                    obj.type = raw.type;
                    obj.pos = v2.copy(raw.pos);
                    obj.ori = raw.ori;
                    obj.rot = math.oriToRad(raw.ori);
                    obj.scale = 1;
                    obj.layer = raw.layer;
                }
                obj.active = true;
                obj.ceilingDead = !!raw.ceilingDead;
                obj.ceilingDamaged = !!raw.ceilingDamaged;
                obj.occupied = !!raw.occupied;
                obj.hasPuzzle = !!raw.hasPuzzle;
                if (obj.hasPuzzle && raw.puzzle) {
                    obj.puzzle = {
                        solved: !!raw.puzzle.solved,
                        errSeq: raw.puzzle.errSeq || 0,
                    };
                    obj.puzzleSolved = !!raw.puzzle.solved;
                } else {
                    obj.puzzleSolved = false;
                }
                if (isNew || isFull) {
                    const def = BUILDING_DEFS[obj.type];
                    if (def) {
                        obj.bounds = collider.transform(def.bounds, obj.pos, obj.rot, 1);
                        obj.zoomRegions = (def.zoomRegions || []).map((r) => ({
                            zoomIn: r.zoomIn ? collider.transform(r.zoomIn, obj.pos, obj.rot, 1) : null,
                            zoomOut: r.zoomOut ? collider.transform(r.zoomOut, obj.pos, obj.rot, 1) : null,
                        }));
                        obj.surfaces = (def.surfaces || []).map((s) => ({
                            type: s.type,
                            data: s.data || {},
                            colliders: (s.collision || []).map((c) => collider.transform(c, obj.pos, obj.rot, 1)),
                        }));
                    } else {
                        obj.bounds = collider.createAabbExtents(obj.pos, v2.create(4, 4));
                        obj.zoomRegions = [];
                        obj.surfaces = [];
                    }
                }
                break;
            }
            case ObjectType.Structure: {
                if (isFull) {
                    obj.type = raw.type;
                    obj.layer = 0;
                    obj.pos = v2.copy(raw.pos);
                    obj.ori = raw.ori;
                    obj.rot = math.oriToRad(raw.ori);
                    obj.scale = 1;
                    obj.active = true;
                    const def = STRUCTURE_DEFS[obj.type];
                    obj.stairs = [];
                    if (def) {
                        obj.bounds = collider.transform(def.bounds, obj.pos, obj.rot, 1);
                        for (let i = 0; i < def.stairs.length; i++) {
                            const sd = def.stairs[i];
                            const stairsCol = collider.transform(sd.collision, obj.pos, obj.rot, 1);
                            const downDir = v2.rotate(sd.downDir, obj.rot);
                            const childAabbs = coldet.splitAabb(stairsCol, downDir);
                            obj.stairs.push({
                                collision: stairsCol,
                                center: v2.add(
                                    stairsCol.min,
                                    v2.mul(v2.sub(stairsCol.max, stairsCol.min), 0.5),
                                ),
                                downDir,
                                downAabb: collider.createAabb(childAabbs[0].min, childAabbs[0].max),
                                upAabb: collider.createAabb(childAabbs[1].min, childAabbs[1].max),
                                noCeilingReveal: !!sd.noCeilingReveal,
                                lootOnly: !!sd.lootOnly,
                            });
                        }
                    }
                }
                break;
            }
            case ObjectType.Loot: {
                obj.pos = v2.copy(raw.pos);
                obj.active = true;
                if (isFull) {
                    obj.type = raw.type;
                    obj.count = raw.count;
                    obj.layer = raw.layer;
                    obj.isOld = raw.isOld;
                    obj.isPreloadedGun = raw.isPreloadedGun;
                    obj.ownerId = raw.hasOwner ? raw.ownerId : 0;
                    const itemCat = LOOT_ITEM_TYPES[obj.type];
                    obj.rad = (itemCat && GAME_CONFIG.lootRadius[itemCat]) || 1;
                }
                break;
            }
            case ObjectType.Projectile: {
                obj.pos = v2.copy(raw.pos);
                obj.posZ = raw.posZ;
                obj.dir = v2.copy(raw.dir);
                obj.active = true;
                if (isNew) obj.firstSeenAt = now;
                if (isFull) {
                    obj.type = raw.type;
                    obj.layer = raw.layer;
                }
                break;
            }
            case ObjectType.Airdrop: {
                obj.fallT = raw.fallT;
                obj.landed = raw.landed;
                obj.active = true;
                if (isFull) obj.pos = v2.copy(raw.pos);
                break;
            }
            default:
                break;
        }
    }

    _applyActivePlayerData(self, data) {
        if (!self.inventory) {
            self.health = 100;
            self.boost = 0;
            self.zoom = 28;
            self.scope = "1xscope";
            self.curWeapIdx = 2;
            self.inventory = Object.create(null);
            for (const key of Object.keys(BAG_SIZES)) {
                self.inventory[key] = 0;
            }
            self.inventory["1xscope"] = 1;
            self.weapons = [
                { type: "", ammo: 0 },
                { type: "", ammo: 0 },
                { type: "fists", ammo: 0 },
                { type: "", ammo: 0 },
            ];
            if (!self.action) self.action = { time: 0, duration: 0, targetId: 0 };
        }
        if (data.healthDirty) self.health = data.health;
        if (data.boostDirty) self.boost = data.boost;
        if (data.zoomDirty) self.zoom = data.zoom;
        if (data.actionDirty && data.action) {
            self.action = { ...data.action };
        }
        if (data.inventoryDirty) {
            self.scope = data.scope;
            self.inventory = data.inventory;
        }
        if (data.weapsDirty) {
            self.curWeapIdx = data.curWeapIdx;
            self.weapons = data.weapons;
        }
    }

    _rebuildPools() {
        this.players.length = 0;
        this.obstacles.length = 0;
        this.buildings.length = 0;
        this.structures.length = 0;
        this.loots.length = 0;
        this.projectiles.length = 0;
        this.airdrops.length = 0;

        for (const obj of this.idToObj.values()) {
            switch (obj.__type) {
                case ObjectType.Player:
                    if (!obj.dead) this.players.push(obj);
                    break;
                case ObjectType.Obstacle:
                    this.obstacles.push(obj);
                    break;
                case ObjectType.Building:
                    this.buildings.push(obj);
                    break;
                case ObjectType.Structure:
                    this.structures.push(obj);
                    break;
                case ObjectType.Loot:
                    this.loots.push(obj);
                    break;
                case ObjectType.Projectile:
                    this.projectiles.push(obj);
                    break;
                case ObjectType.Airdrop:
                    this.airdrops.push(obj);
                    break;
                default:
                    break;
            }
        }
    }
}
