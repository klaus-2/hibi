import {
  resilientFetch,
  type FetchLike,
} from "../../src/lib/resilience/retryPolicy";
import type { ResiliencePolicyConfig } from "../../src/lib/resilience/resilienceConfig";

const EDGE_AUTH_URL = "https://edge.microsoft.com/translate/auth";
const EDGE_TRANSLATE_BASE = "https://api-edge.cognitive.microsofttranslator.com/translate";
const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";

const PROACTIVE_REFRESH_MARGIN_MS = 60_000;
const FALLBACK_EDGE_TTL_MS = 9 * 60_000;
const FALLBACK_WEB_TTL_MS = 20 * 60_000;

export interface BingEdgeToken {
  jwt: string;
  fetchedAt: number;
  expiresAt: number;
}

export interface BingWebSession {
  host: "www.bing.com" | "cn.bing.com";
  ig: string;
  iid: string;
  key: string;
  token: string;
  cookie: string;
  fetchedAt: number;
  expiresAt: number;
}

export interface BingAuthStatusSnapshot {
  hasEdgeToken: boolean;
  edgeExpiresInSec: number | null;
  hasWebSession: boolean;
  webExpiresInSec: number | null;
  webHost: string | null;
  refreshCount: number;
  reauthCount: number;
  lastRefreshAt: string | null;
  lastError: string | null;
}

export interface BingTranslateResult {
  translation: string;
  detectedLanguageCode: string | null;
  mode: "edge-jwt" | "web-session";
  reauthenticated: boolean;
  elapsedMs: number;
}

/**
 * Decodes the `exp` claim (Unix epoch milliseconds) from a JWT token payload
 * using pure Base64URL decoding (zero external dependencies).
 */
export function parseJwtExpiryMs(jwt: string): number | null {
  const parts = jwt.trim().split(".");
  if (parts.length < 2) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
    const decoded = Buffer.from(b64 + pad, "base64").toString("utf8");
    const payload: unknown = JSON.parse(decoded);
    if (payload && typeof payload === "object" && "exp" in payload) {
      const exp = Number((payload as { exp?: unknown }).exp);
      if (Number.isFinite(exp) && exp > 1_000_000_000) {
        return Math.round(exp * 1000);
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Extracts `IG`, `IID`, and `params_AbusePreventionHelper = [key, token, expiryDurationMs]`
 * from Bing Translator's HTML page.
 */
export function parseBingTranslatorPageTokens(html: string): {
  ig: string;
  iid: string;
  key: string;
  token: string;
  ttlMs: number;
} | null {
  if (!html || typeof html !== "string") return null;

  const igMatch = html.match(/IG\s*:\s*"([A-Za-z0-9_-]{8,})"/);
  const iidMatch = html.match(/data-iid="(translator\.\d+)"/i);
  const helperMatch = html.match(
    /params_AbusePreventionHelper\s*=\s*\[\s*(\d+)\s*,\s*"([^"]+)"\s*(?:,\s*(\d+))?\s*\]/
  );

  if (!helperMatch) return null;
  const key = helperMatch[1]?.trim() ?? "";
  const token = helperMatch[2]?.trim() ?? "";
  const rawTtl = helperMatch[3] ? Number(helperMatch[3]) : FALLBACK_WEB_TTL_MS;
  const ttlMs =
    Number.isFinite(rawTtl) && rawTtl >= 60_000 && rawTtl <= 24 * 60 * 60_000
      ? rawTtl
      : FALLBACK_WEB_TTL_MS;

  if (!key || !token) return null;

  return {
    ig: igMatch?.[1]?.trim() ?? "",
    iid: iidMatch?.[1]?.trim() ?? "translator.5023",
    key,
    token,
    ttlMs,
  };
}

export function extractSetCookieHeaderValue(headers: Headers): string {
  const anyHeaders = headers as Headers & { getSetCookie?: () => string[] };
  const rawList: string[] =
    typeof anyHeaders.getSetCookie === "function"
      ? anyHeaders.getSetCookie()
      : (() => {
          const single = headers.get("set-cookie");
          return single ? single.split(/,(?=[^;,=\s]+=[^;,]+)/) : [];
        })();

  const pairs: string[] = [];
  for (const item of rawList) {
    const first = item.split(";")[0]?.trim();
    if (first && first.includes("=")) {
      pairs.push(first);
    }
  }
  return pairs.join("; ");
}

/**
 * Normalizes a Hibi/ISO language code into the exact code expected by Microsoft/Bing Translator API v3.
 */
export function normalizeBingLanguageCode(rawCode?: string | null): string {
  const code = (rawCode ?? "").trim();
  if (!code || code.toLowerCase() === "auto" || code.toLowerCase() === "auto-detect") {
    return "";
  }
  const lower = code.toLowerCase();
  if (lower === "zh-cn" || lower === "zh" || lower === "zh-hans" || lower === "chs") {
    return "zh-Hans";
  }
  if (lower === "zh-tw" || lower === "zh-hk" || lower === "zh-hant" || lower === "cht") {
    return "zh-Hant";
  }
  if (lower === "pt-br" || lower === "pt") return "pt";
  if (lower === "pt-pt") return "pt-pt";
  if (lower === "no" || lower === "nb") return "nb";
  if (lower === "iw") return "he";
  if (lower === "tl") return "fil";
  if (lower === "sr") return "sr-Cyrl";
  return lower.split("-")[0] || lower;
}

/**
 * Checks whether an HTTP status or Bing JSON payload indicates an expired/rejected auth token
 * that should trigger an automatic re-auth cycle.
 */
export function isBingAuthFailure(status: number, bodyText: string): boolean {
  if (status === 401 || status === 403) return true;
  if (!bodyText || !bodyText.trim()) return status >= 400;
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const statusCode = Number(rec.statusCode);
      if (statusCode === 205 || statusCode === 401 || statusCode === 403) return true;
      if (rec.error && typeof rec.error === "object") {
        const errCode = Number((rec.error as Record<string, unknown>).code);
        if (errCode === 401000 || errCode === 401001 || errCode === 403000) return true;
      }
    }
  } catch {
    // Non-JSON response on 200 can also mean auth wall HTML
    if (/^\s*<(!doctype|html)/i.test(bodyText)) return true;
  }
  return false;
}

