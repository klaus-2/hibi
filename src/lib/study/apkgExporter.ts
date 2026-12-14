import JSZip from "jszip";
import { buildSqliteDatabase, type SqliteRow, type SqliteTableDef } from "./sqliteMiniWriter";
import { furiganaToHtmlRuby } from "./readingGenerator";
import type { ApkgExportResult, StudyFlashcard } from "./studyTypes";

const HIBI_ANKI_MODEL_ID = 1765432109876;
const HIBI_ANKI_DECK_ID = 1765432101111;
const ANKI_FIELD_SEP = "\x1f";

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function highlightWordInSentenceHtml(sentence: string, word: string): string {
  const cleanSentence = sentence.trim();
  const cleanWord = word.trim();
  if (!cleanSentence) return "";
  if (!cleanWord) return escapeHtml(cleanSentence);

  const escapedRegex = cleanWord.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escapedRegex})`, "gi");
  const parts = cleanSentence.split(regex);
  return parts
    .map((part) =>
      part.toLowerCase() === cleanWord.toLowerCase()
        ? `<strong class="hibi-target">${escapeHtml(part)}</strong>`
        : escapeHtml(part)
    )
    .join("");
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.includes(",") ? base64.split(",")[1] ?? "" : base64;
  if (typeof atob === "function") {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(clean, "base64"));
}

function extensionFromMime(mimeType: string | undefined, fallback: string): string {
  const low = (mimeType ?? "").toLowerCase();
  if (low.includes("png")) return "png";
  if (low.includes("webp")) return "webp";
  if (low.includes("gif")) return "gif";
  if (low.includes("svg")) return "svg";
  if (low.includes("jpeg") || low.includes("jpg")) return "jpg";
  if (low.includes("mpeg") || low.includes("mp3")) return "mp3";
  if (low.includes("ogg")) return "ogg";
  if (low.includes("wav")) return "wav";
  return fallback;
}

/** Deterministic 32-bit FNV-1a checksum matching Anki's `csum` positive integer column */
function computeFieldChecksum(firstField: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < firstField.length; i += 1) {
    hash ^= firstField.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function deterministicGuid(seed: string): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+,-./:;<=>?@[]^_`{|}~";
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < seed.length; i += 1) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  let combined = (BigInt(h1) << 32n) | BigInt(h2);
  let out = "";
  const base = BigInt(alphabet.length);
  for (let i = 0; i < 10; i += 1) {
    out += alphabet[Number(combined % base)];
    combined /= base;
  }
  return out;
}

function buildAnkiModelsJson(nowSec: number): string {
  const model = {
    [String(HIBI_ANKI_MODEL_ID)]: {
      id: HIBI_ANKI_MODEL_ID,
      name: "Hibi Study Card",
      type: 0,
      mod: nowSec,
      usn: -1,
      sortf: 0,
      did: HIBI_ANKI_DECK_ID,
      tmpls: [
        {
          name: "Recognition",
          ord: 0,
          qfmt: [
            `<div class="hibi-card">`,
            `  <div class="hibi-word">{{Word}}</div>`,
            `  {{#Reading}}<div class="hibi-reading">{{Reading}}</div>{{/Reading}}`,
            `  {{#Sentence}}<div class="hibi-sentence">{{Sentence}}</div>{{/Sentence}}`,
            `  {{#Image}}<div class="hibi-image">{{Image}}</div>{{/Image}}`,
            `  {{#Audio}}<div class="hibi-audio">{{Audio}}</div>{{/Audio}}`,
            `</div>`,
          ].join("\n"),
          afmt: [
            `{{FrontSide}}`,
            `<hr id="answer" class="hibi-hr">`,
            `<div class="hibi-back">`,
            `  <div class="hibi-translation">{{Translation}}</div>`,
            `  {{#Notes}}<div class="hibi-notes">{{Notes}}</div>{{/Notes}}`,
            `</div>`,
          ].join("\n"),
          bqfmt: "",
          bafmt: "",
          did: null,
          bfont: "",
          bsize: 0,
        },
      ],
      flds: [
        { name: "Word", ord: 0, sticky: false, rtl: false, font: "Plus Jakarta Sans", size: 22, media: [] },
        { name: "Reading", ord: 1, sticky: false, rtl: false, font: "JetBrains Mono", size: 14, media: [] },
        { name: "Sentence", ord: 2, sticky: false, rtl: false, font: "Plus Jakarta Sans", size: 15, media: [] },
        { name: "Translation", ord: 3, sticky: false, rtl: false, font: "Plus Jakarta Sans", size: 18, media: [] },
        { name: "Audio", ord: 4, sticky: false, rtl: false, font: "Plus Jakarta Sans", size: 12, media: [] },
        { name: "Image", ord: 5, sticky: false, rtl: false, font: "Plus Jakarta Sans", size: 12, media: [] },
        { name: "Notes", ord: 6, sticky: false, rtl: false, font: "Plus Jakarta Sans", size: 13, media: [] },
      ],
      css: [
        `.card { font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif; font-size: 16px; text-align: center; color: #1e293b; background: #f8fafc; padding: 20px; }`,
        `.hibi-word { font-size: 32px; font-weight: 700; margin-bottom: 6px; }`,
        `.hibi-reading { font-size: 15px; color: #64748b; margin-bottom: 14px; }`,
        `.hibi-sentence { font-size: 15px; line-height: 1.6; color: #334155; margin: 12px auto; max-width: 520px; }`,
        `.hibi-target { color: #4f46e5; font-weight: 700; }`,
        `.hibi-image img { max-width: 320px; max-height: 200px; border-radius: 10px; margin-top: 12px; object-fit: cover; }`,
        `.hibi-hr { border: none; border-top: 1px solid #cbd5e1; margin: 18px 0; }`,
        `.hibi-translation { font-size: 22px; font-weight: 600; color: #0f172a; }`,
        `.hibi-notes { font-size: 13px; color: #64748b; margin-top: 10px; }`,
        `ruby rt { font-size: 0.52em; color: #64748b; }`,
      ].join("\n"),
      latexPre: "",
      latexPost: "",
      latexsvg: false,
      req: [[0, "any", [0]]],
    },
  };
  return JSON.stringify(model);
}

