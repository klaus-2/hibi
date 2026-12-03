import {
  OFFLINE_DICT_MAX_CSV_BYTES,
  OFFLINE_DICT_MAX_ROWS,
  type CsvColumnMapping,
  type CsvDelimiterOption,
  type CsvDetectionResult,
  type CsvFormatConfig,
  type OfflineDictEntry,
} from "./offlineDictTypes";
import { translateNow } from "@/lib/i18n/i18nEngine";

const CANDIDATE_DELIMITERS: ReadonlyArray<{ char: string; mode: CsvDelimiterOption }> = [
  { char: ",", mode: "," },
  { char: ";", mode: ";" },
  { char: "\t", mode: "\t" },
  { char: "|", mode: "|" },
];

const HEADER_KEYWORDS_TERM = new Set([
  "term",
  "word",
  "headword",
  "lemma",
  "key",
  "entry",
  "expression",
  "phrase",
  "source",
  "src",
  "termo",
  "palavra",
  "verbete",
  "expressao",
  "origem",
  "kanji",
  "vocab",
  "vocabulary",
  "termino",
  "terme",
  "begriff",
  "termine",
  "termin",
  "begrip",
  "begrepp",
  "terim",
  "thuat_ngu",
  "用語",
  "용어",
  "术语",
  "術語",
  "термин",
  "термін",
  "शब्द",
  "مصطلح",
  "מונח",
]);

const HEADER_KEYWORDS_DEF = new Set([
  "definition",
  "meaning",
  "translation",
  "gloss",
  "description",
  "target",
  "dst",
  "value",
  "definicao",
  "significado",
  "traducao",
  "descricao",
  "sentido",
  "destino",
  "definicion",
  "bedeutung",
  "definizione",
  "definicja",
  "definitie",
  "betydelse",
  "tanim",
  "tanım",
  "dinh_nghia",
  "đinh_nghia",
  "定義",
  "정의",
  "定义",
  "определение",
  "визначення",
  "परिभाषा",
  "تعريف",
  "הגדרה",
]);

const HEADER_KEYWORDS_READING = new Set([
  "reading",
  "ipa",
  "phonetic",
  "pronunciation",
  "kana",
  "furigana",
  "romaji",
  "pinyin",
  "leitura",
  "pronuncia",
  "fonetica",
]);

const HEADER_KEYWORDS_POS = new Set([
  "pos",
  "part_of_speech",
  "partofspeech",
  "class",
  "category",
  "grammar",
  "type",
  "classe",
  "categoria",
  "gramatica",
  "tipo",
  "clase",
  "categorie",
  "wortart",
  "czesc_mowy",
  "woordsoort",
  "ordklass",
  "tur",
  "tu_loai",
  "品詞",
  "품사",
  "词性",
  "詞性",
  "часть_речи",
  "частина_мови",
  "शब्द_भेद",
  "فئة",
  "חלק_דיבר",
]);

const HEADER_KEYWORDS_EXAMPLE = new Set([
  "example",
  "examples",
  "sentence",
  "usage",
  "context",
  "exemplo",
  "exemplos",
  "frase",
  "uso",
  "contexto",
  "ejemplo",
  "exemple",
  "beispiel",
  "esempio",
  "przyklad",
  "przykład",
  "voorbeeld",
  "exempel",
  "ornek",
  "vi_du",
  "例文",
  "예문",
  "例句",
  "пример",
  "приклад",
  "उदाहरण",
  "مثال",
  "דוגמה",
]);

const HEADER_KEYWORDS_SYNONYMS = new Set([
  "synonyms",
  "synonym",
  "aliases",
  "alias",
  "alt",
  "variants",
  "sinonimos",
  "sinonimo",
  "variantes",
  "apelidos",
  "synonymes",
  "synonyme",
  "sinonimi",
  "synonimy",
  "synoniemen",
  "synonymer",
  "es_anlamlilar",
  "es_anlamlılar",
  "dong_nghia",
  "đong_nghia",
  "類義語",
  "동의어",
  "同义词",
  "同義詞",
  "синонимы",
  "синоніми",
  "पर्यायवाची",
  "مرادفات",
  "מילים_נרדפות",
]);

