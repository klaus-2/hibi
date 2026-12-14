import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  FileAudio,
  Headphones,
  Mic,
  Monitor,
  PictureInPicture2,
  Play,
  Radio,
  Search,
  Settings,
  Square,
  Subtitles,
  Trash2,
  Volume2,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import { invokeTranslateStream } from "@/lib/tauri";
import { CAP_TRANSLATE } from "@/types/hibi";
import type { AiServiceConfig } from "@/types/ai";
import { ContinuousTranslationCache } from "@/lib/ocr/continuousOcrEngine";
import {
  exportCaptionsToSrt,
  exportCaptionsToTxt,
  exportCaptionsToVtt,
  formatTimestampShort,
  loadLiveCaptionsSettings,
  saveLiveCaptionsSettings,
  upsertLiveCaptionSegment,
  type LiveAudioSourceMode,
  type LiveCaptionFontSize,
  type LiveCaptionLayout,
  type LiveCaptionSegment,
  type LiveCaptionsSettings,
  type LiveCaptionTheme,
  type VadSensitivity,
} from "@/lib/audio/liveCaptionsEngine";
import {
  LIVE_CAPTION_DEMO_SCENES,
  LiveAudioPipeline,
  LiveDemoCaptionRunner,
  captureMicrophoneStream,
  captureSystemAudioStream,
  isDisplayAudioCaptureAvailable,
  isDocumentPipSupported,
  isSpeechRecognitionAvailable,
  openFloatingSubtitlePipWindow,
  type LiveAudioTelemetry,
  type LiveDemoScene,
  type LiveTranscriptEmission,
} from "@/lib/audio/liveCaptionsRunner";

const EMPTY_BARS = new Array<number>(28).fill(0.04);

const INITIAL_TELEMETRY: LiveAudioTelemetry = {
  rms: 0,
  dbFs: -90,
  thresholdRms: 0.015,
  noiseFloorRms: 0.008,
  vadState: "silence",
  bars: EMPTY_BARS,
  isTranscribing: false,
};

function triggerTextDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getFontClasses(size: LiveCaptionFontSize): { primary: string; secondary: string } {
  if (size === "sm") {
    return { primary: "text-base sm:text-lg", secondary: "text-xs sm:text-sm" };
  }
  if (size === "lg") {
    return { primary: "text-xl sm:text-2xl", secondary: "text-sm sm:text-base" };
  }
  return { primary: "text-lg sm:text-xl", secondary: "text-xs sm:text-sm" };
}

function getThemeColors(theme: LiveCaptionTheme, opacity: number): {
  bg: string;
  border: string;
  primaryText: string;
  secondaryText: string;
} {
  if (theme === "contrast") {
    return {
      bg: `rgba(0, 0, 0, ${Math.min(1, opacity + 0.08).toFixed(2)})`,
      border: "rgba(250, 204, 21, 0.55)",
      primaryText: "#FEF08A",
      secondaryText: "#F8FAFC",
    };
  }
  if (theme === "glass") {
    return {
      bg: `rgba(17, 20, 30, ${Math.max(0.45, opacity - 0.14).toFixed(2)})`,
      border: "rgba(255, 255, 255, 0.18)",
      primaryText: "#FFFFFF",
      secondaryText: "rgba(226, 232, 240, 0.84)",
    };
  }
  return {
    bg: `rgba(8, 10, 16, ${opacity.toFixed(2)})`,
    border: "rgba(255, 255, 255, 0.12)",
    primaryText: "#F8FAFC",
    secondaryText: "rgba(203, 213, 225, 0.78)",
  };
}

