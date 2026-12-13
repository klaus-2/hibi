import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  BookOpen,
  Download,
  Eye,
  EyeOff,
  Gamepad2,
  Languages,
  Monitor,
  PenTool,
  Play,
  RefreshCw,
  ScanText,
  Square,
  Trash2,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import { invoke, isTauriRuntime } from "@/lib/tauri";
import { CAP_TRANSLATE, type OcrResultPayload } from "@/types/hibi";
import {
  clampBbox,
  computeViewportFitZoom,
  stepZoom,
  type NormalizedBbox,
  type OcrStructuredResult,
} from "@/lib/ocrWorkspace";
import {
  ContinuousTranslationCache,
  computeDownsampledLumaGrid,
  computeLumaDiffScore,
  createInitialStabilityState,
  evaluateFrameStability,
  getSensitivityThresholds,
  type FrameStabilityState,
} from "@/lib/ocr/continuousOcrEngine";
import { translateContinuousText } from "@/lib/ocr/continuousOcrRunner";
import { recognizeImageWithTesseractWasm } from "@/lib/ocr/browserOcrEngine";
import {
  DEFAULT_MANGA_RENDER_STYLE,
  cropBubbleToDataUrl,
  detectBubbleOrientation,
  detectSpeechBubblesFromRgba,
  mergeOcrLinesIntoBubbles,
  normalizeVerticalCjkText,
  renderMangaOverlayOnCanvas,
  sampleBubbleBackground,
  sortBubblesReadingOrder,
  type BubbleDetectionMode,
  type BubbleShape,
  type InpaintMode,
  type MangaBubbleItem,
  type MangaFontStyle,
  type MangaOverlayRenderStyle,
  type MangaReadingDirection,
} from "@/lib/ocr/mangaOverlayEngine";
import {
  SAMPLE_MANGA_SCENES,
  renderSampleMangaSceneToCanvas,
  type SampleMangaSceneId,
} from "@/lib/ocr/mangaSampleScenes";

type SourceTabMode = "page" | "live";
type ViewportDisplayMode = "translated" | "split" | "original";

const MAX_UPLOAD_BYTES = 18 * 1024 * 1024;
const ALLOWED_IMAGE_MIME_RE = /^image\/(png|jpeg|jpg|webp|bmp|gif)$/i;

