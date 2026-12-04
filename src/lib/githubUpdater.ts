import type {
  AppUpdateStatus,
  GitHubReleaseAsset,
  GitHubReleaseEntry,
  InstallErrorRecord,
  UpdateCheckResult,
  UpdateIntervalMinutes,
  UpdateOptions,
} from "@/types/hibi";
import { findReleaseSignatureManifestAsset } from "@/lib/releaseSignature";
import {
  getActiveLocaleCode,
  translateNow,
  type ActiveTranslatorFn,
} from "@/lib/i18n/i18nEngine";

export const APP_VERSION = "1.0.6";
export const DEFAULT_GITHUB_REPO = "klaus-2/hibi";

const LEGACY_GITHUB_REPO_ALIASES: Readonly<Record<string, string>> = {
  "hibi-app/hibi": DEFAULT_GITHUB_REPO,
  "hibi-translator/hibi": DEFAULT_GITHUB_REPO,
};

export function migrateLegacyGithubRepo(slug: string): string {
  const trimmed = slug.trim();
  return LEGACY_GITHUB_REPO_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

export const RUST_UPDATER_ERROR_CODES = {
  DOWNLOAD_CANCELLED: "UPDATE_DOWNLOAD_CANCELLED",
  DOWNLOAD_FAILED: "UPDATE_DOWNLOAD_FAILED",
  HTTP_STATUS: "UPDATE_HTTP_STATUS",
  GITHUB_CONNECT_FAILED: "UPDATE_GITHUB_CONNECT_FAILED",
  REPO_NOT_FOUND: "UPDATE_REPO_NOT_FOUND",
  RATE_LIMITED: "UPDATE_RATE_LIMITED",
  GITHUB_API_HTTP: "UPDATE_GITHUB_API_HTTP",
  GITHUB_API_INVALID_RESPONSE: "UPDATE_GITHUB_API_INVALID_RESPONSE",
  NO_CHECK_YET: "UPDATE_NO_CHECK_YET",
  ALREADY_LATEST: "UPDATE_ALREADY_LATEST",
  NO_COMPATIBLE_INSTALLER: "UPDATE_NO_COMPATIBLE_INSTALLER",
  INVALID_ASSET_NAME: "UPDATE_INVALID_ASSET_NAME",
  TEMP_DIR_FAILED: "UPDATE_TEMP_DIR_FAILED",
  PATH_OUTSIDE_DIR: "UPDATE_PATH_OUTSIDE_DIR",
  REDIRECT_BLOCKED: "UPDATE_REDIRECT_BLOCKED",
  TEMP_FILE_FAILED: "UPDATE_TEMP_FILE_FAILED",
  DOWNLOAD_INTERRUPTED: "UPDATE_DOWNLOAD_INTERRUPTED",
  WRITE_INSTALLER_FAILED: "UPDATE_WRITE_INSTALLER_FAILED",
  FLUSH_INSTALLER_FAILED: "UPDATE_FLUSH_INSTALLER_FAILED",
  FILE_INCOMPLETE: "UPDATE_FILE_INCOMPLETE",
  SHA256_MISMATCH: "UPDATE_SHA256_MISMATCH",
  SIGNATURE_URL_UNTRUSTED: "UPDATE_SIGNATURE_URL_UNTRUSTED",
  SIGNATURE_DOWNLOAD_FAILED: "UPDATE_SIGNATURE_DOWNLOAD_FAILED",
  SIGNATURE_HTTP_STATUS: "UPDATE_SIGNATURE_HTTP_STATUS",
  SIGNATURE_MANIFEST_INVALID: "UPDATE_SIGNATURE_MANIFEST_INVALID",
  CHECKSUM_MISSING_ENTRY: "UPDATE_CHECKSUM_MISSING_ENTRY",
  SIGNATURE_MISSING_CHECKSUMS: "UPDATE_SIGNATURE_MISSING_CHECKSUMS",
  SIGNATURE_REQUIRED_MISSING: "UPDATE_SIGNATURE_REQUIRED_MISSING",
  SAVE_INSTALLER_FAILED: "UPDATE_SAVE_INSTALLER_FAILED",
  INSTALLER_NOT_FOUND: "UPDATE_INSTALLER_NOT_FOUND",
  INSTALLER_INVALID_PATH: "UPDATE_INSTALLER_INVALID_PATH",
  INSTALLER_OUTSIDE_TEMP: "UPDATE_INSTALLER_OUTSIDE_TEMP",
  INSTALLER_UNSUPPORTED_FORMAT: "UPDATE_INSTALLER_UNSUPPORTED_FORMAT",
  INSTALL_SCRIPT_FAILED: "UPDATE_INSTALL_SCRIPT_FAILED",
  LAUNCH_INSTALLER_FAILED: "UPDATE_LAUNCH_INSTALLER_FAILED",
  WINDOWS_ONLY: "UPDATE_WINDOWS_ONLY",
  SIGNATURE_INVALID_B64: "UPDATE_SIGNATURE_INVALID_B64",
  SIGNATURE_INVALID_LEN: "UPDATE_SIGNATURE_INVALID_LEN",
  SIGNATURE_MALFORMED: "UPDATE_SIGNATURE_MALFORMED",
  SIGNATURE_VERIFY_FAILED: "UPDATE_SIGNATURE_VERIFY_FAILED",
  MANIFEST_UNSUPPORTED_SCHEMA: "UPDATE_MANIFEST_UNSUPPORTED_SCHEMA",
  MANIFEST_UNSUPPORTED_ALG: "UPDATE_MANIFEST_UNSUPPORTED_ALG",
  MANIFEST_NO_ARTIFACTS: "UPDATE_MANIFEST_NO_ARTIFACTS",
  MANIFEST_REPO_MISMATCH: "UPDATE_MANIFEST_REPO_MISMATCH",
  MANIFEST_VERSION_MISMATCH: "UPDATE_MANIFEST_VERSION_MISMATCH",
  MANIFEST_UNTRUSTED_KEY: "UPDATE_MANIFEST_UNTRUSTED_KEY",
  MANIFEST_SUMS_MISMATCH: "UPDATE_MANIFEST_SUMS_MISMATCH",
  MANIFEST_ARTIFACT_MISSING: "UPDATE_MANIFEST_ARTIFACT_MISSING",
  MANIFEST_SIZE_MISMATCH: "UPDATE_MANIFEST_SIZE_MISMATCH",
  MANIFEST_SHA256_MISMATCH: "UPDATE_MANIFEST_SHA256_MISMATCH",
  INSTALL_ELEVATION_CANCELLED: "UPDATE_INSTALL_ELEVATION_CANCELLED",
  INSTALLER_NOT_STARTED: "UPDATE_INSTALLER_NOT_STARTED",
  INSTALLER_EXIT_FAILED: "UPDATE_INSTALLER_EXIT_FAILED",
} as const;

export type RustUpdaterErrorCode =
  (typeof RUST_UPDATER_ERROR_CODES)[keyof typeof RUST_UPDATER_ERROR_CODES];

const RUST_ERROR_CODE_PREFIX_RE = /^\[HIBI_ERR:([A-Z0-9_]+)\]\s*/;

interface RustUpdaterErrorSpec {
  readonly code: RustUpdaterErrorCode;
  readonly i18nKey: string;
  readonly legacyPattern: RegExp;
  readonly extractParams?: (stripped: string) => Record<string, string | number>;
}

function extractColonDetail(stripped: string): Record<string, string> {
  const colonIdx = stripped.indexOf(":");
  const detail = colonIdx >= 0 ? stripped.slice(colonIdx + 1).trim() : stripped;
  return { detail: detail || stripped };
}

function extractHttpStatus(stripped: string): Record<string, string> {
  const statusMatch = /\bHTTP\s+(\d{3})\b/i.exec(stripped) ?? /\b(\d{3})\b/.exec(stripped);
  return { status: statusMatch ? statusMatch[1] : stripped };
}

function extractSingleQuoted(
  stripped: string,
  paramName: string
): Record<string, string> {
  const quoted = /'([^']+)'/.exec(stripped);
  return { [paramName]: quoted ? quoted[1] : stripped };
}

