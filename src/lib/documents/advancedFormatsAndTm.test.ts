import assert from "node:assert/strict";
import { describe, it } from "node:test";
import JSZip from "jszip";
import { DEFAULT_DOCUMENT_OPTIONS, type ContextWindowPair } from "@/types/documents";
import {
  createSampleDocument,
  detectDocumentFormat,
  exportTranslatedDocument,
  parseDocumentFile,
} from "@/lib/documents/documentService";
import { parseEpubDocument } from "@/lib/documents/epubFormat";
import { parseAssTimecode, formatAssTimecode } from "@/lib/documents/assFormat";
import { shiftAllSubtitleTimings } from "@/lib/documents/subtitleEditorEngine";
import {
  TranslationMemoryStore,
  computeTmSimilarityScore,
  exportTranslationMemoryToTmx,
  parseTmxXml,
} from "@/lib/documents/translationMemory";
import {
  maskProtectedSpans,
  restoreProtectedSpans,
  runDocumentTranslation,
} from "@/lib/documents/translationEngine";
import { buildReadOnlyContextPromptBlock } from "@/lib/aiEngine";

describe("documents — EPUB 3 lossless round-trip & security", () => {
  it("parses spine chapters in order, preserves CSS & inline tags, and writes valid EPUB 3", async () => {
    assert.equal(detectDocumentFormat("light_novel.EPUB"), "epub");
    const sample = await createSampleDocument("epub");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);

    assert.equal(parsed.format, "epub");
    assert.equal(parsed.pageCount, 2);
    assert.ok(parsed.segments.length >= 6);
    assert.ok(parsed.segments.some((s) => s.sourceText.includes("<em>Glass Arch</em>")));

    for (const seg of parsed.segments) {
      seg.translatedText = seg.sourceText
        .replace("Chapter 1: Lanterns Over Harbor Seven", "Capítulo 1: Lanternas Sobre o Porto Sete")
        .replace("Mira adjusted her brass compass", "Mira ajustou sua bússola de latão");
    }

    const exported = await exportTranslatedDocument(parsed, "epub", true, "pt");
    assert.equal(exported.fileName, "glass_horizon_demo_pt_bilingue.epub");

    const outZip = await JSZip.loadAsync(exported.bytes);
    const mimeEntry = outZip.file("mimetype");
    assert.ok(mimeEntry);
    assert.equal(await mimeEntry.async("string"), "application/epub+zip");
    assert.ok(outZip.file("OEBPS/styles.css"));

    const ch1Out = await outZip.file("OEBPS/chapter1.xhtml")?.async("string");
    assert.ok(ch1Out?.includes("Capítulo 1: Lanternas Sobre o Porto Sete"));
    assert.ok(ch1Out?.includes("<em>Glass Arch</em>"));
    assert.ok(ch1Out?.includes("hibi-bilingual-source"));

    // Confirm re-parsing the exported EPUB works cleanly
    const reparsed = await parseDocumentFile(exported.fileName, exported.bytes);
    assert.ok(
      reparsed.segments.some((s) => s.sourceText.includes("Mira ajustou sua bússola de latão"))
    );
  });

  it("rejects zip-slip paths inside EPUB archives", async () => {
    const evil = new JSZip();
    evil.file("../escape.xhtml", "<html/>");
    const bytes = await evil.generateAsync({ type: "uint8array" });
    await assert.rejects(() => parseEpubDocument("evil.epub", bytes), /unsafe/i);
  });
});

