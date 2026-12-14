import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  BOOTSTRAP_CACHE_TTL_MS,
  POOLED_SECONDARY_WINDOW_LABELS,
  createObjectUrlController,
  getPrewarmWindowSchedule,
  getWindowHydrationProfile,
  normalizeBinaryImageBytes,
  normalizeCapturedScreenMeta,
  parseBootstrapCacheSnapshot,
  serializeBootstrapCacheSnapshot,
  shouldHideWindowOnClose,
} from "@/lib/runtime/windowPerformance";
import type { BootstrapPayload } from "@/types/hibi";

function makeMinimalBootstrap(): BootstrapPayload {
  return {
    options: {} as BootstrapPayload["options"],
    theme: {
      name: "Default",
      colors: {},
    } as unknown as BootstrapPayload["theme"],
    available_themes: ["Default"],
    locale: {
      name: "English",
      strings: {},
      windows: {},
    } as unknown as BootstrapPayload["locale"],
    available_locales: ["English"],
    languages: [{ id: 1, name: "Auto", code: "auto" }] as unknown as BootstrapPayload["languages"],
    keyboard_layouts: {},
    ocr_languages: { 1: "eng" },
    ui_icons: { 1: "data:image/png;base64,AA==" },
    services: [],
    history_plugins: [],
    license_text: "MIT",
    data_dir: "/tmp/hibi",
    secret_storage: {
      backend: "memory",
      available: true,
      migratedKeys: 0,
    } as unknown as BootstrapPayload["secret_storage"],
  };
}

