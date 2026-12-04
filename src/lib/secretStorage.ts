/**
 * Secret storage & redaction utilities aligned 1:1 with `src-tauri/src/secret_store.rs`.
 *
 * - On Windows desktop (Tauri/Rust), `Options.json` secrets are transparently encrypted
 *   at rest via Windows DPAPI (`dpapi:v1:<base64>`) with per-scope entropy.
 * - On macOS & Linux desktop (Tauri/Rust), `Options.json` secrets are transparently
 *   encrypted via HKDF-SHA256 + AES-256-GCM (`enc:v1:<base64>`) using a 256-bit master
 *   key stored in Apple Keychain / Linux Secret Service (with automatic fallback to a
 *   hardened `0600` owner-only local keyfile bound to host + UID).
 * - In browser preview mode, secrets stay strictly in JS runtime memory for the active
 *   session and are redacted before writing non-secret preferences to `localStorage`.
 * - JSON service exports redact both `apiKey` and credential-bearing custom headers
 *   unless explicitly requested by the user.
 */

import { translateNow, type ActiveTranslatorFn } from "@/lib/i18n/i18nEngine";
import type { AiCustomHeader, AiServiceConfig } from "@/types/ai";
import type { Options, SecretStorageStatus } from "@/types/hibi";

/** Versioned envelope prefix identifying a Windows DPAPI ciphertext blob in `Options.json`. */
export const DPAPI_SECRET_PREFIX = "dpapi:v1:";

/** Versioned envelope prefix identifying a cross-platform AES-256-GCM AEAD ciphertext blob. */
export const AEAD_SECRET_PREFIX = "enc:v1:";

const SENSITIVE_HEADER_FRAGMENTS: readonly string[] = [
  "auth",
  "api-key",
  "apikey",
  "api_key",
  "x-key",
  "key",
  "token",
  "secret",
  "pass",
  "pwd",
  "cookie",
  "cred",
  "bearer",
  "signature",
  "private",
  "session",
];

const SECRET_VALUE_PREFIXES: readonly string[] = [
  "sk-",
  "pk_",
  "rk_",
  "AIza",
  "ghp_",
  "gho_",
  "github_pat_",
  "xoxb-",
  "xoxp-",
  "hf_",
  "gsk_",
  "tvly-",
];

/** Returns `true` when `value` carries the Windows DPAPI ciphertext envelope prefix. */
export function isDpapiProtectedSecret(value: string): boolean {
  return value.trim().startsWith(DPAPI_SECRET_PREFIX);
}

/** Returns `true` when `value` carries the cross-platform AES-256-GCM ciphertext envelope prefix. */
export function isAeadProtectedSecret(value: string): boolean {
  return value.trim().startsWith(AEAD_SECRET_PREFIX);
}

/** Returns `true` when `value` carries ANY Hibi encrypted secret envelope (`dpapi:v1:` or `enc:v1:`). */
export function isProtectedSecret(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith(DPAPI_SECRET_PREFIX) || trimmed.startsWith(AEAD_SECRET_PREFIX);
}

/** Returns `true` when an HTTP custom header name typically carries credentials. */
export function isSensitiveHeaderName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return false;
  return SENSITIVE_HEADER_FRAGMENTS.some((frag) => lower.includes(frag));
}

