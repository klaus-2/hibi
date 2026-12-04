import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  MYMEMORY_MAX_CHUNK_BYTES,
  MYMEMORY_SERVICE_ID,
  MyMemoryApiError,
  decodeHtmlEntities,
  normalizeMyMemoryLangCode,
  parseMyMemoryResponse,
  probeMyMemoryHealth,
  splitTextIntoMyMemoryChunks,
  translateWithMyMemory,
  validateMyMemoryEmail,
} from "./myMemoryService";
import {
  LIBRETRANSLATE_SERVICE_ID,
  LibreTranslateApiError,
  LibreTranslateMirrorPool,
  detectLanguageWithLibreTranslate,
  fetchLibreTranslateLanguages,
  groupLibreTranslateBatches,
  normalizeLibreTranslateLangCode,
  parseLibreTranslateBatchResponse,
  parseLibreTranslateResponse,
  probeLibreTranslateHealth,
  splitTextIntoLibreTranslateChunks,
  translateWithLibreTranslate,
  validateLibreTranslateBaseUrl,
} from "./libreTranslateService";
import { discoverLegacyServices } from "./legacyServiceRunner";
import { resolvePaceBucketKey } from "../../src/lib/resilience/requestPacer";
import { sharedCircuitBreaker } from "../../src/lib/resilience/retryPolicy";
import {
  countSecretFieldsInOptions,
  redactOptionsSecretsForStorage,
  stripUnreadableCiphertextSecrets,
} from "../../src/lib/secretStorage";
import type { Options } from "../../src/types/hibi";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

/* ============================================================================
 * 1. MyMemory Engine (#32)
 * ========================================================================== */

test("MyMemory: normalizes BCP-47/Hibi language codes accurately", () => {
  assert.equal(normalizeMyMemoryLangCode("auto", true), "Autodetect");
  assert.equal(normalizeMyMemoryLangCode("", true), "Autodetect");
  assert.equal(normalizeMyMemoryLangCode("cmn-Hans-CN"), "zh-CN");
  assert.equal(normalizeMyMemoryLangCode("cmn-Hant-TW"), "zh-TW");
  assert.equal(normalizeMyMemoryLangCode("fil-PH"), "tl-PH");
  assert.equal(normalizeMyMemoryLangCode("pt-BR"), "pt-BR");
  assert.equal(normalizeMyMemoryLangCode("en"), "en-US");
  assert.equal(normalizeMyMemoryLangCode("ja"), "ja-JP");
});

test("MyMemory: validates optional contact email and decodes HTML entities", () => {
  assert.equal(validateMyMemoryEmail("user@example.com"), "user@example.com");
  assert.equal(validateMyMemoryEmail("  dev@hibi.app  "), "dev@hibi.app");
  assert.equal(validateMyMemoryEmail("not-an-email"), undefined);
  assert.equal(validateMyMemoryEmail("user @example.com"), undefined);
  assert.equal(validateMyMemoryEmail(""), undefined);

  assert.equal(
    decodeHtmlEntities("Caf&eacute; &amp; &quot;Ch&aacute;&quot; &#39;ok&#39; &#x2192; &lt;3&gt;"),
    "Café & \"Chá\" 'ok' → <3>"
  );
});

test("MyMemory: UTF-8 byte-safe chunker keeps every chunk <= 460 bytes and preserves newlines", () => {
  const sample = [
    "Olá coração! Esta é uma frase longa com acentuação para testar a divisão segura em UTF-8.",
    "日本語のテキストと絵文字🚀✨も正しくバイト境界で分割される必要があります。".repeat(6),
    "Final paragraph stays intact.",
  ].join("\n\n");

  const chunks = splitTextIntoMyMemoryChunks(sample, MYMEMORY_MAX_CHUNK_BYTES);
  const textChunks = chunks.filter((c) => c.kind === "text");
  assert.ok(textChunks.length >= 3, `expected >= 3 chunks, got ${textChunks.length}`);

  for (const ch of textChunks) {
    const byteLen = Buffer.byteLength(ch.value, "utf8");
    assert.ok(byteLen <= MYMEMORY_MAX_CHUNK_BYTES, `chunk exceeded limit: ${byteLen} bytes`);
  }

  // Reassembled text preserves paragraph separators and every non-whitespace character
  const rebuilt = chunks.map((c) => c.value).join("");
  assert.ok(rebuilt.includes("\n\n"));
  assert.equal(rebuilt.replace(/\s+/g, ""), sample.replace(/\s+/g, ""));
});

