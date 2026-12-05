export type UsageProviderKind = "native" | "byok";

export type UsageCapability =
  | "translate"
  | "ocr"
  | "dictionary"
  | "transform"
  | "tts"
  | "stt";

export interface UsageBucket {
  requests: number;
  inputChars: number;
  outputChars: number;
  inputTokens: number;
  outputTokens: number;
  tokenEstimated: boolean;
}

export interface ProviderQuotaConfig {
  dailyCharLimit: number | null;
  monthlyCharLimit: number | null;
  dailyTokenLimit: number | null;
  monthlyTokenLimit: number | null;
  warnAtPercent: number;
}

export interface ProviderUsageRecord {
  providerKey: string;
  providerName: string;
  kind: UsageProviderKind;
  model?: string;
  keyHint?: string;
  daily: Record<string, UsageBucket>;
  monthly: Record<string, UsageBucket>;
  lastUsedAt: string;
}

export interface UsageLedgerState {
  version: 1;
  records: Record<string, ProviderUsageRecord>;
  quotas: Record<string, ProviderQuotaConfig>;
  notifiedAlerts: Record<string, string>;
}

export interface UsageEventInput {
  providerKey: string;
  providerName: string;
  kind: UsageProviderKind;
  capability: UsageCapability;
  inputChars: number;
  outputChars?: number;
  inputTokens?: number;
  outputTokens?: number;
  tokenEstimated?: boolean;
  model?: string;
  keyHint?: string;
}

export type QuotaSeverity = "ok" | "warning" | "exceeded";
export type QuotaMetricKey =
  | "dailyChars"
  | "monthlyChars"
  | "dailyTokens"
  | "monthlyTokens";

export interface QuotaCheckItem {
  metric: QuotaMetricKey;
  used: number;
  limit: number;
  percent: number;
  severity: QuotaSeverity;
}

export interface ProviderQuotaEvaluation {
  status: QuotaSeverity;
  warnAtPercent: number;
  checks: QuotaCheckItem[];
  criticalCheck: QuotaCheckItem | null;
}

export interface QuotaAlertNotice {
  alertId: string;
  providerKey: string;
  providerName: string;
  metric: QuotaMetricKey;
  severity: "warning" | "exceeded";
  used: number;
  limit: number;
  percent: number;
}

export interface UsageDailyPoint {
  dayKey: string;
  chars: number;
  tokens: number;
  requests: number;
}

export interface ProviderUsageSummaryRow {
  providerKey: string;
  providerName: string;
  kind: UsageProviderKind;
  model?: string;
  keyHint?: string;
  lastUsedAt: string;
  today: UsageBucket;
  month: UsageBucket;
  quota: ProviderQuotaConfig | null;
  evaluation: ProviderQuotaEvaluation;
}

export interface UsageDashboardSummary {
  dayKey: string;
  monthKey: string;
  charsToday: number;
  charsMonth: number;
  tokensToday: number;
  tokensMonth: number;
  byokTokensMonth: number;
  requestsToday: number;
  requestsMonth: number;
  warningCount: number;
  exceededCount: number;
  activeAlerts: QuotaAlertNotice[];
  dailyTrend: UsageDailyPoint[];
  rows: ProviderUsageSummaryRow[];
}

export const USAGE_STORAGE_KEY = "hibi:provider-usage-ledger:v1";
const MAX_DAILY_BUCKETS = 62;
const MAX_MONTHLY_BUCKETS = 14;

export function createEmptyBucket(): UsageBucket {
  return {
    requests: 0,
    inputChars: 0,
    outputChars: 0,
    inputTokens: 0,
    outputTokens: 0,
    tokenEstimated: true,
  };
}

export function createEmptyUsageLedger(): UsageLedgerState {
  return {
    version: 1,
    records: {},
    quotas: {},
    notifiedAlerts: {},
  };
}

export function formatUtcDayKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatMonthKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function maskApiKeyHint(rawKey: string | undefined): string | undefined {
  if (!rawKey) return undefined;
  const trimmed = rawKey.trim();
  if (!trimmed || trimmed.startsWith("__HIBI_PROTECTED__")) return undefined;
  if (trimmed.length <= 4) return "••••";
  return `••••${trimmed.slice(-4)}`;
}

/**
 * Conservative token estimator when an endpoint does not return native token usage:
 * - CJK / Kana / Hangul characters count ~0.75 tokens each
 * - Other text counts ~1 token per 4 characters
 */
export function estimateTokensFromText(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let cjkChars = 0;
  let otherChars = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    const isCjk =
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0x3400 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff);
    if (isCjk) cjkChars += 1;
    else otherChars += 1;
  }
  return Math.max(1, Math.ceil(cjkChars * 0.75 + otherChars / 4));
}

