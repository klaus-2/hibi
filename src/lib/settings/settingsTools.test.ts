import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeHotkeyCandidate,
  detectAllHotkeyConflicts,
  encodeHotkeyCode,
  evaluateHotkeyRecordingGate,
  resolveHotkeyByReplace,
  resolveHotkeyBySwap,
  suggestAlternativeHotkey,
  suggestAlternativeHotkeys,
  validateHotkeysForSave,
} from "./hotkeyConflicts";
import {
  DEFAULT_ADVANCED_OPTIONS,
  DEFAULT_APPEARANCE_OPTIONS,
  DEFAULT_EXCEPTIONS_OPTIONS,
  DEFAULT_HOTKEYS_OPTIONS,
  DEFAULT_PROXY_OPTIONS,
  countPageDiffsFromDefaults,
  getSettingsPageResetMeta,
  resetSettingsPageOptions,
  type SettingsPageId,
} from "./settingsPageDefaults";
import {
  countSearchMatchesByPage,
  searchSettings,
} from "./settingsSearchIndex";
import { DEFAULT_HIBI_THEME, type Options } from "@/types/hibi";
import { DEFAULT_INTERNET_OPTIONS } from "@/lib/resilience/resilienceConfig";
import { DEFAULT_UPDATE_OPTIONS } from "@/lib/githubUpdater";
import { DEFAULT_SINGLE_WORD_AUTO_LOOKUP } from "@/lib/singleWordLookup";
import { DEFAULT_AI_SERVICES_CONFIG } from "@/types/ai";

function makeBaseOptions(): Options {
  return {
    HibiTheme: { ...DEFAULT_HIBI_THEME },
    Application: {
      SaveHistoryPath: "",
      HistoryFilterFavorites: false,
      OptionsPageIndex: 0,
      HistoryFilter: "",
      OnboardingCompleted: true,
    },
    Exceptions: {
      Disabled: DEFAULT_EXCEPTIONS_OPTIONS.Disabled.map(([p, c]) => [p, c]),
      Enabled: [],
      DisabledMode: true,
    },
    Contents: {
      EditBackTranslation: "",
      SaveOnExit: true,
      EditTranslation: "",
      EditSource: "",
    },
    Advanced: { ...DEFAULT_ADVANCED_OPTIONS },
    Appearance: { ...DEFAULT_APPEARANCE_OPTIONS },
    Internet: { ...DEFAULT_INTERNET_OPTIONS, HostTimeouts: [] },
    HotKeys: { ...DEFAULT_HOTKEYS_OPTIONS },
    OfflineDictionaries: [],
    Ocr: { OcrLanguage: 17, SaveImagePath: "" },
    Update: { ...DEFAULT_UPDATE_OPTIONS, LastSeenVersion: "1.0.0" },
    DisabledServices: [],
    Proxy: { ...DEFAULT_PROXY_OPTIONS },
    DictionariesOrder: [14, 19, 29, 22, 10, 24, 17, 18, 20, 25, 26],
    DisabledLanguages: [],
    DisabledDictionaries: [],
    Dictionary: {
      ShowServicesPane: true,
      DictionaryZoom: -1,
      DictionaryExactSearch: true,
      AutoLookup: { ...DEFAULT_SINGLE_WORD_AUTO_LOOKUP },
    },
    LanguagePairs: [[17, 44]],
    General: {
      InstantTranslation: false,
      LanguageDictionary: 17,
      LanguageKeyboard: 17,
      AutoCleanupOfTranslation: false,
      MouseMode: 0,
      ClearHistoryOnExit: false,
      EnableHistory: true,
      ShowServicesPane: true,
      MinimizeToTrayOnMinimize: false,
      WindowMainPlacement: "",
      BackTranslation: false,
      ActiveServices: [1],
      UseSmartDetection: true,
      ShowMiddlePane: true,
      LanguageTo: 44,
      ShowTopPane: true,
      MidSplitterPos: 124,
      LanguageFrom: 1,
      LocaleFoderName: "Portuguese (Brazilian)",
      ReadPhonetically: false,
      FontName: "",
      MainWindowStartupAction: 0,
      ActiveDictionaryServices: [14],
      AlwaysDetectLanguage: false,
      MainWindowShowOnLoad: true,
      MinimizeToTrayOnClose: true,
      ExpandHistoryItems: false,
      MouseModeOn: false,
      SpellChecking: true,
      SpellCheckProvider: "system",
      SpellCheckDictionary: [],
      ClearOnDragDrop: true,
      TextSize: 9,
      StartWithWindows: false,
      SingleInstanceFocusWindow: true,
      SingleInstanceForwardArgs: true,
      SingleInstanceNotifyOnFocus: true,
    },
    ServicesOrder: [1, 5, 30, 31, 28, 11, 12, 13, 26],
    AutoDetection: {
      LanguageFirst: 44,
      LanguageSecond: 17,
      LanguageSpeechRecognition: 44,
    },
    AiServices: {
      ...DEFAULT_AI_SERVICES_CONFIG,
      services: [
        {
          id: "ai-custom-1",
          numericId: 10001,
          name: "My OpenAI",
          provider: "openai",
          capability: "translation",
          apiFormat: "openai-chat",
          enabled: true,
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-secret-keep-me",
          authMode: "bearer",
          model: "gpt-4o-mini",
          customHeaders: [],
          createdAt: "2026-11-30T00:00:00Z",
          updatedAt: "2026-11-30T00:00:00Z",
        },
      ],
    },
  };
}

