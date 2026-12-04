import { parseTomlLocale } from "./tomlCodec";
import type { ParsedTomlLocale } from "./i18nTypes";

const RAW_TOML_MODULES = import.meta.glob<string>("/locales/*.toml", {
  query: "?raw",
  import: "default",
  eager: true,
});

export function loadBundledTomlLocales(): Record<string, ParsedTomlLocale> {
  const catalog: Record<string, ParsedTomlLocale> = {};
  const entries = Object.entries(RAW_TOML_MODULES).sort(([a], [b]) => a.localeCompare(b));

  for (const [filePath, rawToml] of entries) {
    const fileName = filePath.split("/").pop() ?? "";
    const fallbackCode = fileName.replace(/\.toml$/i, "");
    try {
      const parsed = parseTomlLocale(rawToml, {
        fallbackCode,
        isBuiltIn: true,
        isModified: false,
      });
      catalog[parsed.meta.code] = parsed;
    } catch (err) {
      console.error(`[Hibi i18n] Failed to parse bundled locale ${filePath}:`, err);
    }
  }

  return catalog;
}
