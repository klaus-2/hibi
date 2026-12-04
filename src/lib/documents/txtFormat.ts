import type {
  DocumentSegment,
  ParsedDocument,
  SegmentKind,
  TxtBlockMeta,
  TxtDocumentMeta,
} from "@/types/documents";

function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function detectLineEnding(input: string): "\r\n" | "\n" {
  const crlf = (input.match(/\r\n/g) ?? []).length;
  const lf = (input.match(/(?<!\r)\n/g) ?? []).length;
  return crlf > lf ? "\r\n" : "\n";
}

interface LinePrefixSplit {
  prefix: string;
  body: string;
  kind: SegmentKind;
}

function splitStructuralPrefix(line: string): LinePrefixSplit {
  const headingMatch = /^(\s{0,3}#{1,6}\s+)(.+)$/.exec(line);
  if (headingMatch) {
    return { prefix: headingMatch[1], body: headingMatch[2], kind: "heading" };
  }
  const bulletMatch = /^(\s*(?:[-*+•]|\d+[.)])\s+)(.+)$/.exec(line);
  if (bulletMatch) {
    return { prefix: bulletMatch[1], body: bulletMatch[2], kind: "list_item" };
  }
  const quoteMatch = /^(\s*>\s+)(.+)$/.exec(line);
  if (quoteMatch) {
    return { prefix: quoteMatch[1], body: quoteMatch[2], kind: "note" };
  }
  const indentMatch = /^([ \t]+)(.+)$/.exec(line);
  if (indentMatch) {
    return { prefix: indentMatch[1], body: indentMatch[2], kind: "paragraph" };
  }
  return { prefix: "", body: line, kind: "paragraph" };
}

export function parseTxtDocument(
  fileName: string,
  fileSize: number,
  rawText: string
): ParsedDocument {
  const clean = stripBom(rawText);
  const lineEnding = detectLineEnding(clean);
  const normalized = clean.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  const blocks: TxtBlockMeta[] = [];
  const segments: DocumentSegment[] = [];
  const warnings: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Preserve fenced code blocks verbatim without sending code to translator
    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [line];
      i++;
      while (i < lines.length) {
        codeLines.push(lines[i]);
        if (/^\s*```/.test(lines[i])) {
          i++;
          break;
        }
        i++;
      }
      const trailingNl = i < lines.length ? "\n" : "";
      blocks.push({
        segmentId: null,
        leadingPrefix: "",
        rawText: codeLines.join("\n"),
        separatorAfter: trailingNl,
        isCodeFence: true,
      });
      continue;
    }

    // Preserve blank lines exactly
    if (!line.trim()) {
      const blankLines: string[] = [];
      while (i < lines.length && !lines[i].trim()) {
        blankLines.push(lines[i]);
        i++;
      }
      blocks.push({
        segmentId: null,
        leadingPrefix: "",
        rawText: blankLines.join("\n"),
        separatorAfter: i < lines.length ? "\n" : "",
        isCodeFence: false,
      });
      continue;
    }

    // Single-line heading or list item keeps its own segment for structure fidelity
    const splitFirst = splitStructuralPrefix(line);
    if (splitFirst.kind === "heading" || splitFirst.kind === "list_item") {
      const segIdx = segments.length;
      const segId = `txt-${segIdx + 1}`;
      segments.push({
        id: segId,
        index: segIdx,
        sourceText: splitFirst.body,
        translatedText: "",
        status: "pending",
        edited: false,
        error: null,
        contextLabel:
          splitFirst.kind === "heading"
            ? `Heading · Line ${i + 1}`
            : `List · Line ${i + 1}`,
        kind: splitFirst.kind,
      });
      i++;
      blocks.push({
        segmentId: segId,
        leadingPrefix: splitFirst.prefix,
        rawText: line,
        separatorAfter: i < lines.length ? "\n" : "",
        isCodeFence: false,
      });
      continue;
    }

    // Group contiguous prose paragraph lines until a blank line, heading, list, or code fence
    const startLineNum = i + 1;
    const paraLines: string[] = [splitFirst.body];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim() || /^\s*```/.test(next)) break;
      const nextSplit = splitStructuralPrefix(next);
      if (nextSplit.kind === "heading" || nextSplit.kind === "list_item") break;
      paraLines.push(next.trim());
      i++;
    }

    const joined = paraLines.join(" ").replace(/\s+/g, " ").trim();
    const segIdx = segments.length;
    const segId = `txt-${segIdx + 1}`;
    segments.push({
      id: segId,
      index: segIdx,
      sourceText: joined,
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel: `Paragraph ${segIdx + 1} · Line ${startLineNum}`,
      kind: splitFirst.kind,
    });
    blocks.push({
      segmentId: segId,
      leadingPrefix: splitFirst.prefix,
      rawText: paraLines.join("\n"),
      separatorAfter: i < lines.length ? "\n" : "",
      isCodeFence: false,
    });
  }

  if (segments.length === 0) {
    warnings.push("No translatable paragraphs found in this text file.");
  }

  const txtMeta: TxtDocumentMeta = {
    lineEnding,
    blocks,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize,
    format: "txt",
    segments,
    warnings,
    txtMeta,
  };
}

export function serializeTxtDocument(doc: ParsedDocument, bilingual: boolean): string {
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));
  const meta = doc.txtMeta;
  const eol = meta?.lineEnding ?? "\n";

  if (!meta) {
    return doc.segments
      .map((seg) => {
        const tr = seg.translatedText.trim() || seg.sourceText;
        if (bilingual && seg.translatedText.trim() && tr !== seg.sourceText.trim()) {
          return `${seg.sourceText}\n${tr}`;
        }
        return tr;
      })
      .join("\n\n")
      .replace(/\n/g, eol);
  }

  const out: string[] = [];
  for (const block of meta.blocks) {
    if (!block.segmentId) {
      out.push(block.rawText + block.separatorAfter);
      continue;
    }
    const seg = segMap.get(block.segmentId);
    if (!seg) {
      out.push(block.rawText + block.separatorAfter);
      continue;
    }
    const tr = seg.translatedText.trim() || seg.sourceText;
    if (bilingual && seg.translatedText.trim() && tr !== seg.sourceText.trim()) {
      out.push(
        `${block.leadingPrefix}${seg.sourceText}\n${block.leadingPrefix}${tr}${block.separatorAfter}`
      );
    } else {
      out.push(`${block.leadingPrefix}${tr}${block.separatorAfter}`);
    }
  }

  return out.join("").replace(/\r?\n/g, eol);
}
