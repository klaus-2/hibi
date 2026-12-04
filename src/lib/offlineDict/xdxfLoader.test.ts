import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import JSZip from "jszip";
import {
  buildSampleXdxfXml,
  decodeXdxfBytes,
  decodeXmlEntities,
  detectXdxfFormat,
  expandXdxfHeadwordOpt,
  isXdxfAbortError,
  isXdxfFileName,
  isXdxfXmlContent,
  normalizeXdxfLangCode,
  parseXdxfEntries,
  serializeEntriesToXdxf,
} from "./xdxfParser";
import { decodeAndParseXdxfFile } from "./xdxfWorkerClient";
import type { XdxfProgressEvent } from "./offlineDictTypes";
import { OfflineDictionaryIndex } from "./offlineDictIndex";
import {
  BUILTIN_OFFLINE_XDXF_PACKS,
  buildDictionaryRecordFromXdxf,
} from "./offlineDictStorage";

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/**
 * Wraps a standard gzip payload with an RFC 1952 FEXTRA "RA" subfield
 * (the exact signature produced by dictzip / .dz files).
 */
function buildDictZipBytes(xml: string): Uint8Array {
  const gz = new Uint8Array(gzipSync(Buffer.from(xml, "utf8")));
  // Standard gzip header is 10 bytes: [1f, 8b, 08, flg, mtime(4), xfl, os]
  const header = gz.slice(0, 10);
  // Set FEXTRA bit (0x04)
  header[3] = (header[3] ?? 0) | 0x04;
  // DictZip FEXTRA: XLEN=10, SI1='R', SI2='A', LEN=6, VER=1, CHLEN=58315, CHCNT=0
  const fextra = new Uint8Array([
    10, 0, // XLEN = 10 bytes
    0x52, 0x41, // 'R', 'A'
    6, 0, // subfield length = 6
    1, 0, // DictZip version 1
    0xcb, 0xe3, // chunk length
    0, 0, // chunk count
  ]);
  const bodyAndTrailer = gz.slice(10);
  const combined = new Uint8Array(header.length + fextra.length + bodyAndTrailer.length);
  combined.set(header, 0);
  combined.set(fextra, header.length);
  combined.set(bodyAndTrailer, header.length + fextra.length);
  return combined;
}

test("xdxfLoader — detects filenames, language codes, entities & expands <opt> headwords", () => {
  assert.equal(isXdxfFileName("eng-por.xdxf"), true);
  assert.equal(isXdxfFileName("wiktionary.xdxf.gz"), true);
  assert.equal(isXdxfFileName("dict.xdxf.dz"), true);
  assert.equal(isXdxfFileName("archive.xdxf.zip"), true);
  assert.equal(isXdxfFileName("legacy.dz"), true);
  assert.equal(isXdxfFileName("terms.csv"), false);

  assert.equal(normalizeXdxfLangCode("ENG", "AUTO"), "EN");
  assert.equal(normalizeXdxfLangCode("POR", "AUTO"), "PT");
  assert.equal(normalizeXdxfLangCode("JPN", "AUTO"), "JP");
  assert.equal(normalizeXdxfLangCode("pt-BR", "AUTO"), "PT-BR");
  assert.equal(normalizeXdxfLangCode(undefined, "AUTO"), "AUTO");

  assert.equal(decodeXmlEntities("A &amp; B &#x2192; &#67; &lt;tag&gt;"), "A & B → C <tag>");

  const colourOpt = expandXdxfHeadwordOpt("colo<opt>u</opt>r");
  assert.equal(colourOpt.primary, "colour");
  assert.deepEqual(colourOpt.variants, ["color"]);

  const bookOpt = expandXdxfHeadwordOpt("book<opt>s</opt>");
  assert.equal(bookOpt.primary, "book");
  assert.deepEqual(bookOpt.variants, ["books"]);

  const multiOpt = expandXdxfHeadwordOpt("<opt>re</opt>build<opt>s</opt>");
  assert.equal(multiOpt.primary, "build");
  assert.ok(multiOpt.variants.includes("rebuilds"));
  assert.ok(multiOpt.variants.includes("rebuild"));
  assert.ok(multiOpt.variants.includes("builds"));

  assert.equal(isXdxfXmlContent('<?xml version="1.0"?><xdxf format="logical"></xdxf>'), true);
  assert.equal(isXdxfXmlContent("term,definition\nhello,world"), false);
});