/**
 * Manages Bing / Microsoft Translator authentication tokens with:
 * - Edge JWT Bearer token (`edge.microsoft.com/translate/auth`) with parsed `exp` claim
 * - Bing Web session token (`www.bing.com/translator` `IG`, `BingKey`, `BingToken`, `Cookie`)
 * - Single-flight deduplication across concurrent requests
 * - Proactive expiry refresh (60s before expiration)
 * - Automatic reactive re-auth (`executeWithAutoReauth`) on 401/403/205/auth errors
 */
export class BingAuthManager {
  private edgeToken: BingEdgeToken | null = null;
  private webSession: BingWebSession | null = null;
  private edgeInFlight: Promise<BingEdgeToken> | null = null;
  private webInFlight: Promise<BingWebSession> | null = null;
  private refreshCount = 0;
  private reauthCount = 0;
  private lastRefreshAt: string | null = null;
  private lastError: string | null = null;
  private readonly defaultNow: () => number;
  private readonly defaultFetch?: FetchLike;

  constructor(options: { now?: () => number; fetchImpl?: FetchLike } = {}) {
    this.defaultNow = options.now ?? (() => Date.now());
    this.defaultFetch = options.fetchImpl;
  }

  public isEdgeTokenFresh(nowMs: number = this.defaultNow()): boolean {
    if (!this.edgeToken) return false;
    return nowMs + PROACTIVE_REFRESH_MARGIN_MS < this.edgeToken.expiresAt;
  }

  public isWebSessionFresh(
    host: "www.bing.com" | "cn.bing.com",
    nowMs: number = this.defaultNow()
  ): boolean {
    if (!this.webSession || this.webSession.host !== host) return false;
    return nowMs + PROACTIVE_REFRESH_MARGIN_MS < this.webSession.expiresAt;
  }

  public invalidateEdgeToken(): void {
    this.edgeToken = null;
  }

  public invalidateWebSession(): void {
    this.webSession = null;
  }

  public invalidateAll(): void {
    this.edgeToken = null;
    this.webSession = null;
  }

