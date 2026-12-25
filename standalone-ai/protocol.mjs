// Pure JS Survev Binary Protocol Codec
// Bit-exact match with shared/lib/bitBuffer.ts and shared/net/*.ts

import { GAME_CONFIG, GAME_TYPE_IDS, MAP_TYPE_IDS, PROTOCOL_VERSION } from "./defsData.mjs";
import { collider, math, v2 } from "./geom.mjs";

export { PROTOCOL_VERSION };
export const GameConfig = GAME_CONFIG;

const GAME_TYPE_TO_ID = Object.create(null);
for (let i = 0; i < GAME_TYPE_IDS.length; i++) {
    GAME_TYPE_TO_ID[GAME_TYPE_IDS[i]] = i;
}

const MAP_TYPE_TO_ID = Object.create(null);
for (let i = 0; i < MAP_TYPE_IDS.length; i++) {
    MAP_TYPE_TO_ID[MAP_TYPE_IDS[i]] = i;
}

export function gameTypeToId(type) {
    const id = GAME_TYPE_TO_ID[type];
    if (id === undefined) {
        throw new Error(`Invalid GameObject type: "${type}"`);
    }
    return id;
}

export function gameIdToType(id) {
    const t = GAME_TYPE_IDS[id];
    return t !== undefined ? t : "";
}

export function mapTypeToId(type) {
    const id = MAP_TYPE_TO_ID[type];
    if (id === undefined) {
        throw new Error(`Invalid MapObject type: "${type}"`);
    }
    return id;
}

export function mapIdToType(id) {
    const t = MAP_TYPE_IDS[id];
    return t !== undefined ? t : "";
}

export const Constants = {
    MaxPosition: 1024,
    MapNameMaxLen: 24,
    PlayerNameMaxLen: 16,
    MouseMaxDist: 64,
    SmokeMaxRad: 10,
    ActionMaxDuration: 8.5,
    AirstrikeZoneMaxRad: 256,
    AirstrikeZoneMaxDuration: 60,
    PlayerMinScale: 0.75,
    PlayerMaxScale: 2,
    MapObjectMinScale: 0.125,
    MapObjectMaxScale: 2.5,
    MaxPerks: 8,
    MaxMapIndicators: 16,
};

const getBits = (n) => Math.ceil(Math.log2(n));

export const BitSizes = {
    Action: getBits(GAME_CONFIG.Action.Count),
    Anim: getBits(GAME_CONFIG.Anim.Count),
    Haste: getBits(GAME_CONFIG.HasteType.Count),
    Perks: getBits(Constants.MaxPerks),
    MapIndicators: getBits(Constants.MaxMapIndicators),
};

export const MsgType = {
    None: 0,
    Join: 1,
    _Disconnect: 2,
    Input: 3,
    Edit: 4,
    Joined: 5,
    Update: 6,
    Kill: 7,
    GameOver: 8,
    Pickup: 9,
    Map: 10,
    Spectate: 11,
    DropItem: 12,
    Emote: 13,
    PlayerStats: 14,
    AdStatus: 15,
    Loadout: 16,
    RoleAnnouncement: 17,
    Stats: 18,
    UpdatePass: 19,
    AliveCounts: 20,
    PerkModeRoleSelect: 21,
};

export const PickupMsgType = {
    Full: 0,
    AlreadyOwned: 1,
    AlreadyEquipped: 2,
    BetterItemEquipped: 3,
    Success: 4,
    GunCannotFire: 5,
    MaxPerks: 6,
};

export const ObjectType = {
    Invalid: 0,
    Player: 1,
    Obstacle: 2,
    Loot: 3,
    LootSpawner: 4,
    DeadBody: 5,
    Building: 6,
    Structure: 7,
    Decal: 8,
    Projectile: 9,
    Smoke: 10,
    Airdrop: 11,
};

export const SpectateAction = {
    None: 0,
    Begin: 1,
    Next: 2,
    Prev: 3,
};

export const UpdateExtFlags = {
    DeletedObjects: 1 << 0,
    FullObjects: 1 << 1,
    ActivePlayerId: 1 << 2,
    Gas: 1 << 3,
    GasCircle: 1 << 4,
    PlayerInfos: 1 << 5,
    DeletePlayerIds: 1 << 6,
    PlayerStatus: 1 << 7,
    GroupStatus: 1 << 8,
    Bullets: 1 << 9,
    Explosions: 1 << 10,
    Emotes: 1 << 11,
    Planes: 1 << 12,
    AirstrikeZones: 1 << 13,
    MapIndicators: 1 << 14,
    KillLeader: 1 << 15,
};

function assert(cond, msg) {
    if (!cond) {
        throw new Error(msg || "Protocol assertion failed");
    }
}

function min(a, b) {
    return a < b ? a : b;
}

const utf8Decoder = typeof TextDecoder !== "undefined"
    ? new TextDecoder()
    : {
        decode(bytes) {
            let out = "";
            for (let i = 0; i < bytes.length;) {
                const b0 = bytes[i++];
                if (b0 < 0x80) out += String.fromCharCode(b0);
                else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
                    out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f));
                } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
                    const b1 = bytes[i++] & 0x3f;
                    const b2 = bytes[i++] & 0x3f;
                    out += String.fromCharCode(((b0 & 0x0f) << 12) | (b1 << 6) | b2);
                } else {
                    out += "\ufffd";
                }
            }
            return out;
        },
    };

const utf8Encoder = typeof TextEncoder !== "undefined"
    ? new TextEncoder()
    : {
        encode(str) {
            const bytes = [];
            for (let i = 0; i < str.length; i++) {
                const cp = str.charCodeAt(i);
                if (cp < 0x80) bytes.push(cp);
                else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
                else bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
            }
            return new Uint8Array(bytes);
        },
    };

function normalizeToArrayBuffer(buf) {
    if (buf instanceof ArrayBuffer) return buf;
    if (ArrayBuffer.isView(buf)) {
        if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength && buf.buffer instanceof ArrayBuffer) {
            return buf.buffer;
        }
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    throw new Error(`Invalid buffer type: ${typeof buf}`);
}

export class BitView {
    constructor(source, byteOffset, byteLength) {
        const ab = normalizeToArrayBuffer(source);
        const off = byteOffset || 0;
        const len = byteLength || ab.byteLength - off;
        this._view = new Uint8Array(ab, off, len);
    }

    get view() {
        return this._view;
    }

    get buffer() {
        return this._view.buffer;
    }

    get byteLength() {
        return this._view.length;
    }

    getBits(offset, bits, signed) {
        const available = this._view.length * 8 - offset;
        if (bits > available) {
            throw new Error(`Cannot get ${bits} bit(s) from offset ${offset}, ${available} available`);
        }
        let value = 0;
        for (let i = 0; i < bits;) {
            const remaining = bits - i;
            const bitOffset = offset & 7;
            const currentByte = this._view[offset >> 3];
            const read = min(remaining, 8 - bitOffset);
            const mask = (1 << read) - 1;
            const readBits = (currentByte >> bitOffset) & mask;
            value |= readBits << i;
            offset += read;
            i += read;
        }
        if (signed) {
            if (bits !== 32 && value & (1 << (bits - 1))) {
                value |= -1 ^ ((1 << bits) - 1);
            }
            return value;
        }
        return value >>> 0;
    }

    setBits(offset, value, bits) {
        const available = this._view.length * 8 - offset;
        if (bits > available) {
            throw new Error(`Cannot set ${bits} bit(s) from offset ${offset}, ${available} available`);
        }
        for (let i = 0; i < bits;) {
            let wrote;
            if (bits - i >= 8 && (offset & 7) === 0) {
                this._view[offset >> 3] = value & 0xff;
                wrote = 8;
            } else {
                const remaining = bits - i;
                const bitOffset = offset & 7;
                const byteOffset = offset >> 3;
                wrote = min(remaining, 8 - bitOffset);
                const mask = ~(0xff << wrote);
                const writeBits = value & mask;
                const destMask = ~(mask << bitOffset);
                this._view[byteOffset] = (this._view[byteOffset] & destMask) | (writeBits << bitOffset);
            }
            value = value >> wrote;
            offset += wrote;
            i += wrote;
        }
    }

    getBoolean(offset) {
        return this.getBits(offset, 1, false) !== 0;
    }
    getInt8(offset) {
        return this.getBits(offset, 8, true);
    }
    getUint8(offset) {
        return this.getBits(offset, 8, false);
    }
    getInt16(offset) {
        return this.getBits(offset, 16, true);
    }
    getUint16(offset) {
        return this.getBits(offset, 16, false);
    }
    getInt32(offset) {
        return this.getBits(offset, 32, true);
    }
    getUint32(offset) {
        return this.getBits(offset, 32, false);
    }
    getFloat32(offset) {
        BitView._scratch.setUint32(0, this.getUint32(offset));
        return BitView._scratch.getFloat32(0);
    }
    getFloat64(offset) {
        BitView._scratch.setUint32(0, this.getUint32(offset));
        BitView._scratch.setUint32(4, this.getUint32(offset + 32));
        return BitView._scratch.getFloat64(0);
    }