function buildAnkiDecksJson(deckName: string, nowSec: number): string {
  return JSON.stringify({
    "1": {
      id: 1,
      mod: nowSec,
      name: "Default",
      usn: 0,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      browserCollapsed: false,
      desc: "",
      dyn: 0,
      conf: 1,
      extendNew: 10,
      extendRev: 50,
    },
    [String(HIBI_ANKI_DECK_ID)]: {
      id: HIBI_ANKI_DECK_ID,
      mod: nowSec,
      name: deckName || "Hibi::Estudo",
      usn: -1,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      browserCollapsed: false,
      desc: "Exported from Hibi Study Mode",
      dyn: 0,
      conf: 1,
      extendNew: 20,
      extendRev: 100,
    },
  });
}

function buildAnkiDconfJson(nowSec: number): string {
  return JSON.stringify({
    "1": {
      id: 1,
      mod: nowSec,
      name: "Default",
      usn: 0,
      maxTaken: 60,
      autoplay: true,
      timer: 0,
      replayq: true,
      new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
      rev: { bury: false, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 },
      lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
    },
  });
}

function buildAnkiConfJson(): string {
  return JSON.stringify({
    activeDecks: [HIBI_ANKI_DECK_ID],
    curDeck: HIBI_ANKI_DECK_ID,
    newSpread: 0,
    collapseTime: 1200,
    timeLim: 0,
    estTimes: true,
    dueCounts: true,
    curModel: HIBI_ANKI_MODEL_ID,
    nextPos: 1,
    sortType: "noteFld",
    sortBackwards: false,
    addToCur: true,
  });
}

