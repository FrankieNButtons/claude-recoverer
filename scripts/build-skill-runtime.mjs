#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeRoot = join(
  repositoryRoot,
  "skills",
  "claude-recoverer",
  "runtime",
);

async function walk(root, current = root) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(root, path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

await rm(runtimeRoot, { recursive: true, force: true });
await mkdir(runtimeRoot, { recursive: true });
const sourcePackage = JSON.parse(
  await readFile(join(repositoryRoot, "package.json"), "utf8"),
);
await Promise.all([
  cp(join(repositoryRoot, "src"), join(runtimeRoot, "src"), {
    recursive: true,
  }),
  cp(join(repositoryRoot, "libexec"), join(runtimeRoot, "libexec"), {
    recursive: true,
    filter: (source) => {
      const extension = extname(source);
      return extension === "" || extension === ".mjs";
    },
  }),
]);
await writeFile(
  join(runtimeRoot, "package.json"),
  `${JSON.stringify({
    name: "claude-recoverer-skill-runtime",
    version: sourcePackage.version,
    private: true,
    type: "module",
    engines: { node: ">=20" },
  }, null, 2)}\n`,
  { mode: 0o644 },
);
await writeFile(
  join(runtimeRoot, "cli.mjs"),
  `#!/usr/bin/env node\n\n` +
    `import { runCli } from "./src/cli/cli.mjs";\n\n` +
    `process.exitCode = await runCli();\n`,
  { mode: 0o755 },
);

const manifestFiles = [];
for (const path of (await walk(runtimeRoot)).sort()) {
  if (path.endsWith("runtime-manifest.json")) continue;
  const bytes = await readFile(path);
  manifestFiles.push({
    path: relative(runtimeRoot, path).split("\\").join("/"),
    bytes: bytes.length,
    sha256: sha256(bytes),
  });
}
await writeFile(
  join(runtimeRoot, "runtime-manifest.json"),
  `${JSON.stringify({
    schemaVersion: 1,
    name: "claude-recoverer-skill-runtime",
    version: sourcePackage.version,
    cliVersion: sourcePackage.version,
    packageFormats: [
      "claude-account-recovery-v1",
      "claude-cowork-portable-v1",
      "claude-project-context-v1",
    ],
    node: ">=20",
    files: manifestFiles,
  }, null, 2)}\n`,
  { mode: 0o644 },
);

process.stdout.write(
  `${JSON.stringify({
    status: "ok",
    runtimeRoot,
    version: sourcePackage.version,
    files: manifestFiles.length,
  }, null, 2)}\n`,
);
