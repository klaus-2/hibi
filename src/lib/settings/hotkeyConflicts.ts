import { formatHkLocal } from "@/lib/utils";
import type { HotKeyField, HotKeysOptions } from "@/types/hibi";

export interface HotkeyRowMeta {
  subId: number;
  field: HotKeyField;
  fallbackLabel: string;
}

export const HOTKEY_ROW_DEFINITIONS: readonly HotkeyRowMeta[] = [
  { subId: 0, field: "HotKeyMainWindow", fallbackLabel: "Exibir janela principal" },
  { subId: 1, field: "HotKeyPopupWindow", fallbackLabel: "Exibir janela pop-up" },
  { subId: 2, field: "HotKeyDictionary", fallbackLabel: "Exibir dicionário" },
  { subId: 3, field: "HotKeyHistory", fallbackLabel: "Exibir histórico" },
  { subId: 4, field: "HotKeyKeyboard", fallbackLabel: "Exibir teclado virtual" },
  { subId: 5, field: "HotKeyListenText", fallbackLabel: "Ouvir texto selecionado" },
  { subId: 6, field: "HotKeyCopyTranslation", fallbackLabel: "Copiar tradução para área de transferência" },
  { subId: 7, field: "HotKeyReplaceSelection", fallbackLabel: "Substituir texto selecionado" },
  { subId: 8, field: "HotKeySwitchMouseMode", fallbackLabel: "Alternar modo mouse" },
  { subId: 9, field: "HotKeyTranslateClipboard", fallbackLabel: "Traduzir área de transferência" },
  {
    subId: 10,
    field: "HotKeyTranslateClipboardInMainWindow",
    fallbackLabel: "Traduzir área de transferência na janela principal",
  },
  {
    subId: 11,
    field: "HotKeyTranslateClipboardInPopupWindow",
    fallbackLabel: "Traduzir área de transferência no pop-up",
  },
  {
    subId: 12,
    field: "HotKeyDictionaryClipboard",
    fallbackLabel: "Consultar dicionário da área de transferência",
  },
  { subId: 13, field: "HotKeyConvertTextLayout", fallbackLabel: "Converter layout do teclado" },
  { subId: 14, field: "HotKeyListenTranslation", fallbackLabel: "Ouvir tradução do texto selecionado" },
  { subId: 15, field: "HotKeyTextRecognition", fallbackLabel: "Reconhecimento de texto (OCR)" },
  { subId: 16, field: "HotKeySpeechInput", fallbackLabel: "Entrada por voz" },
];

export type HotkeyConflictKind =
  | "duplicate"
  | "reserved-os"
  | "reserved-app"
  | "single-key-risk"
  | "double-tap-overlap";

export type HotkeyConflictSeverity = "error" | "warning";

export interface HotkeyConflictIssue {
  kind: HotkeyConflictKind;
  severity: HotkeyConflictSeverity;
  /** True when the conflict strictly blocks recording and saving until resolved. */
  blocking: boolean;
  field: HotKeyField;
  code: number;
  display: string;
  message: string;
  conflictingFields: HotKeyField[];
  conflictingLabels: string[];
  reservedOwner?: string;
}

export interface HotkeyAuditSummary {
  byField: Record<HotKeyField, HotkeyConflictIssue[]>;
  duplicateCount: number;
  blockingErrorCount: number;
  hasBlockingErrors: boolean;
  warningCount: number;
  totalAffectedFields: number;
}

export interface HotkeyRecordingGate {
  canCommit: boolean;
  reason: "ok" | "hard-blocked" | "warning-unacknowledged";
  blockingIssues: HotkeyConflictIssue[];
  warningIssues: HotkeyConflictIssue[];
  hasHardBlock: boolean;
  hasSoftWarning: boolean;
  canOverrideWarning: boolean;
}

export interface HotkeySuggestion {
  code: number;
  display: string;
}

export interface HotkeysSaveValidationResult {
  ok: boolean;
  blockingIssues: HotkeyConflictIssue[];
  audit: HotkeyAuditSummary;
  summaryMessage: string | null;
}

const MOD_ALT = 0x01;
const MOD_CTRL = 0x02;
const MOD_SHIFT = 0x04;
const MOD_WIN = 0x08;
const DOUBLE_FLAG = 0x8000;

export function encodeHotkeyCode(opts: {
  vk: number;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  win?: boolean;
  doubleTap?: boolean;
}): number {
  let mods = 0;
  if (opts.alt) mods |= MOD_ALT;
  if (opts.ctrl) mods |= MOD_CTRL;
  if (opts.shift) mods |= MOD_SHIFT;
  if (opts.win) mods |= MOD_WIN;
  const base = ((mods << 8) | (opts.vk & 0xff)) >>> 0;
  return (opts.doubleTap ? base | DOUBLE_FLAG : base) >>> 0;
}

