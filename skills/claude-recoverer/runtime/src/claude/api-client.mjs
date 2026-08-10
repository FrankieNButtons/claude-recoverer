import {
  activeConversationsEndpoint,
  projectConversationsEndpoint,
  projectDocsEndpoint,
  projectEndpoint,
  projectFilesEndpoint,
} from "./endpoints.mjs";
import { RecoveryError } from "../core/errors.mjs";

function rowsFrom(value, keys, resource) {
  if (Array.isArray(value)) return value;
  for (const key of keys) {
    if (Array.isArray(value?.[key])) return value[key];
  }
  throw new RecoveryError(`Claude returned an unsupported ${resource} shape`, {
    status: "unsupported",
    code: "CLAUDE_API_SHAPE_UNSUPPORTED",
    diagnostics: {
      resource,
      topLevelKeys:
        value && typeof value === "object" ? Object.keys(value) : [],
    },
  });
}

export class ClaudeApiClient {
  constructor(session, organizationId) {
    this.session = session;
    this.organizationId = organizationId;
  }

  projectReferer(projectId) {
    return `https://claude.ai/project/${encodeURIComponent(projectId)}`;
  }

  async project(projectId) {
    return this.session.requestJson(
      projectEndpoint(this.organizationId, projectId),
      { referer: this.projectReferer(projectId) },
    );
  }

  async projectDocs(projectId) {
    const value = await this.session.requestJson(
      projectDocsEndpoint(this.organizationId, projectId),
      { referer: this.projectReferer(projectId) },
    );
    return rowsFrom(value, ["data", "docs"], "Project documents");
  }

  async projectFiles(projectId) {
    const value = await this.session.requestJson(
      projectFilesEndpoint(this.organizationId, projectId),
      { referer: this.projectReferer(projectId) },
    );
    return rowsFrom(value, ["data", "files"], "Project files");
  }

  async projectConversations(projectId) {
    const value = await this.session.requestJson(
      projectConversationsEndpoint(this.organizationId, projectId),
      { referer: this.projectReferer(projectId) },
    );
    return rowsFrom(value, ["data", "conversations"], "Project conversations");
  }

  async activeConversations() {
    const value = await this.session.requestJson(
      activeConversationsEndpoint(this.organizationId),
      { referer: "https://claude.ai/" },
    );
    return rowsFrom(value, ["data", "conversations"], "active conversations");
  }
}
