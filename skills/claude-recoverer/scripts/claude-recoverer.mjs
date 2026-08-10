#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const bundledCli = resolve(scriptDirectory, "..", "runtime", "cli.mjs");
const configuredCli = process.env.CLAUDE_RECOVERER_CLI
  ? resolve(process.env.CLAUDE_RECOVERER_CLI)
  : null;
const localCli = configuredCli ?? bundledCli;

if (!existsSync(localCli)) {
  process.stderr.write(
    `ClaudeRecoverer Skill runtime is missing. Reinstall the Skill or set ` +
      `CLAUDE_RECOVERER_CLI to an explicit CLI entrypoint.\n`,
  );
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  [localCli, ...process.argv.slice(2)],
  { stdio: "inherit" },
);

if (result.error) {
  process.stderr.write(
    `ClaudeRecoverer CLI could not start.\n${result.error.message}\n`,
  );
  process.exit(1);
}

process.exit(result.status ?? 1);
