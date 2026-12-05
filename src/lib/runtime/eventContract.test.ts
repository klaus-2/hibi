import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  SINGLE_INSTANCE_EVENT_NAME,
  parseHibiDeepLink,
  parseWebLaunchSearch,
} from "@/lib/singleInstance/singleInstanceEngine";
import {
  WEB_HISTORY_STORAGE_KEY,
  emitWebBusEvent,
  listenWebBusEvent,
} from "@/lib/runtime/webEventBus";
import { isChunkLoadError } from "@/lib/runtime/chunkError";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "src");
const TAURI_SRC_DIR = path.join(ROOT, "src-tauri", "src");

function walkFiles(dir: string, exts: readonly string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target") {
        continue;
      }
      results.push(...walkFiles(full, exts));
    } else if (
      exts.some((ext) => entry.name.endsWith(ext)) &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".test.tsx")
    ) {
      results.push(full);
    }
  }
  return results;
}

describe("Runtime IPC event & deep-link protocol contract", () => {
  it("has zero dead/one-sided hibi:// IPC events across src/ and src-tauri/src/", () => {
    const emitted = new Map<string, string[]>();
    const listened = new Map<string, string[]>();
    const syntheticBusHacks: string[] = [];

    const add = (map: Map<string, string[]>, eventName: string, loc: string) => {
      const list = map.get(eventName) ?? [];
      list.push(loc);
      map.set(eventName, list);
    };

    const tsFiles = walkFiles(SRC_DIR, [".ts", ".tsx"]);
    for (const file of tsFiles) {
      const rel = path.relative(ROOT, file).replace(/\\/g, "/");
      const text = fs.readFileSync(file, "utf8");

      // Match emit("hibi://...") / emit<T>("hibi://...")
      for (const m of text.matchAll(/\bemit(?:<[^>]+>)?\(\s*["'](hibi:\/\/[a-z0-9-]+)["']/g)) {
        add(emitted, m[1], rel);
      }

      // Match listen("hibi://...") / listen<T>("hibi://...")
      for (const m of text.matchAll(/\blisten(?:<[^>]+>)?\(\s*["'](hibi:\/\/[a-z0-9-]+)["']/g)) {
        add(listened, m[1], rel);
      }

      // Match SINGLE_INSTANCE_EVENT_NAME usage in listen(...)
      if (/\blisten(?:<[^>]+>)?\(\s*SINGLE_INSTANCE_EVENT_NAME\b/.test(text)) {
        add(listened, SINGLE_INSTANCE_EVENT_NAME, rel);
      }

      // Guard against brittle synthetic hibi:bus:hibi:// CustomEvent dispatches
      if (/hibi:bus:hibi:\/\//.test(text)) {
        syntheticBusHacks.push(rel);
      }
    }

    const rsFiles = walkFiles(TAURI_SRC_DIR, [".rs"]);
    for (const file of rsFiles) {
      const rel = path.relative(ROOT, file).replace(/\\/g, "/");
      const text = fs.readFileSync(file, "utf8");

      for (const m of text.matchAll(/\.emit\(\s*"(hibi:\/\/[a-z0-9-]+)"/g)) {
        add(emitted, m[1], rel);
      }

      if (/\.emit\(\s*SINGLE_INSTANCE_EVENT_NAME\b/.test(text)) {
        add(emitted, SINGLE_INSTANCE_EVENT_NAME, rel);
      }
    }

    assert.deepEqual(
      syntheticBusHacks,
      [],
      `Synthetic hibi:bus:hibi:// CustomEvents must not exist: ${syntheticBusHacks.join(", ")}`
    );

    // Every emitted event must have at least one active listener
    const emittedWithoutListener: string[] = [];
    for (const [ev, locs] of emitted.entries()) {
      if (!listened.has(ev)) {
        emittedWithoutListener.push(`${ev} (emitted in ${locs.join(", ")})`);
      }
    }
    assert.deepEqual(
      emittedWithoutListener,
      [],
      `Dead emitted hibi:// events with 0 listeners:\n  ${emittedWithoutListener.join("\n  ")}`
    );

    // Every listened event must have at least one active emitter
    const listenedWithoutEmitter: string[] = [];
    for (const [ev, locs] of listened.entries()) {
      if (!emitted.has(ev)) {
        listenedWithoutEmitter.push(`${ev} (listened in ${locs.join(", ")})`);
      }
    }
    assert.deepEqual(
      listenedWithoutEmitter,
      [],
      `Orphan hibi:// listeners with 0 emitters:\n  ${listenedWithoutEmitter.join("\n  ")}`
    );

    // Explicitly verify formerly dead/orphan events are properly resolved
    assert.ok(emitted.has("hibi://locale-updated") && listened.has("hibi://locale-updated"));
    assert.ok(emitted.has("hibi://flyout-shown") && listened.has("hibi://flyout-shown"));
    assert.equal(emitted.has("hibi://popup-translate"), false);
    assert.equal(emitted.has("hibi://native-menu-action"), false);
    assert.equal(listened.has("hibi://open-ocr-workspace"), false);
    assert.equal(listened.has("hibi://open-floating-popup"), false);
  });

  it("handles hibi://dictionary and hibi://settings as deep-link protocol URLs via singleInstanceEngine", () => {
    const dictParsed = parseHibiDeepLink("hibi://dictionary?q=serendipity&mode=offline");
    assert.ok(dictParsed);
    assert.equal(dictParsed.hasActionableIntent, true);
    assert.deepEqual(dictParsed.intent, {
      kind: "dictionary",
      word: "serendipity",
      mode: "offline",
    });

    const settingsParsed = parseHibiDeepLink("hibi://settings?tab=network");
    assert.ok(settingsParsed);
    assert.equal(settingsParsed.hasActionableIntent, true);
    assert.deepEqual(settingsParsed.intent, {
      kind: "navigate",
      tab: "settings",
      settingsPage: 6,
    });

    assert.deepEqual(
      parseWebLaunchSearch("", "#hibi://dictionary?q=colour"),
      ["hibi://dictionary?q=colour"]
    );
    assert.deepEqual(
      parseWebLaunchSearch("", "#hibi://settings?tab=network"),
      ["hibi://settings?tab=network"]
    );
  });

  it("delivers and unsubscribes web runtime events cleanly via shared webEventBus", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const target = new EventTarget();
    (globalThis as { window?: unknown }).window = target;
    try {
      const received: Array<{ count: number }> = [];
      const unlisten = listenWebBusEvent<{ count: number }>("hibi://history-updated", (payload) => {
        received.push(payload);
      });
      emitWebBusEvent("hibi://history-updated", { count: 1 });
      emitWebBusEvent("hibi://options-updated", { count: 99 });
      unlisten();
      emitWebBusEvent("hibi://history-updated", { count: 2 });
      assert.deepEqual(received, [{ count: 1 }]);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it("detects lazy chunk load errors and wires RootErrorBoundary + web history storage key", () => {
    assert.equal(isChunkLoadError(new Error("Failed to fetch dynamically imported module: /assets/MainWindow.js")), true);
    const chunkErr = new Error("Loading chunk 42 failed");
    chunkErr.name = "ChunkLoadError";
    assert.equal(isChunkLoadError(chunkErr), true);
    assert.equal(isChunkLoadError(new Error("Unexpected null reference")), false);

    const mainSrc = fs.readFileSync(path.join(SRC_DIR, "main.tsx"), "utf8");
    assert.ok(mainSrc.includes("RootErrorBoundary"), "src/main.tsx must wrap lazy windows with RootErrorBoundary");

    const historySrc = fs.readFileSync(path.join(SRC_DIR, "views", "HistoryView.tsx"), "utf8");
    assert.equal(WEB_HISTORY_STORAGE_KEY, "hibi:web:history:v1");
    assert.ok(historySrc.includes("WEB_HISTORY_STORAGE_KEY"), "HistoryView must subscribe to WEB_HISTORY_STORAGE_KEY");
    assert.equal(historySrc.includes('"hibi.history.v1"'), false, "HistoryView must not listen to stale hibi.history.v1 key");
  });
});
