// Pure JS WebSocket AI Bot Client
// Connects Survev's binary WebSocket protocol directly to WorldState & WorldSpaceBrain.

import { ExtensionBrainBridge } from "./ai/extensionBridge.mjs";
import { WorldState } from "./ai/worldState.mjs";
import {
    DEFAULT_EMOTES,
    DEFAULT_MELEES,
    DEFAULT_OUTFITS,
    GAME_CONFIG,
    PROTOCOL_VERSION,
} from "./defsData.mjs";
import { math } from "./geom.mjs";
import {
    AliveCountsMsg,
    Constants,
    EmoteMsg,
    GameOverMsg,
    InputMsg,
    JoinedMsg,
    JoinMsg,
    KillMsg,
    MapMsg,
    MsgStream,
    MsgType,
    PickupMsg,
    PlayerStatsMsg,
    RoleAnnouncementMsg,
    UpdateMsg,
    UpdatePassMsg,
} from "./protocol.mjs";

function pickRandom(arr, fallback) {
    if (!arr || arr.length === 0) return fallback;
    return arr[(Math.random() * arr.length) | 0];
}

function getNow() {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export class WsBotClient {
    /**
     * @param {object} opts
     * @param {string} opts.wsUrl - WebSocket URL
     * @param {string} [opts.joinToken] - Matchmaking joinToken
     * @param {string} [opts.name] - Bot player name
     * @param {boolean} [opts.botFlag] - JoinMsg.bot flag (default false)
     * @param {boolean} [opts.touchMove] - Send analog 360° touchMoveDir instead of 8-way WASD
     * @param {number} [opts.tickRateHz] - AI tick rate (5..33, default 25)
     * @param {"none"|"sole"|"target"} [opts.hunterMode]
     * @param {string[]} [opts.targetNames]
     * @param {string[]} [opts.spareNames]
     * @param {function} [opts.createConnection] - Factory (url, opts) => WS connection
     * @param {object} [opts.connectionOpts]
     * @param {object} [opts.connection] - Pre-built connection
     * @param {function} [opts.onLog]
     * @param {function} [opts.onGameOver]
     * @param {function} [opts.onDisconnect]
     */
    constructor(opts = {}) {
        this.wsUrl = opts.wsUrl || "";
        this.joinToken = opts.joinToken || "";
        this.name = (opts.name || "SurvevBot").slice(0, Constants.PlayerNameMaxLen);
        this.botFlag = opts.botFlag !== undefined ? !!opts.botFlag : false;
        this.touchMove = !!opts.touchMove;
        this.tickRateHz = Math.max(5, Math.min(33, opts.tickRateHz || 33));
        this.onLog = opts.onLog || null;
        this.onGameOver = opts.onGameOver || null;
        this.onDisconnect = opts.onDisconnect || null;

        this.connected = false;
        this.disconnected = false;
        this.lastError = "";
        this.seq = 0;
        this.seqInFlight = false;
        this.seqSendTime = 0;
        this.pingMs = 45;
        this.sendStream = new MsgStream(new ArrayBuffer(2048));

        this.world = new WorldState();
        this.brain = new ExtensionBrainBridge({
            hunterMode: opts.hunterMode || "none",
            targetNames: opts.targetNames || [],
            spareNames: opts.spareNames || [],
            latencyMs: this.pingMs,
        });

        this.lastCommand = null;
        this.stats = {
            ticks: 0,
            inputsSent: 0,
            updatesRecv: 0,
            kills: 0,
            dead: false,
            won: false,
            rank: 0,
        };

        this._loopTimer = null;
        this.connection = null;
        this._createConnection = opts.createConnection || null;
        this._connectionOpts = opts.connectionOpts || {};
        this.loadout = opts.loadout || this._buildDefaultLoadout();

        if (opts.connection) {
            this.attachConnection(opts.connection);
        }
    }

    get joined() {
        return this.world.joined;
    }

    get mapLoaded() {
        return this.world.map.loaded;
    }

    get gameOver() {
        return this.world.gameOver;
    }

    _buildDefaultLoadout() {
        const emotes = DEFAULT_EMOTES.length >= 4
            ? [
                pickRandom(DEFAULT_EMOTES, "emote_happyface"),
                pickRandom(DEFAULT_EMOTES, "emote_thumbsup"),
                pickRandom(DEFAULT_EMOTES, "emote_surviv"),
                pickRandom(DEFAULT_EMOTES, "emote_sadface"),
                "",
                "",
            ]
            : [...GAME_CONFIG.defaultEmoteLoadout];
        return {
            outfit: pickRandom(DEFAULT_OUTFITS, "outfitBase"),
            melee: pickRandom(DEFAULT_MELEES, "fists"),
            heal: "heal_basic",
            boost: "boost_basic",
            emotes,
        };
    }

    configureHunter(hunterMode = "none", targetNames = [], spareNames = []) {
        this.brain.configureHunter(hunterMode, targetNames, spareNames);
    }

    connect() {
        if (this.connection) return this._connectPromise;
        if (!this._createConnection) {
            throw new Error("WsBotClient requires createConnection(url, opts) or connection");
        }
        return this.attachConnection(this._createConnection(this.wsUrl, this._connectionOpts));
    }

    attachConnection(conn) {
        this.connection = conn;
        this.disconnected = false;

        this._connectPromise = new Promise((resolve, reject) => {
            let settled = false;

            conn.onOpen = () => {
                this.connected = true;
                this.lastError = "";
                this._sendJoin();
                if (!settled) {
                    settled = true;
                    resolve();
                }
            };

            conn.onError = (err) => {
                const msg = (err && err.message) || err || "unknown";
                this.lastError = String(msg);
                if (this.onLog) {
                    this.onLog("error", `[${this.name}] WS error: ${msg}`);
                }
                if (!settled) {
                    settled = true;
                    reject(err instanceof Error ? err : new Error(String(err || "WebSocket error")));
                }
            };

            conn.onClose = (code, reason) => {
                this.connected = false;
                this.disconnected = true;
                if (code && code !== 1000 && !this.lastError) {
                    this.lastError = reason ? `closed(${code}): ${reason}` : `closed(${code})`;
                }
                this.stopLoop();
                if (this.onLog) {
                    this.onLog("info", `[${this.name}] WS closed (code=${code}, reason="${reason || ""}")`);
                }
                if (!settled) {
                    settled = true;
                    reject(new Error(`WebSocket closed before open (code=${code}, reason=${reason})`));
                }
                if (this.onDisconnect) this.onDisconnect(code, reason);
            };

            conn.onMessage = (data) => {
                this._onRawMessage(data);
            };
        });

        return this._connectPromise;
    }

    _sendJoin() {
        const joinMsg = new JoinMsg();
        joinMsg.protocol = PROTOCOL_VERSION;
        joinMsg.joinToken = this.joinToken;
        joinMsg.name = this.name;
        joinMsg.useTouch = this.touchMove;
        joinMsg.isMobile = false;
        joinMsg.bot = this.botFlag;
        joinMsg.loadout = this.loadout;
        this.sendMsg(MsgType.Join, joinMsg);
    }

    sendMsg(type, msg) {
        if (!this.connection) return;
        this.sendStream.stream.index = 0;
        this.sendStream.serializeMsg(type, msg);
        this.connection.send(this.sendStream.getBuffer());
    }

    _onRawMessage(data) {
        const msgStream = new MsgStream(data);
        const s = msgStream.getStream();
        while (true) {
            const type = msgStream.deserializeMsgType();
            if (type === MsgType.None) break;
            this._onMsg(type, s);
            s.readAlignToNextByte();
        }
    }

    _onMsg(type, stream) {
        const now = getNow();
        switch (type) {
            case MsgType.Joined: {
                const msg = new JoinedMsg();
                msg.deserialize(stream);
                this.world.onJoined(msg);
                if (this.onLog) {
                    this.onLog("info", `[${this.name}] Joined match (playerId=${msg.playerId}, teamMode=${msg.teamMode})`);
                }
                break;
            }
            case MsgType.Map: {
                const msg = new MapMsg();
                msg.deserialize(stream);
                this.world.onMap(msg);
                this.brain.reset();
                if (this.onLog) {
                    this.onLog("info", `[${this.name}] Map loaded: ${msg.mapName} (${msg.width}x${msg.height}, objects=${msg.objects.length})`);
                }
                break;
            }
            case MsgType.Update: {
                const msg = new UpdateMsg();
                msg.deserialize(stream);
                this.stats.updatesRecv += 1;
                if (msg.ack === this.seq && this.seqInFlight) {
                    this.seqInFlight = false;
                    this.pingMs = Math.max(1, Date.now() - this.seqSendTime);
                    this.brain.latencyMs = this.pingMs;
                }
                this.world.onUpdate(msg, now);
                break;
            }
            case MsgType.Kill: {
                const msg = new KillMsg();
                msg.deserialize(stream);
                this.world.onKill(msg);
                this.stats.kills = this.world.kills;
                this.stats.dead = this.world.dead;
                break;
            }
            case MsgType.Pickup: {
                const msg = new PickupMsg();
                msg.deserialize(stream);
                this.world.onPickup(msg, now);
                break;
            }
            case MsgType.GameOver: {
                const msg = new GameOverMsg();
                msg.deserialize(stream);
                this.world.onGameOver(msg);
                this.stats.won = !!msg.gameOver;
                this.stats.rank = msg.teamRank;
                this.stats.dead = this.world.dead;
                if (this.onGameOver) this.onGameOver(msg);
                break;
            }
            case MsgType.RoleAnnouncement: {
                new RoleAnnouncementMsg().deserialize(stream);
                break;
            }
            case MsgType.PlayerStats: {
                new PlayerStatsMsg().deserialize(stream);
                break;
            }
            case MsgType.UpdatePass: {
                new UpdatePassMsg().deserialize(stream);
                break;
            }
            case MsgType.AliveCounts: {
                new AliveCountsMsg().deserialize(stream);
                break;
            }
            default:
                break;
        }
    }

    /**
     * Runs one pure world-space AI tick and sends InputMsg (and optional EmoteMsg) over WebSocket.
     * @returns {InputMsg|null}
     */
    tick(now = getNow()) {
        if (!this.connected || !this.world.joined || !this.world.map.loaded || this.world.gameOver) {
            return null;
        }
        const cmd = this.brain.tick(this.world, now);
        if (!cmd) return null;

        this.lastCommand = cmd;
        this.stats.ticks += 1;

        const msg = new InputMsg();
        this.seq = (this.seq + 1) & 255;
        msg.seq = this.seq;
        if (!this.seqInFlight) {
            this.seqInFlight = true;
            this.seqSendTime = Date.now();
        }

        if (this.touchMove) {
            const moveLen = Math.hypot(cmd.moveDir.x, cmd.moveDir.y);
            msg.touchMoveActive = moveLen > 0.05;
            if (msg.touchMoveActive) {
                msg.touchMoveDir = {
                    x: cmd.moveDir.x / moveLen,
                    y: cmd.moveDir.y / moveLen,
                };
                msg.touchMoveLen = 255;
            }
        } else {
            msg.moveRight = !!cmd.moveRight;
            msg.moveLeft = !!cmd.moveLeft;
            msg.moveUp = !!cmd.moveUp;
            msg.moveDown = !!cmd.moveDown;
        }

        const aimLen = Math.hypot(cmd.aimDir.x, cmd.aimDir.y);
        msg.toMouseDir = aimLen > 1e-4
            ? { x: cmd.aimDir.x / aimLen, y: cmd.aimDir.y / aimLen }
            : { x: 1, y: 0 };
        msg.toMouseLen = math.clamp(cmd.aimDist, 0, Constants.MouseMaxDist);

        msg.shootStart = !!cmd.shootStart;
        msg.shootHold = !!cmd.shootHold;
        for (let i = 0; i < cmd.inputs.length; i++) {
            msg.addInput(cmd.inputs[i]);
        }
        msg.useItem = cmd.useItem || "";

        this.sendMsg(MsgType.Input, msg);
        this.stats.inputsSent += 1;

        if (cmd.ping) {
            const em = new EmoteMsg();
            em.type = cmd.ping.type;
            em.pos = cmd.ping.pos;
            em.isPing = true;
            this.sendMsg(MsgType.Emote, em);
        } else if (cmd.emote) {
            const em = new EmoteMsg();
            em.type = cmd.emote.type;
            em.pos = cmd.emote.pos;
            em.isPing = false;
            this.sendMsg(MsgType.Emote, em);
        }

        return msg;
    }

    startLoop() {
        if (this._loopTimer) return;
        const intervalMs = Math.round(1000 / this.tickRateHz);
        this._loopTimer = setInterval(() => {
            try {
                this.tick(getNow());
            } catch (err) {
                if (this.onLog) {
                    this.onLog("error", `[${this.name}] Tick error: ${(err && err.stack) || err}`);
                }
            }
        }, intervalMs);
    }

    stopLoop() {
        if (this._loopTimer) {
            clearInterval(this._loopTimer);
            this._loopTimer = null;
        }
    }

    getStatusSnapshot() {
        const self = this.world.getSelf();
        let state = "CONNECTING";
        if (!this.connected && this.lastError) {
            state = "ERROR";
        } else if (this.disconnected) {
            state = "DISCONNECTED";
        } else if (this.stats.won) {
            state = "VICTORY";
        } else if (this.stats.dead || this.world.gameOver) {
            state = "DEAD";
        } else if (this.connected && (!this.world.joined || !this.world.map.loaded)) {
            state = "LOADING";
        } else if (this.connected && this.world.joined && this.world.map.loaded) {
            state = "IN_GAME";
        }

        let weapon = "fists";
        let ammo = null;
        if (self) {
            const slots = self.weapons || [];
            const activeSlot = slots[self.curWeapIdx];
            if (activeSlot && activeSlot.type) {
                weapon = activeSlot.type;
                if (self.curWeapIdx <= 1 && typeof activeSlot.ammo === "number") {
                    ammo = activeSlot.ammo;
                }
            } else if (self.activeWeapon) {
                weapon = self.activeWeapon;
            }
        }

        return {
            name: this.name,
            connected: this.connected,
            joined: this.world.joined,
            mapLoaded: this.world.map.loaded,
            gameOver: this.world.gameOver,
            dead: this.stats.dead,
            won: this.stats.won,
            rank: this.stats.rank,
            state,
            mode: (this.lastCommand && this.lastCommand.mode) || "IDLE",
            goal: (this.lastCommand && this.lastCommand.goal) || "",
            hp: self && typeof self.health === "number" ? Math.round(self.health) : null,
            boost: self && typeof self.boost === "number" ? Math.round(self.boost) : 0,
            weapon,
            ammo,
            enemies: this.world.getEnemies().length,
            kills: this.stats.kills,
            pingMs: this.pingMs,
            ticks: this.stats.ticks,
            updatesRecv: this.stats.updatesRecv,
            pos: self && self.pos ? { x: Math.round(self.pos.x), y: Math.round(self.pos.y) } : null,
            error: this.lastError,
        };
    }

    dispose() {
        this.stopLoop();
        if (this.brain && typeof this.brain.dispose === "function") {
            this.brain.dispose();
        }
        if (this.connection) {
            this.connection.resetAndClose();
            this.connection = null;
        }
        this.connected = false;
        this.disconnected = true;
    }
}
