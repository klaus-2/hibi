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

export function interceptUsageTracking(
  cmd: string,
  args: Record<string, unknown> | undefined,
  rawResult: unknown
): void {
  if (!snapshotGetter || !args) return;
  try {
    const { boot, options, recordProviderUsage } = snapshotGetter();
    const resObj =
      rawResult && typeof rawResult === "object"
        ? (rawResult as Record<string, unknown>)
        : null;

    if (cmd === "translate_text") {
      const text = asString(args.text);
      if (!text.trim()) return;
      const outText = asString(resObj?.translation);
      const serviceId = asNumber(args.serviceId) ?? asNumber(args.service_id);
      const meta = resolveProviderInfo(
        serviceId,
        boot,
        options,
        `Service #${serviceId ?? 1}`,
        `native:${serviceId ?? 1}`
      );
      recordProviderUsage({
        ...meta,
        capability: "translate",
        inputChars: text.length,
        outputChars: outText.length,
        inputTokens: estimateTokensFromText(text),
        outputTokens: estimateTokensFromText(outText),
        tokenEstimated: true,
      });
      return;
    }

    if (cmd === "run_ai_transform") {
      const text = asString(args.text);
      if (!text.trim()) return;
      const outText = asString(resObj?.output ?? resObj?.text ?? rawResult);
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
      recordProviderUsage({
        ...meta,
        capability: "transform",
        inputChars: text.length,
        outputChars: outText.length,
        inputTokens: estimateTokensFromText(text),
        outputTokens: estimateTokensFromText(outText),
        tokenEstimated: true,
      });
      return;
    }

    if (cmd === "lookup_dictionary") {
      const word = asString(args.word) || asString(args.text);
      if (!word.trim()) return;
      const outHtml = asString(resObj?.html ?? resObj?.text);
      const serviceId = asNumber(args.serviceId) ?? asNumber(args.service_id);
      const meta = resolveProviderInfo(
        serviceId,
        boot,
        options,
        `Dictionary #${serviceId ?? 14}`,
        `native:${serviceId ?? 14}`
      );
      recordProviderUsage({
        ...meta,
        capability: "dictionary",
        inputChars: word.length,
        outputChars: outHtml.length,
        inputTokens: estimateTokensFromText(word),
        outputTokens: estimateTokensFromText(outHtml),
        tokenEstimated: true,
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
      const estimatedImageInputTokens = meta.kind === "byok" ? 256 : 0;
      recordProviderUsage({
        ...meta,
        capability,
        inputChars: Math.max(outText.length, 1),
        outputChars: outText.length,
        inputTokens: estimatedImageInputTokens + estimateTokensFromText(outText),
        outputTokens: estimateTokensFromText(outText),
        tokenEstimated: true,
      });
      return;
    }

    if (cmd === "listen_tts") {
      const text = asString(args.text);
      if (!text.trim()) return;
      const serviceId = asString(args.serviceId) || asNumber(args.serviceId) || "tts-native";
      const meta = resolveProviderInfo(serviceId, boot, options, "TTS", "native:tts");
      recordProviderUsage({
        ...meta,
        capability: "tts",
        inputChars: text.length,
        outputChars: 0,
        inputTokens: estimateTokensFromText(text),
        outputTokens: 0,
        tokenEstimated: true,
      });
    }
  } catch {
    // Never interrupt primary user workflow on analytics/quota recording errors
  }
}
