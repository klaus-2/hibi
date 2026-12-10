import { DEFAULT_INTERNET_OPTIONS, normalizeInternetOptions } from "@/lib/resilience/resilienceConfig";
import { DEFAULT_SINGLE_WORD_AUTO_LOOKUP, normalizeDictionaryOptions } from "@/lib/singleWordLookup";
import { DEFAULT_UPDATE_OPTIONS, normalizeUpdateOptions } from "@/lib/githubUpdater";
import { normalizeCustomDictionary, normalizeSpellcheckProvider } from "@/lib/spellcheck";
import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";
import type {
  AdvancedOptions,
  AppearanceOptions,
  ExceptionsOptions,
  HotKeysOptions,
  Options,
  ProxyOptions,
} from "@/types/hibi";

export type SettingsPageId = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface SettingsPageResetDescriptor {
  page: SettingsPageId;
  title: string;
  summary: string;
  preservesNote: string;
}

export const SETTINGS_PAGE_RESET_META: Record<SettingsPageId, SettingsPageResetDescriptor> = {
  0: {
    page: 0,
    title: "Geral & Inicialização",
    summary:
      "Restaura inicialização, bandeja, instância única, auto-detecção, corretor ortográfico, histórico e auto-lookup de 1 palavra.",
    preservesNote: "Seus atalhos, chaves de IA, proxy, idiomas ocultos e exceções permanecem intactos.",
  },
  1: {
    page: 1,
    title: "Atalhos Globais",
    summary:
      "Restaura os 17 atalhos globais do Hibi (Double Ctrl, Ctrl+Q, Ctrl+Shift+Q, Ctrl+E) e reativa o sistema de atalhos.",
    preservesNote: "Demais páginas de configurações não serão alteradas.",
  },
  2: {
    page: 2,
    title: "Serviços & Tradutores",
    summary:
      "Restaura a ordem padrão dos tradutores e dicionários nativos e reabilita serviços desativados.",
    preservesNote: "Suas chaves de API e serviços de IA BYOK configurados são preservados com segurança.",
  },
  3: {
    page: 3,
    title: "Idiomas & i18n",
    summary:
      "Torna todos os idiomas visíveis novamente no tradutor e restaura a direção da interface para Automático.",
    preservesNote: "Seus arquivos TOML personalizados de idioma permanecem intactos.",
  },
  4: {
    page: 4,
    title: "Popup & Modo Mouse",
    summary:
      "Restaura o modo mouse, foco automático, fixação ao arrastar, tempo de auto-ocultar, transparência e cores do popup.",
    preservesNote: "Seu tema principal do Estúdio de Aparência não será alterado.",
  },
  5: {
    page: 5,
    title: "Exceções por Aplicativo",
    summary:
      "Restaura a lista padrão de classes/executáveis ignorados, modo Desabilitado e detecção inteligente.",
    preservesNote: "Demais páginas de configurações não serão alteradas.",
  },
  6: {
    page: 6,
    title: "Rede, Resiliência & Proxy",
    summary:
      "Restaura timeout global, regras por host, retry/backoff exponencial, Retry-After, circuit breaker, health-check e proxy do sistema.",
    preservesNote: "Chaves de API de provedores IA não serão removidas.",
  },
  7: {
    page: 7,
    title: "Avançado & Bandeja",
    summary:
      "Restaura ação de cópia, navegador padrão, domínio preferido (.com), quebra de linha, áudio lento e comportamento da bandeja.",
    preservesNote: "Demais páginas de configurações não serão alteradas.",
  },
  8: {
    page: 8,
    title: "Atualizações",
    summary:
      "Restaura verificação automática, intervalo de checagem (1h), download/reinício automático e repositório oficial do GitHub.",
    preservesNote: "O histórico de versão já visualizada permanece preservado.",
  },
};