const HEADER_KEYWORDS_TAGS = new Set([
  "tags",
  "tag",
  "domain",
  "topic",
  "subject",
  "labels",
  "etiquetas",
  "dominio",
  "area",
  "tema",
]);

function normalizeHeaderToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}\p{M}_]+/gu, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Strips leading UTF-8 BOM if present.
 */
export function stripUtf8Bom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Resolves the concrete single-character delimiter from CsvFormatConfig.
 */
export function resolveDelimiterChar(
  mode: CsvDelimiterOption,
  customDelimiter?: string,
  fallback = ","
): string {
  if (mode === "custom") {
    const trimmed = customDelimiter ?? "";
    return trimmed.length > 0 ? trimmed.charAt(0) : fallback;
  }
  if (mode === "auto") return fallback;
  return mode;
}

/**
 * High-speed, RFC 4180 compliant streaming state-machine CSV parser.
 * - Handles quoted fields with embedded delimiters, CRLF/LF/CR newlines, and `""` escapes.
 * - Avoids regex catastrophic backtracking; linear O(N) single pass.
 */
export function parseCsvRows(
  rawText: string,
  delimiter = ",",
  options?: { maxRows?: number }
): string[][] {
  const clean = stripUtf8Bom(rawText);
  if (!clean.trim()) return [];

  const delim = delimiter.length > 0 ? delimiter.charAt(0) : ",";
  const maxRows = Math.min(options?.maxRows ?? OFFLINE_DICT_MAX_ROWS, OFFLINE_DICT_MAX_ROWS);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const len = clean.length;

  while (i < len) {
    const ch = clean.charAt(i);

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && clean.charAt(i + 1) === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i += 1;
      continue;
    }

    if (ch === delim) {
      row.push(field.trim());
      field = "";
      i += 1;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      row.push(field.trim());
      field = "";
      if (ch === "\r" && i + 1 < len && clean.charAt(i + 1) === "\n") {
        i += 2;
      } else {
        i += 1;
      }
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
        if (rows.length >= maxRows) return rows;
      }
      row = [];
      continue;
    }

    field += ch;
    i += 1;
  }

  // Final trailing row
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

/**
 * Auto-detects the most consistent delimiter, whether row 0 is a header row,
 * and optimal column mapping for a raw CSV sample.
 */
export function detectCsvFormat(rawText: string): CsvDetectionResult {
  const clean = stripUtf8Bom(rawText);
  // Sample first ~32 KB for instant auto-detection even on massive 20 MB CSV files
  const sample = clean.slice(0, 32 * 1024);

  let bestDelim = ",";
  let bestMode: CsvDelimiterOption = ",";
  let bestScore = -1;
  let bestRows: string[][] = [];

  for (const cand of CANDIDATE_DELIMITERS) {
    const sampleRows = parseCsvRows(sample, cand.char, { maxRows: 30 });
    if (sampleRows.length === 0) continue;

    const counts = sampleRows.map((r) => r.length);
    const freq = new Map<number, number>();
    let modeCols = 1;
    let modeCount = 0;
    for (const c of counts) {
      const n = (freq.get(c) ?? 0) + 1;
      freq.set(c, n);
      if (n > modeCount || (n === modeCount && c > modeCols)) {
        modeCount = n;
        modeCols = c;
      }
    }

    if (modeCols < 2) {
      if (bestScore < 0) {
        bestScore = 0;
        bestDelim = cand.char;
        bestMode = cand.mode;
        bestRows = sampleRows;
      }
      continue;
    }

    const consistency = modeCount / sampleRows.length;
    // Prefer higher consistency and reasonable column count (2..12)
    const widthBonus = Math.min(modeCols, 10) * 0.08;
    const score = consistency * 10 + widthBonus + (sampleRows.length > 1 ? 2 : 0);

    if (score > bestScore) {
      bestScore = score;
      bestDelim = cand.char;
      bestMode = cand.mode;
      bestRows = sampleRows;
    }
  }

  const columnCount = bestRows.reduce((max, r) => Math.max(max, r.length), 0);
  const firstRow = bestRows[0] ?? [];
  const hasHeader = detectHasHeaderRow(firstRow, bestRows.slice(1, 6));

  const headers = buildColumnHeaders(firstRow, columnCount, hasHeader);
  const suggestedMapping = inferColumnMapping(headers, columnCount);
  const previewRows = (hasHeader ? bestRows.slice(1, 7) : bestRows.slice(0, 6)).map((r) =>
    normalizeRowLength(r, columnCount)
  );

  return {
    delimiter: bestDelim,
    delimiterMode: bestMode,
    hasHeader,
    headers,
    columnCount,
    suggestedMapping,
    previewRows,
    totalSampleRows: hasHeader ? Math.max(0, bestRows.length - 1) : bestRows.length,
  };
}