export function decodeHotkeyCode(code: number): {
  vk: number;
  mods: number;
  alt: boolean;
  ctrl: boolean;
  shift: boolean;
  win: boolean;
  doubleTap: boolean;
} {
  const vk = code & 0xff;
  const mods = (code >> 8) & 0x0f;
  return {
    vk,
    mods,
    alt: (mods & MOD_ALT) !== 0,
    ctrl: (mods & MOD_CTRL) !== 0,
    shift: (mods & MOD_SHIFT) !== 0,
    win: (mods & MOD_WIN) !== 0,
    doubleTap: (code & DOUBLE_FLAG) !== 0,
  };
}

interface ReservedShortcutEntry {
  code: number;
  scope: "os" | "app";
  owner: string;
}

const RESERVED_SHORTCUTS: readonly ReservedShortcutEntry[] = [
  // Critical OS / clipboard / window management shortcuts (hard-blocked)
  { code: encodeHotkeyCode({ vk: 0x43, ctrl: true }), scope: "os", owner: "Copiar do sistema (Ctrl + C)" },
  { code: encodeHotkeyCode({ vk: 0x56, ctrl: true }), scope: "os", owner: "Colar do sistema (Ctrl + V)" },
  { code: encodeHotkeyCode({ vk: 0x58, ctrl: true }), scope: "os", owner: "Recortar do sistema (Ctrl + X)" },
  { code: encodeHotkeyCode({ vk: 0x5a, ctrl: true }), scope: "os", owner: "Desfazer do sistema (Ctrl + Z)" },
  { code: encodeHotkeyCode({ vk: 0x41, ctrl: true }), scope: "os", owner: "Selecionar tudo (Ctrl + A)" },
  { code: encodeHotkeyCode({ vk: 0x53, ctrl: true }), scope: "os", owner: "Salvar do sistema (Ctrl + S)" },
  { code: encodeHotkeyCode({ vk: 0x73, alt: true }), scope: "os", owner: "Fechar janela do SO (Alt + F4)" },
  { code: encodeHotkeyCode({ vk: 0x09, alt: true }), scope: "os", owner: "Alternar janelas do SO (Alt + Tab)" },
  { code: encodeHotkeyCode({ vk: 0x1b, alt: true }), scope: "os", owner: "Alternar janelas do SO (Alt + Esc)" },
  { code: encodeHotkeyCode({ vk: 0x1b, ctrl: true }), scope: "os", owner: "Menu Iniciar do Windows (Ctrl + Esc)" },
  { code: encodeHotkeyCode({ vk: 0x4c, win: true }), scope: "os", owner: "Bloquear tela do Windows (Win + L)" },
  { code: encodeHotkeyCode({ vk: 0x44, win: true }), scope: "os", owner: "Mostrar área de trabalho (Win + D)" },
  { code: encodeHotkeyCode({ vk: 0x52, win: true }), scope: "os", owner: "Executar do Windows (Win + R)" },
  { code: encodeHotkeyCode({ vk: 0x45, win: true }), scope: "os", owner: "Explorador de Arquivos (Win + E)" },
  { code: encodeHotkeyCode({ vk: 0x09, win: true }), scope: "os", owner: "Visão de Tarefas (Win + Tab)" },
  { code: encodeHotkeyCode({ vk: 0x1b, ctrl: true, shift: true }), scope: "os", owner: "Gerenciador de Tarefas (Ctrl + Shift + Esc)" },
  { code: encodeHotkeyCode({ vk: 0x2e, ctrl: true, alt: true }), scope: "os", owner: "Segurança do sistema (Ctrl + Alt + Delete)" },
  // Hibi internal window shortcuts (soft warning: blocked until explicitly acknowledged)
  { code: encodeHotkeyCode({ vk: 0x4b, ctrl: true }), scope: "app", owner: "Paleta de comandos do Hibi (Ctrl + K)" },
  { code: encodeHotkeyCode({ vk: 0x4f, ctrl: true }), scope: "app", owner: "Abrir Configurações no Hibi (Ctrl + O)" },
];

const RESERVED_MAP = new Map<number, ReservedShortcutEntry>(
  RESERVED_SHORTCUTS.map((entry) => [entry.code, entry])
);

