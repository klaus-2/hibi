import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  REWRITE_STYLE_OPTIONS,
  SUMMARY_LENGTH_OPTIONS,
  TransformCache,
  buildTransformPrompts,
  computeTransformMetrics,
  isLlmTransformCapable,
  runLocalRewrite,
  runLocalSummarize,
  runLocalTextTransform,
  sanitizeTransformOutput,
  type RewriteStyle,
  type SummaryLength,
} from "./textTransform";
import { runAiTextTransform } from "./aiEngine";
import type { AiServiceConfig } from "../types/ai";

function makeMockAiService(overrides: Partial<AiServiceConfig> = {}): AiServiceConfig {
  return {
    id: "ai-test-1",
    numericId: 10001,
    name: "OpenAI Test",
    provider: "OpenAI",
    capability: "translation",
    apiFormat: "openai-chat",
    enabled: true,
    baseUrl: "https://api.openai.com/v1",
    apiKey: "sk-test-key",
    authMode: "bearer",
    model: "gpt-4o-mini",
    customHeaders: [],
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

describe("textTransform — prompts, sanitizer & metrics", () => {
  it("builds strict prompts for all 3 summary lengths and all 5 rewrite styles", () => {
    const lengths: SummaryLength[] = ["short", "medium", "long"];
    assert.equal(SUMMARY_LENGTH_OPTIONS.length, 3);
    for (const len of lengths) {
      const p = buildTransformPrompts({
        text: "Sample input paragraph.",
        mode: "summarize",
        summaryLength: len,
        languageName: "Portuguese",
      });
      assert.match(p.systemPrompt, new RegExp(len, "i"));
      assert.match(p.systemPrompt, /Portuguese/i);
      assert.equal(p.userText, "Sample input paragraph.");
    }

    const styles: RewriteStyle[] = ["formal", "casual", "concise", "detailed", "simplified"];
    assert.equal(REWRITE_STYLE_OPTIONS.length, 5);
    for (const st of styles) {
      const p = buildTransformPrompts({
        text: "Sample rewrite input.",
        mode: "rewrite",
        rewriteStyle: st,
        languageName: "English",
      });
      assert.match(p.systemPrompt, new RegExp(st, "i"));
      assert.match(p.systemPrompt, /English/i);
    }
  });

  it("sanitizes markdown fences, LLM preambles, and outer quotes cleanly", () => {
    assert.equal(
      sanitizeTransformOutput("```text\nHere is the summary:\nClear concise summary.\n```"),
      "Clear concise summary."
    );
    assert.equal(
      sanitizeTransformOutput('Resumo curto: "A arquitetura paralela reduz atrasos."'),
      "A arquitetura paralela reduz atrasos."
    );
  });

  it("computes accurate word count deltas and reading time", () => {
    const m = computeTransformMetrics(
      "one two three four five six seven eight nine ten",
      "one two three four"
    );
    assert.equal(m.inputWords, 10);
    assert.equal(m.outputWords, 4);
    assert.equal(m.deltaPercent, -60);
    assert.ok(m.readingTimeSeconds >= 1);
  });
});

describe("textTransform — offline extractive summarizer & 5-style rewriter", () => {
  const sampleParagraph = [
    "Modern parallel translation engines dramatically improve accuracy by querying multiple providers at the same time.",
    "Each provider runs inside an isolated supervisor scope with a strict 30-second timeout so one stalled endpoint never blocks siblings.",
    "Furthermore, generation counters guarantee that late responses from previous requests are discarded safely.",
    "In addition, word-level diff highlighting helps editors spot subtle terminology choices in seconds.",
    "In conclusion, combining parallel execution with structured concurrency delivers reliable results for demanding multilingual workflows.",
  ].join(" ");

  it("produces monotonically growing summaries for short < medium < long", () => {
    const shortOut = runLocalSummarize(sampleParagraph, "short");
    const mediumOut = runLocalSummarize(sampleParagraph, "medium");
    const longOut = runLocalSummarize(sampleParagraph, "long");

    assert.ok(shortOut.length > 20, "short summary should be non-empty");
    assert.ok(shortOut.length < mediumOut.length, "short should be shorter than medium");
    assert.ok(mediumOut.length < longOut.length, "medium should be shorter than long");
    assert.ok(longOut.length <= sampleParagraph.length + 4);
  });

  it("transforms text distinctly across all 5 rewrite styles (EN & PT)", () => {
    const enCasualInput =
      "Hey guys, we can't fix a lot of bugs in order to basically utilize the complex methodology simultaneously, because it's super slow and requires optimization.";
    const formal = runLocalRewrite(enCasualInput, "formal");
    const casual = runLocalRewrite(
      "Therefore, we cannot utilize approximately ten servers; however, we will demonstrate the results.",
      "casual"
    );
    const concise = runLocalRewrite(enCasualInput, "concise");
    const detailed = runLocalRewrite("Fast architecture improves accuracy.", "detailed");
    const simplified = runLocalRewrite(
      "We must utilize an optimization methodology to facilitate simultaneous implementation of the architecture, and mitigate latency across distributed nodes.",
      "simplified"
    );

    assert.match(formal, /cannot/i);
    assert.match(formal, /numerous/i);
    assert.match(casual, /can't/i);
    assert.match(casual, /\bso\b/i);
    assert.ok(concise.length < enCasualInput.length, "concise rewrite should shorten filler");
    assert.ok(detailed.length > "Fast architecture improves accuracy.".length);
    assert.match(simplified, /\buse\b/i);
    assert.match(simplified, /\bmethod\b/i);

    const ptFormal = runLocalTextTransform({
      text: "Oi, a gente tá trabalhando pra melhorar a coisa toda!",
      mode: "rewrite",
      rewriteStyle: "formal",
    });
    assert.match(ptFormal, /nós/i);
    assert.match(ptFormal, /está/i);
    assert.match(ptFormal, /para/i);
  });
});

describe("textTransform — LRU cache & BYOK capability routing", () => {
  it("caches transform variants with LRU eviction and distinct keys per style/length", () => {
    const cache = new TransformCache(2);
    const k1 = TransformCache.makeKey({
      providerKey: "local",
      target: "translation",
      mode: "rewrite",
      variant: "formal",
      languageName: "Portuguese",
      text: "Hello",
    });
    const k2 = TransformCache.makeKey({
      providerKey: "local",
      target: "translation",
      mode: "rewrite",
      variant: "casual",
      languageName: "Portuguese",
      text: "Hello",
    });
    const k3 = TransformCache.makeKey({
      providerKey: "local",
      target: "translation",
      mode: "summarize",
      variant: "short",
      languageName: "Portuguese",
      text: "Hello",
    });

    cache.set(k1, { output: "Out 1", engineLabel: "Local", isAi: false });
    cache.set(k2, { output: "Out 2", engineLabel: "Local", isAi: false });
    // Touch k1 so k2 becomes least-recently-used
    assert.equal(cache.get(k1)?.output, "Out 1");
    cache.set(k3, { output: "Out 3", engineLabel: "Local", isAi: false });

    assert.equal(cache.size, 2);
    assert.equal(cache.get(k2), undefined);
    assert.equal(cache.get(k1)?.output, "Out 1");
    assert.equal(cache.get(k3)?.output, "Out 3");
  });

  it("filters only LLM-capable BYOK services and executes runAiTextTransform cleanly", async () => {
    const llmSvc = makeMockAiService({ apiFormat: "openai-chat", enabled: true });
    const ttsSvc = makeMockAiService({ id: "tts-1", apiFormat: "openai-tts", capability: "tts" });
    const disabledSvc = makeMockAiService({ id: "off-1", enabled: false });

    assert.equal(isLlmTransformCapable(llmSvc), true);
    assert.equal(isLlmTransformCapable(ttsSvc), false);
    assert.equal(isLlmTransformCapable(disabledSvc), false);

    let capturedBody = "";
    const out = await runAiTextTransform(
      llmSvc,
      {
        text: "Original paragraph for rewriting.",
        mode: "rewrite",
        rewriteStyle: "concise",
        languageName: "English",
      },
      {
        fetchImpl: async (_url, init) => {
          capturedBody = String(init?.body ?? "");
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Rewritten text: "Concise paragraph."' } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        },
      }
    );

    assert.equal(out, "Concise paragraph.");
    assert.match(capturedBody, /CONCISE/i);
  });
});
