import { Suspense, lazy, useEffect, useState } from "react";
import {
  BookOpen,
  Clock,
  FileText,
  GraduationCap,
  Image as ImageIcon,
  Keyboard,
  Languages,
  Layers,
  LayoutGrid,
  MessageSquareText,
  Palette,
  PanelLeft,
  Puzzle,
  ScanEye,
  ScanText,
  Settings,
  Subtitles,
  Wand2,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { invoke, isTauriRuntime, listen, windowControls } from "@/lib/tauri";
import { domEventToWinVk } from "@/lib/utils";
import { encodeHotkeyCode } from "@/lib/settings/hotkeyConflicts";
import { GlobalFileDropController } from "@/components/fileDrop/GlobalFileDropController";
import { DuplicateInstanceBanner } from "@/components/system/DuplicateInstanceBanner";
import { LazySidebarPeekMotion as SidebarPeekMotion } from "@/components/mascot/LazyMascotMotion";
import { Titlebar } from "@/components/ui/Titlebar";
import { Tooltip } from "@/components/ui/Tooltip";
import { TranslateView } from "@/views/TranslateView";
import { useI18n } from "@/lib/i18n/useI18n";
import { CAP_TRANSLATE, type HibiNavTab } from "@/types/hibi";
import {
  DEFAULT_WRITING_HOTKEY_CODE,
  loadWritingAssistantSettings,
  loadWritingHistory,
  pushWritingHistory,
  saveWritingHistory,
} from "@/lib/writing/writingAssistantEngine";
import {
  applyInPlaceDomReplacement,
  captureActiveSelectionTarget,
} from "@/lib/writing/writingAssistantDom";
import { runWritingAction } from "@/lib/writing/writingAssistantRunner";

const loadDocumentsView = () => import("@/views/DocumentsView");
const loadBatchTranslateView = () => import("@/views/BatchTranslateView");
const loadMangaLiveView = () => import("@/views/MangaLiveView");
const loadLiveCaptionsView = () => import("@/views/LiveCaptionsView");
const loadStudyView = () => import("@/views/StudyView");
const loadDictionaryView = () => import("@/views/DictionaryView");
const loadImageSearchView = () => import("@/views/ImageSearchView");
const loadHistoryView = () => import("@/views/HistoryView");
const loadKeyboardView = () => import("@/views/KeyboardView");
const loadPluginsView = () => import("@/views/PluginsView");
const loadModulesHubView = () => import("@/views/ModulesHubView");
const loadThemeStudioView = () => import("@/views/ThemeStudioView");
const loadSettingsView = () => import("@/views/SettingsView");
const loadOnboardingView = () => import("@/views/OnboardingView");
const loadCommandPalette = () => import("@/components/effects/CommandPalette");
const loadWhatsNewModal = () => import("@/components/updates/WhatsNewModal");
const loadOcrWorkspaceOverlay = () => import("@/components/ocr/OcrWorkspaceOverlay");
const loadContinuousOcrOverlay = () => import("@/components/ocr/ContinuousOcrOverlay");
const loadFloatingPopupPreview = () => import("@/components/ocr/FloatingPopupPreview");
const loadWritingAssistantOverlay = () =>
  import("@/components/writing/WritingAssistantOverlay");
const loadHibiMascotStudioModal = () =>
  import("@/components/mascot/HibiMascotStudioModal");

const DocumentsView = lazy(() =>
  loadDocumentsView().then((m) => ({ default: m.DocumentsView }))
);
const BatchTranslateView = lazy(() =>
  loadBatchTranslateView().then((m) => ({ default: m.BatchTranslateView }))
);
const MangaLiveView = lazy(() =>
  loadMangaLiveView().then((m) => ({ default: m.MangaLiveView }))
);
const LiveCaptionsView = lazy(() =>
  loadLiveCaptionsView().then((m) => ({ default: m.LiveCaptionsView }))
);
const StudyView = lazy(() =>
  loadStudyView().then((m) => ({ default: m.StudyView }))
);
const DictionaryView = lazy(() =>
  loadDictionaryView().then((m) => ({ default: m.DictionaryView }))
);
const ImageSearchView = lazy(() =>
  loadImageSearchView().then((m) => ({ default: m.ImageSearchView }))
);
const HistoryView = lazy(() =>
  loadHistoryView().then((m) => ({ default: m.HistoryView }))
);
const KeyboardView = lazy(() =>
  loadKeyboardView().then((m) => ({ default: m.KeyboardView }))
);
const PluginsView = lazy(() =>
  loadPluginsView().then((m) => ({ default: m.PluginsView }))
);
const ModulesHubView = lazy(() =>
  loadModulesHubView().then((m) => ({ default: m.ModulesHubView }))
);
const ThemeStudioView = lazy(() =>
  loadThemeStudioView().then((m) => ({ default: m.ThemeStudioView }))
);
const SettingsView = lazy(() =>
  loadSettingsView().then((m) => ({ default: m.SettingsView }))
);
const OnboardingView = lazy(() =>
  loadOnboardingView().then((m) => ({ default: m.OnboardingView }))
);
const CommandPalette = lazy(() =>
  loadCommandPalette().then((m) => ({ default: m.CommandPalette }))
);
const WhatsNewModal = lazy(() =>
  loadWhatsNewModal().then((m) => ({ default: m.WhatsNewModal }))
);
const OcrWorkspaceOverlay = lazy(() =>
  loadOcrWorkspaceOverlay().then((m) => ({ default: m.OcrWorkspaceOverlay }))
);
const ContinuousOcrOverlay = lazy(() =>
  loadContinuousOcrOverlay().then((m) => ({ default: m.ContinuousOcrOverlay }))
);
const FloatingPopupPreview = lazy(() =>
  loadFloatingPopupPreview().then((m) => ({ default: m.FloatingPopupPreview }))
);
const WritingAssistantOverlay = lazy(() =>
  loadWritingAssistantOverlay().then((m) => ({ default: m.WritingAssistantOverlay }))
);
const HibiMascotStudioModal = lazy(() =>
  loadHibiMascotStudioModal().then((m) => ({ default: m.HibiMascotStudioModal }))
);

const TAB_PRELOADERS: Partial<Record<HibiNavTab, () => Promise<unknown>>> = {
  documents: loadDocumentsView,
  batch: loadBatchTranslateView,
  "manga-live": loadMangaLiveView,
  "live-captions": loadLiveCaptionsView,
  study: loadStudyView,
  dictionary: loadDictionaryView,
  images: loadImageSearchView,
  history: loadHistoryView,
  keyboard: loadKeyboardView,
  plugins: loadPluginsView,
  modules: loadModulesHubView,
  theme: loadThemeStudioView,
  settings: loadSettingsView,
};

function preloadTabChunk(tab: HibiNavTab): void {
  const loader = TAB_PRELOADERS[tab];
  if (loader) void loader().catch(() => {});
}

function preloadOcrOverlay(): void {
  void loadOcrWorkspaceOverlay().catch(() => {});
}

function ViewFallback() {
  return <div className="h-full w-full bg-[var(--hibi-bg)]" aria-hidden="true" />;
}

const PRIMARY_TABS: { id: HibiNavTab; key: string; icon: typeof Languages }[] = [
  { id: "translate", key: "nav.translate", icon: Languages },
  { id: "documents", key: "nav.documents", icon: FileText },
  { id: "batch", key: "nav.batch", icon: Layers },
  { id: "manga-live", key: "nav.manga_live", icon: MessageSquareText },
  { id: "live-captions", key: "nav.live_captions", icon: Subtitles },
  { id: "study", key: "nav.study", icon: GraduationCap },
  { id: "dictionary", key: "nav.dictionary", icon: BookOpen },
  { id: "images", key: "nav.images", icon: ImageIcon },
  { id: "history", key: "nav.history", icon: Clock },
  { id: "keyboard", key: "nav.keyboard", icon: Keyboard },
  { id: "plugins", key: "nav.plugins", icon: Puzzle },
  { id: "modules", key: "nav.modules", icon: LayoutGrid },
];

const SECONDARY_TABS: { id: HibiNavTab; key: string; icon: typeof Palette }[] = [
  { id: "theme", key: "nav.theme", icon: Palette },
  { id: "settings", key: "nav.settings", icon: Settings },
];

export function MainWindow() {
  const { t } = useI18n();
  const activeTab = useHibiStore((s) => s.activeTab);
  const setActiveTab = useHibiStore((s) => s.setActiveTab);
  const initialized = useHibiStore((s) => s.initialized);
  const options = useHibiStore((s) => s.options);
  const onboardingOpen = useHibiStore((s) => s.onboardingOpen);
  const whatsNewOpen = useHibiStore((s) => s.whatsNewOpen);
  const ocrWorkspaceOpen = useHibiStore((s) => s.ocrWorkspaceOpen);
  const continuousOcrOpen = useHibiStore((s) => s.continuousOcrOpen);
  const floatingPopupText = useHibiStore((s) => s.floatingPopupText);
  const writingAssistantOpen = useHibiStore((s) => s.writingAssistantOpen);
  const openWritingAssistant = useHibiStore((s) => s.openWritingAssistant);
  const layoutConfig = useHibiStore((s) => s.layoutConfig);
  const updateLayoutConfig = useHibiStore((s) => s.updateLayoutConfig);
  const toggleToolbarVisible = useHibiStore((s) => s.toggleToolbarVisible);
  const toggleStatusBarVisible = useHibiStore((s) => s.toggleStatusBarVisible);
  const minimizeToTrayOnClose = useHibiStore(
    (s) => s.options?.General?.MinimizeToTrayOnClose !== false
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [productTourOpen, setProductTourOpen] = useState(false);
  const [topmost, setTopmost] = useState(false);

  const autostart =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("autostart") === "1";

  const showOnboarding =
    onboardingOpen ||
    (!autostart && initialized && options !== null && !options.Application?.OnboardingCompleted);

  useEffect(() => {
    const readSelectedTextForPopup = (): string => {
      const active = document.activeElement;
      if (
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLInputElement &&
          typeof active.selectionStart === "number" &&
          typeof active.selectionEnd === "number")
      ) {
        const start = active.selectionStart ?? 0;
        const end = active.selectionEnd ?? 0;
        if (end > start) {
          const picked = active.value.slice(start, end).trim();
          if (picked) return picked;
        }
      }
      const domSel = window.getSelection()?.toString().trim() ?? "";
      if (domSel) return domSel;
      return useHibiStore.getState().activeTranslatorContext.sourceText.trim();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      if (!isTauriRuntime()) {
        const hk = useHibiStore.getState().options?.HotKeys;
        const recorderModalOpen = Boolean(document.querySelector('[role="dialog"]'));
        if (hk?.EnableHotKeys !== false && !recorderModalOpen) {
          const vk = domEventToWinVk(e);
          if (vk > 0) {
            const pressedCode = encodeHotkeyCode({
              vk,
              ctrl: e.ctrlKey,
              alt: e.altKey,
              shift: e.shiftKey,
              win: e.metaKey,
            });
            const popupCode = hk?.HotKeyPopupWindow ?? 593;
            const reversePopupCode = hk?.HotKeyPopupWindowReverse ?? 849;
            const replaceCode =
              hk?.HotKeyReplaceSelection && hk.HotKeyReplaceSelection > 0
                ? hk.HotKeyReplaceSelection
                : DEFAULT_WRITING_HOTKEY_CODE;

            if (pressedCode > 0 && pressedCode === replaceCode) {
              e.preventDefault();
              const captured = captureActiveSelectionTarget();
              const waSettings = loadWritingAssistantSettings();
              if (waSettings.executionMode === "instant" && captured?.text.trim()) {
                const st = useHibiStore.getState();
                const activeSvcs = st.options?.General?.ActiveServices ?? [];
                const fallbackSvc =
                  activeSvcs[0] ??
                  (st.boot?.services ?? []).find((s) => (s.capabilities & CAP_TRANSLATE) !== 0)?.id ??
                  1;
                void runWritingAction({
                  action: waSettings.defaultAction,
                  text: captured.text,
                  fromLangId: 1,
                  toLangId: waSettings.translateTargetLangId,
                  translationServiceId: fallbackSvc,
                  aiServices: st.options?.AiServices?.services ?? [],
                }).then((res) => {
                  if (!res.output.trim()) return;
                  const domRes = applyInPlaceDomReplacement(captured, res.output);
                  if (domRes.replaced) {
                    const updated = pushWritingHistory(loadWritingHistory(), {
                      id: `wa-${Date.now()}`,
                      timestamp: Date.now(),
                      action: waSettings.defaultAction,
                      original: captured.text.trim(),
                      result: res.output,
                      engineLabel: res.engineLabel,
                      latencyMs: res.latencyMs,
                      clipboardRestored: true,
                      targetKind: "dom",
                    });
                    saveWritingHistory(updated);
                    st.showToast(
                      t("writing_assistant.toast_replaced_dom"),
                      t("writing_assistant.toast_clipboard_preserved"),
                      "success"
                    );
                  } else {
                    st.openWritingAssistant({
                      text: captured.text,
                      target: captured,
                      fromSystemHotkey: false,
                    });
                  }
                });
              } else {
                useHibiStore.getState().openWritingAssistant({
                  text: captured?.text ?? "",
                  target: captured,
                  fromSystemHotkey: false,
                });
              }
              return;
            }

            if (pressedCode > 0 && (pressedCode === popupCode || pressedCode === reversePopupCode)) {
              const selected = readSelectedTextForPopup();
              if (selected) {
                e.preventDefault();
                useHibiStore
                  .getState()
                  .openFloatingPopup(selected, { reverse: pressedCode === reversePopupCode });
                return;
              }
            }
          }
        }
      }

      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        toggleToolbarVisible();
      } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleStatusBarVisible();
      } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setActiveTab("documents");
      } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        setActiveTab("batch");
      } else if (e.ctrlKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setActiveTab("dictionary");
      } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        setActiveTab("images");
      } else if (e.ctrlKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        setActiveTab("history");
      } else if (e.ctrlKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        setActiveTab("settings");
      } else if (e.key === "Escape") {
        void windowControls.closeSelf("main", minimizeToTrayOnClose);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [minimizeToTrayOnClose, setActiveTab, t, toggleStatusBarVisible, toggleToolbarVisible]);

  // Listen to global system hotkey hibi://open-writing-assistant from Rust desktop runtime
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<{ text?: string; fromSystemHotkey?: boolean }>(
      "hibi://open-writing-assistant",
      (payload) => {
        if (disposed) return;
        const incomingText = typeof payload?.text === "string" ? payload.text : "";
        const fromSystemHotkey = Boolean(payload?.fromSystemHotkey);
        const waSettings = loadWritingAssistantSettings();
        const st = useHibiStore.getState();

        if (waSettings.executionMode === "instant" && incomingText.trim()) {
          const activeSvcs = st.options?.General?.ActiveServices ?? [];
          const fallbackSvc =
            activeSvcs[0] ??
            (st.boot?.services ?? []).find((s) => (s.capabilities & CAP_TRANSLATE) !== 0)?.id ??
            1;
          void runWritingAction({
            action: waSettings.defaultAction,
            text: incomingText,
            fromLangId: 1,
            toLangId: waSettings.translateTargetLangId,
            translationServiceId: fallbackSvc,
            aiServices: st.options?.AiServices?.services ?? [],
          }).then(async (res) => {
            if (!res.output.trim()) return;
            const restored = await invoke<boolean>("replace_selection", {
              text: res.output,
              hideLabel: "main",
              preserveClipboard: waSettings.preserveClipboard,
              restoreDelayMs: waSettings.restoreDelayMs,
            }).catch(() => false);
            const updated = pushWritingHistory(loadWritingHistory(), {
              id: `wa-${Date.now()}`,
              timestamp: Date.now(),
              action: waSettings.defaultAction,
              original: incomingText.trim(),
              result: res.output,
              engineLabel: res.engineLabel,
              latencyMs: res.latencyMs,
              clipboardRestored: Boolean(restored),
              targetKind: "system",
            });
            saveWritingHistory(updated);
            st.showToast(
              t("writing_assistant.toast_replaced_system"),
              waSettings.preserveClipboard
                ? t("writing_assistant.toast_clipboard_preserved")
                : "",
              "success"
            );
          });
          return;
        }

        st.openWritingAssistant({
          text: incomingText,
          target: null,
          fromSystemHotkey,
        });
      }
    ).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [t]);

  // Warm the highest-frequency chunks (Settings + OCR overlay) lazily once the main window is idle
  useEffect(() => {
    const win = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const warm = () => {
      preloadTabChunk("settings");
      preloadOcrOverlay();
    };
    if (typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(warm, { timeout: 2200 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(warm, 1400);
    return () => window.clearTimeout(timer);
  }, []);

  const toggleTopmost = async () => {
    const next = !topmost;
    setTopmost(next);
    await invoke("set_window_topmost", { label: "main", topmost: next }).catch(() => {});
  };

  return (
    <div className="hibi-shell relative flex h-full w-full flex-col overflow-hidden">
      <Titlebar
        windowLabel="main"
        title="Hibi"
        sizable
        onOpenPalette={() => {
          void loadCommandPalette().catch(() => {});
          setPaletteOpen(true);
        }}
        alwaysOnTop={topmost}
        onToggleAlwaysOnTop={() => void toggleTopmost()}
      />

      <DuplicateInstanceBanner />

      {showOnboarding ? (
        <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <Suspense fallback={<ViewFallback />}>
            <OnboardingView />
          </Suspense>
        </main>
      ) : (
        <div
          data-sidebar-mode={layoutConfig.sidebarMode}
          className={`relative flex min-h-0 flex-1 flex-col ${
            layoutConfig.sidebarMode === "rail" ? "sm:flex-row" : ""
          }`}
        >
          {/* Left Vertical Rail (default) */}
          {layoutConfig.sidebarMode === "rail" ? (
            <aside
              data-testid="sidebar-rail"
              className="order-2 flex shrink-0 flex-row items-center justify-between gap-1.5 border-t border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-2 py-1.5 sm:order-1 sm:w-14 sm:flex-col sm:overflow-hidden sm:border-e sm:border-t-0 sm:px-1.5 sm:py-1.5 [@media(min-height:840px)]:sm:py-2"
            >
              <nav
                aria-label={t("nav.aria_modules")}
                className="hibi-no-scrollbar flex min-h-0 min-w-0 flex-1 flex-row items-center justify-start gap-1 overflow-x-auto overflow-y-hidden max-sm:[mask-image:linear-gradient(90deg,#000_0%,#000_calc(100%-16px),transparent_100%)] sm:w-full sm:flex-col sm:justify-start sm:gap-0.5 sm:overflow-x-hidden sm:overflow-y-auto [@media(min-height:840px)]:sm:gap-1"
              >
                {PRIMARY_TABS.map((tab, index) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  const label = t(tab.key);
                  return (
                    <div key={tab.id} className="contents">
                      {index === 6 ? (
                        <span
                          aria-hidden="true"
                          className="mx-0.5 h-4 w-px shrink-0 bg-[var(--hibi-border)]/75 sm:mx-0 sm:my-1 sm:h-px sm:w-6"
                        />
                      ) : null}
                      <Tooltip content={label} side="inline-end">
                        <button
                          type="button"
                          data-hibi-nav-tab={tab.id}
                          aria-label={label}
                          aria-current={active ? "page" : undefined}
                          onMouseEnter={() => preloadTabChunk(tab.id)}
                          onFocus={() => preloadTabChunk(tab.id)}
                          onClick={() => setActiveTab(tab.id)}
                          className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] transition-colors sm:h-8 sm:w-full [@media(min-height:840px)]:sm:h-9 ${
                            active
                              ? "hibi-nav-pill-active"
                              : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                          }`}
                        >
                          <Icon
                            className={`h-[17px] w-[17px] shrink-0 ${
                              active ? "text-[var(--hibi-accent-text)]" : ""
                            }`}
                          />
                        </button>
                      </Tooltip>
                    </div>
                  );
                })}

                <span
                  aria-hidden="true"
                  className="mx-0.5 h-4 w-px shrink-0 bg-[var(--hibi-border)]/75 sm:mx-0 sm:my-1 sm:h-px sm:w-6"
                />

                <Tooltip content={t("nav.ocr_capture")} side="inline-end">
                  <button
                    type="button"
                    aria-label={t("nav.ocr_capture")}
                    onMouseEnter={preloadOcrOverlay}
                    onFocus={preloadOcrOverlay}
                    onClick={() => void invoke("open_screen_capture")}
                    className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] text-[var(--hibi-accent-text)] transition-colors hover:bg-[var(--hibi-accent-pill-bg)] sm:h-8 sm:w-full [@media(min-height:840px)]:sm:h-9"
                  >
                    <ScanText className="h-[17px] w-[17px] shrink-0" />
                  </button>
                </Tooltip>

                <Tooltip content={t("continuous_ocr.nav_tooltip")} side="inline-end">
                  <button
                    type="button"
                    data-testid="open-continuous-ocr-btn"
                    aria-label={t("continuous_ocr.nav_tooltip")}
                    onClick={() => void invoke("open_screen_capture", { mode: "continuous" })}
                    className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-accent-pill-bg)] hover:text-[var(--hibi-accent-text)] sm:h-8 sm:w-full [@media(min-height:840px)]:sm:h-9"
                  >
                    <ScanEye className="h-[17px] w-[17px] shrink-0" />
                  </button>
                </Tooltip>

                <Tooltip content={t("writing_assistant.nav_tooltip")} side="inline-end">
                  <button
                    type="button"
                    data-testid="open-writing-assistant-btn"
                    aria-label={t("writing_assistant.nav_tooltip")}
                    onClick={() => {
                      const captured = captureActiveSelectionTarget();
                      openWritingAssistant({
                        text: captured?.text ?? "",
                        target: captured,
                        fromSystemHotkey: false,
                      });
                    }}
                    className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-accent-pill-bg)] hover:text-[var(--hibi-accent-text)] sm:h-8 sm:w-full [@media(min-height:840px)]:sm:h-9"
                  >
                    <Wand2 className="h-[17px] w-[17px] shrink-0" />
                  </button>
                </Tooltip>
              </nav>

              <div className="flex shrink-0 flex-row items-center gap-1 border-s border-[var(--hibi-border)] ps-1.5 sm:w-full sm:flex-col sm:gap-0.5 sm:border-s-0 sm:border-t sm:ps-0 sm:pt-1.5 [@media(min-height:840px)]:sm:gap-1 [@media(min-height:840px)]:sm:pt-2">
                {SECONDARY_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  const label = t(tab.key);
                  return (
                    <Tooltip key={tab.id} content={label} side="inline-end">
                      <button
                        type="button"
                        data-hibi-nav-tab={tab.id}
                        aria-label={label}
                        aria-current={active ? "page" : undefined}
                        onMouseEnter={() => preloadTabChunk(tab.id)}
                        onFocus={() => preloadTabChunk(tab.id)}
                        onClick={() => setActiveTab(tab.id)}
                        className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] transition-colors sm:h-8 sm:w-full [@media(min-height:840px)]:sm:h-9 ${
                          active
                            ? "hibi-nav-pill-active"
                            : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        <Icon
                          className={`h-[17px] w-[17px] shrink-0 ${
                            active ? "text-[var(--hibi-accent-text)]" : ""
                          }`}
                        />
                      </button>
                    </Tooltip>
                  );
                })}

                <div className="hibi-sidebar-peek relative mt-0.5 hidden w-full justify-center overflow-visible pt-0.5 [@media(min-height:760px)]:sm:flex">
                  <SidebarPeekMotion
                    size={36}
                    className="-mb-1.5"
                    alt={t("ui_windows.mascote_hibi_espiando")}
                  />
                </div>
              </div>
            </aside>
          ) : null}

          {/* Horizontal Top Navigation Strip */}
          {layoutConfig.sidebarMode === "top-bar" ? (
            <nav
              aria-label={t("nav.aria_modules")}
              data-testid="sidebar-top-bar"
              className="flex shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-3 py-1.5"
            >
              <div className="flex items-center gap-1">
                {PRIMARY_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  const label = t(tab.key);
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      data-hibi-nav-tab={tab.id}
                      aria-label={label}
                      aria-current={active ? "page" : undefined}
                      onMouseEnter={() => preloadTabChunk(tab.id)}
                      onFocus={() => preloadTabChunk(tab.id)}
                      onClick={() => setActiveTab(tab.id)}
                      className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                        active
                          ? "hibi-nav-pill-active text-[var(--hibi-text)]"
                          : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      <Icon
                        className={`h-3.5 w-3.5 shrink-0 ${
                          active ? "text-[var(--hibi-accent-text)]" : ""
                        }`}
                      />
                      <span className="hidden lg:inline">{label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-label={t("nav.ocr_capture")}
                  title={t("nav.ocr_capture")}
                  onMouseEnter={preloadOcrOverlay}
                  onFocus={preloadOcrOverlay}
                  onClick={() => void invoke("open_screen_capture")}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] px-2.5 text-xs font-medium whitespace-nowrap text-[var(--hibi-accent-text)] transition-colors hover:bg-[var(--hibi-accent-pill-bg)]"
                >
                  <ScanText className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden xl:inline">OCR</span>
                </button>
                <button
                  type="button"
                  data-testid="open-continuous-ocr-topbar-btn"
                  aria-label={t("continuous_ocr.nav_tooltip")}
                  title={t("continuous_ocr.nav_tooltip")}
                  onClick={() => void invoke("open_screen_capture", { mode: "continuous" })}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] px-2.5 text-xs font-medium whitespace-nowrap text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-accent-pill-bg)] hover:text-[var(--hibi-accent-text)]"
                >
                  <ScanEye className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden xl:inline">{t("continuous_ocr.short_label")}</span>
                </button>
              </div>
              <div className="flex shrink-0 items-center gap-1 border-s border-[var(--hibi-border)] ps-2">
                {SECONDARY_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  const label = t(tab.key);
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      data-hibi-nav-tab={tab.id}
                      aria-label={label}
                      aria-current={active ? "page" : undefined}
                      onMouseEnter={() => preloadTabChunk(tab.id)}
                      onFocus={() => preloadTabChunk(tab.id)}
                      onClick={() => setActiveTab(tab.id)}
                      className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                        active
                          ? "hibi-nav-pill-active text-[var(--hibi-text)]"
                          : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                      }`}
                    >
                      <Icon
                        className={`h-3.5 w-3.5 shrink-0 ${
                          active ? "text-[var(--hibi-accent-text)]" : ""
                        }`}
                      />
                      <span className="hidden md:inline">{label}</span>
                    </button>
                  );
                })}
              </div>
            </nav>
          ) : null}

          {/* Active View Content (zero opacity transition smear) */}
          <main
            className={`min-h-0 min-w-0 flex-1 overflow-hidden ${
              layoutConfig.sidebarMode === "rail" ? "order-1 sm:order-2" : ""
            }`}
          >
            {activeTab === "translate" ? (
              <TranslateView />
            ) : (
              <Suspense fallback={<ViewFallback />}>
                {activeTab === "documents" && <DocumentsView />}
                {activeTab === "batch" && <BatchTranslateView />}
                {activeTab === "manga-live" && <MangaLiveView />}
                {activeTab === "live-captions" && <LiveCaptionsView />}
                {activeTab === "study" && <StudyView />}
                {activeTab === "dictionary" && <DictionaryView />}
                {activeTab === "images" && <ImageSearchView />}
                {activeTab === "history" && <HistoryView />}
                {activeTab === "keyboard" && <KeyboardView />}
                {activeTab === "plugins" && <PluginsView />}
                {activeTab === "modules" && <ModulesHubView />}
                {activeTab === "theme" && <ThemeStudioView />}
                {activeTab === "settings" && <SettingsView />}
              </Suspense>
            )}
          </main>

          {/* Quiet Floating Reveal Trigger when Sidebar is Hidden (Zen mode) */}
          {layoutConfig.sidebarMode === "hidden" ? (
            <button
              type="button"
              data-testid="reveal-sidebar-btn"
              onClick={() => updateLayoutConfig({ sidebarMode: "rail" })}
              title={t("nav.restore_sidebar_tooltip")}
              className="fixed bottom-3 start-3 z-40 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hibi-border)] bg-[var(--hibi-surface)]/95 px-2.5 py-1.5 text-[11px] font-medium text-[var(--hibi-text-muted)] shadow-sm transition-colors hover:border-[var(--hibi-border-strong)] hover:text-[var(--hibi-text)]"
            >
              <PanelLeft className="h-3.5 w-3.5 text-[var(--hibi-accent-text)] rtl:scale-x-[-1]" />
              <span className="whitespace-nowrap">{t("nav.reveal_sidebar")}</span>
            </button>
          ) : null}
        </div>
      )}

      {/* Bottom inline-end resize grip for borderless window */}
      <div
        aria-hidden="true"
        onMouseDown={() => void windowControls.startResize()}
        className="absolute bottom-0 end-0 z-30 h-3 w-3 cursor-nwse-resize rtl:cursor-nesw-resize"
      />

      {paletteOpen ? (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
            onOpenProductTour={() => setProductTourOpen(true)}
          />
        </Suspense>
      ) : null}
      {productTourOpen ? (
        <Suspense fallback={null}>
          <HibiMascotStudioModal
            open={productTourOpen}
            onClose={() => setProductTourOpen(false)}
          />
        </Suspense>
      ) : null}
      {whatsNewOpen ? (
        <Suspense fallback={null}>
          <WhatsNewModal />
        </Suspense>
      ) : null}
      {ocrWorkspaceOpen ? (
        <Suspense fallback={null}>
          <OcrWorkspaceOverlay />
        </Suspense>
      ) : null}
      {continuousOcrOpen ? (
        <Suspense fallback={null}>
          <ContinuousOcrOverlay />
        </Suspense>
      ) : null}
      {floatingPopupText ? (
        <Suspense fallback={null}>
          <FloatingPopupPreview />
        </Suspense>
      ) : null}
      {writingAssistantOpen ? (
        <Suspense fallback={null}>
          <WritingAssistantOverlay />
        </Suspense>
      ) : null}
      {!showOnboarding ? <GlobalFileDropController /> : null}
    </div>
  );
}
