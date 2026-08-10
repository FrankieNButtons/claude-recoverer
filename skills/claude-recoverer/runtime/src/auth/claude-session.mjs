import {
  RecoveryError,
  sanitizeUrl,
} from "../core/errors.mjs";
import {
  normalizeOrganizations,
  requireOrganizationId,
} from "../claude/organization-resolver.mjs";
import {
  organizationsEndpoint,
} from "../claude/endpoints.mjs";
import {
  RequestTransportError,
  runRequestWithRetry,
} from "../core/request-retry.mjs";

const sessionFactoryToken = Symbol("ClaudeSessionFactory");

export class ClaudeSession {
  #cookieHeader;
  #userAgent;
  #cleanup;
  #fetch;
  #retryPolicy;
  #readinessPromise = null;
  #readinessResult = null;
  #closed = false;
  #successfulUse = false;

  constructor(token, options) {
    if (token !== sessionFactoryToken) {
      throw new TypeError("ClaudeSession can only be created by an AuthProvider");
    }
    this.#cookieHeader = options.cookieHeader;
    this.#userAgent = options.userAgent;
    this.#cleanup = options.cleanup ?? (async () => {});
    this.#fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
    this.#retryPolicy = {
      clock: options.retryPolicy?.clock,
      sleep: options.retryPolicy?.sleep,
      random: options.retryPolicy?.random,
    };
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
    const method = String(options.method ?? "GET").toUpperCase();
    let retried;
    try {
      retried = await runRequestWithRetry({
        method,
        maxAttempts: options.maxAttempts ?? 3,
        totalTimeoutMs: options.totalTimeoutMs ?? options.timeoutMs ?? this.timeoutMs,
        perAttemptTimeoutMs: options.perAttemptTimeoutMs ?? 10000,
        ...this.#retryPolicy,
        operation: async ({ timeoutMs }) => {
          const response = await this.#fetch(url, {
            method,
            body: options.body,
            redirect: options.redirect ?? "follow",
            headers: suppliedHeaders,
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!response.ok) return { response, bytes: Buffer.alloc(0) };
          const bytes = Buffer.from(await response.arrayBuffer());
          return { response, bytes };
        },
      });
    } catch (error) {
      const transport = error instanceof RequestTransportError
        ? error
        : new RequestTransportError({
            cause: error,
            causeCode: "UNKNOWN_TRANSPORT_ERROR",
            attempts: 1,
          });
      throw new RecoveryError(
        `Authenticated request failed for ${sanitizeUrl(url)}`,
        {
          code: "CLAUDE_REQUEST_FAILED",
          cause: transport,
          diagnostics: {
            causeCode: transport.causeCode,
            attempts: transport.attempts,
            phase: options.phase ?? "request",
            resourceType: options.resourceType ?? "claude-api",
          },
        },
      );
    }
    const { response, bytes } = retried.value;
    if (!response.ok) {
      throw new RecoveryError(
        `Claude returned HTTP ${response.status} for ${sanitizeUrl(url)}`,
        {
          status: response.status === 401 || response.status === 403
            ? "needsAuthorization"
            : "failed",
          code: "CLAUDE_HTTP_ERROR",
          httpStatus: response.status,
          diagnostics: {
            attempts: 1,
            phase: options.phase ?? "request",
            resourceType: options.resourceType ?? "claude-api",
          },
        },
      );
    }
    this.#successfulUse = true;
    return {
      bytes,
      status: response.status,
      headers: response.headers,
      url: sanitizeUrl(response.url || url),
      attempts: retried.attempts,
    };
  }

  async requestJson(url, options = {}) {
    return (await this.requestJsonResult(url, options)).value;
  }

  async requestJsonResult(url, options = {}) {
    const result = await this.requestBytes(url, {
      ...options,
      headers: { Accept: "application/json", ...(options.headers ?? {}) },
    });
    try {
      return {
        ...result,
        value: JSON.parse(result.bytes.toString("utf8")),
      };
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
    const method = String(options.method ?? "GET").toUpperCase();
    let retried;
    try {
      retried = await runRequestWithRetry({
        method,
        maxAttempts: options.maxAttempts ?? 3,
        totalTimeoutMs: options.totalTimeoutMs ?? options.timeoutMs ?? this.timeoutMs,
        perAttemptTimeoutMs: options.perAttemptTimeoutMs ?? 10000,
        ...this.#retryPolicy,
        operation: async ({ timeoutMs }) => {
          const response = await this.#fetch(destination, {
            method,
            headers: suppliedHeaders,
            redirect: options.redirect ?? "follow",
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!response.ok) return { response, bytes: Buffer.alloc(0) };
          const bytes = Buffer.from(await response.arrayBuffer());
          return { response, bytes };
        },
      });
    } catch (error) {
      const transport = error instanceof RequestTransportError
        ? error
        : new RequestTransportError({
            cause: error,
            causeCode: "UNKNOWN_TRANSPORT_ERROR",
            attempts: 1,
          });
      throw new RecoveryError(
        `Asset request failed for ${sanitizeUrl(destination)}`,
        {
          code: "ASSET_REQUEST_FAILED",
          cause: transport,
          diagnostics: {
            causeCode: transport.causeCode,
            attempts: transport.attempts,
            phase: options.phase ?? "asset-download",
            resourceType: options.resourceType ?? "remote-asset",
          },
        },
      );
    }
    const { response, bytes } = retried.value;
    if (!response.ok) {
      throw new RecoveryError(
        `Asset server returned HTTP ${response.status} for ${sanitizeUrl(destination)}`,
        {
          code: "ASSET_HTTP_ERROR",
          httpStatus: response.status,
          diagnostics: {
            attempts: 1,
            phase: options.phase ?? "asset-download",
            resourceType: options.resourceType ?? "remote-asset",
          },
        },
      );
    }
    this.#successfulUse = true;
    return {
      bytes,
      status: response.status,
      headers: response.headers,
      url: sanitizeUrl(response.url || destination),
      attempts: retried.attempts,
    };
  }

  async ensureReady(options = {}) {
    if (this.#readinessResult) return this.#readinessResult;
    if (this.#readinessPromise) return this.#readinessPromise;
    this.#readinessPromise = (async () => {
      const result = await this.requestJsonResult(organizationsEndpoint(), {
        referer: "https://claude.ai/",
        totalTimeoutMs: options.totalTimeoutMs ?? options.timeoutMs ?? 15000,
        perAttemptTimeoutMs: options.perAttemptTimeoutMs ?? 5000,
        maxAttempts: 3,
        phase: "readiness",
        resourceType: "organizations",
      });
      const ready = {
        state: "authenticated",
        organizations: normalizeOrganizations(result.value),
        attempts: result.attempts,
      };
      this.#readinessResult = ready;
      return ready;
    })();
    try {
      return await this.#readinessPromise;
    } catch (error) {
      this.#readinessPromise = null;
      throw error;
    }
  }

  async verifyAccess(options = {}) {
    const readiness = await this.ensureReady({
      timeoutMs: options.timeoutMs ?? Math.min(this.timeoutMs, 15000),
    });
    if (options.organizationId) {
      const organizationId = requireOrganizationId(options.organizationId);
      if (
        !readiness.organizations.some(
          (organization) => organization.organizationId === organizationId,
        )
      ) {
        throw new RecoveryError("Selected Organization is not available", {
          status: "needsAuthorization",
          code: "ORGANIZATION_ACCESS_UNVERIFIED",
          diagnostics: { organizationId },
        });
      }
    }
    return {
      state: "authenticated",
      providerKind: this.provider.kind,
      providerId: this.provider.id,
      organizations: readiness.organizations,
      attempts: readiness.attempts,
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
