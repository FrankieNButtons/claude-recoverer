#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import {
  access,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  extname,
  join,
  relative,
  resolve,
} from "node:path";
import { pathToFileURL } from "node:url";
import { downloadOutput } from "./download-output.mjs";
import {
  authProviderOptionsFromArgs,
} from "../src/auth/registry.mjs";
import { authorizeOrganizationSession } from "../src/auth/organization-session.mjs";
import { ClaudeApiClient } from "../src/claude/api-client.mjs";
import {
  requireOrganizationId,
} from "../src/claude/organization-resolver.mjs";
import { safeErrorResult } from "../src/core/errors.mjs";
import { exitCodeFor } from "../src/cli/exit-codes.mjs";
import {
  emptyOutputStatistics,
  emptyOutputTaskStatistics,
  validateOutputAssets,
} from "../src/packages/output-validation.mjs";
import {
  discoverCoworkRoot,
  requireTemplateSessionId,
} from "./cowork-paths.mjs";

const DEFAULT_COWORK_ROOT = discoverCoworkRoot();
const ZERO_UUID = "00000000-0000-4000-8000-000000000000";
const TRANSCRIPT_VERSION = "2.1.219";

function usage() {
  return `Claude Project recovery v2

Prepare a normalized, self-contained recovery bundle:
  node project-recovery-v2.mjs prepare \\
    --auth-provider PROVIDER-ID \\
    --project-id UUID \\
    --export-dir /absolute/export-directory \\
    --bundle-dir /absolute/bundle-directory

Apply a prepared bundle to Claude Cowork:
  node project-recovery-v2.mjs apply \\
    --bundle-dir /absolute/bundle-directory \\
    --project-folder /absolute/project-folder

Validate a prepared or applied bundle:
  node project-recovery-v2.mjs validate \\
    --bundle-dir /absolute/bundle-directory

Options:
  --organization-id UUID         Optional highest-priority override
  --export-zip PATH              Original export ZIP name as trusted evidence
  --known-resource-url URL       Trusted claude.ai API URL; repeatable
  --recovery-manifest PATH       Existing recovery Manifest; repeatable
  --metadata-file PATH           Supported local metadata; repeatable
  --auth-provider ID             Select after auth discover
  --cookie-file PATH             For the cookie-file provider
  --cdp-endpoint URL             For the remote-cdp provider
  --edge-user-data-dir PATH      Deprecated custom Chromium input
  --edge-profile NAME            Deprecated custom Chromium input
  --edge-binary PATH             Deprecated custom Chromium input
  --cowork-root PATH             Default: ${DEFAULT_COWORK_ROOT}
  --template-session-id ID       Metadata template session
  --timeout-ms NUMBER            Request total budget; default: 30000
  --allow-missing-outputs        Apply only validated available outputs
  --force                        Rebuild an existing bundle during prepare

The prepare workflow receives only ClaudeSession request methods. Cookie values
are never printed, returned, or written to the recovery bundle.`;
}

function parseArgs(argv) {
  const command = argv[0];
  if (!command || command === "--help" || command === "-h") {
    return { help: true };
  }
  if (!["prepare", "apply", "validate"].includes(command)) {
    throw new Error(`Unknown command: ${command}`);
  }
  const options = {
    command,
    edgeUserDataDir: null,
    edgeProfile: null,
    edgeBinary: null,
    coworkRoot: DEFAULT_COWORK_ROOT,
    templateSessionId: null,
    timeoutMs: 30000,
    force: false,
    allowMissingOutputs: false,
    knownResourceUrls: [],
    recoveryManifestPaths: [],
    metadataPaths: [],
  };
  const valueOptions = new Map([
    ["--organization-id", "organizationId"],
    ["--export-zip", "exportArchivePath"],
    ["--project-id", "projectId"],
    ["--export-dir", "exportDir"],
    ["--bundle-dir", "bundleDir"],
    ["--project-folder", "projectFolder"],
    ["--edge-user-data-dir", "edgeUserDataDir"],
    ["--edge-profile", "edgeProfile"],
    ["--edge-binary", "edgeBinary"],
    ["--auth-provider", "authProvider"],
    ["--cookie-file", "cookieFile"],
    ["--cdp-endpoint", "cdpEndpoint"],
    ["--cowork-root", "coworkRoot"],
    ["--template-session-id", "templateSessionId"],
    ["--timeout-ms", "timeoutMs"],
    ["--user-agent", "userAgent"],
    ["--user-agent-browser", "userAgentBrowser"],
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
    if (argument === "--delete-cookie-file-after-use") {
      options.deleteCookieFileAfterUse = true;
      continue;
    }
    if (argument === "--delete-credential-after-use") {
      options.deleteCredentialAfterUse = true;
      continue;
    }
    if (argument === "--force") {
      options.force = true;
      continue;
    }
    if (argument === "--allow-missing-outputs") {
      options.allowMissingOutputs = true;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    const property = valueOptions.get(argument);
    if (!property) {
      throw new Error(`Unknown argument: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${argument}`);
    }
    options[property] = value;
    index += 1;
  }
  options.timeoutMs = Number(options.timeoutMs);
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 1000) {
    throw new Error("--timeout-ms must be at least 1000");
  }
  if (!options.bundleDir) {
    throw new Error("Missing --bundle-dir");
  }
  options.bundleDir = resolve(options.bundleDir);
  options.coworkRoot = resolve(options.coworkRoot);
  if (options.edgeUserDataDir) options.edgeUserDataDir = resolve(options.edgeUserDataDir);
  if (options.edgeBinary) options.edgeBinary = resolve(options.edgeBinary);
  if (options.cookieFile) options.cookieFile = resolve(options.cookieFile);
  if (options.exportArchivePath) {
    options.exportArchivePath = resolve(options.exportArchivePath);
  }
  options.recoveryManifestPaths = options.recoveryManifestPaths.map(resolve);
  options.metadataPaths = options.metadataPaths.map(resolve);
  if (options.organizationId) {
    options.organizationId = requireOrganizationId(options.organizationId);
  }
  if (options.legacyBrowserProfileExplicit && !options.authProvider) {
    options.authProvider = "chromium-profile-custom";
  }
  if (command === "prepare") {
    for (const [flag, value] of [
      ["--project-id", options.projectId],
      ["--export-dir", options.exportDir],
    ]) {
      if (!value) throw new Error(`Missing ${flag}`);
    }
    options.exportDir = resolve(options.exportDir);
  }
  if (command === "apply") {
    if (!options.projectFolder) throw new Error("Missing --project-folder");
    options.projectFolder = resolve(options.projectFolder);
    options.templateSessionId = requireTemplateSessionId(
      options.coworkRoot,
      options.templateSessionId,
    );
  }
  return options;
}

async function pathExists(path) {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.part-${process.pid}-${Date.now()}`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temporaryPath, path);
}

async function writeTextAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.part-${process.pid}-${Date.now()}`;
  await writeFile(temporaryPath, value, { mode: 0o600 });
  await rename(temporaryPath, path);
}

async function sha256File(path) {
  const bytes = await readFile(path);
  return createHash("sha256").update(bytes).digest("hex");
}

function timestampSlug() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "Z");
}

