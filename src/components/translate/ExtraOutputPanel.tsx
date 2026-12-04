import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlignLeft,
  ArrowUpLeft,
  Check,
  Copy,
  Languages,
  Loader2,
  PenLine,
  RefreshCw,
  Settings2,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { computeTranslationDiff, formatLatencyMs } from "@/lib/comparisonSupervisor";
import { invoke } from "@/lib/tauri";
import {
  REWRITE_STYLE_OPTIONS,
  SUMMARY_LENGTH_OPTIONS,
  TransformCache,
  computeTransformMetrics,
  runLocalTextTransform,
  type RewriteStyle,
  type SummaryLength,
  type TransformMode,
  type TransformResult,
  type TransformTarget,
} from "@/lib/textTransform";
import { useHibiStore } from "@/store/useHibiStore";
import type { AiServiceConfig } from "@/types/ai";
import { useI18n } from "@/lib/i18n/useI18n";

const LENGTH_STORAGE_KEY = "hibi:extra:length:v1";
const STYLE_STORAGE_KEY = "hibi:extra:style:v1";
const DIFF_STORAGE_KEY = "hibi:extra:diff:v1";
const PROVIDER_STORAGE_KEY = "hibi:extra:provider:v1";

function loadStoredLength(): SummaryLength {
  try {
    const v = window.localStorage.getItem(LENGTH_STORAGE_KEY);
    if (v === "short" || v === "medium" || v === "long") return v;
  } catch {
    // Ignore storage access errors
  }
  return "medium";
}

function loadStoredStyle(): RewriteStyle {
  try {
    const v = window.localStorage.getItem(STYLE_STORAGE_KEY);
    if (
      v === "formal" ||
      v === "casual" ||
      v === "concise" ||
      v === "detailed" ||
      v === "simplified"
    ) {
      return v;
    }
  } catch {
    // Ignore storage access errors
  }
  return "formal";
}

function loadStoredDiff(): boolean {
  try {
    const v = window.localStorage.getItem(DIFF_STORAGE_KEY);
    return v === null ? true : v === "1";
  } catch {
    return true;
  }
}

function loadStoredProvider(): string | null {
  try {
    return window.localStorage.getItem(PROVIDER_STORAGE_KEY);
  } catch {
    return null;
  }
}

interface TransformInvokeResponse {
  output: string;
  engineLabel: string;
  isAi: boolean;
}

export interface ExtraOutputPanelProps {
  mode: TransformMode;
  sourceText: string;
  translatedText: string;
  sourceLangName: string;
  targetLangName: string;
  sourceLangId: number;
  targetLangId: number;
  llmServices: AiServiceConfig[];
  activePrimaryAiId: string | null;
  onModeChange: (mode: TransformMode) => void;
  onApplyToTarget: (target: TransformTarget, nextText: string, label: string) => void;
  onTranslateOutput: (nextSource: string) => void;
  onManageServices: () => void;
  onClose: () => void;
}

