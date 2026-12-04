import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { BookPlus, Check, Copy, EyeOff, Scissors, SpellCheck2 } from "lucide-react";
import {
  clampContextMenuPosition,
  type SpellcheckMatch,
} from "@/lib/spellcheck";
import type { TextDirection } from "@/lib/i18n/rtlEngine";
import { translateNow } from "@/lib/i18n/useI18n";

export interface SpellcheckTextareaHandle {
  focus: () => void;
  openSuggestionsForIndex: (matchIndex: number) => void;
}

export interface SpellcheckTextareaProps {
  id?: string;
  dir?: TextDirection;
  value: string;
  placeholder?: string;
  enabled: boolean;
  matches: SpellcheckMatch[];
  engineLabel: string;
  languageLabel: string;
  onChange: (nextValue: string) => void;
  onPaste?: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onApplySuggestion: (match: SpellcheckMatch, replacement: string) => number;
  onAddToDictionary: (word: string) => void;
  onIgnoreWord: (word: string) => void;
  onCopySelection?: (selectedText: string) => void;
  className?: string;
}

interface TextSegment {
  text: string;
  match: SpellcheckMatch | null;
  matchIndex: number;
}

interface OpenMenuState {
  match: SpellcheckMatch;
  matchIndex: number;
  x: number;
  y: number;
}

function buildTextSegments(text: string, matches: SpellcheckMatch[]): TextSegment[] {
  if (!text) return [];
  if (matches.length === 0) {
    return [{ text, match: null, matchIndex: -1 }];
  }
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (m.start < cursor || m.end > text.length) continue;
    if (m.start > cursor) {
      segments.push({ text: text.slice(cursor, m.start), match: null, matchIndex: -1 });
    }
    segments.push({ text: text.slice(m.start, m.end), match: m, matchIndex: i });
    cursor = m.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: null, matchIndex: -1 });
  }
  return segments;
}

const SHARED_TEXT_METRICS_CLASS =
  "px-4 pt-2 pb-4 text-[14.5px] leading-[1.58] @[520px]:px-6 @[520px]:py-3 @[520px]:text-[15.5px] @[520px]:leading-[1.65] font-normal tracking-normal whitespace-pre-wrap break-words";

