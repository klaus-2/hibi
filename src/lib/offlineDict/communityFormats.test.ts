import { describe, it } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import {
  buildSampleYomitanZipBytes,
  isJmdictXmlContent,
  parseJmdictXml,
  parseYomitanTermBankJson,
  parseYomitanZip,
} from "./yomitanParser";
import {
  buildSampleStarDictZipBytes,
  parseStarDictBundle,
  parseStarDictIfo,
  parseStarDictZip,
} from "./stardictParser";
import {
  buildSampleDslText,
  expandDslHeadword,
  isDslTextContent,
  parseDslBytes,
  parseDslContent,
} from "./dslParser";
import {
  detectFormatFromFileNames,
  inspectZipDictionaryFormat,
  parseCommunityDictionaryFiles,
  parseCommunityDictionaryText,
} from "./communityDictLoader";
import { buildDictionaryRecordFromCommunity } from "./offlineDictStorage";
import { OfflineDictionaryIndex } from "./offlineDictIndex";

function encodeUtf16WithBom(text: string, littleEndian: boolean): Uint8Array {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes[0] = littleEndian ? 0xff : 0xfe;
  bytes[1] = littleEndian ? 0xfe : 0xff;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (littleEndian) {
      bytes[2 + i * 2] = code & 0xff;
      bytes[2 + i * 2 + 1] = (code >> 8) & 0xff;
    } else {
      bytes[2 + i * 2] = (code >> 8) & 0xff;
      bytes[2 + i * 2 + 1] = code & 0xff;
    }
  }
  return bytes;
}

async function gzipBytes(raw: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe("Yomitan / Yomichan & JMdict parser", () => {
  it("parses Yomitan v3 .zip with structured-content glossary and readings", async () => {
    const zipBytes = await buildSampleYomitanZipBytes();
    const detected = await inspectZipDictionaryFormat(zipBytes);
    assert.equal(detected, "yomitan");

    const parsed = await parseYomitanZip(zipBytes, "jmdict-mini.zip");
    assert.equal(parsed.subformat, "yomitan-zip");
    assert.equal(parsed.title, "JMdict Mini (Yomitan v3)");
    assert.equal(parsed.sourceLang, "JP");
    assert.equal(parsed.targetLang, "EN");
    assert.equal(parsed.entries.length, 5);

    const taberu = parsed.entries.find((e) => e.term === "食べる");
    assert.ok(taberu);
    assert.equal(taberu.reading, "たべる");
    assert.ok(taberu.definition.includes("to eat"));
    assert.ok(taberu.synonyms.includes("たべる"));
  });

  it("parses standalone Yomitan term_bank JSON (v1 and v3)", () => {
    const json = JSON.stringify([
      ["走る", "はしる", "v5r", "v5", 90, ["to run", "to dash"], 1001, "common"],
      ["飲む", "のむ", "v5m", "v5", 88, "to drink; to swallow"],
    ]);
    const res = parseYomitanTermBankJson(json, "term_bank_1.json");
    assert.equal(res.subformat, "yomitan-json");
    assert.equal(res.entries.length, 2);
    assert.equal(res.entries[0].term, "走る");
    assert.equal(res.entries[1].term, "飲む");
    assert.ok(res.entries[1].definition.includes("to drink"));
  });

  it("parses JMdict XML with POS entities, multiple readings, and multiple senses", () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<JMdict>",
      "  <entry>",
      "    <ent_seq>1358280</ent_seq>",
      "    <k_ele><keb>食べる</keb></k_ele>",
      "    <r_ele><reb>たべる</reb></r_ele>",
      "    <sense>",
      "      <pos>&v1;</pos>",
      "      <gloss>to eat</gloss>",
      "    </sense>",
      "    <sense>",
      "      <gloss>to live on</gloss>",
      "      <gloss>to make a living</gloss>",
      "    </sense>",
      "  </entry>",
      "</JMdict>",
    ].join("\n");

    assert.equal(isJmdictXmlContent(xml), true);
    const parsed = parseJmdictXml(xml, "JMdict_e.xml");
    assert.equal(parsed.subformat, "jmdict-xml");
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0].term, "食べる");
    assert.equal(parsed.entries[0].reading, "たべる");
    assert.ok(parsed.entries[0].partOfSpeech?.includes("v1"));
    assert.ok(parsed.entries[0].definition.includes("1. to eat"));
    assert.ok(parsed.entries[0].definition.includes("2. to live on"));
  });
});