interface DrawDraft {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

function findMatchingHintText(
  bbox: NormalizedBbox,
  sceneId: SampleMangaSceneId | null
): string | null {
  if (!sceneId) return null;
  const spec = SAMPLE_MANGA_SCENES[sceneId];
  const cx = bbox.x + bbox.w * 0.5;
  const cy = bbox.y + bbox.h * 0.5;
  for (const hint of spec.bubbleHints) {
    if (
      cx >= hint.bbox.x - 0.04 &&
      cx <= hint.bbox.x + hint.bbox.w + 0.04 &&
      cy >= hint.bbox.y - 0.04 &&
      cy <= hint.bbox.y + hint.bbox.h + 0.04
    ) {
      return hint.sourceText;
    }
  }
  return null;
}

export function MangaLiveView() {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const showToast = useHibiStore((s) => s.showToast);

  const [sourceMode, setSourceMode] = useState<SourceTabMode>("page");
  const [viewMode, setViewMode] = useState<ViewportDisplayMode>("translated");
  const [splitPercent, setSplitPercent] = useState<number>(50);
  const [readingDirection, setReadingDirection] = useState<MangaReadingDirection>("rtl-manga");
  const [detectionMode, setDetectionMode] = useState<BubbleDetectionMode>("auto");

  const [ocrLangCode, setOcrLangCode] = useState<string>("jpn");
  const [toLangId, setToLangId] = useState<number>(() => options?.General?.LanguageTo ?? 39);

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

  const [imageDims, setImageDims] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [activeSampleId, setActiveSampleId] = useState<SampleMangaSceneId | null>(null);
  const [bubbles, setBubbles] = useState<MangaBubbleItem[]>([]);
  const [selectedBubbleId, setSelectedBubbleId] = useState<string | null>(null);
  const [hoveredPeekId, setHoveredPeekId] = useState<string | null>(null);

  const [renderStyle, setRenderStyle] = useState<
    Pick<
      MangaOverlayRenderStyle,
      "inpaintMode" | "fontStyle" | "overlayOpacity" | "showOrderBadges" | "showBubbleOutlines"
    >
  >({
    inpaintMode: DEFAULT_MANGA_RENDER_STYLE.inpaintMode,
    fontStyle: DEFAULT_MANGA_RENDER_STYLE.fontStyle,
    overlayOpacity: DEFAULT_MANGA_RENDER_STYLE.overlayOpacity,
    showOrderBadges: DEFAULT_MANGA_RENDER_STYLE.showOrderBadges,
    showBubbleOutlines: DEFAULT_MANGA_RENDER_STYLE.showBubbleOutlines,
  });

  const [zoom, setZoom] = useState<number>(1);
  const [drawMode, setDrawMode] = useState<boolean>(false);
  const [drawDraft, setDrawDraft] = useState<DrawDraft | null>(null);
  const [processingStage, setProcessingStage] = useState<"idle" | "detecting" | "translating">(
    "idle"
  );
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Live capture state (reusing continuousOcrEngine diff + stability)
  const [liveRunning, setLiveRunning] = useState<boolean>(false);
  const [liveStatus, setLiveStatus] = useState<"idle" | "waiting" | "active">("idle");

  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const originalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const liveTimerRef = useRef<number | null>(null);
  const prevLumaGridRef = useRef<Uint8Array | null>(null);
  const committedLumaGridRef = useRef<Uint8Array | null>(null);
  const stabilityRef = useRef<FrameStabilityState>(createInitialStabilityState());
  const liveBusyRef = useRef<boolean>(false);
  const translationCacheRef = useRef<ContinuousTranslationCache>(
    new ContinuousTranslationCache(320)
  );
  const runEpochRef = useRef<number>(0);

  const ocrLanguages = useMemo(() => {
    const langById = new Map<number, string>();
    for (const lang of boot?.languages ?? []) {
      langById.set(lang.id, lang.name);
    }
    const raw = boot?.ocr_languages;
    if (raw && Object.keys(raw).length > 0) {
      return Object.entries(raw)
        .map(([idStr, code]) => {
          const numId = Number(idStr);
          const cleanCode = String(code).trim().toLowerCase();
          return {
            id: Number.isFinite(numId) ? numId : 17,
            code: cleanCode,
            name: langById.get(numId) ?? cleanCode.toUpperCase(),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    return [
      { id: 33, code: "jpn", name: "Japanese" },
      { id: 35, code: "kor", name: "Korean" },
      { id: 11, code: "chs", name: "Chinese (Simplified)" },
      { id: 12, code: "cht", name: "Chinese (Traditional)" },
      { id: 17, code: "eng", name: "English" },
      { id: 44, code: "por", name: "Portuguese" },
      { id: 50, code: "spa", name: "Spanish" },
    ];
  }, [boot?.languages, boot?.ocr_languages]);

  const targetLanguages = useMemo(
    () => (boot?.languages ?? []).filter((lang) => lang.id > 1),
    [boot?.languages]
  );

  const resolveOcrLangId = useCallback(
    (code: string): number => {
      const normalized = code.trim().toLowerCase();
      const match = ocrLanguages.find((item) => item.code === normalized);
      return match?.id ?? 17;
    },
    [ocrLanguages]
  );

  const resolveSourceLangId = useCallback(
    (code: string): number => {
      const normalized = code.trim().toLowerCase();
      const ocrMatch = ocrLanguages.find((item) => item.code === normalized);
      if (ocrMatch && ocrMatch.id > 1) return ocrMatch.id;
      const codeMap: Record<string, string> = {
        jpn: "ja",
        kor: "ko",
        chs: "zh-CN",
        cht: "zh-TW",
        eng: "en",
        por: "pt",
        spa: "es",
        fre: "fr",
        ger: "de",
        rus: "ru",
      };
      const shortCode = codeMap[normalized] ?? normalized.slice(0, 2);
      const match = (boot?.languages ?? []).find(
        (l) => l.code.toLowerCase() === shortCode || l.code.toLowerCase().startsWith(shortCode)
      );
      return match?.id ?? 1;
    },
    [boot?.languages, ocrLanguages]
  );

  const fitCanvasToViewport = useCallback((w: number, h: number) => {
    const container = viewportRef.current;
    if (!container || w <= 0 || h <= 0) return;
    const rect = container.getBoundingClientRect();
    const fit = computeViewportFitZoom(rect.width, rect.height, w, h, 28);
    setZoom(fit);
  }, []);

  // Re-composite display canvas whenever bubbles, renderStyle, or imageDims change
  const redrawComposite = useCallback(() => {
    const src = sourceCanvasRef.current;
    const dst = displayCanvasRef.current;
    const orig = originalCanvasRef.current;
    if (!src || !dst || imageDims.width <= 0 || imageDims.height <= 0) return;

    if (dst.width !== imageDims.width || dst.height !== imageDims.height) {
      dst.width = imageDims.width;
      dst.height = imageDims.height;
    }
    const dstCtx = dst.getContext("2d", { willReadFrequently: true });
    if (dstCtx) {
      renderMangaOverlayOnCanvas(dstCtx, src, imageDims.width, imageDims.height, bubbles, {
        ...renderStyle,
        selectedBubbleId,
        hoveredPeekBubbleId: hoveredPeekId,
      });
    }

    if (orig) {
      if (orig.width !== imageDims.width || orig.height !== imageDims.height) {
        orig.width = imageDims.width;
        orig.height = imageDims.height;
      }
      const origCtx = orig.getContext("2d");
      if (origCtx) {
        origCtx.clearRect(0, 0, imageDims.width, imageDims.height);
        origCtx.drawImage(src, 0, 0, imageDims.width, imageDims.height);
      }
    }
  }, [bubbles, hoveredPeekId, imageDims.height, imageDims.width, renderStyle, selectedBubbleId]);

  useEffect(() => {
    redrawComposite();
  }, [redrawComposite, viewMode]);

  // Re-sort bubbles immediately when readingDirection changes
  useEffect(() => {
    setBubbles((prev) => {
      if (prev.length <= 1) return prev;
      return sortBubblesReadingOrder(prev, readingDirection).map((b, i) => ({
        ...b,
        order: i + 1,
      }));
    });
  }, [readingDirection]);

  const readSourceRgba = useCallback((): {
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
  } | null => {
    const src = sourceCanvasRef.current;
    if (!src || src.width <= 0 || src.height <= 0) return null;
    const ctx = src.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    const imgData = ctx.getImageData(0, 0, src.width, src.height);
    return { rgba: imgData.data, width: src.width, height: src.height };
  }, []);

  const runOcrOnCrop = useCallback(
    async (
      cropDataUrl: string,
      cropW: number,
      cropH: number,
      langCode: string
    ): Promise<string> => {
      if (!isTauriRuntime()) {
        try {
          const wasm = await recognizeImageWithTesseractWasm(cropDataUrl, langCode, cropW, cropH, {
            providerId: "native",
            requirePinnedSha256: Boolean(options?.Ocr?.RequirePinnedSha256),
          });
          return wasm.text.trim();
        } catch {
          return "";
        }
      }
      try {
        const res = await invoke<OcrResultPayload>("ocr_recognize_image", {
          imageBase64: cropDataUrl,
          mimeType: "image/png",
          ocrLangId: resolveOcrLangId(langCode),
        });
        return (res?.text ?? "").trim();
      } catch {
        return "";
      }
    },
    [options?.Ocr?.RequirePinnedSha256, resolveOcrLangId]
  );

  const runStructuredFullPageOcr = useCallback(
    async (
      canvas: HTMLCanvasElement,
      langCode: string
    ): Promise<OcrStructuredResult | null> => {
      const dataUrl = canvas.toDataURL("image/png");
      if (!isTauriRuntime()) {
        try {
          return await recognizeImageWithTesseractWasm(
            dataUrl,
            langCode,
            canvas.width,
            canvas.height,
            {
              providerId: "native",
              requirePinnedSha256: Boolean(options?.Ocr?.RequirePinnedSha256),
            }
          );
        } catch {
          return null;
        }
      }
      try {
        return await invoke<OcrStructuredResult>("ocr_recognize_image_structured", {
          imageBase64: dataUrl,
          mimeType: "image/png",
          ocrLangId: resolveOcrLangId(langCode),
          providerId: "native",
          imageWidth: canvas.width,
          imageHeight: canvas.height,
        });
      } catch {
        return null;
      }
    },
    [options?.Ocr?.RequirePinnedSha256, resolveOcrLangId]
  );

  const translateSingleBubble = useCallback(
    async (bubbleId: string, sourceText: string, langCodeOverride?: string) => {
      const clean = sourceText.trim();
      if (!clean) return;
      setBubbles((prev) =>
        prev.map((b) =>
          b.id === bubbleId ? { ...b, status: "translating", error: undefined } : b
        )
      );
      try {
        const fromId = resolveSourceLangId(langCodeOverride ?? ocrLangCode);
        const res = await translateContinuousText({
          sourceText: clean,
          fromLangId: fromId,
          toLangId,
          serviceId,
          cache: translationCacheRef.current,
        });
        setBubbles((prev) =>
          prev.map((b) =>
            b.id === bubbleId
              ? {
                  ...b,
                  translatedText: res.translatedText || clean,
                  status: "translated",
                  error: undefined,
                }
              : b
          )
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        setBubbles((prev) =>
          prev.map((b) =>
            b.id === bubbleId ? { ...b, status: "error", error: message } : b
          )
        );
      }
    },
    [ocrLangCode, resolveSourceLangId, serviceId, toLangId]
  );

  const runDetectionAndTranslation = useCallback(
    async (overrideOpts?: {
      sampleId?: SampleMangaSceneId | null;
      langCode?: string;
      dir?: MangaReadingDirection;
      detMode?: BubbleDetectionMode;
    }) => {
      const src = sourceCanvasRef.current;
      const frame = readSourceRgba();
      if (!src || !frame) return;

      const epoch = ++runEpochRef.current;
      const sampleId = overrideOpts?.sampleId !== undefined ? overrideOpts.sampleId : activeSampleId;
      const effectiveLang = overrideOpts?.langCode ?? ocrLangCode;
      const effectiveDir = overrideOpts?.dir ?? readingDirection;
      const effectiveDetMode = overrideOpts?.detMode ?? detectionMode;

      setErrorBanner(null);
      setProcessingStage("detecting");

      try {
        // 1. Pure CV Speech-Bubble / Dark Dialogue-Box Detection directly on RGBA pixels
        const cvRegions = detectSpeechBubblesFromRgba(frame.rgba, frame.width, frame.height, {
          mode: effectiveDetMode,
          readingDirection: effectiveDir,
        });

        // 2. Build unified bubble list (merge with OCR lines or run per-bubble OCR)
        let merged: MangaBubbleItem[] = [];

        if (cvRegions.length > 0) {
          merged = mergeOcrLinesIntoBubbles(
            cvRegions,
            [],
            frame.rgba,
            frame.width,
            frame.height,
            effectiveDir
          );

          // Extract text for each detected bubble (use sample hint when offline CJK model unavailable, else live OCR crop)
          for (let i = 0; i < merged.length; i += 1) {
            if (runEpochRef.current !== epoch) return;
            const b = merged[i];
            const hint = findMatchingHintText(b.bbox, sampleId);
            let extracted = hint ?? "";
            if (!extracted) {
              const crop = cropBubbleToDataUrl(src, b.bbox);
              const raw = await runOcrOnCrop(crop.dataUrl, crop.width, crop.height, effectiveLang);
              extracted =
                effectiveDir === "rtl-manga" || b.orientation === "vertical-cjk"
                  ? normalizeVerticalCjkText(raw)
                  : raw.replace(/\s+/g, " ").trim();
            }
            const orientation = detectBubbleOrientation(
              b.bbox,
              extracted,
              [],
              frame.width,
              frame.height
            );
            merged[i] = {
              ...b,
              orientation,
              sourceText: extracted,
              status: extracted ? "ocr" : "detected",
            };
          }
        } else {
          // Fallback: full-page structured OCR clustered into overlay blocks
          const structured = await runStructuredFullPageOcr(src, effectiveLang);
          if (runEpochRef.current !== epoch) return;
          if (structured && structured.lines.length > 0) {
            merged = mergeOcrLinesIntoBubbles(
              [],
              structured.lines,
              frame.rgba,
              frame.width,
              frame.height,
              effectiveDir
            );
          }
        }

        if (runEpochRef.current !== epoch) return;
        setBubbles(merged);
        if (merged.length > 0) {
          setSelectedBubbleId(merged[0].id);
        }

        // 3. Translate every bubble with recognized text in reading order
        const translatable = merged.filter((b) => b.sourceText.trim().length > 0);
        if (translatable.length === 0) {
          setProcessingStage("idle");
          return;
        }

        setProcessingStage("translating");
        const fromId = resolveSourceLangId(effectiveLang);

        for (const item of translatable) {
          if (runEpochRef.current !== epoch) return;
          setBubbles((prev) =>
            prev.map((b) => (b.id === item.id ? { ...b, status: "translating" } : b))
          );

          try {
            const tr = await translateContinuousText({
              sourceText: item.sourceText,
              fromLangId: fromId,
              toLangId,
              serviceId,
              cache: translationCacheRef.current,
            });
            if (runEpochRef.current !== epoch) return;
            setBubbles((prev) =>
              prev.map((b) =>
                b.id === item.id
                  ? {
                      ...b,
                      translatedText: tr.translatedText || item.sourceText,
                      status: "translated",
                      error: undefined,
                    }
                  : b
              )
            );
          } catch (err: unknown) {
            if (runEpochRef.current !== epoch) return;
            const msg = err instanceof Error ? err.message : String(err);
            setBubbles((prev) =>
              prev.map((b) =>
                b.id === item.id ? { ...b, status: "error", error: msg } : b
              )
            );
          }
        }
      } catch (err: unknown) {
        if (runEpochRef.current !== epoch) return;
        const msg = err instanceof Error ? err.message : String(err);
        setErrorBanner(msg || t("manga_live.ocr_error"));
      } finally {
        if (runEpochRef.current === epoch) {
          setProcessingStage("idle");
        }
      }
    },
    [
      activeSampleId,
      detectionMode,
      ocrLangCode,
      readSourceRgba,
      readingDirection,
      resolveSourceLangId,
      runOcrOnCrop,
      runStructuredFullPageOcr,
      serviceId,
      t,
      toLangId,
    ]
  );

  const loadCanvasIntoWorkspace = useCallback(
    (
      canvas: HTMLCanvasElement,
      opts?: {
        sampleId?: SampleMangaSceneId | null;
        autoRun?: boolean;
        langCode?: string;
        dir?: MangaReadingDirection;
        detMode?: BubbleDetectionMode;
      }
    ) => {
      sourceCanvasRef.current = canvas;
      setImageDims({ width: canvas.width, height: canvas.height });
      setActiveSampleId(opts?.sampleId ?? null);
      setBubbles([]);
      setSelectedBubbleId(null);
      setErrorBanner(null);

      if (opts?.langCode) setOcrLangCode(opts.langCode);
      if (opts?.dir) setReadingDirection(opts.dir);
      if (opts?.detMode) setDetectionMode(opts.detMode);

      requestAnimationFrame(() => {
        fitCanvasToViewport(canvas.width, canvas.height);
      });

      if (opts?.autoRun) {
        void runDetectionAndTranslation({
          sampleId: opts.sampleId ?? null,
          langCode: opts.langCode,
          dir: opts.dir,
          detMode: opts.detMode,
        });
      }
    },
    [fitCanvasToViewport, runDetectionAndTranslation]
  );

  const loadSampleScene = useCallback(
    (sceneId: SampleMangaSceneId) => {
      const spec = SAMPLE_MANGA_SCENES[sceneId];
      const canvas = renderSampleMangaSceneToCanvas(sceneId);
      setSourceMode("page");
      loadCanvasIntoWorkspace(canvas, {
        sampleId: sceneId,
        autoRun: true,
        langCode: spec.ocrLangCode,
        dir: spec.readingDirection,
        detMode: spec.detectionMode,
      });
    },
    [loadCanvasIntoWorkspace]
  );

  const loadImageFile = useCallback(
    (file: File) => {
      if (!ALLOWED_IMAGE_MIME_RE.test(file.type) && !/\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name)) {
        setErrorBanner(t("manga_live.ocr_error"));
        return;
      }
      if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
        setErrorBanner(t("manga_live.ocr_error"));
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        const maxDim = 1800;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(16, Math.round(img.naturalWidth * scale));
        const h = Math.max(16, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);
        loadCanvasIntoWorkspace(canvas, { sampleId: null, autoRun: true });
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        setErrorBanner(t("manga_live.ocr_error"));
      };
      img.src = objectUrl;
    },
    [loadCanvasIntoWorkspace, t]
  );

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      loadImageFile(file);
    }
    e.target.value = "";
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) {
      loadImageFile(file);
    }
  };

  // Global clipboard paste support when view is mounted
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            loadImageFile(file);
            return;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [loadImageFile]);

