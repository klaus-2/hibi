import test from "node:test";
import assert from "node:assert/strict";
import { parseSubtitleDocument, serializeSubtitleDocument } from "./subtitleFormat";
import {
  auditSubtitleCue,
  formatSubtitleTimecode,
  parseSubtitleTimecode,
  shiftAllSubtitleTimings,
  summarizeSubtitleDeck,
  updateSubtitleCueSource,
  updateSubtitleCueTiming,
} from "./subtitleEditorEngine";

const SAMPLE_SRT = `1
00:00:01,000 --> 00:00:03,500
Welcome back to the observatory.

2
00:00:04,000 --> 00:00:06,000
Every signal is verified before launch.
`;

test("subtitleEditorEngine — parses/formats SRT & VTT timecodes and audits CPS/line limits", () => {
  assert.equal(formatSubtitleTimecode(3_723_456, "srt"), "01:02:03,456");
  assert.equal(formatSubtitleTimecode(3_723_456, "vtt"), "01:02:03.456");
  assert.equal(parseSubtitleTimecode("00:01:05,250"), 65_250);
  assert.equal(parseSubtitleTimecode("01:05.500"), 65_500);
  assert.equal(parseSubtitleTimecode("invalid"), null);

  const fastAudit = auditSubtitleCue(
    "This is a very long translated subtitle line that definitely exceeds forty-two characters in a single line.",
    0,
    2000
  );
  assert.ok(fastAudit.issues.includes("high-cps"));
  assert.ok(fastAudit.issues.includes("line-too-long"));

  const cleanAudit = auditSubtitleCue("Bem-vindo ao observatório.", 0, 3000);
  assert.deepEqual(cleanAudit.issues, []);
});

test("subtitleEditorEngine — updates cue timings, edits source/translation, shifts deck, and preserves changes on export", () => {
  const parsed = parseSubtitleDocument("demo.srt", SAMPLE_SRT.length, SAMPLE_SRT, "srt");
  const seg0 = parsed.segments[0];
  assert.ok(seg0);

  let edited = updateSubtitleCueTiming(parsed, seg0.id, 1500, 4200);
  edited = updateSubtitleCueSource(edited, seg0.id, "Welcome back to Hibi Observatory.");
  edited = {
    ...edited,
    segments: edited.segments.map((s) =>
      s.id === seg0.id ? { ...s, translatedText: "Bem-vindo ao Observatório Hibi.", status: "done", edited: true } : s
    ),
  };

  const shifted = shiftAllSubtitleTimings(edited, 500);
  assert.equal(shifted.segments[0].subtitleMeta?.startMs, 2000);
  assert.equal(shifted.segments[0].subtitleMeta?.endMs, 4700);
  assert.equal(shifted.segments[1].subtitleMeta?.startMs, 4500);

  const summary = summarizeSubtitleDeck(shifted.segments);
  assert.equal(summary.totalCues, 2);
  assert.equal(summary.editedCues, 1);

  const exportedTranslationFirst = serializeSubtitleDocument(shifted, true, "translation-first");
  assert.ok(exportedTranslationFirst.includes("00:00:02,000 --> 00:00:04,700"));
  assert.ok(
    exportedTranslationFirst.includes(
      "Bem-vindo ao Observatório Hibi.\nWelcome back to Hibi Observatory."
    )
  );

  const exportedSourceFirst = serializeSubtitleDocument(shifted, true, "source-first");
  assert.ok(
    exportedSourceFirst.includes(
      "Welcome back to Hibi Observatory.\nBem-vindo ao Observatório Hibi."
    )
  );
});

test("subtitleEditorEngine — supports 3-digit hours and converts SRT <-> VTT timecodes + headers cleanly on export", async () => {
  const { exportTranslatedDocument } = await import("./documentService");
  assert.equal(parseSubtitleTimecode("100:00:01.250"), 360_001_250);

  const srtDoc = parseSubtitleDocument("movie.srt", SAMPLE_SRT.length, SAMPLE_SRT, "srt");
  const asVtt = await exportTranslatedDocument(srtDoc, "vtt", false, "pt");
  const vttText = new TextDecoder().decode(asVtt.bytes);
  assert.ok(vttText.startsWith("WEBVTT"));
  assert.ok(vttText.includes("00:00:01.000 --> 00:00:03.500"));
  assert.equal(vttText.includes("00:00:01,000"), false);

  const vttDoc = parseSubtitleDocument("movie.vtt", vttText.length, vttText, "vtt");
  const backToSrt = await exportTranslatedDocument(vttDoc, "srt", false, "pt");
  const srtText = new TextDecoder().decode(backToSrt.bytes);
  assert.equal(srtText.startsWith("WEBVTT"), false);
  assert.ok(srtText.includes("00:00:01,000 --> 00:00:03,500"));
});
