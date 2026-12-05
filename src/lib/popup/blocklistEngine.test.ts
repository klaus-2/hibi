import test from "node:test";
import assert from "node:assert/strict";
import {
  addBlocklistRule,
  applyPresetPack,
  countPresetPackMatches,
  evaluatePopupTriggers,
  normalizeExecutableName,
  removePresetPack,
} from "./blocklistEngine";
import type { ExceptionsOptions } from "@/types/hibi";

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
