import {
  extractRetryAfterMs,
  resilientFetch,
  type FetchLike,
} from "./retryPolicy";
import { translateNow } from "@/lib/i18n/i18nEngine";

export type GoogleFreeEndpointStatus = "healthy" | "degraded" | "bypassed" | "unknown";

export interface GoogleFreeMirrorSnapshot {
  id: string;
  host: string;
  status: GoogleFreeEndpointStatus;
  latencyMs: number | null;
  httpStatus: number | null;
  consecutiveFailures: number;
  bypassedUntil: number | null;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface GoogleFreeHealthSnapshot {
  status: GoogleFreeEndpointStatus;
  bypassActive: boolean;
  bypassReason: string | null;
  bypassUntil: number | null;
  activeMirrorHost: string | null;
  lastProbeAt: string | null;
  lastLatencyMs: number | null;
  mirrors: GoogleFreeMirrorSnapshot[];
}

export interface GoogleFreeProbeOptions {
  preferredDomain?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  now?: () => number;
  signal?: AbortSignal;
}

interface InternalMirrorState {
  id: string;
  host: string;
  path: string;
  status: GoogleFreeEndpointStatus;
  latencyMs: number | null;
  httpStatus: number | null;
  consecutiveFailures: number;
  bypassedUntil: number;
  lastCheckedAt: string | null;
  lastError: string | null;
}

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const BASE_BYPASS_COOLDOWN_MS = 60_000;
const MAX_BYPASS_COOLDOWN_MS = 5 * 60_000;
const DEGRADED_LATENCY_MS = 2_500;
const FAILURE_THRESHOLD_FOR_BYPASS = 2;

export function sanitizeGoogleDomainSuffix(raw?: string): string {
  const cleaned = (raw ?? "com").trim().toLowerCase();
  if (/^[a-z]{2,3}(?:\.[a-z]{2})?$/.test(cleaned)) {
    return cleaned;
  }
  return "com";
}

/**
 * Inspects a raw response from Google Translate's free endpoint to detect silent
 * soft-blocks (CAPTCHA / `sorry/index` HTML walls / empty payloads) even when HTTP 200 is returned.
 */
export function inspectGoogleFreeResponse(params: {
  status: number;
  contentType: string;
  body: string;
}): { ok: boolean; isCaptchaOrBlocked: boolean; reason: string; translatedText: string } {
  const { status, contentType, body } = params;
  const trimmed = (body || "").trim();
  const lowerCt = (contentType || "").toLowerCase();

  if (status === 429 || status === 503) {
    return {
      ok: false,
      isCaptchaOrBlocked: true,
      reason: translateNow(
        "ui_services.gfree_err_rate_limited",
        { status },
        `Google free endpoint rate-limited requests (HTTP ${status}).`
      ),
      translatedText: "",
    };
  }

  if (status < 200 || status >= 300) {
    return {
      ok: false,
      isCaptchaOrBlocked: status === 403,
      reason: translateNow(
        "ui_services.gfree_err_http",
        { status },
        `Google free endpoint returned HTTP ${status}.`
      ),
      translatedText: "",
    };
  }

  if (
    lowerCt.includes("text/html") ||
    trimmed.startsWith("<!DOCTYPE") ||
    trimmed.startsWith("<html") ||
    /sorry\/index|unusual traffic|recaptcha|detected unusual/i.test(trimmed.slice(0, 1500))
  ) {
    return {
      ok: false,
      isCaptchaOrBlocked: true,
      reason: translateNow(
        "ui_services.gfree_err_captcha",
        undefined,
        "Google free endpoint returned a verification/CAPTCHA page (bypass enabled)."
      ),
      translatedText: "",
    };
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    // Format 1: translate_a/single -> [[[translated, source, ...], ...], ...]
    if (Array.isArray(parsed)) {
      if (Array.isArray(parsed[0])) {
        const segments: string[] = [];
        for (const item of parsed[0]) {
          if (Array.isArray(item) && typeof item[0] === "string") {
            segments.push(item[0]);
          }
        }
        const joined = segments.join("").trim();
        if (joined.length > 0) {
          return { ok: true, isCaptchaOrBlocked: false, reason: "OK", translatedText: joined };
        }
      }
      // Format 2: clients5.google.com/translate_a/t -> ["translated"] or [["translated", "en"]]
      if (typeof parsed[0] === "string" && parsed[0].trim()) {
        return {
          ok: true,
          isCaptchaOrBlocked: false,
          reason: "OK",
          translatedText: parsed[0].trim(),
        };
      }
      if (Array.isArray(parsed[0]) && typeof parsed[0][0] === "string" && parsed[0][0].trim()) {
        return {
          ok: true,
          isCaptchaOrBlocked: false,
          reason: "OK",
          translatedText: parsed[0][0].trim(),
        };
      }
    }
    return {
      ok: false,
      isCaptchaOrBlocked: false,
      reason: translateNow(
        "ui_services.gfree_err_no_translation",
        undefined,
        "Google free endpoint JSON response does not contain a valid translation."
      ),
      translatedText: "",
    };
  } catch {
    return {
      ok: false,
      isCaptchaOrBlocked: false,
      reason: translateNow(
        "ui_services.gfree_err_invalid_json",
        undefined,
        "Google free endpoint response is not valid JSON."
      ),
      translatedText: "",
    };
  }
}

/**
 * Manages health probing, CAPTCHA/429 detection, mirror failover, and automatic
 * cooldown bypass for Google Translate's free endpoints.
 */
export class GoogleFreeHealthManager {
  private readonly mirrors = new Map<string, InternalMirrorState>();
  private readonly defaultNow: () => number;
  private lastProbeAt: string | null = null;
  private manualBypassUntil = 0;
  private manualBypassReason: string | null = null;

