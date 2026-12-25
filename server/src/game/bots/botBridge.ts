import { GameConfig, type Input } from "../../../../shared/gameConfig.ts";
import * as net from "../../../../shared/net/net.ts";
import { ObjectType } from "../../../../shared/net/objectSerializeFns.ts";
import { collider } from "../../../../shared/utils/collider.ts";
import { v2, type Vec2 } from "../../../../shared/utils/v2.ts";
import type { Airdrop } from "../objects/airdrop.ts";
import type { Building } from "../objects/building.ts";
import type { Loot } from "../objects/loot.ts";
import type { Obstacle } from "../objects/obstacle.ts";
import type { Player } from "../objects/player.ts";
import type { Projectile } from "../objects/projectile.ts";
import type { Structure } from "../objects/structure.ts";
import {
    createServerBotBrain,
    type ServerBotBrainInstance,
} from "./botBrainFactory.mjs";

const VIEW_HALF_W = 640;
const VIEW_HALF_H = 360;

interface WrappedPlayerView {
    __id: number;
    __type: number;
    active: boolean;
    layer: number;
    downed: boolean;
    name: string;
    m_pos: Vec2;
    m_visualPos: Vec2;
    m_dir: Vec2;
    m_netData: {
        m_pos: Vec2;
        m_dir: Vec2;
        m_outfit: string;
        m_backpack: string;
        m_helmet: string;
        m_chest: string;
        m_activeWeapon: string;
        m_layer: number;
        m_dead: boolean;
        m_downed: boolean;
        m_actionType: number;
        m_actionItem: string;
    };
    m_action: {
        type: number;
        item: string;
        duration: number;
        time: number;
        throttleCount: number;
        targetId: number;
    };
    m_localData?: {
        m_health: number;
        m_zoom: number;
        m_boost: number;
        m_scope: string;
        m_curWeapIdx: number;
        m_inventory: Record<string, number>;
        m_weapons: Array<{ type: string; ammo: number }>;
    };
}

interface WrappedLootView {
    __id: number;
    __type: number;
    active: boolean;
    type: string;
    pos: Vec2;
    layer: number;
    count: number;
}

interface WrappedBuildingView {
    __id: number;
    __type: number;
    active: boolean;
    type: string;
    layer: number;
    pos: Vec2;
    rot: number;
    ori: number;
    scale: number;
    ceilingDead: boolean;
    puzzle: Building["puzzle"];
    zoomRegions: Building["zoomRegions"];
    surfaces: Building["surfaces"];
    bounds: {
        min: { x: number; y: number };
        max: { x: number; y: number };
    };
}

interface WrappedStructureView {
    __id: number;
    __type: number;
    active: boolean;
    type: string;
    layer: number;
    pos: Vec2;
    rot: number;
    ori: number;
    scale: number;
    stairs: Structure["stairs"];
}

interface WrappedProjectileView {
    __id: number;
    __type: number;
    active: boolean;
    dead: boolean;
    type: string;
    pos: Vec2;
    posZ: number;
    layer: number;
}

interface WrappedAirdropView {
    __id: number;
    __type: number;
    active: boolean;
    pos: Vec2;
    layer: number;
    landed: boolean;
    fallT: number;
    obstacleType: string;
}

export class ServerBotController {
    readonly player: Player;
    readonly brain: ServerBotBrainInstance;
    nextTickAt = 0;

    private inputSeq = 0;
    private prevMouseDown = false;
    private queuedInputs: Input[] = [];
    private queuedUseItem = "";

    private readonly storageMap = new Map<string, string>();
    private readonly playerWrappers = new WeakMap<Player, WrappedPlayerView>();
    private readonly lootWrappers = new WeakMap<Loot, WrappedLootView>();
    private readonly buildingWrappers = new WeakMap<Building, WrappedBuildingView>();
    private readonly structureWrappers = new WeakMap<Structure, WrappedStructureView>();
    private readonly projectileWrappers = new WeakMap<Projectile, WrappedProjectileView>();
    private readonly airdropWrappers = new WeakMap<Airdrop, WrappedAirdropView>();

