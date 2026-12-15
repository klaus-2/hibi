import type { AiServiceConfig } from "@/types/ai";
import {
  assertValidUrl,
  buildAuthHeaders,
  extractJsonPath,
  fetchWithTimeout,
  formatHttpError,
} from "../core";
import type {
  AiProtocolAdapter,
  LlmCallInput,
  LlmCallOutput,
  RequestContext,
  StreamProviderHttpSpec,
} from "../types";

export const OLLAMA_FORMATS = ["ollama"] as const;
export const COHERE_FORMATS = ["cohere"] as const;

export async function callOllamaLlm(
  service: AiServiceConfig,
  input: LlmCallInput,
  ctx?: RequestContext
): Promise<LlmCallOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 30000;
  const url = baseUrl.endsWith("/api/chat") ? baseUrl : `${baseUrl}/api/chat`;
  const messages: unknown[] = [];
  if (input.systemPrompt.trim()) {
    messages.push({ role: "system", content: input.systemPrompt });
  }
  messages.push({
    role: "user",
    content: input.userText,
    ...(input.image ? { images: [input.image.base64] } : {}),
  });

  const resp = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        model: service.model,
        stream: false,
        messages,
        options:
          typeof service.temperature === "number"
            ? { temperature: service.temperature }
            : undefined,
      }),
    },
    timeoutMs,
    ctx
  );
  const raw = await resp.text();
  if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
  const json = JSON.parse(raw) as Record<string, unknown>;
  const text = String(
    extractJsonPath(json, "message.content") ?? extractJsonPath(json, "response") ?? ""
  ).trim();
  return { text, citations: [] };
}

export function buildOllamaStreamRequest(
  service: AiServiceConfig,
  systemPrompt: string,
  userText: string
): StreamProviderHttpSpec {
  const baseUrl = assertValidUrl(service.baseUrl);
  const url = baseUrl.endsWith("/api/chat") ? baseUrl : `${baseUrl}/api/chat`;
  const messages: unknown[] = [];
  if (systemPrompt.trim()) messages.push({ role: "system", content: systemPrompt });
  messages.push({ role: "user", content: userText });

  return {
    url,
    headers: buildAuthHeaders(service, {
      "Content-Type": "application/json",
      Accept: "application/x-ndjson",
    }),
    body: JSON.stringify({
      model: service.model,
      stream: true,
      messages,
      options:
        typeof service.temperature === "number"
          ? { temperature: service.temperature }
          : undefined,
    }),
    wireFormat: "ndjson",
  };
}

export function extractOllamaNonStreamFallback(
  _apiFormat: string,
  json: Record<string, unknown>
): string {
  return String(
    extractJsonPath(json, "message.content") ?? extractJsonPath(json, "response") ?? ""
  ).trim();
}

export async function fetchOllamaModels(
  service: AiServiceConfig,
  ctx?: RequestContext
): Promise<string[]> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = Math.min(service.timeoutMs ?? 15000, 15000);
  const resp = await fetchWithTimeout(
    `${baseUrl}/api/tags`,
    { method: "GET", headers: buildAuthHeaders(service) },
    timeoutMs,
    ctx
  );
  const raw = await resp.text();
  if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
  const json = JSON.parse(raw) as Record<string, unknown>;
  const models = Array.isArray(json.models) ? json.models : [];
  return models
    .map((m) => (m && typeof m === "object" ? String((m as Record<string, unknown>).name ?? "") : ""))
    .filter(Boolean);
}

export const ollamaAdapter: AiProtocolAdapter = {
  id: "ollama",
  formats: OLLAMA_FORMATS,
  callLlm: callOllamaLlm,
  buildStreamRequest: buildOllamaStreamRequest,
  extractNonStreamFallback: extractOllamaNonStreamFallback,
  fetchModels: fetchOllamaModels,
};

export async function callCohereLlm(
  service: AiServiceConfig,
  input: LlmCallInput,
  ctx?: RequestContext
): Promise<LlmCallOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 30000;
  const url = baseUrl.endsWith("/chat") ? baseUrl : `${baseUrl}/chat`;
  const messages: unknown[] = [];
  if (input.systemPrompt.trim()) messages.push({ role: "system", content: input.systemPrompt });
  messages.push({ role: "user", content: input.userText });

  const resp = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        model: service.model,
        messages,
        ...(typeof service.temperature === "number" ? { temperature: service.temperature } : {}),
        ...(service.maxTokens && service.maxTokens > 0 ? { max_tokens: service.maxTokens } : {}),
      }),
    },
    timeoutMs,
    ctx
  );
  const raw = await resp.text();
  if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
  const json = JSON.parse(raw) as Record<string, unknown>;
  const text = String(
    extractJsonPath(json, "message.content.0.text") ?? extractJsonPath(json, "text") ?? ""
  ).trim();
  return { text, citations: [] };
}

export function buildCohereStreamRequest(
  service: AiServiceConfig,
  systemPrompt: string,
  userText: string
): StreamProviderHttpSpec {
  const baseUrl = assertValidUrl(service.baseUrl);
  const url = baseUrl.endsWith("/chat") ? baseUrl : `${baseUrl}/chat`;
  const messages: unknown[] = [];
  if (systemPrompt.trim()) messages.push({ role: "system", content: systemPrompt });
  messages.push({ role: "user", content: userText });

  return {
    url,
    headers: buildAuthHeaders(service, {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    }),
    body: JSON.stringify({
      model: service.model,
      stream: true,
      messages,
      ...(typeof service.temperature === "number" ? { temperature: service.temperature } : {}),
      ...(service.maxTokens && service.maxTokens > 0 ? { max_tokens: service.maxTokens } : {}),
    }),
    wireFormat: "sse",
  };
}

export function extractCohereNonStreamFallback(
  _apiFormat: string,
  json: Record<string, unknown>
): string {
  return String(
    extractJsonPath(json, "message.content.0.text") ?? extractJsonPath(json, "text") ?? ""
  ).trim();
}

export const cohereAdapter: AiProtocolAdapter = {
  id: "cohere",
  formats: COHERE_FORMATS,
  callLlm: callCohereLlm,
  buildStreamRequest: buildCohereStreamRequest,
  extractNonStreamFallback: extractCohereNonStreamFallback,
};