describe("StarDict binary parser (32-bit, 64-bit, .dict.dz, .syn & multi-file bundle)", () => {
  it("parses 32-bit StarDict .zip with phonetic readings and .syn synonyms", async () => {
    const zipBytes = await buildSampleStarDictZipBytes({ idxOffsetBits: 32, gzipDict: false });
    const detected = await inspectZipDictionaryFormat(zipBytes);
    assert.equal(detected, "stardict");

    const parsed = await parseStarDictZip(zipBytes, "hibi-stardict-32.zip");
    assert.equal(parsed.meta.idxoffsetbits, 32);
    assert.equal(parsed.meta.sametypesequence, "tm");
    assert.equal(parsed.entries.length, 5);
    assert.ok(parsed.synonymCount >= 5);

    const correr = parsed.entries.find((e) => e.term === "correr");
    assert.ok(correr);
    assert.equal(correr.reading, "/koˈʁeɾ/");
    assert.ok(correr.synonyms.includes("disparar"));
  });

  it("parses 64-bit StarDict (idxoffsetbits=64) with gzipped .dict.dz payload", async () => {
    const zipBytes = await buildSampleStarDictZipBytes({ idxOffsetBits: 64, gzipDict: true });
    const parsed = await parseStarDictZip(zipBytes, "hibi-stardict-64.zip");
    assert.equal(parsed.meta.idxoffsetbits, 64);
    assert.equal(parsed.entries.length, 5);

    const meokda = parsed.entries.find((e) => e.term === "먹다");
    assert.ok(meokda);
    assert.equal(meokda.reading, "meok-da");
    assert.ok(meokda.definition.includes("To eat"));
  });

  it("parses multi-file StarDict bundle via parseCommunityDictionaryFiles", async () => {
    const zipBytes = await buildSampleStarDictZipBytes({ idxOffsetBits: 32, gzipDict: true });
    const zip = await JSZip.loadAsync(zipBytes);
    const ifo = await zip.file(/\.ifo$/i)[0].async("uint8array");
    const idx = await zip.file(/\.idx$/i)[0].async("uint8array");
    const dict = await zip.file(/\.dict\.dz$/i)[0].async("uint8array");
    const syn = await zip.file(/\.syn$/i)[0].async("uint8array");

    assert.equal(detectFormatFromFileNames(["test.ifo", "test.idx", "test.dict.dz"]), "stardict");
    const meta = parseStarDictIfo(new TextDecoder().decode(ifo));
    assert.equal(meta.wordcount, 5);

    const directBundle = await parseStarDictBundle({
      ifoBytes: ifo,
      idxBytes: idx,
      dictBytes: dict,
      synBytes: syn,
      fileName: "hibi-sample.ifo",
    });
    assert.equal(directBundle.entries.length, 5);

    const loaded = await parseCommunityDictionaryFiles([
      { name: "hibi-sample.ifo", bytes: ifo },
      { name: "hibi-sample.idx", bytes: idx },
      { name: "hibi-sample.dict.dz", bytes: dict },
      { name: "hibi-sample.syn", bytes: syn },
    ]);
    assert.equal(loaded.format, "stardict");
    assert.equal(loaded.subformat, "stardict-bundle");
    assert.equal(loaded.entries.length, 5);
  });
});

describe("ABBYY Lingvo DSL parser (UTF-8, UTF-16LE, UTF-16BE, .dsl.dz)", () => {
  it("expands DSL headword optional (...) and unsorted {...} markers accurately", () => {
    assert.deepEqual(expandDslHeadword("colo(u)r"), ["colour", "color"]);
    assert.deepEqual(expandDslHeadword("{to }run"), ["run", "to run"]);
  });

  it("parses UTF-8, UTF-16LE BOM, UTF-16BE BOM, and gzipped .dsl.dz identically", async () => {
    const sampleText = buildSampleDslText();
    assert.equal(isDslTextContent(sampleText), true);

    const utf8 = parseDslContent(sampleText, { fileName: "sample.dsl" });
    assert.equal(utf8.title, "Hibi Lingvo Core Verbs (DSL)");
    assert.equal(utf8.sourceLang, "EN");
    assert.equal(utf8.targetLang, "EN");
    assert.equal(utf8.entries.length, 4);

    const runEntry = utf8.entries.find((e) => e.term === "run");
    assert.ok(runEntry);
    assert.equal(runEntry.reading, "/rʌn/");
    assert.equal(runEntry.partOfSpeech, "v.");
    assert.ok(runEntry.example?.includes("under a millisecond"));
    assert.ok(runEntry.synonyms.includes("to run"));
    assert.ok(runEntry.synonyms.includes("sprint"));
    assert.ok(runEntry.synonyms.includes("execute"));

    const colorEntry = utf8.entries.find((e) => e.term === "colour");
    assert.ok(colorEntry);
    assert.ok(colorEntry.synonyms.includes("color"));

    // UTF-16LE BOM
    const utf16leBytes = encodeUtf16WithBom(sampleText, true);
    const parsedLe = await parseDslBytes(utf16leBytes, "sample-le.dsl");
    assert.equal(parsedLe.encoding, "utf-16le");
    assert.equal(parsedLe.entries.length, utf8.entries.length);

    // UTF-16BE BOM
    const utf16beBytes = encodeUtf16WithBom(sampleText, false);
    const parsedBe = await parseDslBytes(utf16beBytes, "sample-be.dsl");
    assert.equal(parsedBe.encoding, "utf-16be");
    assert.equal(parsedBe.entries.length, utf8.entries.length);

    // Gzipped .dsl.dz containing UTF-16LE
    const gzLeBytes = await gzipBytes(utf16leBytes);
    const parsedGz = await parseDslBytes(gzLeBytes, "sample-le.dsl.dz");
    assert.equal(parsedGz.encoding, "utf-16le");
    assert.equal(parsedGz.compression, "gzip");
    assert.equal(parsedGz.entries.length, utf8.entries.length);
  });
});

