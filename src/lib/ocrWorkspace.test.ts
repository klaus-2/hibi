import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDocumentFromLines,
  buildOcrProviderOptions,
  clampBbox,
  clampZoom,
  computeAverageConfidence,
  computeViewportFitZoom,
  computeZoomAroundPoint,
  detectTextLineBoxesFromLuma,
  findLineAtCaret,
  getSelectedBlocksText,
  joinLinesPreservingParagraphs,
  parseAzureVisionBoxes,
  parseGoogleVisionBoxes,
  parseMultimodalLlmOcrJson,
  parseOcrSpaceOverlayBoxes,
  parseWinRtOcrJson,
  resolveOcrGeometrySource,
  stepZoom,
  syncEditedTextToLines,
  synthesizeLineBoxesFromPlainText,
} from "./ocrWorkspace";

test("ocrWorkspace — viewport zoom, fit, stepZoom & pointer-anchored pan math", () => {
  assert.equal(clampZoom(0.05), 0.25);
  assert.equal(clampZoom(12), 4);
  assert.equal(clampZoom(Number.NaN), 1);

  const fitLarge = computeViewportFitZoom(800, 600, 1600, 900, 32);
  // availW = 736, availH = 536 => min(736/1600, 536/900) = 0.46
  assert.equal(fitLarge, 0.46);

  // Tiny crops should not over-upscale beyond 2x on initial Fit
  const fitTiny = computeViewportFitZoom(1000, 800, 120, 60, 32);
  assert.equal(fitTiny, 2);

  assert.equal(stepZoom(1, "in"), 1.25);
  assert.equal(stepZoom(1, "out"), 0.75);

  const pan = computeZoomAroundPoint(1, 2, 0, 0, 100, -50);
  assert.deepEqual(pan, { panX: -100, panY: 50 });

  assert.deepEqual(clampBbox({ x: -0.2, y: 0.95, w: 1.5, h: 0.5 }), {
    x: 0,
    y: 0.95,
    w: 1,
    h: 0.05,
  });
});

test("ocrWorkspace — bidirectional box <-> editable text sync preserves offsets after edits", () => {
  const { text, lines } = buildDocumentFromLines([
    { text: "Release Notes v2.6", bbox: { x: 0.05, y: 0.08, w: 0.45, h: 0.06 }, confidence: 0.98 },
    { text: "Fast offline OCR boxes", bbox: { x: 0.05, y: 0.2, w: 0.52, h: 0.05 }, confidence: 0.94 },
    { text: "Click any block to edit", bbox: { x: 0.05, y: 0.32, w: 0.55, h: 0.05 }, confidence: 0.96 },
  ]);

  assert.equal(text, "Release Notes v2.6\nFast offline OCR boxes\nClick any block to edit");
  assert.equal(lines.length, 3);
  assert.equal(lines[0].textStart, 0);
  assert.equal(lines[0].textEnd, 18);
  assert.equal(lines[1].textStart, 19);
  assert.equal(lines[1].textEnd, 41);

  // Caret on line 2 finds box #2
  assert.equal(findLineAtCaret(lines, 24)?.id, lines[1].id);
  // Caret on line 3 finds box #3
  assert.equal(findLineAtCaret(lines, 46)?.id, lines[2].id);

  // User edits line 2 (longer string) — line 3's textStart shifts cleanly while keeping original bbox
  const edited = "Release Notes v2.6\nUltra-fast offline OCR bounding boxes\nClick any block to edit";
  const synced = syncEditedTextToLines(edited, lines);
  assert.equal(synced[1].text, "Ultra-fast offline OCR bounding boxes");
  assert.deepEqual(synced[1].bbox, lines[1].bbox);
  assert.equal(synced[2].textStart, 57);
  assert.equal(edited.slice(synced[2].textStart, synced[2].textEnd), "Click any block to edit");

  // Multi-select extraction respects reading order
  const selected = new Set([synced[2].id, synced[0].id]);
  assert.equal(
    getSelectedBlocksText(synced, selected, edited),
    "Release Notes v2.6\nClick any block to edit"
  );

  // Paragraph-aware line joining de-hyphenates broken words
  assert.equal(
    joinLinesPreservingParagraphs("Processa-\nmento rápido\ncom OCR.\n\nSegundo\nparágrafo."),
    "Processamento rápido com OCR.\n\nSegundo parágrafo."
  );

  assert.equal(computeAverageConfidence(lines), 96);
});

