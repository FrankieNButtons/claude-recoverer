#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  access,
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function usage() {
  return `Inject Claude Project context packages into local Cowork Spaces.

Plan one Project without changing Cowork:
  node project-context-inject.mjs \\
    --package /path/to/project-context \\
    --spaces-json /path/to/spaces.json

Apply multiple Project contexts:
  node project-context-inject.mjs \\
    --packages-dir /path/to/all-project-packages \\
    --spaces-json /path/to/spaces.json \\
    --backup-dir /path/to/backup \\
    --apply

Options:
  --package PATH       One Project context package
  --packages-dir PATH  Directory containing Project context packages
  --report-out PATH    Optional plan report; apply reports go in backup-dir
  --apply              Mutate Cowork after package validation and backup

Without --apply, the command performs a read-only planning pass.`;
}

function parseArgs(argv) {
  const options = { apply: false };
  const valueFlags = new Map([
    ["--package", "packagePath"],
    ["--packages-dir", "packagesDir"],
    ["--spaces-json", "spacesJson"],
    ["--backup-dir", "backupDir"],
    ["--report-out", "reportOut"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (argument === "--apply") {
      options.apply = true;
      continue;
    }
    const property = valueFlags.get(argument);
    if (!property) throw new Error(`Unknown argument: ${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${argument}`);
    }
    options[property] = resolve(value);
    index += 1;
  }
  if (Boolean(options.packagePath) === Boolean(options.packagesDir)) {
    throw new Error("Provide exactly one of --package or --packages-dir");
  }
  if (!options.spacesJson) throw new Error("Missing --spaces-json");
  if (options.apply && !options.backupDir) {
    throw new Error("--backup-dir is required with --apply");
  }
  return options;
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function safeFileName(value) {
  const name = basename(String(value ?? "").trim());
  if (!name || name === "." || name === "..") {
    throw new Error(`Unsafe filename: ${value}`);
  }
  return name;
}

function yamlScalar(value) {
  return JSON.stringify(String(value));
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function loadPackage(root) {
  const manifestPath = join(root, "manifest.json");
  if (!(await exists(manifestPath))) return null;
  const manifest = await readJson(manifestPath);
  if (manifest.bundleType !== "claude-project-context") {
    return null;
  }
  return { root, manifest };
}

async function loadPackages(options) {
  if (Array.isArray(options.packagePaths)) {
    const packages = [];
    for (const packagePath of options.packagePaths) {
      const bundle = await loadPackage(resolve(packagePath));
      if (bundle) packages.push(bundle);
    }
    return packages;
  }
  if (options.packagePath) {
    const bundle = await loadPackage(options.packagePath);
    return bundle ? [bundle] : [];
  }
  const packages = [];
  for (const entry of await readdir(options.packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const bundle = await loadPackage(join(options.packagesDir, entry.name));
    if (bundle) packages.push(bundle);
  }
  packages.sort((left, right) =>
    left.manifest.projectName.localeCompare(right.manifest.projectName),
  );
  return packages;
}

function matchSpace(spaces, projectName) {
  const matches = spaces.filter((space) => space.name === projectName);
  if (matches.length !== 1) {
    throw new Error(
      `Expected one local Space named ${JSON.stringify(projectName)}; found ${matches.length}`,
    );
  }
  const space = matches[0];
  const projectFolder = space.folders?.[0]?.path;
  if (!projectFolder) {
    throw new Error(`Space ${projectName} has no local Project folder`);
  }
  return { space, projectFolder: resolve(projectFolder) };
}

function packageFiles(bundle) {
  const files = [];
  for (const doc of bundle.manifest.docs ?? []) {
    files.push({
      fileName: safeFileName(doc.fileName),
      relativePath: doc.relativePath,
      bytes: doc.bytes,
      sha256: doc.sha256,
      source: doc.source,
      fileUuid: doc.fileUuid,
    });
  }
  for (const file of bundle.manifest.online?.files ?? []) {
    files.push({
      fileName: safeFileName(file.fileName),
      relativePath: file.relativePath,
      bytes: file.bytes,
      sha256: file.sha256,
      source: file.source,
      fileUuid: file.uuid,
    });
  }
  const byName = new Map();
  for (const file of files) {
    const existing = byName.get(file.fileName);
    if (existing && existing.sha256 !== file.sha256) {
      throw new Error(`Conflicting package files named ${file.fileName}`);
    }
    byName.set(file.fileName, file);
  }
  return [...byName.values()];
}

async function validatePackage(bundle) {
  const assets = [];
  for (const record of [
    bundle.manifest.memory,
    bundle.manifest.instructions,
    ...packageFiles(bundle),
  ]) {
    if (!record?.relativePath) continue;
    const path = join(bundle.root, record.relativePath);
    const bytes = await readFile(path);
    const actual = { bytes: bytes.byteLength, sha256: sha256(bytes) };
    if (actual.bytes !== record.bytes || actual.sha256 !== record.sha256) {
      throw new Error(`Package asset failed validation: ${path}`);
    }
    assets.push({ relativePath: record.relativePath, ...actual });
  }
  return assets;
}

function memoryEntity(manifest, content) {
  const sourceHash = manifest.memory.sha256;
  const header = [
    "---",
    `name: ${yamlScalar(`${manifest.projectName} project memory`)}`,
    `description: ${yamlScalar("Restored from the official Claude account export")}`,
    "type: project",
    "metadata:",
    "  node_type: memory",
    "  type: project",
    `  sourceProjectId: ${yamlScalar(manifest.projectId)}`,
    `  sourceSha256: ${yamlScalar(sourceHash)}`,
    "---",
  ].join("\n");
  return `${header}\n\n${content}`;
}

function memoryIndex(manifest) {
  return (
    `- [${manifest.projectName} Project Memory](project_memory.md) — ` +
    `restored from Claude Project ${manifest.projectId}\n`
  );
}

async function backupPath(source, destination) {
  if (!(await exists(source))) return false;
  await mkdir(dirname(destination), { recursive: true });
  const sourceStat = await stat(source);
  if (sourceStat.isDirectory()) {
    await cp(source, destination, { recursive: true, force: false });
  } else {
    await copyFile(source, destination);
  }
  return true;
}

async function writeAtomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.recovery-${process.pid}-${Date.now()}`;
  await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
  await rename(temporary, path);
}

async function planProject(bundle, spaces, storageRoot) {
  const { manifest } = bundle;
  const { space, projectFolder } = matchSpace(spaces, manifest.projectName);
  const instructions = await readFile(
    join(bundle.root, manifest.instructions.relativePath),
    "utf8",
  );
  const memory = await readFile(
    join(bundle.root, manifest.memory.relativePath),
    "utf8",
  );
  const files = packageFiles(bundle);
  await validatePackage(bundle);
  return {
    bundle,
    space,
    projectFolder,
    memoryDir: join(storageRoot, "spaces", space.id, "memory"),
    description: manifest.description ?? "",
    instructions,
    memory,
    files,
  };
}

async function applyProject(plan, backupDir) {
  const projectBackup = join(
    backupDir,
    "projects",
    `${plan.space.id}__${safeFileName(plan.space.name)}`,
  );
  const memoryBackup = join(projectBackup, "native-memory-before");
  const memoryExisted = await backupPath(plan.memoryDir, memoryBackup);
  if (memoryExisted) {
    await rm(plan.memoryDir, { recursive: true, force: false });
  }
  await mkdir(plan.memoryDir, { recursive: true });
  await writeAtomic(
    join(plan.memoryDir, "project_memory.md"),
    memoryEntity(plan.bundle.manifest, plan.memory),
  );
  await writeAtomic(
    join(plan.memoryDir, "MEMORY.md"),
    memoryIndex(plan.bundle.manifest),
  );

  const fileResults = [];
  await mkdir(plan.projectFolder, { recursive: true });
  for (const file of plan.files) {
    const source = join(plan.bundle.root, file.relativePath);
    const destination = join(plan.projectFolder, file.fileName);
    let previousSha256 = null;
    let backedUp = false;
    if (await exists(destination)) {
      previousSha256 = sha256(await readFile(destination));
      if (previousSha256 !== file.sha256) {
        backedUp = await backupPath(
          destination,
          join(projectBackup, "project-files-before", file.fileName),
        );
      }
    }
    if (previousSha256 !== file.sha256) await copyFile(source, destination);
    fileResults.push({
      fileName: file.fileName,
      sourceSha256: file.sha256,
      previousSha256,
      backedUp,
      status: previousSha256 === file.sha256 ? "already-identical" : "restored",
    });
  }
  return { memoryExisted, fileResults };
}

export async function mutateProjectContexts(options) {
  const spacesDocument = await readJson(options.spacesJson);
  if (!Array.isArray(spacesDocument.spaces)) {
    throw new Error("spaces.json does not contain a spaces array");
  }
  const bundles = await loadPackages(options);
  if (bundles.length === 0) throw new Error("No Project packages found");
  const storageRoot = dirname(options.spacesJson);
  const plans = [];
  for (const bundle of bundles) {
    plans.push(await planProject(bundle, spacesDocument.spaces, storageRoot));
  }

  const report = {
    schemaVersion: 1,
    mode: options.apply ? "apply" : "plan",
    generatedAt: new Date().toISOString(),
    source: options.packagePath ?? options.packagesDir ?? options.packagePaths,
    spacesJson: options.spacesJson,
    backupDir: options.backupDir,
    projects: plans.map((plan) => ({
      projectId: plan.bundle.manifest.projectId,
      projectName: plan.bundle.manifest.projectName,
      spaceId: plan.space.id,
      projectFolder: plan.projectFolder,
      descriptionBytes: Buffer.byteLength(plan.description),
      instructionsBytes: Buffer.byteLength(plan.instructions),
      memoryBytes: Buffer.byteLength(plan.memory),
      files: plan.files.map((file) => ({
        fileName: file.fileName,
        sha256: file.sha256,
      })),
    })),
  };

  if (options.apply) {
    if (await exists(options.backupDir)) {
      throw new Error(`Backup destination already exists: ${options.backupDir}`);
    }
    await mkdir(options.backupDir, { recursive: true });
    await copyFile(options.spacesJson, join(options.backupDir, "spaces.json.before"));
    for (const plan of plans) {
      plan.space.description = plan.description;
      plan.space.instructions = plan.instructions;
      plan.space.updatedAt = Date.now();
      const applied = await applyProject(plan, options.backupDir);
      Object.assign(
        report.projects.find((item) => item.spaceId === plan.space.id),
        applied,
      );
    }
    await writeAtomic(
      options.spacesJson,
      `${JSON.stringify(spacesDocument, null, 2)}\n`,
    );
  }

  const reportPath = options.apply
    ? join(options.backupDir, "restore-report.json")
    : options.reportOut ?? null;
  if (reportPath) {
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  return {
    ok: true,
    mode: report.mode,
    projectCount: report.projects.length,
    fileCount: report.projects.reduce(
      (sum, project) => sum + project.files.length,
      0,
    ),
    reportPath,
    details: report.projects,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const result = await mutateProjectContexts(options);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    process.stderr.write(`${error.stack ?? error.message}\n`);
    process.exitCode = 1;
  });
}
