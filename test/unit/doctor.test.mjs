import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { diagnoseCoworkRoot } from "../../src/cowork/discovery.mjs";

test("doctor checks Cowork without opening browser state", async () => {
  const root = await mkdtemp(join(tmpdir(), "claude-recoverer-doctor-"));
  const sessionId = "local_dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  try {
    await mkdir(join(root, sessionId, ".claude"), { recursive: true });
    await writeFile(join(root, "spaces.json"), '{"spaces":[]}\n');
    await writeFile(
      join(root, `${sessionId}.json`),
      `${JSON.stringify({ sessionId, lastActivityAt: 1 })}\n`,
    );
    await writeFile(join(root, sessionId, ".claude", ".claude.json"), "{}\n");
    const result = spawnSync(
      process.execPath,
      [
        "bin/claude-recoverer.mjs",
        "doctor",
        "--workflow",
        "cowork",
        "--cowork-root",
        root,
      ],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, true);
    assert.deepEqual(report.privacy, {
      cookieDatabaseOpened: false,
      browserStarted: false,
      networkAccessed: false,
      coworkStateChanged: false,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Cowork diagnostics distinguish missing, invalid, uninitialized, and insufficient state", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-cowork-diagnostics-"));
  try {
    const missing = await diagnoseCoworkRoot({ root: join(temporary, "missing"), installations: [] });
    assert.equal(missing.code, "COWORK_INSTALLATION_NOT_FOUND");
    assert.equal(missing.nextActions.length, 7);

    const invalid = await diagnoseCoworkRoot({ root: join(temporary, "missing"), explicit: true, installations: [] });
    assert.equal(invalid.code, "COWORK_ROOT_INVALID");

    const uninitializedRoot = join(temporary, "uninitialized");
    await mkdir(uninitializedRoot);
    const uninitialized = await diagnoseCoworkRoot({ root: uninitializedRoot, explicit: true, installations: [] });
    assert.equal(uninitialized.code, "COWORK_NOT_INITIALIZED");

    const insufficientRoot = join(temporary, "insufficient");
    await mkdir(insufficientRoot);
    await writeFile(join(insufficientRoot, "spaces.json"), '{"spaces":[]}\n');
    const insufficient = await diagnoseCoworkRoot({ root: insufficientRoot, explicit: true, installations: [] });
    assert.equal(insufficient.code, "COWORK_STATE_INSUFFICIENT");

    if (process.platform !== "win32") {
      const deniedRoot = join(temporary, "denied");
      await mkdir(deniedRoot);
      await chmod(deniedRoot, 0o000);
      try {
        const denied = await diagnoseCoworkRoot({ root: deniedRoot, explicit: true, installations: [] });
        assert.equal(denied.code, "COWORK_PERMISSION_DENIED");
      } finally {
        await chmod(deniedRoot, 0o700);
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
