import type {
  AssDialogueLocator,
  AssDocumentMeta,
  DocumentSegment,
  ParsedDocument,
} from "@/types/documents";
import {
  calculateSubtitleCps,
  formatShortTiming,
} from "@/lib/documents/subtitleFormat";

const ASS_TIME_RE = /^(\d+):([0-5]\d):([0-5]\d)\.(\d{1,3})$/;

const DEFAULT_ASS_FIELDS = [
  "Layer",
  "Start",
  "End",
  "Style",
  "Name",
  "MarginL",
  "MarginR",
  "MarginV",
  "Effect",
  "Text",
];

function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function detectLineEnding(input: string): "\r\n" | "\n" {
  const crlf = (input.match(/\r\n/g) ?? []).length;
  const lf = (input.match(/(?<!\r)\n/g) ?? []).length;
  return crlf > lf ? "\r\n" : "\n";
}

export function parseAssTimecode(raw: string): number | null {
  const m = ASS_TIME_RE.exec(raw.trim());
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  const sec = Number.parseInt(m[3], 10);
  const fracRaw = m[4];
  // ASS uses centiseconds (2 digits, e.g., .50 = 500ms); also tolerate 1 or 3 digits
  const ms =
    fracRaw.length === 1
      ? Number.parseInt(fracRaw, 10) * 100
      : fracRaw.length === 2
        ? Number.parseInt(fracRaw, 10) * 10
        : Number.parseInt(fracRaw.slice(0, 3), 10);
  return ((h * 3600 + min * 60 + sec) * 1000) + ms;
}

export function formatAssTimecode(ms: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const totalCs = Math.floor(safe / 10);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${h}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/**
 * Splits an ASS `Dialogue:` payload into exactly `fieldCount` columns so commas
 * inside the trailing `Text` column are preserved verbatim.
 */
function splitAssDialogueFields(payload: string, fieldCount: number): string[] {
  const cols: string[] = [];
  let cursor = 0;
  for (let i = 0; i < fieldCount - 1; i++) {
    const commaIdx = payload.indexOf(",", cursor);
    if (commaIdx < 0) {
      cols.push(payload.slice(cursor));
      cursor = payload.length;
      break;
    }
    cols.push(payload.slice(cursor, commaIdx));
    cursor = commaIdx + 1;
  }
  cols.push(payload.slice(cursor));
  return cols;
}

function stripAssTagsForVisibility(text: string): string {
  return text
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/\\[Nnh]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseAssDocument(
  fileName: string,
  fileSize: number,
  rawText: string,
  format: "ass" | "ssa"
): ParsedDocument {
  const clean = stripBom(rawText);
  const lineEnding = detectLineEnding(clean);
  const normalized = clean.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  let inEvents = false;
  let formatFields = [...DEFAULT_ASS_FIELDS];
  let startFieldIndex = 1;
  let endFieldIndex = 2;
  let styleFieldIndex = 3;
  let nameFieldIndex = 4;
  let textFieldIndex = 9;

  const segments: DocumentSegment[] = [];
  const locators: AssDialogueLocator[] = [];
  const warnings: string[] = [];

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    const trimmed = line.trim();

    if (/^\[[^\]]+\]$/.test(trimmed)) {
      inEvents = /^\[events\]$/i.test(trimmed);
      continue;
    }

    if (!inEvents) continue;

    if (/^Format\s*:/i.test(trimmed)) {
      const rawFields = trimmed
        .replace(/^Format\s*:/i, "")
        .split(",")
        .map((f) => f.trim())
        .filter(Boolean);
      if (rawFields.length >= 2) {
        formatFields = rawFields;
        const findIdx = (name: string, fallback: number) => {
          const i = rawFields.findIndex((f) => f.toLowerCase() === name);
          return i >= 0 ? i : fallback;
        };
        startFieldIndex = findIdx("start", 1);
        endFieldIndex = findIdx("end", 2);
        styleFieldIndex = findIdx("style", 3);
        nameFieldIndex = findIdx("name", 4);
        textFieldIndex = findIdx("text", rawFields.length - 1);
      }
      continue;
    }

    // Preserve Comment: lines untouched; extract Dialogue: lines
    const dlgMatch = /^Dialogue\s*:\s?(.*)$/i.exec(line);
    if (!dlgMatch) continue;

    const cols = splitAssDialogueFields(dlgMatch[1], formatFields.length);
    if (cols.length <= textFieldIndex) continue;

    const textPayload = cols[textFieldIndex] ?? "";
    if (!stripAssTagsForVisibility(textPayload)) {
      // Pure vector drawing {\p1}... or blank spacer line -> preserve verbatim
      continue;
    }
    if (/\{\\[^}]*\\p[1-9]/.test(textPayload)) {
      // ASS vector shape drawing command -> skip translation
      continue;
    }

    const startRaw = (cols[startFieldIndex] ?? "0:00:00.00").trim();
    const endRaw = (cols[endFieldIndex] ?? "0:00:02.00").trim();
    const startMs = parseAssTimecode(startRaw) ?? 0;
    const endMs = parseAssTimecode(endRaw) ?? startMs + 2000;
    const styleName = (cols[styleFieldIndex] ?? "Default").trim();
    const speakerName = (cols[nameFieldIndex] ?? "").trim();

    const segIdx = segments.length;
    const segmentId = `${format}-dlg-${segIdx + 1}`;
    const visibleForCps = textPayload.replace(/\\N/g, "\n").replace(/\\n/g, " ");
    const cpsSource = calculateSubtitleCps(visibleForCps, startMs, endMs);

    const stylePrefix = [styleName !== "Default" ? styleName : "", speakerName]
      .filter(Boolean)
      .join(" · ");
    const contextLabel = `${stylePrefix ? `${stylePrefix} · ` : ""}${formatShortTiming(startMs)} → ${formatShortTiming(endMs)}`;

    segments.push({
      id: segmentId,
      index: segIdx,
      sourceText: textPayload,
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel,
      kind: "subtitle",
      subtitleMeta: {
        cueId: speakerName || styleName || String(segIdx + 1),
        startMs,
        endMs,
        rawTiming: `${startRaw} --> ${endRaw}`,
        settings: styleName,
        cpsSource,
      },
    });

    locators.push({
      segmentId,
      lineIndex,
      prefixColumns: cols.slice(0, textFieldIndex),
      startFieldIndex,
      endFieldIndex,
      styleName,
      speakerName,
    });
  }

  if (segments.length === 0) {
    warnings.push("No translatable Dialogue lines found in the [Events] section of this ASS/SSA script.");
  }

  const assMeta: AssDocumentMeta = {
    format,
    lineEnding,
    lines,
    formatFields,
    startFieldIndex,
    endFieldIndex,
    styleFieldIndex,
    nameFieldIndex,
    textFieldIndex,
    locators,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize,
    format,
    segments,
    warnings,
    assMeta,
  };
}

