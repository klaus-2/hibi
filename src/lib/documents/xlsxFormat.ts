import JSZip from "jszip";
import type {
  DocumentSegment,
  ParsedDocument,
  XlsxCellLocator,
  XlsxDocumentMeta,
} from "@/types/documents";
import {
  decodeXmlEntities,
  escapeXmlText,
  hasZipMagicBytes,
  isSafeZipEntryPath,
} from "@/lib/documents/docxFormat";
import { translateNow } from "@/lib/i18n/i18nEngine";

const MAX_XLSX_ENTRIES = 1500;
const MAX_XLSX_XML_BYTES = 40 * 1024 * 1024;

function parseSharedStringsXml(xml: string): string[] {
  const results: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    const siBody = m[1];
    let combined = "";
    tRe.lastIndex = 0;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(siBody)) !== null) {
      combined += decodeXmlEntities(tm[1]);
    }
    results.push(combined);
  }
  return results;
}

function buildSharedStringsXml(strings: readonly string[]): string {
  const items = strings
    .map((text) => {
      const needsPreserve = /^\s|\s$|\n/.test(text);
      const spaceAttr = needsPreserve ? ' xml:space="preserve"' : "";
      return `<si><t${spaceAttr}>${escapeXmlText(text)}</t></si>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${items}</sst>`;
}

function resolveWorkbookSheets(
  workbookXml: string,
  relsXml: string | null,
  availablePaths: readonly string[]
): { name: string; path: string }[] {
  const relMap = new Map<string, string>();
  if (relsXml) {
    const relRe = /<Relationship\b([^>]+?)\/?>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const idM = /\bId\s*=\s*["']([^"']+)["']/i.exec(rm[1]);
      const targetM = /\bTarget\s*=\s*["']([^"']+)["']/i.exec(rm[1]);
      if (idM && targetM) {
        let target = targetM[1].replace(/^\/+/, "");
        if (!target.startsWith("xl/")) target = `xl/${target}`;
        relMap.set(idM[1], target);
      }
    }
  }

  const sheets: { name: string; path: string }[] = [];
  const sheetRe = /<sheet\b([^>]+?)\/?>/gi;
  let sm: RegExpExecArray | null;
  let idx = 0;
  while ((sm = sheetRe.exec(workbookXml)) !== null) {
    idx++;
    const nameM = /\bname\s*=\s*["']([^"']+)["']/i.exec(sm[1]);
    const rIdM = /\br:id\s*=\s*["']([^"']+)["']/i.exec(sm[1]);
    const name = nameM ? decodeXmlEntities(nameM[1]) : `Sheet${idx}`;
    const mappedPath = rIdM ? relMap.get(rIdM[1]) : undefined;
    const path = mappedPath ?? `xl/worksheets/sheet${idx}.xml`;
    if (availablePaths.includes(path)) {
      sheets.push({ name, path });
    }
  }

  if (sheets.length === 0) {
    return availablePaths
      .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
      .sort()
      .map((path, i) => ({ name: `Sheet${i + 1}`, path }));
  }

  return sheets;
}

export async function parseXlsxDocument(
  fileName: string,
  bytes: Uint8Array
): Promise<ParsedDocument> {
  if (!hasZipMagicBytes(bytes)) {
    throw new Error(
      translateNow(
        "ui_documents.err_xlsx_invalid_zip",
        undefined,
        "Invalid XLSX workbook (corrupted or unsupported ZIP archive)."
      )
    );
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error(
      translateNow(
        "ui_documents.err_xlsx_invalid_zip",
        undefined,
        "Invalid XLSX workbook (corrupted or unsupported ZIP archive)."
      )
    );
  }

  const entryNames = Object.keys(zip.files);
  if (entryNames.length > MAX_XLSX_ENTRIES) {
    throw new Error("XLSX archive exceeds safety entry limit.");
  }
  for (const name of entryNames) {
    if (!isSafeZipEntryPath(name)) {
      throw new Error(`Unsafe ZIP entry path detected inside XLSX: "${name}"`);
    }
  }

  const sharedFile = zip.file("xl/sharedStrings.xml");
  const hasSharedStringsPart = Boolean(sharedFile);
  const sharedStrings = sharedFile ? parseSharedStringsXml(await sharedFile.async("string")) : [];

  const wbFile = zip.file("xl/workbook.xml");
  const relsFile = zip.file("xl/_rels/workbook.xml.rels");
  const wbXml = wbFile ? await wbFile.async("string") : "";
  const relsXml = relsFile ? await relsFile.async("string") : null;
  const sheetPaths = resolveWorkbookSheets(wbXml, relsXml, entryNames);

  if (sheetPaths.length === 0) {
    throw new Error("No worksheets found inside this XLSX workbook.");
  }

  const segments: DocumentSegment[] = [];
  const locators: XlsxCellLocator[] = [];
  const warnings: string[] = [];
  let totalBytes = 0;

  const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi;

  for (const sheet of sheetPaths) {
    const file = zip.file(sheet.path);
    if (!file) continue;
    const xml = await file.async("string");
    totalBytes += xml.length;
    if (totalBytes > MAX_XLSX_XML_BYTES) {
      warnings.push("Workbook XML size cap reached; remaining sheets were kept unchanged.");
      break;
    }

    cellRe.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(xml)) !== null) {
      const attrs = cm[1];
      const inner = cm[2];

      // Never touch formula cells
      if (/<f\b/i.test(inner)) continue;

      const refM = /\br\s*=\s*["']([^"']+)["']/i.exec(attrs);
      const typeM = /\bt\s*=\s*["']([^"']+)["']/i.exec(attrs);
      const cellRef = refM?.[1] ?? `Cell${segments.length + 1}`;
      const cellType = typeM?.[1] ?? "";

      let textValue = "";
      let sharedStringIndex: number | undefined;
      let resolvedType: "s" | "inlineStr" | null = null;

      if (cellType === "s") {
        const vM = /<v\b[^>]*>(\d+)<\/v>/i.exec(inner);
        if (!vM) continue;
        const ssIdx = Number.parseInt(vM[1], 10);
        if (!Number.isFinite(ssIdx) || ssIdx < 0 || ssIdx >= sharedStrings.length) continue;
        textValue = sharedStrings[ssIdx];
        sharedStringIndex = ssIdx;
        resolvedType = "s";
      } else if (cellType === "inlineStr") {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(inner)) !== null) {
          textValue += decodeXmlEntities(tm[1]);
        }
        resolvedType = "inlineStr";
      } else {
        continue;
      }

      if (!textValue.trim()) continue;

      const segIdx = segments.length;
      const segmentId = `xlsx-cell-${segIdx + 1}`;
      segments.push({
        id: segmentId,
        index: segIdx,
        sourceText: textValue,
        translatedText: "",
        status: "pending",
        edited: false,
        error: null,
        contextLabel: `${sheet.name}!${cellRef}`,
        kind: "cell",
      });

      locators.push({
        segmentId,
        sheetName: sheet.name,
        sheetPath: sheet.path,
        cellRef,
        cellType: resolvedType,
        sharedStringIndex,
      });
    }
  }

  if (segments.length === 0) {
    warnings.push("No translatable text cells found in this Excel workbook.");
  }

  const xlsxMeta: XlsxDocumentMeta = {
    rawBytes: bytes,
    sheetPaths,
    sharedStrings,
    hasSharedStringsPart,
    locators,
  };

  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    fileSize: bytes.byteLength,
    format: "xlsx",
    segments,
    warnings,
    pageCount: sheetPaths.length,
    xlsxMeta,
  };
}

