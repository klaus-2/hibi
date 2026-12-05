import test from "node:test";
import assert from "node:assert/strict";
import {
  appendCaptionEntry,
  clampNormalizedRegion,
  computeDownsampledLumaGrid,
  computeLumaDiffScore,
  computeTextSimilarity,
  shouldRetranslateOcrText,
} from "./continuousOcrEngine";

function makeSolidRgba(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

test("continuousOcrEngine — perceptual luma diff ignores identical frames and detects subtitle band changes", () => {
  const frameA = makeSolidRgba(64, 32, 20, 22, 28);
  const frameASame = makeSolidRgba(64, 32, 21, 22, 28);
  const frameB = makeSolidRgba(64, 32, 20, 22, 28);

  // Paint a bright white subtitle stripe in the middle of frameB
  for (let y = 12; y < 22; y += 1) {
    for (let x = 8; x < 56; x += 1) {
      const idx = (y * 64 + x) * 4;
      frameB[idx] = 245;
      frameB[idx + 1] = 245;
      frameB[idx + 2] = 245;
    }
  }

  const gridA = computeDownsampledLumaGrid(frameA, 64, 32);
  const gridASame = computeDownsampledLumaGrid(frameASame, 64, 32);
  const gridB = computeDownsampledLumaGrid(frameB, 64, 32);

  const firstFrame = computeLumaDiffScore(null, gridA);
  assert.equal(firstFrame.changed, true);

  const staticDiff = computeLumaDiffScore(gridA, gridASame);
  assert.equal(staticDiff.changed, false);
  assert.ok(staticDiff.meanAbsDiff < 0.01);

  const subtitleDiff = computeLumaDiffScore(gridA, gridB);
  assert.equal(subtitleDiff.changed, true);
  assert.ok(subtitleDiff.changedCellRatio > 0.15);
});

test("continuousOcrEngine — suppresses OCR punctuation flicker while triggering on new dialogue", () => {
  assert.equal(
    shouldRetranslateOcrText(
      "The gates will lock automatically.",
      "The gates will lock automatically,"
    ),
    false
  );
  assert.equal(
    shouldRetranslateOcrText(
      "The gates will lock automatically.",
      "Check the northern tower before nightfall."
    ),
    true
  );
  assert.equal(shouldRetranslateOcrText("Hello", " "), false);
  assert.ok(computeTextSimilarity("hello world", "hello world!") === 1);
});

test("continuousOcrEngine — clamps pinned regions cleanly and caps history", () => {
  const clamped = clampNormalizedRegion({ x: 0.95, y: -0.2, width: 0.4, height: 0.01 });
  assert.equal(clamped.y, 0);
  assert.equal(clamped.height, 0.06);
  assert.ok(clamped.x + clamped.width <= 1.001);

  let list = appendCaptionEntry([], {
    id: "1",
    timestamp: "12:00:00",
    sourceText: "A",
    translatedText: "A",
    diffScore: 0.2,
    latencyMs: 40,
  }, 2);
  list = appendCaptionEntry(list, {
    id: "2",
    timestamp: "12:00:01",
    sourceText: "B",
    translatedText: "B",
    diffScore: 0.2,
    latencyMs: 40,
  }, 2);
  list = appendCaptionEntry(list, {
    id: "3",
    timestamp: "12:00:02",
    sourceText: "C",
    translatedText: "C",
    diffScore: 0.2,
    latencyMs: 40,
  }, 2);
  assert.equal(list.length, 2);
  assert.equal(list[0]?.id, "3");
});