  constructor(options: { now?: () => number; preferredDomain?: string } = {}) {
    this.defaultNow = options.now ?? (() => Date.now());
    this.ensureMirrors(options.preferredDomain);
  }

  private ensureMirrors(preferredDomain?: string): InternalMirrorState[] {
    const dom = sanitizeGoogleDomainSuffix(preferredDomain);
    const definitions: Array<{ id: string; host: string; path: string }> = [
      {
        id: "googleapis",
        host: "translate.googleapis.com",
        path: "/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=ok",
      },
      {
        id: `google-${dom}`,
        host: `translate.google.${dom}`,
        path: "/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=ok",
      },
      {
        id: "clients5",
        host: "clients5.google.com",
        path: "/translate_a/t?client=dict-chrome-ex&sl=en&tl=pt&q=ok",
      },
    ];

    const list: InternalMirrorState[] = [];
    for (const def of definitions) {
      let existing = this.mirrors.get(def.id);
      if (!existing) {
        existing = {
          id: def.id,
          host: def.host,
          path: def.path,
          status: "unknown",
          latencyMs: null,
          httpStatus: null,
          consecutiveFailures: 0,
          bypassedUntil: 0,
          lastCheckedAt: null,
          lastError: null,
        };
        this.mirrors.set(def.id, existing);
      }
      list.push(existing);
    }
    return list;
  }

  public setManualBypass(durationMs: number, reason?: string): void {
    const nowMs = this.defaultNow();
    if (durationMs <= 0) {
      this.manualBypassUntil = 0;
      this.manualBypassReason = null;
      return;
    }
    this.manualBypassUntil = nowMs + Math.min(MAX_BYPASS_COOLDOWN_MS, Math.round(durationMs));
    this.manualBypassReason =
      reason ?? translateNow("ui_services.gfree_manual_bypass", undefined, "Manual bypass active.");
  }

  public clearBypass(): void {
    this.manualBypassUntil = 0;
    this.manualBypassReason = null;
    for (const m of this.mirrors.values()) {
      m.bypassedUntil = 0;
      m.consecutiveFailures = 0;
      m.lastError = null;
      if (m.status === "bypassed") {
        m.status = "unknown";
      }
    }
  }

