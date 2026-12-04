import test from "node:test";
import assert from "node:assert/strict";
import {
  detectCsvFormat,
  escapeCsvCell,
  parseCsvRows,
  parseOfflineDictEntries,
  serializeEntriesToCsv,
} from "./csvParser";
import {
  OfflineDictionaryIndex,
  damerauLevenshteinBounded,
  normalizeLookupKey,
} from "./offlineDictIndex";
import {
  BUILTIN_OFFLINE_CSV_PACKS,
  BUILTIN_OFFLINE_XDXF_PACKS,
  buildDictionaryRecordFromCsv,
  createDefaultStarterDictionaries,
} from "./offlineDictStorage";
import type { CsvFormatConfig } from "./offlineDictTypes";

test("offlineDict — RFC 4180 CSV parser handles BOM, CRLF, escaped quotes, embedded newlines & auto-detects delimiters", () => {
  const bomCsv =
    '\uFEFFterm,definition,example\r\n"hello, world","Greeting with ""quotes""\nand second line","Say ""hello, world"" today"\r\nplain,simple definition,no quotes';
  const rows = parseCsvRows(bomCsv, ",");
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], ["term", "definition", "example"]);
  assert.equal(rows[1][0], "hello, world");
  assert.equal(rows[1][1], 'Greeting with "quotes"\nand second line');
  assert.equal(rows[1][2], 'Say "hello, world" today');

  // Auto-detect semicolon, tab, and pipe delimiters accurately
  const semiDet = detectCsvFormat("termo;definicao;classe\ncafe;bebida quente;substantivo\ncha;infusao;substantivo");
  assert.equal(semiDet.delimiter, ";");
  assert.equal(semiDet.hasHeader, true);
  assert.equal(semiDet.suggestedMapping.termCol, 0);
  assert.equal(semiDet.suggestedMapping.definitionCol, 1);
  assert.equal(semiDet.suggestedMapping.partOfSpeechCol, 2);

  const tabDet = detectCsvFormat("word\tmeaning\treading\nkomorebi\tsunlight through leaves\tko-mo-re-bi");
  assert.equal(tabDet.delimiter, "\t");
  assert.equal(tabDet.suggestedMapping.readingCol, 2);

  const pipeDet = detectCsvFormat("alpha|first letter|greek\nbeta|second letter|greek");
  assert.equal(pipeDet.delimiter, "|");
  assert.equal(pipeDet.hasHeader, false);

  // CSV formula injection sanitization on export
  assert.equal(escapeCsvCell("=CMD('calc')", ",", true), "'=CMD('calc')");
  assert.equal(escapeCsvCell("+1+2", ",", true), "'+1+2");
  assert.equal(escapeCsvCell("@SUM(A1:A2)", ",", true), "'@SUM(A1:A2)");
  assert.equal(escapeCsvCell("normal, text", ",", true), '"normal, text"');
});

test("offlineDict — configurable column mapping remaps arbitrary columns & round-trips CSV cleanly", () => {
  const customPipeCsv = [
    "definicao|termo|classe|sinonimos|nota_extra",
    "Sistema isolado de execucao|sandbox|substantivo|isolamento ; caixa de areia|Prioridade alta",
    "Tempo entre pedido e resposta|latencia|substantivo|atraso|Rede",
  ].join("\n");

  const customFormat: CsvFormatConfig = {
    delimiterMode: "|",
    delimiter: "|",
    hasHeader: true,
    columns: {
      termCol: 1,
      definitionCol: 0,
      readingCol: null,
      partOfSpeechCol: 2,
      exampleCol: null,
      synonymsCol: 3,
      tagsCol: null,
    },
  };

  const parsed = parseOfflineDictEntries(customPipeCsv, customFormat);
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0].term, "sandbox");
  assert.equal(parsed.entries[0].definition, "Sistema isolado de execucao");
  assert.equal(parsed.entries[0].partOfSpeech, "substantivo");
  assert.deepEqual(parsed.entries[0].synonyms, ["isolamento", "caixa de areia"]);
  assert.deepEqual(parsed.entries[0].extras, [{ label: "nota_extra", value: "Prioridade alta" }]);

  // Round-trip serialize -> re-parse preserves all fields
  const serialized = serializeEntriesToCsv(parsed.entries, customFormat, parsed.headers);
  const reparsed = parseOfflineDictEntries(serialized, customFormat);
  assert.equal(reparsed.entries.length, 2);
  assert.equal(reparsed.entries[0].term, "sandbox");
  assert.equal(reparsed.entries[0].definition, "Sistema isolado de execucao");
  assert.equal(reparsed.entries[1].term, "latencia");
});

