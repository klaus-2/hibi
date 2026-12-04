import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  APP_VERSION,
  compareSemver,
  evaluateUpdateCheck,
  extractArtifactFileName,
  findChecksumAsset,
  formatReleaseDate,
  getLocalFallbackReleases,
  isAllowedGithubDownloadUrl,
  isElevationCancelledInstallError,
  isLocalFallbackRelease,
  isNewerVersion,
  isRustUpdaterCancelledError,
  isSafeExternalHref,
  isValidGithubRepo,
  localizeInstallErrorRecord,
  localizeRustUpdaterError,
  migrateLegacyGithubRepo,
  normalizeGithubRepo,
  normalizeGithubRelease,
  normalizeInstallErrorRecord,
  normalizeUpdateOptions,
  parseChangelogMarkdown,
  parseInlineMarkdown,
  parseRustUpdaterErrorCode,
  parseSha256Sums,
  resolveDisplayRelease,
  RUST_UPDATER_ERROR_CODES,
  selectWindowsInstallerAsset,
} from "./githubUpdater";
import { registerActiveTranslator } from "@/lib/i18n/i18nEngine";
import type { GitHubReleaseAsset, GitHubReleaseEntry } from "@/types/hibi";

describe("githubUpdater — semver & repo validation", () => {
  it("compares stable and pre-release semantic versions accurately", () => {
    assert.equal(compareSemver("1.0.0", "v1.0.0"), 0);
    assert.equal(isNewerVersion("1.0.1", "1.0.0"), true);
    assert.equal(isNewerVersion("1.2.0", "1.10.0"), false);
    assert.equal(isNewerVersion("2.0.0", "1.99.99"), true);
    assert.equal(isNewerVersion("1.1.0", "1.1.0-beta.1"), true);
    assert.equal(isNewerVersion("1.1.0-beta.2", "1.1.0-beta.1"), true);
    assert.equal(isNewerVersion("1.1.0-beta.10", "1.1.0-beta.2"), true);
    assert.equal(isNewerVersion("1.1.0-rc.1", "1.1.0-beta.9"), true);
    assert.equal(isNewerVersion("1.1.0-beta.1", "1.1.0"), false);
  });

  it("validates and normalizes GitHub repository slugs strictly", () => {
    assert.equal(isValidGithubRepo("klaus-2/hibi"), true);
    assert.equal(isValidGithubRepo("org.name/repo_1-2"), true);
    assert.equal(isValidGithubRepo("../etc/passwd"), false);
    assert.equal(isValidGithubRepo("owner/repo?foo=bar"), false);
    assert.equal(isValidGithubRepo("only-owner"), false);
    assert.equal(normalizeGithubRepo("https://github.com/my-org/hibi-desktop.git"), "my-org/hibi-desktop");
    assert.equal(normalizeGithubRepo("https://github.com/my-org/hibi/releases"), "my-org/hibi");
    assert.equal(normalizeGithubRepo("bad/../../slug"), "klaus-2/hibi");
  });

  it("rewrites repository slugs persisted under the non-existent hibi-app and hibi-translator owners", () => {
    assert.equal(migrateLegacyGithubRepo("hibi-app/hibi"), "klaus-2/hibi");
    assert.equal(migrateLegacyGithubRepo("hibi-translator/hibi"), "klaus-2/hibi");
    assert.equal(migrateLegacyGithubRepo("  hibi-app/hibi  "), "klaus-2/hibi");
    assert.equal(migrateLegacyGithubRepo("HIBI-APP/HIBI"), "klaus-2/hibi");
    assert.equal(migrateLegacyGithubRepo("someone/their-hibi"), "someone/their-hibi");

    assert.equal(
      normalizeUpdateOptions({ GithubRepo: "hibi-app/hibi" }).GithubRepo,
      "klaus-2/hibi",
      "a persisted legacy slug must be migrated when the options are normalized"
    );
    assert.equal(
      normalizeUpdateOptions({ GithubRepo: "someone/their-hibi" }).GithubRepo,
      "someone/their-hibi",
      "a custom repository must be preserved"
    );
    assert.equal(
      normalizeUpdateOptions({}).GithubRepo,
      "klaus-2/hibi",
      "the default repository must be the canonical one"
    );
  });

  it("normalizes UpdateOptions intervals strictly to 30m, 1h, 6h, or 24h", () => {    assert.equal(normalizeUpdateOptions({ CheckIntervalMinutes: 30 }).CheckIntervalMinutes, 30);
    assert.equal(normalizeUpdateOptions({ CheckIntervalMinutes: 60 }).CheckIntervalMinutes, 60);
    assert.equal(normalizeUpdateOptions({ CheckIntervalMinutes: 360 }).CheckIntervalMinutes, 360);
    assert.equal(normalizeUpdateOptions({ CheckIntervalMinutes: 1440 }).CheckIntervalMinutes, 1440);
    assert.equal(
      normalizeUpdateOptions({ CheckIntervalMinutes: 999 as 60 }).CheckIntervalMinutes,
      60
    );
  });
});

