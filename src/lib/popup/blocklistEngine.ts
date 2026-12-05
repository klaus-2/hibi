import type { ExceptionRule, ExceptionsOptions } from "@/types/hibi";

export type BlocklistPresetId = "password-managers" | "terminals" | "ides" | "remote-desktop";

export interface BlocklistPresetPack {
  id: BlocklistPresetId;
  titleKey: string;
  descKey: string;
  rules: ReadonlyArray<ExceptionRule>;
}

export interface PopupTriggerDecision {
  mode: "blocklist" | "allowlist";
  matchedRule: ExceptionRule | null;
  ctrlCCAllowed: boolean;
  mouseSelectionAllowed: boolean;
}

export const POPUP_BLOCKLIST_PRESETS: ReadonlyArray<BlocklistPresetPack> = [
  {
    id: "password-managers",
    titleKey: "popup_blocklist.preset_passwords_title",
    descKey: "popup_blocklist.preset_passwords_desc",
    rules: [
      ["1password.exe", ""],
      ["bitwarden.exe", ""],
      ["keepass.exe", ""],
      ["keepassxc.exe", ""],
      ["lastpass.exe", ""],
      ["dashlane.exe", ""],
      ["enpass.exe", ""],
      ["protonpass.exe", ""],
    ],
  },
  {
    id: "terminals",
    titleKey: "popup_blocklist.preset_terminals_title",
    descKey: "popup_blocklist.preset_terminals_desc",
    rules: [
      ["windowsterminal.exe", ""],
      ["wt.exe", ""],
      ["powershell.exe", ""],
      ["pwsh.exe", ""],
      ["cmd.exe", ""],
      ["alacritty.exe", ""],
      ["wezterm-gui.exe", ""],
      ["mintty.exe", ""],
      ["putty.exe", ""],
      ["conemu64.exe", ""],
      ["hyper.exe", ""],
      ["", "ConsoleWindowClass"],
    ],
  },
  {
    id: "ides",
    titleKey: "popup_blocklist.preset_ides_title",
    descKey: "popup_blocklist.preset_ides_desc",
    rules: [
      ["code.exe", ""],
      ["cursor.exe", ""],
      ["idea64.exe", ""],
      ["webstorm64.exe", ""],
      ["devenv.exe", ""],
    ],
  },
  {
    id: "remote-desktop",
    titleKey: "popup_blocklist.preset_remote_title",
    descKey: "popup_blocklist.preset_remote_desc",
    rules: [
      ["mstsc.exe", ""],
      ["anydesk.exe", ""],
      ["teamviewer.exe", ""],
      ["parsec.exe", ""],
    ],
  },
];

export function normalizeExecutableName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]/);
  return (parts[parts.length - 1] ?? "").trim();
}

function stripExeSuffix(name: string): string {
  const lower = name.toLowerCase();
  return lower.length > 4 && lower.endsWith(".exe") ? lower.slice(0, -4) : lower;
}

export function executableNamesMatch(ruleExe: string, candidateExe: string): boolean {
  const r = normalizeExecutableName(ruleExe);
  const c = normalizeExecutableName(candidateExe);
  if (!r) return true;
  if (!c) return false;
  if (r.toLowerCase() === c.toLowerCase()) return true;
  // Allow extension-agnostic matching (e.g. "1password" matches "1password.exe" and vice versa)
  return stripExeSuffix(r) === stripExeSuffix(c);
}

export function matchesBlocklistRule(
  candidateExe: string,
  candidateClass: string,
  rule: ExceptionRule
): boolean {
  const ruleExe = rule[0].trim();
  const ruleCls = rule[1].trim();
  if (!ruleExe && !ruleCls) return false;

  const exeOk = !ruleExe || executableNamesMatch(ruleExe, candidateExe);
  const clsOk = !ruleCls || ruleCls.toLowerCase() === candidateClass.trim().toLowerCase();
  return exeOk && clsOk;
}

export function findMatchingBlocklistRule(
  candidateExe: string,
  candidateClass: string,
  rules: ReadonlyArray<ExceptionRule>
): ExceptionRule | null {
  for (const rule of rules) {
    if (matchesBlocklistRule(candidateExe, candidateClass, rule)) {
      return rule;
    }
  }
  return null;
}