export function getSettingsPageResetMeta(
  page: SettingsPageId,
  t: ActiveTranslatorFn = translateNow
): SettingsPageResetDescriptor {
  const fb = SETTINGS_PAGE_RESET_META[page];
  switch (page) {
    case 0:
      return {
        page,
        title: t("ui_settings_reset.page_0_title", undefined, fb.title),
        summary: t("ui_settings_reset.page_0_summary", undefined, fb.summary),
        preservesNote: t("ui_settings_reset.page_0_preserves", undefined, fb.preservesNote),
      };
    case 1:
      return {
        page,
        title: t("ui_settings_reset.page_1_title", undefined, fb.title),
        summary: t("ui_settings_reset.page_1_summary", undefined, fb.summary),
        preservesNote: t("ui_settings_reset.preserves_other_pages", undefined, fb.preservesNote),
      };
    case 2:
      return {
        page,
        title: t("ui_settings_reset.page_2_title", undefined, fb.title),
        summary: t("ui_settings_reset.page_2_summary", undefined, fb.summary),
        preservesNote: t("ui_settings_reset.page_2_preserves", undefined, fb.preservesNote),
      };
    case 3:
      return {
        page,
        title: t("ui_settings_reset.page_3_title", undefined, fb.title),
        summary: t("ui_settings_reset.page_3_summary", undefined, fb.summary),
        preservesNote: t("ui_settings_reset.page_3_preserves", undefined, fb.preservesNote),
      };
    case 4:
      return {
        page,
        title: t("ui_settings_reset.page_4_title", undefined, fb.title),
        summary: t("ui_settings_reset.page_4_summary", undefined, fb.summary),
        preservesNote: t("ui_settings_reset.page_4_preserves", undefined, fb.preservesNote),
      };
    case 5:
      return {
        page,
        title: t("ui_settings_reset.page_5_title", undefined, fb.title),
        summary: t("ui_settings_reset.page_5_summary", undefined, fb.summary),
        preservesNote: t("ui_settings_reset.preserves_other_pages", undefined, fb.preservesNote),
      };
    case 6:
      return {
        page,
        title: t("ui_settings_reset.page_6_title", undefined, fb.title),
        summary: t("ui_settings_reset.page_6_summary", undefined, fb.summary),
        preservesNote: t("ui_settings_reset.page_6_preserves", undefined, fb.preservesNote),
      };
    case 7:
      return {
        page,
        title: t("ui_settings_reset.page_7_title", undefined, fb.title),
        summary: t("ui_settings_reset.page_7_summary", undefined, fb.summary),
        preservesNote: t("ui_settings_reset.preserves_other_pages", undefined, fb.preservesNote),
      };
    case 8:
      return {
        page,
        title: t("ui_settings_reset.page_8_title", undefined, fb.title),
        summary: t("ui_settings_reset.page_8_summary", undefined, fb.summary),
        preservesNote: t("ui_settings_reset.page_8_preserves", undefined, fb.preservesNote),
      };
  }
}

export const DEFAULT_HOTKEYS_OPTIONS: HotKeysOptions = {
  EnableHotKeys: true,
  HotKeyListenText: 581, // Ctrl + E
  HotKeyTranslateClipboardInMainWindow: 0,
  HotKeyReplaceSelection: 0,
  HotKeyHistory: 0,
  HotKeySwitchMouseMode: 0,
  HotKeyTextRecognition: 0,
  HotKeyDictionaryClipboard: 0,
  HotKeySpeechInput: 0,
  HotKeyConvertTextLayout: 0,
  HotKeyCopyTranslation: 0,
  HotKeyTranslateClipboardInPopupWindow: 0,
  HotKeyDictionary: 1617, // Ctrl + Shift + Q
  HotKeyListenTranslation: 0,
  HotKeyTranslateClipboard: 0,
  HotKeyKeyboard: 0,
  HotKeyPopupWindow: 593, // Ctrl + Q
  HotKeyPopupWindowReverse: 849, // Ctrl + Alt + Q
  HotKeyMainWindow: 33472, // Double Ctrl
};

