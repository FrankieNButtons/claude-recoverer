#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  lstat,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  join,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import { extractZip, packDirectory } from "../src/packages/archive.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillRoot = join(repositoryRoot, "skills", "claude-recoverer");

function usage() {
  return `Package the self-contained ClaudeRecoverer Agent Skill.

Usage:
  npm run release:skill
  node scripts/package-skill.mjs --out /absolute/path/claude-recoverer-skill.zip

The command rebuilds and verifies the bundled runtime, rejects local metadata,
creates a ZIP with one top-level claude-recoverer/ folder, verifies the extracted
Skill in isolation, and writes a sibling .sha256 file.`;
}

function parseArgs(args) {
  const options = { out: null, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else if (argument === "--out") {
      options.out = args[index + 1];
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (options.out === undefined) throw new Error("--out needs a path");
  return options;
}

function runNode(script, args = [], options = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd ?? repositoryRoot,
    encoding: "utf8",
    env: options.env ?? process.env,
  });
  if (result.status !== 0) {
    throw new Error(
      `${basename(script)} failed:\n${result.stderr || result.stdout}`,
    );
  }
  return result.stdout;
}

async function localMetadataFiles(root, current = root) {
  const matches = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.name === ".DS_Store" || entry.name.startsWith("._")) {
      matches.push(path);
    } else if (entry.isDirectory()) {
      matches.push(...(await localMetadataFiles(root, path)));
    }
  }
  return matches;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  const sourcePackage = JSON.parse(
    await readFile(join(repositoryRoot, "package.json"), "utf8"),
  );
  const outputPath = resolve(
    options.out ??
      join(
        repositoryRoot,
        "dist",
        `claude-recoverer-skill-v${sourcePackage.version}.zip`,
      ),
  );
  const checksumPath = `${outputPath}.sha256`;

  if (await lstat(outputPath).catch(() => null)) {
    throw new Error(`Release ZIP already exists: ${outputPath}`);
  }
  if (await lstat(checksumPath).catch(() => null)) {
    throw new Error(`Release checksum already exists: ${checksumPath}`);
  }

  runNode(join(repositoryRoot, "scripts", "build-skill-runtime.mjs"));
  runNode(join(repositoryRoot, "scripts", "verify-skill-runtime.mjs"));

  const metadata = await localMetadataFiles(skillRoot);
  if (metadata.length > 0) {
    throw new Error(
      `Skill contains local metadata: ${metadata
        .map((path) => path.slice(skillRoot.length + 1))
        .join(", ")}`,
    );
  }

  const archive = await packDirectory(skillRoot, outputPath);
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-release-"));
  try {
    await extractZip(outputPath, temporary);
    const extractedSkill = join(temporary, "claude-recoverer");
    const launcher = join(
      extractedSkill,
      "scripts",
      "claude-recoverer.mjs",
    );
    const restrictedEnvironment = { PATH: dirname(process.execPath) };
    const version = JSON.parse(
      runNode(launcher, ["--version", "--json"], {
        cwd: temporary,
        env: restrictedEnvironment,
      }),
    );
    const selfTest = JSON.parse(
      runNode(launcher, ["self-test", "--mode", "sandbox", "--json"], {
        cwd: temporary,
        env: restrictedEnvironment,
      }),
    );
    if (
      version.version !== sourcePackage.version ||
      selfTest.status !== "ok" ||
      selfTest.isolated !== true ||
      selfTest.networkAccessed !== false ||
      selfTest.coworkStateChanged !== false ||
      selfTest.cleanupVerified !== true
    ) {
      throw new Error("Extracted Skill verification failed");
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }

  await writeFile(
    checksumPath,
    `${archive.sha256}  ${basename(outputPath)}\n`,
    { mode: 0o644 },
  );
  process.stdout.write(
    `${JSON.stringify({
      status: "ok",
      version: sourcePackage.version,
      zip: outputPath,
      checksum: checksumPath,
      bytes: archive.bytes,
      entries: archive.entries,
      sha256: archive.sha256,
      isolatedVerification: true,
    }, null, 2)}\n`,
  );
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `${JSON.stringify({
      status: "failed",
      message: error.message,
    }, null, 2)}\n`,
  );
  process.exitCode = 1;
}
