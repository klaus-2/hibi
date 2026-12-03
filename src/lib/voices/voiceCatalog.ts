import type {
  NativeVoiceDescriptor,
  ServerVoicesResponse,
  VoiceCategory,
  VoiceDiscoveryBackend,
  VoiceFilterState,
  VoiceGender,
  VoiceOrigin,
  VoicePreferences,
  VoiceQuality,
} from "./voiceTypes";

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  defaultVoiceId: null,
  voiceByLanguage: {},
  preferredGender: "any",
  rate: 1.0,
  pitch: 1.0,
  volume: 1.0,
  preferLocalOffline: true,
  autoMatchLanguage: true,
};

export const VOICE_GENDER_LABELS: Record<VoiceGender, string> = {
  female: "Feminina",
  male: "Masculina",
  neutral: "Neutra",
  unknown: "Não informado",
};

export const VOICE_QUALITY_LABELS: Record<VoiceQuality, string> = {
  neural: "Neural",
  enhanced: "Aprimorada",
  standard: "Padrão",
};

export const VOICE_CATEGORY_LABELS: Record<VoiceCategory, string> = {
  onecore: "OneCore",
  sapi5: "SAPI 5",
  avspeech: "AVSpeech",
  espeak: "eSpeak-NG",
  "web-speech": "Web Speech",
  builtin: "Local",
};

const WINDOWS_LCID_TO_BCP47: Readonly<Record<number, string>> = {
  0x0401: "ar-SA",
  0x0c01: "ar-EG",
  0x0402: "bg-BG",
  0x0403: "ca-ES",
  0x0404: "zh-TW",
  0x0804: "zh-CN",
  0x0c04: "zh-HK",
  0x1004: "zh-SG",
  0x0405: "cs-CZ",
  0x0406: "da-DK",
  0x0407: "de-DE",
  0x0807: "de-CH",
  0x0c07: "de-AT",
  0x0408: "el-GR",
  0x0409: "en-US",
  0x0809: "en-GB",
  0x0c09: "en-AU",
  0x1009: "en-CA",
  0x1409: "en-NZ",
  0x1809: "en-IE",
  0x4009: "en-IN",
  0x040a: "es-ES",
  0x0c0a: "es-ES",
  0x080a: "es-MX",
  0x2c0a: "es-AR",
  0x240a: "es-CO",
  0x340a: "es-CL",
  0x540a: "es-US",
  0x040b: "fi-FI",
  0x040c: "fr-FR",
  0x080c: "fr-BE",
  0x0c0c: "fr-CA",
  0x100c: "fr-CH",
  0x040d: "he-IL",
  0x040e: "hu-HU",
  0x0410: "it-IT",
  0x0411: "ja-JP",
  0x0412: "ko-KR",
  0x0413: "nl-NL",
  0x0813: "nl-BE",
  0x0414: "nb-NO",
  0x0415: "pl-PL",
  0x0416: "pt-BR",
  0x0816: "pt-PT",
  0x0418: "ro-RO",
  0x0419: "ru-RU",
  0x041a: "hr-HR",
  0x041b: "sk-SK",
  0x041d: "sv-SE",
  0x041e: "th-TH",
  0x041f: "tr-TR",
  0x0421: "id-ID",
  0x0422: "uk-UA",
  0x0424: "sl-SI",
  0x0426: "lv-LV",
  0x0427: "lt-LT",
  0x0429: "fa-IR",
  0x042a: "vi-VN",
  0x0439: "hi-IN",
  0x043e: "ms-MY",
};

/**
 * Converts a Windows SAPI hex LCID attribute (e.g. `"416"`, `"0409"`, `"416;409"`) to canonical BCP-47.
 */
export function lcidHexToBcp47(rawAttr: string | undefined | null): string {
  const raw = String(rawAttr ?? "").trim();
  if (!raw) return "en-US";
  for (const part of raw.split(/[;,\s]+/)) {
    const clean = part.trim().replace(/^0x/i, "");
    if (!clean || !/^[0-9a-fA-F]+$/.test(clean)) continue;
    const lcid = Number.parseInt(clean, 16);
    if (Number.isFinite(lcid) && lcid in WINDOWS_LCID_TO_BCP47) {
      return WINDOWS_LCID_TO_BCP47[lcid];
    }
  }
  return "en-US";
}

/**
 * Classifies whether a Windows SAPI token belongs to modern OneCore or classic SAPI 5 Desktop.
 */
