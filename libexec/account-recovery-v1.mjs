#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  extname,
  join,
  relative,
  resolve,
} from "node:path";
import { pathToFileURL } from "node:url";
import { outputDownloadEndpoint } from "../src/claude/endpoints.mjs";
import { extractZip, packDirectory } from "../src/packages/archive.mjs";
import { runProbe as captureProjectContext } from "./project-context-export.mjs";
import { mutateProjectContexts } from "./project-context-inject.mjs";
import { validateProjectContext } from "./project-context-verify.mjs";
import { verifyProjectContextInjection } from "./project-context-verify-injection.mjs";
import {
  authProviderOptionsFromArgs,
} from "../src/auth/registry.mjs";
import { authorizeOrganizationSession } from "../src/auth/organization-session.mjs";
import { RecoveryError, safeErrorResult } from "../src/core/errors.mjs";
import { exitCodeFor } from "../src/cli/exit-codes.mjs";
import {
  requireOrganizationId,
  resolveOrganizationId,
} from "../src/claude/organization-resolver.mjs";
import { readAccountMembership } from "../src/claude/account-membership.mjs";
import { recoverRemoteAsset } from "../src/assets/recovery.mjs";
import { stageDirectoryTransaction } from "../src/packages/staging-transaction.mjs";
import { openExportSource } from "../src/packages/export-source.mjs";
import {
  deriveAccountCompleteness,
  emptyProjectContextStatistics,
} from "../src/packages/completeness.mjs";
import {
  outputFetchKey,
  validateOutputAssets,
  validatePackageReference,
} from "../src/packages/output-validation.mjs";
import {
  discoverCoworkRoot,
  discoverNativeProjectRoot,
  requireTemplateSessionId,
} from "./cowork-paths.mjs";
import {
  applyProject,
  collectLocalResources,
  compileConversation,
  escapeCwd,
  isoToMilliseconds,
  normalizeConversation,
  pathExists,
  sha256File,
  stripUndefined,
  uniqueBy,
  userContent,
  validateBundle,
  validateTranscript,
  writeJsonAtomic,
  writeTextAtomic,
} from "./project-recovery-v2.mjs";

const DEFAULT_COWORK_ROOT = discoverCoworkRoot();
const DEFAULT_PROJECT_ROOT = discoverNativeProjectRoot(DEFAULT_COWORK_ROOT);
const DEFAULT_LEGACY_BUNDLE_ROOT = join(
  homedir(),
  "claude-recovery-bundles",
);
const TRANSCRIPT_VERSION = "2.1.219";
function usage() {
  return `Claude account recovery v1

Inventory authenticated Project membership:
  node account-recovery-v1.mjs inventory \\
    --auth-provider PROVIDER-ID \\
    --export-dir /path/to/data-ORGANIZATION-EXPORT

Prepare a portable account package directory:
  node account-recovery-v1.mjs prepare \\
    --auth-provider PROVIDER-ID \\
    --export-dir /path/to/data-ORGANIZATION-EXPORT \\
    --bundle-dir /path/to/account-package

Validate or list a package:
  node account-recovery-v1.mjs validate --package /path/to/package-or.zip
  node account-recovery-v1.mjs list --package /path/to/package-or.zip

Create a portable ZIP:
  node account-recovery-v1.mjs pack \\
    --bundle-dir /path/to/account-package --zip-out /path/to/package.zip

Import selected content into Cowork:
  node account-recovery-v1.mjs import \\
    --package /path/to/package-or.zip --projects all \\
    --conversations none --project-root "${DEFAULT_PROJECT_ROOT}"

Selection:
  --projects all|none|UUID-or-exact-name,...       Default: all
  --conversations all|confirmed-standalone|export-only|none|UUID-or-exact-title,...
                                                   Prepare default: all
                                                   Import default: none

Other:
  --organization-id UUID       Optional highest-priority override
  --export-zip PATH            Official export ZIP source or original-name evidence
  --destination-parent PATH    Allocate a unique package directory below PATH
  --known-resource-url URL     Trusted claude.ai API URL evidence; repeatable
  --recovery-manifest PATH     Existing recovery Manifest; repeatable
  --metadata-file PATH         Supported local metadata; repeatable
  --auth-provider ID           Select after claude-recoverer auth discover
  --cookie-file PATH           For the cookie-file provider
  --cdp-endpoint URL           For the remote-cdp provider
  --edge-user-data-dir PATH    Deprecated custom Chromium compatibility input
  --edge-profile NAME          Deprecated custom Chromium compatibility input
  --edge-binary PATH           Deprecated custom Chromium compatibility input
  --cowork-root PATH           Default: ${DEFAULT_COWORK_ROOT}
  --template-session-id ID     Cowork metadata/config template
  --legacy-bundle-root PATH    Reuses earlier Project mappings
  --concurrency NUMBER         Download concurrency; default 4
  --membership-concurrency NUMBER
                              Membership concurrency; default 2 (range 1-8)
  --membership-policy strict|best-effort|offline
                              Membership behavior; default strict
  --acknowledge-incomplete-offline
                              Required for offline account inventory/prepare
  --timeout-ms NUMBER          Request total timeout budget; default 30000
  --allow-missing-outputs      Import conversations with unavailable outputs
  --allow-incomplete-project-context
                              Import export-only Project context when online
                              knowledge files were unavailable
  --require-complete          Reject incomplete validate/pack results
  --require-original          Require every original output binary
  --require-project-context-complete
                              Require complete Project context for every Project
  --import-backup-dir PATH    Optional root for all Project import backups
  --force                      Rebuild/replace the requested destination

Cookie values remain in memory and are never written to the package or logs.`;
}

