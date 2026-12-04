import {
  DEFAULT_RESILIENCE_POLICY,
  normalizeResiliencePolicy,
  type JitterStrategy,
  type ResiliencePolicyConfig,
} from "./resilienceConfig";
import {
  HostTimeoutTracker,
  resolveTimeoutForUrl,
  sharedHostTimeoutTracker,
} from "./hostTimeout";
import {
  RequestPacer,
  resolvePaceBucketKey,
  sharedRequestPacer,
} from "./requestPacer";
import { translateNow } from "@/lib/i18n/i18nEngine";

export type FetchLike = typeof fetch;

export type CircuitState = "closed" | "open" | "half-open";

export interface RetryAttemptEvent {
  attempt: number;
  maxRetries: number;
  delayMs: number;
  reason: string;
  statusCode: number | null;
  retryAfterMs: number | null;
  source: "retry-after" | "backoff";
}

export interface ResilientFetchOptions {
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  policy?: Partial<ResiliencePolicyConfig>;
  /** Total time budget across all attempts + sleeps; defaults to a safe bound from timeout & retries. */
  totalBudgetMs?: number;
  /** Optional circuit breaker key (e.g. "ai:openai-1" or "native:1"). */
  circuitKey?: string;
  circuitBreaker?: CircuitBreakerRegistry;
  /** Optional metrics collector for observability. */
  metrics?: RetryMetricsCollector;
  /** Optional per-host latency/timeout tracker (defaults to sharedHostTimeoutTracker). */
  hostTracker?: HostTimeoutTracker;
  /** Optional per-service RequestPacer key (falls back to circuitKey or URL bucket when enabled). */
  pacerKey?: string;
  /** Optional RequestPacer instance (defaults to sharedRequestPacer when pacerKey is set). */
  pacer?: RequestPacer | null;
  onRetry?: (event: RetryAttemptEvent) => void;
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface ResilientFetchResult {
  response: Response;
  attempts: number;
  totalElapsedMs: number;
  retryAfterHonored: boolean;
  retryDelaysMs: number[];
  appliedTimeoutMs: number;
  matchedHostRule: string | null;
  pacerWaitMs: number;
}

export interface CircuitEntrySnapshot {
  key: string;
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: number | null;
  nextAttemptAt: number | null;
  lastError: string | null;
  lastStatus: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  retryAfterUntil: number | null;
}

export interface RetryMetricsSnapshot {
  totalRequests: number;
  retriedRequests: number;
  totalRetryAttempts: number;
  retryAfterHonoredCount: number;
  circuitRejectedCount: number;
  recoveredAfterRetryCount: number;
  exhaustedFailureCount: number;
  pacerThrottledCount?: number;
}

/**
 * Structured error thrown when resilientFetch exhausts retries, hits an open circuit,
 * or encounters a Retry-After wait exceeding the inline budget.
 */
export class ResilientHttpError extends Error {
  public readonly statusCode: number | null;
  public readonly retryAfterMs: number | null;
  public readonly attempts: number;
  public readonly totalElapsedMs: number;
  public readonly retryable: boolean;
  public readonly circuitOpen: boolean;
  public readonly timedOut: boolean;
  public readonly bodyText: string;

  constructor(params: {
    message: string;
    statusCode?: number | null;
    retryAfterMs?: number | null;
    attempts?: number;
    totalElapsedMs?: number;
    retryable?: boolean;
    circuitOpen?: boolean;
    timedOut?: boolean;
    bodyText?: string;
    cause?: unknown;
  }) {
    super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined);
    this.name = "ResilientHttpError";
    this.statusCode = params.statusCode ?? null;
    this.retryAfterMs = params.retryAfterMs ?? null;
    this.attempts = params.attempts ?? 1;
    this.totalElapsedMs = params.totalElapsedMs ?? 0;
    this.retryable = params.retryable ?? false;
    this.circuitOpen = params.circuitOpen ?? false;
    this.timedOut = params.timedOut ?? false;
    this.bodyText = params.bodyText ?? "";
  }
}

/* -------------------------------------------------------------------------- */
/*  RFC 9110 Retry-After & RateLimit Reset Header Parsing                     */
/* -------------------------------------------------------------------------- */

