#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  authProviderOptionsFromArgs,
} from "../src/auth/registry.mjs";
import { authorizeOrganizationSession } from "../src/auth/organization-session.mjs";
import { ClaudeApiClient } from "../src/claude/api-client.mjs";
import {
  requireOrganizationId,
  resolveOrganizationId,
} from "../src/claude/organization-resolver.mjs";
import {
  projectConversationsEndpoint,
  projectDocsEndpoint,
  projectEndpoint,
  projectFilesEndpoint,
} from "../src/claude/endpoints.mjs";
import { safeErrorResult, sanitizeUrl } from "../src/core/errors.mjs";
import { exitCodeFor } from "../src/cli/exit-codes.mjs";

function usage() {
  return `Claude Project context capture

Read Project, Memory, Instructions, and text documents from an official Claude
export. Online mode enriches the package through an explicitly selected
AuthProvider; workflows never receive Cookie values.

  node project-context-export.mjs \\
    --export-dir /path/to/data-ORGANIZATION-BATCH \\
    --project-id PROJECT-UUID \\
    --out-dir /path/to/result --offline --force

Online authentication:
  --auth-provider ID
  --cookie-file PATH
  --cdp-endpoint URL
  --edge-user-data-dir PATH   Deprecated custom Chromium compatibility input
  --edge-profile NAME         Deprecated custom Chromium compatibility input
  --edge-binary PATH          Deprecated custom Chromium compatibility input

Other:
  --organization-id UUID      Optional highest-priority override
  --export-zip PATH           Original export ZIP name as trusted evidence
  --known-resource-url URL    Trusted claude.ai API URL; repeatable
  --recovery-manifest PATH    Existing recovery Manifest; repeatable
  --metadata-file PATH        Supported local metadata; repeatable
  --timeout-ms NUMBER         Default: 30000
  --delete-cookie-file-after-use
  --offline
  --force
  --help

Do not pass Cookie plaintext through chat, arguments, environment variables,
reports, plans, or packages.`;
}

