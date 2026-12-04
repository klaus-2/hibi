import { translateNow } from "@/lib/i18n/i18nEngine";

export type HostMatchType =
  | "exact-host-port"
  | "exact-host"
  | "wildcard-subdomain"
  | "fallback";

export interface HostTimeoutRule {
  id: string;
  /** Canonical pattern: "api.openai.com", "localhost:11434", "[::1]:11434", or "*.googleapis.com". */
  pattern: string;
  /** Per-attempt timeout in milliseconds (1,000..180,000). */
  timeoutMs: number;
  /** Optional total budget across retries in milliseconds (>= timeoutMs, max 300,000). */
  totalBudgetMs?: number;
  enabled: boolean;
  note?: string;
}

export interface ResolvedHostTimeout {
  host: string;
  port: number | null;
  timeoutMs: number;
  totalBudgetMs: number | null;
  source: "host-rule" | "fallback";
  matchedRule: HostTimeoutRule | null;
  matchType: HostMatchType;
}

export interface HostTimeoutValidationResult {
  ok: true;
  pattern: string;
  matchType: Exclude<HostMatchType, "fallback">;
}

export interface HostTimeoutValidationError {
  ok: false;
  reason: string;
}

export interface HostTimeoutPreset {
  pattern: string;
  timeoutMs: number;
  note: string;
}

export interface HostLatencySnapshot {
  hostKey: string;
  requests: number;
  timeouts: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  lastAppliedTimeoutMs: number;
  lastRulePattern: string | null;
  lastSeenAt: string;
}

export const MIN_HOST_TIMEOUT_MS = 1_000;
export const MAX_HOST_TIMEOUT_MS = 180_000;
export const MAX_HOST_BUDGET_MS = 300_000;
export const MAX_HOST_TIMEOUT_RULES = 50;
const MAX_PATTERN_LENGTH = 253;
const MAX_NOTE_LENGTH = 80;

export const HOST_TIMEOUT_PRESETS: readonly HostTimeoutPreset[] = [
  { pattern: "localhost:11434", timeoutMs: 60_000, note: "Local Ollama (model load)" },
  { pattern: "127.0.0.1:1234", timeoutMs: 60_000, note: "Local LM Studio" },
  { pattern: "api.openai.com", timeoutMs: 30_000, note: "OpenAI / Reasoning" },
  { pattern: "api.anthropic.com", timeoutMs: 30_000, note: "Anthropic Claude" },
  { pattern: "*.googleapis.com", timeoutMs: 12_000, note: "Google Translate & Gemini" },
  { pattern: "*.deepl.com", timeoutMs: 10_000, note: "Fast DeepL" },
];

const HOST_TIMEOUT_PRESET_NOTE_KEYS: Record<string, { key: string; defaultNote: string }> = {
  "localhost:11434": { key: "ui_services.host_preset_ollama", defaultNote: "Local Ollama (model load)" },
  "127.0.0.1:1234": { key: "ui_services.host_preset_lmstudio", defaultNote: "Local LM Studio" },
  "api.openai.com": { key: "ui_services.host_preset_openai", defaultNote: "OpenAI / Reasoning" },
  "api.anthropic.com": { key: "ui_services.host_preset_anthropic", defaultNote: "Anthropic Claude" },
  "*.googleapis.com": { key: "ui_services.host_preset_google", defaultNote: "Google Translate & Gemini" },
  "*.deepl.com": { key: "ui_services.host_preset_deepl", defaultNote: "Fast DeepL" },
};

export function getLocalizedHostTimeoutPresetNote(pattern: string, note: string): string {
  const entry = HOST_TIMEOUT_PRESET_NOTE_KEYS[pattern];
  if (entry && note === entry.defaultNote) {
    return translateNow(entry.key, undefined, entry.defaultNote);
  }
  return note;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function isValidIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return false;
  }
  return true;
}

