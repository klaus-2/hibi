import { useSyncExternalStore } from "react";
import { createInitialFsrsState, reviewFsrsCard } from "./fsrsScheduler";
import { generateReadingForWord } from "./readingGenerator";
import {
  DEFAULT_ANKI_CONNECT_CONFIG,
  type AnkiConnectConfig,
  type CreateStudyCardInput,
  type FsrsRating,
  type StudyFlashcard,
  type StudyImageAttachment,
} from "./studyTypes";

export const STUDY_CARDS_STORAGE_KEY = "hibi.study.cards.v1";
export const STUDY_ANKI_CONFIG_KEY = "hibi.study.ankiConfig.v1";
const STUDY_SEEDED_KEY = "hibi.study.seeded.v1";

type Listener = () => void;

function createStarterCards(now: number): StudyFlashcard[] {
  return [
    {
      id: "study-starter-sakura",
      word: "桜",
      reading: "さくら (sakura)",
      readingSystem: "furigana",
      furigana: "桜[さくら]",
      contextSentence: "春になると公園の桜がとてもきれいに咲きます。",
      translation: "Flor de cerejeira (cherry blossom)",
      notes: "JLPT N3 · Classic symbol of Japanese spring.",
      partOfSpeech: "noun",
      sourceLangId: 30,
      sourceLangCode: "ja",
      sourceLangName: "Japanese",
      targetLangId: 44,
      targetLangCode: "pt",
      targetLangName: "Portuguese",
      deckName: "Hibi::Estudo",
      tags: ["ja", "nature", "starter"],
      audio: {
        text: "桜",
        langId: 30,
        langCode: "ja",
        serviceId: 1,
      },
      image: null,
      origin: "starter",
      fsrs: createInitialFsrsState(now - 60_000),
      ankiNoteId: null,
      ankiSyncedAt: null,
      createdAt: now - 3_600_000,
      updatedAt: now - 3_600_000,
    },
    {
      id: "study-starter-serendipity",
      word: "serendipity",
      reading: "/\u02ccs\u025br.\u0259n\u02c8d\u026ap.\u026a.ti/",
      readingSystem: "ipa",
      furigana: "",
      contextSentence: "Finding that quiet bookshop in Kyoto was pure serendipity.",
      translation: "Serendipidade; descoberta feliz por acaso",
      notes: "Common in literature and essays (C1/C2).",
      partOfSpeech: "noun",
      sourceLangId: 17,
      sourceLangCode: "en",
      sourceLangName: "English",
      targetLangId: 44,
      targetLangCode: "pt",
      targetLangName: "Portuguese",
      deckName: "Hibi::Estudo",
      tags: ["en", "vocabulary", "starter"],
      audio: {
        text: "serendipity",
        langId: 17,
        langCode: "en",
        serviceId: 1,
      },
      image: null,
      origin: "starter",
      fsrs: createInitialFsrsState(now - 30_000),
      ankiNoteId: null,
      ankiSyncedAt: null,
      createdAt: now - 1_800_000,
      updatedAt: now - 1_800_000,
    },
    {
      id: "study-starter-sarang",
      word: "사랑",
      reading: "sarang",
      readingSystem: "korean-rr",
      furigana: "",
      contextSentence: "가족에 대한 사랑은 언제나 힘이 됩니다.",
      translation: "Amor (love)",
      notes: "TOPIK I · Revised Romanization generated from Hangul.",
      partOfSpeech: "noun",
      sourceLangId: 32,
      sourceLangCode: "ko",
      sourceLangName: "Korean",
      targetLangId: 44,
      targetLangCode: "pt",
      targetLangName: "Portuguese",
      deckName: "Hibi::Estudo",
      tags: ["ko", "core", "starter"],
      audio: {
        text: "사랑",
        langId: 32,
        langCode: "ko",
        serviceId: 1,
      },
      image: null,
      origin: "starter",
      fsrs: createInitialFsrsState(now - 10_000),
      ankiNoteId: null,
      ankiSyncedAt: null,
      createdAt: now - 900_000,
      updatedAt: now - 900_000,
    },
  ];
}

function safeReadStorage(key: string): string | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore quota/private-mode storage write failures
  }
}

function normalizeWordKey(word: string, sourceLangCode: string): string {
  return `${sourceLangCode.trim().toLowerCase()}::${word.trim().toLowerCase()}`;
}