test("xdxfLoader — parses XDXF Logical v0.34 with meta_info, abbreviations, <opt>, multiple <k>, multi-sense <def>, <ex>, <sr>, <ant>, <etm>", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xdxf lang_from="ENG" lang_to="POR" format="logical" revision="034">
  <meta_info>
    <title>Test Logical Dictionary</title>
    <full_title>Complete Logical Test Dictionary (EN-PT)</full_title>
    <description>Comprehensive XDXF 0.34 fixture.</description>
    <file_ver>2.1</file_ver>
    <abbreviations>
      <abbr_def type="grm"><abbr_k>n.</abbr_k><abbr_v>noun</abbr_v></abbr_def>
      <abbr_def type="grm"><abbr_k>v.</abbr_k><abbr_v>verb</abbr_v></abbr_def>
      <abbr_def type="knl"><abbr_k>CS</abbr_k><abbr_v>Computer Science</abbr_v></abbr_def>
    </abbreviations>
  </meta_info>
  <lexicon>
    <ar>
      <k>colo<opt>u</opt>r</k>
      <k>hue</k>
      <tr>ˈkʌl.ə(r)</tr>
      <gr><abbr>n.</abbr></gr>
      <categ>optics</categ>
      <etm>Old French colour, from Latin color</etm>
      <def>
        <deftext>Sensação visual produzida por diferentes comprimentos de onda de luz.</deftext>
        <ex><ex_orig>Warm colours energize the interface.</ex_orig><ex_tran>Cores quentes dão energia à interface.</ex_tran></ex>
      </def>
      <def>
        <deftext>Matiz, tonalidade ou pigmento.</deftext>
      </def>
      <sr><kref>shade</kref><kref>tint</kref></sr>
      <ant>monochrome</ant>
    </ar>
    <ar>
      <k>cache<opt>s</opt></k>
      <tr>kæʃ</tr>
      <gr><abbr>n.</abbr></gr>
      <dom><abbr>CS</abbr></dom>
      <def><dtrn><![CDATA[Memória rápida de acesso O(1) para dados frequentes & reutilizados.]]></dtrn></def>
    </ar>
  </lexicon>
</xdxf>`;

  const parsed = parseXdxfEntries(xml);
  assert.equal(parsed.meta.formatVariant, "logical");
  assert.equal(parsed.meta.revision, "034");
  assert.equal(parsed.sourceLang, "EN");
  assert.equal(parsed.targetLang, "PT");
  assert.equal(parsed.title, "Test Logical Dictionary");
  assert.equal(parsed.meta.fullTitle, "Complete Logical Test Dictionary (EN-PT)");
  assert.equal(Object.keys(parsed.meta.abbreviations).length, 3);
  assert.equal(parsed.entries.length, 2);

  const first = parsed.entries[0];
  assert.equal(first.term, "colour");
  assert.equal(first.reading, "ˈkʌl.ə(r)");
  assert.equal(first.partOfSpeech, "noun");
  assert.match(first.definition, /1\. Sensação visual/);
  assert.match(first.definition, /2\. Matiz, tonalidade/);
  assert.match(first.example ?? "", /Warm colours energize the interface\. — Cores quentes/);
  assert.ok(first.synonyms.includes("color"));
  assert.ok(first.synonyms.includes("hue"));
  assert.ok(first.synonyms.includes("shade"));
  assert.ok(first.synonyms.includes("tint"));
  assert.ok(first.tags.includes("optics"));
  assert.ok(first.extras.some((e) => e.label === "Etm" && e.value.includes("Latin color")));
  assert.ok(first.extras.some((e) => e.label === "Ant" && e.value.includes("monochrome")));

  const second = parsed.entries[1];
  assert.equal(second.term, "cache");
  assert.ok(second.synonyms.includes("caches"));
  assert.equal(second.definition, "Memória rápida de acesso O(1) para dados frequentes & reutilizados.");
  assert.ok(second.tags.includes("Computer Science"));
});

test("xdxfLoader — parses legacy XDXF Visual v0.29-0.31 format cleanly", () => {
  const visualXml = `<?xml version="1.0" encoding="UTF-8"?>
<xdxf lang_from="ENG" lang_to="POR" format="visual">
  <full_name>Legacy Visual Concise Dictionary</full_name>
  <description>Classic visual XDXF format.</description>
  <ar><k>serendipity</k>
    <tr>ˌser.ənˈdɪp.ɪ.ti</tr>
    <i>n.</i> <c c="green">Descoberta feliz feita por acaso</c> enquanto se busca outra coisa.
    <ex>Finding that library was pure serendipity.</ex>
  </ar>
  <ar><k>ephemeral</k>
    <abr>adj.</abr> Passageiro; que dura muito pouco tempo.
  </ar>
</xdxf>`;

  const det = detectXdxfFormat(visualXml);
  assert.equal(det.valid, true);
  assert.equal(det.formatVariant, "visual");
  assert.equal(det.title, "Legacy Visual Concise Dictionary");
  assert.equal(det.entryCount, 2);

  const parsed = parseXdxfEntries(visualXml);
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0].term, "serendipity");
  assert.equal(parsed.entries[0].reading, "ˌser.ənˈdɪp.ɪ.ti");
  assert.match(parsed.entries[0].definition, /Descoberta feliz feita por acaso/);
  assert.equal(parsed.entries[0].example, "Finding that library was pure serendipity.");
  assert.equal(parsed.entries[1].term, "ephemeral");
  assert.match(parsed.entries[1].definition, /Passageiro/);
});

test("xdxfLoader — enforces security hardening (XXE ignored, <script>/<style> stripped, invalid root rejected)", () => {
  const hostileXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xdxf [
  <!ENTITY xxe SYSTEM "file:///etc/passwd">
]>
<xdxf lang_from="ENG" lang_to="POR" format="logical" revision="034">
  <meta_info><title>Hardened Test</title></meta_info>
  <lexicon>
    <ar>
      <k>safe</k>
      <script>alert("xss")</script>
      <style>body{display:none}</style>
      <def><deftext>Seguro &xxe; e protegido.</deftext></def>
    </ar>
  </lexicon>
</xdxf>`;

  const parsed = parseXdxfEntries(hostileXml);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].term, "safe");
  assert.equal(parsed.entries[0].definition.includes("alert"), false);
  assert.equal(parsed.entries[0].definition.includes("display:none"), false);
  assert.equal(parsed.entries[0].definition.includes("/etc/passwd"), false);
  assert.match(parsed.entries[0].definition, /Seguro/);

  assert.throws(() => parseXdxfEntries("<not_xdxf><ar><k>a</k>b</ar></not_xdxf>"));
});

