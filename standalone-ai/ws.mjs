// Zero-dependency Integrated RFC 6455 WebSocket Client & Server + HTTP JSON Helper
// Uses only Node.js built-ins (node:net, node:tls, node:http, node:https, node:crypto) + ./wsFrame.mjs

import crypto from "crypto";
import http from "http";
import https from "https";
import net from "net";
import tls from "tls";

const { createHash, randomBytes } = crypto;
import {
    buildUpgradeRequest,
    encodeCloseFrame,
    encodeFrame,
    FrameDecoder,
    parseHttpResponseHead,
    toUint8Array,
    WS_GUID,
    WS_OPCODE,
    WS_STATE,
} from "./wsFrame.mjs";

export { WS_STATE };

function computeAcceptKey(secKey) {
    return createHash("sha1").update(secKey + WS_GUID).digest("base64");
}

function bufferToUint8(buf) {
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Integrated RFC 6455 WebSocket Client (`ws://` and `wss://`).
 * Supports custom headers (Origin, User-Agent, etc.) and optional native `globalThis.WebSocket` fallback.
 */
export class IntegratedWebSocket {
    constructor(address, opts = {}) {
        this.address = address;
        this.opts = opts;
        this.state = WS_STATE.CONNECTING;
        this.bufferedAmount = 0;

        this.onOpen = () => {};
        this.onMessage = () => {};
        this.onError = () => {};
        this.onClose = () => {};

        this._closedEmitted = false;
        this._closeSent = false;
        this._socket = null;
        this._nativeWs = null;
        this._decoder = new FrameDecoder(opts.maxPayloadBytes);
        this._handshakeBuf = new Uint8Array(0);
        this._upgraded = false;
        this._secKey = "";
        this._connectTimer = null;

        if (opts.impl === "native" && typeof globalThis.WebSocket === "function") {
            this._initNative(address);
        } else {
            this._initRawSocket(address, opts);
        }
    }

    _initNative(address) {
        const ws = new globalThis.WebSocket(address);
        ws.binaryType = "arraybuffer";
        this._nativeWs = ws;
        ws.onopen = () => {
            this.state = WS_STATE.OPEN;
            this.onOpen();
        };
        ws.onmessage = (e) => {
            this.onMessage(e.data);
        };
        ws.onclose = (e) => {
            this.state = WS_STATE.CLOSED;
            if (!this._closedEmitted) {
                this._closedEmitted = true;
                this.onClose(e.code || 1005, e.reason || "");
            }
        };
        ws.onerror = (err) => {
            this.onError(err);
        };
    }

    _initRawSocket(address, opts) {
        let urlObj;
        try {
            urlObj = new URL(address);
        } catch (err) {
            queueMicrotask(() => {
                this.state = WS_STATE.CLOSED;
                this.onError(err);
                this._emitClose(1006, "Invalid URL");
            });
            return;
        }

        const isTls = urlObj.protocol === "wss:";
        if (!isTls && urlObj.protocol !== "ws:") {
            queueMicrotask(() => {
                this.state = WS_STATE.CLOSED;
                const err = new Error(`Unsupported WebSocket protocol: ${urlObj.protocol}`);
                this.onError(err);
                this._emitClose(1006, err.message);
            });
            return;
        }

        const host = urlObj.hostname;
        const port = urlObj.port ? parseInt(urlObj.port, 10) : (isTls ? 443 : 80);
        this._secKey = randomBytes(16).toString("base64");

        const extraHeaders = {};
        if (opts.origin) extraHeaders.Origin = opts.origin;
        if (opts.userAgent) extraHeaders["User-Agent"] = opts.userAgent;
        if (opts.headers && typeof opts.headers === "object") {
            for (const [k, v] of Object.entries(opts.headers)) {
                extraHeaders[k] = v;
            }
        }

        const reqStr = buildUpgradeRequest(urlObj, this._secKey, extraHeaders);
        const timeoutMs = opts.connectTimeoutMs !== undefined ? opts.connectTimeoutMs : 15000;

        const onConnect = () => {
            if (this._connectTimer) {
                clearTimeout(this._connectTimer);
                this._connectTimer = null;
            }
            if (this.state !== WS_STATE.CONNECTING) return;
            this._socket.write(reqStr);
        };

        if (isTls) {
            this._socket = tls.connect(
                {
                    host,
                    port,
                    servername: host,
                    rejectUnauthorized: opts.rejectUnauthorized !== false,
                },
                onConnect,
            );
        } else {
            this._socket = net.connect({ host, port }, onConnect);
        }

        this._socket.setNoDelay(true);

        if (timeoutMs > 0) {
            this._connectTimer = setTimeout(() => {
                if (this.state === WS_STATE.CONNECTING) {
                    const err = new Error(`WebSocket connect timeout (${timeoutMs}ms)`);
                    this.onError(err);
                    this._destroySocket(1006, "Connect timeout");
                }
            }, timeoutMs);
            if (typeof this._connectTimer.unref === "function") {
                this._connectTimer.unref();
            }
        }

        this._socket.on("data", (chunk) => {
            this._handleData(bufferToUint8(chunk));
        });

        this._socket.on("error", (err) => {
            this.onError(err);
            this._destroySocket(1006, (err && err.message) || "Socket error");
        });

        this._socket.on("close", () => {
            if (this._connectTimer) {
                clearTimeout(this._connectTimer);
                this._connectTimer = null;
            }
            this.state = WS_STATE.CLOSED;
            this._emitClose(1006, "");
        });
    }

    _handleData(chunk) {
        if (!this._upgraded) {
            const combined = new Uint8Array(this._handshakeBuf.byteLength + chunk.byteLength);
            combined.set(this._handshakeBuf, 0);
            combined.set(chunk, this._handshakeBuf.byteLength);
            this._handshakeBuf = combined;

            if (this._handshakeBuf.byteLength > 65536) {
                const err = new Error("HTTP upgrade response header too large");
                this.onError(err);
                this._destroySocket(1002, err.message);
                return;
            }

            const head = parseHttpResponseHead(this._handshakeBuf);
            if (!head) return;

            if (head.statusCode !== 101) {
                const err = new Error(`Unexpected WebSocket HTTP status ${head.statusCode}: ${head.statusLine}`);
                this.onError(err);
                this._destroySocket(1002, err.message);
                return;
            }

            const expectedAccept = computeAcceptKey(this._secKey);
            const gotAccept = head.headers["sec-websocket-accept"] || "";
            if (gotAccept !== expectedAccept) {
                const err = new Error("Invalid Sec-WebSocket-Accept header");
                this.onError(err);
                this._destroySocket(1002, err.message);
                return;
            }

            this._upgraded = true;
            this._handshakeBuf = new Uint8Array(0);
            this.state = WS_STATE.OPEN;
            this.onOpen();

            if (head.remainder && head.remainder.byteLength > 0) {
                this._feedFrames(head.remainder);
            }
            return;
        }

        this._feedFrames(chunk);
    }

    _feedFrames(bytes) {
        const events = this._decoder.push(bytes);
        for (let i = 0; i < events.length; i++) {
            const ev = events[i];
            if (ev.type === "error") {
                this.onError(ev.error);
                this._destroySocket(1002, ev.error.message);
                return;
            }
            if (ev.type === "ping") {
                if (this.state === WS_STATE.OPEN && this._socket && !this._socket.destroyed) {
                    const pong = encodeFrame(WS_OPCODE.PONG, ev.data, { mask: true });
                    this._socket.write(pong);
                }
                continue;
            }
            if (ev.type === "pong") {
                continue;
            }
            if (ev.type === "close") {
                if (!this._closeSent && this._socket && !this._socket.destroyed) {
                    this._closeSent = true;
                    const reply = encodeCloseFrame(ev.code || 1000, "", { mask: true });
                    this._socket.write(reply);
                }
                this.state = WS_STATE.CLOSED;
                this._emitClose(ev.code, ev.reason);
                if (this._socket && !this._socket.destroyed) {
                    this._socket.end();
                }
                return;
            }
            if (ev.type === "message") {
                if (ev.data instanceof Uint8Array) {
                    const ab = ev.data.buffer.slice(
                        ev.data.byteOffset,
                        ev.data.byteOffset + ev.data.byteLength,
                    );
                    this.onMessage(ab);
                } else {
                    this.onMessage(ev.data);
                }
            }
        }
    }

    _emitClose(code, reason) {
        if (this._closedEmitted) return;
        this._closedEmitted = true;
        this.onClose(code, reason);
    }

    _destroySocket(code, reason) {
        this.state = WS_STATE.CLOSED;
        if (this._socket && !this._socket.destroyed) {
            this._socket.destroy();
        }
        this._emitClose(code, reason);
    }

    send(data) {
        if (this._nativeWs) {
            if (this.state === WS_STATE.OPEN) {
                this._nativeWs.send(data);
            }
            return;
        }
        if (this.state !== WS_STATE.OPEN || !this._socket || this._socket.destroyed) {
            return;
        }
        const isText = typeof data === "string";
        const frame = encodeFrame(
            isText ? WS_OPCODE.TEXT : WS_OPCODE.BINARY,
            toUint8Array(data),
            { mask: true, maskKey: randomBytes(4) },
        );
        this.bufferedAmount = this._socket.writableLength;
        this._socket.write(frame);
        this.bufferedAmount = this._socket.writableLength;
    }

    close(reason, code = 1000) {
        if (this._nativeWs) {
            this.state = WS_STATE.CLOSING;
            if (reason) this._nativeWs.close(3000, String(reason));
            else this._nativeWs.close();
            return;
        }
        if (this.state === WS_STATE.CLOSED) return;
        this.state = WS_STATE.CLOSING;
        if (this._upgraded && !this._closeSent && this._socket && !this._socket.destroyed) {
            this._closeSent = true;
            const closeCode = reason ? 3000 : code;
            const frame = encodeCloseFrame(closeCode, reason || "", {
                mask: true,
                maskKey: randomBytes(4),
            });
            this._socket.end(frame);
        } else if (this._socket && !this._socket.destroyed) {
            this._socket.destroy();
        }
    }

    resetAndClose() {
        this.onOpen = () => {};
        this.onMessage = () => {};
        this.onError = () => {};
        this.onClose = () => {};
        this.close();
    }
}

/**
 * Integrated RFC 6455 WebSocket Server attaching to a `node:http` server's `upgrade` event.
 */
export class IntegratedWebSocketServer {
    constructor(httpServer, opts = {}) {
        this.httpServer = httpServer;
        this.path = opts.path || null;
        this.onConnection = opts.onConnection || (() => {});
        this.clients = new Set();

        this._onUpgrade = (req, socket, head) => {
            this._handleUpgrade(req, socket, head);
        };
        httpServer.on("upgrade", this._onUpgrade);
    }

    _handleUpgrade(req, socket, head) {
        const reqUrl = new URL(req.url || "/", "http://localhost");
        if (this.path && reqUrl.pathname !== this.path) {
            socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }

        const key = req.headers["sec-websocket-key"];
        const upgradeHdr = String(req.headers.upgrade || "").toLowerCase();
        if (!key || upgradeHdr !== "websocket") {
            socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }

        const accept = computeAcceptKey(String(key).trim());
        const responseHeaders = [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
            "",
            "",
        ].join("\r\n");
        socket.setNoDelay(true);
        socket.write(responseHeaders);

        const decoder = new FrameDecoder();
        let closed = false;
        let closeSent = false;

        const conn = {
            req,
            url: reqUrl,
            socket,
            state: WS_STATE.OPEN,
            onMessage: () => {},
            onClose: () => {},
            onError: () => {},
            send(data) {
                if (closed || socket.destroyed) return;
                const isText = typeof data === "string";
                const frame = encodeFrame(
                    isText ? WS_OPCODE.TEXT : WS_OPCODE.BINARY,
                    toUint8Array(data),
                    { mask: false },
                );
                socket.write(frame);
            },
            close(code = 1000, reason = "") {
                if (closed) return;
                closed = true;
                conn.state = WS_STATE.CLOSED;
                if (!closeSent && !socket.destroyed) {
                    closeSent = true;
                    socket.end(encodeCloseFrame(code, reason, { mask: false }));
                }
            },
        };

        const emitClose = (code, reason) => {
            if (closed && conn._closeEmitted) return;
            closed = true;
            conn._closeEmitted = true;
            conn.state = WS_STATE.CLOSED;
            this.clients.delete(conn);
            conn.onClose(code, reason);
        };

        const feed = (bytes) => {
            const events = decoder.push(bytes);
            for (let i = 0; i < events.length; i++) {
                const ev = events[i];
                if (ev.type === "error") {
                    conn.onError(ev.error);
                    socket.destroy();
                    emitClose(1002, ev.error.message);
                    return;
                }
                if (ev.type === "ping") {
                    if (!closed && !socket.destroyed) {
                        socket.write(encodeFrame(WS_OPCODE.PONG, ev.data, { mask: false }));
                    }
                    continue;
                }
                if (ev.type === "close") {
                    if (!closeSent && !socket.destroyed) {
                        closeSent = true;
                        socket.end(encodeCloseFrame(ev.code || 1000, "", { mask: false }));
                    }
                    emitClose(ev.code, ev.reason);
                    return;
                }
                if (ev.type === "message") {
                    if (ev.data instanceof Uint8Array) {
                        const ab = ev.data.buffer.slice(
                            ev.data.byteOffset,
                            ev.data.byteOffset + ev.data.byteLength,
                        );
                        conn.onMessage(ab);
                    } else {
                        conn.onMessage(ev.data);
                    }
                }
            }
        };

        socket.on("data", (chunk) => feed(bufferToUint8(chunk)));
        socket.on("error", (err) => {
            conn.onError(err);
            emitClose(1006, (err && err.message) || "Socket error");
        });
        socket.on("close", () => {
            emitClose(1006, "");
        });

        this.clients.add(conn);
        this.onConnection(conn, req);

        if (head && head.length > 0) {
            feed(bufferToUint8(head));
        }
    }

    close() {
        this.httpServer.off("upgrade", this._onUpgrade);
        for (const c of this.clients) {
            c.close(1001, "Server closing");
        }
        this.clients.clear();
    }
}

/**
 * Zero-dependency HTTP/HTTPS JSON GET helper using node:http / node:https.
 */
export function httpGetJson(urlStr, headers = {}, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        const urlObj = new URL(urlStr);
        const mod = urlObj.protocol === "https:" ? https : http;

        const req = mod.request(
            {
                protocol: urlObj.protocol,
                hostname: urlObj.hostname,
                port: urlObj.port || (urlObj.protocol === "https:" ? 443 : 80),
                path: (urlObj.pathname || "/") + (urlObj.search || ""),
                method: "GET",
                headers: {
                    Accept: "application/json",
                    ...headers,
                },
            },
            (res) => {
                const chunks = [];
                res.on("data", (c) => chunks.push(c));
                res.on("end", () => {
                    const text = Buffer.concat(chunks).toString("utf8");
                    let json = null;
                    try {
                        json = JSON.parse(text);
                    } catch (_) {
                        // return raw text on parse error
                    }
                    resolve({ statusCode: res.statusCode || 0, json, text });
                });
            },
        );

        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error(`HTTP GET timeout (${timeoutMs}ms): ${urlStr}`));
        });
        req.on("error", reject);
        req.end();
    });
}

