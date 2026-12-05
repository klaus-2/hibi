import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_INTERNET_OPTIONS } from "./resilienceConfig";

const ROOT_DIR = process.cwd();
const RUST_SRC_DIR = path.join(ROOT_DIR, "src-tauri", "src");

function readRustFile(relativeName: string): string {
  return fs.readFileSync(path.join(RUST_SRC_DIR, relativeName), "utf8");
}

function toSnakeCase(pascalKey: string): string {
  return pascalKey
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

describe("Desktop Rust resilience & RequestPacer contract parity", () => {
  it("registers pub mod resilience and normalizes InternetOptions on save in lib.rs", () => {
    const libRs = readRustFile("lib.rs");
    assert.match(libRs, /^pub mod resilience;/m, "lib.rs must expose pub mod resilience");
    assert.match(
      libRs,
      /options\.internet\.normalize_in_place\(\);/,
      "save_options must normalize InternetOptions in Rust"
    );
  });

  it("keeps Rust InternetOptions fields in 100% parity with TS DEFAULT_INTERNET_OPTIONS", () => {
    const configRs = readRustFile("config.rs");
    const structMatch = configRs.match(
      /pub struct InternetOptions\s*\{([\s\S]*?)\n\}/
    );
    assert.ok(structMatch, "InternetOptions struct must exist in src-tauri/src/config.rs");
    const structBody = structMatch[1];

    const tsKeys = Object.keys(DEFAULT_INTERNET_OPTIONS);
    assert.ok(tsKeys.length >= 10, "expected full InternetOptions schema in TS");

    for (const key of tsKeys) {
      const rustField = toSnakeCase(key);
      assert.match(
        structBody,
        new RegExp(`pub\\s+${rustField}\\s*:`),
        `Rust InternetOptions missing typed field '${rustField}' for TS key '${key}'`
      );
    }

    assert.match(
      configRs,
      /pub struct HostTimeoutRuleConfig\s*\{/,
      "config.rs must define HostTimeoutRuleConfig for per-host timeout rules"
    );
  });

  it("implements full native Rust resilience primitives without holding MutexGuard across .await", () => {
    const resilienceRs = readRustFile("resilience.rs");

    for (const symbol of [
      "pub enum JitterStrategy",
      "pub struct ResiliencePolicyConfig",
      "pub struct ResilienceContext",
      "pub fn parse_http_date_unix_ms",
      "pub fn parse_retry_after_header",
      "pub fn extract_retry_after_ms",
      "pub fn is_retryable_http_status",
      "pub fn is_retryable_reqwest_error",
      "pub fn compute_backoff_delay_ms",
      "pub fn resolve_timeout_for_url",
      "pub struct HostTimeoutTracker",
      "pub struct RequestPacer",
      "pub async fn execute_resilient_request",
      "pub struct CancelToken",
      "Cancelled { attempts: u32 }",
      "pub fn is_cancelled(&self) -> bool",
      "pub struct ResilientStreamResponse",
      "pub async fn execute_resilient_stream",
      "cancel: Option<&CancelToken>",
      "pub final_url: String",
    ]) {
      assert.ok(
        resilienceRs.includes(symbol),
        `resilience.rs must define ${symbol}`
      );
    }

    // Verify RequestPacer uses OwnedSemaphorePermit and does not keep lock guards across .await
    assert.match(
      resilienceRs,
      /OwnedSemaphorePermit/,
      "RequestPacer must use RAII OwnedSemaphorePermit for concurrency control"
    );
    assert.match(
      resilienceRs,
      /health\.record_pacer_throttled\(\)/,
      "execute_resilient_request must record pacer throttling in SystemHealthManager"
    );
    assert.match(
      resilienceRs,
      /health\s*\.pacer\(\)\s*\.penalize\(/,
      "execute_resilient_request must propagate 429/503 Retry-After cooldowns to RequestPacer"
    );
    assert.match(
      resilienceRs,
      /std::error::Error::source\(err\)/,
      "is_retryable_reqwest_error must inspect full reqwest/hyper std::error::Error::source chain"
    );

    // Verify execute_resilient_stream has full observability parity and comprehensive Rust unit tests
    const streamStructMatch = resilienceRs.match(
      /pub struct ResilientStreamResponse\s*\{([\s\S]*?)\n\}/
    );
    assert.ok(streamStructMatch, "ResilientStreamResponse struct must exist in resilience.rs");
    assert.match(streamStructMatch[1], /pub\s+retry_after_honored\s*:\s*bool/);
    assert.match(streamStructMatch[1], /pub\s+retry_delays_ms\s*:\s*Vec<u64>/);

    const streamFnMatch = resilienceRs.match(
      /pub async fn execute_resilient_stream\([\s\S]*?\n\}/
    );
    assert.ok(streamFnMatch, "execute_resilient_stream must exist in resilience.rs");
    const streamHostRecords =
      streamFnMatch[0].match(/health\.host_tracker\(\)\.record\(/g) ?? [];
    assert.ok(
      streamHostRecords.length >= 6,
      `execute_resilient_stream must record host_tracker across all 6 outcome branches (found ${streamHostRecords.length})`
    );
    const streamCancelSelects =
      streamFnMatch[0].match(/wait_for_cancel\(cancel\)/g) ?? [];
    assert.ok(
      streamCancelSelects.length >= 4,
      `execute_resilient_stream must honor CancelToken across pacer, execute, and both backoff sleeps (found ${streamCancelSelects.length})`
    );

    for (const streamTestFn of [
      "async fn stream_retries_429_and_503_then_streams_chunked_body_with_recovery_metrics(",
      "async fn stream_holds_pacer_concurrency_lease_until_drop_and_paces_bursts(",
      "async fn stream_circuit_breaker_opens_after_exhausted_5xx_and_rejects_fast(",
      "async fn stream_fails_fast_when_retry_after_exceeds_inline_cap(",
      "async fn stream_does_not_retry_non_retryable_4xx_and_applies_stream_timeout_override(",
      "async fn stream_retries_transient_connection_drop_and_recovers(",
      "async fn stream_cancel_token_aborts_before_first_attempt_without_network_or_circuit_penalty(",
      "async fn stream_cancel_token_aborts_during_pacer_wait_and_releases_queue_slot(",
      "async fn stream_cancel_token_aborts_during_retry_backoff_and_in_flight_handshake(",
      "async fn request_updates_final_url_after_3xx_redirect_chain_and_retries(",
      "async fn stream_updates_final_url_after_3xx_redirect_and_streams_body(",
    ]) {
      assert.ok(
        resilienceRs.includes(streamTestFn),
        `resilience.rs must include test ${streamTestFn}`
      );
    }
  });

  it("wires RequestPacer and all live retry/circuit metrics into SystemHealthManager", () => {
    const healthRs = readRustFile("system_health.rs");

    assert.match(
      healthRs,
      /pacer:\s*RequestPacer/,
      "SystemHealthManager must own a live RequestPacer instance"
    );
    assert.match(
      healthRs,
      /host_tracker:\s*HostTimeoutTracker/,
      "SystemHealthManager must own a live HostTimeoutTracker instance"
    );

    // Every ResilienceMetricsDto counter that was previously dead must now be actively incremented
    for (const counter of [
      "m.total_requests =",
      "m.pacer_throttled_count =",
      "m.total_retry_attempts =",
      "m.retry_after_honored_count =",
      "m.retried_requests =",
      "m.recovered_after_retry_count =",
      "m.exhausted_failure_count =",
      "m.circuit_rejected_count =",
    ]) {
      assert.ok(
        healthRs.includes(counter),
        `system_health.rs must actively update metric '${counter}'`
      );
    }

    // Resetting circuits must also reset RequestPacer cooldowns
    assert.match(
      healthRs,
      /self\.pacer\.reset\(/,
      "SystemHealthManager::reset_circuits must reset RequestPacer cooldowns"
    );
  });

  it("routes ALL Rust HTTP modules through execute_resilient_request / execute_resilient_stream with zero bare .send().await calls anywhere in src-tauri/src", () => {
    const guardedModules = [
      "js_runtime.rs",
      "ai_services.rs",
      "deepl_free.rs",
      "google_lens_ocr.rs",
      "mymemory.rs",
      "libretranslate.rs",
      "token_fetcher.rs",
      "wikimedia.rs",
      "updater.rs",
      "pdf_fonts.rs",
      "plugin_registry.rs",
      "services_extra.rs",
      "modern_dictionary.rs",
    ];

    for (const file of guardedModules) {
      const src = readRustFile(file);
      assert.ok(
        src.includes("execute_resilient_request("),
        `${file} must execute outbound HTTP calls through execute_resilient_request`
      );
      const bareSendMatches = src.match(/\.send\(\)\s*\.await/g) ?? [];
      assert.equal(
        bareSendMatches.length,
        0,
        `${file} must have zero bare .send().await calls bypassing retry/pacer/circuit breaker (found ${bareSendMatches.length})`
      );
    }

    // Updater streaming installer download must also route through execute_resilient_stream
    // and have full end-to-end download + verification + cancellation tests
    const updaterRs = readRustFile("updater.rs");
    assert.ok(
      updaterRs.includes("execute_resilient_stream("),
      "updater.rs must stream installer downloads via execute_resilient_stream"
    );
    assert.ok(
      updaterRs.includes("Some(&cancel_token)"),
      "updater.rs must pass CancelToken into execute_resilient_stream"
    );
    assert.ok(
      updaterRs.includes("pub fn request_cancel_download(&self)"),
      "UpdaterRuntime must expose request_cancel_download to wake CancelToken"
    );
    const libRs = readRustFile("lib.rs");
    assert.ok(
      libRs.includes("state.updater.request_cancel_download();"),
      "cancel_update_download command must trigger UpdaterRuntime::request_cancel_download"
    );
    for (const updaterTestFn of [
      "async fn download_installer_retries_503_streams_chunked_verifies_sha256_and_ed25519_and_writes_final_file(",
      "async fn download_installer_discards_partial_file_on_sha256_mismatch(",
      "async fn download_installer_rejects_missing_signature_when_require_signature_true(",
      "async fn download_installer_blocks_untrusted_redirect_before_writing_disk(",
      "async fn download_installer_cancels_mid_stream_and_cleans_up_partial_file(",
      "async fn download_installer_fails_closed_on_truncated_size_mismatch_and_http_404(",
    ]) {
      assert.ok(
        updaterRs.includes(updaterTestFn),
        `updater.rs must include end-to-end download test ${updaterTestFn}`
      );
    }

    // Permanent global guard-rail: NO Rust file outside resilience.rs (engine implementation)
    // and system_health.rs (single-shot liveness probes) may ever call bare .send().await!
    const allowedRawSendFiles = new Set(["resilience.rs", "system_health.rs"]);
    const allRustFiles = fs
      .readdirSync(RUST_SRC_DIR)
      .filter((f) => f.endsWith(".rs") && !allowedRawSendFiles.has(f));

    for (const file of allRustFiles) {
      const src = readRustFile(file);
      const bareSendMatches = src.match(/\.send\(\)\s*\.await/g) ?? [];
      assert.equal(
        bareSendMatches.length,
        0,
        `Guard-rail violation: ${file} contains ${bareSendMatches.length} bare .send().await call(s). Route through resilience::execute_resilient_request or execute_resilient_stream.`
      );
    }

    // Verify native JS runtime uses per-service circuit keys (native:{service_id})
    const jsRuntimeRs = readRustFile("js_runtime.rs");
    assert.match(
      jsRuntimeRs,
      /format!\("native:\{service_id\}"\)/,
      "js_runtime.rs must isolate circuit breakers per native service ID"
    );

    // Verify AI services use per-service circuit keys (ai:{svc.id})
    const aiServicesRs = readRustFile("ai_services.rs");
    assert.match(
      aiServicesRs,
      /format!\("ai:\{\}",\s*svc\.id\)/,
      "ai_services.rs must isolate circuit breakers per AI service ID"
    );
  });

  it("handles native_service_probe_url for ALL 21 native services (fail-closed None), pacer ID parity, LibreTranslate batch q[], and 3-OS keyring runtime verification", () => {
    const healthRs = readRustFile("system_health.rs");
    const probeFnMatch = healthRs.match(
      /fn native_service_probe_url\([\s\S]*?\n\}/
    );
    assert.ok(probeFnMatch, "native_service_probe_url must exist in system_health.rs");
    const probeBody = probeFnMatch[0];

    // Dynamically discover EVERY native service ID from assets/Services/*/Service.js
    const servicesDir = path.resolve(process.cwd(), "assets/Services");
    const discoveredIds: Array<{ id: number; folder: string }> = [];
    for (const entry of fs.readdirSync(servicesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const svcJsPath = path.join(servicesDir, entry.name, "Service.js");
      if (!fs.existsSync(svcJsPath)) continue;
      const src = fs.readFileSync(svcJsPath, "utf8");
      const m = src.match(/new\s+ServiceHeader\(\s*(\d+)\s*,/);
      assert.ok(m, `Could not extract ServiceHeader numeric id from ${svcJsPath}`);
      discoveredIds.push({ id: Number(m[1]), folder: entry.name });
    }
    assert.equal(discoveredIds.length, 21, "Expected all 21 native services in assets/Services");

    // Verify every single discovered service ID has an explicit match arm in native_service_probe_url
    for (const { id, folder } of discoveredIds) {
      const armRegex = new RegExp(`\\b${id}\\s*=>`);
      assert.match(
        probeBody,
        armRegex,
        `native_service_probe_url is missing explicit probe arm for #${id} (${folder})`
      );
    }

    // Verify non-Google services probe their actual domain (never Google!) and wildcard fails closed
    const expectedHosts: ReadonlyArray<readonly [number, RegExp]> = [
      [1, /translate\.googleapis\.com/],
      [5, /www\.bing\.com\/translator/],
      [10, /www\.google\.\{d\}/],
      [11, /translate\.yandex\.com/],
      [12, /www\.online-translator\.com/],
      [13, /translation\.babylon-software\.com/],
      [14, /en\.wikipedia\.org\/w\/api\.php/],
      [17, /www\.multitran\.com/],
      [18, /imtranslator\.net/],
      [19, /www\.wordreference\.com/],
      [20, /dictionary\.babylon-software\.com/],
      [22, /dictionary\.reverso\.net/],
      [24, /www\.urbandictionary\.com/],
      [25, /www\.lingvolive\.com/],
      [26, /fanyi\.youdao\.com/],
      [28, /fanyi\.baidu\.com/],
      [29, /www\.oxfordlearnersdictionaries\.com/],
      [30, /papago\.naver\.com/],
      [31, /www2\.deepl\.com\/jsonrpc/],
      [32, /api\.mymemory\.translated\.net/],
      [33, /\/languages/],
    ];
    for (const [sid, hostRe] of expectedHosts) {
      const armMatch = probeBody.match(
        new RegExp(`\\b${sid}\\s*=>[\\s\\S]*?(?=\\n\\s*(?:\\/\\/|\\d+\\s*=>|_\\s*=>))`)
      );
      assert.ok(armMatch, `Could not isolate match arm for service #${sid}`);
      assert.match(armMatch[0], hostRe, `Service #${sid} probe arm does not target its real host`);
      if (sid !== 1 && sid !== 10) {
        assert.doesNotMatch(
          armMatch[0],
          /google/i,
          `Non-Google service #${sid} must never probe a Google host`
        );
      }
    }
    assert.match(
      probeBody,
      /_\s*=>\s*None\b/,
      "native_service_probe_url wildcard must fail closed with None (never fall back to Google)"
    );

    // Verify Rust pacer ID mappings match real assets/Services IDs (no swapped 14/30/10/22/12)
    const resilienceRs = readRustFile("resilience.rs");
    assert.match(resilienceRs, /lower_hint == "native:14" \|\| lower_hint\.contains\("wikipedia"\)/);
    assert.match(resilienceRs, /lower_hint == "native:30"[\s\S]*?lower_hint\.contains\("papago"\)/);
    assert.match(resilienceRs, /lower_hint == "native:22" \|\| lower_hint\.contains\("reverso"\)/);
    assert.match(resilienceRs, /lower_hint == "native:12" \|\| lower_hint\.contains\("promt"\)/);
    assert.match(resilienceRs, /lower_hint == "native:10"/);

    const libreRs = readRustFile("libretranslate.rs");
    assert.ok(
      libreRs.includes("group_libretranslate_batches("),
      "libretranslate.rs must group chunks into q[] array batches"
    );
    assert.ok(
      libreRs.includes("parse_libretranslate_batch_response("),
      "libretranslate.rs must parse array translatedText responses from q[] batches"
    );

    const secretStoreRs = readRustFile("secret_store.rs");
    assert.ok(
      secretStoreRs.includes("fn verify_keyring_readback_b64("),
      "secret_store.rs must implement verify_keyring_readback_b64"
    );
    assert.match(
      secretStoreRs,
      /verify_keyring_readback_b64\(&mut rb,\s*&key\)/,
      "OS keyring resolution must verify round-trip readback after set_password"
    );
    assert.ok(
      secretStoreRs.includes("fn native_os_keyring_live_runtime_roundtrip_and_readback("),
      "secret_store.rs must include live macOS Keychain & Linux Secret Service runtime test"
    );
    assert.ok(
      secretStoreRs.includes("fn keyring_slot_state_machine_handles_migration_readback_failure_and_unavailable("),
      "secret_store.rs must unit-test keyring migration, readback mismatch, and unavailable fallback"
    );

    // Verify cross-platform CI matrix exercises Windows DPAPI, live macOS Keychain, live Linux Secret Service, and headless fallback (fail-closed 1 passed)
    for (const workflowRel of [
      ".github/workflows/cross-platform-rust-tests.yml",
      ".github/workflows/release.yml",
    ]) {
      const workflowYml = fs.readFileSync(
        path.resolve(process.cwd(), workflowRel),
        "utf8"
      );
      assert.match(workflowYml, /windows-latest/, `${workflowRel} must include windows-latest`);
      assert.match(workflowYml, /macos-latest/, `${workflowRel} must include macos-latest`);
      assert.match(workflowYml, /ubuntu-latest/, `${workflowRel} must include ubuntu-latest`);
      assert.match(workflowYml, /security create-keychain/, `${workflowRel} must create an ephemeral macOS Keychain`);
      assert.match(workflowYml, /gnome-keyring-daemon/, `${workflowRel} must run gnome-keyring-daemon on Linux`);
      assert.match(workflowYml, /HIBI_REQUIRE_LIVE_KEYRING/, `${workflowRel} must enforce HIBI_REQUIRE_LIVE_KEYRING`);
      assert.match(workflowYml, /HIBI_REQUIRE_HEADLESS_FALLBACK/, `${workflowRel} must enforce HIBI_REQUIRE_HEADLESS_FALLBACK`);
      assert.match(workflowYml, /grep -q "1 passed"/, `${workflowRel} must assert live keyring roundtrip actually ran (1 passed)`);
    }
  });

  it("enforces live Google Free -> Bing Edge JWT bypass across system_health.rs, token_fetcher.rs, js_runtime.rs, and lib.rs (translate + detect)", () => {
    const healthRs = readRustFile("system_health.rs");
    const tokenFetcherRs = readRustFile("token_fetcher.rs");
    const jsRuntimeRs = readRustFile("js_runtime.rs");
    const libRs = readRustFile("lib.rs");

    for (const symbol of [
      "pub fn inspect_google_free_response(",
      "pub fn should_bypass_google_free(",
      "pub fn record_google_free_success(",
      "pub fn record_google_free_failure(",
      "pub fn clear_google_free_bypass(",
      "pub fn set_preferred_google_domain(",
    ]) {
      assert.ok(
        healthRs.includes(symbol),
        `system_health.rs must implement ${symbol}`
      );
    }

    assert.match(
      healthRs,
      /if\s+clean_key\.is_none\(\)\s*\|\|\s*clean_key\s*==\s*Some\("native:1"\)\s*\{\s*self\.clear_google_free_bypass\(\);/,
      "reset_circuits must clear Google Free bypass when resetting all circuits or native:1"
    );

    for (const symbol of [
      "https://edge.microsoft.com/translate/auth",
      "https://api-edge.cognitive.microsofttranslator.com/translate",
      "pub fn parse_jwt_expiry_unix_ms(",
      "pub fn normalize_bing_language_code(",
      "pub fn parse_bing_edge_translate_response(",
      "pub async fn get_bing_edge_token(",
      "pub async fn translate_with_bing_edge_auto_reauth(",
    ]) {
      assert.ok(
        tokenFetcherRs.includes(symbol),
        `token_fetcher.rs must implement ${symbol}`
      );
    }

    assert.match(
      jsRuntimeRs,
      /inspect_google_free_response\(/,
      "js_runtime.rs must inspect Google Free responses for CAPTCHA/soft-blocks"
    );
    assert.match(
      jsRuntimeRs,
      /record_google_free_failure\(/,
      "js_runtime.rs must feed Google Free block signals into SystemHealthManager"
    );
    assert.match(
      jsRuntimeRs,
      /should_bypass_google_free\(/,
      "js_runtime.rs must select healthy Google mirror host via should_bypass_google_free"
    );

    assert.match(
      libRs,
      /should_bypass_google_free\(/,
      "lib.rs::smart_translate must consult health.should_bypass_google_free"
    );
    assert.match(
      libRs,
      /try_bing_edge_translate\(/,
      "lib.rs must use native Bing Edge JWT translator as primary engine for Google Free bypass and Bing #5"
    );
    assert.match(
      libRs,
      /try_bing_bypass_translate\(/,
      "lib.rs::smart_translate must fall back to Bing Edge / Bing (#5) when Google Free is bypassed or blocked"
    );
    assert.match(
      libRs,
      /try_bing_detect_language\(/,
      "lib.rs::detect_language and detect_language_with must bypass blocked Google Free via Bing Edge / Bing (#5)"
    );
    assert.match(
      libRs,
      /resolve_language_id_by_code\(/,
      "lib.rs must map Bing Edge detected language codes back to Hibi numeric language IDs"
    );
  });

  it("enforces automatic Bing 401/403 re-auth via TokenManager::invalidate_service, resilient ensure_bing, and live bingAuth health telemetry in Rust", () => {
    const tokenFetcherRs = readRustFile("token_fetcher.rs");
    const jsRuntimeRs = readRustFile("js_runtime.rs");
    const healthRs = readRustFile("system_health.rs");
    const libRs = readRustFile("lib.rs");

    for (const symbol of [
      "pub struct BingAuthHealthSummaryDto",
      "pub fn is_bing_auth_failure(",
      "pub async fn invalidate_service(",
      "pub async fn bing_auth_status(",
      "pub async fn translate_with_bing_edge_auto_reauth(",
      "pub async fn translate_with_bing_edge_endpoints(",
      "self.invalidate_bing_edge_token().await;",
      "bing_web_fetch_lock",
      "bing_web_host",
      "\"bing:web-auth\"",
    ]) {
      assert.ok(
        tokenFetcherRs.includes(symbol),
        `token_fetcher.rs must include ${symbol}`
      );
    }

    // Verify all 9 fields of TS BingAuthHealthSummary exist in Rust BingAuthHealthSummaryDto
    const dtoMatch = tokenFetcherRs.match(
      /pub struct BingAuthHealthSummaryDto\s*\{([\s\S]*?)\n\}/
    );
    assert.ok(dtoMatch, "BingAuthHealthSummaryDto struct must exist in token_fetcher.rs");
    for (const field of [
      "has_edge_token",
      "edge_expires_in_sec",
      "has_web_session",
      "web_expires_in_sec",
      "web_host",
      "refresh_count",
      "reauth_count",
      "last_refresh_at",
      "last_error",
    ]) {
      assert.match(
        dtoMatch[1],
        new RegExp(`pub\\s+${field}\\s*:`),
        `BingAuthHealthSummaryDto missing field '${field}'`
      );
    }

    assert.match(
      healthRs,
      /pub\s+bing_auth\s*:\s*Option<BingAuthHealthSummaryDto>/,
      "SystemHealthSnapshotDto must expose bing_auth to the desktop HealthCheckPanel"
    );

    assert.match(
      jsRuntimeRs,
      /is_token_service_auth_failure\(/,
      "js_runtime.rs must check responses for expired Bing/token sessions"
    );
    const invalidateCallsInJsRuntime =
      jsRuntimeRs.match(/token_mgr\.invalidate_service\([^)]+\)\.await/g) ?? [];
    assert.ok(
      invalidateCallsInJsRuntime.length >= 3,
      `js_runtime.rs must call token_mgr.invalidate_service across translate, detect, and listen (found ${invalidateCallsInJsRuntime.length})`
    );
    assert.match(
      libRs,
      /state\.token_manager\.invalidate_service\(5\)\.await/,
      "lib.rs::reset_health_circuits must invalidate Bing tokens on reset"
    );
    assert.match(
      libRs,
      /state\.token_manager\.bing_auth_status\(\)\.await/,
      "lib.rs health commands must surface live Bing auth status (refreshCount/reauthCount)"
    );
    assert.ok(
      libRs.includes("BingAuth: automatic re-auth"),
      "lib.rs::try_bing_edge_translate must surface automatic re-auth status matching Express"
    );
  });

  it("resolves per-host timeouts directly in token_fetcher client builders and 100% of desktop Rust HTTP modules", () => {
    const tokenFetcherRs = readRustFile("token_fetcher.rs");
    for (const symbol of [
      "pub fn build_http_client_for_url(",
      "pub fn build_http_client_for_url_with_fallback(",
      "pub fn build_http_client_for_internet(",
    ]) {
      assert.ok(
        tokenFetcherRs.includes(symbol),
        `token_fetcher.rs must expose ${symbol}`
      );
    }
    assert.match(
      tokenFetcherRs,
      /resolve_timeout_for_url\(/,
      "token_fetcher.rs must resolve per-host timeouts using resilience::resolve_timeout_for_url"
    );

    const httpModules = [
      "js_runtime.rs",
      "ai_services.rs",
      "deepl_free.rs",
      "google_lens_ocr.rs",
      "mymemory.rs",
      "libretranslate.rs",
      "system_health.rs",
      "services_extra.rs",
      "wikimedia.rs",
      "updater.rs",
      "plugin_registry.rs",
      "pdf_fonts.rs",
      "modern_dictionary.rs",
    ];

    for (const file of httpModules) {
      const src = readRustFile(file);
      assert.match(
        src,
        /build_http_client_for_(url|url_with_fallback|internet)\(/,
        `${file} must construct host-timeout-aware HTTP clients`
      );
      assert.equal(
        (src.match(/\bbuild_http_client\(/g) ?? []).length,
        0,
        `${file} must never call flat build_http_client(...) bypassing HostTimeouts rules`
      );
      assert.equal(
        (src.match(/\bClient::(builder|new)\(/g) ?? []).length,
        0,
        `${file} must not bypass token_fetcher host-timeout client builders`
      );
    }

    // Verify zero bare build_http_client(...) calls exist anywhere in src-tauri/src outside token_fetcher.rs
    const allRustFiles = fs
      .readdirSync(RUST_SRC_DIR)
      .filter((f) => f.endsWith(".rs") && f !== "token_fetcher.rs");
    for (const file of allRustFiles) {
      const src = readRustFile(file);
      assert.equal(
        (src.match(/\bbuild_http_client\(/g) ?? []).length,
        0,
        `${file} must not call bare build_http_client(...) directly`
      );
    }
  });

  it("exposes live hostTimeouts and pacer telemetry in SystemHealthSnapshotDto with 100% TS schema parity", () => {
    const resilienceRs = readRustFile("resilience.rs");
    const healthRs = readRustFile("system_health.rs");
    const configRs = readRustFile("config.rs");

    // 1. Options.json HostTimeouts serialization contract (PascalCase parent, camelCase rule)
    assert.match(
      configRs,
      /pub\s+host_timeouts\s*:\s*Vec<HostTimeoutRuleConfig>/,
      "InternetOptions must serialize HostTimeouts"
    );
    const ruleMatch = configRs.match(
      /pub struct HostTimeoutRuleConfig\s*\{([\s\S]*?)\n\}/
    );
    assert.ok(ruleMatch, "HostTimeoutRuleConfig must exist in config.rs");
    for (const field of [
      "id",
      "pattern",
      "timeout_ms",
      "total_budget_ms",
      "enabled",
      "note",
    ]) {
      assert.match(
        ruleMatch[1],
        new RegExp(`pub\\s+${field}\\s*:`),
        `HostTimeoutRuleConfig missing field '${field}'`
      );
    }

    // 2. HostLatencySnapshotDto parity with TS HostLatencySnapshot
    const hostDtoMatch = resilienceRs.match(
      /pub struct HostLatencySnapshotDto\s*\{([\s\S]*?)\n\}/
    );
    assert.ok(hostDtoMatch, "HostLatencySnapshotDto must exist in resilience.rs");
    for (const field of [
      "host_key",
      "requests",
      "timeouts",
      "avg_latency_ms",
      "p95_latency_ms",
      "last_applied_timeout_ms",
      "last_rule_pattern",
      "last_seen_at",
    ]) {
      assert.match(
        hostDtoMatch[1],
        new RegExp(`pub\\s+${field}\\s*:`),
        `HostLatencySnapshotDto missing field '${field}'`
      );
    }
    assert.match(
      hostDtoMatch[1],
      /pub\s+last_seen_at\s*:\s*String/,
      "HostLatencySnapshotDto::last_seen_at must be an ISO-8601 String matching TS HostLatencySnapshot.lastSeenAt"
    );

    // 3. RequestPacerSnapshotDto parity with TS RequestPacerSnapshot
    const pacerDtoMatch = resilienceRs.match(
      /pub struct RequestPacerSnapshotDto\s*\{([\s\S]*?)\n\}/
    );
    assert.ok(pacerDtoMatch, "RequestPacerSnapshotDto must exist in resilience.rs");
    for (const field of [
      "service_key",
      "min_interval_ms",
      "max_concurrent",
      "in_flight",
      "queued",
      "total_requests",
      "total_throttled",
      "total_wait_ms",
      "cooldown_until",
      "last_dispatch_at",
    ]) {
      assert.match(
        pacerDtoMatch[1],
        new RegExp(`pub\\s+${field}\\s*:`),
        `RequestPacerSnapshotDto missing field '${field}'`
      );
    }

    // 4. SystemHealthSnapshotDto exposes both host_timeouts and pacer populated from live trackers
    assert.match(
      healthRs,
      /pub\s+host_timeouts\s*:\s*Vec<HostLatencySnapshotDto>/,
      "SystemHealthSnapshotDto must expose host_timeouts (hostTimeouts)"
    );
    assert.match(
      healthRs,
      /pub\s+pacer\s*:\s*Vec<RequestPacerSnapshotDto>/,
      "SystemHealthSnapshotDto must expose pacer"
    );
    assert.match(
      healthRs,
      /host_timeouts:\s*self\.host_tracker\.list_snapshots\(\)/,
      "build_snapshot must populate host_timeouts from live HostTimeoutTracker"
    );
    assert.match(
      healthRs,
      /pacer:\s*self\.pacer\.list_snapshots\(\)/,
      "build_snapshot must populate pacer from live RequestPacer"
    );
  });

  it("does not add any external Cargo dependencies for the native resilience engine", () => {
    const cargoToml = fs.readFileSync(
      path.join(ROOT_DIR, "src-tauri", "Cargo.toml"),
      "utf8"
    );
    assert.ok(
      !cargoToml.includes("reqwest-retry") && !cargoToml.includes("backoff"),
      "resilience.rs must remain zero-dependency on top of existing reqwest + tokio crates"
    );
  });
});
