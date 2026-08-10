import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const skillRoot = join(process.cwd(), "skills", "claude-recoverer");

async function readSkillFile(...parts) {
  return readFile(join(skillRoot, ...parts), "utf8");
}

function run(args) {
  return spawnSync(
    process.execPath,
    ["bin/claude-recoverer.mjs", ...args],
    { cwd: process.cwd(), encoding: "utf8" },
  );
}

test("account rescue initial questions remain in the required fixed order", async () => {
  const skill = await readSkillFile("SKILL.md");
  const orderedMarkers = [
    "official full-account export directory or ZIP",
    "signed-in browser can still view Claude conversations or Projects",
    "request permission to discover local AuthProviders",
    "absolute path to a user-created Cookie jar",
    "Confirm the package destination and recovery scope",
  ];
  let previousIndex = -1;
  for (const marker of orderedMarkers) {
    const currentIndex = skill.indexOf(marker);
    assert.ok(currentIndex > previousIndex, `Missing or out-of-order marker: ${marker}`);
    previousIndex = currentIndex;
  }
  assert.match(skill, /\[account-rescue\.md\]\(references\/account-rescue\.md\)/);
  assert.match(skill, /\[authentication\.md\]\(references\/authentication\.md\)/);
  assert.doesNotMatch(skill, /temporary copy of a supported browser profile/);
});

test("account rescue reference defines all source classifications and split authorization", async () => {
  const rescue = await readSkillFile("references", "account-rescue.md");
  for (const classification of [
    "Best complete rescue",
    "Offline recovery",
    "Partial online rescue",
    "Missing recovery data source",
  ]) {
    assert.match(rescue, new RegExp(classification));
  }
  assert.match(rescue, /core data source for building a complete recovery package/);
  assert.match(rescue, /second, independent authorization/);
  assert.match(rescue, /account inventory \\\n\s+--auth-provider PROVIDER-ID/);
  assert.match(rescue, /account prepare \\\n\s+--auth-provider PROVIDER-ID/);
  assert.match(
    rescue,
    /does not prepare a full account package without an AuthProvider/,
  );
  assert.match(
    rescue,
    /does not perform bulk account rescue without an export/,
  );
});

test("authentication reference requires consent, explicit selection, and provider continuity", async () => {
  const authentication = await readSkillFile("references", "authentication.md");
  assert.match(authentication, /Do not run discovery until the user permits it/);
  assert.match(authentication, /Present only the Provider name, Profile name, and availability state/);
  assert.match(authentication, /Do not select a convenient default/);
  assert.match(authentication, /every online workflow command must carry the same Provider explicitly/);
  assert.match(authentication, /will not open or display its contents/);
  assert.match(authentication, /Do not pass Cookie plaintext through arguments or environment variables/);
});

test("simulated online workflows fail before access when no AuthProvider was selected", () => {
  const cases = [
    [
      "account",
      "inventory",
      "--organization-id",
      "00000000-0000-4000-8000-000000000001",
      "--export-dir",
      "/synthetic/nonexistent-export",
      "--json",
    ],
    [
      "project",
      "prepare",
      "--organization-id",
      "00000000-0000-4000-8000-000000000001",
      "--project-id",
      "00000000-0000-4000-8000-000000000002",
      "--export-dir",
      "/synthetic/nonexistent-export",
      "--bundle-dir",
      "/synthetic/nonexistent-package",
      "--json",
    ],
    [
      "output",
      "--organization-id",
      "00000000-0000-4000-8000-000000000001",
      "--conversation-id",
      "00000000-0000-4000-8000-000000000003",
      "--remote-path",
      "/mnt/user-data/outputs/synthetic.docx",
      "--out",
      "/synthetic/nonexistent-output.docx",
      "--json",
    ],
  ];
  for (const args of cases) {
    const result = run(args);
    assert.equal(result.status, 4, result.stderr || result.stdout);
    const report = JSON.parse(result.stderr);
    assert.equal(report.status, "needsAuthorization");
    assert.equal(report.code, "AUTH_PROVIDER_SELECTION_REQUIRED");
  }
});
