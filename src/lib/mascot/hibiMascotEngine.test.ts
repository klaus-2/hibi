import test from "node:test";
import assert from "node:assert/strict";
import {
  MASCOT_SAMPLE_PHRASES,
  computeMascotPointerPhysics,
  formatLanguagePairGlyphs,
  getMascotSpeechLine,
  resolveTranslatorMascotMood,
  sampleRemotionKeyframes,
  type TranslatorMascotSignals,
} from "./hibiMascotEngine";

const BASE_SIGNALS: TranslatorMascotSignals = {
  hasSourceText: false,
  hasTranslatedText: false,
  isTranslating: false,
  isOcrScanning: false,
  isListening: false,
  isSpeaking: false,
  hasError: false,
  isCelebrating: false,
  isSleeping: false,
};

test("resolveTranslatorMascotMood enforces strict priority ordering across live app states", () => {
  assert.equal(resolveTranslatorMascotMood(BASE_SIGNALS), "idle");
  assert.equal(resolveTranslatorMascotMood({ ...BASE_SIGNALS, isSleeping: true }), "sleep");
  assert.equal(
    resolveTranslatorMascotMood({ ...BASE_SIGNALS, hasSourceText: true, isSleeping: true }),
    "typing"
  );
  assert.equal(
    resolveTranslatorMascotMood({ ...BASE_SIGNALS, hasSourceText: true, isSpeaking: true }),
    "speaking"
  );
  assert.equal(
    resolveTranslatorMascotMood({ ...BASE_SIGNALS, isSpeaking: true, isCelebrating: true }),
    "celebrate"
  );
  assert.equal(
    resolveTranslatorMascotMood({ ...BASE_SIGNALS, isCelebrating: true, isTranslating: true }),
    "translating"
  );
  assert.equal(
    resolveTranslatorMascotMood({ ...BASE_SIGNALS, isTranslating: true, isListening: true }),
    "listening"
  );
  assert.equal(
    resolveTranslatorMascotMood({ ...BASE_SIGNALS, isListening: true, isOcrScanning: true }),
    "ocr"
  );
  assert.equal(
    resolveTranslatorMascotMood({ ...BASE_SIGNALS, isOcrScanning: true, hasError: true }),
    "error"
  );
});

test("formatLanguagePairGlyphs preserves iconic あ→A on Auto-Detect and maps explicit scripts", () => {
  assert.deepEqual(formatLanguagePairGlyphs("auto", "pt"), {
    fromGlyph: "あ",
    toGlyph: "A",
    compactLabel: "あ→A",
  });
  assert.deepEqual(formatLanguagePairGlyphs("auto", "ja"), {
    fromGlyph: "あ",
    toGlyph: "あ",
    compactLabel: "あ→あ",
  });
  assert.deepEqual(formatLanguagePairGlyphs("en", "pt-BR"), {
    fromGlyph: "EN",
    toGlyph: "PT",
    compactLabel: "EN→PT",
  });
  assert.deepEqual(formatLanguagePairGlyphs("ja", "en"), {
    fromGlyph: "あ",
    toGlyph: "EN",
    compactLabel: "あ→EN",
  });
  assert.deepEqual(formatLanguagePairGlyphs("ko", "zh-CN"), {
    fromGlyph: "한",
    toGlyph: "文",
    compactLabel: "한→文",
  });
  assert.deepEqual(formatLanguagePairGlyphs("ru", "ar"), {
    fromGlyph: "Ж",
    toGlyph: "ع",
    compactLabel: "Ж→ع",
  });
});

test("computeMascotPointerPhysics stays bounded and symmetric under extreme cursor deltas", () => {
  const center = computeMascotPointerPhysics(0, 0, 120, 120);
  assert.equal(center.gazeX, 0);
  assert.equal(center.gazeY, 0);
  assert.equal(center.tiltDeg, 0);

  const farRight = computeMascotPointerPhysics(2000, -1500, 120, 120);
  assert.ok(farRight.gazeX > 0 && farRight.gazeX <= 4.6);
  assert.ok(farRight.gazeY < 0 && farRight.gazeY >= -3.1);
  assert.equal(farRight.tiltDeg, 7.5);
  assert.equal(farRight.glintX, 5);
  assert.equal(farRight.badgeX, 4.5);

  const farLeft = computeMascotPointerPhysics(-2000, 1500, 120, 120);
  assert.equal(farLeft.tiltDeg, -7.5);
  assert.equal(farLeft.glintX, -5);
  assert.equal(farLeft.badgeX, -4.5);
});

test("sampleRemotionKeyframes produces deterministic anime motion, blinks, and scan sweeps", () => {
  const idle0 = sampleRemotionKeyframes(0, 60, "idle");
  assert.equal(idle0.blinkScaleY, 1);

  // Midpoint of first blink window (t = 1.21s -> frame ~73 at 60fps)
  const idleBlink = sampleRemotionKeyframes(73, 60, "idle");
  assert.ok(idleBlink.blinkScaleY < 0.2, `Expected blink close, got ${idleBlink.blinkScaleY}`);

  // Sleep always keeps eyes closed
  const sleepFrame = sampleRemotionKeyframes(10, 60, "sleep");
  assert.equal(sleepFrame.blinkScaleY, 0.08);
  assert.ok(sleepFrame.bodyScaleX > 1);

  // OCR lifts magnifying glass and advances scan sweep
  const ocrFrame = sampleRemotionKeyframes(30, 60, "ocr");
  assert.ok(ocrFrame.lensLiftY < -10);
  assert.ok(ocrFrame.scanSweepProgress > 0 && ocrFrame.scanSweepProgress < 1);

  // Celebrate hops upward with squash/stretch
  const celebratePeak = sampleRemotionKeyframes(12, 60, "celebrate");
  assert.ok(celebratePeak.bodyY < -10);
});

test("speech lines and curated sample phrases are populated and non-empty", () => {
  assert.ok(MASCOT_SAMPLE_PHRASES.length >= 4);
  for (const sample of MASCOT_SAMPLE_PHRASES) {
    assert.ok(sample.id.length > 0 && sample.text.trim().length > 8);
  }
  assert.match(getMascotSpeechLine("celebrate", 5, "EN→PT"), /×5/);
  assert.match(getMascotSpeechLine("translating", 0, "あ→PT"), /あ→PT/);
  assert.ok(getMascotSpeechLine("sleep", 0, "あ→A").includes("Zzz"));
});
