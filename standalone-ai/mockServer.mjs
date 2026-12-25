// Built-in zero-dependency mock Survev HTTP + WebSocket game server
// Speaks Survev's exact binary protocol over IntegratedWebSocketServer for offline testing.

import crypto from "crypto";
import http from "http";
import url from "url";

const { randomBytes } = crypto;
const { pathToFileURL } = url;
import { GAME_CONFIG, PROTOCOL_VERSION } from "./defsData.mjs";
import { math, v2 } from "./geom.mjs";
import {
    EmoteMsg,
    encodeObjectStreams,
    InputMsg,
    JoinedMsg,
    JoinMsg,
    KillMsg,
    MapMsg,
    MsgStream,
    MsgType,
    ObjectType,
    UpdateMsg,
} from "./protocol.mjs";
import { IntegratedWebSocketServer } from "./ws.mjs";

function makeInventory() {
    const inv = Object.create(null);
    for (let i = 0; i < GAME_CONFIG.bagSizeKeys.length; i++) {
        inv[GAME_CONFIG.bagSizeKeys[i]] = 0;
    }
    inv["1xscope"] = 1;
    return inv;
}

function sendBinaryMsg(conn, type, msg) {
    const ms = new MsgStream(new ArrayBuffer(65536));
    ms.serializeMsg(type, msg);
    conn.send(ms.getBuffer());
}

