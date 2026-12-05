import { resilientFetch } from "../../src/lib/resilience/retryPolicy";
import type { ResiliencePolicyConfig } from "../../src/lib/resilience/resilienceConfig";
import { translateWithMyMemory } from "./myMemoryService";
import { sharedBingAuthManager } from "./bingAuthManager";

export interface DictionaryDefinitionItem {
  definition: string;
  example?: string;
  synonyms?: string[];
  antonyms?: string[];
  author?: string;
  thumbsUp?: number;
  thumbsDown?: number;
}

export interface DictionaryMeaningSection {
  partOfSpeech: string;
  languageLabel?: string;
  items: DictionaryDefinitionItem[];
}

export interface DictionarySearchSnippet {
  title: string;
  snippet: string;
  url: string;
}

export interface StructuredDictionaryArticle {
  word: string;
  serviceName: string;
  sourceBadge: string;
  phonetic?: string;
  bilingualGloss?: string;
  bilingualPairLabel?: string;
  summaryTitle?: string;
  summaryDescription?: string;
  summaryText?: string;
  meanings: DictionaryMeaningSection[];
  searchSnippets?: DictionarySearchSnippet[];
  sourceUrl?: string;
}

export interface ModernDictionaryLookupParams {
  serviceId: number;
  serviceName: string;
  text: string;
  fromCode: string;
  toCode: string;
  resilience?: Partial<ResiliencePolicyConfig>;
}

export interface ModernDictionaryLookupResult {
  html: string;
  sourceUrl: string;
  sourceBadge: string;
}

const USER_AGENT = "HibiDictionary/2.0 (https://github.com/klaus-2/hibi)";

/**
 * Legacy dictionary service IDs whose original 2017–2021 HTML/SOAP endpoints
 * are permanently defunct, CAPTCHA-walled, or return hidden template markup.
 * Bypassing them straight to our structured modern dictionary providers eliminates
 * guaranteed 10-15s timeouts and empty "Sem resultados" failures.
 */
export const MODERN_FIRST_DICTIONARY_SERVICE_IDS: ReadonlySet<number> = new Set([
  10, // Google Search (CAPTCHA / JS consent wall)
  14, // Wikipedia (REST API + MediaWiki Search is vastly richer and faster)
  18, // ImTranslator (legacy .asmx SOAP endpoint defunct)
  20, // Babylon Dictionary (legacy ajax.php endpoint defunct / times out)
  22, // Reverso (legacy dictionary.reverso.net TableHTMLResult removed)
  24, // Urban Dictionary (official JSON API avoids hidden <section> template bug)
]);

