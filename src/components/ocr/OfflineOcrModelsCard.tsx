import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  CloudDownload,
  HardDrive,
  Loader2,
  Lock,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  WifiOff,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/lib/i18n/useI18n";
import { useHibiStore } from "@/store/useHibiStore";
import {
  downloadOcrModel,
  formatModelByteSize,
  importTraineddataFile,
  listOcrModelStatuses,
  removeCachedOcrModel,
  type OcrModelProgressEvent,
  type OcrModelStatus,
} from "@/lib/ocr/ocrModelStore";

export interface OfflineOcrModelsCardProps {
  compact?: boolean;
  highlightLangCode?: string;
  onModelsChanged?: () => void;
  requirePinnedSha256?: boolean;
  onRequirePinnedSha256Change?: (enabled: boolean) => void | Promise<void>;
}

type FilterMode = "all" | "offline" | "remote";

const TESS_TO_BCP47: Readonly<Record<string, string>> = {
  por: "pt",
  eng: "en",
  spa: "es",
  fra: "fr",
  deu: "de",
  ita: "it",
  jpn: "ja",
  kor: "ko",
  chi_sim: "zh-Hans",
  chi_tra: "zh-Hant",
  rus: "ru",
  ara: "ar",
  ukr: "uk",
  pol: "pl",
  nld: "nl",
  tur: "tr",
  vie: "vi",
  hin: "hi",
  tha: "th",
  heb: "he",
  ell: "el",
  ces: "cs",
  swe: "sv",
  nor: "no",
  dan: "da",
  fin: "fi",
  hun: "hu",
  bul: "bg",
  hrv: "hr",
};

function createLanguageLabelResolver(locale: string): (model: OcrModelStatus) => string {
  let displayNames: Intl.DisplayNames | null = null;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function") {
      displayNames = new Intl.DisplayNames([locale], { type: "language" });
    }
  } catch {
    displayNames = null;
  }

  return (model: OcrModelStatus): string => {
    const bcp47 = TESS_TO_BCP47[model.code];
    if (displayNames && bcp47) {
      try {
        const localized = displayNames.of(bcp47);
        if (localized && localized.trim().length > 0) {
          return localized.charAt(0).toUpperCase() + localized.slice(1);
        }
      } catch {
        // Fall back to native name below
      }
    }
    return model.nativeName || model.label;
  };
}

