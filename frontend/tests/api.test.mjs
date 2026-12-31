import test from "node:test";
import assert from "node:assert/strict";

import {
  ApiError,
  DEFAULT_API_BASE_URL,
  apiDownload,
  apiFetch,
  apiFetchWithMeta,
  buildApiUrl,
  getClientTimezoneParams,
  isAbortError,
  normalizeBaseUrl,
  resetWarmUpState,
  warmUpBackend,
} from "../src/lib/api.ts";

function installMockWindow(token = null) {
  const storage = new Map();
  if (token !== null) {
    storage.set("token", token);
  }
  const localStorageMock = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, val) => storage.set(key, String(val)),
    removeItem: (key) => storage.delete(key),
  };
  globalThis.window = { localStorage: localStorageMock };
  globalThis.localStorage = localStorageMock;
}

function cleanupMocks(originalFetch, originalEnv) {
  globalThis.fetch = originalFetch;
  if (originalEnv === undefined) {
    delete process.env.NEXT_PUBLIC_API_URL;
  } else {
    process.env.NEXT_PUBLIC_API_URL = originalEnv;
  }
  delete globalThis.window;
  delete globalThis.localStorage;
  resetWarmUpState();
}

test("normalizeBaseUrl and buildApiUrl handle trailing/leading slashes and defaults", () => {
  assert.equal(normalizeBaseUrl(undefined), DEFAULT_API_BASE_URL);
  assert.equal(normalizeBaseUrl("   "), DEFAULT_API_BASE_URL);
  assert.equal(
    normalizeBaseUrl("  https://api.example.com/// "),
    "https://api.example.com"
  );

  assert.equal(
    buildApiUrl("/api/auth/login", "https://api.example.com/"),
    "https://api.example.com/api/auth/login"
  );
  assert.equal(
    buildApiUrl("api/auth/login", "https://api.example.com///"),
    "https://api.example.com/api/auth/login"
  );
  assert.equal(
    buildApiUrl("///health?warmup=1", "https://api.example.com/"),
    "https://api.example.com/health?warmup=1"
  );
});

test("headers: GET omits Content-Type, JSON POST sets it, public paths & skipAuth omit Authorization", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com/";
  installMockWindow("stale-jwt-token");

  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    // Protected GET: attaches Authorization, omits Content-Type
    await apiFetch("/api/entries", { retryBaseDelayMs: 0 });
    assert.equal(calls[0].url, "https://backend.example.com/api/entries");
    const getHeaders = new Headers(calls[0].init?.headers);
    assert.equal(getHeaders.get("Authorization"), "Bearer stale-jwt-token");
    assert.equal(getHeaders.has("Content-Type"), false);

    // Public login POST: attaches Content-Type, omits stale Authorization even without skipAuth
    await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "a@b.com", password: "secret" }),
    });
    const loginHeaders = new Headers(calls[1].init?.headers);
    assert.equal(loginHeaders.get("Content-Type"), "application/json");
    assert.equal(loginHeaders.has("Authorization"), false);

    // FormData POST: does NOT force application/json
    const fd = new FormData();
    fd.append("field", "value");
    await apiFetch("/api/upload", { method: "POST", body: fd, skipAuth: true });
    const fdHeaders = new Headers(calls[2].init?.headers);
    assert.equal(fdHeaders.has("Content-Type"), false);
    assert.equal(fdHeaders.has("Authorization"), false);
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});

test("ApiError preserves status/flags and NEVER retries 401 or 422", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com";
  installMockWindow("expired-token");

  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ detail: "Invalid email or password." }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    await assert.rejects(
      () =>
        apiFetch("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ email: "a@b.com", password: "wrong" }),
          skipAuth: true,
          retry: true,
          maxAttempts: 3,
          retryBaseDelayMs: 0,
        }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 401);
        assert.equal(err.isNetworkError, false);
        assert.equal(err.isTimeout, false);
        assert.equal(err.message, "Invalid email or password.");
        return true;
      }
    );
    assert.equal(fetchCount, 1);

    // Pydantic 422 array detail
    fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount += 1;
      return new Response(
        JSON.stringify({
          detail: [{ msg: "Invalid email address" }, { msg: "Password is too short" }],
        }),
        { status: 422, headers: { "Content-Type": "application/json" } }
      );
    };
    await assert.rejects(
      () => apiFetch("/api/entries", { retryBaseDelayMs: 0 }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 422);
        assert.equal(err.message, "Invalid email address, Password is too short");
        return true;
      }
    );
    assert.equal(fetchCount, 1);
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});