export function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stripTagsToPlainText(html: string): string {
  return html
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<template\b[\s\S]*?<\/template>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<section\b[^>]*\bhidden\b[^>]*>[\s\S]*?<\/section>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const BOILERPLATE_ONLY_PATTERNS: readonly RegExp[] = [
  /^this html5 player is not supported by your browser\.?$/i,
  /^no results? found\.?$/i,
  /^sorry,?\s+no definitions? found\.?$/i,
  /^loading\.{0,3}$/i,
  /^enable javascript/i,
  /^access denied/i,
  /^just a moment/i,
  /^403 forbidden/i,
  /^404 not found/i,
];

/**
 * Checks whether legacy scraped HTML actually contains meaningful human-readable
 * dictionary content rather than an empty `<style>` shell, hidden `<template>`,
 * audio-player stub, or bot-wall stub.
 */
export function hasMeaningfulDictionaryContent(html: string, queryWord = ""): boolean {
  if (!html || !html.trim()) return false;
  let visible = stripTagsToPlainText(html);
  if (!visible) return false;

  // Strip Multitran's HTML5 audio fallback notice before checking if actual definitions exist
  visible = visible
    .replace(/this html5 player is not supported by your browser/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!visible || visible.length < 10) return false;
  if (BOILERPLATE_ONLY_PATTERNS.some((rx) => rx.test(visible))) return false;
  if (
    /ainda n[ãa]o tem tradu[çc][õo]es deste texto|no translations? yet|be the first to translate|no hay traducciones todav[íi]a/i.test(
      visible
    )
  ) {
    return false;
  }

  const qNorm = queryWord.trim().toLowerCase();
  if (qNorm) {
    const remainder = visible
      .toLowerCase()
      .replace(new RegExp(`\\b${qNorm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), "")
      .replace(/\b(?:n|v|adj|adv|noun|verb|pron|prep|conj)\b/g, "")
      .replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff\u3040-\u9fff]+/gi, " ")
      .trim();
    if (remainder.length < 4) return false;
  }

  return true;
}

export function normalizeWikiLangCode(rawCode: string): string {
  const clean = (rawCode || "en").trim().toLowerCase().replace(/_/g, "-");
  if (!clean || clean === "auto") return "en";
  if (clean.startsWith("zh") || clean.startsWith("cmn")) return "zh";
  if (clean.startsWith("pt")) return "pt";
  if (clean.startsWith("es")) return "es";
  if (clean.startsWith("fr")) return "fr";
  if (clean.startsWith("de")) return "de";
  if (clean.startsWith("it")) return "it";
  if (clean.startsWith("ja")) return "ja";
  if (clean.startsWith("ko")) return "ko";
  if (clean.startsWith("ru")) return "ru";
  if (clean.startsWith("ar")) return "ar";
  if (clean.startsWith("nl")) return "nl";
  if (clean.startsWith("pl")) return "pl";
  if (clean.startsWith("tr")) return "tr";
  if (clean.startsWith("uk")) return "uk";
  if (clean.startsWith("iw") || clean.startsWith("he")) return "he";
  const base = clean.split("-")[0] ?? "en";
  return /^[a-z]{2,3}$/.test(base) ? base : "en";
}

function cleanWiktionaryMarkup(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanUrbanBrackets(raw: string): string {
  return raw.replace(/\[([^\]]+)\]/g, "$1").trim();
}

export function renderDictionaryArticleHtml(article: StructuredDictionaryArticle): string {
  const parts: string[] = ['<article class="hibi-dict-article">'];

  parts.push('<header class="hibi-dict-header">');
  parts.push('<div class="hibi-dict-title-row">');
  parts.push(`<h2 class="hibi-dict-word">${escapeHtml(article.word)}</h2>`);
  if (article.phonetic) {
    parts.push(`<span class="hibi-dict-phonetic">${escapeHtml(article.phonetic)}</span>`);
  }
  parts.push("</div>");
  parts.push(`<div class="hibi-dict-source-badge">${escapeHtml(article.sourceBadge)}</div>`);
  parts.push("</header>");

  if (article.bilingualGloss) {
    parts.push('<section class="hibi-dict-gloss">');
    if (article.bilingualPairLabel) {
      parts.push(
        `<span class="hibi-dict-gloss-label">${escapeHtml(article.bilingualPairLabel)}</span>`
      );
    }
    parts.push(`<p class="hibi-dict-gloss-text">${escapeHtml(article.bilingualGloss)}</p>`);
    parts.push("</section>");
  }

  if (article.summaryText) {
    parts.push('<section class="hibi-dict-summary">');
    if (article.summaryTitle && article.summaryTitle.toLowerCase() !== article.word.toLowerCase()) {
      parts.push(`<h3 class="hibi-dict-summary-title">${escapeHtml(article.summaryTitle)}</h3>`);
    }
    if (article.summaryDescription) {
      parts.push(`<p class="hibi-dict-summary-desc">${escapeHtml(article.summaryDescription)}</p>`);
    }
    parts.push(`<p class="hibi-dict-summary-body">${escapeHtml(article.summaryText)}</p>`);
    parts.push("</section>");
  }

  for (const section of article.meanings) {
    if (!section.items.length) continue;
    parts.push('<section class="hibi-dict-section">');
    parts.push('<div class="hibi-dict-pos-row">');
    parts.push(`<span class="hibi-dict-pos">${escapeHtml(section.partOfSpeech)}</span>`);
    if (section.languageLabel) {
      parts.push(
        `<span class="hibi-dict-lang-tag">${escapeHtml(section.languageLabel)}</span>`
      );
    }
    parts.push("</div>");
    parts.push('<ol class="hibi-dict-list">');
    for (const item of section.items.slice(0, 8)) {
      parts.push('<li class="hibi-dict-item">');
      parts.push(`<p class="hibi-dict-def">${escapeHtml(item.definition)}</p>`);
      if (item.example) {
        parts.push(`<p class="hibi-dict-example">“${escapeHtml(item.example)}”</p>`);
      }
      if (item.synonyms && item.synonyms.length > 0) {
        parts.push('<div class="hibi-dict-chips">');
        for (const syn of item.synonyms.slice(0, 8)) {
          parts.push(`<span class="hibi-dict-chip">${escapeHtml(syn)}</span>`);
        }
        parts.push("</div>");
      }
      if (item.author || typeof item.thumbsUp === "number") {
        const metaBits: string[] = [];
        if (item.author) metaBits.push(`by ${item.author}`);
        if (typeof item.thumbsUp === "number") {
          metaBits.push(`▲ ${item.thumbsUp}${typeof item.thumbsDown === "number" ? ` · ▼ ${item.thumbsDown}` : ""}`);
        }
        parts.push(`<div class="hibi-dict-meta">${escapeHtml(metaBits.join(" · "))}</div>`);
      }
      parts.push("</li>");
    }
    parts.push("</ol>");
    parts.push("</section>");
  }

  if (article.searchSnippets && article.searchSnippets.length > 0) {
    parts.push('<section class="hibi-ai-search-sources">');
    parts.push("<h4>Related entries</h4>");
    for (const hit of article.searchSnippets.slice(0, 5)) {
      const safeHref = /^https?:\/\//i.test(hit.url) ? hit.url : "#";
      parts.push(
        `<a class="hibi-ai-source-card" href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">`
      );
      parts.push(`<div class="hibi-ai-source-title">${escapeHtml(hit.title)}</div>`);
      parts.push(`<div class="hibi-ai-source-snippet">${escapeHtml(hit.snippet)}</div>`);
      parts.push("</a>");
    }
    parts.push("</section>");
  }

  parts.push("</article>");
  return parts.join("");
}

async function fetchJsonSafe<T>(
  url: string,
  resilience?: Partial<ResiliencePolicyConfig>,
  circuitKey = "dict:modern",
  timeoutMs = 7000
): Promise<T | null> {
  try {
    const fetched = await resilientFetch(
      url,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
      },
      {
        policy: {
          timeoutMs,
          maxRetries: 1,
          ...(resilience ?? {}),
        },
        circuitKey,
      }
    );
    if (!fetched.response.ok) return null;
    return (await fetched.response.json()) as T;
  } catch {
    return null;
  }
}

