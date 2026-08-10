import { createHash, randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import { RecoveryError } from "../core/errors.mjs";

export const WS_CONNECTING = 0;
export const WS_OPEN = 1;
export const WS_CLOSING = 2;
export const WS_CLOSED = 3;

const localHosts = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

class LocalWebSocket {
  constructor(value) {
    this.url = new URL(value);
    if (this.url.protocol !== "ws:" || !localHosts.has(this.url.hostname)) {
      throw new RecoveryError(
        "CDP WebSocket must use an explicit local ws:// endpoint",
        { status: "unsupported", code: "CDP_WEBSOCKET_NOT_LOCAL" },
      );
    }
    this.readyState = WS_CONNECTING;
    this.listeners = new Map();
    this.buffer = Buffer.alloc(0);
    this.fragmentOpcode = null;
    this.fragments = [];
    this.handshakeComplete = false;
    this.key = randomBytes(16).toString("base64");
    const host = this.url.hostname.replace(/^\[(.*)\]$/, "$1");
    const port = Number(this.url.port || 80);
    this.socket = createConnection({ host, port });
    this.socket.on("connect", () => this.sendHandshake());
    this.socket.on("data", (chunk) => this.consume(chunk));
    this.socket.on("error", (error) => this.fail(error));
    this.socket.on("close", () => {
      this.readyState = WS_CLOSED;
      this.emit("close", {});
    });
  }

  addEventListener(type, listener, options = {}) {
    const rows = this.listeners.get(type) ?? [];
    rows.push({ listener, once: Boolean(options.once) });
    this.listeners.set(type, rows);
  }

  emit(type, event) {
    const rows = this.listeners.get(type) ?? [];
    this.listeners.set(type, rows.filter((row) => !row.once));
    for (const row of rows) row.listener(event);
  }

  fail(error) {
    this.emit("error", { error, message: error.message });
    if (this.readyState !== WS_CLOSED) this.socket.destroy();
  }

  sendHandshake() {
    const path = `${this.url.pathname || "/"}${this.url.search}`;
    const host = this.url.port
      ? `${this.url.hostname}:${this.url.port}`
      : this.url.hostname;
    this.socket.write(
      `GET ${path} HTTP/1.1\r\n` +
        `Host: ${host}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${this.key}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`,
    );
  }

  consume(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (!this.handshakeComplete) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      const header = this.buffer.subarray(0, end).toString("latin1");
      this.buffer = this.buffer.subarray(end + 4);
      const lines = header.split("\r\n");
      if (!/^HTTP\/1\.1 101\b/.test(lines[0])) {
        this.fail(new Error("Local CDP WebSocket upgrade was rejected"));
        return;
      }
      const headers = new Map(
        lines.slice(1).map((line) => {
          const separator = line.indexOf(":");
          return [
            line.slice(0, separator).trim().toLowerCase(),
            line.slice(separator + 1).trim(),
          ];
        }),
      );
      const expected = createHash("sha1")
        .update(`${this.key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      if (headers.get("sec-websocket-accept") !== expected) {
        this.fail(new Error("Local CDP WebSocket handshake was invalid"));
        return;
      }
      this.handshakeComplete = true;
      this.readyState = WS_OPEN;
      this.emit("open", {});
    }
    this.consumeFrames();
  }

  consumeFrames() {
    while (this.buffer.length >= 2) {
      const first = this.buffer[0];
      const second = this.buffer[1];
      const final = Boolean(first & 0x80);
      const opcode = first & 0x0f;
      const masked = Boolean(second & 0x80);
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        const wideLength = this.buffer.readBigUInt64BE(2);
        if (wideLength > BigInt(64 * 1024 * 1024)) {
          this.fail(new Error("CDP WebSocket frame exceeds 64 MiB"));
          return;
        }
        length = Number(wideLength);
        offset = 10;
      }
      const maskLength = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLength + length) return;
      const mask = masked
        ? this.buffer.subarray(offset, offset + 4)
        : null;
      offset += maskLength;
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length));
      this.buffer = this.buffer.subarray(offset + length);
      if (mask) {
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= mask[index % 4];
        }
      }
      if (opcode === 0x8) {
        this.readyState = WS_CLOSING;
        this.socket.end();
        return;
      }
      if (opcode === 0x9) {
        this.sendFrame(0x0a, payload);
        continue;
      }
      if (opcode === 0x0) {
        if (this.fragmentOpcode === null) {
          this.fail(new Error("Unexpected WebSocket continuation frame"));
          return;
        }
        this.fragments.push(payload);
      } else if (opcode === 0x1) {
        this.fragmentOpcode = opcode;
        this.fragments = [payload];
      } else {
        continue;
      }
      if (final) {
        const message = Buffer.concat(this.fragments).toString("utf8");
        this.fragmentOpcode = null;
        this.fragments = [];
        this.emit("message", { data: message });
      }
    }
  }

  sendFrame(opcode, value) {
    if (this.readyState !== WS_OPEN) {
      throw new Error("WebSocket is not open");
    }
    const payload = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    const mask = randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
    } else if (payload.length <= 0xffff) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const maskedPayload = Buffer.alloc(payload.length);
    for (let index = 0; index < payload.length; index += 1) {
      maskedPayload[index] = payload[index] ^ mask[index % 4];
    }
    this.socket.write(Buffer.concat([header, mask, maskedPayload]));
  }

  send(value) {
    this.sendFrame(0x01, value);
  }

  close() {
    if (this.readyState === WS_OPEN) {
      this.sendFrame(0x08, Buffer.alloc(0));
      this.readyState = WS_CLOSING;
      this.socket.end();
    } else if (this.readyState === WS_CONNECTING) {
      this.socket.destroy();
    }
  }
}

export function createWebSocket(url) {
  if (typeof globalThis.WebSocket === "function") {
    return new globalThis.WebSocket(url);
  }
  return new LocalWebSocket(url);
}
