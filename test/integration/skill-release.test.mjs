import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  readFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { extractZip } from "../../src/packages/archive.mjs";

test("Skill release ZIP contains only a self-contained public runtime", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-pack-test-"));
  const zipPath = join(temporary, "claude-recoverer-skill.zip");
  const extracted = join(temporary, "extracted");
  try {
    const result = spawnSync(
      process.execPath,
      ["scripts/package-skill.mjs", "--out", zipPath],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "ok");
    assert.equal(report.isolatedVerification, true);

    await extractZip(zipPath, extracted);
    const runtimePackage = JSON.parse(
      await readFile(
        join(
          extracted,
          "claude-recoverer",
          "runtime",
          "package.json",
        ),
        "utf8",
      ),
    );
    assert.deepEqual(runtimePackage, {
      name: "claude-recoverer-skill-runtime",
      version: "0.2.2",
      private: true,
      type: "module",
      engines: { node: ">=20" },
    });
    assert.equal(Object.hasOwn(runtimePackage, "author"), false);
    assert.equal(Object.hasOwn(runtimePackage, "repository"), false);
    assert.equal(Object.hasOwn(runtimePackage, "homepage"), false);
    assert.match(
      await readFile(`${zipPath}.sha256`, "utf8"),
      new RegExp(`^[0-9a-f]{64}  ${basename(zipPath)}\\n$`),
    );
    const before = createHash("sha256").update(await readFile(zipPath)).digest("hex");
    const repeated = spawnSync(
      process.execPath,
      ["scripts/package-skill.mjs", "--out", zipPath],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    assert.notEqual(repeated.status, 0);
    assert.match(repeated.stderr, /already exists/);
    assert.equal(
      createHash("sha256").update(await readFile(zipPath)).digest("hex"),
      before,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
