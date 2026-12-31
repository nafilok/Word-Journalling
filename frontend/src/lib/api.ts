export const DEFAULT_API_BASE_URL = "http://127.0.0.1:8000";

const ACCESS_TOKEN_STORAGE_KEY = "token";
const REFRESH_TOKEN_STORAGE_KEY = "refresh_token";
const DRAFT_STORAGE_KEY = "word_journaling_draft_v1";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 8_000;
const WARMUP_TIMEOUT_MS = 60_000;
const WARMUP_COOLDOWN_MS = 60_000;
const LOGOUT_TIMEOUT_MS = 5_000;

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const RETRYABLE_STATUS_CODES = new Set([408, 502, 503, 504]);
const PUBLIC_AUTH_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/refresh",
  "/api/auth/logout",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/health",
]);
const CREDENTIAL_AUTH_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/refresh",
  "/api/auth/logout",
  "/api/auth/change-password",
]);

export interface ApiErrorOptions {
  status?: number;
  isNetworkError?: boolean;
  isTimeout?: boolean;
  retryAfterSeconds?: number;
  cause?: unknown;
}

export class ApiError extends Error {
  readonly status?: number;
  readonly isNetworkError: boolean;
  readonly isTimeout: boolean;
  readonly retryAfterSeconds?: number;

  constructor(message: string, options: ApiErrorOptions = {}) {
    super(
      message,
      options.cause !== undefined ? { cause: options.cause } : undefined
    );
    this.name = "ApiError";
    this.status = options.status;
    this.isNetworkError = Boolean(options.isNetworkError);
    this.isTimeout = Boolean(options.isTimeout);
    this.retryAfterSeconds = options.retryAfterSeconds;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ApiFetchOptions extends RequestInit {
  skipAuth?: boolean;
  timeoutMs?: number;
  retry?: boolean;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  onRetry?: (attempt: number, maxAttempts: number) => void;
}

export interface ApiFetchResult<T> {
  data: T;
  headers: Headers;
  status: number;
}

export interface ClientTimezoneParams {
  tz: string;
  tz_offset: number;
}

export interface WarmUpOptions {
  timeoutMs?: number;
  cooldownMs?: number;
  force?: boolean;
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  return "name" in error && (error as { name?: unknown }).name === "AbortError";
}

export function normalizeBaseUrl(rawUrl?: string): string {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) {
    return DEFAULT_API_BASE_URL;
  }
  return trimmed.replace(/\/+$/, "") || DEFAULT_API_BASE_URL;
}

export function getApiBaseUrl(): string {
  return normalizeBaseUrl(process.env.NEXT_PUBLIC_API_URL);
}

export function buildApiUrl(endpoint: string, baseUrl?: string): string {
  const normalizedBase = normalizeBaseUrl(baseUrl ?? getApiBaseUrl());
  const cleanEndpoint = endpoint.trim().replace(/^\/+/, "");
  return `${normalizedBase}/${cleanEndpoint}`;
}

export function getClientTimezoneParams(): ClientTimezoneParams {
  let tz = "UTC";
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof resolved === "string" && resolved.trim().length > 0) {
      tz = resolved;
    }
  } catch {
    tz = "UTC";
  }

  const rawOffset = -new Date().getTimezoneOffset();
  const tz_offset = rawOffset === 0 ? 0 : rawOffset;
  return { tz, tz_offset };
}

function normalizeEndpointPath(endpoint: string): string {
  const withoutQuery = endpoint.trim().split("?")[0].split("#")[0];
  return `/${withoutQuery.replace(/^\/+/, "").replace(/\/+$/, "")}`;
}

function isPublicAuthPath(endpoint: string): boolean {
  return PUBLIC_AUTH_PATHS.has(normalizeEndpointPath(endpoint));
}

function shouldIncludeCredentials(endpoint: string): boolean {
  return CREDENTIAL_AUTH_PATHS.has(normalizeEndpointPath(endpoint));
}

function getStoredToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getStoredRefreshToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return localStorage.getItem(REFRESH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveAuthTokens(
  accessToken: string,
  refreshToken?: string | null
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    localStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, accessToken);
    if (typeof refreshToken === "string" && refreshToken.trim().length > 0) {
      localStorage.setItem(REFRESH_TOKEN_STORAGE_KEY, refreshToken);
    }
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function clearAuthTokens(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
    localStorage.removeItem(REFRESH_TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function shouldAttachJsonContentType(body: BodyInit | null | undefined): boolean {
  if (body === undefined || body === null) {
    return false;
  }
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    return false;
  }
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    return false;
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return false;
  }
  return true;
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function getCallerAbortError(
  callerSignal?: AbortSignal | null,
  fallbackError?: unknown
): Error {
  if (callerSignal?.reason instanceof Error) {
    return callerSignal.reason;
  }
  if (fallbackError instanceof Error && isAbortError(fallbackError)) {
    return fallbackError;
  }
  return createAbortError();
}

function computeBackoffDelay(attemptNumber: number, baseDelayMs: number): number {
  if (baseDelayMs <= 0) {
    return 0;
  }
  const exponential = Math.min(
    MAX_RETRY_DELAY_MS,
    baseDelayMs * Math.pow(2, attemptNumber - 1)
  );
  const jitterFactor = 0.75 + Math.random() * 0.5;
  return Math.round(exponential * jitterFactor);
}

function sleepWithSignal(
  ms: number,
  signal?: AbortSignal | null
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(getCallerAbortError(signal));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(getCallerAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return undefined;
  }
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.ceil(numeric);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diffSeconds = Math.ceil((dateMs - Date.now()) / 1_000);
    if (diffSeconds > 0) {
      return diffSeconds;
    }
  }
  return undefined;
}

function extractErrorMessage(
  errorData: unknown,
  status: number,
  retryAfterSeconds?: number
): string {
  let detailMessage: string | null = null;

  if (errorData && typeof errorData === "object" && "detail" in errorData) {
    const detail = (errorData as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim().length > 0) {
      detailMessage = detail.trim();
    } else if (Array.isArray(detail)) {
      const messages = detail
        .map((item) => {
          if (item && typeof item === "object" && "msg" in item) {
            const msg = (item as { msg: unknown }).msg;
            return typeof msg === "string" ? msg : null;
          }
          return typeof item === "string" ? item : null;
        })
        .filter((msg): msg is string => Boolean(msg));
      if (messages.length > 0) {
        detailMessage = messages.join(", ");
      }
    } else if (typeof detail === "object" && detail !== null) {
      detailMessage = JSON.stringify(detail);
    }
  }

  if (status === 429) {
    if (retryAfterSeconds !== undefined) {
      const unit = retryAfterSeconds === 1 ? "second" : "seconds";
      if (detailMessage && /\d+\s*second/i.test(detailMessage)) {
        return detailMessage;
      }
      if (detailMessage) {
        const cleaned = detailMessage.replace(/\.+$/, "");
        return `${cleaned}. Please wait ${retryAfterSeconds} ${unit} and try again.`;
      }
      return `Too many requests. Please wait ${retryAfterSeconds} ${unit} and try again.`;
    }
    return (
      detailMessage ?? "Too many requests. Please wait a moment and try again."
    );
  }

  if (detailMessage) {
    return detailMessage;
  }

  if (status === 502 || status === 503 || status === 504) {
    return "The server is waking up or temporarily unavailable. Please try again in a moment.";
  }
  if (status === 408) {
    return "The request to the server timed out. Please try again.";
  }
  if (status === 401) {
    return "Your session has expired. Please sign in again.";
  }
  if (status === 403) {
    return "You do not have permission to perform this action.";
  }
  if (status === 404) {
    return "The requested item could not be found.";
  }
  return "Something went wrong on the server. Please try again.";
}

function buildNetworkError(cause: unknown): ApiError {
  const isOffline =
    typeof navigator !== "undefined" && navigator.onLine === false;
  const message = isOffline
    ? "You appear to be offline. Please check your internet connection and try again."
    : "Unable to reach the server. It may be waking up or your connection may be unstable. Please try again in a moment.";

  return new ApiError(message, {
    isNetworkError: true,
    isTimeout: false,
    cause,
  });
}

function buildTimeoutError(cause: unknown): ApiError {
  return new ApiError(
    "The connection to the server timed out. The server may be waking up—please try again.",
    {
      isNetworkError: false,
      isTimeout: true,
      cause,
    }
  );
}

function parseFilenameFromContentDisposition(
  headerValue: string | null,
  fallbackFilename: string
): string {
  if (!headerValue) {
    return fallbackFilename;
  }

  const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(headerValue);
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim())
        .replace(/^["']|["']$/g, "")
        .replace(/[/\\]/g, "_");
      if (decoded.length > 0) {
        return decoded;
      }
    } catch {
      // Fall through to standard filename parsing
    }
  }

  const quotedMatch = /filename\s*=\s*"([^"]+)"/i.exec(headerValue);
  if (quotedMatch?.[1]) {
    const cleaned = quotedMatch[1].trim().replace(/[/\\]/g, "_");
    if (cleaned.length > 0) {
      return cleaned;
    }
  }

  const bareMatch = /filename\s*=\s*([^;\s]+)/i.exec(headerValue);
  if (bareMatch?.[1]) {
    const cleaned = bareMatch[1].trim().replace(/^["']|["']$/g, "").replace(/[/\\]/g, "_");
    if (cleaned.length > 0) {
      return cleaned;
    }
  }

  return fallbackFilename;
}

let refreshInFlight: Promise<string | null> | null = null;

async function refreshAccessToken(failedToken: string | null): Promise<string | null> {
  // If another concurrent request already rotated the token, reuse it immediately
  const latestStored = getStoredToken();
  if (failedToken && latestStored && latestStored !== failedToken) {
    return latestStored;
  }

  if (refreshInFlight) {
    return refreshInFlight;
  }

  const storedRefresh = getStoredRefreshToken();
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, DEFAULT_TIMEOUT_MS);

  const requestInit: RequestInit = {
    method: "POST",
    credentials: "include",
    signal: controller.signal,
  };

  if (storedRefresh) {
    requestInit.headers = { "Content-Type": "application/json" };
    requestInit.body = JSON.stringify({ refresh_token: storedRefresh });
  }

  refreshInFlight = fetch(buildApiUrl("/api/auth/refresh"), requestInit)
    .then(async (response) => {
      if (!response.ok) {
        clearAuthTokens();
        return null;
      }

      const data = (await response.json().catch(() => null)) as {
        access_token?: unknown;
        refresh_token?: unknown;
      } | null;

      if (
        !data ||
        typeof data.access_token !== "string" ||
        data.access_token.trim().length === 0
      ) {
        clearAuthTokens();
        return null;
      }

      const nextRefresh =
        typeof data.refresh_token === "string" ? data.refresh_token : undefined;
      saveAuthTokens(data.access_token, nextRefresh);
      return data.access_token;
    })
    .catch(() => {
      clearAuthTokens();
      return null;
    })
    .finally(() => {
      clearTimeout(timer);
      refreshInFlight = null;
    });

  return refreshInFlight;
}

