#!/usr/bin/env node

import { createHash } from "node:crypto";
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
  authorizeClaudeSession,
} from "../src/auth/registry.mjs";
import { safeErrorResult } from "../src/core/errors.mjs";
import { exitCodeFor } from "../src/cli/exit-codes.mjs";
import { ClaudeApiClient } from "../src/claude/api-client.mjs";
import { recoverRemoteAsset } from "../src/assets/recovery.mjs";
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
  recreateGeneratedTextFiles,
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
    --organization-id UUID --export-dir /path/to/export

Prepare a portable account package directory:
  node account-recovery-v1.mjs prepare \\
    --auth-provider PROVIDER-ID \\
    --organization-id UUID --export-dir /path/to/export \\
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
  --timeout-ms NUMBER          Per request timeout; default 60000
  --allow-missing-outputs      Import conversations with unavailable outputs
  --allow-incomplete-project-context
                              Import export-only Project context when online
                              knowledge files were unavailable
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
    timeoutMs: 60000,
    force: false,
    allowMissingOutputs: false,
    allowIncompleteProjectContext: false,
  };
  const values = new Map([
    ["--organization-id", "organizationId"],
    ["--export-dir", "exportDir"],
    ["--bundle-dir", "bundleDir"],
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
    ["--concurrency", "concurrency"],
    ["--timeout-ms", "timeoutMs"],
    ["--import-backup-dir", "importBackupDir"],
    ["--context-backup-dir", "importBackupDir"],
  ]);
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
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
    if (argument === "--delete-cookie-file-after-use") {
      options.deleteCookieFileAfterUse = true;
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
  options.timeoutMs = Number(options.timeoutMs);
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 12) {
    throw new Error("--concurrency must be an integer from 1 to 12");
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 1000) {
    throw new Error("--timeout-ms must be at least 1000");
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
    "importBackupDir",
  ]) {
    if (options[property]) options[property] = resolve(options[property]);
  }
  if (!options.projectRoot) {
    options.projectRoot = discoverNativeProjectRoot(options.coworkRoot);
  }
  if (options.legacyBrowserProfileExplicit && !options.authProvider) {
    options.authProvider = "chromium-profile-custom";
  }
  if (["inventory", "prepare"].includes(command)) {
    if (!options.organizationId) throw new Error("Missing --organization-id");
    if (!options.exportDir) throw new Error("Missing --export-dir");
  }
  if (command === "prepare" && !options.bundleDir) {
    throw new Error("Missing --bundle-dir");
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
  const api = new ClaudeApiClient(session, options.organizationId);
  const membership = await Promise.all(
    projects.map(async (project) => ({
      projectId: project.uuid,
      projectName: project.name,
      status: 200,
      rows: (await api.projectConversations(project.uuid)).map((item) => ({
        uuid: item.uuid ?? item.id ?? null,
        name: item.name ?? item.title ?? null,
        project_uuid: item.project_uuid ?? item.projectUuid ?? project.uuid,
        created_at: item.created_at ?? item.createdAt ?? null,
        updated_at: item.updated_at ?? item.updatedAt ?? null,
      })),
      bodyPrefix: null,
    })),
  );
  let activeConversations;
  try {
    const rows = await api.activeConversations();
    activeConversations = {
      status: 200,
      rows: rows.map((item) => ({
        uuid: item.uuid ?? item.id ?? null,
        name: item.name ?? item.title ?? null,
        created_at: item.created_at ?? item.createdAt ?? null,
        updated_at: item.updated_at ?? item.updatedAt ?? null,
      })),
      bodyPrefix: null,
      topLevelKeys: [],
    };
  } catch (error) {
    activeConversations = {
      status: error.httpStatus ?? null,
      rows: [],
      bodyPrefix: null,
      topLevelKeys: [],
      unavailable: true,
    };
  }
  return { membership, activeConversations, session };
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
    return {
      status: "failed",
      relativePath: null,
      error: error.message,
    };
  }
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
    outputDownloadsComplete: failedOutputs.length === 0,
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
  const manifest = {
    schemaVersion: 1,
    bundleType: "claude-conversation-recovery",
    preparedAt: new Date().toISOString(),
    organizationId: options.organizationId,
    sourceConversationUuid: conversation.uuid,
    title: conversation.name ?? "",
    classification,
    statistics: sourceStatistics,
    outputDownloadsComplete: failedOutputs.length === 0,
    failedOutputs,
  };
  await writeJsonAtomic(join(bundleRoot, "conversation.json"), normalized);
  await writeJsonAtomic(join(bundleRoot, "manifest.json"), manifest);
  await writeJsonAtomic(
    join(bundleRoot, "cowork-mapping.json"),
    createStandaloneMapping(options.organizationId, conversation),
  );
  return manifest;
}

