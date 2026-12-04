import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseTomlLocale } from "@/lib/i18n/tomlCodec";
import { formatMessage, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";
import {
  buildLocalizedTrayMenuLabels,
  TRAY_MENU_I18N_KEYS,
  type TrayMenuLabels,
} from "@/lib/i18n/trayMenuI18n";

const LOCALES_DIR = path.join(process.cwd(), "locales");

function createTranslator(localeCode: string): ActiveTranslatorFn {
  const raw = fs.readFileSync(path.join(LOCALES_DIR, `${localeCode}.toml`), "utf8");
  const parsed = parseTomlLocale(raw);
  return (key, params, fallback) => {
    const template = parsed.messages[key] ?? fallback ?? key;
    return formatMessage(template, params, localeCode);
  };
}

test("buildLocalizedTrayMenuLabels resolves all 15 native tray labels across all 20 locales with zero English/Portuguese leaks", () => {
  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".toml"))
    .sort();
  assert.equal(files.length, 20, `Expected 20 locale files, found ${files.length}`);

  const ptLabels = buildLocalizedTrayMenuLabels(createTranslator("pt-BR"));
  const enLabels = buildLocalizedTrayMenuLabels(createTranslator("en"));
  const fieldKeys = Object.keys(TRAY_MENU_I18N_KEYS) as Array<keyof TrayMenuLabels>;
  assert.equal(fieldKeys.length, 15);

  // Portuguese and English must differ on every single tray label
  for (const field of fieldKeys) {
    assert.notEqual(
      ptLabels[field],
      enLabels[field],
      `pt-BR and en should differ for tray field "${field}"`
    );
  }

  for (const file of files) {
    const code = file.replace(/\.toml$/, "");
    const t = createTranslator(code);
    const labels = buildLocalizedTrayMenuLabels(t);

    for (const field of fieldKeys) {
      const value = labels[field];
      assert.ok(value.trim().length > 0, `[${code}] tray.${field} must not be empty`);
      assert.notEqual(
        value,
        TRAY_MENU_I18N_KEYS[field],
        `[${code}] tray.${field} fell back to raw key`
      );
    }

    if (code !== "en") {
      assert.notEqual(
        labels.aboutHibi,
        enLabels.aboutHibi,
        `[${code}] aboutHibi must be localized (got "${labels.aboutHibi}")`
      );
      assert.notEqual(
        labels.enableGlobalHotkeys,
        enLabels.enableGlobalHotkeys,
        `[${code}] enableGlobalHotkeys must be localized`
      );
      assert.notEqual(
        labels.mouseShowTranslationAndRead,
        enLabels.mouseShowTranslationAndRead,
        `[${code}] mouseShowTranslationAndRead must be localized`
      );
    }

    if (code !== "pt-BR") {
      assert.notEqual(
        labels.aboutHibi,
        ptLabels.aboutHibi,
        `[${code}] aboutHibi must not leak pt-BR`
      );
      assert.notEqual(
        labels.tooltip,
        ptLabels.tooltip,
        `[${code}] tooltip must not leak pt-BR`
      );
    }
  }
});

test("Native tray labels switch cleanly across pt-BR, en, ja, and ar with distinct values", () => {
  const sample = ["pt-BR", "en", "ja", "ar"] as const;
  const sets = sample.map((code) => buildLocalizedTrayMenuLabels(createTranslator(code)));

  for (const field of [
    "tooltip",
    "openHibi",
    "textRecognition",
    "enableGlobalHotkeys",
    "mouseMode",
    "mouseShowTranslation",
    "options",
    "aboutHibi",
    "exit",
  ] as const) {
    const values = sets.map((s) => s[field]);
    assert.equal(
      new Set(values).size,
      sample.length,
      `Expected distinct translations for ${field}, got ${JSON.stringify(values)}`
    );
  }
});
