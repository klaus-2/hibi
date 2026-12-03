import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { AiServiceConfig } from "@/types/ai";
import {
  base64ToBytes,
  bytesToBase64,
  extractJsonPath,
  fetchAiModels,
  formatHttpError,
  pcm16ToWav,
  renderJsonTemplate,
  runAiOcr,
  runAiStt,
  runAiTranslation,
  runAiTts,
  runAiWebSearch,
  testAiService,
} from "@/lib/aiEngine";

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  bodyBytes: Buffer;
}

let server: http.Server;
let baseUrl = "";
let lastRequest: RecordedRequest | null = null;
let assemblyPollCount = 0;

function makeSvc(overrides: Partial<AiServiceConfig>): AiServiceConfig {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id: overrides.id ?? "ai_test",
    numericId: overrides.numericId ?? 10001,
    name: overrides.name ?? "Test Provider",
    provider: overrides.provider ?? "Mock",
    capability: overrides.capability ?? "translation",
    apiFormat: overrides.apiFormat ?? "openai-chat",
    enabled: overrides.enabled ?? true,
    baseUrl: overrides.baseUrl ?? baseUrl,
    apiKey: overrides.apiKey ?? "test-key-123",
    authMode: overrides.authMode ?? "bearer",
    model: overrides.model ?? "mock-model",
    customHeaders: overrides.customHeaders ?? [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

before(async () => {
  server = http.createServer(async (req, res) => {
    const bodyBytes = await readBody(req);
    const bodyText = bodyBytes.toString("utf8");
    const url = req.url ?? "/";
    lastRequest = {
      method: req.method ?? "GET",
      url,
      headers: req.headers,
      bodyText,
      bodyBytes,
    };

    // Simulate 401 unauthorized when requested
    if (url.startsWith("/unauthorized")) {
      sendJson(res, 401, { error: { message: "Invalid API key" } });
      return;
    }

    // OpenAI Chat / Perplexity
    if (url.startsWith("/chat/completions") || url.startsWith("/perplexity/chat/completions")) {
      const parsed = JSON.parse(bodyText) as { messages?: Array<{ content?: unknown }> };
      const isVision = Array.isArray(parsed.messages?.[parsed.messages.length - 1]?.content);
      if (url.startsWith("/perplexity/")) {
        sendJson(res, 200, {
          choices: [{ message: { content: "Perplexity grounded answer." } }],
          search_results: [
            { title: "Example Docs", url: "https://example.com/docs", snippet: "Helpful snippet" },
          ],
        });
        return;
      }
      sendJson(res, 200, {
        choices: [{ message: { content: isVision ? "OCR from OpenAI Vision" : "Olá mundo" } }],
      });
      return;
    }

    // OpenAI Responses / OpenAI Web Search
    if (url.startsWith("/responses")) {
      const parsed = JSON.parse(bodyText) as { tools?: unknown[] };
      if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
        sendJson(res, 200, {
          output: [
            {
              content: [
                {
                  text: "OpenAI web search summary.",
                  annotations: [
                    { url: "https://openai.com/research", title: "OpenAI Research" },
                  ],
                },
              ],
            },
          ],
        });
        return;
      }
      sendJson(res, 200, { output_text: "Responses API output" });
      return;
    }

    // Anthropic Messages & Models
    if (url === "/anthropic/messages") {
      sendJson(res, 200, { content: [{ type: "text", text: "Claude response text" }] });
      return;
    }
    if (url === "/anthropic/models") {
      sendJson(res, 200, { data: [{ id: "claude-sonnet-4-5" }, { id: "claude-haiku-4-5" }] });
      return;
    }

    // Gemini GenerateContent (Text, Vision, Search, Audio STT, Native TTS) & Models
    if (url.includes(":generateContent")) {
      const parsed = JSON.parse(bodyText) as {
        generationConfig?: { responseModalities?: string[] };
        tools?: unknown[];
      };
      if (parsed.generationConfig?.responseModalities?.includes("AUDIO")) {
        // 4 bytes of PCM16 silence -> should be wrapped into 48-byte WAV
        const pcm = Buffer.from([0x00, 0x01, 0x02, 0x03]);
        sendJson(res, 200, {
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "audio/L16;rate=24000",
                      data: pcm.toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        });
        return;
      }
      if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
        sendJson(res, 200, {
          candidates: [
            {
              content: { parts: [{ text: "Gemini grounded search answer." }] },
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: "https://developer.mozilla.org/en-US/", title: "MDN Web Docs" } },
                ],
              },
            },
          ],
        });
        return;
      }
      sendJson(res, 200, {
        candidates: [{ content: { parts: [{ text: "Gemini output text" }] } }],
      });
      return;
    }
    if (url.startsWith("/gemini/models")) {
      sendJson(res, 200, {
        models: [{ name: "models/gemini-2.5-flash" }, { name: "models/gemini-2.5-pro" }],
      });
      return;
    }

    // Azure OpenAI
    if (url.includes("/openai/deployments/")) {
      sendJson(res, 200, { choices: [{ message: { content: "Azure OpenAI output" } }] });
      return;
    }

    // Ollama
    if (url === "/ollama/api/chat") {
      sendJson(res, 200, { message: { content: "Ollama local output" } });
      return;
    }
    if (url === "/ollama/api/tags") {
      sendJson(res, 200, { models: [{ name: "llama3.2:latest" }, { name: "qwen2.5:7b" }] });
      return;
    }

    // Cohere
    if (url === "/cohere/chat") {
      sendJson(res, 200, { message: { content: [{ text: "Cohere translated text" }] } });
      return;
    }

    // OpenAI /models
    if (url === "/models") {
      sendJson(res, 200, { data: [{ id: "gpt-4o-mini" }, { id: "gpt-4.1" }] });
      return;
    }

    // Tavily
    if (url === "/tavily/search") {
      sendJson(res, 200, {
        answer: "Tavily synthesized **answer**",
        results: [
          { title: "Tavily Hit", url: "https://tavily.com/docs", content: "Tavily snippet" },
        ],
      });
      return;
    }

    // Tavily XSS payload test
    if (url === "/tavily-xss/search") {
      sendJson(res, 200, {
        answer: "Safe <script>alert(1)</script> text",
        results: [
          {
            title: "<img src=x onerror=alert(1)>",
            url: "javascript:alert(1)",
            content: "<b>snippet</b>",
          },
        ],
      });
      return;
    }

    // Brave Search
    if (url.startsWith("/brave/web/search")) {
      sendJson(res, 200, {
        web: {
          results: [
            { title: "Brave Result", url: "https://brave.com", description: "Brave description" },
          ],
        },
      });
      return;
    }

    // Serper
    if (url === "/serper/search") {
      sendJson(res, 200, {
        answerBox: { answer: "Serper direct answer" },
        organic: [
          { title: "Serper Link", link: "https://serper.dev", snippet: "Serper organic snippet" },
        ],
      });
      return;
    }

    // Exa
    if (url === "/exa/search") {
      sendJson(res, 200, {
        results: [
          { title: "Exa Semantic", url: "https://exa.ai", text: "Exa neural snippet" },
        ],
      });
      return;
    }

    // Jina Search
    if (url.startsWith("/jina/")) {
      sendJson(res, 200, {
        data: [
          { title: "Jina Doc", url: "https://jina.ai/docs", description: "Jina reader snippet" },
        ],
      });
      return;
    }

    // SearXNG
    if (url.startsWith("/searxng/search")) {
      sendJson(res, 200, {
        answers: ["SearXNG instant answer"],
        results: [
          { title: "SearXNG Page", url: "https://searx.space", content: "SearXNG content" },
        ],
      });
      return;
    }

    // Mistral OCR
    if (url === "/mistral/ocr") {
      sendJson(res, 200, {
        pages: [{ markdown: "Page 1 OCR" }, { markdown: "Page 2 OCR" }],
      });
      return;
    }

    // Google Vision
    if (url.startsWith("/gvision/images:annotate")) {
      sendJson(res, 200, {
        responses: [{ fullTextAnnotation: { text: "Google Vision OCR text" } }],
      });
      return;
    }

    // Azure Vision
    if (url.includes("/computervision/imageanalysis:analyze")) {
      sendJson(res, 200, {
        readResult: {
          blocks: [{ lines: [{ text: "Azure line 1" }, { text: "Azure line 2" }] }],
        },
      });
      return;
    }

    // OCR.Space
    if (url === "/ocrspace") {
      sendJson(res, 200, {
        IsErroredOnProcessing: false,
        ParsedResults: [{ ParsedText: "OCR Space extracted text" }],
      });
      return;
    }

    // OpenAI Whisper STT
    if (url === "/audio/transcriptions") {
      sendJson(res, 200, { text: "Whisper transcribed speech" });
      return;
    }

    // Deepgram STT
    if (url.startsWith("/deepgram/listen")) {
      sendJson(res, 200, {
        results: {
          channels: [{ alternatives: [{ transcript: "Deepgram transcribed speech" }] }],
        },
      });
      return;
    }

    // AssemblyAI 3-step STT
    if (url === "/assembly/upload") {
      sendJson(res, 200, { upload_url: "https://cdn.assemblyai.com/mock.wav" });
      return;
    }
    if (url === "/assembly/transcript" && req.method === "POST") {
      assemblyPollCount = 0;
      sendJson(res, 200, { id: "tr_123", status: "queued" });
      return;
    }
    if (url === "/assembly/transcript/tr_123" && req.method === "GET") {
      assemblyPollCount += 1;
      if (assemblyPollCount < 2) {
        sendJson(res, 200, { id: "tr_123", status: "processing" });
      } else {
        sendJson(res, 200, { id: "tr_123", status: "completed", text: "AssemblyAI final transcript" });
      }
      return;
    }

    // ElevenLabs STT
    if (url === "/eleven/speech-to-text") {
      sendJson(res, 200, { text: "ElevenLabs Scribe transcript" });
      return;
    }

    // Azure Speech STT
    if (url.includes("/speech/recognition/conversation/cognitiveservices/v1")) {
      sendJson(res, 200, { DisplayText: "Azure Speech transcript" });
      return;
    }

    // OpenAI TTS
    if (url === "/audio/speech") {
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      res.end(Buffer.from([0x49, 0x44, 0x33, 0x03]));
      return;
    }

    // ElevenLabs TTS
    if (url.startsWith("/eleven/text-to-speech/")) {
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      res.end(Buffer.from([0xff, 0xfb, 0x90, 0x00]));
      return;
    }

    // Google Cloud TTS
    if (url.startsWith("/gtts/text:synthesize")) {
      sendJson(res, 200, { audioContent: Buffer.from([0x11, 0x22, 0x33]).toString("base64") });
      return;
    }

    // Azure Speech TTS
    if (url === "/azure-tts/cognitiveservices/v1") {
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      res.end(Buffer.from([0xaa, 0xbb, 0xcc]));
      return;
    }

    // Cartesia TTS
    if (url === "/cartesia/tts/bytes") {
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(Buffer.from("RIFFDATA", "ascii"));
      return;
    }

    // Custom HTTP endpoints
    if (url === "/custom/json") {
      sendJson(res, 200, { data: { output: "Custom JSON extracted" } });
      return;
    }
    if (url === "/custom/raw") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("Custom raw text output");
      return;
    }
    if (url === "/custom/audio-bin") {
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      res.end(Buffer.from([0xde, 0xad, 0xbe, 0xef]));
      return;
    }
    if (url === "/custom/audio-b64") {
      sendJson(res, 200, { audio: { base64: Buffer.from([0xca, 0xfe]).toString("base64") } });
      return;
    }

    sendJson(res, 404, { error: `Unhandled route: ${url}` });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe("aiEngine — pure utility functions", () => {
  it("extracts nested JSON paths including array indices", () => {
    const obj = { a: { b: [{ c: "found" }] } };
    assert.equal(extractJsonPath(obj, "a.b.0.c"), "found");
    assert.equal(extractJsonPath(obj, "a.b.5.c"), undefined);
    assert.equal(extractJsonPath(obj, ""), obj);
  });

  it("renders JSON templates with proper escaping of quotes and newlines", () => {
    const rendered = renderJsonTemplate('{"text":"{{text}}","to":"{{target_lang}}"}', {
      text: 'Hello "world"\nLine 2',
      target_lang: "Portuguese",
    });
    const parsed = JSON.parse(rendered) as { text: string; to: string };
    assert.equal(parsed.text, 'Hello "world"\nLine 2');
    assert.equal(parsed.to, "Portuguese");
  });

  it("wraps PCM16 audio into a valid 44-byte RIFF/WAVE header", () => {
    const pcm = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const wav = pcm16ToWav(pcm, 24000, 1);
    assert.equal(wav.byteLength, 44 + 6);
    assert.equal(Buffer.from(wav.subarray(0, 4)).toString("ascii"), "RIFF");
    assert.equal(Buffer.from(wav.subarray(8, 12)).toString("ascii"), "WAVE");
    assert.equal(Buffer.from(wav.subarray(36, 40)).toString("ascii"), "data");
    assert.deepEqual(Array.from(wav.subarray(44)), [1, 2, 3, 4, 5, 6]);
  });

  it("round-trips base64 conversions and formats HTTP error diagnostics", () => {
    const raw = new Uint8Array([10, 20, 30, 255]);
    assert.deepEqual(Array.from(base64ToBytes(bytesToBase64(raw))), [10, 20, 30, 255]);
    assert.match(formatHttpError(401, '{"error":{"message":"Bad key"}}'), /401.*Bad key/);
    assert.match(formatHttpError(403, '{"message":"Forbidden"}'), /403.*Forbidden/);
    assert.match(formatHttpError(404, '{"detail":"Not found"}'), /404.*Not found/);
    assert.match(formatHttpError(429, "rate limited"), /429.*rate limited/);
    assert.match(formatHttpError(502, "bad gateway"), /502/);
  });
});