function isValidIpv6Literal(inner: string): boolean {
  if (!inner || inner.length > 45) return false;
  if (!/^[0-9a-f:.]+$/i.test(inner)) return false;
  return inner.includes(":");
}

function isValidHostname(host: string): boolean {
  if (!host || host.length > MAX_PATTERN_LENGTH) return false;
  if (host === "localhost") return true;
  if (isValidIpv4(host)) return true;
  const labels = host.split(".");
  if (labels.some((l) => l.length === 0 || l.length > 63)) return false;
  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) {
      return false;
    }
  }
  return true;
}

function parsePort(rawPort: string): number | null {
  if (!/^\d{1,5}$/.test(rawPort)) return null;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return port;
}

/**
 * Validates and normalizes a user-supplied host pattern without dynamic RegExp (O(n), ReDoS-safe).
 * Accepts:
 * - Full URLs ("https://api.openai.com/v1/chat" -> "api.openai.com", "http://localhost:11434/api" -> "localhost:11434")
 * - Exact hostnames ("api.openai.com", "localhost", "127.0.0.1")
 * - Exact host:port ("localhost:11434", "127.0.0.1:8080", "[::1]:11434")
 * - Leading single-wildcard subdomains ("*.openai.com", "*.googleapis.com") with at least 2 domain labels
 */