function isoToMilliseconds(value, fallback = Date.now()) {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : fallback;
}

function relativePosix(from, to) {
  return relative(from, to).split("\\").join("/");
}

function stripUndefined(value) {
  if (Array.isArray(value)) {
    return value.map(stripUndefined);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, stripUndefined(item)]),
    );
  }
  return value;
}

async function fetchProjectConversations(options) {
  const api = new ClaudeApiClient(options.session, options.organizationId);
  return (await api.projectConversations(options.projectId)).map((item) => ({
    uuid: item.uuid ?? item.id ?? null,
    name: item.name ?? item.title ?? null,
    project_uuid: item.project_uuid ?? item.projectUuid ?? options.projectId,
    created_at: item.created_at ?? item.createdAt ?? null,
    updated_at: item.updated_at ?? item.updatedAt ?? null,
  }));
}

function collectLocalResources(value, output = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectLocalResources(item, output);
    return output;
  }
  if (!value || typeof value !== "object") return output;
  if (value.type === "local_resource" && value.uuid && value.file_path) {
    output.push({
      uuid: value.uuid,
      name: value.name ?? basename(value.file_path, extname(value.file_path)),
      mimeType: value.mime_type ?? null,
      remotePath: value.file_path,
      fileName: basename(value.file_path),
    });
  }
  for (const item of Object.values(value)) {
    collectLocalResources(item, output);
  }
  return output;
}

