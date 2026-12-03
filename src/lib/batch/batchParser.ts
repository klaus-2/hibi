import type {
  BatchImportResult,
  BatchInputFormat,
  BatchItem,
  BatchSamplePreset,
  ResolvedBatchFormat,
} from "./batchTypes";
import { translateNow } from "@/lib/i18n/i18nEngine";

let itemSeq = 0;

export function createBatchItemId(): string {
  itemSeq += 1;
  return `bi-${Date.now().toString(36)}-${itemSeq.toString(36)}`;
}

/* ----------------------------------------------------- Sample Presets */

export const BATCH_SAMPLE_PRESETS: readonly BatchSamplePreset[] = [
  {
    id: "i18n-json",
    label: "i18n JSON",
    hint: "Nested keys + {{variables}}",
    format: "json",
    fileName: "app-locale-en.json",
    content: JSON.stringify(
      {
        nav: {
          dashboard: "Dashboard",
          settings: "Settings",
          notifications: "You have {{count}} unread messages",
        },
        auth: {
          welcome: "Welcome back, {{username}}!",
          resetPassword: "Send password reset link to {email}",
          sessionExpired: "Your session expired. Please sign in again.",
        },
        actions: {
          save: "Save changes",
          cancel: "Cancel",
          exportReport: "Export report (%d items)",
        },
      },
      null,
      2
    ),
  },
  {
    id: "ecommerce-csv",
    label: "CSV Catalog",
    hint: "SKU, title, and context",
    format: "csv",
    fileName: "catalog-products.csv",
    content: [
      "key,source,context",
      'SKU-101,"Wireless Mechanical Keyboard, Compact 75% Layout","Hardware product title"',
      'SKU-102,"Noise-Cancelling Studio Headphones with 40h Battery","Audio category"',
      'SKU-103,"Ergonomic Aluminum Laptop Stand — Adjustable Height","Desk accessory"',
      'SKU-104,"Fast shipping available for orders over $50","Promo banner"',
      'SKU-105,"Includes 2-year international warranty and USB-C cable","Product spec"',
    ].join("\n"),
  },
  {
    id: "ui-lines",
    label: "Phrase List",
    hint: "Lines + repetition (TM Cache)",
    format: "lines",
    fileName: "release-notes.txt",
    content: [
      "Instant translation across multiple target languages at once.",
      "Preserve interpolation variables like {{name}} and HTML tags automatically.",
      "Instant translation across multiple target languages at once.",
      "Export cleanly to Excel CSV, Google Sheets TSV, or nested JSON.",
      "Retry failed rows individually without re-translating completed items.",
      "https://hibi.app/docs/batch-translation",
    ].join("\n"),
  },
];

/* ------------------------------------------------- RFC 4180 CSV/TSV Parser */

export function detectCsvDelimiter(raw: string): "," | ";" | "\t" {
  const firstLines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5);
  if (firstLines.length === 0) return ",";

  const score = (delim: string) => {
    const counts = firstLines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (!inQuotes && ch === delim) count++;
      }
      return count;
    });
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    if (max === 0) return 0;
    // Consistent column counts across rows score higher
    return min === max ? max * 10 + 5 : counts.reduce((a, b) => a + b, 0);
  };

  const tabScore = score("\t");
  const semiScore = score(";");
  const commaScore = score(",");

  if (tabScore >= commaScore && tabScore >= semiScore && tabScore > 0) return "\t";
  if (semiScore > commaScore && semiScore > 0) return ";";
  return ",";
}