export class StudyVaultStore {
  private cards: StudyFlashcard[] = [];
  private ankiConfig: AnkiConnectConfig = { ...DEFAULT_ANKI_CONNECT_CONFIG };
  private hydrated = false;
  private listeners = new Set<Listener>();

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;

    const rawConfig = safeReadStorage(STUDY_ANKI_CONFIG_KEY);
    if (rawConfig) {
      try {
        const parsed = JSON.parse(rawConfig) as Partial<AnkiConnectConfig>;
        this.ankiConfig = { ...DEFAULT_ANKI_CONNECT_CONFIG, ...parsed };
      } catch {
        this.ankiConfig = { ...DEFAULT_ANKI_CONNECT_CONFIG };
      }
    }

    const rawCards = safeReadStorage(STUDY_CARDS_STORAGE_KEY);
    if (rawCards) {
      try {
        const parsed = JSON.parse(rawCards);
        if (Array.isArray(parsed)) {
          this.cards = parsed as StudyFlashcard[];
          return;
        }
      } catch {
        // Fall through to starter seed
      }
    }

    const alreadySeeded = safeReadStorage(STUDY_SEEDED_KEY) === "1";
    if (!alreadySeeded) {
      this.cards = createStarterCards(Date.now());
      safeWriteStorage(STUDY_SEEDED_KEY, "1");
      this.persistCards();
    }
  }

  private persistCards(): void {
    safeWriteStorage(STUDY_CARDS_STORAGE_KEY, JSON.stringify(this.cards));
  }

  private persistAnkiConfig(): void {
    safeWriteStorage(STUDY_ANKI_CONFIG_KEY, JSON.stringify(this.ankiConfig));
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe = (listener: Listener): (() => void) => {
    this.ensureHydrated();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getCards = (): StudyFlashcard[] => {
    this.ensureHydrated();
    return this.cards;
  };

  getAnkiConfig = (): AnkiConnectConfig => {
    this.ensureHydrated();
    return this.ankiConfig;
  };

  findByWord(word: string, sourceLangCode = ""): StudyFlashcard | undefined {
    this.ensureHydrated();
    const cleanWord = word.trim().toLowerCase();
    if (!cleanWord) return undefined;
    const exactKey = normalizeWordKey(word, sourceLangCode);
    return (
      this.cards.find((c) => normalizeWordKey(c.word, c.sourceLangCode) === exactKey) ??
      this.cards.find((c) => c.word.trim().toLowerCase() === cleanWord)
    );
  }

  upsertCard(input: CreateStudyCardInput, now = Date.now()): { card: StudyFlashcard; created: boolean } {
    this.ensureHydrated();
    const word = input.word.trim();
    const translation = input.translation.trim();
    if (!word) {
      throw new Error("Word is required to create a flashcard.");
    }

    const sourceLangCode = (input.sourceLangCode ?? "").trim().toLowerCase();
    const autoReading = generateReadingForWord({
      word,
      langCode: sourceLangCode,
      dictionaryReading: input.reading,
    });

    const reading = input.reading?.trim() || autoReading.display;
    const readingSystem = input.readingSystem ?? autoReading.system;
    const furigana = input.furigana?.trim() || autoReading.furigana || "";

    const existing = this.findByWord(word, sourceLangCode);
    if (existing) {
      const updated: StudyFlashcard = {
        ...existing,
        translation: translation || existing.translation,
        contextSentence: input.contextSentence?.trim() || existing.contextSentence,
        reading: reading || existing.reading,
        readingSystem: readingSystem !== "none" ? readingSystem : existing.readingSystem,
        furigana: furigana || existing.furigana,
        notes: input.notes !== undefined ? input.notes : existing.notes,
        partOfSpeech: input.partOfSpeech?.trim() || existing.partOfSpeech,
        image: input.image !== undefined ? input.image : existing.image,
        deckName: input.deckName?.trim() || existing.deckName,
        tags: input.tags ? Array.from(new Set(input.tags)) : existing.tags,
        updatedAt: now,
      };
      this.cards = this.cards.map((c) => (c.id === existing.id ? updated : c));
      this.persistCards();
      this.notify();
      return { card: updated, created: false };
    }

    const deckName = input.deckName?.trim() || this.ankiConfig.deckName || "Hibi::Estudo";
    const id = `study-${now}-${Math.random().toString(36).slice(2, 8)}`;
    const card: StudyFlashcard = {
      id,
      word,
      reading,
      readingSystem,
      furigana,
      contextSentence: input.contextSentence?.trim() || "",
      translation: translation || word,
      notes: input.notes?.trim() || "",
      partOfSpeech: input.partOfSpeech?.trim() || "",
      sourceLangId: input.sourceLangId ?? 1,
      sourceLangCode,
      sourceLangName: input.sourceLangName?.trim() || "",
      targetLangId: input.targetLangId ?? 44,
      targetLangCode: (input.targetLangCode ?? "").trim().toLowerCase(),
      targetLangName: input.targetLangName?.trim() || "",
      deckName,
      tags: Array.from(
        new Set([
          ...(sourceLangCode ? [sourceLangCode] : []),
          ...(input.tags ?? []),
        ])
      ),
      audio: {
        text: word,
        langId: input.sourceLangId ?? 1,
        langCode: sourceLangCode,
        serviceId: input.serviceId ?? 1,
      },
      image: input.image ?? null,
      origin: input.origin ?? "manual",
      fsrs: createInitialFsrsState(now),
      ankiNoteId: null,
      ankiSyncedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    this.cards = [card, ...this.cards];
    safeWriteStorage(STUDY_SEEDED_KEY, "1");
    this.persistCards();
    this.notify();
    return { card, created: true };
  }

  updateCard(id: string, patch: Partial<StudyFlashcard>, now = Date.now()): StudyFlashcard | null {
    this.ensureHydrated();
    let updatedCard: StudyFlashcard | null = null;
    this.cards = this.cards.map((c) => {
      if (c.id !== id) return c;
      updatedCard = { ...c, ...patch, id: c.id, updatedAt: now };
      return updatedCard;
    });
    if (updatedCard) {
      this.persistCards();
      this.notify();
    }
    return updatedCard;
  }

  attachImage(id: string, image: StudyImageAttachment | null, now = Date.now()): StudyFlashcard | null {
    return this.updateCard(id, { image }, now);
  }

  attachAudioBase64(id: string, dataBase64: string, mimeType = "audio/wav", now = Date.now()): StudyFlashcard | null {
    this.ensureHydrated();
    const card = this.cards.find((c) => c.id === id);
    if (!card) return null;
    return this.updateCard(
      id,
      {
        audio: {
          ...card.audio,
          dataBase64,
          mimeType,
        },
      },
      now
    );
  }

  reviewCard(id: string, rating: FsrsRating, now = Date.now()): StudyFlashcard | null {
    this.ensureHydrated();
    const card = this.cards.find((c) => c.id === id);
    if (!card) return null;
    const nextFsrs = reviewFsrsCard(card.fsrs, rating, now);
    return this.updateCard(id, { fsrs: nextFsrs }, now);
  }

  markSyncedToAnki(id: string, noteId: number | null, now = Date.now()): StudyFlashcard | null {
    return this.updateCard(
      id,
      {
        ankiNoteId: noteId,
        ankiSyncedAt: now,
      },
      now
    );
  }

  deleteCard(id: string): void {
    this.ensureHydrated();
    const next = this.cards.filter((c) => c.id !== id);
    if (next.length === this.cards.length) return;
    this.cards = next;
    safeWriteStorage(STUDY_SEEDED_KEY, "1");
    this.persistCards();
    this.notify();
  }

  clearAll(): void {
    this.ensureHydrated();
    this.cards = [];
    safeWriteStorage(STUDY_SEEDED_KEY, "1");
    this.persistCards();
    this.notify();
  }

  updateAnkiConfig(patch: Partial<AnkiConnectConfig>): AnkiConnectConfig {
    this.ensureHydrated();
    this.ankiConfig = { ...this.ankiConfig, ...patch };
    this.persistAnkiConfig();
    this.notify();
    return this.ankiConfig;
  }

  resetForTesting(initialCards: StudyFlashcard[] = []): void {
    this.hydrated = true;
    this.cards = initialCards.slice();
    this.ankiConfig = { ...DEFAULT_ANKI_CONNECT_CONFIG };
    this.notify();
  }
}

export const studyStore = new StudyVaultStore();

export function useStudyCards(): StudyFlashcard[] {
  return useSyncExternalStore(studyStore.subscribe, studyStore.getCards, studyStore.getCards);
}

export function useAnkiConfig(): AnkiConnectConfig {
  return useSyncExternalStore(
    studyStore.subscribe,
    studyStore.getAnkiConfig,
    studyStore.getAnkiConfig
  );
}
