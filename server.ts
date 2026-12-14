import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import {
  CAP_DICTIONARY,
  CAP_TRANSLATE,
  getAllLegacyServiceMetas,
  probeNativeServiceHealth,
  runLegacyService,
} from "./server/services/legacyServiceRunner";
import {
  discoverInstalledHunspellDictionaries,
  runYandexSpellcheck,
} from "./server/services/hunspellEngine";
import {
  addWordToCrossPlatformDictionary,
  listCrossPlatformSpellcheckLanguages,
  runCrossPlatformSystemSpellcheck,
} from "./server/services/crossPlatformSpellcheck";
import { recognizeImageNativeOs } from "./server/services/crossPlatformOcr";
import { getPlatformCapabilities } from "./server/services/platformCapabilities";
import {
  discoverHostOsVoices,
  synthesizeNativeVoiceWav,
} from "./server/services/nativeVoices";
import {
  base64ToBytes,
  bytesToBase64,
  fetchAiModels,
  probeAiServiceHealth,
  runAiConsensusSynthesis,
  runAiOcr,
  runAiOcrStructured,
  runAiStt,
  runAiTextTransform,
  runAiTranslation,
  runAiTranslationStream,
  runAiTts,
  runAiWebSearch,
  testAiService,
} from "./src/lib/aiEngine";
import type { ConsensusCandidate } from "./src/lib/comparisonIntelligence";
import {
  ResilientHttpError,
  extractRetryAfterMs,
  resilientFetch,
  sharedCircuitBreaker,
  sharedRetryMetrics,
} from "./src/lib/resilience/retryPolicy";
import {
  internetOptionsToResiliencePolicy,
  normalizeResiliencePolicy,
  type ResiliencePolicyConfig,
} from "./src/lib/resilience/resilienceConfig";
import { sharedHostTimeoutTracker } from "./src/lib/resilience/hostTimeout";
import {
  aggregateSystemHealth,
  type ServiceHealthReport,
  type SubsystemHealth,
  type SystemHealthSnapshot,
} from "./src/lib/resilience/healthCheck";
import { sharedRequestPacer } from "./src/lib/resilience/requestPacer";
import {
  RequestCoalescer,
  buildTranslationCoalesceKey,
} from "./src/lib/resilience/requestCoalescer";
import {
  sanitizeGoogleDomainSuffix,
  sharedGoogleFreeHealth,
} from "./src/lib/resilience/googleFreeHealth";
import { sharedBingAuthManager } from "./server/services/bingAuthManager";
import { translateWithDeepLFreeOneshot } from "./server/services/deeplFreeOneshot";
import {
  MyMemoryApiError,
  translateWithMyMemory,
} from "./server/services/myMemoryService";
import {
  LibreTranslateApiError,
  detectLanguageWithLibreTranslate,
  fetchLibreTranslateLanguages,
  translateWithLibreTranslate,
} from "./server/services/libreTranslateService";
import { runGoogleLensProtoOcr } from "./server/services/googleLensOcr";
import {
  isPdfFontId,
  resolveServerPdfFontBytes,
} from "./server/services/pdfFontProvider";
import { OCR_MAX_IMAGE_BASE64_CHARS } from "./src/lib/ocrWorkspace";
import { isValidHttpUrl } from "./src/lib/aiRouting";
import {
  APP_VERSION,
  isValidGithubRepo,
  normalizeGithubRelease,
  normalizeGithubRepo,
} from "./src/lib/githubUpdater";
import {
  OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64,
  auditPluginSource,
  checkPluginCompatibility,
  validatePluginManifest,
  verifyPluginPackage,
} from "./src/lib/plugins/pluginCrypto";
import {
  HIBI_PLUGIN_API_VERSION,
  PLUGIN_MAX_BUNDLE_BYTES,
} from "./src/lib/plugins/pluginTypes";
import {
  PLUGIN_DOCS_MANIFEST,
  computePluginDocsBytes,
} from "./src/lib/plugins/pluginDocsCatalog";
import {
  WIKIMEDIA_DEFAULT_PAGE_SIZE,
  WIKIMEDIA_MAX_QUERY_LENGTH,
  buildWikimediaApiUrl,
  normalizeMediaFilter,
  normalizeSortMode,
  parseWikimediaApiResponse,
} from "./src/lib/wikimedia/wikimediaCommons";
import type { WikimediaSearchResponse } from "./src/lib/wikimedia/wikimediaTypes";
import {
  getMaxTomlBytes,
  isValidLocaleCode,
  parseTomlLocale,
} from "./src/lib/i18n/tomlCodec";
import type { ServerLocaleSummary } from "./src/lib/i18n/i18nTypes";
import type { AiServiceConfig } from "./src/types/ai";
import type { GitHubReleaseEntry } from "./src/types/hibi";
import {
  getXdxfCatalogPayload,
  isValidXdxfCatalogId,
  listXdxfCatalogSpecs,
} from "./src/lib/offlineDict/xdxfCatalog";
import {
  LOCAL_NMT_SERVICE_ID,
  LOCAL_NMT_SERVICE_META,
  translateLocalNmt,
} from "./src/lib/nmt/localNmtEngine";
import { resolveHibiLangIdToNmtCode } from "./src/lib/nmt/nmtModelStore";
import {
  discoverLocalAiRuntimes,
  isLoopbackLocalUrl,
} from "./src/lib/nmt/localRuntimeDiscovery";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ASSETS_DIR = path.resolve(__dirname, "assets");
const DIST_DIR = path.resolve(__dirname, "dist");
const PLUGIN_REGISTRY_PATH = path.resolve(__dirname, "registry", "plugins", "index.json");
const PLUGIN_DOCS_DIR = path.resolve(__dirname, "docs", "plugins");
const PLUGIN_SDK_PATH = path.resolve(__dirname, "src", "lib", "plugins", "sdk", "hibi-plugin-sdk.d.ts");
const LOCALES_DIR = path.resolve(__dirname, "locales");
const LOCALE_OVERRIDES_DIR = path.resolve(__dirname, "locales", ".overrides");

function readJsonAsset<T>(relativeFile: string, fallback: T): T {
  const resolved = path.resolve(ASSETS_DIR, relativeFile);
  if (!resolved.startsWith(ASSETS_DIR + path.sep)) {
    return fallback;
  }
  try {
    return JSON.parse(fs.readFileSync(resolved, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "fd00:ec2::254",
]);

function assertSafeOutboundBaseUrl(rawUrl: string): void {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (BLOCKED_METADATA_HOSTS.has(host) || host.startsWith("169.254.")) {
    throw new Error("Blocked metadata endpoint URL.");
  }
}

function parseByokService(raw: unknown): AiServiceConfig {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid AI service configuration.");
  }
  const svc = raw as AiServiceConfig;
  if (typeof svc.baseUrl !== "string" || !isValidHttpUrl(svc.baseUrl)) {
    throw new Error("Invalid base URL (use http:// or https://).");
  }
  assertSafeOutboundBaseUrl(svc.baseUrl);
  if (typeof svc.apiFormat !== "string" || !svc.apiFormat.trim()) {
    throw new Error("API format is required.");
  }
  return {
    ...svc,
    customHeaders: Array.isArray(svc.customHeaders) ? svc.customHeaders : [],
  };
}

const SERVER_STARTED_AT = Date.now();
const MAX_PROVIDER_HEALTH_CACHE = 120;
const MAX_PROBE_BATCH_TARGETS = 25;
const PROBE_CONCURRENCY = 5;

function parseResilienceFromBody(
  body: Record<string, unknown>
): Partial<ResiliencePolicyConfig> | undefined {
  const rawResilience = body.resilience;
  if (rawResilience && typeof rawResilience === "object") {
    return normalizeResiliencePolicy(rawResilience as Partial<ResiliencePolicyConfig>);
  }
  const rawInternet = body.internet;
  if (rawInternet && typeof rawInternet === "object") {
    return internetOptionsToResiliencePolicy(rawInternet);
  }
  return undefined;
}

async function runWithConcurrency<TInput, TOutput>(
  items: TInput[],
  concurrency: number,
  worker: (item: TInput) => Promise<TOutput>
): Promise<TOutput[]> {
  const results = new Array<TOutput>(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        results[idx] = await worker(items[idx]);
      }
    })
  );
  return results;
}

