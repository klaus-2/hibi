import type {
  WikimediaImageItem,
  WikimediaMediaFilter,
  WikimediaMediaKind,
  WikimediaSearchResponse,
  WikimediaSortMode,
} from "./wikimediaTypes";

export const WIKIMEDIA_API_ENDPOINT = "https://commons.wikimedia.org/w/api.php";
export const WIKIMEDIA_DEFAULT_PAGE_SIZE = 24;
export const WIKIMEDIA_MAX_PAGE_SIZE = 48;
export const WIKIMEDIA_MAX_OFFSET = 1000;
export const WIKIMEDIA_MAX_QUERY_LENGTH = 200;

const WIKIMEDIA_MEDIA_HOSTS: ReadonlySet<string> = new Set([
  "upload.wikimedia.org",
  "thumb.wikimedia.org",
  "commons.wikimedia.org",
]);

const DIAGRAM_TITLE_OR_CATEGORY_RE =
  /\b(diagram|diagrams|schematic|schematics|flowchart|chart|charts|graph|graphs|map|maps|anatomy|anatomical|cross[- ]?section|structure|cycle|vector|infographic|illustration|illustrations|blueprint|circuit|topology|architecture|timeline|esquema|diagrama|gr[aá]fico|mapa|anatomia|ilustra[cç][aã]o|organograma)\b/i;

const PHOTO_CATEGORY_RE =
  /\b(photographs?|photos?|taken with|camera|dslr|landscape|portrait|wildlife|street photography|aerial)\b/i;

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  times: "×",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return full;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return full;
    }
    const mapped = NAMED_HTML_ENTITIES[entity.toLowerCase()];
    return mapped !== undefined ? mapped : full;
  });
}

/**
 * Strips untrusted Wikimedia extmetadata HTML into clean, safe plain text.
 * Never outputs raw HTML tags or script/style bodies.
 */
export function stripHtmlToPlainText(raw: string): string {
  if (!raw) return "";
  const withoutScripts = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, " ");
  const withoutTags = withoutScripts.replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(withoutTags)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Validates external URLs strictly to HTTPS (preventing javascript:, data:, file:, etc.).
 * Optionally enforces a strict hostname allowlist.
 */