export function validateHostPattern(
  rawInput: string
): HostTimeoutValidationResult | HostTimeoutValidationError {
  if (typeof rawInput !== "string") {
    return {
      ok: false,
      reason: translateNow("ui_services.host_err_invalid", undefined, "Enter a valid host or pattern."),
    };
  }
  let value = rawInput.trim().toLowerCase();
  if (!value) {
    return {
      ok: false,
      reason: translateNow(
        "ui_services.host_err_empty",
        undefined,
        "Enter a host (e.g. api.openai.com or *.googleapis.com)."
      ),
    };
  }
  if (value.length > 512) {
    return {
      ok: false,
      reason: translateNow(
        "ui_services.host_err_too_long",
        undefined,
        "Host pattern exceeds the maximum allowed length."
      ),
    };
  }
  if (/\s/.test(value)) {
    return {
      ok: false,
      reason: translateNow(
        "ui_services.host_err_spaces",
        undefined,
        "Host pattern cannot contain spaces."
      ),
    };
  }

  // If user pasted a full URL (http:// or https://), extract hostname (+ explicit port if present)
  if (/^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      const cleanHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
      if (parsed.port) {
        const isIpv6 = cleanHost.includes(":") && !cleanHost.startsWith("[");
        value = isIpv6 ? `[${cleanHost}]:${parsed.port}` : `${cleanHost}:${parsed.port}`;
      } else {
        value = cleanHost;
      }
    } catch {
      return {
        ok: false,
        reason: translateNow(
          "ui_services.host_err_invalid_url",
          undefined,
          "Invalid URL. Use a host like api.openai.com or localhost:11434."
        ),
      };
    }
  } else if (value.includes("/") || value.includes("?") || value.includes("#") || value.includes("@")) {
    return {
      ok: false,
      reason: translateNow(
        "ui_services.host_err_host_only",
        undefined,
        "Enter only the host (without path, query, or credentials), or paste a full http(s):// URL."
      ),
    };
  }

  // Strip trailing DNS root dot
  if (!value.includes(":")) {
    value = value.replace(/\.+$/, "");
  }

  // 1. Wildcard subdomain: "*.example.com"
  if (value.startsWith("*.")) {
    const suffix = value.slice(2).replace(/\.+$/, "");
    if (suffix.includes("*") || suffix.includes(":")) {
      return {
        ok: false,
        reason: translateNow(
          "ui_services.host_err_wildcard_format",
          undefined,
          "Use only a single leading wildcard in *.domain.com format (without a port)."
        ),
      };
    }
    const labels = suffix.split(".");
    if (labels.length < 2 || !isValidHostname(suffix) || isValidIpv4(suffix)) {
      return {
        ok: false,
        reason: translateNow(
          "ui_services.host_err_wildcard_labels",
          undefined,
          "Wildcard patterns require a domain with at least two labels (e.g. *.openai.com)."
        ),
      };
    }
    return {
      ok: true,
      pattern: `*.${suffix}`,
      matchType: "wildcard-subdomain",
    };
  }

  if (value.includes("*")) {
    return {
      ok: false,
      reason: translateNow(
        "ui_services.host_err_wildcard_position",
        undefined,
        "Wildcard is only allowed at the start of the subdomain (e.g. *.googleapis.com)."
      ),
    };
  }

  // 2. Bracketed IPv6 with optional port: "[::1]:11434" or "[::1]"
  if (value.startsWith("[")) {
    const closeIdx = value.indexOf("]");
    if (closeIdx <= 1) {
      return {
        ok: false,
        reason: translateNow(
          "ui_services.host_err_ipv6_brackets",
          undefined,
          "Invalid IPv6 address (use [::1] or [::1]:11434)."
        ),
      };
    }
    const inner = value.slice(1, closeIdx);
    if (!isValidIpv6Literal(inner)) {
      return {
        ok: false,
        reason: translateNow("ui_services.host_err_ipv6", undefined, "Invalid IPv6 address."),
      };
    }
    const rest = value.slice(closeIdx + 1);
    if (!rest) {
      return { ok: true, pattern: `[${inner}]`, matchType: "exact-host" };
    }
    if (!rest.startsWith(":")) {
      return {
        ok: false,
        reason: translateNow(
          "ui_services.host_err_ipv6_trailing",
          undefined,
          "Invalid format after IPv6 address."
        ),
      };
    }
    const port = parsePort(rest.slice(1));
    if (port === null) {
      return {
        ok: false,
        reason: translateNow(
          "ui_services.host_err_port",
          undefined,
          "Invalid port (use a number between 1 and 65535)."
        ),
      };
    }
    return { ok: true, pattern: `[${inner}]:${port}`, matchType: "exact-host-port" };
  }

  // 3. Exact host:port (single colon)
  const firstColon = value.indexOf(":");
  if (firstColon > 0 && value.indexOf(":", firstColon + 1) === -1) {
    const hostPart = value.slice(0, firstColon).replace(/\.+$/, "");
    const portPart = value.slice(firstColon + 1);
    const port = parsePort(portPart);
    if (port === null) {
      return {
        ok: false,
        reason: translateNow(
          "ui_services.host_err_port",
          undefined,
          "Invalid port (use a number between 1 and 65535)."
        ),
      };
    }
    if (!isValidHostname(hostPart)) {
      return {
        ok: false,
        reason: translateNow(
          "ui_services.host_err_hostname_before_port",
          undefined,
          "Invalid hostname before port."
        ),
      };
    }
    return {
      ok: true,
      pattern: `${hostPart}:${port}`,
      matchType: "exact-host-port",
    };
  }

  // 4. Bare IPv6 literal (multiple colons without brackets)
  if (value.includes(":")) {
    if (isValidIpv6Literal(value)) {
      return { ok: true, pattern: `[${value}]`, matchType: "exact-host" };
    }
    return {
      ok: false,
      reason: translateNow("ui_services.host_err_host_or_port", undefined, "Invalid host or port."),
    };
  }

  // 5. Exact hostname / IPv4
  if (!isValidHostname(value)) {
    return {
      ok: false,
      reason: translateNow(
        "ui_services.host_err_hostname",
        undefined,
        "Invalid hostname (e.g. api.openai.com or localhost)."
      ),
    };
  }

  return {
    ok: true,
    pattern: value,
    matchType: "exact-host",
  };
}