export function estimateTokensFromCharCount(charCount: number): number {
  if (!Number.isFinite(charCount) || charCount <= 0) return 0;
  return Math.max(1, Math.ceil(charCount / 4));
}

export function normalizeQuotaConfig(input: Partial<ProviderQuotaConfig>): ProviderQuotaConfig {
  const sanitizeLimit = (v: number | null | undefined): number | null => {
    if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return null;
    return Math.round(v);
  };
  const warnRaw =
    typeof input.warnAtPercent === "number" && Number.isFinite(input.warnAtPercent)
      ? Math.round(input.warnAtPercent)
      : 80;
  return {
    dailyCharLimit: sanitizeLimit(input.dailyCharLimit),
    monthlyCharLimit: sanitizeLimit(input.monthlyCharLimit),
    dailyTokenLimit: sanitizeLimit(input.dailyTokenLimit),
    monthlyTokenLimit: sanitizeLimit(input.monthlyTokenLimit),
    warnAtPercent: Math.min(99, Math.max(50, warnRaw)),
  };
}

export function hasAnyQuotaLimit(quota: ProviderQuotaConfig | null | undefined): boolean {
  if (!quota) return false;
  return Boolean(
    quota.dailyCharLimit ||
      quota.monthlyCharLimit ||
      quota.dailyTokenLimit ||
      quota.monthlyTokenLimit
  );
}

export function evaluateProviderQuota(
  today: UsageBucket,
  month: UsageBucket,
  quota: ProviderQuotaConfig | null | undefined
): ProviderQuotaEvaluation {
  const warnAt = quota ? Math.min(99, Math.max(50, quota.warnAtPercent)) : 80;
  if (!quota || !hasAnyQuotaLimit(quota)) {
    return {
      status: "ok",
      warnAtPercent: warnAt,
      checks: [],
      criticalCheck: null,
    };
  }

  const candidates: Array<{ metric: QuotaMetricKey; used: number; limit: number | null }> = [
    { metric: "dailyChars", used: today.inputChars, limit: quota.dailyCharLimit },
    { metric: "monthlyChars", used: month.inputChars, limit: quota.monthlyCharLimit },
    {
      metric: "dailyTokens",
      used: today.inputTokens + today.outputTokens,
      limit: quota.dailyTokenLimit,
    },
    {
      metric: "monthlyTokens",
      used: month.inputTokens + month.outputTokens,
      limit: quota.monthlyTokenLimit,
    },
  ];

  const checks: QuotaCheckItem[] = [];
  for (const c of candidates) {
    if (!c.limit || c.limit <= 0) continue;
    const percent = Math.round((c.used / c.limit) * 100);
    const severity: QuotaSeverity =
      c.used >= c.limit ? "exceeded" : percent >= warnAt ? "warning" : "ok";
    checks.push({
      metric: c.metric,
      used: c.used,
      limit: c.limit,
      percent,
      severity,
    });
  }

  let criticalCheck: QuotaCheckItem | null = null;
  for (const item of checks) {
    if (!criticalCheck || item.percent > criticalCheck.percent) {
      criticalCheck = item;
    }
  }

  const status: QuotaSeverity = checks.some((c) => c.severity === "exceeded")
    ? "exceeded"
    : checks.some((c) => c.severity === "warning")
      ? "warning"
      : "ok";

  return {
    status,
    warnAtPercent: warnAt,
    checks,
    criticalCheck,
  };
}

function pruneMapKeys<T>(map: Record<string, T>, maxKeys: number): Record<string, T> {
  const keys = Object.keys(map).sort();
  if (keys.length <= maxKeys) return map;
  const keep = new Set(keys.slice(keys.length - maxKeys));
  const next: Record<string, T> = {};
  for (const k of keys) {
    if (keep.has(k)) next[k] = map[k];
  }
  return next;
}

function addToBucket(
  prev: UsageBucket | undefined,
  delta: {
    inputChars: number;
    outputChars: number;
    inputTokens: number;
    outputTokens: number;
    tokenEstimated: boolean;
  }
): UsageBucket {
  const base = prev ?? createEmptyBucket();
  return {
    requests: base.requests + 1,
    inputChars: base.inputChars + delta.inputChars,
    outputChars: base.outputChars + delta.outputChars,
    inputTokens: base.inputTokens + delta.inputTokens,
    outputTokens: base.outputTokens + delta.outputTokens,
    tokenEstimated: base.requests === 0 ? delta.tokenEstimated : base.tokenEstimated && delta.tokenEstimated,
  };
}