export function inferWindowsVoiceCategory(
  tokenId: string,
  providerLabel?: string | null
): "onecore" | "sapi5" {
  const hay = `${tokenId} ${providerLabel ?? ""}`.toLowerCase();
  if (hay.includes("speech_onecore") || hay.includes("onecore") || hay.includes("mstts_v110")) {
    return "onecore";
  }
  return "sapi5";
}

/**
 * Logarithmic rate mapping matching Rust `native_voices::rate_to_sapi_rate` (`0.5..2.0` -> `-10..10`).
 */
export function rateToSapiRate(rate: number): number {
  const clamped = Number.isFinite(rate) ? Math.min(2.0, Math.max(0.5, rate)) : 1.0;
  return Math.max(-10, Math.min(10, Math.round((Math.log(clamped) / Math.LN2) * 10)));
}

/**
 * Logarithmic pitch mapping matching Rust `native_voices::pitch_to_sapi_pitch` (`0.5..2.0` -> `-10..10`).
 */
export function pitchToSapiPitch(pitch: number): number {
  const clamped = Number.isFinite(pitch) ? Math.min(2.0, Math.max(0.5, pitch)) : 1.0;
  return Math.max(-10, Math.min(10, Math.round((Math.log(clamped) / Math.LN2) * 10)));
}

/**
 * Volume mapping matching Rust `native_voices::volume_to_sapi_volume` (`0.0..1.0` -> `0..100`).
 */
export function volumeToSapiVolume(volume: number): number {
  const clamped = Number.isFinite(volume) ? Math.min(1.0, Math.max(0.0, volume)) : 1.0;
  return Math.max(0, Math.min(100, Math.round(clamped * 100)));
}

const KNOWN_FEMALE_TOKENS = new Set([
  "maria",
  "francisca",
  "thalita",
  "raquel",
  "luciana",
  "joana",
  "fernanda",
  "helena",
  "laura",
  "sabina",
  "monica",
  "paulina",
  "elvira",
  "dalia",
  "paloma",
  "aria",
  "jenny",
  "emma",
  "sonia",
  "libby",
  "natasha",
  "clara",
  "zira",
  "hazel",
  "susan",
  "catherine",
  "samantha",
  "karen",
  "moira",
  "tessa",
  "fiona",
  "victoria",
  "allison",
  "ava",
  "zoe",
  "siri female",
  "hortense",
  "julie",
  "denise",
  "amelie",
  "audrey",
  "celine",
  "sylvie",
  "hedda",
  "katja",
  "amala",
  "anna",
  "petra",
  "vicki",
  "elsa",
  "isabella",
  "alice",
  "federica",
  "haruka",
  "ayumi",
  "sayaka",
  "nanami",
  "kyoko",
  "o-ren",
  "heami",
  "sunhi",
  "yuna",
  "sora",
  "huihui",
  "yaoyao",
  "xiaoxiao",
  "xiaoyi",
  "tingting",
  "sinji",
  "meijia",
  "irina",
  "svetlana",
  "milena",
  "katya",
  "paulina",
  "zofia",
  "agnieszka",
  "emel",
  "yelda",
  "swara",
  "lekha",
  "salma",
  "mariam",
  "laila",
  "colette",
  "fenna",
  "ellen",
  "claire",
  "nora",
  "alva",
  "klara",
  "sofie",
  "female",
  "woman",
  "girl",
  "feminina",
]);

const KNOWN_MALE_TOKENS = new Set([
  "daniel",
  "antonio",
  "duarte",
  "felipe",
  "humberto",
  "fabio",
  "david",
  "mark",
  "george",
  "james",
  "richard",
  "sean",
  "guy",
  "andrew",
  "brian",
  "ryan",
  "william",
  "liam",
  "alex",
  "fred",
  "oliver",
  "arthur",
  "aaron",
  "nicky",
  "pablo",
  "raul",
  "alvaro",
  "jorge",
  "juan",
  "diego",
  "carlos",
  "tomas",
  "paul",
  "henri",
  "thomas",
  "nicolas",
  "antoine",
  "claude",
  "stefan",
  "conrad",
  "killian",
  "markus",
  "yannick",
  "cosimo",
  "luca",
  "diego",
  "giuseppe",
  "ichiro",
  "keita",
  "otoya",
  "hattori",
  "injoon",
  "hyunsu",
  "kangkang",
  "yunxi",
  "yunyang",
  "yunjian",
  "pavel",
  "dmitry",
  "yuri",
  "adam",
  "marek",
  "ahmet",
  "madhur",
  "rishi",
  "hamed",
  "maged",
  "tarik",
  "maarten",
  "xander",
  "finn",
  "oskar",
  "male",
  "man",
  "boy",
  "masculina",
]);

