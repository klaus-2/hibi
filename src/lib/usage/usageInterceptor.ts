import {
  estimateTokensFromText,
  maskApiKeyHint,
  type UsageCapability,
  type UsageEventInput,
} from "@/lib/usage/usageTracker";
import type { AiServiceConfig } from "@/types/ai";
import type { BootstrapPayload, Options } from "@/types/hibi";

type UsageRecorder = (event: UsageEventInput) => void;
type StoreSnapshotGetter = () => {
  boot: BootstrapPayload | null;
  options: Options | null;
  recordProviderUsage: UsageRecorder;
};

let snapshotGetter: StoreSnapshotGetter | null = null;

export function registerUsageTrackingBridge(getter: StoreSnapshotGetter): void {
  snapshotGetter = getter;
}

function resolveProviderInfo(
  serviceId: number | string | undefined,
  boot: BootstrapPayload | null,
  options: Options | null,
  fallbackName: string,
  fallbackKey: string
): {
  providerKey: string;
  providerName: string;
  kind: "native" | "byok";
  model?: string;
  keyHint?: string;
} {
  const aiServices: AiServiceConfig[] = options?.AiServices?.services ?? [];

  if (typeof serviceId === "string" && serviceId.trim()) {
    const clean = serviceId.trim();
    const byId = aiServices.find((s) => s.id === clean);
    if (byId) {
      return {
        providerKey: `byok:${byId.id}`,
        providerName: byId.name,
        kind: "byok",
        model: byId.model || undefined,
        keyHint: maskApiKeyHint(byId.apiKey),
      };
    }
    const asNum = Number(clean);
    if (Number.isFinite(asNum)) {
      return resolveProviderInfo(asNum, boot, options, fallbackName, fallbackKey);
    }
    return {
      providerKey: `native:${clean}`,
      providerName: fallbackName,
      kind: "native",
    };
  }

  if (typeof serviceId === "number" && Number.isFinite(serviceId)) {
    const byNumericAi = aiServices.find((s) => s.numericId === serviceId);
    if (byNumericAi) {
      return {
        providerKey: `byok:${byNumericAi.id}`,
        providerName: byNumericAi.name,
        kind: "byok",
        model: byNumericAi.model || undefined,
        keyHint: maskApiKeyHint(byNumericAi.apiKey),
      };
    }
    const nativeMeta = boot?.services.find((s) => s.id === serviceId);
    if (nativeMeta) {
      if (nativeMeta.is_ai && nativeMeta.ai_service_id) {
        const matchedAi = aiServices.find((s) => s.id === nativeMeta.ai_service_id);
        return {
          providerKey: `byok:${nativeMeta.ai_service_id}`,
          providerName: matchedAi?.name || nativeMeta.name,
          kind: "byok",
          model: matchedAi?.model || nativeMeta.ai_model,
          keyHint: maskApiKeyHint(matchedAi?.apiKey),
        };
      }
      return {
        providerKey: `native:${nativeMeta.id}`,
        providerName: nativeMeta.name,
        kind: "native",
      };
    }
    return {
      providerKey: `native:${serviceId}`,
      providerName: fallbackName,
      kind: "native",
    };
  }

  return {
    providerKey: fallbackKey,
    providerName: fallbackName,
    kind: "native",
  };
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function hasResponseError(resObj: Record<string, unknown> | null): boolean {
  if (!resObj) return false;
  const err = resObj.error;
  return typeof err === "string" && err.trim().length > 0;
}

function extractNativeUsageTokens(
  resObj: Record<string, unknown> | null
): { inputTokens: number; outputTokens: number } | null {
  if (!resObj) return null;
  const usageObj =
    resObj.usage && typeof resObj.usage === "object" && !Array.isArray(resObj.usage)
      ? (resObj.usage as Record<string, unknown>)
      : null;

  const inputTokens =
    asNonNegativeNumber(usageObj?.input_tokens) ??
    asNonNegativeNumber(usageObj?.prompt_tokens) ??
    asNonNegativeNumber(usageObj?.inputTokens) ??
    asNonNegativeNumber(resObj.input_tokens) ??
    asNonNegativeNumber(resObj.prompt_tokens) ??
    asNonNegativeNumber(resObj.inputTokens);

  const outputTokens =
    asNonNegativeNumber(usageObj?.output_tokens) ??
    asNonNegativeNumber(usageObj?.completion_tokens) ??
    asNonNegativeNumber(usageObj?.outputTokens) ??
    asNonNegativeNumber(resObj.output_tokens) ??
    asNonNegativeNumber(resObj.completion_tokens) ??
    asNonNegativeNumber(resObj.outputTokens);

  if (inputTokens === undefined && outputTokens === undefined) {
    return null;
  }

  return {
    inputTokens: Math.round(inputTokens ?? 0),
    outputTokens: Math.round(outputTokens ?? 0),
  };
}

export function interceptUsageTracking(
  cmd: string,
  args: Record<string, unknown> | undefined,
  rawResult: unknown
): void {
  if (!snapshotGetter || !args) return;
  try {
    const { boot, options, recordProviderUsage } = snapshotGetter();
    const resObj =
      rawResult && typeof rawResult === "object" && !Array.isArray(rawResult)
        ? (rawResult as Record<string, unknown>)
        : null;

    if (hasResponseError(resObj)) return;

    if (cmd === "translate_text") {
      if (resObj?.from_cache === true) return;
      const text = asString(args.text);
      if (!text.trim()) return;
      const outText = asString(resObj?.translation);
      if (!outText.trim()) return;
      const serviceId = asNumber(args.serviceId) ?? asNumber(args.service_id);
      const meta = resolveProviderInfo(
        serviceId,
        boot,
        options,
        `Service #${serviceId ?? 1}`,
        `native:${serviceId ?? 1}`
      );
      const nativeTokens = extractNativeUsageTokens(resObj);
      recordProviderUsage({
        ...meta,
        capability: "translate",
        inputChars: text.length,
        outputChars: outText.length,
        inputTokens: nativeTokens ? nativeTokens.inputTokens : estimateTokensFromText(text),
        outputTokens: nativeTokens ? nativeTokens.outputTokens : estimateTokensFromText(outText),
        tokenEstimated: nativeTokens === null,
      });
      return;
    }

    if (cmd === "run_ai_transform") {
      const text = asString(args.text);
      if (!text.trim()) return;
      const outText = asString(resObj?.output ?? resObj?.text ?? rawResult);
      if (!outText.trim()) return;
      const serviceId =
        asString(args.serviceId) ||
        asNumber(args.serviceId) ||
        options?.AiServices?.services.find(
          (svc) => svc.enabled && svc.capability === "translation"
        )?.id ||
        undefined;
      const meta = resolveProviderInfo(
        serviceId,
        boot,
        options,
        "AI Transform",
        "byok:ai-transform"
      );
      const nativeTokens = extractNativeUsageTokens(resObj);
      recordProviderUsage({
        ...meta,
        capability: "transform",
        inputChars: text.length,
        outputChars: outText.length,
        inputTokens: nativeTokens ? nativeTokens.inputTokens : estimateTokensFromText(text),
        outputTokens: nativeTokens ? nativeTokens.outputTokens : estimateTokensFromText(outText),
        tokenEstimated: nativeTokens === null,
      });
      return;
    }

    if (cmd === "lookup_dictionary") {
      const word = asString(args.word) || asString(args.text);
      if (!word.trim()) return;
      const outHtml = asString(resObj?.html ?? resObj?.text);
      if (!outHtml.trim()) return;
      const serviceId = asNumber(args.serviceId) ?? asNumber(args.service_id);
      const meta = resolveProviderInfo(
        serviceId,
        boot,
        options,
        `Dictionary #${serviceId ?? 14}`,
        `native:${serviceId ?? 14}`
      );
      const nativeTokens = extractNativeUsageTokens(resObj);
      recordProviderUsage({
        ...meta,
        capability: "dictionary",
        inputChars: word.length,
        outputChars: outHtml.length,
        inputTokens: nativeTokens ? nativeTokens.inputTokens : estimateTokensFromText(word),
        outputTokens: nativeTokens ? nativeTokens.outputTokens : estimateTokensFromText(outHtml),
        tokenEstimated: nativeTokens === null,
      });
      return;
    }

    if (cmd === "ocr_image" || cmd === "ocr_image_structured") {
      const outText = asString(resObj?.text);
      const providerId = asString(args.providerId) || asString(resObj?.providerId) || "ocr-native";
      if (!outText.trim() && !providerId) return;
      const capability: UsageCapability = "ocr";
      const meta = resolveProviderInfo(
        providerId,
        boot,
        options,
        asString(resObj?.providerName) || providerId,
        providerId.startsWith("byok:") ? providerId : `native:${providerId}`
      );
      const nativeTokens = extractNativeUsageTokens(resObj);
      const estimatedImageInputTokens = meta.kind === "byok" ? 256 : 0;
      recordProviderUsage({
        ...meta,
        capability,
        inputChars: Math.max(outText.length, 1),
        outputChars: outText.length,
        inputTokens: nativeTokens
          ? nativeTokens.inputTokens
          : estimatedImageInputTokens + estimateTokensFromText(outText),
        outputTokens: nativeTokens ? nativeTokens.outputTokens : estimateTokensFromText(outText),
        tokenEstimated: nativeTokens === null,
      });
      return;
    }

    if (cmd === "listen_tts") {
      const text = asString(args.text);
      if (!text.trim()) return;
      const serviceId = asString(args.serviceId) || asNumber(args.serviceId) || "tts-native";
      const meta = resolveProviderInfo(serviceId, boot, options, "TTS", "native:tts");
      const nativeTokens = extractNativeUsageTokens(resObj);
      recordProviderUsage({
        ...meta,
        capability: "tts",
        inputChars: text.length,
        outputChars: 0,
        inputTokens: nativeTokens ? nativeTokens.inputTokens : estimateTokensFromText(text),
        outputTokens: nativeTokens ? nativeTokens.outputTokens : 0,
        tokenEstimated: nativeTokens === null,
      });
    }
  } catch {
    // Never interrupt primary user workflow on analytics/quota recording errors
  }
}