const MAX_REASONABLE_RETRY_AFTER_MS = 24 * 60 * 60 * 1000; // 24 hours sanity cap

/**
 * Parses an RFC 9110 §10.2.3 `Retry-After` header value into a delay in milliseconds.
 * Supports:
 *   1. delay-seconds: non-negative integer or decimal (e.g. "2", "120", "1.5")
 *   2. HTTP-date: IMF-fixdate / RFC 850 / asctime (e.g. "Wed, 21 Oct 2026 07:28:00 GMT")
 * Returns `null` when missing or unparseable. Past dates clamp to `0`.
 */
export function parseRetryAfterHeader(
  rawHeader: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (typeof rawHeader !== "string") return null;
  const trimmed = rawHeader.trim();
  if (!trimmed) return null;

  // 1. delay-seconds (RFC 9110 specifies non-negative integer; tolerate decimal seconds too)
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(MAX_REASONABLE_RETRY_AFTER_MS, Math.round(seconds * 1000));
  }

  // Negative numeric header is invalid per RFC 9110
  if (/^-\d+(?:\.\d+)?$/.test(trimmed)) {
    return null;
  }

  // 2. HTTP-date
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const delta = parsedDateMs - nowMs;
    if (delta <= 0) return 0;
    return Math.min(MAX_REASONABLE_RETRY_AFTER_MS, Math.round(delta));
  }

  return null;
}

/**
 * Extracts retry delay in milliseconds from standard `Retry-After` or modern
 * rate-limit reset headers (`Retry-After`, `X-RateLimit-Reset-After`, `RateLimit-Reset`, `X-RateLimit-Reset`).
 */
