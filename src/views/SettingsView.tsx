import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import {
  AlertTriangle,
  Check,
  Crosshair,
  Globe,
  Keyboard,
  Languages,
  Lock,
  Palette,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  Sliders,
  Sparkles,
  X,
} from "lucide-react";
import {
  HotkeyConflictModalNotice,
  HotkeyConflictSummaryBanner,
} from "@/components/settings/HotkeyConflictPanel";
import {
  HOTKEY_ROW_DEFINITIONS,
  analyzeHotkeyCandidate,
  detectAllHotkeyConflicts,
  evaluateHotkeyRecordingGate,
  resolveHotkeyByReplace,
  resolveHotkeyBySwap,
  suggestAlternativeHotkeys,
  validateHotkeysForSave,
} from "@/lib/settings/hotkeyConflicts";
import {
  getSettingsPageResetMeta,
  countPageDiffsFromDefaults,
  resetSettingsPageOptions,
  type SettingsPageId,
} from "@/lib/settings/settingsPageDefaults";
import {
  countSearchMatchesByPage,
  searchSettings,
  type SettingsSearchMatch,
} from "@/lib/settings/settingsSearchIndex";
import { useI18n } from "@/lib/i18n/useI18n";
import { getEffectivePopupTimeoutSeconds } from "@/lib/popup/popupBehavior";
import {
  selectOrderedDictionaries,
  selectOrderedTranslators,
  useHibiStore,
} from "@/store/useHibiStore";
import {
  resolveActiveSourceLanguageRouting,
  saveStoredSourceLanguageRouting,
  type SourceLanguageRoutingConfig,
} from "@/lib/routing/sourceLangRouting";
import { invoke, listen } from "@/lib/tauri";
import { describeSecretStorageBackend } from "@/lib/secretStorage";
import {
  normalizeInternetOptions,
  type HealthCheckIntervalSec,
  type JitterStrategy,
} from "@/lib/resilience/resilienceConfig";
import {
  normalizeCustomDictionary,
  normalizeSpellcheckProvider,
} from "@/lib/spellcheck";
import {
  DEFAULT_SINGLE_WORD_AUTO_LOOKUP,
  normalizeDictionaryOptions,
  type AutoLookupSourceMode,
  type AutoLookupTriggerMode,
  type SingleWordAutoLookupOptions,
} from "@/lib/singleWordLookup";
import {
  colorrefToHex,
  domEventToWinVk,
  formatHkLocal,
  hexToColorref,
  percentToTransparency,
  transparencyToPercent,
} from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { KeycapCombo } from "@/components/ui/Keycap";
import { Switch } from "@/components/ui/Switch";
import { Select } from "@/components/ui/Select";
import { ModalDialog } from "@/components/ui/Dialog";
import { HibiCompanion } from "@/components/mascot/HibiCompanion";
import type {
  HotKeyField,
  HotkeyRecordedPayload,
  Options,
  WindowInspectInfo,
} from "@/types/hibi";

function SettingsPanelFallback() {
  return (
    <div
      aria-hidden="true"
      className="h-36 w-full animate-pulse rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]/50"
    />
  );
}

function withSettingsSuspense<P extends object>(
  LazyComp: ComponentType<P>
): ComponentType<P> {
  return function SuspendedSettingsPanel(props: P) {
    return (
      <Suspense fallback={<SettingsPanelFallback />}>
        <LazyComp {...props} />
      </Suspense>
    );
  };
}

const ServicesManagerPanel = withSettingsSuspense(
  lazy(() =>
    import("@/components/services/ServicesManagerPanel").then((m) => ({
      default: m.ServicesManagerPanel,
    }))
  )
);
const HealthCheckPanel = withSettingsSuspense(
  lazy(() =>
    import("@/components/services/HealthCheckPanel").then((m) => ({
      default: m.HealthCheckPanel,
    }))
  )
);
const HostTimeoutManager = withSettingsSuspense(
  lazy(() =>
    import("@/components/services/HostTimeoutManager").then((m) => ({
      default: m.HostTimeoutManager,
    }))
  )
);
const UpdateSettingsSection = withSettingsSuspense(
  lazy(() =>
    import("@/components/updates/UpdateSettingsSection").then((m) => ({
      default: m.UpdateSettingsSection,
    }))
  )
);
const LanguageEditorPanel = withSettingsSuspense(
  lazy(() =>
    import("@/components/i18n/LanguageEditorPanel").then((m) => ({
      default: m.LanguageEditorPanel,
    }))
  )
);
const SingleInstanceSettingsSection = withSettingsSuspense(
  lazy(() =>
    import("@/components/system/SingleInstanceSettingsSection").then((m) => ({
      default: m.SingleInstanceSettingsSection,
    }))
  )
);
const CrossPlatformEnginesCard = withSettingsSuspense(
  lazy(() =>
    import("@/components/system/CrossPlatformEnginesCard").then((m) => ({
      default: m.CrossPlatformEnginesCard,
    }))
  )
);
const OfflineOcrModelsCard = withSettingsSuspense(
  lazy(() =>
    import("@/components/ocr/OfflineOcrModelsCard").then((m) => ({
      default: m.OfflineOcrModelsCard,
    }))
  )
);
const EncryptedBackupCard = withSettingsSuspense(
  lazy(() =>
    import("@/components/settings/EncryptedBackupCard").then((m) => ({
      default: m.EncryptedBackupCard,
    }))
  )
);
const SettingsSearchResults = withSettingsSuspense(
  lazy(() =>
    import("@/components/settings/SettingsSearchResults").then((m) => ({
      default: m.SettingsSearchResults,
    }))
  )
);
const UsageQuotaPanel = withSettingsSuspense(
  lazy(() =>
    import("@/components/settings/UsageQuotaPanel").then((m) => ({
      default: m.UsageQuotaPanel,
    }))
  )
);
const SourceLanguageRoutingPanel = withSettingsSuspense(
  lazy(() =>
    import("@/components/settings/SourceLanguageRoutingPanel").then((m) => ({
      default: m.SourceLanguageRoutingPanel,
    }))
  )
);
const TranslationCacheCard = withSettingsSuspense(
  lazy(() =>
    import("@/components/settings/TranslationCacheCard").then((m) => ({
      default: m.TranslationCacheCard,
    }))
  )
);
const PopupBlocklistPanel = withSettingsSuspense(
  lazy(() =>
    import("@/components/settings/PopupBlocklistPanel").then((m) => ({
      default: m.PopupBlocklistPanel,
    }))
  )
);
const GlossaryPanel = withSettingsSuspense(
  lazy(() =>
    import("@/components/settings/GlossaryPanel").then((m) => ({
      default: m.GlossaryPanel,
    }))
  )
);

const HOTKEY_ROWS: [number, HotKeyField, string][] = [
  [0, "HotKeyMainWindow", "ui_settings.hk_main_window"],
  [1, "HotKeyPopupWindow", "ui_settings.hk_popup_window"],
  [17, "HotKeyPopupWindowReverse", "ui_settings.hk_popup_window_reverse"],
  [2, "HotKeyDictionary", "ui_settings.hk_dictionary"],
  [3, "HotKeyHistory", "ui_settings.hk_history"],
  [4, "HotKeyKeyboard", "ui_settings.hk_keyboard"],
  [5, "HotKeyListenText", "ui_settings.hk_listen_text"],
  [6, "HotKeyCopyTranslation", "ui_settings.hk_copy_translation"],
  [7, "HotKeyReplaceSelection", "ui_settings.hk_replace_selection"],
  [8, "HotKeySwitchMouseMode", "ui_settings.hk_switch_mouse_mode"],
  [9, "HotKeyTranslateClipboard", "ui_settings.hk_translate_clipboard"],
  [10, "HotKeyTranslateClipboardInMainWindow", "ui_settings.hk_translate_clipboard_main"],
  [11, "HotKeyTranslateClipboardInPopupWindow", "ui_settings.hk_translate_clipboard_popup"],
  [12, "HotKeyDictionaryClipboard", "ui_settings.hk_dictionary_clipboard"],
  [13, "HotKeyConvertTextLayout", "ui_settings.hk_convert_text_layout"],
  [14, "HotKeyListenTranslation", "ui_settings.hk_listen_translation"],
  [15, "HotKeyTextRecognition", "ui_settings.hk_text_recognition"],
  [16, "HotKeySpeechInput", "ui_settings.hk_speech_input"],
];

const HOTKEY_FIELD_KEY: Record<HotKeyField, string> = Object.fromEntries(
  HOTKEY_ROWS.map(([, field, key]) => [field, key])
) as Record<HotKeyField, string>;

const SETTINGS_PAGES = [
  { id: 0, key: "settings.tabs.general", icon: Sliders },
  { id: 1, key: "settings.tabs.hotkeys", icon: Keyboard },
  { id: 2, key: "settings.tabs.services", icon: Sparkles },
  { id: 3, key: "settings.tabs.languages", icon: Languages },
  { id: 4, key: "settings.tabs.popup", icon: Palette },
  { id: 5, key: "settings.tabs.exceptions", icon: Shield },
  { id: 6, key: "settings.tabs.network", icon: Globe },
  { id: 7, key: "settings.tabs.advanced", icon: Sliders },
  { id: 8, key: "settings.tabs.updates", icon: RefreshCw },
];

function sanitizeSettingsPage(raw: number | undefined): number {
  if (typeof raw === "number" && raw >= 0 && raw <= 8) return raw;
  return 0;
}

