import JSZip from "jszip";
import type {
  DocxDocumentMeta,
  DocxParagraphLocator,
  DocumentSegment,
  ParsedDocument,
  SegmentKind,
} from "@/types/documents";
import { translateNow } from "@/lib/i18n/i18nEngine";

const MAX_DOCX_ENTRIES = 1500;
const MAX_DOCX_XML_BYTES = 40 * 1024 * 1024; // 40 MB decompressed XML safety cap

const TRANSLATABLE_PART_RE =
  /^word\/(?:document|header\d+|footer\d+|footnotes|endnotes)\.xml$/i;

export function hasZipMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

export function isSafeZipEntryPath(entryName: string): boolean {
  if (!entryName || entryName.length > 512) return false;
  if (entryName.startsWith("/") || entryName.startsWith("\\")) return false;
  if (entryName.includes("\\") || entryName.includes("\0")) return false;
  const parts = entryName.split("/");
  return !parts.some((p) => p === "..");
}

export function decodeXmlEntities(input: string): string {
  return input.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (_m, entity: string) => {
      switch (entity) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default: {
          if (entity.startsWith("#x")) {
            const cp = Number.parseInt(entity.slice(2), 16);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
              ? String.fromCodePoint(cp)
              : "";
          }
          if (entity.startsWith("#")) {
            const cp = Number.parseInt(entity.slice(1), 10);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
              ? String.fromCodePoint(cp)
              : "";
          }
          return "";
        }
      }
    }
  );
}

export function escapeXmlText(input: string): string {
  // Strip XML 1.0 illegal control characters while keeping tab/LF/CR
  const safe = input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "");
  return safe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

interface ParagraphSpan {
  start: number;
  end: number;
  xml: string;
  insideTable: boolean;
}

/**
 * Finds all leaf `<w:p>...</w:p>` paragraph spans in an OOXML XML string without
 * executing external entities (XXE-safe) and without breaking nested text boxes.
 */
function findLeafParagraphSpans(xml: string): ParagraphSpan[] {
  const spans: ParagraphSpan[] = [];
  const tokenRe = /<(\/?)w:(p|tc)(?=[\s/>])[^>]*?(\/?)>/g;
  const pStack: { start: number; hasChildP: boolean; insideTable: boolean }[] = [];
  let tableDepth = 0;

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(xml)) !== null) {
    const isClose = match[1] === "/";
    const tag = match[2];
    const isSelfClose = match[3] === "/";

    if (tag === "tc") {
      if (!isSelfClose) {
        if (isClose) tableDepth = Math.max(0, tableDepth - 1);
        else tableDepth++;
      }
      continue;
    }

    // tag === "p"
    if (isSelfClose) continue;
    if (!isClose) {
      if (pStack.length > 0) {
        pStack[pStack.length - 1].hasChildP = true;
      }
      pStack.push({ start: match.index, hasChildP: false, insideTable: tableDepth > 0 });
    } else {
      const top = pStack.pop();
      if (top && !top.hasChildP) {
        const end = match.index + match[0].length;
        spans.push({
          start: top.start,
          end,
          xml: xml.slice(top.start, end),
          insideTable: top.insideTable,
        });
      }
    }
  }

  return spans;
}

function extractParagraphText(pXml: string): { text: string; runCount: number } {
  const wtRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  const parts: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = wtRe.exec(pXml)) !== null) {
    parts.push(decodeXmlEntities(match[1]));
  }
  return {
    text: parts.join(""),
    runCount: parts.length,
  };
}

function detectParagraphKind(
  partPath: string,
  pXml: string,
  insideTable: boolean
): SegmentKind {
  const low = partPath.toLowerCase();
  if (low.includes("header") || low.includes("footer")) return "header_footer";
  if (low.includes("footnote") || low.includes("endnote")) return "note";
  if (insideTable) return "table_cell";
  if (/<w:pStyle\b[^>]*w:val="(?:Heading|Title|Subtitle|T[ií]tulo)/i.test(pXml)) {
    return "heading";
  }
  if (/<w:numPr\b/.test(pXml)) {
    return "list_item";
  }
  return "paragraph";
}

