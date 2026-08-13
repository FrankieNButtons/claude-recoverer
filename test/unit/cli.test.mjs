import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

function run(args) {
  return spawnSync(
    process.execPath,
    ["bin/claude-recoverer.mjs", ...args],
    { cwd: process.cwd(), encoding: "utf8" },
  );
}

test("CLI version and help use stable structured output", () => {
  const version = run(["--version", "--json"]);
  assert.equal(version.status, 0, version.stderr);
  assert.deepEqual(JSON.parse(version.stdout), {
    status: "ok",
    name: "claude-recoverer",
    version: "0.2.2",
    node: process.version,
  });
  const help = run(["--help", "--json"]);
  assert.equal(help.status, 0, help.stderr);
  const report = JSON.parse(help.stdout);
  assert.equal(report.status, "ok");
  assert.equal(report.commands.auth.includes("authentication"), true);
  assert.equal(report.commands.selfTest.includes("unsupported"), true);
});

test("account help exposes the explicit offline acknowledgement guard", () => {
  const result = run(["account", "--help"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /--acknowledge-incomplete-offline/);
  assert.match(result.stdout, /Required for offline account inventory\/prepare/);
});

test("live Cowork self-test is explicitly unsupported", () => {
  const result = run([
    "self-test",
    "--mode",
    "live-canary",
    "--json",
  ]);
  assert.equal(result.status, 5);
  const report = JSON.parse(result.stderr);
  assert.equal(report.status, "unsupported");
  assert.equal(report.code, "SELF_TEST_LIVE_CANARY_UNIMPLEMENTED");
});
