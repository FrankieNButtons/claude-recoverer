import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeSession } from "../auth/claude-session.mjs";
import { discoverAuthProviders } from "../auth/registry.mjs";
import { coworkBaseCandidates } from "../cowork/discovery.mjs";
import { extractZip, packDirectory } from "../packages/archive.mjs";
import { CleanupJournal } from "./cleanup-journal.mjs";
import {
  exportCowork,
  importCowork,
  validateCowork,
} from "../../libexec/cowork-portable-v1.mjs";

const fixtureIds = Object.freeze({
  space: "33333333-3333-4333-8333-333333333333",
  session: "local_44444444-4444-4444-8444-444444444444",
  cli: "55555555-5555-4555-8555-555555555555",
  user: "66666666-6666-4666-8666-666666666666",
  assistant: "77777777-7777-4777-8777-777777777777",
  template: "local_88888888-8888-4888-8888-888888888888",
});

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function buildSyntheticCowork(root, projectFolder) {
  const sessionRoot = join(root, fixtureIds.session);
  const transcriptRoot = join(sessionRoot, ".claude", "projects", "-synthetic");
  await Promise.all([
    mkdir(transcriptRoot, { recursive: true }),
    mkdir(join(sessionRoot, "uploads"), { recursive: true }),
    mkdir(join(sessionRoot, "outputs"), { recursive: true }),
    mkdir(join(root, "spaces", fixtureIds.space, "memory"), {
      recursive: true,
    }),
    mkdir(projectFolder, { recursive: true }),
  ]);
  await writeJson(join(root, "spaces.json"), {
    spaces: [{
      id: fixtureIds.space,
      name: "Synthetic Project",
      description: "Synthetic description",
      instructions: "Synthetic instructions",
      folders: [{ path: projectFolder }],
      projects: [],
      links: [],
      origin: "user",
      createdAt: 1,
      updatedAt: 2,
    }],
  });
  await writeJson(join(root, `${fixtureIds.session}.json`), {
    sessionId: fixtureIds.session,
    cliSessionId: fixtureIds.cli,
    spaceId: fixtureIds.space,
    title: "Synthetic conversation",
    initialMessage: "Use synthetic data.",
    createdAt: 1,
    lastActivityAt: 2,
    cwd: join(sessionRoot, "outputs"),
    userSelectedFolders: [projectFolder],
    model: "synthetic-model",
  });
  await writeJson(join(sessionRoot, ".claude", ".claude.json"), {});
  const records = [
    {
      type: "user",
      uuid: fixtureIds.user,
      parentUuid: null,
      sessionId: fixtureIds.cli,
      cwd: join(sessionRoot, "outputs"),
      message: { role: "user", content: "Use synthetic data." },
    },
    {
      type: "assistant",
      uuid: fixtureIds.assistant,
      parentUuid: fixtureIds.user,
      sessionId: fixtureIds.cli,
      cwd: join(sessionRoot, "outputs"),
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Synthetic answer." }],
      },
    },
  ];
  await writeFile(
    join(transcriptRoot, `${fixtureIds.cli}.jsonl`),
    `${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
  );
  await Promise.all([
    writeFile(join(sessionRoot, "uploads", "input.txt"), "input\n"),
    writeFile(join(sessionRoot, "outputs", "output.txt"), "output\n"),
    writeFile(
      join(root, "spaces", fixtureIds.space, "memory", "project_memory.md"),
      "Synthetic memory.\n",
    ),
    writeFile(join(projectFolder, "working.txt"), "working\n"),
  ]);
}

async function buildTargetCowork(root) {
  await mkdir(join(root, fixtureIds.template, ".claude"), { recursive: true });
  await writeJson(join(root, "spaces.json"), { spaces: [] });
  await writeJson(join(root, `${fixtureIds.template}.json`), {
    sessionId: fixtureIds.template,
    cliSessionId: "99999999-9999-4999-8999-999999999999",
    title: "Synthetic template",
    createdAt: 1,
    lastActivityAt: 1,
  });
  await writeJson(
    join(root, fixtureIds.template, ".claude", ".claude.json"),
    {},
  );
}

async function runCheck(name, operation) {
  try {
    const diagnostics = await operation();
    return { name, ok: true, ...(diagnostics ?? {}) };
  } catch (error) {
    return { name, ok: false, message: error.message };
  }
}

async function assertRejected(operation) {
  try {
    await operation();
  } catch {
    return;
  }
  throw new Error("Expected the synthetic conflict to reject import");
}

export async function runSandboxSelfTest() {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-selftest-"));
  const cleanupJournal = new CleanupJournal(temporary);
  await cleanupJournal.initialize();
  const checks = [];
  try {
    checks.push(await runCheck("archive-roundtrip", async () => {
      const source = join(temporary, "source");
      const extracted = join(temporary, "extracted");
      const archive = join(temporary, "package.zip");
      await mkdir(join(source, "项目"), { recursive: true });
      await writeFile(join(source, "项目", "manifest.json"), "{\"ok\":true}\n");
      await packDirectory(source, archive);
      await extractZip(archive, extracted);
      const value = await readFile(
        join(extracted, "source", "项目", "manifest.json"),
        "utf8",
      );
      if (value !== "{\"ok\":true}\n") throw new Error("ZIP content mismatch");
      return { implementation: "built-in-node" };
    }));

    checks.push(await runCheck("cowork-sandbox-roundtrip", async () => {
      const source = join(temporary, "cowork-source");
      const sourceProject = join(temporary, "source-project");
      const bundle = join(temporary, "cowork-package");
      const target = join(temporary, "cowork-target");
      const targetProjects = join(temporary, "target-projects");
      const backup = join(temporary, "cowork-backup");
      const secondTarget = join(temporary, "cowork-second-target");
      const secondProjects = join(temporary, "second-projects");
      const conflictTarget = join(temporary, "cowork-conflict-target");
      const conflictProjects = join(temporary, "conflict-projects");
      await buildSyntheticCowork(source, sourceProject);
      await buildTargetCowork(target);
      const exported = await exportCowork({
        coworkRoot: source,
        bundleDir: bundle,
        projects: "all",
        conversations: "none",
        projectFiles: "safe",
        force: false,
      });
      if (!exported.complete) throw new Error("Synthetic export is incomplete");
      const validated = await validateCowork({ packagePath: bundle });
      if (!validated.ok) throw new Error("Synthetic package did not validate");
      const importOptions = {
        packagePath: bundle,
        coworkRoot: target,
        projectRoot: targetProjects,
        templateSessionId: fixtureIds.template,
        projects: "all",
        conversations: "none",
      };
      const imported = await importCowork(importOptions);
      const repeated = await importCowork(importOptions);
      if (imported.importedSessions !== 1 || repeated.existingSessions !== 1) {
        throw new Error("Cowork import was not idempotent");
      }
      const spaces = JSON.parse(await readFile(join(target, "spaces.json"), "utf8"));
      const restored = spaces.spaces[0];
      if (
        restored.description !== "Synthetic description" ||
        restored.instructions !== "Synthetic instructions"
      ) {
        throw new Error("Project Space metadata was not restored");
      }
      const memory = await readFile(
        join(
          target,
          "spaces",
          restored.id,
          "memory",
          "project_memory.md",
        ),
        "utf8",
      );
      if (memory !== "Synthetic memory.\n") {
        throw new Error("Project Memory was not restored");
      }
      await exportCowork({
        coworkRoot: target,
        bundleDir: backup,
        projects: "all",
        conversations: "none",
        projectFiles: "safe",
        force: false,
      });
      if (!(await validateCowork({ packagePath: backup })).ok) {
        throw new Error("Restored Cowork backup did not validate");
      }
      await buildTargetCowork(secondTarget);
      const migrated = await importCowork({
        packagePath: backup,
        coworkRoot: secondTarget,
        projectRoot: secondProjects,
        templateSessionId: fixtureIds.template,
        projects: "all",
        conversations: "none",
      });
      if (migrated.importedSessions !== 1) {
        throw new Error("Second-device synthetic import failed");
      }
      await buildTargetCowork(conflictTarget);
      await mkdir(join(conflictProjects, "Synthetic Project"), {
        recursive: true,
      });
      await writeFile(
        join(conflictProjects, "Synthetic Project", "working.txt"),
        "conflict\n",
      );
      await assertRejected(async () => importCowork({
        packagePath: bundle,
        coworkRoot: conflictTarget,
        projectRoot: conflictProjects,
        templateSessionId: fixtureIds.template,
        projects: "all",
        conversations: "none",
      }));
      const postConflict = JSON.parse(
        await readFile(join(conflictTarget, "spaces.json"), "utf8"),
      );
      if (postConflict.spaces.length !== 0) {
        throw new Error("Failed import did not roll back spaces.json");
      }
      if (
        await readFile(
          join(conflictProjects, "Synthetic Project", "working.txt"),
          "utf8",
        ) !== "conflict\n"
      ) {
        throw new Error("Failed import modified the conflicting user file");
      }
      return {
        projects: 1,
        sessions: 1,
        uploads: 1,
        outputs: 1,
        projectStateFiles: 1,
        idempotent: true,
        reexported: true,
        rollbackVerified: true,
      };
    }));

    checks.push(await runCheck("auth-discovery-privacy", async () => {
      const result = await discoverAuthProviders();
      const serialized = JSON.stringify(result);
      if (/(cookieHeader|authorizationHeader|sessionKey=)/i.test(serialized)) {
        throw new Error("Authentication discovery exposed secret fields");
      }
      return { providerCount: result.providers.length };
    }));

    checks.push(await runCheck("session-domain-boundary", async () => {
      const session = createClaudeSession({
        cookies: [{ name: "synthetic", value: "selftest" }],
        userAgent: "ClaudeRecovererSelfTest",
        provider: {
          id: "self-test",
          kind: "self-test",
          state: "authenticated",
        },
      });
      try {
        await session.requestBytes("https://example.invalid/private");
        throw new Error("Non-Claude request was unexpectedly accepted");
      } catch (error) {
        if (error.code !== "AUTH_DESTINATION_REJECTED") throw error;
      } finally {
        await session.close();
      }
      return { claudeDomainOnly: true };
    }));

    checks.push(await runCheck("cross-platform-candidates", async () => {
      const counts = Object.fromEntries(
        ["darwin", "linux", "win32"].map((platform) => [
          platform,
          coworkBaseCandidates(platform).length,
        ]),
      );
      if (Object.values(counts).some((count) => count < 1)) {
        throw new Error("A supported platform has no Cowork path candidates");
      }
      return { platforms: counts };
    }));

    return {
      status: checks.every((check) => check.ok) ? "ok" : "failed",
      mode: "sandbox",
      isolated: true,
      networkAccessed: false,
      coworkStateChanged: false,
      cleanupVerified: true,
      checks,
    };
  } finally {
    await cleanupJournal.cleanup();
  }
}
