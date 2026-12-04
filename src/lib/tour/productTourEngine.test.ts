import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clampTourFrame,
  computeTourProgress,
  getChapterLocalFrame,
  getChapterSeekFrame,
  getLocalizedTourChapters,
  getTourSurfacePalette,
  PRODUCT_TOUR_CHAPTER_FRAMES,
  PRODUCT_TOUR_CHAPTERS,
  PRODUCT_TOUR_FPS,
  PRODUCT_TOUR_SURFACES,
  PRODUCT_TOUR_TOTAL_FRAMES,
  resolveCraftShowcaseSurface,
  resolveTourChapterAtFrame,
} from "./productTourEngine";

describe("productTourEngine", () => {
  it("defines 5 contiguous chapters totaling 900 frames at 60 fps", () => {
    assert.equal(PRODUCT_TOUR_FPS, 60);
    assert.equal(PRODUCT_TOUR_CHAPTERS.length, 5);
    assert.equal(PRODUCT_TOUR_TOTAL_FRAMES, 900);

    for (let i = 0; i < PRODUCT_TOUR_CHAPTERS.length; i++) {
      const chapter = PRODUCT_TOUR_CHAPTERS[i];
      assert.equal(chapter.index, i);
      assert.equal(chapter.startFrame, i * PRODUCT_TOUR_CHAPTER_FRAMES);
      assert.equal(chapter.durationFrames, PRODUCT_TOUR_CHAPTER_FRAMES);
      assert.equal(chapter.endFrame, (i + 1) * PRODUCT_TOUR_CHAPTER_FRAMES - 1);
    }
  });

  it("clamps invalid, negative, and overflow frames safely", () => {
    assert.equal(clampTourFrame(-50), 0);
    assert.equal(clampTourFrame(Number.NaN), 0);
    assert.equal(clampTourFrame(Number.POSITIVE_INFINITY), 0);
    assert.equal(clampTourFrame(0), 0);
    assert.equal(clampTourFrame(450.8), 450);
    assert.equal(clampTourFrame(900), 899);
    assert.equal(clampTourFrame(9999), 899);
  });

  it("resolves exact chapters at boundaries and seek frames", () => {
    assert.equal(resolveTourChapterAtFrame(0).id, "workspace");
    assert.equal(resolveTourChapterAtFrame(179).id, "workspace");
    assert.equal(resolveTourChapterAtFrame(180).id, "popup");
    assert.equal(resolveTourChapterAtFrame(359).id, "popup");
    assert.equal(resolveTourChapterAtFrame(360).id, "ocr");
    assert.equal(resolveTourChapterAtFrame(540).id, "ecosystem");
    assert.equal(resolveTourChapterAtFrame(720).id, "craft");
    assert.equal(resolveTourChapterAtFrame(999).id, "craft");

    for (const chapter of PRODUCT_TOUR_CHAPTERS) {
      const seek = getChapterSeekFrame(chapter.id);
      assert.equal(seek, chapter.startFrame);
      assert.equal(resolveTourChapterAtFrame(seek).id, chapter.id);
      assert.equal(getChapterLocalFrame(seek + 42, chapter.id), 42);
    }
  });

  it("computes normalized tour progress from 0 to 1", () => {
    assert.equal(computeTourProgress(0), 0);
    assert.equal(computeTourProgress(PRODUCT_TOUR_TOTAL_FRAMES - 1), 1);
    assert.ok(computeTourProgress(450) > 0.49 && computeTourProgress(450) < 0.51);
  });

  it("produces AA-compliant solid palettes for all 4 Hibi surface presets", () => {
    for (const surface of PRODUCT_TOUR_SURFACES) {
      const pal = getTourSurfacePalette(surface);
      assert.equal(pal.accentGlow, "transparent");
      assert.ok(pal.primaryContrast >= 7, `${surface} primary contrast should be >= 7`);
      assert.ok(pal.accentContrast >= 4.5, `${surface} accent contrast should be >= 4.5`);
      if (surface === "light") {
        assert.equal(pal.isDark, false);
        assert.equal(pal.bgHex, "#FAF8FC");
      } else {
        assert.equal(pal.isDark, true);
      }
    }
  });

  it("cycles through all 4 surfaces starting from baseSurface during craft showcase", () => {
    assert.equal(resolveCraftShowcaseSurface(0, "oled"), "oled");
    assert.equal(resolveCraftShowcaseSurface(40, "oled"), "cozy-dark");
    assert.equal(resolveCraftShowcaseSurface(80, "oled"), "graphite");
    assert.equal(resolveCraftShowcaseSurface(120, "oled"), "light");
    assert.equal(resolveCraftShowcaseSurface(179, "oled"), "light");
  });

  it("localizes chapter titles and summaries using custom translator", () => {
    const localized = getLocalizedTourChapters((key, _vars, fallback) => `[${key}] ${fallback ?? ""}`);
    assert.equal(localized.length, 5);
    assert.ok(localized[0].title.startsWith("[ui_tour.chapter_workspace_title]"));
    assert.ok(localized[4].summary.startsWith("[ui_tour.chapter_craft_summary]"));
  });
});
