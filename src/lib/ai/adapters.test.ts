import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AiServiceConfig } from "@/types/ai";
import { openaiAdapter } from "./adapters/openai";
import { geminiAdapter } from "./adapters/gemini";
import { anthropicAdapter } from "./adapters/anthropic";
import { azureAdapter } from "./adapters/azure";
import {
  buildDeepLAuthHeaders,
  callDeepLTranslate,
  deeplAdapter,
  fetchDeepLUsage,
  isDeepLApiService,
  normalizeDeepLLanguageCode,
  resolveDeepLEndpoint,
} from "./adapters/deepl";
import { executeStreamingRequest } from "./streaming";
import { runAiTranslation } from "./runners";
import type { FetchLike } from "./types";

function makeService(overrides: Partial<AiServiceConfig>): AiServiceConfig {
  return {
    id: "svc-test",
    numericId: 1001,
    name: "Test Service",
    provider: "openai",
    capability: "translation",
    apiFormat: "openai-chat",
    authMode: "bearer",
    baseUrl: "https://api.example.com/v1",
    apiKey: "test-placeholder-token",
    model: "test-model",
    enabled: true,
    customHeaders: [],
    timeoutMs: 5000,
    createdAt: "2026-12-15T00:00:00.000Z",
    updatedAt: "2026-12-15T00:00:00.000Z",
    ...overrides,
  };
}

