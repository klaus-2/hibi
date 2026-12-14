import type {
  DocumentSegment,
  MarkdownAstNodeMeta,
  MarkdownDocumentMeta,
  ParsedDocument,
} from "@/types/documents";

function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function detectLineEnding(input: string): "\r\n" | "\n" {
  const crlf = (input.match(/\r\n/g) ?? []).length;
  const lf = (input.match(/(?<!\r)\n/g) ?? []).length;
  return crlf > lf ? "\r\n" : "\n";
}

const HEADING_RE = /^(\s{0,3}#{1,6}[ \t]+)(.+?)([ \t]+#+[ \t]*)?$/;
const LIST_ITEM_RE = /^(\s*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)(.+)$/;
const BLOCKQUOTE_RE = /^(\s*(?:>[ \t]?)+)(.+)$/;
const FENCE_OPEN_RE = /^(\s{0,3})(`{3,}|~{3,})/;
const THEMATIC_BREAK_RE = /^\s{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const REF_DEF_RE = /^\s{0,3}\[[^\]]+\]:\s+\S+/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const HTML_COMMENT_OPEN_RE = /^\s*<!--/;
const HTML_BLOCK_RE = /^\s*<\/?(?:div|section|article|header|footer|nav|aside|details|summary|table|thead|tbody|tr|td|th|pre|script|style|iframe|svg|figure|figcaption|hr|br)\b/i;

function isTableRowLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes("|")) return false;
  // Avoid false positives on single pipes in prose unless bordered or multi-column
  const pipes = (trimmed.match(/(?<!\\)\|/g) ?? []).length;
  return pipes >= 2 || (trimmed.startsWith("|") && pipes >= 1);
}

function splitMarkdownTableRow(line: string): {
  cells: string[];
  hasLeadingPipe: boolean;
  hasTrailingPipe: boolean;
} {
  let working = line.trim();
  const hasLeadingPipe = working.startsWith("|");
  const hasTrailingPipe = working.endsWith("|") && !working.endsWith("\\|");
  if (hasLeadingPipe) working = working.slice(1);
  if (hasTrailingPipe) working = working.slice(0, -1);

  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < working.length; i++) {
    const ch = working[i];
    if (ch === "\\" && i + 1 < working.length && working[i + 1] === "|") {
      cur += "\\|";
      i++;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur);
  return { cells, hasLeadingPipe, hasTrailingPipe };
}

function isOnlyCodeOrEmpty(text: string): boolean {
  const stripped = text.replace(/`[^`]*`/g, "").trim();
  return stripped.length === 0;
}

/**
 * Full block-level Markdown AST parser that strictly isolates and preserves verbatim:
 * - YAML (`---`) and TOML (`+++`) frontmatter
 * - Fenced code blocks (```` ``` ```` / `~~~`) & indented code blocks
 * - Display math blocks (`$$...$$`)
 * - HTML comments & block HTML tags
 * - Reference link definitions & horizontal rules
 * While extracting headings, paragraphs, list items, blockquotes, and GFM table cells cleanly.
 */
export function parseMarkdownDocument(
  fileName: string,
  fileSize: number,
  rawText: string
): ParsedDocument {
  const clean = stripBom(rawText);
  const lineEnding = detectLineEnding(clean);
  const normalized = clean.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  const nodes: MarkdownAstNodeMeta[] = [];
  const segments: DocumentSegment[] = [];
  const warnings: string[] = [];

  let i = 0;
  let headingCounter = 0;
  let tableCounter = 0;

  const pushSegment = (
    sourceText: string,
    kind: DocumentSegment["kind"],
    contextLabel: string
  ): string => {
    const idx = segments.length;
    const id = `md-seg-${idx + 1}`;
    segments.push({
      id,
      index: idx,
      sourceText,
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel,
      kind,
    });
    return id;
  };

  // 0. YAML (---) or TOML (+++) Frontmatter at start of document
  if (lines.length >= 2 && (lines[0].trim() === "---" || lines[0].trim() === "+++")) {
    const delim = lines[0].trim();
    let endIdx = -1;
    for (let j = 1; j < lines.length; j++) {
      if (lines[j].trim() === delim || (delim === "---" && lines[j].trim() === "...")) {
        endIdx = j;
        break;
      }
    }
    if (endIdx > 0) {
      nodes.push({
        kind: "passthrough",
        raw: lines.slice(0, endIdx + 1).join("\n"),
      });
      i = endIdx + 1;
    }
  }

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. Blank lines
    if (!trimmed) {
      nodes.push({ kind: "passthrough", raw: line });
      i++;
      continue;
    }

    // 2. Fenced code block (``` or ~~~)
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const fenceChar = fenceMatch[2][0];
      const fenceLen = fenceMatch[2].length;
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar === "`" ? "`" : "~"}{${fenceLen},}\\s*$`);
      const blockLines = [line];
      i++;
      while (i < lines.length) {
        blockLines.push(lines[i]);
        if (closeRe.test(lines[i])) {
          i++;
          break;
        }
        i++;
      }
      nodes.push({ kind: "passthrough", raw: blockLines.join("\n") });
      continue;
    }

    // 3. Display math block ($$ ... $$)
    if (trimmed.startsWith("$$")) {
      const blockLines = [line];
      if (trimmed.length > 2 && trimmed.endsWith("$$")) {
        i++;
      } else {
        i++;
        while (i < lines.length) {
          blockLines.push(lines[i]);
          if (lines[i].trim().endsWith("$$")) {
            i++;
            break;
          }
          i++;
        }
      }
      nodes.push({ kind: "passthrough", raw: blockLines.join("\n") });
      continue;
    }

    // 4. HTML comment block (<!-- ... -->)
    if (HTML_COMMENT_OPEN_RE.test(line)) {
      const blockLines = [line];
      if (!line.includes("-->")) {
        i++;
        while (i < lines.length) {
          blockLines.push(lines[i]);
          if (lines[i].includes("-->")) {
            i++;
            break;
          }
          i++;
        }
      } else {
        i++;
      }
      nodes.push({ kind: "passthrough", raw: blockLines.join("\n") });
      continue;
    }

    // 5. Thematic break, reference definition, or block HTML tag
    if (THEMATIC_BREAK_RE.test(line) || REF_DEF_RE.test(line) || HTML_BLOCK_RE.test(line)) {
      nodes.push({ kind: "passthrough", raw: line });
      i++;
      continue;
    }

    // 6. Indented code block (4 spaces or tab at start of line, preceded by blank/start)
    const prevWasBlankOrStart =
      nodes.length === 0 || nodes[nodes.length - 1].raw.trim() === "";
    if (prevWasBlankOrStart && (/^(?: {4}|\t)/.test(line))) {
      const blockLines = [line];
      i++;
      while (i < lines.length && (/^(?: {4}|\t)/.test(lines[i]) || lines[i].trim() === "")) {
        blockLines.push(lines[i]);
        i++;
      }
      nodes.push({ kind: "passthrough", raw: blockLines.join("\n") });
      continue;
    }

    // 7. ATX Heading
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      headingCounter++;
      const prefix = headingMatch[1];
      const body = headingMatch[2].trim();
      const suffix = headingMatch[3] ?? "";
      const level = prefix.trim().length;
      if (isOnlyCodeOrEmpty(body)) {
        nodes.push({ kind: "passthrough", raw: line });
      } else {
        const segId = pushSegment(body, "heading", `H${level} · #${headingCounter}`);
        nodes.push({ kind: "heading", raw: line, prefix, suffix, segmentId: segId });
      }
      i++;
      continue;
    }

    // 8. GFM Table (header row + separator row + body rows)
    if (isTableRowLine(line) && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      tableCounter++;
      const processTableRow = (rowLine: string, rowLabel: string) => {
        const { cells, hasLeadingPipe, hasTrailingPipe } = splitMarkdownTableRow(rowLine);
        const cellMetas = cells.map((rawCell, cIdx) => {
          const text = rawCell.trim();
          if (!text || isOnlyCodeOrEmpty(text)) {
            return { segmentId: null, rawCell };
          }
          const segId = pushSegment(
            text,
            "table_cell",
            `Table ${tableCounter} · ${rowLabel} C${cIdx + 1}`
          );
          return { segmentId: segId, rawCell };
        });
        nodes.push({
          kind: "table_row",
          raw: rowLine,
          tableCells: cellMetas,
          tableHasLeadingPipe: hasLeadingPipe,
          tableHasTrailingPipe: hasTrailingPipe,
        });
      };

      processTableRow(lines[i], "H");
      nodes.push({ kind: "passthrough", raw: lines[i + 1] });
      i += 2;
      let rowNum = 1;
      while (i < lines.length && isTableRowLine(lines[i])) {
        processTableRow(lines[i], `R${rowNum}`);
        rowNum++;
        i++;
      }
      continue;
    }

    // 9. List item
    const listMatch = LIST_ITEM_RE.exec(line);
    if (listMatch) {
      const prefix = listMatch[1];
      const body = listMatch[2].trim();
      if (isOnlyCodeOrEmpty(body)) {
        nodes.push({ kind: "passthrough", raw: line });
      } else {
        const segId = pushSegment(body, "list_item", `List · L${i + 1}`);
        nodes.push({ kind: "list_item", raw: line, prefix, segmentId: segId });
      }
      i++;
      continue;
    }

    // 10. Blockquote
    const quoteMatch = BLOCKQUOTE_RE.exec(line);
    if (quoteMatch) {
      const prefix = quoteMatch[1];
      const body = quoteMatch[2].trim();
      if (!body || isOnlyCodeOrEmpty(body)) {
        nodes.push({ kind: "passthrough", raw: line });
      } else {
        const segId = pushSegment(body, "note", `Quote · L${i + 1}`);
        nodes.push({ kind: "blockquote", raw: line, prefix, segmentId: segId });
      }
      i++;
      continue;
    }

    // 11. Paragraph (collect contiguous wrapped prose lines)
    const startLineNum = i + 1;
    const paraLines = [trimmed];
    const rawParaLines = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        FENCE_OPEN_RE.test(next) ||
        HEADING_RE.test(next) ||
        LIST_ITEM_RE.test(next) ||
        BLOCKQUOTE_RE.test(next) ||
        THEMATIC_BREAK_RE.test(next) ||
        REF_DEF_RE.test(next) ||
        HTML_BLOCK_RE.test(next) ||
        HTML_COMMENT_OPEN_RE.test(next) ||
        nextTrim.startsWith("$$") ||
        (isTableRowLine(next) && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(nextTrim);
      rawParaLines.push(next);
      i++;
    }

    const joined = paraLines.join(" ").trim();
    const rawPara = rawParaLines.join("\n");
    if (isOnlyCodeOrEmpty(joined)) {
      nodes.push({ kind: "passthrough", raw: rawPara });
    } else {
      const segId = pushSegment(joined, "paragraph", `Paragraph · L${startLineNum}`);
      nodes.push({ kind: "paragraph", raw: rawPara, segmentId: segId });
    }
  }

  if (segments.length === 0) {
    warnings.push("No translatable prose blocks found in this Markdown file.");
  }

  const markdownMeta: MarkdownDocumentMeta = {
    lineEnding,
    nodes,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize,
    format: "md",
    segments,
    warnings,
    markdownMeta,
  };
}

