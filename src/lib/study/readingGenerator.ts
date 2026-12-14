import type { ReadingSystem, RubySegment, StudyReadingInfo } from "./studyTypes";

const HIRAGANA_DIGRAPHS: Record<string, string> = {
  "きゃ": "kya", "きゅ": "kyu", "きょ": "kyo",
  "しゃ": "sha", "しゅ": "shu", "しょ": "sho",
  "ちゃ": "cha", "ちゅ": "chu", "ちょ": "cho",
  "にゃ": "nya", "にゅ": "nyu", "にょ": "nyo",
  "ひゃ": "hya", "ひゅ": "hyu", "ひょ": "hyo",
  "みゃ": "mya", "みゅ": "myu", "みょ": "myo",
  "りゃ": "rya", "りゅ": "ryu", "りょ": "ryo",
  "ぎゃ": "gya", "ぎゅ": "gyu", "ぎょ": "gyo",
  "じゃ": "ja", "じゅ": "ju", "じょ": "jo",
  "びゃ": "bya", "びゅ": "byu", "びょ": "byo",
  "ぴゃ": "pya", "ぴゅ": "pyu", "ぴょ": "pyo",
  "ふぁ": "fa", "ふぃ": "fi", "ふぇ": "fe", "ふぉ": "fo",
  "てぃ": "ti", "でぃ": "di", "ゔぁ": "va", "ゔぃ": "vi", "ゔぇ": "ve", "ゔぉ": "vo",
};

const HIRAGANA_MONOGRAPHS: Record<string, string> = {
  "あ": "a", "い": "i", "う": "u", "え": "e", "お": "o",
  "か": "ka", "き": "ki", "く": "ku", "け": "ke", "こ": "ko",
  "さ": "sa", "し": "shi", "す": "su", "せ": "se", "そ": "so",
  "た": "ta", "ち": "chi", "つ": "tsu", "て": "te", "と": "to",
  "な": "na", "に": "ni", "ぬ": "nu", "ね": "ne", "の": "no",
  "は": "ha", "ひ": "hi", "ふ": "fu", "へ": "he", "ほ": "ho",
  "ま": "ma", "み": "mi", "む": "mu", "め": "me", "も": "mo",
  "や": "ya", "ゆ": "yu", "よ": "yo",
  "ら": "ra", "り": "ri", "る": "ru", "れ": "re", "ろ": "ro",
  "わ": "wa", "ゐ": "wi", "ゑ": "we", "を": "wo", "ん": "n",
  "が": "ga", "ぎ": "gi", "ぐ": "gu", "げ": "ge", "ご": "go",
  "ざ": "za", "じ": "ji", "ず": "zu", "ぜ": "ze", "ぞ": "zo",
  "だ": "da", "ぢ": "ji", "づ": "zu", "で": "de", "ど": "do",
  "ば": "ba", "び": "bi", "ぶ": "bu", "べ": "be", "ぼ": "bo",
  "ぱ": "pa", "ぴ": "pi", "ぷ": "pu", "ぺ": "pe", "ぽ": "po",
  "ゔ": "vu",
  "ぁ": "a", "ぃ": "i", "ぅ": "u", "ぇ": "e", "ぉ": "o",
  "ゃ": "ya", "ゅ": "yu", "ょ": "yo",
};

