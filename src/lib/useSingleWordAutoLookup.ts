import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { selectOrderedDictionaries, useHibiStore } from "@/store/useHibiStore";
import { invoke } from "@/lib/tauri";
import { isOfflineDictQueryCancelled } from "@/lib/offlineDict/offlineDictSearchClient";
import type { OfflineDictSearchMatch } from "@/lib/offlineDict/offlineDictTypes";
import type { TranslationOutput } from "@/types/hibi";
import {
  SingleWordLookupCache,
  extractOnlineDictionarySnippet,
  extractSingleWordCandidate,
  filterAccurateOfflineHits,
  isAutoLookupSurfaceEnabled,
  normalizeSingleWordAutoLookup,
  shouldAutoLookupRunImmediately,
  type AutoLookupSurface,
  type OnlineDictionarySnippet,
  type SingleWordAutoLookupOptions,
} from "@/lib/singleWordLookup";

export interface OnlineAutoLookupResult {
  serviceId: number;
  serviceName: string;
  snippet: OnlineDictionarySnippet;
  externalLink: string;
}

export type SingleWordAutoLookupStatus =
  | "idle"
  | "loading"
  | "found"
  | "empty"
  | "error";

export interface SingleWordAutoLookupState {
  config: SingleWordAutoLookupOptions;
  /** Whether auto-lookup is enabled for this surface and the current text is an eligible single word */
  active: boolean;
  /** The cleaned single-word candidate being inspected, or null when ineligible/disabled */
  word: string | null;
  status: SingleWordAutoLookupStatus;
  source: "offline" | "online" | null;
  offlineHits: OfflineDictSearchMatch[];
  onlineResult: OnlineAutoLookupResult | null;
  errorMessage: string | null;
  elapsedMs: number | null;
  /** Name of the resolved online dictionary service (used for labels and on-demand lookup) */
  onlineServiceName: string;
  /** True when user dismissed the card for the current exact word */
  dismissed: boolean;
  dismissCurrentWord: () => void;
  retryLookup: () => void;
  lookupOnlineNow: () => void;
}

// Shared bounded LRU cache across Translator, Popup & Mouse Mode 0 Icon Bar mounts
const sharedOnlineLookupCache = new SingleWordLookupCache(64, 5 * 60 * 1000);

