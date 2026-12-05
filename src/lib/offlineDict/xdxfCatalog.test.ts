import test from "node:test";
import assert from "node:assert/strict";
import {
  XdxfIntegrityError,
  computeSha256Hex,
  downloadAndVerifyCatalogPack,
  filterXdxfCatalog,
  formatShortSha256,
  getXdxfCatalogPayload,
  isValidXdxfCatalogId,
  listXdxfCatalogSpecs,
  verifyXdxfCatalogIntegrity,
  type XdxfInstallStage,
} from "./xdxfCatalog";

test("xdxfCatalog — every curated pack has valid XDXF entries and pinned 64-hex SHA-256", async () => {
  const specs = listXdxfCatalogSpecs();
  assert.ok(specs.length >= 6);

  for (const spec of specs) {
    assert.ok(isValidXdxfCatalogId(spec.id), `expected valid id: ${spec.id}`);
    assert.match(spec.sha256, /^[0-9a-f]{64}$/);
    assert.ok(spec.entryCount >= 8, `pack ${spec.id} should contain rich entries`);
    const payload = getXdxfCatalogPayload(spec.id);
    assert.ok(payload);
    const webCryptoHash = await computeSha256Hex(payload.bytes);
    assert.equal(webCryptoHash, spec.sha256, `Web Crypto SHA-256 must match pinned digest for ${spec.id}`);
  }
});

test("xdxfCatalog — rejects path traversal and unknown catalog IDs", () => {
  assert.equal(isValidXdxfCatalogId("../etc/passwd"), false);
  assert.equal(isValidXdxfCatalogId("xdxf-en-pt-core/extra"), false);
  assert.equal(isValidXdxfCatalogId("unknown-pack"), false);
  assert.equal(getXdxfCatalogPayload("../../secret"), null);
});

test("xdxfCatalog — verifyXdxfCatalogIntegrity detects single-byte tampering", async () => {
  const payload = getXdxfCatalogPayload("xdxf-en-pt-core");
  assert.ok(payload);

  const valid = await verifyXdxfCatalogIntegrity(payload.bytes, payload.spec.sha256);
  assert.equal(valid.ok, true);

  const tampered = new Uint8Array(payload.bytes);
  tampered[tampered.length - 2] ^= 0x01;
  const invalid = await verifyXdxfCatalogIntegrity(tampered, payload.spec.sha256);
  assert.equal(invalid.ok, false);
  assert.notEqual(invalid.computedSha256, invalid.expectedSha256);
});

test("xdxfCatalog — downloadAndVerifyCatalogPack runs downloading -> verifying -> indexing -> installed, degrades HTTP 200 bad bytes to bundled, and rejects under strictNetworkIntegrity", async () => {
  const payload = getXdxfCatalogPayload("xdxf-dev-systems-en-pt");
  assert.ok(payload);

  const stages: XdxfInstallStage[] = [];
  const okFetch: typeof fetch = async () =>
    new Response(payload.xml, {
      status: 200,
      headers: { "Content-Type": "application/xml" },
    });

  const outcome = await downloadAndVerifyCatalogPack("xdxf-dev-systems-en-pt", {
    fetchImpl: okFetch,
    onProgress: (p) => stages.push(p.stage),
  });

  assert.equal(outcome.source, "network");
  assert.equal(outcome.computedSha256, payload.spec.sha256);
  assert.equal(outcome.parsed.entries.length, payload.spec.entryCount);
  assert.ok(stages.includes("downloading"));
  assert.ok(stages.includes("verifying"));
  assert.ok(stages.includes("indexing"));
  assert.equal(stages[stages.length - 1], "installed");

  const spaHtmlFetch: typeof fetch = async () =>
    new Response("<!doctype html><html><body><div id='root'></div></body></html>", {
      status: 200,
      headers: { "Content-Type": "text/html" },
    });

  const degradedSpa = await downloadAndVerifyCatalogPack("xdxf-dev-systems-en-pt", {
    fetchImpl: spaHtmlFetch,
  });
  assert.equal(degradedSpa.source, "bundled");
  assert.equal(degradedSpa.computedSha256, payload.spec.sha256);
  assert.equal(degradedSpa.parsed.entries.length, payload.spec.entryCount);

  const badFetch: typeof fetch = async () =>
    new Response("<xdxf><lexicon><ar><k>tampered</k><def>bad</def></ar></lexicon></xdxf>", {
      status: 200,
      headers: { "Content-Type": "application/xml" },
    });

  const degradedBad = await downloadAndVerifyCatalogPack("xdxf-dev-systems-en-pt", {
    fetchImpl: badFetch,
  });
  assert.equal(degradedBad.source, "bundled");
  assert.equal(degradedBad.computedSha256, payload.spec.sha256);

  await assert.rejects(
    () =>
      downloadAndVerifyCatalogPack("xdxf-dev-systems-en-pt", {
        fetchImpl: badFetch,
        strictNetworkIntegrity: true,
      }),
    (err: unknown) => err instanceof XdxfIntegrityError
  );
});

test("xdxfCatalog — filters by query, language pair, and category cleanly", () => {
  const specs = listXdxfCatalogSpecs();
  const enPt = filterXdxfCatalog(specs, { langPair: "EN->PT" });
  assert.ok(enPt.length >= 2);
  assert.ok(enPt.every((s) => s.sourceLang === "EN" && s.targetLang === "PT"));

  const tech = filterXdxfCatalog(specs, { category: "technical" });
  assert.equal(tech.length, 1);
  assert.equal(tech[0]?.id, "xdxf-dev-systems-en-pt");

  const search = filterXdxfCatalog(specs, { query: "idempotency" });
  assert.equal(search.length, 1);
  assert.equal(formatShortSha256(search[0].sha256).length, 15);
});