// High-frequency Japanese vocabulary furigana & readings for instant offline enrichment
const JA_LEXICON: Record<string, { furigana: string; kana: string }> = {
  "桜": { furigana: "桜[さくら]", kana: "さくら" },
  "日本語": { furigana: "日本[にほん]語[ご]", kana: "にほんご" },
  "東京": { furigana: "東京[とうきょう]", kana: "とうきょう" },
  "京都": { furigana: "京都[きょうと]", kana: "きょうと" },
  "富士山": { furigana: "富士[ふじ]山[さん]", kana: "ふじさん" },
  "翻訳": { furigana: "翻訳[ほんやく]", kana: "ほんやく" },
  "勉強": { furigana: "勉強[べんきょう]", kana: "べんきょう" },
  "言葉": { furigana: "言葉[ことば]", kana: "ことば" },
  "辞書": { furigana: "辞書[じしょ]", kana: "じしょ" },
  "音楽": { furigana: "音楽[おんがく]", kana: "おんがく" },
  "映画": { furigana: "映画[えいが]", kana: "えいが" },
  "図書館": { furigana: "図書[としょ]館[かん]", kana: "としょかん" },
  "木漏れ日": { furigana: "木[こ]漏[も]れ日[び]", kana: "こもれび" },
  "日々": { furigana: "日々[ひび]", kana: "ひび" },
  "友達": { furigana: "友達[ともだち]", kana: "ともだち" },
  "先生": { furigana: "先生[せんせい]", kana: "せんせい" },
  "学生": { furigana: "学生[がくせい]", kana: "がくせい" },
  "時間": { furigana: "時間[じかん]", kana: "じかん" },
  "世界": { furigana: "世界[せかい]", kana: "せかい" },
  "未来": { furigana: "未来[みらい]", kana: "みらい" },
  "平和": { furigana: "平和[へいわ]", kana: "へいわ" },
  "希望": { furigana: "希望[きぼう]", kana: "きぼう" },
  "感謝": { furigana: "感謝[かんしゃ]", kana: "かんしゃ" },
  "旅行": { furigana: "旅行[りょこう]", kana: "りょこう" },
  "料理": { furigana: "料理[りょうり]", kana: "りょうり" },
  "写真": { furigana: "写真[しゃしん]", kana: "しゃしん" },
  "天気": { furigana: "天気[てんき]", kana: "てんき" },
  "季節": { furigana: "季節[きせつ]", kana: "きせつ" },
  "春": { furigana: "春[はる]", kana: "はる" },
  "夏": { furigana: "夏[なつ]", kana: "なつ" },
  "秋": { furigana: "秋[あき]", kana: "あき" },
  "冬": { furigana: "冬[ふゆ]", kana: "ふゆ" },
  "水": { furigana: "水[みず]", kana: "みず" },
  "火": { furigana: "火[ひ]", kana: "ひ" },
  "風": { furigana: "風[かぜ]", kana: "かぜ" },
  "空": { furigana: "空[そら]", kana: "そら" },
  "海": { furigana: "海[うみ]", kana: "うみ" },
  "山": { furigana: "山[やま]", kana: "やま" },
  "花": { furigana: "花[はな]", kana: "はな" },
  "猫": { furigana: "猫[ねこ]", kana: "ねこ" },
  "犬": { furigana: "犬[いぬ]", kana: "いぬ" },
  "本": { furigana: "本[ほん]", kana: "ほん" },
  "愛": { furigana: "愛[あい]", kana: "あい" },
  "夢": { furigana: "夢[ゆめ]", kana: "ゆめ" },
  "心": { furigana: "心[こころ]", kana: "こころ" },
};

// High-frequency Mandarin Hanzi -> numeric Pinyin (rendered with tone marks at runtime)
const ZH_PINYIN_CHAR_MAP: Record<string, string> = {
  "你": "ni3",
  "好": "hao3",
  "我": "wo3",
  "是": "shi4",
  "中": "zhong1",
  "国": "guo2",
  "文": "wen2",
  "学": "xue2",
  "习": "xi2",
  "翻": "fan1",
  "译": "yi4",
  "谢": "xie4",
  "再": "zai4",
  "见": "jian4",
  "请": "qing3",
  "问": "wen4",
  "朋": "peng2",
  "友": "you3",
  "老": "lao3",
  "师": "shi1",
  "生": "sheng1",
  "时": "shi2",
  "间": "jian1",
  "世": "shi4",
  "界": "jie4",
  "语": "yu3",
  "言": "yan2",
  "词": "ci2",
  "典": "dian3",
  "书": "shu1",
  "茶": "cha2",
  "水": "shui3",
  "火": "huo3",
  "风": "feng1",
  "山": "shan1",
  "海": "hai3",
  "花": "hua1",
  "天": "tian1",
  "气": "qi4",
  "爱": "ai4",
  "梦": "meng4",
  "心": "xin1",
  "日": "ri4",
  "月": "yue4",
  "星": "xing1",
  "光": "guang1",
  "电": "dian4",
  "脑": "nao3",
  "音": "yin1",
  "乐": "yue4",
  "旅": "lv3",
  "行": "xing2",
  "城": "cheng2",
  "市": "shi4",
  "家": "jia1",
  "人": "ren2",
  "大": "da4",
  "小": "xiao3",
  "新": "xin1",
  "明": "ming2",
  "今": "jin1",
  "年": "nian2",
  "春": "chun1",
  "夏": "xia4",
  "秋": "qiu1",
  "冬": "dong1",
  "猫": "mao1",
  "狗": "gou3",
  "龙": "long2",
  "美": "mei3",
  "丽": "li4",
  "希": "xi1",
  "望": "wang4",
  "和": "he2",
  "平": "ping2",
};

