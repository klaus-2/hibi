import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Copy,
  Film,
  Gamepad2,
  Monitor,
  Pause,
  Play,
  ScanEye,
  SkipForward,
  Trash2,
  X,
} from "lucide-react";
import {
  selectEnabledLanguages,
  selectOrderedTranslators,
  useHibiStore,
} from "@/store/useHibiStore";
import { invoke, isTauriRuntime } from "@/lib/tauri";
import {
  CONTINUOUS_OCR_DEMO_DIALOGUE,
  CONTINUOUS_OCR_DEMO_SUBTITLES,
  DEFAULT_GAME_DIALOG_REGION,
  DEFAULT_SUBTITLE_REGION,
  appendCaptionEntry,
  clampNormalizedRegion,
  computeDownsampledLumaGrid,
  computeLumaDiffScore,
  shouldRetranslateOcrText,
  type ContinuousCaptionEntry,
  type NormalizedRegion,
} from "@/lib/ocr/continuousOcrEngine";
import { recognizeImageWithTesseractWasm } from "@/lib/ocr/browserOcrEngine";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/useI18n";
import type { TranslationOutput } from "@/types/hibi";

type SourceMode = "demo-subtitles" | "demo-dialogue" | "screen";
type ReaderFontSize = "sm" | "md" | "lg";

const INTERVAL_OPTIONS = [500, 1000, 1500, 2500] as const;

