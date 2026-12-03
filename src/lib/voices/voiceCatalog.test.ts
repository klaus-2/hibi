import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_VOICE_PREFERENCES,
  FALLBACK_BUILTIN_VOICES,
  buildVoiceDescriptor,
  dedupeAndSortVoices,
  extractBaseLanguage,
  extractUniqueLocales,
  filterVoices,
  getSamplePhraseForLocale,
  inferVoiceGender,
  inferVoiceQuality,
  inferWindowsVoiceCategory,
  lcidHexToBcp47,
  normalizeBcp47Locale,
  parseEspeakNgVoices,
  parseMacOsSayVoices,
  parseRustNativeVoicesResponse,
  parseWindowsSapiVoices,
  pitchToSapiPitch,
  rateToSapiRate,
  resolveBestVoiceForLanguage,
  sanitizeVoicePreferences,
  volumeToSapiVolume,
} from "./voiceCatalog";
import type { VoicePreferences } from "./voiceTypes";

describe("voiceCatalog — BCP-47 normalization, gender & quality inference", () => {
  it("normalizes mixed locale tags to canonical BCP-47", () => {
    assert.equal(normalizeBcp47Locale("pt_br"), "pt-BR");
    assert.equal(normalizeBcp47Locale("EN_us"), "en-US");
    assert.equal(normalizeBcp47Locale("zh_hans_cn"), "zh-Hans-CN");
    assert.equal(normalizeBcp47Locale("ja"), "ja");
    assert.equal(extractBaseLanguage("pt_BR"), "pt");
  });

  it("infers gender accurately across explicit metadata, Windows, macOS, and eSpeak voices", () => {
    assert.equal(inferVoiceGender("AnyVoice", "id", "Female"), "female");
    assert.equal(inferVoiceGender("AnyVoice", "id", "M"), "male");
    assert.equal(inferVoiceGender("Microsoft Maria Desktop - Portuguese(Brazil)", "ms-maria"), "female");
    assert.equal(inferVoiceGender("Microsoft Daniel - Portuguese(Brazil)", "ms-daniel"), "male");
    assert.equal(inferVoiceGender("Microsoft Francisca Online (Natural)", "pt-BR-FranciscaNeural"), "female");
    assert.equal(inferVoiceGender("Microsoft Antonio Online (Natural)", "pt-BR-AntonioNeural"), "male");
    assert.equal(inferVoiceGender("Luciana", "com.apple.voice.enhanced.pt-BR.Luciana"), "female");
    assert.equal(inferVoiceGender("Portuguese (Brazil)", "espeak:roa/pt-BR+f3"), "female");
    assert.equal(inferVoiceGender("Portuguese (Brazil)", "espeak:roa/pt-BR+m2"), "male");
    assert.equal(inferVoiceGender("System Neutral", "system:neutral"), "neutral");
  });

  it("classifies voice quality tiers accurately", () => {
    assert.equal(inferVoiceQuality("Microsoft Aria Online (Natural)", "en-US-AriaNeural"), "neural");
    assert.equal(inferVoiceQuality("Samantha (Enhanced)", "com.apple.voice.enhanced.en-US.Samantha"), "enhanced");
    assert.equal(inferVoiceQuality("eSpeak Portuguese", "espeak:pt-BR"), "standard");
  });
});

describe("voiceCatalog — real OS CLI & SAPI parsers", () => {
  it("parses macOS say -v ? output", () => {
    const sample = [
      "Luciana             pt_BR    # Olá, meu nome é Luciana e sou uma voz brasileira.",
      "Daniel              en_GB    # Hello, my name is Daniel.",
      "Kyoko               ja_JP    # こんにちは、私の名前はKyokoです。",
    ].join("\n");
    const voices = parseMacOsSayVoices(sample);
    assert.equal(voices.length, 3);
    assert.equal(voices[0].name, "Luciana");
    assert.equal(voices[0].locale, "pt-BR");
    assert.equal(voices[0].gender, "female");
    assert.equal(voices[1].locale, "en-GB");
    assert.equal(voices[1].gender, "male");
    assert.equal(voices[2].locale, "ja-JP");
    assert.equal(voices[2].gender, "female");
  });

  it("parses Linux espeak-ng --voices output", () => {
    const sample = [
      "Pty Language       Age/Gender VoiceName          File                 Other Languages",
      " 5  pt-br          --/M       Portuguese_(Brazil) roa/pt-BR            (pt 5)",
      " 5  en-us          --/F       English_(America)   gmw/en-US            (en 3)",
    ].join("\n");
    const voices = parseEspeakNgVoices(sample);
    assert.equal(voices.length, 2);
    assert.equal(voices[0].id, "espeak:roa/pt-BR");
    assert.equal(voices[0].locale, "pt-BR");
    assert.equal(voices[0].gender, "male");
    assert.equal(voices[1].locale, "en-US");
    assert.equal(voices[1].gender, "female");
  });

  it("parses Windows SAPI PowerShell JSON output", () => {
    const json = JSON.stringify([
      { Id: "TTS_MS_PT-BR_MARIA_11.0", Name: "Microsoft Maria Desktop", Culture: "pt-BR", Gender: "Female" },
      { Id: "TTS_MS_EN-US_DAVID_11.0", Name: "Microsoft David Desktop", Culture: "en-US", Gender: "Male" },
    ]);
    const voices = parseWindowsSapiVoices(json);
    assert.equal(voices.length, 2);
    assert.equal(voices[0].id, "TTS_MS_PT-BR_MARIA_11.0");
    assert.equal(voices[0].gender, "female");
    assert.equal(voices[0].isDefault, true);
    assert.equal(voices[1].gender, "male");
    assert.equal(voices[1].locale, "en-US");
  });
});

