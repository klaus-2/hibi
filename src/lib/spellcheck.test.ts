import test from "node:test";
import assert from "node:assert/strict";
import {
  SPELLCHECK_DEBOUNCE_MS,
  SpellcheckLruCache,
  adjustMatchesForEdit,
  applySpellCorrection,
  clampContextMenuPosition,
  detectSpellcheckLanguage,
  isSkippableToken,
  normalizeCustomDictionary,
  normalizeSpellMatches,
  pickBestOsLanguage,
  pickBestOsLanguageForText,
  preserveWordCasing,
  resolveSpellcheckRequestLanguage,
  scoreSpellcheckLanguages,
  tokenizeForSpellcheck,
  type SpellcheckMatch,
} from "./spellcheck";
import {
  damerauLevenshtein,
  discoverInstalledHunspellDictionaries,
  escapeHunspellPipeLine,
  parseHunspellPipeOutput,
  runSystemSpellcheck,
} from "../../server/services/hunspellEngine";

test("spellcheck — debounce constant & tokenizer skip URLs, emails, acronyms, and camelCase", () => {
  assert.equal(SPELLCHECK_DEBOUNCE_MS, 750);

  const sample =
    "Visit https://example.com/recieve or email test@definately.org about BYOK and ISpellCheckerFactory recieve";
  const tokens = tokenizeForSpellcheck(sample);
  const words = tokens.map((t) => t.word);

  assert.ok(words.includes("Visit"));
  assert.ok(words.includes("recieve"));
  assert.ok(!words.includes("https"));
  assert.ok(!words.includes("example"));
  assert.ok(!words.includes("definately"));
  assert.ok(!words.includes("BYOK"));
  assert.ok(!words.includes("ISpellCheckerFactory"));

  assert.equal(isSkippableToken("API"), true);
  assert.equal(isSkippableToken("camelCase"), true);
  assert.equal(isSkippableToken("a"), true);
  assert.equal(isSkippableToken("v2"), true);
  assert.equal(isSkippableToken("tradução"), false);
});

test("spellcheck — language auto-detection distinguishes EN, PT, ES, FR, DE, IT, RU, UK, EL", () => {
  assert.equal(detectSpellcheckLanguage("I definately recieve the speling update", "auto"), "en");
  assert.equal(detectSpellcheckLanguage("Obrigdo pela traduçao intelignte hoje", "auto"), "pt");
  assert.equal(detectSpellcheckLanguage("Hola, gracias por la información", "auto"), "es");
  assert.equal(detectSpellcheckLanguage("Bonjour, c'est une belle traduction aujourd'hui", "auto"), "fr");
  assert.equal(detectSpellcheckLanguage("Die Übersetzung für das Wörterbuch", "auto"), "de");
  assert.equal(detectSpellcheckLanguage("Grazie per questo testo italiano oggi", "auto"), "it");
  assert.equal(detectSpellcheckLanguage("Привет мир проверка", "auto"), "ru");
  assert.equal(detectSpellcheckLanguage("Привіт світ перевірка", "auto"), "uk");
  assert.equal(detectSpellcheckLanguage("Καλημέρα κόσμε", "auto"), "el");
  // Contractions help distinguish English vs French
  assert.equal(detectSpellcheckLanguage("We don't think they're ready", "auto"), "en");
  assert.equal(detectSpellcheckLanguage("L'homme n'a pas d'idée", "auto"), "fr");
  // Explicit user language always wins over heuristic
  assert.equal(detectSpellcheckLanguage("hello world", "pt"), "pt");
  assert.equal(resolveSpellcheckRequestLanguage("hello world", "pt-BR"), "pt-BR");
  // Empty or "auto" resolves to detected language instead of forwarding raw "auto"
  assert.equal(resolveSpellcheckRequestLanguage("Você precisa corrigir o texto hoje", "auto"), "pt");
  assert.equal(resolveSpellcheckRequestLanguage("Você precisa corrigir o texto hoje", ""), "pt");
});