export async function startMockServer(opts = {}) {
    const host = opts.host || "127.0.0.1";
    const port = opts.port !== undefined ? opts.port : 0;
    const publicHost = opts.publicHost || "";
    const mapSize = opts.mapSize || 256;
    const tickMs = opts.tickMs || 33;
    const combatDamage = opts.combatDamage !== false;

    const MOCK_MODES = [
        { mapName: "main", teamMode: GAME_CONFIG.TeamMode.Solo, enabled: true },
        { mapName: "main", teamMode: GAME_CONFIG.TeamMode.Duo, enabled: true },
        { mapName: "main", teamMode: GAME_CONFIG.TeamMode.Squad, enabled: true },
    ];

    let nextObjId = 1;
    let nextPlayerId = 1;
    const obstacles = [];
    const loots = [];
    const players = new Map(); // playerId -> player state
    const clients = new Map(); // conn -> player state
    const pendingTokens = new Map(); // joinToken -> { teamMode }
    const deletedObjIds = [];
    const pendingBullets = [];
    const pendingKills = [];
    const pendingEmotes = [];
    const pendingNewObjs = [];
    const pendingPlayerInfos = [];
    let tickCounter = 0;

    function buildWsUrl(req) {
        if (publicHost) {
            if (publicHost.startsWith("ws://") || publicHost.startsWith("wss://")) {
                return publicHost.endsWith("/play") ? publicHost : publicHost.replace(/\/+$/, "") + "/play";
            }
            return `ws://${publicHost.replace(/\/+$/, "")}/play`;
        }
        const reqHost = req && req.headers && req.headers.host;
        if (reqHost) {
            return `ws://${reqHost}/play`;
        }
        const addr = httpServer.address();
        const actualPort = typeof addr === "object" && addr ? addr.port : port;
        const bindHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
        return `ws://${bindHost}:${actualPort}/play`;
    }

    function assignTeamId(teamMode) {
        if (teamMode <= 1) return nextPlayerId;
        for (const p of players.values()) {
            if (p.isDummy || p.dead) continue;
            let count = 0;
            for (const other of players.values()) {
                if (!other.isDummy && other.teamId === p.teamId) count += 1;
            }
            if (count < teamMode) return p.teamId;
        }
        return nextPlayerId;
    }

    function spawnArenaLoot() {
        const seedLoots = [
            { type: "ak47", count: 1, pos: { x: center - 8, y: center + 4 } },
            { type: "762mm", count: 60, pos: { x: center - 7, y: center + 4 } },
            { type: "mp5", count: 1, pos: { x: center + 8, y: center - 4 } },
            { type: "9mm", count: 60, pos: { x: center + 9, y: center - 4 } },
            { type: "helmet02", count: 1, pos: { x: center, y: center + 8 } },
            { type: "chest02", count: 1, pos: { x: center, y: center - 8 } },
            { type: "backpack02", count: 1, pos: { x: center - 12, y: center - 6 } },
            { type: "bandage", count: 5, pos: { x: center + 12, y: center + 6 } },
        ];
        for (const lt of seedLoots) {
            const obj = {
                __id: nextObjId++,
                __type: ObjectType.Loot,
                pos: { x: lt.pos.x, y: lt.pos.y },
                type: lt.type,
                count: lt.count,
                layer: 0,
                isOld: true,
                isPreloadedGun: lt.type === "ak47" || lt.type === "mp5",
                ownerId: 0,
            };
            loots.push(obj);
            pendingNewObjs.push(obj);
        }
    }

    // Seed static arena obstacles & ground loot
    const center = mapSize * 0.5;
    const seedObstacles = [
        { type: "crate_01", pos: { x: center - 16, y: center + 10 }, ori: 0, scale: 1 },
        { type: "crate_01", pos: { x: center + 16, y: center - 10 }, ori: 1, scale: 1 },
        { type: "tree_01", pos: { x: center - 28, y: center - 22 }, ori: 0, scale: 1 },
        { type: "stone_01", pos: { x: center + 26, y: center + 22 }, ori: 0, scale: 1 },
        { type: "barrel_01", pos: { x: center + 6, y: center + 18 }, ori: 0, scale: 1 },
    ];
    for (const ob of seedObstacles) {
        obstacles.push({
            __id: nextObjId++,
            __type: ObjectType.Obstacle,
            pos: ob.pos,
            ori: ob.ori,
            scale: ob.scale,
            healthT: 1,
            type: ob.type,
            layer: 0,
            dead: false,
            isDoor: false,
            isButton: false,
            isPuzzlePiece: false,
            isSkin: false,
        });
    }

    const seedLoots = [
        { type: "ak47", count: 1, pos: { x: center - 8, y: center + 4 } },
        { type: "762mm", count: 60, pos: { x: center - 7, y: center + 4 } },
        { type: "mp5", count: 1, pos: { x: center + 8, y: center - 4 } },
        { type: "9mm", count: 60, pos: { x: center + 9, y: center - 4 } },
        { type: "helmet02", count: 1, pos: { x: center, y: center + 8 } },
        { type: "chest02", count: 1, pos: { x: center, y: center - 8 } },
        { type: "backpack02", count: 1, pos: { x: center - 12, y: center - 6 } },
        { type: "bandage", count: 5, pos: { x: center + 12, y: center + 6 } },
    ];
    for (const lt of seedLoots) {
        loots.push({
            __id: nextObjId++,
            __type: ObjectType.Loot,
            pos: lt.pos,
            type: lt.type,
            count: lt.count,
            layer: 0,
            isOld: true,
            isPreloadedGun: lt.type === "ak47" || lt.type === "mp5",
            ownerId: 0,
        });
    }

    if (opts.addDummyTarget) {
        const did = nextObjId++;
        const dpid = nextPlayerId++;
        const dummy = {
            __id: did,
            __type: ObjectType.Player,
            playerId: dpid,
            teamId: dpid,
            groupId: dpid,
            name: "DummyTarget",
            pos: { x: center + 20, y: center },
            dir: { x: -1, y: 0 },
            outfit: "outfitBase",
            backpack: "backpack00",
            helmet: "",
            chest: "",
            activeWeapon: "fists",
            layer: 0,
            dead: false,
            downed: false,
            animType: 0,
            animSeq: 0,
            actionType: 0,
            actionSeq: 0,
            wearingPan: false,
            healEffect: false,
            lastStandEffect: false,
            frozen: false,
            hasteType: 0,
            actionItem: "",
            scale: 1,
            role: "",
            perks: [],
            health: 100,
            boost: 0,
            zoom: 28,
            scope: "1xscope",
            curWeapIdx: 2,
            inventory: makeInventory(),
            weapons: [
                { type: "", ammo: 0 },
                { type: "", ammo: 0 },
                { type: "fists", ammo: 0 },
                { type: "", ammo: 0 },
            ],
            input: null,
            lastInputSeq: 0,
            shootCooldown: 0,
            kills: 0,
            conn: null,
            isDummy: true,
        };
        players.set(dpid, dummy);
    }

    const httpServer = http.createServer((req, res) => {
        const reqUrl = new URL(req.url || "/", "http://localhost");
        if (req.method === "GET" && reqUrl.pathname === "/api/site_info") {
            const siteInfo = {
                modes: MOCK_MODES,
                pops: {
                    local: {
                        playerCount: players.size,
                        l10n: "index-local",
                    },
                },
                youtube: { name: "", link: "" },
                twitch: [],
                country: "VN",
                gitRevision: "mock",
                captchaEnabled: false,
                clientTheme: "main",
            };
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(siteInfo));
            return;
        }
        if (req.method === "POST" && reqUrl.pathname === "/api/find_game_v2") {
            const chunks = [];
            req.on("data", (c) => chunks.push(c));
            req.on("end", () => {
                let parsed = {};
                try {
                    const rawBody = Buffer.concat(chunks).toString("utf8");
                    if (rawBody) parsed = JSON.parse(rawBody) || {};
                } catch (_) {
                    // ignore invalid JSON and fall back to defaults
                }
                const modeIdx = typeof parsed.gameModeIdx === "number" ? parsed.gameModeIdx : 0;
                const mode = MOCK_MODES[modeIdx] || MOCK_MODES[0];
                const token = randomBytes(12).toString("hex");
                pendingTokens.set(token, { teamMode: mode.teamMode });
                if (pendingTokens.size > 512) {
                    const firstKey = pendingTokens.keys().next().value;
                    if (firstKey !== undefined) pendingTokens.delete(firstKey);
                }

                const body = JSON.stringify({
                    type: "success",
                    res: {
                        urls: [buildWsUrl(req)],
                        joinToken: token,
                    },
                });
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(body);
            });
            return;
        }
        if (req.method === "GET" && reqUrl.pathname === "/health") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, players: players.size }));
            return;
        }
        res.writeHead(404);
        res.end("Not found");
    });

    const wss = new IntegratedWebSocketServer(httpServer, {
        path: "/play",
        onConnection(conn) {
            conn.onMessage = (rawBuf) => {
                const ms = new MsgStream(rawBuf);
                const s = ms.getStream();
                while (true) {
                    const type = ms.deserializeMsgType();
                    if (type === MsgType.None) break;

                    if (type === MsgType.Join) {
                        const jm = new JoinMsg();
                        jm.deserialize(s);
                        if (jm.protocol !== PROTOCOL_VERSION) {
                            conn.close(4000, "invalid_protocol");
                            return;
                        }
                        const tokenInfo = pendingTokens.get(jm.joinToken);
                        if (tokenInfo) pendingTokens.delete(jm.joinToken);
                        const teamMode = tokenInfo ? tokenInfo.teamMode : GAME_CONFIG.TeamMode.Solo;

                        const idx = players.size;
                        const angle = (idx * 2.1) % (Math.PI * 2);
                        const spawnPos = {
                            x: math.clamp(center + Math.cos(angle) * 24, 16, mapSize - 16),
                            y: math.clamp(center + Math.sin(angle) * 24, 16, mapSize - 16),
                        };
                        const assignedTeamId = assignTeamId(teamMode);
                        const pid = nextPlayerId++;
                        const objId = nextObjId++;
                        const p = {
                            __id: objId,
                            __type: ObjectType.Player,
                            playerId: pid,
                            teamId: assignedTeamId,
                            groupId: assignedTeamId,
                            name: jm.name || `Bot_${pid}`,
                            pos: spawnPos,
                            dir: { x: 1, y: 0 },
                            outfit: jm.loadout.outfit || "outfitBase",
                            backpack: "backpack00",
                            helmet: "",
                            chest: "",
                            activeWeapon: jm.loadout.melee || "fists",
                            layer: 0,
                            dead: false,
                            downed: false,
                            animType: 0,
                            animSeq: 0,
                            actionType: 0,
                            actionSeq: 0,
                            wearingPan: false,
                            healEffect: false,
                            lastStandEffect: false,
                            frozen: false,
                            hasteType: 0,
                            actionItem: "",
                            scale: 1,
                            role: "",
                            perks: [],
                            health: 100,
                            boost: 0,
                            zoom: 28,
                            scope: "1xscope",
                            curWeapIdx: 2,
                            inventory: makeInventory(),
                            weapons: [
                                { type: "", ammo: 0 },
                                { type: "", ammo: 0 },
                                { type: jm.loadout.melee || "fists", ammo: 0 },
                                { type: "", ammo: 0 },
                            ],
                            input: null,
                            lastInputSeq: 0,
                            shootCooldown: 0,
                            kills: 0,
                            dirtyFull: true,
                            dirtyLocal: true,
                            conn,
                        };
                        players.set(pid, p);
                        clients.set(conn, p);

                        // Notify existing players about the new player
                        pendingNewObjs.push(p);
                        pendingPlayerInfos.push({
                            playerId: pid,
                            teamId: p.teamId,
                            groupId: p.groupId,
                            name: p.name,
                            loadout: { heal: "heal_basic", boost: "boost_basic" },
                        });

                        // 1. JoinedMsg
                        const joined = new JoinedMsg();
                        joined.teamMode = teamMode;
                        joined.playerId = objId;
                        joined.started = true;
                        joined.emotes = [...GAME_CONFIG.defaultEmoteLoadout];
                        sendBinaryMsg(conn, MsgType.Joined, joined);

                        // 2. MapMsg
                        const mapMsg = new MapMsg();
                        mapMsg.mapName = "main";
                        mapMsg.seed = 1337;
                        mapMsg.width = mapSize;
                        mapMsg.height = mapSize;
                        mapMsg.shoreInset = 16;
                        mapMsg.grassInset = 8;
                        mapMsg.places = [
                            { name: "Arena", pos: { x: 0.5, y: 0.5 } },
                        ];
                        mapMsg.objects = obstacles.map((o) => ({
                            pos: o.pos,
                            scale: o.scale,
                            type: o.type,
                            ori: o.ori,
                        }));
                        sendBinaryMsg(conn, MsgType.Map, mapMsg);

                        // 3. Initial full UpdateMsg snapshot
                        const initUpd = new UpdateMsg();
                        initUpd.activePlayerId = objId;
                        initUpd.activePlayerIdDirty = true;
                        initUpd.gasDirty = true;
                        initUpd.gasData = {
                            mode: GAME_CONFIG.GasMode.Waiting,
                            duration: 60,
                            posOld: { x: center, y: center },
                            posNew: { x: center, y: center },
                            radOld: mapSize * 0.7,
                            radNew: mapSize * 0.5,
                        };
                        initUpd.gasTDirty = true;
                        initUpd.gasT = 0;

                        const fullObjs = [];
                        for (const o of obstacles) fullObjs.push(encodeObjectForUpdate(o));
                        for (const l of loots) fullObjs.push(encodeObjectForUpdate(l));
                        for (const pl of players.values()) {
                            fullObjs.push(encodeObjectForUpdate(pl));
                            initUpd.playerInfos.push({
                                playerId: pl.__id,
                                teamId: pl.teamId,
                                groupId: pl.groupId,
                                name: pl.name,
                                loadout: { heal: "heal_basic", boost: "boost_basic" },
                            });
                        }
                        initUpd.fullObjects = fullObjs;
                        initUpd.activePlayerData = {
                            healthDirty: true,
                            health: p.health,
                            boostDirty: true,
                            boost: p.boost,
                            zoomDirty: true,
                            zoom: p.zoom,
                            actionDirty: false,
                            inventoryDirty: true,
                            scope: p.scope,
                            inventory: p.inventory,
                            weapsDirty: true,
                            curWeapIdx: p.curWeapIdx,
                            weapons: p.weapons,
                            spectatorCountDirty: false,
                        };
                        initUpd.ack = 0;
                        sendBinaryMsg(conn, MsgType.Update, initUpd);
                    } else if (type === MsgType.Input) {
                        const p = clients.get(conn);
                        const im = new InputMsg();
                        im.deserialize(s);
                        if (p && !p.dead) {
                            p.input = im;
                            p.lastInputSeq = im.seq;
                        }
                    } else if (type === MsgType.Emote) {
                        const p = clients.get(conn);
                        const em = new EmoteMsg();
                        em.deserialize(s);
                        if (p && !p.dead) {
                            pendingEmotes.push({
                                playerId: p.__id,
                                type: em.type,
                                itemType: "",
                                isPing: em.isPing,
                                pos: em.pos,
                            });
                        }
                    }
                    s.readAlignToNextByte();
                }
            };

            conn.onClose = () => {
                const p = clients.get(conn);
                if (p) {
                    clients.delete(conn);
                    players.delete(p.playerId);
                    deletedObjIds.push(p.__id);
                }
            };
        },
    });

    function encodeObjectForUpdate(obj) {
        const streams = encodeObjectStreams(obj);
        return {
            __id: obj.__id,
            __type: obj.__type,
            partialStream: streams.partialStream,
            fullStream: streams.fullStream,
        };
    }

    const timer = setInterval(() => {
        const dt = tickMs / 1000;
        const speed = 12;
        const movedPlayers = [];

        for (const p of players.values()) {
            if (p.dead) continue;
            if (p.shootCooldown > 0) p.shootCooldown = Math.max(0, p.shootCooldown - dt);

            const im = p.input;
            if (im) {
                let mx = (im.moveRight ? 1 : 0) - (im.moveLeft ? 1 : 0);
                let my = (im.moveUp ? 1 : 0) - (im.moveDown ? 1 : 0);
                if (mx !== 0 || my !== 0) {
                    const len = Math.hypot(mx, my);
                    mx /= len;
                    my /= len;
                    p.pos.x = math.clamp(p.pos.x + mx * speed * dt, 4, mapSize - 4);
                    p.pos.y = math.clamp(p.pos.y + my * speed * dt, 4, mapSize - 4);
                }
                if (im.toMouseDir && Math.hypot(im.toMouseDir.x, im.toMouseDir.y) > 0.01) {
                    p.dir = v2.normalize(im.toMouseDir);
                }

                // Process discrete inputs
                for (let i = 0; i < im.inputs.length; i++) {
                    const code = im.inputs[i];
                    if (code === GAME_CONFIG.Input.Interact) {
                        for (let j = loots.length - 1; j >= 0; j--) {
                            const lt = loots[j];
                            if (v2.distance(p.pos, lt.pos) <= 3.5) {
                                loots.splice(j, 1);
                                deletedObjIds.push(lt.__id);
                                if (lt.type === "ak47" || lt.type === "mp5") {
                                    const slot = p.weapons[0].type === "" ? 0 : 1;
                                    p.weapons[slot] = { type: lt.type, ammo: lt.type === "ak47" ? 30 : 30 };
                                    p.curWeapIdx = slot;
                                    p.activeWeapon = lt.type;
                                    p.dirtyFull = true;
                                    p.dirtyLocal = true;
                                } else if (lt.type === "helmet02") {
                                    p.helmet = "helmet02";
                                    p.dirtyFull = true;
                                } else if (lt.type === "chest02") {
                                    p.chest = "chest02";
                                    p.dirtyFull = true;
                                } else if (lt.type === "backpack02") {
                                    p.backpack = "backpack02";
                                    p.dirtyFull = true;
                                } else if (p.inventory[lt.type] !== undefined) {
                                    p.inventory[lt.type] += lt.count;
                                    p.dirtyLocal = true;
                                }
                                break;
                            }
                        }
                    } else if (code === GAME_CONFIG.Input.EquipPrimary && p.weapons[0].type) {
                        p.curWeapIdx = 0;
                        p.activeWeapon = p.weapons[0].type;
                        p.dirtyFull = true;
                        p.dirtyLocal = true;
                    } else if (code === GAME_CONFIG.Input.EquipSecondary && p.weapons[1].type) {
                        p.curWeapIdx = 1;
                        p.activeWeapon = p.weapons[1].type;
                        p.dirtyFull = true;
                        p.dirtyLocal = true;
                    } else if (code === GAME_CONFIG.Input.EquipMelee) {
                        p.curWeapIdx = 2;
                        p.activeWeapon = p.weapons[2].type;
                        p.dirtyFull = true;
                        p.dirtyLocal = true;
                    }
                }

                // Firing
                if ((im.shootStart || im.shootHold) && p.shootCooldown <= 0) {
                    const activeSlot = p.weapons[p.curWeapIdx];
                    if (activeSlot && activeSlot.type && p.curWeapIdx <= 1 && activeSlot.ammo > 0) {
                        activeSlot.ammo -= 1;
                        p.dirtyLocal = true;
                        p.shootCooldown = 0.12;
                        const bulletStart = {
                            x: p.pos.x + p.dir.x * 2,
                            y: p.pos.y + p.dir.y * 2,
                        };
                        const bulletDir = v2.copy(p.dir);
                        pendingBullets.push({
                            playerId: p.__id,
                            startPos: bulletStart,
                            dir: bulletDir,
                            bulletType: activeSlot.type === "ak47" ? "bullet_ak47" : "bullet_mp5",
                            layer: p.layer,
                            varianceT: 0.5,
                            distAdjIdx: 8,
                            clipDistance: false,
                            distance: 0,
                            shotFx: true,
                            shotSourceType: activeSlot.type,
                            shotOffhand: false,
                            lastShot: activeSlot.ammo === 0,
                            reflectCount: 0,
                            reflectObjId: 0,
                            hasModifier: false,
                            hasSpecialFx: false,
                        });
                        if (combatDamage) {
                            let bestTarget = null;
                            let bestProj = 60;
                            for (const other of players.values()) {
                                if (other.__id === p.__id || other.dead) continue;
                                if (other.teamId === p.teamId && !other.isDummy) continue;
                                const dx = other.pos.x - bulletStart.x;
                                const dy = other.pos.y - bulletStart.y;
                                const proj = dx * bulletDir.x + dy * bulletDir.y;
                                if (proj < 0 || proj > bestProj) continue;
                                const perpSq = dx * dx + dy * dy - proj * proj;
                                if (perpSq <= 1.25 * 1.25) {
                                    bestProj = proj;
                                    bestTarget = other;
                                }
                            }
                            if (bestTarget) {
                                bestTarget.health = Math.max(0, bestTarget.health - 12);
                                bestTarget.dirtyLocal = true;
                                if (bestTarget.health <= 0) {
                                    p.kills = (p.kills || 0) + 1;
                                    const km = new KillMsg();
                                    km.damageType = GAME_CONFIG.DamageType.Player;
                                    km.itemSourceType = activeSlot.type;
                                    km.targetId = bestTarget.__id;
                                    km.killerId = p.__id;
                                    km.killCreditId = p.__id;
                                    km.killerKills = Math.min(255, p.kills);
                                    km.downed = false;
                                    km.killed = true;
                                    pendingKills.push(km);

                                    // Respawn target cleanly in the arena so mock training continues
                                    const rAngle = ((tickCounter + bestTarget.__id) * 1.73) % (Math.PI * 2);
                                    bestTarget.health = 100;
                                    bestTarget.pos = {
                                        x: math.clamp(center + Math.cos(rAngle) * 26, 16, mapSize - 16),
                                        y: math.clamp(center + Math.sin(rAngle) * 26, 16, mapSize - 16),
                                    };
                                    bestTarget.dirtyFull = true;
                                    bestTarget.dirtyLocal = true;
                                }
                            }
                        }
                    }
                    im.shootStart = false;
                }
                // Clear one-shot inputs
                im.inputs = [];
            }
            movedPlayers.push(p);
        }

        tickCounter += 1;
        if (clients.size > 0 && loots.length <= 2 && tickCounter % 90 === 0) {
            spawnArenaLoot();
        }

        if (clients.size === 0) {
            deletedObjIds.length = 0;
            pendingBullets.length = 0;
            pendingKills.length = 0;
            pendingEmotes.length = 0;
            pendingNewObjs.length = 0;
            pendingPlayerInfos.length = 0;
            return;
        }

        const fullObjs = [];
        for (const no of pendingNewObjs) {
            fullObjs.push(encodeObjectForUpdate(no));
        }
        for (const pl of players.values()) {
            if (pl.dirtyFull && !pendingNewObjs.includes(pl)) {
                fullObjs.push(encodeObjectForUpdate(pl));
            }
            pl.dirtyFull = false;
        }

        for (const [conn, p] of clients.entries()) {
            const upd = new UpdateMsg();
            upd.delObjIds = deletedObjIds.slice();
            upd.fullObjects = fullObjs;
            upd.partObjects = movedPlayers.map((mp) => ({
                __id: mp.__id,
                __type: mp.__type,
                pos: mp.pos,
                dir: mp.dir,
            }));
            upd.playerInfos = pendingPlayerInfos.map((info) => {
                const pl = players.get(info.playerId);
                return {
                    ...info,
                    playerId: (pl && pl.__id) || info.playerId,
                };
            });
            upd.bullets = pendingBullets;
            upd.emotes = pendingEmotes;
            upd.activePlayerData = p.dirtyLocal
                ? {
                    healthDirty: true,
                    health: p.health,
                    boostDirty: true,
                    boost: p.boost,
                    zoomDirty: true,
                    zoom: p.zoom,
                    inventoryDirty: true,
                    scope: p.scope,
                    inventory: p.inventory,
                    weapsDirty: true,
                    curWeapIdx: p.curWeapIdx,
                    weapons: p.weapons,
                }
                : {};
            p.dirtyLocal = false;
            upd.ack = p.lastInputSeq;
            sendBinaryMsg(conn, MsgType.Update, upd);
            for (let k = 0; k < pendingKills.length; k++) {
                sendBinaryMsg(conn, MsgType.Kill, pendingKills[k]);
            }
        }

        deletedObjIds.length = 0;
        pendingBullets.length = 0;
        pendingKills.length = 0;
        pendingEmotes.length = 0;
        pendingNewObjs.length = 0;
        pendingPlayerInfos.length = 0;
    }, tickMs);

    if (typeof timer.unref === "function") timer.unref();

    await new Promise((resolve) => {
        httpServer.listen(port, host, resolve);
    });
    const addr = httpServer.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : port;

    const publicWsUrl = buildWsUrl(null);
    const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
    const apiBase = publicHost && !publicHost.startsWith("ws://") && !publicHost.startsWith("wss://")
        ? `http://${publicHost.replace(/\/+$/, "")}`
        : `http://${displayHost}:${actualPort}`;

    return {
        httpServer,
        wss,
        host,
        port: actualPort,
        apiUrl: apiBase,
        wsUrl: publicWsUrl,
        players,
        loots,
        obstacles,
        async stop() {
            clearInterval(timer);
            wss.close();
            await new Promise((resolve) => httpServer.close(resolve));
        },
    };
}

