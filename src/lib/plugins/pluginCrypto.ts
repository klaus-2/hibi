import { translateNow } from "@/lib/i18n/i18nEngine";
import {
  ALL_PLUGIN_PERMISSIONS,
  HIBI_HOST_APP_VERSION,
  HIBI_PLUGIN_API_VERSION,
  HIBI_PLUGIN_MANIFEST_SCHEMA,
  PLUGIN_MAX_BUNDLE_BYTES,
  type CompatibilityReport,
  type PluginCategory,
  type PluginManifest,
  type PluginPermission,
  type SignatureVerificationReport,
  type StaticAuditFinding,
  type StaticAuditReport,
} from "./pluginTypes";

/**
 * Pinned Hibi Official Registry Ed25519 Public Key (SPKI DER, Base64).
 * Private signing keys NEVER exist in application source code; community PRs
 * are audited and signed exclusively during the official release workflow.
 */
export const OFFICIAL_REGISTRY_KEY_ID = "hibi-official-ed25519-2026" as const;
export const OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64 =
  "MCowBQYDK2VwAyEAiZvcwp5RstdLa+S1J8GER/YF0kFlhJ/GkNQQaaJDIwE=";

const VALID_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9.-]{2,63}$/;
const VALID_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;
const VALID_CATEGORIES = new Set<PluginCategory>([
  "translation",
  "productivity",
  "formatting",
  "language",
  "developer",
  "accessibility",
]);
const VALID_PERMISSION_SET = new Set<string>(ALL_PLUGIN_PERMISSIONS);

/* -------------------------------------------------------------------------- */
/*  1. Pure SemVer Compatibility Engine                                       */
/* -------------------------------------------------------------------------- */

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

export function parseSemver(raw: string): ParsedSemver | null {
  const m = VALID_SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
  };
}

export function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function satisfiesSingleClause(version: ParsedSemver, clause: string): boolean {
  const c = clause.trim();
  if (!c || c === "*") return true;

  if (c.startsWith("^")) {
    const base = parseSemver(c.slice(1));
    if (!base) return false;
    if (compareSemver(version, base) < 0) return false;
    if (base.major > 0) return version.major === base.major;
    if (base.minor > 0) return version.major === 0 && version.minor === base.minor;
    return version.major === 0 && version.minor === 0 && version.patch === base.patch;
  }

  if (c.startsWith("~")) {
    const base = parseSemver(c.slice(1));
    if (!base) return false;
    return (
      compareSemver(version, base) >= 0 &&
      version.major === base.major &&
      version.minor === base.minor
    );
  }

  const opMatch = /^(>=|<=|>|<|=)\s*(.+)$/.exec(c);
  if (opMatch) {
    const op = opMatch[1];
    const target = parseSemver(opMatch[2]);
    if (!target) return false;
    const cmp = compareSemver(version, target);
    if (op === ">=") return cmp >= 0;
    if (op === "<=") return cmp <= 0;
    if (op === ">") return cmp > 0;
    if (op === "<") return cmp < 0;
    return cmp === 0;
  }

  const exact = parseSemver(c);
  if (!exact) return false;
  return compareSemver(version, exact) === 0;
}

/**
 * Evaluates SemVer constraint expressions such as `^1.0.0`, `>=1.0.0 <2.0.0`,
 * or `~1.2.0` (supports space-separated AND clauses and `||` OR groups).
 */
export function satisfiesSemverRange(versionStr: string, rangeExpr: string): boolean {
  const ver = parseSemver(versionStr);
  if (!ver) return false;
  const trimmed = rangeExpr.trim();
  if (!trimmed) return false;

  const orGroups = trimmed.split("||").map((g) => g.trim()).filter(Boolean);
  if (orGroups.length === 0) return false;

  return orGroups.some((group) => {
    const andClauses = group.split(/\s+/).filter(Boolean);
    return andClauses.length > 0 && andClauses.every((cl) => satisfiesSingleClause(ver, cl));
  });
}

