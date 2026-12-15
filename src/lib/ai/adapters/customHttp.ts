import type { AiServiceConfig, AiTtsOutput } from "@/types/ai";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  appendQueryKeyIfNeeded,
  assertValidUrl,
  base64ToBytes,
  buildAuthHeaders,
  extractJsonPath,
  fetchWithTimeout,
  formatHttpError,
  renderJsonTemplate,
} from "../core";
import type { AiProtocolAdapter, RequestContext, TtsAdapterInput } from "../types";

export const CUSTOM_HTTP_FORMATS = ["custom-http"] as const;

export async function runCustomHttpText(
  service: AiServiceConfig,
  vars: Record<string, string>,
  ctx?: RequestContext
): Promise<string> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const cfg = service.customHttp;
  if (!cfg) {
    throw new Error(
      translateNow("ui_errors.ai_custom_http_missing", undefined, "Configuração Custom HTTP ausente.")
    );
  }

  const method = cfg.method || "POST";
  const resolvedUrl = appendQueryKeyIfNeeded(
    baseUrl.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, k: string) =>
      encodeURIComponent(vars[k] ?? "")
    ),
    service
  );
  const headers = buildAuthHeaders(
    service,
    method === "POST" ? { "Content-Type": cfg.contentType || "application/json" } : undefined
  );
  const body = method === "POST" ? renderJsonTemplate(cfg.bodyTemplate || "{}", vars) : undefined;

  const resp = await fetchWithTimeout(
    resolvedUrl,
    { method, headers, body },
    service.timeoutMs ?? 30000,
    ctx
  );
  const raw = await resp.text();
  if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));

  if (cfg.responseType === "raw-text") {
    return raw.trim();
  }
  const json = JSON.parse(raw) as unknown;
  const extracted = extractJsonPath(json, cfg.responsePath || "");
  if (typeof extracted === "string") return extracted.trim();
  if (extracted !== undefined && extracted !== null) return JSON.stringify(extracted);
  throw new Error(
    translateNow(
      "ui_errors.ai_custom_http_json_path_missing",
      { path: cfg.responsePath || "" },
      'Caminho JSON "{path}" não encontrado na resposta.'
    )
  );
}

export async function runCustomHttpTts(
  service: AiServiceConfig,
  input: TtsAdapterInput,
  ctx?: RequestContext
): Promise<AiTtsOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 45000;
  const cfg = service.customHttp;
  if (!cfg) {
    throw new Error(
      translateNow(
        "ui_errors.ai_custom_http_tts_missing",
        undefined,
        "Configuração Custom HTTP ausente para TTS."
      )
    );
  }

  const method = cfg.method || "POST";
  const vars: Record<string, string> = {
    text: input.cleanText,
    voice: service.voice ?? "",
    language: input.langCode,
    model: service.model,
    speed: String(input.effectiveSpeed),
  };
  const resolvedUrl = appendQueryKeyIfNeeded(
    baseUrl.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, k: string) =>
      encodeURIComponent(vars[k] ?? "")
    ),
    service
  );
  const headers = buildAuthHeaders(
    service,
    method === "POST" ? { "Content-Type": cfg.contentType || "application/json" } : undefined
  );
  const body = method === "POST" ? renderJsonTemplate(cfg.bodyTemplate || "{}", vars) : undefined;
  const resp = await fetchWithTimeout(resolvedUrl, { method, headers, body }, timeoutMs, ctx);
  if (!resp.ok) throw new Error(formatHttpError(resp.status, await resp.text()));

  if (cfg.responseType === "json-audio-base64") {
    const json = JSON.parse(await resp.text()) as unknown;
    const b64 = String(extractJsonPath(json, cfg.responsePath || "") ?? "");
    if (!b64) {
      throw new Error(
        translateNow(
          "ui_errors.ai_custom_http_tts_no_b64",
          undefined,
          "Campo base64 de áudio não encontrado na resposta JSON."
        )
      );
    }
    return { audioBytes: base64ToBytes(b64), mimeType: "audio/mpeg" };
  }
  return {
    audioBytes: new Uint8Array(await resp.arrayBuffer()),
    mimeType: resp.headers.get("content-type") || "audio/mpeg",
  };
}

export const customHttpAdapter: AiProtocolAdapter = {
  id: "custom-http",
  formats: CUSTOM_HTTP_FORMATS,
  runTts: runCustomHttpTts,
};
