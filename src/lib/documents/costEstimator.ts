import {
  DOC_BATCH_LIMITS,
  detectSkipReason,
  packTranslationBatches,
} from "@/lib/documents/translationEngine";
import { estimateTokensFromText } from "@/lib/usage/usageTracker";
import type { DocumentTranslationOptions, ParsedDocument } from "@/types/documents";
import type { ServiceMeta } from "@/types/hibi";

export type PricingBillingUnit = "per-1m-tokens" | "per-1m-chars" | "free";

export interface ProviderPricingRate {
  id: string;
  label: string;
  unit: PricingBillingUnit;
  /** USD per 1,000,000 input tokens (for per-1m-tokens) or per 1,000,000 input chars (for per-1m-chars) */
  inputUsdPer1M: number;
  /** USD per 1,000,000 output tokens (for per-1m-tokens; 0 for char-billed / free) */
  outputUsdPer1M: number;
  isEstimatedFallback: boolean;
}

export interface DocumentCostEstimate {
  providerName: string;
  modelName: string | null;
  pricing: ProviderPricingRate;
  totalSegments: number;
  billableSegments: number;
  alreadyTranslatedSegments: number;
  skippedSegments: number;
  cachedSegments: number;
  estimatedApiCalls: number;
  inputChars: number;
  estimatedOutputChars: number;
  inputTokens: number;
  estimatedOutputTokens: number;
  estimatedInputCostUsd: number;
  estimatedOutputCostUsd: number;
  estimatedTotalCostUsd: number;
  savedCharsFromCache: number;
  savedCostUsdFromCache: number;
}