/** Returns `true` when a header value clearly resembles an API key or auth credential. */
export function looksLikeSecretValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (isProtectedSecret(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("bearer ") ||
    lower.startsWith("basic ") ||
    lower.startsWith("token ") ||
    lower.startsWith("apikey ") ||
    lower.startsWith("api-key ")
  ) {
    return true;
  }
  return SECRET_VALUE_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/** Returns `true` when a custom HTTP header should be encrypted at rest / redacted on export. */
export function isSensitiveCustomHeader(key: string, value: string): boolean {
  return value.trim().length > 0 && (isSensitiveHeaderName(key) || looksLikeSecretValue(value));
}

/**
 * Redacts or preserves sensitive custom headers when exporting a BYOK service config.
 * Non-sensitive headers (e.g. `HTTP-Referer`, `X-Title`) are always preserved.
 */
export function sanitizeCustomHeadersForExport(
  headers: readonly AiCustomHeader[],
  includeSecrets: boolean
): AiCustomHeader[] {
  return headers.map((h) => {
    if (!includeSecrets && isSensitiveCustomHeader(h.key, h.value)) {
      return { key: h.key, value: "" };
    }
    return { key: h.key, value: h.value };
  });
}

/**
 * Merges imported custom headers with an existing service so redacted sensitive header
 * values (empty string in import) preserve the already-configured local secret value.
 */
export function mergeImportedCustomHeaders(
  importedHeaders: readonly AiCustomHeader[],
  existingHeaders: readonly AiCustomHeader[]
): AiCustomHeader[] {
  const existingByKey = new Map<string, string>();
  for (const h of existingHeaders) {
    const k = h.key.trim().toLowerCase();
    if (k && h.value) {
      existingByKey.set(k, h.value);
    }
  }
  return importedHeaders.map((h) => {
    const key = String(h.key ?? "");
    const value = String(h.value ?? "");
    if (!value.trim() && isSensitiveHeaderName(key)) {
      const preserved = existingByKey.get(key.trim().toLowerCase());
      if (preserved) {
        return { key, value: preserved };
      }
    }
    return { key, value };
  });
}

/**
 * Strips all secret fields (`Advanced.OcrApiKey`, `Proxy.Password`, `AiServices.services[*].apiKey`,
 * and credential-bearing custom header values) from an `Options` clone before writing
 * non-secret settings to browser `localStorage`.
 */
export function redactOptionsSecretsForStorage(options: Options): Options {
  const aiServices = options.AiServices;
  const services: AiServiceConfig[] = (aiServices?.services ?? []).map((svc) => ({
    ...svc,
    apiKey: "",
    customHeaders: sanitizeCustomHeadersForExport(svc.customHeaders ?? [], false),
  }));

  return {
    ...options,
    Advanced: {
      ...options.Advanced,
      OcrApiKey: "",
      LibreTranslateApiKey: "",
    },
    Proxy: {
      ...options.Proxy,
      Password: "",
    },
    AiServices: aiServices
      ? {
          ...aiServices,
          services,
        }
      : undefined,
  };
}

/**
 * Strips any stale encrypted envelopes (`dpapi:v1:...` or `enc:v1:...`) that might appear
 * in browser storage (e.g. from pasting a desktop `Options.json`) so ciphertext is never
 * sent over outbound HTTP headers or query strings.
 */
export function stripUnreadableCiphertextSecrets(options: Options): {
  options: Options;
  strippedCount: number;
} {
  let strippedCount = 0;

  const clean = (val: string): string => {
    if (isProtectedSecret(val)) {
      strippedCount += 1;
      return "";
    }
    return val;
  };

  const aiServices = options.AiServices;
  const services: AiServiceConfig[] = (aiServices?.services ?? []).map((svc) => ({
    ...svc,
    apiKey: clean(svc.apiKey ?? ""),
    customHeaders: (svc.customHeaders ?? []).map((h) => ({
      key: h.key,
      value: clean(h.value ?? ""),
    })),
  }));

  return {
    options: {
      ...options,
      Advanced: {
        ...options.Advanced,
        OcrApiKey: clean(options.Advanced?.OcrApiKey ?? ""),
        LibreTranslateApiKey: clean(options.Advanced?.LibreTranslateApiKey ?? ""),
      },
      Proxy: {
        ...options.Proxy,
        Password: clean(options.Proxy?.Password ?? ""),
      },
      AiServices: aiServices
        ? {
            ...aiServices,
            services,
          }
        : undefined,
    },
    strippedCount,
  };
}

export interface SecretInventory {
  total: number;
  ocrApiKey: boolean;
  libreTranslateApiKey: boolean;
  proxyPassword: boolean;
  aiApiKeys: number;
  sensitiveHeaders: number;
}

/** Counts populated secret fields in `options` without ever returning secret values. */
export function countSecretFieldsInOptions(options: Options): SecretInventory {
  const ocrApiKey = Boolean(options.Advanced?.OcrApiKey?.trim());
  const libreTranslateApiKey = Boolean(options.Advanced?.LibreTranslateApiKey?.trim());
  const proxyPassword = Boolean(options.Proxy?.Password?.trim());
  let aiApiKeys = 0;
  let sensitiveHeaders = 0;

  for (const svc of options.AiServices?.services ?? []) {
    if (svc.apiKey?.trim()) {
      aiApiKeys += 1;
    }
    for (const hdr of svc.customHeaders ?? []) {
      if (isSensitiveCustomHeader(hdr.key, hdr.value)) {
        sensitiveHeaders += 1;
      }
    }
  }

  return {
    total:
      (ocrApiKey ? 1 : 0) +
      (libreTranslateApiKey ? 1 : 0) +
      (proxyPassword ? 1 : 0) +
      aiApiKeys +
      sensitiveHeaders,
    ocrApiKey,
    libreTranslateApiKey,
    proxyPassword,
    aiApiKeys,
    sensitiveHeaders,
  };
}

export interface SecretStorageBackendCopy {
  shortLabel: string;
  title: string;
  description: string;
  unreadableWarning: string | null;
  protectedAtRest: boolean;
}

/**
 * Returns localized UI labels and descriptions for every supported cross-platform
 * secret protection backend (Windows DPAPI, macOS Keychain, Linux Secret Service,
 * hardened 0600 AES-256-GCM keyfile, web session-only, or unavailable).
 */
export function describeSecretStorageBackend(
  status?: SecretStorageStatus | null,
  t: ActiveTranslatorFn = translateNow
): SecretStorageBackendCopy {
  const backend = status?.backend ?? "web-session-only";
  const unreadableCount = status?.unreadableCount ?? 0;
  const unreadableWarning =
    unreadableCount > 0
      ? t(
          "ui_secret_storage.unreadable_warning",
          { count: unreadableCount },
          `${unreadableCount} credencial(is) protegida(s) em outro usuário, dispositivo ou sistema não puderam ser descriptografadas e precisam ser reinseridas.`
        )
      : null;

  switch (backend) {
    case "windows-dpapi":
      return {
        shortLabel: "DPAPI",
        title: t(
          "ui_secret_storage.windows_dpapi_title",
          undefined,
          "API keys e headers sensíveis são criptografados com Windows DPAPI em Options.json"
        ),
        description: t(
          "ui_secret_storage.windows_dpapi_desc",
          undefined,
          "Credenciais salvas em Options.json são criptografadas com Windows DPAPI (vinculadas ao seu usuário Windows)."
        ),
        unreadableWarning,
        protectedAtRest: true,
      };
    case "macos-keychain":
      return {
        shortLabel: "Keychain",
        title: t(
          "ui_secret_storage.macos_keychain_title",
          undefined,
          "API keys e headers sensíveis são criptografados com AES-256-GCM usando chave no Apple Keychain"
        ),
        description: t(
          "ui_secret_storage.macos_keychain_desc",
          undefined,
          "Credenciais salvas em Options.json são criptografadas com AES-256-GCM usando chave mestra protegida no Apple Keychain (permissões 0600)."
        ),
        unreadableWarning,
        protectedAtRest: true,
      };
    case "linux-secret-service":
      return {
        shortLabel: "Keyring",
        title: t(
          "ui_secret_storage.linux_secret_service_title",
          undefined,
          "API keys e headers sensíveis são criptografados com AES-256-GCM usando o cofre de senhas do Linux (Secret Service)"
        ),
        description: t(
          "ui_secret_storage.linux_secret_service_desc",
          undefined,
          "Credenciais salvas em Options.json são criptografadas com AES-256-GCM usando chave mestra armazenada no cofre de senhas do sistema (GNOME Keyring / KWallet, permissões 0600)."
        ),
        unreadableWarning,
        protectedAtRest: true,
      };
    case "local-keyfile-aes256gcm":
      return {
        shortLabel: "AES-256",
        title: t(
          "ui_secret_storage.local_keyfile_title",
          undefined,
          "API keys e headers sensíveis são criptografados com AES-256-GCM e chave local restrita (0600)"
        ),
        description: t(
          "ui_secret_storage.local_keyfile_desc",
          undefined,
          "Credenciais salvas em Options.json são criptografadas com AES-256-GCM usando chave local isolada (permissão 0600, vinculada ao seu usuário e máquina) — nenhum segredo fica em texto puro."
        ),
        unreadableWarning,
        protectedAtRest: true,
      };
    case "unavailable":
      return {
        shortLabel: t("ui_secret_storage.unavailable_short", undefined, "Indisponível"),
        title: t(
          "ui_secret_storage.unavailable_title",
          undefined,
          "Armazenamento criptografado indisponível — salvamento de credenciais em texto puro é bloqueado"
        ),
        description: t(
          "ui_secret_storage.unavailable_desc",
          undefined,
          "A proteção criptográfica de disco está indisponível neste ambiente. O Hibi bloqueia a gravação de credenciais em texto puro para proteger suas chaves."
        ),
        unreadableWarning,
        protectedAtRest: false,
      };
    case "web-session-only":
    default:
      return {
        shortLabel: t("ui_secret_storage.web_session_short", undefined, "Sessão"),
        title: t(
          "ui_secret_storage.web_session_title",
          undefined,
          "Na prévia web, API keys ficam apenas em memória da sessão e não são gravadas em texto puro"
        ),
        description: t(
          "ui_secret_storage.web_session_desc",
          undefined,
          "Na prévia web, senhas e chaves ficam apenas na memória da sessão e não são gravadas em texto puro no navegador."
        ),
        unreadableWarning,
        protectedAtRest: false,
      };
  }
}