// Run standalone if invoked directly: `node mockServer.mjs [--host 0.0.0.0] [--port 8000] [--public-host 192.168.1.50:8000]`
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    (async () => {
        let host = "127.0.0.1";
        let port = 8000;
        let publicHost = "";
        let dummy = true;
        for (let i = 2; i < process.argv.length; i++) {
            const arg = process.argv[i];
            if (arg === "--host" && process.argv[i + 1]) {
                host = process.argv[++i];
            } else if (arg === "--port" && process.argv[i + 1]) {
                const parsed = parseInt(process.argv[++i], 10);
                if (!Number.isNaN(parsed) && parsed >= 0) port = parsed;
            } else if (arg === "--public-host" && process.argv[i + 1]) {
                publicHost = process.argv[++i];
            } else if (arg === "--no-dummy") {
                dummy = false;
            } else if (arg === "-h" || arg === "--help") {
                console.log("Usage: node mockServer.mjs [--host 127.0.0.1|0.0.0.0] [--port 8000] [--public-host <ip:port>] [--no-dummy]");
                process.exit(0);
            }
        }
        const srv = await startMockServer({ host, port, publicHost, addDummyTarget: dummy });
        console.log(`[MockServer] Bind: ${srv.host}:${srv.port}`);
        console.log(`[MockServer] API:  ${srv.apiUrl} (GET /api/site_info, POST /api/find_game_v2)`);
        console.log(`[MockServer] WS:   ${srv.wsUrl}`);
    })().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
