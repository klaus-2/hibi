import type { AiServiceConfig } from "@/types/ai";
import { invoke, invokeTranslateStream } from "@/lib/tauri";
import {
  isLlmTransformCapable,
  runLocalTextTransform,
  sanitizeTransformOutput,
} from "@/lib/textTransform";
import {
  actionToRewriteStyle,
  type WritingAction,
} from "./writingAssistantEngine";

export interface RunWritingActionParams {
  action: WritingAction;
  text: string;
  fromLangId: number;
  toLangId: number;
  translationServiceId: number;
  languageName?: string;
  aiServices?: readonly AiServiceConfig[];
  signal?: AbortSignal;
  onStreamProgress?: (partialText: string, ttftMs: number) => void;
}

export interface RunWritingActionOutput {
  output: string;
  engineLabel: string;
  latencyMs: number;
  isAi: boolean;
}

export async function runWritingAction(
  params: RunWritingActionParams
): Promise<RunWritingActionOutput> {
  const clean = params.text.trim();
  if (!clean) {
    return { output: "", engineLabel: "Local", latencyMs: 0, isAi: false };
  }

  const started = performance.now();

  if (params.action === "translate") {
    const res = await invokeTranslateStream(
      {
        serviceId: params.translationServiceId,
        text: clean,
        fromLang: params.fromLangId > 0 ? params.fromLangId : 1,
        toLang: params.toLangId > 1 ? params.toLangId : 44,
        signal: params.signal,
      },
      {
        onProgress: (progress) => {
          if (params.signal?.aborted) return;
          params.onStreamProgress?.(progress.text, Math.round(progress.ttftMs));
        },
      }
    );

    const output = (res.translation || "").trim() || clean;
    return {
      output,
      engineLabel: res.service_name || "Translator",
      latencyMs: Math.max(1, Math.round(performance.now() - started)),
      isAi: false,
    };
  }

  const rewriteStyle = actionToRewriteStyle(params.action) ?? "grammar";
  const llmService = (params.aiServices ?? []).find((svc) =>
    isLlmTransformCapable(svc)
  );

  if (llmService) {
    try {
      const raw = await invoke<string>("ai_transform_text", {
        serviceId: llmService.id,
        text: clean,
        mode: "rewrite",
        rewriteStyle,
        languageName: params.languageName ?? "",
      });
      const sanitized = sanitizeTransformOutput(raw);
      if (sanitized) {
        return {
          output: sanitized,
          engineLabel: llmService.name,
          latencyMs: Math.max(1, Math.round(performance.now() - started)),
          isAi: true,
        };
      }
    } catch {
      // Fall back transparently to fast local deterministic rewriter
    }
  }

  const localOut = runLocalTextTransform({
    text: clean,
    mode: "rewrite",
    rewriteStyle,
    languageName: params.languageName,
  });

  return {
    output: localOut || clean,
    engineLabel: "Hibi Local",
    latencyMs: Math.max(1, Math.round(performance.now() - started)),
    isAi: false,
  };
}
