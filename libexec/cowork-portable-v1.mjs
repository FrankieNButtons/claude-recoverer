#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import {
  access,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  dirname,
  extname,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { pathToFileURL } from "node:url";
import { extractZip, packDirectory } from "../src/packages/archive.mjs";
import {
  discoverCoworkRoot,
  discoverNativeProjectRoot,
  requireTemplateSessionId,
} from "./cowork-paths.mjs";

const DEFAULT_COWORK_ROOT = discoverCoworkRoot();
const DEFAULT_PROJECT_ROOT = discoverNativeProjectRoot(DEFAULT_COWORK_ROOT);
const SAFE_PROJECT_EXCLUDED_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".venv",
  "venv",
  "node_modules",
  "__pycache__",
  ".cache",
]);
const SAFE_PROJECT_EXCLUDED_FILE_PATTERNS = [
  /^\.DS_Store$/,
  /^\.env(?:\.|$)/i,
  /(?:^|[-_.])credentials?(?:[-_.]|$)/i,
  /(?:^|[-_.])secrets?(?:[-_.]|$)/i,
  /\.(?:pem|key|p12|pfx)$/i,
  /^Cookies(?:-journal|-wal|-shm)?$/,
  /^Local State$/,
];
const TRANSIENT_FILE_PATTERNS = [/^\.~lock\./, /\.tmp$/i];

function usage() {
  return `Claude Cowork portable backup v1

Inventory local Cowork:
  node cowork-portable-v1.mjs inventory

Export directly to a portable ZIP:
  node cowork-portable-v1.mjs export \\
    --zip-out /path/to/cowork-backup.zip \\
    --projects all --conversations all

Validate or list:
  node cowork-portable-v1.mjs validate --package /path/to/package-or.zip
  node cowork-portable-v1.mjs list --package /path/to/package-or.zip

Import on this or another supported device:
  node cowork-portable-v1.mjs import \\
    --package /path/to/package-or.zip \\
    --projects all --conversations all

Selection:
  --projects all|none|SPACE-ID-or-exact-name,...
  --conversations all|none|SESSION-ID-or-exact-title,...

Project files:
  --project-files safe|all|none   Default: safe
    safe excludes source-control internals, dependencies, environment files,
    credential-like files, private keys, symlinks, and files over 50 MiB.

Other:
  --bundle-dir PATH               Optional unpacked package destination
  --zip-out PATH                  Optional ZIP destination; export requires one
                                  of --bundle-dir or --zip-out
  --cowork-root PATH              Default: ${DEFAULT_COWORK_ROOT}
  --project-root PATH             Default: ${DEFAULT_PROJECT_ROOT}
  --template-session-id ID        Target Cowork metadata/config template
  --force                         Replace selected package outputs

The package never copies Cookie databases, audit keys, or .claude.json account
state. Imports use the target device's existing Cowork template instead.`;
}

function parseArgs(argv) {
  const command = argv[0];
  if (!command || command === "--help" || command === "-h") {
    return { help: true };
  }
  if (!["inventory", "export", "validate", "list", "pack", "import"].includes(command)) {
    throw new Error(`Unknown command: ${command}`);
  }
  const options = {
    command,
    coworkRoot: DEFAULT_COWORK_ROOT,
    projectRoot: null,
    templateSessionId: null,
    projects: "all",
    conversations: "all",
    projectFiles: "safe",
    force: false,
  };
  const values = new Map([
    ["--bundle-dir", "bundleDir"],
    ["--zip-out", "zipOut"],
    ["--package", "packagePath"],
    ["--cowork-root", "coworkRoot"],
    ["--project-root", "projectRoot"],
    ["--template-session-id", "templateSessionId"],
    ["--projects", "projects"],
    ["--conversations", "conversations"],
    ["--project-files", "projectFiles"],
  ]);
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--force") {
      options.force = true;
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
  for (const property of [
    "bundleDir",
    "zipOut",
    "packagePath",
    "coworkRoot",
    "projectRoot",
  ]) {
    if (options[property]) options[property] = resolve(options[property]);
  }
  if (!options.projectRoot) {
    options.projectRoot = discoverNativeProjectRoot(options.coworkRoot);
  }
  if (!["safe", "all", "none"].includes(options.projectFiles)) {
    throw new Error("--project-files must be safe, all, or none");
  }
  if (command === "export" && !options.bundleDir && !options.zipOut) {
    throw new Error("export requires --bundle-dir or --zip-out");
  }
  if (command === "export" && !options.bundleDir) {
    const zipBase = basename(options.zipOut, extname(options.zipOut));
    options.bundleDir = join(dirname(options.zipOut), zipBase);
  }
  if (["validate", "list", "import"].includes(command) && !options.packagePath) {
    throw new Error(`Missing --package for ${command}`);
  }
  if (command === "pack" && (!options.bundleDir || !options.zipOut)) {
    throw new Error("pack requires --bundle-dir and --zip-out");
  }
  if (command === "import") {
    options.templateSessionId = requireTemplateSessionId(
      options.coworkRoot,
      options.templateSessionId,
    );
  }
  return options;
}

function timestampSlug() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "Z");
}

function relativePosix(from, to) {
  return relative(from, to).split("\\").join("/");
}

function safeFolderName(value) {
  const cleaned = String(value)
    .replace(/[/:\\]/g, "-")
    .replace(/[\u0000-\u001f]/g, "")
    .trim();
  return cleaned || "Recovered Cowork Project";
}

function uuidFromSeed(seed) {
  const bytes = createHash("sha256").update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temporary, path);
}

async function writeTextAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temporary, value, { mode: 0o600 });
  await rename(temporary, path);
}

async function sha256File(path) {
  const bytes = await readFile(path);
  return createHash("sha256").update(bytes).digest("hex");
}

