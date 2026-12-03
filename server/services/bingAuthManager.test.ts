import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BingAuthManager,
  isBingAuthFailure,
  normalizeBingLanguageCode,
  parseBingTranslatorPageTokens,
  parseJwtExpiryMs,
} from "./bingAuthManager";

function makeFakeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds, iss: "edge-test" })).toString("base64url");
  return `${header}.${payload}.fakesig`;
}

describe("BingAuthManager (Edge JWT + Web Session + Auto Re-Auth)", () => {
  it("parses JWT exp claims and Bing HTML AbusePreventionHelper tokens", () => {
    const expSec = 1_800_000_000;
    const jwt = makeFakeJwt(expSec);
    assert.equal(parseJwtExpiryMs(jwt), expSec * 1000);
    assert.equal(parseJwtExpiryMs("not-a-jwt"), null);

    const html = `
      <script>
        var _G = { IG:"ABC1234567890XYZ" };
        var params_AbusePreventionHelper = [1733000000000,"tok_secret_98765",3600000];
      </script>
      <div data-iid="translator.5028"></div>
    `;
    const parsed = parseBingTranslatorPageTokens(html);
    assert.ok(parsed);
    assert.equal(parsed.ig, "ABC1234567890XYZ");
    assert.equal(parsed.iid, "translator.5028");
    assert.equal(parsed.key, "1733000000000");
    assert.equal(parsed.token, "tok_secret_98765");
    assert.equal(parsed.ttlMs, 3_600_000);
  });

  it("normalizes Hibi/ISO language codes and classifies Bing auth failures", () => {
    assert.equal(normalizeBingLanguageCode("auto"), "");
    assert.equal(normalizeBingLanguageCode("zh-CN"), "zh-Hans");
    assert.equal(normalizeBingLanguageCode("zh-TW"), "zh-Hant");
    assert.equal(normalizeBingLanguageCode("pt-BR"), "pt");
    assert.equal(normalizeBingLanguageCode("pt-PT"), "pt-pt");

    assert.equal(isBingAuthFailure(401, ""), true);
    assert.equal(isBingAuthFailure(403, ""), true);
    assert.equal(isBingAuthFailure(200, JSON.stringify({ statusCode: 205 })), true);
    assert.equal(isBingAuthFailure(200, JSON.stringify({ error: { code: 401000 } })), true);
    assert.equal(isBingAuthFailure(200, JSON.stringify([{ translations: [{ text: "Olá" }] }])), false);
  });

  it("deduplicates concurrent Edge JWT fetches (single-flight) and caches until proactive margin", async () => {
    let clock = 1_700_000_000_000;
    let authCalls = 0;
    const manager = new BingAuthManager({
      now: () => clock,
      fetchImpl: async () => {
        authCalls += 1;
        return new Response(makeFakeJwt(Math.floor((clock + 600_000) / 1000)), { status: 200 });
      },
    });

    const tokens = await Promise.all([
      manager.getEdgeToken(),
      manager.getEdgeToken(),
      manager.getEdgeToken(),
      manager.getEdgeToken(),
      manager.getEdgeToken(),
    ]);
    assert.equal(authCalls, 1);
    assert.equal(new Set(tokens.map((t) => t.jwt)).size, 1);

    // Still fresh 4 minutes later -> cache hit
    clock += 240_000;
    await manager.getEdgeToken();
    assert.equal(authCalls, 1);

    // Inside 60s proactive refresh margin -> triggers refresh
    clock += 310_000;
    await manager.getEdgeToken();
    assert.equal(authCalls, 2);
  });

  it("automatically re-authenticates once on 401 and succeeds transparently", async () => {
    let clock = 1_700_000_000_000;
    let authFetchCount = 0;
    let translateCallCount = 0;
    const staleJwt = makeFakeJwt(Math.floor((clock + 600_000) / 1000));
    const freshJwt = makeFakeJwt(Math.floor((clock + 1_200_000) / 1000));

    const fetchImpl: typeof fetch = async (url, init) => {
      const u = String(url);
      if (u.includes("edge.microsoft.com/translate/auth")) {
        authFetchCount += 1;
        return new Response(authFetchCount === 1 ? staleJwt : freshJwt, { status: 200 });
      }
      translateCallCount += 1;
      const authHeader =
        init?.headers && !Array.isArray(init.headers)
          ? (init.headers as Record<string, string>).Authorization
          : "";
      if (authHeader === `Bearer ${staleJwt}`) {
        return new Response(JSON.stringify({ error: { code: 401000, message: "Token expired" } }), {
          status: 401,
        });
      }
      return new Response(
        JSON.stringify([
          {
            detectedLanguage: { language: "en", score: 1 },
            translations: [{ text: "Bom dia", to: "pt" }],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    const manager = new BingAuthManager({ now: () => clock, fetchImpl });
    const res = await manager.translateWithAutoReauth({
      text: "Good morning",
      fromCode: "auto",
      toCode: "pt-BR",
    });

    assert.equal(res.translation, "Bom dia");
    assert.equal(res.detectedLanguageCode, "en");
    assert.equal(res.reauthenticated, true);
    assert.equal(authFetchCount, 2);
    assert.equal(translateCallCount, 2);
    assert.equal(manager.getStatus().reauthCount, 1);
  });
});