/**
 * Queries Survev's `/api/site_info` endpoint to discover available modes, regions, and captcha status.
 */
export async function fetchSiteInfo(apiBaseUrl, opts = {}) {
    const base = apiBaseUrl.replace(/\/+$/, "");
    const url = `${base}/api/site_info`;
    const timeoutMs = opts.timeoutMs !== undefined ? opts.timeoutMs : 5000;
    const res = await httpGetJson(url, opts.headers || {}, timeoutMs);
    if (!res.json) {
        throw new Error(`Invalid JSON from ${url} (HTTP ${res.statusCode}): ${res.text.slice(0, 200)}`);
    }
    return res.json;
}

/**
 * Zero-dependency HTTP/HTTPS JSON POST helper using node:http / node:https.
 */
export function httpPostJson(urlStr, bodyObj, headers = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
        const urlObj = new URL(urlStr);
        const mod = urlObj.protocol === "https:" ? https : http;
        const payload = JSON.stringify(bodyObj);

        const req = mod.request(
            {
                protocol: urlObj.protocol,
                hostname: urlObj.hostname,
                port: urlObj.port || (urlObj.protocol === "https:" ? 443 : 80),
                path: (urlObj.pathname || "/") + (urlObj.search || ""),
                method: "POST",
                headers: {
                    "Content-Type": "application/json; charset=utf-8",
                    "Content-Length": Buffer.byteLength(payload),
                    ...headers,
                },
            },
            (res) => {
                const chunks = [];
                res.on("data", (c) => chunks.push(c));
                res.on("end", () => {
                    const text = Buffer.concat(chunks).toString("utf8");
                    let json = null;
                    try {
                        json = JSON.parse(text);
                    } catch (_) {
                        // return raw text on parse error
                    }
                    resolve({ statusCode: res.statusCode || 0, json, text });
                });
            },
        );

        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error(`HTTP POST timeout (${timeoutMs}ms): ${urlStr}`));
        });
        req.on("error", reject);
        req.write(payload);
        req.end();
    });
}

