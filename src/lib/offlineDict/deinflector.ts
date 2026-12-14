/**
 * Hibi Offline Dictionary Deinflector & Lemmatizer (Dec 2026)
 *
 * Zero-dependency, sub-millisecond morphological engine supporting:
 * - Japanese (Yomitan-grade POS-bitmask recursive deinflection graph: ichidan v1, godan v5,
 *   kuru vk, suru vs, i-adjective adj-i, special iku v5k-s, chained suffixes like
 *   食べられなかった -> 食べる [potential/passive -> negative -> past]).
 * - Korean (Unicode Hangul Jamo decomposition/recomposition, vowel harmony & coalescence,
 *   7 irregular classes [ㅂ/ㄷ/ㄹ/ㅡ/르/ㅅ/ㅎ], tense/honorific/connective chains,
 *   and noun particle stripping: 먹었습니다 -> 먹다, 갔어요 -> 가다, 예뻤어 -> 예쁘다, 학교에서 -> 학교).
 * - Latin / Romance & English (Portuguese, Spanish, French, Italian, English gerunds,
 *   participles, tenses, enclitics, plurals, comparatives, and high-frequency irregulars:
 *   correndo -> correr, falávamos -> falar, corriendo -> correr, mangeais -> manger, running/went -> run/go).
 */

export type DeinflectionLanguage = "ja" | "ko" | "pt" | "es" | "fr" | "it" | "en";

export type DeinflectionScript = "japanese" | "korean" | "latin" | "other";

export interface DeinflectionCandidate {
  /** Proposed canonical dictionary headword / lemma */
  term: string;
  /** Lowercased / diacritic-folded key for O(1) index probing */
  normalizedTerm: string;
  /** Language family of the morphological path */
  language: DeinflectionLanguage;
  /** Ordered inflection tags explaining how surface relates to lemma */
  reasons: string[];
  /** Number of morphological rewrite steps */
  depth: number;
  /** Confidence ranking score (0..100) for tie-breaking among multiple matched lemmas */
  score: number;
  /** Optional POS hint from rule graph (e.g. "v1", "v5", "adj-i", "verb", "noun") */
  posHint?: string;
}

export interface DeinflectionResult {
  original: string;
  script: DeinflectionScript;
  candidates: DeinflectionCandidate[];
}

// ---------------------------------------------------------------------------
// Script & normalization helpers
// ---------------------------------------------------------------------------

const HIRAGANA_RE = /[\u3040-\u309F]/;
const KATAKANA_RE = /[\u30A0-\u30FF]/;
const CJK_RE = /[\u4E00-\u9FFF\u3400-\u4DBF]/;
const HANGUL_RE = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/;
const LATIN_RE = /[A-Za-z\u00C0-\u024F]/;

export function normalizeLemmaKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

export function detectDeinflectionScript(input: string): DeinflectionScript {
  const s = input.trim();
  if (!s) return "other";
  if (HANGUL_RE.test(s)) return "korean";
  if (HIRAGANA_RE.test(s) || KATAKANA_RE.test(s) || CJK_RE.test(s)) return "japanese";
  if (LATIN_RE.test(s)) return "latin";
  return "other";
}