function isBareTypingKey(vk: number): boolean {
  if (vk >= 0x30 && vk <= 0x5a) return true; // 0-9, A-Z
  if (vk === 0x20 || vk === 0x0d || vk === 0x09 || vk === 0x08) return true; // Space, Enter, Tab, Backspace
  if (vk >= 0xba && vk <= 0xdf) return true; // OEM punctuation keys
  return false;
}

function getFieldLabel(
  field: HotKeyField,
  labelLookup?: Partial<Record<HotKeyField, string>>
): string {
  const custom = labelLookup?.[field];
  if (custom) return custom;
  return HOTKEY_ROW_DEFINITIONS.find((r) => r.field === field)?.fallbackLabel ?? field;
}

/**
 * Analyzes a single candidate hotkey for `targetField` against all other assigned hotkeys,
 * OS-reserved shortcuts, Hibi internal shortcuts, double-tap overlaps, and bare typing hazards.
 */
export function analyzeHotkeyCandidate(
  hotkeys: HotKeysOptions,
  targetField: HotKeyField,
  candidateCode: number,
  labelLookup?: Partial<Record<HotKeyField, string>>
): HotkeyConflictIssue[] {
  const code = Number(candidateCode) >>> 0;
  if (!code || (code & 0x0fff) === 0) return [];

  const issues: HotkeyConflictIssue[] = [];
  const display = formatHkLocal(code) || `0x${code.toString(16).toUpperCase()}`;
  const decoded = decodeHotkeyCode(code);

  // 1. Exact duplicate and double-tap base overlap against any other Hibi hotkey
  const dupFields: HotKeyField[] = [];
  const overlapFields: HotKeyField[] = [];
  const baseCode = (code & ~DOUBLE_FLAG) >>> 0;

  for (const row of HOTKEY_ROW_DEFINITIONS) {
    if (row.field === targetField) continue;
    const otherCode = Number(hotkeys[row.field] || 0) >>> 0;
    if (!otherCode || (otherCode & 0x0fff) === 0) continue;

    if (otherCode === code) {
      dupFields.push(row.field);
    } else if ((otherCode & ~DOUBLE_FLAG) >>> 0 === baseCode) {
      overlapFields.push(row.field);
    }
  }

  if (dupFields.length > 0) {
    const labels = dupFields.map((f) => getFieldLabel(f, labelLookup));
    issues.push({
      kind: "duplicate",
      severity: "error",
      blocking: true,
      field: targetField,
      code,
      display,
      message:
        labels.length === 1
          ? `Já está em uso por "${labels[0]}".`
          : `Já está em uso por ${labels.length} ações (${labels.join(", ")}).`,
      conflictingFields: dupFields,
      conflictingLabels: labels,
    });
  }

  if (overlapFields.length > 0) {
    const labels = overlapFields.map((f) => getFieldLabel(f, labelLookup));
    issues.push({
      kind: "double-tap-overlap",
      severity: "error",
      blocking: true,
      field: targetField,
      code,
      display,
      message: `Compartilha a mesma tecla base (toque simples vs duplo) com "${labels[0]}", impedindo o disparo do toque duplo.`,
      conflictingFields: overlapFields,
      conflictingLabels: labels,
    });
  }

  // 2. OS-reserved (hard-blocked) vs Hibi internal shortcut (soft warning)
  const reserved = RESERVED_MAP.get(code);
  if (reserved) {
    const isOs = reserved.scope === "os";
    issues.push({
      kind: isOs ? "reserved-os" : "reserved-app",
      severity: isOs ? "error" : "warning",
      blocking: isOs,
      field: targetField,
      code,
      display,
      message: isOs
        ? `Bloqueado: conflita com atalho crítico do sistema (${reserved.owner}).`
        : `Sobrepõe atalho interno da janela: ${reserved.owner}.`,
      conflictingFields: [],
      conflictingLabels: [],
      reservedOwner: reserved.owner,
    });
  }

  // 3. Bare printable/typing key without any modifier (would hijack normal typing globally)
  if (decoded.mods === 0 && isBareTypingKey(decoded.vk)) {
    issues.push({
      kind: "single-key-risk",
      severity: "error",
      blocking: true,
      field: targetField,
      code,
      display,
      message: `Bloqueado: tecla "${display}" sem modificador (Ctrl, Alt ou Shift) interceptaria sua digitação normal.`,
      conflictingFields: [],
      conflictingLabels: [],
    });
  }

  return issues;
}

/**
 * Evaluates whether a candidate hotkey can be committed in the recorder modal.
 * - Hard-blocking conflicts (`duplicate`, `double-tap-overlap`, `reserved-os`, `single-key-risk`)
 *   always block recording until resolved or replaced with a safe combination.
 * - Soft warnings (`reserved-app`) block accidental commit by default and require explicit
 *   user acknowledgment (`warningAcknowledged: true`).
 */
