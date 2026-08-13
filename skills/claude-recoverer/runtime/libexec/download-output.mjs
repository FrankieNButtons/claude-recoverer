#!/usr/bin/env node

import {
  readFile,
} from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  authProviderOptionsFromArgs,
} from "../src/auth/registry.mjs";
import { authorizeOrganizationSession } from "../src/auth/organization-session.mjs";
import { safeErrorResult, sanitizeUrl } from "../src/core/errors.mjs";
import { exitCodeFor } from "../src/cli/exit-codes.mjs";
import { outputDownloadEndpoint } from "../src/claude/endpoints.mjs";
import {
  requireOrganizationId,
  resolveOrganizationId,
} from "../src/claude/organization-resolver.mjs";
import { recoverRemoteAsset } from "../src/assets/recovery.mjs";

const OUTPUT_PREFIX = "/mnt/user-data/outputs/";

function usage() {
  return `Claude output-file downloader

Organization:
  --organization-id UUID                  Optional highest-priority override
  --export-zip PATH                       Original export ZIP name
  --known-resource-url URL                Trusted claude.ai API URL; repeatable
  --recovery-manifest PATH                Existing recovery Manifest; repeatable
  --metadata-file PATH                    Supported local metadata; repeatable

Required:
  --conversation-id UUID                 May be inferred with --export-json + --file-uuid

Select one output:
  --remote-path /mnt/user-data/outputs/file.docx
  --file-name file.docx                  Expands to /mnt/user-data/outputs/file.docx
  --export-json conversations.json --file-uuid UUID

Destination:
  --out /absolute/path/file.docx         Recommended
  --output-dir /absolute/directory       Keeps the original basename

Authentication:
  --auth-provider PROVIDER-ID             Required unless --dry-run
  --cookie-file /path/to/cookies.txt      With cookie-file provider
  --cdp-endpoint http://127.0.0.1:PORT    With remote-cdp provider

Discover providers first:
  claude-recoverer auth discover --json

Other:
  --force                                Replace an existing destination
  --dry-run                              Resolve metadata and URL without reading cookies
  --timeout-ms 30000
  --help

Cookie values remain private to ClaudeSession and are never accepted as arguments,
printed, or written to disk by this script.`;
}

