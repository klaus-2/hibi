import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDeepLOneshotPayload,
  computeDeepLTimestamp,
  normalizeDeepLLanguageCode,
  parseDeepLOneshotResponse,
  serializeDeepLRpcBody,
  translateWithDeepLFreeOneshot,
} from "./deeplFreeOneshot";

describe("DeepL Free Oneshot (LMT_handle_texts)", () => {
  it("computes the exact i-weighted timestamp invariant", () => {
    // "initial insight" has 5 'i' characters (i-n-i-t-i-a-l i-n-s-i-g-h-t) -> iCount = 6
    const ts6 = computeDeepLTimestamp(["initial insight"], 1_700_000_000_123);
    assert.equal(ts6 % 6, 0);
    assert.ok(ts6 > 1_700_000_000_123);

    // "init insight" has 4 'i' characters -> iCount = 5
    const ts5 = computeDeepLTimestamp(["init insight"], 1_700_000_000_123);
    assert.equal(ts5 % 5, 0);

    // No 'i' characters -> iCount = 1 -> ts = now + 1
    assert.equal(computeDeepLTimestamp(["hello world"], 1_000), 1_001);
  });

  it("applies authentic JSON-RPC method colon spacing based on RPC id", () => {
    const idWide = 29 * 100_000 - 5; // (id + 5) % 29 === 0
    const wideBody = serializeDeepLRpcBody({ jsonrpc: "2.0", method: "LMT_handle_texts", id: idWide }, idWide);
    assert.ok(wideBody.includes('"method" : "LMT_handle_texts"'));

    const idNormal = 1_000_001; // neither divisible
    const normalBody = serializeDeepLRpcBody(
      { jsonrpc: "2.0", method: "LMT_handle_texts", id: idNormal },
      idNormal
    );
    assert.ok(normalBody.includes('"method": "LMT_handle_texts"'));
  });

  it("normalizes source/target languages and builds LMT_handle_texts oneshot payloads", () => {
    assert.equal(normalizeDeepLLanguageCode("auto", "source"), "auto");
    assert.equal(normalizeDeepLLanguageCode("pt", "target"), "PT-BR");
    assert.equal(normalizeDeepLLanguageCode("pt-PT", "target"), "PT-PT");
    assert.equal(normalizeDeepLLanguageCode("zh-CN", "target"), "ZH");

    const built = buildDeepLOneshotPayload({
      text: "Hello\nWorld",
      sourceLang: "en",
      targetLang: "pt",
      id: 1_000_001,
      nowMs: 1_700_000_000_000,
    });
    assert.equal(built.targetBase, "PT");
    assert.equal(built.regionalVariant, "PT-BR");
    const parsed = JSON.parse(built.body) as {
      method: string;
      params: {
        texts: Array<{ text: string }>;
        commonJobParams: { regionalVariant?: string };
      };
    };
    assert.equal(parsed.method, "LMT_handle_texts");
    assert.equal(parsed.params.texts.length, 2);
    assert.equal(parsed.params.commonJobParams.regionalVariant, "PT-BR");
  });

  it("parses LMT_handle_texts responses with alternatives and retries 429 honoring Retry-After", async () => {
    const parsed = parseDeepLOneshotResponse({
      jsonrpc: "2.0",
      id: 123,
      result: {
        lang: "EN",
        texts: [
          {
            text: "Olá mundo",
            alternatives: [{ text: "Oi mundo" }, { text: "Saudações mundo" }],
          },
        ],
      },
    });
    assert.equal(parsed.translation, "Olá mundo");
    assert.equal(parsed.detectedSourceLang, "EN");
    assert.deepEqual(parsed.alternatives, ["Oi mundo", "Saudações mundo"]);

    let attempts = 0;
    const res = await translateWithDeepLFreeOneshot({
      text: "Hello world",
      sourceLang: "auto",
      targetLang: "pt-BR",
      randomId: () => 2_000_002,
      resilience: { maxRetries: 2, baseBackoffMs: 50, maxBackoffMs: 100, circuitBreakerEnabled: false },
      fetchImpl: async () => {
        attempts += 1;
        if (attempts === 1) {
          return new Response("too many", {
            status: 429,
            headers: { "Retry-After": "0" },
          });
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2_000_002,
            result: {
              lang: "EN",
              texts: [{ text: "Olá mundo", alternatives: [{ text: "Oi mundo" }] }],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      },
    });

    assert.equal(res.translation, "Olá mundo");
    assert.equal(res.detectedSourceLang, "EN");
    assert.equal(res.targetLang, "PT-BR");
    assert.equal(res.methodUsed, "LMT_handle_texts");
    assert.equal(res.attempts, 2);
  });
});
