import type {
  WikimediaMediaFilter,
  WikimediaSearchResponse,
  WikimediaSortMode,
} from "./wikimediaTypes";
import {
  WIKIMEDIA_DEFAULT_PAGE_SIZE,
  buildWikimediaApiUrl,
  parseWikimediaApiResponse,
} from "./wikimediaCommons";
import {
  hasNativeTauriRuntime,
  invokeNativeRustCommand,
} from "../runtime/rustBackendBridge";
import { translateNow } from "@/lib/i18n/i18nEngine";

const CLIENT_CACHE_TTL_MS = 3 * 60 * 1000;
const CLIENT_CACHE_MAX_ITEMS = 48;

const clientCache = new Map<string, { expiresAt: number; data: WikimediaSearchResponse }>();

export interface WikimediaSearchRequest {
  query: string;
  filter: WikimediaMediaFilter;
  sort: WikimediaSortMode;
  offset: number;
  limit?: number;
  signal?: AbortSignal;
  bypassCache?: boolean;
}

function storeInClientCache(cacheKey: string, data: WikimediaSearchResponse): void {
  if (clientCache.size >= CLIENT_CACHE_MAX_ITEMS) {
    const oldest = clientCache.keys().next().value;
    if (typeof oldest === "string") clientCache.delete(oldest);
  }
  clientCache.set(cacheKey, {
    expiresAt: Date.now() + CLIENT_CACHE_TTL_MS,
    data,
  });
}

export async function searchWikimediaCommons(
  req: WikimediaSearchRequest
): Promise<WikimediaSearchResponse> {
  const cleanQuery = req.query.trim();
  const limit = req.limit ?? WIKIMEDIA_DEFAULT_PAGE_SIZE;
  const safeOffset = Math.max(0, Math.floor(req.offset));
  const cacheKey = `${cleanQuery.toLowerCase()}|${req.filter}|${req.sort}|${safeOffset}|${limit}`;

  if (!req.bypassCache) {
    const cached = clientCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      clientCache.delete(cacheKey);
      clientCache.set(cacheKey, cached);
      return { ...cached.data, cached: true };
    }
  }

  // 1. Tauri desktop runtime: call native Rust Wikimedia Commons command directly (zero Express)
  if (hasNativeTauriRuntime()) {
    try {
      const rustData = await invokeNativeRustCommand<WikimediaSearchResponse>(
        "search_wikimedia_commons",
        {
          query: cleanQuery,
          filter: req.filter,
          sort: req.sort,
          offset: safeOffset,
          limit,
        }
      );
      if (rustData && Array.isArray(rustData.items)) {
        storeInClientCache(cacheKey, rustData);
        return rustData;
      }
    } catch {
      return await searchCommonsDirectly(req, cleanQuery, limit);
    }
  }

  // 2. Web preview runtime: use local Express proxy when available, else direct Commons API
  const params = new URLSearchParams({
    q: cleanQuery,
    filter: req.filter,
    sort: req.sort,
    offset: String(safeOffset),
    limit: String(limit),
  });

  let response: Response;
  try {
    response = await fetch(`/api/wikimedia/search?${params.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: req.signal,
    });
  } catch {
    return await searchCommonsDirectly(req, cleanQuery, limit);
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    return await searchCommonsDirectly(req, cleanQuery, limit);
  }

  const data = payload as WikimediaSearchResponse;
  storeInClientCache(cacheKey, data);

  return data;
}

/**
 * Queries the Wikimedia Commons API without the local Express proxy.
 * Used by the packaged desktop app, which does not ship the Node server.
 */
async function searchCommonsDirectly(
  req: WikimediaSearchRequest,
  cleanQuery: string,
  limit: number
): Promise<WikimediaSearchResponse> {
  const built = buildWikimediaApiUrl({
    query: cleanQuery,
    filter: req.filter,
    sort: req.sort,
    offset: req.offset,
    limit,
  });

  const startedAt = Date.now();
  const response = await fetch(built.url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "Api-User-Agent": "HibiTranslator (Wikimedia Commons Visual Search)",
    },
    signal: req.signal,
  });

  if (!response.ok) {
    throw new Error(
      translateNow(
        "ui_images.wikimedia_http_error",
        { status: response.status },
        `Failed to search images on Wikimedia Commons (HTTP ${response.status}).`
      )
    );
  }

  const payload: unknown = await response.json();
  const parsed = parseWikimediaApiResponse(payload, {
    query: cleanQuery,
    effectiveSearch: built.effectiveSearch,
    filter: req.filter,
    sort: req.sort,
    offset: built.offset,
    limit: built.limit,
  });
  parsed.elapsedMs = Date.now() - startedAt;
  return parsed;
}