export const SpellcheckTextarea = forwardRef<SpellcheckTextareaHandle, SpellcheckTextareaProps>(
  function SpellcheckTextarea(
    {
      id,
      dir = "auto",
      value,
      placeholder,
      enabled,
      matches,
      engineLabel,
      languageLabel,
      onChange,
      onPaste,
      onApplySuggestion,
      onAddToDictionary,
      onIgnoreWord,
      onCopySelection,
      className = "",
    },
    ref
  ) {
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const backdropRef = useRef<HTMLDivElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);

    const [menuState, setMenuState] = useState<OpenMenuState | null>(null);
    const [activeOptionIdx, setActiveOptionIdx] = useState(0);

    const visibleMatches = useMemo(() => (enabled ? matches : []), [enabled, matches]);
    const segments = useMemo(
      () => buildTextSegments(value, visibleMatches),
      [value, visibleMatches]
    );

    const syncScroll = useCallback(() => {
      const ta = textareaRef.current;
      const bd = backdropRef.current;
      if (!ta || !bd) return;
      bd.scrollTop = ta.scrollTop;
      bd.scrollLeft = ta.scrollLeft;
    }, []);

    useEffect(() => {
      syncScroll();
    }, [value, visibleMatches, syncScroll]);

    // Close context menu if its target match disappears (e.g. text edited or cleared)
    useEffect(() => {
      if (!menuState) return;
      const stillExists = visibleMatches.some(
        (m) =>
          m.start === menuState.match.start &&
          m.end === menuState.match.end &&
          m.word === menuState.match.word
      );
      if (!stillExists) {
        setMenuState(null);
      }
    }, [menuState, visibleMatches]);

    const openMenuForMatchIndex = useCallback(
      (matchIndex: number) => {
        const match = visibleMatches[matchIndex];
        const bd = backdropRef.current;
        const ta = textareaRef.current;
        if (!match || !bd || !ta) return;

        const markEl = bd.querySelector<HTMLElement>(`[data-spell-index="${matchIndex}"]`);
        let x = 24;
        let y = 24;
        if (markEl) {
          const rect = markEl.getBoundingClientRect();
          x = rect.left;
          y = rect.bottom + 6;
        } else {
          const taRect = ta.getBoundingClientRect();
          x = taRect.left + 24;
          y = taRect.top + 40;
        }

        setActiveOptionIdx(0);
        setMenuState({ match, matchIndex, x, y });
      },
      [visibleMatches]
    );

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          textareaRef.current?.focus();
        },
        openSuggestionsForIndex: (idx: number) => {
          openMenuForMatchIndex(idx);
        },
      }),
      [openMenuForMatchIndex]
    );

    // Hit-test exact misspelled word under mouse pointer using mirrored <mark> client rects
    const findMatchAtPoint = useCallback(
      (clientX: number, clientY: number): { match: SpellcheckMatch; index: number } | null => {
        const bd = backdropRef.current;
        if (!bd || visibleMatches.length === 0) return null;

        const marks = bd.querySelectorAll<HTMLElement>("[data-spell-index]");
        for (let i = 0; i < marks.length; i++) {
          const mark = marks[i];
          const rects = mark.getClientRects();
          for (let r = 0; r < rects.length; r++) {
            const rect = rects[r];
            if (
              clientX >= rect.left - 3 &&
              clientX <= rect.right + 3 &&
              clientY >= rect.top - 2 &&
              clientY <= rect.bottom + 5
            ) {
              const idx = Number(mark.dataset.spellIndex);
              if (Number.isInteger(idx) && visibleMatches[idx]) {
                return { match: visibleMatches[idx], index: idx };
              }
            }
          }
        }
        return null;
      },
      [visibleMatches]
    );

    const findMatchAtCaret = useCallback((): { match: SpellcheckMatch; index: number } | null => {
      const ta = textareaRef.current;
      if (!ta || visibleMatches.length === 0) return null;
      const pos = ta.selectionStart;
      for (let i = 0; i < visibleMatches.length; i++) {
        const m = visibleMatches[i];
        if (pos >= m.start && pos <= m.end) {
          return { match: m, index: i };
        }
      }
      return null;
    }, [visibleMatches]);

    const handleContextMenu = useCallback(
      (e: React.MouseEvent<HTMLTextAreaElement>) => {
        if (!enabled || visibleMatches.length === 0) {
          setMenuState(null);
          return;
        }

        const hit = findMatchAtPoint(e.clientX, e.clientY) ?? findMatchAtCaret();
        if (!hit) {
          setMenuState(null);
          return;
        }

        e.preventDefault();
        setActiveOptionIdx(0);
        setMenuState({
          match: hit.match,
          matchIndex: hit.index,
          x: e.clientX,
          y: e.clientY + 6,
        });
      },
      [enabled, findMatchAtCaret, findMatchAtPoint, visibleMatches.length]
    );

    const applyCorrection = useCallback(
      (match: SpellcheckMatch, replacement: string) => {
        setMenuState(null);
        const nextCaret = onApplySuggestion(match, replacement);
        requestAnimationFrame(() => {
          const ta = textareaRef.current;
          if (!ta) return;
          ta.focus();
          ta.setSelectionRange(nextCaret, nextCaret);
          syncScroll();
        });
      },
      [onApplySuggestion, syncScroll]
    );

    // Dismiss on outside click, scroll, resize, or keyboard navigation inside menu
    useEffect(() => {
      if (!menuState) return;

      const onPointerDown = (ev: MouseEvent) => {
        if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
          setMenuState(null);
        }
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        const count = menuState.match.suggestions.length;
        if (ev.key === "Escape") {
          ev.preventDefault();
          setMenuState(null);
          textareaRef.current?.focus();
          return;
        }
        if (count > 0) {
          if (ev.key === "ArrowDown") {
            ev.preventDefault();
            setActiveOptionIdx((prev) => (prev + 1) % count);
          } else if (ev.key === "ArrowUp") {
            ev.preventDefault();
            setActiveOptionIdx((prev) => (prev - 1 + count) % count);
          } else if (ev.key === "Enter") {
            ev.preventDefault();
            const chosen = menuState.match.suggestions[activeOptionIdx] ?? menuState.match.suggestions[0];
            if (chosen) applyCorrection(menuState.match, chosen);
          }
        }
      };

      const onWindowBlur = () => setMenuState(null);

      window.addEventListener("mousedown", onPointerDown, true);
      window.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("blur", onWindowBlur);
      return () => {
        window.removeEventListener("mousedown", onPointerDown, true);
        window.removeEventListener("keydown", onKeyDown, true);
        window.removeEventListener("blur", onWindowBlur);
      };
    }, [activeOptionIdx, applyCorrection, menuState]);

    const menuPosition = useMemo(() => {
      if (!menuState || typeof window === "undefined") return { left: 0, top: 0 };
      const estimatedHeight = Math.min(
        340,
        128 + Math.max(1, menuState.match.suggestions.length) * 32
      );
      return clampContextMenuPosition(
        menuState.x,
        menuState.y,
        244,
        estimatedHeight,
        window.innerWidth,
        window.innerHeight
      );
    }, [menuState]);

    const handleCopyWord = useCallback(() => {
      if (!menuState) return;
      const word = menuState.match.word;
      setMenuState(null);
      if (onCopySelection) {
        onCopySelection(word);
      } else if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(word).catch(() => {});
      }
      textareaRef.current?.focus();
    }, [menuState, onCopySelection]);

    const handleCutWord = useCallback(() => {
      if (!menuState) return;
      const { match } = menuState;
      setMenuState(null);
      if (onCopySelection) {
        onCopySelection(match.word);
      } else if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(match.word).catch(() => {});
      }
      const next = value.slice(0, match.start) + value.slice(match.end);
      onChange(next);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(match.start, match.start);
      });
    }, [menuState, onChange, onCopySelection, value]);

    return (
      <div className={`relative flex min-h-0 flex-1 flex-col overflow-hidden ${className}`}>
        {/* Synchronized Mirror Backdrop for live wavy red underlines */}
        <div
          ref={backdropRef}
          dir={dir}
          aria-hidden="true"
          data-testid="spellcheck-backdrop"
          className={`hibi-scroll pointer-events-none absolute inset-0 z-0 select-none overflow-y-auto overflow-x-hidden text-transparent ${SHARED_TEXT_METRICS_CLASS}`}
        >
          {segments.map((seg, idx) =>
            seg.match ? (
              <mark
                key={`${seg.match.start}-${seg.match.end}-${idx}`}
                data-testid="spell-error-mark"
                data-spell-index={seg.matchIndex}
                data-spell-word={seg.match.word}
                className={`hibi-spell-wave ${
                  menuState && menuState.matchIndex === seg.matchIndex
                    ? "hibi-spell-wave-active"
                    : ""
                }`}
              >
                {seg.text}
              </mark>
            ) : (
              <React.Fragment key={idx}>{seg.text}</React.Fragment>
            )
          )}
          {/* Preserve trailing newline height to match textarea scroll height */}
          {value.endsWith("\n") ? "\u200b" : null}
        </div>

        {/* Native Textarea sitting cleanly above the mirror */}
        <textarea
          ref={textareaRef}
          id={id}
          dir={dir}
          value={value}
          spellCheck={!enabled}
          onScroll={syncScroll}
          onContextMenu={handleContextMenu}
          onPaste={onPaste}
          onChange={(e) => {
            if (menuState) setMenuState(null);
            onChange(e.target.value);
          }}
          placeholder={placeholder}
          className={`hibi-scroll relative z-10 min-h-0 flex-1 resize-none bg-transparent text-[var(--hibi-text)] caret-[var(--hibi-accent-text)] placeholder:text-[var(--hibi-text-muted)] outline-none ${SHARED_TEXT_METRICS_CLASS}`}
        />

        {/* Right-Click Spellcheck Context Menu */}
        {menuState && typeof document !== "undefined"
          ? createPortal(
              <div
                ref={menuRef}
                role="menu"
                aria-label={translateNow("ui_translate.sugestoes_ortograficas_para", { word: menuState.match.word })}
                data-testid="spellcheck-context-menu"
                style={{
                  left: `${menuPosition.left}px`,
                  top: `${menuPosition.top}px`,
                }}
                className="fixed z-[120] w-[244px] overflow-hidden rounded-xl border border-[var(--hibi-border-strong)] bg-[var(--hibi-elevated)] py-1.5 text-[var(--hibi-text)] shadow-[0_14px_34px_rgba(0,0,0,0.42)]"
              >
                {/* Header */}
                <div className="flex items-center justify-between gap-2 border-b border-[var(--hibi-border)] px-3 pb-1.5 pt-0.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <SpellCheck2 className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-danger)]" />
                    <span className="truncate text-xs font-semibold text-[var(--hibi-text)]">
                      {menuState.match.word}
                    </span>
                  </div>
                  <span className="shrink-0 text-[10px] text-[var(--hibi-text-muted)]">
                    {languageLabel}
                  </span>
                </div>

                {/* Ranked Suggestions */}
                <div className="py-1">
                  {menuState.match.suggestions.length > 0 ? (
                    menuState.match.suggestions.map((suggestion, idx) => {
                      const highlighted = idx === activeOptionIdx;
                      return (
                        <button
                          key={suggestion}
                          type="button"
                          role="menuitem"
                          data-testid={`spell-suggestion-${idx}`}
                          onMouseEnter={() => setActiveOptionIdx(idx)}
                          onClick={() => applyCorrection(menuState.match, suggestion)}
                          className={`flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-start text-xs transition-colors ${
                            highlighted
                              ? "bg-[var(--hibi-accent-pill-bg)] font-semibold text-[var(--hibi-text)]"
                              : "font-medium text-[var(--hibi-text)] hover:bg-[var(--hibi-surface)]"
                          }`}
                        >
                          <span className="truncate">{suggestion}</span>
                          {idx === 0 ? (
                            <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-accent-text)]" />
                          ) : null}
                        </button>
                      );
                    })
                  ) : (
                    <div className="px-3 py-1.5 text-[11px] text-[var(--hibi-text-muted)]">
                      {translateNow("ui_translate.sem_sugestoes_disponiveis")} </div>
                  )}
                </div>

                {/* Dictionary & Session Ignore Actions */}
                <div className="border-t border-[var(--hibi-border)] py-1">
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="spell-add-dictionary"
                    onClick={() => {
                      const word = menuState.match.word;
                      setMenuState(null);
                      onAddToDictionary(word);
                      textareaRef.current?.focus();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-start text-xs text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-surface)]"
                  >
                    <BookPlus className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-text-muted)]" />
                    <span>{translateNow("ui_translate.adicionar_ao_dicionario")}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="spell-ignore-word"
                    onClick={() => {
                      const word = menuState.match.word;
                      setMenuState(null);
                      onIgnoreWord(word);
                      textareaRef.current?.focus();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-start text-xs text-[var(--hibi-text)] transition-colors hover:bg-[var(--hibi-surface)]"
                  >
                    <EyeOff className="h-3.5 w-3.5 shrink-0 text-[var(--hibi-text-muted)]" />
                    <span>{translateNow("ui_translate.ignorar_nesta_sessao")}</span>
                  </button>
                </div>

                {/* Edit Actions + Quiet Engine Attribution */}
                <div className="border-t border-[var(--hibi-border)] pt-1">
                  <div className="flex items-center gap-1 px-2 pb-1">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleCopyWord}
                      className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)]"
                    >
                      <Copy className="h-3 w-3" />
                      <span>{translateNow("translate.copy")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleCutWord}
                      className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-surface)] hover:text-[var(--hibi-text)]"
                    >
                      <Scissors className="h-3 w-3" />
                      <span>{translateNow("ui_translate.recortar")}</span>
                    </button>
                  </div>
                  <div className="px-3 pt-0.5 text-[10px] text-[var(--hibi-text-muted)] opacity-80">
                    {engineLabel}
                  </div>
                </div>
              </div>,
              document.body
            )
          : null}
      </div>
    );
  }
);
