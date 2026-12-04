import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, Copy, GripVertical, Languages, Replace, Volume2, X } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { emit, invoke, listen, windowControls } from "@/lib/tauri";
import { useI18n } from "@/lib/i18n/useI18n";
import { computePopupIconsWindowSize } from "@/lib/singleWordLookup";
import { useSingleWordAutoLookup } from "@/lib/useSingleWordAutoLookup";
import { SingleWordLookupCard } from "@/components/translate/SingleWordLookupCard";
import type { BootstrapPayload, TranslationOutput } from "@/types/hibi";

function parseTextFromQuery(rawQuery: string): string {
  const normalized = rawQuery.startsWith("?") ? rawQuery : `?${rawQuery}`;
  return new URLSearchParams(normalized).get("text") || "";
}

export function PopupIconsWindow({ initialQuery }: { initialQuery: string }) {
  const { t } = useI18n();
  const options = useHibiStore((s) => s.options);
  const initialized = useHibiStore((s) => s.initialized);
  const showToast = useHibiStore((s) => s.showToast);

  const [text, setText] = useState(() => parseTextFromQuery(initialQuery));
  const [selectionSeq, setSelectionSeq] = useState(0);

  const cardContainerRef = useRef<HTMLDivElement | null>(null);
  const lastReportedSizeRef = useRef<{ width: number; height: number } | null>(null);
  const revealedRef = useRef(false);

  const mask = Number(options?.Appearance?.PopupIcons ?? 30);

  const singleWordLookup = useSingleWordAutoLookup({
    text,
    surface: "popup-icons",
    fromLang: options?.General?.LanguageFrom ?? 1,
    toLang: options?.General?.LanguageTo ?? 17,
    translateTriggerSeq: selectionSeq,
  });

  // Sync if HibiRoot resolves `get_window_query` asynchronously after mount
  useEffect(() => {
    const nextText = parseTextFromQuery(initialQuery);
    if (!nextText) return;
    setText(nextText);
    setSelectionSeq((n) => n + 1);
  }, [initialQuery]);

  // Listen for subsequent mouse selections, mouse-mode shutdown, and Escape key
  useEffect(() => {
    const unsubQuery = listen<string>("hibi://window-query", (q) => {
      const nextText = parseTextFromQuery(String(q || ""));
      setText(nextText);
      setSelectionSeq((n) => n + 1);
    });
    const unsubMouse = listen<boolean>("hibi://mouse-mode-changed", (on) => {
      if (!on) {
        void windowControls.closeSelf("popup-icons", false);
      }
    });
    const unsubOpts = listen<BootstrapPayload>("hibi://options-updated", (payload) => {
      if (payload?.options && !payload.options.General?.MouseModeOn) {
        void windowControls.closeSelf("popup-icons", false);
      }
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void windowControls.closeSelf("popup-icons", false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      void unsubQuery.then((fn) => fn());
      void unsubMouse.then((fn) => fn());
      void unsubOpts.then((fn) => fn());
    };
  }, []);

  // Reveal native Tauri window only AFTER options & initial layout hydrate
  useEffect(() => {
    if (revealedRef.current) return;
    const reveal = () => {
      if (revealedRef.current) return;
      revealedRef.current = true;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          void invoke("reveal_window", { label: "popup-icons" }).catch(() => {});
        });
      });
    };
    if (initialized) {
      reveal();
      return;
    }
    const safety = window.setTimeout(reveal, 120);
    return () => window.clearTimeout(safety);
  }, [initialized]);

  const reportSmartSize = useCallback(() => {
    const measuredCardHeight = singleWordLookup.active
      ? cardContainerRef.current?.scrollHeight ?? cardContainerRef.current?.offsetHeight ?? 96
      : 0;
    const target = computePopupIconsWindowSize({
      iconMask: mask,
      hasLookupCard: singleWordLookup.active,
      measuredCardHeight,
    });
    const prev = lastReportedSizeRef.current;
    if (
      prev &&
      Math.abs(prev.width - target.width) < 4 &&
      Math.abs(prev.height - target.height) < 4
    ) {
      return;
    }
    lastReportedSizeRef.current = target;
    void invoke("resize_popup_icons_smart", {
      width: target.width,
      height: target.height,
    }).catch(() => {});
  }, [mask, singleWordLookup.active]);

  // Smart auto-resize whenever single-word auto-lookup activates, updates content, or collapses
  useEffect(() => {
    if (!initialized) return;
    const raf = requestAnimationFrame(reportSmartSize);
    const cardNode = cardContainerRef.current;
    if (!singleWordLookup.active || !cardNode || typeof ResizeObserver === "undefined") {
      return () => cancelAnimationFrame(raf);
    }
    const ro = new ResizeObserver(() => {
      reportSmartSize();
    });
    ro.observe(cardNode);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [
    initialized,
    reportSmartSize,
    singleWordLookup.active,
    singleWordLookup.elapsedMs,
    singleWordLookup.offlineHits.length,
    singleWordLookup.onlineResult?.snippet.summary,
    singleWordLookup.status,
  ]);

  const openInDictionary = useCallback(
    async (word: string) => {
      const targetWord = word.trim() || text.trim();
      await invoke("open_dialog_window", {
        args: {
          label: "dictionary",
          window_kind: "dictionary",
          title: `Hibi — ${t("nav.dictionary")}`,
          width: 680,
          height: 480,
          x: null,
          y: null,
          resizable: true,
          always_on_top: false,
          query: "word=" + encodeURIComponent(targetWord),
        },
      }).catch(() => {});
      await windowControls.closeSelf("popup-icons", false);
    },
    [t, text]
  );

  const onDragMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, a, input, [data-no-drag='true']")) return;
    void windowControls.startDrag();
  };

  const hasLookupFound = singleWordLookup.active && singleWordLookup.status === "found";

  return (
    <div
      data-popup-icons-window="true"
      data-popup-icons-expanded={singleWordLookup.active ? "true" : "false"}
      onMouseDown={onDragMouseDown}
      className="hibi-floating-shell flex h-full w-full select-none flex-col overflow-hidden"
    >
      {/* Compact Floating Action Strip (always 38px) */}
      <div className="flex h-[38px] w-full shrink-0 items-center justify-between gap-0.5 px-1.5">
        <div className="flex min-w-0 items-center gap-0.5">
          <div
            data-drag-handle="true"
            onMouseDown={(e) => {
              if (e.button === 0) void windowControls.startDrag();
            }}
            title={t("popup_icons.drag_bar")}
            aria-label={t("popup_icons.drag_bar")}
            className="flex h-7 w-5 shrink-0 cursor-grab items-center justify-center rounded text-[var(--hibi-text-muted)] hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)] active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </div>

          <button
            type="button"
            title={t("translate.translate_action")}
            aria-label={t("translate.translate_action")}
            onClick={async () => {
              await invoke("open_popup_at_cursor", { text, read: false }).catch(async () => {
                await invoke("show_main_window_cmd", { tab: "translate" }).catch(() => {});
                await emit("hibi://main-translate-text", { text });
              });
              await windowControls.closeSelf("popup-icons", false);
            }}
            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-accent-text)] hover:bg-[var(--hibi-accent-soft)]"
          >
            <Languages className="h-3.5 w-3.5" />
          </button>

          {mask & 2 ? (
            <button
              type="button"
              title={t("nav.dictionary")}
              aria-label={t("nav.dictionary")}
              onClick={() => void openInDictionary(singleWordLookup.word ?? text)}
              className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors ${
                hasLookupFound
                  ? "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-accent-text)]"
                  : "text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
            </button>
          ) : null}

          {mask & 4 ? (
            <button
              type="button"
              title={t("translate.listen")}
              aria-label={t("translate.listen")}
              onClick={async () => {
                const svcId = options?.General?.ActiveServices?.[0] ?? 1;
                await invoke("listen_tts", {
                  serviceId: svcId,
                  text,
                  langId: options?.General?.LanguageFrom ?? 1,
                  slower: false,
                });
                await windowControls.closeSelf("popup-icons", false);
              }}
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
            >
              <Volume2 className="h-3.5 w-3.5" />
            </button>
          ) : null}

          {mask & 8 ? (
            <button
              type="button"
              title={t("common.copy")}
              aria-label={t("common.copy")}
              onClick={async () => {
                await invoke("set_clipboard", { text });
                await windowControls.closeSelf("popup-icons", false);
              }}
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
          ) : null}

          {mask & 16 ? (
            <button
              type="button"
              title={t("popup_icons.replace_selection")}
              aria-label={t("popup_icons.replace_selection")}
              onClick={async () => {
                const svcId = options?.General?.ActiveServices?.[0] ?? 1;
                const res = await invoke<TranslationOutput>("translate_text", {
                  serviceId: svcId,
                  text,
                  fromLang: options?.General?.LanguageFrom ?? 1,
                  toLang: options?.General?.LanguageTo ?? 17,
                });
                if (res?.translation) {
                  await invoke("replace_selection", { text: res.translation });
                }
                await windowControls.closeSelf("popup-icons", false);
              }}
              className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text)] hover:bg-[var(--hibi-accent-soft)]"
            >
              <Replace className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <div aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-[var(--hibi-border)]" />
          <button
            type="button"
            title={t("common.close")}
            aria-label={t("common.close")}
            onClick={() => void windowControls.closeSelf("popup-icons", false)}
            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--hibi-text-muted)] hover:bg-rose-500/20 hover:text-rose-300"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Inline Single-Word Auto-Lookup Card (auto-expands in Mouse Mode 0 for single words) */}
      {singleWordLookup.active ? (
        <div ref={cardContainerRef} className="hibi-scroll min-h-0 flex-1 overflow-y-auto">
          <SingleWordLookupCard
            lookup={singleWordLookup}
            compact
            variant="popup-icons"
            onSpeakWord={(w) =>
              void invoke("listen_tts", {
                serviceId: options?.General?.ActiveServices?.[0] ?? 1,
                text: w,
                langId: options?.General?.LanguageFrom ?? 1,
                slower: false,
              })
            }
            onCopyDefinition={(txt) => {
              void invoke("set_clipboard", { text: txt }).catch(() => {});
              showToast(t("popup_icons.definition_copied"), txt.slice(0, 72), "success");
            }}
            onOpenInDictionary={(w) => {
              void openInDictionary(w);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
