export type WikimediaMediaFilter = "all" | "photos" | "diagrams";

export type WikimediaSortMode = "relevance" | "newest";

export type WikimediaMediaKind = "photo" | "diagram";

export interface WikimediaImageItem {
  pageId: number;
  index: number;
  pageTitle: string;
  title: string;
  description: string;
  author: string;
  authorUrl: string | null;
  attributionHtmlStripped: string | null;
  attributionText: string;
  attributionRequired: boolean;
  licenseShortName: string;
  licenseUrl: string | null;
  usageTerms: string;
  commonsUrl: string;
  imageUrl: string;
  thumbUrl: string;
  viewerUrl: string;
  width: number;
  height: number;
  thumbWidth: number;
  thumbHeight: number;
  sizeBytes: number;
  mime: string;
  mediaType: string;
  kind: WikimediaMediaKind;
  isVectorOrTransparent: boolean;
  dateOriginal: string | null;
  categories: string[];
}

export interface WikimediaPaginationInfo {
  page: number;
  pageSize: number;
  offset: number;
  nextOffset: number | null;
  hasPrevPage: boolean;
  hasNextPage: boolean;
  totalHits: number | null;
  totalPages: number | null;
}

export interface WikimediaSearchResponse {
  query: string;
  effectiveSearch: string;
  filter: WikimediaMediaFilter;
  sort: WikimediaSortMode;
  items: WikimediaImageItem[];
  pagination: WikimediaPaginationInfo;
  cached?: boolean;
  elapsedMs?: number;
}