async function walkFiles(root, relativeRoot = "") {
  if (!(await pathExists(root))) return [];
  const results = [];
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const absolutePath = join(root, entry.name);
    const relativePath = relativeRoot
      ? join(relativeRoot, entry.name)
      : entry.name;
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(absolutePath, relativePath)));
    } else if (entry.isFile()) {
      results.push({ absolutePath, relativePath });
    } else if (entry.isSymbolicLink()) {
      results.push({ absolutePath, relativePath, symbolicLink: true });
    }
  }
  return results;
}

async function findTranscripts(sessionRoot, cliSessionId) {
  const transcriptRoot = join(sessionRoot, ".claude", "projects");
  const files = (await walkFiles(transcriptRoot)).filter(
    (item) => !item.symbolicLink && item.relativePath.endsWith(".jsonl"),
  );
  const measured = [];
  for (const item of files) {
    const info = await stat(item.absolutePath);
    measured.push({
      ...item,
      bytes: info.size,
      exactCliMatch: basename(item.absolutePath, ".jsonl") === cliSessionId,
    });
  }
  return measured.sort(
    (left, right) =>
      Number(right.exactCliMatch) - Number(left.exactCliMatch) ||
      right.bytes - left.bytes ||
      left.relativePath.localeCompare(right.relativePath),
  );
}

function sanitizeMetadata(metadata) {
  const keys = [
    "title",
    "initialMessage",
    "createdAt",
    "lastActivityAt",
    "isArchived",
    "model",
    "documentFunnelEnabled",
    "hostLoopMode",
    "memoryEnabled",
    "skillsEnabled",
    "enabledMcpTools",
    "pluginsEnabled",
    "egressAllowedDomains",
    "sourceConversationUuid",
    "sourceProjectUuid",
  ];
  return Object.fromEntries(
    keys
      .filter((key) => metadata[key] !== undefined)
      .map((key) => [key, metadata[key]]),
  );
}

async function inventoryCowork(options) {
  const spacesDocument = JSON.parse(
    await readFile(join(options.coworkRoot, "spaces.json"), "utf8"),
  );
  const spaces = Array.isArray(spacesDocument.spaces)
    ? spacesDocument.spaces
    : [];
  const spaceById = new Map(spaces.map((space) => [space.id, space]));
  const metadataFiles = (await readdir(options.coworkRoot))
    .filter((name) => /^local_.+\.json$/.test(name))
    .sort();
  const sessions = [];
  for (const metadataFile of metadataFiles) {
    const metadataPath = join(options.coworkRoot, metadataFile);
    let metadata;
    try {
      metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    } catch (error) {
      sessions.push({
        sourceSessionId: metadataFile.slice(0, -5),
        metadataFile,
        complete: false,
        errors: [`Invalid metadata JSON: ${error.message}`],
      });
      continue;
    }
    const sourceSessionId = metadata.sessionId ?? metadataFile.slice(0, -5);
    const sessionRoot = join(options.coworkRoot, sourceSessionId);
    const errors = [];
    if (!(await pathExists(sessionRoot))) errors.push("Missing session directory");
    const transcripts = await findTranscripts(
      sessionRoot,
      metadata.cliSessionId,
    );
    if (transcripts.length === 0) errors.push("Missing transcript JSONL");
    const knownSpace = metadata.spaceId
      ? spaceById.get(metadata.spaceId) ?? null
      : null;
    sessions.push({
      sourceSessionId,
      sourceCliSessionId: metadata.cliSessionId ?? null,
      metadataFile,
      metadataPath,
      sessionRoot,
      title: metadata.title ?? "",
      metadata,
      spaceId: knownSpace?.id ?? null,
      orphanedSpaceId:
        metadata.spaceId && !knownSpace ? metadata.spaceId : null,
      classification: knownSpace ? "project" : "standalone",
      transcriptCount: transcripts.length,
      transcripts,
      complete: errors.length === 0,
      errors,
    });
  }
  const projectRows = spaces.map((space) => ({
    id: space.id,
    name: space.name,
    folders: space.folders ?? [],
    sessionCount: sessions.filter((session) => session.spaceId === space.id)
      .length,
    space,
  }));
  const standalone = sessions.filter(
    (session) => session.classification === "standalone",
  );
  return {
    ok: sessions.every((session) => session.complete),
    phase: "inventory",
    coworkRoot: options.coworkRoot,
    spacesDocument,
    projects: projectRows,
    sessions,
    standalone,
    summary: {
      projects: projectRows.length,
      projectSessions: sessions.filter(
        (session) => session.classification === "project",
      ).length,
      standaloneSessions: standalone.length,
      sessions: sessions.length,
      incompleteSessions: sessions.filter((session) => !session.complete)
        .length,
    },
  };
}

function selectItems(spec, items, type) {
  if (spec === "all") return [...items];
  if (spec === "none") return [];
  const tokens = spec.split(",").map((item) => item.trim()).filter(Boolean);
  const selected = [];
  for (const token of tokens) {
    const matches = items.filter((item) =>
      type === "project"
        ? item.id === token || item.name === token
        : item.sourceSessionId === token || item.title === token,
    );
    if (matches.length === 0) throw new Error(`Unknown ${type}: ${token}`);
    if (matches.length > 1) throw new Error(`Ambiguous ${type}: ${token}`);
    selected.push(matches[0]);
  }
  return [
    ...new Map(
      selected.map((item) => [
        type === "project" ? item.id : item.sourceSessionId,
        item,
      ]),
    ).values(),
  ];
}

async function copyManifestFile(source, destination, packageRoot) {
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
  const info = await stat(destination);
  return {
    relativePath: relativePosix(packageRoot, destination),
    bytes: info.size,
    sha256: await sha256File(destination),
  };
}

