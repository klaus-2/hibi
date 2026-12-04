import {
  TomlParseError,
  type LocaleDirection,
  type LocaleMeta,
  type ParsedTomlLocale,
} from "./i18nTypes";

const LOCALE_CODE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const BARE_KEY_RE = /^[A-Za-z0-9_-]+$/;
const MAX_TOML_BYTES = 256 * 1024;

export function isValidLocaleCode(code: string): boolean {
  return LOCALE_CODE_RE.test(code.trim());
}

export function getMaxTomlBytes(): number {
  return MAX_TOML_BYTES;
}

/**
 * Canonical mapping between snake_case `[meta]` TOML keys and camelCase `LocaleMeta` fields.
 * Single source of truth used by parsing, serialization, and i18n orphan-key auditing.
 */
export const TOML_META_FIELD_MAP = {
  code: "code",
  name: "name",
  native_name: "nativeName",
  direction: "direction",
  version: "version",
  region: "region",
  authors: "authors",
} as const satisfies Record<string, keyof LocaleMeta>;

export type TomlMetaKey = keyof typeof TOML_META_FIELD_MAP;

const TOML_META_ENTRIES = Object.entries(TOML_META_FIELD_MAP) as ReadonlyArray<
  readonly [TomlMetaKey, keyof LocaleMeta]
>;

type MappedRawMeta = Partial<Record<keyof LocaleMeta, string | string[]>>;

function mapRawMetaFields(metaRaw: Readonly<Record<string, string | string[]>>): MappedRawMeta {
  const mapped: MappedRawMeta = {};
  for (const [tomlKey, metaField] of TOML_META_ENTRIES) {
    const value = metaRaw[tomlKey];
    if (value !== undefined) {
      mapped[metaField] = value;
    }
  }
  return mapped;
}

interface RawParseState {
  metaRaw: Record<string, string | string[]>;
  messages: Record<string, string>;
}

function unescapeBasicString(raw: string, lineNum: number): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    if (i + 1 >= raw.length) {
      throw new TomlParseError("Unterminated escape sequence", lineNum, i + 1);
    }
    const next = raw[i + 1];
    i += 1;
    switch (next) {
      case "b":
        out += "\b";
        break;
      case "t":
        out += "\t";
        break;
      case "n":
        out += "\n";
        break;
      case "f":
        out += "\f";
        break;
      case "r":
        out += "\r";
        break;
      case '"':
        out += '"';
        break;
      case "\\":
        out += "\\";
        break;
      case "u": {
        const hex = raw.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new TomlParseError(`Invalid \\u escape "\\u${hex}"`, lineNum, i + 1);
        }
        out += String.fromCodePoint(parseInt(hex, 16));
        i += 4;
        break;
      }
      case "U": {
        const hex = raw.slice(i + 1, i + 9);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
          throw new TomlParseError(`Invalid \\U escape "\\U${hex}"`, lineNum, i + 1);
        }
        const cp = parseInt(hex, 16);
        if (cp > 0x10ffff) {
          throw new TomlParseError(`Unicode code point out of range: \\U${hex}`, lineNum, i + 1);
        }
        out += String.fromCodePoint(cp);
        i += 8;
        break;
      }
      default:
        throw new TomlParseError(`Unknown escape sequence "\\${next}"`, lineNum, i + 1);
    }
  }
  return out;
}

function stripInlineComment(valuePart: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < valuePart.length; i += 1) {
    const ch = valuePart[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "#") {
      return valuePart.slice(0, i).trim();
    }
  }
  return valuePart.trim();
}

function parseQuotedSingleLineString(rawVal: string, lineNum: number): string {
  if (rawVal.startsWith('"')) {
    let escaped = false;
    let endIdx = -1;
    for (let i = 1; i < rawVal.length; i += 1) {
      const ch = rawVal[i];
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        endIdx = i;
        break;
      }
    }
    if (endIdx === -1) {
      throw new TomlParseError("Unterminated double-quoted string", lineNum);
    }
    const trailing = rawVal.slice(endIdx + 1).trim();
    if (trailing.length > 0 && !trailing.startsWith("#")) {
      throw new TomlParseError(`Unexpected trailing tokens after string: "${trailing}"`, lineNum);
    }
    return unescapeBasicString(rawVal.slice(1, endIdx), lineNum);
  }

  if (rawVal.startsWith("'")) {
    const endIdx = rawVal.indexOf("'", 1);
    if (endIdx === -1) {
      throw new TomlParseError("Unterminated single-quoted literal string", lineNum);
    }
    const trailing = rawVal.slice(endIdx + 1).trim();
    if (trailing.length > 0 && !trailing.startsWith("#")) {
      throw new TomlParseError(`Unexpected trailing tokens after literal string: "${trailing}"`, lineNum);
    }
    return rawVal.slice(1, endIdx);
  }

  throw new TomlParseError(`Expected quoted string value, got "${rawVal}"`, lineNum);
}

