import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

function run(args) {
  return spawnSync(process.execPath, args, {
    cwd: process.cwd(),
    encoding: "utf8",
  });
}

test("Skill bundled runtime is self-contained and passes sandbox self-test", async () => {
  const build = run(["scripts/build-skill-runtime.mjs"]);
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const verify = run(["scripts/verify-skill-runtime.mjs"]);
  assert.equal(verify.status, 0, verify.stderr || verify.stdout);
  const report = JSON.parse(verify.stdout);
  assert.equal(report.status, "ok");
  assert.equal(report.failures.length, 0);
  const resolverPath = join("src", "claude", "organization-resolver.mjs");
  const [repositoryResolver, runtimeResolver] = await Promise.all([
    import(pathToFileURL(join(process.cwd(), resolverPath)).href),
    import(
      `${pathToFileURL(join(
        process.cwd(),
        "skills",
        "claude-recoverer",
        "runtime",
        resolverPath,
      )).href}?runtime-parity=${Date.now()}`
    ),
  ]);
  const organizationId = "11111111-1111-4111-8111-111111111111";
  const resolverInput = {
    exportPath: `/synthetic/data-${organizationId}-bundle`,
  };
  assert.deepEqual(
    await runtimeResolver.resolveOrganizationId(resolverInput),
    await repositoryResolver.resolveOrganizationId(resolverInput),
  );
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-skill-"));
  const copiedSkill = join(temporary, "claude-recoverer");
  try {
    await cp(join(process.cwd(), "skills", "claude-recoverer"), copiedSkill, {
      recursive: true,
    });
    const restrictedEnvironment = {
      PATH: dirname(process.execPath),
    };
    for (const args of [
      ["--version", "--json"],
      ["doctor", "--workflow", "account", "--json"],
      ["self-test", "--mode", "sandbox", "--json"],
    ]) {
      const result = spawnSync(
        process.execPath,
        [join(copiedSkill, "scripts", "claude-recoverer.mjs"), ...args],
        { cwd: temporary, encoding: "utf8", env: restrictedEnvironment },
      );
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.doesNotMatch(result.stdout, /repos\/ClaudeRecoverer/);
    }
    const manifest = JSON.parse(
      await readFile(
        join(copiedSkill, "runtime", "runtime-manifest.json"),
        "utf8",
      ),
    );
    assert.equal(manifest.version, "0.2.1-beta.1");
    assert.ok(manifest.files.length > 0);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