describe("aiEngine — 1. Translation (all formats)", () => {
  it("supports openai-chat with Bearer auth and custom headers", async () => {
    const svc = makeSvc({
      apiFormat: "openai-chat",
      customHeaders: [{ key: "X-Custom-Trace", value: "hibi-1" }],
    });
    const out = await runAiTranslation(svc, "Hello world", "English", "Portuguese");
    assert.equal(out, "Olá mundo");
    assert.equal(lastRequest?.headers["authorization"], "Bearer test-key-123");
    assert.equal(lastRequest?.headers["x-custom-trace"], "hibi-1");
  });

  it("supports openai-responses, anthropic, gemini, azure-openai, ollama, cohere, and custom-http", async () => {
    assert.equal(
      await runAiTranslation(makeSvc({ apiFormat: "openai-responses" }), "Hi", "English", "Portuguese"),
      "Responses API output"
    );

    assert.equal(
      await runAiTranslation(
        makeSvc({
          apiFormat: "anthropic",
          baseUrl: `${baseUrl}/anthropic`,
          authMode: "x-api-key",
        }),
        "Hi",
        "English",
        "Portuguese"
      ),
      "Claude response text"
    );
    assert.equal(lastRequest?.headers["x-api-key"], "test-key-123");
    assert.equal(lastRequest?.headers["anthropic-version"], "2023-06-01");

    assert.equal(
      await runAiTranslation(
        makeSvc({
          apiFormat: "gemini",
          baseUrl: `${baseUrl}/gemini`,
          authMode: "query-key",
          model: "gemini-2.5-flash",
        }),
        "Hi",
        "English",
        "Portuguese"
      ),
      "Gemini output text"
    );
    assert.ok(lastRequest?.url.includes("?key=test-key-123"));

    assert.equal(
      await runAiTranslation(
        makeSvc({
          apiFormat: "azure-openai",
          authMode: "api-key",
          model: "my-deploy",
          apiVersion: "2024-10-21",
        }),
        "Hi",
        "English",
        "Portuguese"
      ),
      "Azure OpenAI output"
    );
    assert.equal(lastRequest?.headers["api-key"], "test-key-123");
    assert.ok(lastRequest?.url.includes("/openai/deployments/my-deploy/chat/completions"));

    assert.equal(
      await runAiTranslation(
        makeSvc({
          apiFormat: "ollama",
          baseUrl: `${baseUrl}/ollama`,
          authMode: "none",
          apiKey: "",
        }),
        "Hi",
        "English",
        "Portuguese"
      ),
      "Ollama local output"
    );

    assert.equal(
      await runAiTranslation(
        makeSvc({ apiFormat: "cohere", baseUrl: `${baseUrl}/cohere` }),
        "Hi",
        "English",
        "Portuguese"
      ),
      "Cohere translated text"
    );

    assert.equal(
      await runAiTranslation(
        makeSvc({
          apiFormat: "custom-http",
          baseUrl: `${baseUrl}/custom/json`,
          authMode: "none",
          customHttp: {
            method: "POST",
            contentType: "application/json",
            bodyTemplate: '{"q":"{{text}}","to":"{{target_lang}}"}',
            responsePath: "data.output",
            responseType: "json-text",
          },
        }),
        "Hi",
        "English",
        "Portuguese"
      ),
      "Custom JSON extracted"
    );

    assert.equal(
      await runAiTranslation(
        makeSvc({
          apiFormat: "custom-http",
          baseUrl: `${baseUrl}/custom/raw`,
          authMode: "none",
          customHttp: {
            method: "POST",
            contentType: "application/json",
            bodyTemplate: '{"q":"{{text}}"}',
            responsePath: "",
            responseType: "raw-text",
          },
        }),
        "Hi",
        "English",
        "Portuguese"
      ),
      "Custom raw text output"
    );
  });
});