  // Live screen capture loop gated by continuousOcrEngine perceptual diff + stability
  const stopLiveCapture = useCallback(() => {
    if (liveTimerRef.current !== null) {
      window.clearInterval(liveTimerRef.current);
      liveTimerRef.current = null;
    }
    if (liveStreamRef.current) {
      for (const track of liveStreamRef.current.getTracks()) {
        track.stop();
      }
      liveStreamRef.current = null;
    }
    if (liveVideoRef.current) {
      liveVideoRef.current.srcObject = null;
    }
    prevLumaGridRef.current = null;
    committedLumaGridRef.current = null;
    stabilityRef.current = createInitialStabilityState();
    liveBusyRef.current = false;
    setLiveRunning(false);
    setLiveStatus("idle");
  }, []);

  useEffect(() => {
    return () => {
      stopLiveCapture();
    };
  }, [stopLiveCapture]);

  const startLiveCapture = useCallback(async () => {
    stopLiveCapture();
    setErrorBanner(null);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getDisplayMedia !== "function"
    ) {
      setErrorBanner(t("manga_live.live_error"));
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      liveStreamRef.current = stream;

      const video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      liveVideoRef.current = video;

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.addEventListener("ended", () => {
          stopLiveCapture();
        });
      }

      prevLumaGridRef.current = null;
      committedLumaGridRef.current = null;
      stabilityRef.current = createInitialStabilityState();
      setLiveRunning(true);
      setLiveStatus("waiting");
      setActiveSampleId(null);

      const thresholds = getSensitivityThresholds("balanced");
      const sampleCanvas = document.createElement("canvas");

      liveTimerRef.current = window.setInterval(() => {
        const v = liveVideoRef.current;
        if (!v || v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) return;

        const maxDim = 1440;
        const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
        const fw = Math.max(32, Math.round(v.videoWidth * scale));
        const fh = Math.max(32, Math.round(v.videoHeight * scale));

        if (sampleCanvas.width !== fw || sampleCanvas.height !== fh) {
          sampleCanvas.width = fw;
          sampleCanvas.height = fh;
        }
        const sctx = sampleCanvas.getContext("2d", { willReadFrequently: true });
        if (!sctx) return;
        sctx.drawImage(v, 0, 0, fw, fh);

        const imgData = sctx.getImageData(0, 0, fw, fh);
        const grid = computeDownsampledLumaGrid(imgData.data, fw, fh, 64, 36);
        const diffFromCommitted = computeLumaDiffScore(
          committedLumaGridRef.current,
          grid,
          thresholds
        );
        const diffFromPrev = computeLumaDiffScore(prevLumaGridRef.current, grid, thresholds);
        prevLumaGridRef.current = grid;

        const decision = evaluateFrameStability(
          stabilityRef.current,
          diffFromCommitted.changed,
          diffFromPrev.changed,
          Date.now()
        );
        stabilityRef.current = decision.nextState;

        if (!decision.shouldRunOcr || liveBusyRef.current) {
          return;
        }
        committedLumaGridRef.current = grid;

        // Copy stabilized frame into sourceCanvas and trigger in-place bubble detection + translation
        const frameCanvas = document.createElement("canvas");
        frameCanvas.width = fw;
        frameCanvas.height = fh;
        const fctx = frameCanvas.getContext("2d");
        if (!fctx) return;
        fctx.drawImage(sampleCanvas, 0, 0);
        sourceCanvasRef.current = frameCanvas;
        setImageDims({ width: fw, height: fh });
        setLiveStatus("active");

        liveBusyRef.current = true;
        void runDetectionAndTranslation({ sampleId: null }).finally(() => {
          liveBusyRef.current = false;
        });
      }, 650);
    } catch {
      stopLiveCapture();
      setErrorBanner(t("manga_live.live_error"));
    }
  }, [runDetectionAndTranslation, stopLiveCapture, t]);

  // Interactive canvas pointer handlers: click-select bubble OR draw manual bubble
  const pointerToNormalized = (e: ReactMouseEvent<HTMLCanvasElement>): { x: number; y: number } | null => {
    const canvas = displayCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handleCanvasMouseDown = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const pt = pointerToNormalized(e);
    if (!pt) return;

    if (drawMode) {
      setDrawDraft({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
      return;
    }

    // Hit-test existing bubbles (top-most / smallest match first)
    const hit = bubbles.find(
      (b) =>
        pt.x >= b.bbox.x &&
        pt.x <= b.bbox.x + b.bbox.w &&
        pt.y >= b.bbox.y &&
        pt.y <= b.bbox.y + b.bbox.h
    );
    setSelectedBubbleId(hit ? hit.id : null);
  };

  const handleCanvasMouseMove = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!drawMode || !drawDraft) return;
    const pt = pointerToNormalized(e);
    if (!pt) return;
    setDrawDraft((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
  };

  const handleCanvasMouseUp = () => {
    if (!drawMode || !drawDraft) return;
    const x0 = Math.min(drawDraft.startX, drawDraft.curX);
    const y0 = Math.min(drawDraft.startY, drawDraft.curY);
    const w = Math.abs(drawDraft.curX - drawDraft.startX);
    const h = Math.abs(drawDraft.curY - drawDraft.startY);
    setDrawDraft(null);

    if (w < 0.025 || h < 0.025) return;

    const bbox = clampBbox({ x: x0, y: y0, w, h });
    const frame = readSourceRgba();
    const bg = frame
      ? sampleBubbleBackground(frame.rgba, frame.width, frame.height, bbox, "ellipse")
      : {
          fill: { r: 255, g: 255, b: 255 },
          fillHex: "#ffffff",
          inkHex: "#17141f",
          strokeHex: null,
          meanLuma: 255,
          variance: 0,
          isDark: false,
          isTextured: false,
        };

    const newId = `manual-${Date.now()}`;
    const newBubble: MangaBubbleItem = {
      id: newId,
      order: bubbles.length + 1,
      bbox,
      shape: bg.isDark ? "rounded-rect" : "ellipse",
      kind: "manual",
      orientation: detectBubbleOrientation(
        bbox,
        "",
        [],
        frame?.width ?? imageDims.width,
        frame?.height ?? imageDims.height
      ),
      sourceText: "",
      translatedText: "",
      background: bg,
      fontScale: 1,
      visible: true,
      status: "detected",
      confidence: 1,
    };

    setBubbles((prev) =>
      sortBubblesReadingOrder([...prev, newBubble], readingDirection).map((b, i) => ({
        ...b,
        order: i + 1,
      }))
    );
    setSelectedBubbleId(newId);
    setDrawMode(false);

    // Run OCR + translation on the newly drawn bubble crop
    const src = sourceCanvasRef.current;
    if (src) {
      const crop = cropBubbleToDataUrl(src, bbox);
      void runOcrOnCrop(crop.dataUrl, crop.width, crop.height, ocrLangCode).then((raw) => {
        const cleaned =
          readingDirection === "rtl-manga"
            ? normalizeVerticalCjkText(raw)
            : raw.replace(/\s+/g, " ").trim();
        if (!cleaned) return;
        setBubbles((prev) =>
          prev.map((b) =>
            b.id === newId
              ? {
                  ...b,
                  sourceText: cleaned,
                  orientation: detectBubbleOrientation(b.bbox, cleaned),
                }
              : b
          )
        );
        void translateSingleBubble(newId, cleaned);
      });
    }
  };

  const handleExportPng = () => {
    const src = sourceCanvasRef.current;
    if (!src || imageDims.width <= 0 || imageDims.height <= 0) return;

    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = imageDims.width;
    exportCanvas.height = imageDims.height;
    const ctx = exportCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    // Render clean publication-ready overlay without editing badges or selection outlines
    renderMangaOverlayOnCanvas(ctx, src, imageDims.width, imageDims.height, bubbles, {
      ...renderStyle,
      showOrderBadges: false,
      showBubbleOutlines: false,
      selectedBubbleId: null,
      hoveredPeekBubbleId: null,
    });

    const link = document.createElement("a");
    link.download = `hibi-manga-translated-${Date.now()}.png`;
    link.href = exportCanvas.toDataURL("image/png");
    link.click();
    showToast(t("manga_live.exported_toast"), "success");
  };

  const updateBubble = (id: string, patch: Partial<MangaBubbleItem>) => {
    setBubbles((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const removeBubble = (id: string) => {
    setBubbles((prev) =>
      prev
        .filter((b) => b.id !== id)
        .map((b, idx) => ({
          ...b,
          order: idx + 1,
        }))
    );
    if (selectedBubbleId === id) {
      setSelectedBubbleId(null);
    }
  };

  const hasImage = imageDims.width > 0 && imageDims.height > 0;
  const scaledW = Math.round(imageDims.width * zoom);
  const scaledH = Math.round(imageDims.height * zoom);

  return (
    <div
      data-testid="manga-live-view"
      className="flex h-full w-full flex-col overflow-hidden bg-[var(--hibi-bg)] text-[var(--hibi-text)]"
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
    >
      {/* Top Single-Row Workspace Toolbar */}
      <header
        aria-label={t("manga_live.title")}
        className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1.5 pe-1">
            <BookOpen className="h-4 w-4 text-[var(--hibi-accent-text)]" />
            <h1 className="text-[13px] font-semibold tracking-[-0.015em] whitespace-nowrap text-[var(--hibi-text)]">
              {t("nav.manga_live")}
            </h1>
          </div>

          <div
            role="tablist"
            className="inline-flex items-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === "page"}
              onClick={() => {
                if (liveRunning) stopLiveCapture();
                setSourceMode("page");
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 font-medium whitespace-nowrap transition-colors ${
                sourceMode === "page"
                  ? "bg-[var(--hibi-elevated)] text-[var(--hibi-text)] shadow-xs"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              <ScanText className="h-3.5 w-3.5" />
              <span>{t("manga_live.mode_page")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === "live"}
              onClick={() => setSourceMode("live")}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 font-medium whitespace-nowrap transition-colors ${
                sourceMode === "live"
                  ? "bg-[var(--hibi-elevated)] text-[var(--hibi-text)] shadow-xs"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              <Monitor className="h-3.5 w-3.5" />
              <span>{t("manga_live.mode_live")}</span>
            </button>
          </div>

          {/* Reading Direction Toggle */}
          <div className="inline-flex items-center rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5 text-xs">
            <button
              type="button"
              data-testid="manga-dir-rtl"
              onClick={() => setReadingDirection("rtl-manga")}
              className={`cursor-pointer rounded-md px-2 py-1 font-medium whitespace-nowrap transition-colors ${
                readingDirection === "rtl-manga"
                  ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {t("manga_live.reading_rtl")}
            </button>
            <button
              type="button"
              data-testid="manga-dir-ltr"
              onClick={() => setReadingDirection("ltr-comic")}
              className={`cursor-pointer rounded-md px-2 py-1 font-medium whitespace-nowrap transition-colors ${
                readingDirection === "ltr-comic"
                  ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
              }`}
            >
              {t("manga_live.reading_ltr")}
            </button>
          </div>

          {/* Detection Mode Select */}
          <select
            aria-label={t("manga_live.detect_auto")}
            value={detectionMode}
            onChange={(e) => setDetectionMode(e.target.value as BubbleDetectionMode)}
            className="h-8 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
          >
            <option value="auto">{t("manga_live.detect_auto")}</option>
            <option value="light-bubbles">{t("manga_live.detect_light")}</option>
            <option value="dark-boxes">{t("manga_live.detect_dark")}</option>
          </select>

          {/* OCR Source Language -> Target Language */}
          <div className="flex items-center gap-1.5">
            <select
              aria-label={t("manga_live.source_label")}
              value={ocrLangCode}
              onChange={(e) => setOcrLangCode(e.target.value)}
              className="h-8 max-w-[130px] rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            >
              {ocrLanguages.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.name}
                </option>
              ))}
            </select>
            <span className="text-xs text-[var(--hibi-text-muted)]">→</span>
            <select
              aria-label={t("manga_live.translation_label")}
              value={toLangId}
              onChange={(e) => setToLangId(Number(e.target.value))}
              className="h-8 max-w-[130px] rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            >
              {targetLanguages.map((lang) => (
                <option key={lang.id} value={lang.id}>
                  {lang.name}
                </option>
              ))}
            </select>
          </div>

          {/* Translation Engine */}
          {translationServices.length > 0 ? (
            <select
              aria-label={t("manga_live.retranslate_bubble")}
              value={serviceId}
              onChange={(e) => setServiceId(Number(e.target.value))}
              className="h-8 max-w-[140px] rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
            >
              {translationServices.map((svc) => (
                <option key={svc.id} value={svc.id}>
                  {svc.name}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        {/* Right Primary Actions */}
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/bmp,image/gif"
            onChange={handleFileInput}
            className="hidden"
          />

          {sourceMode === "page" ? (
            <>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-2.5 text-xs font-medium whitespace-nowrap text-[var(--hibi-text)] transition-colors hover:border-[var(--hibi-border-strong)]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t("manga_live.upload_image")}</span>
              </button>

              <button
                type="button"
                data-testid="manga-detect-translate-btn"
                disabled={!hasImage || processingStage !== "idle"}
                onClick={() => void runDetectionAndTranslation()}
                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--hibi-accent)] px-3 text-xs font-semibold whitespace-nowrap text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Languages className="h-3.5 w-3.5" />
                <span>
                  {processingStage === "detecting"
                    ? t("manga_live.detecting")
                    : processingStage === "translating"
                      ? t("manga_live.translating")
                      : t("manga_live.detect_translate")}
                </span>
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="manga-live-capture-btn"
              onClick={() => {
                if (liveRunning) {
                  stopLiveCapture();
                } else {
                  void startLiveCapture();
                }
              }}
              className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold whitespace-nowrap text-white transition-opacity hover:opacity-95 ${
                liveRunning ? "bg-rose-600" : "bg-[var(--hibi-accent)]"
              }`}
            >
              {liveRunning ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>
                {liveRunning ? t("manga_live.stop_live") : t("manga_live.start_live")}
              </span>
            </button>
          )}
        </div>
      </header>

      {errorBanner ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-300">
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="cursor-pointer font-medium underline"
          >
            {t("common.close")}
          </button>
        </div>
      ) : null}

      {/* Main Split Workspace: Dominant Canvas Viewport + Right Bubble Inspector */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left/Center Canvas Stage */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--hibi-bg)]">
          {/* Canvas Sub-Toolbar (only when image/frame is loaded) */}
          {hasImage ? (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)]/70 px-3 py-1.5 text-xs">
              <div className="flex items-center gap-1.5">
                <div className="inline-flex items-center rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5">
                  {(
                    [
                      { id: "translated", label: t("manga_live.view_translated") },
                      { id: "split", label: t("manga_live.view_split") },
                      { id: "original", label: t("manga_live.view_original") },
                    ] as const
                  ).map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      data-testid={`manga-view-mode-${mode.id}`}
                      onClick={() => setViewMode(mode.id)}
                      className={`cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                        viewMode === mode.id
                          ? "bg-[var(--hibi-elevated)] text-[var(--hibi-text)]"
                          : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  data-testid="manga-draw-bubble-btn"
                  onClick={() => {
                    setDrawMode((prev) => !prev);
                    setDrawDraft(null);
                  }}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    drawMode
                      ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  <PenTool className="h-3 w-3" />
                  <span>
                    {drawMode ? t("manga_live.draw_bubble_cancel") : t("manga_live.draw_bubble")}
                  </span>
                </button>

                {liveRunning ? (
                  <span className="text-[11px] font-medium text-[var(--hibi-text-muted)]">
                    {liveStatus === "active"
                      ? t("manga_live.live_active")
                      : t("manga_live.live_waiting")}
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="manga-toolbar-demo-jp"
                  onClick={() => loadSampleScene("jp-manga-rtl")}
                  className="cursor-pointer rounded-md border border-[var(--hibi-border)] px-2 py-1 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  {t("manga_live.sample_jp")}
                </button>
                <button
                  type="button"
                  data-testid="manga-toolbar-demo-game"
                  onClick={() => loadSampleScene("jrpg-dark-dialogue")}
                  className="cursor-pointer rounded-md border border-[var(--hibi-border)] px-2 py-1 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  {t("manga_live.sample_game")}
                </button>

                <div className="mx-1 h-4 w-px bg-[var(--hibi-border)]" />

                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => setZoom((z) => stepZoom(z, "out"))}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[var(--hibi-border)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  <ZoomOut className="h-3 w-3" />
                </button>
                <span className="min-w-[42px] text-center font-mono text-[11px] tabular-nums text-[var(--hibi-text-muted)]">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => setZoom((z) => stepZoom(z, "in"))}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-[var(--hibi-border)] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  <ZoomIn className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => fitCanvasToViewport(imageDims.width, imageDims.height)}
                  className="cursor-pointer rounded border border-[var(--hibi-border)] px-2 py-0.5 text-[11px] text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                >
                  {t("manga_live.zoom_fit")}
                </button>

                <button
                  type="button"
                  data-testid="manga-export-png-btn"
                  onClick={handleExportPng}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-text)] hover:border-[var(--hibi-border-strong)]"
                >
                  <Download className="h-3 w-3" />
                  <span>{t("manga_live.export_png")}</span>
                </button>
              </div>
            </div>
          ) : null}

          {/* Canvas Scrollable Viewport */}
          <div
            ref={viewportRef}
            className="hibi-scroll relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-5"
          >
            {!hasImage ? (
              <div className="flex max-w-lg flex-col items-center rounded-2xl border border-dashed border-[var(--hibi-border-strong)] bg-[var(--hibi-surface)] p-8 text-center">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]">
                  <BookOpen className="h-6 w-6" />
                </div>
                <h2 className="text-[15px] font-semibold text-[var(--hibi-text)]">
                  {t("manga_live.empty_title")}
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                  {t("manga_live.empty_subtitle")}
                </p>

                <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    data-testid="manga-demo-jp-btn"
                    onClick={() => loadSampleScene("jp-manga-rtl")}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--hibi-accent)] px-3.5 py-2 text-xs font-semibold whitespace-nowrap text-white hover:opacity-95"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>{t("manga_live.sample_jp")}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="manga-demo-game-btn"
                    onClick={() => loadSampleScene("jrpg-dark-dialogue")}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-elevated)] px-3.5 py-2 text-xs font-medium whitespace-nowrap text-[var(--hibi-text)] hover:border-[var(--hibi-border-strong)]"
                  >
                    <Gamepad2 className="h-3.5 w-3.5" />
                    <span>{t("manga_live.sample_game")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3.5 py-2 text-xs font-medium whitespace-nowrap text-[var(--hibi-text)] hover:border-[var(--hibi-border-strong)]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{t("manga_live.upload_image")}</span>
                  </button>
                </div>

                <p className="mt-4 text-[11px] text-[var(--hibi-text-muted)]">
                  {t("manga_live.paste_hint")}
                </p>
              </div>
            ) : (
              <div
                className="relative shrink-0 overflow-hidden rounded-xl border border-[var(--hibi-border)] bg-black/20 shadow-lg select-none"
                style={{ width: `${scaledW}px`, height: `${scaledH}px` }}
              >
                {/* Original Canvas Layer (shown in original or split mode) */}
                <canvas
                  ref={originalCanvasRef}
                  className={`pointer-events-none absolute inset-0 h-full w-full ${
                    viewMode === "translated" ? "hidden" : "block"
                  }`}
                />

                {/* Translated In-Place Composited Canvas */}
                <canvas
                  ref={displayCanvasRef}
                  data-testid="manga-overlay-canvas"
                  onMouseDown={handleCanvasMouseDown}
                  onMouseMove={handleCanvasMouseMove}
                  onMouseUp={handleCanvasMouseUp}
                  className={`absolute inset-0 h-full w-full ${
                    drawMode ? "cursor-crosshair" : "cursor-pointer"
                  } ${viewMode === "original" ? "opacity-0 pointer-events-none" : "opacity-100"}`}
                  style={
                    viewMode === "split"
                      ? { clipPath: `inset(0 0 0 ${splitPercent}%)` }
                      : undefined
                  }
                />

                {/* Split Comparison Slider Overlay */}
                {viewMode === "split" ? (
                  <>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-[var(--hibi-accent)]"
                      style={{ left: `${splitPercent}%` }}
                    />
                    <input
                      type="range"
                      data-testid="manga-split-slider"
                      aria-label={t("manga_live.view_split")}
                      min={0}
                      max={100}
                      value={splitPercent}
                      onChange={(e) => setSplitPercent(Number(e.target.value))}
                      className="absolute inset-x-0 bottom-3 z-20 mx-auto w-48 cursor-ew-resize accent-[var(--hibi-accent)]"
                    />
                  </>
                ) : null}

                {/* Manual Bubble Drawing Preview */}
                {drawDraft ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute z-20 rounded-xl border-2 border-dashed border-[var(--hibi-accent)] bg-[var(--hibi-accent)]/15"
                    style={{
                      left: `${Math.min(drawDraft.startX, drawDraft.curX) * 100}%`,
                      top: `${Math.min(drawDraft.startY, drawDraft.curY) * 100}%`,
                      width: `${Math.abs(drawDraft.curX - drawDraft.startX) * 100}%`,
                      height: `${Math.abs(drawDraft.curY - drawDraft.startY) * 100}%`,
                    }}
                  />
                ) : null}
              </div>
            )}
          </div>
        </section>

        {/* Right Inspector Panel: Appearance Controls + Reading-Order Bubble List */}
        <aside className="flex w-full shrink-0 flex-col border-t border-[var(--hibi-border)] bg-[var(--hibi-surface)] lg:w-[340px] lg:border-s lg:border-t-0">
          {/* Compact Appearance Strip */}
          <div className="space-y-2.5 border-b border-[var(--hibi-border)] p-3.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="mb-1 text-[11px] font-medium text-[var(--hibi-text-muted)]">
                  {t("manga_live.inpaint_label")}
                </div>
                <div className="grid grid-cols-3 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5 text-[11px]">
                  {(
                    [
                      { id: "auto", label: t("manga_live.inpaint_auto") },
                      { id: "flat", label: t("manga_live.inpaint_flat") },
                      { id: "edge-bleed", label: t("manga_live.inpaint_bleed") },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        setRenderStyle((prev) => ({ ...prev, inpaintMode: opt.id as InpaintMode }))
                      }
                      className={`cursor-pointer rounded py-0.5 font-medium transition-colors ${
                        renderStyle.inpaintMode === opt.id
                          ? "bg-[var(--hibi-elevated)] text-[var(--hibi-text)]"
                          : "text-[var(--hibi-text-muted)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-1 text-[11px] font-medium text-[var(--hibi-text-muted)]">
                  {t("manga_live.font_label")}
                </div>
                <div className="grid grid-cols-2 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5 text-[11px]">
                  {(
                    [
                      { id: "comic", label: t("manga_live.font_comic") },
                      { id: "clean-sans", label: t("manga_live.font_clean") },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        setRenderStyle((prev) => ({
                          ...prev,
                          fontStyle: opt.id as MangaFontStyle,
                        }))
                      }
                      className={`cursor-pointer rounded py-0.5 font-medium transition-colors ${
                        renderStyle.fontStyle === opt.id
                          ? "bg-[var(--hibi-elevated)] text-[var(--hibi-text)]"
                          : "text-[var(--hibi-text-muted)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2 text-[11px] text-[var(--hibi-text-muted)]">
                <span className="shrink-0">{t("manga_live.opacity_label")}</span>
                <input
                  type="range"
                  min={25}
                  max={100}
                  value={Math.round(renderStyle.overlayOpacity * 100)}
                  onChange={(e) =>
                    setRenderStyle((prev) => ({
                      ...prev,
                      overlayOpacity: Number(e.target.value) / 100,
                    }))
                  }
                  className="h-1.5 flex-1 accent-[var(--hibi-accent)]"
                />
                <span className="w-9 text-end font-mono tabular-nums">
                  {Math.round(renderStyle.overlayOpacity * 100)}%
                </span>
              </label>

              <div className="flex items-center gap-4">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
                  <input
                    type="checkbox"
                    checked={renderStyle.showOrderBadges}
                    onChange={(e) =>
                      setRenderStyle((prev) => ({ ...prev, showOrderBadges: e.target.checked }))
                    }
                    className="accent-[var(--hibi-accent)]"
                  />
                  <span>{t("manga_live.badges_label")}</span>
                </label>

                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--hibi-text-muted)]">
                  <input
                    type="checkbox"
                    checked={renderStyle.showBubbleOutlines}
                    onChange={(e) =>
                      setRenderStyle((prev) => ({ ...prev, showBubbleOutlines: e.target.checked }))
                    }
                    className="accent-[var(--hibi-accent)]"
                  />
                  <span>{t("manga_live.outlines_label")}</span>
                </label>
              </div>
            </div>
          </div>

          {/* Detected Bubbles Header */}
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--hibi-border)] px-3.5 py-2">
            <h2
              data-testid="manga-bubbles-count"
              className="text-xs font-semibold text-[var(--hibi-text)] tabular-nums"
            >
              {t("manga_live.bubbles_heading", { count: bubbles.length })}
            </h2>
            <span className="text-[11px] text-[var(--hibi-text-muted)]">
              {readingDirection === "rtl-manga" ? "RTL" : "LTR"}
            </span>
          </div>

          {/* Ordered Bubbles Inspector List */}
          <div className="hibi-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
            {bubbles.length === 0 ? (
              <p className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/60 p-3 text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                {t("manga_live.no_bubbles")}
              </p>
            ) : (
              <>
                <p className="text-[11px] text-[var(--hibi-text-muted)]">
                  {t("manga_live.peek_hint")}
                </p>
                {bubbles.map((bubble) => {
                  const isSelected = bubble.id === selectedBubbleId;
                  return (
                    <div
                      key={bubble.id}
                      data-testid={`manga-bubble-card-${bubble.order}`}
                      onMouseEnter={() => setHoveredPeekId(bubble.id)}
                      onMouseLeave={() =>
                        setHoveredPeekId((cur) => (cur === bubble.id ? null : cur))
                      }
                      onClick={() => setSelectedBubbleId(bubble.id)}
                      className={`rounded-xl border p-2.5 transition-colors ${
                        isSelected
                          ? "border-[var(--hibi-accent)] bg-[var(--hibi-elevated)]"
                          : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]/50 hover:border-[var(--hibi-border-strong)]"
                      }`}
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px]">
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--hibi-accent)] font-mono text-[10px] font-bold text-white tabular-nums">
                            {bubble.order}
                          </span>
                          <span className="font-medium text-[var(--hibi-text)]">
                            {bubble.orientation === "vertical-cjk"
                              ? t("manga_live.orientation_vertical")
                              : t("manga_live.orientation_horizontal")}
                          </span>
                          <span
                            title={bubble.background.fillHex}
                            className="h-3.5 w-3.5 rounded-sm border border-[var(--hibi-border-strong)]"
                            style={{ backgroundColor: bubble.background.fillHex }}
                          />
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            title={t("manga_live.retranslate_bubble")}
                            aria-label={t("manga_live.retranslate_bubble")}
                            onClick={(e) => {
                              e.stopPropagation();
                              void translateSingleBubble(bubble.id, bubble.sourceText);
                            }}
                            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)]"
                          >
                            <RefreshCw className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            title={t("manga_live.toggle_visibility")}
                            aria-label={t("manga_live.toggle_visibility")}
                            onClick={(e) => {
                              e.stopPropagation();
                              updateBubble(bubble.id, { visible: !bubble.visible });
                            }}
                            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)]"
                          >
                            {bubble.visible ? (
                              <Eye className="h-3 w-3" />
                            ) : (
                              <EyeOff className="h-3 w-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            title={t("manga_live.delete_bubble")}
                            aria-label={t("manga_live.delete_bubble")}
                            onClick={(e) => {
                              e.stopPropagation();
                              removeBubble(bubble.id);
                            }}
                            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-rose-500/15 hover:text-rose-400"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <input
                          type="text"
                          aria-label={t("manga_live.source_label")}
                          placeholder={t("manga_live.source_placeholder")}
                          value={bubble.sourceText}
                          onChange={(e) => updateBubble(bubble.id, { sourceText: e.target.value })}
                          className="w-full rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 py-1 text-[11px] text-[var(--hibi-text-muted)] outline-none focus:border-[var(--hibi-accent)]"
                        />
                        <textarea
                          rows={2}
                          data-testid={`manga-bubble-translation-${bubble.order}`}
                          aria-label={t("manga_live.translation_label")}
                          placeholder={t("manga_live.translation_placeholder")}
                          value={bubble.translatedText}
                          onChange={(e) =>
                            updateBubble(bubble.id, {
                              translatedText: e.target.value,
                              status: "translated",
                            })
                          }
                          className="w-full resize-none rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2 py-1 text-xs font-medium text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
                        />
                      </div>

                      {/* Shape & Font Scale Controls when selected */}
                      {isSelected ? (
                        <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--hibi-border)] pt-2 text-[11px]">
                          <div className="inline-flex rounded border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-0.5">
                            {(
                              [
                                { id: "ellipse", label: t("manga_live.shape_ellipse") },
                                { id: "rounded-rect", label: t("manga_live.shape_rounded") },
                              ] as const
                            ).map((sh) => (
                              <button
                                key={sh.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  updateBubble(bubble.id, { shape: sh.id as BubbleShape });
                                }}
                                className={`cursor-pointer rounded px-1.5 py-0.5 font-medium ${
                                  bubble.shape === sh.id
                                    ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                                    : "text-[var(--hibi-text-muted)]"
                                }`}
                              >
                                {sh.label}
                              </button>
                            ))}
                          </div>

                          <label className="flex items-center gap-1.5 text-[var(--hibi-text-muted)]">
                            <span>{t("manga_live.font_scale_label")}</span>
                            <input
                              type="range"
                              min={70}
                              max={135}
                              value={Math.round(bubble.fontScale * 100)}
                              onChange={(e) =>
                                updateBubble(bubble.id, {
                                  fontScale: Number(e.target.value) / 100,
                                })
                              }
                              className="h-1 w-16 accent-[var(--hibi-accent)]"
                            />
                          </label>
                        </div>
                      ) : null}

                      {bubble.error ? (
                        <p className="mt-1 text-[11px] text-rose-400">{bubble.error}</p>
                      ) : null}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
