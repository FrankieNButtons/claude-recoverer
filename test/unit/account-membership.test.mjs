import assert from "node:assert/strict";
import { test } from "node:test";
import { readAccountMembership } from "../../src/claude/account-membership.mjs";
import { RecoveryError } from "../../src/core/errors.mjs";

const projects = Array.from({ length: 4 }, (_, index) => ({
  uuid: `${index + 1}`.repeat(8) + "-1111-4111-8111-111111111111",
  name: `Synthetic ${index + 1}`,
}));

test("membership uses a settled bounded pool and preserves partial diagnostics", async () => {
  let active = 0;
  let maximum = 0;
  const visited = [];
  const api = {
    async projectConversationsResult(projectId) {
      visited.push(projectId);
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((accept) => setImmediate(accept));
      active -= 1;
      if (projectId === projects[1].uuid) {
        const cause = new Error("synthetic reset");
        cause.code = "ECONNRESET";
        throw new RecoveryError("Synthetic membership request failed", {
          code: "CLAUDE_REQUEST_FAILED",
          cause,
          diagnostics: { attempts: 3, causeCode: "ECONNRESET" },
        });
      }
      return { rows: [], attempts: 1, httpStatus: 200 };
    },
    async activeConversationsResult() {
      return { rows: [], attempts: 1, httpStatus: 200 };
    },
  };
  const result = await readAccountMembership({
    projects,
    api,
    concurrency: 2,
    policy: "best-effort",
  });
  assert.equal(maximum, 2);
  assert.equal(visited.length, projects.length);
  assert.equal(result.membershipStatus, "partial");
  assert.equal(result.membershipComplete, false);
  assert.deepEqual(result.failures[0], {
    projectId: projects[1].uuid,
    projectName: projects[1].name,
    status: "failed",
    attempts: 3,
    httpStatus: null,
    errorCode: "CLAUDE_REQUEST_FAILED",
    causeCode: "ECONNRESET",
  });
});

test("strict membership waits for every Project before aggregating failures", async () => {
  const visited = [];
  await assert.rejects(
    readAccountMembership({
      projects,
      concurrency: 2,
      policy: "strict",
      api: {
        async projectConversationsResult(projectId) {
          visited.push(projectId);
          if (projectId === projects[0].uuid) {
            throw new RecoveryError("Synthetic forbidden", {
              code: "CLAUDE_HTTP_ERROR",
              httpStatus: 403,
              diagnostics: { attempts: 1 },
            });
          }
          return { rows: [], attempts: 1, httpStatus: 200 };
        },
        async activeConversationsResult() {
          return { rows: [], attempts: 1, httpStatus: 200 };
        },
      },
    }),
    (error) => {
      assert.equal(error.code, "PROJECT_MEMBERSHIP_INCOMPLETE");
      assert.equal(error.diagnostics.failures[0].httpStatus, 403);
      return true;
    },
  );
  assert.equal(visited.length, projects.length);
});

test("offline and empty scoped membership make zero API requests", async () => {
  let calls = 0;
  const api = {
    async projectConversationsResult() {
      calls += 1;
      return { rows: [], attempts: 1, httpStatus: 200 };
    },
    async activeConversationsResult() {
      calls += 1;
      return { rows: [], attempts: 1, httpStatus: 200 };
    },
  };
  const offline = await readAccountMembership({
    projects,
    api,
    policy: "offline",
  });
  const none = await readAccountMembership({
    projects: [],
    api,
    policy: "strict",
    includeActiveConversations: false,
  });
  assert.equal(calls, 0);
  assert.equal(offline.membershipStatus, "offline");
  assert.equal(none.membershipComplete, true);
  assert.equal(none.activeConversations.status, "not-requested");
});

test("exact membership scope visits only the supplied Projects", async () => {
  const visited = [];
  await readAccountMembership({
    projects: [projects[2]],
    policy: "strict",
    includeActiveConversations: false,
    api: {
      async projectConversationsResult(projectId) {
        visited.push(projectId);
        return { rows: [], attempts: 1, httpStatus: 200 };
      },
    },
  });
  assert.deepEqual(visited, [projects[2].uuid]);
});