test("spellcheck — OS dictionary matching picks detected language instead of available[0]", () => {
  const installed = ["de-DE", "en-GB", "en-US", "pt-PT", "pt-BR"];

  // Regional defaults preferred over arbitrary first base-language entry
  assert.equal(pickBestOsLanguage("pt", installed), "pt-BR");
  assert.equal(pickBestOsLanguage("en", installed), "en-US");
  assert.equal(pickBestOsLanguage("pt_PT", installed), "pt-PT");

  // Auto-Detect selects the right OS dictionary instead of installed[0] ("de-DE")
  assert.equal(
    pickBestOsLanguageForText("Obrigdo pela traduçao intelignte hoje", "auto", installed),
    "pt-BR"
  );
  assert.equal(
    pickBestOsLanguageForText("I definately recieve the speling update", "auto", installed),
    "en-US"
  );
  assert.equal(
    pickBestOsLanguageForText("Die Übersetzung für das Wörterbuch", "auto", installed),
    "de-DE"
  );

  // Confident detection for a language with no installed OS dictionary returns null
  // instead of falsely checking Cyrillic/French against de-DE or en-US
  assert.equal(pickBestOsLanguageForText("Привет мир проверка", "auto", installed), null);
  assert.equal(
    pickBestOsLanguageForText("Bonjour, merci pour la traduction", "auto", installed),
    null
  );

  // Zero-signal ambiguous text falls back cleanly to English if installed, else first available
  assert.equal(scoreSpellcheckLanguages("xyzzzy").length, 0);
  assert.equal(pickBestOsLanguageForText("xyzzzy", "auto", installed), "en-US");
  assert.equal(pickBestOsLanguageForText("xyzzzy", "auto", ["pt-BR", "de-DE"]), "pt-BR");

  // Available-languages tie-breaking when two languages score equally ("que" is in PT & ES)
  assert.equal(
    detectSpellcheckLanguage("que", "auto", { availableLanguages: ["es-ES"] }),
    "es"
  );
  assert.equal(
    detectSpellcheckLanguage("que", "auto", { availableLanguages: ["pt-BR"] }),
    "pt"
  );
  // Zero-signal with fallbackLang respects fallback
  assert.equal(
    detectSpellcheckLanguage("xyzzzy", "auto", { fallbackLang: "pt-BR" }),
    "pt"
  );
});

test("spellcheck — applySpellCorrection and adjustMatchesForEdit maintain exact offsets", () => {
  const original = "I definately recieve the speling update.";
  const initialMatches: SpellcheckMatch[] = [
    { word: "definately", start: 2, end: 12, suggestions: ["definitely"] },
    { word: "recieve", start: 13, end: 20, suggestions: ["receive"] },
    { word: "speling", start: 25, end: 32, suggestions: ["spelling"] },
  ];

  // Apply correction on the middle word ("recieve" -> "receive")
  const applied = applySpellCorrection(original, initialMatches[1], "receive");
  assert.equal(applied.text, "I definately receive the speling update.");
  assert.equal(applied.nextCaret, 20);
  assert.equal(applied.delta, 0);

  const afterFix = adjustMatchesForEdit(initialMatches, original, applied.text);
  assert.deepEqual(
    afterFix.map((m) => [m.word, m.start, m.end]),
    [
      ["definately", 2, 12],
      ["speling", 25, 32],
    ]
  );

  // Insert 5 chars at the start -> downstream spans shift by +5
  const prefixed = "Note: " + applied.text;
  const shifted = adjustMatchesForEdit(afterFix, applied.text, prefixed);
  assert.deepEqual(
    shifted.map((m) => [m.word, prefixed.slice(m.start, m.end)]),
    [
      ["definately", "definately"],
      ["speling", "speling"],
    ]
  );
  assert.equal(shifted[0].start, 8);
  assert.equal(shifted[1].start, 31);
});

test("spellcheck — casing preservation, custom dictionary filtering, clamping & LRU cache", () => {
  assert.equal(preserveWordCasing("Recieve", "receive"), "Receive");
  assert.equal(preserveWordCasing("RECIEVE", "receive"), "RECEIVE");
  assert.equal(preserveWordCasing("recieve", "receive"), "receive");

  const text = "hibi recieve enviroment";
  const raw: SpellcheckMatch[] = [
    { word: "hibi", start: 0, end: 4, suggestions: ["hi"] },
    { word: "recieve", start: 5, end: 12, suggestions: ["receive", "receive", ""] },
    { word: "enviroment", start: 13, end: 23, suggestions: ["environment"] },
  ];
  const filtered = normalizeSpellMatches(
    text,
    raw,
    new Set(normalizeCustomDictionary(["Hibi"])),
    new Set(["enviroment"])
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].word, "recieve");
  assert.deepEqual(filtered[0].suggestions, ["receive"]);

  const clamped = clampContextMenuPosition(1400, 880, 244, 260, 1440, 900, 10);
  assert.ok(clamped.left + 244 <= 1430);
  assert.ok(clamped.top + 260 <= 890);

  const cache = new SpellcheckLruCache(2);
  const k1 = SpellcheckLruCache.makeKey("system", "en", "a");
  const k2 = SpellcheckLruCache.makeKey("system", "en", "b");
  const k3 = SpellcheckLruCache.makeKey("system", "en", "c");
  cache.set(k1, { matches: [], engine: "System", language: "en", offline: true });
  cache.set(k2, { matches: [], engine: "System", language: "en", offline: true });
  cache.get(k1); // promote k1
  cache.set(k3, { matches: [], engine: "System", language: "en", offline: true });
  assert.ok(cache.get(k1));
  assert.equal(cache.get(k2), undefined);
  assert.ok(cache.get(k3));
});

