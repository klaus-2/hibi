import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  NdjsonLineParser,
  SseEventParser,
  StreamTokenCoalescer,
  StreamingGlossaryProjector,
  extractProviderStreamDelta,
  supportsAiFormatStreaming,
} from "@/lib/streaming/sseParser";
import { runAiTranslationStream } from "@/lib/aiEngine";
import { ComparisonSupervisor, type ComparisonProviderDescriptor } from "@/lib/comparisonSupervisor";
import type { AiServiceConfig } from "@/types/ai";
import { prepareGlossaryForText } from "@/lib/glossary/glossaryEngine";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeService(overrides: Partial<AiServiceConfig> = {}): AiServiceConfig {
  return {
    id: "svc-stream-test",
    numericId: 10001,
    provider: "openai",
    name: "Test Stream AI",
    capability: "translation",
    apiFormat: "openai-chat",
    apiKey: "sk-test-token",
    authMode: "bearer",
    baseUrl: "https://api.example.com/v1",
    model: "gpt-5.4-mini",
    enabled: true,
    customHeaders: [],
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeChunkedStream(chunks: (Uint8Array | string)[], delayMs = 0): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let idx = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (idx >= chunks.length) {
        controller.close();
        return;
      }
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      const next = chunks[idx++];
      controller.enqueue(typeof next === "string" ? enc.encode(next) : next);
    },
  });
}

describe("sseParser — RFC 8895 SSE & NDJSON parsing", () => {
  it("handles UTF-8 multi-byte sequences split across arbitrary byte chunks, BOM, CRLF, and comments", () => {
    const parser = new SseEventParser();
    const enc = new TextEncoder();
    const payload = "\uFEFF: keep-alive comment\r\nevent: delta\r\nid: 42\r\ndata: Olá 🚀\r\ndata: mundo 日本語\r\n\r\n";
    const fullBytes = enc.encode(payload);

    // Feed 2 bytes at a time to intentionally split multi-byte UTF-8 emojis and CJK codepoints
    const events = [];
    for (let i = 0; i < fullBytes.byteLength; i += 2) {
      events.push(...parser.feedBytes(fullBytes.slice(i, i + 2)));
    }
    events.push(...parser.flush());

    assert.equal(events.length, 1);
    assert.equal(events[0].event, "delta");
    assert.equal(events[0].id, "42");
    assert.equal(events[0].data, "Olá 🚀\nmundo 日本語");
  });

  it("parses NDJSON lines incrementally with trailing remainder flushed cleanly", () => {
    const parser = new NdjsonLineParser();
    const lines = [
      ...parser.feedText('{"message":{"content":"Bon"}}\n{"message":{"co'),
      ...parser.feedText('ntent":"jour"}}\n{"done":true}'),
      ...parser.flush(),
    ];
    assert.equal(lines.length, 3);
    assert.equal(JSON.parse(lines[0]).message.content, "Bon");
    assert.equal(JSON.parse(lines[1]).message.content, "jour");
    assert.equal(JSON.parse(lines[2]).done, true);
  });

  it("extracts deltas and completion flags across all supported AI formats", () => {
    assert.equal(supportsAiFormatStreaming("openai-chat"), true);
    assert.equal(supportsAiFormatStreaming("anthropic"), true);
    assert.equal(supportsAiFormatStreaming("gemini"), true);
    assert.equal(supportsAiFormatStreaming("ollama"), true);
    assert.equal(supportsAiFormatStreaming("cohere"), true);
    assert.equal(supportsAiFormatStreaming("custom-http"), false);

    // OpenAI Chat
    assert.deepEqual(
      extractProviderStreamDelta(
        "openai-chat",
        "message",
        JSON.stringify({ choices: [{ delta: { content: "Olá" }, finish_reason: null }] })
      ),
      { delta: "Olá", done: false }
    );
    assert.deepEqual(extractProviderStreamDelta("openai-chat", "message", "[DONE]"), {
      delta: "",
      done: true,
    });

    // OpenAI Responses
    assert.deepEqual(
      extractProviderStreamDelta(
        "openai-responses",
        "response.output_text.delta",
        JSON.stringify({ type: "response.output_text.delta", delta: "Mundo" })
      ),
      { delta: "Mundo", done: false }
    );
    assert.deepEqual(
      extractProviderStreamDelta(
        "openai-responses",
        "response.completed",
        JSON.stringify({ type: "response.completed", response: { output_text: "Olá Mundo" } })
      ),
      { delta: "", done: true, fullTextFallback: "Olá Mundo" }
    );

    // Anthropic
    assert.deepEqual(
      extractProviderStreamDelta(
        "anthropic",
        "content_block_delta",
        JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Bonjour" },
        })
      ),
      { delta: "Bonjour", done: false }
    );
    assert.deepEqual(
      extractProviderStreamDelta("anthropic", "message_stop", JSON.stringify({ type: "message_stop" })),
      { delta: "", done: true }
    );

    // Gemini (ignores thought parts, emits text parts)
    assert.deepEqual(
      extractProviderStreamDelta(
        "gemini",
        "message",
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: "thinking...", thought: true },
                  { text: "Olá Gemini" },
                ],
              },
              finishReason: "STOP",
            },
          ],
        })
      ),
      { delta: "Olá Gemini", done: true }
    );

    // Ollama
    assert.deepEqual(
      extractProviderStreamDelta(
        "ollama",
        "message",
        JSON.stringify({ message: { content: "Local token" }, done: false })
      ),
      { delta: "Local token", done: false }
    );

    // Cohere v2
    assert.deepEqual(
      extractProviderStreamDelta(
        "cohere",
        "content-delta",
        JSON.stringify({
          type: "content-delta",
          delta: { message: { content: { text: "Cohere chunk" } } },
        })
      ),
      { delta: "Cohere chunk", done: false }
    );

    // Mid-stream provider error
    const errRes = extractProviderStreamDelta(
      "openai-chat",
      "error",
      JSON.stringify({ error: { message: "Rate limit exceeded" } })
    );
    assert.equal(errRes.done, true);
    assert.equal(errRes.error, "Rate limit exceeded");
  });
});

