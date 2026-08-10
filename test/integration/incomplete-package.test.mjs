import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { outputFetchKey } from "../../src/packages/output-validation.mjs";

const organizationId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const projectConversationId = "33333333-3333-4333-8333-333333333333";
const standaloneId = "44444444-4444-4444-8444-444444444444";
const unclassifiedId = "55555555-5555-4555-8555-555555555555";

function run(args) {
  return spawnSync(process.execPath, ["bin/claude-recoverer.mjs", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

function missingConversation(id, title, options = {}) {
  const outputUuid = `${id}-output`;
  const remotePath = `/mnt/user-data/outputs/${id}.txt`;
  const asset = options.offline
    ? {
        status: "blocked",
        relativePath: null,
        errorCode: "OFFLINE_RECOVERY_NOT_ATTEMPTED",
        provenance: {
          schemaVersion: 1,
          fetchKey: outputFetchKey(id, remotePath),
          remotePath,
          resourceUuids: [outputUuid],
          pathSharing: "single-resource",
          identity: "identity-exact",
          fetchAttempted: false,
        },
      }
    : {
        status: "failed",
        relativePath: null,
        httpStatus: 404,
        error: "Synthetic HTTP 404",
      };
  return {
    schemaVersion: 1,
    sourceConversationUuid: id,
    title,
    summary: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:01:00.000Z",
    project: {
      sourceProjectUuid: options.projectId ?? null,
      status: options.classification ?? "confirmed",
      evidence: "synthetic-fixture",
    },
    messages: options.messages ?? [],
    outputs: [{
      uuid: outputUuid,
      remotePath,
      fileName: "missing.txt",
      asset,
    }],
  };
}

async function createIncompletePackage(root, options = {}) {
  const projectRoot = join(root, "projects", projectId);
  const standaloneRoot = join(root, "standalone", standaloneId);
  const unclassifiedRoot = join(root, "unclassified", unclassifiedId);
  const projectConversation = missingConversation(
    projectConversationId,
    "Synthetic Project conversation",
    { projectId, offline: options.offline },
  );
  const standaloneConversation = missingConversation(
    standaloneId,
    "Synthetic standalone",
    {
      classification: "confirmed-standalone",
      messages: options.standaloneMessages ?? [],
      offline: options.offline,
    },
  );
  const unclassifiedConversation = missingConversation(
    unclassifiedId,
    "Synthetic unclassified",
    { classification: "unclassified", offline: options.offline },
  );
  await writeJson(join(projectRoot, "manifest.json"), {
    schemaVersion: 1,
    bundleType: "claude-project-recovery",
    sourceProjectUuid: projectId,
    projectName: "Synthetic Project",
    conversationCount: 1,
    conversationUuids: [projectConversationId],
    statistics: { outputs: 1 },
    outputDownloadsComplete: false,
    failedOutputs: [],
  });
  await writeJson(
    join(projectRoot, "conversations", projectConversationId, "conversation.json"),
    projectConversation,
  );
  await writeJson(join(standaloneRoot, "conversation.json"), standaloneConversation);
  await writeJson(join(standaloneRoot, "cowork-mapping.json"), {
    schemaVersion: 1,
    sourceConversationUuid: standaloneId,
    localSessionId: "local_66666666-6666-4666-8666-666666666666",
    cliSessionId: "77777777-7777-4777-8777-777777777777",
    processName: "synthetic-restored",
  });
  await writeJson(join(unclassifiedRoot, "conversation.json"), unclassifiedConversation);
  await writeJson(join(root, "manifest.json"), {
    schemaVersion: 1,
    bundleType: "claude-account-recovery",
    organizationId,
    capabilities: { projectContext: "embedded-v1", dataOnlyPackage: true },
    statistics: { conversations: 3, outputs: 3 },
    membershipStatus: "complete",
    membershipComplete: true,
    projects: [{
      sourceProjectUuid: projectId,
      name: "Synthetic Project",
      bundlePath: `projects/${projectId}`,
      conversationUuids: [projectConversationId],
      outputDownloadsComplete: false,
      contextPath: null,
      contextComplete: false,
    }],
    standalone: [{
      sourceConversationUuid: standaloneId,
      title: "Synthetic standalone",
      classification: "confirmed-standalone",
      bundlePath: `standalone/${standaloneId}`,
      outputDownloadsComplete: false,
    }],
    unclassifiedConversations: [{
      sourceConversationUuid: unclassifiedId,
      title: "Synthetic unclassified",
      classification: "unclassified",
      bundlePath: `unclassified/${unclassifiedId}`,
      outputDownloadsComplete: false,
    }],
  });
}

test("incomplete Project, standalone, unclassified, and context remain valid and packable", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-incomplete-package-"));
  const bundle = join(temporary, "bundle");
  const zip = join(temporary, "archive.zip");
  try {
    await createIncompletePackage(bundle);
    const validated = run(["account", "validate", "--package", bundle, "--json"]);
    assert.equal(validated.status, 0, validated.stderr || validated.stdout);
    const report = JSON.parse(validated.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.complete, false);
    assert.equal(report.activeComplete, false);
    assert.equal(report.originalOutputsComplete, false);
    assert.equal(report.recoveryOutputsComplete, false);
    assert.equal(report.projectContextsComplete, false);
    assert.deepEqual(report.outputs, {
      total: 3,
      downloaded: 0,
      reconstructed: 0,
      blocked: 0,
      missing: 3,
      failed: 0,
      unavailable: 3,
    });
    assert.deepEqual(report.projectContexts, {
      projectsTotal: 1,
      projectsComplete: 0,
      projectsIncomplete: 1,
      downloaded: 0,
      missing: 1,
      failed: 0,
      blocked: 0,
    });

    const packed = run([
      "account",
      "pack",
      "--bundle-dir",
      bundle,
      "--zip-out",
      zip,
      "--json",
    ]);
    assert.equal(packed.status, 0, packed.stderr || packed.stdout);
    assert.equal(JSON.parse(packed.stdout).complete, false);
    const zipValidated = run(["account", "validate", "--package", zip, "--json"]);
    assert.equal(zipValidated.status, 0, zipValidated.stderr || zipValidated.stdout);
    assert.equal(JSON.parse(zipValidated.stdout).ok, true);

    for (const [flag, code] of [
      ["--require-complete", "PACKAGE_INCOMPLETE"],
      ["--require-original", "ORIGINAL_OUTPUTS_INCOMPLETE"],
      ["--require-project-context-complete", "PROJECT_CONTEXTS_INCOMPLETE"],
    ]) {
      const strict = run([
        "account",
        "pack",
        "--bundle-dir",
        bundle,
        "--zip-out",
        join(temporary, `${code}.zip`),
        flag,
        "--json",
      ]);
      assert.equal(strict.status, 6, strict.stdout || strict.stderr);
      assert.equal(JSON.parse(strict.stderr).code, code);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("offline blocked outputs use one rule for Project, standalone, and unclassified", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-offline-scopes-"));
  const bundle = join(temporary, "bundle");
  try {
    await createIncompletePackage(bundle, { offline: true });
    const validated = run(["account", "validate", "--package", bundle, "--json"]);
    assert.equal(validated.status, 0, validated.stderr || validated.stdout);
    const report = JSON.parse(validated.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.complete, false);
    assert.deepEqual(report.outputs, {
      total: 3,
      downloaded: 0,
      reconstructed: 0,
      blocked: 3,
      missing: 0,
      failed: 0,
      unavailable: 3,
    });
    assert.deepEqual(report.outputTasks, {
      resourceReferences: 3,
      downloadTasks: 0,
      downloadedTasks: 0,
      sharedPathGroups: 0,
      ambiguousResourceReferences: 0,
      legacyResourceReferences: 0,
    });
    for (const relativePath of [
      join("projects", projectId, "conversations", projectConversationId, "conversation.json"),
      join("standalone", standaloneId, "conversation.json"),
      join("unclassified", unclassifiedId, "conversation.json"),
    ]) {
      const conversation = JSON.parse(
        await readFile(join(bundle, relativePath), "utf8"),
      );
      assert.equal(conversation.outputs[0].asset.status, "blocked");
      assert.equal(
        conversation.outputs[0].asset.errorCode,
        "OFFLINE_RECOVERY_NOT_ATTEMPTED",
      );
      assert.equal(conversation.outputs[0].asset.provenance.fetchAttempted, false);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("shared-path provenance survives account ZIP pack and validate", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-shared-path-zip-"));
  const bundle = join(temporary, "bundle");
  const zip = join(temporary, "shared-path.zip");
  const conversationRoot = join(bundle, "standalone", standaloneId);
  const assetPath = join(conversationRoot, "assets", "shared.txt");
  const remotePath = "/mnt/user-data/outputs/shared.txt";
  const resourceUuids = [
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
  ];
  try {
    const bytes = Buffer.from("synthetic shared-path package output\n");
    await mkdir(dirname(assetPath), { recursive: true });
    await writeFile(assetPath, bytes);
    const provenance = {
      schemaVersion: 1,
      fetchKey: outputFetchKey(standaloneId, remotePath),
      remotePath,
      resourceUuids,
      pathSharing: "shared-path",
      identity: "identity-ambiguous",
      fetchAttempted: true,
    };
    await writeJson(join(conversationRoot, "conversation.json"), {
      schemaVersion: 1,
      sourceConversationUuid: standaloneId,
      title: "Synthetic shared path",
      project: {
        sourceProjectUuid: null,
        status: "confirmed-standalone",
        evidence: "synthetic-fixture",
      },
      messages: [],
      outputs: resourceUuids.map((uuid) => ({
        uuid,
        remotePath,
        fileName: "shared.txt",
        asset: {
          status: "downloaded",
          relativePath: "assets/shared.txt",
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          provenance,
        },
      })),
    });
    await writeJson(join(bundle, "manifest.json"), {
      schemaVersion: 1,
      bundleType: "claude-account-recovery",
      organizationId,
      statistics: { conversations: 1, outputs: 3 },
      membershipStatus: "complete",
      membershipComplete: true,
      projects: [],
      standalone: [{
        sourceConversationUuid: standaloneId,
        title: "Synthetic shared path",
        classification: "confirmed-standalone",
        bundlePath: `standalone/${standaloneId}`,
      }],
      unclassifiedConversations: [],
    });
    const validated = run(["account", "validate", "--package", bundle, "--json"]);
    assert.equal(validated.status, 0, validated.stderr || validated.stdout);
    const report = JSON.parse(validated.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.complete, true);
    assert.equal(report.originalOutputsComplete, false);
    assert.equal(report.recoveryOutputsComplete, true);
    assert.equal(report.outputTasks.resourceReferences, 3);
    assert.equal(report.outputTasks.downloadTasks, 1);
    assert.equal(report.outputTasks.downloadedTasks, 1);
    assert.equal(report.outputTasks.sharedPathGroups, 1);
    assert.equal(report.outputTasks.ambiguousResourceReferences, 3);

    const packed = run([
      "account",
      "pack",
      "--bundle-dir",
      bundle,
      "--zip-out",
      zip,
      "--json",
    ]);
    assert.equal(packed.status, 0, packed.stderr || packed.stdout);
    const zipValidated = run(["account", "validate", "--package", zip, "--json"]);
    assert.equal(zipValidated.status, 0, zipValidated.stderr || zipValidated.stdout);
    assert.deepEqual(
      JSON.parse(zipValidated.stdout).outputTasks,
      report.outputTasks,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("import with explicit missing-output permission never replays create_file", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-no-replay-import-"));
  const bundle = join(temporary, "bundle");
  const cowork = join(temporary, "cowork");
  const templateId = "local_88888888-8888-4888-8888-888888888888";
  try {
    await createIncompletePackage(bundle, {
      standaloneMessages: [{
        sourceMessageUuid: "99999999-9999-4999-8999-999999999999",
        sourceParentMessageUuid: null,
        role: "assistant",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        text: "",
        uploads: [],
        attachments: [],
        events: [{
          type: "tool_use",
          toolUseId: "tool-synthetic",
          name: "create_file",
          input: { path: "/mnt/user-data/outputs/should-not-exist.txt", file_text: "no replay" },
        }],
      }],
    });
    await mkdir(join(cowork, templateId, ".claude"), { recursive: true });
    await writeJson(join(cowork, "spaces.json"), { spaces: [] });
    await writeJson(join(cowork, `${templateId}.json`), {
      sessionId: templateId,
      cliSessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      title: "Template",
      createdAt: 1,
      lastActivityAt: 1,
    });
    await writeJson(join(cowork, templateId, ".claude", ".claude.json"), {});
    const imported = run([
      "account",
      "import",
      "--package",
      bundle,
      "--projects",
      "none",
      "--conversations",
      "all",
      "--allow-missing-outputs",
      "--cowork-root",
      cowork,
      "--template-session-id",
      templateId,
      "--json",
    ]);
    assert.equal(imported.status, 0, imported.stderr || imported.stdout);
    const outputPath = join(
      cowork,
      "local_66666666-6666-4666-8666-666666666666",
      "outputs",
      "should-not-exist.txt",
    );
    await assert.rejects(access(outputPath));
    for (const source of ["project-recovery-v2.mjs", "account-recovery-v1.mjs"]) {
      assert.doesNotMatch(
        await readFile(join(process.cwd(), "libexec", source), "utf8"),
        /recreateGeneratedTextFiles/,
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("incomplete package reports do not expose authentication secrets", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-incomplete-privacy-"));
  const bundle = join(temporary, "bundle");
  try {
    await createIncompletePackage(bundle);
    const result = run(["account", "validate", "--package", bundle, "--json"]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stdout, /Cookie|Authorization|sessionKey=|[?&](?:token|signature|sig)=/i);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("broken Project context manifest reference is structurally invalid", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-broken-context-"));
  const bundle = join(temporary, "bundle");
  try {
    await createIncompletePackage(bundle);
    const manifestPath = join(bundle, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.projects[0].contextPath = `projects/${projectId}/absent-context`;
    await writeJson(manifestPath, manifest);
    const result = run(["account", "validate", "--package", bundle, "--json"]);
    assert.equal(result.status, 2, result.stderr || result.stdout);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, false);
    assert.match(report.errors.join("\n"), /Project context.*referenced file is missing/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