function parseArgs(argv) {
  const command = argv[0];
  if (!command || command === "--help" || command === "-h") {
    return { help: true };
  }
  if (!["inventory", "prepare", "validate", "list", "pack", "import"].includes(command)) {
    throw new Error(`Unknown command: ${command}`);
  }
  const options = {
    command,
    edgeUserDataDir: null,
    edgeProfile: null,
    edgeBinary: null,
    coworkRoot: DEFAULT_COWORK_ROOT,
    templateSessionId: null,
    projectRoot: null,
    legacyBundleRoot: DEFAULT_LEGACY_BUNDLE_ROOT,
    projects: "all",
    conversations: command === "import" ? "none" : "all",
    concurrency: 4,
    membershipConcurrency: 2,
    membershipPolicy: "strict",
    acknowledgeIncompleteOffline: false,
    timeoutMs: 30000,
    force: false,
    allowMissingOutputs: false,
    allowIncompleteProjectContext: false,
    requireComplete: false,
    requireOriginal: false,
    requireProjectContextComplete: false,
    knownResourceUrls: [],
    recoveryManifestPaths: [],
    metadataPaths: [],
  };
  const values = new Map([
    ["--organization-id", "organizationId"],
    ["--export-zip", "exportArchivePath"],
    ["--export-dir", "exportDir"],
    ["--bundle-dir", "bundleDir"],
    ["--destination-parent", "destinationParent"],
    ["--package", "packagePath"],
    ["--zip-out", "zipOut"],
    ["--projects", "projects"],
    ["--conversations", "conversations"],
    ["--project-root", "projectRoot"],
    ["--cowork-root", "coworkRoot"],
    ["--template-session-id", "templateSessionId"],
    ["--legacy-bundle-root", "legacyBundleRoot"],
    ["--edge-user-data-dir", "edgeUserDataDir"],
    ["--edge-profile", "edgeProfile"],
    ["--edge-binary", "edgeBinary"],
    ["--auth-provider", "authProvider"],
    ["--cookie-file", "cookieFile"],
    ["--cdp-endpoint", "cdpEndpoint"],
    ["--user-agent", "userAgent"],
    ["--user-agent-browser", "userAgentBrowser"],
    ["--concurrency", "concurrency"],
    ["--membership-concurrency", "membershipConcurrency"],
    ["--membership-policy", "membershipPolicy"],
    ["--timeout-ms", "timeoutMs"],
    ["--import-backup-dir", "importBackupDir"],
    ["--context-backup-dir", "importBackupDir"],
  ]);
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    const repeatedProperty = new Map([
      ["--known-resource-url", "knownResourceUrls"],
      ["--recovery-manifest", "recoveryManifestPaths"],
      ["--metadata-file", "metadataPaths"],
    ]).get(argument);
    if (repeatedProperty) {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for ${argument}`);
      }
      options[repeatedProperty].push(value);
      index += 1;
      continue;
    }
    if (argument.startsWith("--edge-")) {
      options.legacyBrowserProfileExplicit = true;
    }
    if (argument === "--force") {
      options.force = true;
      continue;
    }
    if (argument === "--allow-missing-outputs") {
      options.allowMissingOutputs = true;
      continue;
    }
    if (argument === "--allow-incomplete-project-context") {
      options.allowIncompleteProjectContext = true;
      continue;
    }
    if (argument === "--acknowledge-incomplete-offline") {
      options.acknowledgeIncompleteOffline = true;
      continue;
    }
    if (argument === "--require-complete") {
      options.requireComplete = true;
      continue;
    }
    if (argument === "--require-original") {
      options.requireOriginal = true;
      continue;
    }
    if (argument === "--require-project-context-complete") {
      options.requireProjectContextComplete = true;
      continue;
    }
    if (argument === "--delete-cookie-file-after-use") {
      options.deleteCookieFileAfterUse = true;
      continue;
    }
    if (argument === "--delete-credential-after-use") {
      options.deleteCredentialAfterUse = true;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    const property = values.get(argument);
    if (!property) throw new Error(`Unknown argument: ${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${argument}`);
    }
    options[property] = value;
    index += 1;
  }
  options.concurrency = Number(options.concurrency);
  options.membershipConcurrency = Number(options.membershipConcurrency);
  options.timeoutMs = Number(options.timeoutMs);
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 12) {
    throw new Error("--concurrency must be an integer from 1 to 12");
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 1000) {
    throw new Error("--timeout-ms must be at least 1000");
  }
  if (
    !Number.isInteger(options.membershipConcurrency) ||
    options.membershipConcurrency < 1 ||
    options.membershipConcurrency > 8
  ) {
    throw new Error("--membership-concurrency must be an integer from 1 to 8");
  }
  if (!["strict", "best-effort", "offline"].includes(options.membershipPolicy)) {
    throw new Error("--membership-policy must be strict, best-effort, or offline");
  }
  if (
    ["inventory", "prepare"].includes(command) &&
    options.membershipPolicy === "offline" &&
    !options.acknowledgeIncompleteOffline
  ) {
    throw new RecoveryError(
      "Offline account recovery requires explicit acceptance of incomplete data",
      {
        status: "needsInput",
        code: "OFFLINE_INCOMPLETE_ACKNOWLEDGEMENT_REQUIRED",
        diagnostics: {
          requiredFlag: "--acknowledge-incomplete-offline",
          membershipPolicy: "offline",
        },
      },
    );
  }
  if (
    options.acknowledgeIncompleteOffline &&
    options.membershipPolicy !== "offline"
  ) {
    throw new Error(
      "--acknowledge-incomplete-offline requires --membership-policy offline",
    );
  }
  for (const property of [
    "exportDir",
    "bundleDir",
    "packagePath",
    "zipOut",
    "projectRoot",
    "coworkRoot",
    "legacyBundleRoot",
    "edgeUserDataDir",
    "edgeBinary",
    "cookieFile",
    "exportArchivePath",
    "destinationParent",
    "importBackupDir",
  ]) {
    if (options[property]) options[property] = resolve(options[property]);
  }
  options.recoveryManifestPaths = options.recoveryManifestPaths.map(resolve);
  options.metadataPaths = options.metadataPaths.map(resolve);
  if (options.organizationId) {
    options.organizationId = requireOrganizationId(options.organizationId);
  }
  if (!options.projectRoot) {
    options.projectRoot = discoverNativeProjectRoot(options.coworkRoot);
  }
  if (options.legacyBrowserProfileExplicit && !options.authProvider) {
    options.authProvider = "chromium-profile-custom";
  }
  if (["inventory", "prepare"].includes(command)) {
    if (!options.exportDir && !options.exportArchivePath) {
      throw new Error("Missing --export-dir or --export-zip");
    }
  }
  if (command === "prepare") {
    if (Boolean(options.bundleDir) === Boolean(options.destinationParent)) {
      throw new Error("Provide exactly one of --bundle-dir or --destination-parent");
    }
  }
  if (["validate", "list", "import"].includes(command) && !options.packagePath) {
    throw new Error("Missing --package");
  }
  if (command === "pack") {
    if (!options.bundleDir) throw new Error("Missing --bundle-dir");
    if (!options.zipOut) throw new Error("Missing --zip-out");
  }
  if (command === "import") {
    options.templateSessionId = requireTemplateSessionId(
      options.coworkRoot,
      options.templateSessionId,
    );
  }
  if (
    !["validate", "pack"].includes(command) &&
    (options.requireComplete ||
      options.requireOriginal ||
      options.requireProjectContextComplete)
  ) {
    throw new Error("Completeness requirements are supported only by validate and pack");
  }
  return options;
}

function relativePosix(from, to) {
  return relative(from, to).split("\\").join("/");
}

function timestampSlug() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "Z");
}

function safeFolderName(value) {
  const cleaned = String(value)
    .replace(/[/:\\]/g, "-")
    .replace(/[\u0000-\u001f]/g, "")
    .trim();
  return cleaned || "Recovered Claude Project";
}

function uuidFromSeed(seed) {
  const bytes = createHash("sha256").update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function createProjectMapping(organizationId, project, conversations) {
  return {
    schemaVersion: 1,
    sourceProjectUuid: project.uuid,
    localSpaceId: uuidFromSeed(`claude-recovery:${organizationId}:project:${project.uuid}`),
    sessions: Object.fromEntries(
      conversations.map((conversation) => [
        conversation.uuid,
        {
          localSessionId: `local_${uuidFromSeed(`claude-recovery:${organizationId}:session:${conversation.uuid}`)}`,
          cliSessionId: uuidFromSeed(`claude-recovery:${organizationId}:cli:${conversation.uuid}`),
          processName: `restored-${conversation.uuid.slice(0, 8)}`,
        },
      ]),
    ),
    createdAt: new Date().toISOString(),
    deterministic: true,
  };
}

function createStandaloneMapping(organizationId, conversation) {
  return {
    schemaVersion: 1,
    sourceConversationUuid: conversation.uuid,
    localSessionId: `local_${uuidFromSeed(`claude-recovery:${organizationId}:session:${conversation.uuid}`)}`,
    cliSessionId: uuidFromSeed(`claude-recovery:${organizationId}:cli:${conversation.uuid}`),
    processName: `restored-${conversation.uuid.slice(0, 8)}`,
    deterministic: true,
  };
}

async function readAccountThroughSession(options, projects, session) {
  const membership = await readAccountMembership({
    session,
    organizationId: options.organizationId,
    projects,
    concurrency: options.membershipConcurrency,
    policy: options.membershipPolicy,
    includeActiveConversations: options.membershipAccountWide,
  });
  return {
    ...membership,
    membership: membership.projects,
    session,
  };
}

async function readSource(options) {
  const projectDirectory = join(options.exportDir, "projects");
  const projectNames = (await readdir(projectDirectory))
    .filter((name) => name.endsWith(".json"))
    .sort();
  const projects = await Promise.all(
    projectNames.map((name) =>
      readFile(join(projectDirectory, name), "utf8").then(JSON.parse),
    ),
  );
  const conversations = JSON.parse(
    await readFile(join(options.exportDir, "conversations.json"), "utf8"),
  );
  if (!Array.isArray(conversations)) {
    throw new Error("conversations.json is not an array");
  }
  return { projects, conversations };
}

function buildMembership(membership, conversations) {
  const conversationById = new Map(
    conversations.map((conversation) => [conversation.uuid, conversation]),
  );
  const projectByConversation = new Map();
  const missingFromExport = [];
  for (const project of membership) {
    if (project.status !== "success") continue;
    for (const row of project.rows) {
      if (!conversationById.has(row.uuid)) {
        missingFromExport.push({ projectId: project.projectId, conversationId: row.uuid });
        continue;
      }
      const previous = projectByConversation.get(row.uuid);
      if (previous && previous !== project.projectId) {
        throw new Error(
          `Conversation ${row.uuid} belongs to multiple Projects: ${previous}, ${project.projectId}`,
        );
      }
      projectByConversation.set(row.uuid, project.projectId);
    }
  }
  return { conversationById, projectByConversation, missingFromExport };
}

function classifyAccountConversations(options, source, auth, membership) {
  const accountWideEvidence =
    options.membershipAccountWide &&
    auth.membershipComplete &&
    auth.activeConversations.status === "success";
  const unassigned = source.conversations.filter(
    (conversation) => !membership.projectByConversation.has(conversation.uuid),
  );
  if (!accountWideEvidence) {
    return {
      accountWideEvidence,
      confirmedStandalone: [],
      unavailableExportOnly: [],
      unclassified: unassigned,
    };
  }
  const activeConversationIds = new Set(
    auth.activeConversations.rows.map((conversation) => conversation.uuid),
  );
  return {
    accountWideEvidence,
    confirmedStandalone: unassigned.filter((conversation) =>
      activeConversationIds.has(conversation.uuid)
    ),
    unavailableExportOnly: unassigned.filter((conversation) =>
      !activeConversationIds.has(conversation.uuid)
    ),
    unclassified: [],
  };
}

function membershipEvidence(options, auth) {
  return {
    policy: options.membershipPolicy,
    source:
      options.membershipPolicy === "offline"
        ? "official-export"
        : "authenticated-project-conversations-endpoints",
    scope: options.projects,
    accountWide: options.membershipAccountWide,
    requestedProjectIds: options.selectedProjects.map((project) => project.uuid),
    successfulProjectIds: auth.membership
      .filter((project) => project.status === "success")
      .map((project) => project.projectId),
    activeConversationsStatus: auth.activeConversations.status,
  };
}

function assertExportMembershipComplete(options, membership) {
  if (
    options.membershipPolicy === "strict" &&
    membership.missingFromExport.length > 0
  ) {
    throw new RecoveryError("Project membership is incomplete", {
      status: "incomplete",
      code: "PROJECT_MEMBERSHIP_INCOMPLETE",
      diagnostics: {
        membershipStatus: "partial",
        failures: membership.missingFromExport.map((item) => ({
          ...item,
          status: "missing-from-export",
          errorCode: "PROJECT_CONVERSATION_MISSING_FROM_EXPORT",
        })),
      },
    });
  }
}

function resolveSelection(spec, items, kind) {
  if (spec === "all") return [...items];
  if (spec === "none") return [];
  const tokens = spec.split(",").map((item) => item.trim()).filter(Boolean);
  const selected = [];
  for (const token of tokens) {
    const matches = items.filter(
      (item) =>
        item.uuid === token ||
        (kind === "project" ? item.name === token : item.name === token),
    );
    if (matches.length === 0) throw new Error(`Unknown ${kind} selector: ${token}`);
    if (matches.length > 1) throw new Error(`Ambiguous ${kind} selector: ${token}`);
    selected.push(matches[0]);
  }
  return uniqueBy(selected, (item) => item.uuid);
}

function collectStatistics(conversations) {
  return conversations.reduce(
    (total, conversation) => {
      total.conversations += 1;
      total.messages += conversation.chat_messages?.length ?? 0;
      total.uploads += (conversation.chat_messages ?? []).reduce(
        (count, message) => count + (message.files?.length ?? 0),
        0,
      );
      const outputs = uniqueBy(
        collectLocalResources(conversation.chat_messages ?? []),
        (item) => item.uuid,
      );
      total.outputs += outputs.length;
      for (const message of conversation.chat_messages ?? []) {
        for (const block of message.content ?? []) {
          if (block.type === "thinking") total.thinking += 1;
          if (block.type === "tool_use") total.toolUse += 1;
          if (block.type === "tool_result") total.toolResult += 1;
        }
      }
      return total;
    },
    {
      conversations: 0,
      messages: 0,
      thinking: 0,
      toolUse: 0,
      toolResult: 0,
      uploads: 0,
      outputs: 0,
    },
  );
}

function hasUsableAsset(asset) {
  return (
    ["downloaded", "reconstructed"].includes(asset?.status) &&
    Boolean(asset.relativePath)
  );
}

async function downloadTask(task, session, options) {
  if (!options.force && (await pathExists(task.destination))) {
    const existingHash = await sha256File(task.destination);
    const existingStats = await stat(task.destination);
    return {
      status: "downloaded",
      relativePath: task.relativePath,
      bytes: existingStats.size,
      sha256: existingHash,
      signature: "existing",
      httpStatus: null,
    };
  }
  const requestUrl = outputDownloadEndpoint(
    options.organizationId,
    task.conversationUuid,
    task.output.remotePath,
  );
  try {
    const recovered = await recoverRemoteAsset(session, {
      url: requestUrl,
      referer: `https://claude.ai/chat/${task.conversationUuid}`,
      timeoutMs: options.timeoutMs,
      fileName: task.output.fileName,
      destination: task.destination,
      force: options.force,
    });
    return {
      status: "downloaded",
      relativePath: task.relativePath,
      ...recovered,
    };
  } catch (error) {
    const safe = safeErrorResult(error);
    return {
      status: "failed",
      relativePath: null,
      errorCode: safe.code,
      causeCode: safe.causeCode ?? safe.diagnostics?.causeCode ?? null,
      attempts: safe.diagnostics?.attempts ?? 0,
      httpStatus: safe.httpStatus ?? null,
      error: safe.message,
    };
  }
}