export function normalizeHostTimeoutRule(
  raw: unknown,
  fallbackId?: string
): HostTimeoutRule | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const rawPattern = typeof rec.pattern === "string" ? rec.pattern : "";
  const validated = validateHostPattern(rawPattern);
  if (!validated.ok) return null;

  const timeoutMs = clampInt(
    rec.timeoutMs,
    MIN_HOST_TIMEOUT_MS,
    MAX_HOST_TIMEOUT_MS,
    15_000
  );
  const rawBudget = rec.totalBudgetMs;
  const totalBudgetMs =
    typeof rawBudget === "number" && Number.isFinite(rawBudget) && rawBudget > 0
      ? Math.max(timeoutMs, clampInt(rawBudget, timeoutMs, MAX_HOST_BUDGET_MS, timeoutMs))
      : undefined;

  const id =
    typeof rec.id === "string" && rec.id.trim().length > 0
      ? rec.id.trim().slice(0, 64)
      : fallbackId || `ht-${validated.pattern.replace(/[^a-z0-9]/g, "-")}`;

  const rawNote = typeof rec.note === "string" ? rec.note.trim().slice(0, MAX_NOTE_LENGTH) : "";

  return {
    id,
    pattern: validated.pattern,
    timeoutMs,
    ...(totalBudgetMs !== undefined ? { totalBudgetMs } : {}),
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : true,
    ...(rawNote ? { note: rawNote } : {}),
  };
}

export function normalizeHostTimeoutRules(raw: unknown): HostTimeoutRule[] {
  if (!Array.isArray(raw)) return [];
  const byPattern = new Map<string, HostTimeoutRule>();
  for (let i = 0; i < raw.length; i += 1) {
    if (byPattern.size >= MAX_HOST_TIMEOUT_RULES) break;
    const rule = normalizeHostTimeoutRule(raw[i], `ht-${i + 1}`);
    if (!rule) continue;
    // Keep latest entry when duplicates exist for the same canonical pattern
    byPattern.set(rule.pattern, rule);
  }
  return Array.from(byPattern.values());
}

/**
 * Extracts normalized hostname and effective port from an HTTP(S) URL or bare host[:port].
 */
export function extractHostAndPort(
  urlOrHost: string
): { host: string; port: number | null; displayHost: string } | null {
  const trimmed = (urlOrHost || "").trim();
  if (!trimmed) return null;

  const tryParseUrl = (candidate: string): URL | null => {
    try {
      return new URL(candidate);
    } catch {
      return null;
    }
  };

  const parsed =
    /^https?:\/\//i.test(trimmed)
      ? tryParseUrl(trimmed)
      : tryParseUrl(`https://${trimmed}`);
  if (!parsed || !parsed.hostname) return null;

  const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const isIpv6 = rawHost.includes(":") && !rawHost.startsWith("[");
  const normalizedHost = isIpv6 ? `[${rawHost}]` : rawHost;

  let port: number | null = null;
  if (parsed.port) {
    port = parsePort(parsed.port);
  } else if (/^https?:\/\//i.test(trimmed)) {
    port = parsed.protocol === "https:" ? 443 : parsed.protocol === "http:" ? 80 : null;
  }

  const hasNonDefaultPort =
    port !== null &&
    !((parsed.protocol === "https:" && port === 443) || (parsed.protocol === "http:" && port === 80));

  return {
    host: normalizedHost,
    port,
    displayHost: hasNonDefaultPort ? `${normalizedHost}:${port}` : normalizedHost,
  };
}

function classifyPattern(pattern: string): {
  kind: Exclude<HostMatchType, "fallback">;
  host: string;
  port: number | null;
  suffix: string;
} {
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(2);
    return { kind: "wildcard-subdomain", host: suffix, port: null, suffix };
  }
  if (pattern.startsWith("[")) {
    const closeIdx = pattern.indexOf("]");
    const ipv6 = pattern.slice(0, closeIdx + 1);
    const rest = pattern.slice(closeIdx + 1);
    if (rest.startsWith(":")) {
      return { kind: "exact-host-port", host: ipv6, port: parsePort(rest.slice(1)), suffix: "" };
    }
    return { kind: "exact-host", host: ipv6, port: null, suffix: "" };
  }
  const colonIdx = pattern.indexOf(":");
  if (colonIdx > 0) {
    return {
      kind: "exact-host-port",
      host: pattern.slice(0, colonIdx),
      port: parsePort(pattern.slice(colonIdx + 1)),
      suffix: "",
    };
  }
  return { kind: "exact-host", host: pattern, port: null, suffix: "" };
}