function sendError(res: express.Response, err: unknown, status = 502): void {
  if (err instanceof ResilientHttpError) {
    const httpStatus =
      err.statusCode === 429
        ? 429
        : err.timedOut
          ? 504
          : err.circuitOpen
            ? 503
            : status;
    if (err.retryAfterMs !== null && err.retryAfterMs > 0) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))));
    }
    res.status(httpStatus).json({
      error: err.message,
      statusCode: err.statusCode,
      retryAfterMs: err.retryAfterMs,
      attempts: err.attempts,
      retryable: err.retryable,
      circuitOpen: err.circuitOpen,
    });
    return;
  }
  if (err instanceof MyMemoryApiError) {
    res.status(err.statusCode).json({
      error: err.message,
      statusCode: err.statusCode,
      quotaExceeded: err.quotaExceeded,
    });
    return;
  }
  if (err instanceof LibreTranslateApiError) {
    res.status(err.statusCode).json({
      error: err.message,
      statusCode: err.statusCode,
      apiKeyRequired: err.apiKeyRequired,
      rateLimited: err.rateLimited,
      instanceUrl: err.instanceUrl,
    });
    return;
  }
  const message = err instanceof Error ? err.message : "Failed to process request.";
  res.status(status).json({ error: message });
}

async function createServer() {
  const app = express();
  const isProd = process.env.NODE_ENV === "production";
  const port = Number(process.env.PORT || 3000);

  app.disable("x-powered-by");
  app.use(express.json({ limit: "28mb" }));

  const providerHealthCache = new Map<string, ServiceHealthReport>();

  const cacheProviderHealth = (report: ServiceHealthReport): void => {
    if (providerHealthCache.size >= MAX_PROVIDER_HEALTH_CACHE && !providerHealthCache.has(report.serviceKey)) {
      const oldestKey = providerHealthCache.keys().next().value;
      if (typeof oldestKey === "string") {
        providerHealthCache.delete(oldestKey);
      }
    }
    providerHealthCache.set(report.serviceKey, report);
  };

  const buildSystemHealthSnapshot = (startedMs: number): SystemHealthSnapshot => {
    const subsystems: SubsystemHealth[] = [];

    const assetsStart = performance.now();
    const langsExist = fs.existsSync(path.join(ASSETS_DIR, "languages.json"));
    subsystems.push({
      id: "assets",
      label: "Assets & Languages",
      status: langsExist ? "healthy" : "unhealthy",
      detail: langsExist ? "languages.json loaded" : "Assets directory missing",
      latencyMs: Math.max(1, Math.round(performance.now() - assetsStart)),
    });

    const svcStart = performance.now();
    const legacyServices = getAllLegacyServiceMetas(ASSETS_DIR);
    subsystems.push({
      id: "legacy_services",
      label: "Native Services",
      status: legacyServices.length > 0 ? "healthy" : "degraded",
      detail: `${legacyServices.length} services available`,
      latencyMs: Math.max(1, Math.round(performance.now() - svcStart)),
    });

    const locStart = performance.now();
    const localeFiles = fs.existsSync(LOCALES_DIR)
      ? fs.readdirSync(LOCALES_DIR).filter((f) => f.endsWith(".toml"))
      : [];
    subsystems.push({
      id: "locales",
      label: "Interface Languages (TOML)",
      status: localeFiles.length > 0 ? "healthy" : "degraded",
      detail: `${localeFiles.length} language packs`,
      latencyMs: Math.max(1, Math.round(performance.now() - locStart)),
    });

    const spellStart = performance.now();
    const hunspellDicts = discoverInstalledHunspellDictionaries();
    subsystems.push({
      id: "hunspell",
      label: "Spell Checker",
      status: "healthy",
      detail:
        hunspellDicts.length === 1
          ? "1 local dictionary"
          : hunspellDicts.length > 1
            ? `${hunspellDicts.length} local dictionaries`
            : "Fallback mode (Yandex Speller available)",
      latencyMs: Math.max(1, Math.round(performance.now() - spellStart)),
    });

    const regStart = performance.now();
    const regExists = fs.existsSync(PLUGIN_REGISTRY_PATH);
    subsystems.push({
      id: "plugin_registry",
      label: "Plugin Registry",
      status: regExists ? "healthy" : "degraded",
      detail: regExists ? "Signed local registry ready" : "Local registry not found",
      latencyMs: Math.max(1, Math.round(performance.now() - regStart)),
    });

    const googleFree = sharedGoogleFreeHealth.getSnapshot();
    const bingAuth = sharedBingAuthManager.getStatus();
    const pacer = sharedRequestPacer.listSnapshots();

    const providers = Array.from(providerHealthCache.values());
    const status = aggregateSystemHealth(subsystems, providers);
    const serverLatencyMs = Math.max(1, Math.round(performance.now() - startedMs));

    return {
      status,
      version: APP_VERSION,
      checkedAt: new Date().toISOString(),
      uptimeSec: Math.max(0, Math.floor((Date.now() - SERVER_STARTED_AT) / 1000)),
      serverLatencyMs,
      runtime: "express-server",
      subsystems,
      circuits: sharedCircuitBreaker.listSnapshots(),
      retryMetrics: sharedRetryMetrics.getSnapshot(),
      providers,
      hostTimeouts: sharedHostTimeoutTracker.listSnapshots(),
      pacer,
      googleFree,
      bingAuth,
    };
  };

  app.get("/api/health/live", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      status: "ok",
      version: APP_VERSION,
      uptimeSec: Math.max(0, Math.floor((Date.now() - SERVER_STARTED_AT) / 1000)),
      checkedAt: new Date().toISOString(),
    });
  });

  app.get("/api/health", (_req, res) => {
    const started = performance.now();
    res.setHeader("Cache-Control", "no-store");
    const snapshot = buildSystemHealthSnapshot(started);
    const httpCode = snapshot.status === "unhealthy" ? 503 : 200;
    res.status(httpCode).json(snapshot);
  });

  app.post("/api/health/probe", async (req, res) => {
    const started = performance.now();
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawNativeIds = Array.isArray(body.nativeServiceIds) ? body.nativeServiceIds : [];
      const nativeIds = Array.from(
        new Set(
          rawNativeIds
            .map((id) => Number(id))
            .filter((id) => Number.isFinite(id) && id > 0 && id < 1000)
        )
      ).slice(0, 15);

      const rawAiServices = Array.isArray(body.aiServices) ? body.aiServices : [];
      const aiServices: AiServiceConfig[] = [];
      for (const item of rawAiServices.slice(0, 15)) {
        try {
          aiServices.push(parseByokService(item));
        } catch {
        }
      }

      const rawDomain = typeof body.preferredDomain === "string" ? body.preferredDomain.trim() : "com";
      const preferredDomain = /^[a-z0-9.-]{1,16}$/i.test(rawDomain) ? rawDomain : "com";
      const myMemoryEmail =
        typeof body.myMemoryEmail === "string" ? body.myMemoryEmail.trim().slice(0, 254) : undefined;
      const libreTranslateUrl =
        typeof body.libreTranslateUrl === "string"
          ? body.libreTranslateUrl.trim().slice(0, 512)
          : undefined;
      const libreTranslateApiKey =
        typeof body.libreTranslateApiKey === "string"
          ? body.libreTranslateApiKey.trim().slice(0, 512)
          : undefined;
      const resilience = parseResilienceFromBody(body);

      type ProbeTask =
        | { kind: "native"; serviceId: number }
        | { kind: "ai"; service: AiServiceConfig };

      const tasks: ProbeTask[] = [
        ...nativeIds.map((serviceId): ProbeTask => ({ kind: "native", serviceId })),
        ...aiServices.map((service): ProbeTask => ({ kind: "ai", service })),
      ].slice(0, MAX_PROBE_BATCH_TARGETS);

      const probed = await runWithConcurrency(tasks, PROBE_CONCURRENCY, async (task) => {
        const report =
          task.kind === "native"
            ? await probeNativeServiceHealth(ASSETS_DIR, task.serviceId, {
                preferredDomain,
                timeoutMs: Math.min(resilience?.timeoutMs ?? 6_000, 8_000),
                resilience,
                myMemoryEmail,
                libreTranslateUrl,
                libreTranslateApiKey,
              })
            : await probeAiServiceHealth(task.service, {
                resilience,
                circuitKey: `ai:${task.service.id}`,
                circuitBreaker: sharedCircuitBreaker,
              });
        cacheProviderHealth(report);
        return report;
      });

      const snapshot = buildSystemHealthSnapshot(started);
      res.status(200).json({ snapshot, probed });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post("/api/health/google-free", async (req, res) => {
    const started = performance.now();
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "probe";
      const domain = sanitizeGoogleDomainSuffix(
        typeof body.preferredDomain === "string" ? body.preferredDomain : "com"
      );

      if (action === "clear-bypass") {
        sharedGoogleFreeHealth.clearBypass();
      } else if (action === "bypass") {
        const durationSec = Math.max(10, Math.min(300, Number(body.durationSec ?? 120) || 120));
        sharedGoogleFreeHealth.setManualBypass(
          durationSec * 1000,
          `Manual bypass enabled for ${durationSec}s`
        );
      } else {
        await sharedGoogleFreeHealth.probe({
          preferredDomain: domain,
          timeoutMs: 6_000,
        });
      }

      const gSnap = sharedGoogleFreeHealth.getSnapshot(domain);
      const primaryMirror = gSnap.mirrors.find((m) => m.host === gSnap.activeMirrorHost) ?? gSnap.mirrors[0];
      cacheProviderHealth({
        serviceKey: "native:1",
        serviceId: 1,
        label: "Google",
        kind: "native",
        status: gSnap.bypassActive
          ? "cooldown"
          : gSnap.status === "healthy"
            ? "healthy"
            : gSnap.status === "degraded"
              ? "degraded"
              : "unknown",
        latencyMs: gSnap.lastLatencyMs,
        httpStatus: primaryMirror?.httpStatus ?? null,
        checkedAt: new Date().toISOString(),
        lastSuccessAt: gSnap.status === "healthy" ? new Date().toISOString() : null,
        consecutiveFailures: primaryMirror?.consecutiveFailures ?? 0,
        retryAfterMs:
          gSnap.bypassUntil && gSnap.bypassUntil > Date.now()
            ? Math.max(0, gSnap.bypassUntil - Date.now())
            : null,
        retryAfterUntil: gSnap.bypassUntil,
        circuitState: gSnap.bypassActive ? "open" : "closed",
        attempts: 1,
        message: gSnap.bypassActive
          ? `Bypass active: ${gSnap.bypassReason ?? "automatic failover"}`
          : gSnap.status === "healthy"
            ? `Free endpoint operational (${gSnap.activeMirrorHost ?? "translate.googleapis.com"})`
            : "Ready to probe",
        detail: gSnap.activeMirrorHost ?? "translate.googleapis.com",
      });

      const snapshot = buildSystemHealthSnapshot(started);
      res.status(200).json({
        googleFree: snapshot.googleFree,
        snapshot,
      });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.get("/api/fonts/pdf/:fontId", async (req, res) => {
    try {
      const rawId = typeof req.params.fontId === "string" ? req.params.fontId.trim() : "";
      if (!isPdfFontId(rawId)) {
        res.status(400).json({ error: "Invalid PDF font identifier." });
        return;
      }
      const bytes = await resolveServerPdfFontBytes(rawId, {
        assetsDir: ASSETS_DIR,
      });
      if (!bytes) {
        res.status(404).json({ error: `Unicode font '${rawId}' is unavailable on the server.` });
        return;
      }
      res.setHeader("Content-Type", "font/ttf");
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.status(200).send(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/health/reset-circuits", (req, res) => {
    const started = performance.now();
    res.setHeader("Cache-Control", "no-store");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const key = typeof body.key === "string" && body.key.trim() ? body.key.trim().slice(0, 120) : null;
    if (key) {
      sharedCircuitBreaker.reset(key);
      providerHealthCache.delete(key);
      if (key === "native:1" || key === "google-free") {
        sharedGoogleFreeHealth.clearBypass();
      }
    } else {
      sharedCircuitBreaker.resetAll();
      sharedGoogleFreeHealth.clearBypass();
      sharedRequestPacer.reset();
      for (const [k, report] of providerHealthCache.entries()) {
        if (report.circuitState !== "closed") {
          providerHealthCache.set(k, {
            ...report,
            circuitState: "closed",
            retryAfterMs: null,
            retryAfterUntil: null,
            status: report.status === "cooldown" ? "unknown" : report.status,
          });
        }
      }
    }
    const snapshot = buildSystemHealthSnapshot(started);
    res.status(200).json({
      ok: true,
      circuits: snapshot.circuits,
      snapshot,
    });
  });

  app.get("/api/bootstrap/assets", (_req, res) => {
    const languages = readJsonAsset("languages.json", [
      { id: 1, name: "Auto", code: "auto" },
      { id: 17, name: "English", code: "en" },
      { id: 44, name: "Portuguese", code: "pt" },
      { id: 32, name: "Japanese", code: "ja" },
      { id: 50, name: "Spanish", code: "es" },
    ]);
    const ocrLanguages = readJsonAsset("ocr_languages.json", {
      "17": "eng",
      "32": "jpn",
      "44": "por",
    });
    const keyboardLayouts = readJsonAsset("keyboard_layouts.json", {});
    const legacyServices = getAllLegacyServiceMetas(ASSETS_DIR);
    const hasLocalNmt = legacyServices.some((s) => s.id === LOCAL_NMT_SERVICE_ID);
    const services = hasLocalNmt
      ? legacyServices
      : [...legacyServices, LOCAL_NMT_SERVICE_META];

    res.json({
      languages,
      ocr_languages: ocrLanguages,
      keyboard_layouts: keyboardLayouts,
      services,
    });
  });

  app.get("/api/updates/releases", async (req, res) => {
    try {
      const rawRepo = typeof req.query.repo === "string" ? req.query.repo : "";
      const repo = normalizeGithubRepo(rawRepo);
      if (!isValidGithubRepo(repo)) {
        res.status(400).json({ error: "Invalid GitHub repository (use owner/repo format)." });
        return;
      }
      const [owner, name] = repo.split("/");
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases?per_page=10`;
      const { response: ghResp } = await resilientFetch(
        apiUrl,
        {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": `Hibi/${APP_VERSION}`,
            "X-GitHub-Api-Version": "2022-11-28",
          },
        },
        {
          policy: { timeoutMs: 15_000, maxRetries: 2 },
          circuitKey: "upstream:github",
        }
      );

      if (ghResp.status === 404) {
        res.status(200).json({
          repo,
          current_version: APP_VERSION,
          releases: [],
          not_found: true,
          message: `GitHub repository '${repo}' not found or has no published releases yet.`,
        });
        return;
      }
      if (ghResp.status === 403 || ghResp.status === 429) {
        const retryAfterMs = extractRetryAfterMs(ghResp.headers);
        if (retryAfterMs !== null && retryAfterMs > 0) {
          res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
        }
        res.status(429).json({
          error: "GitHub API rate limit reached. Try again in a few minutes.",
          repo,
          retryAfterMs,
        });
        return;
      }
      if (!ghResp.ok) {
        res.status(502).json({
          error: `GitHub API returned HTTP ${ghResp.status}.`,
          repo,
        });
        return;
      }

      const rawList = (await ghResp.json()) as unknown;
      const releases: GitHubReleaseEntry[] = Array.isArray(rawList)
        ? rawList
            .map((item) => normalizeGithubRelease(item))
            .filter((entry): entry is GitHubReleaseEntry => entry !== null)
        : [];
      res.json({ repo, current_version: APP_VERSION, releases });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  const serverTranslateCoalescer = new RequestCoalescer<unknown>({ abortGraceMs: 0 });
  const hashScopeSecret = (raw: string): string =>
    createHash("sha256").update(raw).digest("hex").slice(0, 16);

  app.post("/api/services/translate", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const serviceId = Number(body.serviceId);
      const text = String(body.text ?? "");
      const fromLang = Number(body.fromLang ?? 1);
      const toLang = Number(body.toLang ?? 17);
      if (!Number.isFinite(serviceId) || !text.trim() || text.length > 12000) {
        res.status(400).json({ error: "Invalid translation parameters." });
        return;
      }

      const preferredDomain =
        typeof body.preferredDomain === "string" ? body.preferredDomain : "com";
      const myMemoryEmail =
        typeof body.myMemoryEmail === "string"
          ? body.myMemoryEmail.trim().slice(0, 254)
          : undefined;
      const libreTranslateUrl =
        typeof body.libreTranslateUrl === "string"
          ? body.libreTranslateUrl.trim().slice(0, 512)
          : undefined;
      const libreTranslateApiKey =
        typeof body.libreTranslateApiKey === "string"
          ? body.libreTranslateApiKey.trim().slice(0, 512)
          : undefined;

      const extraScope = [
        `dom:${preferredDomain}`,
        myMemoryEmail ? `mm:${hashScopeSecret(myMemoryEmail)}` : "",
        libreTranslateUrl
          ? `lt:${hashScopeSecret(`${libreTranslateUrl}|${libreTranslateApiKey ?? ""}`)}`
          : "",
      ]
        .filter(Boolean)
        .join(",");

      const coalesceKey = buildTranslationCoalesceKey({
        serviceId,
        fromLang,
        toLang,
        text,
        extraScope,
      });

      const out = await serverTranslateCoalescer.run(coalesceKey, async () => {
        if (serviceId === LOCAL_NMT_SERVICE_ID) {
          const languages = readJsonAsset<{ id: number; code: string }[]>("languages.json", []);
          const fromCode = resolveHibiLangIdToNmtCode(fromLang, languages);
          const toCode = resolveHibiLangIdToNmtCode(toLang, languages);
          const nmt = await translateLocalNmt({ text, fromCode, toCode });
          return {
            service_id: LOCAL_NMT_SERVICE_ID,
            service_name: LOCAL_NMT_SERVICE_META.name,
            translation: nmt.translation,
            source_language: fromLang,
            target_language: toLang,
            data: `${nmt.backendLabel} · ${nmt.latencyMs}ms`,
            service_link: "",
            error: null,
          };
        }
        return runLegacyService(ASSETS_DIR, {
          serviceId,
          text,
          fromLang,
          toLang,
          capability: CAP_TRANSLATE,
          preferredDomain,
          resilience: parseResilienceFromBody(body),
          myMemoryEmail,
          libreTranslateUrl,
          libreTranslateApiKey,
        });
      });
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/services/dictionary", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const serviceId = Number(body.serviceId);
      const text = String(body.text ?? "");
      const fromLang = Number(body.fromLang ?? 17);
      const toLang = Number(body.toLang ?? 44);
      if (!Number.isFinite(serviceId) || !text.trim() || text.length > 500) {
        res.status(400).json({ error: "Invalid dictionary parameters." });
        return;
      }
      const out = await runLegacyService(ASSETS_DIR, {
        serviceId,
        text,
        fromLang,
        toLang,
        capability: CAP_DICTIONARY,
        preferredDomain: typeof body.preferredDomain === "string" ? body.preferredDomain : "com",
        resilience: parseResilienceFromBody(body),
      });
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/services/deepl-free", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim() || text.length > 12_000) {
        res.status(400).json({ error: "Invalid text or exceeds the 12,000-character limit." });
        return;
      }
      const sourceLang = typeof body.sourceLang === "string" ? body.sourceLang.slice(0, 16) : "auto";
      const targetLang = typeof body.targetLang === "string" ? body.targetLang.slice(0, 16) : "PT-BR";
      const key = `deepl-free|${sourceLang}|${targetLang}|${text.replace(/\r\n/g, "\n").trim()}`;
      const out = await serverTranslateCoalescer.run(key, () =>
        translateWithDeepLFreeOneshot({
          text,
          sourceLang,
          targetLang,
          resilience: parseResilienceFromBody(body),
        })
      );
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/services/mymemory", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim() || text.length > 12_000) {
        res.status(400).json({ error: "Invalid text or exceeds the 12,000-character limit." });
        return;
      }
      const sourceLang = typeof body.sourceLang === "string" ? body.sourceLang.slice(0, 24) : "auto";
      const targetLang = typeof body.targetLang === "string" ? body.targetLang.slice(0, 24) : "pt-BR";
      const email = typeof body.email === "string" ? body.email.trim().slice(0, 254) : undefined;
      const key = `mymemory|${sourceLang}|${targetLang}|${email ? hashScopeSecret(email) : ""}|${text.replace(/\r\n/g, "\n").trim()}`;
      const out = await serverTranslateCoalescer.run(key, () =>
        translateWithMyMemory({
          text,
          sourceLang,
          targetLang,
          email,
          resilience: parseResilienceFromBody(body),
        })
      );
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/services/libretranslate", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim() || text.length > 24_000) {
        res.status(400).json({ error: "Invalid text or exceeds the 24,000-character limit." });
        return;
      }
      const sourceLang = typeof body.sourceLang === "string" ? body.sourceLang.slice(0, 24) : "auto";
      const targetLang = typeof body.targetLang === "string" ? body.targetLang.slice(0, 24) : "pt";
      const baseUrl =
        typeof body.baseUrl === "string" ? body.baseUrl.trim().slice(0, 512) : undefined;
      const apiKey =
        typeof body.apiKey === "string" ? body.apiKey.trim().slice(0, 512) : undefined;
      const alternatives =
        typeof body.alternatives === "number" && Number.isFinite(body.alternatives)
          ? Math.max(0, Math.min(3, Math.floor(body.alternatives)))
          : 2;

      const key = `libretranslate|${sourceLang}|${targetLang}|${alternatives}|${baseUrl ?? ""}|${apiKey ? hashScopeSecret(apiKey) : ""}|${text.replace(/\r\n/g, "\n").trim()}`;
      const out = await serverTranslateCoalescer.run(key, () =>
        translateWithLibreTranslate({
          text,
          sourceLang,
          targetLang,
          baseUrl,
          apiKey,
          alternatives,
          resilience: parseResilienceFromBody(body),
        })
      );
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/services/libretranslate/detect", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim() || text.length > 2_000) {
        res.status(400).json({ error: "Invalid text for language detection." });
        return;
      }
      const out = await detectLanguageWithLibreTranslate({
        text,
        baseUrl: typeof body.baseUrl === "string" ? body.baseUrl.trim().slice(0, 512) : undefined,
        apiKey: typeof body.apiKey === "string" ? body.apiKey.trim().slice(0, 512) : undefined,
        resilience: parseResilienceFromBody(body),
      });
      res.json(out);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/services/libretranslate/languages", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = await fetchLibreTranslateLanguages({
        baseUrl: typeof body.baseUrl === "string" ? body.baseUrl.trim().slice(0, 512) : undefined,
        apiKey: typeof body.apiKey === "string" ? body.apiKey.trim().slice(0, 512) : undefined,
        timeoutMs: 8_000,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/ocr/google-lens", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
      if (!imageBase64.trim() || imageBase64.length > OCR_MAX_IMAGE_BASE64_CHARS) {
        res.status(400).json({ error: "Invalid image or exceeds the allowed size limit." });
        return;
      }
      const languageCode =
        typeof body.languageCode === "string" ? body.languageCode.slice(0, 24) : "eng";
      const region = typeof body.region === "string" ? body.region.slice(0, 8) : undefined;
      const rawW = Number(body.imageWidth ?? 0);
      const rawH = Number(body.imageHeight ?? 0);
      const inAppLensKey =
        typeof body.googleLensApiKey === "string" ? body.googleLensApiKey.trim() : "";
      const result = await runGoogleLensProtoOcr({
        imageBase64,
        imageWidth: Number.isFinite(rawW) && rawW > 0 ? rawW : undefined,
        imageHeight: Number.isFinite(rawH) && rawH > 0 ? rawH : undefined,
        languageCode,
        region,
        apiKey: inAppLensKey || undefined,
        resilience: parseResilienceFromBody(body),
      });
      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.get("/api/platform/capabilities", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
      const capabilities = await getPlatformCapabilities(forceRefresh);
      res.json(capabilities);
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post("/api/ocr/native", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawB64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
      if (!rawB64.trim() || rawB64.length > OCR_MAX_IMAGE_BASE64_CHARS) {
        res.status(400).json({ error: "Invalid image or exceeds the allowed size limit." });
        return;
      }
      const cleanB64 = rawB64.includes(",") ? rawB64.slice(rawB64.indexOf(",") + 1).trim() : rawB64.trim();
      const imageBytes = Buffer.from(cleanB64, "base64");
      if (imageBytes.byteLength === 0) {
        res.status(400).json({ error: "Empty base64 image." });
        return;
      }
      const rawMime = typeof body.mimeType === "string" ? body.mimeType.toLowerCase() : "image/png";
      const mimeType = /^image\/(png|jpeg|jpg|webp|bmp|gif)$/.test(rawMime) ? rawMime : "image/png";
      const ocrLangCode = typeof body.ocrLangCode === "string" ? body.ocrLangCode.slice(0, 32) : "eng";
      const rawW = Number(body.imageWidth ?? 1000);
      const rawH = Number(body.imageHeight ?? 1000);
      const imageWidth = Number.isFinite(rawW) && rawW > 0 ? Math.round(rawW) : 1000;
      const imageHeight = Number.isFinite(rawH) && rawH > 0 ? Math.round(rawH) : 1000;

      const result = await recognizeImageNativeOs({
        imageBytes,
        mimeType,
        ocrLangCode,
        imageWidth,
        imageHeight,
      });

      if (!result) {
        res.status(503).json({
          available: false,
          error: "Native OS OCR engine is unavailable in this environment.",
        });
        return;
      }

      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.get("/api/spellcheck/languages", async (_req, res) => {
    try {
      const languages = await listCrossPlatformSpellcheckLanguages();
      res.json({ languages });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post("/api/spellcheck", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text : "";
      if (text.length > 12_000) {
        res.status(400).json({ error: "Text exceeds the maximum limit for spell checking." });
        return;
      }
      const langCode = typeof body.langCode === "string" ? body.langCode.slice(0, 24) : "auto";
      const provider = body.provider === "yandex" ? "yandex" : "system";
      const result =
        provider === "yandex"
          ? await runYandexSpellcheck(text, langCode)
          : await runCrossPlatformSystemSpellcheck(text, langCode);
      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/spellcheck/add-word", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const word = typeof body.word === "string" ? body.word.trim() : "";
      const langCode = typeof body.langCode === "string" ? body.langCode.slice(0, 24) : "en_US";
      if (!word || word.length > 64) {
        res.status(400).json({ error: "Invalid word for the personal dictionary." });
        return;
      }
      const out = await addWordToCrossPlatformDictionary(word, langCode);
      res.json(out);
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post("/api/byok/translate", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const text = String(body.text ?? "");
      if (!text.trim()) {
        res.status(400).json({ error: "Input text is empty." });
        return;
      }
      const sourceLangName = String(body.sourceLangName ?? "Auto");
      const targetLangName = String(body.targetLangName ?? "English");
      const rawCtx = Array.isArray(body.contextWindow) ? body.contextWindow : [];
      const contextWindow = rawCtx
        .filter(
          (item): item is { source: string; target: string } =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as Record<string, unknown>).source === "string" &&
            typeof (item as Record<string, unknown>).target === "string"
        )
        .slice(-3)
        .map((pair) => ({
          source: pair.source.slice(0, 320),
          target: pair.target.slice(0, 320),
        }));
      const byokFingerprint = hashScopeSecret(
        [
          service.provider,
          service.baseUrl,
          service.model,
          service.systemPrompt ?? "",
          service.apiKey ?? "",
        ].join("\u001f")
      );
      const ctxPart =
        contextWindow.length > 0
          ? contextWindow.map((p) => `${p.source}=>${p.target}`).join("\u001f")
          : "";
      const byokCoalesceKey = `byok|${byokFingerprint}|${sourceLangName}|${targetLangName}|${ctxPart}|${text.replace(/\r\n/g, "\n").trim()}`;

      const translation = await serverTranslateCoalescer.run(byokCoalesceKey, () =>
        runAiTranslation(service, text, sourceLangName, targetLangName, {
          resilience: parseResilienceFromBody(body),
          circuitKey: `ai:${service.id}`,
          ...(contextWindow.length > 0 ? { contextWindow } : {}),
        })
      );
      res.json({ translation });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/byok/translate/stream", async (req, res) => {
    let service: AiServiceConfig;
    let text = "";
    let sourceLangName = "Auto";
    let targetLangName = "English";
    let resilience: Partial<ResiliencePolicyConfig> | undefined;

    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      service = parseByokService(body.service);
      text = String(body.text ?? "");
      if (!text.trim() || text.length > 64_000) {
        res.status(400).json({ error: "Input text is empty or exceeds the 64,000 character limit." });
        return;
      }
      sourceLangName = String(body.sourceLangName ?? "Auto").slice(0, 80);
      targetLangName = String(body.targetLangName ?? "English").slice(0, 80);
      resilience = parseResilienceFromBody(body);
    } catch (err) {
      sendError(res, err, 400);
      return;
    }

    const abortController = new AbortController();
    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const writeSse = (event: string, payload: Record<string, unknown>) => {
      if (clientClosed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const result = await runAiTranslationStream(
        service,
        text,
        sourceLangName,
        targetLangName,
        {
          onDelta: ({ delta, ttftMs, chunkCount }) => {
            writeSse("delta", { delta, ttftMs, chunkCount });
          },
        },
        {
          resilience,
          circuitKey: `ai:${service.id}`,
          signal: abortController.signal,
        }
      );

      if (!clientClosed && !res.writableEnded) {
        writeSse("done", {
          translation: result.text,
          ttftMs: result.ttftMs,
          elapsedMs: result.elapsedMs,
          chunkCount: result.chunkCount,
          streamed: result.streamed,
        });
        res.end();
      }
    } catch (err) {
      if (clientClosed || res.writableEnded || (err instanceof DOMException && err.name === "AbortError")) {
        if (!res.writableEnded) res.end();
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      const retryAfterMs = err instanceof ResilientHttpError ? err.retryAfterMs : null;
      const statusCode = err instanceof ResilientHttpError ? err.statusCode : null;
      const circuitOpen = err instanceof ResilientHttpError ? err.circuitOpen : false;
      writeSse("error", {
        error: message,
        statusCode,
        retryAfterMs,
        circuitOpen,
      });
      res.end();
    }
  });

  app.post("/api/byok/transform", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const text = String(body.text ?? "");
      if (!text.trim() || text.length > 32000) {
        res.status(400).json({ error: "Input text is invalid or exceeds the allowed limit." });
        return;
      }
      const mode = body.mode === "summarize" ? "summarize" : body.mode === "rewrite" ? "rewrite" : null;
      if (!mode) {
        res.status(400).json({ error: "Invalid transform mode (use summarize or rewrite)." });
        return;
      }
      const rawLength = body.summaryLength;
      const summaryLength =
        rawLength === "short" || rawLength === "medium" || rawLength === "long"
          ? rawLength
          : "medium";
      const rawStyle = body.rewriteStyle;
      const rewriteStyle =
        rawStyle === "formal" ||
        rawStyle === "casual" ||
        rawStyle === "concise" ||
        rawStyle === "detailed" ||
        rawStyle === "simplified" ||
        rawStyle === "grammar" ||
        rawStyle === "technical"
          ? rawStyle
          : "formal";
      const languageName = typeof body.languageName === "string" ? body.languageName : "";

      const output = await runAiTextTransform(
        service,
        {
          text,
          mode,
          summaryLength,
          rewriteStyle,
          languageName,
        },
        {
          resilience: parseResilienceFromBody(body),
          circuitKey: `ai:${service.id}`,
        }
      );
      res.json({ output });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/byok/consensus", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const sourceText = String(body.sourceText ?? "");
      if (!sourceText.trim() || sourceText.length > 32_000) {
        res.status(400).json({ error: "Source text is invalid or exceeds the allowed limit." });
        return;
      }
      const rawCandidates = Array.isArray(body.candidates) ? body.candidates : [];
      const candidates: ConsensusCandidate[] = [];
      for (let i = 0; i < Math.min(rawCandidates.length, 8); i++) {
        const entry = rawCandidates[i];
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const text = typeof rec.text === "string" ? rec.text.slice(0, 16_000) : "";
        if (!text.trim()) continue;
        candidates.push({
          id: typeof rec.id === "string" ? rec.id.slice(0, 64) : `cand-${i}`,
          serviceId: typeof rec.serviceId === "number" ? rec.serviceId : i,
          serviceName: typeof rec.serviceName === "string" ? rec.serviceName.slice(0, 80) : `Provider ${i + 1}`,
          text,
          isPrimary: Boolean(rec.isPrimary),
          isAi: Boolean(rec.isAi),
        });
      }
      if (candidates.length < 2) {
        res.status(400).json({ error: "At least 2 candidate translations are required for consensus synthesis." });
        return;
      }
      const sourceLangName = typeof body.sourceLangName === "string" ? body.sourceLangName.slice(0, 64) : "Auto";
      const targetLangName = typeof body.targetLangName === "string" ? body.targetLangName.slice(0, 64) : "English";

      const output = await runAiConsensusSynthesis(
        service,
        {
          sourceText,
          sourceLangName,
          targetLangName,
          candidates,
        },
        {
          resilience: parseResilienceFromBody(body),
          circuitKey: `ai:${service.id}`,
        }
      );
      res.json({ output });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/byok/web-search", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const query = String(body.query ?? "");
      if (!query.trim()) {
        res.status(400).json({ error: "Search query is empty." });
        return;
      }
      const langName = String(body.langName ?? "Portuguese");
      const output = await runAiWebSearch(service, query, langName, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json(output);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/byok/ocr", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const imageBase64 = String(body.imageBase64 ?? "");
      if (!imageBase64.trim()) {
        res.status(400).json({ error: "No image provided." });
        return;
      }
      const mimeType = String(body.mimeType ?? "image/png");
      const langHint = String(body.langHint ?? "English");
      const text = await runAiOcr(service, imageBase64, mimeType, langHint, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json({ text });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/byok/ocr-structured", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
      if (!imageBase64.trim() || imageBase64.length > OCR_MAX_IMAGE_BASE64_CHARS) {
        res.status(400).json({ error: "Invalid image or exceeds the allowed size limit." });
        return;
      }
      const rawMime = typeof body.mimeType === "string" ? body.mimeType.toLowerCase() : "image/png";
      const mimeType = /^image\/(png|jpeg|jpg|webp|bmp|gif)$/.test(rawMime) ? rawMime : "image/png";
      const langHint = typeof body.langHint === "string" ? body.langHint.slice(0, 48) : "English";
      const imageWidth = Number(body.imageWidth ?? 1000);
      const imageHeight = Number(body.imageHeight ?? 1000);
      const result = await runAiOcrStructured(
        service,
        imageBase64,
        mimeType,
        langHint,
        Number.isFinite(imageWidth) && imageWidth > 0 ? imageWidth : 1000,
        Number.isFinite(imageHeight) && imageHeight > 0 ? imageHeight : 1000,
        {
          resilience: parseResilienceFromBody(body),
          circuitKey: `ai:${service.id}`,
        }
      );
      res.json(result);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/byok/stt", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const audioBase64 = String(body.audioBase64 ?? "");
      if (!audioBase64.trim()) {
        res.status(400).json({ error: "No audio provided." });
        return;
      }
      const mimeType = String(body.mimeType ?? "audio/wav");
      const langCode = String(body.langCode ?? "");
      const bytes = base64ToBytes(audioBase64);
      const text = await runAiStt(service, bytes, mimeType, langCode, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json({ text });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/byok/tts", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const text = String(body.text ?? "");
      if (!text.trim()) {
        res.status(400).json({ error: "Speech synthesis text is empty." });
        return;
      }
      const langCode = String(body.langCode ?? "en");
      const slower = Boolean(body.slower);
      const out = await runAiTts(service, text, langCode, slower, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json({
        audioBase64: bytesToBase64(out.audioBytes),
        mimeType: out.mimeType,
      });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.get("/api/voices", async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
      const result = await discoverHostOsVoices(forceRefresh);
      res.json(result);
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post("/api/voices/speak", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > 6_000) {
        res.status(400).json({ error: "Invalid text or exceeds the maximum limit (6,000 characters)." });
        return;
      }
      const synth = await synthesizeNativeVoiceWav({
        text,
        voiceId: typeof body.voiceId === "string" ? body.voiceId.slice(0, 120) : null,
        voiceName: typeof body.voiceName === "string" ? body.voiceName.slice(0, 120) : null,
        langCode: typeof body.langCode === "string" ? body.langCode.slice(0, 32) : null,
        rate: typeof body.rate === "number" ? body.rate : undefined,
        pitch: typeof body.pitch === "number" ? body.pitch : undefined,
        volume: typeof body.volume === "number" ? body.volume : undefined,
      });
      if (!synth) {
        res.status(503).json({
          available: false,
          error: "Native OS speech synthesis is unavailable in this environment.",
        });
        return;
      }
      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("X-Hibi-Tts-Engine", synth.engine);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      res.status(200).send(synth.wav);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/byok/models", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const models = await fetchAiModels(service, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json({ models });
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.post("/api/byok/test", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const service = parseByokService(body.service);
      const result = await testAiService(service, {
        resilience: parseResilienceFromBody(body),
        circuitKey: `ai:${service.id}`,
      });
      res.json(result);
    } catch (err) {
      res.json({
        ok: false,
        statusCode: err instanceof ResilientHttpError ? err.statusCode : null,
        latencyMs: 0,
        attempts: err instanceof ResilientHttpError ? err.attempts : 1,
        retryAfterMs: err instanceof ResilientHttpError ? err.retryAfterMs : null,
        message: err instanceof Error ? err.message : "Failed to test service.",
      });
    }
  });

  app.get("/api/plugins/registry", async (req, res) => {
    const readLocalRegistry = (): unknown => {
      try {
        return JSON.parse(fs.readFileSync(PLUGIN_REGISTRY_PATH, "utf-8"));
      } catch {
        return null;
      }
    };

    const sync = String(req.query.sync ?? "") === "1";
    const repoRaw = String(req.query.repo ?? "").trim();

    if (sync && repoRaw && isValidGithubRepo(repoRaw)) {
      const safeRepo = normalizeGithubRepo(repoRaw);
      const rawUrl = `https://raw.githubusercontent.com/${safeRepo}/main/registry/plugins/index.json`;
      try {
        const { response: upstream } = await resilientFetch(
          rawUrl,
          {
            headers: { Accept: "application/json", "User-Agent": `Hibi/${APP_VERSION}` },
          },
          {
            policy: { timeoutMs: 6_000, maxRetries: 1 },
            circuitKey: "upstream:github-raw",
          }
        );
        if (upstream.ok) {
          const remote: unknown = await upstream.json();
          if (
            remote &&
            typeof remote === "object" &&
            "plugins" in remote &&
            Array.isArray((remote as { plugins: unknown }).plugins)
          ) {
            res.json({
              registry: remote,
              source: "github",
              note: `Registry synced from github.com/${safeRepo}`,
            });
            return;
          }
        }
      } catch {
      }
    }

    const local = readLocalRegistry();
    if (!local) {
      res.status(500).json({ error: "Official plugin registry not found." });
      return;
    }
    res.json({
      registry: local,
      source: "server",
      note: sync
        ? "Verified local registry loaded (remote GitHub unavailable)."
        : undefined,
    });
  });

  app.get("/api/plugins/docs", (_req, res) => {
    const docs = PLUGIN_DOCS_MANIFEST.map((entry) => {
      const resolved = path.resolve(PLUGIN_DOCS_DIR, entry.fileName);
      if (!resolved.startsWith(PLUGIN_DOCS_DIR + path.sep)) {
        return { ...entry, content: "" };
      }
      try {
        const content = fs.readFileSync(resolved, "utf-8");
        return { ...entry, content };
      } catch {
        return { ...entry, content: "" };
      }
    }).filter((d) => d.content.length > 0);

    let sdkTypes = "";
    try {
      sdkTypes = fs.readFileSync(PLUGIN_SDK_PATH, "utf-8");
    } catch {
      sdkTypes = "";
    }

    res.json({
      docs,
      sdkTypes,
      source: "server-fs",
      apiVersion: HIBI_PLUGIN_API_VERSION,
      totalBytes: computePluginDocsBytes(docs, sdkTypes),
    });
  });

  app.post("/api/plugins/validate", async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const code = typeof body.code === "string" ? body.code : "";
      if (new TextEncoder().encode(code).byteLength > PLUGIN_MAX_BUNDLE_BYTES) {
        res.status(413).json({ error: "Plugin code exceeds the 512 KB limit." });
        return;
      }

      const manifestRes = validatePluginManifest(body.manifest);
      const staticAudit = auditPluginSource(code);
      if (!manifestRes.ok) {
        res.status(400).json({
          valid: false,
          manifestErrors: manifestRes.errors,
          staticAudit,
        });
        return;
      }

      const compatibility = checkPluginCompatibility(manifestRes.manifest);
      const verification = await verifyPluginPackage(
        manifestRes.manifest,
        code,
        OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64
      );

      res.json({
        valid: compatibility.compatible && staticAudit.safeToRun && verification.integrityValid,
        manifestErrors: [],
        compatibility,
        verification,
        staticAudit,
      });
    } catch (err) {
      sendError(res, err, 400);
    }
  });

  const wikimediaCache = new Map<string, { expiresAt: number; data: WikimediaSearchResponse }>();
  const WIKIMEDIA_CACHE_TTL_MS = 5 * 60 * 1000;
  const WIKIMEDIA_CACHE_MAX_ENTRIES = 120;

  app.get("/api/wikimedia/search", async (req, res) => {
    const started = performance.now();
    try {
      const rawQ = typeof req.query.q === "string" ? req.query.q : "";
      const query = rawQ.trim().slice(0, WIKIMEDIA_MAX_QUERY_LENGTH);
      if (!query) {
        res.status(400).json({ error: "Provide a search term for Wikimedia Commons." });
        return;
      }

      const filter = normalizeMediaFilter(req.query.filter);
      const sort = normalizeSortMode(req.query.sort);
      const rawOffset = Number(req.query.offset ?? 0);
      const rawLimit = Number(req.query.limit ?? WIKIMEDIA_DEFAULT_PAGE_SIZE);
      const offset = Number.isFinite(rawOffset) ? rawOffset : 0;
      const limit = Number.isFinite(rawLimit) ? rawLimit : WIKIMEDIA_DEFAULT_PAGE_SIZE;

      const built = buildWikimediaApiUrl({
        query,
        filter,
        sort,
        offset,
        limit,
        thumbWidth: 640,
      });

      const cacheKey = `${built.effectiveSearch}|${sort}|${built.offset}|${built.limit}`;
      const cached = wikimediaCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        wikimediaCache.delete(cacheKey);
        wikimediaCache.set(cacheKey, cached);
        res.json({
          ...cached.data,
          cached: true,
          elapsedMs: Math.round((performance.now() - started) * 10) / 10,
        });
        return;
      }

      const { response: upstream } = await resilientFetch(
        built.url,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": `HibiTranslator/${APP_VERSION} (https://github.com/klaus-2/hibi; Wikimedia Commons Visual Search)`,
            "Api-User-Agent": `HibiTranslator/${APP_VERSION} (Wikimedia Commons Visual Search)`,
          },
        },
        {
          policy: { timeoutMs: 12_000, maxRetries: 2 },
          circuitKey: "upstream:wikimedia",
          pacerKey: "wikimedia",
        }
      );

      if (upstream.status === 429) {
        const retryAfterMs = extractRetryAfterMs(upstream.headers);
        if (retryAfterMs !== null && retryAfterMs > 0) {
          res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
        }
        res.status(429).json({
          error: "Wikimedia Commons reached a temporary request limit. Wait a few seconds and try again.",
          retryAfterMs,
        });
        return;
      }

      if (!upstream.ok) {
        res.status(502).json({
          error: `Wikimedia Commons responded with status ${upstream.status}. Try again shortly.`,
        });
        return;
      }

      const rawJson: unknown = await upstream.json();
      const parsed = parseWikimediaApiResponse(rawJson, {
        query,
        effectiveSearch: built.effectiveSearch,
        filter,
        sort,
        offset: built.offset,
        limit: built.limit,
      });

      if (wikimediaCache.size >= WIKIMEDIA_CACHE_MAX_ENTRIES) {
        const oldestKey = wikimediaCache.keys().next().value;
        if (typeof oldestKey === "string") {
          wikimediaCache.delete(oldestKey);
        }
      }
      wikimediaCache.set(cacheKey, {
        expiresAt: Date.now() + WIKIMEDIA_CACHE_TTL_MS,
        data: parsed,
      });

      res.json({
        ...parsed,
        cached: false,
        elapsedMs: Math.round((performance.now() - started) * 10) / 10,
      });
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        res.status(504).json({
          error: "Timed out while querying Wikimedia Commons. Try again.",
        });
        return;
      }
      sendError(res, err, 502);
    }
  });

  function resolveConfinedTomlPath(dir: string, code: string): string | null {
    if (!isValidLocaleCode(code)) return null;
    const candidate = path.resolve(dir, `${code}.toml`);
    if (!candidate.startsWith(dir + path.sep)) return null;
    return candidate;
  }

  app.get("/api/i18n/locales", (_req, res) => {
    try {
      const summaries = new Map<string, ServerLocaleSummary>();

      if (fs.existsSync(LOCALES_DIR)) {
        const builtInFiles = fs
          .readdirSync(LOCALES_DIR)
          .filter((f) => f.endsWith(".toml"))
          .sort();
        for (const file of builtInFiles) {
          const code = file.replace(/\.toml$/i, "");
          const filePath = resolveConfinedTomlPath(LOCALES_DIR, code);
          if (!filePath) continue;
          const rawToml = fs.readFileSync(filePath, "utf8");
          const parsed = parseTomlLocale(rawToml, {
            fallbackCode: code,
            isBuiltIn: true,
            isModified: false,
          });
          summaries.set(parsed.meta.code, {
            code: parsed.meta.code,
            meta: parsed.meta,
            isBuiltIn: true,
            isModified: false,
            rawToml,
          });
        }
      }

      if (fs.existsSync(LOCALE_OVERRIDES_DIR)) {
        const overrideFiles = fs
          .readdirSync(LOCALE_OVERRIDES_DIR)
          .filter((f) => f.endsWith(".toml"))
          .sort();
        for (const file of overrideFiles) {
          const code = file.replace(/\.toml$/i, "");
          const filePath = resolveConfinedTomlPath(LOCALE_OVERRIDES_DIR, code);
          if (!filePath) continue;
          const stat = fs.statSync(filePath);
          const rawToml = fs.readFileSync(filePath, "utf8");
          const isBuiltIn = summaries.has(code);
          const parsed = parseTomlLocale(rawToml, {
            fallbackCode: code,
            isBuiltIn,
            isModified: true,
            updatedAt: Math.floor(stat.mtimeMs),
          });
          summaries.set(parsed.meta.code, {
            code: parsed.meta.code,
            meta: parsed.meta,
            isBuiltIn,
            isModified: true,
            rawToml,
            updatedAt: Math.floor(stat.mtimeMs),
          });
        }
      }

      res.json({ locales: Array.from(summaries.values()) });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.put("/api/i18n/locales/:code", (req, res) => {
    try {
      const code = typeof req.params.code === "string" ? req.params.code.trim() : "";
      const overridePath = resolveConfinedTomlPath(LOCALE_OVERRIDES_DIR, code);
      if (!overridePath) {
        res.status(400).json({ error: "Invalid BCP-47 language code." });
        return;
      }

      const rawToml =
        req.body && typeof req.body === "object" && typeof req.body.rawToml === "string"
          ? req.body.rawToml
          : "";
      if (!rawToml.trim()) {
        res.status(400).json({ error: "Empty TOML content." });
        return;
      }
      if (Buffer.byteLength(rawToml, "utf8") > getMaxTomlBytes()) {
        res.status(413).json({ error: "TOML file exceeds the maximum limit of 256 KB." });
        return;
      }

      const parsed = parseTomlLocale(rawToml, { fallbackCode: code, isModified: true });
      if (parsed.meta.code !== code) {
        res.status(400).json({
          error: `[meta].code ("${parsed.meta.code}") does not match route ("${code}").`,
        });
        return;
      }

      fs.mkdirSync(LOCALE_OVERRIDES_DIR, { recursive: true });
      fs.writeFileSync(overridePath, rawToml, "utf8");

      res.json({
        ok: true,
        code,
        meta: parsed.meta,
        keyCount: Object.keys(parsed.messages).length,
        updatedAt: Date.now(),
      });
    } catch (err) {
      sendError(res, err, 400);
    }
  });

  app.delete("/api/i18n/locales/:code", (req, res) => {
    try {
      const code = typeof req.params.code === "string" ? req.params.code.trim() : "";
      const overridePath = resolveConfinedTomlPath(LOCALE_OVERRIDES_DIR, code);
      if (!overridePath) {
        res.status(400).json({ error: "Invalid BCP-47 language code." });
        return;
      }
      if (fs.existsSync(overridePath)) {
        fs.unlinkSync(overridePath);
      }
      res.json({ ok: true, code });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.get("/api/dictionaries/xdxf/catalog", (_req, res) => {
    try {
      const dictionaries = listXdxfCatalogSpecs();
      res.setHeader("Cache-Control", "public, max-age=300");
      res.json({ dictionaries });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.get("/api/dictionaries/xdxf/:id", (req, res) => {
    try {
      const id = typeof req.params.id === "string" ? req.params.id.trim() : "";
      if (!isValidXdxfCatalogId(id)) {
        res.status(404).json({ error: "XDXF catalog dictionary not found." });
        return;
      }
      const payload = getXdxfCatalogPayload(id);
      if (!payload) {
        res.status(404).json({ error: "XDXF catalog dictionary not found." });
        return;
      }
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader("X-Content-SHA256", payload.spec.sha256);
      res.setHeader("Cache-Control", "public, max-age=3600");
      res.send(Buffer.from(payload.bytes));
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post("/api/local-ai/discover", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawOllama = typeof body.ollamaUrl === "string" ? body.ollamaUrl.trim() : "";
      const rawLmStudio = typeof body.lmStudioUrl === "string" ? body.lmStudioUrl.trim() : "";
      const rawCustom = typeof body.customUrl === "string" ? body.customUrl.trim() : "";
      const timeoutMs =
        typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
          ? Math.max(400, Math.min(3500, Math.round(body.timeoutMs)))
          : 1200;

      if (rawOllama && !isLoopbackLocalUrl(rawOllama)) {
        res.status(400).json({ error: "Ollama auto-discovery only probes local loopback URLs." });
        return;
      }
      if (rawLmStudio && !isLoopbackLocalUrl(rawLmStudio)) {
        res.status(400).json({ error: "LM Studio auto-discovery only probes local loopback URLs." });
        return;
      }
      if (rawCustom && !isLoopbackLocalUrl(rawCustom)) {
        res.status(400).json({ error: "Custom local discovery only probes local loopback URLs." });
        return;
      }

      const report = await discoverLocalAiRuntimes({
        ollamaUrl: rawOllama || undefined,
        lmStudioUrl: rawLmStudio || undefined,
        customUrl: rawCustom || undefined,
        timeoutMs,
      });
      res.json(report);
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post("/api/anki/connect", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawUrl =
        typeof body.url === "string" && body.url.trim()
          ? body.url.trim()
          : "http://127.0.0.1:8765";
      if (!isLoopbackLocalUrl(rawUrl)) {
        res.status(400).json({
          result: null,
          error: "AnkiConnect proxy only permits local loopback URLs (127.0.0.1 or localhost).",
        });
        return;
      }
      const payload =
        body.payload && typeof body.payload === "object"
          ? (body.payload as Record<string, unknown>)
          : null;
      if (!payload || typeof payload.action !== "string") {
        res.status(400).json({
          result: null,
          error: "Invalid AnkiConnect payload (missing action).",
        });
        return;
      }
      const timeoutMs =
        typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
          ? Math.max(400, Math.min(8000, Math.round(body.timeoutMs)))
          : 2500;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const upstream = await fetch(rawUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const data = (await upstream.json().catch(() => null)) as {
          result?: unknown;
          error?: string | null;
        } | null;
        if (!upstream.ok || !data) {
          res.status(200).json({
            result: null,
            error: `AnkiConnect returned HTTP ${upstream.status}.`,
          });
          return;
        }
        res.json({
          result: data.result ?? null,
          error: typeof data.error === "string" ? data.error : null,
        });
      } catch (err: unknown) {
        const msg =
          err instanceof Error && err.name === "AbortError"
            ? "AnkiConnect connection timed out (is Anki open with add-on 2055492159?)."
            : err instanceof Error
              ? err.message
              : "Unable to reach AnkiConnect.";
        res.status(200).json({ result: null, error: msg });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post("/api/anki/fetch-media", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
      if (!rawUrl) {
        res.status(400).json({ error: "Media URL is required." });
        return;
      }
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        res.status(400).json({ error: "Invalid media URL." });
        return;
      }
      const host = parsed.hostname.toLowerCase();
      if (
        parsed.protocol !== "https:" ||
        (host !== "upload.wikimedia.org" && host !== "commons.wikimedia.org")
      ) {
        res.status(400).json({ error: "Only Wikimedia Commons HTTPS media URLs are permitted." });
        return;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const upstream = await fetch(parsed.toString(), {
          method: "GET",
          headers: {
            "User-Agent": "HibiTranslator/1.2 (Study Mode; https://github.com/hibi)",
            Accept: "image/*,*/*;q=0.8",
          },
          signal: controller.signal,
        });
        if (!upstream.ok) {
          res.status(502).json({ error: `Wikimedia media fetch failed (HTTP ${upstream.status}).` });
          return;
        }
        const arr = new Uint8Array(await upstream.arrayBuffer());
        if (arr.byteLength > 4 * 1024 * 1024) {
          res.status(413).json({ error: "Media file exceeds 4 MB limit." });
          return;
        }
        const mimeType = upstream.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
        res.json({
          dataBase64: Buffer.from(arr).toString("base64"),
          mimeType,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err && typeof err === "object" && "type" in err && err.type === "entity.too.large") {
        res.status(413).json({
          error: "Uploaded payload exceeds the maximum supported size (28 MB).",
        });
        return;
      }
      if (err instanceof SyntaxError) {
        res.status(400).json({
          error: "Invalid JSON request body.",
        });
        return;
      }
      next(err);
    }
  );

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(DIST_DIR, "index.html"));
    });
  }

  app.listen(port, "0.0.0.0", () => {
    console.log(`Hibi BYOK full-stack server running at http://localhost:${port}`);
  });
}

createServer().catch((err) => {
  console.error("Failed to start Hibi server:", err);
  process.exit(1);
});