describe("windowPerformance policies & lifecycle helpers", () => {
  it("pools all secondary windows via hide-on-close while excluding main", () => {
    for (const label of POOLED_SECONDARY_WINDOW_LABELS) {
      assert.equal(shouldHideWindowOnClose(label), true, `expected ${label} to be pooled`);
    }
    assert.equal(shouldHideWindowOnClose("main"), false);
    assert.equal(shouldHideWindowOnClose(""), false);
    assert.equal(shouldHideWindowOnClose("unknown-window"), false);
  });

  it("assigns minimal/compact/dialog/full hydration profiles to avoid redundant startup IPC", () => {
    const capture = getWindowHydrationProfile("screen-capture");
    assert.equal(capture.tier, "minimal");
    assert.equal(capture.hydrateFromCacheFirst, true);
    assert.equal(capture.runHealthCheck, false);
    assert.equal(capture.runUpdateStatusCheck, false);
    assert.equal(capture.runSingleInstance, false);

    const popup = getWindowHydrationProfile("popup");
    assert.equal(popup.tier, "compact");
    assert.equal(popup.runHealthCheck, false);
    assert.equal(popup.runUpdateStatusCheck, false);

    const about = getWindowHydrationProfile("about");
    assert.equal(about.tier, "dialog");
    assert.equal(about.runHealthCheck, false);
    assert.equal(about.runUpdateStatusCheck, true);

    const options = getWindowHydrationProfile("options");
    assert.equal(options.tier, "dialog");
    assert.equal(options.runHealthCheck, true);
    assert.equal(options.runUpdateStatusCheck, true);

    const dict = getWindowHydrationProfile("dictionary");
    assert.equal(dict.tier, "dialog");
    assert.equal(dict.runHealthCheck, false);
    assert.equal(dict.runUpdateStatusCheck, false);

    const main = getWindowHydrationProfile("main");
    assert.equal(main.tier, "full");
    assert.equal(main.runHealthCheck, true);
    assert.equal(main.runSingleInstance, true);
    assert.equal(main.deferBackgroundChecks, true);
  });

  it("serializes and parses bootstrap cache snapshots with TTL & corruption guards", () => {
    const now = 1_700_000_000_000;
    const payload = makeMinimalBootstrap();
    const raw = serializeBootstrapCacheSnapshot(payload, now);
    assert.ok(raw, "expected serialized cache snapshot");

    const hydrated = parseBootstrapCacheSnapshot(raw, now + 5_000);
    assert.ok(hydrated);
    assert.equal(hydrated.data_dir, "/tmp/hibi");

    // Expired TTL is rejected
    assert.equal(
      parseBootstrapCacheSnapshot(raw, now + BOOTSTRAP_CACHE_TTL_MS + 1),
      null
    );

    // Corrupted / wrong schema JSON is rejected safely
    assert.equal(parseBootstrapCacheSnapshot("{bad json", now), null);
    assert.equal(parseBootstrapCacheSnapshot('{"v":2,"savedAt":1,"payload":{}}', now), null);
    assert.equal(parseBootstrapCacheSnapshot(null, now), null);

    // Partial payload missing required BootstrapPayload fields is rejected
    const incomplete = JSON.stringify({
      v: 1,
      savedAt: now,
      payload: { options: {}, languages: [], services: [] },
    });
    assert.equal(parseBootstrapCacheSnapshot(incomplete, now), null);

    // Payload with malformed language entry is rejected
    const badLang = JSON.stringify({
      v: 1,
      savedAt: now,
      payload: {
        ...payload,
        languages: [{ id: "bad", name: "Auto", code: "auto" }],
      },
    });
    assert.equal(parseBootstrapCacheSnapshot(badLang, now), null);
  });

  it("narrows binary screenshot metadata and byte arrays safely", () => {
    const validMeta = normalizeCapturedScreenMeta({
      seq: 4,
      x: -1920,
      y: 0,
      width: 3840,
      height: 1080,
      mime: "image/jpeg",
    });
    assert.deepEqual(validMeta, {
      seq: 4,
      x: -1920,
      y: 0,
      width: 3840,
      height: 1080,
      mime: "image/jpeg",
    });
    assert.equal(normalizeCapturedScreenMeta({ width: 0, height: 1080 }), null);
    assert.equal(normalizeCapturedScreenMeta(null), null);

    const fromArrayBuffer = normalizeBinaryImageBytes(new Uint8Array([0xff, 0xd8, 0xff]).buffer);
    assert.ok(fromArrayBuffer instanceof Uint8Array);
    assert.equal(fromArrayBuffer.byteLength, 3);
    const fromValidArray = normalizeBinaryImageBytes([0, 128, 255]);
    assert.deepEqual(fromValidArray ? Array.from(fromValidArray) : null, [0, 128, 255]);
    assert.equal(normalizeBinaryImageBytes([1, "x"]), null);
    assert.equal(normalizeBinaryImageBytes([1, -1]), null);
    assert.equal(normalizeBinaryImageBytes([1, 256]), null);
    assert.equal(normalizeBinaryImageBytes([1, 1.5]), null);
    assert.equal(normalizeBinaryImageBytes([]), null);
    assert.equal(normalizeBinaryImageBytes(new Uint8Array(0)), null);
    assert.equal(normalizeBinaryImageBytes("not-bytes"), null);
  });

  it("revokes previous ObjectURLs whenever a new capture replaces or clears the frame", () => {
    const created: string[] = [];
    const revoked: string[] = [];
    let counter = 0;
    const ctrl = createObjectUrlController(
      () => {
        const u = `blob:hibi-${++counter}`;
        created.push(u);
        return u;
      },
      (u) => {
        revoked.push(u);
      }
    );

    const first = ctrl.replaceFromBytes(new Uint8Array([1, 2, 3]), "image/jpeg");
    assert.equal(first, "blob:hibi-1");
    assert.equal(ctrl.current(), "blob:hibi-1");
    assert.deepEqual(revoked, []);

    const second = ctrl.replaceFromBytes(new Uint8Array([4, 5, 6]), "image/jpeg");
    assert.equal(second, "blob:hibi-2");
    assert.deepEqual(revoked, ["blob:hibi-1"]);

    ctrl.clear();
    assert.equal(ctrl.current(), null);
    assert.deepEqual(revoked, ["blob:hibi-1", "blob:hibi-2"]);
  });

  it("schedules non-blocking idle prewarm starting with screen-capture", () => {
    const schedule = getPrewarmWindowSchedule();
    assert.ok(schedule.length >= 2);
    assert.equal(schedule[0].label, "screen-capture");
    assert.ok(schedule[0].delayMs >= 500);
    assert.ok(schedule[1].delayMs > schedule[0].delayMs);
  });

  it("stays synchronized with Rust pooled window labels in src-tauri/src/lib.rs", () => {
    const rustLibPath = path.join(process.cwd(), "src-tauri", "src", "lib.rs");
    const rustSource = fs.readFileSync(rustLibPath, "utf8");
    const arm = /fn is_pooled_secondary_window\(label: &str\) -> bool \{\s*matches!\(\s*label,\s*([\s\S]*?)\s*\)\s*\}/.exec(
      rustSource
    );
    assert.ok(arm, "Rust must keep is_pooled_secondary_window with a literal label list");
    const rustLabels = [...arm[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(
      [...POOLED_SECONDARY_WINDOW_LABELS].sort(),
      rustLabels,
      "the pooled window labels must match the Rust is_pooled_secondary_window list exactly"
    );
  });

  it("never statically imports @/lib/webRuntime or redundant headless UI kits (@base-ui, @ark-ui) in production src/", () => {
    const srcRoot = path.join(process.cwd(), "src");
    const staticWebRuntimeImporters: string[] = [];
    const redundantUiKitImporters: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (
          !(entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) ||
          entry.name.endsWith(".test.ts") ||
          entry.name.endsWith(".test.tsx")
        ) {
          continue;
        }
        const rel = path.relative(process.cwd(), full).replace(/\\/g, "/");
        const text = fs.readFileSync(full, "utf8");
        if (/^\s*import\s+(?!type\b)[\s\S]*?from\s+["']@\/lib\/webRuntime["']/m.test(text)) {
          staticWebRuntimeImporters.push(rel);
        }
        if (/from\s+["']@(?:base-ui|ark-ui)\//.test(text)) {
          redundantUiKitImporters.push(rel);
        }
      }
    };
    walk(srcRoot);

    assert.deepEqual(
      staticWebRuntimeImporters,
      [],
      `Production files must not statically import @/lib/webRuntime (breaks Tauri desktop startup chunk isolation): ${staticWebRuntimeImporters.join(", ")}`
    );
    assert.deepEqual(
      redundantUiKitImporters,
      [],
      `Production files must use consolidated radix-ui instead of @base-ui/@ark-ui: ${redundantUiKitImporters.join(", ")}`
    );

    const tauriBridgeSrc = fs.readFileSync(path.join(srcRoot, "lib", "tauri.ts"), "utf8");
    assert.match(
      tauriBridgeSrc,
      /import\(["']@\/lib\/webRuntime["']\)/,
      "src/lib/tauri.ts must dynamically import @/lib/webRuntime on demand"
    );
  });

  it("keeps vendor-motion out of startup entry views and code-splits heavy SettingsView sub-panels", () => {
    const srcRoot = path.join(process.cwd(), "src");
    const startupEntryFiles = [
      path.join(srcRoot, "windows", "MainWindow.tsx"),
      path.join(srcRoot, "views", "TranslateView.tsx"),
      path.join(srcRoot, "components", "mascot", "HibiCompanion.tsx"),
    ];

    for (const filePath of startupEntryFiles) {
      const source = fs.readFileSync(filePath, "utf8");
      const rel = path.relative(process.cwd(), filePath).replace(/\\/g, "/");
      assert.doesNotMatch(
        source,
        /^\s*import\s+(?!type\b)[\s\S]*?from\s+["']motion\/react["']/m,
        `${rel} must not statically import motion/react (keeps 489 KB vendor-motion out of critical startup path)`
      );
      assert.doesNotMatch(
        source,
        /^\s*import\s+(?!type\b)[\s\S]*?from\s+["'](?:\.\/|@\/components\/mascot\/)(?:HibiTranslateMotion|SidebarPeekMotion)["']/m,
        `${rel} must use LazyMascotMotion instead of eagerly importing motion mascot components`
      );
    }

    const settingsSrc = fs.readFileSync(path.join(srcRoot, "views", "SettingsView.tsx"), "utf8");
    for (const lazyPanel of [
      "@/components/services/ServicesManagerPanel",
      "@/components/i18n/LanguageEditorPanel",
      "@/components/settings/GlossaryPanel",
      "@/components/updates/UpdateSettingsSection",
      "@/components/ocr/OfflineOcrModelsCard",
    ]) {
      assert.doesNotMatch(
        settingsSrc,
        new RegExp(`^\\s*import\\s+\\{[^}]+\\}\\s+from\\s+["']${lazyPanel.replace(/\//g, "\\/")}["']`, "m"),
        `SettingsView must not statically import ${lazyPanel}`
      );
      assert.ok(
        settingsSrc.includes(`import("${lazyPanel}")`),
        `SettingsView must dynamically lazy-load ${lazyPanel}`
      );
    }
  });

  it("eliminates remotion/@remotion/player from dependencies and production src/, and lazy-loads pdf-lib/pdfFormat on demand", () => {
    const repoRoot = process.cwd();
    const pkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    for (const forbidden of ["remotion", "@remotion/player"]) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(pkg.dependencies ?? {}, forbidden),
        false,
        `package.json dependencies must not include heavy ${forbidden}`
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(pkg.devDependencies ?? {}, forbidden),
        false,
        `package.json devDependencies must not include ${forbidden}`
      );
    }

    const srcRoot = path.join(repoRoot, "src");
    const remotionImporters: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (
          !(entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) ||
          entry.name.endsWith(".test.ts") ||
          entry.name.endsWith(".test.tsx")
        ) {
          continue;
        }
        const rel = path.relative(repoRoot, full).replace(/\\/g, "/");
        const text = fs.readFileSync(full, "utf8");
        if (/from\s+["'](?:@remotion\/|remotion["'])|import\(["'](?:@remotion\/|remotion["'])/.test(text)) {
          remotionImporters.push(rel);
        }
      }
    };
    walk(srcRoot);
    assert.deepEqual(
      remotionImporters,
      [],
      `Production src/ must not import remotion or @remotion/player: ${remotionImporters.join(", ")}`
    );

    // Ensure documentService, DocumentsView, and PdfPageNavigator never statically pull pdf-lib or pdfFormat
    const coldStartDocFiles = [
      path.join(srcRoot, "lib", "documents", "documentService.ts"),
      path.join(srcRoot, "views", "DocumentsView.tsx"),
      path.join(srcRoot, "components", "documents", "PdfPageNavigator.tsx"),
    ];
    for (const filePath of coldStartDocFiles) {
      const src = fs.readFileSync(filePath, "utf8");
      const rel = path.relative(repoRoot, filePath).replace(/\\/g, "/");
      assert.doesNotMatch(
        src,
        /^\s*import\s+(?!type\b)[\s\S]*?from\s+["'](?:pdf-lib|@pdf-lib\/fontkit|pdfjs-dist|@\/lib\/documents\/pdfFormat)["']/m,
        `${rel} must not statically import pdf-lib/pdfFormat (breaks non-PDF cold start)`
      );
    }

    const docServiceSrc = fs.readFileSync(
      path.join(srcRoot, "lib", "documents", "documentService.ts"),
      "utf8"
    );
    assert.match(
      docServiceSrc,
      /import\(["']pdf-lib["']\)/,
      "documentService.ts must dynamically import('pdf-lib') only inside PDF sample creation"
    );
    assert.match(
      docServiceSrc,
      /import\(["']@\/lib\/documents\/pdfFormat["']\)/,
      "documentService.ts must dynamically import('@/lib/documents/pdfFormat') only inside PDF parse/export"
    );
  });
});