/**
 * Resolves the effective timeout for a target URL using deterministic host specificity:
 *   1. Exact host:port match (e.g. localhost:11434)
 *   2. Exact host match (e.g. api.openai.com)
 *   3. Longest wildcard subdomain match (e.g. *.api.openai.com beats *.openai.com)
 *   4. Fallback timeout (global or service default)
 */
export function resolveTimeoutForUrl(
  urlOrHost: string,
  rules: readonly HostTimeoutRule[] | null | undefined,
  fallbackTimeoutMs: number
): ResolvedHostTimeout {
  const safeFallback = clampInt(
    fallbackTimeoutMs,
    MIN_HOST_TIMEOUT_MS,
    MAX_HOST_TIMEOUT_MS,
    15_000
  );
  const target = extractHostAndPort(urlOrHost);
  if (!target) {
    return {
      host: "",
      port: null,
      timeoutMs: safeFallback,
      totalBudgetMs: null,
      source: "fallback",
      matchedRule: null,
      matchType: "fallback",
    };
  }

  if (!rules || rules.length === 0) {
    return {
      host: target.displayHost,
      port: target.port,
      timeoutMs: safeFallback,
      totalBudgetMs: null,
      source: "fallback",
      matchedRule: null,
      matchType: "fallback",
    };
  }

  let bestRule: HostTimeoutRule | null = null;
  let bestMatchType: Exclude<HostMatchType, "fallback"> | null = null;
  let bestScore = -1;

  const targetBareHost = target.host.startsWith("[") && target.host.endsWith("]")
    ? target.host
    : target.host;

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const parsed = classifyPattern(rule.pattern);

    if (parsed.kind === "exact-host-port") {
      if (parsed.host === targetBareHost && parsed.port !== null && parsed.port === target.port) {
        const score = 4_000 + rule.pattern.length;
        if (score > bestScore) {
          bestScore = score;
          bestRule = rule;
          bestMatchType = "exact-host-port";
        }
      }
      continue;
    }

    if (parsed.kind === "exact-host") {
      if (parsed.host === targetBareHost) {
        const score = 3_000 + rule.pattern.length;
        if (score > bestScore) {
          bestScore = score;
          bestRule = rule;
          bestMatchType = "exact-host";
        }
      }
      continue;
    }

    // Wildcard subdomain: "*.openai.com" matches "api.openai.com" & "a.b.openai.com",
    // never "openai.com" or "evilopenai.com".
    if (
      !targetBareHost.startsWith("[") &&
      targetBareHost.length > parsed.suffix.length + 1 &&
      targetBareHost.endsWith(`.${parsed.suffix}`)
    ) {
      const score = 2_000 + parsed.suffix.length;
      if (score > bestScore) {
        bestScore = score;
        bestRule = rule;
        bestMatchType = "wildcard-subdomain";
      }
    }
  }

  if (bestRule && bestMatchType) {
    return {
      host: target.displayHost,
      port: target.port,
      timeoutMs: clampInt(bestRule.timeoutMs, MIN_HOST_TIMEOUT_MS, MAX_HOST_TIMEOUT_MS, safeFallback),
      totalBudgetMs:
        typeof bestRule.totalBudgetMs === "number"
          ? Math.max(bestRule.timeoutMs, bestRule.totalBudgetMs)
          : null,
      source: "host-rule",
      matchedRule: bestRule,
      matchType: bestMatchType,
    };
  }

  return {
    host: target.displayHost,
    port: target.port,
    timeoutMs: safeFallback,
    totalBudgetMs: null,
    source: "fallback",
    matchedRule: null,
    matchType: "fallback",
  };
}