function extractPairQuoted(stripped: string): Record<string, string> {
  const matches = Array.from(stripped.matchAll(/'([^']+)'/g), (m) => m[1]);
  return {
    actual: matches[0] ?? "",
    expected: matches[1] ?? "",
  };
}

const RUST_UPDATER_ERROR_SPECS: readonly RustUpdaterErrorSpec[] = [
  {
    code: RUST_UPDATER_ERROR_CODES.DOWNLOAD_CANCELLED,
    i18nKey: "ui_errors.update_download_cancelled",
    legacyPattern: /Download cancelado pelo usu[aá]rio/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.DOWNLOAD_FAILED,
    i18nKey: "ui_errors.update_download_failed",
    legacyPattern: /Erro ao baixar atualiza[cç][aã]o:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.HTTP_STATUS,
    i18nKey: "ui_errors.update_http_status",
    legacyPattern: /Download falhou com HTTP\s+\d{3}/i,
    extractParams: extractHttpStatus,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.GITHUB_CONNECT_FAILED,
    i18nKey: "ui_errors.update_github_connect_failed",
    legacyPattern: /Falha ao conectar ao GitHub:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.REPO_NOT_FOUND,
    i18nKey: "ui_errors.update_repo_not_found",
    legacyPattern: /Reposit[oó]rio GitHub '[^']+' n[aã]o encontrado/i,
    extractParams: (s) => extractSingleQuoted(s, "repo"),
  },
  {
    code: RUST_UPDATER_ERROR_CODES.RATE_LIMITED,
    i18nKey: "ui_errors.update_rate_limited",
    legacyPattern: /Limite de requisi[cç][oõ]es da API do GitHub/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.GITHUB_API_HTTP,
    i18nKey: "ui_errors.update_github_api_http",
    legacyPattern: /API do GitHub retornou HTTP\s+\d{3}/i,
    extractParams: extractHttpStatus,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.GITHUB_API_INVALID_RESPONSE,
    i18nKey: "ui_errors.update_github_api_invalid_response",
    legacyPattern: /Resposta inv[aá]lida da API do GitHub:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.NO_CHECK_YET,
    i18nKey: "ui_errors.update_no_check_yet",
    legacyPattern: /Nenhuma verifica[cç][aã]o de atualiza[cç][aã]o foi executada/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.ALREADY_LATEST,
    i18nKey: "ui_errors.update_already_latest",
    legacyPattern: /O Hibi j[aá] est[aá] na vers[aã]o mais recente/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.NO_COMPATIBLE_INSTALLER,
    i18nKey: "ui_errors.update_no_compatible_installer",
    legacyPattern: /n[aã]o cont[eé]m um instalador Windows compat[ií]vel/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.INVALID_ASSET_NAME,
    i18nKey: "ui_errors.update_invalid_asset_name",
    legacyPattern: /Nome de arquivo do instalador inv[aá]lido/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.TEMP_DIR_FAILED,
    i18nKey: "ui_errors.update_temp_dir_failed",
    legacyPattern: /Falha ao preparar pasta tempor[aá]ria:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.PATH_OUTSIDE_DIR,
    i18nKey: "ui_errors.update_path_outside_dir",
    legacyPattern: /Caminho de destino fora da pasta permitida/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.REDIRECT_BLOCKED,
    i18nKey: "ui_errors.update_redirect_blocked",
    legacyPattern: /Redirecionamento bloqueado:/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.TEMP_FILE_FAILED,
    i18nKey: "ui_errors.update_temp_file_failed",
    legacyPattern: /Falha ao criar arquivo tempor[aá]rio:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.DOWNLOAD_INTERRUPTED,
    i18nKey: "ui_errors.update_download_interrupted",
    legacyPattern: /Interrup[cç][aã]o durante o download:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.WRITE_INSTALLER_FAILED,
    i18nKey: "ui_errors.update_write_installer_failed",
    legacyPattern: /Falha ao gravar instalador:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.FLUSH_INSTALLER_FAILED,
    i18nKey: "ui_errors.update_flush_installer_failed",
    legacyPattern: /Falha ao finalizar grava[cç][aã]o do instalador:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.FILE_INCOMPLETE,
    i18nKey: "ui_errors.update_file_incomplete",
    legacyPattern: /arquivo baixado est[aá] incompleto ou corrompido/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SHA256_MISMATCH,
    i18nKey: "ui_errors.update_sha256_mismatch",
    legacyPattern: /Verifica[cç][aã]o de integridade SHA-256 falhou/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_URL_UNTRUSTED,
    i18nKey: "ui_errors.update_signature_url_untrusted",
    legacyPattern: /URL de assinatura Ed25519 fora dos hosts confi[aá]veis/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_DOWNLOAD_FAILED,
    i18nKey: "ui_errors.update_signature_download_failed",
    legacyPattern: /Falha ao baixar assinatura Ed25519 da release:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_HTTP_STATUS,
    i18nKey: "ui_errors.update_signature_http_status",
    legacyPattern: /N[aã]o foi poss[ií]vel baixar o arquivo de assinatura Ed25519/i,
    extractParams: extractHttpStatus,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_MANIFEST_INVALID,
    i18nKey: "ui_errors.update_signature_manifest_invalid",
    legacyPattern: /Manifesto HIBI-RELEASE-SIGNATURES\.json inv[aá]lido:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.CHECKSUM_MISSING_ENTRY,
    i18nKey: "ui_errors.update_checksum_missing_entry",
    legacyPattern: /SHA256SUMS\.txt n[aã]o cont[eé]m hash v[aá]lido/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_MISSING_CHECKSUMS,
    i18nKey: "ui_errors.update_signature_missing_checksums",
    legacyPattern: /N[aã]o foi poss[ií]vel verificar SHA256SUMS\.txt\.sig/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_REQUIRED_MISSING,
    i18nKey: "ui_errors.update_signature_required_missing",
    legacyPattern: /Assinatura criptogr[aá]fica Ed25519 obrigat[oó]ria ausente/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SAVE_INSTALLER_FAILED,
    i18nKey: "ui_errors.update_save_installer_failed",
    legacyPattern: /Falha ao salvar instalador verificado:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.INSTALLER_NOT_FOUND,
    i18nKey: "ui_errors.update_installer_not_found",
    legacyPattern: /Arquivo do instalador n[aã]o encontrado no disco/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.INSTALLER_INVALID_PATH,
    i18nKey: "ui_errors.update_installer_invalid_path",
    legacyPattern: /Caminho do instalador inv[aá]lido:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.INSTALLER_OUTSIDE_TEMP,
    i18nKey: "ui_errors.update_installer_outside_temp",
    legacyPattern: /instalador fora da pasta tempor[aá]ria de atualiza[cç][oõ]es/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.INSTALLER_UNSUPPORTED_FORMAT,
    i18nKey: "ui_errors.update_installer_unsupported_format",
    legacyPattern: /Formato de instalador n[aã]o suportado:/i,
    extractParams: (s) => {
      const m = /:\s*\.?([A-Za-z0-9_-]+)/.exec(s);
      return { ext: m ? m[1] : s };
    },
  },
  {
    code: RUST_UPDATER_ERROR_CODES.INSTALL_SCRIPT_FAILED,
    i18nKey: "ui_errors.update_install_script_failed",
    legacyPattern: /Falha ao preparar script de instala[cç][aã]o:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.LAUNCH_INSTALLER_FAILED,
    i18nKey: "ui_errors.update_launch_installer_failed",
    legacyPattern: /Falha ao iniciar instalador do Hibi:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.WINDOWS_ONLY,
    i18nKey: "ui_errors.update_windows_only",
    legacyPattern: /Instala[cç][aã]o autom[aá]tica nativa est[aá] dispon[ií]vel no Windows/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_INVALID_B64,
    i18nKey: "ui_errors.update_signature_invalid_b64",
    legacyPattern: /Assinatura Ed25519 \(Base64\) inv[aá]lida:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_INVALID_LEN,
    i18nKey: "ui_errors.update_signature_invalid_len",
    legacyPattern: /Tamanho da assinatura Ed25519 inv[aá]lido/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_MALFORMED,
    i18nKey: "ui_errors.update_signature_malformed",
    legacyPattern: /Assinatura Ed25519 malformada:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.SIGNATURE_VERIFY_FAILED,
    i18nKey: "ui_errors.update_signature_verify_failed",
    legacyPattern: /Falha na verifica[cç][aã]o criptogr[aá]fica Ed25519/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_UNSUPPORTED_SCHEMA,
    i18nKey: "ui_errors.update_manifest_unsupported_schema",
    legacyPattern: /Vers[aã]o de schema do manifesto de assinatura n[aã]o suportada/i,
    extractParams: (s) => extractSingleQuoted(s, "value"),
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_UNSUPPORTED_ALG,
    i18nKey: "ui_errors.update_manifest_unsupported_alg",
    legacyPattern: /Algoritmo de assinatura n[aã]o suportado/i,
    extractParams: (s) => extractSingleQuoted(s, "value"),
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_NO_ARTIFACTS,
    i18nKey: "ui_errors.update_manifest_no_artifacts",
    legacyPattern: /Manifesto de assinatura n[aã]o cont[eé]m artefatos/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_REPO_MISMATCH,
    i18nKey: "ui_errors.update_manifest_repo_mismatch",
    legacyPattern: /Reposit[oó]rio assinado \('[^']+'\) n[aã]o corresponde/i,
    extractParams: extractPairQuoted,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_VERSION_MISMATCH,
    i18nKey: "ui_errors.update_manifest_version_mismatch",
    legacyPattern: /Vers[aã]o assinada \('[^']+'\) diverge da vers[aã]o esperada/i,
    extractParams: extractPairQuoted,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_UNTRUSTED_KEY,
    i18nKey: "ui_errors.update_manifest_untrusted_key",
    legacyPattern: /Chave Ed25519 '[^']+' n[aã]o reconhecida/i,
    extractParams: (s) => extractSingleQuoted(s, "keyId"),
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_SUMS_MISMATCH,
    i18nKey: "ui_errors.update_manifest_sums_mismatch",
    legacyPattern: /Digest de SHA256SUMS\.txt diverge do manifesto assinado/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_ARTIFACT_MISSING,
    i18nKey: "ui_errors.update_manifest_artifact_missing",
    legacyPattern: /Instalador '[^']+' n[aã]o consta no manifesto assinado/i,
    extractParams: (s) => extractSingleQuoted(s, "artifact"),
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_SIZE_MISMATCH,
    i18nKey: "ui_errors.update_manifest_size_mismatch",
    legacyPattern: /Tamanho do instalador diverge do manifesto assinado/i,
    extractParams: (s) => {
      const m = /\((\d+)\s+vs\s+(\d+)\b/i.exec(s);
      return { actual: m ? m[1] : "", expected: m ? m[2] : "" };
    },
  },
  {
    code: RUST_UPDATER_ERROR_CODES.MANIFEST_SHA256_MISMATCH,
    i18nKey: "ui_errors.update_manifest_sha256_mismatch",
    legacyPattern: /SHA-256 do instalador diverge do manifesto assinado/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.INSTALL_ELEVATION_CANCELLED,
    i18nKey: "ui_errors.update_install_elevation_cancelled",
    legacyPattern: /Eleva[cç][aã]o de administrador \(UAC\) cancelada/i,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.INSTALLER_NOT_STARTED,
    i18nKey: "ui_errors.update_installer_not_started",
    legacyPattern: /Instalador do Hibi n[aã]o p[oô]de ser iniciado:/i,
    extractParams: extractColonDetail,
  },
  {
    code: RUST_UPDATER_ERROR_CODES.INSTALLER_EXIT_FAILED,
    i18nKey: "ui_errors.update_installer_exit_failed",
    legacyPattern: /Instalador do Hibi falhou:/i,
    extractParams: extractColonDetail,
  },
];

