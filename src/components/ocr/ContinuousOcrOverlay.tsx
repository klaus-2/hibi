import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ArrowRightLeft,
  Check,
  ClipboardCopy,
  Crop,
  Download,
  ExternalLink,
  History,
  Monitor,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  ScanEye,
  Settings2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import { invoke } from "@/lib/tauri";
import { CAP_TRANSLATE } from "@/types/hibi";
import {
  buildOcrProviderOptions,
  resolveInitialOcrProviderId,
} from "@/lib/ocrWorkspace";
import {
  CONTINUOUS_INTERVAL_OPTIONS,
  ContinuousTranslationCache,
  appendCaptionEntry,
  applyNormalizedResizeHandle,
  clampNormalizedRegion,
  computeDownsampledLumaGrid,
  computeLumaDiffScore,
  createInitialStabilityState,
  evaluateFrameStability,
  formatCaptionsAsText,
  getSensitivityThresholds,
  loadContinuousOcrSettings,
  normalizedToPixelCrop,
  prepareCroppedCanvasForOcr,
  saveContinuousOcrSettings,
  shouldRetranslateOcrText,
  type ContinuousCaptionEntry,
  type ContinuousDisplayMode,
  type ContinuousFontSize,
  type ContinuousOcrSettings,
  type ContinuousPipelinePhase,
  type ContinuousPreprocessMode,
  type DiffSensitivity,
  type FrameStabilityState,
  type NormalizedRegion,
  type ResizeHandleDir,
} from "@/lib/ocr/continuousOcrEngine";
import {
  recognizeContinuousFrame,
  translateContinuousText,
} from "@/lib/ocr/continuousOcrRunner";

type OverlayPhase = "pick-source" | "select-area" | "live";
type MediaSourceKind = "none" | "screen" | "video-file" | "image-file";

interface RenderedMediaBox {
  left: number;
  top: number;
  width: number;
  height: number;
  mediaWidth: number;
  mediaHeight: number;
}

interface DocumentPiPApi {
  requestWindow: (opts?: { width?: number; height?: number }) => Promise<Window>;
}

const RESIZE_HANDLES: {
  dir: ResizeHandleDir;
  left: string;
  top: string;
  cursor: string;
}[] = [
  { dir: "nw", left: "-5px", top: "-5px", cursor: "nwse-resize" },
  { dir: "n", left: "calc(50% - 4px)", top: "-5px", cursor: "ns-resize" },
  { dir: "ne", left: "calc(100% - 4px)", top: "-5px", cursor: "nesw-resize" },
  { dir: "e", left: "calc(100% - 4px)", top: "calc(50% - 4px)", cursor: "ew-resize" },
  { dir: "se", left: "calc(100% - 4px)", top: "calc(100% - 4px)", cursor: "nwse-resize" },
  { dir: "s", left: "calc(50% - 4px)", top: "calc(100% - 4px)", cursor: "ns-resize" },
  { dir: "sw", left: "-5px", top: "calc(100% - 4px)", cursor: "nesw-resize" },
  { dir: "w", left: "-5px", top: "calc(50% - 4px)", cursor: "ew-resize" },
];

function getDocumentPiP(): DocumentPiPApi | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as { documentPictureInPicture?: unknown })
    .documentPictureInPicture;
  if (
    candidate &&
    typeof candidate === "object" &&
    "requestWindow" in candidate &&
    typeof (candidate as { requestWindow?: unknown }).requestWindow === "function"
  ) {
    return candidate as DocumentPiPApi;
  }
  return null;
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