export function SettingsView({
  onClose,
  initialPage,
}: {
  onClose?: () => void;
  initialPage?: number;
}) {
  const {
    t,
    locale: activeUiLocale,
    setLocale: setActiveUiLocale,
    directionPreference,
    setDirectionPreference,
  } = useI18n();
  const uiLocales = useHibiStore((s) => s.uiLocales);
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const settingsPage = useHibiStore((s) => s.settingsPage);
  const clearSettingsPage = useHibiStore((s) => s.clearSettingsPage);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const setActiveTab = useHibiStore((s) => s.setActiveTab);
  const setOnboardingOpen = useHibiStore((s) => s.setOnboardingOpen);
  const showToast = useHibiStore((s) => s.showToast);
  const servicesSubTab = useHibiStore((s) => s.servicesSubTab);
  const setServicesSubTab = useHibiStore((s) => s.setServicesSubTab);
  const languagesSubTab = useHibiStore((s) => s.languagesSubTab);
  const setLanguagesSubTab = useHibiStore((s) => s.setLanguagesSubTab);
  const [draft, setDraft] = useState<Options | null>(() =>
    options ? JSON.parse(JSON.stringify(options)) : null
  );
  const [dirty, setDirty] = useState(false);
  const [page, setPage] = useState<number>(() =>
    sanitizeSettingsPage(initialPage ?? settingsPage ?? options?.Application?.OptionsPageIndex)
  );

  useEffect(() => {
    if (settingsPage !== null) {
      setPage(sanitizeSettingsPage(settingsPage));
      clearSettingsPage();
    }
  }, [clearSettingsPage, settingsPage]);

  useEffect(() => {
    if (options && !dirty) {
      setDraft(JSON.parse(JSON.stringify(options)));
    }
  }, [dirty, options]);

  const mutate = useCallback((fn: (next: Options) => void) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const cloned: Options = JSON.parse(JSON.stringify(prev));
      fn(cloned);
      return cloned;
    });
    setDirty(true);
  }, []);

  const persistAiOptions = useCallback(
    async (nextOptions: Options, toastTitle?: string, toastDetail?: string) => {
      const mergedToSave: Options = {
        ...(options ?? nextOptions),
        AiServices: nextOptions.AiServices,
        ServicesOrder: nextOptions.ServicesOrder,
        DictionariesOrder: nextOptions.DictionariesOrder,
        DisabledServices: nextOptions.DisabledServices,
        DisabledDictionaries: nextOptions.DisabledDictionaries,
        General: {
          ...(options?.General ?? nextOptions.General),
          ActiveServices: nextOptions.General.ActiveServices,
          ActiveDictionaryServices: nextOptions.General.ActiveDictionaryServices,
        },
      };
      await saveOptions(mergedToSave);
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              AiServices: nextOptions.AiServices,
              ServicesOrder: nextOptions.ServicesOrder,
              DictionariesOrder: nextOptions.DictionariesOrder,
              DisabledServices: nextOptions.DisabledServices,
              DisabledDictionaries: nextOptions.DisabledDictionaries,
              General: {
                ...prev.General,
                ActiveServices: nextOptions.General.ActiveServices,
                ActiveDictionaryServices: nextOptions.General.ActiveDictionaryServices,
              },
            }
          : mergedToSave
      );
      if (toastTitle) {
        showToast(toastTitle, toastDetail, "success");
      }
    },
    [options, saveOptions, showToast]
  );

  const persistOcrRequirePinnedSha256 = useCallback(
    async (enabled: boolean) => {
      const base = options ?? draft;
      if (!base) return;
      const mergedToSave: Options = {
        ...base,
        Ocr: {
          ...base.Ocr,
          RequirePinnedSha256: enabled,
        },
      };
      await saveOptions(mergedToSave);
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              Ocr: {
                ...prev.Ocr,
                RequirePinnedSha256: enabled,
              },
            }
          : mergedToSave
      );
    },
    [draft, options, saveOptions]
  );

  const persistSourceLanguageRoutes = useCallback(
    async (nextRouting: SourceLanguageRoutingConfig) => {
      const stamped = saveStoredSourceLanguageRouting({
        ...nextRouting,
        updatedAt: Date.now(),
      });
      const base = options ?? draft;
      if (base) {
        const mergedToSave: Options = {
          ...base,
          SourceLanguageRoutes: stamped,
        };
        await saveOptions(mergedToSave);
        setDraft((prev) =>
          prev
            ? {
                ...prev,
                SourceLanguageRoutes: stamped,
              }
            : mergedToSave
        );
      }
    },
    [draft, options, saveOptions]
  );

  const applyChanges = async (): Promise<boolean> => {
    if (!draft) return false;
    const validation = validateHotkeysForSave(draft.HotKeys, hotkeyLabelMap);
    if (!validation.ok) {
      showToast(
        t("settings.hotkey_save_blocked"),
        validation.summaryMessage ?? undefined,
        "error"
      );
      jumpToFirstHotkeyConflict();
      return false;
    }
    const toSave: Options = {
      ...draft,
      Application: { ...draft.Application, OptionsPageIndex: page },
    };
    try {
      await saveOptions(toSave);
      setDirty(false);
      showToast(t("settings.saved_toast"));
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(t("settings.hotkey_save_blocked"), msg, "error");
      return false;
    }
  };

  const discardChanges = () => {
    if (!options) return;
    setDraft(JSON.parse(JSON.stringify(options)));
    setDirty(false);
    showToast(t("settings.discard"));
  };

  /* ------------------------------------------------ Hotkey State + Recorder */
  const [selHkIdx, setSelHkIdx] = useState(0);
  const [hkDisplays, setHkDisplays] = useState<Record<string, string>>({});
  const [editingHk, setEditingHk] = useState<{ field: HotKeyField; label: string } | null>(null);
  const [recCode, setRecCode] = useState(0);
  const [recDisplay, setRecDisplay] = useState("None");
  const [warningAcknowledged, setWarningAcknowledged] = useState(false);
  const [blockedAttemptCount, setBlockedAttemptCount] = useState(0);
  const [osSpellLangs, setOsSpellLangs] = useState<string[]>([]);
  const draftHotKeysRef = useRef(draft?.HotKeys ?? null);
  const warningAcknowledgedRef = useRef(false);
  const recInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    draftHotKeysRef.current = draft?.HotKeys ?? null;
  }, [draft?.HotKeys]);

  const setWarningAck = useCallback((checked: boolean) => {
    warningAcknowledgedRef.current = checked;
    setWarningAcknowledged(checked);
    if (checked) {
      setBlockedAttemptCount(0);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void invoke<string[]>("spellcheck_available_languages")
      .then((langs) => {
        if (alive && Array.isArray(langs)) setOsSpellLangs(langs);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!draft) return;
    let alive = true;
    const fields = HOTKEY_ROWS.map(([, field]) => field);
    void Promise.all(
      fields.map(async (f) => {
        const code = Number(draft.HotKeys[f] || 0);
        if (!code) return [f, ""] as const;
        const disp = await invoke<string>("format_hotkey", { code }).catch(() =>
          formatHkLocal(code)
        );
        return [f, disp || formatHkLocal(code)] as const;
      })
    ).then((pairs) => {
      if (!alive) return;
      const map: Record<string, string> = {};
      for (const [k, v] of pairs) map[k] = v;
      setHkDisplays(map);
    });
    return () => {
      alive = false;
    };
  }, [draft]);

  const recValidRef = useRef(0);
  const recValidDispRef = useRef("None");
  const lastPressRef = useRef<{ base: number; ts: number } | null>(null);
  const lastModTapRef = useRef<{ base: number; ts: number } | null>(null);
  const pendingModBaseRef = useRef(0);
  const modDirtyRef = useRef(false);
  const fmtSeqRef = useRef(0);

  const openHotkeyRecorder = (field: HotKeyField, label: string) => {
    if (!draft) return;
    const cur = Number(draft.HotKeys[field] || 0);
    const local = formatHkLocal(cur) || "None";
    recValidRef.current = cur;
    recValidDispRef.current = local;
    lastPressRef.current = null;
    lastModTapRef.current = null;
    pendingModBaseRef.current = 0;
    modDirtyRef.current = false;
    warningAcknowledgedRef.current = false;
    setWarningAcknowledged(false);
    setBlockedAttemptCount(0);
    setRecCode(cur);
    setRecDisplay(local);
    setEditingHk({ field, label });
    if (cur) {
      const seq = ++fmtSeqRef.current;
      void invoke<string>("format_hotkey", { code: cur })
        .then((disp) => {
          if (seq === fmtSeqRef.current && disp) {
            recValidDispRef.current = disp;
            setRecDisplay(disp);
          }
        })
        .catch(() => {});
    }
  };

  const hotkeyLabelMap = useMemo(() => {
    const map: Partial<Record<HotKeyField, string>> = {};
    for (const row of HOTKEY_ROW_DEFINITIONS) {
      map[row.field] = t(HOTKEY_FIELD_KEY[row.field]);
    }
    return map;
  }, [t]);

  const commitHotkey = useCallback(() => {
    if (!editingHk) return;
    const field = editingHk.field;
    const code = recValidRef.current;
    const currentHotKeys = draftHotKeysRef.current;
    if (currentHotKeys) {
      const liveIssues = analyzeHotkeyCandidate(currentHotKeys, field, code, hotkeyLabelMap);
      const liveGate = evaluateHotkeyRecordingGate(liveIssues, {
        warningAcknowledged: warningAcknowledgedRef.current,
      });
      if (!liveGate.canCommit) {
        setBlockedAttemptCount((c) => c + 1);
        return;
      }
    }
    mutate((d) => {
      d.HotKeys[field] = code;
    });
    warningAcknowledgedRef.current = false;
    setWarningAcknowledged(false);
    setBlockedAttemptCount(0);
    setEditingHk(null);
  }, [editingHk, hotkeyLabelMap, mutate]);

  useEffect(() => {
    if (!editingHk) return;
    void invoke("set_hotkey_recording", { active: true }).catch(() => {});

    const applyRecorded = (code: number) => {
      recValidRef.current = code;
      const local = formatHkLocal(code) || "None";
      recValidDispRef.current = local;
      warningAcknowledgedRef.current = false;
      setWarningAcknowledged(false);
      setBlockedAttemptCount(0);
      setRecCode(code);
      setRecDisplay(local);
      const seq = ++fmtSeqRef.current;
      if (code) {
        void invoke<string>("format_hotkey", { code })
          .then((disp) => {
            if (seq === fmtSeqRef.current && disp) {
              recValidDispRef.current = disp;
              setRecDisplay(disp);
            }
          })
          .catch(() => {});
      }
    };

    const isInteractiveModalControl = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      if (target === recInputRef.current) return false;
      return Boolean(
        target.closest("button, a, input[type='checkbox'], input[type='radio'], select")
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const vk = domEventToWinVk(e);
      const alt = e.altKey || vk === 0x12;
      const ctrl = e.ctrlKey || vk === 0x11;
      const shift = e.shiftKey || vk === 0x10;
      const win = e.metaKey || vk === 0x5b || vk === 0x5c;

      // Preserve native keyboard activation for modal buttons/checkboxes (Tab, Space, Enter)
      if (isInteractiveModalControl(e.target)) {
        if (!alt && !ctrl && !shift && !win && (vk === 0x1b || e.key === "Escape")) {
          e.preventDefault();
          e.stopPropagation();
          setEditingHk(null);
        }
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;

      if (!alt && !ctrl && !shift && !win) {
        if (vk === 0x1b || e.key === "Escape") {
          setEditingHk(null);
          return;
        }
        if (vk === 0x08 || vk === 0x2e || e.key === "Delete" || e.key === "Backspace") {
          lastPressRef.current = null;
          lastModTapRef.current = null;
          pendingModBaseRef.current = 0;
          modDirtyRef.current = false;
          applyRecorded(0);
          return;
        }
        if (vk === 0x0d || e.key === "Enter") {
          commitHotkey();
          return;
        }
      }

      let mods = 0;
      if (alt) mods |= 0x01;
      if (ctrl) mods |= 0x02;
      if (shift) mods |= 0x04;
      if (win) mods |= 0x08;

      const isMod = vk === 0x10 || vk === 0x11 || vk === 0x12 || vk === 0x5b || vk === 0x5c;
      if (isMod) {
        const base = (mods << 8) >>> 0;
        const now = Date.now();
        if (lastModTapRef.current && lastModTapRef.current.base === base && now - lastModTapRef.current.ts <= 500) {
          lastModTapRef.current = null;
          pendingModBaseRef.current = 0;
          modDirtyRef.current = true;
          lastPressRef.current = null;
          applyRecorded((base | 0x8000) >>> 0);
        } else {
          modDirtyRef.current = false;
          pendingModBaseRef.current = base;
          const preview = formatHkLocal(base);
          setRecDisplay(preview ? `${preview} + ...` : recValidDispRef.current);
        }
        return;
      }

      if (!vk) return;
      modDirtyRef.current = true;
      pendingModBaseRef.current = 0;
      lastModTapRef.current = null;

      const base = ((mods << 8) | (vk & 0xff)) >>> 0;
      const now = Date.now();
      let code = base;
      if (lastPressRef.current && lastPressRef.current.base === base && now - lastPressRef.current.ts <= 500) {
        code = (base | 0x8000) >>> 0;
        lastPressRef.current = null;
      } else {
        lastPressRef.current = { base, ts: now };
      }
      applyRecorded(code);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (isInteractiveModalControl(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
        if (!modDirtyRef.current && pendingModBaseRef.current) {
          lastModTapRef.current = { base: pendingModBaseRef.current, ts: Date.now() };
          setRecDisplay(recValidDispRef.current);
        }
        pendingModBaseRef.current = 0;
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);

    const unsubProm = listen<HotkeyRecordedPayload>("hibi://hotkey-recorded", (p) => {
      if (!p) return;
      if (p.control === "clear") applyRecorded(0);
      else if (p.control === "cancel") setEditingHk(null);
      else if (p.control === "confirm") commitHotkey();
      else if (p.valid && p.code) {
        modDirtyRef.current = true;
        pendingModBaseRef.current = 0;
        lastModTapRef.current = null;
        fmtSeqRef.current++;
        recValidRef.current = p.code;
        warningAcknowledgedRef.current = false;
        setWarningAcknowledged(false);
        setBlockedAttemptCount(0);
        const disp = p.display || formatHkLocal(p.code) || "None";
        recValidDispRef.current = disp;
        setRecCode(p.code);
        setRecDisplay(disp);
      }
    });

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      void unsubProm.then((fn) => fn());
      void invoke("set_hotkey_recording", { active: false }).catch(() => {});
    };
  }, [commitHotkey, editingHk]);

  /* --------------------------------------------------- Exceptions modal state */
  const [exEditor, setExEditor] = useState<{ idx: number; prog: string; cls: string } | null>(null);

  /* ------------------------------- Settings Search, Per-Page Reset & Conflicts */
  const [searchQuery, setSearchQuery] = useState("");
  const [searchSelectedIdx, setSearchSelectedIdx] = useState(0);
  const [highlightedSettingId, setHighlightedSettingId] = useState<string | null>(null);
  const [resetConfirmPage, setResetConfirmPage] = useState<SettingsPageId | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const triggerSettingHighlight = useCallback((settingId: string) => {
    setHighlightedSettingId(settingId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const el = document.querySelector(`[data-setting-id="${CSS.escape(settingId)}"]`);
        if (el instanceof HTMLElement) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      });
    });
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedSettingId((prev) => (prev === settingId ? null : prev));
    }, 2200);
  }, []);

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (editingHk || exEditor || resetConfirmPage !== null) return;
      const target = e.target as HTMLElement | null;
      const inEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === "/" && !inEditable) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [editingHk, exEditor, resetConfirmPage]);

  const hotkeyAudit = useMemo(() => {
    if (!draft) return null;
    return detectAllHotkeyConflicts(draft.HotKeys, hotkeyLabelMap);
  }, [draft, hotkeyLabelMap]);

  const hotkeysSaveValidation = useMemo(() => {
    if (!draft) return null;
    return validateHotkeysForSave(draft.HotKeys, hotkeyLabelMap);
  }, [draft, hotkeyLabelMap]);

  const modalHotkeyIssues = useMemo(() => {
    if (!draft || !editingHk) return [];
    return analyzeHotkeyCandidate(draft.HotKeys, editingHk.field, recCode, hotkeyLabelMap);
  }, [draft, editingHk, hotkeyLabelMap, recCode]);

  const modalHotkeyGate = useMemo(
    () => evaluateHotkeyRecordingGate(modalHotkeyIssues, { warningAcknowledged }),
    [modalHotkeyIssues, warningAcknowledged]
  );

  const modalHotkeySuggestions = useMemo(() => {
    if (!draft || !editingHk || modalHotkeyIssues.length === 0 || recCode === 0) return [];
    return suggestAlternativeHotkeys(draft.HotKeys, editingHk.field, recCode, 3);
  }, [draft, editingHk, modalHotkeyIssues.length, recCode]);

  const jumpToFirstHotkeyConflict = useCallback(() => {
    if (!hotkeyAudit) return;
    setPage(1);
    const blockingIdx = HOTKEY_ROWS.findIndex(([, field]) =>
      (hotkeyAudit.byField[field] ?? []).some((i) => i.blocking)
    );
    const fallbackIdx = HOTKEY_ROWS.findIndex(
      ([, field]) => (hotkeyAudit.byField[field]?.length ?? 0) > 0
    );
    const idx = blockingIdx >= 0 ? blockingIdx : fallbackIdx;
    if (idx >= 0) {
      setSelHkIdx(idx);
      triggerSettingHighlight(`hotkey-${HOTKEY_ROWS[idx][1]}`);
    }
  }, [hotkeyAudit, triggerSettingHighlight]);

  const trimmedSearchQuery = searchQuery.trim();
  const isSearching = trimmedSearchQuery.length > 0;

  const searchMatches = useMemo(() => {
    if (!trimmedSearchQuery) return [];
    return searchSettings(trimmedSearchQuery, {
      hotkeys: draft?.HotKeys ?? null,
      hotkeyLabels: hotkeyLabelMap,
      hotkeyDisplays: hkDisplays,
      t,
    });
  }, [draft?.HotKeys, hkDisplays, hotkeyLabelMap, t, trimmedSearchQuery]);

  const searchCountsByPage = useMemo(
    () => countSearchMatchesByPage(searchMatches),
    [searchMatches]
  );

  useEffect(() => {
    setSearchSelectedIdx(0);
  }, [trimmedSearchQuery]);

  const handleSelectSearchMatch = useCallback(
    (match: SettingsSearchMatch) => {
      setSearchQuery("");
      setSearchSelectedIdx(0);
      setPage(match.item.page);
      if (
        match.item.subTab === "ui" ||
        match.item.subTab === "translator" ||
        match.item.subTab === "glossary"
      ) {
        setLanguagesSubTab(match.item.subTab);
      } else if (
        match.item.subTab === "providers" ||
        match.item.subTab === "routing" ||
        match.item.subTab === "usage"
      ) {
        setServicesSubTab(match.item.subTab);
      }
      if (match.item.hotkeyField) {
        const idx = HOTKEY_ROW_DEFINITIONS.findIndex((r) => r.field === match.item.hotkeyField);
        if (idx >= 0) setSelHkIdx(idx);
      }
      triggerSettingHighlight(match.item.id);
    },
    [setServicesSubTab, triggerSettingHighlight]
  );

  const activePageId = sanitizeSettingsPage(page) as SettingsPageId;

  const activePageDiffCount = useMemo(() => {
    if (!draft) return 0;
    return countPageDiffsFromDefaults(draft, activePageId, {
      uiDirectionPreference: directionPreference,
    });
  }, [activePageId, directionPreference, draft]);

  const handleConfirmPageReset = useCallback(() => {
    if (resetConfirmPage === null) return;
    const targetPage = resetConfirmPage;
    const meta = getSettingsPageResetMeta(targetPage, t);
    setDraft((prev) => (prev ? resetSettingsPageOptions(prev, targetPage) : prev));
    if (targetPage === 3) {
      setDirectionPreference("auto");
    }
    setDirty(true);
    setResetConfirmPage(null);
    showToast(
      t("ui_settings.padroes_restaurados", { title: meta.title }),
      t("ui_settings.clique_em_salvar_alteracoes_para_confirmar"),
      "info"
    );
  }, [resetConfirmPage, setDirectionPreference, showToast, t]);

  const sortedLanguages = useMemo(
    () => (boot?.languages ?? []).filter((l) => l.id > 1).slice().sort((a, b) => a.name.localeCompare(b.name)),
    [boot?.languages]
  );

  const dictionaryServices = useMemo(
    () => selectOrderedDictionaries(boot, draft ?? options),
    [boot, draft, options]
  );

  const orderedTranslators = useMemo(
    () => selectOrderedTranslators(boot, draft ?? options),
    [boot, draft, options]
  );

  const activeSourceRouting = useMemo(
    () => resolveActiveSourceLanguageRouting(draft?.SourceLanguageRoutes ?? options?.SourceLanguageRoutes),
    [draft?.SourceLanguageRoutes, options?.SourceLanguageRoutes]
  );

  const draftAutoLookup = useMemo(
    () => normalizeDictionaryOptions(draft?.Dictionary).AutoLookup,
    [draft?.Dictionary]
  );

  const mutateAutoLookup = useCallback(
    (patch: Partial<SingleWordAutoLookupOptions>) => {
      mutate((d) => {
        const cur = normalizeDictionaryOptions(d.Dictionary);
        d.Dictionary = {
          ...cur,
          AutoLookup: {
            ...cur.AutoLookup,
            ...patch,
          },
        };
      });
    },
    [mutate]
  );

  if (!draft) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-[var(--hibi-text-muted)]">
        {t("common.loading")}
      </div>
    );
  }

  const pageResetButton = (
    <Button
      size="sm"
      variant="ghost"
      data-testid="reset-page-btn"
      data-page-diffs={activePageDiffCount}
      disabled={activePageDiffCount === 0}
      title={t("settings.reset_page")}
      onClick={() => setResetConfirmPage(activePageId)}
      className="shrink-0"
    >
      <RotateCcw className="h-3.5 w-3.5" />
      <span className="tabular-nums">
        {activePageDiffCount > 0
          ? `${t("settings.reset_page")} (${activePageDiffCount})`
          : t("settings.reset_page")}
      </span>
    </Button>
  );

  return (
    <div className="relative flex h-full flex-col md:flex-row">
      {/* Clean Transparent Categories Split Menu (No Outer Card/Border Box) */}
      <nav
        id="ctrl-1078"
        aria-label={t("settings.title")}
        className="hibi-no-scrollbar flex shrink-0 flex-col gap-1.5 border-b border-[var(--hibi-border)] px-3 py-2.5 md:w-[236px] xl:w-[260px] md:overflow-x-hidden md:overflow-y-auto md:border-b-0 md:border-e md:px-3 md:py-4"
      >
        <div className="hidden px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--hibi-text-muted)]/75 md:block">
          {t("settings.title")}
        </div>

        {/* Instant Settings Search Input */}
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--hibi-text-muted)]"
          />
          <input
            ref={searchInputRef}
            type="text"
            role="searchbox"
            value={searchQuery}
            data-testid="settings-search-input"
            aria-label={t("settings.search_placeholder")}
            placeholder={t("settings.search_placeholder")}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (searchQuery) {
                  e.preventDefault();
                  setSearchQuery("");
                } else {
                  e.currentTarget.blur();
                }
                return;
              }
              if (!isSearching || searchMatches.length === 0) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSearchSelectedIdx((i) => (i + 1) % searchMatches.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSearchSelectedIdx((i) => (i - 1 + searchMatches.length) % searchMatches.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                const match = searchMatches[searchSelectedIdx] ?? searchMatches[0];
                if (match) handleSelectSearchMatch(match);
              }
            }}
            className="h-8.5 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] ps-8 pe-7 text-xs text-[var(--hibi-text)] placeholder:text-[var(--hibi-text-muted)]/70 outline-none transition-colors focus:border-[var(--hibi-accent)]"
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label={t("settings.search_clear")}
              onClick={() => {
                setSearchQuery("");
                searchInputRef.current?.focus();
              }}
              className="absolute end-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] hover:bg-white/[0.06] hover:text-[var(--hibi-text)]"
            >
              <X className="h-3 w-3" />
            </button>
          ) : null}
        </div>

        <div className="hibi-no-scrollbar flex flex-row gap-1 overflow-x-auto md:flex-col md:overflow-x-visible">
          {SETTINGS_PAGES.map((p) => {
            const Icon = p.icon;
            const pageId = p.id as SettingsPageId;
            const active = !isSearching && page === p.id;
            const searchCount = isSearching ? searchCountsByPage[pageId] : 0;
            const hkErrors = p.id === 1 ? hotkeyAudit?.blockingErrorCount ?? 0 : 0;
            const hkWarns = p.id === 1 ? hotkeyAudit?.warningCount ?? 0 : 0;
            return (
              <button
                key={p.id}
                type="button"
                data-hibi-settings-tab={p.id}
                onClick={() => {
                  if (isSearching) setSearchQuery("");
                  setPage(p.id);
                }}
                className={`qt-list-row flex shrink-0 cursor-pointer items-center justify-between gap-2 rounded-[var(--hibi-radius-ctrl)] px-3 py-2 text-start text-[13px] font-medium transition-colors ${
                  active
                    ? "selected hibi-nav-pill-active"
                    : isSearching && searchCount === 0
                      ? "text-[var(--hibi-text-muted)]/50 hover:bg-[var(--hibi-surface)]/50 hover:text-[var(--hibi-text-muted)]"
                      : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-surface)]/70 hover:text-[var(--hibi-text)]"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      active ? "text-[var(--hibi-accent-text)]" : "opacity-75"
                    }`}
                  />
                  <span className="truncate">{t(p.key)}</span>
                </span>

                {isSearching && searchCount > 0 ? (
                  <span
                    data-testid={`settings-tab-match-count-${p.id}`}
                    className="shrink-0 text-[11px] font-semibold tabular-nums text-[var(--hibi-accent-text)]"
                  >
                    {searchCount}
                  </span>
                ) : !isSearching && (hkErrors > 0 || hkWarns > 0) ? (
                  <span
                    data-testid="settings-tab-hotkey-conflicts"
                    title={
                      hkErrors > 0
                        ? t("ui_settings.conflito_s_bloqueante_s_de_atalho", { hkErrors: hkErrors })
                        : t("ui_settings.aviso_s_de_atalho", { hkWarns: hkWarns })
                    }
                    className={`inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold tabular-nums ${
                      hkErrors > 0 ? "text-[var(--hibi-danger)]" : "text-[var(--hibi-warning)]"
                    }`}
                  >
                    {hkErrors > 0 ? (
                      <ShieldAlert className="h-3.5 w-3.5" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    )}
                    <span>{hkErrors > 0 ? hkErrors : hkWarns}</span>
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Breathing Fluid Content Area */}
      <div className="hibi-scroll min-h-0 flex-1 px-4 py-5 sm:px-6 lg:px-8 lg:py-6">
        <div
          data-settings-content="true"
          className={`w-full space-y-5 ${
            dirty || onClose ? "pb-24" : "pb-8"
          }`}
        >
          {isSearching ? (
            <SettingsSearchResults
              query={trimmedSearchQuery}
              matches={searchMatches}
              selectedIndex={searchSelectedIdx}
              onHoverIndex={setSearchSelectedIdx}
              onSelectMatch={handleSelectSearchMatch}
              onQuickQuery={(term) => {
                setSearchQuery(term);
                searchInputRef.current?.focus();
              }}
              onClear={() => {
                setSearchQuery("");
                searchInputRef.current?.focus();
              }}
            />
          ) : null}

          {!isSearching && page === 0 ? (
            <div className="space-y-5">
              <PageHeading
                title={t("settings.tabs.general")}
                subtitle={t("ui_settings.comportamento_ao_iniciar_windows_deteccao_")}
                action={pageResetButton}
              />

              <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
                <GroupedSection
                  title={t("ui_settings.inicializacao_bandeja")}
                  settingId="general-startup"
                  highlighted={highlightedSettingId === "general-startup"}
                >
                  <ToggleRow
                    label={t("ui_settings.iniciar_com_o_windows")}
                    checked={draft.General.StartWithWindows}
                    onChange={(v) => mutate((d) => { d.General.StartWithWindows = v; })}
                  />
                  <SelectRow
                    label={t("i18n.title")}
                    value={activeUiLocale}
                    onChange={(v) => setActiveUiLocale(v)}
                    options={Object.values(uiLocales)
                      .sort((a, b) => a.meta.name.localeCompare(b.meta.name))
                      .map((l) => ({
                        value: l.meta.code,
                        label: `${l.meta.nativeName} (${l.meta.code})`,
                      }))}
                  />
                  <SelectRow
                    label={t("ui_settings.acao_ao_iniciar")}
                    value={String(draft.General.MainWindowStartupAction)}
                    onChange={(v) =>
                      mutate((d) => {
                        const n = Number(v);
                        d.General.MainWindowStartupAction = n;
                        d.General.MainWindowShowOnLoad = n !== 1;
                      })
                    }
                    options={[
                      { value: "0", label: t("ui_settings.mostrar_janela_principal") },
                      { value: "1", label: t("ui_settings.iniciar_minimizado_na_bandeja") },
                      { value: "2", label: t("ui_settings.restaurar_estado_anterior") },
                    ]}
                  />
                  <ToggleRow
                    label={t("ui_settings.minimizar_para_a_bandeja_ao_minimizar")}
                    checked={draft.General.MinimizeToTrayOnMinimize}
                    onChange={(v) => mutate((d) => { d.General.MinimizeToTrayOnMinimize = v; })}
                  />
                  <ToggleRow
                    label={t("ui_settings.minimizar_para_a_bandeja_ao_fechar")}
                    checked={draft.General.MinimizeToTrayOnClose}
                    onChange={(v) => mutate((d) => { d.General.MinimizeToTrayOnClose = v; })}
                  />
                </GroupedSection>

                <GroupedSection
                  title={t("ui_settings.auto_deteccao_voz")}
                  settingId="general-autodetect"
                  highlighted={highlightedSettingId === "general-autodetect"}
                >
                  <SelectRow
                    label={t("ui_settings.primeiro_idioma")}
                    value={String(draft.AutoDetection.LanguageFirst)}
                    onChange={(v) => mutate((d) => { d.AutoDetection.LanguageFirst = Number(v); })}
                    options={[
                      { value: "0", label: t("ui_settings.nenhum") },
                      ...sortedLanguages.map((l) => ({ value: String(l.id), label: l.name })),
                    ]}
                  />
                  <SelectRow
                    label={t("ui_settings.segundo_idioma")}
                    value={String(draft.AutoDetection.LanguageSecond)}
                    onChange={(v) => mutate((d) => { d.AutoDetection.LanguageSecond = Number(v); })}
                    options={[
                      { value: "0", label: t("ui_settings.nenhum") },
                      ...sortedLanguages.map((l) => ({ value: String(l.id), label: l.name })),
                    ]}
                  />
                  <SelectRow
                    label={t("ui_settings.idioma_de_voz")}
                    value={String(draft.AutoDetection.LanguageSpeechRecognition)}
                    onChange={(v) =>
                      mutate((d) => { d.AutoDetection.LanguageSpeechRecognition = Number(v); })
                    }
                    options={sortedLanguages.map((l) => ({ value: String(l.id), label: l.name }))}
                  />
                </GroupedSection>
              </div>

              <div
                data-setting-id="general-single-instance"
                data-setting-highlight={highlightedSettingId === "general-single-instance" ? "true" : undefined}
              >
                <SingleInstanceSettingsSection
                  general={draft.General}
                  onChangeGeneral={(fn) => mutate((d) => fn(d.General))}
                />
              </div>

              <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
                <GroupedSection
                  title={t("ui_settings.historico_traducao")}
                  settingId="general-history-spell"
                  highlighted={highlightedSettingId === "general-history-spell"}
                >
                  <ToggleRow
                    label={t("ui_settings.traducao_instantanea_ao_digitar")}
                    checked={draft.General.InstantTranslation}
                    onChange={(v) => mutate((d) => { d.General.InstantTranslation = v; })}
                  />
                  <ToggleRow
                    label={t("ui_settings.corretor_ortografico_ao_vivo_750_ms")}
                    description={t("ui_settings.sublinhado_ondulado_em_tempo_real_no_texto")}
                    checked={draft.General.SpellChecking}
                    onChange={(v) => mutate((d) => { d.General.SpellChecking = v; })}
                  />
                  {draft.General.SpellChecking ? (
                    <>
                      <SelectRow
                        label={t("ui_settings.provedor_ortografico")}
                        description={t("ui_settings.system_usa_o_corretor_nativo_offline_do_so")}
                        value={normalizeSpellcheckProvider(draft.General.SpellCheckProvider)}
                        onChange={(v) =>
                          mutate((d) => {
                            d.General.SpellCheckProvider = normalizeSpellcheckProvider(v);
                          })
                        }
                        options={[
                          { value: "system", label: t("ui_settings.spellcheck_system_native") },
                          { value: "yandex", label: t("ui_settings.spellcheck_yandex_online") },
                        ]}
                      />
                      {osSpellLangs.length > 0 ? (
                        <div className="flex items-center justify-between gap-3 px-4 py-2 text-[11px] text-[var(--hibi-text-muted)]">
                          <span>{t("ui_settings.dicionarios_nativos_detectados")}</span>
                          <span className="truncate font-mono text-[var(--hibi-text)]">
                            {osSpellLangs.join(" · ")}
                          </span>
                        </div>
                      ) : null}
                      {normalizeCustomDictionary(draft.General.SpellCheckDictionary).length > 0 ? (
                        <div className="space-y-1.5 px-4 py-2.5">
                          <div className="flex items-center justify-between text-[11px] text-[var(--hibi-text-muted)]">
                            <span>
                              {t("ui_settings.dicionario_pessoal")} {normalizeCustomDictionary(draft.General.SpellCheckDictionary).length})
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                mutate((d) => {
                                  d.General.SpellCheckDictionary = [];
                                })
                              }
                              className="cursor-pointer text-[11px] text-[var(--hibi-danger)] hover:underline"
                            >
                              {t("ui_settings.limpar_tudo")} </button>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {normalizeCustomDictionary(draft.General.SpellCheckDictionary).map(
                              (word) => (
                                <button
                                  key={word}
                                  type="button"
                                  onClick={() =>
                                    mutate((d) => {
                                      d.General.SpellCheckDictionary = normalizeCustomDictionary(
                                        d.General.SpellCheckDictionary
                                      ).filter((w) => w !== word);
                                    })
                                  }
                                  title={t("ui_settings.remover_do_dicionario_pessoal", { word: word })}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2 py-0.5 text-[11px] text-[var(--hibi-text)] transition-colors hover:border-[var(--hibi-danger)] hover:text-[var(--hibi-danger)]"
                                >
                                  <span>{word}</span>
                                  <X className="h-3 w-3 text-[var(--hibi-text-muted)]" />
                                </button>
                              )
                            )}
                          </div>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                  <ToggleRow
                    label={t("ui_settings.habilitar_historico")}
                    checked={draft.General.EnableHistory}
                    onChange={(v) => mutate((d) => { d.General.EnableHistory = v; })}
                  />
                  <ToggleRow
                    label={t("ui_settings.limpar_historico_ao_sair")}
                    checked={draft.General.ClearHistoryOnExit}
                    onChange={(v) => mutate((d) => { d.General.ClearHistoryOnExit = v; })}
                  />
                  <ToggleRow
                    label={t("ui_settings.expandir_itens_no_historico")}
                    checked={draft.General.ExpandHistoryItems}
                    onChange={(v) => mutate((d) => { d.General.ExpandHistoryItems = v; })}
                  />
                </GroupedSection>

                <div className="space-y-5">
                  <GroupedSection
                    title={t("ui_settings.auto_lookup_de_1_palavra_dicionario")}
                    settingId="general-autolookup"
                    highlighted={highlightedSettingId === "general-autolookup"}
                  >
                    <ToggleRow
                      label={t("ui_settings.ativar_auto_lookup_de_1_palavra")}
                      description={t("ui_settings.mostra_definicao_leitura_classe_gramatical")}
                      checked={draftAutoLookup.enabled}
                      onChange={(v) => mutateAutoLookup({ enabled: v })}
                    />

                    {draftAutoLookup.enabled ? (
                      <>
                        <SelectRow
                          label={t("ui_settings.gatilho_de_consulta")}
                          description={t("ui_settings.escolha_se_a_busca_ocorre_ao_digitar_ou_ap")}
                          value={draftAutoLookup.triggerMode}
                          onChange={(v) =>
                            mutateAutoLookup({
                              triggerMode: v as AutoLookupTriggerMode,
                            })
                          }
                          options={[
                            { value: "while-typing", label: t("ui_settings.ao_digitar_com_atraso") },
                            { value: "on-translate", label: t("ui_settings.somente_ao_traduzir") },
                          ]}
                        />

                        <SelectRow
                          label={t("ui_settings.fonte_de_consulta")}
                          description={t("ui_settings.offline_csv_consulta_o_indice_em_memoria_e")}
                          value={draftAutoLookup.sourceMode}
                          onChange={(v) =>
                            mutateAutoLookup({
                              sourceMode: v as AutoLookupSourceMode,
                            })
                          }
                          options={[
                            {
                              value: "offline-then-online",
                              label: t("ui_settings.offline_csv_primeiro_depois_online_ia"),
                            },
                            {
                              value: "offline-only",
                              label: t("ui_settings.somente_offline_csv_local"),
                            },
                            {
                              value: "online-only",
                              label: t("ui_settings.somente_dicionario_online_ia"),
                            },
                          ]}
                        />

                        {draftAutoLookup.sourceMode !== "offline-only" ? (
                          <SelectRow
                            label={t("ui_settings.dicionario_online_preferido")}
                            value={
                              draftAutoLookup.preferredServiceId !== null
                                ? String(draftAutoLookup.preferredServiceId)
                                : "active"
                            }
                            onChange={(v) =>
                              mutateAutoLookup({
                                preferredServiceId: v === "active" ? null : Number(v),
                              })
                            }
                            options={[
                              { value: "active", label: t("ui_settings.seguir_servico_ativo_do_dicionario") },
                              ...dictionaryServices.map((svc) => ({
                                value: String(svc.id),
                                label: svc.is_ai ? `${svc.name} (IA)` : svc.name,
                              })),
                            ]}
                          />
                        ) : null}

                        {draftAutoLookup.triggerMode === "while-typing" ? (
                          <SelectRow
                            label={t("ui_settings.atraso_ao_digitar_debounce")}
                            value={String(draftAutoLookup.debounceMs)}
                            onChange={(v) => mutateAutoLookup({ debounceMs: Number(v) })}
                            options={[
                              { value: "150", label: t("ui_settings.debounce_150ms") },
                              { value: "320", label: t("ui_settings.debounce_320ms") },
                              { value: "500", label: t("ui_settings.debounce_500ms") },
                              { value: "800", label: t("ui_settings.debounce_800ms") },
                              { value: "1200", label: t("ui_settings.debounce_1200ms") },
                            ]}
                          />
                        ) : null}

                        <ToggleRow
                          label={t("ui_settings.exibir_no_tradutor_principal")}
                          checked={draftAutoLookup.showInMainTranslator}
                          onChange={(v) => mutateAutoLookup({ showInMainTranslator: v })}
                        />
                        <ToggleRow
                          label={t("ui_settings.exibir_na_janela_popup")}
                          checked={draftAutoLookup.showInPopup}
                          onChange={(v) => mutateAutoLookup({ showInPopup: v })}
                        />
                        <ToggleRow
                          label={t("ui_settings.exibir_na_barra_de_icones_modo_mouse_0")}
                          description={t("ui_settings.mostra_a_definicao_rapida_diretamente_sob_")}
                          checked={draftAutoLookup.showInPopupIcons}
                          onChange={(v) => mutateAutoLookup({ showInPopupIcons: v })}
                        />
                        <ToggleRow
                          label={t("ui_settings.aceitar_palavras_compostas_hifen_ou_apostr")}
                          description={t("ui_settings.inclui_termos_como_wabi_sabi_guarda_chuva_")}
                          checked={draftAutoLookup.includeHyphenated}
                          onChange={(v) => mutateAutoLookup({ includeHyphenated: v })}
                        />
                        <ToggleRow
                          label={t("ui_settings.ignorar_numeros_urls_e_mails_e_codigo")}
                          description={t("ui_settings.evita_disparos_acidentais_em_links_caminho")}
                          checked={draftAutoLookup.ignoreNumbersAndUrls}
                          onChange={(v) => mutateAutoLookup({ ignoreNumbersAndUrls: v })}
                        />

                        <div className="grid grid-cols-3 gap-2.5 px-4 py-3 text-[12px]">
                          <label className="space-y-1">
                            <span className="block text-[11px] text-[var(--hibi-text-muted)]">
                              {t("ui_settings.min_caracteres")} </span>
                            <input
                              type="number"
                              min={1}
                              max={10}
                              aria-label={t("ui_settings.minimo_de_caracteres_para_auto_lookup")}
                              value={draftAutoLookup.minLength}
                              onChange={(e) =>
                                mutateAutoLookup({
                                  minLength: Math.max(1, Math.min(10, Number(e.target.value) || 2)),
                                })
                              }
                              className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs tabular-nums outline-none focus:border-[var(--hibi-accent)]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="block text-[11px] text-[var(--hibi-text-muted)]">
                              {t("ui_settings.max_caracteres")} </span>
                            <input
                              type="number"
                              min={12}
                              max={80}
                              aria-label={t("ui_settings.maximo_de_caracteres_para_auto_lookup")}
                              value={draftAutoLookup.maxLength}
                              onChange={(e) =>
                                mutateAutoLookup({
                                  maxLength: Math.max(12, Math.min(80, Number(e.target.value) || 42)),
                                })
                              }
                              className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs tabular-nums outline-none focus:border-[var(--hibi-accent)]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="block text-[11px] text-[var(--hibi-text-muted)]">
                              {t("ui_settings.max_verbetes")} </span>
                            <input
                              type="number"
                              min={1}
                              max={6}
                              aria-label={t("ui_settings.maximo_de_verbetes_offline_no_auto_lookup")}
                              value={draftAutoLookup.maxOfflineEntries}
                              onChange={(e) =>
                                mutateAutoLookup({
                                  maxOfflineEntries: Math.max(
                                    1,
                                    Math.min(6, Number(e.target.value) || 3)
                                  ),
                                })
                              }
                              className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs tabular-nums outline-none focus:border-[var(--hibi-accent)]"
                            />
                          </label>
                        </div>

                        <div className="flex items-center justify-between gap-2 px-4 py-2 text-[11px] text-[var(--hibi-text-muted)]">
                          <span>{t("ui_settings.caracteres_cjk_unicos_ex_sempre_sao_reconh")}</span>
                          <button
                            type="button"
                            onClick={() => mutateAutoLookup({ ...DEFAULT_SINGLE_WORD_AUTO_LOOKUP })}
                            className="shrink-0 cursor-pointer font-medium text-[var(--hibi-accent-text)] hover:underline"
                          >
                            {t("ui_settings.restaurar_padroes")} </button>
                        </div>
                      </>
                    ) : null}
                  </GroupedSection>

                  <section
                    data-setting-id="general-onboarding"
                    data-setting-highlight={highlightedSettingId === "general-onboarding" ? "true" : undefined}
                    className="space-y-2"
                  >
                    <h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-accent-text)]">
                      {t("ui_settings.guia_inicial_onboarding")} </h2>
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-[13px] font-semibold text-[var(--hibi-text)]">
                          {t("ui_settings.assistente_de_configuracao_do_hibi")} </div>
                        <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
                          {t("ui_settings.reabra_o_guia_passo_a_passo_para_revisar_i")} </p>
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          onClose?.();
                          setOnboardingOpen(true);
                        }}
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>{t("ui_settings.reabrir_onboarding")}</span>
                      </Button>
                    </div>
                  </section>
                </div>
              </div>
            </div>
          ) : null}

          {!isSearching && page === 1 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <PageHeading
                  title={t("settings.tabs.hotkeys")}
                  subtitle={t("ui_settings.de_duplo_clique_ou_pressione_enter_em_uma_")}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    data-setting-id="hotkeys-enable"
                    data-setting-highlight={highlightedSettingId === "hotkeys-enable" ? "true" : undefined}
                    className="inline-flex cursor-pointer items-center gap-3 rounded-full border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--hibi-text)]"
                  >
                    <span>{t("ui_settings.ativar_atalhos")}</span>
                    <Switch
                      checked={draft.HotKeys.EnableHotKeys}
                      onCheckedChange={(v) => mutate((d) => { d.HotKeys.EnableHotKeys = v; })}
                    />
                  </label>
                  {pageResetButton}
                </div>
              </div>

              {hotkeyAudit ? (
                <HotkeyConflictSummaryBanner
                  audit={hotkeyAudit}
                  onJumpToFirstConflict={jumpToFirstHotkeyConflict}
                />
              ) : null}

              <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_280px] xl:grid-cols-[minmax(0,1fr)_320px]">
                <div
                  id="ctrl-1165"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    const row = HOTKEY_ROWS[selHkIdx];
                    if (!row) return;
                    const rowLabel = t(row[2]);
                    if (e.key === "Enter") {
                      e.preventDefault();
                      openHotkeyRecorder(row[1], rowLabel);
                    } else if (e.key === "Delete" || e.key === "Backspace") {
                      e.preventDefault();
                      mutate((d) => { d.HotKeys[row[1]] = 0; });
                    } else if (e.key === "ArrowUp" && selHkIdx > 0) {
                      e.preventDefault();
                      setSelHkIdx((i) => i - 1);
                    } else if (e.key === "ArrowDown" && selHkIdx < HOTKEY_ROWS.length - 1) {
                      e.preventDefault();
                      setSelHkIdx((i) => i + 1);
                    }
                  }}
                  className={`divide-y divide-[var(--hibi-border)] overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] outline-none transition-opacity ${
                    draft.HotKeys.EnableHotKeys ? "" : "opacity-55"
                  }`}
                >
                  {HOTKEY_ROWS.map(([, field, labelKey], idx) => {
                    const label = t(labelKey);
                    const disp = hkDisplays[field] || formatHkLocal(Number(draft.HotKeys[field] || 0));
                    const selected = idx === selHkIdx;
                    const rowIssues = hotkeyAudit?.byField[field] ?? [];
                    const hasRowError = rowIssues.some((i) => i.severity === "error");
                    const hasRowWarning = !hasRowError && rowIssues.length > 0;
                    const rowSettingId = `hotkey-${field}`;
                    return (
                      <div
                        key={field}
                        data-setting-id={rowSettingId}
                        data-setting-highlight={highlightedSettingId === rowSettingId ? "true" : undefined}
                        data-hotkey-field={field}
                        data-hotkey-conflict={hasRowError ? "error" : hasRowWarning ? "warning" : undefined}
                        onClick={() => setSelHkIdx(idx)}
                        onDoubleClick={() => openHotkeyRecorder(field, label)}
                        className={`qt-lv-row group flex min-h-[48px] cursor-pointer items-center justify-between gap-4 px-4 py-2.5 transition-colors ${
                          selected
                            ? "selected bg-[var(--hibi-accent-pill-bg)]/60"
                            : hasRowError
                              ? "bg-[var(--hibi-danger)]/[0.06] hover:bg-[var(--hibi-danger)]/[0.1]"
                              : hasRowWarning
                                ? "bg-[var(--hibi-warning)]/[0.05] hover:bg-[var(--hibi-warning)]/[0.09]"
                                : "hover:bg-white/[0.025]"
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <span className="qt-lv-cell block truncate text-[13.5px] font-medium text-[var(--hibi-text)]">
                            {label}
                          </span>
                          {rowIssues.length > 0 ? (
                            <div
                              className={`flex items-center gap-1.5 text-[11px] leading-snug ${
                                hasRowError
                                  ? "text-[var(--hibi-danger)]"
                                  : "text-[var(--hibi-warning)]"
                              }`}
                            >
                              {hasRowError ? (
                                <ShieldAlert className="h-3 w-3 shrink-0" />
                              ) : (
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                              )}
                              <span className="truncate">{rowIssues[0].message}</span>
                            </div>
                          ) : null}
                        </div>
                        <div className="qt-lv-cell flex shrink-0 items-center gap-2">
                          {disp ? (
                            <button
                              type="button"
                              data-testid={`hotkey-edit-${field}`}
                              aria-label={t("ui_settings.editar_atalho", { label: label, disp: disp })}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelHkIdx(idx);
                                openHotkeyRecorder(field, label);
                              }}
                              className="cursor-pointer rounded-lg p-0.5 transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--hibi-accent)]"
                            >
                              <KeycapCombo combo={disp} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              data-testid={`hotkey-edit-${field}`}
                              aria-label={t("ui_settings.definir_atalho", { label: label })}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelHkIdx(idx);
                                openHotkeyRecorder(field, label);
                              }}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-dashed border-[var(--hibi-border)] px-2.5 py-1 text-[11px] font-medium text-[var(--hibi-text-muted)] transition-colors hover:border-[var(--hibi-accent-pill-border)] hover:bg-[var(--hibi-accent-pill-bg)] hover:text-[var(--hibi-accent-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--hibi-accent)]"
                            >
                              <span>{t("ui_settings.definir_atalho_2")}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Compact Companion Card (shown only >=1024px desktop viewports) */}
                <aside
                  data-hibi-settings-mascot="true"
                  className="sticky top-2 hidden flex-col items-center gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 text-center lg:flex"
                >
                  <div className="relative rounded-full border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] px-3 py-1 text-xs font-medium text-[var(--hibi-text)]">
                    {editingHk
                      ? modalHotkeyGate.canCommit
                        ? t("ui_settings.gravando_atalho")
                        : t("ui_settings.conflito_bloqueado")
                      : hotkeyAudit && hotkeyAudit.hasBlockingErrors
                        ? t("ui_settings.ops_ha_conflito")
                        : dirty
                          ? t("ui_settings.lembre_de_salvar")
                          : t("ui_settings.tudo_pronto")}
                  </div>
                  <HibiCompanion
                    pose={editingHk ? "translate" : dirty ? "wave" : "celebrate"}
                    size={136}
                    sticker
                    interactive={false}
                    staticPose
                  />
                  <p className="text-[11px] leading-relaxed text-[var(--hibi-text-muted)]">
                    {t("ui_settings.de_duplo_clique_ou_pressione_enter_em_uma__2")} </p>
                </aside>
              </div>
            </div>
          ) : null}

          {!isSearching && page === 2 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label={t("settings.tabs.services")}
                  className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-1"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={servicesSubTab === "providers"}
                    data-testid="settings-services-subtab-providers"
                    onClick={() => setServicesSubTab("providers")}
                    className={`cursor-pointer whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      servicesSubTab === "providers"
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {t("usage_panel.subtab_providers")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={servicesSubTab === "routing"}
                    data-testid="settings-services-subtab-routing"
                    onClick={() => setServicesSubTab("routing")}
                    className={`cursor-pointer whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      servicesSubTab === "routing"
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {t("source_routing.subtab_label")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={servicesSubTab === "usage"}
                    data-testid="settings-services-subtab-usage"
                    onClick={() => setServicesSubTab("usage")}
                    className={`cursor-pointer whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      servicesSubTab === "usage"
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {t("usage_panel.subtab_usage")}
                  </button>
                </div>
                {servicesSubTab === "providers" ? pageResetButton : null}
              </div>

              {servicesSubTab === "usage" ? (
                <div
                  data-setting-id="services-usage"
                  data-setting-highlight={highlightedSettingId === "services-usage" ? "true" : undefined}
                >
                  <UsageQuotaPanel />
                </div>
              ) : servicesSubTab === "routing" ? (
                <div
                  data-setting-id="services-routing"
                  data-setting-highlight={highlightedSettingId === "services-routing" ? "true" : undefined}
                >
                  <SourceLanguageRoutingPanel
                    config={activeSourceRouting}
                    languages={boot?.languages ?? []}
                    translators={orderedTranslators}
                    fallbackServiceId={
                      draft.General.ActiveServices?.[0] ?? orderedTranslators[0]?.id ?? 1
                    }
                    onChangeConfig={(next) => void persistSourceLanguageRoutes(next)}
                    onToast={showToast}
                  />
                </div>
              ) : (
                <div
                  data-setting-id="services-manager"
                  data-setting-highlight={highlightedSettingId === "services-manager" ? "true" : undefined}
                >
                  <ServicesManagerPanel
                    draft={draft}
                    allServices={boot?.services ?? []}
                    onMutateOptions={mutate}
                    onPersistAiOptions={persistAiOptions}
                    onToast={showToast}
                  />
                </div>
              )}
            </div>
          ) : null}

          {!isSearching && page === 3 ? (
            <div className="space-y-4">
              {/* Sub-tab Switcher: UI i18n Editor (19 TOML) vs Translator Visible Languages */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label={t("settings.tabs.languages")}
                  className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-1"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={languagesSubTab === "ui"}
                    data-hibi-lang-subtab="ui"
                    onClick={() => setLanguagesSubTab("ui")}
                    className={`cursor-pointer whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      languagesSubTab === "ui"
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {t("settings.languages_subtab_ui")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={languagesSubTab === "translator"}
                    data-hibi-lang-subtab="translator"
                    onClick={() => setLanguagesSubTab("translator")}
                    className={`cursor-pointer whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      languagesSubTab === "translator"
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {t("settings.languages_subtab_translator")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={languagesSubTab === "glossary"}
                    data-hibi-lang-subtab="glossary"
                    data-testid="settings-languages-subtab-glossary"
                    onClick={() => setLanguagesSubTab("glossary")}
                    className={`cursor-pointer whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      languagesSubTab === "glossary"
                        ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                        : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                    }`}
                  >
                    {t("glossary.subtab_label")}
                  </button>
                </div>
                {languagesSubTab !== "glossary" ? pageResetButton : null}
              </div>

              {languagesSubTab === "ui" ? (
                <div
                  data-setting-id="languages-ui-i18n"
                  data-setting-highlight={highlightedSettingId === "languages-ui-i18n" ? "true" : undefined}
                >
                  <LanguageEditorPanel onToast={showToast} />
                </div>
              ) : languagesSubTab === "glossary" ? (
                <div
                  data-setting-id="languages-glossary"
                  data-setting-highlight={highlightedSettingId === "languages-glossary" ? "true" : undefined}
                >
                  <GlossaryPanel languages={boot?.languages ?? []} onToast={showToast} />
                </div>
              ) : (
                <div
                  data-setting-id="languages-translator-visible"
                  data-setting-highlight={
                    highlightedSettingId === "languages-translator-visible" ? "true" : undefined
                  }
                  className="space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <PageHeading
                      title={t("ui_settings.idiomas_visiveis")}
                      subtitle={t("ui_settings.escolha_quais_idiomas_aparecem_nos_menus_d")}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        mutate((d) => {
                          d.DisabledLanguages =
                            d.DisabledLanguages.length > 0
                              ? []
                              : sortedLanguages.map((l) => l.id);
                        })
                      }
                    >
                      {draft.DisabledLanguages.length > 0 ? t("ui_settings.marcar_todos") : t("ui_settings.desmarcar_todos")}
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                    {sortedLanguages.map((l) => {
                      const enabled = !draft.DisabledLanguages.includes(l.id);
                      return (
                        <label
                          key={l.id}
                          className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--hibi-text)] hover:bg-white/[0.03]"
                        >
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={(e) => {
                              const chk = e.target.checked;
                              mutate((d) => {
                                if (chk)
                                  d.DisabledLanguages = d.DisabledLanguages.filter(
                                    (x) => x !== l.id
                                  );
                                else if (!d.DisabledLanguages.includes(l.id))
                                  d.DisabledLanguages.push(l.id);
                              });
                            }}
                            className="h-3.5 w-3.5 accent-[var(--hibi-accent)]"
                          />
                          <span className="truncate">{l.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {!isSearching && page === 4 ? (
            <div className="space-y-5">
              <PageHeading
                title={t("settings.tabs.popup")}
                subtitle={t("ui_settings.ajuste_a_capsula_flutuante_ao_selecionar_t")}
                action={pageResetButton}
              />

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)] p-4">
                <div>
                  <div className="text-[13px] font-semibold text-[var(--hibi-text)]">
                    {t("ui_settings.tema_da_interface_hibi")} </div>
                  <div className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">
                    {t("ui_settings.personalize_cozy_dark_oled_grafite_claro_f")} </div>
                </div>
                <Button size="sm" variant="primary" onClick={() => setActiveTab("theme")}>
                  <Palette className="h-3.5 w-3.5" />
                  <span>{t("ui_settings.abrir_estudio")}</span>
                </Button>
              </div>

              <GroupedSection
                title={t("ui_settings.comportamento_do_popup")}
                settingId="popup-behavior"
                highlighted={highlightedSettingId === "popup-behavior"}
              >
                <SelectRow
                  label={t("ui_settings.modo_de_acao_ao_selecionar_com_mouse")}
                  value={String(draft.General.MouseMode)}
                  onChange={(v) => mutate((d) => { d.General.MouseMode = Number(v); })}
                  options={[
                    { value: "0", label: t("ui_settings.mostrar_capsula_de_icones") },
                    { value: "1", label: t("ui_settings.mostrar_traducao_direto") },
                    { value: "2", label: t("ui_settings.mostrar_traducao_e_ler_em_voz_alta") },
                  ]}
                />
                <ToggleRow
                  label={t("ui_settings.ativar_foco_ao_abrir_popup")}
                  checked={draft.Appearance.PopupAutoFocus}
                  onChange={(v) => mutate((d) => { d.Appearance.PopupAutoFocus = v; })}
                />
                <ToggleRow
                  label={t("ui_settings.fixar_popup_ao_arrastar")}
                  checked={draft.Appearance.PopupPinWhenDragging}
                  onChange={(v) => mutate((d) => { d.Appearance.PopupPinWhenDragging = v; })}
                />
                <SelectRow
                  label={t("ui_settings.auto_ocultar_popup")}
                  value={String(getEffectivePopupTimeoutSeconds(draft.Appearance))}
                  onChange={(v) =>
                    mutate((d) => {
                      const nextSec = Number(v);
                      d.Appearance.PopupTimeout = nextSec;
                      d.Appearance.PopupAutoHideEnabled = nextSec > 0;
                    })
                  }
                  options={[0, 3, 5, 10, 15, 20, 30].map((sec) => ({
                    value: String(sec),
                    label: sec === 0 ? t("common.disabled") : t("ui_settings.seconds_value", { count: sec }),
                  }))}
                />
                <div className="flex items-center justify-between px-4 py-3 text-[13px]">
                  <span className="font-medium text-[var(--hibi-text)]">
                    {t("ui_settings.transparencia_do_popup")} </span>
                  <input
                    type="number"
                    min={0}
                    max={90}
                    value={transparencyToPercent(draft.Appearance.Transparency)}
                    onChange={(e) =>
                      mutate((d) => {
                        d.Appearance.Transparency = percentToTransparency(Number(e.target.value) || 0);
                      })
                    }
                    className="h-8 w-20 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs outline-none focus:border-[var(--hibi-accent)]"
                  />
                </div>
              </GroupedSection>

              <div
                data-setting-id="popup-colors"
                data-setting-highlight={highlightedSettingId === "popup-colors" ? "true" : undefined}
                className="grid grid-cols-3 gap-2.5"
              >
                {(
                  [
                    [t("ui_settings.popup_bg_color"), "ColorBack"],
                    [t("ui_settings.popup_text_color"), "ColorText"],
                    [t("ui_settings.popup_border_color"), "ColorFrame"],
                  ] as const
                ).map(([lbl, prop]) => (
                  <label
                    key={prop}
                    className="flex cursor-pointer items-center justify-between rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-3 py-2.5 text-xs font-medium"
                  >
                    <span>{lbl}</span>
                    <input
                      type="color"
                      value={colorrefToHex(draft.Appearance[prop])}
                      onChange={(e) =>
                        mutate((d) => {
                          d.Appearance[prop] = hexToColorref(e.target.value);
                        })
                      }
                      className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
                    />
                  </label>
                ))}
              </div>
            </div>
          ) : null}

          {!isSearching && page === 5 ? (
            <div
              data-setting-id="exceptions-list"
              data-setting-highlight={highlightedSettingId === "exceptions-list" ? "true" : undefined}
            >
              <PopupBlocklistPanel
                exceptions={draft.Exceptions}
                useSmartDetection={draft.General.UseSmartDetection}
                onChangeExceptions={(nextExceptions) =>
                  mutate((d) => {
                    d.Exceptions = nextExceptions;
                  })
                }
                onChangeSmartDetection={(enabled) =>
                  mutate((d) => {
                    d.General.UseSmartDetection = enabled;
                  })
                }
                onOpenRuleEditor={setExEditor}
                onToast={showToast}
                pageResetButton={pageResetButton}
              />
            </div>
          ) : null}

          {!isSearching && page === 6 ? (() => {
            const net = normalizeInternetOptions(draft.Internet);
            const mutateNet = (fn: (n: ReturnType<typeof normalizeInternetOptions>) => void) => {
              mutate((d) => {
                const nextNet = normalizeInternetOptions(d.Internet);
                fn(nextNet);
                d.Internet = nextNet;
              });
            };
            return (
            <div className="space-y-5">
              <PageHeading
                title={t("settings.tabs.network")}
                subtitle={t("ui_settings.timeouts_retry_backoff_exponencial_com_ret")}
                action={pageResetButton}
              />

              <GroupedSection
                title={t("ui_settings.conexao_proxy")}
                settingId="network-proxy"
                highlighted={highlightedSettingId === "network-proxy"}
              >
                <SelectRow
                  label={t("ui_settings.timeout_de_requisicao")}
                  description={t("ui_settings.tempo_maximo_por_tentativa_http_antes_de_c")}
                  value={String(Math.round((net.Timeout || 15000) / 1000))}
                  onChange={(v) => mutateNet((n) => { n.Timeout = Number(v) * 1000; })}
                  options={[5, 10, 15, 20, 30, 45, 60].map((s) => ({
                    value: String(s),
                    label: t("ui_settings.segundos_n", { count: s }),
                  }))}
                />
                <SelectRow
                  label={t("ui_settings.configuracao_de_proxy")}
                  value={String(draft.Proxy.ProxyType)}
                  onChange={(v) => mutate((d) => { d.Proxy.ProxyType = Number(v); })}
                  options={[
                    { value: "0", label: t("ui_settings.usar_proxy_do_sistema") },
                    { value: "1", label: t("ui_settings.sem_proxy") },
                    { value: "2", label: t("ui_settings.configuracao_manual") },
                    { value: "3", label: t("ui_settings.detectar_automaticamente") },
                  ]}
                />
              </GroupedSection>

              {draft.Proxy.ProxyType === 2 ? (
                <div className="grid grid-cols-1 gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4 sm:grid-cols-2">
                  <TextRow
                    label={t("ui_settings.host")}
                    value={draft.Proxy.Host}
                    onChange={(v) => mutate((d) => { d.Proxy.Host = v; })}
                  />
                  <TextRow
                    label={t("ui_settings.porta")}
                    value={String(draft.Proxy.Port || 8080)}
                    onChange={(v) => mutate((d) => { d.Proxy.Port = Number(v) || 0; })}
                  />
                  <TextRow
                    label={t("ui_settings.usuario")}
                    value={draft.Proxy.Username}
                    onChange={(v) => mutate((d) => { d.Proxy.Username = v; })}
                  />
                  <TextRow
                    label={t("ui_settings.senha")}
                    type="password"
                    value={draft.Proxy.Password}
                    onChange={(v) => mutate((d) => { d.Proxy.Password = v; })}
                  />
                </div>
              ) : null}

              <div
                data-setting-id="network-host-timeouts"
                data-setting-highlight={highlightedSettingId === "network-host-timeouts" ? "true" : undefined}
              >
                <HostTimeoutManager
                  rules={net.HostTimeouts}
                  fallbackTimeoutMs={net.Timeout}
                  onChange={(nextRules) =>
                    mutateNet((n) => {
                      n.HostTimeouts = nextRules;
                    })
                  }
                />
              </div>

              <GroupedSection
                title={t("ui_settings.retry_backoff_retry_after_rfc_9110")}
                settingId="network-retry"
                highlighted={highlightedSettingId === "network-retry"}
              >
                <SelectRow
                  label={t("ui_settings.maximo_de_retentativas")}
                  description={t("ui_settings.retenta_automaticamente_erros_transitorios")}
                  value={String(net.MaxRetries)}
                  onChange={(v) => mutateNet((n) => { n.MaxRetries = Number(v); })}
                  options={[
                    { value: "0", label: t("ui_settings.retentativas_0") },
                    { value: "1", label: t("ui_settings.retentativas_1") },
                    { value: "2", label: t("ui_settings.retentativas_2_rec") },
                    { value: "3", label: t("ui_settings.retentativas_n", { count: 3 }) },
                    { value: "4", label: t("ui_settings.retentativas_n", { count: 4 }) },
                    { value: "5", label: t("ui_settings.retentativas_n", { count: 5 }) },
                  ]}
                />
                <SelectRow
                  label={t("ui_settings.backoff_inicial")}
                  description={t("ui_settings.atraso_base_para_calculo_do_backoff_expone")}
                  value={String(net.BaseBackoffMs)}
                  onChange={(v) => mutateNet((n) => { n.BaseBackoffMs = Number(v); })}
                  options={[
                    { value: "250", label: "250 ms" },
                    { value: "500", label: t("ui_settings.ms_500_padrao") },
                    { value: "1000", label: t("ui_settings.segundo_1") },
                    { value: "2000", label: t("ui_settings.segundos_n", { count: 2 }) },
                  ]}
                />
                <SelectRow
                  label={t("ui_settings.backoff_maximo")}
                  description={t("ui_settings.teto_de_espera_entre_tentativas_quando_nao")}
                  value={String(net.MaxBackoffMs)}
                  onChange={(v) => mutateNet((n) => { n.MaxBackoffMs = Number(v); })}
                  options={[
                    { value: "4000", label: t("ui_settings.segundos_n", { count: 4 }) },
                    { value: "8000", label: t("ui_settings.segundos_8_padrao") },
                    { value: "15000", label: t("ui_settings.segundos_n", { count: 15 }) },
                    { value: "30000", label: t("ui_settings.segundos_n", { count: 30 }) },
                  ]}
                />
                <SelectRow
                  label={t("ui_settings.estrategia_de_jitter")}
                  description={t("ui_settings.dispersao_aleatoria_para_evitar_colisoes_s")}
                  value={net.JitterStrategy}
                  onChange={(v) => mutateNet((n) => { n.JitterStrategy = v as JitterStrategy; })}
                  options={[
                    { value: "equal", label: t("ui_settings.jitter_equal") },
                    { value: "full", label: t("ui_settings.jitter_full") },
                    { value: "decorrelated", label: "Decorrelated Jitter (AWS)" },
                  ]}
                />
                <ToggleRow
                  label={t("ui_settings.respeitar_cabecalho_retry_after")}
                  description={t("ui_settings.interpreta_retry_after_segundos_e_http_dat")}
                  checked={net.RespectRetryAfter}
                  onChange={(v) => mutateNet((n) => { n.RespectRetryAfter = v; })}
                />
                {net.RespectRetryAfter ? (
                  <SelectRow
                    label={t("ui_settings.limite_maximo_de_espera_retry_after")}
                    description={t("ui_settings.se_o_provedor_exigir_espera_maior_que_este")}
                    value={String(net.MaxRetryAfterMs)}
                    onChange={(v) => mutateNet((n) => { n.MaxRetryAfterMs = Number(v); })}
                    options={[
                      { value: "5000", label: t("ui_settings.segundos_n", { count: 5 }) },
                      { value: "15000", label: t("ui_settings.segundos_15_padrao") },
                      { value: "30000", label: t("ui_settings.segundos_n", { count: 30 }) },
                      { value: "60000", label: t("ui_settings.segundos_n", { count: 60 }) },
                    ]}
                  />
                ) : null}
                <ToggleRow
                  label={t("ui_settings.circuit_breaker_automatico_por_provedor")}
                  description={t("ui_settings.isola_temporariamente_provedores_com_falha")}
                  checked={net.CircuitBreakerEnabled}
                  onChange={(v) => mutateNet((n) => { n.CircuitBreakerEnabled = v; })}
                />
              </GroupedSection>

              <div
                data-setting-id="network-health"
                data-setting-highlight={highlightedSettingId === "network-health" ? "true" : undefined}
                className="space-y-5"
              >
                <GroupedSection title={t("ui_settings.monitoramento_automatico")}>
                  <ToggleRow
                    label={t("ui_settings.health_check_em_segundo_plano")}
                    description={t("ui_settings.verifica_periodicamente_a_disponibilidade_")}
                    checked={net.HealthCheckEnabled}
                    onChange={(v) => mutateNet((n) => { n.HealthCheckEnabled = v; })}
                  />
                  {net.HealthCheckEnabled ? (
                    <SelectRow
                      label={t("ui_settings.intervalo_do_health_check")}
                      value={String(net.HealthCheckIntervalSec)}
                      onChange={(v) =>
                        mutateNet((n) => {
                          n.HealthCheckIntervalSec = Number(v) as HealthCheckIntervalSec;
                        })
                      }
                      options={[
                        { value: "0", label: t("ui_settings.somente_sob_demanda") },
                        { value: "60", label: t("ui_settings.a_cada_1_minuto") },
                        { value: "120", label: t("ui_settings.a_cada_2_minutos_padrao") },
                        { value: "300", label: t("ui_settings.a_cada_5_minutos") },
                      ]}
                    />
                  ) : null}
                </GroupedSection>

                <HealthCheckPanel />
              </div>

              {(() => {
                const secretCopy = describeSecretStorageBackend(boot?.secret_storage, t);
                return (
                  <div
                    data-testid="secret-storage-notice"
                    className="flex items-start gap-2.5 rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]/70 px-3.5 py-2.5 text-[11px] text-[var(--hibi-text-muted)]"
                  >
                    <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                    <div className="space-y-0.5">
                      <p className="text-[var(--hibi-text)]">{secretCopy.description}</p>
                      {secretCopy.unreadableWarning ? (
                        <p className="text-amber-500">{secretCopy.unreadableWarning}</p>
                      ) : null}
                    </div>
                  </div>
                );
              })()}
            </div>
            );
          })() : null}

          {!isSearching && page === 7 ? (
            <div className="space-y-5">
              <PageHeading
                title={t("settings.tabs.advanced")}
                subtitle={t("ui_settings.ajustes_finos_de_area_de_transferencia_ocr")}
                action={pageResetButton}
              />
              <GroupedSection
                settingId="advanced-behavior"
                highlighted={highlightedSettingId === "advanced-behavior"}
              >
                <SelectRow
                  label={t("ui_settings.acao_de_copia_de_selecao")}
                  value={String(draft.Advanced.CopyAction)}
                  onChange={(v) => mutate((d) => { d.Advanced.CopyAction = Number(v); })}
                  options={[
                    { value: "0", label: "Ctrl + C" },
                    { value: "1", label: "Ctrl + Insert" },
                  ]}
                />
                <SelectRow
                  label={t("ui_settings.navegador_padrao")}
                  value={draft.Advanced.DefaultBrowserId || "default"}
                  onChange={(v) => mutate((d) => { d.Advanced.DefaultBrowserId = v; })}
                  options={[
                    { value: "default", label: t("ui_settings.padrao_do_sistema") },
                    { value: "chrome", label: "Google Chrome" },
                    { value: "firefox", label: "Mozilla Firefox" },
                    { value: "edge", label: "Microsoft Edge" },
                  ]}
                />
                <SelectRow
                  label={t("ui_settings.dominio_preferido")}
                  value={draft.Advanced.PreferredDomain || "com"}
                  onChange={(v) => mutate((d) => { d.Advanced.PreferredDomain = v; })}
                  options={["com", "com.br", "cn", "de", "fr", "es", "ru", "co.jp", "co.uk"].map((d) => ({
                    value: d,
                    label: d,
                  }))}
                />
                <ToggleRow
                  label={t("ui_settings.remover_quebras_de_linha_ao_traduzir")}
                  checked={draft.Advanced.RemoveLineBreaks}
                  onChange={(v) => mutate((d) => { d.Advanced.RemoveLineBreaks = v; })}
                />
                <ToggleRow
                  label={t("ui_settings.ouvir_mais_devagar_ao_repetir_audio")}
                  checked={draft.Advanced.EnableSlowerListening}
                  onChange={(v) => mutate((d) => { d.Advanced.EnableSlowerListening = v; })}
                />
                <ToggleRow
                  label={t("ui_settings.modo_mouse_apenas_com_ctrl_pressionado")}
                  checked={draft.Advanced.EnableMouseModeOnCtrl}
                  onChange={(v) => mutate((d) => { d.Advanced.EnableMouseModeOnCtrl = v; })}
                />
                <ToggleRow
                  label={t("ui_settings.clique_simples_na_bandeja_alterna_modo_mou")}
                  checked={draft.Advanced.SwitchMouseModeOnTrayClick}
                  onChange={(v) => mutate((d) => { d.Advanced.SwitchMouseModeOnTrayClick = v; })}
                />
              </GroupedSection>
              <div
                data-setting-id="advanced-encrypted-backup"
                data-setting-highlight={
                  highlightedSettingId === "advanced-encrypted-backup" ? "true" : undefined
                }
              >
                <EncryptedBackupCard
                  onToast={showToast}
                  onOptionsRestored={() => {
                    const fresh = useHibiStore.getState().options;
                    if (fresh) {
                      setDraft(JSON.parse(JSON.stringify(fresh)));
                      setDirty(false);
                    }
                  }}
                />
              </div>
              <div
                data-setting-id="advanced-translation-cache"
                data-setting-highlight={
                  highlightedSettingId === "advanced-translation-cache" ? "true" : undefined
                }
              >
                <TranslationCacheCard
                  languages={boot?.languages ?? []}
                  services={orderedTranslators}
                  onToast={showToast}
                />
              </div>
              <CrossPlatformEnginesCard />
              <div
                data-setting-id="advanced-ocr-offline"
                data-setting-highlight={highlightedSettingId === "advanced-ocr-offline" ? "true" : undefined}
              >
                <OfflineOcrModelsCard
                  requirePinnedSha256={Boolean(draft.Ocr.RequirePinnedSha256)}
                  onRequirePinnedSha256Change={persistOcrRequirePinnedSha256}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)] p-4">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-[var(--hibi-text)]">
                    {t("ui_settings.reconhecimento_de_imagem_ocr_offline_ou_ia")} </div>
                  <p className="text-[11px] text-[var(--hibi-text-muted)]">
                    {t("ui_settings.usa_o_ocr_nativo_do_sistema_windows_winrt_")} </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setPage(2)}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{t("ui_settings.gerenciar_em_servicos")}</span>
                </Button>
              </div>
            </div>
          ) : null}

          {!isSearching && page === 8 ? (
            <div
              data-setting-id="updates-section"
              data-setting-highlight={highlightedSettingId === "updates-section" ? "true" : undefined}
              className="space-y-4"
            >
              <div className="flex flex-wrap items-center justify-end">
                {pageResetButton}
              </div>
              <UpdateSettingsSection
                draftUpdate={draft.Update}
                licenseText={boot?.license_text || "Hibi Desktop Companion"}
                onChangeUpdate={(fn) => mutate((d) => fn(d.Update))}
              />
            </div>
          ) : null}
        </div>
      </div>

      {/* Floating Unsaved Changes / Dialog Bar — stays strictly below ModalDialog (z-[9500]) */}
      {dirty || onClose ? (
        <div
          id="hibi-settings-dirty-bar"
          aria-hidden={Boolean(editingHk || exEditor || resetConfirmPage !== null)}
          className={`pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-4 sm:start-16 md:start-[calc(236px+4rem)] xl:start-[calc(260px+4rem)] transition-opacity ${
            editingHk || exEditor || resetConfirmPage !== null ? "opacity-30" : ""
          }`}
        >
          <div className="pointer-events-auto hibi-glass-elevated flex flex-wrap items-center gap-3 rounded-2xl px-4 py-2.5">
            {hotkeysSaveValidation && !hotkeysSaveValidation.ok ? (
              <span
                data-testid="settings-save-blocked-notice"
                className="flex items-center gap-2 text-xs font-medium text-[var(--hibi-danger)]"
              >
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                <span>{t("settings.hotkey_save_blocked")}</span>
              </span>
            ) : dirty ? (
              <span className="flex items-center gap-2 text-xs font-medium text-[var(--hibi-text)]">
                <span className="h-2 w-2 rounded-full bg-[var(--hibi-accent-text)]" />
                {t("settings.unsaved_changes")}
              </span>
            ) : null}

            <div className="flex items-center gap-2">
              {hotkeysSaveValidation && !hotkeysSaveValidation.ok ? (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="settings-save-jump-conflict"
                  onClick={jumpToFirstHotkeyConflict}
                >
                  <span>{t("settings.hotkey_jump")}</span>
                </Button>
              ) : null}

              {dirty ? (
                <Button size="sm" variant="ghost" onClick={discardChanges}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t("settings.discard")}</span>
                </Button>
              ) : null}

              {onClose ? (
                <Button size="sm" variant="ghost" onClick={onClose}>
                  {t("common.cancel")}
                </Button>
              ) : null}

              <Button
                id="ctrl-1049"
                size="sm"
                variant="primary"
                disabled={!dirty || Boolean(hotkeysSaveValidation && !hotkeysSaveValidation.ok)}
                title={
                  hotkeysSaveValidation && !hotkeysSaveValidation.ok
                    ? hotkeysSaveValidation.summaryMessage ?? t("settings.hotkey_save_blocked")
                    : undefined
                }
                onClick={() => void applyChanges()}
              >
                {hotkeysSaveValidation && !hotkeysSaveValidation.ok ? (
                  <Lock className="h-3.5 w-3.5" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                <span>{t("settings.save")}</span>
              </Button>

              {onClose ? (
                <Button
                  id="ctrl-1"
                  size="sm"
                  variant="secondary"
                  disabled={dirty && Boolean(hotkeysSaveValidation && !hotkeysSaveValidation.ok)}
                  onClick={async () => {
                    if (dirty) {
                      const ok = await applyChanges();
                      if (!ok) return;
                    }
                    onClose();
                  }}
                >
                  OK
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* Hotkey Recorder Modal */}
      <ModalDialog
        open={Boolean(editingHk)}
        onOpenChange={(v) => {
          if (!v) {
            warningAcknowledgedRef.current = false;
            setWarningAcknowledged(false);
            setBlockedAttemptCount(0);
            setEditingHk(null);
          }
        }}
        title={editingHk?.label ?? t("ui_settings.record_hotkey")}
      >
        <div className="space-y-3.5">
          <p className="text-xs leading-relaxed text-[var(--hibi-text-muted)]">
            {t("ui_settings.pressione_a_combinacao_de_teclas_desejada_")} </p>
          <input
            ref={recInputRef}
            readOnly
            autoFocus
            value={recDisplay}
            data-testid="hotkey-recorder-input"
            title={t("ui_settings.codigo_interno_do_atalho", { recCode: recCode })}
            aria-label={t("ui_settings.campo_de_gravacao_de_atalho")}
            aria-invalid={!modalHotkeyGate.canCommit}
            className={`qt-edit h-11 w-full rounded-xl border bg-[var(--hibi-input-bg)] px-3 text-center font-mono text-sm font-semibold text-[var(--hibi-text)] outline-none transition-colors ${
              modalHotkeyGate.hasHardBlock
                ? "border-[var(--hibi-danger)]"
                : modalHotkeyGate.hasSoftWarning
                  ? "border-[var(--hibi-warning)]"
                  : recCode !== 0
                    ? "border-[var(--hibi-success)]/70"
                    : "border-[var(--hibi-accent)]"
            }`}
          />

          {editingHk && recCode !== 0 && modalHotkeyIssues.length === 0 ? (
            <div
              data-testid="hotkey-modal-ready"
              className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--hibi-success)]"
            >
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>{t("settings.hotkey_ready")}</span>
            </div>
          ) : null}

          {editingHk && modalHotkeyIssues.length > 0 ? (
            <HotkeyConflictModalNotice
              issues={modalHotkeyIssues}
              gate={modalHotkeyGate}
              currentAssignedCode={Number(draft.HotKeys[editingHk.field] || 0)}
              suggestions={modalHotkeySuggestions}
              warningAcknowledged={warningAcknowledged}
              blockedAttemptCount={blockedAttemptCount}
              onToggleWarningAcknowledge={setWarningAck}
              onReplace={() => {
                const { field, label } = editingHk;
                const code = recValidRef.current;
                const { clearedFields } = resolveHotkeyByReplace(draft.HotKeys, field, code);
                mutate((d) => {
                  d.HotKeys = resolveHotkeyByReplace(d.HotKeys, field, code).next;
                });
                const clearedNames = clearedFields.map((f) => hotkeyLabelMap[f] || f).join(", ");
                showToast(
                  t("ui_settings.atalho_atribuido_a", { label }),
                  clearedNames ? t("ui_settings.removido_de", { names: clearedNames }) : undefined,
                  "success"
                );
                warningAcknowledgedRef.current = false;
                setWarningAcknowledged(false);
                setBlockedAttemptCount(0);
                setEditingHk(null);
              }}
              onSwap={(conflictingField) => {
                const { field, label } = editingHk;
                const code = recValidRef.current;
                mutate((d) => {
                  d.HotKeys = resolveHotkeyBySwap(d.HotKeys, field, conflictingField, code);
                });
                showToast(
                  t("ui_settings.atalhos_trocados_com_sucesso"),
                  `"${label}" ↔ "${hotkeyLabelMap[conflictingField] || conflictingField}"`,
                  "success"
                );
                warningAcknowledgedRef.current = false;
                setWarningAcknowledged(false);
                setBlockedAttemptCount(0);
                setEditingHk(null);
              }}
              onApplySuggestion={(code, display) => {
                recValidRef.current = code;
                recValidDispRef.current = display;
                lastPressRef.current = null;
                lastModTapRef.current = null;
                warningAcknowledgedRef.current = false;
                setWarningAcknowledged(false);
                setBlockedAttemptCount(0);
                setRecCode(code);
                setRecDisplay(display);
                recInputRef.current?.focus();
              }}
            />
          ) : null}

          <div className="flex items-center justify-between pt-1">
            <Button
              size="sm"
              variant="secondary"
              data-testid="hotkey-clear-btn"
              onClick={() => {
                recValidRef.current = 0;
                recValidDispRef.current = "None";
                lastPressRef.current = null;
                lastModTapRef.current = null;
                warningAcknowledgedRef.current = false;
                setWarningAcknowledged(false);
                setBlockedAttemptCount(0);
                setRecCode(0);
                setRecDisplay("None");
                recInputRef.current?.focus();
              }}
            >
              {t("common.clear")}
            </Button>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditingHk(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                className="default-btn"
                data-testid="hotkey-confirm-btn"
                disabled={!modalHotkeyGate.canCommit}
                title={!modalHotkeyGate.canCommit ? t("settings.hotkey_blocked_title") : undefined}
                onClick={commitHotkey}
              >
                {!modalHotkeyGate.canCommit ? <Lock className="h-3.5 w-3.5" /> : null}
                <span>{t("common.confirm")}</span>
              </Button>
            </div>
          </div>
        </div>
      </ModalDialog>

      {/* Per-Page Reset Confirmation Modal */}
      <ModalDialog
        open={resetConfirmPage !== null}
        onOpenChange={(v) => {
          if (!v) setResetConfirmPage(null);
        }}
        title={t("settings.reset_page_confirm_title")}
      >
        {resetConfirmPage !== null ? (() => {
          const meta = getSettingsPageResetMeta(resetConfirmPage, t);
          const count = countPageDiffsFromDefaults(draft, resetConfirmPage, {
            uiDirectionPreference: directionPreference,
          });
          return (
            <div data-testid="reset-page-dialog" className="space-y-3.5 text-xs">
              <p className="leading-relaxed text-[var(--hibi-text)]">
                {meta.summary}
              </p>
              <div className="rounded-xl border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-3 py-2.5 text-[11.5px] leading-relaxed text-[var(--hibi-text-muted)]">
                <div className="font-semibold tabular-nums text-[var(--hibi-text)]">
                  {count} {count === 1 ? t("ui_settings.configuracao_modificada_nesta_pagina") : t("ui_settings.configuracoes_modificadas_nesta_pagina")}
                </div>
                <div className="mt-1">{meta.preservesNote}</div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <Button size="sm" variant="ghost" onClick={() => setResetConfirmPage(null)}>
                  {t("common.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  data-testid="reset-page-confirm-btn"
                  onClick={handleConfirmPageReset}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t("settings.reset_page")}</span>
                </Button>
              </div>
            </div>
          );
        })() : null}
      </ModalDialog>

      {/* Exception Editor Modal */}
      <ModalDialog
        open={Boolean(exEditor)}
        onOpenChange={(v) => {
          if (!v) setExEditor(null);
        }}
        title={exEditor && exEditor.idx >= 0 ? t("ui_settings.editar_excecao") : t("ui_settings.adicionar_excecao")}
      >
        {exEditor ? (
          <div className="space-y-3">
            <TextRow
              label={t("ui_settings.executavel_ex_mstsc_exe")}
              value={exEditor.prog}
              onChange={(v) => setExEditor({ ...exEditor, prog: v })}
            />
            <TextRow
              label={t("ui_settings.classe_da_janela_ex_consolewindowclass")}
              value={exEditor.cls}
              onChange={(v) => setExEditor({ ...exEditor, cls: v })}
            />
            <div className="flex items-center justify-between pt-1">
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  const info = await invoke<WindowInspectInfo>("inspect_window_at_cursor").catch(
                    () => null
                  );
                  if (info) {
                    setExEditor({ ...exEditor, prog: info.executable, cls: info.class_name });
                  }
                }}
              >
                <Crosshair className="h-3.5 w-3.5" />
                <span>{t("ui_settings.inspecionar_cursor")}</span>
              </Button>
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setExEditor(null)}>
                  {t("common.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    mutate((d) => {
                      const arr = d.Exceptions.DisabledMode
                        ? d.Exceptions.Disabled
                        : d.Exceptions.Enabled;
                      if (exEditor.idx >= 0) arr[exEditor.idx] = [exEditor.prog, exEditor.cls];
                      else arr.push([exEditor.prog, exEditor.cls]);
                    });
                    setExEditor(null);
                  }}
                >
                  {t("common.save")}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </ModalDialog>
    </div>
  );
}

function PageHeading({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--hibi-text)]">
          {title}
        </h1>
        {subtitle ? (
          <p className="mt-0.5 text-xs text-[var(--hibi-text-muted)]">{subtitle}</p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

function GroupedSection({
  title,
  settingId,
  highlighted,
  children,
}: {
  title?: string;
  settingId?: string;
  highlighted?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section
      data-setting-id={settingId}
      data-setting-highlight={highlighted ? "true" : undefined}
      className="space-y-2"
    >
      {title ? (
        <h2 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--hibi-accent-text)]">
          {title}
        </h2>
      ) : null}
      <div className="divide-y divide-[var(--hibi-border)] overflow-hidden rounded-2xl border border-[var(--hibi-border)] bg-[var(--hibi-surface)]">
        {children}
      </div>
    </section>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex min-h-[46px] cursor-pointer items-center justify-between gap-4 px-4 py-2.5 text-[13px] transition-colors hover:bg-white/[0.02]">
      <span className="min-w-0">
        <span className="block font-medium text-[var(--hibi-text)]">{label}</span>
        {description ? (
          <span className="mt-0.5 block text-[11px] leading-snug text-[var(--hibi-text-muted)]">
            {description}
          </span>
        ) : null}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function SelectRow({
  label,
  description,
  value,
  onChange,
  options,
}: {
  label: string;
  description?: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="flex min-h-[46px] flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[13px]">
      <div className="min-w-0 flex-1">
        <span className="block font-medium text-[var(--hibi-text)]">{label}</span>
        {description ? (
          <span className="mt-0.5 block text-[11px] leading-snug text-[var(--hibi-text-muted)]">
            {description}
          </span>
        ) : null}
      </div>
      <Select
        value={value}
        onValueChange={onChange}
        options={options}
        aria-label={label}
        className="min-w-[200px]"
      />
    </div>
  );
}

function TextRow({
  label,
  value,
  onChange,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
}) {
  return (
    <label className="block space-y-1.5 text-xs">
      <span className="font-medium text-[var(--hibi-text-muted)]">{label}</span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-full rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] px-2.5 text-xs text-[var(--hibi-text)] outline-none focus:border-[var(--hibi-accent)]"
      />
    </label>
  );
}
