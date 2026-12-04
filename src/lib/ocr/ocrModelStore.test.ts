import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import {
  BUNDLED_TESSERACT_LANGS,
  HIBI_TESSDATA_CACHE_PATH,
  OcrStrictPinError,
  TESSERACT_ASSET_PATHS,
  buildOfflineUnavailableMessage,
  buildRemoteTraineddataUrls,
  createMemoryOcrKvStore,
  downloadOcrModel,
  ensureOcrModelReady,
  formatModelByteSize,
  getCacheKeyForLang,
  getDefaultRequirePinnedSha256,
  getLegacyCacheKeyForLang,
  importTraineddataBytes,
  inferTesseractLangFromFilename,
  isGzipBytes,
  listOcrModelStatuses,
  registerDefaultRequirePinnedSha256,
  removeCachedOcrModel,
  resetOcrModelStoreCacheForTests,
  validateTraineddataBytes,
  type BundledTesseractManifest,
} from "./ocrModelStore";

function makeFakeTraineddata(size = 24_576): Uint8Array {
  const buf = new Uint8Array(crypto.randomBytes(size));
  buf[0] = 0x0b;
  buf[1] = 0x00;
  return buf;
}

function makeFakeGzipTraineddata(raw?: Uint8Array): Uint8Array {
  const payload = raw ?? makeFakeTraineddata(32_768);
  return new Uint8Array(zlib.gzipSync(payload));
}

test("ocrModelStore — bundled self-hosted assets and manifest exist on disk with valid SHA-256", () => {
  const publicTesseractDir = path.resolve(process.cwd(), "public/tesseract");
  assert.equal(fs.existsSync(path.join(publicTesseractDir, "worker.min.js")), true);
  assert.equal(
    fs.existsSync(path.join(publicTesseractDir, "core/tesseract-core-lstm.wasm.js")),
    true
  );
  assert.equal(
    fs.existsSync(path.join(publicTesseractDir, "core/tesseract-core-simd-lstm.wasm.js")),
    true
  );
  assert.equal(
    fs.existsSync(path.join(publicTesseractDir, "core/tesseract-core-relaxedsimd-lstm.wasm.js")),
    true
  );

  const manifestPath = path.join(publicTesseractDir, "tessdata/manifest.json");
  assert.equal(fs.existsSync(manifestPath), true);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as BundledTesseractManifest;

  for (const lang of BUNDLED_TESSERACT_LANGS) {
    assert.ok(manifest.bundledLanguages.includes(lang), `Missing bundled language ${lang}`);
    const info = manifest.models[lang];
    assert.ok(info, `Missing manifest entry for ${lang}`);
    const filePath = path.join(publicTesseractDir, "tessdata", info.file);
    assert.equal(fs.existsSync(filePath), true, `Missing bundled file ${filePath}`);
    const fileBytes = new Uint8Array(fs.readFileSync(filePath));
    assert.equal(fileBytes.byteLength, info.gzipBytes);
    assert.equal(isGzipBytes(fileBytes), true);
    const actualHash = crypto.createHash("sha256").update(fileBytes).digest("hex");
    assert.equal(actualHash, info.sha256);
  }
});

test("ocrModelStore — validates binary payloads and rejects HTML/corrupt responses", () => {
  const validRaw = makeFakeTraineddata();
  const validGz = makeFakeGzipTraineddata(validRaw);
  assert.deepEqual(validateTraineddataBytes(validRaw), { valid: true, isGzip: false });
  assert.deepEqual(validateTraineddataBytes(validGz), { valid: true, isGzip: true });

  assert.equal(validateTraineddataBytes(new Uint8Array(1024)).valid, false);
  const html404 = new TextEncoder().encode("<!DOCTYPE html><html><body>404</body></html>".repeat(600));
  assert.equal(validateTraineddataBytes(html404).valid, false);
  const jsonErr = new TextEncoder().encode('{"error":"not found"}'.repeat(1000));
  assert.equal(validateTraineddataBytes(jsonErr).valid, false);
});

test("ocrModelStore — infers safe Tesseract language codes from filenames and formats sizes", () => {
  assert.equal(inferTesseractLangFromFilename("jpn.traineddata.gz"), "jpn");
  assert.equal(inferTesseractLangFromFilename("chi_sim.traineddata"), "chi_sim");
  assert.equal(inferTesseractLangFromFilename("C:\\Downloads\\POR.traineddata.gz"), "por");
  assert.equal(inferTesseractLangFromFilename("../etc/passwd"), null);
  assert.equal(inferTesseractLangFromFilename("invalid name.traineddata"), null);

  assert.equal(formatModelByteSize(512 * 1024), "512 KB");
  assert.equal(formatModelByteSize(2_500_000), "2.4 MB");

  const urls = buildRemoteTraineddataUrls("jpn");
  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes("cdn.jsdelivr.net"));
  assert.ok(urls[1].includes("unpkg.com"));
});