export function resetAuthRefreshState(): void {
  refreshInFlight = null;
}

export async function logoutSession(): Promise<void> {
  const storedRefresh = getStoredRefreshToken();
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, LOGOUT_TIMEOUT_MS);

  try {
    const requestInit: RequestInit = {
      method: "POST",
      credentials: "include",
      signal: controller.signal,
    };
    if (storedRefresh) {
      requestInit.headers = { "Content-Type": "application/json" };
      requestInit.body = JSON.stringify({ refresh_token: storedRefresh });
    }
    const response = await fetch(buildApiUrl("/api/auth/logout"), requestInit);
    response.body?.cancel?.().catch(() => {});
  } catch {
    // Best-effort logout: swallow network/server errors and still clear local state
  } finally {
    clearTimeout(timer);
    clearAuthTokens();
    resetAuthRefreshState();
    if (typeof window !== "undefined") {
      try {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
  }
}

interface ParseContext {
  callerSignal?: AbortSignal | null;
  didTimeout: () => boolean;
}

async function requestWithRetry<R>(
  endpoint: string,
  options: ApiFetchOptions,
  parseResponse: (response: Response, ctx: ParseContext) => Promise<R>
): Promise<R> {
  const {
    skipAuth = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retry,
    maxAttempts,
    retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
    onRetry,
    signal: callerSignal,
    headers: optionHeaders,
    ...fetchOptions
  } = options;

  const headers = new Headers(optionHeaders);
  const callerProvidedAuth = headers.has("Authorization");

  if (
    shouldAttachJsonContentType(fetchOptions.body) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  let sentToken: string | null = null;
  const shouldAttachAuth =
    !skipAuth && !isPublicAuthPath(endpoint) && !callerProvidedAuth;

  if (shouldAttachAuth) {
    sentToken = getStoredToken();
    if (sentToken) {
      headers.set("Authorization", `Bearer ${sentToken}`);
    }
  }

  const credentials =
    fetchOptions.credentials ??
    (shouldIncludeCredentials(endpoint) ? "include" : undefined);

  const method = (fetchOptions.method ?? "GET").toUpperCase();
  const shouldRetry =
    retry !== undefined ? retry : IDEMPOTENT_METHODS.has(method);
  const totalAttempts = shouldRetry
    ? Math.max(1, maxAttempts ?? DEFAULT_RETRY_MAX_ATTEMPTS)
    : 1;

  const canAutoRefresh = shouldAttachAuth;
  let hasAttemptedRefresh = false;

  const url = buildApiUrl(endpoint);

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    if (callerSignal?.aborted) {
      throw getCallerAbortError(callerSignal);
    }

    const attemptController = new AbortController();
    let timedOut = false;

    const onCallerAbort = () => {
      attemptController.abort(callerSignal?.reason);
    };

    if (callerSignal) {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }

    const timer =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            attemptController.abort();
          }, timeoutMs)
        : null;

    let response: Response;
    try {
      const requestInit: RequestInit = {
        ...fetchOptions,
        signal: attemptController.signal,
      };
      if (credentials !== undefined) {
        requestInit.credentials = credentials;
      }
      if (Array.from(headers.keys()).length > 0) {
        requestInit.headers = headers;
      }

      response = await fetch(url, requestInit);
    } catch (err: unknown) {
      if (timer) clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);

      if (callerSignal?.aborted) {
        throw getCallerAbortError(callerSignal, err);
      }

      const canRetry = shouldRetry && attempt < totalAttempts;
      if (canRetry) {
        onRetry?.(attempt + 1, totalAttempts);
        await sleepWithSignal(
          computeBackoffDelay(attempt, retryBaseDelayMs),
          callerSignal
        );
        continue;
      }

      if (timedOut) {
        throw buildTimeoutError(err);
      }
      throw buildNetworkError(err);
    }

    try {
      if (!response.ok) {
        // Automatic single-flight token refresh & one-time replay on 401
        if (response.status === 401 && canAutoRefresh && !hasAttemptedRefresh) {
          hasAttemptedRefresh = true;
          const errorData = await response.json().catch(() => null);
          const originalErrorMessage = extractErrorMessage(errorData, 401);

          if (timer) clearTimeout(timer);
          callerSignal?.removeEventListener("abort", onCallerAbort);

          const refreshedToken = await refreshAccessToken(sentToken);
          if (callerSignal?.aborted) {
            throw getCallerAbortError(callerSignal);
          }

          if (refreshedToken) {
            sentToken = refreshedToken;
            headers.set("Authorization", `Bearer ${refreshedToken}`);
            attempt -= 1;
            continue;
          }

          throw new ApiError(originalErrorMessage, {
            status: 401,
            isNetworkError: false,
            isTimeout: false,
          });
        }

        const canRetry =
          shouldRetry &&
          RETRYABLE_STATUS_CODES.has(response.status) &&
          attempt < totalAttempts;

        if (canRetry) {
          response.body?.cancel?.().catch(() => {});
          if (timer) clearTimeout(timer);
          callerSignal?.removeEventListener("abort", onCallerAbort);

          onRetry?.(attempt + 1, totalAttempts);
          await sleepWithSignal(
            computeBackoffDelay(attempt, retryBaseDelayMs),
            callerSignal
          );
          continue;
        }

        const retryAfterSeconds =
          response.status === 429
            ? parseRetryAfterSeconds(response.headers.get("Retry-After"))
            : undefined;
        const errorData = await response.json().catch(() => null);
        const errorMessage = extractErrorMessage(
          errorData,
          response.status,
          retryAfterSeconds
        );
        throw new ApiError(errorMessage, {
          status: response.status,
          isNetworkError: false,
          isTimeout: response.status === 408,
          retryAfterSeconds,
        });
      }

      return await parseResponse(response, {
        callerSignal,
        didTimeout: () => timedOut,
      });
    } finally {
      if (timer) clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  }

  throw buildNetworkError(new Error("Request exhausted all retry attempts."));
}