describe("StreamingGlossaryProjector & StreamTokenCoalescer", () => {
  it("holds back split glossary sentinel tokens until complete and restores live", () => {
    const plan = prepareGlossaryForText(
      "Use Hibi in production",
      {
        version: 1,
        enabled: true,
        entries: [
          {
            id: "g-1",
            source: "Hibi",
            target: "Hibi Engine",
            mode: "replace",
            fromLang: 0,
            toLang: 0,
            caseSensitive: false,
            wholeWord: true,
            enabled: true,
            createdAt: 1,
          },
        ],
      },
      { fromLang: 17, toLang: 44 }
    );
    assert.equal(plan.appliedCount, 1);
    const token = plan.matches[0].token;
    const part1 = token.slice(0, 3);
    const part2 = token.slice(3, 6);
    const part3 = token.slice(6);

    const projector = new StreamingGlossaryProjector(plan);

    assert.equal(projector.push("Use "), "Use ");
    assert.equal(projector.push(part1), "Use ");
    assert.equal(projector.push(part2), "Use ");
    assert.equal(projector.push(`${part3} em `), "Use Hibi Engine em ");
    assert.equal(projector.push("produção"), "Use Hibi Engine em produção");
    assert.equal(projector.finish(), "Use Hibi Engine em produção");
  });

  it("flushes first non-empty token synchronously (0ms TTFT overhead) and coalesces bursts", async () => {
    const flushed: { text: string; delta: string }[] = [];
    const coalescer = new StreamTokenCoalescer({
      fallbackIntervalMs: 15,
      onFlush: (text, delta) => {
        flushed.push({ text, delta });
      },
    });

    coalescer.push("Olá", "Olá");
    // First token must flush synchronously before any await
    assert.equal(flushed.length, 1);
    assert.deepEqual(flushed[0], { text: "Olá", delta: "Olá" });

    // Burst of 3 tokens should coalesce into a single flush
    coalescer.push("Olá ", " ");
    coalescer.push("Olá mun", "mun");
    coalescer.push("Olá mundo", "do");
    assert.equal(flushed.length, 1);

    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(flushed.length, 2);
    assert.deepEqual(flushed[1], { text: "Olá mundo", delta: " mundo" });
    coalescer.dispose();
  });
});

