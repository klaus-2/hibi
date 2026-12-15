import type { AiServiceConfig, AiWebSearchOutput, AiWebSearchSource } from "@/types/ai";
import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  assertValidUrl,
  buildAuthHeaders,
  buildWebSearchHtml,
  extractDomain,
  extractJsonPath,
  fetchWithTimeout,
  formatHttpError,
} from "../core";
import type { AiProtocolAdapter, RequestContext, WebSearchAdapterInput } from "../types";

export const DEDICATED_WEB_SEARCH_FORMATS = [
  "tavily",
  "brave-search",
  "serper",
  "exa",
  "jina-search",
  "searxng",
] as const;

export async function runDedicatedWebSearch(
  service: AiServiceConfig,
  input: WebSearchAdapterInput,
  ctx?: RequestContext
): Promise<AiWebSearchOutput> {
  const baseUrl = assertValidUrl(service.baseUrl);
  const timeoutMs = service.timeoutMs ?? 30000;
  const { cleanQuery, maxResults } = input;
  const fmt = service.apiFormat;

  if (fmt === "tavily") {
    const url = baseUrl.endsWith("/search") ? baseUrl : `${baseUrl}/search`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          api_key: service.apiKey.trim(),
          query: cleanQuery,
          search_depth: service.searchDepth || "basic",
          include_answer: true,
          max_results: maxResults,
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const answer = typeof json.answer === "string" ? json.answer.trim() : "";
    const rawResults = Array.isArray(json.results) ? json.results : [];
    const sources: AiWebSearchSource[] = rawResults
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        title: String(r.title ?? r.url ?? ""),
        url: String(r.url ?? ""),
        snippet: String(r.content ?? ""),
        domain: extractDomain(String(r.url ?? "")),
      }))
      .filter((s) => Boolean(s.url));
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
  }

  if (fmt === "brave-search") {
    const endpoint = baseUrl.endsWith("/web/search") ? baseUrl : `${baseUrl}/web/search`;
    const url = `${endpoint}?q=${encodeURIComponent(cleanQuery)}&count=${maxResults}`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: buildAuthHeaders(service, { Accept: "application/json" }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const webResults = extractJsonPath(json, "web.results");
    const sources: AiWebSearchSource[] = Array.isArray(webResults)
      ? webResults
          .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
          .map((r) => ({
            title: String(r.title ?? ""),
            url: String(r.url ?? ""),
            snippet: String(r.description ?? ""),
            domain: extractDomain(String(r.url ?? "")),
          }))
          .filter((s) => Boolean(s.url))
      : [];
    const summary = String(extractJsonPath(json, "summarizer.key") ?? "");
    const answer =
      summary && !summary.startsWith("{")
        ? summary
        : sources[0]?.snippet ||
          translateNow(
            "ui_errors.ai_web_search_results_for",
            { query: cleanQuery },
            'Resultados da web para "{query}".'
          );
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink:
        sources[0]?.url || `https://search.brave.com/search?q=${encodeURIComponent(cleanQuery)}`,
    };
  }

  if (fmt === "serper") {
    const url = baseUrl.endsWith("/search") ? baseUrl : `${baseUrl}/search`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({ q: cleanQuery, num: maxResults }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const answerBox =
      extractJsonPath(json, "answerBox.answer") ?? extractJsonPath(json, "answerBox.snippet");
    const kgDesc = extractJsonPath(json, "knowledgeGraph.description");
    const answer = String(answerBox ?? kgDesc ?? "").trim();
    const organic = Array.isArray(json.organic) ? json.organic : [];
    const sources: AiWebSearchSource[] = organic
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        title: String(r.title ?? ""),
        url: String(r.link ?? ""),
        snippet: String(r.snippet ?? ""),
        domain: extractDomain(String(r.link ?? "")),
      }))
      .filter((s) => Boolean(s.url));
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
  }

  if (fmt === "exa") {
    const url = baseUrl.endsWith("/search") ? baseUrl : `${baseUrl}/search`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: buildAuthHeaders(service, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          query: cleanQuery,
          numResults: maxResults,
          contents: { text: { maxCharacters: 420 } },
        }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const results = Array.isArray(json.results) ? json.results : [];
    const sources: AiWebSearchSource[] = results
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        title: String(r.title ?? r.url ?? ""),
        url: String(r.url ?? ""),
        snippet: String(r.text ?? r.summary ?? ""),
        domain: extractDomain(String(r.url ?? "")),
      }))
      .filter((s) => Boolean(s.url));
    const answer =
      sources[0]?.snippet ||
      translateNow(
        "ui_errors.ai_exa_results_for",
        { query: cleanQuery },
        'Resultados semânticos Exa para "{query}".'
      );
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
  }

  if (fmt === "jina-search") {
    const url = `${baseUrl}/${encodeURIComponent(cleanQuery)}`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: buildAuthHeaders(service, { Accept: "application/json" }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    let sources: AiWebSearchSource[] = [];
    let answer = "";
    try {
      const json = JSON.parse(raw) as Record<string, unknown>;
      const data = Array.isArray(json.data) ? json.data : [];
      sources = data
        .slice(0, maxResults)
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
        .map((r) => ({
          title: String(r.title ?? ""),
          url: String(r.url ?? ""),
          snippet: String(r.description ?? r.content ?? "").slice(0, 320),
          domain: extractDomain(String(r.url ?? "")),
        }))
        .filter((s) => Boolean(s.url));
      answer = sources[0]?.snippet || "";
    } catch {
      answer = raw.trim().slice(0, 1800);
    }
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
  }

  if (fmt === "searxng") {
    const endpoint = baseUrl.endsWith("/search") ? baseUrl : `${baseUrl}/search`;
    const url = `${endpoint}?q=${encodeURIComponent(cleanQuery)}&format=json`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: buildAuthHeaders(service, { Accept: "application/json" }),
      },
      timeoutMs,
      ctx
    );
    const raw = await resp.text();
    if (!resp.ok) throw new Error(formatHttpError(resp.status, raw));
    const json = JSON.parse(raw) as Record<string, unknown>;
    const results = Array.isArray(json.results) ? json.results : [];
    const sources: AiWebSearchSource[] = results
      .slice(0, maxResults)
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        title: String(r.title ?? ""),
        url: String(r.url ?? ""),
        snippet: String(r.content ?? ""),
        domain: extractDomain(String(r.url ?? "")),
      }))
      .filter((s) => Boolean(s.url));
    const answer =
      Array.isArray(json.answers) && json.answers.length > 0 ? String(json.answers[0]) : "";
    return {
      answer,
      sources,
      html: buildWebSearchHtml(answer, sources, service.name),
      serviceLink: sources[0]?.url || "",
    };
  }

  throw new Error(
    translateNow(
      "ui_errors.ai_unsupported_api_format",
      { fmt },
      "Formato de API não suportado para esta operação: {fmt}"
    )
  );
}

export const webSearchAdapter: AiProtocolAdapter = {
  id: "web-search",
  formats: DEDICATED_WEB_SEARCH_FORMATS,
  runWebSearch: runDedicatedWebSearch,
};
