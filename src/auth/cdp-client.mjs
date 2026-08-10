import { RecoveryError } from "../core/errors.mjs";
import {
  createWebSocket,
  WS_CONNECTING,
  WS_OPEN,
} from "./websocket.mjs";

export class CdpClient {
  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async open(timeoutMs = 10000) {
    this.socket = createWebSocket(this.webSocketUrl);
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timeoutId);
      if (message.error) {
        pending.reject(
          new RecoveryError(message.error.message ?? "CDP call failed", {
            code: "CDP_CALL_FAILED",
          }),
        );
      } else {
        pending.resolve(message.result ?? {});
      }
    });
    await Promise.race([
      new Promise((accept, reject) => {
        this.socket.addEventListener("open", accept, { once: true });
        this.socket.addEventListener(
          "error",
          () => reject(new Error("CDP WebSocket failed to open")),
          { once: true },
        );
      }),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("CDP WebSocket open timed out")),
          timeoutMs,
        ),
      ),
    ]);
  }

  call(method, params = {}, timeoutMs = 10000) {
    if (!this.socket || this.socket.readyState !== WS_OPEN) {
      throw new RecoveryError("CDP WebSocket is not open", {
        code: "CDP_NOT_OPEN",
      });
    }
    return new Promise((accept, reject) => {
      const id = this.nextId;
      this.nextId += 1;
      const timeoutId = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new RecoveryError(`CDP method timed out: ${method}`, {
            code: "CDP_TIMEOUT",
          }),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve: accept, reject, timeoutId });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeoutId);
      pending.reject(new Error("CDP connection closed"));
    }
    this.pending.clear();
    if (
      this.socket &&
      [WS_CONNECTING, WS_OPEN].includes(this.socket.readyState)
    ) {
      this.socket.close();
    }
  }
}

export async function fetchCdpTargets(endpoint, timeoutMs = 5000) {
  const root = new URL(endpoint);
  const versionUrl = new URL("/json/version", root);
  const listUrl = new URL("/json/list", root);
  const [versionResponse, listResponse] = await Promise.all([
    fetch(versionUrl, { signal: AbortSignal.timeout(timeoutMs) }),
    fetch(listUrl, { signal: AbortSignal.timeout(timeoutMs) }),
  ]);
  if (!versionResponse.ok || !listResponse.ok) {
    throw new RecoveryError("Local CDP endpoint did not return debugger data", {
      status: "unauthenticated",
      code: "CDP_ENDPOINT_INVALID",
    });
  }
  return {
    version: await versionResponse.json(),
    targets: await listResponse.json(),
  };
}