async function exportSession(session, packageRoot) {
  const bundleRoot = join(packageRoot, "sessions", session.sourceSessionId);
  const transcriptEntries = [];
  for (let index = 0; index < session.transcripts.length; index += 1) {
    const transcript = session.transcripts[index];
    const destination = join(
      bundleRoot,
      "transcripts",
      index === 0 ? "primary.jsonl" : `auxiliary-${index}.jsonl`,
    );
    transcriptEntries.push({
      ...(await copyManifestFile(
        transcript.absolutePath,
        destination,
        bundleRoot,
      )),
      primary: index === 0,
      sourceRelativePath: transcript.relativePath.split("\\").join("/"),
    });
  }
  const assets = [];
  for (const kind of ["outputs", "uploads"]) {
    const sourceRoot = join(session.sessionRoot, kind);
    for (const item of await walkFiles(sourceRoot)) {
      if (item.symbolicLink) continue;
      if (TRANSIENT_FILE_PATTERNS.some((pattern) => pattern.test(basename(item.relativePath)))) {
        continue;
      }
      const destination = join(bundleRoot, "assets", kind, item.relativePath);
      assets.push({
        kind,
        sourceRelativePath: item.relativePath.split("\\").join("/"),
        ...(await copyManifestFile(item.absolutePath, destination, bundleRoot)),
      });
    }
  }
  const normalized = {
    schemaVersion: 1,
    sourceSessionId: session.sourceSessionId,
    sourceCliSessionId: session.sourceCliSessionId,
    sourceSpaceId: session.spaceId,
    sourceSessionRoot: session.sessionRoot,
    sourceCwd: session.metadata.cwd ?? join(session.sessionRoot, "outputs"),
    sourceProjectFolders: session.metadata.userSelectedFolders ?? [],
    metadata: sanitizeMetadata(session.metadata),
    transcripts: transcriptEntries,
    assets,
    complete: transcriptEntries.length > 0,
  };
  await writeJsonAtomic(join(bundleRoot, "session.json"), normalized);
  return {
    sourceSessionId: session.sourceSessionId,
    title: session.title,
    bundlePath: relativePosix(packageRoot, bundleRoot),
    sourceSpaceId: session.spaceId,
    complete: normalized.complete,
    transcriptCount: transcriptEntries.length,
    assetCount: assets.length,
  };
}

function shouldSkipProjectPath(relativePath, info, mode) {
  const parts = relativePath.split(/[\\/]/);
  const name = parts.at(-1);
  if (mode === "safe") {
    if (parts.some((part) => SAFE_PROJECT_EXCLUDED_DIRECTORIES.has(part))) {
      return "excluded-directory";
    }
    if (SAFE_PROJECT_EXCLUDED_FILE_PATTERNS.some((pattern) => pattern.test(name))) {
      return "sensitive-name";
    }
    if (info.size > 50 * 1024 * 1024) return "over-50-MiB";
  }
  return null;
}

async function exportProjectFolders(project, packageRoot, mode) {
  const snapshots = [];
  if (mode === "none") return snapshots;
  for (let index = 0; index < project.folders.length; index += 1) {
    const sourcePath = project.folders[index]?.path;
    const snapshot = {
      sourcePath,
      bundlePath: `project-files/${project.id}/${index}`,
      files: [],
      skipped: [],
      exists: Boolean(sourcePath && (await pathExists(sourcePath))),
    };
    if (!snapshot.exists) {
      snapshot.skipped.push({ relativePath: "", reason: "missing-folder" });
      snapshots.push(snapshot);
      continue;
    }
    for (const item of await walkFiles(sourcePath)) {
      if (item.symbolicLink) {
        snapshot.skipped.push({
          relativePath: item.relativePath.split("\\").join("/"),
          reason: "symbolic-link",
        });
        continue;
      }
      const info = await lstat(item.absolutePath);
      const reason = shouldSkipProjectPath(item.relativePath, info, mode);
      if (reason) {
        snapshot.skipped.push({
          relativePath: item.relativePath.split("\\").join("/"),
          reason,
        });
        continue;
      }
      const destination = join(
        packageRoot,
        snapshot.bundlePath,
        item.relativePath,
      );
      snapshot.files.push({
        sourceRelativePath: item.relativePath.split("\\").join("/"),
        ...(await copyManifestFile(item.absolutePath, destination, packageRoot)),
      });
    }
    snapshots.push(snapshot);
  }
  return snapshots;
}

async function exportProjectInternalState(project, packageRoot, coworkRoot) {
  const sourceRoot = join(coworkRoot, "spaces", project.id);
  const state = {
    sourceRelativeRoot: `spaces/${project.id}`,
    exists: await pathExists(sourceRoot),
    files: [],
    skipped: [],
  };
  if (!state.exists) return state;
  for (const item of await walkFiles(sourceRoot)) {
    const relativePath = item.relativePath.split("\\").join("/");
    if (item.symbolicLink) {
      state.skipped.push({ relativePath, reason: "symbolic-link" });
      continue;
    }
    if (TRANSIENT_FILE_PATTERNS.some((pattern) => pattern.test(item.relativePath))) {
      state.skipped.push({ relativePath, reason: "transient" });
      continue;
    }
    const destination = join(
      packageRoot,
      "project-state",
      project.id,
      item.relativePath,
    );
    state.files.push({
      sourceRelativePath: relativePath,
      ...(await copyManifestFile(item.absolutePath, destination, packageRoot)),
    });
  }
  return state;
}

async function prepareBundleDestination(options) {
  if (await pathExists(options.bundleDir)) {
    const entries = await readdir(options.bundleDir);
    if (entries.length > 0 && !options.force) {
      throw new Error(
        `Bundle directory is not empty: ${options.bundleDir}. Use --force.`,
      );
    }
    if (options.force) {
      await rm(options.bundleDir, { recursive: true, force: true });
    }
  }
  await mkdir(options.bundleDir, { recursive: true });
}

