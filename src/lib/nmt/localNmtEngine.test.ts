import test from "node:test";
import assert from "node:assert/strict";
import {
  LOCAL_NMT_SERVICE_ID,
  LOCAL_NMT_SERVICE_META,
  detectOfflineLanguageCode,
  registerOnnxNmtBackend,
  translateLocalNmt,
} from "./localNmtEngine";
import {
  NMT_MODEL_CATALOG,
  detectNmtHardwareCapabilities,
  importNmtPackFile,
  installNmtPack,
  listNmtPackStatuses,
  normalizeNmtLangCode,
  removeNmtPack,
  resolveHibiLangIdToNmtCode,
  resolveNmtRoute,
  type NmtKvStore,
} from "./nmtModelStore";
import {
  CURATED_LOCAL_AI_PRESETS,
  buildAiServiceFromDiscoveredModel,
  buildAiServiceFromLocalPreset,
  classifyLocalModel,
  discoverLocalAiRuntimes,
  isLoopbackLocalUrl,
} from "./localRuntimeDiscovery";

function createTestKv(): NmtKvStore {
  const store = new Map<string, unknown>();
  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return store.get(key) as T | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      store.set(key, value);
    },
    async del(key: string): Promise<void> {
      store.delete(key);
    },
    async keys(): Promise<string[]> {
      return Array.from(store.keys());
    },
  };
}

test("localNmtEngine: direct EN -> PT translation preserves phrases, casing, URLs, and glossary placeholders", async () => {
  const kv = createTestKv();
  const res = await translateLocalNmt({
    text: "Good morning! Where is the train station? Check https://example.com and __HIBI_GLOSS_0__.",
    fromCode: "en",
    toCode: "pt",
    kv,
  });

  assert.equal(res.routeMode, "direct");
  assert.deepEqual(res.hops, ["en-pt"]);
  assert.match(res.translation, /Bom dia!/i);
  assert.match(res.translation, /https:\/\/example\.com/);
  assert.match(res.translation, /__HIBI_GLOSS_0__/);
  assert.ok(res.latencyMs >= 0);
});

test("localNmtEngine: automatic English pivot chaining translates PT -> ES and PT -> JA", async () => {
  const kv = createTestKv();
  await installNmtPack("en-ja", { kv });

  const ptToEs = await translateLocalNmt({
    text: "Bom dia! Obrigado.",
    fromCode: "pt",
    toCode: "es",
    kv,
  });
  assert.equal(ptToEs.routeMode, "pivot-en");
  assert.deepEqual(ptToEs.hops, ["pt-en", "en-es"]);
  assert.match(ptToEs.translation, /Buenos d/i);
  assert.match(ptToEs.translation, /Gracias/i);

  const ptToJa = await translateLocalNmt({
    text: "Bom dia",
    fromCode: "pt",
    toCode: "ja",
    kv,
  });
  assert.equal(ptToJa.routeMode, "pivot-en");
  assert.deepEqual(ptToJa.hops, ["pt-en", "en-ja"]);
  assert.ok(ptToJa.translation.trim().length > 0);
  assert.notEqual(ptToJa.translation.toLowerCase(), "bom dia");
});

test("localNmtEngine: streams deltas cleanly and supports pluggable ONNX runtime bridge", async () => {
  const kv = createTestKv();
  const deltas: string[] = [];
  const res = await translateLocalNmt({
    text: "Good morning! I need to translate this document without internet.",
    fromCode: "auto",
    toCode: "pt",
    kv,
    onDelta: (delta) => {
      deltas.push(delta);
    },
  });

  assert.equal(res.detectedFrom, "en");
  assert.ok(deltas.length >= 1);
  assert.equal(deltas.join("").trim(), res.translation.trim());

  registerOnnxNmtBackend({
    id: "mock-bergamot-wasm",
    canTranslate: (from, to) => from === "en" && to === "de",
    translate: async (text) => `[ONNX-DE] ${text}`,
  });
  try {
    const onnxRes = await translateLocalNmt({
      text: "Hello world",
      fromCode: "en",
      toCode: "de",
      kv,
    });
    assert.equal(onnxRes.routeMode, "onnx");
    assert.equal(onnxRes.translation, "[ONNX-DE] Hello world");
  } finally {
    registerOnnxNmtBackend(null);
  }
});

test("localNmtEngine: offline language detection identifies CJK, Cyrillic, PT, and EN", () => {
  assert.equal(detectOfflineLanguageCode("Where is the train station?"), "en");
  assert.equal(detectOfflineLanguageCode("Onde fica a estação de trem?"), "pt");
  assert.equal(detectOfflineLanguageCode("おはようございます"), "ja");
  assert.equal(detectOfflineLanguageCode("Доброе утро"), "ru");
  assert.equal(LOCAL_NMT_SERVICE_ID, 34);
  assert.equal(LOCAL_NMT_SERVICE_META.id, 34);
});