interface UrbanDictApiResponse {
  list?: Array<{
    word?: string;
    definition?: string;
    example?: string;
    author?: string;
    thumbs_up?: number;
    thumbs_down?: number;
    permalink?: string;
  }>;
}

async function fetchUrbanDictionary(
  word: string,
  resilience?: Partial<ResiliencePolicyConfig>
): Promise<ModernDictionaryLookupResult | null> {
  const url = `https://api.urbandictionary.com/v0/define?term=${encodeURIComponent(word)}`;
  const data = await fetchJsonSafe<UrbanDictApiResponse>(url, resilience, "dict:urbandict");
  const list = data?.list ?? [];
  if (list.length === 0) return null;

  const sorted = [...list].sort((a, b) => (b.thumbs_up ?? 0) - (a.thumbs_up ?? 0));
  const items: DictionaryDefinitionItem[] = sorted
    .slice(0, 6)
    .map((entry) => ({
      definition: cleanUrbanBrackets(entry.definition ?? ""),
      example: entry.example ? cleanUrbanBrackets(entry.example) : undefined,
      author: entry.author?.trim() || undefined,
      thumbsUp: typeof entry.thumbs_up === "number" ? entry.thumbs_up : undefined,
      thumbsDown: typeof entry.thumbs_down === "number" ? entry.thumbs_down : undefined,
    }))
    .filter((i) => i.definition.length > 0);

  if (items.length === 0) return null;

  const permalink =
    sorted[0]?.permalink || `https://www.urbandictionary.com/define.php?term=${encodeURIComponent(word)}`;

  return {
    html: renderDictionaryArticleHtml({
      word: sorted[0]?.word || word,
      serviceName: "Urban Dictionary",
      sourceBadge: "Urban Dictionary · Slang & Idioms",
      meanings: [{ partOfSpeech: "slang / definition", items }],
      sourceUrl: permalink,
    }),
    sourceUrl: permalink,
    sourceBadge: "Urban Dictionary",
  };
}

