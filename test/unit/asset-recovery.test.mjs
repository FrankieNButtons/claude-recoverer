import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recoverRemoteAsset } from "../../src/assets/recovery.mjs";

test("remote asset recovery validates, hashes, and atomically writes", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-asset-"));
  const destination = join(temporary, "synthetic.docx");
  const bytes = Buffer.from("504b030414000000", "hex");
  const session = {
    async requestBytes() {
      return {
        bytes,
        status: 200,
        headers: new Headers({ "content-type": "application/octet-stream" }),
      };
    },
  };
  try {
    const result = await recoverRemoteAsset(session, {
      url: "https://claude.ai/synthetic",
      referer: "https://claude.ai/",
      fileName: "synthetic.docx",
      destination,
    });
    assert.equal(result.signature, "zip");
    assert.equal(result.bytes, bytes.length);
    assert.match(result.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(await readFile(destination), bytes);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
