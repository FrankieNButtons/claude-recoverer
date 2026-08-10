import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  outputFetchKey,
  validateOutputAssets,
} from "../../src/packages/output-validation.mjs";

function conversation(asset, suffix = "one") {
  return {
    sourceConversationUuid: `synthetic-${suffix}`,
    outputs: [{
      uuid: `output-${suffix}`,
      fileName: `${suffix}.txt`,
      asset,
    }],
  };
}

for (const scopeLabel of ["Project", "standalone", "unclassified"]) {
  test(`${scopeLabel} missing output is structurally valid but incomplete`, async () => {
    const temporary = await mkdtemp(join(tmpdir(), "claude-output-missing-"));
    try {
      const result = await validateOutputAssets({
        bundleRoot: temporary,
        conversations: [conversation({ status: "missing", relativePath: null })],
        scopeLabel,
      });
      assert.equal(result.ok, true);
      assert.equal(result.complete, false);
      assert.equal(result.outputs.total, 1);
      assert.equal(result.outputs.missing, 1);
      assert.equal(result.outputs.unavailable, 1);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
}

test("downloaded asset with a missing referenced file is structurally invalid", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-output-absent-"));
  try {
    const result = await validateOutputAssets({
      bundleRoot: temporary,
      conversations: [conversation({
        status: "downloaded",
        relativePath: "assets/absent.txt",
        sha256: "0".repeat(64),
      })],
    });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /referenced file is missing/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("all declared incomplete terminal statuses remain structurally valid", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-output-terminals-"));
  try {
    const result = await validateOutputAssets({
      bundleRoot: temporary,
      conversations: [{
        sourceConversationUuid: "synthetic-terminals",
        outputs: [
          { fileName: "blocked.txt", asset: { status: "blocked", relativePath: null } },
          { fileName: "missing.txt", asset: { status: "missing", relativePath: null } },
          { fileName: "failed.txt", asset: { status: "failed", relativePath: null } },
          { fileName: "unavailable.txt", asset: { status: "unavailable", relativePath: null } },
        ],
      }],
    });
    assert.equal(result.ok, true);
    assert.equal(result.complete, false);
    assert.deepEqual(result.outputs, {
      total: 4,
      downloaded: 0,
      reconstructed: 0,
      blocked: 1,
      missing: 1,
      failed: 2,
      unavailable: 4,
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("available asset status requires a relativePath", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-output-relative-"));
  try {
    for (const status of ["downloaded", "reconstructed"]) {
      const result = await validateOutputAssets({
        bundleRoot: temporary,
        conversations: [conversation({ status, relativePath: null }, status)],
      });
      assert.equal(result.ok, false);
      assert.match(result.errors.join("\n"), /has no relativePath/);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("reconstructed asset completes recovery but never original outputs", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-output-reconstructed-"));
  try {
    const bytes = Buffer.from("synthetic reconstructed output\n");
    await mkdir(join(temporary, "assets"), { recursive: true });
    await writeFile(join(temporary, "assets", "one.txt"), bytes);
    const result = await validateOutputAssets({
      bundleRoot: temporary,
      conversations: [conversation({
        status: "reconstructed",
        relativePath: "assets/one.txt",
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      })],
    });
    assert.equal(result.ok, true);
    assert.equal(result.recoveryOutputsComplete, true);
    assert.equal(result.originalOutputsComplete, false);
    assert.equal(result.outputDownloadsComplete, false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("one path and one UUID have exact output provenance", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-output-exact-"));
  const conversationUuid = "11111111-1111-4111-8111-111111111111";
  const outputUuid = "22222222-2222-4222-8222-222222222222";
  const remotePath = "/mnt/user-data/outputs/exact.txt";
  try {
    const bytes = Buffer.from("synthetic exact output\n");
    await mkdir(join(temporary, "assets"), { recursive: true });
    await writeFile(join(temporary, "assets", "exact.txt"), bytes);
    const result = await validateOutputAssets({
      bundleRoot: temporary,
      conversations: [{
        sourceConversationUuid: conversationUuid,
        outputs: [{
          uuid: outputUuid,
          remotePath,
          fileName: "exact.txt",
          asset: {
            status: "downloaded",
            relativePath: "assets/exact.txt",
            bytes: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
            provenance: {
              schemaVersion: 1,
              fetchKey: outputFetchKey(conversationUuid, remotePath),
              remotePath,
              resourceUuids: [outputUuid],
              pathSharing: "single-resource",
              identity: "identity-exact",
              fetchAttempted: true,
            },
          },
        }],
      }],
    });
    assert.equal(result.ok, true);
    assert.equal(result.originalOutputsComplete, true);
    assert.deepEqual(result.outputTasks, {
      resourceReferences: 1,
      downloadTasks: 1,
      downloadedTasks: 1,
      sharedPathGroups: 0,
      ambiguousResourceReferences: 0,
      legacyResourceReferences: 0,
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("one path and three UUIDs share one successful ambiguous fetch", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-output-shared-"));
  const conversationUuid = "11111111-1111-4111-8111-111111111111";
  const remotePath = "/mnt/user-data/outputs/shared.txt";
  const resourceUuids = [
    "22222222-2222-4222-8222-222222222221",
    "22222222-2222-4222-8222-222222222222",
    "22222222-2222-4222-8222-222222222223",
  ];
  try {
    const bytes = Buffer.from("synthetic shared output\n");
    await mkdir(join(temporary, "assets"), { recursive: true });
    await writeFile(join(temporary, "assets", "shared.txt"), bytes);
    const provenance = {
      schemaVersion: 1,
      fetchKey: outputFetchKey(conversationUuid, remotePath),
      remotePath,
      resourceUuids,
      pathSharing: "shared-path",
      identity: "identity-ambiguous",
      fetchAttempted: true,
    };
    const result = await validateOutputAssets({
      bundleRoot: temporary,
      conversations: [{
        sourceConversationUuid: conversationUuid,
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
      }],
    });
    assert.equal(result.ok, true);
    assert.equal(result.recoveryOutputsComplete, true);
    assert.equal(result.originalOutputsComplete, false);
    assert.deepEqual(result.outputTasks, {
      resourceReferences: 3,
      downloadTasks: 1,
      downloadedTasks: 1,
      sharedPathGroups: 1,
      ambiguousResourceReferences: 3,
      legacyResourceReferences: 0,
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("shared-path HTTP 404 is one missing task for three resource references", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-output-shared-404-"));
  const conversationUuid = "11111111-1111-4111-8111-111111111111";
  const remotePath = "/mnt/user-data/outputs/shared-missing.txt";
  const resourceUuids = [
    "22222222-2222-4222-8222-222222222221",
    "22222222-2222-4222-8222-222222222222",
    "22222222-2222-4222-8222-222222222223",
  ];
  try {
    const provenance = {
      schemaVersion: 1,
      fetchKey: outputFetchKey(conversationUuid, remotePath),
      remotePath,
      resourceUuids,
      pathSharing: "shared-path",
      identity: "identity-ambiguous",
      fetchAttempted: true,
    };
    const result = await validateOutputAssets({
      bundleRoot: temporary,
      conversations: [{
        sourceConversationUuid: conversationUuid,
        outputs: resourceUuids.map((uuid) => ({
          uuid,
          remotePath,
          fileName: "shared-missing.txt",
          asset: {
            status: "failed",
            relativePath: null,
            httpStatus: 404,
            error: "Synthetic HTTP 404",
            provenance,
          },
        })),
      }],
    });
    assert.equal(result.ok, true);
    assert.equal(result.outputs.missing, 3);
    assert.equal(result.outputTasks.downloadTasks, 1);
    assert.equal(result.outputTasks.downloadedTasks, 0);
    assert.equal(result.outputTasks.sharedPathGroups, 1);
    assert.equal(result.outputTasks.ambiguousResourceReferences, 3);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("legacy downloaded assets remain compatible without provenance", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-output-legacy-"));
  try {
    const bytes = Buffer.from("synthetic legacy output\n");
    await mkdir(join(temporary, "assets"), { recursive: true });
    await writeFile(join(temporary, "assets", "legacy.txt"), bytes);
    const result = await validateOutputAssets({
      bundleRoot: temporary,
      conversations: [conversation({
        status: "downloaded",
        relativePath: "assets/legacy.txt",
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }, "legacy")],
    });
    assert.equal(result.ok, true);
    assert.equal(result.originalOutputsComplete, true);
    assert.equal(result.outputTasks.legacyResourceReferences, 1);
    assert.equal(result.outputTasks.downloadTasks, 0);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("path traversal, hash mismatch, and malformed status are rejected", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-output-integrity-"));
  try {
    const bytes = Buffer.from("synthetic\n");
    await writeFile(join(temporary, "inside.txt"), bytes);
    const cases = [
      conversation({
        status: "downloaded",
        relativePath: "../outside.txt",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }, "traversal"),
      conversation({
        status: "downloaded",
        relativePath: "inside.txt",
        sha256: "f".repeat(64),
      }, "hash"),
      conversation({ status: "invented", relativePath: null }, "status"),
    ];
    const result = await validateOutputAssets({
      bundleRoot: temporary,
      conversations: cases,
    });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /escapes package/);
    assert.match(result.errors.join("\n"), /SHA-256 mismatch/);
    assert.match(result.errors.join("\n"), /unsupported or malformed asset status/);
    assert.equal(result.outputs.total, 3);
    assert.equal(
      result.outputs.total,
      result.outputs.downloaded +
        result.outputs.reconstructed +
        result.outputs.blocked +
        result.outputs.missing +
        result.outputs.failed,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
