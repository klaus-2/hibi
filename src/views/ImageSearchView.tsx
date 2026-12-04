import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Shapes,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { searchWikimediaCommons } from "@/lib/wikimedia/wikimediaClient";
import { WIKIMEDIA_DEFAULT_PAGE_SIZE } from "@/lib/wikimedia/wikimediaCommons";
import type {
  WikimediaImageItem,
  WikimediaMediaFilter,
  WikimediaSearchResponse,
  WikimediaSortMode,
} from "@/lib/wikimedia/wikimediaTypes";
import { WikimediaImageCard } from "@/components/images/WikimediaImageCard";
import { WikimediaLightboxViewer } from "@/components/images/WikimediaLightboxViewer";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";

const MEDIA_FILTERS: ReadonlyArray<{
  id: WikimediaMediaFilter;
  key: string;
  icon: typeof Layers;
}> = [
  { id: "all", key: "images.filter_all", icon: Layers },
  { id: "photos", key: "images.filter_photos", icon: ImageIcon },
  { id: "diagrams", key: "images.filter_diagrams", icon: Shapes },
];

const CURATED_TOPICS: ReadonlyArray<{ label: string; query: string; filter: WikimediaMediaFilter }> =
  [
    { label: "Mount Fuji", query: "Mount Fuji", filter: "photos" },
    { label: "Solar System", query: "solar system", filter: "diagrams" },
    { label: "Kintsugi", query: "kintsugi", filter: "all" },
    { label: "Human heart", query: "human heart", filter: "diagrams" },
    { label: "Origami", query: "origami", filter: "all" },
    { label: "Sakura Kyoto", query: "Kyoto sakura", filter: "photos" },
  ];

const DEFAULT_INITIAL_QUERY = "Mount Fuji";

