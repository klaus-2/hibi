import test from "node:test";
import assert from "node:assert/strict";
import {
  ContinuousTranslationCache,
  appendCaptionEntry,
  applyNormalizedResizeHandle,
  clampNormalizedRegion,
  computeDownsampledLumaGrid,
  computeLiveHudPlacement,
  computeLumaDiffScore,
  computeMeanLuminance,
  computeTextSimilarity,
  createInitialStabilityState,
  evaluateFrameStability,
  formatCaptionsAsText,
  getSensitivityThresholds,
  levenshteinDistance,
  normalizedToPixelCrop,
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

test("continuousOcrEngine — perceptual luma diff respects sensitivity presets and detects subtitle changes", () => {
  const frameA = makeSolidRgba(64, 32, 20, 22, 28);
  const frameASame = makeSolidRgba(64, 32, 21, 22, 28);
  const frameB = makeSolidRgba(64, 32, 20, 22, 28);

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

  assert.equal(computeLumaDiffScore(null, gridA).changed, true);

  const staticDiff = computeLumaDiffScore(gridA, gridASame, getSensitivityThresholds("balanced"));
  assert.equal(staticDiff.changed, false);
  assert.ok(staticDiff.meanAbsDiff < 0.01);

  const subtitleDiff = computeLumaDiffScore(gridA, gridB, getSensitivityThresholds("balanced"));
  assert.equal(subtitleDiff.changed, true);
  assert.ok(subtitleDiff.changedCellRatio > 0.15);

  const high = getSensitivityThresholds("high");
  const low = getSensitivityThresholds("low");
  assert.ok(high.meanDiffThreshold < low.meanDiffThreshold);
  assert.ok(high.minChangedCellRatio < low.minChangedCellRatio);
});

test("continuousOcrEngine — adaptive stability debounce suppresses typewriter animation until settled or maxWaitMs reached", () => {
  let state = createInitialStabilityState();

  // First frame fires immediately for instant user feedback
  const first = evaluateFrameStability(state, true, true, 1000, {
    stabilityWindowMs: 200,
    maxWaitMs: 900,
  });
  assert.equal(first.shouldRunOcr, true);
  assert.equal(first.phase, "trigger");
  state = first.nextState;

  // Unchanged frame stays idle
  const idle = evaluateFrameStability(state, false, false, 1200, {
    stabilityWindowMs: 200,
    maxWaitMs: 900,
  });
  assert.equal(idle.shouldRunOcr, false);
  assert.equal(idle.phase, "idle");
  state = idle.nextState;

  // Typewriter starts animating: changing both from committed and from previous sample -> settling
  const anim1 = evaluateFrameStability(state, true, true, 1500, {
    stabilityWindowMs: 200,
    maxWaitMs: 900,
  });
  assert.equal(anim1.shouldRunOcr, false);
  assert.equal(anim1.phase, "settling");
  state = anim1.nextState;

  const anim2 = evaluateFrameStability(state, true, true, 1650, {
    stabilityWindowMs: 200,
    maxWaitMs: 900,
  });
  assert.equal(anim2.shouldRunOcr, false);
  assert.equal(anim2.phase, "settling");
  state = anim2.nextState;

  // Animation stops; 210ms later it triggers OCR cleanly
  const settled = evaluateFrameStability(state, true, false, 1860, {
    stabilityWindowMs: 200,
    maxWaitMs: 900,
  });
  assert.equal(settled.shouldRunOcr, true);
  assert.equal(settled.phase, "trigger");
  state = settled.nextState;

  // Continuous background motion behind subtitles still flushes at maxWaitMs
  const motionStart = evaluateFrameStability(state, true, true, 3000, {
    stabilityWindowMs: 200,
    maxWaitMs: 800,
  });
  assert.equal(motionStart.shouldRunOcr, false);
  state = motionStart.nextState;

  const motionFlush = evaluateFrameStability(state, true, true, 3850, {
    stabilityWindowMs: 200,
    maxWaitMs: 800,
  });
  assert.equal(motionFlush.shouldRunOcr, true);
  assert.equal(motionFlush.phase, "trigger");
});

test("continuousOcrEngine — suppresses OCR flicker and single-char noise while triggering on real dialogue updates", () => {
  assert.equal(
    shouldRetranslateOcrText(
      "The gates will lock automatically.",
      "The gates will lock automatically,"
    ),
    false
  );
  // 1-char OCR noise flicker on longer text
  assert.equal(
    shouldRetranslateOcrText(
      "Press start to continue the mission",
      "Press start to continue the misslon"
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
  assert.equal(computeTextSimilarity("hello world", "hello world!"), 1);
  assert.equal(levenshteinDistance("kitten", "sitting"), 3);
});

test("continuousOcrEngine — LRU translation cache returns instant hits and evicts oldest entry", () => {
  const cache = new ContinuousTranslationCache(8);
  for (let i = 0; i < 9; i += 1) {
    cache.set(`Line number ${i}`, 44, 1, `Linha numero ${i}`);
  }
  assert.equal(cache.size, 8);
  assert.equal(cache.get("Line number 0", 44, 1), null);
  assert.equal(cache.get("Line number 8!", 44, 1), "Linha numero 8");
  assert.equal(cache.get("Line number 8", 17, 1), null);
});

test("continuousOcrEngine — clamps regions, applies 8-handle resize, computes dark luma, and places HUD safely", () => {
  const clamped = clampNormalizedRegion({ x: 0.95, y: -0.2, width: 0.4, height: 0.01 });
  assert.equal(clamped.y, 0);
  assert.equal(clamped.height, 0.04);
  assert.ok(clamped.x + clamped.width <= 1.0001);

  const resized = applyNormalizedResizeHandle(
    { x: 0.2, y: 0.2, width: 0.4, height: 0.3 },
    "nw",
    -0.1,
    -0.05
  );
  assert.equal(resized.x, 0.1);
  assert.equal(resized.y, 0.15);
  assert.equal(resized.width, 0.5);
  assert.equal(resized.height, 0.35);

  const crop = normalizedToPixelCrop({ x: 0.1, y: 0.5, width: 0.5, height: 0.25 }, 1920, 1080);
  assert.deepEqual(crop, { x: 192, y: 540, width: 960, height: 270 });

  const darkFrame = makeSolidRgba(32, 32, 16, 18, 22);
  const brightFrame = makeSolidRgba(32, 32, 240, 242, 246);
  assert.ok(computeMeanLuminance(darkFrame, 32 * 32) < 40);
  assert.ok(computeMeanLuminance(brightFrame, 32 * 32) > 220);

  // Multi-monitor negative workArea placement flips above when region is near bottom edge
  const workArea = { x: -1920, y: 0, width: 1920, height: 1080 };
  const bottomRegion = { x: -1500, y: 900, width: 600, height: 120 };
  const hudAbove = computeLiveHudPlacement(bottomRegion, workArea, {
    displayMode: "subtitle-bar",
    hudHeight: 140,
  });
  assert.equal(hudAbove.dockSide, "top");
  assert.ok(hudAbove.y < bottomRegion.y);
  assert.ok(hudAbove.x >= workArea.x);

  const topRegion = { x: -1500, y: 120, width: 600, height: 120 };
  const hudBelow = computeLiveHudPlacement(topRegion, workArea, {
    displayMode: "subtitle-bar",
    hudHeight: 140,
  });
  assert.equal(hudBelow.dockSide, "bottom");
  assert.ok(hudBelow.y > topRegion.y + topRegion.height);

  // History capping & export formatting
  let list = appendCaptionEntry([], {
    id: "1",
    timestamp: "12:00:00",
    sourceText: "First",
    translatedText: "Primeiro",
    diffScore: 0.2,
    latencyMs: 40,
  }, 2);
  list = appendCaptionEntry(list, {
    id: "2",
    timestamp: "12:00:01",
    sourceText: "Second",
    translatedText: "Segundo",
    diffScore: 0.2,
    latencyMs: 40,
  }, 2);
  list = appendCaptionEntry(list, {
    id: "3",
    timestamp: "12:00:02",
    sourceText: "Third",
    translatedText: "Terceiro",
    diffScore: 0.2,
    latencyMs: 40,
  }, 2);
  assert.equal(list.length, 2);
  assert.equal(list[0]?.id, "3");
  const exported = formatCaptionsAsText(list);
  assert.ok(exported.includes("[12:00:01] Segundo"));
  assert.ok(exported.includes("[12:00:02] Terceiro"));
});