const KNOWN_NEUTRAL_TOKENS = new Set([
  "neutral",
  "neutra",
  "alloy",
  "system",
  "espeak",
  "default",
  "robot",
]);

/**
 * Normalizes any locale string (`pt_BR`, `en-gb`, `zh_hans_cn`, `ja`) to canonical BCP-47.
 */
export function normalizeBcp47Locale(raw: string | undefined | null): string {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/_/g, "-")
    .replace(/[^a-zA-Z0-9-]/g, "");
  if (!cleaned) return "en-US";

  const parts = cleaned.split("-").filter(Boolean);
  if (parts.length === 0) return "en-US";

  const normalized: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i === 0) {
      normalized.push(part.toLowerCase());
    } else if (part.length === 4) {
      // ISO 15924 script subtag (e.g. Hans, Hant, Latn)
      normalized.push(part[0].toUpperCase() + part.slice(1).toLowerCase());
    } else if (part.length === 2 || /^\d{3}$/.test(part)) {
      // ISO 3166-1 alpha-2 region or UN M.49 numeric region
      normalized.push(part.toUpperCase());
    } else {
      normalized.push(part.toLowerCase());
    }
  }
  return normalized.join("-");
}

export function extractBaseLanguage(locale: string): string {
  const norm = normalizeBcp47Locale(locale);
  return norm.split("-")[0].toLowerCase();
}

export function extractRegionSubtag(locale: string): string | null {
  const parts = normalizeBcp47Locale(locale).split("-");
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (/^[A-Z]{2}$/.test(p) || /^\d{3}$/.test(p)) {
      return p;
    }
  }
  return null;
}

/**
 * Deterministically classifies voice gender from explicit OS metadata or well-known
 * Windows/macOS/Linux/Chrome/Neural voice names.
 */