describe("End-to-end OfflineDictionaryIndex with community formats + lemmatization", () => {
  it("resolves inflected JP/KO/PT/EN queries directly across Yomitan, StarDict, and DSL records", async () => {
    const yomitanZip = await buildSampleYomitanZipBytes();
    const stardictZip = await buildSampleStarDictZipBytes({ idxOffsetBits: 64, gzipDict: true });
    const dslText = buildSampleDslText();

    const yomitanParsed = await parseCommunityDictionaryFiles([
      { name: "jmdict-mini.zip", bytes: yomitanZip },
    ]);
    const stardictParsed = await parseCommunityDictionaryFiles([
      { name: "hibi-verbs.zip", bytes: stardictZip },
    ]);
    const dslParsed = parseCommunityDictionaryText(dslText, "dsl", "hibi-lingvo.dsl");

    const records = [
      buildDictionaryRecordFromCommunity({ fileName: "jmdict-mini.zip", parsed: yomitanParsed }),
      buildDictionaryRecordFromCommunity({ fileName: "hibi-verbs.zip", parsed: stardictParsed }),
      buildDictionaryRecordFromCommunity({ fileName: "hibi-lingvo.dsl", parsed: dslParsed }),
    ];

    const index = new OfflineDictionaryIndex();
    const stats = index.rebuild(records);
    assert.equal(stats.communityDictionaryCount, 3);
    assert.equal(stats.enabledDictionaryCount, 3);
    assert.ok(stats.totalEntries >= 14);

    // Japanese deep conjugation -> 食べる in Yomitan + DSL
    const jpLookup = index.lookupSingleWord("食べられなかった");
    assert.ok(jpLookup.matches.length >= 1);
    assert.equal(jpLookup.matches[0].entry.term, "食べる");
    assert.equal(jpLookup.matches[0].matchType, "lemma");
    assert.equal(jpLookup.matches[0].matchedLemma, "食べる");
    assert.deepEqual(jpLookup.matches[0].deinflectionChain, [
      "potential_passive",
      "negative",
      "past",
    ]);

    // Katakana surface -> たべる reading synonym -> 食べる entry
    const kataLookup = index.lookupSingleWord("タベラレナカッタ");
    assert.equal(kataLookup.matches[0]?.entry.term, "食べる");
    assert.equal(kataLookup.matches[0]?.matchType, "lemma");

    // Portuguese gerund -> correr in StarDict + DSL
    const ptSearch = index.search("correndo");
    assert.ok(ptSearch.matches.length >= 1);
    assert.equal(ptSearch.matches[0].entry.term, "correr");
    assert.equal(ptSearch.matches[0].matchType, "lemma");
    assert.equal(ptSearch.matches[0].matchedLemma, "correr");

    // Korean formal past -> 먹다 in StarDict
    const koSearch = index.search("먹었습니다");
    assert.ok(koSearch.matches.length >= 1);
    assert.equal(koSearch.matches[0].entry.term, "먹다");
    assert.equal(koSearch.matches[0].matchType, "lemma");
    assert.equal(koSearch.matches[0].matchedLemma, "먹다");

    // DSL optional headword expansion: both "colour" and "color" resolve immediately
    const ukColor = index.lookupSingleWord("colour");
    const usColor = index.lookupSingleWord("color");
    assert.equal(ukColor.matches[0]?.entry.term, "colour");
    assert.equal(usColor.matches[0]?.entry.term, "colour");

    // English gerund -> run in DSL
    const enRunning = index.search("running");
    assert.equal(enRunning.matches[0]?.entry.term, "run");
    assert.equal(enRunning.matches[0]?.matchType, "lemma");
  });
});