export function buildAnkiCollectionSqlite(params: {
  cards: StudyFlashcard[];
  deckName: string;
  nowMs?: number;
}): {
  sqliteBytes: Uint8Array;
  mediaManifest: Record<string, string>;
  mediaFiles: Array<{ archiveKey: string; bytes: Uint8Array }>;
} {
  const nowMs = params.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const deckName = params.deckName.trim() || "Hibi::Estudo";

  const mediaManifest: Record<string, string> = {};
  const mediaFiles: Array<{ archiveKey: string; bytes: Uint8Array }> = [];
  let mediaIdx = 0;

  const noteRows: SqliteRow[] = [];
  const cardRows: SqliteRow[] = [];

  for (let i = 0; i < params.cards.length; i += 1) {
    const card = params.cards[i];
    const noteId = nowMs + i * 2 + 1;
    const cardId = nowMs + i * 2 + 2;

    const wordField = card.furigana.trim()
      ? furiganaToHtmlRuby(card.furigana)
      : escapeHtml(card.word);
    const readingField = escapeHtml(card.reading);
    const sentenceField = highlightWordInSentenceHtml(card.contextSentence, card.word);
    const translationField = escapeHtml(card.translation);

    let audioField = "";
    if (card.audio.dataBase64) {
      const ext = extensionFromMime(card.audio.mimeType, "wav");
      const filename = `hibi_audio_${i}_${card.id.slice(-6)}.${ext}`;
      const key = String(mediaIdx);
      mediaIdx += 1;
      mediaManifest[key] = filename;
      mediaFiles.push({ archiveKey: key, bytes: base64ToUint8Array(card.audio.dataBase64) });
      audioField = `[sound:${filename}]`;
    }

    let imageField = "";
    if (card.image?.dataBase64) {
      const ext = extensionFromMime(card.image.mimeType, "jpg");
      const filename = `hibi_img_${i}_${card.id.slice(-6)}.${ext}`;
      const key = String(mediaIdx);
      mediaIdx += 1;
      mediaManifest[key] = filename;
      mediaFiles.push({ archiveKey: key, bytes: base64ToUint8Array(card.image.dataBase64) });
      imageField = `<img src="${filename}" alt="${escapeHtml(card.image.title || card.word)}" />`;
    } else if (card.image?.thumbUrl) {
      imageField = `<img src="${escapeHtml(card.image.thumbUrl)}" alt="${escapeHtml(card.image.title || card.word)}" />`;
    }

    const notesParts: string[] = [];
    if (card.partOfSpeech) notesParts.push(card.partOfSpeech);
    if (card.notes) notesParts.push(card.notes);
    if (card.image?.attribution) notesParts.push(`Image: ${card.image.attribution}`);
    const notesField = escapeHtml(notesParts.join(" — "));

    const flds = [
      wordField,
      readingField,
      sentenceField,
      translationField,
      audioField,
      imageField,
      notesField,
    ].join(ANKI_FIELD_SEP);

    const normalizedTags = Array.from(
      new Set(["hibi", ...card.tags.map((t) => t.replace(/\s+/g, "_")).filter(Boolean)])
    );
    const tagsStr = ` ${normalizedTags.join(" ")} `;

    noteRows.push({
      rowid: noteId,
      values: [
        noteId,
        deterministicGuid(`${card.id}:${card.word}:${i}`),
        HIBI_ANKI_MODEL_ID,
        nowSec,
        -1,
        tagsStr,
        flds,
        card.word,
        computeFieldChecksum(card.word),
        0,
        "",
      ],
    });

    const isReview = card.fsrs.status === "review" && card.fsrs.scheduledDays > 0;
    const queueType = isReview ? 2 : 0;
    const cardType = isReview ? 2 : 0;
    const ivl = isReview ? Math.max(1, Math.round(card.fsrs.scheduledDays)) : 0;
    const due = isReview ? Math.max(1, Math.round(card.fsrs.scheduledDays)) : i + 1;

    cardRows.push({
      rowid: cardId,
      values: [
        cardId,
        noteId,
        HIBI_ANKI_DECK_ID,
        0,
        nowSec,
        -1,
        cardType,
        queueType,
        due,
        ivl,
        2500,
        card.fsrs.reps,
        card.fsrs.lapses,
        0,
        0,
        0,
        0,
        "",
      ],
    });
  }

  const tables: SqliteTableDef[] = [
    {
      name: "col",
      sql: "CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null)",
      rows: [
        {
          rowid: 1,
          values: [
            1,
            nowSec,
            nowMs,
            nowMs,
            11,
            0,
            0,
            0,
            buildAnkiConfJson(),
            buildAnkiModelsJson(nowSec),
            buildAnkiDecksJson(deckName, nowSec),
            buildAnkiDconfJson(nowSec),
            "{}",
          ],
        },
      ],
    },
    {
      name: "notes",
      sql: "CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null)",
      rows: noteRows,
    },
    {
      name: "cards",
      sql: "CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null)",
      rows: cardRows,
    },
    {
      name: "revlog",
      sql: "CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null)",
      rows: [],
    },
    {
      name: "graves",
      sql: "CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null)",
      rows: [],
    },
  ];

  const sqliteBytes = buildSqliteDatabase(tables);
  return { sqliteBytes, mediaManifest, mediaFiles };
}

export async function buildApkgPackage(params: {
  cards: StudyFlashcard[];
  deckName: string;
  nowMs?: number;
}): Promise<ApkgExportResult> {
  const { sqliteBytes, mediaManifest, mediaFiles } = buildAnkiCollectionSqlite(params);
  const zip = new JSZip();
  zip.file("collection.anki2", sqliteBytes);
  zip.file("media", JSON.stringify(mediaManifest));
  for (const media of mediaFiles) {
    zip.file(media.archiveKey, media.bytes);
  }
  const bytes = await zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  const slug = (params.deckName || "hibi-study")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "hibi-study";

  return {
    filename: `${slug}.apkg`,
    bytes,
    cardCount: params.cards.length,
    mediaCount: mediaFiles.length,
  };
}

export function exportCardsToAnkiTsv(cards: StudyFlashcard[], deckName: string): string {
  const cleanCell = (s: string) => s.replace(/\t/g, " ").replace(/\r?\n/g, "<br>");
  const lines = [
    "#separator:tab",
    "#html:true",
    `#deck:${deckName.trim() || "Hibi::Estudo"}`,
    "#columns:Word\tReading\tSentence\tTranslation\tImage\tNotes\tTags",
    "#tags column:7",
  ];
  for (const card of cards) {
    const wordHtml = card.furigana.trim()
      ? furiganaToHtmlRuby(card.furigana)
      : escapeHtml(card.word);
    const sentenceHtml = highlightWordInSentenceHtml(card.contextSentence, card.word);
    const imgHtml = card.image?.thumbUrl
      ? `<img src="${escapeHtml(card.image.thumbUrl)}" alt="${escapeHtml(card.word)}" />`
      : "";
    const tags = Array.from(new Set(["hibi", ...card.tags])).join(" ");
    lines.push(
      [
        cleanCell(wordHtml),
        cleanCell(escapeHtml(card.reading)),
        cleanCell(sentenceHtml),
        cleanCell(escapeHtml(card.translation)),
        cleanCell(imgHtml),
        cleanCell(escapeHtml(card.notes)),
        cleanCell(tags),
      ].join("\t")
    );
  }
  return lines.join("\n");
}
