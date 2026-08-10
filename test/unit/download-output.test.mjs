import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import {
  buildDownloadUrl,
  resolveOutput,
} from "../../libexec/download-output.mjs";

const fixture = join(
  process.cwd(),
  "testdata",
  "sanitized",
  "account-export",
  "conversations.json",
);

test("buildDownloadUrl encodes an output path", () => {
  const url = buildDownloadUrl(
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
    "/mnt/user-data/outputs/synthetic report.docx",
  );
  assert.equal(
    url,
    "https://claude.ai/api/organizations/11111111-1111-4111-8111-111111111111/conversations/22222222-2222-4222-8222-222222222222/wiggle/download-file?path=%2Fmnt%2Fuser-data%2Foutputs%2Fsynthetic+report.docx",
  );
});

test("resolveOutput maps a synthetic resource UUID", async () => {
  const resolved = await resolveOutput({
    exportJson: fixture,
    fileUuid: "44444444-4444-4444-8444-444444444444",
  });
  assert.deepEqual(resolved, {
    conversationId: "22222222-2222-4222-8222-222222222222",
    conversationTitle: "Synthetic document request",
    remotePath: "/mnt/user-data/outputs/synthetic-report.docx",
    fileName: "synthetic-report.docx",
    fileUuid: "44444444-4444-4444-8444-444444444444",
    resolvedFromExport: true,
  });
});