  /**
   * Returns whether ALL free Google Translate endpoints should currently be bypassed.
   */
  public shouldBypass(preferredDomain?: string, nowFn?: () => number): {
    bypass: boolean;
    reason: string | null;
    until: number | null;
    recommendedHost: string | null;
  } {
    const ts = (nowFn ?? this.defaultNow)();
    if (this.manualBypassUntil > ts) {
      return {
        bypass: true,
        reason:
          this.manualBypassReason ??
          translateNow("ui_services.gfree_manual_bypass", undefined, "Manual bypass active."),
        until: this.manualBypassUntil,
        recommendedHost: null,
      };
    }

    const mirrors = this.ensureMirrors(preferredDomain);
    const available = mirrors.filter((m) => m.bypassedUntil <= ts);
    if (available.length > 0) {
      // Prefer healthy mirrors with lowest latency, then unknown mirrors
      available.sort((a, b) => {
        const score = (s: GoogleFreeEndpointStatus): number =>
          s === "healthy" ? 0 : s === "unknown" ? 1 : s === "degraded" ? 2 : 3;
        const diff = score(a.status) - score(b.status);
        if (diff !== 0) return diff;
        return (a.latencyMs ?? 9999) - (b.latencyMs ?? 9999);
      });
      return {
        bypass: false,
        reason: null,
        until: null,
        recommendedHost: available[0].host,
      };
    }

    const soonestUntil = Math.min(...mirrors.map((m) => m.bypassedUntil));
    const lastErr =
      mirrors.find((m) => m.lastError)?.lastError ??
      translateNow(
        "ui_services.gfree_all_cooldown",
        undefined,
        "All Google free endpoints are in cooldown."
      );
    return {
      bypass: true,
      reason: lastErr,
      until: soonestUntil > ts ? soonestUntil : null,
      recommendedHost: null,
    };
  }

  public recordSuccess(host: string, latencyMs: number, httpStatus = 200, nowFn?: () => number): void {
    const ts = (nowFn ?? this.defaultNow)();
    const mirror = this.findMirrorByHost(host);
    if (!mirror) return;
    mirror.consecutiveFailures = 0;
    mirror.bypassedUntil = 0;
    mirror.lastError = null;
    mirror.httpStatus = httpStatus;
    mirror.latencyMs = Math.max(1, Math.round(latencyMs));
    mirror.lastCheckedAt = new Date(ts).toISOString();
    mirror.status = latencyMs >= DEGRADED_LATENCY_MS ? "degraded" : "healthy";
  }

  public recordFailure(
    host: string,
    params: {
      reason: string;
      httpStatus?: number | null;
      isCaptchaOrRateLimit?: boolean;
      retryAfterMs?: number | null;
      nowFn?: () => number;
    }
  ): void {
    const ts = (params.nowFn ?? this.defaultNow)();
    const mirror = this.findMirrorByHost(host);
    if (!mirror) return;
    mirror.consecutiveFailures += 1;
    mirror.httpStatus = params.httpStatus ?? null;
    mirror.lastError = params.reason;
    mirror.lastCheckedAt = new Date(ts).toISOString();

    const shouldActivateBypass =
      Boolean(params.isCaptchaOrRateLimit) ||
      mirror.consecutiveFailures >= FAILURE_THRESHOLD_FOR_BYPASS;

    if (shouldActivateBypass) {
      const escalating = Math.min(
        MAX_BYPASS_COOLDOWN_MS,
        BASE_BYPASS_COOLDOWN_MS * Math.pow(2, Math.max(0, mirror.consecutiveFailures - 1))
      );
      const cooldownMs =
        typeof params.retryAfterMs === "number" && params.retryAfterMs > 0
          ? Math.min(MAX_BYPASS_COOLDOWN_MS, Math.max(params.retryAfterMs, 5_000))
          : escalating;
      mirror.bypassedUntil = ts + cooldownMs;
      mirror.status = "bypassed";
    } else {
      mirror.status = "degraded";
    }
  }

  private findMirrorByHost(host: string): InternalMirrorState | null {
    const clean = host.trim().toLowerCase();
    for (const m of this.mirrors.values()) {
      if (m.host.toLowerCase() === clean) return m;
    }
    return null;
  }

