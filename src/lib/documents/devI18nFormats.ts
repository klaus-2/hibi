import type {
  DocumentSegment,
  JsonLeafLocator,
  LineValueLocator,
  ParsedDocument,
  PoEntryBlock,
  StructuredI18nMeta,
} from "@/types/documents";

function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function detectLineEnding(input: string): "\r\n" | "\n" {
  const crlf = (input.match(/\r\n/g) ?? []).length;
  const lf = (input.match(/(?<!\r)\n/g) ?? []).length;
  return crlf > lf ? "\r\n" : "\n";
}

function detectJsonIndent(raw: string): string {
  const m = /\n([ \t]+)"/.exec(raw);
  return m?.[1] ?? "  ";
}

/* -------------------------------------------------------------------------- */
/*  1. JSON (.json)                                                           */
/* -------------------------------------------------------------------------- */

function formatJsonPath(path: readonly (string | number)[]): string {
  return path
    .map((part, idx) =>
      typeof part === "number" ? `[${part}]` : idx === 0 ? part : `.${part}`
    )
    .join("");
}

export function parseJsonI18nDocument(
  fileName: string,
  fileSize: number,
  rawText: string
): ParsedDocument {
  const clean = stripBom(rawText);
  const lineEnding = detectLineEnding(clean);
  const indent = detectJsonIndent(clean);

  let root: unknown;
  try {
    root = JSON.parse(clean);
  } catch (err) {
    throw new Error(
      `Invalid JSON file: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const segments: DocumentSegment[] = [];
  const jsonLocators: JsonLeafLocator[] = [];
  const warnings: string[] = [];

  const walk = (node: unknown, path: (string | number)[]) => {
    if (typeof node === "string") {
      if (!node.trim()) return;
      const idx = segments.length;
      const id = `json-seg-${idx + 1}`;
      segments.push({
        id,
        index: idx,
        sourceText: node,
        translatedText: "",
        status: "pending",
        edited: false,
        error: null,
        contextLabel: formatJsonPath(path) || `root[${idx}]`,
        kind: "key_value",
      });
      jsonLocators.push({ segmentId: id, path: [...path] });
      return;
    }

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], [...path, i]);
      }
      return;
    }

    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        // Skip JSON schema / comment metadata keys starting with $
        if (k === "$schema") continue;
        walk(v, [...path, k]);
      }
    }
  };

  walk(root, []);

  if (segments.length === 0) {
    warnings.push("No translatable string values found in this JSON file.");
  }

  const structuredMeta: StructuredI18nMeta = {
    format: "json",
    lineEnding,
    jsonRoot: root,
    jsonIndent: indent,
    jsonLocators,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize,
    format: "json",
    segments,
    warnings,
    structuredMeta,
  };
}

function setAtJsonPath(root: unknown, path: readonly (string | number)[], value: string): unknown {
  if (path.length === 0) return value;
  let cur: unknown = root;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i];
    if (Array.isArray(cur) && typeof key === "number") {
      cur = cur[key];
    } else if (cur && typeof cur === "object" && typeof key === "string") {
      cur = (cur as Record<string, unknown>)[key];
    } else {
      return root;
    }
  }
  const last = path[path.length - 1];
  if (Array.isArray(cur) && typeof last === "number") {
    cur[last] = value;
  } else if (cur && typeof cur === "object" && typeof last === "string") {
    (cur as Record<string, unknown>)[last] = value;
  }
  return root;
}

function serializeJsonI18n(doc: ParsedDocument, bilingual: boolean): string {
  const meta = doc.structuredMeta;
  const eol = meta?.lineEnding ?? "\n";
  const indent = meta?.jsonIndent ?? "  ";
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));

  if (!meta || meta.jsonRoot === undefined || !meta.jsonLocators) {
    const obj: Record<string, string> = {};
    for (const seg of doc.segments) {
      const tr = seg.translatedText.trim() || seg.sourceText;
      obj[seg.contextLabel || seg.id] =
        bilingual && seg.translatedText.trim() && seg.translatedText.trim() !== seg.sourceText.trim()
          ? `${tr} (${seg.sourceText})`
          : tr;
    }
    return `${JSON.stringify(obj, null, indent).replace(/\n/g, eol)}${eol}`;
  }

  let cloned: unknown = JSON.parse(JSON.stringify(meta.jsonRoot));
  for (const loc of meta.jsonLocators) {
    const seg = segMap.get(loc.segmentId);
    if (!seg) continue;
    const tr = seg.translatedText.trim();
    if (!tr) continue;
    const finalVal =
      bilingual && tr !== seg.sourceText.trim() ? `${tr} / ${seg.sourceText}` : tr;
    cloned = setAtJsonPath(cloned, loc.path, finalVal);
  }

  return `${JSON.stringify(cloned, null, indent).replace(/\n/g, eol)}${eol}`;
}

/* -------------------------------------------------------------------------- */
/*  2. GNU Gettext PO (.po)                                                   */
/* -------------------------------------------------------------------------- */

function unescapePoString(quoted: string): string {
  const trimmed = quoted.trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) return trimmed;
  const inner = trimmed.slice(1, -1);
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < inner.length) {
      const next = inner[i + 1];
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === '"') out += '"';
      else if (next === "\\") out += "\\";
      else out += next;
      i++;
    } else {
      out += ch;
    }
  }
  return out;
}

function formatPoString(keyword: string, value: string): string[] {
  const escapePart = (s: string) =>
    s
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\t/g, "\\t")
      .replace(/\r/g, "\\r");

  if (!value.includes("\n")) {
    return [`${keyword} "${escapePart(value)}"`];
  }
  const lines = value.split("\n");
  const out = [`${keyword} ""`];
  for (let i = 0; i < lines.length; i++) {
    const isLast = i === lines.length - 1;
    const linePart = escapePart(lines[i]);
    if (isLast && linePart === "") break;
    out.push(`"${linePart}${isLast ? "" : "\\n"}"`);
  }
  return out;
}

export function parsePoDocument(
  fileName: string,
  fileSize: number,
  rawText: string
): ParsedDocument {
  const clean = stripBom(rawText);
  const lineEnding = detectLineEnding(clean);
  const normalized = clean.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawChunks = normalized.split(/\n{2,}/);

  const segments: DocumentSegment[] = [];
  const poBlocks: PoEntryBlock[] = [];
  const warnings: string[] = [];

  for (const chunk of rawChunks) {
    const lines = chunk.split("\n");
    const hasMsgid = lines.some((l) => /^msgid\s+"/.test(l.trim()));
    if (!hasMsgid) {
      poBlocks.push({ kind: "raw", rawLines: lines });
      continue;
    }

    let msgctxt = "";
    let msgid = "";
    let msgidPlural = "";
    const msgstrMap = new Map<string, { value: string; startLine: number; endLine: number }>();

    type FieldKind = "msgctxt" | "msgid" | "msgid_plural" | string | null;
    let activeField: FieldKind = null;

    for (let idx = 0; idx < lines.length; idx++) {
      const trimmed = lines[idx].trim();
      if (!trimmed || trimmed.startsWith("#")) {
        activeField = null;
        continue;
      }

      const mCtx = /^msgctxt\s+(".*")$/.exec(trimmed);
      if (mCtx) {
        activeField = "msgctxt";
        msgctxt = unescapePoString(mCtx[1]);
        continue;
      }

      const mId = /^msgid\s+(".*")$/.exec(trimmed);
      if (mId) {
        activeField = "msgid";
        msgid = unescapePoString(mId[1]);
        continue;
      }

      const mPlural = /^msgid_plural\s+(".*")$/.exec(trimmed);
      if (mPlural) {
        activeField = "msgid_plural";
        msgidPlural = unescapePoString(mPlural[1]);
        continue;
      }

      const mStr = /^(msgstr(?:\[\d+\])?)\s+(".*")$/.exec(trimmed);
      if (mStr) {
        const kw = mStr[1];
        activeField = kw;
        msgstrMap.set(kw, {
          value: unescapePoString(mStr[2]),
          startLine: idx,
          endLine: idx,
        });
        continue;
      }

      if (/^".*"$/.test(trimmed) && activeField) {
        const piece = unescapePoString(trimmed);
        if (activeField === "msgctxt") msgctxt += piece;
        else if (activeField === "msgid") msgid += piece;
        else if (activeField === "msgid_plural") msgidPlural += piece;
        else {
          const entry = msgstrMap.get(activeField);
          if (entry) {
            entry.value += piece;
            entry.endLine = idx;
          }
        }
      }
    }

    // Header entry (`msgid ""`) must be preserved verbatim
    if (!msgid.trim()) {
      poBlocks.push({ kind: "raw", rawLines: lines });
      continue;
    }

    const primaryStr = msgstrMap.get("msgstr") ?? msgstrMap.get("msgstr[0]");
    if (!primaryStr) {
      poBlocks.push({ kind: "raw", rawLines: lines });
      continue;
    }

    const kw = msgstrMap.has("msgstr") ? "msgstr" : "msgstr[0]";
    const segIdx = segments.length;
    const segmentId = `po-seg-${segIdx + 1}`;
    const existingTranslation = primaryStr.value;

    const refComment = lines.find((l) => l.trim().startsWith("#:"))?.replace(/^#:\s*/, "").trim();
    const contextLabel = [msgctxt ? `[${msgctxt}]` : "", refComment || `Entry #${segIdx + 1}`]
      .filter(Boolean)
      .join(" · ");

    segments.push({
      id: segmentId,
      index: segIdx,
      sourceText: msgid,
      translatedText: existingTranslation,
      status: existingTranslation.trim() ? "done" : "pending",
      edited: false,
      error: null,
      contextLabel,
      kind: "key_value",
    });

    poBlocks.push({
      kind: "entry",
      rawLines: lines,
      segmentId,
      msgctxt: msgctxt || undefined,
      msgid,
      msgidPlural: msgidPlural || undefined,
      msgstrKeyword: kw,
      prefixLines: lines.slice(0, primaryStr.startLine),
      trailingLines: lines.slice(primaryStr.endLine + 1),
    });
  }

  if (segments.length === 0) {
    warnings.push("No translatable msgid entries found in this Gettext PO file.");
  }

  const structuredMeta: StructuredI18nMeta = {
    format: "po",
    lineEnding,
    poBlocks,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize,
    format: "po",
    segments,
    warnings,
    structuredMeta,
  };
}

function serializePoDocument(doc: ParsedDocument, bilingual: boolean): string {
  const meta = doc.structuredMeta;
  const eol = meta?.lineEnding ?? "\n";
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));

  if (!meta?.poBlocks) {
    return doc.segments
      .map((s) => {
        const tr = s.translatedText.trim();
        const outVal =
          bilingual && tr && tr !== s.sourceText.trim() ? `${tr} (${s.sourceText})` : tr;
        return [
          ...formatPoString("msgid", s.sourceText),
          ...formatPoString("msgstr", outVal),
        ].join(eol);
      })
      .join(`${eol}${eol}`);
  }

  const renderedChunks = meta.poBlocks.map((block) => {
    if (block.kind === "raw" || !block.segmentId) {
      return block.rawLines.join(eol);
    }
    const seg = segMap.get(block.segmentId);
    if (!seg) return block.rawLines.join(eol);

    const tr = seg.translatedText.trim();
    const finalVal =
      bilingual && tr && tr !== seg.sourceText.trim() ? `${tr} / ${seg.sourceText}` : tr;
    const kw = block.msgstrKeyword ?? "msgstr";
    const lines = [
      ...(block.prefixLines ?? []),
      ...formatPoString(kw, finalVal),
      ...(block.trailingLines ?? []),
    ];
    return lines.join(eol);
  });

  return `${renderedChunks.join(`${eol}${eol}`)}${eol}`;
}