function taskProvenance(task, fetchAttempted) {
  const resourceUuids = task.targets
    .map((target) => target.fileUuid)
    .sort();
  const sharedPath = resourceUuids.length > 1;
  return {
    schemaVersion: 1,
    fetchKey: task.fetchKey,
    remotePath: task.output.remotePath,
    resourceUuids,
    pathSharing: sharedPath ? "shared-path" : "single-resource",
    identity: sharedPath ? "identity-ambiguous" : "identity-exact",
    fetchAttempted,
  };
}
async function runPool(tasks, concurrency, worker) {
  const results = new Array(tasks.length);
  let cursor = 0;
  let completed = 0;
  const runners = Array.from(
    { length: Math.min(concurrency, Math.max(1, tasks.length)) },
    async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= tasks.length) return;
        results[index] = await worker(tasks[index], index);
        completed += 1;
        if (
          completed === tasks.length ||
          completed % 10 === 0 ||
          results[index]?.status === "failed"
        ) {
          process.stdout.write(
            `${JSON.stringify({ phase: "download", completed, total: tasks.length, failed: results.filter((item) => item?.status === "failed").length })}\n`,
          );
        }
      }
    },
  );
  await Promise.all(runners);
  return results;
}

async function findLegacyMapping(root, projectUuid) {
  if (!(await pathExists(root))) return null;
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = join(root, entry.name, "cowork-mapping.json");
    if (!(await pathExists(candidate))) continue;
    try {
      const mapping = JSON.parse(await readFile(candidate, "utf8"));
      if (mapping.sourceProjectUuid === projectUuid) return mapping;
    } catch {
      // Ignore unrelated or malformed legacy bundles.
    }
  }
  return null;
}

function normalizeProject(project) {
  return {
    schemaVersion: 1,
    sourceProjectUuid: project.uuid,
    name: project.name,
    description: project.description ?? "",
    promptTemplate: project.prompt_template ?? "",
    createdAt: project.created_at,
    updatedAt: project.updated_at,
    docs: (project.docs ?? []).map((document) => ({
      fileUuid: document.uuid,
      fileName: document.filename,
      extractedContent: document.content ?? "",
      createdAt: document.created_at ?? null,
      recoveryStatus: "extracted-content-only",
    })),
  };
}

async function writeProjectBundle(context) {
  const {
    options,
    project,
    memberRows,
    conversations,
    outputAssetsByConversation,
    bundleRoot,
  } = context;
  const normalized = conversations.map((conversation) =>
    normalizeConversation(
      conversation,
      project.uuid,
      outputAssetsByConversation.get(conversation.uuid) ?? new Map(),
    ),
  );
  await writeJsonAtomic(join(bundleRoot, "project.json"), normalizeProject(project));
  await writeJsonAtomic(join(bundleRoot, "project-conversations.json"), {
    organizationId: options.organizationId,
    projectId: project.uuid,
    fetchedAt: new Date().toISOString(),
    conversations: memberRows,
  });
  for (const conversation of normalized) {
    await writeJsonAtomic(
      join(
        bundleRoot,
        "conversations",
        conversation.sourceConversationUuid,
        "conversation.json",
      ),
      conversation,
    );
  }
  const failedOutputs = normalized.flatMap((conversation) =>
    conversation.outputs
      .filter((output) => output.asset.status !== "downloaded")
      .map((output) => ({
        conversationUuid: conversation.sourceConversationUuid,
        fileUuid: output.uuid,
        fileName: output.fileName,
        error: output.asset.error ?? "Unavailable",
      })),
  );
  const sourceStatistics = collectStatistics(conversations);
  const statistics = {
    messages: sourceStatistics.messages,
    thinking: sourceStatistics.thinking,
    toolUse: sourceStatistics.toolUse,
    toolResult: sourceStatistics.toolResult,
    uploads: sourceStatistics.uploads,
    outputs: sourceStatistics.outputs,
  };
  const outputValidation = await validateOutputAssets({
    bundleRoot,
    conversations: normalized,
    scopeLabel: project.name,
  });
  const manifest = {
    schemaVersion: 1,
    bundleType: "claude-project-recovery",
    preparedAt: new Date().toISOString(),
    organizationId: options.organizationId,
    sourceProjectUuid: project.uuid,
    projectName: project.name,
    conversationCount: normalized.length,
    conversationUuids: normalized.map(
      (conversation) => conversation.sourceConversationUuid,
    ),
    statistics,
    outputDownloadsComplete: outputValidation.outputDownloadsComplete,
    originalOutputsComplete: outputValidation.originalOutputsComplete,
    recoveryOutputsComplete: outputValidation.recoveryOutputsComplete,
    outputs: outputValidation.outputs,
    outputTasks: outputValidation.outputTasks,
    failedOutputs,
    excludedDeletedConversations: true,
  };
  await writeJsonAtomic(join(bundleRoot, "manifest.json"), manifest);
  await writeJsonAtomic(join(bundleRoot, "reports", "validation.json"), {
    preparedAt: manifest.preparedAt,
    projectEndpointCount: memberRows.length,
    matchedExportCount: conversations.length,
    outputDownloadsComplete: manifest.outputDownloadsComplete,
    failedOutputs,
    statistics,
  });
  const deterministic = createProjectMapping(
    options.organizationId,
    project,
    conversations,
  );
  const legacy = await findLegacyMapping(options.legacyBundleRoot, project.uuid);
  const mapping = legacy
    ? {
        ...deterministic,
        ...legacy,
        sessions: { ...deterministic.sessions, ...(legacy.sessions ?? {}) },
        importedFromLegacyBundle: true,
      }
    : deterministic;
  await writeJsonAtomic(join(bundleRoot, "cowork-mapping.json"), mapping);
  return { manifest, mapping };
}

async function writeStandaloneBundle(context) {
  const {
    options,
    conversation,
    outputAssets,
    bundleRoot,
    classification,
  } = context;
  const normalized = normalizeConversation(conversation, null, outputAssets);
  normalized.project = {
    sourceProjectUuid: null,
    status: classification,
    evidence:
      classification === "confirmed-standalone"
        ? "authenticated-account-conversation-list"
        : classification === "unclassified"
          ? "membership-scope-or-request-incomplete"
          : "not-returned-by-account-or-project-conversation-endpoints",
  };
  const failedOutputs = normalized.outputs
    .filter((output) => output.asset.status !== "downloaded")
    .map((output) => ({
      fileUuid: output.uuid,
      fileName: output.fileName,
      error: output.asset.error ?? "Unavailable",
    }));
  const sourceStatistics = collectStatistics([conversation]);
  const outputValidation = await validateOutputAssets({
    bundleRoot,
    conversations: [normalized],
    scopeLabel: conversation.name ?? "Conversation",
  });
  const manifest = {
    schemaVersion: 1,
    bundleType: "claude-conversation-recovery",
    preparedAt: new Date().toISOString(),
    organizationId: options.organizationId,
    sourceConversationUuid: conversation.uuid,
    title: conversation.name ?? "",
    classification,
    statistics: sourceStatistics,
    outputDownloadsComplete: outputValidation.outputDownloadsComplete,
    originalOutputsComplete: outputValidation.originalOutputsComplete,
    recoveryOutputsComplete: outputValidation.recoveryOutputsComplete,
    outputs: outputValidation.outputs,
    outputTasks: outputValidation.outputTasks,
    failedOutputs,
  };
  await writeJsonAtomic(join(bundleRoot, "conversation.json"), normalized);
  await writeJsonAtomic(join(bundleRoot, "manifest.json"), manifest);
  if (classification !== "unclassified") {
    await writeJsonAtomic(
      join(bundleRoot, "cowork-mapping.json"),
      createStandaloneMapping(options.organizationId, conversation),
    );
  }
  return manifest;
}

async function inventoryAccount(options, session, source = null) {
  source ??= await readSource(options);
  const auth = await readAccountThroughSession(
    options,
    options.selectedProjects,
    session,
  );
  const membership = buildMembership(auth.membership, source.conversations);
  assertExportMembershipComplete(options, membership);
  const classified = classifyAccountConversations(
    options,
    source,
    auth,
    membership,
  );
  const projectSummary = auth.membership.map((project) => ({
    projectId: project.projectId,
    projectName: project.projectName,
    status: project.status,
    attempts: project.attempts,
    httpStatus: project.httpStatus,
    errorCode: project.errorCode,
    causeCode: project.causeCode,
    conversationCount: project.rows?.length ?? 0,
  }));
  return {
    ok: true,
    complete:
      auth.membershipComplete &&
      classified.unclassified.length === 0 &&
      membership.missingFromExport.length === 0,
    phase: "inventory",
    organizationId: options.organizationId,
    organizationSource: options.organizationResolution.source,
    organizationDiagnostics: options.organizationResolution.diagnostics,
    exportSource: options.exportSourceReport,
    projectCount: options.selectedProjects.length,
    conversationCount: source.conversations.length,
    confirmedProjectConversationCount: membership.projectByConversation.size,
    exportOnlyConversationCount: classified.unavailableExportOnly.length,
    activeConversationEndpoint: {
      status: auth.activeConversations.status,
      attempts: auth.activeConversations.attempts,
      httpStatus: auth.activeConversations.httpStatus,
      errorCode: auth.activeConversations.errorCode,
      causeCode: auth.activeConversations.causeCode,
      rowCount: auth.activeConversations.rows.length,
    },
    membershipStatus: auth.membershipStatus,
    membershipComplete: auth.membershipComplete,
    membershipEvidence: membershipEvidence(options, auth),
    projectMembershipFailures: auth.failures,
    unclassifiedConversationCount: classified.unclassified.length,
    unclassifiedConversationUuids: classified.unclassified.map(
      (conversation) => conversation.uuid,
    ),
    confirmedStandaloneConversationCount: classified.confirmedStandalone.length,
    projects: projectSummary,
    missingFromExport: membership.missingFromExport,
    authProvider: session?.provider.kind ?? null,
  };
}