// High-frequency English/international words with IPA for instant lookup enrichment
const IPA_LEXICON: Record<string, string> = {
  serendipity: "/\u02ccs\u025br.\u0259n\u02c8d\u026ap.\u026a.ti/",
  ephemeral: "/\u026a\u02c8f\u025bm.\u025a.\u0259l/",
  ubiquitous: "/ju\u02d0\u02c8b\u026ak.w\u026a.t\u0259s/",
  resilience: "/r\u026a\u02c8z\u026al.j\u0259ns/",
  eloquent: "/\u02c8\u025bl.\u0259.kw\u0259nt/",
  mellifluous: "/m\u0259\u02c8l\u026af.lu.\u0259s/",
  sonder: "/\u02c8s\u0252n.d\u025a/",
  luminous: "/\u02c8lu\u02d0.m\u026a.n\u0259s/",
  wanderlust: "/\u02c8w\u0252n.d\u025a.l\u028cst/",
  petrichor: "/\u02c8p\u025bt.r\u026a.k\u0254\u02d0r/",
  solitude: "/\u02c8s\u0252l.\u026a.tju\u02d0d/",
  ethereal: "/\u026a\u02c8\u03b8\u026a\u0259.ri.\u0259l/",
  saudade: "/saw\u02c8da.d\u0292i/",
  cafune: "/ka.fu\u02c8n\u025b/",
  algorithm: "/\u02c8\u00e6l.\u0261\u0259.r\u026a\u00f0.\u0259m/",
  translation: "/tr\u00e6nz\u02c8le\u026a.\u0283\u0259n/",
  language: "/\u02c8l\u00e6\u014b.\u0261w\u026ad\u0292/",
  knowledge: "/\u02c8n\u0252l.\u026ad\u0292/",
  architecture: "/\u02c8\u0251\u02d0r.k\u026a.t\u025bk.t\u0283\u025a/",
  philosophy: "/f\u026a\u02c8l\u0252s.\u0259.fi/",
};

// Revised Romanization of Korean Jamo tables (algorithmic for all 11,172 Hangul syllables)
const HANGUL_INITIALS = [
  "g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h",
];
const HANGUL_MEDIALS = [
  "a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i",
];
const HANGUL_FINALS = [
  "", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t",
];

const PINYIN_TONE_CODEPOINTS: Record<string, [number, number, number, number]> = {
  a: [0x0101, 0x00e1, 0x01ce, 0x00e0],
  e: [0x0113, 0x00e9, 0x011b, 0x00e8],
  i: [0x012b, 0x00ed, 0x01d0, 0x00ec],
  o: [0x014d, 0x00f3, 0x01d2, 0x00f2],
  u: [0x016b, 0x00fa, 0x01d4, 0x00f9],
  v: [0x01d6, 0x01d8, 0x01da, 0x01dc],
};
const UMLAUT_U = String.fromCodePoint(0x00fc);

export function katakanaToHiragana(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCharCode(code - 0x60);
    } else {
      out += input[i];
    }
  }
  return out;
}

export function kanaToRomaji(input: string): string {
  const hira = katakanaToHiragana(input);
  let out = "";
  for (let i = 0; i < hira.length; i += 1) {
    const ch = hira[i];
    if (ch === "\u3063") {
      // Sokuon (small tsu) doubles next consonant
      const nextPair = hira.slice(i + 1, i + 3);
      const nextSingle = hira[i + 1] ?? "";
      const nextRomaji = HIRAGANA_DIGRAPHS[nextPair] ?? HIRAGANA_MONOGRAPHS[nextSingle] ?? "";
      if (nextRomaji.startsWith("ch")) {
        out += "t";
      } else if (nextRomaji.length > 0 && /[bcdfghjklmnpqrstvwxyz]/.test(nextRomaji[0])) {
        out += nextRomaji[0];
      }
      continue;
    }
    if (ch === "\u30fc") {
      // Prolonged sound mark extends previous vowel
      const lastVowel = out.slice(-1);
      if (/[aeiou]/.test(lastVowel)) {
        out += lastVowel;
      }
      continue;
    }
    const pair = hira.slice(i, i + 2);
    if (pair.length === 2 && HIRAGANA_DIGRAPHS[pair]) {
      out += HIRAGANA_DIGRAPHS[pair];
      i += 1;
      continue;
    }
    if (HIRAGANA_MONOGRAPHS[ch]) {
      out += HIRAGANA_MONOGRAPHS[ch];
      continue;
    }
    out += ch;
  }
  return out.trim();
}

