const RETRYABLE_TRANSPORT_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "SOCKET_PREMATURELY_CLOSED",
]);

export class RequestTransportError extends Error {
  constructor(options) {
    super("Request transport failed", { cause: options.cause });
    this.name = "RequestTransportError";
    this.causeCode = options.causeCode;
    this.attempts = options.attempts;
  }
}

function nestedCauses(error) {
  const causes = [];
  const seen = new Set();
  let current = error;
  while (current && (typeof current === "object" || typeof current === "function")) {
    if (seen.has(current)) break;
    seen.add(current);
    causes.push(current);
    current = current.cause;
  }
  return causes;
}

export function transportCauseCode(error) {
  for (const cause of nestedCauses(error)) {
    const code = typeof cause.code === "string" ? cause.code.toUpperCase() : "";
    if (RETRYABLE_TRANSPORT_CODES.has(code)) return code;
    if (cause.name === "TimeoutError") return "ETIMEDOUT";
    if (/socket prematurely closed/i.test(String(cause.message ?? ""))) {
      return "SOCKET_PREMATURELY_CLOSED";
    }
  }
  return "UNKNOWN_TRANSPORT_ERROR";
}

function defaultSleep(milliseconds) {
  return new Promise((accept) => setTimeout(accept, milliseconds));
}

function retryDelay(attempt, random) {
  const base = attempt === 1 ? 1500 : 3000;
  return Math.round(base * (0.8 + (random() * 0.4)));
}

export async function runRequestWithRetry(options) {
  const method = String(options.method ?? "GET").toUpperCase();
  const maxAttempts = Math.max(1, Math.min(options.maxAttempts ?? 3, 3));
  const totalTimeoutMs = Math.max(1, options.totalTimeoutMs ?? 30000);
  const perAttemptTimeoutMs = Math.max(
    1,
    Math.min(options.perAttemptTimeoutMs ?? 10000, totalTimeoutMs),
  );
  const clock = options.clock ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const startedAt = clock();
  let attempts = 0;
  let lastError = null;
  let lastCauseCode = "UNKNOWN_TRANSPORT_ERROR";

  while (attempts < maxAttempts) {
    const remaining = totalTimeoutMs - (clock() - startedAt);
    if (remaining <= 0) break;
    attempts += 1;
    try {
      const value = await options.operation({
        attempt: attempts,
        timeoutMs: Math.max(1, Math.min(perAttemptTimeoutMs, remaining)),
      });
      return { value, attempts };
    } catch (error) {
      lastError = error;
      lastCauseCode = transportCauseCode(error);
      const retryable =
        ["GET", "HEAD"].includes(method) &&
        RETRYABLE_TRANSPORT_CODES.has(lastCauseCode);
      if (!retryable || attempts >= maxAttempts) break;
      const delayMs = retryDelay(attempts, random);
      const afterAttemptRemaining = totalTimeoutMs - (clock() - startedAt);
      if (afterAttemptRemaining <= delayMs) break;
      await sleep(delayMs);
    }
  }

  throw new RequestTransportError({
    cause: lastError,
    causeCode: lastCauseCode,
    attempts,
  });
}
