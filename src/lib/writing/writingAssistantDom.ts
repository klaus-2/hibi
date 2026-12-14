import type { WritingAction } from "./writingAssistantEngine";

export interface CapturedInputTarget {
  kind: "input";
  element: HTMLInputElement | HTMLTextAreaElement;
  start: number;
  end: number;
  text: string;
}

export interface CapturedContentEditableTarget {
  kind: "contenteditable";
  element: HTMLElement;
  range: Range;
  text: string;
}

export interface CapturedSelectionTarget {
  kind: "selection";
  text: string;
}

export type ActiveSelectionTarget =
  | CapturedInputTarget
  | CapturedContentEditableTarget
  | CapturedSelectionTarget;

export interface WritingSamplePreset {
  id: "grammar" | "formal" | "technical" | "translate";
  defaultAction: WritingAction;
  text: string;
}

/**
 * Built-in sandbox presets (strictly ASCII/English & accent-free tokens so
 * users can experience live grammar fixing, tone rewriting, and translation
 * immediately inside the Writing Assistant without leaving the screen).
 */
export const WRITING_SAMPLE_PRESETS: readonly WritingSamplePreset[] = [
  {
    id: "grammar",
    defaultAction: "grammar",
    text: "i dont think teh release will work untill we seperate the the cache layer becuase it definately should of been tested",
  },
  {
    id: "formal",
    defaultAction: "formal",
    text: "hey team, gonna push the update asap! kinda busy right now, let me know if anything breaks pls!",
  },
  {
    id: "technical",
    defaultAction: "technical",
    text: "the app gets super slow and crashes right now when it saves a bunch of things, please check and fix this bug",
  },
  {
    id: "translate",
    defaultAction: "translate",
    text: "Please review the attached proposal before Friday so we can finalize the launch timeline together.",
  },
] as const;

/**
 * Captures the user's current text selection from an active `<textarea>`,
 * `<input>`, `contenteditable` node, or general DOM selection.
 */
export function captureActiveSelectionTarget(): ActiveSelectionTarget | null {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return null;
  }

  const active = document.activeElement;
  if (
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLInputElement &&
      typeof active.selectionStart === "number" &&
      typeof active.selectionEnd === "number")
  ) {
    const start = active.selectionStart ?? 0;
    const end = active.selectionEnd ?? 0;
    if (end > start) {
      const selected = active.value.slice(start, end);
      if (selected.trim()) {
        return {
          kind: "input",
          element: active,
          start,
          end,
          text: selected,
        };
      }
    }
  }

  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const selectedText = sel.toString();
    if (selectedText.trim()) {
      const range = sel.getRangeAt(0).cloneRange();
      const container = range.commonAncestorContainer;
      const hostEl =
        container instanceof HTMLElement ? container : container.parentElement;
      const editable = hostEl?.closest<HTMLElement>('[contenteditable="true"]');
      if (editable) {
        return {
          kind: "contenteditable",
          element: editable,
          range,
          text: selectedText,
        };
      }
      return {
        kind: "selection",
        text: selectedText,
      };
    }
  }

  return null;
}

/**
 * Sets value on an `<input>` or `<textarea>` through its native prototype setter
 * and dispatches a bubbling `input` event so React controlled fields sync cleanly.
 */
function setNativeInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string
): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor && typeof descriptor.set === "function") {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

export interface DomReplaceResult {
  replaced: boolean;
  undoHandle: (() => boolean) | null;
}

/**
 * Replaces the captured DOM selection in-place without touching the system
 * clipboard, returning a 1-click Undo closure that restores the exact original
 * text and selection bounds.
 */
export function applyInPlaceDomReplacement(
  target: ActiveSelectionTarget,
  replacement: string
): DomReplaceResult {
  if (target.kind === "input") {
    const { element, start, end, text: originalText } = target;
    if (!element.isConnected || element.disabled || element.readOnly) {
      return { replaced: false, undoHandle: null };
    }
    const currentVal = element.value;
    const before = currentVal.slice(0, start);
    const after = currentVal.slice(end);
    const nextValue = `${before}${replacement}${after}`;
    setNativeInputValue(element, nextValue);
    element.focus();
    const newEnd = start + replacement.length;
    element.setSelectionRange(start, newEnd);

    const undoHandle = (): boolean => {
      if (!element.isConnected) return false;
      const cur = element.value;
      const restored = `${cur.slice(0, start)}${originalText}${cur.slice(newEnd)}`;
      setNativeInputValue(element, restored);
      element.focus();
      element.setSelectionRange(start, start + originalText.length);
      return true;
    };

    return { replaced: true, undoHandle };
  }

  if (target.kind === "contenteditable") {
    const { element, range, text: originalText } = target;
    if (!element.isConnected) {
      return { replaced: false, undoHandle: null };
    }
    try {
      element.focus();
      const textNode = document.createTextNode(replacement);
      range.deleteContents();
      range.insertNode(textNode);
      const nextRange = document.createRange();
      nextRange.selectNodeContents(textNode);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }
      element.dispatchEvent(new Event("input", { bubbles: true }));

      const undoHandle = (): boolean => {
        if (!textNode.isConnected) return false;
        textNode.textContent = originalText;
        element.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      };
      return { replaced: true, undoHandle };
    } catch {
      return { replaced: false, undoHandle: null };
    }
  }

  return { replaced: false, undoHandle: null };
}
