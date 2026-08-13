import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_COOKIE_INPUT_LIMIT, parseCookieText } from "./cookie-parser.mjs";
import { RecoveryError } from "../core/errors.mjs";

export const COOKIE_CREDENTIAL_KIND = "claude-recoverer-cookie-credential";

function credentialRoot(options = {}) {
  if (options.directory) return resolve(options.directory);
  if (process.platform === "win32") {
    return join(process.env.LOCALAPPDATA ?? tmpdir(), "ClaudeRecoverer", "credentials");
  }
  return join(tmpdir(), `claude-recoverer-credentials-${process.getuid?.() ?? "user"}`);
}

export function validateCredential(value, options = {}) {
  if (
    !value ||
    value.schemaVersion !== 1 ||
    value.kind !== COOKIE_CREDENTIAL_KIND ||
    value.origin !== "https://claude.ai" ||
    !Array.isArray(value.cookies) ||
    typeof value.expiresAt !== "string"
  ) {
    throw new RecoveryError("Credential file format is invalid", {
      status: "unsupported",
      code: "COOKIE_CREDENTIAL_INVALID",
    });
  }
  const expiresAt = Date.parse(value.expiresAt);
  if (!Number.isFinite(expiresAt)) {
    throw new RecoveryError("Credential expiry is invalid", {
      status: "unsupported",
      code: "COOKIE_CREDENTIAL_INVALID",
    });
  }
  if (expiresAt <= (options.now ?? Date.now)()) {
    throw new RecoveryError("Cookie credential has expired", {
      status: "needsAuthorization",
      code: "COOKIE_CREDENTIAL_EXPIRED",
      diagnostics: { expiresAt: value.expiresAt },
    });
  }
  const cookies = parseCookieText(JSON.stringify(value.cookies));
  if (
    !value.userAgent?.value ||
    !["custom", "selected-browser", "auto", "fallback"].includes(value.userAgent.source) ||
    /[\u0000-\u001f\u007f]/.test(value.userAgent.value)
  ) {
    throw new RecoveryError("Credential User-Agent is invalid", {
      status: "unsupported",
      code: "COOKIE_CREDENTIAL_INVALID",
    });
  }
  return { ...value, cookies };
}

export async function readCredentialFile(path, options = {}) {
  let value;
  try {
    if ((await stat(resolve(path))).size > DEFAULT_COOKIE_INPUT_LIMIT) {
      throw new Error("credential-size-limit");
    }
    value = JSON.parse(await readFile(resolve(path), "utf8"));
  } catch (error) {
    throw new RecoveryError("Credential file could not be read", {
      status: "needsInput",
      code: "COOKIE_CREDENTIAL_INVALID",
      cause: error,
    });
  }
  return validateCredential(value, options);
}

export async function createCredentialFile(options) {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? 30 * 60 * 1000;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 60000 || ttlMs > 24 * 60 * 60 * 1000) {
    throw new RecoveryError("Credential TTL is invalid", {
      status: "needsInput",
      code: "COOKIE_CREDENTIAL_TTL_INVALID",
    });
  }
  const createdAt = new Date(now()).toISOString();
  const expiresAt = new Date(now() + ttlMs).toISOString();
  const value = {
    schemaVersion: 1,
    kind: COOKIE_CREDENTIAL_KIND,
    createdAt,
    expiresAt,
    origin: "https://claude.ai",
    userAgent: options.userAgent,
    cookies: parseCookieText(JSON.stringify(options.cookies)),
  };
  const directory = credentialRoot(options);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await import("node:fs/promises").then(({ chmod }) => chmod(directory, 0o700));
  const path = join(directory, `credential-${randomUUID()}.json`);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  return { path, expiresAt, value };
}

export async function deleteCredentialFile(path) {
  const target = resolve(path);
  const details = await lstat(target);
  if (!details.isFile()) {
    throw new RecoveryError("Credential path is not a regular file", {
      status: "unsupported",
      code: "COOKIE_CREDENTIAL_DELETE_REJECTED",
    });
  }
  let value;
  try {
    value = JSON.parse(await readFile(target, "utf8"));
  } catch {
    value = null;
  }
  if (value?.schemaVersion !== 1 || value?.kind !== COOKIE_CREDENTIAL_KIND) {
    throw new RecoveryError("Refusing to delete an unverified credential file", {
      status: "unsupported",
      code: "COOKIE_CREDENTIAL_DELETE_REJECTED",
    });
  }
  await unlink(target);
  return { deleted: true, directory: dirname(target) };
}
