import assert from "node:assert/strict";
import { describe, it } from "node:test";
import JSZip from "jszip";
import {
  DEFAULT_DOCUMENT_OPTIONS,
  type GlossaryTerm,
} from "@/types/documents";
import {
  calculateSubtitleCps,
  parseSubtitleDocument,
  serializeSubtitleDocument,
} from "@/lib/documents/subtitleFormat";
import { parseTxtDocument, serializeTxtDocument } from "@/lib/documents/txtFormat";
import {
  exportTranslatedDocx,
  isSafeZipEntryPath,
  parseDocxDocument,
} from "@/lib/documents/docxFormat";
import {
  exportTranslatedPdf,
  joinWrappedPdfLines,
  parsePdfDocument,
  reconstructPdfPageBlocks,
} from "@/lib/documents/pdfFormat";
import {
  buildBatchPromptText,
  detectSkipReason,
  maskProtectedSpans,
  packTranslationBatches,
  parseBatchResponse,
  restoreProtectedSpans,
  runDocumentTranslation,
} from "@/lib/documents/translationEngine";
import {
  createSampleDocument,
  detectDocumentFormat,
  exportTranslatedDocument,
  parseDocumentFile,
  sanitizeExportFileName,
} from "@/lib/documents/documentService";

describe("documents — SRT & WebVTT subtitle round-trip", () => {
  it("preserves SRT timestamps, multi-line cues, inline tags, CPS metrics, and bilingual export", () => {
    const srt = [
      "1",
      "00:00:01,000 --> 00:00:03,500",
      "<i>Hello world!</i>",
      "",
      "2",
      "00:00:04,000 --> 00:00:07,000",
      "{\\an8}Second line here.",
      "",
    ].join("\r\n");

    const parsed = parseSubtitleDocument("movie.srt", srt.length, srt, "srt");
    assert.equal(parsed.format, "srt");
    assert.equal(parsed.segments.length, 2);
    assert.equal(parsed.segments[0].sourceText, "<i>Hello world!</i>");
    assert.equal(parsed.segments[0].subtitleMeta?.startMs, 1000);
    assert.equal(parsed.segments[0].subtitleMeta?.endMs, 3500);
    assert.equal(calculateSubtitleCps("<i>Hello world!</i>", 1000, 3500), 4.8);

    parsed.segments[0].translatedText = "<i>Olá mundo!</i>";
    parsed.segments[1].translatedText = "{\\an8}Segunda linha aqui.";

    const mono = serializeSubtitleDocument(parsed, false);
    assert.ok(mono.includes("00:00:01,000 --> 00:00:03,500\r\n<i>Olá mundo!</i>"));
    assert.ok(mono.includes("00:00:04,000 --> 00:00:07,000\r\n{\\an8}Segunda linha aqui."));

    const bi = serializeSubtitleDocument(parsed, true);
    assert.ok(bi.includes("<i>Olá mundo!</i>\r\n<i>Hello world!</i>"));
  });

  it("preserves WebVTT header, NOTE/STYLE blocks, cue IDs, and cue settings", () => {
    const vtt = [
      "WEBVTT",
      "Kind: captions",
      "",
      "STYLE",
      "::cue { color: yellow; }",
      "",
      "NOTE Keep this note untouched",
      "",
      "cue-alpha",
      "00:01.000 --> 00:04.000 align:start position:10%",
      "<v Alice>Good morning everyone!",
      "",
    ].join("\n");

    const parsed = parseSubtitleDocument("talk.vtt", vtt.length, vtt, "vtt");
    assert.equal(parsed.segments.length, 1);
    assert.equal(parsed.segments[0].subtitleMeta?.settings, "align:start position:10%");
    parsed.segments[0].translatedText = "<v Alice>Bom dia a todos!";

    const serialized = serializeSubtitleDocument(parsed, false);
    assert.ok(serialized.startsWith("WEBVTT\nKind: captions"));
    assert.ok(serialized.includes("STYLE\n::cue { color: yellow; }"));
    assert.ok(serialized.includes("NOTE Keep this note untouched"));
    assert.ok(serialized.includes("cue-alpha\n00:01.000 --> 00:04.000 align:start position:10%"));
    assert.ok(serialized.includes("<v Alice>Bom dia a todos!"));
  });
});