async function buildPreparedAccount(options, session, source = null) {
  await mkdir(options.bundleDir, { recursive: true });
  source ??= await readSource(options);
  const auth = await readAccountThroughSession(
    options,
    options.selectedProjects,
    session,
  );
  const membership = buildMembership(auth.membership, source.conversations);
  assertExportMembershipComplete(options, membership);
  const classified = classifyAccountConversations(
    options,
    source,
    auth,
    membership,
  );
  const selectedProjects = options.selectedProjects;
  const selectedProjectIds = new Set(selectedProjects.map((project) => project.uuid));
  const confirmedStandalone = classified.confirmedStandalone;
  const unavailableExportOnly = classified.unavailableExportOnly;
  const unclassifiedIds = new Set(
    classified.unclassified.map((conversation) => conversation.uuid),
  );
  let selectedAdditional;
  if (options.conversations === "confirmed-standalone") {
    selectedAdditional = confirmedStandalone;
  } else if (options.conversations === "export-only") {
    selectedAdditional = unavailableExportOnly;
  } else if (options.conversations === "all") {
    selectedAdditional = source.conversations;
  } else if (options.conversations === "none") {
    selectedAdditional = [];
  } else {
    selectedAdditional = resolveSelection(
      options.conversations,
      source.conversations,
      "conversation",
    );
  }
  const selectedConversationIds = new Set(
    selectedAdditional.map((conversation) => conversation.uuid),
  );
  for (const [conversationUuid, projectUuid] of membership.projectByConversation) {
    if (selectedProjectIds.has(projectUuid)) selectedConversationIds.add(conversationUuid);
  }
  const selectedConversations = source.conversations.filter((conversation) =>
    selectedConversationIds.has(conversation.uuid),
  );
  const tasks = [];
  const taskByKey = new Map();
  const outputAssetsByConversation = new Map();
  for (const conversation of selectedConversations) {
    const projectUuid = membership.projectByConversation.get(conversation.uuid) ?? null;
    if (projectUuid && !selectedProjectIds.has(projectUuid)) continue;
    const bundleRoot = projectUuid
      ? join(options.bundleDir, "projects", projectUuid)
      : unclassifiedIds.has(conversation.uuid)
        ? join(options.bundleDir, "unclassified", conversation.uuid)
        : join(options.bundleDir, "standalone", conversation.uuid);
    const resources = uniqueBy(
      collectLocalResources(conversation.chat_messages ?? []),
      (item) => item.uuid,
    );
    const assetMap = new Map();
    outputAssetsByConversation.set(conversation.uuid, assetMap);
    for (const output of resources) {
      const destination = join(
        bundleRoot,
        "assets",
        "outputs",
        conversation.uuid,
        output.fileName,
      );
      const taskKey = `${conversation.uuid}\0${output.remotePath}`;
      const existingTask = taskByKey.get(taskKey);
      if (existingTask) {
        existingTask.targets.push({ assetMap, fileUuid: output.uuid });
      } else {
        const task = {
          conversationUuid: conversation.uuid,
          fetchKey: outputFetchKey(conversation.uuid, output.remotePath),
          output,
          bundleRoot,
          destination,
          relativePath: relativePosix(bundleRoot, destination),
          targets: [{ assetMap, fileUuid: output.uuid }],
        };
        taskByKey.set(taskKey, task);
        tasks.push(task);
      }
    }
  }
  const resourceReferences = tasks.reduce(
    (total, task) => total + task.targets.length,
    0,
  );
  let downloadResults;
  if (options.membershipPolicy === "offline") {
    downloadResults = [];
    for (const task of tasks) {
      const asset = {
        status: "blocked",
        relativePath: null,
        errorCode: "OFFLINE_RECOVERY_NOT_ATTEMPTED",
        error: "Online output recovery was not attempted in offline mode",
        provenance: taskProvenance(task, false),
      };
      for (const target of task.targets) {
        target.assetMap.set(target.fileUuid, asset);
      }
    }
    process.stdout.write(
      `${JSON.stringify({ phase: "prepare", mode: "offline", projects: selectedProjects.length, conversations: selectedConversations.length, resourceReferences, downloadTasks: 0, blocked: resourceReferences })}\n`,
    );
  } else {
    process.stdout.write(
      `${JSON.stringify({ phase: "prepare", mode: "online", projects: selectedProjects.length, conversations: selectedConversations.length, resourceReferences, downloadTasks: tasks.length })}\n`,
    );
    downloadResults = await runPool(
      tasks,
      options.concurrency,
      async (task) => {
        const result = await downloadTask(task, session, options);
        const asset = {
          ...result,
          provenance: taskProvenance(task, true),
        };
        for (const target of task.targets) {
          target.assetMap.set(target.fileUuid, asset);
        }
        return asset;
      },
    );
  }
  const projectEntries = [];
  for (const project of selectedProjects) {
    const apiProject = auth.membership.find(
      (item) => item.projectId === project.uuid,
    );
    const projectConversations = apiProject.rows
      .map((row) => membership.conversationById.get(row.uuid))
      .filter(Boolean);
    const bundleRoot = join(options.bundleDir, "projects", project.uuid);
    const written = await writeProjectBundle({
      options,
      project,
      memberRows: apiProject.rows,
      conversations: projectConversations,
      outputAssetsByConversation,
      bundleRoot,
    });
    const contextRoot = join(bundleRoot, "context");
    let contextCaptureError = null;
    let contextResult;
    if (options.membershipPolicy === "offline") {
      contextResult = await captureProjectContext({
        exportDir: options.exportDir,
        organizationId: options.organizationId,
        organizationResolution: options.organizationResolution,
        projectId: project.uuid,
        outDir: contextRoot,
        timeoutMs: options.timeoutMs,
        force: true,
        offline: true,
      });
    } else {
      try {
        contextResult = await captureProjectContext({
          exportDir: options.exportDir,
          organizationId: options.organizationId,
          organizationResolution: options.organizationResolution,
          projectId: project.uuid,
          outDir: contextRoot,
          timeoutMs: options.timeoutMs,
          force: true,
          offline: false,
          session,
        });
      } catch (error) {
        contextCaptureError = safeErrorResult(error).code;
        contextResult = await captureProjectContext({
          exportDir: options.exportDir,
          organizationId: options.organizationId,
          organizationResolution: options.organizationResolution,
          projectId: project.uuid,
          outDir: contextRoot,
          timeoutMs: options.timeoutMs,
          force: true,
          offline: true,
        });
      }
    }
    const contextManifest = JSON.parse(
      await readFile(join(contextRoot, "manifest.json"), "utf8"),
    );
    const contextValidation = await validateProjectContext(contextRoot);
    if (!contextValidation.ok) {
      throw new Error(`Project context validation failed: ${project.name}`);
    }
    written.manifest.projectContext = {
      bundlePath: "context",
      complete: contextResult.complete,
      exportDocuments: contextManifest.docs.length,
      binaryKnowledgeFiles: contextManifest.online?.files?.length ?? 0,
      unresolvedKnowledgeFiles:
        contextManifest.online?.unresolvedFiles?.length ?? 0,
      captureError: contextCaptureError,
    };
    await writeJsonAtomic(join(bundleRoot, "manifest.json"), written.manifest);
    projectEntries.push({
      sourceProjectUuid: project.uuid,
      name: project.name,
      membershipStatus: apiProject.status,
      membershipAttempts: apiProject.attempts,
      membershipHttpStatus: apiProject.httpStatus,
      membershipErrorCode: apiProject.errorCode,
      membershipCauseCode: apiProject.causeCode,
      bundlePath: relativePosix(options.bundleDir, bundleRoot),
      conversationUuids: projectConversations.map(
        (conversation) => conversation.uuid,
      ),
      outputDownloadsComplete: written.manifest.outputDownloadsComplete,
      originalOutputsComplete: written.manifest.originalOutputsComplete,
      recoveryOutputsComplete: written.manifest.recoveryOutputsComplete,
      outputTasks: written.manifest.outputTasks,
      contextPath: relativePosix(options.bundleDir, contextRoot),
      contextComplete: contextResult.complete,
      contextCaptureError,
      contextStatistics: {
        exportDocuments: contextManifest.docs.length,
        binaryKnowledgeFiles: contextManifest.online?.files?.length ?? 0,
        unresolvedKnowledgeFiles:
          contextManifest.online?.unresolvedFiles?.length ?? 0,
      },
    });
  }
  const standaloneEntries = [];
  const unclassifiedEntries = [];
  for (const conversation of selectedConversations) {
    if (membership.projectByConversation.has(conversation.uuid)) continue;
    const classification = unclassifiedIds.has(conversation.uuid)
      ? "unclassified"
      : confirmedStandalone.some((item) => item.uuid === conversation.uuid)
        ? "confirmed-standalone"
        : "export-only";
    const bundleRoot = join(
      options.bundleDir,
      classification === "unclassified" ? "unclassified" : "standalone",
      conversation.uuid,
    );
    const standaloneManifest = await writeStandaloneBundle({
      options,
      conversation,
      outputAssets:
        outputAssetsByConversation.get(conversation.uuid) ?? new Map(),
      bundleRoot,
      classification,
    });
    const entry = {
      sourceConversationUuid: conversation.uuid,
      title: conversation.name ?? "",
      classification,
      bundlePath: relativePosix(options.bundleDir, bundleRoot),
      outputDownloadsComplete: standaloneManifest.outputDownloadsComplete,
      originalOutputsComplete: standaloneManifest.originalOutputsComplete,
      recoveryOutputsComplete: standaloneManifest.recoveryOutputsComplete,
      outputTasks: standaloneManifest.outputTasks,
    };
    if (classification === "unclassified") unclassifiedEntries.push(entry);
    else standaloneEntries.push(entry);
  }
  const includedUnclassifiedIds = new Set(
    unclassifiedEntries.map((conversation) => conversation.sourceConversationUuid),
  );
  for (const conversation of classified.unclassified) {
    if (includedUnclassifiedIds.has(conversation.uuid)) continue;
    unclassifiedEntries.push({
      sourceConversationUuid: conversation.uuid,
      title: conversation.name ?? "",
      classification: "unclassified",
      bundlePath: null,
      outputDownloadsComplete: false,
      included: false,
    });
  }
  await mkdir(join(options.bundleDir, "account"), { recursive: true });
  for (const name of ["users.json", "memories.json"]) {
    const sourcePath = join(options.exportDir, name);
    if (await pathExists(sourcePath)) {
      await copyFile(sourcePath, join(options.bundleDir, "account", name));
    }
  }
  const failedDownloads = tasks.flatMap((task, index) =>
    downloadResults[index]?.status === "failed"
      ? [
          {
            conversationUuid: task.conversationUuid,
            fileUuids: task.targets.map((target) => target.fileUuid),
            fileName: task.output.fileName,
            error: downloadResults[index].error,
          },
        ]
      : [],
  );
  const statistics = collectStatistics(selectedConversations);
  const manifest = {
    schemaVersion: 1,
    bundleType: "claude-account-recovery",
    preparedAt: new Date().toISOString(),
    organizationId: options.organizationId,
    organizationSource: options.organizationResolution.source,
    organizationDiagnostics: options.organizationResolution.diagnostics,
    sourceExportDirectoryName: basename(options.exportDir),
    sourceExportArchiveName: options.exportArchivePath
      ? basename(options.exportArchivePath)
      : null,
    selection: {
      projects: options.projects,
      conversations: options.conversations,
    },
    capabilities: {
      projectContext: "embedded-v1",
      offlineImport: true,
      dataOnlyPackage: true,
      runtimeIncluded: false,
    },
    statistics,
    projectCount: projectEntries.length,
    projectConversationCount: membership.projectByConversation.size,
    standaloneConversationCount: standaloneEntries.length,
    confirmedStandaloneConversationCount: standaloneEntries.filter(
      (conversation) => conversation.classification === "confirmed-standalone",
    ).length,
    exportOnlyUnavailableConversationCount: standaloneEntries.filter(
      (conversation) => conversation.classification === "export-only",
    ).length,
    projects: projectEntries,
    standalone: standaloneEntries,
    membershipStatus: auth.membershipStatus,
    membershipComplete: auth.membershipComplete,
    membershipEvidence: membershipEvidence(options, auth),
    projectMembershipFailures: auth.failures,
    unclassifiedConversations: unclassifiedEntries,
    activeRecoveryComplete:
      projectEntries.every(
        (project) =>
          project.outputDownloadsComplete && project.contextComplete,
      ) &&
      standaloneEntries
        .filter(
          (conversation) =>
            conversation.classification === "confirmed-standalone",
        )
        .every((conversation) => conversation.outputDownloadsComplete) &&
      unclassifiedEntries.length === 0,
    outputDownloadsComplete: failedDownloads.length === 0,
    projectContextsComplete: projectEntries.every(
      (project) => project.contextComplete,
    ),
    projectContextCount: projectEntries.filter((project) => project.contextPath)
      .length,
    failedDownloads,
  };
  await writeJsonAtomic(join(options.bundleDir, "manifest.json"), manifest);
  const preparedValidation = await validateAccountRoot(options.bundleDir, manifest);
  Object.assign(manifest, {
    complete: preparedValidation.complete,
    activeComplete: preparedValidation.activeComplete,
    activeRecoveryComplete: preparedValidation.activeRecoveryComplete,
    originalOutputsComplete: preparedValidation.originalOutputsComplete,
    recoveryOutputsComplete: preparedValidation.recoveryOutputsComplete,
    outputDownloadsComplete: preparedValidation.outputDownloadsComplete,
    projectContextsComplete: preparedValidation.projectContextsComplete,
    outputs: preparedValidation.outputs,
    activeOutputs: preparedValidation.activeOutputs,
    outputTasks: preparedValidation.outputTasks,
    projectContexts: preparedValidation.projectContexts,
  });
  await writeJsonAtomic(join(options.bundleDir, "manifest.json"), manifest);
  await writeJsonAtomic(join(options.bundleDir, "reports", "membership.json"), {
    fetchedAt: manifest.preparedAt,
    projects: auth.membership,
    membershipStatus: auth.membershipStatus,
    membershipComplete: auth.membershipComplete,
    membershipEvidence: manifest.membershipEvidence,
    projectMembershipFailures: auth.failures,
    confirmedProjectConversationCount: membership.projectByConversation.size,
    exportOnlyConversationUuids: unavailableExportOnly.map(
      (conversation) => conversation.uuid,
    ),
    confirmedStandaloneConversationUuids: confirmedStandalone.map(
      (conversation) => conversation.uuid,
    ),
    unavailableExportOnlyConversationUuids: unavailableExportOnly.map(
      (conversation) => conversation.uuid,
    ),
    unclassifiedConversationUuids: classified.unclassified.map(
      (conversation) => conversation.uuid,
    ),
    missingFromExport: membership.missingFromExport,
  });
  await writeJsonAtomic(join(options.bundleDir, "reports", "downloads.json"), {
    total: preparedValidation.outputTasks.downloadTasks,
    downloaded: downloadResults.filter((item) => item.status === "downloaded").length,
    failed: failedDownloads,
    outputs: preparedValidation.outputs,
    outputTasks: preparedValidation.outputTasks,
  });
  const importGuide = `# Claude account recovery package\n\n` +
    `This package contains ${projectEntries.length} independent Project bundles and ` +
    `${standaloneEntries.length} standalone conversation bundles. Each selected Project ` +
    `also contains its self-validating native context package. Import is local-only and ` +
    `does not require the original export or browser session.\n\n` +
    `## List\n\n\`\`\`bash\nclaude-recoverer account list --package /path/to/package-or.zip\n\`\`\`\n\n` +
    `## Import everything confirmed active\n\n\`\`\`bash\nclaude-recoverer account import --package /path/to/package-or.zip --projects all --conversations confirmed-standalone\n\`\`\`\n\n` +
    `Export-only conversations are retained in the package but are not included by that command.\n\n` +
    `## Import selected Projects or standalone conversations\n\n` +
    `Use comma-separated UUIDs or exact names/titles with --projects and --conversations.\n`;
  await writeTextAtomic(join(options.bundleDir, "IMPORT.md"), importGuide);
  return {
    ok: true,
    complete: manifest.complete,
    activeComplete: manifest.activeComplete,
    phase: "prepare",
    bundleDir: options.bundleDir,
    projectCount: projectEntries.length,
    conversationCount: selectedConversations.length,
    standaloneConversationCount: standaloneEntries.length,
    unclassifiedConversationCount: unclassifiedEntries.length,
    statistics,
    outputDownloadsComplete: manifest.outputDownloadsComplete,
    originalOutputsComplete: manifest.originalOutputsComplete,
    recoveryOutputsComplete: manifest.recoveryOutputsComplete,
    outputs: manifest.outputs,
    outputTasks: manifest.outputTasks,
    projectContextsComplete: manifest.projectContextsComplete,
    projectContexts: manifest.projectContexts,
    projectContextCount: manifest.projectContextCount,
    failedDownloads,
  };
}