test("settingsSearch — accent-insensitive and bilingual keyword matching", () => {
  const backoff = searchSettings("backoff");
  assert.ok(backoff.length > 0);
  assert.equal(backoff[0]?.item.page, 6);
  assert.equal(backoff[0]?.item.id, "network-retry");

  const excecao = searchSettings("excecao");
  assert.ok(excecao.some((m) => m.item.page === 5));

  const rtl = searchSettings("rtl");
  assert.equal(rtl[0]?.item.page, 3);
  assert.equal(rtl[0]?.item.subTab, "ui");

  const singleInst = searchSettings("single instance");
  assert.equal(singleInst[0]?.item.page, 0);
  assert.equal(singleInst[0]?.item.id, "general-single-instance");
});

test("settingsSearch — matches currently assigned hotkey combos and counts by page", () => {
  const matches = searchSettings("ctrl+q", { hotkeys: DEFAULT_HOTKEYS_OPTIONS });
  assert.ok(matches.length > 0);
  assert.equal(matches[0]?.item.hotkeyField, "HotKeyPopupWindow");
  assert.equal(matches[0]?.hotkeyDisplay, "Ctrl + Q");

  const revMatches = searchSettings("ctrl+alt+q", { hotkeys: DEFAULT_HOTKEYS_OPTIONS });
  assert.ok(revMatches.length > 0);
  assert.equal(revMatches[0]?.item.hotkeyField, "HotKeyPopupWindowReverse");
  assert.equal(revMatches[0]?.hotkeyDisplay, "Ctrl + Alt + Q");

  const counts = countSearchMatchesByPage(matches);
  assert.ok(counts[1] >= 1);
  assert.equal(counts[6], 0);
});

test("settingsPageDefaults — base defaults report 0 diffs across all 9 pages", () => {
  const base = makeBaseOptions();
  for (let p = 0; p <= 8; p++) {
    assert.equal(countPageDiffsFromDefaults(base, p as SettingsPageId), 0, `page ${p} should have 0 diffs`);
  }
});

test("settingsPageDefaults — resetting page 0 restores only page 0 and preserves other pages + BYOK keys", () => {
  const opts = makeBaseOptions();
  opts.General.StartWithWindows = true;
  opts.General.InstantTranslation = true;
  opts.General.SingleInstanceFocusWindow = false;
  opts.Advanced.RemoveLineBreaks = true;
  opts.HotKeys.HotKeyHistory = encodeHotkeyCode({ vk: 0x48, ctrl: true, alt: true });

  assert.equal(countPageDiffsFromDefaults(opts, 0), 3);
  assert.equal(countPageDiffsFromDefaults(opts, 7), 1);

  const reset = resetSettingsPageOptions(opts, 0);
  assert.equal(countPageDiffsFromDefaults(reset, 0), 0);
  assert.equal(reset.General.StartWithWindows, false);
  assert.equal(reset.General.InstantTranslation, false);
  assert.equal(reset.General.SingleInstanceFocusWindow, true);
  assert.equal(reset.Advanced.RemoveLineBreaks, true);
  assert.equal(reset.HotKeys.HotKeyHistory, opts.HotKeys.HotKeyHistory);
  assert.equal(reset.AiServices?.services[0]?.apiKey, "sk-secret-keep-me");
});

