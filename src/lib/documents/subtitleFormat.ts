import type {
  DocumentSegment,
  ParsedDocument,
  SubtitleBlockMeta,
  SubtitleDocumentMeta,
} from "@/types/documents";

const SRT_TIMING_RE =
  /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})(.*)$/;

const VTT_TIMING_RE =
  /^(?:(\d{1,2}):)?(\d{2}):(\d{2})\.(\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})\.(\d{3})(.*)$/;

function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function detectLineEnding(input: string): "\r\n" | "\n" {
  const crlf = (input.match(/\r\n/g) ?? []).length;
  const lf = (input.match(/(?<!\r)\n/g) ?? []).length;
  return crlf > lf ? "\r\n" : "\n";
}

function toMs(h: string | undefined, m: string, s: string, ms: string): number {
  const hours = h ? Number.parseInt(h, 10) : 0;
  const mins = Number.parseInt(m, 10);
  const secs = Number.parseInt(s, 10);
  const millis = Number.parseInt(ms, 10);
  return ((hours * 60 + mins) * 60 + secs) * 1000 + millis;
}

export function stripSubtitleTags(text: string): string {
  return text
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function calculateSubtitleCps(text: string, startMs: number, endMs: number): number {
  const durationSec = Math.max(0.25, (endMs - startMs) / 1000);
  const visibleChars = stripSubtitleTags(text).length;
  return Math.round((visibleChars / durationSec) * 10) / 10;
}

export function formatShortTiming(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const remMs = Math.max(0, Math.floor(ms % 1000));
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  const mmm = String(remMs).padStart(3, "0");
  return h > 0 ? `${String(h).padStart(2, "0")}:${mm}:${ss}.${mmm}` : `${mm}:${ss}.${mmm}`;
}

export function parseSubtitleDocument(
  fileName: string,
  fileSize: number,
  rawText: string,
  format: "srt" | "vtt"
): ParsedDocument {
  const clean = stripBom(rawText);
  const lineEnding = detectLineEnding(clean);
  const normalized = clean.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawBlocks = normalized.split(/\n{2,}/);

  const segments: DocumentSegment[] = [];
  const blocks: SubtitleBlockMeta[] = [];
  const warnings: string[] = [];
  let headerText = format === "vtt" ? "WEBVTT" : "";

  for (let bIdx = 0; bIdx < rawBlocks.length; bIdx++) {
    const rawBlock = rawBlocks[bIdx];
    const trimmed = rawBlock.trim();
    if (!trimmed) continue;

    const lines = rawBlock.split("\n");
    const firstLine = lines[0]?.trim() ?? "";

    // WebVTT header / STYLE / REGION / NOTE passthrough
    if (format === "vtt") {
      if (bIdx === 0 && /^WEBVTT(?:\s|$|-)/i.test(firstLine)) {
        headerText = rawBlock;
        blocks.push({ kind: "header", rawBlock });
        continue;
      }
      if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(firstLine)) {
        blocks.push({ kind: "passthrough", rawBlock });
        continue;
      }
    }

    // Locate timing line (usually line 0 or line 1 after cue ID/index)
    let timingLineIdx = -1;
    let timingMatch: RegExpExecArray | null = null;
    const timingRe = format === "srt" ? SRT_TIMING_RE : VTT_TIMING_RE;

    for (let i = 0; i < Math.min(lines.length, 3); i++) {
      const m = timingRe.exec(lines[i].trim());
      if (m) {
        timingLineIdx = i;
        timingMatch = m;
        break;
      }
    }

    if (timingLineIdx < 0 || !timingMatch) {
      blocks.push({ kind: "passthrough", rawBlock });
      continue;
    }

    const cueIdentifier = lines.slice(0, timingLineIdx).join("\n").trim();
    const timingLine = lines[timingLineIdx].trim();
    const payloadLines = lines.slice(timingLineIdx + 1);
    const cueText = payloadLines.join("\n").trim();

    const startMs = toMs(timingMatch[1], timingMatch[2], timingMatch[3], timingMatch[4]);
    const endMs = toMs(timingMatch[5], timingMatch[6], timingMatch[7], timingMatch[8]);
    const settings = (timingMatch[9] ?? "").trim();

    if (!cueText) {
      blocks.push({ kind: "passthrough", rawBlock });
      continue;
    }

    const segIndex = segments.length;
    const segmentId = `${format}-cue-${segIndex + 1}`;
    const cpsSource = calculateSubtitleCps(cueText, startMs, endMs);

    const namedCuePrefix =
      cueIdentifier && cueIdentifier !== String(segIndex + 1) ? `${cueIdentifier} · ` : "";

    segments.push({
      id: segmentId,
      index: segIndex,
      sourceText: cueText,
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel: `${namedCuePrefix}${formatShortTiming(startMs)} → ${formatShortTiming(endMs)}`,
      kind: "subtitle",
      subtitleMeta: {
        cueId: cueIdentifier || String(segIndex + 1),
        startMs,
        endMs,
        rawTiming: timingLine,
        settings,
        cpsSource,
      },
    });

    blocks.push({
      kind: "cue",
      rawBlock,
      segmentId,
      cueIdentifier,
      timingLine,
    });
  }

  if (segments.length === 0) {
    warnings.push(
      format === "srt"
        ? "No valid subtitle cues found in this SRT file (check the HH:MM:SS,mmm --> HH:MM:SS,mmm format)."
        : "No valid subtitle cues found in this WebVTT file."
    );
  }

  const subtitleMeta: SubtitleDocumentMeta = {
    format,
    lineEnding,
    headerText,
    blocks,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize,
    format,
    segments,
    warnings,
    subtitleMeta,
  };
}

