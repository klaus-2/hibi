import test from "node:test";
import assert from "node:assert/strict";
import {
  BATCH_SAMPLE_PRESETS,
  detectBatchInputFormat,
  parseBatchInput,
  parseCsvMatrix,
} from "./batchParser";
import { exportBatchTranslations } from "./batchExporter";
import {
  maskBatchProtectedSpans,
  restoreBatchProtectedSpans,
  runBatchTranslation,
  validateBatchPlaceholders,
} from "./batchEngine";
import {
  DEFAULT_BATCH_OPTIONS,
  type BatchItem,
  type BatchTargetLanguage,
} from "./batchTypes";

/* ---------------------------------------------------------- Parser Tests */

test("batchParser — RFC 4180 CSV with quoted commas, escaped quotes, and multiline cells", () => {
  const csv = [
    "key,source,context",
    'K1,"Hello, ""World""",Greeting',
    'K2,"Line 1\nLine 2","Multiline note"',
  ].join("\n");

  assert.equal(detectBatchInputFormat(csv), "csv");
  const matrix = parseCsvMatrix(csv, ",");
  assert.equal(matrix.length, 3);
  assert.equal(matrix[1][1], 'Hello, "World"');
  assert.equal(matrix[2][1], "Line 1\nLine 2");

  const imported = parseBatchInput(csv, "auto", { fileName: "items.csv" });
  assert.equal(imported.detectedFormat, "csv");
  assert.equal(imported.items.length, 2);
  assert.equal(imported.items[0].key, "K1");
  assert.equal(imported.items[0].sourceText, 'Hello, "World"');
  assert.equal(imported.items[0].context, "Greeting");
  assert.equal(imported.items[1].sourceText, "Line 1\nLine 2");
});

test("batchParser — nested i18n JSON flattening and lossless multi-language re-export", () => {
  const sample = BATCH_SAMPLE_PRESETS.find((p) => p.id === "i18n-json");
  assert.ok(sample);

  const imported = parseBatchInput(sample.content, "auto", { fileName: sample.fileName });
  assert.equal(imported.detectedFormat, "json");
  assert.equal(imported.items.length, 9);
  assert.equal(imported.items[0].key, "nav.dashboard");
  assert.equal(imported.items[2].key, "nav.notifications");

  const langs: BatchTargetLanguage[] = [
    { id: 44, name: "Portuguese", code: "pt" },
    { id: 52, name: "Spanish", code: "es" },
  ];

  const items: BatchItem[] = imported.items.map((item) => ({
    ...item,
    cells: {
      44: { status: "done", translatedText: `[pt] ${item.sourceText}`, edited: false, warnings: [] },
      52: { status: "done", translatedText: `[es] ${item.sourceText}`, edited: false, warnings: [] },
    },
  }));

  // Single-language export reconstructs exact nested schema
  const ptExport = exportBatchTranslations({
    items,
    targetLanguages: [langs[0]],
    format: "json",
    metadata: imported.metadata,
  });
  const parsedPt = JSON.parse(ptExport.content) as {
    nav: { dashboard: string };
    auth: { welcome: string };
  };
  assert.equal(parsedPt.nav.dashboard, "[pt] Dashboard");
  assert.equal(parsedPt.auth.welcome, "[pt] Welcome back, {{username}}!");

  // Multi-language export wraps by language code
  const multiExport = exportBatchTranslations({
    items,
    targetLanguages: langs,
    format: "json",
    metadata: imported.metadata,
  });
  const parsedMulti = JSON.parse(multiExport.content) as {
    pt: { actions: { save: string } };
    es: { actions: { save: string } };
  };
  assert.equal(parsedMulti.pt.actions.save, "[pt] Save changes");
  assert.equal(parsedMulti.es.actions.save, "[es] Save changes");
});

test("batchParser — key=value (.properties) preserves comments on re-export", () => {
  const raw = [
    "# Auth messages",
    "login.title=Sign in",
    "login.button=Continue",
  ].join("\n");

  const imported = parseBatchInput(raw, "auto", { fileName: "messages.properties" });
  assert.equal(imported.detectedFormat, "keyvalue");
  assert.equal(imported.items.length, 2);

  const items: BatchItem[] = imported.items.map((it) => ({
    ...it,
    cells: {
      44: {
        status: "done",
        translatedText: it.key === "login.title" ? "Entrar" : "Continuar",
        edited: false,
        warnings: [],
      },
    },
  }));

  const exported = exportBatchTranslations({
    items,
    targetLanguages: [{ id: 44, name: "Portuguese", code: "pt" }],
    format: "txt",
    metadata: imported.metadata,
  });
  assert.equal(exported.content, "# Auth messages\nlogin.title=Entrar\nlogin.button=Continuar");
});

