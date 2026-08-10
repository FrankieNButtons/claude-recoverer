import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { test } from "node:test";

async function filesUnder(root) {
  if ((await stat(root)).isFile()) return [root];
  const results = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) results.push(...(await filesUnder(path)));
    else if (entry.isFile()) results.push(path);
  }
  return results;
}

const publicRoots = [
  ".gitattributes",
  ".github",
  ".gitignore",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "README.md",
  "README.zh-CN.md",
  "SECURITY.md",
  "package.json",
  "bin",
  "scripts",
  "src",
  "libexec",
  "skills",
  "test",
  "testdata/sanitized",
];

async function publicFiles() {
  const results = [];
  for (const root of publicRoots) results.push(...(await filesUnder(root)));
  return results;
}

test("public source does not contain the local username", async () => {
  const localUsername = basename(homedir());
  const localHome = homedir();
  const localTemporaryPrefix = ["", "var", "folders", ""].join("/");
  const genericAutomationUsernames = new Set(["root", "runner", "runneradmin"]);
  for (const path of await publicFiles()) {
    const content = await readFile(path, "utf8");
    if (!genericAutomationUsernames.has(localUsername.toLowerCase())) {
      assert.equal(content.includes(localUsername), false, path);
    }
    assert.equal(content.includes(localHome), false, path);
    assert.equal(content.includes(localTemporaryPrefix), false, path);
  }
});

test("local Git excludes are not copied into public gitignore", async () => {
  if (!existsSync(".git/info/exclude")) return;
  const [localExclude, publicIgnore] = await Promise.all([
    readFile(".git/info/exclude", "utf8"),
    readFile(".gitignore", "utf8"),
  ]);
  const localPatterns = localExclude
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  for (const pattern of localPatterns) {
    assert.equal(publicIgnore.includes(pattern), false, pattern);
  }
});

test("local-only UUIDs from Git excludes do not appear in public source", async () => {
  if (!existsSync(".git/info/exclude")) return;
  const localExclude = await readFile(".git/info/exclude", "utf8");
  const localIdentifiers = [
    ...localExclude.matchAll(
      /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi,
    ),
  ].map((match) => match[0]);
  for (const path of await publicFiles()) {
    const content = await readFile(path, "utf8");
    for (const identifier of localIdentifiers) {
      assert.equal(content.includes(identifier), false, `${path}: private UUID`);
    }
  }
});

test("public source contains no high-confidence credential material", async () => {
  const patterns = [
    new RegExp(["-----BEGIN", "PRIVATE KEY-----"].join(" ")),
    new RegExp(["gh", "p_[A-Za-z0-9]{30,}"].join("")),
    new RegExp(["github", "_pat_[A-Za-z0-9_]{20,}"].join("")),
    new RegExp(["npm", "_[A-Za-z0-9]{20,}"].join("")),
    new RegExp(["sk", "-[A-Za-z0-9_-]{20,}"].join("")),
    new RegExp(["AK", "IA[0-9A-Z]{16}"].join("")),
    new RegExp(
      [
        "eyJ[A-Za-z0-9_-]{10,}",
        "[A-Za-z0-9_-]{10,}",
        "[A-Za-z0-9_-]{10,}",
      ].join("\\."),
    ),
  ];
  for (const path of await publicFiles()) {
    const content = await readFile(path, "utf8");
    for (const pattern of patterns) {
      assert.equal(pattern.test(content), false, `${path}: ${pattern}`);
    }
  }
});
