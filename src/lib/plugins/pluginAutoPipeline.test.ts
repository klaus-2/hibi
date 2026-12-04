import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  INTERNAL_OCR_SOURCE_KIND_KEY,
  INTERNAL_SKIP_OCR_HOOKS_KEY,
  INTERNAL_SKIP_TTS_HOOKS_KEY,
  INTERNAL_TTS_SLOT_KEY,
  applyOcrHooksToStructuredResult,
  applyOcrHooksToText,
  applyTtsHooksToVoiceParams,
  interceptOcrInvokeResult,
  interceptTtsInvokeArgs,
  registerPluginPipelineHostBridge,
  stripInternalPluginIpcArgs,
} from "./pluginAutoPipeline";
import type { PluginPipelineRunMetric } from "./pluginManager";
import { computeIntegrityDigest } from "./pluginCrypto";
import {
  HIBI_PLUGIN_MANIFEST_SCHEMA,
  type InstalledPluginRecord,
  type PluginHookName,
  type PluginPermission,
  type PluginTrustTier,
} from "./pluginTypes";
import type { OcrStructuredResult } from "../ocrWorkspace";

async function makePlugin(opts: {
  id: string;
  hooks: PluginHookName[];
  permissions: PluginPermission[];
  code: string;
  enabled?: boolean;
  trustTier?: PluginTrustTier;
  settings?: Record<string, string | number | boolean>;
}): Promise<InstalledPluginRecord> {
  const now = "2026-11-01T00:00:00.000Z";
  const integrity = await computeIntegrityDigest(opts.code);
  const tier: PluginTrustTier = opts.trustTier ?? "verified";
  return {
    id: opts.id,
    manifest: {
      manifestVersion: HIBI_PLUGIN_MANIFEST_SCHEMA,
      id: opts.id,
      name: opts.id,
      version: "1.0.0",
      apiVersion: "^1.2.0",
      description: "Test plugin",
      author: { name: "Hibi QA" },
      license: "MIT",
      category: "accessibility",
      tags: ["test"],
      engines: { hibi: ">=1.0.0 <2.0.0" },
      permissions: opts.permissions,
      contributes: {
        hooks: opts.hooks,
      },
      integrity,
    },
    code: opts.code,
    trustTier: tier,
    source: tier === "sideloaded" ? "sideload-editor" : "official-store",
    enabled: opts.enabled ?? true,
    grantedPermissions: opts.permissions,
    settings: opts.settings ?? {},
    installedAt: now,
    updatedAt: now,
    lastVerification: {
      integrityValid: true,
      computedSha256: integrity,
      declaredSha256: integrity,
      signaturePresent: tier === "verified",
      signatureValid: tier === "verified",
      keyId: tier === "verified" ? "hibi-official-v1" : null,
      trustTier: tier,
      summary: "ok",
    },
  };
}

const SAMPLE_OCR_STRUCTURED: OcrStructuredResult = {
  text: "hel-\nlo  world",
  lines: [
    {
      id: "line-0",
      lineIndex: 0,
      text: "hel-",
      bbox: { x: 0.05, y: 0.1, w: 0.4, h: 0.1 },
      confidence: 0.96,
      words: [],
      textStart: 0,
      textEnd: 4,
    },
    {
      id: "line-1",
      lineIndex: 1,
      text: "lo  world",
      bbox: { x: 0.05, y: 0.25, w: 0.5, h: 0.1 },
      confidence: 0.94,
      words: [],
      textStart: 5,
      textEnd: 14,
    },
  ],
  imageWidth: 800,
  imageHeight: 400,
  engineKind: "winrt",
  providerId: "windows-ocr",
  providerLabel: "Windows OCR",
  languageCode: "en-US",
  elapsedMs: 12,
};

test("stripInternalPluginIpcArgs strips internal pipeline metadata without mutating input", () => {
  const input: Record<string, unknown> = {
    text: "Hello API",
    langId: 1,
    [INTERNAL_TTS_SLOT_KEY]: "source",
    [INTERNAL_SKIP_TTS_HOOKS_KEY]: false,
    [INTERNAL_OCR_SOURCE_KIND_KEY]: "screen",
    [INTERNAL_SKIP_OCR_HOOKS_KEY]: false,
  };
  const cleaned = stripInternalPluginIpcArgs(input);
  assert.ok(cleaned);
  assert.equal(cleaned.text, "Hello API");
  assert.equal(cleaned.langId, 1);
  assert.equal(INTERNAL_TTS_SLOT_KEY in cleaned, false);
  assert.equal(INTERNAL_SKIP_TTS_HOOKS_KEY in cleaned, false);
  assert.equal(INTERNAL_OCR_SOURCE_KIND_KEY in cleaned, false);
  assert.equal(INTERNAL_SKIP_OCR_HOOKS_KEY in cleaned, false);
  assert.equal(input[INTERNAL_TTS_SLOT_KEY], "source");
});