export function extractRetryAfterMs(
  headers: Headers | Record<string, string | string[] | undefined>,
  nowMs: number = Date.now()
): number | null {
  const getHeader = (name: string): string | null => {
    if (headers instanceof Headers) {
      return headers.get(name);
    }
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) {
        if (Array.isArray(v)) return v[0] ?? null;
        return typeof v === "string" ? v : null;
      }
    }
    return null;
  };

  // Primary standard: RFC 9110 Retry-After
  const retryAfter = parseRetryAfterHeader(getHeader("retry-after"), nowMs);
  if (retryAfter !== null) return retryAfter;

  // Secondary: delta-seconds headers (Discord / OpenAI / Cloudflare / IETF RateLimit draft)
  for (const key of ["x-ratelimit-reset-after", "ratelimit-reset", "retry-after-ms"]) {
    const raw = getHeader(key);
    if (!raw) continue;
    const trimmed = raw.trim();
    if (key === "retry-after-ms" && /^\d+(?:\.\d+)?$/.test(trimmed)) {
      return Math.min(MAX_REASONABLE_RETRY_AFTER_MS, Math.round(Number(trimmed)));
    }
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const val = Number(trimmed);
      if (Number.isFinite(val) && val >= 0) {
        // Distinguish delta-seconds (< 1e9) vs Unix epoch seconds (>= 1e9)
        if (val >= 1_000_000_000) {
          const delta = val * 1000 - nowMs;
          return delta <= 0 ? 0 : Math.min(MAX_REASONABLE_RETRY_AFTER_MS, Math.round(delta));
        }
        return Math.min(MAX_REASONABLE_RETRY_AFTER_MS, Math.round(val * 1000));
      }
    }
  }

  // Tertiary: Unix epoch seconds header (`x-ratelimit-reset` used by GitHub / OpenAI)
  const resetEpochRaw = getHeader("x-ratelimit-reset");
  if (resetEpochRaw && /^\d+$/.test(resetEpochRaw.trim())) {
    const epochSec = Number(resetEpochRaw.trim());
    if (Number.isFinite(epochSec) && epochSec >= 1_000_000_000) {
      const delta = epochSec * 1000 - nowMs;
      return delta <= 0 ? 0 : Math.min(MAX_REASONABLE_RETRY_AFTER_MS, Math.round(delta));
    }
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/*  Transient Error & HTTP Status Classification                              */
/* -------------------------------------------------------------------------- */

const RETRYABLE_HTTP_STATUSES = new Set<number>([
  408, // Request Timeout
  425, // Too Early
  429, // Too Many Requests
  500, // Internal Server Error
  502, // Bad Gateway
  503, // Service Unavailable
  504, // Gateway Timeout
  520, // Cloudflare Unknown Error
  521, // Cloudflare Web Server Down
  522, // Cloudflare Connection Timed Out
  523, // Cloudflare Origin Unreachable
  524, // Cloudflare Timeout Occurred
]);

const NON_RETRYABLE_HTTP_STATUSES = new Set<number>([
  400, 401, 402, 403, 404, 405, 406, 409, 410, 411, 413, 414, 415, 422, 451,
]);

export function isRetryableHttpStatus(status: number): boolean {
  if (NON_RETRYABLE_HTTP_STATUSES.has(status)) return false;
  if (RETRYABLE_HTTP_STATUSES.has(status)) return true;
  return status >= 500 && status <= 599;
}

export function isUserAbortError(err: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return true;
  if (err instanceof ResilientHttpError) return false;
  if (err instanceof DOMException && err.name === "AbortError") {
    return Boolean(externalSignal?.aborted);
  }
  return false;
}

export function isRetryableNetworkError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof ResilientHttpError) {
    return err.retryable && !err.circuitOpen;
  }
  if (err instanceof TypeError) {
    // Standard Fetch API network failures throw TypeError ("fetch failed", "Failed to fetch")
    return true;
  }
  if (err instanceof Error) {
    const name = err.name || "";
    const msg = `${err.message} ${String((err as { code?: unknown }).code ?? "")}`;
    if (name === "TimeoutError") return true;
    if (
      /econnreset|econnrefused|etimedout|eai_again|enotfound|epipe|socket|network|fetch failed|failed to fetch|und_err|tempo limite|timed out|timeout|temporarily unavailable|rate limit|429|502|503|504/i.test(
        msg
      )
    ) {
      return true;
    }
    const cause = (err as { cause?: unknown }).cause;
    if (cause && cause !== err) {
      return isRetryableNetworkError(cause);
    }
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/*  Exponential Backoff with Jitter (Equal / Full / Decorrelated)             */
/* -------------------------------------------------------------------------- */

export interface ComputeBackoffInput {
  /** 1-based retry number (1 for first retry after initial failure). */
  attempt: number;
  baseDelayMs: number;
  maxDelayMs: number;
  strategy: JitterStrategy;
  prevDelayMs?: number;
  retryAfterMs?: number | null;
  respectRetryAfter?: boolean;
  random?: () => number;
}

export interface ComputedBackoff {
  delayMs: number;
  source: "retry-after" | "backoff";
}

export function computeBackoffDelay(input: ComputeBackoffInput): ComputedBackoff {
  const rand = Math.max(0, Math.min(1, (input.random ?? Math.random)()));
  const base = Math.max(50, input.baseDelayMs);
  const cap = Math.max(base, input.maxDelayMs);
  const exp = Math.min(cap, base * Math.pow(2, Math.max(0, input.attempt - 1)));

  if (
    input.respectRetryAfter !== false &&
    typeof input.retryAfterMs === "number" &&
    Number.isFinite(input.retryAfterMs) &&
    input.retryAfterMs >= 0
  ) {
    // Never retry earlier than server-mandated Retry-After; add tiny positive jitter (0..150ms)
    // to avoid synchronized bursts when multiple workers wake simultaneously.
    const antiSyncJitter = input.retryAfterMs > 0 ? Math.round(rand * 150) : 0;
    return {
      delayMs: Math.round(input.retryAfterMs) + antiSyncJitter,
      source: "retry-after",
    };
  }

  let delay: number;
  if (input.strategy === "full") {
    delay = Math.round(rand * exp);
  } else if (input.strategy === "decorrelated") {
    const prev = Math.max(base, input.prevDelayMs ?? base);
    const upper = Math.min(cap, prev * 3);
    delay = Math.round(base + rand * Math.max(0, upper - base));
  } else {
    // "equal" jitter: guaranteed floor of exp/2 + random(0, exp/2)
    const half = exp / 2;
    delay = Math.round(half + rand * half);
  }

  return {
    delayMs: Math.max(0, Math.min(cap, delay)),
    source: "backoff",
  };
}

/* -------------------------------------------------------------------------- */
/*  Abort-Aware Sleep                                                         */
/* -------------------------------------------------------------------------- */

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(new DOMException("Request cancelled.", "AbortError"));
    }
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Request cancelled.", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Request cancelled.", "AbortError"));
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Per-Provider Circuit Breaker Registry                                     */
/* -------------------------------------------------------------------------- */