async function prepareAccount(options, session, source = null) {
  if (options.destinationParent) {
    const parentDetails = await stat(options.destinationParent).catch(() => null);
    if (!parentDetails?.isDirectory()) {
      throw new RecoveryError("Destination parent must be an existing directory", {
        status: "needsInput",
        code: "PACKAGE_DESTINATION_PARENT_INVALID",
        diagnostics: { safeToDelete: false },
      });
    }
  }
  const destination = options.bundleDir ?? join(
    options.destinationParent,
    `claude-account-recovery-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`,
  );
  const transaction = await stageDirectoryTransaction({
    destination,
    force: options.force,
    build: async (stageDir) => buildPreparedAccount(
      { ...options, bundleDir: stageDir, force: false },
      session,
      source,
    ),
    validate: async (stageDir) => {
      const manifest = JSON.parse(
        await readFile(join(stageDir, "manifest.json"), "utf8"),
      );
      return validateAccountRoot(stageDir, manifest);
    },
  });
  return {
    ...transaction.value,
    bundleDir: destination,
    validation: { ...transaction.validation, root: destination },
    exportSource: options.exportSourceReport,
  };
}

async function findAccountManifest(root, depth = 0) {
  const candidate = join(root, "manifest.json");
  if (await pathExists(candidate)) {
    try {
      const manifest = JSON.parse(await readFile(candidate, "utf8"));
      if (manifest.bundleType === "claude-account-recovery") {
        return { root, manifest };
      }
    } catch {
      // Search children.
    }
  }
  if (depth >= 2) return null;
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await findAccountManifest(join(root, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

async function openPackage(packagePath) {
  const packageStats = await stat(packagePath);
  if (packageStats.isDirectory()) {
    const found = await findAccountManifest(packagePath);
    if (!found) throw new Error("Account manifest not found in package directory");
    return { ...found, cleanup: async () => {} };
  }
  if (extname(packagePath).toLowerCase() !== ".zip") {
    throw new Error("--package must be a package directory or ZIP");
  }
  const extractionRoot = await mkdtemp(
    join(tmpdir(), "claude-account-recovery-import-"),
  );
  try {
    await extractZip(packagePath, extractionRoot);
  } catch (error) {
    await rm(extractionRoot, { recursive: true, force: true });
    throw error;
  }
  const found = await findAccountManifest(extractionRoot);
  if (!found) {
    await rm(extractionRoot, { recursive: true, force: true });
    throw new Error("Account manifest not found inside ZIP");
  }
  return {
    ...found,
    cleanup: () => rm(extractionRoot, { recursive: true, force: true }),
  };
}

function projectContextTerminal(project, contextManifest) {
  const evidence = String(project.contextCaptureError ?? "");
  if (/\b(?:401|403)\b/.test(evidence) || /AUTH|PERMISSION|BLOCKED|OFFLINE/i.test(evidence)) {
    return "blocked";
  }
  if (!contextManifest || contextManifest.online == null) return "missing";
  if (
    (contextManifest.online.unresolvedFiles?.length ?? 0) > 0 ||
    (contextManifest.online.unresolvedDocs?.length ?? 0) > 0
  ) {
    return "missing";
  }
  return project.contextCaptureError ? "failed" : "missing";
}

async function validateProjectContextEntry(root, project) {
  const label = `Project context: ${project.name}`;
  if (!project.contextPath) {
    return { errors: [], complete: false, terminal: "missing", label };
  }
  const manifestReference = await validatePackageReference({
    root,
    relativePath: `${project.contextPath}/manifest.json`,
    requireHash: false,
    label: `${label} manifest`,
  });
  if (!manifestReference.ok) {
    return { errors: manifestReference.errors, complete: false, terminal: "failed", label };
  }
  const contextRoot = join(root, project.contextPath);
  let contextManifest;
  try {
    contextManifest = JSON.parse(await readFile(manifestReference.path, "utf8"));
  } catch (error) {
    return {
      errors: [`${label}: invalid manifest (${error.message})`],
      complete: false,
      terminal: "failed",
      label,
    };
  }
  const errors = [];
  if (contextManifest.bundleType !== "claude-project-context") {
    errors.push(`${label}: unsupported manifest type`);
  }
  if (contextManifest.schemaVersion !== 1) {
    errors.push(`${label}: unsupported schema`);
  }
  if (!contextManifest.memory || typeof contextManifest.memory !== "object") {
    errors.push(`${label}: memory reference is missing`);
  }
  if (
    !contextManifest.instructions ||
    typeof contextManifest.instructions !== "object"
  ) {
    errors.push(`${label}: instructions reference is missing`);
  }
  if (!Array.isArray(contextManifest.docs)) {
    errors.push(`${label}: docs references must be an array`);
  }
  if (
    contextManifest.online !== null &&
    contextManifest.online !== undefined &&
    !Array.isArray(contextManifest.online.files)
  ) {
    errors.push(`${label}: online file references must be an array`);
  }
  if (contextManifest.projectId !== project.sourceProjectUuid) {
    errors.push(`${label}: Project UUID mismatch`);
  }
  if (contextManifest.projectName !== project.name) {
    errors.push(`${label}: Project name mismatch`);
  }
  if (
    typeof project.contextComplete === "boolean" &&
    contextManifest.complete !== project.contextComplete
  ) {
    errors.push(`${label}: completeness mismatch`);
  }
  const references = [
    contextManifest.memory,
    contextManifest.instructions,
    ...(Array.isArray(contextManifest.docs) ? contextManifest.docs : []),
    ...(Array.isArray(contextManifest.online?.files)
      ? contextManifest.online.files
      : []),
  ].filter(Boolean);
  for (const asset of references) {
    const result = await validatePackageReference({
      root: contextRoot,
      relativePath: asset.relativePath,
      expectedBytes: asset.bytes,
      expectedSha256: asset.sha256,
      requireHash: true,
      label: `${label} / ${asset.fileName ?? asset.relativePath ?? "asset"}`,
    });
    errors.push(...result.errors);
  }
  if (errors.length === 0) {
    try {
      const existing = await validateProjectContext(contextRoot);
      if (!existing.ok) errors.push(`${label}: integrity validation failed`);
    } catch (error) {
      errors.push(`${label}: ${error.message}`);
    }
  }
  const complete = errors.length === 0 && contextManifest.complete === true;
  return {
    errors,
    complete,
    terminal: complete ? "downloaded" : projectContextTerminal(project, contextManifest),
    label,
  };
}

function assertCompletenessRequirements(validation, options) {
  if (!validation.ok) return;
  const diagnostics = {
    complete: validation.complete,
    activeComplete: validation.activeComplete,
    originalOutputsComplete: validation.originalOutputsComplete,
    recoveryOutputsComplete: validation.recoveryOutputsComplete,
    projectContextsComplete: validation.projectContextsComplete,
    outputs: validation.outputs,
    projectContexts: validation.projectContexts,
  };
  if (options.requireComplete && !validation.complete) {
    throw new RecoveryError("Recovery package is incomplete", {
      status: "incomplete",
      code: "PACKAGE_INCOMPLETE",
      diagnostics,
    });
  }
  if (options.requireOriginal && !validation.originalOutputsComplete) {
    throw new RecoveryError("Original output binaries are incomplete", {
      status: "incomplete",
      code: "ORIGINAL_OUTPUTS_INCOMPLETE",
      diagnostics,
    });
  }
  if (
    options.requireProjectContextComplete &&
    !validation.projectContextsComplete
  ) {
    throw new RecoveryError("Project contexts are incomplete", {
      status: "incomplete",
      code: "PROJECT_CONTEXTS_INCOMPLETE",
      diagnostics,
    });
  }
}

async function readValidatedConversation(root, bundlePath, label) {
  const reference = await validatePackageReference({
    root,
    relativePath: `${bundlePath}/conversation.json`,
    requireHash: false,
    label,
  });
  if (!reference.ok) return { errors: reference.errors, conversation: null };
  try {
    return {
      errors: [],
      conversation: JSON.parse(await readFile(reference.path, "utf8")),
    };
  } catch (error) {
    return { errors: [`${label}: invalid JSON (${error.message})`], conversation: null };
  }
}

async function validateAccountRoot(root, manifest) {
  const errors = [];
  const incomplete = [];
  const activeIncomplete = [];
  const allOutputStatistics = [];
  const activeOutputStatistics = [];
  const allOutputTaskStatistics = [];
  const projectContexts = emptyProjectContextStatistics();
  let outputValidationOk = true;
  if (manifest.schemaVersion !== 1) {
    errors.push(`Unsupported account package schema: ${manifest.schemaVersion}`);
  }
  if (manifest.bundleType !== "claude-account-recovery") {
    errors.push(`Unsupported account package type: ${manifest.bundleType}`);
  }
  for (const property of ["projects", "standalone"]) {
    if (!Array.isArray(manifest[property])) {
      errors.push(`Account manifest ${property} must be an array`);
    }
  }
  if (
    manifest.unclassifiedConversations !== undefined &&
    !Array.isArray(manifest.unclassifiedConversations)
  ) {
    errors.push("Account manifest unclassifiedConversations must be an array");
  }
  for (const project of manifest.projects ?? []) {
    let result = null;
    const bundleManifest = await validatePackageReference({
      root,
      relativePath: `${project.bundlePath}/manifest.json`,
      requireHash: false,
      label: `Project bundle: ${project.name}`,
    });
    if (!bundleManifest.ok) {
      errors.push(...bundleManifest.errors);
      outputValidationOk = false;
    } else {
      try {
        result = await validateBundle({ bundleDir: join(root, project.bundlePath) });
        if (!result.ok) {
          errors.push(...result.errors.map((error) => `${project.name}: ${error}`));
          outputValidationOk = false;
        }
      } catch (error) {
        errors.push(`${project.name}: ${error.message}`);
        outputValidationOk = false;
      }
    }
    if (result?.outputs) {
      allOutputStatistics.push(result.outputs);
      activeOutputStatistics.push(result.outputs);
      allOutputTaskStatistics.push(result.outputTasks);
    }
    if (!result?.recoveryOutputsComplete) {
      const label = `Project outputs: ${project.name}`;
      incomplete.push(label, ...(result?.incomplete ?? []));
      activeIncomplete.push(label, ...(result?.incomplete ?? []));
    }
    projectContexts.projectsTotal += 1;
    const context = await validateProjectContextEntry(root, project);
    errors.push(...context.errors);
    projectContexts[context.terminal] += 1;
    if (context.complete) {
      projectContexts.projectsComplete += 1;
    } else {
      projectContexts.projectsIncomplete += 1;
      incomplete.push(context.label);
      activeIncomplete.push(context.label);
    }
  }
  for (const standalone of manifest.standalone ?? []) {
    const loaded = await readValidatedConversation(
      root,
      standalone.bundlePath,
      `Conversation bundle: ${standalone.title}`,
    );
    errors.push(...loaded.errors);
    if (!loaded.conversation) {
      outputValidationOk = false;
      continue;
    }
    const bundleRoot = join(root, standalone.bundlePath);
    const result = await validateOutputAssets({
      bundleRoot,
      conversations: [loaded.conversation],
      scopeLabel: `Conversation: ${standalone.title}`,
    });
    errors.push(...result.errors);
    if (!result.ok) outputValidationOk = false;
    allOutputStatistics.push(result.outputs);
    allOutputTaskStatistics.push(result.outputTasks);
    if (standalone.classification === "confirmed-standalone") {
      activeOutputStatistics.push(result.outputs);
    }
    if (!result.recoveryOutputsComplete) {
      incomplete.push(...result.incomplete);
      if (standalone.classification === "confirmed-standalone") {
        activeIncomplete.push(...result.incomplete);
      }
    }
  }
  for (const conversation of manifest.unclassifiedConversations ?? []) {
    const label = `Unclassified conversation: ${conversation.title}`;
    incomplete.push(label);
    activeIncomplete.push(label);
    if (!conversation.bundlePath) continue;
    const loaded = await readValidatedConversation(
      root,
      conversation.bundlePath,
      `Unclassified bundle: ${conversation.title}`,
    );
    errors.push(...loaded.errors);
    if (!loaded.conversation) {
      outputValidationOk = false;
      continue;
    }
    const result = await validateOutputAssets({
      bundleRoot: join(root, conversation.bundlePath),
      conversations: [loaded.conversation],
      scopeLabel: label,
    });
    errors.push(...result.errors);
    if (!result.ok) outputValidationOk = false;
    allOutputStatistics.push(result.outputs);
    allOutputTaskStatistics.push(result.outputTasks);
    incomplete.push(...result.incomplete);
    activeIncomplete.push(...result.incomplete);
  }
  if (manifest.membershipComplete === false) {
    const label = "Account membership evidence is incomplete";
    incomplete.push(label);
    activeIncomplete.push(label);
  }
  const derived = deriveAccountCompleteness({
    allOutputs: allOutputStatistics,
    activeOutputs: activeOutputStatistics,
    outputTasks: allOutputTaskStatistics,
    projectContexts,
    membershipComplete: manifest.membershipComplete,
    hasUnclassified: (manifest.unclassifiedConversations ?? []).length > 0,
  });
  const ok = errors.length === 0;
  const originalOutputsComplete =
    outputValidationOk && derived.originalOutputsComplete;
  const recoveryOutputsComplete =
    outputValidationOk && derived.recoveryOutputsComplete;
  const projectContextsComplete =
    errors.every((error) => !error.startsWith("Project context:")) &&
    derived.projectContextsComplete;
  const activeComplete =
    ok && derived.activeComplete && recoveryOutputsComplete && projectContextsComplete;
  const complete =
    ok && derived.complete && recoveryOutputsComplete && projectContextsComplete;
  return {
    ok,
    complete,
    activeComplete,
    activeRecoveryComplete: activeComplete,
    originalOutputsComplete,
    recoveryOutputsComplete,
    outputDownloadsComplete: originalOutputsComplete,
    projectContextsComplete,
    outputs: derived.outputs,
    activeOutputs: derived.activeOutputs,
    outputTasks: derived.outputTasks,
    projectContexts,
    phase: "validate",
    root,
    organizationId: manifest.organizationId,
    membershipStatus: manifest.membershipStatus ?? null,
    membershipComplete: manifest.membershipComplete ?? null,
    projectCount: (manifest.projects ?? []).length,
    projectContextCount: (manifest.projects ?? []).filter((project) => project.contextPath)
      .length,
    standaloneConversationCount: (manifest.standalone ?? []).length,
    unclassifiedConversationCount:
      (manifest.unclassifiedConversations ?? []).length,
    statistics: manifest.statistics,
    errors,
    incomplete: [...new Set(incomplete)],
    activeIncomplete: [...new Set(activeIncomplete)],
  };
}

async function validateAccount(options) {
  const opened = await openPackage(options.packagePath);
  try {
    const validation = await validateAccountRoot(opened.root, opened.manifest);
    assertCompletenessRequirements(validation, options);
    return validation;
  } finally {
    await opened.cleanup();
  }
}

async function listAccount(options) {
  const opened = await openPackage(options.packagePath);
  try {
    const validation = await validateAccountRoot(opened.root, opened.manifest);
    return {
      ok: validation.ok,
      phase: "list",
      organizationId: opened.manifest.organizationId,
      statistics: opened.manifest.statistics,
      activeRecoveryComplete: validation.activeRecoveryComplete,
      activeComplete: validation.activeComplete,
      complete: validation.complete,
      originalOutputsComplete: validation.originalOutputsComplete,
      recoveryOutputsComplete: validation.recoveryOutputsComplete,
      outputDownloadsComplete: validation.outputDownloadsComplete,
      outputs: validation.outputs,
      outputTasks: validation.outputTasks,
      activeOutputs: validation.activeOutputs,
      membershipStatus: opened.manifest.membershipStatus ?? null,
      membershipComplete: opened.manifest.membershipComplete ?? null,
      membershipEvidence: opened.manifest.membershipEvidence ?? null,
      projectMembershipFailures:
        opened.manifest.projectMembershipFailures ?? [],
      projectContextsComplete: validation.projectContextsComplete,
      projectContexts: validation.projectContexts,
      projects: (opened.manifest.projects ?? []).map((project) => ({
        id: project.sourceProjectUuid,
        name: project.name,
        conversations: project.conversationUuids.length,
        complete: project.outputDownloadsComplete,
        contextIncluded: Boolean(project.contextPath),
        contextComplete: project.contextComplete ?? null,
        contextStatistics: project.contextStatistics ?? null,
      })),
      standalone: (opened.manifest.standalone ?? []).map((conversation) => ({
        id: conversation.sourceConversationUuid,
        title: conversation.title,
        classification: conversation.classification ?? "export-only",
        complete: conversation.outputDownloadsComplete,
      })),
      unclassified: (opened.manifest.unclassifiedConversations ?? []).map(
        (conversation) => ({
          id: conversation.sourceConversationUuid,
          title: conversation.title,
          included: Boolean(conversation.bundlePath),
          complete: false,
        }),
      ),
    };
  } finally {
    await opened.cleanup();
  }
}

async function packAccount(options) {
  if (await pathExists(join(options.bundleDir, "tools"))) {
    throw new Error(
      "Refusing to pack a legacy tools directory; rebuild the data-only package",
    );
  }
  const manifest = JSON.parse(
    await readFile(join(options.bundleDir, "manifest.json"), "utf8"),
  );
  const validation = await validateAccountRoot(options.bundleDir, manifest);
  if (!validation.ok) {
    throw new Error(`Package validation failed: ${validation.errors.join("; ")}`);
  }
  assertCompletenessRequirements(validation, options);
  if (await pathExists(options.zipOut)) {
    if (!options.force) throw new Error(`ZIP already exists: ${options.zipOut}`);
    await unlink(options.zipOut);
  }
  const archive = await packDirectory(options.bundleDir, options.zipOut);
  const zipHash = archive.sha256;
  await writeTextAtomic(`${options.zipOut}.sha256`, `${zipHash}  ${basename(options.zipOut)}\n`);
  return {
    ok: true,
    phase: "pack",
    zip: options.zipOut,
    bytes: archive.bytes,
    sha256: zipHash,
    complete: validation.complete,
    activeComplete: validation.activeComplete,
    originalOutputsComplete: validation.originalOutputsComplete,
    recoveryOutputsComplete: validation.recoveryOutputsComplete,
    outputDownloadsComplete: validation.outputDownloadsComplete,
    projectContextsComplete: validation.projectContextsComplete,
    outputs: validation.outputs,
    outputTasks: validation.outputTasks,
    projectContexts: validation.projectContexts,
    incomplete: validation.incomplete,
    activeIncomplete: validation.activeIncomplete,
  };
}

export function selectManifestItems(spec, items, type) {
  const selectableItems = type === "conversation"
    ? items.filter((item) => item.classification !== "unclassified")
    : items;
  if (spec === "all") return [...selectableItems];
  if (type === "conversation" && spec === "confirmed-standalone") {
    return selectableItems.filter(
      (item) => item.classification === "confirmed-standalone",
    );
  }
  if (type === "conversation" && spec === "export-only") {
    return selectableItems.filter((item) => item.classification === "export-only");
  }
  if (spec === "none") return [];
  const tokens = spec.split(",").map((item) => item.trim()).filter(Boolean);
  const selected = [];
  for (const token of tokens) {
    const matches = selectableItems.filter((item) =>
      type === "project"
        ? item.sourceProjectUuid === token || item.name === token
        : item.sourceConversationUuid === token || item.title === token,
    );
    if (matches.length === 0) throw new Error(`Unknown ${type} selector: ${token}`);
    if (matches.length > 1) throw new Error(`Ambiguous ${type} selector: ${token}`);
    selected.push(matches[0]);
  }
  return uniqueBy(
    selected,
    (item) =>
      type === "project" ? item.sourceProjectUuid : item.sourceConversationUuid,
  );
}

async function applyStandalone(options) {
  const [conversation, mapping, templateMetadata] = await Promise.all([
    readFile(join(options.bundleRoot, "conversation.json"), "utf8").then(JSON.parse),
    readFile(join(options.bundleRoot, "cowork-mapping.json"), "utf8").then(JSON.parse),
    readFile(
      join(options.coworkRoot, `${options.templateSessionId}.json`),
      "utf8",
    ).then(JSON.parse),
  ]);
  const targetMetadata = join(options.coworkRoot, `${mapping.localSessionId}.json`);
  const targetSession = join(options.coworkRoot, mapping.localSessionId);
  if ((await pathExists(targetMetadata)) && (await pathExists(targetSession))) {
    return {
      ok: true,
      idempotent: true,
      title: conversation.title,
      localSessionId: mapping.localSessionId,
    };
  }
  if ((await pathExists(targetMetadata)) || (await pathExists(targetSession))) {
    throw new Error(`Partial standalone restore: ${conversation.title}`);
  }
  const firstHuman = conversation.messages.find(
    (message) => message.role === "human",
  );
  const expectedInitialMessage = firstHuman ? userContent(firstHuman) : "";
  const existingMetadataFiles = (await readdir(options.coworkRoot)).filter(
    (name) => /^local_.+\.json$/.test(name),
  );
  const sourceMatches = [];
  const exactMatches = [];
  for (const metadataFile of existingMetadataFiles) {
    let metadata;
    try {
      metadata = JSON.parse(
        await readFile(join(options.coworkRoot, metadataFile), "utf8"),
      );
    } catch {
      continue;
    }
    const localSessionId = metadataFile.slice(0, -5);
    if (metadata.sourceConversationUuid === conversation.sourceConversationUuid) {
      sourceMatches.push({ metadata, metadataFile, localSessionId });
    } else if (
      !metadata.spaceId &&
      metadata.title === conversation.title &&
      String(metadata.initialMessage ?? "").trim() ===
        String(expectedInitialMessage).trim()
    ) {
      exactMatches.push({ metadata, metadataFile, localSessionId });
    }
  }
  const matches = sourceMatches.length > 0 ? sourceMatches : exactMatches;
  if (matches.length > 1) {
    throw new Error(
      `Ambiguous existing standalone restore for ${conversation.title}: ` +
        matches.map((match) => match.localSessionId).join(", "),
    );
  }
  if (matches.length === 1) {
    const match = matches[0];
    if (!(await pathExists(join(options.coworkRoot, match.localSessionId)))) {
      throw new Error(`Existing metadata has no session directory: ${match.localSessionId}`);
    }
    if (sourceMatches.length === 0) {
      await writeJsonAtomic(join(options.coworkRoot, match.metadataFile), {
        ...match.metadata,
        sourceConversationUuid: conversation.sourceConversationUuid,
        sourceProjectUuid: null,
      });
    }
    return {
      ok: true,
      idempotent: true,
      adopted: sourceMatches.length === 0,
      title: conversation.title,
      localSessionId: match.localSessionId,
    };
  }
  const missing = conversation.outputs.filter(
    (output) => !hasUsableAsset(output.asset),
  );
  if (missing.length > 0 && !options.allowMissingOutputs) {
    throw new Error(
      `Missing outputs for ${conversation.title}: ${missing.map((output) => output.fileName).join(", ")}`,
    );
  }
  const stageRoot = await mkdtemp(join(options.coworkRoot, ".standalone-restore-stage-"));
  const stageSession = join(stageRoot, mapping.localSessionId);
  const stageOutputs = join(stageSession, "outputs");
  const stageUploads = join(stageSession, "uploads");
  const finalOutputs = join(targetSession, "outputs");
  try {
    await Promise.all([
      mkdir(stageOutputs, { recursive: true }),
      mkdir(stageUploads, { recursive: true }),
      mkdir(join(stageSession, ".claude"), { recursive: true }),
    ]);
    await copyFile(
      join(
        options.coworkRoot,
        options.templateSessionId,
        ".claude",
        ".claude.json",
      ),
      join(stageSession, ".claude", ".claude.json"),
    );
    await writeTextAtomic(join(stageSession, "audit.jsonl"), "");
    for (const output of conversation.outputs) {
      if (!hasUsableAsset(output.asset)) continue;
      await copyFile(
        join(options.bundleRoot, output.asset.relativePath),
        join(stageOutputs, output.fileName),
      );
    }
    const uploadMetadata = conversation.messages.flatMap((message) =>
      message.uploads.map((upload) => ({
        ...upload,
        sourceMessageUuid: message.sourceMessageUuid,
        extractedContent:
          message.attachments.find(
            (attachment) => attachment.fileName === upload.fileName,
          )?.extractedContent ?? null,
      })),
    );
    await writeJsonAtomic(
      join(stageUploads, "recovered-upload-metadata.json"),
      uploadMetadata,
    );
    const records = compileConversation(conversation, {
      ...mapping,
      outputsDir: finalOutputs,
    });
    const transcriptValidation = validateTranscript(records);
    if (!transcriptValidation.ok) {
      throw new Error(transcriptValidation.errors.join("; "));
    }
    const transcriptDir = join(
      stageSession,
      ".claude",
      "projects",
      escapeCwd(finalOutputs),
    );
    await mkdir(transcriptDir, { recursive: true });
    await writeTextAtomic(
      join(transcriptDir, `${mapping.cliSessionId}.jsonl`),
      `${records.map((record) => JSON.stringify(stripUndefined(record))).join("\n")}\n`,
    );
    const metadata = {
      ...templateMetadata,
      sessionId: mapping.localSessionId,
      cliSessionId: mapping.cliSessionId,
      title: conversation.title,
      initialMessage: expectedInitialMessage,
      cwd: finalOutputs,
      createdAt: isoToMilliseconds(conversation.createdAt),
      lastActivityAt: isoToMilliseconds(conversation.updatedAt),
      processName: mapping.processName,
      vmProcessName: mapping.processName,
      userSelectedFolders: [],
      resolvedFolderKinds: [],
      isArchived: false,
      model: "claude-sonnet-5",
      sourceConversationUuid: conversation.sourceConversationUuid,
      sourceProjectUuid: null,
    };
    delete metadata.spaceId;
    await rename(stageSession, targetSession);
    try {
      await writeJsonAtomic(targetMetadata, metadata);
    } catch (error) {
      await rm(targetSession, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      idempotent: false,
      title: conversation.title,
      localSessionId: mapping.localSessionId,
      transcriptValidation,
    };
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
  }
}

async function importAccount(options) {
  const opened = await openPackage(options.packagePath);
  try {
    const packageValidation = await validateAccountRoot(
      opened.root,
      opened.manifest,
    );
    if (!packageValidation.ok) {
      throw new Error(
        `Package validation failed: ${packageValidation.errors.join("; ")}`,
      );
    }
    const importBackupDir =
      options.importBackupDir ??
      join(
        homedir(),
        ".codex",
        "backups",
        "claude-recovery",
        `account-import-${timestampSlug()}`,
      );
    const selectedProjects = selectManifestItems(
      options.projects,
      opened.manifest.projects,
      "project",
    );
    const selectedStandalone = selectManifestItems(
      options.conversations,
      opened.manifest.standalone,
      "conversation",
    );
    const projectResults = [];
    const standaloneResults = [];
    const failures = [];
    let projectContextResult = null;
    let projectContextVerification = null;
    for (const project of selectedProjects) {
      const bundleDir = join(opened.root, project.bundlePath);
      const projectFolder = join(options.projectRoot, safeFolderName(project.name));
      try {
        const result = await applyProject({
          bundleDir,
          projectFolder,
          coworkRoot: options.coworkRoot,
          templateSessionId: options.templateSessionId,
          backupDir: join(
            importBackupDir,
            "projects",
            project.sourceProjectUuid,
            "conversation-state",
          ),
          allowMissingOutputs: options.allowMissingOutputs,
        });
        projectResults.push({
          projectId: project.sourceProjectUuid,
          name: project.name,
          ...result,
        });
      } catch (error) {
        failures.push({ type: "project", id: project.sourceProjectUuid, name: project.name, error: error.message });
      }
    }
    const restoredProjectIds = new Set(
      projectResults.map((project) => project.projectId),
    );
    const contextProjects = selectedProjects.filter(
      (project) => project.contextPath && restoredProjectIds.has(project.sourceProjectUuid),
    );
    const incompleteContextProjects = contextProjects.filter(
      (project) => project.contextComplete !== true,
    );
    if (
      incompleteContextProjects.length > 0 &&
      !options.allowIncompleteProjectContext
    ) {
      for (const project of incompleteContextProjects) {
        failures.push({
          type: "project-context",
          id: project.sourceProjectUuid,
          name: project.name,
          error:
            "Embedded Project context is incomplete; use " +
            "--allow-incomplete-project-context to restore export-only context",
        });
      }
    } else if (contextProjects.length > 0) {
      const packagePaths = contextProjects.map((project) =>
        join(opened.root, project.contextPath),
      );
      const spacesJson = join(options.coworkRoot, "spaces.json");
      let alreadyCurrent = false;
      try {
        const existing = await verifyProjectContextInjection({
          packagePaths,
          spacesJson,
        });
        if (existing.ok) {
          alreadyCurrent = true;
          projectContextVerification = existing;
        }
      } catch {
        // Missing or stale native context is expected before the first import.
      }
      if (alreadyCurrent) {
        projectContextResult = {
          ok: true,
          mode: "apply",
          idempotent: true,
          projectCount: contextProjects.length,
          backupDir: null,
        };
      } else {
        const backupDir = join(importBackupDir, "project-context");
        try {
          projectContextResult = await mutateProjectContexts({
            packagePaths,
            spacesJson,
            backupDir,
            apply: true,
          });
          projectContextResult.backupDir = backupDir;
          projectContextResult.idempotent = false;
          projectContextVerification = await verifyProjectContextInjection({
            packagePaths,
            spacesJson,
          });
          if (!projectContextVerification.ok) {
            throw new Error("Post-import Project context verification failed");
          }
        } catch (error) {
          failures.push({
            type: "project-context",
            id: null,
            name: contextProjects.map((project) => project.name).join(", "),
            error: error.message,
            backupDir,
          });
        }
      }
    }
    for (const standalone of selectedStandalone) {
      try {
        const result = await applyStandalone({
          bundleRoot: join(opened.root, standalone.bundlePath),
          coworkRoot: options.coworkRoot,
          templateSessionId: options.templateSessionId,
          allowMissingOutputs: options.allowMissingOutputs,
        });
        standaloneResults.push({
          conversationId: standalone.sourceConversationUuid,
          ...result,
        });
      } catch (error) {
        failures.push({ type: "conversation", id: standalone.sourceConversationUuid, title: standalone.title, error: error.message });
      }
    }
    return {
      ok: failures.length === 0,
      phase: "import",
      selectedProjects: selectedProjects.length,
      selectedStandaloneConversations: selectedStandalone.length,
      importedProjects: projectResults.filter((item) => !item.idempotent).length,
      existingProjects: projectResults.filter((item) => item.idempotent).length,
      restoredProjectContexts:
        projectContextResult && !projectContextResult.idempotent
          ? projectContextResult.projectCount
          : 0,
      existingProjectContexts: projectContextResult?.idempotent
        ? projectContextResult.projectCount
        : 0,
      importedStandaloneConversations: standaloneResults.filter((item) => !item.idempotent).length,
      existingStandaloneConversations: standaloneResults.filter((item) => item.idempotent).length,
      projectResults,
      projectContextResult,
      projectContextVerification,
      importBackupDir:
        projectResults.some((item) => !item.idempotent) ||
        (projectContextResult && !projectContextResult.idempotent)
          ? importBackupDir
          : null,
      standaloneResults,
      failures,
    };
  } finally {
    await opened.cleanup();
  }
}

async function main() {
  let authorized = null;
  let exportSource = null;
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      return;
    }
    let source = null;
    if (["inventory", "prepare"].includes(options.command)) {
      exportSource = await openExportSource(options);
      options.exportDir = exportSource.root;
      options.exportSourceReport = {
        type: exportSource.type,
        rootName: basename(exportSource.root),
        archiveProvided: Boolean(exportSource.archivePath),
        safety: exportSource.diagnostics,
      };
      source = await readSource(options);
      options.selectedProjects = resolveSelection(
        options.projects,
        source.projects,
        "project",
      );
      const selectedProjectIds = new Set(
        options.selectedProjects.map((project) => project.uuid),
      );
      options.membershipAccountWide =
        selectedProjectIds.size === source.projects.length &&
        source.projects.every((project) => selectedProjectIds.has(project.uuid));
      const resolver = {
          explicitOrganizationId: options.organizationId,
          exportPath: options.exportDir,
          exportArchivePath: options.exportArchivePath,
          projectIds: options.selectedProjects.map((project) => project.uuid),
          knownResourceUrls: options.knownResourceUrls,
          recoveryManifestPaths: options.recoveryManifestPaths,
          metadataPaths: options.metadataPaths,
          timeoutMs: options.timeoutMs,
      };
      if (options.membershipPolicy === "offline") {
        options.organizationResolution = await resolveOrganizationId(resolver);
      } else {
        authorized = await authorizeOrganizationSession({
          auth: authProviderOptionsFromArgs(options),
          resolver,
        });
        options.organizationResolution = authorized.organizationResolution;
      }
      options.organizationId = options.organizationResolution.organizationId;
    }
    const result =
      options.command === "inventory"
        ? await inventoryAccount(options, authorized?.session ?? null, source)
        : options.command === "prepare"
          ? await prepareAccount(options, authorized?.session ?? null, source)
          : options.command === "validate"
            ? await validateAccount(options)
            : options.command === "list"
              ? await listAccount(options)
              : options.command === "pack"
                ? await packAccount(options)
                : await importAccount(options);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.ok === false) process.exitCode = 2;
  } catch (error) {
    const result = safeErrorResult(error);
    process.stderr.write(
      `${JSON.stringify(result, null, 2)}\n`,
    );
    process.exitCode = exitCodeFor(result.status);
  } finally {
    try {
      await authorized?.session.close();
    } finally {
      await exportSource?.cleanup();
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
