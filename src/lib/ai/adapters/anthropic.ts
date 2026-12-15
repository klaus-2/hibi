import type { AiServiceConfig } from "@/types/ai";
import { assertValidUrl, buildAuthHeaders, fetchJsonWithTimeout } from "../core";
import type {
  AiProtocolAdapter,
  LlmCallInput,
  LlmCallOutput,
  RequestContext,
  StreamProviderHttpSpec,
} from "../types";

export const ANTHROPIC_FORMATS = ["anthropic"] as const;

export function extractAnthropicText(json: Record<string, unknown>): string {
  const blocks = Array.isArray(json.content) ? json.content : [];
  return blocks
    .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => String(b.text))
    .join("\n")
    .trim();
}

export async function callAnthropicLlm(
  service: AiServiceConfig,
  input: LlmCallInput,
  ctx?: RequestContext
): Promise<LlmCallOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 30000;
  const url = baseUrl.endsWith("/messages") ? baseUrl : `${baseUrl}/messages`;
  const contentBlocks: unknown[] = [];
  if (input.image) {
    contentBlocks.push({
      type: "image",
      source: {
        type: "base64",
        media_type: input.image.mimeType,
        data: input.image.base64,
      },
    });
  }
  contentBlocks.push({ type: "text", text: input.userText });

  const body: Record<string, unknown> = {
    model: service.model,
    max_tokens: service.maxTokens && service.maxTokens > 0 ? service.maxTokens : 2048,
    messages: [{ role: "user", content: contentBlocks }],
  };
  if (input.systemPrompt.trim()) body.system = input.systemPrompt;
  if (typeof service.temperature === "number") body.temperature = service.temperature;

  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, {
        "Content-Type": "application/json",
        "anthropic-version": service.apiVersion?.trim() || "2023-06-01",
      }),
      body: JSON.stringify(body),
    },
    timeoutMs,
    ctx
  );

  return { text: extractAnthropicText(json), citations: [] };
}

export function buildAnthropicStreamRequest(
  service: AiServiceConfig,
  systemPrompt: string,
  userText: string
): StreamProviderHttpSpec {
  const baseUrl = assertValidUrl(service.baseUrl);
  const url = baseUrl.endsWith("/messages") ? baseUrl : `${baseUrl}/messages`;
  const body: Record<string, unknown> = {
    model: service.model,
    max_tokens: service.maxTokens && service.maxTokens > 0 ? service.maxTokens : 2048,
    stream: true,
    messages: [{ role: "user", content: [{ type: "text", text: userText }] }],
  };
  if (systemPrompt.trim()) body.system = systemPrompt;
  if (typeof service.temperature === "number") body.temperature = service.temperature;

  return {
    url,
    headers: buildAuthHeaders(service, {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "anthropic-version": service.apiVersion?.trim() || "2023-06-01",
    }),
    body: JSON.stringify(body),
    wireFormat: "sse",
  };
}

export async function fetchAnthropicModels(
  service: AiServiceConfig,
  ctx?: RequestContext
): Promise<string[]> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = Math.min(service.timeoutMs ?? 15000, 15000);
  const json = await fetchJsonWithTimeout(
    `${baseUrl}/models`,
    {
      method: "GET",
      headers: buildAuthHeaders(service, {
        "anthropic-version": service.apiVersion?.trim() || "2023-06-01",
      }),
    },
    timeoutMs,
    ctx
  );
  const data = Array.isArray(json.data) ? json.data : [];
  return data
    .map((m) => (m && typeof m === "object" ? String((m as Record<string, unknown>).id ?? "") : ""))
    .filter(Boolean);
}

export const anthropicAdapter: AiProtocolAdapter = {
  id: "anthropic",
  formats: ANTHROPIC_FORMATS,
  callLlm: callAnthropicLlm,
  buildStreamRequest: buildAnthropicStreamRequest,
  extractNonStreamFallback: (_apiFormat, json) => extractAnthropicText(json),
  fetchModels: fetchAnthropicModels,
};