async function exportCowork(options) {
  await prepareBundleDestination(options);
  const inventory = await inventoryCowork(options);
  const selectedProjects = selectItems(
    options.projects,
    inventory.projects,
    "project",
  );
  const selectedStandalone = selectItems(
    options.conversations,
    inventory.standalone,
    "conversation",
  );
  const selectedProjectIds = new Set(
    selectedProjects.map((project) => project.id),
  );
  const selectedSessions = inventory.sessions.filter(
    (session) =>
      (session.spaceId && selectedProjectIds.has(session.spaceId)) ||
      selectedStandalone.some(
        (standalone) =>
          standalone.sourceSessionId === session.sourceSessionId,
      ),
  );
  const sessionEntries = [];
  for (const session of selectedSessions) {
    sessionEntries.push(await exportSession(session, options.bundleDir));
  }
  const projectEntries = [];
  for (const project of selectedProjects) {
    const folderSnapshots = await exportProjectFolders(
      project,
      options.bundleDir,
      options.projectFiles,
    );
    const internalState = await exportProjectInternalState(
      project,
      options.bundleDir,
      options.coworkRoot,
    );
    projectEntries.push({
      sourceSpaceId: project.id,
      name: project.name,
      spaceMetadata: project.space,
      createdAt: project.space.createdAt ?? null,
      updatedAt: project.space.updatedAt ?? null,
      folders: project.folders,
      sessionIds: sessionEntries
        .filter((session) => session.sourceSpaceId === project.id)
        .map((session) => session.sourceSessionId),
      folderSnapshots,
      internalState,
    });
  }
  const standaloneEntries = sessionEntries.filter(
    (session) => !session.sourceSpaceId,
  );
  const manifest = {
    schemaVersion: 1,
    bundleType: "claude-cowork-portable",
    packageId: randomUUID(),
    exportedAt: new Date().toISOString(),
    source: {
      application: "Claude Desktop Cowork",
      mode: "Gateway-compatible local state",
    },
    capabilities: {
      offlineImport: true,
      dataOnlyPackage: true,
      runtimeIncluded: false,
    },
    selection: {
      projects: options.projects,
      conversations: options.conversations,
      projectFiles: options.projectFiles,
    },
    projects: projectEntries,
    standalone: standaloneEntries,
    sessions: sessionEntries,
    complete: sessionEntries.every((session) => session.complete),
    statistics: {
      projects: projectEntries.length,
      projectSessions: projectEntries.reduce(
        (total, project) => total + project.sessionIds.length,
        0,
      ),
      standaloneSessions: standaloneEntries.length,
      sessions: sessionEntries.length,
      transcripts: sessionEntries.reduce(
        (total, session) => total + session.transcriptCount,
        0,
      ),
      sessionAssets: sessionEntries.reduce(
        (total, session) => total + session.assetCount,
        0,
      ),
      projectFiles: projectEntries.reduce(
        (total, project) =>
          total +
          project.folderSnapshots.reduce(
            (folderTotal, snapshot) =>
              folderTotal + snapshot.files.length,
            0,
          ),
        0,
      ),
      projectStateFiles: projectEntries.reduce(
        (total, project) => total + (project.internalState?.files.length ?? 0),
        0,
      ),
      skippedProjectFiles: projectEntries.reduce(
        (total, project) =>
          total +
          project.folderSnapshots.reduce(
            (folderTotal, snapshot) =>
              folderTotal + snapshot.skipped.length,
            0,
          ),
        0,
      ),
    },
  };
  await writeJsonAtomic(join(options.bundleDir, "manifest.json"), manifest);
  await writeJsonAtomic(join(options.bundleDir, "reports", "inventory.json"), {
    exportedAt: manifest.exportedAt,
    summary: inventory.summary,
    selectedSessionIds: sessionEntries.map(
      (session) => session.sourceSessionId,
    ),
    incompleteSessions: inventory.sessions
      .filter((session) => !session.complete)
      .map((session) => ({
        sourceSessionId: session.sourceSessionId,
        title: session.title,
        errors: session.errors,
      })),
  });
  await writeTextAtomic(
    join(options.bundleDir, "IMPORT.md"),
    `# Claude Cowork portable package\n\n` +
      `Projects: ${manifest.statistics.projects}\n\n` +
      `Project sessions: ${manifest.statistics.projectSessions}\n\n` +
      `Standalone sessions: ${manifest.statistics.standaloneSessions}\n\n` +
      `## Validate\n\n\`\`\`bash\nclaude-recoverer cowork validate --package /path/to/package-or.zip\n\`\`\`\n\n` +
      `## Import all\n\n\`\`\`bash\nclaude-recoverer cowork import --package /path/to/package-or.zip --projects all --conversations all\n\`\`\`\n`,
  );
  let packResult = null;
  if (options.zipOut) {
    packResult = await packCowork(options);
  }
  return {
    ok: true,
    phase: "export",
    bundleDir: options.bundleDir,
    zip: packResult?.zip ?? null,
    sha256: packResult?.sha256 ?? null,
    complete: manifest.complete,
    statistics: manifest.statistics,
  };
}