interface InternalCircuitEntry {
  key: string;
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: number | null;
  nextAttemptAt: number | null;
  lastError: string | null;
  lastStatus: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  retryAfterUntil: number | null;
  halfOpenProbeInFlight: boolean;
}

export class CircuitBreakerRegistry {
  private readonly entries = new Map<string, InternalCircuitEntry>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  private getOrCreate(key: string): InternalCircuitEntry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        key,
        state: "closed",
        consecutiveFailures: 0,
        openedAt: null,
        nextAttemptAt: null,
        lastError: null,
        lastStatus: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        retryAfterUntil: null,
        halfOpenProbeInFlight: false,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  public canRequest(key: string): {
    allowed: boolean;
    state: CircuitState;
    retryAfterMs: number | null;
  } {
    const entry = this.entries.get(key);
    if (!entry) return { allowed: true, state: "closed", retryAfterMs: null };
    const ts = this.now();

    if (entry.retryAfterUntil !== null && ts < entry.retryAfterUntil) {
      return {
        allowed: false,
        state: "open",
        retryAfterMs: Math.max(0, entry.retryAfterUntil - ts),
      };
    }

    if (entry.state === "open") {
      if (entry.nextAttemptAt !== null && ts < entry.nextAttemptAt) {
        return {
          allowed: false,
          state: "open",
          retryAfterMs: Math.max(0, entry.nextAttemptAt - ts),
        };
      }
      // Cooldown elapsed -> allow one half-open probe
      entry.state = "half-open";
      entry.halfOpenProbeInFlight = true;
      entry.retryAfterUntil = null;
      return { allowed: true, state: "half-open", retryAfterMs: null };
    }

    if (entry.state === "half-open" && entry.halfOpenProbeInFlight) {
      return {
        allowed: false,
        state: "half-open",
        retryAfterMs: 1_000,
      };
    }

    return { allowed: true, state: entry.state, retryAfterMs: null };
  }

  public recordSuccess(key: string, statusCode = 200): void {
    const entry = this.getOrCreate(key);
    const ts = this.now();
    entry.state = "closed";
    entry.consecutiveFailures = 0;
    entry.openedAt = null;
    entry.nextAttemptAt = null;
    entry.retryAfterUntil = null;
    entry.lastError = null;
    entry.lastStatus = statusCode;
    entry.lastSuccessAt = ts;
    entry.halfOpenProbeInFlight = false;
  }

  public recordFailure(
    key: string,
    opts: {
      errorMessage: string;
      statusCode?: number | null;
      retryAfterMs?: number | null;
      threshold: number;
      cooldownMs: number;
    }
  ): void {
    const entry = this.getOrCreate(key);
    const ts = this.now();
    entry.consecutiveFailures += 1;
    entry.lastError = opts.errorMessage;
    entry.lastStatus = opts.statusCode ?? null;
    entry.lastFailureAt = ts;
    entry.halfOpenProbeInFlight = false;

    if (typeof opts.retryAfterMs === "number" && opts.retryAfterMs > 0) {
      entry.retryAfterUntil = ts + opts.retryAfterMs;
    }

    if (
      entry.state === "half-open" ||
      entry.consecutiveFailures >= Math.max(1, opts.threshold) ||
      (typeof opts.retryAfterMs === "number" && opts.retryAfterMs >= 5_000)
    ) {
      entry.state = "open";
      entry.openedAt = ts;
      const effectiveCooldown =
        typeof opts.retryAfterMs === "number" && opts.retryAfterMs > 0
          ? Math.max(opts.retryAfterMs, Math.min(opts.cooldownMs, 5_000))
          : opts.cooldownMs;
      entry.nextAttemptAt = ts + effectiveCooldown;
    }
  }