test("retries transient network error and 503 with onRetry callback, then succeeds", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com";

  let attemptCount = 0;
  const retryEvents = [];

  globalThis.fetch = async () => {
    attemptCount += 1;
    if (attemptCount === 1) {
      throw new TypeError("Failed to fetch");
    }
    if (attemptCount === 2) {
      return new Response(JSON.stringify({ detail: "Database waking up" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({ access_token: "fresh-jwt", token_type: "bearer" }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  try {
    const data = await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "a@b.com", password: "secret" }),
      skipAuth: true,
      retry: true,
      maxAttempts: 3,
      retryBaseDelayMs: 1,
      onRetry: (attempt, maxAttempts) => {
        retryEvents.push([attempt, maxAttempts]);
      },
    });

    assert.deepEqual(data, { access_token: "fresh-jwt", token_type: "bearer" });
    assert.equal(attemptCount, 3);
    assert.deepEqual(retryEvents, [
      [2, 3],
      [3, 3],
    ]);
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});

test("exhausted network errors return friendly English ApiError (not raw 'Failed to fetch')", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com";

  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new TypeError("Failed to fetch");
  };

  try {
    await assert.rejects(
      () =>
        apiFetch("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ email: "a@b.com", password: "secret" }),
          skipAuth: true,
          retry: true,
          maxAttempts: 3,
          retryBaseDelayMs: 0,
        }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.isNetworkError, true);
        assert.equal(err.isTimeout, false);
        assert.equal(err.status, undefined);
        assert.doesNotMatch(err.message, /Failed to fetch/i);
        assert.match(err.message, /Unable to reach the server|offline/i);
        return true;
      }
    );
    assert.equal(fetchCount, 3);
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});

test("non-idempotent POST does NOT retry by default", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com";

  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ detail: "Unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    await assert.rejects(
      () =>
        apiFetch("/api/auth/register", {
          method: "POST",
          body: JSON.stringify({
            username: "u",
            email: "a@b.com",
            password: "secret",
          }),
          skipAuth: true,
        }),
      (err) => err instanceof ApiError && err.status === 503
    );
    assert.equal(fetchCount, 1);
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});

test("per-attempt timeout retries when retryable and throws English timeout ApiError; caller abort is never retried or marked as timeout", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com";

  let timeoutAttempts = 0;
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      timeoutAttempts += 1;
      init?.signal?.addEventListener(
        "abort",
        () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        },
        { once: true }
      );
    });

  try {
    // 1. Timeout triggers retry and reports isTimeout: true with English copy
    await assert.rejects(
      () =>
        apiFetch("/api/entries", {
          timeoutMs: 25,
          maxAttempts: 2,
          retryBaseDelayMs: 0,
        }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.isTimeout, true);
        assert.equal(err.isNetworkError, false);
        assert.match(err.message, /timed out/i);
        return true;
      }
    );
    assert.equal(timeoutAttempts, 2);

    // 2. Caller abort is NOT retried and NOT misreported as timeout
    let callerAbortAttempts = 0;
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        callerAbortAttempts += 1;
        init?.signal?.addEventListener(
          "abort",
          () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          },
          { once: true }
        );
      });

    const callerController = new AbortController();
    setTimeout(() => callerController.abort(), 15);

    await assert.rejects(
      () =>
        apiFetch("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ email: "a@b.com", password: "secret" }),
          retry: true,
          maxAttempts: 3,
          timeoutMs: 5_000,
          signal: callerController.signal,
        }),
      (err) => {
        assert.equal(err instanceof ApiError, false);
        assert.equal(isAbortError(err), true);
        return true;
      }
    );
    assert.equal(callerAbortAttempts, 1);
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});

test("apiFetchWithMeta returns data, headers (including X-Total-Count), and status", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com";
  installMockWindow("valid-jwt");

  globalThis.fetch = async () =>
    new Response(JSON.stringify([{ id: "1", content: "Hello" }]), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "X-Total-Count": "42",
      },
    });

  try {
    const result = await apiFetchWithMeta("/api/entries?page=1&limit=10");
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("X-Total-Count"), "42");
    assert.deepEqual(result.data, [{ id: "1", content: "Hello" }]);
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});

