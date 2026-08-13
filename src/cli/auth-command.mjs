import {
  authorizeClaudeSession,
  discoverAuthProviders,
} from "../auth/registry.mjs";
import { RecoveryError } from "../core/errors.mjs";
import { discoverUserAgents, resolveUserAgent } from "../auth/user-agent.mjs";
import { startCookieInputServer } from "../auth/cookie-input-server.mjs";
import { createCredentialFile } from "../auth/credential-bundle.mjs";
import { createClaudeSession } from "../auth/claude-session.mjs";
import { openLocalUrl } from "../core/local-browser.mjs";

function parseAuthArgs(argv) {
  const options = {
    timeoutMs: 30000,
    deleteCookieFileAfterUse: false,
    deleteCredentialAfterUse: false,
    noOpen: false,
    credentialTtlMs: 1800000,
    timeoutExplicit: false,
  };
  const values = new Map([
    ["--provider", "providerId"],
    ["--cookie-file", "cookieFile"],
    ["--cdp-endpoint", "cdpEndpoint"],
    ["--organization-id", "organizationId"],
    ["--timeout-ms", "timeoutMs"],
    ["--credential-ttl-ms", "credentialTtlMs"],
    ["--user-agent", "userAgent"],
    ["--user-agent-browser", "userAgentBrowser"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (["--json", "--no-json"].includes(argument)) continue;
    if (argument === "--delete-cookie-file-after-use") {
      options.deleteCookieFileAfterUse = true;
      continue;
    }
    if (argument === "--delete-credential-after-use") {
      options.deleteCredentialAfterUse = true;
      continue;
    }
    if (argument === "--no-open") {
      options.noOpen = true;
      continue;
    }
    const property = values.get(argument);
    if (!property) throw new Error(`Unknown auth argument: ${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${argument}`);
    }
    options[property] = value;
    if (argument === "--timeout-ms") options.timeoutExplicit = true;
    index += 1;
  }
  options.timeoutMs = Number(options.timeoutMs);
  options.credentialTtlMs = Number(options.credentialTtlMs);
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 1000) {
    throw new RecoveryError("Authentication timeout must be at least 1000 ms", {
      status: "needsInput",
      code: "AUTH_TIMEOUT_INVALID",
    });
  }
  if (
    !Number.isSafeInteger(options.credentialTtlMs) ||
    options.credentialTtlMs < 60000 ||
    options.credentialTtlMs > 24 * 60 * 60 * 1000
  ) {
    throw new RecoveryError("Credential TTL must be from 60000 to 86400000 ms", {
      status: "needsInput",
      code: "COOKIE_CREDENTIAL_TTL_INVALID",
    });
  }
  return options;
}

async function runCookieInput(args) {
  const options = parseAuthArgs(args);
  if (!options.timeoutExplicit) options.timeoutMs = 600000;
  const candidates = await discoverUserAgents();
  let verifiedUserAgent = null;
  const local = await startCookieInputServer({
    timeoutMs: options.timeoutMs,
    userAgentCandidates: candidates,
    verify: async (cookies, selection) => {
      verifiedUserAgent = await resolveUserAgent({
        userAgent: options.userAgent,
        userAgentBrowser: options.userAgentBrowser ?? selection.userAgentBrowser,
        candidates,
      });
      const session = createClaudeSession({
        cookies,
        userAgent: verifiedUserAgent.value,
        timeoutMs: Math.min(options.timeoutMs, 30000),
        provider: { id: "cookie-input", kind: "cookie-file", state: "authenticated" },
      });
      try {
        return await session.verifyAccess();
      } finally {
        await session.close();
      }
    },
  });
  const opened = options.noOpen ? false : openLocalUrl(local.url);
  process.stderr.write(opened
    ? "Opened the local credential page.\n"
    : `Open local credential page: ${local.url}\n`);
  try {
    const submitted = await local.submission;
    const credential = await createCredentialFile({
      cookies: submitted.cookies,
      userAgent: verifiedUserAgent,
      ttlMs: options.credentialTtlMs,
    });
    return {
      status: "ok",
      credentialFile: credential.path,
      expiresAt: credential.expiresAt,
      auth: submitted.verification.state,
      organizations: submitted.verification.organizations,
    };
  } finally {
    await local.close().catch(() => {});
  }
}

export async function runAuthCommand(argv) {
  const [command, ...args] = argv;
  if (!command || command === "--help" || command === "-h") {
    return {
      status: "ok",
      command: "auth",
      usage: [
        "claude-recoverer auth discover --json",
        "claude-recoverer auth verify --provider PROVIDER-ID --json",
        "claude-recoverer auth verify --provider remote-cdp --cdp-endpoint http://127.0.0.1:PORT --json",
        "claude-recoverer auth verify --provider cookie-file --cookie-file /path/to/cookies.txt --json",
        "claude-recoverer auth cookie-input [--no-open] --json",
        "claude-recoverer auth user-agent discover --json",
      ],
    };
  }
  if (command === "discover") {
    return discoverAuthProviders(parseAuthArgs(args));
  }
  if (command === "cookie-input") return runCookieInput(args);
  if (command === "user-agent" && args[0] === "discover") {
    return { status: "ok", candidates: await discoverUserAgents() };
  }
  if (command !== "verify") {
    throw new RecoveryError(`Unknown auth command: ${command}`, {
      status: "unsupported",
      code: "AUTH_COMMAND_UNKNOWN",
    });
  }
  const options = parseAuthArgs(args);
  const authorized = await authorizeClaudeSession(options);
  try {
    return {
      status: "ok",
      provider: {
        ...authorized.provider,
        state: "authenticated",
      },
      verification: authorized.verification,
    };
  } finally {
    await authorized.session.close();
  }
}
