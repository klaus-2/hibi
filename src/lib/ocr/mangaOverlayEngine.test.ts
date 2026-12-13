import test from "node:test";
import assert from "node:assert/strict";
import {
  computeContrastRatio,
  detectBubbleOrientation,
  detectSpeechBubblesFromRgba,
  estimateTextWidthPx,
  fitTextInBubble,
  inpaintBubbleRegionRgba,
  mergeOcrLinesIntoBubbles,
  normalizeVerticalCjkText,
  pickReadableInkColor,
  sampleBubbleBackground,
  sortBubblesReadingOrder,
} from "@/lib/ocr/mangaOverlayEngine";
import type { OcrLineBox } from "@/lib/ocrWorkspace";

function createRgbaBuffer(
  width: number,
  height: number,
  bg: [number, number, number]
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    buf[i * 4] = bg[0];
    buf[i * 4 + 1] = bg[1];
    buf[i * 4 + 2] = bg[2];
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

function drawFilledEllipse(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  fill: [number, number, number],
  border?: [number, number, number]
): void {
  for (let y = Math.max(0, Math.floor(cy - ry - 4)); y < Math.min(height, Math.ceil(cy + ry + 4)); y += 1) {
    for (let x = Math.max(0, Math.floor(cx - rx - 4)); x < Math.min(width, Math.ceil(cx + rx + 4)); x += 1) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      const d = Math.sqrt(dx * dx + dy * dy);
      const idx = (y * width + x) * 4;
      if (d <= 0.94) {
        buf[idx] = fill[0];
        buf[idx + 1] = fill[1];
        buf[idx + 2] = fill[2];
      } else if (border && d <= 1.06) {
        buf[idx] = border[0];
        buf[idx + 1] = border[1];
        buf[idx + 2] = border[2];
      }
    }
  }
}

function drawFilledRect(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  fill: [number, number, number]
): void {
  const sx0 = Math.max(0, Math.floor(x0));
  const sy0 = Math.max(0, Math.floor(y0));
  const sx1 = Math.min(width, Math.ceil(x0 + w));
  const sy1 = Math.min(height, Math.ceil(y0 + h));
  for (let y = sy0; y < sy1; y += 1) {
    for (let x = sx0; x < sx1; x += 1) {
      const idx = (y * width + x) * 4;
      buf[idx] = fill[0];
      buf[idx + 1] = fill[1];
      buf[idx + 2] = fill[2];
    }
  }
}

test("detectSpeechBubblesFromRgba finds enclosed manga speech bubbles in RTL order and skips empty bubbles", () => {
  const w = 320;
  const h = 400;
  // Mid-gray manga panel halftone background
  const buf = createRgbaBuffer(w, h, [165, 165, 170]);

  // Top-Right bubble (RTL #1) with vertical ink strokes
  drawFilledEllipse(buf, w, h, 245, 95, 48, 62, [252, 251, 246], [22, 20, 30]);
  drawFilledRect(buf, w, h, 250, 58, 7, 70, [18, 16, 24]);
  drawFilledRect(buf, w, h, 232, 64, 7, 62, [18, 16, 24]);

  // Top-Left bubble (RTL #2) with vertical ink strokes
  drawFilledEllipse(buf, w, h, 78, 102, 46, 58, [252, 251, 246], [22, 20, 30]);
  drawFilledRect(buf, w, h, 82, 68, 7, 64, [18, 16, 24]);
  drawFilledRect(buf, w, h, 64, 72, 7, 58, [18, 16, 24]);

  // Bottom-Right bubble (RTL #3) with vertical ink strokes
  drawFilledEllipse(buf, w, h, 238, 295, 50, 60, [250, 249, 244], [22, 20, 30]);
  drawFilledRect(buf, w, h, 244, 260, 8, 68, [18, 16, 24]);
  drawFilledRect(buf, w, h, 224, 266, 8, 56, [18, 16, 24]);

  // Empty white circle with ZERO ink strokes (must NOT be detected as speech bubble)
  drawFilledEllipse(buf, w, h, 78, 295, 42, 42, [252, 252, 252], [22, 20, 30]);

  const detected = detectSpeechBubblesFromRgba(buf, w, h, {
    mode: "light-bubbles",
    readingDirection: "rtl-manga",
  });

  assert.equal(detected.length, 3, `Expected exactly 3 text-bearing speech bubbles, got ${detected.length}`);
  assert.equal(detected[0].kind, "speech-bubble");
  assert.equal(detected[0].shape, "ellipse");
  assert.equal(detected[0].orientation, "vertical-cjk");

  // Verify RTL top-to-bottom order: #1 top-right -> #2 top-left -> #3 bottom-right
  assert.ok(detected[0].bbox.x > detected[1].bbox.x, "Bubble #1 must be to the right of Bubble #2");
  assert.ok(detected[2].bbox.y > detected[0].bbox.y, "Bubble #3 must be below Bubble #1");
});