function parseStringArray(rawVal: string, lineNum: number): string[] {
  const cleaned = stripInlineComment(rawVal);
  if (!cleaned.startsWith("[") || !cleaned.endsWith("]")) {
    throw new TomlParseError("Expected valid TOML string array", lineNum);
  }
  const inner = cleaned.slice(1, -1).trim();
  if (!inner) return [];

  const items: string[] = [];
  let cursor = 0;
  while (cursor < inner.length) {
    while (cursor < inner.length && (inner[cursor] === " " || inner[cursor] === "\t" || inner[cursor] === ",")) {
      cursor += 1;
    }
    if (cursor >= inner.length) break;

    const quote = inner[cursor];
    if (quote !== '"' && quote !== "'") {
      throw new TomlParseError("Array elements must be quoted strings", lineNum, cursor + 1);
    }
    let end = cursor + 1;
    let escaped = false;
    let found = false;
    while (end < inner.length) {
      const ch = inner[end];
      if (quote === '"') {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          found = true;
          break;
        }
      } else if (ch === "'") {
        found = true;
        break;
      }
      end += 1;
    }
    if (!found) {
      throw new TomlParseError("Unterminated string inside array", lineNum, cursor + 1);
    }
    const rawSlice = inner.slice(cursor + 1, end);
    items.push(quote === '"' ? unescapeBasicString(rawSlice, lineNum) : rawSlice);
    cursor = end + 1;
  }
  return items;
}

function parseKeySegment(rawKey: string, lineNum: number): string[] {
  const parts: string[] = [];
  let i = 0;
  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new TomlParseError("Empty key name", lineNum);
  }

  while (i < trimmed.length) {
    while (i < trimmed.length && (trimmed[i] === " " || trimmed[i] === "\t")) i += 1;
    if (i >= trimmed.length) break;

    if (trimmed[i] === '"' || trimmed[i] === "'") {
      const quote = trimmed[i];
      let end = i + 1;
      let escaped = false;
      let closed = false;
      while (end < trimmed.length) {
        const ch = trimmed[end];
        if (quote === '"') {
          if (escaped) escaped = false;
          else if (ch === "\\") escaped = true;
          else if (ch === '"') {
            closed = true;
            break;
          }
        } else if (ch === "'") {
          closed = true;
          break;
        }
        end += 1;
      }
      if (!closed) {
        throw new TomlParseError("Unterminated quoted key segment", lineNum, i + 1);
      }
      const rawSeg = trimmed.slice(i + 1, end);
      parts.push(quote === '"' ? unescapeBasicString(rawSeg, lineNum) : rawSeg);
      i = end + 1;
    } else {
      let end = i;
      while (end < trimmed.length && trimmed[end] !== "." && trimmed[end] !== " " && trimmed[end] !== "\t") {
        end += 1;
      }
      const seg = trimmed.slice(i, end);
      if (!BARE_KEY_RE.test(seg)) {
        throw new TomlParseError(`Invalid bare key segment "${seg}"`, lineNum, i + 1);
      }
      parts.push(seg);
      i = end;
    }

    while (i < trimmed.length && (trimmed[i] === " " || trimmed[i] === "\t")) i += 1;
    if (i < trimmed.length) {
      if (trimmed[i] !== ".") {
        throw new TomlParseError(`Expected "." between key segments, found "${trimmed[i]}"`, lineNum, i + 1);
      }
      i += 1;
      if (i >= trimmed.length) {
        throw new TomlParseError("Trailing dot in key name", lineNum, i + 1);
      }
    }
  }

  return parts;
}

function findAssignmentIndex(line: string): number {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "=") {
      return i;
    }
  }
  return -1;
}