describe("documents — ASS/SSA anime subtitle round-trip", () => {
  it("preserves [V4+ Styles], Comment lines, override tags, timings, and bilingual export", async () => {
    assert.equal(detectDocumentFormat("anime.ass"), "ass");
    assert.equal(detectDocumentFormat("classic.ssa"), "ssa");
    assert.equal(parseAssTimecode("0:01:05.50"), 65_500);
    assert.equal(formatAssTimecode(65_500), "0:01:05.50");

    const sample = await createSampleDocument("ass");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.equal(parsed.format, "ass");
    assert.equal(parsed.segments.length, 4);
    assert.ok(parsed.segments[0].sourceText.includes("{\\an8\\fad(250,250)}"));
    assert.ok(parsed.segments[1].sourceText.includes("\\N"));
    assert.ok(parsed.segments[2].sourceText.includes("{\\pos(960,960)}"));

    // Shift all subtitle timings by +500ms and translate
    const shifted = shiftAllSubtitleTimings(parsed, 500);
    assert.equal(shifted.segments[0].subtitleMeta?.startMs, 1700);

    shifted.segments[0].translatedText = "{\\an8\\fad(250,250)}Episódio 4: O Observatório da Meia-Noite";
    shifted.segments[1].translatedText = "Espere por mim na plataforma norte!\\N{\\i1}O trem expresso parte em dois minutos.{\\i0}";

    const mono = await exportTranslatedDocument(shifted, "ass", false, "pt");
    const monoText = new TextDecoder().decode(mono.bytes);
    assert.ok(monoText.includes("[V4+ Styles]"));
    assert.ok(monoText.includes("Comment: 0,0:00:00.00"));
    assert.ok(monoText.includes("Dialogue: 0,0:00:01.70,0:00:05.30,Sign,Title,0,0,0,,{\\an8\\fad(250,250)}Episódio 4"));

    const bi = await exportTranslatedDocument(shifted, "ass", true, "pt");
    const biText = new TextDecoder().decode(bi.bytes);
    assert.ok(biText.includes("\\N{\\fs18\\alpha&H28&}"));
  });
});

describe("documents — Markdown AST parser (code & frontmatter safe)", () => {
  it("skips YAML frontmatter and fenced code blocks while preserving inline code, links, and tables", async () => {
    assert.equal(detectDocumentFormat("README.md"), "md");
    assert.equal(detectDocumentFormat("guide.markdown"), "md");

    const sample = await createSampleDocument("md");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.equal(parsed.format, "md");

    // Frontmatter & code fence contents must NEVER appear in extracted segments
    const allSources = parsed.segments.map((s) => s.sourceText).join("\n");
    assert.ok(!allSources.includes("slug: hibi-release-guide"));
    assert.ok(!allSources.includes("export function keepVerbatim"));
    assert.ok(allSources.includes("Hibi Markdown AST Pipeline"));
    assert.ok(parsed.segments.some((s) => s.kind === "table_cell"));

    // Verify inline code & link URL destination masking
    const para = parsed.segments.find((s) => s.sourceText.includes("`inlineCode()`"));
    assert.ok(para);
    const { masked, tokens } = maskProtectedSpans(para.sourceText, [], true);
    assert.ok(!masked.includes("inlineCode()"));
    assert.ok(!masked.includes("https://hibi.dev/docs"));
    const restored = restoreProtectedSpans(masked.replace("Our AST parser", "Nosso parser AST"), tokens);
    assert.ok(restored.includes("`inlineCode()`"));
    assert.ok(restored.includes("(https://hibi.dev/docs)"));

    para.translatedText = restored;
    const exported = await exportTranslatedDocument(parsed, "md", false, "pt");
    const outMd = new TextDecoder().decode(exported.bytes);
    assert.ok(outMd.startsWith("---\ntitle: Hibi Release Guide"));
    assert.ok(outMd.includes("```ts\n// Untouched code block"));
    assert.ok(outMd.includes("Nosso parser AST"));
    assert.ok(outMd.includes("| --- | --- | --- |"));
  });
});

