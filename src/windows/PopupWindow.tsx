import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Pin,
  RefreshCw,
  Replace,
  Sparkles,
  Volume2,
  Wand2,
  X,
} from "lucide-react";
import {
  selectEnabledLanguages,
  selectOrderedTranslators,
  useHibiStore,
} from "@/store/useHibiStore";
import { invoke, invokeTranslateStream, isTauriRuntime, listen, windowControls } from "@/lib/tauri";
import { StreamTokenCoalescer } from "@/lib/streaming/sseParser";
import { partitionDockServices } from "@/lib/aiRouting";
import { ServiceBadgeIcon } from "@/components/services/ServiceDockBar";
import { SingleWordLookupCard } from "@/components/translate/SingleWordLookupCard";
import { AddToStudyButton } from "@/components/study/AddToStudyButton";
import { useSingleWordAutoLookup } from "@/lib/useSingleWordAutoLookup";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Popover } from "@/components/ui/Popover";
import { useI18n } from "@/lib/i18n/useI18n";
import {
  resolveActiveSourceLanguageRouting,
  resolveEngineForSourceLanguage,
} from "@/lib/routing/sourceLangRouting";
import {
  POPUP_TONE_PRESETS,
  buildPopupHistoryItem,
  parseBooleanQueryFlag,
  parsePositiveLangParam,
  resolvePopupAutoHideMs,
  resolvePopupLanguagesForMode,
  resolvePopupSourceLanguage,
  resolvePopupTargetLanguage,
  resolvePopupToneAiServiceId,
  togglePopupDirection,
  withUpdatedTargetLanguage,
  type PopupTonePreset,
} from "@/lib/popup/popupBehavior";
import { runLocalTextTransform } from "@/lib/textTransform";

function shortEngineLabel(name: string): string {
  const low = name.toLowerCase();
  if (low.includes("google")) return "Google";
  if (low.includes("microsoft") || low.includes("bing")) return "Microsoft";
  if (low.includes("papago")) return "Papago";
  if (low.includes("deepl")) return "DeepL";
  if (low.includes("mymemory")) return "MyMemory";
  if (low.includes("libretranslate")) return "LibreTranslate";
  return name.split(" ")[0] || name;
}

const POPUP_MIN_HEIGHT = 212;
const POPUP_MAX_HEIGHT = 440;