/* -------------------------------------------------------------------------- */
/*  3. YAML (.yaml / .yml)                                                    */
/* -------------------------------------------------------------------------- */

const YAML_KV_RE = /^([ \t]*(?:-\s+)?)([A-Za-z0-9_.\-/"]+)\s*:\s*(.*)$/;
const YAML_PRIMITIVE_RE = /^(?:true|false|yes|no|on|off|null|~|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|0x[0-9a-fA-F]+|\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}.*)?)$/i;

function splitInlineComment(raw: string): { value: string; comment: string } {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && inDouble) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]))) {
      return {
        value: raw.slice(0, i).trimEnd(),
        comment: raw.slice(i - (i > 0 && raw[i - 1] === " " ? 1 : 0)),
      };
    }
  }
  return { value: raw.trimEnd(), comment: "" };
}

function unescapeDoubleQuoted(raw: string): string {
  try {
    return JSON.parse(raw) as string;
  } catch {
    return raw.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
}

function escapeYamlValue(
  value: string,
  style: LineValueLocator["quoteStyle"],
  blockIndent = "  "
): string {
  if (style === "block-literal" || style === "block-folded") {
    const marker = style === "block-literal" ? "|" : ">";
    const body = value
      .split("\n")
      .map((l) => `${blockIndent}${l}`)
      .join("\n");
    return `${marker}\n${body}`;
  }
  if (style === "single") {
    return `'${value.replace(/'/g, "''")}'`;
  }
  if (style === "double") {
    return JSON.stringify(value);
  }
  // Bare string: quote if it contains YAML special syntax
  if (
    /[:#[\]{}&*!|>'"%@`\n]/.test(value) ||
    YAML_PRIMITIVE_RE.test(value.trim()) ||
    /^\s|\s$/.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

export function parseYamlDocument(
  fileName: string,
  fileSize: number,
  rawText: string
): ParsedDocument {
  const clean = stripBom(rawText);
  const lineEnding = detectLineEnding(clean);
  const normalized = clean.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  const segments: DocumentSegment[] = [];
  const locators: LineValueLocator[] = [];
  const warnings: string[] = [];

  const indentStack: { indent: number; key: string }[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed === "---" || trimmed === "...") {
      continue;
    }

    const kv = YAML_KV_RE.exec(line);
    if (!kv) continue;

    const leading = kv[1];
    const keyRaw = kv[2].replace(/^["']|["']$/g, "");
    const rest = kv[3];
    const indent = leading.replace(/-\s+$/, "").length;

    while (indentStack.length > 0 && indentStack[indentStack.length - 1].indent >= indent) {
      indentStack.pop();
    }

    const { value, comment } = splitInlineComment(rest);
    const trimmedVal = value.trim();
    const fullKeyPath = [...indentStack.map((x) => x.key), keyRaw].join(".");

    // Nested mapping parent (no value on same line)
    if (!trimmedVal) {
      indentStack.push({ indent, key: keyRaw });
      continue;
    }

    // YAML block scalar (`|` or `>`)
    if (/^[|>][+-]?\d*$/.test(trimmedVal)) {
      const style: LineValueLocator["quoteStyle"] = trimmedVal.startsWith("|")
        ? "block-literal"
        : "block-folded";
      const blockLines: string[] = [];
      let blockIndent = `${" ".repeat(indent + 2)}`;
      let j = i + 1;
      while (j < lines.length) {
        const nextLine = lines[j];
        if (!nextLine.trim()) {
          blockLines.push("");
          j++;
          continue;
        }
        const nextIndent = nextLine.match(/^[ \t]*/)?.[0].length ?? 0;
        if (nextIndent <= indent) break;
        if (blockLines.length === 0) {
          blockIndent = nextLine.slice(0, nextIndent);
        }
        blockLines.push(nextLine.slice(blockIndent.length));
        j++;
      }
      const joined =
        style === "block-literal"
          ? blockLines.join("\n").trimEnd()
          : blockLines.join(" ").replace(/\s+/g, " ").trim();

      if (joined) {
        const segIdx = segments.length;
        const segmentId = `yaml-seg-${segIdx + 1}`;
        segments.push({
          id: segmentId,
          index: segIdx,
          sourceText: joined,
          translatedText: "",
          status: "pending",
          edited: false,
          error: null,
          contextLabel: fullKeyPath,
          kind: "key_value",
        });
        locators.push({
          segmentId,
          lineIndex: i,
          endLineIndex: j - 1,
          prefix: `${leading}${kv[2]}: `,
          quoteStyle: style,
          trailingComment: comment,
          blockIndent,
        });
      }
      i = j - 1;
      continue;
    }

    // Skip flow collections, anchors, aliases, and primitives
    if (
      trimmedVal.startsWith("[") ||
      trimmedVal.startsWith("{") ||
      trimmedVal.startsWith("&") ||
      trimmedVal.startsWith("*") ||
      trimmedVal.startsWith("!")
    ) {
      continue;
    }

    let decoded = "";
    let quoteStyle: LineValueLocator["quoteStyle"] = "bare";
    if (trimmedVal.startsWith('"') && trimmedVal.endsWith('"') && trimmedVal.length >= 2) {
      decoded = unescapeDoubleQuoted(trimmedVal);
      quoteStyle = "double";
    } else if (trimmedVal.startsWith("'") && trimmedVal.endsWith("'") && trimmedVal.length >= 2) {
      decoded = trimmedVal.slice(1, -1).replace(/''/g, "'");
      quoteStyle = "single";
    } else {
      if (YAML_PRIMITIVE_RE.test(trimmedVal)) continue;
      decoded = trimmedVal;
      quoteStyle = "bare";
    }

    if (!decoded.trim()) continue;

    const segIdx = segments.length;
    const segmentId = `yaml-seg-${segIdx + 1}`;
    segments.push({
      id: segmentId,
      index: segIdx,
      sourceText: decoded,
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel: fullKeyPath,
      kind: "key_value",
    });

    locators.push({
      segmentId,
      lineIndex: i,
      endLineIndex: i,
      prefix: `${leading}${kv[2]}: `,
      quoteStyle,
      trailingComment: comment,
    });
  }

  if (segments.length === 0) {
    warnings.push("No translatable string values found in this YAML file.");
  }

  const structuredMeta: StructuredI18nMeta = {
    format: "yaml",
    lineEnding,
    rawLines: lines,
    lineLocators: locators,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize,
    format: "yaml",
    segments,
    warnings,
    structuredMeta,
  };
}

function serializeLineBasedI18n(doc: ParsedDocument, bilingual: boolean): string {
  const meta = doc.structuredMeta;
  const eol = meta?.lineEnding ?? "\n";
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));

  if (!meta?.rawLines || !meta.lineLocators) {
    return doc.segments
      .map((s) => `${s.contextLabel}: ${JSON.stringify(s.translatedText.trim() || s.sourceText)}`)
      .join(eol);
  }

  const lines = [...meta.rawLines];
  const sorted = [...meta.lineLocators].sort((a, b) => b.lineIndex - a.lineIndex);

  for (const loc of sorted) {
    const seg = segMap.get(loc.segmentId);
    if (!seg) continue;
    const tr = seg.translatedText.trim();
    if (!tr) continue;
    const finalVal =
      bilingual && tr !== seg.sourceText.trim() ? `${tr} / ${seg.sourceText}` : tr;

    let formatted: string;
    if (meta.format === "toml") {
      if (loc.quoteStyle === "single" && !finalVal.includes("'")) {
        formatted = `'${finalVal}'`;
      } else if (loc.quoteStyle === "triple-double") {
        formatted = `"""\n${finalVal.replace(/"""/g, '\\"""')}\n"""`;
      } else {
        formatted = JSON.stringify(finalVal);
      }
    } else {
      formatted = escapeYamlValue(finalVal, loc.quoteStyle, loc.blockIndent);
    }

    const replacement = `${loc.prefix}${formatted}${loc.trailingComment}`;
    lines.splice(loc.lineIndex, loc.endLineIndex - loc.lineIndex + 1, ...replacement.split("\n"));
  }

  return lines.join(eol);
}

/* -------------------------------------------------------------------------- */
/*  4. TOML (.toml)                                                           */
/* -------------------------------------------------------------------------- */

const TOML_SECTION_RE = /^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/;
const TOML_KV_RE = /^([ \t]*)([A-Za-z0-9_.\-"']+\s*=\s*)(.+)$/;

export function parseTomlDocument(
  fileName: string,
  fileSize: number,
  rawText: string
): ParsedDocument {
  const clean = stripBom(rawText);
  const lineEnding = detectLineEnding(clean);
  const normalized = clean.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  const segments: DocumentSegment[] = [];
  const locators: LineValueLocator[] = [];
  const warnings: string[] = [];
  let currentSection = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const secMatch = TOML_SECTION_RE.exec(line);
    if (secMatch) {
      currentSection = secMatch[1].trim();
      continue;
    }

    const kv = TOML_KV_RE.exec(line);
    if (!kv) continue;

    const leading = kv[1];
    const keyAssign = kv[2];
    const keyClean = keyAssign.replace(/\s*=\s*$/, "").replace(/^["']|["']$/g, "");
    const rest = kv[3];
    const { value, comment } = splitInlineComment(rest);
    const trimmedVal = value.trim();
    const contextLabel = currentSection ? `${currentSection}.${keyClean}` : keyClean;

    // Multi-line basic string """ ... """
    if (trimmedVal.startsWith('"""')) {
      let endIdx = i;
      let inner = trimmedVal.slice(3);
      if (inner.endsWith('"""') && trimmedVal.length >= 6) {
        inner = inner.slice(0, -3);
      } else {
        const parts = [inner];
        let j = i + 1;
        while (j < lines.length) {
          const closePos = lines[j].indexOf('"""');
          if (closePos >= 0) {
            parts.push(lines[j].slice(0, closePos));
            endIdx = j;
            break;
          }
          parts.push(lines[j]);
          j++;
        }
        inner = parts.join("\n").replace(/^\n/, "");
      }
      if (inner.trim()) {
        const segIdx = segments.length;
        const segmentId = `toml-seg-${segIdx + 1}`;
        segments.push({
          id: segmentId,
          index: segIdx,
          sourceText: inner.trim(),
          translatedText: "",
          status: "pending",
          edited: false,
          error: null,
          contextLabel,
          kind: "key_value",
        });
        locators.push({
          segmentId,
          lineIndex: i,
          endLineIndex: endIdx,
          prefix: `${leading}${keyAssign}`,
          quoteStyle: "triple-double",
          trailingComment: "",
        });
      }
      i = endIdx;
      continue;
    }

    // Single-line double-quoted or literal single-quoted string
    let decoded = "";
    let quoteStyle: LineValueLocator["quoteStyle"] | null = null;
    if (trimmedVal.startsWith('"') && trimmedVal.endsWith('"') && trimmedVal.length >= 2) {
      decoded = unescapeDoubleQuoted(trimmedVal);
      quoteStyle = "double";
    } else if (trimmedVal.startsWith("'") && trimmedVal.endsWith("'") && trimmedVal.length >= 2) {
      decoded = trimmedVal.slice(1, -1);
      quoteStyle = "single";
    }

    if (!quoteStyle || !decoded.trim()) continue;

    const segIdx = segments.length;
    const segmentId = `toml-seg-${segIdx + 1}`;
    segments.push({
      id: segmentId,
      index: segIdx,
      sourceText: decoded,
      translatedText: "",
      status: "pending",
      edited: false,
      error: null,
      contextLabel,
      kind: "key_value",
    });
    locators.push({
      segmentId,
      lineIndex: i,
      endLineIndex: i,
      prefix: `${leading}${keyAssign}`,
      quoteStyle,
      trailingComment: comment,
    });
  }

  if (segments.length === 0) {
    warnings.push("No translatable string keys found in this TOML file.");
  }

  const structuredMeta: StructuredI18nMeta = {
    format: "toml",
    lineEnding,
    rawLines: lines,
    lineLocators: locators,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize,
    format: "toml",
    segments,
    warnings,
    structuredMeta,
  };
}

export function serializeStructuredI18nDocument(
  doc: ParsedDocument,
  bilingual: boolean
): string {
  const fmt = doc.structuredMeta?.format ?? doc.format;
  if (fmt === "json") return serializeJsonI18n(doc, bilingual);
  if (fmt === "po") return serializePoDocument(doc, bilingual);
  return serializeLineBasedI18n(doc, bilingual);
}

/* -------------------------------------------------------------------------- */
/*  Deterministic Real Dev i18n Samples                                       */
/* -------------------------------------------------------------------------- */

export function createSampleDevI18n(
  format: "json" | "po" | "yaml" | "toml"
): { fileName: string; bytes: Uint8Array } {
  const encoder = new TextEncoder();

  if (format === "json") {
    const content = JSON.stringify(
      {
        app: {
          title: "Hibi Localization Studio",
          tagline: "Translate product copy without breaking placeholders.",
          welcome: "Welcome back, {{userName}}! You have {count} unread updates.",
        },
        actions: {
          save: "Save changes",
          export: "Export translation",
          retry: "Retry failed items (%d)",
        },
        meta: {
          version: 2,
          strictMode: true,
        },
      },
      null,
      2
    );
    return { fileName: "en_locale_demo.json", bytes: encoder.encode(`${content}\n`) };
  }

  if (format === "po") {
    const content = [
      'msgid ""',
      'msgstr ""',
      '"Project-Id-Version: Hibi App 2.0\\n"',
      '"Content-Type: text/plain; charset=UTF-8\\n"',
      '"Language: pt_BR\\n"',
      "",
      "#: src/components/Header.tsx:24",
      'msgctxt "navigation"',
      'msgid "Open Document Studio"',
      'msgstr ""',
      "",
      "#: src/components/ExportDialog.tsx:88",
      "#, c-format",
      'msgid "Exported %d segments successfully."',
      'msgstr ""',
      "",
      "#: src/components/Glossary.tsx:41",
      'msgid "Glossary terms are always preserved during translation."',
      'msgstr ""',
      "",
    ].join("\n");
    return { fileName: "messages_demo.po", bytes: encoder.encode(content) };
  }

  if (format === "yaml") {
    const content = [
      "# Hibi UI strings — comments and keys are preserved losslessly",
      "dashboard:",
      "  title: Document Translation Overview",
      '  greeting: "Hello, %{name}! Ready to localize your workspace?"',
      "  auto_save: true",
      "  max_concurrency: 4",
      "  summary: |",
      "    Upload EPUB books, anime subtitles, or localization catalogs.",
      "    Translation Memory automatically reuses approved phrases.",
      "",
    ].join("\n");
    return { fileName: "ui_strings_demo.yaml", bytes: encoder.encode(content) };
  }

  const toml = [
    "# Hibi Locale Bundle (TOML)",
    "[studio]",
    'title = "Document Translation Studio"',
    'subtitle = "Keep keys, comments, and placeholders untouched."',
    "max_file_mb = 25",
    "",
    "[notifications]",
    'saved = "Your translated bundle {file} is ready to download."',
    'tm_reused = "Reused approved phrase from Translation Memory."',
    "",
  ].join("\n");
  return { fileName: "locale_bundle_demo.toml", bytes: encoder.encode(toml) };
}
