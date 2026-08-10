#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function parseArgs(argv) {
  const options = {};
  const flags = new Map([
    ["--package", "packagePath"],
    ["--packages-dir", "packagesDir"],
    ["--spaces-json", "spacesJson"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const property = flags.get(argv[index]);
    if (!property) throw new Error(`Unknown argument: ${argv[index]}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${argv[index]}`);
    }
    options[property] = resolve(value);
    index += 1;
  }
  if (Boolean(options.packagePath) === Boolean(options.packagesDir)) {
    throw new Error("Provide exactly one of --package or --packages-dir");
  }
  if (!options.spacesJson) throw new Error("Missing --spaces-json");
  return options;
}

async function packageRoots(options) {
  if (Array.isArray(options.packagePaths)) {
    return options.packagePaths.map((packagePath) => resolve(packagePath));
  }
  if (options.packagePath) return [options.packagePath];
  const roots = [];
  for (const entry of await readdir(options.packagesDir, { withFileTypes: true })) {
    if (entry.isDirectory()) roots.push(join(options.packagesDir, entry.name));
  }
  return roots;
}

export async function verifyProjectContextInjection(options) {
  const spacesDocument = JSON.parse(await readFile(options.spacesJson, "utf8"));
  const storageRoot = dirname(options.spacesJson);
  const results = [];
  for (const packageRoot of await packageRoots(options)) {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(join(packageRoot, "manifest.json"), "utf8"));
    } catch {
      continue;
    }
    if (manifest.bundleType !== "claude-project-context") {
      continue;
    }
    const matches = spacesDocument.spaces.filter(
      (space) => space.name === manifest.projectName,
    );
    if (matches.length !== 1) {
      throw new Error(`Space match failed for ${manifest.projectName}`);
    }
    const space = matches[0];
    const instructions = await readFile(
      join(packageRoot, manifest.instructions.relativePath),
      "utf8",
    );
    const sourceMemory = await readFile(
      join(packageRoot, manifest.memory.relativePath),
      "utf8",
    );
    const memoryDir = join(storageRoot, "spaces", space.id, "memory");
    const index = await readFile(join(memoryDir, "MEMORY.md"), "utf8");
    const entity = await readFile(join(memoryDir, "project_memory.md"), "utf8");
    const separator = entity.indexOf("\n---\n", 4);
    if (separator < 0) throw new Error(`Memory frontmatter missing for ${space.name}`);
    const restoredMemory = entity.slice(separator + 6);
    const files = [
      ...(manifest.docs ?? []).map((file) => ({
        ...file,
        uuid: file.fileUuid,
      })),
      ...(manifest.online?.files ?? []).map((file) => ({
        fileName: file.fileName,
        relativePath: file.relativePath,
        bytes: file.bytes,
        sha256: file.sha256,
        uuid: file.uuid,
      })),
    ];
    const fileResults = [];
    for (const file of files) {
      const path = join(space.folders[0].path, basename(file.fileName));
      const bytes = await readFile(path);
      fileResults.push({
        fileName: file.fileName,
        bytes: bytes.byteLength,
        sha256: sha256(bytes),
        ok: bytes.byteLength === file.bytes && sha256(bytes) === file.sha256,
      });
    }
    const projectResult = {
      projectName: manifest.projectName,
      projectId: manifest.projectId,
      spaceId: space.id,
      descriptionOk: (space.description ?? "") === (manifest.description ?? ""),
      instructionsOk: (space.instructions ?? "") === instructions,
      memoryIndexOk: index.includes("(project_memory.md)"),
      memoryBytes: Buffer.byteLength(restoredMemory),
      memorySha256: sha256(restoredMemory),
      memoryOk: restoredMemory === sourceMemory,
      files: fileResults,
    };
    projectResult.ok =
      projectResult.descriptionOk &&
      projectResult.instructionsOk &&
      projectResult.memoryIndexOk &&
      projectResult.memoryOk &&
      fileResults.every((file) => file.ok);
    results.push(projectResult);
  }
  results.sort((left, right) => left.projectName.localeCompare(right.projectName));
  const report = {
    ok: results.length > 0 && results.every((result) => result.ok),
    projects: results.length,
    files: results.reduce((sum, result) => sum + result.files.length, 0),
    results,
  };
  return report;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const report = await verifyProjectContextInjection(options);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.ok) process.exitCode = 1;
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
