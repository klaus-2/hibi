import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Database,
  ExternalLink,
  Globe,
  Loader2,
  Search,
  Sparkles,
  Volume2,
} from "lucide-react";
import {
  selectEnabledLanguages,
  selectOrderedDictionaries,
  useHibiStore,
} from "@/store/useHibiStore";
import { invoke, listen, openExternalUrl } from "@/lib/tauri";
import { ServiceDockBar } from "@/components/services/ServiceDockBar";
import { OfflineDictionaryWorkspace } from "@/components/dictionary/OfflineDictionaryWorkspace";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { HibiCompanion } from "@/components/mascot/HibiCompanion";
import { useI18n } from "@/lib/i18n/useI18n";
import type { ServiceMeta, TranslationOutput } from "@/types/hibi";

const QUICK_SAMPLES = ["komorebi", "saudade", "serendipity", "ubiquitous"];

function buildSandboxedDictDoc(html: string, isLight: boolean): string {
  const fg = isLight ? "#1f1a2e" : "#eceaf6";
  const muted = isLight ? "#5e5674" : "#a39db8";
  const link = isLight ? "#5948d6" : "#b3a7ff";
  const border = isLight ? "rgba(31,26,46,0.12)" : "rgba(255,255,255,0.12)";
  const surface = isLight ? "rgba(31,26,46,0.035)" : "rgba(255,255,255,0.035)";

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<base target="_blank" />
<style>
  :root { color-scheme: ${isLight ? "light" : "dark"}; }
  body {
    margin: 0;
    padding: 18px 22px;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13.5px;
    line-height: 1.65;
    color: ${fg};
    background: transparent;
    word-break: break-word;
  }
  a { color: ${link}; text-decoration: none; }
  a:hover { text-decoration: underline; }
  img { max-width: 100%; height: auto; border-radius: 8px; }
  table { border-collapse: collapse; max-width: 100%; }
  th, td { border: 1px solid ${border}; padding: 6px 8px; }
  h1, h2, h3, h4 { margin: 0 0 8px 0; line-height: 1.3; }
  p { margin: 0 0 10px 0; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; background: ${surface}; padding: 1px 4px; border-radius: 4px; }
  .hibi-ai-search-result { display: flex; flex-direction: column; gap: 16px; }
  .hibi-ai-search-header { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; border-bottom: 1px solid ${border}; padding-bottom: 10px; }
  .hibi-ai-search-provider { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: ${link}; }
  .hibi-ai-search-answer { font-size: 13.5px; line-height: 1.68; }
  .hibi-ai-search-sources { border-top: 1px solid ${border}; padding-top: 12px; display: flex; flex-direction: column; gap: 8px; }
  .hibi-ai-search-sources h4 { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: ${muted}; margin-bottom: 4px; }
  .hibi-ai-source-card { display: block; padding: 10px 12px; border: 1px solid ${border}; border-radius: 10px; background: ${surface}; }
  .hibi-ai-source-title { font-weight: 600; font-size: 12.5px; color: ${fg}; margin-bottom: 2px; }
  .hibi-ai-source-url { font-family: ui-monospace, monospace; font-size: 10.5px; color: ${link}; margin-bottom: 4px; word-break: break-all; }
  .hibi-ai-source-snippet { font-size: 12px; color: ${muted}; line-height: 1.45; }
  .hibi-dict-article { display: flex; flex-direction: column; gap: 14px; }
  .hibi-dict-header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; border-bottom: 1px solid ${border}; padding-bottom: 10px; }
  .hibi-dict-title-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px; }
  .hibi-dict-word { font-size: 20px; font-weight: 700; margin: 0; letter-spacing: -0.01em; color: ${fg}; }
  .hibi-dict-phonetic { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; color: ${link}; background: ${surface}; border: 1px solid ${border}; padding: 1px 7px; border-radius: 6px; }
  .hibi-dict-source-badge { font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: ${muted}; }
  .hibi-dict-gloss { padding: 10px 12px; border: 1px solid ${border}; border-left: 3px solid ${link}; border-radius: 8px; background: ${surface}; }
  .hibi-dict-gloss-label { display: inline-block; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: ${link}; margin-bottom: 3px; }
  .hibi-dict-gloss-text { margin: 0; font-size: 14.5px; font-weight: 600; color: ${fg}; }
  .hibi-dict-summary { display: flex; flex-direction: column; gap: 4px; }
  .hibi-dict-summary-title { font-size: 15px; font-weight: 600; margin: 0; color: ${fg}; }
  .hibi-dict-summary-desc { font-size: 12px; font-style: italic; color: ${muted}; margin: 0; }
  .hibi-dict-summary-body { margin: 4px 0 0 0; font-size: 13.5px; line-height: 1.65; color: ${fg}; }
  .hibi-dict-section { display: flex; flex-direction: column; gap: 6px; }
  .hibi-dict-pos-row { display: flex; align-items: center; gap: 8px; }
  .hibi-dict-pos { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: ${link}; }
  .hibi-dict-lang-tag { font-size: 10px; font-weight: 600; color: ${muted}; border: 1px solid ${border}; border-radius: 4px; padding: 0 5px; }
  .hibi-dict-list { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 8px; }
  .hibi-dict-item { padding-left: 2px; }
  .hibi-dict-def { margin: 0; color: ${fg}; }
  .hibi-dict-example { margin: 3px 0 0 0; font-size: 12.5px; font-style: italic; color: ${muted}; }
  .hibi-dict-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 5px; }
  .hibi-dict-chip { font-size: 11px; color: ${fg}; background: ${surface}; border: 1px solid ${border}; border-radius: 6px; padding: 1px 7px; }
  .hibi-dict-meta { margin-top: 4px; font-size: 11px; color: ${muted}; }