export function inferVoiceGender(
  name: string,
  id: string,
  explicitGender?: string | null
): VoiceGender {
  const exp = String(explicitGender ?? "")
    .trim()
    .toLowerCase();
  if (exp === "female" || exp === "f" || exp === "feminina" || exp === "woman") {
    return "female";
  }
  if (exp === "male" || exp === "m" || exp === "masculina" || exp === "man") {
    return "male";
  }
  if (exp === "neutral" || exp === "neutra" || exp === "n" || exp === "notset") {
    return "neutral";
  }

  const combined = `${name} ${id}`.toLowerCase();

  // eSpeak-NG variant hints (+f1..+f5, +m1..+m7)
  if (/\+f[1-9]\b|\bfemale\b|\(female\)/i.test(combined)) return "female";
  if (/\+m[1-9]\b|\bmale\b|\(male\)/i.test(combined)) return "male";

  // Tokenize words cleanly (splitting on spaces, dashes, underscores, parentheses, dots)
  const tokens = combined
    .split(/[\s\-_.,()/]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  for (const token of tokens) {
    if (KNOWN_FEMALE_TOKENS.has(token)) return "female";
    if (KNOWN_MALE_TOKENS.has(token)) return "male";
  }

  // Neural voice compound suffixes (e.g. pt-BR-FranciscaNeural, en-US-AndrewMultilingualNeural)
  const strippedNeural = combined.replace(/multilingual|neural|online|natural|desktop|mobile/g, " ");
  const neuralTokens = strippedNeural
    .split(/[\s\-_.,()/]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  for (const token of neuralTokens) {
    if (KNOWN_FEMALE_TOKENS.has(token)) return "female";
    if (KNOWN_MALE_TOKENS.has(token)) return "male";
  }

  for (const token of tokens) {
    if (KNOWN_NEUTRAL_TOKENS.has(token)) return "neutral";
  }

  return "unknown";
}

export function inferVoiceQuality(name: string, id: string): VoiceQuality {
  const combined = `${name} ${id}`.toLowerCase();
  if (/(neural|natural|wavenet|premium|siri|studio|journey)/.test(combined)) {
    return "neural";
  }
  if (/(enhanced|hd|compact\+|hq|high|onecore)/.test(combined)) {
    return "enhanced";
  }
  return "standard";
}

/**
 * Builds a canonical NativeVoiceDescriptor from raw fields.
 */
export function buildVoiceDescriptor(input: {
  id: string;
  name: string;
  locale: string;
  explicitGender?: string | null;
  localService: boolean;
  isDefault?: boolean;
  origin: VoiceOrigin;
  providerLabel: string;
  quality?: VoiceQuality;
  category?: VoiceCategory;
  vendor?: string;
  age?: string;
}): NativeVoiceDescriptor {
  const locale = normalizeBcp47Locale(input.locale);
  const id = input.id.trim() || `${input.origin}:${input.name.trim()}:${locale}`;
  const name = input.name.trim() || id;
  return {
    id,
    name,
    locale,
    language: extractBaseLanguage(locale),
    region: extractRegionSubtag(locale),
    gender: inferVoiceGender(name, id, input.explicitGender),
    localService: input.localService,
    isDefault: Boolean(input.isDefault),
    origin: input.origin,
    quality: input.quality ?? inferVoiceQuality(name, id),
    providerLabel: input.providerLabel,
    ...(input.category ? { category: input.category } : {}),
    ...(input.vendor ? { vendor: input.vendor } : {}),
    ...(input.age ? { age: input.age } : {}),
  };
}

/**
 * Parses `say -v ?` output on macOS into NativeVoiceDescriptor items.
 * Example line:
 *   "Luciana             pt_BR    # Olá, meu nome é Luciana..."
 */
export function parseMacOsSayVoices(stdout: string): NativeVoiceDescriptor[] {
  const out: NativeVoiceDescriptor[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(.+?)\s+([a-z]{2,3}[_-][A-Za-z0-9_-]+)\s+#/);
    if (!match) continue;
    const name = match[1].trim();
    const locale = normalizeBcp47Locale(match[2]);
    out.push(
      buildVoiceDescriptor({
        id: `macos:${name}:${locale}`,
        name,
        locale,
        localService: true,
        isDefault: false,
        origin: "os-macos",
        providerLabel: "macOS AVSpeech",
      })
    );
  }
  return out;
}

/**
 * Parses `espeak-ng --voices` or `espeak --voices` stdout on Linux.
 * Example:
 *   "Pty Language       Age/Gender VoiceName          File                 Other Languages"
 *   " 5  pt-br          --/M       Portuguese_(Brazil) roa/pt-BR            (pt 5)"
 */
export function parseEspeakNgVoices(stdout: string): NativeVoiceDescriptor[] {
  const out: NativeVoiceDescriptor[] = [];
  const lines = stdout.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("Pty ")) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 5) continue;
    const rawLang = cols[1];
    const ageGender = cols[2];
    const voiceName = cols[3].replace(/_/g, " ");
    const fileId = cols[4];
    const genderPart = ageGender.includes("/") ? ageGender.split("/")[1] : "";
    const locale = normalizeBcp47Locale(rawLang);
    out.push(
      buildVoiceDescriptor({
        id: `espeak:${fileId}`,
        name: voiceName,
        locale,
        explicitGender: genderPart,
        localService: true,
        isDefault: false,
        origin: "os-linux",
        providerLabel: "Linux eSpeak-NG",
        quality: "standard",
      })
    );
  }
  return out;
}

/**
 * Parses JSON array emitted by PowerShell `System.Speech.Synthesis.SpeechSynthesizer` on Windows.
 */
export function parseWindowsSapiVoices(rawJson: string): NativeVoiceDescriptor[] {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    const arr = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? [parsed] : [];
    const out: NativeVoiceDescriptor[] = [];
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const name = typeof obj.Name === "string" ? obj.Name.trim() : "";
      const id = typeof obj.Id === "string" && obj.Id.trim() ? obj.Id.trim() : name;
      const rawCulture = typeof obj.Culture === "string" ? obj.Culture.trim() : "";
      const rawLangAttr = typeof obj.Language === "string" ? obj.Language.trim() : "";
      const culture = rawCulture || (rawLangAttr ? lcidHexToBcp47(rawLangAttr) : "en-US");
      const gender = typeof obj.Gender === "string" ? obj.Gender : null;
      const vendor = typeof obj.Vendor === "string" && obj.Vendor.trim() ? obj.Vendor.trim() : undefined;
      const age = typeof obj.Age === "string" && obj.Age.trim() ? obj.Age.trim() : undefined;
      const explicitCategory =
        obj.Category === "onecore" || obj.Category === "sapi5"
          ? obj.Category
          : inferWindowsVoiceCategory(id);
      if (!name) continue;
      out.push(
        buildVoiceDescriptor({
          id,
          name,
          locale: culture,
          explicitGender: gender,
          localService: true,
          isDefault: typeof obj.IsDefault === "boolean" ? obj.IsDefault : out.length === 0,
          origin: "os-windows",
          providerLabel:
            explicitCategory === "onecore"
              ? "Windows OneCore (SAPI)"
              : "Windows SAPI 5",
          quality:
            explicitCategory === "onecore" && inferVoiceQuality(name, id) === "standard"
              ? "enhanced"
              : inferVoiceQuality(name, id),
          category: explicitCategory,
          vendor,
          age,
        })
      );
    }
    return out;
  } catch {
    return [];
  }
}

