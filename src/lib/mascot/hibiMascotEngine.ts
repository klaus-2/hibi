import { translateNow } from "@/lib/i18n/i18nEngine";

export type HibiTranslatorMood =
  | "idle"
  | "typing"
  | "translating"
  | "ocr"
  | "listening"
  | "speaking"
  | "celebrate"
  | "error"
  | "sleep";

export interface TranslatorMascotSignals {
  hasSourceText: boolean;
  hasTranslatedText: boolean;
  isTranslating: boolean;
  isOcrScanning: boolean;
  isListening: boolean;
  isSpeaking: boolean;
  hasError: boolean;
  isCelebrating: boolean;
  isSleeping: boolean;
}

export interface LanguagePairGlyphs {
  fromGlyph: string;
  toGlyph: string;
  compactLabel: string;
}

export interface MascotPointerPhysics {
  gazeX: number;
  gazeY: number;
  tiltDeg: number;
  glintX: number;
  badgeX: number;
  badgeY: number;
}

export interface MascotSamplePhrase {
  id: string;
  label: string;
  text: string;
}

export interface RemotionMascotFrameSample {
  bodyY: number;
  bodyScaleX: number;
  bodyScaleY: number;
  bodyRotateDeg: number;
  blinkScaleY: number;
  lensAngleDeg: number;
  lensLiftY: number;
  badgeY: number;
  badgeRotateYDeg: number;
  scanSweepProgress: number;
}

export const MASCOT_IDLE_SLEEP_MS = 25_000;

export const MASCOT_SAMPLE_PHRASES: readonly MascotSamplePhrase[] = [
  {
    id: "jp-greeting",
    label: "Japonês",
    text: "おはようございます！今日も素晴らしい一日になりますように。",
  },
  {
    id: "en-tech",
    label: "Inglês",
    text: "Good design makes complex tools feel effortless and alive.",
  },
  {
    id: "es-travel",
    label: "Espanhol",
    text: "Aprender un nuevo idioma abre puertas a nuevas historias.",
  },
  {
    id: "fr-culture",
    label: "Francês",
    text: "Chaque mot traduit rapproche deux mondes différents.",
  },
] as const;

export const MASCOT_MOOD_LABELS: Record<HibiTranslatorMood, string> = {
  idle: "Pronto",
  typing: "Acompanhando",
  translating: "Traduzindo",
  ocr: "Lendo imagem",
  listening: "Ouvindo voz",
  speaking: "Falando",
  celebrate: "Celebrando",
  error: "Algo falhou",
  sleep: "Cochilando",
};

const MASCOT_MOOD_LABEL_KEYS: Record<HibiTranslatorMood, string> = {
  idle: "ui_mascot.mood_idle",
  typing: "ui_mascot.mood_typing",
  translating: "ui_mascot.mood_translating",
  ocr: "ui_mascot.mood_ocr",
  listening: "ui_mascot.mood_listening",
  speaking: "ui_mascot.mood_speaking",
  celebrate: "ui_mascot.mood_celebrate",
  error: "ui_mascot.mood_error",
  sleep: "ui_mascot.mood_sleep",
};

export function getLocalizedMascotMoodLabel(mood: HibiTranslatorMood): string {
  return translateNow(MASCOT_MOOD_LABEL_KEYS[mood], undefined, MASCOT_MOOD_LABELS[mood]);
}

/**
 * Deterministic priority resolver mapping live app activity signals to the mascot's mood.
 */
export function resolveTranslatorMascotMood(
  signals: TranslatorMascotSignals
): HibiTranslatorMood {
  if (signals.hasError) return "error";
  if (signals.isOcrScanning) return "ocr";
  if (signals.isListening) return "listening";
  if (signals.isTranslating) return "translating";
  if (signals.isCelebrating) return "celebrate";
  if (signals.isSpeaking) return "speaking";
  if (signals.hasSourceText && !signals.hasTranslatedText) return "typing";
  if (signals.isSleeping && !signals.hasSourceText) return "sleep";
  return "idle";
}