test("interceptTtsInvokeArgs runs onTTS automatically for listen_tts, clamps ttsOverrides, resolves langCode, and emits telemetry + toast", async () => {
  const ttsPlugin = await makePlugin({
    id: "test.tts.pronouncer",
    hooks: ["tts"],
    permissions: ["text.read", "tts.preprocess", "ui.toast"],
    code: `
      module.exports.onTTS = async function onTTS(ctx, hibi) {
        await hibi.ui.notify("TTS Adjusted", (ctx.tts && ctx.tts.langCode) + ":" + (ctx.tts && ctx.tts.slot));
        return {
          outputText: String(ctx.text || "").replace(/API/g, "A P I") + " [" + (ctx.tts && ctx.tts.langCode || "none") + "]",
          ttsOverrides: { rate: 9.9, pitch: 0.1, volume: 0.85 }
        };
      };
    `,
  });

  const metrics: PluginPipelineRunMetric[] = [];
  const toasts: Array<{ title: string; detail?: string }> = [];

  const result = await interceptTtsInvokeArgs(
    "listen_tts",
    {
      text: "Call the API now",
      langId: 42,
      voiceId: "edge-en",
      [INTERNAL_TTS_SLOT_KEY]: "translation",
    },
    {
      plugins: [ttsPlugin],
      resolveLangCodeById: (id) => (id === 42 ? "en-US" : undefined),
      onPluginRunMetrics: (runs) => metrics.push(...runs),
      onToast: (title, detail) => toasts.push({ title, detail }),
    }
  );

  assert.ok(result);
  assert.equal(result.text, "Call the A P I now [en-US]");
  assert.equal(result.rate, 2.0);
  assert.equal(result.pitch, 0.5);
  assert.equal(result.volume, 0.85);
  assert.equal(INTERNAL_TTS_SLOT_KEY in result, false);
  assert.equal(metrics.length, 1);
  assert.equal(metrics[0].id, "test.tts.pronouncer");
  assert.equal(metrics[0].ok, true);
  assert.deepEqual(toasts, [{ title: "TTS Adjusted", detail: "en-US:translation" }]);
});

test("interceptTtsInvokeArgs supports speak_native_voice in both nested { request } and flat shapes", async () => {
  const ttsPlugin = await makePlugin({
    id: "test.tts.native",
    hooks: ["tts"],
    permissions: ["text.read", "tts.preprocess"],
    code: `
      module.exports.onTTS = function onTTS(ctx) {
        return { outputText: String(ctx.text || "").toUpperCase(), ttsOverrides: { rate: 1.25 } };
      };
    `,
  });

  const nested = await interceptTtsInvokeArgs(
    "speak_native_voice",
    {
      request: {
        text: "hello native",
        langCode: "pt-BR",
        voiceId: "sapi-maria",
        rate: 1.0,
      },
    },
    { plugins: [ttsPlugin] }
  );

  assert.ok(nested);
  const req = nested.request as Record<string, unknown>;
  assert.equal(req.text, "HELLO NATIVE");
  assert.equal(req.rate, 1.25);
  assert.equal(req.langCode, "pt-BR");

  const flat = await interceptTtsInvokeArgs(
    "speak_native_voice",
    { text: "flat call", langCode: "en-US" },
    { plugins: [ttsPlugin] }
  );
  assert.ok(flat);
  assert.equal(flat.text, "FLAT CALL");
  assert.equal(flat.rate, 1.25);
});

test("interceptTtsInvokeArgs respects __skipTtsPluginHooks and strips internal keys", async () => {
  const ttsPlugin = await makePlugin({
    id: "test.tts.skip",
    hooks: ["tts"],
    permissions: ["text.read", "tts.preprocess"],
    code: `module.exports.onTTS = function(ctx) { return { outputText: "MUTATED:" + ctx.text }; };`,
  });

  const result = await interceptTtsInvokeArgs(
    "listen_tts",
    {
      text: "Untouched",
      langId: 1,
      [INTERNAL_SKIP_TTS_HOOKS_KEY]: true,
      [INTERNAL_TTS_SLOT_KEY]: "source",
    },
    { plugins: [ttsPlugin] }
  );

  assert.ok(result);
  assert.equal(result.text, "Untouched");
  assert.equal(INTERNAL_SKIP_TTS_HOOKS_KEY in result, false);
  assert.equal(INTERNAL_TTS_SLOT_KEY in result, false);
});