/**
 * Calls Survev's `/api/find_game_v2` (with automatic `/api/find_game` fallback on 404)
 * to obtain WS URL(s) and a joinToken.
 */
export async function findGame(apiBaseUrl, opts = {}) {
    const base = apiBaseUrl.replace(/\/+$/, "");
    const primaryPath = opts.findGamePath || "/api/find_game_v2";
    const url = `${base}${primaryPath}`;
    const body = {
        region: opts.region || "local",
        zones: opts.zones || [opts.region || "local"],
        version: opts.version,
        playerCount: opts.playerCount !== undefined ? opts.playerCount : 1,
        autoFill: opts.autoFill !== false,
        gameModeIdx: opts.gameModeIdx !== undefined ? opts.gameModeIdx : 0,
    };
    if (opts.turnstileToken) body.turnstileToken = opts.turnstileToken;

    const timeoutMs = opts.timeoutMs !== undefined ? opts.timeoutMs : 15000;
    const headers = opts.headers || {};
    let res = await httpPostJson(url, body, headers, timeoutMs);
    if (!res.json && res.statusCode === 404 && !opts.findGamePath) {
        const fallbackUrl = `${base}/api/find_game`;
        res = await httpPostJson(fallbackUrl, body, headers, timeoutMs);
        if (!res.json) {
            throw new Error(`Invalid JSON from ${url} & ${fallbackUrl} (HTTP ${res.statusCode}): ${res.text.slice(0, 200)}`);
        }
        return res.json;
    }
    if (!res.json) {
        throw new Error(`Invalid JSON from ${url} (HTTP ${res.statusCode}): ${res.text.slice(0, 200)}`);
    }
    return res.json;
}
