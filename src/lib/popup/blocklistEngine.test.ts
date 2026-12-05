import test from "node:test";
import assert from "node:assert/strict";
import {
  POPUP_BLOCKLIST_PRESETS,
  addBlocklistRule,
  applyPresetPack,
  countPresetPackMatches,
  evaluatePopupTriggers,
  matchesBlocklistRule,
  normalizeExecutableName,
  removePresetPack,
} from "./blocklistEngine";
import type { ExceptionRule, ExceptionsOptions } from "@/types/hibi";

test("blocklistEngine — applies and removes password manager and terminal presets without duplicates", () => {
  const initial = applyPresetPack([], "password-managers");
  assert.ok(initial.addedCount >= 8);

  // Re-applying is idempotent
  const second = applyPresetPack(initial.rules, "password-managers");
  assert.equal(second.addedCount, 0);
  assert.equal(second.rules.length, initial.rules.length);

  const counts = countPresetPackMatches(second.rules, "password-managers");
  assert.equal(counts.active, counts.total);

  const withTerminals = applyPresetPack(second.rules, "terminals");
  assert.ok(withTerminals.addedCount >= 10);

  const afterRemoval = removePresetPack(withTerminals.rules, "password-managers");
  assert.equal(afterRemoval.removedCount, counts.total);
  assert.equal(countPresetPackMatches(afterRemoval.rules, "password-managers").active, 0);
  assert.ok(countPresetPackMatches(afterRemoval.rules, "terminals").active >= 10);
});

test("blocklistEngine — evaluates Ctrl+C+C and mouse selection independently and normalizes paths", () => {
  assert.equal(normalizeExecutableName("C:\\Program Files\\1Password\\1Password.exe"), "1Password.exe");

  const { rules } = applyPresetPack([], "password-managers");
  const base: ExceptionsOptions = {
    Disabled: rules,
    Enabled: [],
    DisabledMode: true,
    BlockCtrlCC: true,
    BlockMouseSelection: true,
  };

  // Both blocked in 1Password (even without .exe suffix or with full path)
  const blocked = evaluatePopupTriggers("C:\\Apps\\1password.exe", "", base);
  assert.equal(blocked.ctrlCCAllowed, false);
  assert.equal(blocked.mouseSelectionAllowed, false);
  assert.ok(blocked.matchedRule);

  const noExt = evaluatePopupTriggers("bitwarden", "", base);
  assert.equal(noExt.ctrlCCAllowed, false);
  assert.equal(noExt.mouseSelectionAllowed, false);

  // Allowed in Chrome
  const allowed = evaluatePopupTriggers("chrome.exe", "Chrome_WidgetWin_1", base);
  assert.equal(allowed.ctrlCCAllowed, true);
  assert.equal(allowed.mouseSelectionAllowed, true);
  assert.equal(allowed.matchedRule, null);

  // Only block mouse selection, keep Ctrl+C+C allowed
  const mouseOnly = evaluatePopupTriggers("1password.exe", "", {
    ...base,
    BlockCtrlCC: false,
    BlockMouseSelection: true,
  });
  assert.equal(mouseOnly.ctrlCCAllowed, true);
  assert.equal(mouseOnly.mouseSelectionAllowed, false);
});

test("blocklistEngine — allowlist mode blocks non-listed apps and deduplicates manual rules", () => {
  const { rules, added } = addBlocklistRule([], "chrome.exe", "");
  assert.equal(added, true);
  const dup = addBlocklistRule(rules, "CHROME.EXE", "");
  assert.equal(dup.added, false);

  const opts: ExceptionsOptions = {
    Disabled: [],
    Enabled: rules,
    DisabledMode: false,
    BlockCtrlCC: true,
    BlockMouseSelection: true,
  };

  assert.equal(evaluatePopupTriggers("chrome.exe", "", opts).ctrlCCAllowed, true);
  assert.equal(evaluatePopupTriggers("wt.exe", "", opts).ctrlCCAllowed, false);
});

test("blocklistEngine — matches the class-only terminal rule when no executable name is known", () => {
  const classOnly: ExceptionRule = ["", "ConsoleWindowClass"];
  assert.equal(matchesBlocklistRule("", "ConsoleWindowClass", classOnly), true);
  assert.equal(matchesBlocklistRule("code.exe", "ConsoleWindowClass", classOnly), true);
  assert.equal(matchesBlocklistRule("", "OtherWindowClass", classOnly), false);
  assert.equal(matchesBlocklistRule("", "", classOnly), false);
  assert.equal(matchesBlocklistRule("code.exe", "", classOnly), false);
  assert.equal(matchesBlocklistRule("", "", ["", ""]), false);

  const terminals = POPUP_BLOCKLIST_PRESETS.find((pack) => pack.id === "terminals");
  assert.ok(terminals, "the terminals preset must exist");
  const presetRule = terminals.rules.find(
    (rule) => rule[0] === "" && rule[1] === "ConsoleWindowClass"
  );
  assert.ok(presetRule, "the terminals preset must ship a class-only rule");
  assert.equal(matchesBlocklistRule("", "ConsoleWindowClass", presetRule), true);
});