function uniqueBy(items, keyFunction) {
  const seen = new Set();
  return items.filter((item) => {
    const key = keyFunction(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeEvent(block, role, sequence) {
  const common = {
    sequence,
    sourceType: block?.type ?? "unknown",
    startTimestamp: block?.start_timestamp ?? null,
    stopTimestamp: block?.stop_timestamp ?? null,
  };
  if (block?.type === "text") {
    return { ...common, type: role === "human" ? "prompt" : "return", text: block.text ?? "" };
  }
  if (block?.type === "thinking") {
    return {
      ...common,
      type: "cot",
      thinking: block.thinking ?? "",
      signature: block.signature ?? "",
      summaries: block.summaries ?? [],
      hidden: block.hidden ?? false,
      thinkingHidden: block.thinking_hidden ?? false,
      truncated: block.truncated ?? false,
      cutOff: block.cut_off ?? false,
    };
  }
  if (block?.type === "tool_use") {
    return {
      ...common,
      type: "tool_use",
      toolUseId: block.id,
      name: block.name,
      input: block.input ?? {},
      message: block.message ?? null,
      displayContent: block.display_content ?? null,
      hiddenInChat: block.hidden_in_chat ?? false,
    };
  }
  if (block?.type === "tool_result") {
    return {
      ...common,
      type: "tool_result",
      toolUseId: block.tool_use_id,
      name: block.name ?? null,
      content: block.content ?? [],
      isError: block.is_error ?? false,
      message: block.message ?? null,
      displayContent: block.display_content ?? null,
      hiddenInChat: block.hidden_in_chat ?? false,
    };
  }
  return { ...common, type: block?.type ?? "unknown", sourceBlock: block };
}

function normalizeConversation(sourceConversation, projectId, outputAssets) {
  const outputs = uniqueBy(
    collectLocalResources(sourceConversation.chat_messages ?? []),
    (item) => item.uuid,
  ).map((item) => ({
    ...item,
    asset: outputAssets.get(item.uuid) ?? {
      status: "missing",
      relativePath: null,
    },
  }));
  return {
    schemaVersion: 1,
    sourceConversationUuid: sourceConversation.uuid,
    title: sourceConversation.name ?? "",
    summary: sourceConversation.summary ?? "",
    createdAt: sourceConversation.created_at,
    updatedAt: sourceConversation.updated_at,
    project: {
      sourceProjectUuid: projectId,
      status: "confirmed",
      evidence: "authenticated-project-conversations-endpoint",
    },
    messages: (sourceConversation.chat_messages ?? []).map((message) => ({
      sourceMessageUuid: message.uuid,
      sourceParentMessageUuid: message.parent_message_uuid,
      role: message.sender,
      createdAt: message.created_at,
      updatedAt: message.updated_at,
      text: message.text ?? "",
      uploads: (message.files ?? []).map((file) => ({
        fileUuid: file.file_uuid,
        fileName: file.file_name,
        recoveryStatus: "tag-only",
      })),
      attachments: (message.attachments ?? []).map((attachment) => ({
        fileName: attachment.file_name,
        fileType: attachment.file_type,
        fileSize: attachment.file_size,
        extractedContent: attachment.extracted_content ?? "",
      })),
      events: (message.content ?? []).map((block, index) =>
        normalizeEvent(block, message.sender, index),
      ),
    })),
    outputs,
  };
}

async function prepareProject(options, session) {
  options.session = session;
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
  const projectPath = join(
    options.exportDir,
    "projects",
    `${options.projectId}.json`,
  );
  const conversationsPath = join(options.exportDir, "conversations.json");
  const [project, conversations] = await Promise.all([
    readFile(projectPath, "utf8").then(JSON.parse),
    readFile(conversationsPath, "utf8").then(JSON.parse),
  ]);
  if (project.uuid !== options.projectId) {
    throw new Error("Project export UUID does not match --project-id");
  }
  const apiConversations = await fetchProjectConversations(options);
  const sourceByUuid = new Map(
    conversations.map((conversation) => [conversation.uuid, conversation]),
  );
  const missingFromExport = apiConversations
    .filter((conversation) => !sourceByUuid.has(conversation.uuid))
    .map((conversation) => conversation.uuid);
  if (missingFromExport.length > 0) {
    throw new Error(
      `Project conversations missing from export: ${missingFromExport.join(", ")}`,
    );
  }
  const selectedConversations = apiConversations.map((conversation) =>
    sourceByUuid.get(conversation.uuid),
  );
  const allOutputs = selectedConversations.flatMap((conversation) =>
    uniqueBy(
      collectLocalResources(conversation.chat_messages ?? []),
      (item) => item.uuid,
    ).map((output) => ({ ...output, conversationUuid: conversation.uuid })),
  );
  const outputAssets = new Map();
  for (const output of allOutputs) {
    const destination = join(
      options.bundleDir,
      "assets",
      "outputs",
      output.conversationUuid,
      output.fileName,
    );
    await mkdir(dirname(destination), { recursive: true });
    try {
      const result = await downloadOutput({
        organizationId: options.organizationId,
        organizationResolution: options.organizationResolution,
        exportJson: conversationsPath,
        fileUuid: output.uuid,
        out: destination,
        timeoutMs: options.timeoutMs,
        force: false,
        dryRun: false,
      }, session);
      outputAssets.set(output.uuid, {
        status: "downloaded",
        relativePath: relativePosix(options.bundleDir, destination),
        bytes: result.bytes,
        sha256: result.sha256,
        signature: result.signature,
        httpStatus: result.httpStatus,
      });
    } catch (error) {
      outputAssets.set(output.uuid, {
        status: "failed",
        relativePath: null,
        error: error.message,
      });
    }
  }
  const normalizedConversations = selectedConversations.map((conversation) =>
    normalizeConversation(conversation, options.projectId, outputAssets),
  );
  await writeJsonAtomic(join(options.bundleDir, "project.json"), {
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
  });
  await writeJsonAtomic(
    join(options.bundleDir, "project-conversations.json"),
    {
      organizationId: options.organizationId,
      projectId: options.projectId,
      fetchedAt: new Date().toISOString(),
      conversations: apiConversations,
    },
  );
  for (const conversation of normalizedConversations) {
    await writeJsonAtomic(
      join(
        options.bundleDir,
        "conversations",
        conversation.sourceConversationUuid,
        "conversation.json",
      ),
      conversation,
    );
  }
  const failedOutputs = [...outputAssets.entries()]
    .filter(([, asset]) => asset.status !== "downloaded")
    .map(([fileUuid, asset]) => ({ fileUuid, ...asset }));
  const statistics = normalizedConversations.reduce(
    (total, conversation) => {
      total.messages += conversation.messages.length;
      total.uploads += conversation.messages.reduce(
        (count, message) => count + message.uploads.length,
        0,
      );
      for (const message of conversation.messages) {
        for (const event of message.events) {
          if (event.type === "cot") total.thinking += 1;
          if (event.type === "tool_use") total.toolUse += 1;
          if (event.type === "tool_result") total.toolResult += 1;
        }
      }
      total.outputs += conversation.outputs.length;
      return total;
    },
    { messages: 0, thinking: 0, toolUse: 0, toolResult: 0, uploads: 0, outputs: 0 },
  );
  const outputValidation = await validateOutputAssets({
    bundleRoot: options.bundleDir,
    conversations: normalizedConversations,
    scopeLabel: project.name,
  });
  const manifest = {
    schemaVersion: 1,
    bundleType: "claude-project-recovery",
    preparedAt: new Date().toISOString(),
    organizationId: options.organizationId,
    organizationSource: options.organizationResolution.source,
    organizationDiagnostics: options.organizationResolution.diagnostics,
    sourceProjectUuid: options.projectId,
    projectName: project.name,
    conversationCount: normalizedConversations.length,
    conversationUuids: normalizedConversations.map(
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
  await writeJsonAtomic(join(options.bundleDir, "manifest.json"), manifest);
  await writeJsonAtomic(join(options.bundleDir, "reports", "validation.json"), {
    preparedAt: manifest.preparedAt,
    projectEndpointCount: apiConversations.length,
    matchedExportCount: selectedConversations.length,
    missingFromExport,
    outputDownloadsComplete: manifest.outputDownloadsComplete,
    failedOutputs,
    statistics,
  });
  return {
    ok: true,
    complete: manifest.recoveryOutputsComplete,
    phase: "prepare",
    bundleDir: options.bundleDir,
    organizationId: options.organizationId,
    organizationSource: options.organizationResolution.source,
    projectId: options.projectId,
    projectName: project.name,
    conversationCount: normalizedConversations.length,
    statistics,
    outputDownloadsComplete: manifest.outputDownloadsComplete,
    originalOutputsComplete: manifest.originalOutputsComplete,
    recoveryOutputsComplete: manifest.recoveryOutputsComplete,
    outputs: manifest.outputs,
    outputTasks: manifest.outputTasks,
    failedOutputs,
  };
}

function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function messageText(message) {
  const eventText = message.events
    .filter((event) => event.type === "prompt")
    .map((event) => event.text)
    .filter(Boolean)
    .join("\n");
  return eventText || message.text || "";
}

function userContent(message) {
  const uploads = uniqueBy(message.uploads ?? [], (item) => item.fileUuid);
  const uploadBlock = uploads.length
    ? `<uploaded_files>\n${uploads
        .map(
          (file) =>
            `<file><file_path>${xmlEscape(file.fileName)}</file_path></file>`,
        )
        .join("\n")}\n</uploaded_files>`
    : "";
  return [uploadBlock, messageText(message)].filter(Boolean).join("\n\n");
}

function emptyUsage() {
  return {
    input_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    output_tokens: 0,
    server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
    service_tier: "standard",
    cache_creation: {
      ephemeral_1h_input_tokens: 0,
      ephemeral_5m_input_tokens: 0,
    },
    inference_geo: "not_available",
    iterations: [],
    speed: "standard",
  };
}

function escapeCwd(cwd) {
  return cwd.replace(/[^A-Za-z0-9._-]/g, "-");
}

function mappedOutputPath(sourcePath, sessionContext) {
  return join(sessionContext.outputsDir, basename(sourcePath));
}

function mappedVirtualPath(sourcePath, sessionContext) {
  if (typeof sourcePath !== "string") return sourcePath;
  if (sourcePath.startsWith("/mnt/user-data/outputs/")) {
    return mappedOutputPath(sourcePath, sessionContext);
  }
  if (sourcePath.startsWith("/mnt/user-data/uploads/")) {
    return `/sessions/${sessionContext.processName}/mnt/uploads/${basename(sourcePath)}`;
  }
  return sourcePath;
}

function mapToolUse(event, sessionContext) {
  const input = event.input ?? {};
  if (event.name === "view") {
    return {
      name: "Read",
      input: {
        file_path: mappedVirtualPath(input.path ?? input.file_path, sessionContext),
      },
    };
  }
  if (event.name === "bash_tool") {
    return {
      name: "mcp__workspace__bash",
      input: { command: input.command ?? "" },
    };
  }
  if (event.name === "create_file") {
    const sourcePath = input.path ?? input.file_path ?? "recovered-file.txt";
    return {
      name: "Write",
      input: {
        file_path: join(sessionContext.outputsDir, basename(sourcePath)),
        content: input.file_text ?? input.content ?? "",
      },
    };
  }
  if (event.name === "str_replace") {
    return {
      name: "Edit",
      input: {
        file_path: mappedVirtualPath(input.path ?? input.file_path, sessionContext),
        old_string: input.old_str ?? input.old_string ?? "",
        new_string: input.new_str ?? input.new_string ?? "",
        replace_all: false,
      },
    };
  }
  if (event.name === "present_files") {
    const filePaths = input.filepaths ?? input.files ?? [];
    return {
      name: "mcp__cowork__present_files",
      input: {
        files: filePaths.map((item) => {
          const sourcePath = typeof item === "string" ? item : item.file_path;
          return {
            file_path: `/sessions/${sessionContext.processName}/mnt/outputs/${basename(sourcePath)}`,
          };
        }),
      },
    };
  }
  return { name: event.name, input };
}

function textFromToolResult(event) {
  const content = Array.isArray(event.content) ? event.content : [];
  return content
    .map((item) => {
      if (typeof item === "string") return item;
      if (item?.type === "text") return item.text ?? "";
      if (item?.type === "local_resource") return item.file_path ?? item.name ?? "";
      return JSON.stringify(item);
    })
    .filter(Boolean)
    .join("\n");
}

function mapToolResult(event, sessionContext) {
  const localResources = (event.content ?? []).filter(
    (item) => item?.type === "local_resource",
  );
  if (event.name === "present_files" || localResources.length > 0) {
    const paths = localResources.map((item) =>
      mappedOutputPath(item.file_path, sessionContext),
    );
    return {
      content: paths.map((path) => ({ type: "text", text: path })),
      toolUseResult: paths.map((path) => ({ type: "text", text: path })),
      presentedFiles: paths,
    };
  }
  const content = (event.content ?? []).map((item) => {
    if (typeof item === "string") return { type: "text", text: item };
    if (item?.type === "text") return { type: "text", text: item.text ?? "" };
    return { type: "text", text: JSON.stringify(item) };
  });
  const text = textFromToolResult(event);
  return {
    content: content.length > 0 ? content : [{ type: "text", text }],
    toolUseResult: text,
    presentedFiles: [],
  };
}

function compileConversation(conversation, sessionContext) {
  const records = [];
  let parentUuid = null;
  let cursor = isoToMilliseconds(conversation.createdAt) - 1000;
  const nextTimestamp = (candidate) => {
    const parsed = isoToMilliseconds(candidate, cursor + 1);
    cursor = Math.max(cursor + 1, parsed);
    return new Date(cursor).toISOString();
  };
  const baseRecord = (type, uuid, timestamp) => ({
    parentUuid,
    isSidechain: false,
    type,
    uuid,
    timestamp,
    userType: "external",
    entrypoint: "local-agent",
    cwd: sessionContext.outputsDir,
    sessionId: sessionContext.cliSessionId,
    version: TRANSCRIPT_VERSION,
    gitBranch: "HEAD",
  });
  const pushRecord = (record) => {
    records.push(record);
    if (record.uuid) parentUuid = record.uuid;
  };
  for (const sourceMessage of conversation.messages) {
    if (sourceMessage.role === "human") {
      const baseTime = isoToMilliseconds(sourceMessage.createdAt, cursor + 100);
      records.push({
        type: "queue-operation",
        operation: "enqueue",
        timestamp: nextTimestamp(baseTime - 60),
        sessionId: sessionContext.cliSessionId,
      });
      records.push({
        type: "queue-operation",
        operation: "dequeue",
        timestamp: nextTimestamp(baseTime - 20),
        sessionId: sessionContext.cliSessionId,
      });
      const uuid = randomUUID();
      pushRecord({
        ...baseRecord("user", uuid, nextTimestamp(baseTime)),
        promptId: randomUUID(),
        promptSource: "user",
        message: { role: "user", content: userContent(sourceMessage) },
      });
      continue;
    }
    const messageId = `msg_${randomUUID().replaceAll("-", "")}`;
    const assistantEvents = sourceMessage.events.length
      ? sourceMessage.events
      : sourceMessage.text
        ? [{ type: "return", text: sourceMessage.text, sequence: 0 }]
        : [];
    for (let index = 0; index < assistantEvents.length; index += 1) {
      const event = assistantEvents[index];
      const candidateTime =
        event.stopTimestamp ??
        event.startTimestamp ??
        new Date(
          isoToMilliseconds(sourceMessage.createdAt, cursor + 1) + index,
        ).toISOString();
      if (event.type === "cot") {
        if (!event.thinking) continue;
        const uuid = randomUUID();
        pushRecord({
          ...baseRecord("assistant", uuid, nextTimestamp(candidateTime)),
          effort: "low",
          message: {
            model: "claude-sonnet-5",
            id: messageId,
            type: "message",
            role: "assistant",
            content: [
              {
                type: "thinking",
                thinking: event.thinking,
                signature: event.signature ?? "",
              },
            ],
            stop_reason: "tool_use",
            stop_sequence: null,
            stop_details: null,
            usage: emptyUsage(),
          },
        });
        continue;
      }
      if (event.type === "tool_use") {
        const mapped = mapToolUse(event, sessionContext);
        const uuid = randomUUID();
        pushRecord({
          ...baseRecord("assistant", uuid, nextTimestamp(candidateTime)),
          effort: "low",
          message: {
            model: "claude-sonnet-5",
            id: messageId,
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: event.toolUseId,
                name: mapped.name,
                input: mapped.input,
                caller: { type: "direct" },
              },
            ],
            stop_reason: "tool_use",
            stop_sequence: null,
            stop_details: null,
            usage: emptyUsage(),
          },
        });
        continue;
      }
      if (event.type === "tool_result") {
        const mapped = mapToolResult(event, sessionContext);
        const uuid = randomUUID();
        const toolAssistantUuid = parentUuid;
        pushRecord({
          ...baseRecord("user", uuid, nextTimestamp(candidateTime)),
          promptId: randomUUID(),
          sourceToolAssistantUUID: toolAssistantUuid,
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: event.toolUseId,
                content: mapped.content,
                ...(event.isError ? { is_error: true } : {}),
              },
            ],
          },
          toolUseResult: mapped.toolUseResult,
        });
        if (mapped.presentedFiles.length > 0) {
          const attachmentUuid = randomUUID();
          pushRecord({
            ...baseRecord(
              "attachment",
              attachmentUuid,
              nextTimestamp(Date.parse(candidateTime) + 1),
            ),
            attachment: { type: "task_reminder", content: [], itemCount: 0 },
          });
        }
        continue;
      }
      if (event.type === "return" && event.text) {
        const laterTool = assistantEvents
          .slice(index + 1)
          .some((item) => item.type === "tool_use");
        const uuid = randomUUID();
        pushRecord({
          ...baseRecord("assistant", uuid, nextTimestamp(candidateTime)),
          effort: "low",
          message: {
            model: "claude-sonnet-5",
            id: messageId,
            type: "message",
            role: "assistant",
            content: [{ type: "text", text: event.text }],
            stop_reason: laterTool ? "tool_use" : "end_turn",
            stop_sequence: null,
            stop_details: null,
            usage: emptyUsage(),
          },
        });
      }
    }
  }
  records.push({
    type: "last-prompt",
    leafUuid: parentUuid,
    sessionId: sessionContext.cliSessionId,
  });
  return records;
}

function validateTranscript(records) {
  const errors = [];
  let expectedParent = null;
  let leafUuid = null;
  for (const record of records) {
    if (["queue-operation", "last-prompt"].includes(record.type)) continue;
    if (record.parentUuid !== expectedParent) {
      errors.push(
        `Parent mismatch for ${record.uuid}: expected ${expectedParent}, got ${record.parentUuid}`,
      );
    }
    expectedParent = record.uuid;
    leafUuid = record.uuid;
  }
  const lastPrompt = records.findLast((record) => record.type === "last-prompt");
  if (!lastPrompt || lastPrompt.leafUuid !== leafUuid) {
    errors.push("last-prompt leafUuid does not match the transcript leaf");
  }
  const toolUseIds = new Set(
    records.flatMap((record) =>
      Array.isArray(record.message?.content)
        ? record.message.content
            .filter((item) => item.type === "tool_use")
            .map((item) => item.id)
        : [],
    ),
  );
  const toolResultIds = records.flatMap((record) =>
    Array.isArray(record.message?.content)
      ? record.message.content
          .filter((item) => item.type === "tool_result")
          .map((item) => item.tool_use_id)
      : [],
  );
  for (const toolUseId of toolResultIds) {
    if (!toolUseIds.has(toolUseId)) {
      errors.push(`tool_result has no tool_use: ${toolUseId}`);
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    recordCount: records.length,
    toolUseCount: toolUseIds.size,
    toolResultCount: toolResultIds.length,
    thinkingCount: records.filter(
      (record) => record.message?.content?.[0]?.type === "thinking",
    ).length,
  };
}

function createCoworkMapping(project, conversations) {
  return {
    schemaVersion: 1,
    sourceProjectUuid: project.sourceProjectUuid,
    localSpaceId: randomUUID(),
    sessions: Object.fromEntries(
      conversations.map((conversation) => {
        const localSessionId = `local_${randomUUID()}`;
        return [
          conversation.sourceConversationUuid,
          {
            localSessionId,
            cliSessionId: randomUUID(),
            processName: `restored-${conversation.sourceConversationUuid.slice(0, 8)}`,
          },
        ];
      }),
    ),
    createdAt: new Date().toISOString(),
  };
}

async function readBundleConversations(bundleDir, manifest) {
  return Promise.all(
    manifest.conversationUuids.map((conversationUuid) =>
      readFile(
        join(bundleDir, "conversations", conversationUuid, "conversation.json"),
        "utf8",
      ).then(JSON.parse),
    ),
  );
}

async function validateBundle(options) {
  const manifest = JSON.parse(
    await readFile(join(options.bundleDir, "manifest.json"), "utf8"),
  );
  const schemaErrors = [];
  if (manifest.schemaVersion !== 1) {
    schemaErrors.push(`Unsupported Project package schema: ${manifest.schemaVersion}`);
  }
  if (manifest.bundleType !== "claude-project-recovery") {
    schemaErrors.push(`Unsupported Project package type: ${manifest.bundleType}`);
  }
  if (!Array.isArray(manifest.conversationUuids)) {
    schemaErrors.push("Project manifest conversationUuids must be an array");
  }
  if (schemaErrors.length > 0) {
    return {
      ok: false,
      complete: false,
      phase: "validate",
      bundleDir: options.bundleDir,
      projectId: manifest.sourceProjectUuid,
      projectName: manifest.projectName,
      conversationCount: 0,
      checkedOutputs: 0,
      originalOutputsComplete: false,
      recoveryOutputsComplete: false,
      outputDownloadsComplete: false,
      outputs: emptyOutputStatistics(),
      outputTasks: emptyOutputTaskStatistics(),
      incomplete: [],
      errors: schemaErrors,
    };
  }
  const conversations = await readBundleConversations(
    options.bundleDir,
    manifest,
  );
  const outputValidation = await validateOutputAssets({
    bundleRoot: options.bundleDir,
    conversations,
    scopeLabel: manifest.projectName ?? "Project",
  });
  return {
    ...outputValidation,
    phase: "validate",
    bundleDir: options.bundleDir,
    projectId: manifest.sourceProjectUuid,
    projectName: manifest.projectName,
    conversationCount: conversations.length,
  };
}

async function applyProject(options) {
  const bundleValidation = await validateBundle(options);
  if (!bundleValidation.ok) {
    throw new Error(
      `Bundle validation failed:\n${bundleValidation.errors.join("\n")}`,
    );
  }
  if (!bundleValidation.recoveryOutputsComplete && !options.allowMissingOutputs) {
    throw new Error(
      "Project has unavailable outputs; use --allow-missing-outputs to import only validated available assets",
    );
  }
  const [manifest, project, spaces, templateMetadata] = await Promise.all([
    readFile(join(options.bundleDir, "manifest.json"), "utf8").then(JSON.parse),
    readFile(join(options.bundleDir, "project.json"), "utf8").then(JSON.parse),
    readFile(join(options.coworkRoot, "spaces.json"), "utf8").then(JSON.parse),
    readFile(
      join(options.coworkRoot, `${options.templateSessionId}.json`),
      "utf8",
    ).then(JSON.parse),
  ]);
  const conversations = await readBundleConversations(
    options.bundleDir,
    manifest,
  );
  const templateClaudeJson = join(
    options.coworkRoot,
    options.templateSessionId,
    ".claude",
    ".claude.json",
  );
  await access(templateClaudeJson, fsConstants.R_OK);
  const mappingPath = join(options.bundleDir, "cowork-mapping.json");
  const mapping = (await pathExists(mappingPath))
    ? JSON.parse(await readFile(mappingPath, "utf8"))
    : createCoworkMapping(project, conversations);
  if (!(await pathExists(mappingPath))) {
    await writeJsonAtomic(mappingPath, mapping);
  }
  const targetMetadataPaths = Object.values(mapping.sessions).map((session) =>
    join(options.coworkRoot, `${session.localSessionId}.json`),
  );
  const existingTargets = [];
  for (const path of targetMetadataPaths) {
    if (await pathExists(path)) existingTargets.push(path);
  }
  const existingSpace = spaces.spaces.find(
    (space) => space.id === mapping.localSpaceId,
  );
  if (existingTargets.length === targetMetadataPaths.length && existingSpace) {
    for (const [sourceConversationUuid, sessionMapping] of Object.entries(
      mapping.sessions,
    )) {
      const metadataPath = join(
        options.coworkRoot,
        `${sessionMapping.localSessionId}.json`,
      );
      const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
      if (
        metadata.sourceConversationUuid &&
        metadata.sourceConversationUuid !== sourceConversationUuid
      ) {
        throw new Error(
          `Conflicting source conversation UUID: ${sessionMapping.localSessionId}`,
        );
      }
      if (
        metadata.sourceProjectUuid &&
        metadata.sourceProjectUuid !== project.sourceProjectUuid
      ) {
        throw new Error(
          `Conflicting source Project UUID: ${sessionMapping.localSessionId}`,
        );
      }
      await writeJsonAtomic(metadataPath, {
        ...metadata,
        sourceConversationUuid,
        sourceProjectUuid: project.sourceProjectUuid,
      });
    }
    return {
      ok: true,
      phase: "apply",
      idempotent: true,
      projectName: project.name,
      localSpaceId: mapping.localSpaceId,
      sessions: mapping.sessions,
    };
  }
  if (existingTargets.length > 0 || existingSpace) {
    throw new Error("Partial Cowork restore detected; refusing to duplicate it");
  }
  const conflictingSpace = spaces.spaces.find(
    (space) =>
      space.name === project.name && space.id !== mapping.localSpaceId,
  );
  if (conflictingSpace) {
    throw new Error(
      `A Cowork Project named ${project.name} already exists with another ID`,
    );
  }
  await mkdir(options.projectFolder, { recursive: true });
  if (project.promptTemplate) {
    const claudeMd = join(options.projectFolder, "CLAUDE.md");
    if (await pathExists(claudeMd)) {
      throw new Error(`Refusing to overwrite existing Project instructions: ${claudeMd}`);
    }
    await writeTextAtomic(claudeMd, `${project.promptTemplate.trim()}\n`);
  }
  if (project.docs.length > 0) {
    for (const document of project.docs) {
      const destination = join(
        options.projectFolder,
        ".recovered-project-docs",
        `${document.fileUuid}__${document.fileName}.md`,
      );
      await writeTextAtomic(
        destination,
        `# Recovered Project document\n\nOriginal filename: ${document.fileName}\n\n${document.extractedContent}\n`,
      );
    }
  }
  const backupDir =
    options.backupDir ??
    join(
      homedir(),
      ".codex",
      "backups",
      "claude-recovery",
      `project-${project.sourceProjectUuid}-${timestampSlug()}`,
    );
  await mkdir(backupDir, { recursive: true });
  await copyFile(join(options.coworkRoot, "spaces.json"), join(backupDir, "spaces.json"));
  const stageRoot = await mkdtemp(
    join(options.coworkRoot, ".project-restore-stage-"),
  );
  const metadataBySession = new Map();
  const transcriptValidation = {};
  const committedPaths = [];
  let spacesWritten = false;
  try {
    for (const conversation of conversations) {
      const sessionMapping = mapping.sessions[conversation.sourceConversationUuid];
      if (!sessionMapping) {
        throw new Error(
          `Missing Cowork mapping for ${conversation.sourceConversationUuid}`,
        );
      }
      const stageSessionDir = join(stageRoot, sessionMapping.localSessionId);
      const outputsDir = join(stageSessionDir, "outputs");
      const uploadsDir = join(stageSessionDir, "uploads");
      await Promise.all([
        mkdir(outputsDir, { recursive: true }),
        mkdir(uploadsDir, { recursive: true }),
        mkdir(join(stageSessionDir, ".claude"), { recursive: true }),
      ]);
      await copyFile(
        templateClaudeJson,
        join(stageSessionDir, ".claude", ".claude.json"),
      );
      await writeTextAtomic(join(stageSessionDir, "audit.jsonl"), "");
      for (const output of conversation.outputs) {
        if (!["downloaded", "reconstructed"].includes(output.asset.status)) {
          continue;
        }
        const source = join(options.bundleDir, output.asset.relativePath);
        const destination = join(outputsDir, output.fileName);
        await copyFile(source, destination);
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
        join(uploadsDir, "recovered-upload-metadata.json"),
        uploadMetadata,
      );
      const finalSessionDir = join(
        options.coworkRoot,
        sessionMapping.localSessionId,
      );
      const finalOutputsDir = join(finalSessionDir, "outputs");
      const sessionContext = {
        ...sessionMapping,
        outputsDir: finalOutputsDir,
      };
      const records = compileConversation(conversation, sessionContext);
      const validation = validateTranscript(records);
      transcriptValidation[conversation.sourceConversationUuid] = validation;
      if (!validation.ok) {
        throw new Error(
          `Transcript validation failed for ${conversation.title}: ${validation.errors.join("; ")}`,
        );
      }
      const escapedCwd = escapeCwd(finalOutputsDir);
      const transcriptDir = join(
        stageSessionDir,
        ".claude",
        "projects",
        escapedCwd,
      );
      await mkdir(transcriptDir, { recursive: true });
      await writeTextAtomic(
        join(transcriptDir, `${sessionMapping.cliSessionId}.jsonl`),
        `${records.map((record) => JSON.stringify(stripUndefined(record))).join("\n")}\n`,
      );
      const firstHuman = conversation.messages.find(
        (message) => message.role === "human",
      );
      const metadata = {
        ...templateMetadata,
        sessionId: sessionMapping.localSessionId,
        cliSessionId: sessionMapping.cliSessionId,
        title: conversation.title,
        initialMessage: firstHuman ? userContent(firstHuman) : "",
        cwd: finalOutputsDir,
        createdAt: isoToMilliseconds(conversation.createdAt),
        lastActivityAt: isoToMilliseconds(conversation.updatedAt),
        processName: sessionMapping.processName,
        vmProcessName: sessionMapping.processName,
        spaceId: mapping.localSpaceId,
        userSelectedFolders: [options.projectFolder],
        resolvedFolderKinds: [
          { display: options.projectFolder, kind: "local" },
        ],
        isArchived: false,
        model: "claude-sonnet-5",
        sourceConversationUuid: conversation.sourceConversationUuid,
        sourceProjectUuid: project.sourceProjectUuid,
      };
      metadataBySession.set(sessionMapping.localSessionId, metadata);
    }
    const newSpace = {
      id: mapping.localSpaceId,
      name: project.name,
      folders: [{ path: options.projectFolder }],
      projects: [],
      links: [],
      origin: "user",
      createdAt: isoToMilliseconds(project.createdAt),
      updatedAt: isoToMilliseconds(project.updatedAt),
    };
    const updatedSpaces = {
      ...spaces,
      spaces: [...spaces.spaces, newSpace],
    };
    for (const sessionMapping of Object.values(mapping.sessions)) {
      const source = join(stageRoot, sessionMapping.localSessionId);
      const destination = join(options.coworkRoot, sessionMapping.localSessionId);
      if (await pathExists(destination)) {
        throw new Error(`Cowork session already exists: ${destination}`);
      }
      await rename(source, destination);
      committedPaths.push(destination);
    }
    for (const [localSessionId, metadata] of metadataBySession) {
      const metadataPath = join(options.coworkRoot, `${localSessionId}.json`);
      await writeJsonAtomic(metadataPath, metadata);
      committedPaths.push(metadataPath);
    }
    await writeJsonAtomic(join(options.coworkRoot, "spaces.json"), updatedSpaces);
    spacesWritten = true;
    mapping.appliedAt = new Date().toISOString();
    mapping.projectFolder = options.projectFolder;
    mapping.backupDir = backupDir;
    mapping.transcriptValidation = transcriptValidation;
    await writeJsonAtomic(mappingPath, mapping);
    return {
      ok: true,
      phase: "apply",
      idempotent: false,
      projectName: project.name,
      sourceProjectUuid: project.sourceProjectUuid,
      localSpaceId: mapping.localSpaceId,
      projectFolder: options.projectFolder,
      backupDir,
      sessions: mapping.sessions,
      transcriptValidation,
    };
  } catch (error) {
    if (spacesWritten) {
      await writeJsonAtomic(join(options.coworkRoot, "spaces.json"), spaces).catch(
        () => {},
      );
    }
    for (const path of committedPaths.reverse()) {
      await rm(path, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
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
    if (options.command === "prepare") {
      authorized = await authorizeOrganizationSession({
        auth: authProviderOptionsFromArgs(options),
        resolver: {
          explicitOrganizationId: options.organizationId,
          exportPath: options.exportDir,
          exportArchivePath: options.exportArchivePath,
          projectIds: [options.projectId],
          knownResourceUrls: options.knownResourceUrls,
          recoveryManifestPaths: options.recoveryManifestPaths,
          metadataPaths: options.metadataPaths,
          timeoutMs: options.timeoutMs,
        },
      });
      options.organizationResolution = authorized.organizationResolution;
      options.organizationId = options.organizationResolution.organizationId;
    }
    const result =
      options.command === "prepare"
        ? await prepareProject(options, authorized.session)
        : options.command === "apply"
          ? await applyProject(options)
          : await validateBundle(options);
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

export {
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
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
