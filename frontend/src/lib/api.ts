export const DEFAULT_API_BASE_URL = "http://127.0.0.1:8000";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 8_000;
const WARMUP_TIMEOUT_MS = 60_000;
const WARMUP_COOLDOWN_MS = 60_000;

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const RETRYABLE_STATUS_CODES = new Set([408, 502, 503, 504]);
const PUBLIC_AUTH_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/health",
]);

export interface ApiErrorOptions {
  status?: number;
  isNetworkError?: boolean;
  isTimeout?: boolean;
  cause?: unknown;
}

export class ApiError extends Error {
  readonly status?: number;
  readonly isNetworkError: boolean;
  readonly isTimeout: boolean;

  constructor(message: string, options: ApiErrorOptions = {}) {
    super(
      message,
      options.cause !== undefined ? { cause: options.cause } : undefined
    );
    this.name = "ApiError";
    this.status = options.status;
    this.isNetworkError = Boolean(options.isNetworkError);
    this.isTimeout = Boolean(options.isTimeout);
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

function isPublicAuthPath(endpoint: string): boolean {
  const withoutQuery = endpoint.trim().split("?")[0].split("#")[0];
  const normalized = `/${withoutQuery.replace(/^\/+/, "").replace(/\/+$/, "")}`;
  return PUBLIC_AUTH_PATHS.has(normalized);
}

function getStoredToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return localStorage.getItem("token");
  } catch {
    return null;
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

function extractErrorMessage(errorData: unknown, status: number): string {
  if (errorData && typeof errorData === "object" && "detail" in errorData) {
    const detail = (errorData as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim().length > 0) {
      return detail;
    }
    if (Array.isArray(detail)) {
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
        return messages.join(", ");
      }
    }
    if (typeof detail === "object" && detail !== null) {
      return JSON.stringify(detail);
    }
  }

  if (status === 502 || status === 503 || status === 504) {
    return "Server sedang aktif kembali atau sementara tidak tersedia. Silakan coba lagi beberapa saat.";
  }
  if (status === 408) {
    return "Permintaan ke server melebihi batas waktu. Silakan coba lagi.";
  }
  return "Terjadi kesalahan pada server.";
}

function buildNetworkError(cause: unknown): ApiError {
  const isOffline =
    typeof navigator !== "undefined" && navigator.onLine === false;
  const message = isOffline
    ? "Koneksi internet terputus. Periksa jaringanmu lalu coba lagi."
    : "Tidak dapat terhubung ke server. Server mungkin sedang aktif kembali atau koneksi sedang tidak stabil. Silakan coba lagi beberapa saat.";

  return new ApiError(message, {
    isNetworkError: true,
    isTimeout: false,
    cause,
  });
}

function buildTimeoutError(cause: unknown): ApiError {
  return new ApiError(
    "Koneksi ke server melebihi batas waktu. Server mungkin sedang aktif kembali, silakan coba lagi.",
    {
      isNetworkError: false,
      isTimeout: true,
      cause,
    }
  );
}

export async function apiFetch<T>(
  endpoint: string,
  options: ApiFetchOptions = {}
): Promise<T> {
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

  if (
    shouldAttachJsonContentType(fetchOptions.body) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  if (!skipAuth && !isPublicAuthPath(endpoint) && !headers.has("Authorization")) {
    const token = getStoredToken();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }

  const hasHeaders = Array.from(headers.keys()).length > 0;
  const method = (fetchOptions.method ?? "GET").toUpperCase();
  const shouldRetry =
    retry !== undefined ? retry : IDEMPOTENT_METHODS.has(method);
  const totalAttempts = shouldRetry
    ? Math.max(1, maxAttempts ?? DEFAULT_RETRY_MAX_ATTEMPTS)
    : 1;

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
      if (hasHeaders) {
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

        const errorData = await response.json().catch(() => null);
        const errorMessage = extractErrorMessage(errorData, response.status);
        throw new ApiError(errorMessage, {
          status: response.status,
          isNetworkError: false,
          isTimeout: response.status === 408,
        });
      }

      if (response.status === 204) {
        return undefined as T;
      }

      try {
        return (await response.json()) as T;
      } catch (parseErr: unknown) {
        if (callerSignal?.aborted) {
          throw getCallerAbortError(callerSignal, parseErr);
        }
        if (timedOut) {
          throw buildTimeoutError(parseErr);
        }
        throw new ApiError("Format respons server tidak valid.", {
          status: response.status,
          isNetworkError: false,
          isTimeout: false,
          cause: parseErr,
        });
      }
    } finally {
      if (timer) clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  }

  throw buildNetworkError(new Error("Request exhausted all retry attempts."));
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
