import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
    const conversationsPath = join(exportDir, "conversations.json");
    const conversations = JSON.parse(await readFile(conversationsPath, "utf8"));
    const resources = conversations[0].chat_messages[1].content[0].content;
    resources.push(
      {
        type: "local_resource",
        uuid: "44444444-4444-4444-8444-444444444445",
        file_path: "/mnt/user-data/outputs/synthetic-report.docx",
      },
      {
        type: "local_resource",
        uuid: "44444444-4444-4444-8444-444444444446",
        file_path: "/mnt/user-data/outputs/synthetic-report.docx",
      },
    );
    await writeFile(conversationsPath, `${JSON.stringify(conversations, null, 2)}\n`);
    const prepared = run([
      "account",
      "prepare",
      "--export-dir",
      exportDir,
      "--bundle-dir",
      bundleDir,
      "--membership-policy",
      "offline",
      "--acknowledge-incomplete-offline",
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
    assert.deepEqual(manifest.outputs, {
      total: 3,
      downloaded: 0,
      reconstructed: 0,
      blocked: 3,
      missing: 0,
      failed: 0,
      unavailable: 3,
    });
    assert.deepEqual(manifest.outputTasks, {
      resourceReferences: 3,
      downloadTasks: 0,
      downloadedTasks: 0,
      sharedPathGroups: 1,
      ambiguousResourceReferences: 3,
      legacyResourceReferences: 0,
    });
    const progressLines = prepared.stdout
      .split("\n")
      .filter((line) => line.includes('"phase":"prepare"'));
    assert.equal(progressLines.length, 1);
    assert.match(progressLines[0], /"mode":"offline"/);
    assert.doesNotMatch(prepared.stdout, /"phase":"download"/);
    const downloads = JSON.parse(
      await readFile(join(bundleDir, "reports", "downloads.json"), "utf8"),
    );
    assert.equal(downloads.total, 0);
    assert.equal(downloads.downloaded, 0);
    assert.deepEqual(downloads.failed, []);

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
      "--acknowledge-incomplete-offline",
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

test("offline account workflows require explicit incomplete-data acknowledgement", () => {
  const exportDir = join(
    process.cwd(),
    "testdata",
    "sanitized",
    "account-export",
  );
  for (const command of ["inventory", "prepare"]) {
    const args = [
      "account",
      command,
      "--organization-id",
      organizationId,
      "--export-dir",
      exportDir,
      "--membership-policy",
      "offline",
    ];
    if (command === "prepare") {
      args.push("--bundle-dir", "/synthetic/not-created");
    }
    args.push("--json");
    const result = run(args);
    assert.equal(result.status, 3, result.stderr || result.stdout);
    const report = JSON.parse(result.stderr);
    assert.equal(report.code, "OFFLINE_INCOMPLETE_ACKNOWLEDGEMENT_REQUIRED");
  }
});

test("renamed extraction retains the original ZIP name as Organization evidence", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-zip-evidence-"));
  const exportDir = join(temporary, "ordinary-extracted-name");
  const exportZip = join(temporary, `data-${organizationId}-synthetic.zip`);
  const bundleDir = join(temporary, "package");
  try {
    await cp(
      join(process.cwd(), "testdata", "sanitized", "account-export"),
      exportDir,
      { recursive: true },
    );
    await writeFile(exportZip, "synthetic ZIP-name evidence only\n");
    const prepared = run([
      "account",
      "prepare",
      "--export-dir",
      exportDir,
      "--export-zip",
      exportZip,
      "--bundle-dir",
      bundleDir,
      "--membership-policy",
      "offline",
      "--acknowledge-incomplete-offline",
      "--projects",
      "all",
      "--conversations",
      "all",
      "--json",
    ]);
    assert.equal(prepared.status, 0, prepared.stderr || prepared.stdout);
    const manifest = JSON.parse(
      await readFile(join(bundleDir, "manifest.json"), "utf8"),
    );
    assert.equal(manifest.organizationId, organizationId);
    assert.equal(manifest.organizationSource, "export-directory");
    assert.equal(manifest.sourceExportDirectoryName, "ordinary-extracted-name");
    assert.equal(
      manifest.sourceExportArchiveName,
      `data-${organizationId}-synthetic.zip`,
    );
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