export function parseCsvMatrix(raw: string, delimiter: "," | ";" | "\t"): string[][] {
  const clean = raw.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

/* ----------------------------------------------------- Format Auto-Detection */

const KEY_VALUE_LINE_RE = /^[A-Za-z0-9_.-]+\s*=\s*.+$/;

export function detectBatchInputFormat(raw: string, fileName?: string): ResolvedBatchFormat {
  const ext = fileName?.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "json") return "json";
  if (ext === "csv") return "csv";
  if (ext === "tsv") return "tsv";
  if (ext === "properties" || ext === "env" || ext === "ini") return "keyvalue";

  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return "lines";

  // 1. Valid JSON object or array
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null) {
        return "json";
      }
    } catch {
      // Not valid JSON; continue heuristics
    }
  }

  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#") && !l.startsWith("//"));

  // 2. TSV (consistent tabs across >= 2 lines)
  if (nonEmptyLines.length >= 2 && nonEmptyLines.every((l) => l.includes("\t"))) {
    return "tsv";
  }

  // 3. Key=Value (.properties / .env)
  if (
    nonEmptyLines.length >= 2 &&
    nonEmptyLines.filter((l) => KEY_VALUE_LINE_RE.test(l)).length / nonEmptyLines.length >= 0.75
  ) {
    return "keyvalue";
  }

  // 4. CSV (header + consistent columns >= 2)
  if (nonEmptyLines.length >= 2) {
    const delim = detectCsvDelimiter(trimmed);
    if (delim === "," || delim === ";") {
      const matrix = parseCsvMatrix(trimmed, delim);
      if (matrix.length >= 2) {
        const colCount = matrix[0].length;
        const consistent = colCount >= 2 && matrix.every((r) => r.length === colCount);
        const firstHeader = matrix[0].map((h) => h.trim().toLowerCase());
        const looksLikeCsvHeader = firstHeader.some((h) =>
          ["key", "id", "sku", "source", "text", "original", "origem", "en", "pt", "message", "value"].includes(h)
        );
        if (consistent && looksLikeCsvHeader) {
          return "csv";
        }
      }
    }
  }

  // 5. Paragraphs vs lines (blank line separated multi-sentence blocks)
  if (/\r?\n\s*\r?\n/.test(trimmed) && nonEmptyLines.length >= 2) {
    const paragraphs = trimmed.split(/\r?\n\s*\r?\n+/).filter((p) => p.trim().length > 0);
    const hasMultiLineParagraph = paragraphs.some((p) => p.includes("\n"));
    if (hasMultiLineParagraph) {
      return "paragraphs";
    }
  }

  return "lines";
}

/* ----------------------------------------------------- JSON Flattening */

function flattenJsonEntries(
  node: unknown,
  prefix: string,
  out: Array<{ key: string; value: string }>
): void {
  if (typeof node === "string") {
    out.push({ key: prefix, value: node });
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((child, idx) => {
      const childPath = prefix ? `${prefix}[${idx}]` : `[${idx}]`;
      if (
        child &&
        typeof child === "object" &&
        !Array.isArray(child) &&
        typeof (child as Record<string, unknown>).source === "string"
      ) {
        const rec = child as Record<string, unknown>;
        const k = typeof rec.key === "string" ? rec.key : childPath;
        out.push({ key: k, value: String(rec.source) });
      } else if (
        child &&
        typeof child === "object" &&
        !Array.isArray(child) &&
        typeof (child as Record<string, unknown>).text === "string"
      ) {
        const rec = child as Record<string, unknown>;
        const k = typeof rec.key === "string" ? rec.key : childPath;
        out.push({ key: k, value: String(rec.text) });
      } else {
        flattenJsonEntries(child, childPath, out);
      }
    });
    return;
  }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const nextKey = prefix ? `${prefix}.${k}` : k;
      flattenJsonEntries(v, nextKey, out);
    }
  }
}

/* ----------------------------------------------------- Master Batch Parser */

