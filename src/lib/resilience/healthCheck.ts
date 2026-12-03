import type { AiServiceConfig } from "@/types/ai";
import { isValidHttpUrl } from "@/lib/aiRouting";
import type {
  CircuitEntrySnapshot,
  CircuitState,
  RetryMetricsSnapshot,
} from "./retryPolicy";
import type { HostLatencySnapshot } from "./hostTimeout";
import type { RequestPacerSnapshot } from "./requestPacer";
import type { GoogleFreeHealthSnapshot } from "./googleFreeHealth";
import { translateNow } from "@/lib/i18n/i18nEngine";

export interface BingAuthHealthSummary {
  hasEdgeToken: boolean;
  edgeExpiresInSec: number | null;
  hasWebSession: boolean;
  webExpiresInSec: number | null;
  webHost: string | null;
  refreshCount: number;
  reauthCount: number;
  lastRefreshAt: string | null;
  lastError: string | null;
}

export type HealthStatus = "healthy" | "degraded" | "unhealthy" | "cooldown" | "unknown";

export type HealthServiceKind = "server" | "native" | "ai" | "subsystem";

export interface SubsystemHealth {
  id: string;
  label: string;
  status: HealthStatus;
  detail: string;
  latencyMs?: number;
}

export interface ServiceHealthReport {
  serviceKey: string;
  serviceId?: number;
  aiServiceId?: string;
  label: string;
  kind: HealthServiceKind;
  status: HealthStatus;
  latencyMs: number | null;
  httpStatus: number | null;
  checkedAt: string;
  lastSuccessAt: string | null;
  consecutiveFailures: number;
  retryAfterMs: number | null;
  retryAfterUntil: number | null;
  circuitState: CircuitState;
  attempts: number;
  message: string;
  detail?: string;
}

export interface SystemHealthSnapshot {
  status: "healthy" | "degraded" | "unhealthy";
  version: string;
  checkedAt: string;
  uptimeSec: number;
  serverLatencyMs: number;
  runtime: "tauri-rust" | "express-server" | "web-client";
  subsystems: SubsystemHealth[];
  circuits: CircuitEntrySnapshot[];
  retryMetrics: RetryMetricsSnapshot;
  providers: ServiceHealthReport[];
  hostTimeouts?: HostLatencySnapshot[];
  pacer?: RequestPacerSnapshot[];
  googleFree?: GoogleFreeHealthSnapshot;
  bingAuth?: BingAuthHealthSummary;
}

export const DEGRADED_LATENCY_THRESHOLD_MS = 2_500;

/**
 * Classifies health status from probe outcome, latency, HTTP status, Retry-After, and circuit state.
 */
export function evaluateHealthStatus(params: {
  ok: boolean;
  latencyMs: number | null;
  httpStatus: number | null;
  retryAfterMs?: number | null;
  circuitState?: CircuitState;
  consecutiveFailures?: number;
}): HealthStatus {
  if (params.circuitState === "open") return "cooldown";
  if (params.httpStatus === 429 || (typeof params.retryAfterMs === "number" && params.retryAfterMs > 0)) {
    return "cooldown";
  }
  if (!params.ok) {
    return "unhealthy";
  }
  if (
    (params.latencyMs !== null && params.latencyMs >= DEGRADED_LATENCY_THRESHOLD_MS) ||
    params.circuitState === "half-open"
  ) {
    return "degraded";
  }
  return "healthy";
}

export function aggregateSystemHealth(
  subsystems: SubsystemHealth[],
  providers: ServiceHealthReport[] = []
): "healthy" | "degraded" | "unhealthy" {
  const hasCriticalFailure = subsystems.some((s) => s.status === "unhealthy");
  if (hasCriticalFailure) return "unhealthy";

  const hasSubsystemDegraded = subsystems.some(
    (s) => s.status === "degraded" || s.status === "cooldown"
  );
  const hasProviderIssue = providers.some(
    (p) => p.status === "unhealthy" || p.status === "degraded" || p.status === "cooldown"
  );
  if (hasSubsystemDegraded || hasProviderIssue) return "degraded";
  return "healthy";
}

/* -------------------------------------------------------------------------- */
/*  Safe Probe URL Guard (SSRF protection for server-side health checks)      */
/* -------------------------------------------------------------------------- */

const BLOCKED_METADATA_HOSTS = new Set<string>([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
  "100.100.100.200", // Alibaba Cloud metadata
  "0.0.0.0",
  "[::]",
  "::",
]);

/**
 * Blocks cloud instance metadata and link-local addresses for outbound server probes.
 * Local loopback (`localhost` / `127.0.0.1`) is allowed only when `allowLoopback` is true
 * (needed for local Ollama / LM Studio BYOK providers configured by the user).
 */
export function isBlockedProbeHost(
  hostname: string,
  options: { allowLoopback?: boolean } = {}
): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (BLOCKED_METADATA_HOSTS.has(h)) return true;

  // Link-local IPv4 (169.254.0.0/16) and IPv6 link-local (fe80::/10)
  if (h.startsWith("169.254.") || h.startsWith("fe80:") || h.startsWith("::ffff:169.254.")) {
    return true;
  }

  // Loopback check
  const isLoopback =
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "::1" ||
    h === "127.0.0.1" ||
    h.startsWith("127.");
  if (isLoopback && !options.allowLoopback) {
    return true;
  }

  return false;
}

