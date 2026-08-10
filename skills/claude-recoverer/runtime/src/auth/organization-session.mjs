import {
  authorizeClaudeSession,
  openClaudeSession,
} from "./registry.mjs";
import { resolveOrganizationId } from "../claude/organization-resolver.mjs";

export async function authorizeOrganizationSession(options = {}) {
  const resolverOptions = options.resolver ?? {};
  const explicitOrganizationId = resolverOptions.explicitOrganizationId;
  const preliminaryOrganization = await resolveOrganizationId({
    explicitOrganizationId,
    exportPath: resolverOptions.exportPath,
    exportArchivePath: resolverOptions.exportArchivePath,
    allowMissing: true,
    deferSelection: true,
  });
  if (preliminaryOrganization) {
    const authorized = await authorizeClaudeSession({
      ...options.auth,
      organizationId: preliminaryOrganization.organizationId,
    });
    const organizationResolution = await resolveOrganizationId({
      ...resolverOptions,
      session: authorized.session,
      organizations: authorized.verification.organizations,
    });
    return { ...authorized, organizationResolution };
  }

  const opened = await openClaudeSession(options.auth);
  try {
    const organizationResolution = await resolveOrganizationId({
      ...resolverOptions,
      session: opened.session,
    });
    const verification = await opened.session.verifyAccess({
      organizationId: organizationResolution.organizationId,
      timeoutMs: options.auth?.timeoutMs,
    });
    return {
      ...opened,
      provider: { ...opened.provider, state: "authenticated" },
      verification,
      organizationResolution,
    };
  } catch (error) {
    await opened.session.close();
    throw error;
  }
}