const VALID_ORIGINS = new Set<VoiceOrigin>([
  "web-speech",
  "os-windows",
  "os-macos",
  "os-linux",
  "os-builtin",
]);

const VALID_CATEGORIES = new Set<VoiceCategory>([
  "onecore",
  "sapi5",
  "avspeech",
  "espeak",
  "web-speech",
  "builtin",
]);

const VALID_BACKENDS = new Set<VoiceDiscoveryBackend>([
  "rust-sapi-com",
  "rust-macos-say",
  "rust-linux-espeak",
  "server-os",
  "web-speech",
  "builtin",
]);

/**
 * Validates and normalizes a payload emitted by Rust `list_native_voices` or `/api/voices`.
 */
export function parseRustNativeVoicesResponse(raw: unknown): ServerVoicesResponse | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.voices)) return null;

  const platform = typeof obj.platform === "string" && obj.platform.trim() ? obj.platform.trim() : "unknown";
  const engine = typeof obj.engine === "string" && obj.engine.trim() ? obj.engine.trim() : "Rust Native Voice";
  const rawBackend = typeof obj.backend === "string" ? obj.backend : "";
  const backend: VoiceDiscoveryBackend = VALID_BACKENDS.has(rawBackend as VoiceDiscoveryBackend)
    ? (rawBackend as VoiceDiscoveryBackend)
    : platform === "win32"
      ? "rust-sapi-com"
      : platform === "darwin"
        ? "rust-macos-say"
        : "rust-linux-espeak";

  const voices: NativeVoiceDescriptor[] = [];
  for (const item of obj.voices) {
    if (!item || typeof item !== "object") continue;
    const v = item as Record<string, unknown>;
    const id = typeof v.id === "string" ? v.id.trim() : "";
    const name = typeof v.name === "string" ? v.name.trim() : "";
    if (!id || !name) continue;
    const rawOrigin = typeof v.origin === "string" ? v.origin : "os-windows";
    const origin: VoiceOrigin = VALID_ORIGINS.has(rawOrigin as VoiceOrigin)
      ? (rawOrigin as VoiceOrigin)
      : "os-windows";
    const rawCat = typeof v.category === "string" ? v.category : undefined;
    const category: VoiceCategory | undefined =
      rawCat && VALID_CATEGORIES.has(rawCat as VoiceCategory)
        ? (rawCat as VoiceCategory)
        : origin === "os-windows"
          ? inferWindowsVoiceCategory(id, typeof v.providerLabel === "string" ? v.providerLabel : null)
          : undefined;
    const rawQuality = typeof v.quality === "string" ? v.quality : undefined;
    const quality: VoiceQuality | undefined =
      rawQuality === "neural" || rawQuality === "enhanced" || rawQuality === "standard"
        ? rawQuality
        : undefined;

    voices.push(
      buildVoiceDescriptor({
        id,
        name,
        locale: typeof v.locale === "string" ? v.locale : "en-US",
        explicitGender: typeof v.gender === "string" ? v.gender : null,
        localService: typeof v.localService === "boolean" ? v.localService : true,
        isDefault: Boolean(v.isDefault),
        origin,
        providerLabel:
          typeof v.providerLabel === "string" && v.providerLabel.trim()
            ? v.providerLabel.trim()
            : engine,
        quality,
        category,
        vendor: typeof v.vendor === "string" && v.vendor.trim() ? v.vendor.trim() : undefined,
        age: typeof v.age === "string" && v.age.trim() ? v.age.trim() : undefined,
      })
    );
  }

  const oneCoreCount =
    typeof obj.oneCoreCount === "number" && Number.isFinite(obj.oneCoreCount)
      ? obj.oneCoreCount
      : voices.filter((v) => v.category === "onecore").length;
  const sapi5Count =
    typeof obj.sapi5Count === "number" && Number.isFinite(obj.sapi5Count)
      ? obj.sapi5Count
      : voices.filter((v) => v.category === "sapi5").length;
  const elapsedMs =
    typeof obj.elapsedMs === "number" && Number.isFinite(obj.elapsedMs) ? Math.max(0, obj.elapsedMs) : 0;

  return {
    platform,
    engine,
    backend,
    nativeDiscovered: typeof obj.nativeDiscovered === "boolean" ? obj.nativeDiscovered : voices.length > 0,
    oneCoreCount,
    sapi5Count,
    elapsedMs,
    voices: dedupeAndSortVoices(voices),
  };
}

