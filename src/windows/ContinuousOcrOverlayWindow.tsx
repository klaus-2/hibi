import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ClipboardCopy,
  Crop,
  GripHorizontal,
  History,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Settings2,
  Unlock,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import { invoke, listen, windowControls } from "@/lib/tauri";
import { CAP_TRANSLATE, type WindowInspectInfo } from "@/types/hibi";
import {
  buildOcrProviderOptions,
  resolveInitialOcrProviderId,
} from "@/lib/ocrWorkspace";
import {
  CONTINUOUS_INTERVAL_OPTIONS,
  CONTINUOUS_OCR_PROFILES_KEY,
  ContinuousTranslationCache,
  appendCaptionEntry,
  composeMultiRoiCaption,
  createInitialAppProfileSwitchState,
  evaluateAppProfileAutoSwitch,
  getSensitivityThresholds,
  loadContinuousOcrAppProfiles,
  loadContinuousOcrSettings,
  normalizedToPixelCrop,
  saveContinuousOcrSettings,
  shouldRetranslateOcrText,
  type AppProfileSwitchState,
  type ContinuousCaptionEntry,
  type ContinuousFontSize,
  type ContinuousOcrAppProfile,
  type ContinuousOcrRoi,
  type ContinuousOcrSettings,
  type ContinuousPipelinePhase,
  type DiffSensitivity,
} from "@/lib/ocr/continuousOcrEngine";
import {
  recognizeContinuousFrame,
  translateContinuousText,
} from "@/lib/ocr/continuousOcrRunner";

interface NativeContinuousRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  ocrLangId?: number | null;
}

interface NativeFrameCaptureResult {
  changed: boolean;
  meanAbsDiff: number;
  changedCellRatio: number;
  width: number;
  height: number;
  imageBase64: string | null;
}

function getFontSizeClass(size: ContinuousFontSize): string {
  if (size === "sm") return "text-sm leading-snug";
  if (size === "lg") return "text-xl leading-snug";
  return "text-base leading-snug";
}

function formatNowTime(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function resolveNativeRoiBounds(roi: ContinuousOcrRoi): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  if (roi.physicalRegion && roi.physicalRegion.width > 0 && roi.physicalRegion.height > 0) {
    return roi.physicalRegion;
  }
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const screenW =
    typeof window !== "undefined" && window.screen?.width
      ? Math.round(window.screen.width * dpr)
      : 1920;
  const screenH =
    typeof window !== "undefined" && window.screen?.height
      ? Math.round(window.screen.height * dpr)
      : 1080;
  return normalizedToPixelCrop(roi.region, screenW, screenH);
}

