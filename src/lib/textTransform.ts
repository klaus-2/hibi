import type { AiApiFormat, AiServiceConfig } from "@/types/ai";

export type TransformMode = "summarize" | "rewrite";

export type SummaryLength = "short" | "medium" | "long";

export type RewriteStyle =
  | "formal"
  | "casual"
  | "concise"
  | "detailed"
  | "simplified"
  | "grammar"
  | "technical";

export type TransformTarget = "translation" | "source";

export interface TransformRequest {
  text: string;
  mode: TransformMode;
  summaryLength?: SummaryLength;
  rewriteStyle?: RewriteStyle;
  languageName?: string;
}

export interface TransformMetrics {
  inputWords: number;
  outputWords: number;
  inputChars: number;
  outputChars: number;
  deltaPercent: number;
  readingTimeSeconds: number;
}

export interface TransformResult {
  output: string;
  engineLabel: string;
  isAi: boolean;
  fromCache: boolean;
  latencyMs: number;
  metrics: TransformMetrics;
}

export interface SummaryLengthMeta {
  id: SummaryLength;
  label: string;
  hint: string;
  ratio: number;
}

export interface RewriteStyleMeta {
  id: RewriteStyle;
  label: string;
  hint: string;
}

export const SUMMARY_LENGTH_OPTIONS: readonly SummaryLengthMeta[] = [
  {
    id: "short",
    label: "Curto",
    hint: "1–2 frases diretas com a ideia central",
    ratio: 0.25,
  },
  {
    id: "medium",
    label: "Médio",
    hint: "Síntese equilibrada com pontos-chave",
    ratio: 0.45,
  },
  {
    id: "long",
    label: "Longo",
    hint: "Resumo detalhado preservando argumentos e nuances",
    ratio: 0.68,
  },
] as const;

export const REWRITE_STYLE_OPTIONS: readonly RewriteStyleMeta[] = [
  {
    id: "formal",
    label: "Formal",
    hint: "Tom profissional, polido e objetivo",
  },
  {
    id: "casual",
    label: "Casual",
    hint: "Natural, leve e conversacional",
  },
  {
    id: "concise",
    label: "Conciso",
    hint: "Direto ao ponto, sem excessos ou repetições",
  },
  {
    id: "detailed",
    label: "Detalhado",
    hint: "Mais claro e articulado mantendo fidelidade aos fatos",
  },
  {
    id: "simplified",
    label: "Simplificado",
    hint: "Linguagem simples, frases curtas e leitura acessível",
  },
] as const;

const LLM_TRANSFORM_FORMATS = new Set<AiApiFormat>([
  "openai-chat",
  "openai-responses",
  "anthropic",
  "gemini",
  "azure-openai",
  "ollama",
  "cohere",
  "perplexity",
  "custom-http",
]);