async function findPortableManifest(root, depth = 0) {
  const candidate = join(root, "manifest.json");
  if (await pathExists(candidate)) {
    try {
      const manifest = JSON.parse(await readFile(candidate, "utf8"));
      if (manifest.bundleType === "claude-cowork-portable") {
        return { root, manifest };
      }
    } catch {
      // Search child directories.
    }
  }
  if (depth >= 2) return null;
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await findPortableManifest(join(root, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

async function openPackage(packagePath) {
  const packageInfo = await stat(packagePath);
  if (packageInfo.isDirectory()) {
    const found = await findPortableManifest(packagePath);
    if (!found) throw new Error("Cowork portable manifest not found");
    return { ...found, cleanup: async () => {} };
  }
  if (extname(packagePath).toLowerCase() !== ".zip") {
    throw new Error("--package must be a directory or ZIP");
  }
  const extractionRoot = await mkdtemp(
    join(tmpdir(), "cowork-portable-import-"),
  );
  try {
    await extractZip(packagePath, extractionRoot);
  } catch (error) {
    await rm(extractionRoot, { recursive: true, force: true });
    throw error;
  }
  const found = await findPortableManifest(extractionRoot);
  if (!found) {
    await rm(extractionRoot, { recursive: true, force: true });
    throw new Error("Cowork portable manifest not found inside ZIP");
  }
  return {
    ...found,
    cleanup: () => rm(extractionRoot, { recursive: true, force: true }),
  };
}

async function validateFileEntry(root, entry, errors) {
  const path = join(root, entry.relativePath);
  if (!(await pathExists(path))) {
    errors.push(`Missing file: ${entry.relativePath}`);
    return;
  }
  const actualHash = await sha256File(path);
  if (actualHash !== entry.sha256) {
    errors.push(`Hash mismatch: ${entry.relativePath}`);
  }
}

async function validateRoot(root, manifest) {
  const errors = [];
  for (const sessionEntry of manifest.sessions) {
    const sessionRoot = join(root, sessionEntry.bundlePath);
    let session;
    try {
      session = JSON.parse(
        await readFile(join(sessionRoot, "session.json"), "utf8"),
      );
    } catch (error) {
      errors.push(`${sessionEntry.sourceSessionId}: ${error.message}`);
      continue;
    }
    for (const transcript of session.transcripts) {
      await validateFileEntry(sessionRoot, transcript, errors);
      const transcriptPath = join(sessionRoot, transcript.relativePath);
      if (await pathExists(transcriptPath)) {
        const lines = (await readFile(transcriptPath, "utf8"))
          .split("\n")
          .filter(Boolean);
        for (let index = 0; index < lines.length; index += 1) {
          try {
            JSON.parse(lines[index]);
          } catch {
            errors.push(
              `Invalid transcript JSON: ${sessionEntry.sourceSessionId}:${index + 1}`,
            );
            break;
          }
        }
      }
    }
    for (const asset of session.assets) {
      await validateFileEntry(sessionRoot, asset, errors);
    }
  }
  for (const project of manifest.projects) {
    for (const snapshot of project.folderSnapshots ?? []) {
      for (const file of snapshot.files) {
        await validateFileEntry(root, file, errors);
      }
    }
    for (const file of project.internalState?.files ?? []) {
      await validateFileEntry(root, file, errors);
    }
  }
  return {
    ok: errors.length === 0,
    complete: Boolean(manifest.complete),
    phase: "validate",
    root,
    packageId: manifest.packageId,
    statistics: manifest.statistics,
    errors,
  };
}

async function validateCowork(options) {
  const opened = await openPackage(options.packagePath);
  try {
    return await validateRoot(opened.root, opened.manifest);
  } finally {
    await opened.cleanup();
  }
}

async function listCowork(options) {
  const opened = await openPackage(options.packagePath);
  try {
    return {
      ok: true,
      phase: "list",
      packageId: opened.manifest.packageId,
      exportedAt: opened.manifest.exportedAt,
      complete: opened.manifest.complete,
      statistics: opened.manifest.statistics,
      projects: opened.manifest.projects.map((project) => ({
        id: project.sourceSpaceId,
        name: project.name,
        sessions: project.sessionIds.length,
        projectFiles: project.folderSnapshots.reduce(
          (total, snapshot) => total + snapshot.files.length,
          0,
        ),
        skippedProjectFiles: project.folderSnapshots.reduce(
          (total, snapshot) => total + snapshot.skipped.length,
          0,
        ),
        projectStateFiles: project.internalState?.files.length ?? 0,
      })),
      standalone: opened.manifest.standalone.map((session) => ({
        id: session.sourceSessionId,
        title: session.title,
        complete: session.complete,
      })),
    };
  } finally {
    await opened.cleanup();
  }
}

async function packCowork(options) {
  if (await pathExists(join(options.bundleDir, "tools"))) {
    throw new Error(
      "Refusing to pack a legacy tools directory; rebuild the data-only package",
    );
  }
  const manifest = JSON.parse(
    await readFile(join(options.bundleDir, "manifest.json"), "utf8"),
  );
  const validation = await validateRoot(options.bundleDir, manifest);
  if (!validation.ok) {
    throw new Error(`Package validation failed: ${validation.errors.join("; ")}`);
  }
  if (await pathExists(options.zipOut)) {
    if (!options.force) throw new Error(`ZIP already exists: ${options.zipOut}`);
    await unlink(options.zipOut);
  }
  const archive = await packDirectory(options.bundleDir, options.zipOut);
  const zipHash = archive.sha256;
  await writeTextAtomic(
    `${options.zipOut}.sha256`,
    `${zipHash}  ${basename(options.zipOut)}\n`,
  );
  return {
    ok: true,
    phase: "pack",
    zip: options.zipOut,
    bytes: archive.bytes,
    sha256: zipHash,
    complete: validation.complete,
  };
}

function replaceString(value, replacements) {
  let result = value;
  for (const [source, target] of replacements) {
    if (source) result = result.split(source).join(target);
  }
  return result;
}

function rewriteValue(value, replacements) {
  if (typeof value === "string") return replaceString(value, replacements);
  if (Array.isArray(value)) {
    return value.map((item) => rewriteValue(item, replacements));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        rewriteValue(item, replacements),
      ]),
    );
  }
  return value;
}

function escapeCwd(path) {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}

