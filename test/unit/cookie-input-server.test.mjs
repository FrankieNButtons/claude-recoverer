import assert from "node:assert/strict";
import { test } from "node:test";
import { startCookieInputServer, SECURITY_HEADERS } from "../../src/auth/cookie-input-server.mjs";

function connection(local) {
  const parsed = new URL(local.url);
  return {
    endpoint: `${parsed.origin}/submit`,
    token: parsed.hash.slice(1),
    headers: {
      "Content-Type": "application/json",
      "Origin": parsed.origin,
      "X-Claude-Recoverer-Token": parsed.hash.slice(1),
    },
  };
}

test("Cookie input loopback validates origin/token, permits correction, and rejects replay", async () => {
  let attempts = 0;
  const local = await startCookieInputServer({
    timeoutMs: 2000,
    verify: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("Synthetic verification failure");
      return { state: "authenticated", organizations: [] };
    },
  });
  assert.equal(local.host, "127.0.0.1");
  assert.equal(new URL(local.url).search, "");
  const request = connection(local);
  const body = JSON.stringify({ cookies: "name=value==" });
  const wrongOrigin = await fetch(request.endpoint, {
    method: "POST", headers: { ...request.headers, Origin: "http://localhost" }, body,
  });
  assert.equal(wrongOrigin.status, 403);
  assert.equal((await wrongOrigin.json()).code, "COOKIE_INPUT_ORIGIN_MISMATCH");
  const opaqueOrigin = await fetch(request.endpoint, {
    method: "POST", headers: { ...request.headers, Origin: "null" }, body,
  });
  assert.equal(opaqueOrigin.status, 403);
  assert.equal((await opaqueOrigin.json()).code, "COOKIE_INPUT_ORIGIN_OPAQUE");
  const missingOriginHeaders = { ...request.headers };
  delete missingOriginHeaders.Origin;
  const missingOrigin = await fetch(request.endpoint, {
    method: "POST", headers: missingOriginHeaders, body,
  });
  assert.equal(missingOrigin.status, 403);
  assert.equal((await missingOrigin.json()).code, "COOKIE_INPUT_ORIGIN_MISSING");
  const first = await fetch(request.endpoint, {
    method: "POST", headers: { ...request.headers, Origin: "http://127.0.0.1" }, body,
  });
  assert.equal(first.status, 400);
  const second = await fetch(request.endpoint, { method: "POST", headers: request.headers, body });
  assert.equal(second.status, 200);
  const replay = await fetch(request.endpoint, { method: "POST", headers: request.headers, body });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).code, "COOKIE_INPUT_TOKEN_CONSUMED");
  const submitted = await local.submission;
  assert.equal(submitted.cookies[0].value, "value==");
  assert.equal(attempts, 2);
  await Promise.race([
    local.close(),
    new Promise((_, reject) => setTimeout(
      () => reject(new Error("Cookie input server did not close")),
      1000,
    )),
  ]);
});

test("Cookie input page has strict local headers and no external resources", async () => {
  const local = await startCookieInputServer({ timeoutMs: 2000, verify: async () => ({}) });
  try {
    const response = await fetch(new URL(local.url).origin);
    const html = await response.text();
    assert.equal(response.headers.get("cache-control"), SECURITY_HEADERS["Cache-Control"]);
    assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.match(response.headers.get("content-security-policy"), /connect-src 'self'/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.doesNotMatch(html, /<(?:img|link|script)[^>]+(?:src|href)=['"]https?:/i);
    assert.match(html, /<svg class="logo"[^>]+aria-label="ClaudeRecoverer"/);
    assert.match(html, /Secure local credential input/);
    assert.match(html, /Nothing entered here is written to logs/);
    assert.match(html, /@media\(max-width:580px\)/);
    assert.match(html, /aria-label="Chrome"/);
    assert.match(html, /aria-label="Edge"/);
    assert.match(html, /aria-label="Safari"/);
  } finally {
    await local.close();
  }
});

test("Cookie input enforces request size and timeout", async () => {
  const local = await startCookieInputServer({ bodyLimit: 32, timeoutMs: 2000, verify: async () => ({}) });
  const request = connection(local);
  try {
    const response = await fetch(request.endpoint, {
      method: "POST", headers: request.headers,
      body: JSON.stringify({ cookies: "name=".padEnd(80, "x") }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "COOKIE_INPUT_TOO_LARGE");
  } finally {
    await local.close();
  }

  const expiring = await startCookieInputServer({ timeoutMs: 20, verify: async () => ({}) });
  await assert.rejects(expiring.submission, (error) => error.code === "COOKIE_INPUT_TIMEOUT");
});
