import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  Check,
  Columns3,
  Copy,
  Eraser,
  ExternalLink,
  Eye,
  ImagePlus,
  Languages,
  LayoutPanelTop,
  Loader2,
  Mic,
  PanelTop,
  Plus,
  Puzzle,
  RefreshCw,
  ScanText,
  Sparkles,
  SpellCheck2,
  Square,
  Star,
  Volume2,
  VolumeX,
  Wand2,
} from "lucide-react";
import { LazyHibiTranslateMotion as HibiTranslateMotion } from "@/components/mascot/LazyMascotMotion";
import {
  MASCOT_IDLE_SLEEP_MS,
  MASCOT_SAMPLE_PHRASES,
  formatLanguagePairGlyphs,
  getLocalizedMascotMoodLabel,
  getMascotSpeechLine,
  resolveTranslatorMascotMood,
} from "@/lib/mascot/hibiMascotEngine";
import { ComparisonDeck } from "@/components/translate/ComparisonDeck";
import { ExtraOutputPanel } from "@/components/translate/ExtraOutputPanel";
import { SingleWordLookupCard } from "@/components/translate/SingleWordLookupCard";
import {
  SpellcheckTextarea,
  type SpellcheckTextareaHandle,
} from "@/components/translate/SpellcheckTextarea";
import { normalizeDictionaryOptions } from "@/lib/singleWordLookup";
import { useSingleWordAutoLookup } from "@/lib/useSingleWordAutoLookup";
import { resolveInitialOcrProviderId } from "@/lib/ocrWorkspace";
import { getLocalizedPluginMeta } from "@/lib/plugins/pluginTypes";
import { fileToOcrSession } from "@/components/ocr/ocrMediaInput";
import {
  computeBackTranslationFidelity,
  synthesizeLocalMbrConsensus,
  type ConsensusCandidate,
} from "@/lib/comparisonIntelligence";
import {
  ComparisonSupervisor,
  DEFAULT_COMPARISON_TIMEOUT_MS,
  formatLatencyMs,
  type ComparisonCardState,
  type ComparisonConsensusResponse,
  type ComparisonProviderDescriptor,
  type ComparisonSnapshot,
} from "@/lib/comparisonSupervisor";
import { StreamTokenCoalescer } from "@/lib/streaming/sseParser";
import {
  SPELLCHECK_DEBOUNCE_MS,
  SPELLCHECK_MAX_TEXT_LENGTH,
  SpellcheckLruCache,
  adjustMatchesForEdit,
  applySpellCorrection,
  normalizeCustomDictionary,
  normalizeSpellMatches,
  normalizeSpellcheckProvider,
  resolveSpellcheckRequestLanguage,
  type SpellcheckMatch,
  type SpellcheckResponse,
} from "@/lib/spellcheck";
import { isLlmTransformCapable, type TransformTarget } from "@/lib/textTransform";
import { runTranslationPipelinePlugins } from "@/lib/plugins/pluginManager";
import { applyOcrHooksToText } from "@/lib/plugins/pluginAutoPipeline";
import { translateNow } from "@/lib/i18n/i18nEngine";
import { useI18n } from "@/lib/i18n/useI18n";
import { resolveTranslationPaneDirection } from "@/lib/i18n/rtlEngine";
import {
  selectEnabledLanguages,
  selectOrderedTranslators,
  useHibiStore,
} from "@/store/useHibiStore";
import { invoke, invokeTranslateStream, listen, openExternalUrl } from "@/lib/tauri";
import { getActiveExclusiveService } from "@/lib/aiRouting";
import {
  resolveActiveSourceLanguageRouting,
  resolveEngineForSourceLanguage,
} from "@/lib/routing/sourceLangRouting";
import { ServiceBadgeIcon, ServiceDockBar } from "@/components/services/ServiceDockBar";
import { LayoutQuickMenu } from "@/components/layout/LayoutQuickMenu";
import { VoiceQuickPopover } from "@/components/voices/VoiceQuickPopover";
import { resolveBestVoiceForLanguage } from "@/lib/voices/voiceCatalog";
import {
  BUILT_IN_LAYOUT_PROFILES,
  getLocalizedLayoutProfileName,
} from "@/lib/layout/layoutPresets";
import type { PaneOrientation, SplitRatio } from "@/lib/layout/layoutTypes";
import { Button } from "@/components/ui/Button";
import { Keycap } from "@/components/ui/Keycap";
import { Select } from "@/components/ui/Select";
import { Popover } from "@/components/ui/Popover";
import type {
  HistoryEntry,
  OcrResultPayload,
  ServiceMeta,
  TranslationOutput,
} from "@/types/hibi";

interface NavEntry {
  src: string;
  tr: string;
  backTr: string;
  from: number;
  to: number;
  svcId: number;
}

function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      const comma = res.indexOf(",");
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () =>
      reject(new Error(translateNow("ui_translate.file_read_error", undefined, "Failed to read file.")));
    reader.readAsDataURL(blob);
  });
}

function getResponsiveSplitGridClass(
  orientation: PaneOrientation,
  splitRatio: SplitRatio
): string {
  if (orientation === "stacked") {
    if (splitRatio === "40-60") {
      return "grid-cols-1 grid-rows-[minmax(0,2fr)_minmax(0,3fr)] divide-y divide-[var(--hibi-border)]";
    }
    if (splitRatio === "60-40") {
      return "grid-cols-1 grid-rows-[minmax(0,3fr)_minmax(0,2fr)] divide-y divide-[var(--hibi-border)]";
    }
    return "grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] divide-y divide-[var(--hibi-border)]";
  }

  if (splitRatio === "40-60") {
    return "grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] divide-y divide-[var(--hibi-border)] @[640px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @[640px]:grid-rows-1 @[640px]:divide-x @[640px]:rtl:divide-x-reverse @[640px]:divide-y-0";
  }
  if (splitRatio === "60-40") {
    return "grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] divide-y divide-[var(--hibi-border)] @[640px]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] @[640px]:grid-rows-1 @[640px]:divide-x @[640px]:rtl:divide-x-reverse @[640px]:divide-y-0";
  }
  return "grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] divide-y divide-[var(--hibi-border)] @[640px]:grid-cols-2 @[640px]:grid-rows-1 @[640px]:divide-x @[640px]:rtl:divide-x-reverse @[640px]:divide-y-0";
}

const COMPARISON_PROVIDERS_STORAGE_KEY = "hibi:comparison:providers:v1";
const COMPARISON_DIFF_STORAGE_KEY = "hibi:comparison:diff:v1";