describe("documents — TXT/Markdown structure preservation", () => {
  it("preserves headings, bullets, blank lines, and skips fenced code blocks", () => {
    const txt = [
      "# Title Here",
      "",
      "First paragraph line one",
      "continues on line two.",
      "",
      "- Bullet item one",
      "",
      "```js",
      "const keepVerbatim = 42;",
      "```",
      "",
    ].join("\n");

    const parsed = parseTxtDocument("notes.txt", txt.length, txt);
    assert.equal(parsed.segments.length, 3);
    assert.equal(parsed.segments[0].kind, "heading");
    assert.equal(parsed.segments[0].sourceText, "Title Here");
    assert.equal(parsed.segments[1].sourceText, "First paragraph line one continues on line two.");
    assert.equal(parsed.segments[2].kind, "list_item");

    parsed.segments[0].translatedText = "Título Aqui";
    parsed.segments[1].translatedText = "Primeiro parágrafo traduzido.";
    parsed.segments[2].translatedText = "Item de lista um";

    const out = serializeTxtDocument(parsed, false);
    assert.ok(out.includes("# Título Aqui"));
    assert.ok(out.includes("- Item de lista um"));
    assert.ok(out.includes("```js\nconst keepVerbatim = 42;\n```"));
  });
});

describe("documents — DOCX lossless OOXML round-trip & zip security", () => {
  it("merges fragmented runs, preserves XML tables/headers/styles, and escapes XML entities", async () => {
    const zip = new JSZip();
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:rPr><w:b/></w:rPr><w:t>Hel</w:t></w:r>
      <w:r><w:t>lo </w:t></w:r>
      <w:r><w:t>World</w:t></w:r>
    </w:p>
    <w:tbl><w:tr><w:tc>
      <w:p><w:r><w:t>Q&amp;A Cell</w:t></w:r></w:p>
    </w:tc></w:tr></w:tbl>
  </w:body>
</w:document>`
    );
    zip.file(
      "word/header1.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>Confidential Header</w:t></w:r></w:p>
</w:hdr>`
    );

    const bytes = await zip.generateAsync({ type: "uint8array" });
    const parsed = await parseDocxDocument("spec.docx", bytes);

    assert.equal(parsed.segments.length, 3);
    assert.equal(parsed.segments[0].sourceText, "Hello World");
    assert.equal(parsed.segments[0].kind, "heading");
    assert.equal(parsed.segments[1].sourceText, "Q&A Cell");
    assert.equal(parsed.segments[1].kind, "table_cell");
    assert.equal(parsed.segments[2].sourceText, "Confidential Header");
    assert.equal(parsed.segments[2].kind, "header_footer");

    parsed.segments[0].translatedText = "Olá <Mundo> & Amigos";
    parsed.segments[1].translatedText = "Célula P&R";
    parsed.segments[2].translatedText = "Cabeçalho Confidencial";

    const outBytes = await exportTranslatedDocx(parsed, false);
    const outZip = await JSZip.loadAsync(outBytes);
    const outDocXml = await outZip.file("word/document.xml")?.async("string");
    const outHdrXml = await outZip.file("word/header1.xml")?.async("string");

    assert.ok(outDocXml?.includes("Olá &lt;Mundo&gt; &amp; Amigos"));
    assert.ok(outDocXml?.includes('<w:pStyle w:val="Heading1"/>'));
    assert.ok(outDocXml?.includes("<w:tbl>"));
    assert.ok(outHdrXml?.includes("Cabeçalho Confidencial"));

    // Re-parse the exported DOCX to confirm round-trip structural validity
    const reparsed = await parseDocxDocument("spec_pt.docx", outBytes);
    assert.equal(reparsed.segments[0].sourceText, "Olá <Mundo> & Amigos");
    assert.equal(reparsed.segments[1].sourceText, "Célula P&R");
    assert.equal(reparsed.segments[2].sourceText, "Cabeçalho Confidencial");
  });

  it("blocks zip-slip traversal paths in DOCX archives", async () => {
    assert.equal(isSafeZipEntryPath("word/document.xml"), true);
    assert.equal(isSafeZipEntryPath("../evil.xml"), false);
    assert.equal(isSafeZipEntryPath("/etc/passwd"), false);
    assert.equal(isSafeZipEntryPath("word\\document.xml"), false);

    const evilZip = new JSZip();
    evilZip.file("../escape.txt", "boom");
    evilZip.file("word/document.xml", "<w:document/>");
    const bytes = await evilZip.generateAsync({ type: "uint8array" });

    await assert.rejects(() => parseDocxDocument("bad.docx", bytes), /unsafe/i);
  });
});