interface FreeDictApiEntry {
  word?: string;
  phonetic?: string;
  phonetics?: Array<{ text?: string }>;
  sourceUrls?: string[];
  meanings?: Array<{
    partOfSpeech?: string;
    synonyms?: string[];
    antonyms?: string[];
    definitions?: Array<{
      definition?: string;
      example?: string;
      synonyms?: string[];
      antonyms?: string[];
    }>;
  }>;
}

async function fetchFreeDictionaryEn(
  word: string,
  resilience?: Partial<ResiliencePolicyConfig>
): Promise<{
  word: string;
  phonetic?: string;
  meanings: DictionaryMeaningSection[];
  sourceUrl?: string;
} | null> {
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`;
  const data = await fetchJsonSafe<FreeDictApiEntry[]>(url, resilience, "dict:dictionaryapi");
  if (!Array.isArray(data) || data.length === 0) return null;

  const first = data[0];
  const phonetic =
    first.phonetic?.trim() ||
    first.phonetics?.find((p) => p.text && p.text.trim())?.text?.trim() ||
    undefined;

  const meanings: DictionaryMeaningSection[] = [];
  for (const entry of data.slice(0, 2)) {
    for (const m of entry.meanings ?? []) {
      const pos = (m.partOfSpeech || "definition").trim();
      const topSyns = (m.synonyms ?? []).filter(Boolean);
      const items: DictionaryDefinitionItem[] = (m.definitions ?? [])
        .slice(0, 5)
        .map((d, idx) => ({
          definition: (d.definition ?? "").trim(),
          example: d.example?.trim() || undefined,
          synonyms:
            d.synonyms && d.synonyms.length > 0
              ? d.synonyms.slice(0, 6)
              : idx === 0 && topSyns.length > 0
                ? topSyns.slice(0, 6)
                : undefined,
        }))
        .filter((d) => d.definition.length > 0);
      if (items.length > 0) {
        meanings.push({ partOfSpeech: pos, languageLabel: "EN", items });
      }
    }
  }

  if (meanings.length === 0) return null;
  return {
    word: first.word || word,
    phonetic,
    meanings,
    sourceUrl: first.sourceUrls?.[0],
  };
}

interface EnWiktionaryRestResponse {
  [langKey: string]: Array<{
    partOfSpeech?: string;
    language?: string;
    definitions?: Array<{
      definition?: string;
      examples?: string[];
      parsedExamples?: Array<{ example?: string }>;
    }>;
  }>;
}

async function fetchEnWiktionaryRest(
  word: string,
  preferredLangCode: string,
  resilience?: Partial<ResiliencePolicyConfig>
): Promise<{
  meanings: DictionaryMeaningSection[];
  sourceUrl: string;
} | null> {
  const encoded = encodeURIComponent(word.trim());
  const url = `https://en.wiktionary.org/api/rest_v1/page/definition/${encoded}`;
  const data = await fetchJsonSafe<EnWiktionaryRestResponse>(url, resilience, "dict:wiktionary-en");
  if (!data || typeof data !== "object") return null;

  const orderedKeys = Object.keys(data).sort((a, b) => {
    const score = (k: string) =>
      k.toLowerCase() === preferredLangCode ? 0 : k === "en" ? 1 : k === "other" ? 2 : 3;
    return score(a) - score(b);
  });

  const meanings: DictionaryMeaningSection[] = [];
  for (const key of orderedKeys.slice(0, 3)) {
    const sections = data[key];
    if (!Array.isArray(sections)) continue;
    for (const sec of sections.slice(0, 4)) {
      const items: DictionaryDefinitionItem[] = (sec.definitions ?? [])
        .slice(0, 5)
        .map((d) => {
          const cleanDef = cleanWiktionaryMarkup(d.definition ?? "");
          const rawExample = d.parsedExamples?.[0]?.example ?? d.examples?.[0] ?? "";
          const cleanEx = cleanWiktionaryMarkup(rawExample);
          return {
            definition: cleanDef,
            example: cleanEx || undefined,
          };
        })
        .filter((item) => item.definition.length > 0);
      if (items.length > 0) {
        meanings.push({
          partOfSpeech: (sec.partOfSpeech || "definition").trim(),
          languageLabel: sec.language || key.toUpperCase(),
          items,
        });
      }
    }
  }

  if (meanings.length === 0) return null;
  return {
    meanings,
    sourceUrl: `https://en.wiktionary.org/wiki/${encoded}`,
  };
}

