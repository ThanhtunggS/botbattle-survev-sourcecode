// Browser-Faithful Bridge between WebSocket WorldState and ~/survev_freefireaim_extension Brain

import { math, v2 } from "../geom.mjs";
import { GAME_CONFIG } from "../defsData.mjs";
import { Constants, ObjectType } from "../protocol.mjs";
import { createExtensionBotBrain } from "./extensionBrainFactory.mjs";

const VIEW_W = 1280;
const VIEW_H = 720;
const VIEW_HALF_W = VIEW_W * 0.5;
const VIEW_HALF_H = VIEW_H * 0.5;
const PPU = 16;

function getNow() {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export class ExtensionBrainBridge {
    constructor(opts = {}) {
        this.storageMap = new Map();
        this.playerWrappers = new Map(); // playerId -> wrapper (preserves identity across ticks)
        this.queuedInputs = [];
        this.queuedUseItem = "";
        this.queuedEmote = null;
        this.queuedPing = null;
        this.prevMouseDown = false;
        this.lastTickAt = 0;

        this.currentWorld = null;
        this.currentNow = getNow();
        this.latencyMs = opts.latencyMs || 45;

        this.inputMock = {
            keys: {},
            keysOld: {},
            mousePos: { x: VIEW_HALF_W + 160, y: VIEW_HALF_H },
            mouseButtons: { 0: false },
            mouseButtonsOld: { 0: false },
        };

        this.cameraMock = {
            m_pos: { x: 256, y: 256 },
            m_ppu: PPU,
            m_zoom: 40 / 28,
            m_targetZoom: 40 / 28,
            m_screenWidth: VIEW_W,
            m_screenHeight: VIEW_H,
            m_z() {
                return this.m_ppu * this.m_zoom;
            },
            m_pointToScreen(pt) {
                const z = this.m_ppu * this.m_zoom;
                return {
                    x: this.m_screenWidth * 0.5 + (pt.x - this.m_pos.x) * z,
                    y: this.m_screenHeight * 0.5 - (pt.y - this.m_pos.y) * z,
                };
            },
            m_screenToPoint(scr) {
                const z = this.m_ppu * this.m_zoom;
                return {
                    x: this.m_pos.x + (scr.x - this.m_screenWidth * 0.5) / z,
                    y: this.m_pos.y + (this.m_screenHeight * 0.5 - scr.y) / z,
                };
            },
        };

        this.mapMock = {
            mapLoaded: false,
            mapName: "",
            width: 512,
            height: 512,
            mapData: {
                mapName: "",
                places: [],
                objects: [],
            },
            isInOcean: () => false,
            m_obstaclePool: { m_pool: [] },
            m_buildingPool: { m_pool: [] },
            m_structurePool: { m_pool: [] },
        };

        this.playerBarnMock = {
            playerPool: { m_pool: [] },
            playerInfo: {},
            playerStatus: {},
            getGroupInfo: (groupId) => {
                if (!this.currentWorld || !this.currentWorld.groupInfo) return null;
                return this.currentWorld.groupInfo[groupId] || null;
            },
        };

        this.lootBarnMock = {
            lootPool: { m_pool: [] },
            closestLoot: null,
        };

        this.gasMock = {
            mode: 0,
            circleOld: { pos: { x: 256, y: 256 }, rad: 400 },
            circleNew: { pos: { x: 256, y: 256 }, rad: 400 },
            circleT: 0,
            getCircle: () => ({ pos: { x: 256, y: 256 }, rad: 400 }),
        };

        this.projectileBarnMock = {
            m_projectilePool: { m_pool: [] },
        };

        this.bulletBarnMock = {
            bullets: [],
            tracerColors: {},
        };

        this.airdropBarnMock = {
            airdrops: [],
        };

        this.emoteBarnMock = {
            newEmotes: [],
            newPings: [],
            emoteWheelData: null,
            emoteHardTicker: 0,
            sendEmote: (msg) => {
                if (!msg || !msg.type) return;
                const pos = msg.pos && typeof msg.pos.x === "number" && typeof msg.pos.y === "number"
                    ? { x: msg.pos.x, y: msg.pos.y }
                    : { x: this.cameraMock.m_pos.x, y: this.cameraMock.m_pos.y };
                this.queuedEmote = { type: String(msg.type), pos };
            },
            sendPing: (msg) => {
                if (!msg || !msg.type) return;
                const pos = msg.pos && typeof msg.pos.x === "number" && typeof msg.pos.y === "number"
                    ? { x: msg.pos.x, y: msg.pos.y }
                    : { x: this.cameraMock.m_pos.x, y: this.cameraMock.m_pos.y };
                this.queuedPing = { type: String(msg.type), pos };
            },
        };

        this.pickupMsgEl = {
            id: "ui-pickup-message",
            offsetParent: null,
            hidden: true,
            textContent: "",
            style: { display: "none", visibility: "hidden", opacity: "0" },
        };

        this.interactionEl = {
            id: "ui-interaction",
            offsetParent: null,
            hidden: true,
            textContent: "",
            style: { display: "none", visibility: "hidden", opacity: "0" },
        };

        this.interactionDescEl = {
            id: "ui-interaction-description",
            offsetParent: null,
            hidden: true,
            textContent: "",
            style: { display: "none", visibility: "hidden", opacity: "0" },
        };

        const hostDocument = {
            body: null,
            getElementById: (id) => {
                if (id === "ui-pickup-message") return this.pickupMsgEl;
                if (id === "ui-interaction") return this.interactionEl;
                if (id === "ui-interaction-description") return this.interactionDescEl;
                return null;
            },
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
            removeEventListener: () => {},
            createElement: () => ({ style: {} }),
        };

        const hostStorage = {
            getItem: (k) => (this.storageMap.has(k) ? this.storageMap.get(k) : null),
            setItem: (k, v) => {
                this.storageMap.set(k, String(v));
            },
            removeItem: (k) => {
                this.storageMap.delete(k);
            },
        };

        this.brain = createExtensionBotBrain({
            window: { innerWidth: VIEW_W, innerHeight: VIEW_H },
            document: hostDocument,
            localStorage: hostStorage,
        });

        this.brain.setCombatMode("allAutomatic");
        this.brain.config.allAutoAutoRejoin = false;
        this.brain.config.showBotOverlay = false;
        this.brain.config.espEnabled = false;
        this.brain.config.hudVisible = false;

        this.gameMock = {
            initialized: true,
            pings: [this.latencyMs],
        };

        const sg = this.brain.SURVEV_GLOBAL;
        sg.__serverMode = true;
        sg.matchGeneration = 1;
        sg.game = this.gameMock;
        sg.teamPings = [];
        sg.input = this.inputMock;
        sg.camera = this.cameraMock;
        sg.map = this.mapMock;
        sg.playerBarn = this.playerBarnMock;
        sg.lootBarn = this.lootBarnMock;
        sg.gas = this.gasMock;
        sg.projectileBarn = this.projectileBarnMock;
        sg.bulletBarn = this.bulletBarnMock;
        sg.airdropBarn = this.airdropBarnMock;
        sg.emoteBarn = this.emoteBarnMock;
        sg.onServerTapKey = (keyCode) => this._handleTapKey(keyCode);
        sg.onServerUseItem = (item) => this._handleUseItem(item);

        this.gasMock.getCircle = () => {
            if (!this.currentWorld) return { pos: { x: 256, y: 256 }, rad: 400 };
            return this.currentWorld.getCurrentGasCircle();
        };

        this.configureHunter(
            opts.hunterMode || "none",
            opts.targetNames || [],
            opts.spareNames || [],
        );
    }

    configureHunter(hunterMode = "none", targetNames = [], spareNames = []) {
        if (hunterMode === "sole") {
            this.brain.shSetHunterMode("sole");
        } else if (hunterMode === "target") {
            this.brain.shSetHunterMode("target");
        } else {
            this.brain.shSetHunterMode("none");
        }
        if (Array.isArray(targetNames) && targetNames.length > 0) {
            this.brain.config.soleHunterNames = targetNames.slice();
        }
        this.brain.config.soleHunterSeededIExe = true;
        if (Array.isArray(spareNames)) {
            this.brain.config.spareListNames = spareNames.slice();
        }
    }

    reset() {
        this.playerWrappers.clear();
        this.queuedInputs.length = 0;
        this.queuedUseItem = "";
        this.queuedEmote = null;
        this.queuedPing = null;
        this.prevMouseDown = false;
        this.lastTickAt = 0;
        this.inputMock.keys = {};
        this.inputMock.keysOld = {};
        this.inputMock.mouseButtons[0] = false;
        this.inputMock.mouseButtonsOld[0] = false;
        this.brain.SURVEV_GLOBAL.matchGeneration = (this.brain.SURVEV_GLOBAL.matchGeneration || 1) + 1;
        this.brain.reset();
    }

    dispose() {
        this.brain.dispose();
    }

    _queueInput(code) {
        if (this.queuedInputs.length < 7 && !this.queuedInputs.includes(code)) {
            this.queuedInputs.push(code);
        }
    }

    _handleTapKey(keyCode) {
        const Input = GAME_CONFIG.Input;
        switch (keyCode) {
            case 49: this._queueInput(Input.EquipPrimary); break;
            case 50: this._queueInput(Input.EquipSecondary); break;
            case 51: this._queueInput(Input.EquipMelee); break;
            case 52: this._queueInput(Input.EquipThrowable); break;
            case 70: this._queueInput(Input.Interact); break;
            case 82: this._queueInput(Input.Reload); break;
            case 88: this._queueInput(Input.Cancel); break;
            case 81: this._queueInput(Input.EquipOtherGun); break;
            case 55: this.queuedUseItem = "bandage"; break;
            case 56: this.queuedUseItem = "healthkit"; break;
            case 57: this.queuedUseItem = "soda"; break;
            case 48: this.queuedUseItem = "painkiller"; break;
            default: break;
        }
    }

    _handleUseItem(item) {
        if (!item || !this.currentWorld) return false;
        const self = this.currentWorld.getSelf();
        if (!self || !self.inventory || !(self.inventory[item] > 0)) return false;
        this.queuedUseItem = item;
        return true;
    }

    _wrapPlayer(p, isSelf) {
        let w = this.playerWrappers.get(p.__id);
        if (!w) {
            w = {
                __id: p.__id,
                __type: ObjectType.Player,
                active: !p.dead,
                layer: p.layer || 0,
                downed: !!p.downed,
                name: p.name || "",
                m_pos: p.pos,
                m_visualPos: p.pos,
                m_dir: p.dir,
                m_netData: {
                    m_pos: p.pos,
                    m_dir: p.dir,
                    m_outfit: p.outfit || "outfitBase",
                    m_backpack: p.backpack || "backpack00",
                    m_helmet: p.helmet || "",
                    m_chest: p.chest || "",
                    m_activeWeapon: p.activeWeapon || "fists",
                    m_layer: p.layer || 0,
                    m_dead: !!p.dead,
                    m_downed: !!p.downed,
                    m_actionType: p.actionType || 0,
                    m_actionItem: p.actionItem || "",
                },
                m_action: {
                    type: p.actionType || 0,
                    item: p.actionItem || "",
                    duration: (p.action && p.action.duration) || 0,
                    time: (p.action && p.action.time) || 0,
                    throttleCount: 0,
                    targetId: (p.action && p.action.targetId) || 0,
                },
            };
            this.playerWrappers.set(p.__id, w);
        }

        w.active = !p.dead;
        w.layer = p.layer || 0;
        w.downed = !!p.downed;
        w.name = p.name || "";
        w.m_pos = p.pos;
        w.m_visualPos = p.pos;
        w.m_dir = p.dir;

        const nd = w.m_netData;
        nd.m_pos = p.pos;
        nd.m_dir = p.dir;
        nd.m_outfit = p.outfit || "outfitBase";
        nd.m_backpack = p.backpack || "backpack00";
        nd.m_helmet = p.helmet || "";
        nd.m_chest = p.chest || "";
        nd.m_activeWeapon = p.activeWeapon || "fists";
        nd.m_layer = p.layer || 0;
        nd.m_dead = !!p.dead;
        nd.m_downed = !!p.downed;
        nd.m_actionType = p.actionType || 0;
        nd.m_actionItem = p.actionItem || "";

        w.m_action.type = p.actionType || 0;
        w.m_action.item = p.actionItem || "";
        w.m_action.duration = (p.action && p.action.duration) || 0;
        w.m_action.time = (p.action && p.action.time) || 0;
        w.m_action.targetId = (p.action && p.action.targetId) || 0;

        if (isSelf) {
            if (!w.m_localData) {
                w.m_localData = {
                    m_health: p.health !== undefined ? p.health : 100,
                    m_zoom: p.zoom || 28,
                    m_boost: p.boost || 0,
                    m_scope: p.scope || "1xscope",
                    m_curWeapIdx: p.curWeapIdx !== undefined ? p.curWeapIdx : 2,
                    m_inventory: p.inventory || {},
                    m_weapons: p.weapons || [],
                };
            } else {
                w.m_localData.m_health = p.health !== undefined ? p.health : 100;
                w.m_localData.m_zoom = p.zoom || 28;
                w.m_localData.m_boost = p.boost || 0;
                w.m_localData.m_scope = p.scope || "1xscope";
                w.m_localData.m_curWeapIdx = p.curWeapIdx !== undefined ? p.curWeapIdx : 2;
                w.m_localData.m_inventory = p.inventory || {};
                w.m_localData.m_weapons = p.weapons || [];
            }
        }
        return w;
    }

    _syncFromWorld(world, now, dtSec) {
        this.currentWorld = world;
        this.currentNow = now;
        this.gameMock.pings[0] = this.latencyMs;

        const self = world.getSelf();
        if (!self || !world.joined || !world.map.loaded || world.gameOver) {
            return false;
        }

        // Camera sync matching Survev client game.ts
        this.cameraMock.m_pos = self.pos;
        const zoomUnits = Math.max(16, self.zoom || 28);
        this.cameraMock.m_targetZoom = (VIEW_HALF_W) / (zoomUnits * PPU);
        this.cameraMock.m_zoom = math.lerp(
            math.clamp(dtSec * 3.0, 0.05, 1),
            this.cameraMock.m_zoom,
            this.cameraMock.m_targetZoom,
        );

        // Map & Pools
        this.mapMock.mapLoaded = true;
        this.mapMock.mapName = world.map.name;
        this.mapMock.width = world.map.width;
        this.mapMock.height = world.map.height;
        this.mapMock.mapData = world.map.mapData;
        this.mapMock.isInOcean = world.map.isInOcean;
        this.mapMock.m_obstaclePool.m_pool = world.obstacles;
        this.mapMock.m_buildingPool.m_pool = world.buildings;
        this.mapMock.m_structurePool.m_pool = world.structures;

        // Players
        const wrappedPlayers = [];
        const selfWrapped = this._wrapPlayer(self, true);
        wrappedPlayers.push(selfWrapped);
        this.brain.SURVEV_GLOBAL.activePlayer = selfWrapped;

        for (let i = 0; i < world.players.length; i++) {
            const pl = world.players[i];
            if (!pl || pl.__id === self.__id || pl.dead) continue;
            wrappedPlayers.push(this._wrapPlayer(pl, false));
        }

        this.playerBarnMock.playerPool.m_pool = wrappedPlayers;
        this.playerBarnMock.playerInfo = world.playerInfo;
        this.playerBarnMock.playerStatus = world.playerStatus;

        // Loots & closestLoot
        const closest = world.getClosestLoot();
        this.lootBarnMock.lootPool.m_pool = world.loots;
        this.lootBarnMock.closestLoot = closest;

        // Projectiles, Bullets, Airdrops, Gas, TeamPings
        this.projectileBarnMock.m_projectilePool.m_pool = world.projectiles;
        this.bulletBarnMock.bullets = world.bullets;
        this.airdropBarnMock.airdrops = world.airdrops;

        this.gasMock.mode = world.gas.mode;
        this.gasMock.circleOld = world.gas.circleOld;
        this.gasMock.circleNew = world.gas.circleNew;
        this.gasMock.circleT = world.gas.circleT;

        this.brain.SURVEV_GLOBAL.teamPings = world.teamPings;

        // Virtual HUD prompts (pickup rejection & interact prompt)
        const pm = world.pickupMessage;
        if (pm && now < pm.expiresAt) {
            this.pickupMsgEl.offsetParent = this.pickupMsgEl;
            this.pickupMsgEl.hidden = false;
            this.pickupMsgEl.textContent = pm.text;
            this.pickupMsgEl.style.display = "block";
            this.pickupMsgEl.style.visibility = "visible";
            this.pickupMsgEl.style.opacity = "1";
        } else {
            this.pickupMsgEl.offsetParent = null;
            this.pickupMsgEl.hidden = true;
            this.pickupMsgEl.textContent = "";
            this.pickupMsgEl.style.display = "none";
            this.pickupMsgEl.style.visibility = "hidden";
            this.pickupMsgEl.style.opacity = "0";
        }

        if (closest && closest.active) {
            this.interactionEl.offsetParent = this.interactionEl;
            this.interactionEl.hidden = false;
            this.interactionEl.style.display = "block";
            this.interactionEl.style.visibility = "visible";
            this.interactionEl.style.opacity = "1";
            this.interactionDescEl.textContent = closest.type || "";
        } else {
            this.interactionEl.offsetParent = null;
            this.interactionEl.hidden = true;
            this.interactionEl.style.display = "none";
            this.interactionEl.style.visibility = "hidden";
            this.interactionEl.style.opacity = "0";
            this.interactionDescEl.textContent = "";
        }

        return true;
    }

    /**
     * Runs one full extension tick and outputs a native command for WsBotClient.
     */
    tick(world, now = getNow()) {
        world.stepSimulation(now);

        const dtSec = this.lastTickAt > 0
            ? math.clamp((now - this.lastTickAt) / 1000, 0.004, 0.1)
            : 0.03;
        this.lastTickAt = now;

        this.queuedInputs.length = 0;
        this.queuedUseItem = "";
        this.queuedEmote = null;
        this.queuedPing = null;
        this.inputMock.keysOld = Object.assign({}, this.inputMock.keys);
        this.inputMock.mouseButtonsOld[0] = !!this.inputMock.mouseButtons[0];

        if (!this._syncFromWorld(world, now, dtSec)) {
            return null;
        }

        this.brain.tick(now);

        const moveUp = !!this.inputMock.keys[87];
        const moveDown = !!this.inputMock.keys[83];
        const moveLeft = !!this.inputMock.keys[65];
        const moveRight = !!this.inputMock.keys[68];
        const moveX = (moveRight ? 1 : 0) - (moveLeft ? 1 : 0);
        const moveY = (moveUp ? 1 : 0) - (moveDown ? 1 : 0);

        const self = world.getSelf();
        const mdx = this.inputMock.mousePos.x - VIEW_HALF_W;
        const mdy = VIEW_HALF_H - this.inputMock.mousePos.y;
        const mLen = Math.hypot(mdx, mdy);
        const z = this.cameraMock.m_ppu * this.cameraMock.m_zoom;

        let aimDir;
        let aimDist;
        if (mLen > 1e-4) {
            aimDir = { x: mdx / mLen, y: mdy / mLen };
            aimDist = math.clamp(mLen / Math.max(1, z), 0, Constants.MouseMaxDist);
        } else {
            aimDir = self && self.dir ? v2.copy(self.dir) : { x: 1, y: 0 };
            aimDist = 10;
        }

        const wantShoot = !!this.inputMock.mouseButtons[0];
        const forcedStart = wantShoot && !this.inputMock.mouseButtonsOld[0];
        const shootStart = wantShoot && (!this.prevMouseDown || forcedStart);
        this.prevMouseDown = wantShoot;

        const st = this.brain.state;
        return {
            moveUp,
            moveDown,
            moveLeft,
            moveRight,
            moveDir: { x: moveX, y: moveY },
            aimDir,
            aimDist,
            shootStart,
            shootHold: wantShoot,
            inputs: this.queuedInputs.slice(),
            useItem: this.queuedUseItem,
            emote: this.queuedEmote,
            ping: this.queuedPing,
            mode: st.allAutoModeLabel || "IDLE",
            goal: st.allAutoGoalLabel || "",
        };
    }
}