const RUST_UPDATER_ERROR_SPEC_BY_CODE = new Map<string, RustUpdaterErrorSpec>(
  RUST_UPDATER_ERROR_SPECS.map((spec) => [spec.code, spec])
);

export function parseRustUpdaterErrorCode(rawError: string): string | null {
  const match = RUST_ERROR_CODE_PREFIX_RE.exec(rawError.trim());
  if (match) return match[1];
  for (const spec of RUST_UPDATER_ERROR_SPECS) {
    if (spec.legacyPattern.test(rawError)) {
      return spec.code;
    }
  }
  return null;
}

export function isRustUpdaterCancelledError(rawError: string): boolean {
  return parseRustUpdaterErrorCode(rawError) === RUST_UPDATER_ERROR_CODES.DOWNLOAD_CANCELLED;
}

export function localizeRustUpdaterError(
  rawError: string,
  t: ActiveTranslatorFn = translateNow
): string {
  const code = parseRustUpdaterErrorCode(rawError);
  const stripped = rawError.replace(RUST_ERROR_CODE_PREFIX_RE, "").trim();
  if (!code) {
    return stripped || rawError;
  }
  const spec = RUST_UPDATER_ERROR_SPEC_BY_CODE.get(code);
  if (!spec) {
    return stripped || rawError;
  }
  const params = spec.extractParams ? spec.extractParams(stripped) : undefined;
  return t(spec.i18nKey, params, stripped || rawError);
}

function readOptionalTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeInstallErrorRecord(raw: unknown): InstallErrorRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const code = readOptionalTrimmedString(rec.code);
  const message = readOptionalTrimmedString(rec.message);
  const rawExit = rec.exitCode;
  const exitCode =
    typeof rawExit === "number" && Number.isFinite(rawExit) ? Math.trunc(rawExit) : null;

  if (!code && !message && exitCode === null) return null;

  const resolvedCode =
    code ??
    (exitCode === 1223 || exitCode === 1602
      ? RUST_UPDATER_ERROR_CODES.INSTALL_ELEVATION_CANCELLED
      : exitCode === -1
        ? RUST_UPDATER_ERROR_CODES.INSTALLER_NOT_STARTED
        : RUST_UPDATER_ERROR_CODES.INSTALLER_EXIT_FAILED);

  return {
    code: resolvedCode,
    exitCode,
    message: message ?? (exitCode !== null ? `exit=${exitCode}` : resolvedCode),
    installerPath: readOptionalTrimmedString(rec.installerPath),
    traceLogPath: readOptionalTrimmedString(rec.traceLogPath),
    msiLogPath: readOptionalTrimmedString(rec.msiLogPath),
    installMode: readOptionalTrimmedString(rec.installMode),
    kind: readOptionalTrimmedString(rec.kind),
    targetVersion: readOptionalTrimmedString(rec.targetVersion),
    timestamp: readOptionalTrimmedString(rec.timestamp),
  };
}

export function isElevationCancelledInstallError(
  record: InstallErrorRecord | null | undefined
): boolean {
  if (!record) return false;
  return (
    record.code === RUST_UPDATER_ERROR_CODES.INSTALL_ELEVATION_CANCELLED ||
    record.exitCode === 1223 ||
    record.exitCode === 1602
  );
}

