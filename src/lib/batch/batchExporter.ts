import type {
  BatchExportFormat,
  BatchImportMetadata,
  BatchItem,
  BatchTargetLanguage,
} from "./batchTypes";

export interface BatchExportPayload {
  content: string;
  fileName: string;
  mimeType: string;
}

function escapeCsvCell(value: string, delimiter: "," | "\t" = ","): string {
  const needsQuote =
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r");
  if (!needsQuote) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

function getCellOutput(item: BatchItem, langId: number): string {
  const cell = item.cells[langId];
  if (!cell) return "";
  if (cell.status === "done" || cell.status === "skipped") {
    return cell.translatedText || (cell.status === "skipped" ? item.sourceText : "");
  }
  return cell.translatedText || "";
}

/**
 * Rehydrates an original nested JSON template with translated string values for a given language,
 * preserving all non-string values (booleans, numbers, arrays) and exact key nesting.
 */
function rehydrateJsonTemplate(
  template: unknown,
  prefix: string,
  byKey: Map<string, string>
): unknown {
  if (typeof template === "string") {
    return byKey.get(prefix) ?? template;
  }
  if (Array.isArray(template)) {
    return template.map((child, idx) => {
      const childPath = prefix ? `${prefix}[${idx}]` : `[${idx}]`;
      if (
        child &&
        typeof child === "object" &&
        !Array.isArray(child) &&
        typeof (child as Record<string, unknown>).source === "string"
      ) {
        const rec = child as Record<string, unknown>;
        const k = typeof rec.key === "string" ? rec.key : childPath;
        return { ...rec, translation: byKey.get(k) ?? rec.source };
      }
      if (
        child &&
        typeof child === "object" &&
        !Array.isArray(child) &&
        typeof (child as Record<string, unknown>).text === "string"
      ) {
        const rec = child as Record<string, unknown>;
        const k = typeof rec.key === "string" ? rec.key : childPath;
        return { ...rec, translation: byKey.get(k) ?? rec.text };
      }
      return rehydrateJsonTemplate(child, childPath, byKey);
    });
  }
  if (template && typeof template === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
      const nextKey = prefix ? `${prefix}.${k}` : k;
      out[k] = rehydrateJsonTemplate(v, nextKey, byKey);
    }
    return out;
  }
  return template;
}

function sanitizeBaseName(fileName?: string): string {
  if (!fileName) return "hibi-batch";
  return fileName.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9._-]+/g, "-") || "hibi-batch";
}

/**
 * Exports a translated batch into CSV (UTF-8 BOM), TSV, JSON (preserving nested i18n schema),
 * TXT / Key=Value, or Markdown table format.
 */
