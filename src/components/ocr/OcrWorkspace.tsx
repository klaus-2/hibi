import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Camera,
  Check,
  Copy,
  ExternalLink,
  HardDrive,
  ImagePlus,
  Languages,
  Loader2,
  RefreshCw,
  RotateCcw,
  ScanText,
  Settings,
  Square,
  Volume2,
  WrapText,
  X,
} from "lucide-react";
import {
  selectEnabledLanguages,
  selectOrderedTranslators,
  useHibiStore,
} from "@/store/useHibiStore";
import { emit, invoke, isTauriRuntime, listen, windowControls } from "@/lib/tauri";
import {
  buildOcrProviderOptions,
  computeAverageConfidence,
  findLineAtCaret,
  getSelectedBlocksText,
  joinLinesPreservingParagraphs,
  resolveInitialOcrProviderId,
  resolveOcrGeometrySource,
  syncEditedTextToLines,
  type OcrLineBox,
  type OcrStructuredResult,
  type OcrWorkspaceSession,
} from "@/lib/ocrWorkspace";
import {
  OCR_UI_FIXTURES,
  createOcrUiFixtureSession,
  type OcrUiFixtureId,
} from "@/components/ocr/OcrUiFixtures";
import {
  captureBrowserScreenSession,
  fileToOcrSession,
} from "@/components/ocr/ocrMediaInput";
import {
  mapHibiLangToTesseractCode,
  recognizeImageWithTesseractWasm,
} from "@/lib/ocr/browserOcrEngine";
import {
  BUNDLED_TESSERACT_LANGS,
  listOcrModelStatuses,
  prefetchOcrLanguagesInBackground,
} from "@/lib/ocr/ocrModelStore";
import { OfflineOcrModelsCard } from "@/components/ocr/OfflineOcrModelsCard";
import { OcrImageCanvas } from "@/components/ocr/OcrImageCanvas";
import { Button } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import { hasFileDragPayload } from "@/lib/fileDrop/dataTransferReader";
import { notifyFileDropConsumed } from "@/components/fileDrop/GlobalFileDropController";
import { applyOcrHooksToStructuredResult } from "@/lib/plugins/pluginAutoPipeline";
import { resolveBestVoiceForLanguage } from "@/lib/voices/voiceCatalog";
import {
  formatNativeOcrProviderLabel,
  type PlatformCapabilitiesSnapshot,
} from "@/lib/platform/crossPlatform";
import { useI18n } from "@/lib/i18n/useI18n";
import type { TranslationOutput } from "@/types/hibi";