export function ImageSearchView() {
  const { t, formatNumber } = useI18n();
  const pendingImageSearchQuery = useHibiStore((s) => s.pendingImageSearchQuery);
  const clearPendingImageSearchQuery = useHibiStore((s) => s.clearPendingImageSearchQuery);

  const [inputValue, setInputValue] = useState(
    () => pendingImageSearchQuery || DEFAULT_INITIAL_QUERY
  );
  const [activeQuery, setActiveQuery] = useState(
    () => pendingImageSearchQuery || DEFAULT_INITIAL_QUERY
  );
  const [filter, setFilter] = useState<WikimediaMediaFilter>("all");
  const [sort, setSort] = useState<WikimediaSortMode>("relevance");
  const [offset, setOffset] = useState(0);
  const [pageHistory, setPageHistory] = useState<number[]>([0]);

  const [response, setResponse] = useState<WikimediaSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const requestGenRef = useRef(0);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const runSearch = useCallback(
    async (params: {
      query: string;
      filter: WikimediaMediaFilter;
      sort: WikimediaSortMode;
      offset: number;
      bypassCache?: boolean;
    }) => {
      const clean = params.query.trim();
      if (!clean) {
        setResponse(null);
        setErrorMsg(null);
        setLoading(false);
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const gen = ++requestGenRef.current;

      setLoading(true);
      setErrorMsg(null);

      try {
        const res = await searchWikimediaCommons({
          query: clean,
          filter: params.filter,
          sort: params.sort,
          offset: params.offset,
          limit: WIKIMEDIA_DEFAULT_PAGE_SIZE,
          signal: controller.signal,
          bypassCache: params.bypassCache,
        });
        if (gen !== requestGenRef.current) return;
        setResponse(res);
        setViewerIndex(null);
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      } catch (err: unknown) {
        if (gen !== requestGenRef.current) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : t("ui_images.falha_ao_consultar_imagens_no_wikimedia_co")
        );
      } finally {
        if (gen === requestGenRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  // Sync incoming cross-module query (e.g. from Dictionary or Command Palette)
  useEffect(() => {
    if (pendingImageSearchQuery) {
      const incoming = pendingImageSearchQuery;
      clearPendingImageSearchQuery();
      setInputValue(incoming);
      setActiveQuery(incoming);
      setOffset(0);
      setPageHistory([0]);
    }
  }, [clearPendingImageSearchQuery, pendingImageSearchQuery]);

  // Execute search whenever activeQuery, filter, sort, or offset changes
  useEffect(() => {
    void runSearch({ query: activeQuery, filter, sort, offset });
    return () => {
      abortRef.current?.abort();
    };
  }, [activeQuery, filter, offset, runSearch, sort]);

  const submitQuery = (nextQuery: string, nextFilter?: WikimediaMediaFilter) => {
    const clean = nextQuery.trim();
    if (!clean) return;
    setInputValue(clean);
    if (nextFilter) setFilter(nextFilter);
    setActiveQuery(clean);
    setOffset(0);
    setPageHistory([0]);
  };

  const handleFilterChange = (nextFilter: WikimediaMediaFilter) => {
    if (nextFilter === filter) return;
    setFilter(nextFilter);
    setOffset(0);
    setPageHistory([0]);
  };

  const handleSortChange = (nextSort: WikimediaSortMode) => {
    if (nextSort === sort) return;
    setSort(nextSort);
    setOffset(0);
    setPageHistory([0]);
  };

  const handleNextPage = () => {
    const nextOff = response?.pagination.nextOffset;
    if (nextOff === null || nextOff === undefined) return;
    setPageHistory((prev) => [...prev, nextOff]);
    setOffset(nextOff);
  };

  const handlePrevPage = () => {
    if (pageHistory.length <= 1) return;
    const nextHistory = pageHistory.slice(0, -1);
    const prevOff = nextHistory[nextHistory.length - 1] ?? 0;
    setPageHistory(nextHistory);
    setOffset(prevOff);
  };

  const items: WikimediaImageItem[] = response?.items ?? [];
  const currentPage = pageHistory.length;
  const totalHits = response?.pagination.totalHits ?? null;
  const rangeStart = items.length > 0 ? offset + 1 : 0;
  const rangeEnd = offset + items.length;

  return (
    <div
      data-testid="wikimedia-search-view"
      data-loading={loading ? "true" : "false"}
      className="@container flex h-full flex-col gap-3 p-3 sm:p-4"
    >
      {/* Top Search & Media Filter Bar */}
      <div className="relative space-y-2.5 overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3.5">
        {loading ? (
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 h-0.5 animate-pulse bg-[var(--hibi-accent)]"
          />
        ) : null}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitQuery(inputValue);
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <div className="relative flex min-w-[240px] flex-1 items-center">
            <Search className="pointer-events-none absolute start-3 h-4 w-4 text-[var(--hibi-accent-text)]" />
            <input
              type="text"
              dir="auto"
              value={inputValue}
              data-testid="wikimedia-search-input"
              aria-label={t("ui_dictionary.buscar_imagens_no_wikimedia_commons")}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={t("images.search_placeholder")}
              className="h-9 w-full rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-9 pe-9 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/75 outline-none focus:border-[var(--hibi-accent)]"
            />
            {inputValue ? (
              <button
                type="button"
                aria-label={t("ui_images.limpar_campo_de_busca")}
                onClick={() => setInputValue("")}
                className="absolute end-2.5 cursor-pointer rounded p-0.5 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={loading || !inputValue.trim()}
            data-testid="wikimedia-search-submit"
            className="h-9 whitespace-nowrap px-4"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Search className="h-3.5 w-3.5" />
            )}
            <span>{t("images.search_action")}</span>
          </Button>

          {/* Interactive Media Type Filter: All / Photos / Diagrams */}
          <div
            role="tablist"
            aria-label={t("ui_images.filtrar_tipo_de_midia")}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/60 p-1"
          >
            {MEDIA_FILTERS.map((f) => {
              const Icon = f.icon;
              const active = filter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`wikimedia-filter-${f.id}`}
                  onClick={() => handleFilterChange(f.id)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{t(f.key)}</span>
                </button>
              );
            })}
          </div>

          {/* Sort Mode Selector */}
          <select
            aria-label={t("ui_images.ordenacao_dos_resultados")}
            data-testid="wikimedia-sort-select"
            value={sort}
            onChange={(e) => handleSortChange(e.target.value === "newest" ? "newest" : "relevance")}
            className="h-9 cursor-pointer rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          >
            <option value="relevance">{t("ui_images.relevancia")}</option>
            <option value="newest">{t("ui_images.mais_recentes")}</option>
          </select>
        </form>

        {/* Quick Topic Shortcuts + Quiet Tabular Result Summary */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-[var(--hibi-text-muted)]">{t("ui_images.sugestoes")}</span>
            {CURATED_TOPICS.map((topic) => (
              <button
                key={topic.label}
                type="button"
                onClick={() => submitQuery(topic.query, topic.filter)}
                className="cursor-pointer whitespace-nowrap rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-bg)]/50 px-2 py-0.5 text-[11px] text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent-pill-border)] hover:text-[var(--hibi-text)]"
              >
                {topic.label}
              </button>
            ))}
          </div>

          <div
            data-testid="wikimedia-status-meta"
            className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]"
          >
            {loading && !response ? (
              <span>{t("ui_images.consultando_wikimedia_commons")}</span>
            ) : response ? (
              <span>
                {totalHits !== null
                  ? t("ui_images.resultados", { v1: formatNumber(totalHits) })
                  : ""}
                {t("ui_images.pagina")} {currentPage} {t("ui_images.wikimedia_commons_api_publica")} </span>
            ) : (
              <span>{t("ui_images.wikimedia_commons_api_publica_gratuita")}</span>
            )}
          </div>
        </div>
      </div>

      {/* Main Gallery Viewport */}
      <div
        ref={scrollContainerRef}
        className="hibi-scroll min-h-0 flex-1 overflow-y-auto pe-0.5"
      >
        {errorMsg ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-rose-400/35 bg-rose-500/10 p-8 text-center">
            <AlertCircle className="h-6 w-6 text-[var(--hibi-danger)]" />
            <div className="max-w-md space-y-1">
              <p className="text-sm font-medium text-[var(--hibi-text)]">{errorMsg}</p>
              <p className="text-xs text-[var(--hibi-text-muted)]">
                {t("ui_images.a_busca_usa_a_api_publica_gratuita_do_wiki")} </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() =>
                void runSearch({ query: activeQuery, filter, sort, offset, bypassCache: true })
              }
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t("common.retry")}</span>
            </Button>
          </div>
        ) : loading && items.length === 0 ? (
          <div
            aria-label={t("ui_images.carregando_imagens_do_wikimedia_commons")}
            className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
          >
            {Array.from({ length: 12 }).map((_, idx) => (
              <div
                key={idx}
                className="overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]"
              >
                <div className="aspect-[4/3] animate-pulse bg-[var(--hibi-elevated)]/60" />
                <div className="space-y-2 p-3">
                  <div className="h-3.5 w-3/4 animate-pulse rounded bg-[var(--hibi-elevated)]/70" />
                  <div className="h-2.5 w-1/2 animate-pulse rounded bg-[var(--hibi-elevated)]/50" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-10 text-center">
            <ImageIcon className="h-7 w-7 text-[var(--hibi-text-muted)]" />
            <div className="max-w-md space-y-1">
              <p className="text-sm font-semibold text-[var(--hibi-text)]">
                {t("ui_images.nenhuma_imagem_encontrada_para")}{activeQuery}&rdquo;
              </p>
              <p className="text-xs text-[var(--hibi-text-muted)]">
                {filter !== "all"
                  ? t("ui_images.tente_alternar_o_filtro_para_todos_ou_usar")
                  : t("ui_images.experimente_termos_mais_amplos_ou_clique_e")}
              </p>
            </div>
            {filter !== "all" ? (
              <Button
                type="button"
                size="sm"
                variant="primary"
                onClick={() => handleFilterChange("all")}
              >
                {t("ui_images.mostrar_todos_os_tipos")} </Button>
            ) : null}
          </div>
        ) : (
          <div
            data-testid="wikimedia-results-grid"
            className={`grid grid-cols-1 gap-3.5 transition-opacity duration-150 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 ${
              loading ? "opacity-60" : "opacity-100"
            }`}
          >
            {items.map((item, idx) => (
              <WikimediaImageCard
                key={`${item.pageId}-${item.index}`}
                item={item}
                onSelect={() => setViewerIndex(idx)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Pagination Footer */}
      {items.length > 0 || pageHistory.length > 1 ? (
        <footer
          data-testid="wikimedia-pagination"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3.5 py-2"
        >
          <span className="font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
            {items.length > 0
              ? t("ui_images.exibindo", { v1: formatNumber(rangeStart), v2: formatNumber(rangeEnd) })
              : t("ui_images.sem_mais_itens_nesta_pagina")}
            {totalHits !== null ? ` ${t("ui_images.of_approx", { total: formatNumber(totalHits) })}` : ""}
          </span>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={loading || pageHistory.length <= 1}
              data-testid="wikimedia-prev-page"
              onClick={handlePrevPage}
              className="whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
              <span>{t("images.prev_page")}</span>
            </Button>

            <span
              data-testid="wikimedia-page-indicator"
              className="min-w-[72px] text-center font-mono text-xs font-medium tabular-nums text-[var(--hibi-text)]"
            >
              {currentPage}
            </span>

            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={loading || !response?.pagination.hasNextPage}
              data-testid="wikimedia-next-page"
              onClick={handleNextPage}
              className="whitespace-nowrap"
            >
              <span>{t("images.next_page")}</span>
              <ArrowRight className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
            </Button>
          </div>
        </footer>
      ) : null}

      {/* In-Place High-Resolution Lightbox Viewer */}
      <WikimediaLightboxViewer
        items={items}
        activeIndex={viewerIndex}
        onSelectIndex={(nextIdx) => setViewerIndex(nextIdx)}
        onClose={() => setViewerIndex(null)}
      />
    </div>
  );
}
