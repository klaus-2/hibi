export type LocaleDirection = "ltr" | "rtl";

export interface LocaleMeta {
  code: string;
  name: string;
  nativeName: string;
  direction: LocaleDirection;
  version: string;
  authors: string[];
  region?: string;
}

export interface ParsedTomlLocale {
  meta: LocaleMeta;
  messages: Record<string, string>;
  rawToml: string;
  isBuiltIn: boolean;
  isModified: boolean;
  updatedAt?: number;
}

export type I18nParams = Record<string, string | number>;

export interface PlaceholderMismatch {
  key: string;
  expected: string[];
  actual: string[];
  missing: string[];
  extra: string[];
}

export interface SectionCoverage {
  section: string;
  total: number;
  translated: number;
  missing: number;
  percent: number;
}

export interface LocaleCoverageReport {
  code: string;
  referenceCode: string;
  totalKeys: number;
  translatedKeys: number;
  missingKeys: string[];
  emptyKeys: string[];
  untranslatedSameAsRefKeys: string[];
  extraKeys: string[];
  placeholderMismatches: PlaceholderMismatch[];
  percent: number;
  sections: SectionCoverage[];
}

export interface ServerLocaleSummary {
  code: string;
  meta: LocaleMeta;
  isBuiltIn: boolean;
  isModified: boolean;
  rawToml: string;
  updatedAt?: number;
}

export class TomlParseError extends Error {
  readonly line: number;
  readonly column: number;

  constructor(message: string, line: number, column = 1) {
    super(`TOML syntax error at line ${line}:${column}: ${message}`);
    this.name = "TomlParseError";
    this.line = line;
    this.column = column;
  }
}