async function copyProjectFiles(
  packageRoot,
  project,
  targetFolders,
  sameDevice,
) {
  if (sameDevice) {
    return {
      copied: 0,
      existing: 0,
      createdPaths: [],
      createdRoots: [],
    };
  }
  let copied = 0;
  let existing = 0;
  const createdPaths = [];
  const createdRoots = [];
  for (const targetFolder of targetFolders) {
    if (!(await pathExists(targetFolder))) {
      await mkdir(targetFolder, { recursive: true });
      createdRoots.push(targetFolder);
    }
  }
  for (let index = 0; index < project.folderSnapshots.length; index += 1) {
    const snapshot = project.folderSnapshots[index];
    const targetFolder = targetFolders[index];
    for (const file of snapshot.files) {
      const destination = join(targetFolder, file.sourceRelativePath);
      if (await pathExists(destination)) {
        if ((await sha256File(destination)) !== file.sha256) {
          throw new Error(`Project file conflict: ${destination}`);
        }
        existing += 1;
        continue;
      }
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(packageRoot, file.relativePath), destination);
      createdPaths.push(destination);
      copied += 1;
    }
  }
  return { copied, existing, createdPaths, createdRoots };
}

async function copyProjectInternalState(
  packageRoot,
  project,
  coworkRoot,
  targetSpaceId,
  sameDevice,
) {
  if (sameDevice || !project.internalState) {
    return { copied: 0, existing: 0, createdRoot: null, createdPaths: [] };
  }
  const targetRoot = join(coworkRoot, "spaces", targetSpaceId);
  const rootExisted = await pathExists(targetRoot);
  let copied = 0;
  let existing = 0;
  const createdPaths = [];
  for (const file of project.internalState.files ?? []) {
    const destination = join(targetRoot, file.sourceRelativePath);
    if (await pathExists(destination)) {
      if ((await sha256File(destination)) !== file.sha256) {
        throw new Error(`Project internal-state conflict: ${destination}`);
      }
      existing += 1;
      continue;
    }
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(packageRoot, file.relativePath), destination);
    createdPaths.push(destination);
    copied += 1;
  }
  return {
    copied,
    existing,
    createdRoot: !rootExisted && copied > 0 ? targetRoot : null,
    createdPaths,
  };
}

async function resolveProjectTargets(options, manifest, selectedProjects, spaces) {
  const targets = new Map();
  for (const project of selectedProjects) {
    const sourceSpace = spaces.spaces.find(
      (space) => space.id === project.sourceSpaceId,
    );
    if (sourceSpace) {
      if (sourceSpace.name !== project.name) {
        throw new Error(`Source space ID conflict: ${project.sourceSpaceId}`);
      }
      targets.set(project.sourceSpaceId, {
        localSpaceId: sourceSpace.id,
        targetFolders: (sourceSpace.folders ?? []).map((folder) => folder.path),
        sameDevice: true,
        existing: true,
      });
      continue;
    }
    const localSpaceId = uuidFromSeed(
      `cowork-portable:${manifest.packageId}:space:${project.sourceSpaceId}`,
    );
    const deterministic = spaces.spaces.find(
      (space) => space.id === localSpaceId,
    );
    if (deterministic) {
      if (
        deterministic.sourcePortablePackageId !== manifest.packageId ||
        deterministic.sourceCoworkSpaceId !== project.sourceSpaceId
      ) {
        throw new Error(`Portable space ID conflict: ${localSpaceId}`);
      }
      targets.set(project.sourceSpaceId, {
        localSpaceId,
        targetFolders: (deterministic.folders ?? []).map(
          (folder) => folder.path,
        ),
        sameDevice: false,
        existing: true,
      });
      continue;
    }
    const nameConflict = spaces.spaces.find(
      (space) => space.name === project.name,
    );
    if (nameConflict) {
      throw new Error(`Cowork Project name conflict: ${project.name}`);
    }
    const baseFolder = join(options.projectRoot, safeFolderName(project.name));
    const targetFolderCount = Math.max(
      project.folderSnapshots?.length ?? 0,
      project.folders?.length ?? 0,
    );
    const targetFolders = Array.from({ length: targetFolderCount }, (_, index) => {
      const sourcePath =
        project.folderSnapshots?.[index]?.sourcePath ??
        project.folders?.[index]?.path ??
        `folder-${index + 1}`;
      return targetFolderCount <= 1
        ? baseFolder
        : join(
            baseFolder,
            safeFolderName(basename(sourcePath)),
          );
    });
    targets.set(project.sourceSpaceId, {
      localSpaceId,
      targetFolders,
      sameDevice: false,
      existing: false,
    });
  }
  return targets;
}

async function findExistingPortableSession(
  coworkRoot,
  manifest,
  session,
  deterministicSessionId,
) {
  const sourceMetadataPath = join(
    coworkRoot,
    `${session.sourceSessionId}.json`,
  );
  if (
    (await pathExists(sourceMetadataPath)) &&
    (await pathExists(join(coworkRoot, session.sourceSessionId)))
  ) {
    const metadata = JSON.parse(await readFile(sourceMetadataPath, "utf8"));
    if (
      metadata.sessionId === session.sourceSessionId &&
      metadata.title === session.metadata.title
    ) {
      return { localSessionId: session.sourceSessionId, sameDevice: true };
    }
  }
  const deterministicMetadataPath = join(
    coworkRoot,
    `${deterministicSessionId}.json`,
  );
  if (await pathExists(deterministicMetadataPath)) {
    const metadata = JSON.parse(
      await readFile(deterministicMetadataPath, "utf8"),
    );
    if (
      metadata.sourcePortablePackageId === manifest.packageId &&
      metadata.sourceCoworkSessionId === session.sourceSessionId &&
      (await pathExists(join(coworkRoot, deterministicSessionId)))
    ) {
      return { localSessionId: deterministicSessionId, sameDevice: false };
    }
    throw new Error(`Portable session ID conflict: ${deterministicSessionId}`);
  }
  if (await pathExists(join(coworkRoot, deterministicSessionId))) {
    throw new Error(`Portable session directory conflict: ${deterministicSessionId}`);
  }
  return null;
}

