import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildLinuxEspeakArgs,
  buildMacOsSayArgs,
  formatNativeOcrProviderLabel,
  isSafeEnchantTag,
  isSafeTesseractLang,
  isSafeVoiceIdentifier,
  mapOcrCodeToAppleVisionLangs,
  mapOcrCodeToTesseractLang,
  normalizeHostPlatform,
  parseEnchantLsmodDicts,
  parseIspellPipeOutput,
  parseMacOsSpellcheckJson,
  parseMacOsVisionJsonToStructuredOcr,
  parseTesseractListLangs,
  parseTesseractTsvToStructuredOcr,
  sanitizeMacOsSayText,
} from "./crossPlatform";
import { tokenizeForSpellcheck } from "@/lib/spellcheck";

describe("crossPlatform — platform normalization & security sanitizers", () => {
  it("normalizes OS platform identifiers cleanly", () => {
    assert.equal(normalizeHostPlatform("win32"), "windows");
    assert.equal(normalizeHostPlatform("darwin"), "macos");
    assert.equal(normalizeHostPlatform("linux"), "linux");
    assert.equal(normalizeHostPlatform("unknown-os"), "unknown");
    assert.equal(formatNativeOcrProviderLabel("macos"), "Local (macOS Vision / WASM)");
    assert.equal(formatNativeOcrProviderLabel("linux"), "Local (Tesseract / WASM)");
    assert.equal(formatNativeOcrProviderLabel("windows"), "Local (WinRT / WASM)");
  });

  it("rejects flag injection, path traversal, and embedded speech commands", () => {
    assert.equal(isSafeTesseractLang("por+eng"), true);
    assert.equal(isSafeTesseractLang("chi_sim"), true);
    assert.equal(isSafeTesseractLang("--psm"), false);
    assert.equal(isSafeTesseractLang("../etc/passwd"), false);
    assert.equal(isSafeTesseractLang("eng;rm -rf /"), false);

    assert.equal(isSafeEnchantTag("pt_BR"), true);
    assert.equal(isSafeEnchantTag("en-US"), true);
    assert.equal(isSafeEnchantTag("-d"), false);
    assert.equal(isSafeEnchantTag("en/../../bad"), false);

    assert.equal(isSafeVoiceIdentifier("Samantha"), true);
    assert.equal(isSafeVoiceIdentifier("roa/pt-BR"), true);
    assert.equal(isSafeVoiceIdentifier("-o /tmp/pwn"), false);
    assert.equal(isSafeVoiceIdentifier("Alex [[inpt PHON]]"), false);

    assert.equal(
      sanitizeMacOsSayText("Hello [[slnc 5000]] world"),
      "Hello [ [slnc 5000] ] world"
    );
  });
});