test("interceptTtsInvokeArgs fail-isolates throwing onTTS plugins while recording error telemetry", async () => {
  const brokenPlugin = await makePlugin({
    id: "test.tts.broken",
    hooks: ["tts"],
    permissions: ["text.read", "tts.preprocess"],
    code: `module.exports.onTTS = function() { throw new Error("boom tts"); };`,
  });
  const healthyPlugin = await makePlugin({
    id: "test.tts.healthy",
    hooks: ["tts"],
    permissions: ["text.read", "tts.preprocess"],
    code: `module.exports.onTTS = function(ctx) { return { outputText: ctx.text + " OK" }; };`,
  });

  const metrics: PluginPipelineRunMetric[] = [];
  const result = await interceptTtsInvokeArgs(
    "listen_tts",
    { text: "Speak safely", langId: 1 },
    {
      plugins: [brokenPlugin, healthyPlugin],
      onPluginRunMetrics: (runs) => metrics.push(...runs),
    }
  );

  assert.ok(result);
  assert.equal(result.text, "Speak safely OK");
  assert.equal(metrics.length, 2);
  assert.equal(metrics[0].id, "test.tts.broken");
  assert.equal(metrics[0].ok, false);
  assert.match(metrics[0].error ?? "", /boom tts/);
  assert.equal(metrics[1].id, "test.tts.healthy");
  assert.equal(metrics[1].ok, true);
});

test("applyTtsHooksToVoiceParams applies onTTS for direct voice preview calls", async () => {
  const ttsPlugin = await makePlugin({
    id: "test.tts.preview",
    hooks: ["tts"],
    permissions: ["text.read", "tts.preprocess"],
    code: `
      module.exports.onTTS = function(ctx) {
        return {
          outputText: ctx.text + " (" + (ctx.tts && ctx.tts.voiceId || "default") + ")",
          ttsOverrides: { pitch: 1.15, volume: 0.7 }
        };
      };
    `,
  });

  const res = await applyTtsHooksToVoiceParams(
    {
      text: "Preview sample",
      langCode: "pt-BR",
      voiceId: "voice-1",
      rate: 1.0,
      pitch: 1.0,
      volume: 1.0,
    },
    { plugins: [ttsPlugin] }
  );

  assert.equal(res.text, "Preview sample (voice-1)");
  assert.equal(res.pitch, 1.15);
  assert.equal(res.volume, 0.7);
  assert.deepEqual(res.appliedIds, ["test.tts.preview"]);
});

test("interceptOcrInvokeResult runs onOCR automatically across ocr_capture_region, ocr_recognize_image, and ocr_recognize_image_structured", async () => {
  const ocrPlugin = await makePlugin({
    id: "test.ocr.cleaner",
    hooks: ["ocr"],
    permissions: ["text.read", "ocr.postprocess"],
    code: `
      module.exports.onOCR = function(ctx) {
        const joined = String(ctx.text || "").replace(/-\\n/g, "").replace(/\\s{2,}/g, " ");
        return { outputText: joined + " [" + (ctx.ocr && ctx.ocr.sourceKind || "?") + ":" + (ctx.ocr && ctx.ocr.ocrLangCode || "?") + "]" };
      };
    `,
  });

  const captureOut = await interceptOcrInvokeResult(
    "ocr_capture_region",
    { ocrLangId: 7, providerId: "windows-ocr" },
    "hel-\nlo  screen",
    {
      plugins: [ocrPlugin],
      resolveOcrLangCodeById: (id) => (id === 7 ? "pt-BR" : undefined),
    }
  );
  assert.equal(captureOut, "hello screen [screen:pt-BR]");

  const imageOut = await interceptOcrInvokeResult(
    "ocr_recognize_image",
    { ocrLangId: 7 },
    "hel-\nlo  img",
    {
      plugins: [ocrPlugin],
      resolveOcrLangCodeById: (id) => (id === 7 ? "pt-BR" : undefined),
    }
  );
  assert.equal(imageOut, "hello img [upload:pt-BR]");

  const structuredOut = await interceptOcrInvokeResult(
    "ocr_recognize_image_structured",
    { ocrLangId: 7, [INTERNAL_OCR_SOURCE_KIND_KEY]: "paste" },
    SAMPLE_OCR_STRUCTURED,
    {
      plugins: [ocrPlugin],
      resolveOcrLangCodeById: (id) => (id === 7 ? "pt-BR" : undefined),
    }
  );
  assert.equal(structuredOut.text, "hello world [paste:pt-BR]");
  assert.equal(structuredOut.lines[0].text, "hello world [paste:pt-BR]");
  assert.equal(structuredOut.lines[0].textStart, 0);
  assert.equal(structuredOut.lines[0].textEnd, structuredOut.text.length);
  // Joined trailing line box is anchored cleanly to end of text
  assert.equal(structuredOut.lines[1].textStart, structuredOut.text.length);
  assert.equal(structuredOut.lines[1].textEnd, structuredOut.text.length);
});

