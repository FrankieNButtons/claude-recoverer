import {
  RecoveryError,
  sanitizeUrl,
} from "../core/errors.mjs";

const sessionFactoryToken = Symbol("ClaudeSessionFactory");

export class ClaudeSession {
  #cookieHeader;
  #userAgent;
  #cleanup;
  #closed = false;
  #successfulUse = false;

  constructor(token, options) {
    if (token !== sessionFactoryToken) {
      throw new TypeError("ClaudeSession can only be created by an AuthProvider");
    }
    this.#cookieHeader = options.cookieHeader;
    this.#userAgent = options.userAgent;
    this.#cleanup = options.cleanup ?? (async () => {});
    this.provider = Object.freeze({ ...options.provider });
    this.timeoutMs = options.timeoutMs ?? 30000;
  }

  async requestBytes(url, options = {}) {
    if (this.#closed) {
      throw new RecoveryError("ClaudeSession is closed", {
        code: "CLAUDE_SESSION_CLOSED",
      });
    }
    let destination;
    try {
      destination = new URL(url);
    } catch (error) {
      throw new RecoveryError("ClaudeSession requires a valid HTTPS URL", {
        code: "AUTH_DESTINATION_INVALID",
        cause: error,
      });
    }
    const isClaudeHost =
      destination.hostname === "claude.ai" ||
      destination.hostname.endsWith(".claude.ai");
    if (destination.protocol !== "https:" || !isClaudeHost) {
      throw new RecoveryError(
        "ClaudeSession refuses to send authentication outside claude.ai",
        { code: "AUTH_DESTINATION_REJECTED" },
      );
    }
    const suppliedHeaders = new Headers(options.headers ?? {});
    if (
      suppliedHeaders.has("Cookie") ||
      suppliedHeaders.has("Authorization")
    ) {
      throw new RecoveryError(
        "Workflows cannot supply authentication headers to ClaudeSession",
        { code: "AUTH_HEADER_FORBIDDEN" },
      );
    }
    suppliedHeaders.set("Accept", suppliedHeaders.get("Accept") ?? "*/*");
    suppliedHeaders.set("Cookie", this.#cookieHeader);
    suppliedHeaders.set("User-Agent", this.#userAgent);
    if (options.referer) suppliedHeaders.set("Referer", options.referer);
    let response;
    try {
      response = await fetch(url, {
        method: options.method ?? "GET",
        body: options.body,
        redirect: options.redirect ?? "follow",
        headers: suppliedHeaders,
        signal: AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs),
      });
    } catch (error) {
      throw new RecoveryError(
        `Authenticated request failed for ${sanitizeUrl(url)}`,
        { code: "CLAUDE_REQUEST_FAILED", cause: error },
      );
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok) {
      throw new RecoveryError(
        `Claude returned HTTP ${response.status} for ${sanitizeUrl(url)}`,
        {
          status: response.status === 401 || response.status === 403
            ? "needsAuthorization"
            : "failed",
          code: "CLAUDE_HTTP_ERROR",
          httpStatus: response.status,
        },
      );
    }
    this.#successfulUse = true;
    return {
      bytes,
      status: response.status,
      headers: response.headers,
      url: sanitizeUrl(response.url || url),
    };
  }

  async requestJson(url, options = {}) {
    const result = await this.requestBytes(url, {
      ...options,
      headers: { Accept: "application/json", ...(options.headers ?? {}) },
    });
    try {
      return JSON.parse(result.bytes.toString("utf8"));
    } catch (error) {
      throw new RecoveryError(
        `Claude returned invalid JSON for ${sanitizeUrl(url)}`,
        { code: "CLAUDE_INVALID_JSON", cause: error },
      );
    }
  }

  async requestAssetBytes(url, options = {}) {
    const destination = new URL(url);
    const isClaudeHost =
      destination.hostname === "claude.ai" ||
      destination.hostname.endsWith(".claude.ai");
    if (isClaudeHost) return this.requestBytes(url, options);
    if (destination.protocol !== "https:") {
      throw new RecoveryError("Asset download requires HTTPS", {
        code: "ASSET_DESTINATION_REJECTED",
      });
    }
    const suppliedHeaders = new Headers(options.headers ?? {});
    if (
      suppliedHeaders.has("Cookie") ||
      suppliedHeaders.has("Authorization")
    ) {
      throw new RecoveryError(
        "Asset requests cannot supply authentication headers",
        { code: "AUTH_HEADER_FORBIDDEN" },
      );
    }
    suppliedHeaders.set("Accept", suppliedHeaders.get("Accept") ?? "*/*");
    let response;
    try {
      response = await fetch(destination, {
        headers: suppliedHeaders,
        redirect: options.redirect ?? "follow",
        signal: AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs),
      });
    } catch (error) {
      throw new RecoveryError(
        `Asset request failed for ${sanitizeUrl(destination)}`,
        { code: "ASSET_REQUEST_FAILED", cause: error },
      );
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok) {
      throw new RecoveryError(
        `Asset server returned HTTP ${response.status} for ${sanitizeUrl(destination)}`,
        {
          code: "ASSET_HTTP_ERROR",
          httpStatus: response.status,
        },
      );
    }
    this.#successfulUse = true;
    return {
      bytes,
      status: response.status,
      headers: response.headers,
      url: sanitizeUrl(response.url || destination),
    };
  }

  async verifyAccess(options = {}) {
    const endpoint = options.organizationId
      ? `https://claude.ai/api/organizations/${encodeURIComponent(options.organizationId)}`
      : "https://claude.ai/api/organizations";
    await this.requestBytes(endpoint, {
      referer: "https://claude.ai/",
      timeoutMs: options.timeoutMs ?? Math.min(this.timeoutMs, 15000),
    });
    return {
      state: "authenticated",
      providerKind: this.provider.kind,
      providerId: this.provider.id,
    };
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#cookieHeader = "";
    this.#userAgent = "";
    try {
      await this.#cleanup({ successfulUse: this.#successfulUse });
    } catch (error) {
      throw new RecoveryError("Authentication cleanup was incomplete", {
        status: "cleanupIncomplete",
        code: "AUTH_CLEANUP_INCOMPLETE",
        cause: error,
      });
    }
  }
}

export function createClaudeSession(options) {
  const cookies = options.cookies ?? [];
  if (cookies.length === 0) {
    throw new RecoveryError("AuthProvider returned no claude.ai Cookies", {
      status: "unauthenticated",
      code: "AUTH_COOKIES_EMPTY",
    });
  }
  return new ClaudeSession(sessionFactoryToken, {
    ...options,
    cookieHeader: cookies
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; "),
  });
}