export function ContinuousOcrOverlayWindow() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);

  const [region, setRegion] = useState<NativeContinuousRegion | null>(null);
  const [profiles, setProfiles] = useState<ContinuousOcrAppProfile[]>(() =>
    loadContinuousOcrAppProfiles()
  );
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [settings, setSettings] = useState<ContinuousOcrSettings>(() =>
    loadContinuousOcrSettings()
  );
  const [ocrLangId, setOcrLangId] = useState<number>(
    () => options?.Ocr?.OcrLanguage ?? 17
  );
  const [toLangId, setToLangId] = useState<number>(
    () => options?.General?.LanguageTo ?? 39
  );
  const [providerId, setProviderId] = useState<string>(() =>
    resolveInitialOcrProviderId(options)
  );

  const translateServices = useMemo(
    () =>
      (boot?.services ?? []).filter((s) => (s.capabilities & CAP_TRANSLATE) !== 0),
    [boot?.services]
  );
  const serviceId =
    options?.General?.ActiveServices?.[0] ?? translateServices[0]?.id ?? 1;

  const [isRunning, setIsRunning] = useState(true);
  const [pipelinePhase, setPipelinePhase] = useState<ContinuousPipelinePhase>("idle");
  const [clickThrough, setClickThrough] = useState(false);
  const [latestEntry, setLatestEntry] = useState<ContinuousCaptionEntry | null>(null);
  const [latestByRoi, setLatestByRoi] = useState<Record<string, ContinuousCaptionEntry>>({});
  const [history, setHistory] = useState<ContinuousCaptionEntry[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const inFlightRef = useRef(false);
  const runEpochRef = useRef(0);
  const lastRecognizedByKeyRef = useRef<Map<string, string>>(new Map());
  const switchStateRef = useRef<AppProfileSwitchState>(
    createInitialAppProfileSwitchState(null)
  );
  const translationCacheRef = useRef<ContinuousTranslationCache>(
    new ContinuousTranslationCache(140)
  );

  const ocrEntries = useMemo(() => {
    const map = boot?.ocr_languages ?? { "17": "eng" };
    return Object.keys(map)
      .map((k) => {
        const id = Number(k);
        const lang = boot?.languages.find((l) => l.id === id);
        return { id, code: map[k], name: lang?.name || map[k] || k };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [boot?.languages, boot?.ocr_languages]);

  const targetLanguages = useMemo(
    () =>
      (boot?.languages ?? [])
        .filter((l) => l.id > 1)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [boot?.languages]
  );

  const ocrProviders = useMemo(() => buildOcrProviderOptions(options), [options]);

  const ocrLangCode = useMemo(
    () => ocrEntries.find((e) => e.id === ocrLangId)?.code || "eng",
    [ocrEntries, ocrLangId]
  );

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? null,
    [activeProfileId, profiles]
  );

  const activeProfileRois = useMemo(
    () =>
      activeProfile
        ? [...activeProfile.rois]
            .filter((r) => r.enabled)
            .sort((a, b) => a.priority - b.priority)
        : [],
    [activeProfile]
  );

  const hasScanTargets = activeProfileRois.length > 0 || region !== null;

  const updateSettings = useCallback((patch: Partial<ContinuousOcrSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveContinuousOcrSettings(next);
      return next;
    });
  }, []);

  // Keep saved profiles synced across windows via storage event
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === CONTINUOUS_OCR_PROFILES_KEY) {
        setProfiles(loadContinuousOcrAppProfiles());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Load initial region and subscribe to native region updates / hide events
  useEffect(() => {
    void invoke<NativeContinuousRegion | null>("get_continuous_ocr_region")
      .then((r) => {
        if (r && r.width > 0 && r.height > 0) {
          setRegion(r);
          if (typeof r.ocrLangId === "number") setOcrLangId(r.ocrLangId);
          setIsRunning(true);
        }
      })
      .catch(() => {});

    let unsubUpdated: (() => void) | null = null;
    let unsubHidden: (() => void) | null = null;

    void listen<NativeContinuousRegion>("hibi://continuous-ocr-updated", (payload) => {
      if (!payload || payload.width <= 0 || payload.height <= 0) return;
      runEpochRef.current += 1;
      lastRecognizedByKeyRef.current.clear();
      setLastError(null);
      setRegion(payload);
      setActiveProfileId(null);
      setLatestByRoi({});
      if (typeof payload.ocrLangId === "number") {
        setOcrLangId(payload.ocrLangId);
      }
      setClickThrough(false);
      setIsRunning(true);
      setPipelinePhase("watching");
    }).then((fn) => {
      unsubUpdated = fn;
    });

    void listen<string>("hibi://window-hidden", (hiddenLabel) => {
      if (!hiddenLabel || hiddenLabel === "continuous-ocr") {
        runEpochRef.current += 1;
        setIsRunning(false);
        setPipelinePhase("idle");
        setClickThrough(false);
      }
    }).then((fn) => {
      unsubHidden = fn;
    });

    return () => {
      unsubUpdated?.();
      unsubHidden?.();
    };
  }, []);

  // Foreground window auto-switch loop reusing blocklistEngine / win32_hooks
  useEffect(() => {
    if (!settings.autoSwitchProfiles || profiles.length === 0) return;

    let cancelled = false;
    const pollForeground = async () => {
      try {
        const info = await invoke<WindowInspectInfo>("inspect_foreground_window");
        if (cancelled || !info) return;
        const candidate = {
          executable: info.executable ?? "",
          className: info.class_name ?? "",
          windowTitle: info.window_title ?? "",
        };
        const decision = evaluateAppProfileAutoSwitch(
          switchStateRef.current,
          candidate,
          profiles,
          Date.now(),
          { enabled: settings.autoSwitchProfiles, hysteresisMs: 450 }
        );
        switchStateRef.current = decision.nextState;
        if (decision.switched && decision.matchedProfile) {
          runEpochRef.current += 1;
          lastRecognizedByKeyRef.current.clear();
          setActiveProfileId(decision.matchedProfile.id);
          setLatestByRoi({});
          if (typeof decision.matchedProfile.ocrLangId === "number") {
            setOcrLangId(decision.matchedProfile.ocrLangId);
          }
          if (typeof decision.matchedProfile.toLangId === "number") {
            setToLangId(decision.matchedProfile.toLangId);
          }
          setIsRunning(true);
          setPipelinePhase("watching");
        }
      } catch {
        // Ignore transient hook failures
      }
    };

    const timer = window.setInterval(() => {
      void pollForeground();
    }, 800);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [profiles, settings.autoSwitchProfiles]);

  const runNativeCaptureCycle = useCallback(
    async (force = false) => {
      if (inFlightRef.current || !hasScanTargets) return;
      inFlightRef.current = true;
      const myEpoch = runEpochRef.current;

      const targets: Array<{
        key: string;
        x: number;
        y: number;
        width: number;
        height: number;
        roi: ContinuousOcrRoi | null;
      }> =
        activeProfileRois.length > 0
          ? activeProfileRois.map((roi) => {
              const b = resolveNativeRoiBounds(roi);
              return {
                key: roi.id,
                x: b.x,
                y: b.y,
                width: b.width,
                height: b.height,
                roi,
              };
            })
          : region
            ? [
                {
                  key: "default",
                  x: region.x,
                  y: region.y,
                  width: region.width,
                  height: region.height,
                  roi: null,
                },
              ]
            : [];

      const thresholds = getSensitivityThresholds(settings.sensitivity);
      const updatedMap: Record<string, ContinuousCaptionEntry> = {};
      const produced: ContinuousCaptionEntry[] = [];

      try {
        for (const target of targets) {
          if (runEpochRef.current !== myEpoch) return;
          const startedAt = performance.now();
          const frame = await invoke<NativeFrameCaptureResult>(
            "capture_continuous_ocr_frame",
            {
              x: target.x,
              y: target.y,
              width: target.width,
              height: target.height,
              meanDiffThreshold: thresholds.meanDiffThreshold * 255,
              cellDeltaCutoff: thresholds.cellDeltaCutoff,
              minChangedCellRatio: thresholds.minChangedCellRatio,
              resetDiff: force,
              regionKey: target.key,
            }
          );

          if (runEpochRef.current !== myEpoch) return;
          if (!frame || !frame.changed || !frame.imageBase64) continue;

          setLastError(null);
          setPipelinePhase("recognizing");
          const roiOcrLangId = target.roi?.ocrLangId ?? ocrLangId;
          const roiOcrLangCode =
            ocrEntries.find((e) => e.id === roiOcrLangId)?.code || ocrLangCode;

          const imageDataUrl = `data:image/png;base64,${frame.imageBase64}`;
          const ocrRes = await recognizeContinuousFrame({
            imageDataUrl,
            imageWidth: frame.width,
            imageHeight: frame.height,
            ocrLangId: roiOcrLangId,
            ocrLangCode: roiOcrLangCode,
            providerId,
            requirePinnedSha256: Boolean(options?.Ocr?.RequirePinnedSha256),
          });

          if (runEpochRef.current !== myEpoch) return;

          const recognizedText = ocrRes.text;
          if (!recognizedText) continue;

          const prevRecognized = lastRecognizedByKeyRef.current.get(target.key) ?? "";
          const shouldTranslate =
            force || shouldRetranslateOcrText(prevRecognized, recognizedText);
          if (!shouldTranslate) continue;

          lastRecognizedByKeyRef.current.set(target.key, recognizedText);
          setPipelinePhase("translating");

          const transRes = await translateContinuousText({
            sourceText: recognizedText,
            fromLangId: 1,
            toLangId,
            serviceId,
            cache: translationCacheRef.current,
          });

          if (runEpochRef.current !== myEpoch) return;

          const translatedText = transRes.translatedText || recognizedText;
          const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
          const entry: ContinuousCaptionEntry = {
            id: `${Date.now()}-${target.key}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: formatNowTime(),
            sourceText: recognizedText,
            translatedText,
            diffScore: frame.meanAbsDiff / 255,
            latencyMs,
            cached: transRes.cached,
            providerLabel: ocrRes.providerLabel,
            roiId: target.roi?.id,
            roiLabel: target.roi?.label,
            roiRole: target.roi?.role,
            roiColorHex: target.roi?.colorHex,
            profileId: activeProfile?.id,
            profileName: activeProfile?.name,
          };

          if (target.roi) {
            updatedMap[target.roi.id] = entry;
          }
          produced.push(entry);
        }

        if (runEpochRef.current !== myEpoch) return;

        if (produced.length > 0) {
          const lastEntry = produced[produced.length - 1];
          setLatestEntry(lastEntry);
          if (Object.keys(updatedMap).length > 0) {
            setLatestByRoi((prev) => ({ ...prev, ...updatedMap }));
          }
          setHistory((prev) => {
            let next = prev;
            for (const item of produced) {
              next = appendCaptionEntry(next, item, 60);
            }
            return next;
          });

          if (settings.autoCopy) {
            const payload =
              activeProfileRois.length > 1
                ? composeMultiRoiCaption(activeProfileRois, {
                    ...latestByRoi,
                    ...updatedMap,
                  }).translated || lastEntry.translatedText
                : lastEntry.translatedText;
            void invoke("set_clipboard", { text: payload }).catch(() => {});
          }
        }

        setPipelinePhase("watching");
      } catch (err: unknown) {
        if (runEpochRef.current !== myEpoch) return;
        setLastError(err instanceof Error ? err.message : String(err));
        setPipelinePhase("error");
      } finally {
        inFlightRef.current = false;
      }
    },
    [
      activeProfile?.id,
      activeProfile?.name,
      activeProfileRois,
      hasScanTargets,
      latestByRoi,
      ocrEntries,
      ocrLangCode,
      ocrLangId,
      options?.Ocr?.RequirePinnedSha256,
      providerId,
      region,
      serviceId,
      settings.autoCopy,
      settings.sensitivity,
      toLangId,
    ]
  );

  useEffect(() => {
    if (!hasScanTargets || !isRunning) {
      if (hasScanTargets && !isRunning) setPipelinePhase("paused");
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;

    const tick = async (initial: boolean) => {
      if (cancelled) return;
      await runNativeCaptureCycle(initial);
      if (cancelled) return;
      timerId = window.setTimeout(() => {
        void tick(false);
      }, settings.intervalMs);
    };

    void tick(true);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [hasScanTargets, isRunning, runNativeCaptureCycle, settings.intervalMs]);

  const handleToggleClickThrough = useCallback(async () => {
    const next = !clickThrough;
    setClickThrough(next);
    await invoke("set_continuous_ocr_click_through", { ignore: next }).catch(() => {});
  }, [clickThrough]);

  const handleReselect = useCallback(() => {
    runEpochRef.current += 1;
    setIsRunning(false);
    void invoke("open_screen_capture", { mode: "continuous" }).catch(() => {});
  }, []);

  const handleClose = useCallback(() => {
    runEpochRef.current += 1;
    setIsRunning(false);
    void windowControls.closeSelf("continuous-ocr", true).catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleClose]);

  const statusLabel = useMemo(() => {
    switch (pipelinePhase) {
      case "recognizing":
        return t("continuous_ocr.status_recognizing");
      case "translating":
        return t("continuous_ocr.status_translating");
      case "watching":
        return t("continuous_ocr.status_watching");
      case "paused":
        return t("continuous_ocr.status_paused");
      case "error":
        return t("continuous_ocr.status_error");
      default:
        return t("continuous_ocr.status_idle");
    }
  }, [pipelinePhase, t]);

  const isActive =
    isRunning &&
    (pipelinePhase === "watching" ||
      pipelinePhase === "recognizing" ||
      pipelinePhase === "translating");

  const copyableText = useMemo(() => {
    if (activeProfileRois.length > 1) {
      return (
        composeMultiRoiCaption(activeProfileRois, latestByRoi).translated ||
        latestEntry?.translatedText ||
        ""
      );
    }
    return latestEntry?.translatedText || "";
  }, [activeProfileRois, latestByRoi, latestEntry]);

  return (
    <div
      data-testid="native-continuous-ocr-window"
      className="flex h-full w-full flex-col overflow-hidden p-1.5 select-none"
    >
      <div
        style={{
          backgroundColor: `rgba(12, 14, 20, ${settings.overlayOpacity})`,
        }}
        className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-white/15 text-white shadow-2xl"
      >
        {/* Compact Draggable Top Control Strip */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-2.5 py-1.5">
          <div
            onMouseDown={() => void windowControls.startDrag()}
            className="flex min-w-0 flex-1 cursor-grab items-center gap-2 active:cursor-grabbing"
          >
            <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                pipelinePhase === "error"
                  ? "bg-rose-400"
                  : isActive
                    ? "animate-pulse bg-emerald-400"
                    : "bg-slate-400"
              }`}
            />
            <span className="truncate text-[11px] font-medium text-slate-200">
              {statusLabel}
            </span>
            {activeProfile ? (
              <span className="truncate rounded border border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--hibi-accent-text)]">
                {activeProfile.name}
              </span>
            ) : region ? (
              <span className="hidden whitespace-nowrap font-mono text-[10px] text-slate-400 sm:inline">
                · {region.width}×{region.height}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              title={
                isRunning ? t("continuous_ocr.pause_btn") : t("continuous_ocr.resume_btn")
              }
              aria-label={
                isRunning ? t("continuous_ocr.pause_btn") : t("continuous_ocr.resume_btn")
              }
              onClick={() => setIsRunning((v) => !v)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-300 hover:bg-white/10 hover:text-white"
            >
              {isRunning ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              title={t("continuous_ocr.scan_now_btn")}
              aria-label={t("continuous_ocr.scan_now_btn")}
              onClick={() => void runNativeCaptureCycle(true)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              title={t("continuous_ocr.reselect_area_btn")}
              aria-label={t("continuous_ocr.reselect_area_btn")}
              onClick={handleReselect}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <Crop className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              title={t("continuous_ocr.click_through_btn")}
              aria-label={t("continuous_ocr.click_through_btn")}
              onClick={() => void handleToggleClickThrough()}
              className={`inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded ${
                clickThrough
                  ? "bg-[var(--hibi-accent)]/30 text-[var(--hibi-accent-text)]"
                  : "text-slate-300 hover:bg-white/10 hover:text-white"
              }`}
            >
              {clickThrough ? (
                <Lock className="h-3.5 w-3.5" />
              ) : (
                <Unlock className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              title={t("continuous_ocr.settings_btn")}
              aria-label={t("continuous_ocr.settings_btn")}
              onClick={() => {
                setSettingsOpen((v) => !v);
                setHistoryOpen(false);
              }}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              title={t("continuous_ocr.history_title")}
              aria-label={t("continuous_ocr.history_title")}
              onClick={() => {
                setHistoryOpen((v) => !v);
                setSettingsOpen(false);
              }}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <History className="h-3.5 w-3.5" />
            </button>

            {copyableText ? (
              <button
                type="button"
                title={t("common.copy")}
                aria-label={t("common.copy")}
                onClick={() => {
                  void invoke("set_clipboard", { text: copyableText }).catch(() => {});
                  void navigator.clipboard?.writeText(copyableText).catch(() => {});
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                }}
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-300 hover:bg-white/10 hover:text-white"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <ClipboardCopy className="h-3.5 w-3.5" />
                )}
              </button>
            ) : null}

            <button
              type="button"
              title={t("common.close")}
              aria-label={t("common.close")}
              onClick={handleClose}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Main Caption Area or Inline Settings/History */}
        <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5">
          {settingsOpen ? (
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">
                  {t("continuous_ocr.ocr_engine_label")}
                </span>
                <select
                  value={providerId}
                  onChange={(e) => setProviderId(e.target.value)}
                  className="h-7 rounded border border-white/15 bg-black/50 px-1.5 text-white outline-none"
                >
                  {ocrProviders.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-slate-400">
                  {t("continuous_ocr.target_lang_label")}
                </span>
                <select
                  value={toLangId}
                  onChange={(e) => setToLangId(Number(e.target.value))}
                  className="h-7 rounded border border-white/15 bg-black/50 px-1.5 text-white outline-none"
                >
                  {targetLanguages.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-slate-400">
                  {t("continuous_ocr.interval_label")}
                </span>
                <select
                  value={settings.intervalMs}
                  onChange={(e) => updateSettings({ intervalMs: Number(e.target.value) })}
                  className="h-7 rounded border border-white/15 bg-black/50 px-1.5 text-white outline-none"
                >
                  {CONTINUOUS_INTERVAL_OPTIONS.map((ms) => (
                    <option key={ms} value={ms}>
                      {ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-slate-400">
                  {t("continuous_ocr.sensitivity_label")}
                </span>
                <select
                  value={settings.sensitivity}
                  onChange={(e) =>
                    updateSettings({ sensitivity: e.target.value as DiffSensitivity })
                  }
                  className="h-7 rounded border border-white/15 bg-black/50 px-1.5 text-white outline-none"
                >
                  <option value="high">{t("continuous_ocr.sensitivity_high")}</option>
                  <option value="balanced">
                    {t("continuous_ocr.sensitivity_balanced")}
                  </option>
                  <option value="low">{t("continuous_ocr.sensitivity_low")}</option>
                </select>
              </label>

              <label className="col-span-2 flex cursor-pointer items-center justify-between pt-1">
                <span className="text-slate-200">
                  {t("continuous_ocr.auto_switch_label")}
                </span>
                <input
                  type="checkbox"
                  checked={settings.autoSwitchProfiles}
                  onChange={(e) =>
                    updateSettings({ autoSwitchProfiles: e.target.checked })
                  }
                  className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
                />
              </label>
            </div>
          ) : historyOpen ? (
            <div className="space-y-1.5 text-xs">
              {history.length === 0 ? (
                <p className="text-slate-400">{t("continuous_ocr.empty_history")}</p>
              ) : (
                history.slice(0, 12).map((item) => (
                  <div
                    key={item.id}
                    className="rounded border border-white/10 bg-white/5 px-2.5 py-1.5"
                  >
                    {item.roiLabel ? (
                      <span
                        style={{ color: item.roiColorHex ?? "#34d399" }}
                        className="mb-0.5 block text-[10px] font-bold uppercase"
                      >
                        {item.roiLabel}
                      </span>
                    ) : null}
                    <p className="font-medium text-white">{item.translatedText}</p>
                    <p className="text-[11px] text-slate-400">{item.sourceText}</p>
                  </div>
                ))
              )}
            </div>
          ) : !hasScanTargets ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <p className="text-xs text-slate-300">
                {t("continuous_ocr.no_region_selected")}
              </p>
              <button
                type="button"
                onClick={handleReselect}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--hibi-accent)] px-3 text-xs font-medium text-[var(--hibi-accent-fg)]"
              >
                <Crop className="h-3.5 w-3.5" />
                <span>{t("continuous_ocr.reselect_area_btn")}</span>
              </button>
            </div>
          ) : lastError ? (
            <p className="text-xs text-rose-300">{lastError}</p>
          ) : activeProfileRois.length > 1 ? (
            <div className="space-y-2 select-text">
              {activeProfileRois.map((roi) => {
                const entry = latestByRoi[roi.id];
                return (
                  <div
                    key={roi.id}
                    className="border-b border-white/10 pb-1.5 last:border-b-0 last:pb-0"
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: roi.colorHex }}
                      />
                      <span
                        style={{ color: roi.colorHex }}
                        className="text-[10px] font-bold uppercase tracking-wide"
                      >
                        {roi.label}
                      </span>
                    </div>
                    {entry ? (
                      <>
                        <p
                          className={`mt-0.5 font-semibold tracking-tight text-white break-words ${getFontSizeClass(settings.fontSize)}`}
                        >
                          {entry.translatedText}
                        </p>
                        {settings.showSourceText ? (
                          <p className="mt-0.5 text-[11px] text-slate-300 break-words">
                            {entry.sourceText}
                          </p>
                        ) : null}
                      </>
                    ) : (
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        {t("continuous_ocr.waiting_for_text")}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          ) : latestEntry ? (
            <div className="select-text">
              <p
                className={`font-semibold tracking-tight text-white break-words ${getFontSizeClass(settings.fontSize)}`}
              >
                {latestEntry.translatedText}
              </p>
              {settings.showSourceText ? (
                <p className="mt-1 text-xs leading-snug text-slate-300 break-words">
                  {latestEntry.sourceText}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-slate-300">
              {t("continuous_ocr.waiting_for_text")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
