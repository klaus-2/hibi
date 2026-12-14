import type { RewriteStyle } from "@/lib/textTransform";

export type WritingAction =
  | "translate"
  | "grammar"
  | "formal"
  | "casual"
  | "technical"
  | "concise";

export type WritingExecutionMode = "quick-bar" | "instant";

export interface WritingAssistantSettings {
  defaultAction: WritingAction;
  executionMode: WritingExecutionMode;
  preserveClipboard: boolean;
  restoreDelayMs: number;
  translateTargetLangId: number;
  showWordDiff: boolean;
}

export interface DiffToken {
  kind: "equal" | "removed" | "added";
  value: string;
}

export interface DiffSummaryStats {
  addedWords: number;
  removedWords: number;
  unchangedWords: number;
  changedPercent: number;
}

export interface WritingHistoryEntry {
  id: string;
  timestamp: number;
  action: WritingAction;
  original: string;
  result: string;
  engineLabel: string;
  latencyMs: number;
  clipboardRestored: boolean;
  targetKind: "dom" | "system" | "clipboard";
}

export interface ClipboardPreservationDeps {
  readClipboard: () => Promise<string | null>;
  writeClipboard: (text: string) => Promise<boolean>;
  paste: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
}

export interface ClipboardPreservationResult {
  pasted: boolean;
  clipboardRestored: boolean;
  previousClipboardLength: number;
}

/**
 * Default global hotkey code for Writing Assistant in Hibi's Win32 bit format:
 * Ctrl (0x02) + Alt (0x01) = 0x03 << 8 | VK_R (0x52) = 0x0352 (850).
 */
export const DEFAULT_WRITING_HOTKEY_CODE = 0x0352;

export const WRITING_ACTION_ORDER: readonly WritingAction[] = [
  "translate",
  "grammar",
  "formal",
  "casual",
  "technical",
  "concise",
] as const;

export const DEFAULT_WRITING_SETTINGS: WritingAssistantSettings = {
  defaultAction: "grammar",
  executionMode: "quick-bar",
  preserveClipboard: true,
  restoreDelayMs: 150,
  translateTargetLangId: 44,
  showWordDiff: true,
};

const SETTINGS_STORAGE_KEY = "hibi.writing_assistant.settings.v1";
const HISTORY_STORAGE_KEY = "hibi.writing_assistant.history.v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isWritingAction(value: unknown): value is WritingAction {
  return (
    value === "translate" ||
    value === "grammar" ||
    value === "formal" ||
    value === "casual" ||
    value === "technical" ||
    value === "concise"
  );
}

export function actionToRewriteStyle(action: WritingAction): RewriteStyle | null {
  if (action === "translate") return null;
  return action;
}

export function clampRestoreDelayMs(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_WRITING_SETTINGS.restoreDelayMs;
  return Math.max(50, Math.min(800, Math.round(ms)));
}

/**
 * Tokenizes text into word/punctuation tokens and whitespace runs so word-level
 * diffs preserve natural spacing and punctuation cleanly.
 */
function tokenizeForDiff(text: string): string[] {
  if (!text) return [];
  return text.match(/\S+|\s+/g) ?? [];
}

/**
 * Computes a clean word-level inline diff using bounded LCS dynamic programming.
 * Falls back to a single remove/add pair on very long texts (> 260 tokens) to keep
 * rendering instantaneous (< 2ms).
 */
export function computeWordDiff(original: string, rewritten: string): DiffToken[] {
  const a = tokenizeForDiff(original.trim());
  const b = tokenizeForDiff(rewritten.trim());

  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return [{ kind: "added", value: b.join("") }];
  if (b.length === 0) return [{ kind: "removed", value: a.join("") }];
  if (original.trim() === rewritten.trim()) {
    return [{ kind: "equal", value: rewritten.trim() }];
  }

  if (a.length > 260 || b.length > 260) {
    return [
      { kind: "removed", value: original.trim() },
      { kind: "added", value: rewritten.trim() },
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = nextRow[j + 1] + 1;
      } else {
        row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
      }
    }
  }

  const rawTokens: DiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      rawTokens.push({ kind: "equal", value: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rawTokens.push({ kind: "removed", value: a[i] });
      i++;
    } else {
      rawTokens.push({ kind: "added", value: b[j] });
      j++;
    }
  }
  while (i < m) {
    rawTokens.push({ kind: "removed", value: a[i] });
    i++;
  }
  while (j < n) {
    rawTokens.push({ kind: "added", value: b[j] });
    j++;
  }

  // Coalesce adjacent tokens of the same kind for crisp DOM spans
  const merged: DiffToken[] = [];
  for (const tok of rawTokens) {
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === tok.kind) {
      prev.value += tok.value;
    } else {
      merged.push({ ...tok });
    }
  }
  return merged;
}

export function computeDiffStats(tokens: readonly DiffToken[]): DiffSummaryStats {
  let addedWords = 0;
  let removedWords = 0;
  let unchangedWords = 0;

  for (const tok of tokens) {
    const count = (tok.value.trim().match(/\S+/g) ?? []).length;
    if (tok.kind === "added") addedWords += count;
    else if (tok.kind === "removed") removedWords += count;
    else unchangedWords += count;
  }

  const baseline = Math.max(1, unchangedWords + removedWords);
  const changed = Math.min(baseline, Math.max(addedWords, removedWords));
  const changedPercent = Math.round((changed / baseline) * 100);

  return {
    addedWords,
    removedWords,
    unchangedWords,
    changedPercent,
  };
}

