import type { LanguageInfo, ServiceMeta } from "@/types/hibi";

export const SOURCE_LANG_ROUTING_STORAGE_KEY = "hibi:source-lang-routes:v1";

export interface SourceLanguageRouteRule {
  id: string;
  /** Canonical BCP-47 / ISO source language code (e.g. "ko", "de", "ja", "zh-CN") */
  sourceLangCode: string;
  /** Target translation engine ID (native or BYOK >= 10000) */
  serviceId: number;
  enabled: boolean;
}

export interface SourceLanguageRoutingConfig {
  enabled: boolean;
  applyInMain: boolean;
  applyInPopup: boolean;
  rules: SourceLanguageRouteRule[];
  updatedAt?: number;
}

export const DEFAULT_SOURCE_LANGUAGE_ROUTING_CONFIG: SourceLanguageRoutingConfig = {
  enabled: true,
  applyInMain: true,
  applyInPopup: true,
  rules: [],
  updatedAt: 0,
};

export interface SourceLanguageDetectionResult {
  code: string | null;
  confidence: "explicit" | "high" | "medium" | "low";
}

export interface SourceLanguageRouteResolution {
  serviceId: number;
  serviceName: string | null;
  detectedLangCode: string | null;
  matchedRule: SourceLanguageRouteRule | null;
  overridden: boolean;
}

export interface RecommendedRoutePreset {
  id: string;
  sourceLangCode: string;
  preferredServiceKeywords: readonly string[];
  sampleText: string;
}

export const RECOMMENDED_ROUTE_PRESETS: readonly RecommendedRoutePreset[] = [
  {
    id: "ko-papago",
    sourceLangCode: "ko",
    preferredServiceKeywords: ["papago", "naver"],
    sampleText: "안녕하세요, 오늘 회의 일정 확인 부탁드립니다.",
  },
  {
    id: "de-deepl",
    sourceLangCode: "de",
    preferredServiceKeywords: ["deepl"],
    sampleText: "Guten Morgen, die Dokumentation ist jetzt vollständig bereit.",
  },
  {
    id: "ja-deepl",
    sourceLangCode: "ja",
    preferredServiceKeywords: ["deepl", "papago", "naver"],
    sampleText: "こんにちは、最新のリリースノートを確認してください。",
  },
  {
    id: "zh-baidu",
    sourceLangCode: "zh-CN",
    preferredServiceKeywords: ["youdao", "baidu", "deepl"],
    sampleText: "你好，请确认今天的翻译任务已经完成。",
  },
];

const LANG_ALIAS_MAP: Readonly<Record<string, string>> = {
  "cmn-hans-cn": "zh-CN",
  "cmn-hans": "zh-CN",
  "zh-chs": "zh-CN",
  "zh-hans": "zh-CN",
  "zh-hans-cn": "zh-CN",
  "cmn-hant-tw": "zh-TW",
  "cmn-hant": "zh-TW",
  "zh-cht": "zh-TW",
  "zh-hant": "zh-TW",
  "zh-hant-tw": "zh-TW",
  "yue-hant-hk": "zh-HK",
  cmn: "zh-CN",
  iw: "he",
  "iw-il": "he-IL",
  tl: "fil",
  "tl-ph": "fil-PH",
  no: "nb",
  "no-no": "nb-NO",
};

export function normalizeLangCode(code: string): string {
  const cleaned = code.trim().replace(/_/g, "-");
  if (!cleaned) return "";
  const lowerFull = cleaned.toLowerCase();
  const aliased = LANG_ALIAS_MAP[lowerFull];
  if (aliased) return aliased;

  const parts = cleaned.split("-").filter(Boolean);
  if (parts.length === 1) {
    const base = parts[0].toLowerCase();
    return LANG_ALIAS_MAP[base] ?? base;
  }
  const base = parts[0].toLowerCase();
  const rest = parts.slice(1).map((part) => {
    // 4-letter ISO 15924 script subtag (e.g. Hans, Latn) -> TitleCase; 2-letter region -> UPPERCASE
    if (part.length === 4) {
      return `${part[0].toUpperCase()}${part.slice(1).toLowerCase()}`;
    }
    return part.toUpperCase();
  });
  return `${base}-${rest.join("-")}`;
}

