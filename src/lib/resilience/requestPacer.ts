function defaultSleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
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

export interface ServicePaceProfile {
  /** Minimum delay between consecutive request dispatches for this service (ms). */
  minIntervalMs: number;
  /** Maximum concurrent in-flight requests for this service. */
  maxConcurrent: number;
  /** Maximum token-bucket burst capacity (>= 1). */
  burstCapacity: number;
  /** Token refill rate per second (> 0). */
  refillPerSec: number;
}

export interface RequestPacerAcquireOptions {
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface RequestPacerLease {
  serviceKey: string;
  waitedMs: number;
  released: boolean;
  release: () => void;
}

export interface RequestPacerSnapshot {
  serviceKey: string;
  minIntervalMs: number;
  maxConcurrent: number;
  inFlight: number;
  queued: number;
  totalRequests: number;
  totalThrottled: number;
  totalWaitMs: number;
  cooldownUntil: number | null;
  lastDispatchAt: number | null;
}

interface Waiter {
  resolve: () => void;
  reject: (err: unknown) => void;
  cleanup?: () => void;
}

interface InternalServiceState {
  profile: ServicePaceProfile;
  tokens: number;
  lastRefillAt: number;
  lastDispatchAt: number | null;
  cooldownUntil: number;
  inFlight: number;
  waitQueue: Waiter[];
  dispatchLock: Promise<void>;
  totalRequests: number;
  totalThrottled: number;
  totalWaitMs: number;
}

/**
 * Default per-service pacing profiles tuned for 2026 free & API endpoints
 * so bursts never trip upstream 429 rate limiters unnecessarily.
 */
export const DEFAULT_SERVICE_PACE_PROFILES: Readonly<Record<string, ServicePaceProfile>> = {
  google: {
    minIntervalMs: 180,
    maxConcurrent: 3,
    burstCapacity: 4,
    refillPerSec: 4,
  },
  bing: {
    minIntervalMs: 220,
    maxConcurrent: 3,
    burstCapacity: 4,
    refillPerSec: 3.5,
  },
  deepl: {
    minIntervalMs: 450,
    maxConcurrent: 2,
    burstCapacity: 2,
    refillPerSec: 1.8,
  },
  "google-lens": {
    minIntervalMs: 400,
    maxConcurrent: 2,
    burstCapacity: 2,
    refillPerSec: 2,
  },
  yandex: {
    minIntervalMs: 250,
    maxConcurrent: 2,
    burstCapacity: 3,
    refillPerSec: 3,
  },
  baidu: {
    minIntervalMs: 300,
    maxConcurrent: 2,
    burstCapacity: 2,
    refillPerSec: 2,
  },
  mymemory: {
    minIntervalMs: 320,
    maxConcurrent: 2,
    burstCapacity: 3,
    refillPerSec: 2.5,
  },
  libretranslate: {
    minIntervalMs: 200,
    maxConcurrent: 3,
    burstCapacity: 4,
    refillPerSec: 4,
  },
  wikimedia: {
    minIntervalMs: 150,
    maxConcurrent: 4,
    burstCapacity: 6,
    refillPerSec: 5,
  },
  byok: {
    minIntervalMs: 80,
    maxConcurrent: 6,
    burstCapacity: 8,
    refillPerSec: 10,
  },
  default: {
    minIntervalMs: 120,
    maxConcurrent: 4,
    burstCapacity: 5,
    refillPerSec: 6,
  },
};

export function normalizePaceProfile(
  partial: Partial<ServicePaceProfile> | undefined,
  fallback: ServicePaceProfile = DEFAULT_SERVICE_PACE_PROFILES.default
): ServicePaceProfile {
  const minIntervalMs =
    typeof partial?.minIntervalMs === "number" && Number.isFinite(partial.minIntervalMs)
      ? Math.max(0, Math.min(30_000, Math.round(partial.minIntervalMs)))
      : fallback.minIntervalMs;
  const maxConcurrent =
    typeof partial?.maxConcurrent === "number" && Number.isFinite(partial.maxConcurrent)
      ? Math.max(1, Math.min(32, Math.round(partial.maxConcurrent)))
      : fallback.maxConcurrent;
  const burstCapacity =
    typeof partial?.burstCapacity === "number" && Number.isFinite(partial.burstCapacity)
      ? Math.max(1, Math.min(64, Math.round(partial.burstCapacity)))
      : fallback.burstCapacity;
  const refillPerSec =
    typeof partial?.refillPerSec === "number" &&
    Number.isFinite(partial.refillPerSec) &&
    partial.refillPerSec > 0
      ? Math.max(0.1, Math.min(100, partial.refillPerSec))
      : fallback.refillPerSec;
  return {
    minIntervalMs,
    maxConcurrent,
    burstCapacity,
    refillPerSec,
  };
}

/**
 * Resolves a logical pacing bucket key from a circuitKey or URL hostname
 * so related endpoints share the same upstream rate budget.
 */
export function resolvePaceBucketKey(hint?: string, url?: string): string {
  const lowerHint = (hint ?? "").trim().toLowerCase();
  if (lowerHint) {
    if (lowerHint === "native:1" || lowerHint === "native:10" || lowerHint.includes("google-free") || lowerHint === "google") {
      return "google";
    }
    if (lowerHint === "native:5" || lowerHint.includes("bing")) {
      return "bing";
    }
    if (lowerHint === "native:31" || lowerHint.includes("deepl")) {
      return "deepl";
    }
    if (lowerHint === "native:32" || lowerHint.includes("mymemory")) {
      return "mymemory";
    }
    if (lowerHint === "native:33" || lowerHint.startsWith("native:33:") || lowerHint.includes("libretranslate")) {
      return "libretranslate";
    }
    if (lowerHint.includes("lens")) {
      return "google-lens";
    }
    if (lowerHint === "native:11" || lowerHint.includes("yandex")) {
      return "yandex";
    }
    if (lowerHint === "native:28" || lowerHint.includes("baidu")) {
      return "baidu";
    }
    if (lowerHint === "native:14" || lowerHint.includes("wikipedia")) {
      return "wikipedia";
    }
    if (lowerHint === "native:30" || lowerHint.includes("papago") || lowerHint.includes("naver")) {
      return "papago";
    }
    if (lowerHint === "native:22" || lowerHint.includes("reverso")) {
      return "reverso";
    }
    if (lowerHint === "native:12" || lowerHint.includes("promt")) {
      return "promt";
    }
    if (lowerHint.includes("wikimedia")) {
      return "wikimedia";
    }
    if (lowerHint.startsWith("ai:") || lowerHint.startsWith("byok:")) {
      return lowerHint;
    }
    return lowerHint;
  }

  if (url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (host.includes("lensfrontend") || host.includes("lens.google")) return "google-lens";
      if (host.includes("translate.google") || host.includes("clients5.google")) return "google";
      if (host.includes("bing.com") || host.includes("microsofttranslator.com") || host.includes("edge.microsoft.com")) {
        return "bing";
      }
      if (host.includes("deepl.com")) return "deepl";
      if (host.includes("mymemory.translated.net")) return "mymemory";
      if (
        host.includes("libretranslate") ||
        host.includes("translate.fedilab.app") ||
        host.includes("lt.vern.cc") ||
        host.includes("translate.terraprint.co")
      ) {
        return "libretranslate";
      }
      if (host.includes("yandex.")) return "yandex";
      if (host.includes("baidu.com")) return "baidu";
      if (host.includes("wikimedia.org")) return "wikimedia";
      return `host:${host}`;
    } catch {
      // ignore malformed url
    }
  }
  return "default";
}

