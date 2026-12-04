import {
  computeBackoffDelay,
  sleepAbortable,
} from "@/lib/resilience/retryPolicy";
import {
  buildBatchPromptText,
  detectSkipReason,
  escapeRegex,
  extractRetryAfterFromError,
  parseBatchResponse,
  type MaskedToken,
  type TranslationBatchItem,
  packTranslationBatches,
} from "@/lib/documents/translationEngine";
import type { GlossaryTerm } from "@/types/documents";
import type {
  BatchCellState,
  BatchItem,
  BatchRunProgress,
  BatchTargetLanguage,
  BatchTranslationOptions,
} from "./batchTypes";

/* --------------------------------- Interpolation Placeholder & Glossary Guard */

/**
 * Matches common i18n, software, and markup interpolation tokens so translators never
 * mutate variable names or format specifiers:
 *  - Mustache / Handlebars / Vue / i18next: {{name}}, {{ count }}
 *  - ICU / Python / Rust / C#: {email}, {0}, {count, plural}
 *  - Ruby / Rails: %{user}
 *  - JS template literal: ${total}
 *  - Printf / Android / iOS: %s, %d, %1$s, %.2f
 *  - Inline HTML/XML/ASS tags: <b>, </strong>, <a href="...">, {\i1}
 */
const PLACEHOLDER_RE =
  /\{\{[^}]+\}\}|%\{[^}]+\}|\$\{[^}]+\}|\{[A-Za-z0-9_]+(?:\s*,[^}]*)?\}|%(?:\d+\$)?[+-]?(?:\d+)?(?:\.\d+)?[sdifuxXoegG%]|\{\\[^}]*\}|<\/?[A-Za-z0-9]+(?:\s[^>]*)?>/g;

export function extractBatchPlaceholders(text: string): string[] {
  const found = text.match(PLACEHOLDER_RE);
  if (!found) return [];
  return found.filter((tok) => tok !== "%%");
}

export function maskBatchProtectedSpans(
  text: string,
  glossary: readonly GlossaryTerm[],
  preservePlaceholders: boolean
): { masked: string; tokens: MaskedToken[] } {
  const tokens: MaskedToken[] = [];
  let working = text;

  if (preservePlaceholders) {
    working = working.replace(PLACEHOLDER_RE, (match) => {
      const idx = tokens.length;
      const placeholder = `⟦P${idx}⟧`;
      tokens.push({ placeholder, replacement: match });
      return placeholder;
    });
  }

  const validGlossary = glossary
    .filter((g) => g.source.trim().length > 0)
    .slice()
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

export function restoreBatchProtectedSpans(
  translated: string,
  tokens: readonly MaskedToken[]
): string {
  if (tokens.length === 0) return translated;
  let output = translated;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const { placeholder, replacement } = tokens[i];
    if (output.includes(placeholder)) {
      output = output.split(placeholder).join(replacement);
      continue;
    }
    const code = placeholder.slice(1, -1); // P0 or G0
    const fuzzyRe = new RegExp(`[⟦\\[]\\s*${escapeRegex(code)}\\s*[⟧\\]]`, "gi");
    output = output.replace(fuzzyRe, replacement);
  }
  return output;
}

/**
 * Verifies that every interpolation variable present in the source text survived translation intact.
 */
export function validateBatchPlaceholders(sourceText: string, translatedText: string): string[] {
  const sourceTokens = extractBatchPlaceholders(sourceText);
  if (sourceTokens.length === 0) return [];

  const targetTokens = extractBatchPlaceholders(translatedText);
  const targetCounts = new Map<string, number>();
  for (const tok of targetTokens) {
    targetCounts.set(tok, (targetCounts.get(tok) ?? 0) + 1);
  }

  const warnings: string[] = [];
  const sourceCounts = new Map<string, number>();
  for (const tok of sourceTokens) {
    sourceCounts.set(tok, (sourceCounts.get(tok) ?? 0) + 1);
  }

  for (const [tok, expectedCount] of sourceCounts.entries()) {
    const actualCount = targetCounts.get(tok) ?? 0;
    if (actualCount < expectedCount) {
      warnings.push(`Missing variable in translation: ${tok}`);
    }
  }
  return warnings;
}

/* ------------------------------------------- Resilient Retry Wrapper */

