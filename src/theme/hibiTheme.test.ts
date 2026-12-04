import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ACCENT_PRESETS,
  SURFACE_PRESETS,
  computeHibiPalette,
  normalizeSurface,
  resolveThemeCanvasHex,
} from "@/theme/hibiTheme";
import { contrastRatio } from "@/lib/utils";
import { DEFAULT_HIBI_THEME, type SurfaceMode } from "@/types/hibi";

function hexLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

const DARK_SURFACES: SurfaceMode[] = ["cozy-dark", "oled", "graphite"];

describe("hibiTheme — dark surface palettes, elevation & WCAG contrast", () => {
  it("uses graphite (#181A20) as the default and fallback surface instead of cozy-dark", () => {
    assert.equal(DEFAULT_HIBI_THEME.surface, "graphite");
    assert.equal(normalizeSurface(undefined), "graphite");
    assert.equal(normalizeSurface("unknown-legacy-surface"), "graphite");
    assert.equal(normalizeSurface("cozy-dark"), "cozy-dark");
    assert.equal(resolveThemeCanvasHex(DEFAULT_HIBI_THEME), "#181A20");
  });

  it("keeps computeHibiPalette bgHex, resolveThemeCanvasHex, and SURFACE_PRESETS previewBg in exact sync", () => {
    for (const preset of SURFACE_PRESETS) {
      const theme = { ...DEFAULT_HIBI_THEME, surface: preset.id };
      const pal = computeHibiPalette(theme);
      assert.equal(
        pal.bgHex.toUpperCase(),
        resolveThemeCanvasHex(theme).toUpperCase(),
        `${preset.id} bgHex should match resolveThemeCanvasHex`
      );
      assert.equal(
        pal.bgHex.toUpperCase(),
        preset.previewBg.toUpperCase(),
        `${preset.id} bgHex should match SURFACE_PRESETS previewBg`
      );
      assert.equal(
        pal.surfaceHex.toUpperCase(),
        preset.previewCard.toUpperCase(),
        `${preset.id} surfaceHex should match SURFACE_PRESETS previewCard`
      );
    }
  });

  it("maintains strict monotonic elevation and distinct visual identities across dark themes", () => {
    const bySurface = new Map(
      DARK_SURFACES.map((surface) => [
        surface,
        computeHibiPalette({ ...DEFAULT_HIBI_THEME, surface }),
      ])
    );

    for (const surface of DARK_SURFACES) {
      const pal = bySurface.get(surface);
      assert.ok(pal, `missing palette for ${surface}`);
      const bgLum = hexLuminance(pal.bgHex);
      const cardLum = hexLuminance(pal.surfaceHex);
      const elevLum = hexLuminance(pal.elevatedHex);

      assert.ok(
        bgLum < cardLum && cardLum < elevLum,
        `${surface} must elevate monotonically: bg(${pal.bgHex}) < surface(${pal.surfaceHex}) < elevated(${pal.elevatedHex})`
      );
    }

    const oled = bySurface.get("oled");
    const cozy = bySurface.get("cozy-dark");
    const graphite = bySurface.get("graphite");
    assert.ok(oled && cozy && graphite);

    assert.equal(oled.bgHex, "#000000");
    assert.ok(
      hexLuminance(oled.bgHex) < hexLuminance(cozy.bgHex) &&
        hexLuminance(cozy.bgHex) < hexLuminance(graphite.bgHex),
      "dark surfaces should progress cleanly from OLED (#000000) -> Cozy Dark -> Graphite"
    );

    // Graphite must stay neutral slate regardless of accent hue
    const graphiteLavender = computeHibiPalette({
      ...DEFAULT_HIBI_THEME,
      surface: "graphite",
      accentHue: 268,
    });
    const graphiteYuzu = computeHibiPalette({
      ...DEFAULT_HIBI_THEME,
      surface: "graphite",
      accentHue: 52,
    });
    assert.equal(graphiteLavender.bgHex, graphiteYuzu.bgHex);
    assert.equal(graphiteLavender.surfaceHex, graphiteYuzu.surfaceHex);
  });

  it("enforces AA/AAA text, accent, and deep selection pill contrast across all dark surfaces and accent presets", () => {
    for (const surface of DARK_SURFACES) {
      for (const accent of ACCENT_PRESETS) {
        const pal = computeHibiPalette({
          ...DEFAULT_HIBI_THEME,
          surface,
          accentHue: accent.hue,
          accentChroma: accent.chroma,
        });

        const tag = `${surface}/${accent.id}`;
        assert.ok(contrastRatio(pal.textHex, pal.bgHex) >= 10, `${tag} primary text on bg >= 10:1`);
        assert.ok(
          contrastRatio(pal.textHex, pal.surfaceHex) >= 10,
          `${tag} primary text on surface >= 10:1`
        );
        assert.ok(
          contrastRatio(pal.textMuted, pal.bgHex) >= 5,
          `${tag} muted text on bg >= 5:1`
        );
        assert.ok(
          contrastRatio(pal.textMuted, pal.surfaceHex) >= 4.5,
          `${tag} muted text on surface >= 4.5:1`
        );
        assert.ok(
          contrastRatio(pal.accentFgHex, pal.accentHex) >= 4.5,
          `${tag} CTA foreground on accent >= 4.5:1`
        );
        assert.ok(
          contrastRatio(pal.accentTextHex, pal.surfaceHex) >= 4.5,
          `${tag} accentText on surface >= 4.5:1`
        );
        assert.ok(
          contrastRatio(pal.accentTextHex, pal.accentPillBg) >= 4.5,
          `${tag} accentText on active pill >= 4.5:1`
        );
        assert.ok(
          contrastRatio(pal.textHex, pal.accentPillBg) >= 8,
          `${tag} primary text on active pill >= 8:1 (prevents washed-out bright selection slabs)`
        );
        assert.ok(
          contrastRatio(pal.textMuted, pal.accentPillBg) >= 4,
          `${tag} muted text inside selected cards >= 4:1`
        );
        assert.notEqual(
          pal.accentBtnTop,
          pal.accentBtnBottom,
          `${tag} primary CTA should carry subtle vertical sheen`
        );
      }
    }
  });
});