  public getSnapshot(key: string): CircuitEntrySnapshot | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    const ts = this.now();
    let effectiveState = entry.state;
    if (
      effectiveState === "open" &&
      entry.nextAttemptAt !== null &&
      ts >= entry.nextAttemptAt &&
      (entry.retryAfterUntil === null || ts >= entry.retryAfterUntil)
    ) {
      effectiveState = "half-open";
    }
    return {
      key: entry.key,
      state: effectiveState,
      consecutiveFailures: entry.consecutiveFailures,
      openedAt: entry.openedAt,
      nextAttemptAt: entry.nextAttemptAt,
      lastError: entry.lastError,
      lastStatus: entry.lastStatus,
      lastSuccessAt: entry.lastSuccessAt,
      lastFailureAt: entry.lastFailureAt,
      retryAfterUntil:
        entry.retryAfterUntil !== null && entry.retryAfterUntil > ts
          ? entry.retryAfterUntil
          : null,
    };
  }

  public listSnapshots(): CircuitEntrySnapshot[] {
    const out: CircuitEntrySnapshot[] = [];
    for (const key of this.entries.keys()) {
      const snap = this.getSnapshot(key);
      if (snap) out.push(snap);
    }
    return out;
  }

  public reset(key: string): void {
    this.entries.delete(key);
  }

  public resetAll(): void {
    this.entries.clear();
  }
}

/* -------------------------------------------------------------------------- */
/*  Retry Telemetry Collector (Lightweight In-Memory Counters)                */
/* -------------------------------------------------------------------------- */

export class RetryMetricsCollector {
  private stats: RetryMetricsSnapshot = {
    totalRequests: 0,
    retriedRequests: 0,
    totalRetryAttempts: 0,
    retryAfterHonoredCount: 0,
    circuitRejectedCount: 0,
    recoveredAfterRetryCount: 0,
    exhaustedFailureCount: 0,
    pacerThrottledCount: 0,
  };

  public recordStart(): void {
    this.stats.totalRequests += 1;
  }

  public recordPacerThrottled(): void {
    this.stats.pacerThrottledCount = (this.stats.pacerThrottledCount ?? 0) + 1;
  }

  public recordRetry(usedRetryAfter: boolean): void {
    this.stats.totalRetryAttempts += 1;
    if (usedRetryAfter) {
      this.stats.retryAfterHonoredCount += 1;
    }
  }

  public recordRetriedRequest(recovered: boolean): void {
    this.stats.retriedRequests += 1;
    if (recovered) {
      this.stats.recoveredAfterRetryCount += 1;
    }
  }

  public recordExhaustedFailure(): void {
    this.stats.exhaustedFailureCount += 1;
  }

  public recordCircuitRejected(): void {
    this.stats.circuitRejectedCount += 1;
  }

  public getSnapshot(): RetryMetricsSnapshot {
    return { ...this.stats };
  }

  public reset(): void {
    this.stats = {
      totalRequests: 0,
      retriedRequests: 0,
      totalRetryAttempts: 0,
      retryAfterHonoredCount: 0,
      circuitRejectedCount: 0,
      recoveredAfterRetryCount: 0,
      exhaustedFailureCount: 0,
      pacerThrottledCount: 0,
    };
  }
}

export const sharedCircuitBreaker = new CircuitBreakerRegistry();
export const sharedRetryMetrics = new RetryMetricsCollector();

/* -------------------------------------------------------------------------- */
/*  Core Resilient Fetch Engine                                               */
/* -------------------------------------------------------------------------- */

async function cancelBodySafely(resp: Response): Promise<void> {
  try {
    await resp.body?.cancel();
  } catch {
    // Ignore body cancellation errors
  }
}

