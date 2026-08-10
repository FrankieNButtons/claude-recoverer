import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeConversationsEndpoint,
  organizationsEndpoint,
  outputDownloadEndpoint,
  projectConversationsEndpoint,
  projectDocsEndpoint,
  projectEndpoint,
  projectFilesEndpoint,
} from "../../src/claude/endpoints.mjs";
import { ClaudeApiClient } from "../../src/claude/api-client.mjs";

const organizationId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const conversationId = "33333333-3333-4333-8333-333333333333";

test("all account endpoint constructors emit valid claude.ai HTTPS URLs", () => {
  const urls = [
    organizationsEndpoint(),
    projectEndpoint(organizationId, projectId),
    projectConversationsEndpoint(organizationId, projectId),
    projectDocsEndpoint(organizationId, projectId),
    projectFilesEndpoint(organizationId, projectId),
    activeConversationsEndpoint(organizationId),
    outputDownloadEndpoint(
      organizationId,
      conversationId,
      "/mnt/user-data/outputs/报告 & final?.docx",
    ),
  ];
  for (const rawUrl of urls) {
    const url = new URL(rawUrl);
    assert.equal(url.protocol, "https:");
    assert.equal(url.hostname, "claude.ai");
    assert.doesNotMatch(rawUrl, /[\u0000-\u001f\u007f]/);
  }
  const output = new URL(urls.at(-1));
  assert.equal(
    output.searchParams.get("path"),
    "/mnt/user-data/outputs/报告 & final?.docx",
  );
});

test("ClaudeApiClient sends every metadata and membership request through the constructed URL", async () => {
  const requests = [];
  const session = {
    async requestJson(url) {
      requests.push(url);
      return { uuid: projectId, docs: [], files: [] };
    },
    async requestJsonResult(url) {
      requests.push(url);
      if (url.endsWith("/conversations")) {
        return { value: { conversations: [] }, attempts: 1, status: 200 };
      }
      return { value: { conversations: [] }, attempts: 1, status: 200 };
    },
  };
  const api = new ClaudeApiClient(session, organizationId);
  await api.project(projectId);
  await api.projectDocs(projectId);
  await api.projectFiles(projectId);
  await api.projectConversations(projectId);
  await api.activeConversations();
  assert.deepEqual(
    requests.map((url) => new URL(url).pathname),
    [
      `/api/organizations/${organizationId}/projects/${projectId}`,
      `/api/organizations/${organizationId}/projects/${projectId}/docs`,
      `/api/organizations/${organizationId}/projects/${projectId}/files`,
      `/api/organizations/${organizationId}/projects/${projectId}/conversations`,
      `/api/organizations/${organizationId}/chat_conversations`,
    ],
  );
});

test("endpoint constructors reject values that cannot be safely requested", () => {
  for (const build of [
    () => projectEndpoint("", projectId),
    () => projectEndpoint(organizationId, "\n"),
    () => outputDownloadEndpoint(organizationId, conversationId, ""),
    () => activeConversationsEndpoint(organizationId, { limit: 0 }),
    () => activeConversationsEndpoint(organizationId, { offset: -1 }),
  ]) {
    assert.throws(build, (error) => error.code === "CLAUDE_ENDPOINT_INPUT_INVALID");
  }
});