export function serializeMarkdownDocument(
  doc: ParsedDocument,
  bilingual: boolean
): string {
  const meta = doc.markdownMeta;
  const eol = meta?.lineEnding ?? "\n";
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));

  if (!meta) {
    return doc.segments
      .map((s) => {
        const tr = s.translatedText.trim() || s.sourceText;
        if (bilingual && s.translatedText.trim() && s.translatedText.trim() !== s.sourceText.trim()) {
          return `${tr}\n\n> ${s.sourceText}`;
        }
        return tr;
      })
      .join("\n\n")
      .replace(/\n/g, eol);
  }

  const outLines: string[] = [];

  for (const node of meta.nodes) {
    if (node.kind === "passthrough") {
      outLines.push(node.raw);
      continue;
    }

    if (node.kind === "table_row" && node.tableCells) {
      const renderedCells = node.tableCells.map((cell) => {
        if (!cell.segmentId) return cell.rawCell;
        const seg = segMap.get(cell.segmentId);
        if (!seg) return cell.rawCell;
        const tr = seg.translatedText.trim();
        if (!tr) return cell.rawCell;
        const safeTr = tr.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
        if (bilingual && tr !== seg.sourceText.trim()) {
          const safeSrc = seg.sourceText.trim().replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
          return ` ${safeTr} <br> *${safeSrc}* `;
        }
        return ` ${safeTr} `;
      });
      const lead = node.tableHasLeadingPipe ? "|" : "";
      const trail = node.tableHasTrailingPipe ? "|" : "";
      outLines.push(`${lead}${renderedCells.join("|")}${trail}`);
      continue;
    }

    const seg = node.segmentId ? segMap.get(node.segmentId) : undefined;
    if (!seg) {
      outLines.push(node.raw);
      continue;
    }

    const tr = seg.translatedText.trim();
    if (!tr) {
      outLines.push(node.raw);
      continue;
    }

    const prefix = node.prefix ?? "";
    const suffix = node.suffix ?? "";
    const mainLine = `${prefix}${tr}${suffix}`;

    if (bilingual && tr !== seg.sourceText.trim()) {
      if (node.kind === "paragraph") {
        outLines.push(`${mainLine}\n> *${seg.sourceText}*`);
      } else if (node.kind === "heading") {
        outLines.push(`${mainLine}\n*${seg.sourceText}*`);
      } else {
        outLines.push(`${mainLine} — *${seg.sourceText}*`);
      }
    } else {
      outLines.push(mainLine);
    }
  }

  return outLines.join("\n").replace(/\n/g, eol);
}

