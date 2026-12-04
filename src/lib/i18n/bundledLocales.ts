import ptBrRaw from "../../../locales/pt-BR.toml?raw";
import enRaw from "../../../locales/en.toml?raw";
import localeMetasRaw from "./bundledLocaleMeta.json";
import { parseTomlLocale } from "./tomlCodec";
import type { LocaleMeta, ParsedTomlLocale } from "./i18nTypes";

const LOCALE_METAS: readonly LocaleMeta[] = localeMetasRaw as readonly LocaleMeta[];
const BUILT_IN_CODE_SET: ReadonlySet<string> = new Set(LOCALE_METAS.map((m) => m.code));

// Non-eager dynamic imports: each of the other 18 locales becomes its own lazy chunk
// instead of shipping 3.15 MB of raw TOML strings in the initial entry bundle of every window.
const LAZY_TOML_LOADERS = import.meta.glob<string>("/locales/*.toml", {
  query: "?raw",
  import: "default",
});

const parsedCache = new Map<string, ParsedTomlLocale>();

function getCoreLocale(code: "pt-BR" | "en", rawToml: string): ParsedTomlLocale {
  const existing = parsedCache.get(code);
  if (existing) return existing;
  const parsed = parseTomlLocale(rawToml, {
    fallbackCode: code,
    isBuiltIn: true,
    isModified: false,
  });
  parsedCache.set(parsed.meta.code, parsed);
  return parsed;
}

export function isBuiltInLocaleCode(code: string): boolean {
  return BUILT_IN_CODE_SET.has(code);
}

/**
 * Synchronously returns core fallback locales (`pt-BR`, `en`) fully parsed plus lightweight
 * metadata stubs for the remaining 18 built-in locales so Frame-0 boot stays sub-5ms.
 */
export function loadBundledTomlLocales(): Record<string, ParsedTomlLocale> {
  const catalog: Record<string, ParsedTomlLocale> = {};

  for (const meta of LOCALE_METAS) {
    const cached = parsedCache.get(meta.code);
    if (cached) {
      catalog[meta.code] = cached;
    } else if (meta.code === "pt-BR") {
      catalog["pt-BR"] = getCoreLocale("pt-BR", ptBrRaw);
    } else if (meta.code === "en") {
      catalog["en"] = getCoreLocale("en", enRaw);
    } else {
      catalog[meta.code] = {
        meta,
        messages: {},
        rawToml: "",
        isBuiltIn: true,
        isModified: false,
      };
    }
  }

  return catalog;
}

/**
 * Lazily loads and parses a single built-in locale chunk on demand, caching the result.
 */
export async function loadBundledLocaleByCode(code: string): Promise<ParsedTomlLocale | null> {
  const cached = parsedCache.get(code);
  if (cached) return cached;
  if (code === "pt-BR") return getCoreLocale("pt-BR", ptBrRaw);
  if (code === "en") return getCoreLocale("en", enRaw);

  const loader = LAZY_TOML_LOADERS[`/locales/${code}.toml`];
  if (!loader) return null;

  try {
    const rawToml = await loader();
    const parsed = parseTomlLocale(rawToml, {
      fallbackCode: code,
      isBuiltIn: true,
      isModified: false,
    });
    parsedCache.set(parsed.meta.code, parsed);
    return parsed;
  } catch (err) {
    console.error(`[Hibi i18n] Failed to lazy-load bundled locale ${code}:`, err);
    return null;
  }
}

/**
 * Loads all 20 built-in locales in parallel (used on demand by LanguageEditorPanel).
 */
export async function loadAllBundledTomlLocales(): Promise<Record<string, ParsedTomlLocale>> {
  const results = await Promise.all(
    LOCALE_METAS.map((meta) => loadBundledLocaleByCode(meta.code))
  );
  const catalog: Record<string, ParsedTomlLocale> = {};
  for (const loc of results) {
    if (loc) catalog[loc.meta.code] = loc;
  }
  return catalog;
}
