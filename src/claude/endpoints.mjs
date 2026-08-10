import { RecoveryError } from "../core/errors.mjs";

const origin = "https://claude.ai";

function encodeSegment(value, field) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new RecoveryError(`Claude endpoint ${field} is invalid`, {
      status: "needsInput",
      code: "CLAUDE_ENDPOINT_INPUT_INVALID",
      diagnostics: { field },
    });
  }
  try {
    return encodeURIComponent(value);
  } catch (error) {
    throw new RecoveryError(`Claude endpoint ${field} is invalid`, {
      status: "needsInput",
      code: "CLAUDE_ENDPOINT_INPUT_INVALID",
      diagnostics: { field },
      cause: error,
    });
  }
}

export function organizationsEndpoint() {
  return `${origin}/api/organizations`;
}

function organizationBase(organizationId) {
  return `${origin}/api/organizations/${encodeSegment(organizationId, "organizationId")}`;
}

export function organizationEndpoint(organizationId) {
  return organizationBase(organizationId);
}

export function projectEndpoint(organizationId, projectId) {
  return `${organizationBase(organizationId)}/projects/${encodeSegment(projectId, "projectId")}`;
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
  const limit = options.limit ?? 1000;
  const offset = options.offset ?? 0;
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    !Number.isInteger(offset) ||
    offset < 0
  ) {
    throw new RecoveryError("Claude endpoint pagination is invalid", {
      status: "needsInput",
      code: "CLAUDE_ENDPOINT_INPUT_INVALID",
      diagnostics: { field: "pagination" },
    });
  }
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("offset", String(offset));
  return url.toString();
}

export function outputDownloadEndpoint(
  organizationId,
  conversationId,
  remotePath,
) {
  const url = new URL(
    `${organizationBase(organizationId)}/conversations/${encodeSegment(conversationId, "conversationId")}/wiggle/download-file`,
  );
  if (
    typeof remotePath !== "string" ||
    remotePath.length === 0 ||
    /[\u0000-\u001f\u007f]/.test(remotePath)
  ) {
    throw new RecoveryError("Claude output path is invalid", {
      status: "needsInput",
      code: "CLAUDE_ENDPOINT_INPUT_INVALID",
      diagnostics: { field: "remotePath" },
    });
  }
  url.searchParams.set("path", remotePath);
  return url.toString();
}