interface MediaWikiExtractResponse {
  query?: {
    pages?: Record<
      string,
      {
        missing?: string;
        title?: string;
        extract?: string;
      }
    >;
  };
}

async function fetchLocalWiktionaryExtract(
  word: string,
  langCode: string,
  resilience?: Partial<ResiliencePolicyConfig>
): Promise<{
  meanings: DictionaryMeaningSection[];
  sourceUrl: string;
} | null> {
  const wikiLang = normalizeWikiLangCode(langCode);
  const url = `https://${wikiLang}.wiktionary.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=1800&redirects=1&titles=${encodeURIComponent(
    word.trim()
  )}&format=json`;
  const data = await fetchJsonSafe<MediaWikiExtractResponse>(
    url,
    resilience,
    `dict:wiktionary-${wikiLang}`
  );
  const pages = data?.query?.pages;
  if (!pages) return null;

  const page = Object.values(pages).find((p) => !("missing" in p) && p.extract?.trim());
  if (!page?.extract) return null;

  const lines = page.extract
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const meanings: DictionaryMeaningSection[] = [];
  let currentPos = wikiLang.toUpperCase();
  let currentItems: DictionaryDefinitionItem[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^={1,4}\s*([^=]+?)\s*={1,4}$/);
    if (headingMatch) {
      if (currentItems.length > 0) {
        meanings.push({
          partOfSpeech: currentPos,
          languageLabel: wikiLang.toUpperCase(),
          items: currentItems,
        });
        currentItems = [];
      }
      const nextHeading = headingMatch[1].trim();
      if (
        /^(etimo|pron|trad|ver tamb|refer|lig|bibliog|anagram|sin[oô]n|ant[oô]n|liga[çc][õo]es)/i.test(
          nextHeading
        )
      ) {
        break;
      }
      currentPos = nextHeading;
      continue;
    }
    if (line.length < 4) continue;
    if (currentItems.length < 6) {
      currentItems.push({ definition: line });
    }
  }

  if (currentItems.length > 0) {
    meanings.push({
      partOfSpeech: currentPos,
      languageLabel: wikiLang.toUpperCase(),
      items: currentItems,
    });
  }

  if (meanings.length === 0) return null;
  return {
    meanings: meanings.slice(0, 4),
    sourceUrl: `https://${wikiLang}.wiktionary.org/wiki/${encodeURIComponent(page.title || word)}`,
  };
}

