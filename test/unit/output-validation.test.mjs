import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateOutputAssets } from "../../src/packages/output-validation.mjs";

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