export async function apiFetchWithMeta<T>(
  endpoint: string,
  options: ApiFetchOptions = {}
): Promise<ApiFetchResult<T>> {
  return requestWithRetry<ApiFetchResult<T>>(
    endpoint,
    options,
    async (response, ctx) => {
      if (response.status === 204 || response.status === 205) {
        return {
          data: undefined as T,
          headers: response.headers,
          status: response.status,
        };
      }

      const contentLength = response.headers.get("content-length");
      if (contentLength !== null && contentLength.trim() === "0") {
        response.body?.cancel?.().catch(() => {});
        return {
          data: undefined as T,
          headers: response.headers,
          status: response.status,
        };
      }

      let rawText: string;
      try {
        rawText = await response.text();
      } catch (readErr: unknown) {
        if (ctx.callerSignal?.aborted) {
          throw getCallerAbortError(ctx.callerSignal, readErr);
        }
        if (ctx.didTimeout()) {
          throw buildTimeoutError(readErr);
        }
        throw new ApiError("Received an invalid response format from the server.", {
          status: response.status,
          isNetworkError: false,
          isTimeout: false,
          cause: readErr,
        });
      }

      if (rawText.trim().length === 0) {
        return {
          data: undefined as T,
          headers: response.headers,
          status: response.status,
        };
      }

      try {
        return {
          data: JSON.parse(rawText) as T,
          headers: response.headers,
          status: response.status,
        };
      } catch (parseErr: unknown) {
        throw new ApiError("Received an invalid response format from the server.", {
          status: response.status,
          isNetworkError: false,
          isTimeout: false,
          cause: parseErr,
        });
      }
    }
  );
}