interface WikipediaSummaryResponse {
  type?: string;
  title?: string;
  description?: string;
  extract?: string;
  content_urls?: { desktop?: { page?: string } };
}

interface WikipediaSearchResponse {
  query?: {
    search?: Array<{
      title?: string;
      snippet?: string;
    }>;
  };
}

async function fetchWikipediaSummaryAndSearch(
  word: string,
  langCode: string,
  resilience?: Partial<ResiliencePolicyConfig>
): Promise<{
  title: string;
  description?: string;
  summaryText?: string;
  snippets: DictionarySearchSnippet[];
  pageUrl: string;
  wikiLang: string;
} | null> {
  const primaryLang = normalizeWikiLangCode(langCode);
  const langsToTry = primaryLang === "en" ? ["en"] : [primaryLang, "en"];

  for (const wl of langsToTry) {
    const summaryUrl = `https://${wl}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
      word.trim()
    )}`;
    const searchUrl = `https://${wl}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      word.trim()
    )}&srlimit=5&utf8=1&format=json`;

    const [summary, search] = await Promise.all([
      fetchJsonSafe<WikipediaSummaryResponse>(summaryUrl, resilience, `dict:wiki-${wl}`),
      fetchJsonSafe<WikipediaSearchResponse>(searchUrl, resilience, `dict:wikisearch-${wl}`),
    ]);

    const snippets: DictionarySearchSnippet[] = (search?.query?.search ?? [])
      .map((item) => ({
        title: (item.title ?? "").trim(),
        snippet: cleanWiktionaryMarkup(item.snippet ?? ""),
        url: `https://${wl}.wikipedia.org/wiki/${encodeURIComponent((item.title ?? "").replace(/ /g, "_"))}`,
      }))
      .filter((s) => s.title.length > 0);

    if (summary && summary.extract && summary.extract.trim()) {
      return {
        title: summary.title || word,
        description: summary.description,
        summaryText: summary.extract.trim(),
        snippets: snippets.filter((s) => s.title.toLowerCase() !== (summary.title || "").toLowerCase()),
        pageUrl:
          summary.content_urls?.desktop?.page ||
          `https://${wl}.wikipedia.org/wiki/${encodeURIComponent(summary.title || word)}`,
        wikiLang: wl,
      };
    }

    if (snippets.length > 0) {
      // Fetch full summary of the top search hit so the card always has a rich lead paragraph
      const topHit = snippets[0];
      const topSummary = await fetchJsonSafe<WikipediaSummaryResponse>(
        `https://${wl}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topHit.title)}`,
        resilience,
        `dict:wiki-${wl}`
      );
      return {
        title: topSummary?.title || topHit.title,
        description: topSummary?.description,
        summaryText: topSummary?.extract?.trim() || topHit.snippet,
        snippets: snippets.slice(1),
        pageUrl: topSummary?.content_urls?.desktop?.page || topHit.url,
        wikiLang: wl,
      };
    }
  }

  return null;
}

interface DatamuseWordEntry {
  word?: string;
  defs?: string[];
}

async function fetchDatamuseDefinitions(
  word: string,
  resilience?: Partial<ResiliencePolicyConfig>
): Promise<DictionaryMeaningSection[] | null> {
  const url = `https://api.datamuse.com/words?sp=${encodeURIComponent(word.toLowerCase())}&md=d&max=3`;
  const data = await fetchJsonSafe<DatamuseWordEntry[]>(url, resilience, "dict:datamuse", 5000);
  if (!Array.isArray(data) || data.length === 0) return null;

  const grouped = new Map<string, DictionaryDefinitionItem[]>();
  const posMap: Record<string, string> = {
    n: "noun",
    v: "verb",
    adj: "adjective",
    adv: "adverb",
    u: "definition",
  };

  for (const entry of data) {
    if ((entry.word ?? "").toLowerCase() !== word.toLowerCase()) continue;
    for (const rawDef of entry.defs ?? []) {
      const [rawPos, ...rest] = rawDef.split("\t");
      const def = rest.join(" ").trim();
      if (!def) continue;
      const pos = posMap[rawPos?.trim() ?? "u"] ?? "definition";
      const bucket = grouped.get(pos) ?? [];
      bucket.push({ definition: def });
      grouped.set(pos, bucket);
    }
  }

  const sections: DictionaryMeaningSection[] = [];
  for (const [partOfSpeech, items] of grouped.entries()) {
    sections.push({ partOfSpeech, languageLabel: "EN", items });
  }
  return sections.length > 0 ? sections : null;
}