export function evaluateHotkeyRecordingGate(
  issues: readonly HotkeyConflictIssue[],
  options?: { warningAcknowledged?: boolean }
): HotkeyRecordingGate {
  const blockingIssues = issues.filter((issue) => issue.blocking);
  const warningIssues = issues.filter((issue) => !issue.blocking);
  const hasHardBlock = blockingIssues.length > 0;
  const hasSoftWarning = warningIssues.length > 0;
  const canOverrideWarning = !hasHardBlock && hasSoftWarning;

  if (hasHardBlock) {
    return {
      canCommit: false,
      reason: "hard-blocked",
      blockingIssues,
      warningIssues,
      hasHardBlock: true,
      hasSoftWarning,
      canOverrideWarning: false,
    };
  }

  if (hasSoftWarning && !options?.warningAcknowledged) {
    return {
      canCommit: false,
      reason: "warning-unacknowledged",
      blockingIssues,
      warningIssues,
      hasHardBlock: false,
      hasSoftWarning: true,
      canOverrideWarning: true,
    };
  }

  return {
    canCommit: true,
    reason: "ok",
    blockingIssues,
    warningIssues,
    hasHardBlock: false,
    hasSoftWarning,
    canOverrideWarning,
  };
}

/**
 * Audits all 17 global Hibi hotkeys and produces a complete per-field conflict map & summary.
 */
export function detectAllHotkeyConflicts(
  hotkeys: HotKeysOptions,
  labelLookup?: Partial<Record<HotKeyField, string>>
): HotkeyAuditSummary {
  const byField = {} as Record<HotKeyField, HotkeyConflictIssue[]>;
  const duplicateCodePairs = new Set<number>();
  const overlapBasePairs = new Set<number>();
  let singleBlockingCount = 0;
  let warningCount = 0;
  let totalAffectedFields = 0;

  for (const row of HOTKEY_ROW_DEFINITIONS) {
    const code = Number(hotkeys[row.field] || 0) >>> 0;
    const issues = analyzeHotkeyCandidate(hotkeys, row.field, code, labelLookup);
    byField[row.field] = issues;
    if (issues.length > 0) {
      totalAffectedFields += 1;
      for (const issue of issues) {
        if (issue.kind === "duplicate") {
          duplicateCodePairs.add(issue.code);
        } else if (issue.kind === "double-tap-overlap") {
          overlapBasePairs.add((issue.code & ~DOUBLE_FLAG) >>> 0);
        } else if (issue.blocking) {
          singleBlockingCount += 1;
        } else {
          warningCount += 1;
        }
      }
    }
  }

  const blockingErrorCount =
    duplicateCodePairs.size + overlapBasePairs.size + singleBlockingCount;

  return {
    byField,
    duplicateCount: duplicateCodePairs.size,
    blockingErrorCount,
    hasBlockingErrors: blockingErrorCount > 0,
    warningCount,
    totalAffectedFields,
  };
}

/**
 * Validates a full HotKeysOptions map before persisting to storage or updating native hooks.
 */
export function validateHotkeysForSave(
  hotkeys: HotKeysOptions,
  labelLookup?: Partial<Record<HotKeyField, string>>
): HotkeysSaveValidationResult {
  const audit = detectAllHotkeyConflicts(hotkeys, labelLookup);
  const blockingIssues: HotkeyConflictIssue[] = [];

  for (const row of HOTKEY_ROW_DEFINITIONS) {
    for (const issue of audit.byField[row.field] ?? []) {
      if (issue.blocking) {
        blockingIssues.push(issue);
      }
    }
  }

  if (blockingIssues.length === 0) {
    return {
      ok: true,
      blockingIssues: [],
      audit,
      summaryMessage: null,
    };
  }

  const first = blockingIssues[0];
  const firstLabel = getFieldLabel(first.field, labelLookup);
  const summaryMessage =
    audit.blockingErrorCount === 1
      ? `Conflito bloqueante em "${firstLabel}" (${first.display}): ${first.message}`
      : `${audit.blockingErrorCount} conflitos bloqueantes de atalho impedem o salvamento (ex.: "${firstLabel}" — ${first.display}).`;

  return {
    ok: false,
    blockingIssues,
    audit,
    summaryMessage,
  };
}

/**
 * Resolves a duplicate or double-tap-overlap hotkey conflict by assigning `candidateCode`
 * to `targetField` and clearing any other Hibi action(s) that own the exact code or conflicting base key.
 */