describe("aiEngine — 2. Web Search & AI Dictionary (all formats + XSS safety)", () => {
  it("supports tavily, perplexity, brave-search, serper, exa, jina-search, searxng, gemini-search, openai-web-search, llm dictionary, and custom-http", async () => {
    const tavily = await runAiWebSearch(
      makeSvc({ capability: "web_search", apiFormat: "tavily", baseUrl: `${baseUrl}/tavily` }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(tavily.sources.length, 1);
    assert.match(tavily.html, /<strong>answer<\/strong>/);

    const perplexity = await runAiWebSearch(
      makeSvc({ capability: "web_search", apiFormat: "perplexity", baseUrl: `${baseUrl}/perplexity` }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(perplexity.answer, "Perplexity grounded answer.");
    assert.equal(perplexity.sources[0]?.url, "https://example.com/docs");

    const brave = await runAiWebSearch(
      makeSvc({
        capability: "web_search",
        apiFormat: "brave-search",
        baseUrl: `${baseUrl}/brave`,
        authMode: "subscription-token",
      }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(lastRequest?.headers["x-subscription-token"], "test-key-123");
    assert.equal(brave.sources[0]?.title, "Brave Result");

    const serper = await runAiWebSearch(
      makeSvc({
        capability: "web_search",
        apiFormat: "serper",
        baseUrl: `${baseUrl}/serper`,
        authMode: "x-api-key",
      }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(serper.answer, "Serper direct answer");
    assert.equal(serper.sources[0]?.url, "https://serper.dev");

    const exa = await runAiWebSearch(
      makeSvc({ capability: "web_search", apiFormat: "exa", baseUrl: `${baseUrl}/exa`, authMode: "x-api-key" }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(exa.sources[0]?.title, "Exa Semantic");

    const jina = await runAiWebSearch(
      makeSvc({ capability: "web_search", apiFormat: "jina-search", baseUrl: `${baseUrl}/jina` }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(jina.sources[0]?.title, "Jina Doc");

    const searxng = await runAiWebSearch(
      makeSvc({ capability: "web_search", apiFormat: "searxng", baseUrl: `${baseUrl}/searxng`, authMode: "none" }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(searxng.answer, "SearXNG instant answer");
    assert.equal(searxng.sources[0]?.url, "https://searx.space");

    const gemSearch = await runAiWebSearch(
      makeSvc({ capability: "web_search", apiFormat: "gemini-search", baseUrl: `${baseUrl}/gemini`, authMode: "query-key" }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(gemSearch.answer, "Gemini grounded search answer.");
    assert.equal(gemSearch.sources[0]?.title, "MDN Web Docs");

    const oaiSearch = await runAiWebSearch(
      makeSvc({ capability: "web_search", apiFormat: "openai-web-search" }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(oaiSearch.answer, "OpenAI web search summary.");
    assert.equal(oaiSearch.sources[0]?.url, "https://openai.com/research");

    const aiDict = await runAiWebSearch(
      makeSvc({ capability: "web_search", apiFormat: "openai-chat" }),
      "serendipity",
      "Portuguese"
    );
    assert.equal(aiDict.answer, "Olá mundo");

    const customWs = await runAiWebSearch(
      makeSvc({
        capability: "web_search",
        apiFormat: "custom-http",
        baseUrl: `${baseUrl}/custom/json`,
        authMode: "none",
        customHttp: {
          method: "POST",
          contentType: "application/json",
          bodyTemplate: '{"query":"{{query}}"}',
          responsePath: "data.output",
          responseType: "json-text",
        },
      }),
      "Hibi",
      "Portuguese"
    );
    assert.equal(customWs.answer, "Custom JSON extracted");
  });

  it("escapes untrusted HTML and neutralizes javascript: URLs in Web Search output", async () => {
    const res = await runAiWebSearch(
      makeSvc({ capability: "web_search", apiFormat: "tavily", baseUrl: `${baseUrl}/tavily-xss` }),
      "xss",
      "Portuguese"
    );
    assert.equal(res.html.includes("<script>"), false);
    assert.equal(res.html.includes("<img "), false);
    assert.equal(res.html.includes('href="javascript:'), false);
    assert.ok(res.html.includes("&lt;script&gt;"));
    assert.ok(res.html.includes('href="#"'));
  });
});

describe("aiEngine — 3. Image Recognition / OCR (all formats)", () => {
  const samplePngB64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

  it("supports multimodal LLMs and dedicated OCR APIs", async () => {
    assert.equal(
      await runAiOcr(makeSvc({ capability: "ocr", apiFormat: "openai-chat" }), samplePngB64, "image/png", "eng"),
      "OCR from OpenAI Vision"
    );
    assert.equal(
      await runAiOcr(makeSvc({ capability: "ocr", apiFormat: "openai-responses" }), samplePngB64, "image/png", "eng"),
      "Responses API output"
    );
    assert.equal(
      await runAiOcr(
        makeSvc({ capability: "ocr", apiFormat: "anthropic", baseUrl: `${baseUrl}/anthropic`, authMode: "x-api-key" }),
        samplePngB64,
        "image/png",
        "eng"
      ),
      "Claude response text"
    );
    assert.equal(
      await runAiOcr(
        makeSvc({ capability: "ocr", apiFormat: "gemini", baseUrl: `${baseUrl}/gemini`, authMode: "query-key" }),
        samplePngB64,
        "image/png",
        "eng"
      ),
      "Gemini output text"
    );
    assert.equal(
      await runAiOcr(
        makeSvc({ capability: "ocr", apiFormat: "ollama", baseUrl: `${baseUrl}/ollama`, authMode: "none" }),
        samplePngB64,
        "image/png",
        "eng"
      ),
      "Ollama local output"
    );
    assert.equal(
      await runAiOcr(
        makeSvc({ capability: "ocr", apiFormat: "mistral-ocr", baseUrl: `${baseUrl}/mistral` }),
        samplePngB64,
        "image/png",
        "eng"
      ),
      "Page 1 OCR\n\nPage 2 OCR"
    );
    assert.equal(
      await runAiOcr(
        makeSvc({ capability: "ocr", apiFormat: "google-vision", baseUrl: `${baseUrl}/gvision`, authMode: "query-key" }),
        samplePngB64,
        "image/png",
        "eng"
      ),
      "Google Vision OCR text"
    );
    assert.equal(
      await runAiOcr(
        makeSvc({ capability: "ocr", apiFormat: "azure-vision", authMode: "ocp-apim-key" }),
        samplePngB64,
        "image/png",
        "eng"
      ),
      "Azure line 1\nAzure line 2"
    );
    assert.equal(lastRequest?.headers["ocp-apim-subscription-key"], "test-key-123");

    assert.equal(
      await runAiOcr(
        makeSvc({ capability: "ocr", apiFormat: "ocr-space", baseUrl: `${baseUrl}/ocrspace`, authMode: "none" }),
        samplePngB64,
        "image/png",
        "por"
      ),
      "OCR Space extracted text"
    );
    assert.equal(
      await runAiOcr(
        makeSvc({
          capability: "ocr",
          apiFormat: "custom-http",
          baseUrl: `${baseUrl}/custom/json`,
          authMode: "none",
          customHttp: {
            method: "POST",
            contentType: "application/json",
            bodyTemplate: '{"image":"{{image_base64}}"}',
            responsePath: "data.output",
            responseType: "json-text",
          },
        }),
        samplePngB64,
        "image/png",
        "eng"
      ),
      "Custom JSON extracted"
    );
  });
});

describe("aiEngine — 4. Speech-to-Text / STT (all formats)", () => {
  const wavBytes = pcm16ToWav(new Uint8Array(64), 16000, 1);

  it("supports openai-whisper, deepgram, assemblyai, gemini-audio, elevenlabs-stt, azure-speech-stt, and custom-http", async () => {
    assert.equal(
      await runAiStt(makeSvc({ capability: "stt", apiFormat: "openai-whisper" }), wavBytes, "audio/wav", "pt-BR"),
      "Whisper transcribed speech"
    );

    assert.equal(
      await runAiStt(
        makeSvc({ capability: "stt", apiFormat: "deepgram", baseUrl: `${baseUrl}/deepgram`, authMode: "token" }),
        wavBytes,
        "audio/wav",
        "pt-BR"
      ),
      "Deepgram transcribed speech"
    );
    assert.equal(lastRequest?.headers["authorization"], "Token test-key-123");

    assert.equal(
      await runAiStt(
        makeSvc({
          capability: "stt",
          apiFormat: "assemblyai",
          baseUrl: `${baseUrl}/assembly`,
          authMode: "header-custom",
          authHeaderName: "Authorization",
        }),
        wavBytes,
        "audio/wav",
        "pt-BR"
      ),
      "AssemblyAI final transcript"
    );

    assert.equal(
      await runAiStt(
        makeSvc({ capability: "stt", apiFormat: "gemini-audio", baseUrl: `${baseUrl}/gemini`, authMode: "query-key" }),
        wavBytes,
        "audio/wav",
        "pt-BR"
      ),
      "Gemini output text"
    );

    assert.equal(
      await runAiStt(
        makeSvc({ capability: "stt", apiFormat: "elevenlabs-stt", baseUrl: `${baseUrl}/eleven`, authMode: "xi-api-key" }),
        wavBytes,
        "audio/wav",
        "pt-BR"
      ),
      "ElevenLabs Scribe transcript"
    );
    assert.equal(lastRequest?.headers["xi-api-key"], "test-key-123");

    assert.equal(
      await runAiStt(
        makeSvc({ capability: "stt", apiFormat: "azure-speech-stt", authMode: "ocp-apim-key" }),
        wavBytes,
        "audio/wav",
        "pt-BR"
      ),
      "Azure Speech transcript"
    );

    assert.equal(
      await runAiStt(
        makeSvc({
          capability: "stt",
          apiFormat: "custom-http",
          baseUrl: `${baseUrl}/custom/json`,
          authMode: "none",
          customHttp: {
            method: "POST",
            contentType: "application/json",
            bodyTemplate: '{"audio":"{{audio_base64}}"}',
            responsePath: "data.output",
            responseType: "json-text",
          },
        }),
        wavBytes,
        "audio/wav",
        "pt-BR"
      ),
      "Custom JSON extracted"
    );
  });
});

describe("aiEngine — 5. Text-to-Speech / TTS (all formats)", () => {
  it("supports openai-tts, elevenlabs-tts, gemini-tts (PCM->WAV), google-cloud-tts, azure-speech-tts (SSML), cartesia-tts, and custom-http", async () => {
    const oaiTts = await runAiTts(
      makeSvc({ capability: "tts", apiFormat: "openai-tts", voice: "nova", speechSpeed: 1.0 }),
      "Hello",
      "en-US",
      true
    );
    assert.deepEqual(Array.from(oaiTts.audioBytes), [0x49, 0x44, 0x33, 0x03]);
    const oaiBody = JSON.parse(lastRequest?.bodyText ?? "{}") as { speed?: number; voice?: string };
    assert.equal(oaiBody.voice, "nova");
    assert.equal(oaiBody.speed, 0.78);

    const elevenTts = await runAiTts(
      makeSvc({
        capability: "tts",
        apiFormat: "elevenlabs-tts",
        baseUrl: `${baseUrl}/eleven`,
        authMode: "xi-api-key",
        voice: "voice_abc",
      }),
      "Hello",
      "en-US",
      false
    );
    assert.equal(elevenTts.audioBytes.byteLength, 4);
    assert.ok(lastRequest?.url.includes("/text-to-speech/voice_abc"));

    const gemTts = await runAiTts(
      makeSvc({ capability: "tts", apiFormat: "gemini-tts", baseUrl: `${baseUrl}/gemini`, authMode: "query-key" }),
      "Hello",
      "en-US",
      false
    );
    assert.equal(gemTts.mimeType, "audio/wav");
    assert.equal(gemTts.audioBytes.byteLength, 48);
    assert.equal(Buffer.from(gemTts.audioBytes.subarray(0, 4)).toString("ascii"), "RIFF");

    const gCloudTts = await runAiTts(
      makeSvc({ capability: "tts", apiFormat: "google-cloud-tts", baseUrl: `${baseUrl}/gtts`, authMode: "query-key" }),
      "Hello",
      "pt-BR",
      false
    );
    assert.deepEqual(Array.from(gCloudTts.audioBytes), [0x11, 0x22, 0x33]);

    const azureTts = await runAiTts(
      makeSvc({
        capability: "tts",
        apiFormat: "azure-speech-tts",
        baseUrl: `${baseUrl}/azure-tts`,
        authMode: "ocp-apim-key",
        voice: "pt-BR-FranciscaNeural",
      }),
      "A < B & C",
      "pt-BR",
      false
    );
    assert.deepEqual(Array.from(azureTts.audioBytes), [0xaa, 0xbb, 0xcc]);
    assert.ok(lastRequest?.bodyText.includes("A &lt; B &amp; C"));

    const cartesiaTts = await runAiTts(
      makeSvc({
        capability: "tts",
        apiFormat: "cartesia-tts",
        baseUrl: `${baseUrl}/cartesia`,
        authMode: "x-api-key",
      }),
      "Hello",
      "en-US",
      false
    );
    assert.equal(cartesiaTts.mimeType, "audio/wav");
    assert.equal(lastRequest?.headers["cartesia-version"], "2024-06-10");

    const customBin = await runAiTts(
      makeSvc({
        capability: "tts",
        apiFormat: "custom-http",
        baseUrl: `${baseUrl}/custom/audio-bin`,
        authMode: "none",
        customHttp: {
          method: "POST",
          contentType: "application/json",
          bodyTemplate: '{"text":"{{text}}"}',
          responsePath: "",
          responseType: "binary-audio",
        },
      }),
      "Hello",
      "en-US",
      false
    );
    assert.deepEqual(Array.from(customBin.audioBytes), [0xde, 0xad, 0xbe, 0xef]);

    const customB64 = await runAiTts(
      makeSvc({
        capability: "tts",
        apiFormat: "custom-http",
        baseUrl: `${baseUrl}/custom/audio-b64`,
        authMode: "none",
        customHttp: {
          method: "POST",
          contentType: "application/json",
          bodyTemplate: '{"text":"{{text}}"}',
          responsePath: "audio.base64",
          responseType: "json-audio-base64",
        },
      }),
      "Hello",
      "en-US",
      false
    );
    assert.deepEqual(Array.from(customB64.audioBytes), [0xca, 0xfe]);
  });
});

describe("aiEngine — 6. Model discovery & live connection test", () => {
  it("fetches models from OpenAI, Ollama, Gemini, and Anthropic", async () => {
    assert.deepEqual(await fetchAiModels(makeSvc({ apiFormat: "openai-chat" })), [
      "gpt-4.1",
      "gpt-4o-mini",
    ]);
    assert.deepEqual(
      await fetchAiModels(makeSvc({ apiFormat: "ollama", baseUrl: `${baseUrl}/ollama`, authMode: "none" })),
      ["llama3.2:latest", "qwen2.5:7b"]
    );
    assert.deepEqual(
      await fetchAiModels(makeSvc({ apiFormat: "gemini", baseUrl: `${baseUrl}/gemini`, authMode: "query-key" })),
      ["gemini-2.5-flash", "gemini-2.5-pro"]
    );
    assert.deepEqual(
      await fetchAiModels(makeSvc({ apiFormat: "anthropic", baseUrl: `${baseUrl}/anthropic`, authMode: "x-api-key" })),
      ["claude-sonnet-4-5", "claude-haiku-4-5"]
    );
  });

  it("tests connection across all 5 capabilities and surfaces HTTP 401 diagnostics", async () => {
    const trOk = await testAiService(makeSvc({ capability: "translation", apiFormat: "openai-chat" }));
    assert.equal(trOk.ok, true);
    assert.equal(trOk.statusCode, 200);
    assert.ok(trOk.latencyMs >= 0);

    const wsOk = await testAiService(
      makeSvc({ capability: "web_search", apiFormat: "tavily", baseUrl: `${baseUrl}/tavily` })
    );
    assert.equal(wsOk.ok, true);

    const ocrOk = await testAiService(
      makeSvc({ capability: "ocr", apiFormat: "mistral-ocr", baseUrl: `${baseUrl}/mistral` })
    );
    assert.equal(ocrOk.ok, true);

    const sttOk = await testAiService(
      makeSvc({ capability: "stt", apiFormat: "openai-whisper" })
    );
    assert.equal(sttOk.ok, true);

    const ttsOk = await testAiService(
      makeSvc({ capability: "tts", apiFormat: "openai-tts" })
    );
    assert.equal(ttsOk.ok, true);

    const err401 = await testAiService(
      makeSvc({ capability: "translation", apiFormat: "openai-chat", baseUrl: `${baseUrl}/unauthorized` })
    );
    assert.equal(err401.ok, false);
    assert.equal(err401.statusCode, 401);
    assert.match(err401.message, /401/);
  });
});