function parseArgs(argv) {
  const options = {
    timeoutMs: 30000,
    offline: false,
    force: false,
    edgeUserDataDir: null,
    edgeProfile: null,
    edgeBinary: null,
    knownResourceUrls: [],
    recoveryManifestPaths: [],
    metadataPaths: [],
  };
  const values = new Map([
    ["--export-dir", "exportDir"],
    ["--organization-id", "organizationId"],
    ["--export-zip", "exportArchivePath"],
    ["--project-id", "projectId"],
    ["--out-dir", "outDir"],
    ["--auth-provider", "authProvider"],
    ["--cookie-file", "cookieFile"],
    ["--cdp-endpoint", "cdpEndpoint"],
    ["--edge-user-data-dir", "edgeUserDataDir"],
    ["--edge-profile", "edgeProfile"],
    ["--edge-binary", "edgeBinary"],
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
    if (argument === "--help" || argument === "-h") return { help: true };
    if (argument === "--offline") {
      options.offline = true;
      continue;
    }
    if (argument === "--force") {
      options.force = true;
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
    if (argument.startsWith("--edge-")) {
      options.legacyBrowserProfileExplicit = true;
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
  for (const property of [
    "exportDir",
    "outDir",
    "cookieFile",
    "exportArchivePath",
    "edgeUserDataDir",
    "edgeBinary",
  ]) {
    if (options[property]) options[property] = resolve(options[property]);
  }
  options.recoveryManifestPaths = options.recoveryManifestPaths.map(resolve);
  options.metadataPaths = options.metadataPaths.map(resolve);
  for (const [property, flag] of [
    ["exportDir", "--export-dir"],
    ["projectId", "--project-id"],
    ["outDir", "--out-dir"],
  ]) {
    if (!options[property]) throw new Error(`Missing ${flag}`);
  }
  if (options.organizationId) {
    options.organizationId = requireOrganizationId(options.organizationId);
  }
  options.timeoutMs = Number(options.timeoutMs);
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 1000) {
    throw new Error("--timeout-ms must be at least 1000");
  }
  if (options.legacyBrowserProfileExplicit && !options.authProvider) {
    options.authProvider = "chromium-profile-custom";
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

async function writeAtomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.part-${process.pid}-${Date.now()}`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    if (await pathExists(path)) await unlink(path);
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function safeName(value) {
  const result = basename(String(value ?? "").trim());
  if (!result || result === "." || result === "..") {
    throw new Error(`Unsafe filename: ${value}`);
  }
  return result.replaceAll("/", "_").replaceAll("\\", "_");
}

function endpoints(organizationId, projectId) {
  return {
    project: projectEndpoint(organizationId, projectId),
    docs: projectDocsEndpoint(organizationId, projectId),
    files: projectFilesEndpoint(organizationId, projectId),
    conversations: projectConversationsEndpoint(organizationId, projectId),
  };
}

function sanitizedAssetReference(value) {
  if (!value) return null;
  return sanitizeUrl(new URL(value, "https://claude.ai").toString());
}

function extractMemory(memories, projectId) {
  for (const row of Array.isArray(memories) ? memories : [memories]) {
    const value = row?.project_memories?.[projectId];
    if (typeof value === "string") return value;
  }
  return null;
}

function normalizeFiles(value) {
  const rows = Array.isArray(value)
    ? value
    : Array.isArray(value?.data)
      ? value.data
      : Array.isArray(value?.files)
        ? value.files
        : [];
  return rows.map((item) => {
    const asset =
      item.document_asset ?? item.preview_asset ?? item.download_asset ?? null;
    return {
      uuid: item.uuid ?? item.file_uuid ?? item.fileUuid ?? item.id ?? null,
      fileName:
        item.file_name ?? item.filename ?? item.name ?? item.sanitized_name ?? null,
      fileKind: item.file_kind ?? item.fileKind ?? null,
      sizeBytes: item.size_bytes ?? item.sizeBytes ?? null,
      createdAt: item.created_at ?? item.createdAt ?? null,
      path: item.path ?? null,
      assetPath: asset?.url ?? null,
      assetVariant: asset?.file_variant ?? null,
      assetSource: item.document_asset
        ? "document_asset"
        : item.preview_asset
          ? "preview_asset"
          : item.download_asset
            ? "download_asset"
            : null,
    };
  }).filter((item) => item.uuid && item.fileName);
}

function signature(bytes) {
  if (bytes.subarray(0, 5).toString("ascii") === "%PDF-") return "pdf";
  if (bytes.subarray(0, 4).toString("hex") === "504b0304") return "zip";
  return "unknown";
}

function rows(value, keys) {
  if (Array.isArray(value)) return value;
  for (const key of keys) {
    if (Array.isArray(value?.[key])) return value[key];
  }
  return [];
}

export async function runProbe(options) {
  const projectPath = join(
    options.exportDir,
    "projects",
    `${options.projectId}.json`,
  );
  const memoriesPath = join(options.exportDir, "memories.json");
  const [project, memories] = await Promise.all([
    readFile(projectPath, "utf8").then(JSON.parse),
    readFile(memoriesPath, "utf8").then(JSON.parse),
  ]);
  if (project.uuid !== options.projectId) {
    throw new Error("Project UUID does not match the selected export file");
  }
  const memory = extractMemory(memories, options.projectId);
  const instructions = project.prompt_template ?? "";
  const urls = endpoints(options.organizationId, options.projectId);

  if (await pathExists(options.outDir)) {
    if (!options.force) throw new Error(`Output exists: ${options.outDir}`);
    await rm(options.outDir, { recursive: true, force: true });
  }
  await Promise.all([
    mkdir(join(options.outDir, "docs"), { recursive: true }),
    mkdir(join(options.outDir, "files"), { recursive: true }),
  ]);
  await writeAtomic(join(options.outDir, "memory.md"), memory ?? "");
  await writeAtomic(join(options.outDir, "instructions.md"), instructions);

  const docs = [];
  for (const document of project.docs ?? []) {
    const fileUuid = document.uuid;
    const fileName = safeName(document.filename ?? document.file_name);
    const content = Buffer.from(document.content ?? "", "utf8");
    const relativePath = `docs/${fileUuid}__${fileName}`;
    await writeAtomic(join(options.outDir, relativePath), content);
    docs.push({
      fileUuid,
      fileName,
      relativePath,
      bytes: content.length,
      sha256: sha256(content),
      source: "official-export",
    });
  }

  let online = null;
  const downloadedFiles = [];
  if (!options.offline) {
    if (!options.session) {
      throw new Error("Online Project context capture requires ClaudeSession");
    }
    const api = new ClaudeApiClient(options.session, options.organizationId);
    const referer = api.projectReferer(options.projectId);
    const [projectApi, docsApi, filesApi] = await Promise.all([
      api.project(options.projectId),
      api.projectDocs(options.projectId),
      api.projectFiles(options.projectId),
    ]);
    const currentFiles = normalizeFiles(filesApi);
    for (const file of currentFiles) {
      if (!file.assetPath) continue;
      const downloadUrl = new URL(file.assetPath, "https://claude.ai").toString();
      const response = await options.session.requestAssetBytes(downloadUrl, {
        referer,
        timeoutMs: options.timeoutMs,
      });
      const bytes = response.bytes;
      const fileName = safeName(file.fileName);
      const relativePath = `files/${file.uuid}__${fileName}`;
      await writeAtomic(join(options.outDir, relativePath), bytes);
      const { assetPath: privateAssetPath, ...safeFile } = file;
      downloadedFiles.push({
        ...safeFile,
        assetPath: sanitizedAssetReference(privateAssetPath),
        relativePath,
        bytes: bytes.length,
        sha256: sha256(bytes),
        signature: signature(bytes),
        contentType: response.headers.get("content-type"),
        contentDisposition: response.headers.get("content-disposition"),
        source: "authenticated-api-from-export-ids",
      });
    }
    const apiDocs = rows(docsApi, ["data", "docs"]);
    for (const document of apiDocs) {
      const fileUuid = document.uuid ?? document.file_uuid ?? null;
      const rawName = document.file_name ?? document.filename ?? null;
      if (!fileUuid || !rawName) continue;
      const fileName = safeName(rawName);
      const content = Buffer.from(document.content ?? "", "utf8");
      const relativePath = `docs/${fileUuid}__${fileName}`;
      const record = {
        fileUuid,
        fileName,
        relativePath,
        bytes: content.length,
        sha256: sha256(content),
        source: "authenticated-api-current",
      };
      const existingIndex = docs.findIndex((item) => item.fileUuid === fileUuid);
      if (existingIndex >= 0) {
        const existing = docs[existingIndex];
        if (existing.sha256 !== record.sha256 || existing.fileName !== fileName) {
          await writeAtomic(join(options.outDir, relativePath), content);
          docs[existingIndex] = record;
        }
      } else {
        await writeAtomic(join(options.outDir, relativePath), content);
        docs.push(record);
      }
    }
    const expectedFileCount = projectApi.files_count ?? null;
    const representedApiDocIds = new Set(docs.map((item) => item.fileUuid));
    const unresolvedDocs = apiDocs
      .filter((item) => {
        const uuid = item.uuid ?? item.file_uuid ?? null;
        return uuid && !representedApiDocIds.has(uuid);
      })
      .map((item) => item.uuid ?? item.file_uuid);
    const unresolvedFiles = currentFiles.filter((file) => !file.assetPath);
    online = {
      complete:
        unresolvedDocs.length === 0 &&
        unresolvedFiles.length === 0 &&
        (expectedFileCount === null || expectedFileCount === currentFiles.length),
      authProvider: options.session.provider.kind,
      cookiesStored: false,
      project: {
        uuid: projectApi.uuid ?? null,
        name: projectApi.name ?? null,
        docsCount: projectApi.docs_count ?? null,
        filesCount: projectApi.files_count ?? null,
        instructions: projectApi.prompt_template ?? "",
      },
      docs: apiDocs.map((item) => ({
        fileUuid: item.uuid ?? item.file_uuid,
        fileName: item.file_name ?? item.filename,
        bytes: Buffer.byteLength(item.content ?? ""),
        sha256: sha256(Buffer.from(item.content ?? "", "utf8")),
      })),
      files: downloadedFiles,
      unresolvedDocs,
      unresolvedFiles,
    };
    await Promise.all([
      writeAtomic(
        join(options.outDir, "api-project.json"),
        `${JSON.stringify(projectApi, null, 2)}\n`,
      ),
      writeAtomic(
        join(options.outDir, "api-docs.json"),
        `${JSON.stringify(docsApi, null, 2)}\n`,
      ),
      writeAtomic(
        join(options.outDir, "api-files.json"),
        `${JSON.stringify(currentFiles.map((file) => ({
          ...file,
          assetPath: sanitizedAssetReference(file.assetPath),
        })), null, 2)}\n`,
      ),
    ]);
  }

  const manifest = {
    schemaVersion: 1,
    bundleType: "claude-project-context",
    organizationId: options.organizationId,
    organizationSource:
      options.organizationResolution?.source ?? "explicit",
    organizationDiagnostics:
      options.organizationResolution?.diagnostics ?? { warnings: [] },
    projectId: options.projectId,
    projectName: project.name ?? "",
    description: project.description ?? "",
    sourceExport: basename(options.exportDir),
    memory: {
      present: memory !== null,
      relativePath: "memory.md",
      bytes: Buffer.byteLength(memory ?? ""),
      sha256: sha256(Buffer.from(memory ?? "", "utf8")),
      source: "memories.json.project_memories",
    },
    instructions: {
      present: Object.hasOwn(project, "prompt_template"),
      empty: instructions.length === 0,
      relativePath: "instructions.md",
      bytes: Buffer.byteLength(instructions),
      sha256: sha256(Buffer.from(instructions, "utf8")),
      source: "projects/PROJECT.json.prompt_template",
    },
    docs,
    exportContainsBinaryProjectFileMetadata: false,
    endpoints: urls,
    online,
    complete: online?.complete ?? false,
  };
  await writeAtomic(
    join(options.outDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return {
    ok: true,
    outDir: options.outDir,
    organizationId: options.organizationId,
    organizationSource:
      options.organizationResolution?.source ?? "explicit",
    projectName: manifest.projectName,
    memoryPresent: manifest.memory.present,
    instructionsPresent: manifest.instructions.present,
    instructionsEmpty: manifest.instructions.empty,
    exportDocs: docs.length,
    downloadedFiles: downloadedFiles.length,
    online: !options.offline,
    complete: manifest.complete,
  };
}

async function main() {
  let authorized = null;
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      return;
    }
    if (!options.offline) {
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
      options.session = authorized.session;
      options.organizationResolution = authorized.organizationResolution;
    } else {
      options.organizationResolution = await resolveOrganizationId({
        explicitOrganizationId: options.organizationId,
        exportPath: options.exportDir,
        exportArchivePath: options.exportArchivePath,
        knownResourceUrls: options.knownResourceUrls,
        recoveryManifestPaths: options.recoveryManifestPaths,
        metadataPaths: options.metadataPaths,
        timeoutMs: options.timeoutMs,
      });
    }
    options.organizationId = options.organizationResolution.organizationId;
    const result = await runProbe(options);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    const result = safeErrorResult(error);
    process.stderr.write(`${JSON.stringify(result, null, 2)}\n`);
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