    setBoolean(offset, value) {
        this.setBits(offset, value ? 1 : 0, 1);
    }
    setInt8(offset, value) {
        this.setBits(offset, value, 8);
    }
    setUint8(offset, value) {
        this.setBits(offset, value, 8);
    }
    setInt16(offset, value) {
        this.setBits(offset, value, 16);
    }
    setUint16(offset, value) {
        this.setBits(offset, value, 16);
    }
    setInt32(offset, value) {
        this.setBits(offset, value, 32);
    }
    setUint32(offset, value) {
        this.setBits(offset, value, 32);
    }
    setFloat32(offset, value) {
        BitView._scratch.setFloat32(0, value);
        this.setBits(offset, BitView._scratch.getUint32(0), 32);
    }
    setFloat64(offset, value) {
        BitView._scratch.setFloat64(0, value);
        this.setBits(offset, BitView._scratch.getUint32(0), 32);
        this.setBits(offset + 32, BitView._scratch.getUint32(4), 32);
    }
}

BitView._scratch = new DataView(new ArrayBuffer(8));

function readStringInternal(stream, bytes, utf8) {
    if (bytes === 0) return "";
    let i = 0;
    const chars = [];
    let append = true;
    const fixedLength = !!bytes;
    if (!bytes) {
        bytes = Math.floor((stream.length - stream.index) / 8);
    }
    while (i < bytes) {
        const c = stream.readUint8();
        if (c === 0x00) {
            append = false;
            if (!fixedLength) break;
        }
        if (append) chars.push(c);
        i++;
    }
    if (utf8) {
        return utf8Decoder.decode(new Uint8Array(chars));
    }
    return String.fromCharCode.apply(null, chars);
}

export class BitStream {
    constructor(source, byteOffset, byteLength) {
        if (source instanceof BitView) {
            this._view = source;
        } else {
            this._view = new BitView(source, byteOffset, byteLength);
        }
        this._index = 0;
        this._startIndex = 0;
        this._length = this._view.byteLength * 8;
    }

    get index() {
        return this._index - this._startIndex;
    }
    set index(val) {
        this._index = val + this._startIndex;
    }

    get length() {
        return this._length - this._startIndex;
    }
    set length(val) {
        this._length = val + this._startIndex;
    }

    get bitsLeft() {
        return this._length - this._index;
    }

    get byteIndex() {
        return Math.ceil(this._index / 8);
    }
    set byteIndex(val) {
        this._index = val * 8;
    }

    get buffer() {
        return this._view.buffer;
    }
    get view() {
        return this._view;
    }

    readBits(bits, signed) {
        const val = this._view.getBits(this._index, bits, signed);
        this._index += bits;
        return val;
    }

    writeBits(value, bits) {
        this._view.setBits(this._index, value, bits);
        this._index += bits;
    }

    readBoolean() {
        if (this._index + 1 > this._length) throw new Error("Trying to read past the end of the stream");
        const v = this._view.getBoolean(this._index);
        this._index += 1;
        return v;
    }
    readInt8() {
        if (this._index + 8 > this._length) throw new Error("Trying to read past the end of the stream");
        const v = this._view.getInt8(this._index);
        this._index += 8;
        return v;
    }
    readUint8() {
        if (this._index + 8 > this._length) throw new Error("Trying to read past the end of the stream");
        const v = this._view.getUint8(this._index);
        this._index += 8;
        return v;
    }
    readInt16() {
        if (this._index + 16 > this._length) throw new Error("Trying to read past the end of the stream");
        const v = this._view.getInt16(this._index);
        this._index += 16;
        return v;
    }
    readUint16() {
        if (this._index + 16 > this._length) throw new Error("Trying to read past the end of the stream");
        const v = this._view.getUint16(this._index);
        this._index += 16;
        return v;
    }
    readInt32() {
        if (this._index + 32 > this._length) throw new Error("Trying to read past the end of the stream");
        const v = this._view.getInt32(this._index);
        this._index += 32;
        return v;
    }
    readUint32() {
        if (this._index + 32 > this._length) throw new Error("Trying to read past the end of the stream");
        const v = this._view.getUint32(this._index);
        this._index += 32;
        return v;
    }
    readFloat32() {
        if (this._index + 32 > this._length) throw new Error("Trying to read past the end of the stream");
        const v = this._view.getFloat32(this._index);
        this._index += 32;
        return v;
    }
    readFloat64() {
        if (this._index + 64 > this._length) throw new Error("Trying to read past the end of the stream");
        const v = this._view.getFloat64(this._index);
        this._index += 64;
        return v;
    }

    writeBoolean(v) {
        this._view.setBoolean(this._index, v);
        this._index += 1;
    }
    writeInt8(v) {
        this._view.setInt8(this._index, v);
        this._index += 8;
    }
    writeUint8(v) {
        this._view.setUint8(this._index, v);
        this._index += 8;
    }
    writeInt16(v) {
        this._view.setInt16(this._index, v);
        this._index += 16;
    }
    writeUint16(v) {
        this._view.setUint16(this._index, v);
        this._index += 16;
    }
    writeInt32(v) {
        this._view.setInt32(this._index, v);
        this._index += 32;
    }
    writeUint32(v) {
        this._view.setUint32(this._index, v);
        this._index += 32;
    }
    writeFloat32(v) {
        this._view.setFloat32(this._index, v);
        this._index += 32;
    }
    writeFloat64(v) {
        this._view.setFloat64(this._index, v);
        this._index += 64;
    }

    readASCIIString(bytes) {
        return readStringInternal(this, bytes, false);
    }
    readUTF8String(bytes) {
        return readStringInternal(this, bytes, true);
    }
    writeASCIIString(str, bytes) {
        const length = bytes || str.length + 1;
        for (let i = 0; i < length; i++) {
            this.writeUint8(i < str.length ? str.charCodeAt(i) : 0x00);
        }
    }
    writeUTF8String(str, bytes) {
        const byteArray = utf8Encoder.encode(str);
        const length = bytes || byteArray.length + 1;
        for (let i = 0; i < length; i++) {
            this.writeUint8(i < byteArray.length ? byteArray[i] : 0x00);
        }
    }

    writeString(str, len) {
        this.writeASCIIString(str, len);
    }
    readString(len) {
        return this.readASCIIString(len);
    }

    writeFloat(f, minVal, maxVal, bits) {
        assert(bits > 0 && bits < 31);
        const range = (1 << bits) - 1;
        const x = math.clamp(f, minVal, maxVal);
        const t = (x - minVal) / (maxVal - minVal);
        const v = t * range + 0.5;
        this.writeBits(v, bits);
    }

    readFloat(minVal, maxVal, bits) {
        assert(bits > 0 && bits < 31);
        const range = (1 << bits) - 1;
        const x = this.readBits(bits);
        const t = x / range;
        return minVal + t * (maxVal - minVal);
    }

    writeVec(vec, minX, minY, maxX, maxY, bitCount) {
        this.writeFloat(vec.x, minX, maxX, bitCount);
        this.writeFloat(vec.y, minY, maxY, bitCount);
    }

    readVec(minX, minY, maxX, maxY, bitCount) {
        return {
            x: this.readFloat(minX, maxX, bitCount),
            y: this.readFloat(minY, maxY, bitCount),
        };
    }

    writeMapPos(vec, bitCount = 16) {
        this.writeVec(vec, 0, 0, Constants.MaxPosition, Constants.MaxPosition, bitCount);
    }

    readMapPos(bitCount = 16) {
        return this.readVec(0, 0, Constants.MaxPosition, Constants.MaxPosition, bitCount);
    }

    writeUnitVec(vec, bitCount) {
        this.writeVec(vec, -1.0001, -1.0001, 1.0001, 1.0001, bitCount);
    }

    readUnitVec(bitCount) {
        return this.readVec(-1.0001, -1.0001, 1.0001, 1.0001, bitCount);
    }

    writeVec32(vec) {
        this.writeFloat32(vec.x);
        this.writeFloat32(vec.y);
    }

    readVec32() {
        return {
            x: this.readFloat32(),
            y: this.readFloat32(),
        };
    }

    writeBytes(src, offset, length) {
        assert(this.index % 8 === 0);
        const data = new Uint8Array(src._view.view.buffer, src._view.view.byteOffset + offset, length);
        this._view.view.set(data, this.index / 8);
        this.index += length * 8;
    }

    writeAlignToNextByte() {
        const offset = 8 - (this.index % 8);
        if (offset < 8) this.writeBits(0, offset);
    }

    readAlignToNextByte() {
        const offset = 8 - (this.index % 8);
        if (offset < 8) this.readBits(offset);
    }

    writeGameType(type) {
        this.writeBits(gameTypeToId(type), 10);
    }

    readGameType() {
        return gameIdToType(this.readBits(10));
    }

    writeMapType(type) {
        this.writeBits(mapTypeToId(type), 12);
    }

    readMapType() {
        return mapIdToType(this.readBits(12));
    }