export function parseBatchInput(
  raw: string,
  format: BatchInputFormat = "auto",
  opts?: { fileName?: string; startIndex?: number }
): BatchImportResult {
  const clean = raw.replace(/^\uFEFF/, "");
  const resolved: ResolvedBatchFormat =
    format === "auto" ? detectBatchInputFormat(clean, opts?.fileName) : format;
  const startIndex = opts?.startIndex ?? 0;
  let skippedEmptyCount = 0;

  if (resolved === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(clean.trim());
    } catch (err) {
      const detail =
        err instanceof Error
          ? err.message
          : translateNow("ui_batch.err_check_syntax", undefined, "check syntax");
      throw new Error(
        translateNow("ui_batch.err_invalid_json", { detail }, `Invalid JSON: ${detail}`)
      );
    }
    const entries: Array<{ key: string; value: string }> = [];
    flattenJsonEntries(parsed, "", entries);
    const items: BatchItem[] = [];
    for (const entry of entries) {
      if (!entry.value.trim()) {
        skippedEmptyCount++;
        continue;
      }
      items.push({
        id: createBatchItemId(),
        index: startIndex + items.length,
        key: entry.key || undefined,
        sourceText: entry.value,
        cells: {},
      });
    }
    return {
      items,
      detectedFormat: "json",
      metadata: {
        format: "json",
        fileName: opts?.fileName,
        jsonTemplate: parsed,
      },
      skippedEmptyCount,
    };
  }

  if (resolved === "csv" || resolved === "tsv") {
    const delim = resolved === "tsv" ? "\t" : detectCsvDelimiter(clean);
    const matrix = parseCsvMatrix(clean, delim);
    if (matrix.length === 0) {
      return {
        items: [],
        detectedFormat: resolved,
        metadata: { format: resolved, fileName: opts?.fileName },
        skippedEmptyCount: 0,
      };
    }

    const firstRowLower = matrix[0].map((c) => c.trim().toLowerCase());
    const hasHeader =
      matrix.length >= 2 &&
      firstRowLower.some((h) =>
        [
          "key",
          "id",
          "sku",
          "source",
          "text",
          "original",
          "origem",
          "texto",
          "message",
          "value",
          "en",
          "pt",
          "context",
          "note",
          "notes",
        ].includes(h)
      );

    const headers = hasHeader ? matrix[0].map((c) => c.trim()) : [];
    const dataRows = hasHeader ? matrix.slice(1) : matrix;

    let keyCol = -1;
    let srcCol = 0;
    let ctxCol = -1;

    if (hasHeader) {
      keyCol = firstRowLower.findIndex((h) => ["key", "id", "sku", "chave", "code"].includes(h));
      const foundSrc = firstRowLower.findIndex((h) =>
        ["source", "text", "original", "origem", "texto", "message", "value", "en", "english"].includes(h)
      );
      if (foundSrc >= 0) {
        srcCol = foundSrc;
      } else if (keyCol === 0 && matrix[0].length >= 2) {
        srcCol = 1;
      }
      ctxCol = firstRowLower.findIndex((h) =>
        ["context", "contexto", "note", "notes", "comment", "description"].includes(h)
      );
    } else if (matrix[0].length >= 2) {
      // Heuristic: if col 0 looks like short IDs/keys and col 1 has spaces/longer text, treat col 0 as key
      const col0Avg = dataRows.reduce((s, r) => s + (r[0]?.trim().length ?? 0), 0) / dataRows.length;
      const col1Avg = dataRows.reduce((s, r) => s + (r[1]?.trim().length ?? 0), 0) / dataRows.length;
      const col0NoSpaces = dataRows.every((r) => !/\s/.test((r[0] ?? "").trim()));
      if (col0NoSpaces && col1Avg > col0Avg) {
        keyCol = 0;
        srcCol = 1;
        if (matrix[0].length >= 3) ctxCol = 2;
      }
    }

    const items: BatchItem[] = [];
    for (const row of dataRows) {
      const sourceText = (row[srcCol] ?? "").trim();
      if (!sourceText) {
        skippedEmptyCount++;
        continue;
      }
      const keyVal = keyCol >= 0 ? (row[keyCol] ?? "").trim() : "";
      const ctxVal = ctxCol >= 0 ? (row[ctxCol] ?? "").trim() : "";
      items.push({
        id: createBatchItemId(),
        index: startIndex + items.length,
        key: keyVal || undefined,
        context: ctxVal || undefined,
        sourceText,
        cells: {},
      });
    }

    return {
      items,
      detectedFormat: resolved,
      metadata: {
        format: resolved,
        fileName: opts?.fileName,
        csvHeaders: headers.length > 0 ? headers : undefined,
      },
      skippedEmptyCount,
    };
  }

  if (resolved === "keyvalue") {
    const rawLines = clean.split(/\r?\n/);
    const keyValueLines: NonNullable<BatchImportResult["metadata"]["keyValueLines"]> = [];
    const items: BatchItem[] = [];

    for (const line of rawLines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";") || trimmed.startsWith("//")) {
        keyValueLines.push({ kind: "raw", text: line });
        continue;
      }
      const eqIdx = line.indexOf("=");
      if (eqIdx <= 0) {
        keyValueLines.push({ kind: "raw", text: line });
        continue;
      }
      const rawKey = line.slice(0, eqIdx).trim();
      let rawVal = line.slice(eqIdx + 1).trim();
      if (
        (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) ||
        (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2)
      ) {
        rawVal = rawVal.slice(1, -1);
      }
      if (!rawVal.trim()) {
        skippedEmptyCount++;
        keyValueLines.push({ kind: "raw", text: line });
        continue;
      }
      const id = createBatchItemId();
      items.push({
        id,
        index: startIndex + items.length,
        key: rawKey,
        sourceText: rawVal,
        cells: {},
      });
      keyValueLines.push({
        kind: "entry",
        key: rawKey,
        separator: "=",
        itemId: id,
      });
    }

    return {
      items,
      detectedFormat: "keyvalue",
      metadata: {
        format: "keyvalue",
        fileName: opts?.fileName,
        keyValueLines,
      },
      skippedEmptyCount,
    };
  }

  // Lines or Paragraphs
  const rawChunks =
    resolved === "paragraphs"
      ? clean.split(/\r?\n\s*\r?\n+/)
      : clean.split(/\r?\n/);

  const items: BatchItem[] = [];
  for (const chunk of rawChunks) {
    const text = chunk.trim();
    if (!text) {
      skippedEmptyCount++;
      continue;
    }
    items.push({
      id: createBatchItemId(),
      index: startIndex + items.length,
      sourceText: text,
      cells: {},
    });
  }

  return {
    items,
    detectedFormat: resolved,
    metadata: {
      format: resolved,
      fileName: opts?.fileName,
    },
    skippedEmptyCount,
  };
}
