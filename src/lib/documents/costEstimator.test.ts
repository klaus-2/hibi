import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateDocumentTranslationCost,
  formatUsdEstimate,
  resolveProviderPricing,
} from "./costEstimator";
import { DEFAULT_DOCUMENT_OPTIONS, type ParsedDocument } from "@/types/documents";
import type { ServiceMeta } from "@/types/hibi";

const SAMPLE_DOC: ParsedDocument = {
  id: "doc-test",
  fileName: "contract.docx",
  fileSize: 4200,
  format: "docx",
  warnings: [],
  segments: [
    {
      id: "seg-1",
      index: 0,
      sourceText: "All distributed translations verify cryptographic checksums before indexing.",
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel: "Paragraph 1",
      kind: "paragraph",
    },
    {
      id: "seg-2",
      index: 1,
      sourceText: "https://hibi.app/docs/security",
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel: "Paragraph 2",
      kind: "paragraph",
    },
    {
      id: "seg-3",
      index: 2,
      sourceText: "All distributed translations verify cryptographic checksums before indexing.",
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel: "Paragraph 3",
      kind: "paragraph",
    },
  ],
};

function makeService(
  overrides: Partial<ServiceMeta> & { id: number; name: string }
): ServiceMeta {
  return {
    folder_name: overrides.name,
    info: "",
    capabilities: 1,
    icon_data_url: null,
    supported_languages: [],
    ...overrides,
  };
}

test("costEstimator — prices OpenAI/Anthropic/Gemini/DeepL vs free native & local engines accurately", () => {
  const freeGoogle = makeService({ id: 1, name: "Google Translate", is_ai: false });
  assert.equal(resolveProviderPricing(freeGoogle).unit, "free");

  const gpt4oMini = makeService({
    id: 10001,
    name: "OpenAI",
    is_ai: true,
    ai_provider: "openai",
    ai_model: "gpt-4o-mini",
  });
  const pricing = resolveProviderPricing(gpt4oMini);
  assert.equal(pricing.unit, "per-1m-tokens");
  assert.equal(pricing.inputUsdPer1M, 0.15);
  assert.equal(pricing.outputUsdPer1M, 0.6);

  const ollama = makeService({
    id: 10002,
    name: "Ollama Local",
    is_ai: true,
    ai_provider: "ollama",
    ai_model: "qwen2.5:14b",
  });
  assert.equal(resolveProviderPricing(ollama).unit, "free");

  const deeplByok = makeService({
    id: 10003,
    name: "DeepL Pro API",
    is_ai: true,
    ai_provider: "deepl",
    ai_model: "deepl-pro",
  });
  assert.equal(resolveProviderPricing(deeplByok).unit, "per-1m-chars");
  assert.equal(resolveProviderPricing(deeplByok).inputUsdPer1M, 25);

  const o3Mini = resolveProviderPricing(
    makeService({
      id: 10006,
      name: "OpenAI",
      is_ai: true,
      ai_provider: "openai",
      ai_model: "o3-mini",
    })
  );
  assert.equal(o3Mini.id, "openai-o-mini");
  assert.equal(o3Mini.inputUsdPer1M, 1.1);
  assert.equal(o3Mini.outputUsdPer1M, 4.4);
  assert.equal(o3Mini.isEstimatedFallback, false);

  const o4Mini = resolveProviderPricing(
    makeService({
      id: 10007,
      name: "OpenAI",
      is_ai: true,
      ai_provider: "openai",
      ai_model: "o4-mini-2026-04",
    })
  );
  assert.equal(o4Mini.id, "openai-o-mini");
  assert.equal(o4Mini.inputUsdPer1M, 1.1);
  assert.equal(o4Mini.outputUsdPer1M, 4.4);

  const gpt4o = resolveProviderPricing(
    makeService({
      id: 10008,
      name: "OpenAI",
      is_ai: true,
      ai_provider: "openai",
      ai_model: "gpt-4o",
    })
  );
  assert.equal(gpt4o.id, "openai-gpt-4o");
  assert.equal(gpt4o.inputUsdPer1M, 2.5);
  assert.equal(gpt4o.outputUsdPer1M, 10.0);

  const claudeSonnet = resolveProviderPricing(
    makeService({
      id: 10009,
      name: "Anthropic",
      is_ai: true,
      ai_provider: "anthropic",
      ai_model: "claude-sonnet-4-5",
    })
  );
  assert.equal(claudeSonnet.id, "claude-sonnet");
  assert.equal(claudeSonnet.inputUsdPer1M, 3.0);
  assert.equal(claudeSonnet.outputUsdPer1M, 15.0);
  assert.equal(claudeSonnet.isEstimatedFallback, false);

  const claudeHaiku = resolveProviderPricing(
    makeService({
      id: 10010,
      name: "Anthropic",
      is_ai: true,
      ai_provider: "anthropic",
      ai_model: "claude-3-5-haiku",
    })
  );
  assert.equal(claudeHaiku.id, "claude-haiku");
  assert.equal(claudeHaiku.inputUsdPer1M, 0.8);
  assert.equal(claudeHaiku.outputUsdPer1M, 4.0);

  const claudeOpus = resolveProviderPricing(
    makeService({
      id: 10011,
      name: "Anthropic",
      is_ai: true,
      ai_provider: "anthropic",
      ai_model: "claude-opus-4",
    })
  );
  assert.equal(claudeOpus.id, "claude-opus");
  assert.equal(claudeOpus.inputUsdPer1M, 15.0);
  assert.equal(claudeOpus.outputUsdPer1M, 75.0);

  const unknownAnthropic = resolveProviderPricing(
    makeService({
      id: 10012,
      name: "Anthropic Custom",
      is_ai: true,
      ai_provider: "anthropic",
      ai_model: "claude-instant-next",
    })
  );
  assert.equal(unknownAnthropic.id, "byok-generic-llm");
  assert.equal(unknownAnthropic.isEstimatedFallback, true);
});