    writeArray(array, bits, writeFn) {
        assert(bits > 0 && bits < 31);
        let length = array.length;
        const maxSize = (1 << bits) - 1;
        if (length > maxSize) length = maxSize;
        this.writeBits(length, bits);
        for (let i = 0; i < length; i++) {
            writeFn(array[i], i);
        }
    }

    readArray(bits, readFn) {
        assert(bits > 0 && bits < 31);
        const length = this.readBits(bits);
        const array = new Array(length);
        for (let i = 0; i < length; i++) {
            array[i] = readFn(i);
        }
        return array;
    }

    writeCollider(col) {
        this.writeUint8(col.type);
        if (col.type === collider.Type.Circle) {
            this.writeMapPos(col.pos);
            this.writeFloat(col.rad, 0, Constants.MaxPosition, 16);
        } else {
            this.writeMapPos(col.min);
            this.writeMapPos(col.max);
        }
    }

    readCollider() {
        const type = this.readUint8();
        if (type === collider.Type.Circle) {
            return collider.createCircle(
                this.readMapPos(),
                this.readFloat(0, Constants.MaxPosition, 16),
            );
        }
        return collider.createAabb(this.readMapPos(), this.readMapPos());
    }
}

export class MsgStream {
    constructor(buf) {
        this.arrayBuf = normalizeToArrayBuffer(buf);
        this.stream = new BitStream(this.arrayBuf);
    }

    getBuffer() {
        return new Uint8Array(this.arrayBuf, 0, this.stream.byteIndex);
    }

    getStream() {
        return this.stream;
    }

    serializeMsg(type, msg) {
        assert(this.stream.index % 8 === 0);
        this.stream.writeUint8(type);
        msg.serialize(this.stream);
        this.stream.writeAlignToNextByte();
    }

    serializeMsgStream(type, stream) {
        assert(this.stream.index % 8 === 0 && stream.index % 8 === 0);
        this.stream.writeUint8(type);
        this.stream.writeBytes(stream, 0, stream.index / 8);
    }

    deserializeMsgType() {
        if (this.stream.length - this.stream.byteIndex * 8 >= 1) {
            return this.stream.readUint8();
        }
        return MsgType.None;
    }
}