test("interceptOcrInvokeResult respects __skipOcrPluginHooks, permission revocation, and restrictedMode", async () => {
  const sideloadOcr = await makePlugin({
    id: "test.ocr.sideload",
    hooks: ["ocr"],
    permissions: ["text.read", "ocr.postprocess"],
    trustTier: "sideloaded",
    code: `module.exports.onOCR = function(ctx) { return { outputText: "CLEAN:" + ctx.text }; };`,
  });

  const skipped = await interceptOcrInvokeResult(
    "ocr_capture_region",
    { [INTERNAL_SKIP_OCR_HOOKS_KEY]: true },
    "raw text",
    { plugins: [sideloadOcr] }
  );
  assert.equal(skipped, "raw text");

  const restricted = await applyOcrHooksToText(
    "raw text",
    { sourceKind: "screen" },
    {
      plugins: [sideloadOcr],
      policy: { restrictedMode: true, executionTimeoutMs: 2000 },
    }
  );
  assert.equal(restricted.text, "raw text");
  assert.deepEqual(restricted.appliedIds, []);

  const revokedPlugin: InstalledPluginRecord = {
    ...sideloadOcr,
    trustTier: "verified",
    grantedPermissions: [],
  };
  const revoked = await applyOcrHooksToStructuredResult(
    SAMPLE_OCR_STRUCTURED,
    { sourceKind: "upload" },
    { plugins: [revokedPlugin] }
  );
  assert.equal(revoked.text, SAMPLE_OCR_STRUCTURED.text);
});

test("registerPluginPipelineHostBridge feeds interceptors when deps are omitted", async () => {
  const bridgePlugin = await makePlugin({
    id: "test.bridge.tts",
    hooks: ["tts"],
    permissions: ["text.read", "tts.preprocess"],
    code: `module.exports.onTTS = function(ctx) { return { outputText: "BRIDGE:" + ctx.text }; };`,
  });

  registerPluginPipelineHostBridge({
    getInstalledPlugins: () => [bridgePlugin],
    getPluginPolicy: () => ({ restrictedMode: false, executionTimeoutMs: 2500 }),
    resolveLangCodeById: () => "ja-JP",
  });

  try {
    const out = await interceptTtsInvokeArgs("listen_tts", { text: "konnichiwa", langId: 11 });
    assert.ok(out);
    assert.equal(out.text, "BRIDGE:konnichiwa");
  } finally {
    registerPluginPipelineHostBridge(null);
  }
});

test("static wiring contract: IPC, WebRuntime, Store, VoicePreview, TranslateView, and OcrWorkspace wire automatic onTTS/onOCR hooks", () => {
  const root = process.cwd();
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

  const tauriSrc = read("src/lib/tauri.ts");
  assert.match(tauriSrc, /interceptTtsInvokeArgs\(cmd,\s*args\)/);
  assert.match(tauriSrc, /stripInternalPluginIpcArgs\(ttsProcessedArgs\)/);
  assert.match(tauriSrc, /interceptOcrInvokeResult<T>\(cmd,\s*args,\s*rawResult\)/);

  const webRuntimeSrc = read("src/lib/webRuntime.ts");
  const listenCaseIdx = webRuntimeSrc.indexOf('case "listen_tts"');
  assert.ok(listenCaseIdx > -1, "webRuntime must handle listen_tts");
  const listenSnippet = webRuntimeSrc.slice(listenCaseIdx, listenCaseIdx + 2400);
  assert.match(listenSnippet, /a\.rate/);
  assert.match(listenSnippet, /a\.pitch/);
  assert.match(listenSnippet, /a\.volume/);

  const pluginSliceSrc = read("src/store/slices/pluginSlice.ts");
  assert.match(pluginSliceSrc, /registerPluginPipelineHostBridge\(/);
  assert.match(pluginSliceSrc, /hibi:plugins:installed:v1/);

  const voiceSliceSrc = read("src/store/slices/voiceSlice.ts");
  assert.match(voiceSliceSrc, /applyTtsHooksToVoiceParams\(/);

  const translateViewSrc = read("src/views/TranslateView.tsx");
  assert.match(translateViewSrc, /applyOcrHooksToText\(/);
  assert.match(translateViewSrc, /__ttsSlot:\s*slot/);
  assert.match(translateViewSrc, /__ttsSlot:\s*"translation"/);
  assert.doesNotMatch(translateViewSrc, /runTtsPipelinePlugins\(/);

  const ocrWorkspaceSrc = read("src/components/ocr/OcrWorkspace.tsx");
  assert.match(ocrWorkspaceSrc, /__ocrSourceKind:\s*sourceKind/);
  assert.match(ocrWorkspaceSrc, /applyOcrHooksToStructuredResult\(/);
  assert.doesNotMatch(ocrWorkspaceSrc, /runTtsPipelinePlugins\(/);
});