function detectHasHeaderRow(firstRow: string[], dataSample: string[][]): boolean {
  if (firstRow.length < 2) return false;
  let keywordHits = 0;
  for (const cell of firstRow) {
    const tok = normalizeHeaderToken(cell);
    if (
      HEADER_KEYWORDS_TERM.has(tok) ||
      HEADER_KEYWORDS_DEF.has(tok) ||
      HEADER_KEYWORDS_READING.has(tok) ||
      HEADER_KEYWORDS_POS.has(tok) ||
      HEADER_KEYWORDS_EXAMPLE.has(tok) ||
      HEADER_KEYWORDS_SYNONYMS.has(tok) ||
      HEADER_KEYWORDS_TAGS.has(tok)
    ) {
      keywordHits += 1;
    }
  }
  if (keywordHits >= 2) return true;
  if (keywordHits === 1 && firstRow.every((c) => c.length <= 28 && !/[.!?]/.test(c))) {
    return true;
  }

  // Secondary heuristic: row 0 has short single-label cells while data rows have long definitions
  if (dataSample.length >= 2) {
    const firstAvg = firstRow.reduce((sum, c) => sum + c.length, 0) / firstRow.length;
    const dataMax = Math.max(...dataSample.flatMap((r) => r.map((c) => c.length)));
    if (
      firstAvg <= 16 &&
      dataMax >= 40 &&
      firstRow.every((c) => /^[\p{L}\p{N}\p{M} _/-]{1,24}$/u.test(c)) &&
      firstRow.length >= 3
    ) {
      return true;
    }
  }

  return false;
}

export function buildColumnHeaders(
  firstRow: string[],
  columnCount: number,
  hasHeader: boolean
): string[] {
  const count = Math.max(columnCount, firstRow.length, 2);
  const headers: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = hasHeader ? (firstRow[i] ?? "").trim() : "";
    headers.push(raw || `Coluna ${i + 1}`);
  }
  return headers;
}

export function inferColumnMapping(headers: string[], columnCount: number): CsvColumnMapping {
  const count = Math.max(columnCount, headers.length, 2);
  let termCol: number | null = null;
  let definitionCol: number | null = null;
  let readingCol: number | null = null;
  let partOfSpeechCol: number | null = null;
  let exampleCol: number | null = null;
  let synonymsCol: number | null = null;
  let tagsCol: number | null = null;

  headers.forEach((h, idx) => {
    const tok = normalizeHeaderToken(h);
    if (termCol === null && HEADER_KEYWORDS_TERM.has(tok)) termCol = idx;
    else if (definitionCol === null && HEADER_KEYWORDS_DEF.has(tok)) definitionCol = idx;
    else if (readingCol === null && HEADER_KEYWORDS_READING.has(tok)) readingCol = idx;
    else if (partOfSpeechCol === null && HEADER_KEYWORDS_POS.has(tok)) partOfSpeechCol = idx;
    else if (exampleCol === null && HEADER_KEYWORDS_EXAMPLE.has(tok)) exampleCol = idx;
    else if (synonymsCol === null && HEADER_KEYWORDS_SYNONYMS.has(tok)) synonymsCol = idx;
    else if (tagsCol === null && HEADER_KEYWORDS_TAGS.has(tok)) tagsCol = idx;
  });

  if (termCol === null) termCol = 0;
  if (definitionCol === null) {
    definitionCol = termCol === 0 ? Math.min(1, count - 1) : 0;
  }

  return {
    termCol,
    definitionCol,
    readingCol,
    partOfSpeechCol,
    exampleCol,
    synonymsCol,
    tagsCol,
  };
}