function katakanaToHiragana(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCharCode(code - 0x60);
    } else {
      out += text[i];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Japanese Deinflector (Yomitan-grade POS bitmask BFS)
// ---------------------------------------------------------------------------

const JP_V1 = 1 << 0; // Ichidan (食べる, 見る)
const JP_V5 = 1 << 1; // Godan (書く, 飲む, 話す, 待つ, 買う, 泳ぐ, 死ぬ, 遊ぶ, 走る)
const JP_VK = 1 << 2; // Kuru (来る, くる)
const JP_VS = 1 << 3; // Suru (する, 勉強する)
const JP_ADJ_I = 1 << 4; // i-adjective (美しい, 高い)
const JP_IRU = 1 << 5; // Intermediate ichidan-conjugating auxiliary (られる, させる, える, ている)
const JP_V5K_S = 1 << 6; // Special iku (行く, いく)

interface JapaneseRule {
  kanaIn: string;
  kanaOut: string;
  rulesIn: number;
  rulesOut: number;
  reason: string;
}

const JAPANESE_RULES: readonly JapaneseRule[] = [
  // ---- Polite forms (ます family) ----
  { kanaIn: "\u307e\u3057\u305f", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "polite_past" },
  { kanaIn: "\u307e\u3057\u305f", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "polite_past" },
  { kanaIn: "\u307e\u305b\u3093\u3067\u3057\u305f", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "polite_past_negative" },
  { kanaIn: "\u307e\u305b\u3093", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "polite_negative" },
  { kanaIn: "\u307e\u3057\u3087\u3046", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "polite_volitional" },
  { kanaIn: "\u307e\u3059", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "polite" },

  // Polite stems for godan (います->う, きます->く, ぎます->ぐ, します->す, ちます->つ, にます->ぬ, びます->ぶ, みます->む, ります->る)
  ...[
    ["\u3044", "\u3046"],
    ["\u304d", "\u304f"],
    ["\u304e", "\u3050"],
    ["\u3057", "\u3059"],
    ["\u3061", "\u3064"],
    ["\u306b", "\u306c"],
    ["\u3073", "\u3076"],
    ["\u307f", "\u3080"],
    ["\u308a", "\u308b"],
  ].flatMap(([stem, dict]): JapaneseRule[] => [
    { kanaIn: `${stem}\u307e\u3059`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "polite" },
    { kanaIn: `${stem}\u307e\u3057\u305f`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "polite_past" },
    { kanaIn: `${stem}\u307e\u305b\u3093`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "polite_negative" },
    { kanaIn: `${stem}\u307e\u305b\u3093\u3067\u3057\u305f`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "polite_past_negative" },
    { kanaIn: `${stem}\u307e\u3057\u3087\u3046`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "polite_volitional" },
    { kanaIn: `${stem}\u305f\u3044`, kanaOut: dict, rulesIn: JP_ADJ_I, rulesOut: JP_V5, reason: "desiderative" },
    { kanaIn: `${stem}\u3059\u304e\u308b`, kanaOut: dict, rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V5, reason: "excessive" },
    { kanaIn: `${stem}\u3084\u3059\u3044`, kanaOut: dict, rulesIn: JP_ADJ_I, rulesOut: JP_V5, reason: "easy_to" },
    { kanaIn: `${stem}\u306b\u304f\u3044`, kanaOut: dict, rulesIn: JP_ADJ_I, rulesOut: JP_V5, reason: "hard_to" },
    { kanaIn: `${stem}\u306a\u304c\u3089`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "simultaneous" },
    { kanaIn: `${stem}\u306a\u3055\u3044`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "polite_imperative" },
  ]),

  // Suru & Kuru polite forms
  { kanaIn: "\u3057\u307e\u3059", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "polite" },
  { kanaIn: "\u3057\u307e\u3057\u305f", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "polite_past" },
  { kanaIn: "\u3057\u307e\u305b\u3093", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "polite_negative" },
  { kanaIn: "\u3057\u307e\u305b\u3093\u3067\u3057\u305f", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "polite_past_negative" },
  { kanaIn: "\u3057\u307e\u3057\u3087\u3046", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "polite_volitional" },
  { kanaIn: "\u6765\u307e\u3059", kanaOut: "\u6765\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "polite" },
  { kanaIn: "\u6765\u307e\u3057\u305f", kanaOut: "\u6765\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "polite_past" },
  { kanaIn: "\u6765\u307e\u305b\u3093", kanaOut: "\u6765\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "polite_negative" },
  { kanaIn: "\u304d\u307e\u3059", kanaOut: "\u304f\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "polite" },
  { kanaIn: "\u304d\u307e\u3057\u305f", kanaOut: "\u304f\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "polite_past" },
  { kanaIn: "\u304d\u307e\u305b\u3093", kanaOut: "\u304f\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "polite_negative" },

  // ---- i-adjective inflections (also handles -ない / -たい chains!) ----
  { kanaIn: "\u304b\u3063\u305f", kanaOut: "\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "past" },
  { kanaIn: "\u304f\u306a\u304b\u3063\u305f", kanaOut: "\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "past_negative" },
  { kanaIn: "\u304f\u306a\u3044", kanaOut: "\u3044", rulesIn: JP_ADJ_I, rulesOut: JP_ADJ_I, reason: "negative" },
  { kanaIn: "\u304f\u3066", kanaOut: "\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "te_form" },
  { kanaIn: "\u3051\u308c\u3070", kanaOut: "\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "conditional" },
  { kanaIn: "\u304b\u3063\u305f\u3089", kanaOut: "\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "conditional" },
  { kanaIn: "\u304f", kanaOut: "\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "adverbial" },
  { kanaIn: "\u3055", kanaOut: "\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "nominalizer" },
  { kanaIn: "\u305d\u3046", kanaOut: "\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "seemingly" },
  { kanaIn: "\u3059\u304e\u308b", kanaOut: "\u3044", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_ADJ_I, reason: "excessive" },
  // Irregular いい / 良い
  { kanaIn: "\u3088\u304b\u3063\u305f", kanaOut: "\u3044\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "past" },
  { kanaIn: "\u3088\u304f\u306a\u3044", kanaOut: "\u3044\u3044", rulesIn: JP_ADJ_I, rulesOut: JP_ADJ_I, reason: "negative" },
  { kanaIn: "\u826f\u304b\u3063\u305f", kanaOut: "\u826f\u3044", rulesIn: 0, rulesOut: JP_ADJ_I, reason: "past" },

  // ---- Negative forms (ない / ぬ / ん / ずに) ----
  { kanaIn: "\u306a\u3044", kanaOut: "\u308b", rulesIn: JP_ADJ_I, rulesOut: JP_V1 | JP_IRU, reason: "negative" },
  { kanaIn: "\u305a\u306b", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "negative_adverbial" },
  { kanaIn: "\u305a", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "negative" },
  { kanaIn: "\u306c", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "negative" },
  { kanaIn: "\u3093", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "negative" },
  // Godan negative (わない->う, かない->く, がない->ぐ, さない->す, たない->つ, なない->ぬ, ばない->ぶ, まない->む, らない->る)
  ...[
    ["\u308f", "\u3046"],
    ["\u304b", "\u304f"],
    ["\u304c", "\u3050"],
    ["\u3055", "\u3059"],
    ["\u305f", "\u3064"],
    ["\u306a", "\u306c"],
    ["\u3070", "\u3076"],
    ["\u307e", "\u3080"],
    ["\u3089", "\u308b"],
  ].flatMap(([aStem, dict]): JapaneseRule[] => [
    { kanaIn: `${aStem}\u306a\u3044`, kanaOut: dict, rulesIn: JP_ADJ_I, rulesOut: JP_V5, reason: "negative" },
    { kanaIn: `${aStem}\u305a\u306b`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "negative_adverbial" },
    { kanaIn: `${aStem}\u306c`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "negative" },
    { kanaIn: `${aStem}\u308c\u308b`, kanaOut: dict, rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V5, reason: "passive" },
    { kanaIn: `${aStem}\u305b\u308b`, kanaOut: dict, rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V5, reason: "causative" },
    { kanaIn: `${aStem}\u305b\u3089\u308c\u308b`, kanaOut: dict, rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V5, reason: "causative_passive" },
    { kanaIn: `${aStem}\u3055\u308c\u308b`, kanaOut: dict, rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V5, reason: "causative_passive" },
  ]),
  // Suru & Kuru negative
  { kanaIn: "\u3057\u306a\u3044", kanaOut: "\u3059\u308b", rulesIn: JP_ADJ_I, rulesOut: JP_VS, reason: "negative" },
  { kanaIn: "\u305b\u305a\u306b", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "negative_adverbial" },
  { kanaIn: "\u6765\u306a\u3044", kanaOut: "\u6765\u308b", rulesIn: JP_ADJ_I, rulesOut: JP_VK, reason: "negative" },
  { kanaIn: "\u3053\u306a\u3044", kanaOut: "\u304f\u308b", rulesIn: JP_ADJ_I, rulesOut: JP_VK, reason: "negative" },

  // ---- Past & Te-form & Progressive (た / だ / て / で / ている / てる / ちゃう / てしまう) ----
  { kanaIn: "\u305f", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "past" },
  { kanaIn: "\u3066", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "te_form" },
  { kanaIn: "\u305f\u3089", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "conditional" },
  { kanaIn: "\u3066\u3044\u308b", kanaOut: "\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V1 | JP_IRU, reason: "progressive" },
  { kanaIn: "\u3066\u308b", kanaOut: "\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V1 | JP_IRU, reason: "progressive" },
  { kanaIn: "\u3066\u3057\u307e\u3046", kanaOut: "\u308b", rulesIn: JP_V5, rulesOut: JP_V1 | JP_IRU, reason: "completive" },
  { kanaIn: "\u3061\u3083\u3046", kanaOut: "\u308b", rulesIn: JP_V5, rulesOut: JP_V1 | JP_IRU, reason: "completive" },
  { kanaIn: "\u3066\u304a\u304f", kanaOut: "\u308b", rulesIn: JP_V5, rulesOut: JP_V1 | JP_IRU, reason: "preparatory" },
  { kanaIn: "\u3066\u307f\u308b", kanaOut: "\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V1 | JP_IRU, reason: "attemptive" },
  { kanaIn: "\u3066\u304f\u3060\u3055\u3044", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "polite_request" },

  // Godan past / te / progressive / completive (euphonic sound changes: 音便)
  // った / って -> う, つ, る, plus 行く/いく
  { kanaIn: "\u884c\u3063\u305f", kanaOut: "\u884c\u304f", rulesIn: 0, rulesOut: JP_V5K_S, reason: "past" },
  { kanaIn: "\u884c\u3063\u3066", kanaOut: "\u884c\u304f", rulesIn: 0, rulesOut: JP_V5K_S, reason: "te_form" },
  { kanaIn: "\u884c\u3063\u3066\u3044\u308b", kanaOut: "\u884c\u304f", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V5K_S, reason: "progressive" },
  { kanaIn: "\u3044\u3063\u305f", kanaOut: "\u3044\u304f", rulesIn: 0, rulesOut: JP_V5K_S, reason: "past" },
  { kanaIn: "\u3044\u3063\u3066", kanaOut: "\u3044\u304f", rulesIn: 0, rulesOut: JP_V5K_S, reason: "te_form" },
  ...[
    ["\u3063\u305f", "\u3063\u3066", "\u3046"],
    ["\u3063\u305f", "\u3063\u3066", "\u3064"],
    ["\u3063\u305f", "\u3063\u3066", "\u308b"],
    ["\u3044\u305f", "\u3044\u3066", "\u304f"],
    ["\u3044\u3060", "\u3044\u3067", "\u3050"],
    ["\u3057\u305f", "\u3057\u3066", "\u3059"],
    ["\u3093\u3060", "\u3093\u3067", "\u306c"],
    ["\u3093\u3060", "\u3093\u3067", "\u3076"],
    ["\u3093\u3060", "\u3093\u3067", "\u3080"],
  ].flatMap(([pastEnd, teEnd, dict]): JapaneseRule[] => [
    { kanaIn: pastEnd, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "past" },
    { kanaIn: teEnd, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "te_form" },
    { kanaIn: `${pastEnd}\u3089`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "conditional" },
    { kanaIn: `${teEnd}\u3044\u308b`, kanaOut: dict, rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V5, reason: "progressive" },
    { kanaIn: `${teEnd}\u308b`, kanaOut: dict, rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V5, reason: "progressive" },
    { kanaIn: `${teEnd}\u3057\u307e\u3046`, kanaOut: dict, rulesIn: JP_V5, rulesOut: JP_V5, reason: "completive" },
    { kanaIn: `${teEnd}\u304f\u3060\u3055\u3044`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "polite_request" },
  ]),
  // Suru & Kuru past / te / progressive
  { kanaIn: "\u3057\u305f", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "past" },
  { kanaIn: "\u3057\u3066", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "te_form" },
  { kanaIn: "\u3057\u3066\u3044\u308b", kanaOut: "\u3059\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_VS, reason: "progressive" },
  { kanaIn: "\u3057\u3066\u308b", kanaOut: "\u3059\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_VS, reason: "progressive" },
  { kanaIn: "\u6765\u305f", kanaOut: "\u6765\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "past" },
  { kanaIn: "\u6765\u3066", kanaOut: "\u6765\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "te_form" },
  { kanaIn: "\u304d\u305f", kanaOut: "\u304f\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "past" },
  { kanaIn: "\u304d\u3066", kanaOut: "\u304f\u308b", rulesIn: 0, rulesOut: JP_VK, reason: "te_form" },

  // ---- Potential, Passive, Causative, Causative-Passive ----
  { kanaIn: "\u3089\u308c\u308b", kanaOut: "\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V1, reason: "potential_passive" },
  { kanaIn: "\u308c\u308b", kanaOut: "\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V1, reason: "potential" },
  { kanaIn: "\u3055\u305b\u308b", kanaOut: "\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V1, reason: "causative" },
  { kanaIn: "\u3055\u305b\u3089\u308c\u308b", kanaOut: "\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V1, reason: "causative_passive" },
  { kanaIn: "\u3055\u308c\u308b", kanaOut: "\u3059\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_VS, reason: "passive" },
  { kanaIn: "\u3055\u305b\u308b", kanaOut: "\u3059\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_VS, reason: "causative" },
  { kanaIn: "\u3055\u305b\u3089\u308c\u308b", kanaOut: "\u3059\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_VS, reason: "causative_passive" },
  { kanaIn: "\u3067\u304d\u308b", kanaOut: "\u3059\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_VS, reason: "potential" },
  { kanaIn: "\u6765\u3089\u308c\u308b", kanaOut: "\u6765\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_VK, reason: "potential_passive" },
  { kanaIn: "\u3053\u3089\u308c\u308b", kanaOut: "\u304f\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_VK, reason: "potential_passive" },

  // Godan potential (える->う, ける->く, げる->ぐ, せる->す, てる->つ, ねる->ぬ, べる->ぶ, める->む, れる->る)
  // & conditional (えば->う, けば->く, etc.) & imperative (え->う, け->く, etc.)
  ...[
    ["\u3048", "\u3046"],
    ["\u3051", "\u304f"],
    ["\u3052", "\u3050"],
    ["\u305b", "\u3059"],
    ["\u3066", "\u3064"],
    ["\u306d", "\u306c"],
    ["\u3079", "\u3076"],
    ["\u3081", "\u3080"],
    ["\u308c", "\u308b"],
  ].flatMap(([eStem, dict]): JapaneseRule[] => [
    { kanaIn: `${eStem}\u308b`, kanaOut: dict, rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V5, reason: "potential" },
    { kanaIn: `${eStem}\u3070`, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "conditional" },
    { kanaIn: eStem, kanaOut: dict, rulesIn: 0, rulesOut: JP_V5, reason: "imperative" },
  ]),

  // ---- Ichidan desiderative / volitional / conditional / imperative / compounds ----
  { kanaIn: "\u305f\u3044", kanaOut: "\u308b", rulesIn: JP_ADJ_I, rulesOut: JP_V1 | JP_IRU, reason: "desiderative" },
  { kanaIn: "\u3088\u3046", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "volitional" },
  { kanaIn: "\u308c\u3070", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "conditional" },
  { kanaIn: "\u308d", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "imperative" },
  { kanaIn: "\u3059\u304e\u308b", kanaOut: "\u308b", rulesIn: JP_V1 | JP_IRU, rulesOut: JP_V1 | JP_IRU, reason: "excessive" },
  { kanaIn: "\u3084\u3059\u3044", kanaOut: "\u308b", rulesIn: JP_ADJ_I, rulesOut: JP_V1 | JP_IRU, reason: "easy_to" },
  { kanaIn: "\u306b\u304f\u3044", kanaOut: "\u308b", rulesIn: JP_ADJ_I, rulesOut: JP_V1 | JP_IRU, reason: "hard_to" },
  { kanaIn: "\u306a\u304c\u3089", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "simultaneous" },
  { kanaIn: "\u306a\u3055\u3044", kanaOut: "\u308b", rulesIn: 0, rulesOut: JP_V1 | JP_IRU, reason: "polite_imperative" },

  // Godan volitional (おう->う, こう->く, ごう->ぐ, そう->す, とう->つ, のう->ぬ, ぼう->ぶ, もう->む, ろう->る)
  ...[
    ["\u304a\u3046", "\u3046"],
    ["\u3053\u3046", "\u304f"],
    ["\u3054\u3046", "\u3050"],
    ["\u305d\u3046", "\u3059"],
    ["\u3068\u3046", "\u3064"],
    ["\u306e\u3046", "\u306c"],
    ["\u307c\u3046", "\u3076"],
    ["\u3082\u3046", "\u3080"],
    ["\u308d\u3046", "\u308b"],
  ].map(([vol, dict]): JapaneseRule => ({
    kanaIn: vol,
    kanaOut: dict,
    rulesIn: 0,
    rulesOut: JP_V5,
    reason: "volitional",
  })),

  // Suru volitional / conditional / imperative / desiderative
  { kanaIn: "\u3057\u3088\u3046", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "volitional" },
  { kanaIn: "\u3059\u308c\u3070", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "conditional" },
  { kanaIn: "\u3057\u308d", kanaOut: "\u3059\u308b", rulesIn: 0, rulesOut: JP_VS, reason: "imperative" },
  { kanaIn: "\u3057\u305f\u3044", kanaOut: "\u3059\u308b", rulesIn: JP_ADJ_I, rulesOut: JP_VS, reason: "desiderative" },
];

function jpRuleMaskToPosHint(mask: number): string {
  if ((mask & JP_V1) !== 0) return "v1";
  if ((mask & JP_V5) !== 0 || (mask & JP_V5K_S) !== 0) return "v5";
  if ((mask & JP_VS) !== 0) return "vs";
  if ((mask & JP_VK) !== 0) return "vk";
  if ((mask & JP_ADJ_I) !== 0) return "adj-i";
  return "verb";
}

function deinflectJapanese(source: string): DeinflectionCandidate[] {
  const MAX_DEPTH = 6;
  const MAX_NODES = 160;

  interface Node {
    term: string;
    rules: number;
    reasons: string[];
    depth: number;
  }

  const normalizedInput = katakanaToHiragana(source.trim());
  const queue: Node[] = [{ term: normalizedInput, rules: 0, reasons: [], depth: 0 }];
  if (normalizedInput !== source.trim()) {
    queue.push({ term: source.trim(), rules: 0, reasons: [], depth: 0 });
  }

  const visited = new Set<string>();
  const bestByTerm = new Map<string, DeinflectionCandidate>();

  let idx = 0;
  while (idx < queue.length && queue.length < MAX_NODES) {
    const node = queue[idx++];
    if (node.depth >= MAX_DEPTH) continue;

    for (const rule of JAPANESE_RULES) {
      if (node.rules !== 0 && (node.rules & rule.rulesIn) === 0) continue;
      if (!node.term.endsWith(rule.kanaIn)) continue;
      const stemLen = node.term.length - rule.kanaIn.length;
      if (stemLen <= 0 && rule.kanaOut.length < 2) continue;
      // Avoid degenerate single-kana nonsense like た -> る
      if (
        stemLen === 0 &&
        rule.rulesOut !== JP_VK &&
        rule.rulesOut !== JP_VS &&
        rule.rulesOut !== JP_ADJ_I &&
        rule.rulesOut !== JP_V5K_S
      ) {
        continue;
      }

      const nextTerm = node.term.slice(0, stemLen) + rule.kanaOut;
      if (nextTerm === source.trim() || nextTerm.length === 0) continue;

      const nextDepth = node.depth + 1;
      const visitKey = `${nextTerm}|${rule.rulesOut}`;
      // Order reasons chronologically from root -> surface (inner to outer)
      const nextReasons = [rule.reason, ...node.reasons];

      const isTerminalLemma = (rule.rulesOut & (JP_V1 | JP_V5 | JP_VK | JP_VS | JP_ADJ_I | JP_V5K_S)) !== 0;
      if (isTerminalLemma) {
        const normKey = normalizeLemmaKey(nextTerm);
        // Prefer richer multi-step verbal resolutions (e.g. 食べられなかった -> 食べる over 食べられな)
        const baseScore =
          rule.rulesOut === JP_VS || rule.rulesOut === JP_VK || rule.rulesOut === JP_V5K_S
            ? 96
            : (rule.rulesOut & JP_V1) !== 0
              ? 95
              : (rule.rulesOut & JP_V5) !== 0
                ? 94
                : 92;
        const score = Math.max(70, baseScore - (nextDepth - 1) * 1);
        const existing = bestByTerm.get(normKey);
        if (!existing || score > existing.score || (score === existing.score && nextDepth < existing.depth)) {
          bestByTerm.set(normKey, {
            term: nextTerm,
            normalizedTerm: normKey,
            language: "ja",
            reasons: nextReasons,
            depth: nextDepth,
            score,
            posHint: jpRuleMaskToPosHint(rule.rulesOut),
          });
        }
      }

      if (!visited.has(visitKey) && nextDepth < MAX_DEPTH && queue.length < MAX_NODES) {
        visited.add(visitKey);
        queue.push({
          term: nextTerm,
          rules: rule.rulesOut,
          reasons: nextReasons,
          depth: nextDepth,
        });
      }
    }
  }

  return Array.from(bestByTerm.values());
}

// ---------------------------------------------------------------------------
// 2. Korean Deinflector (Hangul Jamo + Irregular Conjugations + Particles)
// ---------------------------------------------------------------------------

const HANGUL_BASE = 0xac00;
const HANGUL_END = 0xd7a3;

// Jungseong indices (0..20):
// 0:ㅏ 1:ㅐ 2:ㅑ 3:ㅒ 4:ㅓ 5:ㅔ 6:ㅕ 7:ㅖ 8:ㅗ 9:ㅘ 10:ㅙ 11:ㅚ 12:ㅛ 13:ㅜ 14:ㅝ 15:ㅞ 16:ㅟ 17:ㅠ 18:ㅡ 19:ㅢ 20:ㅣ
const JUNG_A = 0;
const JUNG_AE = 1;
const JUNG_EO = 4;
const JUNG_YEO = 6;
const JUNG_O = 8;
const JUNG_WA = 9;
const JUNG_WAE = 10;
const JUNG_OE = 11;
const JUNG_U = 13;
const JUNG_WO = 14;
const JUNG_EU = 18;
const JUNG_I = 20;

// Jongseong indices (0..27):
// 0:none 4:ㄴ 7:ㄷ 8:ㄹ 17:ㅂ 19:ㅅ 20:ㅆ 27:ㅎ
const JONG_NONE = 0;
const JONG_N = 4;
const JONG_D = 7;
const JONG_L = 8;
const JONG_B = 17;
const JONG_S = 19;
const JONG_SS = 20;
const JONG_H = 27;

// Choseong indices: 11 = ㅇ, 18 = ㅎ, 5 = ㄹ
const CHO_R = 5;
const CHO_IEUNG = 11;
const CHO_H = 18;

interface HangulParts {
  cho: number;
  jung: number;
  jong: number;
}

function decomposeHangul(ch: string): HangulParts | null {
  if (!ch) return null;
  const code = ch.charCodeAt(0);
  if (code < HANGUL_BASE || code > HANGUL_END) return null;
  const offset = code - HANGUL_BASE;
  const cho = Math.floor(offset / 588);
  const jung = Math.floor((offset % 588) / 28);
  const jong = offset % 28;
  return { cho, jung, jong };
}

function composeHangul(cho: number, jung: number, jong: number): string {
  return String.fromCharCode(HANGUL_BASE + cho * 588 + jung * 28 + jong);
}

const KOREAN_NOUN_PARTICLES: ReadonlyArray<{ suffix: string; reason: string }> = [
  // Multi-syllable particles first (longest match)
  { suffix: "\uc5d0\uc11c\ub294", reason: "particle" }, // 에서는
  { suffix: "\uc5d0\uc11c\ub3c4", reason: "particle" }, // 에서도
  { suffix: "\uc5d0\uac8c\uc11c", reason: "particle" }, // 에게서
  { suffix: "\uc73c\ub85c\ubd80\ud130", reason: "particle" }, // 으로부터
  { suffix: "\uc5d0\uc11c", reason: "particle" }, // 에서
  { suffix: "\uc5d0\uac8c", reason: "particle" }, // 에게
  { suffix: "\ud55c\ud14c", reason: "particle" }, // 한테
  { suffix: "\uc73c\ub85c", reason: "particle" }, // 으로
  { suffix: "\uae4c\uc9c0", reason: "particle" }, // 까지
  { suffix: "\ubd80\ud130", reason: "particle" }, // 부터
  { suffix: "\ucc98\ub7fc", reason: "particle" }, // 처럼
  { suffix: "\ubcf4\ub2e4", reason: "particle" }, // 보다
  { suffix: "\ub9c8\ub2e4", reason: "particle" }, // 마다
  { suffix: "\ubc16\uc5d0", reason: "particle" }, // 밖에
  { suffix: "\uc774\ub791", reason: "particle" }, // 이랑
  { suffix: "\uc740", reason: "particle" }, // 은
  { suffix: "\ub294", reason: "particle" }, // 는
  { suffix: "\uc774", reason: "particle" }, // 이
  { suffix: "\uac00", reason: "particle" }, // 가
  { suffix: "\uc744", reason: "particle" }, // 을
  { suffix: "\ub97c", reason: "particle" }, // 를
  { suffix: "\uc5d0", reason: "particle" }, // 에
  { suffix: "\uc758", reason: "particle" }, // 의
  { suffix: "\ub3c4", reason: "particle" }, // 도
  { suffix: "\ub9cc", reason: "particle" }, // 만
  { suffix: "\ub85c", reason: "particle" }, // 로
  { suffix: "\uc640", reason: "particle" }, // 와
  { suffix: "\uacfc", reason: "particle" }, // 과
];

interface KoreanEndingRule {
  suffix: string;
  reason: string;
  /** Indicates the stem before this ending underwent 아/어 vowel attachment */
  vowelConnect?: boolean;
  /** Indicates the stem before this ending took (으)-based consonant/vowel attachment */
  euConnect?: boolean;
  /** Stem can be directly followed by 다 */
  directStem?: boolean;
  /** Contains past tense marker */
  hasPast?: boolean;
}

const KOREAN_ENDINGS: readonly KoreanEndingRule[] = [
  // Multi-syllable formal / polite / past / compound endings (longest first)
  { suffix: "\uc5c8\uc2b5\ub2c8\ub2e4", reason: "formal_past", vowelConnect: true, hasPast: true }, // 었습니다
  { suffix: "\uc558\uc2b5\ub2c8\ub2e4", reason: "formal_past", vowelConnect: true, hasPast: true }, // 았습니다
  { suffix: "\ud588\uc2b5\ub2c8\ub2e4", reason: "formal_past", directStem: false, hasPast: true }, // 했습니다 -> 하다
  { suffix: "\uc5c8\uc2b5\ub2c8\uae4c", reason: "formal_past", vowelConnect: true, hasPast: true }, // 었습니까
  { suffix: "\uc558\uc2b5\ub2c8\uae4c", reason: "formal_past", vowelConnect: true, hasPast: true }, // 았습니까
  { suffix: "\ud588\uc2b5\ub2c8\uae4c", reason: "formal_past", directStem: false, hasPast: true }, // 했습니까
  { suffix: "\uc5c8\uc5b4\uc694", reason: "polite_past", vowelConnect: true, hasPast: true }, // 었어요
  { suffix: "\uc558\uc5b4\uc694", reason: "polite_past", vowelConnect: true, hasPast: true }, // 았어요
  { suffix: "\ud588\uc5b4\uc694", reason: "polite_past", directStem: false, hasPast: true }, // 했어요 -> 하다
  { suffix: "\uc5c8\uc5b4", reason: "past", vowelConnect: true, hasPast: true }, // 었어
  { suffix: "\uc558\uc5b4", reason: "past", vowelConnect: true, hasPast: true }, // 았어
  { suffix: "\ud588\uc5b4", reason: "past", directStem: false, hasPast: true }, // 했어 -> 하다
  { suffix: "\uc5c8\ub2e4", reason: "past", vowelConnect: true, hasPast: true }, // 었다
  { suffix: "\uc558\ub2e4", reason: "past", vowelConnect: true, hasPast: true }, // 았다
  { suffix: "\ud588\ub2e4", reason: "past", directStem: false, hasPast: true }, // 했다 -> 하다
  { suffix: "\uace0 \uc788\uc5b4\uc694", reason: "progressive", directStem: true }, // 고 있어요
  { suffix: "\uace0 \uc788\uc5c8\uc5b4\uc694", reason: "progressive_past", directStem: true }, // 고 있었어요
  { suffix: "\uace0 \uc788\ub2e4", reason: "progressive", directStem: true }, // 고 있다
  { suffix: "\uc9c0 \uc54a\uc544\uc694", reason: "negative", directStem: true }, // 지 않아요
  { suffix: "\uc9c0 \uc54a\ub2e4", reason: "negative", directStem: true }, // 지 않다
  { suffix: "\uc2b5\ub2c8\ub2e4", reason: "formal_polite", directStem: true }, // 습니다
  { suffix: "\uc2b5\ub2c8\uae4c", reason: "formal_question", directStem: true }, // 습니까
  { suffix: "\uc73c\uc138\uc694", reason: "honorific", euConnect: true }, // 으세요
  { suffix: "\uc138\uc694", reason: "honorific", directStem: true, euConnect: true }, // 세요
  { suffix: "\uaca0\uc2b5\ub2c8\ub2e4", reason: "future_polite", directStem: true }, // 겠습니다
  { suffix: "\uaca0\uc5b4\uc694", reason: "future_polite", directStem: true }, // 겠어요
  { suffix: "\uaca0\ub2e4", reason: "future", directStem: true }, // 겠다
  { suffix: "\uc5b4\uc11c", reason: "cause_sequence", vowelConnect: true }, // 어서
  { suffix: "\uc544\uc11c", reason: "cause_sequence", vowelConnect: true }, // 아서
  { suffix: "\ud574\uc11c", reason: "cause_sequence", directStem: false }, // 해서 -> 하다
  { suffix: "\uc73c\ub824\uace0", reason: "intent", euConnect: true }, // 으려고
  { suffix: "\ub824\uace0", reason: "intent", directStem: true }, // 려고
  { suffix: "\uc73c\uba74\uc11c", reason: "simultaneous", euConnect: true }, // 으면서
  { suffix: "\uba74\uc11c", reason: "simultaneous", directStem: true }, // 면서
  { suffix: "\uc73c\ub2c8\uae4c", reason: "reason", euConnect: true }, // 으니까
  { suffix: "\ub2c8\uae4c", reason: "reason", directStem: true }, // 니까
  { suffix: "\uc73c\uba74", reason: "conditional", euConnect: true }, // 으면
  { suffix: "\uba74", reason: "conditional", directStem: true, euConnect: true }, // 면
  { suffix: "\uc9c0\ub9cc", reason: "contrast", directStem: true }, // 지만
  { suffix: "\ub294\ub370", reason: "background", directStem: true }, // 는데
  { suffix: "\uc740\ub370", reason: "background", euConnect: true }, // 은데
  { suffix: "\uc5b4\uc694", reason: "polite", vowelConnect: true }, // 어요
  { suffix: "\uc544\uc694", reason: "polite", vowelConnect: true }, // 아요
  { suffix: "\ud574\uc694", reason: "polite", directStem: false }, // 해요 -> 하다
  { suffix: "\ub124\uc694", reason: "exclamatory", directStem: true }, // 네요
  { suffix: "\uad70\uc694", reason: "exclamatory", directStem: true }, // 군요
  { suffix: "\uc9c0\uc694", reason: "confirmation", directStem: true }, // 지요
  { suffix: "\ub098\uc694", reason: "question", directStem: true }, // 나요
  { suffix: "\uc5b4", reason: "casual", vowelConnect: true }, // 어
  { suffix: "\uc544", reason: "casual", vowelConnect: true }, // 아
  { suffix: "\ud574", reason: "casual", directStem: false }, // 해 -> 하다
  { suffix: "\uace0", reason: "connective", directStem: true }, // 고
  { suffix: "\uae30", reason: "nominalizer", directStem: true }, // 기
  { suffix: "\ub294", reason: "present_modifier", directStem: true, euConnect: true }, // 는
  { suffix: "\uc740", reason: "past_modifier", euConnect: true }, // 은
  { suffix: "\uc744", reason: "future_modifier", euConnect: true }, // 을
  { suffix: "\uc694", reason: "polite", vowelConnect: true }, // 요 (coalesced stems like 가요, 와요, 예뻐요)
];

function addKoreanCandidate(
  map: Map<string, DeinflectionCandidate>,
  original: string,
  lemma: string,
  reasons: string[],
  score: number,
  posHint: string
): void {
  if (!lemma || lemma === original) return;
  const norm = normalizeLemmaKey(lemma);
  const existing = map.get(norm);
  if (!existing || score > existing.score) {
    map.set(norm, {
      term: lemma,
      normalizedTerm: norm,
      language: "ko",
      reasons,
      depth: reasons.length,
      score,
      posHint,
    });
  }
}

/**
 * Restores underlying dictionary stems from a vowel-connected or contracted Korean stem.
 * E.g. 먹 -> 먹다; 들 -> 듣다 (ㄷ-irreg); 고마워 -> 고맙다 (ㅂ-irreg); 갔 -> 가다; 예뻤 -> 예쁘다; 몰라 -> 모르다.
 */
function expandKoreanVowelStem(
  stem: string,
  reasons: string[],
  original: string,
  out: Map<string, DeinflectionCandidate>
): void {
  if (!stem) return;
  const lastChar = stem[stem.length - 1];
  const prefix = stem.slice(0, -1);
  const parts = decomposeHangul(lastChar);

  // Direct stem + 다 (e.g. 먹 + 어요 -> 먹다)
  addKoreanCandidate(out, original, `${stem}\ub2e4`, reasons, 94, "verb");

  if (!parts) return;

  // 1. ㄷ-irregular: 들 + 어요 -> 듣다, 걸 + 었어요 -> 걷다
  if (parts.jong === JONG_L) {
    const dChar = composeHangul(parts.cho, parts.jung, JONG_D);
    addKoreanCandidate(out, original, `${prefix}${dChar}\ub2e4`, [...reasons, "d_irregular"], 92, "verb");
  }

  // 2. ㅅ-irregular: 나 + 아요 -> 낫다, 지 + 어요 -> 짓다
  if (parts.jong === JONG_NONE) {
    const sChar = composeHangul(parts.cho, parts.jung, JONG_S);
    addKoreanCandidate(out, original, `${prefix}${sChar}\ub2e4`, [...reasons, "s_irregular"], 88, "verb");
  }

  // 3. ㅂ-irregular with 워/와 syllable: 고마워 -> 고맙다, 추워 -> 춥다, 아름다워 -> 아름답다, 도와 -> 돕다
  if (parts.cho === CHO_IEUNG && (parts.jung === JUNG_WO || parts.jung === JUNG_WA) && prefix.length >= 1) {
    const prevChar = prefix[prefix.length - 1];
    const prevParts = decomposeHangul(prevChar);
    if (prevParts && prevParts.jong === JONG_NONE) {
      const bChar = composeHangul(prevParts.cho, prevParts.jung, JONG_B);
      addKoreanCandidate(
        out,
        original,
        `${prefix.slice(0, -1)}${bChar}\ub2e4`,
        [...reasons, "b_irregular"],
        95,
        "adj"
      );
    }
  }

  // 4. 르-irregular: 몰라 -> 모르다, 빨라 -> 빠르다, 불러 -> 부르다, 달라 -> 다르다
  if (parts.cho === CHO_R && (parts.jung === JUNG_A || parts.jung === JUNG_EO) && prefix.length >= 1) {
    const prevChar = prefix[prefix.length - 1];
    const prevParts = decomposeHangul(prevChar);
    if (prevParts && prevParts.jong === JONG_L) {
      const barePrev = composeHangul(prevParts.cho, prevParts.jung, JONG_NONE);
      addKoreanCandidate(
        out,
        original,
        `${prefix.slice(0, -1)}${barePrev}\ub974\ub2e4`, // ~르다
        [...reasons, "reu_irregular"],
        95,
        "verb"
      );
    }
  }

  // 5. ㅡ-drop irregular: 예뻐 -> 예쁘다, 바빠 -> 바쁘다, 써 -> 쓰다, 커 -> 크다, 아파 -> 아프다
  if (parts.jong === JONG_NONE && (parts.jung === JUNG_EO || parts.jung === JUNG_A)) {
    const euChar = composeHangul(parts.cho, JUNG_EU, JONG_NONE);
    addKoreanCandidate(out, original, `${prefix}${euChar}\ub2e4`, [...reasons, "eu_drop"], 93, "adj");
  }

  // 6. Vowel coalescence: 와 -> 오다, 봐 -> 보다, 줘 -> 주다, 배워 -> 배우다, 마셔 -> 마시다, 돼 -> 되다, 해 -> 하다
  if (parts.jong === JONG_NONE) {
    if (parts.jung === JUNG_WA) {
      const oChar = composeHangul(parts.cho, JUNG_O, JONG_NONE);
      addKoreanCandidate(out, original, `${prefix}${oChar}\ub2e4`, reasons, 94, "verb");
    } else if (parts.jung === JUNG_WO) {
      const uChar = composeHangul(parts.cho, JUNG_U, JONG_NONE);
      addKoreanCandidate(out, original, `${prefix}${uChar}\ub2e4`, reasons, 93, "verb");
    } else if (parts.jung === JUNG_YEO) {
      const iChar = composeHangul(parts.cho, JUNG_I, JONG_NONE);
      addKoreanCandidate(out, original, `${prefix}${iChar}\ub2e4`, reasons, 94, "verb");
    } else if (parts.jung === JUNG_WAE) {
      const oeChar = composeHangul(parts.cho, JUNG_OE, JONG_NONE);
      addKoreanCandidate(out, original, `${prefix}${oeChar}\ub2e4`, reasons, 94, "verb");
    } else if (parts.jung === JUNG_AE) {
      if (parts.cho === CHO_H) {
        addKoreanCandidate(out, original, `${prefix}\ud558\ub2e4`, reasons, 96, "verb");
      }
      // ㅎ-irregular: 하얘 -> 하얗다, 파래 -> 파랗다, 그래 -> 그렇다
      const hA = composeHangul(parts.cho, JUNG_A, JONG_H);
      const hEo = composeHangul(parts.cho, JUNG_EO, JONG_H);
      addKoreanCandidate(out, original, `${prefix}${hA}\ub2e4`, [...reasons, "h_irregular"], 89, "adj");
      addKoreanCandidate(out, original, `${prefix}${hEo}\ub2e4`, [...reasons, "h_irregular"], 88, "adj");
    }
  }
}

function deinflectKorean(source: string): DeinflectionCandidate[] {
  const s = source.trim();
  const out = new Map<string, DeinflectionCandidate>();
  if (s.length < 2) return [];

  // A. Check contracted past tense inside the stem before final ending:
  //    e.g. 갔어요 (갔 + 어요), 왔어요 (왔 + 어요), 예뻤어 (예뻤 + 어), 추웠어요 (추웠 + 어요),
  //    봤습니다 (봤 + 습니다), 마셨어 (마셨 + 어), 빨랐어요 (빨랐 + 어요), 썼어요 (썼 + 어요)
  const pastTails: ReadonlyArray<{ tail: string; reason: string }> = [
    { tail: "\uc2b5\ub2c8\ub2e4", reason: "formal_past" }, // 습니다
    { tail: "\uc2b5\ub2c8\uae4c", reason: "formal_past" }, // 습니까
    { tail: "\uc5b4\uc694", reason: "polite_past" }, // 어요
    { tail: "\uc5b4", reason: "past" }, // 어
    { tail: "\ub2e4", reason: "past" }, // 다
    { tail: "\uc9c0\ub9cc", reason: "past_contrast" }, // 지만
    { tail: "\ub294\ub370", reason: "past_background" }, // 는데
  ];

  for (const { tail, reason } of pastTails) {
    if (!s.endsWith(tail) || s.length <= tail.length) continue;
    const beforeTail = s.slice(0, s.length - tail.length);
    const lastCh = beforeTail[beforeTail.length - 1];
    const parts = decomposeHangul(lastCh);
    if (parts && parts.jong === JONG_SS) {
      const bareLast = composeHangul(parts.cho, parts.jung, JONG_NONE);
      const bareStem = beforeTail.slice(0, -1) + bareLast;
      // Expand vowel-contracted stem (갔 -> 가 -> 가다, 예뻤 -> 예뻐 -> 예쁘다, 추웠 -> 추워 -> 춥다, 빨랐 -> 빨라 -> 빠르다, 마셨 -> 마셔 -> 마시다)
      expandKoreanVowelStem(bareStem, [reason], s, out);
    }
  }

  // B. Check ㅂ니다 / ㅂ니까 formal polite endings fused into the previous syllable (갑니다 -> 가다, 합니다 -> 하다, 예쁩니다 -> 예쁘다)
  for (const { tail, reason } of [
    { tail: "\ub2c8\ub2e4", reason: "formal_polite" },
    { tail: "\ub2c8\uae4c", reason: "formal_question" },
  ]) {
    if (s.endsWith(tail) && s.length > tail.length) {
      const before = s.slice(0, s.length - tail.length);
      const lastCh = before[before.length - 1];
      const parts = decomposeHangul(lastCh);
      if (parts && parts.jong === JONG_B) {
        const bare = before.slice(0, -1) + composeHangul(parts.cho, parts.jung, JONG_NONE);
        addKoreanCandidate(out, s, `${bare}\ub2e4`, [reason], 95, "verb");
        // Also ㄹ-drop before ㅂ니다 (삽니다 -> 살다, 압니다 -> 알다)
        const withL = before.slice(0, -1) + composeHangul(parts.cho, parts.jung, JONG_L);
        addKoreanCandidate(out, s, `${withL}\ub2e4`, [reason, "l_drop"], 90, "verb");
      }
    }
  }

  // C. Check standard endings table
  for (const rule of KOREAN_ENDINGS) {
    if (!s.endsWith(rule.suffix) || s.length <= rule.suffix.length) continue;
    const stem = s.slice(0, s.length - rule.suffix.length);
    if (!stem) continue;

    // Special 하다 contractions (했어요, 했습니다, 했어, 했다, 해요, 해서, 해)
    if (
      rule.suffix.startsWith("\ud588") ||
      rule.suffix.startsWith("\ud574")
    ) {
      addKoreanCandidate(out, s, `${stem}\ud558\ub2e4`, [rule.reason], 96, "verb");
      continue;
    }

    if (rule.directStem) {
      addKoreanCandidate(out, s, `${stem}\ub2e4`, [rule.reason], 94, "verb");
      // ㄹ-drop before 는/세요/면/니 (사는 -> 살다, 아세요 -> 알다, 만드는 -> 만들다)
      const lastParts = decomposeHangul(stem[stem.length - 1]);
      if (lastParts && lastParts.jong === JONG_NONE) {
        const withL = stem.slice(0, -1) + composeHangul(lastParts.cho, lastParts.jung, JONG_L);
        addKoreanCandidate(out, s, `${withL}\ub2e4`, [rule.reason, "l_drop"], 91, "verb");
      }
    }

    if (rule.euConnect) {
      addKoreanCandidate(out, s, `${stem}\ub2e4`, [rule.reason], 93, "verb");
      // ㅂ/ㄷ/ㅅ irregular before (으)-endings (추우면 -> 춥다, 들으면 -> 듣다, 나으면 -> 낫다)
      const lastParts = decomposeHangul(stem[stem.length - 1]);
      if (lastParts) {
        if (lastParts.jong === JONG_L) {
          const dChar = composeHangul(lastParts.cho, lastParts.jung, JONG_D);
          addKoreanCandidate(out, s, `${stem.slice(0, -1)}${dChar}\ub2e4`, [rule.reason, "d_irregular"], 91, "verb");
        }
        if (lastParts.jong === JONG_NONE && stem.endsWith("\uc6b0") && stem.length >= 2) {
          const prevParts = decomposeHangul(stem[stem.length - 2]);
          if (prevParts && prevParts.jong === JONG_NONE) {
            const bChar = composeHangul(prevParts.cho, prevParts.jung, JONG_B);
            addKoreanCandidate(
              out,
              s,
              `${stem.slice(0, -2)}${bChar}\ub2e4`,
              [rule.reason, "b_irregular"],
              92,
              "adj"
            );
          }
        }
      }
    }

    if (rule.vowelConnect) {
      expandKoreanVowelStem(stem, [rule.reason], s, out);
    }
  }

  // D. Single-character coalesced casual forms (e.g. "가", "와", "봐", "해", "써", "줘")
  if (s.length >= 1) {
    const lastParts = decomposeHangul(s[s.length - 1]);
    if (lastParts && lastParts.jong === JONG_NONE) {
      if (lastParts.jung === JUNG_AE && lastParts.cho === CHO_H) {
        addKoreanCandidate(out, s, `${s.slice(0, -1)}\ud558\ub2e4`, ["casual"], 92, "verb");
      } else if (lastParts.jung === JUNG_WA || lastParts.jung === JUNG_WO || lastParts.jung === JUNG_YEO) {
        expandKoreanVowelStem(s, ["casual"], s, out);
      }
    }
    // Past/future modifier fused into final syllable: ㄴ / ㄹ batchim (간 -> 가다, 예쁜 -> 예쁘다, 갈 -> 가다)
    if (lastParts && (lastParts.jong === JONG_N || lastParts.jong === JONG_L) && s.length >= 2) {
      const bare = s.slice(0, -1) + composeHangul(lastParts.cho, lastParts.jung, JONG_NONE);
      addKoreanCandidate(
        out,
        s,
        `${bare}\ub2e4`,
        [lastParts.jong === JONG_N ? "past_modifier" : "future_modifier"],
        86,
        "verb"
      );
    }
  }

  // E. Noun particle stripping (학교에서 -> 학교, 한국어를 -> 한국어)
  for (const { suffix, reason } of KOREAN_NOUN_PARTICLES) {
    if (s.endsWith(suffix) && s.length > suffix.length) {
      const nounStem = s.slice(0, s.length - suffix.length);
      if (nounStem.length >= 1 && HANGUL_RE.test(nounStem)) {
        addKoreanCandidate(out, s, nounStem, [reason], 88, "noun");
      }
    }
  }

  return Array.from(out.values());
}

// ---------------------------------------------------------------------------
// 3. Latin / Romance (PT / ES / FR / IT) & English Lemmatizer
// ---------------------------------------------------------------------------

interface IrregularEntry {
  lemma: string;
  lang: DeinflectionLanguage;
  reason: string;
  pos?: string;
}

const LATIN_IRREGULARS: Readonly<Record<string, readonly IrregularEntry[]>> = {
  // Portuguese high-frequency irregulars
  sou: [{ lemma: "ser", lang: "pt", reason: "irregular_present", pos: "verb" }],
  es: [
    { lemma: "ser", lang: "pt", reason: "irregular_present", pos: "verb" },
    { lemma: "ser", lang: "es", reason: "irregular_present", pos: "verb" },
  ],
  somos: [
    { lemma: "ser", lang: "pt", reason: "irregular_present", pos: "verb" },
    { lemma: "ser", lang: "es", reason: "irregular_present", pos: "verb" },
  ],
  sao: [{ lemma: "ser", lang: "pt", reason: "irregular_present", pos: "verb" }],
  era: [
    { lemma: "ser", lang: "pt", reason: "irregular_imperfect", pos: "verb" },
    { lemma: "ser", lang: "es", reason: "irregular_imperfect", pos: "verb" },
  ],
  eram: [{ lemma: "ser", lang: "pt", reason: "irregular_imperfect", pos: "verb" }],
  fui: [
    { lemma: "ser", lang: "pt", reason: "irregular_past", pos: "verb" },
    { lemma: "ir", lang: "pt", reason: "irregular_past", pos: "verb" },
  ],
  foi: [
    { lemma: "ser", lang: "pt", reason: "irregular_past", pos: "verb" },
    { lemma: "ir", lang: "pt", reason: "irregular_past", pos: "verb" },
  ],
  foram: [
    { lemma: "ser", lang: "pt", reason: "irregular_past", pos: "verb" },
    { lemma: "ir", lang: "pt", reason: "irregular_past", pos: "verb" },
  ],
  seja: [{ lemma: "ser", lang: "pt", reason: "subjunctive", pos: "verb" }],
  sejam: [{ lemma: "ser", lang: "pt", reason: "subjunctive", pos: "verb" }],
  sido: [{ lemma: "ser", lang: "pt", reason: "participle", pos: "verb" }],
  estou: [{ lemma: "estar", lang: "pt", reason: "irregular_present", pos: "verb" }],
  esta: [{ lemma: "estar", lang: "pt", reason: "irregular_present", pos: "verb" }],
  estao: [{ lemma: "estar", lang: "pt", reason: "irregular_present", pos: "verb" }],
  estive: [{ lemma: "estar", lang: "pt", reason: "irregular_past", pos: "verb" }],
  esteve: [{ lemma: "estar", lang: "pt", reason: "irregular_past", pos: "verb" }],
  estiveram: [{ lemma: "estar", lang: "pt", reason: "irregular_past", pos: "verb" }],
  tenho: [{ lemma: "ter", lang: "pt", reason: "irregular_present", pos: "verb" }],
  tem: [{ lemma: "ter", lang: "pt", reason: "irregular_present", pos: "verb" }],
  tive: [{ lemma: "ter", lang: "pt", reason: "irregular_past", pos: "verb" }],
  teve: [{ lemma: "ter", lang: "pt", reason: "irregular_past", pos: "verb" }],
  tiveram: [{ lemma: "ter", lang: "pt", reason: "irregular_past", pos: "verb" }],
  tinha: [{ lemma: "ter", lang: "pt", reason: "irregular_imperfect", pos: "verb" }],
  tinham: [{ lemma: "ter", lang: "pt", reason: "irregular_imperfect", pos: "verb" }],
  faco: [{ lemma: "fazer", lang: "pt", reason: "irregular_present", pos: "verb" }],
  faz: [{ lemma: "fazer", lang: "pt", reason: "irregular_present", pos: "verb" }],
  fiz: [{ lemma: "fazer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  fez: [{ lemma: "fazer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  fizemos: [{ lemma: "fazer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  fizeram: [{ lemma: "fazer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  feito: [{ lemma: "fazer", lang: "pt", reason: "participle", pos: "verb" }],
  feita: [{ lemma: "fazer", lang: "pt", reason: "participle", pos: "verb" }],
  digo: [{ lemma: "dizer", lang: "pt", reason: "irregular_present", pos: "verb" }],
  disse: [{ lemma: "dizer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  disseram: [{ lemma: "dizer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  dito: [{ lemma: "dizer", lang: "pt", reason: "participle", pos: "verb" }],
  vou: [{ lemma: "ir", lang: "pt", reason: "irregular_present", pos: "verb" }],
  vai: [{ lemma: "ir", lang: "pt", reason: "irregular_present", pos: "verb" }],
  vamos: [
    { lemma: "ir", lang: "pt", reason: "irregular_present", pos: "verb" },
    { lemma: "ir", lang: "es", reason: "irregular_present", pos: "verb" },
  ],
  vao: [{ lemma: "ir", lang: "pt", reason: "irregular_present", pos: "verb" }],
  indo: [{ lemma: "ir", lang: "pt", reason: "gerund", pos: "verb" }],
  vim: [{ lemma: "vir", lang: "pt", reason: "irregular_past", pos: "verb" }],
  veio: [{ lemma: "vir", lang: "pt", reason: "irregular_past", pos: "verb" }],
  vieram: [{ lemma: "vir", lang: "pt", reason: "irregular_past", pos: "verb" }],
  vindo: [{ lemma: "vir", lang: "pt", reason: "gerund", pos: "verb" }],
  posso: [{ lemma: "poder", lang: "pt", reason: "irregular_present", pos: "verb" }],
  pude: [{ lemma: "poder", lang: "pt", reason: "irregular_past", pos: "verb" }],
  pode: [{ lemma: "poder", lang: "pt", reason: "irregular_past", pos: "verb" }],
  puderam: [{ lemma: "poder", lang: "pt", reason: "irregular_past", pos: "verb" }],
  trouxe: [{ lemma: "trazer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  trouxeram: [{ lemma: "trazer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  pus: [{ lemma: "p\u00f4r", lang: "pt", reason: "irregular_past", pos: "verb" }],
  pos: [{ lemma: "p\u00f4r", lang: "pt", reason: "irregular_past", pos: "verb" }],
  posto: [{ lemma: "p\u00f4r", lang: "pt", reason: "participle", pos: "verb" }],
  pondo: [{ lemma: "p\u00f4r", lang: "pt", reason: "gerund", pos: "verb" }],
  sei: [{ lemma: "saber", lang: "pt", reason: "irregular_present", pos: "verb" }],
  soube: [{ lemma: "saber", lang: "pt", reason: "irregular_past", pos: "verb" }],
  quis: [{ lemma: "querer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  quiseram: [{ lemma: "querer", lang: "pt", reason: "irregular_past", pos: "verb" }],
  visto: [{ lemma: "ver", lang: "pt", reason: "participle", pos: "verb" }],
  escrito: [{ lemma: "escrever", lang: "pt", reason: "participle", pos: "verb" }],
  aberto: [{ lemma: "abrir", lang: "pt", reason: "participle", pos: "verb" }],

  // Spanish irregulars
  fue: [
    { lemma: "ser", lang: "es", reason: "irregular_past", pos: "verb" },
    { lemma: "ir", lang: "es", reason: "irregular_past", pos: "verb" },
  ],
  fueron: [
    { lemma: "ser", lang: "es", reason: "irregular_past", pos: "verb" },
    { lemma: "ir", lang: "es", reason: "irregular_past", pos: "verb" },
  ],
  hice: [{ lemma: "hacer", lang: "es", reason: "irregular_past", pos: "verb" }],
  hizo: [{ lemma: "hacer", lang: "es", reason: "irregular_past", pos: "verb" }],
  hicieron: [{ lemma: "hacer", lang: "es", reason: "irregular_past", pos: "verb" }],
  hecho: [{ lemma: "hacer", lang: "es", reason: "participle", pos: "verb" }],
  dijo: [{ lemma: "decir", lang: "es", reason: "irregular_past", pos: "verb" }],
  dijeron: [{ lemma: "decir", lang: "es", reason: "irregular_past", pos: "verb" }],
  dicho: [{ lemma: "decir", lang: "es", reason: "participle", pos: "verb" }],
  tuve: [{ lemma: "tener", lang: "es", reason: "irregular_past", pos: "verb" }],
  tuvo: [{ lemma: "tener", lang: "es", reason: "irregular_past", pos: "verb" }],
  tuvieron: [{ lemma: "tener", lang: "es", reason: "irregular_past", pos: "verb" }],
  pudo: [{ lemma: "poder", lang: "es", reason: "irregular_past", pos: "verb" }],
  pudieron: [{ lemma: "poder", lang: "es", reason: "irregular_past", pos: "verb" }],
  supo: [{ lemma: "saber", lang: "es", reason: "irregular_past", pos: "verb" }],
  leyendo: [{ lemma: "leer", lang: "es", reason: "gerund", pos: "verb" }],
  yendo: [{ lemma: "ir", lang: "es", reason: "gerund", pos: "verb" }],

  // French irregulars
  suis: [{ lemma: "\u00eatre", lang: "fr", reason: "irregular_present", pos: "verb" }],
  etais: [{ lemma: "\u00eatre", lang: "fr", reason: "irregular_imperfect", pos: "verb" }],
  etait: [{ lemma: "\u00eatre", lang: "fr", reason: "irregular_imperfect", pos: "verb" }],
  ete: [{ lemma: "\u00eatre", lang: "fr", reason: "participle", pos: "verb" }],
  etant: [{ lemma: "\u00eatre", lang: "fr", reason: "gerund", pos: "verb" }],
  avait: [{ lemma: "avoir", lang: "fr", reason: "irregular_imperfect", pos: "verb" }],
  eu: [{ lemma: "avoir", lang: "fr", reason: "participle", pos: "verb" }],
  vais: [{ lemma: "aller", lang: "fr", reason: "irregular_present", pos: "verb" }],
  allait: [{ lemma: "aller", lang: "fr", reason: "irregular_imperfect", pos: "verb" }],
  fait: [{ lemma: "faire", lang: "fr", reason: "participle", pos: "verb" }],
  faisait: [{ lemma: "faire", lang: "fr", reason: "irregular_imperfect", pos: "verb" }],
  peux: [{ lemma: "pouvoir", lang: "fr", reason: "irregular_present", pos: "verb" }],
  pouvait: [{ lemma: "pouvoir", lang: "fr", reason: "irregular_imperfect", pos: "verb" }],
  chevaux: [{ lemma: "cheval", lang: "fr", reason: "plural", pos: "noun" }],

  // Italian irregulars
  sono: [{ lemma: "essere", lang: "it", reason: "irregular_present", pos: "verb" }],
  stato: [{ lemma: "essere", lang: "it", reason: "participle", pos: "verb" }],
  avuto: [{ lemma: "avere", lang: "it", reason: "participle", pos: "verb" }],
  faccio: [{ lemma: "fare", lang: "it", reason: "irregular_present", pos: "verb" }],
  fatto: [{ lemma: "fare", lang: "it", reason: "participle", pos: "verb" }],
  vado: [{ lemma: "andare", lang: "it", reason: "irregular_present", pos: "verb" }],

  // English irregular verbs, nouns & comparatives
  am: [{ lemma: "be", lang: "en", reason: "irregular_present", pos: "verb" }],
  is: [{ lemma: "be", lang: "en", reason: "irregular_present", pos: "verb" }],
  are: [{ lemma: "be", lang: "en", reason: "irregular_present", pos: "verb" }],
  was: [{ lemma: "be", lang: "en", reason: "irregular_past", pos: "verb" }],
  were: [{ lemma: "be", lang: "en", reason: "irregular_past", pos: "verb" }],
  been: [{ lemma: "be", lang: "en", reason: "participle", pos: "verb" }],
  went: [{ lemma: "go", lang: "en", reason: "irregular_past", pos: "verb" }],
  gone: [{ lemma: "go", lang: "en", reason: "participle", pos: "verb" }],
  ate: [{ lemma: "eat", lang: "en", reason: "irregular_past", pos: "verb" }],
  eaten: [{ lemma: "eat", lang: "en", reason: "participle", pos: "verb" }],
  ran: [{ lemma: "run", lang: "en", reason: "irregular_past", pos: "verb" }],
  wrote: [{ lemma: "write", lang: "en", reason: "irregular_past", pos: "verb" }],
  written: [{ lemma: "write", lang: "en", reason: "participle", pos: "verb" }],
  spoke: [{ lemma: "speak", lang: "en", reason: "irregular_past", pos: "verb" }],
  spoken: [{ lemma: "speak", lang: "en", reason: "participle", pos: "verb" }],
  took: [{ lemma: "take", lang: "en", reason: "irregular_past", pos: "verb" }],
  taken: [{ lemma: "take", lang: "en", reason: "participle", pos: "verb" }],
  gave: [{ lemma: "give", lang: "en", reason: "irregular_past", pos: "verb" }],
  given: [{ lemma: "give", lang: "en", reason: "participle", pos: "verb" }],
  saw: [{ lemma: "see", lang: "en", reason: "irregular_past", pos: "verb" }],
  seen: [{ lemma: "see", lang: "en", reason: "participle", pos: "verb" }],
  came: [{ lemma: "come", lang: "en", reason: "irregular_past", pos: "verb" }],
  knew: [{ lemma: "know", lang: "en", reason: "irregular_past", pos: "verb" }],
  known: [{ lemma: "know", lang: "en", reason: "participle", pos: "verb" }],
  thought: [{ lemma: "think", lang: "en", reason: "irregular_past", pos: "verb" }],
  bought: [{ lemma: "buy", lang: "en", reason: "irregular_past", pos: "verb" }],
  brought: [{ lemma: "bring", lang: "en", reason: "irregular_past", pos: "verb" }],
  taught: [{ lemma: "teach", lang: "en", reason: "irregular_past", pos: "verb" }],
  caught: [{ lemma: "catch", lang: "en", reason: "irregular_past", pos: "verb" }],
  made: [{ lemma: "make", lang: "en", reason: "irregular_past", pos: "verb" }],
  said: [{ lemma: "say", lang: "en", reason: "irregular_past", pos: "verb" }],
  found: [{ lemma: "find", lang: "en", reason: "irregular_past", pos: "verb" }],
  told: [{ lemma: "tell", lang: "en", reason: "irregular_past", pos: "verb" }],
  felt: [{ lemma: "feel", lang: "en", reason: "irregular_past", pos: "verb" }],
  left: [{ lemma: "leave", lang: "en", reason: "irregular_past", pos: "verb" }],
  kept: [{ lemma: "keep", lang: "en", reason: "irregular_past", pos: "verb" }],
  slept: [{ lemma: "sleep", lang: "en", reason: "irregular_past", pos: "verb" }],
  began: [{ lemma: "begin", lang: "en", reason: "irregular_past", pos: "verb" }],
  begun: [{ lemma: "begin", lang: "en", reason: "participle", pos: "verb" }],
  drank: [{ lemma: "drink", lang: "en", reason: "irregular_past", pos: "verb" }],
  drunk: [{ lemma: "drink", lang: "en", reason: "participle", pos: "verb" }],
  sang: [{ lemma: "sing", lang: "en", reason: "irregular_past", pos: "verb" }],
  sung: [{ lemma: "sing", lang: "en", reason: "participle", pos: "verb" }],
  broke: [{ lemma: "break", lang: "en", reason: "irregular_past", pos: "verb" }],
  broken: [{ lemma: "break", lang: "en", reason: "participle", pos: "verb" }],
  chose: [{ lemma: "choose", lang: "en", reason: "irregular_past", pos: "verb" }],
  chosen: [{ lemma: "choose", lang: "en", reason: "participle", pos: "verb" }],
  drove: [{ lemma: "drive", lang: "en", reason: "irregular_past", pos: "verb" }],
  driven: [{ lemma: "drive", lang: "en", reason: "participle", pos: "verb" }],
  fell: [{ lemma: "fall", lang: "en", reason: "irregular_past", pos: "verb" }],
  fallen: [{ lemma: "fall", lang: "en", reason: "participle", pos: "verb" }],
  flew: [{ lemma: "fly", lang: "en", reason: "irregular_past", pos: "verb" }],
  flown: [{ lemma: "fly", lang: "en", reason: "participle", pos: "verb" }],
  grew: [{ lemma: "grow", lang: "en", reason: "irregular_past", pos: "verb" }],
  grown: [{ lemma: "grow", lang: "en", reason: "participle", pos: "verb" }],
  had: [{ lemma: "have", lang: "en", reason: "irregular_past", pos: "verb" }],
  has: [{ lemma: "have", lang: "en", reason: "irregular_present", pos: "verb" }],
  did: [{ lemma: "do", lang: "en", reason: "irregular_past", pos: "verb" }],
  does: [{ lemma: "do", lang: "en", reason: "irregular_present", pos: "verb" }],
  done: [{ lemma: "do", lang: "en", reason: "participle", pos: "verb" }],
  built: [{ lemma: "build", lang: "en", reason: "irregular_past", pos: "verb" }],
  sent: [{ lemma: "send", lang: "en", reason: "irregular_past", pos: "verb" }],
  spent: [{ lemma: "spend", lang: "en", reason: "irregular_past", pos: "verb" }],
  heard: [{ lemma: "hear", lang: "en", reason: "irregular_past", pos: "verb" }],
  held: [{ lemma: "hold", lang: "en", reason: "irregular_past", pos: "verb" }],
  understood: [{ lemma: "understand", lang: "en", reason: "irregular_past", pos: "verb" }],
  better: [{ lemma: "good", lang: "en", reason: "comparative", pos: "adj" }],
  best: [{ lemma: "good", lang: "en", reason: "superlative", pos: "adj" }],
  worse: [{ lemma: "bad", lang: "en", reason: "comparative", pos: "adj" }],
  worst: [{ lemma: "bad", lang: "en", reason: "superlative", pos: "adj" }],
  children: [{ lemma: "child", lang: "en", reason: "plural", pos: "noun" }],
  people: [{ lemma: "person", lang: "en", reason: "plural", pos: "noun" }],
  men: [{ lemma: "man", lang: "en", reason: "plural", pos: "noun" }],
  women: [{ lemma: "woman", lang: "en", reason: "plural", pos: "noun" }],
  mice: [{ lemma: "mouse", lang: "en", reason: "plural", pos: "noun" }],
  teeth: [{ lemma: "tooth", lang: "en", reason: "plural", pos: "noun" }],
  feet: [{ lemma: "foot", lang: "en", reason: "plural", pos: "noun" }],
};

interface SuffixRule {
  suffix: string;
  replace: string;
  minStem: number;
  lang: DeinflectionLanguage;
  reason: string;
  score: number;
  pos: string;
}

const ROMANCE_SUFFIX_RULES: readonly SuffixRule[] = [
  // ---- Portuguese ----
  // Gerunds (correndo -> correr, falando -> falar, partindo -> partir, propondo -> propor)
  { suffix: "ando", replace: "ar", minStem: 2, lang: "pt", reason: "gerund", score: 95, pos: "verb" },
  { suffix: "endo", replace: "er", minStem: 2, lang: "pt", reason: "gerund", score: 95, pos: "verb" },
  { suffix: "indo", replace: "ir", minStem: 2, lang: "pt", reason: "gerund", score: 94, pos: "verb" },
  { suffix: "ondo", replace: "or", minStem: 2, lang: "pt", reason: "gerund", score: 92, pos: "verb" },
  // Participles
  { suffix: "ados", replace: "ar", minStem: 2, lang: "pt", reason: "participle", score: 92, pos: "verb" },
  { suffix: "adas", replace: "ar", minStem: 2, lang: "pt", reason: "participle", score: 92, pos: "verb" },
  { suffix: "ado", replace: "ar", minStem: 2, lang: "pt", reason: "participle", score: 93, pos: "verb" },
  { suffix: "ada", replace: "ar", minStem: 2, lang: "pt", reason: "participle", score: 92, pos: "verb" },
  { suffix: "idos", replace: "er", minStem: 2, lang: "pt", reason: "participle", score: 91, pos: "verb" },
  { suffix: "idos", replace: "ir", minStem: 2, lang: "pt", reason: "participle", score: 90, pos: "verb" },
  { suffix: "idas", replace: "er", minStem: 2, lang: "pt", reason: "participle", score: 91, pos: "verb" },
  { suffix: "idas", replace: "ir", minStem: 2, lang: "pt", reason: "participle", score: 90, pos: "verb" },
  { suffix: "ido", replace: "er", minStem: 2, lang: "pt", reason: "participle", score: 92, pos: "verb" },
  { suffix: "ido", replace: "ir", minStem: 2, lang: "pt", reason: "participle", score: 91, pos: "verb" },
  { suffix: "ida", replace: "er", minStem: 2, lang: "pt", reason: "participle", score: 91, pos: "verb" },
  { suffix: "ida", replace: "ir", minStem: 2, lang: "pt", reason: "participle", score: 90, pos: "verb" },
  // Imperfect, preterite, future, conditional, subjunctive (matched on folded lowercase)
  { suffix: "avamos", replace: "ar", minStem: 2, lang: "pt", reason: "imperfect", score: 95, pos: "verb" },
  { suffix: "avam", replace: "ar", minStem: 2, lang: "pt", reason: "imperfect", score: 94, pos: "verb" },
  { suffix: "avas", replace: "ar", minStem: 2, lang: "pt", reason: "imperfect", score: 93, pos: "verb" },
  { suffix: "ava", replace: "ar", minStem: 2, lang: "pt", reason: "imperfect", score: 94, pos: "verb" },
  { suffix: "iamos", replace: "er", minStem: 2, lang: "pt", reason: "imperfect", score: 92, pos: "verb" },
  { suffix: "iamos", replace: "ir", minStem: 2, lang: "pt", reason: "imperfect", score: 91, pos: "verb" },
  { suffix: "iam", replace: "er", minStem: 2, lang: "pt", reason: "imperfect", score: 91, pos: "verb" },
  { suffix: "iam", replace: "ir", minStem: 2, lang: "pt", reason: "imperfect", score: 90, pos: "verb" },
  { suffix: "aram", replace: "ar", minStem: 2, lang: "pt", reason: "past", score: 94, pos: "verb" },
  { suffix: "aste", replace: "ar", minStem: 2, lang: "pt", reason: "past", score: 93, pos: "verb" },
  { suffix: "astes", replace: "ar", minStem: 2, lang: "pt", reason: "past", score: 93, pos: "verb" },
  { suffix: "amos", replace: "ar", minStem: 2, lang: "pt", reason: "present_past", score: 93, pos: "verb" },
  { suffix: "ou", replace: "ar", minStem: 2, lang: "pt", reason: "past", score: 93, pos: "verb" },
  { suffix: "ei", replace: "ar", minStem: 2, lang: "pt", reason: "past", score: 91, pos: "verb" },
  { suffix: "eram", replace: "er", minStem: 2, lang: "pt", reason: "past", score: 94, pos: "verb" },
  { suffix: "este", replace: "er", minStem: 2, lang: "pt", reason: "past", score: 92, pos: "verb" },
  { suffix: "emos", replace: "er", minStem: 2, lang: "pt", reason: "present_past", score: 92, pos: "verb" },
  { suffix: "eu", replace: "er", minStem: 2, lang: "pt", reason: "past", score: 93, pos: "verb" },
  { suffix: "iram", replace: "ir", minStem: 2, lang: "pt", reason: "past", score: 93, pos: "verb" },
  { suffix: "iste", replace: "ir", minStem: 2, lang: "pt", reason: "past", score: 92, pos: "verb" },
  { suffix: "imos", replace: "ir", minStem: 2, lang: "pt", reason: "present_past", score: 92, pos: "verb" },
  { suffix: "iu", replace: "ir", minStem: 2, lang: "pt", reason: "past", score: 92, pos: "verb" },
  { suffix: "aria", replace: "ar", minStem: 2, lang: "pt", reason: "conditional", score: 93, pos: "verb" },
  { suffix: "ariam", replace: "ar", minStem: 2, lang: "pt", reason: "conditional", score: 93, pos: "verb" },
  { suffix: "arei", replace: "ar", minStem: 2, lang: "pt", reason: "future", score: 93, pos: "verb" },
  { suffix: "arao", replace: "ar", minStem: 2, lang: "pt", reason: "future", score: 93, pos: "verb" },
  { suffix: "eria", replace: "er", minStem: 2, lang: "pt", reason: "conditional", score: 93, pos: "verb" },
  { suffix: "erei", replace: "er", minStem: 2, lang: "pt", reason: "future", score: 93, pos: "verb" },
  { suffix: "iria", replace: "ir", minStem: 2, lang: "pt", reason: "conditional", score: 93, pos: "verb" },
  { suffix: "irei", replace: "ir", minStem: 2, lang: "pt", reason: "future", score: 93, pos: "verb" },
  { suffix: "assem", replace: "ar", minStem: 2, lang: "pt", reason: "subjunctive", score: 94, pos: "verb" },
  { suffix: "asse", replace: "ar", minStem: 2, lang: "pt", reason: "subjunctive", score: 94, pos: "verb" },
  { suffix: "essem", replace: "er", minStem: 2, lang: "pt", reason: "subjunctive", score: 94, pos: "verb" },
  { suffix: "esse", replace: "er", minStem: 2, lang: "pt", reason: "subjunctive", score: 93, pos: "verb" },
  { suffix: "issem", replace: "ir", minStem: 2, lang: "pt", reason: "subjunctive", score: 93, pos: "verb" },
  { suffix: "isse", replace: "ir", minStem: 2, lang: "pt", reason: "subjunctive", score: 93, pos: "verb" },
  // Portuguese noun/adj plurals & diminutives
  { suffix: "oes", replace: "\u00e3o", minStem: 2, lang: "pt", reason: "plural", score: 94, pos: "noun" },
  { suffix: "aes", replace: "\u00e3o", minStem: 1, lang: "pt", reason: "plural", score: 92, pos: "noun" },
  { suffix: "aos", replace: "\u00e3o", minStem: 1, lang: "pt", reason: "plural", score: 91, pos: "noun" },
  { suffix: "ais", replace: "al", minStem: 2, lang: "pt", reason: "plural", score: 90, pos: "noun" },
  { suffix: "eis", replace: "el", minStem: 2, lang: "pt", reason: "plural", score: 90, pos: "noun" },
  { suffix: "ois", replace: "ol", minStem: 2, lang: "pt", reason: "plural", score: 90, pos: "noun" },
  { suffix: "ns", replace: "m", minStem: 2, lang: "pt", reason: "plural", score: 91, pos: "noun" },
  { suffix: "inhos", replace: "o", minStem: 2, lang: "pt", reason: "diminutive", score: 88, pos: "noun" },
  { suffix: "inhas", replace: "a", minStem: 2, lang: "pt", reason: "diminutive", score: 88, pos: "noun" },
  { suffix: "inho", replace: "o", minStem: 2, lang: "pt", reason: "diminutive", score: 88, pos: "noun" },
  { suffix: "inha", replace: "a", minStem: 2, lang: "pt", reason: "diminutive", score: 88, pos: "noun" },
  { suffix: "mente", replace: "", minStem: 3, lang: "pt", reason: "adverbial", score: 87, pos: "adj" },

  // ---- Spanish ----
  { suffix: "iendo", replace: "er", minStem: 2, lang: "es", reason: "gerund", score: 95, pos: "verb" },
  { suffix: "iendo", replace: "ir", minStem: 2, lang: "es", reason: "gerund", score: 94, pos: "verb" },
  { suffix: "yendo", replace: "er", minStem: 2, lang: "es", reason: "gerund", score: 93, pos: "verb" },
  { suffix: "yendo", replace: "ir", minStem: 2, lang: "es", reason: "gerund", score: 92, pos: "verb" },
  { suffix: "abamos", replace: "ar", minStem: 2, lang: "es", reason: "imperfect", score: 94, pos: "verb" },
  { suffix: "aban", replace: "ar", minStem: 2, lang: "es", reason: "imperfect", score: 93, pos: "verb" },
  { suffix: "aba", replace: "ar", minStem: 2, lang: "es", reason: "imperfect", score: 93, pos: "verb" },
  { suffix: "aron", replace: "ar", minStem: 2, lang: "es", reason: "past", score: 94, pos: "verb" },
  { suffix: "ieron", replace: "er", minStem: 2, lang: "es", reason: "past", score: 94, pos: "verb" },
  { suffix: "ieron", replace: "ir", minStem: 2, lang: "es", reason: "past", score: 93, pos: "verb" },
  { suffix: "ces", replace: "z", minStem: 2, lang: "es", reason: "plural", score: 92, pos: "noun" },

  // ---- French ----
  { suffix: "eais", replace: "er", minStem: 2, lang: "fr", reason: "imperfect", score: 95, pos: "verb" }, // mangeais -> manger
  { suffix: "eait", replace: "er", minStem: 2, lang: "fr", reason: "imperfect", score: 95, pos: "verb" },
  { suffix: "eaient", replace: "er", minStem: 2, lang: "fr", reason: "imperfect", score: 95, pos: "verb" },
  { suffix: "ais", replace: "er", minStem: 2, lang: "fr", reason: "imperfect", score: 93, pos: "verb" },
  { suffix: "ait", replace: "er", minStem: 2, lang: "fr", reason: "imperfect", score: 93, pos: "verb" },
  { suffix: "aient", replace: "er", minStem: 2, lang: "fr", reason: "imperfect", score: 93, pos: "verb" },
  { suffix: "ions", replace: "er", minStem: 2, lang: "fr", reason: "imperfect", score: 91, pos: "verb" },
  { suffix: "iez", replace: "er", minStem: 2, lang: "fr", reason: "imperfect", score: 91, pos: "verb" },
  { suffix: "issons", replace: "ir", minStem: 2, lang: "fr", reason: "present", score: 94, pos: "verb" },
  { suffix: "issez", replace: "ir", minStem: 2, lang: "fr", reason: "present", score: 94, pos: "verb" },
  { suffix: "issent", replace: "ir", minStem: 2, lang: "fr", reason: "present", score: 94, pos: "verb" },
  { suffix: "ant", replace: "er", minStem: 2, lang: "fr", reason: "gerund", score: 92, pos: "verb" },
  { suffix: "eaux", replace: "eau", minStem: 2, lang: "fr", reason: "plural", score: 93, pos: "noun" },
  { suffix: "aux", replace: "al", minStem: 2, lang: "fr", reason: "plural", score: 92, pos: "noun" },

  // ---- Italian ----
  { suffix: "ando", replace: "are", minStem: 2, lang: "it", reason: "gerund", score: 93, pos: "verb" },
  { suffix: "endo", replace: "ere", minStem: 2, lang: "it", reason: "gerund", score: 92, pos: "verb" },
  { suffix: "endo", replace: "ire", minStem: 2, lang: "it", reason: "gerund", score: 91, pos: "verb" },
  { suffix: "ato", replace: "are", minStem: 2, lang: "it", reason: "participle", score: 91, pos: "verb" },
  { suffix: "uto", replace: "ere", minStem: 2, lang: "it", reason: "participle", score: 91, pos: "verb" },
  { suffix: "ito", replace: "ire", minStem: 2, lang: "it", reason: "participle", score: 91, pos: "verb" },
  { suffix: "avo", replace: "are", minStem: 2, lang: "it", reason: "imperfect", score: 92, pos: "verb" },
  { suffix: "evo", replace: "ere", minStem: 2, lang: "it", reason: "imperfect", score: 92, pos: "verb" },
  { suffix: "ivo", replace: "ire", minStem: 2, lang: "it", reason: "imperfect", score: 92, pos: "verb" },
];

const DOUBLED_CONSONANTS = new Set(["b", "d", "f", "g", "l", "m", "n", "p", "r", "s", "t", "z"]);

function addLatinCandidate(
  map: Map<string, DeinflectionCandidate>,
  foldedSource: string,
  lemma: string,
  language: DeinflectionLanguage,
  reasons: string[],
  score: number,
  posHint?: string
): void {
  const norm = normalizeLemmaKey(lemma);
  if (!norm || norm === foldedSource || norm.length < 2) return;
  const existing = map.get(norm);
  if (!existing || score > existing.score) {
    map.set(norm, {
      term: lemma,
      normalizedTerm: norm,
      language,
      reasons,
      depth: reasons.length,
      score,
      posHint,
    });
  }
}

function deinflectLatin(source: string): DeinflectionCandidate[] {
  const rawLower = source.trim().toLowerCase();
  const folded = normalizeLemmaKey(rawLower);
  if (folded.length < 2) return [];

  const out = new Map<string, DeinflectionCandidate>();

  // 1. Irregular table (exact hit, highest confidence)
  const irregHits = LATIN_IRREGULARS[folded];
  if (irregHits) {
    for (const hit of irregHits) {
      addLatinCandidate(out, folded, hit.lemma, hit.lang, [hit.reason], 98, hit.pos);
    }
  }

  // 2. Portuguese hyphenated enclitics (fazê-lo -> fazer, amava-o -> amar, dar-se -> dar)
  const hyphenIdx = rawLower.indexOf("-");
  if (hyphenIdx > 2) {
    const basePart = normalizeLemmaKey(rawLower.slice(0, hyphenIdx));
    const clitic = normalizeLemmaKey(rawLower.slice(hyphenIdx + 1));
    if (/^(?:o|a|os|as|lo|la|los|las|no|na|nos|nas|se|me|te|lhe|lhes|vos)$/.test(clitic)) {
      if (clitic.startsWith("l") && /[aeio]$/.test(basePart)) {
        addLatinCandidate(out, folded, `${basePart}r`, "pt", ["enclitic"], 95, "verb");
      } else {
        addLatinCandidate(out, folded, basePart, "pt", ["enclitic"], 93, "verb");
      }
    }
  }

  // 3. French past participle with explicit acute accent (-é, -ée, -és, -ées -> -er)
  if (/[\u00e9](?:e|s|es)?$/.test(rawLower) && folded.length >= 4) {
    const stem = rawLower.replace(/[\u00e9](?:e|s|es)?$/, "");
    if (stem.length >= 2) {
      addLatinCandidate(out, folded, `${stem}er`, "fr", ["participle"], 94, "verb");
    }
  }

  // 4. Romance suffix rules
  for (const rule of ROMANCE_SUFFIX_RULES) {
    if (!folded.endsWith(rule.suffix)) continue;
    const stemLen = folded.length - rule.suffix.length;
    if (stemLen < rule.minStem) continue;
    const lemma = folded.slice(0, stemLen) + rule.replace;
    addLatinCandidate(out, folded, lemma, rule.lang, [rule.reason], rule.score, rule.pos);
  }

  // 5. English morphology (-ing, -ed, -ies, -ves, -es, -s, -er, -est)
  if (folded.endsWith("ing") && folded.length >= 5) {
    const stem = folded.slice(0, -3);
    // running -> run, stopping -> stop
    if (
      stem.length >= 3 &&
      stem[stem.length - 1] === stem[stem.length - 2] &&
      DOUBLED_CONSONANTS.has(stem[stem.length - 1])
    ) {
      addLatinCandidate(out, folded, stem.slice(0, -1), "en", ["gerund"], 95, "verb");
    }
    // dying -> die, lying -> lie
    if (stem.endsWith("y") && stem.length >= 2) {
      addLatinCandidate(out, folded, `${stem.slice(0, -1)}ie`, "en", ["gerund"], 93, "verb");
    }
    // making -> make, parsing -> parse
    addLatinCandidate(out, folded, `${stem}e`, "en", ["gerund"], 93, "verb");
    // playing -> play, running -> runn (filtered by dictionary lookup)
    addLatinCandidate(out, folded, stem, "en", ["gerund"], 94, "verb");
  }

  if (folded.endsWith("ied") && folded.length >= 5) {
    addLatinCandidate(out, folded, `${folded.slice(0, -3)}y`, "en", ["past"], 95, "verb");
  } else if (folded.endsWith("ed") && folded.length >= 4) {
    const stem = folded.slice(0, -2);
    if (
      stem.length >= 3 &&
      stem[stem.length - 1] === stem[stem.length - 2] &&
      DOUBLED_CONSONANTS.has(stem[stem.length - 1])
    ) {
      addLatinCandidate(out, folded, stem.slice(0, -1), "en", ["past"], 94, "verb");
    }
    addLatinCandidate(out, folded, `${stem}e`, "en", ["past"], 93, "verb");
    addLatinCandidate(out, folded, stem, "en", ["past"], 94, "verb");
  }

  if (folded.endsWith("ies") && folded.length >= 4) {
    addLatinCandidate(out, folded, `${folded.slice(0, -3)}y`, "en", ["plural"], 94, "noun");
  } else if (folded.endsWith("ves") && folded.length >= 4) {
    const stem = folded.slice(0, -3);
    addLatinCandidate(out, folded, `${stem}f`, "en", ["plural"], 92, "noun");
    addLatinCandidate(out, folded, `${stem}fe`, "en", ["plural"], 92, "noun");
  } else if (/(?:ches|shes|xes|zes|sses)$/.test(folded) && folded.length >= 5) {
    addLatinCandidate(out, folded, folded.slice(0, -2), "en", ["plural"], 93, "noun");
  } else if (folded.endsWith("es") && folded.length >= 4) {
    addLatinCandidate(out, folded, folded.slice(0, -2), "en", ["plural"], 89, "noun");
    addLatinCandidate(out, folded, folded.slice(0, -1), "en", ["plural"], 90, "noun");
  } else if (folded.endsWith("s") && !folded.endsWith("ss") && folded.length >= 3) {
    addLatinCandidate(out, folded, folded.slice(0, -1), "en", ["plural"], 90, "noun");
  }

  if (folded.endsWith("iest") && folded.length >= 6) {
    addLatinCandidate(out, folded, `${folded.slice(0, -4)}y`, "en", ["superlative"], 93, "adj");
  } else if (folded.endsWith("ier") && folded.length >= 5) {
    addLatinCandidate(out, folded, `${folded.slice(0, -3)}y`, "en", ["comparative"], 93, "adj");
  } else if (folded.endsWith("est") && folded.length >= 5) {
    const stem = folded.slice(0, -3);
    if (
      stem.length >= 3 &&
      stem[stem.length - 1] === stem[stem.length - 2] &&
      DOUBLED_CONSONANTS.has(stem[stem.length - 1])
    ) {
      addLatinCandidate(out, folded, stem.slice(0, -1), "en", ["superlative"], 92, "adj");
    }
    addLatinCandidate(out, folded, `${stem}e`, "en", ["superlative"], 90, "adj");
    addLatinCandidate(out, folded, stem, "en", ["superlative"], 91, "adj");
  } else if (folded.endsWith("er") && folded.length >= 4) {
    const stem = folded.slice(0, -2);
    if (
      stem.length >= 3 &&
      stem[stem.length - 1] === stem[stem.length - 2] &&
      DOUBLED_CONSONANTS.has(stem[stem.length - 1])
    ) {
      addLatinCandidate(out, folded, stem.slice(0, -1), "en", ["comparative"], 91, "adj");
    }
    addLatinCandidate(out, folded, `${stem}e`, "en", ["comparative"], 88, "adj");
    addLatinCandidate(out, folded, stem, "en", ["comparative"], 89, "adj");
  }

  // Generic Romance plural/feminine fallback (-es, -s, -a -> -o)
  if (folded.endsWith("es") && folded.length >= 4 && !out.has(folded.slice(0, -2))) {
    addLatinCandidate(out, folded, folded.slice(0, -2), "pt", ["plural"], 86, "noun");
  }
  if (folded.endsWith("a") && folded.length >= 4) {
    addLatinCandidate(out, folded, `${folded.slice(0, -1)}o`, "pt", ["feminine"], 82, "adj");
  }

  return Array.from(out.values());
}

// ---------------------------------------------------------------------------
// Unified entry point
// ---------------------------------------------------------------------------

/**
 * Generates ranked canonical lemma candidates for any inflected word in Japanese,
 * Korean, Portuguese, Spanish, French, Italian, or English.
 */
export function deinflectQuery(rawQuery: string): DeinflectionResult {
  const original = rawQuery.trim();
  const script = detectDeinflectionScript(original);
  if (!original || original.length > 64) {
    return { original, script, candidates: [] };
  }

  let candidates: DeinflectionCandidate[] = [];
  if (script === "japanese") {
    candidates = deinflectJapanese(original);
  } else if (script === "korean") {
    candidates = deinflectKorean(original);
  } else if (script === "latin") {
    // Only deinflect single tokens (or hyphenated clitics)
    if (!/\s/.test(original)) {
      candidates = deinflectLatin(original);
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.term.length - b.term.length;
  });

  return {
    original,
    script,
    candidates,
  };
}

/**
 * Maps internal morphological reason IDs to i18n keys under `ui_dictionary.lemma_reason_*`
 * with clean English fallbacks.
 */
export function getDeinflectionReasonMeta(reason: string): { i18nKey: string; fallback: string } {
  const map: Readonly<Record<string, string>> = {
    past: "past",
    negative: "negative",
    past_negative: "past negative",
    polite: "polite",
    polite_past: "polite past",
    polite_negative: "polite negative",
    polite_past_negative: "polite past negative",
    polite_volitional: "polite volitional",
    polite_imperative: "polite imperative",
    polite_request: "polite request",
    potential: "potential",
    passive: "passive",
    potential_passive: "potential/passive",
    causative: "causative",
    causative_passive: "causative-passive",
    te_form: "te-form",
    progressive: "progressive",
    progressive_past: "progressive past",
    desiderative: "desiderative",
    volitional: "volitional",
    conditional: "conditional",
    imperative: "imperative",
    adverbial: "adverbial",
    negative_adverbial: "negative adverbial",
    nominalizer: "nominalizer",
    excessive: "excessive",
    easy_to: "easy to",
    hard_to: "hard to",
    simultaneous: "simultaneous",
    completive: "completive",
    preparatory: "preparatory",
    attemptive: "attemptive",
    seemingly: "seemingly",
    formal_polite: "formal polite",
    formal_past: "formal past",
    formal_question: "formal question",
    honorific: "honorific",
    casual: "casual",
    connective: "connective",
    contrast: "contrast",
    cause_sequence: "cause/sequence",
    reason: "reason",
    intent: "intent",
    background: "background",
    exclamatory: "exclamatory",
    confirmation: "confirmation",
    question: "question",
    future: "future",
    future_polite: "future polite",
    present_modifier: "present modifier",
    past_modifier: "past modifier",
    future_modifier: "future modifier",
    past_contrast: "past contrast",
    past_background: "past background",
    particle: "particle",
    b_irregular: "b-irreg",
    d_irregular: "d-irreg",
    s_irregular: "s-irreg",
    h_irregular: "h-irreg",
    l_drop: "l-drop",
    eu_drop: "eu-drop",
    reu_irregular: "reu-irreg",
    gerund: "gerund",
    participle: "participle",
    imperfect: "imperfect",
    present: "present",
    present_past: "present/past",
    subjunctive: "subjunctive",
    plural: "plural",
    feminine: "feminine",
    diminutive: "diminutive",
    enclitic: "enclitic",
    comparative: "comparative",
    superlative: "superlative",
    irregular_present: "irregular present",
    irregular_past: "irregular past",
    irregular_imperfect: "irregular imperfect",
  };
  return {
    i18nKey: `ui_dictionary.lemma_reason_${reason}`,
    fallback: map[reason] ?? reason.replace(/_/g, " "),
  };
}
