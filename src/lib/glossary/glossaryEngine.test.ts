import test from "node:test";
import assert from "node:assert/strict";
import {
  createGlossaryEntry,
  exportGlossaryToCsv,
  importGlossaryFromText,
  prepareGlossaryForText,
  restoreGlossaryInTranslation,
  upsertGlossaryEntry,
  type GlossaryConfig,
} from "./glossaryEngine";

function makeConfig(
  entries: NonNullable<ReturnType<typeof createGlossaryEntry>>[],
  enabled = true
): GlossaryConfig {
  return { version: 1, enabled, entries };
}

test("preserve mode protects brand/proper names and keeps exact source casing", () => {
  const hibi = createGlossaryEntry({ source: "Hibi", mode: "preserve", wholeWord: true });
  assert.ok(hibi);
  const cfg = makeConfig([hibi]);

  const plan = prepareGlossaryForText("Open Hibi and check hibi settings.", cfg, {
    fromLang: 17,
    toLang: 44,
  });

  assert.equal(plan.appliedCount, 2);
  assert.ok(!plan.maskedText.includes("Hibi"));
  assert.ok(!plan.maskedText.includes("hibi"));
  assert.ok(plan.fingerprint.length > 0);

  // Simulate NMT translating surrounding words and lowercasing/spacing one token
  const simulatedNmt = plan.maskedText
    .replace("Open", "Abra")
    .replace("and check", "e verifique as configurações do")
    .replace("settings.", ".")
    .replace(plan.matches[1].token, plan.matches[1].token.toLowerCase().split("").join(" "));

  const restored = restoreGlossaryInTranslation(simulatedNmt, plan);
  assert.equal(restored, "Abra Hibi e verifique as configurações do hibi .");
});

test("replace mode substitutes fixed translations and prioritizes longer phrases first", () => {
  const shortRule = createGlossaryEntry({
    source: "Cloud",
    target: "Nuvem",
    mode: "replace",
    wholeWord: true,
  });
  const longRule = createGlossaryEntry({
    source: "Google Cloud",
    target: "Google Cloud",
    mode: "preserve",
    wholeWord: true,
  });
  const deployRule = createGlossaryEntry({
    source: "deploy",
    target: "publicação",
    mode: "replace",
    wholeWord: true,
  });
  assert.ok(shortRule && longRule && deployRule);

  const cfg = makeConfig([shortRule, longRule, deployRule]);
  const plan = prepareGlossaryForText("Start deploy on Google Cloud and private Cloud.", cfg, {
    fromLang: 17,
    toLang: 44,
  });

  assert.equal(plan.appliedCount, 3);
  const restored = restoreGlossaryInTranslation(plan.maskedText, plan);
  assert.equal(restored, "Start publicação on Google Cloud and private Nuvem.");
});

test("mixed caseSensitive longer phrase does not shadow case-insensitive shorter term", () => {
  const longCaseSensitive = createGlossaryEntry({
    source: "Hibi Pro",
    target: "Hibi Enterprise",
    mode: "replace",
    caseSensitive: true,
    wholeWord: true,
  });
  const shortCaseInsensitive = createGlossaryEntry({
    source: "Hibi",
    mode: "preserve",
    caseSensitive: false,
    wholeWord: true,
  });
  assert.ok(longCaseSensitive && shortCaseInsensitive);

  const cfg = makeConfig([longCaseSensitive, shortCaseInsensitive]);
  const plan = prepareGlossaryForText("Try hibi pro or Hibi Pro today.", cfg, {
    fromLang: 17,
    toLang: 44,
  });

  assert.equal(plan.appliedCount, 2);
  const restored = restoreGlossaryInTranslation(plan.maskedText, plan);
  assert.equal(restored, "Try hibi pro or Hibi Enterprise today.");
});