test("ocrWorkspace — parses real Google Vision, Azure Vision, OCR.Space, WinRT & Vision LLM geometry", () => {
  // 1. Google Vision DOCUMENT_TEXT_DETECTION
  const gv = parseGoogleVisionBoxes(
    {
      responses: [
        {
          fullTextAnnotation: {
            text: "Hello world\nSecond line",
            pages: [
              {
                width: 1000,
                height: 500,
                blocks: [
                  {
                    paragraphs: [
                      {
                        words: [
                          {
                            confidence: 0.99,
                            boundingBox: {
                              vertices: [
                                { x: 50, y: 40 },
                                { x: 180, y: 40 },
                                { x: 180, y: 80 },
                                { x: 50, y: 80 },
                              ],
                            },
                            symbols: [{ text: "H" }, { text: "i", property: { detectedBreak: { type: "EOL_SURE_SPACE" } } }],
                          },
                          {
                            confidence: 0.95,
                            boundingBox: {
                              vertices: [
                                { x: 50, y: 120 },
                                { x: 250, y: 120 },
                                { x: 250, y: 160 },
                                { x: 50, y: 160 },
                              ],
                            },
                            symbols: [{ text: "O" }, { text: "K" }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    },
    1000,
    500
  );
  assert.equal(gv.lines.length, 2);
  assert.equal(gv.lines[0].text, "Hi");
  assert.equal(gv.lines[0].bbox.x, 0.05);
  assert.equal(gv.lines[0].bbox.y, 0.08);
  assert.equal(gv.lines[1].text, "OK");

  // 2. Azure AI Vision Read
  const az = parseAzureVisionBoxes(
    {
      metadata: { width: 800, height: 400 },
      readResult: {
        blocks: [
          {
            lines: [
              {
                text: "Azure Line 1",
                boundingPolygon: [
                  { x: 80, y: 40 },
                  { x: 400, y: 40 },
                  { x: 400, y: 80 },
                  { x: 80, y: 80 },
                ],
                words: [{ text: "Azure", confidence: 0.97, boundingPolygon: [{ x: 80, y: 40 }, { x: 200, y: 80 }] }],
              },
            ],
          },
        ],
      },
    },
    800,
    400
  );
  assert.equal(az.lines.length, 1);
  assert.equal(az.lines[0].bbox.x, 0.1);
  assert.equal(az.lines[0].bbox.w, 0.4);

  // 3. OCR.Space TextOverlay
  const os = parseOcrSpaceOverlayBoxes(
    {
      ParsedResults: [
        {
          ParsedText: "Invoice #42",
          TextOverlay: {
            Lines: [
              {
                LineText: "Invoice #42",
                Words: [
                  { WordText: "Invoice", Left: 100, Top: 50, Width: 150, Height: 30 },
                  { WordText: "#42", Left: 260, Top: 50, Width: 60, Height: 30 },
                ],
              },
            ],
          },
        },
      ],
    },
    1000,
    500
  );
  assert.equal(os.lines.length, 1);
  assert.equal(os.lines[0].text, "Invoice #42");
  assert.equal(os.lines[0].bbox.x, 0.1);
  assert.equal(os.lines[0].bbox.w, 0.22);

  // 4. Windows WinRT JSON payload
  const winrt = parseWinRtOcrJson({
    width: 1200,
    height: 600,
    lines: [
      {
        text: "Windows OCR Native",
        x: 120,
        y: 60,
        w: 360,
        h: 48,
        words: [{ text: "Windows", x: 120, y: 60, w: 140, h: 48 }],
      },
    ],
  });
  assert.equal(winrt.lines.length, 1);
  assert.equal(winrt.lines[0].bbox.x, 0.1);
  assert.equal(winrt.lines[0].bbox.y, 0.1);

  assert.equal(gv.geometrySource, "real");
  assert.equal(az.geometrySource, "real");
  assert.equal(os.geometrySource, "real");
  assert.equal(os.lines[0].confidence, 0);
  assert.equal(winrt.geometrySource, "real");
  assert.equal(winrt.lines[0].confidence, 0);

  // 5. Multimodal Vision LLM 0..1000 JSON (bbox & Gemini box_2d) & plain-text synthetic fallback
  const llm = parseMultimodalLlmOcrJson(
    '```json\n{"lines":[{"text":"Header","bbox":[100,50,400,60],"confidence":0.97},{"text":"Body line","bbox":[100,150,650,55]},{"text":"Gemini line","box_2d":[300,100,380,500]}]}\n```'
  );
  assert.equal(llm.geometrySource, "estimated");
  assert.equal(llm.lines.length, 3);
  assert.equal(llm.lines[0].bbox.x, 0.1);
  assert.equal(llm.lines[0].confidence, 0.97);
  // Missing confidence on VLM line must stay 0 (not fabricated 0.95)
  assert.equal(llm.lines[1].bbox.y, 0.15);
  assert.equal(llm.lines[1].confidence, 0);
  // Gemini box_2d [ymin, xmin, ymax, xmax] converts accurately
  assert.equal(llm.lines[2].bbox.x, 0.1);
  assert.equal(llm.lines[2].bbox.y, 0.3);
  assert.equal(llm.lines[2].bbox.w, 0.4);
  assert.equal(llm.lines[2].bbox.h, 0.08);
  assert.equal(computeAverageConfidence(llm.lines, llm.geometrySource), 97);

  const llmPlainFallback = parseMultimodalLlmOcrJson("Just plain text\nwithout coordinates");
  assert.equal(llmPlainFallback.geometrySource, "synthetic");
  assert.equal(llmPlainFallback.lines.length, 2);
  assert.equal(llmPlainFallback.lines[0].confidence, 0);
  assert.equal(
    computeAverageConfidence(llmPlainFallback.lines, llmPlainFallback.geometrySource),
    null
  );

  // OCR.Space without TextOverlay cleanly falls back to labeled synthetic geometry
  const osPlain = parseOcrSpaceOverlayBoxes(
    { ParsedResults: [{ ParsedText: "Fallback OCR.Space line" }] },
    1000,
    500
  );
  assert.equal(osPlain.geometrySource, "synthetic");
  assert.equal(osPlain.lines[0].confidence, 0);
  assert.equal(computeAverageConfidence(osPlain.lines, osPlain.geometrySource), null);

  const fallback = synthesizeLineBoxesFromPlainText("Line A\nLine B\nLine C");
  assert.equal(fallback.geometrySource, "synthetic");
  assert.equal(fallback.lines.length, 3);
  assert.equal(fallback.lines[0].confidence, 0);
  assert.equal(computeAverageConfidence(fallback.lines, fallback.geometrySource), null);
  assert.ok(fallback.lines[0].bbox.y < fallback.lines[1].bbox.y);

  // resolveOcrGeometrySource honors explicit provenance and infers legacy payloads cleanly
  assert.equal(resolveOcrGeometrySource({ geometrySource: "synthetic", lines: [] }), "synthetic");
  assert.equal(resolveOcrGeometrySource({ geometrySource: "estimated", lines: [] }), "estimated");
  assert.equal(resolveOcrGeometrySource({ lines: fallback.lines }), "synthetic");
  assert.equal(resolveOcrGeometrySource({ lines: llm.lines }), "estimated");
  assert.equal(resolveOcrGeometrySource({ lines: gv.lines }), "real");
});

test("ocrWorkspace — offline projection-profile detector finds text bands on grayscale luma buffer", () => {
  const width = 400;
  const height = 240;
  const luma = new Uint8Array(width * height).fill(245); // white paper background

  // Paint two distinct dark text bands
  const paintBand = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        // Simulate letter strokes inside the band
        if ((x + y) % 3 !== 0) {
          luma[y * width + x] = 28;
        }
      }
    }
  };
  paintBand(32, 40, 260, 62);
  paintBand(32, 110, 340, 134);

  const boxes = detectTextLineBoxesFromLuma(luma, width, height);
  assert.equal(boxes.length, 2);
  assert.ok(boxes[0].y < 0.2 && boxes[0].y > 0.12);
  assert.ok(boxes[1].y > 0.4 && boxes[1].y < 0.52);
  assert.ok(boxes[1].w > boxes[0].w);
});

test("ocrWorkspace — buildOcrProviderOptions exposes native, BYOK OCR providers, and OCR.Space", () => {
  const providers = buildOcrProviderOptions(null);
  assert.equal(providers[0].id, "native");
  assert.equal(providers[providers.length - 1].id, "ocr-space-default");
});