describe("githubUpdater — download allowlist, asset ranking & SHA-256", () => {
  it("restricts installer download URLs strictly to trusted HTTPS GitHub hosts", () => {
    assert.equal(
      isAllowedGithubDownloadUrl("https://github.com/klaus-2/hibi/releases/download/v1.1.0/Hibi_1.1.0_x64-setup.exe"),
      true
    );
    assert.equal(
      isAllowedGithubDownloadUrl("https://objects.githubusercontent.com/github-production-release-asset/foo.exe"),
      true
    );
    assert.equal(
      isAllowedGithubDownloadUrl("https://release-assets.githubusercontent.com/foo.msi"),
      true
    );
    assert.equal(
      isAllowedGithubDownloadUrl("http://github.com/klaus-2/hibi/releases/download/v1.1.0/Hibi.exe"),
      false
    );
    assert.equal(isAllowedGithubDownloadUrl("https://127.0.0.1/evil.exe"), false);
    assert.equal(isAllowedGithubDownloadUrl("https://evil.example.com/Hibi-setup.exe"), false);
    assert.equal(isAllowedGithubDownloadUrl("file:///C:/Windows/calc.exe"), false);
  });

  it("selects Windows x64 NSIS setup.exe over MSI, ARM64, and non-Windows assets", () => {
    const assets: GitHubReleaseAsset[] = [
      {
        name: "Hibi_1.2.0_aarch64.dmg",
        download_url: "https://github.com/klaus-2/hibi/releases/download/v1.2.0/Hibi.dmg",
        size: 12000000,
        content_type: "application/octet-stream",
      },
      {
        name: "Hibi_1.2.0_x64_en-US.msi",
        download_url: "https://github.com/klaus-2/hibi/releases/download/v1.2.0/Hibi_1.2.0_x64_en-US.msi",
        size: 15000000,
        content_type: "application/x-msi",
      },
      {
        name: "Hibi_1.2.0_x64-setup.exe",
        download_url: "https://github.com/klaus-2/hibi/releases/download/v1.2.0/Hibi_1.2.0_x64-setup.exe",
        size: 14000000,
        content_type: "application/vnd.microsoft.portable-executable",
      },
      {
        name: "SHA256SUMS.txt",
        download_url: "https://github.com/klaus-2/hibi/releases/download/v1.2.0/SHA256SUMS.txt",
        size: 256,
        content_type: "text/plain",
      },
    ];

    const installer = selectWindowsInstallerAsset(assets);
    assert.equal(installer?.name, "Hibi_1.2.0_x64-setup.exe");

    const checksum = findChecksumAsset(assets, installer?.name ?? null);
    assert.equal(checksum?.name, "SHA256SUMS.txt");
  });

  it("parses SHA256SUMS.txt and single-file .sha256 entries accurately", () => {
    const expected = "a".repeat(64);
    const other = "b".repeat(64);
    const sums = [
      `${other}  Hibi_1.2.0_x64_en-US.msi`,
      `${expected} *Hibi_1.2.0_x64-setup.exe`,
    ].join("\n");

    assert.equal(parseSha256Sums(sums, "Hibi_1.2.0_x64-setup.exe"), expected);
    assert.equal(parseSha256Sums(expected, "Hibi_1.2.0_x64-setup.exe"), expected);
    assert.equal(parseSha256Sums(sums, "missing.exe"), null);
  });

  it("evaluates GitHub releases and filters drafts & prereleases properly", () => {
    const draft = normalizeGithubRelease({ tag_name: "v9.0.0", draft: true });
    assert.equal(draft, null);

    const stable = normalizeGithubRelease({
      tag_name: "v1.1.0",
      name: "Hibi 1.1.0",
      body: "## Added\n- Fast GitHub updater",
      html_url: "https://github.com/klaus-2/hibi/releases/tag/v1.1.0",
      published_at: "2026-11-29T10:00:00Z",
      prerelease: false,
      assets: [
        {
          name: "Hibi_1.1.0_x64-setup.exe",
          browser_download_url:
            "https://github.com/klaus-2/hibi/releases/download/v1.1.0/Hibi_1.1.0_x64-setup.exe",
          size: 18_500_000,
        },
      ],
    });
    const beta = normalizeGithubRelease({
      tag_name: "v1.2.0-beta.1",
      name: "Hibi 1.2.0 Beta 1",
      body: "## Beta\n- Experimental",
      html_url: "https://github.com/klaus-2/hibi/releases/tag/v1.2.0-beta.1",
      published_at: "2026-11-30T10:00:00Z",
      prerelease: true,
      assets: [],
    });

    assert.ok(stable);
    assert.ok(beta);

    const stableCheck = evaluateUpdateCheck([stable, beta], "1.0.0", "klaus-2/hibi", false);
    assert.equal(stableCheck.update_available, true);
    assert.equal(stableCheck.latest_version, "1.1.0");
    assert.equal(stableCheck.asset_name, "Hibi_1.1.0_x64-setup.exe");

    const preCheck = evaluateUpdateCheck([stable, beta], "1.0.0", "klaus-2/hibi", true);
    assert.equal(preCheck.update_available, true);
    assert.equal(preCheck.latest_version, "1.2.0-beta.1");
  });
});