export function hangulToRomanization(input: string): string {
  let out = "";
  let prevWasHangul = false;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const idx = code - 0xac00;
      const initial = Math.floor(idx / 588);
      const medial = Math.floor((idx % 588) / 28);
      const finalIdx = idx % 28;
      const syllable =
        (HANGUL_INITIALS[initial] ?? "") +
        (HANGUL_MEDIALS[medial] ?? "") +
        (HANGUL_FINALS[finalIdx] ?? "");
      if (prevWasHangul && out.endsWith("ng") && syllable.startsWith("a")) {
        out += "-" + syllable;
      } else {
        out += syllable;
      }
      prevWasHangul = true;
    } else {
      out += input[i];
      prevWasHangul = false;
    }
  }
  return out.trim();
}

export function normalizeNumericPinyin(input: string): string {
  return input.replace(/\b([a-zA-Zv]+)([1-5])\b/g, (_match, rawSyl: string, toneStr: string) => {
    const tone = Number(toneStr);
    const syl = rawSyl.toLowerCase();
    if (tone === 5) return syl.replace(/v/g, UMLAUT_U);
    const idx = tone - 1;
    // Standard pinyin tone placement rule: a/e first, then ou -> o, else last vowel
    let targetPos = -1;
    for (const v of ["a", "e"]) {
      const pos = syl.indexOf(v);
      if (pos !== -1) {
        targetPos = pos;
        break;
      }
    }
    if (targetPos === -1) {
      const ouPos = syl.indexOf("ou");
      if (ouPos !== -1) {
        targetPos = ouPos;
      } else {
        for (let i = syl.length - 1; i >= 0; i -= 1) {
          if (PINYIN_TONE_CODEPOINTS[syl[i]]) {
            targetPos = i;
            break;
          }
        }
      }
    }
    if (targetPos === -1) return syl;
    const ch = syl[targetPos];
    const cp = PINYIN_TONE_CODEPOINTS[ch]?.[idx];
    const marked = cp !== undefined ? String.fromCodePoint(cp) : ch;
    return (syl.slice(0, targetPos) + marked + syl.slice(targetPos + 1)).replace(/v/g, UMLAUT_U);
  });
}

export function hanziToPinyin(input: string): string {
  const parts: string[] = [];
  let matchedCount = 0;
  for (const ch of input) {
    const py = ZH_PINYIN_CHAR_MAP[ch];
    if (py) {
      parts.push(normalizeNumericPinyin(py));
      matchedCount += 1;
    }
  }
  if (matchedCount === 0) return "";
  return parts.join(" ");
}

export function parseFuriganaMarkup(markup: string): RubySegment[] {
  const clean = markup.trim();
  if (!clean) return [];
  const segments: RubySegment[] = [];
  const regex = /([^\s\[\]]+)\[([^\[\]]+)\]/g;
  let lastIndex = 0;
  let match = regex.exec(clean);
  while (match !== null) {
    if (match.index > lastIndex) {
      segments.push({ base: clean.slice(lastIndex, match.index) });
    }
    segments.push({ base: match[1], ruby: match[2] });
    lastIndex = regex.lastIndex;
    match = regex.exec(clean);
  }
  if (lastIndex < clean.length) {
    segments.push({ base: clean.slice(lastIndex) });
  }
  return segments;
}

export function furiganaToHtmlRuby(markup: string): string {
  const segments = parseFuriganaMarkup(markup);
  return segments
    .map((seg) => {
      const base = escapeHtmlSimple(seg.base);
      if (!seg.ruby) return base;
      return `<ruby>${base}<rt>${escapeHtmlSimple(seg.ruby)}</rt></ruby>`;
    })
    .join("");
}

