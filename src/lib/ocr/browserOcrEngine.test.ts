import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildOfflineTesseractWorkerOptions,
  formatBrowserOcrProgress,
  mapHibiLangToTesseractCode,
  parseTesseractPageToLines,
} from "./browserOcrEngine";

test("browserOcrEngine — maps all Hibi OCR language codes accurately to Tesseract codes", () => {
  const ocrLanguagesPath = path.resolve(process.cwd(), "assets/ocr_languages.json");
  const ocrLanguages = JSON.parse(fs.readFileSync(ocrLanguagesPath, "utf8")) as Record<
    string,
    string
  >;

  // Explicit legacy OCR.Space -> Tesseract mappings
  assert.equal(mapHibiLangToTesseractCode("chs"), "chi_sim");
  assert.equal(mapHibiLangToTesseractCode("cht"), "chi_tra");
  assert.equal(mapHibiLangToTesseractCode("cze"), "ces");
  assert.equal(mapHibiLangToTesseractCode("dut"), "nld");
  assert.equal(mapHibiLangToTesseractCode("fre"), "fra");
  assert.equal(mapHibiLangToTesseractCode("ger"), "deu");
  assert.equal(mapHibiLangToTesseractCode("gre"), "ell");
  assert.equal(mapHibiLangToTesseractCode("por"), "por");
  assert.equal(mapHibiLangToTesseractCode("eng"), "eng");
  assert.equal(mapHibiLangToTesseractCode("jpn"), "jpn");
  assert.equal(mapHibiLangToTesseractCode(""), "eng");
  assert.equal(mapHibiLangToTesseractCode("unknown-lang"), "eng");

  // Every code in assets/ocr_languages.json must map to a valid non-empty Tesseract code
  for (const code of Object.values(ocrLanguages)) {
    const mapped = mapHibiLangToTesseractCode(code);
    assert.ok(mapped.length >= 3, `Expected valid Tesseract mapping for "${code}", got "${mapped}"`);
  }
});

test("browserOcrEngine — parses Tesseract v6/v7 blocks -> paragraphs -> lines -> words with pixel-accurate normalized boxes", () => {
  const mockTesseractPage = {
    text: "Hibi Real OCR 2026\nWebAssembly Engine Works\n",
    confidence: 94,
    blocks: [
      {
        paragraphs: [
          {
            lines: [
              {
                text: "Hibi Real OCR 2026\n",
                confidence: 96.5,
                bbox: { x0: 80, y0: 60, x1: 560, y1: 110 },
                words: [
                  { text: "Hibi", confidence: 98, bbox: { x0: 80, y0: 60, x1: 180, y1: 110 } },
                  { text: "Real", confidence: 97, bbox: { x0: 195, y0: 60, x1: 310, y1: 110 } },
                  { text: "OCR", confidence: 96, bbox: { x0: 325, y0: 60, x1: 430, y1: 110 } },
                  { text: "2026", confidence: 95, bbox: { x0: 445, y0: 60, x1: 560, y1: 110 } },
                ],
              },
              {
                text: "  WebAssembly   Engine Works  ",
                confidence: 92,
                bbox: { x0: 80, y0: 140, x1: 720, y1: 190 },
                words: [
                  {
                    text: "WebAssembly",
                    confidence: 91,
                    bbox: { x0: 80, y0: 140, x1: 380, y1: 190 },
                  },
                  { text: "Engine", confidence: 93, bbox: { x0: 400, y0: 140, x1: 560, y1: 190 } },
                  { text: "Works", confidence: 92, bbox: { x0: 575, y0: 140, x1: 720, y1: 190 } },
                ],
              },
              {
                // Empty whitespace-only line should be ignored
                text: "   ",
                confidence: 10,
                bbox: { x0: 0, y0: 200, x1: 50, y1: 220 },
                words: [],
              },
            ],
          },
        ],
      },
    ],
  };

  const parsed = parseTesseractPageToLines(mockTesseractPage, 800, 400);
  assert.equal(parsed.geometrySource, "real");
  assert.equal(parsed.lines.length, 2);

  assert.equal(parsed.lines[0].text, "Hibi Real OCR 2026");
  assert.equal(parsed.lines[0].confidence, 0.965);
  assert.deepEqual(parsed.lines[0].bbox, {
    x: 0.1,
    y: 0.15,
    w: 0.6,
    h: 0.125,
  });
  assert.equal(parsed.lines[0].words?.length, 4);
  assert.equal(parsed.lines[0].words?.[0].text, "Hibi");

  assert.equal(parsed.lines[1].text, "WebAssembly Engine Works");
  assert.equal(parsed.lines[1].confidence, 0.92);
  assert.equal(parsed.lines[1].words?.length, 3);
});

test("browserOcrEngine — falls back cleanly to synthetic geometry only when blocks are absent and handles empty pages", () => {
  const plainOnly = parseTesseractPageToLines(
    { text: "Linha um\nLinha dois", confidence: 85, blocks: null },
    640,
    480
  );
  assert.equal(plainOnly.geometrySource, "synthetic");
  assert.equal(plainOnly.lines.length, 2);
  assert.equal(plainOnly.lines[0].text, "Linha um");
  assert.equal(plainOnly.lines[1].text, "Linha dois");

  const empty = parseTesseractPageToLines({ text: "   ", blocks: [] }, 640, 480);
  assert.equal(empty.lines.length, 0);
});

test("browserOcrEngine — formats localized progress labels and confirms misleading OcrSampleCapture.ts is removed", () => {
  assert.match(formatBrowserOcrProgress("loading language traineddata", 0.42, "por"), /por.*42%/);
  assert.match(formatBrowserOcrProgress("recognizing text", 0.875, "eng"), /eng.*88%/);

  const deletedPath = path.resolve(process.cwd(), "src/components/ocr/OcrSampleCapture.ts");
  assert.equal(
    fs.existsSync(deletedPath),
    false,
    "Misleading OcrSampleCapture.ts must remain removed in favor of OcrUiFixtures.ts + ocrMediaInput.ts + browserOcrEngine.ts"
  );
});

test("browserOcrEngine — buildOfflineTesseractWorkerOptions uses strictly self-hosted local worker, WASM cores, and cachePath with zero CDN URLs", () => {
  const opts = buildOfflineTesseractWorkerOptions(() => {});
  assert.equal(opts.workerPath, "/tesseract/worker.min.js");
  assert.equal(opts.corePath, "/tesseract/core");
  assert.equal(opts.langPath, "/tesseract/tessdata");
  assert.equal(opts.cachePath, "hibi-tessdata");
  assert.equal(opts.workerBlobURL, false);
  assert.equal(opts.workerPath.includes("jsdelivr"), false);
  assert.equal(opts.corePath.includes("jsdelivr"), false);
  assert.equal(opts.langPath.includes("jsdelivr"), false);
});
