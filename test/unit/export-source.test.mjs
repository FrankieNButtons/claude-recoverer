import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { packDirectory } from "../../src/packages/archive.mjs";
import { openExportSource, withExportSource } from "../../src/packages/export-source.mjs";

async function writeExport(root) {
  await mkdir(join(root, "projects"), { recursive: true });
  await writeFile(join(root, "projects", ".keep"), "");
  await writeFile(join(root, "conversations.json"), "[]\n");
}

test("official export ZIP opens one root, remains unchanged, and always cleans extraction", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-export-source-"));
  try {
    const root = join(temporary, "data-synthetic-export");
    await writeExport(root);
    const zip = join(temporary, "official.zip");
    await packDirectory(root, zip);
    const before = createHash("sha256").update(await readFile(zip)).digest("hex");
    let extractedRoot;
    const result = await withExportSource({ exportArchivePath: zip }, async (source) => {
      extractedRoot = source.root;
      assert.equal(source.type, "zip");
      assert.equal(JSON.parse(await readFile(join(source.root, "conversations.json"))).length, 0);
      return "ok";
    });
    assert.equal(result, "ok");
    await assert.rejects(stat(extractedRoot));
    assert.equal(createHash("sha256").update(await readFile(zip)).digest("hex"), before);

    await assert.rejects(
      withExportSource({ exportArchivePath: zip }, async (source) => {
        extractedRoot = source.root;
        throw new Error("synthetic operation failure");
      }),
      /synthetic operation failure/,
    );
    await assert.rejects(stat(extractedRoot));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("official export ZIP rejects ambiguous roots", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-export-ambiguous-"));
  try {
    const container = join(temporary, "container");
    await writeExport(join(container, "one"));
    await writeExport(join(container, "two"));
    const zip = join(temporary, "ambiguous.zip");
    await packDirectory(container, zip);
    await assert.rejects(
      openExportSource({ exportArchivePath: zip }),
      (error) => error.code === "EXPORT_ROOT_AMBIGUOUS",
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
