import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type express from "express";
import { isValidHttpUrl } from "../../src/lib/aiRouting";
import { ResilientHttpError } from "../../src/lib/resilience/retryPolicy";
import {
  internetOptionsToResiliencePolicy,
  normalizeResiliencePolicy,
  type ResiliencePolicyConfig,
} from "../../src/lib/resilience/resilienceConfig";
import type { AiServiceConfig } from "../../src/types/ai";
import { MyMemoryApiError } from "../services/myMemoryService";
import { LibreTranslateApiError } from "../services/libreTranslateService";

export interface ServerPaths {
  rootDir: string;
  assetsDir: string;
  distDir: string;
  pluginRegistryPath: string;
  pluginDocsDir: string;
  pluginSdkPath: string;
  localesDir: string;
  localeOverridesDir: string;
}

export interface ServerRouteContext {
  paths: ServerPaths;
  serverStartedAt: number;
}

export function resolveServerPaths(rootDir: string): ServerPaths {
  return {
    rootDir,
    assetsDir: path.resolve(rootDir, "assets"),
    distDir: path.resolve(rootDir, "dist"),
    pluginRegistryPath: path.resolve(rootDir, "registry", "plugins", "index.json"),
    pluginDocsDir: path.resolve(rootDir, "docs", "plugins"),
    pluginSdkPath: path.resolve(
      rootDir,
      "src",
      "lib",
      "plugins",
      "sdk",
      "hibi-plugin-sdk.d.ts"
    ),
    localesDir: path.resolve(rootDir, "locales"),
    localeOverridesDir: path.resolve(rootDir, "locales", ".overrides"),
  };
}

export function readJsonAsset<T>(assetsDir: string, relativeFile: string, fallback: T): T {
  const resolved = path.resolve(assetsDir, relativeFile);
  if (!resolved.startsWith(assetsDir + path.sep)) {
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

export function assertSafeOutboundBaseUrl(rawUrl: string): void {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (BLOCKED_METADATA_HOSTS.has(host) || host.startsWith("169.254.")) {
    throw new Error("Blocked metadata endpoint URL.");
  }
}

export function parseByokService(raw: unknown): AiServiceConfig {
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

export function parseResilienceFromBody(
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

export async function runWithConcurrency<TInput, TOutput>(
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

export function hashScopeSecret(raw: string): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

export function sendError(res: express.Response, err: unknown, status = 502): void {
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

export function createJsonErrorHandler(): express.ErrorRequestHandler {
  return (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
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
  };
}
