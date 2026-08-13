import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { packDirectory } from "../../src/packages/archive.mjs";

const organizationId = "11111111-1111-4111-8111-111111111111";

async function fixture(temporary) {
  const root = join(temporary, "ordinary-renamed-export");
  await mkdir(join(root, "projects"), { recursive: true });
  await writeFile(join(root, "projects", ".keep"), "");
  await writeFile(join(root, "conversations.json"), "[]\n");
  const zip = join(temporary, `data-${organizationId}-export.zip`);
  await packDirectory(root, zip);
  return zip;
}

test("doctor and offline account prepare consume an official ZIP directly", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-zip-cli-"));
  try {
    const zip = await fixture(temporary);
    const doctor = spawnSync(process.execPath, [
      "bin/claude-recoverer.mjs", "doctor", "--workflow", "account", "--export-zip", zip,
    ], { cwd: process.cwd(), encoding: "utf8" });
    assert.equal(doctor.status, 0, doctor.stderr);
    const doctorReport = JSON.parse(doctor.stdout);
    assert.equal(doctorReport.checks.account.exportSource.type, "zip");

    const destinationParent = join(temporary, "packages");
    await mkdir(destinationParent);
    const prepared = spawnSync(process.execPath, [
      "bin/claude-recoverer.mjs", "account", "prepare",
      "--export-zip", zip,
      "--destination-parent", destinationParent,
      "--membership-policy", "offline",
      "--acknowledge-incomplete-offline",
    ], { cwd: process.cwd(), encoding: "utf8" });
    assert.equal(prepared.status, 0, prepared.stderr);
    const destinations = await readdir(destinationParent);
    assert.equal(destinations.length, 1);
    const bundleDir = join(destinationParent, destinations[0]);
    const manifest = JSON.parse(await readFile(join(bundleDir, "manifest.json")));
    assert.equal(manifest.organizationId, organizationId);
    const validated = spawnSync(process.execPath, [
      "bin/claude-recoverer.mjs", "account", "validate", "--package", bundleDir,
    ], { cwd: process.cwd(), encoding: "utf8" });
    assert.equal(validated.status, 0, validated.stderr);
    assert.equal(JSON.parse(validated.stdout).ok, true);

    const second = spawnSync(process.execPath, [
      "bin/claude-recoverer.mjs", "account", "prepare",
      "--export-zip", zip,
      "--destination-parent", destinationParent,
      "--membership-policy", "offline",
      "--acknowledge-incomplete-offline",
    ], { cwd: process.cwd(), encoding: "utf8" });
    assert.equal(second.status, 0, second.stderr);
    assert.equal((await readdir(destinationParent)).length, 2);

    const invalidParent = spawnSync(process.execPath, [
      "bin/claude-recoverer.mjs", "account", "prepare",
      "--export-zip", zip,
      "--destination-parent", join(temporary, "does-not-exist"),
      "--membership-policy", "offline",
      "--acknowledge-incomplete-offline",
    ], { cwd: process.cwd(), encoding: "utf8" });
    assert.equal(invalidParent.status, 3);
    assert.equal(JSON.parse(invalidParent.stderr).code, "PACKAGE_DESTINATION_PARENT_INVALID");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