/**
 * Curated cross-platform fallback profiles surfaced ONLY when neither the browser
 * Web Speech API nor OS CLI synthesizers expose any voices (e.g. headless containers).
 */
export const FALLBACK_BUILTIN_VOICES: ReadonlyArray<NativeVoiceDescriptor> = [
  buildVoiceDescriptor({
    id: "system:pt-BR:francisca",
    name: "Francisca (Brasil)",
    locale: "pt-BR",
    explicitGender: "female",
    localService: true,
    isDefault: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:pt-BR:antonio",
    name: "Antônio (Brasil)",
    locale: "pt-BR",
    explicitGender: "male",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:pt-PT:raquel",
    name: "Raquel (Portugal)",
    locale: "pt-PT",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "enhanced",
  }),
  buildVoiceDescriptor({
    id: "system:en-US:aria",
    name: "Aria (United States)",
    locale: "en-US",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:en-US:andrew",
    name: "Andrew (United States)",
    locale: "en-US",
    explicitGender: "male",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:en-GB:sonia",
    name: "Sonia (United Kingdom)",
    locale: "en-GB",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "enhanced",
  }),
  buildVoiceDescriptor({
    id: "system:es-ES:elvira",
    name: "Elvira (España)",
    locale: "es-ES",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:es-MX:jorge",
    name: "Jorge (México)",
    locale: "es-MX",
    explicitGender: "male",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "enhanced",
  }),
  buildVoiceDescriptor({
    id: "system:fr-FR:denise",
    name: "Denise (France)",
    locale: "fr-FR",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:de-DE:conrad",
    name: "Conrad (Deutschland)",
    locale: "de-DE",
    explicitGender: "male",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:it-IT:isabella",
    name: "Isabella (Italia)",
    locale: "it-IT",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "enhanced",
  }),
  buildVoiceDescriptor({
    id: "system:ja-JP:nanami",
    name: "Nanami (日本語)",
    locale: "ja-JP",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:ja-JP:keita",
    name: "Keita (日本語)",
    locale: "ja-JP",
    explicitGender: "male",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:ko-KR:sunhi",
    name: "SunHi (한국어)",
    locale: "ko-KR",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:zh-CN:xiaoxiao",
    name: "Xiaoxiao (中文)",
    locale: "zh-CN",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "neural",
  }),
  buildVoiceDescriptor({
    id: "system:ru-RU:dmitry",
    name: "Dmitry (Русский)",
    locale: "ru-RU",
    explicitGender: "male",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "enhanced",
  }),
  buildVoiceDescriptor({
    id: "system:ar-SA:salma",
    name: "Salma (العربية)",
    locale: "ar-SA",
    explicitGender: "female",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "enhanced",
  }),
  buildVoiceDescriptor({
    id: "system:en-US:alloy-neutral",
    name: "System Neutral (Global)",
    locale: "en-US",
    explicitGender: "neutral",
    localService: true,
    origin: "os-builtin",
    providerLabel: "VoiceSupport Local",
    quality: "standard",
  }),
];

/**
 * Deduplicates voices by ID and (name + locale), preserving higher-priority real voices first.
 */
