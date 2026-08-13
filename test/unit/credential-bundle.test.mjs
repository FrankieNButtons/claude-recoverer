import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createCredentialFile,
  deleteCredentialFile,
  readCredentialFile,
} from "../../src/auth/credential-bundle.mjs";

const cookies = [{
  domain: "claude.ai", path: "/", secure: true,
  name: "synthetic", value: "synthetic-private-value",
}];
const userAgent = { value: "Mozilla/5.0 Synthetic", source: "custom", browser: null, version: null };

test("credential files are private, expire, and delete only after kind/schema validation", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-credential-test-"));
  try {
    const credential = await createCredentialFile({
      directory: temporary, cookies, userAgent, ttlMs: 60000, now: () => 1000,
    });
    if (process.platform !== "win32") {
      assert.equal((await stat(credential.path)).mode & 0o777, 0o600);
    }
    const loaded = await readCredentialFile(credential.path, { now: () => 2000 });
    assert.equal(loaded.userAgent.value, userAgent.value);
    await assert.rejects(
      readCredentialFile(credential.path, { now: () => 62000 }),
      (error) => error.code === "COOKIE_CREDENTIAL_EXPIRED",
    );
    await deleteCredentialFile(credential.path);
    await assert.rejects(readFile(credential.path));

    const unrelated = join(temporary, "unrelated.json");
    await writeFile(unrelated, "{}\n", { mode: 0o600 });
    await assert.rejects(
      deleteCredentialFile(unrelated),
      (error) => error.code === "COOKIE_CREDENTIAL_DELETE_REJECTED",
    );
    assert.equal(await readFile(unrelated, "utf8"), "{}\n");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
