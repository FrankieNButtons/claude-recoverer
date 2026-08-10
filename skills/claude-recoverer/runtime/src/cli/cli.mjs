import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runAuthCommand } from "./auth-command.mjs";
import { emitResult } from "./output.mjs";
import { RecoveryError, safeErrorResult } from "../core/errors.mjs";
import { runSandboxSelfTest } from "../selftest/runner.mjs";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const packageJson = JSON.parse(
  readFileSync(join(packageRoot, "package.json"), "utf8"),
);

function help() {
  return {
    status: "ok",
    name: "ClaudeRecoverer",
    version: packageJson.version,
    commands: {
      auth: "Discover and verify authorized authentication providers",
      account: "Build, inspect, pack, and import account recovery packages",
      cowork: "Back up, inspect, and import local Cowork packages",
      output: "Recover one original Claude output file",
      project: "Repair or verify Project context",
      doctor: "Run read-only environment checks",
      selfTest: "Run isolated functional checks; live canary is unsupported",
    },
  };
}

function runLegacy(argv) {
  const legacyEntrypoint = resolve(packageRoot, "libexec", "claude-recovery.mjs");
  const result = spawnSync(process.execPath, [legacyEntrypoint, ...argv], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export async function runCli(argv = process.argv.slice(2)) {
  const filtered = argv.filter((argument) => argument !== "--json");
  const [command, ...args] = filtered;
  try {
    if (!command || command === "--help" || command === "-h") {
      return emitResult(help());
    }
    if (command === "--version" || command === "version") {
      return emitResult({
        status: "ok",
        name: packageJson.name,
        version: packageJson.version,
        node: process.version,
      });
    }
    if (command === "auth") {
      return emitResult(await runAuthCommand(args));
    }
    if (command === "self-test") {
      if (args[0] === "cleanup") {
        throw new RecoveryError("Self-test crash cleanup is not implemented", {
          status: "unsupported",
          code: "SELF_TEST_CLEANUP_UNIMPLEMENTED",
        });
      }
      const modeIndex = args.indexOf("--mode");
      const mode = modeIndex >= 0 ? args[modeIndex + 1] : "sandbox";
      if (mode !== "sandbox") {
        throw new RecoveryError("Live Cowork canary is not implemented", {
          status: "unsupported",
          code: "SELF_TEST_LIVE_CANARY_UNIMPLEMENTED",
        });
      }
      const allowed = new Set([
        "--mode",
        "sandbox",
        "--discover-native",
        "--cleanup",
        "always",
      ]);
      if (args.some((argument) => !allowed.has(argument))) {
        throw new RecoveryError("Unsupported sandbox self-test option", {
          status: "unsupported",
          code: "SELF_TEST_OPTION_UNSUPPORTED",
        });
      }
      return emitResult(await runSandboxSelfTest());
    }
    return runLegacy(filtered);
  } catch (error) {
    return emitResult(safeErrorResult(error), { stream: process.stderr });
  }
}