test("xdxfLoader — decodes Gzip (.xdxf.gz), DictZip (.xdxf.dz), ZIP (.xdxf.zip) & UTF-16LE BOM containers", async () => {
  const sampleXml = buildSampleXdxfXml();

  // 1. Plain Gzip (.xdxf.gz)
  const gzBytes = new Uint8Array(gzipSync(Buffer.from(sampleXml, "utf8")));
  const gzDecoded = await decodeXdxfBytes(gzBytes, "sample.xdxf.gz");
  assert.equal(gzDecoded.compression, "gzip");
  assert.equal(parseXdxfEntries(gzDecoded.xmlText).entries.length, 3);

  // 2. DictZip (.xdxf.dz) with RFC 1952 FEXTRA RA
  const dzBytes = buildDictZipBytes(sampleXml);
  const dzDecoded = await decodeXdxfBytes(dzBytes, "sample.xdxf.dz");
  assert.equal(dzDecoded.compression, "dictzip");
  assert.equal(parseXdxfEntries(dzDecoded.xmlText).entries.length, 3);

  // 3. ZIP archive (.xdxf.zip)
  const zip = new JSZip();
  zip.file("README.txt", "Metadata");
  zip.file("dict/sample.xdxf", sampleXml);
  const zipBytes = await zip.generateAsync({ type: "uint8array" });
  const zipDecoded = await decodeXdxfBytes(zipBytes, "bundle.xdxf.zip");
  assert.equal(zipDecoded.compression, "zip");
  assert.equal(parseXdxfEntries(zipDecoded.xmlText).entries.length, 3);

  // 4. UTF-16LE with BOM
  const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(sampleXml, "utf16le")]);
  const utf16Decoded = await decodeXdxfBytes(new Uint8Array(utf16Buf), "utf16.xdxf");
  assert.equal(utf16Decoded.compression, "none");
  assert.equal(parseXdxfEntries(utf16Decoded.xmlText).entries.length, 3);
});

