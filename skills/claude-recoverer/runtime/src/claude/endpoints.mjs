const origin = "https://claude.ai";

function organizationBase(organizationId) {
  return `${origin}/api/organizations/${encodeURIComponent(organizationId)}`;
}

export function organizationEndpoint(organizationId) {
  return organizationBase(organizationId);
}

export function projectEndpoint(organizationId, projectId) {
  return `${organizationBase(organizationId)}/projects/${encodeURIComponent(projectId)}`;
}

export function projectConversationsEndpoint(organizationId, projectId) {
  return `${projectEndpoint(organizationId, projectId)}/conversations`;
}

export function projectDocsEndpoint(organizationId, projectId) {
  return `${projectEndpoint(organizationId, projectId)}/docs`;
}

export function projectFilesEndpoint(organizationId, projectId) {
  return `${projectEndpoint(organizationId, projectId)}/files`;
}

export function activeConversationsEndpoint(organizationId, options = {}) {
  const url = new URL(`${organizationBase(organizationId)}/chat_conversations`);
  url.searchParams.set("limit", String(options.limit ?? 1000));
  url.searchParams.set("offset", String(options.offset ?? 0));
  return url.toString();
}

export function outputDownloadEndpoint(
  organizationId,
  conversationId,
  remotePath,
) {
  const url = new URL(
    `${organizationBase(organizationId)}/conversations/${encodeURIComponent(conversationId)}/wiggle/download-file`,
  );
  url.searchParams.set("path", remotePath);
  return url.toString();
}