export function checkPluginCompatibility(
  manifest: Pick<PluginManifest, "apiVersion" | "engines">,
  hostAppVersion: string = HIBI_HOST_APP_VERSION,
  hostApiVersion: string = HIBI_PLUGIN_API_VERSION
): CompatibilityReport {
  const reasons: string[] = [];
  const requiredAppRange = manifest.engines?.hibi?.trim() || "";
  const requiredApiRange = manifest.apiVersion?.trim() || "";

  const undefinedRange = translateNow("ui_errors.plugin_undefined_range", undefined, "indefinida");

  if (!requiredApiRange || !satisfiesSemverRange(hostApiVersion, requiredApiRange)) {
    reasons.push(
      translateNow(
        "ui_errors.plugin_compat_api",
        { range: requiredApiRange || undefinedRange, version: hostApiVersion },
        'API incompatível: o plugin exige API "{range}", mas este Hibi oferece API v{version}.'
      )
    );
  }

  if (!requiredAppRange || !satisfiesSemverRange(hostAppVersion, requiredAppRange)) {
    reasons.push(
      translateNow(
        "ui_errors.plugin_compat_app",
        { range: requiredAppRange || undefinedRange, version: hostAppVersion },
        'Versão do Hibi incompatível: o plugin exige Hibi "{range}", mas a versão instalada é v{version}.'
      )
    );
  }

  return {
    compatible: reasons.length === 0,
    appVersion: hostAppVersion,
    apiVersion: hostApiVersion,
    requiredAppRange,
    requiredApiRange,
    reasons,
  };
}

/* -------------------------------------------------------------------------- */
/*  2. Cryptographic Integrity (SHA-256) & Ed25519 Signature Verification     */
/* -------------------------------------------------------------------------- */