export const DEFAULT_APPEARANCE_OPTIONS: AppearanceOptions = {
  EnableWindowStyle: true,
  PopupAutoSize: true,
  ColorFrame: 8023133,
  PopupPinWhenDragging: true,
  PopupWindowFrameThickness: 2,
  Transparency: 217,
  PopupIcons: 30,
  ColorText: 0,
  PopupAutoFocus: false,
  ThemeName: "Flat Dark",
  PopupAutoPos: true,
  PopupTimeout: 0,
  PopupAutoHideEnabled: false,
  ColorBack: 15790320,
};

export const DEFAULT_EXCEPTIONS_OPTIONS: ExceptionsOptions = {
  Disabled: [
    ["", "SysListView32"],
    ["", "SysTreeView32"],
    ["", "ListBox"],
    ["", "ScrollBar"],
    ["", "ComboBox"],
    ["", "msctls_hotkey32"],
    ["", "ConsoleWindowClass"],
    ["mstsc.exe", ""],
  ],
  Enabled: [],
  DisabledMode: true,
};

export const DEFAULT_PROXY_OPTIONS: ProxyOptions = {
  Password: "",
  Scheme: 0,
  Host: "",
  ProxyType: 0,
  Username: "",
  Port: 0,
};

export const DEFAULT_ADVANCED_OPTIONS: AdvancedOptions = {
  EnableSlowerListening: true,
  OcrApiKey: "",
  LayoutIndicator: 0,
  EnableGuiTranslation: false,
  CopyAction: 0,
  SwitchMouseModeOnTrayClick: false,
  DefaultBrowserId: "",
  EnableMouseModeOnCtrl: false,
  RemoveLineBreaks: false,
  PreferredDomain: "com",
};

export const DEFAULT_SERVICES_ORDER: number[] = [1, 5, 30, 31, 28, 11, 12, 13, 26];
export const DEFAULT_DICTIONARIES_ORDER: number[] = [14, 19, 29, 22, 10, 24, 17, 18, 20, 25, 26];

export const DEFAULT_GENERAL_PAGE0 = {
  StartWithWindows: false,
  MainWindowStartupAction: 0,
  MainWindowShowOnLoad: true,
  MinimizeToTrayOnMinimize: false,
  MinimizeToTrayOnClose: true,
  SingleInstanceFocusWindow: true,
  SingleInstanceForwardArgs: true,
  SingleInstanceNotifyOnFocus: true,
  InstantTranslation: false,
  SpellChecking: true,
  SpellCheckProvider: "system" as const,
  SpellCheckDictionary: [] as string[],
  EnableHistory: true,
  ClearHistoryOnExit: false,
  ExpandHistoryItems: false,
};

export const DEFAULT_AUTODETECTION_PAGE0 = {
  LanguageFirst: 44,
  LanguageSecond: 17,
  LanguageSpeechRecognition: 44,
};

function deepCloneOptions(options: Options): Options {
  return JSON.parse(JSON.stringify(options)) as Options;
}

/**
 * Returns a new Options object with ONLY the fields belonging to `page` reset to factory defaults.
 * Preserves all unrelated pages and sensitive BYOK credentials.
 */