describe("documents — Developer i18n formats (JSON, PO, YAML, TOML) & XLSX", () => {
  it("preserves JSON structure, primitives, and interpolation placeholders", async () => {
    const sample = await createSampleDocument("json");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.equal(parsed.format, "json");
    assert.equal(parsed.segments.length, 6);
    assert.equal(parsed.segments[0].contextLabel, "app.title");

    // Verify placeholder protection for {{userName}}, {count}, %d
    const welcome = parsed.segments.find((s) => s.contextLabel === "app.welcome");
    assert.ok(welcome);
    const { masked, tokens } = maskProtectedSpans(welcome.sourceText, [], true);
    assert.ok(!masked.includes("{{userName}}"));
    assert.ok(!masked.includes("{count}"));
    welcome.translatedText = restoreProtectedSpans(
      masked.replace("Welcome back,", "Bem-vindo de volta,"),
      tokens
    );
    assert.ok(welcome.translatedText.includes("{{userName}}"));
    assert.ok(welcome.translatedText.includes("{count}"));

    const exported = await exportTranslatedDocument(parsed, "json", false, "pt");
    const outObj = JSON.parse(new TextDecoder().decode(exported.bytes)) as {
      app: { welcome: string };
      meta: { version: number; strictMode: boolean };
    };
    assert.equal(outObj.meta.version, 2);
    assert.equal(outObj.meta.strictMode, true);
    assert.ok(outObj.app.welcome.includes("Bem-vindo de volta, {{userName}}"));
  });

  it("preserves GNU Gettext PO headers, comments, msgctxt, and writes msgstr cleanly", async () => {
    const sample = await createSampleDocument("po");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.equal(parsed.format, "po");
    assert.equal(parsed.segments.length, 3);
    assert.ok(parsed.segments[0].contextLabel.includes("[navigation]"));

    parsed.segments[0].translatedText = "Abrir Estúdio de Documentos";
    parsed.segments[1].translatedText = "Exportados %d segmentos com sucesso.";

    const exported = await exportTranslatedDocument(parsed, "po", false, "pt");
    const outPo = new TextDecoder().decode(exported.bytes);
    assert.ok(outPo.includes('"Project-Id-Version: Hibi App 2.0\\n"'));
    assert.ok(outPo.includes('msgctxt "navigation"'));
    assert.ok(outPo.includes('msgstr "Abrir Estúdio de Documentos"'));
    assert.ok(outPo.includes("#, c-format"));
  });

  it("preserves YAML comments, booleans/numbers, and block scalars", async () => {
    const sample = await createSampleDocument("yaml");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.equal(parsed.format, "yaml");
    assert.equal(parsed.segments.length, 3);
    assert.equal(parsed.segments[0].contextLabel, "dashboard.title");

    parsed.segments[0].translatedText = "Visão Geral da Tradução";
    parsed.segments[1].translatedText = "Olá, %{name}! Pronto para localizar?";

    const exported = await exportTranslatedDocument(parsed, "yaml", false, "pt");
    const outYaml = new TextDecoder().decode(exported.bytes);
    assert.ok(outYaml.includes("# Hibi UI strings"));
    assert.ok(outYaml.includes("auto_save: true"));
    assert.ok(outYaml.includes("max_concurrency: 4"));
    assert.ok(outYaml.includes("Visão Geral da Tradução"));
    assert.ok(outYaml.includes("%{name}"));
  });

  it("preserves TOML sections, comments, and numeric keys", async () => {
    const sample = await createSampleDocument("toml");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.equal(parsed.format, "toml");
    assert.equal(parsed.segments.length, 4);
    assert.equal(parsed.segments[0].contextLabel, "studio.title");

    parsed.segments[0].translatedText = "Estúdio de Tradução de Documentos";
    const exported = await exportTranslatedDocument(parsed, "toml", false, "pt");
    const outToml = new TextDecoder().decode(exported.bytes);
    assert.ok(outToml.includes("[studio]"));
    assert.ok(outToml.includes("max_file_mb = 25"));
    assert.ok(outToml.includes('title = "Estúdio de Tradução de Documentos"'));
  });

  it("parses and exports multi-sheet XLSX workbooks while keeping numbers and formulas untouched", async () => {
    const sample = await createSampleDocument("xlsx");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.equal(parsed.format, "xlsx");
    assert.equal(parsed.pageCount, 2);
    assert.ok(parsed.segments.some((s) => s.contextLabel === "UI_Strings!B2"));
    assert.ok(parsed.segments.some((s) => s.contextLabel === "Pricing!A2"));
    // Numeric 49 and formula B2*2 must NOT be extracted as translatable text
    assert.ok(!parsed.segments.some((s) => s.sourceText === "49" || s.sourceText.includes("B2*2")));

    const homeSeg = parsed.segments.find((s) => s.contextLabel === "UI_Strings!B2");
    assert.ok(homeSeg);
    homeSeg.translatedText = "Painel Inicial";

    const exported = await exportTranslatedDocument(parsed, "xlsx", false, "pt");
    const outZip = await JSZip.loadAsync(exported.bytes);
    const sheet2Xml = await outZip.file("xl/worksheets/sheet2.xml")?.async("string");
    assert.ok(sheet2Xml?.includes("<f>B2*2</f>"));

    const reparsed = await parseDocumentFile(exported.fileName, exported.bytes);
    const reparsedHome = reparsed.segments.find((s) => s.contextLabel === "UI_Strings!B2");
    assert.equal(reparsedHome?.sourceText, "Painel Inicial");
  });
});