export function sanitizeExternalHttpsUrl(
  raw: unknown,
  allowedHosts?: ReadonlySet<string>
): string | null {
  if (typeof raw !== "string") return null;
  let trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("//")) {
    trimmed = `https:${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    // Upgrade Wikimedia/CreativeCommons http links to https
    if (parsed.protocol === "http:") {
      parsed.protocol = "https:";
    }
    const host = parsed.hostname.toLowerCase();
    if (allowedHosts && !allowedHosts.has(host)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractFirstSafeHref(html: string): string | null {
  if (!html) return null;
  const match = html.match(/href\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  const candidate = match ? match[1] ?? match[2] ?? "" : "";
  if (!candidate) return null;
  return sanitizeExternalHttpsUrl(decodeHtmlEntities(candidate));
}

export function cleanCommonsTitle(pageTitle: string, objectName?: string): string {
  const cleanedObject = objectName ? stripHtmlToPlainText(objectName) : "";
  if (cleanedObject && cleanedObject.length >= 2 && cleanedObject.length <= 180) {
    return cleanedObject;
  }
  const withoutPrefix = pageTitle.replace(/^File:/i, "").replace(/_/g, " ").trim();
  const withoutExt = withoutPrefix.replace(/\.(jpe?g|png|svg|webp|gif|tif|tiff|bmp)$/i, "").trim();
  return withoutExt || withoutPrefix || "Untitled";
}

export function classifyCommonsMediaKind(params: {
  mime: string;
  mediaType: string;
  title: string;
  categories: string[];
  description: string;
}): WikimediaMediaKind {
  const mimeLower = params.mime.toLowerCase();
  const mediaUpper = params.mediaType.toUpperCase();
  if (mimeLower === "image/svg+xml" || mediaUpper === "DRAWING") {
    return "diagram";
  }
  const categoryBlob = params.categories.join(" ");
  const hasDiagramSignal =
    DIAGRAM_TITLE_OR_CATEGORY_RE.test(params.title) ||
    DIAGRAM_TITLE_OR_CATEGORY_RE.test(categoryBlob);

  if (hasDiagramSignal) {
    if (mimeLower === "image/png" || mimeLower === "image/gif") {
      return "diagram";
    }
    if (!PHOTO_CATEGORY_RE.test(categoryBlob)) {
      return "diagram";
    }
  }
  if (mimeLower === "image/png" && DIAGRAM_TITLE_OR_CATEGORY_RE.test(params.description)) {
    return "diagram";
  }
  return "photo";
}

/**
 * Builds an optimized Wikimedia Commons CirrusSearch query string.
 * Restricts results to visual images (bitmap/drawing), excluding audio/video/PDF/3D models.
 */
export function buildWikimediaSearchQuery(
  rawQuery: string,
  filter: WikimediaMediaFilter
): string {
  const sanitized = rawQuery
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, WIKIMEDIA_MAX_QUERY_LENGTH);

  if (!sanitized) return "";

  if (filter === "photos") {
    return `filetype:bitmap -filemime:image/svg+xml ${sanitized}`;
  }
  if (filter === "diagrams") {
    return `filetype:drawing ${sanitized}`;
  }
  return `filetype:bitmap|drawing ${sanitized}`;
}

export function buildAttributionText(
  item: Pick<
    WikimediaImageItem,
    "title" | "author" | "licenseShortName" | "commonsUrl" | "attributionRequired"
  >
): string {
  const authorPart = item.author && item.author !== "Desconhecido" ? ` por ${item.author}` : "";
  const licensePart = item.licenseShortName || "Wikimedia Commons";
  const suffix = item.commonsUrl ? ` — via Wikimedia Commons (${item.commonsUrl})` : " — via Wikimedia Commons";
  return `"${item.title}"${authorPart}, ${licensePart}${suffix}`;
}

export function buildViewerImageUrl(
  thumbUrl: string,
  imageUrl: string,
  mime: string,
  width: number
): string {
  // For SVG vector diagrams, prefer a crisp high-res PNG thumbnail (1280px) or direct SVG
  const isSvg = mime.toLowerCase() === "image/svg+xml";
  if (thumbUrl.includes("/thumb/")) {
    const upgraded = thumbUrl.replace(/\/\d+px-([^/]+)$/, "/1280px-$1");
    if (upgraded !== thumbUrl && (isSvg || width > 1280)) {
      return upgraded;
    }
  }
  return isSvg ? thumbUrl : imageUrl;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 10 ? 1 : 2)} MB`;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

function readExtMetaValue(ext: Record<string, unknown> | undefined, key: string): string {
  if (!ext) return "";
  const field = ext[key];
  if (!isRecord(field)) return "";
  const val = field.value;
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return "";
}

export function normalizeMediaFilter(raw: unknown): WikimediaMediaFilter {
  if (raw === "photos" || raw === "diagrams" || raw === "all") return raw;
  return "all";
}

export function normalizeSortMode(raw: unknown): WikimediaSortMode {
  if (raw === "newest" || raw === "relevance") return raw;
  return "relevance";
}

export function buildWikimediaApiUrl(params: {
  query: string;
  filter: WikimediaMediaFilter;
  sort: WikimediaSortMode;
  offset: number;
  limit: number;
  thumbWidth?: number;
}): { url: string; effectiveSearch: string; offset: number; limit: number } {
  const effectiveSearch = buildWikimediaSearchQuery(params.query, params.filter);
  const safeOffset = Math.max(0, Math.min(WIKIMEDIA_MAX_OFFSET, Math.floor(params.offset)));
  const safeLimit = Math.max(1, Math.min(WIKIMEDIA_MAX_PAGE_SIZE, Math.floor(params.limit)));
  const safeThumbWidth = Math.max(240, Math.min(960, Math.floor(params.thumbWidth ?? 640)));

  const apiUrl = new URL(WIKIMEDIA_API_ENDPOINT);
  apiUrl.searchParams.set("action", "query");
  apiUrl.searchParams.set("format", "json");
  apiUrl.searchParams.set("formatversion", "2");
  apiUrl.searchParams.set("generator", "search");
  apiUrl.searchParams.set("gsrnamespace", "6");
  apiUrl.searchParams.set("gsrsearch", effectiveSearch);
  apiUrl.searchParams.set("gsrlimit", String(safeLimit));
  apiUrl.searchParams.set("gsroffset", String(safeOffset));
  apiUrl.searchParams.set(
    "gsrsort",
    params.sort === "newest" ? "create_timestamp_desc" : "relevance"
  );
  // Piggyback lightweight searchinfo=totalhits in the exact same single HTTP round-trip
  apiUrl.searchParams.set("list", "search");
  apiUrl.searchParams.set("srnamespace", "6");
  apiUrl.searchParams.set("srsearch", effectiveSearch);
  apiUrl.searchParams.set("srlimit", "1");
  apiUrl.searchParams.set("srinfo", "totalhits");

  apiUrl.searchParams.set("prop", "imageinfo");
  apiUrl.searchParams.set("iiprop", "url|size|mime|extmetadata|mediatype|timestamp");
  apiUrl.searchParams.set("iiurlwidth", String(safeThumbWidth));

  return {
    url: apiUrl.toString(),
    effectiveSearch,
    offset: safeOffset,
    limit: safeLimit,
  };
}

export function parseWikimediaApiResponse(
  payload: unknown,
  params: {
    query: string;
    effectiveSearch: string;
    filter: WikimediaMediaFilter;
    sort: WikimediaSortMode;
    offset: number;
    limit: number;
  }
): WikimediaSearchResponse {
  const root = isRecord(payload) ? payload : {};
  const queryObj = isRecord(root.query) ? root.query : {};
  const pagesRaw = Array.isArray(queryObj.pages) ? queryObj.pages : [];

  const searchInfo = isRecord(queryObj.searchinfo) ? queryObj.searchinfo : {};
  const totalHits =
    typeof searchInfo.totalhits === "number" && Number.isFinite(searchInfo.totalhits)
      ? Math.max(0, Math.floor(searchInfo.totalhits))
      : null;

  const continueObj = isRecord(root.continue) ? root.continue : {};
  const nextOffsetRaw =
    typeof continueObj.gsroffset === "number" && Number.isFinite(continueObj.gsroffset)
      ? Math.floor(continueObj.gsroffset)
      : null;

  const items: WikimediaImageItem[] = [];

  for (const pageRaw of pagesRaw) {
    if (!isRecord(pageRaw)) continue;
    const pageId = typeof pageRaw.pageid === "number" ? pageRaw.pageid : 0;
    const pageTitle = typeof pageRaw.title === "string" ? pageRaw.title : "";
    const index = typeof pageRaw.index === "number" ? pageRaw.index : 999999;
    const imageInfoList = Array.isArray(pageRaw.imageinfo) ? pageRaw.imageinfo : [];
    const info = isRecord(imageInfoList[0]) ? imageInfoList[0] : null;
    if (!info) continue;

    const mime = typeof info.mime === "string" ? info.mime : "";
    const mediaType = typeof info.mediatype === "string" ? info.mediatype : "";

    // Only accept visual image formats (skip audio, video, PDF, DjVu, Office docs)
    if (!mime.toLowerCase().startsWith("image/")) continue;

    const imageUrl = sanitizeExternalHttpsUrl(info.url, WIKIMEDIA_MEDIA_HOSTS);
    const thumbUrl =
      sanitizeExternalHttpsUrl(info.thumburl, WIKIMEDIA_MEDIA_HOSTS) ?? imageUrl;
    const commonsUrl =
      sanitizeExternalHttpsUrl(info.descriptionurl, WIKIMEDIA_MEDIA_HOSTS) ??
      `https://commons.wikimedia.org/wiki/${encodeURIComponent(pageTitle.replace(/ /g, "_"))}`;

    if (!imageUrl || !thumbUrl) continue;

    const ext = isRecord(info.extmetadata) ? info.extmetadata : undefined;
    const rawObjectName = readExtMetaValue(ext, "ObjectName");
    const rawDesc = readExtMetaValue(ext, "ImageDescription");
    const rawArtist = readExtMetaValue(ext, "Artist");
    const rawAttribution = readExtMetaValue(ext, "Attribution");
    const rawCredit = readExtMetaValue(ext, "Credit");
    const rawLicenseShort = readExtMetaValue(ext, "LicenseShortName");
    const rawLicenseUrl = readExtMetaValue(ext, "LicenseUrl");
    const rawUsageTerms = readExtMetaValue(ext, "UsageTerms");
    const rawAttrRequired = readExtMetaValue(ext, "AttributionRequired");
    const rawCategories = readExtMetaValue(ext, "Categories");
    const rawDate = readExtMetaValue(ext, "DateTimeOriginal") || (typeof info.timestamp === "string" ? info.timestamp : "");

    const title = cleanCommonsTitle(pageTitle, rawObjectName);
    const description = stripHtmlToPlainText(rawDesc).slice(0, 420);
    const author =
      stripHtmlToPlainText(rawArtist) ||
      stripHtmlToPlainText(rawCredit) ||
      "Author not listed";
    const authorUrl = extractFirstSafeHref(rawArtist);
    const attributionHtmlStripped = stripHtmlToPlainText(rawAttribution) || null;
    const licenseShortName =
      stripHtmlToPlainText(rawLicenseShort) ||
      stripHtmlToPlainText(rawUsageTerms) ||
      "Free license (Wikimedia Commons)";
    const licenseUrl = sanitizeExternalHttpsUrl(rawLicenseUrl);
    const usageTerms = stripHtmlToPlainText(rawUsageTerms) || licenseShortName;
    const attributionRequired =
      rawAttrRequired.toLowerCase() !== "false" &&
      !/^(public domain|pd|cc0)/i.test(licenseShortName);

    const categories = rawCategories
      ? rawCategories
          .split("|")
          .map((c) => c.trim())
          .filter(Boolean)
          .slice(0, 12)
      : [];

    const width = typeof info.width === "number" && info.width > 0 ? info.width : 0;
    const height = typeof info.height === "number" && info.height > 0 ? info.height : 0;
    const thumbWidth =
      typeof info.thumbwidth === "number" && info.thumbwidth > 0 ? info.thumbwidth : width;
    const thumbHeight =
      typeof info.thumbheight === "number" && info.thumbheight > 0 ? info.thumbheight : height;
    const sizeBytes = typeof info.size === "number" && info.size > 0 ? info.size : 0;

    const kind = classifyCommonsMediaKind({
      mime,
      mediaType,
      title,
      categories,
      description,
    });

    const isVectorOrTransparent = mime.toLowerCase() === "image/svg+xml";

    const viewerUrl = buildViewerImageUrl(thumbUrl, imageUrl, mime, width);
    const dateOriginal = rawDate ? stripHtmlToPlainText(rawDate).slice(0, 32) : null;

    const attributionText = attributionHtmlStripped
      ? `${attributionHtmlStripped} (${licenseShortName}) — via Wikimedia Commons (${commonsUrl})`
      : buildAttributionText({
          title,
          author,
          licenseShortName,
          commonsUrl,
          attributionRequired,
        });

    items.push({
      pageId,
      index,
      pageTitle,
      title,
      description,
      author,
      authorUrl,
      attributionHtmlStripped,
      attributionText,
      attributionRequired,
      licenseShortName,
      licenseUrl,
      usageTerms,
      commonsUrl,
      imageUrl,
      thumbUrl,
      viewerUrl,
      width,
      height,
      thumbWidth,
      thumbHeight,
      sizeBytes,
      mime,
      mediaType,
      kind,
      isVectorOrTransparent,
      dateOriginal,
      categories,
    });
  }

  // Restore exact Wikimedia CirrusSearch relevance ranking
  items.sort((a, b) => a.index - b.index);

  // Refine photo filter client/parser side to keep strictly photographic assets when possible
  const filteredItems =
    params.filter === "photos"
      ? items.filter((item) => item.mime.toLowerCase() !== "image/svg+xml")
      : items;

  const page = Math.floor(params.offset / params.limit) + 1;
  const maxCappedHits = totalHits !== null ? Math.min(totalHits, WIKIMEDIA_MAX_OFFSET + params.limit) : null;
  const totalPages =
    maxCappedHits !== null ? Math.max(1, Math.ceil(maxCappedHits / params.limit)) : null;
  const hasNextPage =
    nextOffsetRaw !== null && nextOffsetRaw <= WIKIMEDIA_MAX_OFFSET && filteredItems.length > 0;

  return {
    query: params.query,
    effectiveSearch: params.effectiveSearch,
    filter: params.filter,
    sort: params.sort,
    items: filteredItems,
    pagination: {
      page,
      pageSize: params.limit,
      offset: params.offset,
      nextOffset: hasNextPage ? nextOffsetRaw : null,
      hasPrevPage: params.offset > 0,
      hasNextPage,
      totalHits,
      totalPages,
    },
  };
}