test("offlineDict — multi-tier in-memory index supports exact, diacritic folding, synonym, prefix, fuzzy typo & fulltext lookup", () => {
  const starters = createDefaultStarterDictionaries();
  assert.equal(
    starters.length,
    BUILTIN_OFFLINE_CSV_PACKS.length + BUILTIN_OFFLINE_XDXF_PACKS.length
  );

  const index = new OfflineDictionaryIndex();
  const stats = index.rebuild(starters);
  assert.ok(stats.totalEntries >= 35);
  assert.equal(stats.enabledDictionaryCount, starters.length);
  assert.equal(stats.xdxfDictionaryCount, BUILTIN_OFFLINE_XDXF_PACKS.length);
  assert.equal(stats.csvDictionaryCount, BUILTIN_OFFLINE_CSV_PACKS.length);

  // Diacritic folding exact match ("cafe" finds "café")
  assert.equal(normalizeLookupKey("  Café  "), "cafe");
  const cafeRes = index.search("cafe", { mode: "exact" });
  assert.equal(cafeRes.matches.length, 1);
  assert.equal(cafeRes.matches[0].entry.term, "café");
  assert.equal(cafeRes.matches[0].matchType, "exact");

  // Synonym match ("onipresente" finds "ubiquitous")
  const synRes = index.search("onipresente", { mode: "smart" });
  assert.ok(synRes.matches.length >= 1);
  assert.equal(synRes.matches[0].entry.term, "ubiquitous");
  assert.equal(synRes.matches[0].matchType, "synonym");

  // Prefix autocomplete
  const suggestions = index.autocomplete("kom", 5);
  assert.deepEqual(suggestions, ["komorebi"]);

  // Damerau-Levenshtein typo tolerance ("komoreby" -> "komorebi", "komoerbi" -> "komorebi")
  assert.equal(damerauLevenshteinBounded("komoerbi", "komorebi", 2), 1);
  const fuzzyRes = index.search("komoreby", { mode: "smart" });
  assert.ok(fuzzyRes.matches.length >= 1);
  assert.equal(fuzzyRes.matches[0].entry.term, "komorebi");
  assert.equal(fuzzyRes.matches[0].matchType, "fuzzy");

  // Full-text definition lookup ("cerâmicas quebradas" -> "kintsugi")
  const fullRes = index.search("cerâmicas quebradas", { mode: "fulltext" });
  assert.ok(fullRes.matches.some((m) => m.entry.term === "kintsugi"));

  // Disabling a dictionary excludes its entries immediately
  const disabledOne = starters.map((d) =>
    d.id === "builtin-cultural-jp-pt" ? { ...d, enabled: false } : d
  );
  index.rebuild(disabledOne);
  assert.equal(index.search("komorebi", { mode: "exact" }).matches.length, 0);
  assert.equal(index.search("debounce", { mode: "exact" }).matches.length, 1);
});

test("offlineDict — 10,000-entry CSV benchmark builds & queries in-memory well within latency budgets", () => {
  const lines = ["term;definition;tags"];
  for (let i = 0; i < 10_000; i++) {
    lines.push(`termo_${String(i).padStart(5, "0")};Definicao detalhada do item numero ${i} para teste offline;lote_${i % 20}`);
  }
  const bigRecord = buildDictionaryRecordFromCsv({
    id: "bench-10k",
    name: "Benchmark 10k",
    fileName: "bench-10k.csv",
    rawCsv: lines.join("\n"),
  });
  assert.equal(bigRecord.entryCount, 10_000);
  assert.equal(bigRecord.format.delimiter, ";");

  const index = new OfflineDictionaryIndex();
  const stats = index.rebuild([bigRecord]);
  assert.equal(stats.totalEntries, 10_000);
  assert.ok(stats.buildMs < 2000, `Expected buildMs < 2000ms, got ${stats.buildMs}ms`);

  const exactRes = index.search("termo_07421", { mode: "exact" });
  assert.equal(exactRes.matches.length, 1);
  assert.equal(exactRes.matches[0].entry.term, "termo_07421");
  assert.ok(exactRes.elapsedMs < 25, `Expected exact search < 25ms, got ${exactRes.elapsedMs}ms`);

  const ac = index.autocomplete("termo_0742", 10);
  assert.equal(ac.length, 10);
  assert.equal(ac[0], "termo_07420");
});
