import { useEffect, useState } from "react";
import {
  BookOpen,
  Clock,
  FileText,
  Image as ImageIcon,
  Keyboard,
  Languages,
  Layers,
  LayoutGrid,
  Palette,
  PanelLeft,
  Puzzle,
  ScanText,
  Settings,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { invoke, windowControls } from "@/lib/tauri";
import { CommandPalette } from "@/components/effects/CommandPalette";
import { WhatsNewModal } from "@/components/updates/WhatsNewModal";
import { OcrWorkspaceOverlay } from "@/components/ocr/OcrWorkspaceOverlay";
import { FloatingPopupPreview } from "@/components/ocr/FloatingPopupPreview";
import { GlobalFileDropController } from "@/components/fileDrop/GlobalFileDropController";
import { DuplicateInstanceBanner } from "@/components/system/DuplicateInstanceBanner";
import { SidebarPeekMotion } from "@/components/mascot/SidebarPeekMotion";
import { HibiMascotStudioModal } from "@/components/mascot/HibiMascotStudioModal";
import { Titlebar } from "@/components/ui/Titlebar";
import { Tooltip } from "@/components/ui/Tooltip";
import { TranslateView } from "@/views/TranslateView";
import { DocumentsView } from "@/views/DocumentsView";
import { BatchTranslateView } from "@/views/BatchTranslateView";
import { DictionaryView } from "@/views/DictionaryView";
import { ImageSearchView } from "@/views/ImageSearchView";
import { HistoryView } from "@/views/HistoryView";
import { KeyboardView } from "@/views/KeyboardView";
import { PluginsView } from "@/views/PluginsView";
import { ModulesHubView } from "@/views/ModulesHubView";
import { ThemeStudioView } from "@/views/ThemeStudioView";
import { SettingsView } from "@/views/SettingsView";
import { OnboardingView } from "@/views/OnboardingView";
import { useI18n } from "@/lib/i18n/useI18n";
import type { HibiNavTab } from "@/types/hibi";

const PRIMARY_TABS: { id: HibiNavTab; key: string; icon: typeof Languages }[] = [
  { id: "translate", key: "nav.translate", icon: Languages },
  { id: "documents", key: "nav.documents", icon: FileText },
  { id: "batch", key: "nav.batch", icon: Layers },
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
  const productTourOpen = useHibiStore((s) => s.productTourOpen);
  const productTourTab = useHibiStore((s) => s.productTourTab);
  const closeProductTour = useHibiStore((s) => s.closeProductTour);
  const activeTranslatorContext = useHibiStore((s) => s.activeTranslatorContext);
  const layoutConfig = useHibiStore((s) => s.layoutConfig);
  const updateLayoutConfig = useHibiStore((s) => s.updateLayoutConfig);
  const toggleToolbarVisible = useHibiStore((s) => s.toggleToolbarVisible);
  const toggleStatusBarVisible = useHibiStore((s) => s.toggleStatusBarVisible);
  const minimizeToTrayOnClose = useHibiStore(
    (s) => s.options?.General?.MinimizeToTrayOnClose !== false
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [topmost, setTopmost] = useState(false);

  const autostart =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("autostart") === "1";

  const showOnboarding =
    onboardingOpen ||
    (!autostart && initialized && options !== null && !options.Application?.OnboardingCompleted);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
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
  }, [minimizeToTrayOnClose, setActiveTab, toggleStatusBarVisible, toggleToolbarVisible]);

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
        onOpenPalette={() => setPaletteOpen(true)}
        alwaysOnTop={topmost}
        onToggleAlwaysOnTop={() => void toggleTopmost()}
      />

      <DuplicateInstanceBanner />

      {showOnboarding ? (
        <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <OnboardingView />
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
              className="order-2 flex shrink-0 flex-row items-center justify-between gap-1 border-t border-[var(--hibi-border)] bg-[var(--hibi-sidebar)] px-2 py-1.5 sm:order-1 sm:w-16 sm:flex-col sm:border-e sm:border-t-0 sm:px-2 sm:py-3"
            >
              <nav
                aria-label={t("nav.aria_modules")}
                className="flex flex-1 flex-row items-center justify-around gap-1 sm:w-full sm:flex-none sm:flex-col sm:gap-1.5"
              >
                {PRIMARY_TABS.map((tab) => {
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
                        onClick={() => setActiveTab(tab.id)}
                        className={`flex h-9 w-9 items-center justify-center rounded-[var(--hibi-radius-ctrl)] transition-colors sm:h-10 sm:w-full ${
                          active
                            ? "hibi-nav-pill-active"
                            : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        <Icon
                          className={`h-[18px] w-[18px] shrink-0 ${
                            active ? "text-[var(--hibi-accent-text)]" : ""
                          }`}
                        />
                      </button>
                    </Tooltip>
                  );
                })}

                <Tooltip content={t("nav.ocr_capture")} side="inline-end">
                  <button
                    type="button"
                    aria-label={t("nav.ocr_capture")}
                    onClick={() => void invoke("open_screen_capture")}
                    className="flex h-9 w-9 items-center justify-center rounded-[var(--hibi-radius-ctrl)] text-[var(--hibi-accent-text)] transition-colors hover:bg-[var(--hibi-accent-pill-bg)] sm:mt-1 sm:h-10 sm:w-full"
                  >
                    <ScanText className="h-[18px] w-[18px] shrink-0" />
                  </button>
                </Tooltip>
              </nav>

              <div className="flex flex-row items-center gap-1 sm:w-full sm:flex-col sm:gap-1.5 sm:border-t sm:border-[var(--hibi-border)] sm:pt-3">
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
                        onClick={() => setActiveTab(tab.id)}
                        className={`flex h-9 w-9 items-center justify-center rounded-[var(--hibi-radius-ctrl)] transition-colors sm:h-10 sm:w-full ${
                          active
                            ? "hibi-nav-pill-active"
                            : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                        }`}
                      >
                        <Icon
                          className={`h-[18px] w-[18px] shrink-0 ${
                            active ? "text-[var(--hibi-accent-text)]" : ""
                          }`}
                        />
                      </button>
                    </Tooltip>
                  );
                })}

                <div className="hibi-sidebar-peek relative mt-1 hidden w-full justify-center overflow-visible pt-1 sm:flex">
                  <SidebarPeekMotion
                    size={44}
                    className="-mb-2"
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
                  onClick={() => void invoke("open_screen_capture")}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--hibi-radius-ctrl)] px-2.5 text-xs font-medium whitespace-nowrap text-[var(--hibi-accent-text)] transition-colors hover:bg-[var(--hibi-accent-pill-bg)]"
                >
                  <ScanText className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden xl:inline">OCR</span>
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
            {activeTab === "translate" && <TranslateView />}
            {activeTab === "documents" && <DocumentsView />}
            {activeTab === "batch" && <BatchTranslateView />}
            {activeTab === "dictionary" && <DictionaryView />}
            {activeTab === "images" && <ImageSearchView />}
            {activeTab === "history" && <HistoryView />}
            {activeTab === "keyboard" && <KeyboardView />}
            {activeTab === "plugins" && <PluginsView />}
            {activeTab === "modules" && <ModulesHubView />}
            {activeTab === "theme" && <ThemeStudioView />}
            {activeTab === "settings" && <SettingsView />}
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

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <HibiMascotStudioModal
        open={productTourOpen}
        onClose={closeProductTour}
        initialTab={productTourTab}
        sourceLangCode={activeTranslatorContext.sourceLangCode || "auto"}
        targetLangCode={activeTranslatorContext.targetLangCode || "en"}
      />
      <WhatsNewModal />
      <OcrWorkspaceOverlay />
      <FloatingPopupPreview />
      {!showOnboarding ? <GlobalFileDropController /> : null}
    </div>
  );
}
