import type { TranslationMemoryMatch } from "@/types/documents";
import { decodeXmlEntities, escapeXmlText } from "@/lib/documents/docxFormat";

export const TM_STORAGE_KEY = "hibi:documents:tm:v1";
export const MAX_TM_ENTRIES = 5000;
export const DEFAULT_MIN_FUZZY_SCORE = 80;

export interface TranslationMemoryEntry {
  id: string;
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  targetText: string;
  normSource: string;
  updatedAt: number;
  usageCount: number;
  originDoc?: string;
}

export interface TranslationMemoryStats {
  totalEntries: number;
  languagePairs: number;
  totalReuses: number;
}

export function normalizeTmLangCode(code: string | undefined): string {
  const clean = (code ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (!clean || clean === "auto" || clean === "detect") return "auto";
  // Keep primary subtag for broad cross-document reuse (e.g. pt-br -> pt, en-us -> en)
  return clean.split("-")[0] || clean;
}

export function normalizeTmText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function buildCharTrigrams(norm: string): Set<string> {
  const padded = `  ${norm}  `;
  const set = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) {
    set.add(padded.slice(i, i + 3));
  }
  return set;
}

function trigramDiceSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const gram of small) {
    if (large.has(gram)) overlap++;
  }
  return (2 * overlap) / (a.size + b.size);
}

/**
 * Memory-efficient banded/rolling-row Levenshtein edit distance.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const lenA = a.length;
  const lenB = b.length;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  // Keep `b` as the shorter string to minimize row memory
  let s1 = a;
  let s2 = b;
  if (lenB > lenA) {
    s1 = b;
    s2 = a;
  }

  const m = s1.length;
  const n = s2.length;
  const prev = new Int32Array(n + 1);
  const curr = new Int32Array(n + 1);

  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ch1 = s1.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ch1 === s2.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    prev.set(curr);
  }

  return prev[n];
}

/**
 * Computes a deterministic 0–100 fuzzy similarity percentage between two source segments.
 * - Exact normalized match => 100
 * - Non-exact match => hybrid normalized Levenshtein (75%) + character trigram Dice (25%), capped at 99
 */
