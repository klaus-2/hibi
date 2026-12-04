import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeSmartPopupPosition, type WorkAreaRect } from "@/lib/popupPlacement";
import {
  DEFAULT_HIBI_THEME,
  type HibiThemeConfig,
} from "@/types/hibi";
import {
  HIBI_THEME_CACHE_KEY,
  readInitialHibiTheme,
  resolveThemeCanvasHex,
} from "@/theme/hibiTheme";

const STANDARD_1080P_WORK_AREA: WorkAreaRect = {
  x: 0,
  y: 0,
  width: 1920,
  height: 1032, // 1080 minus 48px Windows taskbar at bottom
};

describe("popupPlacement — smart taskbar & viewport-aware positioning", () => {
  it("opens below the cursor when there is comfortable room below", () => {
    const pos = computeSmartPopupPosition({
      anchorX: 500,
      anchorY: 300,
      popupWidth: 440,
      popupHeight: 270,
      workArea: STANDARD_1080P_WORK_AREA,
      scaleFactor: 1,
      preferAbove: false,
    });

    assert.equal(pos.verticalPlacement, "below");
    assert.equal(pos.horizontalAlignment, "start");
    assert.equal(pos.y, 314);
    assert.equal(pos.x, 480);
    assert.ok(pos.y + pos.height <= STANDARD_1080P_WORK_AREA.height - 12);
  });

  it("flips cleanly ABOVE selected text near the Windows taskbar instead of clipping off-screen", () => {
    // Reproduces the exact user screenshot scenario: selection near y=900 above a 48px taskbar
    const pos = computeSmartPopupPosition({
      anchorX: 620,
      anchorY: 900,
      popupWidth: 440,
      popupHeight: 270,
      workArea: STANDARD_1080P_WORK_AREA,
      scaleFactor: 1,
      preferAbove: false,
    });

    assert.equal(pos.verticalPlacement, "above");
    assert.equal(pos.y, 900 - 24 - 270); // 606 — cleanly above the selected line
    assert.ok(pos.y >= 12);
    assert.ok(pos.y + pos.height < 900, "Popup must not cover the selected text line");
    assert.ok(pos.y + pos.height <= STANDARD_1080P_WORK_AREA.height - 12);
  });

  it("right-aligns cleanly near the right screen edge so the popup never clips horizontally", () => {
    const pos = computeSmartPopupPosition({
      anchorX: 1850,
      anchorY: 400,
      popupWidth: 440,
      popupHeight: 270,
      workArea: STANDARD_1080P_WORK_AREA,
      scaleFactor: 1,
      preferAbove: false,
    });

    assert.equal(pos.horizontalAlignment, "end");
    assert.ok(pos.x + pos.width <= STANDARD_1080P_WORK_AREA.width - 12);
    assert.ok(pos.x >= 12);
  });

  it("handles bottom-right corner selection by flipping both ABOVE and LEFT simultaneously", () => {
    const pos = computeSmartPopupPosition({
      anchorX: 1890,
      anchorY: 1010,
      popupWidth: 440,
      popupHeight: 270,
      workArea: STANDARD_1080P_WORK_AREA,
      scaleFactor: 1,
      preferAbove: false,
    });

    assert.equal(pos.verticalPlacement, "above");
    assert.ok(pos.x >= 12);
    assert.ok(pos.x + pos.width <= STANDARD_1080P_WORK_AREA.width - 12);
    assert.ok(pos.y >= 12);
    assert.ok(pos.y + pos.height <= STANDARD_1080P_WORK_AREA.height - 12);
  });

  it("flips popup-icons (preferAbove=true) BELOW the cursor when selecting at the very top edge", () => {
    const pos = computeSmartPopupPosition({
      anchorX: 400,
      anchorY: 18,
      popupWidth: 200,
      popupHeight: 38,
      workArea: STANDARD_1080P_WORK_AREA,
      scaleFactor: 1,
      preferAbove: true,
    });

    assert.equal(pos.verticalPlacement, "below");
    assert.ok(pos.y >= 12);
    assert.ok(pos.y + pos.height <= STANDARD_1080P_WORK_AREA.height - 12);
  });

  it("respects negative-coordinate secondary monitors and HiDPI scaling", () => {
    const leftMonitor: WorkAreaRect = {
      x: -1920,
      y: 0,
      width: 1920,
      height: 1032,
    };

    const pos = computeSmartPopupPosition({
      anchorX: -40,
      anchorY: 940,
      popupWidth: Math.round(440 * 1.5),
      popupHeight: Math.round(270 * 1.5),
      workArea: leftMonitor,
      scaleFactor: 1.5,
      preferAbove: false,
    });

    const margin = Math.round(12 * 1.5);
    assert.equal(pos.verticalPlacement, "above");
    assert.ok(pos.x >= leftMonitor.x + margin);
    assert.ok(pos.x + pos.width <= leftMonitor.x + leftMonitor.width - margin);
    assert.ok(pos.y >= leftMonitor.y + margin);
    assert.ok(pos.y + pos.height <= leftMonitor.y + leftMonitor.height - margin);
  });

  it("clamps safely when a work area is smaller than normal without overflowing", () => {
    const tinyWorkArea: WorkAreaRect = { x: 0, y: 0, width: 500, height: 320 };
    const pos = computeSmartPopupPosition({
      anchorX: 250,
      anchorY: 160,
      popupWidth: 440,
      popupHeight: 280,
      workArea: tinyWorkArea,
      scaleFactor: 1,
      preferAbove: false,
    });

    assert.ok(pos.x >= 12);
    assert.ok(pos.x + pos.width <= tinyWorkArea.width - 12);
    assert.ok(pos.y >= 12);
    assert.ok(pos.y + pos.height <= tinyWorkArea.height - 12);
  });
});

