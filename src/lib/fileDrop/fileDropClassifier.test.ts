import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyFileDescriptor,
  formatDropBytes,
  inspectJsonContentKind,
  normalizeFileExtension,
  resolveDropPlan,
  resolveFilesForExplicitTarget,
  summarizeDragDataTransfer,
  validateDroppedFiles,
} from "./fileDropClassifier";

test("normalizeFileExtension handles paths, uppercase, and edge cases", () => {
  assert.equal(normalizeFileExtension("Report.PDF"), "pdf");
  assert.equal(normalizeFileExtension("folder/sub/movie.en.SRT"), "srt");
  assert.equal(normalizeFileExtension("README"), "");
  assert.equal(normalizeFileExtension(".env"), "");
  assert.equal(normalizeFileExtension("bundle.hibi-plugin.json"), "json");
});

test("classifyFileDescriptor detects all Hibi file categories accurately", () => {
  assert.equal(
    classifyFileDescriptor({ name: "shot.png", type: "image/png", size: 1200 }),
    "image"
  );
  assert.equal(
    classifyFileDescriptor({ name: "contract.docx", type: "", size: 5000 }),
    "document"
  );
  assert.equal(
    classifyFileDescriptor({ name: "episode.srt", type: "", size: 900 }),
    "document"
  );
  assert.equal(
    classifyFileDescriptor({ name: "notes.txt", type: "text/plain", size: 500 }),
    "plain_text"
  );
  assert.equal(
    classifyFileDescriptor({ name: "glossary.csv", type: "text/csv", size: 2048 }),
    "dictionary_csv"
  );
  assert.equal(
    classifyFileDescriptor({ name: "eng-por.xdxf", type: "application/xml", size: 12000 }),
    "dictionary_xdxf"
  );
  assert.equal(
    classifyFileDescriptor({ name: "wiktionary.xdxf.dz", type: "application/gzip", size: 240000 }),
    "dictionary_xdxf"
  );
  assert.equal(
    classifyFileDescriptor({ name: "lexicon.xdxf.gz", type: "", size: 95000 }),
    "dictionary_xdxf"
  );
  assert.equal(
    classifyFileDescriptor({ name: "bundle.xdxf.zip", type: "application/zip", size: 180000 }),
    "dictionary_xdxf"
  );
  assert.equal(
    classifyFileDescriptor({ name: "messages.properties", type: "", size: 400 }),
    "batch_structured"
  );
  assert.equal(
    classifyFileDescriptor({ name: "voice.mp3", type: "audio/mpeg", size: 42000 }),
    "audio"
  );
  assert.equal(
    classifyFileDescriptor({ name: "pt-BR.toml", type: "", size: 14000 }),
    "locale_toml"
  );
  assert.equal(
    classifyFileDescriptor({ name: "my-tool.hibi-plugin.json", type: "application/json", size: 800 }),
    "plugin_bundle"
  );
  assert.equal(
    classifyFileDescriptor({ name: "locales.json", type: "application/json", size: 800 }),
    "json_generic"
  );
  assert.equal(
    classifyFileDescriptor({ name: "installer.exe", type: "application/octet-stream", size: 800 }),
    "unsupported"
  );
});

test("inspectJsonContentKind distinguishes plugins, layout profiles, and batch i18n JSON", () => {
  const pluginJson = JSON.stringify({
    manifest: { id: "community.sample", name: "Sample", version: "1.0.0" },
    code: "export function run() { return {}; }",
  });
  assert.equal(inspectJsonContentKind(pluginJson, "sample.json"), "plugin_bundle");

  const layoutJson = JSON.stringify({
    schema: "hibi.layout.profiles/v1",
    profiles: [{ id: "p1", name: "Zen", config: { sidebarMode: "hidden" } }],
  });
  assert.equal(inspectJsonContentKind(layoutJson, "hibi-layouts.json"), "layout_profiles");

  const i18nJson = JSON.stringify({ nav: { home: "Home", about: "About" } });
  assert.equal(inspectJsonContentKind(i18nJson, "en.json"), "batch_json");
});