async function fetchBilingualGloss(
  text: string,
  fromCode: string,
  toCode: string,
  resilience?: Partial<ResiliencePolicyConfig>
): Promise<string | null> {
  const normFrom = normalizeWikiLangCode(fromCode);
  const normTo = normalizeWikiLangCode(toCode);
  if (normFrom === normTo) return null;

  try {
    const bing = await sharedBingAuthManager.translateWithAutoReauth({
      text,
      fromCode: "auto",
      toCode,
      resilience: { timeoutMs: 5000, maxRetries: 1, ...(resilience ?? {}) },
    });
    const out = bing.translation.trim();
    if (out && out.toLowerCase() !== text.trim().toLowerCase()) {
      return out;
    }
  } catch {
  }

  try {
    const mm = await translateWithMyMemory({
      text,
      sourceLang: fromCode || "auto",
      targetLang: toCode,
      resilience: { timeoutMs: 5000, maxRetries: 1, ...(resilience ?? {}) },
    });
    const out = mm.translation.trim();
    if (out && out.toLowerCase() !== text.trim().toLowerCase()) {
      return out;
    }
  } catch {
  }

  return null;
}

/**
 * Modern resilient dictionary lookup covering all dictionary service personas
 * (Wikipedia, Urban Dictionary, Google Search, Oxford Learner, WordReference,
 * Reverso, Babylon, ImTranslator, Multitran, ABBYY Lingvo, youdao).
 */