export function createSampleMarkdown(): { fileName: string; bytes: Uint8Array } {
  const md = [
    "---",
    "title: Hibi Release Guide",
    "slug: hibi-release-guide",
    "version: 2.4.0",
    "tags: [i18n, markdown, ast]",
    "---",
    "",
    "# Hibi Markdown AST Pipeline",
    "",
    "Our AST parser preserves YAML frontmatter, `inlineCode()`, and [documentation links](https://hibi.dev/docs) without breaking syntax.",
    "",
    "> Translating documentation safely means code blocks stay untouched while prose reads naturally.",
    "",
    "## Key Guarantees",
    "",
    "- Skips YAML/TOML frontmatter and fenced code blocks automatically.",
    "- Protects inline code spans like `runDocumentTranslation()` and link destinations.",
    "- Translates GitHub Flavored Markdown tables cell by cell.",
    "",
    "| Feature | Status | Notes |",
    "| --- | --- | --- |",
    "| Frontmatter Guard | Active | Keeps metadata keys untouched |",
    "| Code Fence Guard | Active | Preserves TypeScript & Bash snippets |",
    "",
    "```ts",
    "// Untouched code block: never sent to translation",
    "export function keepVerbatim(input: string): string {",
    "  return input.trim();",
    "}",
    "```",
    "",
    "Ready to publish multilingual docs directly from your repository.",
    "",
  ].join("\n");
  return {
    fileName: "release_guide_demo.md",
    bytes: new TextEncoder().encode(md),
  };
}
