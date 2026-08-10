import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CookieFileAuthProvider } from "../../src/auth/providers/cookie-file.mjs";
import { chromiumBrowserDefinitions } from "../../src/auth/providers/chromium-profile.mjs";
import { sanitizeUrl } from "../../src/core/errors.mjs";
import { createWebSocket } from "../../src/auth/websocket.mjs";

test("Cookie-file provider keeps values private and deletes only when authorized", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-auth-"));
  const cookiePath = join(temporary, "cookies.json");
  const secretValue = "synthetic-secret-value";
  try {
    await writeFile(
      cookiePath,
      `${JSON.stringify({
        cookies: [{
          domain: ".claude.ai",
          path: "/",
          secure: true,
          name: "synthetic-session",
          value: secretValue,
        }],
      })}\n`,
      { mode: 0o600 },
    );
    const provider = new CookieFileAuthProvider({
      path: cookiePath,
      deleteAfterUse: true,
    });
    const session = await provider.authorize();
    assert.equal(JSON.stringify(session).includes(secretValue), false);
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response("ok", { status: 200 });
      await session.requestBytes("https://claude.ai/api/organizations");
    } finally {
      globalThis.fetch = originalFetch;
      await session.close();
    }
    await assert.rejects(readFile(cookiePath));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("Cookie-file provider rejects unrelated domains", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-auth-"));
  const cookiePath = join(temporary, "cookies.json");
  try {
    await writeFile(
      cookiePath,
      JSON.stringify({
        cookies: [{
          domain: ".example.com",
          path: "/",
          name: "unrelated",
          value: "synthetic",
        }],
      }),
      { mode: 0o600 },
    );
    const provider = new CookieFileAuthProvider({ path: cookiePath });
    await assert.rejects(
      provider.authorize(),
      (error) => error.code === "COOKIE_FILE_DOMAIN_REJECTED",
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("auth verify requires explicit provider selection", () => {
  const result = spawnSync(
    process.execPath,
    ["bin/claude-recoverer.mjs", "auth", "verify", "--json"],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.equal(result.status, 4);
  const report = JSON.parse(result.stderr);
  assert.equal(report.status, "needsAuthorization");
  assert.equal(report.code, "AUTH_PROVIDER_SELECTION_REQUIRED");
});

test("browser capability declarations are limited to tested Chromium families", () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    const definitions = chromiumBrowserDefinitions({
      platform,
      home: "/synthetic-home",
      localAppData: "/synthetic-local-app-data",
      programFiles: "/synthetic-program-files",
      programFilesX86: "/synthetic-program-files-x86",
    });
    assert.deepEqual(
      definitions.map((item) => item.id),
      ["chrome", "edge", "brave", "chromium"],
    );
    assert.equal(
      definitions.some((item) => /firefox|safari/i.test(item.name)),
      false,
    );
  }
});

test("signed URLs and authentication headers are sanitized", () => {
  assert.equal(
    sanitizeUrl("https://claude.ai/file?token=secret&signature=private#x"),
    "https://claude.ai/file",
  );
  assert.equal(
    sanitizeUrl("Cookie: sessionKey=private"),
    "Cookie: [redacted]",
  );
});

test("Node 20 WebSocket fallback rejects non-local CDP targets", () => {
  const original = globalThis.WebSocket;
  try {
    globalThis.WebSocket = undefined;
    assert.throws(
      () => createWebSocket("ws://example.com/devtools/page/synthetic"),
      (error) => error.code === "CDP_WEBSOCKET_NOT_LOCAL",
    );
  } finally {
    globalThis.WebSocket = original;
  }
});
