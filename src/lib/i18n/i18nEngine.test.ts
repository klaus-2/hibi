import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  extractTomlMetaKeys,
  isValidLocaleCode,
  parseTomlLocale,
  serializeTomlLocale,
  TOML_META_FIELD_MAP,
} from "./tomlCodec";
import {
  computeLocaleCoverage,
  DEFAULT_REFERENCE_LOCALE,
  extractPlaceholders,
  findPlaceholderMismatches,
  formatMessage,
  HibiI18nEngine,
  resolveLocaleFallbackChain,
  translateFromCatalog,
} from "./i18nEngine";
import { TomlParseError } from "./i18nTypes";

test("isValidLocaleCode enforces strict BCP-47 tags and rejects traversal", () => {
  assert.equal(isValidLocaleCode("pt-BR"), true);
  assert.equal(isValidLocaleCode("en"), true);
  assert.equal(isValidLocaleCode("zh-CN"), true);
  assert.equal(isValidLocaleCode("ar"), true);
  assert.equal(isValidLocaleCode("he"), true);
  assert.equal(isValidLocaleCode("../etc/passwd"), false);
  assert.equal(isValidLocaleCode("en/../../bad"), false);
  assert.equal(isValidLocaleCode(""), false);
  assert.equal(isValidLocaleCode("a"), false);
});

test("TOML parser & serializer round-trip nested tables, escapes, comments, and multiline strings", () => {
  const sample = `
# Comment header
[meta]
code = "eo"
name = "Esperanto"
native_name = "Esperanto"
direction = "ltr"
version = "1.2.0"
authors = ["Zamenhof", "Hibi Team"] # inline comment

[nav]
translate = "Tradukilo" # inline comment
quoted = "Line 1\\nLine 2 \\"quoted\\" \\u2728"
literal = 'C:\\Users\\Hibi'
multi = """
First line
Second line
"""

[settings.tabs]
general = "Ĝenerala"
languages = "Lingvoj & i18n"
`;

  const parsed = parseTomlLocale(sample);
  assert.equal(parsed.meta.code, "eo");
  assert.equal(parsed.meta.name, "Esperanto");
  assert.deepEqual(parsed.meta.authors, ["Zamenhof", "Hibi Team"]);
  assert.equal(parsed.messages["nav.translate"], "Tradukilo");
  assert.equal(parsed.messages["nav.quoted"], 'Line 1\nLine 2 "quoted" ✨');
  assert.equal(parsed.messages["nav.literal"], "C:\\Users\\Hibi");
  assert.equal(parsed.messages["nav.multi"], "First line\nSecond line\n");
  assert.equal(parsed.messages["settings.tabs.general"], "Ĝenerala");
  assert.equal(parsed.messages["settings.tabs.languages"], "Lingvoj & i18n");

  const serialized = serializeTomlLocale(parsed.meta, parsed.messages);
  const reparsed = parseTomlLocale(serialized);
  assert.deepEqual(reparsed.meta, parsed.meta);
  assert.deepEqual(reparsed.messages, parsed.messages);
});

test("TOML_META_FIELD_MAP drives all [meta] keys through parseTomlLocale and serializeTomlLocale", () => {
  const fullMeta = {
    code: "pt-PT",
    name: "Portuguese (Portugal)",
    nativeName: "Português (Portugal)",
    direction: "ltr" as const,
    version: "2.1.0",
    region: "PT",
    authors: ["Hibi Team", "Community"],
  };
  const serialized = serializeTomlLocale(fullMeta, { "nav.translate": "Tradutor" });
  assert.deepEqual(
    extractTomlMetaKeys(serialized),
    Object.keys(TOML_META_FIELD_MAP).sort(),
    "Serialized [meta] section must emit exactly every key in TOML_META_FIELD_MAP"
  );
  const reparsed = parseTomlLocale(serialized);
  assert.deepEqual(reparsed.meta, fullMeta);
});