function formatPartLabel(partPath: string, kind: SegmentKind, ordinal: number): string {
  const low = partPath.toLowerCase();
  if (low.includes("header")) return `Header · #${ordinal}`;
  if (low.includes("footer")) return `Footer · #${ordinal}`;
  if (low.includes("footnote")) return `Footnote · #${ordinal}`;
  if (low.includes("endnote")) return `Endnote · #${ordinal}`;
  if (kind === "heading") return `Heading · #${ordinal}`;
  if (kind === "table_cell") return `Table · Cell #${ordinal}`;
  if (kind === "list_item") return `List · #${ordinal}`;
  return `Paragraph #${ordinal}`;
}

function replaceParagraphTextInXml(
  pXml: string,
  translated: string,
  original: string,
  bilingual: boolean
): string {
  let replacedFirst = false;
  const wtRe = /<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g;
  return pXml.replace(wtRe, () => {
    if (!replacedFirst) {
      replacedFirst = true;
      const escapedTr = escapeXmlText(translated);
      if (bilingual && translated.trim() !== original.trim()) {
        const escapedOrig = escapeXmlText(original);
        return `<w:t xml:space="preserve">${escapedOrig}</w:t><w:br/><w:t xml:space="preserve">${escapedTr}</w:t>`;
      }
      return `<w:t xml:space="preserve">${escapedTr}</w:t>`;
    }
    return `<w:t></w:t>`;
  });
}

async function openSafeDocxZip(bytes: Uint8Array): Promise<{
  zip: JSZip;
  partPaths: string[];
}> {
  if (!hasZipMagicBytes(bytes)) {
    throw new Error(
      translateNow(
        "ui_documents.err_invalid_docx",
        undefined,
        "Invalid DOCX file (missing ZIP signature)."
      )
    );
  }
  const zip = await JSZip.loadAsync(bytes);
  const entryNames = Object.keys(zip.files);
  if (entryNames.length > MAX_DOCX_ENTRIES) {
    throw new Error(
      translateNow(
        "ui_documents.err_docx_entry_limit",
        undefined,
        "DOCX file exceeds the safe limit of internal entries."
      )
    );
  }
  for (const name of entryNames) {
    if (!isSafeZipEntryPath(name)) {
      throw new Error(
        translateNow(
          "ui_documents.err_docx_unsafe_entry",
          { name },
          `Unsafe internal DOCX entry blocked: ${name}`
        )
      );
    }
  }
  if (!zip.files["word/document.xml"]) {
    throw new Error(
      translateNow(
        "ui_documents.err_docx_missing_xml",
        undefined,
        "Corrupted DOCX file (word/document.xml missing)."
      )
    );
  }

  const partPaths = entryNames
    .filter((name) => !zip.files[name].dir && TRANSLATABLE_PART_RE.test(name))
    .sort((a, b) => {
      if (a === "word/document.xml") return -1;
      if (b === "word/document.xml") return 1;
      return a.localeCompare(b);
    });

  return { zip, partPaths };
}

export async function parseDocxDocument(
  fileName: string,
  bytes: Uint8Array
): Promise<ParsedDocument> {
  const { zip, partPaths } = await openSafeDocxZip(bytes);

  const segments: DocumentSegment[] = [];
  const locators: DocxParagraphLocator[] = [];
  const warnings: string[] = [];
  let totalXmlBytes = 0;

  for (const partPath of partPaths) {
    const file = zip.file(partPath);
    if (!file) continue;
    const xml = await file.async("string");
    totalXmlBytes += xml.length;
    if (totalXmlBytes > MAX_DOCX_XML_BYTES) {
      throw new Error(
        translateNow(
          "ui_documents.err_docx_xml_limit",
          undefined,
          "DOCX XML content exceeds the safety limit (40 MB)."
        )
      );
    }

    const spans = findLeafParagraphSpans(xml);
    let partOrdinal = 0;
    for (let pIdx = 0; pIdx < spans.length; pIdx++) {
      const span = spans[pIdx];
      const { text, runCount } = extractParagraphText(span.xml);
      const clean = text.trim();
      if (!clean || runCount === 0) continue;

      partOrdinal++;
      const segIdx = segments.length;
      const segId = `docx-${segIdx + 1}`;
      const kind = detectParagraphKind(partPath, span.xml, span.insideTable);

      segments.push({
        id: segId,
        index: segIdx,
        sourceText: clean,
        translatedText: "",
        status: "pending",
        edited: false,
        error: null,
        contextLabel: formatPartLabel(partPath, kind, partOrdinal),
        kind,
      });

      locators.push({
        segmentId: segId,
        partPath,
        paragraphIndex: pIdx,
        runTextsCount: runCount,
      });
    }
  }

  if (segments.length === 0) {
    warnings.push("No translatable text found inside this DOCX file.");
  }

  const docxMeta: DocxDocumentMeta = {
    rawBytes: new Uint8Array(bytes),
    partPaths,
    locators,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize: bytes.byteLength,
    format: "docx",
    segments,
    warnings,
    docxMeta,
  };
}