export function LiveCaptionsView() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const setActiveTab = useHibiStore((s) => s.setActiveTab);
  const showToast = useHibiStore((s) => s.showToast);

  const [settings, setSettings] = useState<LiveCaptionsSettings>(() =>
    loadLiveCaptionsSettings()
  );
  const [sourceMode, setSourceMode] = useState<LiveAudioSourceMode>("system");
  const [fromLangId, setFromLangId] = useState<number>(
    () => (options?.General?.LanguageFrom && options.General.LanguageFrom > 0 ? options.General.LanguageFrom : 1)
  );
  const [toLangId, setToLangId] = useState<number>(
    () => (options?.General?.LanguageTo && options.General.LanguageTo > 1 ? options.General.LanguageTo : 44)
  );

  const translationServices = useMemo(
    () => (boot?.services ?? []).filter((svc) => (svc.capabilities & CAP_TRANSLATE) !== 0),
    [boot?.services]
  );

  const [serviceId, setServiceId] = useState<number>(() => {
    const active = options?.General?.ActiveServices ?? [];
    if (active.length > 0) return active[0];
    return 1;
  });

  useEffect(() => {
    if (translationServices.length === 0) return;
    if (!translationServices.some((s) => s.id === serviceId)) {
      setServiceId(translationServices[0].id);
    }
  }, [serviceId, translationServices]);

  const sttServices = useMemo<AiServiceConfig[]>(() => {
    const all = options?.AiServices?.services ?? [];
    return all.filter((svc) => svc.capability === "stt" && svc.enabled);
  }, [options?.AiServices?.services]);

  const resolvedSttEngine = useMemo<{
    service: AiServiceConfig | null;
    useBrowserSpeech: boolean;
    label: string;
  }>(() => {
    if (settings.sttEngineId === "browser-speech") {
      return {
        service: null,
        useBrowserSpeech: true,
        label: t("live_captions.engine_browser_speech"),
      };
    }

    if (settings.sttEngineId !== "auto") {
      const explicit = sttServices.find((s) => s.id === settings.sttEngineId);
      if (explicit) {
        return {
          service: explicit,
          useBrowserSpeech: false,
          label: explicit.name,
        };
      }
    }

    if (sttServices.length > 0) {
      // Prefer real-time Deepgram WebSocket first, then Local Whisper / Groq / Gemini
      const preferred =
        sttServices.find((s) => s.apiFormat === "deepgram" && s.apiKey.trim()) ??
        sttServices.find((s) => s.apiFormat === "openai-whisper") ??
        sttServices[0];
      return {
        service: preferred,
        useBrowserSpeech: false,
        label: preferred.name,
      };
    }

    if (isSpeechRecognitionAvailable()) {
      return {
        service: null,
        useBrowserSpeech: true,
        label: t("live_captions.engine_browser_speech"),
      };
    }

    return {
      service: null,
      useBrowserSpeech: false,
      label: t("live_captions.engine_unconfigured"),
    };
  }, [settings.sttEngineId, sttServices, t]);

  const fromLangCode = useMemo(() => {
    const lang = (boot?.languages ?? []).find((l) => l.id === fromLangId);
    return lang?.code ?? "auto";
  }, [boot?.languages, fromLangId]);

  const [isRunning, setIsRunning] = useState(false);
  const [activeDemoId, setActiveDemoId] = useState<LiveDemoScene["id"] | null>(null);
  const [telemetry, setTelemetry] = useState<LiveAudioTelemetry>(INITIAL_TELEMETRY);
  const [segments, setSegments] = useState<LiveCaptionSegment[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [pipOpen, setPipOpen] = useState(false);
  const [mediaFileUrl, setMediaFileUrl] = useState<string | null>(null);
  const [mediaFileName, setMediaFileName] = useState<string>("");

  const pipelineRef = useRef<LiveAudioPipeline | null>(null);
  const demoRunnerRef = useRef<LiveDemoCaptionRunner | null>(null);
  const translationCacheRef = useRef(new ContinuousTranslationCache(400));
  const segmentAbortRef = useRef<Map<string, AbortController>>(new Map());
  const interimThrottleRef = useRef<Map<string, number>>(new Map());
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaElRef = useRef<HTMLAudioElement | null>(null);
  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastUiTelemetryAtRef = useRef<number>(0);
  const lastVadStateRef = useRef<"silence" | "speech">("silence");
  const pipWinRef = useRef<Window | null>(null);
  const pipNodesRef = useRef<{
    root: HTMLDivElement;
    source: HTMLDivElement;
    translated: HTMLDivElement;
  } | null>(null);

  const fromLangIdRef = useRef(fromLangId);
  const toLangIdRef = useRef(toLangId);
  const serviceIdRef = useRef(serviceId);
  fromLangIdRef.current = fromLangId;
  toLangIdRef.current = toLangId;
  serviceIdRef.current = serviceId;

  const updateSettings = useCallback((patch: Partial<LiveCaptionsSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveLiveCaptionsSettings(next);
      return next;
    });
  }, []);

  useEffect(() => {
    pipelineRef.current?.setSensitivity(settings.vadSensitivity);
    demoRunnerRef.current?.setSensitivity(settings.vadSensitivity);
  }, [settings.vadSensitivity]);

  const drawSpectrumCanvas = useCallback(
    (bars: readonly number[], vadState: "silence" | "speech", active: boolean) => {
      const canvas = spectrumCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const count = Math.max(1, bars.length);
      const gap = 3;
      const barW = Math.max(2, (w - gap * (count - 1)) / count);
      ctx.fillStyle =
        active && vadState === "speech"
          ? "#FF5C8A"
          : active
            ? "rgba(148, 163, 184, 0.48)"
            : "rgba(148, 163, 184, 0.22)";

      for (let i = 0; i < count; i++) {
        const lvl = Math.max(0.08, Math.min(1, bars[i] ?? 0.08));
        const barH = Math.max(3, Math.round(lvl * h));
        const x = i * (barW + gap);
        const y = h - barH;
        ctx.fillRect(x, y, barW, barH);
      }
    },
    []
  );

  const handleTelemetry = useCallback(
    (next: LiveAudioTelemetry) => {
      drawSpectrumCanvas(next.bars, next.vadState, true);
      const now = performance.now();
      const stateChanged = next.vadState !== lastVadStateRef.current;
      if (stateChanged || now - lastUiTelemetryAtRef.current >= 180) {
        lastUiTelemetryAtRef.current = now;
        lastVadStateRef.current = next.vadState;
        setTelemetry(next);
      }
    },
    [drawSpectrumCanvas]
  );

  useEffect(() => {
    if (!isRunning) {
      drawSpectrumCanvas(EMPTY_BARS, "silence", false);
    }
  }, [drawSpectrumCanvas, isRunning]);

  const stopSession = useCallback(() => {
    pipelineRef.current?.stop();
    pipelineRef.current = null;
    demoRunnerRef.current?.stop();
    demoRunnerRef.current = null;
    for (const ctrl of segmentAbortRef.current.values()) {
      ctrl.abort();
    }
    segmentAbortRef.current.clear();
    interimThrottleRef.current.clear();
    lastVadStateRef.current = "silence";
    setIsRunning(false);
    setActiveDemoId(null);
    setTelemetry(INITIAL_TELEMETRY);
    drawSpectrumCanvas(EMPTY_BARS, "silence", false);
  }, [drawSpectrumCanvas]);

  useEffect(() => {
    return () => {
      stopSession();
      if (pipWinRef.current && !pipWinRef.current.closed) {
        pipWinRef.current.close();
      }
      if (mediaFileUrl) {
        URL.revokeObjectURL(mediaFileUrl);
      }
    };
  }, [mediaFileUrl, stopSession]);

  const translateCaptionEmission = useCallback(
    async (
      emission: LiveTranscriptEmission,
      overrideFromLangId?: number
    ): Promise<void> => {
      const cleaned = emission.text.trim();
      if (!cleaned) return;

      const curFrom = overrideFromLangId ?? fromLangIdRef.current;
      const curTo = toLangIdRef.current;
      const curService = serviceIdRef.current;

      // Throttle interim translation requests to keep latency crisp without flooding
      if (!emission.isFinal) {
        const lastAt = interimThrottleRef.current.get(emission.segmentId) ?? 0;
        const now = Date.now();
        if (now - lastAt < 520) {
          setSegments((prev) => {
            const existing = prev.find((s) => s.id === emission.segmentId);
            return upsertLiveCaptionSegment(prev, {
              id: emission.segmentId,
              startedAtMs: emission.startedAtMs,
              endedAtMs: emission.endedAtMs,
              sourceText: cleaned,
              translatedText: existing?.translatedText ?? "",
              isFinal: false,
              isTranslating: existing?.isTranslating ?? false,
              engineLabel: emission.engineLabel,
              latencyMs: existing?.latencyMs ?? null,
              confidence: emission.confidence,
            });
          });
          return;
        }
        interimThrottleRef.current.set(emission.segmentId, now);
      }

      const cached = translationCacheRef.current.get(cleaned, curTo, curService);
      if (cached) {
        setSegments((prev) =>
          upsertLiveCaptionSegment(prev, {
            id: emission.segmentId,
            startedAtMs: emission.startedAtMs,
            endedAtMs: emission.endedAtMs,
            sourceText: cleaned,
            translatedText: cached,
            isFinal: emission.isFinal,
            isTranslating: false,
            engineLabel: emission.engineLabel,
            latencyMs: 0,
            confidence: emission.confidence,
          })
        );
        return;
      }

      // Cancel any stale in-flight translation for this same segment
      const prevCtrl = segmentAbortRef.current.get(emission.segmentId);
      if (prevCtrl) prevCtrl.abort();
      const ctrl = new AbortController();
      segmentAbortRef.current.set(emission.segmentId, ctrl);

      setSegments((prev) => {
        const existing = prev.find((s) => s.id === emission.segmentId);
        return upsertLiveCaptionSegment(prev, {
          id: emission.segmentId,
          startedAtMs: emission.startedAtMs,
          endedAtMs: emission.endedAtMs,
          sourceText: cleaned,
          translatedText: existing?.translatedText ?? "",
          isFinal: emission.isFinal,
          isTranslating: true,
          engineLabel: emission.engineLabel,
          latencyMs: existing?.latencyMs ?? null,
          confidence: emission.confidence,
        });
      });

      const started = performance.now();
      try {
        const out = await invokeTranslateStream(
          {
            serviceId: curService,
            text: cleaned,
            fromLang: curFrom,
            toLang: curTo,
            signal: ctrl.signal,
          },
          {
            onProgress: (progress) => {
              if (ctrl.signal.aborted) return;
              setSegments((prev) =>
                upsertLiveCaptionSegment(prev, {
                  id: emission.segmentId,
                  startedAtMs: emission.startedAtMs,
                  endedAtMs: emission.endedAtMs,
                  sourceText: cleaned,
                  translatedText: progress.text,
                  isFinal: emission.isFinal,
                  isTranslating: true,
                  engineLabel: emission.engineLabel,
                  latencyMs: Math.round(progress.ttftMs),
                  confidence: emission.confidence,
                })
              );
            },
          }
        );

        if (ctrl.signal.aborted) return;
        const elapsedMs = Math.max(1, Math.round(performance.now() - started));
        const finalTranslation = (out.translation || "").trim() || cleaned;
        if (emission.isFinal) {
          translationCacheRef.current.set(cleaned, curTo, curService, finalTranslation);
        }

        setSegments((prev) =>
          upsertLiveCaptionSegment(prev, {
            id: emission.segmentId,
            startedAtMs: emission.startedAtMs,
            endedAtMs: emission.endedAtMs,
            sourceText: cleaned,
            translatedText: finalTranslation,
            isFinal: emission.isFinal,
            isTranslating: false,
            engineLabel: emission.engineLabel,
            latencyMs: elapsedMs,
            confidence: emission.confidence,
          })
        );
      } catch (err: unknown) {
        if (ctrl.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        setSegments((prev) =>
          upsertLiveCaptionSegment(prev, {
            id: emission.segmentId,
            startedAtMs: emission.startedAtMs,
            endedAtMs: emission.endedAtMs,
            sourceText: cleaned,
            translatedText: cleaned,
            isFinal: emission.isFinal,
            isTranslating: false,
            engineLabel: emission.engineLabel,
            latencyMs: null,
            confidence: emission.confidence,
          })
        );
        setErrorBanner(msg);
      } finally {
        if (segmentAbortRef.current.get(emission.segmentId) === ctrl) {
          segmentAbortRef.current.delete(emission.segmentId);
        }
      }
    },
    []
  );

  const mapPipelineError = useCallback(
    (code: string): string => {
      if (code === "SYSTEM_AUDIO_UNSUPPORTED") {
        return t("live_captions.err_system_unsupported");
      }
      if (code === "SYSTEM_AUDIO_NO_AUDIO_TRACK") {
        return t("live_captions.err_no_audio_track");
      }
      if (code === "MIC_AUDIO_UNSUPPORTED") {
        return t("live_captions.err_mic_unsupported");
      }
      if (code === "BROWSER_SPEECH_UNSUPPORTED") {
        return t("live_captions.err_speech_unsupported");
      }
      if (code === "DEEPGRAM_WS_ERROR") {
        return t("live_captions.err_deepgram_ws");
      }
      if (code === "WEB_AUDIO_UNSUPPORTED") {
        return t("live_captions.err_web_audio");
      }
      return code;
    },
    [t]
  );

  const startLiveCapture = useCallback(
    async (explicitMode?: LiveAudioSourceMode) => {
      const mode = explicitMode ?? sourceMode;
      setSourceMode(mode);
      stopSession();
      setErrorBanner(null);

      if (mode === "system" && !resolvedSttEngine.service) {
        setErrorBanner(t("live_captions.err_system_needs_stt"));
        return;
      }

      if (mode === "file") {
        const audioEl = mediaElRef.current;
        if (!audioEl || !mediaFileUrl) {
          fileInputRef.current?.click();
          return;
        }
        if (!resolvedSttEngine.service) {
          setErrorBanner(t("live_captions.err_system_needs_stt"));
          return;
        }
        const captureStreamFn: unknown = Reflect.get(audioEl, "captureStream");
        if (typeof captureStreamFn !== "function") {
          setErrorBanner(t("live_captions.err_file_capture_unsupported"));
          return;
        }
        try {
          await audioEl.play();
          const stream = captureStreamFn.call(audioEl) as MediaStream;
          const pipeline = new LiveAudioPipeline({
            stream,
            sttService: resolvedSttEngine.service,
            useBrowserSpeech: false,
            fromLang: fromLangCode,
            sensitivity: settings.vadSensitivity,
            callbacks: {
              onTelemetry: handleTelemetry,
              onTranscript: (em) => void translateCaptionEmission(em),
              onError: (msg) => setErrorBanner(mapPipelineError(msg)),
              onStreamEnded: () => setIsRunning(false),
            },
          });
          pipelineRef.current = pipeline;
          pipeline.start();
          setIsRunning(true);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setErrorBanner(mapPipelineError(msg));
        }
        return;
      }

      try {
        const stream =
          mode === "system"
            ? await captureSystemAudioStream()
            : await captureMicrophoneStream();

        const pipeline = new LiveAudioPipeline({
          stream,
          sttService: resolvedSttEngine.service,
          useBrowserSpeech: mode === "mic" && resolvedSttEngine.useBrowserSpeech,
          fromLang: fromLangCode,
          sensitivity: settings.vadSensitivity,
          callbacks: {
            onTelemetry: handleTelemetry,
            onTranscript: (em) => void translateCaptionEmission(em),
            onError: (msg) => setErrorBanner(mapPipelineError(msg)),
            onStreamEnded: () => {
              setIsRunning(false);
              setTelemetry(INITIAL_TELEMETRY);
            },
          },
        });
        pipelineRef.current = pipeline;
        pipeline.start();
        setIsRunning(true);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes("notallowed") || msg.toLowerCase().includes("denied")) {
          setErrorBanner(t("live_captions.err_permission_denied"));
        } else {
          setErrorBanner(mapPipelineError(msg));
        }
      }
    },
    [
      fromLangCode,
      handleTelemetry,
      mapPipelineError,
      mediaFileUrl,
      resolvedSttEngine,
      settings.vadSensitivity,
      sourceMode,
      stopSession,
      t,
      translateCaptionEmission,
    ]
  );

  const startDemoScene = useCallback(
    (sceneId: LiveDemoScene["id"]) => {
      stopSession();
      setErrorBanner(null);
      setSourceMode("demo");
      setActiveDemoId(sceneId);
      setSegments([]);

      const scene = LIVE_CAPTION_DEMO_SCENES[sceneId];
      const prefix = scene.fromLang.toLowerCase();
      const matchedLang = (boot?.languages ?? []).find((l) => {
        const code = (l.code || "").toLowerCase();
        return code === prefix || code.startsWith(`${prefix}-`);
      });
      const demoFromId = matchedLang ? matchedLang.id : 1;
      if (matchedLang) {
        setFromLangId(matchedLang.id);
      }

      const runner = new LiveDemoCaptionRunner(sceneId, settings.vadSensitivity, {
        onTelemetry: handleTelemetry,
        onTranscript: (em) => void translateCaptionEmission(em, demoFromId),
        onError: (msg) => setErrorBanner(msg),
        onStreamEnded: () => {
          setIsRunning(false);
          setActiveDemoId(null);
          setTelemetry(INITIAL_TELEMETRY);
        },
      });
      demoRunnerRef.current = runner;
      runner.start();
      setIsRunning(true);
    },
    [boot?.languages, handleTelemetry, settings.vadSensitivity, stopSession, translateCaptionEmission]
  );

  const handleFileSelected = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      if (mediaFileUrl) {
        URL.revokeObjectURL(mediaFileUrl);
      }
      const nextUrl = URL.createObjectURL(file);
      setMediaFileUrl(nextUrl);
      setMediaFileName(file.name);
      setSourceMode("file");
      setErrorBanner(null);
    },
    [mediaFileUrl]
  );

  const latestSegment = segments.length > 0 ? segments[segments.length - 1] : null;
  const previousSegment = segments.length > 1 ? segments[segments.length - 2] : null;

  // Auto-scroll transcript list
  useEffect(() => {
    if (settings.autoScroll && transcriptEndRef.current) {
      transcriptEndRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [segments.length, settings.autoScroll]);

  // Sync floating Document Picture-in-Picture window via safe textContent updates
  useEffect(() => {
    const nodes = pipNodesRef.current;
    const pipWin = pipWinRef.current;
    if (!nodes || !pipWin || pipWin.closed) return;

    const theme = getThemeColors(settings.captionTheme, settings.barOpacity);
    nodes.root.style.background = theme.bg;
    nodes.root.style.borderColor = theme.border;

    const fontPx =
      settings.fontSize === "sm" ? 16 : settings.fontSize === "lg" ? 24 : 20;
    nodes.translated.style.fontSize = `${fontPx}px`;
    nodes.translated.style.color = theme.primaryText;
    nodes.source.style.fontSize = `${Math.max(12, fontPx - 5)}px`;
    nodes.source.style.color = theme.secondaryText;
    nodes.source.style.display = settings.layout === "dual" ? "block" : "none";

    nodes.source.textContent = latestSegment?.sourceText ?? "";
    nodes.translated.textContent =
      latestSegment?.translatedText ||
      latestSegment?.sourceText ||
      t("live_captions.pip_waiting");
  }, [
    latestSegment,
    settings.barOpacity,
    settings.captionTheme,
    settings.fontSize,
    settings.layout,
    t,
  ]);

  const handleTogglePip = useCallback(async () => {
    if (pipWinRef.current && !pipWinRef.current.closed) {
      pipWinRef.current.close();
      pipWinRef.current = null;
      pipNodesRef.current = null;
      setPipOpen(false);
      return;
    }

    try {
      const pipWin = await openFloatingSubtitlePipWindow();
      if (!pipWin) {
        showToast(t("live_captions.pip_unsupported"), "warning");
        return;
      }

      const root = pipWin.document.createElement("div");
      root.style.cssText =
        "box-sizing:border-box;width:100%;height:100vh;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:14px 20px;text-align:center;border:1px solid rgba(255,255,255,0.14);gap:6px;";

      const sourceEl = pipWin.document.createElement("div");
      sourceEl.style.cssText = "line-height:1.3;opacity:0.85;max-width:100%;word-break:break-word;";

      const translatedEl = pipWin.document.createElement("div");
      translatedEl.style.cssText =
        "font-weight:700;line-height:1.28;max-width:100%;word-break:break-word;";

      root.appendChild(sourceEl);
      root.appendChild(translatedEl);
      pipWin.document.body.appendChild(root);

      pipWin.addEventListener("pagehide", () => {
        pipWinRef.current = null;
        pipNodesRef.current = null;
        setPipOpen(false);
      });

      pipWinRef.current = pipWin;
      pipNodesRef.current = { root, source: sourceEl, translated: translatedEl };
      setPipOpen(true);
    } catch {
      showToast(t("live_captions.pip_unsupported"), "warning");
    }
  }, [showToast, t]);

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return segments;
    return segments.filter(
      (seg) =>
        seg.sourceText.toLowerCase().includes(q) ||
        seg.translatedText.toLowerCase().includes(q)
    );
  }, [searchQuery, segments]);

  const handleCopySegment = useCallback(
    async (seg: LiveCaptionSegment) => {
      const text =
        settings.layout === "dual" && seg.translatedText && seg.translatedText !== seg.sourceText
          ? `${seg.translatedText}\n${seg.sourceText}`
          : seg.translatedText || seg.sourceText;
      try {
        await navigator.clipboard.writeText(text);
        setCopiedId(seg.id);
        window.setTimeout(() => setCopiedId((cur) => (cur === seg.id ? null : cur)), 1400);
      } catch {
        showToast(t("live_captions.copy_failed"), "warning");
      }
    },
    [settings.layout, showToast, t]
  );

  const handleExport = useCallback(
    (format: "srt" | "vtt" | "txt") => {
      if (segments.length === 0) return;
      const exportMode = settings.layout === "dual" ? "dual" : "translated";
      if (format === "srt") {
        triggerTextDownload(
          "hibi-live-captions.srt",
          exportCaptionsToSrt(segments, exportMode),
          "application/x-subrip;charset=utf-8"
        );
      } else if (format === "vtt") {
        triggerTextDownload(
          "hibi-live-captions.vtt",
          exportCaptionsToVtt(segments, exportMode),
          "text/vtt;charset=utf-8"
        );
      } else {
        triggerTextDownload(
          "hibi-live-captions.txt",
          exportCaptionsToTxt(segments, exportMode),
          "text/plain;charset=utf-8"
        );
      }
      showToast(t("live_captions.export_done", { format: format.toUpperCase() }), "success");
    },
    [segments, settings.layout, showToast, t]
  );

  const themeColors = getThemeColors(settings.captionTheme, settings.barOpacity);
  const fontClasses = getFontClasses(settings.fontSize);
  const pipSupported = isDocumentPipSupported();
  const displayAudioSupported = isDisplayAudioCaptureAvailable();
  const lastLatency = latestSegment?.latencyMs ?? null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--hibi-bg)] text-[var(--hibi-text)]">
      {/* Hidden local audio/video file picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,video/*"
        className="hidden"
        onChange={handleFileSelected}
      />

      {/* Top Single-Row Compact Workspace Toolbar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span
              className="flex h-7 w-7 items-center justify-center rounded-lg"
              style={{
                background: "rgba(255, 92, 138, 0.14)",
                color: "#FF5C8A",
                border: "1px solid rgba(255, 92, 138, 0.3)",
              }}
            >
              <Subtitles className="h-4 w-4" />
            </span>
            <h1 className="text-sm font-semibold tracking-tight text-[var(--hibi-text)]">
              {t("live_captions.title")}
            </h1>
          </div>

          {/* Source Mode Segmented Control */}
          <div className="flex items-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] p-0.5 text-xs">
            {(
              [
                { id: "system", icon: Monitor, label: t("live_captions.source_system") },
                { id: "mic", icon: Mic, label: t("live_captions.source_mic") },
                { id: "file", icon: FileAudio, label: t("live_captions.source_file") },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = sourceMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    if (isRunning) stopSession();
                    setSourceMode(opt.id);
                    if (opt.id === "file" && !mediaFileUrl) {
                      fileInputRef.current?.click();
                    }
                  }}
                  className="flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors"
                  style={
                    active
                      ? {
                          background: "var(--hibi-surface)",
                          color: "var(--hibi-text)",
                          boxShadow: "0 1px 2px rgba(0,0,0,0.18)",
                        }
                      : { color: "var(--hibi-text-muted)" }
                  }
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Language Pair + STT & Translation Engine Selectors */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-1">
            <select
              aria-label={t("live_captions.from_lang")}
              value={fromLangId}
              onChange={(e) => setFromLangId(Number(e.target.value))}
              className="max-w-[115px] bg-transparent text-xs font-medium text-[var(--hibi-text)] outline-none"
            >
              {(boot?.languages ?? [])
                .filter((lang) => lang.id !== 0)
                .map((lang) => (
                  <option
                    key={lang.id}
                    value={lang.id}
                    className="bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
                  >
                    {lang.name}
                  </option>
                ))}
            </select>
            <ArrowRight className="h-3 w-3 shrink-0 text-[var(--hibi-text-muted)]" />
            <select
              aria-label={t("live_captions.to_lang")}
              value={toLangId}
              onChange={(e) => setToLangId(Number(e.target.value))}
              className="max-w-[115px] bg-transparent text-xs font-medium text-[var(--hibi-text)] outline-none"
            >
              {(boot?.languages ?? [])
                .filter((lang) => lang.id > 1)
                .map((lang) => (
                  <option
                    key={lang.id}
                    value={lang.id}
                    className="bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
                  >
                    {lang.name}
                  </option>
                ))}
            </select>
          </div>

          <select
            aria-label={t("live_captions.stt_engine")}
            value={settings.sttEngineId}
            onChange={(e) => updateSettings({ sttEngineId: e.target.value })}
            className="max-w-[155px] rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--hibi-text)] outline-none"
          >
            <option value="auto" className="bg-[var(--hibi-surface)] text-[var(--hibi-text)]">
              {t("live_captions.stt_auto")} ({resolvedSttEngine.label})
            </option>
            {sttServices.map((svc) => (
              <option
                key={svc.id}
                value={svc.id}
                className="bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
              >
                {svc.name}
              </option>
            ))}
            <option
              value="browser-speech"
              className="bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
            >
              {t("live_captions.engine_browser_speech")}
            </option>
          </select>

          <select
            aria-label={t("live_captions.translation_engine")}
            value={serviceId}
            onChange={(e) => setServiceId(Number(e.target.value))}
            className="max-w-[140px] rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--hibi-text)] outline-none"
          >
            {translationServices.map((svc) => (
              <option
                key={svc.id}
                value={svc.id}
                className="bg-[var(--hibi-surface)] text-[var(--hibi-text)]"
              >
                {svc.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void handleTogglePip()}
            disabled={!pipSupported}
            title={
              pipSupported
                ? t("live_captions.pip_tooltip")
                : t("live_captions.pip_unsupported")
            }
            className="flex items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-surface-3)] disabled:opacity-45"
          >
            <PictureInPicture2 className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">
              {pipOpen ? t("live_captions.pip_close") : t("live_captions.pip_open")}
            </span>
          </button>

          {isRunning ? (
            <button
              type="button"
              onClick={stopSession}
              className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90"
              style={{ background: "#E11D48" }}
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>{t("live_captions.stop_btn")}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void startLiveCapture()}
              className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90"
              style={{ background: "var(--hibi-accent)" }}
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>{t("live_captions.start_btn")}</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,1fr)_350px]">
        {/* Left Dominant Focal Stage: Dual Subtitle Bar + Live VAD Audio Strip */}
        <section className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4 sm:p-5">
          {errorBanner && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              <span>{errorBanner}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab("settings")}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-400/40 bg-rose-500/15 px-2.5 py-1 font-medium text-rose-100 hover:bg-rose-500/25"
                >
                  <Settings className="h-3 w-3" />
                  <span>{t("live_captions.configure_stt_btn")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setErrorBanner(null)}
                  className="text-rose-200/80 hover:text-rose-100"
                >
                  {t("common.close")}
                </button>
              </div>
            </div>
          )}

          {/* Local Media File Player when in File Mode */}
          {sourceMode === "file" && mediaFileUrl && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-xs font-medium text-[var(--hibi-text)]">
                <FileAudio className="h-4 w-4 text-[var(--hibi-accent)]" />
                <span className="truncate max-w-[240px]">{mediaFileName}</span>
              </div>
              <audio
                ref={mediaElRef}
                src={mediaFileUrl}
                controls
                className="h-8 flex-1 min-w-[200px]"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2.5 py-1 text-xs font-medium text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              >
                {t("live_captions.change_file")}
              </button>
            </div>
          )}

          {/* Live VAD Spectrum & Telemetry Strip */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <Volume2
                className="h-4 w-4 shrink-0"
                style={{
                  color:
                    telemetry.vadState === "speech"
                      ? "#FF5C8A"
                      : "var(--hibi-text-muted)",
                }}
              />
              {/* 28-bar zero-rerender canvas frequency & VAD meter */}
              <canvas
                ref={spectrumCanvasRef}
                width={392}
                height={32}
                aria-label={t("live_captions.vad_meter_label")}
                className="h-8 w-full min-w-[140px] flex-1"
              />
            </div>

            {/* Clean Unboxed Tabular Stats */}
            <div className="flex shrink-0 items-center gap-4 text-xs tabular-nums">
              <div className="flex flex-col">
                <span className="text-[10px] uppercase tracking-wider text-[var(--hibi-text-muted)]">
                  {t("live_captions.vad_label")}
                </span>
                <span
                  className="font-semibold"
                  style={{
                    color:
                      !isRunning
                        ? "var(--hibi-text-muted)"
                        : telemetry.vadState === "speech"
                          ? "#FF5C8A"
                          : "var(--hibi-text)",
                  }}
                >
                  {!isRunning
                    ? t("live_captions.vad_idle")
                    : telemetry.vadState === "speech"
                      ? t("live_captions.vad_speech")
                      : t("live_captions.vad_silence")}
                </span>
              </div>

              <div className="h-6 w-px bg-[var(--hibi-border)]" />

              <div className="flex flex-col">
                <span className="text-[10px] uppercase tracking-wider text-[var(--hibi-text-muted)]">
                  {t("live_captions.level_label")}
                </span>
                <span className="font-semibold text-[var(--hibi-text)]">
                  {isRunning ? `${Math.round(telemetry.dbFs)} dB` : "--"}
                </span>
              </div>

              <div className="h-6 w-px bg-[var(--hibi-border)]" />

              <div className="flex flex-col">
                <span className="text-[10px] uppercase tracking-wider text-[var(--hibi-text-muted)]">
                  {t("live_captions.latency_label")}
                </span>
                <span className="font-semibold text-[var(--hibi-text)]">
                  {lastLatency !== null ? `${lastLatency} ms` : "--"}
                </span>
              </div>

              <div className="h-6 w-px bg-[var(--hibi-border)]" />

              <div className="flex flex-col">
                <span className="text-[10px] uppercase tracking-wider text-[var(--hibi-text-muted)]">
                  {t("live_captions.lines_label")}
                </span>
                <span className="font-semibold text-[var(--hibi-text)]">
                  {segments.length}
                </span>
              </div>
            </div>
          </div>

          {/* Dominant Focal Anchor: Dual-Language Live Subtitle Stage */}
          <div
            className="relative flex min-h-[340px] flex-1 flex-col justify-between overflow-hidden rounded-2xl border border-[var(--hibi-border)] p-5 sm:p-6"
            style={{
              background:
                "radial-gradient(circle at 50% 0%, rgba(255, 92, 138, 0.09), transparent 55%), linear-gradient(180deg, #0b0d14 0%, #07080d 100%)",
            }}
          >
            {/* Subtle Stage Top Context Row */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <div className="flex items-center gap-2">
                <Radio
                  className="h-3.5 w-3.5"
                  style={{ color: isRunning ? "#FF5C8A" : "#64748B" }}
                />
                <span className="font-medium text-slate-300">
                  {activeDemoId === "jp-stream"
                    ? t("live_captions.demo_jp_title")
                    : activeDemoId === "en-meeting"
                      ? t("live_captions.demo_en_title")
                      : isRunning
                        ? t("live_captions.status_capturing", {
                            engine: resolvedSttEngine.label,
                          })
                        : t("live_captions.stage_ready")}
                </span>
              </div>
              <span className="text-[11px] text-slate-400">
                {t("live_captions.pipeline_hint")}
              </span>
            </div>

            {/* Empty State Quick Actions OR Previous Line Context */}
            {segments.length === 0 && !isRunning ? (
              <div className="mx-auto my-auto flex max-w-xl flex-col items-center py-6 text-center">
                <div
                  className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl"
                  style={{
                    background: "rgba(255, 92, 138, 0.14)",
                    border: "1px solid rgba(255, 92, 138, 0.3)",
                    color: "#FF5C8A",
                  }}
                >
                  <Headphones className="h-6 w-6" />
                </div>
                <h2 className="text-base font-semibold text-slate-100 sm:text-lg">
                  {t("live_captions.empty_title")}
                </h2>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400 sm:text-sm">
                  {t("live_captions.empty_desc")}
                </p>

                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    disabled={!displayAudioSupported}
                    onClick={() => void startLiveCapture("system")}
                    className="inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45"
                    style={{ background: "var(--hibi-accent)" }}
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    <span>{t("live_captions.action_capture_system")}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void startLiveCapture("mic")}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/80 px-3.5 py-2 text-xs font-semibold text-slate-100 transition-colors hover:border-slate-500"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    <span>{t("live_captions.action_capture_mic")}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => startDemoScene("jp-stream")}
                    className="inline-flex items-center gap-2 rounded-xl border border-pink-500/35 bg-pink-500/12 px-3.5 py-2 text-xs font-semibold text-pink-200 transition-colors hover:bg-pink-500/20"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{t("live_captions.demo_jp_btn")}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => startDemoScene("en-meeting")}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/80 px-3.5 py-2 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-500"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{t("live_captions.demo_en_btn")}</span>
                  </button>
                </div>

                {sttServices.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("settings")}
                    className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 underline-offset-4 hover:text-slate-200 hover:underline"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>{t("live_captions.setup_byok_stt_hint")}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="mt-auto flex flex-col items-center gap-2.5 pt-6">
                {/* Faded Previous Subtitle Context */}
                {previousSegment && (
                  <div className="max-w-3xl text-center text-xs text-slate-400/75 sm:text-sm">
                    {previousSegment.translatedText || previousSegment.sourceText}
                  </div>
                )}

                {/* Dual-Language Broadcast Subtitle Bar */}
                <div
                  data-testid="live-dual-subtitle-bar"
                  className={`w-full max-w-3xl rounded-2xl border px-5 py-4 text-center shadow-xl ${
                    settings.captionTheme === "glass" ? "backdrop-blur-sm" : ""
                  }`}
                  style={{
                    background: themeColors.bg,
                    borderColor: themeColors.border,
                  }}
                >
                  {latestSegment ? (
                    <div className="space-y-1.5">
                      {settings.layout === "dual" && (
                        <p
                          className={`${fontClasses.secondary} leading-snug`}
                          style={{
                            color: themeColors.secondaryText,
                            fontStyle: latestSegment.isFinal ? "normal" : "italic",
                          }}
                        >
                          {latestSegment.sourceText}
                        </p>
                      )}
                      <p
                        className={`${fontClasses.primary} font-bold leading-snug tracking-tight`}
                        style={{ color: themeColors.primaryText }}
                      >
                        {latestSegment.translatedText || latestSegment.sourceText}
                      </p>
                    </div>
                  ) : (
                    <p className="text-sm text-slate-400">
                      {t("live_captions.listening_waiting")}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Quick Demo Switcher Row when active or populated */}
            {(segments.length > 0 || isRunning) && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => startDemoScene("jp-stream")}
                    className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/10"
                  >
                    {t("live_captions.demo_jp_btn")}
                  </button>
                  <button
                    type="button"
                    onClick={() => startDemoScene("en-meeting")}
                    className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/10"
                  >
                    {t("live_captions.demo_en_btn")}
                  </button>
                </div>

                {latestSegment && (
                  <span className="text-[11px] text-slate-400">
                    {latestSegment.engineLabel}
                    {latestSegment.isTranslating
                      ? ` · ${t("live_captions.translating_short")}`
                      : ""}
                  </span>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Right Panel: Compact Controls + Live Bilingual Transcript */}
        <aside className="flex min-h-0 flex-col border-t border-[var(--hibi-border)] bg-[var(--hibi-surface)] lg:border-l lg:border-t-0">
          {/* Compact VAD & Caption Style Controls */}
          <div className="shrink-0 space-y-3 border-b border-[var(--hibi-border)] p-3.5 text-xs">
            {/* VAD Sensitivity */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[var(--hibi-text-muted)]">
                  {t("live_captions.vad_sensitivity")}
                </span>
                <span className="text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                  {t(`live_captions.vad_${settings.vadSensitivity}`)}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] p-0.5">
                {(["sensitive", "balanced", "strict"] as VadSensitivity[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateSettings({ vadSensitivity: mode })}
                    className="rounded-md py-1 text-[11px] font-medium transition-colors"
                    style={
                      settings.vadSensitivity === mode
                        ? {
                            background: "var(--hibi-surface)",
                            color: "var(--hibi-text)",
                          }
                        : { color: "var(--hibi-text-muted)" }
                    }
                  >
                    {t(`live_captions.vad_${mode}`)}
                  </button>
                ))}
              </div>
            </div>

            {/* Caption Style + Font Size + Layout */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                  {t("live_captions.theme_label")}
                </span>
                <select
                  aria-label={t("live_captions.theme_label")}
                  value={settings.captionTheme}
                  onChange={(e) =>
                    updateSettings({ captionTheme: e.target.value as LiveCaptionTheme })
                  }
                  className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-1 text-xs text-[var(--hibi-text)] outline-none"
                >
                  <option value="cinema" className="bg-[var(--hibi-surface)]">
                    {t("live_captions.theme_cinema")}
                  </option>
                  <option value="glass" className="bg-[var(--hibi-surface)]">
                    {t("live_captions.theme_glass")}
                  </option>
                  <option value="contrast" className="bg-[var(--hibi-surface)]">
                    {t("live_captions.theme_contrast")}
                  </option>
                </select>
              </div>

              <div className="space-y-1">
                <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                  {t("live_captions.layout_label")}
                </span>
                <select
                  aria-label={t("live_captions.layout_label")}
                  value={settings.layout}
                  onChange={(e) =>
                    updateSettings({ layout: e.target.value as LiveCaptionLayout })
                  }
                  className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-1 text-xs text-[var(--hibi-text)] outline-none"
                >
                  <option value="dual" className="bg-[var(--hibi-surface)]">
                    {t("live_captions.layout_dual")}
                  </option>
                  <option value="translated-only" className="bg-[var(--hibi-surface)]">
                    {t("live_captions.layout_translated")}
                  </option>
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2.5">
              <div className="flex shrink-0 items-center gap-0.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] p-0.5">
                {(["sm", "md", "lg"] as LiveCaptionFontSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => updateSettings({ fontSize: sz })}
                    className="rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase"
                    style={
                      settings.fontSize === sz
                        ? {
                            background: "var(--hibi-surface)",
                            color: "var(--hibi-text)",
                          }
                        : { color: "var(--hibi-text-muted)" }
                    }
                  >
                    {sz}
                  </button>
                ))}
              </div>

              <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
                <span className="shrink-0">{t("live_captions.opacity_label")}</span>
                <input
                  type="range"
                  min={0.5}
                  max={1}
                  step={0.05}
                  value={settings.barOpacity}
                  onChange={(e) => updateSettings({ barOpacity: Number(e.target.value) })}
                  className="h-1.5 w-full min-w-0 flex-1 accent-[var(--hibi-accent)]"
                />
                <span className="w-8 shrink-0 text-right tabular-nums">
                  {Math.round(settings.barOpacity * 100)}%
                </span>
              </label>
            </div>
          </div>

          {/* Live Transcript Header + Search + Export */}
          <div className="shrink-0 space-y-2 border-b border-[var(--hibi-border)] px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-[var(--hibi-text)]">
                {t("live_captions.transcript_title")}
              </h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={segments.length === 0}
                  onClick={() => handleExport("srt")}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-1 text-[11px] font-medium text-[var(--hibi-text)] hover:bg-[var(--hibi-surface-3)] disabled:opacity-40"
                >
                  <Download className="h-3 w-3" />
                  <span>SRT</span>
                </button>
                <button
                  type="button"
                  disabled={segments.length === 0}
                  onClick={() => handleExport("vtt")}
                  className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-1 text-[11px] font-medium text-[var(--hibi-text)] hover:bg-[var(--hibi-surface-3)] disabled:opacity-40"
                >
                  VTT
                </button>
                <button
                  type="button"
                  disabled={segments.length === 0}
                  onClick={() => handleExport("txt")}
                  className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] px-2 py-1 text-[11px] font-medium text-[var(--hibi-text)] hover:bg-[var(--hibi-surface-3)] disabled:opacity-40"
                >
                  TXT
                </button>
                <button
                  type="button"
                  disabled={segments.length === 0}
                  onClick={() => setSegments([])}
                  title={t("live_captions.clear_transcript")}
                  className="rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] p-1 text-[var(--hibi-text-muted)] hover:text-rose-400 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("live_captions.search_placeholder")}
                className="w-full rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] py-1.5 pl-8 pr-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
              />
            </div>
          </div>

          {/* Scrollable Bilingual Transcript List */}
          <div className="hibi-scroll min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {filteredSegments.length === 0 ? (
              <div className="flex h-full min-h-[140px] flex-col items-center justify-center text-center text-xs text-[var(--hibi-text-muted)]">
                <Subtitles className="mb-2 h-5 w-5 opacity-50" />
                <span>{t("live_captions.transcript_empty")}</span>
              </div>
            ) : (
              filteredSegments.map((seg) => (
                <div
                  key={seg.id}
                  className="group rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface-2)] p-2.5 transition-colors hover:border-[var(--hibi-accent)]/40"
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[10px] tabular-nums text-[var(--hibi-text-muted)]">
                    <span>{formatTimestampShort(seg.startedAtMs)}</span>
                    <div className="flex items-center gap-1.5">
                      {seg.latencyMs !== null && <span>{seg.latencyMs}ms</span>}
                      <button
                        type="button"
                        onClick={() => void handleCopySegment(seg)}
                        aria-label={t("live_captions.copy_line")}
                        className="rounded p-0.5 text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      >
                        {copiedId === seg.id ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>
                  <p className="text-xs font-medium leading-snug text-[var(--hibi-text)]">
                    {seg.translatedText || seg.sourceText}
                  </p>
                  {settings.layout === "dual" && (
                    <p className="mt-1 text-[11px] leading-snug text-[var(--hibi-text-muted)]">
                      {seg.sourceText}
                    </p>
                  )}
                </div>
              ))
            )}
            <div ref={transcriptEndRef} />
          </div>
        </aside>
      </div>
    </div>
  );
}
