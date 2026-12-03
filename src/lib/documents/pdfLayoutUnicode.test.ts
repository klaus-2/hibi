import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  exportTranslatedPdf,
  formatPageRangeSpec,
  parsePageRangeSpec,
  parsePdfDocument,
  reconstructPdfPageBlocks,
  stripPdfTextObjects,
  summarizePdfPages,
} from "@/lib/documents/pdfFormat";
import {
  detectLineBaseDirection,
  detectRequiredFontIds,
  detectTextScripts,
  fitTextToBox,
  normalizeHebrewPresentationForms,
  prepareVisualLineForPdf,
  shapeArabicText,
  tokenizeForUnicodeWrap,
  type EmbeddedUnicodeFont,
} from "@/lib/documents/pdfUnicodeFonts";
import { createSampleDocument, exportTranslatedDocument, parseDocumentFile } from "@/lib/documents/documentService";
import { isPdfFontId, isTrueTypeFontBytes } from "../../../server/services/pdfFontProvider";

describe("PDF Layout-Aware Reconstruction & Full Unicode Font Engine", () => {
  it("detects CJK, Arabic, Hebrew, Thai, Devanagari, and Cyrillic scripts accurately", () => {
    const jp = detectTextScripts(["日本語のテストと東京"]);
    assert.equal(jp.hasHiraganaOrKatakana, true);
    assert.equal(jp.hasHan, true);
    assert.equal(jp.hasNonLatin1, true);

    const jpIds = detectRequiredFontIds(["日本語のテスト"], { needBold: true, targetLangCode: "ja" });
    assert.ok(jpIds.includes("latin-regular"));
    assert.ok(jpIds.includes("latin-bold"));
    assert.ok(jpIds.includes("cjk-jp"));

    const scIds = detectRequiredFontIds(["中文布局测试"], { targetLangCode: "zh-CN" });
    assert.ok(scIds.includes("cjk-sc"));

    const krIds = detectRequiredFontIds(["한국어 번역"], { targetLangCode: "ko" });
    assert.ok(krIds.includes("cjk-kr"));

    const multiIds = detectRequiredFontIds(["Привет мир — مرحبا — שלום — สวัสดี — नमस्ते"]);
    assert.ok(multiIds.includes("arabic"));
    assert.ok(multiIds.includes("hebrew"));
    assert.ok(multiIds.includes("thai"));
    assert.ok(multiIds.includes("devanagari"));

    // Font ID & TrueType magic guards
    assert.equal(isPdfFontId("cjk-jp"), true);
    assert.equal(isPdfFontId("../etc/passwd"), false);
    assert.equal(isTrueTypeFontBytes(new Uint8Array([0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0])), true);
    assert.equal(isTrueTypeFontBytes(new Uint8Array([0x4f, 0x54, 0x54, 0x4f, 0, 0, 0, 0, 0, 0, 0, 0])), false);
  });

  it("tokenizes Japanese with Kinsoku Shori rules and reorders RTL visual lines", () => {
    const tokens = tokenizeForUnicodeWrap("「東京」の翻訳テスト。次の文！");
    // Opening bracket attaches to next char; closing punctuation attaches to previous char
    assert.ok(tokens.includes("「東"));
    assert.ok(tokens.includes("京」"));
    assert.ok(tokens.includes("ト。"));
    assert.ok(tokens.includes("文！"));

    // Arabic/Hebrew RTL reordering + Arabic contextual shaping
    const visualArabic = prepareVisualLineForPdf("مرحبا 2026");
    assert.notEqual(visualArabic, "مرحبا 2026");
    assert.ok(visualArabic.includes("2026"));

    // Pure LTR stays unchanged
    assert.equal(prepareVisualLineForPdf("Hello world 2026"), "Hello world 2026");
  });

  it("applies full Arabic contextual shaping, mandatory Lam-Alef ligatures, transparent Harakat, and Bidi bracket mirroring", () => {
    // 1. Contextual joining forms for "مرحبا" (م init, ر final, ح init, ب medial, ا final)
    const shapedHello = shapeArabicText("مرحبا");
    const helloCps = Array.from(shapedHello).map((c) => c.codePointAt(0));
    assert.deepEqual(helloCps, [0xfee3, 0xfeae, 0xfea3, 0xfe92, 0xfe8e]);

    // 2. Mandatory Lam-Alef ligatures (isolated & final forms across Alef variants)
    assert.equal(shapeArabicText("لا"), String.fromCodePoint(0xfefb)); // isolated لا
    assert.deepEqual(
      Array.from(shapeArabicText("سلام")).map((c) => c.codePointAt(0)),
      [0xfeb3, 0xfefc, 0xfee1] // س init + لا final ligature + م isolated
    );
    assert.deepEqual(
      Array.from(shapeArabicText("الأرض")).map((c) => c.codePointAt(0)),
      [0xfe8d, 0xfef7, 0xfead, 0xfebd] // ا iso + لأ iso ligature + ر iso + ض iso
    );
    assert.deepEqual(
      Array.from(shapeArabicText("الإسلام")).map((c) => c.codePointAt(0)),
      [0xfe8d, 0xfef9, 0xfeb3, 0xfefc, 0xfee1] // ا iso + لإ iso + س init + لا final + م iso
    );
    assert.deepEqual(
      Array.from(shapeArabicText("الآن")).map((c) => c.codePointAt(0)),
      [0xfe8d, 0xfef5, 0xfee5] // ا iso + لآ iso + ن iso
    );

    // 3. Transparent Harakat / Tashkeel must not break contextual joining or Lam-Alef ligatures,
    //    and visual reversal must keep combining marks attached AFTER their base glyph
    const shapedVoweled = shapeArabicText("سَلَام");
    assert.deepEqual(
      Array.from(shapedVoweled).map((c) => c.codePointAt(0)),
      [0xfeb3, 0x064e, 0xfefc, 0x064e, 0xfee1]
    );
    const visualVoweled = prepareVisualLineForPdf("سَلَام");
    assert.deepEqual(
      Array.from(visualVoweled).map((c) => c.codePointAt(0)),
      [0xfee1, 0xfefc, 0x064e, 0xfeb3, 0x064e]
    );

    // 4. Tatweel (kashida U+0640) joins both sides; ZWNJ (U+200C) breaks joining & is stripped
    assert.deepEqual(
      Array.from(shapeArabicText("بـب")).map((c) => c.codePointAt(0)),
      [0xfe91, 0x0640, 0xfe90]
    );
    assert.deepEqual(
      Array.from(shapeArabicText("مي\u200cخواهم")).map((c) => c.codePointAt(0)),
      [0xfee3, 0xfef2, 0xfea7, 0xfeee, 0xfe8d, 0xfeeb, 0xfee2]
    );

    // 5. Charset fallback preserves base Arabic glyphs cleanly when Presentation Forms are absent
    const baseOnlyCharset = new Set<number>([0x0633, 0x0644, 0x0627, 0x0645]);
    assert.equal(shapeArabicText("سلام", baseOnlyCharset), "سلام");

    // 6. Mixed RTL + LTR words + digits + paired parentheses mirroring
    const mixedVisual = prepareVisualLineForPdf("مرحبا Hibi 2026 (تجربة)");
    assert.ok(mixedVisual.includes("Hibi 2026"), `Expected intact LTR span in "${mixedVisual}"`);
    assert.ok(mixedVisual.startsWith("("), `Expected mirrored opening parenthesis at visual start: "${mixedVisual}"`);
    assert.ok(mixedVisual.includes(")"), `Expected mirrored closing parenthesis: "${mixedVisual}"`);

    // 7. Hebrew RTL line preserves digits and reverses Hebrew letters visually
    assert.equal(prepareVisualLineForPdf("שלום 2026"), "2026 םולש");
  });

  it("handles Hebrew Bidi, Niqqud combining marks, Maqaf/Gershayim, Presentation Forms fallback, and invisible Bidi controls", () => {
    // 1. Base direction detection for Hebrew (including Presentation Forms & RLM)
    assert.equal(detectLineBaseDirection("שלום עולם"), "rtl");
    assert.equal(detectLineBaseDirection("\uFB2Bלום"), "rtl");
    assert.equal(detectLineBaseDirection("\u200F2026"), "rtl");
    assert.equal(detectLineBaseDirection("Hello שלום"), "ltr");

    // 2. Hebrew with Niqqud (U+0591..U+05C7): combining marks MUST stay right after their base consonant
    const voweledHebrew = "שָׁלוֹם"; // ש + Qamats + Shin dot, ל, ו + Holam, ם
    const visualVoweled = prepareVisualLineForPdf(voweledHebrew);
    assert.deepEqual(
      Array.from(visualVoweled).map((c) => c.codePointAt(0)),
      [0x05dd, 0x05d5, 0x05b9, 0x05dc, 0x05e9, 0x05b8, 0x05c1] // ם + וֹ + ל + שָׁ
    );

    // 3. Hebrew Maqaf (U+05BE) and Gershayim (U+05F4) remain anchored inside RTL runs
    assert.equal(prepareVisualLineForPdf("תל־אביב"), "ביבא־לת");
    assert.equal(prepareVisualLineForPdf("צה״ל"), "ל״הצ");

    // 4. Mixed Hebrew + LTR Latin + digits + mirrored parentheses
    const mixedHe = prepareVisualLineForPdf("שלום Hibi 2026 (עברית)");
    assert.ok(mixedHe.includes("Hibi 2026"), `Expected intact LTR span in "${mixedHe}"`);
    assert.ok(mixedHe.startsWith("("), `Expected mirrored opening paren at visual start: "${mixedHe}"`);
    assert.ok(mixedHe.includes("תירבע"), `Expected reversed Hebrew word inside parens: "${mixedHe}"`);

    // 5. Hebrew Presentation Forms (U+FB1D..U+FB4F) are detected as Hebrew/RTL and decompose via NFD if font lacks them
    const presScripts = detectTextScripts(["\uFB31\uFB2B"]); // בּ (Bet+Dagesh), שׂ (Shin+Sin dot)
    assert.equal(presScripts.hasHebrew, true);
    const baseHebrewOnly = new Set<number>([0x05d1, 0x05bc, 0x05e9, 0x05c2]);
    const decomposed = normalizeHebrewPresentationForms("\uFB31\uFB2B", baseHebrewOnly);
    assert.deepEqual(
      Array.from(decomposed).map((c) => c.codePointAt(0)),
      [0x05d1, 0x05bc, 0x05e9, 0x05c2]
    );
    const visualPres = prepareVisualLineForPdf("\uFB31\uFB2B", baseHebrewOnly);
    assert.deepEqual(
      Array.from(visualPres).map((c) => c.codePointAt(0)),
      [0x05e9, 0x05c2, 0x05d1, 0x05bc] // שׂ then בּ visually reversed with niqqud preserved
    );

    // 6. Invisible Unicode Bidi controls (RLM/LRM/BOM) are stripped from PDF output so zero '?' warnings occur
    const withBidiMarks = "\u200Fשלום\u200E 2026\uFEFF";
    const cleanedVisual = prepareVisualLineForPdf(withBidiMarks);
    assert.ok(!/[\u200E\u200F\uFEFF]/.test(cleanedVisual), `Bidi controls leaked into "${cleanedVisual}"`);
    assert.ok(cleanedVisual.includes("2026"));
    assert.ok(cleanedVisual.includes("םולש"));
  });

  it("reconstructs two-column PDF pages without merging across the vertical gutter", () => {
    const pageWidth = 600;
    const blocks = reconstructPdfPageBlocks(
      [
        // Top spanning header
        { str: "Annual Architecture Report", x: 180, y: 780, width: 240, height: 18, fontName: "Helvetica-Bold" },
        // Left column
        { str: "Left col line one", x: 40, y: 720, width: 180, height: 11 },
        { str: "Left col line two.", x: 40, y: 706, width: 180, height: 11 },
        { str: "Left second block.", x: 40, y: 660, width: 180, height: 11 },
        // Right column at identical Y coordinates
        { str: "Right col line one", x: 330, y: 720, width: 180, height: 11 },
        { str: "Right col line two.", x: 330, y: 706, width: 180, height: 11 },
        { str: "Right second block.", x: 330, y: 660, width: 180, height: 11 },
      ],
      1,
      pageWidth
    );

    assert.equal(blocks.length, 5);
    assert.equal(blocks[0].text, "Annual Architecture Report");
    assert.equal(blocks[0].isHeading, true);
    assert.equal(blocks[0].isBold, true);
    assert.equal(blocks[0].align, "center");
    assert.equal(blocks[1].text, "Left col line one Left col line two.");
    assert.equal(blocks[1].columnIndex, 1);
    assert.equal(blocks[2].text, "Left second block.");
    assert.equal(blocks[3].text, "Right col line one Right col line two.");
    assert.equal(blocks[3].columnIndex, 2);
    assert.equal(blocks[4].text, "Right second block.");
    // Verify accurate bounding boxes were captured
    assert.ok(blocks[1].bbox.x >= 39 && blocks[1].bbox.x <= 41);
    assert.ok(blocks[3].bbox.x >= 329 && blocks[3].bbox.x <= 331);
    assert.ok(blocks[1].bbox.height > 18);
  });

  it("auto-fits longer translations cleanly inside a fixed PDF bounding box", () => {
    const fakeFont: EmbeddedUnicodeFont = {
      id: "latin-regular",
      charset: new Set(Array.from({ length: 128 }, (_, i) => i)),
      font: {
        widthOfTextAtSize: (t: string, size: number) => t.length * size * 0.52,
      } as EmbeddedUnicodeFont["font"],
    };

    const fitted = fitTextToBox({
      text: "This translated sentence is substantially longer than the original English label and must shrink cleanly to stay inside the box.",
      fontChain: [fakeFont],
      maxWidth: 160,
      maxHeight: 36,
      initialFontSize: 12,
      minFontSize: 6,
    });

    assert.ok(fitted.fontSize < 12, "Expected fontSize to scale down to fit constrained height");
    assert.ok(fitted.lines.length >= 2);
    assert.equal(fitted.overflowed, false);
  });

  it("reconstructs the ORIGINAL PDF in-place in Japanese (日本語) with ZERO '?' and preserved page geometry", async () => {
    // 1. Build a realistic original PDF with custom non-A4 Letter page size + vector banner + bordered box
    const srcPdf = await PDFDocument.create();
    const helv = await srcPdf.embedFont(StandardFonts.Helvetica);
    const helvBold = await srcPdf.embedFont(StandardFonts.HelveticaBold);
    const page = srcPdf.addPage([612, 792]); // US Letter (NOT A4!)
    // Distinctive blue vector banner & gray frame that MUST survive reconstruction
    page.drawRectangle({ x: 0, y: 770, width: 612, height: 22, color: rgb(0.1, 0.3, 0.8) });
    page.drawRectangle({
      x: 44,
      y: 610,
      width: 520,
      height: 110,
      borderColor: rgb(0.5, 0.5, 0.5),
      borderWidth: 1,
      color: rgb(1, 1, 1),
    });
    page.drawText("Quarterly Engineering Summary", { x: 54, y: 730, size: 16, font: helvBold });
    page.drawText("Our translation system reconstructs PDF documents while preserving", {
      x: 54,
      y: 684,
      size: 11,
      font: helv,
    });
    page.drawText("every vector graphic, border, and exact page dimension cleanly.", {
      x: 54,
      y: 668,
      size: 11,
      font: helv,
    });

    const originalBytes = new Uint8Array(await srcPdf.save());
    const parsed = await parsePdfDocument("engineering_letter.pdf", originalBytes);

    assert.equal(parsed.pageCount, 1);
    assert.ok(parsed.pdfMeta?.rawBytes && parsed.pdfMeta.rawBytes.byteLength === originalBytes.byteLength);
    assert.ok(parsed.pdfMeta?.pages && Math.round(parsed.pdfMeta.pages[0].width) === 612);
    assert.ok(parsed.segments.length >= 2);

    // 2. Translate every segment into Japanese (mixing Kanji, Hiragana, Katakana, and ASCII)
    parsed.segments[0].translatedText = "四半期エンジニアリング要約 2026";
    parsed.segments[1].translatedText =
      "この翻訳システムは、ベクター図形・枠線・元のページ寸法を保持したまま日本語PDFを再構築します。";

    // 3. Export in layout-preserving mode
    const exported = await exportTranslatedPdf(parsed, false, {
      layoutMode: "preserve-layout",
      targetLangCode: "ja",
    });

    assert.equal(exported.modeUsed, "preserve-layout");
    assert.equal(exported.warnings.length, 0, `Unexpected warnings: ${exported.warnings.join("; ")}`);
    assert.ok(exported.unicodeFontsEmbedded.includes("cjk-jp"));

    // 4. Verify exported PDF kept the exact US Letter dimensions (612x792) from the original PDF!
    const loadedOut = await PDFDocument.load(exported.bytes);
    assert.equal(loadedOut.getPageCount(), 1);
    const outSize = loadedOut.getPage(0).getSize();
    assert.equal(Math.round(outSize.width), 612);
    assert.equal(Math.round(outSize.height), 792);

    // 5. Re-parse exported PDF with pdfjs-dist and verify EXACT Japanese extraction with ZERO '?'
    const reparsed = await parsePdfDocument("engineering_ja.pdf", exported.bytes);
    const extractedAll = reparsed.segments.map((s) => s.sourceText).join(" ");
    assert.ok(
      extractedAll.includes("四半期エンジニアリング要約"),
      `Expected Japanese heading in extracted PDF text, got: ${extractedAll}`
    );
    assert.ok(
      extractedAll.includes("日本語PDFを再構築します"),
      `Expected Japanese body in extracted PDF text, got: ${extractedAll}`
    );
    assert.ok(!extractedAll.includes("?"), `Found replacement '?' in Japanese PDF: ${extractedAll}`);
    assert.ok(
      !extractedAll.includes("Quarterly Engineering Summary"),
      `Ghost original English text leaked under reconstructed Japanese PDF: ${extractedAll}`
    );

    // 6. Bilingual layout-preserving mode interleaves untouched Original Page 1 + Translated Page 1
    const bilingualExport = await exportTranslatedPdf(parsed, true, {
      layoutMode: "preserve-layout",
      targetLangCode: "ja",
    });
    assert.equal(bilingualExport.warnings.length, 0);
    const loadedBi = await PDFDocument.load(bilingualExport.bytes);
    assert.equal(loadedBi.getPageCount(), 2);
  });

  it("supports Cyrillic, Arabic, and Japanese inside A4 reflow export via documentService with zero warnings", async () => {
    const sample = await createSampleDocument("pdf");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.ok(parsed.segments.length >= 2);
    parsed.segments[0].translatedText = "Hibi — 日本語ガイド · Привет мир · مرحبا";
    parsed.segments[1].translatedText =
      "多言語Unicodeフォントの埋め込みにより、文字化けや疑問符（?）なしでPDFを出力できます。";

    const res = await exportTranslatedDocument(parsed, "pdf", false, "ja", {
      pdfLayoutMode: "reflow",
    });
    assert.equal(res.warnings.length, 0);
    assert.equal(res.fileName, "guia_usuario_demo_ja.pdf");

    const reparsed = await parsePdfDocument(res.fileName, res.bytes);
    const all = reparsed.segments.map((s) => s.sourceText).join(" ");
    assert.ok(all.includes("日本語ガイド"));
    assert.ok(all.includes("Привет мир"));
    assert.ok(all.includes("多言語Unicodeフォント"));
  });

  it("exports full Arabic + Hebrew RTL PDF with contextual shaping, Lam-Alef ligatures, and zero missing-glyph warnings", async () => {
    const sample = await createSampleDocument("pdf");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.ok(parsed.segments.length >= 2);
    parsed.segments[0].translatedText = "السلام عليكم — Hibi 2026 (تجربة الأرض)";
    parsed.segments[1].translatedText = "שלום עולם — תרגום מסמכים מהיר ומדויק 2026";

    const res = await exportTranslatedDocument(parsed, "pdf", false, "ar", {
      pdfLayoutMode: "reflow",
    });
    assert.equal(res.warnings.length, 0, `Unexpected RTL PDF warnings: ${res.warnings.join("; ")}`);
    const reparsed = await parsePdfDocument(res.fileName, res.bytes);
    const extracted = reparsed.segments.map((s) => s.sourceText).join(" ");
    assert.ok(extracted.includes("2026"), `Expected year 2026 in RTL PDF: ${extracted}`);
    assert.ok(!extracted.includes("?"), `Found '?' replacement glyph in RTL PDF: ${extracted}`);
  });

  it("exports Hebrew (he) PDF with Niqqud, Presentation Forms, and Bidi controls in reflow & preserve-layout modes with zero warnings", async () => {
    const sample = await createSampleDocument("pdf");
    const parsed = await parseDocumentFile(sample.fileName, sample.bytes);
    assert.ok(parsed.segments.length >= 2);
    parsed.segments[0].translatedText = "\u200Fשָׁלוֹם עוֹלָם — Hibi 2026 (תל־אביב)";
    parsed.segments[1].translatedText = "מערכת תרגום מסמכים מהירה ב\uFB31דיוק מלא לצה״ל 2026.";

    const reflowRes = await exportTranslatedDocument(parsed, "pdf", false, "he", {
      pdfLayoutMode: "reflow",
    });
    assert.equal(
      reflowRes.warnings.length,
      0,
      `Unexpected Hebrew reflow PDF warnings: ${reflowRes.warnings.join("; ")}`
    );
    assert.equal(reflowRes.fileName, "guia_usuario_demo_he.pdf");

    const reparsedReflow = await parsePdfDocument(reflowRes.fileName, reflowRes.bytes);
    const extractedReflow = reparsedReflow.segments.map((s) => s.sourceText).join(" ");
    assert.ok(extractedReflow.includes("2026"), `Expected year 2026 in Hebrew PDF: ${extractedReflow}`);
    assert.ok(!extractedReflow.includes("?"), `Found '?' replacement glyph in Hebrew PDF: ${extractedReflow}`);

    const preserveRes = await exportTranslatedPdf(parsed, false, {
      layoutMode: "preserve-layout",
      targetLangCode: "he",
    });
    assert.equal(
      preserveRes.warnings.length,
      0,
      `Unexpected Hebrew preserve-layout PDF warnings: ${preserveRes.warnings.join("; ")}`
    );
    assert.ok(preserveRes.unicodeFontsEmbedded.includes("hebrew"));
  });

  it("strips BT..ET text operators while preserving vector graphics, images, and strings containing BT/ET", () => {
    const stream = [
      "q",
      "0.1 0.3 0.8 rg 0 770 612 22 re f",
      "BT /F1 12 Tf 50 700 Td (Hello \\(ET\\) BT world) Tj ET",
      "q 200 0 0 120 40 400 cm /Im1 Do Q",
      "BT /F2 10 Tf 50 650 Td <48656C6C6F> Tj ET",
      "Q",
    ].join("\n");

    const { stripped, removedCount } = stripPdfTextObjects(stream);
    assert.equal(removedCount, 2);
    assert.ok(stripped.includes("0 770 612 22 re f"), "Vector banner must survive stripping");
    assert.ok(stripped.includes("/Im1 Do"), "Embedded image XObject must survive stripping");
    assert.ok(!stripped.includes("Hello"), "Original text literal must be stripped");
    assert.ok(!stripped.includes("48656C6C6F"), "Original hex text string must be stripped");
  });

  it("parses and formats multi-page PDF range expressions accurately", () => {
    assert.deepEqual(parsePageRangeSpec("", 4), { pages: [1, 2, 3, 4], error: null });
    assert.deepEqual(parsePageRangeSpec("1-2, 4", 5), { pages: [1, 2, 4], error: null });
    assert.deepEqual(parsePageRangeSpec("4-2, 2, 1", 5), { pages: [1, 2, 3, 4], error: null });
    assert.equal(formatPageRangeSpec([1, 2, 3, 5, 7, 8]), "1-3, 5, 7-8");

    const outOfRange = parsePageRangeSpec("1-6", 4);
    assert.equal(outOfRange.pages.length, 0);
    assert.ok(outOfRange.error !== null);

    const malformed = parsePageRangeSpec("1, abc", 4);
    assert.equal(malformed.pages.length, 0);
    assert.ok(malformed.error !== null);
  });

  it("parses mixed-geometry 4-page PDF with progress callbacks, empty scanned page detection, and selective multi-page exports", async () => {
    const srcPdf = await PDFDocument.create();
    const helv = await srcPdf.embedFont(StandardFonts.Helvetica);
    const helvBold = await srcPdf.embedFont(StandardFonts.HelveticaBold);

    // Page 1: Portrait A4
    const p1 = srcPdf.addPage([595.28, 841.89]);
    p1.drawText("Chapter One Introduction", { x: 52, y: 760, size: 16, font: helvBold });
    p1.drawText("First page body paragraph for multi-page testing.", { x: 52, y: 720, size: 11, font: helv });

    // Page 2: US Letter with two columns
    const p2 = srcPdf.addPage([612, 792]);
    p2.drawText("Left column technical details", { x: 48, y: 710, size: 11, font: helv });
    p2.drawText("Right column sidebar notes", { x: 330, y: 710, size: 11, font: helv });

    // Page 3: Scanned / vector-only page (no selectable text layer)
    const p3 = srcPdf.addPage([595.28, 841.89]);
    p3.drawRectangle({ x: 60, y: 300, width: 475, height: 240, color: rgb(0.92, 0.94, 0.98) });

    // Page 4: Landscape A4
    const p4 = srcPdf.addPage([841.89, 595.28]);
    p4.drawText("Landscape Appendix Summary", { x: 64, y: 520, size: 15, font: helvBold });
    p4.drawText("Final landscape table narrative content.", { x: 64, y: 486, size: 11, font: helv });

    const rawBytes = new Uint8Array(await srcPdf.save());
    const progressCalls: Array<[number, number]> = [];

    const parsed = await parsePdfDocument("multipage_spec.pdf", rawBytes, {
      onPageProgress: (cur, tot) => progressCalls.push([cur, tot]),
    });

    assert.equal(parsed.pageCount, 4);
    assert.deepEqual(progressCalls, [
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
    assert.deepEqual(parsed.pdfMeta?.emptyPageNumbers, [3]);
    assert.equal(parsed.pdfMeta?.pages?.length, 4);
    assert.ok((parsed.pdfMeta?.pages?.[3]?.width ?? 0) > (parsed.pdfMeta?.pages?.[3]?.height ?? 0));

    // Mark Page 1 and Page 4 segments translated
    for (const seg of parsed.segments) {
      if (seg.pageNumber === 1) {
        seg.translatedText = `PT-P1: ${seg.sourceText}`;
        seg.status = "done";
      } else if (seg.pageNumber === 4) {
        seg.translatedText = `PT-P4: ${seg.sourceText}`;
        seg.status = "done";
      }
    }

    const summaries = summarizePdfPages(parsed);
    assert.equal(summaries.length, 4);
    assert.equal(summaries[0].translatedSegments, summaries[0].translatableSegments);
    assert.equal(summaries[1].translatedSegments, 0);
    assert.equal(summaries[2].isEmpty, true);
    assert.equal(summaries[3].translatedSegments, summaries[3].translatableSegments);

    // 1) Selective preserve-layout export for pages [1, 4]: must yield 2 pages keeping portrait + landscape dims
    const selectivePreserve = await exportTranslatedPdf(parsed, false, {
      layoutMode: "preserve-layout",
      targetLangCode: "pt",
      pageNumbers: [1, 4],
    });
    const selectiveLoaded = await PDFDocument.load(selectivePreserve.bytes);
    assert.equal(selectiveLoaded.getPageCount(), 2);
    const outP1Size = selectiveLoaded.getPage(0).getSize();
    const outP2Size = selectiveLoaded.getPage(1).getSize();
    assert.ok(outP1Size.height > outP1Size.width, "Exported page 1 should remain portrait");
    assert.ok(outP2Size.width > outP2Size.height, "Exported page 4 should remain landscape");

    const reparsedSelective = await parsePdfDocument("sel.pdf", selectivePreserve.bytes);
    const selText = reparsedSelective.segments.map((s) => s.sourceText).join(" ");
    assert.ok(selText.includes("PT-P1:"));
    assert.ok(selText.includes("PT-P4:"));
    assert.ok(!selText.includes("Left column technical details"));

    // 2) Selective bilingual interleaved export for pages [1, 4]: 2 selected pages -> 4 interleaved pages
    const selectiveBilingual = await exportTranslatedPdf(parsed, true, {
      layoutMode: "preserve-layout",
      targetLangCode: "pt",
      pageNumbers: [1, 4],
    });
    const biLoaded = await PDFDocument.load(selectiveBilingual.bytes);
    assert.equal(biLoaded.getPageCount(), 4);

    // 3) Selective reflow export for page [2] only
    const selectiveReflow = await exportTranslatedPdf(parsed, false, {
      layoutMode: "reflow",
      targetLangCode: "pt",
      pageNumbers: [2],
    });
    const reparsedReflow = await parsePdfDocument("reflow_p2.pdf", selectiveReflow.bytes);
    const reflowText = reparsedReflow.segments.map((s) => s.sourceText).join(" ");
    assert.ok(reflowText.includes("Left column technical details"));
    assert.ok(!reflowText.includes("PT-P1:"));
    assert.ok(!reflowText.includes("PT-P4:"));
  });
});