function escapeHtmlSimple(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function hasHiraganaOrKatakana(text: string): boolean {
  return /[\u3040-\u30ff]/.test(text);
}

function hasHanziKanji(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

function hasHangul(text: string): boolean {
  return /[\uac00-\ud7a3]/.test(text);
}

export function generateReadingForWord(params: {
  word: string;
  langCode?: string;
  dictionaryReading?: string;
}): StudyReadingInfo {
  const word = params.word.trim();
  const lang = (params.langCode ?? "").trim().toLowerCase();
  const dictReading = (params.dictionaryReading ?? "").trim();

  if (!word) {
    return { display: "", system: "none" };
  }

  // 1. Dictionary reading already provided (e.g., IPA /.../, kana, furigana, or pinyin)
  if (dictReading) {
    if (dictReading.includes("[") && dictReading.includes("]") && hasHanziKanji(dictReading)) {
      const rubySegments = parseFuriganaMarkup(dictReading);
      const kanaOnly = rubySegments.map((s) => s.ruby ?? s.base).join("");
      const romaji = kanaToRomaji(kanaOnly);
      return {
        display: romaji ? `${kanaOnly} (${romaji})` : kanaOnly,
        system: "furigana",
        furigana: dictReading,
        romaji,
        rubySegments,
      };
    }
    if (hasHiraganaOrKatakana(dictReading)) {
      const romaji = kanaToRomaji(dictReading);
      const furigana = hasHanziKanji(word) ? `${word}[${dictReading}]` : "";
      return {
        display: romaji ? `${dictReading} (${romaji})` : dictReading,
        system: furigana ? "furigana" : "romaji",
        furigana: furigana || undefined,
        romaji,
        rubySegments: furigana ? parseFuriganaMarkup(furigana) : undefined,
      };
    }
    if (/^\/.*\/$/.test(dictReading) || /^\[.*\]$/.test(dictReading)) {
      return {
        display: dictReading,
        system: "ipa",
        ipa: dictReading,
      };
    }
    if (lang.startsWith("zh")) {
      const py = normalizeNumericPinyin(dictReading);
      return { display: py, system: "pinyin", pinyin: py };
    }
    return {
      display: dictReading,
      system: lang.startsWith("ko") ? "korean-rr" : "ipa",
      ipa: dictReading,
    };
  }

  // 2. Korean Hangul algorithmic romanization
  if (hasHangul(word) || lang.startsWith("ko")) {
    const rr = hangulToRomanization(word);
    if (rr && rr !== word) {
      return { display: rr, system: "korean-rr", romaji: rr };
    }
  }

  // 3. Japanese lexicon or pure Kana -> Hepburn Romaji
  if (lang.startsWith("ja") || hasHiraganaOrKatakana(word) || JA_LEXICON[word]) {
    const lex = JA_LEXICON[word];
    if (lex) {
      const romaji = kanaToRomaji(lex.kana);
      return {
        display: `${lex.kana} (${romaji})`,
        system: "furigana",
        furigana: lex.furigana,
        romaji,
        rubySegments: parseFuriganaMarkup(lex.furigana),
      };
    }
    if (hasHiraganaOrKatakana(word)) {
      const romaji = kanaToRomaji(word);
      return {
        display: romaji,
        system: "romaji",
        romaji,
      };
    }
  }

  // 4. Chinese Mandarin Pinyin
  if (lang.startsWith("zh") || hasHanziKanji(word)) {
    const pinyin = hanziToPinyin(word);
    if (pinyin) {
      return {
        display: pinyin,
        system: "pinyin",
        pinyin,
      };
    }
  }

  // 5. IPA Lexicon lookup for Latin-script languages
  const normalizedKey = word
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z-]/g, "");
  if (IPA_LEXICON[normalizedKey]) {
    return {
      display: IPA_LEXICON[normalizedKey],
      system: "ipa",
      ipa: IPA_LEXICON[normalizedKey],
    };
  }

  return { display: "", system: "none" };
}

export function readingSystemLabelKey(system: ReadingSystem): string {
  switch (system) {
    case "furigana":
      return "study.reading_furigana";
    case "romaji":
      return "study.reading_romaji";
    case "pinyin":
      return "study.reading_pinyin";
    case "korean-rr":
      return "study.reading_korean";
    case "ipa":
      return "study.reading_ipa";
    default:
      return "study.reading_none";
  }
}
