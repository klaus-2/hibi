import test from "node:test";
import assert from "node:assert/strict";
import {
  detectTextDirection,
  isRtlLanguageCode,
  normalizeDirectionPreference,
  resolveDocumentDirection,
  resolveLogicalSide,
  resolveTranslationPaneDirection,
} from "./rtlEngine";

test("isRtlLanguageCode detects RTL languages and ISO-15924 script overrides", () => {
  const rtlTags = [
    "ar",
    "ar-SA",
    "ar_EG",
    "he",
    "he-IL",
    "iw",
    "fa",
    "fa-IR",
    "ur",
    "ur-PK",
    "ug",
    "yi",
    "ps",
    "sd",
    "ckb",
    "ku-Arab",
    "uz-Arab",
    "pa-Arab",
  ];
  for (const tag of rtlTags) {
    assert.equal(isRtlLanguageCode(tag), true, `Expected ${tag} to be RTL`);
  }

  const ltrTags = [
    "en",
    "en-US",
    "pt-BR",
    "ja",
    "zh-CN",
    "ko",
    "ru",
    "ku-Latn",
    "uz-Latn",
    "ug-Latn",
    "auto",
    "",
    null,
    undefined,
  ];
  for (const tag of ltrTags) {
    assert.equal(isRtlLanguageCode(tag), false, `Expected ${String(tag)} to be LTR`);
  }
});

test("detectTextDirection follows UAX #9 first-strong character scan", () => {
  assert.equal(detectTextDirection("مرحبا بالعالم"), "rtl");
  assert.equal(detectTextDirection("שלום עולם"), "rtl");
  assert.equal(detectTextDirection("سلام دنیا"), "rtl");
  assert.equal(detectTextDirection("12345 🚀 ... مرحبا"), "rtl");
  assert.equal(detectTextDirection("Hello world"), "ltr");
  assert.equal(detectTextDirection("2026 - Olá, mundo!"), "ltr");
  assert.equal(detectTextDirection("日本語のテスト"), "ltr");
  assert.equal(detectTextDirection("12345 !@# $%^"), null);
  assert.equal(detectTextDirection("   "), null);
  assert.equal(detectTextDirection(""), null);
});

test("resolveDocumentDirection respects explicit preference override and falls back cleanly", () => {
  assert.equal(resolveDocumentDirection("ltr", "rtl", "pt-BR"), "rtl");
  assert.equal(resolveDocumentDirection("rtl", "ltr", "ar"), "ltr");
  assert.equal(resolveDocumentDirection("rtl", "auto", "ar"), "rtl");
  assert.equal(resolveDocumentDirection("ltr", "auto", "pt-BR"), "ltr");
  assert.equal(resolveDocumentDirection(undefined, "auto", "he-IL"), "rtl");
  assert.equal(resolveDocumentDirection(undefined, "auto", "en-US"), "ltr");
});

test("resolveTranslationPaneDirection isolates source/target panes per language and content", () => {
  // Explicit RTL language sets rtl immediately even on empty text
  assert.equal(resolveTranslationPaneDirection("ar", ""), "rtl");
  assert.equal(resolveTranslationPaneDirection("he", "Hello"), "rtl");
  // Explicit LTR language keeps ltr even when text contains mixed RTL
  assert.equal(resolveTranslationPaneDirection("en", "مرحبا"), "ltr");
  assert.equal(resolveTranslationPaneDirection("pt-BR", ""), "ltr");
  // Auto-detect inspects actual text via First-Strong scan
  assert.equal(resolveTranslationPaneDirection("auto", "مرحبا بكم في هيبي"), "rtl");
  assert.equal(resolveTranslationPaneDirection("auto", "Hello from Hibi"), "ltr");
  assert.equal(resolveTranslationPaneDirection("auto", "12345"), "auto");
  assert.equal(resolveTranslationPaneDirection("auto", ""), "auto");
});

test("resolveLogicalSide mirrors inline-start and inline-end between LTR and RTL", () => {
  assert.equal(resolveLogicalSide("inline-start", "ltr"), "left");
  assert.equal(resolveLogicalSide("inline-end", "ltr"), "right");
  assert.equal(resolveLogicalSide("inline-start", "rtl"), "right");
  assert.equal(resolveLogicalSide("inline-end", "rtl"), "left");
  assert.equal(resolveLogicalSide("top", "rtl"), "top");
  assert.equal(resolveLogicalSide("bottom", "rtl"), "bottom");
  assert.equal(resolveLogicalSide("left", "rtl"), "left");
  assert.equal(resolveLogicalSide("right", "rtl"), "right");
});

test("normalizeDirectionPreference sanitizes unknown persisted values to auto", () => {
  assert.equal(normalizeDirectionPreference("rtl"), "rtl");
  assert.equal(normalizeDirectionPreference("ltr"), "ltr");
  assert.equal(normalizeDirectionPreference("auto"), "auto");
  assert.equal(normalizeDirectionPreference("invalid"), "auto");
  assert.equal(normalizeDirectionPreference(null), "auto");
});