export function isLlmTransformCapable(service: AiServiceConfig): boolean {
  if (!service.enabled) return false;
  if (!LLM_TRANSFORM_FORMATS.has(service.apiFormat)) return false;
  if (service.apiFormat === "custom-http") {
    const rt = service.customHttp?.responseType;
    return rt === "json-text" || rt === "raw-text";
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/*  Prompt Engineering (Nov 2026 Precision Contracts)                         */
/* -------------------------------------------------------------------------- */

export function buildTransformPrompts(req: TransformRequest): {
  systemPrompt: string;
  userText: string;
} {
  const lang = req.languageName?.trim();
  const langClause =
    lang && !/^auto/i.test(lang)
      ? `Write the output strictly in ${lang} (matching the input language).`
      : "Write the output strictly in the exact same language as the input text.";

  const sharedRules = [
    langClause,
    "Preserve factual accuracy, numbers, names, URLs, and technical entities without inventing information.",
    "Return ONLY the final transformed text — no greetings, no meta-commentary, no quotes, and no markdown code fences.",
  ].join(" ");

  if (req.mode === "summarize") {
    const length: SummaryLength = req.summaryLength ?? "medium";
    const lengthRubric: Record<SummaryLength, string> = {
      short:
        "Produce a SHORT summary: 1 to 2 crisp sentences (~15-25% of the original length) capturing only the core takeaway.",
      medium:
        "Produce a MEDIUM summary: 3 to 5 clear sentences or a compact synthesis (~35-45% of the original length) covering the main theme and key supporting points.",
      long:
        "Produce a LONG, thorough executive summary (~55-70% of the original length) retaining key arguments, context, figures, and conclusions while eliminating fluff.",
    };

    return {
      systemPrompt: `You are an expert editor specializing in high-signal summarization. ${lengthRubric[length]} ${sharedRules}`,
      userText: req.text.trim(),
    };
  }

  const style: RewriteStyle = req.rewriteStyle ?? "formal";
  const styleRubric: Record<RewriteStyle, string> = {
    formal:
      "Rewrite the text in a FORMAL, polished, executive/professional register. Avoid slang, contractions, and colloquialisms while keeping the exact meaning.",
    casual:
      "Rewrite the text in a CASUAL, warm, natural conversational tone as if speaking clearly to a colleague or friend, while keeping the exact meaning.",
    concise:
      "Rewrite the text to be maximally CONCISE and punchy. Eliminate filler words, redundancies, and hedging while keeping every essential fact.",
    detailed:
      "Rewrite the text in a DETAILED, thorough, well-structured manner with smoother transitions and explicit clarity, without fabricating facts not present in the source.",
    simplified:
      "Rewrite the text in a SIMPLIFIED, plain-language style using short sentences and everyday vocabulary so anyone can understand it effortlessly.",
    grammar:
      "Fix all grammar, spelling, punctuation, accentuation, and agreement mistakes while keeping the original wording, meaning, and natural voice intact.",
    technical:
      "Rewrite the text in a crisp TECHNICAL / ENGINEERING register using precise terminology, unambiguous phrasing, and objective structure without losing factual details.",
  };

  return {
    systemPrompt: `You are an expert multilingual editor specializing in stylistic rewriting. ${styleRubric[style]} ${sharedRules} Preserve paragraph breaks where appropriate.`,
    userText: req.text.trim(),
  };
}

/* -------------------------------------------------------------------------- */
/*  Output Sanitizer & Quantitative Metrics                                   */
/* -------------------------------------------------------------------------- */

export function sanitizeTransformOutput(raw: string): string {
  let out = raw.trim();
  if (!out) return "";

  // Strip wrapping markdown code fence if an LLM ignored the no-fence instruction
  const fenceMatch = out.match(/^```(?:[a-zA-Z0-9_-]+)?\s*\n([\s\S]*?)\n```$/);
  if (fenceMatch) {
    out = fenceMatch[1].trim();
  }

  // Strip common single-line LLM preamble headers (EN / PT / ES)
  out = out.replace(
    /^(?:here(?:'s| is) (?:the |a )?(?:summary|rewritten text|rewrite|result)|aqui est[aá] (?:o |a )?(?:resumo|reescrita|texto reescrito|vers[aã]o)|resumo(?: curto| m[eé]dio| longo)?|texto reescrito|summary|rewritten text)\s*:\s*\n?/i,
    ""
  );

  // Strip symmetric outer quotation marks if the entire response was wrapped in quotes
  if (
    out.length >= 2 &&
    ((out.startsWith('"') && out.endsWith('"')) ||
      (out.startsWith("“") && out.endsWith("”")))
  ) {
    const inner = out.slice(1, -1).trim();
    if (inner && !inner.includes('"')) {
      out = inner;
    }
  }

  return out.trim();
}

export function countWords(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  return clean.split(/\s+/).filter(Boolean).length;
}

export function computeTransformMetrics(input: string, output: string): TransformMetrics {
  const inputWords = countWords(input);
  const outputWords = countWords(output);
  const inputChars = input.trim().length;
  const outputChars = output.trim().length;
  const deltaPercent =
    inputWords > 0 ? Math.round(((outputWords - inputWords) / inputWords) * 100) : 0;
  const readingTimeSeconds = Math.max(1, Math.round((outputWords / 200) * 60));

  return {
    inputWords,
    outputWords,
    inputChars,
    outputChars,
    deltaPercent,
    readingTimeSeconds,
  };
}

/* -------------------------------------------------------------------------- */
/*  Bounded LRU Memoization Cache                                             */
/* -------------------------------------------------------------------------- */

export interface TransformCacheKeyParts {
  providerKey: string;
  target: TransformTarget;
  mode: TransformMode;
  variant: SummaryLength | RewriteStyle;
  languageName: string;
  text: string;
}

export class TransformCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, { output: string; engineLabel: string; isAi: boolean }>();

  constructor(maxEntries = 48) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  public static makeKey(parts: TransformCacheKeyParts): string {
    return [
      parts.providerKey,
      parts.target,
      parts.mode,
      parts.variant,
      parts.languageName.trim().toLowerCase(),
      parts.text.trim(),
    ].join("\u001f");
  }

  public get(key: string): { output: string; engineLabel: string; isAi: boolean } | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    // Refresh recency (LRU)
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  public set(
    key: string,
    value: { output: string; engineLabel: string; isAi: boolean }
  ): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
  }

  public clear(): void {
    this.map.clear();
  }

  public get size(): number {
    return this.map.size;
  }
}

/* -------------------------------------------------------------------------- */
/*  Intelligent Offline Local Engine (Extractive MMR + 5-Style Rewriter)      */
/* -------------------------------------------------------------------------- */

const MULTILINGUAL_STOPWORDS = new Set([
  // English
  "the", "and", "for", "that", "with", "this", "from", "are", "was", "were",
  "have", "has", "had", "not", "but", "you", "your", "can", "will", "would",
  "could", "should", "into", "about", "than", "then", "them", "they", "their",
  "there", "these", "those", "which", "when", "where", "while", "also", "more",
  "most", "some", "such", "only", "very", "just", "over", "each", "other",
  // Portuguese
  "que", "para", "com", "uma", "por", "mais", "como", "mas", "foi", "sao",
  "são", "ser", "tem", "seu", "sua", "seus", "suas", "dos", "das", "nos",
  "nas", "pelos", "pelas", "pelo", "pela", "este", "esta", "isso", "esse",
  "essa", "entre", "sobre", "muito", "tambem", "também", "pode", "podem",
  "quando", "onde", "porque", "ainda", "mesmo", "agora", "aqui", "assim",
  // Spanish
  "los", "las", "una", "con", "por", "para", "como", "pero", "del", "sus",
  "este", "esta", "esto", "todo", "todos", "son", "fue", "muy", "también",
]);

const SUMMARY_CUE_PATTERNS = [
  /\b(?:conclus[aã]o|portanto|em resumo|em s[ií]ntese|principalmente|essencial|resultado|objetivo|impacto|chave|fundamental)\b/i,
  /\b(?:in conclusion|therefore|overall|importantly|key|result|summary|critical|essential|primarily|significantly|notably)\b/i,
];

function tokenizeNormalized(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !MULTILINGUAL_STOPWORDS.has(w));
}

function splitIntoSentences(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  // Protect common abbreviations and decimal numbers from false sentence splits
  const protectedText = normalized
    .replace(/\b(Sr|Sra|Dr|Dra|Prof|Mr|Mrs|Ms|St|vs|etc|e\.g|i\.e|Fig|No)\./gi, "$1\u0000")
    .replace(/(\d)\.(\d)/g, "$1\u0000$2");

  const rawChunks = protectedText
    .split(/(?<=[.!?])\s+|\n{2,}/)
    .map((s) => s.replace(/\u0000/g, ".").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  return rawChunks;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) {
    if (b.has(w)) inter++;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

function condenseSingleSentence(sentence: string, ratio: number): string {
  let clean = sentence
    .replace(/\s*\([^)]{6,}\)/g, "")
    .replace(/\s*—[^—]{6,}—/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (ratio <= 0.3) {
    const clauses = clean.split(/[,;:]\s+/);
    if (clauses.length >= 2) {
      clean = clauses[0].trim();
      if (!/[.!?]$/.test(clean)) clean += ".";
    }
  }
  return clean;
}

export function runLocalSummarize(text: string, length: SummaryLength): string {
  const clean = text.trim();
  if (!clean) return "";

  const sentences = splitIntoSentences(clean);
  if (sentences.length === 0) return clean;
  if (sentences.length === 1) {
    const ratio = length === "short" ? 0.25 : length === "medium" ? 0.55 : 0.85;
    return condenseSingleSentence(sentences[0], ratio);
  }

  // Build TF-IDF-inspired global term importance across sentences
  const sentenceTokens = sentences.map((s) => tokenizeNormalized(s));
  const termFreq = new Map<string, number>();
  const docFreq = new Map<string, number>();

  for (const tokens of sentenceTokens) {
    const uniq = new Set(tokens);
    for (const tok of tokens) {
      termFreq.set(tok, (termFreq.get(tok) ?? 0) + 1);
    }
    for (const tok of uniq) {
      docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
    }
  }

  const totalDocs = sentences.length;
  const maxTf = Math.max(1, ...termFreq.values());

  const baseScores = sentences.map((sentence, idx) => {
    const tokens = sentenceTokens[idx];
    if (tokens.length === 0) return 0.05;

    let tfidfSum = 0;
    for (const tok of tokens) {
      const tf = (termFreq.get(tok) ?? 0) / maxTf;
      const idf = Math.log(1 + totalDocs / (1 + (docFreq.get(tok) ?? 1)));
      tfidfSum += tf * (0.6 + idf);
    }
    // Length-normalized signal with mild preference for informative sentences (8-32 words)
    const words = countWords(sentence);
    const lengthFactor = words < 5 ? 0.65 : words > 42 ? 0.82 : 1.0;
    const positionBonus = idx === 0 ? 1.32 : idx === totalDocs - 1 ? 1.12 : 1.0;
    const cueBonus = SUMMARY_CUE_PATTERNS.some((p) => p.test(sentence)) ? 1.18 : 1.0;
    const dataBonus = /\d+(?:[.,]\d+)?%?/.test(sentence) ? 1.08 : 1.0;

    return (tfidfSum / Math.sqrt(tokens.length)) * lengthFactor * positionBonus * cueBonus * dataBonus;
  });

  // Determine exact target sentence count ensuring strict monotonic short <= medium <= long
  const n = sentences.length;
  let targetCount: number;
  if (length === "short") {
    targetCount = Math.max(1, Math.min(2, Math.round(n * 0.25)));
  } else if (length === "medium") {
    targetCount = Math.max(Math.min(2, n), Math.round(n * 0.5));
    if (n >= 3 && targetCount <= 1) targetCount = 2;
  } else {
    targetCount = Math.max(Math.min(3, n), Math.round(n * 0.75));
    if (n >= 4 && targetCount <= Math.round(n * 0.5)) {
      targetCount = Math.min(n - 1, Math.round(n * 0.5) + 1);
    }
  }
  targetCount = Math.max(1, Math.min(n, targetCount));

  // Maximal Marginal Relevance (MMR) selection to avoid redundant duplicate sentences
  const tokenSets = sentenceTokens.map((t) => new Set(t));
  const selected = new Set<number>();
  const lambda = 0.78;

  while (selected.size < targetCount) {
    let bestIdx = -1;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < n; i++) {
      if (selected.has(i)) continue;
      let maxSim = 0;
      for (const sIdx of selected) {
        const sim = jaccardSimilarity(tokenSets[i], tokenSets[sIdx]);
        if (sim > maxSim) maxSim = sim;
      }
      const mmrScore = lambda * baseScores[i] - (1 - lambda) * maxSim * 2.5;
      if (mmrScore > bestScore) {
        bestScore = mmrScore;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) break;
    selected.add(bestIdx);
  }

  const ordered = Array.from(selected)
    .sort((a, b) => a - b)
    .map((idx) => sentences[idx]);

  if (length === "long" && ordered.length >= 4) {
    const mid = Math.ceil(ordered.length / 2);
    return `${ordered.slice(0, mid).join(" ")}\n\n${ordered.slice(mid).join(" ")}`;
  }

  return ordered.join(" ");
}

function applyCaseAwareReplacement(match: string, replacement: string): string {
  if (!match) return replacement;
  if (match === match.toUpperCase() && /[A-ZÀ-Ý]/.test(match)) {
    return replacement.toUpperCase();
  }
  if (match[0] === match[0].toUpperCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function makeUnicodePhraseRegex(phrasePattern: string): RegExp {
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${phrasePattern})(?![\\p{L}\\p{N}_])`,
    "giu"
  );
}

function applyRuleSet(text: string, rules: ReadonlyArray<readonly [string, string]>): string {
  let out = text;
  for (const [phrasePattern, replacement] of rules) {
    const regex = makeUnicodePhraseRegex(phrasePattern);
    out = out.replace(regex, (m) => applyCaseAwareReplacement(m, replacement));
  }
  return out;
}

const FORMAL_RULES: ReadonlyArray<readonly [string, string]> = [
  // English contractions & casual markers
  ["can't", "cannot"],
  ["won't", "will not"],
  ["don't", "do not"],
  ["doesn't", "does not"],
  ["didn't", "did not"],
  ["isn't", "is not"],
  ["aren't", "are not"],
  ["wasn't", "was not"],
  ["weren't", "were not"],
  ["it's", "it is"],
  ["that's", "that is"],
  ["we're", "we are"],
  ["they're", "they are"],
  ["you're", "you are"],
  ["i'm", "I am"],
  ["we've", "we have"],
  ["i've", "I have"],
  ["kind of", "somewhat"],
  ["sort of", "rather"],
  ["a lot of", "numerous"],
  ["lots of", "numerous"],
  ["super", "highly"],
  ["awesome", "exceptional"],
  ["pretty good", "satisfactory"],
  ["get rid of", "eliminate"],
  ["fix", "resolve"],
  ["kids", "children"],
  ["guys", "colleagues"],
  ["hey", "greetings"],
  ["thanks", "thank you"],
  // Portuguese informal -> formal
  ["pra", "para"],
  ["pro", "para o"],
  ["tá", "está"],
  ["tô", "estou"],
  ["a gente", "nós"],
  ["meio que", "relativamente"],
  ["tipo assim", "isto é"],
  ["valeu", "agradeço"],
  ["oi", "olá"],
  ["muito bom", "excelente"],
  ["bem rápido", "altamente ágil"],
  ["jeito", "método"],
  ["coisa", "aspecto"],
  ["coisas", "elementos"],
  ["melhora", "aprimora"],
  ["ajuda", "auxilia"],
];

const CASUAL_RULES: ReadonlyArray<readonly [string, string]> = [
  // English formal -> casual
  ["cannot", "can't"],
  ["will not", "won't"],
  ["do not", "don't"],
  ["does not", "doesn't"],
  ["did not", "didn't"],
  ["is not", "isn't"],
  ["are not", "aren't"],
  ["it is", "it's"],
  ["we are", "we're"],
  ["they are", "they're"],
  ["therefore", "so"],
  ["however", "but"],
  ["furthermore", "also"],
  ["moreover", "plus"],
  ["nevertheless", "still"],
  ["utilize", "use"],
  ["commence", "start"],
  ["approximately", "about"],
  ["numerous", "plenty of"],
  ["obtain", "get"],
  ["assist", "help"],
  ["demonstrate", "show"],
  // Portuguese formal -> casual
  ["portanto", "então"],
  ["contudo", "mas"],
  ["todavia", "mas"],
  ["no entanto", "só que"],
  ["ademais", "além disso"],
  ["consequentemente", "por isso"],
  ["aprimora", "melhora"],
  ["auxilia", "ajuda"],
  ["utiliza", "usa"],
  ["utilizar", "usar"],
  ["aproximadamente", "mais ou menos"],
  ["excelente", "ótimo"],
  ["extremamente", "bem"],
];

const CONCISE_RULES: ReadonlyArray<readonly [string, string]> = [
  // English wordy phrases
  ["in order to", "to"],
  ["due to the fact that", "because"],
  ["at this point in time", "now"],
  ["in the event that", "if"],
  ["for the purpose of", "for"],
  ["with regard to", "about"],
  ["in spite of the fact that", "although"],
  ["has the ability to", "can"],
  ["it is important to note that\\s*", ""],
  ["it should be noted that\\s*", ""],
  ["basically,?\\s*", ""],
  ["actually,?\\s*", ""],
  ["literally\\s+", ""],
  ["very\\s+", ""],
  ["really\\s+", ""],
  // Portuguese wordy phrases
  ["com o objetivo de", "para"],
  ["devido ao fato de que", "porque"],
  ["no momento atual", "agora"],
  ["em rela[cç][aã]o a", "sobre"],
  ["vale ressaltar que\\s*", ""],
  ["[eé] importante notar que\\s*", ""],
  ["[eé] importante destacar que\\s*", ""],
  ["na verdade,?\\s*", ""],
  ["basicamente,?\\s*", ""],
  ["de modo geral,?\\s*", ""],
  ["em outras palavras,?\\s*", ""],
];

const SIMPLIFIED_RULES: ReadonlyArray<readonly [string, string]> = [
  // English jargon -> plain language
  ["utilize", "use"],
  ["utilizing", "using"],
  ["facilitate", "help"],
  ["demonstrate", "show"],
  ["approximately", "about"],
  ["commence", "start"],
  ["terminate", "end"],
  ["sufficient", "enough"],
  ["methodology", "method"],
  ["consequently", "so"],
  ["subsequently", "then"],
  ["architecture", "structure"],
  ["implementation", "setup"],
  ["optimization", "improvement"],
  ["simultaneously", "at the same time"],
  ["leverage", "use"],
  ["mitigate", "reduce"],
  // Portuguese jargon -> plain language
  ["implementar", "aplicar"],
  ["implementa[cç][aã]o", "uso"],
  ["otimizar", "melhorar"],
  ["otimiza[cç][aã]o", "melhoria"],
  ["metodologia", "método"],
  ["arquitetura", "estrutura"],
  ["lat[eê]ncia", "tempo de espera"],
  ["simultaneamente", "ao mesmo tempo"],
  ["subsequente", "seguinte"],
  ["consequentemente", "por isso"],
  ["aprimora", "melhora"],
  ["mitigar", "reduzir"],
  ["facilitar", "ajudar"],
  ["demonstrar", "mostrar"],
  ["aproximadamente", "cerca de"],
  ["suficiente", "bastante"],
  ["precis[aã]o", "exatidão"],
];

const DETAILED_RULES: ReadonlyArray<readonly [string, string]> = [
  ["e\\.g\\.", "for example"],
  ["i\\.e\\.", "that is"],
  ["vs\\.", "compared with"],
  ["ex\\.", "por exemplo"],
  ["p\\.ex\\.", "por exemplo"],
  ["melhora", "aprimora de forma consistente"],
  ["improves", "consistently improves"],
  ["fast", "rapid and responsive"],
  ["r[aá]pido", "ágil e responsivo"],
  ["simple", "clear and straightforward"],
  ["simples", "claro e direto"],
];

function decodeAccentTokens(raw: string): string {
  return raw
    .replace(/~a/g, String.fromCharCode(0x00e3))
    .replace(/~o/g, String.fromCharCode(0x00f5))
    .replace(/,c/g, String.fromCharCode(0x00e7))
    .replace(/'a/g, String.fromCharCode(0x00e1))
    .replace(/'e/g, String.fromCharCode(0x00e9))
    .replace(/'i/g, String.fromCharCode(0x00ed))
    .replace(/'o/g, String.fromCharCode(0x00f3))
    .replace(/'u/g, String.fromCharCode(0x00fa))
    .replace(/\^a/g, String.fromCharCode(0x00e2))
    .replace(/\^e/g, String.fromCharCode(0x00ea))
    .replace(/\^o/g, String.fromCharCode(0x00f4));
}

const GRAMMAR_RULES: ReadonlyArray<readonly [string, string]> = [
  // Common English typos & grammar
  ["teh", "the"],
  ["recieve", "receive"],
  ["definately", "definitely"],
  ["seperate", "separate"],
  ["occured", "occurred"],
  ["untill", "until"],
  ["becuase", "because"],
  ["thier", "their"],
  ["wich", "which"],
  ["dont", "don't"],
  ["cant", "can't"],
  ["wont", "won't"],
  ["doesnt", "doesn't"],
  ["didnt", "didn't"],
  ["isnt", "isn't"],
  ["arent", "aren't"],
  ["im", "I'm"],
  ["ive", "I've"],
  ["alot", "a lot"],
  ["should of", "should have"],
  ["could of", "could have"],
  ["would of", "would have"],
  // Common Portuguese typos & missing accents
  ["vc", decodeAccentTokens("voc^e")],
  ["vcs", decodeAccentTokens("voc^es")],
  ["nao", decodeAccentTokens("n~ao")],
  ["entao", decodeAccentTokens("ent~ao")],
  ["tambem", decodeAccentTokens("tamb'em")],
  ["tbm", decodeAccentTokens("tamb'em")],
  ["tb", decodeAccentTokens("tamb'em")],
  ["pq", "porque"],
  ["qdo", "quando"],
  ["hj", "hoje"],
  ["mto", "muito"],
  ["td", "tudo"],
  ["ta", decodeAccentTokens("est'a")],
  ["to", "estou"],
  ["eh", decodeAccentTokens("'e")],
  ["ja", decodeAccentTokens("j'a")],
  ["so", decodeAccentTokens("s'o")],
  ["voce", decodeAccentTokens("voc^e")],
  ["ate", decodeAccentTokens("at'e")],
  ["solucao", decodeAccentTokens("solu,c~ao")],
  ["aplicacao", decodeAccentTokens("aplica,c~ao")],
  ["configuracao", decodeAccentTokens("configura,c~ao")],
  ["implementacao", decodeAccentTokens("implementa,c~ao")],
  ["otimizacao", decodeAccentTokens("otimiza,c~ao")],
  ["validacao", decodeAccentTokens("valida,c~ao")],
  ["latencia", decodeAccentTokens("lat^encia")],
  ["versao", decodeAccentTokens("vers~ao")],
  ["relatorio", decodeAccentTokens("relat'orio")],
  ["reuniao", decodeAccentTokens("reuni~ao")],
  ["amanha", decodeAccentTokens("amanh~a")],
  ["fazer sentido", "fazer sentido"],
];

const TECHNICAL_RULES: ReadonlyArray<readonly [string, string]> = [
  // English casual -> precise engineering terminology
  ["breaks", "fails"],
  ["broken", "non-functional"],
  ["crashes", "terminates unexpectedly"],
  ["slow", "high-latency"],
  ["super fast", "low-latency"],
  ["really fast", "low-latency"],
  ["fix", "resolve"],
  ["bug", "defect"],
  ["stuff", "artifacts"],
  ["things", "components"],
  ["check", "validate"],
  ["make sure", "ensure"],
  ["right now", "currently"],
  ["a bunch of", "multiple"],
  ["turns off", "disables"],
  ["turns on", "enables"],
  ["saves", "persists"],
  ["sends back", "returns"],
  ["hooks up", "integrates"],
  // Portuguese casual -> precise engineering terminology
  ["quebrou", "apresentou falha"],
  ["quebra", "falha"],
  ["travou", "bloqueou a execu" + decodeAccentTokens(",c~ao")],
  ["trava", "bloqueia o processamento"],
  ["lento", "com alta " + decodeAccentTokens("lat^encia")],
  ["muito lento", "com " + decodeAccentTokens("lat^encia") + " elevada"],
  ["arrumar", "corrigir"],
  ["consertar", "corrigir"],
  ["checar", "validar"],
  ["dar uma olhada", "inspecionar"],
  ["coisas", "componentes"],
  ["jeito", "abordagem"],
  ["salva", "persiste"],
  ["manda", "envia"],
  ["volta", "retorna"],
  ["liga", "ativa"],
  ["desliga", "desativa"],
  ["agora", "atualmente"],
];

function polishPunctuation(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/([.!?]\s+)([a-zà-ý])/g, (_m, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`)
    .replace(/^([a-zà-ý])/, (ch) => ch.toUpperCase())
    .trim();
}

function splitLongSentencesForSimplified(text: string): string {
  const sentences = splitIntoSentences(text);
  const out: string[] = [];

  for (const s of sentences) {
    if (countWords(s) <= 20) {
      out.push(s);
      continue;
    }
    // Split on semicolons or major clause coordinators near the middle
    const parts = s
      .split(/;\s+|,\s+(?=(?:and|but|while|because|which|e|mas|porém|enquanto|porque)\s+)/i)
      .map((p) => p.replace(/^(?:and|but|e|mas)\s+/i, "").trim())
      .filter(Boolean)
      .map((p) => {
        const cap = p.charAt(0).toUpperCase() + p.slice(1);
        return /[.!?]$/.test(cap) ? cap : `${cap}.`;
      });
    out.push(...parts);
  }
  return out.join(" ");
}

function detectLikelyPortuguese(text: string): boolean {
  return /[ãõçáéíóúâêô]|\b(?:para|com|que|não|uma|mais|tradução|precisão|texto)\b/i.test(text);
}

export function runLocalRewrite(text: string, style: RewriteStyle): string {
  const clean = text.trim();
  if (!clean) return "";

  const isPt = detectLikelyPortuguese(clean);

  switch (style) {
    case "formal": {
      let out = applyRuleSet(clean, FORMAL_RULES);
      out = out.replace(/!+/g, ".");
      return polishPunctuation(out);
    }

    case "casual": {
      const out = applyRuleSet(clean, CASUAL_RULES);
      return polishPunctuation(out);
    }

    case "concise": {
      let out = applyRuleSet(clean, CONCISE_RULES);
      out = out.replace(/\s*\([^)]{8,}\)/g, "");
      const sentences = splitIntoSentences(out);
      if (sentences.length >= 4) {
        // Keep highest-signal 75% of sentences when paragraph is verbose
        out = runLocalSummarize(out, "long");
      }
      return polishPunctuation(out);
    }

    case "detailed": {
      const expanded = polishPunctuation(applyRuleSet(clean, DETAILED_RULES));
      const sentences = splitIntoSentences(expanded);
      if (sentences.length === 1) {
        const prefix = isPt
          ? "Em termos práticos, "
          : "In practical terms, ";
        const body = expanded.charAt(0).toLowerCase() + expanded.slice(1);
        return polishPunctuation(`${prefix}${body}`);
      }
      const connectors = isPt
        ? ["Além disso, ", "Consequentemente, ", "Por fim, "]
        : ["Furthermore, ", "As a result, ", "Finally, "];
      const enhanced = sentences.map((s, idx) => {
        if (idx === 0) return s;
        if (/^(?:além disso|portanto|consequentemente|por fim|however|furthermore|therefore|finally|moreover)\b/i.test(s)) {
          return s;
        }
        const conn = connectors[(idx - 1) % connectors.length];
        return `${conn}${s.charAt(0).toLowerCase()}${s.slice(1)}`;
      });
      return polishPunctuation(enhanced.join(" "));
    }

    case "simplified": {
      const simplified = applyRuleSet(clean, SIMPLIFIED_RULES);
      const shorter = splitLongSentencesForSimplified(simplified);
      return polishPunctuation(shorter);
    }

    case "grammar": {
      let fixed = applyRuleSet(clean, GRAMMAR_RULES);
      // Remove duplicated consecutive words ("the the", "de de")
      fixed = fixed.replace(/\b([a-zA-Z\u00c0-\u00ff]{2,})\s+\1\b/gi, "$1");
      // Fix standalone lowercase English pronoun "i"
      fixed = fixed.replace(/(^|\s)i(?=\s|[.,!?;:'"])/g, "$1I");
      fixed = polishPunctuation(fixed);
      if (fixed.length > 0 && !/[.!?…:]$/.test(fixed)) {
        fixed = `${fixed}.`;
      }
      return fixed;
    }

    case "technical": {
      let out = applyRuleSet(clean, GRAMMAR_RULES);
      out = applyRuleSet(out, TECHNICAL_RULES);
      out = out.replace(/!+/g, ".");
      out = polishPunctuation(out);
      if (out.length > 0 && !/[.!?…:]$/.test(out)) {
        out = `${out}.`;
      }
      return out;
    }
  }
}

export function runLocalTextTransform(req: TransformRequest): string {
  if (!req.text.trim()) return "";
  if (req.mode === "summarize") {
    return runLocalSummarize(req.text, req.summaryLength ?? "medium");
  }
  return runLocalRewrite(req.text, req.rewriteStyle ?? "formal");
}
