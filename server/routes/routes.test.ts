import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type http from "node:http";
import { createApiApp } from "../../server";

describe("Express modular domain routers (health, ai, ocr, plugins, i18n)", () => {
  let server: http.Server;
  let baseUrl = "";

  before(async () => {
    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("health router serves liveness, full health snapshot, bootstrap assets, and validates params", async () => {
    const liveResp = await fetch(`${baseUrl}/api/health/live`);
    assert.equal(liveResp.status, 200);
    const liveJson = (await liveResp.json()) as Record<string, unknown>;
    assert.equal(liveJson.status, "ok");
    assert.equal(typeof liveJson.version, "string");

    const healthResp = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthResp.status, 200);
    const healthJson = (await healthResp.json()) as Record<string, unknown>;
    assert.equal(healthJson.runtime, "express-server");
    assert.ok(Array.isArray(healthJson.subsystems));

    const assetsResp = await fetch(`${baseUrl}/api/bootstrap/assets`);
    assert.equal(assetsResp.status, 200);
    const assetsJson = (await assetsResp.json()) as Record<string, unknown>;
    assert.ok(Array.isArray(assetsJson.languages));
    assert.ok(Array.isArray(assetsJson.services));

    const resetResp = await fetch(`${baseUrl}/api/health/reset-circuits`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "ai:nonexistent" }),
    });
    assert.equal(resetResp.status, 200);

    const badFontResp = await fetch(`${baseUrl}/api/fonts/pdf/not-a-valid-font`);
    assert.equal(badFontResp.status, 400);

    const capsResp = await fetch(`${baseUrl}/api/platform/capabilities`);
    assert.equal(capsResp.status, 200);
    const capsJson = (await capsResp.json()) as Record<string, unknown>;
    assert.equal(typeof capsJson.platform, "string");
  });

  it("ai router enforces input validation, SSRF metadata blocking, and loopback-only local discovery", async () => {
    const emptyTranslate = await fetch(`${baseUrl}/api/services/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId: 1, text: "   " }),
    });
    assert.equal(emptyTranslate.status, 400);

    const ssrfResp = await fetch(`${baseUrl}/api/byok/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service: {
          id: "ssrf-test",
          numericId: 999,
          name: "SSRF",
          provider: "openai",
          capability: "translation",
          apiFormat: "openai-chat",
          authMode: "none",
          baseUrl: "http://169.254.169.254/latest/meta-data",
          apiKey: "",
          model: "test",
          enabled: true,
          customHeaders: [],
        },
        text: "Hello",
      }),
    });
    assert.equal(ssrfResp.status, 502);
    const ssrfJson = (await ssrfResp.json()) as { error: string };
    assert.match(ssrfJson.error, /Blocked metadata endpoint/i);

    const badTransform = await fetch(`${baseUrl}/api/byok/transform`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service: {
          id: "t1",
          numericId: 1001,
          name: "Test",
          provider: "openai",
          capability: "translation",
          apiFormat: "openai-chat",
          authMode: "none",
          baseUrl: "https://api.example.com/v1",
          apiKey: "",
          model: "m",
          enabled: true,
          customHeaders: [],
        },
        text: "Hello",
        mode: "invalid-mode",
      }),
    });
    assert.equal(badTransform.status, 400);

    const nonLoopbackDiscover = await fetch(`${baseUrl}/api/local-ai/discover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ollamaUrl: "https://evil.example.com" }),
    });
    assert.equal(nonLoopbackDiscover.status, 400);

    const emptySpeak = await fetch(`${baseUrl}/api/voices/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "" }),
    });
    assert.equal(emptySpeak.status, 400);
  });

  it("ocr router validates images, blocks SSRF on BYOK OCR, and validates Wikimedia query", async () => {
    const emptyLens = await fetch(`${baseUrl}/api/ocr/google-lens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageBase64: "" }),
    });
    assert.equal(emptyLens.status, 400);

    const emptyNative = await fetch(`${baseUrl}/api/ocr/native`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageBase64: "" }),
    });
    assert.equal(emptyNative.status, 400);

    const ssrfOcr = await fetch(`${baseUrl}/api/byok/ocr`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service: {
          id: "ssrf-ocr",
          numericId: 998,
          name: "SSRF OCR",
          provider: "openai",
          capability: "ocr",
          apiFormat: "openai-chat",
          authMode: "none",
          baseUrl: "http://metadata.google.internal/computeMetadata/v1",
          apiKey: "",
          model: "vision",
          enabled: true,
          customHeaders: [],
        },
        imageBase64: "AAAA",
      }),
    });
    assert.equal(ssrfOcr.status, 502);
    const ssrfOcrJson = (await ssrfOcr.json()) as { error: string };
    assert.match(ssrfOcrJson.error, /Blocked metadata endpoint/i);

    const emptyWiki = await fetch(`${baseUrl}/api/wikimedia/search`);
    assert.equal(emptyWiki.status, 400);
  });

  it("plugins router serves registry/docs, enforces bundle caps, and restricts Anki endpoints", async () => {
    const regResp = await fetch(`${baseUrl}/api/plugins/registry`);
    assert.equal(regResp.status, 200);
    const regJson = (await regResp.json()) as Record<string, unknown>;
    assert.equal(regJson.source, "server");
    assert.ok(regJson.registry);

    const docsResp = await fetch(`${baseUrl}/api/plugins/docs`);
    assert.equal(docsResp.status, 200);
    const docsJson = (await docsResp.json()) as Record<string, unknown>;
    assert.equal(docsJson.source, "server-fs");

    const invalidManifest = await fetch(`${baseUrl}/api/plugins/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manifest: {}, code: "export default {};" }),
    });
    assert.equal(invalidManifest.status, 400);

    const badAnkiHost = await fetch(`${baseUrl}/api/anki/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com", payload: { action: "version" } }),
    });
    assert.equal(badAnkiHost.status, 400);

    const badMediaHost = await fetch(`${baseUrl}/api/anki/fetch-media`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/pic.png" }),
    });
    assert.equal(badMediaHost.status, 400);
  });

  it("i18n router lists locales/XDXF catalog, blocks locale path traversal, and validates spellcheck", async () => {
    const localesResp = await fetch(`${baseUrl}/api/i18n/locales`);
    assert.equal(localesResp.status, 200);
    const localesJson = (await localesResp.json()) as { locales: unknown[] };
    assert.ok(Array.isArray(localesJson.locales) && localesJson.locales.length > 0);

    const traversalPut = await fetch(`${baseUrl}/api/i18n/locales/..%2Fevil`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rawToml: "[meta]\ncode = 'en'\n" }),
    });
    assert.equal(traversalPut.status, 400);

    const traversalDelete = await fetch(`${baseUrl}/api/i18n/locales/..%2Fevil`, {
      method: "DELETE",
    });
    assert.equal(traversalDelete.status, 400);

    const xdxfCatalog = await fetch(`${baseUrl}/api/dictionaries/xdxf/catalog`);
    assert.equal(xdxfCatalog.status, 200);
    const xdxfJson = (await xdxfCatalog.json()) as { dictionaries: unknown[] };
    assert.ok(Array.isArray(xdxfJson.dictionaries));

    const missingXdxf = await fetch(`${baseUrl}/api/dictionaries/xdxf/nonexistent-dict`);
    assert.equal(missingXdxf.status, 404);

    const emptyWord = await fetch(`${baseUrl}/api/spellcheck/add-word`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ word: "   " }),
    });
    assert.equal(emptyWord.status, 400);
  });

  it("shared JSON error handler rejects malformed JSON payloads with HTTP 400", async () => {
    const resp = await fetch(`${baseUrl}/api/byok/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    });
    assert.equal(resp.status, 400);
    const json = (await resp.json()) as { error: string };
    assert.equal(json.error, "Invalid JSON request body.");
  });
});
