export type SpellcheckProvider = "system" | "yandex";

export interface SpellcheckMatch {
  /** Misspelled token exactly as it appears in source text */
  word: string;
  /** UTF-16 start offset in source text */
  start: number;
  /** UTF-16 end offset (exclusive) in source text */
  end: number;
  /** Ranked replacement suggestions (best first) */
  suggestions: string[];
}

export interface SpellcheckResponse {
  matches: SpellcheckMatch[];
  /** Human-readable backend label, e.g. "System (Hunspell en_US)" or "Windows SpellChecker" */
  engine: string;
  /** Resolved BCP-47 / Hunspell language code used */
  language: string;
  /** True when executed strictly offline on device */
  offline: boolean;
  /** Installed OS dictionary tags discovered on this machine */
  availableLanguages?: string[];
}

export interface SpellcheckToken {
  word: string;
  start: number;
  end: number;
}

export interface SpellCorrectionResult {
  text: string;
  nextCaret: number;
  delta: number;
}

export const SPELLCHECK_DEBOUNCE_MS = 750;
export const SPELLCHECK_MAX_TEXT_LENGTH = 12_000;
export const MAX_CUSTOM_DICTIONARY_WORDS = 2_000;

const URL_OR_EMAIL_RE =
  /(?:https?:\/\/|www\.|mailto:)[^\s]+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu;