export function resetSettingsPageOptions(current: Options, page: SettingsPageId): Options {
  const next = deepCloneOptions(current);

  switch (page) {
    case 0: {
      next.General = {
        ...next.General,
        ...DEFAULT_GENERAL_PAGE0,
        SpellCheckDictionary: [],
      };
      next.AutoDetection = { ...DEFAULT_AUTODETECTION_PAGE0 };
      const curDict = normalizeDictionaryOptions(next.Dictionary);
      next.Dictionary = {
        ...curDict,
        AutoLookup: { ...DEFAULT_SINGLE_WORD_AUTO_LOOKUP },
      };
      break;
    }
    case 1: {
      next.HotKeys = { ...DEFAULT_HOTKEYS_OPTIONS };
      break;
    }
    case 2: {
      next.ServicesOrder = [...DEFAULT_SERVICES_ORDER];
      next.DictionariesOrder = [...DEFAULT_DICTIONARIES_ORDER];
      next.DisabledServices = [];
      next.DisabledDictionaries = [];
      next.General = {
        ...next.General,
        ActiveServices: [1],
        ActiveDictionaryServices: [14],
      };
      break;
    }
    case 3: {
      next.DisabledLanguages = [];
      break;
    }
    case 4: {
      next.General = {
        ...next.General,
        MouseMode: 0,
      };
      next.Appearance = {
        ...DEFAULT_APPEARANCE_OPTIONS,
        ThemeName: next.Appearance.ThemeName || DEFAULT_APPEARANCE_OPTIONS.ThemeName,
      };
      break;
    }
    case 5: {
      next.Exceptions = {
        Disabled: DEFAULT_EXCEPTIONS_OPTIONS.Disabled.map(([p, c]) => [p, c]),
        Enabled: [],
        DisabledMode: true,
        BlockCtrlCC: true,
        BlockMouseSelection: true,
      };
      next.General = {
        ...next.General,
        UseSmartDetection: true,
      };
      break;
    }
    case 6: {
      next.Internet = {
        ...DEFAULT_INTERNET_OPTIONS,
        HostTimeouts: [],
      };
      next.Proxy = { ...DEFAULT_PROXY_OPTIONS };
      break;
    }
    case 7: {
      next.Advanced = {
        ...DEFAULT_ADVANCED_OPTIONS,
        OcrApiKey: next.Advanced.OcrApiKey,
      };
      next.Ocr = {
        ...next.Ocr,
        RequirePinnedSha256: false,
      };
      break;
    }
    case 8: {
      next.Update = {
        ...DEFAULT_UPDATE_OPTIONS,
        LastSeenVersion: next.Update.LastSeenVersion || DEFAULT_UPDATE_OPTIONS.LastSeenVersion,
        LastCheckedAt: next.Update.LastCheckedAt || "",
      };
      break;
    }
  }

  return next;
}

/**
 * Counts how many settings on `page` currently differ from factory defaults so the UI can
 * show an accurate reset affordance and avoid no-op resets.
 */