export function localizeInstallErrorRecord(
  record: InstallErrorRecord,
  t: ActiveTranslatorFn = translateNow
): string {
  if (isElevationCancelledInstallError(record)) {
    return t(
      "ui_errors.update_install_elevation_cancelled",
      undefined,
      "Elevação de administrador (UAC) cancelada. Execute o instalador manualmente na pasta de atualizações."
    );
  }
  const detail =
    record.message.trim() ||
    (typeof record.exitCode === "number" ? String(record.exitCode) : record.code);
  if (record.code === RUST_UPDATER_ERROR_CODES.INSTALLER_NOT_STARTED) {
    return t(
      "ui_errors.update_installer_not_started",
      { detail },
      "Instalador do Hibi não pôde ser iniciado: {detail}"
    );
  }
  if (record.code === RUST_UPDATER_ERROR_CODES.INSTALLER_EXIT_FAILED) {
    return t(
      "ui_errors.update_installer_exit_failed",
      { detail },
      "Instalador do Hibi falhou: {detail}"
    );
  }
  return localizeRustUpdaterError(`[HIBI_ERR:${record.code}] ${detail}`, t);
}

export function extractArtifactFileName(filePath: string | null | undefined): string {
  if (!filePath) return "";
  const parts = filePath.split(/[/\\]+/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

export const UPDATE_INTERVAL_OPTIONS: { value: UpdateIntervalMinutes; label: string }[] = [
  { value: 30, label: "30 min" },
  { value: 60, label: "1h" },
  { value: 360, label: "6h" },
  { value: 1440, label: "24h" },
];

export const DEFAULT_UPDATE_OPTIONS: UpdateOptions = {
  CheckForUpdates: true,
  CheckIntervalMinutes: 60,
  AutoDownload: false,
  AutoRestart: false,
  GithubRepo: DEFAULT_GITHUB_REPO,
  IncludePrereleases: false,
  RequireSignature: true,
  LastSeenVersion: APP_VERSION,
  LastCheckedAt: "",
};

const VALID_INTERVALS: readonly UpdateIntervalMinutes[] = [30, 60, 360, 1440];
const REPO_SLUG_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ALLOWED_GITHUB_DOWNLOAD_HOSTS = new Set<string>([
  "github.com",
  "api.github.com",
  "objects.githubusercontent.com",
  "github-releases.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

export function sanitizeUpdateInterval(raw: unknown): UpdateIntervalMinutes {
  const num = Number(raw);
  if (VALID_INTERVALS.includes(num as UpdateIntervalMinutes)) {
    return num as UpdateIntervalMinutes;
  }
  return 60;
}

export function normalizeUpdateOptions(raw: Partial<UpdateOptions> | null | undefined): UpdateOptions {
  const r = raw ?? {};
  const repoCandidate = typeof r.GithubRepo === "string" ? r.GithubRepo.trim() : "";
  return {
    CheckForUpdates: typeof r.CheckForUpdates === "boolean" ? r.CheckForUpdates : true,
    CheckIntervalMinutes: sanitizeUpdateInterval(r.CheckIntervalMinutes),
    AutoDownload: typeof r.AutoDownload === "boolean" ? r.AutoDownload : false,
    AutoRestart: typeof r.AutoRestart === "boolean" ? r.AutoRestart : false,
    GithubRepo: isValidGithubRepo(repoCandidate)
      ? migrateLegacyGithubRepo(repoCandidate)
      : DEFAULT_GITHUB_REPO,
    IncludePrereleases: typeof r.IncludePrereleases === "boolean" ? r.IncludePrereleases : false,
    RequireSignature: typeof r.RequireSignature === "boolean" ? r.RequireSignature : true,
    LastSeenVersion:
      typeof r.LastSeenVersion === "string" && r.LastSeenVersion.trim()
        ? r.LastSeenVersion.trim()
        : "",
    LastCheckedAt: typeof r.LastCheckedAt === "string" ? r.LastCheckedAt : "",
  };
}

export function isValidGithubRepo(slug: string): boolean {
  const trimmed = slug.trim();
  if (!REPO_SLUG_REGEX.test(trimmed)) return false;
  if (trimmed.includes("..")) return false;
  const parts = trimmed.split("/");
  if (parts.length !== 2) return false;
  return parts[0].length > 0 && parts[1].length > 0 && parts[0] !== "." && parts[1] !== ".";
}

export function normalizeGithubRepo(raw: string | null | undefined): string {
  if (!raw) return DEFAULT_GITHUB_REPO;
  let cleaned = raw.trim();
  if (/^https?:\/\/github\.com\//i.test(cleaned)) {
    cleaned = cleaned.replace(/^https?:\/\/github\.com\//i, "");
  }
  cleaned = cleaned.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length >= 2) {
    cleaned = `${segments[0]}/${segments[1]}`;
  }
  return isValidGithubRepo(cleaned) ? cleaned : DEFAULT_GITHUB_REPO;
}

export function isAllowedGithubDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_GITHUB_DOWNLOAD_HOSTS.has(host);
  } catch {
    return false;
  }
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, "");
  if (!cleaned) return null;
  const [withoutBuild] = cleaned.split("+");
  const hyphenIdx = withoutBuild.indexOf("-");
  const core = hyphenIdx >= 0 ? withoutBuild.slice(0, hyphenIdx) : withoutBuild;
  const preStr = hyphenIdx >= 0 ? withoutBuild.slice(hyphenIdx + 1) : "";

  const parts = core.split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  const nums = parts.map((p) => {
    if (!/^\d+$/.test(p)) return Number.NaN;
    return Number.parseInt(p, 10);
  });
  if (nums.some((n) => !Number.isFinite(n))) return null;

  return {
    major: nums[0] ?? 0,
    minor: nums[1] ?? 0,
    patch: nums[2] ?? 0,
    prerelease: preStr ? preStr.split(".").filter(Boolean) : [],
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return a.trim().localeCompare(b.trim());
  }
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const idA = aPre[i];
    const idB = bPre[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;

    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const diff = Number.parseInt(idA, 10) - Number.parseInt(idB, 10);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else {
      return idA > idB ? 1 : -1;
    }
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) > 0;
}

function scoreWindowsInstallerAsset(asset: GitHubReleaseAsset): number {
  const name = asset.name.toLowerCase();
  if (!isAllowedGithubDownloadUrl(asset.download_url)) return -1;
  if (
    name.endsWith(".sig") ||
    name.endsWith(".sha256") ||
    name.endsWith(".txt") ||
    name.endsWith(".json") ||
    name.endsWith(".dmg") ||
    name.endsWith(".appimage") ||
    name.endsWith(".deb") ||
    name.endsWith(".rpm") ||
    name.endsWith(".tar.gz")
  ) {
    return -1;
  }

  let score = 0;
  if (name.endsWith("-setup.exe") || (name.endsWith(".exe") && name.includes("setup"))) {
    score = 100;
  } else if (name.endsWith(".msi")) {
    score = 90;
  } else if (name.endsWith(".exe")) {
    score = 75;
  } else if (name.endsWith(".zip") && (name.includes("win") || name.includes("x64") || name.includes("hibi"))) {
    score = 40;
  } else {
    return -1;
  }

  if (name.includes("x64") || name.includes("x86_64") || name.includes("amd64")) {
    score += 12;
  } else if (name.includes("arm64")) {
    score -= 8;
  } else if (name.includes("x86") || name.includes("i686")) {
    score -= 4;
  }
  return score;
}

export function selectWindowsInstallerAsset(
  assets: GitHubReleaseAsset[]
): GitHubReleaseAsset | null {
  let best: GitHubReleaseAsset | null = null;
  let bestScore = -1;
  for (const asset of assets) {
    const sc = scoreWindowsInstallerAsset(asset);
    if (sc > bestScore) {
      bestScore = sc;
      best = asset;
    }
  }
  return best;
}

export function findChecksumAsset(
  assets: GitHubReleaseAsset[],
  installerName: string | null
): GitHubReleaseAsset | null {
  const valid = assets.filter((a) => isAllowedGithubDownloadUrl(a.download_url));
  if (installerName) {
    const exact = valid.find(
      (a) => a.name.toLowerCase() === `${installerName.toLowerCase()}.sha256`
    );
    if (exact) return exact;
  }
  return (
    valid.find((a) => {
      const low = a.name.toLowerCase();
      return (
        low === "sha256sums.txt" ||
        low === "sha256sums" ||
        low === "checksums.txt" ||
        low.endsWith(".sha256")
      );
    }) ?? null
  );
}

export function parseSha256Sums(text: string, targetFileName: string): string | null {
  const targetLow = targetFileName.trim().toLowerCase();
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (match) {
      const hash = match[1].toLowerCase();
      const filePart = match[2].trim().replace(/^.*\//, "").toLowerCase();
      if (filePart === targetLow) return hash;
    }
    if (/^[a-fA-F0-9]{64}$/.test(line) && lines.filter((l) => l.trim()).length === 1) {
      return line.toLowerCase();
    }
  }
  return null;
}

interface RawGithubAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
  content_type?: unknown;
}