export function useSingleWordAutoLookup(params: {
  text: string;
  surface: AutoLookupSurface;
  fromLang: number;
  toLang: number;
  /** Monotonic counter incremented when the user explicitly triggers a translation or fresh selection */
  translateTriggerSeq: number;
}): SingleWordAutoLookupState {
  const { text, surface, fromLang, toLang, translateTriggerSeq } = params;

  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const initialized = useHibiStore((s) => s.initialized);
  const offlineIndexVersion = useHibiStore((s) => s.offlineIndexVersion);
  const hydrateOfflineDictionaries = useHibiStore((s) => s.hydrateOfflineDictionaries);
  const lookupSingleWordOffline = useHibiStore((s) => s.lookupSingleWordOffline);

  useEffect(() => {
    void hydrateOfflineDictionaries();
  }, [hydrateOfflineDictionaries]);

  const config = useMemo(
    () => normalizeSingleWordAutoLookup(options?.Dictionary?.AutoLookup),
    [options?.Dictionary?.AutoLookup]
  );

  // Wait until store options hydrate so disabled surfaces never fire premature lookups
  const surfaceAllowed = initialized && isAutoLookupSurfaceEnabled(config, surface);

  const dictServices = useMemo(
    () => selectOrderedDictionaries(boot, options),
    [boot, options]
  );

  const resolvedOnlineService = useMemo(() => {
    if (config.preferredServiceId !== null) {
      const explicit = dictServices.find((s) => s.id === config.preferredServiceId);
      if (explicit) return explicit;
    }
    const activeId = options?.General?.ActiveDictionaryServices?.[0];
    if (activeId) {
      const active = dictServices.find((s) => s.id === activeId);
      if (active) return active;
    }
    return dictServices[0] ?? null;
  }, [config.preferredServiceId, dictServices, options?.General?.ActiveDictionaryServices]);

  const analysis = useMemo(
    () => (surfaceAllowed ? extractSingleWordCandidate(text, config) : null),
    [config, surfaceAllowed, text]
  );

  const candidateWord = analysis?.eligible ? analysis.word : null;
  const candidateKey = analysis?.eligible ? analysis.normalized : null;

  const [status, setStatus] = useState<SingleWordAutoLookupStatus>("idle");
  const [source, setSource] = useState<"offline" | "online" | null>(null);
  const [offlineHits, setOfflineHits] = useState<OfflineDictSearchMatch[]>([]);
  const [onlineResult, setOnlineResult] = useState<OnlineAutoLookupResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [manualNonce, setManualNonce] = useState(0);

  const genRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const lastHandledTriggerSeqRef = useRef(translateTriggerSeq);
  const forceOnlineKeyRef = useRef<string | null>(null);

  const clearScheduled = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const resetResults = useCallback(() => {
    setStatus("idle");
    setSource(null);
    setOfflineHits([]);
    setOnlineResult(null);
    setErrorMessage(null);
    setElapsedMs(null);
  }, []);

  const runOnlineLookup = useCallback(
    async (
      word: string,
      normalizedWord: string,
      gen: number,
      startedAt: number
    ) => {
      const targetSvcId = resolvedOnlineService?.id ?? 14;
      const targetSvcName = resolvedOnlineService?.name ?? "Dictionary";
      const dictLang = options?.General?.LanguageDictionary ?? toLang ?? 44;
      const effectiveFrom = fromLang > 1 ? fromLang : 17;
      const cacheKey = SingleWordLookupCache.makeKey(
        targetSvcId,
        dictLang,
        normalizedWord
      );

      const cached = sharedOnlineLookupCache.get(cacheKey);
      if (cached) {
        if (gen !== genRef.current) return;
        setElapsedMs(Math.max(0, Math.round(performance.now() - startedAt)));
        if (cached.snippet.summary) {
          setSource("online");
          setOfflineHits([]);
          setOnlineResult({
            serviceId: cached.serviceId,
            serviceName: cached.serviceName,
            snippet: cached.snippet,
            externalLink: cached.externalLink,
          });
          setErrorMessage(null);
          setStatus("found");
        } else if (cached.error) {
          setSource("online");
          setOfflineHits([]);
          setOnlineResult(null);
          setErrorMessage(cached.error);
          setStatus("error");
        } else {
          setSource("online");
          setOfflineHits([]);
          setOnlineResult(null);
          setErrorMessage(null);
          setStatus("empty");
        }
        return;
      }

      setStatus("loading");
      setSource("online");
      setErrorMessage(null);

      try {
        const res = await invoke<TranslationOutput>("dictionary_lookup", {
          serviceId: targetSvcId,
          text: word,
          fromLang: effectiveFrom,
          toLang: dictLang,
        });
        if (gen !== genRef.current) return;

        const html = res?.translation ?? "";
        const snippetMaxChars =
          surface === "main" ? 340 : surface === "popup" ? 210 : 180;
        const snippet = extractOnlineDictionarySnippet(html, snippetMaxChars);
        const externalLink = res?.service_link || res?.data || "";
        const err = res?.error || null;

        sharedOnlineLookupCache.set(cacheKey, {
          serviceId: targetSvcId,
          serviceName: res?.service_name || targetSvcName,
          html,
          snippet,
          externalLink,
          error: err,
          storedAt: Date.now(),
        });

        setElapsedMs(Math.max(0, Math.round(performance.now() - startedAt)));

        if (snippet.summary) {
          setOfflineHits([]);
          setOnlineResult({
            serviceId: targetSvcId,
            serviceName: res?.service_name || targetSvcName,
            snippet,
            externalLink,
          });
          setErrorMessage(null);
          setStatus("found");
        } else if (err) {
          setOfflineHits([]);
          setOnlineResult(null);
          setErrorMessage(err);
          setStatus("error");
        } else {
          setOfflineHits([]);
          setOnlineResult(null);
          setErrorMessage(null);
          setStatus("empty");
        }
      } catch (err: unknown) {
        if (gen !== genRef.current) return;
        setElapsedMs(Math.max(0, Math.round(performance.now() - startedAt)));
        setOfflineHits([]);
        setOnlineResult(null);
        setErrorMessage(
          err instanceof Error ? err.message : "Failed to query online dictionary."
        );
        setStatus("error");
      }
    },
    [fromLang, options?.General?.LanguageDictionary, resolvedOnlineService, surface, toLang]
  );

  const executeLookup = useCallback(
    async (word: string, normalizedWord: string, forceOnline: boolean) => {
      const gen = ++genRef.current;
      const startedAt = performance.now();

      if (!forceOnline && config.sourceMode !== "online-only") {
        // Off-main-thread O(1) Worker fast path across XDXF, Yomitan, StarDict, DSL & CSV dictionaries
        try {
          const exactRes = await lookupSingleWordOffline(word, {
            limit: Math.max(8, config.maxOfflineEntries * 3),
          });
          if (gen !== genRef.current) return;

          const accurate = filterAccurateOfflineHits(
            exactRes.matches,
            config.maxOfflineEntries
          );
          if (accurate.length > 0) {
            setOfflineHits(accurate);
            setOnlineResult(null);
            setSource("offline");
            setErrorMessage(null);
            setElapsedMs(Math.max(0, Number(exactRes.elapsedMs.toFixed(2))));
            setStatus("found");
            return;
          }
          if (config.sourceMode === "offline-only") {
            setOfflineHits([]);
            setOnlineResult(null);
            setSource("offline");
            setErrorMessage(null);
            setElapsedMs(Math.max(0, Number(exactRes.elapsedMs.toFixed(2))));
            setStatus("empty");
            return;
          }
        } catch (err: unknown) {
          if (isOfflineDictQueryCancelled(err) || gen !== genRef.current) {
            return;
          }
          if (config.sourceMode === "offline-only") {
            setOfflineHits([]);
            setOnlineResult(null);
            setSource("offline");
            setErrorMessage(null);
            setStatus("empty");
            return;
          }
        }
      }

      if (gen !== genRef.current) return;
      await runOnlineLookup(word, normalizedWord, gen, startedAt);
    },
    [
      config.maxOfflineEntries,
      config.sourceMode,
      lookupSingleWordOffline,
      runOnlineLookup,
    ]
  );

  // Clear dismissal when user moves to a different word
  useEffect(() => {
    if (dismissedKey && dismissedKey !== candidateKey) {
      setDismissedKey(null);
    }
  }, [candidateKey, dismissedKey]);

  useEffect(() => {
    clearScheduled();

    if (!surfaceAllowed || !candidateWord || !candidateKey) {
      genRef.current++;
      resetResults();
      lastHandledTriggerSeqRef.current = translateTriggerSeq;
      return;
    }

    const isFreshOverlaySelection =
      (surface === "popup" || surface === "popup-icons") &&
      translateTriggerSeq !== lastHandledTriggerSeqRef.current;

    if (dismissedKey === candidateKey) {
      if (isFreshOverlaySelection) {
        setDismissedKey(null);
      }
      return;
    }

    const forceOnline = forceOnlineKeyRef.current === candidateKey;
    forceOnlineKeyRef.current = null;

    // On-translate trigger mode: only run when translateTriggerSeq advanced (or user clicked retry/online)
    if (
      config.triggerMode === "on-translate" &&
      surface === "main" &&
      !forceOnline &&
      manualNonce === 0 &&
      translateTriggerSeq === lastHandledTriggerSeqRef.current
    ) {
      genRef.current++;
      resetResults();
      return;
    }
    lastHandledTriggerSeqRef.current = translateTriggerSeq;

    // Popup, Mouse Mode 0 icon bar, or explicit translate/retry runs immediately; typing mode uses debounce
    const shouldRunImmediately = shouldAutoLookupRunImmediately(
      surface,
      config.triggerMode,
      { forceOnline, manualRetry: manualNonce > 0 }
    );

    if (shouldRunImmediately) {
      void executeLookup(candidateWord, candidateKey, forceOnline);
      return;
    }

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void executeLookup(candidateWord, candidateKey, false);
    }, config.debounceMs);

    return () => {
      clearScheduled();
    };
  }, [
    candidateKey,
    candidateWord,
    clearScheduled,
    config.debounceMs,
    config.sourceMode,
    config.triggerMode,
    dismissedKey,
    executeLookup,
    manualNonce,
    offlineIndexVersion,
    resetResults,
    surface,
    surfaceAllowed,
    translateTriggerSeq,
  ]);

  // Reset manualNonce whenever the word changes so on-translate gating stays strict for the next word
  useEffect(() => {
    setManualNonce(0);
  }, [candidateKey]);

  useEffect(() => {
    return () => {
      genRef.current++;
      clearScheduled();
    };
  }, [clearScheduled]);

  const dismissCurrentWord = useCallback(() => {
    if (candidateKey) {
      setDismissedKey(candidateKey);
    }
    genRef.current++;
    clearScheduled();
  }, [candidateKey, clearScheduled]);

  const retryLookup = useCallback(() => {
    if (!candidateWord || !candidateKey) return;
    setDismissedKey(null);
    setManualNonce((n) => n + 1);
  }, [candidateKey, candidateWord]);

  const lookupOnlineNow = useCallback(() => {
    if (!candidateWord || !candidateKey) return;
    setDismissedKey(null);
    forceOnlineKeyRef.current = candidateKey;
    setManualNonce((n) => n + 1);
  }, [candidateKey, candidateWord]);

  const dismissed = Boolean(candidateKey && dismissedKey === candidateKey);
  const active = Boolean(surfaceAllowed && candidateWord && !dismissed && status !== "idle");

  return {
    config,
    active,
    word: candidateWord,
    status,
    source,
    offlineHits,
    onlineResult,
    errorMessage,
    elapsedMs,
    onlineServiceName: resolvedOnlineService?.name ?? "Online Dictionary",
    dismissed,
    dismissCurrentWord,
    retryLookup,
    lookupOnlineNow,
  };
}