test("TOML parser throws TomlParseError with accurate line numbers on malformed syntax", () => {
  assert.throws(
    () =>
      parseTomlLocale(`[meta]\ncode = "en"\n[nav\ntranslate = "Translator"`),
    (err: unknown) => err instanceof TomlParseError && err.line === 3
  );

  assert.throws(
    () => parseTomlLocale(`[meta]\ncode = "en"\n[nav]\nbroken_line_without_equals`),
    (err: unknown) => err instanceof TomlParseError && err.line === 4
  );

  assert.throws(
    () => parseTomlLocale(`[meta]\ncode = "en"\n[nav]\ntranslate = "unterminated`),
    (err: unknown) => err instanceof TomlParseError && err.line === 4
  );
});

test("formatMessage handles interpolation and Intl.PluralRules across pt-BR, en, ru, ar", () => {
  assert.equal(
    formatMessage("{translated} de {total} chaves", { translated: 42, total: 84 }, "pt-BR"),
    "42 de 84 chaves"
  );

  const enPlural = "{count, plural, =0 {No entries} one {{count} entry} other {{count} entries}}";
  assert.equal(formatMessage(enPlural, { count: 0 }, "en"), "No entries");
  assert.equal(formatMessage(enPlural, { count: 1 }, "en"), "1 entry");
  assert.equal(formatMessage(enPlural, { count: 5 }, "en"), "5 entries");

  const ruPlural =
    "{count, plural, =0 {Нет записей} one {{count} запись} few {{count} записи} many {{count} записей} other {{count} записей}}";
  assert.equal(formatMessage(ruPlural, { count: 0 }, "ru"), "Нет записей");
  assert.equal(formatMessage(ruPlural, { count: 1 }, "ru"), "1 запись");
  assert.equal(formatMessage(ruPlural, { count: 3 }, "ru"), "3 записи");
  assert.equal(formatMessage(ruPlural, { count: 5 }, "ru"), "5 записей");
  assert.equal(formatMessage(ruPlural, { count: 21 }, "ru"), "21 запись");

  const arPlural =
    "{count, plural, =0 {لا توجد مدخلات} one {مدخل واحد ({count})} two {مدخلان ({count})} few {{count} مدخلات} many {{count} مدخلاً} other {{count} مدخل}}";
  assert.equal(formatMessage(arPlural, { count: 0 }, "ar"), "لا توجد مدخلات");
  assert.equal(formatMessage(arPlural, { count: 2 }, "ar"), "مدخلان (2)");
  assert.equal(formatMessage(arPlural, { count: 5 }, "ar"), "5 مدخلات");
});

test("extractPlaceholders & findPlaceholderMismatches detect missing and extra placeholders", () => {
  assert.deepEqual(
    extractPlaceholders("{translated} de {total} chaves"),
    ["total", "translated"]
  );
  assert.deepEqual(
    extractPlaceholders("{count, plural, =0 {None} one {{count} item} other {{count} items}}"),
    ["count"]
  );

  const mismatches = findPlaceholderMismatches(
    {
      "i18n.keys_progress": "{translated} de {total} chaves",
      "nav.translate": "Tradutor",
    },
    {
      "i18n.keys_progress": "{translated} chaves {extraVar}",
      "nav.translate": "Translator",
    }
  );
  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0]?.key, "i18n.keys_progress");
  assert.deepEqual(mismatches[0]?.missing, ["total"]);
  assert.deepEqual(mismatches[0]?.extra, ["extraVar"]);
});

test("resolveLocaleFallbackChain and translateFromCatalog fall back predictably", () => {
  assert.deepEqual(resolveLocaleFallbackChain("zh-TW"), ["zh-TW", "zh", "en", "pt-BR"]);
  assert.deepEqual(resolveLocaleFallbackChain("pt-BR"), ["pt-BR", "pt", "en"]);

  const ref = parseTomlLocale(`[meta]\ncode = "pt-BR"\n[nav]\ntranslate = "Tradutor"\nhistory = "Histórico"`);
  const en = parseTomlLocale(`[meta]\ncode = "en"\n[nav]\ntranslate = "Translator"`);
  const partial = parseTomlLocale(`[meta]\ncode = "fr"\n[nav]\ntranslate = "Traducteur"`);
  const catalog = { "pt-BR": ref, en, fr: partial };

  assert.equal(translateFromCatalog(catalog, "fr", "nav.translate"), "Traducteur");
  assert.equal(translateFromCatalog(catalog, "fr", "nav.history"), "Histórico");
  assert.equal(translateFromCatalog(catalog, "fr", "nav.missing", undefined, "Fallback"), "Fallback");

  const engine = new HibiI18nEngine([ref, en, partial], "fr");
  assert.equal(engine.t("nav.translate"), "Traducteur");
  assert.equal(engine.getCoverage("fr")?.percent, 50);
});