describe("crossPlatform — Linux Tesseract OCR mapping & TSV parsing", () => {
  it("maps Hibi OCR codes to Tesseract language packs and respects installed list", () => {
    assert.equal(mapOcrCodeToTesseractLang("chs"), "chi_sim");
    assert.equal(mapOcrCodeToTesseractLang("cht"), "chi_tra");
    assert.equal(mapOcrCodeToTesseractLang("por"), "por");
    assert.equal(mapOcrCodeToTesseractLang("ger"), "deu");
    assert.equal(mapOcrCodeToTesseractLang("por", ["eng", "por", "osd"]), "por");
    assert.equal(mapOcrCodeToTesseractLang("jpn", ["eng", "osd"]), "eng");
    assert.equal(mapOcrCodeToTesseractLang("--evil"), "eng");
  });

  it("parses `tesseract --list-langs` output cleanly", () => {
    const stdout = [
      "List of available languages in \"/usr/share/tesseract-ocr/5/tessdata/\" (3):",
      "eng",
      "osd",
      "por",
      "chi_sim",
    ].join("\n");
    assert.deepEqual(parseTesseractListLangs(stdout), ["eng", "osd", "por", "chi_sim"]);
  });

  it("parses multi-line Tesseract TSV into normalized real bboxes with confidence", () => {
    const tsv = [
      "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
      "1\t1\t0\t0\t0\t0\t0\t0\t1000\t500\t-1\t",
      "4\t1\t1\t1\t1\t0\t100\t50\t320\t30\t-1\t",
      "5\t1\t1\t1\t1\t1\t100\t50\t150\t30\t96.5\tHello",
      "5\t1\t1\t1\t1\t2\t260\t50\t160\t30\t92.5\tLinux",
      "5\t1\t1\t1\t2\t1\t100\t120\t200\t40\t88.0\tTesseract",
    ].join("\n");

    const result = parseTesseractTsvToStructuredOcr(tsv, {
      languageCode: "eng",
      imageWidth: 1000,
      imageHeight: 500,
      elapsedMs: 44,
    });

    assert.equal(result.engineKind, "linux-tesseract");
    assert.equal(result.geometrySource, "real");
    assert.equal(result.text, "Hello Linux\nTesseract");
    assert.equal(result.lines.length, 2);

    const l0 = result.lines[0];
    assert.equal(l0.text, "Hello Linux");
    assert.equal(l0.bbox.x, 0.1);
    assert.equal(l0.bbox.y, 0.1);
    assert.equal(l0.bbox.w, 0.32);
    assert.equal(l0.bbox.h, 0.06);
    assert.equal(l0.confidence, 0.945);
    assert.equal(l0.words.length, 2);
    assert.equal(l0.textStart, 0);
    assert.equal(l0.textEnd, 11);

    const l1 = result.lines[1];
    assert.equal(l1.text, "Tesseract");
    assert.equal(l1.textStart, 12);
    assert.equal(l1.textEnd, 21);
    assert.equal(l1.bbox.y, 0.24);
  });
});

describe("crossPlatform — macOS Vision OCR mapping & coordinate conversion", () => {
  it("maps OCR codes to Apple Vision BCP-47 priority lists", () => {
    assert.deepEqual(mapOcrCodeToAppleVisionLangs("auto"), []);
    assert.deepEqual(mapOcrCodeToAppleVisionLangs("por"), ["pt-BR", "pt-PT", "en-US"]);
    assert.deepEqual(mapOcrCodeToAppleVisionLangs("chs"), ["zh-Hans", "en-US"]);
    assert.deepEqual(mapOcrCodeToAppleVisionLangs("jpn"), ["ja-JP", "en-US"]);
  });

  it("flips Apple Vision bottom-left origin boxes to top-left web coordinates", () => {
    const visionJson = JSON.stringify({
      width: 1200,
      height: 800,
      coordinateOrigin: "bottom-left",
      lines: [
        {
          text: "Bonjour macOS",
          x: 0.1,
          y: 0.8, // 0.8 from bottom, height 0.05 => top = 1 - 0.8 - 0.05 = 0.15
          w: 0.4,
          h: 0.05,
          confidence: 0.98,
          words: [
            { text: "Bonjour", x: 0.1, y: 0.8, w: 0.18, h: 0.05, confidence: 0.99 },
            { text: "macOS", x: 0.3, y: 0.8, w: 0.2, h: 0.05, confidence: 0.97 },
          ],
        },
      ],
    });

    const result = parseMacOsVisionJsonToStructuredOcr(visionJson, {
      languageCode: "fre",
      imageWidth: 1200,
      imageHeight: 800,
      elapsedMs: 31,
    });

    assert.equal(result.engineKind, "macos-vision");
    assert.equal(result.geometrySource, "real");
    assert.equal(result.text, "Bonjour macOS");
    assert.equal(result.lines.length, 1);
    assert.equal(result.lines[0].bbox.x, 0.1);
    assert.equal(result.lines[0].bbox.y, 0.15);
    assert.equal(result.lines[0].bbox.w, 0.4);
    assert.equal(result.lines[0].bbox.h, 0.05);
    assert.equal(result.lines[0].confidence, 0.98);
    assert.equal(result.lines[0].words.length, 2);
    assert.equal(result.lines[0].words[0].bbox.y, 0.15);
  });
});