test("costEstimator — excludes skipped URLs, deduplicates/subtracts cached segments, and computes USD cost", () => {
  const claudeSonnet = makeService({
    id: 10005,
    name: "Claude Sonnet",
    is_ai: true,
    ai_provider: "anthropic",
    ai_model: "claude-sonnet-4",
  });

  const est = estimateDocumentTranslationCost({
    doc: SAMPLE_DOC,
    service: claudeSonnet,
    options: { ...DEFAULT_DOCUMENT_OPTIONS, skipCodeAndUrls: true },
    targetLangCode: "pt",
  });

  // seg-2 is URL (skipped), seg-3 duplicates seg-1 (cached in-doc) -> only 1 billable segment!
  assert.equal(est.totalSegments, 3);
  assert.equal(est.skippedSegments, 1);
  assert.equal(est.cachedSegments, 1);
  assert.equal(est.billableSegments, 1);
  assert.equal(est.estimatedApiCalls, 1);
  assert.ok(est.inputTokens > 0);
  assert.ok(est.estimatedTotalCostUsd > 0);
  assert.ok(est.savedCostUsdFromCache > 0);

  // If external local cache already has seg-1, billableSegments drops to 0!
  const allCached = estimateDocumentTranslationCost({
    doc: SAMPLE_DOC,
    service: claudeSonnet,
    options: { ...DEFAULT_DOCUMENT_OPTIONS, skipCodeAndUrls: true },
    targetLangCode: "pt",
    isTextCached: () => true,
  });
  assert.equal(allCached.billableSegments, 0);
  assert.equal(allCached.estimatedTotalCostUsd, 0);
  assert.equal(formatUsdEstimate(0, "Grátis"), "Grátis");
  assert.equal(formatUsdEstimate(0.00004, "Grátis"), "< $0.0001");
  assert.equal(formatUsdEstimate(0.0042, "Grátis"), "$0.0042");
});

test("costEstimator — preserves DeepL per-1m-chars on custom override, honors explicit $0, and skips external cache when glossary is active", async () => {
  const { runDocumentTranslation } = await import("./translationEngine");
  const deeplByok = makeService({
    id: 10003,
    name: "DeepL Pro API",
    is_ai: true,
    ai_provider: "deepl",
    ai_model: "deepl-pro",
  });
  const customDeepL = resolveProviderPricing(deeplByok, { inputUsdPer1M: 18, outputUsdPer1M: 5 });
  assert.equal(customDeepL.unit, "per-1m-chars");
  assert.equal(customDeepL.inputUsdPer1M, 18);
  assert.equal(customDeepL.outputUsdPer1M, 0);

  const zeroOverride = resolveProviderPricing(deeplByok, { inputUsdPer1M: 0, outputUsdPer1M: 0 });
  assert.equal(zeroOverride.unit, "free");

  // With non-empty glossary, external cache must not reduce billable segments
  const withGlossary = estimateDocumentTranslationCost({
    doc: SAMPLE_DOC,
    service: deeplByok,
    options: {
      ...DEFAULT_DOCUMENT_OPTIONS,
      glossary: [{ id: "g1", source: "Hibi", target: "Hibi", caseSensitive: true }],
    },
    targetLangCode: "pt",
    isTextCached: () => true,
  });
  assert.equal(withGlossary.billableSegments, 1);

  // runDocumentTranslation actually hits external cache and skips API calls
  const extStore = new Map<string, string>([
    [SAMPLE_DOC.segments[0].sourceText, "Todas as traduções distribuídas verificam somas criptográficas."],
  ]);
  let apiInvocations = 0;
  const summary = await runDocumentTranslation({
    segments: SAMPLE_DOC.segments,
    options: { ...DEFAULT_DOCUMENT_OPTIONS, skipCodeAndUrls: true, glossary: [] },
    isAiEngine: true,
    translate: async () => {
      apiInvocations += 1;
      return "should-not-be-called";
    },
    lookupExternalCache: (text) => extStore.get(text) ?? null,
    storeExternalCache: (text, translated) => {
      extStore.set(text, translated);
    },
  });
  assert.equal(apiInvocations, 0);
  assert.equal(summary.cacheHits, 2);
  assert.equal(summary.translated, 2);
});
