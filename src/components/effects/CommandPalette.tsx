import React, { useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import {
  AlignLeft,
  BookOpen,
  Clock,
  Columns3,
  Cpu,
  Database,
  FileText,
  GraduationCap,
  Image as ImageIcon,
  Keyboard,
  Languages,
  Layers,
  LayoutGrid,
  LayoutPanelTop,
  MessageSquareText,
  MousePointerClick,
  Palette,
  PanelBottom,
  PanelTop,
  PenLine,
  Puzzle,
  RefreshCw,
  ScanText,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Subtitles,
  Volume2,
  Wand2,
} from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { getLocalizedSurfacePresets } from "@/theme/hibiTheme";
import {
  BUILT_IN_LAYOUT_PROFILES,
  getLocalizedLayoutProfileDesc,
  getLocalizedLayoutProfileName,
} from "@/lib/layout/layoutPresets";
import { collectExecutablePluginCommands } from "@/lib/plugins/pluginCommandExecutor";
import { Keycap, KeycapCombo } from "@/components/ui/Keycap";
import { useI18n } from "@/lib/i18n/useI18n";
import { invoke } from "@/lib/tauri";

interface CommandItem {
  id: string;
  label: string;
  subtitle?: string;
  group: string;
  shortcut?: string;
  keywords?: string;
  restrictedBlocked?: boolean;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  onOpenProductTour,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenProductTour?: () => void;
}) {
  const { t } = useI18n();
  const setActiveTab = useHibiStore((s) => s.setActiveTab);
  const openSettingsAt = useHibiStore((s) => s.openSettingsAt);
  const setOnboardingOpen = useHibiStore((s) => s.setOnboardingOpen);
  const updateHibiTheme = useHibiStore((s) => s.updateHibiTheme);
  const toggleMouseMode = useHibiStore((s) => s.toggleMouseMode);
  const mouseModeOn = useHibiStore((s) => s.mouseModeOn);
  const showToast = useHibiStore((s) => s.showToast);
  const openWhatsNew = useHibiStore((s) => s.openWhatsNew);
  const checkForUpdates = useHibiStore((s) => s.checkForUpdates);
  const comparisonMode = useHibiStore((s) => s.comparisonMode);
  const setComparisonMode = useHibiStore((s) => s.setComparisonMode);
  const setExtraOutputMode = useHibiStore((s) => s.setExtraOutputMode);
  const setDictionaryViewMode = useHibiStore((s) => s.setDictionaryViewMode);
  const installedPlugins = useHibiStore((s) => s.installedPlugins);
  const pluginPolicy = useHibiStore((s) => s.pluginPolicy);
  const executePluginCommand = useHibiStore((s) => s.executePluginCommand);
  const layoutConfig = useHibiStore((s) => s.layoutConfig);
  const openLayoutStudio = useHibiStore((s) => s.openLayoutStudio);
  const applyLayoutPreset = useHibiStore((s) => s.applyLayoutPreset);
  const toggleToolbarVisible = useHibiStore((s) => s.toggleToolbarVisible);
  const toggleStatusBarVisible = useHibiStore((s) => s.toggleStatusBarVisible);
  const openVoiceSettings = useHibiStore((s) => s.openVoiceSettings);
  const openWritingAssistant = useHibiStore((s) => s.openWritingAssistant);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const capturedSelectionRef = useRef<string>("");

  useEffect(() => {
    if (!open) {
      capturedSelectionRef.current = "";
      return;
    }
    if (typeof window !== "undefined") {
      const sel = window.getSelection()?.toString().trim() ?? "";
      if (sel) {
        capturedSelectionRef.current = sel;
      }
    }
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!open && typeof window !== "undefined") {
          capturedSelectionRef.current = window.getSelection()?.toString().trim() ?? "";
        }
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  const commands = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      {
        id: "nav-translate",
        label: t("nav.translate"),
        group: t("palette.group_nav"),
        shortcut: "Ctrl + 1",
        icon: <Languages className="h-4 w-4" />,
        run: () => setActiveTab("translate"),
      },
      {
        id: "act-comparison-mode",
        label: comparisonMode ? t("palette.cmd_compare_off") : t("palette.cmd_compare_on"),
        group: t("palette.group_translator"),
        shortcut: "Ctrl + M",
        icon: <Columns3 className="h-4 w-4" />,
        run: () => {
          setActiveTab("translate");
          setComparisonMode(!comparisonMode);
        },
      },
      {
        id: "act-summarize",
        label: t("palette.cmd_summarize"),
        group: t("palette.group_translator"),
        shortcut: "Ctrl + Shift + S",
        icon: <AlignLeft className="h-4 w-4" />,
        run: () => {
          setActiveTab("translate");
          setExtraOutputMode("summarize");
        },
      },
      {
        id: "act-rewrite",
        label: t("palette.cmd_rewrite"),
        group: t("palette.group_translator"),
        shortcut: "Ctrl + Shift + R",
        icon: <PenLine className="h-4 w-4" />,
        run: () => {
          setActiveTab("translate");
          setExtraOutputMode("rewrite");
        },
      },
      {
        id: "act-writing-assistant",
        label: t("writing_assistant.title"),
        group: t("palette.group_translator"),
        shortcut: "Ctrl + Alt + R",
        keywords: "writing assistant replace in-place grammar formal casual technical concise clipboard",
        icon: <Wand2 className="h-4 w-4" />,
        run: () => {
          openWritingAssistant({
            text: capturedSelectionRef.current,
            target: null,
            fromSystemHotkey: false,
          });
        },
      },
      {
        id: "act-offline-nmt-hub",
        label: t("offline_hub.title"),
        subtitle: t("offline_hub.subtitle"),
        group: t("palette.group_translator"),
        keywords: "offline nmt bergamot marianmt onnx wasm ollama lm studio translategemma qwen vl local",
        icon: <Cpu className="h-4 w-4 text-emerald-500" />,
        run: () => {
          openSettingsAt(2);
        },
      },
      {
        id: "nav-documents",
        label: t("palette.cmd_documents"),
        group: t("palette.group_nav"),
        shortcut: "Ctrl + Shift + D",
        icon: <FileText className="h-4 w-4" />,
        run: () => setActiveTab("documents"),
      },
      {
        id: "nav-batch",
        label: t("palette.cmd_batch"),
        group: t("palette.group_nav"),
        shortcut: "Ctrl + Shift + T",
        icon: <Layers className="h-4 w-4" />,
        run: () => setActiveTab("batch"),
      },
      {
        id: "nav-manga-live",
        label: t("nav.manga_live"),
        group: t("palette.group_nav"),
        keywords: "manga comic game overlay bubble cjk rtl",
        icon: <MessageSquareText className="h-4 w-4" />,
        run: () => setActiveTab("manga-live"),
      },
      {
        id: "nav-live-captions",
        label: t("nav.live_captions"),
        group: t("palette.group_nav"),
        keywords: "live captions subtitles audio loopback stt whisper deepgram gemini vad",
        icon: <Subtitles className="h-4 w-4" />,
        run: () => setActiveTab("live-captions"),
      },
      {
        id: "nav-study",
        label: t("nav.study"),
        group: t("palette.group_nav"),
        keywords: "study anki flashcards srs fsrs apkg ankiconnect furigana pinyin ipa",
        icon: <GraduationCap className="h-4 w-4" />,
        run: () => setActiveTab("study"),
      },
      {
        id: "nav-dict",
        label: t("nav.dictionary"),
        group: t("palette.group_nav"),
        shortcut: "Ctrl + D",
        icon: <BookOpen className="h-4 w-4" />,
        run: () => setActiveTab("dictionary"),
      },
      {
        id: "nav-dict-offline-csv",
        label: t("palette.open_dictionary"),
        group: t("palette.group_dictionary"),
        icon: <Database className="h-4 w-4" />,
        run: () => {
          setDictionaryViewMode("offline");
          setActiveTab("dictionary");
        },
      },
      {
        id: "nav-images",
        label: t("palette.open_images"),
        group: t("palette.group_nav"),
        shortcut: "Ctrl + I",
        icon: <ImageIcon className="h-4 w-4" />,
        run: () => setActiveTab("images"),
      },
      {
        id: "nav-history",
        label: t("palette.cmd_history"),
        group: t("palette.group_nav"),
        shortcut: "Ctrl + H",
        icon: <Clock className="h-4 w-4" />,
        run: () => setActiveTab("history"),
      },
      {
        id: "nav-keyboard",
        label: t("palette.cmd_keyboard"),
        group: t("palette.group_nav"),
        icon: <Keyboard className="h-4 w-4" />,
        run: () => setActiveTab("keyboard"),
      },
      {
        id: "nav-plugins",
        label: t("palette.cmd_plugins"),
        group: t("palette.group_nav"),
        icon: <Puzzle className="h-4 w-4" />,
        run: () => setActiveTab("plugins"),
      },
      {
        id: "nav-modules",
        label: t("palette.cmd_modules"),
        group: t("palette.group_nav"),
        icon: <LayoutGrid className="h-4 w-4" />,
        run: () => setActiveTab("modules"),
      },
      {
        id: "nav-theme",
        label: t("palette.cmd_theme"),
        group: t("palette.group_personalization"),
        icon: <Palette className="h-4 w-4" />,
        run: () => setActiveTab("theme"),
      },
      {
        id: "nav-layout-studio",
        label: t("palette.cmd_layout_studio"),
        group: t("palette.group_layout"),
        icon: <LayoutPanelTop className="h-4 w-4" />,
        run: () => openLayoutStudio(),
      },
      {
        id: "act-toggle-toolbar",
        label: layoutConfig.toolbarVisible
          ? `${t("translate.bar_on")} → ${t("common.off")}`
          : `${t("translate.bar_off")} → ${t("common.on")}`,
        group: t("palette.group_layout"),
        shortcut: "Ctrl + Shift + L",
        icon: <PanelTop className="h-4 w-4" />,
        run: () => toggleToolbarVisible(),
      },
      {
        id: "act-toggle-statusbar",
        label: layoutConfig.statusBarVisible
          ? t("palette.statusbar_off", { group: t("palette.group_layout") })
          : t("palette.statusbar_on", { group: t("palette.group_layout") }),
        group: t("palette.group_layout"),
        shortcut: "Ctrl + Shift + B",
        icon: <PanelBottom className="h-4 w-4" />,
        run: () => toggleStatusBarVisible(),
      },
      {
        id: "nav-settings",
        label: t("palette.open_settings"),
        group: t("palette.group_nav"),
        shortcut: "Ctrl + O",
        icon: <Settings className="h-4 w-4" />,
        run: () => setActiveTab("settings"),
      },
      {
        id: "nav-i18n-editor",
        label: t("palette.open_i18n_editor"),
        group: "i18n",
        icon: <Languages className="h-4 w-4" />,
        run: () => openSettingsAt(3),
      },
      {
        id: "nav-ai-services",
        label: t("palette.cmd_ai_services"),
        group: t("palette.group_services"),
        icon: <Sparkles className="h-4 w-4" />,
        run: () => openSettingsAt(2),
      },
      {
        id: "nav-voice-support",
        label: t("palette.cmd_voices"),
        group: t("palette.group_audio"),
        icon: <Volume2 className="h-4 w-4" />,
        run: () => openVoiceSettings(),
      },
      {
        id: "updates-whats-new",
        label: t("palette.cmd_whats_new"),
        group: t("palette.group_updates"),
        icon: <Sparkles className="h-4 w-4" />,
        run: () => openWhatsNew(),
      },
      {
        id: "updates-check-now",
        label: t("palette.cmd_check_updates"),
        group: t("palette.group_updates"),
        icon: <RefreshCw className="h-4 w-4" />,
        run: () => {
          openSettingsAt(8);
          void checkForUpdates();
        },
      },
      {
        id: "act-onboarding",
        label: t("palette.cmd_onboarding"),
        group: t("palette.group_quick"),
        icon: <Sparkles className="h-4 w-4" />,
        run: () => setOnboardingOpen(true),
      },
      ...(onOpenProductTour
        ? [
            {
              id: "act-product-tour",
              label: t("ui_tour.modal_title"),
              subtitle: t("ui_tour.modal_subtitle"),
              group: t("palette.group_quick"),
              keywords: "tour preview showcase mascot demo motion svg",
              icon: <Sparkles className="h-4 w-4 text-[var(--hibi-accent-text)]" />,
              run: () => onOpenProductTour(),
            } satisfies CommandItem,
          ]
        : []),
      {
        id: "act-ocr",
        label: t("palette.cmd_ocr"),
        group: t("palette.group_quick"),
        icon: <ScanText className="h-4 w-4" />,
        run: () => {
          void invoke("open_screen_capture");
        },
      },
      {
        id: "act-mouse",
        label: mouseModeOn ? t("palette.cmd_mouse_off") : t("palette.cmd_mouse_on"),
        group: t("palette.group_quick"),
        icon: <MousePointerClick className="h-4 w-4" />,
        run: () => {
          void toggleMouseMode();
        },
      },
    ];

    for (const preset of BUILT_IN_LAYOUT_PROFILES) {
      const presetName = getLocalizedLayoutProfileName(preset);
      const presetDesc = getLocalizedLayoutProfileDesc(preset);
      list.push({
        id: `layout-preset-${preset.id}`,
        label: t("keyboard.layout_label", { name: presetName }),
        group: t("ui_layout.perfil_swing"),
        icon: <LayoutPanelTop className="h-4 w-4" />,
        run: () => {
          applyLayoutPreset(preset.id);
          setActiveTab("translate");
          showToast(t("keyboard.layout_label", { name: presetName }), presetDesc, "success");
        },
      });
    }

    for (const s of getLocalizedSurfacePresets(t)) {
      list.push({
        id: `surface-${s.id}`,
        label: t("ui_misc.tema", { label: s.label }),
        group: s.hint,
        icon: <Palette className="h-4 w-4" />,
        run: () => {
          updateHibiTheme({ surface: s.id });
          showToast(t("ui_misc.tema_alterado_para", { label: s.label }), s.hint, "success");
        },
      });
    }
    const pluginCommands = collectExecutablePluginCommands(installedPlugins, pluginPolicy);
    for (const cmd of pluginCommands) {
      list.push({
        id: `plugin-cmd-${cmd.pluginId}-${cmd.commandId}`,
        label: cmd.title,
        subtitle: cmd.description ? `${cmd.pluginName} · ${cmd.description}` : cmd.pluginName,
        group: cmd.restrictedBlocked
          ? t("palette.group_restricted_mode")
          : t("palette.group_plugin"),
        shortcut: cmd.shortcutHint,
        keywords: cmd.searchKeywords,
        restrictedBlocked: cmd.restrictedBlocked,
        icon: cmd.restrictedBlocked ? (
          <ShieldAlert className="h-4 w-4 text-amber-400" />
        ) : (
          <Puzzle className="h-4 w-4" />
        ),
        run: () => {
          void executePluginCommand(cmd.pluginId, cmd.commandId, {
            selectionText: capturedSelectionRef.current || undefined,
          });
        },
      });
    }

    return list;
  }, [
    applyLayoutPreset,
    checkForUpdates,
    comparisonMode,
    executePluginCommand,
    installedPlugins,
    layoutConfig.statusBarVisible,
    layoutConfig.toolbarVisible,
    mouseModeOn,
    openLayoutStudio,
    openSettingsAt,
    openVoiceSettings,
    openWhatsNew,
    pluginPolicy,
    setActiveTab,
    setComparisonMode,
    setDictionaryViewMode,
    setExtraOutputMode,
    setOnboardingOpen,
    showToast,
    t,
    toggleMouseMode,
    toggleStatusBarVisible,
    toggleToolbarVisible,
    onOpenProductTour,
    updateHibiTheme,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q) ||
        (c.subtitle ? c.subtitle.toLowerCase().includes(q) : false) ||
        (c.keywords ? c.keywords.includes(q) : false)
    );
  }, [commands, query]);

  useEffect(() => {
    setCursor(0);
  }, [query, open]);

  const runSelected = (item: CommandItem | undefined) => {
    if (!item) return;
    onOpenChange(false);
    setQuery("");
    item.run();
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) setQuery("");
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[9500] bg-black/65" />
        <Dialog.Content
          aria-describedby={undefined}
          className="hibi-glass-elevated fixed left-1/2 top-[15%] z-[9510] w-[min(92vw,520px)] -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--hibi-border-strong)] outline-none"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setCursor((c) => Math.min(filtered.length - 1, c + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setCursor((c) => Math.max(0, c - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              runSelected(filtered[cursor]);
            }
          }}
        >
          <Dialog.Title className="sr-only">{t("palette.title")}</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b border-[var(--hibi-border)] px-4 py-3">
            <Search className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("palette.placeholder")}
              className="min-w-0 flex-1 bg-transparent text-sm text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/75 outline-none"
            />
            <Keycap className="px-1.5 py-0.5 text-[10px]">ESC</Keycap>
          </div>

          <div className="hibi-scroll max-h-72 space-y-0.5 p-2">
            {filtered.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-[var(--hibi-text-muted)]">
                {t("palette.no_results")}
              </div>
            ) : (
              filtered.map((item, idx) => {
                const selected = idx === cursor;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-command-id={item.id}
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => runSelected(item)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-[var(--hibi-radius-ctrl)] border px-3 py-2 text-left text-xs transition-colors duration-75 ${
                      selected
                        ? "hibi-nav-pill-active"
                        : "border-transparent text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface)]/50 hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span className="shrink-0 text-[var(--hibi-accent-text)]">{item.icon}</span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-[var(--hibi-text)]">
                          {item.label}
                        </span>
                        {item.subtitle ? (
                          <span className="block truncate text-[10.5px] opacity-70">
                            {item.subtitle}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span
                        className={`hidden text-[10px] sm:inline ${
                          item.restrictedBlocked
                            ? "font-medium text-amber-400"
                            : "opacity-65"
                        }`}
                      >
                        {item.group}
                      </span>
                      {item.shortcut ? <KeycapCombo combo={item.shortcut} /> : null}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