test("settingsPageDefaults — resetting page 2 preserves BYOK AI services and resets native service lists", () => {
  const opts = makeBaseOptions();
  opts.DisabledServices = [5, 28];
  opts.General.ActiveServices = [28];
  assert.ok(countPageDiffsFromDefaults(opts, 2) >= 2);

  const reset = resetSettingsPageOptions(opts, 2);
  assert.equal(countPageDiffsFromDefaults(reset, 2), 0);
  assert.deepEqual(reset.DisabledServices, []);
  assert.deepEqual(reset.General.ActiveServices, [1]);
  assert.equal(reset.AiServices?.services[0]?.apiKey, "sk-secret-keep-me");
});

test("settingsPageDefaults — resetting page 6 restores resilience, host timeouts, and proxy", () => {
  const opts = makeBaseOptions();
  opts.Internet.Timeout = 45000;
  opts.Internet.MaxRetries = 5;
  opts.Internet.HostTimeouts = [{ id: "r1", pattern: "localhost", timeoutMs: 60000, enabled: true }];
  opts.Proxy.ProxyType = 2;
  opts.Proxy.Host = "127.0.0.1";

  assert.ok(countPageDiffsFromDefaults(opts, 6) >= 5);
  const reset = resetSettingsPageOptions(opts, 6);
  assert.equal(countPageDiffsFromDefaults(reset, 6), 0);
  assert.equal(reset.Internet.Timeout, DEFAULT_INTERNET_OPTIONS.Timeout);
  assert.equal(reset.Internet.HostTimeouts?.length ?? 0, 0);
  assert.equal(reset.Proxy.ProxyType, 0);
  assert.equal(reset.Proxy.Host, "");
});

test("settingsPageDefaults & settingsSearch — custom translator localizes page reset copy and search items", () => {
  const enT = (key: string) => {
    const map: Record<string, string> = {
      "ui_settings_reset.page_0_title": "General & Startup",
      "ui_settings_reset.page_0_summary": "Resets startup and tray.",
      "ui_settings_reset.page_0_preserves": "Hotkeys remain intact.",
      "settings.tabs.network": "Network",
      "ui_settings_search.sec_network_retry": "Retry, Backoff & Retry-After",
      "ui_settings_search.item_network_retry_label": "Exponential Retry & Circuit Breaker",
      "ui_settings_search.item_network_retry_desc": "Configures retries on 429/5xx.",
    };
    return map[key] ?? key;
  };
  const resetMeta = getSettingsPageResetMeta(0, enT);
  assert.equal(resetMeta.title, "General & Startup");
  assert.equal(resetMeta.summary, "Resets startup and tray.");
  assert.equal(resetMeta.preservesNote, "Hotkeys remain intact.");

  const matches = searchSettings("backoff", { t: enT });
  assert.equal(matches[0]?.item.id, "network-retry");
  assert.equal(matches[0]?.item.pageTitle, "Network");
  assert.equal(matches[0]?.item.label, "Exponential Retry & Circuit Breaker");
});

test("hotkeyConflicts — default hotkeys have zero conflicts", () => {
  const audit = detectAllHotkeyConflicts(DEFAULT_HOTKEYS_OPTIONS);
  assert.equal(audit.duplicateCount, 0);
  assert.equal(audit.warningCount, 0);
  assert.equal(audit.totalAffectedFields, 0);
});

test("hotkeyConflicts — detects exact duplicates, OS reserved, app reserved, and single-key hazards", () => {
  const dupIssues = analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", 593);
  assert.equal(dupIssues.length, 1);
  assert.equal(dupIssues[0]?.kind, "duplicate");
  assert.equal(dupIssues[0]?.severity, "error");
  assert.deepEqual(dupIssues[0]?.conflictingFields, ["HotKeyPopupWindow"]);

  const ctrlC = encodeHotkeyCode({ vk: 0x43, ctrl: true });
  const osIssues = analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", ctrlC);
  assert.ok(osIssues.some((i) => i.kind === "reserved-os"));

  const ctrlK = encodeHotkeyCode({ vk: 0x4b, ctrl: true });
  const appIssues = analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", ctrlK);
  assert.ok(appIssues.some((i) => i.kind === "reserved-app"));

  const bareA = encodeHotkeyCode({ vk: 0x41 });
  const bareIssues = analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", bareA);
  assert.ok(bareIssues.some((i) => i.kind === "single-key-risk"));

  const shiftE = encodeHotkeyCode({ vk: 0x45, shift: true });
  const shiftIssues = analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", shiftE);
  assert.ok(shiftIssues.some((i) => i.kind === "single-key-risk"));

  const oem102 = encodeHotkeyCode({ vk: 0xe2 });
  const oemIssues = analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", oem102);
  assert.ok(oemIssues.some((i) => i.kind === "single-key-risk"));

  const dblCtrlQ = encodeHotkeyCode({ vk: 0x51, ctrl: true, doubleTap: true });
  const overlapIssues = analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", dblCtrlQ);
  assert.ok(overlapIssues.some((i) => i.kind === "double-tap-overlap"));
});