export async function exportTranslatedXlsx(
  doc: ParsedDocument,
  bilingual: boolean
): Promise<Uint8Array> {
  const meta = doc.xlsxMeta;
  if (!meta) {
    return buildXlsxFromSegments(doc, bilingual);
  }

  const zip = await JSZip.loadAsync(meta.rawBytes);
  const segMap = new Map<string, DocumentSegment>(doc.segments.map((s) => [s.id, s]));

  // Start with a fresh shared strings pool retaining original entries so untouched cells remain valid
  const nextSharedStrings = [...meta.sharedStrings];
  const stringPoolIndex = new Map<string, number>();
  for (let i = 0; i < nextSharedStrings.length; i++) {
    if (!stringPoolIndex.has(nextSharedStrings[i])) {
      stringPoolIndex.set(nextSharedStrings[i], i);
    }
  }

  const internSharedString = (text: string): number => {
    const existing = stringPoolIndex.get(text);
    if (existing !== undefined) return existing;
    const idx = nextSharedStrings.length;
    nextSharedStrings.push(text);
    stringPoolIndex.set(text, idx);
    return idx;
  };

  // Map sheetPath -> (cellRef -> final translated value)
  const updatesBySheet = new Map<string, Map<string, { cellType: "s" | "inlineStr"; value: string }>>();
  for (const loc of meta.locators) {
    const seg = segMap.get(loc.segmentId);
    if (!seg) continue;
    const tr = seg.translatedText.trim();
    if (!tr) continue;
    const finalVal =
      bilingual && tr !== seg.sourceText.trim() ? `${tr}\n${seg.sourceText}` : tr;

    let sheetMap = updatesBySheet.get(loc.sheetPath);
    if (!sheetMap) {
      sheetMap = new Map();
      updatesBySheet.set(loc.sheetPath, sheetMap);
    }
    sheetMap.set(loc.cellRef, { cellType: loc.cellType, value: finalVal });
  }

  let sharedStringsModified = false;

  for (const [sheetPath, cellUpdates] of updatesBySheet) {
    const file = zip.file(sheetPath);
    if (!file) continue;
    const xml = await file.async("string");
    const updatedXml = xml.replace(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi, (full, attrs: string, inner: string) => {
      const refM = /\br\s*=\s*["']([^"']+)["']/i.exec(attrs);
      if (!refM) return full;
      const update = cellUpdates.get(refM[1]);
      if (!update) return full;

      if (update.cellType === "s") {
        const newIdx = internSharedString(update.value);
        sharedStringsModified = true;
        const replacedInner = inner.replace(/<v\b[^>]*>\d+<\/v>/i, `<v>${newIdx}</v>`);
        return `<c${attrs}>${replacedInner}</c>`;
      }

      const preserve = /^\s|\s$|\n/.test(update.value) ? ' xml:space="preserve"' : "";
      const replacedInner = `<is><t${preserve}>${escapeXmlText(update.value)}</t></is>`;
      return `<c${attrs}>${replacedInner}</c>`;
    });
    zip.file(sheetPath, updatedXml);
  }

  if (sharedStringsModified && meta.hasSharedStringsPart) {
    zip.file("xl/sharedStrings.xml", buildSharedStringsXml(nextSharedStrings));
  }

  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

export async function buildXlsxFromSegments(
  doc: Pick<ParsedDocument, "fileName" | "segments">,
  bilingual: boolean
): Promise<Uint8Array> {
  const sharedStrings: string[] = [];
  const rowsXml = doc.segments
    .map((seg, idx) => {
      const rowNum = idx + 1;
      const tr = seg.translatedText.trim() || seg.sourceText;
      const val =
        bilingual && seg.translatedText.trim() && seg.translatedText.trim() !== seg.sourceText.trim()
          ? `${tr}\n${seg.sourceText}`
          : tr;
      const keyIdx = sharedStrings.length;
      sharedStrings.push(seg.contextLabel || `Seg ${rowNum}`);
      const valIdx = sharedStrings.length;
      sharedStrings.push(val);
      return `<row r="${rowNum}"><c r="A${rowNum}" t="s"><v>${keyIdx}</v></c><c r="B${rowNum}" t="s"><v>${valIdx}</v></c></row>`;
    })
    .join("");

  return buildMinimalXlsxArchive(
    [{ name: "Translations", rowsXml }],
    sharedStrings
  );
}

async function buildMinimalXlsxArchive(
  sheets: { name: string; rowsXml: string }[],
  sharedStrings: readonly string[]
): Promise<Uint8Array> {
  const zip = new JSZip();

  const sheetContentTypes = sheets
    .map(
      (_s, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("");

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  ${sheetContentTypes}
</Types>`
  );

  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  );

  const sheetsEntries = sheets
    .map(
      (s, i) =>
        `<sheet name="${escapeXmlText(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    )
    .join("");

  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheetsEntries}</sheets>
</workbook>`
  );

  const sheetRels = sheets
    .map(
      (_s, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join("");

  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheetRels}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`
  );

  zip.file("xl/sharedStrings.xml", buildSharedStringsXml(sharedStrings));

  sheets.forEach((s, i) => {
    zip.file(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${s.rowsXml}</sheetData>
</worksheet>`
    );
  });

  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

export async function createSampleXlsx(): Promise<{ fileName: string; bytes: Uint8Array }> {
  const sharedStrings = [
    "Key",
    "English Copy",
    "nav.home",
    "Home Dashboard",
    "checkout.submit",
    "Complete order now",
    "pricing.annual_note",
    "Save 20% with annual billing.",
    "Product",
    "Price",
    "Hibi Pro License",
  ];

  const sheet1Rows = [
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>`,
    `<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>`,
    `<row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" t="s"><v>5</v></c></row>`,
    `<row r="4"><c r="A4" t="s"><v>6</v></c><c r="B4" t="s"><v>7</v></c></row>`,
  ].join("");

  const sheet2Rows = [
    `<row r="1"><c r="A1" t="s"><v>8</v></c><c r="B1" t="s"><v>9</v></c></row>`,
    // B2 is numeric (49), B3 is formula (=B2*2) — both must remain untouched during translation!
    `<row r="2"><c r="A2" t="s"><v>10</v></c><c r="B2"><v>49</v></c></row>`,
    `<row r="3"><c r="B3"><f>B2*2</f><v>98</v></c></row>`,
  ].join("");

  const bytes = await buildMinimalXlsxArchive(
    [
      { name: "UI_Strings", rowsXml: sheet1Rows },
      { name: "Pricing", rowsXml: sheet2Rows },
    ],
    sharedStrings
  );

  return { fileName: "localization_sheet_demo.xlsx", bytes };
}
