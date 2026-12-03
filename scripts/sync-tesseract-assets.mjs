#!/usr/bin/env node
/**
 * Syncs self-hosted Tesseract.js v7 worker, LSTM WASM cores, and core pre-bundled
 * `.traineddata.gz` language models (`eng`, `por`, `spa`) into `public/tesseract/`
 * so local OCR works 100% offline from the very first run with zero CDN dependency.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const OUT_DIR = path.join(ROOT, "public", "tesseract");
const CORE_OUT_DIR = path.join(OUT_DIR, "core");
const TESSDATA_OUT_DIR = path.join(OUT_DIR, "tessdata");

const WORKER_SRC = path.join(ROOT, "node_modules", "tesseract.js", "dist", "worker.min.js");
const CORE_SRC_DIR = path.join(ROOT, "node_modules", "tesseract.js-core");
const LSTM_CORE_FILES = [
  "tesseract-core-lstm.wasm.js",
  "tesseract-core-simd-lstm.wasm.js",
  "tesseract-core-relaxedsimd-lstm.wasm.js",
];

// Core default languages bundled inside the app (~6.4 MB total gzipped, 4.0.0_best_int LSTM)
const BUNDLED_LANGS = ["eng", "por", "spa"];
const MODEL_VERSION = "4.0.0_best_int";

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function isGzipBuffer(buf) {
  return buf.length >= 16 && buf[0] === 0x1f && buf[1] === 0x8b;
}

async function downloadModel(lang) {
  const mirrors = [
    `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${lang}/${MODEL_VERSION}/${lang}.traineddata.gz`,
    `https://unpkg.com/@tesseract.js-data/${lang}/${MODEL_VERSION}/${lang}.traineddata.gz`,
  ];
  let lastErr = null;
  for (const url of mirrors) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} for ${url}`);
      }
      const arr = new Uint8Array(await resp.arrayBuffer());
      if (!isGzipBuffer(arr) || arr.length < 100_000) {
        throw new Error(`Invalid traineddata payload from ${url} (${arr.length} bytes)`);
      }
      return arr;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error(`Failed to download ${lang}.traineddata.gz`);
}

async function main() {
  fs.mkdirSync(CORE_OUT_DIR, { recursive: true });
  fs.mkdirSync(TESSDATA_OUT_DIR, { recursive: true });

  if (!fs.existsSync(WORKER_SRC)) {
    throw new Error(`Missing tesseract worker at ${WORKER_SRC}. Run npm install first.`);
  }
  fs.copyFileSync(WORKER_SRC, path.join(OUT_DIR, "worker.min.js"));

  for (const coreFile of LSTM_CORE_FILES) {
    const src = path.join(CORE_SRC_DIR, coreFile);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing tesseract WASM core at ${src}.`);
    }
    fs.copyFileSync(src, path.join(CORE_OUT_DIR, coreFile));
  }

  const manifestModels = {};
  for (const lang of BUNDLED_LANGS) {
    const dest = path.join(TESSDATA_OUT_DIR, `${lang}.traineddata.gz`);
    let bytes;
    if (fs.existsSync(dest)) {
      bytes = new Uint8Array(fs.readFileSync(dest));
      if (!isGzipBuffer(bytes) || bytes.length < 100_000) {
        bytes = await downloadModel(lang);
        fs.writeFileSync(dest, bytes);
      }
    } else {
      console.log(`Downloading bundled OCR model: ${lang}.traineddata.gz (${MODEL_VERSION})...`);
      bytes = await downloadModel(lang);
      fs.writeFileSync(dest, bytes);
    }
    manifestModels[lang] = {
      code: lang,
      file: `${lang}.traineddata.gz`,
      gzipBytes: bytes.length,
      sha256: sha256Hex(bytes),
      version: MODEL_VERSION,
    };
  }

  const tessPkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, "node_modules", "tesseract.js", "package.json"), "utf8")
  );
  const corePkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, "node_modules", "tesseract.js-core", "package.json"), "utf8")
  );

  const manifest = {
    schemaVersion: 1,
    tesseractVersion: tessPkg.version,
    coreVersion: corePkg.version,
    modelVersion: MODEL_VERSION,
    workerFile: "worker.min.js",
    coreFiles: LSTM_CORE_FILES,
    bundledLanguages: Object.keys(manifestModels),
    models: manifestModels,
  };

  fs.writeFileSync(
    path.join(TESSDATA_OUT_DIR, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8"
  );

  console.log(
    `Synced Tesseract v${tessPkg.version} worker + ${LSTM_CORE_FILES.length} WASM cores + ${BUNDLED_LANGS.length} bundled models (${BUNDLED_LANGS.join(", ")}) to public/tesseract/.`
  );
}

main().catch((err) => {
  console.error("Failed to sync Tesseract offline assets:", err);
  process.exit(1);
});
