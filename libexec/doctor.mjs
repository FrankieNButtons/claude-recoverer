#!/usr/bin/env node

import { resolve } from "node:path";
import { discoverAuthProviders } from "../src/auth/registry.mjs";
import { safeErrorResult } from "../src/core/errors.mjs";
import { openExportSource } from "../src/packages/export-source.mjs";
import {
  discoverCoworkRoot,
  diagnoseCoworkRoot,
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
  --export-zip PATH                Optional official account-export ZIP
  --cowork-root PATH               Override the local Cowork root

This command discovers provider and Cowork capabilities only. It does not open
Cookie databases, start a browser, verify claude.ai access, or change Cowork.`;
}

function parseArgs(argv) {
  const options = { workflow: "all", coworkRoot: defaultCoworkRoot, coworkRootExplicit: false };
  const values = new Map([
    ["--workflow", "workflow"],
    ["--export-dir", "exportDir"],
    ["--export-zip", "exportArchivePath"],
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
    if (argument === "--cowork-root") options.coworkRootExplicit = true;
    index += 1;
  }
  if (!["account", "cowork", "all"].includes(options.workflow)) {
    throw new Error(`Unknown workflow: ${options.workflow}`);
  }
  for (const property of ["exportDir", "exportArchivePath", "coworkRoot"]) {
    if (options[property]) options[property] = resolve(options[property]);
  }
  return options;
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
    let source = null;
    try {
      if (options.exportDir || options.exportArchivePath) {
        source = await openExportSource(options);
      }
      checks.account = {
        ok: true,
        ...(source ? {
          exportSource: {
            type: source.type,
            rootName: source.diagnostics.rootName,
            archiveProvided: Boolean(source.archivePath),
            safety: source.diagnostics,
          },
        } : {}),
        authentication: {
          verified: false,
          providers: auth.providers,
        },
      };
    } finally {
      await source?.cleanup();
    }
  }

  if (["cowork", "all"].includes(options.workflow)) {
    checks.cowork = await diagnoseCoworkRoot({
      root: options.coworkRoot,
      explicit: options.coworkRootExplicit,
    });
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