export function evaluatePopupTriggers(
  candidateExe: string,
  candidateClass: string,
  exceptions: ExceptionsOptions
): PopupTriggerDecision {
  const isBlocklist = exceptions.DisabledMode !== false;
  const blockCtrlCC = exceptions.BlockCtrlCC !== false;
  const blockMouse = exceptions.BlockMouseSelection !== false;

  const activeList = isBlocklist ? exceptions.Disabled : exceptions.Enabled;
  const matchedRule = findMatchingBlocklistRule(candidateExe, candidateClass, activeList);

  const shouldSuppress = isBlocklist ? matchedRule !== null : matchedRule === null;

  return {
    mode: isBlocklist ? "blocklist" : "allowlist",
    matchedRule,
    ctrlCCAllowed: !(shouldSuppress && blockCtrlCC),
    mouseSelectionAllowed: !(shouldSuppress && blockMouse),
  };
}

export function ruleKey(rule: ExceptionRule): string {
  return `${normalizeExecutableName(rule[0]).toLowerCase()}|${rule[1].trim().toLowerCase()}`;
}

export function addBlocklistRule(
  rules: ReadonlyArray<ExceptionRule>,
  rawExe: string,
  rawClass: string
): { rules: ExceptionRule[]; added: boolean } {
  const exe = normalizeExecutableName(rawExe);
  const cls = rawClass.trim();
  if (!exe && !cls) {
    return { rules: rules.map(([p, c]) => [p, c]), added: false };
  }
  const candidate: ExceptionRule = [exe, cls];
  const key = ruleKey(candidate);
  if (rules.some((r) => ruleKey(r) === key)) {
    return { rules: rules.map(([p, c]) => [p, c]), added: false };
  }
  return {
    rules: [candidate, ...rules.map(([p, c]): ExceptionRule => [p, c])],
    added: true,
  };
}

export function countPresetPackMatches(
  rules: ReadonlyArray<ExceptionRule>,
  packId: BlocklistPresetId
): { active: number; total: number } {
  const pack = POPUP_BLOCKLIST_PRESETS.find((p) => p.id === packId);
  if (!pack) return { active: 0, total: 0 };
  const existingKeys = new Set(rules.map(ruleKey));
  let active = 0;
  for (const r of pack.rules) {
    if (existingKeys.has(ruleKey(r))) active += 1;
  }
  return { active, total: pack.rules.length };
}

export function applyPresetPack(
  rules: ReadonlyArray<ExceptionRule>,
  packId: BlocklistPresetId
): { rules: ExceptionRule[]; addedCount: number } {
  const pack = POPUP_BLOCKLIST_PRESETS.find((p) => p.id === packId);
  if (!pack) return { rules: rules.map(([p, c]) => [p, c]), addedCount: 0 };

  const existingKeys = new Set(rules.map(ruleKey));
  const next: ExceptionRule[] = rules.map(([p, c]) => [p, c]);
  let addedCount = 0;

  for (const r of pack.rules) {
    const k = ruleKey(r);
    if (!existingKeys.has(k)) {
      existingKeys.add(k);
      next.push([r[0], r[1]]);
      addedCount += 1;
    }
  }
  return { rules: next, addedCount };
}

export function removePresetPack(
  rules: ReadonlyArray<ExceptionRule>,
  packId: BlocklistPresetId
): { rules: ExceptionRule[]; removedCount: number } {
  const pack = POPUP_BLOCKLIST_PRESETS.find((p) => p.id === packId);
  if (!pack) return { rules: rules.map(([p, c]) => [p, c]), removedCount: 0 };

  const packKeys = new Set(pack.rules.map(ruleKey));
  const next: ExceptionRule[] = [];
  let removedCount = 0;

  for (const r of rules) {
    if (packKeys.has(ruleKey(r))) {
      removedCount += 1;
    } else {
      next.push([r[0], r[1]]);
    }
  }
  return { rules: next, removedCount };
}