export function ExtraOutputPanel({
  mode,
  sourceText,
  translatedText,
  sourceLangName,
  targetLangName,
  sourceLangId,
  targetLangId,
  llmServices,
  activePrimaryAiId,
  onModeChange,
  onApplyToTarget,
  onTranslateOutput,
  onManageServices,
  onClose,
}: ExtraOutputPanelProps) {
  const { t } = useI18n();
  const showToast = useHibiStore((s) => s.showToast);

  const [target, setTarget] = useState<TransformTarget>(() =>
    translatedText.trim() ? "translation" : "source"
  );
  const [summaryLength, setSummaryLength] = useState<SummaryLength>(() => loadStoredLength());
  const [rewriteStyle, setRewriteStyle] = useState<RewriteStyle>(() => loadStoredStyle());
  const [highlightDiff, setHighlightDiff] = useState<boolean>(() => loadStoredDiff());
  const [preferredProvider, setPreferredProvider] = useState<string | null>(() =>
    loadStoredProvider()
  );

  const [loading, setLoading] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [result, setResult] = useState<TransformResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [speaking, setSpeaking] = useState(false);

  const cacheRef = useRef<TransformCache>(new TransformCache(48));
  const generationRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  // Auto-switch target from empty translation to source if translation becomes empty while source has text
  useEffect(() => {
    if (target === "translation" && !translatedText.trim() && sourceText.trim()) {
      setTarget("source");
    }
  }, [sourceText, target, translatedText]);

  // Resolve effective provider ID: user's stored choice (if still valid) -> active AI translator -> first enabled BYOK LLM -> local offline
  const effectiveProviderId = useMemo(() => {
    if (preferredProvider === "local") return "local";
    if (preferredProvider && llmServices.some((s) => s.id === preferredProvider)) {
      return preferredProvider;
    }
    if (activePrimaryAiId && llmServices.some((s) => s.id === activePrimaryAiId)) {
      return activePrimaryAiId;
    }
    if (llmServices.length > 0) {
      return llmServices[0].id;
    }
    return "local";
  }, [activePrimaryAiId, llmServices, preferredProvider]);

  const providerOptions = useMemo(() => {
    const items = llmServices.map((s) => ({
      value: s.id,
      label: s.model ? `${s.name} (${s.model})` : s.name,
    }));
    items.push({ value: "local", label: t("ui_extra_output.motor_local_offline") });
    return items;
  }, [llmServices]);

  const activeInputText = target === "translation" ? translatedText : sourceText;
  const activeLanguageName = target === "translation" ? targetLangName : sourceLangName;
  const activeLangId = target === "translation" ? targetLangId : sourceLangId;
  const activeVariant: SummaryLength | RewriteStyle =
    mode === "summarize" ? summaryLength : rewriteStyle;

  const summaryLengthOptions = useMemo(
    () =>
      SUMMARY_LENGTH_OPTIONS.map((item) => {
        if (item.id === "short") {
          return {
            ...item,
            label: t("ui_extra_output.len_short_label"),
            hint: t("ui_extra_output.len_short_hint"),
          };
        }
        if (item.id === "medium") {
          return {
            ...item,
            label: t("ui_extra_output.len_medium_label"),
            hint: t("ui_extra_output.len_medium_hint"),
          };
        }
        return {
          ...item,
          label: t("ui_extra_output.len_long_label"),
          hint: t("ui_extra_output.len_long_hint"),
        };
      }),
    [t]
  );

  const rewriteStyleOptions = useMemo(
    () =>
      REWRITE_STYLE_OPTIONS.map((item) => {
        if (item.id === "formal") {
          return {
            ...item,
            label: t("ui_extra_output.style_formal_label"),
            hint: t("ui_extra_output.style_formal_hint"),
          };
        }
        if (item.id === "casual") {
          return {
            ...item,
            label: t("ui_extra_output.style_casual_label"),
            hint: t("ui_extra_output.style_casual_hint"),
          };
        }
        if (item.id === "concise") {
          return {
            ...item,
            label: t("ui_extra_output.style_concise_label"),
            hint: t("ui_extra_output.style_concise_hint"),
          };
        }
        if (item.id === "detailed") {
          return {
            ...item,
            label: t("ui_extra_output.style_detailed_label"),
            hint: t("ui_extra_output.style_detailed_hint"),
          };
        }
        return {
          ...item,
          label: t("ui_extra_output.style_simplified_label"),
          hint: t("ui_extra_output.style_simplified_hint"),
        };
      }),
    [t]
  );

  const activeLengthMeta =
    summaryLengthOptions.find((item) => item.id === summaryLength) ?? summaryLengthOptions[1];
  const activeStyleMeta =
    rewriteStyleOptions.find((item) => item.id === rewriteStyle) ?? rewriteStyleOptions[0];

  // Live elapsed timer only while loading
  useEffect(() => {
    if (!loading) {
      setElapsedMs(0);
      startedAtRef.current = null;
      return;
    }
    const start = startedAtRef.current ?? Date.now();
    startedAtRef.current = start;
    const tick = () => setElapsedMs(Math.max(0, Date.now() - start));
    tick();
    const handle = window.setInterval(tick, 100);
    return () => window.clearInterval(handle);
  }, [loading]);

  const cancelInFlight = useCallback(() => {
    generationRef.current++;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    return () => {
      cancelInFlight();
    };
  }, [cancelInFlight]);

  const executeTransform = useCallback(
    async (opts?: { bypassCache?: boolean }) => {
      const cleanInput = activeInputText.trim();
      if (!cleanInput) {
        cancelInFlight();
        setResult(null);
        setErrorMsg(null);
        return;
      }

      const cacheKey = TransformCache.makeKey({
        providerKey: effectiveProviderId,
        target,
        mode,
        variant: activeVariant,
        languageName: activeLanguageName,
        text: cleanInput,
      });

      if (!opts?.bypassCache) {
        const cached = cacheRef.current.get(cacheKey);
        if (cached) {
          cancelInFlight();
          setErrorMsg(null);
          setResult({
            output: cached.output,
            engineLabel: cached.engineLabel,
            isAi: cached.isAi,
            fromCache: true,
            latencyMs: 0,
            metrics: computeTransformMetrics(cleanInput, cached.output),
          });
          return;
        }
      }

      // Abort superseded request and stamp a fresh monotonic generation
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      const gen = ++generationRef.current;

      const started = performance.now();
      startedAtRef.current = Date.now();
      setLoading(true);
      setErrorMsg(null);

      try {
        // The offline engine is implemented locally (no network); AI providers go
        // through the Rust `transform_text` command.
        const response: TransformInvokeResponse =
          effectiveProviderId === "local"
            ? await (async () => {
                await new Promise<void>((resolve, reject) => {
                  if (controller.signal.aborted) {
                    reject(new Error(t("ui_extra_output.canceled")));
                    return;
                  }
                  controller.signal.addEventListener("abort", () => {
                    reject(new Error(t("ui_extra_output.canceled")));
                  });
                  // Local engine is synchronous — yield once so the abort check above
                  // has a chance to run before the work begins.
                  setTimeout(resolve, 0);
                });
                const output = runLocalTextTransform({
                  text: cleanInput,
                  mode,
                  summaryLength,
                  rewriteStyle,
                  languageName: activeLanguageName,
                });
                return {
                  output,
                  engineLabel: t("ui_extra_output.local_offline_engine"),
                  isAi: false,
                };
              })()
            : await invoke<TransformInvokeResponse>("transform_text", {
                text: cleanInput,
                mode,
                summaryLength,
                rewriteStyle,
                languageName: activeLanguageName,
                aiServiceId: effectiveProviderId,
                signal: controller.signal,
              });

        // Strict generation fence: discard stale responses unconditionally
        if (gen !== generationRef.current || controller.signal.aborted) {
          return;
        }

        const output = (response.output ?? "").trim();
        if (!output) {
          throw new Error(t("ui_extra_output.nenhuma_saida_gerada"));
        }

        const latencyMs = Math.max(1, Math.round(performance.now() - started));
        cacheRef.current.set(cacheKey, {
          output,
          engineLabel: response.engineLabel,
          isAi: response.isAi,
        });

        setResult({
          output,
          engineLabel: response.engineLabel,
          isAi: response.isAi,
          fromCache: false,
          latencyMs,
          metrics: computeTransformMetrics(cleanInput, output),
        });
      } catch (err: unknown) {
        if (gen !== generationRef.current || controller.signal.aborted) {
          return;
        }
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        if (gen === generationRef.current) {
          setLoading(false);
          if (abortRef.current === controller) {
            abortRef.current = null;
          }
        }
      }
    },
    [
      activeInputText,
      activeLanguageName,
      activeVariant,
      cancelInFlight,
      effectiveProviderId,
      mode,
      rewriteStyle,
      summaryLength,
      target,
    ]
  );

  // Auto-run smoothly on parameter or text change (instant when switching presets/styles/modes, slight debounce on text edits)
  const prevTextRef = useRef(activeInputText);
  useEffect(() => {
    const textChanged = prevTextRef.current !== activeInputText;
    prevTextRef.current = activeInputText;

    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (!activeInputText.trim()) {
      cancelInFlight();
      setResult(null);
      setErrorMsg(null);
      return;
    }

    const delayMs = textChanged ? 220 : 0;
    if (delayMs === 0) {
      void executeTransform();
    } else {
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void executeTransform();
      }, delayMs);
    }

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [activeInputText, cancelInFlight, executeTransform]);

  const handleLengthSelect = (len: SummaryLength) => {
    setSummaryLength(len);
    try {
      window.localStorage.setItem(LENGTH_STORAGE_KEY, len);
    } catch {
      // Ignore storage errors
    }
  };

  const handleStyleSelect = (st: RewriteStyle) => {
    setRewriteStyle(st);
    try {
      window.localStorage.setItem(STYLE_STORAGE_KEY, st);
    } catch {
      // Ignore storage errors
    }
  };

  const handleDiffToggle = (next: boolean) => {
    setHighlightDiff(next);
    try {
      window.localStorage.setItem(DIFF_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage errors
    }
  };

  const handleProviderChange = (nextId: string) => {
    setPreferredProvider(nextId);
    try {
      window.localStorage.setItem(PROVIDER_STORAGE_KEY, nextId);
    } catch {
      // Ignore storage errors
    }
  };

  const handleCopy = async () => {
    const text = result?.output.trim();
    if (!text) return;
    await invoke("set_clipboard", { text }).catch(() => {});
    setCopied(true);
    showToast(
      mode === "summarize" ? t("ui_extra_output.resumo_copiado") : t("ui_extra_output.reescrita_copiada"),
      text,
      "success"
    );
    window.setTimeout(() => setCopied(false), 1600);
  };

  const handleSpeak = async () => {
    const text = result?.output.trim();
    if (!text) return;
    if (speaking) {
      await invoke("stop_tts").catch(() => {});
      setSpeaking(false);
      return;
    }
    setSpeaking(true);
    try {
      const played = await invoke<boolean>("listen_tts", {
        serviceId: 1,
        text,
        langId: activeLangId > 1 ? activeLangId : 44,
        slower: false,
      });
      if (!played) setSpeaking(false);
    } catch (err: unknown) {
      setSpeaking(false);
      showToast(
        t("ui_extra_output.falha_no_audio_tts"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  };

  const diffSpans = useMemo(() => {
    if (mode !== "rewrite" || !highlightDiff || !result?.output || !activeInputText.trim()) {
      return null;
    }
    return computeTranslationDiff(activeInputText, result.output);
  }, [activeInputText, highlightDiff, mode, result?.output]);

  const deltaLabel = useMemo(() => {
    if (!result) return "";
    const d = result.metrics.deltaPercent;
    if (d === 0) return "0%";
    return d > 0 ? `+${d}%` : `${d}%`;
  }, [result]);

  const applyLabel =
    mode === "summarize"
      ? t("ui_extra_output.summary_with_label", { label: activeLengthMeta.label })
      : t("ui_extra_output.rewrite_with_label", { label: activeStyleMeta.label });

  return (
    <section
      data-testid="extra-output-panel"
      data-transform-mode={mode}
      data-transform-target={target}
      data-transform-variant={activeVariant}
      data-transform-loading={loading ? "true" : "false"}
      data-transform-cached={result?.fromCache ? "true" : "false"}
      aria-label={t("ui_extra_output.acoes_extras_resumir_e_reescrever")}
      className="flex min-h-0 flex-1 flex-col border-t border-[var(--hibi-border)] bg-[var(--hibi-bg)]/35"
    >
      {/* Row 1: Mode & Target Segmented Controls + Engine Selector */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[var(--hibi-border)]/80 px-4 py-2 @[520px]:px-5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Primary Mode Switch: Summarize vs Rewrite */}
          <div
            role="tablist"
            aria-label={t("ui_extra_output.modo_de_saida_extra")}
            className="inline-flex items-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "summarize"}
              data-testid="extra-mode-summarize"
              onClick={() => onModeChange("summarize")}
              className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === "summarize"
                  ? "bg-[var(--hibi-accent)] text-white"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              <AlignLeft className="h-3.5 w-3.5" />
              <span>{t("ui_extra_output.resumir")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "rewrite"}
              data-testid="extra-mode-rewrite"
              onClick={() => onModeChange("rewrite")}
              className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === "rewrite"
                  ? "bg-[var(--hibi-accent)] text-white"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              <PenLine className="h-3.5 w-3.5" />
              <span>{t("ui_extra_output.reescrever")}</span>
            </button>
          </div>

          {/* Target Text Switch: Translation vs Original */}
          <div
            role="group"
            aria-label={t("ui_extra_output.aplicar_sobre")}
            className="inline-flex items-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5 text-[11px]"
          >
            <button
              type="button"
              aria-pressed={target === "translation"}
              data-testid="extra-target-translation"
              onClick={() => setTarget("translation")}
              className={`cursor-pointer whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors ${
                target === "translation"
                  ? "bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {t("translate.target_label")} </button>
            <button
              type="button"
              aria-pressed={target === "source"}
              data-testid="extra-target-source"
              onClick={() => setTarget("source")}
              className={`cursor-pointer whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors ${
                target === "source"
                  ? "bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {t("ui_extra_output.original")} </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mode === "rewrite" ? (
            <label
              htmlFor="extra-diff-switch"
              className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)] select-none hover:text-[var(--hibi-text)]"
            >
              <Switch
                id="extra-diff-switch"
                checked={highlightDiff}
                onCheckedChange={handleDiffToggle}
                aria-label={t("ui_extra_output.destacar_alteracoes_na_reescrita")}
              />
              <span className="hidden sm:inline">{t("ui_extra_output.destacar_alteracoes")}</span>
              <span className="sm:hidden">Diff</span>
            </label>
          ) : null}

          <Select
            aria-label={t("ui_extra_output.motor_para_resumo_e_reescrita")}
            value={effectiveProviderId}
            onValueChange={handleProviderChange}
            options={providerOptions}
            className="w-[216px] text-xs"
          />

          {llmServices.length === 0 ? (
            <button
              type="button"
              onClick={onManageServices}
              className="hidden cursor-pointer items-center gap-1 whitespace-nowrap text-[11px] text-[var(--hibi-accent-text)] hover:underline xl:inline-flex"
              title={t("ui_extra_output.adicionar_provedor_de_ia_byok_em_servicos")}
            >
              <Settings2 className="h-3 w-3" />
              <span>{t("ui_extra_output.conectar_ia")}</span>
            </button>
          ) : null}

          <Button
            size="icon"
            variant="ghost"
            onClick={onClose}
            title={t("ui_extra_output.fechar_painel")}
            aria-label={t("ui_extra_output.fechar_painel_resumir_e_reescrever")}
            className="h-7 w-7"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Row 2: Length (Short/Medium/Long) or 5 Rewrite Styles Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)]/60 px-4 py-2 @[520px]:px-5">
        <div className="flex flex-wrap items-center gap-1.5">
          {mode === "summarize"
            ? summaryLengthOptions.map((opt) => {
                const active = summaryLength === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`summary-length-${opt.id}`}
                    onClick={() => handleLengthSelect(opt.id)}
                    className={`cursor-pointer whitespace-nowrap rounded-lg border px-3 py-1 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--hibi-accent)] ${
                      active
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] font-semibold text-[var(--hibi-text)]"
                        : "border-[var(--hibi-border)] bg-transparent font-medium text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })
            : rewriteStyleOptions.map((opt) => {
                const active = rewriteStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`rewrite-style-${opt.id}`}
                    onClick={() => handleStyleSelect(opt.id)}
                    className={`cursor-pointer whitespace-nowrap rounded-lg border px-3 py-1 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--hibi-accent)] ${
                      active
                        ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] font-semibold text-[var(--hibi-text)]"
                        : "border-[var(--hibi-border)] bg-transparent font-medium text-[var(--hibi-text-muted)] hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}

          <span className="hidden pl-1.5 text-[11px] text-[var(--hibi-text-muted)] @[820px]:inline">
            · {mode === "summarize" ? activeLengthMeta.hint : activeStyleMeta.hint}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {loading ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={cancelInFlight}
              className="h-7 rounded-full px-2.5 text-[11px]"
            >
              <Square className="h-3 w-3" />
              <span>{t("common.cancel")}</span>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={!activeInputText.trim()}
              onClick={() => void executeTransform({ bypassCache: true })}
              data-testid="extra-regenerate"
              title={t("ui_extra_output.gerar_nova_versao_ignorando_cache")}
              className="h-7 rounded-full px-2.5 text-[11px]"
            >
              <RefreshCw className="h-3 w-3" />
              <span>{t("ui_extra_output.regerar")}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Row 3: Output Reading Surface */}
      <div className="hibi-scroll flex min-h-0 flex-1 flex-col px-4 py-3 @[520px]:px-5">
        {!activeInputText.trim() ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
            <p className="max-w-md text-xs leading-relaxed text-[var(--hibi-text-muted)]">
              {target === "translation" && sourceText.trim()
                ? t("ui_extra_output.ainda_nao_ha_traducao_disponivel_traduza_o")
                : t("ui_extra_output.digite_ou_traduza_um_texto_acima_para_gera")}
            </p>
            {target === "translation" && sourceText.trim() ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setTarget("source")}
                className="rounded-full px-3 text-xs"
              >
                {t("ui_extra_output.usar_texto_original")} </Button>
            ) : null}
          </div>
        ) : loading ? (
          <div className="flex flex-1 flex-col justify-between gap-3 py-1" aria-busy="true">
            <div className="space-y-2.5">
              <div className="h-3.5 w-[82%] animate-pulse rounded bg-[var(--hibi-border)]/80" />
              <div className="h-3.5 w-[68%] animate-pulse rounded bg-[var(--hibi-border)]/60" />
              <div className="h-3.5 w-[44%] animate-pulse rounded bg-[var(--hibi-border)]/45" />
            </div>
            <div className="flex items-center gap-2 text-xs text-[var(--hibi-text-muted)] tabular-nums">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--hibi-accent-text)]" />
              <span>
                {mode === "summarize"
                  ? t("ui_extra_output.gerando_resumo", { v1: activeLengthMeta.label.toLowerCase() })
                  : t("ui_extra_output.reescrevendo_no_estilo", { label: activeStyleMeta.label })}
              </span>
              <span>· {(elapsedMs / 1000).toFixed(1)}s</span>
            </div>
          </div>
        ) : errorMsg ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-rose-400/35 bg-rose-500/[0.06] p-3.5 text-xs text-[var(--hibi-text)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hibi-danger)]" />
            <div className="space-y-2">
              <p className="leading-relaxed">{errorMsg}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void executeTransform({ bypassCache: true })}
                  className="h-7 rounded-full px-2.5 text-[11px]"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>{t("common.retry")}</span>
                </Button>
                {effectiveProviderId !== "local" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => handleProviderChange("local")}
                    className="h-7 rounded-full px-2.5 text-[11px]"
                  >
                    {t("ui_extra_output.usar_motor_local_offline")} </Button>
                ) : null}
                <button
                  type="button"
                  onClick={onManageServices}
                  className="cursor-pointer text-[11px] text-[var(--hibi-accent-text)] hover:underline"
                >
                  {t("ui_translate.configurar_ia")} </button>
              </div>
            </div>
          </div>
        ) : result ? (
          <div
            data-testid="extra-output-text"
            className="whitespace-pre-wrap break-words text-[14px] leading-[1.64] text-[var(--hibi-text)] select-text"
          >
            {diffSpans
              ? diffSpans.map((span, idx) =>
                  span.changed ? (
                    <mark
                      key={idx}
                      className="rounded-[3px] border-b border-[var(--hibi-accent-text)]/45 bg-[var(--hibi-accent)]/16 px-0.5 text-[var(--hibi-text)]"
                    >
                      {span.text}
                    </mark>
                  ) : (
                    <span key={idx}>{span.text}</span>
                  )
                )
              : result.output}
          </div>
        ) : null}
      </div>

      {/* Row 4: Clean Footer Metadata + Output Actions */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hibi-border)]/70 px-4 py-1.5 @[520px]:px-5 @[520px]:py-2">
        <div
          data-testid="extra-output-metrics"
          className="flex min-w-0 items-center gap-1.5 truncate text-[11px] text-[var(--hibi-text-muted)] tabular-nums"
        >
          {result ? (
            <>
              <span>
                {result.metrics.inputWords} → {result.metrics.outputWords}{" "}
                {result.metrics.outputWords === 1
                  ? t("ui_extra_output.word_singular")
                  : t("ui_extra_output.word_plural")}
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  result.metrics.deltaPercent < 0
                    ? "text-emerald-400"
                    : result.metrics.deltaPercent > 0
                      ? "text-[var(--hibi-accent-text)]"
                      : ""
                }
              >
                {deltaLabel}
              </span>
              <span aria-hidden="true">·</span>
              <span className="truncate">{result.engineLabel}</span>
              <span aria-hidden="true">·</span>
              <span>
                {result.fromCache ? t("ui_extra_output.em_cache") : formatLatencyMs(result.latencyMs)}
              </span>
            </>
          ) : (
            <span>
              {mode === "summarize"
                ? t("ui_extra_output.resumo", { label: activeLengthMeta.label })
                : t("ui_extra_output.reescrita", { label: activeStyleMeta.label })}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {target === "source" ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={!result?.output}
              onClick={() => {
                if (result?.output) onTranslateOutput(result.output);
              }}
              data-testid="extra-translate-btn"
              className="h-7 rounded-full px-2.5 text-[11px]"
            >
              <Languages className="h-3.5 w-3.5" />
              <span>{t("translate.translate_action")}</span>
            </Button>
          ) : null}

          <Button
            size="sm"
            variant="ghost"
            disabled={!result?.output}
            onClick={() => {
              if (result?.output) {
                onApplyToTarget(target, result.output, applyLabel);
              }
            }}
            data-testid="extra-apply-btn"
            title={
              target === "translation"
                ? t("ui_extra_output.substituir_traducao_principal_por_este_res")
                : t("ui_extra_output.substituir_texto_original_por_este_resulta")
            }
            className="h-7 rounded-full px-2.5 text-[11px]"
          >
            <ArrowUpLeft className="h-3.5 w-3.5" />
            <span>{target === "translation" ? t("ui_extra_output.aplicar_na_traducao") : t("ui_extra_output.aplicar_no_original")}</span>
          </Button>

          <Button
            size="icon"
            variant={speaking ? "accentSoft" : "ghost"}
            disabled={!result?.output}
            onClick={() => void handleSpeak()}
            title={speaking ? t("ui_translate.parar_audio") : t("ui_extra_output.ouvir_resultado")}
            aria-label={t("ui_extra_output.ouvir_resultado")}
            className="h-7 w-7"
          >
            {speaking ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </Button>

          <Button
            size="sm"
            variant={copied ? "accentSoft" : "secondary"}
            disabled={!result?.output}
            onClick={() => void handleCopy()}
            data-testid="extra-copy-btn"
            className={`h-7 rounded-full px-3 text-[11px] ${
              copied ? "border-emerald-400/45 bg-emerald-500/18 text-emerald-300" : ""
            }`}
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copied ? t("services_mgr.btn_copied") : t("translate.copy")}</span>
          </Button>
        </div>
      </footer>
    </section>
  );
}
