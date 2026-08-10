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

const projectId = "33333333-3333-4333-8333-333333333333";
const organizationId = "11111111-1111-4111-8111-111111111111";
const spaceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function run(args) {
  const result = spawnSync(
    process.execPath,
    ["bin/claude-recoverer.mjs", ...args],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test("Project context captures, plans, applies, backs up, and verifies", async () => {
  const temporary = await mkdtemp(
    join(tmpdir(), "claude-recoverer-project-context-"),
  );
  const sourceExportDir = join(
    process.cwd(),
    "testdata",
    "sanitized",
    "account-export",
  );
  const exportDir = join(
    temporary,
    `data-${organizationId}-synthetic`,
  );
  const context = join(temporary, "context", projectId);
  const coworkRoot = join(temporary, "cowork");
  const projectRoot = join(temporary, "project-root");
  const spacesJson = join(coworkRoot, "spaces.json");
  const backupDir = join(temporary, "backup");
  const memoryDir = join(coworkRoot, "spaces", spaceId, "memory");
  const knowledgePath = join(projectRoot, "synthetic-knowledge.md");

  try {
    await cp(sourceExportDir, exportDir, { recursive: true });
    const captured = run([
      "project",
      "context-capture",
      "--export-dir",
      exportDir,
      "--project-id",
      projectId,
      "--out-dir",
      context,
      "--offline",
    ]);
    assert.equal(captured.ok, true);
    assert.equal(captured.organizationId, organizationId);
    assert.equal(captured.organizationSource, "export-directory");
    assert.equal(captured.projectName, "Synthetic Project");
    assert.equal(captured.memoryPresent, true);
    assert.equal(captured.instructionsPresent, true);
    assert.equal(captured.exportDocs, 1);
    assert.equal(captured.downloadedFiles, 0);
    assert.equal(captured.online, false);

    const manifest = JSON.parse(
      await readFile(join(context, "manifest.json"), "utf8"),
    );
    assert.equal(manifest.bundleType, "claude-project-context");
    assert.equal(manifest.docs.length, 1);
    assert.equal(JSON.stringify(manifest).includes("sessionKey"), false);

    const validated = run([
      "project",
      "context-validate",
      "--package",
      context,
    ]);
    assert.equal(validated.ok, true);

    await mkdir(memoryDir, { recursive: true });
    await mkdir(projectRoot, { recursive: true });
    await writeFile(join(memoryDir, "MEMORY.md"), "old memory index\n");
    await writeFile(join(memoryDir, "project_memory.md"), "old memory\n");
    await writeFile(knowledgePath, "old knowledge\n");
    await writeFile(
      spacesJson,
      `${JSON.stringify({
        spaces: [
          {
            id: spaceId,
            name: "Synthetic Project",
            description: "Old description",
            instructions: "Old instructions",
            folders: [{ path: projectRoot }],
            projects: [],
            links: [],
            origin: "user",
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      }, null, 2)}\n`,
    );

    const beforePlanSpaces = await readFile(spacesJson, "utf8");
    const beforePlanKnowledge = await readFile(knowledgePath, "utf8");
    const planned = run([
      "project",
      "context-plan",
      "--package",
      context,
      "--spaces-json",
      spacesJson,
    ]);
    assert.equal(planned.ok, true);
    assert.equal(planned.mode, "plan");
    assert.equal(planned.projectCount, 1);
    assert.equal(planned.fileCount, 1);
    assert.equal(planned.reportPath, null);
    assert.equal(await readFile(spacesJson, "utf8"), beforePlanSpaces);
    assert.equal(await readFile(knowledgePath, "utf8"), beforePlanKnowledge);

    const applied = run([
      "project",
      "context-apply",
      "--package",
      context,
      "--spaces-json",
      spacesJson,
      "--backup-dir",
      backupDir,
    ]);
    assert.equal(applied.ok, true);
    assert.equal(applied.mode, "apply");
    assert.equal(applied.projectCount, 1);
    assert.equal(await exists(join(backupDir, "spaces.json.before")), true);
    assert.equal(
      await exists(
        join(
          backupDir,
          "projects",
          `${spaceId}__Synthetic Project`,
          "project-files-before",
          "synthetic-knowledge.md",
        ),
      ),
      true,
    );

    const spaces = JSON.parse(await readFile(spacesJson, "utf8"));
    assert.equal(
      spaces.spaces[0].description,
      "Synthetic fixture without user data.",
    );
    assert.equal(
      spaces.spaces[0].instructions,
      "Use synthetic instructions and only synthetic data.",
    );
    assert.match(
      await readFile(join(memoryDir, "project_memory.md"), "utf8"),
      /Synthetic Project memory for offline integration tests\./,
    );
    assert.match(
      await readFile(knowledgePath, "utf8"),
      /sanitized Project document fixture/,
    );

    const verified = run([
      "project",
      "context-verify",
      "--package",
      context,
      "--spaces-json",
      spacesJson,
    ]);
    assert.equal(verified.ok, true);
    assert.equal(verified.projects, 1);
    assert.equal(verified.files, 1);

    const accountPackage = join(temporary, "account-package");
    const accountProject = join(accountPackage, "projects", projectId);
    const embeddedContext = join(accountProject, "context");
    const importCowork = join(temporary, "import-cowork");
    const importedProjects = join(temporary, "imported-projects");
    const importBackup = join(temporary, "account-import-backup");
    const templateId = "local_99999999-9999-4999-8999-999999999999";
    const importedSpaceId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    await mkdir(accountProject, { recursive: true });
    await cp(context, embeddedContext, { recursive: true });
    const embeddedManifest = JSON.parse(
      await readFile(join(embeddedContext, "manifest.json"), "utf8"),
    );
    embeddedManifest.complete = true;
    embeddedManifest.online = {
      complete: true,
      cookiesStored: false,
      project: { filesCount: 0 },
      docs: [],
      files: [],
      unresolvedDocs: [],
      unresolvedFiles: [],
    };
    await writeFile(
      join(embeddedContext, "manifest.json"),
      `${JSON.stringify(embeddedManifest, null, 2)}\n`,
    );
    await writeFile(
      join(accountProject, "manifest.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        bundleType: "claude-project-recovery",
        sourceProjectUuid: projectId,
        projectName: "Synthetic Project",
        conversationCount: 0,
        conversationUuids: [],
        statistics: {
          messages: 0,
          thinking: 0,
          toolUse: 0,
          toolResult: 0,
          uploads: 0,
          outputs: 0,
        },
        outputDownloadsComplete: true,
        failedOutputs: [],
        projectContext: {
          bundlePath: "context",
          complete: true,
        },
      }, null, 2)}\n`,
    );
    await writeFile(
      join(accountProject, "project.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        sourceProjectUuid: projectId,
        name: "Synthetic Project",
        description: "Synthetic fixture without user data.",
        promptTemplate: "Use synthetic instructions and only synthetic data.",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:01:00.000Z",
        docs: [],
      }, null, 2)}\n`,
    );
    await writeFile(
      join(accountProject, "cowork-mapping.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        sourceProjectUuid: projectId,
        localSpaceId: importedSpaceId,
        sessions: {},
      }, null, 2)}\n`,
    );
    await writeFile(
      join(accountPackage, "manifest.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        bundleType: "claude-account-recovery",
        organizationId,
        capabilities: {
          projectContext: "embedded-v1",
          offlineImport: true,
        },
        statistics: {
          conversations: 0,
          messages: 0,
          thinking: 0,
          toolUse: 0,
          toolResult: 0,
          uploads: 0,
          outputs: 0,
        },
        activeRecoveryComplete: true,
        outputDownloadsComplete: true,
        projectContextsComplete: true,
        membershipEvidence: "authenticated-project-conversations-endpoints",
        projects: [
          {
            sourceProjectUuid: projectId,
            name: "Synthetic Project",
            bundlePath: `projects/${projectId}`,
            contextPath: `projects/${projectId}/context`,
            contextComplete: true,
            contextStatistics: {
              exportDocuments: 1,
              binaryKnowledgeFiles: 0,
              unresolvedKnowledgeFiles: 0,
            },
            conversationUuids: [],
            outputDownloadsComplete: true,
          },
        ],
        standalone: [],
      }, null, 2)}\n`,
    );

    const accountValidated = run([
      "account",
      "validate",
      "--package",
      accountPackage,
    ]);
    assert.equal(accountValidated.ok, true);
    assert.equal(accountValidated.complete, true);
    assert.equal(accountValidated.projectContextCount, 1);
    assert.equal(accountValidated.projectContextsComplete, true);
    const accountListed = run([
      "account",
      "list",
      "--package",
      accountPackage,
    ]);
    assert.equal(accountListed.projects[0].contextIncluded, true);
    assert.equal(accountListed.projects[0].contextComplete, true);

    await mkdir(join(importCowork, templateId, ".claude"), {
      recursive: true,
    });
    await mkdir(importedProjects, { recursive: true });
    await writeFile(join(importCowork, "spaces.json"), '{"spaces":[]}\n');
    await writeFile(
      join(importCowork, `${templateId}.json`),
      `${JSON.stringify({
        sessionId: templateId,
        cliSessionId: "12121212-1212-4212-8212-121212121212",
        title: "Template",
        createdAt: 1,
        lastActivityAt: 1,
      })}\n`,
    );
    await writeFile(
      join(importCowork, templateId, ".claude", ".claude.json"),
      "{}\n",
    );

    const accountImported = run([
      "account",
      "import",
      "--package",
      accountPackage,
      "--projects",
      "all",
      "--conversations",
      "none",
      "--cowork-root",
      importCowork,
      "--project-root",
      importedProjects,
      "--template-session-id",
      templateId,
      "--import-backup-dir",
      importBackup,
    ]);
    assert.equal(accountImported.ok, true);
    assert.equal(accountImported.importedProjects, 1);
    assert.equal(accountImported.restoredProjectContexts, 1);
    assert.equal(accountImported.projectContextVerification.ok, true);
    assert.equal(accountImported.importBackupDir, importBackup);
    assert.equal(
      await exists(
        join(
          importCowork,
          "spaces",
          importedSpaceId,
          "memory",
          "project_memory.md",
        ),
      ),
      true,
    );
    assert.match(
      await readFile(
        join(importedProjects, "Synthetic Project", "synthetic-knowledge.md"),
        "utf8",
      ),
      /sanitized Project document fixture/,
    );

    const accountRepeated = run([
      "account",
      "import",
      "--package",
      accountPackage,
      "--projects",
      "all",
      "--conversations",
      "none",
      "--cowork-root",
      importCowork,
      "--project-root",
      importedProjects,
      "--template-session-id",
      templateId,
      "--import-backup-dir",
      importBackup,
    ]);
    assert.equal(accountRepeated.ok, true);
    assert.equal(accountRepeated.existingProjects, 1);
    assert.equal(accountRepeated.existingProjectContexts, 1);
    assert.equal(accountRepeated.importBackupDir, null);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