test("MyMemory: parses valid response with alternatives and detects quota exhaustion", () => {
  const ok = parseMyMemoryResponse({
    responseStatus: 200,
    quotaFinished: false,
    responseData: {
      translatedText: "Ol&aacute; mundo &amp; amigos",
      detectedLanguage: "en-US",
      match: 0.98,
    },
    matches: [
      { translation: "Olá mundo & amigos", quality: "74" },
      { translation: "Oi mundo & amigos", quality: "70" },
      { translation: "Alô mundo & amigos", quality: "65" },
    ],
  });
  assert.equal(ok.translation, "Olá mundo & amigos");
  assert.equal(ok.detectedSourceLang, "en-US");
  assert.equal(ok.matchQuality, 0.98);
  assert.deepEqual(ok.alternatives, ["Oi mundo & amigos", "Alô mundo & amigos"]);

  assert.throws(
    () =>
      parseMyMemoryResponse({
        responseStatus: 429,
        quotaFinished: true,
        responseData: {
          translatedText: "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY.",
        },
      }),
    (err: unknown) => err instanceof MyMemoryApiError && err.quotaExceeded
  );
});

test("MyMemory: translateWithMyMemory sends de=<email> and reassembles multi-chunk text", async () => {
  sharedCircuitBreaker.resetAll();
  const seenUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    seenUrls.push(url);
    const parsed = new URL(url);
    const q = parsed.searchParams.get("q") ?? "";
    return jsonResponse({
      responseStatus: 200,
      quotaFinished: false,
      responseData: {
        translatedText: `PT:${q}`,
        detectedLanguage: "en",
        match: 0.95,
      },
      matches: [{ translation: `ALT:${q}` }],
    });
  };

  const longInput = `${"Hello world from Hibi desktop companion. ".repeat(14)}\n\nSecond paragraph.`;
  const res = await translateWithMyMemory({
    text: longInput,
    sourceLang: "auto",
    targetLang: "pt-BR",
    email: "qa@hibi.app",
    fetchImpl: mockFetch,
    resilience: { maxRetries: 0, circuitBreakerEnabled: false },
  });

  assert.ok(res.chunksProcessed >= 2);
  assert.equal(res.usedEmailQuota, true);
  assert.equal(res.detectedSourceLang, "en");
  assert.ok(res.translation.includes("PT:"));
  assert.ok(res.translation.includes("\n\n"));
  assert.ok(seenUrls.every((u) => u.includes("de=qa%40hibi.app")));
  assert.ok(seenUrls.every((u) => u.includes("langpair=Autodetect%7Cpt-BR")));

  const health = await probeMyMemoryHealth({ fetchImpl: mockFetch });
  assert.equal(health.status, "healthy");
});

/* ============================================================================
 * 2. LibreTranslate Engine (#33)
 * ========================================================================== */

test("LibreTranslate: SSRF guard blocks cloud metadata, creds, and public HTTP while allowing LAN Docker", () => {
  const local = validateLibreTranslateBaseUrl("http://localhost:5000/translate");
  assert.equal(local.ok, true);
  if (local.ok) {
    assert.equal(local.baseUrl, "http://localhost:5000");
    assert.equal(local.isLocalOrPrivate, true);
  }

  const loopback = validateLibreTranslateBaseUrl("http://127.0.0.1:5000/languages/");
  assert.equal(loopback.ok, true);
  if (loopback.ok) assert.equal(loopback.baseUrl, "http://127.0.0.1:5000");

  const lan = validateLibreTranslateBaseUrl("http://192.168.1.42:5000/detect");
  assert.equal(lan.ok, true);
  if (lan.ok) assert.equal(lan.baseUrl, "http://192.168.1.42:5000");

  const httpsPublic = validateLibreTranslateBaseUrl("https://lt.example.org/subpath/translate");
  assert.equal(httpsPublic.ok, true);
  if (httpsPublic.ok) {
    assert.equal(httpsPublic.baseUrl, "https://lt.example.org/subpath");
    assert.equal(httpsPublic.isLocalOrPrivate, false);
  }

  // Blocked SSRF / security cases
  assert.equal(validateLibreTranslateBaseUrl("http://169.254.169.254/latest/meta-data").ok, false);
  assert.equal(validateLibreTranslateBaseUrl("https://metadata.google.internal").ok, false);
  assert.equal(validateLibreTranslateBaseUrl("http://100.100.100.200").ok, false);
  assert.equal(validateLibreTranslateBaseUrl("http://public-mirror.example.org").ok, false);
  assert.equal(validateLibreTranslateBaseUrl("file:///etc/passwd").ok, false);
  assert.equal(validateLibreTranslateBaseUrl("https://admin:secret@lt.example.org").ok, false);
});

