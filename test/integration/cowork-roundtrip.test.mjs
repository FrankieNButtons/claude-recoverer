import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

function run(args) {
  const result = spawnSync(
    process.execPath,
    ["bin/claude-recoverer.mjs", ...args],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

test("Cowork package exports, imports, and remains idempotent", async () => {
  const temporary = await mkdtemp(
    join(tmpdir(), "claude-recoverer-roundtrip-"),
  );
  const fixture = join(process.cwd(), "testdata", "sanitized", "cowork");
  const source = join(temporary, "source");
  const bundle = join(temporary, "bundle");
  const legacyBundle = join(temporary, "legacy-bundle");
  const zip = join(temporary, "bundle.zip");
  const target = join(temporary, "target");
  const projects = join(temporary, "projects");
  const sourceProject = join(temporary, "source-project");
  const templateId = "local_99999999-9999-4999-8999-999999999999";
  try {
    await cp(fixture, source, { recursive: true });
    const sourceSpaces = JSON.parse(
      await readFile(join(source, "spaces.json"), "utf8"),
    );
    sourceSpaces.spaces[0].description = "Synthetic description";
    sourceSpaces.spaces[0].instructions = "Synthetic instructions";
    sourceSpaces.spaces[0].folders = [{ path: sourceProject }];
    await writeFile(
      join(source, "spaces.json"),
      `${JSON.stringify(sourceSpaces, null, 2)}\n`,
    );
    const memoryRoot = join(
      source,
      "spaces",
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      "memory",
    );
    await mkdir(memoryRoot, { recursive: true });
    await writeFile(
      join(memoryRoot, "project_memory.md"),
      "Synthetic native memory.\n",
    );
    await mkdir(sourceProject, { recursive: true });
    await writeFile(join(sourceProject, "working.txt"), "Synthetic working file.\n");
    const exported = run([
      "cowork",
      "export",
      "--bundle-dir",
      bundle,
      "--cowork-root",
      source,
      "--projects",
      "all",
      "--conversations",
      "none",
      "--project-files",
      "safe",
    ]);
    assert.equal(exported.complete, true);
    assert.equal(exported.statistics.sessions, 1);
    assert.equal(exported.statistics.sessionAssets, 2);
    await assert.rejects(access(join(bundle, "tools")));
    const manifest = JSON.parse(
      await readFile(join(bundle, "manifest.json"), "utf8"),
    );
    assert.equal(manifest.capabilities.dataOnlyPackage, true);
    assert.equal(manifest.capabilities.runtimeIncluded, false);
    assert.equal(manifest.statistics.projectStateFiles, 1);
    assert.equal(manifest.statistics.projectFiles, 1);
    assert.equal(
      manifest.projects[0].spaceMetadata.instructions,
      "Synthetic instructions",
    );
    await cp(bundle, legacyBundle, { recursive: true });
    const legacyManifest = JSON.parse(
      await readFile(join(legacyBundle, "manifest.json"), "utf8"),
    );
    delete legacyManifest.capabilities;
    delete legacyManifest.statistics.projectStateFiles;
    for (const project of legacyManifest.projects) {
      delete project.spaceMetadata;
      delete project.internalState;
    }
    await writeFile(
      join(legacyBundle, "manifest.json"),
      `${JSON.stringify(legacyManifest, null, 2)}\n`,
    );
    assert.equal(
      run(["cowork", "validate", "--package", legacyBundle]).ok,
      true,
    );

    const validated = run([
      "cowork",
      "validate",
      "--package",
      bundle,
    ]);
    assert.equal(validated.ok, true);

    const packed = run([
      "cowork",
      "pack",
      "--bundle-dir",
      bundle,
      "--zip-out",
      zip,
    ]);
    assert.equal(packed.ok, true);
    assert.match(packed.sha256, /^[0-9a-f]{64}$/);
    const zipValidated = run([
      "cowork",
      "validate",
      "--package",
      zip,
    ]);
    assert.equal(zipValidated.ok, true);

    await mkdir(join(target, templateId, ".claude"), { recursive: true });
    await mkdir(projects, { recursive: true });
    await writeFile(join(target, "spaces.json"), '{"spaces":[]}\n');
    await writeFile(
      join(target, `${templateId}.json`),
      `${JSON.stringify({
        sessionId: templateId,
        cliSessionId: "12121212-1212-4212-8212-121212121212",
        title: "Template",
        createdAt: 1,
        lastActivityAt: 1,
      })}\n`,
    );
    await writeFile(
      join(target, templateId, ".claude", ".claude.json"),
      "{}\n",
    );

    const imported = run([
      "cowork",
      "import",
      "--package",
      zip,
      "--cowork-root",
      target,
      "--project-root",
      projects,
      "--projects",
      "all",
      "--conversations",
      "none",
    ]);
    assert.equal(imported.importedSessions, 1);
    assert.equal(imported.existingSessions, 0);

    const repeated = run([
      "cowork",
      "import",
      "--package",
      zip,
      "--cowork-root",
      target,
      "--project-root",
      projects,
      "--projects",
      "all",
      "--conversations",
      "none",
    ]);
    assert.equal(repeated.importedSessions, 0);
    assert.equal(repeated.existingSessions, 1);

    const spaces = JSON.parse(await readFile(join(target, "spaces.json"), "utf8"));
    assert.equal(spaces.spaces.length, 1);
    assert.equal(spaces.spaces[0].name, "Synthetic Project");
    assert.equal(spaces.spaces[0].description, "Synthetic description");
    assert.equal(spaces.spaces[0].instructions, "Synthetic instructions");
    assert.equal(
      await readFile(
        join(
          target,
          "spaces",
          spaces.spaces[0].id,
          "memory",
          "project_memory.md",
        ),
        "utf8",
      ),
      "Synthetic native memory.\n",
    );
    assert.equal(
      await readFile(
        join(projects, "Synthetic Project", "working.txt"),
        "utf8",
      ),
      "Synthetic working file.\n",
    );

    const conflictTarget = join(temporary, "conflict-target");
    const conflictProjects = join(temporary, "conflict-projects");
    await mkdir(join(conflictTarget, templateId, ".claude"), {
      recursive: true,
    });
    await mkdir(join(conflictProjects, "Synthetic Project"), {
      recursive: true,
    });
    await writeFile(join(conflictTarget, "spaces.json"), '{"spaces":[]}\n');
    await writeFile(
      join(conflictTarget, `${templateId}.json`),
      `${JSON.stringify({
        sessionId: templateId,
        cliSessionId: "12121212-1212-4212-8212-121212121212",
        title: "Template",
        createdAt: 1,
        lastActivityAt: 1,
      })}\n`,
    );
    await writeFile(
      join(conflictTarget, templateId, ".claude", ".claude.json"),
      "{}\n",
    );
    await writeFile(
      join(conflictProjects, "Synthetic Project", "working.txt"),
      "Conflicting user file.\n",
    );
    const conflict = spawnSync(
      process.execPath,
      [
        "bin/claude-recoverer.mjs",
        "cowork",
        "import",
        "--package",
        zip,
        "--cowork-root",
        conflictTarget,
        "--project-root",
        conflictProjects,
        "--projects",
        "all",
        "--conversations",
        "none",
      ],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    assert.notEqual(conflict.status, 0);
    assert.deepEqual(
      JSON.parse(await readFile(join(conflictTarget, "spaces.json"), "utf8")),
      { spaces: [] },
    );
    assert.equal(
      await readFile(
        join(conflictProjects, "Synthetic Project", "working.txt"),
        "utf8",
      ),
      "Conflicting user file.\n",
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
