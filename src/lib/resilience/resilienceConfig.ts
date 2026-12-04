import {
  normalizeHostTimeoutRules,
  type HostTimeoutRule,
} from "./hostTimeout";

export type JitterStrategy = "equal" | "full" | "decorrelated";

export type HealthCheckIntervalSec = 0 | 60 | 120 | 300;

export interface ResiliencePolicyConfig {
  /** Per-attempt HTTP timeout in milliseconds (clamped 2,000..120,000). */
  timeoutMs: number;
  /** Per-host timeout override rules (exact host:port, exact host, or *.domain.tld). */
  hostTimeouts: HostTimeoutRule[];
  /** Maximum retry attempts after the initial request (0..5). */
  maxRetries: number;
  /** Initial exponential backoff base delay in milliseconds (50..10,000). */
  baseBackoffMs: number;
  /** Maximum backoff ceiling in milliseconds (200..60,000). */
  maxBackoffMs: number;
  /** Jitter distribution strategy for anti-thundering-herd backoff. */
  jitterStrategy: JitterStrategy;
  /** Honor RFC 9110 Retry-After (and RateLimit reset) headers on 429/503 responses. */
  respectRetryAfter: boolean;
  /** Maximum Retry-After wait honored inline before failing fast with cooldown metadata. */
  maxRetryAfterMs: number;
  /** Enable per-provider circuit breaker protection. */
  circuitBreakerEnabled: boolean;
  /** Consecutive transient failures required to open the circuit. */
  circuitFailureThreshold: number;
  /** Default open-circuit cooldown window in milliseconds. */
  circuitCooldownMs: number;
}

export interface InternetOptions {
  Timeout: number;
  HostTimeouts?: HostTimeoutRule[];
  MaxRetries?: number;
  BaseBackoffMs?: number;
  MaxBackoffMs?: number;
  JitterStrategy?: JitterStrategy;
  RespectRetryAfter?: boolean;
  MaxRetryAfterMs?: number;
  CircuitBreakerEnabled?: boolean;
  HealthCheckEnabled?: boolean;
  HealthCheckIntervalSec?: HealthCheckIntervalSec;
}

export const DEFAULT_RESILIENCE_POLICY: ResiliencePolicyConfig = {
  timeoutMs: 15_000,
  hostTimeouts: [],
  maxRetries: 2,
  baseBackoffMs: 500,
  maxBackoffMs: 8_000,
  jitterStrategy: "equal",
  respectRetryAfter: true,
  maxRetryAfterMs: 15_000,
  circuitBreakerEnabled: true,
  circuitFailureThreshold: 3,
  circuitCooldownMs: 25_000,
};