test("empty bodies on 204 and empty 200 responses resolve cleanly as undefined, while invalid JSON throws English ApiError", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com";

  try {
    // 204 No Content
    globalThis.fetch = async () => new Response(null, { status: 204 });
    const res204 = await apiFetchWithMeta("/api/entries/123", { method: "DELETE" });
    assert.equal(res204.status, 204);
    assert.equal(res204.data, undefined);

    // Empty 200 with explicit Content-Length: 0
    globalThis.fetch = async () =>
      new Response("", {
        status: 200,
        headers: { "Content-Length": "0" },
      });
    const resEmptyLen = await apiFetch("/api/empty-len");
    assert.equal(resEmptyLen, undefined);

    // Empty 200 with whitespace-only body and no Content-Length header
    globalThis.fetch = async () => new Response("   \n ", { status: 200 });
    const resEmptyText = await apiFetch("/api/empty-text");
    assert.equal(resEmptyText, undefined);

    // Invalid non-empty JSON throws English ApiError
    globalThis.fetch = async () =>
      new Response("<html>not json</html>", { status: 200 });
    await assert.rejects(
      () => apiFetch("/api/bad-json"),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 200);
        assert.match(err.message, /invalid response format/i);
        return true;
      }
    );
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});

test("apiDownload sends Authorization, returns Blob, and throws ApiError on 401", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com";
  installMockWindow("download-jwt");

  const seenAuth = [];
  globalThis.fetch = async (_url, init) => {
    seenAuth.push(new Headers(init?.headers).get("Authorization"));
    return new Response("# My Journal\n", {
      status: 200,
      headers: {
        "Content-Type": "text/markdown",
        "Content-Disposition": 'attachment; filename="journal.md"',
      },
    });
  };

  try {
    const blob = await apiDownload("/api/entries/export?format=markdown", "fallback.md");
    assert.equal(seenAuth[0], "Bearer download-jwt");
    assert.ok(blob instanceof Blob);
    assert.equal(await blob.text(), "# My Journal\n");

    // 401 error propagates as ApiError
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: "Not authenticated" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    await assert.rejects(
      () => apiDownload("/api/entries/export?format=json", "journal.json"),
      (err) => err instanceof ApiError && err.status === 401 && err.message === "Not authenticated"
    );
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});

test("getClientTimezoneParams returns non-empty tz string and numeric tz_offset matching -getTimezoneOffset()", () => {
  const params = getClientTimezoneParams();
  assert.equal(typeof params.tz, "string");
  assert.ok(params.tz.length > 0);
  assert.equal(typeof params.tz_offset, "number");
  assert.ok(Number.isFinite(params.tz_offset));

  const expectedOffset = -new Date().getTimezoneOffset();
  assert.equal(params.tz_offset, expectedOffset === 0 ? 0 : expectedOffset);
});

test("warmUpBackend sends CORS-simple GET /health?warmup=1, deduplicates in-flight, respects cooldown, and swallows errors", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com/";
  installMockWindow("should-not-be-sent");
  resetWarmUpState();

  const calls = [];
  let resolveFirstFetch;

  globalThis.fetch = (url, init) => {
    calls.push({ url, init });
    return new Promise((resolve) => {
      resolveFirstFetch = () =>
        resolve(
          new Response(JSON.stringify({ status: "ok", db: "ready" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
    });
  };

  try {
    // Concurrent calls deduplicate to 1 in-flight fetch
    const p1 = warmUpBackend({ cooldownMs: 60_000 });
    const p2 = warmUpBackend({ cooldownMs: 60_000 });
    assert.equal(p1, p2);
    assert.equal(calls.length, 1);

    // Verify pure CORS-simple request
    assert.equal(calls[0].url, "https://backend.example.com/health?warmup=1");
    assert.equal(calls[0].init?.method, "GET");
    assert.equal(calls[0].init?.headers, undefined);

    resolveFirstFetch();
    assert.equal(await p1, true);
    assert.equal(await p2, true);

    // Cooldown skips subsequent fetch
    assert.equal(await warmUpBackend({ cooldownMs: 60_000 }), true);
    assert.equal(calls.length, 1);

    // Failure is swallowed silently and returns false
    resetWarmUpState();
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    assert.equal(await warmUpBackend(), false);
  } finally {
    cleanupMocks(originalFetch, originalEnv);
  }
});
