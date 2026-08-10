#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function allAssets(manifest) {
  return [
    manifest.memory,
    manifest.instructions,
    ...(manifest.docs ?? []),
    ...(manifest.online?.files ?? []),
  ].filter((item) => item?.relativePath);
}

export async function validateProjectContext(packagePath) {
  const root = resolve(packagePath);
  const manifest = JSON.parse(
    await readFile(join(root, "manifest.json"), "utf8"),
  );
  if (manifest.bundleType !== "claude-project-context") {
    throw new Error(`Unsupported Project context bundle: ${manifest.bundleType}`);
  }
  const checks = [];
  for (const asset of allAssets(manifest)) {
    const bytes = await readFile(join(root, asset.relativePath));
    checks.push({
      relativePath: asset.relativePath,
      bytes: bytes.length,
      expectedBytes: asset.bytes,
      sha256: sha256(bytes),
      expectedSha256: asset.sha256,
      ok: bytes.length === asset.bytes && sha256(bytes) === asset.sha256,
    });
  }
  const serialized = JSON.stringify(manifest);
  const cookiePlaintextStored =
    serialized.includes("cookieHeader") || serialized.includes("sessionKey=");
  const result = {
    ok: checks.every((check) => check.ok) && !cookiePlaintextStored,
    projectId: manifest.projectId,
    assets: checks.length,
    cookiePlaintextStored,
    checks,
  };
  return result;
}

async function main() {
  const argv = process.argv.slice(2);
  const packageIndex = argv.indexOf("--package");
  const packagePath = packageIndex >= 0 ? argv[packageIndex + 1] : argv[0];
  if (!packagePath) {
    throw new Error(
      "Usage: node project-context-verify.mjs --package /path/to/project-context",
    );
  }
  const result = await validateProjectContext(packagePath);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.ok) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    process.stderr.write(
      `${JSON.stringify({ ok: false, error: error.message }, null, 2)}\n`,
    );
    process.exitCode = 1;
  });
}