interface RawGithubRelease {
  tag_name?: unknown;
  name?: unknown;
  body?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  prerelease?: unknown;
  draft?: unknown;
  author?: { login?: unknown } | null;
  assets?: unknown;
}

export function normalizeGithubRelease(raw: unknown): GitHubReleaseEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as RawGithubRelease;
  if (r.draft === true) return null;

  const tagName = typeof r.tag_name === "string" ? r.tag_name.trim() : "";
  if (!tagName) return null;

  const version = tagName.replace(/^v/i, "");
  const name =
    typeof r.name === "string" && r.name.trim() ? r.name.trim() : `Hibi ${tagName}`;
  const body = typeof r.body === "string" ? r.body.trim() : "";
  const htmlUrl =
    typeof r.html_url === "string" && isSafeExternalHref(r.html_url) ? r.html_url : "";
  const publishedAt = typeof r.published_at === "string" ? r.published_at : "";
  const prerelease = Boolean(r.prerelease);
  const authorLogin =
    r.author && typeof r.author === "object" && typeof r.author.login === "string"
      ? r.author.login
      : "hibi-bot";

  const rawAssets = Array.isArray(r.assets) ? r.assets : [];
  const assets: GitHubReleaseAsset[] = [];
  for (const item of rawAssets) {
    if (!item || typeof item !== "object") continue;
    const a = item as RawGithubAsset;
    const aName = typeof a.name === "string" ? a.name.trim() : "";
    const dlUrl =
      typeof a.browser_download_url === "string" ? a.browser_download_url.trim() : "";
    if (!aName || !dlUrl) continue;
    assets.push({
      name: aName,
      download_url: dlUrl,
      size: typeof a.size === "number" && Number.isFinite(a.size) ? a.size : 0,
      content_type: typeof a.content_type === "string" ? a.content_type : "application/octet-stream",
    });
  }

  const installerAsset = selectWindowsInstallerAsset(assets);
  const checksumAsset = findChecksumAsset(assets, installerAsset?.name ?? null);
  const signatureAsset = findReleaseSignatureManifestAsset(assets, isAllowedGithubDownloadUrl);

  return {
    version,
    tag_name: tagName,
    name,
    body,
    html_url: htmlUrl,
    published_at: publishedAt,
    prerelease,
    author_login: authorLogin,
    installer_asset: installerAsset,
    checksum_asset: checksumAsset,
    signature_asset: signatureAsset,
    assets,
  };
}