/* ------------------------------------------- Placeholder & Glossary Guard */

test("batchEngine — masks & restores placeholders + glossary and flags missing variables", () => {
  const src = "Hello {{username}}, you have %d new alerts in <b>Hibi Studio</b> ({email}).";
  const { masked, tokens } = maskBatchProtectedSpans(
    src,
    [{ id: "g1", source: "Hibi Studio", target: "Hibi Studio", caseSensitive: true }],
    true
  );

  assert.ok(!masked.includes("{{username}}"));
  assert.ok(!masked.includes("%d"));
  assert.ok(!masked.includes("<b>"));
  assert.ok(!masked.includes("Hibi Studio"));

  const fakeTranslated = masked.replace("Hello", "Olá").replace("new alerts in", "novos alertas em");
  const restored = restoreBatchProtectedSpans(fakeTranslated, tokens);
  assert.ok(restored.includes("{{username}}"));
  assert.ok(restored.includes("%d"));
  assert.ok(restored.includes("<b>Hibi Studio</b>"));
  assert.ok(restored.includes("{email}"));
  assert.equal(validateBatchPlaceholders(src, restored).length, 0);

  // If a bad engine drops {{username}}, integrity check flags it
  const broken = restored.replace("{{username}}", "usuário");
  const warnings = validateBatchPlaceholders(src, broken);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes("{{username}}"));
});

/* ------------------------------------- Multi-Language Orchestrator Tests */

test("batchEngine — multi-target translation deduplicates TM hits, skips URLs, and packs batches", async () => {
  const imported = parseBatchInput(
    [
      "Good morning, {{user}}!",
      "Save changes",
      "Good morning, {{user}}!", // duplicate -> TM cache hit!
      "https://hibi.app/docs", // URL -> skipped!
    ].join("\n"),
    "lines"
  );

  const items: BatchItem[] = imported.items.map((it) => ({ ...it, cells: {} }));
  const targets: BatchTargetLanguage[] = [
    { id: 44, name: "Portuguese", code: "pt" },
    { id: 52, name: "Spanish", code: "es" },
  ];

  const summary = await runBatchTranslation({
    items,
    targetLanguages: targets,
    options: {
      ...DEFAULT_BATCH_OPTIONS,
      concurrency: 2,
      enableBatchPacking: true,
    },
    translate: async (text, toLangId) => {
      const prefix = toLangId === 44 ? "PT" : "ES";
      // Echo markers intact so batch packing parses cleanly
      return text.replace(/(^|\n)(?!\[\[\[HB\d+\]\]\])(.+)/g, `$1[${prefix}] $2`);
    },
    onCellUpdate: (itemId, langId, patch) => {
      const target = items.find((i) => i.id === itemId);
      if (target) target.cells[langId] = patch;
    },
  });

  assert.equal(summary.aborted, false);
  assert.equal(summary.totalCells, 8); // 4 rows * 2 languages
  assert.equal(summary.skippedCells, 2); // URL skipped in both languages
  assert.equal(summary.cacheHits, 2); // Duplicate row served from TM cache in both languages
  assert.equal(summary.translatedCells, 6);
  assert.equal(summary.errorCells, 0);
  // Batch packing: only 2 API calls total (1 pack per language) instead of 6!
  assert.equal(summary.apiCalls, 2);
  assert.ok(items[0].cells[44].translatedText.includes("{{user}}"));
  assert.equal(items[2].cells[44].fromCache, true);
  assert.equal(items[2].cells[44].translatedText, items[0].cells[44].translatedText);
  assert.equal(items[3].cells[44].status, "skipped");
});

