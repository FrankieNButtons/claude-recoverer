import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  resolveOrganizationId,
} from "../../src/claude/organization-resolver.mjs";
import { RecoveryError, safeErrorResult } from "../../src/core/errors.mjs";

const organizationA = "11111111-1111-4111-8111-111111111111";
const organizationB = "22222222-2222-4222-8222-222222222222";
const projectId = "33333333-3333-4333-8333-333333333333";

test("explicit Organization UUID has priority and reports conflicting evidence", async () => {
  const result = await resolveOrganizationId({
    explicitOrganizationId: organizationA,
    exportPath: `/synthetic/data-${organizationB}-export`,
  });
  assert.equal(result.organizationId, organizationA);
  assert.equal(result.source, "explicit");
  assert.deepEqual(result.diagnostics.warnings, [{
    code: "ORGANIZATION_EVIDENCE_CONFLICT",
    selectedOrganizationId: organizationA,
    conflictingOrganizationIds: [organizationB],
    action: "kept-higher-priority-evidence",
  }]);
});

test("Organization UUID is inferred from the export root name", async () => {
  const result = await resolveOrganizationId({
    exportPath: `/synthetic/data-${organizationA}-batch`,
  });
  assert.equal(result.organizationId, organizationA);
  assert.equal(result.source, "export-directory");
});

test("Organization UUID is inferred from a limited parent path", async () => {
  const result = await resolveOrganizationId({
    exportPath: `/synthetic/data-${organizationA}-batch/unpacked/export`,
  });
  assert.equal(result.organizationId, organizationA);
  assert.equal(result.source, "export-directory");
});

test("Organization UUID is inferred from the original export ZIP name", async () => {
  const result = await resolveOrganizationId({
    exportPath: "/synthetic/ordinary-export-name",
    exportArchivePath: `/synthetic/data-${organizationA}-batch.zip`,
  });
  assert.equal(result.organizationId, organizationA);
  assert.equal(result.source, "export-directory");
});

test("explicit Organization UUIDs use strict canonical validation", async () => {
  await assert.rejects(
    resolveOrganizationId({
      explicitOrganizationId: "not-an-organization-uuid",
    }),
    (error) => error.code === "ORGANIZATION_ID_INVALID",
  );
});

test("ordinary or malformed directory names are not treated as Organization evidence", async () => {
  for (const exportPath of [
    `/synthetic/renamed-${organizationA}`,
    `/synthetic/data-${organizationA}-batch/unpacked/export/too-deep`,
    "/synthetic/data-not-a-uuid-export",
  ]) {
    await assert.rejects(
      resolveOrganizationId({ exportPath }),
      (error) => error.code === "ORGANIZATION_ID_REQUIRED",
    );
  }
});

test("one authenticated Organization is selected automatically", async () => {
  const result = await resolveOrganizationId({
    exportPath: "/synthetic/renamed-export",
    organizations: [{ uuid: organizationA, name: "Synthetic A" }],
  });
  assert.equal(result.organizationId, organizationA);
  assert.equal(result.source, "authenticated-api");
});

test("multiple Organizations are uniquely matched through Project access", async () => {
  const result = await resolveOrganizationId({
    organizations: [
      { uuid: organizationA, name: "Synthetic A" },
      { uuid: organizationB, name: "Synthetic B" },
    ],
    session: {},
    projectIds: [projectId],
    probeProject: async (organizationId) => {
      if (organizationId === organizationA) return { uuid: projectId };
      throw new RecoveryError("Synthetic Project is absent", {
        code: "CLAUDE_HTTP_ERROR",
        httpStatus: 404,
      });
    },
  });
  assert.equal(result.organizationId, organizationA);
  assert.equal(result.source, "authenticated-match");
});

test("ambiguous Organizations require a safe explicit selection", async () => {
  await assert.rejects(
    resolveOrganizationId({
      organizations: [
        { uuid: organizationA, name: "Synthetic A" },
        { uuid: organizationB, name: "Synthetic B" },
      ],
      session: {},
      projectIds: [projectId],
      probeProject: async () => {
        throw new RecoveryError("Synthetic Project is absent", {
          code: "CLAUDE_HTTP_ERROR",
          httpStatus: 404,
        });
      },
    }),
    (error) => {
      assert.equal(error.code, "ORGANIZATION_SELECTION_REQUIRED");
      assert.deepEqual(
        error.diagnostics.organizations.map((item) => ({
          organizationId: item.organizationId,
          name: item.name,
        })),
        [
          { organizationId: organizationA, name: "Synthetic A" },
          { organizationId: organizationB, name: "Synthetic B" },
        ],
      );
      return true;
    },
  );
});