test("detectSpeechBubblesFromRgba detects dark JRPG dialogue boxes with bright text", () => {
  const w = 320;
  const h = 200;
  const buf = createRgbaBuffer(w, h, [115, 140, 175]);

  // Dark translucent RPG dialogue panel at bottom
  drawFilledRect(buf, w, h, 24, 126, 272, 56, [22, 26, 40]);
  // Bright white dialogue text bars inside
  drawFilledRect(buf, w, h, 44, 142, 210, 6, [242, 246, 252]);
  drawFilledRect(buf, w, h, 44, 158, 168, 6, [242, 246, 252]);

  const detected = detectSpeechBubblesFromRgba(buf, w, h, {
    mode: "dark-boxes",
    readingDirection: "ltr-comic",
  });

  assert.equal(detected.length, 1);
  assert.equal(detected[0].kind, "dark-box");
  assert.equal(detected[0].shape, "rounded-rect");
  assert.ok(detected[0].bbox.w > 0.7);
});

test("normalizeVerticalCjkText cleans vertical presentation punctuation and spurious column breaks", () => {
  const raw = "﹁待ってくれ！\nまだ 終わって\nいないぞ︙﹂";
  const normalized = normalizeVerticalCjkText(raw);
  assert.equal(normalized, "「待ってくれ！まだ終わっていないぞ…」");

  const mixed = "Hero\nLevel 99\n攻撃力";
  assert.equal(normalizeVerticalCjkText(mixed), "Hero Level 99攻撃力");
});

test("sortBubblesReadingOrder orders panels RTL for manga and LTR for comics", () => {
  const sample = [
    { id: "bottom-left", bbox: { x: 0.1, y: 0.58, w: 0.25, h: 0.25 } },
    { id: "top-left", bbox: { x: 0.1, y: 0.08, w: 0.25, h: 0.25 } },
    { id: "bottom-right", bbox: { x: 0.65, y: 0.55, w: 0.25, h: 0.25 } },
    { id: "top-right", bbox: { x: 0.65, y: 0.06, w: 0.25, h: 0.25 } },
  ];

  const rtl = sortBubblesReadingOrder(sample, "rtl-manga").map((x) => x.id);
  assert.deepEqual(rtl, ["top-right", "top-left", "bottom-right", "bottom-left"]);

  const ltr = sortBubblesReadingOrder(sample, "ltr-comic").map((x) => x.id);
  assert.deepEqual(ltr, ["top-left", "top-right", "bottom-left", "bottom-right"]);
});

test("mergeOcrLinesIntoBubbles combines vertical CJK columns inside one bubble RTL and promotes unmatched SFX", () => {
  const cvBubbles = [
    {
      id: "cv-1",
      bbox: { x: 0.6, y: 0.1, w: 0.28, h: 0.32 },
      shape: "ellipse" as const,
      kind: "speech-bubble" as const,
      confidence: 0.92,
      fillRatio: 0.78,
      inkDensity: 0.12,
      orientation: "vertical-cjk" as const,
    },
  ];

  const ocrLines: OcrLineBox[] = [
    {
      id: "l-left-col",
      lineIndex: 0,
      text: "終わらない！",
      bbox: { x: 0.66, y: 0.14, w: 0.05, h: 0.22 },
      confidence: 0.9,
      words: [],
      textStart: 0,
      textEnd: 6,
    },
    {
      id: "l-right-col",
      lineIndex: 1,
      text: "まだ",
      bbox: { x: 0.76, y: 0.14, w: 0.05, h: 0.18 },
      confidence: 0.94,
      words: [],
      textStart: 7,
      textEnd: 9,
    },
    {
      id: "l-sfx",
      lineIndex: 2,
      text: "ドーン！",
      bbox: { x: 0.12, y: 0.72, w: 0.14, h: 0.08 },
      confidence: 0.88,
      words: [],
      textStart: 10,
      textEnd: 14,
    },
  ];

  const merged = mergeOcrLinesIntoBubbles(cvBubbles, ocrLines, null, 0, 0, "rtl-manga");
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, "cv-1");
  assert.equal(merged[0].sourceText, "まだ終わらない！");
  assert.equal(merged[0].orientation, "vertical-cjk");
  assert.equal(merged[1].kind, "sfx");
  assert.equal(merged[1].sourceText, "ドーン！");
});