export const ObjectSerializeFns = {
    [ObjectType.Player]: {
        serializedPartialSize: 6,
        serializedFullSize: 32,
        serializePart: (s, data) => {
            s.writeMapPos(data.pos);
            s.writeUnitVec(data.dir, 8);
        },
        serializeFull: (s, data) => {
            s.writeGameType(data.outfit);
            s.writeGameType(data.backpack);
            s.writeGameType(data.helmet);
            s.writeGameType(data.chest);
            s.writeGameType(data.activeWeapon);

            s.writeBits(data.layer, 2);
            s.writeBoolean(data.dead);
            s.writeBoolean(data.downed);

            s.writeBits(data.animType, BitSizes.Anim);
            s.writeBits(data.animSeq, 3);

            s.writeBits(data.actionType, BitSizes.Action);
            s.writeBits(data.actionSeq, 3);

            s.writeBoolean(data.wearingPan);
            s.writeBoolean(data.healEffect);
            s.writeBoolean(data.lastStandEffect);

            s.writeBoolean(data.frozen);
            if (data.frozen) {
                s.writeBits(data.frozenOri, 2);
                s.writeGameType(data.frozenType);
            }

            s.writeBoolean(data.hasteType !== GAME_CONFIG.HasteType.None);
            if (data.hasteType !== GAME_CONFIG.HasteType.None) {
                s.writeBits(data.hasteType, BitSizes.Haste);
                s.writeBits(data.hasteSeq, 3);
            }

            s.writeBoolean(data.actionItem !== "");
            if (data.actionItem !== "") {
                s.writeGameType(data.actionItem);
            }

            const hasScale = data.scale !== 1;
            s.writeBoolean(hasScale);
            if (hasScale) {
                s.writeFloat(data.scale, Constants.PlayerMinScale, Constants.PlayerMaxScale, 8);
            }

            const hasRole = data.role !== "";
            s.writeBoolean(hasRole);
            if (hasRole) {
                s.writeGameType(data.role);
            }

            const perks = data.perks || [];
            const hasPerks = perks.length > 0;
            s.writeBoolean(hasPerks);
            if (hasPerks) {
                s.writeArray(perks, BitSizes.Perks, (perk) => {
                    s.writeGameType(perk.type);
                    s.writeBoolean(perk.droppable);
                });
            }
        },
        deserializePart: (s, data) => {
            data.pos = s.readMapPos();
            data.dir = s.readUnitVec(8);
        },
        deserializeFull: (s, data) => {
            data.outfit = s.readGameType();
            data.backpack = s.readGameType();
            data.helmet = s.readGameType();
            data.chest = s.readGameType();
            data.activeWeapon = s.readGameType();

            data.layer = s.readBits(2);
            data.dead = s.readBoolean();
            data.downed = s.readBoolean();

            data.animType = s.readBits(BitSizes.Anim);
            data.animSeq = s.readBits(3);

            data.actionType = s.readBits(BitSizes.Action);
            data.actionSeq = s.readBits(3);

            data.wearingPan = s.readBoolean();
            data.healEffect = s.readBoolean();
            data.lastStandEffect = s.readBoolean();

            data.frozen = s.readBoolean();
            data.frozenOri = 0;
            data.frozenType = "";
            if (data.frozen) {
                data.frozenOri = s.readBits(2);
                data.frozenType = s.readGameType();
            }

            data.hasteType = GAME_CONFIG.HasteType.None;
            data.hasteSeq = -1;
            const hasHaste = s.readBoolean();
            if (hasHaste) {
                data.hasteType = s.readBits(BitSizes.Haste);
                data.hasteSeq = s.readBits(3);
            }

            const hasActionItem = s.readBoolean();
            data.actionItem = hasActionItem ? s.readGameType() : "";

            const hasScale = s.readBoolean();
            data.scale = hasScale
                ? s.readFloat(Constants.PlayerMinScale, Constants.PlayerMaxScale, 8)
                : 1;

            const hasRole = s.readBoolean();
            data.role = hasRole ? s.readGameType() : "";

            data.perks = [];
            const hasPerks = s.readBoolean();
            if (hasPerks) {
                data.perks = s.readArray(BitSizes.Perks, () => ({
                    type: s.readGameType(),
                    droppable: s.readBoolean(),
                }));
            }
        },
    },
    [ObjectType.Obstacle]: {
        serializedPartialSize: 6,
        serializedFullSize: 16,
        serializePart: (s, data) => {
            s.writeMapPos(data.pos);
            s.writeBits(data.ori, 2);
            s.writeFloat(data.scale, Constants.MapObjectMinScale, Constants.MapObjectMaxScale, 8);
        },
        serializeFull: (s, data) => {
            s.writeFloat(data.healthT, 0, 1, 8);
            s.writeMapType(data.type);
            s.writeBits(data.layer, 2);
            s.writeBoolean(data.dead);
            s.writeBoolean(data.isDoor);
            if (data.isDoor) {
                s.writeBoolean(data.door.open);
                s.writeBoolean(data.door.canUse);
                s.writeBoolean(data.door.locked);
                s.writeBits(data.door.seq, 5);
            }
            s.writeBoolean(data.isButton);
            if (data.isButton) {
                s.writeBoolean(data.button.onOff);
                s.writeBoolean(data.button.canUse);
                s.writeBits(data.button.seq, 6);
            }
            s.writeBoolean(data.isPuzzlePiece);
            if (data.isPuzzlePiece) s.writeUint16(data.parentBuildingId);
            s.writeBoolean(data.isSkin);
            if (data.isSkin) s.writeUint16(data.skinPlayerId);
        },
        deserializePart: (s, data) => {
            data.pos = s.readMapPos();
            data.ori = s.readBits(2);
            data.scale = s.readFloat(Constants.MapObjectMinScale, Constants.MapObjectMaxScale, 8);
        },
        deserializeFull: (s, data) => {
            data.healthT = s.readFloat(0, 1, 8);
            data.type = s.readMapType();
            data.layer = s.readBits(2);
            data.dead = s.readBoolean();
            data.isDoor = s.readBoolean();
            if (data.isDoor) {
                data.door = {
                    open: s.readBoolean(),
                    canUse: s.readBoolean(),
                    locked: s.readBoolean(),
                    seq: s.readBits(5),
                };
            }
            data.isButton = s.readBoolean();
            if (data.isButton) {
                data.button = {
                    onOff: s.readBoolean(),
                    canUse: s.readBoolean(),
                    seq: s.readBits(6),
                };
            }
            data.isPuzzlePiece = s.readBoolean();
            if (data.isPuzzlePiece) {
                data.parentBuildingId = s.readUint16();
            }
            data.isSkin = s.readBoolean();
            if (data.isSkin) {
                data.skinPlayerId = s.readUint16();
            }
        },
    },
    [ObjectType.Building]: {
        serializedPartialSize: 2,
        serializedFullSize: 9,
        serializePart: (s, data) => {
            s.writeBoolean(data.ceilingDead);
            s.writeBoolean(data.occupied);
            s.writeBoolean(data.ceilingDamaged);
            s.writeBoolean(data.hasPuzzle);
            if (data.hasPuzzle) {
                s.writeBoolean(data.puzzle.solved);
                s.writeBits(data.puzzle.errSeq, 7);
            }
        },
        serializeFull: (s, data) => {
            s.writeMapPos(data.pos);
            s.writeMapType(data.type);
            s.writeBits(data.ori, 2);
            s.writeBits(data.layer, 2);
        },
        deserializePart: (s, data) => {
            data.ceilingDead = s.readBoolean();
            data.occupied = s.readBoolean();
            data.ceilingDamaged = s.readBoolean();
            data.hasPuzzle = s.readBoolean();
            if (data.hasPuzzle) {
                data.puzzle = {
                    solved: s.readBoolean(),
                    errSeq: s.readBits(7),
                };
            }
        },
        deserializeFull: (s, data) => {
            data.pos = s.readMapPos();
            data.type = s.readMapType();
            data.ori = s.readBits(2);
            data.layer = s.readBits(2);
        },
    },
    [ObjectType.Structure]: {
        serializedPartialSize: 0,
        serializedFullSize: 10,
        serializePart: () => {},
        serializeFull: (s, data) => {
            s.writeMapPos(data.pos);
            s.writeMapType(data.type);
            s.writeBits(data.ori, 2);
            s.writeBoolean(data.interiorSoundEnabled);
            s.writeBoolean(data.interiorSoundAlt);
            for (let r = 0; r < GAME_CONFIG.structureLayerCount; r++) {
                s.writeUint16(data.layerObjIds[r]);
            }
        },
        deserializePart: () => {},
        deserializeFull: (s, data) => {
            data.pos = s.readMapPos();
            data.type = s.readMapType();
            data.ori = s.readBits(2);
            data.interiorSoundEnabled = s.readBoolean();
            data.interiorSoundAlt = s.readBoolean();
            data.layerObjIds = [];
            for (let r = 0; r < GAME_CONFIG.structureLayerCount; r++) {
                data.layerObjIds.push(s.readUint16());
            }
        },
    },
    [ObjectType.LootSpawner]: {
        serializedPartialSize: 8,
        serializedFullSize: 0,
        serializePart: (s, data) => {
            s.writeMapPos(data.pos);
            s.writeMapType(data.type);
            s.writeBits(data.layer, 2);
        },
        serializeFull: () => {},
        deserializePart: (s, data) => {
            data.pos = s.readMapPos();
            data.type = s.readMapType();
            data.layer = s.readBits(2);
        },
        deserializeFull: () => {},
    },
    [ObjectType.Loot]: {
        serializedPartialSize: 4,
        serializedFullSize: 5,
        serializePart: (s, data) => {
            s.writeMapPos(data.pos);
        },
        serializeFull: (s, data) => {
            s.writeGameType(data.type);
            s.writeUint8(data.count);
            s.writeBits(data.layer, 2);
            s.writeBoolean(data.isOld);
            s.writeBoolean(data.isPreloadedGun);
            s.writeBoolean(data.ownerId !== 0);
            if (data.ownerId !== 0) {
                s.writeUint16(data.ownerId);
            }
        },
        deserializePart: (s, data) => {
            data.pos = s.readMapPos();
        },
        deserializeFull: (s, data) => {
            data.type = s.readGameType();
            data.count = s.readUint8();
            data.layer = s.readBits(2);
            data.isOld = s.readBoolean();
            data.isPreloadedGun = s.readBoolean();
            data.hasOwner = s.readBoolean();
            if (data.hasOwner) {
                data.ownerId = s.readUint16();
            } else {
                data.ownerId = 0;
            }
        },
    },
    [ObjectType.DeadBody]: {
        serializedPartialSize: 4,
        serializedFullSize: 3,
        serializePart: (s, data) => {
            s.writeMapPos(data.pos);
        },
        serializeFull: (s, data) => {
            s.writeUint8(data.layer);
            s.writeUint16(data.playerId);
        },
        deserializePart: (s, data) => {
            data.pos = s.readMapPos();
        },
        deserializeFull: (s, data) => {
            data.layer = s.readUint8();
            data.playerId = s.readUint16();
        },
    },
    [ObjectType.Decal]: {
        serializedPartialSize: 0,
        serializedFullSize: 8,
        serializePart: () => {},
        serializeFull: (s, data) => {
            s.writeMapPos(data.pos);
            s.writeFloat(data.scale, Constants.MapObjectMinScale, Constants.MapObjectMaxScale, 8);
            s.writeMapType(data.type);
            s.writeBits(data.ori, 2);
            s.writeBits(data.layer, 2);
            s.writeUint8(data.goreKills);
        },
        deserializePart: () => {},
        deserializeFull: (s, data) => {
            data.pos = s.readMapPos();
            data.scale = s.readFloat(Constants.MapObjectMinScale, Constants.MapObjectMaxScale, 8);
            data.type = s.readMapType();
            data.ori = s.readBits(2);
            data.layer = s.readBits(2);
            data.goreKills = s.readUint8();
        },
    },
    [ObjectType.Projectile]: {
        serializedPartialSize: 8,
        serializedFullSize: 2,
        serializePart: (s, data) => {
            s.writeMapPos(data.pos);
            s.writeFloat(data.posZ, 0, GAME_CONFIG.projectileMaxHeight, 10);
            s.writeUnitVec(data.dir, 7);
        },
        serializeFull: (s, data) => {
            s.writeGameType(data.type);
            s.writeBits(data.layer, 2);
        },
        deserializePart: (s, data) => {
            data.pos = s.readMapPos();
            data.posZ = s.readFloat(0, GAME_CONFIG.projectileMaxHeight, 10);
            data.dir = s.readUnitVec(7);
        },
        deserializeFull: (s, data) => {
            data.type = s.readGameType();
            data.layer = s.readBits(2);
        },
    },
    [ObjectType.Smoke]: {
        serializedPartialSize: 5,
        serializedFullSize: 1,
        serializePart: (s, data) => {
            s.writeMapPos(data.pos);
            s.writeFloat(data.rad, 0, Constants.SmokeMaxRad, 8);
        },
        serializeFull: (s, data) => {
            s.writeBits(data.layer, 2);
            s.writeBits(data.interior, 6);
        },
        deserializePart: (s, data) => {
            data.pos = s.readMapPos();
            data.rad = s.readFloat(0, Constants.SmokeMaxRad, 8);
        },
        deserializeFull: (s, data) => {
            data.layer = s.readBits(2);
            data.interior = s.readBits(6);
        },
    },
    [ObjectType.Airdrop]: {
        serializedPartialSize: 1,
        serializedFullSize: 4,
        serializePart: (s, data) => {
            s.writeFloat(data.fallT, 0, 1, 7);
            s.writeBoolean(data.landed);
        },
        serializeFull: (s, data) => {
            s.writeMapPos(data.pos);
        },
        deserializePart: (s, data) => {
            data.fallT = s.readFloat(0, 1, 7);
            data.landed = s.readBoolean();
        },
        deserializeFull: (s, data) => {
            data.pos = s.readMapPos();
        },
    },
    [ObjectType.Invalid]: {
        serializedPartialSize: 0,
        serializedFullSize: 0,
        serializePart: () => {},
        serializeFull: () => {},
        deserializePart: () => {},
        deserializeFull: () => {},
    },
};

export class JoinMsg {
    constructor() {
        this.protocol = 0;
        this.joinToken = "";
        this.name = "";
        this.useTouch = false;
        this.isMobile = false;
        this.bot = false;
        this.loadout = {
            outfit: "",
            melee: "",
            heal: "",
            boost: "",
            emotes: [],
        };
    }

    serialize(s) {
        s.writeUint32(this.protocol);
        s.writeString(this.joinToken);
        s.writeString(this.name, Constants.PlayerNameMaxLen);
        s.writeBoolean(this.useTouch);
        s.writeBoolean(this.isMobile);
        s.writeBoolean(this.bot);
        s.writeGameType(this.loadout.outfit);
        s.writeGameType(this.loadout.melee);
        s.writeGameType(this.loadout.heal);
        s.writeGameType(this.loadout.boost);
        s.writeArray(this.loadout.emotes, 8, (emote) => {
            s.writeGameType(emote);
        });
    }

    deserialize(s) {
        this.protocol = s.readUint32();
        this.joinToken = s.readString();
        this.name = s.readString(Constants.PlayerNameMaxLen);
        this.useTouch = s.readBoolean();
        this.isMobile = s.readBoolean();
        this.bot = s.readBoolean();
        this.loadout.outfit = s.readGameType();
        this.loadout.melee = s.readGameType();
        this.loadout.heal = s.readGameType();
        this.loadout.boost = s.readGameType();
        this.loadout.emotes = s.readArray(8, () => s.readGameType());
    }
}

