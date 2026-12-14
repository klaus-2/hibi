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
  Layers,
  Monitor,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  RefreshCw,
  ScanEye,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { useI18n } from "@/lib/i18n/useI18n";
import { invoke } from "@/lib/tauri";
import { CAP_TRANSLATE, type WindowInspectInfo } from "@/types/hibi";
import {
  buildOcrProviderOptions,
  resolveInitialOcrProviderId,
} from "@/lib/ocrWorkspace";
import {
  CONTINUOUS_INTERVAL_OPTIONS,
  ContinuousTranslationCache,
  MAX_ROIS_PER_PROFILE,
  MultiRoiTracker,
  appendCaptionEntry,
  applyManualProfileSelection,
  applyNormalizedResizeHandle,
  buildMultiRoiTemplate,
  clampNormalizedRegion,
  composeMultiRoiCaption,
  computeCompositeNormalizedBounds,
  computeDownsampledLumaGrid,
  createContinuousOcrRoi,
  createInitialAppProfileSwitchState,
  deleteAppProfile,
  evaluateAppProfileAutoSwitch,
  formatCaptionsAsText,
  loadContinuousOcrAppProfiles,
  loadContinuousOcrSettings,
  normalizedToPixelCrop,
  parseWindowTargetFromTrackLabel,
  prepareCroppedCanvasForOcr,
  saveContinuousOcrAppProfiles,
  saveContinuousOcrSettings,
  selectRoisDueForOcr,
  shouldRetranslateOcrText,
  upsertAppProfile,
  type AppProfileSwitchState,
  type AppWindowTarget,
  type ContinuousCaptionEntry,
  type ContinuousDisplayMode,
  type ContinuousFontSize,
  type ContinuousOcrAppProfile,
  type ContinuousOcrRoi,
  type ContinuousOcrSettings,
  type ContinuousPipelinePhase,
  type ContinuousPreprocessMode,
  type DiffSensitivity,
  type MultiRoiTemplateId,
  type NormalizedRegion,
  type OcrRoiRole,
  type ResizeHandleDir,
  type RoiSampleEvaluation,
} from "@/lib/ocr/continuousOcrEngine";
import {
  recognizeContinuousFrame,
  translateContinuousText,
} from "@/lib/ocr/continuousOcrRunner";
import { ContinuousOcrProfilesPanel } from "@/components/ocr/ContinuousOcrProfilesPanel";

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

interface PixelBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface DocumentPiPApi {
  requestWindow: (opts?: { width?: number; height?: number }) => Promise<Window>;
}

const RESIZE_HANDLES: ReadonlyArray<{
  dir: ResizeHandleDir;
  left: string;
  top: string;
  cursor: string;
}> = [
  { dir: "nw", left: "-5px", top: "-5px", cursor: "nwse-resize" },
  { dir: "n", left: "calc(50% - 4px)", top: "-5px", cursor: "ns-resize" },
  { dir: "ne", left: "calc(100% - 4px)", top: "-5px", cursor: "nesw-resize" },
  { dir: "e", left: "calc(100% - 4px)", top: "calc(50% - 4px)", cursor: "ew-resize" },
  { dir: "se", left: "calc(100% - 4px)", top: "calc(100% - 4px)", cursor: "nwse-resize" },
  { dir: "s", left: "calc(50% - 4px)", top: "calc(100% - 4px)", cursor: "ns-resize" },
  { dir: "sw", left: "-5px", top: "calc(100% - 4px)", cursor: "nesw-resize" },
  { dir: "w", left: "-5px", top: "calc(50% - 4px)", cursor: "ew-resize" },
];

const EMPTY_WINDOW_TARGET: AppWindowTarget = {
  executable: "",
  className: "",
  windowTitle: "",
};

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

function roiToStageBox(region: NormalizedRegion, mediaBox: RenderedMediaBox): PixelBox {
  return {
    left: Math.round(mediaBox.left + region.x * mediaBox.width),
    top: Math.round(mediaBox.top + region.y * mediaBox.height),
    width: Math.max(12, Math.round(region.width * mediaBox.width)),
    height: Math.max(12, Math.round(region.height * mediaBox.height)),
  };
}

