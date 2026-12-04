import {
  resilientFetch,
  type FetchLike,
} from "../../src/lib/resilience/retryPolicy";
import type { ResiliencePolicyConfig } from "../../src/lib/resilience/resilienceConfig";

const DEEPL_JSONRPC_ENDPOINT = "https://www2.deepl.com/jsonrpc?client=chrome-extension,1.28.0";

const DEEPL_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "application/json; charset=utf-8",
  Accept: "*/*",
  "Accept-Language": "en-US,en;q=0.9",
  Origin: "chrome-extension://cofdbpoegempjloogbagkncekinflcnj",
  Referer: "https://www.deepl.com/",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

const SUPPORTED_DEEPL_TARGETS = new Set<string>([
  "AR",
  "BG",
  "CS",
  "DA",
  "DE",
  "EL",
  "EN",
  "EN-GB",
  "EN-US",
  "ES",
  "ET",
  "FI",
  "FR",
  "HU",
  "ID",
  "IT",
  "JA",
  "KO",
  "LT",
  "LV",
  "NB",
  "NL",
  "PL",
  "PT",
  "PT-BR",
  "PT-PT",
  "RO",
  "RU",
  "SK",
  "SL",
  "SV",
  "TR",
  "UK",
  "ZH",
]);

export interface DeepLOneshotRequest {
  text: string;
  sourceLang?: string | null;
  targetLang: string;
  regionalVariant?: string;
  resilience?: Partial<ResiliencePolicyConfig>;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  now?: () => number;
  randomId?: () => number;
}

export interface DeepLOneshotResult {
  translation: string;
  detectedSourceLang: string;
  targetLang: string;
  alternatives: string[];
  methodUsed: "LMT_handle_texts" | "LMT_handle_jobs";
  elapsedMs: number;
  attempts: number;
}

/**
 * Normalizes a Hibi / BCP-47 language code to DeepL Free's expected language code
 * (preserving regional variants like `PT-BR` / `EN-US` for target languages).
 */
export function normalizeDeepLLanguageCode(
  rawCode: string | null | undefined,
  role: "source" | "target"
): string {
  const cleaned = (rawCode ?? "").trim().replace(/_/g, "-");
  if (!cleaned || cleaned.toLowerCase() === "auto") {
    return role === "source" ? "auto" : "EN";
  }

  const upper = cleaned.toUpperCase();
  if (upper === "ZH-CN" || upper === "ZH-HANS" || upper === "ZH-TW" || upper === "ZH-HANT" || upper === "CHS" || upper === "CHT") {
    return "ZH";
  }
  if (upper === "NO") return "NB";

  if (role === "source") {
    const base = upper.split("-")[0];
    return SUPPORTED_DEEPL_TARGETS.has(base) ? base : "auto";
  }

  if (upper === "PT") return "PT-BR";
  if (SUPPORTED_DEEPL_TARGETS.has(upper)) return upper;

  const base = upper.split("-")[0];
  if (base === "PT") return "PT-BR";
  if (SUPPORTED_DEEPL_TARGETS.has(base)) return base;
  return "EN";
}

/**
 * Computes DeepL's required `i`-weighted timestamp:
 * counts every lowercase `'i'` across all texts (`iCount = 1 + count`),
 * then rounds `nowMs` up to the next multiple of `iCount` (`now - (now % iCount) + iCount`).
 */
export function computeDeepLTimestamp(texts: readonly string[], nowMs: number = Date.now()): number {
  let iCount = 1;
  for (const text of texts) {
    for (let idx = 0; idx < text.length; idx++) {
      if (text.charCodeAt(idx) === 105) {
        // 'i'
        iCount += 1;
      }
    }
  }
  const safeNow = Math.max(1, Math.trunc(nowMs));
  return safeNow - (safeNow % iCount) + iCount;
}

export function generateDeepLRpcId(randomFn: () => number = Math.random): number {
  const r = Math.max(0, Math.min(0.999999, randomFn()));
  return 1_000_000 + Math.floor(r * 89_000_000);
}