export function evaluateUpdateCheck(
  releases: GitHubReleaseEntry[],
  currentVersion: string,
  repo: string,
  includePrereleases: boolean
): UpdateCheckResult {
  const eligible = releases
    .filter((rel) => includePrereleases || !rel.prerelease)
    .sort((a, b) => compareSemver(b.version, a.version));

  const latest = eligible[0] ?? null;
  if (!latest) {
    return {
      current_version: currentVersion,
      latest_version: currentVersion,
      download_url: `https://github.com/${repo}/releases`,
      release_url: `https://github.com/${repo}/releases`,
      release_name: `Hibi v${currentVersion}`,
      changelog: "",
      published_at: "",
      prerelease: false,
      asset_name: "",
      asset_size: 0,
      checksum_url: null,
      signature_url: null,
      repo,
      raw_response: "",
      update_available: false,
    };
  }

  const available = isNewerVersion(latest.version, currentVersion);
  return {
    current_version: currentVersion,
    latest_version: latest.version,
    download_url: latest.installer_asset?.download_url ?? latest.html_url,
    release_url: latest.html_url || `https://github.com/${repo}/releases/tag/${latest.tag_name}`,
    release_name: latest.name,
    changelog: latest.body,
    published_at: latest.published_at,
    prerelease: latest.prerelease,
    asset_name: latest.installer_asset?.name ?? "",
    asset_size: latest.installer_asset?.size ?? 0,
    checksum_url: latest.checksum_asset?.download_url ?? null,
    signature_url: latest.signature_asset?.download_url ?? null,
    repo,
    raw_response: "",
    update_available: available,
  };
}

