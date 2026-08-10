import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { projectEndpoint } from "./endpoints.mjs";
import { RecoveryError, safeErrorResult } from "../core/errors.mjs";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OFFICIAL_EXPORT_PATTERN = new RegExp(
  `^data-(${UUID_PATTERN.source.slice(1, -1)})(?:-[a-z0-9][a-z0-9._-]*)?$`,
  "i",
);

export function isOrganizationId(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function requireOrganizationId(value, field = "organizationId") {
  if (!isOrganizationId(value)) {
    throw new RecoveryError("Organization UUID is invalid", {
      status: "needsInput",
      code: "ORGANIZATION_ID_INVALID",
      diagnostics: { field, expected: "canonical UUID" },
    });
  }
  return value.toLowerCase();
}

function organizationRow(value) {
  if (!value || typeof value !== "object") return null;
  const rawId =
    value.organizationId ??
    value.organization_id ??
    value.uuid ??
    value.id ??
    null;
  if (!isOrganizationId(rawId)) return null;
  return {
    organizationId: rawId.toLowerCase(),
    name:
      typeof value.name === "string"
        ? value.name
        : typeof value.display_name === "string"
          ? value.display_name
          : typeof value.displayName === "string"
            ? value.displayName
            : null,
  };
}

export function normalizeOrganizations(value) {
  let rows;
  if (Array.isArray(value)) {
    rows = value;
  } else if (Array.isArray(value?.organizations)) {
    rows = value.organizations;
  } else if (Array.isArray(value?.data)) {
    rows = value.data;
  } else {
    rows = value && typeof value === "object" ? [value] : [];
  }
  const organizations = rows.map(organizationRow).filter(Boolean);
  return [
    ...new Map(
      organizations.map((organization) => [
        organization.organizationId,
        organization,
      ]),
    ).values(),
  ];
}

function officialExportOrganizationId(path) {
  if (!path) return null;
  const fileName = basename(String(path));
  const normalizedName = fileName.toLowerCase().endsWith(".zip")
    ? fileName.slice(0, -4)
    : fileName;
  return normalizedName.match(OFFICIAL_EXPORT_PATTERN)?.[1]?.toLowerCase() ?? null;
}

export function organizationIdsFromExportPaths(options = {}) {
  const maxParentLevels = Math.max(
    0,
    Math.min(Number(options.maxParentLevels ?? 2), 3),
  );
  const candidates = [];
  if (options.exportPath) {
    let current = resolve(options.exportPath);
    for (let level = 0; level <= maxParentLevels; level += 1) {
      const organizationId = officialExportOrganizationId(current);
      if (organizationId) {
        candidates.push({
          organizationId,
          source: "export-directory",
          location: level === 0 ? "export-root" : `parent-${level}`,
        });
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  if (options.exportArchivePath) {
    const organizationId = officialExportOrganizationId(options.exportArchivePath);
    if (organizationId) {
      candidates.push({
        organizationId,
        source: "export-directory",
        location: "export-archive-name",
      });
    }
  }
  return candidates;
}

function organizationIdFromApiUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch (error) {
    throw new RecoveryError("Known Claude API URL is invalid", {
      status: "needsInput",
      code: "ORGANIZATION_EVIDENCE_INVALID",
      diagnostics: { evidenceType: "claude-api-url" },
      cause: error,
    });
  }
  if (url.protocol !== "https:" || url.hostname !== "claude.ai") {
    throw new RecoveryError("Known resource URL must be a claude.ai HTTPS API URL", {
      status: "needsInput",
      code: "ORGANIZATION_EVIDENCE_INVALID",
      diagnostics: { evidenceType: "claude-api-url" },
    });
  }
  const match = url.pathname.match(
    /^\/api\/organizations\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i,
  );
  if (!match) {
    throw new RecoveryError("Known Claude API URL contains no Organization UUID", {
      status: "needsInput",
      code: "ORGANIZATION_EVIDENCE_INVALID",
      diagnostics: { evidenceType: "claude-api-url" },
    });
  }
  return match[1].toLowerCase();
}

async function readTrustedMetadata(path, evidenceType) {
  let value;
  try {
    value = JSON.parse(await readFile(resolve(path), "utf8"));
  } catch (error) {
    throw new RecoveryError("Trusted Organization metadata could not be read", {
      status: "needsInput",
      code: "ORGANIZATION_EVIDENCE_INVALID",
      diagnostics: { evidenceType },
      cause: error,
    });
  }
  const rawOrganizationId =
    value?.organizationId ??
    value?.organization_id ??
    value?.uuid ??
    value?.id ??
    null;
  if (rawOrganizationId !== null && !isOrganizationId(rawOrganizationId)) {
    throw new RecoveryError("Trusted Organization metadata contains an invalid UUID", {
      status: "needsInput",
      code: "ORGANIZATION_EVIDENCE_INVALID",
      diagnostics: { evidenceType },
    });
  }
  const row = organizationRow(value);
  if (row) return row.organizationId;
  for (const field of ["apiUrl", "api_url", "sourceUrl", "source_url"]) {
    if (typeof value?.[field] === "string") {
      return organizationIdFromApiUrl(value[field]);
    }
  }
  return null;
}

async function knownResourceEvidence(options = {}) {
  const evidence = [];
  for (const url of options.knownResourceUrls ?? []) {
    evidence.push({
      organizationId: organizationIdFromApiUrl(url),
      source: "known-resource",
      evidenceType: "claude-api-url",
    });
  }
  for (const path of options.recoveryManifestPaths ?? []) {
    const organizationId = await readTrustedMetadata(path, "recovery-manifest");
    if (organizationId) {
      evidence.push({
        organizationId,
        source: "known-resource",
        evidenceType: "recovery-manifest",
      });
    }
  }
  for (const path of options.metadataPaths ?? []) {
    const organizationId = await readTrustedMetadata(path, "local-metadata");
    if (organizationId) {
      evidence.push({
        organizationId,
        source: "known-resource",
        evidenceType: "local-metadata",
      });
    }
  }
  for (const resource of options.knownResources ?? []) {
    if (resource?.type === "claude-api-url") {
      evidence.push({
        organizationId: organizationIdFromApiUrl(resource.url),
        source: "known-resource",
        evidenceType: resource.type,
      });
      continue;
    }
    if (
      ["recovery-manifest", "local-metadata"].includes(resource?.type) &&
      resource.value
    ) {
      const rawOrganizationId =
        resource.value.organizationId ??
        resource.value.organization_id ??
        resource.value.uuid ??
        resource.value.id ??
        null;
      if (
        rawOrganizationId !== null &&
        !isOrganizationId(rawOrganizationId)
      ) {
        throw new RecoveryError(
          "Trusted Organization metadata contains an invalid UUID",
          {
            status: "needsInput",
            code: "ORGANIZATION_EVIDENCE_INVALID",
            diagnostics: { evidenceType: resource.type },
          },
        );
      }
      const row = organizationRow(resource.value);
      if (row) {
        evidence.push({
          organizationId: row.organizationId,
          source: "known-resource",
          evidenceType: resource.type,
        });
      }
    }
  }
  return evidence;
}

function uniqueIds(evidence) {
  return [...new Set(evidence.map((item) => item.organizationId))];
}

function conflictWarning(selectedId, evidence) {
  const conflictingOrganizationIds = uniqueIds(evidence).filter(
    (organizationId) => organizationId !== selectedId,
  );
  if (conflictingOrganizationIds.length === 0) return [];
  return [{
    code: "ORGANIZATION_EVIDENCE_CONFLICT",
    selectedOrganizationId: selectedId,
    conflictingOrganizationIds,
    action: "kept-higher-priority-evidence",
  }];
}

function resolvedResult(
  organizationId,
  source,
  evidence = [],
  authenticatedApi = null,
) {
  return {
    organizationId,
    source,
    diagnostics: {
      warnings: conflictWarning(organizationId, evidence),
      evidenceSources: [...new Set(evidence.map((item) => item.source))],
      ...(authenticatedApi ? { authenticatedApi } : {}),
    },
  };
}

async function organizationsFromApi(options) {
  if (options.organizations !== undefined) {
    return {
      organizations: normalizeOrganizations(options.organizations),
      failure: null,
    };
  }
  if (!options.session) return { organizations: [], failure: null };
  try {
    const readiness = typeof options.session.ensureReady === "function"
      ? await options.session.ensureReady({ timeoutMs: options.timeoutMs })
      : null;
    return {
      organizations: normalizeOrganizations(
        readiness?.organizations ??
          await options.session.requestJson(
            "https://claude.ai/api/organizations",
            {
              referer: "https://claude.ai/",
              timeoutMs: options.timeoutMs,
              phase: "organization-resolution",
              resourceType: "organizations",
            },
          ),
      ),
      failure: null,
    };
  } catch (error) {
    const safe = safeErrorResult(error);
    return {
      organizations: [],
      failure: {
        status: "unavailable",
        code: safe.code ?? "ORGANIZATION_API_UNAVAILABLE",
        httpStatus: safe.httpStatus ?? null,
        attempts: safe.attempts ?? 0,
        causeCode: safe.causeCode ?? null,
      },
    };
  }
}

async function matchOrganizations(options, organizations) {
  const projectIds = [...new Set(options.projectIds ?? [])].filter(isOrganizationId);
  if (!options.session || projectIds.length === 0) {
    return organizations.map((organization) => ({
      ...organization,
      matchStatus: "not-tested",
    }));
  }
  return Promise.all(
    organizations.map(async (organization) => {
      let mismatchCount = 0;
      let unavailableCount = 0;
      for (const projectId of projectIds) {
        try {
          if (options.probeProject) {
            await options.probeProject(organization.organizationId, projectId);
          } else {
            await options.session.requestJson(
              projectEndpoint(organization.organizationId, projectId),
              {
                referer: `https://claude.ai/project/${encodeURIComponent(projectId)}`,
                timeoutMs: options.timeoutMs,
                phase: "organization-resolution",
                resourceType: "project-membership-probe",
              },
            );
          }
          return { ...organization, matchStatus: "matched" };
        } catch (error) {
          if (error?.httpStatus === 404) mismatchCount += 1;
          else unavailableCount += 1;
        }
      }
      return {
        ...organization,
        matchStatus:
          mismatchCount === projectIds.length
            ? "not-matched"
            : unavailableCount > 0
              ? "unavailable"
              : "not-tested",
      };
    }),
  );
}

function selectionRequired(
  organizations,
  evidence,
  matchResults = [],
  authenticatedApi = null,
) {
  const byId = new Map(
    organizations.map((organization) => [
      organization.organizationId,
      {
        organizationId: organization.organizationId,
        name: organization.name ?? null,
        matchStatus:
          matchResults.find(
            (result) =>
              result.organizationId === organization.organizationId,
          )?.matchStatus ?? "not-tested",
      },
    ]),
  );
  for (const organizationId of uniqueIds(evidence)) {
    if (!byId.has(organizationId)) {
      byId.set(organizationId, {
        organizationId,
        name: null,
        matchStatus: "not-tested",
      });
    }
  }
  throw new RecoveryError("Organization selection is required", {
    status: "needsInput",
    code: "ORGANIZATION_SELECTION_REQUIRED",
    diagnostics: {
      organizations: [...byId.values()],
      required: ["organizationId"],
      ...(authenticatedApi ? { authenticatedApi } : {}),
    },
  });
}

export async function resolveOrganizationId(options = {}) {
  const pathEvidence = organizationIdsFromExportPaths({
    exportPath: options.exportPath,
    exportArchivePath: options.exportArchivePath,
    maxParentLevels: options.maxParentLevels,
  });

  if (options.explicitOrganizationId) {
    const resourceEvidence = await knownResourceEvidence(options);
    const organizationId = requireOrganizationId(
      options.explicitOrganizationId,
      "explicitOrganizationId",
    );
    return resolvedResult(
      organizationId,
      "explicit",
      [...pathEvidence, ...resourceEvidence],
    );
  }

  const pathIds = uniqueIds(pathEvidence);
  if (pathIds.length === 1) {
    return resolvedResult(pathIds[0], "export-directory", pathEvidence);
  }

  const apiDiscovery = await organizationsFromApi(options);
  const organizations = apiDiscovery.organizations;
  if (organizations.length === 1) {
    return resolvedResult(
      organizations[0].organizationId,
      "authenticated-api",
      pathEvidence,
      apiDiscovery.failure,
    );
  }

  let matchResults = [];
  if (organizations.length > 1) {
    matchResults = await matchOrganizations(options, organizations);
    const matched = matchResults.filter(
      (organization) => organization.matchStatus === "matched",
    );
    const unresolved = matchResults.filter(
      (organization) => organization.matchStatus === "unavailable",
    );
    if (matched.length === 1 && unresolved.length === 0) {
      return resolvedResult(
        matched[0].organizationId,
        "authenticated-match",
        pathEvidence,
        apiDiscovery.failure,
      );
    }
  }

  const resourceEvidence = await knownResourceEvidence(options);
  const localEvidence = [...pathEvidence, ...resourceEvidence];
  const resourceIds = uniqueIds(resourceEvidence);
  if (resourceIds.length === 1) {
    const organizationId = resourceIds[0];
    if (
      organizations.length === 0 ||
      organizations.some(
        (organization) => organization.organizationId === organizationId,
      )
    ) {
      return resolvedResult(
        organizationId,
        "known-resource",
        localEvidence,
        apiDiscovery.failure,
      );
    }
  }

  if (
    organizations.length > 1 ||
    pathIds.length > 1 ||
    resourceIds.length > 1
  ) {
    if (options.deferSelection) return null;
    selectionRequired(
      organizations,
      localEvidence,
      matchResults,
      apiDiscovery.failure,
    );
  }

  if (options.allowMissing) return null;
  throw new RecoveryError("Organization UUID could not be resolved", {
    status: "needsInput",
    code: "ORGANIZATION_ID_REQUIRED",
    diagnostics: {
      required: ["organizationId"],
      attemptedSources: [
        "explicit",
        "export-directory",
        "authenticated-api",
        "authenticated-match",
        "known-resource",
      ],
      ...(apiDiscovery.failure
        ? { authenticatedApi: apiDiscovery.failure }
        : {}),
    },
  });
}