export interface OcrWorkspaceProps {
  mode: "modal" | "window";
  initialSession?: OcrWorkspaceSession | null;
  onClose?: () => void;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function OcrWorkspace({ mode, initialSession, onClose }: OcrWorkspaceProps) {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const saveOptions = useHibiStore((s) => s.saveOptions);
  const showToast = useHibiStore((s) => s.showToast);
  const openSettingsAt = useHibiStore((s) => s.openSettingsAt);
  const sendTextToMainTranslator = useHibiStore((s) => s.sendTextToMainTranslator);
  const openFloatingPopup = useHibiStore((s) => s.openFloatingPopup);

  const translators = useMemo(() => selectOrderedTranslators(boot, options), [boot, options]);
  const targetLanguages = useMemo(
    () => selectEnabledLanguages(boot, options, false),
    [boot, options]
  );
  const [nativeOcrLabel, setNativeOcrLabel] = useState<string | undefined>(undefined);
  const providerOptions = useMemo(
    () => buildOcrProviderOptions(options, nativeOcrLabel),
    [nativeOcrLabel, options]
  );

  useEffect(() => {
    let active = true;
    invoke<PlatformCapabilitiesSnapshot>("get_platform_capabilities")
      .then((caps) => {
        if (!active || !caps) return;
        setNativeOcrLabel(formatNativeOcrProviderLabel(caps.platform));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const ocrLanguageOptions = useMemo(() => {
    const map = boot?.ocr_languages ?? { "17": "eng", "44": "por" };
    return Object.keys(map)
      .map((k) => {
        const id = Number(k);
        const lang = boot?.languages.find((l) => l.id === id);
        return {
          id,
          code: map[k],
          name: lang?.name || map[k] || k,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [boot?.languages, boot?.ocr_languages]);

  const [session, setSession] = useState<OcrWorkspaceSession | null>(() => initialSession ?? null);
  const [providerId, setProviderId] = useState<string>(
    () => initialSession?.providerId || resolveInitialOcrProviderId(options)
  );
  const [ocrLangId, setOcrLangId] = useState<number>(
    () => initialSession?.ocrLangId ?? options?.Ocr?.OcrLanguage ?? 17
  );

  const [ocrResult, setOcrResult] = useState<OcrStructuredResult | null>(
    () => initialSession?.initialResult ?? null
  );
  const [lines, setLines] = useState<OcrLineBox[]>(
    () => initialSession?.initialResult?.lines ?? []
  );
  const [editedText, setEditedText] = useState<string>(
    () => initialSession?.initialResult?.text ?? ""
  );
  const [originalText, setOriginalText] = useState<string>(
    () => initialSession?.initialResult?.text ?? ""
  );
  const [activeLineId, setActiveLineId] = useState<string | null>(
    () => initialSession?.initialResult?.lines?.[0]?.id ?? null
  );
  const [selectedLineIds, setSelectedLineIds] = useState<Set<string>>(() => new Set());
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrProgressLabel, setOcrProgressLabel] = useState<string | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [offlineModelsOpen, setOfflineModelsOpen] = useState(false);
  const [offlineReadyCodes, setOfflineReadyCodes] = useState<Set<string>>(
    () => new Set<string>(BUNDLED_TESSERACT_LANGS)
  );

  const refreshOfflineReadyCodes = useCallback(async () => {
    try {
      const statuses = await listOcrModelStatuses();
      setOfflineReadyCodes(new Set(statuses.filter((s) => s.readyOffline).map((s) => s.code)));
    } catch {
      // Keep default bundled set on transient storage error
    }
  }, []);

  useEffect(() => {
    void refreshOfflineReadyCodes();
    prefetchOcrLanguagesInBackground(BUNDLED_TESSERACT_LANGS);
  }, [refreshOfflineReadyCodes]);

  const activeTessLang = useMemo(() => {
    const langEntry = ocrLanguageOptions.find((l) => l.id === ocrLangId);
    return mapHibiLangToTesseractCode(langEntry?.code || "eng");
  }, [ocrLangId, ocrLanguageOptions]);

  const isActiveLangReadyOffline = offlineReadyCodes.has(activeTessLang);

  // Inline Translation state
  const [targetLangId, setTargetLangId] = useState<number>(
    () => options?.General?.LanguageTo ?? 44
  );
  const [translatorId, setTranslatorId] = useState<number>(
    () => options?.General?.ActiveServices?.[0] ?? translators[0]?.id ?? 1
  );
  const [translatedText, setTranslatedText] = useState("");
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);

  // Audio / Clipboard feedback
  const [speakingSlot, setSpeakingSlot] = useState<"source" | "target" | null>(null);
  const [copiedSlot, setCopiedSlot] = useState<"source" | "target" | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ocrGenRef = useRef(0);
  const translateGenRef = useRef(0);
  const translatedSourceRef = useRef("");

  // Keep translatorId valid once bootstrap arrives
  useEffect(() => {
    if (translators.length > 0 && !translators.some((t) => t.id === translatorId)) {
      setTranslatorId(options?.General?.ActiveServices?.[0] ?? translators[0].id);
    }
  }, [options?.General?.ActiveServices, translatorId, translators]);

  const applyStructuredResult = useCallback((result: OcrStructuredResult) => {
    setOcrResult(result);
    setLines(result.lines);
    setEditedText(result.text);
    setOriginalText(result.text);
    setActiveLineId(result.lines[0]?.id ?? null);
    setSelectedLineIds(new Set());
    setOcrError(null);
  }, []);

  const applyOcrResultWithPlugins = useCallback(
    async (
      rawResult: OcrStructuredResult,
      meta: {
        ocrLangCode: string;
        providerId: string;
        sourceKind: "screen" | "upload" | "paste" | "sample";
      }
    ): Promise<OcrStructuredResult> => {
      return applyOcrHooksToStructuredResult(rawResult, {
        ocrLangCode: meta.ocrLangCode,
        providerId: meta.providerId,
        lineCount: rawResult.lines.length,
        sourceKind: meta.sourceKind,
      });
    },
    []
  );

  const hydrateStructuredResult = useCallback(
    (
      rawResult: OcrStructuredResult,
      meta: {
        ocrLangId: number;
        providerId: string;
        sourceKind: "screen" | "upload" | "paste" | "sample";
      }
    ) => {
      const gen = ++ocrGenRef.current;
      applyStructuredResult(rawResult);
      const langEntry = ocrLanguageOptions.find((l) => l.id === meta.ocrLangId);
      const ocrLangCode = langEntry?.code || rawResult.languageCode || "eng";
      void applyOcrResultWithPlugins(rawResult, {
        ocrLangCode,
        providerId: meta.providerId,
        sourceKind: meta.sourceKind,
      }).then((processed) => {
        if (gen !== ocrGenRef.current) return;
        if (processed !== rawResult && processed.text !== rawResult.text) {
          applyStructuredResult(processed);
        }
      });
    },
    [applyOcrResultWithPlugins, applyStructuredResult, ocrLanguageOptions]
  );

  const executeOcr = useCallback(
    async (
      targetSession: OcrWorkspaceSession,
      nextProviderId: string,
      nextLangId: number
    ) => {
      const gen = ++ocrGenRef.current;
      setOcrLoading(true);
      setOcrProgressLabel(null);
      setOcrError(null);

      const langEntry = ocrLanguageOptions.find((l) => l.id === nextLangId);
      const langCode = langEntry?.code || "eng";
      const sourceKind: "screen" | "upload" | "paste" | "sample" =
        targetSession.sourceKind === "capture" ? "screen" : targetSession.sourceKind;

      try {
        // `invoke("ocr_recognize_image_structured")` runs `onOCR` plugins automatically
        const res = await invoke<OcrStructuredResult>("ocr_recognize_image_structured", {
          imageBase64: targetSession.imageDataUrl,
          mimeType: targetSession.mimeType || "image/png",
          ocrLangId: nextLangId,
          providerId: nextProviderId,
          imageWidth: targetSession.imageWidth,
          imageHeight: targetSession.imageHeight,
          __ocrSourceKind: sourceKind,
        });
        if (gen !== ocrGenRef.current) return;
        applyStructuredResult(res);
      } catch (err: unknown) {
        if (gen !== ocrGenRef.current) return;
        const rawMsg = err instanceof Error ? err.message : String(err);

        // Browser native OCR path: run REAL local WebAssembly OCR (Tesseract.js)
        if (rawMsg.includes("__WEB_LOCAL_OCR_FALLBACK__")) {
          try {
            const recognized = await recognizeImageWithTesseractWasm(
              targetSession.imageDataUrl,
              langCode,
              targetSession.imageWidth,
              targetSession.imageHeight,
              {
                providerId: nextProviderId,
                requirePinnedSha256: Boolean(options?.Ocr?.RequirePinnedSha256),
                onProgress: (info) => {
                  if (gen === ocrGenRef.current) {
                    setOcrProgressLabel(info.label);
                  }
                },
              }
            );
            if (gen !== ocrGenRef.current) return;
            const processed = await applyOcrResultWithPlugins(recognized, {
              ocrLangCode: langCode,
              providerId: nextProviderId,
              sourceKind,
            });
            if (gen !== ocrGenRef.current) return;
            applyStructuredResult(processed);
            void refreshOfflineReadyCodes();
            if (!processed.text.trim()) {
              setOcrError(t("ocr_ws.err_no_readable_text"));
            }
          } catch (localErr: unknown) {
            if (gen !== ocrGenRef.current) return;
            setOcrError(localErr instanceof Error ? localErr.message : String(localErr));
          }
        } else {
          setOcrError(rawMsg);
        }
      } finally {
        if (gen === ocrGenRef.current) {
          setOcrLoading(false);
          setOcrProgressLabel(null);
        }
      }
    },
    [applyOcrResultWithPlugins, applyStructuredResult, ocrLanguageOptions, refreshOfflineReadyCodes, t]
  );

  // Hydrate initial session (from Tauri desktop capture payload, passed session, or crisp sample capture)
  useEffect(() => {
    if (initialSession) {
      setSession(initialSession);
      const pid = initialSession.providerId || resolveInitialOcrProviderId(options);
      const lid = initialSession.ocrLangId || options?.Ocr?.OcrLanguage || 17;
      setProviderId(pid);
      setOcrLangId(lid);
      setTranslatedText("");
      setTranslateError(null);
      if (initialSession.initialResult) {
        hydrateStructuredResult(initialSession.initialResult, {
          ocrLangId: lid,
          providerId: pid,
          sourceKind: initialSession.sourceKind === "capture" ? "screen" : initialSession.sourceKind,
        });
      } else {
        void executeOcr(initialSession, pid, lid);
      }
      return;
    }

    if (mode === "window" && isTauriRuntime()) {
      const pullNativePayload = (fallbackToFixture: boolean) => {
        void invoke<OcrWorkspaceSession | null>("get_ocr_workspace_payload")
          .then((payload) => {
            if (payload && payload.imageDataUrl) {
              setSession(payload);
              const pid = payload.providerId || resolveInitialOcrProviderId(options);
              const lid = payload.ocrLangId || options?.Ocr?.OcrLanguage || 17;
              setProviderId(pid);
              setOcrLangId(lid);
              setTranslatedText("");
              setTranslateError(null);
              if (payload.initialResult) {
                hydrateStructuredResult(payload.initialResult, {
                  ocrLangId: lid,
                  providerId: pid,
                  sourceKind: payload.sourceKind === "capture" ? "screen" : payload.sourceKind,
                });
              } else {
                void executeOcr(payload, pid, lid);
              }
            } else if (fallbackToFixture) {
              const pid = resolveInitialOcrProviderId(options);
              const fixture = createOcrUiFixtureSession("en-release", pid);
              setSession(fixture);
              setOcrLangId(fixture.ocrLangId);
              if (fixture.initialResult) {
                hydrateStructuredResult(fixture.initialResult, {
                  ocrLangId: fixture.ocrLangId,
                  providerId: pid,
                  sourceKind: "sample",
                });
              }
            }
          })
          .catch(() => {
            if (!fallbackToFixture) return;
            const fixture = createOcrUiFixtureSession("en-release", "native");
            setSession(fixture);
            setOcrLangId(fixture.ocrLangId);
            if (fixture.initialResult) {
              hydrateStructuredResult(fixture.initialResult, {
                ocrLangId: fixture.ocrLangId,
                providerId: "native",
                sourceKind: "sample",
              });
            }
          });
      };

      pullNativePayload(true);
      let unsubQuery: (() => void) | null = null;
      void listen<string>("hibi://window-query", () => {
        pullNativePayload(false);
      }).then((fn) => {
        unsubQuery = fn;
      });
      return () => {
        unsubQuery?.();
      };
    }

    // Default immediate ready state when opened directly without a file
    setSession((cur) => {
      if (cur) return cur;
      const pid = resolveInitialOcrProviderId(options);
      const fixture = createOcrUiFixtureSession("en-release", pid);
      setOcrLangId(fixture.ocrLangId);
      if (fixture.initialResult) {
        hydrateStructuredResult(fixture.initialResult, {
          ocrLangId: fixture.ocrLangId,
          providerId: pid,
          sourceKind: "sample",
        });
      }
      return fixture;
    });
  }, [initialSession]); // eslint-disable-line react-hooks/exhaustive-deps

  // Handle Ctrl+V paste of image anywhere inside the OCR Workspace
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (!file) continue;
          e.preventDefault();
          void fileToOcrSession(file, ocrLangId, providerId, "paste")
            .then((nextSession) => {
              setSession(nextSession);
              setTranslatedText("");
              setTranslateError(null);
              void executeOcr(nextSession, providerId, ocrLangId);
            })
            .catch((err: unknown) => {
              showToast(
                t("ocr_ws.toast_paste_err"),
                err instanceof Error ? err.message : String(err),
                "error"
              );
            });
          return;
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [executeOcr, ocrLangId, providerId, showToast, t]);

  const effectiveWorkText = useMemo(
    () => getSelectedBlocksText(lines, selectedLineIds, editedText),
    [editedText, lines, selectedLineIds]
  );

  // Clicking a bounding box on the image -> selects & focuses that exact line in textarea
  const handleSelectBox = useCallback(
    (line: OcrLineBox, multiSelect: boolean) => {
      setActiveLineId(line.id);
      if (multiSelect) {
        setSelectedLineIds((prev) => {
          const next = new Set(prev);
          if (next.has(line.id)) next.delete(line.id);
          else next.add(line.id);
          return next;
        });
      } else {
        setSelectedLineIds(new Set());
      }

      const ta = textareaRef.current;
      if (ta) {
        ta.focus();
        const start = Math.max(0, Math.min(editedText.length, line.textStart));
        const end = Math.max(start, Math.min(editedText.length, line.textEnd));
        ta.setSelectionRange(start, end);
      }
    },
    [editedText.length]
  );

  // Moving caret or clicking inside editable textarea -> highlights matching OCR box on image
  const handleTextareaCaretSync = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    const hit = findLineAtCaret(lines, ta.selectionStart);
    if (hit && hit.id !== activeLineId) {
      setActiveLineId(hit.id);
    }
  }, [activeLineId, lines]);

  const handleEditedTextChange = useCallback((nextText: string) => {
    setEditedText(nextText);
    setLines((prev) => syncEditedTextToLines(nextText, prev));
  }, []);

  const handleRerun = useCallback(
    (nextProviderId = providerId, nextLangId = ocrLangId) => {
      if (!session || ocrLoading) return;
      if (options && options.Ocr.OcrLanguage !== nextLangId) {
        void saveOptions({
          ...options,
          Ocr: { ...options.Ocr, OcrLanguage: nextLangId },
        }).catch(() => {});
      }
      void executeOcr(session, nextProviderId, nextLangId);
    },
    [executeOcr, ocrLangId, ocrLoading, options, providerId, saveOptions, session]
  );

  const handleLoadFixture = useCallback(
    (fixtureId: OcrUiFixtureId) => {
      const next = createOcrUiFixtureSession(fixtureId, providerId);
      setSession(next);
      setOcrLangId(next.ocrLangId);
      setTranslatedText("");
      setTranslateError(null);
      if (next.initialResult) {
        hydrateStructuredResult(next.initialResult, {
          ocrLangId: next.ocrLangId,
          providerId,
          sourceKind: "sample",
        });
      }
      // Adjust default target language sensibly so EN -> PT and PT -> EN
      setTargetLangId(fixtureId === "pt-notice" ? 17 : 44);
    },
    [hydrateStructuredResult, providerId]
  );

  const handleUploadFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith("image/")) {
        showToast(t("ocr_ws.toast_invalid_file"), t("ocr_ws.toast_invalid_file_detail"), "error");
        return;
      }
      try {
        const nextSession = await fileToOcrSession(file, ocrLangId, providerId, "upload");
        setSession(nextSession);
        setTranslatedText("");
        setTranslateError(null);
        void executeOcr(nextSession, providerId, ocrLangId);
      } catch (err: unknown) {
        showToast(
          t("ocr_ws.toast_open_err"),
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [executeOcr, ocrLangId, providerId, showToast, t]
  );

  const handleCaptureScreen = useCallback(async () => {
    if (isTauriRuntime()) {
      void invoke("open_screen_capture").catch(() => {});
      return;
    }
    try {
      const captured = await captureBrowserScreenSession(ocrLangId, providerId);
      setSession(captured);
      setTranslatedText("");
      setTranslateError(null);
      void executeOcr(captured, providerId, ocrLangId);
    } catch (err: unknown) {
      showToast(
        t("ocr_ws.toast_capture_title"),
        err instanceof Error ? err.message : String(err),
        "info"
      );
    }
  }, [executeOcr, ocrLangId, providerId, showToast, t]);

  const handleTranslateInline = useCallback(async () => {
    const clean = effectiveWorkText.trim();
    if (!clean) {
      setTranslateError(t("ocr_ws.err_no_text_translate"));
      return;
    }
    const gen = ++translateGenRef.current;
    setTranslating(true);
    setTranslateError(null);
    try {
      const res = await invoke<TranslationOutput>("translate_text", {
        serviceId: translatorId,
        text: clean,
        fromLang: ocrLangId > 1 ? ocrLangId : 1,
        toLang: targetLangId,
      });
      if (gen !== translateGenRef.current) return;
      if (res.error) {
        setTranslateError(res.error);
      } else {
        translatedSourceRef.current = clean;
        setTranslatedText(res.translation || "");
      }
    } catch (err: unknown) {
      if (gen !== translateGenRef.current) return;
      setTranslateError(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === translateGenRef.current) {
        setTranslating(false);
      }
    }
  }, [effectiveWorkText, ocrLangId, t, targetLangId, translatorId]);

  const handleSpeak = useCallback(
    async (slot: "source" | "target") => {
      const textToSpeak = slot === "source" ? effectiveWorkText.trim() : translatedText.trim();
      if (!textToSpeak) return;

      if (speakingSlot === slot) {
        if (typeof window !== "undefined" && "speechSynthesis" in window) {
          window.speechSynthesis.cancel();
        }
        setSpeakingSlot(null);
        return;
      }

      setSpeakingSlot(slot);
      try {
        const langId = slot === "source" ? ocrLangId : targetLangId;
        const store = useHibiStore.getState();
        const langMeta = store.boot?.languages.find((l) => l.id === langId);
        const resolvedVoice = resolveBestVoiceForLanguage(
          store.nativeVoices,
          langMeta?.code,
          store.voicePrefs
        );
        // `invoke("listen_tts")` automatically executes `onTTS` plugin hooks and clamps overrides
        const played = await invoke<boolean>("listen_tts", {
          serviceId: translatorId,
          text: textToSpeak,
          langId,
          slower: false,
          voiceId: resolvedVoice?.id ?? null,
          rate: store.voicePrefs.rate,
          pitch: store.voicePrefs.pitch,
          volume: store.voicePrefs.volume,
          __ttsSlot: slot === "source" ? "source" : "translation",
        });
        if (!played) setSpeakingSlot(null);
        else {
          window.setTimeout(() => {
            setSpeakingSlot((cur) => (cur === slot ? null : cur));
          }, Math.min(10000, Math.max(1800, textToSpeak.length * 65)));
        }
      } catch (err: unknown) {
        setSpeakingSlot(null);
        showToast(
          t("ocr_ws.toast_tts_err"),
          err instanceof Error ? err.message : String(err),
          "error"
        );
      }
    },
    [effectiveWorkText, ocrLangId, showToast, speakingSlot, t, targetLangId, translatedText, translatorId]
  );

  const handleCopy = useCallback(
    async (slot: "source" | "target") => {
      const txt = slot === "source" ? effectiveWorkText.trim() : translatedText.trim();
      if (!txt) return;
      try {
        await invoke("set_clipboard", { text: txt });
        setCopiedSlot(slot);
        showToast(
          slot === "source" ? t("ocr_ws.toast_copied_ocr") : t("ocr_ws.toast_copied_tr"),
          t("ocr_ws.chars_count", { count: txt.length }),
          "success"
        );
        window.setTimeout(() => {
          setCopiedSlot((cur) => (cur === slot ? null : cur));
        }, 1600);
      } catch {
        // Clipboard failure is non-fatal
      }
    },
    [effectiveWorkText, showToast, t, translatedText]
  );

  const handleSendToMain = useCallback(async () => {
    const clean = effectiveWorkText.trim();
    if (!clean) return;
    if (mode === "window" && isTauriRuntime()) {
      await invoke("show_main_window_cmd", { tab: "translate" }).catch(() => {});
      await emit("hibi://main-translate-text", {
        text: clean,
        fromLang: ocrLangId,
        toLang: targetLangId,
      }).catch(() => {});
      await windowControls.closeSelf("ocr-workspace", false);
      return;
    }
    const cachedMatch =
      translatedSourceRef.current === clean && translatedText.trim()
        ? translatedText.trim()
        : undefined;
    sendTextToMainTranslator({
      text: clean,
      fromLang: ocrLangId > 1 ? ocrLangId : 1,
      toLang: targetLangId,
      translation: cachedMatch,
    });
    showToast(t("ocr_ws.toast_sent_main"), t("ocr_ws.words_count", { count: countWords(clean) }), "success");
    onClose?.();
  }, [
    effectiveWorkText,
    mode,
    ocrLangId,
    onClose,
    sendTextToMainTranslator,
    showToast,
    t,
    targetLangId,
    translatedText,
  ]);

  const handleSendToPopup = useCallback(async () => {
    const clean = effectiveWorkText.trim();
    if (!clean) return;
    if (isTauriRuntime()) {
      await invoke("open_popup_at_cursor", { text: clean, read: false }).catch(() => {});
      return;
    }
    openFloatingPopup(clean);
    showToast(t("ocr_ws.toast_sent_popup"), t("ocr_ws.words_count", { count: countWords(clean) }), "info");
  }, [effectiveWorkText, openFloatingPopup, showToast, t]);

  // Keyboard shortcuts: Esc closes modal, Ctrl+Enter translates inline
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && onClose) {
        e.preventDefault();
        onClose();
      } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        void handleTranslateInline();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleTranslateInline, onClose]);

  const geometrySource = useMemo(
    () => resolveOcrGeometrySource(ocrResult),
    [ocrResult]
  );
  const avgConfidence = useMemo(
    () => computeAverageConfidence(lines, geometrySource),
    [geometrySource, lines]
  );
  const activeLineIndex = useMemo(
    () => lines.findIndex((l) => l.id === activeLineId),
    [activeLineId, lines]
  );
  const isDirtyText = editedText !== originalText;
  const charCount = editedText.length;
  const wordCount = useMemo(() => countWords(editedText), [editedText]);

  return (
    <div
      data-testid="ocr-workspace"
      onDragOver={(e) => {
        if (!hasFileDragPayload(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        if (!dragActive) setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={(e) => {
        if (!hasFileDragPayload(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        notifyFileDropConsumed();
        setDragActive(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void handleUploadFile(f);
      }}
      className={`relative flex h-full w-full flex-col overflow-hidden bg-[var(--hibi-surface)] text-[var(--hibi-text)] ${
        dragActive ? "ring-2 ring-inset ring-[var(--hibi-accent)]" : ""
      }`}
    >
      {/* Hidden image uploader */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/bmp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.currentTarget.value = "";
          if (f) void handleUploadFile(f);
        }}
      />

      {/* Top Workspace Header & Re-run Controls */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2 whitespace-nowrap">
            <ScanText className="h-4 w-4 shrink-0 text-[var(--hibi-accent-text)]" />
            <h2 className="text-sm font-semibold tracking-[-0.015em] text-[var(--hibi-text)]">
              {t("ocr_ws.title")}
            </h2>
          </div>

          {session ? (
            <div
              data-testid="ocr-meta-bar"
              className="hidden items-center gap-2 text-[11px] text-[var(--hibi-text-muted)] tabular-nums md:flex"
            >
              <span>
                {session.imageWidth}×{session.imageHeight}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t("ocr_ws.blocks_count", { count: lines.length })}
              </span>
              {ocrResult?.engineKind === "ui-fixture" ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    data-testid="ocr-engine-label"
                    className="font-medium text-amber-400"
                    title={t("ocr_ws.engine_fixture_title")}
                  >
                    {t("ocr_ws.engine_fixture_label")}
                  </span>
                </>
              ) : ocrResult?.engineKind === "tesseract-wasm" ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    data-testid="ocr-engine-label"
                    className="font-medium text-emerald-400"
                    title={ocrResult.providerLabel || t("ocr_ws.engine_wasm_title")}
                  >
                    Tesseract WASM
                  </span>
                </>
              ) : ocrResult?.engineKind === "macos-vision" ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    data-testid="ocr-engine-label"
                    className="font-medium text-emerald-400"
                    title={t("ocr_ws.engine_macos_title")}
                  >
                    {t("ui_misc.macos_vision")} </span>
                </>
              ) : ocrResult?.engineKind === "linux-tesseract" ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    data-testid="ocr-engine-label"
                    className="font-medium text-emerald-400"
                    title={t("ocr_ws.engine_linux_title")}
                  >
                    {t("ocr_ws.engine_linux_label")}
                  </span>
                </>
              ) : ocrResult?.engineKind === "google-lens" ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    data-testid="ocr-engine-label"
                    className="font-medium text-sky-400"
                    title={t("ocr_ws.engine_lens_title")}
                  >
                    {t("ui_misc.google_lens_proto")} </span>
                </>
              ) : ocrResult?.providerLabel ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span data-testid="ocr-engine-label">{ocrResult.providerLabel}</span>
                </>
              ) : null}
              {geometrySource === "synthetic" && lines.length > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    data-testid="ocr-geometry-label"
                    className="font-medium text-amber-400"
                    title={t("ocr_ws.geom_synthetic_title")}
                  >
                    {t("ocr_ws.geom_synthetic_label")}
                  </span>
                </>
              ) : geometrySource === "estimated" && lines.length > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    data-testid="ocr-geometry-label"
                    className="text-[var(--hibi-accent-text)]"
                    title={t("ocr_ws.geom_ai_title")}
                  >
                    {t("ocr_ws.geom_ai_label")}
                  </span>
                </>
              ) : null}
              {avgConfidence !== null && ocrResult?.engineKind !== "ui-fixture" ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span data-testid="ocr-confidence-readout">{avgConfidence}%</span>
                </>
              ) : null}
              {ocrResult?.elapsedMs && ocrResult.engineKind !== "ui-fixture" ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{ocrResult.elapsedMs} ms</span>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Provider / Language Re-run Bar + Source Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label={t("ocr_ws.provider_aria")}
            value={providerId}
            onValueChange={(nextId) => {
              setProviderId(nextId);
              if (session) handleRerun(nextId, ocrLangId);
            }}
            options={providerOptions.map((p) => ({
              value: p.id,
              label: p.formatLabel ? `${p.label} · ${p.formatLabel}` : p.label,
            }))}
            className="h-8 min-w-[188px] text-xs"
          />

          <Select
            aria-label={t("ocr_ws.language_aria")}
            value={String(ocrLangId)}
            onValueChange={(v) => {
              const nextId = Number(v);
              setOcrLangId(nextId);
              if (session) handleRerun(providerId, nextId);
            }}
            options={ocrLanguageOptions.map((l) => ({
              value: String(l.id),
              label: l.name,
            }))}
            className="h-8 min-w-[132px] text-xs"
          />

          <Button
            size="sm"
            variant="secondary"
            data-testid="ocr-rerun-btn"
            disabled={!session || ocrLoading}
            onClick={() => handleRerun(providerId, ocrLangId)}
            title={t("ocr_ws.rerun_title")}
            className="h-8 whitespace-nowrap"
          >
            {ocrLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>{t("ocr_ws.rerun_btn")}</span>
          </Button>

          <Button
            size="sm"
            variant="ghost"
            data-testid="ocr-offline-models-btn"
            onClick={() => setOfflineModelsOpen(true)}
            title={
              isActiveLangReadyOffline
                ? t("ocr_ws.offline_ready_title", { code: activeTessLang })
                : t("ocr_ws.offline_download_title", { code: activeTessLang })
            }
            className="h-8 whitespace-nowrap"
          >
            <HardDrive className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">{t("ocr_ws.offline_models_btn")}</span>
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                isActiveLangReadyOffline ? "bg-emerald-400" : "bg-amber-400"
              }`}
            />
          </Button>

          <div aria-hidden="true" className="mx-0.5 hidden h-5 w-px bg-[var(--hibi-border)] sm:block" />

          <Button
            size="sm"
            variant="ghost"
            data-testid="ocr-capture-btn"
            onClick={() => void handleCaptureScreen()}
            title={t("ocr_ws.capture_title")}
            className="h-8 whitespace-nowrap"
          >
            <Camera className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">{t("ocr_ws.capture_btn")}</span>
          </Button>

          <Button
            size="sm"
            variant="ghost"
            data-testid="ocr-upload-btn"
            onClick={() => fileInputRef.current?.click()}
            title={t("ocr_ws.upload_title")}
            className="h-8 whitespace-nowrap"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">{t("common.open")}</span>
          </Button>

          {/* Honest UI sandbox fixture switcher */}
          <div
            title={t("ocr_ws.fixtures_title")}
            className="hidden items-center gap-0.5 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5 sm:flex"
          >
            {OCR_UI_FIXTURES.map((s) => {
              const active = session?.sampleId === s.id && ocrResult?.engineKind === "ui-fixture";
              return (
                <button
                  key={s.id}
                  type="button"
                  data-testid={`ocr-sample-${s.id}`}
                  aria-pressed={active}
                  onClick={() => handleLoadFixture(s.id)}
                  className={`h-7 cursor-pointer rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    active
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  {s.label}
                </button>
              );
            })}
          </div>

          {onClose ? (
            <button
              type="button"
              aria-label={t("ocr_ws.close_aria")}
              data-testid="ocr-close-btn"
              onClick={onClose}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </header>

      {/* Main 2-Column Workspace: Synchronized Image Canvas | Editable Text + Inline Translate */}
      <div className="grid min-h-0 flex-1 grid-cols-1 items-stretch overflow-hidden lg:grid-cols-[minmax(0,1.18fr)_minmax(0,1fr)]">
        {/* Left Pane: Zoom/Fit/Actual Image Viewer + Clickable OCR Bounding Boxes */}
        <section
          aria-label={t("ocr_ws.canvas_aria")}
          className="flex min-h-[280px] min-w-0 flex-col overflow-hidden"
        >
          <OcrImageCanvas
            imageDataUrl={session?.imageDataUrl ?? ""}
            imageWidth={session?.imageWidth ?? 960}
            imageHeight={session?.imageHeight ?? 520}
            lines={lines}
            geometrySource={geometrySource}
            activeLineId={activeLineId}
            selectedLineIds={selectedLineIds}
            loading={ocrLoading}
            onSelectBox={handleSelectBox}
            onClearSelection={() => setSelectedLineIds(new Set())}
          />
        </section>

        {/* Right Pane: Editable OCR Text + Inline Translation */}
        <section
          aria-label={t("ocr_ws.text_pane_aria")}
          className="flex min-h-0 min-w-0 flex-col overflow-hidden border-t border-[var(--hibi-border)] bg-[var(--hibi-surface)] lg:border-l lg:border-t-0"
        >
          {/* Upper Half: Editable OCR Text */}
          <div className="flex min-h-0 flex-[1.15] flex-col overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] px-4 py-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-[var(--hibi-text)]">
                  {ocrResult?.engineKind === "ui-fixture"
                    ? t("ocr_ws.fixture_text_heading")
                    : t("ocr_ws.recognized_text_heading")}
                </span>
                {ocrLoading && ocrProgressLabel ? (
                  <span
                    data-testid="ocr-progress-label"
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--hibi-accent-text)] tabular-nums"
                  >
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>{ocrProgressLabel}</span>
                  </span>
                ) : selectedLineIds.size > 0 ? (
                  <span className="text-[11px] text-[var(--hibi-accent-text)] tabular-nums">
                    {t("ocr_ws.selected_blocks_count", { count: selectedLineIds.size })}
                  </span>
                ) : activeLineIndex >= 0 ? (
                  <span
                    data-testid="ocr-active-block-label"
                    className="text-[11px] text-[var(--hibi-text-muted)] tabular-nums"
                  >
                    {t("ocr_ws.active_block_pos", {
                      current: activeLineIndex + 1,
                      total: lines.length,
                    })}
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="ocr-join-lines"
                  disabled={!editedText.trim()}
                  onClick={() => handleEditedTextChange(joinLinesPreservingParagraphs(editedText))}
                  title={t("ocr_ws.join_lines_title")}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[var(--hibi-radius-ctrl)] px-2 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:opacity-40"
                >
                  <WrapText className="h-3.5 w-3.5" />
                  <span>{t("ocr_ws.join_lines_btn")}</span>
                </button>
                <button
                  type="button"
                  data-testid="ocr-restore-text"
                  disabled={!isDirtyText}
                  onClick={() => handleEditedTextChange(originalText)}
                  title={t("ocr_ws.restore_title")}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[var(--hibi-radius-ctrl)] px-2 text-[11px] font-medium whitespace-nowrap text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t("common.reset")}</span>
                </button>
                <button
                  type="button"
                  data-testid="ocr-tts-source"
                  aria-label={t("ocr_ws.tts_source_aria")}
                  aria-pressed={speakingSlot === "source"}
                  disabled={!effectiveWorkText.trim()}
                  onClick={() => void handleSpeak("source")}
                  title={
                    speakingSlot === "source"
                      ? t("ocr_ws.tts_stop_title")
                      : t("ocr_ws.tts_play_title")
                  }
                  className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] transition-colors disabled:opacity-40 ${
                    speakingSlot === "source"
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  {speakingSlot === "source" ? (
                    <Square className="h-3.5 w-3.5" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  data-testid="ocr-copy-source"
                  aria-label={t("ocr_ws.copy_source_aria")}
                  disabled={!effectiveWorkText.trim()}
                  onClick={() => void handleCopy("source")}
                  title={t("ocr_ws.copy_source_title")}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:opacity-40"
                >
                  {copiedSlot === "source" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            {ocrError ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] bg-red-500/10 px-4 py-2 text-xs text-red-300"
              >
                <span className="min-w-0 flex-1">{ocrError}</span>
                {mode === "modal" ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose?.();
                      openSettingsAt(2);
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-[var(--hibi-accent-text)] hover:underline"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>{t("ocr_ws.configure_services_btn")}</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            <textarea
              ref={textareaRef}
              data-testid="ocr-editable-text"
              aria-label={t("ocr_ws.editable_aria")}
              value={editedText}
              onChange={(e) => handleEditedTextChange(e.target.value)}
              onClick={handleTextareaCaretSync}
              onKeyUp={handleTextareaCaretSync}
              onSelect={handleTextareaCaretSync}
              placeholder={t("ocr_ws.editable_placeholder")}
              className="hibi-scroll min-h-0 flex-1 resize-none bg-transparent px-4 py-3 text-[14px] leading-[1.65] text-[var(--hibi-text)] caret-[var(--hibi-accent-text)] placeholder:text-[var(--hibi-text-muted)] outline-none"
            />

            <div className="flex items-center justify-between border-t border-[var(--hibi-border)] px-4 py-1.5 text-[11px] text-[var(--hibi-text-muted)] tabular-nums">
              <span>
                {t("translate.status_counts", { chars: charCount, words: wordCount })}
                {isDirtyText ? t("ocr_ws.edited_suffix") : ""}
              </span>
              <span className="truncate">
                {ocrResult?.providerLabel || t("ocr_ws.system_provider")}
              </span>
            </div>
          </div>

          {/* Lower Half: Inline Translation */}
          <div className="flex min-h-[180px] flex-1 flex-col overflow-hidden border-t border-[var(--hibi-border)] bg-[var(--hibi-bg)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  aria-label={t("translate.target_lang_aria")}
                  value={String(targetLangId)}
                  onValueChange={(v) => setTargetLangId(Number(v))}
                  options={targetLanguages.map((l) => ({
                    value: String(l.id),
                    label: l.name,
                  }))}
                  className="h-7 min-w-[126px] text-xs"
                />
                <Select
                  aria-label={t("ocr_ws.translator_aria")}
                  value={String(translatorId)}
                  onValueChange={(v) => setTranslatorId(Number(v))}
                  options={translators.map((tr) => ({
                    value: String(tr.id),
                    label: tr.name,
                  }))}
                  className="h-7 min-w-[136px] text-xs"
                />
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="ocr-translate-btn"
                  disabled={!effectiveWorkText.trim() || translating}
                  onClick={() => void handleTranslateInline()}
                  className="h-7 whitespace-nowrap px-3 text-xs"
                >
                  {translating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Languages className="h-3.5 w-3.5" />
                  )}
                  <span>{t("translate.translate_action")}</span>
                </Button>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="ocr-tts-translation"
                  aria-label={t("ocr_ws.tts_translation_aria")}
                  aria-pressed={speakingSlot === "target"}
                  disabled={!translatedText.trim()}
                  onClick={() => void handleSpeak("target")}
                  title={t("ocr_ws.tts_translation_aria")}
                  className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] transition-colors disabled:opacity-40 ${
                    speakingSlot === "target"
                      ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                      : "text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]"
                  }`}
                >
                  {speakingSlot === "target" ? (
                    <Square className="h-3.5 w-3.5" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  data-testid="ocr-copy-translation"
                  aria-label={t("ocr_ws.copy_translation_aria")}
                  disabled={!translatedText.trim()}
                  onClick={() => void handleCopy("target")}
                  title={t("ocr_ws.copy_translation_aria")}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--hibi-radius-ctrl)] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] disabled:opacity-40"
                >
                  {copiedSlot === "target" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div
              data-testid="ocr-translation-output"
              className="hibi-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[14px] leading-[1.65]"
            >
              {translating ? (
                <div className="flex items-center gap-2 text-xs text-[var(--hibi-text-muted)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--hibi-accent-text)]" />
                  <span>{t("ocr_ws.translating_captured")}</span>
                </div>
              ) : translateError ? (
                <p role="alert" className="text-xs text-red-400">
                  {translateError}
                </p>
              ) : translatedText ? (
                <p className="whitespace-pre-wrap text-[var(--hibi-text)]">{translatedText}</p>
              ) : (
                <p className="text-xs text-[var(--hibi-text-muted)]">
                  {t("ocr_ws.inline_hint_prompt", {
                    scope:
                      selectedLineIds.size > 0
                        ? t("ocr_ws.inline_hint_blocks", { count: selectedLineIds.size })
                        : t("ocr_ws.inline_hint_edited"),
                  })}
                </p>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Bottom Handoff Bar: Send to Popup / Send to Main */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-4 py-2.5">
        <span className="text-[11px] text-[var(--hibi-text-muted)]">
          {t("ocr_ws.footer_shortcuts")}
        </span>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            data-testid="ocr-send-popup"
            disabled={!effectiveWorkText.trim()}
            onClick={() => void handleSendToPopup()}
            className="h-8 whitespace-nowrap"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>{t("ocr_ws.send_popup_btn")}</span>
          </Button>
          <Button
            size="sm"
            variant="primary"
            data-testid="ocr-send-main"
            disabled={!effectiveWorkText.trim()}
            onClick={() => void handleSendToMain()}
            className="h-8 whitespace-nowrap"
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
            <span>{t("ocr_ws.send_main_btn")}</span>
          </Button>
        </div>
      </footer>

      <ModalDialog
        open={offlineModelsOpen}
        onOpenChange={setOfflineModelsOpen}
        title={t("ocr_ws.offline_models_modal_title")}
        className="w-[min(94vw,640px)] max-h-[84vh] overflow-y-auto"
      >
        <OfflineOcrModelsCard
          compact
          highlightLangCode={activeTessLang}
          onModelsChanged={() => {
            void refreshOfflineReadyCodes();
          }}
        />
      </ModalDialog>
    </div>
  );
}
