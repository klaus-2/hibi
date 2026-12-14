import { furiganaToHtmlRuby } from "./readingGenerator";
import { highlightWordInSentenceHtml } from "./apkgExporter";
import type {
  AnkiBatchSyncResult,
  AnkiConnectConfig,
  AnkiConnectProbeResult,
  AnkiSyncItemResult,
  StudyFlashcard,
} from "./studyTypes";

export const ANKI_CONNECT_VERSION = 6;

export interface AnkiConnectRpcEnvelope<TResult = unknown> {
  result: TResult;
  error: string | null;
}

export type AnkiTransportFn = (
  url: string,
  payload: Record<string, unknown>,
  timeoutMs?: number
) => Promise<AnkiConnectRpcEnvelope<unknown>>;

export function isLoopbackAnkiUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

export function normalizeAnkiUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "http://127.0.0.1:8765";
  return trimmed.replace(/\/+$/, "");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sanitizeMediaFilename(prefix: string, id: string, ext: string): string {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "").slice(-16) || "item";
  const safeExt = ext.replace(/[^a-z0-9]/gi, "").toLowerCase() || "bin";
  return `${prefix}_${safeId}.${safeExt}`;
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

export async function defaultAnkiFetchTransport(
  url: string,
  payload: Record<string, unknown>,
  timeoutMs = 2500
): Promise<AnkiConnectRpcEnvelope<unknown>> {
  const normalized = normalizeAnkiUrl(url);
  if (!isLoopbackAnkiUrl(normalized)) {
    throw new Error("AnkiConnect only allows local loopback URLs (127.0.0.1 or localhost).");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(normalized, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`AnkiConnect HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as Partial<AnkiConnectRpcEnvelope<unknown>>;
    return {
      result: json.result ?? null,
      error: typeof json.error === "string" ? json.error : null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function callAnkiConnect<TResult>(params: {
  url: string;
  action: string;
  actionParams?: Record<string, unknown>;
  apiKey?: string;
  timeoutMs?: number;
  transport?: AnkiTransportFn;
}): Promise<TResult> {
  const normalized = normalizeAnkiUrl(params.url);
  if (!isLoopbackAnkiUrl(normalized)) {
    throw new Error("AnkiConnect only allows local loopback URLs (127.0.0.1 or localhost).");
  }
  const payload: Record<string, unknown> = {
    action: params.action,
    version: ANKI_CONNECT_VERSION,
  };
  if (params.apiKey?.trim()) {
    payload.key = params.apiKey.trim();
  }
  if (params.actionParams && Object.keys(params.actionParams).length > 0) {
    payload.params = params.actionParams;
  }

  const transport = params.transport ?? defaultAnkiFetchTransport;
  const envelope = await transport(normalized, payload, params.timeoutMs ?? 2500);
  if (envelope.error) {
    throw new Error(envelope.error);
  }
  return envelope.result as TResult;
}

export async function probeAnkiConnect(params: {
  url: string;
  apiKey?: string;
  transport?: AnkiTransportFn;
}): Promise<AnkiConnectProbeResult> {
  const started = Date.now();
  try {
    const version = await callAnkiConnect<number>({
      url: params.url,
      action: "version",
      apiKey: params.apiKey,
      timeoutMs: 2000,
      transport: params.transport,
    });
    const [decks, models] = await Promise.all([
      callAnkiConnect<string[]>({
        url: params.url,
        action: "deckNames",
        apiKey: params.apiKey,
        timeoutMs: 2000,
        transport: params.transport,
      }).catch(() => [] as string[]),
      callAnkiConnect<string[]>({
        url: params.url,
        action: "modelNames",
        apiKey: params.apiKey,
        timeoutMs: 2000,
        transport: params.transport,
      }).catch(() => [] as string[]),
    ]);
    return {
      reachable: true,
      version: typeof version === "number" ? version : ANKI_CONNECT_VERSION,
      decks: Array.isArray(decks) ? decks : [],
      models: Array.isArray(models) ? models : [],
      error: null,
      latencyMs: Math.max(1, Date.now() - started),
    };
  } catch (err: unknown) {
    return {
      reachable: false,
      version: null,
      decks: [],
      models: [],
      error: err instanceof Error ? err.message : String(err),
      latencyMs: Math.max(1, Date.now() - started),
    };
  }
}

export function buildAnkiNoteFieldsForCard(
  card: StudyFlashcard,
  config: AnkiConnectConfig,
  storedFiles: { imageFilename?: string; audioFilename?: string }
): Record<string, string> {
  const wordHtml = card.furigana.trim()
    ? furiganaToHtmlRuby(card.furigana)
    : escapeHtml(card.word);

  const frontParts: string[] = [
    `<div style="font-size:24px;font-weight:700;">${wordHtml}</div>`,
  ];
  if (card.reading.trim()) {
    frontParts.push(`<div style="font-size:14px;color:#64748b;margin-top:4px;">${escapeHtml(card.reading)}</div>`);
  }
  if (card.contextSentence.trim()) {
    frontParts.push(
      `<div style="font-size:15px;margin-top:10px;line-height:1.5;">${highlightWordInSentenceHtml(card.contextSentence, card.word)}</div>`
    );
  }
  if (storedFiles.audioFilename) {
    frontParts.push(`<div style="margin-top:8px;">[sound:${storedFiles.audioFilename}]</div>`);
  }

  const backParts: string[] = [
    `<div style="font-size:20px;font-weight:600;">${escapeHtml(card.translation)}</div>`,
  ];
  if (card.partOfSpeech.trim() || card.notes.trim()) {
    const meta = [card.partOfSpeech.trim(), card.notes.trim()].filter(Boolean).join(" — ");
    backParts.push(`<div style="font-size:13px;color:#64748b;margin-top:8px;">${escapeHtml(meta)}</div>`);
  }
  if (storedFiles.imageFilename) {
    backParts.push(
      `<div style="margin-top:10px;"><img src="${storedFiles.imageFilename}" alt="${escapeHtml(card.word)}" style="max-width:300px;max-height:190px;border-radius:8px;" /></div>`
    );
  } else if (config.includeImage && card.image?.thumbUrl) {
    backParts.push(
      `<div style="margin-top:10px;"><img src="${escapeHtml(card.image.thumbUrl)}" alt="${escapeHtml(card.word)}" style="max-width:300px;max-height:190px;border-radius:8px;" /></div>`
    );
  }

  const frontKey = config.frontField.trim() || "Front";
  const backKey = config.backField.trim() || "Back";

  return {
    [frontKey]: frontParts.join("\n"),
    [backKey]: backParts.join("\n"),
  };
}

export async function syncCardToAnkiConnect(params: {
  card: StudyFlashcard;
  config: AnkiConnectConfig;
  transport?: AnkiTransportFn;
}): Promise<AnkiSyncItemResult> {
  const { card, config, transport } = params;
  const deckName = config.deckName.trim() || card.deckName || "Hibi::Estudo";
  const modelName = config.modelName.trim() || "Basic";

  try {
    await callAnkiConnect<number>({
      url: config.url,
      action: "createDeck",
      actionParams: { deck: deckName },
      apiKey: config.apiKey,
      transport,
    });

    let imageFilename: string | undefined;
    if (config.includeImage && card.image?.dataBase64) {
      const ext = extensionFromMime(card.image.mimeType, "jpg");
      imageFilename = sanitizeMediaFilename("hibi_img", card.id, ext);
      const rawBase64 = card.image.dataBase64.includes(",")
        ? card.image.dataBase64.split(",")[1] ?? ""
        : card.image.dataBase64;
      await callAnkiConnect<string>({
        url: config.url,
        action: "storeMediaFile",
        actionParams: { filename: imageFilename, data: rawBase64 },
        apiKey: config.apiKey,
        transport,
      });
    }

    let audioFilename: string | undefined;
    if (config.includeAudio && card.audio.dataBase64) {
      const ext = extensionFromMime(card.audio.mimeType, "wav");
      audioFilename = sanitizeMediaFilename("hibi_audio", card.id, ext);
      const rawBase64 = card.audio.dataBase64.includes(",")
        ? card.audio.dataBase64.split(",")[1] ?? ""
        : card.audio.dataBase64;
      await callAnkiConnect<string>({
        url: config.url,
        action: "storeMediaFile",
        actionParams: { filename: audioFilename, data: rawBase64 },
        apiKey: config.apiKey,
        transport,
      });
    }

    const fields = buildAnkiNoteFieldsForCard(card, config, {
      imageFilename,
      audioFilename,
    });
    const tags = Array.from(
      new Set([
        "hibi",
        ...(card.sourceLangCode ? [`lang_${card.sourceLangCode.toLowerCase()}`] : []),
        ...card.tags.map((t) => t.replace(/\s+/g, "_")).filter(Boolean),
      ])
    );

    const noteId = await callAnkiConnect<number | null>({
      url: config.url,
      action: "addNote",
      actionParams: {
        note: {
          deckName,
          modelName,
          fields,
          options: {
            allowDuplicate: config.allowDuplicate,
            duplicateScope: "deck",
          },
          tags,
        },
      },
      apiKey: config.apiKey,
      transport,
    });

    return {
      cardId: card.id,
      word: card.word,
      ok: true,
      noteId: typeof noteId === "number" ? noteId : null,
      duplicate: false,
      error: null,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const isDuplicate = /duplicate/i.test(message);
    return {
      cardId: card.id,
      word: card.word,
      ok: isDuplicate,
      noteId: null,
      duplicate: isDuplicate,
      error: isDuplicate ? null : message,
    };
  }
}

export async function syncDeckToAnkiConnect(params: {
  cards: StudyFlashcard[];
  config: AnkiConnectConfig;
  transport?: AnkiTransportFn;
}): Promise<AnkiBatchSyncResult> {
  const items: AnkiSyncItemResult[] = [];
  let synced = 0;
  let duplicates = 0;
  let failed = 0;

  for (const card of params.cards) {
    const res = await syncCardToAnkiConnect({
      card,
      config: params.config,
      transport: params.transport,
    });
    items.push(res);
    if (res.duplicate) {
      duplicates += 1;
    } else if (res.ok) {
      synced += 1;
    } else {
      failed += 1;
    }
  }

  return { synced, duplicates, failed, items };
}