test("sampleBubbleBackground ignores ink strokes and picks WCAG-AA ink color; inpaintBubbleRegionRgba covers ink without touching outside", () => {
  const w = 200;
  const h = 200;
  const buf = createRgbaBuffer(w, h, [70, 80, 95]);

  // Cream-colored speech bubble with thick black text in center
  drawFilledEllipse(buf, w, h, 100, 100, 62, 74, [246, 241, 228], [20, 20, 24]);
  drawFilledRect(buf, w, h, 86, 65, 28, 70, [16, 16, 20]);

  const bbox = { x: 38 / w, y: 26 / h, w: 124 / w, h: 148 / h };
  const bg = sampleBubbleBackground(buf, w, h, bbox, "ellipse");

  // Must sample the warm cream interior, NOT the center black text
  assert.ok(bg.fill.r >= 235 && bg.fill.g >= 230 && bg.fill.b >= 218, `Unexpected fill: ${bg.fillHex}`);
  assert.equal(bg.isDark, false);
  const contrast = computeContrastRatio(bg.fill, { r: 23, g: 20, b: 31 });
  assert.ok(contrast >= 12, `Expected strong WCAG contrast, got ${contrast}`);

  const darkPick = pickReadableInkColor({ r: 20, g: 24, b: 38 });
  assert.equal(darkPick.isDarkBg, true);
  assert.ok(darkPick.contrast >= 12);

  // Inpaint the bubble and confirm center black ink pixel is now covered by warm cream
  const copy = new Uint8ClampedArray(buf);
  inpaintBubbleRegionRgba(copy, w, h, bbox, "ellipse", bg, "flat", 1);

  const centerIdx = (100 * w + 100) * 4;
  assert.ok(copy[centerIdx] >= 235, `Center ink pixel should be inpainted, got R=${copy[centerIdx]}`);

  // Confirm pixel well outside bubble stayed exact original background [70, 80, 95]
  const outsideIdx = (5 * w + 5) * 4;
  assert.equal(copy[outsideIdx], 70);
  assert.equal(copy[outsideIdx + 1], 80);
  assert.equal(copy[outsideIdx + 2], 95);
});

test("fitTextInBubble binary-searches optimal font size and respects elliptical bubble chords", () => {
  const shortFit = fitTextInBubble(
    "Wait up!",
    190,
    220,
    "ellipse",
    estimateTextWidthPx
  );
  const longFit = fitTextInBubble(
    "Hold on right there! It is definitely not over yet, because the true answer waits behind that ancient iron door.",
    190,
    220,
    "ellipse",
    estimateTextWidthPx
  );

  assert.ok(shortFit.fontSize > longFit.fontSize, "Short text should pick larger font than long paragraph");
  assert.equal(shortFit.truncated, false);
  assert.ok(longFit.lines.length >= 3);
  assert.ok(longFit.totalHeight <= 220 * 0.78, `Fitted height ${longFit.totalHeight} should stay inside vertical padding`);
  for (const line of longFit.lines) {
    assert.ok(line.width <= line.maxWidth * 1.05, `Line "${line.text}" overflowed chord width`);
  }

  // Orientation helper check
  assert.equal(
    detectBubbleOrientation({ x: 0.7, y: 0.1, w: 0.16, h: 0.28 }, "待ってくれ！"),
    "vertical-cjk"
  );
  assert.equal(
    detectBubbleOrientation({ x: 0.1, y: 0.7, w: 0.78, h: 0.22 }, "Shall we open the gate?"),
    "horizontal"
  );
});