export function OfflineOcrModelsCard({
  compact = false,
  highlightLangCode,
  onModelsChanged,
  requirePinnedSha256: controlledRequirePinnedSha256,
  onRequirePinnedSha256Change,
}: OfflineOcrModelsCardProps) {
  const { t, locale } = useI18n();
  const storeOptions = useHibiStore((s) => s.options);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const strictSwitchId = useId();
  const [models, setModels] = useState<OcrModelStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterMode>("all");
  const [downloading, setDownloading] = useState<Record<string, OcrModelProgressEvent>>({});
  const [feedback, setFeedback] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [savingStrictPolicy, setSavingStrictPolicy] = useState(false);

  const requirePinnedSha256 =
    controlledRequirePinnedSha256 ?? Boolean(storeOptions?.Ocr?.RequirePinnedSha256);

  const abortMapRef = useRef<Map<string, AbortController>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const resolveModelLabel = useMemo(() => createLanguageLabelResolver(locale), [locale]);

  const refreshModels = useCallback(async () => {
    try {
      const next = await listOcrModelStatuses();
      setModels(next);
    } catch {
      // Keep previous list on transient IDB error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshModels();
    return () => {
      for (const ctrl of abortMapRef.current.values()) {
        ctrl.abort();
      }
      abortMapRef.current.clear();
    };
  }, [refreshModels]);

  const offlineCount = useMemo(() => models.filter((m) => m.readyOffline).length, [models]);
  const pinnedCount = useMemo(() => models.filter((m) => Boolean(m.pinnedSha256)).length, [models]);
  const cachedTotalBytes = useMemo(
    () => models.reduce((acc, m) => acc + (m.cached && m.sizeBytes ? m.sizeBytes : 0), 0),
    [models]
  );

  const handleToggleRequirePinnedSha256 = useCallback(
    async (enabled: boolean) => {
      if (savingStrictPolicy) return;
      setSavingStrictPolicy(true);
      setFeedback(null);
      try {
        if (onRequirePinnedSha256Change) {
          await onRequirePinnedSha256Change(enabled);
        } else if (storeOptions) {
          await saveOptions({
            ...storeOptions,
            Ocr: {
              ...storeOptions.Ocr,
              RequirePinnedSha256: enabled,
            },
          });
        }
        setFeedback({
          kind: "info",
          text: enabled
            ? t("ocr_models.feedback_strict_pin_enabled")
            : t("ocr_models.feedback_strict_pin_disabled"),
        });
      } catch (err: unknown) {
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setSavingStrictPolicy(false);
      }
    },
    [onRequirePinnedSha256Change, saveOptions, savingStrictPolicy, storeOptions, t]
  );

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models
      .filter((m) => {
        if (filter === "offline" && !m.readyOffline) return false;
        if (filter === "remote" && m.readyOffline) return false;
        if (!q) return true;
        const displayLabel = resolveModelLabel(m).toLowerCase();
        return (
          m.code.toLowerCase().includes(q) ||
          displayLabel.includes(q) ||
          m.label.toLowerCase().includes(q) ||
          m.nativeName.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (highlightLangCode && a.code === highlightLangCode) return -1;
        if (highlightLangCode && b.code === highlightLangCode) return 1;
        if (a.bundled !== b.bundled) return a.bundled ? -1 : 1;
        if (a.readyOffline !== b.readyOffline) return a.readyOffline ? -1 : 1;
        return resolveModelLabel(a).localeCompare(resolveModelLabel(b), locale);
      });
  }, [filter, highlightLangCode, locale, models, query, resolveModelLabel]);

  const handleDownload = useCallback(
    async (code: string) => {
      if (abortMapRef.current.has(code)) return;
      const ctrl = new AbortController();
      abortMapRef.current.set(code, ctrl);
      setFeedback(null);
      setDownloading((prev) => ({
        ...prev,
        [code]: {
          tessLang: code,
          stage: "downloading",
          progress: 0.05,
          label: t("ocr_models.preparing_download", { code }),
        },
      }));

      try {
        const res = await downloadOcrModel(code, {
          signal: ctrl.signal,
          requirePinnedSha256,
          onProgress: (ev) => {
            setDownloading((prev) => ({ ...prev, [code]: ev }));
          },
        });
        await refreshModels();
        onModelsChanged?.();
        setFeedback({
          kind: "info",
          text: t("ocr_models.feedback_downloaded", {
            code,
            size: formatModelByteSize(res.sizeBytes),
          }),
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setFeedback({ kind: "error", text: msg });
      } finally {
        abortMapRef.current.delete(code);
        setDownloading((prev) => {
          const next = { ...prev };
          delete next[code];
          return next;
        });
      }
    },
    [onModelsChanged, refreshModels, requirePinnedSha256, t]
  );

  const handleCancelDownload = useCallback((code: string) => {
    const ctrl = abortMapRef.current.get(code);
    if (ctrl) {
      ctrl.abort();
    }
  }, []);

  const handleRemove = useCallback(
    async (code: string) => {
      setFeedback(null);
      try {
        await removeCachedOcrModel(code);
        await refreshModels();
        onModelsChanged?.();
        setFeedback({
          kind: "info",
          text: t("ocr_models.feedback_removed", { code }),
        });
      } catch (err: unknown) {
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [onModelsChanged, refreshModels, t]
  );

  const handleImportFile = useCallback(
    async (file: File) => {
      setImporting(true);
      setFeedback(null);
      try {
        const res = await importTraineddataFile(file);
        await refreshModels();
        onModelsChanged?.();
        setFeedback({
          kind: "info",
          text: t("ocr_models.feedback_imported", {
            code: res.tessLang,
            size: formatModelByteSize(res.sizeBytes),
          }),
        });
      } catch (err: unknown) {
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setImporting(false);
      }
    },
    [onModelsChanged, refreshModels, t]
  );

  const isOfflineNow = typeof navigator !== "undefined" && navigator.onLine === false;

  return (
    <div
      data-testid="offline-ocr-models-card"
      className={
        compact
          ? "space-y-3"
          : "space-y-3.5 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4"
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".traineddata,.gz,application/gzip,application/octet-stream"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.currentTarget.value = "";
          if (file) void handleImportFile(file);
        }}
      />

      {/* Header & Summary */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          {!compact ? (
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--hibi-text)]">
              <HardDrive className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
              <span>{t("ocr_models.title")}</span>
            </div>
          ) : null}
          <p className="text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
            {t("ocr_models.description")}
          </p>
        </div>

        <Button
          size="sm"
          variant="secondary"
          data-testid="ocr-import-model-btn"
          disabled={importing}
          onClick={() => fileInputRef.current?.click()}
          title={t("ocr_models.import_title")}
          className="shrink-0"
        >
          {importing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Upload className="h-3.5 w-3.5" />
          )}
          <span>{t("ocr_models.import_btn")}</span>
        </Button>
      </div>

      {/* Key Metrics Bar */}
      <div
        data-testid="offline-ocr-summary"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--hibi-text-muted)] tabular-nums"
      >
        <span>
          {t("ocr_models.wasm_core_label")}{" "}
          <strong className="font-semibold text-emerald-400">
            {t("ocr_models.wasm_core_bundled")}
          </strong>
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {t("ocr_models.ready_offline_label")}{" "}
          <strong className="font-semibold text-[var(--hibi-text)]">
            {offlineCount}/{models.length || 29}
          </strong>
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {t("ocr_models.cache_idb_label")}{" "}
          <strong className="font-semibold text-[var(--hibi-text)]">
            {formatModelByteSize(cachedTotalBytes)}
          </strong>
        </span>
        {isOfflineNow ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1 font-medium text-amber-400">
              <WifiOff className="h-3 w-3" />
              {t("ocr_models.offline_mode_active")}
            </span>
          </>
        ) : null}
        {requirePinnedSha256 ? (
          <>
            <span aria-hidden="true">·</span>
            <span
              data-testid="ocr-strict-pin-active-indicator"
              className="inline-flex items-center gap-1 font-medium text-emerald-400"
            >
              <ShieldCheck className="h-3 w-3" />
              {t("ocr_models.strict_pin_active_badge")}
            </span>
          </>
        ) : null}
      </div>

      {/* Strict SHA-256 Pinning Policy Toggle */}
      <div
        data-testid="ocr-strict-pin-row"
        className={`flex items-center justify-between gap-4 rounded-xl border px-3 py-2.5 transition-colors ${
          requirePinnedSha256
            ? "border-emerald-500/35 bg-emerald-500/[0.06]"
            : "border-[var(--hibi-border)] bg-[var(--hibi-bg)]/45"
        }`}
      >
        <label htmlFor={strictSwitchId} className="min-w-0 flex-1 cursor-pointer">
          <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--hibi-text)]">
            <ShieldCheck
              className={`h-3.5 w-3.5 shrink-0 ${
                requirePinnedSha256 ? "text-emerald-400" : "text-[var(--hibi-text-muted)]"
              }`}
            />
            <span>{t("ocr_models.strict_pin_label")}</span>
          </span>
          <span className="mt-0.5 block text-[11px] leading-snug text-[var(--hibi-text-muted)]">
            {t("ocr_models.strict_pin_desc", {
              pinned: pinnedCount,
              total: models.length || 29,
            })}
          </span>
        </label>
        <Switch
          id={strictSwitchId}
          data-testid="ocr-require-pinned-sha256-switch"
          aria-label={t("ocr_models.strict_pin_label")}
          checked={requirePinnedSha256}
          disabled={savingStrictPolicy || (!onRequirePinnedSha256Change && !storeOptions)}
          onCheckedChange={(checked) => void handleToggleRequirePinnedSha256(checked)}
        />
      </div>

      {/* Feedback Banner */}
      {feedback ? (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          data-testid="offline-ocr-feedback"
          className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px] ${
            feedback.kind === "error"
              ? "border-red-500/35 bg-red-500/10 text-red-300"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            aria-label={t("ocr_models.dismiss_notice_aria")}
            onClick={() => setFeedback(null)}
            className="shrink-0 cursor-pointer opacity-75 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Search + Filter Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
          <input
            type="text"
            aria-label={t("ocr_models.search_aria")}
            data-testid="offline-ocr-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("ocr_models.search_placeholder")}
            className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-3 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] focus:border-[var(--hibi-accent)] focus:outline-none"
          />
        </div>

        <div
          role="tablist"
          aria-label={t("ocr_models.filter_tablist_aria")}
          className="inline-flex items-center rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5 text-[11px]"
        >
          {(
            [
              { id: "all", label: t("ocr_models.tab_all", { count: models.length }) },
              { id: "offline", label: t("ocr_models.tab_offline", { count: offlineCount }) },
              {
                id: "remote",
                label: t("ocr_models.tab_extras", {
                  count: Math.max(0, models.length - offlineCount),
                }),
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              onClick={() => setFilter(tab.id)}
              className={`h-7 cursor-pointer rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 font-medium transition-colors ${
                filter === tab.id
                  ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Language Model Rows */}
      <div
        data-testid="offline-ocr-list"
        className={`divide-y divide-[var(--hibi-border)] overflow-y-auto rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/45 ${
          compact ? "max-h-[320px]" : "max-h-[296px]"
        }`}
      >
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--hibi-text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t("ocr_models.loading")}</span>
          </div>
        ) : filteredModels.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--hibi-text-muted)]">
            {t("ocr_models.empty_query", { query })}
          </div>
        ) : (
          filteredModels.map((model) => {
            const displayLabel = resolveModelLabel(model);
            const activeDownload = downloading[model.code];
            const isHighlighted = highlightLangCode === model.code;
            const isPinnedRemote = !model.readyOffline && Boolean(model.pinnedSha256);
            const isBlockedByStrictPin =
              requirePinnedSha256 && !model.readyOffline && !model.pinnedSha256;
            const statusText = model.bundled
              ? t("ocr_models.status_bundled", { size: model.approxSizeMb.toFixed(1) })
              : model.source === "imported"
                ? t("ocr_models.status_imported", {
                    size: formatModelByteSize(model.sizeBytes ?? 0),
                  })
                : model.cached
                  ? t("ocr_models.status_cached", {
                      size: formatModelByteSize(model.sizeBytes ?? 0),
                    })
                  : isBlockedByStrictPin
                    ? t("ocr_models.status_remote_pin_blocked", {
                        size: model.approxSizeMb.toFixed(1),
                      })
                    : t("ocr_models.status_remote", { size: model.approxSizeMb.toFixed(1) });

            return (
              <div
                key={model.code}
                data-testid={`ocr-model-row-${model.code}`}
                data-strict-blocked={isBlockedByStrictPin ? "true" : undefined}
                className={`flex items-center justify-between gap-3 px-3 py-2 text-xs transition-colors ${
                  isHighlighted ? "bg-[var(--hibi-accent-soft)]/50" : ""
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-[var(--hibi-text)]">
                      {displayLabel}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--hibi-text-muted)]">
                      {model.code}
                    </span>
                    {model.nativeName !== displayLabel ? (
                      <span className="hidden truncate text-[11px] text-[var(--hibi-text-muted)] sm:inline">
                        · {model.nativeName}
                      </span>
                    ) : null}
                    {model.integrity === "sha256-pinned" ? (
                      <span
                        className="inline-flex items-center gap-0.5 font-mono text-[10px] text-emerald-400/90"
                        title={model.sha256 ? `SHA-256: ${model.sha256}` : undefined}
                      >
                        <ShieldCheck className="h-3 w-3" />
                        <span>{t("ocr_models.badge_sha256")}</span>
                      </span>
                    ) : isPinnedRemote ? (
                      <span
                        className="inline-flex items-center gap-0.5 font-mono text-[10px] text-emerald-400/80"
                        title={model.pinnedSha256 ? `SHA-256: ${model.pinnedSha256}` : undefined}
                      >
                        <ShieldCheck className="h-3 w-3" />
                        <span>{t("ocr_models.badge_pinned_remote")}</span>
                      </span>
                    ) : null}
                  </div>
                  <div
                    className={`mt-0.5 text-[11px] ${
                      isBlockedByStrictPin ? "text-amber-400/90" : "text-[var(--hibi-text-muted)]"
                    }`}
                  >
                    {activeDownload ? (
                      <span className="text-[var(--hibi-accent-text)]">
                        {activeDownload.label}
                      </span>
                    ) : (
                      statusText
                    )}
                  </div>
                  {activeDownload ? (
                    <div className="mt-1 h-1 w-full max-w-[220px] overflow-hidden rounded-full bg-[var(--hibi-border)]">
                      <div
                        className="h-full bg-[var(--hibi-accent)] transition-all duration-150"
                        style={{
                          width: `${Math.max(8, Math.min(100, Math.round(activeDownload.progress * 100)))}%`,
                        }}
                      />
                    </div>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {activeDownload ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleCancelDownload(model.code)}
                      aria-label={t("ocr_models.cancel_aria", { label: displayLabel })}
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>{t("ocr_models.cancel_btn")}</span>
                    </Button>
                  ) : model.readyOffline ? (
                    <>
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          {model.bundled
                            ? t("ocr_models.badge_bundled")
                            : t("ocr_models.badge_offline")}
                        </span>
                      </span>
                      {!model.bundled && model.cached ? (
                        <button
                          type="button"
                          aria-label={t("ocr_models.remove_aria", { label: displayLabel })}
                          onClick={() => void handleRemove(model.code)}
                          className="ms-1 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] text-[var(--hibi-text-muted)] transition-colors hover:bg-red-500/15 hover:text-red-400"
                          title={t("ocr_models.remove_title")}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={isOfflineNow || isBlockedByStrictPin}
                      title={
                        isBlockedByStrictPin ? t("ocr_models.strict_pin_blocked_title") : undefined
                      }
                      onClick={() => void handleDownload(model.code)}
                      aria-label={t("ocr_models.download_aria", { label: displayLabel })}
                    >
                      {isBlockedByStrictPin ? (
                        <>
                          <Lock className="h-3.5 w-3.5" />
                          <span>{t("ocr_models.strict_pin_blocked_btn")}</span>
                        </>
                      ) : (
                        <>
                          <CloudDownload className="h-3.5 w-3.5" />
                          <span>{t("ocr_models.download_btn")}</span>
                        </>
                      )}
                    </Button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
