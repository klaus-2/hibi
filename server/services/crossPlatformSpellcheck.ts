import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import {
  pickBestOsLanguage,
  resolveSpellcheckRequestLanguage,
  tokenizeForSpellcheck,
  type SpellcheckMatch,
  type SpellcheckResponse,
} from "../../src/lib/spellcheck";
import {
  isSafeEnchantTag,
  normalizeHostPlatform,
  parseEnchantLsmodDicts,
  parseIspellPipeOutput,
  parseMacOsSpellcheckJson,
  type EnchantDictInfo,
  type NativeSubsystemCapability,
} from "../../src/lib/platform/crossPlatform";
import {
  discoverInstalledHunspellDictionaries,
  runSystemSpellcheck,
} from "./hunspellEngine";

const execFileAsync = promisify(execFile);

/**
 * macOS AppKit `NSSpellChecker` Swift runner.
 * Reads UTF-8 JSON command from stdin (`{ action, text, language, word }`) and writes JSON to stdout.
 */
const SWIFT_MACOS_NSSPELLCHECKER = String.raw`
import Foundation
import AppKit

struct RequestPayload: Decodable {
    let action: String
    let text: String?
    let language: String?
    let word: String?
}

let inputData = FileHandle.standardInput.readDataToEndOfFile()
guard let req = try? JSONDecoder().decode(RequestPayload.self, from: inputData) else {
    fputs("Invalid spellcheck JSON request\n", stderr)
    exit(2)
}

let checker = NSSpellChecker.shared

if req.action == "list" {
    let payload: [String: Any] = ["languages": checker.availableLanguages]
    if let data = try? JSONSerialization.data(withJSONObject: payload), let s = String(data: data, encoding: .utf8) {
        print(s)
    }
    exit(0)
}

if req.action == "learn" {
    if let w = req.word?.trimmingCharacters(in: .whitespacesAndNewlines), !w.isEmpty {
        checker.learnWord(w)
    }
    print("{\"ok\":true}")
    exit(0)
}

let text = req.text ?? ""
let nsText = text as NSString
let totalLen = nsText.length
let lang = (req.language ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
let tag = NSSpellChecker.uniqueSpellDocumentTag()
defer { checker.closeSpellDocument(withTag: tag) }

var matches: [[String: Any]] = []
var offset = 0
while offset < totalLen {
    var wordCount = 0
    let range = checker.checkSpelling(
        of: text,
        startingAt: offset,
        language: lang.isEmpty ? nil : lang,
        wrap: false,
        inSpellDocumentWithTag: tag,
        wordCount: &wordCount
    )
    if range.location == NSNotFound || range.length == 0 {
        break
    }
    let guesses = checker.guesses(
        forWordRange: range,
        in: text,
        language: lang.isEmpty ? nil : lang,
        inSpellDocumentWithTag: tag
    ) ?? []
    matches.append([
        "start": range.location,
        "end": range.location + range.length,
        "suggestions": Array(guesses.prefix(6))
    ])
    let nextOffset = range.location + range.length
    if nextOffset <= offset { break }
    offset = nextOffset
}

let out: [String: Any] = [
    "language": lang.isEmpty ? (checker.language()) : lang,
    "matches": matches
]
if let data = try? JSONSerialization.data(withJSONObject: out), let s = String(data: data, encoding: .utf8) {
    print(s)
}
`;

interface EnchantProbeState {
  available: boolean;
  version: string | null;
  dicts: EnchantDictInfo[];
  elapsedMs: number;
}

interface MacSpellProbeState {
  available: boolean;
  languages: string[];
  elapsedMs: number;
}

const PROBE_TTL_MS = 30_000;
let cachedEnchant: { data: EnchantProbeState; fetchedAt: number } | null = null;
let cachedMacSpell: { data: MacSpellProbeState; fetchedAt: number } | null = null;

