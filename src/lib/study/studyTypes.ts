export type ReadingSystem = "furigana" | "romaji" | "pinyin" | "korean-rr" | "ipa" | "none";

export interface RubySegment {
  base: string;
  ruby?: string;
}

export interface StudyReadingInfo {
  display: string;
  system: ReadingSystem;
  romaji?: string;
  furigana?: string;
  pinyin?: string;
  ipa?: string;
  rubySegments?: RubySegment[];
}

export type FsrsRating = 1 | 2 | 3 | 4;

export type FsrsCardStatus = "new" | "learning" | "review" | "relearning";

export interface FsrsCardState {
  status: FsrsCardStatus;
  dueAt: number;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  reps: number;
  lapses: number;
  lastReviewAt: number | null;
}

export interface StudyImageAttachment {
  url: string;
  thumbUrl: string;
  title: string;
  attribution?: string;
  license?: string;
  dataBase64?: string;
  mimeType?: string;
}

export interface StudyAudioAttachment {
  text: string;
  langId: number;
  langCode: string;
  serviceId: number;
  dataBase64?: string;
  mimeType?: string;
}

export type StudyOriginSurface =
  | "word-lookup"
  | "popup"
  | "history"
  | "manual"
  | "starter";

export interface StudyFlashcard {
  id: string;
  word: string;
  reading: string;
  readingSystem: ReadingSystem;
  furigana: string;
  contextSentence: string;
  translation: string;
  notes: string;
  partOfSpeech: string;
  sourceLangId: number;
  sourceLangCode: string;
  sourceLangName: string;
  targetLangId: number;
  targetLangCode: string;
  targetLangName: string;
  deckName: string;
  tags: string[];
  audio: StudyAudioAttachment;
  image: StudyImageAttachment | null;
  origin: StudyOriginSurface;
  fsrs: FsrsCardState;
  ankiNoteId: number | null;
  ankiSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateStudyCardInput {
  word: string;
  translation: string;
  contextSentence?: string;
  reading?: string;
  readingSystem?: ReadingSystem;
  furigana?: string;
  notes?: string;
  partOfSpeech?: string;
  sourceLangId?: number;
  sourceLangCode?: string;
  sourceLangName?: string;
  targetLangId?: number;
  targetLangCode?: string;
  targetLangName?: string;
  deckName?: string;
  tags?: string[];
  serviceId?: number;
  image?: StudyImageAttachment | null;
  origin?: StudyOriginSurface;
}

export interface StudyDeckStats {
  total: number;
  dueNow: number;
  newCount: number;
  learningCount: number;
  masteredCount: number;
  syncedCount: number;
  averageRetention: number;
  reviewedToday: number;
}

export interface AnkiConnectConfig {
  url: string;
  apiKey: string;
  deckName: string;
  modelName: string;
  frontField: string;
  backField: string;
  includeAudio: boolean;
  includeImage: boolean;
  autoFetchWikimedia: boolean;
  allowDuplicate: boolean;
}

export interface AnkiConnectProbeResult {
  reachable: boolean;
  version: number | null;
  decks: string[];
  models: string[];
  error: string | null;
  latencyMs: number;
}

export interface AnkiSyncItemResult {
  cardId: string;
  word: string;
  ok: boolean;
  noteId: number | null;
  duplicate: boolean;
  error: string | null;
}

export interface AnkiBatchSyncResult {
  synced: number;
  duplicates: number;
  failed: number;
  items: AnkiSyncItemResult[];
}

export interface ApkgExportMediaBlob {
  filename: string;
  bytes: Uint8Array;
}

export interface ApkgExportResult {
  filename: string;
  bytes: Uint8Array;
  cardCount: number;
  mediaCount: number;
}

export const DEFAULT_ANKI_CONNECT_CONFIG: AnkiConnectConfig = {
  url: "http://127.0.0.1:8765",
  apiKey: "",
  deckName: "Hibi::Estudo",
  modelName: "Basic",
  frontField: "Front",
  backField: "Back",
  includeAudio: true,
  includeImage: true,
  autoFetchWikimedia: true,
  allowDuplicate: false,
};
