import { RecoveryError } from "../core/errors.mjs";

export const AUTH_PROVIDER_STATES = Object.freeze([
  "available",
  "needsAuthorization",
  "authenticated",
  "unauthenticated",
  "experimental",
  "unsupported",
]);

export class AuthProvider {
  constructor(descriptor) {
    if (new.target === AuthProvider) {
      throw new TypeError("AuthProvider is an interface");
    }
    if (!descriptor?.id || !descriptor?.kind) {
      throw new TypeError("AuthProvider requires id and kind");
    }
    assertProviderState(descriptor.state);
    this.descriptor = Object.freeze({ ...descriptor });
  }

  describe() {
    return this.descriptor;
  }

  async authorize() {
    throw new RecoveryError("AuthProvider.authorize() is not implemented", {
      status: "unsupported",
      code: "AUTH_PROVIDER_UNSUPPORTED",
    });
  }
}

export function assertProviderState(state) {
  if (!AUTH_PROVIDER_STATES.includes(state)) {
    throw new TypeError(`Unknown AuthProvider state: ${state}`);
  }
  return state;
}