export function ContinuousOcrOverlay() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const closeContinuousOcr = useHibiStore((s) => s.closeContinuousOcr);
  const showToast = useHibiStore((s) => s.showToast);
  const sendTextToMainTranslator = useHibiStore((s) => s.sendTextToMainTranslator);

  const [phase, setPhase] = useState<OverlayPhase>("pick-source");
  const [sourceKind, setSourceKind] = useState<MediaSourceKind>("none");
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaDims, setMediaDims] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [videoPaused, setVideoPaused] = useState(false);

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
  const [serviceId, setServiceId] = useState<number>(
    () => options?.General?.ActiveServices?.[0] ?? translateServices[0]?.id ?? 1
  );

  const [region, setRegion] = useState<NormalizedRegion | null>(null);
  const [dragMode, setDragMode] = useState<"none" | "draw" | "move" | "resize">("none");
  const [isRunning, setIsRunning] = useState(false);
  const [pipelinePhase, setPipelinePhase] = useState<ContinuousPipelinePhase>("idle");
  const [latestEntry, setLatestEntry] = useState<ContinuousCaptionEntry | null>(null);
  const [history, setHistory] = useState<ContinuousCaptionEntry[]>([]);
  const [historySearch, setHistorySearch] = useState("");
  const [lastError, setLastError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pipOpen, setPipOpen] = useState(false);
  const [stageBounds, setStageBounds] = useState<{ width: number; height: number }>({
    width: 1280,
    height: 720,
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mediaUrlRef = useRef<string | null>(null);
  const pipWinRef = useRef<Window | null>(null);

  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const committedLumaRef = useRef<Uint8Array | null>(null);
  const prevSampleLumaRef = useRef<Uint8Array | null>(null);
  const stabilityRef = useRef<FrameStabilityState>(createInitialStabilityState());
  const lastRecognizedTextRef = useRef<string>("");
  const translationCacheRef = useRef<ContinuousTranslationCache>(
    new ContinuousTranslationCache(140)
  );
  const inFlightRef = useRef(false);
  const runEpochRef = useRef(0);

  const dragDirRef = useRef<ResizeHandleDir>("se");
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragOrigRegionRef = useRef<NormalizedRegion | null>(null);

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

  const ocrProviders = useMemo(
    () => buildOcrProviderOptions(options),
    [options]
  );

  const ocrLangCode = useMemo(() => {
    return ocrEntries.find((e) => e.id === ocrLangId)?.code || "eng";
  }, [ocrEntries, ocrLangId]);

  const updateSettings = useCallback(
    (patch: Partial<ContinuousOcrSettings>) => {
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        saveContinuousOcrSettings(next);
        return next;
      });
    },
    []
  );

  const resetCaptureBaseline = useCallback(() => {
    committedLumaRef.current = null;
    prevSampleLumaRef.current = null;
    stabilityRef.current = createInitialStabilityState();
    lastRecognizedTextRef.current = "";
  }, []);

  const stopMediaResources = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (mediaUrlRef.current) {
      URL.revokeObjectURL(mediaUrlRef.current);
      mediaUrlRef.current = null;
    }
    setMediaUrl(null);
    setMediaDims({ width: 0, height: 0 });
    setVideoPaused(false);
  }, []);

  const closePipWindow = useCallback(() => {
    if (pipWinRef.current && !pipWinRef.current.closed) {
      pipWinRef.current.close();
    }
    pipWinRef.current = null;
    setPipOpen(false);
  }, []);

  const handleCloseAll = useCallback(() => {
    runEpochRef.current += 1;
    setIsRunning(false);
    closePipWindow();
    stopMediaResources();
    closeContinuousOcr();
  }, [closeContinuousOcr, closePipWindow, stopMediaResources]);

  // Keep stage dimensions accurate for 1:1 coordinate mapping
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageBounds({ width: rect.width, height: rect.height });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [phase]);

  // Attach active MediaStream to the mounted video element whenever phase switches
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (sourceKind === "screen" && streamRef.current) {
      if (video.srcObject !== streamRef.current) {
        video.srcObject = streamRef.current;
      }
      void video.play().catch(() => {});
    } else if (sourceKind === "video-file" && mediaUrl) {
      if (video.srcObject) video.srcObject = null;
      if (video.src !== mediaUrl) {
        video.src = mediaUrl;
      }
      if (!videoPaused) {
        void video.play().catch(() => {});
      }
    }
  }, [mediaUrl, phase, sourceKind, videoPaused]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      runEpochRef.current += 1;
      if (pipWinRef.current && !pipWinRef.current.closed) {
        pipWinRef.current.close();
      }
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }
      if (mediaUrlRef.current) {
        URL.revokeObjectURL(mediaUrlRef.current);
        mediaUrlRef.current = null;
      }
    };
  }, []);

  // Compute exact rendered media box inside stage (object-contain geometry)
  const mediaBox = useMemo<RenderedMediaBox>(() => {
    const sw = Math.max(1, stageBounds.width);
    const sh = Math.max(1, stageBounds.height);
    const mw = Math.max(1, mediaDims.width || sw);
    const mh = Math.max(1, mediaDims.height || sh);
    const scale = Math.min(sw / mw, sh / mh);
    const width = Math.max(1, Math.round(mw * scale));
    const height = Math.max(1, Math.round(mh * scale));
    const left = Math.round((sw - width) / 2);
    const top = Math.round((sh - height) / 2);
    return { left, top, width, height, mediaWidth: mw, mediaHeight: mh };
  }, [mediaDims.height, mediaDims.width, stageBounds.height, stageBounds.width]);

  const activePixelCrop = useMemo(() => {
    if (!region || mediaDims.width <= 0 || mediaDims.height <= 0) return null;
    return normalizedToPixelCrop(region, mediaDims.width, mediaDims.height);
  }, [mediaDims.height, mediaDims.width, region]);

  // Load screen/window stream via real getDisplayMedia
  const handleSelectScreen = useCallback(async () => {
    setSourceError(null);
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== "function") {
      setSourceError(t("continuous_ocr.screen_share_unsupported"));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 10, max: 15 },
        },
        audio: false,
      });
      stopMediaResources();
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        const trackSettings = track.getSettings();
        if (trackSettings.width && trackSettings.height) {
          setMediaDims({ width: trackSettings.width, height: trackSettings.height });
        }
        track.addEventListener("ended", () => {
          runEpochRef.current += 1;
          setIsRunning(false);
          setPipelinePhase("idle");
          setSourceKind("none");
          setPhase("pick-source");
          streamRef.current = null;
        });
      }
      resetCaptureBaseline();
      setRegion(null);
      setSourceKind("screen");
      setPhase("select-area");
    } catch (err: unknown) {
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError" || name === "AbortError") {
        setSourceError(t("continuous_ocr.screen_share_denied"));
      } else {
        setSourceError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [resetCaptureBaseline, stopMediaResources, t]);

  const loadMediaBlob = useCallback(
    (file: File | Blob, kind: "video-file" | "image-file") => {
      setSourceError(null);
      stopMediaResources();
      const url = URL.createObjectURL(file);
      mediaUrlRef.current = url;
      setMediaUrl(url);
      setSourceKind(kind);
      setRegion(null);
      resetCaptureBaseline();
      setPhase("select-area");
    },
    [resetCaptureBaseline, stopMediaResources]
  );

  const handleFileChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      if (file.type.startsWith("video/")) {
        loadMediaBlob(file, "video-file");
      } else if (file.type.startsWith("image/")) {
        loadMediaBlob(file, "image-file");
      }
    },
    [loadMediaBlob]
  );

  // Support Ctrl+V image paste in pick-source or select-area
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            loadMediaBlob(blob, "image-file");
            return;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [loadMediaBlob]);

  // Sync Document Picture-in-Picture window content whenever latestEntry or phase changes
  const renderPipContent = useCallback(
    (win: Window, entry: ContinuousCaptionEntry | null, currentPhase: ContinuousPipelinePhase) => {
      if (win.closed) return;
      const doc = win.document;
      const root = doc.getElementById("hibi-pip-root");
      if (!root) return;
      const statusEl = doc.getElementById("hibi-pip-status");
      const transEl = doc.getElementById("hibi-pip-translated");
      const srcEl = doc.getElementById("hibi-pip-source");
      if (statusEl) {
        statusEl.textContent =
          currentPhase === "recognizing"
            ? t("continuous_ocr.status_recognizing")
            : currentPhase === "translating"
              ? t("continuous_ocr.status_translating")
              : currentPhase === "paused"
                ? t("continuous_ocr.status_paused")
                : t("continuous_ocr.status_watching");
      }
      if (transEl) {
        transEl.textContent = entry?.translatedText || t("continuous_ocr.waiting_for_text");
      }
      if (srcEl) {
        srcEl.textContent = settings.showSourceText && entry?.sourceText ? entry.sourceText : "";
        srcEl.style.display = settings.showSourceText && entry?.sourceText ? "block" : "none";
      }
    },
    [settings.showSourceText, t]
  );

  useEffect(() => {
    if (pipWinRef.current && !pipWinRef.current.closed) {
      renderPipContent(pipWinRef.current, latestEntry, pipelinePhase);
    }
  }, [latestEntry, pipelinePhase, renderPipContent]);

  const handleTogglePip = useCallback(async () => {
    if (pipWinRef.current && !pipWinRef.current.closed) {
      closePipWindow();
      return;
    }
    const api = getDocumentPiP();
    if (!api) return;
    try {
      const pipWin = await api.requestWindow({ width: 520, height: 150 });
      pipWinRef.current = pipWin;
      setPipOpen(true);

      const doc = pipWin.document;
      doc.title = t("continuous_ocr.title");
      const style = doc.createElement("style");
      style.textContent = `
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
          background: #101218;
          color: #f3f5fa;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          height: 100vh;
          display: flex;
          flex-direction: column;
          justify-content: center;
          padding: 12px 16px;
          overflow: hidden;
        }
        #hibi-pip-status {
          font-size: 11px;
          color: #9ba3b5;
          margin-bottom: 6px;
          letter-spacing: 0.02em;
        }
        #hibi-pip-translated {
          font-size: 17px;
          font-weight: 600;
          line-height: 1.35;
          color: #ffffff;
          word-break: break-word;
        }
        #hibi-pip-source {
          margin-top: 6px;
          font-size: 12px;
          color: #a6aec0;
          line-height: 1.3;
          word-break: break-word;
        }
      `;
      doc.head.appendChild(style);

      const container = doc.createElement("div");
      container.id = "hibi-pip-root";
      const status = doc.createElement("div");
      status.id = "hibi-pip-status";
      const translated = doc.createElement("div");
      translated.id = "hibi-pip-translated";
      const source = doc.createElement("div");
      source.id = "hibi-pip-source";
      container.append(status, translated, source);
      doc.body.appendChild(container);

      renderPipContent(pipWin, latestEntry, pipelinePhase);
      pipWin.addEventListener("pagehide", () => {
        pipWinRef.current = null;
        setPipOpen(false);
      });
    } catch {
      setPipOpen(false);
    }
  }, [closePipWindow, latestEntry, pipelinePhase, renderPipContent, t]);

  // Core live capture + perceptual diff + OCR + cached translation cycle
  const runCaptureCycle = useCallback(
    async (force = false) => {
      if (inFlightRef.current || !region) return;
      const myEpoch = runEpochRef.current;

      const mediaEl =
        sourceKind === "image-file" ? imageRef.current : videoRef.current;
      if (!mediaEl) return;

      const naturalW =
        sourceKind === "image-file"
          ? (mediaEl as HTMLImageElement).naturalWidth
          : (mediaEl as HTMLVideoElement).videoWidth;
      const naturalH =
        sourceKind === "image-file"
          ? (mediaEl as HTMLImageElement).naturalHeight
          : (mediaEl as HTMLVideoElement).videoHeight;

      if (naturalW <= 0 || naturalH <= 0) return;

      const crop = normalizedToPixelCrop(region, naturalW, naturalH);
      let canvas = sampleCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement("canvas");
        sampleCanvasRef.current = canvas;
      }
      if (canvas.width !== crop.width || canvas.height !== crop.height) {
        canvas.width = crop.width;
        canvas.height = crop.height;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      try {
        ctx.drawImage(
          mediaEl,
          crop.x,
          crop.y,
          crop.width,
          crop.height,
          0,
          0,
          crop.width,
          crop.height
        );
      } catch {
        return;
      }

      const imgData = ctx.getImageData(0, 0, crop.width, crop.height);
      const nextGrid = computeDownsampledLumaGrid(
        imgData.data,
        crop.width,
        crop.height
      );
      const thresholds = getSensitivityThresholds(settings.sensitivity);
      const diffFromCommitted = computeLumaDiffScore(
        committedLumaRef.current,
        nextGrid,
        thresholds
      );
      const diffFromPrevSample = computeLumaDiffScore(
        prevSampleLumaRef.current,
        nextGrid,
        thresholds
      );
      prevSampleLumaRef.current = nextGrid;

      if (!force) {
        const decision = evaluateFrameStability(
          stabilityRef.current,
          diffFromCommitted.changed,
          diffFromPrevSample.changed,
          Date.now(),
          {
            stabilityWindowMs: settings.stabilityWindowMs,
            maxWaitMs: Math.max(900, settings.intervalMs * 2),
          }
        );
        stabilityRef.current = decision.nextState;
        if (!decision.shouldRunOcr) {
          setPipelinePhase(decision.phase === "settling" ? "settling" : "watching");
          return;
        }
      } else {
        stabilityRef.current = {
          pendingSinceMs: null,
          lastMotionAtMs: null,
          hasCommittedFirstFrame: true,
        };
      }

      inFlightRef.current = true;
      committedLumaRef.current = nextGrid;
      setLastError(null);
      setPipelinePhase("recognizing");
      const startedAt = performance.now();

      try {
        const prepared = prepareCroppedCanvasForOcr(canvas, settings.preprocessMode);
        const imageDataUrl = prepared.toDataURL("image/png");
        const ocrRes = await recognizeContinuousFrame({
          imageDataUrl,
          imageWidth: prepared.width,
          imageHeight: prepared.height,
          ocrLangId,
          ocrLangCode,
          providerId,
          requirePinnedSha256: Boolean(options?.Ocr?.RequirePinnedSha256),
        });

        if (runEpochRef.current !== myEpoch) return;

        const recognizedText = ocrRes.text;
        if (!recognizedText) {
          setPipelinePhase("watching");
          return;
        }

        const shouldTranslate =
          force || shouldRetranslateOcrText(lastRecognizedTextRef.current, recognizedText);

        if (!shouldTranslate) {
          setPipelinePhase("watching");
          return;
        }

        lastRecognizedTextRef.current = recognizedText;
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
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: formatNowTime(),
          sourceText: recognizedText,
          translatedText,
          diffScore: diffFromCommitted.meanAbsDiff,
          latencyMs,
          cached: transRes.cached,
          providerLabel: ocrRes.providerLabel,
        };

        setLatestEntry(entry);
        setHistory((prev) => appendCaptionEntry(prev, entry, 60));
        setPipelinePhase("watching");

        if (settings.autoCopy && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(translatedText).catch(() => {});
        }
      } catch (err: unknown) {
        if (runEpochRef.current !== myEpoch) return;
        setLastError(err instanceof Error ? err.message : String(err));
        setPipelinePhase("error");
      } finally {
        inFlightRef.current = false;
      }
    },
    [
      ocrLangCode,
      ocrLangId,
      options?.Ocr?.RequirePinnedSha256,
      providerId,
      region,
      serviceId,
      settings.autoCopy,
      settings.intervalMs,
      settings.preprocessMode,
      settings.sensitivity,
      settings.stabilityWindowMs,
      sourceKind,
      toLangId,
    ]
  );

  // Live polling loop when phase === "live" && isRunning
  useEffect(() => {
    if (phase !== "live" || !isRunning || !region) {
      if (phase === "live" && !isRunning) {
        setPipelinePhase("paused");
      }
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;

    const tick = async (isInitial: boolean) => {
      if (cancelled) return;
      await runCaptureCycle(isInitial);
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
  }, [isRunning, phase, region, runCaptureCycle, settings.intervalMs]);

  const handleStartLive = useCallback(() => {
    if (!region) return;
    runEpochRef.current += 1;
    resetCaptureBaseline();
    setLastError(null);
    setPhase("live");
    setIsRunning(true);
    setPipelinePhase("watching");
  }, [region, resetCaptureBaseline]);

  const handleReselectArea = useCallback(() => {
    runEpochRef.current += 1;
    setIsRunning(false);
    setPipelinePhase("idle");
    setSettingsOpen(false);
    setHistoryOpen(false);
    resetCaptureBaseline();
    setPhase("select-area");
  }, [resetCaptureBaseline]);

  const handleToggleRunning = useCallback(() => {
    setIsRunning((prev) => {
      const next = !prev;
      if (next) {
        runEpochRef.current += 1;
        resetCaptureBaseline();
        setPipelinePhase("watching");
      } else {
        runEpochRef.current += 1;
        setPipelinePhase("paused");
      }
      return next;
    });
  }, [resetCaptureBaseline]);

  const handleCopyText = useCallback(
    (text: string, id: string) => {
      if (!text) return;
      void navigator.clipboard?.writeText(text).catch(() => {});
      void invoke("set_clipboard", { text }).catch(() => {});
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1500);
    },
    []
  );

  const handleSendToTranslator = useCallback(
    (text: string) => {
      if (!text) return;
      sendTextToMainTranslator({ text, toLang: toLangId });
      handleCloseAll();
      showToast(t("continuous_ocr.sent_to_translator"), undefined, "success");
    },
    [handleCloseAll, sendTextToMainTranslator, showToast, t, toLangId]
  );

  const handleExportHistory = useCallback(() => {
    if (history.length === 0) return;
    const content = formatCaptionsAsText(history);
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hibi-live-ocr-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }, [history]);

  // Pointer interactions on the selection/live media box
  const clientToNormalized = useCallback(
    (clientX: number, clientY: number) => {
      const el = stageRef.current;
      if (!el) return { nx: 0, ny: 0 };
      const rect = el.getBoundingClientRect();
      const relX = clientX - rect.left - mediaBox.left;
      const relY = clientY - rect.top - mediaBox.top;
      return {
        nx: Math.max(0, Math.min(1, relX / Math.max(1, mediaBox.width))),
        ny: Math.max(0, Math.min(1, relY / Math.max(1, mediaBox.height))),
      };
    },
    [mediaBox.height, mediaBox.left, mediaBox.top, mediaBox.width]
  );

  const handleSelectionMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (e.button !== 0 || phase !== "select-area") return;
      const { nx, ny } = clientToNormalized(e.clientX, e.clientY);
      const handleEl = (e.target as HTMLElement).closest("[data-resize-dir]");
      if (handleEl && region) {
        const dir = handleEl.getAttribute("data-resize-dir") as ResizeHandleDir;
        setDragMode("resize");
        dragDirRef.current = dir;
        dragStartRef.current = { x: nx, y: ny };
        dragOrigRegionRef.current = { ...region };
        return;
      }
      if (
        region &&
        nx >= region.x &&
        nx <= region.x + region.width &&
        ny >= region.y &&
        ny <= region.y + region.height
      ) {
        setDragMode("move");
        dragStartRef.current = { x: nx, y: ny };
        dragOrigRegionRef.current = { ...region };
        return;
      }
      setDragMode("draw");
      dragStartRef.current = { x: nx, y: ny };
      dragOrigRegionRef.current = null;
      setRegion({ x: nx, y: ny, width: 0.01, height: 0.01 });
    },
    [clientToNormalized, phase, region]
  );

  const handleLiveReticleMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (e.button !== 0 || phase !== "live" || !region) return;
      e.stopPropagation();
      const { nx, ny } = clientToNormalized(e.clientX, e.clientY);
      const handleEl = (e.target as HTMLElement).closest("[data-resize-dir]");
      if (handleEl) {
        setDragMode("resize");
        dragDirRef.current = handleEl.getAttribute("data-resize-dir") as ResizeHandleDir;
        dragStartRef.current = { x: nx, y: ny };
        dragOrigRegionRef.current = { ...region };
        return;
      }
      setDragMode("move");
      dragStartRef.current = { x: nx, y: ny };
      dragOrigRegionRef.current = { ...region };
    },
    [clientToNormalized, phase, region]
  );

  useEffect(() => {
    if (dragMode === "none") return;

    const onMove = (e: MouseEvent) => {
      const { nx, ny } = clientToNormalized(e.clientX, e.clientY);
      if (dragMode === "draw") {
        const sx = dragStartRef.current.x;
        const sy = dragStartRef.current.y;
        setRegion({
          x: Math.min(sx, nx),
          y: Math.min(sy, ny),
          width: Math.max(0.01, Math.abs(nx - sx)),
          height: Math.max(0.01, Math.abs(ny - sy)),
        });
      } else if (dragMode === "move" && dragOrigRegionRef.current) {
        const dx = nx - dragStartRef.current.x;
        const dy = ny - dragStartRef.current.y;
        const orig = dragOrigRegionRef.current;
        setRegion(
          clampNormalizedRegion({
            x: orig.x + dx,
            y: orig.y + dy,
            width: orig.width,
            height: orig.height,
          })
        );
      } else if (dragMode === "resize" && dragOrigRegionRef.current) {
        const dx = nx - dragStartRef.current.x;
        const dy = ny - dragStartRef.current.y;
        setRegion(
          applyNormalizedResizeHandle(
            dragOrigRegionRef.current,
            dragDirRef.current,
            dx,
            dy
          )
        );
      }
    };

    const onUp = () => {
      setDragMode("none");
      setRegion((cur) => {
        if (!cur) return null;
        if (cur.width < 0.025 || cur.height < 0.025) {
          return phase === "select-area" ? null : cur;
        }
        return clampNormalizedRegion(cur);
      });
      if (phase === "live") {
        resetCaptureBaseline();
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [clientToNormalized, dragMode, phase, resetCaptureBaseline]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (settingsOpen) {
          setSettingsOpen(false);
        } else if (historyOpen) {
          setHistoryOpen(false);
        } else {
          handleCloseAll();
        }
        return;
      }
      if (inInput) return;

      if (phase === "select-area") {
        if (e.key === "Enter" && region && region.width >= 0.03 && region.height >= 0.03) {
          e.preventDefault();
          handleStartLive();
        } else if (
          region &&
          ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
        ) {
          e.preventDefault();
          const step = e.shiftKey ? 0.02 : 0.005;
          setRegion((cur) => {
            if (!cur) return cur;
            const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
            const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
            return clampNormalizedRegion({ ...cur, x: cur.x + dx, y: cur.y + dy });
          });
        }
      } else if (phase === "live") {
        if (e.code === "Space") {
          e.preventDefault();
          handleToggleRunning();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    handleCloseAll,
    handleStartLive,
    handleToggleRunning,
    historyOpen,
    phase,
    region,
    settingsOpen,
  ]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (item) =>
        item.translatedText.toLowerCase().includes(q) ||
        item.sourceText.toLowerCase().includes(q)
    );
  }, [history, historySearch]);

  // Compute selection box pixel rect in stage coordinates
  const selPx = useMemo(() => {
    if (!region) return null;
    return {
      left: Math.round(mediaBox.left + region.x * mediaBox.width),
      top: Math.round(mediaBox.top + region.y * mediaBox.height),
      width: Math.max(12, Math.round(region.width * mediaBox.width)),
      height: Math.max(12, Math.round(region.height * mediaBox.height)),
    };
  }, [mediaBox.height, mediaBox.left, mediaBox.top, mediaBox.width, region]);

  // Compute floating toolbar position in select-area phase
  const selectToolbarPos = useMemo(() => {
    if (!selPx) return { left: 16, top: 16 };
    const estW = 540;
    const left = Math.max(
      12,
      Math.min(stageBounds.width - estW - 12, selPx.left + selPx.width / 2 - estW / 2)
    );
    const belowTop = selPx.top + selPx.height + 12;
    const fitsBelow = belowTop + 56 < stageBounds.height;
    const top = fitsBelow ? belowTop : Math.max(60, selPx.top - 56);
    return { left: Math.round(left), top: Math.round(top) };
  }, [selPx, stageBounds.height, stageBounds.width]);

  // Compute Live Caption HUD style relative to reticle
  const liveHudPosition = useMemo(() => {
    if (!selPx || settings.displayMode === "compact") {
      return {
        left: Math.round(Math.max(16, (stageBounds.width - Math.min(720, stageBounds.width - 32)) / 2)),
        top: Math.max(72, stageBounds.height - 148),
        width: Math.min(720, stageBounds.width - 32),
      };
    }
    if (settings.displayMode === "overlay") {
      return {
        left: selPx.left,
        top: selPx.top,
        width: Math.max(240, selPx.width),
        minHeight: selPx.height,
      };
    }
    const hudW = Math.min(
      Math.max(360, stageBounds.width - 32),
      Math.max(460, selPx.width)
    );
    const left = Math.max(
      16,
      Math.min(stageBounds.width - hudW - 16, Math.round(selPx.left + (selPx.width - hudW) / 2))
    );
    const belowTop = selPx.top + selPx.height + 12;
    const fitsBelow = belowTop + 120 <= stageBounds.height - 16;
    const top = fitsBelow ? belowTop : Math.max(64, selPx.top - 124);
    return { left, top, width: hudW };
  }, [selPx, settings.displayMode, stageBounds.height, stageBounds.width]);

  const statusLabel = useMemo(() => {
    switch (pipelinePhase) {
      case "recognizing":
        return t("continuous_ocr.status_recognizing");
      case "translating":
        return t("continuous_ocr.status_translating");
      case "settling":
        return t("continuous_ocr.status_settling");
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

  const isActivelyProcessing =
    isRunning &&
    (pipelinePhase === "watching" ||
      pipelinePhase === "settling" ||
      pipelinePhase === "recognizing" ||
      pipelinePhase === "translating");

  const hasDocumentPiP = useMemo(() => getDocumentPiP() !== null, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("continuous_ocr.title")}
      data-testid="continuous-ocr-overlay"
      className="fixed inset-0 z-[95] flex flex-col overflow-hidden bg-[#0a0c10]/95 text-[var(--hibi-text)] select-none"
    >
      <input
        ref={fileInputRef}
        data-testid="continuous-file-input"
        type="file"
        accept="video/*,image/*"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* PHASE 1: SOURCE PICKER */}
      {phase === "pick-source" ? (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) handleCloseAll();
          }}
          className="relative flex flex-1 items-center justify-center p-6"
        >
          <div className="hibi-glass-elevated w-full max-w-lg p-6">
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] text-[var(--hibi-accent-text)]">
                <ScanEye className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold tracking-tight text-[var(--hibi-text)]">
                  {t("continuous_ocr.title")}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                  {t("continuous_ocr.pick_source_subtitle")}
                </p>
              </div>
              <button
                type="button"
                data-testid="continuous-close-btn"
                aria-label={t("common.close")}
                onClick={handleCloseAll}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {sourceError ? (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {sourceError}
              </div>
            ) : null}

            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                data-testid="continuous-pick-screen-btn"
                onClick={() => void handleSelectScreen()}
                className="inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[var(--hibi-accent)] px-4 text-sm font-semibold text-[var(--hibi-accent-fg)] transition-all hover:brightness-110"
              >
                <Monitor className="h-4 w-4 shrink-0" />
                <span className="whitespace-nowrap">
                  {t("continuous_ocr.select_screen_btn")}
                </span>
              </button>

              <button
                type="button"
                data-testid="continuous-load-file-btn"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)] px-4 text-xs font-medium text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-elevated)]"
              >
                <Upload className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                <span className="whitespace-nowrap">
                  {t("continuous_ocr.load_media_btn")}
                </span>
              </button>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-[var(--hibi-border)] pt-3 text-[11px] text-[var(--hibi-text-muted)]">
              <span>{t("continuous_ocr.paste_hint")}</span>
              <span className="font-mono">Esc</span>
            </div>
          </div>
        </div>
      ) : (
        /* PHASE 2 (SELECT AREA OVERLAY) & PHASE 3 (LIVE FLOATING HUD) */
        <div
          ref={stageRef}
          data-testid="continuous-stage"
          className="relative flex-1 overflow-hidden bg-black"
        >
          {/* Underlying Live Video or Image Stream */}
          {sourceKind === "image-file" && mediaUrl ? (
            <img
              ref={imageRef}
              src={mediaUrl}
              alt=""
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  setMediaDims({ width: img.naturalWidth, height: img.naturalHeight });
                }
              }}
              style={{
                left: mediaBox.left,
                top: mediaBox.top,
                width: mediaBox.width,
                height: mediaBox.height,
              }}
              className="pointer-events-none absolute select-none object-contain"
            />
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              loop={sourceKind === "video-file"}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth > 0 && v.videoHeight > 0) {
                  setMediaDims({ width: v.videoWidth, height: v.videoHeight });
                }
              }}
              style={{
                left: mediaBox.left,
                top: mediaBox.top,
                width: mediaBox.width,
                height: mediaBox.height,
              }}
              className="pointer-events-none absolute select-none object-contain"
            />
          )}

          {/* PHASE 2: INTERACTIVE OCR SELECTION OVERLAY */}
          {phase === "select-area" ? (
            <div
              data-testid="continuous-selection-surface"
              onMouseDown={handleSelectionMouseDown}
              className="absolute inset-0 z-10 cursor-crosshair"
            >
              {/* 4-quadrant dimmed mask leaving selection crystal clear */}
              {!selPx ? (
                <div className="pointer-events-none absolute inset-0 bg-black/45" />
              ) : (
                <>
                  <div
                    className="pointer-events-none absolute bg-black/50"
                    style={{ left: 0, top: 0, width: stageBounds.width, height: selPx.top }}
                  />
                  <div
                    className="pointer-events-none absolute bg-black/50"
                    style={{ left: 0, top: selPx.top, width: selPx.left, height: selPx.height }}
                  />
                  <div
                    className="pointer-events-none absolute bg-black/50"
                    style={{
                      left: selPx.left + selPx.width,
                      top: selPx.top,
                      width: Math.max(0, stageBounds.width - selPx.left - selPx.width),
                      height: selPx.height,
                    }}
                  />
                  <div
                    className="pointer-events-none absolute bg-black/50"
                    style={{
                      left: 0,
                      top: selPx.top + selPx.height,
                      width: stageBounds.width,
                      height: Math.max(0, stageBounds.height - selPx.top - selPx.height),
                    }}
                  />
                </>
              )}

              {/* Top Overlay Guidance Bar */}
              <div
                onMouseDown={(e) => e.stopPropagation()}
                className="hibi-glass-elevated absolute left-1/2 top-4 z-20 flex -translate-x-1/2 items-center gap-3 px-3.5 py-2 text-xs shadow-xl"
              >
                <ScanEye className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                <span data-testid="continuous-select-hint" className="whitespace-nowrap font-medium text-[var(--hibi-text)]">
                  {t("continuous_ocr.overlay_select_hint")}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    stopMediaResources();
                    setSourceKind("none");
                    setRegion(null);
                    setPhase("pick-source");
                  }}
                  className="shrink-0 cursor-pointer rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 py-1 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-text-muted)] transition-colors hover:text-[var(--hibi-text)]"
                >
                  {t("continuous_ocr.change_source_btn")}
                </button>
                <button
                  type="button"
                  aria-label={t("common.close")}
                  onClick={handleCloseAll}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] hover:bg-rose-500/20 hover:text-rose-300"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Active Selection Cutout Box + 8 Handles */}
              {selPx ? (
                <>
                  <div
                    data-testid="continuous-selection-box"
                    style={{
                      left: selPx.left,
                      top: selPx.top,
                      width: selPx.width,
                      height: selPx.height,
                    }}
                    className="absolute z-20 cursor-move border border-dashed border-white shadow-[0_0_0_1px_var(--hibi-accent)]"
                  >
                    {RESIZE_HANDLES.map((h) => (
                      <div
                        key={h.dir}
                        data-resize-dir={h.dir}
                        style={{ left: h.left, top: h.top, cursor: h.cursor }}
                        className="absolute z-30 h-[9px] w-[9px] border border-black bg-white"
                      />
                    ))}
                  </div>

                  {/* Physical Dimensions Readout */}
                  {activePixelCrop ? (
                    <div
                      data-testid="continuous-selection-dims"
                      style={{
                        left: Math.min(stageBounds.width - 110, selPx.left + 2),
                        top: selPx.top >= 28 ? selPx.top - 24 : selPx.top + 6,
                      }}
                      className="pointer-events-none absolute z-30 rounded bg-black/85 px-2 py-0.5 font-mono text-[11px] text-white"
                    >
                      {activePixelCrop.width} × {activePixelCrop.height} px
                    </div>
                  ) : null}

                  {/* Floating Confirmation Toolbar */}
                  {dragMode === "none" ? (
                    <div
                      data-testid="continuous-select-toolbar"
                      onMouseDown={(e) => e.stopPropagation()}
                      style={{ left: selectToolbarPos.left, top: selectToolbarPos.top }}
                      className="hibi-glass-elevated absolute z-30 flex flex-wrap items-center gap-1.5 p-1.5 shadow-2xl"
                    >
                      <select
                        aria-label={t("continuous_ocr.ocr_lang_label")}
                        value={ocrLangId}
                        onChange={(e) => setOcrLangId(Number(e.target.value))}
                        className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] outline-none"
                      >
                        {ocrEntries.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name}
                          </option>
                        ))}
                      </select>

                      <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-text-muted)]" />

                      <select
                        aria-label={t("continuous_ocr.target_lang_label")}
                        value={toLangId}
                        onChange={(e) => setToLangId(Number(e.target.value))}
                        className="h-7 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] outline-none"
                      >
                        {targetLanguages.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label={t("continuous_ocr.ocr_engine_label")}
                        value={providerId}
                        onChange={(e) => setProviderId(e.target.value)}
                        className="h-7 max-w-[155px] rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] text-[var(--hibi-text)] outline-none"
                      >
                        {ocrProviders.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        data-testid="continuous-start-live-btn"
                        onClick={handleStartLive}
                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--hibi-accent)] px-3 text-xs font-semibold whitespace-nowrap text-[var(--hibi-accent-fg)] transition-all hover:brightness-110"
                      >
                        <Play className="h-3.5 w-3.5 shrink-0" />
                        <span>{t("continuous_ocr.start_live_btn")}</span>
                      </button>
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}

          {/* PHASE 3: LIVE CONTINUOUS OCR + FLOATING TRANSLATION HUD */}
          {phase === "live" ? (
            <>
              {/* Minimalist Live Capture Reticle (movable & resizable live) */}
              {selPx ? (
                <div
                  data-testid="continuous-live-reticle"
                  onMouseDown={handleLiveReticleMouseDown}
                  style={{
                    left: selPx.left,
                    top: selPx.top,
                    width: selPx.width,
                    height: selPx.height,
                  }}
                  className="absolute z-10 cursor-move border border-[var(--hibi-accent)]/80 bg-transparent"
                >
                  {/* 4 corner L-brackets */}
                  <span className="pointer-events-none absolute -left-[2px] -top-[2px] h-3 w-3 border-l-2 border-t-2 border-white" />
                  <span className="pointer-events-none absolute -right-[2px] -top-[2px] h-3 w-3 border-r-2 border-t-2 border-white" />
                  <span className="pointer-events-none absolute -bottom-[2px] -left-[2px] h-3 w-3 border-b-2 border-l-2 border-white" />
                  <span className="pointer-events-none absolute -bottom-[2px] -right-[2px] h-3 w-3 border-b-2 border-r-2 border-white" />

                  {RESIZE_HANDLES.map((h) => (
                    <div
                      key={h.dir}
                      data-resize-dir={h.dir}
                      style={{ left: h.left, top: h.top, cursor: h.cursor }}
                      className="absolute z-20 h-[8px] w-[8px] rounded-[2px] border border-black/80 bg-white/90 opacity-80 transition-opacity hover:opacity-100"
                    />
                  ))}
                </div>
              ) : null}

              {/* Razor-Thin Floating Top Control Bar */}
              <div
                data-testid="continuous-live-toolbar"
                className="hibi-glass-elevated absolute left-1/2 top-3 z-30 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-1.5 overflow-x-auto px-2.5 py-1.5 shadow-2xl"
              >
                <div className="flex shrink-0 items-center gap-2 pe-1 text-xs">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      pipelinePhase === "error"
                        ? "bg-rose-400"
                        : isActivelyProcessing
                          ? "animate-pulse bg-emerald-400"
                          : "bg-slate-400"
                    }`}
                  />
                  <span
                    data-testid="continuous-status-label"
                    className="whitespace-nowrap font-medium text-[var(--hibi-text)]"
                  >
                    {statusLabel}
                  </span>
                  {activePixelCrop ? (
                    <span className="hidden whitespace-nowrap font-mono text-[11px] text-[var(--hibi-text-muted)] md:inline">
                      · {activePixelCrop.width}×{activePixelCrop.height}
                    </span>
                  ) : null}
                  {latestEntry ? (
                    <span className="hidden whitespace-nowrap font-mono text-[11px] text-[var(--hibi-text-muted)] lg:inline">
                      · {latestEntry.latencyMs}ms
                    </span>
                  ) : null}
                </div>

                <div className="h-4 w-px shrink-0 bg-[var(--hibi-border)]" />

                <button
                  type="button"
                  data-testid="continuous-toggle-live-btn"
                  onClick={handleToggleRunning}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs font-medium whitespace-nowrap text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-accent-soft)]"
                >
                  {isRunning ? (
                    <>
                      <Pause className="h-3.5 w-3.5" />
                      <span>{t("continuous_ocr.pause_btn")}</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5" />
                      <span>{t("continuous_ocr.resume_btn")}</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="continuous-scan-now-btn"
                  title={t("continuous_ocr.scan_now_btn")}
                  onClick={() => void runCaptureCycle(true)}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs whitespace-nowrap text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-accent-soft)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t("continuous_ocr.scan_now_btn")}</span>
                </button>

                <button
                  type="button"
                  data-testid="continuous-reselect-btn"
                  onClick={handleReselectArea}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs whitespace-nowrap text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-accent-soft)]"
                >
                  <Crop className="h-3.5 w-3.5" />
                  <span>{t("continuous_ocr.reselect_area_btn")}</span>
                </button>

                {sourceKind === "video-file" ? (
                  <button
                    type="button"
                    onClick={() => {
                      const v = videoRef.current;
                      if (!v) return;
                      if (v.paused) {
                        void v.play().catch(() => {});
                        setVideoPaused(false);
                      } else {
                        v.pause();
                        setVideoPaused(true);
                      }
                    }}
                    className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs whitespace-nowrap text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-accent-soft)]"
                  >
                    {videoPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                    <span>{t("continuous_ocr.video_playback_btn")}</span>
                  </button>
                ) : null}

                {hasDocumentPiP ? (
                  <button
                    type="button"
                    data-testid="continuous-pip-btn"
                    title={t("continuous_ocr.popout_hud_btn")}
                    onClick={() => void handleTogglePip()}
                    className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs whitespace-nowrap transition-colors ${
                      pipOpen
                        ? "border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] text-[var(--hibi-accent-text)]"
                        : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
                    }`}
                  >
                    <PictureInPicture2 className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">{t("continuous_ocr.popout_hud_btn")}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  data-testid="continuous-settings-btn"
                  aria-label={t("continuous_ocr.settings_btn")}
                  title={t("continuous_ocr.settings_btn")}
                  onClick={() => {
                    setSettingsOpen((v) => !v);
                    setHistoryOpen(false);
                  }}
                  className={`inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors ${
                    settingsOpen
                      ? "border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] text-[var(--hibi-accent-text)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
                  }`}
                >
                  <Settings2 className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  data-testid="continuous-history-btn"
                  aria-label={t("continuous_ocr.history_title")}
                  title={t("continuous_ocr.history_title")}
                  onClick={() => {
                    setHistoryOpen((v) => !v);
                    setSettingsOpen(false);
                  }}
                  className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs whitespace-nowrap transition-colors ${
                    historyOpen
                      ? "border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] text-[var(--hibi-accent-text)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
                  }`}
                >
                  <History className="h-3.5 w-3.5" />
                  <span className="font-mono text-[11px]">{history.length}</span>
                </button>

                <button
                  type="button"
                  data-testid="continuous-close-btn"
                  aria-label={t("common.close")}
                  onClick={handleCloseAll}
                  className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] transition-colors hover:bg-rose-500/20 hover:text-rose-300"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* LIVE TRANSLATED CAPTION HUD */}
              <div
                data-testid="continuous-caption-hud"
                style={{
                  left: liveHudPosition.left,
                  top: liveHudPosition.top,
                  width: liveHudPosition.width,
                  minHeight: liveHudPosition.minHeight,
                  backgroundColor: `rgba(12, 14, 20, ${settings.overlayOpacity})`,
                }}
                className="absolute z-20 flex flex-col justify-center rounded-xl border border-white/15 px-4 py-3 text-white shadow-2xl transition-[top,left,width] duration-150"
              >
                {lastError ? (
                  <p className="text-xs text-rose-300">{lastError}</p>
                ) : latestEntry ? (
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 select-text">
                      <p
                        data-testid="continuous-translated-text"
                        className={`font-semibold tracking-tight text-white break-words ${getFontSizeClass(settings.fontSize)}`}
                      >
                        {latestEntry.translatedText}
                      </p>
                      {settings.showSourceText ? (
                        <p
                          data-testid="continuous-source-text"
                          className="mt-1.5 text-xs leading-relaxed text-slate-300 break-words"
                        >
                          {latestEntry.sourceText}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        title={t("common.copy")}
                        aria-label={t("common.copy")}
                        onClick={() => handleCopyText(latestEntry.translatedText, "latest")}
                        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
                      >
                        {copiedId === "latest" ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <ClipboardCopy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        title={t("continuous_ocr.open_in_translator")}
                        aria-label={t("continuous_ocr.open_in_translator")}
                        onClick={() => handleSendToTranslator(latestEntry.sourceText)}
                        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-300">
                    {t("continuous_ocr.waiting_for_text")}
                  </p>
                )}
              </div>

              {/* SETTINGS POPOVER */}
              {settingsOpen ? (
                <div
                  data-testid="continuous-settings-popover"
                  className="hibi-glass-elevated absolute end-4 top-16 z-40 flex max-h-[calc(100vh-84px)] w-[356px] max-w-[calc(100vw-32px)] flex-col gap-3 overflow-y-auto p-4 text-xs shadow-2xl"
                >
                  <div className="flex items-center justify-between border-b border-[var(--hibi-border)] pb-2">
                    <span className="font-semibold text-[var(--hibi-text)]">
                      {t("continuous_ocr.settings_btn")}
                    </span>
                    <button
                      type="button"
                      aria-label={t("common.close")}
                      onClick={() => setSettingsOpen(false)}
                      className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--hibi-text-muted)]">
                      {t("continuous_ocr.ocr_engine_label")}
                    </span>
                    <select
                      value={providerId}
                      onChange={(e) => {
                        setProviderId(e.target.value);
                        resetCaptureBaseline();
                      }}
                      className="h-8 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
                    >
                      {ocrProviders.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[var(--hibi-text-muted)]">
                        {t("continuous_ocr.ocr_lang_label")}
                      </span>
                      <select
                        value={ocrLangId}
                        onChange={(e) => {
                          setOcrLangId(Number(e.target.value));
                          resetCaptureBaseline();
                        }}
                        className="h-8 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
                      >
                        {ocrEntries.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[var(--hibi-text-muted)]">
                        {t("continuous_ocr.target_lang_label")}
                      </span>
                      <select
                        value={toLangId}
                        onChange={(e) => {
                          setToLangId(Number(e.target.value));
                          resetCaptureBaseline();
                        }}
                        className="h-8 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
                      >
                        {targetLanguages.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {translateServices.length > 0 ? (
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[var(--hibi-text-muted)]">
                        {t("continuous_ocr.translator_label")}
                      </span>
                      <select
                        value={serviceId}
                        onChange={(e) => {
                          setServiceId(Number(e.target.value));
                          resetCaptureBaseline();
                        }}
                        className="h-8 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
                      >
                        {translateServices.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[var(--hibi-text-muted)]">
                        {t("continuous_ocr.interval_label")}
                      </span>
                      <select
                        value={settings.intervalMs}
                        onChange={(e) =>
                          updateSettings({ intervalMs: Number(e.target.value) })
                        }
                        className="h-8 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
                      >
                        {CONTINUOUS_INTERVAL_OPTIONS.map((ms) => (
                          <option key={ms} value={ms}>
                            {ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[var(--hibi-text-muted)]">
                        {t("continuous_ocr.sensitivity_label")}
                      </span>
                      <select
                        value={settings.sensitivity}
                        onChange={(e) =>
                          updateSettings({
                            sensitivity: e.target.value as DiffSensitivity,
                          })
                        }
                        className="h-8 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
                      >
                        <option value="high">{t("continuous_ocr.sensitivity_high")}</option>
                        <option value="balanced">{t("continuous_ocr.sensitivity_balanced")}</option>
                        <option value="low">{t("continuous_ocr.sensitivity_low")}</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[var(--hibi-text-muted)]">
                        {t("continuous_ocr.display_mode_label")}
                      </span>
                      <select
                        value={settings.displayMode}
                        onChange={(e) =>
                          updateSettings({
                            displayMode: e.target.value as ContinuousDisplayMode,
                          })
                        }
                        className="h-8 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
                      >
                        <option value="subtitle-bar">
                          {t("continuous_ocr.display_subtitle_bar")}
                        </option>
                        <option value="overlay">
                          {t("continuous_ocr.display_overlay")}
                        </option>
                        <option value="compact">
                          {t("continuous_ocr.display_compact")}
                        </option>
                      </select>
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[var(--hibi-text-muted)]">
                        {t("continuous_ocr.preprocess_label")}
                      </span>
                      <select
                        value={settings.preprocessMode}
                        onChange={(e) => {
                          updateSettings({
                            preprocessMode: e.target.value as ContinuousPreprocessMode,
                          });
                          resetCaptureBaseline();
                        }}
                        className="h-8 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
                      >
                        <option value="auto">{t("continuous_ocr.preprocess_auto")}</option>
                        <option value="invert">{t("continuous_ocr.preprocess_invert")}</option>
                        <option value="none">{t("continuous_ocr.preprocess_none")}</option>
                      </select>
                    </label>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--hibi-text-muted)]">
                      {t("continuous_ocr.font_size_label")}
                    </span>
                    <div className="flex items-center gap-1">
                      {(["sm", "md", "lg"] as const).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => updateSettings({ fontSize: sz })}
                          className={`h-7 cursor-pointer rounded-md border px-2.5 text-[11px] font-medium uppercase ${
                            settings.fontSize === sz
                              ? "border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] text-[var(--hibi-accent-text)]"
                              : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)]"
                          }`}
                        >
                          {sz}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[11px] text-[var(--hibi-text-muted)]">
                      <span>{t("continuous_ocr.opacity_label")}</span>
                      <span className="font-mono">
                        {Math.round(settings.overlayOpacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={45}
                      max={100}
                      step={5}
                      value={Math.round(settings.overlayOpacity * 100)}
                      onChange={(e) =>
                        updateSettings({ overlayOpacity: Number(e.target.value) / 100 })
                      }
                      className="accent-[var(--hibi-accent)]"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between py-0.5">
                    <span className="text-xs text-[var(--hibi-text)]">
                      {t("continuous_ocr.show_source_label")}
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.showSourceText}
                      onChange={(e) =>
                        updateSettings({ showSourceText: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between py-0.5">
                    <span className="text-xs text-[var(--hibi-text)]">
                      {t("continuous_ocr.auto_copy_label")}
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.autoCopy}
                      onChange={(e) => updateSettings({ autoCopy: e.target.checked })}
                      className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
                    />
                  </label>
                </div>
              ) : null}

              {/* HISTORY DRAWER */}
              {historyOpen ? (
                <div
                  data-testid="continuous-history-drawer"
                  className="hibi-glass-elevated absolute bottom-4 end-4 top-16 z-40 flex w-80 flex-col overflow-hidden shadow-2xl"
                >
                  <div className="flex items-center justify-between border-b border-[var(--hibi-border)] px-3.5 py-2.5">
                    <span className="text-xs font-semibold text-[var(--hibi-text)]">
                      {t("continuous_ocr.history_title")}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={history.length === 0}
                        title={t("continuous_ocr.export_history_btn")}
                        aria-label={t("continuous_ocr.export_history_btn")}
                        onClick={handleExportHistory}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-white/10 hover:text-[var(--hibi-text)] disabled:opacity-40"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={history.length === 0}
                        title={t("continuous_ocr.clear_history_btn")}
                        aria-label={t("continuous_ocr.clear_history_btn")}
                        onClick={() => {
                          setHistory([]);
                          setLatestEntry(null);
                          translationCacheRef.current.clear();
                        }}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={t("common.close")}
                        onClick={() => setHistoryOpen(false)}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="border-b border-[var(--hibi-border)] p-2">
                    <input
                      type="search"
                      value={historySearch}
                      onChange={(e) => setHistorySearch(e.target.value)}
                      placeholder={t("continuous_ocr.search_history_placeholder")}
                      className="h-7 w-full rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
                    />
                  </div>

                  <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
                    {filteredHistory.length === 0 ? (
                      <p className="py-8 text-center text-xs text-[var(--hibi-text-muted)]">
                        {t("continuous_ocr.empty_history")}
                      </p>
                    ) : (
                      filteredHistory.map((item) => (
                        <div
                          key={item.id}
                          className="rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-2.5 text-xs"
                        >
                          <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--hibi-text-muted)]">
                            <span className="font-mono">
                              {item.timestamp} · {item.latencyMs}ms
                              {item.cached ? ` · ${t("continuous_ocr.cached_tag")}` : ""}
                            </span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                aria-label={t("common.copy")}
                                onClick={() => handleCopyText(item.translatedText, item.id)}
                                className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded hover:bg-white/10"
                              >
                                {copiedId === item.id ? (
                                  <Check className="h-3 w-3 text-emerald-400" />
                                ) : (
                                  <ClipboardCopy className="h-3 w-3" />
                                )}
                              </button>
                              <button
                                type="button"
                                aria-label={t("continuous_ocr.open_in_translator")}
                                onClick={() => handleSendToTranslator(item.sourceText)}
                                className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded hover:bg-white/10"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                          <p className="select-text font-medium leading-snug text-[var(--hibi-text)] break-words">
                            {item.translatedText}
                          </p>
                          <p className="mt-1 select-text text-[11px] leading-snug text-[var(--hibi-text-muted)] break-words">
                            {item.sourceText}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
