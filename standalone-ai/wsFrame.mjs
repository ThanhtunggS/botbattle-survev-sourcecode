// Pure JS RFC 6455 WebSocket Frame Codec & HTTP Upgrade Handshake Helpers
// Zero external or node:* dependencies — portable across Node.js, SpiderMonkey/gjs, and browsers.

export const WS_OPCODE = {
    CONTINUATION: 0x0,
    TEXT: 0x1,
    BINARY: 0x2,
    CLOSE: 0x8,
    PING: 0x9,
    PONG: 0xa,
};

export const WS_STATE = {
    CONNECTING: 0,
    OPEN: 1,
    CLOSING: 2,
    CLOSED: 3,
};

const utf8Decoder = typeof TextDecoder !== "undefined"
    ? new TextDecoder()
    : {
        decode(bytes) {
            let out = "";
            for (let i = 0; i < bytes.length;) {
                const b0 = bytes[i++];
                if (b0 < 0x80) {
                    out += String.fromCharCode(b0);
                } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
                    const b1 = bytes[i++] & 0x3f;
                    out += String.fromCharCode(((b0 & 0x1f) << 6) | b1);
                } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
                    const b1 = bytes[i++] & 0x3f;
                    const b2 = bytes[i++] & 0x3f;
                    out += String.fromCharCode(((b0 & 0x0f) << 12) | (b1 << 6) | b2);
                } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
                    const b1 = bytes[i++] & 0x3f;
                    const b2 = bytes[i++] & 0x3f;
                    const b3 = bytes[i++] & 0x3f;
                    let cp = ((b0 & 0x07) << 18) | (b1 << 12) | (b2 << 6) | b3;
                    cp -= 0x10000;
                    out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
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
                let cp = str.charCodeAt(i);
                if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
                    const lo = str.charCodeAt(i + 1);
                    if (lo >= 0xdc00 && lo <= 0xdfff) {
                        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
                        i++;
                    }
                }
                if (cp < 0x80) {
                    bytes.push(cp);
                } else if (cp < 0x800) {
                    bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
                } else if (cp < 0x10000) {
                    bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
                } else {
                    bytes.push(
                        0xf0 | (cp >> 18),
                        0x80 | ((cp >> 12) & 0x3f),
                        0x80 | ((cp >> 6) & 0x3f),
                        0x80 | (cp & 0x3f),
                    );
                }
            }
            return new Uint8Array(bytes);
        },
    };

export function toUint8Array(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    if (typeof data === "string") {
        return utf8Encoder.encode(data);
    }
    throw new TypeError("Unsupported payload type for WebSocket frame");
}

export function concatUint8Arrays(chunks) {
    if (chunks.length === 0) return new Uint8Array(0);
    if (chunks.length === 1) return chunks[0];
    let total = 0;
    for (let i = 0; i < chunks.length; i++) total += chunks[i].byteLength;
    const out = new Uint8Array(total);
    let off = 0;
    for (let i = 0; i < chunks.length; i++) {
        out.set(chunks[i], off);
        off += chunks[i].byteLength;
    }
    return out;
}

/**
 * Encode a single RFC 6455 WebSocket frame.
 * @param {number} opcode
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView|string} payload
 * @param {{ mask?: boolean, maskKey?: Uint8Array, fin?: boolean }} [opts]
 * @returns {Uint8Array}
 */