export class JoinedMsg {
    constructor() {
        this.teamMode = 1;
        this.playerId = 0;
        this.started = false;
        this.emotes = [];
    }

    serialize(s) {
        s.writeUint8(this.teamMode);
        s.writeUint16(this.playerId);
        s.writeBoolean(this.started);
        s.writeArray(this.emotes, 8, (emote) => {
            s.writeGameType(emote);
        });
    }

    deserialize(s) {
        this.teamMode = s.readUint8();
        this.playerId = s.readUint16();
        this.started = s.readBoolean();
        this.emotes = s.readArray(8, () => s.readGameType());
    }
}

export class InputMsg {
    constructor() {
        this.seq = 0;
        this.moveLeft = false;
        this.moveRight = false;
        this.moveUp = false;
        this.moveDown = false;
        this.shootStart = false;
        this.shootHold = false;
        this.portrait = false;
        this.touchMoveActive = false;
        this.touchMoveDir = v2.create(1, 0);
        this.touchMoveLen = 255;
        this.toMouseDir = v2.create(1, 0);
        this.toMouseLen = 0;
        this.inputs = [];
        this.useItem = "";
    }

    addInput(input) {
        if (this.inputs.length < 7 && !this.inputs.includes(input)) {
            this.inputs.push(input);
        }
    }

    serialize(s) {
        s.writeUint8(this.seq);
        s.writeBoolean(this.moveLeft);
        s.writeBoolean(this.moveRight);
        s.writeBoolean(this.moveUp);
        s.writeBoolean(this.moveDown);
        s.writeBoolean(this.shootStart);
        s.writeBoolean(this.shootHold);
        s.writeBoolean(this.portrait);
        s.writeBoolean(this.touchMoveActive);
        if (this.touchMoveActive) {
            s.writeUnitVec(this.touchMoveDir, 8);
            s.writeUint8(this.touchMoveLen);
        }
        s.writeUnitVec(this.toMouseDir, 10);
        s.writeFloat(this.toMouseLen, 0, Constants.MouseMaxDist, 8);
        s.writeArray(this.inputs, 4, (i) => {
            s.writeUint8(i);
        });
        s.writeGameType(this.useItem);
    }

    deserialize(s) {
        this.seq = s.readUint8();
        this.moveLeft = s.readBoolean();
        this.moveRight = s.readBoolean();
        this.moveUp = s.readBoolean();
        this.moveDown = s.readBoolean();
        this.shootStart = s.readBoolean();
        this.shootHold = s.readBoolean();
        this.portrait = s.readBoolean();
        this.touchMoveActive = s.readBoolean();
        if (this.touchMoveActive) {
            this.touchMoveDir = s.readUnitVec(8);
            this.touchMoveLen = s.readUint8();
        }
        this.toMouseDir = s.readUnitVec(10);
        this.toMouseLen = s.readFloat(0, Constants.MouseMaxDist, 8);
        this.inputs = s.readArray(4, () => s.readUint8());
        this.useItem = s.readGameType();
    }
}

export class EmoteMsg {
    constructor() {
        this.pos = v2.create(0, 0);
        this.type = "";
        this.isPing = false;
    }

    serialize(s) {
        s.writeVec(this.pos, 0, 0, 1024, 1024, 16);
        s.writeGameType(this.type);
        s.writeBoolean(this.isPing);
    }

    deserialize(s) {
        this.pos = s.readVec(0, 0, 1024, 1024, 16);
        this.type = s.readGameType();
        this.isPing = s.readBoolean();
    }
}

export class DropItemMsg {
    constructor() {
        this.item = "";
        this.weapIdx = 0;
    }

    serialize(s) {
        s.writeGameType(this.item);
        s.writeUint8(this.weapIdx);
    }

    deserialize(s) {
        this.item = s.readGameType();
        this.weapIdx = s.readUint8();
    }
}

export class SpectateMsg {
    constructor() {
        this.action = SpectateAction.None;
    }

    serialize(s) {
        s.writeUint8(this.action);
    }

    deserialize(s) {
        this.action = s.readUint8();
    }
}

export class PerkModeRoleSelectMsg {
    constructor() {
        this.role = "";
    }

    serialize(s) {
        s.writeGameType(this.role);
        s.writeBits(0, 6);
    }

    deserialize(s) {
        this.role = s.readGameType();
        s.readBits(6);
    }
}

export class EditMsg {
    constructor() {
        this.zoomEnabled = false;
        this.zoom = 1;
        this.speedEnabled = false;
        this.speed = 0;
        this.gameSpeedEnabled = false;
        this.gameSpeed = 1;
        this.loadNewMap = false;
        this.newMapSeed = 0;
        this.spawnLootType = "";
        this.promoteToRole = false;
        this.promoteToRoleType = "";
        this.toggleLayer = false;
        this.noClip = false;
        this.teleportToPings = false;
        this.godMode = false;
        this.moveObjs = false;
        this.preventGameStart = false;
    }

    serialize(s) {
        s.writeBoolean(this.zoomEnabled);
        if (this.zoomEnabled) s.writeUint8(this.zoom);
        s.writeBoolean(this.speedEnabled);
        if (this.speedEnabled) s.writeFloat32(this.speed);
        s.writeBoolean(this.gameSpeedEnabled);
        if (this.gameSpeedEnabled) s.writeFloat32(this.gameSpeed);
        s.writeBoolean(this.loadNewMap);
        if (this.loadNewMap) s.writeUint32(this.newMapSeed);
        s.writeGameType(this.spawnLootType);
        s.writeBoolean(this.promoteToRole);
        if (this.promoteToRole) s.writeGameType(this.promoteToRoleType);
        s.writeBoolean(this.toggleLayer);
        s.writeBoolean(this.noClip);
        s.writeBoolean(this.teleportToPings);
        s.writeBoolean(this.godMode);
        s.writeBoolean(this.moveObjs);
        s.writeBoolean(this.preventGameStart);
    }

    deserialize(s) {
        this.zoomEnabled = s.readBoolean();
        if (this.zoomEnabled) this.zoom = s.readUint8();
        this.speedEnabled = s.readBoolean();
        if (this.speedEnabled) this.speed = s.readFloat32();
        this.gameSpeedEnabled = s.readBoolean();
        if (this.gameSpeedEnabled) this.gameSpeed = s.readFloat32();
        this.loadNewMap = s.readBoolean();
        if (this.loadNewMap) this.newMapSeed = s.readUint32();
        this.spawnLootType = s.readGameType();
        this.promoteToRole = s.readBoolean();
        if (this.promoteToRole) this.promoteToRoleType = s.readGameType();
        this.toggleLayer = s.readBoolean();
        this.noClip = s.readBoolean();
        this.teleportToPings = s.readBoolean();
        this.godMode = s.readBoolean();
        this.moveObjs = s.readBoolean();
        this.preventGameStart = s.readBoolean();
    }
}

export class MapMsg {
    constructor() {
        this.mapName = "";
        this.seed = 0;
        this.width = 0;
        this.height = 0;
        this.shoreInset = 0;
        this.grassInset = 0;
        this.rivers = [];
        this.places = [];
        this.objects = [];
        this.groundPatches = [];
    }

    serialize(s) {
        s.writeString(this.mapName, Constants.MapNameMaxLen);
        s.writeUint32(this.seed);
        s.writeUint16(this.width);
        s.writeUint16(this.height);
        s.writeUint16(this.shoreInset);
        s.writeUint16(this.grassInset);

        s.writeArray(this.rivers, 8, (river) => {
            s.writeUint8(river.width);
            s.writeUint8(river.looped ? 1 : 0);
            s.writeArray(river.points, 8, (pos) => s.writeMapPos(pos));
        });

        s.writeArray(this.places, 8, (place) => {
            s.writeString(place.name);
            s.writeVec(place.pos, 0, 0, 1, 1, 16);
        });

        s.writeArray(this.objects, 16, (obj) => {
            s.writeMapPos(obj.pos);
            s.writeFloat(obj.scale, Constants.MapObjectMinScale, Constants.MapObjectMaxScale, 8);
            s.writeMapType(obj.type);
            s.writeBits(obj.ori, 2);
            s.writeAlignToNextByte();
        });

        s.writeArray(this.groundPatches, 8, (patch) => {
            s.writeCollider(patch.bound);
            s.writeUint32(patch.color);
            s.writeFloat32(patch.roughness);
            s.writeFloat32(patch.offsetDist);
            s.writeBits(patch.order || 0, 7);
            s.writeBoolean(!!patch.useAsMapShape);
        });
    }