describe("voiceCatalog — resolution, filtering, deduplication & sanitization", () => {
  it("resolves voices using priority: explicit override > per-locale > per-language > gender preference", () => {
    const voices = dedupeAndSortVoices(FALLBACK_BUILTIN_VOICES);

    // 1. Per-language preference for male Portuguese
    const malePrefs: VoicePreferences = {
      ...DEFAULT_VOICE_PREFERENCES,
      preferredGender: "male",
    };
    const ptMale = resolveBestVoiceForLanguage(voices, "pt-BR", malePrefs);
    assert.equal(ptMale?.id, "system:pt-BR:antonio");

    // 2. Explicit per-locale binding beats gender preference
    const boundPrefs: VoicePreferences = {
      ...malePrefs,
      voiceByLanguage: { "pt-BR": "system:pt-BR:francisca" },
    };
    const ptBound = resolveBestVoiceForLanguage(voices, "pt-BR", boundPrefs);
    assert.equal(ptBound?.id, "system:pt-BR:francisca");

    // 3. Explicit call override beats everything
    const forced = resolveBestVoiceForLanguage(voices, "pt-BR", boundPrefs, "system:ja-JP:keita");
    assert.equal(forced?.id, "system:ja-JP:keita");

    // 4. When autoMatchLanguage is false, global default wins
    const globalPrefs: VoicePreferences = {
      ...DEFAULT_VOICE_PREFERENCES,
      autoMatchLanguage: false,
      defaultVoiceId: "system:en-US:andrew",
    };
    const globalResolved = resolveBestVoiceForLanguage(voices, "fr-FR", globalPrefs);
    assert.equal(globalResolved?.id, "system:en-US:andrew");
  });

  it("filters voices cleanly by search query, locale, gender, and localOnly", () => {
    const remoteVoice = buildVoiceDescriptor({
      id: "cloud:fr-FR:henri",
      name: "Henri Online Neural",
      locale: "fr-FR",
      explicitGender: "male",
      localService: false,
      origin: "web-speech",
      providerLabel: "Cloud",
    });
    const list = dedupeAndSortVoices([...FALLBACK_BUILTIN_VOICES, remoteVoice]);

    const femalePt = filterVoices(list, {
      query: "",
      locale: "pt",
      gender: "female",
      localOnly: true,
    });
    assert.ok(femalePt.length >= 2);
    assert.ok(femalePt.every((v) => v.language === "pt" && v.gender === "female" && v.localService));

    const onlyLocalFr = filterVoices(list, {
      query: "henri",
      locale: "all",
      gender: "all",
      localOnly: true,
    });
    assert.equal(onlyLocalFr.length, 0);

    const locales = extractUniqueLocales(list);
    assert.ok(locales.includes("pt-BR"));
    assert.ok(locales.includes("ja-JP"));
    assert.ok(getSamplePhraseForLocale("ja-JP").includes("こんにちは"));
  });

  it("sanitizes corrupted or out-of-range voice preferences safely", () => {
    const clean = sanitizeVoicePreferences({
      defaultVoiceId: "  my-voice  ",
      voiceByLanguage: { pt_br: "v1", bad: "" },
      preferredGender: "invalid-gender",
      rate: 99,
      pitch: -5,
      volume: 2.5,
      preferLocalOffline: false,
      autoMatchLanguage: false,
    });
    assert.equal(clean.defaultVoiceId, "my-voice");
    assert.deepEqual(clean.voiceByLanguage, { "pt-BR": "v1" });
    assert.equal(clean.preferredGender, "any");
    assert.equal(clean.rate, 2.0);
    assert.equal(clean.pitch, 0.5);
    assert.equal(clean.volume, 1.0);
    assert.equal(clean.preferLocalOffline, false);
    assert.equal(clean.autoMatchLanguage, false);
  });
});