function parseArgs(argv) {
  const options = {
    timeoutMs: 30000,
    force: false,
    dryRun: false,
    knownResourceUrls: [],
    recoveryManifestPaths: [],
    metadataPaths: [],
  };
  const valueOptions = new Map([
    ["--organization-id", "organizationId"],
    ["--export-zip", "exportArchivePath"],
    ["--conversation-id", "conversationId"],
    ["--remote-path", "remotePath"],
    ["--file-name", "fileName"],
    ["--file-uuid", "fileUuid"],
    ["--export-json", "exportJson"],
    ["--out", "out"],
    ["--output-dir", "outputDir"],
    ["--auth-provider", "authProvider"],
    ["--cookie-file", "cookieFile"],
    ["--cdp-endpoint", "cdpEndpoint"],
    ["--timeout-ms", "timeoutMs"],
    ["--user-agent", "userAgent"],
    ["--user-agent-browser", "userAgentBrowser"],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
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
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    if (argument === "--force") {
      options.force = true;
      continue;
    }
    if (argument === "--dry-run") {
      options.dryRun = true;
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
    throw new Error("--timeout-ms must be a number of at least 1000");
  }
  if (options.out && options.outputDir) {
    throw new Error("Use either --out or --output-dir, not both");
  }
  for (const property of [
    "exportArchivePath",
    "cookieFile",
  ]) {
    if (options[property]) options[property] = resolve(options[property]);
  }
  options.recoveryManifestPaths = options.recoveryManifestPaths.map(resolve);
  options.metadataPaths = options.metadataPaths.map(resolve);
  if (options.organizationId) {
    options.organizationId = requireOrganizationId(options.organizationId);
  }
  return options;
}

function isObject(value) {
  return value !== null && typeof value === "object";
}

function* walk(value) {
  if (Array.isArray(value)) {
    for (const item of value) {
      yield* walk(item);
    }
    return;
  }
  if (!isObject(value)) {
    return;
  }
  yield value;
  for (const child of Object.values(value)) {
    yield* walk(child);
  }
}

export async function resolveOutput(options) {
  let conversationId = options.conversationId;
  let remotePath = options.remotePath;
  let fileUuid = options.fileUuid;
  let conversationTitle = null;
  let resolvedFromExport = false;

  if (options.exportJson) {
    const exportPath = resolve(options.exportJson);
    const parsed = JSON.parse(await readFile(exportPath, "utf8"));
    if (!Array.isArray(parsed)) {
      throw new Error("The export JSON must contain a top-level conversation array");
    }

    const candidateConversations = conversationId
      ? parsed.filter((conversation) => conversation.uuid === conversationId)
      : parsed;
    if (conversationId && candidateConversations.length === 0) {
      throw new Error(`Conversation not found in export: ${conversationId}`);
    }

    const matches = [];
    for (const conversation of candidateConversations) {
      for (const item of walk(conversation.chat_messages ?? [])) {
        if (item.type !== "local_resource") {
          continue;
        }
        if (typeof item.file_path !== "string") {
          continue;
        }
        if (!item.file_path.startsWith(OUTPUT_PREFIX)) {
          continue;
        }
        const matchesUuid = fileUuid && item.uuid === fileUuid;
        const matchesPath = remotePath && item.file_path === remotePath;
        const matchesName =
          options.fileName && basename(item.file_path) === options.fileName;
        if (matchesUuid || matchesPath || matchesName) {
          matches.push({
            conversationId: conversation.uuid,
            conversationTitle: conversation.name ?? null,
            remotePath: item.file_path,
            fileUuid: item.uuid ?? null,
          });
        }
      }
    }

    const uniqueMatches = [
      ...new Map(
        matches.map((match) => [
          `${match.conversationId}\0${match.remotePath}\0${match.fileUuid}`,
          match,
        ]),
      ).values(),
    ];
    if (uniqueMatches.length === 0 && (fileUuid || remotePath || options.fileName)) {
      throw new Error("No matching output local_resource was found in the export");
    }
    if (uniqueMatches.length > 1) {
      throw new Error(
        `Output selector is ambiguous; ${uniqueMatches.length} export records matched`,
      );
    }
    if (uniqueMatches.length === 1) {
      const match = uniqueMatches[0];
      conversationId = match.conversationId;
      conversationTitle = match.conversationTitle;
      remotePath = match.remotePath;
      fileUuid = match.fileUuid;
      resolvedFromExport = true;
    }
  }

  if (!remotePath && options.fileName) {
    if (basename(options.fileName) !== options.fileName) {
      throw new Error("--file-name must be a basename without directory components");
    }
    remotePath = `${OUTPUT_PREFIX}${options.fileName}`;
  }
  if (!remotePath) {
    throw new Error(
      "Specify --remote-path, --file-name, or --export-json with --file-uuid",
    );
  }
  if (!remotePath.startsWith(OUTPUT_PREFIX)) {
    throw new Error(`Remote path must start with ${OUTPUT_PREFIX}`);
  }
  if (!conversationId) {
    throw new Error("Missing --conversation-id and it could not be inferred");
  }

  return {
    conversationId,
    conversationTitle,
    remotePath,
    fileName: basename(remotePath),
    fileUuid: fileUuid ?? null,
    resolvedFromExport,
  };
}

export function buildDownloadUrl(organizationId, conversationId, remotePath) {
  return outputDownloadEndpoint(organizationId, conversationId, remotePath);
}

async function resolveDestination(options, fileName) {
  if (options.out) {
    return resolve(options.out);
  }
  if (options.outputDir) {
    return join(resolve(options.outputDir), fileName);
  }
  return resolve(fileName);
}

export async function downloadOutput(options, session = null) {
  options.organizationResolution ??= await resolveOrganizationId({
    explicitOrganizationId: Object.hasOwn(options, "explicitOrganizationId")
      ? options.explicitOrganizationId
      : options.organizationId,
    exportPath: options.exportJson,
    exportArchivePath: options.exportArchivePath,
    session,
    organizations: options.organizations,
    knownResourceUrls: options.knownResourceUrls,
    recoveryManifestPaths: options.recoveryManifestPaths,
    metadataPaths: options.metadataPaths,
    timeoutMs: options.timeoutMs,
  });
  options.organizationId = options.organizationResolution.organizationId;
  const resolvedOutput = await resolveOutput(options);
  const requestUrl = buildDownloadUrl(
    options.organizationId,
    resolvedOutput.conversationId,
    resolvedOutput.remotePath,
  );
  const destination = await resolveDestination(options, resolvedOutput.fileName);
  const baseResult = {
    ok: true,
    organizationId: options.organizationId,
    organizationSource: options.organizationResolution.source,
    organizationDiagnostics: options.organizationResolution.diagnostics,
    conversationId: resolvedOutput.conversationId,
    conversationTitle: resolvedOutput.conversationTitle,
    fileUuid: resolvedOutput.fileUuid,
    fileName: resolvedOutput.fileName,
    remotePath: resolvedOutput.remotePath,
    requestEndpoint: sanitizeUrl(requestUrl),
    output: destination,
    resolvedFromExport: resolvedOutput.resolvedFromExport,
  };
  if (options.dryRun) {
    return { ...baseResult, dryRun: true };
  }

  if (!session) {
    throw new Error("Authenticated ClaudeSession is required");
  }
  const recovered = await recoverRemoteAsset(session, {
    url: requestUrl,
    referer: `https://claude.ai/chat/${resolvedOutput.conversationId}`,
    timeoutMs: options.timeoutMs,
    fileName: resolvedOutput.fileName,
    destination,
    force: options.force,
  });
  return {
    ...baseResult,
    ...recovered,
    authProvider: session.provider.kind,
  };
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      return;
    }
    options.explicitOrganizationId = options.organizationId ?? null;
    if (options.dryRun) {
      const result = await downloadOutput(options);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    const authorized = await authorizeOrganizationSession({
      auth: authProviderOptionsFromArgs(options),
      resolver: {
        explicitOrganizationId: options.explicitOrganizationId,
        exportPath: options.exportJson,
        exportArchivePath: options.exportArchivePath,
        knownResourceUrls: options.knownResourceUrls,
        recoveryManifestPaths: options.recoveryManifestPaths,
        metadataPaths: options.metadataPaths,
        timeoutMs: options.timeoutMs,
      },
    });
    options.organizationResolution = authorized.organizationResolution;
    options.organizationId = options.organizationResolution.organizationId;
    let result;
    try {
      result = await downloadOutput(options, authorized.session);
    } finally {
      await authorized.session.close();
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    const result = safeErrorResult(error);
    process.stderr.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = exitCodeFor(result.status);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