describe("Modular AI protocol adapters (tree-shakeable)", () => {
  it("openaiAdapter handles chat completions and model discovery", async () => {
    const seenUrls: string[] = [];
    const seenAuth: string[] = [];
    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);
      const headers = new Headers(init?.headers);
      seenAuth.push(headers.get("Authorization") ?? "");
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "gpt-4.1" }, { id: "gpt-4o-mini" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "Olá mundo" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const svc = makeService({ apiFormat: "openai-chat", model: "gpt-4o-mini" });
    const callLlm = openaiAdapter.callLlm;
    const fetchModels = openaiAdapter.fetchModels;
    assert.ok(callLlm);
    assert.ok(fetchModels);

    const out = await callLlm(svc, { systemPrompt: "Translate", userText: "Hello world" }, {
      fetchImpl: mockFetch,
      disableRetries: true,
    });
    assert.equal(out.text, "Olá mundo");
    assert.equal(seenUrls[0], "https://api.example.com/v1/chat/completions");
    assert.equal(seenAuth[0], "Bearer test-placeholder-token");

    const models = await fetchModels(svc, { fetchImpl: mockFetch, disableRetries: true });
    assert.deepEqual(models, ["gpt-4.1", "gpt-4o-mini"]);
  });

  it("geminiAdapter sends query-key auth and extracts grounding citations", async () => {
    let seenUrl = "";
    const mockFetch: FetchLike = async (input) => {
      seenUrl = typeof input === "string" ? input : input.toString();
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: "Resposta fundamentada" }] },
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: "https://example.org/doc", title: "Example Doc" } },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const svc = makeService({
      provider: "gemini",
      apiFormat: "gemini-search",
      authMode: "query-key",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
      apiKey: "dummy-gemini-token",
    });

    const callLlm = geminiAdapter.callLlm;
    assert.ok(callLlm);
    const out = await callLlm(
      svc,
      { systemPrompt: "Search", userText: "Hibi", enableWebSearch: true },
      { fetchImpl: mockFetch, disableRetries: true }
    );
    assert.equal(out.text, "Resposta fundamentada");
    assert.equal(out.citations.length, 1);
    assert.equal(out.citations[0].domain, "example.org");
    assert.ok(seenUrl.includes("models/gemini-2.5-flash:generateContent?key=dummy-gemini-token"));
  });

  it("anthropicAdapter includes x-api-key and anthropic-version headers", async () => {
    let seenVersion = "";
    let seenKey = "";
    const mockFetch: FetchLike = async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenVersion = headers.get("anthropic-version") ?? "";
      seenKey = headers.get("x-api-key") ?? "";
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: "Bonjour" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const svc = makeService({
      provider: "anthropic",
      apiFormat: "anthropic",
      authMode: "x-api-key",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-4-5",
      apiKey: "dummy-anthropic-token",
    });

    const callLlm = anthropicAdapter.callLlm;
    assert.ok(callLlm);
    const out = await callLlm(
      svc,
      { systemPrompt: "Translate", userText: "Hello" },
      { fetchImpl: mockFetch, disableRetries: true }
    );
    assert.equal(out.text, "Bonjour");
    assert.equal(seenVersion, "2023-06-01");
    assert.equal(seenKey, "dummy-anthropic-token");
  });

  it("azureAdapter targets deployment URL with api-key auth and supports SSML TTS", async () => {
    const seenUrls: string[] = [];
    let seenSsml = "";
    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);
      if (url.includes("/cognitiveservices/v1")) {
        seenSsml = String(init?.body ?? "");
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { "Content-Type": "audio/mpeg" },
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "Hallo" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const llmSvc = makeService({
      provider: "azure",
      apiFormat: "azure-openai",
      authMode: "api-key",
      baseUrl: "https://my-res.openai.azure.com",
      model: "gpt4o-deploy",
      apiVersion: "2024-10-21",
    });
    const callLlm = azureAdapter.callLlm;
    assert.ok(callLlm);
    const llmOut = await callLlm(
      llmSvc,
      { systemPrompt: "Translate", userText: "Hello" },
      { fetchImpl: mockFetch, disableRetries: true }
    );
    assert.equal(llmOut.text, "Hallo");
    assert.equal(
      seenUrls[0],
      "https://my-res.openai.azure.com/openai/deployments/gpt4o-deploy/chat/completions?api-version=2024-10-21"
    );

    const ttsSvc = makeService({
      provider: "azure",
      capability: "tts",
      apiFormat: "azure-speech-tts",
      authMode: "ocp-apim-key",
      baseUrl: "https://eastus.tts.speech.microsoft.com",
      voice: "en-US-JennyNeural",
    });
    const runTts = azureAdapter.runTts;
    assert.ok(runTts);
    const ttsOut = await runTts(
      ttsSvc,
      { cleanText: "Hello & welcome", langCode: "en-US", effectiveSpeed: 1.0 },
      { fetchImpl: mockFetch, disableRetries: true }
    );
    assert.equal(ttsOut.mimeType, "audio/mpeg");
    assert.equal(ttsOut.audioBytes.byteLength, 4);
    assert.ok(seenSsml.includes("Hello &amp; welcome"));
  });

  it("deeplAdapter normalizes language codes, selects free/pro endpoints, translates, and reports usage", async () => {
    assert.equal(normalizeDeepLLanguageCode("Auto", "source"), "");
    assert.equal(normalizeDeepLLanguageCode("Portuguese", "target"), "PT-BR");
    assert.equal(normalizeDeepLLanguageCode("pt-BR", "source"), "PT");
    assert.equal(normalizeDeepLLanguageCode("English", "target"), "EN-US");

    const freeSvc = makeService({
      provider: "deepl",
      apiFormat: "custom-http",
      baseUrl: "",
      apiKey: "sample-free-token:fx",
    });
    assert.equal(resolveDeepLEndpoint(freeSvc, "/translate"), "https://api-free.deepl.com/v2/translate");
    assert.equal(isDeepLApiService(freeSvc), true);

    const proSvc = makeService({
      provider: "deepl",
      apiFormat: "custom-http",
      baseUrl: "https://api.deepl.com",
      apiKey: "sample-pro-token",
    });
    assert.equal(resolveDeepLEndpoint(proSvc, "/usage"), "https://api.deepl.com/v2/usage");
    assert.equal(buildDeepLAuthHeaders(proSvc)["Authorization"], "DeepL-Auth-Key sample-pro-token");

    let seenAuth = "";
    let seenBody: Record<string, unknown> = {};
    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      seenAuth = new Headers(init?.headers).get("Authorization") ?? "";
      if (url.endsWith("/usage")) {
        return new Response(
          JSON.stringify({ character_count: 1234, character_limit: 500000 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          translations: [{ text: "Bom dia", detected_source_language: "EN" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const translated = await callDeepLTranslate(proSvc, "Good morning", "English", "Portuguese", {
      fetchImpl: mockFetch,
      disableRetries: true,
    });
    assert.equal(translated.text, "Bom dia");
    assert.equal(translated.detectedSourceLang, "EN");
    assert.equal(seenAuth, "DeepL-Auth-Key sample-pro-token");
    assert.equal(seenBody.source_lang, "EN");
    assert.equal(seenBody.target_lang, "PT-BR");

    // Also verify runAiTranslation automatically routes DeepL service configurations
    const viaFacade = await runAiTranslation(proSvc, "Good morning", "Auto", "Portuguese", {
      fetchImpl: mockFetch,
      disableRetries: true,
    });
    assert.equal(viaFacade, "Bom dia");

    const usage = await fetchDeepLUsage(proSvc, { fetchImpl: mockFetch, disableRetries: true });
    assert.deepEqual(usage, { characterCount: 1234, characterLimit: 500000 });
    assert.equal(deeplAdapter.id, "deepl");
  });

  it("shared streaming executor parses SSE deltas via adapter spec", async () => {
    const encoder = new TextEncoder();
    const ssePayload = [
      'data: {"choices":[{"delta":{"content":"Olá "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Hibi"}}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const mockFetch: FetchLike = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of ssePayload) {
              controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } }
      );

    const svc = makeService({ apiFormat: "openai-chat" });
    const spec = openaiAdapter.buildStreamRequest?.(svc, "Translate", "Hello Hibi");
    assert.ok(spec);

    const deltas: string[] = [];
    const result = await executeStreamingRequest({
      service: svc,
      spec,
      callbacks: {
        onDelta: ({ delta }) => deltas.push(delta),
      },
      extractNonStreamFallback: (fmt, json) =>
        openaiAdapter.extractNonStreamFallback?.(fmt, json) ?? "",
      ctx: { fetchImpl: mockFetch, disableRetries: true },
    });

    assert.equal(result.streamed, true);
    assert.equal(result.text, "Olá Hibi");
    assert.deepEqual(deltas, ["Olá ", "Hibi"]);
  });
});