    deserialize(s) {
        this.mapName = s.readString(Constants.MapNameMaxLen);
        this.seed = s.readUint32();
        this.width = s.readUint16();
        this.height = s.readUint16();
        this.shoreInset = s.readUint16();
        this.grassInset = s.readUint16();

        this.rivers = s.readArray(8, () => ({
            width: s.readUint8(),
            looped: !!s.readUint8(),
            points: s.readArray(8, () => s.readMapPos()),
        }));

        this.places = s.readArray(8, () => ({
            name: s.readString(),
            pos: s.readVec(0, 0, 1, 1, 16),
        }));

        this.objects = s.readArray(16, () => {
            const obj = {
                pos: s.readMapPos(),
                scale: s.readFloat(Constants.MapObjectMinScale, Constants.MapObjectMaxScale, 8),
                type: s.readMapType(),
                ori: s.readBits(2),
            };
            s.readAlignToNextByte();
            return obj;
        });

        this.groundPatches = s.readArray(8, () => ({
            bound: s.readCollider(),
            color: s.readUint32(),
            roughness: s.readFloat32(),
            offsetDist: s.readFloat32(),
            order: s.readBits(7),
            useAsMapShape: s.readBoolean(),
        }));
    }
}

export class KillMsg {
    constructor() {
        this.itemSourceType = "";
        this.mapSourceType = "";
        this.damageType = GAME_CONFIG.DamageType.Player;
        this.targetId = 0;
        this.killerId = 0;
        this.killCreditId = 0;
        this.killerKills = 0;
        this.downed = false;
        this.killed = false;
    }

    serialize(s) {
        s.writeUint8(this.damageType);
        s.writeGameType(this.itemSourceType);
        s.writeMapType(this.mapSourceType);
        s.writeUint16(this.targetId);
        s.writeUint16(this.killerId);
        s.writeUint16(this.killCreditId);
        s.writeUint8(this.killerKills);
        s.writeBoolean(this.downed);
        s.writeBoolean(this.killed);
    }

    deserialize(s) {
        this.damageType = s.readUint8();
        this.itemSourceType = s.readGameType();
        this.mapSourceType = s.readMapType();
        this.targetId = s.readUint16();
        this.killerId = s.readUint16();
        this.killCreditId = s.readUint16();
        this.killerKills = s.readUint8();
        this.downed = s.readBoolean();
        this.killed = s.readBoolean();
    }
}

export class PlayerStatsMsg {
    constructor() {
        this.playerStats = {
            playerId: 0,
            timeAlive: 0,
            kills: 0,
            dead: false,
            damageDealt: 0,
            damageTaken: 0,
        };
    }

    serialize(s) {
        s.writeUint16(this.playerStats.playerId);
        s.writeUint16(this.playerStats.timeAlive);
        s.writeUint8(this.playerStats.kills);
        s.writeUint8(this.playerStats.dead ? 1 : 0);
        s.writeUint16(Math.round(this.playerStats.damageDealt));
        s.writeUint16(Math.round(this.playerStats.damageTaken));
    }

    deserialize(s) {
        this.playerStats = {
            playerId: s.readUint16(),
            timeAlive: s.readUint16(),
            kills: s.readUint8(),
            dead: !!s.readUint8(),
            damageDealt: s.readUint16(),
            damageTaken: s.readUint16(),
        };
    }
}

export class GameOverMsg {
    constructor() {
        this.teamId = 0;
        this.teamRank = 0;
        this.gameOver = false;
        this.winningTeamId = 0;
        this.playerStats = [];
    }

    serialize(s) {
        s.writeUint8(this.teamId);
        s.writeUint8(this.teamRank);
        s.writeUint8(this.gameOver ? 1 : 0);
        s.writeUint8(this.winningTeamId);
        s.writeArray(this.playerStats, 8, (stats) => {
            const statsMsg = new PlayerStatsMsg();
            statsMsg.playerStats = stats;
            statsMsg.serialize(s);
        });
    }

    deserialize(s) {
        this.teamId = s.readUint8();
        this.teamRank = s.readUint8();
        this.gameOver = !!s.readUint8();
        this.winningTeamId = s.readUint8();
        this.playerStats = s.readArray(8, () => {
            const statsMsg = new PlayerStatsMsg();
            statsMsg.deserialize(s);
            return statsMsg.playerStats;
        });
    }
}

export class PickupMsg {
    constructor() {
        this.type = 0;
        this.item = "";
        this.count = 0;
    }

    serialize(s) {
        s.writeUint8(this.type);
        s.writeGameType(this.item);
        s.writeUint8(this.count);
    }

    deserialize(s) {
        this.type = s.readUint8();
        this.item = s.readGameType();
        this.count = s.readUint8();
    }
}

export class RoleAnnouncementMsg {
    constructor() {
        this.playerId = 0;
        this.killerId = 0;
        this.role = "";
        this.assigned = false;
        this.killed = false;
    }

    serialize(s) {
        s.writeUint16(this.playerId);
        s.writeUint16(this.killerId);
        s.writeGameType(this.role);
        s.writeBoolean(this.assigned);
        s.writeBoolean(this.killed);
    }

    deserialize(s) {
        this.playerId = s.readUint16();
        this.killerId = s.readUint16();
        this.role = s.readGameType();
        this.assigned = s.readBoolean();
        this.killed = s.readBoolean();
    }
}

export class UpdatePassMsg {
    serialize() {}
    deserialize() {}
}

export class AliveCountsMsg {
    constructor() {
        this.teamAliveCounts = [];
    }

    serialize(s) {
        s.writeArray(this.teamAliveCounts, 8, (count) => {
            s.writeUint8(count);
        });
    }

    deserialize(s) {
        this.teamAliveCounts = s.readArray(8, () => s.readUint8());
    }
}

function serializeActivePlayer(s, data) {
    s.writeBoolean(!!data.healthDirty);
    if (data.healthDirty) s.writeFloat(data.health, 0, 100, 8);

    s.writeBoolean(!!data.boostDirty);
    if (data.boostDirty) s.writeFloat(data.boost, 0, 100, 8);

    s.writeBoolean(!!data.zoomDirty);
    if (data.zoomDirty) s.writeUint8(data.zoom);

    s.writeBoolean(!!data.actionDirty);
    if (data.actionDirty) {
        s.writeFloat(data.action.time, 0, Constants.ActionMaxDuration, 8);
        s.writeFloat(data.action.duration, 0, Constants.ActionMaxDuration, 8);
        s.writeUint16(data.action.targetId);
    }

    s.writeBoolean(!!data.inventoryDirty);
    if (data.inventoryDirty) {
        s.writeGameType(data.scope);
        for (let i = 0; i < GAME_CONFIG.bagSizeKeys.length; i++) {
            const key = GAME_CONFIG.bagSizeKeys[i];
            const count = data.inventory[key] || 0;
            const hasItem = count > 0;
            s.writeBoolean(hasItem);
            if (hasItem) s.writeBits(count, 9);
        }
    }

    s.writeBoolean(!!data.weapsDirty);
    if (data.weapsDirty) {
        s.writeBits(data.curWeapIdx, 2);
        for (let i = 0; i < GAME_CONFIG.WeaponSlot.Count; i++) {
            s.writeGameType(data.weapons[i].type);
            s.writeUint8(data.weapons[i].ammo);
        }
    }

    s.writeBoolean(!!data.spectatorCountDirty);
    if (data.spectatorCountDirty) {
        s.writeUint8(data.spectatorCount);
    }

    s.writeAlignToNextByte();
}

function deserializeActivePlayer(s, data) {
    data.healthDirty = s.readBoolean();
    if (data.healthDirty) data.health = s.readFloat(0, 100, 8);

    data.boostDirty = s.readBoolean();
    if (data.boostDirty) data.boost = s.readFloat(0, 100, 8);

    data.zoomDirty = s.readBoolean();
    if (data.zoomDirty) data.zoom = s.readUint8();

    data.actionDirty = s.readBoolean();
    if (data.actionDirty) {
        data.action = {
            time: s.readFloat(0, Constants.ActionMaxDuration, 8),
            duration: s.readFloat(0, Constants.ActionMaxDuration, 8),
            targetId: s.readUint16(),
        };
    }

    data.inventoryDirty = s.readBoolean();
    if (data.inventoryDirty) {
        data.scope = s.readGameType();
        data.inventory = {};
        for (let i = 0; i < GAME_CONFIG.bagSizeKeys.length; i++) {
            const item = GAME_CONFIG.bagSizeKeys[i];
            let count = 0;
            if (s.readBoolean()) {
                count = s.readBits(9);
            }
            data.inventory[item] = count;
        }
    }

    data.weapsDirty = s.readBoolean();
    if (data.weapsDirty) {
        data.curWeapIdx = s.readBits(2);
        data.weapons = [];
        for (let i = 0; i < GAME_CONFIG.WeaponSlot.Count; i++) {
            data.weapons.push({
                type: s.readGameType(),
                ammo: s.readUint8(),
            });
        }
    }

    data.spectatorCountDirty = s.readBoolean();
    if (data.spectatorCountDirty) {
        data.spectatorCount = s.readUint8();
    }

    s.readAlignToNextByte();
}

function serializePlayerStatus(s, players) {
    s.writeArray(players, 8, (info) => {
        s.writeBoolean(!!info.hasData);
        if (info.hasData) {
            s.writeMapPos(info.pos, 11);
            s.writeBoolean(!!info.visible);
            s.writeBoolean(!!info.dead);
            s.writeBoolean(!!info.downed);
            s.writeBoolean(info.role !== "");
            if (info.role !== "") {
                s.writeGameType(info.role);
            }
        }
    });
    s.writeAlignToNextByte();
}