  /**
   * Executes a real lightweight health-check probe against the Google free translate mirrors.
   * Stops early as soon as a healthy primary mirror responds, or probes fallback mirrors when blocked.
   */
  public async probe(options: GoogleFreeProbeOptions = {}): Promise<GoogleFreeHealthSnapshot> {
    const now = options.now ?? this.defaultNow;
    const mirrors = this.ensureMirrors(options.preferredDomain);
    const timeoutMs = Math.max(1_500, Math.min(10_000, options.timeoutMs ?? 5_000));
    this.lastProbeAt = new Date(now()).toISOString();

    for (const mirror of mirrors) {
      const url = `https://${mirror.host}${mirror.path}`;
      const started = now();
      try {
        const fetched = await resilientFetch(
          url,
          {
            method: "GET",
            headers: {
              Accept: "application/json, text/plain, */*",
              "User-Agent": DEFAULT_USER_AGENT,
            },
          },
          {
            fetchImpl: options.fetchImpl,
            signal: options.signal,
            now,
            policy: {
              timeoutMs,
              maxRetries: 0,
              circuitBreakerEnabled: false,
            },
            pacer: null,
          }
        );

        const latencyMs = Math.max(1, now() - started);
        const retryAfterMs = extractRetryAfterMs(fetched.response.headers, now());
        const contentType = fetched.response.headers.get("content-type") ?? "";
        const body = await fetched.response.text();
        const verdict = inspectGoogleFreeResponse({
          status: fetched.response.status,
          contentType,
          body,
        });

        if (verdict.ok) {
          this.recordSuccess(mirror.host, latencyMs, fetched.response.status, now);
          // Primary mirror is healthy; no need to hammer remaining mirrors
          break;
        }

        this.recordFailure(mirror.host, {
          reason: verdict.reason,
          httpStatus: fetched.response.status,
          isCaptchaOrRateLimit: verdict.isCaptchaOrBlocked,
          retryAfterMs,
          nowFn: now,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.recordFailure(mirror.host, {
          reason: msg,
          httpStatus: null,
          isCaptchaOrRateLimit: /429|captcha/i.test(msg),
          nowFn: now,
        });
      }
    }

    return this.getSnapshot(options.preferredDomain, now);
  }

  public getSnapshot(preferredDomain?: string, nowFn?: () => number): GoogleFreeHealthSnapshot {
    const ts = (nowFn ?? this.defaultNow)();
    const mirrors = this.ensureMirrors(preferredDomain);
    const decision = this.shouldBypass(preferredDomain, () => ts);

    const mirrorSnapshots: GoogleFreeMirrorSnapshot[] = mirrors.map((m) => {
      const stillBypassed = m.bypassedUntil > ts;
      const effectiveStatus: GoogleFreeEndpointStatus =
        m.status === "bypassed" && !stillBypassed ? "degraded" : m.status;
      return {
        id: m.id,
        host: m.host,
        status: effectiveStatus,
        latencyMs: m.latencyMs,
        httpStatus: m.httpStatus,
        consecutiveFailures: m.consecutiveFailures,
        bypassedUntil: stillBypassed ? m.bypassedUntil : null,
        lastCheckedAt: m.lastCheckedAt,
        lastError: m.lastError,
      };
    });

    const activeMirror = decision.recommendedHost
      ? mirrorSnapshots.find((m) => m.host === decision.recommendedHost) ?? null
      : null;

    let overallStatus: GoogleFreeEndpointStatus = "unknown";
    if (decision.bypass) {
      overallStatus = "bypassed";
    } else if (activeMirror?.status === "healthy") {
      overallStatus = "healthy";
    } else if (mirrorSnapshots.some((m) => m.status === "degraded" || m.status === "bypassed")) {
      overallStatus = "degraded";
    }

    return {
      status: overallStatus,
      bypassActive: decision.bypass,
      bypassReason: decision.reason,
      bypassUntil: decision.until,
      activeMirrorHost: decision.recommendedHost,
      lastProbeAt: this.lastProbeAt,
      lastLatencyMs: activeMirror?.latencyMs ?? null,
      mirrors: mirrorSnapshots,
    };
  }
}

export const sharedGoogleFreeHealth = new GoogleFreeHealthManager();
