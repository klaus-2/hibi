import test from "node:test";
import assert from "node:assert/strict";
import {
  BUILT_IN_LAYOUT_PROFILES,
  DEFAULT_LAYOUT_CONFIG,
  SERVICE_SELECTOR_STYLE_META,
  configsEqual,
  createCustomProfileId,
  findMatchingProfileId,
  getSplitGridStyle,
  parseProfilesImport,
  sanitizeLayoutConfig,
  serializeProfilesExport,
} from "./layoutPresets";

test("Ships 6 distinct built-in layout presets covering Swing, Zen, Compact, Pro, and Clean Topbar", () => {
  assert.equal(BUILT_IN_LAYOUT_PROFILES.length, 6);
  const ids = new Set(BUILT_IN_LAYOUT_PROFILES.map((p) => p.id));
  assert.equal(ids.size, 6);

  const swing = BUILT_IN_LAYOUT_PROFILES.find((p) => p.id === "swing-classic");
  assert.ok(swing);
  assert.equal(swing.config.orientation, "stacked");
  assert.equal(swing.config.serviceSelectorStyle, "swing-tabs");
  assert.equal(swing.config.statusBarVisible, true);

  const zen = BUILT_IN_LAYOUT_PROFILES.find((p) => p.id === "zen-focus");
  assert.ok(zen);
  assert.equal(zen.config.toolbarVisible, false);
  assert.equal(zen.config.statusBarVisible, false);
  assert.equal(zen.config.serviceSelectorVisible, false);
});

test("Covers all 5 service selector styles cleanly", () => {
  assert.deepEqual(
    SERVICE_SELECTOR_STYLE_META.map((s) => s.id),
    ["dock", "swing-tabs", "segmented", "icons-only", "dropdown"]
  );
});

test("sanitizeLayoutConfig safely normalizes invalid/partial inputs to valid defaults", () => {
  const sanitized = sanitizeLayoutConfig({
    orientation: "diagonal-invalid",
    splitRatio: "99-1",
    toolbarVisible: false,
    serviceSelectorStyle: "swing-tabs",
    sidebarMode: "unknown",
  });

  assert.equal(sanitized.orientation, DEFAULT_LAYOUT_CONFIG.orientation);
  assert.equal(sanitized.splitRatio, DEFAULT_LAYOUT_CONFIG.splitRatio);
  assert.equal(sanitized.toolbarVisible, false);
  assert.equal(sanitized.serviceSelectorStyle, "swing-tabs");
  assert.equal(sanitized.sidebarMode, DEFAULT_LAYOUT_CONFIG.sidebarMode);
});

test("configsEqual and findMatchingProfileId accurately detect presets vs custom tweaks", () => {
  assert.equal(
    findMatchingProfileId(DEFAULT_LAYOUT_CONFIG, BUILT_IN_LAYOUT_PROFILES),
    "studio-split"
  );

  const customCfg = {
    ...DEFAULT_LAYOUT_CONFIG,
    statusBarVisible: false,
    serviceSelectorStyle: "segmented" as const,
  };
  assert.equal(configsEqual(DEFAULT_LAYOUT_CONFIG, customCfg), false);
  assert.equal(findMatchingProfileId(customCfg, BUILT_IN_LAYOUT_PROFILES), null);
});

test("getSplitGridStyle calculates exact CSS grid tracks for orientations and ratios", () => {
  assert.deepEqual(getSplitGridStyle("side-by-side", "60-40"), {
    gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)",
    gridTemplateRows: "minmax(0, 1fr)",
  });
  assert.deepEqual(getSplitGridStyle("stacked", "40-60"), {
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 2fr) minmax(0, 3fr)",
  });
});

test("serializeProfilesExport & parseProfilesImport round-trip custom profiles and reject invalid JSON", () => {
  const custom = {
    id: createCustomProfileId("Meu Swing Pro"),
    name: "Meu Swing Pro",
    description: "Perfil customizado",
    isBuiltIn: false,
    config: {
      ...DEFAULT_LAYOUT_CONFIG,
      orientation: "stacked" as const,
      serviceSelectorStyle: "swing-tabs" as const,
    },
    updatedAt: 1700000000000,
  };

  const json = serializeProfilesExport([custom], custom.id, custom.config);
  const imported = parseProfilesImport(json);

  assert.equal(imported.customProfiles.length, 1);
  assert.equal(imported.customProfiles[0]?.name, "Meu Swing Pro");
  assert.equal(imported.customProfiles[0]?.config.serviceSelectorStyle, "swing-tabs");
  assert.equal(imported.activeConfig?.orientation, "stacked");

  assert.throws(() => parseProfilesImport("{broken"), /JSON de perfis inválido/);
});