test("LibreTranslate: normalizes languages and chunks long paragraphs cleanly", () => {
  assert.equal(normalizeLibreTranslateLangCode("auto", true), "auto");
  assert.equal(normalizeLibreTranslateLangCode("cmn-Hans-CN"), "zh");
  assert.equal(normalizeLibreTranslateLangCode("cmn-Hant-TW"), "zt");
  assert.equal(normalizeLibreTranslateLangCode("pt-BR"), "pt");
  assert.equal(normalizeLibreTranslateLangCode("fil-PH"), "tl");

  const longText = `${"Argos Translate open neural machine translation. ".repeat(120)}\n\nEnd.`;
  const chunks = splitTextIntoLibreTranslateChunks(longText, 1200);
  const textChunks = chunks.filter((c) => c.kind === "text");
  assert.ok(textChunks.length >= 4);
  for (const ch of textChunks) {
    assert.ok(ch.value.length <= 1200);
  }
  const rebuilt = chunks.map((c) => c.value).join("");
  assert.ok(rebuilt.includes("\n\n"));
  assert.ok(rebuilt.endsWith("End."));
});

test("LibreTranslate: privacy invariant — custom URL NEVER falls back to public mirrors on failure", async () => {
  sharedCircuitBreaker.resetAll();
  const requestedUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requestedUrls.push(url);
    return jsonResponse({ error: "Service unavailable" }, 503);
  };

  await assert.rejects(
    () =>
      translateWithLibreTranslate({
        text: "Confidential internal memo",
        sourceLang: "en",
        targetLang: "pt",
        baseUrl: "http://localhost:5000",
        fetchImpl: mockFetch,
        resilience: { maxRetries: 0, circuitBreakerEnabled: false },
      }),
    (err: unknown) => err instanceof LibreTranslateApiError
  );

  assert.equal(requestedUrls.length, 1);
  assert.equal(requestedUrls[0], "http://localhost:5000/translate");
});

test("LibreTranslate: public mirror failover, alternatives downgrade, detect, languages, and health", async () => {
  sharedCircuitBreaker.resetAll();
  const seenCalls: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    seenCalls.push({ url, body });

    // Mirror 1 fails with 503 -> triggers failover
    if (url.startsWith("https://mirror-down.example.test")) {
      return jsonResponse({ error: "Overloaded" }, 503);
    }

    // Mirror 2 rejects `alternatives` parameter on first attempt, succeeds without it
    if (url === "https://mirror-ok.example.test/translate") {
      if (body && "alternatives" in body) {
        return jsonResponse({ error: "alternatives parameter not supported" }, 400);
      }
      return jsonResponse({
        translatedText: "Olá mundo aberto",
        detectedLanguage: { language: "en", confidence: 97.5 },
      });
    }

    if (url === "https://mirror-ok.example.test/detect") {
      return jsonResponse([{ language: "fr", confidence: 99.1 }]);
    }

    if (url === "https://mirror-ok.example.test/languages") {
      return jsonResponse([
        { code: "en", name: "English", targets: ["pt", "es", "fr"] },
        { code: "pt", name: "Portuguese", targets: ["en", "es"] },
      ]);
    }

    return jsonResponse({ error: "Not found" }, 404);
  };

  const testMirrors = ["https://mirror-down.example.test", "https://mirror-ok.example.test"];

  const tr = await translateWithLibreTranslate({
    text: "Hello open world",
    sourceLang: "auto",
    targetLang: "pt-BR",
    mirrors: testMirrors,
    fetchImpl: mockFetch,
    resilience: { maxRetries: 0, circuitBreakerEnabled: false },
  });

  assert.equal(tr.translation, "Olá mundo aberto");
  assert.equal(tr.detectedSourceLang, "en");
  assert.equal(tr.instanceUrl, "https://mirror-ok.example.test");
  assert.ok(seenCalls.some((c) => c.url.startsWith("https://mirror-down.example.test")));
  assert.ok(seenCalls.some((c) => c.url === "https://mirror-ok.example.test/translate"));

  // Parse alternatives when supported
  const parsed = parseLibreTranslateResponse({
    translatedText: "Bom dia",
    detectedLanguage: { language: "en", confidence: 99 },
    alternatives: ["Bom dia", "Ótimo dia", "Bons dias"],
  });
  assert.deepEqual(parsed.alternatives, ["Ótimo dia", "Bons dias"]);

  const detected = await detectLanguageWithLibreTranslate({
    text: "Bonjour le monde",
    baseUrl: "https://mirror-ok.example.test",
    fetchImpl: mockFetch,
    resilience: { maxRetries: 0, circuitBreakerEnabled: false },
  });
  assert.equal(detected.language, "fr");
  assert.equal(detected.confidence, 99.1);

  const langs = await fetchLibreTranslateLanguages({
    baseUrl: "https://mirror-ok.example.test",
    fetchImpl: mockFetch,
    resilience: { maxRetries: 0, circuitBreakerEnabled: false },
  });
  assert.equal(langs.ok, true);
  assert.equal(langs.languageCount, 2);

  const health = await probeLibreTranslateHealth({
    baseUrl: "https://mirror-ok.example.test",
    fetchImpl: mockFetch,
  });
  assert.equal(health.status, "healthy");

  // Verify mirror pool cooldown ordering directly
  const pool = new LibreTranslateMirrorPool();
  pool.recordFailure("https://a.test", "503", 60_000, 1_000);
  const ordered = pool.getOrderedCandidates({
    mirrors: ["https://a.test", "https://b.test"],
    hasApiKey: false,
    now: 2_000,
  });
  assert.equal(ordered[0], "https://b.test");
});