test("validateDroppedFiles rejects empty, oversized, unsupported, and skips OS junk", () => {
  const result = validateDroppedFiles([
    { id: "1", name: ".DS_Store", size: 200, type: "" },
    { id: "2", name: "empty.txt", size: 0, type: "text/plain" },
    { id: "3", name: "huge.pdf", size: 30 * 1024 * 1024, type: "application/pdf" },
    { id: "4", name: "virus.exe", size: 4000, type: "application/x-msdownload" },
    { id: "5", name: "valid.png", size: 12000, type: "image/png" },
    {
      id: "6",
      name: "i18n.json",
      size: 600,
      type: "application/json",
      resolvedJsonKind: "batch_json",
    },
  ]);

  assert.equal(result.ignoredSystemCount, 1);
  assert.equal(result.accepted.length, 2);
  assert.equal(result.accepted[0].category, "image");
  assert.equal(result.accepted[1].category, "batch_json");
  assert.equal(result.rejected.length, 3);
  assert.deepEqual(
    result.rejected.map((r) => r.code),
    ["empty", "too_large", "unsupported"]
  );
});

test("resolveDropPlan routes images directly to OCR and documents directly to Documents", () => {
  const imgValidation = validateDroppedFiles([
    { id: "img-1", name: "manga.webp", size: 45000, type: "image/webp" },
  ]);
  const imgPlan = resolveDropPlan(imgValidation.accepted, imgValidation.rejected, {
    activeTab: "translate",
  });
  assert.equal(imgPlan.needsChooser, false);
  assert.equal(imgPlan.primaryTarget?.id, "ocr");

  const docValidation = validateDroppedFiles([
    { id: "doc-1", name: "subtitles.srt", size: 2400, type: "" },
  ]);
  const docPlan = resolveDropPlan(docValidation.accepted, docValidation.rejected, {
    activeTab: "translate",
  });
  assert.equal(docPlan.needsChooser, false);
  assert.equal(docPlan.primaryTarget?.id, "documents");
});

test("resolveDropPlan handles context-aware CSV routing and chooser", () => {
  const csvValidation = validateDroppedFiles([
    { id: "csv-1", name: "terms.csv", size: 1800, type: "text/csv" },
  ]);

  // On translate tab -> ambiguous between Dictionary CSV and Batch -> needs chooser
  const onTranslate = resolveDropPlan(csvValidation.accepted, [], { activeTab: "translate" });
  assert.equal(onTranslate.needsChooser, true);
  assert.deepEqual(
    onTranslate.targets.map((t) => t.id),
    ["dictionary_csv", "batch"]
  );

  // On dictionary tab -> auto-route to dictionary_csv
  const onDict = resolveDropPlan(csvValidation.accepted, [], { activeTab: "dictionary" });
  assert.equal(onDict.needsChooser, false);
  assert.equal(onDict.primaryTarget?.id, "dictionary_csv");

  // On batch tab -> auto-route to batch
  const onBatch = resolveDropPlan(csvValidation.accepted, [], { activeTab: "batch" });
  assert.equal(onBatch.needsChooser, false);
  assert.equal(onBatch.primaryTarget?.id, "batch");

  // XDXF files always auto-route directly to offline dictionary from any tab
  const xdxfValidation = validateDroppedFiles([
    { id: "xdxf-1", name: "eng-por.xdxf.dz", size: 42000, type: "" },
  ]);
  const xdxfPlan = resolveDropPlan(xdxfValidation.accepted, [], { activeTab: "translate" });
  assert.equal(xdxfPlan.needsChooser, false);
  assert.equal(xdxfPlan.primaryTarget?.id, "dictionary_csv");
});

test("resolveDropPlan distinguishes short vs long plain text files", () => {
  const shortTxt = validateDroppedFiles([
    { id: "t-1", name: "note.txt", size: 512, type: "text/plain" },
  ]);
  const shortPlan = resolveDropPlan(shortTxt.accepted, [], { activeTab: "translate" });
  assert.equal(shortPlan.needsChooser, false);
  assert.equal(shortPlan.primaryTarget?.id, "translate_text");

  const longTxt = validateDroppedFiles([
    { id: "t-2", name: "chapter.txt", size: 64 * 1024, type: "text/plain" },
  ]);
  const longPlan = resolveDropPlan(longTxt.accepted, [], { activeTab: "translate" });
  assert.equal(longPlan.needsChooser, true);
  assert.equal(longPlan.primaryTarget?.id, "documents");
});