export function serializeAssDocument(
  doc: ParsedDocument,
  bilingual: boolean,
  bilingualOrder: "translation-first" | "source-first" = "translation-first"
): string {
  const meta = doc.assMeta;
  const eol = meta?.lineEnding ?? "\n";
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));

  const formatDialogueText = (sourceText: string, translatedText: string): string => {
    const cleanTr = translatedText.trim().replace(/\r?\n/g, "\\N");
    if (!cleanTr) return sourceText;
    if (!bilingual || cleanTr === sourceText.trim()) return cleanTr;
    const cleanSrc = sourceText.trim().replace(/\r?\n/g, "\\N");
    // Strip positioning overrides from the secondary line so both lines render together cleanly
    const secondarySrc = cleanSrc.replace(/\{\\(?:pos|move|an|a|org)\([^)]*\)[^}]*\}/g, "");
    const secondaryTr = cleanTr.replace(/\{\\(?:pos|move|an|a|org)\([^)]*\)[^}]*\}/g, "");
    return bilingualOrder === "source-first"
      ? `${cleanSrc}\\N{\\fs18\\alpha&H28&}${secondaryTr}`
      : `${cleanTr}\\N{\\fs18\\alpha&H28&}${secondarySrc}`;
  };

  if (!meta) {
    const header = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "PlayResX: 1920",
      "PlayResY: 1080",
      "",
      "[V4+ Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
      "Style: Default,Arial,54,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2,1,2,30,30,28,1",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ];
    const events = doc.segments.map((seg, idx) => {
      const start = formatAssTimecode(seg.subtitleMeta?.startMs ?? idx * 2500);
      const end = formatAssTimecode(seg.subtitleMeta?.endMs ?? (idx * 2500 + 2000));
      const body = formatDialogueText(seg.sourceText, seg.translatedText);
      return `Dialogue: 0,${start},${end},Default,,0,0,0,,${body}`;
    });
    return `${[...header, ...events].join(eol)}${eol}`;
  }

  const outLines = [...meta.lines];
  for (const loc of meta.locators) {
    const seg = segMap.get(loc.segmentId);
    if (!seg) continue;

    const cols = [...loc.prefixColumns];
    if (seg.subtitleMeta) {
      cols[loc.startFieldIndex] = formatAssTimecode(seg.subtitleMeta.startMs);
      cols[loc.endFieldIndex] = formatAssTimecode(seg.subtitleMeta.endMs);
    }

    const body = formatDialogueText(seg.sourceText, seg.translatedText);
    outLines[loc.lineIndex] = `Dialogue: ${cols.join(",")},${body}`;
  }

  return outLines.join(eol);
}

export function createSampleAss(): { fileName: string; bytes: Uint8Array } {
  const ass = [
    "[Script Info]",
    "; Script generated by Hibi Subtitle Studio",
    "Title: Episode 04 - Starlight Rail",
    "ScriptType: v4.00+",
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,Plus Jakarta Sans,58,&H00FFFFFF,&H000000FF,&H00141418,&H64000000,0,0,0,0,100,100,0,0,1,2.5,1,2,40,40,36,1",
    "Style: Sign,Plus Jakarta Sans,48,&H00F4E2B8,&H000000FF,&H00141418,&H64000000,-1,0,0,0,100,100,0,0,1,2,0,8,40,40,28,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    "Comment: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,Translator note: keep station name intact",
    "Dialogue: 0,0:00:01.20,0:00:04.80,Sign,Title,0,0,0,,{\\an8\\fad(250,250)}Episode 4: The Midnight Observatory",
    "Dialogue: 0,0:00:05.10,0:00:08.90,Default,Haru,0,0,0,,Wait for me at the north platform!\\N{\\i1}The express train leaves in two minutes.{\\i0}",
    "Dialogue: 0,0:00:09.40,0:00:13.20,Default,Sora,0,0,0,,{\\pos(960,960)}I already bought our tickets—don't forget your telescope.",
    "Dialogue: 0,0:00:13.80,0:00:17.00,Default,Haru,0,0,0,,Thank you, Sora. I knew I could count on you.",
    "",
  ].join("\n");
  return {
    fileName: "anime_ep04_demo.ass",
    bytes: new TextEncoder().encode(ass),
  };
}