test("xdxfLoader — round-trips entries through serializeEntriesToXdxf -> parseXdxfEntries", () => {
  const sample = parseXdxfEntries(buildSampleXdxfXml());
  const serialized = serializeEntriesToXdxf(sample.entries, {
    name: "Roundtrip Lexicon",
    sourceLang: "EN",
    targetLang: "PT",
    description: "Exported from Hibi",
  });
  const reparsed = parseXdxfEntries(serialized);
  assert.equal(reparsed.entries.length, sample.entries.length);
  assert.equal(reparsed.title, "Roundtrip Lexicon");
  assert.equal(reparsed.entries[0].term, sample.entries[0].term);
  assert.equal(reparsed.entries[0].reading, sample.entries[0].reading);
});

test("xdxfLoader — sub-millisecond O(1) single-word lookup benchmark across 25,000 XDXF entries", () => {
  const articles: string[] = [];
  for (let i = 0; i < 25_000; i++) {
    const base = `lexword${String(i).padStart(5, "0")}`;
    articles.push(
      `<ar><k>${base}<opt>s</opt></k><tr>/lɛks.${i}/</tr><gr>n.</gr><def><deftext>Definition for ${base} in high-speed benchmark.</deftext></def></ar>`
    );
  }
  // Include tricky diacritic, hyphenated, and multi-headword entries
  articles.push(
    `<ar><k>co-operate</k><k>collaborate</k><tr>kəʊˈɒp.ə.reɪt</tr><gr>v.</gr><def><deftext>Trabalhar em conjunto para um objetivo comum.</deftext></def></ar>`
  );
  articles.push(
    `<ar><k>résumé</k><tr>ˈrez.juː.meɪ</tr><gr>n.</gr><def><deftext>Currículo ou resumo profissional.</deftext></def></ar>`
  );

  const xml = `<?xml version="1.0" encoding="UTF-8"?><xdxf lang_from="ENG" lang_to="POR" format="logical" revision="034"><meta_info><title>Benchmark 25k XDXF</title></meta_info><lexicon>${articles.join("")}</lexicon></xdxf>`;
  const record = buildDictionaryRecordFromXdxf({
    id: "bench-xdxf-25k",
    name: "Benchmark 25k XDXF",
    fileName: "bench-25k.xdxf",
    rawXdxf: xml,
  });
  assert.equal(record.entryCount, 25_002);
  assert.equal(record.sourceFormat, "xdxf");
  assert.ok(record.parsedEntries && record.parsedEntries.length === 25_002);

  const index = new OfflineDictionaryIndex();
  const stats = index.rebuild([record]);
  assert.equal(stats.totalEntries, 25_002);
  assert.equal(stats.xdxfDictionaryCount, 1);

  // Verify exact, <opt> variant, secondary <k>, diacritic-folded, and hyphen-folded single-word hits
  const baseHit = index.lookupSingleWord("lexword18420");
  assert.equal(baseHit.matches.length, 1);
  assert.equal(baseHit.matches[0].entry.term, "lexword18420");

  const optVariantHit = index.lookupSingleWord("lexword18420s");
  assert.equal(optVariantHit.matches.length, 1);
  assert.equal(optVariantHit.matches[0].entry.term, "lexword18420");

  const secondaryHit = index.lookupSingleWord("collaborate");
  assert.equal(secondaryHit.matches.length, 1);
  assert.equal(secondaryHit.matches[0].entry.term, "co-operate");

  const foldedHyphenHit = index.lookupSingleWord("cooperate");
  assert.equal(foldedHyphenHit.matches.length, 1);
  assert.equal(foldedHyphenHit.matches[0].entry.term, "co-operate");

  const diacriticHit = index.lookupSingleWord("resume");
  assert.equal(diacriticHit.matches.length, 1);
  assert.equal(diacriticHit.matches[0].entry.term, "résumé");

  // Warmup + measure 1,000 O(1) lookups across 25,000 entries
  for (let i = 0; i < 100; i++) {
    index.lookupSingleWord(`lexword${String((i * 173) % 25_000).padStart(5, "0")}`);
  }
  const t0 = performance.now();
  const iterations = 1_000;
  for (let i = 0; i < iterations; i++) {
    const res = index.lookupSingleWord(`lexword${String((i * 23) % 25_000).padStart(5, "0")}s`);
    assert.equal(res.matches.length, 1);
  }
  const avgMs = (performance.now() - t0) / iterations;
  assert.ok(avgMs < 0.5, `Expected sub-millisecond O(1) lookup (<0.5ms avg), got ${avgMs.toFixed(4)}ms`);
});