test("wholeWord respects Unicode word boundaries and punctuation-ending terms like C++ and .NET", () => {
  const api = createGlossaryEntry({ source: "API", mode: "preserve", wholeWord: true });
  const cpp = createGlossaryEntry({ source: "C++", mode: "preserve", wholeWord: true });
  const dotnet = createGlossaryEntry({ source: ".NET", mode: "preserve", wholeWord: true });
  const acao = createGlossaryEntry({ source: "ação", target: "action", mode: "replace", wholeWord: true });
  assert.ok(api && cpp && dotnet && acao);

  const cfg = makeConfig([api, cpp, dotnet, acao]);
  const plan = prepareGlossaryForText(
    "A rapid API uses C++ and .NET com ação e reação.",
    cfg,
    { fromLang: 1, toLang: 17 }
  );

  // "API" must NOT match "rapid", and "ação" must NOT match "reação"
  assert.equal(plan.appliedCount, 4);
  const matchedSources = plan.matches.map((m) => m.sourceMatched);
  assert.deepEqual(matchedSources, ["API", "C++", ".NET", "ação"]);

  const restored = restoreGlossaryInTranslation(plan.maskedText, plan);
  assert.equal(restored, "A rapid API uses C++ and .NET com action e reação.");
});

test("language pair filters and disabled state gate rule application cleanly", () => {
  const enToPtOnly = createGlossaryEntry({
    source: "branch",
    target: "ramificação",
    mode: "replace",
    fromLang: 17,
    toLang: 44,
  });
  assert.ok(enToPtOnly);

  const cfg = makeConfig([enToPtOnly], true);

  // Matches EN (17) -> PT (44)
  const hit = prepareGlossaryForText("Create a branch", cfg, { fromLang: 17, toLang: 44 });
  assert.equal(hit.appliedCount, 1);

  // Matches Auto (1) -> PT (44) because source is Auto-Detect
  const autoHit = prepareGlossaryForText("Create a branch", cfg, { fromLang: 1, toLang: 44 });
  assert.equal(autoHit.appliedCount, 1);

  // Skips EN (17) -> ES (52)
  const miss = prepareGlossaryForText("Create a branch", cfg, { fromLang: 17, toLang: 52 });
  assert.equal(miss.appliedCount, 0);
  assert.equal(miss.fingerprint, "");

  // Global disabled
  const disabled = prepareGlossaryForText("Create a branch", { ...cfg, enabled: false }, {
    fromLang: 17,
    toLang: 44,
  });
  assert.equal(disabled.appliedCount, 0);
});

test("avoids token collisions when source text already contains default sentinel prefix", () => {
  const rule = createGlossaryEntry({ source: "Hibi", mode: "preserve" });
  assert.ok(rule);
  const cfg = makeConfig([rule]);

  const plan = prepareGlossaryForText("Token ZXQ001X is next to Hibi.", cfg, {
    fromLang: 17,
    toLang: 44,
  });
  assert.equal(plan.appliedCount, 1);
  assert.ok(!plan.matches[0].token.startsWith("ZXQ"));
  const restored = restoreGlossaryInTranslation(plan.maskedText, plan);
  assert.equal(restored, "Token ZXQ001X is next to Hibi.");
});

test("upsert deduplicates terms and CSV/JSON import-export round-trips cleanly", () => {
  let list = upsertGlossaryEntry([], { source: "Hibi", mode: "preserve" });
  list = upsertGlossaryEntry(list, { source: "deploy", target: "publicação", mode: "replace" });
  // Upserting same term updates instead of duplicating
  list = upsertGlossaryEntry(list, { source: "deploy", target: "implantação", mode: "replace" });
  assert.equal(list.length, 2);
  assert.equal(list.find((e) => e.source === "deploy")?.target, "implantação");

  const csv = exportGlossaryToCsv(list);
  const importedCsv = importGlossaryFromText(csv);
  assert.equal(importedCsv.length, 2);
  assert.equal(importedCsv.find((e) => e.source === "deploy")?.target, "implantação");
  assert.equal(importedCsv.find((e) => e.source === "Hibi")?.mode, "preserve");

  const importedJson = importGlossaryFromText(JSON.stringify({ entries: list }));
  assert.equal(importedJson.length, 2);
});
