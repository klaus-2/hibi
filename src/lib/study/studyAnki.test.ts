import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import JSZip from "jszip";
import {
  furiganaToHtmlRuby,
  generateReadingForWord,
  hangulToRomanization,
  kanaToRomaji,
  normalizeNumericPinyin,
  parseFuriganaMarkup,
} from "./readingGenerator";
import {
  computeStudyStats,
  createInitialFsrsState,
  previewFsrsIntervals,
  reviewFsrsCard,
  sortReviewQueue,
} from "./fsrsScheduler";
import {
  buildAnkiCollectionSqlite,
  buildApkgPackage,
  exportCardsToAnkiTsv,
  highlightWordInSentenceHtml,
} from "./apkgExporter";
import {
  isLoopbackAnkiUrl,
  probeAnkiConnect,
  syncCardToAnkiConnect,
  syncDeckToAnkiConnect,
  type AnkiTransportFn,
} from "./ankiConnectClient";
import { StudyVaultStore } from "./studyStore";
import { DEFAULT_ANKI_CONNECT_CONFIG, type StudyFlashcard } from "./studyTypes";

test("readingGenerator produces furigana/romaji, Hangul RR, Pinyin, and IPA accurately", () => {
  assert.equal(kanaToRomaji("さくら"), "sakura");
  assert.equal(kanaToRomaji("カタカナ"), "katakana");
  assert.equal(kanaToRomaji("きって"), "kitte");

  const ja = generateReadingForWord({ word: "桜", langCode: "ja" });
  assert.equal(ja.system, "furigana");
  assert.equal(ja.furigana, "桜[さくら]");
  assert.match(ja.display, /さくら/);
  assert.match(ja.display, /sakura/);
  assert.deepEqual(parseFuriganaMarkup("桜[さくら]"), [{ base: "桜", ruby: "さくら" }]);
  assert.equal(furiganaToHtmlRuby("桜[さくら]"), "<ruby>桜<rt>さくら</rt></ruby>");

  const ko = generateReadingForWord({ word: "사랑", langCode: "ko" });
  assert.equal(ko.system, "korean-rr");
  assert.equal(ko.display, "sarang");
  assert.equal(hangulToRomanization("한글"), "hangeul");

  const zh = generateReadingForWord({ word: "你好", langCode: "zh" });
  assert.equal(zh.system, "pinyin");
  assert.equal(zh.display, "n\u01d0 h\u01ceo");
  assert.equal(normalizeNumericPinyin("ni3 hao3"), "n\u01d0 h\u01ceo");

  const en = generateReadingForWord({ word: "serendipity", langCode: "en" });
  assert.equal(en.system, "ipa");
  assert.ok(en.display.startsWith("/") && en.display.endsWith("/"));
});

test("fsrsScheduler schedules Again/Hard/Good/Easy intervals monotonically and computes stats", () => {
  const t0 = 1_765_000_000_000;
  const fresh = createInitialFsrsState(t0);
  const previews = previewFsrsIntervals(fresh, t0);

  assert.ok(previews[1].intervalMs < previews[2].intervalMs);
  assert.ok(previews[2].intervalMs < previews[3].intervalMs);
  assert.ok(previews[3].intervalMs < previews[4].intervalMs);

  const afterGood = reviewFsrsCard(fresh, 3, t0);
  assert.equal(afterGood.status, "review");
  assert.equal(afterGood.reps, 1);
  assert.ok(afterGood.scheduledDays >= 1);

  const afterAgain = reviewFsrsCard(afterGood, 1, t0 + 3 * 86_400_000);
  assert.equal(afterAgain.status, "relearning");
  assert.equal(afterAgain.lapses, 1);

  const vault = new StudyVaultStore();
  vault.resetForTesting([]);
  const { card: c1 } = vault.upsertCard(
    { word: "桜", translation: "cherry blossom", sourceLangCode: "ja" },
    t0
  );
  const { card: c2 } = vault.upsertCard(
    { word: "사랑", translation: "love", sourceLangCode: "ko" },
    t0 + 1000
  );
  vault.reviewCard(c1.id, 4, t0 + 2000);
  const stats = computeStudyStats(vault.getCards(), t0 + 3000);
  assert.equal(stats.total, 2);
  assert.equal(stats.dueNow, 1);
  assert.equal(stats.reviewedToday, 1);

  const queue = sortReviewQueue(vault.getCards(), t0 + 3000);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].id, c2.id);
});

