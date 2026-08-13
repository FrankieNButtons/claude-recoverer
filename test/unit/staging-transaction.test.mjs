import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stageDirectoryTransaction } from "../../src/packages/staging-transaction.mjs";

test("failed staged prepare preserves the existing formal package", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-stage-"));
  const destination = join(temporary, "package");
  try {
    await stageDirectoryTransaction({
      destination,
      build: async (stageDir) => {
        await writeFile(join(stageDir, "manifest.json"), "{}\n");
        return {};
      },
      validate: async () => ({ ok: true }),
    });
    await writeFile(join(destination, "preserved.txt"), "original\n");

    await assert.rejects(
      stageDirectoryTransaction({
        destination,
        force: true,
        now: () => Date.parse("2026-01-02T03:04:05.000Z"),
        build: async (stageDir) => {
          await writeFile(join(stageDir, "manifest.json"), "{}\n");
          await writeFile(join(stageDir, "partial.txt"), "partial\n");
          throw new Error("Synthetic build failure");
        },
        validate: async () => ({ ok: true }),
      }),
      /Synthetic build failure/,
    );

    assert.equal(await readFile(join(destination, "preserved.txt"), "utf8"), "original\n");
    const failed = (await readdir(temporary)).find((name) =>
      name.startsWith(".package.failed-")
    );
    assert.ok(failed);
    await assert.rejects(readFile(join(temporary, failed, "manifest.json")));
    const failure = JSON.parse(
      await readFile(join(temporary, failed, "failure.json"), "utf8"),
    );
    assert.equal(failure.error.code, "RECOVERY_FAILED");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("validation failure never exposes a formal package", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-stage-"));
  const destination = join(temporary, "package");
  try {
    await assert.rejects(
      stageDirectoryTransaction({
        destination,
        build: async (stageDir) => {
          await writeFile(join(stageDir, "manifest.json"), "{}\n");
          return {};
        },
        validate: async () => ({ ok: false, errors: ["synthetic"] }),
      }),
      (error) => error.code === "PACKAGE_STAGING_VALIDATION_FAILED",
    );
    await assert.rejects(readdir(destination));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("a destination created during staging is never removed without force", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-stage-"));
  const destination = join(temporary, "package");
  try {
    await assert.rejects(
      stageDirectoryTransaction({
        destination,
        build: async (stageDir) => {
          await writeFile(join(stageDir, "manifest.json"), "{}\n");
          await mkdir(destination);
          await writeFile(join(destination, "user.txt"), "preserve\n");
          return {};
        },
        validate: async () => ({ ok: true }),
      }),
      (error) => error.code === "PACKAGE_DESTINATION_CHANGED",
    );
    assert.equal(await readFile(join(destination, "user.txt"), "utf8"), "preserve\n");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("nonempty destination diagnostics recommend a new safe path without deletion", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-stage-diagnostics-"));
  const destination = join(temporary, "package");
  try {
    await mkdir(destination);
    await writeFile(join(destination, "user.txt"), "preserve\n");
    await assert.rejects(
      stageDirectoryTransaction({
        destination,
        build: async () => ({}),
        validate: async () => ({ ok: true }),
      }),
      (error) => {
        assert.equal(error.code, "PACKAGE_DESTINATION_NOT_EMPTY");
        assert.equal(error.diagnostics.safeToDelete, false);
        assert.match(error.diagnostics.suggestedDestination, /package-/);
        assert.equal(error.diagnostics.nextActions.length, 2);
        return true;
      },
    );
    assert.equal(await readFile(join(destination, "user.txt"), "utf8"), "preserve\n");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
