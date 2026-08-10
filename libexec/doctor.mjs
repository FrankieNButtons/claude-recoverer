#!/usr/bin/env node

import { access, stat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { resolve } from "node:path";
import { discoverAuthProviders } from "../src/auth/registry.mjs";
import { safeErrorResult } from "../src/core/errors.mjs";
import {
  discoverCoworkInstallations,
  discoverCoworkRoot,
  discoverTemplateSessionId,
} from "./cowork-paths.mjs";

const defaultCoworkRoot = discoverCoworkRoot();

function usage() {
  return `ClaudeRecoverer doctor

Read-only preflight checks:
  claude-recoverer doctor --workflow account
  claude-recoverer doctor --workflow cowork
  claude-recoverer doctor --workflow all

Options:
  --workflow account|cowork|all    Default: all
  --export-dir PATH                Optional account-export directory
  --cowork-root PATH               Override the local Cowork root

This command discovers provider and Cowork capabilities only. It does not open
Cookie databases, start a browser, verify claude.ai access, or change Cowork.`;
}

function parseArgs(argv) {
  const options = { workflow: "all", coworkRoot: defaultCoworkRoot };
  const values = new Map([
    ["--workflow", "workflow"],
    ["--export-dir", "exportDir"],
    ["--cowork-root", "coworkRoot"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    const property = values.get(argument);
    if (!property) throw new Error(`Unknown argument: ${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${argument}`);
    }
    options[property] = value;
    index += 1;
  }
  if (!["account", "cowork", "all"].includes(options.workflow)) {
    throw new Error(`Unknown workflow: ${options.workflow}`);
  }
  for (const property of ["exportDir", "coworkRoot"]) {
    if (options[property]) options[property] = resolve(options[property]);
  }
  return options;
}

async function canAccess(path, mode = fsConstants.R_OK) {
  try {
    await access(path, mode);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function runDoctor(options) {
  const platformSupported = ["darwin", "linux", "win32"].includes(
    process.platform,
  );
  const checks = {
    node: {
      ok: Number.parseInt(process.versions.node.split(".")[0], 10) >= 20,
      version: process.versions.node,
    },
    platform: {
      ok: platformSupported,
      value: process.platform,
      supported: ["darwin", "linux", "win32"],
    },
    archive: {
      ok: true,
      implementation: "built-in-node",
      externalExecutableRequired: false,
    },
  };

  if (["account", "all"].includes(options.workflow)) {
    const auth = await discoverAuthProviders();
    checks.account = {
      ok: options.exportDir ? await isDirectory(options.exportDir) : true,
      ...(options.exportDir
        ? { exportDirectoryReadable: await isDirectory(options.exportDir) }
        : {}),
      authentication: {
        verified: false,
        providers: auth.providers,
      },
    };
  }

  if (["cowork", "all"].includes(options.workflow)) {
    checks.cowork = {
      rootReadable: await isDirectory(options.coworkRoot),
      spacesIndexReadable: await canAccess(
        resolve(options.coworkRoot, "spaces.json"),
      ),
      templateSessionPresent: Boolean(
        discoverTemplateSessionId(options.coworkRoot),
      ),
      discoveredInstallations: discoverCoworkInstallations().length,
    };
    checks.cowork.ok =
      checks.cowork.rootReadable &&
      checks.cowork.spacesIndexReadable &&
      checks.cowork.templateSessionPresent;
  }

  return {
    ok: Object.values(checks).every((check) => check.ok),
    workflow: options.workflow,
    checks,
    privacy: {
      cookieDatabaseOpened: false,
      browserStarted: false,
      networkAccessed: false,
      coworkStateChanged: false,
    },
  };
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      return;
    }
    const result = await runDoctor(options);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${JSON.stringify(safeErrorResult(error), null, 2)}\n`);
    process.exitCode = 1;
  }
}

await main();
