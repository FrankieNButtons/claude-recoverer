#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillRoot = join(repositoryRoot, "skills", "claude-recoverer");
const runtimeRoot = join(skillRoot, "runtime");
const manifest = JSON.parse(
  await readFile(join(runtimeRoot, "runtime-manifest.json"), "utf8"),
);
const failures = [];
for (const file of manifest.files) {
  try {
    const bytes = await readFile(join(runtimeRoot, file.path));
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (bytes.length !== file.bytes || hash !== file.sha256) {
      failures.push({ path: file.path, reason: "hash-mismatch" });
    }
  } catch {
    failures.push({ path: file.path, reason: "missing" });
  }
}

for (const args of [["--version"], ["self-test", "--mode", "sandbox"]]) {
  const result = spawnSync(
    process.execPath,
    [join(skillRoot, "scripts", "claude-recoverer.mjs"), ...args],
    { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } },
  );
  if (result.status !== 0) {
    failures.push({
      path: "scripts/claude-recoverer.mjs",
      reason: `launcher-failed:${args.join(" ")}`,
    });
  }
}

const report = {
  status: failures.length === 0 ? "ok" : "failed",
  version: manifest.version,
  files: manifest.files.length,
  failures,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (failures.length > 0) process.exitCode = 1;
