import type { AiServiceConfig } from "@/types/ai";
import { isProtectedSecret } from "@/lib/secretStorage";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  assertValidUrl,
  buildAuthHeaders,
  fetchJsonWithTimeout,
} from "../core";
import type { AiProtocolAdapter, RequestContext } from "../types";

export const DEEPL_FORMATS = ["deepl"] as const;

export interface DeepLTranslationResult {
  text: string;
  detectedSourceLang: string | null;
}

export interface DeepLUsageSnapshot {
  characterCount: number;
  characterLimit: number;
}

const DEEPL_TARGET_LANG_ALIASES: Readonly<Record<string, string>> = {
  auto: "",
  english: "EN-US",
  en: "EN-US",
  "en-us": "EN-US",
  "en-gb": "EN-GB",
  portuguese: "PT-BR",
  pt: "PT-BR",
  "pt-br": "PT-BR",
  "pt-pt": "PT-PT",
  spanish: "ES",
  es: "ES",
  french: "FR",
  fr: "FR",
  german: "DE",
  de: "DE",
  italian: "IT",
  it: "IT",
  dutch: "NL",
  nl: "NL",
  polish: "PL",
  pl: "PL",
  russian: "RU",
  ru: "RU",
  japanese: "JA",
  ja: "JA",
  korean: "KO",
  ko: "KO",
  chinese: "ZH-HANS",
  "chinese (simplified)": "ZH-HANS",
  "zh-cn": "ZH-HANS",
  "zh-hans": "ZH-HANS",
  "chinese (traditional)": "ZH-HANT",
  "zh-tw": "ZH-HANT",
  "zh-hant": "ZH-HANT",
  arabic: "AR",
  ar: "AR",
  turkish: "TR",
  tr: "TR",
  ukrainian: "UK",
  uk: "UK",
  swedish: "SV",
  sv: "SV",
  czech: "CS",
  cs: "CS",
  danish: "DA",
  da: "DA",
  finnish: "FI",
  fi: "FI",
  greek: "EL",
  el: "EL",
  hungarian: "HU",
  hu: "HU",
  indonesian: "ID",
  id: "ID",
  romanian: "RO",
  ro: "RO",
  slovak: "SK",
  sk: "SK",
  slovenian: "SL",
  sl: "SL",
  bulgarian: "BG",
  bg: "BG",
};

/**
 * Normalizes a human language name or BCP-47 code to a DeepL v2 language code.
 * Source codes strip regional variants (e.g. `PT-BR` -> `PT`, `EN-US` -> `EN`).
 */
export function normalizeDeepLLanguageCode(
  input: string,
  role: "source" | "target"
): string {
  const cleaned = input.trim().toLowerCase();
  if (!cleaned || cleaned === "auto" || cleaned === "detect" || cleaned === "auto-detect") {
    return role === "source" ? "" : "EN-US";
  }
  const mapped = DEEPL_TARGET_LANG_ALIASES[cleaned];
  const resolved = mapped !== undefined ? mapped : input.trim().toUpperCase().replace(/_/g, "-");

  if (role === "source") {
    if (!resolved) return "";
    return resolved.split("-")[0];
  }
  return resolved || "EN-US";
}

/**
 * Builds DeepL v2 authentication headers.
 * Uses `Authorization: DeepL-Auth-Key <key>` unless the user explicitly supplied a
 * custom auth header or disabled auth, while still merging `customHeaders`.
 */
export function buildDeepLAuthHeaders(
  service: AiServiceConfig,
  extra?: Record<string, string>
): Record<string, string> {
  const headers = buildAuthHeaders(service, extra);
  const key = service.apiKey.trim();
  if (
    key &&
    !isProtectedSecret(key) &&
    service.authMode !== "none" &&
    service.authMode !== "header-custom" &&
    service.authMode !== "query-key"
  ) {
    headers["Authorization"] = key.startsWith("DeepL-Auth-Key ")
      ? key
      : `DeepL-Auth-Key ${key}`;
  }
  return headers;
}