describe("documents — PDF layout reconstruction, de-hyphenation & round-trip", () => {
  it("joins wrapped PDF lines with de-hyphenation and classifies headings by font height", () => {
    assert.equal(joinWrappedPdfLines(["transla-", "tion engine"]), "translation engine");
    assert.equal(joinWrappedPdfLines(["Hello", "world."]), "Hello world.");

    const blocks = reconstructPdfPageBlocks(
      [
        { str: "Chapter One", x: 50, y: 760, width: 120, height: 18 },
        { str: "This is a hyphen-", x: 50, y: 720, width: 140, height: 11 },
        { str: "ated sentence in body.", x: 50, y: 706, width: 160, height: 11 },
        { str: "Second separate paragraph.", x: 50, y: 660, width: 180, height: 11 },
      ],
      1
    );

    assert.equal(blocks.length, 3);
    assert.equal(blocks[0].isHeading, true);
    assert.equal(blocks[0].text, "Chapter One");
    assert.equal(blocks[1].isHeading, false);
    assert.equal(blocks[1].text, "This is a hyphenated sentence in body.");
    assert.equal(blocks[2].text, "Second separate paragraph.");
  });

  it("generates a real multi-paragraph PDF and extracts its text back cleanly", async () => {
    const sample = await createSampleDocument("pdf");
    const parsed = await parsePdfDocument(sample.fileName, sample.bytes);
    assert.ok(parsed.segments.length >= 2);
    assert.equal(parsed.pageCount, 3);
    assert.ok(parsed.segments.some((s) => s.pageNumber === 1));
    assert.ok(parsed.segments.some((s) => s.pageNumber === 2));
    assert.ok(parsed.segments.some((s) => s.pageNumber === 3));

    parsed.segments[0].translatedText = "Guia de Tradução de Documentos Hibi";
    const exported = await exportTranslatedPdf(parsed, true);
    assert.ok(exported.bytes.byteLength > 500);
    assert.equal(exported.warnings.length, 0);

    const reparsed = await parsePdfDocument("guia_pt.pdf", exported.bytes);
    assert.equal(reparsed.pageCount, 6);
    const combined = reparsed.segments.map((s) => s.sourceText).join(" ");
    assert.ok(combined.includes("Guia de Tradução de Documentos Hibi"));
  });
});