test("ocrModelStore — resolves pre-bundled models 100% offline with zero external CDN fetches", async () => {
  resetOcrModelStoreCacheForTests();
  const kv = createMemoryOcrKvStore();
  const rawModel = makeFakeTraineddata(28_000);
  const gzModel = makeFakeGzipTraineddata(rawModel);
  const gzSha = crypto.createHash("sha256").update(gzModel).digest("hex");

  const manifest: BundledTesseractManifest = {
    schemaVersion: 1,
    tesseractVersion: "7.0.0",
    coreVersion: "7.0.0",
    modelVersion: "4.0.0_best_int",
    workerFile: "worker.min.js",
    coreFiles: ["tesseract-core-lstm.wasm.js"],
    bundledLanguages: ["eng", "por", "spa"],
    models: {
      por: {
        code: "por",
        file: "por.traineddata.gz",
        gzipBytes: gzModel.byteLength,
        sha256: gzSha,
        version: "4.0.0_best_int",
      },
    },
  };

  const requestedUrls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    requestedUrls.push(url);
    if (url.startsWith("http://") || url.startsWith("https://")) {
      throw new Error(`Unexpected external network request while offline: ${url}`);
    }
    if (url === TESSERACT_ASSET_PATHS.manifestPath) {
      return new Response(JSON.stringify(manifest), { status: 200 });
    }
    if (url === `${TESSERACT_ASSET_PATHS.tessdataPath}/por.traineddata.gz`) {
      const body = new Uint8Array(gzModel.byteLength);
      body.set(gzModel);
      return new Response(body, {
        status: 200,
        headers: { "content-length": String(body.byteLength) },
      });
    }
    return new Response("Not Found", { status: 404 });
  };

  // Offline first run: loads from same-origin bundled asset and populates IndexedDB
  const first = await ensureOcrModelReady("por", {
    deps: {
      kv,
      fetchImpl: fakeFetch,
      isOnline: () => false,
      decompressGzip: async (b) => new Uint8Array(zlib.gunzipSync(b)),
      sha256Hex: async (b) => crypto.createHash("sha256").update(b).digest("hex"),
      now: () => 1_700_000_000_000,
    },
  });

  assert.equal(first.source, "bundled");
  assert.equal(first.fromCache, false);
  assert.equal(first.sizeBytes, rawModel.byteLength);
  assert.equal(
    requestedUrls.every((u) => u.startsWith("/tesseract/")),
    true,
    "Must only fetch same-origin /tesseract/ assets"
  );

  // Second run: hits IndexedDB directly with zero fetch calls
  requestedUrls.length = 0;
  const second = await ensureOcrModelReady("por", {
    deps: {
      kv,
      fetchImpl: fakeFetch,
      isOnline: () => false,
    },
  });
  assert.equal(second.fromCache, true);
  assert.equal(second.source, "bundled");
  assert.equal(requestedUrls.length, 0);
});

test("ocrModelStore — migrates legacy ./lang.traineddata cache and handles offline non-bundled errors cleanly", async () => {
  const kv = createMemoryOcrKvStore();
  const legacyBytes = makeFakeTraineddata(22_000);
  await kv.set(getLegacyCacheKeyForLang("fra"), legacyBytes);

  const migrated = await ensureOcrModelReady("fra", {
    deps: {
      kv,
      fetchImpl: async () => {
        throw new Error("Should not hit network when legacy cache exists");
      },
      isOnline: () => false,
    },
  });
  assert.equal(migrated.fromCache, true);
  assert.equal(migrated.sizeBytes, legacyBytes.byteLength);
  const storedUnderNewKey = await kv.get<Uint8Array>(getCacheKeyForLang("fra"));
  assert.equal(storedUnderNewKey?.byteLength, legacyBytes.byteLength);

  // Offline request for uncached non-bundled language returns actionable Portuguese error
  await assert.rejects(
    () =>
      ensureOcrModelReady("jpn", {
        deps: {
          kv,
          fetchImpl: async () => new Response("Not Found", { status: 404 }),
          isOnline: () => false,
        },
      }),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /Japonês \(jpn\)/);
      assert.match(msg, /eng/);
      assert.match(msg, /por/);
      assert.match(msg, /fra/);
      return true;
    }
  );
  assert.match(buildOfflineUnavailableMessage("kor", ["por", "eng"]), /Coreano \(kor\)/);
});