export function langCodesMatch(ruleCode: string, detectedCode: string): boolean {
  const a = normalizeLangCode(ruleCode);
  const b = normalizeLangCode(detectedCode);
  if (!a || !b) return false;
  if (a === b) return true;
  const baseA = a.split("-")[0];
  const baseB = b.split("-")[0];
  // Distinguish zh-CN vs zh-TW when both specify explicit regions; otherwise match by base language
  if (baseA === "zh" && baseB === "zh" && a.includes("-") && b.includes("-")) {
    return a === b;
  }
  return baseA === baseB;
}

interface LatinSignalProfile {
  code: string;
  diacriticsRe: RegExp | null;
  stopwords: readonly string[];
}

const LATIN_PROFILES: readonly LatinSignalProfile[] = [
  {
    code: "de",
    diacriticsRe: /[ßäöüÄÖÜ]/g,
    stopwords: [
      "der", "die", "das", "und", "nicht", "ist", "ich", "mit", "für", "auf",
      "ein", "eine", "sind", "werden", "haben", "bitte", "danke", "guten", "morgen", "jetzt",
    ],
  },
  {
    code: "fr",
    diacriticsRe: /[œæçéèêëàâîïôùûüŒÆÇÉÈÊËÀÂÎÏÔÙÛÜ]/g,
    stopwords: [
      "les", "des", "une", "est", "pour", "dans", "avec", "vous", "nous", "pas",
      "sur", "mais", "bonjour", "merci", "sont", "cette", "tout", "comme",
    ],
  },
  {
    code: "es",
    diacriticsRe: /[ñ¿¡áéíóúüÑÁÉÍÓÚÜ]/g,
    stopwords: [
      "los", "las", "que", "para", "con", "una", "por", "como", "pero", "hola",
      "gracias", "buenos", "esta", "este", "también", "sobre", "desde",
    ],
  },
  {
    code: "pt",
    diacriticsRe: /[ãõçáéíóúâêôàÃÕÇÁÉÍÓÚÂÊÔÀ]/g,
    stopwords: [
      "não", "para", "com", "uma", "você", "está", "isso", "como", "mais", "obrigado",
      "também", "sobre", "pelo", "pela", "dos", "das", "estão", "hoje",
    ],
  },
  {
    code: "it",
    diacriticsRe: /[àèéìòùÀÈÉÌÒÙ]/g,
    stopwords: [
      "gli", "che", "della", "sono", "perché", "questo", "questa", "grazie",
      "buongiorno", "anche", "tutto", "dopo", "sempre", "molto",
    ],
  },
  {
    code: "nl",
    diacriticsRe: null,
    stopwords: [
      "het", "een", "van", "voor", "niet", "zijn", "naar", "maar", "ook",
      "deze", "hebben", "wordt", "met", "bedankt",
    ],
  },
  {
    code: "pl",
    diacriticsRe: /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g,
    stopwords: [
      "jest", "nie", "się", "oraz", "przez", "dzień", "dobry", "dziękuję", "proszę",
    ],
  },
  {
    code: "tr",
    diacriticsRe: /[ğışçöüĞİŞÇÖÜ]/g,
    stopwords: [
      "bir", "için", "olan", "olarak", "merhaba", "teşekkür", "lütfen", "bugün", "evet",
    ],
  },
  {
    code: "vi",
    diacriticsRe: /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi,
    stopwords: ["không", "của", "trong", "cho", "với", "người", "này", "chào"],
  },
  {
    code: "en",
    diacriticsRe: null,
    stopwords: [
      "the", "and", "that", "have", "for", "not", "with", "you", "this", "but",
      "from", "they", "would", "there", "their", "what", "about", "which", "please", "hello",
    ],
  },
];

