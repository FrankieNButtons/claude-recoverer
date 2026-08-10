import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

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