function deserializePlayerStatus(s) {
    const players = s.readArray(8, () => {
        const p = { hasData: s.readBoolean() };
        if (p.hasData) {
            p.pos = s.readMapPos(11);
            p.visible = s.readBoolean();
            p.dead = s.readBoolean();
            p.downed = s.readBoolean();
            p.role = "";
            if (s.readBoolean()) {
                p.role = s.readGameType();
            }
        }
        return p;
    });
    s.readAlignToNextByte();
    return players;
}

function serializeGroupStatus(s, players) {
    s.writeArray(players, 8, (status) => {
        s.writeFloat(status.health, 0, 100, 7);
        s.writeBoolean(!!status.disconnected);
    });
}

function deserializeGroupStatus(s) {
    return s.readArray(8, () => ({
        health: s.readFloat(0, 100, 7),
        disconnected: s.readBoolean(),
    }));
}

function serializePlayerInfo(s, data) {
    s.writeUint16(data.playerId);
    s.writeUint8(data.teamId);
    s.writeUint8(data.groupId);
    s.writeString(data.name);
    s.writeGameType(data.loadout.heal);
    s.writeGameType(data.loadout.boost);
    s.writeAlignToNextByte();
}

function deserializePlayerInfo(s, data) {
    data.playerId = s.readUint16();
    data.teamId = s.readUint8();
    data.groupId = s.readUint8();
    data.name = s.readString();
    data.loadout = {
        heal: s.readGameType(),
        boost: s.readGameType(),
    };
    s.readAlignToNextByte();
}

function serializeGasData(s, data) {
    s.writeUint8(data.mode);
    s.writeFloat32(data.duration);
    s.writeMapPos(data.posOld);
    s.writeMapPos(data.posNew);
    s.writeFloat(data.radOld, 0, 2048, 16);
    s.writeFloat(data.radNew, 0, 2048, 16);
}

function deserializeGasData(s, data) {
    data.mode = s.readUint8();
    data.duration = s.readFloat32();
    data.posOld = s.readMapPos();
    data.posNew = s.readMapPos();
    data.radOld = s.readFloat(0, 2048, 16);
    data.radNew = s.readFloat(0, 2048, 16);
}

/**
 * Helper to encode a full or partial object's serialized BitStreams
 * (used by mockServer.mjs and protocol tests).
 */
export function encodeObjectStreams(obj) {
    const fns = ObjectSerializeFns[obj.__type];
    const partBuf = new ArrayBuffer(256);
    const partStream = new BitStream(partBuf);
    partStream.writeUint8(obj.__type);
    partStream.writeUint16(obj.__id);
    fns.serializePart(partStream, obj);
    partStream.writeAlignToNextByte();

    const fullBuf = new ArrayBuffer(512);
    const fullStream = new BitStream(fullBuf);
    fns.serializeFull(fullStream, obj);
    fullStream.writeAlignToNextByte();

    return {
        partialStream: partStream,
        fullStream,
    };
}

export class UpdateMsg {
    constructor() {
        this.delObjIds = [];
        this.fullObjects = [];
        this.partObjects = [];
        this.activePlayerId = 0;
        this.activePlayerIdDirty = false;
        this.activePlayerData = {};
        this.gasData = null;
        this.gasDirty = false;
        this.gasT = 0;
        this.gasTDirty = false;
        this.playerInfos = [];
        this.deletedPlayerIds = [];
        this.playerStatus = [];
        this.playerStatusDirty = false;
        this.groupStatus = [];
        this.groupStatusDirty = false;
        this.bullets = [];
        this.explosions = [];
        this.emotes = [];
        this.planes = [];
        this.airstrikeZones = [];
        this.mapIndicators = [];
        this.killLeaderId = 0;
        this.killLeaderKills = 0;
        this.killLeaderDirty = false;
        this.ack = 0;
    }

    serialize(s) {
        let flags = 0;
        const flagsIdx = s.byteIndex;
        s.writeUint16(flags);

        if (this.delObjIds.length) {
            s.writeArray(this.delObjIds, 16, (id) => s.writeUint16(id));
            flags |= UpdateExtFlags.DeletedObjects;
        }

        if (this.fullObjects.length) {
            s.writeArray(this.fullObjects, 16, (obj) => {
                let ps = obj.partialStream;
                let fs = obj.fullStream;
                if (!ps || !fs) {
                    const encoded = encodeObjectStreams(obj);
                    ps = encoded.partialStream;
                    fs = encoded.fullStream;
                }
                s.writeBytes(ps, 0, ps.byteIndex);
                s.writeBytes(fs, 0, fs.byteIndex);
            });
            flags |= UpdateExtFlags.FullObjects;
        }

        s.writeArray(this.partObjects, 16, (obj) => {
            let ps = obj.partialStream;
            if (!ps) {
                const fns = ObjectSerializeFns[obj.__type];
                ps = new BitStream(new ArrayBuffer(256));
                ps.writeUint8(obj.__type);
                ps.writeUint16(obj.__id);
                fns.serializePart(ps, obj);
                ps.writeAlignToNextByte();
            }
            s.writeBytes(ps, 0, ps.byteIndex);
        });

        if (this.activePlayerIdDirty) {
            s.writeUint16(this.activePlayerId);
            flags |= UpdateExtFlags.ActivePlayerId;
        }

        serializeActivePlayer(s, this.activePlayerData);

        if (this.gasDirty) {
            serializeGasData(s, this.gasData);
            flags |= UpdateExtFlags.Gas;
        }

        if (this.gasTDirty) {
            s.writeFloat(this.gasT, 0, 1, 16);
            flags |= UpdateExtFlags.GasCircle;
        }

        if (this.playerInfos.length) {
            s.writeArray(this.playerInfos, 8, (info) => serializePlayerInfo(s, info));
            flags |= UpdateExtFlags.PlayerInfos;
        }

        if (this.deletedPlayerIds.length) {
            s.writeArray(this.deletedPlayerIds, 8, (id) => s.writeUint16(id));
            flags |= UpdateExtFlags.DeletePlayerIds;
        }

        if (this.playerStatusDirty) {
            serializePlayerStatus(s, this.playerStatus);
            flags |= UpdateExtFlags.PlayerStatus;
        }

        if (this.groupStatusDirty) {
            serializeGroupStatus(s, this.groupStatus);
            flags |= UpdateExtFlags.GroupStatus;
        }

        if (this.bullets.length) {
            s.writeArray(this.bullets, 8, (bullet) => {
                s.writeUint16(bullet.playerId);
                s.writeMapPos(bullet.startPos);
                s.writeUnitVec(bullet.dir, 8);
                s.writeGameType(bullet.bulletType);
                s.writeBits(bullet.layer, 2);
                s.writeFloat(bullet.varianceT, 0, 1, 4);
                s.writeBits(bullet.distAdjIdx, 4);
                s.writeBoolean(!!bullet.clipDistance);
                if (bullet.clipDistance) {
                    s.writeFloat(bullet.distance, 0, Constants.MaxPosition, 16);
                }
                s.writeBoolean(!!bullet.shotFx);
                if (bullet.shotFx) {
                    s.writeGameType(bullet.shotSourceType);
                    s.writeBoolean(!!bullet.shotOffhand);
                    s.writeBoolean(!!bullet.lastShot);
                }
                s.writeBoolean(bullet.reflectCount > 0);
                if (bullet.reflectCount > 0) {
                    s.writeBits(bullet.reflectCount, 2);
                    s.writeUint16(bullet.reflectObjId);
                }
                s.writeBoolean(!!bullet.hasModifier);
                if (bullet.hasModifier) {
                    s.writeFloat(bullet.speedMult, 0.5, 2, 8);
                    s.writeFloat(bullet.distanceMult, 0.5, 2, 8);
                }
                s.writeBoolean(!!bullet.hasSpecialFx);
                if (bullet.hasSpecialFx) {
                    s.writeBoolean(!!bullet.shotAlt);
                    s.writeBoolean(!!bullet.splinter);
                    s.writeBoolean(!!bullet.trailSaturated);
                    s.writeBoolean(!!bullet.apRounds);
                    s.writeBoolean(!!bullet.highVelocity);
                    s.writeBoolean(!!bullet.combatStims);
                    s.writeBoolean(!!bullet.trailSmall);
                    s.writeBoolean(!!bullet.trailThick);
                }
            });
            s.writeAlignToNextByte();
            flags |= UpdateExtFlags.Bullets;
        }

        if (this.explosions.length) {
            s.writeArray(this.explosions, 8, (explosion) => {
                s.writeMapPos(explosion.pos);
                s.writeGameType(explosion.type);
                s.writeBits(explosion.layer, 2);
                s.writeAlignToNextByte();
            });
            flags |= UpdateExtFlags.Explosions;
        }

        if (this.emotes.length) {
            s.writeArray(this.emotes, 8, (emote) => {
                s.writeUint16(emote.playerId);
                s.writeGameType(emote.type);
                s.writeGameType(emote.itemType);
                s.writeBoolean(!!emote.isPing);
                if (emote.isPing) {
                    s.writeMapPos(emote.pos);
                }
                s.writeAlignToNextByte();
            });
            flags |= UpdateExtFlags.Emotes;
        }

        if (this.planes.length) {
            s.writeArray(this.planes, 8, (plane) => {
                s.writeUint8(plane.id);
                s.writeVec(
                    plane.pos,
                    -256,
                    -256,
                    Constants.MaxPosition + 256,
                    Constants.MaxPosition + 256,
                    10,
                );
                s.writeUnitVec(plane.planeDir, 8);
                s.writeBoolean(!!plane.actionComplete);
                s.writeBits(plane.action, 3);
            });
            flags |= UpdateExtFlags.Planes;
        }

        if (this.airstrikeZones.length) {
            s.writeArray(this.airstrikeZones, 8, (zone) => {
                s.writeMapPos(zone.pos, 12);
                s.writeFloat(zone.rad, 0, Constants.AirstrikeZoneMaxRad, 8);
                s.writeFloat(zone.duration, 0, Constants.AirstrikeZoneMaxDuration, 8);
            });
            s.writeAlignToNextByte();
            flags |= UpdateExtFlags.AirstrikeZones;
        }

        if (this.mapIndicators.length) {
            s.writeArray(this.mapIndicators, BitSizes.MapIndicators, (indicator) => {
                s.writeBits(indicator.id, BitSizes.MapIndicators);
                s.writeBoolean(!!indicator.dead);
                s.writeBoolean(!!indicator.equipped);
                s.writeGameType(indicator.type);
                s.writeMapPos(indicator.pos);
            });
            s.writeAlignToNextByte();
            flags |= UpdateExtFlags.MapIndicators;
        }

        if (this.killLeaderDirty) {
            s.writeUint16(this.killLeaderId);
            s.writeUint8(this.killLeaderKills);
            flags |= UpdateExtFlags.KillLeader;
        }

        s.writeUint8(this.ack);
        const idx = s.byteIndex;
        s.byteIndex = flagsIdx;
        s.writeUint16(flags);
        s.byteIndex = idx;
    }