/**
 * Resolves the DeepL v2 endpoint URL, automatically selecting `api-free.deepl.com`
 * for `:fx` free API keys when no custom host was explicitly configured.
 */
export function resolveDeepLEndpoint(service: AiServiceConfig, suffix: "/translate" | "/usage"): string {
  const rawBase = service.baseUrl.trim();
  const fallbackBase = service.apiKey.trim().endsWith(":fx")
    ? "https://api-free.deepl.com/v2"
    : "https://api.deepl.com/v2";
  const baseUrl = assertValidUrl(rawBase || fallbackBase);
  if (baseUrl.endsWith(suffix)) return baseUrl;
  if (baseUrl.endsWith("/v2")) return `${baseUrl}${suffix}`;
  if (baseUrl.includes("/v2/")) {
    return baseUrl.replace(/\/v2\/.*$/, `/v2${suffix}`);
  }
  return `${baseUrl}/v2${suffix}`;
}

export function isDeepLApiService(service: AiServiceConfig): boolean {
  const fmt = String(service.apiFormat);
  if (fmt === "deepl") return true;
  if (fmt === "custom-http" && !service.customHttp) {
    const providerLow = service.provider.trim().toLowerCase();
    const urlLow = service.baseUrl.trim().toLowerCase();
    return (
      providerLow === "deepl" ||
      urlLow.includes("api.deepl.com") ||
      urlLow.includes("api-free.deepl.com")
    );
  }
  return false;
}

export async function callDeepLTranslate(
  service: AiServiceConfig,
  text: string,
  sourceLang: string,
  targetLang: string,
  ctx?: RequestContext
): Promise<DeepLTranslationResult> {
  if (!text.trim()) {
    return { text: "", detectedSourceLang: null };
  }

  const url = resolveDeepLEndpoint(service, "/translate");
  const timeoutMs = service.timeoutMs ?? 30000;
  const sourceCode = normalizeDeepLLanguageCode(sourceLang, "source");
  const targetCode = normalizeDeepLLanguageCode(targetLang, "target");

  const payload: Record<string, unknown> = {
    text: [text],
    target_lang: targetCode,
    preserve_formatting: true,
  };
  if (sourceCode) {
    payload.source_lang = sourceCode;
  }

  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: buildDeepLAuthHeaders(service, {
        "Content-Type": "application/json",
        Accept: "application/json",
      }),
      body: JSON.stringify(payload),
    },
    timeoutMs,
    ctx
  );

  const translations = Array.isArray(json.translations) ? json.translations : [];
  const first =
    translations[0] && typeof translations[0] === "object"
      ? (translations[0] as Record<string, unknown>)
      : null;
  const translated = first && typeof first.text === "string" ? first.text.trim() : "";
  if (!translated) {
    throw new Error(
      translateNow(
        "ui_errors.ai_empty_translation",
        undefined,
        "O provedor retornou uma tradução vazia."
      )
    );
  }
  const detected =
    first && typeof first.detected_source_language === "string"
      ? first.detected_source_language
      : null;

  return { text: translated, detectedSourceLang: detected };
}

export async function fetchDeepLUsage(
  service: AiServiceConfig,
  ctx?: RequestContext
): Promise<DeepLUsageSnapshot> {
  const url = resolveDeepLEndpoint(service, "/usage");
  const timeoutMs = Math.min(service.timeoutMs ?? 15000, 15000);
  const json = await fetchJsonWithTimeout(
    url,
    {
      method: "GET",
      headers: buildDeepLAuthHeaders(service, { Accept: "application/json" }),
    },
    timeoutMs,
    ctx
  );
  return {
    characterCount: Number(json.character_count ?? 0) || 0,
    characterLimit: Number(json.character_limit ?? 0) || 0,
  };
}

export const deeplAdapter: AiProtocolAdapter = {
  id: "deepl",
  formats: DEEPL_FORMATS,
  async callLlm(service, input, ctx) {
    const res = await callDeepLTranslate(service, input.userText, "auto", "EN-US", ctx);
    return { text: res.text, citations: [] };
  },
  async fetchModels() {
    return ["deepl-v2", "deepl-next-gen"];
  },
};