/**
 * Applies DeepL's authentic JSON-RPC `"method"` colon-spacing rule:
 * when `(id + 5) % 29 === 0 || (id + 3) % 13 === 0`, uses `"method" : "`,
 * otherwise `"method": "`.
 */
export function serializeDeepLRpcBody(payload: Record<string, unknown>, id: number): string {
  const raw = JSON.stringify(payload);
  const useWideSpacing = (id + 5) % 29 === 0 || (id + 3) % 13 === 0;
  return raw.replace('"method":"', useWideSpacing ? '"method" : "' : '"method": "');
}

export function buildDeepLOneshotPayload(params: {
  text: string;
  sourceLang: string;
  targetLang: string;
  id: number;
  nowMs: number;
}): { body: string; targetBase: string; regionalVariant: string | null } {
  const sourceBase = normalizeDeepLLanguageCode(params.sourceLang, "source");
  const normalizedTarget = normalizeDeepLLanguageCode(params.targetLang, "target");
  const hasRegion = normalizedTarget.includes("-");
  const targetBase = hasRegion ? normalizedTarget.split("-")[0] : normalizedTarget;
  const regionalVariant = hasRegion ? normalizedTarget : null;

  const lines = params.text.replace(/\r\n/g, "\n").split("\n");
  const texts = lines.map((line) => ({
    text: line,
    requestAlternatives: 3,
  }));

  const timestamp = computeDeepLTimestamp(lines, params.nowMs);
  const commonJobParams: Record<string, unknown> = {
    mode: "translate",
    browserType: 1,
    textType: "plaintext",
  };
  if (regionalVariant) {
    commonJobParams.regionalVariant = regionalVariant;
  }

  const rpcPayload: Record<string, unknown> = {
    jsonrpc: "2.0",
    method: "LMT_handle_texts",
    id: params.id,
    params: {
      splitting: "newlines",
      lang: {
        source_lang_user_selected: sourceBase,
        target_lang: targetBase,
      },
      texts,
      commonJobParams,
      timestamp,
    },
  };

  return {
    body: serializeDeepLRpcBody(rpcPayload, params.id),
    targetBase,
    regionalVariant,
  };
}

export function parseDeepLOneshotResponse(rawJson: unknown): {
  translation: string;
  detectedSourceLang: string;
  alternatives: string[];
  errorMessage: string | null;
} {
  if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) {
    return {
      translation: "",
      detectedSourceLang: "",
      alternatives: [],
      errorMessage: "Invalid JSON response from DeepL.",
    };
  }
  const root = rawJson as Record<string, unknown>;
  if (root.error && typeof root.error === "object") {
    const errRec = root.error as Record<string, unknown>;
    const msg =
      typeof errRec.message === "string" && errRec.message.trim()
        ? errRec.message.trim()
        : `DeepL JSON-RPC error ${String(errRec.code ?? "")}`.trim();
    return {
      translation: "",
      detectedSourceLang: "",
      alternatives: [],
      errorMessage: msg,
    };
  }

  const result = root.result;
  if (!result || typeof result !== "object") {
    return {
      translation: "",
      detectedSourceLang: "",
      alternatives: [],
      errorMessage: "DeepL did not return a result field.",
    };
  }
  const resRec = result as Record<string, unknown>;
  const detectedSourceLang =
    typeof resRec.lang === "string"
      ? resRec.lang
      : typeof resRec.source_lang === "string"
        ? resRec.source_lang
        : "";

  // Format A: LMT_handle_texts -> result.texts[{ text, alternatives: [{ text }] }]
  if (Array.isArray(resRec.texts)) {
    const outLines: string[] = [];
    const altSet = new Set<string>();
    for (const entry of resRec.texts) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      const t = typeof e.text === "string" ? e.text : "";
      outLines.push(t);
      if (Array.isArray(e.alternatives)) {
        for (const alt of e.alternatives) {
          if (alt && typeof alt === "object" && typeof (alt as Record<string, unknown>).text === "string") {
            const altText = ((alt as Record<string, unknown>).text as string).trim();
            if (altText && altText !== t.trim()) altSet.add(altText);
          }
        }
      }
    }
    return {
      translation: outLines.join("\n"),
      detectedSourceLang,
      alternatives: Array.from(altSet).slice(0, 6),
      errorMessage: null,
    };
  }

  // Format B: LMT_handle_jobs -> result.translations[{ beams: [{ sentences: [{ text }] | postprocessed_sentence }] }]
  if (Array.isArray(resRec.translations)) {
    const parts: string[] = [];
    for (const tr of resRec.translations) {
      if (!tr || typeof tr !== "object") continue;
      const beams = (tr as Record<string, unknown>).beams;
      if (!Array.isArray(beams) || beams.length === 0) continue;
      const firstBeam = beams[0];
      if (!firstBeam || typeof firstBeam !== "object") continue;
      const fb = firstBeam as Record<string, unknown>;
      if (typeof fb.postprocessed_sentence === "string") {
        parts.push(fb.postprocessed_sentence);
      } else if (Array.isArray(fb.sentences)) {
        const sJoined = fb.sentences
          .map((s) =>
            s && typeof s === "object" && typeof (s as Record<string, unknown>).text === "string"
              ? ((s as Record<string, unknown>).text as string)
              : ""
          )
          .join("");
        parts.push(sJoined);
      }
    }
    return {
      translation: parts.join("\n"),
      detectedSourceLang,
      alternatives: [],
      errorMessage: null,
    };
  }

  return {
    translation: "",
    detectedSourceLang,
    alternatives: [],
    errorMessage: "Unexpected DeepL response format.",
  };
}

