import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import {
  ResilientHttpError,
  extractRetryAfterMs,
  resilientFetch,
  sharedCircuitBreaker,
} from "../../src/lib/resilience/retryPolicy";
import type { ResiliencePolicyConfig } from "../../src/lib/resilience/resilienceConfig";
import { resolveTimeoutForUrl } from "../../src/lib/resilience/hostTimeout";
import {
  evaluateHealthStatus,
  validateProbeUrl,
  type ServiceHealthReport,
} from "../../src/lib/resilience/healthCheck";
import {
  inspectGoogleFreeResponse,
  sharedGoogleFreeHealth,
} from "../../src/lib/resilience/googleFreeHealth";
import { sharedBingAuthManager } from "./bingAuthManager";
import { translateWithDeepLFreeOneshot } from "./deeplFreeOneshot";
import {
  MYMEMORY_SERVICE_ID,
  probeMyMemoryHealth,
  translateWithMyMemory,
} from "./myMemoryService";
import {
  LIBRETRANSLATE_SERVICE_ID,
  probeLibreTranslateHealth,
  translateWithLibreTranslate,
} from "./libreTranslateService";

export const CAP_TRANSLATE = 1;
export const CAP_DETECT_LANGUAGE = 2;
export const CAP_LISTEN = 4;
export const CAP_DICTIONARY = 8;

export interface LegacyServiceMeta {
  id: number;
  folder_name: string;
  name: string;
  info: string;
  capabilities: number;
  icon_data_url: string | null;
  supported_languages: boolean[];
}

export interface LegacyTranslationOutput {
  service_id: number;
  service_name: string;
  translation: string;
  source_language: number;
  target_language: number;
  data: string;
  service_link: string;
  error: string | null;
}

interface DiscoveredLegacyService {
  meta: LegacyServiceMeta;
  scriptPath: string;
}

interface JsRequestData {
  method: number;
  uri: string;
  data: string;
  headers: string;
  codepage: number;
  responseHandler: string;
}

interface JsResponseData {
  translation: string;
  sourceLanguage: number;
  translationLanguage: number;
  data: string;
  nextRequestHandler: string;
}

const ES5_SHIM = `
if (!String.prototype.substr) {
  String.prototype.substr = function(start, len) {
    var s = String(this), n = s.length;
    var i = start < 0 ? Math.max(n + start, 0) : Math.min(start, n);
    var l = len === undefined ? n - i : Math.max(0, Math.min(len, n - i));
    return s.slice(i, i + l);
  };
}
if (typeof escape !== "function") {
  escape = function(str) {
    var s = String(str), out = "", safe = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@*_+-./";
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 128 && safe.indexOf(s.charAt(i)) !== -1) out += s.charAt(i);
      else if (c < 256) out += "%" + ("00" + c.toString(16).toUpperCase()).slice(-2);
      else out += "%u" + ("0000" + c.toString(16).toUpperCase()).slice(-4);
    }
    return out;
  };
}
if (typeof unescape !== "function") {
  unescape = function(str) {
    return String(str).replace(/%u([0-9A-Fa-f]{4})|%([0-9A-Fa-f]{2})/g, function(_, u4, u2) {
      return String.fromCharCode(parseInt(u4 || u2, 16));
    });
  };
}
`;

const SAFE_PARSE_JSON = `
var __origParseJSON = parseJSON;
parseJSON = function(a) {
  if (typeof a !== "string") return null;
  var t = a.replace(/^\\s+/, "");
  if (!t || t.charAt(0) === "<") return null;
  try { return JSON.parse(a); } catch (_) {
    try { return __origParseJSON(a); } catch (e) { return null; }
  }
};
`;

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function createServiceVmContext(
  commonJs: string,
  serviceJs: string,
  preferredDomain = "com",
  uiLangCode = "pt-BR"
): vm.Context {
  const sandbox: Record<string, unknown> = {
    Utils: {
      md5: (input: string) =>
        crypto.createHash("md5").update(String(input ?? ""), "utf8").digest("hex"),
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(ES5_SHIM, ctx, { timeout: 500 });
  vm.runInContext(commonJs, ctx, { timeout: 500 });
  vm.runInContext(serviceJs, ctx, { timeout: 500 });
  vm.runInContext(SAFE_PARSE_JSON, ctx, { timeout: 500 });

  const dom = preferredDomain.trim() || "com";
  const opts: [string, string][] = [
    ["LanguageCode", uiLangCode],
    ["PreferredDomain", dom],
    ["GoogleDomain", dom],
    ["GoogleTkk", "440610.3037069800"],
    ["IG", ""],
    ["BingToken", ""],
    ["BingKey", ""],
    ["BingCookie", ""],
    ["YandexAppId", ""],
    ["PromtPaft", ""],
    ["PromtCookie", ""],
    ["PromtXsrf", ""],
    ["BaiduCookie", ""],
    ["BaiduGtk", ""],
    ["BaiduToken", ""],
  ];
  for (const [k, v] of opts) {
    vm.runInContext(`addOption(${JSON.stringify(k)}, ${JSON.stringify(v)});`, ctx, {
      timeout: 200,
    });
  }
  return ctx;
}

let cachedServices: DiscoveredLegacyService[] | null = null;
let cachedCommonJs: string | null = null;
let cachedLanguagesMap: Map<number, string> | null = null;
let cachedCodeToLangIdMap: Map<string, number> | null = null;

function readLanguagesIndex(assetsDir: string): {
  idToCode: Map<number, string>;
  codeToId: Map<string, number>;
} {
  if (cachedLanguagesMap && cachedCodeToLangIdMap) {
    return { idToCode: cachedLanguagesMap, codeToId: cachedCodeToLangIdMap };
  }
  const idToCode = new Map<number, string>();
  const codeToId = new Map<string, number>();
  const p = path.resolve(assetsDir, "languages.json");
  if (fs.existsSync(p)) {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(p, "utf8"));
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item && typeof item === "object") {
            const rec = item as { id?: unknown; code?: unknown };
            const id = Number(rec.id);
            const code = typeof rec.code === "string" ? rec.code.trim() : "";
            if (Number.isFinite(id) && code) {
              idToCode.set(id, code);
              const lower = code.toLowerCase();
              if (!codeToId.has(lower)) codeToId.set(lower, id);
              const base = lower.split("-")[0];
              if (base && !codeToId.has(base)) codeToId.set(base, id);
            }
          }
        }
      }
    } catch {
      // ignore malformed languages.json
    }
  }
  cachedLanguagesMap = idToCode;
  cachedCodeToLangIdMap = codeToId;
  return { idToCode, codeToId };
}

