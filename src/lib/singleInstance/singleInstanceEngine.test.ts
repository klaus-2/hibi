import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_TEXT_CHARS,
  describeSingleInstanceIntent,
  normalizeSingleInstanceOptions,
  parseHibiDeepLink,
  parseSecondInstanceArgs,
  parseWebLaunchSearch,
  pushRecentActivation,
  resolveLanguageCodeToId,
  tokenizeCommandLine,
  type SingleInstanceEventPayload,
} from "./singleInstanceEngine";

const SAMPLE_LANGUAGES = [
  { id: 1, name: "Auto", code: "auto" },
  { id: 2, name: "Arabic", code: "ar" },
  { id: 17, name: "English", code: "en" },
  { id: 32, name: "Japanese", code: "ja" },
  { id: 44, name: "Portuguese", code: "pt" },
  { id: 50, name: "Spanish", code: "es" },
];

test("parses --translate CLI args with language pair and skips executable argv[0]", () => {
  const parsed = parseSecondInstanceArgs([
    "C:\\Program Files\\Hibi\\hibi.exe",
    "--translate",
    "Olá mundo",
    "--from",
    "pt-BR",
    "--to",
    "en",
  ]);
  assert.equal(parsed.silent, false);
  assert.equal(parsed.hasActionableIntent, true);
  assert.deepEqual(parsed.intent, {
    kind: "translate",
    text: "Olá mundo",
    from: "pt-BR",
    to: "en",
    autoTranslate: true,
  });
});

test("parses hibi:// deep-link URLs with Unicode percent-encoding", () => {
  const parsed = parseHibiDeepLink(
    "hibi://translate?text=Caf%C3%A9%20com%20leite&from=pt&to=ja&service=DeepL"
  );
  assert.ok(parsed);
  assert.equal(parsed.hasActionableIntent, true);
  assert.equal(parsed.silent, false);
  assert.deepEqual(parsed.intent, {
    kind: "translate",
    text: "Café com leite",
    from: "pt",
    to: "ja",
    service: "DeepL",
    autoTranslate: true,
  });
});

test("rejects untrusted URL schemes and strips control characters", () => {
  assert.equal(parseHibiDeepLink("javascript:alert(1)"), null);
  assert.equal(parseHibiDeepLink("https://evil.example/translate?text=hi"), null);

  const huge = `${"a".repeat(MAX_TEXT_CHARS + 500)}\u0000\u0007`;
  const parsed = parseSecondInstanceArgs(["--translate", huge]);
  assert.equal(parsed.intent.kind, "translate");
  if (parsed.intent.kind === "translate") {
    assert.equal(parsed.intent.text.length, MAX_TEXT_CHARS);
    assert.equal(parsed.intent.text.includes("\u0000"), false);
  }
});

test("parses dictionary, settings section, ocr, and document path intents", () => {
  const dict = parseSecondInstanceArgs(["--dict", "serendipity", "--dict-mode", "offline"]);
  assert.deepEqual(dict.intent, {
    kind: "dictionary",
    word: "serendipity",
    mode: "offline",
  });

  const settings = parseHibiDeepLink("hibi://settings?tab=network");
  assert.ok(settings);
  assert.deepEqual(settings.intent, {
    kind: "navigate",
    tab: "settings",
    settingsPage: 6,
  });

  const ocr = parseSecondInstanceArgs(["--ocr"]);
  assert.deepEqual(ocr.intent, { kind: "screen-capture" });

  const doc = parseSecondInstanceArgs(["hibi.exe", "C:\\Docs\\report.pdf"]);
  assert.deepEqual(doc.intent, {
    kind: "open-document",
    path: "C:\\Docs\\report.pdf",
  });

  const blockedExe = parseSecondInstanceArgs(["hibi.exe", "C:\\Temp\\runner.bat"]);
  assert.deepEqual(blockedExe.intent, { kind: "focus" });
  assert.equal(blockedExe.hasActionableIntent, false);
});

test("respects silent / minimized startup flags", () => {
  const parsed = parseSecondInstanceArgs(["hibi.exe", "/startup-minimized"]);
  assert.equal(parsed.silent, true);
  assert.deepEqual(parsed.intent, { kind: "focus" });
});

test("converts web launch query params and hash deep-links into canonical args", () => {
  const args = parseWebLaunchSearch("?translate=Bom+dia&from=pt&to=en");
  const parsed = parseSecondInstanceArgs(args);
  assert.deepEqual(parsed.intent, {
    kind: "translate",
    text: "Bom dia",
    from: "pt",
    to: "en",
    autoTranslate: true,
  });

  const hashArgs = parseWebLaunchSearch("", "#hibi://dictionary?q=luminoso&mode=online");
  const parsedHash = parseSecondInstanceArgs(hashArgs);
  assert.deepEqual(parsedHash.intent, {
    kind: "dictionary",
    word: "luminoso",
    mode: "online",
  });
});

test("tokenizes quoted CLI commands accurately", () => {
  const tokens = tokenizeCommandLine('--translate "Olá mundo bonito" --from pt --to en');
  assert.deepEqual(tokens, ["--translate", "Olá mundo bonito", "--from", "pt", "--to", "en"]);
});

test("resolves language codes, options defaults, intent descriptions, and ring buffer limit", () => {
  assert.equal(resolveLanguageCodeToId("pt-BR", SAMPLE_LANGUAGES), 44);
  assert.equal(resolveLanguageCodeToId("en", SAMPLE_LANGUAGES), 17);
  assert.equal(resolveLanguageCodeToId("auto", SAMPLE_LANGUAGES), 1);
  assert.equal(resolveLanguageCodeToId("unknown-xx", SAMPLE_LANGUAGES), undefined);

  assert.deepEqual(normalizeSingleInstanceOptions(undefined), {
    focusWindow: true,
    forwardArgs: true,
    notifyOnFocus: true,
  });

  const desc = describeSingleInstanceIntent({
    kind: "dictionary",
    word: "hibi",
  });
  assert.match(desc.detail, /hibi/);

  let list: SingleInstanceEventPayload[] = [];
  for (let i = 1; i <= 16; i++) {
    list = pushRecentActivation(
      list,
      {
        sequence: i,
        args: ["--focus"],
        cwd: "/",
        timestampMs: i * 1000,
        intent: { kind: "focus" },
        silent: false,
        protocolUrl: null,
        source: "browser-broadcast",
      },
      12
    );
  }
  assert.equal(list.length, 12);
  assert.equal(list[0]?.sequence, 16);
  assert.equal(list[11]?.sequence, 5);
});