export function dedupeAndSortVoices(
  voices: ReadonlyArray<NativeVoiceDescriptor>
): NativeVoiceDescriptor[] {
  const seenIds = new Set<string>();
  const seenNameLocale = new Set<string>();
  const unique: NativeVoiceDescriptor[] = [];

  for (const voice of voices) {
    const normId = voice.id.trim().toLowerCase();
    const nameKey = `${voice.name.trim().toLowerCase()}::${voice.locale.toLowerCase()}`;
    if (!normId || seenIds.has(normId) || seenNameLocale.has(nameKey)) continue;
    seenIds.add(normId);
    seenNameLocale.add(nameKey);
    unique.push(voice);
  }

  const qualityRank: Record<VoiceQuality, number> = {
    neural: 3,
    enhanced: 2,
    standard: 1,
  };

  return unique.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    const locCmp = a.locale.localeCompare(b.locale);
    if (locCmp !== 0) return locCmp;
    const qDiff = qualityRank[b.quality] - qualityRank[a.quality];
    if (qDiff !== 0) return qDiff;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Multi-tier deterministic voice resolution algorithm for a target language/locale.
 */
export function resolveBestVoiceForLanguage(
  voices: ReadonlyArray<NativeVoiceDescriptor>,
  targetLangOrLocale: string | undefined | null,
  prefs: VoicePreferences,
  explicitVoiceIdOverride?: string | null
): NativeVoiceDescriptor | null {
  if (voices.length === 0) return null;

  const byId = new Map<string, NativeVoiceDescriptor>();
  for (const v of voices) {
    byId.set(v.id, v);
  }

  // 0. Explicit per-call override (e.g. auditioning a specific voice)
  if (explicitVoiceIdOverride && byId.has(explicitVoiceIdOverride)) {
    return byId.get(explicitVoiceIdOverride) ?? null;
  }

  const cleanTarget = String(targetLangOrLocale ?? "").trim();
  const hasSpecificTarget = cleanTarget.length > 0 && cleanTarget.toLowerCase() !== "auto";
  const normTarget = hasSpecificTarget ? normalizeBcp47Locale(cleanTarget) : "";
  const baseLang = hasSpecificTarget ? extractBaseLanguage(normTarget) : "";

  // 1. Explicit per-locale override (e.g. "pt-BR" -> voiceId)
  if (hasSpecificTarget) {
    const exactOverrideId = prefs.voiceByLanguage[normTarget];
    if (exactOverrideId && byId.has(exactOverrideId)) {
      return byId.get(exactOverrideId) ?? null;
    }
    // 2. Explicit per-base-language override (e.g. "pt" -> voiceId)
    const baseOverrideId = prefs.voiceByLanguage[baseLang];
    if (baseOverrideId && byId.has(baseOverrideId)) {
      return byId.get(baseOverrideId) ?? null;
    }
    // Also check if user bound a sibling locale for the same base language (e.g. bound "pt-BR" and query is "pt")
    for (const [k, vid] of Object.entries(prefs.voiceByLanguage)) {
      if (extractBaseLanguage(k) === baseLang && byId.has(vid)) {
        return byId.get(vid) ?? null;
      }
    }
  }

  // 3. Global default override when auto-matching is disabled
  if (!prefs.autoMatchLanguage && prefs.defaultVoiceId && byId.has(prefs.defaultVoiceId)) {
    return byId.get(prefs.defaultVoiceId) ?? null;
  }

  // 4. Score candidates for target language
  if (hasSpecificTarget) {
    let bestVoice: NativeVoiceDescriptor | null = null;
    let bestScore = -1;

    for (const v of voices) {
      const exactLocale = v.locale.toLowerCase() === normTarget.toLowerCase();
      const sameLang = v.language.toLowerCase() === baseLang;
      if (!exactLocale && !sameLang) continue;

      let score = exactLocale ? 100 : 65;
      if (prefs.preferredGender !== "any" && v.gender === prefs.preferredGender) {
        score += 25;
      }
      if (v.quality === "neural") score += 18;
      else if (v.quality === "enhanced") score += 10;

      if (prefs.preferLocalOffline && v.localService) {
        score += 15;
      }
      if (v.isDefault) score += 6;
      if (prefs.defaultVoiceId && v.id === prefs.defaultVoiceId) {
        score += 12;
      }

      if (score > bestScore) {
        bestScore = score;
        bestVoice = v;
      }
    }
    if (bestVoice) return bestVoice;
  }

  // 5. Global fallback voice -> OS default -> first available
  if (prefs.defaultVoiceId && byId.has(prefs.defaultVoiceId)) {
    return byId.get(prefs.defaultVoiceId) ?? null;
  }
  return voices.find((v) => v.isDefault) ?? voices[0] ?? null;
}

export function filterVoices(
  voices: ReadonlyArray<NativeVoiceDescriptor>,
  filter: VoiceFilterState
): NativeVoiceDescriptor[] {
  const q = filter.query.trim().toLowerCase();
  const localeFilter = filter.locale.trim().toLowerCase();

  return voices.filter((v) => {
    if (filter.localOnly && !v.localService) return false;
    if (filter.gender !== "all" && v.gender !== filter.gender) return false;
    if (localeFilter && localeFilter !== "all") {
      const matchExact = v.locale.toLowerCase() === localeFilter;
      const matchLang = v.language.toLowerCase() === localeFilter;
      if (!matchExact && !matchLang) return false;
    }
    if (q) {
      const catLabel = v.category ? VOICE_CATEGORY_LABELS[v.category] : "";
      const hay = `${v.name} ${v.id} ${v.locale} ${v.providerLabel} ${v.category ?? ""} ${catLabel} ${v.vendor ?? ""} ${VOICE_GENDER_LABELS[v.gender]}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function extractUniqueLocales(voices: ReadonlyArray<NativeVoiceDescriptor>): string[] {
  const set = new Set<string>();
  for (const v of voices) {
    set.add(v.locale);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

const SAMPLE_PHRASES: Record<string, string> = {
  pt: "Olá! Esta é uma amostra da voz nativa selecionada no Hibi.",
  en: "Hello! This is a preview of the selected native system voice in Hibi.",
  es: "¡Hola! Esta es una muestra de la voz nativa seleccionada en Hibi.",
  fr: "Bonjour ! Ceci est un aperçu de la voix native sélectionnée dans Hibi.",
  de: "Hallo! Dies ist eine Hörprobe der ausgewählten Systemstimme in Hibi.",
  it: "Ciao! Questa è un'anteprima della voce nativa selezionata in Hibi.",
  ja: "こんにちは！これはHibiで選択されたネイティブ音声のプレビューです。",
  ko: "안녕하세요! Hibi에서 선택한 기본 음성의 미리듣기입니다.",
  zh: "你好！这是 Hibi 中所选原生语音的试听示例。",
  ru: "Привет! Это образец выбранного системного голоса в Hibi.",
  ar: "مرحباً! هذه معاينة للصوت الأصلي المحدد في Hibi.",
  nl: "Hallo! Dit is een voorbeeld van de geselecteerde systeemstem in Hibi.",
  pl: "Cześć! To jest próbka wybranego głosu systemowego w Hibi.",
  tr: "Merhaba! Bu, Hibi'de seçilen yerel sistem sesinin bir önizlemesidir.",
  hi: "नमस्ते! यह Hibi में चयनित नेटिव सिस्टम आवाज़ का पूर्वावलोकन है।",
  uk: "Привіт! Це зразок вибраного системного голосу в Hibi.",
};

export function getSamplePhraseForLocale(locale: string): string {
  const base = extractBaseLanguage(locale);
  return SAMPLE_PHRASES[base] ?? SAMPLE_PHRASES.en;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Number(Math.min(max, Math.max(min, value)).toFixed(2));
}

export function sanitizeVoicePreferences(raw: unknown): VoicePreferences {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_VOICE_PREFERENCES, voiceByLanguage: {} };
  }
  const obj = raw as Record<string, unknown>;
  const validGenders = new Set(["any", "female", "male", "neutral", "unknown"]);
  const rawGender = typeof obj.preferredGender === "string" ? obj.preferredGender : "any";
  const preferredGender = validGenders.has(rawGender)
    ? (rawGender as VoicePreferences["preferredGender"])
    : "any";

  const voiceByLanguage: Record<string, string> = {};
  if (obj.voiceByLanguage && typeof obj.voiceByLanguage === "object") {
    for (const [k, v] of Object.entries(obj.voiceByLanguage as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim() && k.trim()) {
        voiceByLanguage[normalizeBcp47Locale(k)] = v.trim();
      }
    }
  }

  return {
    defaultVoiceId:
      typeof obj.defaultVoiceId === "string" && obj.defaultVoiceId.trim()
        ? obj.defaultVoiceId.trim()
        : null,
    voiceByLanguage,
    preferredGender,
    rate: clampNumber(obj.rate, 0.5, 2.0, DEFAULT_VOICE_PREFERENCES.rate),
    pitch: clampNumber(obj.pitch, 0.5, 2.0, DEFAULT_VOICE_PREFERENCES.pitch),
    volume: clampNumber(obj.volume, 0.0, 1.0, DEFAULT_VOICE_PREFERENCES.volume),
    preferLocalOffline:
      typeof obj.preferLocalOffline === "boolean"
        ? obj.preferLocalOffline
        : DEFAULT_VOICE_PREFERENCES.preferLocalOffline,
    autoMatchLanguage:
      typeof obj.autoMatchLanguage === "boolean"
        ? obj.autoMatchLanguage
        : DEFAULT_VOICE_PREFERENCES.autoMatchLanguage,
  };
}
