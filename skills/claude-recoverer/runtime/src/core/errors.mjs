export const COMMAND_STATUSES = Object.freeze([
  "ok",
  "needsInput",
  "needsAuthorization",
  "unsupported",
  "incomplete",
  "failed",
  "cleanupIncomplete",
]);

export class RecoveryError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "RecoveryError";
    this.status = options.status ?? "failed";
    this.code = options.code ?? "RECOVERY_FAILED";
    this.diagnostics = options.diagnostics ?? {};
    this.httpStatus = options.httpStatus ?? null;
  }
}

export function sanitizeUrl(value) {
  try {
    const url = new URL(String(value));
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("not-http");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return String(value)
      .replace(/([?&](?:token|signature|sig|key|expires|policy)=[^\s&]+)/gi, "")
      .replace(/\b(Cookie|Authorization)\s*:\s*[^\r\n]+/gi, "$1: [redacted]")
      .replace(/sessionKey=[^;\s]+/gi, "sessionKey=[redacted]");
  }
}

export function safeErrorResult(error) {
  const recoveryError =
    error instanceof RecoveryError
      ? error
      : new RecoveryError(error?.message ?? String(error), { cause: error });
  return {
    status: recoveryError.status,
    code: recoveryError.code,
    message: sanitizeUrl(recoveryError.message),
    diagnostics: sanitizeDiagnostics(recoveryError.diagnostics),
    ...(recoveryError.httpStatus
      ? { httpStatus: recoveryError.httpStatus }
      : {}),
  };
}

export function sanitizeDiagnostics(value) {
  if (Array.isArray(value)) return value.map(sanitizeDiagnostics);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) =>
            !/(cookie|authorization|session|token|secret|signedUrl)/i.test(key),
        )
        .map(([key, item]) => [key, sanitizeDiagnostics(item)]),
    );
  }
  return typeof value === "string" ? sanitizeUrl(value) : value;
}