    deserialize(s, _objectCreator) {
        const flags = s.readUint16();

        if ((flags & UpdateExtFlags.DeletedObjects) !== 0) {
            this.delObjIds = s.readArray(16, () => s.readUint16());
        }

        if ((flags & UpdateExtFlags.FullObjects) !== 0) {
            this.fullObjects = s.readArray(16, () => {
                const data = {};
                data.__type = s.readUint8();
                data.__id = s.readUint16();
                ObjectSerializeFns[data.__type].deserializePart(s, data);
                s.readAlignToNextByte();
                ObjectSerializeFns[data.__type].deserializeFull(s, data);
                s.readAlignToNextByte();
                return data;
            });
        }

        this.partObjects = s.readArray(16, () => {
            const data = {};
            data.__type = s.readUint8();
            data.__id = s.readUint16();
            ObjectSerializeFns[data.__type].deserializePart(s, data);
            s.readAlignToNextByte();
            return data;
        });

        if ((flags & UpdateExtFlags.ActivePlayerId) !== 0) {
            this.activePlayerId = s.readUint16();
            this.activePlayerIdDirty = true;
        }

        const activePlayerData = {};
        deserializeActivePlayer(s, activePlayerData);
        this.activePlayerData = activePlayerData;

        if ((flags & UpdateExtFlags.Gas) !== 0) {
            const gasData = {};
            deserializeGasData(s, gasData);
            this.gasData = gasData;
            this.gasDirty = true;
        }

        if ((flags & UpdateExtFlags.GasCircle) !== 0) {
            this.gasT = s.readFloat(0, 1, 16);
            this.gasTDirty = true;
        }

        if ((flags & UpdateExtFlags.PlayerInfos) !== 0) {
            this.playerInfos = s.readArray(8, () => {
                const x = {};
                deserializePlayerInfo(s, x);
                return x;
            });
        }

        if ((flags & UpdateExtFlags.DeletePlayerIds) !== 0) {
            this.deletedPlayerIds = s.readArray(8, () => s.readUint16());
        }

        if ((flags & UpdateExtFlags.PlayerStatus) !== 0) {
            this.playerStatus = deserializePlayerStatus(s);
            this.playerStatusDirty = true;
        }

        if ((flags & UpdateExtFlags.GroupStatus) !== 0) {
            this.groupStatus = deserializeGroupStatus(s);
            this.groupStatusDirty = true;
        }

        if ((flags & UpdateExtFlags.Bullets) !== 0) {
            this.bullets = s.readArray(8, () => {
                const bullet = {};
                bullet.playerId = s.readUint16();
                bullet.pos = s.readMapPos();
                bullet.dir = s.readUnitVec(8);
                bullet.bulletType = s.readGameType();
                bullet.layer = s.readBits(2);
                bullet.varianceT = s.readFloat(0, 1, 4);
                bullet.distAdjIdx = s.readBits(4);
                bullet.clipDistance = s.readBoolean();
                if (bullet.clipDistance) {
                    bullet.distance = s.readFloat(0, Constants.MaxPosition, 16);
                }
                bullet.shotFx = s.readBoolean();
                if (bullet.shotFx) {
                    bullet.shotSourceType = s.readGameType();
                    bullet.shotOffhand = s.readBoolean();
                    bullet.lastShot = s.readBoolean();
                }
                bullet.reflectCount = 0;
                bullet.reflectObjId = 0;
                if (s.readBoolean()) {
                    bullet.reflectCount = s.readBits(2);
                    bullet.reflectObjId = s.readUint16();
                }
                bullet.speedMult = 1;
                bullet.distanceMult = 1;
                bullet.hasModifier = s.readBoolean();
                if (bullet.hasModifier) {
                    bullet.speedMult = s.readFloat(0.5, 2, 8);
                    bullet.distanceMult = s.readFloat(0.5, 2, 8);
                }
                bullet.hasSpecialFx = s.readBoolean();
                if (bullet.hasSpecialFx) {
                    bullet.shotAlt = s.readBoolean();
                    bullet.splinter = s.readBoolean();
                    bullet.trailSaturated = s.readBoolean();
                    bullet.apRounds = s.readBoolean();
                    bullet.highVelocity = s.readBoolean();
                    bullet.combatStims = s.readBoolean();
                    bullet.trailSmall = s.readBoolean();
                    bullet.trailThick = s.readBoolean();
                }
                return bullet;
            });
            s.readAlignToNextByte();
        }

        if ((flags & UpdateExtFlags.Explosions) !== 0) {
            this.explosions = s.readArray(8, () => {
                const explosion = {
                    pos: s.readMapPos(),
                    type: s.readGameType(),
                    layer: s.readBits(2),
                };
                s.readAlignToNextByte();
                return explosion;
            });
        }

        if ((flags & UpdateExtFlags.Emotes) !== 0) {
            this.emotes = s.readArray(8, () => {
                const emote = {
                    playerId: s.readUint16(),
                    type: s.readGameType(),
                    itemType: s.readGameType(),
                    isPing: s.readBoolean(),
                };
                if (emote.isPing) {
                    emote.pos = s.readMapPos();
                }
                s.readAlignToNextByte();
                return emote;
            });
        }

        if ((flags & UpdateExtFlags.Planes) !== 0) {
            this.planes = s.readArray(8, () => {
                const plane = {
                    id: s.readUint8(),
                };
                const pos = s.readVec(
                    -256,
                    -256,
                    Constants.MaxPosition + 256,
                    Constants.MaxPosition + 256,
                    10,
                );
                plane.pos = v2.create(pos.x, pos.y);
                plane.planeDir = s.readUnitVec(8);
                plane.actionComplete = s.readBoolean();
                plane.action = s.readBits(3);
                return plane;
            });
        }

        if ((flags & UpdateExtFlags.AirstrikeZones) !== 0) {
            this.airstrikeZones = s.readArray(8, () => ({
                pos: s.readMapPos(12),
                rad: s.readFloat(0, Constants.AirstrikeZoneMaxRad, 8),
                duration: s.readFloat(0, Constants.AirstrikeZoneMaxDuration, 8),
            }));
            s.readAlignToNextByte();
        }

        if ((flags & UpdateExtFlags.MapIndicators) !== 0) {
            this.mapIndicators = s.readArray(BitSizes.MapIndicators, () => ({
                id: s.readBits(BitSizes.MapIndicators),
                dead: s.readBoolean(),
                equipped: s.readBoolean(),
                type: s.readGameType(),
                pos: s.readMapPos(),
            }));
            s.readAlignToNextByte();
        }

        if ((flags & UpdateExtFlags.KillLeader) !== 0) {
            this.killLeaderId = s.readUint16();
            this.killLeaderKills = s.readUint8();
            this.killLeaderDirty = true;
        }

        this.ack = s.readUint8();
    }
}
