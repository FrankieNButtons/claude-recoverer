import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCookieText } from "../../src/auth/cookie-parser.mjs";

test("unified Cookie parser accepts supported formats and preserves equals signs", () => {
  const header = parseCookieText("Cookie: first=value==; second=two");
  assert.deepEqual(header.map(({ name, value, domain }) => ({ name, value, domain })), [
    { name: "first", value: "value==", domain: "claude.ai" },
    { name: "second", value: "two", domain: "claude.ai" },
  ]);
  const json = parseCookieText(JSON.stringify({ cookies: [{
    domain: ".claude.ai", path: "/", name: "json", value: "value",
  }] }));
  assert.equal(json[0].name, "json");
  const array = parseCookieText(JSON.stringify([{
    domain: "claude.ai", path: "/x", name: "array", value: "value",
  }]));
  assert.equal(array[0].path, "/x");
  const netscape = parseCookieText(
    "# Netscape HTTP Cookie File\n#HttpOnly_.claude.ai\tTRUE\t/\tTRUE\t0\tnetscape\tvalue==\n",
  );
  assert.equal(netscape[0].domain, ".claude.ai");
  assert.equal(netscape[0].value, "value==");
});

test("unified Cookie parser rejects unsafe and ambiguous inputs without echoing secrets", () => {
  const secret = "synthetic-private-value";
  const cases = [
    ["same=1; same=2", "COOKIE_INPUT_DUPLICATE"],
    [`Set-Cookie: name=${secret}`, "COOKIE_INPUT_SET_COOKIE_REJECTED"],
    [`GET / HTTP/1.1\nCookie: name=${secret}`, "COOKIE_INPUT_HTTP_REQUEST_REJECTED"],
    [`name=${secret}\u0000`, "COOKIE_INPUT_CONTROL_CHARACTER"],
    ["", "COOKIE_INPUT_EMPTY"],
  ];
  for (const [input, code] of cases) {
    assert.throws(
      () => parseCookieText(input),
      (error) => error.code === code && !error.message.includes(secret),
    );
  }
  assert.throws(
    () => parseCookieText("a=".padEnd(64, "x"), { maxBytes: 8 }),
    (error) => error.code === "COOKIE_INPUT_TOO_LARGE",
  );
  assert.throws(
    () => parseCookieText(JSON.stringify({ cookies: [
      { domain: "claude.ai", path: "/", name: "same", value: "1" },
      { domain: "claude.ai", path: "/", name: "same", value: "2" },
    ] })),
    (error) => error.code === "COOKIE_INPUT_DUPLICATE",
  );
});