    private readonly cameraMock = {
        m_pos: { x: 0, y: 0 },
        m_ppu: 16,
        m_zoom: 1.5,
        m_targetZoom: 1.5,
        m_screenWidth: 1280,
        m_screenHeight: 720,
    };

    private readonly inputMock = {
        keys: {} as Record<number, boolean>,
        keysOld: {} as Record<number, boolean>,
        mousePos: { x: VIEW_HALF_W + 100, y: VIEW_HALF_H },
        mouseButtons: { 0: false } as Record<number, boolean>,
        mouseButtonsOld: { 0: false } as Record<number, boolean>,
    };

    private readonly mapMock = {
        mapLoaded: true,
        width: 512,
        height: 512,
        mapData: {
            places: [] as unknown[],
            objects: [] as unknown[],
        },
        m_obstaclePool: { m_pool: [] as Obstacle[] },
        m_buildingPool: { m_pool: [] as WrappedBuildingView[] },
        m_structurePool: { m_pool: [] as WrappedStructureView[] },
    };

    private readonly playerBarnMock = {
        playerPool: { m_pool: [] as WrappedPlayerView[] },
        playerInfo: {} as Record<number, { teamId: number; groupId: number; name: string }>,
        playerStatus: {} as Record<number, {
            health: number;
            downed: boolean;
            dead: boolean;
            disconnected: boolean;
            pos: Vec2;
        }>,
    };

    private readonly lootBarnMock = {
        lootPool: { m_pool: [] as WrappedLootView[] },
        closestLoot: null as WrappedLootView | null,
    };

    private readonly gasMock = {
        mode: 0,
        circleOld: { pos: { x: 256, y: 256 }, rad: 400 },
        circleNew: { pos: { x: 256, y: 256 }, rad: 400 },
        circleT: 0,
        getCircle: () => ({ pos: { x: 256, y: 256 }, rad: 400 }),
    };

    private readonly projectileBarnMock = {
        m_projectilePool: { m_pool: [] as WrappedProjectileView[] },
    };

    private readonly bulletBarnMock = {
        bullets: [] as unknown[],
        tracerColors: {},
    };

    private readonly airdropBarnMock = {
        airdrops: [] as WrappedAirdropView[],
    };

    private readonly emoteBarnMock: {
        newEmotes: unknown[];
        newPings: unknown[];
        emoteWheelData: null;
        emoteHardTicker: number;
        sendEmote: (msg: { type?: string; pos?: Vec2 }) => void;
        sendPing: (msg: { type?: string; pos?: Vec2 }) => void;
    };

    constructor(player: Player, initialPhaseMs = 0) {
        this.player = player;
        this.nextTickAt = performance.now() + initialPhaseMs;

        const hostWindow: Record<string, unknown> = {
            innerWidth: 1280,
            innerHeight: 720,
        };
        const hostStorage = {
            getItem: (k: string) => this.storageMap.get(k) ?? null,
            setItem: (k: string, v: string) => {
                this.storageMap.set(k, String(v));
            },
            removeItem: (k: string) => {
                this.storageMap.delete(k);
            },
        };

        this.brain = createServerBotBrain({
            window: hostWindow as { innerWidth: number; innerHeight: number },
            localStorage: hostStorage,
        });

        this.brain.setCombatMode("allAutomatic");
        this.brain.config.allAutoAutoRejoin = false;
        this.brain.config.showBotOverlay = false;
        this.brain.config.espEnabled = false;

        this.emoteBarnMock = {
            newEmotes: [],
            newPings: [],
            emoteWheelData: null,
            emoteHardTicker: 0,
            sendEmote: (msg: { type?: string; pos?: Vec2 }) => {
                if (this.player.dead || !msg || !msg.type) return;
                this.player.game.playerBarn.addEmote(String(msg.type), this.player.__id);
            },
            sendPing: (msg: { type?: string; pos?: Vec2 }) => {
                if (this.player.dead || !msg || !msg.type) return;
                const pos = msg.pos && typeof msg.pos.x === "number" && typeof msg.pos.y === "number"
                    ? v2.create(msg.pos.x, msg.pos.y)
                    : v2.copy(this.player.pos);
                this.player.game.playerBarn.addMapPing(String(msg.type), pos, this.player.__id);
            },
        };

        const sg = this.brain.SURVEV_GLOBAL;
        sg.__serverMode = true;
        sg.matchGeneration = 1;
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
        sg.onServerTapKey = (keyCode: number) => this.handleServerTapKey(keyCode);
        sg.onServerUseItem = (item: string) => this.handleServerUseItem(item);

        const game = this.player.game;
        this.mapMock.width = game.map.width;
        this.mapMock.height = game.map.height;
        this.mapMock.mapData.places = game.map.msg.places;
        this.mapMock.mapData.objects = game.map.msg.objects;

        this.gasMock.getCircle = () => ({
            pos: this.player.game.gas.currentPos,
            rad: this.player.game.gas.currentRad,
        });
    }

