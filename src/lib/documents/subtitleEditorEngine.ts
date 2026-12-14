import {
  calculateSubtitleCps,
  formatShortTiming,
  stripSubtitleTags,
} from "@/lib/documents/subtitleFormat";
import type { DocumentSegment, ParsedDocument } from "@/types/documents";

export type SubtitleBilingualOrder = "translation-first" | "source-first";

export type SubtitleCueIssueKind =
  | "timing-invalid"
  | "high-cps"
  | "too-many-lines"
  | "line-too-long";

export interface SubtitleCueAudit {
  durationMs: number;
  cps: number;
  lineCount: number;
  maxLineChars: number;
  issues: SubtitleCueIssueKind[];
}

export interface SubtitleDeckSummary {
  totalCues: number;
  editedCues: number;
  totalDurationMs: number;
  highCpsCount: number;
  overlongLineCount: number;
  timingErrorCount: number;
  cuesWithIssues: number;
}

export const SUBTITLE_MAX_CPS = 22;
export const SUBTITLE_MAX_LINE_CHARS = 42;
export const SUBTITLE_MAX_LINES = 2;

export function formatSubtitleTimecode(ms: number, format: "srt" | "vtt"): string {
  const safe = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const hours = Math.floor(safe / 3_600_000);
  const minutes = Math.floor((safe % 3_600_000) / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  const sep = format === "srt" ? "," : ".";
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(
    seconds
  ).padStart(2, "0")}${sep}${String(millis).padStart(3, "0")}`;
}

export function parseSubtitleTimecode(raw: string): number | null {
  const trimmed = raw.trim();
  const full = /^(\d{1,3}):([0-5]\d):([0-5]\d)[,.](\d{1,3})$/.exec(trimmed);
  if (full) {
    const h = Number.parseInt(full[1], 10);
    const m = Number.parseInt(full[2], 10);
    const s = Number.parseInt(full[3], 10);
    const ms = Number.parseInt(full[4].padEnd(3, "0"), 10);
    return ((h * 60 + m) * 60 + s) * 1000 + ms;
  }
  const short = /^([0-5]\d):([0-5]\d)[,.](\d{1,3})$/.exec(trimmed);
  if (short) {
    const m = Number.parseInt(short[1], 10);
    const s = Number.parseInt(short[2], 10);
    const ms = Number.parseInt(short[3].padEnd(3, "0"), 10);
    return (m * 60 + s) * 1000 + ms;
  }
  return null;
}

export function buildRawTimingLine(
  startMs: number,
  endMs: number,
  format: "srt" | "vtt",
  settings = ""
): string {
  const startStr = formatSubtitleTimecode(startMs, format);
  const endStr = formatSubtitleTimecode(endMs, format);
  const suffix = settings.trim() ? ` ${settings.trim()}` : "";
  return `${startStr} --> ${endStr}${suffix}`;
}

export function auditSubtitleCue(
  text: string,
  startMs: number,
  endMs: number
): SubtitleCueAudit {
  const durationMs = endMs - startMs;
  const issues: SubtitleCueIssueKind[] = [];
  if (durationMs <= 0) {
    issues.push("timing-invalid");
  }

  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => stripSubtitleTags(line))
    .filter((line) => line.length > 0);

  const lineCount = lines.length;
  const maxLineChars = lines.reduce((max, line) => Math.max(max, line.length), 0);
  const cps = text.trim() ? calculateSubtitleCps(text, startMs, Math.max(startMs + 250, endMs)) : 0;

  if (text.trim() && cps > SUBTITLE_MAX_CPS) {
    issues.push("high-cps");
  }
  if (lineCount > SUBTITLE_MAX_LINES) {
    issues.push("too-many-lines");
  }
  if (maxLineChars > SUBTITLE_MAX_LINE_CHARS) {
    issues.push("line-too-long");
  }

  return {
    durationMs: Math.max(0, durationMs),
    cps,
    lineCount,
    maxLineChars,
    issues,
  };
}

export function summarizeSubtitleDeck(segments: readonly DocumentSegment[]): SubtitleDeckSummary {
  let editedCues = 0;
  let totalDurationMs = 0;
  let highCpsCount = 0;
  let overlongLineCount = 0;
  let timingErrorCount = 0;
  let cuesWithIssues = 0;

  for (const seg of segments) {
    if (!seg.subtitleMeta) continue;
    if (seg.edited) editedCues += 1;
    totalDurationMs = Math.max(totalDurationMs, seg.subtitleMeta.endMs);

    const activeText = seg.translatedText.trim() ? seg.translatedText : seg.sourceText;
    const audit = auditSubtitleCue(activeText, seg.subtitleMeta.startMs, seg.subtitleMeta.endMs);
    if (audit.issues.length > 0) cuesWithIssues += 1;
    if (audit.issues.includes("high-cps")) highCpsCount += 1;
    if (audit.issues.includes("line-too-long") || audit.issues.includes("too-many-lines")) {
      overlongLineCount += 1;
    }
    if (audit.issues.includes("timing-invalid")) timingErrorCount += 1;
  }

  return {
    totalCues: segments.filter((s) => Boolean(s.subtitleMeta)).length,
    editedCues,
    totalDurationMs,
    highCpsCount,
    overlongLineCount,
    timingErrorCount,
    cuesWithIssues,
  };
}

export function updateSubtitleCueTiming(
  doc: ParsedDocument,
  segmentId: string,
  nextStartMs: number,
  nextEndMs: number
): ParsedDocument {
  const isAss = doc.format === "ass" || doc.format === "ssa";
  if (doc.format !== "srt" && doc.format !== "vtt" && !isAss) return doc;
  const timingFmt: "srt" | "vtt" = doc.format === "vtt" ? "vtt" : "srt";
  const safeStart = Math.max(0, Math.round(nextStartMs));
  const safeEnd = Math.max(safeStart + 100, Math.round(nextEndMs));

  let updatedTimingLine = "";
  const nextSegments = doc.segments.map((seg) => {
    if (seg.id !== segmentId || !seg.subtitleMeta) return seg;
    updatedTimingLine = buildRawTimingLine(
      safeStart,
      safeEnd,
      timingFmt,
      seg.subtitleMeta.settings
    );
    const namedPrefix =
      seg.subtitleMeta.cueId && seg.subtitleMeta.cueId !== String(seg.index + 1)
        ? `${seg.subtitleMeta.cueId} · `
        : "";
    return {
      ...seg,
      edited: true,
      contextLabel: `${namedPrefix}${formatShortTiming(safeStart)} → ${formatShortTiming(safeEnd)}`,
      subtitleMeta: {
        ...seg.subtitleMeta,
        startMs: safeStart,
        endMs: safeEnd,
        rawTiming: updatedTimingLine,
        cpsSource: calculateSubtitleCps(seg.sourceText, safeStart, safeEnd),
      },
    };
  });

  if (!doc.subtitleMeta || !updatedTimingLine) {
    return { ...doc, segments: nextSegments };
  }

  return {
    ...doc,
    segments: nextSegments,
    subtitleMeta: {
      ...doc.subtitleMeta,
      blocks: doc.subtitleMeta.blocks.map((block) =>
        block.segmentId === segmentId ? { ...block, timingLine: updatedTimingLine } : block
      ),
    },
  };
}

export function updateSubtitleCueSource(
  doc: ParsedDocument,
  segmentId: string,
  nextSourceText: string
): ParsedDocument {
  return {
    ...doc,
    segments: doc.segments.map((seg) => {
      if (seg.id !== segmentId) return seg;
      return {
        ...seg,
        sourceText: nextSourceText,
        edited: true,
        subtitleMeta: seg.subtitleMeta
          ? {
              ...seg.subtitleMeta,
              cpsSource: calculateSubtitleCps(
                nextSourceText,
                seg.subtitleMeta.startMs,
                seg.subtitleMeta.endMs
              ),
            }
          : undefined,
      };
    }),
  };
}

export function shiftAllSubtitleTimings(doc: ParsedDocument, deltaMs: number): ParsedDocument {
  const isAss = doc.format === "ass" || doc.format === "ssa";
  if (
    (doc.format !== "srt" && doc.format !== "vtt" && !isAss) ||
    !Number.isFinite(deltaMs) ||
    deltaMs === 0
  ) {
    return doc;
  }
  const timingFmt: "srt" | "vtt" = doc.format === "vtt" ? "vtt" : "srt";
  const timingBySeg = new Map<string, string>();

  const nextSegments = doc.segments.map((seg) => {
    if (!seg.subtitleMeta) return seg;
    const duration = Math.max(100, seg.subtitleMeta.endMs - seg.subtitleMeta.startMs);
    const nextStart = Math.max(0, Math.round(seg.subtitleMeta.startMs + deltaMs));
    const nextEnd = nextStart + duration;
    const rawTiming = buildRawTimingLine(nextStart, nextEnd, timingFmt, seg.subtitleMeta.settings);
    timingBySeg.set(seg.id, rawTiming);
    const namedPrefix =
      seg.subtitleMeta.cueId && seg.subtitleMeta.cueId !== String(seg.index + 1)
        ? `${seg.subtitleMeta.cueId} · `
        : "";
    return {
      ...seg,
      contextLabel: `${namedPrefix}${formatShortTiming(nextStart)} → ${formatShortTiming(nextEnd)}`,
      subtitleMeta: {
        ...seg.subtitleMeta,
        startMs: nextStart,
        endMs: nextEnd,
        rawTiming,
      },
    };
  });

  return {
    ...doc,
    segments: nextSegments,
    subtitleMeta: doc.subtitleMeta
      ? {
          ...doc.subtitleMeta,
          blocks: doc.subtitleMeta.blocks.map((block) => {
            const nextTiming = block.segmentId ? timingBySeg.get(block.segmentId) : undefined;
            return nextTiming ? { ...block, timingLine: nextTiming } : block;
          }),
        }
      : undefined,
  };
}