test("batchEngine — transparently falls back to per-item when packed markers are stripped, and supports retry-only-failed", async () => {
  const imported = parseBatchInput(["One", "Two", "Three"].join("\n"), "lines");
  const items: BatchItem[] = imported.items.map((it) => ({ ...it, cells: {} }));
  const targets: BatchTargetLanguage[] = [{ id: 44, name: "Portuguese", code: "pt" }];

  let failTwo = true;
  const firstRun = await runBatchTranslation({
    items,
    targetLanguages: targets,
    options: { ...DEFAULT_BATCH_OPTIONS, concurrency: 2, enableBatchPacking: true },
    translate: async (text) => {
      // Simulate provider stripping [[[HB0]]] markers on packed requests
      if (text.includes("[[[HB0]]]")) return "corrupted packed response without markers";
      if (failTwo && text.trim() === "Two") throw new Error("401 unauthorized simulated");
      return `PT:${text}`;
    },
    onCellUpdate: (itemId, langId, patch) => {
      const target = items.find((i) => i.id === itemId);
      if (target) target.cells[langId] = patch;
    },
  });

  assert.equal(firstRun.translatedCells, 2);
  assert.equal(firstRun.errorCells, 1);
  assert.equal(items[0].cells[44].translatedText, "PT:One");
  assert.equal(items[1].cells[44].status, "error");
  assert.equal(items[2].cells[44].translatedText, "PT:Three");

  // Retry ONLY the failed cell
  failTwo = false;
  const retryRun = await runBatchTranslation({
    items,
    targetLanguages: targets,
    options: { ...DEFAULT_BATCH_OPTIONS, concurrency: 2, enableBatchPacking: true },
    onlyCells: [{ itemId: items[1].id, langId: 44 }],
    translate: async (text) => `PT:${text}`,
    onCellUpdate: (itemId, langId, patch) => {
      const target = items.find((i) => i.id === itemId);
      if (target) target.cells[langId] = patch;
    },
  });

  assert.equal(retryRun.totalCells, 1);
  assert.equal(retryRun.translatedCells, 1);
  assert.equal(retryRun.errorCells, 0);
  assert.equal(items[1].cells[44].status, "done");
  assert.equal(items[1].cells[44].translatedText, "PT:Two");
});

test("batchExporter — produces UTF-8 BOM CSV, TSV, and Markdown table cleanly", () => {
  const items: BatchItem[] = [
    {
      id: "1",
      index: 0,
      key: "greeting",
      sourceText: 'Hello, "Hibi"',
      cells: {
        44: { status: "done", translatedText: 'Olá, "Hibi"', edited: false, warnings: [] },
      },
    },
  ];
  const langs: BatchTargetLanguage[] = [{ id: 44, name: "Portuguese", code: "pt" }];

  const csv = exportBatchTranslations({ items, targetLanguages: langs, format: "csv" });
  assert.ok(csv.content.startsWith("\uFEFF"));
  assert.ok(csv.content.includes('greeting,"Hello, ""Hibi""","Olá, ""Hibi"""'));

  const tsv = exportBatchTranslations({ items, targetLanguages: langs, format: "tsv" });
  assert.ok(tsv.content.includes("key\tsource\tpt"));

  const md = exportBatchTranslations({ items, targetLanguages: langs, format: "markdown" });
  assert.ok(md.content.includes("| Chave | Origem | Portuguese (pt) |"));
});

test("batchEngine — fast-fails circuit-breaker and 503 errors without hammering per-item fallback", async () => {
  const imported = parseBatchInput(["Alpha", "Beta", "Gamma", "Delta"].join("\n"), "lines");
  const items: BatchItem[] = imported.items.map((it) => ({ ...it, cells: {} }));
  const targets: BatchTargetLanguage[] = [{ id: 44, name: "Portuguese", code: "pt" }];

  let calls = 0;
  const summary = await runBatchTranslation({
    items,
    targetLanguages: targets,
    options: { ...DEFAULT_BATCH_OPTIONS, concurrency: 2, enableBatchPacking: true },
    translate: async () => {
      calls += 1;
      throw new Error("Serviço em pausa temporária (circuit breaker open). Aguarde ~20s.");
    },
    onCellUpdate: (itemId, langId, patch) => {
      const target = items.find((i) => i.id === itemId);
      if (target) target.cells[langId] = patch;
    },
  });

  // Only 1 packed API call made (no retry loop and no 4x per-item storm)
  assert.equal(calls, 1);
  assert.equal(summary.apiCalls, 1);
  assert.equal(summary.errorCells, 4);
  assert.equal(items.every((it) => it.cells[44]?.status === "error"), true);
});