export async function exportTranslatedDocx(
  doc: ParsedDocument,
  bilingual: boolean
): Promise<Uint8Array> {
  if (!doc.docxMeta) {
    return buildDocxFromSegments(doc, bilingual);
  }

  const { zip } = await openSafeDocxZip(doc.docxMeta.rawBytes);
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));

  // Group locators by XML part path
  const byPart = new Map<string, Map<number, DocumentSegment>>();
  for (const loc of doc.docxMeta.locators) {
    const seg = segMap.get(loc.segmentId);
    if (!seg) continue;
    let map = byPart.get(loc.partPath);
    if (!map) {
      map = new Map<number, DocumentSegment>();
      byPart.set(loc.partPath, map);
    }
    map.set(loc.paragraphIndex, seg);
  }

  for (const [partPath, paraMap] of byPart.entries()) {
    const file = zip.file(partPath);
    if (!file) continue;
    const xml = await file.async("string");
    const spans = findLeafParagraphSpans(xml);

    const outChunks: string[] = [];
    let cursor = 0;
    for (let pIdx = 0; pIdx < spans.length; pIdx++) {
      const seg = paraMap.get(pIdx);
      if (!seg) continue;
      const span = spans[pIdx];
      const finalText = seg.translatedText.trim() || seg.sourceText;
      const updatedPXml = replaceParagraphTextInXml(
        span.xml,
        finalText,
        seg.sourceText,
        bilingual
      );
      outChunks.push(xml.slice(cursor, span.start));
      outChunks.push(updatedPXml);
      cursor = span.end;
    }
    outChunks.push(xml.slice(cursor));
    zip.file(partPath, outChunks.join(""));
  }

  return zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}

/**
 * Generates a clean, valid OOXML `.docx` document from any translated `ParsedDocument`
 * (used for cross-format PDF/TXT/SRT -> DOCX export and deterministic sample DOCX creation).
 */
export async function buildDocxFromSegments(
  doc: Pick<ParsedDocument, "fileName" | "segments">,
  bilingual: boolean
): Promise<Uint8Array> {
  const zip = new JSZip();

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`
  );

  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );

  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );

  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="1E293B"/></w:rPr>
  </w:style>
</w:styles>`
  );

  const paragraphsXml = doc.segments
    .map((seg) => {
      const translated = seg.translatedText.trim() || seg.sourceText;
      const isHeading = seg.kind === "heading";
      const pPr = isHeading
        ? `<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>`
        : `<w:pPr><w:spacing w:after="140"/></w:pPr>`;

      if (bilingual && seg.translatedText.trim() && translated !== seg.sourceText.trim()) {
        return `<w:p>${pPr}<w:r><w:rPr><w:color w:val="64748B"/><w:i/></w:rPr><w:t xml:space="preserve">${escapeXmlText(
          seg.sourceText
        )}</w:t></w:r><w:r><w:br/></w:r><w:r><w:t xml:space="preserve">${escapeXmlText(
          translated
        )}</w:t></w:r></w:p>`;
      }

      return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${escapeXmlText(
        translated
      )}</w:t></w:r></w:p>`;
    })
    .join("\n    ");

  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphsXml}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`
  );

  return zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}