describe("documents — Glossary, inline tag masking, batching & TM orchestrator", () => {
  it("masks inline tags and glossary terms cleanly and restores them even with fuzzy spacing", () => {
    const glossary: GlossaryTerm[] = [
      { id: "g1", source: "Hibi", target: "Hibi", caseSensitive: true },
      { id: "g2", source: "API Key", target: "Chave de API", caseSensitive: false },
    ];
    const { masked, tokens } = maskProtectedSpans(
      "<i>Configure your api key inside Hibi now.</i>",
      glossary,
      true
    );
    assert.ok(!masked.includes("<i>"));
    assert.ok(!masked.includes("Hibi"));
    // Simulate a translator that translates text and slightly spaces a placeholder
    const fakeTranslated = masked
      .replace("Configure your", "Configure sua")
      .replace("inside", "no")
      .replace("now.", "agora.")
      .replace("⟦G2⟧", "[ G2 ]");

    const restored = restoreProtectedSpans(fakeTranslated, tokens);
    assert.equal(restored, "<i>Configure sua Chave de API no Hibi agora.</i>");
  });

  it("deduplicates identical segments via TM cache, skips URLs, and falls back if batch markers drop", async () => {
    const sample = await createSampleDocument("docx");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    // Add an URL segment that should be skipped automatically
    parsed.segments.push({
      id: "url-1",
      index: parsed.segments.length,
      sourceText: "https://github.com/hibi-app/hibi",
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel: "Link",
      kind: "paragraph",
    });

    assert.equal(detectSkipReason("https://github.com/hibi-app/hibi"), "URL");
    assert.equal(detectSkipReason("2026-11-29"), "Numeric / Symbols");
    assert.equal(detectSkipReason("Hello world"), null);

    // 1) Test normal batched execution (sample DOCX has 4 segments where #1 and #4 are duplicates)
    let calls = 0;
    const updatedMap = new Map<string, string>();
    const summary = await runDocumentTranslation({
      segments: parsed.segments,
      options: {
        ...DEFAULT_DOCUMENT_OPTIONS,
        glossary: [{ id: "g1", source: "Hibi", target: "Hibi", caseSensitive: true }],
      },
      isAiEngine: true,
      translate: async (text) => {
        calls++;
        // Preserve batch markers while prefixing each segment body with [PT]
        return text
          .split(/(\[\[\[HB\d+\]\]\])/)
          .map((part) => (/^\[\[\[HB\d+\]\]\]$/.test(part) || !part.trim() ? part : `[PT] ${part.trim()}`))
          .join("\n");
      },
      onSegmentUpdate: (id, patch) => {
        if (patch.status === "done") updatedMap.set(id, patch.translatedText);
      },
    });

    assert.equal(summary.aborted, false);
    assert.equal(summary.errors, 0);
    assert.equal(summary.skipped, 1); // URL skipped
    assert.equal(summary.cacheHits, 1); // Duplicate heading reused from TM
    assert.equal(calls, 1); // All 3 unique segments packed into 1 single batch call!
    assert.equal(updatedMap.size, 4);

    // 2) Test resilient fallback when an engine strips batch delimiters
    const batches = packTranslationBatches(
      [
        { segmentId: "a", maskedText: "One", tokens: [], cacheKey: "One" },
        { segmentId: "b", maskedText: "Two", tokens: [], cacheKey: "Two" },
      ],
      { maxCharsPerBatch: 1000, maxItemsPerBatch: 10 }
    );
    assert.equal(batches.length, 1);
    const prompt = buildBatchPromptText(batches[0].items);
    assert.ok(prompt.includes("[[[HB0]]]"));
    assert.equal(parseBatchResponse("Stripped response with no markers", 2), null);

    let fallbackCalls = 0;
    const fallbackOut = new Map<string, string>();
    const fallbackSummary = await runDocumentTranslation({
      segments: parsed.segments.slice(0, 2),
      options: DEFAULT_DOCUMENT_OPTIONS,
      isAiEngine: false,
      translate: async (text) => {
        fallbackCalls++;
        if (text.includes("[[[HB0]]]")) return "corrupted batch without markers";
        return `SINGLE:${text}`;
      },
      onSegmentUpdate: (id, patch) => {
        if (patch.status === "done") fallbackOut.set(id, patch.translatedText);
      },
    });

    assert.equal(fallbackSummary.errors, 0);
    assert.equal(fallbackCalls, 3); // 1 failed batch + 2 clean individual fallbacks
    assert.ok(fallbackOut.get(parsed.segments[0].id)?.startsWith("SINGLE:"));
    assert.ok(fallbackOut.get(parsed.segments[1].id)?.startsWith("SINGLE:"));
  });

  it("sanitizes exported file names safely and exports across formats", async () => {
    assert.equal(detectDocumentFormat("report.DOCX"), "docx");
    assert.equal(detectDocumentFormat("movie.vtt"), "vtt");
    assert.equal(detectDocumentFormat("archive.exe"), null);

    const safe = sanitizeExportFileName("../../evil:name*?.docx", "pt-BR", "docx", true);
    assert.ok(!safe.includes(".."));
    assert.ok(!safe.includes("/"));
    assert.equal(safe, "evil_name_pt-br_bilingue.docx");

    const sample = await createSampleDocument("srt");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    parsed.segments[0].translatedText = "<i>Anteriormente em Hibi...</i>";
    const exported = await exportTranslatedDocument(parsed, "srt", false, "pt");
    assert.equal(exported.fileName, "episodio_01_demo_pt.srt");
    assert.ok(exported.bytes.byteLength > 50);
  });
});