describe("githubUpdater — XSS-safe Markdown changelog AST parser", () => {
  it("parses headings, lists, inline code, bold, PR refs, and blocks unsafe links", () => {
    const md = [
      "## Novidades",
      "- Suporte a **GitHub Releases** com `SHA-256` (#42)",
      "- Link seguro: [Notas](https://github.com/klaus-2/hibi)",
      "- Link malicioso: [Clique](javascript:alert(1))",
      "",
      "> Reinício automático disponível nas configurações.",
      "",
      "```json",
      "{\"auto\": true}",
      "```",
    ].join("\n");

    const blocks = parseChangelogMarkdown(md);
    assert.equal(blocks[0]?.type, "heading");
    assert.equal(blocks[1]?.type, "list");
    assert.equal(blocks[2]?.type, "blockquote");
    assert.equal(blocks[3]?.type, "codeblock");

    const inlineSafe = parseInlineMarkdown("Veja [docs](https://example.com) e `cmd` #99");
    assert.equal(inlineSafe.some((n) => n.type === "link" && n.href === "https://example.com"), true);
    assert.equal(inlineSafe.some((n) => n.type === "code" && n.text === "cmd"), true);
    assert.equal(inlineSafe.some((n) => n.type === "issue" && n.ref === "#99"), true);

    const inlineUnsafe = parseInlineMarkdown("[XSS](javascript:alert(1)) [Data](data:text/html,hi)");
    assert.equal(inlineUnsafe.some((n) => n.type === "link"), false);
    assert.equal(isSafeExternalHref("javascript:alert(1)"), false);
    assert.equal(isSafeExternalHref("data:text/html;base64,abc"), false);
    assert.equal(isSafeExternalHref("https://github.com/klaus-2/hibi"), true);
  });
});