function loadStoredSecondaryIds(): number[] | null {
  try {
    const raw = window.localStorage.getItem(COMPARISON_PROVIDERS_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const ids = parsed.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    return ids;
  } catch {
    return null;
  }
}

function loadStoredHighlightDiff(): boolean {
  try {
    const raw = window.localStorage.getItem(COMPARISON_DIFF_STORAGE_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
}

function toProviderDescriptors(services: ServiceMeta[]): ComparisonProviderDescriptor[] {
  return services.map((s) => ({
    id: s.id,
    name: s.name,
    isAi: Boolean(s.is_ai),
    modelLabel: s.ai_model ?? null,
  }));
}

export function TranslateView({
  initialSource,
  compact = false,
}: {
  initialSource?: string;
  compact?: boolean;
}) {
  const { t, isRtl } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const openSettingsAt = useHibiStore((s) => s.openSettingsAt);
  const openGlossaryPanel = useHibiStore((s) => s.openGlossaryPanel);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const showToast = useHibiStore((s) => s.showToast);
  const comparisonMode = useHibiStore((s) => s.comparisonMode);
  const setComparisonMode = useHibiStore((s) => s.setComparisonMode);
  const extraOutputMode = useHibiStore((s) => s.extraOutputMode);
  const setExtraOutputMode = useHibiStore((s) => s.setExtraOutputMode);
  const openOcrWorkspace = useHibiStore((s) => s.openOcrWorkspace);
  const pendingMainTranslate = useHibiStore((s) => s.pendingMainTranslate);
  const clearPendingMainTranslate = useHibiStore((s) => s.clearPendingMainTranslate);
  const pendingDroppedAudioFile = useHibiStore((s) => s.pendingDroppedAudioFile);
  const clearPendingDroppedAudioFile = useHibiStore((s) => s.clearPendingDroppedAudioFile);
  const installedPlugins = useHibiStore((s) => s.installedPlugins);
  const pluginPolicy = useHibiStore((s) => s.pluginPolicy);
  const runInstalledPlugin = useHibiStore((s) => s.runInstalledPlugin);
  const executePluginCommand = useHibiStore((s) => s.executePluginCommand);
  const runningPluginCommandKey = useHibiStore((s) => s.runningPluginCommandKey);
  const activeTranslatorContext = useHibiStore((s) => s.activeTranslatorContext);
  const setActiveTranslatorContext = useHibiStore((s) => s.setActiveTranslatorContext);
  const pendingPluginOutput = useHibiStore((s) => s.pendingPluginOutput);
  const clearPendingPluginOutput = useHibiStore((s) => s.clearPendingPluginOutput);
  const setActiveTab = useHibiStore((s) => s.setActiveTab);
  const openDictionaryWithWord = useHibiStore((s) => s.openDictionaryWithWord);
  const layoutConfig = useHibiStore((s) => s.layoutConfig);
  const activeLayoutProfileId = useHibiStore((s) => s.activeLayoutProfileId);
  const customLayoutProfiles = useHibiStore((s) => s.customLayoutProfiles);
  const toggleToolbarVisible = useHibiStore((s) => s.toggleToolbarVisible);
  const openLayoutStudio = useHibiStore((s) => s.openLayoutStudio);
  const isComparisonActive = comparisonMode && !compact;
  const isExtraOutputActive = extraOutputMode !== null && !compact;

  const translators = useMemo(() => selectOrderedTranslators(boot, options), [boot, options]);
  const fromLangs = useMemo(() => selectEnabledLanguages(boot, options, true), [boot, options]);
  const toLangs = useMemo(() => selectEnabledLanguages(boot, options, false), [boot, options]);
  const llmTransformServices = useMemo(
    () => (options?.AiServices?.services ?? []).filter((s) => isLlmTransformCapable(s)),
    [options?.AiServices?.services]
  );

  const activeOcrAi = useMemo(
    () => getActiveExclusiveService(options?.AiServices, "ocr"),
    [options?.AiServices]
  );
  const activeSttAi = useMemo(
    () => getActiveExclusiveService(options?.AiServices, "stt"),
    [options?.AiServices]
  );
  const activeTtsAi = useMemo(
    () => getActiveExclusiveService(options?.AiServices, "tts"),
    [options?.AiServices]
  );

  const [sourceText, setSourceText] = useState(
    initialSource ??
      (!compact && activeTranslatorContext.hasSnapshot
        ? activeTranslatorContext.sourceText
        : options?.Contents?.EditSource ?? "")
  );
  const [translatedText, setTranslatedText] = useState(
    !compact && activeTranslatorContext.hasSnapshot
      ? activeTranslatorContext.translatedText
      : options?.Contents?.EditTranslation ?? ""
  );
  const [backText, setBackText] = useState(options?.Contents?.EditBackTranslation ?? "");
  const [fromLang, setFromLang] = useState<number>(
    !compact && activeTranslatorContext.hasSnapshot
      ? activeTranslatorContext.fromLang
      : options?.General?.LanguageFrom ?? 1
  );
  const [toLang, setToLang] = useState<number>(
    !compact && activeTranslatorContext.hasSnapshot
      ? activeTranslatorContext.toLang
      : options?.General?.LanguageTo ?? 44
  );
  const [serviceId, setServiceId] = useState<number>(
    options?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? 1
  );

  const [busy, setBusy] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamTtftMs, setStreamTtftMs] = useState<number | null>(null);
  const [ocrStatus, setOcrStatus] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [speakingSlot, setSpeakingSlot] = useState<"source" | "translation" | null>(null);
  const [speakingComparisonId, setSpeakingComparisonId] = useState<number | null>(null);
  const [speakingConsensus, setSpeakingConsensus] = useState(false);
  const [copiedComparisonId, setCopiedComparisonId] = useState<number | null>(null);
  const [primaryBackLoading, setPrimaryBackLoading] = useState(false);
  const [consensusEnginePref, setConsensusEnginePref] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem("hibi:comparison:consensus-engine:v1");
    } catch {
      return null;
    }
  });
  const [customSecondaryIds, setCustomSecondaryIds] = useState<number[] | null>(() =>
    loadStoredSecondaryIds()
  );
  const [highlightDiff, setHighlightDiff] = useState<boolean>(() => loadStoredHighlightDiff());
  const [isFav, setIsFav] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pairsOpen, setPairsOpen] = useState(false);
  const [pluginsMenuOpen, setPluginsMenuOpen] = useState(false);
  const [runningPluginId, setRunningPluginId] = useState<string | null>(null);
  const [spellMatches, setSpellMatches] = useState<SpellcheckMatch[]>([]);
  const [spellMeta, setSpellMeta] = useState<{
    engine: string;
    language: string;
    checking: boolean;
  }>({ engine: "System", language: "auto", checking: false });
  const [ignoredSpellWords, setIgnoredSpellWords] = useState<string[]>([]);
  const [lastResult, setLastResult] = useState<TranslationOutput | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [translateTriggerSeq, setTranslateTriggerSeq] = useState(0);
  const [mascotPetCount, setMascotPetCount] = useState(0);
  const [mascotCelebrateSeq, setMascotCelebrateSeq] = useState(0);
  const [mascotSleeping, setMascotSleeping] = useState(false);
  const [mascotBubbleText, setMascotBubbleText] = useState<string | null>(null);
  const mascotSampleIdxRef = useRef(0);
  const mascotBubbleTimerRef = useRef<number | null>(null);

  const [navHistory, setNavHistory] = useState<NavEntry[]>([]);
  const [navIdx, setNavIdx] = useState(-1);

  const pluginPipelineRef = useRef({
    installedPlugins,
    pluginPolicy,
    languages: boot?.languages ?? [],
  });
  pluginPipelineRef.current = {
    installedPlugins,
    pluginPolicy,
    languages: boot?.languages ?? [],
  };

  const comparisonSupervisor = useMemo(
    () =>
      new ComparisonSupervisor({
        timeoutMs: DEFAULT_COMPARISON_TIMEOUT_MS,
        executor: async (req, signal, onProgress) => {
          let latestTtftMs: number | null = null;
          const coalescer = new StreamTokenCoalescer({
            onFlush: (text, delta) => {
              if (signal.aborted) return;
              onProgress?.({
                text,
                delta,
                ttftMs: latestTtftMs,
              });
            },
          });
          try {
            const res = await invokeTranslateStream(
              {
                serviceId: req.serviceId,
                text: req.text,
                fromLang: req.fromLang,
                toLang: req.toLang,
                signal,
              },
              {
                onProgress: ({ text, delta, ttftMs }) => {
                  if (latestTtftMs === null) {
                    latestTtftMs = ttftMs;
                  }
                  coalescer.push(text, delta);
                },
              }
            );
            coalescer.flushNow();
            let translation = res.translation ?? "";
            if (translation && !signal.aborted) {
              const { installedPlugins: curPlugins, pluginPolicy: curPolicy, languages } =
                pluginPipelineRef.current;
              const fromCode = languages.find((l) => l.id === req.fromLang)?.code ?? "auto";
              const toCode = languages.find((l) => l.id === req.toLang)?.code ?? "en";
              const post = await runTranslationPipelinePlugins(
                "postprocess",
                curPlugins,
                translation,
                { sourceLang: fromCode, targetLang: toCode },
                { policy: curPolicy }
              );
              translation = post.text;
            }
            return {
              translation,
              sourceLanguage: res.source_language,
              targetLanguage: res.target_language,
              data: res.data ?? "",
              serviceLink: res.service_link ?? "",
              error: res.error ?? null,
            };
          } finally {
            coalescer.dispose();
          }
        },
      }),
    []
  );
  const [comparisonSnapshot, setComparisonSnapshot] = useState<ComparisonSnapshot>(() =>
    comparisonSupervisor.getSnapshot()
  );

  const availableSecondaries = useMemo(
    () => translators.filter((s) => s.id !== serviceId),
    [serviceId, translators]
  );

  const resolveSecondariesForPrimary = useCallback(
    (primaryId: number, overrideIds?: number[] | null): ServiceMeta[] => {
      const pool = translators.filter((s) => s.id !== primaryId);
      const ids = overrideIds !== undefined ? overrideIds : customSecondaryIds;
      if (ids === null) {
        return pool.slice(0, 3);
      }
      const allowed = new Set(ids);
      return pool.filter((s) => allowed.has(s.id));
    },
    [customSecondaryIds, translators]
  );

  const activeSecondaryServices = useMemo(
    () => resolveSecondariesForPrimary(serviceId),
    [resolveSecondariesForPrimary, serviceId]
  );

  const activeSecondaryDescriptors = useMemo(
    () => toProviderDescriptors(activeSecondaryServices),
    [activeSecondaryServices]
  );

  const activeSecondaryIds = useMemo(
    () => activeSecondaryServices.map((s) => s.id),
    [activeSecondaryServices]
  );

  useEffect(() => {
    const unsub = comparisonSupervisor.subscribe(setComparisonSnapshot);
    return () => {
      unsub();
      if (comparisonSupervisor.getSnapshot().running) {
        comparisonSupervisor.cancelInFlight();
      }
    };
  }, [comparisonSupervisor]);

  useEffect(() => {
    comparisonSupervisor.syncProviders(activeSecondaryDescriptors);
  }, [activeSecondaryDescriptors, comparisonSupervisor]);

  const translateSeqRef = useRef(0);
  const primaryAbortRef = useRef<AbortController | null>(null);
  const preRouteServiceIdRef = useRef<number | null>(null);
  const instantTimerRef = useRef<number | null>(null);
  const spellTimerRef = useRef<number | null>(null);
  const spellGenRef = useRef(0);
  const spellAbortRef = useRef<AbortController | null>(null);
  const spellCacheRef = useRef(new SpellcheckLruCache(64));
  const sourceInputRef = useRef<SpellcheckTextareaHandle | null>(null);
  const imageFileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!options) return;
    if (compact || !activeTranslatorContext.hasSnapshot) {
      setFromLang(options.General.LanguageFrom || 1);
      setToLang(options.General.LanguageTo || 44);
    }
    const active = options.General.ActiveServices?.[0];
    if (active) setServiceId(active);
    if (
      initialSource === undefined &&
      options.Contents?.EditSource &&
      !sourceText &&
      !translatedText &&
      !activeTranslatorContext.hasSnapshot
    ) {
      setSourceText(options.Contents.EditSource);
      setTranslatedText(options.Contents.EditTranslation || "");
      setBackText(options.Contents.EditBackTranslation || "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(options)]);

  // Keep main translator target language synced when updated from Ctrl+Q popup or Settings
  useEffect(() => {
    const syncedTo = options?.General?.LanguageTo;
    if (typeof syncedTo === "number" && syncedTo > 1 && syncedTo !== toLang) {
      setToLang(syncedTo);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options?.General?.LanguageTo]);

  useEffect(() => {
    if (translators.length > 0 && !translators.some((s) => s.id === serviceId)) {
      setServiceId(translators[0].id);
    }
  }, [serviceId, translators]);

  const stopRecordingMedia = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    setRecordingSeconds(0);
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.stop();
      }
      stopRecordingMedia();
    };
  }, [stopRecordingMedia]);

  const [routedNotice, setRoutedNotice] = useState<{
    langCode: string;
    serviceName: string;
  } | null>(null);

  const doTranslate = useCallback(
    async (
      pushNav: boolean,
      overrides?: {
        text?: string;
        from?: number;
        to?: number;
        svc?: number;
        bypassCache?: boolean;
      }
    ) => {
      if (primaryAbortRef.current) {
        primaryAbortRef.current.abort();
        primaryAbortRef.current = null;
      }

      const txt = overrides?.text ?? sourceText;
      if (!txt.trim()) {
        setIsStreaming(false);
        setStreamTtftMs(null);
        setTranslatedText("");
        setBackText("");
        setLastResult(null);
        setErrorMsg(null);
        setRoutedNotice(null);
        if (isComparisonActive) {
          comparisonSupervisor.clear(activeSecondaryDescriptors);
        }
        return;
      }

      const seq = ++translateSeqRef.current;
      let f = overrides?.from ?? fromLang;
      const t = overrides?.to ?? toLang;
      let svc = overrides?.svc ?? serviceId;

      if (options?.General?.AlwaysDetectLanguage && f !== 1) {
        f = 1;
        setFromLang(1);
      }

      // Source-language automatic engine routing (only when engine wasn't manually overridden)
      if (overrides?.svc === undefined) {
        const baselineSvcId = preRouteServiceIdRef.current ?? svc;
        const routingCfg = resolveActiveSourceLanguageRouting(options?.SourceLanguageRoutes);
        const route = resolveEngineForSourceLanguage({
          text: txt,
          explicitFromLangId: f,
          languages: boot?.languages ?? [],
          availableTranslators: translators,
          config: routingCfg,
          surface: "main",
          fallbackServiceId: baselineSvcId,
        });
        if (route.matchedRule && route.detectedLangCode && route.serviceName) {
          if (preRouteServiceIdRef.current === null && route.serviceId !== baselineSvcId) {
            preRouteServiceIdRef.current = baselineSvcId;
          }
          svc = route.serviceId;
          if (route.serviceId !== serviceId) {
            setServiceId(route.serviceId);
          }
          setRoutedNotice({
            langCode: route.detectedLangCode,
            serviceName: route.serviceName,
          });
        } else {
          if (preRouteServiceIdRef.current !== null) {
            svc = preRouteServiceIdRef.current;
            if (svc !== serviceId) {
              setServiceId(svc);
            }
            preRouteServiceIdRef.current = null;
          }
          setRoutedNotice(null);
        }
      } else if (!overrides?.bypassCache) {
        preRouteServiceIdRef.current = null;
        setRoutedNotice(null);
      }

      setTranslateTriggerSeq((n) => n + 1);
      setBusy(true);
      setIsStreaming(false);
      setStreamTtftMs(null);
      setErrorMsg(null);

      const abortController = new AbortController();
      primaryAbortRef.current = abortController;
      let firstTtftMs: number | null = null;
      const coalescer = new StreamTokenCoalescer({
        onFlush: (streamText) => {
          if (seq !== translateSeqRef.current || abortController.signal.aborted) return;
          setTranslatedText(streamText);
          setIsStreaming(true);
          if (firstTtftMs !== null) {
            setStreamTtftMs(firstTtftMs);
          }
        },
      });

      try {
        const fromCode = boot?.languages.find((l) => l.id === f)?.code ?? "auto";
        const toCode = boot?.languages.find((l) => l.id === t)?.code ?? "en";

        // Run enabled preprocess + onTransform plugins ONCE in isolated Web Workers
        // so both primary and secondary comparison engines receive identical text
        const pre = await runTranslationPipelinePlugins(
          "preprocess",
          installedPlugins,
          txt,
          { sourceLang: fromCode, targetLang: toCode },
          { policy: pluginPolicy }
        );
        if (seq !== translateSeqRef.current || abortController.signal.aborted) return;

        // Launch parallel secondary engines with the exact preprocessed text
        if (isComparisonActive) {
          const nextSecondaries = toProviderDescriptors(resolveSecondariesForPrimary(svc));
          if (nextSecondaries.length > 0) {
            void comparisonSupervisor.dispatch({
              text: pre.text,
              fromLang: f,
              toLang: t,
              providers: nextSecondaries,
            });
          } else {
            comparisonSupervisor.clear([]);
          }
        }

        const res = await invokeTranslateStream(
          {
            serviceId: svc,
            text: pre.text,
            fromLang: f,
            toLang: t,
            signal: abortController.signal,
            ...(overrides?.bypassCache ? { bypassCache: true } : {}),
          },
          {
            onProgress: ({ text, delta, ttftMs }) => {
              if (seq !== translateSeqRef.current || abortController.signal.aborted) return;
              if (firstTtftMs === null) {
                firstTtftMs = ttftMs;
              }
              coalescer.push(text, delta);
            },
          }
        );
        coalescer.flushNow();
        coalescer.dispose();
        if (seq !== translateSeqRef.current || abortController.signal.aborted) return;
        setIsStreaming(false);
        setLastResult(res);

        let effectiveTo = t;
        if (res.target_language > 1 && res.target_language !== t) {
          effectiveTo = res.target_language;
          setToLang(res.target_language);
        }

        let display = res.translation || "";
        if (display) {
          const post = await runTranslationPipelinePlugins(
            "postprocess",
            installedPlugins,
            display,
            { sourceLang: fromCode, targetLang: toCode },
            { policy: pluginPolicy }
          );
          if (seq !== translateSeqRef.current || abortController.signal.aborted) return;
          display = post.text;
        }
        setTranslatedText(display);
        if (res.error && !display) {
          setErrorMsg(res.error);
        } else if (display.trim()) {
          setMascotCelebrateSeq((n) => n + 1);
        }

        let nextBack = "";
        if (options?.General?.BackTranslation && res.translation) {
          const detected = res.source_language > 1 ? res.source_language : f > 1 ? f : 17;
          const backRes = await invoke<TranslationOutput>("translate_text", {
            serviceId: svc,
            text: res.translation,
            fromLang: effectiveTo,
            toLang: detected,
          }).catch(() => null);
          if (seq === translateSeqRef.current && backRes?.translation) {
            nextBack = backRes.translation;
            setBackText(nextBack);
          }
        } else {
          setBackText("");
        }

        if (pushNav) {
          setNavHistory((prev) => {
            const sliced = prev.slice(0, navIdx + 1);
            sliced.push({
              src: txt,
              tr: display,
              backTr: nextBack,
              from: f,
              to: effectiveTo,
              svcId: svc,
            });
            setNavIdx(sliced.length - 1);
            return sliced;
          });
        }

        if (options?.General?.EnableHistory && res.translation) {
          void invoke("add_history_item", {
            source: txt,
            serviceId: svc,
            fromLang: res.source_language > 1 ? res.source_language : f,
            toLang: effectiveTo,
            translation: res.translation,
            favorite: null,
          }).catch(() => {});
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (seq === translateSeqRef.current) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      } finally {
        coalescer.dispose();
        if (primaryAbortRef.current === abortController) {
          primaryAbortRef.current = null;
        }
        if (seq === translateSeqRef.current) {
          setBusy(false);
          setIsStreaming(false);
        }
      }
    },
    [
      activeSecondaryDescriptors,
      boot?.languages,
      comparisonSupervisor,
      fromLang,
      installedPlugins,
      isComparisonActive,
      navIdx,
      options,
      pluginPolicy,
      resolveSecondariesForPrimary,
      serviceId,
      sourceText,
      toLang,
      translators,
    ]
  );

  // Auto-dispatch comparison when toggled ON with existing text; cancel in-flight when toggled OFF
  const prevComparisonActiveRef = useRef(isComparisonActive);
  const dispatchComparisonPreprocessed = useCallback(
    async (
      rawText: string,
      fromId: number,
      toId: number,
      providers: ReturnType<typeof toProviderDescriptors>
    ) => {
      const fromCode = boot?.languages.find((l) => l.id === fromId)?.code ?? "auto";
      const toCode = boot?.languages.find((l) => l.id === toId)?.code ?? "en";
      const pre = await runTranslationPipelinePlugins(
        "preprocess",
        installedPlugins,
        rawText,
        { sourceLang: fromCode, targetLang: toCode },
        { policy: pluginPolicy }
      );
      void comparisonSupervisor.dispatch({
        text: pre.text,
        fromLang: fromId,
        toLang: toId,
        providers,
      });
    },
    [boot?.languages, comparisonSupervisor, installedPlugins, pluginPolicy]
  );

  useEffect(() => {
    const wasActive = prevComparisonActiveRef.current;
    prevComparisonActiveRef.current = isComparisonActive;

    if (!isComparisonActive) {
      if (wasActive) {
        comparisonSupervisor.cancelInFlight();
      }
      return;
    }

    if (!wasActive && sourceText.trim() && activeSecondaryDescriptors.length > 0) {
      const snap = comparisonSupervisor.getSnapshot();
      const sameQuery =
        snap.generation > 0 &&
        snap.sourceText === sourceText &&
        snap.fromLang === fromLang &&
        snap.toLang === toLang &&
        snap.cards.every((c) => c.status !== "IDLE");
      if (!sameQuery) {
        void dispatchComparisonPreprocessed(
          sourceText,
          fromLang,
          toLang,
          activeSecondaryDescriptors
        );
      }
    }
  }, [
    activeSecondaryDescriptors,
    comparisonSupervisor,
    dispatchComparisonPreprocessed,
    fromLang,
    isComparisonActive,
    sourceText,
    toLang,
  ]);

  useEffect(() => {
    if (initialSource?.trim()) {
      void doTranslate(true, { text: initialSource });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSource]);

  const spellcheckEnabled = options?.General?.SpellChecking !== false;
  const spellProvider = useMemo(
    () => normalizeSpellcheckProvider(options?.General?.SpellCheckProvider),
    [options?.General?.SpellCheckProvider]
  );
  const customDictionarySet = useMemo(
    () => new Set(normalizeCustomDictionary(options?.General?.SpellCheckDictionary)),
    [options?.General?.SpellCheckDictionary]
  );
  const ignoredSpellSet = useMemo(() => new Set(ignoredSpellWords), [ignoredSpellWords]);

  const activeSpellLangCode = useMemo(() => {
    const langObj = boot?.languages.find((l) => l.id === fromLang);
    return langObj?.code || "auto";
  }, [boot?.languages, fromLang]);

  const availableSpellLangsRef = useRef<string[]>([]);

  // Immediately drop underlines for words newly added to personal dictionary or ignored this session
  useEffect(() => {
    setSpellMatches((prev) =>
      prev.filter((m) => {
        const key = m.word.toLowerCase();
        return !customDictionarySet.has(key) && !ignoredSpellSet.has(key);
      })
    );
  }, [customDictionarySet, ignoredSpellSet]);

  // Live 750ms debounced spellcheck with monotonic generation fence + AbortController + LRU cache
  useEffect(() => {
    if (spellTimerRef.current !== null) {
      window.clearTimeout(spellTimerRef.current);
      spellTimerRef.current = null;
    }

    if (
      !spellcheckEnabled ||
      !sourceText.trim() ||
      sourceText.length > SPELLCHECK_MAX_TEXT_LENGTH
    ) {
      spellGenRef.current++;
      if (spellAbortRef.current) {
        spellAbortRef.current.abort();
        spellAbortRef.current = null;
      }
      setSpellMatches([]);
      setSpellMeta((prev) => (prev.checking ? { ...prev, checking: false } : prev));
      return;
    }

    const textSnapshot = sourceText;
    const langSnapshot = activeSpellLangCode;
    const providerSnapshot = spellProvider;

    spellTimerRef.current = window.setTimeout(() => {
      spellTimerRef.current = null;
      const effectiveLang = resolveSpellcheckRequestLanguage(textSnapshot, langSnapshot, {
        availableLanguages: availableSpellLangsRef.current,
      });
      const cacheKey = SpellcheckLruCache.makeKey(providerSnapshot, effectiveLang, textSnapshot);
      const cached = spellCacheRef.current.get(cacheKey);
      if (cached) {
        setSpellMatches(
          normalizeSpellMatches(textSnapshot, cached.matches, customDictionarySet, ignoredSpellSet)
        );
        setSpellMeta({
          engine: cached.engine,
          language: cached.language,
          checking: false,
        });
        return;
      }

      if (spellAbortRef.current) {
        spellAbortRef.current.abort();
      }
      const controller = new AbortController();
      spellAbortRef.current = controller;
      const gen = ++spellGenRef.current;

      setSpellMeta((prev) => ({ ...prev, checking: true }));

      void invoke<SpellcheckResponse>("spellcheck_text", {
        text: textSnapshot,
        langCode: effectiveLang,
        provider: providerSnapshot,
        signal: controller.signal,
      })
        .then((res) => {
          if (gen !== spellGenRef.current || controller.signal.aborted) return;
          if (Array.isArray(res?.availableLanguages) && res.availableLanguages.length > 0) {
            availableSpellLangsRef.current = res.availableLanguages;
          }
          const rawMatches = Array.isArray(res?.matches) ? res.matches : [];
          const normalizedResp: SpellcheckResponse = {
            matches: rawMatches,
            engine: res?.engine || (providerSnapshot === "yandex" ? "Yandex Speller" : "System"),
            language: res?.language || effectiveLang,
            offline: res?.offline ?? providerSnapshot === "system",
            availableLanguages: res?.availableLanguages,
          };
          spellCacheRef.current.set(cacheKey, normalizedResp);
          setSpellMatches(
            normalizeSpellMatches(
              textSnapshot,
              normalizedResp.matches,
              customDictionarySet,
              ignoredSpellSet
            )
          );
          setSpellMeta({
            engine: normalizedResp.engine,
            language: normalizedResp.language,
            checking: false,
          });
        })
        .catch(() => {
          if (gen !== spellGenRef.current || controller.signal.aborted) return;
          setSpellMeta((prev) => ({ ...prev, checking: false }));
        })
        .finally(() => {
          if (spellAbortRef.current === controller) {
            spellAbortRef.current = null;
          }
        });
    }, SPELLCHECK_DEBOUNCE_MS);

    return () => {
      if (spellTimerRef.current !== null) {
        window.clearTimeout(spellTimerRef.current);
        spellTimerRef.current = null;
      }
    };
  }, [
    activeSpellLangCode,
    customDictionarySet,
    ignoredSpellSet,
    sourceText,
    spellProvider,
    spellcheckEnabled,
  ]);

  useEffect(() => {
    return () => {
      translateSeqRef.current++;
      if (primaryAbortRef.current) {
        primaryAbortRef.current.abort();
        primaryAbortRef.current = null;
      }
      spellGenRef.current++;
      if (spellAbortRef.current) {
        spellAbortRef.current.abort();
        spellAbortRef.current = null;
      }
      if (spellTimerRef.current !== null) {
        window.clearTimeout(spellTimerRef.current);
        spellTimerRef.current = null;
      }
    };
  }, []);

  const scheduleInstantAndSpell = useCallback(
    (nextVal: string) => {
      if (options?.General?.AutoCleanupOfTranslation && !nextVal) {
        setTranslatedText("");
        setErrorMsg(null);
      }
      if (options?.General?.InstantTranslation) {
        if (instantTimerRef.current !== null) window.clearTimeout(instantTimerRef.current);
        instantTimerRef.current = window.setTimeout(() => {
          void doTranslate(false, { text: nextVal });
        }, 420);
      }
    },
    [doTranslate, options?.General]
  );

  const handleSourceTextChange = useCallback(
    (nextVal: string) => {
      setSpellMatches((prev) => adjustMatchesForEdit(prev, sourceText, nextVal));
      setSourceText(nextVal);
      scheduleInstantAndSpell(nextVal);
    },
    [scheduleInstantAndSpell, sourceText]
  );

  const handleApplySpellSuggestion = useCallback(
    (match: SpellcheckMatch, replacement: string): number => {
      const applied = applySpellCorrection(sourceText, match, replacement);
      setSpellMatches((prev) => adjustMatchesForEdit(prev, sourceText, applied.text));
      setSourceText(applied.text);
      if (options?.General?.InstantTranslation) {
        void doTranslate(false, { text: applied.text });
      }
      return applied.nextCaret;
    },
    [doTranslate, options?.General?.InstantTranslation, sourceText]
  );

  const handleAddSpellWordToDictionary = useCallback(
    (word: string) => {
      const clean = word.trim().toLowerCase();
      if (!clean) return;
      const targetLang = resolveSpellcheckRequestLanguage(
        sourceText || clean,
        spellMeta.language || activeSpellLangCode,
        { availableLanguages: availableSpellLangsRef.current }
      );
      void invoke("spellcheck_add_word", {
        langCode: targetLang,
        word: clean,
      }).catch(() => {});

      if (options) {
        const existing = normalizeCustomDictionary(options.General.SpellCheckDictionary);
        if (!existing.includes(clean)) {
          void saveOptions({
            ...options,
            General: {
              ...options.General,
              SpellCheckDictionary: [...existing, clean],
            },
          }).catch(() => {});
        }
      }
      setIgnoredSpellWords((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
      showToast(t("ui_translate.adicionado_ao_dicionario"), word, "success");
    },
    [activeSpellLangCode, options, saveOptions, showToast, sourceText, spellMeta.language]
  );

  const handleIgnoreSpellWord = useCallback((word: string) => {
    const clean = word.trim().toLowerCase();
    if (!clean) return;
    setIgnoredSpellWords((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
  }, []);

  const toggleSpellChecking = useCallback(() => {
    if (!options) return;
    const next = !spellcheckEnabled;
    void saveOptions({
      ...options,
      General: { ...options.General, SpellChecking: next },
    }).catch(() => {});
  }, [options, saveOptions, spellcheckEnabled]);

  const singleWordLookup = useSingleWordAutoLookup({
    text: sourceText,
    surface: "main",
    fromLang,
    toLang,
    translateTriggerSeq,
  });

  const toggleSingleWordAutoLookup = useCallback(() => {
    if (!options) return;
    const currentDict = normalizeDictionaryOptions(options.Dictionary);
    const nextEnabled = !currentDict.AutoLookup.enabled;
    void saveOptions({
      ...options,
      Dictionary: {
        ...currentDict,
        AutoLookup: {
          ...currentDict.AutoLookup,
          enabled: nextEnabled,
        },
      },
    }).catch(() => {});
    showToast(
      nextEnabled ? t("ui_translate.auto_lookup_de_1_palavra_ativado") : t("ui_translate.auto_lookup_de_1_palavra_desativado"),
      nextEnabled
        ? t("ui_translate.palavras_unicas_mostram_definicao_instanta")
        : t("ui_translate.voce_pode_reativar_a_qualquer_momento_aqui"),
      "info"
    );
  }, [options, saveOptions, showToast]);

  const speakPane = useCallback(
    async (slot: "source" | "translation", text: string, langId: number) => {
      const clean = text.trim();
      if (!clean) return;
      if (speakingSlot === slot) {
        await invoke("stop_tts").catch(() => {});
        setSpeakingSlot(null);
        return;
      }
      setSpeakingSlot(slot);
      try {
        const store = useHibiStore.getState();
        const langMeta = store.boot?.languages.find((l) => l.id === langId);
        const resolvedVoice = resolveBestVoiceForLanguage(
          store.nativeVoices,
          langMeta?.code,
          store.voicePrefs
        );
        const played = await invoke<boolean>("listen_tts", {
          serviceId,
          text: clean,
          langId,
          slower: false,
          voiceId: resolvedVoice?.id ?? null,
          rate: store.voicePrefs.rate,
          pitch: store.voicePrefs.pitch,
          volume: store.voicePrefs.volume,
          __ttsSlot: slot,
        });
        if (!played) setSpeakingSlot(null);
      } catch (err) {
        setSpeakingSlot(null);
        showToast(
          t("ui_extra_output.falha_no_audio_tts"),
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [serviceId, showToast, speakingSlot]
  );

  useEffect(() => {
    const onTtsEnded = () => setSpeakingSlot(null);
    window.addEventListener("hibi:tts-ended", onTtsEnded);
    return () => window.removeEventListener("hibi:tts-ended", onTtsEnded);
  }, []);

  const recognizeImageFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith("image/")) {
        showToast(t("ocr_ws.toast_invalid_file"), t("ui_translate.envie_uma_imagem_png_jpg_ou_webp"), "error");
        return;
      }
      setOcrStatus(true);
      setErrorMsg(null);
      try {
        const ocrLangId = options?.Ocr?.OcrLanguage ?? (fromLang > 1 ? fromLang : 17);
        const providerId = resolveInitialOcrProviderId(options);
        const session = await fileToOcrSession(file, ocrLangId, providerId, "upload");
        openOcrWorkspace(session);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
        showToast(t("ui_translate.falha_no_ocr"), msg, "error");
      } finally {
        setOcrStatus(false);
      }
    },
    [fromLang, openOcrWorkspace, options, showToast]
  );

  const startVoiceInput = useCallback(async () => {
    const langId =
      fromLang > 1 ? fromLang : options?.AutoDetection?.LanguageSpeechRecognition ?? 44;

    if (recording) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      setRecording(false);
      return;
    }

    if (activeSttAi) {
      if (!navigator.mediaDevices?.getUserMedia) {
        showToast(t("ui_translate.microfone_indisponivel"), t("ui_translate.permita_acesso_ao_microfone_no_navegador"), "error");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/webm")
            ? "audio/webm"
            : "";
        const recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);

        audioChunksRef.current = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
        };
        recorder.onstop = async () => {
          stopRecordingMedia();
          const mime = (recorder.mimeType || "audio/webm").split(";")[0];
          const blob = new Blob(audioChunksRef.current, { type: mime });
          audioChunksRef.current = [];
          if (blob.size === 0) return;
          setTranscribing(true);
          try {
            const audioBase64 = await blobToBase64(blob);
            const transcript = await invoke<string>("recognize_speech_audio", {
              audioBase64,
              mimeType: mime,
              langId,
            });
            const clean = String(transcript || "").trim();
            if (clean) {
              setSourceText(clean);
              showToast(t("ui_translate.voz_transcrita"), activeSttAi.name, "success");
              void doTranslate(true, { text: clean });
            } else {
              showToast(t("ui_translate.nenhuma_fala_detectada"), undefined, "info");
            }
          } catch (err) {
            showToast(
              t("ui_translate.falha_na_transcricao_stt"),
              err instanceof Error ? err.message : String(err),
              "error"
            );
          } finally {
            setTranscribing(false);
          }
        };

        mediaRecorderRef.current = recorder;
        setRecording(true);
        setRecordingSeconds(0);
        recordTimerRef.current = window.setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
        recorder.start(250);
      } catch {
        stopRecordingMedia();
        showToast(t("ui_translate.microfone_bloqueado"), t("ui_translate.verifique_a_permissao_de_audio_do_disposit"), "error");
      }
      return;
    }

    // Native system speech recognition fallback
    setTranscribing(true);
    try {
      const txt = await invoke<string>("recognize_speech", { langId });
      const clean = String(txt || "").trim();
      if (clean) {
        setSourceText(clean);
        void doTranslate(true, { text: clean });
      }
    } catch (err) {
      showToast(
        t("ui_translate.voz_indisponivel"),
        err instanceof Error ? err.message : String(err),
        "error"
      );
    } finally {
      setTranscribing(false);
    }
  }, [
    activeSttAi,
    doTranslate,
    fromLang,
    options?.AutoDetection?.LanguageSpeechRecognition,
    recording,
    showToast,
    stopRecordingMedia,
  ]);

  useEffect(() => {
    if (!pendingDroppedAudioFile) return;
    const { file } = pendingDroppedAudioFile;
    clearPendingDroppedAudioFile();

    const langId =
      fromLang > 1 ? fromLang : options?.AutoDetection?.LanguageSpeechRecognition ?? 44;
    const mime = (file.type || "audio/webm").split(";")[0];

    setTranscribing(true);
    setErrorMsg(null);
    void (async () => {
      try {
        const audioBase64 = await blobToBase64(file);
        const transcript = await invoke<string>("recognize_speech_audio", {
          audioBase64,
          mimeType: mime,
          langId,
        });
        const clean = String(transcript || "").trim();
        if (clean) {
          setSourceText(clean);
          showToast(t("ui_translate.audio_transcrito"), file.name, "success");
          void doTranslate(true, { text: clean });
        } else {
          showToast(t("ui_translate.nenhuma_fala_detectada"), file.name, "info");
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
        showToast(t("ui_translate.falha_na_transcricao_do_audio"), msg, "error");
      } finally {
        setTranscribing(false);
      }
    })();
  }, [
    clearPendingDroppedAudioFile,
    doTranslate,
    fromLang,
    options?.AutoDetection?.LanguageSpeechRecognition,
    pendingDroppedAudioFile,
    showToast,
  ]);

  const cancelVoiceInput = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.onstop = null;
      mediaRecorderRef.current.stop();
    }
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    stopRecordingMedia();
    setRecording(false);
    setTranscribing(false);
  }, [stopRecordingMedia]);

  const swapDirections = useCallback(() => {
    const det =
      lastResult && lastResult.source_language > 1 ? lastResult.source_language : fromLang;
    const nextFrom = toLang > 1 ? toLang : fromLang;
    const nextTo = det > 1 ? det : toLang;
    const nextSrc = translatedText.trim() ? translatedText : sourceText;
    setFromLang(nextFrom);
    setToLang(nextTo);
    setSourceText(nextSrc);
    if (options) {
      void saveOptions({
        ...options,
        General: { ...options.General, LanguageFrom: nextFrom, LanguageTo: nextTo },
      }).catch(() => {});
    }
    if (nextSrc.trim()) void doTranslate(true, { text: nextSrc, from: nextFrom, to: nextTo });
  }, [doTranslate, fromLang, lastResult, options, saveOptions, sourceText, toLang, translatedText]);

  const clearAll = useCallback(() => {
    translateSeqRef.current++;
    if (primaryAbortRef.current) {
      primaryAbortRef.current.abort();
      primaryAbortRef.current = null;
    }
    comparisonSupervisor.clear(activeSecondaryDescriptors);
    void invoke("stop_tts").catch(() => {});
    setSpeakingSlot(null);
    setSpeakingComparisonId(null);
    setBusy(false);
    setIsStreaming(false);
    setStreamTtftMs(null);
    setSourceText("");
    setTranslatedText("");
    setBackText("");
    setSpellMatches([]);
    setLastResult(null);
    setErrorMsg(null);
    setIsFav(false);
    sourceInputRef.current?.focus();
  }, [activeSecondaryDescriptors, comparisonSupervisor]);

  useEffect(() => {
    const unsubs: (() => void)[] = [];

    void listen("hibi://ocr-started", () => {
      setOcrStatus(true);
      setSourceText("");
      setTranslatedText("Reconhecendo texto...");
      setBackText("");
    }).then((fn) => unsubs.push(fn));

    void listen<OcrResultPayload>("hibi://ocr-result", (p) => {
      setOcrStatus(false);
      if (!p) return;
      const txt = String(p.text || "").trim();
      if (txt) {
        let targetFrom = fromLang;
        const lid = Number(p.ocrLangId || 0);
        if (
          lid > 1 &&
          !options?.General?.AlwaysDetectLanguage &&
          lid !== toLang &&
          fromLangs.some((l) => l.id === lid)
        ) {
          targetFrom = lid;
          setFromLang(lid);
        }
        void (async () => {
          const store = useHibiStore.getState();
          const ocrLangCode = store.boot?.ocr_languages?.[String(lid)] ?? undefined;
          const ocrHookRes = await applyOcrHooksToText(txt, {
            ocrLangCode,
            sourceKind: "screen",
          });
          const finalTxt = ocrHookRes.text.trim() || txt;
          setSourceText(finalTxt);
          void doTranslate(true, { text: finalTxt, from: targetFrom });
        })();
      } else if (p.error) {
        setErrorMsg(String(p.error));
      } else {
        setErrorMsg(t("ui_translate.nenhum_texto_reconhecido_na_imagem"));
      }
    }).then((fn) => unsubs.push(fn));

    void listen<{ text?: string; fromLang?: number; toLang?: number }>(
      "hibi://main-translate-text",
      (p) => {
        if (p?.text) {
          if (p.toLang && toLangs.some((l) => l.id === p.toLang)) {
            setToLang(p.toLang);
          }
          setSourceText(p.text);
          void doTranslate(true, {
            text: p.text,
            to: p.toLang && toLangs.some((l) => l.id === p.toLang) ? p.toLang : undefined,
          });
        }
      }
    ).then((fn) => unsubs.push(fn));

    void listen("hibi://start-speech-input", () => {
      void startVoiceInput();
    }).then((fn) => unsubs.push(fn));

    void listen<{ entry?: HistoryEntry }>("hibi://load-history-item", (p) => {
      const entry = p?.entry;
      if (!entry) return;
      const [src, trs, fav] = entry;
      setSourceText(src || "");
      setIsFav(Boolean(fav));
      if (trs?.[0]) {
        setServiceId(trs[0][0]);
        setFromLang(trs[0][1]);
        setToLang(trs[0][2]);
        setTranslatedText(trs[0][3] || "");
      }
    }).then((fn) => unsubs.push(fn));

    void listen<{ ch?: string }>("hibi://virtual-key-char", (p) => {
      const ch = p?.ch;
      if (!ch) return;
      setSourceText((prev) => {
        const next = prev + ch;
        scheduleInstantAndSpell(next);
        return next;
      });
    }).then((fn) => unsubs.push(fn));

    void listen<{ key?: string }>("hibi://virtual-key-special", (p) => {
      if (p?.key === "Backspace") {
        setSourceText((prev) => prev.slice(0, -1));
      }
    }).then((fn) => unsubs.push(fn));

    void listen<{ action?: string }>("hibi://hotkey", (p) => {
      if (p?.action === "listen_text") void speakPane("source", sourceText, fromLang);
      else if (p?.action === "listen_translation")
        void speakPane("translation", translatedText, toLang);
      else if (p?.action === "copy_translation" && translatedText) {
        void invoke("set_clipboard", { text: translatedText });
      }
    }).then((fn) => unsubs.push(fn));

    return () => {
      for (const fn of unsubs) fn();
    };
  }, [
    doTranslate,
    fromLang,
    fromLangs,
    options?.General?.AlwaysDetectLanguage,
    scheduleInstantAndSpell,
    sourceText,
    speakPane,
    startVoiceInput,
    toLang,
    toLangs,
    translatedText,
  ]);

  useEffect(() => {
    if (!pendingMainTranslate || compact) return;
    const { text, fromLang: nextFrom, toLang: nextTo, translation } = pendingMainTranslate;
    clearPendingMainTranslate();
    if (!text.trim()) return;
    setSourceText(text);
    const resolvedFrom =
      nextFrom && fromLangs.some((l) => l.id === nextFrom) ? nextFrom : fromLang;
    if (resolvedFrom !== fromLang) {
      setFromLang(resolvedFrom);
    }
    const resolvedTo =
      nextTo && toLangs.some((l) => l.id === nextTo) ? nextTo : toLang;
    if (resolvedTo !== toLang) {
      setToLang(resolvedTo);
    }
    if (translation) {
      setTranslatedText(translation);
    } else {
      void doTranslate(true, { text, from: resolvedFrom, to: resolvedTo });
    }
  }, [clearPendingMainTranslate, compact, doTranslate, fromLang, fromLangs, pendingMainTranslate, toLang, toLangs]);

  useEffect(() => {
    if (!pendingPluginOutput || compact) return;
    const { targetPane, text } = pendingPluginOutput;
    clearPendingPluginOutput();
    if (targetPane === "translation") {
      setTranslatedText(text);
    } else {
      setSourceText(text);
    }
  }, [clearPendingPluginOutput, compact, pendingPluginOutput]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "Enter") {
        e.preventDefault();
        void doTranslate(true);
      } else if (e.ctrlKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        clearAll();
      } else if (e.ctrlKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        swapDirections();
      } else if (e.ctrlKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        void speakPane("source", sourceText, fromLang);
      } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "s" && !compact) {
        e.preventDefault();
        setExtraOutputMode(extraOutputMode === "summarize" ? null : "summarize");
      } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "r" && !compact) {
        e.preventDefault();
        setExtraOutputMode(extraOutputMode === "rewrite" ? null : "rewrite");
      } else if (e.ctrlKey && e.key.toLowerCase() === "m" && !compact) {
        e.preventDefault();
        setComparisonMode(!comparisonMode);
      } else if (e.ctrlKey && e.key >= "1" && e.key <= "9") {
        const svc = translators[Number(e.key) - 1];
        if (svc) {
          e.preventDefault();
          setServiceId(svc.id);
          if (sourceText.trim()) void doTranslate(false, { svc: svc.id });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    clearAll,
    compact,
    comparisonMode,
    doTranslate,
    extraOutputMode,
    fromLang,
    setComparisonMode,
    setExtraOutputMode,
    sourceText,
    speakPane,
    swapDirections,
    translators,
  ]);

  const applyNav = (idx: number) => {
    const h = navHistory[idx];
    if (!h) return;
    setNavIdx(idx);
    setSourceText(h.src);
    setTranslatedText(h.tr);
    setBackText(h.backTr);
    setFromLang(h.from);
    setToLang(h.to);
    setServiceId(h.svcId);
  };

  const selectEngine = (svc: ServiceMeta) => {
    preRouteServiceIdRef.current = null;
    setServiceId(svc.id);
    if (options) {
      void saveOptions({
        ...options,
        General: { ...options.General, ActiveServices: [svc.id] },
      }).catch(() => {});
    }
    if (sourceText.trim()) void doTranslate(false, { svc: svc.id });
  };

  const detectedName = useMemo(() => {
    if (!lastResult || lastResult.source_language <= 1) return "";
    return boot?.languages.find((l) => l.id === lastResult.source_language)?.name ?? "";
  }, [boot?.languages, lastResult]);

  const activeService = useMemo(
    () => translators.find((s) => s.id === serviceId) ?? translators[0],
    [serviceId, translators]
  );

  const wordCount = useMemo(() => {
    const t = sourceText.trim();
    return t ? t.split(/\s+/).length : 0;
  }, [sourceText]);

  const copyTranslation = async () => {
    const clean = translatedText.trim();
    if (!clean) return;
    await invoke("set_clipboard", { text: translatedText }).catch(() => {});
    setCopied(true);
    showToast(t("ui_translate.traducao_copiada"), clean, "success");
    window.setTimeout(() => setCopied(false), 1600);
  };

  const handleSelectedSecondariesChange = useCallback(
    (nextIds: number[]) => {
      setCustomSecondaryIds(nextIds);
      try {
        window.localStorage.setItem(COMPARISON_PROVIDERS_STORAGE_KEY, JSON.stringify(nextIds));
      } catch {
        // Ignore storage quota errors
      }
      const nextDescriptors = toProviderDescriptors(
        resolveSecondariesForPrimary(serviceId, nextIds)
      );
      if (isComparisonActive && sourceText.trim() && nextDescriptors.length > 0) {
        void dispatchComparisonPreprocessed(sourceText, fromLang, toLang, nextDescriptors);
      } else {
        comparisonSupervisor.syncProviders(nextDescriptors);
      }
    },
    [
      comparisonSupervisor,
      dispatchComparisonPreprocessed,
      fromLang,
      isComparisonActive,
      resolveSecondariesForPrimary,
      serviceId,
      sourceText,
      toLang,
    ]
  );

  const handleHighlightDiffChange = useCallback((next: boolean) => {
    setHighlightDiff(next);
    try {
      window.localStorage.setItem(COMPARISON_DIFF_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const handleRerunComparison = useCallback(() => {
    if (!sourceText.trim() || activeSecondaryDescriptors.length === 0) return;
    void dispatchComparisonPreprocessed(
      sourceText,
      fromLang,
      toLang,
      activeSecondaryDescriptors
    );
  }, [
    activeSecondaryDescriptors,
    dispatchComparisonPreprocessed,
    fromLang,
    sourceText,
    toLang,
  ]);

  const handleCancelComparison = useCallback(() => {
    comparisonSupervisor.cancelInFlight();
  }, [comparisonSupervisor]);

  const handleRetryComparisonCard = useCallback(
    (targetServiceId: number) => {
      void comparisonSupervisor.retryProvider(targetServiceId);
    },
    [comparisonSupervisor]
  );

  const handlePromoteComparisonCard = useCallback(
    (card: ComparisonCardState) => {
      const clean = card.translation.trim();
      if (!clean) return;
      setErrorMsg(null);
      setTranslatedText(card.translation);
      setLastResult({
        service_id: card.serviceId,
        service_name: card.serviceName,
        translation: card.translation,
        source_language: card.detectedSourceLang || fromLang,
        target_language: toLang,
        data: card.data,
        service_link: card.serviceLink,
        error: null,
      });
      showToast(t("ui_translate.traducao_aplicada", { serviceName: card.serviceName }), clean, "success");
    },
    [fromLang, showToast, toLang]
  );

  const handleCopyComparisonCard = useCallback(
    async (card: ComparisonCardState) => {
      const clean = card.translation.trim();
      if (!clean) return;
      await invoke("set_clipboard", { text: card.translation }).catch(() => {});
      setCopiedComparisonId(card.serviceId);
      showToast(t("ui_translate.copiado_de", { serviceName: card.serviceName }), clean, "success");
      window.setTimeout(() => {
        setCopiedComparisonId((curr) => (curr === card.serviceId ? null : curr));
      }, 1600);
    },
    [showToast]
  );

  const handleSpeakComparisonCard = useCallback(
    async (card: ComparisonCardState) => {
      const clean = card.translation.trim();
      if (!clean) return;
      if (speakingComparisonId === card.serviceId) {
        await invoke("stop_tts").catch(() => {});
        setSpeakingComparisonId(null);
        return;
      }
      setSpeakingSlot(null);
      setSpeakingComparisonId(card.serviceId);
      try {
        const store = useHibiStore.getState();
        const langMeta = store.boot?.languages.find((l) => l.id === toLang);
        const resolvedVoice = resolveBestVoiceForLanguage(
          store.nativeVoices,
          langMeta?.code,
          store.voicePrefs
        );
        const played = await invoke<boolean>("listen_tts", {
          serviceId: card.serviceId,
          text: clean,
          langId: toLang,
          slower: false,
          voiceId: resolvedVoice?.id ?? null,
          rate: store.voicePrefs.rate,
          pitch: store.voicePrefs.pitch,
          volume: store.voicePrefs.volume,
          __ttsSlot: "translation",
        });
        if (!played) setSpeakingComparisonId(null);
      } catch (err) {
        setSpeakingComparisonId(null);
        showToast(
          t("ui_extra_output.falha_no_audio_tts"),
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [showToast, speakingComparisonId, toLang]
  );

  const handleApplyExtraOutput = useCallback(
    (target: TransformTarget, nextText: string, label: string) => {
      const clean = nextText.trim();
      if (!clean) return;
      if (target === "translation") {
        setErrorMsg(null);
        setTranslatedText(clean);
        showToast(t("ui_translate.aplicado_na_traducao", { label: label }), clean, "success");
      } else {
        setSourceText(clean);
        showToast(t("ui_translate.aplicado_no_original", { label: label }), clean, "success");
      }
    },
    [showToast]
  );

  const handleTranslateExtraOutput = useCallback(
    (nextSource: string) => {
      const clean = nextSource.trim();
      if (!clean) return;
      setSourceText(clean);
      void doTranslate(true, { text: clean });
    },
    [doTranslate]
  );

  const activeSourceLangName = useMemo(() => {
    if (detectedName) return detectedName;
    return boot?.languages.find((l) => l.id === fromLang)?.name ?? "Auto";
  }, [boot?.languages, detectedName, fromLang]);

  const activeTargetLangName = useMemo(
    () => boot?.languages.find((l) => l.id === toLang)?.name ?? "Portuguese",
    [boot?.languages, toLang]
  );

  const activePrimaryAiId = useMemo(() => {
    const match = llmTransformServices.find((s) => s.numericId === serviceId);
    return match ? match.id : null;
  }, [llmTransformServices, serviceId]);

  const effectiveConsensusEngineId = useMemo(() => {
    if (consensusEnginePref === "local") return "local";
    if (consensusEnginePref && llmTransformServices.some((s) => s.id === consensusEnginePref)) {
      return consensusEnginePref;
    }
    if (activePrimaryAiId && llmTransformServices.some((s) => s.id === activePrimaryAiId)) {
      return activePrimaryAiId;
    }
    if (llmTransformServices.length > 0) {
      return llmTransformServices[0].id;
    }
    return "local";
  }, [activePrimaryAiId, consensusEnginePref, llmTransformServices]);

  const primaryServiceMeta = useMemo(
    () => translators.find((s) => s.id === serviceId) ?? null,
    [serviceId, translators]
  );

  const resolvedBackTargetLangId = useMemo(() => {
    if (lastResult?.source_language && lastResult.source_language > 1) {
      return lastResult.source_language;
    }
    if (fromLang > 1) return fromLang;
    for (const card of comparisonSnapshot.cards) {
      if (card.status === "SUCCESS" && card.detectedSourceLang > 1) {
        return card.detectedSourceLang;
      }
    }
    return toLang === 17 ? 44 : 17;
  }, [comparisonSnapshot.cards, fromLang, lastResult?.source_language, toLang]);

  const resolvedBackTargetLangName = useMemo(() => {
    return (
      boot?.languages.find((l) => l.id === resolvedBackTargetLangId)?.name ?? activeSourceLangName
    );
  }, [activeSourceLangName, boot?.languages, resolvedBackTargetLangId]);

  const primaryBackFidelity = useMemo(() => {
    if (!backText.trim() || !sourceText.trim()) return null;
    return computeBackTranslationFidelity(sourceText, backText);
  }, [backText, sourceText]);

  const handleSelectConsensusEngineId = useCallback((nextId: string) => {
    setConsensusEnginePref(nextId);
    try {
      window.localStorage.setItem("hibi:comparison:consensus-engine:v1", nextId);
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const handleSynthesizeConsensus = useCallback(
    (candidates: ConsensusCandidate[], engineIdOverride?: string) => {
      if (!sourceText.trim() || candidates.length < 2) return;
      const chosenEngineId = engineIdOverride ?? effectiveConsensusEngineId;
      void comparisonSupervisor.synthesizeConsensus({
        sourceText,
        sourceLangName: activeSourceLangName,
        targetLangName: activeTargetLangName,
        candidates,
        executor: async (req, signal) => {
          try {
            return await invoke<ComparisonConsensusResponse>("consensus_synthesize", {
              sourceText: req.sourceText,
              sourceLangName: req.sourceLangName,
              targetLangName: req.targetLangName,
              candidates: req.candidates,
              aiServiceId: chosenEngineId,
              signal,
            });
          } catch (err) {
            if (signal.aborted) throw err;
            if (chosenEngineId === "local") {
              const mbr = synthesizeLocalMbrConsensus(req.candidates);
              return {
                text: mbr.text,
                engineLabel: t("ui_translate.consensus_local_mbr_label"),
                isAi: false,
                method: mbr.method,
                contributors: mbr.contributors,
                agreementPercent: mbr.agreementPercent,
              };
            }
            throw err;
          }
        },
      });
    },
    [
      activeSourceLangName,
      activeTargetLangName,
      comparisonSupervisor,
      effectiveConsensusEngineId,
      sourceText,
      t,
    ]
  );

  const handleDismissConsensus = useCallback(() => {
    comparisonSupervisor.clearConsensus();
  }, [comparisonSupervisor]);

  const handlePromoteConsensus = useCallback(
    (text: string, label: string) => {
      const clean = text.trim();
      if (!clean) return;
      setErrorMsg(null);
      setTranslatedText(clean);
      setLastResult({
        service_id: serviceId,
        service_name: label,
        translation: clean,
        source_language: resolvedBackTargetLangId,
        target_language: toLang,
        data: label,
        service_link: "",
        error: null,
      });
      showToast(t("ui_translate.traducao_aplicada", { serviceName: label }), clean, "success");
    },
    [resolvedBackTargetLangId, serviceId, showToast, t, toLang]
  );

  const handleCopyComparisonText = useCallback(
    async (text: string, label: string) => {
      const clean = text.trim();
      if (!clean) return;
      await invoke("set_clipboard", { text: clean }).catch(() => {});
      showToast(t("ui_translate.copiado_de", { serviceName: label }), clean, "success");
    },
    [showToast, t]
  );

  const handleSpeakConsensus = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      if (speakingConsensus) {
        await invoke("stop_tts").catch(() => {});
        setSpeakingConsensus(false);
        return;
      }
      setSpeakingSlot(null);
      setSpeakingComparisonId(null);
      setSpeakingConsensus(true);
      try {
        const store = useHibiStore.getState();
        const langMeta = store.boot?.languages.find((l) => l.id === toLang);
        const resolvedVoice = resolveBestVoiceForLanguage(
          store.nativeVoices,
          langMeta?.code,
          store.voicePrefs
        );
        const played = await invoke<boolean>("listen_tts", {
          serviceId,
          text: clean,
          langId: toLang,
          slower: false,
          voiceId: resolvedVoice?.id ?? null,
          rate: store.voicePrefs.rate,
          pitch: store.voicePrefs.pitch,
          volume: store.voicePrefs.volume,
          __ttsSlot: "translation",
        });
        if (!played) setSpeakingConsensus(false);
      } catch (err) {
        setSpeakingConsensus(false);
        showToast(
          t("ui_extra_output.falha_no_audio_tts"),
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [serviceId, showToast, speakingConsensus, t, toLang]
  );

  const handleBackTranslateCard = useCallback(
    (card: ComparisonCardState) => {
      const targetKey = `card:${card.serviceId}`;
      const existing = comparisonSupervisor.getSnapshot().backTranslations[targetKey];
      if (existing && existing.status === "SUCCESS") {
        comparisonSupervisor.dismissBackTranslation(targetKey);
        return;
      }
      const reverseTargetLang =
        card.detectedSourceLang > 1 ? card.detectedSourceLang : resolvedBackTargetLangId;
      void comparisonSupervisor.runBackTranslation({
        targetKey,
        serviceId: card.serviceId,
        serviceName: card.serviceName,
        translatedText: card.translation,
        originalSourceText: sourceText,
        fromLang: toLang,
        toLang: reverseTargetLang,
      });
    },
    [comparisonSupervisor, resolvedBackTargetLangId, sourceText, toLang]
  );

  const handleBackTranslateConsensus = useCallback(() => {
    const snap = comparisonSupervisor.getSnapshot();
    const consensusText = snap.consensus.text.trim();
    if (!consensusText) return;
    const existing = snap.backTranslations["consensus"];
    if (existing && existing.status === "SUCCESS") {
      comparisonSupervisor.dismissBackTranslation("consensus");
      return;
    }
    void comparisonSupervisor.runBackTranslation({
      targetKey: "consensus",
      serviceId,
      serviceName: primaryServiceMeta?.name ?? "Translator",
      translatedText: consensusText,
      originalSourceText: sourceText,
      fromLang: toLang,
      toLang: resolvedBackTargetLangId,
    });
  }, [
    comparisonSupervisor,
    primaryServiceMeta?.name,
    resolvedBackTargetLangId,
    serviceId,
    sourceText,
    toLang,
  ]);

  const handleDismissBackTranslation = useCallback(
    (targetKey: string) => {
      comparisonSupervisor.dismissBackTranslation(targetKey);
    },
    [comparisonSupervisor]
  );

  const runPrimaryBackTranslationNow = useCallback(
    async (textToReverse?: string) => {
      const candidate = (textToReverse ?? translatedText).trim();
      if (!candidate) return;
      setPrimaryBackLoading(true);
      try {
        const backRes = await invoke<TranslationOutput>("translate_text", {
          serviceId,
          text: candidate,
          fromLang: toLang,
          toLang: resolvedBackTargetLangId,
        }).catch(() => null);
        if (backRes?.translation) {
          setBackText(backRes.translation);
        }
      } finally {
        setPrimaryBackLoading(false);
      }
    },
    [resolvedBackTargetLangId, serviceId, toLang, translatedText]
  );

  const toggleFavorite = async () => {
    const clean = sourceText.trim();
    if (!clean) return;
    const nextFav = !isFav;
    setIsFav(nextFav);
    await invoke("toggle_history_favorite", { source: clean, favorite: nextFav }).catch(() => {});
    showToast(nextFav ? t("ui_translate.adicionado_aos_favoritos") : t("ui_translate.removido_dos_favoritos"));
  };

  const saveBackTranslationToggle = async () => {
    if (!options) return;
    const nextEnabled = !options.General.BackTranslation;
    await saveOptions({
      ...options,
      General: { ...options.General, BackTranslation: nextEnabled },
    });
    if (nextEnabled && translatedText.trim()) {
      void runPrimaryBackTranslationNow(translatedText);
    }
  };

  const addPair = async () => {
    if (!options || fromLang <= 1 || fromLang === toLang) return;
    const exists = options.LanguagePairs.some((p) => p[0] === fromLang && p[1] === toLang);
    if (exists) return;
    await saveOptions({
      ...options,
      LanguagePairs: [...options.LanguagePairs, [fromLang, toLang]],
    });
    showToast(t("ui_translate.par_de_idiomas_salvo"));
  };

  const handleSourcePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith("image/")) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          void recognizeImageFile(file);
          return;
        }
      }
    }
  };

  const activeOverridesSummary = useMemo(() => {
    const parts: string[] = [];
    if (activeOcrAi) parts.push(`OCR: ${activeOcrAi.name}`);
    if (activeSttAi) parts.push(`STT: ${activeSttAi.name}`);
    if (activeTtsAi) parts.push(`TTS: ${activeTtsAi.name}`);
    return parts.join(" · ");
  }, [activeOcrAi, activeSttAi, activeTtsAi]);

  const actionablePlugins = useMemo(
    () =>
      installedPlugins.filter(
        (p) =>
          p.enabled &&
          (p.grantedPermissions.includes("text.transform") ||
            p.grantedPermissions.includes("command.register"))
      ),
    [installedPlugins]
  );

  const handleRunPluginOnSource = useCallback(
    async (pluginId: string, commandId?: string) => {
      const plugin = installedPlugins.find((p) => p.id === pluginId);
      setPluginsMenuOpen(false);

      if (
        commandId &&
        plugin &&
        plugin.grantedPermissions.includes("command.register") &&
        plugin.manifest.contributes?.commands?.some((c) => c.id === commandId)
      ) {
        setRunningPluginId(pluginId);
        try {
          await executePluginCommand(pluginId, commandId);
        } finally {
          setRunningPluginId(null);
        }
        return;
      }

      if (!sourceText.trim() && !translatedText.trim()) {
        showToast(t("ui_translate.digite_ou_cole_algum_texto_antes_de_execut"), undefined, "info");
        return;
      }
      setRunningPluginId(pluginId);
      try {
        const fromCode = boot?.languages.find((l) => l.id === fromLang)?.code ?? "auto";
        const toCode = boot?.languages.find((l) => l.id === toLang)?.code ?? "en";
        const res = await runInstalledPlugin(pluginId, {
          action: "transform",
          text: sourceText || translatedText,
          translatedText,
          sourceLang: fromCode,
          targetLang: toCode,
        });
        if (!res.ok) {
          showToast(t("ui_translate.plugin_bloqueado_ou_falhou"), res.error ?? t("ui_translate.erro_no_sandbox"), "error");
          return;
        }
        const canTransform = plugin?.grantedPermissions.includes("text.transform") ?? false;
        if (canTransform && typeof res.outputText === "string" && res.outputText.length > 0) {
          if (sourceText.trim()) {
            setSourceText(res.outputText);
          } else {
            setTranslatedText(res.outputText);
          }
        }
        const pluginEmittedToast =
          res.toasts.length > 0 && (plugin?.grantedPermissions.includes("ui.toast") ?? false);
        if (!pluginEmittedToast) {
          showToast(
            t("ui_translate.plugin_executado_no_sandbox"),
            res.summary ?? t("ui_translate.concluido_em_ms", { ms: res.elapsedMs }),
            "success"
          );
        }
      } finally {
        setRunningPluginId(null);
      }
    },
    [
      boot?.languages,
      executePluginCommand,
      fromLang,
      installedPlugins,
      runInstalledPlugin,
      showToast,
      sourceText,
      t,
      toLang,
      translatedText,
    ]
  );

  const showEmptyMascot = !translatedText.trim() && !errorMsg;

  const activeLayoutProfileName = useMemo(() => {
    const all = [...BUILT_IN_LAYOUT_PROFILES, ...customLayoutProfiles];
    const match = all.find((p) => p.id === activeLayoutProfileId);
    return match ? getLocalizedLayoutProfileName(match) : t("ui_translate.personalizado");
  }, [activeLayoutProfileId, customLayoutProfiles, t]);

  const sourceLangCode = useMemo(
    () => boot?.languages.find((l) => l.id === fromLang)?.code ?? "auto",
    [boot?.languages, fromLang]
  );
  const targetLangCode = useMemo(
    () => boot?.languages.find((l) => l.id === toLang)?.code ?? "auto",
    [boot?.languages, toLang]
  );

  const mascotPairLabel = useMemo(
    () => formatLanguagePairGlyphs(sourceLangCode, targetLangCode).compactLabel,
    [sourceLangCode, targetLangCode]
  );

  const mascotMood = useMemo(
    () =>
      resolveTranslatorMascotMood({
        hasSourceText: sourceText.trim().length > 0,
        hasTranslatedText: translatedText.trim().length > 0,
        isTranslating: busy,
        isOcrScanning: ocrStatus,
        isListening: recording || transcribing,
        isSpeaking: speakingSlot !== null,
        hasError: Boolean(errorMsg),
        isCelebrating: copied,
        isSleeping: mascotSleeping,
      }),
    [
      busy,
      copied,
      errorMsg,
      mascotSleeping,
      ocrStatus,
      recording,
      sourceText,
      speakingSlot,
      transcribing,
      translatedText,
    ]
  );

  // Idle sleep cycle: Hibi softly dozes off after 25s of inactivity and wakes on typing/interaction
  useEffect(() => {
    setMascotSleeping(false);
    if (
      sourceText.trim().length > 0 ||
      translatedText.trim().length > 0 ||
      busy ||
      ocrStatus ||
      recording ||
      transcribing ||
      errorMsg
    ) {
      return;
    }
    const id = window.setTimeout(() => {
      setMascotSleeping(true);
    }, MASCOT_IDLE_SLEEP_MS);
    return () => window.clearTimeout(id);
  }, [
    busy,
    errorMsg,
    mascotPetCount,
    ocrStatus,
    recording,
    sourceText,
    transcribing,
    translatedText,
  ]);

  useEffect(() => {
    return () => {
      if (mascotBubbleTimerRef.current !== null) {
        window.clearTimeout(mascotBubbleTimerRef.current);
      }
    };
  }, []);

  const handleMascotPet = useCallback(
    (nextCombo: number) => {
      setMascotSleeping(false);
      setMascotPetCount(nextCombo);
      const line = getMascotSpeechLine("celebrate", nextCombo, mascotPairLabel);
      setMascotBubbleText(line);
      if (mascotBubbleTimerRef.current !== null) {
        window.clearTimeout(mascotBubbleTimerRef.current);
      }
      mascotBubbleTimerRef.current = window.setTimeout(() => {
        setMascotBubbleText(null);
      }, 2400);
    },
    [mascotPairLabel]
  );

  const handleTrySamplePhrase = useCallback(() => {
    setMascotSleeping(false);
    const sample = MASCOT_SAMPLE_PHRASES[mascotSampleIdxRef.current % MASCOT_SAMPLE_PHRASES.length];
    mascotSampleIdxRef.current += 1;
    setSourceText(sample.text);
    setErrorMsg(null);
    void doTranslate(false, { text: sample.text });
  }, [doTranslate]);

  useEffect(() => {
    if (compact) return;
    setActiveTranslatorContext({
      sourceText,
      translatedText,
      fromLang,
      toLang,
      sourceLangCode,
      targetLangCode,
    });
  }, [
    compact,
    fromLang,
    setActiveTranslatorContext,
    sourceLangCode,
    sourceText,
    targetLangCode,
    toLang,
    translatedText,
  ]);
  const sourcePaneDir = useMemo(
    () => resolveTranslationPaneDirection(sourceLangCode, sourceText),
    [sourceLangCode, sourceText]
  );
  const targetPaneDir = useMemo(
    () => resolveTranslationPaneDirection(targetLangCode, translatedText),
    [targetLangCode, translatedText]
  );
  const backPaneDir = useMemo(
    () => resolveTranslationPaneDirection(sourceLangCode, backText),
    [sourceLangCode, backText]
  );
  const pairArrow = isRtl ? "←" : "→";

  const effectiveOrientation: PaneOrientation = compact ? "side-by-side" : layoutConfig.orientation;
  const effectiveSplitRatio: SplitRatio = compact ? "50-50" : layoutConfig.splitRatio;
  const showToolbar = compact || layoutConfig.toolbarVisible;
  const showServiceSelector =
    options?.General?.ShowServicesPane !== false &&
    translators.length > 0 &&
    (compact || layoutConfig.serviceSelectorVisible);
  const servicePosition = compact ? "bottom" : layoutConfig.serviceSelectorPosition;
  const serviceStyle = compact ? "dock" : layoutConfig.serviceSelectorStyle;
  const compactHeaders = !compact && layoutConfig.compactPaneHeaders;
  const showKeyboardHints = compact || layoutConfig.showKeyboardHints;
  const showStatusBar = !compact && layoutConfig.statusBarVisible;

  const serviceSelectorNode = showServiceSelector ? (
    <ServiceDockBar
      id="ctrl-5235912"
      services={translators}
      activeServiceId={serviceId}
      onSelect={selectEngine}
      onManageServices={() => openSettingsAt(2)}
      maxPrimary={5}
      showShortcuts={showKeyboardHints}
      styleVariant={serviceStyle}
      position={servicePosition}
      overflowHeading={t("ui_services.outros_motores")}
      moreAriaSubject={t("ui_translate.tradutores_subject")}
      manageLabel={t("ui_services.gerenciar_e_reordenar_servicos")}
    />
  ) : null;

  return (
    <div className="@container flex h-full flex-col px-2.5 pt-2.5 pb-2.5 @[520px]:px-5 @[520px]:pt-3.5 @[520px]:pb-3">
      {/* Integrated Responsive Header (toggleable via Layout Profile / Toolbar visibility) */}
      {showToolbar ? (
      <div
        data-testid="translate-toolbar"
        className="grid grid-cols-[auto_1fr_auto] items-center gap-x-1.5 gap-y-2 pb-2.5 @[520px]:flex @[520px]:flex-nowrap @[520px]:justify-between @[520px]:gap-2"
      >
        {!compact ? (
          <div className="col-start-1 row-start-2 flex items-center gap-0.5 @[520px]:order-1 @[520px]:pe-0.5">
            <Button
              size="icon"
              variant="ghost"
              disabled={navIdx <= 0}
              onClick={() => applyNav(navIdx - 1)}
              title={t("translate.prev_translation")}
              aria-label={t("translate.prev_translation")}
            >
              <ArrowLeft className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              disabled={navIdx >= navHistory.length - 1}
              onClick={() => applyNav(navIdx + 1)}
              title={t("translate.next_translation")}
              aria-label={t("translate.next_translation")}
            >
              <ArrowRight className="h-3.5 w-3.5 rtl:scale-x-[-1]" />
            </Button>
          </div>
        ) : null}

        {/* Language Pair Strip */}
        <div className="col-span-3 row-start-1 flex min-w-0 items-center gap-1.5 @[520px]:order-2 @[520px]:flex-1">
          <Select
            aria-label={t("translate.source_lang_aria")}
            value={String(fromLang)}
            onValueChange={(v) => {
              const id = Number(v);
              setFromLang(id);
              if (options) {
                void saveOptions({
                  ...options,
                  General: { ...options.General, LanguageFrom: id },
                }).catch(() => {});
              }
              if (sourceText.trim()) void doTranslate(true, { from: id });
            }}
            options={fromLangs.map((l) => ({ value: String(l.id), label: l.name }))}
            className="min-w-0 flex-1 @[520px]:max-w-[175px]"
          />

          <button
            type="button"
            onClick={swapDirections}
            title={t("ui_translate.ctrl_i", { v1: t("translate.swap_languages") })}
            aria-label={t("translate.swap_languages")}
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent-pill-border)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>

          <Select
            aria-label={t("translate.target_lang_aria")}
            value={String(toLang)}
            onValueChange={(v) => {
              const id = Number(v);
              setToLang(id);
              if (options) {
                void saveOptions({
                  ...options,
                  General: { ...options.General, LanguageTo: id },
                }).catch(() => {});
              }
              if (sourceText.trim()) void doTranslate(true, { to: id });
            }}
            options={toLangs.map((l) => ({ value: String(l.id), label: l.name }))}
            className="min-w-0 flex-1 @[520px]:max-w-[175px]"
          />
        </div>

        {/* Saved Pairs Trigger */}
        <div className="col-start-2 row-start-2 justify-self-start @[520px]:order-3">
          <Popover
            open={pairsOpen}
            onOpenChange={setPairsOpen}
            trigger={
              <Button
                size="icon"
                variant="ghost"
                title={t("translate.language_pairs")}
                aria-label={t("translate.language_pairs")}
              >
                <Star className="h-3.5 w-3.5" />
              </Button>
            }
            className="w-60"
          >
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span>{t("ui_translate.pares_salvos")}</span>
                <button
                  type="button"
                  onClick={() => void addPair()}
                  className="inline-flex items-center gap-1 text-[10px] text-[var(--hibi-accent-text)] hover:underline"
                >
                  <Plus className="h-3 w-3" /> {t("ui_translate.salvar_atual")} </button>
              </div>
              {(options?.LanguagePairs ?? []).length === 0 ? (
                <div className="py-2 text-[11px] text-[var(--hibi-text-muted)]">
                  {t("ui_translate.nenhum_par_salvo_ainda")} </div>
              ) : (
                <div className="hibi-scroll max-h-40 space-y-1">
                  {options?.LanguagePairs.map(([f, t], i) => {
                    const fn = boot?.languages.find((l) => l.id === f)?.name ?? f;
                    const tn = boot?.languages.find((l) => l.id === t)?.name ?? t;
                    return (
                      <button
                        key={`${f}-${t}-${i}`}
                        type="button"
                        onClick={() => {
                          setPairsOpen(false);
                          setFromLang(f);
                          setToLang(t);
                          if (options) {
                            void saveOptions({
                              ...options,
                              General: { ...options.General, LanguageFrom: f, LanguageTo: t },
                            }).catch(() => {});
                          }
                          void doTranslate(true, { from: f, to: t });
                        }}
                        className="flex w-full items-center justify-between rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2 py-1 text-start text-[11px] hover:bg-[var(--hibi-accent-pill-bg)]"
                      >
                        <span>
                          {fn} {pairArrow} {tn}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="border-t border-[var(--hibi-border)] pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setFromLang(1);
                    setToLang(17);
                    setPairsOpen(false);
                    if (options) {
                      void saveOptions({
                        ...options,
                        General: { ...options.General, LanguageFrom: 1, LanguageTo: 17 },
                      }).catch(() => {});
                    }
                  }}
                  className="w-full rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2 py-1 text-start text-[11px] text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-accent-pill-bg)] hover:text-[var(--hibi-text)]"
                >
                  {t("ui_translate.resetar_para_auto")} {pairArrow} {t("ui_translate.ingles")} </button>
              </div>
            </div>
          </Popover>
        </div>

        {/* Action Buttons */}
        <div className="col-start-3 row-start-2 flex items-center gap-1.5 justify-self-end @[520px]:order-4 @[520px]:ms-auto">
          <input
            ref={imageFileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void recognizeImageFile(f);
              e.currentTarget.value = "";
            }}
          />
          <Button
            size="icon"
            variant="ghost"
            disabled={ocrStatus}
            onClick={() => imageFileInputRef.current?.click()}
            title={
              activeOcrAi
                ? `${t("translate.image_ocr_tooltip")} (${activeOcrAi.name})`
                : t("translate.image_ocr_tooltip")
            }
            aria-label={t("translate.image_ocr_tooltip")}
          >
            {ocrStatus ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ImagePlus className="h-3.5 w-3.5" />
            )}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void invoke("open_screen_capture")}
            title={
              activeOcrAi
                ? t("ui_translate.captura_de_tela_ocr", { name: activeOcrAi.name })
                : t("ui_translate.captura_de_tela_ocr_nativo")
            }
            className="rounded-full px-3"
          >
            <ScanText className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
            <span>OCR</span>
          </Button>
          {!compact ? (
            <Button
              size="sm"
              variant={isExtraOutputActive ? "accentSoft" : "secondary"}
              aria-pressed={isExtraOutputActive}
              onClick={() => setExtraOutputMode(isExtraOutputActive ? null : "summarize")}
              title={t("ui_translate.resumir_e_reescrever_texto_ou_traducao_ctr")}
              data-testid="toggle-extra-output"
              className="rounded-full px-3 whitespace-nowrap"
            >
              <Wand2 className="h-3.5 w-3.5" />
              <span className="hidden @[860px]:inline">{t("translate.summarize_rewrite")}</span>
              <span className="@[860px]:hidden">{t("translate.summarize_rewrite")}</span>
            </Button>
          ) : null}
          {!compact ? (
            <Button
              size="sm"
              variant={comparisonMode ? "accentSoft" : "secondary"}
              aria-pressed={comparisonMode}
              onClick={() => setComparisonMode(!comparisonMode)}
              title={t("ui_translate.comparacao_paralela_de_provedores_ctrl_m")}
              data-testid="toggle-comparison-mode"
              className="rounded-full px-3 whitespace-nowrap"
            >
              <Columns3 className="h-3.5 w-3.5" />
              <span>{t("translate.compare_mode")}</span>
            </Button>
          ) : null}
          {!compact ? (
            <Popover
              open={pluginsMenuOpen}
              onOpenChange={setPluginsMenuOpen}
              trigger={
                <Button
                  size="sm"
                  variant={actionablePlugins.length > 0 ? "secondary" : "ghost"}
                  disabled={runningPluginId !== null || runningPluginCommandKey !== null}
                  title={t("ui_translate.executar_plugins_sandbox")}
                  data-testid="translate-plugins-trigger"
                  className="rounded-full px-3 whitespace-nowrap"
                >
                  {runningPluginId || runningPluginCommandKey ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Puzzle className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
                  )}
                  <span className="hidden @[940px]:inline">
                    {t("translate.plugins_action")}
                    {actionablePlugins.length > 0 ? ` (${actionablePlugins.length})` : ""}
                  </span>
                </Button>
              }
              className="w-72"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--hibi-text)]">
                  <span>{t("ui_translate.plugins_no_tradutor")}</span>
                  <span className="font-mono text-[10px] text-[var(--hibi-text-muted)]">
                    Sandbox Worker
                  </span>
                </div>
                {actionablePlugins.length === 0 ? (
                  <p className="py-1 text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
                    {t("ui_translate.nenhum_plugin_ativo_instalado_instale_exte")} </p>
                ) : (
                  <div className="hibi-scroll max-h-52 space-y-1">
                    {actionablePlugins.map((plugin) => {
                      const firstCmd = plugin.manifest.contributes?.commands?.[0];
                      const localized = getLocalizedPluginMeta(plugin.manifest, t);
                      return (
                        <button
                          key={plugin.id}
                          type="button"
                          onClick={() => void handleRunPluginOnSource(plugin.id, firstCmd?.id)}
                          data-testid={`translate-run-plugin-${plugin.id}`}
                          className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-start transition-colors hover:bg-[var(--hibi-accent-pill-bg)]"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--hibi-text)]">
                            <span className="truncate">{localized.name}</span>
                            <span className="shrink-0 font-mono text-[9.5px] text-[var(--hibi-text-muted)]">
                              {plugin.trustTier === "verified" ? t("ui_translate.oficial") : t("ai_editor.badge_local")}
                            </span>
                          </div>
                          <span className="truncate text-[10.5px] text-[var(--hibi-text-muted)]">
                            {firstCmd?.title ?? localized.description}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="border-t border-[var(--hibi-border)] pt-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPluginsMenuOpen(false);
                      setActiveTab("plugins");
                    }}
                    className="w-full cursor-pointer rounded-md px-2 py-1 text-start text-[11px] font-medium text-[var(--hibi-accent-text)] hover:bg-[var(--hibi-accent-pill-bg)]"
                  >
                    {t("ui_translate.abrir_loja_oficial_gerenciador_de_plugins")} {pairArrow}
                  </button>
                </div>
              </div>
            </Popover>
          ) : null}
          {busy || (isComparisonActive && comparisonSnapshot.running) ? (
            <Button
              size="sm"
              variant="secondary"
              data-testid="translate-cancel-btn"
              onClick={() => {
                translateSeqRef.current++;
                if (primaryAbortRef.current) {
                  primaryAbortRef.current.abort();
                  primaryAbortRef.current = null;
                }
                setBusy(false);
                setIsStreaming(false);
                comparisonSupervisor.cancelInFlight();
              }}
              className="rounded-full px-3.5"
            >
              <Square className="h-3 w-3" />
              <span>{t("common.cancel")}</span>
            </Button>
          ) : (
            <Button
              id="ctrl-1004"
              size="sm"
              variant="primary"
              onClick={() => void doTranslate(true)}
              className="rounded-full px-4"
            >
              <Languages className="h-3.5 w-3.5" />
              <span>{t("translate.translate_action")}</span>
            </Button>
          )}
          {!compact ? <LayoutQuickMenu /> : null}
        </div>
      </div>
      ) : (
        <div
          data-testid="toolbar-hidden-bar"
          className="flex items-center justify-between gap-2 pb-1.5 text-[11px] text-[var(--hibi-text-muted)]"
        >
          <span className="truncate font-medium">
            {activeSourceLangName} {pairArrow} {activeTargetLangName}
            <span className="mx-1.5 opacity-45">·</span>
            <span className="opacity-80">{activeService?.name ?? t("ui_translate.translator_fallback")}</span>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="restore-toolbar-btn"
              onClick={toggleToolbarVisible}
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2.5 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-text)] transition-colors hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)]"
            >
              <Eye className="h-3.5 w-3.5 text-[var(--hibi-accent-text)]" />
              <span>{t("ui_translate.mostrar_barra")}</span>
            </button>
            <LayoutQuickMenu compactLabel />
          </div>
        </div>
      )}

      {/* Top Service Selector (when position === "top") */}
      {servicePosition === "top" ? serviceSelectorNode : null}

      {/* Unified Solid Translation Canvas */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        {busy || ocrStatus || transcribing || (isComparisonActive && comparisonSnapshot.running) ? (
          <div className="h-0.5 w-full shrink-0 animate-pulse bg-[var(--hibi-accent)]" />
        ) : null}

        <div
          data-testid="translate-split-grid"
          data-layout-orientation={effectiveOrientation}
          data-layout-ratio={effectiveSplitRatio}
          className={`grid min-h-0 ${getResponsiveSplitGridClass(
            effectiveOrientation,
            effectiveSplitRatio
          )} ${
            isComparisonActive || isExtraOutputActive
              ? "min-h-[180px] shrink-0 basis-[48%]"
              : "flex-1"
          }`}
        >
          {/* Left / Top Half: Source */}
          <section className="group relative flex min-h-0 flex-col overflow-hidden">
            <div
              className={`relative z-10 flex items-center justify-between ${
                compactHeaders
                  ? "px-3.5 pt-1.5 pb-0.5"
                  : "px-4 pt-2.5 pb-1 @[520px]:px-5 @[520px]:pt-3.5"
              }`}
            >
              <div className="flex items-center gap-2 text-[11px] text-[var(--hibi-text-muted)]">
                <span className="font-medium tracking-wide text-[var(--hibi-text-muted)]">
                  {t("translate.source_label")}
                </span>
                {detectedName ? (
                  <span className="text-[11px] text-[var(--hibi-accent-text)]">
                    {t("ui_translate.detectado")} {detectedName}
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={toggleFavorite}
                  title={t("translate.favorite")}
                  aria-label={t("translate.favorite")}
                >
                  <Star
                    className={`h-3.5 w-3.5 ${isFav ? "fill-amber-400 text-amber-400" : ""}`}
                  />
                </Button>

                <Button
                  size="icon"
                  variant={recording ? "accentSoft" : "ghost"}
                  disabled={transcribing}
                  onClick={() => void startVoiceInput()}
                  title={
                    recording
                      ? t("common.stop")
                      : activeSttAi
                        ? `${t("translate.voice_input")} (${activeSttAi.name})`
                        : t("translate.voice_input")
                  }
                  aria-label={recording ? t("common.stop") : t("translate.voice_input")}
                >
                  {transcribing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Mic
                      className={`h-3.5 w-3.5 ${recording ? "animate-pulse text-rose-400" : ""}`}
                    />
                  )}
                </Button>

                <Button
                  size="icon"
                  variant={speakingSlot === "source" ? "accentSoft" : "ghost"}
                  disabled={!sourceText.trim()}
                  onClick={() => void speakPane("source", sourceText, fromLang)}
                  title={
                    activeTtsAi
                      ? `${t("translate.listen_source")} (${activeTtsAi.name})`
                      : t("ui_translate.ctrl_e", { v1: t("translate.listen_source") })
                  }
                  aria-label={t("translate.listen_source")}
                >
                  {speakingSlot === "source" ? (
                    <VolumeX className="h-3.5 w-3.5" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5" />
                  )}
                </Button>

                <Button
                  size="icon"
                  variant={singleWordLookup.config.enabled ? "accentSoft" : "ghost"}
                  onClick={toggleSingleWordAutoLookup}
                  title={t("translate.auto_lookup")}
                  aria-label={t("translate.auto_lookup")}
                  aria-pressed={singleWordLookup.config.enabled}
                  data-testid="toggle-auto-lookup"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                </Button>

                <Button
                  size="icon"
                  variant={spellcheckEnabled ? "accentSoft" : "ghost"}
                  onClick={toggleSpellChecking}
                  title={`${t("translate.spellcheck_live")} (${spellMeta.engine})`}
                  aria-label={t("translate.spellcheck_live")}
                  aria-pressed={spellcheckEnabled}
                  data-testid="toggle-spellcheck"
                >
                  <SpellCheck2 className="h-3.5 w-3.5" />
                </Button>

                <Button
                  size="icon"
                  variant="ghost"
                  onClick={clearAll}
                  title={t("ui_translate.ctrl_n", { v1: t("translate.clear_text") })}
                  aria-label={t("translate.clear_text")}
                >
                  <Eraser className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            {recording || transcribing ? (
              <div className="mx-4 mt-1 flex items-center justify-between gap-2 rounded-xl border border-rose-400/35 bg-rose-500/12 px-3 py-1.5 text-xs @[520px]:mx-5">
                <div className="flex items-center gap-2 text-[var(--hibi-text)]">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-rose-400" />
                  <span className="tabular-nums">
                    {transcribing
                      ? t("ui_translate.transcrevendo_audio", { v1: activeSttAi?.name ?? "STT" })
                      : t("ui_translate.gravando_microfone", { v1: formatSeconds(recordingSeconds) })}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {recording ? (
                    <button
                      type="button"
                      onClick={() => void startVoiceInput()}
                      className="cursor-pointer rounded-md bg-rose-500/25 px-2 py-0.5 text-[11px] font-semibold text-[var(--hibi-text)] hover:bg-rose-500/35"
                    >
                      {t("ui_translate.transcrever")} </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={cancelVoiceInput}
                    className="cursor-pointer rounded-md px-2 py-0.5 text-[11px] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  >
                    {t("common.cancel")} </button>
                </div>
              </div>
            ) : null}

            <SpellcheckTextarea
              ref={sourceInputRef}
              id="ctrl-1000"
              dir={sourcePaneDir}
              value={sourceText}
              enabled={spellcheckEnabled}
              matches={spellMatches}
              engineLabel={spellMeta.engine}
              languageLabel={spellMeta.language}
              onPaste={(e) => void handleSourcePaste(e)}
              onChange={handleSourceTextChange}
              onApplySuggestion={handleApplySpellSuggestion}
              onAddToDictionary={handleAddSpellWordToDictionary}
              onIgnoreWord={handleIgnoreSpellWord}
              onCopySelection={(txt) => {
                void invoke("set_clipboard", { text: txt }).catch(() => {});
              }}
              placeholder={t("translate.source_input_placeholder")}
            />

            <div className="relative z-10 flex items-center justify-between gap-2 border-t border-[var(--hibi-border)]/70 px-4 py-1.5 text-[11px] text-[var(--hibi-text-muted)] @[520px]:px-5 @[520px]:py-2">
              <div className="flex min-w-0 items-center gap-1.5 truncate tabular-nums">
                <span dir="auto" className="hibi-bidi-isolate opacity-75">
                  {t("translate.status_counts", { chars: sourceText.length, words: wordCount })}
                </span>
                {spellcheckEnabled && spellMatches.length > 0 ? (
                  <>
                    <span aria-hidden="true" className="opacity-50">
                      ·
                    </span>
                    <button
                      type="button"
                      dir="auto"
                      data-testid="spell-error-count"
                      onClick={() => sourceInputRef.current?.openSuggestionsForIndex(0)}
                      title={t("ui_translate.clique_ou_clique_com_o_botao_direito_sobre")}
                      className="hibi-bidi-isolate cursor-pointer truncate font-medium text-[var(--hibi-danger)] hover:underline"
                    >
                      {spellMatches.length === 1
                        ? t("ui_translate.1_erro_ortografico")
                        : t("ui_translate.erros_ortograficos", { v1: spellMatches.length })}
                    </button>
                  </>
                ) : spellcheckEnabled && spellMeta.checking ? (
                  <>
                    <span aria-hidden="true" className="opacity-50">
                      ·
                    </span>
                    <span className="opacity-70">{t("services_mgr.checking_health")}</span>
                  </>
                ) : null}
              </div>
              {showKeyboardHints ? (
                <span
                  dir="ltr"
                  className="hidden shrink-0 items-center gap-1 opacity-70 @[380px]:inline-flex"
                >
                  <Keycap className="px-1.5 py-0.5 text-[10px]">Ctrl</Keycap>
                  <span>+</span>
                  <Keycap className="px-1.5 py-0.5 text-[10px]">Enter</Keycap>
                </span>
              ) : null}
            </div>
          </section>

          {/* Right / Bottom Half: Translation Output */}
          <section
            className="relative flex min-h-0 flex-col overflow-hidden"
            style={{
              backgroundColor: "color-mix(in oklch, var(--hibi-accent-text) 2.5%, transparent)",
            }}
          >
            <div
              className={`relative z-10 flex flex-wrap items-center justify-between gap-1.5 ${
                compactHeaders
                  ? "px-3.5 pt-1.5 pb-0.5"
                  : "px-4 pt-2.5 pb-1 @[520px]:px-5 @[520px]:pt-3.5"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2 text-xs">
                {activeService ? <ServiceBadgeIcon svc={activeService} size="md" /> : null}
                <span className="truncate font-medium text-[var(--hibi-text)]">
                  {activeService?.name ?? t("ui_translate.translator_fallback")}
                </span>
                {activeService?.is_ai && activeService.ai_model ? (
                  <span className="hidden truncate font-mono text-[10.5px] text-[var(--hibi-text-muted)] sm:inline">
                    · {activeService.ai_model}
                  </span>
                ) : null}
                {isStreaming ? (
                  <span
                    data-testid="translate-streaming-indicator"
                    className="inline-flex shrink-0 items-center gap-1.5 text-[10.5px] font-medium text-[var(--hibi-accent-text)] tabular-nums"
                  >
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--hibi-accent)]" />
                    {streamTtftMs !== null ? <span>{formatLatencyMs(streamTtftMs)}</span> : null}
                  </span>
                ) : null}
                {routedNotice ? (
                  <span
                    data-testid="translate-routed-indicator"
                    className="truncate text-[10.5px] text-[var(--hibi-accent-text)]"
                  >
                    ·{" "}
                    {t("source_routing.routed_notice", {
                      lang: routedNotice.langCode.toUpperCase(),
                      engine: routedNotice.serviceName,
                    })}
                  </span>
                ) : null}
                {lastResult?.glossary_applied_count ? (
                  <button
                    type="button"
                    data-testid="translate-glossary-indicator"
                    onClick={openGlossaryPanel}
                    title={t("glossary.title")}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[10.5px] text-[var(--hibi-accent-text)] hover:underline tabular-nums"
                  >
                    <span>
                      · {t("glossary.applied_badge", { count: lastResult.glossary_applied_count })}
                    </span>
                  </button>
                ) : null}
                {lastResult?.from_cache ? (
                  <span
                    data-testid="translate-cache-indicator"
                    className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-[var(--hibi-text-muted)]"
                  >
                    <span>· {t("translation_cache.from_cache_badge")}</span>
                    <button
                      type="button"
                      data-testid="translate-bypass-cache-btn"
                      title={t("translation_cache.retranslate_fresh")}
                      aria-label={t("translation_cache.retranslate_fresh")}
                      disabled={busy}
                      onClick={() => void doTranslate(false, { svc: serviceId, bypassCache: true })}
                      className="cursor-pointer rounded p-0.5 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </button>
                  </span>
                ) : null}
                {lastResult?.service_link ? (
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(lastResult.service_link)}
                    className="inline-flex items-center gap-1 truncate text-[11px] text-[var(--hibi-accent-text)] hover:underline"
                    title={t("common.open")}
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" />
                    <span className="hidden sm:inline">{t("common.open")}</span>
                  </button>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant={options?.General?.BackTranslation ? "accentSoft" : "ghost"}
                  onClick={() => void saveBackTranslationToggle()}
                  title={t("translate.back_translate")}
                  data-testid="primary-back-translate-btn"
                  className="h-7 whitespace-nowrap rounded-full px-2.5 text-[11px]"
                >
                  <ArrowLeftRight className="h-3 w-3" />
                  <span className="hidden @sm:inline">{t("translate.retro")}</span>
                </Button>
              </div>
            </div>

            <div className="relative z-10 flex min-h-[52px] flex-1 flex-col overflow-hidden">
              {errorMsg ? (
                <div className="m-4 flex items-center gap-3 rounded-xl border border-rose-400/35 bg-rose-500/10 p-3.5 text-xs text-[var(--hibi-text)]">
                  <HibiTranslateMotion
                    mood="error"
                    size={64}
                    sticker
                    interactive
                    sourceLangCode={sourceLangCode}
                    targetLangCode={targetLangCode}
                    onClick={() => void doTranslate(true)}
                    alt={t("ui_translate.mascote_hibi_confuso_clique_para_tentar_no")}
                    title={t("ui_translate.clique_para_tentar_traduzir_novamente")}
                    className="shrink-0"
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-start gap-1.5">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--hibi-danger)]" />
                      <p className="font-medium leading-snug">{errorMsg}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void doTranslate(true)}
                        className="cursor-pointer rounded-md bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold hover:bg-rose-500/30"
                      >
                        {t("common.retry")}
                      </button>
                      <button
                        type="button"
                        onClick={() => openSettingsAt(2)}
                        className="cursor-pointer text-[11px] text-[var(--hibi-accent-text)] underline opacity-90 hover:opacity-100"
                      >
                        {t("settings.tabs.services")}
                      </button>
                    </div>
                  </div>
                </div>
              ) : isStreaming && translatedText.length > 0 ? (
                <div
                  id="ctrl-1017"
                  role="region"
                  aria-live="polite"
                  data-testid="translate-stream-output"
                  data-streaming="true"
                  dir={targetPaneDir}
                  className="hibi-scroll min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words px-4 pt-2 pb-3 text-[14.5px] leading-[1.58] text-[var(--hibi-text)] select-text @[520px]:px-6 @[520px]:py-3 @[520px]:text-[15.5px] @[520px]:leading-[1.65]"
                >
                  {translatedText}
                  <span
                    aria-hidden="true"
                    className="ml-0.5 inline-block h-[1.05em] w-[2px] animate-pulse bg-[var(--hibi-accent)] align-[-0.15em]"
                  />
                </div>
              ) : (
                <textarea
                  id="ctrl-1017"
                  data-streaming="false"
                  dir={targetPaneDir}
                  readOnly
                  value={translatedText}
                  placeholder={showEmptyMascot ? "" : t("translate.target_label")}
                  className="hibi-scroll min-h-0 flex-1 resize-none bg-transparent px-4 pt-2 pb-3 text-[14.5px] leading-[1.58] text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/55 outline-none @[520px]:px-6 @[520px]:py-3 @[520px]:text-[15.5px] @[520px]:leading-[1.65]"
                />
              )}

              {showEmptyMascot ? (
                <div
                  data-testid="translate-mascot-stage"
                  className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2.5 px-4 text-center"
                >
                  <div className="pointer-events-auto relative flex flex-col items-center">
                    {mascotBubbleText ? (
                      <div
                        key={mascotBubbleText}
                        className="mb-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)]/95 px-2.5 py-1 text-[11px] font-medium text-[var(--hibi-text)] shadow-sm transition-all duration-150"
                      >
                        {mascotBubbleText}
                      </div>
                    ) : null}

                    <HibiTranslateMotion
                      mood={mascotMood}
                      size={compact ? 88 : 118}
                      sticker
                      interactive
                      trackWindowPointer={!compact}
                      sourceLangCode={sourceLangCode}
                      targetLangCode={targetLangCode}
                      celebrateSeq={mascotCelebrateSeq}
                      onPet={handleMascotPet}
                      alt={t("ui_translate.mascote_hibi", { mascotMood: getLocalizedMascotMoodLabel(mascotMood) })}
                      title={t("ui_translate.hibi_clique_para_interagir")}
                    />
                  </div>

                  <p className="max-w-[290px] text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                    {mascotMood === "idle"
                      ? t("translate.empty_hint")
                      : getMascotSpeechLine(mascotMood, mascotPetCount, mascotPairLabel)}
                  </p>

                  {!compact ? (
                    <div className="pointer-events-auto mt-0.5 flex flex-wrap items-center justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleTrySamplePhrase}
                        data-testid="mascot-try-sample-btn"
                        className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)]/80 px-2.5 py-1 text-[11px] font-medium text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent)]/50 hover:text-[var(--hibi-text)]"
                      >
                        <Sparkles className="h-3 w-3 text-[var(--hibi-accent)]" />
                        {t("ui_translate.testar_frase")} </button>
                      <button
                        type="button"
                        onClick={() => void startVoiceInput()}
                        className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)]/80 px-2.5 py-1 text-[11px] font-medium text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent)]/50 hover:text-[var(--hibi-text)]"
                      >
                        <Mic className="h-3 w-3 text-[var(--hibi-accent)]" />
                        {t("ui_translate.usar_voz")} </button>
                      <button
                        type="button"
                        onClick={() => imageFileInputRef.current?.click()}
                        className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)]/80 px-2.5 py-1 text-[11px] font-medium text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent)]/50 hover:text-[var(--hibi-text)]"
                      >
                        <ImagePlus className="h-3 w-3 text-[var(--hibi-accent)]" />
                        {t("ui_translate.ler_imagem")} </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            {options?.General?.BackTranslation ? (
              <div
                data-testid="primary-back-translation-strip"
                className="relative z-20 shrink-0 border-t border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-4 py-2 @[520px]:px-5"
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[10.5px] tabular-nums">
                    <span className="font-semibold text-[var(--hibi-text)]">
                      {t("translate.back_translate")}
                    </span>
                    <span className="text-[var(--hibi-text-muted)]">
                      · {resolvedBackTargetLangName}
                    </span>
                    {primaryBackFidelity ? (
                      <>
                        <span aria-hidden="true" className="text-[var(--hibi-text-muted)]">
                          ·
                        </span>
                        <span
                          className={`font-medium ${
                            primaryBackFidelity.verdict === "high"
                              ? "text-emerald-400"
                              : primaryBackFidelity.verdict === "moderate"
                                ? "text-amber-400"
                                : "text-rose-400"
                          }`}
                        >
                          {t("ui_translate.bt_fidelity_score", {
                            percent: primaryBackFidelity.scorePercent,
                            verdict:
                              primaryBackFidelity.verdict === "high"
                                ? t("ui_translate.bt_fidelity_high")
                                : primaryBackFidelity.verdict === "moderate"
                                  ? t("ui_translate.bt_fidelity_moderate")
                                  : t("ui_translate.bt_fidelity_drift"),
                          })}
                        </span>
                      </>
                    ) : null}
                  </div>
                  {translatedText.trim() ? (
                    <button
                      type="button"
                      disabled={primaryBackLoading}
                      onClick={() => void runPrimaryBackTranslationNow()}
                      title={t("ui_translate.bt_rerun")}
                      aria-label={t("ui_translate.bt_rerun")}
                      className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${primaryBackLoading ? "animate-spin" : ""}`} />
                    </button>
                  ) : null}
                </div>
                <div
                  dir={backPaneDir}
                  className="hibi-scroll max-h-24 whitespace-pre-wrap text-xs leading-relaxed text-[var(--hibi-text)]/85 select-text"
                >
                  {primaryBackLoading ? (
                    <span className="text-[var(--hibi-text-muted)]">{t("ui_translate.bt_loading")}</span>
                  ) : primaryBackFidelity && primaryBackFidelity.spans.length > 0 ? (
                    primaryBackFidelity.spans.map((span, idx) =>
                      span.kind !== "consensus" ? (
                        <mark
                          key={idx}
                          data-diff-kind={span.kind}
                          title={t("ui_translate.bt_drift_tooltip")}
                          className="rounded-[3px] border-b border-amber-400/50 bg-amber-400/14 px-0.5 text-[var(--hibi-text)]"
                        >
                          {span.text}
                        </mark>
                      ) : (
                        <span key={idx}>{span.text}</span>
                      )
                    )
                  ) : (
                    backText || "—"
                  )}
                </div>
              </div>
            ) : null}

            {!compact ? (
              <SingleWordLookupCard
                lookup={singleWordLookup}
                contextSentence={sourceText}
                translationText={translatedText}
                sourceLangId={fromLang}
                sourceLangCode={sourceLangCode}
                targetLangId={toLang}
                targetLangCode={targetLangCode}
                serviceId={serviceId}
                onSpeakWord={(w) => void speakPane("source", w, fromLang)}
                onCopyDefinition={(txt) => {
                  void invoke("set_clipboard", { text: txt }).catch(() => {});
                  showToast(t("ui_translate.definicao_copiada"), txt.slice(0, 72), "success");
                }}
                onOpenInDictionary={(w, mode) => openDictionaryWithWord(w, mode)}
                onConfigure={() => openSettingsAt(0)}
              />
            ) : null}

            <div className="relative z-10 flex items-center justify-between gap-2 border-t border-[var(--hibi-border)]/70 px-4 py-1.5 @[520px]:px-5 @[520px]:py-2">
              <div className="flex min-w-0 items-center gap-2 text-[11px] text-[var(--hibi-text-muted)]">
                {!compact && translatedText.trim() ? (
                  <HibiTranslateMotion
                    mood={mascotMood}
                    size={26}
                    sticker={false}
                    interactive
                    sourceLangCode={sourceLangCode}
                    targetLangCode={targetLangCode}
                    celebrateSeq={mascotCelebrateSeq}
                    alt={getLocalizedMascotMoodLabel(mascotMood)}
                    className="shrink-0"
                  />
                ) : null}
                <span className="truncate opacity-80 tabular-nums">
                  {busy
                    ? t("translate.translating")
                    : ocrStatus
                      ? t("common.loading")
                      : lastResult?.data?.trim()
                        ? lastResult.data.trim()
                        : translatedText
                          ? t("common.done")
                          : t("translate.engine_label", {
                              name: activeService?.name ?? t("nav.translate"),
                            })}
                </span>
                {activeOverridesSummary ? (
                  <button
                    type="button"
                    onClick={() => openSettingsAt(2)}
                    title={t("settings.tabs.services")}
                    className="hidden shrink-0 cursor-pointer truncate text-[10.5px] text-[var(--hibi-accent-text)] hover:underline xl:inline"
                  >
                    · {activeOverridesSummary}
                  </button>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {!compact ? (
                  <VoiceQuickPopover
                    langCode={boot?.languages.find((l) => l.id === toLang)?.code ?? "pt"}
                    langLabel={activeTargetLangName}
                    activeAiTtsName={activeTtsAi?.name}
                  />
                ) : null}
                <Button
                  size="sm"
                  variant={speakingSlot === "translation" ? "accentSoft" : "ghost"}
                  disabled={!translatedText.trim()}
                  onClick={() => void speakPane("translation", translatedText, toLang)}
                  title={
                    activeTtsAi
                      ? `${t("translate.listen_target")} (${activeTtsAi.name})`
                      : t("translate.listen_target")
                  }
                  aria-label={t("translate.listen_target")}
                  className="h-7 rounded-full px-2 text-[11px]"
                >
                  {speakingSlot === "translation" ? (
                    <VolumeX className="h-3.5 w-3.5" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden @[420px]:inline">
                    {speakingSlot === "translation" ? t("common.stop") : t("translate.listen")}
                  </span>
                </Button>
                <Button
                  size="sm"
                  variant={copied ? "accentSoft" : "secondary"}
                  disabled={!translatedText.trim()}
                  onClick={() => void copyTranslation()}
                  title={t("translate.copy")}
                  aria-label={t("translate.copy")}
                  className={`h-7 rounded-full px-3 text-[11px] ${
                    copied ? "border-emerald-400/45 bg-emerald-500/18 text-emerald-300" : ""
                  }`}
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copied ? "✓" : t("translate.copy")}</span>
                </Button>
              </div>
            </div>
          </section>
        </div>

        {/* Parallel Provider Comparison Deck */}
        {isComparisonActive ? (
          <ComparisonDeck
            snapshot={comparisonSnapshot}
            availableSecondaries={availableSecondaries}
            selectedIds={activeSecondaryIds}
            primaryServiceId={serviceId}
            primaryServiceName={primaryServiceMeta?.name ?? "Translator"}
            primaryServiceIsAi={Boolean(primaryServiceMeta?.is_ai)}
            primaryTranslation={translatedText}
            backTargetLangName={resolvedBackTargetLangName}
            llmServices={llmTransformServices}
            selectedConsensusEngineId={effectiveConsensusEngineId}
            hasSourceText={Boolean(sourceText.trim())}
            highlightDiff={highlightDiff}
            speakingServiceId={speakingComparisonId}
            isSpeakingConsensus={speakingConsensus}
            copiedServiceId={copiedComparisonId}
            onHighlightDiffChange={handleHighlightDiffChange}
            onSelectedIdsChange={handleSelectedSecondariesChange}
            onSelectConsensusEngineId={handleSelectConsensusEngineId}
            onSynthesizeConsensus={handleSynthesizeConsensus}
            onDismissConsensus={handleDismissConsensus}
            onPromoteConsensus={handlePromoteConsensus}
            onSpeakConsensus={(txt) => void handleSpeakConsensus(txt)}
            onBackTranslateConsensus={handleBackTranslateConsensus}
            onBackTranslateCard={handleBackTranslateCard}
            onDismissBackTranslation={handleDismissBackTranslation}
            onCopyText={(txt, lbl) => void handleCopyComparisonText(txt, lbl)}
            onRerunAll={handleRerunComparison}
            onCancelAll={handleCancelComparison}
            onRetryCard={handleRetryComparisonCard}
            onPromoteCard={handlePromoteComparisonCard}
            onCopyCard={(card) => void handleCopyComparisonCard(card)}
            onSpeakCard={(card) => void handleSpeakComparisonCard(card)}
            onManageServices={() => openSettingsAt(2)}
          />
        ) : null}
        {/* Extra Output Studio: Summarize (short/medium/long) + Rewrite (5 styles) */}
        {isExtraOutputActive && extraOutputMode ? (
          <ExtraOutputPanel
            mode={extraOutputMode}
            sourceText={sourceText}
            translatedText={translatedText}
            sourceLangName={activeSourceLangName}
            targetLangName={activeTargetLangName}
            sourceLangId={lastResult?.source_language && lastResult.source_language > 1 ? lastResult.source_language : fromLang}
            targetLangId={toLang}
            llmServices={llmTransformServices}
            activePrimaryAiId={activePrimaryAiId}
            onModeChange={setExtraOutputMode}
            onApplyToTarget={handleApplyExtraOutput}
            onTranslateOutput={handleTranslateExtraOutput}
            onManageServices={() => openSettingsAt(2)}
            onClose={() => setExtraOutputMode(null)}
          />
        ) : null}
      </div>

      {/* Bottom Service Selector (default position === "bottom") */}
      {servicePosition === "bottom" ? serviceSelectorNode : null}

      {/* Grounded Desktop Workspace Status Bar */}
      {showStatusBar ? (
        <footer
          data-testid="workspace-status-bar"
          className="mt-2 flex shrink-0 items-center justify-between gap-3 border-t border-[var(--hibi-border)]/80 pt-1.5 text-[11px] text-[var(--hibi-text-muted)]"
        >
          <div className="flex min-w-0 items-center gap-1.5 truncate tabular-nums">
            <button
              type="button"
              onClick={openLayoutStudio}
              title={t("translate.layout_and_profiles")}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-[var(--hibi-text)] hover:text-[var(--hibi-accent-text)]"
            >
              <LayoutPanelTop className="h-3 w-3 text-[var(--hibi-accent-text)]" />
              <span>{activeLayoutProfileName}</span>
            </button>
            <span aria-hidden="true" className="opacity-45">
              ·
            </span>
            <span className="truncate">{activeService?.name ?? t("nav.translate")}</span>
            <span aria-hidden="true" className="hidden opacity-45 @[520px]:inline">
              ·
            </span>
            <span className="hidden truncate @[520px]:inline">
              {activeSourceLangName} {pairArrow} {activeTargetLangName}
            </span>
            <span aria-hidden="true" className="hidden opacity-45 @[720px]:inline">
              ·
            </span>
            <span dir="auto" className="hibi-bidi-isolate hidden truncate @[720px]:inline">
              {t("translate.status_counts_compact", { chars: sourceText.length, words: wordCount })}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              onClick={toggleToolbarVisible}
              title={t("ui_translate.ctrl_shift_l", { v1: t("translate.layout_and_profiles") })}
              className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap text-[11px] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
            >
              <PanelTop className="h-3 w-3" />
              <span>{layoutConfig.toolbarVisible ? t("translate.bar_on") : t("translate.bar_off")}</span>
            </button>
          </div>
        </footer>
      ) : null}
    </div>
  );
}