export type BatchTranslateFn = (text: string, toLangId: number) => Promise<string>;

function isFastFailServiceError(msg: string): boolean {
  return /circuit\s*breaker|pausa\s+tempor[áa]ria|\b(401|403|503)\b|api\s*key|chave\s+de\s+api|não\s+encontrado|unauthorized|forbidden|service\s+unavailable|econnrefused|enotfound|failed\s+to\s+fetch/i.test(
    msg
  );
}

async function translateCellWithRetry(
  translate: BatchTranslateFn,
  text: string,
  toLangId: number,
  signal?: AbortSignal,
  maxRetries = 2
): Promise<string> {
  let attempt = 0;
  let prevDelayMs = 400;
  let lastError: unknown = null;

  while (attempt <= maxRetries) {
    if (signal?.aborted) {
      throw new DOMException("Batch translation cancelled.", "AbortError");
    }
    try {
      return await translate(text, toLangId);
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (isFastFailServiceError(msg)) {
        throw err;
      }
      attempt++;
      if (attempt <= maxRetries) {
        const retryAfterMs = extractRetryAfterFromError(err);
        const computed = computeBackoffDelay({
          attempt,
          baseDelayMs: 400,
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

/* --------------------------------------- Multi-Language Batch Orchestrator */

export interface CellTargetKey {
  itemId: string;
  langId: number;
}

export interface RunBatchTranslationParams {
  items: readonly BatchItem[];
  targetLanguages: readonly BatchTargetLanguage[];
  options: BatchTranslationOptions;
  translate: BatchTranslateFn;
  signal?: AbortSignal;
  waitIfPaused?: () => Promise<void>;
  /** Restrict run to specific (itemId, langId) pairs, e.g. retry failed or single cell. */
  onlyCells?: readonly CellTargetKey[];
  /** Skip cells already in status "done" unless explicitly listed in `onlyCells`. */
  skipCompleted?: boolean;
  onCellUpdate?: (itemId: string, langId: number, patch: BatchCellState) => void;
  onProgress?: (progress: BatchRunProgress) => void;
}

export interface RunBatchTranslationSummary extends BatchRunProgress {
  aborted: boolean;
}

interface QueuedBatchUnit {
  langId: number;
  items: TranslationBatchItem[];
  itemById: Map<string, BatchItem>;
  duplicates: Map<string, TranslationBatchItem[]>;
}

function cellKey(itemId: string, langId: number): string {
  return `${itemId}\0${langId}`;
}

export async function runBatchTranslation(
  params: RunBatchTranslationParams
): Promise<RunBatchTranslationSummary> {
  const {
    items,
    targetLanguages,
    options,
    translate,
    signal,
    waitIfPaused,
    onlyCells,
    skipCompleted = true,
    onCellUpdate,
    onProgress,
  } = params;

  const startedAt = performance.now();
  const allowedCellSet = onlyCells
    ? new Set(onlyCells.map((c) => cellKey(c.itemId, c.langId)))
    : null;

  const itemById = new Map<string, BatchItem>(items.map((item) => [item.id, item]));
  // Per-language Translation Memory cache (seeded from already-done cells)
  const tmByLang = new Map<number, Map<string, string>>();
  for (const lang of targetLanguages) {
    const cache = new Map<string, string>();
    for (const item of items) {
      const existing = item.cells[lang.id];
      if (
        existing &&
        existing.status === "done" &&
        existing.translatedText.trim() &&
        !allowedCellSet?.has(cellKey(item.id, lang.id))
      ) {
        const key = item.sourceText.trim();
        if (key && !cache.has(key)) cache.set(key, existing.translatedText);
      }
    }
    tmByLang.set(lang.id, cache);
  }

  let totalCells = 0;
  let completedCells = 0;
  let translatedCells = 0;
  let skippedCells = 0;
  let errorCells = 0;
  let warningCells = 0;
  let cacheHits = 0;
  let apiCalls = 0;

  const emitProgress = () => {
    const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
    const itemsPerSec = Number(((completedCells / elapsedMs) * 1000).toFixed(2));
    const remaining = Math.max(0, totalCells - completedCells);
    const etaMs =
      completedCells > 0 && remaining > 0
        ? Math.round((remaining / completedCells) * elapsedMs)
        : remaining === 0
          ? 0
          : null;
    onProgress?.({
      totalCells,
      completedCells,
      translatedCells,
      skippedCells,
      errorCells,
      warningCells,
      cacheHits,
      apiCalls,
      elapsedMs,
      itemsPerSec,
      etaMs,
    });
  };

  const workUnits: QueuedBatchUnit[] = [];

  for (const lang of targetLanguages) {
    const tmCache = tmByLang.get(lang.id) ?? new Map<string, string>();
    const uniquePending: TranslationBatchItem[] = [];
    const duplicatesByKey = new Map<string, TranslationBatchItem[]>();

    for (const item of items) {
      if (allowedCellSet && !allowedCellSet.has(cellKey(item.id, lang.id))) {
        continue;
      }
      const existing = item.cells[lang.id];
      if (!allowedCellSet && skipCompleted && existing?.status === "done" && existing.translatedText.trim()) {
        continue;
      }

      totalCells += 1;

      if (options.skipNonTranslatable) {
        const skipReason = detectSkipReason(item.sourceText);
        if (skipReason) {
          skippedCells += 1;
          completedCells += 1;
          onCellUpdate?.(item.id, lang.id, {
            status: "skipped",
            translatedText: item.sourceText,
            edited: false,
            skipReason,
            warnings: [],
          });
          continue;
        }
      }

      const dedupKey = item.sourceText.trim();
      const cached = tmCache.get(dedupKey);
      if (cached !== undefined) {
        const warnings = options.preservePlaceholders
          ? validateBatchPlaceholders(item.sourceText, cached)
          : [];
        if (warnings.length > 0) warningCells += 1;
        cacheHits += 1;
        translatedCells += 1;
        completedCells += 1;
        onCellUpdate?.(item.id, lang.id, {
          status: "done",
          translatedText: cached,
          edited: false,
          warnings,
          fromCache: true,
        });
        continue;
      }

      const { masked, tokens } = maskBatchProtectedSpans(
        item.sourceText,
        options.glossary,
        options.preservePlaceholders
      );

      const batchItem: TranslationBatchItem = {
        segmentId: item.id,
        maskedText: masked,
        tokens,
        cacheKey: dedupKey,
      };

      const dupList = duplicatesByKey.get(dedupKey);
      if (dupList) {
        dupList.push(batchItem);
      } else {
        duplicatesByKey.set(dedupKey, []);
        uniquePending.push(batchItem);
      }
    }

    if (uniquePending.length === 0) continue;

    const batches = options.enableBatchPacking
      ? packTranslationBatches(uniquePending, {
          maxItemsPerBatch: Math.max(1, options.maxItemsPerPack),
          maxCharsPerBatch: Math.max(200, options.maxCharsPerPack),
        })
      : uniquePending.map((it) => ({ items: [it], totalChars: it.maskedText.length }));

    for (const batch of batches) {
      workUnits.push({
        langId: lang.id,
        items: batch.items,
        itemById,
        duplicates: duplicatesByKey,
      });
    }
  }

  emitProgress();

  const applySuccess = (
    unit: QueuedBatchUnit,
    batchItem: TranslationBatchItem,
    rawTranslated: string,
    latencyMs: number
  ) => {
    const srcItem = unit.itemById.get(batchItem.segmentId);
    const restored = restoreBatchProtectedSpans(rawTranslated, batchItem.tokens);
    const tmCache = tmByLang.get(unit.langId);
    tmCache?.set(batchItem.cacheKey, restored);

    const warnings =
      options.preservePlaceholders && srcItem
        ? validateBatchPlaceholders(srcItem.sourceText, restored)
        : [];
    if (warnings.length > 0) warningCells += 1;

    translatedCells += 1;
    completedCells += 1;
    onCellUpdate?.(batchItem.segmentId, unit.langId, {
      status: "done",
      translatedText: restored,
      edited: false,
      warnings,
      latencyMs,
      fromCache: false,
    });

    // Fan-out instantaneously to duplicate rows in the same language
    const dups = unit.duplicates.get(batchItem.cacheKey) ?? [];
    for (const dup of dups) {
      const dupSrc = unit.itemById.get(dup.segmentId);
      const dupWarnings =
        options.preservePlaceholders && dupSrc
          ? validateBatchPlaceholders(dupSrc.sourceText, restored)
          : [];
      if (dupWarnings.length > 0) warningCells += 1;
      cacheHits += 1;
      translatedCells += 1;
      completedCells += 1;
      onCellUpdate?.(dup.segmentId, unit.langId, {
        status: "done",
        translatedText: restored,
        edited: false,
        warnings: dupWarnings,
        fromCache: true,
      });
    }
  };

  const applyError = (unit: QueuedBatchUnit, batchItem: TranslationBatchItem, errMsg: string) => {
    errorCells += 1;
    completedCells += 1;
    onCellUpdate?.(batchItem.segmentId, unit.langId, {
      status: "error",
      translatedText: "",
      edited: false,
      error: errMsg,
      warnings: [],
    });
    const dups = unit.duplicates.get(batchItem.cacheKey) ?? [];
    for (const dup of dups) {
      errorCells += 1;
      completedCells += 1;
      onCellUpdate?.(dup.segmentId, unit.langId, {
        status: "error",
        translatedText: "",
        edited: false,
        error: errMsg,
        warnings: [],
      });
    }
  };

  let cursor = 0;
  let aborted = false;

  const worker = async () => {
    while (cursor < workUnits.length) {
      if (signal?.aborted) {
        aborted = true;
        return;
      }
      if (waitIfPaused) {
        await waitIfPaused();
        if (signal?.aborted) {
          aborted = true;
          return;
        }
      }

      const idx = cursor++;
      const unit = workUnits[idx];
      if (!unit) return;

      // Mark items as translating
      for (const bi of unit.items) {
        onCellUpdate?.(bi.segmentId, unit.langId, {
          status: "translating",
          translatedText: "",
          edited: false,
          warnings: [],
        });
      }

      const unitStart = performance.now();
      const prompt = buildBatchPromptText(unit.items);
      let parsedList: string[] | null = null;
      let batchError: string | null = null;

      try {
        apiCalls += 1;
        const rawResp = await translateCellWithRetry(translate, prompt, unit.langId, signal);
        parsedList = parseBatchResponse(rawResp, unit.items.length);
      } catch (err) {
        if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          aborted = true;
          return;
        }
        batchError = err instanceof Error ? err.message : String(err);
      }

      const unitLatency = Math.max(1, Math.round(performance.now() - unitStart));

      if (parsedList && parsedList.length === unit.items.length) {
        for (let i = 0; i < unit.items.length; i++) {
          applySuccess(unit, unit.items[i], parsedList[i], Math.round(unitLatency / unit.items.length));
        }
        emitProgress();
        continue;
      }

      // Single-item failure or service-wide circuit breaker / unavailable -> fail pack directly without storming upstream
      if (unit.items.length === 1 || (batchError && isFastFailServiceError(batchError))) {
        const msg = batchError || "Translation failed";
        for (const bi of unit.items) {
          applyError(unit, bi, msg);
        }
        emitProgress();
        continue;
      }

      // Multi-item marker mismatch or pack failure -> transparent per-item fallback
      for (const bi of unit.items) {
        if (signal?.aborted) {
          aborted = true;
          return;
        }
        if (waitIfPaused) {
          await waitIfPaused();
          if (signal?.aborted) {
            aborted = true;
            return;
          }
        }
        const singleStart = performance.now();
        try {
          apiCalls += 1;
          const singleResp = await translateCellWithRetry(
            translate,
            bi.maskedText,
            unit.langId,
            signal
          );
          const singleLatency = Math.max(1, Math.round(performance.now() - singleStart));
          applySuccess(unit, bi, singleResp, singleLatency);
        } catch (err) {
          if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
            aborted = true;
            return;
          }
          applyError(unit, bi, err instanceof Error ? err.message : String(err));
        }
        emitProgress();
      }
    }
  };

  const workerCount = Math.max(1, Math.min(options.concurrency, workUnits.length || 1));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
  const itemsPerSec = Number(((completedCells / elapsedMs) * 1000).toFixed(2));
  const summary: RunBatchTranslationSummary = {
    totalCells,
    completedCells,
    translatedCells,
    skippedCells,
    errorCells,
    warningCells,
    cacheHits,
    apiCalls,
    elapsedMs,
    itemsPerSec,
    etaMs: aborted ? null : 0,
    aborted,
  };
  onProgress?.(summary);
  return summary;
}