    configureHunter(
        hunterMode: "none" | "sole" | "target",
        targetNames: string[],
        spareNames: string[],
    ): void {
        if (hunterMode === "sole") {
            this.brain.shSetHunterMode("sole");
        } else if (hunterMode === "target") {
            this.brain.shSetHunterMode("target");
        } else {
            this.brain.shSetHunterMode("none");
        }
        if (targetNames.length > 0) {
            this.brain.config.soleHunterNames = [...targetNames];
        }
        this.brain.config.soleHunterSeededIExe = true;
        this.brain.config.spareListNames = [...spareNames];
    }

    receiveTeamPing(senderId: number, pingType: string, pos: Vec2, now: number): void {
        const pings = this.brain.SURVEV_GLOBAL.teamPings;
        if (!Array.isArray(pings)) return;
        pings.push({
            id: `${pingType}_${senderId}_${Math.round(pos.x)}_${Math.round(pos.y)}_${Math.floor(now / 500)}`,
            type: pingType,
            pos: { x: pos.x, y: pos.y },
            playerId: senderId,
            receivedAt: now,
        });
        if (pings.length > 24) {
            pings.splice(0, pings.length - 24);
        }
    }

    private queueInput(input: Input): void {
        if (this.queuedInputs.length < 7 && !this.queuedInputs.includes(input)) {
            this.queuedInputs.push(input);
        }
    }

    private handleServerTapKey(keyCode: number): void {
        switch (keyCode) {
            case 49: // 1
                this.queueInput(GameConfig.Input.EquipPrimary);
                break;
            case 50: // 2
                this.queueInput(GameConfig.Input.EquipSecondary);
                break;
            case 51: // 3
                this.queueInput(GameConfig.Input.EquipMelee);
                break;
            case 52: // 4
                this.queueInput(GameConfig.Input.EquipThrowable);
                break;
            case 70: // F
                this.queueInput(GameConfig.Input.Interact);
                break;
            case 82: // R
                this.queueInput(GameConfig.Input.Reload);
                break;
            case 88: // X
                this.queueInput(GameConfig.Input.Cancel);
                break;
            case 55: // 7
                this.queuedUseItem = "bandage";
                break;
            case 56: // 8
                this.queuedUseItem = "healthkit";
                break;
            case 57: // 9
                this.queuedUseItem = "soda";
                break;
            case 48: // 0
                this.queuedUseItem = "painkiller";
                break;
            default:
                break;
        }
    }

    private handleServerUseItem(item: string): boolean {
        if (!item || !this.player.invManager.has(item as never)) return false;
        this.queuedUseItem = item;
        return true;
    }