describe("githubUpdater — locale-aware date formatting & offline fallback releases", () => {
  it("formats release dates using the explicit locale or active UI locale instead of hardcoded pt-BR", () => {
    const iso = "2026-11-29T12:00:00Z";
    const enDate = formatReleaseDate(iso, "en");
    const ptDate = formatReleaseDate(iso, "pt-BR");
    const jaDate = formatReleaseDate(iso, "ja");

    assert.match(enDate, /Nov/i);
    assert.match(enDate, /2026/);
    assert.doesNotMatch(enDate, /\bde\b/i);

    assert.match(ptDate, /nov/i);
    assert.match(ptDate, /2026/);

    assert.match(jaDate, /2026/);
    assert.match(jaDate, /11/);

    assert.equal(formatReleaseDate(""), "");
    assert.equal(formatReleaseDate("not-a-date", "en"), "not-a-date");

    registerActiveTranslator((_k, _p, fb) => fb ?? "", () => "en");
    try {
      const activeEn = formatReleaseDate(iso);
      assert.match(activeEn, /Nov/i);
      assert.doesNotMatch(activeEn, /\bde\b/i);
    } finally {
      registerActiveTranslator((_k, _p, fb) => fb ?? "", () => "pt-BR");
    }
  });

  it("localizes built-in offline fallback releases dynamically while preserving remote releases", () => {
    const fakeEn = (key: string, params?: Record<string, string | number>, fallback?: string) => {
      const map: Record<string, string> = {
        "ui_updates.fallback_release_name": `Hibi v${String(params?.version ?? "")} — GitHub Auto-Update, BYOK AI & Smart Popout`,
        "ui_updates.fallback_release_h_whats_new": "What's New",
        "ui_updates.fallback_release_item_updater": "**GitHub Releases Update System**: automatic checks and verified installs.",
        "ui_updates.fallback_release_item_changelog": "**In-app What's New changelogs**: track every update inside Hibi.",
        "ui_updates.fallback_release_item_byok": "**BYOK AI across 5 capabilities**: bring your own API keys.",
        "ui_updates.fallback_release_h_improvements": "Improvements",
        "ui_updates.fallback_release_item_popout": "**Smart popout placement**: stays within monitor bounds.",
        "ui_updates.fallback_release_item_no_flash": "**Zero-flash theme startup**: instant theme paint.",
        "ui_updates.fallback_release_item_unified_bar": "**Unified services bar**: native and AI engines side by side.",
      };
      return map[key] ?? fallback ?? key;
    };

    const enReleases = getLocalFallbackReleases(fakeEn);
    assert.equal(enReleases.length, 1);
    assert.equal(isLocalFallbackRelease(enReleases[0]), true);
    assert.equal(enReleases[0].name, `Hibi v${APP_VERSION} — GitHub Auto-Update, BYOK AI & Smart Popout`);
    assert.match(enReleases[0].body, /## What's New/);
    assert.match(enReleases[0].body, /## Improvements/);

    const blocks = parseChangelogMarkdown(enReleases[0].body);
    assert.equal(blocks.filter((b) => b.type === "heading").length, 2);
    assert.equal(blocks.filter((b) => b.type === "list").length, 2);

    const ptFallback = getLocalFallbackReleases((_k, _p, fb) => fb ?? "")[0];
    assert.equal(isLocalFallbackRelease(ptFallback), true);
    const resolvedFallback = resolveDisplayRelease(ptFallback, fakeEn);
    assert.equal(resolvedFallback.name, enReleases[0].name);
    assert.equal(resolvedFallback.body, enReleases[0].body);

    const remote: GitHubReleaseEntry = {
      version: "1.1.0",
      tag_name: "v1.1.0",
      name: "Hibi v1.1.0 Remote",
      body: "## Remote Release\n- Live notes from GitHub",
      html_url: "https://github.com/klaus-2/hibi/releases/tag/v1.1.0",
      published_at: "2026-12-01T10:00:00Z",
      prerelease: false,
      author_login: "octocat",
      installer_asset: null,
      checksum_asset: null,
      signature_asset: null,
      assets: [],
    };
    assert.equal(isLocalFallbackRelease(remote), false);
    assert.equal(resolveDisplayRelease(remote, fakeEn), remote);
  });
});

describe("githubUpdater — Rust updater structured error-code boundary (all 53 codes)", () => {
  it("decodes, extracts parameters, and localizes all 53 [HIBI_ERR:UPDATE_*] codes and legacy strings", () => {
    const allCodes = Object.values(RUST_UPDATER_ERROR_CODES);
    assert.equal(allCodes.length, 53, "Expected exactly 53 structured Rust updater error codes");

    const samples: Record<(typeof allCodes)[number], { body: string; expectedParams?: Record<string, string> }> = {
      UPDATE_DOWNLOAD_CANCELLED: { body: "Download cancelado pelo usuário." },
      UPDATE_DOWNLOAD_FAILED: { body: "Erro ao baixar atualização: timed out", expectedParams: { detail: "timed out" } },
      UPDATE_HTTP_STATUS: { body: "Download falhou com HTTP 503", expectedParams: { status: "503" } },
      UPDATE_GITHUB_CONNECT_FAILED: { body: "Falha ao conectar ao GitHub: dns error", expectedParams: { detail: "dns error" } },
      UPDATE_REPO_NOT_FOUND: { body: "Repositório GitHub 'klaus-2/hibi' não encontrado ou sem releases publicadas.", expectedParams: { repo: "klaus-2/hibi" } },
      UPDATE_RATE_LIMITED: { body: "Limite de requisições da API do GitHub atingido. Tente novamente em alguns minutos." },
      UPDATE_GITHUB_API_HTTP: { body: "API do GitHub retornou HTTP 502", expectedParams: { status: "502" } },
      UPDATE_GITHUB_API_INVALID_RESPONSE: { body: "Resposta inválida da API do GitHub: unexpected EOF", expectedParams: { detail: "unexpected EOF" } },
      UPDATE_NO_CHECK_YET: { body: "Nenhuma verificação de atualização foi executada ainda." },
      UPDATE_ALREADY_LATEST: { body: "O Hibi já está na versão mais recente." },
      UPDATE_NO_COMPATIBLE_INSTALLER: { body: "Esta release não contém um instalador Windows compatível (.exe / .msi)." },
      UPDATE_INVALID_ASSET_NAME: { body: "Nome de arquivo do instalador inválido." },
      UPDATE_TEMP_DIR_FAILED: { body: "Falha ao preparar pasta temporária: access denied", expectedParams: { detail: "access denied" } },
      UPDATE_PATH_OUTSIDE_DIR: { body: "Caminho de destino fora da pasta permitida." },
      UPDATE_REDIRECT_BLOCKED: { body: "Redirecionamento bloqueado: host de destino fora da allowlist do GitHub." },
      UPDATE_TEMP_FILE_FAILED: { body: "Falha ao criar arquivo temporário: disk full", expectedParams: { detail: "disk full" } },
      UPDATE_DOWNLOAD_INTERRUPTED: { body: "Interrupção durante o download: connection reset", expectedParams: { detail: "connection reset" } },
      UPDATE_WRITE_INSTALLER_FAILED: { body: "Falha ao gravar instalador: no space left", expectedParams: { detail: "no space left" } },
      UPDATE_FLUSH_INSTALLER_FAILED: { body: "Falha ao finalizar gravação do instalador: io error", expectedParams: { detail: "io error" } },
      UPDATE_FILE_INCOMPLETE: { body: "Falha no download: arquivo baixado está incompleto ou corrompido (tamanho divergente)." },
      UPDATE_SHA256_MISMATCH: { body: "Verificação de integridade SHA-256 falhou! O arquivo baixado foi descartado por segurança." },
      UPDATE_SIGNATURE_URL_UNTRUSTED: { body: "URL de assinatura Ed25519 fora dos hosts confiáveis do GitHub." },
      UPDATE_SIGNATURE_DOWNLOAD_FAILED: { body: "Falha ao baixar assinatura Ed25519 da release: timeout", expectedParams: { detail: "timeout" } },
      UPDATE_SIGNATURE_HTTP_STATUS: { body: "Não foi possível baixar o arquivo de assinatura Ed25519 (HTTP 404).", expectedParams: { status: "404" } },
      UPDATE_SIGNATURE_MANIFEST_INVALID: { body: "Manifesto HIBI-RELEASE-SIGNATURES.json inválido: bad json", expectedParams: { detail: "bad json" } },
      UPDATE_CHECKSUM_MISSING_ENTRY: { body: "SHA256SUMS.txt não contém hash válido para este instalador." },
      UPDATE_SIGNATURE_MISSING_CHECKSUMS: { body: "Não foi possível verificar SHA256SUMS.txt.sig sem SHA256SUMS.txt." },
      UPDATE_SIGNATURE_REQUIRED_MISSING: { body: "Assinatura criptográfica Ed25519 obrigatória ausente nesta release." },
      UPDATE_SAVE_INSTALLER_FAILED: { body: "Falha ao salvar instalador verificado: permission denied", expectedParams: { detail: "permission denied" } },
      UPDATE_INSTALLER_NOT_FOUND: { body: "Arquivo do instalador não encontrado no disco. Faça o download novamente." },
      UPDATE_INSTALLER_INVALID_PATH: { body: "Caminho do instalador inválido: not found", expectedParams: { detail: "not found" } },
      UPDATE_INSTALLER_OUTSIDE_TEMP: { body: "Caminho de instalador fora da pasta temporária de atualizações do Hibi." },
      UPDATE_INSTALLER_UNSUPPORTED_FORMAT: { body: "Formato de instalador não suportado: .dmg", expectedParams: { ext: "dmg" } },
      UPDATE_INSTALL_SCRIPT_FAILED: { body: "Falha ao preparar script de instalação: read-only fs", expectedParams: { detail: "read-only fs" } },
      UPDATE_LAUNCH_INSTALLER_FAILED: { body: "Falha ao iniciar instalador do Hibi: spawn failed", expectedParams: { detail: "spawn failed" } },
      UPDATE_WINDOWS_ONLY: { body: "Instalação automática nativa está disponível no Windows. Baixe a release manualmente no GitHub." },
      UPDATE_SIGNATURE_INVALID_B64: { body: "Assinatura Ed25519 (Base64) inválida: invalid padding", expectedParams: { detail: "invalid padding" } },
      UPDATE_SIGNATURE_INVALID_LEN: { body: "Tamanho da assinatura Ed25519 inválido (esperado 64 bytes)." },
      UPDATE_SIGNATURE_MALFORMED: { body: "Assinatura Ed25519 malformada: wrong length", expectedParams: { detail: "wrong length" } },
      UPDATE_SIGNATURE_VERIFY_FAILED: { body: "Falha na verificação criptográfica Ed25519 da release." },
      UPDATE_MANIFEST_UNSUPPORTED_SCHEMA: { body: "Versão de schema do manifesto de assinatura não suportada ('99').", expectedParams: { value: "99" } },
      UPDATE_MANIFEST_UNSUPPORTED_ALG: { body: "Algoritmo de assinatura não suportado ('rsa').", expectedParams: { value: "rsa" } },
      UPDATE_MANIFEST_NO_ARTIFACTS: { body: "Manifesto de assinatura não contém artefatos." },
      UPDATE_MANIFEST_REPO_MISMATCH: { body: "Repositório assinado ('evil/repo') não corresponde ao esperado ('klaus-2/hibi').", expectedParams: { actual: "evil/repo", expected: "klaus-2/hibi" } },
      UPDATE_MANIFEST_VERSION_MISMATCH: { body: "Versão assinada ('2.0.0') diverge da versão esperada ('1.1.0').", expectedParams: { actual: "2.0.0", expected: "1.1.0" } },
      UPDATE_MANIFEST_UNTRUSTED_KEY: { body: "Chave Ed25519 'hibi-unknown-k9' não reconhecida pela trust store do Hibi.", expectedParams: { keyId: "hibi-unknown-k9" } },
      UPDATE_MANIFEST_SUMS_MISMATCH: { body: "Digest de SHA256SUMS.txt diverge do manifesto assinado." },
      UPDATE_MANIFEST_ARTIFACT_MISSING: { body: "Instalador 'Hibi_1.1.0_x64-setup.exe' não consta no manifesto assinado.", expectedParams: { artifact: "Hibi_1.1.0_x64-setup.exe" } },
      UPDATE_MANIFEST_SIZE_MISMATCH: { body: "Tamanho do instalador diverge do manifesto assinado (100 vs 200 bytes).", expectedParams: { actual: "100", expected: "200" } },
      UPDATE_MANIFEST_SHA256_MISMATCH: { body: "SHA-256 do instalador diverge do manifesto assinado." },
      UPDATE_INSTALL_ELEVATION_CANCELLED: { body: "Elevação de administrador (UAC) cancelada." },
      UPDATE_INSTALLER_NOT_STARTED: { body: "Instalador do Hibi não pôde ser iniciado: Start-Process returned null", expectedParams: { detail: "Start-Process returned null" } },
      UPDATE_INSTALLER_EXIT_FAILED: { body: "Instalador do Hibi falhou: msiexec exited with code 1603", expectedParams: { detail: "msiexec exited with code 1603" } },
    };

    for (const code of allCodes) {
      const sample = samples[code];
      const prefixed = `[HIBI_ERR:${code}] ${sample.body}`;

      assert.equal(parseRustUpdaterErrorCode(prefixed), code, `Prefixed parse failed for ${code}`);
      assert.equal(parseRustUpdaterErrorCode(sample.body), code, `Legacy parse failed for ${code}`);
      assert.equal(
        isRustUpdaterCancelledError(prefixed),
        code === RUST_UPDATER_ERROR_CODES.DOWNLOAD_CANCELLED
      );

      let capturedKey = "";
      let capturedParams: Record<string, string | number> | undefined;
      const localized = localizeRustUpdaterError(prefixed, (key, params) => {
        capturedKey = key;
        capturedParams = params;
        return `LOCALIZED:${key}:${JSON.stringify(params ?? {})}`;
      });

      assert.match(capturedKey, /^ui_errors\.update_/);
      assert.equal(localized.startsWith(`LOCALIZED:${capturedKey}:`), true);
      if (sample.expectedParams) {
        assert.deepEqual(
          capturedParams,
          sample.expectedParams,
          `Parameter extraction mismatch for ${code}`
        );
      }
    }

    assert.equal(parseRustUpdaterErrorCode("Unexpected failure"), null);
    assert.equal(
      localizeRustUpdaterError("Unexpected failure", (_k, _p, fb) => fb ?? ""),
      "Unexpected failure"
    );
  });

  it("normalizes and localizes persistent InstallErrorRecord payloads cleanly", () => {
    assert.equal(normalizeInstallErrorRecord(null), null);
    assert.equal(normalizeInstallErrorRecord({}), null);

    const uac = normalizeInstallErrorRecord({
      code: "UPDATE_INSTALL_ELEVATION_CANCELLED",
      exitCode: 1223,
      message: "The operation was canceled by the user.",
      installerPath: "C:\\Users\\Admin\\AppData\\Local\\Temp\\hibi-updates\\v1.0.4\\Hibi_1.0.4_x64_en-US.msi",
      traceLogPath: "C:\\Users\\Admin\\AppData\\Local\\Temp\\hibi-updates\\hibi-update-trace.log",
      msiLogPath: "C:\\Users\\Admin\\AppData\\Local\\Temp\\hibi-updates\\hibi-msi-install.log",
      installMode: "per_machine",
      kind: "msi",
      targetVersion: "1.0.4",
    });
    assert.ok(uac);
    assert.equal(isElevationCancelledInstallError(uac), true);
    assert.equal(
      extractArtifactFileName(uac.installerPath),
      "Hibi_1.0.4_x64_en-US.msi"
    );
    assert.equal(
      localizeInstallErrorRecord(uac, (k) => `KEY:${k}`),
      "KEY:ui_errors.update_install_elevation_cancelled"
    );

    const inferredMsiCancel = normalizeInstallErrorRecord({
      exitCode: 1602,
      message: "User cancelled installation",
    });
    assert.ok(inferredMsiCancel);
    assert.equal(inferredMsiCancel.code, RUST_UPDATER_ERROR_CODES.INSTALL_ELEVATION_CANCELLED);
    assert.equal(isElevationCancelledInstallError(inferredMsiCancel), true);

    const notStarted = normalizeInstallErrorRecord({
      exitCode: -1,
      message: "Start-Process returned null",
    });
    assert.ok(notStarted);
    assert.equal(notStarted.code, RUST_UPDATER_ERROR_CODES.INSTALLER_NOT_STARTED);
    assert.equal(
      localizeInstallErrorRecord(notStarted, (k, p) => `${k}|${String(p?.detail ?? "")}`),
      "ui_errors.update_installer_not_started|Start-Process returned null"
    );

    const exitFailed = normalizeInstallErrorRecord({
      code: "UPDATE_INSTALLER_EXIT_FAILED",
      exitCode: 1603,
      message: "msiexec exited with code 1603",
    });
    assert.ok(exitFailed);
    assert.equal(
      localizeInstallErrorRecord(exitFailed, (k, p) => `${k}|${String(p?.detail ?? "")}`),
      "ui_errors.update_installer_exit_failed|msiexec exited with code 1603"
    );
  });
});