export function createInitialUpdateStatus(currentVersion = APP_VERSION): AppUpdateStatus {
  return {
    state: "idle",
    current_version: currentVersion,
    latest_version: null,
    release_name: null,
    changelog: null,
    release_url: null,
    published_at: null,
    asset_name: null,
    asset_size: 0,
    downloaded_bytes: 0,
    total_bytes: 0,
    progress_percent: 0,
    downloaded_path: null,
    sha256_verified: false,
    ed25519_verified: false,
    signature_key_id: null,
    signature_status: "unverified",
    error: null,
    last_install_error: null,
    last_checked_at: null,
    auto_restart_pending: false,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function formatReleaseDate(iso: string, localeCode?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const resolvedLocale =
    typeof localeCode === "string" && localeCode.trim().length > 0
      ? localeCode.trim()
      : getActiveLocaleCode();
  try {
    return new Intl.DateTimeFormat(resolvedLocale, {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(dt);
  } catch {
    return iso.slice(0, 10);
  }
}

export type ChangelogInlineNode =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; label: string; href: string; bold?: boolean }
  | { type: "issue"; ref: string };

export interface MarkdownParseOptions {
  allowRelativeDocLinks?: boolean;
}

export type ChangelogBlock =
  | { type: "heading"; level: 1 | 2 | 3; inlines: ChangelogInlineNode[] }
  | { type: "paragraph"; inlines: ChangelogInlineNode[] }
  | { type: "list"; ordered: boolean; items: ChangelogInlineNode[][] }
  | { type: "blockquote"; inlines: ChangelogInlineNode[] }
  | { type: "codeblock"; lang: string; code: string }
  | { type: "divider" };

const SAFE_RELATIVE_DOC_LINK_RE = /^(?:\.\/)?[A-Za-z0-9_-]+\.md(?:#[A-Za-z0-9_-]+)?$/;

export function isSafeRelativeDocLink(href: string): boolean {
  const trimmed = href.trim();
  return Boolean(trimmed && !trimmed.includes("..") && SAFE_RELATIVE_DOC_LINK_RE.test(trimmed));
}

export function isSafeExternalHref(href: string): boolean {
  try {
    const parsed = new URL(href.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function parseInlineMarkdown(
  input: string,
  options?: MarkdownParseOptions
): ChangelogInlineNode[] {
  const allowRelative = Boolean(options?.allowRelativeDocLinks);
  const nodes: ChangelogInlineNode[] = [];
  let rest = input;

  const pushText = (txt: string) => {
    if (!txt) return;
    const prev = nodes[nodes.length - 1];
    if (prev && prev.type === "text") {
      prev.text += txt;
    } else {
      nodes.push({ type: "text", text: txt });
    }
  };

  while (rest.length > 0) {
    const codeMatch = /^`([^`\n]+)`/.exec(rest);
    if (codeMatch) {
      nodes.push({ type: "code", text: codeMatch[1] });
      rest = rest.slice(codeMatch[0].length);
      continue;
    }

    const boldLinkMatch = /^\*\*\[([^\]]+)\]\(([^)\s]+)\)\*\*/.exec(rest);
    if (boldLinkMatch) {
      const label = boldLinkMatch[1];
      const href = boldLinkMatch[2];
      if (isSafeExternalHref(href) || (allowRelative && isSafeRelativeDocLink(href))) {
        nodes.push({ type: "link", label, href, bold: true });
      } else {
        nodes.push({ type: "bold", text: label });
      }
      rest = rest.slice(boldLinkMatch[0].length);
      continue;
    }

    const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
    if (linkMatch) {
      const label = linkMatch[1];
      const href = linkMatch[2];
      if (isSafeExternalHref(href) || (allowRelative && isSafeRelativeDocLink(href))) {
        nodes.push({ type: "link", label, href });
      } else {
        pushText(label);
      }
      rest = rest.slice(linkMatch[0].length);
      continue;
    }

    const boldMatch = /^(\*\*|__)([^\n]+?)\1/.exec(rest);
    if (boldMatch) {
      nodes.push({ type: "bold", text: boldMatch[2] });
      rest = rest.slice(boldMatch[0].length);
      continue;
    }

    const italicMatch = /^\*([^*\n]+?)\*/.exec(rest);
    if (italicMatch) {
      nodes.push({ type: "italic", text: italicMatch[1] });
      rest = rest.slice(italicMatch[0].length);
      continue;
    }

    const issueMatch = /^(#\d+)\b/.exec(rest);
    if (issueMatch) {
      nodes.push({ type: "issue", ref: issueMatch[1] });
      rest = rest.slice(issueMatch[0].length);
      continue;
    }

    const bareUrlMatch = /^(https?:\/\/[^\s<>()]+)/.exec(rest);
    if (bareUrlMatch) {
      const rawUrl = bareUrlMatch[1].replace(/[.,;:!?]+$/, "");
      if (isSafeExternalHref(rawUrl)) {
        nodes.push({ type: "link", label: rawUrl, href: rawUrl });
        rest = rest.slice(rawUrl.length);
        continue;
      }
    }

    const nextSpecial = rest.slice(1).search(/[`[*_#]|https?:\/\//);
    if (nextSpecial < 0) {
      pushText(rest);
      break;
    }
    pushText(rest.slice(0, nextSpecial + 1));
    rest = rest.slice(nextSpecial + 1);
  }

  return nodes;
}

export function parseChangelogMarkdown(
  markdown: string,
  options?: MarkdownParseOptions
): ChangelogBlock[] {
  const blocks: ChangelogBlock[] = [];
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = /^```(\w*)/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "codeblock", lang, code: codeLines.join("\n") });
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "divider" });
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({
        type: "heading",
        level,
        inlines: parseInlineMarkdown(headingMatch[2].trim(), options),
      });
      i += 1;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteParts: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteParts.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({
        type: "blockquote",
        inlines: parseInlineMarkdown(quoteParts.join(" "), options),
      });
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: ChangelogInlineNode[][] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*[-*+]\s+/, "").trim();
        items.push(parseInlineMarkdown(itemText, options));
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: ChangelogInlineNode[][] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*\d+\.\s+/, "").trim();
        items.push(parseInlineMarkdown(itemText, options));
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3}\s+|[-*+]\s+|\d+\.\s+|```|>|-{3,}$|\*{3,}$)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push({
      type: "paragraph",
      inlines: parseInlineMarkdown(paraLines.join(" "), options),
    });
  }

  return blocks;
}

const LOCAL_FALLBACK_PUBLISHED_AT = "2026-11-29T12:00:00Z";

export function isLocalFallbackRelease(entry: GitHubReleaseEntry | null | undefined): boolean {
  if (!entry) return false;
  return (
    entry.version === APP_VERSION &&
    entry.author_login === "hibi" &&
    entry.published_at === LOCAL_FALLBACK_PUBLISHED_AT &&
    entry.assets.length === 0
  );
}

export function getLocalFallbackReleases(
  t: ActiveTranslatorFn = translateNow
): GitHubReleaseEntry[] {
  return [
    {
      version: APP_VERSION,
      tag_name: `v${APP_VERSION}`,
      name: t(
        "ui_updates.fallback_release_name",
        { version: APP_VERSION },
        `Hibi v${APP_VERSION} — GitHub Auto-Update, IA BYOK & Popout Inteligente`
      ),
      published_at: LOCAL_FALLBACK_PUBLISHED_AT,
      prerelease: false,
      author_login: "hibi",
      html_url: `https://github.com/${DEFAULT_GITHUB_REPO}/releases/tag/v${APP_VERSION}`,
      installer_asset: null,
      checksum_asset: null,
      signature_asset: null,
      assets: [],
      body: [
        `## ${t("ui_updates.fallback_release_h_whats_new", undefined, "Novidades")}`,
        `- ${t(
          "ui_updates.fallback_release_item_updater",
          undefined,
          "**Sistema de Atualizações via GitHub Releases**: verificação automática configurável (`30 min`, `1h`, `6h` ou `24h`), download automático opcional, verificação criptográfica **Ed25519 + SHA-256** e instalação com reinício automático."
        )}`,
        `- ${t(
          "ui_updates.fallback_release_item_changelog",
          undefined,
          "**Changelogs formatados no app (What's New)**: acompanhe todas as novidades e melhorias de cada versão diretamente no Hibi."
        )}`,
        `- ${t(
          "ui_updates.fallback_release_item_byok",
          undefined,
          "**IA BYOK em 5 capacidades**: configure suas próprias chaves de API para **Tradução IA**, **Visão / OCR**, **Pesquisa Web / Dicionário**, **Speech-to-Text (STT)** e **Text-to-Speech (TTS)** em todos os formatos populares (OpenAI, Anthropic, Gemini, Ollama, Groq, ElevenLabs, Azure, Deepgram e HTTP personalizado)."
        )}`,
        "",
        `## ${t("ui_updates.fallback_release_h_improvements", undefined, "Melhorias")}`,
        `- ${t(
          "ui_updates.fallback_release_item_popout",
          undefined,
          "**Posicionamento inteligente do popout**: o tradutor de seleção agora respeita a área útil do monitor e a barra de tarefas do Windows, abrindo acima ou alinhado à esquerda sem nunca cortar fora da tela."
        )}`,
        `- ${t(
          "ui_updates.fallback_release_item_no_flash",
          undefined,
          "**Abertura sem flash de tema**: o popout e as janelas auxiliares carregam instantaneamente com a cor e o tema ativos antes do primeiro quadro."
        )}`,
        `- ${t(
          "ui_updates.fallback_release_item_unified_bar",
          undefined,
          "**Barra unificada de serviços**: serviços nativos e de IA convivem na mesma ordem personalizável no Tradutor e no Dicionário, com menu `+Mais` consistente."
        )}`,
      ].join("\n"),
    },
  ];
}

export function resolveDisplayRelease(
  entry: GitHubReleaseEntry,
  t: ActiveTranslatorFn = translateNow
): GitHubReleaseEntry {
  if (!isLocalFallbackRelease(entry)) return entry;
  return getLocalFallbackReleases(t)[0] ?? entry;
}