export const DEFAULT_INTERNET_OPTIONS: Required<InternetOptions> = {
  Timeout: 15_000,
  HostTimeouts: [],
  MaxRetries: 2,
  BaseBackoffMs: 500,
  MaxBackoffMs: 8_000,
  JitterStrategy: "equal",
  RespectRetryAfter: true,
  MaxRetryAfterMs: 15_000,
  CircuitBreakerEnabled: true,
  HealthCheckEnabled: true,
  HealthCheckIntervalSec: 120,
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeJitterStrategy(raw: unknown): JitterStrategy {
  if (raw === "full" || raw === "equal" || raw === "decorrelated") {
    return raw;
  }
  return DEFAULT_RESILIENCE_POLICY.jitterStrategy;
}

export function normalizeHealthCheckIntervalSec(raw: unknown): HealthCheckIntervalSec {
  const n = Number(raw);
  if (n === 0 || n === 60 || n === 120 || n === 300) {
    return n;
  }
  return DEFAULT_INTERNET_OPTIONS.HealthCheckIntervalSec;
}

export function normalizeInternetOptions(
  raw: Partial<InternetOptions> | null | undefined
): Required<InternetOptions> {
  const baseBackoffMs = clampInt(
    raw?.BaseBackoffMs,
    100,
    5_000,
    DEFAULT_INTERNET_OPTIONS.BaseBackoffMs
  );
  const maxBackoffMs = Math.max(
    baseBackoffMs,
    clampInt(raw?.MaxBackoffMs, 500, 30_000, DEFAULT_INTERNET_OPTIONS.MaxBackoffMs)
  );
  return {
    Timeout: clampInt(raw?.Timeout, 2_000, 120_000, DEFAULT_INTERNET_OPTIONS.Timeout),
    HostTimeouts: normalizeHostTimeoutRules(raw?.HostTimeouts),
    MaxRetries: clampInt(raw?.MaxRetries, 0, 5, DEFAULT_INTERNET_OPTIONS.MaxRetries),
    BaseBackoffMs: baseBackoffMs,
    MaxBackoffMs: maxBackoffMs,
    JitterStrategy: normalizeJitterStrategy(raw?.JitterStrategy),
    RespectRetryAfter:
      typeof raw?.RespectRetryAfter === "boolean"
        ? raw.RespectRetryAfter
        : DEFAULT_INTERNET_OPTIONS.RespectRetryAfter,
    MaxRetryAfterMs: clampInt(
      raw?.MaxRetryAfterMs,
      1_000,
      60_000,
      DEFAULT_INTERNET_OPTIONS.MaxRetryAfterMs
    ),
    CircuitBreakerEnabled:
      typeof raw?.CircuitBreakerEnabled === "boolean"
        ? raw.CircuitBreakerEnabled
        : DEFAULT_INTERNET_OPTIONS.CircuitBreakerEnabled,
    HealthCheckEnabled:
      typeof raw?.HealthCheckEnabled === "boolean"
        ? raw.HealthCheckEnabled
        : DEFAULT_INTERNET_OPTIONS.HealthCheckEnabled,
    HealthCheckIntervalSec: normalizeHealthCheckIntervalSec(raw?.HealthCheckIntervalSec),
  };
}

export function normalizeResiliencePolicy(
  raw?: Partial<ResiliencePolicyConfig> | null
): ResiliencePolicyConfig {
  const baseBackoffMs = clampInt(
    raw?.baseBackoffMs,
    50,
    10_000,
    DEFAULT_RESILIENCE_POLICY.baseBackoffMs
  );
  const maxBackoffMs = Math.max(
    baseBackoffMs,
    clampInt(raw?.maxBackoffMs, 200, 60_000, DEFAULT_RESILIENCE_POLICY.maxBackoffMs)
  );
  return {
    timeoutMs: clampInt(raw?.timeoutMs, 1_000, 120_000, DEFAULT_RESILIENCE_POLICY.timeoutMs),
    hostTimeouts: normalizeHostTimeoutRules(raw?.hostTimeouts),
    maxRetries: clampInt(raw?.maxRetries, 0, 5, DEFAULT_RESILIENCE_POLICY.maxRetries),
    baseBackoffMs,
    maxBackoffMs,
    jitterStrategy: normalizeJitterStrategy(raw?.jitterStrategy),
    respectRetryAfter:
      typeof raw?.respectRetryAfter === "boolean"
        ? raw.respectRetryAfter
        : DEFAULT_RESILIENCE_POLICY.respectRetryAfter,
    maxRetryAfterMs: clampInt(
      raw?.maxRetryAfterMs,
      0,
      60_000,
      DEFAULT_RESILIENCE_POLICY.maxRetryAfterMs
    ),
    circuitBreakerEnabled:
      typeof raw?.circuitBreakerEnabled === "boolean"
        ? raw.circuitBreakerEnabled
        : DEFAULT_RESILIENCE_POLICY.circuitBreakerEnabled,
    circuitFailureThreshold: clampInt(
      raw?.circuitFailureThreshold,
      1,
      10,
      DEFAULT_RESILIENCE_POLICY.circuitFailureThreshold
    ),
    circuitCooldownMs: clampInt(
      raw?.circuitCooldownMs,
      1_000,
      120_000,
      DEFAULT_RESILIENCE_POLICY.circuitCooldownMs
    ),
  };
}

export function internetOptionsToResiliencePolicy(
  internet?: Partial<InternetOptions> | null,
  overrides?: Partial<ResiliencePolicyConfig>
): ResiliencePolicyConfig {
  const norm = normalizeInternetOptions(internet);
  return normalizeResiliencePolicy({
    timeoutMs: norm.Timeout,
    hostTimeouts: norm.HostTimeouts,
    maxRetries: norm.MaxRetries,
    baseBackoffMs: norm.BaseBackoffMs,
    maxBackoffMs: norm.MaxBackoffMs,
    jitterStrategy: norm.JitterStrategy,
    respectRetryAfter: norm.RespectRetryAfter,
    maxRetryAfterMs: norm.MaxRetryAfterMs,
    circuitBreakerEnabled: norm.CircuitBreakerEnabled,
    ...overrides,
  });
}