test("nmtModelStore: install, remove, air-gapped JSON import with custom lexicon, and route planning", async () => {
  const kv = createTestKv();
  assert.ok(NMT_MODEL_CATALOG.length >= 16);

  const initial = await listNmtPackStatuses(kv);
  const enDeBefore = initial.find((p) => p.pairId === "en-de");
  assert.ok(enDeBefore);
  assert.equal(enDeBefore.readyOffline, false);

  const progressStages: string[] = [];
  await installNmtPack("en-de", {
    kv,
    onProgress: (p) => progressStages.push(p.stage),
  });
  assert.ok(progressStages.includes("ready"));

  const afterInstall = await listNmtPackStatuses(kv);
  const enDeAfter = afterInstall.find((p) => p.pairId === "en-de");
  assert.equal(enDeAfter?.readyOffline, true);
  assert.equal(enDeAfter?.cached, true);

  // Import custom air-gapped lexicon pack and verify it overrides output
  const jsonPayload = JSON.stringify({
    pairId: "en-pt",
    family: "bergamot-int8",
    lexicon: {
      "hibi studio": "Estudio Hibi Local",
    },
  });
  const encodedBytes = new TextEncoder().encode(jsonPayload);
  const imported = await importNmtPackFile(
    {
      name: "en-pt.hibi-nmt.json",
      arrayBuffer: async () => encodedBytes.buffer.slice(encodedBytes.byteOffset, encodedBytes.byteOffset + encodedBytes.byteLength),
    },
    kv
  );
  assert.equal(imported.pairId, "en-pt");
  assert.equal(imported.source, "imported");

  const customOut = await translateLocalNmt({
    text: "Hibi studio",
    fromCode: "en",
    toCode: "pt",
    kv,
  });
  assert.match(customOut.translation, /Estudio Hibi Local/i);

  await removeNmtPack("en-de", kv);
  const afterRemove = await listNmtPackStatuses(kv);
  assert.equal(afterRemove.find((p) => p.pairId === "en-de")?.cached, false);

  // Route planner & language code helpers
  const readySet = new Set(["en-pt", "pt-en", "en-ja"]);
  assert.equal(resolveNmtRoute("en", "pt", readySet).mode, "direct");
  assert.equal(resolveNmtRoute("pt", "ja", readySet).mode, "pivot-en");
  assert.equal(resolveNmtRoute("en", "en", readySet).mode, "identity");
  assert.equal(resolveNmtRoute("en", "ru", readySet).mode, "unavailable");

  assert.equal(normalizeNmtLangCode("cmn-Hans-CN"), "zh");
  assert.equal(resolveHibiLangIdToNmtCode(33), "ja");
  assert.equal(resolveHibiLangIdToNmtCode(44), "pt");

  const hw = detectNmtHardwareCapabilities();
  assert.equal(typeof hw.wasmSupported, "boolean");
  assert.equal(typeof hw.wasmSimd, "boolean");
});

test("localRuntimeDiscovery: loopback SSRF guard, model classifier, mocked Ollama & LM Studio probe, and presets", async () => {
  assert.equal(isLoopbackLocalUrl("http://127.0.0.1:11434"), true);
  assert.equal(isLoopbackLocalUrl("http://localhost:1234/v1"), true);
  assert.equal(isLoopbackLocalUrl("http://169.254.169.254/latest/meta-data"), false);
  assert.equal(isLoopbackLocalUrl("https://evil.example.com/v1"), false);

  const tg = classifyLocalModel({
    id: "translategemma:4b",
    runtime: "ollama",
    baseUrl: "http://127.0.0.1:11434",
    apiFormat: "ollama",
    sizeBytes: 3_100_000_000,
    quantization: "Q4_K_M",
    family: "gemma",
    loadedInVram: true,
  });
  assert.equal(tg.isTranslationSpecialist, true);
  assert.equal(tg.recommendedCapability, "translation");
  assert.equal(tg.loadedInVram, true);

  const qwenVl = classifyLocalModel({
    id: "qwen2.5vl:7b",
    runtime: "ollama",
    baseUrl: "http://127.0.0.1:11434",
    apiFormat: "ollama",
    sizeBytes: 5_400_000_000,
    quantization: "Q4_K_M",
    family: "qwen2.5vl",
    loadedInVram: false,
  });
  assert.equal(qwenVl.supportsVision, true);
  assert.equal(qwenVl.recommendedCapability, "ocr");

  // Mock fetch for Ollama (:11434) + LM Studio (:1234)
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/api/tags")) {
      return new Response(
        JSON.stringify({
          models: [
            {
              name: "translategemma:4b",
              size: 3_200_000_000,
              details: { quantization_level: "Q4_K_M", family: "gemma" },
            },
            {
              name: "qwen2.5vl:7b",
              size: 5_600_000_000,
              details: { quantization_level: "Q4_K_M", family: "qwen2.5vl" },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/api/ps")) {
      return new Response(
        JSON.stringify({ models: [{ name: "translategemma:4b" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/api/version")) {
      return new Response(JSON.stringify({ version: "0.9.4" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/v1/models")) {
      return new Response(
        JSON.stringify({
          data: [
            { id: "translategemma-4b-it", quantization: "Q4_K_M", state: "loaded" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("Not Found", { status: 404 });
  };

  const report = await discoverLocalAiRuntimes({ fetchImpl: mockFetch, timeoutMs: 1000 });
  assert.equal(report.reachableCount, 2);
  assert.equal(report.totalModels, 3);
  const ollama = report.runtimes.find((r) => r.runtime === "ollama");
  assert.ok(ollama);
  assert.equal(ollama.version, "0.9.4");
  assert.equal(ollama.models[0]?.loadedInVram, true);
  assert.equal(ollama.models[1]?.recommendedCapability, "ocr");

  const builtFromDiscovered = buildAiServiceFromDiscoveredModel(
    ollama.models[1],
    "ocr",
    "ai-test-ocr",
    1005
  );
  assert.equal(builtFromDiscovered.capability, "ocr");
  assert.equal(builtFromDiscovered.model, "qwen2.5vl:7b");
  assert.equal(builtFromDiscovered.authMode, "none");

  const preset = CURATED_LOCAL_AI_PRESETS.find((p) => p.id === "local-ollama-translategemma-4b");
  assert.ok(preset);
  const builtPreset = buildAiServiceFromLocalPreset(preset, "ai-test-tg", 1006);
  assert.equal(builtPreset.model, "translategemma:4b");
  assert.equal(builtPreset.apiFormat, "ollama");
});