export async function lookupModernDictionary(
  params: ModernDictionaryLookupParams
): Promise<ModernDictionaryLookupResult | null> {
  const word = params.text.trim();
  if (!word) return null;

  const fromWiki = normalizeWikiLangCode(params.fromCode);
  const toWiki = normalizeWikiLangCode(params.toCode);

  // 1. Urban Dictionary (ID 24) — official JSON API first
  if (params.serviceId === 24 || params.serviceName.toLowerCase().includes("urban")) {
    const urban = await fetchUrbanDictionary(word, params.resilience);
    if (urban) return urban;
  }

  // 2. Wikipedia (ID 14) — REST summary + MediaWiki Search
  if (params.serviceId === 14 || params.serviceName.toLowerCase().includes("wikipedia")) {
    const wiki = await fetchWikipediaSummaryAndSearch(word, toWiki, params.resilience);
    if (wiki) {
      return {
        html: renderDictionaryArticleHtml({
          word: wiki.title,
          serviceName: params.serviceName,
          sourceBadge: `Wikipedia (${wiki.wikiLang.toUpperCase()})`,
          summaryTitle: wiki.title,
          summaryDescription: wiki.description,
          summaryText: wiki.summaryText,
          meanings: [],
          searchSnippets: wiki.snippets,
          sourceUrl: wiki.pageUrl,
        }),
        sourceUrl: wiki.pageUrl,
        sourceBadge: `Wikipedia (${wiki.wikiLang.toUpperCase()})`,
      };
    }
  }

  // 3. Google Search (ID 10) — rich knowledge summary + web/wiki search snippets + direct Google link
  if (params.serviceId === 10 || params.serviceName.toLowerCase().includes("google search")) {
    const [wiki, freeDict, wiktEn] = await Promise.all([
      fetchWikipediaSummaryAndSearch(word, toWiki, params.resilience),
      fetchFreeDictionaryEn(word, params.resilience),
      fetchEnWiktionaryRest(word, toWiki, params.resilience),
    ]);
    const meanings = freeDict?.meanings ?? wiktEn?.meanings ?? [];
    if (wiki || meanings.length > 0) {
      const googleUrl = `https://www.google.com/search?q=${encodeURIComponent(word)}&hl=${encodeURIComponent(toWiki)}`;
      return {
        html: renderDictionaryArticleHtml({
          word: wiki?.title || freeDict?.word || word,
          serviceName: params.serviceName,
          sourceBadge: `${params.serviceName} · Instant Reference`,
          phonetic: freeDict?.phonetic,
          summaryTitle: wiki?.title,
          summaryDescription: wiki?.description,
          summaryText: wiki?.summaryText,
          meanings: meanings.slice(0, 2),
          searchSnippets: wiki?.snippets,
          sourceUrl: wiki?.pageUrl || googleUrl,
        }),
        sourceUrl: wiki?.pageUrl || googleUrl,
        sourceBadge: `${params.serviceName} · Instant Reference`,
      };
    }
  }

  // 4. General & Bilingual Dictionaries (Oxford, WordReference, Reverso, Babylon, ImTranslator, Multitran, Lingvo, youdao)
  const [freeDict, localWikt, enWikt, bilingualGloss] = await Promise.all([
    fetchFreeDictionaryEn(word, params.resilience),
    toWiki !== "en" ? fetchLocalWiktionaryExtract(word, toWiki, params.resilience) : Promise.resolve(null),
    fetchEnWiktionaryRest(word, toWiki, params.resilience),
    fetchBilingualGloss(word, params.fromCode, params.toCode, params.resilience),
  ]);

  const combinedMeanings: DictionaryMeaningSection[] = [];
  if (localWikt?.meanings.length) {
    combinedMeanings.push(...localWikt.meanings);
  }
  if (freeDict?.meanings.length) {
    combinedMeanings.push(...freeDict.meanings);
  } else if (enWikt?.meanings.length) {
    combinedMeanings.push(...enWikt.meanings);
  }

  if (combinedMeanings.length === 0) {
    const datamuse = await fetchDatamuseDefinitions(word, params.resilience);
    if (datamuse) combinedMeanings.push(...datamuse);
  }

  // Fallback to Wikipedia summary for proper nouns / cultural loanwords (e.g., "komorebi")
  let wikiFallback: Awaited<ReturnType<typeof fetchWikipediaSummaryAndSearch>> = null;
  if (combinedMeanings.length === 0) {
    wikiFallback = await fetchWikipediaSummaryAndSearch(word, toWiki, params.resilience);
  }

  if (combinedMeanings.length === 0 && !bilingualGloss && !wikiFallback) {
    return null;
  }

  const pairLabel =
    bilingualGloss && fromWiki !== toWiki
      ? `${fromWiki.toUpperCase()} → ${toWiki.toUpperCase()}`
      : undefined;

  const sourceUrl =
    localWikt?.sourceUrl ||
    freeDict?.sourceUrl ||
    enWikt?.sourceUrl ||
    wikiFallback?.pageUrl ||
    `https://${toWiki}.wiktionary.org/wiki/${encodeURIComponent(word)}`;

  return {
    html: renderDictionaryArticleHtml({
      word: freeDict?.word || wikiFallback?.title || word,
      serviceName: params.serviceName,
      sourceBadge: `${params.serviceName} · Live Dictionary`,
      phonetic: freeDict?.phonetic,
      bilingualGloss: bilingualGloss ?? undefined,
      bilingualPairLabel: pairLabel,
      summaryTitle: wikiFallback?.title,
      summaryDescription: wikiFallback?.description,
      summaryText: wikiFallback?.summaryText,
      meanings: combinedMeanings.slice(0, 6),
      searchSnippets: wikiFallback?.snippets,
      sourceUrl,
    }),
    sourceUrl,
    sourceBadge: `${params.serviceName} · Live Dictionary`,
  };
}