test("hotkeyConflicts — replace, swap, and alternative suggestion resolve conflicts cleanly", () => {
  const { next: replaced, clearedFields } = resolveHotkeyByReplace(
    DEFAULT_HOTKEYS_OPTIONS,
    "HotKeyHistory",
    593
  );
  assert.equal(replaced.HotKeyHistory, 593);
  assert.equal(replaced.HotKeyPopupWindow, 0);
  assert.deepEqual(clearedFields, ["HotKeyPopupWindow"]);
  assert.equal(detectAllHotkeyConflicts(replaced).duplicateCount, 0);

  const swapped = resolveHotkeyBySwap(
    DEFAULT_HOTKEYS_OPTIONS,
    "HotKeyDictionary",
    "HotKeyPopupWindow",
    593
  );
  assert.equal(swapped.HotKeyDictionary, 593);
  assert.equal(swapped.HotKeyPopupWindow, 1617);
  assert.equal(detectAllHotkeyConflicts(swapped).duplicateCount, 0);

  const suggestion = suggestAlternativeHotkey(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", 593);
  assert.ok(suggestion);
  assert.notEqual(suggestion.code, 593);
  assert.equal(
    analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", suggestion.code).length,
    0
  );
});

test("hotkeyConflicts — recording gate strictly blocks duplicates, overlaps, OS reserved, and bare or shift-only typing keys even if override is requested", () => {
  const hardCases = [
    593,
    encodeHotkeyCode({ vk: 0x51, ctrl: true, doubleTap: true }),
    encodeHotkeyCode({ vk: 0x43, ctrl: true }),
    encodeHotkeyCode({ vk: 0x73, alt: true }),
    encodeHotkeyCode({ vk: 0x41 }),
    encodeHotkeyCode({ vk: 0x45, shift: true }),
    encodeHotkeyCode({ vk: 0x20, doubleTap: true }),
  ];

  for (const code of hardCases) {
    const issues = analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", code);
    assert.ok(issues.length > 0, `expected conflict for code ${code}`);
    assert.ok(issues.some((i) => i.blocking), `expected blocking issue for code ${code}`);

    const gateDefault = evaluateHotkeyRecordingGate(issues);
    assert.equal(gateDefault.canCommit, false);
    assert.equal(gateDefault.reason, "hard-blocked");
    assert.equal(gateDefault.hasHardBlock, true);
    assert.equal(gateDefault.canOverrideWarning, false);

    const gateForced = evaluateHotkeyRecordingGate(issues, { warningAcknowledged: true });
    assert.equal(gateForced.canCommit, false);
    assert.equal(gateForced.reason, "hard-blocked");
  }

  const f8Gate = evaluateHotkeyRecordingGate(
    analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", encodeHotkeyCode({ vk: 0x77 }))
  );
  assert.equal(f8Gate.canCommit, true);
  assert.equal(f8Gate.reason, "ok");

  const shiftF8Gate = evaluateHotkeyRecordingGate(
    analyzeHotkeyCandidate(
      DEFAULT_HOTKEYS_OPTIONS,
      "HotKeyHistory",
      encodeHotkeyCode({ vk: 0x77, shift: true })
    )
  );
  assert.equal(shiftF8Gate.canCommit, true);
  assert.equal(shiftF8Gate.reason, "ok");

  const clearGate = evaluateHotkeyRecordingGate(
    analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", 0)
  );
  assert.equal(clearGate.canCommit, true);
});

test("hotkeyConflicts — soft app-reserved warnings block until explicitly acknowledged", () => {
  const ctrlK = encodeHotkeyCode({ vk: 0x4b, ctrl: true });
  const issues = analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", ctrlK);
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.kind, "reserved-app");
  assert.equal(issues[0]?.blocking, false);

  const blockedByDefault = evaluateHotkeyRecordingGate(issues);
  assert.equal(blockedByDefault.canCommit, false);
  assert.equal(blockedByDefault.reason, "warning-unacknowledged");
  assert.equal(blockedByDefault.canOverrideWarning, true);

  const allowedWhenAck = evaluateHotkeyRecordingGate(issues, { warningAcknowledged: true });
  assert.equal(allowedWhenAck.canCommit, true);
  assert.equal(allowedWhenAck.reason, "ok");
});

