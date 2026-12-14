import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  deinflectQuery,
  detectDeinflectionScript,
  getDeinflectionReasonMeta,
  normalizeLemmaKey,
} from "./deinflector";

function findCandidate(query: string, expectedLemma: string) {
  const res = deinflectQuery(query);
  const normExpected = normalizeLemmaKey(expectedLemma);
  return res.candidates.find(
    (c) => c.term === expectedLemma || c.normalizedTerm === normExpected
  );
}

describe("detectDeinflectionScript", () => {
  it("classifies Japanese, Korean, Latin, and other inputs accurately", () => {
    assert.equal(detectDeinflectionScript("食べられなかった"), "japanese");
    assert.equal(detectDeinflectionScript("タベラレナカッタ"), "japanese");
    assert.equal(detectDeinflectionScript("먹었습니다"), "korean");
    assert.equal(detectDeinflectionScript("correndo"), "latin");
    assert.equal(detectDeinflectionScript("fazê-lo"), "latin");
    assert.equal(detectDeinflectionScript("   "), "other");
    assert.equal(detectDeinflectionScript("12345"), "other");
  });
});

describe("Japanese morphological deinflector", () => {
  it("deinflects deep chained ichidan conjugation 食べられなかった -> 食べる", () => {
    const hit = findCandidate("食べられなかった", "食べる");
    assert.ok(hit, "expected 食べる candidate");
    assert.equal(hit.language, "ja");
    assert.deepEqual(hit.reasons, ["potential_passive", "negative", "past"]);
  });

  it("handles katakana input transparently (タベラレナカッタ -> たべる)", () => {
    const hit = findCandidate("タベラレナカッタ", "たべる");
    assert.ok(hit, "expected たべる candidate from katakana");
    assert.equal(hit.language, "ja");
  });

  it("handles godan causative-passive, negative, past, progressive, and potential", () => {
    const cases: Array<[string, string]> = [
      ["書かせられた", "書く"],
      ["行かなかった", "行く"],
      ["行った", "行く"],
      ["飲んでいました", "飲む"],
      ["話せません", "話す"],
      ["食べちゃった", "食べる"],
      ["食べたくない", "食べる"],
    ];

    for (const [surface, lemma] of cases) {
      const hit = findCandidate(surface, lemma);
      assert.ok(hit, `expected ${surface} -> ${lemma}`);
      assert.equal(hit.language, "ja");
    }
  });

  it("handles i-adjectives, suru compounds, and kuru irregulars", () => {
    const cases: Array<[string, string]> = [
      ["美しかった", "美しい"],
      ["美しくない", "美しい"],
      ["勉強していました", "勉強する"],
      ["勉強しませんでした", "勉強する"],
      ["来なかった", "来る"],
      ["来ました", "来る"],
    ];

    for (const [surface, lemma] of cases) {
      const hit = findCandidate(surface, lemma);
      assert.ok(hit, `expected ${surface} -> ${lemma}`);
      assert.equal(hit.language, "ja");
    }
  });
});

describe("Korean morphological deinflector", () => {
  it("resolves regular, formal, polite, past, and contracted verbs/adjectives", () => {
    const cases: Array<[string, string]> = [
      ["먹었습니다", "먹다"],
      ["갔어요", "가다"],
      ["갑니다", "가다"],
      ["공부했어요", "공부하다"],
      ["공부하고", "공부하다"],
    ];

    for (const [surface, lemma] of cases) {
      const hit = findCandidate(surface, lemma);
      assert.ok(hit, `expected ${surface} -> ${lemma}`);
      assert.equal(hit.language, "ko");
    }
  });

  it("resolves Korean irregular classes (ㅡ-drop, ㅂ, ㄷ, 르, ㄹ-drop)", () => {
    const cases: Array<[string, string]> = [
      ["예뻤어", "예쁘다"],
      ["고마워요", "고맙다"],
      ["추웠어요", "춥다"],
      ["들었어요", "듣다"],
      ["몰라요", "모르다"],
      ["사는", "살다"],
    ];

    for (const [surface, lemma] of cases) {
      const hit = findCandidate(surface, lemma);
      assert.ok(hit, `expected ${surface} -> ${lemma}`);
      assert.equal(hit.language, "ko");
    }
  });

  it("strips Korean noun particles cleanly", () => {
    const school = findCandidate("학교에서", "학교");
    assert.ok(school, "expected 학교에서 -> 학교");
    assert.equal(school.reasons[0], "particle");

    const korean = findCandidate("한국어를", "한국어");
    assert.ok(korean, "expected 한국어를 -> 한국어");
    assert.equal(korean.reasons[0], "particle");
  });
});

describe("Latin / Romance & English lemmatizer", () => {
  it("resolves Portuguese gerunds, imperfect, irregulars, enclitics, and plurals", () => {
    const cases: Array<[string, string]> = [
      ["correndo", "correr"],
      ["falávamos", "falar"],
      ["fizeram", "fazer"],
      ["fazê-lo", "fazer"],
      ["corações", "coração"],
      ["fui", "ser"],
      ["fui", "ir"],
    ];

    for (const [surface, lemma] of cases) {
      const hit = findCandidate(surface, lemma);
      assert.ok(hit, `expected ${surface} -> ${lemma}`);
    }
  });

  it("resolves Spanish, French, Italian, and English inflections", () => {
    const cases: Array<[string, string]> = [
      ["corriendo", "correr"],
      ["leyendo", "leer"],
      ["mangeais", "manger"],
      ["chevaux", "cheval"],
      ["parlando", "parlare"],
      ["running", "run"],
      ["went", "go"],
      ["studied", "study"],
      ["better", "good"],
      ["children", "child"],
    ];

    for (const [surface, lemma] of cases) {
      const hit = findCandidate(surface, lemma);
      assert.ok(hit, `expected ${surface} -> ${lemma}`);
    }
  });

  it("returns clean reason metadata and stays fast on long inputs", () => {
    const meta = getDeinflectionReasonMeta("potential_passive");
    assert.equal(meta.i18nKey, "ui_dictionary.lemma_reason_potential_passive");
    assert.equal(meta.fallback, "potential/passive");

    const tooLong = deinflectQuery("a".repeat(80));
    assert.deepEqual(tooLong.candidates, []);
  });
});