function defaultProfileForBucket(bucketKey: string): ServicePaceProfile {
  if (bucketKey in DEFAULT_SERVICE_PACE_PROFILES) {
    return DEFAULT_SERVICE_PACE_PROFILES[bucketKey];
  }
  if (bucketKey.startsWith("ai:") || bucketKey.startsWith("byok:")) {
    return DEFAULT_SERVICE_PACE_PROFILES.byok;
  }
  return DEFAULT_SERVICE_PACE_PROFILES.default;
}

/**
 * Per-service RequestPacer combining:
 * 1. Concurrency cap (`maxConcurrent`) with FIFO abort-aware wait queue
 * 2. Serialized dispatch spacing (`minIntervalMs`) + token bucket (`burstCapacity` / `refillPerSec`)
 * 3. Dynamic server-driven cooldown via `penalize(serviceKey, retryAfterMs)` so HTTP 429 / Retry-After
 *    pauses sibling requests for the exact service without blocking unrelated providers.
 */
export class RequestPacer {
  private readonly states = new Map<string, InternalServiceState>();
  private readonly customProfiles = new Map<string, ServicePaceProfile>();
  private readonly defaultNow: () => number;
  private readonly defaultSleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: {
    now?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    profiles?: Record<string, Partial<ServicePaceProfile>>;
  } = {}) {
    this.defaultNow = options.now ?? (() => Date.now());
    this.defaultSleep = options.sleep ?? defaultSleepAbortable;
    if (options.profiles) {
      for (const [k, v] of Object.entries(options.profiles)) {
        this.setProfile(k, v);
      }
    }
  }

  public setProfile(serviceKey: string, profile: Partial<ServicePaceProfile>): void {
    const key = serviceKey.trim().toLowerCase() || "default";
    const base = defaultProfileForBucket(key);
    const normalized = normalizePaceProfile(profile, base);
    this.customProfiles.set(key, normalized);
    const existing = this.states.get(key);
    if (existing) {
      existing.profile = normalized;
      existing.tokens = Math.min(existing.tokens, normalized.burstCapacity);
    }
  }

  public getProfile(serviceKey: string): ServicePaceProfile {
    const key = serviceKey.trim().toLowerCase() || "default";
    return this.customProfiles.get(key) ?? defaultProfileForBucket(key);
  }

  private getOrCreateState(serviceKey: string, nowMs: number): InternalServiceState {
    const key = serviceKey.trim().toLowerCase() || "default";
    let state = this.states.get(key);
    if (!state) {
      const profile = this.getProfile(key);
      state = {
        profile,
        tokens: profile.burstCapacity,
        lastRefillAt: nowMs,
        lastDispatchAt: null,
        cooldownUntil: 0,
        inFlight: 0,
        waitQueue: [],
        dispatchLock: Promise.resolve(),
        totalRequests: 0,
        totalThrottled: 0,
        totalWaitMs: 0,
      };
      this.states.set(key, state);
    }
    return state;
  }

  private refillTokens(state: InternalServiceState, nowMs: number): void {
    if (nowMs < state.lastRefillAt) {
      // Defensive guard against backward clock jumps (NTP adjustment or test clock resets)
      state.lastRefillAt = nowMs;
      return;
    }
    if (nowMs === state.lastRefillAt) return;
    const elapsedSec = (nowMs - state.lastRefillAt) / 1000;
    const gained = elapsedSec * state.profile.refillPerSec;
    state.tokens = Math.min(state.profile.burstCapacity, state.tokens + gained);
    state.lastRefillAt = nowMs;
  }

  /**
   * Applies a dynamic cooldown penalty (e.g. from upstream HTTP 429 or Retry-After header)
   * so all sibling callers targeting the same service wait cleanly before dispatching.
   */
  public penalize(serviceKey: string, delayMs: number, nowFn?: () => number): void {
    if (!Number.isFinite(delayMs) || delayMs <= 0) return;
    const nowMs = (nowFn ?? this.defaultNow)();
    const capped = Math.min(120_000, Math.round(delayMs));
    const state = this.getOrCreateState(serviceKey, nowMs);
    state.cooldownUntil = Math.max(state.cooldownUntil, nowMs + capped);
    state.tokens = 0;
    state.lastRefillAt = nowMs;
  }

  /**
   * Acquires a paced execution lease for `serviceKey`. Caller MUST invoke `lease.release()`
   * in a `finally` block.
   */
  public async acquire(
    serviceKey: string,
    options: RequestPacerAcquireOptions = {}
  ): Promise<RequestPacerLease> {
    const key = serviceKey.trim().toLowerCase() || "default";
    const now = options.now ?? this.defaultNow;
    const sleep = options.sleep ?? this.defaultSleep;
    const signal = options.signal;

    if (signal?.aborted) {
      throw new DOMException("Request cancelled.", "AbortError");
    }

    const startMs = now();
    const state = this.getOrCreateState(key, startMs);
    state.totalRequests += 1;

    let didThrottle = false;

    // 1. Concurrency gate (FIFO)
    if (state.inFlight >= state.profile.maxConcurrent) {
      didThrottle = true;
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException("Request cancelled.", "AbortError"));
          return;
        }
        const waiter: Waiter = { resolve, reject };
        if (signal) {
          const onAbort = () => {
            const idx = state.waitQueue.indexOf(waiter);
            if (idx >= 0) state.waitQueue.splice(idx, 1);
            reject(new DOMException("Request cancelled.", "AbortError"));
          };
          signal.addEventListener("abort", onAbort, { once: true });
          waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
        }
        state.waitQueue.push(waiter);
      });
    } else {
      state.inFlight += 1;
    }

    // 2. Serialized dispatch spacing + token bucket + dynamic cooldown
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      const next = state.waitQueue.shift();
      if (next) {
        next.cleanup?.();
        // Hand the active slot directly to the next queued waiter
        next.resolve();
      } else {
        state.inFlight = Math.max(0, state.inFlight - 1);
      }
    };

    try {
      const waitForSlot = async (): Promise<void> => {
        let virtualAdvanceMs = 0;
        while (true) {
          if (signal?.aborted) {
            throw new DOMException("Request cancelled.", "AbortError");
          }
          const rawNow = now();
          const ts = rawNow + virtualAdvanceMs;
          if (state.lastDispatchAt !== null && ts < state.lastDispatchAt) {
            // Clock moved backward relative to previous dispatch; reset spacing baseline safely
            state.lastDispatchAt = null;
          }
          if (state.cooldownUntil > 0 && ts + 120_000 < state.cooldownUntil) {
            state.cooldownUntil = 0;
          }
          this.refillTokens(state, ts);

          const cooldownWait = Math.max(0, state.cooldownUntil - ts);
          const intervalWait =
            state.lastDispatchAt !== null
              ? Math.max(0, state.lastDispatchAt + state.profile.minIntervalMs - ts)
              : 0;
          const tokenWait =
            state.tokens >= 1
              ? 0
              : Math.ceil(((1 - state.tokens) / state.profile.refillPerSec) * 1000);

          const requiredWait = Math.max(cooldownWait, intervalWait, tokenWait);
          if (requiredWait <= 0) {
            state.tokens = Math.max(0, state.tokens - 1);
            state.lastDispatchAt = ts;
            return;
          }
          didThrottle = true;
          await sleep(requiredWait, signal);
          if (now() <= rawNow) {
            // Clock did not advance during sleep (e.g., frozen test clock); advance locally so loop always terminates
            virtualAdvanceMs += requiredWait;
          }
        }
      };

      // Chain on dispatchLock so concurrent requests for the same service reserve distinct ticks
      const prevLock = state.dispatchLock;
      let releaseLock: () => void = () => {};
      state.dispatchLock = new Promise<void>((res) => {
        releaseLock = res;
      });

      try {
        await prevLock;
        await waitForSlot();
      } finally {
        releaseLock();
      }

      const waitedMs = didThrottle ? Math.max(1, Math.round(now() - startMs)) : 0;
      if (didThrottle) {
        state.totalThrottled += 1;
        state.totalWaitMs += waitedMs;
      }

      return {
        serviceKey: key,
        waitedMs,
        released: false,
        release: () => {
          release();
        },
      };
    } catch (err) {
      release();
      throw err;
    }
  }

  public getSnapshot(serviceKey: string, nowFn?: () => number): RequestPacerSnapshot | null {
    const key = serviceKey.trim().toLowerCase() || "default";
    const state = this.states.get(key);
    if (!state) return null;
    const ts = (nowFn ?? this.defaultNow)();
    return {
      serviceKey: key,
      minIntervalMs: state.profile.minIntervalMs,
      maxConcurrent: state.profile.maxConcurrent,
      inFlight: state.inFlight,
      queued: state.waitQueue.length,
      totalRequests: state.totalRequests,
      totalThrottled: state.totalThrottled,
      totalWaitMs: state.totalWaitMs,
      cooldownUntil: state.cooldownUntil > ts ? state.cooldownUntil : null,
      lastDispatchAt: state.lastDispatchAt,
    };
  }

  public listSnapshots(nowFn?: () => number): RequestPacerSnapshot[] {
    const out: RequestPacerSnapshot[] = [];
    for (const key of this.states.keys()) {
      const snap = this.getSnapshot(key, nowFn);
      if (snap) out.push(snap);
    }
    return out.sort((a, b) => b.totalRequests - a.totalRequests);
  }

  public reset(serviceKey?: string): void {
    if (serviceKey) {
      this.states.delete(serviceKey.trim().toLowerCase());
    } else {
      this.states.clear();
    }
  }
}

export const sharedRequestPacer = new RequestPacer();