export function resolveHotkeyByReplace(
  hotkeys: HotKeysOptions,
  targetField: HotKeyField,
  candidateCode: number
): { next: HotKeysOptions; clearedFields: HotKeyField[] } {
  const code = Number(candidateCode) >>> 0;
  const baseCode = (code & ~DOUBLE_FLAG) >>> 0;
  const next: HotKeysOptions = { ...hotkeys };
  const clearedFields: HotKeyField[] = [];

  if (code !== 0) {
    for (const row of HOTKEY_ROW_DEFINITIONS) {
      if (row.field === targetField) continue;
      const otherCode = Number(next[row.field] || 0) >>> 0;
      if (!otherCode) continue;
      if (otherCode === code || ((otherCode & ~DOUBLE_FLAG) >>> 0) === baseCode) {
        next[row.field] = 0;
        clearedFields.push(row.field);
      }
    }
  }
  next[targetField] = code;
  return { next, clearedFields };
}

/**
 * Resolves a 1:1 duplicate or double-tap-overlap conflict by swapping `targetField`'s previous
 * hotkey with the conflicting action's hotkey.
 */
export function resolveHotkeyBySwap(
  hotkeys: HotKeysOptions,
  targetField: HotKeyField,
  conflictingField: HotKeyField,
  candidateCode: number
): HotKeysOptions {
  const previousCode = Number(hotkeys[targetField] || 0) >>> 0;
  return {
    ...hotkeys,
    [targetField]: Number(candidateCode) >>> 0,
    [conflictingField]: previousCode,
  };
}

/**
 * Suggests up to `limit` conflict-free alternative hotkeys, prioritizing ergonomic modifier
 * combinations on the same key (or safe modifier double-taps / function-key fallbacks).
 */
export function suggestAlternativeHotkeys(
  hotkeys: HotKeysOptions,
  targetField: HotKeyField,
  candidateCode: number,
  limit = 3
): HotkeySuggestion[] {
  const maxSuggestions = Math.max(1, Math.min(5, limit));
  const decoded = decodeHotkeyCode(candidateCode);
  const vk = decoded.vk;

  const candidates: number[] = [];

  if (vk !== 0) {
    candidates.push(
      encodeHotkeyCode({ vk, ctrl: true, alt: true }),
      encodeHotkeyCode({ vk, ctrl: true, shift: true }),
      encodeHotkeyCode({ vk, alt: true, shift: true }),
      encodeHotkeyCode({ vk, ctrl: true, shift: true, alt: true }),
      encodeHotkeyCode({ vk, ctrl: true, doubleTap: true }),
      encodeHotkeyCode({ vk, alt: true, doubleTap: true })
    );
  } else {
    // Modifier-only double-tap (e.g. Double Ctrl) -> suggest alternative modifier double-taps & safe combos
    candidates.push(
      encodeHotkeyCode({ vk: 0, alt: true, doubleTap: true }),
      encodeHotkeyCode({ vk: 0, shift: true, doubleTap: true }),
      encodeHotkeyCode({ vk: 0, ctrl: true, doubleTap: true }),
      encodeHotkeyCode({ vk: 0x20, ctrl: true, alt: true }), // Ctrl + Alt + Space
      encodeHotkeyCode({ vk: 0x51, ctrl: true, alt: true }) // Ctrl + Alt + Q
    );
  }

  // Ergonomic function-key fallbacks if all same-key variants are occupied
  for (const fnVk of [0x77, 0x78, 0x79, 0x7a]) {
    // F8, F9, F10, F11 with Ctrl+Alt
    candidates.push(encodeHotkeyCode({ vk: fnVk, ctrl: true, alt: true }));
  }

  const results: HotkeySuggestion[] = [];
  const seen = new Set<number>([candidateCode >>> 0]);

  for (const altCode of candidates) {
    const normalized = altCode >>> 0;
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    const issues = analyzeHotkeyCandidate(hotkeys, targetField, normalized);
    if (issues.length === 0) {
      const display = formatHkLocal(normalized);
      if (display) {
        results.push({ code: normalized, display });
        if (results.length >= maxSuggestions) break;
      }
    }
  }

  return results;
}

/**
 * Suggests the nearest conflict-free hotkey using the same base key with safe modifier combinations.
 */
export function suggestAlternativeHotkey(
  hotkeys: HotKeysOptions,
  targetField: HotKeyField,
  candidateCode: number
): HotkeySuggestion | null {
  return suggestAlternativeHotkeys(hotkeys, targetField, candidateCode, 1)[0] ?? null;
}