test("computeLocaleCoverage calculates exact percentages, missing/empty keys, and section breakdown", () => {
  const ref = parseTomlLocale(`
[meta]
code = "pt-BR"
[nav]
a = "A"
b = "B"
[settings]
c = "C"
d = "{count} itens"
`);
  const target = parseTomlLocale(`
[meta]
code = "eo"
[nav]
a = "A-eo"
b = ""
[settings]
c = "C-eo"
extra = "Extra"
`);

  const report = computeLocaleCoverage(ref, target);
  assert.equal(report.totalKeys, 4);
  assert.equal(report.translatedKeys, 2);
  assert.equal(report.percent, 50);
  assert.deepEqual(report.missingKeys, ["nav.b", "settings.d"]);
  assert.deepEqual(report.emptyKeys, ["nav.b"]);
  assert.deepEqual(report.extraKeys, ["settings.extra"]);
  assert.equal(report.sections.length, 2);
  assert.equal(report.sections.find((s) => s.section === "nav")?.percent, 50);
  assert.equal(report.sections.find((s) => s.section === "settings")?.percent, 50);
});

test("All 20 built-in /locales/*.toml files parse cleanly with 100% coverage and zero placeholder mismatches", () => {
  const localesDir = path.resolve(process.cwd(), "locales");
  const files = fs
    .readdirSync(localesDir)
    .filter((f) => f.endsWith(".toml"))
    .sort();

  assert.equal(files.length, 20, `Expected 20 TOML locale files, found ${files.length}`);

  const parsedMap = new Map<string, ReturnType<typeof parseTomlLocale>>();
  for (const file of files) {
    const raw = fs.readFileSync(path.join(localesDir, file), "utf8");
    const fallbackCode = file.replace(/\.toml$/, "");
    const parsed = parseTomlLocale(raw, { fallbackCode, isBuiltIn: true });
    assert.equal(parsed.meta.code, fallbackCode, `File ${file} code must match [meta].code`);
    assert.ok(parsed.meta.nativeName.length > 0, `File ${file} must have native_name`);
    parsedMap.set(parsed.meta.code, parsed);
  }

  const ref = parsedMap.get(DEFAULT_REFERENCE_LOCALE);
  assert.ok(ref, "Reference locale pt-BR must exist");
  assert.ok(Object.keys(ref.messages).length >= 70, "Reference locale must have >= 70 keys");

  const ar = parsedMap.get("ar");
  assert.ok(ar, "Arabic locale ar must exist");
  assert.equal(ar.meta.direction, "rtl", "Arabic locale must declare RTL direction");

  const he = parsedMap.get("he");
  assert.ok(he, "Hebrew locale he must exist");
  assert.equal(he.meta.direction, "rtl", "Hebrew locale must declare RTL direction");
  assert.equal(he.meta.nativeName, "עברית", "Hebrew locale must declare עברית native_name");

  for (const [code, loc] of parsedMap.entries()) {
    const cov = computeLocaleCoverage(ref, loc);
    assert.equal(
      cov.percent,
      100,
      `Locale ${code} coverage is ${cov.percent}%, missing: ${cov.missingKeys.join(", ")}`
    );
    assert.equal(
      cov.placeholderMismatches.length,
      0,
      `Locale ${code} has placeholder mismatches: ${JSON.stringify(cov.placeholderMismatches)}`
    );
  }
});