function drawDemoSceneFrame(
  canvas: HTMLCanvasElement,
  mode: "demo-subtitles" | "demo-dialogue",
  lineIndex: number
): { lineText: string; textBounds: NormalizedRegion } {
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  if (!ctx) {
    return { lineText: "", textBounds: DEFAULT_SUBTITLE_REGION };
  }

  // Dark cinematic / game scene backdrop
  const grad = ctx.createLinearGradient(0, 0, w, h);
  if (mode === "demo-subtitles") {
    grad.addColorStop(0, "#10141f");
    grad.addColorStop(0.55, "#1a2030");
    grad.addColorStop(1, "#0d1018");
  } else {
    grad.addColorStop(0, "#121826");
    grad.addColorStop(0.6, "#1f2437");
    grad.addColorStop(1, "#10131d");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle decorative scene geometry (horizon & framing bars)
  ctx.fillStyle = "rgba(255,255,255,0.035)";
  ctx.fillRect(0, Math.round(h * 0.44), w, 1);
  ctx.fillStyle = "rgba(99, 102, 241, 0.08)";
  ctx.beginPath();
  ctx.arc(w * (0.28 + ((lineIndex * 0.17) % 0.45)), h * 0.34, 62, 0, Math.PI * 2);
  ctx.fill();

  const lines =
    mode === "demo-subtitles" ? CONTINUOUS_OCR_DEMO_SUBTITLES : CONTINUOUS_OCR_DEMO_DIALOGUE;
  const entry = lines[lineIndex % lines.length];

  if (mode === "demo-subtitles") {
    // Letterbox bars
    ctx.fillStyle = "#06080d";
    ctx.fillRect(0, 0, w, Math.round(h * 0.1));
    ctx.fillRect(0, Math.round(h * 0.9), w, Math.round(h * 0.1));

    // Crisp subtitle band
    const boxX = Math.round(w * 0.1);
    const boxY = Math.round(h * 0.74);
    const boxW = Math.round(w * 0.8);
    const boxH = Math.round(h * 0.14);
    ctx.fillStyle = "rgba(0, 0, 0, 0.82)";
    ctx.fillRect(boxX, boxY, boxW, boxH);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "600 18px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(entry.text, w / 2, boxY + boxH / 2, boxW - 24);

    return {
      lineText: entry.text,
      textBounds: { x: 0.1, y: 0.74, width: 0.8, height: 0.14 },
    };
  }

  // RPG Dialogue box
  const boxX = Math.round(w * 0.08);
  const boxY = Math.round(h * 0.66);
  const boxW = Math.round(w * 0.84);
  const boxH = Math.round(h * 0.26);
  ctx.fillStyle = "rgba(11, 14, 22, 0.92)";
  ctx.fillRect(boxX, boxY, boxW, boxH);
  ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
  ctx.lineWidth = 2;
  ctx.strokeRect(boxX + 1, boxY + 1, boxW - 2, boxH - 2);

  if (entry.speaker) {
    ctx.fillStyle = "#38bdf8";
    ctx.font = "700 13px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(entry.speaker, boxX + 18, boxY + 14);
  }

  ctx.fillStyle = "#f1f5f9";
  ctx.font = "500 16px Inter, system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  // Simple 2-line wrap inside dialogue box
  const words = entry.text.split(" ");
  const maxLineW = boxW - 36;
  let line1 = "";
  let line2 = "";
  for (const word of words) {
    const candidate = line1 ? `${line1} ${word}` : word;
    if (!line2 && ctx.measureText(candidate).width <= maxLineW) {
      line1 = candidate;
    } else {
      line2 = line2 ? `${line2} ${word}` : word;
    }
  }
  ctx.fillText(line1, boxX + 18, boxY + 38, maxLineW);
  if (line2) {
    ctx.fillText(line2, boxX + 18, boxY + 62, maxLineW);
  }

  return {
    lineText: entry.speaker ? `${entry.speaker}: ${entry.text}` : entry.text,
    textBounds: { x: 0.08, y: 0.66, width: 0.84, height: 0.26 },
  };
}

function regionsOverlap(a: NormalizedRegion, b: NormalizedRegion): boolean {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const areaB = Math.max(0.0001, b.width * b.height);
  return (xOverlap * yOverlap) / areaB >= 0.25;
}

export function ContinuousOcrModal() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const closeContinuousOcr = useHibiStore((s) => s.closeContinuousOcr);
  const initialRegion = useHibiStore((s) => s.continuousOcrInitialRegion);
  const sendTextToMainTranslator = useHibiStore((s) => s.sendTextToMainTranslator);
  const showToast = useHibiStore((s) => s.showToast);

  const translators = useMemo(() => selectOrderedTranslators(boot, options), [boot, options]);
  const targetLanguages = useMemo(
    () => selectEnabledLanguages(boot, options, false),
    [boot, options]
  );

  const [sourceMode, setSourceMode] = useState<SourceMode>(() =>
    initialRegion && isTauriRuntime() ? "screen" : "demo-subtitles"
  );
  const [region, setRegion] = useState<NormalizedRegion>(() => DEFAULT_SUBTITLE_REGION);
  const [intervalMs, setIntervalMs] = useState<number>(1000);
  const [watching, setWatching] = useState(false);
  const [sceneIndex, setSceneIndex] = useState(0);
  const [serviceId, setServiceId] = useState<number>(
    () => options?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? 1
  );
  const [targetLangId, setTargetLangId] = useState<number>(
    () => options?.General?.LanguageTo ?? 44
  );
  const [fontSize, setFontSize] = useState<ReaderFontSize>("md");

  const [liveSourceText, setLiveSourceText] = useState("");
  const [liveTranslation, setLiveTranslation] = useState("");
  const [lastDiffPercent, setLastDiffPercent] = useState(0);
  const [skippedFrames, setSkippedFrames] = useState(0);
  const [translatedCount, setTranslatedCount] = useState(0);
  const [history, setHistory] = useState<ContinuousCaptionEntry[]>([]);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [screenStreamActive, setScreenStreamActive] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const demoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  const prevGridRef = useRef<Uint8Array | null>(null);
  const lastRecognizedRef = useRef<string>("");
  const inFlightRef = useRef(false);
  const consecutiveFailuresRef = useRef(0);
  const requestSeqRef = useRef(0);
  const sceneMetaRef = useRef<{ lineText: string; textBounds: NormalizedRegion }>({
    lineText: "",
    textBounds: DEFAULT_SUBTITLE_REGION,
  });

  const dragStateRef = useRef<{
    kind: "move" | "resize";
    startClientX: number;
    startClientY: number;
    orig: NormalizedRegion;
  } | null>(null);

  const stopMediaStream = useCallback(() => {
    const stream = mediaStreamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setScreenStreamActive(false);
  }, []);

  const handleCloseModal = useCallback(() => {
    setWatching(false);
    stopMediaStream();
    closeContinuousOcr();
  }, [closeContinuousOcr, stopMediaStream]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleCloseModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      stopMediaStream();
    };
  }, [handleCloseModal, stopMediaStream]);

  // Draw demo scene whenever scene index or demo mode updates
  useEffect(() => {
    if (sourceMode === "screen") return;
    const canvas = demoCanvasRef.current;
    if (!canvas) return;
    sceneMetaRef.current = drawDemoSceneFrame(canvas, sourceMode, sceneIndex);
  }, [sceneIndex, sourceMode]);

  // Auto-advance demo subtitle/dialogue scenes every 3.5s while watching so continuous OCR reacts live
  useEffect(() => {
    if (!watching || sourceMode === "screen") return;
    const timer = window.setInterval(() => {
      setSceneIndex((prev) => prev + 1);
    }, 3500);
    return () => window.clearInterval(timer);
  }, [sourceMode, watching]);

  const startScreenShare = useCallback(async (): Promise<boolean> => {
    if (isTauriRuntime() && initialRegion) {
      setScreenStreamActive(true);
      return true;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setStatusError(t("continuous_ocr.screen_share_unsupported"));
      return false;
    }
    try {
      stopMediaStream();
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 10, max: 15 } },
        audio: false,
      });
      mediaStreamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          setWatching(false);
          setScreenStreamActive(false);
        };
      }
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setScreenStreamActive(true);
      setStatusError(null);
      return true;
    } catch {
      setStatusError(t("continuous_ocr.screen_share_cancelled"));
      return false;
    }
  }, [initialRegion, stopMediaStream, t]);

  const runSingleCapturePass = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const startedAt = performance.now();

    try {
      let cropCanvas = cropCanvasRef.current;
      if (!cropCanvas) {
        cropCanvas = document.createElement("canvas");
        cropCanvasRef.current = cropCanvas;
      }
      const ctx = cropCanvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      let sourceEl: HTMLCanvasElement | HTMLVideoElement | null = null;
      let srcW = 0;
      let srcH = 0;

      if (sourceMode === "screen") {
        if (isTauriRuntime() && initialRegion) {
          let dataUrl: string;
          try {
            dataUrl = await invoke<string>("capture_screen_region_fast", {
              x: initialRegion.x,
              y: initialRegion.y,
              width: initialRegion.width,
              height: initialRegion.height,
            });
          } catch (capErr) {
            const msg = capErr instanceof Error ? capErr.message : String(capErr);
            throw new Error(`Screen region capture failed: ${msg}`);
          }
          if (!dataUrl) {
            throw new Error("Screen region capture returned an empty frame");
          }
          const img = new Image();
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error("Region capture load failed"));
            img.src = dataUrl;
          });
          cropCanvas.width = Math.max(16, img.naturalWidth);
          cropCanvas.height = Math.max(16, img.naturalHeight);
          ctx.drawImage(img, 0, 0);
        } else {
          const video = videoRef.current;
          if (!video || video.readyState < 2 || video.videoWidth === 0) return;
          sourceEl = video;
          srcW = video.videoWidth;
          srcH = video.videoHeight;
        }
      } else {
        const demoCanvas = demoCanvasRef.current;
        if (!demoCanvas) return;
        sourceEl = demoCanvas;
        srcW = demoCanvas.width;
        srcH = demoCanvas.height;
      }

      if (sourceEl && srcW > 0 && srcH > 0) {
        const sx = Math.round(region.x * srcW);
        const sy = Math.round(region.y * srcH);
        const sw = Math.max(16, Math.round(region.width * srcW));
        const sh = Math.max(16, Math.round(region.height * srcH));
        cropCanvas.width = sw;
        cropCanvas.height = sh;
        ctx.drawImage(sourceEl, sx, sy, sw, sh, 0, 0, sw, sh);
      }

      const imgData = ctx.getImageData(0, 0, cropCanvas.width, cropCanvas.height);
      const nextGrid = computeDownsampledLumaGrid(
        imgData.data,
        cropCanvas.width,
        cropCanvas.height
      );
      const diff = computeLumaDiffScore(prevGridRef.current, nextGrid);
      setLastDiffPercent(Math.round(diff.changedCellRatio * 100));

      if (!diff.changed) {
        consecutiveFailuresRef.current = 0;
        setSkippedFrames((n) => n + 1);
        return;
      }

      let recognizedText = "";
      if (sourceMode !== "screen") {
        if (regionsOverlap(region, sceneMetaRef.current.textBounds)) {
          recognizedText = sceneMetaRef.current.lineText;
        }
      } else {
        const pngDataUrl = cropCanvas.toDataURL("image/png");
        const ocrLangId = options?.Ocr?.OcrLanguage ?? 17;
        const ocrLangCode = boot?.ocr_languages?.[String(ocrLangId)] ?? "eng";
        try {
          const wasmResult = await recognizeImageWithTesseractWasm(
            pngDataUrl,
            ocrLangCode,
            cropCanvas.width,
            cropCanvas.height
          );
          recognizedText = wasmResult.text.trim();
        } catch (wasmErr) {
          const base64 = pngDataUrl.split(",")[1] ?? "";
          if (!base64) {
            throw wasmErr instanceof Error
              ? wasmErr
              : new Error("OCR capture produced an empty frame");
          }
          try {
            const fallback = await invoke<{ text?: string }>("ocr_image_structured", {
              imageBase64: base64,
              mimeType: "image/png",
              langId: ocrLangId,
            });
            recognizedText = (fallback?.text ?? "").trim();
          } catch (fallbackErr) {
            const wasmMsg = wasmErr instanceof Error ? wasmErr.message : String(wasmErr);
            const fallbackMsg =
              fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
            throw new Error(`OCR failed (${wasmMsg}; fallback: ${fallbackMsg})`);
          }
        }
      }

      prevGridRef.current = nextGrid;
      consecutiveFailuresRef.current = 0;

      if (!recognizedText) return;
      if (!shouldRetranslateOcrText(lastRecognizedRef.current, recognizedText)) {
        return;
      }

      lastRecognizedRef.current = recognizedText;
      const reqSeq = ++requestSeqRef.current;

      const res = await invoke<TranslationOutput>("translate_text", {
        text: recognizedText,
        fromLang: 1,
        toLang: targetLangId,
        serviceId,
      });

      if (reqSeq !== requestSeqRef.current) return;
      const translated = (res?.translation || "").trim();
      if (!translated) return;

      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      setLiveSourceText(recognizedText);
      setLiveTranslation(translated);
      setTranslatedCount((c) => c + 1);
      setStatusError(null);

      const nowStr = new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      setHistory((prev) =>
        appendCaptionEntry(prev, {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: nowStr,
          sourceText: recognizedText,
          translatedText: translated,
          diffScore: diff.changedCellRatio,
          latencyMs,
        })
      );
    } catch (err) {
      consecutiveFailuresRef.current += 1;
      const message = err instanceof Error ? err.message : t("continuous_ocr.error_generic");
      console.warn("[Hibi ContinuousOCR] Capture/OCR pass failed:", err);
      if (consecutiveFailuresRef.current >= 3) {
        setWatching(false);
        setStatusError(`${message} (paused after 3 consecutive failures)`);
      } else {
        setStatusError(message);
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [boot?.ocr_languages, initialRegion, options?.Ocr?.OcrLanguage, region, serviceId, sourceMode, t, targetLangId]);

  // Watching loop
  useEffect(() => {
    if (!watching) return;
    prevGridRef.current = null;
    void runSingleCapturePass();
    const timer = window.setInterval(() => {
      void runSingleCapturePass();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs, runSingleCapturePass, watching]);

  // Region drag & resize pointer listeners
  useEffect(() => {
    const handlePointerMove = (ev: PointerEvent) => {
      const drag = dragStateRef.current;
      const stage = stageRef.current;
      if (!drag || !stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dx = (ev.clientX - drag.startClientX) / rect.width;
      const dy = (ev.clientY - drag.startClientY) / rect.height;

      if (drag.kind === "move") {
        setRegion(
          clampNormalizedRegion({
            ...drag.orig,
            x: drag.orig.x + dx,
            y: drag.orig.y + dy,
          })
        );
      } else {
        setRegion(
          clampNormalizedRegion({
            ...drag.orig,
            width: drag.orig.width + dx,
            height: drag.orig.height + dy,
          })
        );
      }
    };

    const handlePointerUp = () => {
      if (dragStateRef.current) {
        dragStateRef.current = null;
        prevGridRef.current = null;
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, []);

  const handleToggleWatching = async () => {
    if (watching) {
      setWatching(false);
      return;
    }
    if (sourceMode === "screen" && !screenStreamActive) {
      const ok = await startScreenShare();
      if (!ok) return;
    }
    consecutiveFailuresRef.current = 0;
    setStatusError(null);
    setWatching(true);
  };

  const handleSwitchSource = (next: SourceMode) => {
    setWatching(false);
    prevGridRef.current = null;
    lastRecognizedRef.current = "";
    consecutiveFailuresRef.current = 0;
    setStatusError(null);
    if (next !== "screen") {
      stopMediaStream();
    }
    setSourceMode(next);
    if (next === "demo-subtitles") setRegion(DEFAULT_SUBTITLE_REGION);
    if (next === "demo-dialogue") setRegion(DEFAULT_GAME_DIALOG_REGION);
  };

  const readerSizeClass =
    fontSize === "lg"
      ? "text-lg leading-relaxed"
      : fontSize === "sm"
        ? "text-xs leading-relaxed"
        : "text-sm leading-relaxed";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("continuous_ocr.title")}
      data-testid="continuous-ocr-modal"
      onClick={handleCloseModal}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-bg)] shadow-2xl"
      >
        {/* Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-3 lg:flex-nowrap">
          <div className="flex min-w-0 items-center gap-2.5">
            <ScanEye className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-[var(--hibi-text)]">
                  {t("continuous_ocr.title")}
                </h2>
                {watching ? (
                  <span
                    data-testid="continuous-ocr-live-indicator"
                    className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-emerald-400"
                  >
                    <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                    <span>{t("continuous_ocr.status_watching")}</span>
                  </span>
                ) : (
                  <span className="shrink-0 text-[11px] text-[var(--hibi-text-muted)]">
                    {t("continuous_ocr.status_paused")}
                  </span>
                )}
              </div>
              <p className="truncate text-[11px] text-[var(--hibi-text-muted)]">
                {t("continuous_ocr.subtitle")}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <select
              aria-label={t("continuous_ocr.interval_aria")}
              value={String(intervalMs)}
              onChange={(e) => setIntervalMs(Number(e.target.value))}
              className="h-8 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 font-mono text-xs text-[var(--hibi-text)] outline-none"
            >
              {INTERVAL_OPTIONS.map((ms) => (
                <option key={ms} value={ms}>
                  {ms} ms
                </option>
              ))}
            </select>

            <select
              aria-label={t("translate.target_lang_aria")}
              value={String(targetLangId)}
              onChange={(e) => {
                setTargetLangId(Number(e.target.value));
                lastRecognizedRef.current = "";
              }}
              className="h-8 max-w-[130px] rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
            >
              {targetLanguages.map((lang) => (
                <option key={lang.id} value={lang.id}>
                  {lang.name}
                </option>
              ))}
            </select>

            <select
              aria-label={t("ui_onboarding.motor_principal_de_traducao")}
              value={String(serviceId)}
              onChange={(e) => {
                setServiceId(Number(e.target.value));
                lastRecognizedRef.current = "";
              }}
              className="h-8 max-w-[130px] rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none"
            >
              {translators.map((svc) => (
                <option key={svc.id} value={svc.id}>
                  {svc.name}
                </option>
              ))}
            </select>

            <Button
              type="button"
              size="sm"
              variant={watching ? "secondary" : "primary"}
              data-testid="continuous-ocr-toggle-btn"
              onClick={() => void handleToggleWatching()}
            >
              {watching ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{watching ? t("continuous_ocr.pause") : t("continuous_ocr.start")}</span>
            </Button>

            <Button
              type="button"
              size="icon"
              variant="ghost"
              data-testid="continuous-ocr-close-btn"
              aria-label={t("common.close")}
              onClick={handleCloseModal}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </header>

        {/* Body Split */}
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--hibi-border)] overflow-hidden lg:grid-cols-[1.25fr_1fr] lg:divide-x lg:divide-y-0">
          {/* Left: Source & Interactive Pinned Region */}
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
            {/* Source Selector */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label={t("continuous_ocr.source_aria")}
                className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === "demo-subtitles"}
                  data-testid="continuous-source-subtitles"
                  onClick={() => handleSwitchSource("demo-subtitles")}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    sourceMode === "demo-subtitles"
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <Film className="h-3.5 w-3.5" />
                  <span>{t("continuous_ocr.source_subtitles_demo")}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === "demo-dialogue"}
                  data-testid="continuous-source-dialogue"
                  onClick={() => handleSwitchSource("demo-dialogue")}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    sourceMode === "demo-dialogue"
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <Gamepad2 className="h-3.5 w-3.5" />
                  <span>{t("continuous_ocr.source_dialogue_demo")}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === "screen"}
                  data-testid="continuous-source-screen"
                  onClick={() => handleSwitchSource("screen")}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    sourceMode === "screen"
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <Monitor className="h-3.5 w-3.5" />
                  <span>{t("continuous_ocr.source_live_screen")}</span>
                </button>
              </div>

              {sourceMode !== "screen" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="continuous-next-scene-btn"
                  onClick={() => setSceneIndex((n) => n + 1)}
                >
                  <SkipForward className="h-3.5 w-3.5" />
                  <span>{t("continuous_ocr.next_line")}</span>
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => void startScreenShare()}
                >
                  <Monitor className="h-3.5 w-3.5" />
                  <span>{t("continuous_ocr.pick_screen")}</span>
                </Button>
              )}
            </div>

            {/* Interactive Stage */}
            <div
              ref={stageRef}
              className="relative aspect-video w-full select-none overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-[#090b10]"
            >
              {sourceMode === "screen" ? (
                <>
                  <video
                    ref={videoRef}
                    muted
                    playsInline
                    className="h-full w-full object-contain"
                  />
                  {!screenStreamActive ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center">
                      <Monitor className="h-7 w-7 text-[var(--hibi-text-muted)]" />
                      <p className="text-xs text-[var(--hibi-text-muted)]">
                        {t("continuous_ocr.screen_empty_hint")}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        onClick={() => void startScreenShare()}
                      >
                        {t("continuous_ocr.pick_screen")}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : (
                <canvas
                  ref={demoCanvasRef}
                  width={640}
                  height={360}
                  className="h-full w-full object-cover"
                />
              )}

              {/* Draggable & Resizable Pinned Region */}
              <div
                data-testid="continuous-ocr-region-box"
                onPointerDown={(e) => {
                  e.preventDefault();
                  dragStateRef.current = {
                    kind: "move",
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    orig: region,
                  };
                }}
                style={{
                  left: `${region.x * 100}%`,
                  top: `${region.y * 100}%`,
                  width: `${region.width * 100}%`,
                  height: `${region.height * 100}%`,
                }}
                className="absolute cursor-move rounded-md border-2 border-dashed border-emerald-400 bg-emerald-400/10 shadow-[0_0_0_9999px_rgba(0,0,0,0.28)]"
              >
                <span className="pointer-events-none absolute -top-5 start-0 rounded bg-emerald-500 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-black">
                  {t("continuous_ocr.pinned_label")}
                </span>
                <div
                  role="presentation"
                  title={t("continuous_ocr.resize_region")}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    dragStateRef.current = {
                      kind: "resize",
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      orig: region,
                    };
                  }}
                  className="absolute -bottom-1.5 -end-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-black bg-emerald-400"
                />
              </div>
            </div>

            {/* Region Presets + Change-Detection Metrics */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--hibi-text-muted)]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span>{t("continuous_ocr.presets_label")}</span>
                <button
                  type="button"
                  onClick={() => {
                    setRegion(DEFAULT_SUBTITLE_REGION);
                    prevGridRef.current = null;
                  }}
                  className="cursor-pointer rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 py-0.5 text-[var(--hibi-text)] hover:border-[var(--hibi-border-strong)]"
                >
                  {t("continuous_ocr.preset_subtitle_band")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRegion(DEFAULT_GAME_DIALOG_REGION);
                    prevGridRef.current = null;
                  }}
                  className="cursor-pointer rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 py-0.5 text-[var(--hibi-text)] hover:border-[var(--hibi-border-strong)]"
                >
                  {t("continuous_ocr.preset_dialog_box")}
                </button>
              </div>

              <div
                data-testid="continuous-ocr-metrics"
                className="flex flex-wrap items-center gap-x-2 font-mono tabular-nums"
              >
                <span>
                  {t("continuous_ocr.metric_delta")}: {lastDiffPercent}%
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {t("continuous_ocr.metric_skipped")}: {skippedFrames}
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[var(--hibi-text)]">
                  {t("continuous_ocr.metric_translated")}: {translatedCount}
                </span>
              </div>
            </div>

            {statusError ? (
              <div
                role="alert"
                data-testid="continuous-ocr-error"
                className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
              >
                {statusError}
              </div>
            ) : null}
          </div>

          {/* Right: Live Subtitle Translation Reader & History */}
          <div className="flex min-h-0 flex-col overflow-hidden bg-[var(--hibi-surface)]/50">
            {/* Live Translation Output */}
            <div className="space-y-2.5 border-b border-[var(--hibi-border)] p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--hibi-text)]">
                  {t("continuous_ocr.live_output_title")}
                </span>
                <div className="flex items-center gap-1">
                  {(["sm", "md", "lg"] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      aria-pressed={fontSize === sz}
                      onClick={() => setFontSize(sz)}
                      className={`h-6 w-6 cursor-pointer rounded text-[11px] font-semibold uppercase ${
                        fontSize === sz
                          ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                          : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>

              <div
                data-testid="continuous-ocr-live-translation"
                className="min-h-[88px] rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-bg)] p-3.5"
              >
                {liveTranslation ? (
                  <div className="space-y-2">
                    <p className={`font-medium text-[var(--hibi-text)] ${readerSizeClass}`}>
                      {liveTranslation}
                    </p>
                    <p className="border-t border-[var(--hibi-border)]/70 pt-2 text-[11.5px] text-[var(--hibi-text-muted)]">
                      {liveSourceText}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--hibi-text-muted)]">
                    {t("continuous_ocr.live_output_placeholder")}
                  </p>
                )}
              </div>

              {liveTranslation ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      void navigator.clipboard?.writeText(liveTranslation);
                      showToast(t("common.copied"), "", "success");
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>{t("common.copy")}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setWatching(false);
                      closeContinuousOcr();
                      sendTextToMainTranslator({
                        text: liveSourceText,
                        translation: liveTranslation,
                        toLang: targetLangId,
                      });
                    }}
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                    <span>{t("continuous_ocr.open_in_translator")}</span>
                  </Button>
                </div>
              ) : null}
            </div>

            {/* Rolling Caption Log */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--hibi-border)] px-4 py-2">
                <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                  {t("continuous_ocr.history_title")} ({history.length})
                </span>
                {history.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setHistory([])}
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--hibi-text-muted)] hover:text-rose-400"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>{t("common.clear")}</span>
                  </button>
                ) : null}
              </div>

              <div className="hibi-scroll min-h-0 flex-1 divide-y divide-[var(--hibi-border)] overflow-y-auto">
                {history.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[var(--hibi-text-muted)]">
                    {t("continuous_ocr.history_empty")}
                  </div>
                ) : (
                  history.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(item.translatedText);
                        showToast(t("common.copied"), "", "success");
                      }}
                      className="block w-full cursor-pointer space-y-1 px-4 py-2.5 text-start transition-colors hover:bg-[var(--hibi-elevated)]/60"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-[var(--hibi-text-muted)]">
                        <span>{item.timestamp}</span>
                        <span>{item.latencyMs} ms</span>
                      </div>
                      <p className="text-xs font-medium text-[var(--hibi-text)]">
                        {item.translatedText}
                      </p>
                      <p className="truncate text-[11px] text-[var(--hibi-text-muted)]">
                        {item.sourceText}
                      </p>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
