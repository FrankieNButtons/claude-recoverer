#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const toolkitDir = dirname(fileURLToPath(import.meta.url));
const [mode, ...args] = process.argv.slice(2);

if (!mode || mode === "--help" || mode === "-h") {
  process.stdout.write(`ClaudeRecoverer CLI\n\n` +
    `Complete account-export and Project rescue:\n` +
    `  claude-recoverer account <command> [options]\n\n` +
    `Local Cowork portable backup:\n` +
    `  claude-recoverer cowork <command> [options]\n\n` +
    `Single output-file recovery:\n` +
    `  claude-recoverer output [options]\n\n` +
    `Project-context repair and compatibility workflows:\n` +
    `  claude-recoverer project <command> [options]\n\n` +
    `Read-only environment checks:\n` +
    `  claude-recoverer doctor [options]\n\n` +
    `The legacy mode name "web" remains an alias for "account".\n`);
  process.exit(0);
}

const script =
  mode === "web" || mode === "account"
    ? join(toolkitDir, "account-recovery-v1.mjs")
    : mode === "cowork"
      ? join(toolkitDir, "cowork-portable-v1.mjs")
      : mode === "output"
        ? join(toolkitDir, "download-output.mjs")
        : mode === "project"
          ? join(toolkitDir, "project-complete.mjs")
          : mode === "doctor"
            ? join(toolkitDir, "doctor.mjs")
            : null;

if (!script) {
  process.stderr.write(`Unknown recovery mode: ${mode}\n`);
  process.exit(1);
}

const result = spawnSync(process.execPath, [script, ...args], {
  stdio: "inherit",
});
if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);