export function PopupWindow({
  initialQuery,
  onRequestClose,
}: {
  initialQuery: string;
  onRequestClose?: () => void;
}) {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const initialized = useHibiStore((s) => s.initialized);
  const showToast = useHibiStore((s) => s.showToast);
  const openDictionaryWithWord = useHibiStore((s) => s.openDictionaryWithWord);

  const translators = useMemo(() => selectOrderedTranslators(boot, options), [boot, options]);
  const toLangs = useMemo(() => selectEnabledLanguages(boot, options, false), [boot, options]);

  const [srcText, setSrcText] = useState("");
  const [resultText, setResultText] = useState(() => t("translate.translating"));
  const [baseResultText, setBaseResultText] = useState("");
  const [hasTranslationError, setHasTranslationError] = useState(false);
  const [activeTone, setActiveTone] = useState<PopupTonePreset | null>(null);
  const [toneLoading, setToneLoading] = useState(false);
  const [serviceId, setServiceId] = useState<number>(
    options?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? 1
  );
  const [fromLang, setFromLang] = useState<number>(() =>
    resolvePopupSourceLanguage({
      optionsLanguageFrom: options?.General?.LanguageFrom,
    })
  );
  const [toLang, setToLang] = useState<number>(() =>
    resolvePopupTargetLanguage({
      optionsLanguageTo: options?.General?.LanguageTo,
      fallbackLang: toLangs[0]?.id ?? 44,
    })
  );
  const [isReversed, setIsReversed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isStreaming, setIsStreaming] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [copied, setCopied] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [popupTriggerSeq, setPopupTriggerSeq] = useState(0);
  const [routedNotice, setRoutedNotice] = useState<{
    langCode: string;
    serviceName: string;
  } | null>(null);
  const [servedFromCache, setServedFromCache] = useState(false);
  const [glossaryAppliedCount, setGlossaryAppliedCount] = useState(0);

  const singleWordLookup = useSingleWordAutoLookup({
    text: srcText,
    surface: "popup",
    fromLang,
    toLang,
    translateTriggerSeq: popupTriggerSeq,
  });

  const hideTimerRef = useRef<number | null>(null);
  const popupRootRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const moreOpenRef = useRef(moreOpen);
  moreOpenRef.current = moreOpen;
  const headerRef = useRef<HTMLDivElement | null>(null);
  const sourceRowRef = useRef<HTMLDivElement | null>(null);
  const resultContentRef = useRef<HTMLDivElement | null>(null);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const lastReportedHeightRef = useRef<number>(0);
  const revealedRef = useRef(false);
  const initialQueryRanRef = useRef(false);
  const popupSeqRef = useRef(0);
  const popupAbortRef = useRef<AbortController | null>(null);
  const toneSeqRef = useRef(0);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const closePopup = useCallback(() => {
    clearHideTimer();
    if (popupAbortRef.current) {
      popupAbortRef.current.abort();
      popupAbortRef.current = null;
    }
    if (onRequestClose) {
      onRequestClose();
      return;
    }
    void windowControls.closeSelf("popup", false);
  }, [clearHideTimer, onRequestClose]);

  const scheduleHide = useCallback(
    (isPinned: boolean) => {
      clearHideTimer();
      if (onRequestClose || isPinned || loadingRef.current || moreOpenRef.current) return;
      const latestAppearance = useHibiStore.getState().options?.Appearance ?? options?.Appearance;
      const delayMs = resolvePopupAutoHideMs(latestAppearance);
      if (delayMs <= 0) return;

      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        if (pinnedRef.current || loadingRef.current || moreOpenRef.current) return;
        const activeEl = document.activeElement;
        if (
          activeEl &&
          popupRootRef.current?.contains(activeEl) &&
          (activeEl.tagName === "INPUT" ||
            activeEl.tagName === "TEXTAREA" ||
            activeEl.tagName === "SELECT")
        ) {
          return;
        }
        void windowControls.closeSelf("popup", false);
      }, delayMs);
    },
    [clearHideTimer, onRequestClose, options?.Appearance]
  );

  // Sync target language whenever main app options update (only in normal non-reversed mode)
  useEffect(() => {
    if (isReversed) return;
    const syncedTo = options?.General?.LanguageTo;
    if (typeof syncedTo === "number" && syncedTo > 1) {
      setToLang(syncedTo);
    }
  }, [isReversed, options?.General?.LanguageTo]);

  useEffect(() => {
    return () => {
      clearHideTimer();
      if (popupAbortRef.current) {
        popupAbortRef.current.abort();
        popupAbortRef.current = null;
      }
    };
  }, [clearHideTimer]);

  const translateNow = useCallback(
    async (
      text: string,
      svcId: number,
      targetLang: number,
      autoRead = false,
      bypassCache = false,
      overrideFromLang?: number
    ) => {
      const seq = ++popupSeqRef.current;
      if (popupAbortRef.current) {
        popupAbortRef.current.abort();
        popupAbortRef.current = null;
      }
      toneSeqRef.current += 1;
      setActiveTone(null);
      setToneLoading(false);
      setHasTranslationError(false);
      setIsStreaming(false);
      clearHideTimer();
      if (!text.trim()) {
        setBaseResultText("");
        setResultText("");
        setRoutedNotice(null);
        setServedFromCache(false);
        setGlossaryAppliedCount(0);
        setLoading(false);
        return;
      }
      const latestOpts = useHibiStore.getState().options ?? options;
      const effectiveFrom = resolvePopupSourceLanguage({
        queryFromLang: overrideFromLang ?? fromLang,
        optionsLanguageFrom: latestOpts?.General?.LanguageFrom,
      });

      setPopupTriggerSeq((n) => n + 1);
      setLoading(true);
      setServedFromCache(false);
      setGlossaryAppliedCount(0);
      setBaseResultText("");
      setResultText(t("translate.translating"));

      const abortController = new AbortController();
      popupAbortRef.current = abortController;
      const coalescer = new StreamTokenCoalescer({
        onFlush: (streamText) => {
          if (seq !== popupSeqRef.current || abortController.signal.aborted) return;
          setIsStreaming(true);
          setResultText(streamText);
        },
      });

      try {
        const res = await invokeTranslateStream(
          {
            serviceId: svcId,
            text,
            fromLang: effectiveFrom,
            toLang: targetLang,
            signal: abortController.signal,
            ...(bypassCache ? { bypassCache: true } : {}),
          },
          {
            onProgress: ({ text: liveText, delta }) => {
              if (seq !== popupSeqRef.current || abortController.signal.aborted) return;
              coalescer.push(liveText, delta);
            },
          }
        );
        coalescer.flushNow();
        coalescer.dispose();
        if (seq !== popupSeqRef.current || abortController.signal.aborted) return;
        setIsStreaming(false);
        const hasErr = Boolean(res.error && !res.translation);
        const out = res.translation || res.error || "";
        setHasTranslationError(hasErr);
        setBaseResultText(hasErr ? "" : res.translation || "");
        setResultText(out);
        setServedFromCache(Boolean(res.from_cache));
        setGlossaryAppliedCount(res.glossary_applied_count ?? 0);
        if (res.target_language > 1) {
          setToLang(res.target_language);
        }

        const historyPayload = buildPopupHistoryItem({
          sourceText: text,
          result: res,
          serviceId: svcId,
          fromLang: effectiveFrom,
          toLang: targetLang,
          enableHistory: latestOpts?.General?.EnableHistory,
        });
        if (historyPayload) {
          void invoke("add_history_item", { ...historyPayload }).catch(() => {});
        }

        if (autoRead && res.translation) {
          void invoke("listen_tts", {
            serviceId: svcId,
            text: res.translation,
            langId: res.target_language || targetLang,
            slower: false,
          });
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (seq !== popupSeqRef.current) return;
        setHasTranslationError(true);
        setBaseResultText("");
        setResultText(err instanceof Error ? err.message : String(err));
      } finally {
        coalescer.dispose();
        if (popupAbortRef.current === abortController) {
          popupAbortRef.current = null;
        }
        if (seq === popupSeqRef.current) {
          setLoading(false);
          setIsStreaming(false);
        }
      }
    },
    [clearHideTimer, fromLang, options, t]
  );

  const resolvePopupService = useCallback(
    (txt: string, fallbackId: number, explicitFromLang?: number) => {
      const latestOpts = useHibiStore.getState().options ?? options;
      const latestBoot = useHibiStore.getState().boot ?? boot;
      const routingCfg = resolveActiveSourceLanguageRouting(latestOpts?.SourceLanguageRoutes);
      const route = resolveEngineForSourceLanguage({
        text: txt,
        explicitFromLangId: explicitFromLang ?? latestOpts?.General?.LanguageFrom ?? 1,
        languages: latestBoot?.languages ?? [],
        availableTranslators: translators,
        config: routingCfg,
        surface: "popup",
        fallbackServiceId: fallbackId,
      });
      if (route.matchedRule && route.detectedLangCode && route.serviceName) {
        setRoutedNotice({
          langCode: route.detectedLangCode,
          serviceName: route.serviceName,
        });
      } else {
        setRoutedNotice(null);
      }
      return route.serviceId;
    },
    [boot, options, translators]
  );

  const runForQuery = useCallback(
    async (rawQ: string) => {
      clearHideTimer();
      const p = new URLSearchParams(rawQ.startsWith("?") ? rawQ : "?" + rawQ);
      const txt = p.get("text") || "";
      const autoRead = p.get("read") === "1";
      const reverse = parseBooleanQueryFlag(p.get("reverse"));
      const queryToLang = parsePositiveLangParam(p.get("to"));
      const queryFromLang = parsePositiveLangParam(p.get("from"));

      const latestOpts = useHibiStore.getState().options ?? options;
      const direction = resolvePopupLanguagesForMode({
        reverse,
        queryFromLang,
        queryToLang,
        optionsLanguageFrom: latestOpts?.General?.LanguageFrom,
        optionsLanguageTo: latestOpts?.General?.LanguageTo,
        languagePairs: latestOpts?.LanguagePairs,
        fallbackLang: toLangs[0]?.id ?? 44,
      });

      setSrcText(txt);
      setIsReversed(direction.reversed);
      setFromLang(direction.fromLang);
      const defaultSvcId = latestOpts?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? 1;
      const effectiveSvcId = resolvePopupService(txt, defaultSvcId, direction.fromLang);
      setServiceId(effectiveSvcId);
      setToLang(direction.toLang);
      await translateNow(txt, effectiveSvcId, direction.toLang, autoRead, false, direction.fromLang);
    },
    [clearHideTimer, options, resolvePopupService, toLangs, translateNow, translators]
  );

  // Reveal native Tauri popup only AFTER active theme & initial React layout are painted.
  useEffect(() => {
    if (revealedRef.current) return;
    const reveal = () => {
      if (revealedRef.current) return;
      revealedRef.current = true;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          void invoke("reveal_window", { label: "popup" }).catch(() => {});
        });
      });
    };
    if (initialized) {
      reveal();
      return;
    }
    const safety = window.setTimeout(reveal, 120);
    return () => window.clearTimeout(safety);
  }, [initialized]);

  // Run initial query once options are hydrated (or immediately if options already ready)
  useEffect(() => {
    if (!initialized || initialQueryRanRef.current) return;
    initialQueryRanRef.current = true;
    let settled = false;
    void runForQuery(initialQuery || window.location.search).finally(() => {
      settled = true;
    });
    return () => {
      if (!settled) {
        initialQueryRanRef.current = false;
      }
    };
  }, [initialized, initialQuery, runForQuery]);

  useEffect(() => {
    const unsub = listen<string>("hibi://window-query", (q) => {
      void runForQuery(String(q || ""));
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePopup();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      void unsub.then((fn) => fn());
    };
  }, [closePopup, runForQuery]);

  // Smart auto-height: resize popup smoothly and let Rust re-clamp/re-anchor inside the monitor work area.
  useEffect(() => {
    if (options?.Appearance?.PopupAutoSize === false) return;
    const raf = requestAnimationFrame(() => {
      const headerH = headerRef.current?.offsetHeight ?? 40;
      const sourceH = sourceRowRef.current?.offsetHeight ?? 32;
      const resultH = resultContentRef.current?.scrollHeight ?? 48;
      const footerH = footerRef.current?.offsetHeight ?? 44;
      const verticalPadding = 30;
      const desired = Math.min(
        POPUP_MAX_HEIGHT,
        Math.max(POPUP_MIN_HEIGHT, Math.ceil(headerH + sourceH + resultH + footerH + verticalPadding))
      );
      if (Math.abs(desired - lastReportedHeightRef.current) >= 12) {
        lastReportedHeightRef.current = desired;
        void invoke("resize_popup_smart", { height: desired }).catch(() => {});
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [
    activeTone,
    loading,
    options?.Appearance?.PopupAutoSize,
    resultText,
    singleWordLookup.active,
    singleWordLookup.status,
    srcText,
    toneLoading,
  ]);

  const { primaryEngines, secondaryEngines } = useMemo(() => {
    const { primary, overflow } = partitionDockServices(translators, serviceId, 3);
    return { primaryEngines: primary, secondaryEngines: overflow };
  }, [serviceId, translators]);

  const toneAiServiceId = useMemo(
    () =>
      resolvePopupToneAiServiceId({
        activeServiceId: serviceId,
        translators,
        aiServices: options?.AiServices?.services,
      }),
    [options?.AiServices?.services, serviceId, translators]
  );

  const reversedDirectionLabel = useMemo(() => {
    if (!isReversed) return null;
    const langs = boot?.languages ?? [];
    const fromMeta = langs.find((l) => l.id === fromLang);
    const toMeta = langs.find((l) => l.id === toLang);
    const fromName = fromMeta?.name || t("ui_settings.detectar_automaticamente");
    const toName = toMeta?.name || "";
    return t("windows.popup_reversed_direction", { from: fromName, to: toName });
  }, [boot?.languages, fromLang, isReversed, t, toLang]);

  const handleCopy = () => {
    const clean = resultText.trim();
    if (!clean) return;
    void invoke("set_clipboard", { text: clean });
    setCopied(true);
    showToast(t("common.copied"), clean, "success");
    window.setTimeout(() => setCopied(false), 1400);
  };

  const handleSwapDirection = () => {
    const latestOpts = useHibiStore.getState().options ?? options;
    const next = togglePopupDirection({
      currentFromLang: fromLang,
      currentToLang: toLang,
      currentReversed: isReversed,
      optionsLanguageFrom: latestOpts?.General?.LanguageFrom,
      optionsLanguageTo: latestOpts?.General?.LanguageTo,
      languagePairs: latestOpts?.LanguagePairs,
      fallbackLang: toLangs[0]?.id ?? 44,
    });
    setIsReversed(next.reversed);
    setFromLang(next.fromLang);
    setToLang(next.toLang);

    if (srcText.trim()) {
      const defaultSvcId = latestOpts?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? serviceId;
      const effectiveSvcId = resolvePopupService(srcText, defaultSvcId, next.fromLang);
      setServiceId(effectiveSvcId);
      void translateNow(srcText, effectiveSvcId, next.toLang, false, false, next.fromLang);
    }
  };

  const handleApplyTone = async (tone: PopupTonePreset | null) => {
    const cleanBase = baseResultText.trim();
    if (!cleanBase || loading) return;

    const seq = ++toneSeqRef.current;
    if (!tone || tone === activeTone) {
      setActiveTone(null);
      setToneLoading(false);
      setResultText(baseResultText);
      return;
    }

    setActiveTone(tone);
    const latestOpts = useHibiStore.getState().options ?? options;
    const aiSvcId = resolvePopupToneAiServiceId({
      activeServiceId: serviceId,
      translators,
      aiServices: latestOpts?.AiServices?.services,
    });
    const targetLangName = (boot?.languages ?? []).find((l) => l.id === toLang)?.name ?? "";

    if (!aiSvcId) {
      const localOut = runLocalTextTransform({
        text: baseResultText,
        mode: "rewrite",
        rewriteStyle: tone,
        languageName: targetLangName,
      });
      setToneLoading(false);
      setResultText(localOut.trim() || baseResultText);
      return;
    }

    setToneLoading(true);
    try {
      const res = await invoke<{ output: string }>("transform_text", {
        text: baseResultText,
        mode: "rewrite",
        aiServiceId: aiSvcId,
        rewriteStyle: tone,
        languageName: targetLangName,
      });
      if (seq !== toneSeqRef.current) return;
      setResultText(res?.output?.trim() || baseResultText);
    } catch {
      if (seq !== toneSeqRef.current) return;
      const fallbackOut = runLocalTextTransform({
        text: baseResultText,
        mode: "rewrite",
        rewriteStyle: tone,
        languageName: targetLangName,
      });
      setResultText(fallbackOut.trim() || baseResultText);
    } finally {
      if (seq === toneSeqRef.current) {
        setToneLoading(false);
      }
    }
  };

  const handleReplaceSelection = async () => {
    const clean = resultText.trim();
    if (!clean || loading || toneLoading || hasTranslationError) return;
    clearHideTimer();
    if (isTauriRuntime()) {
      await invoke("replace_selection", { text: clean, hideLabel: "popup" }).catch(() => {});
      return;
    }
    await invoke("replace_selection", { text: clean }).catch(() => {});
    showToast(t("windows.popup_replaced_toast"), clean.slice(0, 72), "success");
    closePopup();
  };

  const toneLabelFor = (tone: PopupTonePreset): string => {
    switch (tone) {
      case "casual":
        return t("windows.popup_tone_natural");
      case "formal":
        return t("windows.popup_tone_formal");
      case "concise":
        return t("windows.popup_tone_concise");
    }
  };

  return (
    <div
      ref={popupRootRef}
      data-popup-window="true"
      onMouseEnter={clearHideTimer}
      onFocusCapture={clearHideTimer}
      onMouseLeave={() => scheduleHide(pinned)}
      className="hibi-floating-shell relative flex h-full w-full flex-col overflow-hidden"
    >
      {loading ? <div className="h-0.5 w-full shrink-0 bg-[var(--hibi-accent)]" /> : null}

      {/* Top Draggable Engine Strip & Window Actions */}
      <div
        ref={headerRef}
        onMouseDown={(e) => {
          if (e.button === 0 && !(e.target as HTMLElement).closest("button")) {
            if (options?.Appearance?.PopupPinWhenDragging) setPinned(true);
            void windowControls.startDrag();
          }
        }}
        className="flex items-center justify-between gap-1.5 border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-2.5 py-1.5 select-none"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <div className="hibi-no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto">
            {primaryEngines.map((svc) => {
              const active = svc.id === serviceId;
              return (
                <button
                  key={svc.id}
                  type="button"
                  title={svc.name}
                  onClick={() => {
                    setRoutedNotice(null);
                    setServiceId(svc.id);
                    void translateNow(srcText, svc.id, toLang);
                  }}
                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)]"
                      : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <ServiceBadgeIcon svc={svc} size="sm" />
                  <span className="max-w-[78px] truncate">
                    {svc.is_ai ? svc.name : shortEngineLabel(svc.name)}
                  </span>
                </button>
              );
            })}
          </div>

          {secondaryEngines.length > 0 ? (
            <Popover
              open={moreOpen}
              onOpenChange={setMoreOpen}
              trigger={
                <button
                  type="button"
                  aria-label={t("translate.more_translators", { count: secondaryEngines.length })}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-lg border border-[var(--hibi-border)] px-1.5 py-1 text-[10.5px] font-medium text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                >
                  <span>+{secondaryEngines.length}</span>
                  <ChevronDown className="h-2.5 w-2.5" />
                </button>
              }
              className="w-48 p-1"
            >
              <div className="hibi-scroll max-h-44 space-y-0.5">
                {secondaryEngines.map((svc) => {
                  const active = svc.id === serviceId;
                  return (
                    <button
                      key={svc.id}
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        setRoutedNotice(null);
                        setServiceId(svc.id);
                        void translateNow(srcText, svc.id, toLang);
                      }}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] transition-colors ${
                        active
                          ? "bg-[var(--hibi-accent-pill-bg)] font-medium text-[var(--hibi-text)]"
                          : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <ServiceBadgeIcon svc={svc} size="sm" />
                        <span className="truncate">{svc.name}</span>
                      </span>
                      {active ? (
                        <Check className="h-3 w-3 shrink-0 text-[var(--hibi-accent-text)]" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </Popover>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title={t("translate.listen")}
            aria-label={t("translate.listen_target")}
            onClick={() =>
              void invoke("listen_tts", {
                serviceId,
                text: resultText || srcText,
                langId: toLang,
                slower: false,
              })
            }
            className="cursor-pointer rounded-lg p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
          >
            <Volume2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={t("windows.tray_open_hibi")}
            aria-label={t("windows.tray_open_hibi")}
            onClick={async () => {
              await invoke("show_main_window_cmd", { tab: "translate" }).catch(() => {});
              closePopup();
            }}
            className="cursor-pointer rounded-lg p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={t("titlebar.always_on_top")}
            aria-label={t("titlebar.always_on_top")}
            aria-pressed={pinned}
            onClick={() => setPinned((p) => !p)}
            className={`cursor-pointer rounded-lg p-1 transition-colors ${
              pinned
                ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <Pin className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={t("common.close")}
            aria-label={t("common.close")}
            data-testid="floating-popup-close"
            onClick={closePopup}
            className="cursor-pointer rounded-lg p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-rose-500/15 hover:text-[var(--hibi-danger)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Center Body */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col gap-2 px-3.5 py-2.5">
        <div ref={sourceRowRef}>
          {srcText ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 py-1 text-[11px] text-[var(--hibi-text-muted)]">
              <span className="truncate">{srcText}</span>
              <button
                type="button"
                title={t("translate.clear_text")}
                aria-label={t("translate.clear_text")}
                onClick={() => {
                  popupSeqRef.current += 1;
                  if (popupAbortRef.current) {
                    popupAbortRef.current.abort();
                    popupAbortRef.current = null;
                  }
                  toneSeqRef.current += 1;
                  setSrcText("");
                  setBaseResultText("");
                  setResultText("");
                  setActiveTone(null);
                  setToneLoading(false);
                  setHasTranslationError(false);
                  setRoutedNotice(null);
                  setServedFromCache(false);
                  setGlossaryAppliedCount(0);
                  setIsStreaming(false);
                  setLoading(false);
                }}
                className="shrink-0 cursor-pointer rounded p-0.5 hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <input
              value={srcText}
              onChange={(e) => setSrcText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  const defaultSvcId = options?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? serviceId;
                  const effectiveSvcId = resolvePopupService(srcText, defaultSvcId);
                  setServiceId(effectiveSvcId);
                  void translateNow(srcText, effectiveSvcId, toLang);
                }
              }}
              placeholder={t("windows.popup_placeholder")}
              className="h-7 w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/60 outline-none focus:border-[var(--hibi-accent)]"
            />
          )}
          {reversedDirectionLabel ||
          routedNotice ||
          (glossaryAppliedCount > 0 && !loading) ||
          (servedFromCache && !loading) ? (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-[var(--hibi-text-muted)]">
              {reversedDirectionLabel ? (
                <span
                  data-testid="popup-reversed-indicator"
                  className="inline-flex items-center gap-1 font-medium text-[var(--hibi-accent-text)]"
                >
                  <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
                  <span>{reversedDirectionLabel}</span>
                </span>
              ) : null}
              {reversedDirectionLabel &&
              (routedNotice ||
                (glossaryAppliedCount > 0 && !loading) ||
                (servedFromCache && !loading)) ? (
                <span>·</span>
              ) : null}
              {routedNotice ? (
                <span data-testid="popup-routed-indicator" className="text-[var(--hibi-accent-text)]">
                  {t("source_routing.routed_notice", {
                    lang: routedNotice.langCode.toUpperCase(),
                    engine: routedNotice.serviceName,
                  })}
                </span>
              ) : null}
              {routedNotice &&
              ((glossaryAppliedCount > 0 && !loading) || (servedFromCache && !loading)) ? (
                <span>·</span>
              ) : null}
              {glossaryAppliedCount > 0 && !loading ? (
                <span
                  data-testid="popup-glossary-indicator"
                  className="text-[var(--hibi-accent-text)] tabular-nums"
                >
                  {t("glossary.applied_badge", { count: glossaryAppliedCount })}
                </span>
              ) : null}
              {glossaryAppliedCount > 0 && servedFromCache && !loading ? <span>·</span> : null}
              {servedFromCache && !loading ? (
                <span
                  data-testid="popup-cache-indicator"
                  className="inline-flex items-center gap-1"
                >
                  <span>{t("translation_cache.from_cache_badge")}</span>
                  <button
                    type="button"
                    data-testid="popup-bypass-cache-btn"
                    title={t("translation_cache.retranslate_fresh")}
                    aria-label={t("translation_cache.retranslate_fresh")}
                    onClick={() => void translateNow(srcText, serviceId, toLang, false, true, fromLang)}
                    className="cursor-pointer rounded p-0.5 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  >
                    <RefreshCw className="h-2.5 w-2.5" />
                  </button>
                </span>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="hibi-scroll min-h-0 flex-1">
          <div ref={resultContentRef}>
            <div
              data-testid="popup-result-text"
              data-streaming={isStreaming ? "true" : "false"}
              aria-live="polite"
              className={`whitespace-pre-wrap text-[13.5px] leading-relaxed ${
                (loading && !isStreaming) || toneLoading
                  ? "text-[var(--hibi-text-muted)]"
                  : "text-[var(--hibi-text)]"
              }`}
            >
              {resultText}
              {isStreaming ? (
                <span
                  aria-hidden="true"
                  className="ml-0.5 inline-block h-[1em] w-[2px] animate-pulse bg-[var(--hibi-accent)] align-[-0.15em]"
                />
              ) : null}
            </div>
            {!loading && !hasTranslationError && baseResultText.trim() ? (
              <div
                data-testid="popup-tone-bar"
                className="mt-2.5 flex flex-wrap items-center gap-1 border-t border-[var(--hibi-border)]/70 pt-2"
              >
                {toneAiServiceId ? (
                  <Sparkles
                    aria-hidden="true"
                    className="mr-0.5 h-3 w-3 shrink-0 text-[var(--hibi-accent-text)]"
                  />
                ) : null}
                <button
                  type="button"
                  data-testid="popup-tone-original"
                  aria-pressed={activeTone === null}
                  onClick={() => void handleApplyTone(null)}
                  className={`cursor-pointer rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                    activeTone === null
                      ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  {t("windows.popup_tone_original")}
                </button>
                {POPUP_TONE_PRESETS.map((tone) => {
                  const selected = activeTone === tone;
                  return (
                    <button
                      key={tone}
                      type="button"
                      data-testid={`popup-tone-${tone}`}
                      aria-pressed={selected}
                      onClick={() => void handleApplyTone(tone)}
                      className={`cursor-pointer rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                        selected
                          ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                          : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {toneLabelFor(tone)}
                    </button>
                  );
                })}
                {toneLoading ? (
                  <span className="ml-auto text-[10.5px] text-[var(--hibi-text-muted)]">
                    {t("windows.popup_tone_applying")}
                  </span>
                ) : null}
              </div>
            ) : null}
            <SingleWordLookupCard
              lookup={singleWordLookup}
              compact
              contextSentence={srcText}
              translationText={!hasTranslationError ? resultText : ""}
              sourceLangId={fromLang}
              sourceLangCode={(boot?.languages ?? []).find((l) => l.id === fromLang)?.code ?? ""}
              targetLangId={toLang}
              targetLangCode={(boot?.languages ?? []).find((l) => l.id === toLang)?.code ?? ""}
              serviceId={serviceId}
              onSpeakWord={(w) =>
                void invoke("listen_tts", {
                  serviceId,
                  text: w,
                  langId: fromLang,
                  slower: false,
                })
              }
              onCopyDefinition={(txt) => {
                void invoke("set_clipboard", { text: txt }).catch(() => {});
                showToast(t("ui_translate.definicao_copiada"), txt.slice(0, 72), "success");
              }}
              onOpenInDictionary={(w, mode) => {
                if (onRequestClose) {
                  openDictionaryWithWord(w, mode);
                  return;
                }
                void invoke("open_dialog_window", {
                  args: {
                    label: "dictionary",
                    window_kind: "dictionary",
                    title: `Hibi — ${t("nav.dictionary")}`,
                    width: 680,
                    height: 480,
                    x: null,
                    y: null,
                    resizable: true,
                    always_on_top: false,
                    query: "word=" + encodeURIComponent(w),
                  },
                });
                closePopup();
              }}
            />
          </div>
        </div>
      </div>

      {/* Bottom Action Footer */}
      <div
        ref={footerRef}
        className="flex items-center justify-between gap-1.5 border-t border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-2.5 py-2"
      >
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            data-testid="popup-swap-direction-btn"
            title={t("windows.popup_swap_direction")}
            aria-label={t("windows.popup_swap_direction")}
            aria-pressed={isReversed}
            onClick={handleSwapDirection}
            className={`inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors ${
              isReversed
                ? "border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            }`}
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>

          <Select
            aria-label={t("translate.target_lang_aria")}
            value={String(toLang)}
            onValueChange={(v) => {
              const nextLang = Number(v);
              setToLang(nextLang);
              if (!isReversed) {
                const latestOpts = useHibiStore.getState().options ?? options;
                if (latestOpts) {
                  void saveOptions(withUpdatedTargetLanguage(latestOpts, nextLang)).catch(
                    (err: unknown) => {
                      const detail = err instanceof Error ? err.message : String(err);
                      console.warn("[Hibi Popup] Failed to persist target language option:", err);
                      showToast(t("common.error"), detail, "error");
                    }
                  );
                }
              }
              void translateNow(srcText, serviceId, nextLang, false, false, fromLang);
            }}
            options={toLangs.map((l) => ({ value: String(l.id), label: l.name }))}
            className="h-7 max-w-[132px] rounded-lg text-[11px]"
          />
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <AddToStudyButton
            variant="compact"
            testId="popup-add-study-btn"
            payload={{
              word: srcText.trim().split(/\s+/).length <= 4 ? srcText.trim() : srcText.trim().slice(0, 64),
              contextSentence: srcText.trim(),
              translation: !hasTranslationError ? resultText.trim() : "",
              sourceLangId: fromLang,
              sourceLangCode: (boot?.languages ?? []).find((l) => l.id === fromLang)?.code ?? "",
              sourceLangName: (boot?.languages ?? []).find((l) => l.id === fromLang)?.name ?? "",
              targetLangId: toLang,
              targetLangCode: (boot?.languages ?? []).find((l) => l.id === toLang)?.code ?? "",
              targetLangName: (boot?.languages ?? []).find((l) => l.id === toLang)?.name ?? "",
              serviceId,
              origin: "popup",
            }}
          />
          <Button
            size="sm"
            variant="secondary"
            data-testid="popup-replace-btn"
            title={t("popup_icons.replace_selection")}
            disabled={!resultText.trim() || loading || toneLoading || hasTranslationError}
            onClick={() => void handleReplaceSelection()}
            className="h-7 whitespace-nowrap rounded-lg px-2 text-[11px]"
          >
            <Replace className="h-3 w-3" />
            <span>{t("windows.popup_apply_replace")}</span>
          </Button>
          <Button
            size="sm"
            variant={copied ? "accentSoft" : "secondary"}
            disabled={!resultText.trim() || loading || toneLoading}
            onClick={handleCopy}
            className="h-7 whitespace-nowrap rounded-lg px-2 text-[11px]"
          >
            {copied ? (
              <Check className="h-3 w-3 text-[var(--hibi-success)]" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copied ? t("common.copied") : t("translate.copy")}</span>
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={loading || !srcText.trim()}
            onClick={() => void translateNow(srcText, serviceId, toLang)}
            className="h-7 whitespace-nowrap rounded-lg px-2.5 text-[11px]"
          >
            <Wand2 className="h-3 w-3" />
            <span>{t("translate.translate_action")}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