export function recordUsageInLedger(
  ledger: UsageLedgerState,
  event: UsageEventInput,
  now: Date = new Date()
): { nextLedger: UsageLedgerState; triggeredAlerts: QuotaAlertNotice[] } {
  const inputChars = Math.max(0, Math.round(event.inputChars));
  const outputChars = Math.max(0, Math.round(event.outputChars ?? 0));
  const inputTokens =
    typeof event.inputTokens === "number" && Number.isFinite(event.inputTokens)
      ? Math.max(0, Math.round(event.inputTokens))
      : estimateTokensFromCharCount(inputChars);
  const outputTokens =
    typeof event.outputTokens === "number" && Number.isFinite(event.outputTokens)
      ? Math.max(0, Math.round(event.outputTokens))
      : estimateTokensFromCharCount(outputChars);
  const tokenEstimated =
    event.tokenEstimated ?? (event.inputTokens === undefined && event.outputTokens === undefined);

  const dayKey = formatUtcDayKey(now);
  const monthKey = formatMonthKey(now);
  const existing = ledger.records[event.providerKey];

  const nextDaily = pruneMapKeys(
    {
      ...(existing?.daily ?? {}),
      [dayKey]: addToBucket(existing?.daily?.[dayKey], {
        inputChars,
        outputChars,
        inputTokens,
        outputTokens,
        tokenEstimated,
      }),
    },
    MAX_DAILY_BUCKETS
  );

  const nextMonthly = pruneMapKeys(
    {
      ...(existing?.monthly ?? {}),
      [monthKey]: addToBucket(existing?.monthly?.[monthKey], {
        inputChars,
        outputChars,
        inputTokens,
        outputTokens,
        tokenEstimated,
      }),
    },
    MAX_MONTHLY_BUCKETS
  );

  const nextRecord: ProviderUsageRecord = {
    providerKey: event.providerKey,
    providerName: event.providerName,
    kind: event.kind,
    model: event.model ?? existing?.model,
    keyHint: event.keyHint ?? existing?.keyHint,
    daily: nextDaily,
    monthly: nextMonthly,
    lastUsedAt: now.toISOString(),
  };

  const quota = ledger.quotas[event.providerKey] ?? null;
  const evaluation = evaluateProviderQuota(
    nextDaily[dayKey] ?? createEmptyBucket(),
    nextMonthly[monthKey] ?? createEmptyBucket(),
    quota
  );

  const nextNotified = { ...ledger.notifiedAlerts };
  const triggeredAlerts: QuotaAlertNotice[] = [];

  for (const check of evaluation.checks) {
    if (check.severity === "ok") continue;
    const periodKey = check.metric.startsWith("daily") ? dayKey : monthKey;
    const alertId = `${event.providerKey}:${check.metric}:${check.severity}:${periodKey}`;
    if (!nextNotified[alertId]) {
      nextNotified[alertId] = now.toISOString();
      triggeredAlerts.push({
        alertId,
        providerKey: event.providerKey,
        providerName: event.providerName,
        metric: check.metric,
        severity: check.severity,
        used: check.used,
        limit: check.limit,
        percent: check.percent,
      });
    }
  }

  return {
    nextLedger: {
      version: 1,
      records: {
        ...ledger.records,
        [event.providerKey]: nextRecord,
      },
      quotas: ledger.quotas,
      notifiedAlerts: pruneMapKeys(nextNotified, 120),
    },
    triggeredAlerts,
  };
}

export interface KnownProviderDescriptor {
  providerKey: string;
  providerName: string;
  kind: UsageProviderKind;
  model?: string;
  keyHint?: string;
}