async function fetchSingleAttempt(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: FetchLike,
  externalSignal?: AbortSignal,
  hostLabel?: string,
  matchedRulePattern?: string | null
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new DOMException("Request cancelled.", "AbortError");
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(500, timeoutMs));

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err: unknown) {
    if (externalSignal?.aborted) {
      throw new DOMException("Request cancelled.", "AbortError");
    }
    if (timedOut || (err instanceof Error && err.name === "TimeoutError")) {
      const sec = Math.max(1, Math.round(timeoutMs / 1000));
      const msg =
        hostLabel && matchedRulePattern
          ? `Tempo limite esgotado para ${hostLabel} (${sec}s · regra ${matchedRulePattern}).`
          : hostLabel
            ? `Tempo limite esgotado para ${hostLabel} (${sec}s).`
            : `Tempo limite esgotado (${sec}s).`;
      throw new ResilientHttpError({
        message: msg,
        retryable: true,
        timedOut: true,
        cause: err,
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ResilientHttpError({
      message: translateNow(
        "ui_services.retry_err_connection_failed",
        { error: msg },
        `Provider connection failed: ${msg}`
      ),
      retryable: isRetryableNetworkError(err),
      cause: err,
    });
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Production-grade resilient HTTP fetch with:
 * - Per-host timeout resolution (host:port > exact host > *.domain.tld > global fallback)
 * - Per-attempt timeout & total budget fencing
 * - RFC 9110 `Retry-After` (delay-seconds + HTTP-date) & RateLimit header compliance
 * - Exponential backoff with Equal / Full / Decorrelated jitter
 * - Optional per-provider Circuit Breaker
 * - Clean abort propagation & discarded response body draining
 */
export async function resilientFetch(
  url: string,
  init: RequestInit = {},
  options: ResilientFetchOptions = {}
): Promise<ResilientFetchResult> {
  const policy = normalizeResiliencePolicy({
    ...DEFAULT_RESILIENCE_POLICY,
    ...(options.policy ?? {}),
  });
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? sleepAbortable;
  const externalSignal = options.signal;
  const breaker = options.circuitBreaker ?? sharedCircuitBreaker;
  const metrics = options.metrics ?? sharedRetryMetrics;
  const hostTracker = options.hostTracker ?? sharedHostTimeoutTracker;
  const circuitKey = options.circuitKey;
  const activePacer =
    options.pacer === null
      ? null
      : options.pacer ?? (options.pacerKey ? sharedRequestPacer : null);
  const resolvedPacerKey = activePacer
    ? resolvePaceBucketKey(options.pacerKey ?? circuitKey, url)
    : null;

  const resolvedTimeout = resolveTimeoutForUrl(url, policy.hostTimeouts, policy.timeoutMs);
  const effectiveTimeoutMs = resolvedTimeout.timeoutMs;
  const matchedHostRule = resolvedTimeout.matchedRule?.pattern ?? null;

  const startedAt = now();
  const totalBudgetMs = Math.max(
    effectiveTimeoutMs,
    options.totalBudgetMs ??
      resolvedTimeout.totalBudgetMs ??
      effectiveTimeoutMs * (policy.maxRetries + 1) + policy.maxBackoffMs * policy.maxRetries
  );

  metrics.recordStart();

  // Circuit breaker gate
  if (policy.circuitBreakerEnabled && circuitKey) {
    const gate = breaker.canRequest(circuitKey);
    if (!gate.allowed) {
      metrics.recordCircuitRejected();
      const waitSec = gate.retryAfterMs ? Math.max(1, Math.ceil(gate.retryAfterMs / 1000)) : null;
      const waitLabel = waitSec
        ? ` ${translateNow("ui_services.retry_err_circuit_wait", { seconds: waitSec }, `Wait ~${waitSec}s or reset the circuit.`)}`
        : "";
      throw new ResilientHttpError({
        message: translateNow(
          "ui_services.retry_err_circuit_open",
          { state: gate.state, waitLabel },
          `Service temporarily paused (circuit breaker ${gate.state}).${waitLabel}`
        ),
        statusCode: 503,
        retryAfterMs: gate.retryAfterMs,
        attempts: 0,
        totalElapsedMs: 0,
        retryable: true,
        circuitOpen: true,
      });
    }
  }

  let attempt = 0;
  let prevDelayMs = policy.baseBackoffMs;
  let retryAfterHonored = false;
  let totalPacerWaitMs = 0;
  const retryDelaysMs: number[] = [];

  while (true) {
    attempt += 1;
    const lease =
      activePacer && resolvedPacerKey
        ? await activePacer.acquire(resolvedPacerKey, {
            signal: externalSignal,
            now,
            sleep,
          })
        : null;
    if (lease && lease.waitedMs > 0) {
      totalPacerWaitMs += lease.waitedMs;
      metrics.recordPacerThrottled();
    }

    const attemptStartedAt = now();
    const elapsed = Math.max(0, attemptStartedAt - startedAt);
    const remainingBudget = totalBudgetMs - elapsed;
    const attemptTimeout = Math.max(1_000, Math.min(effectiveTimeoutMs, remainingBudget));

    try {
      let response: Response;
      try {
        response = await fetchSingleAttempt(
          url,
          init,
          attemptTimeout,
          fetchImpl,
          externalSignal,
          resolvedTimeout.host,
          matchedHostRule
        );
      } finally {
        lease?.release();
      }

      if (resolvedTimeout.host) {
        hostTracker.record({
          urlOrHost: resolvedTimeout.host,
          latencyMs: Math.max(1, now() - attemptStartedAt),
          timedOut: false,
          appliedTimeoutMs: attemptTimeout,
          rulePattern: matchedHostRule,
          nowMs: now(),
        });
      }

      if (response.ok) {
        if (policy.circuitBreakerEnabled && circuitKey) {
          breaker.recordSuccess(circuitKey, response.status);
        }
        if (attempt > 1) {
          metrics.recordRetriedRequest(true);
        }
        return {
          response,
          attempts: attempt,
          totalElapsedMs: Math.max(0, now() - startedAt),
          retryAfterHonored,
          retryDelaysMs,
          appliedTimeoutMs: effectiveTimeoutMs,
          matchedHostRule,
          pacerWaitMs: totalPacerWaitMs,
        };
      }

      const retryAfterMs = extractRetryAfterMs(response.headers, now());
      const retryableStatus = isRetryableHttpStatus(response.status);

      // Propagate server-mandated Retry-After cooldown to the per-service RequestPacer
      if (
        activePacer &&
        resolvedPacerKey &&
        (response.status === 429 || response.status === 503) &&
        retryAfterMs !== null &&
        retryAfterMs > 0
      ) {
        activePacer.penalize(resolvedPacerKey, retryAfterMs, now);
      }

      // Non-retryable HTTP status (e.g. 400, 401, 403, 404, 422): return response directly
      // so callers can parse provider-specific JSON error bodies without mutating semantics.
      if (!retryableStatus) {
        return {
          response,
          attempts: attempt,
          totalElapsedMs: Math.max(0, now() - startedAt),
          retryAfterHonored,
          retryDelaysMs,
          appliedTimeoutMs: effectiveTimeoutMs,
          matchedHostRule,
          pacerWaitMs: totalPacerWaitMs,
        };
      }

      // Check if server requested a Retry-After wait longer than our inline wait cap
      if (
        policy.respectRetryAfter &&
        retryAfterMs !== null &&
        retryAfterMs > policy.maxRetryAfterMs
      ) {
        if (policy.circuitBreakerEnabled && circuitKey) {
          breaker.recordFailure(circuitKey, {
            errorMessage: `HTTP ${response.status} (Retry-After ${Math.ceil(retryAfterMs / 1000)}s)`,
            statusCode: response.status,
            retryAfterMs,
            threshold: policy.circuitFailureThreshold,
            cooldownMs: policy.circuitCooldownMs,
          });
        }
        const bodyText = await response.text().catch(() => "");
        if (attempt > 1) metrics.recordRetriedRequest(false);
        metrics.recordExhaustedFailure();
        const waitSeconds = Math.ceil(retryAfterMs / 1000);
        throw new ResilientHttpError({
          message: translateNow(
            "ui_services.retry_err_rate_limit",
            { status: response.status, seconds: waitSeconds },
            `Rate limit reached (${response.status}). Provider requested waiting ${waitSeconds}s (Retry-After).`
          ),
          statusCode: response.status,
          retryAfterMs,
          attempts: attempt,
          totalElapsedMs: Math.max(0, now() - startedAt),
          retryable: true,
          bodyText,
        });
      }

      // If retries remain and budget permits, drain body, sleep, and retry
      if (attempt <= policy.maxRetries) {
        const computed = computeBackoffDelay({
          attempt,
          baseDelayMs: policy.baseBackoffMs,
          maxDelayMs: policy.maxBackoffMs,
          strategy: policy.jitterStrategy,
          prevDelayMs,
          retryAfterMs,
          respectRetryAfter: policy.respectRetryAfter,
          random,
        });

        const afterCheckElapsed = Math.max(0, now() - startedAt);
        const budgetLeft = totalBudgetMs - afterCheckElapsed;
        if (computed.delayMs + 500 <= budgetLeft) {
          await cancelBodySafely(response);
          prevDelayMs = computed.delayMs;
          retryDelaysMs.push(computed.delayMs);
          if (computed.source === "retry-after") {
            retryAfterHonored = true;
          }
          metrics.recordRetry(computed.source === "retry-after");
          options.onRetry?.({
            attempt,
            maxRetries: policy.maxRetries,
            delayMs: computed.delayMs,
            reason: `HTTP ${response.status}`,
            statusCode: response.status,
            retryAfterMs,
            source: computed.source,
          });
          await sleep(computed.delayMs, externalSignal);
          continue;
        }
      }

      // Retries exhausted on a retryable HTTP status: record failure on circuit breaker
      // and return final Response so caller formats the exact provider HTTP error.
      if (policy.circuitBreakerEnabled && circuitKey) {
        breaker.recordFailure(circuitKey, {
          errorMessage: `HTTP ${response.status}`,
          statusCode: response.status,
          retryAfterMs,
          threshold: policy.circuitFailureThreshold,
          cooldownMs: policy.circuitCooldownMs,
        });
      }
      if (attempt > 1) {
        metrics.recordRetriedRequest(false);
      }
      metrics.recordExhaustedFailure();
      return {
        response,
        attempts: attempt,
        totalElapsedMs: Math.max(0, now() - startedAt),
        retryAfterHonored,
        retryDelaysMs,
        appliedTimeoutMs: effectiveTimeoutMs,
        matchedHostRule,
        pacerWaitMs: totalPacerWaitMs,
      };
    } catch (err: unknown) {
      if (isUserAbortError(err, externalSignal)) {
        throw err;
      }

      if (resolvedTimeout.host) {
        hostTracker.record({
          urlOrHost: resolvedTimeout.host,
          latencyMs: Math.max(1, now() - attemptStartedAt),
          timedOut: err instanceof ResilientHttpError && err.timedOut,
          appliedTimeoutMs: attemptTimeout,
          rulePattern: matchedHostRule,
          nowMs: now(),
        });
      }

      const retryable = isRetryableNetworkError(err);
      const isShortCircuited = err instanceof ResilientHttpError && err.retryAfterMs !== null;

      if (retryable && !isShortCircuited && attempt <= policy.maxRetries) {
        const computed = computeBackoffDelay({
          attempt,
          baseDelayMs: policy.baseBackoffMs,
          maxDelayMs: policy.maxBackoffMs,
          strategy: policy.jitterStrategy,
          prevDelayMs,
          random,
        });
        const budgetLeft = totalBudgetMs - Math.max(0, now() - startedAt);
        if (computed.delayMs + 500 <= budgetLeft) {
          prevDelayMs = computed.delayMs;
          retryDelaysMs.push(computed.delayMs);
          metrics.recordRetry(false);
          options.onRetry?.({
            attempt,
            maxRetries: policy.maxRetries,
            delayMs: computed.delayMs,
            reason: err instanceof Error ? err.message : String(err),
            statusCode: err instanceof ResilientHttpError ? err.statusCode : null,
            retryAfterMs: null,
            source: "backoff",
          });
          await sleep(computed.delayMs, externalSignal);
          continue;
        }
      }

      if (policy.circuitBreakerEnabled && circuitKey && retryable && !isShortCircuited) {
        breaker.recordFailure(circuitKey, {
          errorMessage: err instanceof Error ? err.message : String(err),
          statusCode: err instanceof ResilientHttpError ? err.statusCode : null,
          threshold: policy.circuitFailureThreshold,
          cooldownMs: policy.circuitCooldownMs,
        });
      }

      if (attempt > 1) {
        metrics.recordRetriedRequest(false);
      }
      metrics.recordExhaustedFailure();

      if (err instanceof ResilientHttpError) {
        throw new ResilientHttpError({
          message: err.message,
          statusCode: err.statusCode,
          retryAfterMs: err.retryAfterMs,
          attempts: attempt,
          totalElapsedMs: Math.max(0, now() - startedAt),
          retryable: err.retryable,
          circuitOpen: err.circuitOpen,
          timedOut: err.timedOut,
          bodyText: err.bodyText,
          cause: err,
        });
      }
      throw err;
    }
  }
}