async function importSession({
  options,
  packageRoot,
  manifest,
  sessionEntry,
  projectTarget,
  templateMetadata,
  templateClaudeJson,
}) {
  const bundleRoot = join(packageRoot, sessionEntry.bundlePath);
  const session = JSON.parse(
    await readFile(join(bundleRoot, "session.json"), "utf8"),
  );
  const localSessionId = `local_${uuidFromSeed(
    `cowork-portable:${manifest.packageId}:session:${session.sourceSessionId}`,
  )}`;
  const existing = await findExistingPortableSession(
    options.coworkRoot,
    manifest,
    session,
    localSessionId,
  );
  if (existing) {
    return {
      ok: true,
      idempotent: true,
      title: session.metadata.title,
      localSessionId: existing.localSessionId,
      sameDevice: existing.sameDevice,
    };
  }
  const cliSessionId = uuidFromSeed(
    `cowork-portable:${manifest.packageId}:cli:${session.sourceSessionId}`,
  );
  const targetSessionRoot = join(options.coworkRoot, localSessionId);
  const finalOutputs = join(targetSessionRoot, "outputs");
  const finalUploads = join(targetSessionRoot, "uploads");
  const targetProjectFolders = projectTarget?.targetFolders ?? [];
  const replacements = [
    [session.sourceSessionRoot, targetSessionRoot],
    [session.sourceCwd, finalOutputs],
    ...session.sourceProjectFolders.map((source, index) => [
      source,
      targetProjectFolders[index] ?? targetProjectFolders[0] ?? source,
    ]),
  ].sort((left, right) => right[0].length - left[0].length);
  const stageRoot = await mkdtemp(
    join(options.coworkRoot, ".portable-session-stage-"),
  );
  const stageSessionRoot = join(stageRoot, localSessionId);
  try {
    await Promise.all([
      mkdir(join(stageSessionRoot, "outputs"), { recursive: true }),
      mkdir(join(stageSessionRoot, "uploads"), { recursive: true }),
      mkdir(join(stageSessionRoot, ".claude"), { recursive: true }),
    ]);
    await copyFile(
      templateClaudeJson,
      join(stageSessionRoot, ".claude", ".claude.json"),
    );
    await writeTextAtomic(join(stageSessionRoot, "audit.jsonl"), "");
    for (const asset of session.assets) {
      const categoryRoot =
        asset.kind === "uploads"
          ? join(stageSessionRoot, "uploads")
          : join(stageSessionRoot, "outputs");
      const destination = join(categoryRoot, asset.sourceRelativePath);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(bundleRoot, asset.relativePath), destination);
    }
    const primary =
      session.transcripts.find((transcript) => transcript.primary) ??
      session.transcripts[0];
    if (!primary) throw new Error("Session has no primary transcript");
    const lines = (await readFile(join(bundleRoot, primary.relativePath), "utf8"))
      .split("\n")
      .filter(Boolean);
    const rewritten = lines.map((line, index) => {
      const record = rewriteValue(JSON.parse(line), replacements);
      if (record.sessionId !== undefined) record.sessionId = cliSessionId;
      if (record.cwd !== undefined) record.cwd = finalOutputs;
      if (index === 0 && record.type === "summary") {
        record.sessionId = cliSessionId;
      }
      return JSON.stringify(record);
    });
    const transcriptDir = join(
      stageSessionRoot,
      ".claude",
      "projects",
      escapeCwd(finalOutputs),
    );
    await mkdir(transcriptDir, { recursive: true });
    await writeTextAtomic(
      join(transcriptDir, `${cliSessionId}.jsonl`),
      `${rewritten.join("\n")}\n`,
    );
    const metadata = {
      ...templateMetadata,
      ...session.metadata,
      sessionId: localSessionId,
      cliSessionId,
      cwd: finalOutputs,
      processName: `portable-${session.sourceSessionId.slice(-8)}`,
      vmProcessName: `portable-${session.sourceSessionId.slice(-8)}`,
      userSelectedFolders: targetProjectFolders,
      resolvedFolderKinds: targetProjectFolders.map((path) => ({
        display: path,
        kind: "local",
      })),
      sourcePortablePackageId: manifest.packageId,
      sourceCoworkSessionId: session.sourceSessionId,
      sourceCoworkSpaceId: session.sourceSpaceId,
    };
    if (projectTarget) metadata.spaceId = projectTarget.localSpaceId;
    else delete metadata.spaceId;
    await rename(stageSessionRoot, targetSessionRoot);
    try {
      await writeJsonAtomic(
        join(options.coworkRoot, `${localSessionId}.json`),
        metadata,
      );
    } catch (error) {
      await rm(targetSessionRoot, { recursive: true, force: true });
      throw error;
    }
    return {
      ok: true,
      idempotent: false,
      title: session.metadata.title,
      localSessionId,
      cliSessionId,
      transcriptRecords: rewritten.length,
      assets: session.assets.length,
    };
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
  }
}