export function countPageDiffsFromDefaults(
  current: Options,
  page: SettingsPageId,
  extra?: { uiDirectionPreference?: "auto" | "ltr" | "rtl" }
): number {
  let diffs = 0;

  switch (page) {
    case 0: {
      const g = current.General;
      if (g.StartWithWindows !== DEFAULT_GENERAL_PAGE0.StartWithWindows) diffs++;
      if (g.MainWindowStartupAction !== DEFAULT_GENERAL_PAGE0.MainWindowStartupAction) diffs++;
      if (g.MinimizeToTrayOnMinimize !== DEFAULT_GENERAL_PAGE0.MinimizeToTrayOnMinimize) diffs++;
      if (g.MinimizeToTrayOnClose !== DEFAULT_GENERAL_PAGE0.MinimizeToTrayOnClose) diffs++;
      if ((g.SingleInstanceFocusWindow !== false) !== DEFAULT_GENERAL_PAGE0.SingleInstanceFocusWindow) diffs++;
      if ((g.SingleInstanceForwardArgs !== false) !== DEFAULT_GENERAL_PAGE0.SingleInstanceForwardArgs) diffs++;
      if ((g.SingleInstanceNotifyOnFocus !== false) !== DEFAULT_GENERAL_PAGE0.SingleInstanceNotifyOnFocus) diffs++;
      if (g.InstantTranslation !== DEFAULT_GENERAL_PAGE0.InstantTranslation) diffs++;
      if (g.SpellChecking !== DEFAULT_GENERAL_PAGE0.SpellChecking) diffs++;
      if (normalizeSpellcheckProvider(g.SpellCheckProvider) !== DEFAULT_GENERAL_PAGE0.SpellCheckProvider) diffs++;
      if (normalizeCustomDictionary(g.SpellCheckDictionary).length > 0) diffs++;
      if (g.EnableHistory !== DEFAULT_GENERAL_PAGE0.EnableHistory) diffs++;
      if (g.ClearHistoryOnExit !== DEFAULT_GENERAL_PAGE0.ClearHistoryOnExit) diffs++;
      if (g.ExpandHistoryItems !== DEFAULT_GENERAL_PAGE0.ExpandHistoryItems) diffs++;
      if (current.AutoDetection.LanguageFirst !== DEFAULT_AUTODETECTION_PAGE0.LanguageFirst) diffs++;
      if (current.AutoDetection.LanguageSecond !== DEFAULT_AUTODETECTION_PAGE0.LanguageSecond) diffs++;
      if (
        current.AutoDetection.LanguageSpeechRecognition !==
        DEFAULT_AUTODETECTION_PAGE0.LanguageSpeechRecognition
      ) {
        diffs++;
      }
      const auto = normalizeDictionaryOptions(current.Dictionary).AutoLookup;
      if (JSON.stringify(auto) !== JSON.stringify(DEFAULT_SINGLE_WORD_AUTO_LOOKUP)) {
        diffs++;
      }
      return diffs;
    }
    case 1: {
      for (const key of Object.keys(DEFAULT_HOTKEYS_OPTIONS) as (keyof HotKeysOptions)[]) {
        if (current.HotKeys[key] !== DEFAULT_HOTKEYS_OPTIONS[key]) {
          diffs++;
        }
      }
      return diffs;
    }
    case 2: {
      if (current.DisabledServices.length > 0) diffs++;
      if (current.DisabledDictionaries.length > 0) diffs++;
      if (JSON.stringify(current.General.ActiveServices) !== JSON.stringify([1])) diffs++;
      if (JSON.stringify(current.General.ActiveDictionaryServices) !== JSON.stringify([14])) diffs++;
      if (JSON.stringify(current.ServicesOrder) !== JSON.stringify(DEFAULT_SERVICES_ORDER)) diffs++;
      if (JSON.stringify(current.DictionariesOrder) !== JSON.stringify(DEFAULT_DICTIONARIES_ORDER)) diffs++;
      return diffs;
    }
    case 3: {
      if (current.DisabledLanguages.length > 0) diffs++;
      if (extra?.uiDirectionPreference && extra.uiDirectionPreference !== "auto") diffs++;
      return diffs;
    }
    case 4: {
      if (current.General.MouseMode !== 0) diffs++;
      const a = current.Appearance;
      if (a.PopupAutoFocus !== DEFAULT_APPEARANCE_OPTIONS.PopupAutoFocus) diffs++;
      if (a.PopupPinWhenDragging !== DEFAULT_APPEARANCE_OPTIONS.PopupPinWhenDragging) diffs++;
      const effectiveTimeout = a.PopupAutoHideEnabled === true && a.PopupTimeout > 0 ? a.PopupTimeout : 0;
      if (effectiveTimeout !== DEFAULT_APPEARANCE_OPTIONS.PopupTimeout) diffs++;
      if (a.Transparency !== DEFAULT_APPEARANCE_OPTIONS.Transparency) diffs++;
      if (a.ColorBack !== DEFAULT_APPEARANCE_OPTIONS.ColorBack) diffs++;
      if (a.ColorText !== DEFAULT_APPEARANCE_OPTIONS.ColorText) diffs++;
      if (a.ColorFrame !== DEFAULT_APPEARANCE_OPTIONS.ColorFrame) diffs++;
      return diffs;
    }
    case 5: {
      if (current.Exceptions.DisabledMode !== true) diffs++;
      if (current.Exceptions.BlockCtrlCC === false) diffs++;
      if (current.Exceptions.BlockMouseSelection === false) diffs++;
      if (current.Exceptions.Enabled.length > 0) diffs++;
      if (
        JSON.stringify(current.Exceptions.Disabled) !==
        JSON.stringify(DEFAULT_EXCEPTIONS_OPTIONS.Disabled)
      ) {
        diffs++;
      }
      if (current.General.UseSmartDetection !== true) diffs++;
      return diffs;
    }
    case 6: {
      const net = normalizeInternetOptions(current.Internet);
      if (net.Timeout !== DEFAULT_INTERNET_OPTIONS.Timeout) diffs++;
      if (net.HostTimeouts.length > 0) diffs++;
      if (net.MaxRetries !== DEFAULT_INTERNET_OPTIONS.MaxRetries) diffs++;
      if (net.BaseBackoffMs !== DEFAULT_INTERNET_OPTIONS.BaseBackoffMs) diffs++;
      if (net.MaxBackoffMs !== DEFAULT_INTERNET_OPTIONS.MaxBackoffMs) diffs++;
      if (net.JitterStrategy !== DEFAULT_INTERNET_OPTIONS.JitterStrategy) diffs++;
      if (net.RespectRetryAfter !== DEFAULT_INTERNET_OPTIONS.RespectRetryAfter) diffs++;
      if (net.MaxRetryAfterMs !== DEFAULT_INTERNET_OPTIONS.MaxRetryAfterMs) diffs++;
      if (net.CircuitBreakerEnabled !== DEFAULT_INTERNET_OPTIONS.CircuitBreakerEnabled) diffs++;
      if (net.HealthCheckEnabled !== DEFAULT_INTERNET_OPTIONS.HealthCheckEnabled) diffs++;
      if (net.HealthCheckIntervalSec !== DEFAULT_INTERNET_OPTIONS.HealthCheckIntervalSec) diffs++;
      if (current.Proxy.ProxyType !== DEFAULT_PROXY_OPTIONS.ProxyType) diffs++;
      if (current.Proxy.Host !== "") diffs++;
      if (current.Proxy.Port !== 0) diffs++;
      if (current.Proxy.Username !== "") diffs++;
      if (current.Proxy.Password !== "") diffs++;
      return diffs;
    }
    case 7: {
      const adv = current.Advanced;
      if (adv.CopyAction !== DEFAULT_ADVANCED_OPTIONS.CopyAction) diffs++;
      if ((adv.DefaultBrowserId || "") !== "") diffs++;
      if ((adv.PreferredDomain || "com") !== "com") diffs++;
      if (adv.RemoveLineBreaks !== DEFAULT_ADVANCED_OPTIONS.RemoveLineBreaks) diffs++;
      if (adv.EnableSlowerListening !== DEFAULT_ADVANCED_OPTIONS.EnableSlowerListening) diffs++;
      if (adv.EnableMouseModeOnCtrl !== DEFAULT_ADVANCED_OPTIONS.EnableMouseModeOnCtrl) diffs++;
      if (adv.SwitchMouseModeOnTrayClick !== DEFAULT_ADVANCED_OPTIONS.SwitchMouseModeOnTrayClick) diffs++;
      if (Boolean(current.Ocr?.RequirePinnedSha256)) diffs++;
      return diffs;
    }
    case 8: {
      const upd = normalizeUpdateOptions(current.Update);
      if (upd.CheckForUpdates !== DEFAULT_UPDATE_OPTIONS.CheckForUpdates) diffs++;
      if (upd.CheckIntervalMinutes !== DEFAULT_UPDATE_OPTIONS.CheckIntervalMinutes) diffs++;
      if (upd.AutoDownload !== DEFAULT_UPDATE_OPTIONS.AutoDownload) diffs++;
      if (upd.AutoRestart !== DEFAULT_UPDATE_OPTIONS.AutoRestart) diffs++;
      if (upd.GithubRepo !== DEFAULT_UPDATE_OPTIONS.GithubRepo) diffs++;
      if (upd.IncludePrereleases !== DEFAULT_UPDATE_OPTIONS.IncludePrereleases) diffs++;
      if (upd.RequireSignature !== DEFAULT_UPDATE_OPTIONS.RequireSignature) diffs++;
      return diffs;
    }
  }
}