  public async getEdgeToken(options: {
    forceRefresh?: boolean;
    fetchImpl?: FetchLike;
    resilience?: Partial<ResiliencePolicyConfig>;
    signal?: AbortSignal;
    now?: () => number;
  } = {}): Promise<BingEdgeToken> {
    const now = options.now ?? this.defaultNow;
    const cached = this.edgeToken;
    if (!options.forceRefresh && cached && this.isEdgeTokenFresh(now())) {
      return cached;
    }

    if (this.edgeInFlight) {
      return this.edgeInFlight;
    }

    const fetchPromise = (async (): Promise<BingEdgeToken> => {
      try {
        const fetched = await resilientFetch(
          EDGE_AUTH_URL,
          {
            method: "GET",
            headers: {
              Accept: "text/plain, */*",
              "User-Agent": DEFAULT_USER_AGENT,
            },
          },
          {
            fetchImpl: options.fetchImpl ?? this.defaultFetch,
            signal: options.signal,
            now,
            policy: {
              timeoutMs: 10_000,
              maxRetries: 2,
              ...(options.resilience ?? {}),
            },
            circuitKey: "bing:auth",
            pacerKey: "bing",
          }
        );

        const jwt = (await fetched.response.text()).trim();
        if (!fetched.response.ok || jwt.split(".").length < 3) {
          throw new Error(`Failed to obtain Bing Edge JWT token (HTTP ${fetched.response.status}).`);
        }

        const fetchedAt = now();
        const parsedExp = parseJwtExpiryMs(jwt);
        const expiresAt =
          parsedExp !== null && parsedExp > fetchedAt + 30_000
            ? parsedExp
            : fetchedAt + FALLBACK_EDGE_TTL_MS;

        const tokenObj: BingEdgeToken = { jwt, fetchedAt, expiresAt };
        this.edgeToken = tokenObj;
        this.refreshCount += 1;
        this.lastRefreshAt = new Date(fetchedAt).toISOString();
        this.lastError = null;
        return tokenObj;
      } catch (err: unknown) {
        this.lastError = err instanceof Error ? err.message : String(err);
        throw err;
      } finally {
        this.edgeInFlight = null;
      }
    })();

    this.edgeInFlight = fetchPromise;
    return fetchPromise;
  }

  public async getWebSession(options: {
    preferredDomain?: string;
    forceRefresh?: boolean;
    fetchImpl?: FetchLike;
    resilience?: Partial<ResiliencePolicyConfig>;
    signal?: AbortSignal;
    now?: () => number;
  } = {}): Promise<BingWebSession> {
    const now = options.now ?? this.defaultNow;
    const host: "www.bing.com" | "cn.bing.com" =
      (options.preferredDomain ?? "").trim().toLowerCase() === "cn"
        ? "cn.bing.com"
        : "www.bing.com";

    const cached = this.webSession;
    if (!options.forceRefresh && cached && this.isWebSessionFresh(host, now())) {
      return cached;
    }

    if (this.webInFlight) {
      return this.webInFlight;
    }

    const fetchPromise = (async (): Promise<BingWebSession> => {
      try {
        const url = `https://${host}/translator`;
        const fetched = await resilientFetch(
          url,
          {
            method: "GET",
            headers: {
              Accept: "text/html,application/xhtml+xml",
              "User-Agent": DEFAULT_USER_AGENT,
            },
          },
          {
            fetchImpl: options.fetchImpl ?? this.defaultFetch,
            signal: options.signal,
            now,
            policy: {
              timeoutMs: 12_000,
              maxRetries: 1,
              ...(options.resilience ?? {}),
            },
            circuitKey: "bing:web-auth",
            pacerKey: "bing",
          }
        );

        const cookie = extractSetCookieHeaderValue(fetched.response.headers);
        const html = await fetched.response.text();
        if (!fetched.response.ok) {
          throw new Error(`Failed to obtain Bing Translator web session (HTTP ${fetched.response.status}).`);
        }

        const parsed = parseBingTranslatorPageTokens(html);
        if (!parsed) {
          throw new Error("Could not extract params_AbusePreventionHelper from the Bing page.");
        }

        const fetchedAt = now();
        const session: BingWebSession = {
          host,
          ig: parsed.ig,
          iid: parsed.iid,
          key: parsed.key,
          token: parsed.token,
          cookie,
          fetchedAt,
          expiresAt: fetchedAt + parsed.ttlMs,
        };
        this.webSession = session;
        this.refreshCount += 1;
        this.lastRefreshAt = new Date(fetchedAt).toISOString();
        this.lastError = null;
        return session;
      } catch (err: unknown) {
        this.lastError = err instanceof Error ? err.message : String(err);
        throw err;
      } finally {
        this.webInFlight = null;
      }
    })();

    this.webInFlight = fetchPromise;
    return fetchPromise;
  }

