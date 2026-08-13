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

test("account rescue uses the compact preflight, auth choice, Organization, and build flow", async () => {
  const skill = await readSkillFile("SKILL.md");
  const orderedMarkers = [
    "request the official full-account export directory or ZIP",
    "run read-only AuthProvider and User-Agent discovery automatically",
    "Organization UUID inferred from the export filename",
    "Build all Projects and conversations",
  ];
  let previousIndex = -1;
  for (const marker of orderedMarkers) {
    const currentIndex = skill.indexOf(marker);
    assert.ok(currentIndex > previousIndex, `Missing or out-of-order marker: ${marker}`);
    previousIndex = currentIndex;
  }
  assert.match(skill, /\[account-rescue\.md\]\(references\/account-rescue\.md\)/);
  assert.match(skill, /\[authentication\.md\]\(references\/authentication\.md\)/);
  assert.match(skill, /Cowork import remains a separate authorization/);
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
  assert.match(rescue, /core data source for complete rescue/);
  assert.match(rescue, /second, independent authorization/);
  assert.match(rescue, /account inventory \\\n\s+--auth-provider PROVIDER-ID/);
  assert.match(rescue, /account prepare \\\n\s+--auth-provider PROVIDER-ID/);
  assert.match(rescue, /Do not expect the Organization UUID to appear in/);
  assert.match(rescue, /A path that does not match the official naming pattern only makes directory inference unavailable/);
  assert.doesNotMatch(rescue, /--auth-provider PROVIDER-ID \\\n\s+--organization-id UUID/);
  assert.match(
    rescue,
    /--membership-policy offline --acknowledge-incomplete-offline/,
  );
  assert.match(
    rescue,
    /does not perform bulk account rescue without an export/,
  );
});

test("offline rescue cannot precede authentication discovery and selection", async () => {
  const [skill, rescue, authentication] = await Promise.all([
    readSkillFile("SKILL.md"),
    readSkillFile("references", "account-rescue.md"),
    readSkillFile("references", "authentication.md"),
  ]);
  assert.match(skill, /A missing selected AuthProvider is not a reason to downgrade/);
  assert.match(rescue, /Do not infer that offline is desired/);
  assert.match(rescue, /--acknowledge-incomplete-offline/);
  assert.match(authentication, /Do not\s+choose offline merely because no Provider has been selected yet/);
});

test("Skill documents ZIP evidence, shared-path provenance, and no reconstruction command", async () => {
  const [rescue, inspection, output] = await Promise.all([
    readSkillFile("references", "account-rescue.md"),
    readSkillFile("references", "package-inspection.md"),
    readSkillFile("references", "output-recovery.md"),
  ]);
  assert.match(rescue, /--export-zip \/absolute\/data-organization-export\.zip/);
  assert.match(rescue, /`identity-ambiguous`/);
  assert.match(inspection, /`sharedPathGroups`/);
  assert.match(output, /no supported automatic reconstruction\s+command/);
  assert.match(output, /nonexistent UUID-based download endpoint/);
});

test("authentication reference permits safe discovery but requires explicit selection and provider continuity", async () => {
  const authentication = await readSkillFile("references", "authentication.md");
  assert.match(authentication, /authorizes\s+read-only AuthProvider and User-Agent discovery/);
  assert.match(authentication, /not authorization\s+to access a Profile or account/);
  assert.match(authentication, /Present only the Provider name, Profile name, and availability state/);
  assert.match(authentication, /Do not select a convenient default/);
  assert.match(authentication, /every online workflow command must carry the same Provider explicitly/);
  assert.match(authentication, /must not open, read, summarize, or display a user-provided Cookie file/);
  assert.match(authentication, /Do not pass Cookie plaintext through arguments or environment variables/);
  assert.match(authentication, /keep the same Agent turn active/);
  assert.match(authentication, /Poll that exact session at least every 30 seconds/);
  assert.match(authentication, /without asking the user to report submission/);
  assert.match(authentication, /an open browser tab is not evidence/);
  assert.match(authentication, /queries `\/api\/organizations`/);
  assert.match(authentication, /never as a non-match/);
  assert.match(authentication, /shared per-session readiness|share one Promise/);
  assert.match(authentication, /at most three total attempts/);
});

test("Organization troubleshooting asks only after automatic discovery", async () => {
  const troubleshooting = await readSkillFile(
    "references",
    "troubleshooting.md",
  );
  assert.match(troubleshooting, /`ORGANIZATION_ID_REQUIRED`/);
  assert.match(troubleshooting, /`ORGANIZATION_SELECTION_REQUIRED`/);
  assert.match(troubleshooting, /`ORGANIZATION_EVIDENCE_CONFLICT`/);
  assert.match(troubleshooting, /do not stop before trying `\/api\/organizations`/);
});

test("simulated online workflows fail before access when no AuthProvider was selected", () => {
  const exportDir = join(
    process.cwd(),
    "testdata",
    "sanitized",
    "account-export",
  );
  const cases = [
    [
      "account",
      "inventory",
      "--organization-id",
      "00000000-0000-4000-8000-000000000001",
      "--export-dir",
      exportDir,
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