test("blocklistEngine — maintains 1:1 behavioral and structural parity with Rust win32_hooks.rs", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const rustSrc = fs.readFileSync(
    path.join(process.cwd(), "src-tauri", "src", "win32_hooks.rs"),
    "utf8"
  );

  // Structural contract: Rust win32_hooks.rs must keep the exact matching primitives mirrored by TS
  assert.ok(rustSrc.includes("fn normalize_exe_basename(raw: &str)"));
  assert.ok(rustSrc.includes("fn strip_exe_ext(name: &str)"));
  assert.ok(rustSrc.includes("bytes.len() > 4 && bytes[bytes.len() - 4..].eq_ignore_ascii_case(b\".exe\")"));
  assert.ok(rustSrc.includes("fn exe_rule_matches(rule_exe: &str, candidate_exe: &str)"));
  assert.ok(rustSrc.includes("pub fn is_window_allowed_by_exceptions("));
  assert.ok(rustSrc.includes("pub fn is_trigger_allowed_by_exceptions("));

  // Mirror of Rust win32_hooks::is_trigger_allowed_by_exceptions
  const rustNormalizeExe = (raw: string): string => {
    const trimmed = raw.trim();
    const parts = trimmed.split(/[\\/]/);
    return (parts[parts.length - 1] ?? trimmed).trim();
  };
  const rustStripExe = (name: string): string =>
    name.length > 4 && name.slice(-4).toLowerCase() === ".exe" ? name.slice(0, -4) : name;
  const rustExeMatches = (ruleExe: string, candExe: string): boolean => {
    const r = rustNormalizeExe(ruleExe);
    if (!r) return true;
    const c = rustNormalizeExe(candExe);
    if (!c) return false;
    return (
      r.toLowerCase() === c.toLowerCase() ||
      rustStripExe(r).toLowerCase() === rustStripExe(c).toLowerCase()
    );
  };
  const rustEval = (exe: string, cls: string, opts: ExceptionsOptions) => {
    const list = opts.DisabledMode ? opts.Disabled : opts.Enabled;
    const matched = list.some(([reRaw, rcRaw]) => {
      const re = reRaw.trim();
      const rc = rcRaw.trim();
      if (!re && !rc) return false;
      const exeOk = !re || rustExeMatches(re, exe);
      const clsOk = !rc || rc.toLowerCase() === cls.trim().toLowerCase();
      return exeOk && clsOk;
    });
    const allowed = opts.DisabledMode ? !matched : matched;
    return {
      ctrlCCAllowed: opts.BlockCtrlCC ? allowed : true,
      mouseSelectionAllowed: opts.BlockMouseSelection ? allowed : true,
    };
  };

  const matrix: Array<{ label: string; exe: string; cls: string; opts: ExceptionsOptions }> = [
    {
      label: "empty rule ignored in blocklist",
      exe: "chrome.exe",
      cls: "Chrome_WidgetWin_1",
      opts: { Disabled: [["", ""]], Enabled: [], DisabledMode: true, BlockCtrlCC: true, BlockMouseSelection: true },
    },
    {
      label: "literal .exe edge case (len == 4)",
      exe: ".exe",
      cls: "",
      opts: { Disabled: [["", ""], ["app.exe", ""]], Enabled: [], DisabledMode: true, BlockCtrlCC: true, BlockMouseSelection: true },
    },
    {
      label: "exe + class conjunction requires both",
      exe: "C:\\Windows\\System32\\cmd.exe",
      cls: "OtherClass",
      opts: { Disabled: [["cmd.exe", "ConsoleWindowClass"]], Enabled: [], DisabledMode: true, BlockCtrlCC: true, BlockMouseSelection: true },
    },
    {
      label: "exe + class conjunction matches case-insensitively",
      exe: "/usr/bin/CMD",
      cls: "  consolewindowclass  ",
      opts: { Disabled: [["cmd.exe", "ConsoleWindowClass"]], Enabled: [], DisabledMode: true, BlockCtrlCC: true, BlockMouseSelection: true },
    },
    {
      label: "class-only rule matches regardless of exe",
      exe: "",
      cls: "ConsoleWindowClass",
      opts: { Disabled: [["", "consolewindowclass"]], Enabled: [], DisabledMode: true, BlockCtrlCC: true, BlockMouseSelection: false },
    },
    {
      label: "allowlist mode with independent trigger flags",
      exe: "firefox.exe",
      cls: "MozillaWindowClass",
      opts: { Disabled: [], Enabled: [["chrome.exe", ""]], DisabledMode: false, BlockCtrlCC: false, BlockMouseSelection: true },
    },
  ];

  for (const tc of matrix) {
    const tsRes = evaluatePopupTriggers(tc.exe, tc.cls, tc.opts);
    const rsRes = rustEval(tc.exe, tc.cls, tc.opts);
    assert.equal(tsRes.ctrlCCAllowed, rsRes.ctrlCCAllowed, `ctrlCC parity failed: ${tc.label}`);
    assert.equal(
      tsRes.mouseSelectionAllowed,
      rsRes.mouseSelectionAllowed,
      `mouseSelection parity failed: ${tc.label}`
    );
  }
});