function parseRawToml(source: string): RawParseState {
  const normalized = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const state: RawParseState = {
    metaRaw: {},
    messages: {},
  };

  let currentTable: string[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1;
    const rawLine = lines[idx] ?? "";
    const trimmed = rawLine.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    // Table header: [section] or [section.sub]
    if (trimmed.startsWith("[")) {
      if (trimmed.startsWith("[[")) {
        throw new TomlParseError("Array-of-tables [[...]] syntax is not supported in locale files", lineNum);
      }
      const noComment = stripInlineComment(trimmed);
      if (!noComment.endsWith("]")) {
        throw new TomlParseError("Unclosed table header (missing ']')", lineNum);
      }
      const innerHeader = noComment.slice(1, -1).trim();
      if (!innerHeader) {
        throw new TomlParseError("Empty table header '[]'", lineNum);
      }
      currentTable = parseKeySegment(innerHeader, lineNum);
      continue;
    }

    // Key = Value
    const eqIdx = findAssignmentIndex(trimmed);
    if (eqIdx === -1) {
      throw new TomlParseError(`Expected key = value assignment, got "${trimmed}"`, lineNum);
    }

    const keyPart = trimmed.slice(0, eqIdx).trim();
    const valPart = trimmed.slice(eqIdx + 1).trim();
    if (!keyPart) {
      throw new TomlParseError("Missing key before '='", lineNum);
    }
    if (!valPart) {
      throw new TomlParseError(`Missing value for key "${keyPart}"`, lineNum);
    }

    const keySegments = parseKeySegment(keyPart, lineNum);
    const fullSegments = [...currentTable, ...keySegments];

    let parsedValue: string | string[];

    // Multiline basic string """...""" or literal '''...'''
    if (valPart.startsWith('"""') || valPart.startsWith("'''")) {
      const delim = valPart.slice(0, 3);
      const isBasic = delim === '"""';
      let content = valPart.slice(3);
      let closedOnSameLine = false;

      const sameLineClose = content.indexOf(delim);
      if (sameLineClose !== -1) {
        const trailing = content.slice(sameLineClose + 3).trim();
        if (trailing && !trailing.startsWith("#")) {
          throw new TomlParseError(`Unexpected trailing content after ${delim}`, lineNum);
        }
        content = content.slice(0, sameLineClose);
        closedOnSameLine = true;
      }

      if (!closedOnSameLine) {
        // Per TOML spec, a newline immediately following the opening delimiter is trimmed.
        const chunks: string[] = content.length > 0 ? [content] : [];
        let foundClose = false;
        while (idx + 1 < lines.length) {
          idx += 1;
          const nextLine = lines[idx] ?? "";
          const closePos = nextLine.indexOf(delim);
          if (closePos !== -1) {
            const trailing = nextLine.slice(closePos + 3).trim();
            if (trailing && !trailing.startsWith("#")) {
              throw new TomlParseError(`Unexpected trailing content after ${delim}`, idx + 1);
            }
            chunks.push(nextLine.slice(0, closePos));
            foundClose = true;
            break;
          }
          chunks.push(nextLine);
        }
        if (!foundClose) {
          throw new TomlParseError(`Unterminated multiline string (${delim})`, lineNum);
        }
        content = chunks.join("\n");
      }

      parsedValue = isBasic ? unescapeBasicString(content, lineNum) : content;
    } else if (valPart.startsWith("[")) {
      parsedValue = parseStringArray(valPart, lineNum);
    } else {
      parsedValue = parseQuotedSingleLineString(valPart, lineNum);
    }

    if (fullSegments[0] === "meta" && fullSegments.length === 2) {
      const metaKey = fullSegments[1] ?? "";
      state.metaRaw[metaKey] = parsedValue;
    } else {
      if (Array.isArray(parsedValue)) {
        throw new TomlParseError(
          `Message value for "${fullSegments.join(".")}" must be a string, not an array`,
          lineNum
        );
      }
      const flatKey = fullSegments.join(".");
      state.messages[flatKey] = parsedValue;
    }
  }

  return state;
}

/**
 * Extracts all `[meta]` keys declared in a raw TOML locale document (sorted).
 */
export function extractTomlMetaKeys(rawToml: string): string[] {
  return Object.keys(parseRawToml(rawToml).metaRaw).sort();
}

function normalizeDirection(value: unknown): LocaleDirection {
  return value === "rtl" ? "rtl" : "ltr";
}

