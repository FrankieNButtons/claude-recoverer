import { lstat, readFile, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { AuthProvider } from "../contracts.mjs";
import { createClaudeSession } from "../claude-session.mjs";
import { RecoveryError } from "../../core/errors.mjs";
import { DEFAULT_COOKIE_INPUT_LIMIT, parseCookieText } from "../cookie-parser.mjs";
import {
  COOKIE_CREDENTIAL_KIND,
  deleteCredentialFile,
  readCredentialFile,
} from "../credential-bundle.mjs";
import { resolveUserAgent } from "../user-agent.mjs";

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
    this.deleteCredentialAfterUse = Boolean(options.deleteCredentialAfterUse);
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
    if (fileStat.size > DEFAULT_COOKIE_INPUT_LIMIT) {
      throw new RecoveryError("Cookie file exceeds the size limit", {
        status: "unsupported",
        code: "COOKIE_INPUT_TOO_LARGE",
      });
    }
    const permissionsRestrictive =
      process.platform === "win32" || (fileStat.mode & 0o077) === 0;
    const raw = await readFile(this.path, "utf8");
    let parsedJson = null;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      // Non-JSON formats are handled by the unified parser.
    }
    const credential = parsedJson?.kind === COOKIE_CREDENTIAL_KIND
      ? await readCredentialFile(this.path)
      : null;
    const cookies = credential?.cookies ?? parseCookieText(raw);
    const userAgent = await resolveUserAgent({
      userAgent: options.userAgent,
      userAgentBrowser: options.userAgentBrowser,
      credentialUserAgent: credential?.userAgent,
    });
    return createClaudeSession({
      cookies,
      userAgent: userAgent.value,
      timeoutMs: options.timeoutMs,
      provider: {
        ...this.describe(),
        state: "authenticated",
        permissionsRestrictive,
      },
      cleanup: async ({ successfulUse }) => {
        if (!successfulUse) return;
        if (credential && this.deleteCredentialAfterUse) {
          await deleteCredentialFile(this.path);
        } else if (!credential && this.deleteAfterUse) {
          await unlink(this.path);
        }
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