test("hotkeyConflicts — replace clears double-tap overlaps, multi-suggestions are conflict-free, and save validation guards persistence", () => {
  const dblCtrlQ = encodeHotkeyCode({ vk: 0x51, ctrl: true, doubleTap: true });
  const { next: replacedOverlap, clearedFields } = resolveHotkeyByReplace(
    DEFAULT_HOTKEYS_OPTIONS,
    "HotKeyHistory",
    dblCtrlQ
  );
  assert.equal(replacedOverlap.HotKeyHistory, dblCtrlQ);
  assert.equal(replacedOverlap.HotKeyPopupWindow, 0);
  assert.deepEqual(clearedFields, ["HotKeyPopupWindow"]);
  assert.equal(validateHotkeysForSave(replacedOverlap).ok, true);

  const suggestions = suggestAlternativeHotkeys(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", 593, 3);
  assert.equal(suggestions.length, 3);
  for (const s of suggestions) {
    assert.equal(
      analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", s.code).length,
      0
    );
  }

  const dblCtrl = encodeHotkeyCode({ vk: 0, ctrl: true, doubleTap: true });
  const modSuggestions = suggestAlternativeHotkeys(
    DEFAULT_HOTKEYS_OPTIONS,
    "HotKeyHistory",
    dblCtrl,
    3
  );
  assert.ok(modSuggestions.length >= 2);
  for (const s of modSuggestions) {
    assert.equal(
      analyzeHotkeyCandidate(DEFAULT_HOTKEYS_OPTIONS, "HotKeyHistory", s.code).length,
      0
    );
  }

  assert.equal(validateHotkeysForSave(DEFAULT_HOTKEYS_OPTIONS).ok, true);

  const withDup = { ...DEFAULT_HOTKEYS_OPTIONS, HotKeyHistory: 593 };
  const dupRes = validateHotkeysForSave(withDup);
  assert.equal(dupRes.ok, false);
  assert.ok(dupRes.blockingIssues.length >= 2);
  assert.ok(dupRes.summaryMessage && dupRes.summaryMessage.length > 0);

  const withOsReserved = {
    ...DEFAULT_HOTKEYS_OPTIONS,
    HotKeyHistory: encodeHotkeyCode({ vk: 0x43, ctrl: true }),
  };
  assert.equal(validateHotkeysForSave(withOsReserved).ok, false);

  const withShiftTyping = {
    ...DEFAULT_HOTKEYS_OPTIONS,
    HotKeyHistory: encodeHotkeyCode({ vk: 0x45, shift: true }),
  };
  assert.equal(validateHotkeysForSave(withShiftTyping).ok, false);

  const withSoftAppWarning = {
    ...DEFAULT_HOTKEYS_OPTIONS,
    HotKeyHistory: encodeHotkeyCode({ vk: 0x4b, ctrl: true }),
  };
  assert.equal(validateHotkeysForSave(withSoftAppWarning).ok, true);
});

test("settingsPageDefaults & search — tracks Ocr.RequirePinnedSha256 on Page 7 and indexes SHA-256 checksum queries", () => {
  const opts = makeBaseOptions();
  assert.equal(countPageDiffsFromDefaults(opts, 7), 0);

  opts.Ocr.RequirePinnedSha256 = true;
  assert.equal(countPageDiffsFromDefaults(opts, 7), 1);

  const reset = resetSettingsPageOptions(opts, 7);
  assert.equal(reset.Ocr.RequirePinnedSha256, false);
  assert.equal(countPageDiffsFromDefaults(reset, 7), 0);

  for (const query of ["checksum", "sha256", "pinado"]) {
    const matches = searchSettings(query);
    assert.ok(
      matches.some((m) => m.item.id === "advanced-ocr-offline" && m.item.page === 7),
      `Expected search "${query}" to surface advanced-ocr-offline on page 7`
    );
  }
});