/**
 * Executes a single-shot DeepL Free translation (`LMT_handle_texts`) paced via
 * `RequestPacer("deepl")` and retried with RFC 9110 `Retry-After` backoff.
 */
export async function translateWithDeepLFreeOneshot(
  req: DeepLOneshotRequest
): Promise<DeepLOneshotResult> {
  const text = (req.text ?? "").trim();
  if (!text) {
    throw new Error("Empty text for DeepL translation.");
  }
  const now = req.now ?? (() => Date.now());
  const started = now();
  const id = req.randomId ? req.randomId() : generateDeepLRpcId();

  const built = buildDeepLOneshotPayload({
    text,
    sourceLang: req.sourceLang ?? "auto",
    targetLang: req.targetLang,
    id,
    nowMs: now(),
  });

  const fetched = await resilientFetch(
    DEEPL_JSONRPC_ENDPOINT,
    {
      method: "POST",
      headers: { ...DEEPL_HEADERS },
      body: built.body,
    },
    {
      fetchImpl: req.fetchImpl,
      signal: req.signal,
      now,
      policy: {
        timeoutMs: 12_000,
        maxRetries: 2,
        baseBackoffMs: 600,
        maxBackoffMs: 8_000,
        ...(req.resilience ?? {}),
      },
      circuitKey: "native:31",
      pacerKey: "deepl",
    }
  );

  const rawText = await fetched.response.text();
  if (!fetched.response.ok) {
    if (fetched.response.status === 429) {
      throw new Error(
        "DeepL Free reached the temporary request rate limit (HTTP 429). Please wait a moment and try again."
      );
    }
    throw new Error(`DeepL Free returned HTTP ${fetched.response.status}.`);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new Error("DeepL Free returned a non-JSON response.");
  }

  const parsed = parseDeepLOneshotResponse(parsedJson);
  if (parsed.errorMessage) {
    throw new Error(`DeepL Free: ${parsed.errorMessage}`);
  }
  if (!parsed.translation.trim()) {
    throw new Error("DeepL Free returned an empty translation.");
  }

  return {
    translation: parsed.translation,
    detectedSourceLang: parsed.detectedSourceLang || normalizeDeepLLanguageCode(req.sourceLang, "source"),
    targetLang: built.regionalVariant ?? built.targetBase,
    alternatives: parsed.alternatives,
    methodUsed: "LMT_handle_texts",
    elapsedMs: Math.max(1, now() - started),
    attempts: fetched.attempts,
  };
}
