import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { extractZip, packDirectory } from "../../src/packages/archive.mjs";

test("pure Node ZIP packs and extracts Unicode package paths", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-zip-"));
  const source = join(temporary, "恢复包");
  const zip = join(temporary, "package.zip");
  const extracted = join(temporary, "extracted");
  try {
    await mkdir(join(source, "nested"), { recursive: true });
    await writeFile(join(source, "manifest.json"), '{"ok":true}\n');
    await writeFile(join(source, "nested", "知识.txt"), "synthetic\n");
    const packed = await packDirectory(source, zip);
    assert.equal(packed.entries, 2);
    assert.match(packed.sha256, /^[0-9a-f]{64}$/);
    const unpacked = await extractZip(zip, extracted);
    assert.equal(unpacked.entries, 2);
    assert.equal(
      await readFile(join(extracted, "恢复包", "nested", "知识.txt"), "utf8"),
      "synthetic\n",
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
