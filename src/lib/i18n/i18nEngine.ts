import type {
  I18nParams,
  LocaleCoverageReport,
  ParsedTomlLocale,
  PlaceholderMismatch,
  SectionCoverage,
} from "./i18nTypes";

export const DEFAULT_REFERENCE_LOCALE = "pt-BR";
export const SECONDARY_FALLBACK_LOCALE = "en";

/**
 * Resolves the lookup fallback chain for a requested BCP-47 locale.
 * Example: "zh-TW" -> ["zh-TW", "zh", "en", "pt-BR"]
 */
export function resolveLocaleFallbackChain(
  localeCode: string,
  referenceCode = DEFAULT_REFERENCE_LOCALE
): string[] {
  const chain: string[] = [];
  const pushUnique = (code: string) => {
    if (code && !chain.includes(code)) {
      chain.push(code);
    }
  };

  const trimmed = localeCode.trim();
  pushUnique(trimmed);

  const dashIdx = trimmed.indexOf("-");
  if (dashIdx !== -1) {
    pushUnique(trimmed.slice(0, dashIdx));
  }

  pushUnique(SECONDARY_FALLBACK_LOCALE);
  pushUnique(referenceCode);
  return chain;
}

/**
 * Parses a single balanced `{...}` ICU plural expression:
 * `{count, plural, =0 {nenhum} one {{count} item} other {{count} itens}}`
 */
function parsePluralBranches(body: string): Map<string, string> {
  const branches = new Map<string, string>();
  let i = 0;

  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i] ?? "")) i += 1;
    if (i >= body.length) break;

    let selectorStart = i;
    while (i < body.length && !/\s/.test(body[i] ?? "") && body[i] !== "{") {
      i += 1;
    }
    const selector = body.slice(selectorStart, i).trim();
    while (i < body.length && /\s/.test(body[i] ?? "")) i += 1;

    if (!selector || body[i] !== "{") {
      break;
    }

    let depth = 0;
    const contentStart = i + 1;
    let contentEnd = -1;
    for (; i < body.length; i += 1) {
      const ch = body[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          contentEnd = i;
          i += 1;
          break;
        }
      }
    }

    if (contentEnd === -1) break;
    branches.set(selector, body.slice(contentStart, contentEnd));
  }

  return branches;
}

function getPluralCategory(count: number, localeCode: string): string {
  try {
    return new Intl.PluralRules(localeCode).select(count);
  } catch {
    return count === 1 ? "one" : "other";
  }
}

function interpolateSimple(template: string, params?: I18nParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      return String(params[key]);
    }
    return match;
  });
}

/**
 * Formats an i18n message supporting `{var}` interpolation and ICU-lite pluralization
 * powered by `Intl.PluralRules` for accurate multi-language plural rules.
 */
