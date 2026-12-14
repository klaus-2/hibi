/**
 * Pure multi-provider comparison intelligence:
 * 1. Unicode-aware multi-provider consensus divergence diff (highlights softly ONLY where providers diverge)
 * 2. Minimum Bayes Risk (MBR) Best-of-N local synthesis + precision LLM meta-translation prompts
 * 3. Back-translation semantic/lexical fidelity scoring & drift highlighting
 */

export interface ConsensusCandidate {
  id: string;
  serviceId: number;
  serviceName: string;
  text: string;
  isPrimary: boolean;
  isAi: boolean;
  latencyMs?: number | null;
}

export type VisualDiffKind = "consensus" | "divergent" | "unique";

export interface ConsensusDiffSpan {
  text: string;
  kind: VisualDiffKind;
  agreementCount: number;
  totalProviders: number;
}

export interface CardDiffAnalysis {
  candidateId: string;
  spans: ConsensusDiffSpan[];
  agreementPercent: number;
  divergentCount: number;
  uniqueCount: number;
}

export interface DeckDiffReport {
  anchorCandidateId: string | null;
  providerCount: number;
  overallAgreementPercent: number;
  totalDivergentTerms: number;
  byCandidateId: Record<string, CardDiffAnalysis>;
}

export interface RankedConsensusCandidate {
  candidateId: string;
  serviceId: number;
  serviceName: string;
  mbrScore: number;
}

export interface LocalMbrConsensusResult {
  text: string;
  method: "mbr_sentence_fusion" | "mbr_medoid" | "single";
  agreementPercent: number;
  contributors: string[];
  rankedCandidates: RankedConsensusCandidate[];
}

export interface ConsensusPromptBundle {
  systemPrompt: string;
  userPrompt: string;
}

export type FidelityVerdict = "high" | "moderate" | "drift";

export interface BackTranslationFidelity {
  scorePercent: number;
  verdict: FidelityVerdict;
  spans: ConsensusDiffSpan[];
  changedTokenCount: number;
  totalTokenCount: number;
}

interface RawTokenPart {
  text: string;
  norm: string;
  isWord: boolean;
}

