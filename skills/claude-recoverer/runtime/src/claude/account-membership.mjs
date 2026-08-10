import { runSettledPool } from "../core/async-pool.mjs";
import { RecoveryError, safeErrorResult } from "../core/errors.mjs";
import { ClaudeApiClient } from "./api-client.mjs";

function normalizeConversation(item, projectId = null) {
  return {
    uuid: item.uuid ?? item.id ?? null,
    name: item.name ?? item.title ?? null,
    ...(projectId
      ? { project_uuid: item.project_uuid ?? item.projectUuid ?? projectId }
      : {}),
    created_at: item.created_at ?? item.createdAt ?? null,
    updated_at: item.updated_at ?? item.updatedAt ?? null,
  };
}

function failureFields(error) {
  const safe = safeErrorResult(error);
  return {
    status: "failed",
    attempts: safe.attempts ?? safe.diagnostics?.attempts ?? (safe.httpStatus ? 1 : 0),
    httpStatus: safe.httpStatus ?? null,
    errorCode: safe.code,
    causeCode: safe.causeCode ?? safe.diagnostics?.causeCode ?? null,
  };
}

export async function readAccountMembership(options) {
  const policy = options.policy ?? "strict";
  const projects = options.projects ?? [];
  if (policy === "offline") {
    return {
      policy,
      membershipStatus: "offline",
      membershipComplete: false,
      projects: projects.map((project) => ({
        projectId: project.uuid,
        projectName: project.name,
        status: "offline",
        attempts: 0,
        httpStatus: null,
        errorCode: null,
        causeCode: null,
        rows: [],
      })),
      activeConversations: {
        status: "offline",
        attempts: 0,
        httpStatus: null,
        errorCode: null,
        causeCode: null,
        rows: [],
      },
      failures: [],
    };
  }

  const api = options.api ?? new ClaudeApiClient(
    options.session,
    options.organizationId,
  );
  const settled = await runSettledPool(
    projects,
    options.concurrency ?? 2,
    async (project) => {
      const response = await api.projectConversationsResult(project.uuid);
      return {
        projectId: project.uuid,
        projectName: project.name,
        status: "success",
        attempts: response.attempts,
        httpStatus: response.httpStatus,
        errorCode: null,
        causeCode: null,
        rows: response.rows.map((item) => normalizeConversation(item, project.uuid)),
      };
    },
  );
  const projectResults = settled.map((result, index) =>
    result.status === "fulfilled"
      ? result.value
      : {
          projectId: projects[index].uuid,
          projectName: projects[index].name,
          ...failureFields(result.reason),
          rows: [],
        },
  );

  let activeConversations = {
    status: "not-requested",
    attempts: 0,
    httpStatus: null,
    errorCode: null,
    causeCode: null,
    rows: [],
  };
  if (options.includeActiveConversations !== false) {
    try {
      const response = await api.activeConversationsResult();
      activeConversations = {
        status: "success",
        attempts: response.attempts,
        httpStatus: response.httpStatus,
        errorCode: null,
        causeCode: null,
        rows: response.rows.map((item) => normalizeConversation(item)),
      };
    } catch (error) {
      activeConversations = {
        ...failureFields(error),
        rows: [],
      };
    }
  }

  const failures = [
    ...projectResults.filter((project) => project.status === "failed"),
    ...(activeConversations.status === "failed"
      ? [{
          projectId: null,
          projectName: null,
          resourceType: "active-conversations",
          ...activeConversations,
        }]
      : []),
  ].map(({ rows, ...failure }) => failure);
  const membershipComplete = failures.length === 0;
  const result = {
    policy,
    membershipStatus: membershipComplete ? "complete" : "partial",
    membershipComplete,
    projects: projectResults,
    activeConversations,
    failures,
  };
  if (policy === "strict" && !membershipComplete) {
    throw new RecoveryError("Project membership is incomplete", {
      status: "incomplete",
      code: "PROJECT_MEMBERSHIP_INCOMPLETE",
      diagnostics: {
        membershipStatus: result.membershipStatus,
        failures,
      },
    });
  }
  return result;
}
