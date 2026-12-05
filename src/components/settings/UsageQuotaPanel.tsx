import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Download,
  KeyRound,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import {
  hasAnyQuotaLimit,
  maskApiKeyHint,
  summarizeUsageLedger,
  type KnownProviderDescriptor,
  type ProviderQuotaConfig,
  type ProviderUsageSummaryRow,
  type QuotaMetricKey,
  type UsageProviderKind,
} from "@/lib/usage/usageTracker";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

interface QuotaDraftForm {
  dailyCharLimit: string;
  monthlyCharLimit: string;
  dailyTokenLimit: string;
  monthlyTokenLimit: string;
  warnAtPercent: number;
}

function toDraftForm(quota: ProviderQuotaConfig | null): QuotaDraftForm {
  return {
    dailyCharLimit: quota?.dailyCharLimit ? String(quota.dailyCharLimit) : "",
    monthlyCharLimit: quota?.monthlyCharLimit ? String(quota.monthlyCharLimit) : "",
    dailyTokenLimit: quota?.dailyTokenLimit ? String(quota.dailyTokenLimit) : "",
    monthlyTokenLimit: quota?.monthlyTokenLimit ? String(quota.monthlyTokenLimit) : "",
    warnAtPercent: quota?.warnAtPercent ?? 80,
  };
}