const CJK_SCRIPT_RE =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\u0e00-\u0e7f]/;
const EDGE_PUNCT_RE =
  /^[\s.,;:!?()"'«»“”‘’[\]{}<>—–\-/\\|@#$%^&*+=~`、。！？「」『』（）【】《》：；·…]+|[\s.,;:!?()"'«»“”‘’[\]{}<>—–\-/\\|@#$%^&*+=~`、。！？「」『』（）【】《》：；·…]+$/g;
const WHITESPACE_ONLY_RE = /^\s+$/;

/**
 * Normalizes a word token for cross-provider equivalence comparison.
 * Strips outer punctuation, folds case, and normalizes Unicode NFC.
 */
export function normalizeComparisonToken(raw: string): string {
  const nfc = raw.normalize("NFC").toLowerCase();
  return nfc.replace(EDGE_PUNCT_RE, "");
}

/**
 * Splits any text (Latin, Cyrillic, Arabic, CJK, Kana, Hangul, Thai) into
 * formatting-preserving parts where each semantic unit has a normalized form.
 */
export function tokenizePreservingFormat(text: string): RawTokenPart[] {
  if (!text) return [];
  const hasCjk = CJK_SCRIPT_RE.test(text);

  if (!hasCjk) {
    const rawParts = text.split(/(\s+)/);
    const out: RawTokenPart[] = [];
    for (const part of rawParts) {
      if (!part) continue;
      if (WHITESPACE_ONLY_RE.test(part)) {
        out.push({ text: part, norm: "", isWord: false });
      } else {
        const norm = normalizeComparisonToken(part);
        out.push({ text: part, norm, isWord: norm.length > 0 });
      }
    }
    return out;
  }

  // Use Intl.Segmenter when available for accurate Japanese/Chinese/Thai word boundaries
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    try {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
      const out: RawTokenPart[] = [];
      for (const seg of segmenter.segment(text)) {
        if (!seg.segment) continue;
        if (WHITESPACE_ONLY_RE.test(seg.segment)) {
          out.push({ text: seg.segment, norm: "", isWord: false });
        } else {
          const norm = normalizeComparisonToken(seg.segment);
          const isWord = Boolean(seg.isWordLike) && norm.length > 0;
          out.push({ text: seg.segment, norm: isWord ? norm : "", isWord });
        }
      }
      if (out.length > 0) return out;
    } catch {
      // Fall through to character/word regex splitter
    }
  }

  const fallbackParts = text.match(
    /\s+|[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]|[^\s\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g
  );
  if (!fallbackParts) return [{ text, norm: normalizeComparisonToken(text), isWord: true }];

  return fallbackParts.map((part) => {
    if (WHITESPACE_ONLY_RE.test(part)) {
      return { text: part, norm: "", isWord: false };
    }
    const norm = normalizeComparisonToken(part);
    return { text: part, norm, isWord: norm.length > 0 };
  });
}

function buildCharNgramCounts(text: string, n: number): Map<string, number> {
  const compact = text
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  const counts = new Map<string, number>();
  if (!compact) return counts;
  if (compact.length <= n) {
    counts.set(compact, 1);
    return counts;
  }
  for (let i = 0; i <= compact.length - n; i++) {
    const gram = compact.slice(i, i + n);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

function multisetF1(a: Map<string, number>, b: Map<string, number>): number {
  let totalA = 0;
  let totalB = 0;
  let overlap = 0;
  for (const [k, countA] of a.entries()) {
    totalA += countA;
    const countB = b.get(k);
    if (countB) {
      overlap += Math.min(countA, countB);
    }
  }
  for (const countB of b.values()) {
    totalB += countB;
  }
  if (totalA === 0 && totalB === 0) return 1;
  if (totalA === 0 || totalB === 0 || overlap === 0) return 0;
  return (2 * overlap) / (totalA + totalB);
}

/**
 * chrF-inspired hybrid text similarity (character 3-gram & 4-gram F1 + word token F1).
 * Works cleanly across Latin, accented European, Cyrillic, Arabic, and CJK scripts.
 */
export function computeHybridTextSimilarity(textA: string, textB: string): number {
  const cleanA = textA.trim();
  const cleanB = textB.trim();
  if (!cleanA && !cleanB) return 1;
  if (!cleanA || !cleanB) return 0;
  if (cleanA.normalize("NFC").toLowerCase() === cleanB.normalize("NFC").toLowerCase()) {
    return 1;
  }

  const wordsA = new Map<string, number>();
  for (const p of tokenizePreservingFormat(cleanA)) {
    if (p.isWord && p.norm) {
      wordsA.set(p.norm, (wordsA.get(p.norm) ?? 0) + 1);
    }
  }
  const wordsB = new Map<string, number>();
  for (const p of tokenizePreservingFormat(cleanB)) {
    if (p.isWord && p.norm) {
      wordsB.set(p.norm, (wordsB.get(p.norm) ?? 0) + 1);
    }
  }

  const wordF1 = multisetF1(wordsA, wordsB);
  const char3F1 = multisetF1(buildCharNgramCounts(cleanA, 3), buildCharNgramCounts(cleanB, 3));
  const char4F1 = multisetF1(buildCharNgramCounts(cleanA, 4), buildCharNgramCounts(cleanB, 4));

  return 0.45 * wordF1 + 0.35 * char3F1 + 0.2 * char4F1;
}

function computeLcsMatchedCandidateIndices(
  anchorWords: string[],
  candidateWords: Array<{ partIdx: number; norm: string }>
): Set<number> {
  const matched = new Set<number>();
  const m = anchorWords.length;
  const n = candidateWords.length;
  if (m === 0 || n === 0) return matched;

  if (m * n <= 65_000) {
    const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (anchorWords[i] === candidateWords[j].norm) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (anchorWords[i] === candidateWords[j].norm) {
        matched.add(candidateWords[j].partIdx);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i++;
      } else {
        j++;
      }
    }
    return matched;
  }

  const anchorSet = new Set(anchorWords);
  for (const w of candidateWords) {
    if (anchorSet.has(w.norm)) {
      matched.add(w.partIdx);
    }
  }
  return matched;
}

function coalesceConsensusSpans(
  parts: RawTokenPart[],
  partKinds: VisualDiffKind[],
  partAgreements: number[],
  totalProviders: number
): ConsensusDiffSpan[] {
  // Connect whitespace cleanly between two identically-highlighted non-consensus tokens
  // so multi-word divergent phrases read as one smooth soft highlight instead of choppy fragments.
  const effectiveKinds = [...partKinds];
  for (let i = 1; i < parts.length - 1; i++) {
    if (!parts[i].isWord && WHITESPACE_ONLY_RE.test(parts[i].text)) {
      const prevKind = effectiveKinds[i - 1];
      const nextKind = effectiveKinds[i + 1];
      if (prevKind !== "consensus" && prevKind === nextKind) {
        effectiveKinds[i] = prevKind;
        partAgreements[i] = Math.min(partAgreements[i - 1], partAgreements[i + 1]);
      }
    }
  }

  const spans: ConsensusDiffSpan[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part.text) continue;
    const kind = effectiveKinds[i];
    const agreementCount = partAgreements[i];
    const prev = spans[spans.length - 1];
    if (prev && prev.kind === kind && prev.agreementCount === agreementCount) {
      prev.text += part.text;
    } else {
      spans.push({
        text: part.text,
        kind,
        agreementCount,
        totalProviders,
      });
    }
  }
  return spans;
}

/**
 * Computes a true multi-provider divergence analysis across ALL completed translations
 * (Primary + DeepL + Google + Microsoft + LLMs).
 *
 * Only tokens where providers actually diverge are marked as `"divergent"` or `"unique"`;
 * consensus wording shared by the majority remains unhighlighted plain text.
 */
export function computeMultiProviderDiff(candidates: ConsensusCandidate[]): DeckDiffReport {
  const valid = candidates.filter((c) => c.text.trim().length > 0);
  if (valid.length === 0) {
    return {
      anchorCandidateId: null,
      providerCount: 0,
      overallAgreementPercent: 100,
      totalDivergentTerms: 0,
      byCandidateId: {},
    };
  }

  if (valid.length === 1) {
    const only = valid[0];
    return {
      anchorCandidateId: only.id,
      providerCount: 1,
      overallAgreementPercent: 100,
      totalDivergentTerms: 0,
      byCandidateId: {
        [only.id]: {
          candidateId: only.id,
          spans: [
            {
              text: only.text,
              kind: "consensus",
              agreementCount: 1,
              totalProviders: 1,
            },
          ],
          agreementPercent: 100,
          divergentCount: 0,
          uniqueCount: 0,
        },
      },
    };
  }

  const totalProviders = valid.length;
  const tokenizedById = new Map<string, RawTokenPart[]>();
  const wordsById = new Map<string, Array<{ partIdx: number; norm: string }>>();
  const providerDocFreq = new Map<string, number>();

  for (const cand of valid) {
    const parts = tokenizePreservingFormat(cand.text);
    tokenizedById.set(cand.id, parts);
    const words: Array<{ partIdx: number; norm: string }> = [];
    const seenInThisProvider = new Set<string>();
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part.isWord || !part.norm) continue;
      words.push({ partIdx: i, norm: part.norm });
      if (!seenInThisProvider.has(part.norm)) {
        seenInThisProvider.add(part.norm);
        providerDocFreq.set(part.norm, (providerDocFreq.get(part.norm) ?? 0) + 1);
      }
    }
    wordsById.set(cand.id, words);
  }

  // Pick medoid anchor (highest average hybrid similarity against all other providers)
  let anchor = valid[0];
  let bestAnchorScore = -1;
  let pairSimSum = 0;
  let pairCount = 0;

  for (let i = 0; i < valid.length; i++) {
    let sumSim = 0;
    for (let j = 0; j < valid.length; j++) {
      if (i === j) continue;
      const sim = computeHybridTextSimilarity(valid[i].text, valid[j].text);
      sumSim += sim;
      if (j > i) {
        pairSimSum += sim;
        pairCount++;
      }
    }
    const avgSim = sumSim / (valid.length - 1);
    if (avgSim > bestAnchorScore) {
      bestAnchorScore = avgSim;
      anchor = valid[i];
    }
  }

  const anchorWordSeq = (wordsById.get(anchor.id) ?? []).map((w) => w.norm);

  // Identify coherent cluster around the medoid anchor so a noisy/boilerplate
  // outlier provider cannot poison quorum agreement among healthy translations.
  const simToAnchorById = new Map<string, number>();
  const coherentIds = new Set<string>();
  for (const cand of valid) {
    const sim =
      cand.id === anchor.id ? 1 : computeHybridTextSimilarity(anchor.text, cand.text);
    simToAnchorById.set(cand.id, sim);
    if (sim >= 0.35) {
      coherentIds.add(cand.id);
    }
  }
  const useCoherentCluster = coherentIds.size >= 2;
  const quorumPoolSize = useCoherentCluster ? coherentIds.size : totalProviders;

  const coherentDocFreq = new Map<string, number>();
  if (useCoherentCluster) {
    for (const cand of valid) {
      if (!coherentIds.has(cand.id)) continue;
      const seen = new Set<string>();
      for (const w of wordsById.get(cand.id) ?? []) {
        if (!seen.has(w.norm)) {
          seen.add(w.norm);
          coherentDocFreq.set(w.norm, (coherentDocFreq.get(w.norm) ?? 0) + 1);
        }
      }
    }
  }

  const effectiveDocFreq = useCoherentCluster ? coherentDocFreq : providerDocFreq;
  // Consensus threshold: strict agreement when 2 providers; >= 60% majority quorum when 3+ providers
  const consensusQuorum =
    quorumPoolSize === 2 ? 2 : Math.max(2, Math.ceil(quorumPoolSize * 0.6));

  const byCandidateId: Record<string, CardDiffAnalysis> = {};
  const distinctDivergentTerms = new Set<string>();

  for (const cand of valid) {
    const parts = tokenizedById.get(cand.id) ?? [];
    const words = wordsById.get(cand.id) ?? [];
    const lcsMatched =
      cand.id === anchor.id
        ? new Set(words.map((w) => w.partIdx))
        : computeLcsMatchedCandidateIndices(anchorWordSeq, words);

    const partKinds: VisualDiffKind[] = new Array<VisualDiffKind>(parts.length).fill("consensus");
    const partAgreements: number[] = new Array<number>(parts.length).fill(totalProviders);

    let consensusWords = 0;
    let divergentCount = 0;
    let uniqueCount = 0;

    for (const w of words) {
      const globalFreq = providerDocFreq.get(w.norm) ?? 1;
      const clusterFreq = effectiveDocFreq.get(w.norm) ?? 0;
      partAgreements[w.partIdx] = globalFreq;

      const meetsQuorum = clusterFreq >= consensusQuorum;
      const alignedWithAnchor = lcsMatched.has(w.partIdx);

      if (meetsQuorum && (alignedWithAnchor || clusterFreq === quorumPoolSize)) {
        partKinds[w.partIdx] = "consensus";
        consensusWords++;
      } else if (globalFreq <= 1) {
        partKinds[w.partIdx] = "unique";
        uniqueCount++;
        distinctDivergentTerms.add(w.norm);
      } else {
        partKinds[w.partIdx] = "divergent";
        divergentCount++;
        distinctDivergentTerms.add(w.norm);
      }
    }

    const totalWordCount = words.length;
    const agreementPercent =
      totalWordCount === 0 ? 100 : Math.round((consensusWords / totalWordCount) * 100);

    byCandidateId[cand.id] = {
      candidateId: cand.id,
      spans: coalesceConsensusSpans(parts, partKinds, partAgreements, totalProviders),
      agreementPercent,
      divergentCount,
      uniqueCount,
    };
  }

  let coherentPairSum = 0;
  let coherentPairCount = 0;
  if (useCoherentCluster) {
    const coherentList = valid.filter((c) => coherentIds.has(c.id));
    for (let i = 0; i < coherentList.length; i++) {
      for (let j = i + 1; j < coherentList.length; j++) {
        coherentPairSum += computeHybridTextSimilarity(
          coherentList[i].text,
          coherentList[j].text
        );
        coherentPairCount++;
      }
    }
  }

  const overallAgreementPercent =
    coherentPairCount > 0
      ? Math.round((coherentPairSum / coherentPairCount) * 100)
      : pairCount === 0
        ? 100
        : Math.round((pairSimSum / pairCount) * 100);

  return {
    anchorCandidateId: anchor.id,
    providerCount: totalProviders,
    overallAgreementPercent,
    totalDivergentTerms: distinctDivergentTerms.size,
    byCandidateId,
  };
}