interface CompiledLatinProfile extends LatinSignalProfile {
  stopwordSet: ReadonlySet<string>;
}

const COMPILED_LATIN_PROFILES: readonly CompiledLatinProfile[] = LATIN_PROFILES.map((p) => ({
  ...p,
  stopwordSet: new Set(p.stopwords),
}));

/**
 * Ultra-fast (<0.2ms) client-side source language detection using explicit selection,
 * Unicode script buckets (Hangul, Kana, Han, Cyrillic, Arabic, Hebrew, Greek, Devanagari, Thai),
 * and high-signal Latin diacritic + function-word scoring.
 */
export function detectSourceLanguageCode(
  text: string,
  explicitFromLangId: number,
  languages: readonly LanguageInfo[]
): SourceLanguageDetectionResult {
  if (explicitFromLangId > 1) {
    const found = languages.find((l) => l.id === explicitFromLangId);
    if (found?.code) {
      return { code: normalizeLangCode(found.code), confidence: "explicit" };
    }
  }

  const trimmed = text.trim();
  if (!trimmed) {
    return { code: null, confidence: "low" };
  }

  // Count non-Latin script characters first (unambiguous high-confidence signals)
  let hangul = 0;
  let kana = 0;
  let han = 0;
  let cyrillic = 0;
  let ukrainianHint = 0;
  let arabic = 0;
  let hebrew = 0;
  let greek = 0;
  let devanagari = 0;
  let thai = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const cp = trimmed.charCodeAt(i);
    if ((cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f)) {
      hangul += 1;
    } else if ((cp >= 0x3040 && cp <= 0x309f) || (cp >= 0x30a0 && cp <= 0x30ff)) {
      kana += 1;
    } else if (cp >= 0x4e00 && cp <= 0x9fff) {
      han += 1;
    } else if (cp >= 0x0400 && cp <= 0x04ff) {
      cyrillic += 1;
      if (cp === 0x0456 || cp === 0x0406 || cp === 0x0457 || cp === 0x0407 || cp === 0x0454 || cp === 0x0404 || cp === 0x0491 || cp === 0x0490) {
        ukrainianHint += 1;
      }
    } else if (cp >= 0x0600 && cp <= 0x06ff) {
      arabic += 1;
    } else if (cp >= 0x0590 && cp <= 0x05ff) {
      hebrew += 1;
    } else if (cp >= 0x0370 && cp <= 0x03ff) {
      greek += 1;
    } else if (cp >= 0x0900 && cp <= 0x097f) {
      devanagari += 1;
    } else if (cp >= 0x0e00 && cp <= 0x0e7f) {
      thai += 1;
    }
  }

  if (hangul >= 2 || (hangul >= 1 && hangul >= han)) {
    return { code: "ko", confidence: "high" };
  }
  if (kana >= 1) {
    return { code: "ja", confidence: "high" };
  }
  if (han >= 1) {
    return { code: "zh-CN", confidence: "high" };
  }
  if (cyrillic >= 2) {
    return { code: ukrainianHint >= 1 ? "uk" : "ru", confidence: "high" };
  }
  if (arabic >= 2) return { code: "ar", confidence: "high" };
  if (hebrew >= 2) return { code: "he", confidence: "high" };
  if (greek >= 2) return { code: "el", confidence: "high" };
  if (devanagari >= 2) return { code: "hi", confidence: "high" };
  if (thai >= 2) return { code: "th", confidence: "high" };

  // Latin script scoring (Unicode letter tokenization preserves Vietnamese & extended diacritics)
  const words = trimmed
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w.length >= 2);

  let bestCode: string | null = null;
  let bestScore = 0;

  for (const profile of COMPILED_LATIN_PROFILES) {
    let score = 0;
    if (profile.diacriticsRe) {
      const diacriticMatches = trimmed.match(profile.diacriticsRe);
      if (diacriticMatches) {
        // Strong unique markers get higher boost
        const uniqueBoost =
          profile.code === "de" && trimmed.includes("ß")
            ? 4
            : profile.code === "es" && /[ñ¿¡]/i.test(trimmed)
              ? 4
              : profile.code === "pt" && /[ãõ]/i.test(trimmed)
                ? 4
                : profile.code === "pl" && /[łżąęśćź]/i.test(trimmed)
                  ? 4
                  : profile.code === "vi"
                    ? 4
                    : 1.5;
        score += Math.min(8, diacriticMatches.length * uniqueBoost);
      }
    }

    if (words.length > 0) {
      for (const word of words) {
        if (profile.stopwordSet.has(word)) {
          score += 2.5;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestCode = profile.code;
    }
  }

  if (bestCode && bestScore >= 2.5) {
    return { code: bestCode, confidence: bestScore >= 5 ? "high" : "medium" };
  }

  return { code: null, confidence: "low" };
}

export function resolveEngineForSourceLanguage(params: {
  text: string;
  explicitFromLangId: number;
  languages: readonly LanguageInfo[];
  availableTranslators: readonly ServiceMeta[];
  config: SourceLanguageRoutingConfig | null | undefined;
  surface: "main" | "popup";
  fallbackServiceId: number;
}): SourceLanguageRouteResolution {
  const {
    text,
    explicitFromLangId,
    languages,
    availableTranslators,
    config,
    surface,
    fallbackServiceId,
  } = params;

  const fallbackMeta = availableTranslators.find((s) => s.id === fallbackServiceId) ?? null;
  const detection = detectSourceLanguageCode(text, explicitFromLangId, languages);

  if (!config || !config.enabled) {
    return {
      serviceId: fallbackServiceId,
      serviceName: fallbackMeta?.name ?? null,
      detectedLangCode: detection.code,
      matchedRule: null,
      overridden: false,
    };
  }

  if (surface === "popup" && !config.applyInPopup) {
    return {
      serviceId: fallbackServiceId,
      serviceName: fallbackMeta?.name ?? null,
      detectedLangCode: detection.code,
      matchedRule: null,
      overridden: false,
    };
  }

  if (surface === "main" && !config.applyInMain) {
    return {
      serviceId: fallbackServiceId,
      serviceName: fallbackMeta?.name ?? null,
      detectedLangCode: detection.code,
      matchedRule: null,
      overridden: false,
    };
  }

  if (!detection.code) {
    return {
      serviceId: fallbackServiceId,
      serviceName: fallbackMeta?.name ?? null,
      detectedLangCode: null,
      matchedRule: null,
      overridden: false,
    };
  }

  const matchedRule =
    config.rules.find(
      (rule) => rule.enabled && langCodesMatch(rule.sourceLangCode, detection.code ?? "")
    ) ?? null;

  if (!matchedRule) {
    return {
      serviceId: fallbackServiceId,
      serviceName: fallbackMeta?.name ?? null,
      detectedLangCode: detection.code,
      matchedRule: null,
      overridden: false,
    };
  }

  const targetService = availableTranslators.find((s) => s.id === matchedRule.serviceId);
  if (!targetService) {
    return {
      serviceId: fallbackServiceId,
      serviceName: fallbackMeta?.name ?? null,
      detectedLangCode: detection.code,
      matchedRule: null,
      overridden: false,
    };
  }

  return {
    serviceId: targetService.id,
    serviceName: targetService.name,
    detectedLangCode: detection.code,
    matchedRule,
    overridden: targetService.id !== fallbackServiceId,
  };
}

export function findPreferredServiceForPreset(
  preset: RecommendedRoutePreset,
  services: readonly ServiceMeta[]
): ServiceMeta | null {
  for (const kw of preset.preferredServiceKeywords) {
    const found = services.find((svc) => svc.name.toLowerCase().includes(kw));
    if (found) return found;
  }
  return null;
}

export function upsertSourceLanguageRule(
  rules: readonly SourceLanguageRouteRule[],
  sourceLangCode: string,
  serviceId: number
): SourceLanguageRouteRule[] {
  const norm = normalizeLangCode(sourceLangCode);
  if (!norm) return [...rules];

  const existingIdx = rules.findIndex((r) => langCodesMatch(r.sourceLangCode, norm));
  if (existingIdx >= 0) {
    return rules.map((r, i) =>
      i === existingIdx ? { ...r, sourceLangCode: norm, serviceId, enabled: true } : r
    );
  }
  return [
    ...rules,
    {
      id: `route-${norm}-${Date.now().toString(36)}`,
      sourceLangCode: norm,
      serviceId,
      enabled: true,
    },
  ];
}

export function sanitizeSourceLanguageRoutingConfig(
  raw: Partial<SourceLanguageRoutingConfig> | null | undefined
): SourceLanguageRoutingConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SOURCE_LANGUAGE_ROUTING_CONFIG, rules: [] };
  }
  const rules: SourceLanguageRouteRule[] = Array.isArray(raw.rules)
    ? raw.rules
        .filter(
          (r): r is SourceLanguageRouteRule =>
            Boolean(r) &&
            typeof r === "object" &&
            typeof r.sourceLangCode === "string" &&
            r.sourceLangCode.trim().length > 0 &&
            typeof r.serviceId === "number" &&
            Number.isFinite(r.serviceId)
        )
        .map((r, idx) => ({
          id: typeof r.id === "string" && r.id.trim() ? r.id : `route-${idx}-${r.sourceLangCode}`,
          sourceLangCode: normalizeLangCode(r.sourceLangCode),
          serviceId: r.serviceId,
          enabled: r.enabled !== false,
        }))
    : [];

  return {
    enabled: raw.enabled !== false,
    applyInMain: raw.applyInMain !== false,
    applyInPopup: raw.applyInPopup !== false,
    rules,
    updatedAt:
      typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  };
}