export function summarizeUsageLedger(
  ledger: UsageLedgerState,
  opts?: {
    now?: Date;
    knownProviders?: ReadonlyArray<KnownProviderDescriptor>;
  }
): UsageDashboardSummary {
  const now = opts?.now ?? new Date();
  const dayKey = formatUtcDayKey(now);
  const monthKey = formatMonthKey(now);

  const mergedKeys = new Set<string>(Object.keys(ledger.records));
  const knownByKey = new Map<string, KnownProviderDescriptor>();
  for (const p of opts?.knownProviders ?? []) {
    mergedKeys.add(p.providerKey);
    knownByKey.set(p.providerKey, p);
  }
  for (const k of Object.keys(ledger.quotas)) {
    mergedKeys.add(k);
  }

  const rows: ProviderUsageSummaryRow[] = [];
  let charsToday = 0;
  let charsMonth = 0;
  let tokensToday = 0;
  let tokensMonth = 0;
  let byokTokensMonth = 0;
  let requestsToday = 0;
  let requestsMonth = 0;
  let warningCount = 0;
  let exceededCount = 0;
  const activeAlerts: QuotaAlertNotice[] = [];

  for (const key of mergedKeys) {
    const rec = ledger.records[key];
    const known = knownByKey.get(key);
    const providerName = known?.providerName ?? rec?.providerName ?? key;
    const kind: UsageProviderKind = known?.kind ?? rec?.kind ?? (key.startsWith("byok:") ? "byok" : "native");
    const today = rec?.daily?.[dayKey] ?? createEmptyBucket();
    const month = rec?.monthly?.[monthKey] ?? createEmptyBucket();
    const quota = ledger.quotas[key] ?? null;
    const evaluation = evaluateProviderQuota(today, month, quota);

    charsToday += today.inputChars;
    charsMonth += month.inputChars;
    const tToday = today.inputTokens + today.outputTokens;
    const tMonth = month.inputTokens + month.outputTokens;
    tokensToday += tToday;
    tokensMonth += tMonth;
    if (kind === "byok") {
      byokTokensMonth += tMonth;
    }
    requestsToday += today.requests;
    requestsMonth += month.requests;

    if (evaluation.status === "exceeded") exceededCount += 1;
    else if (evaluation.status === "warning") warningCount += 1;

    const critical = evaluation.criticalCheck;
    if (critical && (critical.severity === "warning" || critical.severity === "exceeded")) {
      activeAlerts.push({
        alertId: `${key}:${critical.metric}:${critical.severity}`,
        providerKey: key,
        providerName,
        metric: critical.metric,
        severity: critical.severity,
        used: critical.used,
        limit: critical.limit,
        percent: critical.percent,
      });
    }

    rows.push({
      providerKey: key,
      providerName,
      kind,
      model: known?.model ?? rec?.model,
      keyHint: known?.keyHint ?? rec?.keyHint,
      lastUsedAt: rec?.lastUsedAt ?? "",
      today,
      month,
      quota,
      evaluation,
    });
  }

  // Sort: exceeded -> warning -> highest monthly chars -> highest today chars -> alphabetical
  const severityRank: Record<QuotaSeverity, number> = { exceeded: 0, warning: 1, ok: 2 };
  rows.sort((a, b) => {
    const sr = severityRank[a.evaluation.status] - severityRank[b.evaluation.status];
    if (sr !== 0) return sr;
    if (b.month.inputChars !== a.month.inputChars) return b.month.inputChars - a.month.inputChars;
    if (b.today.inputChars !== a.today.inputChars) return b.today.inputChars - a.today.inputChars;
    return a.providerName.localeCompare(b.providerName);
  });

  // 7-day rolling trend
  const dailyTrend: UsageDailyPoint[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const dk = formatUtcDayKey(dt);
    let chars = 0;
    let tokens = 0;
    let requests = 0;
    for (const rec of Object.values(ledger.records)) {
      const bucket = rec.daily[dk];
      if (!bucket) continue;
      chars += bucket.inputChars;
      tokens += bucket.inputTokens + bucket.outputTokens;
      requests += bucket.requests;
    }
    dailyTrend.push({ dayKey: dk, chars, tokens, requests });
  }

  return {
    dayKey,
    monthKey,
    charsToday,
    charsMonth,
    tokensToday,
    tokensMonth,
    byokTokensMonth,
    requestsToday,
    requestsMonth,
    warningCount,
    exceededCount,
    activeAlerts,
    dailyTrend,
    rows,
  };
}

export function loadUsageLedgerFromStorage(): UsageLedgerState {
  if (typeof window === "undefined") return createEmptyUsageLedger();
  try {
    const raw = window.localStorage.getItem(USAGE_STORAGE_KEY);
    if (!raw) return createEmptyUsageLedger();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createEmptyUsageLedger();
    const obj = parsed as Partial<UsageLedgerState>;
    return {
      version: 1,
      records: obj.records && typeof obj.records === "object" ? obj.records : {},
      quotas: obj.quotas && typeof obj.quotas === "object" ? obj.quotas : {},
      notifiedAlerts:
        obj.notifiedAlerts && typeof obj.notifiedAlerts === "object" ? obj.notifiedAlerts : {},
    };
  } catch {
    return createEmptyUsageLedger();
  }
}

export function saveUsageLedgerToStorage(ledger: UsageLedgerState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(USAGE_STORAGE_KEY, JSON.stringify(ledger));
  } catch {
    // Ignore restricted webview storage errors
  }
}