    private wrapPlayer(p: Player, isSelf: boolean): WrappedPlayerView {
        let w = this.playerWrappers.get(p);
        if (!w) {
            w = {
                __id: p.__id,
                __type: ObjectType.Player,
                active: !p.dead,
                layer: p.layer,
                downed: p.downed,
                name: p.name,
                m_pos: p.pos,
                m_visualPos: p.pos,
                m_dir: p.dir,
                m_netData: {
                    m_pos: p.pos,
                    m_dir: p.dir,
                    m_outfit: p.outfit,
                    m_backpack: p.backpack,
                    m_helmet: p.helmet,
                    m_chest: p.chest,
                    m_activeWeapon: p.activeWeapon,
                    m_layer: p.layer,
                    m_dead: p.dead,
                    m_downed: p.downed,
                    m_actionType: p.actionType,
                    m_actionItem: p.actionItem,
                },
                m_action: {
                    type: p.actionType,
                    item: p.actionItem,
                    duration: p.action.duration,
                    time: p.action.time,
                    throttleCount: 0,
                    targetId: p.action.targetId,
                },
            };
            this.playerWrappers.set(p, w);
        }

        w.active = !p.dead;
        w.layer = p.layer;
        w.downed = p.downed;
        w.name = p.name;
        w.m_pos = p.pos;
        w.m_visualPos = p.pos;
        w.m_dir = p.dir;

        const nd = w.m_netData;
        nd.m_pos = p.pos;
        nd.m_dir = p.dir;
        nd.m_outfit = p.outfit;
        nd.m_backpack = p.backpack;
        nd.m_helmet = p.helmet;
        nd.m_chest = p.chest;
        nd.m_activeWeapon = p.activeWeapon;
        nd.m_layer = p.layer;
        nd.m_dead = p.dead;
        nd.m_downed = p.downed;
        nd.m_actionType = p.actionType;
        nd.m_actionItem = p.actionItem;

        w.m_action.type = p.actionType;
        w.m_action.item = p.actionItem;
        w.m_action.duration = p.action.duration;
        w.m_action.time = p.action.time;
        w.m_action.targetId = p.action.targetId;

        if (isSelf) {
            if (!w.m_localData) {
                w.m_localData = {
                    m_health: p.health,
                    m_zoom: p.zoom || 28,
                    m_boost: p.boost,
                    m_scope: p.scope || "1xscope",
                    m_curWeapIdx: p.curWeapIdx,
                    m_inventory: p.inventory,
                    m_weapons: p.weapons,
                };
            } else {
                w.m_localData.m_health = p.health;
                w.m_localData.m_zoom = p.zoom || 28;
                w.m_localData.m_boost = p.boost;
                w.m_localData.m_scope = p.scope || "1xscope";
                w.m_localData.m_curWeapIdx = p.curWeapIdx;
                w.m_localData.m_inventory = p.inventory;
                w.m_localData.m_weapons = p.weapons;
            }
        }
        return w;
    }

    private wrapLoot(l: Loot): WrappedLootView {
        let w = this.lootWrappers.get(l);
        if (!w) {
            w = {
                __id: l.__id,
                __type: ObjectType.Loot,
                active: !l.destroyed,
                type: l.type,
                pos: l.pos,
                layer: l.layer,
                count: l.count,
            };
            this.lootWrappers.set(l, w);
        } else {
            w.active = !l.destroyed;
            w.pos = l.pos;
            w.layer = l.layer;
            w.count = l.count;
        }
        return w;
    }

    private wrapBuilding(b: Building): WrappedBuildingView {
        let w = this.buildingWrappers.get(b);
        if (!w) {
            w = {
                __id: b.__id,
                __type: ObjectType.Building,
                active: !b.destroyed,
                type: b.type,
                layer: b.layer,
                pos: b.pos,
                rot: b.rot,
                ori: b.ori,
                scale: b.scale,
                ceilingDead: b.ceilingDead,
                puzzle: b.puzzle,
                zoomRegions: b.zoomRegions,
                surfaces: b.surfaces,
                bounds: {
                    min: { x: b.pos.x + b.bounds.min.x, y: b.pos.y + b.bounds.min.y },
                    max: { x: b.pos.x + b.bounds.max.x, y: b.pos.y + b.bounds.max.y },
                },
            };
            this.buildingWrappers.set(b, w);
        } else {
            w.active = !b.destroyed;
            w.ceilingDead = b.ceilingDead;
            w.puzzle = b.puzzle;
        }
        return w;
    }

    private wrapStructure(s: Structure): WrappedStructureView {
        let w = this.structureWrappers.get(s);
        if (!w) {
            w = {
                __id: s.__id,
                __type: ObjectType.Structure,
                active: !s.destroyed,
                type: s.type,
                layer: s.layer,
                pos: s.pos,
                rot: s.rot,
                ori: s.ori,
                scale: s.scale,
                stairs: s.stairs,
            };
            this.structureWrappers.set(s, w);
        } else {
            w.active = !s.destroyed;
        }
        return w;
    }