describe("voiceCatalog — Rust SAPI 5 / OneCore COM helpers & payload validation", () => {
  it("converts Windows SAPI hex LCID language attributes to BCP-47 locales", () => {
    assert.equal(lcidHexToBcp47("416"), "pt-BR");
    assert.equal(lcidHexToBcp47("409;9"), "en-US");
    assert.equal(lcidHexToBcp47("0x0411"), "ja-JP");
    assert.equal(lcidHexToBcp47("809"), "en-GB");
    assert.equal(lcidHexToBcp47("unknown"), "en-US");
  });

  it("classifies OneCore vs SAPI 5 token IDs and provider labels", () => {
    assert.equal(
      inferWindowsVoiceCategory(
        "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices\\Tokens\\MSTTS_V110_ptBR_DanielM"
      ),
      "onecore"
    );
    assert.equal(
      inferWindowsVoiceCategory(
        "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech\\Voices\\Tokens\\TTS_MS_PT-BR_MARIA_11.0"
      ),
      "sapi5"
    );
    assert.equal(
      inferWindowsVoiceCategory("custom-voice", "Windows OneCore (SAPI)"),
      "onecore"
    );
  });

  it("maps web calibration multipliers to SAPI 5 native scales", () => {
    assert.equal(rateToSapiRate(1.0), 0);
    assert.equal(rateToSapiRate(0.5), -10);
    assert.equal(rateToSapiRate(2.0), 10);
    assert.equal(pitchToSapiPitch(1.0), 0);
    assert.equal(pitchToSapiPitch(0.5), -10);
    assert.equal(pitchToSapiPitch(2.0), 10);
    assert.equal(volumeToSapiVolume(0.0), 0);
    assert.equal(volumeToSapiVolume(0.75), 75);
    assert.equal(volumeToSapiVolume(1.5), 100);
  });

  it("parses Windows registry/PowerShell records with hex LCID Language and OneCore category", () => {
    const json = JSON.stringify([
      {
        Id: "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices\\Tokens\\MSTTS_V110_ptBR_DanielM",
        Name: "Microsoft Daniel",
        Language: "416",
        Gender: "Male",
        Vendor: "Microsoft",
        Age: "Adult",
        Category: "onecore",
      },
      {
        Id: "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech\\Voices\\Tokens\\TTS_MS_EN-US_ZIRA_11.0",
        Name: "Microsoft Zira Desktop",
        Language: "409",
        Gender: "Female",
        Vendor: "Microsoft",
        Category: "sapi5",
      },
    ]);
    const voices = parseWindowsSapiVoices(json);
    assert.equal(voices.length, 2);
    assert.equal(voices[0].locale, "pt-BR");
    assert.equal(voices[0].category, "onecore");
    assert.equal(voices[0].quality, "enhanced");
    assert.equal(voices[0].vendor, "Microsoft");
    assert.equal(voices[0].age, "Adult");
    assert.equal(voices[1].locale, "en-US");
    assert.equal(voices[1].category, "sapi5");
  });

  it("validates Rust list_native_voices payload and supports category/vendor search filtering", () => {
    const parsed = parseRustNativeVoicesResponse({
      platform: "win32",
      engine: "Windows SAPI 5 + OneCore (Rust COM)",
      backend: "rust-sapi-com",
      nativeDiscovered: true,
      oneCoreCount: 1,
      sapi5Count: 1,
      elapsedMs: 4,
      voices: [
        {
          id: "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices\\Tokens\\MSTTS_V110_ptBR_MariaM",
          name: "Microsoft Maria - Portuguese (Brazil)",
          locale: "pt-BR",
          gender: "female",
          localService: true,
          isDefault: true,
          origin: "os-windows",
          quality: "enhanced",
          providerLabel: "Windows OneCore (Rust COM)",
          category: "onecore",
          vendor: "Microsoft",
          age: "Adult",
        },
        {
          id: "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech\\Voices\\Tokens\\TTS_MS_EN-US_DAVID_11.0",
          name: "Microsoft David Desktop",
          locale: "en-US",
          gender: "male",
          localService: true,
          isDefault: false,
          origin: "os-windows",
          quality: "standard",
          providerLabel: "Windows SAPI 5 (Rust COM)",
          category: "sapi5",
          vendor: "AcmeSpeech",
        },
      ],
    });

    assert.ok(parsed);
    assert.equal(parsed.backend, "rust-sapi-com");
    assert.equal(parsed.oneCoreCount, 1);
    assert.equal(parsed.sapi5Count, 1);
    assert.equal(parsed.elapsedMs, 4);
    assert.equal(parsed.voices.length, 2);

    const byOneCore = filterVoices(parsed.voices, {
      query: "onecore",
      locale: "all",
      gender: "all",
      localOnly: false,
    });
    assert.equal(byOneCore.length, 1);
    assert.equal(byOneCore[0].category, "onecore");

    const byVendor = filterVoices(parsed.voices, {
      query: "acmespeech",
      locale: "all",
      gender: "all",
      localOnly: false,
    });
    assert.equal(byVendor.length, 1);
    assert.equal(byVendor[0].vendor, "AcmeSpeech");

    assert.equal(parseRustNativeVoicesResponse(null), null);
    assert.equal(parseRustNativeVoicesResponse({ voices: "invalid" }), null);
  });
});