function splitIntoSentences(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const segments = trimmed.match(/[^.!?\n。！？]+(?:[.!?。！？]+["'»”)]*|\n+|$)/g);
  if (!segments) return [trimmed];
  return segments.map((s) => s.trim()).filter(Boolean);
}

/**
 * Pure Minimum Bayes Risk (MBR) Best-of-N consensus engine.
 * Runs instantly with zero external dependencies and serves both as:
 * - Immediate offline/local Best-of-N consensus when no BYOK LLM is configured
 * - Quantitative ranking & divergence context fed into LLM Best-of-N synthesis
 */
export function synthesizeLocalMbrConsensus(
  candidates: ConsensusCandidate[]
): LocalMbrConsensusResult {
  const valid = candidates.filter((c) => c.text.trim().length > 0);
  if (valid.length === 0) {
    return {
      text: "",
      method: "single",
      agreementPercent: 100,
      contributors: [],
      rankedCandidates: [],
    };
  }

  if (valid.length === 1) {
    return {
      text: valid[0].text.trim(),
      method: "single",
      agreementPercent: 100,
      contributors: [valid[0].serviceName],
      rankedCandidates: [
        {
          candidateId: valid[0].id,
          serviceId: valid[0].serviceId,
          serviceName: valid[0].serviceName,
          mbrScore: 1,
        },
      ],
    };
  }

  // Compute pairwise MBR utility score for each candidate
  const scored: Array<{ cand: ConsensusCandidate; mbrScore: number }> = [];
  let totalPairSim = 0;
  let pairCount = 0;

  for (let i = 0; i < valid.length; i++) {
    let utilitySum = 0;
    for (let j = 0; j < valid.length; j++) {
      if (i === j) continue;
      const sim = computeHybridTextSimilarity(valid[i].text, valid[j].text);
      utilitySum += sim;
      if (j > i) {
        totalPairSim += sim;
        pairCount++;
      }
    }
    const baseMbr = utilitySum / (valid.length - 1);
    // Tiny tie-breaker (+0.008) for AI models when MBR scores are virtually tied
    const tieAdjusted = baseMbr + (valid[i].isAi ? 0.008 : 0);
    scored.push({ cand: valid[i], mbrScore: Math.min(1, tieAdjusted) });
  }

  scored.sort((a, b) => b.mbrScore - a.mbrScore);

  const rankedCandidates: RankedConsensusCandidate[] = scored.map((entry) => ({
    candidateId: entry.cand.id,
    serviceId: entry.cand.serviceId,
    serviceName: entry.cand.serviceName,
    mbrScore: Number(entry.mbrScore.toFixed(4)),
  }));

  const topWinner = scored[0].cand;
  const coherentCluster = valid.filter(
    (c) => c.id === topWinner.id || computeHybridTextSimilarity(topWinner.text, c.text) >= 0.35
  );
  let coherentPairSim = 0;
  let coherentPairCount = 0;
  if (coherentCluster.length >= 2) {
    for (let i = 0; i < coherentCluster.length; i++) {
      for (let j = i + 1; j < coherentCluster.length; j++) {
        coherentPairSim += computeHybridTextSimilarity(
          coherentCluster[i].text,
          coherentCluster[j].text
        );
        coherentPairCount++;
      }
    }
  }

  const agreementPercent =
    coherentPairCount > 0
      ? Math.round((coherentPairSim / coherentPairCount) * 100)
      : pairCount === 0
        ? 100
        : Math.round((totalPairSim / pairCount) * 100);

  // Multi-sentence MBR fusion: if at least 2 providers share the same sentence count (>= 2),
  // pick the highest-consensus sentence at each index to combine the strongest phrasing across engines.
  const sentenceLists = valid.map((c) => ({
    cand: c,
    sentences: splitIntoSentences(c.text),
  }));
  const countFreq = new Map<number, number>();
  for (const item of sentenceLists) {
    if (item.sentences.length >= 2) {
      countFreq.set(item.sentences.length, (countFreq.get(item.sentences.length) ?? 0) + 1);
    }
  }
  let modalSentenceCount = 0;
  let modalCountFreq = 0;
  for (const [sentCount, freq] of countFreq.entries()) {
    if (freq > modalCountFreq) {
      modalCountFreq = freq;
      modalSentenceCount = sentCount;
    }
  }

  if (modalSentenceCount >= 2 && modalCountFreq >= 2) {
    const aligned = sentenceLists.filter((item) => item.sentences.length === modalSentenceCount);
    const fusedSentences: string[] = [];
    const contributorSet = new Set<string>();

    for (let sIdx = 0; sIdx < modalSentenceCount; sIdx++) {
      let bestSentence = aligned[0].sentences[sIdx];
      let bestOwner = aligned[0].cand.serviceName;
      let bestScore = -1;

      for (let a = 0; a < aligned.length; a++) {
        let sum = 0;
        for (let b = 0; b < aligned.length; b++) {
          if (a === b) continue;
          sum += computeHybridTextSimilarity(
            aligned[a].sentences[sIdx],
            aligned[b].sentences[sIdx]
          );
        }
        const avg = sum / (aligned.length - 1) + (aligned[a].cand.isAi ? 0.008 : 0);
        if (avg > bestScore) {
          bestScore = avg;
          bestSentence = aligned[a].sentences[sIdx];
          bestOwner = aligned[a].cand.serviceName;
        }
      }
      fusedSentences.push(bestSentence);
      contributorSet.add(bestOwner);
    }

    const usesCjkJoin = CJK_SCRIPT_RE.test(fusedSentences.join(""));
    const joined = fusedSentences.join(usesCjkJoin ? "" : " ").trim();
    if (joined) {
      return {
        text: joined,
        method: "mbr_sentence_fusion",
        agreementPercent,
        contributors: Array.from(contributorSet),
        rankedCandidates,
      };
    }
  }

  const winner = scored[0].cand;
  const nearPeers = scored
    .filter((entry) => entry.mbrScore >= scored[0].mbrScore - 0.08)
    .map((entry) => entry.cand.serviceName);

  return {
    text: winner.text.trim(),
    method: "mbr_medoid",
    agreementPercent,
    contributors: Array.from(new Set([winner.serviceName, ...nearPeers])),
    rankedCandidates,
  };
}

/**
 * Builds a clean, high-precision Best-of-N consensus synthesis prompt for LLMs.
 */
export function buildConsensusSynthesisPrompt(params: {
  sourceText: string;
  sourceLangName: string;
  targetLangName: string;
  candidates: ConsensusCandidate[];
}): ConsensusPromptBundle {
  const cleanSource = params.sourceText.trim();
  const validCandidates = params.candidates.filter((c) => c.text.trim().length > 0).slice(0, 8);

  const systemPrompt = [
    "You are an expert senior literary and technical translator specializing in Best-of-N consensus synthesis.",
    `Your task is to combine ${validCandidates.length} candidate translations from ${params.sourceLangName} into ${params.targetLangName} into ONE single optimal translation.`,
    "Rules:",
    "1. Preserve every factual detail, nuance, formatting, and line break from the original source text.",
    "2. Where providers agree, keep the consensus wording unless an idiomatic improvement is clearly needed.",
    "3. Where providers diverge, resolve the divergence by choosing or synthesizing the most accurate, natural, and idiomatic phrasing in the target language.",
    "4. Output ONLY the final synthesized translation text. Do NOT include quotes, markdown fences, provider names, bullet points, or explanations.",
  ].join("\n");

  const candidateLines = validCandidates.map(
    (c, idx) => `[${idx + 1}. ${c.serviceName}${c.isPrimary ? " (Primary)" : ""}]:\n${c.text.trim()}`
  );

  const userPrompt = [
    `Source (${params.sourceLangName}):`,
    cleanSource,
    "",
    `Candidate translations (${params.targetLangName}):`,
    ...candidateLines,
    "",
    `Synthesize the best natural ${params.targetLangName} translation now:`,
  ].join("\n");

  return { systemPrompt, userPrompt };
}

/**
 * Strips accidental quotes, markdown code fences, or introductory labels from LLM consensus output.
 */
export function sanitizeConsensusOutput(raw: string): string {
  let out = raw.trim();
  if (!out) return "";

  const fenceMatch = out.match(/^```(?:\w+)?\s*\n?([\s\S]*?)\n?```$/);
  if (fenceMatch) {
    out = fenceMatch[1].trim();
  }

  out = out.replace(/^(?:final\s+translation|consensus\s+translation|translation|tradução(?:\s+final|\s+combinada)?)\s*:\s*/i, "");

  if (
    (out.startsWith('"') && out.endsWith('"')) ||
    (out.startsWith("“") && out.endsWith("”"))
  ) {
    const inner = out.slice(1, -1).trim();
    if (inner && !inner.includes('"')) {
      out = inner;
    }
  }

  return out.trim();
}

/**
 * Evaluates fidelity between the user's original source text and a back-translation,
 * returning a truthful lexical/semantic similarity percentage + soft diff spans highlighting drift.
 */
export function computeBackTranslationFidelity(
  originalSource: string,
  backTranslated: string
): BackTranslationFidelity {
  const cleanOrig = originalSource.trim();
  const cleanBack = backTranslated.trim();

  if (!cleanBack) {
    return {
      scorePercent: 0,
      verdict: "drift",
      spans: [],
      changedTokenCount: 0,
      totalTokenCount: 0,
    };
  }

  if (!cleanOrig) {
    return {
      scorePercent: 100,
      verdict: "high",
      spans: [
        {
          text: backTranslated,
          kind: "consensus",
          agreementCount: 2,
          totalProviders: 2,
        },
      ],
      changedTokenCount: 0,
      totalTokenCount: 0,
    };
  }

  const origParts = tokenizePreservingFormat(cleanOrig);
  const backParts = tokenizePreservingFormat(backTranslated);

  const origWords = origParts.filter((p) => p.isWord && p.norm).map((p) => p.norm);
  const backWords: Array<{ partIdx: number; norm: string }> = [];
  for (let i = 0; i < backParts.length; i++) {
    const p = backParts[i];
    if (p.isWord && p.norm) {
      backWords.push({ partIdx: i, norm: p.norm });
    }
  }

  const matched = computeLcsMatchedCandidateIndices(origWords, backWords);
  const partKinds: VisualDiffKind[] = new Array<VisualDiffKind>(backParts.length).fill("consensus");
  const partAgreements: number[] = new Array<number>(backParts.length).fill(2);

  let changedTokenCount = 0;
  for (const w of backWords) {
    if (!matched.has(w.partIdx)) {
      partKinds[w.partIdx] = "divergent";
      partAgreements[w.partIdx] = 1;
      changedTokenCount++;
    }
  }

  const hybridSim = computeHybridTextSimilarity(cleanOrig, cleanBack);
  const lcsRecall =
    backWords.length === 0 ? 1 : (backWords.length - changedTokenCount) / backWords.length;
  const scorePercent = Math.max(
    0,
    Math.min(100, Math.round((0.72 * hybridSim + 0.28 * lcsRecall) * 100))
  );

  const verdict: FidelityVerdict =
    scorePercent >= 78 ? "high" : scorePercent >= 52 ? "moderate" : "drift";

  return {
    scorePercent,
    verdict,
    spans: coalesceConsensusSpans(backParts, partKinds, partAgreements, 2),
    changedTokenCount,
    totalTokenCount: backWords.length,
  };
}