export function serializeSubtitleDocument(
  doc: ParsedDocument,
  bilingual: boolean,
  bilingualOrder: "translation-first" | "source-first" = "translation-first"
): string {
  const meta = doc.subtitleMeta;
  const eol = meta?.lineEnding ?? "\n";
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));

  const formatBilingualBody = (sourceText: string, translatedText: string): string => {
    const trimmedTr = translatedText.trim();
    if (!trimmedTr) return sourceText;
    if (!bilingual || trimmedTr === sourceText.trim()) return trimmedTr;
    return bilingualOrder === "source-first"
      ? `${sourceText}\n${trimmedTr}`
      : `${trimmedTr}\n${sourceText}`;
  };

  if (!meta) {
    return doc.segments
      .map((s, idx) => {
        const timing = s.subtitleMeta?.rawTiming ?? "00:00:00,000 --> 00:00:02,000";
        const body = formatBilingualBody(s.sourceText, s.translatedText);
        return `${idx + 1}\n${timing}\n${body}`;
      })
      .join("\n\n")
      .replace(/\n/g, eol);
  }

  const renderedBlocks: string[] = [];
  let hasVttHeader = false;

  for (const block of meta.blocks) {
    if (block.kind === "header") {
      hasVttHeader = true;
      renderedBlocks.push(block.rawBlock);
      continue;
    }
    if (block.kind === "passthrough" || !block.segmentId) {
      renderedBlocks.push(block.rawBlock);
      continue;
    }

    const seg = segMap.get(block.segmentId);
    if (!seg) {
      renderedBlocks.push(block.rawBlock);
      continue;
    }

    const outText = formatBilingualBody(seg.sourceText, seg.translatedText);

    const parts: string[] = [];
    if (block.cueIdentifier) {
      parts.push(block.cueIdentifier);
    }
    const effectiveTiming = seg.subtitleMeta?.rawTiming || block.timingLine;
    if (effectiveTiming) {
      parts.push(effectiveTiming);
    }
    parts.push(outText);
    renderedBlocks.push(parts.join("\n"));
  }

  if (meta.format === "vtt" && !hasVttHeader) {
    renderedBlocks.unshift(meta.headerText || "WEBVTT");
  }

  return `${renderedBlocks.join("\n\n").replace(/\n/g, eol)}${eol}`;
}
