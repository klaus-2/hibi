import type { HibiTranslatorMood } from "@/lib/mascot/hibiMascotEngine";
import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";
import translateImg from "@/assets/images/hibi_mascot_translate_1796155338368.jpg";
import celebrateImg from "@/assets/images/hibi_mascot_celebrate_1796155337625.jpg";
import listeningImg from "@/assets/images/hibi_mascot_listening_1796155338988.jpg";
import scanningImg from "@/assets/images/hibi_mascot_scanning_1796155339056.jpg";
import sleepingImg from "@/assets/images/hibi_mascot_sleeping_1796155340000.jpg";

export interface HibiGeneratedMascotAsset {
  id: string;
  mood: HibiTranslatorMood;
  title: string;
  subtitle: string;
  caption: string;
  src: string;
  downloadName: string;
  accentHex: string;
}

export const HIBI_GENERATED_MASCOT_ASSETS: readonly HibiGeneratedMascotAsset[] = [
  {
    id: "translate",
    mood: "idle",
    title: "Hibi Tradutor",
    subtitle: "Pose padrão com lupa e selo あ→A",
    caption: "Pronto para traduzir texto, voz ou imagem",
    src: translateImg,
    downloadName: "hibi-mascot-translate.jpg",
    accentHex: "#8B7CFF",
  },
  {
    id: "scanning",
    mood: "ocr",
    title: "Hibi Detetive OCR",
    subtitle: "Inspeção visual com brilho na lupa",
    caption: "Leitura inteligente de texto em capturas e PDFs",
    src: scanningImg,
    downloadName: "hibi-mascot-ocr-scanning.jpg",
    accentHex: "#A78BFA",
  },
  {
    id: "listening",
    mood: "listening",
    title: "Hibi Voz & Áudio",
    subtitle: "Fones lavanda, microfone e ondas sonoras",
    caption: "Ditado por voz e leitura natural em tempo real",
    src: listeningImg,
    downloadName: "hibi-mascot-listening.jpg",
    accentHex: "#C084FC",
  },
  {
    id: "celebrate",
    mood: "celebrate",
    title: "Hibi Celebração",
    subtitle: "Salto alegre com pétalas de sakura e estrelas",
    caption: "Reação ao concluir traduções e interações",
    src: celebrateImg,
    downloadName: "hibi-mascot-celebrate.jpg",
    accentHex: "#FF5C8A",
  },
  {
    id: "sleeping",
    mood: "sleep",
    title: "Hibi Cochilo",
    subtitle: "Descansando sob o cobertor lavanda",
    caption: "Modo ocioso calmo que acorda ao digitar ou clicar",
    src: sleepingImg,
    downloadName: "hibi-mascot-sleeping.jpg",
    accentHex: "#7C6FE6",
  },
] as const;

const MASCOT_ASSET_I18N_KEYS: Readonly<
  Record<string, { titleKey: string; subtitleKey: string; captionKey: string }>
> = {
  translate: {
    titleKey: "ui_mascot.asset_translate_title",
    subtitleKey: "ui_mascot.asset_translate_subtitle",
    captionKey: "ui_mascot.asset_translate_caption",
  },
  scanning: {
    titleKey: "ui_mascot.asset_scanning_title",
    subtitleKey: "ui_mascot.asset_scanning_subtitle",
    captionKey: "ui_mascot.asset_scanning_caption",
  },
  listening: {
    titleKey: "ui_mascot.asset_listening_title",
    subtitleKey: "ui_mascot.asset_listening_subtitle",
    captionKey: "ui_mascot.asset_listening_caption",
  },
  celebrate: {
    titleKey: "ui_mascot.asset_celebrate_title",
    subtitleKey: "ui_mascot.asset_celebrate_subtitle",
    captionKey: "ui_mascot.asset_celebrate_caption",
  },
  sleeping: {
    titleKey: "ui_mascot.asset_sleeping_title",
    subtitleKey: "ui_mascot.asset_sleeping_subtitle",
    captionKey: "ui_mascot.asset_sleeping_caption",
  },
};

export function getLocalizedMascotAssets(
  t: ActiveTranslatorFn = translateNow
): HibiGeneratedMascotAsset[] {
  return HIBI_GENERATED_MASCOT_ASSETS.map((asset) => {
    const keys = MASCOT_ASSET_I18N_KEYS[asset.id];
    if (!keys) return asset;
    return {
      ...asset,
      title: t(keys.titleKey, undefined, asset.title),
      subtitle: t(keys.subtitleKey, undefined, asset.subtitle),
      caption: t(keys.captionKey, undefined, asset.caption),
    };
  });
}

