import type { AiServiceConfig, AiTtsOutput, AiWebSearchOutput, AiWebSearchSource } from "@/types/ai";
import type { OcrStructuredResult } from "@/lib/ocrWorkspace";
import type { ResiliencePolicyConfig } from "@/lib/resilience/resilienceConfig";
import type { CircuitBreakerRegistry, RetryAttemptEvent } from "@/lib/resilience/retryPolicy";

export type FetchLike = typeof fetch;

export interface AiContextWindowPair {
  source: string;
  target: string;
}

export interface RequestContext {
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  resilience?: Partial<ResiliencePolicyConfig>;
  circuitKey?: string;
  circuitBreaker?: CircuitBreakerRegistry;
  onRetry?: (event: RetryAttemptEvent) => void;
  /** Disable retries for one-shot diagnostic probes if desired. */
  disableRetries?: boolean;
  /** Optional read-only sliding window of the last 2–3 translated sentences for pronoun & tone continuity. */
  contextWindow?: readonly AiContextWindowPair[];
}

export interface LlmCallInput {
  systemPrompt: string;
  userText: string;
  image?: { base64: string; mimeType: string };
  enableWebSearch?: boolean;
}

export interface LlmCallOutput {
  text: string;
  citations: AiWebSearchSource[];
}

export interface StreamProviderHttpSpec {
  url: string;
  headers: Record<string, string>;
  body: string;
  wireFormat: "sse" | "ndjson";
}

export interface AiStreamDeltaInfo {
  delta: string;
  accumulated: string;
  ttftMs: number;
  chunkCount: number;
}

export interface AiStreamCallbacks {
  onDelta: (info: AiStreamDeltaInfo) => void;
}

export interface AiStreamResult {
  text: string;
  ttftMs: number | null;
  elapsedMs: number;
  chunkCount: number;
  streamed: boolean;
}

export interface OcrAdapterInput {
  cleanB64: string;
  mimeType: string;
  langHint: string;
  prompt: string;
  imageWidth: number;
  imageHeight: number;
  startedAt: number;
}

export interface SttAdapterInput {
  audioBytes: Uint8Array;
  mimeType: string;
  langCode: string;
  shortLang: string;
}

export interface TtsAdapterInput {
  cleanText: string;
  langCode: string;
  effectiveSpeed: number;
}

export interface WebSearchAdapterInput {
  cleanQuery: string;
  langName: string;
  maxResults: number;
}

export interface AiProtocolAdapter {
  readonly id: string;
  readonly formats: readonly string[];
  callLlm?(service: AiServiceConfig, input: LlmCallInput, ctx?: RequestContext): Promise<LlmCallOutput>;
  buildStreamRequest?(
    service: AiServiceConfig,
    systemPrompt: string,
    userText: string
  ): StreamProviderHttpSpec | null;
  extractNonStreamFallback?(apiFormat: string, json: Record<string, unknown>): string;
  runWebSearch?(
    service: AiServiceConfig,
    input: WebSearchAdapterInput,
    ctx?: RequestContext
  ): Promise<AiWebSearchOutput>;
  runOcr?(service: AiServiceConfig, input: OcrAdapterInput, ctx?: RequestContext): Promise<string>;
  runOcrStructured?(
    service: AiServiceConfig,
    input: OcrAdapterInput,
    ctx?: RequestContext
  ): Promise<OcrStructuredResult>;
  runStt?(service: AiServiceConfig, input: SttAdapterInput, ctx?: RequestContext): Promise<string>;
  runTts?(
    service: AiServiceConfig,
    input: TtsAdapterInput,
    ctx?: RequestContext
  ): Promise<AiTtsOutput>;
  fetchModels?(service: AiServiceConfig, ctx?: RequestContext): Promise<string[]>;
}