    private wrapProjectile(pr: Projectile): WrappedProjectileView {
        let w = this.projectileWrappers.get(pr);
        if (!w) {
            w = {
                __id: pr.__id,
                __type: ObjectType.Projectile,
                active: !pr.destroyed && !pr.dead,
                dead: pr.dead,
                type: pr.type,
                pos: pr.pos,
                posZ: pr.posZ,
                layer: pr.layer,
            };
            this.projectileWrappers.set(pr, w);
        } else {
            w.active = !pr.destroyed && !pr.dead;
            w.dead = pr.dead;
            w.pos = pr.pos;
            w.posZ = pr.posZ;
            w.layer = pr.layer;
        }
        return w;
    }

    private wrapAirdrop(ad: Airdrop): WrappedAirdropView {
        let w = this.airdropWrappers.get(ad);
        if (!w) {
            w = {
                __id: ad.__id,
                __type: ObjectType.Airdrop,
                active: !ad.destroyed,
                pos: ad.pos,
                layer: ad.layer,
                landed: ad.landed,
                fallT: ad.fallT,
                obstacleType: ad.obstacleType,
            };
            this.airdropWrappers.set(ad, w);
        } else {
            w.active = !ad.destroyed;
            w.landed = ad.landed;
            w.fallT = ad.fallT;
        }
        return w;
    }

    private syncFromServer(): void {
        const p = this.player;
        const game = p.game;

        this.cameraMock.m_pos = p.pos;
        const zoomRadius = Math.max(48, (p.zoom || 28) + 28);
        const viewAabb = collider.createAabbExtents(p.pos, v2.create(zoomRadius, zoomRadius));
        const nearby = game.grid.intersectCollider(viewAabb);

        const obstacles: Obstacle[] = [];
        const buildings: WrappedBuildingView[] = [];
        const structures: WrappedStructureView[] = [];
        const loots: WrappedLootView[] = [];
        const projectiles: WrappedProjectileView[] = [];
        const players: WrappedPlayerView[] = [];

        const selfWrapped = this.wrapPlayer(p, true);
        players.push(selfWrapped);
        this.brain.SURVEV_GLOBAL.activePlayer = selfWrapped;

        for (let i = 0; i < nearby.length; i++) {
            const obj = nearby[i];
            if (!obj || obj.destroyed) continue;
            switch (obj.__type) {
                case ObjectType.Obstacle:
                    obstacles.push(obj as Obstacle);
                    break;
                case ObjectType.Loot:
                    loots.push(this.wrapLoot(obj as Loot));
                    break;
                case ObjectType.Building:
                    buildings.push(this.wrapBuilding(obj as Building));
                    break;
                case ObjectType.Structure:
                    structures.push(this.wrapStructure(obj as Structure));
                    break;
                case ObjectType.Projectile:
                    projectiles.push(this.wrapProjectile(obj as Projectile));
                    break;
                case ObjectType.Player: {
                    const other = obj as Player;
                    if (other !== p && !other.dead) {
                        players.push(this.wrapPlayer(other, false));
                    }
                    break;
                }
                default:
                    break;
            }
        }

        // Closest loot (preserving object identity via wrapLoot)
        const closestRaw = p.getClosestLoot();
        this.lootBarnMock.closestLoot = closestRaw ? this.wrapLoot(closestRaw) : null;

        // Global team/group metadata across full map (so off-screen teammates & pings work!)
        const pInfo: Record<number, { teamId: number; groupId: number; name: string }> = {};
        const pStatus: Record<number, {
            health: number;
            downed: boolean;
            dead: boolean;
            disconnected: boolean;
            pos: Vec2;
        }> = {};
        const allPlayers = game.playerBarn.players;
        for (let i = 0; i < allPlayers.length; i++) {
            const pl = allPlayers[i];
            pInfo[pl.__id] = {
                teamId: pl.teamId,
                groupId: pl.groupId,
                name: pl.name,
            };
            if (pl.__id === p.__id || (pl.teamId && pl.teamId === p.teamId) || (pl.groupId && pl.groupId === p.groupId)) {
                pStatus[pl.__id] = {
                    health: pl.health,
                    downed: pl.downed,
                    dead: pl.dead,
                    disconnected: pl.disconnected,
                    pos: pl.pos,
                };
            }
        }

        this.mapMock.m_obstaclePool.m_pool = obstacles;
        this.mapMock.m_buildingPool.m_pool = buildings;
        this.mapMock.m_structurePool.m_pool = structures;
        this.lootBarnMock.lootPool.m_pool = loots;
        this.projectileBarnMock.m_projectilePool.m_pool = projectiles;
        this.playerBarnMock.playerPool.m_pool = players;
        this.playerBarnMock.playerInfo = pInfo;
        this.playerBarnMock.playerStatus = pStatus;

        // Nearby active/collided bullets for kinematics damage tracking
        const allBullets = game.bulletBarn.bullets;
        const nearbyBullets = [];
        const maxRangeSq = (zoomRadius + 24) * (zoomRadius + 24);
        for (let i = 0; i < allBullets.length; i++) {
            const b = allBullets[i];
            if (!b) continue;
            const dx = b.pos.x - p.pos.x;
            const dy = b.pos.y - p.pos.y;
            if (dx * dx + dy * dy <= maxRangeSq) {
                nearbyBullets.push(b);
            }
        }
        this.bulletBarnMock.bullets = nearbyBullets;

        // Gas state
        const g = game.gas;
        this.gasMock.mode = g.mode;
        this.gasMock.circleOld.pos = g.posOld;
        this.gasMock.circleOld.rad = g.radOld;
        this.gasMock.circleNew.pos = g.posNew;
        this.gasMock.circleNew.rad = g.radNew;
        this.gasMock.circleT = g.gasT;

        // Active airdrops
        const ads = game.airdropBarn.airdrops;
        const wrappedAds: WrappedAirdropView[] = [];
        for (let i = 0; i < ads.length; i++) {
            if (!ads[i].destroyed) {
                wrappedAds.push(this.wrapAirdrop(ads[i]));
            }
        }
        this.airdropBarnMock.airdrops = wrappedAds;
        this.emoteBarnMock.emoteHardTicker = p.emoteHardTicker;
    }