export function formatHostMatchTypeLabel(matchType: HostMatchType): string {
  switch (matchType) {
    case "exact-host-port":
      return translateNow("ui_services.host_match_port", undefined, "Host:Port");
    case "exact-host":
      return translateNow("ui_services.host_match_exact", undefined, "Exact host");
    case "wildcard-subdomain":
      return translateNow("ui_services.host_match_subdomain", undefined, "Subdomain");
    default:
      return translateNow("ui_services.host_match_global", undefined, "Global timeout");
  }
}

/* -------------------------------------------------------------------------- */
/*  Bounded Per-Host Latency & Timeout Telemetry (No URLs, Paths, or Secrets) */
/* -------------------------------------------------------------------------- */

interface HostTelemetryRecord {
  hostKey: string;
  requests: number;
  timeouts: number;
  samples: number[];
  lastAppliedTimeoutMs: number;
  lastRulePattern: string | null;
  lastSeenAt: number;
}

const MAX_TRACKED_HOSTS = 100;
const MAX_LATENCY_SAMPLES = 20;

export class HostTimeoutTracker {
  private readonly records = new Map<string, HostTelemetryRecord>();

  public record(params: {
    urlOrHost: string;
    latencyMs: number;
    timedOut: boolean;
    appliedTimeoutMs: number;
    rulePattern: string | null;
    nowMs?: number;
  }): void {
    const parsed = extractHostAndPort(params.urlOrHost);
    if (!parsed) return;
    const key = parsed.displayHost;
    const nowMs = params.nowMs ?? Date.now();

    let rec = this.records.get(key);
    if (!rec) {
      if (this.records.size >= MAX_TRACKED_HOSTS) {
        const oldestKey = this.records.keys().next().value;
        if (typeof oldestKey === "string") {
          this.records.delete(oldestKey);
        }
      }
      rec = {
        hostKey: key,
        requests: 0,
        timeouts: 0,
        samples: [],
        lastAppliedTimeoutMs: params.appliedTimeoutMs,
        lastRulePattern: params.rulePattern,
        lastSeenAt: nowMs,
      };
    } else {
      // Refresh LRU position
      this.records.delete(key);
    }

    rec.requests += 1;
    if (params.timedOut) {
      rec.timeouts += 1;
    }
    const clampedLatency = Math.max(0, Math.round(params.latencyMs));
    rec.samples.push(clampedLatency);
    if (rec.samples.length > MAX_LATENCY_SAMPLES) {
      rec.samples.shift();
    }
    rec.lastAppliedTimeoutMs = params.appliedTimeoutMs;
    rec.lastRulePattern = params.rulePattern;
    rec.lastSeenAt = nowMs;

    this.records.set(key, rec);
  }

  public listSnapshots(): HostLatencySnapshot[] {
    const out: HostLatencySnapshot[] = [];
    for (const rec of this.records.values()) {
      const sorted = [...rec.samples].sort((a, b) => a - b);
      const sum = sorted.reduce((acc, v) => acc + v, 0);
      const avgLatencyMs = sorted.length > 0 ? Math.round(sum / sorted.length) : 0;
      const p95Idx = sorted.length > 0 ? Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95)) : 0;
      const p95LatencyMs = sorted.length > 0 ? sorted[p95Idx] : 0;
      out.push({
        hostKey: rec.hostKey,
        requests: rec.requests,
        timeouts: rec.timeouts,
        avgLatencyMs,
        p95LatencyMs,
        lastAppliedTimeoutMs: rec.lastAppliedTimeoutMs,
        lastRulePattern: rec.lastRulePattern,
        lastSeenAt: new Date(rec.lastSeenAt).toISOString(),
      });
    }
    return out.sort((a, b) => b.timeouts - a.timeouts || b.p95LatencyMs - a.p95LatencyMs);
  }

  public clear(): void {
    this.records.clear();
  }
}

export const sharedHostTimeoutTracker = new HostTimeoutTracker();