async function importCowork(options) {
  const opened = await openPackage(options.packagePath);
  const createdSessions = [];
  const createdProjectWorkingRoots = [];
  const createdProjectWorkingFiles = [];
  const createdProjectStateRoots = [];
  const createdProjectStateFiles = [];
  const originalSpacesText = await readFile(
    join(options.coworkRoot, "spaces.json"),
    "utf8",
  );
  try {
    const validation = await validateRoot(opened.root, opened.manifest);
    if (!validation.ok) {
      throw new Error(`Package validation failed: ${validation.errors.join("; ")}`);
    }
    const selectedProjects = selectItems(
      options.projects,
      opened.manifest.projects.map((project) => ({
        ...project,
        id: project.sourceSpaceId,
      })),
      "project",
    );
    const selectedStandalone = selectItems(
      options.conversations,
      opened.manifest.standalone.map((session) => ({
        ...session,
        sourceSessionId: session.sourceSessionId,
      })),
      "conversation",
    );
    const spaces = JSON.parse(originalSpacesText);
    const projectTargets = await resolveProjectTargets(
      options,
      opened.manifest,
      selectedProjects,
      spaces,
    );
    const templateMetadata = JSON.parse(
      await readFile(
        join(options.coworkRoot, `${options.templateSessionId}.json`),
        "utf8",
      ),
    );
    const templateClaudeJson = join(
      options.coworkRoot,
      options.templateSessionId,
      ".claude",
      ".claude.json",
    );
    await access(templateClaudeJson, fsConstants.R_OK);
    const projectResults = [];
    const sessionResults = [];
    for (const project of selectedProjects) {
      const target = projectTargets.get(project.sourceSpaceId);
      const fileResult = await copyProjectFiles(
        opened.root,
        project,
        target.targetFolders,
        target.sameDevice,
      );
      const stateResult = await copyProjectInternalState(
        opened.root,
        project,
        options.coworkRoot,
        target.localSpaceId,
        target.sameDevice,
      );
      createdProjectWorkingRoots.push(...fileResult.createdRoots);
      const workingRootSet = new Set(fileResult.createdRoots);
      createdProjectWorkingFiles.push(
        ...fileResult.createdPaths.filter(
          (path) =>
            ![...workingRootSet].some(
              (root) => path === root || path.startsWith(`${root}${sep}`),
            ),
        ),
      );
      if (stateResult.createdRoot) {
        createdProjectStateRoots.push(stateResult.createdRoot);
      } else {
        createdProjectStateFiles.push(...stateResult.createdPaths);
      }
      projectResults.push({
        id: project.sourceSpaceId,
        name: project.name,
        localSpaceId: target.localSpaceId,
        idempotent: target.existing,
        projectFiles: fileResult,
        projectState: {
          copied: stateResult.copied,
          existing: stateResult.existing,
        },
      });
      for (const sourceSessionId of project.sessionIds) {
        const sessionEntry = opened.manifest.sessions.find(
          (session) => session.sourceSessionId === sourceSessionId,
        );
        const result = await importSession({
          options,
          packageRoot: opened.root,
          manifest: opened.manifest,
          sessionEntry,
          projectTarget: target,
          templateMetadata,
          templateClaudeJson,
        });
        sessionResults.push({ sourceSessionId, ...result });
        if (!result.idempotent) createdSessions.push(result.localSessionId);
      }
    }
    for (const sessionEntry of selectedStandalone) {
      const result = await importSession({
        options,
        packageRoot: opened.root,
        manifest: opened.manifest,
        sessionEntry,
        projectTarget: null,
        templateMetadata,
        templateClaudeJson,
      });
      sessionResults.push({
        sourceSessionId: sessionEntry.sourceSessionId,
        ...result,
      });
      if (!result.idempotent) createdSessions.push(result.localSessionId);
    }
    const additions = [];
    for (const project of selectedProjects) {
      const target = projectTargets.get(project.sourceSpaceId);
      if (target.existing) continue;
      additions.push({
        ...(project.spaceMetadata ?? {}),
        id: target.localSpaceId,
        name: project.name,
        folders: target.targetFolders.map((path) => ({ path })),
        projects: [],
        links: [],
        origin: "user",
        createdAt: project.createdAt ?? Date.now(),
        updatedAt: project.updatedAt ?? Date.now(),
        sourcePortablePackageId: opened.manifest.packageId,
        sourceCoworkSpaceId: project.sourceSpaceId,
      });
    }
    if (additions.length > 0) {
      await writeJsonAtomic(join(options.coworkRoot, "spaces.json"), {
        ...spaces,
        spaces: [...spaces.spaces, ...additions],
      });
    }
    return {
      ok: true,
      phase: "import",
      packageId: opened.manifest.packageId,
      selectedProjects: selectedProjects.length,
      selectedStandaloneSessions: selectedStandalone.length,
      importedSessions: sessionResults.filter((session) => !session.idempotent)
        .length,
      existingSessions: sessionResults.filter((session) => session.idempotent)
        .length,
      projectResults,
      sessionResults,
    };
  } catch (error) {
    await writeTextAtomic(
      join(options.coworkRoot, "spaces.json"),
      originalSpacesText,
    ).catch(() => {});
    for (const localSessionId of createdSessions.reverse()) {
      await rm(join(options.coworkRoot, localSessionId), {
        recursive: true,
        force: true,
      }).catch(() => {});
      await rm(join(options.coworkRoot, `${localSessionId}.json`), {
        force: true,
      }).catch(() => {});
    }
    for (const path of createdProjectStateFiles.reverse()) {
      await rm(path, { force: true }).catch(() => {});
    }
    for (const path of createdProjectStateRoots.reverse()) {
      await rm(path, { recursive: true, force: true }).catch(() => {});
    }
    for (const path of createdProjectWorkingFiles.reverse()) {
      await rm(path, { force: true }).catch(() => {});
    }
    for (const path of createdProjectWorkingRoots.reverse()) {
      await rm(path, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  } finally {
    await opened.cleanup();
  }
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      return;
    }
    const result =
      options.command === "inventory"
        ? await inventoryCowork(options)
        : options.command === "export"
          ? await exportCowork(options)
          : options.command === "validate"
            ? await validateCowork(options)
            : options.command === "list"
              ? await listCowork(options)
              : options.command === "pack"
                ? await packCowork(options)
                : await importCowork(options);
    const output =
      options.command === "inventory"
        ? {
            ok: result.ok,
            phase: result.phase,
            coworkRoot: result.coworkRoot,
            summary: result.summary,
            projects: result.projects.map((project) => ({
              id: project.id,
              name: project.name,
              sessions: project.sessionCount,
              folders: project.folders,
            })),
            standalone: result.standalone.map((session) => ({
              id: session.sourceSessionId,
              title: session.title,
              complete: session.complete,
              orphanedSpaceId: session.orphanedSpaceId,
            })),
          }
        : result;
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    if (result.ok === false) process.exitCode = 2;
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({ ok: false, error: error.message }, null, 2)}\n`,
    );
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}

export {
  exportCowork,
  importCowork,
  inventoryCowork,
  listCowork,
  packCowork,
  validateCowork,
};