  /**
   * Translates text via Bing Edge Cognitive API with automatic JWT acquisition and
   * transparent single-retry re-auth whenever the upstream rejects a stale/expired token.
   */
  public async translateWithAutoReauth(params: {
    text: string;
    fromCode?: string | null;
    toCode: string;
    fetchImpl?: FetchLike;
    resilience?: Partial<ResiliencePolicyConfig>;
    signal?: AbortSignal;
    now?: () => number;
  }): Promise<BingTranslateResult> {
    const now = params.now ?? this.defaultNow;
    const started = now();
    const fromNorm = normalizeBingLanguageCode(params.fromCode);
    const toNorm = normalizeBingLanguageCode(params.toCode) || "en";

    const query = new URLSearchParams({
      "api-version": "3.0",
      to: toNorm,
      includeSentenceLength: "true",
    });
    if (fromNorm) {
      query.set("from", fromNorm);
    }
    const endpoint = `${EDGE_TRANSLATE_BASE}?${query.toString()}`;
    const payload = JSON.stringify([{ Text: params.text }]);

    let reauthenticated = false;

    for (let authAttempt = 0; authAttempt < 2; authAttempt++) {
      const token = await this.getEdgeToken({
        forceRefresh: authAttempt > 0,
        fetchImpl: params.fetchImpl,
        resilience: params.resilience,
        signal: params.signal,
        now,
      });

      const fetched = await resilientFetch(
        endpoint,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token.jwt}`,
            "Content-Type": "application/json; charset=utf-8",
            Accept: "application/json",
            "User-Agent": DEFAULT_USER_AGENT,
          },
          body: payload,
        },
        {
          fetchImpl: params.fetchImpl ?? this.defaultFetch,
          signal: params.signal,
          now,
          policy: {
            timeoutMs: 15_000,
            maxRetries: 2,
            ...(params.resilience ?? {}),
          },
          circuitKey: "native:5",
          pacerKey: "bing",
        }
      );

      const bodyText = await fetched.response.text();
      if (isBingAuthFailure(fetched.response.status, bodyText) && authAttempt === 0) {
        this.invalidateEdgeToken();
        this.reauthCount += 1;
        reauthenticated = true;
        continue;
      }

      if (!fetched.response.ok) {
        throw new Error(`Microsoft/Bing Translator returned HTTP ${fetched.response.status}.`);
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        throw new Error("Invalid JSON response from Microsoft/Bing Translator.");
      }

      if (!Array.isArray(parsed) || parsed.length === 0 || !parsed[0] || typeof parsed[0] !== "object") {
        throw new Error("Microsoft/Bing Translator returned no translations.");
      }

      const first = parsed[0] as {
        detectedLanguage?: { language?: unknown };
        translations?: Array<{ text?: unknown }>;
      };
      const translatedText =
        Array.isArray(first.translations) && typeof first.translations[0]?.text === "string"
          ? first.translations[0].text
          : "";
      const detectedLang =
        typeof first.detectedLanguage?.language === "string"
          ? first.detectedLanguage.language
          : null;

      if (!translatedText.trim()) {
        throw new Error("Microsoft/Bing Translator returned empty text.");
      }

      return {
        translation: translatedText,
        detectedLanguageCode: detectedLang,
        mode: "edge-jwt",
        reauthenticated,
        elapsedMs: Math.max(1, now() - started),
      };
    }

    throw new Error("Microsoft/Bing Translator automatic authentication failed after re-auth.");
  }

  public getStatus(nowFn?: () => number): BingAuthStatusSnapshot {
    const ts = (nowFn ?? this.defaultNow)();
    const edgeRem =
      this.edgeToken && this.edgeToken.expiresAt > ts
        ? Math.max(0, Math.floor((this.edgeToken.expiresAt - ts) / 1000))
        : null;
    const webRem =
      this.webSession && this.webSession.expiresAt > ts
        ? Math.max(0, Math.floor((this.webSession.expiresAt - ts) / 1000))
        : null;

    return {
      hasEdgeToken: edgeRem !== null && edgeRem > 0,
      edgeExpiresInSec: edgeRem,
      hasWebSession: webRem !== null && webRem > 0,
      webExpiresInSec: webRem,
      webHost: this.webSession?.host ?? null,
      refreshCount: this.refreshCount,
      reauthCount: this.reauthCount,
      lastRefreshAt: this.lastRefreshAt,
      lastError: this.lastError,
    };
  }
}

export const sharedBingAuthManager = new BingAuthManager();