test("API failures remain unavailable and are never treated as membership mismatches", async () => {
  await assert.rejects(
    resolveOrganizationId({
      organizations: [
        { uuid: organizationA, name: "Synthetic A" },
        { uuid: organizationB, name: "Synthetic B" },
      ],
      session: {},
      projectIds: [projectId],
      probeProject: async (organizationId) => {
        if (organizationId === organizationA) return { uuid: projectId };
        throw new RecoveryError("Synthetic network failure", {
          code: "CLAUDE_REQUEST_FAILED",
        });
      },
    }),
    (error) => {
      assert.equal(error.code, "ORGANIZATION_SELECTION_REQUIRED");
      assert.equal(
        error.diagnostics.organizations.find(
          (item) => item.organizationId === organizationB,
        ).matchStatus,
        "unavailable",
      );
      return true;
    },
  );
});

test("renamed exports fall through to a single authenticated Organization", async () => {
  const result = await resolveOrganizationId({
    exportPath: "/synthetic/ordinary-export-name",
    organizations: [{ id: organizationA, name: "Synthetic A" }],
  });
  assert.equal(result.organizationId, organizationA);
  assert.equal(result.source, "authenticated-api");
});

test("trusted Claude API URLs are accepted without scanning arbitrary text", async () => {
  const result = await resolveOrganizationId({
    knownResourceUrls: [
      `https://claude.ai/api/organizations/${organizationA}/projects/${projectId}`,
    ],
  });
  assert.equal(result.organizationId, organizationA);
  assert.equal(result.source, "known-resource");
  await assert.rejects(
    resolveOrganizationId({
      knownResourceUrls: [
        `https://example.com/api/organizations/${organizationA}/projects/${projectId}`,
      ],
    }),
    (error) => error.code === "ORGANIZATION_EVIDENCE_INVALID",
  );
});

test("trusted metadata remains available after Organization API discovery fails", async () => {
  const result = await resolveOrganizationId({
    session: {
      requestJson: async () => {
        throw new RecoveryError("Synthetic API outage", {
          code: "CLAUDE_REQUEST_FAILED",
        });
      },
    },
    knownResourceUrls: [
      `https://claude.ai/api/organizations/${organizationA}/projects/${projectId}`,
    ],
  });
  assert.equal(result.organizationId, organizationA);
  assert.equal(result.source, "known-resource");
  assert.deepEqual(result.diagnostics.authenticatedApi, {
    status: "unavailable",
    code: "CLAUDE_REQUEST_FAILED",
    httpStatus: null,
    attempts: 0,
    causeCode: null,
  });
});

test("trusted recovery Manifests are parsed only through supported fields", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-org-meta-"));
  const validManifest = join(temporary, "manifest.json");
  const invalidManifest = join(temporary, "invalid.json");
  try {
    await writeFile(
      validManifest,
      `${JSON.stringify({ organizationId: organizationA })}\n`,
    );
    await writeFile(
      invalidManifest,
      `${JSON.stringify({ organizationId: "not-a-uuid" })}\n`,
    );
    const result = await resolveOrganizationId({
      recoveryManifestPaths: [validManifest],
    });
    assert.equal(result.organizationId, organizationA);
    assert.equal(result.source, "known-resource");
    await assert.rejects(
      resolveOrganizationId({ recoveryManifestPaths: [invalidManifest] }),
      (error) => error.code === "ORGANIZATION_EVIDENCE_INVALID",
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("selection reports never include authentication secrets", async () => {
  let caught;
  try {
    await resolveOrganizationId({
      organizations: [
        { uuid: organizationA, name: "Synthetic A" },
        { uuid: organizationB, name: "Synthetic B" },
      ],
      session: {},
      projectIds: [projectId],
      probeProject: async () => {
        throw new RecoveryError(
          "Cookie: synthetic-secret Authorization: synthetic-secret",
          { code: "CLAUDE_REQUEST_FAILED" },
        );
      },
    });
  } catch (error) {
    caught = safeErrorResult(error);
  }
  const report = JSON.stringify(caught);
  assert.doesNotMatch(report, /synthetic-secret/);
  assert.doesNotMatch(report, /Cookie|Authorization/);
});

test("account commands infer from export naming before reporting auth requirements", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-org-cli-"));
  const exportDir = join(temporary, `data-${organizationA}-synthetic`);
  try {
    await cp(
      join(process.cwd(), "testdata", "sanitized", "account-export"),
      exportDir,
      { recursive: true },
    );
    for (const command of ["inventory", "prepare"]) {
      const args = [
        "bin/claude-recoverer.mjs",
        "account",
        command,
        "--export-dir",
        exportDir,
        "--json",
      ];
      if (command === "prepare") {
        args.splice(-1, 0, "--bundle-dir", join(temporary, "package"));
      }
      const result = spawnSync(process.execPath, args, {
        cwd: process.cwd(),
        encoding: "utf8",
      });
      assert.equal(result.status, 4, result.stderr || result.stdout);
      const report = JSON.parse(result.stderr);
      assert.equal(report.code, "AUTH_PROVIDER_SELECTION_REQUIRED");
      assert.doesNotMatch(result.stderr, /Missing --organization-id/);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