export function encodeFrame(opcode, payload = new Uint8Array(0), opts = {}) {
    const fin = opts.fin !== false;
    const mask = !!opts.mask;
    const data = toUint8Array(payload);
    const len = data.byteLength;

    let extLenBytes = 0;
    let lenByte = len;
    if (len >= 126 && len <= 0xffff) {
        extLenBytes = 2;
        lenByte = 126;
    } else if (len > 0xffff) {
        extLenBytes = 8;
        lenByte = 127;
    }

    const maskBytes = mask ? 4 : 0;
    const headerLen = 2 + extLenBytes + maskBytes;
    const frame = new Uint8Array(headerLen + len);

    frame[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
    frame[1] = (mask ? 0x80 : 0x00) | lenByte;

    let offset = 2;
    if (extLenBytes === 2) {
        frame[offset] = (len >>> 8) & 0xff;
        frame[offset + 1] = len & 0xff;
        offset += 2;
    } else if (extLenBytes === 8) {
        const hi = Math.floor(len / 0x100000000);
        const lo = len >>> 0;
        frame[offset] = (hi >>> 24) & 0xff;
        frame[offset + 1] = (hi >>> 16) & 0xff;
        frame[offset + 2] = (hi >>> 8) & 0xff;
        frame[offset + 3] = hi & 0xff;
        frame[offset + 4] = (lo >>> 24) & 0xff;
        frame[offset + 5] = (lo >>> 16) & 0xff;
        frame[offset + 6] = (lo >>> 8) & 0xff;
        frame[offset + 7] = lo & 0xff;
        offset += 8;
    }

    if (mask) {
        let mk = opts.maskKey;
        if (!mk || mk.byteLength !== 4) {
            mk = new Uint8Array(4);
            for (let i = 0; i < 4; i++) {
                mk[i] = (Math.random() * 256) | 0;
            }
        }
        frame[offset] = mk[0];
        frame[offset + 1] = mk[1];
        frame[offset + 2] = mk[2];
        frame[offset + 3] = mk[3];
        offset += 4;
        for (let i = 0; i < len; i++) {
            frame[offset + i] = data[i] ^ mk[i & 3];
        }
    } else {
        frame.set(data, offset);
    }

    return frame;
}

export function encodeCloseFrame(code = 1000, reason = "", opts = {}) {
    const reasonBytes = reason ? utf8Encoder.encode(String(reason)) : new Uint8Array(0);
    const payload = new Uint8Array(2 + reasonBytes.byteLength);
    payload[0] = (code >>> 8) & 0xff;
    payload[1] = code & 0xff;
    if (reasonBytes.byteLength > 0) {
        payload.set(reasonBytes, 2);
    }
    return encodeFrame(WS_OPCODE.CLOSE, payload, opts);
}

/**
 * Stateful streaming RFC 6455 frame decoder.
 * Handles arbitrary TCP chunk splits, fragmented data frames, and interleaved control frames.
 */
export class FrameDecoder {
    constructor(maxPayloadBytes = 32 * 1024 * 1024) {
        this.maxPayloadBytes = maxPayloadBytes;
        this.buf = new Uint8Array(0);
        this.fragOpcode = 0;
        this.fragChunks = [];
        this.fragTotalLen = 0;
    }

    push(chunk) {
        const bytes = toUint8Array(chunk);
        if (bytes.byteLength === 0) return [];
        if (this.buf.byteLength === 0) {
            this.buf = bytes;
        } else {
            this.buf = concatUint8Arrays([this.buf, bytes]);
        }
        return this._drain();
    }

    _drain() {
        const events = [];
        let pos = 0;
        const len = this.buf.byteLength;

        while (pos + 2 <= len) {
            const b0 = this.buf[pos];
            const b1 = this.buf[pos + 1];
            const fin = (b0 & 0x80) !== 0;
            const rsv = b0 & 0x70;
            const opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            let payloadLen = b1 & 0x7f;
            let hdrLen = 2;

            if (rsv !== 0) {
                events.push({ type: "error", error: new Error(`Unsupported RSV bits: 0x${rsv.toString(16)}`) });
                break;
            }

            if (payloadLen === 126) {
                if (pos + 4 > len) break;
                payloadLen = (this.buf[pos + 2] << 8) | this.buf[pos + 3];
                hdrLen = 4;
            } else if (payloadLen === 127) {
                if (pos + 10 > len) break;
                const hi =
                    ((this.buf[pos + 2] << 24) >>> 0) +
                    (this.buf[pos + 3] << 16) +
                    (this.buf[pos + 4] << 8) +
                    this.buf[pos + 5];
                const lo =
                    ((this.buf[pos + 6] << 24) >>> 0) +
                    (this.buf[pos + 7] << 16) +
                    (this.buf[pos + 8] << 8) +
                    this.buf[pos + 9];
                payloadLen = hi * 0x100000000 + lo;
                hdrLen = 10;
            }

            if (payloadLen > this.maxPayloadBytes) {
                events.push({ type: "error", error: new Error(`Frame payload too large: ${payloadLen}`) });
                break;
            }

            const maskOffset = hdrLen;
            if (masked) hdrLen += 4;
            if (pos + hdrLen + payloadLen > len) break;

            let payload = this.buf.slice(pos + hdrLen, pos + hdrLen + payloadLen);
            if (masked) {
                const mk0 = this.buf[pos + maskOffset];
                const mk1 = this.buf[pos + maskOffset + 1];
                const mk2 = this.buf[pos + maskOffset + 2];
                const mk3 = this.buf[pos + maskOffset + 3];
                const mk = [mk0, mk1, mk2, mk3];
                for (let i = 0; i < payloadLen; i++) {
                    payload[i] ^= mk[i & 3];
                }
            }

            pos += hdrLen + payloadLen;

            // Control frames (0x8..0xF) may be interleaved between fragments and cannot be fragmented
            if (opcode >= 0x8) {
                if (!fin || payloadLen > 125) {
                    events.push({ type: "error", error: new Error("Invalid control frame") });
                    break;
                }
                if (opcode === WS_OPCODE.CLOSE) {
                    let code = 1005;
                    let reason = "";
                    if (payload.byteLength >= 2) {
                        code = (payload[0] << 8) | payload[1];
                        if (payload.byteLength > 2) {
                            reason = utf8Decoder.decode(payload.subarray(2));
                        }
                    }
                    events.push({ type: "close", code, reason });
                } else if (opcode === WS_OPCODE.PING) {
                    events.push({ type: "ping", data: payload });
                } else if (opcode === WS_OPCODE.PONG) {
                    events.push({ type: "pong", data: payload });
                }
                continue;
            }

            // Data frames
            if (opcode === WS_OPCODE.CONTINUATION) {
                if (this.fragOpcode === 0) {
                    events.push({ type: "error", error: new Error("Unexpected continuation frame") });
                    break;
                }
                this.fragTotalLen += payload.byteLength;
                if (this.fragTotalLen > this.maxPayloadBytes) {
                    events.push({ type: "error", error: new Error("Fragmented message too large") });
                    break;
                }
                this.fragChunks.push(payload);
                if (fin) {
                    const assembled = concatUint8Arrays(this.fragChunks);
                    const msgOpcode = this.fragOpcode;
                    this.fragOpcode = 0;
                    this.fragChunks = [];
                    this.fragTotalLen = 0;
                    events.push({
                        type: "message",
                        opcode: msgOpcode,
                        data: msgOpcode === WS_OPCODE.TEXT ? utf8Decoder.decode(assembled) : assembled,
                    });
                }
            } else {
                if (this.fragOpcode !== 0) {
                    events.push({ type: "error", error: new Error("Unfinished fragmented frame before new data frame") });
                    break;
                }
                if (fin) {
                    events.push({
                        type: "message",
                        opcode,
                        data: opcode === WS_OPCODE.TEXT ? utf8Decoder.decode(payload) : payload,
                    });
                } else {
                    this.fragOpcode = opcode;
                    this.fragChunks = [payload];
                    this.fragTotalLen = payload.byteLength;
                }
            }
        }

        if (pos > 0) {
            this.buf = pos >= len ? new Uint8Array(0) : this.buf.slice(pos);
        }
        return events;
    }
}

export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export function buildUpgradeRequest(urlObj, keyBase64, extraHeaders = {}) {
    const pathAndQuery = (urlObj.pathname || "/") + (urlObj.search || "");
    const lines = [
        `GET ${pathAndQuery} HTTP/1.1`,
        `Host: ${urlObj.host}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${keyBase64}`,
        "Sec-WebSocket-Version: 13",
    ];
    for (const [k, v] of Object.entries(extraHeaders)) {
        if (v !== undefined && v !== null && v !== "") {
            lines.push(`${k}: ${v}`);
        }
    }
    lines.push("", "");
    return lines.join("\r\n");
}

/**
 * Parses an HTTP response head up to `\r\n\r\n`.
 * Returns null if `\r\n\r\n` has not arrived yet; otherwise returns
 * `{ statusCode, statusLine, headers, remainder }` where `remainder` is any
 * trailing WebSocket bytes arriving in the same packet.
 */
export function parseHttpResponseHead(rawBytes) {
    const bytes = toUint8Array(rawBytes);
    const n = bytes.byteLength;
    let endIdx = -1;
    for (let i = 0; i <= n - 4; i++) {
        if (
            bytes[i] === 13 &&
            bytes[i + 1] === 10 &&
            bytes[i + 2] === 13 &&
            bytes[i + 3] === 10
        ) {
            endIdx = i;
            break;
        }
    }
    if (endIdx === -1) return null;

    const headStr = utf8Decoder.decode(bytes.subarray(0, endIdx));
    const lines = headStr.split("\r\n");
    const statusLine = lines[0] || "";
    const match = /^HTTP\/\d+\.\d+\s+(\d+)/i.exec(statusLine);
    const statusCode = match ? parseInt(match[1], 10) : 0;
    const headers = {};
    for (let i = 1; i < lines.length; i++) {
        const colon = lines[i].indexOf(":");
        if (colon > 0) {
            const name = lines[i].slice(0, colon).trim().toLowerCase();
            const value = lines[i].slice(colon + 1).trim();
            headers[name] = value;
        }
    }
    const remainder = bytes.subarray(endIdx + 4);
    return { statusCode, statusLine, headers, remainder };
}