function getSubtleCrypto(): SubtleCrypto {
  if (typeof globalThis.crypto?.subtle === "undefined") {
    throw new Error(
      translateNow(
        "ui_errors.plugin_crypto_unavailable",
        undefined,
        "Web Crypto API (crypto.subtle) indisponível neste runtime."
      )
    );
  }
  return globalThis.crypto.subtle;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(clean, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function computeSha256Hex(text: string): Promise<string> {
  const subtle = getSubtleCrypto();
  const data = new TextEncoder().encode(text);
  const digest = await subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

export async function computeIntegrityDigest(code: string): Promise<string> {
  return `sha256-${await computeSha256Hex(code)}`;
}

/**
 * Deterministic canonical signing payload bound to plugin identity, version,
 * API version, permissions, allowed hosts, and code SHA-256 integrity hash.
 * Changing ANY field invalidates the Ed25519 signature immediately.
 */
export function buildCanonicalSignaturePayload(manifest: PluginManifest): string {
  const sortedPerms = [...manifest.permissions].sort().join(",");
  const sortedHosts = [...(manifest.allowedHosts ?? [])]
    .map((h) => h.trim().toLowerCase())
    .sort()
    .join(",");
  return [
    "HIBI-PLUGIN-SIG-V1",
    `id=${manifest.id}`,
    `version=${manifest.version}`,
    `api=${manifest.apiVersion}`,
    `hibi=${manifest.engines.hibi}`,
    `integrity=${manifest.integrity}`,
    `permissions=${sortedPerms}`,
    `hosts=${sortedHosts}`,
  ].join("\n");
}

/**
 * Verifies a real Ed25519 signature over `payloadText` against an SPKI public key.
 * Works identically in modern browsers (Chromium/Firefox/Safari/Tauri WebView2) and Node 20+.
 */
export async function verifyEd25519Signature(
  payloadText: string,
  signatureBase64: string,
  publicKeySpkiBase64: string = OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64
): Promise<boolean> {
  if (!signatureBase64 || !publicKeySpkiBase64) return false;
  try {
    const subtle = getSubtleCrypto();
    const keyBytes = base64ToUint8Array(publicKeySpkiBase64);
    const sigBytes = base64ToUint8Array(signatureBase64);
    if (sigBytes.byteLength !== 64) return false;

    const keyCopy = new Uint8Array(keyBytes.byteLength);
    keyCopy.set(keyBytes);
    const sigCopy = new Uint8Array(sigBytes.byteLength);
    sigCopy.set(sigBytes);

    const publicKey = await subtle.importKey(
      "spki",
      keyCopy,
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const messageBytes = new TextEncoder().encode(payloadText);
    return await subtle.verify({ name: "Ed25519" }, publicKey, sigCopy, messageBytes);
  } catch {
    return false;
  }
}

export async function verifyPluginPackage(
  manifest: PluginManifest,
  code: string,
  pinnedPublicKeySpkiB64: string = OFFICIAL_REGISTRY_PUBLIC_KEY_SPKI_B64
): Promise<SignatureVerificationReport> {
  const computedSha256 = await computeSha256Hex(code);
  const expectedIntegrity = `sha256-${computedSha256}`;
  const declared = (manifest.integrity || "").trim().toLowerCase();
  const declaredSha256 = declared.startsWith("sha256-") ? declared.slice(7) : declared;
  const integrityValid = declared === expectedIntegrity;

  const signaturePresent = Boolean(manifest.signature && manifest.signature.trim().length > 0);
  let signatureValid = false;
  if (integrityValid && signaturePresent && manifest.signature) {
    const canonical = buildCanonicalSignaturePayload(manifest);
    signatureValid = await verifyEd25519Signature(
      canonical,
      manifest.signature.trim(),
      pinnedPublicKeySpkiB64
    );
  }

  const trustTier = integrityValid && signatureValid ? "verified" : "sideloaded";

  let summary = "";
  if (trustTier === "verified") {
    summary = translateNow(
      "ui_errors.plugin_verify_ok",
      undefined,
      "Assinatura Ed25519 oficial e integridade SHA-256 confirmadas."
    );
  } else if (!integrityValid) {
    summary = translateNow(
      "ui_errors.plugin_verify_hash_mismatch",
      undefined,
      "Hash SHA-256 não corresponde ao código do bundle (conteúdo alterado)."
    );
  } else if (signaturePresent) {
    summary = translateNow(
      "ui_errors.plugin_verify_sig_invalid",
      undefined,
      "Assinatura criptográfica inválida ou não reconhecida pela chave oficial do Hibi."
    );
  } else {
    summary = translateNow(
      "ui_errors.plugin_verify_unsigned",
      undefined,
      "Plugin sem assinatura oficial — tratado como instalação lado a lado (sideload)."
    );
  }

  return {
    integrityValid,
    computedSha256,
    declaredSha256,
    signaturePresent,
    signatureValid,
    keyId: manifest.signatureKeyId ?? null,
    trustTier,
    summary,
  };
}

/* -------------------------------------------------------------------------- */
/*  3. Strict Manifest Validation, SSRF Host Guard & Static Security Audit    */
/* -------------------------------------------------------------------------- */

const PRIVATE_IP_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[::1\]|::1|172\.(1[6-9]|2\d|3[0-1])\.)/i;

export function isValidAllowedHost(host: string): boolean {
  const clean = host.trim().toLowerCase();
  if (!clean || clean.includes("*") || clean.includes("/") || clean.includes(":")) return false;
  if (PRIVATE_IP_RE.test(clean)) return false;
  if (clean.endsWith(".local") || clean.endsWith(".internal")) return false;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(
    clean
  );
}

/**
 * Enforces HTTPS-only outbound plugin fetches restricted strictly to
 * manifest-declared hostnames with zero loopback/private-network access.
 */
export function validatePluginFetchUrl(
  rawUrl: string,
  allowedHosts: readonly string[]
): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      reason: translateNow(
        "ui_errors.plugin_url_invalid",
        undefined,
        "URL inválida fornecida pelo plugin."
      ),
    };
  }
  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: translateNow(
        "ui_errors.plugin_url_https_only",
        undefined,
        "Apenas requisições HTTPS são permitidas para plugins."
      ),
    };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (PRIVATE_IP_RE.test(hostname) || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    return {
      ok: false,
      reason: translateNow(
        "ui_errors.plugin_url_private_blocked",
        undefined,
        "Acesso a endereços locais ou redes privadas é bloqueado."
      ),
    };
  }
  const normalizedAllowed = new Set(
    allowedHosts.map((h) => h.trim().toLowerCase()).filter(isValidAllowedHost)
  );
  if (!normalizedAllowed.has(hostname)) {
    return {
      ok: false,
      reason: translateNow(
        "ui_errors.plugin_url_host_not_allowed",
        { host: hostname },
        'Domínio "{host}" não está autorizado em allowedHosts do manifesto.'
      ),
    };
  }
  return { ok: true, url: parsed };
}