    tick(now: number): void {
        if (this.player.dead) return;

        // Reset one-tick action queues
        this.queuedInputs.length = 0;
        this.queuedUseItem = "";
        this.inputMock.keysOld = { ...this.inputMock.keys };
        this.inputMock.mouseButtonsOld[0] = !!this.inputMock.mouseButtons[0];

        this.syncFromServer();
        this.brain.tick(now);

        // Build exact Survev net.InputMsg and deliver directly to Player.handleInput
        const msg = new net.InputMsg();
        msg.seq = (this.inputSeq = (this.inputSeq + 1) & 255);
        msg.moveUp = !!this.inputMock.keys[87];    // W
        msg.moveDown = !!this.inputMock.keys[83];  // S
        msg.moveLeft = !!this.inputMock.keys[65];  // A
        msg.moveRight = !!this.inputMock.keys[68]; // D

        const mdx = this.inputMock.mousePos.x - VIEW_HALF_W;
        const mdy = VIEW_HALF_H - this.inputMock.mousePos.y; // Screen +Y DOWN -> World +Y UP
        const mLen = Math.hypot(mdx, mdy);
        if (mLen > 1e-4) {
            msg.toMouseDir = v2.create(mdx / mLen, mdy / mLen);
            msg.toMouseLen = Math.min(net.Constants.MouseMaxDist, mLen / 16);
        } else {
            msg.toMouseDir = v2.copy(this.player.dir);
            msg.toMouseLen = 10;
        }

        const wantShoot = !!this.inputMock.mouseButtons[0];
        const forcedStart = wantShoot && !this.inputMock.mouseButtonsOld[0];
        msg.shootHold = wantShoot;
        msg.shootStart = wantShoot && (!this.prevMouseDown || forcedStart);
        this.prevMouseDown = wantShoot;

        for (let i = 0; i < this.queuedInputs.length; i++) {
            msg.addInput(this.queuedInputs[i]);
        }
        msg.useItem = this.queuedUseItem;

        this.player.handleInput(msg);
    }
}