test("LibreTranslate: batches multi-chunk payloads via q[] in a single HTTP request and falls back on older servers", async () => {
  sharedCircuitBreaker.resetAll();

  // Verify batch grouping math
  const grouped = groupLibreTranslateBatches(["a".repeat(3500), "b".repeat(3500), "c".repeat(3500)], 12, 12_000);
  assert.deepEqual(grouped, [[0, 1, 2]]);

  const parsedBatch = parseLibreTranslateBatchResponse(
    {
      translatedText: ["Parte 1", "Parte 2"],
      detectedLanguage: [{ language: "en", confidence: 98.4 }],
    },
    2,
    200,
    "https://lt.batch.test"
  );
  assert.deepEqual(parsedBatch.translations, ["Parte 1", "Parte 2"]);
  assert.equal(parsedBatch.detectedSourceLang, "en");
  assert.equal(parsedBatch.confidence, 98.4);

  // 1) Server supporting batch `q: string[]` -> 2 chunks (>4,500 chars total) sent in ONE HTTP request
  const batchPayloads: unknown[] = [];
  const batchFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { q?: unknown };
    batchPayloads.push(body.q);
    assert.ok(Array.isArray(body.q), "expected array q[] payload for multi-chunk text");
    return jsonResponse({
      translatedText: (body.q as string[]).map((s, idx) => `PT${idx}:${s.slice(0, 8)}`),
      detectedLanguage: [{ language: "en", confidence: 99 }],
    });
  };

  const p1 = "First paragraph sentence. ".repeat(140).trim(); // ~3,640 chars
  const p2 = "Second paragraph sentence. ".repeat(140).trim(); // ~3,780 chars
  const multiChunkText = `${p1}\n\n${p2}`;

  const batchRes = await translateWithLibreTranslate({
    text: multiChunkText,
    sourceLang: "auto",
    targetLang: "pt-BR",
    baseUrl: "http://localhost:5000",
    fetchImpl: batchFetch,
    resilience: { maxRetries: 0, circuitBreakerEnabled: false },
  });

  assert.equal(batchPayloads.length, 1, "expected 1 batched HTTP request instead of 2 sequential calls");
  assert.equal(batchRes.chunksProcessed, 2);
  assert.equal(batchRes.detectedSourceLang, "en");
  assert.ok(batchRes.translation.includes("PT0:"));
  assert.ok(batchRes.translation.includes("\n\n"));
  assert.ok(batchRes.translation.includes("PT1:"));

  // 2) Legacy server rejecting array `q[]` with HTTP 400 -> automatic fallback to sequential single-string calls
  const legacyPayloads: unknown[] = [];
  const legacyFetch: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { q?: unknown };
    legacyPayloads.push(body.q);
    if (Array.isArray(body.q)) {
      return jsonResponse({ error: "Invalid request: q must be a string" }, 400);
    }
    return jsonResponse({
      translatedText: `LEG:${String(body.q ?? "").slice(0, 8)}`,
      detectedLanguage: { language: "en", confidence: 95 },
    });
  };

  const legacyRes = await translateWithLibreTranslate({
    text: multiChunkText,
    sourceLang: "auto",
    targetLang: "pt-BR",
    baseUrl: "http://localhost:5001",
    fetchImpl: legacyFetch,
    resilience: { maxRetries: 0, circuitBreakerEnabled: false },
  });

  assert.equal(legacyPayloads.length, 3, "expected 1 rejected batch + 2 sequential fallback calls");
  assert.ok(Array.isArray(legacyPayloads[0]));
  assert.equal(typeof legacyPayloads[1], "string");
  assert.equal(typeof legacyPayloads[2], "string");
  assert.equal(legacyRes.chunksProcessed, 2);
  assert.ok(legacyRes.translation.includes("LEG:First pa"));
  assert.ok(legacyRes.translation.includes("LEG:Second p"));
});