test("xdxfLoader — built-in XDXF starter pack parses cleanly and resolves <opt> variants", () => {
  assert.ok(BUILTIN_OFFLINE_XDXF_PACKS.length >= 1);
  const pack = BUILTIN_OFFLINE_XDXF_PACKS[0];
  const record = buildDictionaryRecordFromXdxf({
    id: pack.id,
    name: pack.name,
    fileName: pack.fileName,
    rawXdxf: pack.rawXdxf,
    builtIn: true,
  });
  const index = new OfflineDictionaryIndex();
  index.rebuild([record]);

  // "color" matches "colo<opt>u</opt>r" via expanded headword variant
  const colorRes = index.lookupSingleWord("color");
  assert.equal(colorRes.matches.length, 1);
  assert.equal(colorRes.matches[0].entry.term, "colour");

  // "heuristics" matches "heuristic<opt>s</opt>"
  const heurRes = index.lookupSingleWord("heuristics");
  assert.equal(heurRes.matches.length, 1);
  assert.equal(heurRes.matches[0].entry.term, "heuristic");

  // "heuristic" also matches primary form
  const heurSingRes = index.lookupSingleWord("heuristic");
  assert.equal(heurSingRes.matches.length, 1);
  assert.equal(heurSingRes.matches[0].entry.term, "heuristic");
});