describe("crossPlatform — Enchant & macOS NSSpellChecker parsers", () => {
  it("parses `enchant-lsmod-2 -list-dicts` lines with deduplication", () => {
    const out = [
      "en_US (hunspell)",
      "pt_BR (nuspell)",
      "en-US (aspell)",
      "fr_FR (hunspell)",
      "--invalid (bad)",
    ].join("\n");
    const parsed = parseEnchantLsmodDicts(out);
    assert.deepEqual(parsed, [
      { tag: "en_US", provider: "hunspell" },
      { tag: "fr_FR", provider: "hunspell" },
      { tag: "pt_BR", provider: "nuspell" },
    ]);
  });

  it("parses `enchant-2 -a` / `hunspell -a` ispell pipe responses back to UTF-16 spans", () => {
    const text = "Hello wrld, recieve now";
    const tokens = tokenizeForSpellcheck(text);
    const pipeOut = [
      "@(#) International Ispell Version 3.1.20 (but really Enchant 2.6.9)",
      "*",
      "& wrld 3 1: world, weld, wild",
      "& recieve 2 1: receive, relieve",
      "*",
    ].join("\n");

    const matches = parseIspellPipeOutput(pipeOut, tokens);
    assert.equal(matches.length, 2);
    assert.equal(matches[0].word, "wrld");
    assert.equal(text.slice(matches[0].start, matches[0].end), "wrld");
    assert.deepEqual(matches[0].suggestions, ["world", "weld", "wild"]);
    assert.equal(matches[1].word, "recieve");
    assert.equal(text.slice(matches[1].start, matches[1].end), "recieve");
    assert.deepEqual(matches[1].suggestions, ["receive", "relieve"]);
  });

  it("parses macOS NSSpellChecker JSON and rejects out-of-bounds spans", () => {
    const text = "Teh quick fox";
    const raw = JSON.stringify({
      matches: [
        { start: 0, end: 3, suggestions: ["The", "Ten"] },
        { start: 99, end: 105, suggestions: ["invalid"] },
      ],
    });
    const matches = parseMacOsSpellcheckJson(raw, text);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].word, "Teh");
    assert.deepEqual(matches[0].suggestions, ["The", "Ten"]);
  });
});

describe("crossPlatform — macOS say & Linux espeak-ng argument builders", () => {
  it("builds safe macOS say arguments with rate, pitch, volume, and WAV synthesis", () => {
    const args = buildMacOsSayArgs({
      text: "Hello [[slnc 9999]] world",
      voiceName: "Samantha",
      rate: 1.25,
      pitch: 1.2,
      volume: 0.75,
      outputWavPath: "/tmp/hibi-tts.wav",
    });
    assert.deepEqual(args.slice(0, 7), [
      "-v",
      "Samantha",
      "-r",
      "225",
      "-o",
      "/tmp/hibi-tts.wav",
      "--data-format=LEI16@22050",
    ]);
    assert.equal(args[7], "--");
    assert.ok(args[8].startsWith("[[pbas 60]] [[volm 0.75]] "));
    assert.ok(args[8].includes("[ [slnc 9999] ]"));
  });

  it("builds safe Linux espeak-ng arguments with voice, rate, pitch, amplitude, and stdout WAV", () => {
    const args = buildLinuxEspeakArgs({
      text: "Olá mundo",
      voiceId: "espeak:roa/pt-BR",
      rate: 1.1,
      pitch: 1.2,
      volume: 0.8,
      stdoutWav: true,
    });
    assert.deepEqual(args, [
      "-v",
      "roa/pt-BR",
      "-s",
      "193",
      "-p",
      "60",
      "-a",
      "160",
      "--stdout",
      "--",
      "Olá mundo",
    ]);
  });
});