</style>
</head>
<body>${html}</body>
</html>`;
}

function hasVisibleHtmlText(html: string): boolean {
  const visible = html
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<template\b[\s\S]*?<\/template>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return visible.length > 0;
}

export function DictionaryView({ initialWord = "" }: { initialWord?: string }) {
  const { t, formatNumber } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const hibiTheme = useHibiStore((s) => s.hibiTheme);
  const openSettingsAt = useHibiStore((s) => s.openSettingsAt);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const showToast = useHibiStore((s) => s.showToast);
  const dictionaryViewMode = useHibiStore((s) => s.dictionaryViewMode);
  const setDictionaryViewMode = useHibiStore((s) => s.setDictionaryViewMode);
  const pendingDictionaryLookup = useHibiStore((s) => s.pendingDictionaryLookup);
  const clearPendingDictionaryLookup = useHibiStore((s) => s.clearPendingDictionaryLookup);
  const offlineIndexStats = useHibiStore((s) => s.offlineIndexStats);
  const hydrateOfflineDictionaries = useHibiStore((s) => s.hydrateOfflineDictionaries);

  useEffect(() => {
    void hydrateOfflineDictionaries();
  }, [hydrateOfflineDictionaries]);

  const dictLangs = useMemo(() => selectEnabledLanguages(boot, options, false), [boot, options]);
  const dictServices = useMemo(() => selectOrderedDictionaries(boot, options), [boot, options]);

  const [word, setWord] = useState(initialWord);
  const [dictLang, setDictLang] = useState<number>(options?.General?.LanguageDictionary ?? 44);
  const [activeDictId, setActiveDictId] = useState<number>(
    options?.General?.ActiveDictionaryServices?.[0] ?? dictServices[0]?.id ?? 14
  );
  const [articleHtml, setArticleHtml] = useState<string>("");
  const [externalLink, setExternalLink] = useState<string>("");
  const [articleTitle, setArticleTitle] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [hist, setHist] = useState<string[]>([]);
  const [histPtr, setHistPtr] = useState(-1);

  const lookupSeqRef = useRef(0);

  const activeService = useMemo(
    () => dictServices.find((s) => s.id === activeDictId) ?? dictServices[0],
    [activeDictId, dictServices]
  );

  useEffect(() => {
    if (dictServices.length > 0 && !dictServices.some((s) => s.id === activeDictId)) {
      setActiveDictId(dictServices[0].id);
    }
  }, [activeDictId, dictServices]);

  const doLookup = useCallback(
    async (
      queryWord: string,
      pushHist: boolean,
      overrideSvcId?: number,
      overrideLangId?: number
    ) => {
      const clean = queryWord.trim();
      if (!clean) return;

      const seq = ++lookupSeqRef.current;
      setSuggestions([]);
      setErrorMsg(null);

      if (pushHist) {
        setHist((prev) => {
          const next = prev.slice(0, histPtr + 1);
          if (next[next.length - 1] !== clean) next.push(clean);
          setHistPtr(next.length - 1);
          return next;
        });
      }

      const targetSvcId = overrideSvcId ?? activeDictId;
      const targetLangId = overrideLangId ?? dictLang;
      const svcMeta = dictServices.find((s) => s.id === targetSvcId);

      setLoading(true);
      setArticleTitle(`${svcMeta?.name ?? t("nav.dictionary")} — ${clean}`);
      try {
        const fromLang =
          (options?.General?.LanguageFrom ?? 1) === 1
            ? 17
            : options?.General?.LanguageFrom ?? 17;
        const res = await invoke<TranslationOutput>("dictionary_lookup", {
          serviceId: targetSvcId,
          text: clean,
          fromLang,
          toLang: targetLangId,
        });
        if (seq !== lookupSeqRef.current) return;

        setExternalLink(res.service_link || res.data || "");
        if (res.translation && hasVisibleHtmlText(res.translation)) {
          setArticleHtml(res.translation);
        } else {
          setArticleHtml("");
          setErrorMsg(
            res.error ||
              t("ui_dictionary.sem_resultados_em_para", {
                name: svcMeta?.name ?? t("nav.dictionary"),
                query: clean,
              })
          );
        }
      } catch (err: unknown) {
        if (seq !== lookupSeqRef.current) return;
        setArticleHtml("");
        setErrorMsg(err instanceof Error ? err.message : t("ui_dictionary.falha_ao_consultar_dicionario"));
      } finally {
        if (seq === lookupSeqRef.current) setLoading(false);
      }
    },
    [activeDictId, dictLang, dictServices, histPtr, options?.General?.LanguageFrom, t]
  );

  useEffect(() => {
    if (initialWord.trim()) {
      void doLookup(initialWord, true);
    }
    const unsub = listen<string>("hibi://window-query", (q) => {
      const m = String(q || "").match(/word=([^&]*)/);
      if (m) {
        const w = decodeURIComponent(m[1]);
        setWord(w);
        void doLookup(w, true);
      }
    });
    return () => {
      void unsub.then((fn) => fn());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!pendingDictionaryLookup) return;
    const { word: nextWord, mode } = pendingDictionaryLookup;
    clearPendingDictionaryLookup();
    if (!nextWord.trim()) return;
    setWord(nextWord);
    if (mode) {
      setDictionaryViewMode(mode);
    }
    const targetMode = mode ?? dictionaryViewMode;
    if (targetMode === "online") {
      void doLookup(nextWord, true);
    }
  }, [
    clearPendingDictionaryLookup,
    dictionaryViewMode,
    doLookup,
    pendingDictionaryLookup,
    setDictionaryViewMode,
  ]);

  useEffect(() => {
    if (dictionaryViewMode !== "online") {
      setSuggestions([]);
      return;
    }
    const q = word.trim();
    if (!q || q.length > 80) {
      setSuggestions([]);
      return;
    }
    const t = window.setTimeout(async () => {
      const code = dictLangs.find((l) => l.id === dictLang)?.code ?? "en";
      const list = await invoke<string[]>("autocomplete_text", { query: q, hl: code }).catch(
        () => []
      );
      setSuggestions(list ?? []);
    }, 260);
    return () => window.clearTimeout(t);
  }, [dictLang, dictLangs, dictionaryViewMode, word]);

  const isLightSurface = hibiTheme.surface === "light";

  const selectDictionaryService = (svc: ServiceMeta) => {
    setActiveDictId(svc.id);
    if (options) {
      void saveOptions({
        ...options,
        General: { ...options.General, ActiveDictionaryServices: [svc.id] },
      }).catch(() => {});
    }
    if (word.trim()) void doLookup(word, false, svc.id);
  };

  return (
    <div className="@container flex h-full flex-col gap-2.5 p-3 sm:p-4">
      {/* Mode Switcher: Offline CSV vs Online & AI */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="inline-flex items-center gap-1 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-1"
          role="tablist"
          aria-label={t("ui_dictionary.modo_do_dicionario")}
        >
          <button
            type="button"
            role="tab"
            aria-selected={dictionaryViewMode === "offline"}
            data-testid="dict-mode-offline"
            onClick={() => setDictionaryViewMode("offline")}
            className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              dictionaryViewMode === "offline"
                ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <Database className="h-3.5 w-3.5 shrink-0" />
            <span>{t("dictionary.offline_csv")}</span>
            <span className="font-mono text-[11px] tabular-nums opacity-80">
              ({formatNumber(offlineIndexStats.totalEntries)})
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={dictionaryViewMode === "online"}
            data-testid="dict-mode-online"
            onClick={() => setDictionaryViewMode("online")}
            className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              dictionaryViewMode === "online"
                ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <Globe className="h-3.5 w-3.5 shrink-0" />
            <span>{t("dictionary.online_ai")}</span>
          </button>
        </div>

        <span className="text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
          {dictionaryViewMode === "offline"
            ? t("ui_dictionary.csv_s_ativo_s_indice_em_memoria_100_offlin", { v1: offlineIndexStats.enabledDictionaryCount })
            : activeService
              ? t("ui_dictionary.servico_ativo", { name: activeService.name })
              : t("ui_dictionary.consulta_online_e_pesquisa_ia")}
        </span>
      </div>

      {dictionaryViewMode === "offline" ? (
        <OfflineDictionaryWorkspace query={word} onQueryChange={setWord} />
      ) : (
        <>
          {/* Search Bar */}
          <div className="hibi-glass flex flex-wrap items-center gap-1.5 px-2.5 py-2">
        <div className="flex items-center gap-0.5">
          <Button
            size="icon"
            variant="ghost"
            disabled={histPtr <= 0}
            onClick={() => {
              const nextPtr = histPtr - 1;
              setHistPtr(nextPtr);
              setWord(hist[nextPtr]);
              void doLookup(hist[nextPtr], false);
            }}
            aria-label={t("ui_dictionary.termo_anterior")}
          >
            <ArrowLeft className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            disabled={histPtr >= hist.length - 1}
            onClick={() => {
              const nextPtr = histPtr + 1;
              setHistPtr(nextPtr);
              setWord(hist[nextPtr]);
              void doLookup(hist[nextPtr], false);
            }}
            aria-label={t("ui_dictionary.proximo_termo")}
          >
            <ArrowRight className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
          </Button>
        </div>

        <Select
          aria-label={t("ui_dictionary.idioma_do_dicionario")}
          value={String(dictLang)}
          onValueChange={(v) => {
            const id = Number(v);
            setDictLang(id);
            if (options) {
              void saveOptions({
                ...options,
                General: { ...options.General, LanguageDictionary: id },
              }).catch(() => {});
            }
            if (word.trim()) void doLookup(word, true, undefined, id);
          }}
          options={dictLangs.map((l) => ({ value: String(l.id), label: l.name }))}
          className="min-w-[130px]"
        />

        <div className="relative flex min-w-[180px] flex-1 items-center">
          <input
            type="text"
            value={word}
            onChange={(e) => setWord(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void doLookup(word, true);
            }}
            placeholder={t("ui_dictionary.consultar_palavra_expressao_ou_pesquisa_we")}
            dir="auto"
            className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-2.5 pe-16 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
          />
          <div className="absolute end-1 flex items-center gap-0.5">
            {word.trim() ? (
              <button
                type="button"
                onClick={() =>
                  void invoke("listen_tts", {
                    serviceId: activeDictId,
                    text: word.trim(),
                    langId: dictLang,
                    slower: false,
                  }).catch((err: unknown) =>
                    showToast(
                      t("ui_dictionary.audio_indisponivel"),
                      err instanceof Error ? err.message : String(err),
                      "error"
                    )
                  )
                }
                aria-label={t("ui_dictionary.ouvir_termo")}
                title={t("ui_dictionary.ouvir_termo")}
                className="cursor-pointer rounded p-1 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              >
                <Volume2 className="h-3.5 w-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void doLookup(word, true)}
              aria-label={t("ui_dictionary.buscar_no_dicionario_e_web")}
              className="cursor-pointer rounded p-1 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          </div>

          {suggestions.length > 0 ? (
            <div className="hibi-glass-elevated hibi-scroll absolute left-0 right-0 top-9 z-40 max-h-44 p-1 shadow-xl">
              {suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setWord(s);
                    void doLookup(s, true);
                  }}
                  className="block w-full rounded px-2.5 py-1 text-start text-xs hover:bg-[var(--hibi-accent-soft)]"
                >
                  {s}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {externalLink ? (
          <Button
            size="icon"
            variant="ghost"
            onClick={() => void openExternalUrl(externalLink)}
            title={t("ui_dictionary.abrir_fonte_externa")}
            aria-label={t("ui_dictionary.abrir_fonte_externa")}
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>

      {/* Article / AI Web Search Output */}
      <div className="hibi-glass relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {loading ? (
          <div className="h-0.5 w-full shrink-0 animate-pulse bg-[var(--hibi-accent)]" />
        ) : null}

        <div className="flex items-center justify-between gap-2 border-b border-[var(--hibi-border)] px-3.5 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2 font-semibold text-[var(--hibi-text)]">
            {activeService?.is_ai ? (
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
            ) : (
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
            )}
            <span className="truncate">
              {articleTitle || activeService?.name || t("nav.dictionary")}
            </span>
          </div>
          <span className="shrink-0 text-[10.5px] text-[var(--hibi-text-muted)]">
            {activeService?.is_ai
              ? `${activeService.ai_provider || "IA"}${activeService.ai_model ? ` · ${activeService.ai_model}` : ""}`
              : t("ui_dictionary.servico", { v1: activeService?.name ?? t("nav.dictionary") })}
          </span>
        </div>

        {errorMsg ? (
          <div className="m-4 flex items-start gap-2.5 rounded-xl border border-rose-400/35 bg-rose-500/10 p-3.5 text-xs text-[var(--hibi-text)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hibi-danger)]" />
            <div className="space-y-2">
              <p className="font-medium leading-snug">{errorMsg}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => void doLookup(word, false)}>
                  {t("common.retry")} </Button>
                {externalLink ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void openExternalUrl(externalLink)}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>{t("ui_dictionary.abrir_no_site")}</span>
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => openSettingsAt(2)}>
                  {t("ui_translate.gerenciar_servicos")} </Button>
              </div>
            </div>
          </div>
        ) : loading && !articleHtml ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--hibi-accent-text)]" />
            <p className="text-xs font-medium text-[var(--hibi-text)]">
              {activeService?.is_ai
                ? t("ui_dictionary.pesquisando_com", { name: activeService.name })
                : t("ui_dictionary.consultando", { v1: activeService?.name ?? t("nav.dictionary") })}
            </p>
          </div>
        ) : !articleHtml ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3.5 p-6 text-center">
            <HibiCompanion pose="idle" size={96} sticker staticPose interactive={false} />
            <div className="space-y-1">
              <p className="text-xs font-semibold text-[var(--hibi-text)]">
                {t("ui_dictionary.pronto_para_consulta", { v1: activeService?.name ?? t("nav.dictionary") })}
              </p>
              <p className="max-w-md text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                {t("ui_dictionary.pesquise_nos_dicionarios_nativos_abaixo_ou")} </p>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5 pt-1">
              {QUICK_SAMPLES.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => {
                    setWord(sample);
                    void doLookup(sample, true);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-1 text-xs text-[var(--hibi-text)] transition-colors hover:border-[var(--hibi-accent-pill-border)] hover:bg-[var(--hibi-accent-pill-bg)]"
                >
                  <span>{sample}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <iframe
            title={articleTitle || t("ui_dictionary.artigo_do_dicionario")}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            srcDoc={buildSandboxedDictDoc(articleHtml, isLightSurface)}
            className="min-h-0 w-full flex-1 border-0 bg-transparent"
          />
        )}
      </div>

          {/* Floating Dictionary & AI Web Search Dock (identical to TranslateView) */}
          {options?.Dictionary?.ShowServicesPane !== false && dictServices.length > 0 ? (
            <ServiceDockBar
              services={dictServices}
              activeServiceId={activeDictId}
              onSelect={selectDictionaryService}
              onManageServices={() => openSettingsAt(2)}
              maxPrimary={5}
              overflowHeading={t("ui_dictionary.outros_dicionarios_pesquisas")}
              moreAriaSubject={t("ui_dictionary.dicionarios_subject")}
              manageLabel={t("ui_services.gerenciar_e_reordenar_servicos")}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