function langCodeToGlyph(rawCode: string, fallback: string): string {
  const clean = rawCode.trim().toLowerCase();
  if (!clean || clean === "auto") return fallback;
  const primary = clean.split(/[-_]/)[0] ?? clean;

  if (primary === "ja" || primary === "jp") return "あ";
  if (primary === "zh") return "文";
  if (primary === "ko") return "한";
  if (primary === "ru" || primary === "uk" || primary === "bg" || primary === "sr") return "Ж";
  if (primary === "ar" || primary === "fa" || primary === "ug") return "ع";
  if (primary === "he" || primary === "iw") return "א";
  if (primary === "el") return "Ω";
  if (primary === "hi") return "अ";
  if (primary === "th") return "ก";

  return primary.slice(0, 2).toUpperCase();
}

/**
 * Computes compact script glyphs for Hibi's floating translation badge.
 * Preserves the iconic "あ→A" look on Auto-Detect while reflecting explicit language pairs live.
 */
export function formatLanguagePairGlyphs(
  sourceCode: string,
  targetCode: string
): LanguagePairGlyphs {
  const srcClean = sourceCode.trim().toLowerCase();
  const dstClean = targetCode.trim().toLowerCase();

  if (!srcClean || srcClean === "auto") {
    const dstPrimary = dstClean.split(/[-_]/)[0] ?? "";
    const toGlyph =
      !dstPrimary || dstPrimary === "auto" || dstPrimary === "pt" || dstPrimary === "en"
        ? "A"
        : langCodeToGlyph(dstClean, "A");
    return {
      fromGlyph: "あ",
      toGlyph,
      compactLabel: `あ→${toGlyph}`,
    };
  }

  const fromGlyph = langCodeToGlyph(srcClean, "あ");
  const toGlyph = langCodeToGlyph(dstClean, "A");
  return {
    fromGlyph,
    toGlyph,
    compactLabel: `${fromGlyph}→${toGlyph}`,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Pure cursor-to-mascot physics calculation used by Framer Motion springs.
 */
export function computeMascotPointerPhysics(
  dx: number,
  dy: number,
  width: number,
  height: number
): MascotPointerPhysics {
  const safeW = Math.max(40, width);
  const safeH = Math.max(40, height);
  const dist = Math.hypot(dx, dy) || 1;
  const falloff = Math.min(1, dist / Math.max(96, safeW * 1.4));

  const nx = dx / dist;
  const ny = dy / dist;

  return {
    gazeX: Number((nx * 4.6 * falloff).toFixed(2)),
    gazeY: Number((ny * 3.1 * falloff).toFixed(2)),
    tiltDeg: Number(clamp((dx / (safeW * 1.2)) * 7.5, -7.5, 7.5).toFixed(2)),
    glintX: Number(clamp((dx / (safeW * 1.6)) * 5, -5, 5).toFixed(2)),
    badgeX: Number(clamp((dx / (safeW * 2.2)) * 4.5, -4.5, 4.5).toFixed(2)),
    badgeY: Number(clamp((dy / (safeH * 2.2)) * 3.5, -3.5, 3.5).toFixed(2)),
  };
}

/**
 * Contextual localized companion message reflecting live app state or user pet combo.
 */
export function getMascotSpeechLine(
  mood: HibiTranslatorMood,
  petCount: number,
  pairLabel: string
): string {
  if (mood === "celebrate") {
    if (petCount >= 5) {
      return translateNow("ui_mascot.speech_combo", { count: petCount }, "Combo ×{count}!");
    }
    if (petCount === 3 || petCount === 4) {
      return translateNow("ui_mascot.speech_thanks", { count: petCount }, "Thanks ×{count}!");
    }
    if (petCount === 2) {
      return translateNow("ui_mascot.speech_tickles", undefined, "Hehe, that tickles!");
    }
    return translateNow("ui_mascot.speech_ready", { pairLabel }, "Ready ({pairLabel})!");
  }
  if (mood === "typing") return translateNow("ui_mascot.speech_typing", undefined, "Typing...");
  if (mood === "translating") {
    return translateNow("ui_mascot.speech_translating", { pairLabel }, "Translating {pairLabel}...");
  }
  if (mood === "ocr") return translateNow("ui_mascot.speech_ocr", undefined, "Scanning image...");
  if (mood === "listening") return translateNow("ui_mascot.speech_listening", undefined, "Listening...");
  if (mood === "speaking") return translateNow("ui_mascot.speech_speaking", undefined, "Speaking...");
  if (mood === "error") return translateNow("ui_mascot.speech_error", undefined, "Something went wrong.");
  if (mood === "sleep") {
    return translateNow("ui_mascot.speech_sleep", undefined, "Zzz... click or type to wake up");
  }
  return translateNow("ui_mascot.speech_idle", undefined, "Ready to translate!");
}

/**
 * Deterministic frame-based keyframe sampler for Remotion compositions (60fps-ready).
 */
export function sampleRemotionKeyframes(
  frame: number,
  fps: number,
  mood: HibiTranslatorMood
): RemotionMascotFrameSample {
  const safeFps = Math.max(1, fps);
  const t = Math.max(0, frame) / safeFps;

  // Natural double-blink window every 3.6 seconds
  const blinkCycle = t % 3.6;
  const isBlink1 = blinkCycle >= 1.15 && blinkCycle <= 1.27;
  const isBlink2 = blinkCycle >= 1.37 && blinkCycle <= 1.49;
  let blinkScaleY = 1;
  if (mood === "sleep") {
    blinkScaleY = 0.08;
  } else if (isBlink1 || isBlink2) {
    const start = isBlink1 ? 1.15 : 1.37;
    const p = (blinkCycle - start) / 0.12;
    blinkScaleY = Number((1 - Math.sin(p * Math.PI) * 0.92).toFixed(3));
  }

  if (mood === "celebrate") {
    const hop = Math.abs(Math.sin(t * Math.PI * 2.4));
    const stretch = Math.sin(t * Math.PI * 2.4);
    return {
      bodyY: Number((-hop * 18).toFixed(2)),
      bodyScaleX: Number((1 - hop * 0.08 + (1 - hop) * 0.06).toFixed(3)),
      bodyScaleY: Number((1 + hop * 0.1 - (1 - hop) * 0.06).toFixed(3)),
      bodyRotateDeg: Number((Math.sin(t * Math.PI * 2.4) * 6.5).toFixed(2)),
      blinkScaleY: 1,
      lensAngleDeg: Number((-16 + stretch * 12).toFixed(2)),
      lensLiftY: Number((-hop * 10).toFixed(2)),
      badgeY: Number((-6 - hop * 8).toFixed(2)),
      badgeRotateYDeg: Number((Math.sin(t * Math.PI * 1.2) * 18).toFixed(2)),
      scanSweepProgress: 0,
    };
  }

  if (mood === "translating" || mood === "ocr") {
    const pulse = Math.sin(t * Math.PI * 3.0);
    const orbit = Math.sin(t * Math.PI * 2.2);
    const sweep = (t * 0.9) % 1;
    return {
      bodyY: Number((-Math.abs(pulse) * 6).toFixed(2)),
      bodyScaleX: Number((1 + pulse * 0.025).toFixed(3)),
      bodyScaleY: Number((1 - pulse * 0.025).toFixed(3)),
      bodyRotateDeg: Number((orbit * 3.5).toFixed(2)),
      blinkScaleY,
      lensAngleDeg: Number((mood === "ocr" ? -28 + orbit * 14 : -14 + orbit * 22).toFixed(2)),
      lensLiftY: Number((mood === "ocr" ? -16 + pulse * 4 : -8 + pulse * 5).toFixed(2)),
      badgeY: Number((-4 + Math.cos(t * Math.PI * 2.4) * 5).toFixed(2)),
      badgeRotateYDeg: Number(((t * 180) % 360).toFixed(1)),
      scanSweepProgress: Number(sweep.toFixed(3)),
    };
  }

  if (mood === "listening" || mood === "speaking") {
    const beat = Math.sin(t * Math.PI * 3.2);
    return {
      bodyY: Number((-Math.abs(beat) * 5.5).toFixed(2)),
      bodyScaleX: Number((1 - beat * 0.03).toFixed(3)),
      bodyScaleY: Number((1 + beat * 0.035).toFixed(3)),
      bodyRotateDeg: Number((Math.sin(t * Math.PI * 1.6) * 5.2).toFixed(2)),
      blinkScaleY,
      lensAngleDeg: Number((4 + beat * 6).toFixed(2)),
      lensLiftY: Number((-2 + beat * 3).toFixed(2)),
      badgeY: Number((Math.sin(t * Math.PI * 2) * 4.5).toFixed(2)),
      badgeRotateYDeg: 0,
      scanSweepProgress: Number(((t * 1.2) % 1).toFixed(3)),
    };
  }

  if (mood === "typing") {
    const sway = Math.sin(t * Math.PI * 1.8);
    return {
      bodyY: Number((-2 + sway * 2.5).toFixed(2)),
      bodyScaleX: Number((1.015 - sway * 0.015).toFixed(3)),
      bodyScaleY: Number((0.985 + sway * 0.015).toFixed(3)),
      bodyRotateDeg: Number((-5.5 + sway * 1.8).toFixed(2)),
      blinkScaleY,
      lensAngleDeg: Number((-18 + sway * 7).toFixed(2)),
      lensLiftY: Number((-7 + sway * 2.5).toFixed(2)),
      badgeY: Number((-3 + Math.cos(t * Math.PI * 1.8) * 3.5).toFixed(2)),
      badgeRotateYDeg: Number((sway * 10).toFixed(2)),
      scanSweepProgress: 0,
    };
  }

  if (mood === "sleep") {
    const breath = Math.sin(t * Math.PI * 0.7);
    return {
      bodyY: Number((3 + breath * 1.8).toFixed(2)),
      bodyScaleX: Number((1.03 + breath * 0.025).toFixed(3)),
      bodyScaleY: Number((0.95 - breath * 0.025).toFixed(3)),
      bodyRotateDeg: Number((2.5 + breath * 1.2).toFixed(2)),
      blinkScaleY: 0.08,
      lensAngleDeg: 14,
      lensLiftY: 4,
      badgeY: Number((4 + breath * 2).toFixed(2)),
      badgeRotateYDeg: 0,
      scanSweepProgress: 0,
    };
  }

  if (mood === "error") {
    const wobble = Math.sin(t * Math.PI * 2.4);
    return {
      bodyY: Number((wobble * 2).toFixed(2)),
      bodyScaleX: 1,
      bodyScaleY: 1,
      bodyRotateDeg: Number((6.5 + wobble * 3.2).toFixed(2)),
      blinkScaleY,
      lensAngleDeg: Number((12 + wobble * 5).toFixed(2)),
      lensLiftY: 2,
      badgeY: Number((-2 - wobble * 3).toFixed(2)),
      badgeRotateYDeg: 0,
      scanSweepProgress: 0,
    };
  }

  // Default calm "idle" breathing + gentle lens curiosity
  const breathe = Math.sin(t * Math.PI * 0.85);
  const badgeWave = Math.sin(t * Math.PI * 0.95 + 0.8);
  return {
    bodyY: Number((-breathe * 3.8).toFixed(2)),
    bodyScaleX: Number((1 - breathe * 0.018).toFixed(3)),
    bodyScaleY: Number((1 + breathe * 0.022).toFixed(3)),
    bodyRotateDeg: Number((Math.sin(t * Math.PI * 0.45) * 1.8).toFixed(2)),
    blinkScaleY,
    lensAngleDeg: Number((Math.sin(t * Math.PI * 0.65) * 8).toFixed(2)),
    lensLiftY: Number((-Math.max(0, Math.sin(t * Math.PI * 0.65)) * 4).toFixed(2)),
    badgeY: Number((-badgeWave * 5).toFixed(2)),
    badgeRotateYDeg: Number((Math.sin(t * Math.PI * 0.5) * 7).toFixed(2)),
    scanSweepProgress: 0,
  };
}

export function starPoints(cx: number, cy: number, r: number, innerRatio = 0.44): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? r : r * innerRatio;
    pts.push(`${(cx + Math.cos(a) * rad).toFixed(1)},${(cy + Math.sin(a) * rad).toFixed(1)}`);
  }
  return pts.join(" ");
}

export function sparklePath(cx: number, cy: number, r: number): string {
  const ir = r * 0.34;
  return `M ${cx} ${cy - r} Q ${cx + ir} ${cy - ir} ${cx + r} ${cy} Q ${cx + ir} ${cy + ir} ${cx} ${cy + r} Q ${cx - ir} ${cy + ir} ${cx - r} ${cy} Q ${cx - ir} ${cy - ir} ${cx} ${cy - r} Z`;
}

