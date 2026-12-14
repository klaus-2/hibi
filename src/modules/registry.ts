import type { HibiModuleItem } from "@/types/hibi";
import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";

export const LOCALIZED_MODULE_KEYS: Readonly<
  Record<string, { titleKey: string; descKey: string }>
> = {
  translate: {
    titleKey: "modules.mod_translate_title",
    descKey: "modules.mod_translate_desc",
  },
  documents: {
    titleKey: "modules.mod_documents_title",
    descKey: "modules.mod_documents_desc",
  },
  batch: {
    titleKey: "modules.mod_batch_title",
    descKey: "modules.mod_batch_desc",
  },
  ocr: {
    titleKey: "modules.mod_ocr_title",
    descKey: "modules.mod_ocr_desc",
  },
  dictionary: {
    titleKey: "modules.mod_dictionary_title",
    descKey: "modules.mod_dictionary_desc",
  },
  history: {
    titleKey: "modules.mod_history_title",
    descKey: "modules.mod_history_desc",
  },
  keyboard: {
    titleKey: "modules.mod_keyboard_title",
    descKey: "modules.mod_keyboard_desc",
  },
  plugins: {
    titleKey: "modules.mod_plugins_title",
    descKey: "modules.mod_plugins_desc",
  },
  hydration: {
    titleKey: "modules.mod_hydration_title",
    descKey: "modules.mod_hydration_desc",
  },
  media: {
    titleKey: "modules.mod_media_title",
    descKey: "modules.mod_media_desc",
  },
  lives: {
    titleKey: "modules.mod_lives_title",
    descKey: "modules.mod_lives_desc",
  },
  "manga-live": {
    titleKey: "modules.mod_manga_live_title",
    descKey: "modules.mod_manga_live_desc",
  },
};

export function getLocalizedModuleMeta(
  mod: HibiModuleItem,
  t: ActiveTranslatorFn = translateNow
): { title: string; description: string } {
  const keys = LOCALIZED_MODULE_KEYS[mod.id];
  if (!keys) {
    return { title: mod.title, description: mod.description };
  }
  return {
    title: t(keys.titleKey),
    description: t(keys.descKey),
  };
}

export const HIBI_MODULES: HibiModuleItem[] = [
  {
    id: "translate",
    title: "modules.mod_translate_title",
    description: "modules.mod_translate_desc",
    status: "active",
    tab: "translate",
  },
  {
    id: "documents",
    title: "modules.mod_documents_title",
    description: "modules.mod_documents_desc",
    status: "active",
    tab: "documents",
  },
  {
    id: "batch",
    title: "modules.mod_batch_title",
    description: "modules.mod_batch_desc",
    status: "active",
    tab: "batch",
  },
  {
    id: "ocr",
    title: "modules.mod_ocr_title",
    description: "modules.mod_ocr_desc",
    status: "active",
  },
  {
    id: "dictionary",
    title: "modules.mod_dictionary_title",
    description: "modules.mod_dictionary_desc",
    status: "active",
    tab: "dictionary",
  },
  {
    id: "history",
    title: "modules.mod_history_title",
    description: "modules.mod_history_desc",
    status: "active",
    tab: "history",
  },
  {
    id: "keyboard",
    title: "modules.mod_keyboard_title",
    description: "modules.mod_keyboard_desc",
    status: "active",
    tab: "keyboard",
  },
  {
    id: "plugins",
    title: "modules.mod_plugins_title",
    description: "modules.mod_plugins_desc",
    status: "active",
    tab: "plugins",
  },
  {
    id: "hydration",
    title: "modules.mod_hydration_title",
    description: "modules.mod_hydration_desc",
    status: "soon",
  },
  {
    id: "media",
    title: "modules.mod_media_title",
    description: "modules.mod_media_desc",
    status: "soon",
  },
  {
    id: "lives",
    title: "modules.mod_lives_title",
    description: "modules.mod_lives_desc",
    status: "active",
    tab: "live-captions",
  },
  {
    id: "manga-live",
    title: "modules.mod_manga_live_title",
    description: "modules.mod_manga_live_desc",
    status: "active",
    tab: "manga-live",
  },
];