describe("runAiTranslationStream — end-to-end provider streaming & resilience", () => {
  it("streams OpenAI Chat SSE chunks with TTFT, chunk count, and accumulated text", async () => {
    globalThis.fetch = (async () => {
      const stream = makeChunkedStream(
        [
          'data: {"choices":[{"delta":{"content":"Olá "}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"mundo!"}}]}\n\n',
          "data: [DONE]\n\n",
        ],
        5
      );
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    }) as typeof fetch;

    const seenDeltas: string[] = [];
    const res = await runAiTranslationStream(
      makeService(),
      "Hello world!",
      "English",
      "Portuguese",
      {
        onDelta: ({ delta }) => {
          seenDeltas.push(delta);
        },
      },
      { resilience: { maxRetries: 0, timeoutMs: 5000 } }
    );

    assert.equal(res.streamed, true);
    assert.deepEqual(seenDeltas, ["Olá ", "mundo!"]);
    assert.equal(res.text, "Olá mundo!");
    assert.equal(res.chunkCount, 2);
    assert.ok(res.ttftMs !== null && res.ttftMs >= 1);
  });

  it("streams Gemini via streamGenerateContent?alt=sse", async () => {
    let seenUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seenUrl = String(input);
      const stream = makeChunkedStream([
        'data: {"candidates":[{"content":{"parts":[{"text":"Bom "}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"dia!"}]},"finishReason":"STOP"}]}\n\n',
      ]);
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    const chunks: string[] = [];
    const res = await runAiTranslationStream(
      makeService({
        id: "svc-gemini-stream",
        provider: "gemini",
        apiFormat: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        model: "gemini-2.5-flash",
      }),
      "Good morning!",
      "English",
      "Portuguese",
      { onDelta: ({ delta }) => chunks.push(delta) },
      { resilience: { maxRetries: 0, timeoutMs: 5000 } }
    );

    assert.match(seenUrl, /:streamGenerateContent\?alt=sse/);
    assert.deepEqual(chunks, ["Bom ", "dia!"]);
    assert.equal(res.text, "Bom dia!");
    assert.equal(res.streamed, true);
  });

  it("transparently falls back when a proxy ignores stream:true and returns application/json", async () => {
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Resposta JSON completa" } }],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }) as typeof fetch;

    const deltas: string[] = [];
    const res = await runAiTranslationStream(
      makeService({ id: "svc-json-fallback" }),
      "Full JSON response",
      "English",
      "Portuguese",
      { onDelta: ({ delta }) => deltas.push(delta) },
      { resilience: { maxRetries: 0, timeoutMs: 5000 } }
    );

    assert.equal(res.streamed, false);
    assert.equal(res.text, "Resposta JSON completa");
    assert.deepEqual(deltas, ["Resposta JSON completa"]);
  });

  it("aborts cleanly mid-stream when AbortSignal fires", async () => {
    const ac = new AbortController();
    globalThis.fetch = (async () => {
      let count = 0;
      const enc = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          count++;
          if (count === 1) {
            controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Primeiro"}}]}\n\n'));
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
          controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Nunca"}}]}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    const received: string[] = [];
    await assert.rejects(
      runAiTranslationStream(
        makeService({ id: "svc-abort-mid" }),
        "Cancel me",
        "English",
        "Portuguese",
        {
          onDelta: ({ delta }) => {
            received.push(delta);
            ac.abort();
          },
        },
        { resilience: { maxRetries: 0, timeoutMs: 5000 }, signal: ac.signal }
      ),
      (err: unknown) => err instanceof DOMException && err.name === "AbortError"
    );

    assert.deepEqual(received, ["Primeiro"]);
  });
});

describe("ComparisonSupervisor — live streaming cards & generation fencing", () => {
  const PROVIDERS: ComparisonProviderDescriptor[] = [
    { id: 10001, name: "Stream A", isAi: true, modelLabel: "model-a" },
    { id: 10002, name: "Stream B", isAi: true, modelLabel: "model-b" },
  ];

  it("updates cards progressively with streaming=true and ttftMs, then settles to SUCCESS", async () => {
    const observedStreamTexts: string[] = [];

    const supervisor = new ComparisonSupervisor({
      timeoutMs: 2000,
      executor: async (req, _signal, onProgress) => {
        onProgress?.({ text: "Olá ", delta: "Olá ", ttftMs: 120 });
        await new Promise((resolve) => setTimeout(resolve, 15));
        onProgress?.({ text: "Olá mundo", delta: "mundo", ttftMs: 120 });
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { translation: `Olá mundo (${req.serviceId})` };
      },
    });

    const unsub = supervisor.subscribe((snap) => {
      const cardA = snap.cards.find((c) => c.serviceId === 10001);
      if (cardA && cardA.status === "LOADING" && cardA.streaming) {
        observedStreamTexts.push(cardA.translation);
      }
    });

    const finalSnap = await supervisor.dispatch({
      text: "Hello world",
      fromLang: 17,
      toLang: 44,
      providers: PROVIDERS,
    });
    unsub();

    assert.ok(observedStreamTexts.includes("Olá "));
    assert.ok(observedStreamTexts.includes("Olá mundo"));
    const cardA = finalSnap.cards.find((c) => c.serviceId === 10001);
    assert.equal(cardA?.status, "SUCCESS");
    assert.equal(cardA?.streaming, false);
    assert.equal(cardA?.ttftMs, 120);
    assert.equal(cardA?.translation, "Olá mundo (10001)");
  });

  it("drops late streaming deltas from an older generation after a newer dispatch starts", async () => {
    const supervisor = new ComparisonSupervisor({
      timeoutMs: 2000,
      executor: async (req, _signal, onProgress) => {
        if (req.generation === 1) {
          await new Promise((resolve) => setTimeout(resolve, 60));
          onProgress?.({ text: "STALE_STREAM_CHUNK", delta: "STALE_STREAM_CHUNK", ttftMs: 60 });
          return { translation: "STALE_FINAL" };
        }
        onProgress?.({ text: "FRESH_STREAM", delta: "FRESH_STREAM", ttftMs: 10 });
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { translation: "FRESH_FINAL" };
      },
    });

    const gen1 = supervisor.dispatch({
      text: "First",
      fromLang: 17,
      toLang: 44,
      providers: [PROVIDERS[0]],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const gen2Snap = await supervisor.dispatch({
      text: "Second",
      fromLang: 17,
      toLang: 44,
      providers: [PROVIDERS[0]],
    });
    await gen1;
    await new Promise((resolve) => setTimeout(resolve, 80));

    const latest = supervisor.getSnapshot();
    assert.equal(gen2Snap.generation, 2);
    assert.equal(latest.cards[0].translation, "FRESH_FINAL");
    assert.equal(latest.cards[0].streaming, false);
  });
});
