import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { selectManifestItems } from "../../libexec/account-recovery-v1.mjs";

const organizationId = "11111111-1111-4111-8111-111111111111";

function run(args) {
  return spawnSync(process.execPath, ["bin/claude-recoverer.mjs", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
}

test("offline prepare needs no AuthProvider and produces a valid incomplete package", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-offline-"));
  const exportDir = join(temporary, `data-${organizationId}-synthetic`);
  const bundleDir = join(temporary, "package");
  try {
    await cp(
      join(process.cwd(), "testdata", "sanitized", "account-export"),
      exportDir,
      { recursive: true },
    );
    const prepared = run([
      "account",
      "prepare",
      "--export-dir",
      exportDir,
      "--bundle-dir",
      bundleDir,
      "--membership-policy",
      "offline",
      "--projects",
      "all",
      "--conversations",
      "all",
      "--json",
    ]);
    assert.equal(prepared.status, 0, prepared.stderr || prepared.stdout);
    assert.doesNotMatch(prepared.stdout, /AUTH_PROVIDER_SELECTION_REQUIRED/);

    const manifest = JSON.parse(
      await readFile(join(bundleDir, "manifest.json"), "utf8"),
    );
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.membershipStatus, "offline");
    assert.equal(manifest.membershipComplete, false);
    assert.equal(manifest.complete, false);
    assert.equal(typeof manifest.membershipEvidence, "object");
    assert.equal(manifest.standalone.length, 0);
    assert.equal(manifest.unclassifiedConversations.length, 1);
    assert.match(
      manifest.unclassifiedConversations[0].bundlePath,
      /^unclassified\//,
    );

    const validated = run([
      "account",
      "validate",
      "--package",
      bundleDir,
      "--json",
    ]);
    assert.equal(validated.status, 0, validated.stderr || validated.stdout);
    const report = JSON.parse(validated.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.complete, false);
    assert.equal(report.unclassifiedConversationCount, 1);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("projects none stores zero Project membership scope and no Project bundle", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-none-"));
  const exportDir = join(temporary, `data-${organizationId}-synthetic`);
  const bundleDir = join(temporary, "package");
  try {
    await cp(
      join(process.cwd(), "testdata", "sanitized", "account-export"),
      exportDir,
      { recursive: true },
    );
    const prepared = run([
      "account",
      "prepare",
      "--export-dir",
      exportDir,
      "--bundle-dir",
      bundleDir,
      "--membership-policy",
      "offline",
      "--projects",
      "none",
      "--conversations",
      "all",
      "--json",
    ]);
    assert.equal(prepared.status, 0, prepared.stderr || prepared.stdout);
    const manifest = JSON.parse(
      await readFile(join(bundleDir, "manifest.json"), "utf8"),
    );
    assert.deepEqual(manifest.membershipEvidence.requestedProjectIds, []);
    assert.equal(manifest.membershipEvidence.accountWide, false);
    assert.deepEqual(manifest.projects, []);
    assert.equal(manifest.standalone.length, 0);
    assert.equal(manifest.unclassifiedConversations.length, 1);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the account importer never selects unknown membership as standalone", () => {
  const items = [
    {
      sourceConversationUuid: "22222222-2222-4222-8222-222222222222",
      title: "Synthetic confirmed",
      classification: "confirmed-standalone",
    },
    {
      sourceConversationUuid: "44444444-4444-4444-8444-444444444444",
      title: "Synthetic unknown",
      classification: "unclassified",
    },
  ];
  assert.deepEqual(
    selectManifestItems("all", items, "conversation").map(
      (item) => item.classification,
    ),
    ["confirmed-standalone"],
  );
  assert.throws(
    () => selectManifestItems("Synthetic unknown", items, "conversation"),
    /Unknown conversation selector/,
  );
});
