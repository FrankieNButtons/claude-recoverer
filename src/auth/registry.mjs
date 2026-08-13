import { CookieFileAuthProvider } from "./providers/cookie-file.mjs";
import { RemoteCdpAuthProvider } from "./providers/remote-cdp.mjs";
import {
  ChromiumProfileAuthProvider,
  discoverChromiumProfiles,
} from "./providers/chromium-profile.mjs";
import { RecoveryError } from "../core/errors.mjs";

function publicDescriptor(provider) {
  const descriptor = provider.describe();
  return {
    id: descriptor.id,
    kind: descriptor.kind,
    state: descriptor.state,
    ...(descriptor.browser ? { browser: descriptor.browser } : {}),
    ...(descriptor.profile ? { profile: descriptor.profile } : {}),
    capabilities: descriptor.capabilities ?? [],
    experimental: Boolean(descriptor.experimental),
  };
}

export async function discoverAuthProviders(options = {}) {
  const providers = await discoverChromiumProfiles(options);
  providers.push(new RemoteCdpAuthProvider());
  providers.push(new CookieFileAuthProvider());
  return {
    status: "ok",
    providers: providers.map(publicDescriptor),
  };
}

async function selectedProvider(options) {
  if (!options.providerId) {
    throw new RecoveryError("Authentication provider selection is required", {
      status: "needsAuthorization",
      code: "AUTH_PROVIDER_SELECTION_REQUIRED",
      diagnostics: {
        nextAction: "discover-auth-providers",
        required: ["providerId"],
      },
    });
  }
  if (options.providerId === "cookie-file") {
    return new CookieFileAuthProvider({
      path: options.cookieFile,
      deleteAfterUse: options.deleteCookieFileAfterUse,
      deleteCredentialAfterUse: options.deleteCredentialAfterUse,
    });
  }
  if (options.providerId === "remote-cdp") {
    return new RemoteCdpAuthProvider({ endpoint: options.cdpEndpoint });
  }
  if (options.providerId === "chromium-profile-custom") {
    if (
      !options.browserUserDataDir ||
      !options.browserExecutable ||
      !options.browserProfile
    ) {
      throw new RecoveryError(
        "Custom Chromium provider needs executable, user-data directory, and profile",
        {
          status: "needsInput",
          code: "BROWSER_PROFILE_INPUT_REQUIRED",
          diagnostics: {
            required: [
              "browserExecutable",
              "browserUserDataDir",
              "browserProfile",
            ],
          },
        },
      );
    }
    return new ChromiumProfileAuthProvider({
      definition: {
        id: "custom",
        name: "Custom Chromium",
        userDataDir: options.browserUserDataDir,
      },
      binary: options.browserExecutable,
      profile: options.browserProfile,
    });
  }
  const chromiumProviders = await discoverChromiumProfiles(options);
  const provider = chromiumProviders.find(
    (candidate) => candidate.describe().id === options.providerId,
  );
  if (!provider) {
    throw new RecoveryError("Selected browser profile is unavailable", {
      status: "unsupported",
      code: "AUTH_PROVIDER_UNAVAILABLE",
      diagnostics: { providerId: options.providerId },
    });
  }
  return provider;
}

export async function authorizeClaudeSession(options = {}) {
  const authorized = await openClaudeSession(options);
  const { session } = authorized;
  try {
    const verification = await session.verifyAccess({
      organizationId: options.organizationId,
      timeoutMs: options.timeoutMs,
    });
    return {
      ...authorized,
      provider: { ...authorized.provider, state: "authenticated" },
      verification,
    };
  } catch (error) {
    await session.close();
    throw error;
  }
}

export async function openClaudeSession(options = {}) {
  const provider = await selectedProvider(options);
  const session = await provider.authorize({
    timeoutMs: options.timeoutMs,
    userAgent: options.userAgent,
    userAgentBrowser: options.userAgentBrowser,
  });
  const providerDescriptor = publicDescriptor(provider);
  return {
    session,
    provider: {
      ...providerDescriptor,
      state: "available",
      ...(session.provider.browser
        ? { browser: session.provider.browser }
        : {}),
      ...(typeof session.provider.permissionsRestrictive === "boolean"
        ? {
            diagnostics: {
              permissionsRestrictive:
                session.provider.permissionsRestrictive,
              recommendation: session.provider.permissionsRestrictive
                ? null
                : "Restrict the Cookie file to the current user",
            },
          }
        : {}),
    },
  };
}

export function authProviderOptionsFromArgs(options) {
  return {
    providerId: options.authProvider,
    cookieFile: options.cookieFile,
    deleteCookieFileAfterUse: options.deleteCookieFileAfterUse,
    deleteCredentialAfterUse: options.deleteCredentialAfterUse,
    userAgent: options.userAgent,
    userAgentBrowser: options.userAgentBrowser,
    cdpEndpoint: options.cdpEndpoint,
    browserUserDataDir: options.edgeUserDataDir,
    browserExecutable: options.edgeBinary,
    browserProfile: options.edgeProfile,
    organizationId: options.organizationId,
    timeoutMs: options.timeoutMs,
  };
}

export { ChromiumProfileAuthProvider };