test("apkgExporter creates a genuine Anki .apkg with valid SQLite3 collection.anki2 verified by node:sqlite", async () => {
  const vault = new StudyVaultStore();
  vault.resetForTesting([]);
  const t0 = 1_765_000_000_000;

  // Create 45 cards (forces multi-page B-tree split + overflow page for col.models)
  const sampleImageBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
  const sampleAudioBase64 = Buffer.from("RIFF0000WAVEfmt ").toString("base64");

  for (let i = 0; i < 45; i += 1) {
    const { card } = vault.upsertCard(
      {
        word: i === 0 ? "桜" : `word_${i}`,
        translation: i === 0 ? "Cherry blossom" : `Translation for word_${i}`,
        contextSentence: i === 0 ? "公園の桜が咲く。" : `Example sentence containing word_${i} in context.`,
        sourceLangCode: i === 0 ? "ja" : "en",
        tags: ["test", `batch_${i % 3}`],
      },
      t0 + i * 10
    );
    if (i === 0) {
      vault.attachImage(card.id, {
        url: "https://upload.wikimedia.org/sakura.png",
        thumbUrl: "https://upload.wikimedia.org/sakura_thumb.png",
        title: "Sakura",
        dataBase64: sampleImageBase64,
        mimeType: "image/png",
      });
      vault.attachAudioBase64(card.id, sampleAudioBase64, "audio/wav");
    }
  }

  const cards = vault.getCards();
  const apkg = await buildApkgPackage({
    cards,
    deckName: "Hibi::TestDeck",
    nowMs: t0,
  });

  assert.equal(apkg.cardCount, 45);
  assert.equal(apkg.mediaCount, 2);
  assert.equal(apkg.filename, "hibi-testdeck.apkg");

  // Unzip and verify genuine SQLite3 database with Node's real SQLite engine
  const zip = await JSZip.loadAsync(apkg.bytes);
  const anki2Entry = zip.file("collection.anki2");
  const mediaEntry = zip.file("media");
  assert.ok(anki2Entry, "collection.anki2 must exist in .apkg");
  assert.ok(mediaEntry, "media manifest must exist in .apkg");

  const mediaJson = JSON.parse(await mediaEntry.async("string")) as Record<string, string>;
  assert.equal(Object.keys(mediaJson).length, 2);
  assert.ok(zip.file("0"), "media blob 0 must exist");
  assert.ok(zip.file("1"), "media blob 1 must exist");

  const sqliteBytes = await anki2Entry.async("uint8array");
  const tmpFile = path.join(os.tmpdir(), `hibi-test-${Date.now()}.anki2`);
  fs.writeFileSync(tmpFile, sqliteBytes);
  try {
    const db = new DatabaseSync(tmpFile, { readOnly: true });
    try {
      const integrity = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
      assert.equal(integrity.integrity_check, "ok");

      const colRow = db.prepare("SELECT id, ver, decks, models FROM col").get() as {
        id: number;
        ver: number;
        decks: string;
        models: string;
      };
      assert.equal(colRow.id, 1);
      assert.equal(colRow.ver, 11);
      assert.match(colRow.decks, /Hibi::TestDeck/);
      assert.match(colRow.models, /Hibi Study Card/);

      const noteCount = db.prepare("SELECT COUNT(*) AS cnt FROM notes").get() as { cnt: number };
      const cardCount = db.prepare("SELECT COUNT(*) AS cnt FROM cards").get() as { cnt: number };
      assert.equal(noteCount.cnt, 45);
      assert.equal(cardCount.cnt, 45);

      const sakuraNote = db
        .prepare("SELECT flds, tags FROM notes WHERE sfld = ?")
        .get("桜") as { flds: string; tags: string };
      assert.match(sakuraNote.flds, /<ruby>桜<rt>さくら<\/rt><\/ruby>/);
      assert.match(sakuraNote.flds, /\[sound:hibi_audio_/);
      assert.match(sakuraNote.flds, /<img src="hibi_img_/);
      assert.match(sakuraNote.tags, /\bhibi\b/);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }

  // Also verify single-leaf small deck & TSV export
  const singleSqlite = buildAnkiCollectionSqlite({
    cards: cards.slice(0, 1),
    deckName: "Hibi::Single",
    nowMs: t0,
  });
  assert.ok(singleSqlite.sqliteBytes.length >= 4096);

  const tsv = exportCardsToAnkiTsv(cards.slice(0, 2), "Hibi::TestDeck");
  assert.match(tsv, /^#separator:tab/);
  assert.match(tsv, /#deck:Hibi::TestDeck/);
  assert.equal(
    highlightWordInSentenceHtml("Finding serendipity daily.", "serendipity"),
    'Finding <strong class="hibi-target">serendipity</strong> daily.'
  );
});

test("ankiConnectClient enforces loopback SSRF guard and executes v6 probe/storeMediaFile/addNote", async () => {
  assert.equal(isLoopbackAnkiUrl("http://127.0.0.1:8765"), true);
  assert.equal(isLoopbackAnkiUrl("http://localhost:8765"), true);
  assert.equal(isLoopbackAnkiUrl("http://169.254.169.254/latest"), false);
  assert.equal(isLoopbackAnkiUrl("https://evil.example.com:8765"), false);

  const calls: Array<{ action: string; params: Record<string, unknown> | undefined }> = [];
  const mockTransport: AnkiTransportFn = async (_url, payload) => {
    const action = String(payload.action);
    const params = payload.params as Record<string, unknown> | undefined;
    calls.push({ action, params });
    if (action === "version") return { result: 6, error: null };
    if (action === "deckNames") return { result: ["Default", "Hibi::Estudo"], error: null };
    if (action === "modelNames") return { result: ["Basic", "Cloze"], error: null };
    if (action === "createDeck") return { result: 123456, error: null };
    if (action === "storeMediaFile") return { result: String(params?.filename ?? "file"), error: null };
    if (action === "addNote") return { result: 987654321, error: null };
    return { result: null, error: `Unknown action: ${action}` };
  };

  const probe = await probeAnkiConnect({
    url: "http://127.0.0.1:8765",
    transport: mockTransport,
  });
  assert.equal(probe.reachable, true);
  assert.equal(probe.version, 6);
  assert.deepEqual(probe.decks, ["Default", "Hibi::Estudo"]);

  const card: StudyFlashcard = {
    id: "card-sync-1",
    word: "桜",
    reading: "さくら (sakura)",
    readingSystem: "furigana",
    furigana: "桜[さくら]",
    contextSentence: "桜が咲いた。",
    translation: "Cherry blossom",
    notes: "Spring",
    partOfSpeech: "noun",
    sourceLangId: 30,
    sourceLangCode: "ja",
    sourceLangName: "Japanese",
    targetLangId: 44,
    targetLangCode: "pt",
    targetLangName: "Portuguese",
    deckName: "Hibi::Estudo",
    tags: ["ja"],
    audio: {
      text: "桜",
      langId: 30,
      langCode: "ja",
      serviceId: 1,
      dataBase64: Buffer.from("RIFF").toString("base64"),
      mimeType: "audio/wav",
    },
    image: {
      url: "https://upload.wikimedia.org/a.jpg",
      thumbUrl: "https://upload.wikimedia.org/a.jpg",
      title: "Sakura",
      dataBase64: Buffer.from("JPG").toString("base64"),
      mimeType: "image/jpeg",
    },
    origin: "word-lookup",
    fsrs: createInitialFsrsState(1000),
    ankiNoteId: null,
    ankiSyncedAt: null,
    createdAt: 1000,
    updatedAt: 1000,
  };

  const res = await syncCardToAnkiConnect({
    card,
    config: DEFAULT_ANKI_CONNECT_CONFIG,
    transport: mockTransport,
  });
  assert.equal(res.ok, true);
  assert.equal(res.noteId, 987654321);
  assert.ok(calls.some((c) => c.action === "storeMediaFile"));
  assert.ok(calls.some((c) => c.action === "addNote"));

  const batch = await syncDeckToAnkiConnect({
    cards: [card],
    config: DEFAULT_ANKI_CONNECT_CONFIG,
    transport: mockTransport,
  });
  assert.equal(batch.synced, 1);
  assert.equal(batch.failed, 0);
});
