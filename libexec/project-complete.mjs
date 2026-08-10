#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const toolRoot = dirname(fileURLToPath(import.meta.url));
const [command, ...args] = process.argv.slice(2);

function usage() {
  return `Claude Project complete recovery

Restore Project-native context from an official export:
  claude-recoverer project context-capture [options]
  claude-recoverer project context-validate --package PATH
  claude-recoverer project context-plan [--package PATH|--packages-dir PATH] \\
    --spaces-json PATH
  claude-recoverer project context-apply [--package PATH|--packages-dir PATH] \\
    --spaces-json PATH --backup-dir PATH
  claude-recoverer project context-verify [--package PATH|--packages-dir PATH] \\
    --spaces-json PATH

Context capture restores Project Description, Instructions, Memory, exported text
documents, and authenticated binary knowledge files. Restore associated
conversations through the account recovery workflow before applying context.

Legacy one-Project conversation workflow:
  claude-recoverer project prepare [options]
  claude-recoverer project validate [options]
  claude-recoverer project apply [options]

Run a subcommand with --help for detailed options.`;
}

if (!command || command === "--help" || command === "-h") {
  process.stdout.write(`${usage()}\n`);
  process.exit(0);
}

let script = null;
let forwarded = args;
if (command === "context-capture") {
  script = "project-context-export.mjs";
} else if (command === "context-validate") {
  script = "project-context-verify.mjs";
} else if (command === "context-plan") {
  if (args.includes("--apply")) {
    process.stderr.write("context-plan cannot accept --apply\n");
    process.exit(1);
  }
  script = "project-context-inject.mjs";
} else if (command === "context-apply") {
  script = "project-context-inject.mjs";
  forwarded = [...args, "--apply"];
} else if (command === "context-verify") {
  script = "project-context-verify-injection.mjs";
} else if (["prepare", "validate", "apply"].includes(command)) {
  script = "project-recovery-v2.mjs";
  forwarded = [command, ...args];
}

if (!script) {
  process.stderr.write(`Unknown Project command: ${command}\n\n${usage()}\n`);
  process.exit(1);
}

const result = spawnSync(process.execPath, [join(toolRoot, script), ...forwarded], {
  stdio: "inherit",
});
if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);
