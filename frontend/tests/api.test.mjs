import test from "node:test";
import assert from "node:assert/strict";

import {
  ApiError,
  DEFAULT_API_BASE_URL,
  apiFetch,
  buildApiUrl,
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
    return new Response(JSON.stringify({ detail: "Email atau password salah." }), {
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
        assert.equal(err.message, "Email atau password salah.");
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
          detail: [{ msg: "Email tidak valid" }, { msg: "Password terlalu pendek" }],
        }),
        { status: 422, headers: { "Content-Type": "application/json" } }
      );
    };
    await assert.rejects(
      () => apiFetch("/api/entries", { retryBaseDelayMs: 0 }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 422);
        assert.equal(err.message, "Email tidak valid, Password terlalu pendek");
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

test("exhausted network errors return friendly Indonesian ApiError (not raw 'Failed to fetch')", async () => {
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

test("per-attempt timeout retries when retryable and throws timeout ApiError; caller abort is never retried or marked as timeout", async () => {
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
    // 1. Timeout triggers retry and reports isTimeout: true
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