export function parseTomlLocale(
  rawToml: string,
  options?: {
    fallbackCode?: string;
    isBuiltIn?: boolean;
    isModified?: boolean;
    updatedAt?: number;
  }
): ParsedTomlLocale {
  if (rawToml.length > MAX_TOML_BYTES) {
    throw new TomlParseError(
      `Locale TOML exceeds maximum allowed size (${MAX_TOML_BYTES} bytes)`,
      1
    );
  }

  const parsed = parseRawToml(rawToml);
  const mappedMeta = mapRawMetaFields(parsed.metaRaw);
  const rawCode =
    typeof mappedMeta.code === "string" && mappedMeta.code.trim()
      ? mappedMeta.code.trim()
      : options?.fallbackCode?.trim() ?? "";

  if (!rawCode || !isValidLocaleCode(rawCode)) {
    throw new TomlParseError(
      `Invalid or missing [meta].code ("${rawCode}"). Expected BCP-47 tag like "pt-BR", "en", "ja", or "zh-CN".`,
      1
    );
  }

  const name =
    typeof mappedMeta.name === "string" && mappedMeta.name.trim()
      ? mappedMeta.name.trim()
      : rawCode;
  const nativeName =
    typeof mappedMeta.nativeName === "string" && mappedMeta.nativeName.trim()
      ? mappedMeta.nativeName.trim()
      : name;
  const version =
    typeof mappedMeta.version === "string" && mappedMeta.version.trim()
      ? mappedMeta.version.trim()
      : "1.0.0";
  const authors = Array.isArray(mappedMeta.authors)
    ? mappedMeta.authors.filter((a) => a.trim().length > 0)
    : typeof mappedMeta.authors === "string" && mappedMeta.authors.trim()
      ? [mappedMeta.authors.trim()]
      : ["Hibi Community"];
  const region =
    typeof mappedMeta.region === "string" && mappedMeta.region.trim()
      ? mappedMeta.region.trim()
      : undefined;

  const meta: LocaleMeta = {
    code: rawCode,
    name,
    nativeName,
    direction: normalizeDirection(mappedMeta.direction),
    version,
    authors,
    ...(region ? { region } : {}),
  };

  return {
    meta,
    messages: parsed.messages,
    rawToml,
    isBuiltIn: options?.isBuiltIn ?? false,
    isModified: options?.isModified ?? false,
    updatedAt: options?.updatedAt,
  };
}

export function escapeTomlString(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case '"':
        out += '\\"';
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      case "\b":
        out += "\\b";
        break;
      case "\f":
        out += "\\f";
        break;
      default:
        out += ch;
    }
  }
  out += '"';
  return out;
}

function formatTomlKeySegment(segment: string): string {
  return BARE_KEY_RE.test(segment) ? segment : escapeTomlString(segment);
}

export function serializeTomlLocale(
  meta: LocaleMeta,
  messages: Record<string, string>
): string {
  const lines: string[] = [];
  lines.push(`# Hibi UI Locale — ${meta.nativeName} (${meta.code})`);
  lines.push("# Format: TOML v1.0 (Hibi Custom i18n Framework)");
  lines.push("");
  lines.push("[meta]");
  for (const [tomlKey, metaField] of TOML_META_ENTRIES) {
    const rawValue = meta[metaField];
    if (metaField === "authors") {
      const list = Array.isArray(rawValue) && rawValue.length > 0 ? rawValue : ["Hibi Community"];
      const authorList = list.map((a) => escapeTomlString(a)).join(", ");
      lines.push(`${tomlKey} = [${authorList}]`);
      continue;
    }
    if (metaField === "region") {
      if (typeof rawValue === "string" && rawValue.length > 0) {
        lines.push(`${tomlKey} = ${escapeTomlString(rawValue)}`);
      }
      continue;
    }
    const strVal =
      metaField === "version"
        ? typeof rawValue === "string" && rawValue.length > 0
          ? rawValue
          : "1.0.0"
        : typeof rawValue === "string"
          ? rawValue
          : "";
    lines.push(`${tomlKey} = ${escapeTomlString(strVal)}`);
  }

  // Group flat keys into [section] tables by their first dot segment (or root if none)
  const grouped = new Map<string, Array<[string, string]>>();
  const sortedKeys = Object.keys(messages).sort((a, b) => a.localeCompare(b));

  for (const fullKey of sortedKeys) {
    const val = messages[fullKey];
    if (typeof val !== "string") continue;
    const dotIdx = fullKey.indexOf(".");
    if (dotIdx === -1) {
      const bucket = grouped.get("common") ?? [];
      bucket.push([fullKey, val]);
      grouped.set("common", bucket);
    } else {
      const section = fullKey.slice(0, dotIdx);
      const subKey = fullKey.slice(dotIdx + 1);
      const bucket = grouped.get(section) ?? [];
      bucket.push([subKey, val]);
      grouped.set(section, bucket);
    }
  }

  const preferredOrder = [
    "nav",
    "translate",
    "dictionary",
    "images",
    "documents",
    "history",
    "plugins",
    "settings",
    "i18n",
    "palette",
    "common",
  ];
  const sections = Array.from(grouped.keys()).sort((a, b) => {
    const ia = preferredOrder.indexOf(a);
    const ib = preferredOrder.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  for (const section of sections) {
    const entries = grouped.get(section);
    if (!entries || entries.length === 0) continue;
    lines.push("");
    lines.push(`[${formatTomlKeySegment(section)}]`);
    for (const [subKey, val] of entries) {
      const formattedKey = subKey
        .split(".")
        .map((seg) => formatTomlKeySegment(seg))
        .join(".");
      lines.push(`${formattedKey} = ${escapeTomlString(val)}`);
    }
  }

  lines.push("");
  return lines.join("\n");
}
