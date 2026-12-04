import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RUST_MIGRATED_COMMANDS,
  decodeBase64ToBytes,
  decodeValidatedPdfFontPayload,
  formatBackendRuntimeLabel,
  isSupportedPdfFontId,
  isTrueTypeMagicBytes,
  normalizeGoogleFreeAction,
  normalizeI18nLocalesPayload,
  normalizePluginRegistryPayload,
} from "./rustBackendBridge";

describe("rustBackendBridge contracts & validators", () => {
  it("lists every Express-migrated command in the canonical Rust IPC inventory", () => {
    const required = [
      "get_system_health",
      "run_health_checks",
      "reset_health_circuits",
      "probe_google_free_health",
      "ocr_google_lens_structured",
      "translate_deepl_free",
      "search_wikimedia_commons",
      "get_pdf_unicode_font",
      "get_plugin_registry",
      "validate_plugin_package",
      "list_i18n_locales",
      "save_i18n_locale_override",
      "delete_i18n_locale_override",
    ];
    for (const cmd of required) {
      assert.ok(
        (RUST_MIGRATED_COMMANDS as readonly string[]).includes(cmd),
        `missing migrated command: ${cmd}`
      );
    }
  });

  it("validates PDF font IDs against the strict allowlist", () => {
    assert.equal(isSupportedPdfFontId("latin-regular"), true);
    assert.equal(isSupportedPdfFontId("cjk-jp"), true);
    assert.equal(isSupportedPdfFontId("devanagari"), true);
    assert.equal(isSupportedPdfFontId("../etc/passwd"), false);
    assert.equal(isSupportedPdfFontId("comic-sans"), false);
  });

  it("decodes base64 PDF font payloads and rejects non-TrueType headers", () => {
    const validSfnt = new Uint8Array([
      0x00, 0x01, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x80, 0x00, 0x03, 0x00, 0x40, 0x41, 0x42,
    ]);
    const validApple = new Uint8Array([
      0x74, 0x72, 0x75, 0x65, 0x00, 0x0c, 0x00, 0x80, 0x00, 0x03, 0x00, 0x40,
    ]);
    const invalidBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0]);

    assert.equal(isTrueTypeMagicBytes(validSfnt), true);
    assert.equal(isTrueTypeMagicBytes(validApple), true);
    assert.equal(isTrueTypeMagicBytes(invalidBytes), false);
    assert.equal(isTrueTypeMagicBytes(new Uint8Array([0x00, 0x01])), false);

    const b64Valid = Buffer.from(validSfnt).toString("base64");
    const decoded = decodeValidatedPdfFontPayload({
      fontId: "latin-regular",
      source: "system",
      base64: b64Valid,
      byteLength: validSfnt.byteLength,
    });
    assert.ok(decoded instanceof Uint8Array);
    assert.equal(decoded.byteLength, validSfnt.byteLength);

    const b64Invalid = Buffer.from(invalidBytes).toString("base64");
    assert.equal(
      decodeValidatedPdfFontPayload({
        fontId: "latin-regular",
        source: "remote",
        base64: b64Invalid,
        byteLength: invalidBytes.byteLength,
      }),
      null
    );
    assert.equal(decodeBase64ToBytes("   "), null);
  });

  it("normalizes Google Free actions safely with probe fallback", () => {
    assert.equal(normalizeGoogleFreeAction("probe"), "probe");
    assert.equal(normalizeGoogleFreeAction("bypass"), "bypass");
    assert.equal(normalizeGoogleFreeAction("clear-bypass"), "clear-bypass");
    assert.equal(normalizeGoogleFreeAction("malicious"), "probe");
    assert.equal(normalizeGoogleFreeAction(null), "probe");
  });

  it("narrows plugin registry responses and rejects malformed payloads", () => {
    const valid = normalizePluginRegistryPayload({
      registry: {
        registryVersion: 1,
        generatedAt: "2026-11-01T00:00:00Z",
        keyId: "hibi-official-ed25519-2026",
        publicKeySpkiBase64: "abc",
        plugins: [],
      },
      source: "rust-bundled",
      note: "ok",
    });
    assert.ok(valid !== null);
    assert.equal(valid.source, "rust-bundled");
    assert.equal(valid.note, "ok");

    assert.equal(normalizePluginRegistryPayload(null), null);
    assert.equal(normalizePluginRegistryPayload({ registry: { plugins: "bad" } }), null);
  });

  it("narrows TOML i18n locale summaries and drops invalid entries", () => {
    const parsed = normalizeI18nLocalesPayload({
      locales: [
        {
          code: "pt-BR",
          meta: {
            code: "pt-BR",
            name: "Portuguese (Brazil)",
            nativeName: "Português (Brasil)",
            direction: "ltr",
            version: "1.0.0",
            authors: ["Hibi"],
          },
          isBuiltIn: true,
          isModified: false,
          rawToml: '[meta]\ncode = "pt-BR"\n',
        },
        { code: 123, rawToml: null },
        null,
      ],
    });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].code, "pt-BR");
    assert.deepEqual(normalizeI18nLocalesPayload({ locales: "nope" }), []);
  });

  it("formats backend runtime labels accurately for Rust, Express, and Web", () => {
    assert.equal(formatBackendRuntimeLabel("tauri-rust"), "Nativo Rust (Tauri)");
    assert.equal(formatBackendRuntimeLabel("express-server"), "Servidor Local (Web)");
    assert.equal(formatBackendRuntimeLabel("web-client"), "Cliente Web");
    assert.equal(formatBackendRuntimeLabel(undefined), "Desconhecido");
  });
});
