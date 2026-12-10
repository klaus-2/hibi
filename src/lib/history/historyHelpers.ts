import type { GlossaryEntryInput } from "@/lib/glossary/glossaryEngine";
import type { HistoryEntry, HistoryTranslation, LanguageInfo, ServiceMeta } from "@/types/hibi";

export interface HistoryFilterCriteria {
  query: string;
  favOnly: boolean;
  serviceId: number;
  targetLangId: number;
}

export interface FilteredHistoryItem {
  idx: number;
  entry: HistoryEntry;
  visibleTranslations: HistoryTranslation[];
}

export interface HistoryFacetOption {
  id: number;
  label: string;
  count: number;
}

export interface HistoryFacets {
  services: HistoryFacetOption[];
  targetLanguages: HistoryFacetOption[];
}

export interface HistoryStats {
  totalCount: number;
  favoritesCount: number;
  filteredCount: number;
  hasActiveFilters: boolean;
}

export const MAX_GLOSSARY_PROMOTE_LENGTH = 160;

export function matchesTranslationFacet(
  translation: HistoryTranslation,
  serviceId: number,
  targetLangId: number
): boolean {
  if (serviceId > 0 && translation[0] !== serviceId) return false;
  if (targetLangId > 0 && translation[2] !== targetLangId) return false;
  return true;
}

export function filterHistoryEntries(
  entries: readonly HistoryEntry[],
  criteria: HistoryFilterCriteria
): FilteredHistoryItem[] {
  const q = criteria.query.trim().toLowerCase();
  const hasFacetFilter = criteria.serviceId > 0 || criteria.targetLangId > 0;
  const out: FilteredHistoryItem[] = [];

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry) continue;
    const [src, trs, fav] = entry;
    if (criteria.favOnly && !fav) continue;

    const matchingTrs = hasFacetFilter
      ? trs.filter((tr) => matchesTranslationFacet(tr, criteria.serviceId, criteria.targetLangId))
      : trs;

    if (hasFacetFilter && matchingTrs.length === 0) continue;

    if (q) {
      const hitSrc = src.toLowerCase().includes(q);
      const hitTr = matchingTrs.some((tr) => tr[3].toLowerCase().includes(q));
      if (!hitSrc && !hitTr) continue;
    }

    out.push({
      idx: i,
      entry,
      visibleTranslations: matchingTrs,
    });
  }

  return out;
}

export function extractHistoryFacets(
  entries: readonly HistoryEntry[],
  services: readonly Pick<ServiceMeta, "id" | "name">[],
  languages: readonly Pick<LanguageInfo, "id" | "name">[]
): HistoryFacets {
  const serviceCounts = new Map<number, number>();
  const targetLangCounts = new Map<number, number>();

  for (const entry of entries) {
    const seenServices = new Set<number>();
    const seenLangs = new Set<number>();
    for (const [svcId, , toLangId] of entry[1]) {
      if (svcId > 0 && !seenServices.has(svcId)) {
        seenServices.add(svcId);
        serviceCounts.set(svcId, (serviceCounts.get(svcId) ?? 0) + 1);
      }
      if (toLangId > 0 && !seenLangs.has(toLangId)) {
        seenLangs.add(toLangId);
        targetLangCounts.set(toLangId, (targetLangCounts.get(toLangId) ?? 0) + 1);
      }
    }
  }

  const serviceNameById = new Map<number, string>();
  for (const s of services) serviceNameById.set(s.id, s.name);

  const langNameById = new Map<number, string>();
  for (const l of languages) langNameById.set(l.id, l.name);

  const serviceFacets: HistoryFacetOption[] = [];
  for (const [id, count] of serviceCounts.entries()) {
    serviceFacets.push({
      id,
      label: serviceNameById.get(id) ?? `#${id}`,
      count,
    });
  }
  serviceFacets.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const targetLangFacets: HistoryFacetOption[] = [];
  for (const [id, count] of targetLangCounts.entries()) {
    targetLangFacets.push({
      id,
      label: langNameById.get(id) ?? `#${id}`,
      count,
    });
  }
  targetLangFacets.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return {
    services: serviceFacets,
    targetLanguages: targetLangFacets,
  };
}

export function computeHistoryStats(
  entries: readonly HistoryEntry[],
  filteredCount: number,
  criteria: HistoryFilterCriteria
): HistoryStats {
  let favoritesCount = 0;
  for (const entry of entries) {
    if (entry[2]) favoritesCount += 1;
  }

  const hasActiveFilters =
    criteria.query.trim().length > 0 ||
    criteria.favOnly ||
    criteria.serviceId > 0 ||
    criteria.targetLangId > 0;

  return {
    totalCount: entries.length,
    favoritesCount,
    filteredCount,
    hasActiveFilters,
  };
}

export function buildGlossaryInputFromHistory(
  sourceText: string,
  translation: HistoryTranslation
): GlossaryEntryInput | null {
  const source = sourceText.trim().replace(/\s+/g, " ");
  const target = translation[3].trim().replace(/\s+/g, " ");
  if (!source || !target) return null;
  if (source.length > MAX_GLOSSARY_PROMOTE_LENGTH || target.length > MAX_GLOSSARY_PROMOTE_LENGTH) {
    return null;
  }

  const fromLang = translation[1] > 0 ? translation[1] : 0;
  const toLang = translation[2] > 0 ? translation[2] : 0;
  const isSame = source.toLowerCase() === target.toLowerCase();

  return {
    source,
    target: isSame ? "" : target,
    mode: isSame ? "preserve" : "replace",
    fromLang,
    toLang,
    caseSensitive: false,
    wholeWord: true,
    enabled: true,
  };
}

export function formatHistoryPreview(text: string, maxLen = 32): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}