const WORD_RE = /[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/gu;

/**
 * Returns true if a token should be skipped by spellcheck (acronyms, camelCase code,
 * single characters, mixed digits, or tokens inside URLs/emails).
 */
export function isSkippableToken(word: string): boolean {
  if (!word || word.length < 2) return true;
  if (word.length > 48) return true;
  if (/\d/.test(word)) return true;

  // ALL-CAPS acronyms (e.g. API, BYOK, OCR, TTS, HTTP, DOCX)
  const lettersOnly = word.replace(/['’\-]/g, "");
  if (
    lettersOnly.length >= 2 &&
    lettersOnly.length <= 8 &&
    lettersOnly === lettersOnly.toUpperCase() &&
    lettersOnly !== lettersOnly.toLowerCase()
  ) {
    return true;
  }

  // camelCase or PascalCase technical identifiers (e.g. spellCheck, ISpellCheckerFactory, WebView2)
  if (/[\p{Ll}][\p{Lu}]/u.test(word)) {
    return true;
  }

  return false;
}

/**
 * Extracts Unicode-aware spellcheckable word tokens with exact UTF-16 offsets,
 * automatically ignoring URLs, emails, acronyms, and camelCase identifiers.
 */
export function tokenizeForSpellcheck(text: string): SpellcheckToken[] {
  if (!text) return [];

  const ignoredRanges: Array<[number, number]> = [];
  URL_OR_EMAIL_RE.lastIndex = 0;
  let skipMatch: RegExpExecArray | null;
  while ((skipMatch = URL_OR_EMAIL_RE.exec(text)) !== null) {
    ignoredRanges.push([skipMatch.index, skipMatch.index + skipMatch[0].length]);
  }

  const isInsideIgnored = (start: number, end: number): boolean => {
    for (let i = 0; i < ignoredRanges.length; i++) {
      const [s, e] = ignoredRanges[i];
      if (start < e && end > s) return true;
    }
    return false;
  };

  const tokens: SpellcheckToken[] = [];
  WORD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_RE.exec(text)) !== null) {
    const word = match[0];
    const start = match.index;
    const end = start + word.length;
    if (isInsideIgnored(start, end)) continue;
    if (isSkippableToken(word)) continue;
    tokens.push({ word, start, end });
  }
  return tokens;
}

const LANG_STOPWORDS: Record<string, ReadonlySet<string>> = {
  pt: new Set([
    "que", "não", "nao", "para", "com", "uma", "por", "mais", "como", "mas",
    "dos", "das", "pela", "pelo", "pelos", "pelas", "está", "esta", "estão",
    "estao", "são", "sao", "você", "voce", "vocês", "voces", "obrigado",
    "obrigada", "obrigdo", "muito", "também", "tambem", "isso", "esse", "essa",
    "aqui", "tradução", "traducao", "traduçao", "português", "portugues",
    "sistema", "texto", "corretor", "corrigir", "hoje", "agora", "preciso",
    "quando", "onde", "fazer", "porque", "sobre", "então", "entao", "foi",
    "ser", "ter", "seu", "sua", "meu", "minha", "nosso", "nossa", "ainda",
    "depois", "antes", "sempre", "nunca", "olá", "ola", "bom", "dia", "noite",
    "tarde", "tudo", "nada", "num", "numa", "aos", "nos", "nas",
  ]),
  en: new Set([
    "the", "and", "that", "have", "for", "not", "with", "you", "this", "but",
    "his", "from", "they", "say", "her", "she", "will", "would", "there", "their",
    "what", "about", "which", "when", "make", "like", "time", "just", "know",
    "take", "people", "into", "year", "your", "good", "some", "could", "them",
    "really", "definately", "recieve", "speling", "enviroment", "seperate", "teh",
    "been", "were", "being", "should", "through", "because", "before", "after",
    "very", "hello", "thanks", "please", "spelling", "receive", "definitely",
    "update", "today", "tomorrow", "where", "while", "these", "those",
  ]),
  es: new Set([
    "que", "los", "las", "para", "con", "una", "por", "pero", "como", "más",
    "mas", "este", "esta", "todo", "también", "tambien", "muy", "hola", "gracias",
    "donde", "dónde", "cuando", "cuándo", "porque", "sobre", "tiene", "puede",
    "hacer", "tiempo", "qué", "cómo", "está", "están", "estoy", "eres", "somos",
    "unos", "unas", "ellos", "ellas", "usted", "ustedes", "buenos", "días",
    "noches", "favor", "información", "traducción", "español",
  ]),
  fr: new Set([
    "les", "des", "est", "que", "dans", "pour", "pas", "sur", "plus", "avec",
    "tout", "faire", "mais", "vous", "nous", "sont", "cette", "bonjour", "merci",
    "très", "tres", "aussi", "comme", "être", "avoir", "une", "aux", "donc",
    "parce", "quand", "comment", "pourquoi", "toujours", "jamais", "encore",
    "français", "traduction", "système",
  ]),
  de: new Set([
    "der", "die", "und", "den", "von", "zu", "das", "mit", "sich", "des", "auf",
    "für", "ist", "im", "dem", "nicht", "ein", "eine", "als", "auch", "es",
    "an", "werden", "aus", "er", "hat", "dass", "sie", "nach", "wird", "bei",
    "über", "können", "möchte", "müssen", "haben", "sein", "wieder", "immer",
    "heute", "morgen", "danke", "bitte", "hallo", "deutsch", "übersetzung",
    "wörterbuch",
  ]),
  it: new Set([
    "che", "non", "per", "una", "con", "sono", "della", "anche", "come", "più",
    "questo", "questa", "tutto", "grazie", "ciao", "molto", "quando", "dove",
    "fare", "essere", "avere", "perché", "però", "può", "siamo", "hanno",
    "questi", "queste", "quello", "quella", "sempre", "ancora", "oggi",
    "domani", "buongiorno", "italiano", "traduzione",
  ]),
};

const PREFERRED_REGIONAL_TAGS: Readonly<Record<string, string>> = {
  en: "en-us",
  pt: "pt-br",
  es: "es-es",
  fr: "fr-fr",
  de: "de-de",
  it: "it-it",
  ru: "ru-ru",
  uk: "uk-ua",
  el: "el-gr",
};

export interface DetectSpellcheckLanguageOptions {
  /** Installed OS dictionary tags (e.g. ["pt-BR", "en-US", "de-DE"]) used for tie-breaking */
  availableLanguages?: readonly string[];
  /** Optional fallback BCP-47 / ISO code when the text has zero language signal */
  fallbackLang?: string;
}

export interface ScoredSpellcheckLanguage {
  lang: string;
  score: number;
}

/**
 * Returns ranked candidate languages with positive heuristic scores for Latin,
 * Cyrillic, and Greek text. Empty array means zero language signal (ambiguous text).
 */
export function scoreSpellcheckLanguages(text: string): ScoredSpellcheckLanguage[] {
  if (!text || !text.trim()) return [];

  // Script-level detection first (high confidence)
  if (/[а-яА-ЯёЁіїєґІЇЄҐ]/.test(text)) {
    const lang = /[іїєґІЇЄҐ]/.test(text) ? "uk" : "ru";
    return [{ lang, score: 100 }];
  }
  if (/[α-ωΑ-ΩάέήίόύώΆΈΉΊΌΎΏ]/.test(text)) {
    return [{ lang: "el", score: 100 }];
  }

  const rawTokens = text
    .toLowerCase()
    .split(/[^\p{L}\p{M}'’]+/u)
    .filter((w) => w.length >= 2);

  if (rawTokens.length === 0) return [];

  const scores: Record<string, number> = {
    en: 0,
    pt: 0,
    es: 0,
    fr: 0,
    de: 0,
    it: 0,
  };

  for (const raw of rawTokens) {
    // Apostrophe contraction signals before splitting
    if (/^(?:l|d|qu|j|n|c|s|m|t)['’]/u.test(raw)) scores.fr += 1.5;
    if (/['’](?:t|re|ve|ll|m|d)$/u.test(raw)) scores.en += 2;
    if (/^(?:gl|un|dell|all|nell|sull)['’]/u.test(raw)) scores.it += 1.5;

    const parts = raw.split(/['’]+/).filter((w) => w.length >= 2);
    for (const w of parts) {
      for (const [lang, set] of Object.entries(LANG_STOPWORDS)) {
        if (set.has(w)) scores[lang] += 2;
      }
      // Strong diacritic & morphological signals
      if (/[ãõç]/u.test(w)) scores.pt += 3;
      if (/[ñ¿¡]/u.test(w)) scores.es += 3;
      if (/[ßäöü]/u.test(w)) scores.de += 2.5;
      if (/[œæêëîïù]/u.test(w)) scores.fr += 2.5;
      if (/ção$|ções$|çoes$|cao$/u.test(w)) scores.pt += 2;
      if (/ción$|ciones$/u.test(w)) scores.es += 2;
      if (/zione$|zioni$/u.test(w)) scores.it += 2;
      if (/(?:ung|keit|heit|schaft)$/u.test(w) && w.length >= 6) scores.de += 1.5;
    }
  }

  return Object.entries(scores)
    .filter(([, score]) => score > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([lang, score]) => ({ lang, score }));
}

function normalizeBaseLangTag(tag: string): string {
  const clean = tag.trim().replace(/_/g, "-").toLowerCase();
  const base = clean.split("-")[0] ?? "";
  return base;
}

/**
 * Matches a concrete BCP-47 / ISO language tag against installed OS dictionaries,
 * preferring exact matches, then canonical regional defaults (e.g. pt-BR, en-US),
 * then any base-language match.
 */
export function pickBestOsLanguage(
  requested: string,
  available: readonly string[]
): string | null {
  if (!available.length) return null;
  const clean = requested.trim();
  if (!clean || clean.toLowerCase() === "auto") {
    return (
      pickBestOsLanguage("en", available) ??
      available[0] ??
      null
    );
  }
  const norm = clean.replace(/_/g, "-").toLowerCase();
  const exact = available.find((a) => a.replace(/_/g, "-").toLowerCase() === norm);
  if (exact) return exact;

  const base = norm.split("-")[0] ?? "";
  if (!base) return available[0] ?? null;

  const preferredRegion = PREFERRED_REGIONAL_TAGS[base];
  if (preferredRegion) {
    const regional = available.find(
      (a) => a.replace(/_/g, "-").toLowerCase() === preferredRegion
    );
    if (regional) return regional;
  }

  const baseMatch = available.find((a) => {
    const aNorm = a.replace(/_/g, "-").toLowerCase();
    return aNorm === base || aNorm.startsWith(`${base}-`);
  });
  return baseMatch ?? null;
}

/**
 * Lightweight, zero-dependency language heuristic used when the user has
 * selected "Auto-Detect" as the source language.
 */
export function detectSpellcheckLanguage(
  text: string,
  preferredHint?: string,
  options?: DetectSpellcheckLanguageOptions
): string {
  const cleanHint = (preferredHint ?? "").trim();
  if (cleanHint && cleanHint.toLowerCase() !== "auto") {
    return cleanHint;
  }

  const ranked = scoreSpellcheckLanguages(text);
  const available = options?.availableLanguages;

  if (ranked.length > 0) {
    // If OS dictionary inventory is known and top candidates tie (or are close),
    // prefer an installed dictionary so native spellcheck stays accurate.
    if (available && available.length > 0) {
      const topScore = ranked[0].score;
      const tiedInstalled = ranked.find(
        (c) => c.score === topScore && pickBestOsLanguage(c.lang, available) !== null
      );
      if (tiedInstalled) return tiedInstalled.lang;
    }
    return ranked[0].lang;
  }

  const fallback = (options?.fallbackLang ?? "").trim();
  if (fallback && fallback.toLowerCase() !== "auto") {
    return normalizeBaseLangTag(fallback) || "en";
  }

  if (available && available.length > 0) {
    const enMatch = pickBestOsLanguage("en", available);
    if (enMatch) return "en";
    const firstBase = normalizeBaseLangTag(available[0]);
    if (firstBase) return firstBase;
  }

  return "en";
}

/**
 * Resolves the effective language code to send to `spellcheck_text` / `spellcheck_add_word`.
 * Concrete language codes pass through unchanged; `"auto"` / empty strings are resolved
 * via `detectSpellcheckLanguage`.
 */
export function resolveSpellcheckRequestLanguage(
  text: string,
  rawLangCode?: string,
  options?: DetectSpellcheckLanguageOptions
): string {
  return detectSpellcheckLanguage(text, rawLangCode, options);
}

/**
 * Selects the best installed OS dictionary for `(text, requested)` — mirrors the Rust
 * backend's `pick_best_os_language_for_text` behavior for deterministic testing.
 */
export function pickBestOsLanguageForText(
  text: string,
  requested: string,
  available: readonly string[]
): string | null {
  if (!available.length) return null;
  const clean = requested.trim();
  if (clean && clean.toLowerCase() !== "auto") {
    return pickBestOsLanguage(clean, available);
  }

  const ranked = scoreSpellcheckLanguages(text);
  if (ranked.length > 0) {
    for (const candidate of ranked) {
      const matched = pickBestOsLanguage(candidate.lang, available);
      if (matched) return matched;
    }
    return null;
  }

  return pickBestOsLanguage("en", available) ?? available[0] ?? null;
}

/**
 * Preserves the capitalization pattern of the original misspelled word when
 * applying a lowercase dictionary suggestion.
 */
export function preserveWordCasing(original: string, suggestion: string): string {
  if (!original || !suggestion) return suggestion;
  // If suggestion already contains intentional internal uppercase (e.g. "iPhone", "JavaScript"), keep it
  if (/[\p{Ll}][\p{Lu}]/u.test(suggestion)) return suggestion;

  const isAllUpper =
    original.length > 1 &&
    original === original.toUpperCase() &&
    original !== original.toLowerCase();
  if (isAllUpper) {
    return suggestion.toUpperCase();
  }

  const first = original[0];
  if (first && first === first.toUpperCase() && first !== first.toLowerCase()) {
    return suggestion[0].toUpperCase() + suggestion.slice(1);
  }
  return suggestion;
}

/**
 * Applies a spelling replacement at `[match.start, match.end]` cleanly while
 * computing the new caret position and offset delta.
 */
export function applySpellCorrection(
  text: string,
  match: SpellcheckMatch,
  replacement: string
): SpellCorrectionResult {
  const safeStart = Math.max(0, Math.min(match.start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(match.end, text.length));
  const nextText = text.slice(0, safeStart) + replacement + text.slice(safeEnd);
  const delta = replacement.length - (safeEnd - safeStart);
  return {
    text: nextText,
    nextCaret: safeStart + replacement.length,
    delta,
  };
}

/**
 * Keeps existing wavy underline offsets pinned accurately while the user types,
 * removing any underline whose span was directly edited and shifting downstream
 * spans by the exact edit delta.
 */
export function adjustMatchesForEdit(
  matches: SpellcheckMatch[],
  prevText: string,
  nextText: string
): SpellcheckMatch[] {
  if (matches.length === 0) return [];
  if (prevText === nextText) return matches;

  let prefix = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (prefix < minLen && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix++;
  }

  let prevEnd = prevText.length;
  let nextEnd = nextText.length;
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevText.charCodeAt(prevEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }

  const delta = nextEnd - prevEnd;
  const updated: SpellcheckMatch[] = [];

  for (const m of matches) {
    // Entirely before the edit region
    if (m.end <= prefix) {
      if (nextText.slice(m.start, m.end) === m.word) {
        updated.push(m);
      }
      continue;
    }
    // Entirely after the edit region
    if (m.start >= prevEnd) {
      const nextStart = m.start + delta;
      const nextStop = m.end + delta;
      if (
        nextStart >= 0 &&
        nextStop <= nextText.length &&
        nextText.slice(nextStart, nextStop) === m.word
      ) {
        updated.push({
          ...m,
          start: nextStart,
          end: nextStop,
        });
      }
      continue;
    }
    // Overlaps the edit region -> drop immediately so stale squiggle disappears while fixing
  }

  return updated;
}

/**
 * Validates, sorts, deduplicates, and filters spellcheck matches against
 * the user's personal dictionary and session-ignored words.
 */
export function normalizeSpellMatches(
  text: string,
  raw: SpellcheckMatch[],
  customDictionary: ReadonlySet<string>,
  ignoredWords: ReadonlySet<string>
): SpellcheckMatch[] {
  if (!text || !Array.isArray(raw) || raw.length === 0) return [];

  const valid: SpellcheckMatch[] = [];
  for (const item of raw) {
    if (!item || typeof item.word !== "string") continue;
    const start = Number(item.start);
    const end = Number(item.end);
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
    if (start < 0 || end <= start || end > text.length) continue;

    const slice = text.slice(start, end);
    if (!slice.trim()) continue;
    const lower = slice.toLowerCase();
    if (customDictionary.has(lower) || ignoredWords.has(lower)) continue;

    const seen = new Set<string>();
    const suggestions: string[] = [];
    for (const sug of Array.isArray(item.suggestions) ? item.suggestions : []) {
      const clean = typeof sug === "string" ? sug.trim() : "";
      if (!clean || clean === slice) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      suggestions.push(clean);
      if (suggestions.length >= 6) break;
    }

    valid.push({
      word: slice,
      start,
      end,
      suggestions,
    });
  }

  valid.sort((a, b) => a.start - b.start || b.end - a.end);

  // Deduplicate overlapping spans
  const nonOverlapping: SpellcheckMatch[] = [];
  let lastEnd = -1;
  for (const m of valid) {
    if (m.start < lastEnd) continue;
    nonOverlapping.push(m);
    lastEnd = m.end;
  }
  return nonOverlapping;
}

/**
 * Clamps a floating context menu position strictly inside the visible viewport
 * with margin padding so it never clips off bottom/right edges.
 */
export function clampContextMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 10
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportWidth - menuWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - menuHeight - margin);
  const left = Math.min(Math.max(margin, x), maxLeft);
  const top = Math.min(Math.max(margin, y), maxTop);
  return { left: Math.round(left), top: Math.round(top) };
}

/**
 * Bounded LRU cache for spellcheck responses keyed by provider + language + text.
 */
export class SpellcheckLruCache {
  private readonly maxEntries: number;
  private readonly store = new Map<string, SpellcheckResponse>();

  constructor(maxEntries = 64) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  static makeKey(provider: SpellcheckProvider, langCode: string, text: string): string {
    return `${provider}\u0000${langCode.toLowerCase()}\u0000${text}`;
  }

  get(key: string): SpellcheckResponse | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    this.store.delete(key);
    this.store.set(key, hit);
    return hit;
  }

  set(key: string, value: SpellcheckResponse): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, value);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

export function normalizeCustomDictionary(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim().toLowerCase();
    if (!clean || clean.length > 64 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_CUSTOM_DICTIONARY_WORDS) break;
  }
  return out;
}

export function normalizeSpellcheckProvider(raw: unknown): SpellcheckProvider {
  return raw === "yandex" ? "yandex" : "system";
}