async function inventoryAccount(options, session) {
  const source = await readSource(options);
  const auth = await readAccountThroughSession(options, source.projects, session);
  const membership = buildMembership(auth.membership, source.conversations);
  const projectSummary = auth.membership.map((project) => ({
    projectId: project.projectId,
    projectName: project.projectName,
    conversationCount: project.rows.length,
  }));
  const exportOnly = source.conversations.filter(
    (conversation) => !membership.projectByConversation.has(conversation.uuid),
  );
  const activeConversationRows = Array.isArray(auth.activeConversations?.rows)
    ? auth.activeConversations.rows
    : [];
  const activeConversationIds = new Set(
    activeConversationRows.map((conversation) => conversation.uuid),
  );
  const confirmedStandalone = exportOnly.filter((conversation) =>
    activeConversationIds.has(conversation.uuid),
  );
  return {
    ok: membership.missingFromExport.length === 0,
    phase: "inventory",
    organizationId: options.organizationId,
    projectCount: source.projects.length,
    conversationCount: source.conversations.length,
    confirmedProjectConversationCount: membership.projectByConversation.size,
    exportOnlyConversationCount: exportOnly.length,
    activeConversationEndpoint: {
      status: auth.activeConversations?.status ?? null,
      rowCount: activeConversationRows.length,
      bodyPrefix: auth.activeConversations?.bodyPrefix ?? null,
      topLevelKeys: auth.activeConversations?.topLevelKeys ?? [],
    },
    confirmedStandaloneConversationCount: confirmedStandalone.length,
    projects: projectSummary,
    missingFromExport: membership.missingFromExport,
    authProvider: session.provider.kind,
  };
}

