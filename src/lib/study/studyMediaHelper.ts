import { invoke } from "@/lib/tauri";
import { searchWikimediaCommons } from "@/lib/wikimedia/wikimediaClient";
import type { WikimediaImageItem } from "@/lib/wikimedia/wikimediaTypes";
import type { AnkiConnectRpcEnvelope, AnkiTransportFn } from "./ankiConnectClient";
import type { StudyFlashcard, StudyImageAttachment } from "./studyTypes";

export function wikimediaItemToStudyImage(item: WikimediaImageItem): StudyImageAttachment {
  return {
    url: item.imageUrl || item.thumbUrl,
    thumbUrl: item.thumbUrl || item.imageUrl,
    title: item.title,
    attribution: item.author || undefined,
    license: item.licenseShortName || undefined,
    mimeType: item.mime || "image/jpeg",
  };
}

export async function searchStudyWikimediaImages(
  query: string,
  limit = 6
): Promise<WikimediaImageItem[]> {
  const clean = query.trim();
  if (!clean) return [];
  try {
    const res = await searchWikimediaCommons({
      query: clean,
      filter: "all",
      sort: "relevance",
      offset: 0,
      limit,
    });
    return res.items.slice(0, limit);
  } catch {
    return [];
  }
}

export async function fetchStudyImageAsBase64(
  url: string
): Promise<{ dataBase64: string; mimeType: string } | null> {
  const clean = url.trim();
  if (!clean) return null;
  try {
    const res = await invoke<{ dataBase64?: string; mimeType?: string }>(
      "fetch_study_media_base64",
      { url: clean }
    );
    if (res?.dataBase64) {
      return {
        dataBase64: res.dataBase64,
        mimeType: res.mimeType || "image/jpeg",
      };
    }
  } catch {
    // Ignore CORS / offline failures gracefully
  }
  return null;
}

export async function enrichCardWithMediaBytes(
  card: StudyFlashcard,
  opts: { includeImage: boolean }
): Promise<StudyFlashcard> {
  if (!opts.includeImage || !card.image || card.image.dataBase64) {
    return card;
  }
  const fetched = await fetchStudyImageAsBase64(card.image.thumbUrl || card.image.url);
  if (!fetched) return card;
  return {
    ...card,
    image: {
      ...card.image,
      dataBase64: fetched.dataBase64,
      mimeType: fetched.mimeType,
    },
  };
}

export function createHibiAnkiTransport(): AnkiTransportFn {
  return async (
    url: string,
    payload: Record<string, unknown>,
    timeoutMs = 2500
  ): Promise<AnkiConnectRpcEnvelope<unknown>> => {
    const res = await invoke<AnkiConnectRpcEnvelope<unknown>>("anki_connect_request", {
      url,
      payload,
      timeoutMs,
    });
    if (!res || typeof res !== "object") {
      throw new Error("AnkiConnect returned an empty response.");
    }
    return {
      result: res.result ?? null,
      error: typeof res.error === "string" ? res.error : null,
    };
  };
}

export function speakStudyCard(card: StudyFlashcard): void {
  const text = card.audio.text || card.word;
  if (!text.trim()) return;
  void invoke("listen_tts", {
    serviceId: card.audio.serviceId || 1,
    text,
    langId: card.audio.langId || card.sourceLangId || 1,
    slower: false,
  }).catch(() => {});
}