test("xdxfLoader — accepts <tr>-only transliteration dictionaries (kana, pinyin, romaji) while still skipping empty <ar>", () => {
  const translitXml = `<?xml version="1.0" encoding="UTF-8"?>
<xdxf lang_from="JPN" lang_to="ENG" format="visual">
  <full_name>CJK Transliteration Lexicon</full_name>
  <ar><k>漢字</k><tr>かんじ</tr><gr>n.</gr><ex>漢字を読む。</ex><categ>jlpt-n5</categ><etm>Middle Chinese</etm></ar>
  <ar><k>北京</k><tr>Běijīng</tr></ar>
  <ar><k>東京</k><tr>とうきょう</tr><tr>Tōkyō</tr></ar>
  <ar><k>empty_without_tr</k></ar>
</xdxf>`;

  const parsed = parseXdxfEntries(translitXml);
  assert.equal(parsed.entries.length, 3);
  assert.equal(parsed.skippedArticles, 1);

  assert.equal(parsed.entries[0].term, "漢字");
  assert.equal(parsed.entries[0].reading, "かんじ");
  assert.equal(parsed.entries[0].definition, "かんじ");
  assert.equal(parsed.entries[0].partOfSpeech, "n.");
  assert.equal(parsed.entries[0].example, "漢字を読む。");
  assert.deepEqual(parsed.entries[0].tags, ["jlpt-n5"]);
  assert.ok(parsed.entries[0].extras.some((e) => e.label === "Etm" && e.value === "Middle Chinese"));

  assert.equal(parsed.entries[1].term, "北京");
  assert.equal(parsed.entries[1].definition, "Běijīng");

  assert.equal(parsed.entries[2].term, "東京");
  assert.equal(parsed.entries[2].definition, "とうきょう · Tōkyō");

  const record = buildDictionaryRecordFromXdxf({
    id: "translit-test",
    fileName: "translit.xdxf",
    rawXdxf: translitXml,
  });
  const index = new OfflineDictionaryIndex();
  index.rebuild([record]);

  const kanjiHit = index.lookupSingleWord("漢字");
  assert.equal(kanjiHit.matches.length, 1);
  assert.equal(kanjiHit.matches[0].entry.definition, "かんじ");

  const beijingHit = index.lookupSingleWord("北京");
  assert.equal(beijingHit.matches.length, 1);
  assert.equal(beijingHit.matches[0].entry.definition, "Běijīng");
});

test("xdxfLoader — extracts Visual <ire> synonyms cleanly without leaking into definition or colliding with <iref>", () => {
  const visualIreXml = `<?xml version="1.0" encoding="UTF-8"?>
<xdxf lang_from="ENG" lang_to="ENG" format="visual">
  <full_name>Visual Synonyms &amp; Refs Dictionary</full_name>
  <ar>
    <k>pre<nu>1</nu>fast</k>
    <i>adj.</i> Moving or capable of moving at high speed.
    <ire>quick</ire>
    <ire>rapid, swift; brisk</ire>
    <ire><kref>nimble</kref></ire>
    <co>Reference: <iref href="https://example.org/fast">External Docs</iref></co>
  </ar>
  <ar>
    <k>bright</k>
    <def>
      <deftext>Giving out or reflecting much light.</deftext>
      <sr>
        <kref type="syn">luminous</kref>
        <kref type="ant">dim</kref>
      </sr>
    </def>
  </ar>
</xdxf>`;

  const parsed = parseXdxfEntries(visualIreXml);
  assert.equal(parsed.entries.length, 2);

  const fast = parsed.entries[0];
  assert.equal(fast.term, "prefast");
  assert.match(fast.definition, /Moving or capable of moving at high speed\./);
  // <ire> content must NOT leak into definition
  assert.equal(fast.definition.includes("quick"), false);
  assert.equal(fast.definition.includes("nimble"), false);
  // All <ire> synonyms extracted & deduplicated, and <iref> is NOT treated as <ire>
  assert.deepEqual(fast.synonyms, ["quick", "rapid", "swift", "brisk", "nimble"]);
  assert.equal(fast.synonyms.some((s) => s.includes("External Docs")), false);

  // <sr><kref type="ant"> routes to Ant extras instead of synonyms
  const bright = parsed.entries[1];
  assert.deepEqual(bright.synonyms, ["luminous"]);
  assert.ok(bright.extras.some((e) => e.label === "Ant" && e.value === "dim"));

  // Synonyms from <ire> are searchable in O(1) index
  const record = buildDictionaryRecordFromXdxf({
    id: "visual-ire-test",
    fileName: "visual-ire.xdxf",
    rawXdxf: visualIreXml,
  });
  const index = new OfflineDictionaryIndex();
  index.rebuild([record]);
  const synHit = index.lookupSingleWord("brisk");
  assert.equal(synHit.matches.length, 1);
  assert.equal(synHit.matches[0].entry.term, "prefast");
  assert.equal(synHit.matches[0].matchType, "synonym");
});

