export type GlossaryEntryMode = "replace" | "preserve";

export interface GlossaryEntry {
  id: string;
  source: string;
  target: string;
  mode: GlossaryEntryMode;
  /** 0 = any source language, > 1 = specific Hibi language ID */
  fromLang: number;
  /** 0 = any target language, > 1 = specific Hibi language ID */
  toLang: number;
  caseSensitive: boolean;
  wholeWord: boolean;
  enabled: boolean;
  createdAt: number;
}

export interface GlossaryConfig {
  version: 1;
  enabled: boolean;
  entries: GlossaryEntry[];
}

export interface GlossaryAppliedMatch {
  token: string;
  entryId: string;
  sourceMatched: string;
  replacement: string;
  mode: GlossaryEntryMode;
}

export interface GlossaryTranslationPlan {
  originalText: string;
  maskedText: string;
  matches: GlossaryAppliedMatch[];
  appliedCount: number;
  /** Empty when no rules matched; deterministic hash-like signature when rules matched */
  fingerprint: string;
}

export interface GlossaryEntryInput {
  id?: string;
  source: string;
  target?: string;
  mode?: GlossaryEntryMode;
  fromLang?: number;
  toLang?: number;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  enabled?: boolean;
}

export interface GlossaryStarterPreset {
  id: string;
  entries: readonly GlossaryEntryInput[];
}

export const MAX_GLOSSARY_ENTRIES = 500;

export const DEFAULT_GLOSSARY_CONFIG: GlossaryConfig = {
  version: 1,
  enabled: true,
  entries: [],
};

export const GLOSSARY_STARTER_PRESETS: readonly GlossaryStarterPreset[] = [
  {
    id: "tech_dev",
    entries: [
      { source: "Pull Request", mode: "preserve", wholeWord: true },
      { source: "API", mode: "preserve", wholeWord: true },
      { source: "SDK", mode: "preserve", wholeWord: true },
      { source: "deploy", target: "release", mode: "replace", wholeWord: true },
      { source: "endpoint", mode: "preserve", wholeWord: true },
    ],
  },
  {
    id: "product_brand",
    entries: [
      { source: "Hibi", mode: "preserve", wholeWord: true },
      { source: "Workspace", mode: "preserve", wholeWord: true },
      { source: "Dashboard", target: "Panel", mode: "replace", wholeWord: true },
      { source: "Onboarding", target: "Setup", mode: "replace", wholeWord: true },
    ],
  },
];

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return WORD_CHAR_RE.test(ch);
}

function normalizeLangFilter(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 1) return 0;
  return n;
}

function generateEntryId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `gl_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `gl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizeGlossaryEntry(raw: unknown): GlossaryEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const source = typeof obj.source === "string" ? obj.source.trim() : "";
  if (!source) return null;

  const rawTarget = typeof obj.target === "string" ? obj.target.trim() : "";
  const rawMode = obj.mode === "preserve" || obj.mode === "replace" ? obj.mode : rawTarget ? "replace" : "preserve";
  const mode: GlossaryEntryMode = rawMode === "replace" && !rawTarget ? "preserve" : rawMode;
  const target = mode === "preserve" ? "" : rawTarget;

  return {
    id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : generateEntryId(),
    source,
    target,
    mode,
    fromLang: normalizeLangFilter(obj.fromLang),
    toLang: normalizeLangFilter(obj.toLang),
    caseSensitive: Boolean(obj.caseSensitive),
    wholeWord: typeof obj.wholeWord === "boolean" ? obj.wholeWord : true,
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : true,
    createdAt:
      typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt)
        ? obj.createdAt
        : Date.now(),
  };
}

