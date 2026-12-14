import type {
  ContextWindowPair,
  DocumentSegment,
  DocumentTranslationOptions,
  GlossaryTerm,
  TranslationMemoryMatch,
} from "@/types/documents";
import {
  ResilientHttpError,
  computeBackoffDelay,
  sleepAbortable,
} from "@/lib/resilience/retryPolicy";
import { translateNow } from "@/lib/i18n/i18nEngine";

const PURE_URL_RE = /^(?:https?:\/\/|www\.)\S+$/i;
const PURE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PURE_NUMERIC_SYMBOL_RE = /^[\d\s.,:%$€£¥R+\-*/=()[\]{}#@!?<>~^&_\\|'"`]+$/;

export function detectSkipReason(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return translateNow("ui_documents.skip_empty", undefined, "Empty");
  if (PURE_URL_RE.test(trimmed)) return "URL";
  if (PURE_EMAIL_RE.test(trimmed)) return "E-mail";
  if (PURE_NUMERIC_SYMBOL_RE.test(trimmed)) {
    return translateNow("ui_documents.skip_numeric_symbols", undefined, "Numeric / Symbols");
  }
  return null;
}

/* ------------------------------------------- Inline Tag & Glossary Masking */

export interface MaskedToken {
  placeholder: string;
  replacement: string;
}

export interface MaskedTextResult {
  masked: string;
  tokens: MaskedToken[];
}

/**
 * Protects:
 * 1. ASS/SSA override tags (`{\pos(320,40)}`, `{\an8}`, `{\i1}`) & hard breaks (`\N`, `\n`, `\h`)
 * 2. HTML / EPUB / Subtitle inline tags (`<i>`, `<b>`, `<em>`, `<strong>`, `<v Speaker>`, `<ruby>`, `<rt>`, `<span ...>`, `<a ...>`, `<br/>`)
 * 3. Markdown inline code spans (`` `code` ``) & link destination URLs (`](https://...)`)
 * 4. Developer i18n interpolation placeholders (`{{var}}`, `%{var}`, `${var}`, `{name}`, `%1$s`, `%d`, `%s`)
 */
const INLINE_TAG_RE =
  /\{\\[^}]*\}|\\[Nnh]|<\/?(?:i|b|u|c|v|em|strong|small|sub|sup|ruby|rt|rp|span|a|br|lang|font|cite|q|mark|abbr)(?:\.[^>\s]+|\s[^>]*)?\/?>|`[^`\n]+`|(?<=\])\((?:https?:\/\/|mailto:|\/|#)[^)\s]+(?:\s+"[^"]*")?\)|\{\{[^{}\n]+\}\}|%\{[a-zA-Z0-9_.-]+\}|\$\{[a-zA-Z0-9_.-]+\}|\{[a-zA-Z0-9_.-]+\}|%(?:\d+\$)?[+#0\- ]*(?:\d+)?(?:\.\d+)?[sdifuxXoebg%]/gi;

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const GLOSSARY_STORAGE_KEY = "hibi:documents:glossary:v1";

export function loadSavedGlossary(): GlossaryTerm[] {
  try {
    const raw = window.localStorage.getItem(GLOSSARY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is GlossaryTerm =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as GlossaryTerm).id === "string" &&
        typeof (item as GlossaryTerm).source === "string" &&
        typeof (item as GlossaryTerm).target === "string"
    );
  } catch {
    return [];
  }
}

export function maskProtectedSpans(
  text: string,
  glossary: GlossaryTerm[],
  preserveInlineTags: boolean
): MaskedTextResult {
  const tokens: MaskedToken[] = [];
  let working = text;

  // 1. Protect subtitle / EPUB / Markdown / i18n placeholders first so glossary never mutates attributes or code
  if (preserveInlineTags) {
    working = working.replace(INLINE_TAG_RE, (match) => {
      const idx = tokens.length;
      const placeholder = `⟦T${idx}⟧`;
      tokens.push({ placeholder, replacement: match });
      return placeholder;
    });
  }

  // 2. Protect Glossary terms (longest source terms first to avoid partial overlap)
  const validGlossary = glossary
    .filter((g) => g.source.trim().length > 0)
    .sort((a, b) => b.source.trim().length - a.source.trim().length);

  for (const term of validGlossary) {
    const src = term.source.trim();
    const target = term.target.trim() || src;
    const escaped = escapeRegex(src);
    const wordBounded = /^[A-Za-z0-9À-ÖØ-öø-ÿ_]+$/.test(src);
    const pattern = wordBounded
      ? `(?<![A-Za-z0-9À-ÖØ-öø-ÿ_])${escaped}(?![A-Za-z0-9À-ÖØ-öø-ÿ_])`
      : escaped;
    const flags = term.caseSensitive ? "g" : "gi";
    const re = new RegExp(pattern, flags);

    working = working.replace(re, () => {
      const idx = tokens.length;
      const placeholder = `⟦G${idx}⟧`;
      tokens.push({ placeholder, replacement: target });
      return placeholder;
    });
  }

  return { masked: working, tokens };
}

export function restoreProtectedSpans(translated: string, tokens: MaskedToken[]): string {
  if (tokens.length === 0) return translated;
  let output = translated;
  // Restore in reverse order in case placeholders sit adjacent
  for (let i = tokens.length - 1; i >= 0; i--) {
    const { placeholder, replacement } = tokens[i];
    if (output.includes(placeholder)) {
      output = output.split(placeholder).join(replacement);
      continue;
    }
    // Tolerate translators that add spaces inside brackets: "⟦ G0 ⟧" or "[G0]"
    const code = placeholder.slice(1, -1); // e.g. G0 or T0
    const fuzzyRe = new RegExp(`[⟦\\[]\\s*${escapeRegex(code)}\\s*[⟧\\]]`, "gi");
    output = output.replace(fuzzyRe, replacement);
  }
  return output;
}

/* ------------------------------------------- Context-Aware Batch Packing */

export interface TranslationBatchItem {
  segmentId: string;
  sourceText?: string;
  maskedText: string;
  tokens: MaskedToken[];
  cacheKey: string;
  fuzzyMatch?: TranslationMemoryMatch;
}

export interface TranslationBatch {
  items: TranslationBatchItem[];
  totalChars: number;
}

export const DOC_BATCH_LIMITS = {
  ai: { maxCharsPerBatch: 4200, maxItemsPerBatch: 16 },
  native: { maxCharsPerBatch: 2000, maxItemsPerBatch: 10 },
} as const;

export function packTranslationBatches(
  items: TranslationBatchItem[],
  options: { maxCharsPerBatch: number; maxItemsPerBatch: number }
): TranslationBatch[] {
  const batches: TranslationBatch[] = [];
  let current: TranslationBatchItem[] = [];
  let currentChars = 0;

  for (const item of items) {
    const itemLen = item.maskedText.length + 20;
    const exceedsChars = current.length > 0 && currentChars + itemLen > options.maxCharsPerBatch;
    const exceedsCount = current.length >= options.maxItemsPerBatch;

    if (exceedsChars || exceedsCount) {
      batches.push({ items: current, totalChars: currentChars });
      current = [];
      currentChars = 0;
    }
    current.push(item);
    currentChars += itemLen;
  }

  if (current.length > 0) {
    batches.push({ items: current, totalChars: currentChars });
  }
  return batches;
}

export function buildBatchPromptText(items: TranslationBatchItem[]): string {
  if (items.length === 1) return items[0].maskedText;
  return items
    .map((item, idx) => `[[[HB${idx}]]]\n${item.maskedText}`)
    .join("\n\n");
}

/**
 * Strictly parses a batched translator response back into exact per-item strings.
 * Returns `null` if the translator stripped or reordered markers so the caller
 * can transparently fall back to per-item translation with zero misalignment.
 */
export function parseBatchResponse(
  rawResponse: string,
  expectedCount: number
): string[] | null {
  if (expectedCount === 1) {
    return [rawResponse.trim()];
  }
  const markerRe = /\[\[\[\s*HB\s*(\d+)\s*\]\]\]/gi;
  const matches: { idx: number; start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = markerRe.exec(rawResponse)) !== null) {
    matches.push({
      idx: Number.parseInt(m[1], 10),
      start: m.index,
      end: m.index + m[0].length,
    });
  }

  if (matches.length !== expectedCount) {
    return null;
  }

  const results = new Array<string>(expectedCount).fill("");
  const seen = new Set<number>();
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    if (cur.idx < 0 || cur.idx >= expectedCount || seen.has(cur.idx)) {
      return null;
    }
    seen.add(cur.idx);
    const contentEnd = i + 1 < matches.length ? matches[i + 1].start : rawResponse.length;
    results[cur.idx] = rawResponse.slice(cur.end, contentEnd).trim();
  }

  return seen.size === expectedCount ? results : null;
}

/* ------------------------------------------- Resilient Orchestrator Runner */

export interface TranslateCallContext {
  contextWindow?: ContextWindowPair[];
}

export type TranslateFn = (
  text: string,
  callContext?: TranslateCallContext
) => Promise<string>;

export interface SegmentUpdatePatch {
  status: DocumentSegment["status"];
  translatedText: string;
  error: string | null;
  skipReason?: string;
  tmMatch?: TranslationMemoryMatch;
}

export interface RunDocumentTranslationParams {
  segments: DocumentSegment[];
  options: DocumentTranslationOptions;
  isAiEngine: boolean;
  translate: TranslateFn;
  signal?: AbortSignal;
  waitIfPaused?: () => Promise<void>;
  onSegmentUpdate?: (segmentId: string, patch: SegmentUpdatePatch) => void;
  onStatsUpdate?: (stats: { cacheHits: number; tmHits: number; apiCalls: number }) => void;
  onlySegmentIds?: Set<string>;
  /** Optional persistent local cache lookup (checked before packing API batches when glossary is empty). */
  lookupExternalCache?: (text: string) => string | null;
  /** Optional persistent local cache writer called per successfully translated segment. */
  storeExternalCache?: (text: string, translated: string) => void;
  /** Optional cross-document Translation Memory lookup returning exact (100%) or fuzzy (80–99%) match. */
  lookupTranslationMemory?: (text: string) => TranslationMemoryMatch | null;
  /** Optional cross-document Translation Memory writer called per successfully translated segment. */
  storeTranslationMemory?: (sourceText: string, translatedText: string) => void;
}

export interface RunDocumentTranslationSummary {
  translated: number;
  skipped: number;
  errors: number;
  cacheHits: number;
  tmHits: number;
  fuzzySuggestions: number;
  apiCalls: number;
  aborted: boolean;
}

export function extractRetryAfterFromError(err: unknown): number | null {
  if (err instanceof ResilientHttpError && typeof err.retryAfterMs === "number") {
    return err.retryAfterMs;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const secMatch = msg.match(/retry[- ]after[:\s]+(\d+(?:\.\d+)?)\s*s?/i);
  if (secMatch) {
    const sec = Number(secMatch[1]);
    if (Number.isFinite(sec) && sec >= 0) {
      return Math.min(15_000, Math.round(sec * 1000));
    }
  }
  return null;
}

async function translateWithRetry(
  translate: TranslateFn,
  text: string,
  callContext: TranslateCallContext | undefined,
  signal?: AbortSignal,
  maxRetries = 2
): Promise<string> {
  let attempt = 0;
  let prevDelayMs = 450;
  let lastError: unknown = null;
  while (attempt <= maxRetries) {
    if (signal?.aborted) {
      throw new DOMException("Translation cancelled.", "AbortError");
    }
    try {
      const result = callContext ? await translate(text, callContext) : await translate(text);
      return result;
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      // Do not retry deterministic config / auth errors
      if (/401|403|api key|chave|não encontrado/i.test(msg)) {
        throw err;
      }
      attempt++;
      if (attempt <= maxRetries) {
        const retryAfterMs = extractRetryAfterFromError(err);
        const computed = computeBackoffDelay({
          attempt,
          baseDelayMs: 450,
          maxDelayMs: 8_000,
          strategy: "equal",
          prevDelayMs,
          retryAfterMs,
          respectRetryAfter: true,
        });
        prevDelayMs = computed.delayMs;
        await sleepAbortable(computed.delayMs, signal).catch(() => {});
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function runDocumentTranslation(
  params: RunDocumentTranslationParams
): Promise<RunDocumentTranslationSummary> {
  const {
    segments,
    options,
    isAiEngine,
    translate,
    signal,
    waitIfPaused,
    onSegmentUpdate,
    onStatsUpdate,
    onlySegmentIds,
    lookupExternalCache,
    storeExternalCache,
    lookupTranslationMemory,
    storeTranslationMemory,
  } = params;

  const canUseExternalCache = options.glossary.length === 0;
  const useTm = options.useTranslationMemory !== false;
  const tmAutoThreshold = Math.min(100, Math.max(80, options.tmAutoApplyThreshold ?? 100));
  const contextWindowSize = isAiEngine ? Math.min(3, Math.max(0, options.contextWindowSize ?? 3)) : 0;

  const tmCache = new Map<string, string>();
  const pendingItems: TranslationBatchItem[] = [];
  const duplicatesByKey = new Map<string, TranslationBatchItem[]>();
  const rollingContext: ContextWindowPair[] = [];

  const pushRollingContext = (source: string, target: string) => {
    if (contextWindowSize <= 0) return;
    const s = source.trim();
    const t = target.trim();
    if (!s || !t) return;
    rollingContext.push({ source: s, target: t });
    if (rollingContext.length > contextWindowSize) {
      rollingContext.splice(0, rollingContext.length - contextWindowSize);
    }
  };

  let translated = 0;
  let skipped = 0;
  let errors = 0;
  let cacheHits = 0;
  let tmHits = 0;
  let fuzzySuggestions = 0;
  let apiCalls = 0;

  // Seed in-document cache & initial rolling context from already completed/edited segments
  for (const seg of segments) {
    if (seg.status === "done" && seg.translatedText.trim() && !onlySegmentIds?.has(seg.id)) {
      const key = seg.sourceText.trim();
      if (key && !tmCache.has(key)) {
        tmCache.set(key, seg.translatedText);
      }
      pushRollingContext(seg.sourceText, seg.translatedText);
    }
  }

  for (const seg of segments) {
    if (onlySegmentIds && !onlySegmentIds.has(seg.id)) {
      continue;
    }
    if (!onlySegmentIds && seg.status === "done" && seg.translatedText.trim()) {
      translated++;
      continue;
    }

    if (options.skipCodeAndUrls) {
      const reason = detectSkipReason(seg.sourceText);
      if (reason) {
        skipped++;
        onSegmentUpdate?.(seg.id, {
          status: "skipped",
          translatedText: seg.sourceText,
          error: null,
          skipReason: reason,
        });
        continue;
      }
    }

    const cacheKey = seg.sourceText.trim();

    // 1. Cross-document Translation Memory lookup (exact 100% or fuzzy 80–99%)
    let fuzzyMatch: TranslationMemoryMatch | undefined;
    if (useTm && lookupTranslationMemory && !onlySegmentIds) {
      const match = lookupTranslationMemory(cacheKey);
      if (match) {
        if (match.score >= tmAutoThreshold) {
          tmHits++;
          cacheHits++;
          translated++;
          tmCache.set(cacheKey, match.matchedTarget);
          pushRollingContext(seg.sourceText, match.matchedTarget);
          onSegmentUpdate?.(seg.id, {
            status: "done",
            translatedText: match.matchedTarget,
            error: null,
            skipReason: undefined,
            tmMatch: { ...match, applied: true },
          });
          onStatsUpdate?.({ cacheHits, tmHits, apiCalls });
          continue;
        } else if (match.score >= 80) {
          fuzzySuggestions++;
          fuzzyMatch = { ...match, applied: false };
        }
      }
    }

    // 2. In-document & external cache lookup
    let cached = tmCache.get(cacheKey);
    if (cached === undefined && canUseExternalCache && lookupExternalCache && !onlySegmentIds) {
      const externalHit = lookupExternalCache(cacheKey);
      if (externalHit !== null && externalHit.trim().length > 0) {
        cached = externalHit;
        tmCache.set(cacheKey, externalHit);
      }
    }
    if (cached !== undefined) {
      cacheHits++;
      translated++;
      pushRollingContext(seg.sourceText, cached);
      onSegmentUpdate?.(seg.id, {
        status: "done",
        translatedText: cached,
        error: null,
        skipReason: undefined,
        ...(fuzzyMatch ? { tmMatch: fuzzyMatch } : {}),
      });
      onStatsUpdate?.({ cacheHits, tmHits, apiCalls });
      continue;
    }

    const { masked, tokens } = maskProtectedSpans(
      seg.sourceText,
      options.glossary,
      options.preserveInlineTags
    );

    const item: TranslationBatchItem = {
      segmentId: seg.id,
      sourceText: seg.sourceText,
      maskedText: masked,
      tokens,
      cacheKey,
      fuzzyMatch,
    };

    // Deduplicate identical segments within this run
    const existingList = duplicatesByKey.get(cacheKey);
    if (existingList) {
      existingList.push(item);
    } else {
      duplicatesByKey.set(cacheKey, []);
      pendingItems.push(item);
    }
  }

  const batchLimits = isAiEngine ? DOC_BATCH_LIMITS.ai : DOC_BATCH_LIMITS.native;
  const batches = packTranslationBatches(pendingItems, batchLimits);

  const applyItemSuccess = (item: TranslationBatchItem, rawTranslated: string) => {
    const finalText = restoreProtectedSpans(rawTranslated.trim(), item.tokens);
    const resolvedSource = item.sourceText ?? item.cacheKey;
    tmCache.set(item.cacheKey, finalText);
    pushRollingContext(resolvedSource, finalText);

    if (canUseExternalCache && storeExternalCache && finalText.trim().length > 0) {
      storeExternalCache(item.cacheKey, finalText);
    }
    if (useTm && storeTranslationMemory && finalText.trim().length > 0) {
      storeTranslationMemory(resolvedSource, finalText);
    }

    translated++;
    onSegmentUpdate?.(item.segmentId, {
      status: "done",
      translatedText: finalText,
      error: null,
      skipReason: undefined,
      ...(item.fuzzyMatch ? { tmMatch: item.fuzzyMatch } : {}),
    });

    const dupes = duplicatesByKey.get(item.cacheKey);
    if (dupes && dupes.length > 0) {
      for (const d of dupes) {
        cacheHits++;
        translated++;
        onSegmentUpdate?.(d.segmentId, {
          status: "done",
          translatedText: finalText,
          error: null,
          skipReason: undefined,
          ...(d.fuzzyMatch ? { tmMatch: d.fuzzyMatch } : {}),
        });
      }
      duplicatesByKey.delete(item.cacheKey);
    }
    onStatsUpdate?.({ cacheHits, tmHits, apiCalls });
  };

  const applyItemError = (item: TranslationBatchItem, message: string) => {
    errors++;
    onSegmentUpdate?.(item.segmentId, {
      status: "error",
      translatedText: "",
      error: message,
      skipReason: undefined,
      ...(item.fuzzyMatch ? { tmMatch: item.fuzzyMatch } : {}),
    });
    const dupes = duplicatesByKey.get(item.cacheKey);
    if (dupes && dupes.length > 0) {
      for (const d of dupes) {
        errors++;
        onSegmentUpdate?.(d.segmentId, {
          status: "error",
          translatedText: "",
          error: message,
          skipReason: undefined,
          ...(d.fuzzyMatch ? { tmMatch: d.fuzzyMatch } : {}),
        });
      }
      duplicatesByKey.delete(item.cacheKey);
    }
  };

  let nextBatchIdx = 0;
  // When LLM context window is active, process batches in chronological order so each batch
  // receives the last 2–3 translated sentences from the preceding batch for pronoun/tone consistency.
  const effectiveConcurrency =
    contextWindowSize > 0 && batches.length > 1 ? 1 : options.concurrency;
  const workerCount = Math.max(1, Math.min(4, effectiveConcurrency, batches.length || 1));

  const runWorker = async () => {
    while (true) {
      if (signal?.aborted) return;
      if (waitIfPaused) await waitIfPaused();
      if (signal?.aborted) return;

      const idx = nextBatchIdx++;
      if (idx >= batches.length) return;
      const batch = batches[idx];

      for (const item of batch.items) {
        onSegmentUpdate?.(item.segmentId, {
          status: "translating",
          translatedText: "",
          error: null,
          skipReason: undefined,
          ...(item.fuzzyMatch ? { tmMatch: item.fuzzyMatch } : {}),
        });
      }

      const activeContextWindow =
        contextWindowSize > 0 && rollingContext.length > 0
          ? rollingContext.slice(-contextWindowSize)
          : undefined;
      const callContext: TranslateCallContext | undefined = activeContextWindow
        ? { contextWindow: activeContextWindow }
        : undefined;

      try {
        const prompt = buildBatchPromptText(batch.items);
        apiCalls++;
        onStatsUpdate?.({ cacheHits, tmHits, apiCalls });
        const rawBatchOut = await translateWithRetry(translate, prompt, callContext, signal);
        const parsed = parseBatchResponse(rawBatchOut, batch.items.length);

        if (parsed) {
          for (let i = 0; i < batch.items.length; i++) {
            applyItemSuccess(batch.items[i], parsed[i]);
          }
          continue;
        }

        // Resilient fallback: engine stripped batch delimiters -> translate each item individually
        for (const item of batch.items) {
          if (signal?.aborted) return;
          if (waitIfPaused) await waitIfPaused();
          try {
            apiCalls++;
            onStatsUpdate?.({ cacheHits, tmHits, apiCalls });
            const itemCtx =
              contextWindowSize > 0 && rollingContext.length > 0
                ? { contextWindow: rollingContext.slice(-contextWindowSize) }
                : undefined;
            const singleOut = await translateWithRetry(
              translate,
              item.maskedText,
              itemCtx,
              signal
            );
            applyItemSuccess(item, singleOut);
          } catch (singleErr) {
            if (signal?.aborted) return;
            const msg = singleErr instanceof Error ? singleErr.message : String(singleErr);
            applyItemError(item, msg);
          }
        }
      } catch (batchErr) {
        if (signal?.aborted) return;
        const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
        for (const item of batch.items) {
          applyItemError(item, msg);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return {
    translated,
    skipped,
    errors,
    cacheHits,
    tmHits,
    fuzzySuggestions,
    apiCalls,
    aborted: Boolean(signal?.aborted),
  };
}