export function computeTmSimilarityScore(sourceA: string, sourceB: string): number {
  const normA = normalizeTmText(sourceA);
  const normB = normalizeTmText(sourceB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 100;

  const maxLen = Math.max(normA.length, normB.length);
  const minLen = Math.min(normA.length, normB.length);
  // Fast upper-bound prune: if length ratio alone makes >= 70% impossible, bail early
  if (minLen / maxLen < 0.55) return Math.round((minLen / maxLen) * 100);

  const triA = buildCharTrigrams(normA);
  const triB = buildCharTrigrams(normB);
  const diceSim = trigramDiceSimilarity(triA, triB);

  // Skip full Levenshtein DP for very long dissimilar paragraphs
  if (maxLen > 400 && diceSim < 0.55) {
    return Math.min(99, Math.round(diceSim * 100));
  }

  const dist = levenshteinDistance(normA, normB);
  const levSim = Math.max(0, 1 - dist / maxLen);
  const blended = levSim * 0.75 + diceSim * 0.25;
  return Math.min(99, Math.max(0, Math.round(blended * 100)));
}

function langPairMatches(
  entrySource: string,
  entryTarget: string,
  querySource: string,
  queryTarget: string
): boolean {
  const eTgt = normalizeTmLangCode(entryTarget);
  const qTgt = normalizeTmLangCode(queryTarget);
  if (eTgt !== qTgt) return false;

  const eSrc = normalizeTmLangCode(entrySource);
  const qSrc = normalizeTmLangCode(querySource);
  if (eSrc === qSrc) return true;
  return eSrc === "auto" || qSrc === "auto";
}

function makeExactKey(sourceLang: string, targetLang: string, normSource: string): string {
  return `${normalizeTmLangCode(sourceLang)}::${normalizeTmLangCode(targetLang)}::${normSource}`;
}

export class TranslationMemoryStore {
  private entries: TranslationMemoryEntry[] = [];
  private exactIndex = new Map<string, TranslationMemoryEntry>();
  private listeners = new Set<() => void>();
  private readonly persistToLocalStorage: boolean;

  constructor(options?: { persist?: boolean; initialEntries?: TranslationMemoryEntry[] }) {
    this.persistToLocalStorage = options?.persist ?? true;
    if (options?.initialEntries) {
      this.entries = options.initialEntries.map((e) => ({
        ...e,
        sourceLang: normalizeTmLangCode(e.sourceLang),
        targetLang: normalizeTmLangCode(e.targetLang),
        normSource: e.normSource || normalizeTmText(e.sourceText),
      }));
    } else if (this.persistToLocalStorage) {
      this.entries = this.loadFromStorage();
    }
    this.rebuildIndex();
  }

  private loadFromStorage(): TranslationMemoryEntry[] {
    try {
      if (typeof window === "undefined" || !window.localStorage) return [];
      const raw = window.localStorage.getItem(TM_STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(
          (item): item is TranslationMemoryEntry =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as TranslationMemoryEntry).id === "string" &&
            typeof (item as TranslationMemoryEntry).sourceText === "string" &&
            typeof (item as TranslationMemoryEntry).targetText === "string" &&
            typeof (item as TranslationMemoryEntry).targetLang === "string"
        )
        .map((item) => ({
          ...item,
          sourceLang: normalizeTmLangCode(item.sourceLang),
          targetLang: normalizeTmLangCode(item.targetLang),
          normSource: item.normSource || normalizeTmText(item.sourceText),
          updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
          usageCount: typeof item.usageCount === "number" ? item.usageCount : 1,
        }))
        .slice(0, MAX_TM_ENTRIES);
    } catch {
      return [];
    }
  }

  private saveToStorage(): void {
    if (!this.persistToLocalStorage) return;
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(TM_STORAGE_KEY, JSON.stringify(this.entries));
      }
    } catch {
      // Storage quota or unavailable
    }
  }

  private rebuildIndex(): void {
    this.exactIndex.clear();
    for (const entry of this.entries) {
      const key = makeExactKey(entry.sourceLang, entry.targetLang, entry.normSource);
      this.exactIndex.set(key, entry);
    }
  }

  private emit(): void {
    this.saveToStorage();
    for (const fn of this.listeners) {
      fn();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getEntries(): readonly TranslationMemoryEntry[] {
    return [...this.entries];
  }

  getStats(): TranslationMemoryStats {
    const pairs = new Set<string>();
    let totalReuses = 0;
    for (const e of this.entries) {
      pairs.add(`${e.sourceLang}->${e.targetLang}`);
      totalReuses += Math.max(0, e.usageCount - 1);
    }
    return {
      totalEntries: this.entries.length,
      languagePairs: pairs.size,
      totalReuses,
    };
  }

  upsert(params: {
    sourceLang: string;
    targetLang: string;
    sourceText: string;
    targetText: string;
    originDoc?: string;
    silent?: boolean;
  }): TranslationMemoryEntry | null {
    const src = params.sourceText.trim();
    const tgt = params.targetText.trim();
    if (!src || !tgt) return null;

    const sourceLang = normalizeTmLangCode(params.sourceLang);
    const targetLang = normalizeTmLangCode(params.targetLang);
    const normSource = normalizeTmText(src);
    if (!normSource) return null;

    const exactKey = makeExactKey(sourceLang, targetLang, normSource);
    const existing = this.exactIndex.get(exactKey);
    const now = Date.now();

    if (existing) {
      existing.sourceText = src;
      existing.targetText = tgt;
      existing.updatedAt = now;
      existing.usageCount += 1;
      if (params.originDoc) existing.originDoc = params.originDoc;
      if (!params.silent) this.emit();
      return existing;
    }

    const created: TranslationMemoryEntry = {
      id: `tm-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      sourceLang,
      targetLang,
      sourceText: src,
      targetText: tgt,
      normSource,
      updatedAt: now,
      usageCount: 1,
      originDoc: params.originDoc,
    };

    this.entries.unshift(created);
    if (this.entries.length > MAX_TM_ENTRIES) {
      this.entries.length = MAX_TM_ENTRIES;
      this.rebuildIndex();
    } else {
      this.exactIndex.set(exactKey, created);
    }

    if (!params.silent) this.emit();
    return created;
  }

  bulkUpsert(
    items: readonly {
      sourceLang: string;
      targetLang: string;
      sourceText: string;
      targetText: string;
      originDoc?: string;
    }[]
  ): number {
    let addedOrUpdated = 0;
    for (const item of items) {
      if (this.upsert({ ...item, silent: true })) {
        addedOrUpdated++;
      }
    }
    if (addedOrUpdated > 0) this.emit();
    return addedOrUpdated;
  }

  remove(entryId: string): void {
    const next = this.entries.filter((e) => e.id !== entryId);
    if (next.length === this.entries.length) return;
    this.entries = next;
    this.rebuildIndex();
    this.emit();
  }

  clear(): void {
    if (this.entries.length === 0) return;
    this.entries = [];
    this.exactIndex.clear();
    this.emit();
  }

  recordReuse(entryId: string): void {
    const entry = this.entries.find((e) => e.id === entryId);
    if (!entry) return;
    entry.usageCount += 1;
    entry.updatedAt = Date.now();
    this.emit();
  }

  /**
   * Finds the highest-scoring TM match (100% exact or 80–99% fuzzy) for `sourceText`.
   */
  findBestMatch(
    sourceText: string,
    sourceLang: string,
    targetLang: string,
    minScore = DEFAULT_MIN_FUZZY_SCORE
  ): TranslationMemoryMatch | null {
    const normQuery = normalizeTmText(sourceText);
    if (!normQuery) return null;

    const qSrc = normalizeTmLangCode(sourceLang);
    const qTgt = normalizeTmLangCode(targetLang);

    // 1. O(1) exact match lookup (specific sourceLang first, then auto)
    const directExact =
      this.exactIndex.get(makeExactKey(qSrc, qTgt, normQuery)) ??
      (qSrc !== "auto" ? this.exactIndex.get(makeExactKey("auto", qTgt, normQuery)) : undefined);

    if (directExact) {
      return {
        entryId: directExact.id,
        score: 100,
        matchedSource: directExact.sourceText,
        matchedTarget: directExact.targetText,
        exact: true,
        applied: false,
      };
    }

    // Also handle when query sourceLang is "auto" and entry has explicit sourceLang
    if (qSrc === "auto") {
      for (const entry of this.entries) {
        if (entry.targetLang === qTgt && entry.normSource === normQuery) {
          return {
            entryId: entry.id,
            score: 100,
            matchedSource: entry.sourceText,
            matchedTarget: entry.targetText,
            exact: true,
            applied: false,
          };
        }
      }
    }

    if (minScore >= 100) return null;

    // 2. Fuzzy match scan (80–99%) with fast length-ratio pruning
    let bestEntry: TranslationMemoryEntry | null = null;
    let bestScore = minScore - 1;
    const qLen = normQuery.length;

    for (const entry of this.entries) {
      if (!langPairMatches(entry.sourceLang, entry.targetLang, qSrc, qTgt)) {
        continue;
      }
      const eLen = entry.normSource.length;
      const ratio = Math.min(qLen, eLen) / Math.max(qLen, eLen);
      // An edit distance lower bound guarantees max similarity <= (minLen/maxLen)*100 + small trigram margin
      if (ratio * 100 < bestScore - 8) continue;

      const score = computeTmSimilarityScore(normQuery, entry.normSource);
      if (score > bestScore) {
        bestScore = score;
        bestEntry = entry;
        if (bestScore >= 99) break;
      }
    }

    if (!bestEntry || bestScore < minScore) return null;

    return {
      entryId: bestEntry.id,
      score: bestScore,
      matchedSource: bestEntry.sourceText,
      matchedTarget: bestEntry.targetText,
      exact: bestScore === 100,
      applied: false,
    };
  }
}

/* -------------------------------------------------------------------------- */
/*  TMX 1.4b Standard Import & Export Codec                                   */
/* -------------------------------------------------------------------------- */

function formatTmxTimestamp(ms: number): string {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(
    d.getUTCHours()
  )}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

export function exportTranslationMemoryToTmx(
  entries: readonly TranslationMemoryEntry[],
  options?: { sourceLang?: string; creationTool?: string }
): string {
  const srcLang = options?.sourceLang ?? "*all*";
  const tool = options?.creationTool ?? "Hibi Document Studio";
  const nowStamp = formatTmxTimestamp(Date.now());

  const units = entries
    .map((entry) => {
      const changed = formatTmxTimestamp(entry.updatedAt);
      const originProp = entry.originDoc
        ? `\n      <prop type="x-origin-doc">${escapeXmlText(entry.originDoc)}</prop>`
        : "";
      const srcCode = entry.sourceLang === "auto" ? "und" : entry.sourceLang;
      const tgtCode = entry.targetLang === "auto" ? "und" : entry.targetLang;
      return `    <tu tuid="${escapeXmlText(entry.id)}" changedate="${changed}" usagecount="${entry.usageCount}">${originProp}
      <tuv xml:lang="${escapeXmlText(srcCode)}">
        <seg>${escapeXmlText(entry.sourceText)}</seg>
      </tuv>
      <tuv xml:lang="${escapeXmlText(tgtCode)}">
        <seg>${escapeXmlText(entry.targetText)}</seg>
      </tuv>
    </tu>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<tmx version="1.4">
  <header creationtool="${escapeXmlText(tool)}" creationtoolversion="2.0" datatype="PlainText" segtype="sentence" adminlang="en" srclang="${escapeXmlText(srcLang)}" o-tmf="HibiTM" creationdate="${nowStamp}"/>
  <body>
${units}
  </body>
</tmx>
`;
}

function extractSegText(rawSegInner: string): string {
  // Remove TMX inline wrapper tags (<bpt>, <ept>, <ph>, <it>, <hi>, <ut>) while preserving visible text
  const stripped = rawSegInner
    .replace(/<(?:bpt|ept|ph|it|ut)\b[^>]*>[\s\S]*?<\/(?:bpt|ept|ph|it|ut)>/gi, "")
    .replace(/<[^>]+>/g, "");
  return decodeXmlEntities(stripped).trim();
}

export interface TmxImportResult {
  entries: {
    sourceLang: string;
    targetLang: string;
    sourceText: string;
    targetText: string;
    originDoc?: string;
  }[];
  skippedUnits: number;
}

export function parseTmxXml(xmlText: string, fallbackOriginDoc = "imported.tmx"): TmxImportResult {
  const clean = xmlText.charCodeAt(0) === 0xfeff ? xmlText.slice(1) : xmlText;
  if (!/<tmx\b/i.test(clean) && !/<tu\b/i.test(clean)) {
    throw new Error("Invalid TMX file: missing <tmx> or <tu> elements.");
  }

  // Detect optional header srclang
  const headerSrcMatch = /<header\b[^>]*\bsrclang\s*=\s*["']([^"']+)["']/i.exec(clean);
  const headerSrcLang =
    headerSrcMatch?.[1] && headerSrcMatch[1] !== "*all*"
      ? normalizeTmLangCode(headerSrcMatch[1])
      : null;

  const entries: TmxImportResult["entries"] = [];
  let skippedUnits = 0;

  const tuRe = /<tu\b[^>]*>([\s\S]*?)<\/tu>/gi;
  const tuvRe = /<tuv\b([^>]*)>([\s\S]*?)<\/tuv>/gi;
  let tuMatch: RegExpExecArray | null;

  while ((tuMatch = tuRe.exec(clean)) !== null) {
    const tuBody = tuMatch[1];
    const originMatch = /<prop\b[^>]*\btype\s*=\s*["']x-origin-doc["'][^>]*>([\s\S]*?)<\/prop>/i.exec(
      tuBody
    );
    const originDoc = originMatch ? decodeXmlEntities(originMatch[1]).trim() : fallbackOriginDoc;

    const tuvs: { lang: string; text: string }[] = [];
    tuvRe.lastIndex = 0;
    let tuvMatch: RegExpExecArray | null;
    while ((tuvMatch = tuvRe.exec(tuBody)) !== null) {
      const attrs = tuvMatch[1];
      const inner = tuvMatch[2];
      const langM = /\b(?:xml:)?lang\s*=\s*["']([^"']+)["']/i.exec(attrs);
      const segM = /<seg\b[^>]*>([\s\S]*?)<\/seg>/i.exec(inner);
      if (!langM || !segM) continue;
      const lang = normalizeTmLangCode(langM[1] === "und" ? "auto" : langM[1]);
      const text = extractSegText(segM[1]);
      if (text) {
        tuvs.push({ lang, text });
      }
    }

    if (tuvs.length < 2) {
      skippedUnits++;
      continue;
    }

    // Identify source TUV (matches header srclang if present, else first TUV)
    let srcTuv = tuvs[0];
    if (headerSrcLang) {
      const found = tuvs.find((t) => t.lang === headerSrcLang);
      if (found) srcTuv = found;
    }

    for (const candidate of tuvs) {
      if (candidate === srcTuv) continue;
      entries.push({
        sourceLang: srcTuv.lang,
        targetLang: candidate.lang,
        sourceText: srcTuv.text,
        targetText: candidate.text,
        originDoc,
      });
    }
  }

  return { entries, skippedUnits };
}

export const translationMemoryStore = new TranslationMemoryStore({ persist: true });