export function sanitizeGlossaryConfig(raw: unknown): GlossaryConfig {
  if (!raw || typeof raw !== "object") {
    return { version: 1, enabled: true, entries: [] };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : true;
  const rawEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const entries: GlossaryEntry[] = [];
  const seenIds = new Set<string>();

  for (const item of rawEntries) {
    if (entries.length >= MAX_GLOSSARY_ENTRIES) break;
    const clean = sanitizeGlossaryEntry(item);
    if (!clean) continue;
    if (seenIds.has(clean.id)) {
      clean.id = generateEntryId();
    }
    seenIds.add(clean.id);
    entries.push(clean);
  }

  return {
    version: 1,
    enabled,
    entries,
  };
}

export function createGlossaryEntry(input: GlossaryEntryInput): GlossaryEntry | null {
  return sanitizeGlossaryEntry({
    ...input,
    createdAt: Date.now(),
  });
}

function entryDedupKey(entry: Pick<GlossaryEntry, "source" | "fromLang" | "toLang" | "caseSensitive">): string {
  const normSource = entry.caseSensitive ? entry.source : entry.source.toLowerCase();
  return `${normSource}|${entry.fromLang}|${entry.toLang}|${entry.caseSensitive ? 1 : 0}`;
}

export function upsertGlossaryEntry(
  entries: readonly GlossaryEntry[],
  input: GlossaryEntryInput
): GlossaryEntry[] {
  const created = createGlossaryEntry(input);
  if (!created) return [...entries];

  const targetKey = entryDedupKey(created);
  const existingIdx = entries.findIndex(
    (e) => (input.id && e.id === input.id) || entryDedupKey(e) === targetKey
  );

  if (existingIdx >= 0) {
    const existing = entries[existingIdx];
    const updated: GlossaryEntry = {
      ...created,
      id: existing.id,
      createdAt: existing.createdAt,
    };
    const next = [...entries];
    next[existingIdx] = updated;
    return next;
  }

  return [created, ...entries].slice(0, MAX_GLOSSARY_ENTRIES);
}

export function filterApplicableGlossaryEntries(
  entries: readonly GlossaryEntry[],
  fromLang: number,
  toLang: number
): GlossaryEntry[] {
  const normFrom = normalizeLangFilter(fromLang);
  const normTo = normalizeLangFilter(toLang);

  return entries
    .filter((entry) => {
      if (!entry.enabled || !entry.source.trim()) return false;
      if (entry.fromLang > 0 && normFrom > 0 && entry.fromLang !== normFrom) return false;
      if (entry.toLang > 0 && normTo > 0 && entry.toLang !== normTo) return false;
      return true;
    })
    .sort((a, b) => {
      if (b.source.length !== a.source.length) return b.source.length - a.source.length;
      if (a.caseSensitive !== b.caseSensitive) return a.caseSensitive ? -1 : 1;
      return a.createdAt - b.createdAt;
    });
}

function pickCollisionFreePrefix(text: string): string {
  const upper = text.toUpperCase();
  const candidates = ["ZXQ", "QXZ", "KZV", "VQX", "JZX"];
  for (const prefix of candidates) {
    if (!upper.includes(prefix)) return prefix;
  }
  let suffix = 2;
  while (upper.includes(`ZXQ${suffix}`)) {
    suffix += 1;
  }
  return `ZXQ${suffix}`;
}

function formatSentinelToken(prefix: string, index: number): string {
  const padded = String(index + 1).padStart(3, "0");
  return `${prefix}${padded}X`;
}

function computePlanFingerprint(matches: readonly GlossaryAppliedMatch[]): string {
  if (matches.length === 0) return "";
  // Deterministic lightweight signature of applied source->replacement mappings
  const parts = matches.map((m) => `${m.mode}:${m.sourceMatched}=>${m.replacement}`);
  let hash = 2166136261;
  const joined = parts.join("|");
  for (let i = 0; i < joined.length; i += 1) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${matches.length}_${(hash >>> 0).toString(36)}`;
}

/**
 * Scans `text` left-to-right using a first-character-indexed matcher (zero regex ReDoS risk,
 * exact longest-match-first priority, Unicode word-boundary aware) and masks matched glossary
 * terms with translation-engine-safe opaque sentinel tokens.
 */
export function prepareGlossaryForText(
  text: string,
  config: GlossaryConfig,
  langs: { fromLang: number; toLang: number }
): GlossaryTranslationPlan {
  if (!config.enabled || !text || config.entries.length === 0) {
    return {
      originalText: text,
      maskedText: text,
      matches: [],
      appliedCount: 0,
      fingerprint: "",
    };
  }

  const applicable = filterApplicableGlossaryEntries(
    config.entries,
    langs.fromLang,
    langs.toLang
  );
  if (applicable.length === 0) {
    return {
      originalText: text,
      maskedText: text,
      matches: [],
      appliedCount: 0,
      fingerprint: "",
    };
  }

  // Group candidates by first lowercase character (already sorted longest-first)
  interface PreparedRule {
    entry: GlossaryEntry;
    sourceLower: string;
    startsWithWord: boolean;
    endsWithWord: boolean;
  }
  const buckets = new Map<string, PreparedRule[]>();
  for (const entry of applicable) {
    const sourceLower = entry.source.toLowerCase();
    const firstKey = sourceLower[0];
    if (!firstKey) continue;
    const prepared: PreparedRule = {
      entry,
      sourceLower,
      startsWithWord: isWordChar(entry.source[0]),
      endsWithWord: isWordChar(entry.source[entry.source.length - 1]),
    };
    const list = buckets.get(firstKey);
    if (list) list.push(prepared);
    else buckets.set(firstKey, [prepared]);
  }

  const lowerText = text.toLowerCase();
  const prefix = pickCollisionFreePrefix(text);
  const matches: GlossaryAppliedMatch[] = [];
  let out = "";
  let pos = 0;

  while (pos < text.length) {
    const chLower = lowerText[pos];
    const candidates = buckets.get(chLower);
    let matchedRule: PreparedRule | null = null;

    if (candidates) {
      for (const rule of candidates) {
        const len = rule.entry.source.length;
        if (pos + len > text.length) continue;

        if (rule.entry.caseSensitive) {
          if (!text.startsWith(rule.entry.source, pos)) continue;
        } else {
          if (!lowerText.startsWith(rule.sourceLower, pos)) continue;
        }

        if (rule.entry.wholeWord) {
          if (rule.startsWithWord && pos > 0 && isWordChar(text[pos - 1])) continue;
          if (rule.endsWithWord && pos + len < text.length && isWordChar(text[pos + len])) {
            continue;
          }
        }

        matchedRule = rule;
        break;
      }
    }

    if (matchedRule) {
      const len = matchedRule.entry.source.length;
      const sourceMatched = text.slice(pos, pos + len);
      const token = formatSentinelToken(prefix, matches.length);
      const replacement =
        matchedRule.entry.mode === "preserve" || !matchedRule.entry.target
          ? sourceMatched
          : matchedRule.entry.target;

      matches.push({
        token,
        entryId: matchedRule.entry.id,
        sourceMatched,
        replacement,
        mode: matchedRule.entry.mode,
      });
      out += token;
      pos += len;
    } else {
      out += text[pos];
      pos += 1;
    }
  }

  if (matches.length === 0) {
    return {
      originalText: text,
      maskedText: text,
      matches: [],
      appliedCount: 0,
      fingerprint: "",
    };
  }

  return {
    originalText: text,
    maskedText: out,
    matches,
    appliedCount: matches.length,
    fingerprint: computePlanFingerprint(matches),
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildFlexibleTokenRegex(token: string): RegExp {
  // Tolerates case shifts and stray whitespace introduced by NMT/CJK tokenizers (e.g. "zxq 001 x")
  const chars = Array.from(token).map((c) => escapeRegExp(c));
  return new RegExp(chars.join("\\s*"), "gi");
}

/**
 * Restores masked glossary tokens in the translated string.
 */
export function restoreGlossaryInTranslation(
  translatedText: string,
  plan: GlossaryTranslationPlan
): string {
  if (!translatedText || plan.matches.length === 0) return translatedText;

  let result = translatedText;
  for (const match of plan.matches) {
    const tokenRe = buildFlexibleTokenRegex(match.token);
    result = result.replace(tokenRe, () => match.replacement);
  }
  return result;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function exportGlossaryToCsv(entries: readonly GlossaryEntry[]): string {
  const header = "source,target,mode,fromLang,toLang,caseSensitive,wholeWord,enabled";
  const rows = entries.map((e) =>
    [
      escapeCsvCell(e.source),
      escapeCsvCell(e.target),
      e.mode,
      String(e.fromLang),
      String(e.toLang),
      e.caseSensitive ? "true" : "false",
      e.wholeWord ? "true" : "false",
      e.enabled ? "true" : "false",
    ].join(",")
  );
  return [header, ...rows].join("\n");
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseBoolCell(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) return fallback;
  const low = raw.trim().toLowerCase();
  if (low === "true" || low === "1" || low === "yes") return true;
  if (low === "false" || low === "0" || low === "no") return false;
  return fallback;
}

/**
 * Parses imported glossary text in either JSON (array or `{ entries: [...] }`)
 * or CSV / TSV (`source,target[,mode,fromLang,toLang,caseSensitive,wholeWord,enabled]`).
 */
export function importGlossaryFromText(rawText: string): GlossaryEntry[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  // 1. JSON format
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { entries?: unknown }).entries)
          ? (parsed as { entries: unknown[] }).entries
          : [];
      const out: GlossaryEntry[] = [];
      for (const item of list) {
        const clean = sanitizeGlossaryEntry(item);
        if (clean) out.push(clean);
      }
      return out.slice(0, MAX_GLOSSARY_ENTRIES);
    } catch {
      return [];
    }
  }

  // 2. CSV / TSV format
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const firstLine = lines[0];
  const delimiter = firstLine.includes("\t")
    ? "\t"
    : firstLine.includes(";") && !firstLine.includes(",")
      ? ";"
      : ",";

  const firstCells = parseCsvLine(firstLine, delimiter).map((c) => c.toLowerCase());
  const hasHeader =
    firstCells[0] === "source" ||
    firstCells[0] === "term" ||
    firstCells[0] === "termo" ||
    firstCells[0] === "origem";
  const startIdx = hasHeader ? 1 : 0;

  const out: GlossaryEntry[] = [];
  for (let i = startIdx; i < lines.length && out.length < MAX_GLOSSARY_ENTRIES; i += 1) {
    const cells = parseCsvLine(lines[i], delimiter);
    const source = cells[0]?.trim() ?? "";
    if (!source) continue;
    const target = cells[1]?.trim() ?? "";
    const modeCell = cells[2]?.trim().toLowerCase();
    const mode: GlossaryEntryMode =
      modeCell === "preserve" || modeCell === "dnt" || (!target && modeCell !== "replace")
        ? "preserve"
        : "replace";

    const entry = createGlossaryEntry({
      source,
      target: mode === "preserve" ? "" : target,
      mode,
      fromLang: cells[3] ? Number(cells[3]) : 0,
      toLang: cells[4] ? Number(cells[4]) : 0,
      caseSensitive: parseBoolCell(cells[5], false),
      wholeWord: parseBoolCell(cells[6], true),
      enabled: parseBoolCell(cells[7], true),
    });
    if (entry) out.push(entry);
  }
  return out;
}
