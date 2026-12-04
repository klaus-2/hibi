import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";

export interface TrayMenuLabels {
  tooltip: string;
  openHibi: string;
  textRecognition: string;
  dictionary: string;
  history: string;
  keyboard: string;
  enableGlobalHotkeys: string;
  mouseMode: string;
  mouseEnabled: string;
  mouseShowIcon: string;
  mouseShowTranslation: string;
  mouseShowTranslationAndRead: string;
  options: string;
  aboutHibi: string;
  exit: string;
}

export const TRAY_MENU_I18N_KEYS = {
  tooltip: "tray_menu.tooltip",
  openHibi: "windows.tray_open_hibi",
  textRecognition: "tray_menu.text_recognition",
  dictionary: "nav.dictionary",
  history: "nav.history",
  keyboard: "nav.keyboard",
  enableGlobalHotkeys: "tray_menu.enable_global_hotkeys",
  mouseMode: "tray_menu.mouse_mode",
  mouseEnabled: "tray_menu.mouse_enabled",
  mouseShowIcon: "tray_menu.mouse_show_icon",
  mouseShowTranslation: "tray_menu.mouse_show_translation",
  mouseShowTranslationAndRead: "tray_menu.mouse_show_translation_and_read",
  options: "tray_menu.options",
  aboutHibi: "tray_menu.about_hibi",
  exit: "windows.tray_quit",
} as const satisfies Record<keyof TrayMenuLabels, string>;

export function buildLocalizedTrayMenuLabels(
  t: ActiveTranslatorFn = translateNow
): TrayMenuLabels {
  return {
    tooltip: t(TRAY_MENU_I18N_KEYS.tooltip, undefined, "Hibi — Daily Companion"),
    openHibi: t(TRAY_MENU_I18N_KEYS.openHibi, undefined, "Open Hibi"),
    textRecognition: t(TRAY_MENU_I18N_KEYS.textRecognition, undefined, "Text recognition"),
    dictionary: t(TRAY_MENU_I18N_KEYS.dictionary, undefined, "Dictionary"),
    history: t(TRAY_MENU_I18N_KEYS.history, undefined, "History"),
    keyboard: t(TRAY_MENU_I18N_KEYS.keyboard, undefined, "Keyboard"),
    enableGlobalHotkeys: t(
      TRAY_MENU_I18N_KEYS.enableGlobalHotkeys,
      undefined,
      "Enable global hotkeys"
    ),
    mouseMode: t(TRAY_MENU_I18N_KEYS.mouseMode, undefined, "Mouse mode"),
    mouseEnabled: t(TRAY_MENU_I18N_KEYS.mouseEnabled, undefined, "Enabled"),
    mouseShowIcon: t(TRAY_MENU_I18N_KEYS.mouseShowIcon, undefined, "Show icon"),
    mouseShowTranslation: t(
      TRAY_MENU_I18N_KEYS.mouseShowTranslation,
      undefined,
      "Show translation"
    ),
    mouseShowTranslationAndRead: t(
      TRAY_MENU_I18N_KEYS.mouseShowTranslationAndRead,
      undefined,
      "Show translation and read"
    ),
    options: t(TRAY_MENU_I18N_KEYS.options, undefined, "Options"),
    aboutHibi: t(TRAY_MENU_I18N_KEYS.aboutHibi, undefined, "About Hibi"),
    exit: t(TRAY_MENU_I18N_KEYS.exit, undefined, "Quit Hibi"),
  };
}

let lastSyncedSignature = "";

export function resetTrayMenuSyncCache(): void {
  lastSyncedSignature = "";
}

function hasTauriBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export async function syncNativeTrayMenuLabels(
  t: ActiveTranslatorFn = translateNow
): Promise<TrayMenuLabels> {
  const labels = buildLocalizedTrayMenuLabels(t);
  if (!hasTauriBridge()) {
    return labels;
  }
  const signature = JSON.stringify(labels);
  if (signature === lastSyncedSignature) {
    return labels;
  }
  lastSyncedSignature = signature;
  try {
    const { invoke } = await import("@/lib/tauri");
    await invoke("sync_tray_menu_labels", { labels });
  } catch {
    lastSyncedSignature = "";
  }
  return labels;
}