/**
 * Executes an in-place clipboard paste while safely snapshotting and restoring
 * the user's prior clipboard text after the target app finishes reading it.
 * Never clobbers the clipboard if the user copied something else mid-flight.
 */
export async function executeWithClipboardPreservation(
  text: string,
  options: { preserveClipboard: boolean; restoreDelayMs?: number },
  deps: ClipboardPreservationDeps
): Promise<ClipboardPreservationResult> {
  const clean = text;
  if (!clean) {
    return { pasted: false, clipboardRestored: false, previousClipboardLength: 0 };
  }

  const preserve = options.preserveClipboard;
  const delayMs = clampRestoreDelayMs(
    options.restoreDelayMs ?? DEFAULT_WRITING_SETTINGS.restoreDelayMs
  );

  let previous: string | null = null;
  if (preserve) {
    try {
      previous = await deps.readClipboard();
    } catch {
      previous = null;
    }
  }

  const written = await deps.writeClipboard(clean);
  if (!written) {
    return {
      pasted: false,
      clipboardRestored: false,
      previousClipboardLength: previous ? previous.length : 0,
    };
  }

  await deps.paste();

  let clipboardRestored = false;
  if (preserve && previous !== null && previous !== clean) {
    await deps.sleep(delayMs);
    let currentAfterPaste: string | null = clean;
    try {
      currentAfterPaste = await deps.readClipboard();
    } catch {
      currentAfterPaste = clean;
    }
    // Only restore if clipboard was not overwritten by another user action
    if (currentAfterPaste === null || currentAfterPaste === clean) {
      clipboardRestored = await deps.writeClipboard(previous);
    }
  }

  return {
    pasted: true,
    clipboardRestored,
    previousClipboardLength: previous ? previous.length : 0,
  };
}

export function pushWritingHistory(
  entries: readonly WritingHistoryEntry[],
  incoming: WritingHistoryEntry,
  maxItems = 25
): WritingHistoryEntry[] {
  const next = [incoming, ...entries.filter((item) => item.id !== incoming.id)];
  return next.slice(0, Math.max(1, maxItems));
}

export function loadWritingAssistantSettings(): WritingAssistantSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WRITING_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_WRITING_SETTINGS };

    const defaultAction = isWritingAction(parsed.defaultAction)
      ? parsed.defaultAction
      : DEFAULT_WRITING_SETTINGS.defaultAction;

    const executionMode: WritingExecutionMode =
      parsed.executionMode === "instant" || parsed.executionMode === "quick-bar"
        ? parsed.executionMode
        : DEFAULT_WRITING_SETTINGS.executionMode;

    const preserveClipboard =
      typeof parsed.preserveClipboard === "boolean"
        ? parsed.preserveClipboard
        : DEFAULT_WRITING_SETTINGS.preserveClipboard;

    const restoreDelayMs =
      typeof parsed.restoreDelayMs === "number"
        ? clampRestoreDelayMs(parsed.restoreDelayMs)
        : DEFAULT_WRITING_SETTINGS.restoreDelayMs;

    const translateTargetLangId =
      typeof parsed.translateTargetLangId === "number" &&
      Number.isInteger(parsed.translateTargetLangId) &&
      parsed.translateTargetLangId > 1
        ? parsed.translateTargetLangId
        : DEFAULT_WRITING_SETTINGS.translateTargetLangId;

    const showWordDiff =
      typeof parsed.showWordDiff === "boolean"
        ? parsed.showWordDiff
        : DEFAULT_WRITING_SETTINGS.showWordDiff;

    return {
      defaultAction,
      executionMode,
      preserveClipboard,
      restoreDelayMs,
      translateTargetLangId,
      showWordDiff,
    };
  } catch {
    return { ...DEFAULT_WRITING_SETTINGS };
  }
}

export function saveWritingAssistantSettings(settings: WritingAssistantSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in restricted webviews
  }
}

export function loadWritingHistory(): WritingHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: WritingHistoryEntry[] = [];
    for (const item of parsed) {
      if (!isRecord(item)) continue;
      if (
        typeof item.id !== "string" ||
        typeof item.original !== "string" ||
        typeof item.result !== "string" ||
        !isWritingAction(item.action)
      ) {
        continue;
      }
      out.push({
        id: item.id,
        timestamp: typeof item.timestamp === "number" ? item.timestamp : Date.now(),
        action: item.action,
        original: item.original,
        result: item.result,
        engineLabel: typeof item.engineLabel === "string" ? item.engineLabel : "Local",
        latencyMs: typeof item.latencyMs === "number" ? item.latencyMs : 0,
        clipboardRestored: Boolean(item.clipboardRestored),
        targetKind:
          item.targetKind === "dom" ||
          item.targetKind === "system" ||
          item.targetKind === "clipboard"
            ? item.targetKind
            : "clipboard",
      });
    }
    return out.slice(0, 25);
  } catch {
    return [];
  }
}

export function saveWritingHistory(entries: readonly WritingHistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, 25)));
  } catch {
    // Ignore storage quota errors
  }
}