export function exportBatchTranslations(params: {
  items: readonly BatchItem[];
  targetLanguages: readonly BatchTargetLanguage[];
  format: BatchExportFormat;
  metadata?: BatchImportMetadata | null;
  primaryLangId?: number;
}): BatchExportPayload {
  const { items, targetLanguages, format, metadata, primaryLangId } = params;
  const base = sanitizeBaseName(metadata?.fileName);
  const langSuffix =
    targetLanguages.length === 1
      ? targetLanguages[0].code
      : `${targetLanguages.length}langs`;

  if (format === "csv" || format === "tsv") {
    const delim: "," | "\t" = format === "tsv" ? "\t" : ",";
    const hasKeys = items.some((i) => Boolean(i.key));
    const hasContext = items.some((i) => Boolean(i.context));

    const headerCells: string[] = [];
    if (hasKeys) headerCells.push("key");
    headerCells.push("source");
    if (hasContext) headerCells.push("context");
    for (const lang of targetLanguages) {
      headerCells.push(`${lang.code}`);
    }

    const lines: string[] = [headerCells.map((c) => escapeCsvCell(c, delim)).join(delim)];
    for (const item of items) {
      const row: string[] = [];
      if (hasKeys) row.push(item.key ?? "");
      row.push(item.sourceText);
      if (hasContext) row.push(item.context ?? "");
      for (const lang of targetLanguages) {
        row.push(getCellOutput(item, lang.id));
      }
      lines.push(row.map((c) => escapeCsvCell(c, delim)).join(delim));
    }

    const body = lines.join("\r\n");
    return {
      content: format === "csv" ? `\uFEFF${body}` : body,
      fileName: `${base}.${langSuffix}.${format}`,
      mimeType: format === "csv" ? "text/csv;charset=utf-8" : "text/tab-separated-values;charset=utf-8",
    };
  }

  if (format === "json") {
    const buildSingleLangJson = (lang: BatchTargetLanguage): unknown => {
      const byKey = new Map<string, string>();
      for (const item of items) {
        const val = getCellOutput(item, lang.id) || item.sourceText;
        if (item.key) byKey.set(item.key, val);
      }
      if (metadata?.jsonTemplate !== undefined) {
        return rehydrateJsonTemplate(metadata.jsonTemplate, "", byKey);
      }
      if (items.every((i) => Boolean(i.key))) {
        const obj: Record<string, string> = {};
        for (const item of items) {
          if (item.key) obj[item.key] = getCellOutput(item, lang.id);
        }
        return obj;
      }
      return items.map((item) => ({
        ...(item.key ? { key: item.key } : {}),
        source: item.sourceText,
        translation: getCellOutput(item, lang.id),
      }));
    };

    const payload =
      targetLanguages.length === 1
        ? buildSingleLangJson(targetLanguages[0])
        : Object.fromEntries(
            targetLanguages.map((lang) => [lang.code, buildSingleLangJson(lang)])
          );

    return {
      content: JSON.stringify(payload, null, 2),
      fileName: `${base}.${langSuffix}.json`,
      mimeType: "application/json;charset=utf-8",
    };
  }

  if (format === "markdown") {
    const hasKeys = items.some((i) => Boolean(i.key));
    const headers = [
      ...(hasKeys ? ["Chave"] : []),
      "Origem",
      ...targetLanguages.map((l) => `${l.name} (${l.code})`),
    ];
    const sep = headers.map(() => "---");
    const rows = items.map((item) => [
      ...(hasKeys ? [escapeMarkdownCell(item.key ?? "")] : []),
      escapeMarkdownCell(item.sourceText),
      ...targetLanguages.map((l) => escapeMarkdownCell(getCellOutput(item, l.id))),
    ]);
    const lines = [
      `| ${headers.join(" | ")} |`,
      `| ${sep.join(" | ")} |`,
      ...rows.map((r) => `| ${r.join(" | ")} |`),
    ];
    return {
      content: lines.join("\n"),
      fileName: `${base}.${langSuffix}.md`,
      mimeType: "text/markdown;charset=utf-8",
    };
  }

  // TXT / Key=Value (exports primary target language or separates sections per language)
  const chosenLang =
    targetLanguages.find((l) => l.id === primaryLangId) ?? targetLanguages[0];

  if (metadata?.format === "keyvalue" && metadata.keyValueLines && chosenLang) {
    const byId = new Map(items.map((item) => [item.id, item]));
    const lines = metadata.keyValueLines.map((line) => {
      if (line.kind === "raw") return line.text;
      const item = byId.get(line.itemId);
      const val = item ? getCellOutput(item, chosenLang.id) || item.sourceText : "";
      return `${line.key}${line.separator}${val}`;
    });
    return {
      content: lines.join("\n"),
      fileName: `${base}.${chosenLang.code}.properties`,
      mimeType: "text/plain;charset=utf-8",
    };
  }

  if (targetLanguages.length === 1 && chosenLang) {
    const lines = items.map((item) => {
      const val = getCellOutput(item, chosenLang.id);
      return item.key ? `${item.key}=${val}` : val;
    });
    return {
      content: lines.join("\n"),
      fileName: `${base}.${chosenLang.code}.txt`,
      mimeType: "text/plain;charset=utf-8",
    };
  }

  // Multi-language plain text grouped by language section
  const sections = targetLanguages.map((lang) => {
    const body = items
      .map((item) => {
        const val = getCellOutput(item, lang.id);
        return item.key ? `${item.key}=${val}` : val;
      })
      .join("\n");
    return `=== ${lang.name} (${lang.code}) ===\n${body}`;
  });
  return {
    content: sections.join("\n\n"),
    fileName: `${base}.${langSuffix}.txt`,
    mimeType: "text/plain;charset=utf-8",
  };
}