function readCommonJs(assetsDir: string): string {
  if (cachedCommonJs !== null) return cachedCommonJs;
  const p = path.resolve(assetsDir, "Services", "Common.js");
  cachedCommonJs = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  return cachedCommonJs;
}

export function discoverLegacyServices(assetsDir: string): DiscoveredLegacyService[] {
  if (cachedServices) return cachedServices;

  const servicesRoot = path.resolve(assetsDir, "Services");
  if (!fs.existsSync(servicesRoot)) return [];

  const commonJs = readCommonJs(assetsDir);
  if (!commonJs) return [];

  const entries = fs.readdirSync(servicesRoot, { withFileTypes: true });
  const list: DiscoveredLegacyService[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(servicesRoot, entry.name);
    const scriptPath = path.join(dir, "Service.js");
    if (!fs.existsSync(scriptPath)) continue;

    const icoPath = path.join(dir, "Service.ico");
    let iconDataUrl: string | null = null;
    if (fs.existsSync(icoPath)) {
      try {
        const buf = fs.readFileSync(icoPath);
        iconDataUrl = `data:image/x-icon;base64,${buf.toString("base64")}`;
      } catch {
        iconDataUrl = null;
      }
    }

    try {
      const serviceJs = fs.readFileSync(scriptPath, "utf8");
      const ctx = createServiceVmContext(commonJs, serviceJs);
      const rawHeader = String(vm.runInContext("JSON.stringify(serviceHeader())", ctx, { timeout: 500 }) || "{}");
      const rawLangs = String(
        vm.runInContext(
          "JSON.stringify((SupportedLanguages || []).map(function(v){ return v !== -1; }))",
          ctx,
          { timeout: 500 }
        ) || "[]"
      );

      const header = JSON.parse(rawHeader) as {
        id?: number;
        name?: string;
        info?: string;
        capabilities?: number;
      };
      const supported = JSON.parse(rawLangs) as boolean[];

      list.push({
        scriptPath,
        meta: {
          id: Number(header.id || 0),
          folder_name: entry.name,
          name: String(header.name || entry.name),
          info: String(header.info || ""),
          capabilities: Number(header.capabilities || 0),
          icon_data_url: iconDataUrl,
          supported_languages: Array.isArray(supported) ? supported : [],
        },
      });
    } catch {
      // Skip malformed plugin rather than breaking startup
    }
  }

  list.sort((a, b) => a.meta.id - b.meta.id);
  cachedServices = list;
  return list;
}

export function getAllLegacyServiceMetas(assetsDir: string): LegacyServiceMeta[] {
  return discoverLegacyServices(assetsDir).map((s) => s.meta);
}

/**
 * Sanitizes third-party dictionary HTML so it is safe to display inside a sandboxed container.
 */