async function prepareAccount(options, session) {
  if (await pathExists(options.bundleDir)) {
    const entries = await readdir(options.bundleDir);
    if (entries.length > 0 && !options.force) {
      throw new Error(
        `Bundle directory is not empty: ${options.bundleDir}. Use --force to rebuild it.`,
      );
    }
    if (options.force) {
      await rm(options.bundleDir, { recursive: true, force: true });
    }
  }
  await mkdir(options.bundleDir, { recursive: true });
  const source = await readSource(options);
  const auth = await readAccountThroughSession(options, source.projects, session);
  const membership = buildMembership(auth.membership, source.conversations);
  if (membership.missingFromExport.length > 0) {
    throw new Error(
      `Authenticated Project conversations are missing from the export: ${JSON.stringify(membership.missingFromExport)}`,
    );
  }
  const selectedProjects = resolveSelection(options.projects, source.projects, "project");
  const selectedProjectIds = new Set(selectedProjects.map((project) => project.uuid));
  const exportOnly = source.conversations.filter(
    (conversation) => !membership.projectByConversation.has(conversation.uuid),
  );
  const activeConversationIds = new Set(
    (auth.activeConversations?.rows ?? []).map((conversation) => conversation.uuid),
  );
  const confirmedStandalone = exportOnly.filter((conversation) =>
    activeConversationIds.has(conversation.uuid),
  );
  const unavailableExportOnly = exportOnly.filter(
    (conversation) => !activeConversationIds.has(conversation.uuid),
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
  process.stdout.write(
    `${JSON.stringify({ phase: "prepare", projects: selectedProjects.length, conversations: selectedConversations.length, outputs: tasks.length })}\n`,
  );
  const downloadResults = await runPool(
    tasks,
    options.concurrency,
    async (task) => {
      const asset = await downloadTask(task, session, options);
      for (const target of task.targets) {
        target.assetMap.set(target.fileUuid, asset);
      }
      return asset;
    },
  );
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
    try {
      contextResult = await captureProjectContext({
        exportDir: options.exportDir,
        organizationId: options.organizationId,
        projectId: project.uuid,
        outDir: contextRoot,
        timeoutMs: options.timeoutMs,
        force: true,
        offline: false,
        session,
      });
    } catch (error) {
      contextCaptureError = error.message;
      contextResult = await captureProjectContext({
        exportDir: options.exportDir,
        organizationId: options.organizationId,
        projectId: project.uuid,
        outDir: contextRoot,
        timeoutMs: options.timeoutMs,
        force: true,
        offline: true,
      });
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
      bundlePath: relativePosix(options.bundleDir, bundleRoot),
      conversationUuids: projectConversations.map(
        (conversation) => conversation.uuid,
      ),
      outputDownloadsComplete: written.manifest.outputDownloadsComplete,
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
  for (const conversation of selectedConversations) {
    if (membership.projectByConversation.has(conversation.uuid)) continue;
    const bundleRoot = join(options.bundleDir, "standalone", conversation.uuid);
    const classification = activeConversationIds.has(conversation.uuid)
      ? "confirmed-standalone"
      : "export-only";
    const standaloneManifest = await writeStandaloneBundle({
      options,
      conversation,
      outputAssets:
        outputAssetsByConversation.get(conversation.uuid) ?? new Map(),
      bundleRoot,
      classification,
    });
    standaloneEntries.push({
      sourceConversationUuid: conversation.uuid,
      title: conversation.name ?? "",
      classification,
      bundlePath: relativePosix(options.bundleDir, bundleRoot),
      outputDownloadsComplete: standaloneManifest.outputDownloadsComplete,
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
    downloadResults[index].status === "failed"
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
    sourceExportDirectoryName: basename(options.exportDir),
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
        .every((conversation) => conversation.outputDownloadsComplete),
    outputDownloadsComplete: failedDownloads.length === 0,
    projectContextsComplete: projectEntries.every(
      (project) => project.contextComplete,
    ),
    projectContextCount: projectEntries.filter((project) => project.contextPath)
      .length,
    failedDownloads,
    membershipEvidence: "authenticated-project-conversations-endpoints",
  };
  await writeJsonAtomic(join(options.bundleDir, "manifest.json"), manifest);
  await writeJsonAtomic(join(options.bundleDir, "reports", "membership.json"), {
    fetchedAt: manifest.preparedAt,
    projects: auth.membership,
    confirmedProjectConversationCount: membership.projectByConversation.size,
    exportOnlyConversationUuids: exportOnly.map(
      (conversation) => conversation.uuid,
    ),
    confirmedStandaloneConversationUuids: confirmedStandalone.map(
      (conversation) => conversation.uuid,
    ),
    unavailableExportOnlyConversationUuids: unavailableExportOnly.map(
      (conversation) => conversation.uuid,
    ),
    missingFromExport: membership.missingFromExport,
  });
  await writeJsonAtomic(join(options.bundleDir, "reports", "downloads.json"), {
    total: tasks.length,
    downloaded: downloadResults.filter((item) => item.status === "downloaded").length,
    failed: failedDownloads,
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
    phase: "prepare",
    bundleDir: options.bundleDir,
    projectCount: projectEntries.length,
    conversationCount: selectedConversations.length,
    standaloneConversationCount: standaloneEntries.length,
    statistics,
    outputDownloadsComplete: manifest.outputDownloadsComplete,
    projectContextsComplete: manifest.projectContextsComplete,
    projectContextCount: manifest.projectContextCount,
    failedDownloads,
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

async function validateAccountRoot(root, manifest) {
  const errors = [];
  const incomplete = [];
  const activeIncomplete = [];
  for (const project of manifest.projects) {
    const bundleDir = join(root, project.bundlePath);
    try {
      const result = await validateBundle({ bundleDir });
      if (!result.ok) errors.push(...result.errors.map((error) => `${project.name}: ${error}`));
    } catch (error) {
      errors.push(`${project.name}: ${error.message}`);
    }
    if (!project.outputDownloadsComplete) {
      const label = `Project: ${project.name}`;
      incomplete.push(label);
      activeIncomplete.push(label);
    }
    if (
      manifest.capabilities?.projectContext === "embedded-v1" &&
      !project.contextPath
    ) {
      errors.push(`Missing embedded Project context: ${project.name}`);
    } else if (project.contextPath) {
      try {
        const contextManifest = JSON.parse(
          await readFile(
            join(root, project.contextPath, "manifest.json"),
            "utf8",
          ),
        );
        if (contextManifest.projectId !== project.sourceProjectUuid) {
          errors.push(`Project context UUID mismatch: ${project.name}`);
        }
        if (contextManifest.projectName !== project.name) {
          errors.push(`Project context name mismatch: ${project.name}`);
        }
        if (contextManifest.complete !== project.contextComplete) {
          errors.push(`Project context completeness mismatch: ${project.name}`);
        }
        const result = await validateProjectContext(
          join(root, project.contextPath),
        );
        if (!result.ok) {
          errors.push(`Project context failed validation: ${project.name}`);
        }
      } catch (error) {
        errors.push(`Project context ${project.name}: ${error.message}`);
      }
      if (project.contextComplete !== true) {
        const label = `Project context: ${project.name}`;
        incomplete.push(label);
        activeIncomplete.push(label);
      }
    }
  }
  for (const standalone of manifest.standalone) {
    const bundleRoot = join(root, standalone.bundlePath);
    try {
      const conversation = JSON.parse(
        await readFile(join(bundleRoot, "conversation.json"), "utf8"),
      );
      for (const output of conversation.outputs) {
        if (!hasUsableAsset(output.asset)) {
          const label = `Conversation: ${standalone.title} / ${output.fileName}`;
          incomplete.push(label);
          if (standalone.classification === "confirmed-standalone") {
            activeIncomplete.push(label);
          }
          continue;
        }
        const assetPath = join(bundleRoot, output.asset.relativePath);
        if (!(await pathExists(assetPath))) {
          errors.push(`Missing asset: ${assetPath}`);
          continue;
        }
        if ((await sha256File(assetPath)) !== output.asset.sha256) {
          errors.push(`Hash mismatch: ${assetPath}`);
        }
      }
    } catch (error) {
      errors.push(`${standalone.title}: ${error.message}`);
    }
  }
  return {
    ok: errors.length === 0,
    complete: incomplete.length === 0,
    activeComplete: activeIncomplete.length === 0,
    phase: "validate",
    root,
    organizationId: manifest.organizationId,
    projectCount: manifest.projects.length,
    projectContextCount: manifest.projects.filter((project) => project.contextPath)
      .length,
    projectContextsComplete: manifest.projects
      .filter((project) => project.contextPath)
      .every((project) => project.contextComplete === true),
    standaloneConversationCount: manifest.standalone.length,
    statistics: manifest.statistics,
    errors,
    incomplete,
    activeIncomplete,
  };
}

async function validateAccount(options) {
  const opened = await openPackage(options.packagePath);
  try {
    return await validateAccountRoot(opened.root, opened.manifest);
  } finally {
    await opened.cleanup();
  }
}

async function listAccount(options) {
  const opened = await openPackage(options.packagePath);
  try {
    return {
      ok: true,
      phase: "list",
      organizationId: opened.manifest.organizationId,
      statistics: opened.manifest.statistics,
      activeRecoveryComplete: opened.manifest.activeRecoveryComplete ?? null,
      projectContextsComplete:
        opened.manifest.projectContextsComplete ?? null,
      projects: opened.manifest.projects.map((project) => ({
        id: project.sourceProjectUuid,
        name: project.name,
        conversations: project.conversationUuids.length,
        complete: project.outputDownloadsComplete,
        contextIncluded: Boolean(project.contextPath),
        contextComplete: project.contextComplete ?? null,
        contextStatistics: project.contextStatistics ?? null,
      })),
      standalone: opened.manifest.standalone.map((conversation) => ({
        id: conversation.sourceConversationUuid,
        title: conversation.title,
        classification: conversation.classification ?? "export-only",
        complete: conversation.outputDownloadsComplete,
      })),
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
    incomplete: validation.incomplete,
    activeIncomplete: validation.activeIncomplete,
  };
}

function selectManifestItems(spec, items, type) {
  if (spec === "all") return [...items];
  if (type === "conversation" && spec === "confirmed-standalone") {
    return items.filter(
      (item) => item.classification === "confirmed-standalone",
    );
  }
  if (type === "conversation" && spec === "export-only") {
    return items.filter((item) => item.classification === "export-only");
  }
  if (spec === "none") return [];
  const tokens = spec.split(",").map((item) => item.trim()).filter(Boolean);
  const selected = [];
  for (const token of tokens) {
    const matches = items.filter((item) =>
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
    await recreateGeneratedTextFiles(conversation, stageOutputs);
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
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      return;
    }
    if (["inventory", "prepare"].includes(options.command)) {
      authorized = await authorizeClaudeSession(
        authProviderOptionsFromArgs(options),
      );
    }
    const result =
      options.command === "inventory"
        ? await inventoryAccount(options, authorized.session)
        : options.command === "prepare"
          ? await prepareAccount(options, authorized.session)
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
    await authorized?.session.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
