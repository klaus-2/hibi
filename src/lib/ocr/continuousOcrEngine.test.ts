import test from "node:test";
import assert from "node:assert/strict";
import {
  ContinuousTranslationCache,
  MAX_ROIS_PER_PROFILE,
  MultiRoiTracker,
  appendCaptionEntry,
  applyManualProfileSelection,
  applyNormalizedResizeHandle,
  buildMultiRoiTemplate,
  clampNormalizedRegion,
  composeMultiRoiCaption,
  computeCompositeNormalizedBounds,
  computeDownsampledLumaGrid,
  computeLiveHudPlacement,
  computeLumaDiffScore,
  computeMeanLuminance,
  computeTextSimilarity,
  createContinuousOcrRoi,
  createInitialAppProfileSwitchState,
  createInitialStabilityState,
  deleteAppProfile,
  evaluateAppProfileAutoSwitch,
  evaluateFrameStability,
  exportAppProfilesJson,
  formatCaptionsAsText,
  getSensitivityThresholds,
  isSelfHibiWindow,
  levenshteinDistance,
  matchAppProfileForWindow,
  normalizedToPixelCrop,
  parseAppProfilesImportJson,
  parseWindowTargetFromTrackLabel,
  selectRoisDueForOcr,
  shouldRetranslateOcrText,
  upsertAppProfile,
  type ContinuousOcrAppProfile,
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

test("continuousOcrEngine — Multi-ROI templates and composite bounds produce valid distinct regions", () => {
  const rpg = buildMultiRoiTemplate("rpg-dialogue", {
    speaker: "Speaker",
    dialogue: "Dialogue",
    objective: "Objective",
    subtitle: "Subtitle",
  });
  assert.equal(rpg.length, 3);
  assert.deepEqual(
    rpg.map((r) => r.role),
    ["speaker", "dialogue", "objective"]
  );
  assert.deepEqual(
    rpg.map((r) => r.priority),
    [1, 2, 3]
  );

  const bounds = computeCompositeNormalizedBounds(rpg);
  assert.ok(bounds !== null);
  assert.ok(bounds.x <= 0.141);
  assert.ok(bounds.y <= 0.081);
  assert.ok(bounds.x + bounds.width >= 0.95);
  assert.ok(bounds.y + bounds.height >= 0.91);

  const subObj = buildMultiRoiTemplate("subtitles-objective", {
    speaker: "Speaker",
    dialogue: "Dialogue",
    objective: "Objective",
    subtitle: "Subtitle",
  });
  assert.equal(subObj.length, 2);
});

test("continuousOcrEngine — per-app profile matching reuses blocklistEngine normalization, class, title, and specificity ranking", () => {
  const baseRois = buildMultiRoiTemplate("rpg-dialogue", {
    speaker: "Speaker",
    dialogue: "Dialogue",
    objective: "Objective",
    subtitle: "Subtitle",
  });

  const genericUnity: ContinuousOcrAppProfile = {
    id: "prof-unity",
    name: "Generic Unity",
    executable: "",
    className: "UnityWndClass",
    autoSwitch: true,
    rois: baseRois.slice(0, 1),
    updatedAt: "2026-12-01T10:00:00.000Z",
  };
  const genshinExe: ContinuousOcrAppProfile = {
    id: "prof-genshin",
    name: "Genshin Impact",
    executable: "GenshinImpact.exe",
    className: "UnityWndClass",
    autoSwitch: true,
    rois: baseRois,
    updatedAt: "2026-12-02T10:00:00.000Z",
  };
  const genshinBossTitle: ContinuousOcrAppProfile = {
    id: "prof-genshin-cutscene",
    name: "Genshin Cutscene",
    executable: "genshinimpact",
    className: "UnityWndClass",
    windowTitlePattern: "Cutscene",
    autoSwitch: true,
    rois: baseRois.slice(0, 2),
    updatedAt: "2026-12-03T10:00:00.000Z",
  };
  const disabledProfile: ContinuousOcrAppProfile = {
    id: "prof-disabled",
    name: "Persona Manual",
    executable: "Persona5R.exe",
    className: "",
    autoSwitch: false,
    rois: baseRois.slice(0, 2),
    updatedAt: "2026-12-04T10:00:00.000Z",
  };

  const profiles = [genericUnity, genshinExe, genshinBossTitle, disabledProfile];

  // Full path + case + .exe agnostic matching selects higher-specificity Genshin exe+class over generic class
  const m1 = matchAppProfileForWindow(
    {
      executable: "C:\\Games\\Genshin Impact\\GENSHINIMPACT.EXE",
      className: "UnityWndClass",
      windowTitle: "Genshin Impact",
    },
    profiles
  );
  assert.equal(m1?.profile.id, "prof-genshin");

  // Title pattern further refines specificity
  const m2 = matchAppProfileForWindow(
    {
      executable: "GenshinImpact",
      className: "UnityWndClass",
      windowTitle: "Genshin Impact - Cutscene Mode",
    },
    profiles
  );
  assert.equal(m2?.profile.id, "prof-genshin-cutscene");

  // Generic class fallback for another Unity game
  const m3 = matchAppProfileForWindow(
    {
      executable: "HollowKnight.exe",
      className: "UnityWndClass",
      windowTitle: "Hollow Knight",
    },
    profiles
  );
  assert.equal(m3?.profile.id, "prof-unity");

  // Auto-switch disabled profiles are skipped by default
  const m4 = matchAppProfileForWindow(
    { executable: "Persona5R.exe", className: "", windowTitle: "Persona 5 Royal" },
    profiles
  );
  assert.equal(m4, null);

  // Hibi self window is always ignored
  assert.equal(isSelfHibiWindow({ executable: "C:\\Program Files\\Hibi\\hibi.exe", className: "" }), true);
  assert.equal(
    matchAppProfileForWindow({ executable: "hibi.exe", className: "UnityWndClass" }, profiles),
    null
  );

  // Web track label parser extracts .exe and window title cleanly
  const parsedTrack = parseWindowTargetFromTrackLabel("GenshinImpact.exe - Main Window");
  assert.equal(parsedTrack.executable, "GenshinImpact.exe");
  assert.equal(parsedTrack.windowTitle, "GenshinImpact.exe - Main Window");
});

test("continuousOcrEngine — auto-switch hysteresis ignores flickers, ignores self Hibi window, and respects manual override until app change", () => {
  const rois = buildMultiRoiTemplate("rpg-dialogue", {
    speaker: "Speaker",
    dialogue: "Dialogue",
    objective: "Objective",
    subtitle: "Subtitle",
  });
  const profA: ContinuousOcrAppProfile = {
    id: "prof-a",
    name: "Game A",
    executable: "GameA.exe",
    className: "",
    autoSwitch: true,
    rois,
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
  const profB: ContinuousOcrAppProfile = {
    id: "prof-b",
    name: "Game B",
    executable: "GameB.exe",
    className: "",
    autoSwitch: true,
    rois: rois.slice(0, 2),
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
  const profiles = [profA, profB];

  let state = createInitialAppProfileSwitchState(null);

  // First observation enters hysteresis-pending
  const step1 = evaluateAppProfileAutoSwitch(
    state,
    { executable: "GameA.exe", className: "", windowTitle: "Game A" },
    profiles,
    1000,
    { enabled: true, hysteresisMs: 450 }
  );
  assert.equal(step1.switched, false);
  assert.equal(step1.reason, "hysteresis-pending");
  state = step1.nextState;

  // After hysteresis window elapses -> switches cleanly
  const step2 = evaluateAppProfileAutoSwitch(
    state,
    { executable: "GameA.exe", className: "", windowTitle: "Game A" },
    profiles,
    1500,
    { enabled: true, hysteresisMs: 450 }
  );
  assert.equal(step2.switched, true);
  assert.equal(step2.nextProfileId, "prof-a");
  state = step2.nextState;

  // Focusing Hibi HUD itself never drops the active profile
  const stepHibi = evaluateAppProfileAutoSwitch(
    state,
    { executable: "hibi.exe", className: "TauriWindow", windowTitle: "Hibi" },
    profiles,
    1700,
    { enabled: true, hysteresisMs: 450 }
  );
  assert.equal(stepHibi.switched, false);
  assert.equal(stepHibi.reason, "self-window-ignored");
  assert.equal(stepHibi.nextProfileId, "prof-a");
  state = stepHibi.nextState;

  // User manually overrides to prof-b while still on Game A -> override held
  state = applyManualProfileSelection(state, "prof-b", {
    executable: "GameA.exe",
    className: "",
    windowTitle: "Game A",
  });
  const stepHeld = evaluateAppProfileAutoSwitch(
    state,
    { executable: "GameA.exe", className: "", windowTitle: "Game A" },
    profiles,
    2500,
    { enabled: true, hysteresisMs: 0 }
  );
  assert.equal(stepHeld.switched, false);
  assert.equal(stepHeld.reason, "manual-override-held");
  assert.equal(stepHeld.nextProfileId, "prof-b");
  state = stepHeld.nextState;

  // Switching to Game B and then back to Game A releases the override and resumes auto-switch
  const stepOther = evaluateAppProfileAutoSwitch(
    state,
    { executable: "Notepad.exe", className: "", windowTitle: "Notes" },
    profiles,
    3000,
    { enabled: true, hysteresisMs: 0 }
  );
  state = stepOther.nextState;
  const stepResume = evaluateAppProfileAutoSwitch(
    state,
    { executable: "GameA.exe", className: "", windowTitle: "Game A" },
    profiles,
    3200,
    { enabled: true, hysteresisMs: 0 }
  );
  assert.equal(stepResume.switched, true);
  assert.equal(stepResume.nextProfileId, "prof-a");
});

test("continuousOcrEngine — MultiRoiTracker isolates per-ROI baselines and fair scheduler prioritizes without starvation", () => {
  const tracker = new MultiRoiTracker();
  const r1 = createContinuousOcrRoi({
    id: "r-speaker",
    label: "Speaker",
    role: "speaker",
    region: { x: 0.1, y: 0.6, width: 0.2, height: 0.08 },
    priority: 1,
  });
  const r2 = createContinuousOcrRoi({
    id: "r-dialogue",
    label: "Dialogue",
    role: "dialogue",
    region: { x: 0.1, y: 0.72, width: 0.7, height: 0.2 },
    priority: 2,
  });
  const r3 = createContinuousOcrRoi({
    id: "r-hud",
    label: "HUD",
    role: "hud",
    region: { x: 0.7, y: 0.05, width: 0.2, height: 0.1 },
    priority: 2,
  });

  const dark = computeDownsampledLumaGrid(makeSolidRgba(32, 16, 15, 15, 15), 32, 16);
  const bright = computeDownsampledLumaGrid(makeSolidRgba(32, 16, 235, 235, 235), 32, 16);

  // Initial commit for all 3 ROIs
  const ev1 = tracker.evaluateSample(r1, dark, 1000, {
    sensitivity: "balanced",
    stabilityWindowMs: 0,
    maxWaitMs: 900,
  });
  const ev2 = tracker.evaluateSample(r2, dark, 1000, {
    sensitivity: "balanced",
    stabilityWindowMs: 0,
    maxWaitMs: 900,
  });
  const ev3 = tracker.evaluateSample(r3, dark, 1000, {
    sensitivity: "balanced",
    stabilityWindowMs: 0,
    maxWaitMs: 900,
  });

  // Cap at 2 per tick -> priority 1 (r1) always runs first; tie between r2/r3 broken by oldest lastOcrAtMs
  tracker.commitOcrStart(r2.id, dark, 950);
  tracker.commitOcrStart(r3.id, dark, 500); // older than r2 -> must be chosen ahead of r2 for fairness
  const due = selectRoisDueForOcr([ev2, ev3, ev1], tracker, 2);
  assert.deepEqual(
    due.map((d) => d.roi.id),
    ["r-speaker", "r-hud"]
  );

  // Changing only r2 does not trigger r1
  tracker.commitOcrStart(r1.id, dark, 1000);
  tracker.commitOcrStart(r2.id, dark, 1000);
  const r1Static = tracker.evaluateSample(r1, dark, 1500, {
    sensitivity: "balanced",
    stabilityWindowMs: 0,
    maxWaitMs: 900,
  });
  const r2Changed = tracker.evaluateSample(r2, bright, 1500, {
    sensitivity: "balanced",
    stabilityWindowMs: 0,
    maxWaitMs: 900,
  });
  assert.equal(r1Static.shouldRunOcr, false);
  assert.equal(r2Changed.shouldRunOcr, true);

  // Compose Multi-ROI caption in priority order
  const composed = composeMultiRoiCaption([r2, r1], {
    [r1.id]: {
      id: "e1",
      timestamp: "12:00:00",
      sourceText: "Paimon",
      translatedText: "Paimon",
      diffScore: 0.3,
      latencyMs: 30,
      roiId: r1.id,
      roiLabel: r1.label,
    },
    [r2.id]: {
      id: "e2",
      timestamp: "12:00:00",
      sourceText: "Let's explore the area ahead!",
      translatedText: "Vamos explorar a área à frente!",
      diffScore: 0.4,
      latencyMs: 55,
      roiId: r2.id,
      roiLabel: r2.label,
    },
  });
  assert.equal(
    composed.translated,
    "[Speaker] Paimon\n[Dialogue] Vamos explorar a área à frente!"
  );
  assert.ok(formatCaptionsAsText([
    {
      id: "e2",
      timestamp: "12:00:00",
      sourceText: "Hello",
      translatedText: "Olá",
      diffScore: 0.2,
      latencyMs: 20,
      roiLabel: "Dialogue",
    },
  ]).includes("[12:00:00] [Dialogue] Olá"));
});

test("continuousOcrEngine — app profile CRUD, clamping, ROI cap, and JSON import/export round-trip", () => {
  const manyRois = Array.from({ length: MAX_ROIS_PER_PROFILE + 3 }, (_, idx) =>
    createContinuousOcrRoi({
      label: `R${idx + 1}`,
      role: "custom",
      region: { x: 0.05 * idx, y: 0.1, width: 0.2, height: 0.15 },
    })
  );

  const profile: ContinuousOcrAppProfile = {
    id: "prof-test-1",
    name: "Test RPG",
    executable: "C:\\Games\\TestRPG.exe",
    className: "UnrealWindow",
    windowTitlePattern: "Test RPG",
    autoSwitch: true,
    rois: manyRois,
    updatedAt: "2026-12-10T00:00:00.000Z",
  };

  let list = upsertAppProfile([], profile);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.executable, "TestRPG.exe");
  assert.equal(list[0]?.rois.length, MAX_ROIS_PER_PROFILE);

  const json = exportAppProfilesJson(list);
  const imported = parseAppProfilesImportJson(json);
  assert.equal(imported.length, 1);
  assert.equal(imported[0]?.name, "Test RPG");
  assert.equal(imported[0]?.rois.length, MAX_ROIS_PER_PROFILE);

  // Malformed JSON or empty-ROI profiles are safely rejected
  assert.deepEqual(parseAppProfilesImportJson("{not json"), []);
  assert.deepEqual(
    parseAppProfilesImportJson(JSON.stringify([{ id: "bad", name: "Empty", rois: [] }])),
    []
  );

  list = deleteAppProfile(list, "prof-test-1");
  assert.equal(list.length, 0);
});