test("xdxfLoader — emits granular decompressing/parsing progress events and honors AbortSignal cancellation", async () => {
  const articles: string[] = [];
  for (let i = 0; i < 4_000; i++) {
    articles.push(
      `<ar><k>term${i}</k><tr>/tɜːrm.${i}/</tr><def><deftext>Progress verification entry number ${i} for XDXF stream.</deftext></def></ar>`
    );
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?><xdxf lang_from="ENG" lang_to="POR" format="logical" revision="034"><meta_info><title>Progress Test</title></meta_info><lexicon>${articles.join("")}</lexicon></xdxf>`;
  const gzBytes = new Uint8Array(gzipSync(Buffer.from(xml, "utf8")));

  const events: XdxfProgressEvent[] = [];
  const output = await decodeAndParseXdxfFile(gzBytes, "progress-test.xdxf.gz", {
    onProgress: (ev) => events.push(ev),
  });

  assert.equal(output.result.entries.length, 4_000);
  const decompEvents = events.filter((e) => e.phase === "decompressing");
  const parseEvents = events.filter((e) => e.phase === "parsing");
  assert.ok(decompEvents.length >= 2, "Expected decompressing start and completion events");
  assert.equal(decompEvents[decompEvents.length - 1].percent, 100);
  assert.ok(parseEvents.length >= 2, "Expected parsing start and completion events");
  assert.equal(parseEvents[0].percent, 0);
  assert.equal(parseEvents[parseEvents.length - 1].percent, 100);
  assert.equal(parseEvents[parseEvents.length - 1].entriesParsed, 4_000);

  // Verify ZIP archive emits determinate 0..100% decompression progress
  const zip = new JSZip();
  zip.file("dict.xdxf", xml);
  const zipBytes = await zip.generateAsync({ type: "uint8array" });
  const zipEvents: XdxfProgressEvent[] = [];
  await decodeAndParseXdxfFile(zipBytes, "progress-test.xdxf.zip", {
    onProgress: (ev) => zipEvents.push(ev),
  });
  assert.ok(zipEvents.some((e) => e.phase === "decompressing" && e.percent !== null));
  assert.ok(zipEvents.some((e) => e.phase === "parsing" && e.percent === 100));

  // Verify AbortSignal cancels cleanly without leaking
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () => decodeAndParseXdxfFile(gzBytes, "aborted.xdxf.gz", { signal: preAborted.signal }),
    (err: unknown) => isXdxfAbortError(err)
  );

  const midParseAbort = new AbortController();
  assert.throws(
    () =>
      parseXdxfEntries(xml, {
        signal: midParseAbort.signal,
        onProgress: (ev) => {
          if (ev.phase === "parsing") midParseAbort.abort();
        },
      }),
    (err: unknown) => isXdxfAbortError(err)
  );
});

test("xdxfLoader — validates real third-party xdxf.org dictionaries (Visual CyberLexicon 861 entries + Official Logical rev034)", async () => {
  // 1. Real public Visual XDXF dictionary from xdxf.sourceforge.net (dsl03/comn_dls03_cyber_lexicon_en-es)
  const cyberGz = new Uint8Array(
    readFileSync(join(FIXTURES_DIR, "xdxf_org_cyber_lexicon_en_es.xdxf.gz"))
  );
  const cyberDecoded = await decodeXdxfBytes(cyberGz, "xdxf_org_cyber_lexicon_en_es.xdxf.gz");
  assert.equal(cyberDecoded.compression, "gzip");

  const cyber = parseXdxfEntries(cyberDecoded.xmlText, {
    compression: cyberDecoded.compression,
  });
  assert.equal(cyber.meta.formatVariant, "visual");
  assert.equal(cyber.title, "CyberLexicon(En-Es)");
  assert.equal(cyber.sourceLang, "EN");
  assert.equal(cyber.targetLang, "ES");
  assert.equal(cyber.entries.length, 861);
  assert.equal(cyber.skippedArticles, 0);

  const cyberRecord = buildDictionaryRecordFromXdxf({
    id: "xdxf-org-cyber-en-es",
    fileName: "xdxf_org_cyber_lexicon_en_es.xdxf",
    rawXdxf: cyberDecoded.xmlText,
    compression: cyberDecoded.compression,
    preParsed: cyber,
  });
  const cyberIndex = new OfflineDictionaryIndex();
  cyberIndex.rebuild([cyberRecord]);

  const apiHit = cyberIndex.lookupSingleWord("API");
  assert.equal(apiHit.matches.length, 1);
  assert.match(apiHit.matches[0].entry.definition, /application program interface/i);

  const asciiHit = cyberIndex.lookupSingleWord("ASCII");
  assert.equal(asciiHit.matches.length, 1);
  assert.match(asciiHit.matches[0].entry.definition, /ASCII/i);

  // 2. Official XDXF rev 034 reference dictionary from soshial/xdxf_makedict (dict_samples/rev34.xml)
  const rev34Xml = readFileSync(join(FIXTURES_DIR, "xdxf_org_official_rev34.xml"), "utf8");
  const rev34 = parseXdxfEntries(rev34Xml);
  assert.equal(rev34.meta.formatVariant, "logical");
  assert.equal(rev34.meta.revision, "034");
  assert.equal(rev34.title, "Webster's Dictionary");
  assert.equal(rev34.meta.fullTitle, "Webster's Unabridged Dictionary");
  // Languages extracted from <meta_info><languages><from xml:lang="..."/><to xml:lang="..."/></languages>
  assert.equal(rev34.sourceLang, "HY-LATN-IT-AREVELA");
  assert.equal(rev34.targetLang, "EN");
  assert.equal(rev34.meta.abbreviations["n."], "noun");
  assert.equal(rev34.meta.abbreviations["Ave."], "Avenue");
  assert.equal(rev34.entries.length, 5);
  assert.equal(rev34.skippedArticles, 0);

  // Deeply nested 4-level <def> tree in "bet" expands into 7 distinct numbered senses & preserves all 3 <etm>
  const bet = rev34.entries[0];
  assert.equal(bet.term, "bet");
  assert.match(bet.definition, /1\. A wager/);
  assert.match(bet.definition, /2\. A degree of certainty\./);
  assert.match(bet.definition, /3\. To stake or pledge/);
  assert.match(bet.definition, /6\. The letter in Semitic languages/);
  assert.match(bet.definition, /7\. \(knitting\) between/);
  assert.ok(
    bet.extras.some(
      (e) =>
        e.label === "Etm" &&
        e.value.includes("Etymology 1") &&
        e.value.includes("Etymology 2") &&
        e.value.includes("Etymology 3")
    )
  );

  // "home" extracts IPA, expands <abbr>n.</abbr> cleanly without <rref> noise, and indexes <k> variants & <sr>
  const home = rev34.entries[1];
  assert.equal(home.term, "home");
  assert.equal(home.reading, "'həum");
  assert.equal(home.partOfSpeech, "noun");
  assert.ok(home.synonyms.includes("houm"));
  assert.ok(home.synonyms.includes("home-made"));
  assert.ok(home.tags.includes("Society"));

  // Multi-<k> article ("disc" / "disk") resolves both spellings via index
  const rev34Index = new OfflineDictionaryIndex();
  rev34Index.rebuild([
    buildDictionaryRecordFromXdxf({
      id: "xdxf-org-rev34",
      fileName: "rev34.xml",
      rawXdxf: rev34Xml,
      preParsed: rev34,
    }),
  ]);
  const diskHit = rev34Index.lookupSingleWord("disk");
  assert.equal(diskHit.matches.length, 1);
  assert.equal(diskHit.matches[0].entry.term, "disc");
});