export function formatMessage(
  template: string,
  params?: I18nParams,
  localeCode = DEFAULT_REFERENCE_LOCALE
): string {
  if (!params || !template.includes("{")) {
    return template;
  }

  // First evaluate any ICU plural expressions `{var, plural, ...}`
  let out = "";
  let i = 0;
  while (i < template.length) {
    if (template[i] !== "{") {
      out += template[i];
      i += 1;
      continue;
    }

    let depth = 0;
    let end = -1;
    for (let j = i; j < template.length; j += 1) {
      if (template[j] === "{") depth += 1;
      else if (template[j] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }

    if (end === -1) {
      out += template.slice(i);
      break;
    }

    const expr = template.slice(i + 1, end);
    const pluralMatch = /^([a-zA-Z0-9_]+)\s*,\s*plural\s*,([\s\S]+)$/.exec(expr);
    if (pluralMatch) {
      const varName = pluralMatch[1] ?? "";
      const body = pluralMatch[2] ?? "";
      const rawVal = params[varName];
      const count = typeof rawVal === "number" ? rawVal : Number(rawVal ?? 0);
      const safeCount = Number.isFinite(count) ? count : 0;
      const branches = parsePluralBranches(body);
      const exactKey = `=${safeCount}`;
      const category = getPluralCategory(safeCount, localeCode);
      const chosen =
        branches.get(exactKey) ??
        branches.get(category) ??
        branches.get("other") ??
        "";
      const expanded = chosen.replace(/#/g, String(safeCount));
      out += interpolateSimple(expanded, params);
    } else if (/^[a-zA-Z0-9_]+$/.test(expr) && Object.prototype.hasOwnProperty.call(params, expr)) {
      out += String(params[expr]);
    } else {
      out += template.slice(i, end + 1);
    }

    i = end + 1;
  }

  return out;
}

/**
 * Extracts all unique placeholder variable names (`{name}`, `{count, plural, ...}`)
 * from a translation template for consistency verification.
 */
export function extractPlaceholders(template: string): string[] {
  const found = new Set<string>();
  let i = 0;
  while (i < template.length) {
    if (template[i] !== "{") {
      i += 1;
      continue;
    }
    let depth = 0;
    let end = -1;
    for (let j = i; j < template.length; j += 1) {
      if (template[j] === "{") depth += 1;
      else if (template[j] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end === -1) break;
    const expr = template.slice(i + 1, end).trim();
    const pluralMatch = /^([a-zA-Z0-9_]+)\s*,\s*plural\s*,([\s\S]+)$/.exec(expr);
    if (pluralMatch) {
      const varName = pluralMatch[1];
      if (varName) found.add(varName);
      const branches = parsePluralBranches(pluralMatch[2] ?? "");
      for (const branchText of branches.values()) {
        for (const nested of extractPlaceholders(branchText)) {
          found.add(nested);
        }
      }
    } else if (/^[a-zA-Z0-9_]+$/.test(expr)) {
      found.add(expr);
    }
    i = end + 1;
  }
  return Array.from(found).sort();
}

export function findPlaceholderMismatches(
  referenceMessages: Record<string, string>,
  targetMessages: Record<string, string>
): PlaceholderMismatch[] {
  const mismatches: PlaceholderMismatch[] = [];
  const keys = Object.keys(referenceMessages).sort();

  for (const key of keys) {
    const refVal = referenceMessages[key];
    const targetVal = targetMessages[key];
    if (typeof refVal !== "string" || typeof targetVal !== "string" || !targetVal.trim()) {
      continue;
    }
    const expected = extractPlaceholders(refVal);
    const actual = extractPlaceholders(targetVal);
    const missing = expected.filter((p) => !actual.includes(p));
    const extra = actual.filter((p) => !expected.includes(p));
    if (missing.length > 0 || extra.length > 0) {
      mismatches.push({ key, expected, actual, missing, extra });
    }
  }

  return mismatches;
}

/**
 * Computes exact translation coverage metrics comparing `targetLocale` against `referenceLocale`.
 */
export function computeLocaleCoverage(
  referenceLocale: ParsedTomlLocale,
  targetLocale: ParsedTomlLocale
): LocaleCoverageReport {
  const refKeys = Object.keys(referenceLocale.messages).sort();
  const targetMsgs = targetLocale.messages;
  const totalKeys = refKeys.length;

  const missingKeys: string[] = [];
  const emptyKeys: string[] = [];
  const untranslatedSameAsRefKeys: string[] = [];
  const sectionBuckets = new Map<string, { total: number; translated: number }>();

  let translatedKeys = 0;

  for (const key of refKeys) {
    const section = key.includes(".") ? key.slice(0, key.indexOf(".")) : "common";
    const bucket = sectionBuckets.get(section) ?? { total: 0, translated: 0 };
    bucket.total += 1;

    const hasKey = Object.prototype.hasOwnProperty.call(targetMsgs, key);
    const val = hasKey ? (targetMsgs[key] ?? "") : undefined;

    if (!hasKey || val === undefined) {
      missingKeys.push(key);
    } else if (val.trim().length === 0) {
      emptyKeys.push(key);
      missingKeys.push(key);
    } else {
      translatedKeys += 1;
      bucket.translated += 1;
      if (
        targetLocale.meta.code !== referenceLocale.meta.code &&
        val.trim() === (referenceLocale.messages[key] ?? "").trim() &&
        val.trim().length > 4 &&
        !/^[A-Z0-9 /+.-]+$/.test(val.trim())
      ) {
        untranslatedSameAsRefKeys.push(key);
      }
    }

    sectionBuckets.set(section, bucket);
  }

  const refKeySet = new Set(refKeys);
  const extraKeys = Object.keys(targetMsgs)
    .filter((k) => !refKeySet.has(k))
    .sort();

  const placeholderMismatches = findPlaceholderMismatches(
    referenceLocale.messages,
    targetMsgs
  );

  const percent =
    totalKeys === 0
      ? 100
      : Math.round((translatedKeys / totalKeys) * 1000) / 10;

  const sections: SectionCoverage[] = Array.from(sectionBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([section, stat]) => ({
      section,
      total: stat.total,
      translated: stat.translated,
      missing: stat.total - stat.translated,
      percent:
        stat.total === 0
          ? 100
          : Math.round((stat.translated / stat.total) * 1000) / 10,
    }));

  return {
    code: targetLocale.meta.code,
    referenceCode: referenceLocale.meta.code,
    totalKeys,
    translatedKeys,
    missingKeys,
    emptyKeys,
    untranslatedSameAsRefKeys,
    extraKeys,
    placeholderMismatches,
    percent,
    sections,
  };
}

/**
 * O(1) dictionary lookup across fallback chain with interpolation & pluralization.
 */
export function translateFromCatalog(
  catalog: Record<string, ParsedTomlLocale>,
  localeCode: string,
  key: string,
  params?: I18nParams,
  fallbackText?: string
): string {
  const chain = resolveLocaleFallbackChain(localeCode);
  for (const candidate of chain) {
    const locale = catalog[candidate];
    if (!locale) continue;
    const raw = locale.messages[key];
    if (typeof raw === "string" && raw.trim().length > 0) {
      return formatMessage(raw, params, localeCode);
    }
  }
  if (typeof fallbackText === "string" && fallbackText.length > 0) {
    return formatMessage(fallbackText, params, localeCode);
  }
  return key;
}

/**
 * Stateful lightweight custom i18n engine class suitable for standalone or headless usage.
 */
export class HibiI18nEngine {
  private readonly catalog = new Map<string, ParsedTomlLocale>();
  private activeLocale: string;
  private referenceLocale: string;

  constructor(
    initialLocales: ParsedTomlLocale[] = [],
    activeLocale = DEFAULT_REFERENCE_LOCALE,
    referenceLocale = DEFAULT_REFERENCE_LOCALE
  ) {
    this.activeLocale = activeLocale;
    this.referenceLocale = referenceLocale;
    for (const loc of initialLocales) {
      this.catalog.set(loc.meta.code, loc);
    }
  }

  registerLocale(locale: ParsedTomlLocale): void {
    this.catalog.set(locale.meta.code, locale);
  }

  setLocale(code: string): boolean {
    if (!this.catalog.has(code)) return false;
    this.activeLocale = code;
    return true;
  }

  getLocale(): string {
    return this.activeLocale;
  }

  getDirection(): "ltr" | "rtl" {
    return this.catalog.get(this.activeLocale)?.meta.direction ?? "ltr";
  }

  t(key: string, params?: I18nParams, fallbackText?: string): string {
    const record: Record<string, ParsedTomlLocale> = {};
    for (const [k, v] of this.catalog.entries()) {
      record[k] = v;
    }
    return translateFromCatalog(record, this.activeLocale, key, params, fallbackText);
  }

  getCoverage(code: string): LocaleCoverageReport | null {
    const ref = this.catalog.get(this.referenceLocale);
    const target = this.catalog.get(code);
    if (!ref || !target) return null;
    return computeLocaleCoverage(ref, target);
  }
}

export type ActiveTranslatorFn = (
  key: string,
  params?: I18nParams,
  fallbackText?: string
) => string;

let activeTranslatorBridge: ActiveTranslatorFn | null = null;
let activeLocaleGetter: (() => string) | null = null;

/**
 * Registers the live store-backed translator (and optional active locale getter)
 * so pure domain modules (tested outside Vite/React) can resolve active UI
 * translations and locale-specific formatting cleanly.
 */
export function registerActiveTranslator(
  fn: ActiveTranslatorFn | null,
  getLocale?: (() => string) | null
): void {
  activeTranslatorBridge = fn;
  activeLocaleGetter = fn ? (getLocale ?? null) : null;
}

/**
 * Returns the currently active UI locale code, or `DEFAULT_REFERENCE_LOCALE`
 * in headless/unit-test environments without a registered store bridge.
 */
export function getActiveLocaleCode(): string {
  const code = activeLocaleGetter?.();
  return typeof code === "string" && code.trim().length > 0
    ? code.trim()
    : DEFAULT_REFERENCE_LOCALE;
}

/**
 * Pure-module-safe translator: delegates to the registered live store translator
 * in the running app, or formats `fallbackText` in headless unit tests.
 */
export function translateNow(
  key: string,
  params?: I18nParams,
  fallbackText?: string
): string {
  if (activeTranslatorBridge) {
    return activeTranslatorBridge(key, params, fallbackText);
  }
  if (typeof fallbackText === "string" && fallbackText.length > 0) {
    return formatMessage(fallbackText, params, DEFAULT_REFERENCE_LOCALE);
  }
  return key;
}