export function validateSafeExternalUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return true;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function validatePluginManifest(
  raw: unknown
): { ok: true; manifest: PluginManifest } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object") {
    return {
      ok: false,
      errors: [
        translateNow(
          "ui_errors.plugin_manifest_not_object",
          undefined,
          "Manifesto precisa ser um objeto JSON válido."
        ),
      ],
    };
  }
  const m = raw as Record<string, unknown>;

  if (m.manifestVersion !== HIBI_PLUGIN_MANIFEST_SCHEMA) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_version",
        { schema: HIBI_PLUGIN_MANIFEST_SCHEMA },
        'manifestVersion deve ser "{schema}".'
      )
    );
  }
  if (typeof m.id !== "string" || !VALID_PLUGIN_ID_RE.test(m.id)) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_id",
        undefined,
        'id inválido: use 3–64 caracteres minúsculos, números, pontos ou hífens (ex: "autor.meu-plugin").'
      )
    );
  }
  if (typeof m.name !== "string" || m.name.trim().length < 2 || m.name.trim().length > 64) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_name",
        undefined,
        "name deve ter entre 2 e 64 caracteres."
      )
    );
  }
  if (typeof m.version !== "string" || !parseSemver(m.version)) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_semver",
        undefined,
        'version deve seguir SemVer estrito (ex: "1.0.0").'
      )
    );
  }
  if (typeof m.apiVersion !== "string" || !m.apiVersion.trim()) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_api_version",
        undefined,
        'apiVersion é obrigatório (ex: "^1.0.0").'
      )
    );
  }

  const engines = m.engines as Record<string, unknown> | undefined;
  if (!engines || typeof engines.hibi !== "string" || !engines.hibi.trim()) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_engines_hibi",
        undefined,
        'engines.hibi é obrigatório (ex: ">=1.0.0 <2.0.0").'
      )
    );
  }

  if (
    typeof m.description !== "string" ||
    m.description.trim().length < 8 ||
    m.description.trim().length > 280
  ) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_description",
        undefined,
        "description deve ter entre 8 e 280 caracteres."
      )
    );
  }

  const author = m.author as Record<string, unknown> | undefined;
  if (!author || typeof author.name !== "string" || author.name.trim().length < 2) {
    errors.push(
      translateNow("ui_errors.plugin_manifest_author_name", undefined, "author.name é obrigatório.")
    );
  }
  if (author && typeof author.url === "string" && !validateSafeExternalUrl(author.url)) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_author_url",
        undefined,
        "author.url deve usar protocolo https://."
      )
    );
  }

  if (typeof m.license !== "string" || m.license.trim().length < 2) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_license",
        undefined,
        'license é obrigatório (ex: "MIT" ou "Apache-2.0").'
      )
    );
  }

  if (typeof m.category !== "string" || !VALID_CATEGORIES.has(m.category as PluginCategory)) {
    errors.push(
      translateNow("ui_errors.plugin_manifest_category", undefined, "category inválida.")
    );
  }

  if (!Array.isArray(m.permissions)) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_permissions_array",
        undefined,
        "permissions deve ser um array de permissões."
      )
    );
  } else {
    for (const perm of m.permissions) {
      if (typeof perm !== "string" || !VALID_PERMISSION_SET.has(perm)) {
        errors.push(
          translateNow(
            "ui_errors.plugin_manifest_permission_unknown",
            { permission: String(perm) },
            'Permissão desconhecida: "{permission}".'
          )
        );
      }
    }
  }

  const perms = Array.isArray(m.permissions) ? (m.permissions as PluginPermission[]) : [];
  if (perms.includes("network.fetch")) {
    if (!Array.isArray(m.allowedHosts) || m.allowedHosts.length === 0) {
      errors.push(
        translateNow(
          "ui_errors.plugin_manifest_allowed_hosts_required",
          undefined,
          'Quando "network.fetch" é solicitado, allowedHosts deve listar ao menos 1 domínio HTTPS.'
        )
      );
    } else {
      for (const h of m.allowedHosts) {
        if (typeof h !== "string" || !isValidAllowedHost(h)) {
          errors.push(
            translateNow(
              "ui_errors.plugin_manifest_allowed_host_invalid",
              { host: String(h) },
              'Host inválido ou inseguro em allowedHosts: "{host}".'
            )
          );
        }
      }
    }
  }

  if (typeof m.integrity !== "string" || !/^sha256-[a-f0-9]{64}$/i.test(m.integrity.trim())) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_integrity",
        undefined,
        'integrity deve estar no formato "sha256-<64 caracteres hex>".'
      )
    );
  }

  if (typeof m.repository === "string" && !validateSafeExternalUrl(m.repository)) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_repository_url",
        undefined,
        "repository deve usar protocolo https://."
      )
    );
  }
  if (typeof m.homepage === "string" && !validateSafeExternalUrl(m.homepage)) {
    errors.push(
      translateNow(
        "ui_errors.plugin_manifest_homepage_url",
        undefined,
        "homepage deve usar protocolo https://."
      )
    );
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const cleanManifest: PluginManifest = {
    manifestVersion: HIBI_PLUGIN_MANIFEST_SCHEMA,
    id: String(m.id).trim(),
    name: String(m.name).trim(),
    version: String(m.version).trim(),
    apiVersion: String(m.apiVersion).trim(),
    engines: { hibi: String(engines?.hibi ?? "").trim() },
    description: String(m.description).trim(),
    author: {
      name: String(author?.name ?? "").trim(),
      github: typeof author?.github === "string" ? author.github.trim() : undefined,
      url: typeof author?.url === "string" ? author.url.trim() : undefined,
    },
    license: String(m.license).trim(),
    category: m.category as PluginCategory,
    tags: Array.isArray(m.tags)
      ? m.tags
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .slice(0, 8)
      : [],
    permissions: Array.from(new Set(perms)),
    allowedHosts: Array.isArray(m.allowedHosts)
      ? m.allowedHosts.filter((h): h is string => typeof h === "string" && isValidAllowedHost(h))
      : undefined,
    contributes:
      m.contributes && typeof m.contributes === "object"
        ? (m.contributes as PluginManifest["contributes"])
        : undefined,
    integrity: String(m.integrity).trim().toLowerCase(),
    signature: typeof m.signature === "string" ? m.signature.trim() : undefined,
    signatureKeyId: typeof m.signatureKeyId === "string" ? m.signatureKeyId.trim() : undefined,
    repository: typeof m.repository === "string" ? m.repository.trim() : undefined,
    homepage: typeof m.homepage === "string" ? m.homepage.trim() : undefined,
  };

  return { ok: true, manifest: cleanManifest };
}

