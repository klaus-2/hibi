#!/usr/bin/env node
/**
 * Hibi Official Plugin Registry Validator (CI + Community Pre-PR CLI)
 *
 * Delegates all manifest validation, SSRF host checks, static security rules,
 * SHA-256 integrity checks, key-sync checks, and Ed25519 signature verification
 * to `scripts/sign-plugin-registry.mjs` as a single source of truth.
 *
 * Usage:
 *   node scripts/validate-plugin-registry.mjs
 *   node scripts/validate-plugin-registry.mjs --check-key-sync
 *   node scripts/validate-plugin-registry.mjs --require-signatures --check-key-sync
 *   node scripts/validate-plugin-registry.mjs --registry <path> --public-key <path>
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PLUGIN_CRYPTO_REL_PATH,
  DEFAULT_PUBLIC_KEY_REL_PATH,
  DEFAULT_REGISTRY_REL_PATH,
  verifyPluginRegistry,
} from "./sign-plugin-registry.mjs";

function parseArgs(argv) {
  const args = argv.slice(2);
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = args[i + 1];
        if (next && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    }
  }
  return flags;
}

export function runRegistryValidation(argv = process.argv, cwd = process.cwd()) {
  const flags = parseArgs(argv);
  const registryPath = path.resolve(
    cwd,
    typeof flags.registry === "string" ? flags.registry : DEFAULT_REGISTRY_REL_PATH
  );
  const publicKeyPath = path.resolve(
    cwd,
    typeof flags["public-key"] === "string" ? flags["public-key"] : DEFAULT_PUBLIC_KEY_REL_PATH
  );
  const requireSignatures = Boolean(flags["require-signatures"]);
  const checkKeySync = Boolean(flags["check-key-sync"]);
  const pluginCryptoPath = checkKeySync
    ? path.resolve(cwd, DEFAULT_PLUGIN_CRYPTO_REL_PATH)
    : undefined;

  return {
    requireSignatures,
    checkKeySync,
    result: verifyPluginRegistry({
      registryPath,
      publicKeyPath,
      requireSignatures,
      checkKeySync,
      pluginCryptoPath,
    }),
  };
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  const { requireSignatures, checkKeySync, result } = runRegistryValidation();
  if (!result.valid) {
    console.error("Hibi official plugin registry validation failed:");
    for (const err of result.errors) {
      console.error("  - " + err);
    }
    process.exit(1);
  }

  console.log(
    `Registry valid: ${result.pluginCount} plugin(s) verified successfully (${
      requireSignatures ? "Ed25519 signatures required" : "community PR mode"
    }${checkKeySync ? ", public key sync verified" : ""}).`
  );
}