function parsePositiveInt(raw: string): number | null {
  const digits = raw.replace(/[^0-9]/g, "");
  if (!digits) return null;
  const num = Number(digits);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

export function UsageQuotaPanel() {
  const { t, formatNumber } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const usageLedger = useHibiStore((s) => s.usageLedger);
  const usageVersion = useHibiStore((s) => s.usageVersion);
  const setProviderQuota = useHibiStore((s) => s.setProviderQuota);
  const clearProviderQuota = useHibiStore((s) => s.clearProviderQuota);
  const resetProviderUsage = useHibiStore((s) => s.resetProviderUsage);
  const showToast = useHibiStore((s) => s.showToast);

  const [period, setPeriod] = useState<"today" | "month">("today");
  const [kindFilter, setKindFilter] = useState<"all" | UsageProviderKind>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftForm, setDraftForm] = useState<QuotaDraftForm>(() => toDraftForm(null));

  const knownProviders = useMemo<KnownProviderDescriptor[]>(() => {
    const list: KnownProviderDescriptor[] = [];
    for (const svc of boot?.services ?? []) {
      if (svc.is_ai) continue;
      list.push({
        providerKey: `native:${svc.id}`,
        providerName: svc.name,
        kind: "native",
      });
    }
    for (const ai of options?.AiServices?.services ?? []) {
      list.push({
        providerKey: `byok:${ai.id}`,
        providerName: ai.name,
        kind: "byok",
        model: ai.model || undefined,
        keyHint: maskApiKeyHint(ai.apiKey),
      });
    }
    return list;
  }, [boot?.services, options?.AiServices?.services]);

  const summary = useMemo(() => {
    void usageVersion;
    return summarizeUsageLedger(usageLedger, { knownProviders });
  }, [knownProviders, usageLedger, usageVersion]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return summary.rows.filter((row) => {
      if (kindFilter !== "all" && row.kind !== kindFilter) return false;
      if (!q) return true;
      const hay = [row.providerName, row.model ?? "", row.keyHint ?? "", row.providerKey]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [kindFilter, searchQuery, summary.rows]);

  const maxTrendChars = useMemo(
    () => Math.max(1, ...summary.dailyTrend.map((d) => d.chars)),
    [summary.dailyTrend]
  );

  const metricLabel = (metric: QuotaMetricKey): string => {
    switch (metric) {
      case "dailyChars":
        return t("usage_panel.metric_daily_chars");
      case "monthlyChars":
        return t("usage_panel.metric_monthly_chars");
      case "dailyTokens":
        return t("usage_panel.metric_daily_tokens");
      case "monthlyTokens":
        return t("usage_panel.metric_monthly_tokens");
    }
  };

  const openEditor = (row: ProviderUsageSummaryRow) => {
    if (editingKey === row.providerKey) {
      setEditingKey(null);
      return;
    }
    setEditingKey(row.providerKey);
    setDraftForm(toDraftForm(row.quota));
  };

  const handleSaveQuota = (providerKey: string, providerName: string) => {
    setProviderQuota(providerKey, {
      dailyCharLimit: parsePositiveInt(draftForm.dailyCharLimit),
      monthlyCharLimit: parsePositiveInt(draftForm.monthlyCharLimit),
      dailyTokenLimit: parsePositiveInt(draftForm.dailyTokenLimit),
      monthlyTokenLimit: parsePositiveInt(draftForm.monthlyTokenLimit),
      warnAtPercent: draftForm.warnAtPercent,
    });
    setEditingKey(null);
    showToast(t("usage_panel.quota_saved_title"), providerName, "success");
  };

  const handleExportJson = () => {
    const payload = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        dayKey: summary.dayKey,
        monthKey: summary.monthKey,
        totals: {
          charsToday: summary.charsToday,
          charsMonth: summary.charsMonth,
          tokensToday: summary.tokensToday,
          tokensMonth: summary.tokensMonth,
          byokTokensMonth: summary.byokTokensMonth,
        },
        providers: summary.rows,
      },
      null,
      2
    );
    const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hibi-usage-${summary.monthKey}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(t("usage_panel.exported_title"), `hibi-usage-${summary.monthKey}.json`, "success");
  };

  const totalAlertCount = summary.warningCount + summary.exceededCount;

  return (
    <div data-testid="usage-quota-panel" className="space-y-4 pb-16">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-base font-semibold tracking-tight text-[var(--hibi-text)]">
            {t("usage_panel.title")}
          </h3>
          <p className="text-xs text-[var(--hibi-text-muted)]">
            {t("usage_panel.subtitle")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="secondary" onClick={handleExportJson}>
            <Download className="h-3.5 w-3.5" />
            <span>{t("usage_panel.export_json")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              resetProviderUsage();
              showToast(t("usage_panel.reset_done_title"), t("usage_panel.reset_done_detail"), "info");
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{t("usage_panel.reset_all")}</span>
          </Button>
        </div>
      </div>

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-border)] lg:grid-cols-4">
        <div className="bg-[var(--hibi-surface)] p-4">
          <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("usage_panel.kpi_chars_today")}
          </div>
          <div
            data-testid="usage-kpi-chars-today"
            className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--hibi-text)]"
          >
            {formatNumber(summary.charsToday)}
          </div>
          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
            {t("usage_panel.kpi_requests_count", { count: formatNumber(summary.requestsToday) })}
          </div>
        </div>

        <div className="bg-[var(--hibi-surface)] p-4">
          <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("usage_panel.kpi_chars_month")}
          </div>
          <div
            data-testid="usage-kpi-chars-month"
            className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--hibi-text)]"
          >
            {formatNumber(summary.charsMonth)}
          </div>
          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
            {summary.monthKey} · {t("usage_panel.kpi_requests_count", { count: formatNumber(summary.requestsMonth) })}
          </div>
        </div>

        <div className="bg-[var(--hibi-surface)] p-4">
          <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("usage_panel.kpi_tokens_month")}
          </div>
          <div
            data-testid="usage-kpi-tokens-month"
            className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--hibi-text)]"
          >
            {formatNumber(summary.tokensMonth)}
          </div>
          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
            {t("usage_panel.kpi_byok_tokens_sub", { count: formatNumber(summary.byokTokensMonth) })}
          </div>
        </div>

        <div className="bg-[var(--hibi-surface)] p-4">
          <div className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
            {t("usage_panel.kpi_quota_alerts")}
          </div>
          <div
            data-testid="usage-kpi-alerts"
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              summary.exceededCount > 0
                ? "text-rose-400"
                : summary.warningCount > 0
                  ? "text-amber-400"
                  : "text-emerald-400"
            }`}
          >
            {formatNumber(totalAlertCount)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--hibi-text-muted)]">
            {totalAlertCount === 0
              ? t("usage_panel.kpi_all_within_limit")
              : t("usage_panel.kpi_alert_breakdown", {
                  warn: summary.warningCount,
                  exceeded: summary.exceededCount,
                })}
          </div>
        </div>
      </div>

      {/* Active Quota Alert Banner */}
      {summary.activeAlerts.length > 0 ? (
        <div
          role="alert"
          data-testid="usage-quota-alert-banner"
          className="space-y-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs"
        >
          <div className="flex items-center gap-2 font-semibold text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{t("usage_panel.alert_banner_title")}</span>
          </div>
          <ul className="space-y-1 text-[var(--hibi-text)]">
            {summary.activeAlerts.map((alert) => (
              <li key={alert.alertId} className="flex flex-wrap items-center gap-x-2 font-mono text-[11.5px] tabular-nums">
                <span className="font-sans font-medium">{alert.providerName}</span>
                <span aria-hidden="true">·</span>
                <span>{metricLabel(alert.metric)}</span>
                <span aria-hidden="true">·</span>
                <span className={alert.severity === "exceeded" ? "font-semibold text-rose-400" : "font-semibold text-amber-300"}>
                  {alert.percent}% ({formatNumber(alert.used)} / {formatNumber(alert.limit)})
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 7-Day Activity Strip */}
      <div className="rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--hibi-text)]">
            {t("usage_panel.trend_title")}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
            {t("usage_panel.trend_caption")}
          </span>
        </div>
        <div className="grid grid-cols-7 items-end gap-2">
          {summary.dailyTrend.map((pt) => {
            const pct = pt.chars === 0 ? 4 : Math.max(10, Math.round((pt.chars / maxTrendChars) * 100));
            const shortDate = pt.dayKey.slice(5);
            return (
              <div key={pt.dayKey} className="flex flex-col items-center gap-1.5">
                <span className="font-mono text-[10px] tabular-nums text-[var(--hibi-text-muted)]">
                  {pt.chars > 0 ? formatNumber(pt.chars) : "0"}
                </span>
                <div className="flex h-16 w-full items-end rounded-md bg-[var(--hibi-bg)] p-1">
                  <div
                    className={`w-full rounded-sm transition-[height] duration-200 ${
                      pt.dayKey === summary.dayKey
                        ? "bg-[var(--hibi-accent)]"
                        : "bg-[var(--hibi-accent)]/45"
                    }`}
                    style={{ height: `${pct}%` }}
                  />
                </div>
                <span className="font-mono text-[10px] tabular-nums text-[var(--hibi-text-muted)]">
                  {shortDate}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Filters & Period Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={t("usage_panel.period_aria")}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-0.5"
          >
            {(["today", "month"] as const).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={period === p}
                data-testid={`usage-period-${p}`}
                onClick={() => setPeriod(p)}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  period === p
                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                {p === "today" ? t("usage_panel.period_today") : t("usage_panel.period_month")}
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label={t("usage_panel.kind_aria")}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-0.5"
          >
            {(["all", "native", "byok"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kindFilter === k}
                data-testid={`usage-kind-${k}`}
                onClick={() => setKindFilter(k)}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  kindFilter === k
                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                    : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                }`}
              >
                {k === "all"
                  ? t("usage_panel.filter_all")
                  : k === "native"
                    ? t("usage_panel.filter_native")
                    : t("usage_panel.filter_byok")}
              </button>
            ))}
          </div>
        </div>

        <div className="relative flex min-w-[200px] items-center">
          <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("usage_panel.search_placeholder")}
            aria-label={t("usage_panel.search_placeholder")}
            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-7 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/75 outline-none focus:border-[var(--hibi-accent)]"
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label={t("common.clear")}
              onClick={() => setSearchQuery("")}
              className="absolute end-2 cursor-pointer text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {/* High-Density Provider Quota Table */}
      <div className="overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        <div className="grid grid-cols-[minmax(160px,1.8fr)_64px_104px_96px_minmax(130px,1.2fr)_80px] items-center gap-4 border-b border-[var(--hibi-border)] bg-[var(--hibi-bg)]/50 px-4 py-2 text-[11px] font-medium text-[var(--hibi-text-muted)]">
          <span>{t("usage_panel.col_provider")}</span>
          <span className="text-end">{t("usage_panel.col_requests")}</span>
          <span className="text-end">{t("usage_panel.col_chars")}</span>
          <span className="text-end">{t("usage_panel.col_tokens")}</span>
          <span>{t("usage_panel.col_quota")}</span>
          <span className="text-end">{t("usage_panel.col_action")}</span>
        </div>

        {filteredRows.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--hibi-text-muted)]">
            {t("usage_panel.empty_providers")}
          </div>
        ) : (
          <div className="divide-y divide-[var(--hibi-border)]">
            {filteredRows.map((row) => {
              const bucket = period === "today" ? row.today : row.month;
              const tokens = bucket.inputTokens + bucket.outputTokens;
              const isEditing = editingKey === row.providerKey;
              const crit = row.evaluation.criticalCheck;
              const barPct = crit ? Math.min(100, Math.max(0, crit.percent)) : 0;
              const barColor =
                row.evaluation.status === "exceeded"
                  ? "bg-rose-400"
                  : row.evaluation.status === "warning"
                    ? "bg-amber-400"
                    : "bg-emerald-400";

              return (
                <div key={row.providerKey} data-testid={`usage-row-${row.providerKey}`}>
                  <div className="grid grid-cols-[minmax(160px,1.8fr)_64px_104px_96px_minmax(130px,1.2fr)_80px] items-center gap-4 px-4 py-3 text-xs hover:bg-[var(--hibi-elevated)]/40">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium text-[var(--hibi-text)]">
                        {row.kind === "byok" ? (
                          <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                        ) : null}
                        <span className="truncate">{row.providerName}</span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--hibi-text-muted)]">
                        {row.kind === "byok" ? "BYOK" : t("usage_panel.kind_native_short")}
                        {row.model ? ` · ${row.model}` : ""}
                        {row.keyHint ? ` · ${row.keyHint}` : ""}
                      </div>
                    </div>

                    <div className="text-end font-mono tabular-nums text-[var(--hibi-text)]">
                      {formatNumber(bucket.requests)}
                    </div>

                    <div className="text-end font-mono tabular-nums text-[var(--hibi-text)]">
                      <div>{formatNumber(bucket.inputChars)}</div>
                      {bucket.outputChars > 0 ? (
                        <div className="text-[10px] text-[var(--hibi-text-muted)]">
                          ↗ {formatNumber(bucket.outputChars)}
                        </div>
                      ) : null}
                    </div>

                    <div className="text-end font-mono tabular-nums text-[var(--hibi-text)]">
                      <span>{bucket.tokenEstimated && tokens > 0 ? "~" : ""}{formatNumber(tokens)}</span>
                    </div>

                    <div className="space-y-1">
                      {crit ? (
                        <>
                          <div className="flex items-center justify-between font-mono text-[10.5px] tabular-nums">
                            <span
                              className={
                                row.evaluation.status === "exceeded"
                                  ? "font-semibold text-rose-400"
                                  : row.evaluation.status === "warning"
                                    ? "font-semibold text-amber-300"
                                    : "text-[var(--hibi-text)]"
                              }
                            >
                              {crit.percent}%
                            </span>
                            <span className="text-[var(--hibi-text-muted)]">
                              {formatNumber(crit.limit)}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hibi-bg)]">
                            <div
                              className={`h-full rounded-full transition-[width] duration-200 ${barColor}`}
                              style={{ width: `${barPct}%` }}
                            />
                          </div>
                        </>
                      ) : (
                        <span className="text-[11px] text-[var(--hibi-text-muted)]">
                          {t("usage_panel.no_limit")}
                        </span>
                      )}
                    </div>

                    <div className="flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        variant={isEditing ? "primary" : "ghost"}
                        data-testid={`usage-config-${row.providerKey}`}
                        onClick={() => openEditor(row)}
                      >
                        <SlidersHorizontal className="h-3 w-3" />
                        <span>{t("usage_panel.quota_btn")}</span>
                      </Button>
                    </div>
                  </div>

                  {/* Inline Quota Config Editor */}
                  {isEditing ? (
                    <div
                      data-testid={`usage-editor-${row.providerKey}`}
                      className="border-t border-[var(--hibi-border)] bg-[var(--hibi-bg)]/60 px-4 py-3"
                    >
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                        <label className="space-y-1 text-[11px]">
                          <span className="block text-[var(--hibi-text-muted)]">
                            {t("usage_panel.limit_daily_chars")}
                          </span>
                          <input
                            type="number"
                            min={0}
                            step={1000}
                            data-testid="quota-input-daily-chars"
                            placeholder={t("usage_panel.unlimited_placeholder")}
                            value={draftForm.dailyCharLimit}
                            onChange={(e) =>
                              setDraftForm((f) => ({ ...f, dailyCharLimit: e.target.value }))
                            }
                            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                          />
                        </label>

                        <label className="space-y-1 text-[11px]">
                          <span className="block text-[var(--hibi-text-muted)]">
                            {t("usage_panel.limit_monthly_chars")}
                          </span>
                          <input
                            type="number"
                            min={0}
                            step={10000}
                            data-testid="quota-input-monthly-chars"
                            placeholder={t("usage_panel.unlimited_placeholder")}
                            value={draftForm.monthlyCharLimit}
                            onChange={(e) =>
                              setDraftForm((f) => ({ ...f, monthlyCharLimit: e.target.value }))
                            }
                            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                          />
                        </label>

                        <label className="space-y-1 text-[11px]">
                          <span className="block text-[var(--hibi-text-muted)]">
                            {t("usage_panel.limit_daily_tokens")}
                          </span>
                          <input
                            type="number"
                            min={0}
                            step={1000}
                            data-testid="quota-input-daily-tokens"
                            placeholder={t("usage_panel.unlimited_placeholder")}
                            value={draftForm.dailyTokenLimit}
                            onChange={(e) =>
                              setDraftForm((f) => ({ ...f, dailyTokenLimit: e.target.value }))
                            }
                            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                          />
                        </label>

                        <label className="space-y-1 text-[11px]">
                          <span className="block text-[var(--hibi-text-muted)]">
                            {t("usage_panel.limit_monthly_tokens")}
                          </span>
                          <input
                            type="number"
                            min={0}
                            step={10000}
                            data-testid="quota-input-monthly-tokens"
                            placeholder={t("usage_panel.unlimited_placeholder")}
                            value={draftForm.monthlyTokenLimit}
                            onChange={(e) =>
                              setDraftForm((f) => ({ ...f, monthlyTokenLimit: e.target.value }))
                            }
                            className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 font-mono text-xs tabular-nums text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                          />
                        </label>

                        <label className="space-y-1 text-[11px]">
                          <span className="block text-[var(--hibi-text-muted)]">
                            {t("usage_panel.warn_threshold_label")} ({draftForm.warnAtPercent}%)
                          </span>
                          <input
                            type="range"
                            min={50}
                            max={95}
                            step={5}
                            value={draftForm.warnAtPercent}
                            onChange={(e) =>
                              setDraftForm((f) => ({ ...f, warnAtPercent: Number(e.target.value) }))
                            }
                            className="mt-2 w-full accent-[var(--hibi-accent)]"
                          />
                        </label>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {hasAnyQuotaLimit(row.quota) ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                clearProviderQuota(row.providerKey);
                                setEditingKey(null);
                              }}
                            >
                              {t("usage_panel.remove_quota")}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => resetProviderUsage(row.providerKey)}
                          >
                            {t("usage_panel.reset_provider")}
                          </Button>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => setEditingKey(null)}
                          >
                            {t("common.cancel")}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            data-testid="quota-save-btn"
                            onClick={() => handleSaveQuota(row.providerKey, row.providerName)}
                          >
                            {t("common.save")}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <p className="text-[11px] text-[var(--hibi-text-muted)]">
        {t("usage_panel.token_estimate_note")}
      </p>
    </div>
  );
}