interface StaticAuditRule {
  severity: "block" | "warn";
  code: string;
  pattern: RegExp;
  getMessage: () => string;
}

const STATIC_AUDIT_RULES: readonly StaticAuditRule[] = [
  {
    severity: "block",
    code: "NO_DYNAMIC_EVAL",
    pattern: /\beval\s*\(/,
    getMessage: () =>
      translateNow(
        "ui_errors.plugin_audit_eval",
        undefined,
        "Uso de eval() é bloqueado para preservar isolamento do sandbox."
      ),
  },
  {
    severity: "block",
    code: "NO_FUNCTION_CONSTRUCTOR",
    pattern: /\bnew\s+Function\s*\(|\bconstructor\s*\.\s*constructor\b/,
    getMessage: () =>
      translateNow(
        "ui_errors.plugin_audit_function",
        undefined,
        "Construção dinâmica de funções (new Function / constructor) é bloqueada."
      ),
  },
  {
    severity: "block",
    code: "NO_IMPORT_SCRIPTS",
    pattern: /\bimportScripts\s*\(/,
    getMessage: () =>
      translateNow(
        "ui_errors.plugin_audit_import_scripts",
        undefined,
        "Carregamento remoto de scripts via importScripts() é proibido."
      ),
  },
  {
    severity: "block",
    code: "NO_PROTO_POLLUTION",
    pattern: /__proto__|Object\s*\.\s*setPrototypeOf/,
    getMessage: () =>
      translateNow(
        "ui_errors.plugin_audit_proto",
        undefined,
        "Manipulação de protótipo (__proto__ / setPrototypeOf) é bloqueada."
      ),
  },
  {
    severity: "block",
    code: "NO_DOM_OR_STORAGE_ACCESS",
    pattern: /\b(?:document\.cookie|localStorage|sessionStorage|indexedDB)\b/,
    getMessage: () =>
      translateNow(
        "ui_errors.plugin_audit_dom_storage",
        undefined,
        "Acesso direto a cookies ou storages do host é proibido; use hibi.storage."
      ),
  },
  {
    severity: "warn",
    code: "RAW_FETCH_CALL",
    pattern: /\bfetch\s*\(/,
    getMessage: () =>
      translateNow(
        "ui_errors.plugin_audit_raw_fetch",
        undefined,
        "Chamada direta a fetch() será bloqueada no sandbox; use hibi.net.fetchJson()."
      ),
  },
  {
    severity: "warn",
    code: "WEBSOCKET_REFERENCE",
    pattern: /\b(?:WebSocket|EventSource)\b/,
    getMessage: () =>
      translateNow(
        "ui_errors.plugin_audit_websocket",
        undefined,
        "Sockets persistentes são desativados dentro do sandbox isolado."
      ),
  },
];

export function auditPluginSource(code: string): StaticAuditReport {
  const findings: StaticAuditFinding[] = [];
  const byteSize = new TextEncoder().encode(code).byteLength;

  if (byteSize === 0) {
    findings.push({
      severity: "block",
      code: "EMPTY_SOURCE",
      message: translateNow(
        "ui_errors.plugin_audit_empty_source",
        undefined,
        "O código do plugin está vazio."
      ),
    });
  } else if (byteSize > PLUGIN_MAX_BUNDLE_BYTES) {
    findings.push({
      severity: "block",
      code: "BUNDLE_TOO_LARGE",
      message: translateNow(
        "ui_errors.plugin_audit_bundle_too_large",
        { limitKb: Math.round(PLUGIN_MAX_BUNDLE_BYTES / 1024) },
        "Bundle excede o limite de segurança de {limitKb} KB."
      ),
    });
  }

  for (const rule of STATIC_AUDIT_RULES) {
    if (rule.pattern.test(code)) {
      findings.push({
        severity: rule.severity,
        code: rule.code,
        message: rule.getMessage(),
      });
    }
  }

  return {
    safeToRun: !findings.some((f) => f.severity === "block"),
    findings,
  };
}
