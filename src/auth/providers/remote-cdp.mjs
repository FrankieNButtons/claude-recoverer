import { AuthProvider } from "../contracts.mjs";
import { CdpClient, fetchCdpTargets } from "../cdp-client.mjs";
import { createClaudeSession } from "../claude-session.mjs";
import { RecoveryError } from "../../core/errors.mjs";

function validateLocalEndpoint(value) {
  let endpoint;
  try {
    endpoint = new URL(value);
  } catch (error) {
    throw new RecoveryError("Remote CDP endpoint is not a valid URL", {
      status: "unsupported",
      code: "CDP_ENDPOINT_INVALID",
      cause: error,
    });
  }
  const localHosts = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
  if (!localHosts.has(endpoint.hostname) || endpoint.protocol !== "http:") {
    throw new RecoveryError(
      "Remote CDP provider accepts only an explicit local HTTP endpoint",
      { status: "unsupported", code: "CDP_ENDPOINT_NOT_LOCAL" },
    );
  }
  return endpoint.toString();
}

function isClaudePage(target) {
  try {
    return new URL(target.url).hostname === "claude.ai";
  } catch {
    return false;
  }
}

export class RemoteCdpAuthProvider extends AuthProvider {
  constructor(options = {}) {
    super({
      id: "remote-cdp",
      kind: "remote-cdp",
      state: options.endpoint ? "experimental" : "needsAuthorization",
      capabilities: ["local-cdp", "runtime-cookies"],
      experimental: true,
    });
    this.endpoint = options.endpoint
      ? validateLocalEndpoint(options.endpoint)
      : null;
  }

  async authorize(options = {}) {
    if (!this.endpoint) {
      throw new RecoveryError("Remote CDP provider needs a local endpoint", {
        status: "needsInput",
        code: "CDP_ENDPOINT_REQUIRED",
        diagnostics: { required: ["cdpEndpoint"] },
      });
    }
    const { version, targets } = await fetchCdpTargets(
      this.endpoint,
      options.timeoutMs,
    );
    const page = targets.find(
      (target) =>
        target.type === "page" &&
        isClaudePage(target) &&
        target.webSocketDebuggerUrl,
    );
    if (!page) {
      throw new RecoveryError(
        "Selected local CDP session has no open claude.ai page",
        { status: "unauthenticated", code: "CDP_CLAUDE_PAGE_MISSING" },
      );
    }
    const client = new CdpClient(page.webSocketDebuggerUrl);
    try {
      await client.open(options.timeoutMs);
      const [cookieReply, userAgentReply] = await Promise.all([
        client.call(
          "Network.getCookies",
          { urls: ["https://claude.ai/"] },
          options.timeoutMs,
        ),
        client.call(
          "Runtime.evaluate",
          { expression: "navigator.userAgent", returnByValue: true },
          options.timeoutMs,
        ),
      ]);
      return createClaudeSession({
        cookies: cookieReply.cookies ?? [],
        userAgent:
          userAgentReply.result?.value ?? version["User-Agent"] ?? "",
        timeoutMs: options.timeoutMs,
        provider: {
          ...this.describe(),
          state: "authenticated",
          browser: version.Browser ?? "local-browser",
        },
        cleanup: async () => client.close(),
      });
    } catch (error) {
      client.close();
      throw error;
    }
  }
}