export function validateProbeUrl(
  rawUrl: string,
  options: { allowLoopback?: boolean } = {}
): { ok: true; url: string } | { ok: false; reason: string } {
  if (!isValidHttpUrl(rawUrl)) {
    return {
      ok: false,
      reason: translateNow(
        "ui_services.probe_err_invalid_url",
        undefined,
        "Invalid URL (use http:// or https://)."
      ),
    };
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (isBlockedProbeHost(parsed.hostname, options)) {
      return {
        ok: false,
        reason: translateNow(
          "ui_services.probe_err_blocked_host",
          { host: parsed.hostname },
          `Host blocked by security policy (${parsed.hostname}).`
        ),
      };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return {
      ok: false,
      reason: translateNow("ui_services.probe_err_malformed_url", undefined, "Malformed URL."),
    };
  }
}

/* -------------------------------------------------------------------------- */
/*  Lightweight Zero-Token AI Service Health Probe Builder                    */
/* -------------------------------------------------------------------------- */

export interface AiHealthProbeSpec {
  url: string;
  method: "GET" | "HEAD";
  headers: Record<string, string>;
  /** Status codes considered reachable/healthy for this lightweight probe. */
  acceptedStatuses: number[];
  probeLabel: string;
}

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function buildProbeAuthHeaders(service: AiServiceConfig): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const key = (service.apiKey || "").trim();
  if (key && service.authMode !== "none" && service.authMode !== "query-key") {
    switch (service.authMode) {
      case "bearer":
        headers["Authorization"] = `Bearer ${key}`;
        break;
      case "x-api-key":
        if (
          service.apiFormat === "gemini" ||
          service.apiFormat === "gemini-search" ||
          service.apiFormat === "gemini-audio" ||
          service.apiFormat === "gemini-tts"
        ) {
          headers["x-goog-api-key"] = key;
        } else {
          headers["x-api-key"] = key;
        }
        break;
      case "api-key":
        headers["api-key"] = key;
        break;
      case "token":
        headers["Authorization"] = `Token ${key}`;
        break;
      case "xi-api-key":
        headers["xi-api-key"] = key;
        break;
      case "subscription-token":
        headers["X-Subscription-Token"] = key;
        break;
      case "ocp-apim-key":
        headers["Ocp-Apim-Subscription-Key"] = key;
        break;
      case "basic":
        headers["Authorization"] = `Basic ${key}`;
        break;
      case "header-custom": {
        const hdrName = service.authHeaderName?.trim() || "Authorization";
        headers[hdrName] = key;
        break;
      }
    }
  }
  return headers;
}

/**
 * Builds a lightweight, zero-token HTTP probe for any BYOK AI service format.
 * Avoids billing inference tokens during routine health checks while verifying
 * DNS, TLS, reachability, rate limits (429 + Retry-After), and auth validity (401/403).
 */
export function buildAiHealthProbe(service: AiServiceConfig): AiHealthProbeSpec {
  const baseUrl = stripTrailingSlash(service.baseUrl);
  const headers = buildProbeAuthHeaders(service);
  const fmt = service.apiFormat;

  const appendKey = (u: string): string => {
    const key = (service.apiKey || "").trim();
    if (!key || service.authMode !== "query-key") return u;
    const sep = u.includes("?") ? "&" : "?";
    return `${u}${sep}key=${encodeURIComponent(key)}`;
  };

  if (fmt === "ollama") {
    return {
      url: `${baseUrl}/api/tags`,
      method: "GET",
      headers,
      acceptedStatuses: [200],
      probeLabel: "GET /api/tags",
    };
  }

  if (
    fmt === "gemini" ||
    fmt === "gemini-search" ||
    fmt === "gemini-audio" ||
    fmt === "gemini-tts"
  ) {
    return {
      url: appendKey(`${baseUrl}/models`),
      method: "GET",
      headers,
      acceptedStatuses: [200],
      probeLabel: "GET /models",
    };
  }

  if (fmt === "anthropic") {
    return {
      url: `${baseUrl}/models`,
      method: "GET",
      headers: {
        ...headers,
        "anthropic-version": service.apiVersion?.trim() || "2023-06-01",
      },
      acceptedStatuses: [200],
      probeLabel: "GET /models",
    };
  }

  if (
    fmt === "openai-chat" ||
    fmt === "openai-responses" ||
    fmt === "openai-web-search" ||
    fmt === "openai-whisper" ||
    fmt === "openai-tts" ||
    fmt === "mistral-ocr" ||
    fmt === "cohere"
  ) {
    const modelsUrl = baseUrl.endsWith("/models") ? baseUrl : `${baseUrl}/models`;
    return {
      url: modelsUrl,
      method: "GET",
      headers,
      acceptedStatuses: [200],
      probeLabel: "GET /models",
    };
  }

  if (fmt === "elevenlabs-tts" || fmt === "elevenlabs-stt") {
    return {
      url: `${baseUrl}/models`,
      method: "GET",
      headers,
      acceptedStatuses: [200],
      probeLabel: "GET /models",
    };
  }

  // Dedicated search / OCR / speech / custom endpoints: lightweight HEAD or GET reachability probe
  return {
    url: appendKey(baseUrl),
    method: "HEAD",
    headers,
    // HEAD on POST-only APIs often returns 405 Method Not Allowed when the server is reachable & healthy
    acceptedStatuses: [200, 204, 405],
    probeLabel: "HEAD endpoint",
  };
}

export function formatHealthStatusLabel(status: HealthStatus): string {
  switch (status) {
    case "healthy":
      return translateNow("ui_services.status_healthy", undefined, "Healthy");
    case "degraded":
      return translateNow("ui_services.status_degraded", undefined, "Degraded");
    case "cooldown":
      return translateNow("ui_services.status_cooldown", undefined, "Cooldown (429/CB)");
    case "unhealthy":
      return translateNow("ui_services.status_unavailable", undefined, "Unavailable");
    default:
      return translateNow("ui_services.status_unchecked", undefined, "Unchecked");
  }
}
