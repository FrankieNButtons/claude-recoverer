import { lstat, readFile, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { AuthProvider } from "../contracts.mjs";
import { createClaudeSession } from "../claude-session.mjs";
import { RecoveryError } from "../../core/errors.mjs";

function validClaudeDomain(domain) {
  const normalized = String(domain ?? "")
    .replace(/^#HttpOnly_/, "")
    .replace(/^\./, "")
    .toLowerCase();
  return normalized === "claude.ai" || normalized.endsWith(".claude.ai");
}

function normalizeCookie(cookie) {
  if (!cookie?.name || typeof cookie.value !== "string") {
    throw new RecoveryError("Cookie file contains an invalid Cookie record", {
      status: "unsupported",
      code: "COOKIE_FILE_FORMAT_INVALID",
    });
  }
  if (!validClaudeDomain(cookie.domain)) {
    throw new RecoveryError("Cookie file contains a non-claude.ai domain", {
      status: "unsupported",
      code: "COOKIE_FILE_DOMAIN_REJECTED",
    });
  }
  return {
    name: String(cookie.name),
    value: cookie.value,
    domain: String(cookie.domain),
    path: String(cookie.path ?? "/"),
    secure: Boolean(cookie.secure),
  };
}

function parseNetscapeJar(text) {
  const cookies = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || (line.startsWith("#") && !line.startsWith("#HttpOnly_"))) {
      continue;
    }
    const fields = rawLine.split("\t");
    if (fields.length < 7) {
      throw new RecoveryError("Invalid Netscape Cookie jar row", {
        status: "unsupported",
        code: "COOKIE_FILE_FORMAT_INVALID",
      });
    }
    cookies.push(
      normalizeCookie({
        domain: fields[0],
        path: fields[2],
        secure: fields[3]?.toUpperCase() === "TRUE",
        name: fields[5],
        value: fields.slice(6).join("\t"),
      }),
    );
  }
  return cookies;
}

function parseCookieFile(text) {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new RecoveryError("Cookie file is empty", {
      status: "unauthenticated",
      code: "COOKIE_FILE_EMPTY",
    });
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let value;
    try {
      value = JSON.parse(trimmed);
    } catch (error) {
      throw new RecoveryError("Cookie JSON is invalid", {
        status: "unsupported",
        code: "COOKIE_FILE_FORMAT_INVALID",
        cause: error,
      });
    }
    const rows = Array.isArray(value) ? value : value.cookies;
    if (!Array.isArray(rows)) {
      throw new RecoveryError("Cookie JSON must contain a cookies array", {
        status: "unsupported",
        code: "COOKIE_FILE_FORMAT_INVALID",
      });
    }
    return rows.map(normalizeCookie);
  }
  return parseNetscapeJar(text);
}

export class CookieFileAuthProvider extends AuthProvider {
  constructor(options = {}) {
    super({
      id: "cookie-file",
      kind: "cookie-file",
      state: options.path ? "available" : "needsAuthorization",
      capabilities: ["netscape-cookie-jar", "scoped-json-cookie-file"],
      experimental: false,
    });
    this.path = options.path ? resolve(options.path) : null;
    this.deleteAfterUse = Boolean(options.deleteAfterUse);
  }

  async authorize(options = {}) {
    if (!this.path) {
      throw new RecoveryError("Cookie-file provider needs a filesystem path", {
        status: "needsInput",
        code: "COOKIE_FILE_PATH_REQUIRED",
        diagnostics: { required: ["cookieFile"] },
      });
    }
    const fileStat = await lstat(this.path);
    if (!fileStat.isFile()) {
      throw new RecoveryError("Cookie-file path is not a regular file", {
        status: "unsupported",
        code: "COOKIE_FILE_NOT_REGULAR",
      });
    }
    const permissionsRestrictive =
      process.platform === "win32" || (fileStat.mode & 0o077) === 0;
    const cookies = parseCookieFile(await readFile(this.path, "utf8"));
    return createClaudeSession({
      cookies,
      userAgent: options.userAgent ?? "ClaudeRecoverer/0.2",
      timeoutMs: options.timeoutMs,
      provider: {
        ...this.describe(),
        state: "authenticated",
        permissionsRestrictive,
      },
      cleanup: async ({ successfulUse }) => {
        if (this.deleteAfterUse && successfulUse) await unlink(this.path);
      },
    });
  }
}

export const cookieFileFormats = Object.freeze({
  netscape: "Netscape HTTP Cookie File",
  json: {
    cookies: [
      {
        domain: ".claude.ai",
        path: "/",
        secure: true,
        name: "cookie-name",
        value: "cookie-value",
      },
    ],
  },
});