function normalizeRowLength(row: string[], len: number): string[] {
  if (row.length >= len) return row;
  return [...row, ...Array<string>(len - row.length).fill("")];
}

function splitListField(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(/[;|/]|,\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Converts a raw CSV string + configurable CsvFormatConfig into structured OfflineDictEntry records.
 */
export function parseOfflineDictEntries(
  rawCsv: string,
  format: CsvFormatConfig
): { headers: string[]; entries: OfflineDictEntry[]; skippedRows: number } {
  const byteSize = new TextEncoder().encode(rawCsv).byteLength;
  if (byteSize > OFFLINE_DICT_MAX_CSV_BYTES) {
    const mb = Math.round(OFFLINE_DICT_MAX_CSV_BYTES / (1024 * 1024));
    throw new Error(
      translateNow(
        "ui_dictionary.err_csv_too_large",
        { mb },
        `CSV file exceeds the maximum limit of ${mb} MB.`
      )
    );
  }

  const delim = resolveDelimiterChar(format.delimiterMode, format.customDelimiter, format.delimiter);
  const allRows = parseCsvRows(rawCsv, delim, { maxRows: OFFLINE_DICT_MAX_ROWS + 1 });
  if (allRows.length === 0) {
    return { headers: ["Term", "Definition"], entries: [], skippedRows: 0 };
  }

  const columnCount = allRows.reduce((max, r) => Math.max(max, r.length), 0);
  const headers = buildColumnHeaders(allRows[0] ?? [], columnCount, format.hasHeader);
  const dataRows = format.hasHeader ? allRows.slice(1) : allRows;

  const { termCol, definitionCol, readingCol, partOfSpeechCol, exampleCol, synonymsCol, tagsCol } =
    format.columns;
  const mappedIndices = new Set<number>([termCol, definitionCol]);
  if (readingCol !== null) mappedIndices.add(readingCol);
  if (partOfSpeechCol !== null) mappedIndices.add(partOfSpeechCol);
  if (exampleCol !== null) mappedIndices.add(exampleCol);
  if (synonymsCol !== null) mappedIndices.add(synonymsCol);
  if (tagsCol !== null) mappedIndices.add(tagsCol);

  const entries: OfflineDictEntry[] = [];
  let skippedRows = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const term = (row[termCol] ?? "").trim();
    const definition = (row[definitionCol] ?? "").trim();
    if (!term || !definition) {
      skippedRows += 1;
      continue;
    }

    const reading = readingCol !== null ? (row[readingCol] ?? "").trim() || undefined : undefined;
    const partOfSpeech =
      partOfSpeechCol !== null ? (row[partOfSpeechCol] ?? "").trim() || undefined : undefined;
    const example = exampleCol !== null ? (row[exampleCol] ?? "").trim() || undefined : undefined;
    const synonyms = synonymsCol !== null ? splitListField(row[synonymsCol]) : [];
    const tags = tagsCol !== null ? splitListField(row[tagsCol]) : [];

    const extras: Array<{ label: string; value: string }> = [];
    for (let c = 0; c < row.length; c++) {
      if (mappedIndices.has(c)) continue;
      const val = (row[c] ?? "").trim();
      if (val) {
        extras.push({ label: headers[c] ?? `Coluna ${c + 1}`, value: val });
      }
    }

    entries.push({
      rowIndex: entries.length,
      term,
      definition,
      reading,
      partOfSpeech,
      example,
      synonyms,
      tags,
      extras,
    });
  }

  return { headers, entries, skippedRows };
}

/**
 * Escapes a single CSV field safely per RFC 4180 and neutralizes spreadsheet formula injection.
 */
export function escapeCsvCell(value: string, delimiter: string, guardFormulas = true): string {
  let clean = value ?? "";
  if (guardFormulas && /^[=+\-@\t\r]/.test(clean)) {
    clean = `'${clean}`;
  }
  const needsQuote =
    clean.includes(delimiter) ||
    clean.includes('"') ||
    clean.includes("\n") ||
    clean.includes("\r");
  if (!needsQuote) return clean;
  return `"${clean.replace(/"/g, '""')}"`;
}

/**
 * Serializes headers + entries back into a clean RFC 4180 CSV string respecting the configured
 * delimiter and column mapping.
 */
export function serializeEntriesToCsv(
  entries: OfflineDictEntry[],
  format: CsvFormatConfig,
  headers: string[],
  guardFormulas = true
): string {
  const delim = resolveDelimiterChar(format.delimiterMode, format.customDelimiter, format.delimiter);
  const { termCol, definitionCol, readingCol, partOfSpeechCol, exampleCol, synonymsCol, tagsCol } =
    format.columns;

  const maxColIdx = Math.max(
    headers.length - 1,
    termCol,
    definitionCol,
    readingCol ?? 0,
    partOfSpeechCol ?? 0,
    exampleCol ?? 0,
    synonymsCol ?? 0,
    tagsCol ?? 0
  );
  const colCount = maxColIdx + 1;

  const lines: string[] = [];
  if (format.hasHeader) {
    const headerRow: string[] = [];
    for (let c = 0; c < colCount; c++) {
      headerRow.push(escapeCsvCell(headers[c] ?? `Coluna ${c + 1}`, delim, false));
    }
    lines.push(headerRow.join(delim));
  }

  for (const entry of entries) {
    const cells = Array<string>(colCount).fill("");
    cells[termCol] = entry.term;
    cells[definitionCol] = entry.definition;
    if (readingCol !== null && entry.reading) cells[readingCol] = entry.reading;
    if (partOfSpeechCol !== null && entry.partOfSpeech) cells[partOfSpeechCol] = entry.partOfSpeech;
    if (exampleCol !== null && entry.example) cells[exampleCol] = entry.example;
    if (synonymsCol !== null && entry.synonyms.length > 0) {
      cells[synonymsCol] = entry.synonyms.join(delim === ";" ? " | " : "; ");
    }
    if (tagsCol !== null && entry.tags.length > 0) {
      cells[tagsCol] = entry.tags.join(delim === ";" ? " | " : "; ");
    }
    for (const extra of entry.extras) {
      const idx = headers.indexOf(extra.label);
      if (idx >= 0 && !cells[idx]) {
        cells[idx] = extra.value;
      }
    }
    lines.push(cells.map((v) => escapeCsvCell(v, delim, guardFormulas)).join(delim));
  }

  return lines.join("\n");
}

/**
 * Builds the illustrative 3-row pipe-delimited CSV sample in the active UI locale
 * with columns deliberately ordered as `definition|term|class|example|synonyms`
 * to demonstrate automatic column mapping in the CSV import wizard.
 */
export function buildSamplePasteCsv(
  t: (key: string, params?: Record<string, string | number>, fallbackText?: string) => string
): string {
  return [
    t("csv_wizard.sample_header", undefined, "definition|term|class|example|synonyms"),
    t(
      "csv_wizard.sample_row_1",
      undefined,
      "Isolated execution without DOM or unrestricted network access|sandbox|noun|Plugins run inside a dedicated sandbox.|isolation ; container"
    ),
    t(
      "csv_wizard.sample_row_2",
      undefined,
      "Smart delay that groups rapid consecutive events|debounce|noun|The spellchecker uses a 750 ms debounce.|grouped delay"
    ),
    t(
      "csv_wizard.sample_row_3",
      undefined,
      "Index of 3-character sequences for fuzzy search|trigram|noun|The trigram index finds terms even with typos.|n-gram"
    ),
  ].join("\n");
}