export async function apiFetch<T>(
  endpoint: string,
  options: ApiFetchOptions = {}
): Promise<T> {
  const result = await apiFetchWithMeta<T>(endpoint, options);
  return result.data;
}

export async function apiDownload(
  endpoint: string,
  fallbackFilename: string,
  options: ApiFetchOptions = {}
): Promise<Blob> {
  const { blob, filename } = await requestWithRetry<{
    blob: Blob;
    filename: string;
  }>(endpoint, options, async (response, ctx) => {
    let blob: Blob;
    try {
      blob = await response.blob();
    } catch (readErr: unknown) {
      if (ctx.callerSignal?.aborted) {
        throw getCallerAbortError(ctx.callerSignal, readErr);
      }
      if (ctx.didTimeout()) {
        throw buildTimeoutError(readErr);
      }
      throw new ApiError("Failed to download the requested file.", {
        status: response.status,
        isNetworkError: false,
        isTimeout: false,
        cause: readErr,
      });
    }

    const filename = parseFilenameFromContentDisposition(
      response.headers.get("Content-Disposition"),
      fallbackFilename
    );
    return { blob, filename };
  });

  if (
    typeof window !== "undefined" &&
    typeof document !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  ) {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
    } finally {
      setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
      }, 1_000);
    }
  }

  return blob;
}

let warmupInFlight: Promise<boolean> | null = null;
let lastWarmupAt = 0;

export function warmUpBackend(options: WarmUpOptions = {}): Promise<boolean> {
  const {
    timeoutMs = WARMUP_TIMEOUT_MS,
    cooldownMs = WARMUP_COOLDOWN_MS,
    force = false,
  } = options;

  if (warmupInFlight) {
    return warmupInFlight;
  }

  const now = Date.now();
  if (!force && lastWarmupAt > 0 && now - lastWarmupAt < cooldownMs) {
    return Promise.resolve(true);
  }

  const controller = new AbortController();
  const timer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          controller.abort();
        }, timeoutMs)
      : null;

  // CORS-simple GET: no Content-Type, no Authorization, no custom headers
  warmupInFlight = fetch(buildApiUrl("/health?warmup=1"), {
    method: "GET",
    signal: controller.signal,
  })
    .then((response) => {
      response.body?.cancel?.().catch(() => {});
      if (response.ok) {
        lastWarmupAt = Date.now();
        return true;
      }
      return false;
    })
    .catch(() => false)
    .finally(() => {
      if (timer) clearTimeout(timer);
      warmupInFlight = null;
    });

  return warmupInFlight;
}

export function resetWarmUpState(): void {
  warmupInFlight = null;
  lastWarmupAt = 0;
}