test("ocrModelStore — falls back to secondary mirror on download failure and supports air-gapped manual import + removal", async () => {
  const kv = createMemoryOcrKvStore();
  const rawDeu = makeFakeTraineddata(26_000);
  const gzDeu = makeFakeGzipTraineddata(rawDeu);
  const attempts: string[] = [];

  const mirrorFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    attempts.push(url);
    if (url.includes("cdn.jsdelivr.net")) {
      return new Response("CDN outage", { status: 503 });
    }
    if (url.includes("unpkg.com")) {
      const body = new Uint8Array(gzDeu.byteLength);
      body.set(gzDeu);
      return new Response(body, { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  const downloaded = await ensureOcrModelReady("deu", {
    deps: {
      kv,
      fetchImpl: mirrorFetch,
      isOnline: () => true,
      decompressGzip: async (b) => new Uint8Array(zlib.gunzipSync(b)),
    },
  });
  assert.equal(downloaded.source, "downloaded");
  assert.equal(attempts.some((u) => u.includes("cdn.jsdelivr.net")), true);
  assert.equal(attempts.some((u) => u.includes("unpkg.com")), true);

  // Air-gapped manual import of a custom language
  const rawJpn = makeFakeTraineddata(30_000);
  const imported = await importTraineddataBytes(rawJpn, "jpn", { kv });
  assert.equal(imported.source, "imported");
  assert.equal(imported.tessLang, "jpn");

  const statuses = await listOcrModelStatuses({
    kv,
    fetchImpl: async () => new Response("Not Found", { status: 404 }),
  });
  const jpnStatus = statuses.find((s) => s.code === "jpn");
  const deuStatus = statuses.find((s) => s.code === "deu");
  const engStatus = statuses.find((s) => s.code === "eng");
  assert.equal(jpnStatus?.readyOffline, true);
  assert.equal(jpnStatus?.source, "imported");
  assert.equal(deuStatus?.readyOffline, true);
  assert.equal(engStatus?.bundled, true);
  assert.equal(engStatus?.readyOffline, true);

  // Remove cached model
  await removeCachedOcrModel("deu", { kv });
  assert.equal(await kv.get(`${HIBI_TESSDATA_CACHE_PATH}/deu.traineddata`), undefined);
});

test("ocrModelStore — enforces pinned SHA-256 on remote downloads, fails over tampered mirrors, and supports strict pin mode", async () => {
  resetOcrModelStoreCacheForTests();
  const kv = createMemoryOcrKvStore();
  const rawIta = makeFakeTraineddata(26_000);
  const validGz = makeFakeGzipTraineddata(rawIta);
  const tamperedGz = makeFakeGzipTraineddata(makeFakeTraineddata(26_000));
  const expectedSha = crypto.createHash("sha256").update(validGz).digest("hex");
  const computeSha = async (b: Uint8Array) =>
    crypto.createHash("sha256").update(b).digest("hex");

  const mirrorAttempts: string[] = [];
  const fetchWithTamperedPrimary: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    mirrorAttempts.push(url);
    if (url.includes("cdn.jsdelivr.net")) {
      const body = new Uint8Array(tamperedGz.byteLength);
      body.set(tamperedGz);
      return new Response(body, { status: 200 });
    }
    if (url.includes("unpkg.com")) {
      const body = new Uint8Array(validGz.byteLength);
      body.set(validGz);
      return new Response(body, { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  // Primary mirror serves tampered bytes -> rejected by SHA-256 pin -> unpkg mirror succeeds
  const result = await ensureOcrModelReady("ita", {
    deps: {
      kv,
      fetchImpl: fetchWithTamperedPrimary,
      isOnline: () => true,
      decompressGzip: async (b) => new Uint8Array(zlib.gunzipSync(b)),
      sha256Hex: computeSha,
      pinnedChecksums: { ita: expectedSha },
    },
  });
  assert.equal(result.source, "downloaded");
  assert.equal(result.integrity, "sha256-pinned");
  assert.equal(result.sha256, expectedSha);
  assert.equal(mirrorAttempts.some((u) => u.includes("cdn.jsdelivr.net")), true);
  assert.equal(mirrorAttempts.some((u) => u.includes("unpkg.com")), true);

  // If ALL mirrors fail SHA-256 verification, model must NOT be cached
  await assert.rejects(
    () =>
      ensureOcrModelReady("fra", {
        deps: {
          kv,
          fetchImpl: async (input) => {
            const url = typeof input === "string" ? input : input.toString();
            if (url.startsWith("/tesseract/")) return new Response("Not Found", { status: 404 });
            const body = new Uint8Array(tamperedGz.byteLength);
            body.set(tamperedGz);
            return new Response(body, { status: 200 });
          },
          isOnline: () => true,
          sha256Hex: computeSha,
          pinnedChecksums: { fra: expectedSha },
        },
      }),
    /SHA-256 divergente/
  );
  assert.equal(await kv.get(getCacheKeyForLang("fra")), undefined);

  // Strict pin mode rejects unpinned remote language before any network request
  let remoteFetches = 0;
  await assert.rejects(
    () =>
      ensureOcrModelReady("rus", {
        requirePinnedSha256: true,
        deps: {
          kv,
          fetchImpl: async (input) => {
            const url = typeof input === "string" ? input : input.toString();
            if (url.startsWith("https://")) remoteFetches += 1;
            return new Response("Not Found", { status: 404 });
          },
          isOnline: () => true,
          sha256Hex: computeSha,
        },
      }),
    /checksum SHA-256 pinado/
  );
  assert.equal(remoteFetches, 0);

  // Unpinned remote download records actual SHA-256 and magic-bytes-only integrity
  const unpinned = await ensureOcrModelReady("nld", {
    deps: {
      kv,
      fetchImpl: async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("/tesseract/")) return new Response("Not Found", { status: 404 });
        const body = new Uint8Array(validGz.byteLength);
        body.set(validGz);
        return new Response(body, { status: 200 });
      },
      isOnline: () => true,
      decompressGzip: async (b) => new Uint8Array(zlib.gunzipSync(b)),
      sha256Hex: computeSha,
    },
  });
  assert.equal(unpinned.integrity, "magic-bytes-only");
  assert.equal(unpinned.sha256, expectedSha);
});

test("ocrModelStore — default requirePinnedSha256 policy bridge enforces strict mode across ensure/download and supports explicit overrides", async () => {
  resetOcrModelStoreCacheForTests();
  const kv = createMemoryOcrKvStore();
  const rawPol = makeFakeTraineddata(26_000);
  const validGz = makeFakeGzipTraineddata(rawPol);
  const expectedSha = crypto.createHash("sha256").update(validGz).digest("hex");
  const computeSha = async (b: Uint8Array) =>
    crypto.createHash("sha256").update(b).digest("hex");

  assert.equal(getDefaultRequirePinnedSha256(), false);

  try {
    registerDefaultRequirePinnedSha256(() => true);
    assert.equal(getDefaultRequirePinnedSha256(), true);

    // Unpinned language is rejected by default policy with OcrStrictPinError before any remote fetch
    let remoteCalls = 0;
    await assert.rejects(
      () =>
        downloadOcrModel("jpn", {
          deps: {
            kv,
            fetchImpl: async (input) => {
              const url = typeof input === "string" ? input : input.toString();
              if (url.startsWith("https://")) remoteCalls += 1;
              return new Response("Not Found", { status: 404 });
            },
            isOnline: () => true,
            sha256Hex: computeSha,
          },
        }),
      (err: unknown) => {
        assert.ok(err instanceof OcrStrictPinError);
        assert.equal(err.code, "OCR_STRICT_PIN_BLOCKED");
        assert.equal(err.tessLang, "jpn");
        return true;
      }
    );
    assert.equal(remoteCalls, 0);

    // Pinned language succeeds even while default strict policy is active
    const pinnedRes = await downloadOcrModel("pol", {
      deps: {
        kv,
        fetchImpl: async (input) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.startsWith("/tesseract/")) return new Response("Not Found", { status: 404 });
          const body = new Uint8Array(validGz.byteLength);
          body.set(validGz);
          return new Response(body, { status: 200 });
        },
        isOnline: () => true,
        decompressGzip: async (b) => new Uint8Array(zlib.gunzipSync(b)),
        sha256Hex: computeSha,
        pinnedChecksums: { pol: expectedSha },
      },
    });
    assert.equal(pinnedRes.integrity, "sha256-pinned");
    assert.equal(pinnedRes.sha256, expectedSha);

    // Explicit requirePinnedSha256: false overrides default policy
    const overrideRes = await ensureOcrModelReady("tur", {
      requirePinnedSha256: false,
      deps: {
        kv,
        fetchImpl: async (input) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.startsWith("/tesseract/")) return new Response("Not Found", { status: 404 });
          const body = new Uint8Array(validGz.byteLength);
          body.set(validGz);
          return new Response(body, { status: 200 });
        },
        isOnline: () => true,
        decompressGzip: async (b) => new Uint8Array(zlib.gunzipSync(b)),
        sha256Hex: computeSha,
      },
    });
    assert.equal(overrideRes.integrity, "magic-bytes-only");
  } finally {
    registerDefaultRequirePinnedSha256(null);
    assert.equal(getDefaultRequirePinnedSha256(), false);
  }
});