export function sanitizeLegacyDictionaryHtml(html: string): string {
  if (!html) return "";
  return html
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<object[\s\S]*?>[\s\S]*?<\/object>/gi, "")
    .replace(/<embed[\s\S]*?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/href\s*=\s*(["'])\s*javascript:[^"']*\1/gi, 'href="#"')
    .replace(/src\s*=\s*(["'])\s*javascript:[^"']*\1/gi, "");
}

function buildRequestUrl(host: string, uri: string): string {
  const trimmedUri = (uri || "").trim();
  if (/^https?:\/\//i.test(trimmedUri)) {
    return trimmedUri;
  }
  const cleanHost = (host || "").trim();
  const base = /^https?:\/\//i.test(cleanHost) ? cleanHost : `https://${cleanHost}`;
  const normalizedBase = base.replace(/\/+$/, "");
  const normalizedUri = trimmedUri.startsWith("/") ? trimmedUri : `/${trimmedUri}`;
  return `${normalizedBase}${normalizedUri}`;
}

function parseRawHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": DEFAULT_USER_AGENT,
  };
  for (const line of (raw || "").split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (!key || !val) continue;
    const lower = key.toLowerCase();
    // Skip hop-by-hop or encoding headers managed by Node fetch
    if (lower === "accept-encoding" || lower === "content-length" || lower === "host") {
      continue;
    }
    headers[key] = val;
  }
  return headers;
}

function decodeBufferByCodepage(buf: Buffer, codepage: number): string {
  if (codepage === 1251) {
    try {
      return new TextDecoder("windows-1251").decode(buf);
    } catch {
      return buf.toString("utf8");
    }
  }
  if (codepage === 28591) {
    try {
      return new TextDecoder("iso-8859-1").decode(buf);
    } catch {
      return buf.toString("utf8");
    }
  }
  return buf.toString("utf8");
}

function callVmRequestFn(
  ctx: vm.Context,
  fnName: string,
  args: unknown[]
): JsRequestData | null {
  const serializedArgs = args.map((a) => JSON.stringify(a)).join(", ");
  const raw = String(
    vm.runInContext(
      `JSON.stringify((function(){ var r = ${fnName}(${serializedArgs}); return r || null; })())`,
      ctx,
      { timeout: 600 }
    ) || "null"
  );
  const parsed = JSON.parse(raw) as Partial<JsRequestData> | null;
  if (!parsed || !parsed.uri) return null;
  return {
    method: Number(parsed.method ?? 1),
    uri: String(parsed.uri ?? ""),
    data: String(parsed.data ?? ""),
    headers: String(parsed.headers ?? ""),
    codepage: Number(parsed.codepage ?? 65001),
    responseHandler: String(parsed.responseHandler ?? ""),
  };
}

function callVmResponseFn(
  ctx: vm.Context,
  fnName: string,
  source: string,
  body: string,
  fromLang: number,
  toLang: number
): JsResponseData {
  const raw = String(
    vm.runInContext(
      `JSON.stringify((function(){ var r = ${fnName}(${JSON.stringify(source)}, ${JSON.stringify(
        body
      )}, ${Number(fromLang)}, ${Number(toLang)}); return r || {}; })())`,
      ctx,
      { timeout: 1000 }
    ) || "{}"
  );
  const parsed = JSON.parse(raw) as Partial<JsResponseData>;
  return {
    translation: String(parsed.translation ?? ""),
    sourceLanguage: Number(parsed.sourceLanguage ?? fromLang),
    translationLanguage: Number(parsed.translationLanguage ?? toLang),
    data: String(parsed.data ?? ""),
    nextRequestHandler: String(parsed.nextRequestHandler ?? ""),
  };
}

export async function runLegacyService(
  assetsDir: string,
  params: {
    serviceId: number;
    text: string;
    fromLang: number;
    toLang: number;
    capability: number;
    preferredDomain?: string;
    uiLangCode?: string;
    resilience?: Partial<ResiliencePolicyConfig>;
    myMemoryEmail?: string;
    libreTranslateUrl?: string;
    libreTranslateApiKey?: string;
  }
): Promise<LegacyTranslationOutput> {
  const services = discoverLegacyServices(assetsDir);
  const entry = services.find((s) => s.meta.id === params.serviceId);
  if (!entry) {
    throw new Error(`Service not found (id ${params.serviceId}).`);
  }

  const commonJs = readCommonJs(assetsDir);
  const serviceJs = fs.readFileSync(entry.scriptPath, "utf8");
  const ctx = createServiceVmContext(
    commonJs,
    serviceJs,
    params.preferredDomain || "com",
    params.uiLangCode || "pt-BR"
  );

  try {
    vm.runInContext("if (typeof yandexModel !== 'undefined') { yandexModel = null; }", ctx, {
      timeout: 200,
    });
  } catch {
    // ignore
  }

  const isDict = params.capability === CAP_DICTIONARY;
  const { idToCode, codeToId } = readLanguagesIndex(assetsDir);
  const fromCode = idToCode.get(params.fromLang) ?? "auto";
  const toCode = idToCode.get(params.toLang) ?? "en";

  const link = String(
    vm.runInContext(
      `(typeof serviceLink === 'function') ? String(serviceLink(${JSON.stringify(
        params.text
      )}, ${params.fromLang}, ${params.toLang}, ${isDict}) || '') : ''`,
      ctx,
      { timeout: 300 }
    ) || ""
  );

  // 1. Modern DeepL Free Oneshot (LMT_handle_texts with authentic i-count timestamp & JSON-RPC spacing)
  if (!isDict && (entry.meta.id === 31 || entry.meta.folder_name.toLowerCase() === "deepl")) {
    try {
      const oneshot = await translateWithDeepLFreeOneshot({
        text: params.text,
        sourceLang: fromCode,
        targetLang: toCode,
        resilience: params.resilience,
      });
      const detId =
        codeToId.get(oneshot.detectedSourceLang.toLowerCase()) ??
        codeToId.get(oneshot.detectedSourceLang.toLowerCase().split("-")[0]) ??
        params.fromLang;
      return {
        service_id: entry.meta.id,
        service_name: entry.meta.name,
        translation: oneshot.translation,
        source_language: params.fromLang > 1 ? params.fromLang : detId,
        target_language: params.toLang,
        data: oneshot.alternatives.length > 0 ? oneshot.alternatives.join(" · ") : "",
        service_link: link,
        error: null,
      };
    } catch {
      // Fall through to legacy VM runner below as secondary fallback
    }
  }

  // 1b. Native MyMemory Translation Memory + MT engine (#32) with UTF-8 byte-safe chunking
  if (!isDict && (entry.meta.id === MYMEMORY_SERVICE_ID || entry.meta.folder_name.toLowerCase() === "mymemory")) {
    try {
      const mmOut = await translateWithMyMemory({
        text: params.text,
        sourceLang: fromCode,
        targetLang: toCode,
        email: params.myMemoryEmail,
        resilience: params.resilience,
      });
      const detLower = mmOut.detectedSourceLang.toLowerCase();
      const detId =
        (detLower ? codeToId.get(detLower) ?? codeToId.get(detLower.split("-")[0]) : undefined) ??
        params.fromLang;
      const metaParts: string[] = [];
      if (mmOut.alternatives.length > 0) {
        metaParts.push(mmOut.alternatives.join(" · "));
      }
      if (mmOut.chunksProcessed > 1) {
        metaParts.push(`${mmOut.chunksProcessed} blocos`);
      }
      return {
        service_id: entry.meta.id,
        service_name: entry.meta.name,
        translation: mmOut.translation,
        source_language: params.fromLang > 1 ? params.fromLang : detId,
        target_language: params.toLang,
        data: metaParts.join(" · "),
        service_link: link,
        error: null,
      };
    } catch (err: unknown) {
      return {
        service_id: entry.meta.id,
        service_name: entry.meta.name,
        translation: "",
        source_language: params.fromLang,
        target_language: params.toLang,
        data: "",
        service_link: link,
        error: err instanceof Error ? err.message : "Failed to translate with MyMemory.",
      };
    }
  }

  // 1c. Native LibreTranslate (Argos Translate) engine (#33) with self-hosted URL & public mirror failover
  if (
    !isDict &&
    (entry.meta.id === LIBRETRANSLATE_SERVICE_ID ||
      entry.meta.folder_name.toLowerCase() === "libretranslate")
  ) {
    try {
      const ltOut = await translateWithLibreTranslate({
        text: params.text,
        sourceLang: fromCode,
        targetLang: toCode,
        baseUrl: params.libreTranslateUrl,
        apiKey: params.libreTranslateApiKey,
        resilience: params.resilience,
      });
      const detLower = ltOut.detectedSourceLang.toLowerCase();
      const detId =
        (detLower ? codeToId.get(detLower) ?? codeToId.get(detLower.split("-")[0]) : undefined) ??
        params.fromLang;
      let hostLabel = "";
      try {
        hostLabel = new URL(ltOut.instanceUrl).host;
      } catch {
        hostLabel = ltOut.instanceUrl;
      }
      const metaParts: string[] = [];
      if (hostLabel) metaParts.push(hostLabel);
      if (ltOut.alternatives.length > 0) {
        metaParts.push(ltOut.alternatives.join(" · "));
      }
      const ltLink = ltOut.instanceUrl
        ? `${ltOut.instanceUrl.replace(/\/+$/, "")}/?source=${encodeURIComponent(
            fromCode || "auto"
          )}&target=${encodeURIComponent(toCode || "en")}&q=${encodeURIComponent(
            params.text.slice(0, 1200)
          )}`
        : link;
      return {
        service_id: entry.meta.id,
        service_name: entry.meta.name,
        translation: ltOut.translation,
        source_language: params.fromLang > 1 ? params.fromLang : detId,
        target_language: params.toLang,
        data: metaParts.join(" · "),
        service_link: ltLink,
        error: null,
      };
    } catch (err: unknown) {
      return {
        service_id: entry.meta.id,
        service_name: entry.meta.name,
        translation: "",
        source_language: params.fromLang,
        target_language: params.toLang,
        data: "",
        service_link: link,
        error: err instanceof Error ? err.message : "Failed to translate with LibreTranslate.",
      };
    }
  }

  // 2. Modern Microsoft / Bing Translator with BingAuthManager (Edge JWT + automatic 401/403 re-auth)
  if (!isDict && (entry.meta.id === 5 || entry.meta.folder_name.toLowerCase().includes("microsoft"))) {
    try {
      const bingOut = await sharedBingAuthManager.translateWithAutoReauth({
        text: params.text,
        fromCode,
        toCode,
        resilience: params.resilience,
      });
      const detId = bingOut.detectedLanguageCode
        ? codeToId.get(bingOut.detectedLanguageCode.toLowerCase()) ??
          codeToId.get(bingOut.detectedLanguageCode.toLowerCase().split("-")[0]) ??
          params.fromLang
        : params.fromLang;
      return {
        service_id: entry.meta.id,
        service_name: entry.meta.name,
        translation: bingOut.translation,
        source_language: params.fromLang > 1 ? params.fromLang : detId,
        target_language: params.toLang,
        data: bingOut.reauthenticated ? "BingAuth: automatic re-auth" : "",
        service_link: link,
        error: null,
      };
    } catch {
      // Hydrate fresh Bing Web Session (IG / BingKey / BingToken / BingCookie) for legacy fallback
      try {
        const webSession = await sharedBingAuthManager.getWebSession({
          preferredDomain: params.preferredDomain,
          resilience: params.resilience,
        });
        const bingPairs: Array<[string, string]> = [
          ["IG", webSession.ig],
          ["BingKey", webSession.key],
          ["BingToken", webSession.token],
          ["BingCookie", webSession.cookie],
        ];
        for (const [k, v] of bingPairs) {
          vm.runInContext(`addOption(${JSON.stringify(k)}, ${JSON.stringify(v)});`, ctx, {
            timeout: 200,
          });
        }
      } catch {
        // Proceed with legacy path error reporting
      }
    }
  }

  // 3. Google Translate Free Endpoint Health-Check & Automatic Bypass
  const isGoogleTranslate = !isDict && entry.meta.id === 1;
  let googleSelectedHost: string | null = null;
  if (isGoogleTranslate) {
    const decision = sharedGoogleFreeHealth.shouldBypass(params.preferredDomain);
    if (decision.bypass) {
      // Bypass blocked Google free endpoint immediately via BingAuthManager
      try {
        const bypassRes = await sharedBingAuthManager.translateWithAutoReauth({
          text: params.text,
          fromCode,
          toCode,
          resilience: params.resilience,
        });
        const detId = bypassRes.detectedLanguageCode
          ? codeToId.get(bypassRes.detectedLanguageCode.toLowerCase()) ?? params.fromLang
          : params.fromLang;
        return {
          service_id: entry.meta.id,
          service_name: entry.meta.name,
          translation: bypassRes.translation,
          source_language: params.fromLang > 1 ? params.fromLang : detId,
          target_language: params.toLang,
          data: `Google Free bypass active (${decision.reason ?? "cooldown"}) → Bing`,
          service_link: link,
          error: null,
        };
      } catch {
        return {
          service_id: entry.meta.id,
          service_name: entry.meta.name,
          translation: "",
          source_language: params.fromLang,
          target_language: params.toLang,
          data: "",
          service_link: link,
          error: `Google free endpoint is temporarily bypassed (${decision.reason ?? "rate limit/CAPTCHA"}). Wait for cooldown or switch engines.`,
        };
      }
    }
    googleSelectedHost = decision.recommendedHost;
  }

  const initialReqFn = isDict ? "serviceDictionaryRequest" : "serviceTranslateRequest";
  const initialRespFn = isDict ? "serviceDictionaryResponse" : "serviceTranslateResponse";

  const vmHost = String(
    vm.runInContext(
      `(typeof serviceHost === 'function') ? String(serviceHost(${params.capability}, ${params.fromLang}, ${params.toLang}) || '') : ''`,
      ctx,
      { timeout: 300 }
    ) || ""
  );
  const host =
    isGoogleTranslate && googleSelectedHost && !googleSelectedHost.startsWith("clients5.")
      ? `https://${googleSelectedHost}`
      : vmHost;

  let currentReq = callVmRequestFn(ctx, initialReqFn, [
    params.text,
    params.fromLang,
    params.toLang,
  ]);

  if (!currentReq) {
    return {
      service_id: entry.meta.id,
      service_name: entry.meta.name,
      translation: "",
      source_language: params.fromLang,
      target_language: params.toLang,
      data: "",
      service_link: link,
      error: `${entry.meta.name} does not support this language pair or request.`,
    };
  }

  let currentHandler = currentReq.responseHandler || initialRespFn;
  let combinedTranslation = "";
  let detectedFrom = params.fromLang;
  let finalTo = params.toLang;
  let lastData = "";

  for (let step = 0; step < 6; step++) {
    const url = buildRequestUrl(host, currentReq.uri);
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
      throw new Error("Invalid service protocol.");
    }

    const headers = parseRawHeaders(currentReq.headers);
    const isPost = currentReq.method === 2;
    const stepStarted = Date.now();
    const fetched = await resilientFetch(
      parsedUrl.toString(),
      {
        method: isPost ? "POST" : "GET",
        headers,
        body: isPost ? currentReq.data : undefined,
      },
      {
        policy: {
          timeoutMs: 15_000,
          maxRetries: 2,
          ...(params.resilience ?? {}),
        },
        circuitKey: `native:${entry.meta.id}`,
        pacerKey: `native:${entry.meta.id}`,
      }
    );
    const res = fetched.response;

    const buf = Buffer.from(await res.arrayBuffer());
    const body = decodeBufferByCodepage(buf, currentReq.codepage);

    if (isGoogleTranslate) {
      const verdict = inspectGoogleFreeResponse({
        status: res.status,
        contentType: res.headers.get("content-type") ?? "",
        body,
      });
      if (verdict.ok) {
        sharedGoogleFreeHealth.recordSuccess(
          parsedUrl.hostname,
          Math.max(1, Date.now() - stepStarted),
          res.status
        );
      } else {
        sharedGoogleFreeHealth.recordFailure(parsedUrl.hostname, {
          reason: verdict.reason,
          httpStatus: res.status,
          isCaptchaOrRateLimit: verdict.isCaptchaOrBlocked,
          retryAfterMs: extractRetryAfterMs(res.headers),
        });
      }
    }

    const respData = callVmResponseFn(
      ctx,
      currentHandler,
      params.text,
      body,
      detectedFrom,
      finalTo
    );

    if (step === 0) {
      combinedTranslation = respData.translation;
      detectedFrom = respData.sourceLanguage || detectedFrom;
      finalTo = respData.translationLanguage || finalTo;
      lastData = respData.data;
    } else {
      if (respData.translation) {
        if (combinedTranslation && !combinedTranslation.endsWith("\n")) {
          combinedTranslation += "\n";
        }
        combinedTranslation += respData.translation;
      }
      if (respData.data) lastData = respData.data;
    }

    const nextFn = respData.nextRequestHandler.trim();
    if (!nextFn) break;

    currentReq = callVmRequestFn(ctx, nextFn, [params.text, detectedFrom, finalTo]);
    if (!currentReq) break;
    currentHandler = currentReq.responseHandler || initialRespFn;
  }

  let finalText = isDict
    ? sanitizeLegacyDictionaryHtml(combinedTranslation)
    : combinedTranslation.replace(/[\r\n]+$/, "");

  // Wikipedia's legacy mobile HTML layout changed; fall back to Wikipedia's official REST summary API
  if (isDict && !finalText.trim() && entry.meta.name.toLowerCase().includes("wikipedia")) {
    try {
      const langMatch = host.match(/^https:\/\/([a-z-]{2,12})\.(?:m\.)?wikipedia\.org/i);
      const wikiLang = langMatch ? langMatch[1].toLowerCase() : "en";
      const apiUrl = `https://${wikiLang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
        params.text.trim()
      )}`;
      const wikiFetched = await resilientFetch(
        apiUrl,
        {
          headers: {
            Accept: "application/json",
            "User-Agent": "HibiDictionary/1.0 (https://github.com/hibi-app)",
          },
        },
        {
          policy: {
            timeoutMs: 10_000,
            maxRetries: 1,
            ...(params.resilience ?? {}),
          },
          circuitKey: `native:${entry.meta.id}`,
        }
      );
      const wikiRes = wikiFetched.response;
      if (wikiRes.ok) {
        const data = (await wikiRes.json()) as {
          title?: string;
          description?: string;
          extract_html?: string;
          extract?: string;
          content_urls?: { desktop?: { page?: string } };
        };
        const titleEsc = String(data.title || params.text)
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
        const descEsc = String(data.description || "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
        const bodyHtml =
          data.extract_html ||
          `<p>${String(data.extract || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")}</p>`;
        const pageUrl = data.content_urls?.desktop?.page || "";
        if (pageUrl) lastData = pageUrl;
        const assembled = `<h2>${titleEsc}</h2>${
          descEsc ? `<p><em>${descEsc}</em></p>` : ""
        }${bodyHtml}`;
        finalText = sanitizeLegacyDictionaryHtml(assembled);
      }
    } catch {
      // Fall through to standard empty error
    }
  }

  const noData = !finalText.trim();

  return {
    service_id: entry.meta.id,
    service_name: entry.meta.name,
    translation: finalText,
    source_language: detectedFrom,
    target_language: finalTo,
    data: lastData,
    service_link: link,
    error: noData
      ? `${entry.meta.name} returned no data (may require a browser session or be temporarily unavailable). You can open the direct link or configure AI Web Search in Settings → Services.`
      : null,
  };
}

/**
 * Lightweight active health probe for any discovered native Hibi service.
 * Resolves the service's declared host via its sandboxed Service.js, validates against
 * SSRF blocklists, and checks reachability + latency + Retry-After + circuit state.
 */
export async function probeNativeServiceHealth(
  assetsDir: string,
  serviceId: number,
  options: {
    preferredDomain?: string;
    timeoutMs?: number;
    resilience?: Partial<ResiliencePolicyConfig>;
    myMemoryEmail?: string;
    libreTranslateUrl?: string;
    libreTranslateApiKey?: string;
  } = {}
): Promise<ServiceHealthReport> {
  const services = discoverLegacyServices(assetsDir);
  const entry = services.find((s) => s.meta.id === serviceId);
  const serviceKey = `native:${serviceId}`;
  const checkedAt = new Date().toISOString();

  if (!entry) {
    return {
      serviceKey,
      serviceId,
      label: `Service #${serviceId}`,
      kind: "native",
      status: "unhealthy",
      latencyMs: null,
      httpStatus: null,
      checkedAt,
      lastSuccessAt: null,
      consecutiveFailures: 1,
      retryAfterMs: null,
      retryAfterUntil: null,
      circuitState: "closed",
      attempts: 0,
      message: "Native service not found.",
    };
  }

  // Deep functional health probe for Google Translate free endpoints (detects CAPTCHA/429 & activates bypass)
  if (entry.meta.id === 1) {
    const gSnap = await sharedGoogleFreeHealth.probe({
      preferredDomain: options.preferredDomain,
      timeoutMs: Math.min(options.timeoutMs ?? 6_000, 8_000),
    });
    const ok = !gSnap.bypassActive && gSnap.status === "healthy";
    const activeMirror = gSnap.mirrors.find((m) => m.host === gSnap.activeMirrorHost) ?? gSnap.mirrors[0];
    const retryAfterMs =
      gSnap.bypassUntil && gSnap.bypassUntil > Date.now()
        ? Math.max(0, gSnap.bypassUntil - Date.now())
        : null;
    return {
      serviceKey,
      serviceId: entry.meta.id,
      label: entry.meta.name,
      kind: "native",
      status: gSnap.bypassActive
        ? "cooldown"
        : gSnap.status === "healthy"
          ? "healthy"
          : gSnap.status === "degraded"
            ? "degraded"
            : "unhealthy",
      latencyMs: gSnap.lastLatencyMs,
      httpStatus: activeMirror?.httpStatus ?? null,
      checkedAt,
      lastSuccessAt: ok ? checkedAt : null,
      consecutiveFailures: activeMirror?.consecutiveFailures ?? 0,
      retryAfterMs,
      retryAfterUntil: gSnap.bypassUntil,
      circuitState: gSnap.bypassActive ? "open" : "closed",
      attempts: 1,
      message: gSnap.bypassActive
        ? `Bypass ativo: ${gSnap.bypassReason ?? "endpoint gratuito bloqueado"}`
        : ok
          ? `Endpoint gratuito operacional (${gSnap.activeMirrorHost ?? "translate.googleapis.com"})`
          : activeMirror?.lastError ?? "Endpoint gratuito degradado",
      detail: gSnap.activeMirrorHost ?? "translate.googleapis.com",
    };
  }

  if (entry.meta.id === MYMEMORY_SERVICE_ID) {
    return probeMyMemoryHealth({
      email: options.myMemoryEmail,
      timeoutMs: options.timeoutMs,
      resilience: options.resilience,
    });
  }

  if (entry.meta.id === LIBRETRANSLATE_SERVICE_ID) {
    return probeLibreTranslateHealth({
      baseUrl: options.libreTranslateUrl,
      apiKey: options.libreTranslateApiKey,
      timeoutMs: options.timeoutMs,
    });
  }

  let probeHost = "";
  try {
    const commonJs = readCommonJs(assetsDir);
    const serviceJs = fs.readFileSync(entry.scriptPath, "utf8");
    const ctx = createServiceVmContext(commonJs, serviceJs, options.preferredDomain || "com");
    const cap =
      (entry.meta.capabilities & CAP_TRANSLATE) !== 0 ? CAP_TRANSLATE : CAP_DICTIONARY;
    probeHost = String(
      vm.runInContext(
        `(typeof serviceHost === 'function') ? String(serviceHost(${cap}, 17, 44) || '') : ''`,
        ctx,
        { timeout: 300 }
      ) || ""
    ).trim();
  } catch {
    probeHost = "";
  }

  const candidateUrl =
    entry.meta.id === 31
      ? "https://www.deepl.com/translator"
      : probeHost
        ? /^https?:\/\//i.test(probeHost)
          ? probeHost
          : `https://${probeHost}`
        : "";

  const urlCheck = validateProbeUrl(candidateUrl, { allowLoopback: false });
  if (!urlCheck.ok) {
    return {
      serviceKey,
      serviceId: entry.meta.id,
      label: entry.meta.name,
      kind: "native",
      status: "unknown",
      latencyMs: null,
      httpStatus: null,
      checkedAt,
      lastSuccessAt: null,
      consecutiveFailures: 0,
      retryAfterMs: null,
      retryAfterUntil: null,
      circuitState: sharedCircuitBreaker.getSnapshot(serviceKey)?.state ?? "closed",
      attempts: 0,
      message: urlCheck.reason,
      detail: entry.meta.folder_name,
    };
  }

  const started = Date.now();
  const probeFallbackMs = Math.min(options.timeoutMs ?? 6_000, 8_000);
  const resolvedProbeTimeout = resolveTimeoutForUrl(
    urlCheck.url,
    options.resilience?.hostTimeouts,
    probeFallbackMs
  );
  const timeoutMs = Math.min(resolvedProbeTimeout.timeoutMs, 15_000);
  const probeHostRules = resolvedProbeTimeout.matchedRule
    ? [{ ...resolvedProbeTimeout.matchedRule, timeoutMs }]
    : [];

  try {
    const fetched = await resilientFetch(
      urlCheck.url,
      {
        method: "HEAD",
        headers: { "User-Agent": DEFAULT_USER_AGENT },
        redirect: "manual",
      },
      {
        policy: {
          timeoutMs,
          hostTimeouts: probeHostRules,
          maxRetries: 1,
          baseBackoffMs: 300,
          maxBackoffMs: 2_000,
          circuitBreakerEnabled: true,
        },
        circuitKey: serviceKey,
        pacerKey: serviceKey,
      }
    );

    const latencyMs = Math.max(1, Date.now() - started);
    const status = fetched.response.status;
    const retryAfterMs = extractRetryAfterMs(fetched.response.headers);
    try {
      await fetched.response.body?.cancel();
    } catch {
      // ignore
    }

    // Native web endpoints often return 2xx, 3xx (redirect to localized page), or 405 on HEAD
    const ok = (status >= 200 && status < 400) || status === 405;
    if (ok) {
      sharedCircuitBreaker.recordSuccess(serviceKey, status);
    } else if (status === 429 || status >= 500) {
      sharedCircuitBreaker.recordFailure(serviceKey, {
        errorMessage: `HTTP ${status}`,
        statusCode: status,
        retryAfterMs,
        threshold: 3,
        cooldownMs: 25_000,
      });
    }

    const snap = sharedCircuitBreaker.getSnapshot(serviceKey);
    const healthStatus = evaluateHealthStatus({
      ok,
      latencyMs,
      httpStatus: status,
      retryAfterMs,
      circuitState: snap?.state ?? "closed",
      consecutiveFailures: snap?.consecutiveFailures ?? 0,
    });

    return {
      serviceKey,
      serviceId: entry.meta.id,
      label: entry.meta.name,
      kind: "native",
      status: healthStatus,
      latencyMs,
      httpStatus: status,
      checkedAt,
      lastSuccessAt:
        snap && snap.lastSuccessAt !== null
          ? new Date(snap.lastSuccessAt).toISOString()
          : ok
            ? checkedAt
            : null,
      consecutiveFailures: snap?.consecutiveFailures ?? (ok ? 0 : 1),
      retryAfterMs,
      retryAfterUntil: snap?.retryAfterUntil ?? (retryAfterMs ? Date.now() + retryAfterMs : null),
      circuitState: snap?.state ?? "closed",
      attempts: fetched.attempts,
      message: ok
        ? `Reachable (HTTP ${status})`
        : status === 429
          ? `Rate limit active (HTTP 429)`
          : `Unexpected response (HTTP ${status})`,
      detail: new URL(urlCheck.url).hostname,
    };
  } catch (err: unknown) {
    const latencyMs = Math.max(1, Date.now() - started);
    const snap = sharedCircuitBreaker.getSnapshot(serviceKey);
    const statusCode = err instanceof ResilientHttpError ? err.statusCode : null;
    const retryAfterMs = err instanceof ResilientHttpError ? err.retryAfterMs : null;
    const circuitState =
      snap?.state ?? (err instanceof ResilientHttpError && err.circuitOpen ? "open" : "closed");
    const healthStatus = evaluateHealthStatus({
      ok: false,
      latencyMs,
      httpStatus: statusCode,
      retryAfterMs,
      circuitState,
      consecutiveFailures: snap?.consecutiveFailures ?? 1,
    });

    return {
      serviceKey,
      serviceId: entry.meta.id,
      label: entry.meta.name,
      kind: "native",
      status: healthStatus,
      latencyMs,
      httpStatus: statusCode,
      checkedAt,
      lastSuccessAt:
        snap && snap.lastSuccessAt !== null
          ? new Date(snap.lastSuccessAt).toISOString()
          : null,
      consecutiveFailures: snap?.consecutiveFailures ?? 1,
      retryAfterMs,
      retryAfterUntil: snap?.retryAfterUntil ?? (retryAfterMs ? Date.now() + retryAfterMs : null),
      circuitState,
      attempts: err instanceof ResilientHttpError ? err.attempts : 1,
      message: err instanceof Error ? err.message : String(err),
      detail: new URL(urlCheck.url).hostname,
    };
  }
}