test("resolveDropPlan routes multi-file text/json bundles to Batch and mixed types to chooser", () => {
  const multiBatch = validateDroppedFiles([
    { id: "b1", name: "en.json", size: 300, type: "application/json", resolvedJsonKind: "batch_json" },
    { id: "b2", name: "extra.txt", size: 220, type: "text/plain" },
  ]);
  const batchPlan = resolveDropPlan(multiBatch.accepted, [], { activeTab: "translate" });
  assert.equal(batchPlan.needsChooser, false);
  assert.equal(batchPlan.primaryTarget?.id, "batch");
  assert.deepEqual(batchPlan.primaryTarget?.fileIds, ["b1", "b2"]);

  const mixed = validateDroppedFiles([
    { id: "m1", name: "slide.png", size: 15000, type: "image/png" },
    { id: "m2", name: "script.srt", size: 2200, type: "" },
  ]);
  const mixedPlan = resolveDropPlan(mixed.accepted, [], { activeTab: "translate" });
  assert.equal(mixedPlan.needsChooser, true);
  assert.deepEqual(
    mixedPlan.targets.map((t) => t.id),
    ["ocr", "documents"]
  );
});

test("resolveFilesForExplicitTarget filters compatible files cleanly", () => {
  const mixed = validateDroppedFiles([
    { id: "m1", name: "slide.png", size: 15000, type: "image/png" },
    { id: "m2", name: "glossary.csv", size: 2200, type: "text/csv" },
    { id: "m3", name: "notes.txt", size: 1200, type: "text/plain" },
  ]);

  assert.deepEqual(
    resolveFilesForExplicitTarget(mixed.accepted, "ocr").map((f) => f.id),
    ["m1"]
  );
  assert.deepEqual(
    resolveFilesForExplicitTarget(mixed.accepted, "batch").map((f) => f.id),
    ["m2", "m3"]
  );
  assert.deepEqual(
    resolveFilesForExplicitTarget(mixed.accepted, "documents").map((f) => f.id),
    ["m3"]
  );
});

test("summarizeDragDataTransfer provides contextual live previews during dragover", () => {
  const imgPreview = summarizeDragDataTransfer(
    [{ kind: "file", type: "image/png" }],
    { activeTab: "translate" }
  );
  assert.equal(imgPreview.suggestedTarget, "ocr");
  assert.match(imgPreview.headline, /OCR/i);

  const csvPreview = summarizeDragDataTransfer(
    [{ kind: "file", type: "text/csv" }],
    { activeTab: "dictionary" }
  );
  assert.equal(csvPreview.suggestedTarget, "dictionary_csv");

  const emptyMimeOnDocs = summarizeDragDataTransfer(
    [{ kind: "file", type: "" }],
    { activeTab: "documents" }
  );
  assert.equal(emptyMimeOnDocs.suggestedTarget, "documents");
});

test("formatDropBytes formats sizes cleanly", () => {
  assert.equal(formatDropBytes(0), "0 B");
  assert.equal(formatDropBytes(750), "750 B");
  assert.equal(formatDropBytes(1536), "1.5 KB");
  assert.equal(formatDropBytes(2.5 * 1024 * 1024), "2.50 MB");
});

test("fileDropClassifier localizes target labels, errors, plans, and drag previews via custom translator", () => {
  const enT = (key: string, params?: Record<string, string | number>) => {
    const dict: Record<string, string> = {
      "ui_file_drop.err_empty_file": "Empty file (0 B).",
      "ui_file_drop.summary_images_ready": "{count} image(s) ready for OCR.",
      "ui_file_drop.target_ocr_label": "Extract Text with OCR",
      "ui_file_drop.target_ocr_desc": "Open in OCR Workspace.",
      "ui_file_drop.drag_ocr_headline": "Drop to extract text with OCR",
      "ui_file_drop.drag_ocr_detail": "Images open directly in OCR.",
    };
    const tmpl = dict[key] ?? key;
    return tmpl.replace(/\{count\}/g, String(params?.count ?? ""));
  };

  const validated = validateDroppedFiles(
    [
      { id: "e1", name: "empty.txt", size: 0, type: "text/plain" },
      { id: "i1", name: "shot.png", size: 1200, type: "image/png" },
    ],
    enT
  );
  assert.equal(validated.rejected[0]?.reason, "Empty file (0 B).");

  const plan = resolveDropPlan(validated.accepted, validated.rejected, { activeTab: "translate" }, enT);
  assert.equal(plan.summaryLine, "1 image(s) ready for OCR.");
  assert.equal(plan.primaryTarget?.label, "Extract Text with OCR");

  const preview = summarizeDragDataTransfer(
    [{ kind: "file", type: "image/png" }],
    { activeTab: "translate" },
    enT
  );
  assert.equal(preview.headline, "Drop to extract text with OCR");
});