function runProcessWithStdin(
  command: string,
  args: string[],
  stdinText: string,
  timeoutMs = 6000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${command} exited with code ${code}: ${stderr.trim()}`));
      }
    });

    child.stdin.write(stdinText, "utf8");
    child.stdin.end();
  });
}

async function probeLinuxEnchant(forceRefresh = false): Promise<EnchantProbeState> {
  if (!forceRefresh && cachedEnchant && Date.now() - cachedEnchant.fetchedAt < PROBE_TTL_MS) {
    return cachedEnchant.data;
  }
  const started = Date.now();
  try {
    const { stdout: verOut } = await execFileAsync("enchant-2", ["-v"], {
      timeout: 3000,
      maxBuffer: 128 * 1024,
    });
    const version = verOut.split(/\r?\n/)[0]?.trim() || "enchant-2";
    let dicts: EnchantDictInfo[] = [];
    try {
      const { stdout: listOut } = await execFileAsync("enchant-lsmod-2", ["-list-dicts"], {
        timeout: 3000,
        maxBuffer: 256 * 1024,
      });
      dicts = parseEnchantLsmodDicts(listOut);
    } catch {
      dicts = [];
    }
    const data: EnchantProbeState = {
      available: true,
      version,
      dicts,
      elapsedMs: Math.max(1, Date.now() - started),
    };
    cachedEnchant = { data, fetchedAt: Date.now() };
    return data;
  } catch {
    const data: EnchantProbeState = {
      available: false,
      version: null,
      dicts: [],
      elapsedMs: Math.max(1, Date.now() - started),
    };
    cachedEnchant = { data, fetchedAt: Date.now() };
    return data;
  }
}

async function probeMacOsSpellChecker(forceRefresh = false): Promise<MacSpellProbeState> {
  if (!forceRefresh && cachedMacSpell && Date.now() - cachedMacSpell.fetchedAt < PROBE_TTL_MS) {
    return cachedMacSpell.data;
  }
  const started = Date.now();
  try {
    const { stdout } = await runProcessWithStdin(
      "/usr/bin/swift",
      ["-e", SWIFT_MACOS_NSSPELLCHECKER],
      JSON.stringify({ action: "list" }),
      6000
    );
    const parsed: unknown = JSON.parse(stdout.trim());
    const langs =
      parsed &&
      typeof parsed === "object" &&
      Array.isArray((parsed as Record<string, unknown>).languages)
        ? ((parsed as Record<string, unknown>).languages as unknown[]).filter(
            (x): x is string => typeof x === "string" && x.trim().length > 0
          )
        : [];
    const data: MacSpellProbeState = {
      available: true,
      languages: langs,
      elapsedMs: Math.max(1, Date.now() - started),
    };
    cachedMacSpell = { data, fetchedAt: Date.now() };
    return data;
  } catch {
    const data: MacSpellProbeState = {
      available: false,
      languages: [],
      elapsedMs: Math.max(1, Date.now() - started),
    };
    cachedMacSpell = { data, fetchedAt: Date.now() };
    return data;
  }
}

function hasEnchantDirOnDisk(): boolean {
  return (
    fs.existsSync("/usr/share/enchant-2") ||
    fs.existsSync("/usr/share/enchant") ||
    fs.existsSync("/usr/share/hunspell")
  );
}

export async function probeNativeSpellcheckCapability(
  forceRefresh = false
): Promise<NativeSubsystemCapability> {
  const platform = normalizeHostPlatform(process.platform);

  if (platform === "macos") {
    const mac = await probeMacOsSpellChecker(forceRefresh);
    return {
      id: "spellcheck",
      engineId: mac.available ? "macos-ns-spellchecker" : "hunspell-offline",
      engineLabel: mac.available ? "macOS NSSpellChecker (AppKit)" : "Hunspell / Offline Lexicon",
      status: mac.available ? "available" : "fallback",
      nativeAvailable: mac.available,
      itemCount: mac.languages.length,
      languages: mac.languages.slice(0, 32),
      latencyMs: mac.elapsedMs,
      detail: mac.available
        ? `NSSpellChecker ativo · ${mac.languages.length} idioma(s) do sistema.`
        : "NSSpellChecker indisponível via CLI — usando Hunspell/dicionário offline.",
    };
  }

  if (platform === "linux") {
    const enchant = await probeLinuxEnchant(forceRefresh);
    const hunspellLangs = discoverInstalledHunspellDictionaries().map((d) => d.tag);
    if (enchant.available) {
      const tags = enchant.dicts.map((d) => d.tag.replace(/_/g, "-"));
      return {
        id: "spellcheck",
        engineId: "linux-enchant",
        engineLabel: "Linux Enchant 2 (enchant-2)",
        status: "available",
        nativeAvailable: true,
        version: enchant.version,
        itemCount: tags.length,
        languages: tags.slice(0, 32),
        latencyMs: enchant.elapsedMs,
        detail: `${enchant.version ?? "enchant-2"} · ${tags.length} dicionário(s) disponível(is)${
          hunspellLangs.length > 0 ? ` (+ ${hunspellLangs.length} Hunspell)` : ""
        }.`,
      };
    }

    const diskDetected = hasEnchantDirOnDisk();
    return {
      id: "spellcheck",
      engineId: hunspellLangs.length > 0 ? "hunspell-local" : "offline-lexicon",
      engineLabel:
        hunspellLangs.length > 0
          ? "Linux Hunspell / Offline"
          : "Lexicon Offline (Fallback Enchant)",
      status: "fallback",
      nativeAvailable: false,
      itemCount: hunspellLangs.length,
      languages: hunspellLangs.slice(0, 32),
      latencyMs: enchant.elapsedMs,
      detail: diskDetected
        ? "Diretórios /usr/share/enchant-2 detectados, mas binário enchant-2 ausente — usando motor offline."
        : "enchant-2 / hunspell não instalado — usando corretor offline integrado (PT/EN/ES/FR/DE/IT).",
      installHint: "sudo apt install enchant-2 hunspell-pt-br hunspell-en-us",
    };
  }

  if (platform === "windows") {
    const langs = discoverInstalledHunspellDictionaries().map((d) => d.tag);
    return {
      id: "spellcheck",
      engineId: "windows-ispellchecker",
      engineLabel: "Windows SpellChecker / Hunspell",
      status: "available",
      nativeAvailable: true,
      itemCount: langs.length,
      languages: langs.slice(0, 32),
      detail: "Windows ISpellCheckerFactory (Desktop) / Hunspell & Lexicon offline (Web).",
    };
  }

  return {
    id: "spellcheck",
    engineId: "offline-lexicon",
    engineLabel: "Corretor Offline Integrado",
    status: "fallback",
    nativeAvailable: false,
    detail: "Corretor ortográfico offline integrado.",
  };
}

export async function listCrossPlatformSpellcheckLanguages(): Promise<string[]> {
  const platform = normalizeHostPlatform(process.platform);
  const merged = new Set<string>(discoverInstalledHunspellDictionaries().map((d) => d.tag));

  if (platform === "macos") {
    const mac = await probeMacOsSpellChecker();
    for (const l of mac.languages) merged.add(l.replace(/_/g, "-"));
  } else if (platform === "linux") {
    const enchant = await probeLinuxEnchant();
    for (const d of enchant.dicts) merged.add(d.tag.replace(/_/g, "-"));
  }

  return Array.from(merged).sort((a, b) => a.localeCompare(b));
}

async function runLinuxEnchantSpellcheck(
  text: string,
  requestedLang: string
): Promise<SpellcheckResponse | null> {
  const enchant = await probeLinuxEnchant();
  if (!enchant.available || enchant.dicts.length === 0) return null;

  const availableTags = enchant.dicts.map((d) => d.tag);
  const resolvedLang = resolveSpellcheckRequestLanguage(text, requestedLang, {
    availableLanguages: availableTags,
  });
  const picked = pickBestOsLanguage(resolvedLang, availableTags);
  if (!picked || !isSafeEnchantTag(picked)) return null;

  const tokens = tokenizeForSpellcheck(text);
  if (tokens.length === 0) {
    return {
      matches: [],
      engine: `Linux Enchant (${picked})`,
      language: picked.replace(/_/g, "-"),
      offline: true,
      availableLanguages: availableTags.map((t) => t.replace(/_/g, "-")),
    };
  }

  const stdinPayload = `${tokens.map((t) => `^${t.word}`).join("\n")}\n`;
  const { stdout } = await runProcessWithStdin("enchant-2", ["-a", "-d", picked], stdinPayload, 6000);
  const matches = parseIspellPipeOutput(stdout, tokens, 6);
  const dictMeta = enchant.dicts.find((d) => d.tag === picked);

  return {
    matches,
    engine: `Linux Enchant (${picked}${dictMeta?.provider ? ` · ${dictMeta.provider}` : ""})`,
    language: picked.replace(/_/g, "-"),
    offline: true,
    availableLanguages: availableTags.map((t) => t.replace(/_/g, "-")),
  };
}

async function runMacOsNSSpellcheck(
  text: string,
  requestedLang: string
): Promise<SpellcheckResponse | null> {
  const mac = await probeMacOsSpellChecker();
  if (!mac.available) return null;

  const resolvedLang = resolveSpellcheckRequestLanguage(text, requestedLang, {
    availableLanguages: mac.languages,
  });
  const picked = pickBestOsLanguage(resolvedLang, mac.languages) ?? "";

  const { stdout } = await runProcessWithStdin(
    "/usr/bin/swift",
    ["-e", SWIFT_MACOS_NSSPELLCHECKER],
    JSON.stringify({ action: "check", text, language: picked }),
    8000
  );
  const matches: SpellcheckMatch[] = parseMacOsSpellcheckJson(stdout.trim(), text, 6);

  return {
    matches,
    engine: picked ? `macOS NSSpellChecker (${picked})` : "macOS NSSpellChecker",
    language: (picked || resolvedLang).replace(/_/g, "-"),
    offline: true,
    availableLanguages: mac.languages.map((l) => l.replace(/_/g, "-")),
  };
}

/**
 * Unified cross-platform native spellcheck entry point for Express `/api/spellcheck`:
 * - macOS: `NSSpellChecker` (AppKit) -> fallback to Hunspell/offline
 * - Linux: `enchant-2` -> fallback to Hunspell CLI / `.dic` / offline lexicon
 * - Windows / fallback: `runLocalHunspellSpellcheck`
 */
export async function runCrossPlatformSystemSpellcheck(
  text: string,
  langCode: string
): Promise<SpellcheckResponse> {
  const platform = normalizeHostPlatform(process.platform);

  if (platform === "macos") {
    try {
      const macRes = await runMacOsNSSpellcheck(text, langCode);
      if (macRes) return macRes;
    } catch {
      // Fall through cleanly to Hunspell / offline lexicon
    }
  } else if (platform === "linux") {
    try {
      const enchantRes = await runLinuxEnchantSpellcheck(text, langCode);
      if (enchantRes) return enchantRes;
    } catch {
      // Fall through cleanly to Hunspell / offline lexicon
    }
  }

  return runSystemSpellcheck(text, langCode);
}

/**
 * Adds a word to the native personal dictionary on macOS (`NSSpellChecker.learnWord`)
 * or Linux (`~/.config/enchant/<lang>.dic` & `~/.hunspell_default`).
 */
export async function addWordToCrossPlatformDictionary(
  word: string,
  langCode: string
): Promise<{ added: boolean; target: string }> {
  const cleanWord = word.trim();
  if (!cleanWord || cleanWord.length > 64 || /[\r\n\u0000]/.test(cleanWord)) {
    return { added: false, target: "invalid" };
  }

  const platform = normalizeHostPlatform(process.platform);
  if (platform === "macos") {
    try {
      await runProcessWithStdin(
        "/usr/bin/swift",
        ["-e", SWIFT_MACOS_NSSPELLCHECKER],
        JSON.stringify({ action: "learn", word: cleanWord }),
        4000
      );
      return { added: true, target: "macos-ns-spellchecker" };
    } catch {
      return { added: false, target: "macos-fallback" };
    }
  }

  if (platform === "linux") {
    try {
      const home = os.homedir();
      if (!home) return { added: false, target: "no-home" };

      const normalizedTag = langCode.trim().replace(/-/g, "_");
      const safeTag = isSafeEnchantTag(normalizedTag) ? normalizedTag : "en_US";
      const enchantDir = path.join(home, ".config", "enchant");
      fs.mkdirSync(enchantDir, { recursive: true });
      const enchantFile = path.join(enchantDir, `${safeTag}.dic`);
      const existing = fs.existsSync(enchantFile) ? fs.readFileSync(enchantFile, "utf8") : "";
      const existingSet = new Set(existing.split(/\r?\n/).map((l) => l.trim().toLowerCase()));
      if (!existingSet.has(cleanWord.toLowerCase())) {
        fs.appendFileSync(enchantFile, `${cleanWord}\n`, "utf8");
      }

      // Also sync with ~/.hunspell_default for seamless Hunspell interoperability
      const hunspellFile = path.join(home, ".hunspell_default");
      const hExisting = fs.existsSync(hunspellFile) ? fs.readFileSync(hunspellFile, "utf8") : "";
      const hSet = new Set(hExisting.split(/\r?\n/).map((l) => l.trim().toLowerCase()));
      if (!hSet.has(cleanWord.toLowerCase())) {
        fs.appendFileSync(hunspellFile, `${cleanWord}\n`, "utf8");
      }
      return { added: true, target: `enchant:${safeTag}` };
    } catch {
      return { added: false, target: "linux-fs-error" };
    }
  }

  return { added: true, target: "session" };
}