describe("documents — Translation Memory (80–99% fuzzy + TMX 1.4b) & LLM Context Window", () => {
  it("computes exact (100%) and fuzzy (80–99%) matches and round-trips TMX 1.4b XML", () => {
    const store = new TranslationMemoryStore({ persist: false });
    store.upsert({
      sourceLang: "en",
      targetLang: "pt-BR",
      sourceText: "Save your changes before closing the document.",
      targetText: "Salve suas alterações antes de fechar o documento.",
      originDoc: "manual.docx",
    });

    // Exact match (case & extra spaces normalized)
    const exact = store.findBestMatch(
      "  save your changes before closing the document. ",
      "en-US",
      "pt",
      80
    );
    assert.ok(exact);
    assert.equal(exact.score, 100);
    assert.equal(exact.exact, true);

    // Fuzzy match (80–99%)
    const fuzzyScore = computeTmSimilarityScore(
      "Save your changes before closing the document.",
      "Save your changes before closing the window."
    );
    assert.ok(fuzzyScore >= 80 && fuzzyScore <= 99, `Expected 80..99, got ${fuzzyScore}`);

    const fuzzy = store.findBestMatch(
      "Save your changes before closing the window.",
      "en",
      "pt",
      80
    );
    assert.ok(fuzzy);
    assert.equal(fuzzy.exact, false);
    assert.ok(fuzzy.score >= 80 && fuzzy.score <= 99);

    // Unrelated text returns null
    assert.equal(store.findBestMatch("Completely different paragraph here.", "en", "pt", 80), null);

    // TMX 1.4b export -> parse -> import into fresh store
    const tmx = exportTranslationMemoryToTmx(store.getEntries());
    assert.ok(tmx.includes('<tmx version="1.4">'));
    assert.ok(tmx.includes('<tuv xml:lang="en">'));
    assert.ok(tmx.includes('<tuv xml:lang="pt">'));

    const parsedTmx = parseTmxXml(tmx);
    assert.equal(parsedTmx.entries.length, 1);
    const fresh = new TranslationMemoryStore({ persist: false });
    fresh.bulkUpsert(parsedTmx.entries);
    const importedMatch = fresh.findBestMatch(
      "Save your changes before closing the document.",
      "en",
      "pt",
      100
    );
    assert.equal(importedMatch?.matchedTarget, "Salve suas alterações antes de fechar o documento.");
  });

  it("auto-reuses TM hits, surfaces fuzzy suggestions, and passes 2–3 read-only context sentences to LLMs", async () => {
    const store = new TranslationMemoryStore({ persist: false });
    store.upsert({
      sourceLang: "en",
      targetLang: "pt",
      sourceText: "Captain Ren boarded the midnight ferry.",
      targetText: "O Capitão Ren embarcou na balsa da meia-noite.",
    });

    // Create enough segments so AI batch packing splits into >= 2 batches (maxItemsPerBatch = 16)
    const segments = [
      // Exact TM match (100%) -> auto-reused without API call and seeds rolling context!
      {
        id: "seg-tm-exact",
        index: 0,
        sourceText: "Captain Ren boarded the midnight ferry.",
        translatedText: "",
        status: "pending" as const,
        edited: false,
        error: null,
        contextLabel: "#1",
        kind: "paragraph" as const,
      },
      // Fuzzy TM match (80–99%) -> flagged as suggestion when threshold is 100
      {
        id: "seg-tm-fuzzy",
        index: 1,
        sourceText: "Captain Ren boarded the morning ferry.",
        translatedText: "",
        status: "pending" as const,
        edited: false,
        error: null,
        contextLabel: "#2",
        kind: "paragraph" as const,
      },
      ...Array.from({ length: 17 }, (_, i) => ({
        id: `seg-body-${i}`,
        index: i + 2,
        sourceText: `Sentence number ${i + 1} continues Mira's journey across the harbor.`,
        translatedText: "",
        status: "pending" as const,
        edited: false,
        error: null,
        contextLabel: `#${i + 3}`,
        kind: "paragraph" as const,
      })),
    ];

    const capturedContexts: (ContextWindowPair[] | undefined)[] = [];
    const fuzzyPatches: { id: string; score: number; applied: boolean }[] = [];

    const summary = await runDocumentTranslation({
      segments,
      options: {
        ...DEFAULT_DOCUMENT_OPTIONS,
        useTranslationMemory: true,
        tmAutoApplyThreshold: 100,
        contextWindowSize: 3,
      },
      isAiEngine: true,
      lookupTranslationMemory: (txt) => store.findBestMatch(txt, "en", "pt", 80),
      storeTranslationMemory: (src, tgt) =>
        store.upsert({ sourceLang: "en", targetLang: "pt", sourceText: src, targetText: tgt }),
      translate: async (text, ctx) => {
        capturedContexts.push(ctx?.contextWindow);
        return text
          .split(/(\[\[\[HB\d+\]\]\])/)
          .map((part) =>
            /^\[\[\[HB\d+\]\]\]$/.test(part) || !part.trim() ? part : `[PT] ${part.trim()}`
          )
          .join("\n");
      },
      onSegmentUpdate: (id, patch) => {
        if (patch.tmMatch) {
          fuzzyPatches.push({ id, score: patch.tmMatch.score, applied: patch.tmMatch.applied });
        }
      },
    });

    assert.equal(summary.errors, 0);
    assert.equal(summary.tmHits, 1);
    assert.equal(summary.fuzzySuggestions, 1);
    assert.ok(fuzzyPatches.some((p) => p.id === "seg-tm-exact" && p.score === 100 && p.applied));
    assert.ok(
      fuzzyPatches.some(
        (p) => p.id === "seg-tm-fuzzy" && p.score >= 80 && p.score < 100 && !p.applied
      )
    );

    // Batch 1 received the 1 exact TM translation as read-only context; Batch 2 received the last 3 translated sentences!
    assert.equal(capturedContexts.length, 2);
    assert.equal(capturedContexts[0]?.length, 1);
    assert.equal(
      capturedContexts[0]?.[0].target,
      "O Capitão Ren embarcou na balsa da meia-noite."
    );
    assert.equal(capturedContexts[1]?.length, 3);

    // Verify system prompt formatter keeps context strictly read-only
    const promptBlock = buildReadOnlyContextPromptBlock(capturedContexts[1]);
    assert.ok(promptBlock.includes("READ-ONLY PREVIOUS CONTEXT"));
    assert.ok(promptBlock.includes("DO NOT TRANSLATE OR REPEAT"));
    assert.ok(promptBlock.includes("3. Source:"));
  });
});
