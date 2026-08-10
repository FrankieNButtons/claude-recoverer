import { access, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { RecoveryError } from "../core/errors.mjs";

const marker = "claude-recoverer-selftest";

export class CleanupJournal {
  constructor(root) {
    this.root = resolve(root);
    this.path = join(this.root, "cleanup-journal.json");
  }

  async initialize() {
    const temporaryRoot = `${resolve(tmpdir())}${sep}`;
    if (
      !this.root.startsWith(temporaryRoot) ||
      !basename(this.root).startsWith("claude-recoverer-selftest-")
    ) {
      throw new RecoveryError("Unsafe self-test cleanup root", {
        status: "cleanupIncomplete",
        code: "SELF_TEST_CLEANUP_ROOT_UNSAFE",
      });
    }
    await writeFile(
      this.path,
      `${JSON.stringify({
        schemaVersion: 1,
        marker,
        root: this.root,
        createdPaths: [this.root],
        modifiedFiles: [],
        createdEntityIds: [],
        backups: [],
        preStateHashes: {},
      }, null, 2)}\n`,
      { mode: 0o600 },
    );
  }

  async cleanup() {
    try {
      const journal = JSON.parse(await readFile(this.path, "utf8"));
      if (journal.marker !== marker || resolve(journal.root) !== this.root) {
        throw new Error("Cleanup journal marker mismatch");
      }
      await rm(this.root, { recursive: true, force: true });
      try {
        await access(this.root);
        throw new Error("Self-test root remains after cleanup");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    } catch (error) {
      throw new RecoveryError("Self-test cleanup was incomplete", {
        status: "cleanupIncomplete",
        code: "SELF_TEST_CLEANUP_INCOMPLETE",
        cause: error,
        diagnostics: { journalPath: this.path },
      });
    }
  }
}
