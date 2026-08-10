import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { discoverNativeProjectRoot } from "../../libexec/cowork-paths.mjs";

test("Project root is inferred from native Spaces instead of restored Spaces", async () => {
  const temporary = await mkdtemp(
    join(tmpdir(), "claude-recoverer-project-root-"),
  );
  const nativeRoot = join(temporary, "native-projects");
  const oldRecoveryRoot = join(temporary, "Claude Projects");
  try {
    await writeFile(
      join(temporary, "spaces.json"),
      `${JSON.stringify({
        spaces: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            name: "Native A",
            folders: [{ path: join(nativeRoot, "Native A") }],
            updatedAt: 2,
          },
          {
            id: "22222222-2222-4222-8222-222222222222",
            name: "Native B",
            folders: [{ path: join(nativeRoot, "Native B") }],
            updatedAt: 3,
          },
          {
            id: "33333333-3333-5333-8333-333333333333",
            name: "Recovered",
            folders: [{ path: join(oldRecoveryRoot, "Recovered") }],
            updatedAt: 4,
          },
        ],
      }, null, 2)}\n`,
    );
    assert.equal(discoverNativeProjectRoot(temporary), nativeRoot);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
