import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  ExternalLink,
  Loader2,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import {
  downloadAndVerifyCatalogPack,
  filterXdxfCatalog,
  formatShortSha256,
  listXdxfCatalogSpecs,
  type XdxfCatalogCategory,
  type XdxfCatalogEntrySpec,
  type XdxfInstallProgress,
} from "@/lib/offlineDict/xdxfCatalog";
import { formatOfflineBytes } from "@/lib/offlineDict/offlineDictStorage";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

export interface XdxfCatalogPanelProps {
  onLookupInstalled: (dictId: string, sampleTerm: string) => void;
}

export function XdxfCatalogPanel({ onLookupInstalled }: XdxfCatalogPanelProps) {
  const { t, formatNumber } = useI18n();
  const offlineDictionaries = useHibiStore((s) => s.offlineDictionaries);
  const importOfflineXdxfDictionary = useHibiStore((s) => s.importOfflineXdxfDictionary);
  const deleteOfflineDictionary = useHibiStore((s) => s.deleteOfflineDictionary);
  const showToast = useHibiStore((s) => s.showToast);

  const catalogSpecs = useMemo(() => listXdxfCatalogSpecs(), []);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPair, setSelectedPair] = useState<string>("all");
  const [selectedCategory, setSelectedCategory] = useState<XdxfCatalogCategory | "all">("all");
  const [progressMap, setProgressMap] = useState<Record<string, XdxfInstallProgress>>({});

  const installedIds = useMemo(
    () => new Set(offlineDictionaries.map((d) => d.id)),
    [offlineDictionaries]
  );

  const langPairs = useMemo(() => {
    const set = new Set<string>();
    for (const spec of catalogSpecs) {
      set.add(`${spec.sourceLang}->${spec.targetLang}`);
    }
    return Array.from(set);
  }, [catalogSpecs]);

  const filteredSpecs = useMemo(
    () =>
      filterXdxfCatalog(catalogSpecs, {
        query: searchQuery,
        langPair: selectedPair,
        category: selectedCategory,
      }),
    [catalogSpecs, searchQuery, selectedCategory, selectedPair]
  );

  const installedCount = useMemo(
    () => catalogSpecs.filter((spec) => installedIds.has(spec.id)).length,
    [catalogSpecs, installedIds]
  );

  const handleInstall = async (spec: XdxfCatalogEntrySpec) => {
    setProgressMap((prev) => ({
      ...prev,
      [spec.id]: { stage: "downloading", percent: 10 },
    }));

    try {
      const outcome = await downloadAndVerifyCatalogPack(spec.id, {
        onProgress: (p) => {
          setProgressMap((prev) => ({
            ...prev,
            [spec.id]: p,
          }));
        },
      });

      await importOfflineXdxfDictionary({
        id: spec.id,
        name: spec.name,
        fileName: spec.fileName,
        description: `${spec.description} · ${spec.license}`,
        sourceLang: spec.sourceLang,
        targetLang: spec.targetLang,
        rawXdxf: outcome.rawXdxf,
        compression: "none",
        preParsed: outcome.parsed,
      });

      setProgressMap((prev) => ({
        ...prev,
        [spec.id]: {
          stage: "installed",
          percent: 100,
          computedSha256: outcome.computedSha256,
        },
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : t("xdxf_catalog.install_error_generic");
      setProgressMap((prev) => ({
        ...prev,
        [spec.id]: {
          stage: "error",
          percent: 0,
          error: message,
        },
      }));
      showToast(t("xdxf_catalog.install_failed_title"), message, "error");
    }
  };

  const renderStageLabel = (progress: XdxfInstallProgress): string => {
    switch (progress.stage) {
      case "downloading":
        return t("xdxf_catalog.stage_downloading");
      case "verifying":
        return t("xdxf_catalog.stage_verifying");
      case "indexing":
        return t("xdxf_catalog.stage_indexing");
      case "installed":
        return t("xdxf_catalog.stage_installed");
      case "error":
        return t("xdxf_catalog.stage_error");
      default:
        return "";
    }
  };

  return (
    <div
      data-testid="xdxf-catalog-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Header & Filter Bar */}
      <div className="space-y-2.5 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[var(--hibi-text)]">
              {t("xdxf_catalog.title")}
            </h3>
            <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
              {t("xdxf_catalog.subtitle")}
            </p>
          </div>
          <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span>
              {t("xdxf_catalog.installed_counter", {
                installed: installedCount,
                total: catalogSpecs.length,
              })}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex min-w-[200px] flex-1 items-center">
            <Search className="pointer-events-none absolute start-3 h-3.5 w-3.5 text-[var(--hibi-text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              data-testid="xdxf-catalog-search"
              aria-label={t("xdxf_catalog.search_placeholder")}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("xdxf_catalog.search_placeholder")}
              className="h-8 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-8 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/75 outline-none focus:border-[var(--hibi-accent)]"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label={t("common.clear")}
                onClick={() => setSearchQuery("")}
                className="absolute end-2 cursor-pointer rounded p-0.5 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          <div
            role="group"
            aria-label={t("xdxf_catalog.filter_lang_aria")}
            className="flex flex-wrap items-center gap-1"
          >
            <button
              type="button"
              onClick={() => setSelectedPair("all")}
              aria-pressed={selectedPair === "all"}
              className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                selectedPair === "all"
                  ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {t("xdxf_catalog.filter_all")}
            </button>
            {langPairs.map((pair) => {
              const active = selectedPair === pair;
              return (
                <button
                  key={pair}
                  type="button"
                  onClick={() => setSelectedPair(pair)}
                  aria-pressed={active}
                  className={`cursor-pointer rounded-md px-2 py-1 font-mono text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  {pair.replace("->", " → ")}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Catalog List */}
      <div className="hibi-scroll min-h-0 flex-1 overflow-y-auto">
        {filteredSpecs.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 p-10 text-center">
            <Search className="h-6 w-6 text-[var(--hibi-text-muted)]" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-[var(--hibi-text)]">
                {t("xdxf_catalog.empty_title")}
              </p>
              <p className="text-xs text-[var(--hibi-text-muted)]">
                {t("xdxf_catalog.empty_desc")}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setSearchQuery("");
                setSelectedPair("all");
                setSelectedCategory("all");
              }}
            >
              {t("xdxf_catalog.clear_filters")}
            </Button>
          </div>
        ) : (
          <div className="divide-y divide-[var(--hibi-border)]">
            {filteredSpecs.map((spec) => {
              const isInstalled = installedIds.has(spec.id);
              const progress = progressMap[spec.id];
              const isBusy =
                progress?.stage === "downloading" ||
                progress?.stage === "verifying" ||
                progress?.stage === "indexing";

              return (
                <div
                  key={spec.id}
                  data-testid={`xdxf-catalog-row-${spec.id}`}
                  className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--hibi-surface)]/70 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <h4 className="text-[13px] font-semibold text-[var(--hibi-text)]">
                        {spec.name}
                      </h4>
                      {isInstalled ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                          <Check className="h-3 w-3" />
                          <span>{t("xdxf_catalog.status_installed")}</span>
                        </span>
                      ) : null}
                    </div>

                    <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                      {spec.description}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                      <span className="text-[var(--hibi-text)]">
                        {spec.sourceLang} → {spec.targetLang}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {formatNumber(spec.entryCount)}{" "}
                        {t("ui_dictionary.verbetes").replace(/\s*·\s*$/, "")}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatOfflineBytes(spec.byteSize)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{spec.license}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        title={`SHA-256: ${spec.sha256}`}
                        className="inline-flex items-center gap-1 text-emerald-400/90"
                      >
                        <ShieldCheck className="h-3 w-3 shrink-0" />
                        <span>SHA-256 {formatShortSha256(spec.sha256)}</span>
                      </span>
                    </div>

                    {isBusy && progress ? (
                      <div className="max-w-xs space-y-1 pt-1">
                        <div className="flex items-center justify-between text-[11px] text-[var(--hibi-accent-text)]">
                          <span>{renderStageLabel(progress)}</span>
                          <span className="font-mono tabular-nums">{progress.percent}%</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hibi-elevated)]">
                          <div
                            className="h-full rounded-full bg-[var(--hibi-accent)] transition-[width] duration-200"
                            style={{ width: `${progress.percent}%` }}
                          />
                        </div>
                      </div>
                    ) : null}

                    {progress?.stage === "error" && progress.error ? (
                      <div className="flex items-center gap-1.5 pt-1 text-[11px] text-rose-400">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>{progress.error}</span>
                      </div>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {isInstalled ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          data-testid={`xdxf-catalog-lookup-${spec.id}`}
                          onClick={() => onLookupInstalled(spec.id, spec.sampleTerm)}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>{t("xdxf_catalog.lookup_now")}</span>
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={isBusy}
                          title={t("xdxf_catalog.reinstall")}
                          aria-label={t("xdxf_catalog.reinstall")}
                          onClick={() => void handleInstall(spec)}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={isBusy}
                          title={t("ui_dictionary.remover_dicionario")}
                          aria-label={t("services_mgr.remove_service_aria", { name: spec.name })}
                          onClick={() => void deleteOfflineDictionary(spec.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        disabled={isBusy}
                        data-testid={`xdxf-catalog-install-${spec.id}`}
                        onClick={() => void handleInstall(spec)}
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {isBusy ? renderStageLabel(progress) : t("xdxf_catalog.install_action")}
                        </span>
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
