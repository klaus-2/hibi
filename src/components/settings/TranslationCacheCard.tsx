import { useEffect, useMemo, useState } from "react";
import { Database, Search, Trash2, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/useI18n";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import {
  clearTranslationCache,
  translationCache,
  type CachedTranslationEntry,
  type TranslationCacheStats,
} from "@/lib/cache/translationCache";
import type { LanguageInfo, ServiceMeta } from "@/types/hibi";

interface TranslationCacheCardProps {
  languages: readonly LanguageInfo[];
  services: readonly ServiceMeta[];
  onToast?: (title: string, detail?: string, kind?: "info" | "success" | "error") => void;
}

const CAPACITY_PRESETS = [500, 2_000, 5_000, 10_000, 25_000, 50_000, 100_000] as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function backendDisplayName(backend: TranslationCacheStats["backend"]): string {
  if (backend === "sqlite") return "SQLite";
  if (backend === "indexeddb") return "IndexedDB";
  return "RAM";
}

export function TranslationCacheCard({
  languages,
  services,
  onToast,
}: TranslationCacheCardProps) {
  const { t, formatNumber } = useI18n();
  const [tick, setTick] = useState(0);
  const [query, setQuery] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    return translationCache.subscribe(() => setTick((n) => n + 1));
  }, []);

  const stats: TranslationCacheStats = useMemo(() => {
    void tick;
    return translationCache.getStats();
  }, [tick]);

  const entries: CachedTranslationEntry[] = useMemo(() => {
    void tick;
    return translationCache.listEntries(20, query);
  }, [query, tick]);

  const langLabelById = useMemo(() => {
    const map = new Map<number, string>();
    for (const l of languages) {
      if (l.id <= 1) continue;
      const label = (l.code || l.name || "").trim();
      if (label) map.set(l.id, label);
    }
    return map;
  }, [languages]);

  const serviceNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const s of services) {
      map.set(s.id, s.name);
    }
    return map;
  }, [services]);

  const capacityOptions = useMemo(() => {
    const values = new Set<number>(CAPACITY_PRESETS);
    values.add(stats.maxEntries);
    return Array.from(values)
      .sort((a, b) => a - b)
      .map((n) => ({ value: String(n), label: formatNumber(n) }));
  }, [formatNumber, stats.maxEntries]);

  const handleConfirmClear = () => {
    const removed = clearTranslationCache();
    setConfirmClear(false);
    onToast?.(
      t("translation_cache.cleared_toast"),
      t("translation_cache.cleared_detail", { count: removed }),
      "info"
    );
  };

  return (
    <section
      data-testid="translation-cache-card"
      className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 space-y-4"
    >
      {/* Header + Master Toggle */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Database className="h-4 w-4 text-[var(--hibi-accent-text)]" />
            <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
              {t("translation_cache.title")}
            </h3>
            <span
              data-testid="cache-storage-backend"
              className="rounded border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--hibi-text-muted)]"
            >
              {backendDisplayName(stats.backend)}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
            {t("translation_cache.subtitle")}
          </p>
        </div>

        <Switch
          checked={stats.enabled}
          onCheckedChange={(v) => translationCache.setConfig({ enabled: v })}
          aria-label={t("translation_cache.enable_toggle")}
          data-testid="cache-enable-toggle"
        />
      </div>

      {/* 3-Column Metrics Strip */}
      <div className="grid grid-cols-3 divide-x divide-[var(--hibi-border)] rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-elevated)]/40">
        <div className="px-3 py-2.5">
          <div className="text-[10.5px] text-[var(--hibi-text-muted)]">
            {t("translation_cache.metric_entries")}
          </div>
          <div
            data-testid="cache-entries-count"
            className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--hibi-text)]"
          >
            {formatNumber(stats.entriesCount)}
            <span className="ms-1 text-[11px] font-normal text-[var(--hibi-text-muted)]">
              / {formatNumber(stats.maxEntries)} · {formatBytes(stats.estimatedBytes)}
            </span>
          </div>
        </div>

        <div className="px-3 py-2.5">
          <div className="text-[10.5px] text-[var(--hibi-text-muted)]">
            {t("translation_cache.metric_hits")}
          </div>
          <div
            data-testid="cache-hits-count"
            className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--hibi-accent-text)]"
          >
            {formatNumber(stats.totalHits)}
          </div>
        </div>

        <div className="px-3 py-2.5">
          <div className="text-[10.5px] text-[var(--hibi-text-muted)]">
            {t("translation_cache.metric_saved_chars")}
          </div>
          <div
            data-testid="cache-saved-chars"
            className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--hibi-text)]"
          >
            {formatNumber(stats.savedChars)}
          </div>
        </div>
      </div>

      {/* Capacity, TTL & Clear Controls */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="space-y-1">
            <label className="block text-[11px] text-[var(--hibi-text-muted)]">
              {t("translation_cache.capacity_label")}
            </label>
            <Select
              aria-label={t("translation_cache.capacity_label")}
              value={String(stats.maxEntries)}
              onValueChange={(v) => translationCache.setConfig({ maxEntries: Number(v) })}
              options={capacityOptions}
              className="h-8 w-32 text-xs"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] text-[var(--hibi-text-muted)]">
              {t("translation_cache.ttl_label")}
            </label>
            <Select
              aria-label={t("translation_cache.ttl_label")}
              value={String(stats.ttlDays)}
              onValueChange={(v) => translationCache.setConfig({ ttlDays: Number(v) })}
              options={[
                { value: "7", label: t("translation_cache.ttl_days", { days: 7 }) },
                { value: "30", label: t("translation_cache.ttl_days", { days: 30 }) },
                { value: "90", label: t("translation_cache.ttl_days", { days: 90 }) },
                { value: "0", label: t("translation_cache.ttl_never") },
              ]}
              className="h-8 w-36 text-xs"
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {confirmClear ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setConfirmClear(false)}
                className="h-8 text-xs"
              >
                {t("common.cancel")}
              </Button>
              <Button
                size="sm"
                variant="danger"
                data-testid="cache-clear-confirm-btn"
                onClick={handleConfirmClear}
                className="h-8 text-xs"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t("translation_cache.confirm_clear")}</span>
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={stats.entriesCount === 0 && stats.totalHits === 0}
              data-testid="cache-clear-btn"
              onClick={() => setConfirmClear(true)}
              className="h-8 text-xs"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{t("translation_cache.clear_cache")}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Recent Cached Entries Inspector */}
      {stats.entriesCount > 0 ? (
        <div className="space-y-2 border-t border-[var(--hibi-border)] pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]">
              {t("translation_cache.recent_entries")}
            </span>
            <div className="relative w-52">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute start-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--hibi-text-muted)]"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("translation_cache.filter_placeholder")}
                className="h-7 w-full rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-7 pe-6 text-[11px] text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
              />
              {query ? (
                <button
                  type="button"
                  aria-label={t("common.clear")}
                  onClick={() => setQuery("")}
                  className="absolute end-1.5 top-1/2 -translate-y-1/2 cursor-pointer text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </div>
          </div>

          <div
            data-testid="cache-entries-list"
            className="hibi-scroll max-h-48 divide-y divide-[var(--hibi-border)] rounded-lg border border-[var(--hibi-border)]"
          >
            {entries.length === 0 ? (
              <div className="px-3 py-3 text-center text-[11px] text-[var(--hibi-text-muted)]">
                {t("translation_cache.no_matches")}
              </div>
            ) : (
              entries.map((entry) => {
                const svcLabel =
                  entry.serviceName || serviceNameById.get(entry.serviceId) || `#${entry.serviceId}`;
                const fromCode =
                  langLabelById.get(entry.detectedSourceLang) ||
                  langLabelById.get(entry.fromLang) ||
                  "auto";
                const toCode =
                  langLabelById.get(entry.targetLanguage) ||
                  langLabelById.get(entry.toLang) ||
                  String(entry.toLang);

                return (
                  <div
                    key={entry.key}
                    className="flex items-start justify-between gap-2.5 px-3 py-2 text-[11.5px]"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="truncate font-medium text-[var(--hibi-text)]">
                        {entry.sourceText}
                      </div>
                      <div className="truncate text-[var(--hibi-text-muted)]">
                        {entry.translation}
                      </div>
                      <div className="text-[10.5px] tabular-nums text-[var(--hibi-text-muted)]">
                        {svcLabel} · {fromCode} → {toCode} ·{" "}
                        {t("translation_cache.entry_hits", { count: entry.hitCount })}
                      </div>
                    </div>
                    <button
                      type="button"
                      title={t("common.delete")}
                      aria-label={t("common.delete")}
                      onClick={() => translationCache.removeEntry(entry.key)}
                      className="shrink-0 cursor-pointer rounded p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-rose-500/12 hover:text-[var(--hibi-danger)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <div
          data-testid="cache-empty-state"
          className="rounded-lg border border-dashed border-[var(--hibi-border)] px-3 py-4 text-center text-xs text-[var(--hibi-text-muted)]"
        >
          {t("translation_cache.empty_state")}
        </div>
      )}
    </section>
  );
}
