import assert from "node:assert/strict";
import { test } from "node:test";
import { createClaudeSession } from "../../src/auth/claude-session.mjs";
import { safeErrorResult } from "../../src/core/errors.mjs";
import { runRequestWithRetry } from "../../src/core/request-retry.mjs";

function syntheticSession(fetch, clockState = { now: 0 }) {
  return createClaudeSession({
    cookies: [{ name: "synthetic", value: "private" }],
    userAgent: "SyntheticTest/1",
    provider: { id: "synthetic", kind: "synthetic", state: "authenticated" },
    fetch,
    retryPolicy: {
      clock: () => clockState.now,
      sleep: async (milliseconds) => {
        clockState.now += milliseconds;
      },
      random: () => 0.5,
    },
  });
}

function transportError(code, message = "Synthetic transport failure") {
  const cause = new Error(message);
  cause.code = code;
  return new TypeError("Synthetic fetch wrapper", { cause });
}

test("GET retries ECONNRESET once and returns the successful attempt count", async () => {
  let calls = 0;
  const session = syntheticSession(async () => {
    calls += 1;
    if (calls === 1) throw transportError("ECONNRESET");
    return new Response("ok", { status: 200 });
  });
  try {
    const result = await session.requestBytes("https://claude.ai/api/synthetic");
    assert.equal(calls, 2);
    assert.equal(result.attempts, 2);
    assert.equal(result.bytes.toString(), "ok");
  } finally {
    await session.close();
  }
});

test("response body socket closure is normalized and retried", async () => {
  let calls = 0;
  const session = syntheticSession(async () => {
    calls += 1;
    if (calls === 1) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        url: "https://claude.ai/api/synthetic",
        async arrayBuffer() {
          throw new Error("socket prematurely closed");
        },
      };
    }
    return new Response("complete", { status: 200 });
  });
  try {
    const result = await session.requestBytes("https://claude.ai/api/synthetic");
    assert.equal(result.attempts, 2);
    assert.equal(result.bytes.toString(), "complete");
  } finally {
    await session.close();
  }
});

test("nested retryable causes stop after three total attempts", async () => {
  let calls = 0;
  const session = syntheticSession(async () => {
    calls += 1;
    throw new Error("outer", {
      cause: new Error("middle", {
        cause: transportError("UND_ERR_SOCKET"),
      }),
    });
  });
  try {
    await assert.rejects(
      session.requestBytes("https://claude.ai/api/synthetic"),
      (error) => {
        const safe = safeErrorResult(error);
        assert.equal(safe.code, "CLAUDE_REQUEST_FAILED");
        assert.equal(safe.causeCode, "UND_ERR_SOCKET");
        assert.equal(safe.diagnostics.attempts, 3);
        assert.equal(safe.diagnostics.phase, "request");
        return true;
      },
    );
    assert.equal(calls, 3);
  } finally {
    await session.close();
  }
});

test("HTTP 403 and POST transport failures are never retried", async () => {
  let httpCalls = 0;
  const httpSession = syntheticSession(async () => {
    httpCalls += 1;
    return new Response("forbidden", { status: 403 });
  });
  try {
    await assert.rejects(
      httpSession.requestBytes("https://claude.ai/api/synthetic"),
      (error) => {
        const safe = safeErrorResult(error);
        assert.equal(safe.code, "CLAUDE_HTTP_ERROR");
        assert.equal(safe.httpStatus, 403);
        assert.equal(safe.diagnostics.attempts, 1);
        return true;
      },
    );
    assert.equal(httpCalls, 1);
  } finally {
    await httpSession.close();
  }

  let postCalls = 0;
  const postSession = syntheticSession(async () => {
    postCalls += 1;
    throw transportError("ECONNRESET");
  });
  try {
    await assert.rejects(
      postSession.requestBytes("https://claude.ai/api/synthetic", {
        method: "POST",
        body: "synthetic",
      }),
      (error) => safeErrorResult(error).diagnostics.attempts === 1,
    );
    assert.equal(postCalls, 1);
  } finally {
    await postSession.close();
  }
});

test("an HTTP error is reported without reading or retrying its response body", async () => {
  let calls = 0;
  let bodyReads = 0;
  const session = syntheticSession(async () => {
    calls += 1;
    return {
      ok: false,
      status: 404,
      headers: new Headers(),
      url: "https://claude.ai/api/synthetic",
      async arrayBuffer() {
        bodyReads += 1;
        throw new Error("socket prematurely closed");
      },
    };
  });
  try {
    await assert.rejects(
      session.requestBytes("https://claude.ai/api/synthetic"),
      (error) => error.code === "CLAUDE_HTTP_ERROR" && error.httpStatus === 404,
    );
    assert.equal(calls, 1);
    assert.equal(bodyReads, 0);
  } finally {
    await session.close();
  }
});

test("readiness is shared, cached per session, and retried within its budget", async () => {
  let firstCalls = 0;
  const first = syntheticSession(async () => {
    firstCalls += 1;
    if (firstCalls === 1) throw transportError("ETIMEDOUT");
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const second = syntheticSession(async () => new Response(JSON.stringify([]), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
  try {
    const [left, right] = await Promise.all([
      first.ensureReady(),
      first.ensureReady(),
    ]);
    assert.equal(left, right);
    assert.equal(left.attempts, 2);
    await first.verifyAccess();
    assert.equal(firstCalls, 2);
    assert.notEqual(await second.ensureReady(), left);
  } finally {
    await first.close();
    await second.close();
  }
});

test("unknown transport failures are not retried and reports contain no secrets", async () => {
  let calls = 0;
  const session = syntheticSession(async () => {
    calls += 1;
    throw new Error("Cookie: private Authorization: private");
  });
  try {
    let safe;
    try {
      await session.requestBytes("https://claude.ai/api/synthetic");
    } catch (error) {
      safe = safeErrorResult(error);
    }
    assert.equal(calls, 1);
    assert.equal(safe.causeCode, "UNKNOWN_TRANSPORT_ERROR");
    assert.doesNotMatch(JSON.stringify(safe), /private/);
  } finally {
    await session.close();
  }
});

test("retry does not start another attempt when the total budget cannot cover backoff", async () => {
  let calls = 0;
  await assert.rejects(
    runRequestWithRetry({
      method: "GET",
      totalTimeoutMs: 1000,
      perAttemptTimeoutMs: 10000,
      random: () => 0.5,
      operation: async ({ timeoutMs }) => {
        calls += 1;
        assert.equal(timeoutMs, 1000);
        throw transportError("ECONNRESET");
      },
    }),
    (error) => error.attempts === 1,
  );
  assert.equal(calls, 1);
});