export interface CustomCostRateOverride {
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

interface PricingRule {
  id: string;
  label: string;
  match: (provider: string, model: string) => boolean;
  unit: PricingBillingUnit;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

const PRICING_RULES: readonly PricingRule[] = [
  // Local / Self-hosted AI
  {
    id: "local-llm",
    label: "Local / Self-Hosted",
    match: (p, m) =>
      p.includes("ollama") ||
      p.includes("lm studio") ||
      p.includes("lmstudio") ||
      p.includes("local") ||
      m.includes("ollama"),
    unit: "free",
    inputUsdPer1M: 0,
    outputUsdPer1M: 0,
  },
  // OpenAI family (Dec 2026)
  {
    id: "openai-gpt-5-mini",
    label: "OpenAI GPT-5 mini",
    match: (_p, m) => m.includes("gpt-5-mini") || m.includes("gpt-5-nano"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.25,
    outputUsdPer1M: 2.0,
  },
  {
    id: "openai-gpt-5",
    label: "OpenAI GPT-5",
    match: (_p, m) => m.includes("gpt-5"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 1.25,
    outputUsdPer1M: 10.0,
  },
  {
    id: "openai-gpt-4.1-mini",
    label: "OpenAI GPT-4.1 mini",
    match: (_p, m) => m.includes("gpt-4.1-mini") || m.includes("gpt-4.1-nano"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.4,
    outputUsdPer1M: 1.6,
  },
  {
    id: "openai-gpt-4.1",
    label: "OpenAI GPT-4.1",
    match: (_p, m) => m.includes("gpt-4.1"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 2.0,
    outputUsdPer1M: 8.0,
  },
  {
    id: "openai-gpt-4o-mini",
    label: "OpenAI GPT-4o mini",
    match: (_p, m) => m.includes("gpt-4o-mini"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0.6,
  },
  {
    id: "openai-o-mini",
    label: "OpenAI o3-mini / o4-mini",
    match: (_p, m) => m.includes("o3-mini") || m.includes("o4-mini"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 1.1,
    outputUsdPer1M: 4.4,
  },
  {
    id: "openai-gpt-4o",
    label: "OpenAI GPT-4o",
    match: (_p, m) => m.includes("gpt-4o"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 2.5,
    outputUsdPer1M: 10.0,
  },
  // Anthropic Claude
  {
    id: "claude-haiku",
    label: "Anthropic Claude Haiku",
    match: (p, m) => (m.includes("claude") || p.includes("anthropic")) && m.includes("haiku"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.8,
    outputUsdPer1M: 4.0,
  },
  {
    id: "claude-opus",
    label: "Anthropic Claude Opus",
    match: (p, m) => (m.includes("claude") || p.includes("anthropic")) && m.includes("opus"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 15.0,
    outputUsdPer1M: 75.0,
  },
  {
    id: "claude-sonnet",
    label: "Anthropic Claude Sonnet",
    match: (p, m) => (m.includes("claude") || p.includes("anthropic")) && m.includes("sonnet"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 3.0,
    outputUsdPer1M: 15.0,
  },
  // Google Gemini
  {
    id: "gemini-flash-lite",
    label: "Google Gemini Flash-Lite",
    match: (_p, m) => m.includes("gemini") && m.includes("lite"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.075,
    outputUsdPer1M: 0.3,
  },
  {
    id: "gemini-flash",
    label: "Google Gemini Flash",
    match: (_p, m) => m.includes("gemini") && m.includes("flash"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0.6,
  },
  {
    id: "gemini-pro",
    label: "Google Gemini Pro",
    match: (p, m) => (p.includes("gemini") || m.includes("gemini")) && m.includes("pro"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 1.25,
    outputUsdPer1M: 10.0,
  },
  {
    id: "gemini-default",
    label: "Google Gemini",
    match: (p, m) => p.includes("gemini") || m.includes("gemini"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0.6,
  },
  // DeepSeek
  {
    id: "deepseek-reasoner",
    label: "DeepSeek Reasoner",
    match: (_p, m) => m.includes("deepseek") && (m.includes("reasoner") || m.includes("r1")),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.55,
    outputUsdPer1M: 2.19,
  },
  {
    id: "deepseek-chat",
    label: "DeepSeek Chat",
    match: (p, m) => p.includes("deepseek") || m.includes("deepseek"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.27,
    outputUsdPer1M: 1.1,
  },
  // Groq / Mistral / xAI
  {
    id: "groq",
    label: "Groq Cloud",
    match: (p, m) => p.includes("groq") || m.includes("llama-3"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.1,
    outputUsdPer1M: 0.25,
  },
  {
    id: "mistral",
    label: "Mistral API",
    match: (p, m) => p.includes("mistral") || m.includes("mistral"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.4,
    outputUsdPer1M: 1.2,
  },
  {
    id: "xai-grok",
    label: "xAI Grok",
    match: (p, m) => p.includes("grok") || p.includes("xai") || m.includes("grok"),
    unit: "per-1m-tokens",
    inputUsdPer1M: 2.0,
    outputUsdPer1M: 10.0,
  },
  // DeepL API (BYOK)
  {
    id: "deepl-api",
    label: "DeepL API",
    match: (p, m) => p.includes("deepl") || m.includes("deepl"),
    unit: "per-1m-chars",
    inputUsdPer1M: 25.0,
    outputUsdPer1M: 0,
  },
];

export function resolveProviderPricing(
  service: ServiceMeta | undefined,
  override?: CustomCostRateOverride | null
): ProviderPricingRate {
  const provider = `${service?.name ?? ""} ${service?.ai_provider ?? ""}`.toLowerCase();
  const model = `${service?.ai_model ?? ""}`.toLowerCase();
  const isDeepL = provider.includes("deepl") || model.includes("deepl");

  if (override && Number.isFinite(override.inputUsdPer1M) && Number.isFinite(override.outputUsdPer1M)) {
    const safeIn = Math.max(0, override.inputUsdPer1M);
    const safeOut = Math.max(0, override.outputUsdPer1M);
    const unit: PricingBillingUnit =
      safeIn === 0 && safeOut === 0
        ? "free"
        : isDeepL || !service?.is_ai
          ? "per-1m-chars"
          : "per-1m-tokens";
    return {
      id: "custom-override",
      label: service?.ai_model || service?.name || "Custom",
      unit,
      inputUsdPer1M: safeIn,
      outputUsdPer1M: unit === "per-1m-tokens" ? safeOut : 0,
      isEstimatedFallback: false,
    };
  }

  if (!service || !service.is_ai) {
    return {
      id: "native-free",
      label: service?.name || "Built-in Engine",
      unit: "free",
      inputUsdPer1M: 0,
      outputUsdPer1M: 0,
      isEstimatedFallback: false,
    };
  }

  for (const rule of PRICING_RULES) {
    if (rule.match(provider, model)) {
      return {
        id: rule.id,
        label: rule.label,
        unit: rule.unit,
        inputUsdPer1M: rule.inputUsdPer1M,
        outputUsdPer1M: rule.outputUsdPer1M,
        isEstimatedFallback: false,
      };
    }
  }

  // Generic BYOK LLM fallback (OpenAI-compatible / OpenRouter / custom)
  return {
    id: "byok-generic-llm",
    label: service.ai_model || service.name,
    unit: "per-1m-tokens",
    inputUsdPer1M: 0.5,
    outputUsdPer1M: 1.5,
    isEstimatedFallback: true,
  };
}

function targetExpansionFactor(targetLangCode: string): number {
  const base = targetLangCode.toLowerCase().split("-")[0];
  if (base === "ja" || base === "zh" || base === "ko") return 0.58;
  if (base === "de" || base === "fr" || base === "es" || base === "pt" || base === "it") return 1.12;
  return 1.0;
}

export function estimateDocumentTranslationCost(params: {
  doc: ParsedDocument | null;
  service: ServiceMeta | undefined;
  options: DocumentTranslationOptions;
  targetLangCode: string;
  scopedSegmentIds?: Set<string>;
  isTextCached?: (text: string) => boolean;
  customRate?: CustomCostRateOverride | null;
}): DocumentCostEstimate {
  const {
    doc,
    service,
    options,
    targetLangCode,
    scopedSegmentIds,
    isTextCached,
    customRate,
  } = params;

  const pricing = resolveProviderPricing(service, customRate);
  if (!doc) {
    return {
      providerName: service?.name ?? "Hibi",
      modelName: service?.ai_model ?? null,
      pricing,
      totalSegments: 0,
      billableSegments: 0,
      alreadyTranslatedSegments: 0,
      skippedSegments: 0,
      cachedSegments: 0,
      estimatedApiCalls: 0,
      inputChars: 0,
      estimatedOutputChars: 0,
      inputTokens: 0,
      estimatedOutputTokens: 0,
      estimatedInputCostUsd: 0,
      estimatedOutputCostUsd: 0,
      estimatedTotalCostUsd: 0,
      savedCharsFromCache: 0,
      savedCostUsdFromCache: 0,
    };
  }

  const scoped = scopedSegmentIds
    ? doc.segments.filter((s) => scopedSegmentIds.has(s.id))
    : doc.segments;

  let alreadyTranslatedSegments = 0;
  let skippedSegments = 0;
  let cachedSegments = 0;
  let savedCharsFromCache = 0;
  let savedTokensFromCache = 0;

  const billableItems: {
    segmentId: string;
    maskedText: string;
    tokens: [];
    cacheKey: string;
  }[] = [];

  const seenInDoc = new Set<string>();
  let inputChars = 0;
  let rawInputTokens = 0;

  for (const seg of scoped) {
    if (seg.status === "done" && seg.translatedText.trim().length > 0) {
      alreadyTranslatedSegments += 1;
      continue;
    }

    if (options.skipCodeAndUrls && detectSkipReason(seg.sourceText) !== null) {
      skippedSegments += 1;
      continue;
    }

    const normalized = seg.sourceText.trim();
    if (!normalized) {
      skippedSegments += 1;
      continue;
    }

    const canUsePersistentCache = options.glossary.length === 0;
    if (
      seenInDoc.has(normalized) ||
      (canUsePersistentCache && isTextCached && isTextCached(normalized))
    ) {
      cachedSegments += 1;
      savedCharsFromCache += normalized.length;
      savedTokensFromCache += estimateTokensFromText(normalized);
      continue;
    }

    seenInDoc.add(normalized);
    inputChars += normalized.length;
    rawInputTokens += estimateTokensFromText(normalized);
    billableItems.push({
      segmentId: seg.id,
      maskedText: normalized,
      tokens: [],
      cacheKey: normalized,
    });
  }

  const isAi = Boolean(service?.is_ai);
  const batches = packTranslationBatches(
    billableItems,
    isAi ? DOC_BATCH_LIMITS.ai : DOC_BATCH_LIMITS.native
  );

  // Compact system/translation instruction overhead per LLM batch call (~65 tokens)
  const promptOverheadTokens = isAi ? batches.length * 65 : 0;
  const inputTokens = rawInputTokens + promptOverheadTokens;

  const expansion = targetExpansionFactor(targetLangCode);
  const estimatedOutputChars = Math.round(inputChars * expansion);
  const estimatedOutputTokens = Math.round(rawInputTokens * (expansion < 0.8 ? 0.95 : 1.08));

  let estimatedInputCostUsd = 0;
  let estimatedOutputCostUsd = 0;
  let savedCostUsdFromCache = 0;

  if (pricing.unit === "per-1m-tokens") {
    estimatedInputCostUsd = (inputTokens / 1_000_000) * pricing.inputUsdPer1M;
    estimatedOutputCostUsd = (estimatedOutputTokens / 1_000_000) * pricing.outputUsdPer1M;
    savedCostUsdFromCache =
      (savedTokensFromCache / 1_000_000) * (pricing.inputUsdPer1M + pricing.outputUsdPer1M);
  } else if (pricing.unit === "per-1m-chars") {
    estimatedInputCostUsd = (inputChars / 1_000_000) * pricing.inputUsdPer1M;
    estimatedOutputCostUsd = 0;
    savedCostUsdFromCache = (savedCharsFromCache / 1_000_000) * pricing.inputUsdPer1M;
  }

  return {
    providerName: service?.name ?? "Hibi",
    modelName: service?.ai_model ?? null,
    pricing,
    totalSegments: scoped.length,
    billableSegments: billableItems.length,
    alreadyTranslatedSegments,
    skippedSegments,
    cachedSegments,
    estimatedApiCalls: batches.length,
    inputChars,
    estimatedOutputChars,
    inputTokens,
    estimatedOutputTokens,
    estimatedInputCostUsd,
    estimatedOutputCostUsd,
    estimatedTotalCostUsd: estimatedInputCostUsd + estimatedOutputCostUsd,
    savedCharsFromCache,
    savedCostUsdFromCache,
  };
}

export function formatUsdEstimate(amountUsd: number, freeLabel: string): string {
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return freeLabel;
  if (amountUsd < 0.0001) return "< $0.0001";
  if (amountUsd < 0.01) return `$${amountUsd.toFixed(4)}`;
  if (amountUsd < 1) return `$${amountUsd.toFixed(3)}`;
  return `$${amountUsd.toFixed(2)}`;
}
