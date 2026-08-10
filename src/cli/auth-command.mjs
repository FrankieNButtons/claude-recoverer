import {
  authorizeClaudeSession,
  discoverAuthProviders,
} from "../auth/registry.mjs";
import { RecoveryError } from "../core/errors.mjs";

function parseAuthArgs(argv) {
  const options = {
    timeoutMs: 30000,
    deleteCookieFileAfterUse: false,
  };
  const values = new Map([
    ["--provider", "providerId"],
    ["--cookie-file", "cookieFile"],
    ["--cdp-endpoint", "cdpEndpoint"],
    ["--organization-id", "organizationId"],
    ["--timeout-ms", "timeoutMs"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (["--json", "--no-json"].includes(argument)) continue;
    if (argument === "--delete-cookie-file-after-use") {
      options.deleteCookieFileAfterUse = true;
      continue;
    }
    const property = values.get(argument);
    if (!property) throw new Error(`Unknown auth argument: ${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${argument}`);
    }
    options[property] = value;
    index += 1;
  }
  options.timeoutMs = Number(options.timeoutMs);
  return options;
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
      ],
    };
  }
  if (command === "discover") {
    return discoverAuthProviders(parseAuthArgs(args));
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
