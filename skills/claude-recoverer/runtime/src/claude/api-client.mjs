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
      {
        referer: this.projectReferer(projectId),
        phase: "project-context",
        resourceType: "project-metadata",
      },
    );
  }

  async projectDocs(projectId) {
    const value = await this.session.requestJson(
      projectDocsEndpoint(this.organizationId, projectId),
      {
        referer: this.projectReferer(projectId),
        phase: "project-context",
        resourceType: "project-documents",
      },
    );
    return rowsFrom(value, ["data", "docs"], "Project documents");
  }

  async projectFiles(projectId) {
    const value = await this.session.requestJson(
      projectFilesEndpoint(this.organizationId, projectId),
      {
        referer: this.projectReferer(projectId),
        phase: "project-context",
        resourceType: "project-files",
      },
    );
    return rowsFrom(value, ["data", "files"], "Project files");
  }

  async projectConversations(projectId) {
    return (await this.projectConversationsResult(projectId)).rows;
  }

  async projectConversationsResult(projectId) {
    const result = await this.session.requestJsonResult(
      projectConversationsEndpoint(this.organizationId, projectId),
      {
        referer: this.projectReferer(projectId),
        phase: "membership",
        resourceType: "project-conversations",
      },
    );
    return {
      rows: rowsFrom(
        result.value,
        ["data", "conversations"],
        "Project conversations",
      ),
      attempts: result.attempts,
      httpStatus: result.status,
    };
  }

  async activeConversations() {
    return (await this.activeConversationsResult()).rows;
  }

  async activeConversationsResult() {
    const result = await this.session.requestJsonResult(
      activeConversationsEndpoint(this.organizationId),
      {
        referer: "https://claude.ai/",
        phase: "membership",
        resourceType: "active-conversations",
      },
    );
    return {
      rows: rowsFrom(
        result.value,
        ["data", "conversations"],
        "active conversations",
      ),
      attempts: result.attempts,
      httpStatus: result.status,
    };
  }
}