function nextAutoRoleForCount(count: number): OcrRoiRole {
  if (count === 0) return "dialogue";
  if (count === 1) return "speaker";
  if (count === 2) return "objective";
  if (count === 3) return "hud";
  return "custom";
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

  // Multi-ROI & Per-App Profile state
  const [rois, setRois] = useState<ContinuousOcrRoi[]>([]);
  const [selectedRoiId, setSelectedRoiId] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ContinuousOcrAppProfile[]>(() =>
    loadContinuousOcrAppProfiles()
  );
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [detectedWindow, setDetectedWindow] =
    useState<AppWindowTarget>(EMPTY_WINDOW_TARGET);
  const [simulatedWindow, setSimulatedWindow] = useState<AppWindowTarget | null>(null);

  const [dragMode, setDragMode] = useState<"none" | "draw" | "move" | "resize">("none");
  const [isRunning, setIsRunning] = useState(false);
  const [pipelinePhase, setPipelinePhase] = useState<ContinuousPipelinePhase>("idle");
  const [latestEntry, setLatestEntry] = useState<ContinuousCaptionEntry | null>(null);
  const [latestByRoi, setLatestByRoi] = useState<Record<string, ContinuousCaptionEntry>>({});
  const [history, setHistory] = useState<ContinuousCaptionEntry[]>([]);
  const [historySearch, setHistorySearch] = useState("");
  const [lastError, setLastError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [profilesOpen, setProfilesOpen] = useState(false);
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
  const roiTrackerRef = useRef<MultiRoiTracker>(new MultiRoiTracker());
  const switchStateRef = useRef<AppProfileSwitchState>(
    createInitialAppProfileSwitchState(null)
  );
  const translationCacheRef = useRef<ContinuousTranslationCache>(
    new ContinuousTranslationCache(160)
  );
  const inFlightRef = useRef(false);
  const runEpochRef = useRef(0);

  const dragRoiIdRef = useRef<string | null>(null);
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

  const ocrProviders = useMemo(() => buildOcrProviderOptions(options), [options]);

  const ocrLangCode = useMemo(() => {
    return ocrEntries.find((e) => e.id === ocrLangId)?.code || "eng";
  }, [ocrEntries, ocrLangId]);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? null,
    [activeProfileId, profiles]
  );

  const enabledRois = useMemo(
    () =>
      [...rois]
        .filter((r) => r.enabled)
        .sort((a, b) => a.priority - b.priority),
    [rois]
  );

  const selectedRoi = useMemo(
    () => rois.find((r) => r.id === selectedRoiId) ?? rois[0] ?? null,
    [rois, selectedRoiId]
  );

  const templateLabels = useMemo(
    () => ({
      speaker: t("continuous_ocr.roi_role_speaker"),
      dialogue: t("continuous_ocr.roi_role_dialogue"),
      objective: t("continuous_ocr.roi_role_objective"),
      subtitle: t("continuous_ocr.roi_default_subtitle"),
    }),
    [t]
  );

  const getDefaultLabelForRole = useCallback(
    (role: OcrRoiRole, count: number): string => {
      switch (role) {
        case "speaker":
          return t("continuous_ocr.roi_role_speaker");
        case "dialogue":
          return count === 0
            ? t("continuous_ocr.roi_default_subtitle")
            : t("continuous_ocr.roi_role_dialogue");
        case "objective":
          return t("continuous_ocr.roi_role_objective");
        case "hud":
          return t("continuous_ocr.roi_role_hud");
        default:
          return `${t("continuous_ocr.roi_role_custom")} ${count + 1}`;
      }
    },
    [t]
  );

  const updateSettings = useCallback((patch: Partial<ContinuousOcrSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveContinuousOcrSettings(next);
      return next;
    });
  }, []);

  const resetCaptureBaseline = useCallback((roiId?: string) => {
    if (roiId) {
      roiTrackerRef.current.resetRoi(roiId);
    } else {
      roiTrackerRef.current.resetAll();
    }
  }, []);

  // Keep tracker pruned whenever ROI list changes
  useEffect(() => {
    roiTrackerRef.current.pruneToIds(new Set(rois.map((r) => r.id)));
  }, [rois]);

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

  // Apply a profile (from auto-switch or manual click)
  const applyProfileToSession = useCallback(
    (profile: ContinuousOcrAppProfile, opts: { manual: boolean; showNotice?: boolean }) => {
      const clonedRois = profile.rois.map((r) => ({
        ...r,
        region: clampNormalizedRegion(r.region),
      }));
      setRois(clonedRois);
      setSelectedRoiId(clonedRois[0]?.id ?? null);
      setActiveProfileId(profile.id);
      if (typeof profile.ocrLangId === "number") setOcrLangId(profile.ocrLangId);
      if (typeof profile.toLangId === "number") setToLangId(profile.toLangId);
      setLatestByRoi({});
      resetCaptureBaseline();
      runEpochRef.current += 1;

      if (opts.manual) {
        switchStateRef.current = applyManualProfileSelection(
          switchStateRef.current,
          profile.id,
          simulatedWindow ?? detectedWindow
        );
      }
      if (opts.showNotice) {
        showToast(
          t("continuous_ocr.auto_switched_toast", { name: profile.name }),
          undefined,
          "info"
        );
      }
    },
    [detectedWindow, resetCaptureBaseline, showToast, simulatedWindow, t]
  );

  // Detect active OS foreground window (reusing win32_hooks / blocklistEngine target)
  const handleDetectActiveWindow = useCallback(async (): Promise<AppWindowTarget | null> => {
    try {
      const info = await invoke<WindowInspectInfo>("inspect_foreground_window");
      const target: AppWindowTarget = {
        executable: info?.executable ?? "",
        className: info?.class_name ?? "",
        windowTitle: info?.window_title ?? "",
      };
      const hasNative = Boolean(target.executable || target.className || target.windowTitle);
      if (hasNative) {
        setDetectedWindow(target);
        return target;
      }
    } catch {
      // Fallback below
    }
    const track = streamRef.current?.getVideoTracks()[0];
    if (track?.label) {
      const parsed = parseWindowTargetFromTrackLabel(track.label);
      setDetectedWindow(parsed);
      return parsed;
    }
    return null;
  }, []);

  // Immediate evaluation when user simulates a foreground window switch
  const handleSimulateWindow = useCallback(
    (target: AppWindowTarget | null) => {
      setSimulatedWindow(target);
      if (!target || !settings.autoSwitchProfiles || profiles.length === 0) return;
      const decision = evaluateAppProfileAutoSwitch(
        switchStateRef.current,
        target,
        profiles,
        Date.now(),
        { enabled: true, hysteresisMs: 0 }
      );
      switchStateRef.current = decision.nextState;
      if (decision.switched && decision.matchedProfile) {
        applyProfileToSession(decision.matchedProfile, {
          manual: false,
          showNotice: true,
        });
      }
    },
    [applyProfileToSession, profiles, settings.autoSwitchProfiles]
  );

  // Automatic foreground window polling (reuses blocklistEngine active-window match)
  useEffect(() => {
    if (
      phase === "pick-source" ||
      !settings.autoSwitchProfiles ||
      profiles.length === 0
    ) {
      return;
    }

    let cancelled = false;

    const pollWindow = async () => {
      let candidate: AppWindowTarget | null = simulatedWindow;
      if (!candidate) {
        try {
          const info = await invoke<WindowInspectInfo>("inspect_foreground_window");
          if (info && (info.executable || info.class_name || info.window_title)) {
            candidate = {
              executable: info.executable ?? "",
              className: info.class_name ?? "",
              windowTitle: info.window_title ?? "",
            };
            if (!cancelled) setDetectedWindow(candidate);
          }
        } catch {
          // Ignore on web runtime when native hook unavailable
        }
      }

      if (!candidate) {
        const track = streamRef.current?.getVideoTracks()[0];
        if (track?.label) {
          candidate = parseWindowTargetFromTrackLabel(track.label);
          if (!cancelled) setDetectedWindow(candidate);
        }
      }

      if (cancelled || !candidate) return;

      const decision = evaluateAppProfileAutoSwitch(
        switchStateRef.current,
        candidate,
        profiles,
        Date.now(),
        { enabled: settings.autoSwitchProfiles, hysteresisMs: 450 }
      );
      switchStateRef.current = decision.nextState;

      if (decision.switched && decision.matchedProfile) {
        applyProfileToSession(decision.matchedProfile, {
          manual: false,
          showNotice: true,
        });
      }
    };

    const timer = window.setInterval(() => {
      void pollWindow();
    }, 800);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    applyProfileToSession,
    phase,
    profiles,
    settings.autoSwitchProfiles,
    simulatedWindow,
  ]);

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
    if (!selectedRoi || mediaDims.width <= 0 || mediaDims.height <= 0) return null;
    return normalizedToPixelCrop(selectedRoi.region, mediaDims.width, mediaDims.height);
  }, [mediaDims.height, mediaDims.width, selectedRoi]);

  // Load screen/window stream via real getDisplayMedia
  const handleSelectScreen = useCallback(async () => {
    setSourceError(null);
    if (
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getDisplayMedia !== "function"
    ) {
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
        if (track.label) {
          setDetectedWindow(parseWindowTargetFromTrackLabel(track.label));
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
      setRois([]);
      setSelectedRoiId(null);
      setActiveProfileId(null);
      setLatestByRoi({});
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
      setRois([]);
      setSelectedRoiId(null);
      setActiveProfileId(null);
      setLatestByRoi({});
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

  // Multi-ROI manipulation handlers
  const handleAddRoi = useCallback(() => {
    setRois((prev) => {
      if (prev.length >= MAX_ROIS_PER_PROFILE) return prev;
      const role = nextAutoRoleForCount(prev.length);
      const offset = (prev.length % 4) * 0.05;
      const created = createContinuousOcrRoi({
        label: getDefaultLabelForRole(role, prev.length),
        role,
        region: {
          x: Math.min(0.62, 0.16 + offset),
          y: Math.min(0.74, 0.18 + offset * 2.2),
          width: 0.34,
          height: 0.14,
        },
        indexHint: prev.length,
      });
      setSelectedRoiId(created.id);
      return [...prev, created];
    });
  }, [getDefaultLabelForRole]);

  const handleApplyTemplate = useCallback(
    (templateId: MultiRoiTemplateId) => {
      const next = buildMultiRoiTemplate(templateId, templateLabels);
      setRois(next);
      setSelectedRoiId(next[0]?.id ?? null);
      setLatestByRoi({});
      resetCaptureBaseline();
    },
    [resetCaptureBaseline, templateLabels]
  );

  const handleUpdateRoi = useCallback(
    (roiId: string, patch: Partial<ContinuousOcrRoi>) => {
      setRois((prev) =>
        prev.map((item) =>
          item.id === roiId
            ? {
                ...item,
                ...patch,
                region: patch.region
                  ? clampNormalizedRegion(patch.region)
                  : item.region,
              }
            : item
        )
      );
      if (patch.region || patch.enabled !== undefined) {
        resetCaptureBaseline(roiId);
      }
    },
    [resetCaptureBaseline]
  );

  const handleDeleteRoi = useCallback(
    (roiId: string) => {
      setRois((prev) => {
        const next = prev.filter((item) => item.id !== roiId);
        if (selectedRoiId === roiId) {
          setSelectedRoiId(next[0]?.id ?? null);
        }
        return next;
      });
      setLatestByRoi((prev) => {
        if (!(roiId in prev)) return prev;
        const copy = { ...prev };
        delete copy[roiId];
        return copy;
      });
      resetCaptureBaseline(roiId);
    },
    [resetCaptureBaseline, selectedRoiId]
  );

  const handleSaveProfile = useCallback(
    (draft: {
      id?: string;
      name: string;
      executable: string;
      className: string;
      windowTitlePattern?: string;
      autoSwitch: boolean;
    }): boolean => {
      if (rois.length === 0) return false;
      const profileId =
        draft.id ||
        `prof-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const profile: ContinuousOcrAppProfile = {
        id: profileId,
        name: draft.name,
        executable: draft.executable,
        className: draft.className,
        windowTitlePattern: draft.windowTitlePattern,
        autoSwitch: draft.autoSwitch,
        rois: rois.map((r) => ({ ...r, region: clampNormalizedRegion(r.region) })),
        ocrLangId,
        toLangId,
        updatedAt: new Date().toISOString(),
      };
      setProfiles((prev) => {
        const next = upsertAppProfile(prev, profile);
        saveContinuousOcrAppProfiles(next);
        return next;
      });
      setActiveProfileId(profileId);
      switchStateRef.current = {
        ...switchStateRef.current,
        activeProfileId: profileId,
      };
      showToast(
        t("continuous_ocr.profile_saved_toast", { name: profile.name }),
        undefined,
        "success"
      );
      return true;
    },
    [ocrLangId, rois, showToast, t, toLangId]
  );

  const handleDeleteProfile = useCallback(
    (profileId: string) => {
      setProfiles((prev) => {
        const next = deleteAppProfile(prev, profileId);
        saveContinuousOcrAppProfiles(next);
        return next;
      });
      if (activeProfileId === profileId) {
        setActiveProfileId(null);
        switchStateRef.current = createInitialAppProfileSwitchState(null);
      }
      showToast(t("continuous_ocr.profile_deleted_toast"), undefined, "info");
    },
    [activeProfileId, showToast, t]
  );

  // Combined multi-ROI caption for Document PiP and auto-copy
  const combinedCaption = useMemo(
    () => composeMultiRoiCaption(enabledRois, latestByRoi),
    [enabledRois, latestByRoi]
  );

  // Sync Document Picture-in-Picture window content whenever captions or phase change
  const renderPipContent = useCallback(
    (
      win: Window,
      caption: { translated: string; source: string },
      fallbackEntry: ContinuousCaptionEntry | null,
      currentPhase: ContinuousPipelinePhase
    ) => {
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
      const transText = caption.translated || fallbackEntry?.translatedText || "";
      const srcText = caption.source || fallbackEntry?.sourceText || "";
      if (transEl) {
        transEl.textContent = transText || t("continuous_ocr.waiting_for_text");
      }
      if (srcEl) {
        srcEl.textContent = settings.showSourceText && srcText ? srcText : "";
        srcEl.style.display = settings.showSourceText && srcText ? "block" : "none";
      }
    },
    [settings.showSourceText, t]
  );

  useEffect(() => {
    if (pipWinRef.current && !pipWinRef.current.closed) {
      renderPipContent(pipWinRef.current, combinedCaption, latestEntry, pipelinePhase);
    }
  }, [combinedCaption, latestEntry, pipelinePhase, renderPipContent]);

  const handleTogglePip = useCallback(async () => {
    if (pipWinRef.current && !pipWinRef.current.closed) {
      closePipWindow();
      return;
    }
    const api = getDocumentPiP();
    if (!api) return;
    try {
      const pipWin = await api.requestWindow({ width: 520, height: 170 });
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
          overflow: auto;
        }
        #hibi-pip-status {
          font-size: 11px;
          color: #9ba3b5;
          margin-bottom: 6px;
          letter-spacing: 0.02em;
        }
        #hibi-pip-translated {
          font-size: 16px;
          font-weight: 600;
          line-height: 1.38;
          color: #ffffff;
          white-space: pre-line;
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

      renderPipContent(pipWin, combinedCaption, latestEntry, pipelinePhase);
      pipWin.addEventListener("pagehide", () => {
        pipWinRef.current = null;
        setPipOpen(false);
      });
    } catch {
      setPipOpen(false);
    }
  }, [closePipWindow, combinedCaption, latestEntry, pipelinePhase, renderPipContent, t]);

  // Core Multi-ROI live capture + per-ROI perceptual diff + fair scheduler + cached translation
  const runCaptureCycle = useCallback(
    async (force = false) => {
      if (inFlightRef.current || enabledRois.length === 0) return;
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

      let canvas = sampleCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement("canvas");
        sampleCanvasRef.current = canvas;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      const nowMs = Date.now();
      const maxWaitMs = Math.max(900, settings.intervalMs * 2);
      const evaluations: RoiSampleEvaluation[] = [];
      let anySettling = false;

      for (const roi of enabledRois) {
        const crop = normalizedToPixelCrop(roi.region, naturalW, naturalH);
        if (canvas.width !== crop.width || canvas.height !== crop.height) {
          canvas.width = crop.width;
          canvas.height = crop.height;
        }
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
          continue;
        }
        const imgData = ctx.getImageData(0, 0, crop.width, crop.height);
        const nextGrid = computeDownsampledLumaGrid(
          imgData.data,
          crop.width,
          crop.height
        );
        const ev = roiTrackerRef.current.evaluateSample(roi, nextGrid, nowMs, {
          sensitivity: settings.sensitivity,
          stabilityWindowMs: settings.stabilityWindowMs,
          maxWaitMs,
          force,
        });
        if (ev.phase === "settling") anySettling = true;
        evaluations.push(ev);
      }

      const scheduled = selectRoisDueForOcr(
        evaluations,
        roiTrackerRef.current,
        force ? MAX_ROIS_PER_PROFILE : 3
      );

      if (scheduled.length === 0) {
        setPipelinePhase(anySettling ? "settling" : "watching");
        return;
      }

      inFlightRef.current = true;
      setLastError(null);
      setPipelinePhase("recognizing");

      const updatedEntriesMap: Record<string, ContinuousCaptionEntry> = {};
      const newHistoryItems: ContinuousCaptionEntry[] = [];

      try {
        for (const item of scheduled) {
          if (runEpochRef.current !== myEpoch) return;
          const { roi, nextGrid, diffScore } = item;
          roiTrackerRef.current.commitOcrStart(roi.id, nextGrid, Date.now());

          const crop = normalizedToPixelCrop(roi.region, naturalW, naturalH);
          if (canvas.width !== crop.width || canvas.height !== crop.height) {
            canvas.width = crop.width;
            canvas.height = crop.height;
          }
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
            continue;
          }

          const startedAt = performance.now();
          const preprocessMode = roi.preprocessMode ?? settings.preprocessMode;
          const prepared = prepareCroppedCanvasForOcr(canvas, preprocessMode);
          const imageDataUrl = prepared.toDataURL("image/png");

          const roiOcrLangId = roi.ocrLangId ?? ocrLangId;
          const roiOcrLangCode =
            ocrEntries.find((e) => e.id === roiOcrLangId)?.code || ocrLangCode;

          setPipelinePhase("recognizing");
          const ocrRes = await recognizeContinuousFrame({
            imageDataUrl,
            imageWidth: prepared.width,
            imageHeight: prepared.height,
            ocrLangId: roiOcrLangId,
            ocrLangCode: roiOcrLangCode,
            providerId,
            requirePinnedSha256: Boolean(options?.Ocr?.RequirePinnedSha256),
          });

          if (runEpochRef.current !== myEpoch) return;

          const recognizedText = ocrRes.text;
          if (!recognizedText) continue;

          const prevRecognized = roiTrackerRef.current.getLastRecognizedText(roi.id);
          const shouldTranslate =
            force || shouldRetranslateOcrText(prevRecognized, recognizedText);
          if (!shouldTranslate) continue;

          roiTrackerRef.current.setLastRecognizedText(roi.id, recognizedText);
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
            id: `${Date.now()}-${roi.id}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: formatNowTime(),
            sourceText: recognizedText,
            translatedText,
            diffScore,
            latencyMs,
            cached: transRes.cached,
            providerLabel: ocrRes.providerLabel,
            roiId: roi.id,
            roiLabel: roi.label,
            roiRole: roi.role,
            roiColorHex: roi.colorHex,
            profileId: activeProfile?.id,
            profileName: activeProfile?.name,
          };

          updatedEntriesMap[roi.id] = entry;
          newHistoryItems.push(entry);
        }

        if (runEpochRef.current !== myEpoch) return;

        if (newHistoryItems.length > 0) {
          const lastProduced = newHistoryItems[newHistoryItems.length - 1];
          setLatestEntry(lastProduced);
          setLatestByRoi((prev) => ({ ...prev, ...updatedEntriesMap }));
          setHistory((prev) => {
            let next = prev;
            for (const entry of newHistoryItems) {
              next = appendCaptionEntry(next, entry, 80);
            }
            return next;
          });

          if (settings.autoCopy && navigator.clipboard?.writeText) {
            const copyPayload =
              enabledRois.length > 1
                ? composeMultiRoiCaption(enabledRois, {
                    ...latestByRoi,
                    ...updatedEntriesMap,
                  }).translated || lastProduced.translatedText
                : lastProduced.translatedText;
            void navigator.clipboard.writeText(copyPayload).catch(() => {});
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
      enabledRois,
      latestByRoi,
      ocrEntries,
      ocrLangCode,
      ocrLangId,
      options?.Ocr?.RequirePinnedSha256,
      providerId,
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
    if (phase !== "live" || !isRunning || enabledRois.length === 0) {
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
  }, [enabledRois.length, isRunning, phase, runCaptureCycle, settings.intervalMs]);

  const handleStartLive = useCallback(() => {
    if (enabledRois.length === 0) return;
    runEpochRef.current += 1;
    resetCaptureBaseline();
    setLastError(null);
    setPhase("live");
    setIsRunning(true);
    setPipelinePhase("watching");
  }, [enabledRois.length, resetCaptureBaseline]);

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

  const handleCopyText = useCallback((text: string, id: string) => {
    if (!text) return;
    void navigator.clipboard?.writeText(text).catch(() => {});
    void invoke("set_clipboard", { text }).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1500);
  }, []);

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
      const targetEl = e.target as HTMLElement;

      const handleEl = targetEl.closest("[data-resize-dir]");
      const roiBoxEl = targetEl.closest("[data-roi-id]");
      const targetRoiId = roiBoxEl?.getAttribute("data-roi-id") ?? null;

      if (handleEl && targetRoiId) {
        const hit = rois.find((r) => r.id === targetRoiId);
        if (hit) {
          setSelectedRoiId(hit.id);
          setDragMode("resize");
          dragRoiIdRef.current = hit.id;
          dragDirRef.current = handleEl.getAttribute("data-resize-dir") as ResizeHandleDir;
          dragStartRef.current = { x: nx, y: ny };
          dragOrigRegionRef.current = { ...hit.region };
          return;
        }
      }

      if (targetRoiId) {
        const hit = rois.find((r) => r.id === targetRoiId);
        if (hit) {
          setSelectedRoiId(hit.id);
          setDragMode("move");
          dragRoiIdRef.current = hit.id;
          dragStartRef.current = { x: nx, y: ny };
          dragOrigRegionRef.current = { ...hit.region };
          return;
        }
      }

      // Check point-hit against existing ROIs (topmost first)
      for (let i = rois.length - 1; i >= 0; i -= 1) {
        const r = rois[i];
        if (
          nx >= r.region.x &&
          nx <= r.region.x + r.region.width &&
          ny >= r.region.y &&
          ny <= r.region.y + r.region.height
        ) {
          setSelectedRoiId(r.id);
          setDragMode("move");
          dragRoiIdRef.current = r.id;
          dragStartRef.current = { x: nx, y: ny };
          dragOrigRegionRef.current = { ...r.region };
          return;
        }
      }

      // Draw a new ROI (up to MAX_ROIS_PER_PROFILE) or redraw selected if at cap
      if (rois.length < MAX_ROIS_PER_PROFILE) {
        const role = nextAutoRoleForCount(rois.length);
        const created = createContinuousOcrRoi({
          label: getDefaultLabelForRole(role, rois.length),
          role,
          region: { x: nx, y: ny, width: 0.01, height: 0.01 },
          indexHint: rois.length,
        });
        setRois((prev) => [...prev, created]);
        setSelectedRoiId(created.id);
        dragRoiIdRef.current = created.id;
      } else if (selectedRoi) {
        dragRoiIdRef.current = selectedRoi.id;
        setRois((prev) =>
          prev.map((item) =>
            item.id === selectedRoi.id
              ? { ...item, region: { x: nx, y: ny, width: 0.01, height: 0.01 } }
              : item
          )
        );
      } else {
        return;
      }

      setDragMode("draw");
      dragStartRef.current = { x: nx, y: ny };
      dragOrigRegionRef.current = null;
    },
    [clientToNormalized, getDefaultLabelForRole, phase, rois, selectedRoi]
  );

  const handleLiveReticleMouseDown = useCallback(
    (roi: ContinuousOcrRoi, e: ReactMouseEvent<HTMLDivElement>) => {
      if (e.button !== 0 || phase !== "live") return;
      e.stopPropagation();
      setSelectedRoiId(roi.id);
      const { nx, ny } = clientToNormalized(e.clientX, e.clientY);
      const handleEl = (e.target as HTMLElement).closest("[data-resize-dir]");
      dragRoiIdRef.current = roi.id;
      dragStartRef.current = { x: nx, y: ny };
      dragOrigRegionRef.current = { ...roi.region };
      if (handleEl) {
        setDragMode("resize");
        dragDirRef.current = handleEl.getAttribute("data-resize-dir") as ResizeHandleDir;
        return;
      }
      setDragMode("move");
    },
    [clientToNormalized, phase]
  );

  useEffect(() => {
    if (dragMode === "none") return;

    const onMove = (e: MouseEvent) => {
      const activeId = dragRoiIdRef.current;
      if (!activeId) return;
      const { nx, ny } = clientToNormalized(e.clientX, e.clientY);

      if (dragMode === "draw") {
        const sx = dragStartRef.current.x;
        const sy = dragStartRef.current.y;
        const nextReg: NormalizedRegion = {
          x: Math.min(sx, nx),
          y: Math.min(sy, ny),
          width: Math.max(0.01, Math.abs(nx - sx)),
          height: Math.max(0.01, Math.abs(ny - sy)),
        };
        setRois((prev) =>
          prev.map((item) => (item.id === activeId ? { ...item, region: nextReg } : item))
        );
      } else if (dragMode === "move" && dragOrigRegionRef.current) {
        const dx = nx - dragStartRef.current.x;
        const dy = ny - dragStartRef.current.y;
        const orig = dragOrigRegionRef.current;
        const nextReg = clampNormalizedRegion({
          x: orig.x + dx,
          y: orig.y + dy,
          width: orig.width,
          height: orig.height,
        });
        setRois((prev) =>
          prev.map((item) => (item.id === activeId ? { ...item, region: nextReg } : item))
        );
      } else if (dragMode === "resize" && dragOrigRegionRef.current) {
        const dx = nx - dragStartRef.current.x;
        const dy = ny - dragStartRef.current.y;
        const nextReg = applyNormalizedResizeHandle(
          dragOrigRegionRef.current,
          dragDirRef.current,
          dx,
          dy
        );
        setRois((prev) =>
          prev.map((item) => (item.id === activeId ? { ...item, region: nextReg } : item))
        );
      }
    };

    const onUp = () => {
      const activeId = dragRoiIdRef.current;
      const wasDraw = dragMode === "draw";
      setDragMode("none");
      if (activeId) {
        setRois((prev) => {
          const hit = prev.find((r) => r.id === activeId);
          if (!hit) return prev;
          if (wasDraw && (hit.region.width < 0.025 || hit.region.height < 0.025)) {
            const filtered = prev.filter((r) => r.id !== activeId);
            setSelectedRoiId(filtered[filtered.length - 1]?.id ?? null);
            return filtered;
          }
          return prev.map((r) =>
            r.id === activeId ? { ...r, region: clampNormalizedRegion(r.region) } : r
          );
        });
        if (phase === "live") {
          resetCaptureBaseline(activeId);
        }
      }
      dragRoiIdRef.current = null;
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
        if (profilesOpen) {
          setProfilesOpen(false);
        } else if (settingsOpen) {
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
        if (e.key === "Enter" && enabledRois.length > 0) {
          e.preventDefault();
          handleStartLive();
        } else if ((e.key === "Delete" || e.key === "Backspace") && selectedRoi) {
          e.preventDefault();
          handleDeleteRoi(selectedRoi.id);
        } else if (
          selectedRoi &&
          ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
        ) {
          e.preventDefault();
          const step = e.shiftKey ? 0.02 : 0.005;
          const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
          handleUpdateRoi(selectedRoi.id, {
            region: clampNormalizedRegion({
              ...selectedRoi.region,
              x: selectedRoi.region.x + dx,
              y: selectedRoi.region.y + dy,
            }),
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
    enabledRois.length,
    handleCloseAll,
    handleDeleteRoi,
    handleStartLive,
    handleToggleRunning,
    handleUpdateRoi,
    historyOpen,
    phase,
    profilesOpen,
    selectedRoi,
    settingsOpen,
  ]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (item) =>
        item.translatedText.toLowerCase().includes(q) ||
        item.sourceText.toLowerCase().includes(q) ||
        (item.roiLabel ?? "").toLowerCase().includes(q)
    );
  }, [history, historySearch]);

  // Compute pixel boxes for every ROI
  const roiBoxes = useMemo(
    () =>
      rois.map((roi) => ({
        roi,
        px: roiToStageBox(roi.region, mediaBox),
      })),
    [mediaBox, rois]
  );

  const selectedBox = useMemo(() => {
    if (!selectedRoi) return null;
    return roiToStageBox(selectedRoi.region, mediaBox);
  }, [mediaBox, selectedRoi]);

  const compositeBox = useMemo(() => {
    const bounds = computeCompositeNormalizedBounds(rois);
    return bounds ? roiToStageBox(bounds, mediaBox) : null;
  }, [mediaBox, rois]);

  const rightDrawerInset = profilesOpen
    ? 416
    : settingsOpen
      ? 380
      : historyOpen
        ? 344
        : 0;

  // Compute floating toolbar position in select-area phase (never overlaps Multi-ROI boxes or side drawer)
  const selectToolbarPos = useMemo(() => {
    const availW = Math.max(360, stageBounds.width - rightDrawerInset);
    const estW = Math.min(580, availW - 24);
    if (rois.length > 1) {
      return {
        left: Math.max(12, Math.round((availW - estW) / 2)),
        top: Math.max(66, stageBounds.height - 56),
      };
    }
    const anchor = selectedBox ?? compositeBox;
    if (!anchor) return { left: 16, top: 16 };
    const left = Math.max(
      12,
      Math.min(availW - estW - 12, anchor.left + anchor.width / 2 - estW / 2)
    );
    const belowTop = anchor.top + anchor.height + 12;
    const fitsBelow = belowTop + 56 < stageBounds.height;
    const top = fitsBelow ? belowTop : Math.max(66, anchor.top - 56);
    return { left: Math.round(left), top: Math.round(top) };
  }, [
    compositeBox,
    rightDrawerInset,
    rois.length,
    selectedBox,
    stageBounds.height,
    stageBounds.width,
  ]);

  // Compute Live Caption HUD style relative to single or Multi-ROI reticles (minimum-overlap placement)
  const liveHudPosition = useMemo(() => {
    const availW = Math.max(340, stageBounds.width - rightDrawerInset);
    const anchor = enabledRois.length === 1 && selectedBox ? selectedBox : compositeBox;

    if (!anchor || settings.displayMode === "compact") {
      const w = Math.min(720, availW - 32);
      return {
        left: Math.round(Math.max(16, (availW - w) / 2)),
        top: Math.max(72, stageBounds.height - (enabledRois.length > 1 ? 210 : 148)),
        width: w,
      };
    }

    if (settings.displayMode === "overlay" && enabledRois.length === 1) {
      return {
        left: anchor.left,
        top: anchor.top,
        width: Math.max(240, anchor.width),
        minHeight: anchor.height,
      };
    }

    if (enabledRois.length > 1) {
      const estH = Math.min(260, 44 + enabledRois.length * 56);
      const hudW = Math.min(680, Math.max(320, availW - 32));
      const left = Math.max(16, Math.round((availW - hudW) / 2));

      const enabledBoxes = roiBoxes
        .filter(({ roi }) => roi.enabled)
        .map(({ px }) => px);

      const overlapArea = (yTop: number): number => {
        const yBot = yTop + estH;
        const xLeft = left;
        const xRight = left + hudW;
        let area = 0;
        for (const b of enabledBoxes) {
          const ox = Math.max(0, Math.min(xRight, b.left + b.width) - Math.max(xLeft, b.left));
          const oy = Math.max(0, Math.min(yBot, b.top + b.height) - Math.max(yTop, b.top));
          area += ox * oy;
        }
        return area;
      };

      const midY = Math.round(
        Math.max(72, Math.min(stageBounds.height - estH - 16, (stageBounds.height - estH) / 2))
      );
      const candidates = [
        midY,
        Math.max(72, Math.round(stageBounds.height * 0.32)),
        Math.max(72, stageBounds.height - estH - 18),
        72,
      ];

      let bestTop = candidates[0];
      let bestOverlap = overlapArea(bestTop);
      for (let i = 1; i < candidates.length; i += 1) {
        const score = overlapArea(candidates[i]);
        if (score < bestOverlap) {
          bestOverlap = score;
          bestTop = candidates[i];
        }
      }
      return { left, top: bestTop, width: hudW };
    }

    const hudW = Math.min(
      Math.max(360, availW - 32),
      Math.max(460, anchor.width)
    );
    const left = Math.max(
      16,
      Math.min(
        availW - hudW - 16,
        Math.round(anchor.left + (anchor.width - hudW) / 2)
      )
    );
    const belowTop = anchor.top + anchor.height + 12;
    const fitsBelow = belowTop + 120 <= stageBounds.height - 16;
    const top = fitsBelow
      ? belowTop
      : Math.max(64, Math.min(stageBounds.height - 136, anchor.top - 124));
    return { left, top, width: hudW };
  }, [
    compositeBox,
    enabledRois.length,
    rightDrawerInset,
    roiBoxes,
    selectedBox,
    settings.displayMode,
    stageBounds.height,
    stageBounds.width,
  ]);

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

  const hasMultiRoiOverlayCards =
    settings.displayMode === "overlay" && enabledRois.length > 1;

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
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold tracking-tight text-[var(--hibi-text)]">
                    {t("continuous_ocr.title")}
                  </h2>
                  {profiles.length > 0 ? (
                    <span
                      data-testid="continuous-pick-profiles-badge"
                      className="rounded-md border border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--hibi-accent-text)]"
                    >
                      {t("continuous_ocr.saved_profiles_badge", {
                        count: String(profiles.length),
                      })}
                    </span>
                  ) : null}
                </div>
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
        /* PHASE 2 (SELECT MULTI-ROI OVERLAY) & PHASE 3 (LIVE MULTI-ROI HUD) */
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

          {/* PHASE 2: INTERACTIVE MULTI-ROI SELECTION OVERLAY */}
          {phase === "select-area" ? (
            <div
              data-testid="continuous-selection-surface"
              onMouseDown={handleSelectionMouseDown}
              className="absolute inset-0 z-10 cursor-crosshair"
            >
              {/* Soft backdrop dim for crisp ROI legibility */}
              {rois.length === 1 && selectedBox ? (
                <>
                  <div
                    className="pointer-events-none absolute bg-black/50"
                    style={{
                      left: 0,
                      top: 0,
                      width: stageBounds.width,
                      height: selectedBox.top,
                    }}
                  />
                  <div
                    className="pointer-events-none absolute bg-black/50"
                    style={{
                      left: 0,
                      top: selectedBox.top,
                      width: selectedBox.left,
                      height: selectedBox.height,
                    }}
                  />
                  <div
                    className="pointer-events-none absolute bg-black/50"
                    style={{
                      left: selectedBox.left + selectedBox.width,
                      top: selectedBox.top,
                      width: Math.max(
                        0,
                        stageBounds.width - selectedBox.left - selectedBox.width
                      ),
                      height: selectedBox.height,
                    }}
                  />
                  <div
                    className="pointer-events-none absolute bg-black/50"
                    style={{
                      left: 0,
                      top: selectedBox.top + selectedBox.height,
                      width: stageBounds.width,
                      height: Math.max(
                        0,
                        stageBounds.height - selectedBox.top - selectedBox.height
                      ),
                    }}
                  />
                </>
              ) : (
                <div className="pointer-events-none absolute inset-0 bg-black/35" />
              )}

              {/* Top Overlay Guidance & Multi-ROI Quick Bar */}
              <div
                onMouseDown={(e) => e.stopPropagation()}
                className="hibi-glass-elevated absolute left-1/2 top-4 z-30 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-2 overflow-x-auto px-3 py-1.5 text-xs shadow-xl"
              >
                <ScanEye className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
                <span
                  data-testid="continuous-select-hint"
                  className="whitespace-nowrap font-medium text-[var(--hibi-text)]"
                >
                  {rois.length === 0
                    ? t("continuous_ocr.overlay_select_hint")
                    : t("continuous_ocr.overlay_multi_hint", {
                        max: String(MAX_ROIS_PER_PROFILE),
                      })}
                </span>

                <div className="h-4 w-px shrink-0 bg-[var(--hibi-border)]" />

                <button
                  type="button"
                  data-testid="continuous-select-template-rpg-btn"
                  onClick={() => handleApplyTemplate("rpg-dialogue")}
                  className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] px-2 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-accent-text)] transition-colors hover:brightness-110"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>{t("continuous_ocr.template_rpg_btn")}</span>
                </button>

                <button
                  type="button"
                  data-testid="continuous-select-add-roi-btn"
                  disabled={rois.length >= MAX_ROIS_PER_PROFILE}
                  onClick={handleAddRoi}
                  className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-accent-soft)] disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                  <span>{t("continuous_ocr.add_region_btn")}</span>
                </button>

                <button
                  type="button"
                  data-testid="continuous-select-profiles-btn"
                  onClick={() => setProfilesOpen((v) => !v)}
                  className={`inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    profilesOpen
                      ? "border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] text-[var(--hibi-accent-text)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
                  }`}
                >
                  <Layers className="h-3 w-3" />
                  <span>{t("continuous_ocr.profiles_btn")}</span>
                  {profiles.length > 0 ? (
                    <span className="font-mono text-[10px]">({profiles.length})</span>
                  ) : null}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    stopMediaResources();
                    setSourceKind("none");
                    setRois([]);
                    setSelectedRoiId(null);
                    setProfilesOpen(false);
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

              {/* Render All Color-Coded ROI Selection Boxes */}
              {roiBoxes.map(({ roi, px }, idx) => {
                const isSelected = roi.id === selectedRoi?.id;
                return (
                  <div
                    key={roi.id}
                    data-roi-id={roi.id}
                    data-testid={
                      isSelected ? "continuous-selection-box" : `continuous-roi-box-${idx}`
                    }
                    style={{
                      left: px.left,
                      top: px.top,
                      width: px.width,
                      height: px.height,
                      borderColor: roi.colorHex,
                      boxShadow: isSelected
                        ? `0 0 0 1px #ffffff, 0 0 18px ${roi.colorHex}40`
                        : `0 0 0 1px rgba(0,0,0,0.45)`,
                      opacity: roi.enabled ? 1 : 0.45,
                    }}
                    className={`absolute cursor-move border-2 ${
                      isSelected ? "z-20 border-solid" : "z-10 border-dashed"
                    }`}
                  >
                    {/* Top-left Role & Label Badge */}
                    <div
                      style={{ backgroundColor: roi.colorHex }}
                      className="pointer-events-none absolute -top-6 left-0 flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap text-slate-950 shadow"
                    >
                      <span>#{idx + 1}</span>
                      <span>{roi.label}</span>
                    </div>

                    {isSelected
                      ? RESIZE_HANDLES.map((h) => (
                          <div
                            key={h.dir}
                            data-resize-dir={h.dir}
                            style={{ left: h.left, top: h.top, cursor: h.cursor }}
                            className="absolute z-30 h-[9px] w-[9px] border border-black bg-white"
                          />
                        ))
                      : null}
                  </div>
                );
              })}

              {/* Physical Dimensions Readout for Selected ROI */}
              {selectedBox && activePixelCrop ? (
                <div
                  data-testid="continuous-selection-dims"
                  style={{
                    left: Math.min(
                      stageBounds.width - 120,
                      selectedBox.left + selectedBox.width - 96
                    ),
                    top:
                      selectedBox.top >= 28 ? selectedBox.top - 24 : selectedBox.top + 6,
                  }}
                  className="pointer-events-none absolute z-30 rounded bg-black/85 px-2 py-0.5 font-mono text-[11px] text-white"
                >
                  {activePixelCrop.width} × {activePixelCrop.height} px
                </div>
              ) : null}

              {/* Floating Confirmation Toolbar */}
              {enabledRois.length > 0 && dragMode === "none" ? (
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
                    {enabledRois.length > 1 ? (
                      <span className="rounded bg-black/20 px-1 font-mono text-[10px]">
                        {enabledRois.length}
                      </span>
                    ) : null}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* PHASE 3: LIVE CONTINUOUS MULTI-ROI OCR + FLOATING TRANSLATION HUD */}
          {phase === "live" ? (
            <>
              {/* Color-Coded Live Capture Reticles (each movable & resizable live) */}
              {roiBoxes
                .filter(({ roi }) => roi.enabled)
                .map(({ roi, px }, idx) => {
                  const isSelected = roi.id === selectedRoi?.id;
                  const roiEntry = latestByRoi[roi.id];
                  return (
                    <div
                      key={roi.id}
                      data-roi-id={roi.id}
                      data-testid={
                        idx === 0
                          ? "continuous-live-reticle"
                          : `continuous-live-reticle-${idx}`
                      }
                      onMouseDown={(e) => handleLiveReticleMouseDown(roi, e)}
                      style={{
                        left: px.left,
                        top: px.top,
                        width: px.width,
                        height: px.height,
                        borderColor: `${roi.colorHex}cc`,
                      }}
                      className="absolute z-10 cursor-move border bg-transparent"
                    >
                      {/* Compact ROI label pill */}
                      {enabledRois.length > 1 ? (
                        <div
                          style={{ backgroundColor: roi.colorHex }}
                          className="pointer-events-none absolute -top-5 left-0 rounded px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap text-slate-950 shadow"
                        >
                          {roi.label}
                        </div>
                      ) : null}

                      {/* 4 corner L-brackets */}
                      <span
                        style={{ borderColor: roi.colorHex }}
                        className="pointer-events-none absolute -left-[2px] -top-[2px] h-3 w-3 border-l-2 border-t-2"
                      />
                      <span
                        style={{ borderColor: roi.colorHex }}
                        className="pointer-events-none absolute -right-[2px] -top-[2px] h-3 w-3 border-r-2 border-t-2"
                      />
                      <span
                        style={{ borderColor: roi.colorHex }}
                        className="pointer-events-none absolute -bottom-[2px] -left-[2px] h-3 w-3 border-b-2 border-l-2"
                      />
                      <span
                        style={{ borderColor: roi.colorHex }}
                        className="pointer-events-none absolute -bottom-[2px] -right-[2px] h-3 w-3 border-b-2 border-r-2"
                      />

                      {isSelected || enabledRois.length === 1
                        ? RESIZE_HANDLES.map((h) => (
                            <div
                              key={h.dir}
                              data-resize-dir={h.dir}
                              style={{ left: h.left, top: h.top, cursor: h.cursor }}
                              className="absolute z-20 h-[8px] w-[8px] rounded-[2px] border border-black/80 bg-white/90 opacity-80 transition-opacity hover:opacity-100"
                            />
                          ))
                        : null}

                      {/* Per-ROI inline overlay card when displayMode === "overlay" && Multi-ROI */}
                      {hasMultiRoiOverlayCards && roiEntry ? (
                        <div
                          onMouseDown={(e) => e.stopPropagation()}
                          style={{
                            backgroundColor: `rgba(12, 14, 20, ${settings.overlayOpacity})`,
                            borderColor: `${roi.colorHex}80`,
                          }}
                          className="pointer-events-auto absolute inset-0 flex flex-col justify-center overflow-hidden rounded border px-2.5 py-1.5 text-white shadow-lg"
                        >
                          <p
                            className={`select-text font-semibold leading-snug text-white break-words ${getFontSizeClass(settings.fontSize)}`}
                          >
                            {roiEntry.translatedText}
                          </p>
                          {settings.showSourceText ? (
                            <p className="mt-0.5 truncate text-[11px] text-slate-300">
                              {roiEntry.sourceText}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}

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

                  {/* Active App Profile Badge */}
                  <span
                    data-testid="continuous-active-profile-badge"
                    className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      activeProfile
                        ? "border border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] text-[var(--hibi-accent-text)]"
                        : "border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text-muted)]"
                    }`}
                  >
                    {activeProfile
                      ? activeProfile.name
                      : t("continuous_ocr.manual_profile_label")}
                  </span>

                  {enabledRois.length > 1 ? (
                    <span
                      data-testid="continuous-roi-count-badge"
                      className="whitespace-nowrap rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300"
                    >
                      {t("continuous_ocr.multi_roi_count_badge", {
                        count: String(enabledRois.length),
                      })}
                    </span>
                  ) : activePixelCrop ? (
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
                  <span className="hidden sm:inline">
                    {t("continuous_ocr.scan_now_btn")}
                  </span>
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

                <button
                  type="button"
                  data-testid="continuous-profiles-btn"
                  title={t("continuous_ocr.profiles_panel_title")}
                  onClick={() => {
                    setProfilesOpen((v) => !v);
                    setSettingsOpen(false);
                    setHistoryOpen(false);
                  }}
                  className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs whitespace-nowrap transition-colors ${
                    profilesOpen
                      ? "border-[var(--hibi-accent-border)] bg-[var(--hibi-accent-soft)] text-[var(--hibi-accent-text)]"
                      : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {t("continuous_ocr.profiles_btn")}
                  </span>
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
                    {videoPaused ? (
                      <Play className="h-3.5 w-3.5" />
                    ) : (
                      <Pause className="h-3.5 w-3.5" />
                    )}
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
                    <span className="hidden md:inline">
                      {t("continuous_ocr.popout_hud_btn")}
                    </span>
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
                    setProfilesOpen(false);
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
                    setProfilesOpen(false);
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

              {/* LIVE TRANSLATED CAPTION HUD (Single or Structured Multi-ROI Stack) */}
              {!hasMultiRoiOverlayCards ? (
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
                  ) : enabledRois.length > 1 ? (
                    <div className="space-y-2">
                      {enabledRois.map((roi) => {
                        const entry = latestByRoi[roi.id];
                        return (
                          <div
                            key={roi.id}
                            data-testid={`continuous-multi-caption-${roi.role}`}
                            className="flex items-start justify-between gap-2.5 border-b border-white/10 pb-1.5 last:border-b-0 last:pb-0"
                          >
                            <div className="min-w-0 flex-1 select-text">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: roi.colorHex }}
                                />
                                <span
                                  style={{ color: roi.colorHex }}
                                  className="text-[11px] font-bold uppercase tracking-wide"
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
                                    <p className="mt-0.5 text-[11px] leading-snug text-slate-300 break-words">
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

                            {entry ? (
                              <div className="flex shrink-0 items-center gap-0.5 pt-3">
                                <button
                                  type="button"
                                  title={t("common.copy")}
                                  aria-label={t("common.copy")}
                                  onClick={() =>
                                    handleCopyText(entry.translatedText, roi.id)
                                  }
                                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
                                >
                                  {copiedId === roi.id ? (
                                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                                  ) : (
                                    <ClipboardCopy className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  title={t("continuous_ocr.open_in_translator")}
                                  aria-label={t("continuous_ocr.open_in_translator")}
                                  onClick={() =>
                                    handleSendToTranslator(entry.sourceText)
                                  }
                                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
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
                          onClick={() =>
                            handleCopyText(latestEntry.translatedText, "latest")
                          }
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
              ) : null}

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
                        <option value="balanced">
                          {t("continuous_ocr.sensitivity_balanced")}
                        </option>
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
                        <option value="invert">
                          {t("continuous_ocr.preprocess_invert")}
                        </option>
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

                  <label className="flex cursor-pointer items-center justify-between py-0.5">
                    <span className="text-xs text-[var(--hibi-text)]">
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
                          setLatestByRoi({});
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
                          <div className="mb-1 flex items-center justify-between gap-1 text-[10px] text-[var(--hibi-text-muted)]">
                            <div className="flex min-w-0 items-center gap-1.5">
                              {item.roiLabel ? (
                                <span
                                  style={{
                                    borderColor: `${item.roiColorHex ?? "#34d399"}66`,
                                    color: item.roiColorHex ?? "#34d399",
                                  }}
                                  className="shrink-0 rounded border px-1 py-0.25 text-[9px] font-bold uppercase"
                                >
                                  {item.roiLabel}
                                </span>
                              ) : null}
                              <span className="truncate font-mono">
                                {item.timestamp} · {item.latencyMs}ms
                                {item.cached ? ` · ${t("continuous_ocr.cached_tag")}` : ""}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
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

          {/* SHARED PROFILES & MULTI-ROI DRAWER (available in both select-area & live) */}
          {profilesOpen ? (
            <ContinuousOcrProfilesPanel
              rois={rois}
              selectedRoiId={selectedRoi?.id ?? null}
              profiles={profiles}
              activeProfileId={activeProfileId}
              autoSwitchProfiles={settings.autoSwitchProfiles}
              detectedWindow={detectedWindow}
              simulatedWindow={simulatedWindow}
              onClose={() => setProfilesOpen(false)}
              onSelectRoi={setSelectedRoiId}
              onAddRoi={handleAddRoi}
              onApplyTemplate={handleApplyTemplate}
              onUpdateRoi={handleUpdateRoi}
              onDeleteRoi={handleDeleteRoi}
              onToggleAutoSwitch={(enabled) =>
                updateSettings({ autoSwitchProfiles: enabled })
              }
              onDetectActiveWindow={handleDetectActiveWindow}
              onSimulateWindow={handleSimulateWindow}
              onSaveProfile={handleSaveProfile}
              onApplyProfile={(profile) =>
                applyProfileToSession(profile, { manual: true, showNotice: false })
              }
              onDeleteProfile={handleDeleteProfile}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}