export function loadStoredSourceLanguageRouting(): SourceLanguageRoutingConfig | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SOURCE_LANG_ROUTING_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return sanitizeSourceLanguageRoutingConfig(parsed as Partial<SourceLanguageRoutingConfig>);
  } catch {
    return null;
  }
}

export function saveStoredSourceLanguageRouting(
  config: SourceLanguageRoutingConfig
): SourceLanguageRoutingConfig {
  const stamped = sanitizeSourceLanguageRoutingConfig({
    ...config,
    updatedAt: config.updatedAt && config.updatedAt > 0 ? config.updatedAt : Date.now(),
  });
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SOURCE_LANG_ROUTING_STORAGE_KEY, JSON.stringify(stamped));
    } catch {
      // Ignore storage error
    }
  }
  return stamped;
}

/**
 * Picks the freshest source-language routing configuration between hydrated Zustand options
 * and cross-window localStorage so warm Tauri popup windows immediately pick up edits made
 * in Settings (including rule deletion or disabling routing).
 */
export function resolveActiveSourceLanguageRouting(
  optionsCfg: SourceLanguageRoutingConfig | null | undefined,
  storedCfg: SourceLanguageRoutingConfig | null | undefined = loadStoredSourceLanguageRouting()
): SourceLanguageRoutingConfig {
  const opt = optionsCfg ? sanitizeSourceLanguageRoutingConfig(optionsCfg) : null;
  const stored = storedCfg ? sanitizeSourceLanguageRoutingConfig(storedCfg) : null;

  if (opt && stored) {
    const optTs = opt.updatedAt ?? 0;
    const storedTs = stored.updatedAt ?? 0;
    if (storedTs > optTs) return stored;
    if (optTs > storedTs) return opt;
    // Equal/legacy timestamps: prefer whichever has rules, else stored
    return opt.rules.length > 0 ? opt : stored;
  }
  return stored ?? opt ?? { ...DEFAULT_SOURCE_LANGUAGE_ROUTING_CONFIG, rules: [] };
}