describe("hibiTheme — zero-flash initial theme resolution & canvas color", () => {
  it("resolves exact canvas background hex for all surfaces and custom backgrounds", () => {
    assert.equal(resolveThemeCanvasHex({ ...DEFAULT_HIBI_THEME, surface: "cozy-dark" }), "#13111B");
    assert.equal(resolveThemeCanvasHex({ ...DEFAULT_HIBI_THEME, surface: "oled" }), "#000000");
    assert.equal(resolveThemeCanvasHex({ ...DEFAULT_HIBI_THEME, surface: "graphite" }), "#181A20");
    assert.equal(resolveThemeCanvasHex({ ...DEFAULT_HIBI_THEME, surface: "light" }), "#FAF8FC");
    assert.equal(
      resolveThemeCanvasHex({ ...DEFAULT_HIBI_THEME, surface: "light", customBgHex: "#123456" }),
      "#123456"
    );
  });

  it("prioritizes Rust-injected __HIBI_INITIAL_THEME__ over cached storage and default theme", () => {
    const injected: Partial<HibiThemeConfig> = { surface: "light", accentHue: 346 };
    const cached: Partial<HibiThemeConfig> = { surface: "oled", accentHue: 162 };

    const fromInjected = readInitialHibiTheme({
      injectedTheme: injected,
      cachedJson: JSON.stringify(cached),
    });
    assert.equal(fromInjected.surface, "light");
    assert.equal(fromInjected.accentHue, 346);

    const fromCache = readInitialHibiTheme({
      injectedTheme: undefined,
      cachedJson: JSON.stringify(cached),
    });
    assert.equal(fromCache.surface, "oled");
    assert.equal(fromCache.accentHue, 162);

    const fromFallback = readInitialHibiTheme({
      injectedTheme: undefined,
      cachedJson: "{corrupted",
    });
    assert.equal(fromFallback.surface, DEFAULT_HIBI_THEME.surface);
    assert.ok(HIBI_THEME_CACHE_KEY.length > 0);
  });
});