/* ============================================================================
 * 3. Discovery, Pacer Buckets & Secret Redaction Integration
 * ========================================================================== */

test("Integration: native Service.js discovery, requestPacer buckets, and LibreTranslateApiKey redaction", () => {
  const assetsDir = path.resolve(process.cwd(), "assets");
  const discovered = discoverLegacyServices(assetsDir);

  const mm = discovered.find((s) => s.meta.id === MYMEMORY_SERVICE_ID)?.meta;
  const lt = discovered.find((s) => s.meta.id === LIBRETRANSLATE_SERVICE_ID)?.meta;

  assert.ok(mm, "MyMemory (#32) must be discovered from assets/Services/MyMemory/Service.js");
  assert.equal(mm.name, "MyMemory");
  assert.ok(mm.icon_data_url?.startsWith("data:image/x-icon;base64,"));
  assert.ok((mm.capabilities & 1) !== 0, "MyMemory must advertise CAP_TRANSLATE");
  assert.ok((mm.capabilities & 2) !== 0, "MyMemory must advertise CAP_DETECT_LANGUAGE");

  assert.ok(lt, "LibreTranslate (#33) must be discovered from assets/Services/LibreTranslate/Service.js");
  assert.equal(lt.name, "LibreTranslate");
  assert.ok(lt.icon_data_url?.startsWith("data:image/x-icon;base64,"));
  assert.ok((lt.capabilities & 1) !== 0, "LibreTranslate must advertise CAP_TRANSLATE");
  assert.ok((lt.capabilities & 2) !== 0, "LibreTranslate must advertise CAP_DETECT_LANGUAGE");

  assert.equal(resolvePaceBucketKey("native:32"), "mymemory");
  assert.equal(resolvePaceBucketKey("native:33"), "libretranslate");
  assert.equal(resolvePaceBucketKey(undefined, "https://api.mymemory.translated.net/get"), "mymemory");
  assert.equal(resolvePaceBucketKey(undefined, "https://translate.fedilab.app/translate"), "libretranslate");

  // Verify LibreTranslateApiKey is redacted from localStorage and ciphertext stripped
  const sampleOpts = {
    Advanced: {
      EnableSlowerListening: true,
      OcrApiKey: "",
      LayoutIndicator: 0,
      EnableGuiTranslation: false,
      CopyAction: 0,
      SwitchMouseModeOnTrayClick: false,
      DefaultBrowserId: "",
      EnableMouseModeOnCtrl: false,
      RemoveLineBreaks: false,
      PreferredDomain: "com",
      MyMemoryEmail: "dev@hibi.app",
      LibreTranslateUrl: "http://localhost:5000",
      LibreTranslateApiKey: "lt-super-secret-key-2026",
    },
    Proxy: { Host: "", Port: 0, Username: "", Password: "", ProxyType: 0, Scheme: 0 },
  } as unknown as Options;

  const inv = countSecretFieldsInOptions(sampleOpts);
  assert.equal(inv.libreTranslateApiKey, true);
  assert.equal(inv.total, 1);

  const redacted = redactOptionsSecretsForStorage(sampleOpts);
  assert.equal(redacted.Advanced.LibreTranslateApiKey, "");
  assert.equal(redacted.Advanced.LibreTranslateUrl, "http://localhost:5000");
  assert.equal(redacted.Advanced.MyMemoryEmail, "dev@hibi.app");

  const withCipher = {
    ...sampleOpts,
    Advanced: {
      ...sampleOpts.Advanced,
      LibreTranslateApiKey: "enc:v1:AAAA1234==",
    },
  };
  const stripped = stripUnreadableCiphertextSecrets(withCipher);
  assert.equal(stripped.strippedCount, 1);
  assert.equal(stripped.options.Advanced.LibreTranslateApiKey, "");
});