test("hunspellEngine — pipe escaping & hunspell -a stdout parser", () => {
  assert.equal(escapeHunspellPipeLine("!command\ninjected"), "^!command injected");
  assert.equal(damerauLevenshtein("recieve", "receive", 2), 1);
  assert.equal(damerauLevenshtein("speling", "spelling", 2), 1);

  const line = "I recieve teh update";
  const fakeStdout = [
    "@(#) International Ispell Version 3.2.06 (but really Hunspell 1.7.0)",
    "*",
    "& recieve 3 3: receive, relive, relieve",
    "& teh 2 11: the, tea",
    "*",
  ].join("\n");

  const parsed = parseHunspellPipeOutput(line, fakeStdout);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].word, "recieve");
  assert.equal(line.slice(parsed[0].start, parsed[0].end), "recieve");
  assert.equal(parsed[0].suggestions[0], "receive");
  assert.equal(parsed[1].word, "teh");
  assert.equal(line.slice(parsed[1].start, parsed[1].end), "teh");
  assert.equal(parsed[1].suggestions[0], "the");
});

const HUNSPELL_INVENTORY = discoverInstalledHunspellDictionaries();
const HUNSPELL_HAS_EN_US = HUNSPELL_INVENTORY.some((d) => d.tag === "en_US");
const HUNSPELL_HAS_PT = HUNSPELL_INVENTORY.some((d) => d.baseLang === "pt");
const HUNSPELL_SKIP_REASON =
  "requires a system Hunspell install with en_US and PT dictionaries (absent on this host)";

test(
  "hunspellEngine — real OS /usr/share/hunspell en_US offline checking & PT offline fallback",
  { skip: HUNSPELL_HAS_EN_US && HUNSPELL_HAS_PT ? false : HUNSPELL_SKIP_REASON },
  async () => {
  const dicts = discoverInstalledHunspellDictionaries();
  assert.ok(
    dicts.some((d) => d.tag === "en_US"),
    "Expected system en_US Hunspell dictionary in /usr/share/hunspell"
  );

  // English against real OS Hunspell en_US.dic + en_US.aff
  const enText = "I definately recieve the speling update in my enviroment.";
  const enRes = await runSystemSpellcheck(enText, "en");
  assert.equal(enRes.offline, true);
  assert.match(enRes.engine, /Hunspell en_US/i);

  const byWord = new Map(enRes.matches.map((m) => [m.word, m]));
  assert.ok(byWord.has("definately"));
  assert.ok(byWord.has("recieve"));
  assert.ok(byWord.has("speling"));
  assert.ok(byWord.has("enviroment"));
  // Valid words (including inflected/common words) must NOT be flagged
  assert.ok(!byWord.has("update"));
  assert.ok(!byWord.has("the"));

  assert.equal(byWord.get("definately")?.suggestions[0], "definitely");
  assert.equal(byWord.get("recieve")?.suggestions[0], "receive");
  assert.equal(byWord.get("speling")?.suggestions[0], "spelling");
  assert.equal(byWord.get("enviroment")?.suggestions[0], "environment");

  // Exact span alignment verification
  for (const m of enRes.matches) {
    assert.equal(enText.slice(m.start, m.end), m.word);
  }

  // Portuguese offline checking with Auto-Detect
  const ptText = "Obrigdo pela traduçao intelignte hoje";
  const ptRes = await runSystemSpellcheck(ptText, "auto");
  assert.equal(ptRes.offline, true);
  assert.equal(ptRes.language, "pt");
  const ptMap = new Map(ptRes.matches.map((m) => [m.word, m]));
  assert.equal(ptMap.get("Obrigdo")?.suggestions[0], "Obrigado");
  assert.equal(ptMap.get("traduçao")?.suggestions[0], "tradução");
  assert.equal(ptMap.get("intelignte")?.suggestions[0], "inteligente");
  }
);
