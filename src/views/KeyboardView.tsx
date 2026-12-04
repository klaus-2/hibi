import { useMemo, useState } from "react";
import { Delete, Keyboard as KeyboardIcon } from "lucide-react";
import { useHibiStore } from "@/store/useHibiStore";
import { emit, invoke } from "@/lib/tauri";
import { HibiCompanion } from "@/components/mascot/HibiCompanion";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/lib/i18n/useI18n";

export function KeyboardView({ onClose }: { onClose?: () => void }) {
  const { t } = useI18n();
  const boot = useHibiStore((s) => s.boot);
  const options = useHibiStore((s) => s.options);
  const [layoutLang, setLayoutLang] = useState<number>(options?.General?.LanguageKeyboard ?? 17);
  const [shiftOn, setShiftOn] = useState(false);
  const [capsOn, setCapsOn] = useState(false);
  const [altOn, setAltOn] = useState(false);
  const [typeInActiveWindow, setTypeInActiveWindow] = useState(false);

  const layoutOptions = useMemo(() => {
    const ids = Object.keys(boot?.keyboard_layouts ?? {}).map(Number).sort((a, b) => a - b);
    return ids.map((id) => ({
      value: String(id),
      label: boot?.languages.find((l) => l.id === id)?.name ?? t("keyboard.layout_fallback", { id }),
    }));
  }, [boot?.keyboard_layouts, boot?.languages, t]);

  const chars = useMemo(() => {
    const l =
      boot?.keyboard_layouts[String(layoutLang)] ?? boot?.keyboard_layouts["17"];
    if (!l) return [];
    if (altOn && l.alt) return Array.from(l.alt);
    if (shiftOn !== capsOn) return Array.from(l.shift);
    return Array.from(l.normal);
  }, [altOn, boot?.keyboard_layouts, capsOn, layoutLang, shiftOn]);

  const chAt = (i: number) => (i < chars.length ? chars[i] : "");

  const sendChar = (ch: string) => {
    if (!ch || "━│┈┅┆┃".includes(ch)) return;
    if (typeInActiveWindow) {
      void invoke("type_virtual_text", { text: ch });
    } else {
      void emit("hibi://virtual-key-char", { ch });
    }
    if (shiftOn) setShiftOn(false);
  };

  const renderKey = (
    keyId: string,
    label: string,
    onClick: () => void,
    flex = "flex-1",
    active = false
  ) => (
    <button
      key={keyId}
      type="button"
      onClick={onClick}
      className={`${flex} flex h-full min-h-[36px] min-w-[24px] cursor-pointer items-center justify-center rounded-[calc(var(--hibi-radius-ctrl)-2px)] border text-xs font-medium transition-colors duration-75 sm:text-sm lg:text-base ${
        active
          ? "border-[var(--hibi-accent)] bg-[var(--hibi-accent)] text-[var(--hibi-accent-fg)]"
          : "border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] text-[var(--hibi-text)] hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-accent-soft)]"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex h-full w-full flex-col gap-3 overflow-hidden p-3 sm:p-5 lg:p-6">
      <div className="hibi-glass flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="flex items-center gap-2.5">
          <HibiCompanion pose="idle" size={28} staticPose interactive={false} />
          <KeyboardIcon className="h-4 w-4 text-[var(--hibi-accent-text)]" />
          <Select
            aria-label={t("keyboard.layout_aria")}
            value={String(layoutLang)}
            onValueChange={(v) => setLayoutLang(Number(v))}
            options={layoutOptions}
            className="min-w-[180px]"
          />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--hibi-text-muted)]">
          <span>{t("keyboard.type_external")}</span>
          <Switch
            aria-label={t("keyboard.type_external")}
            checked={typeInActiveWindow}
            onCheckedChange={setTypeInActiveWindow}
          />
        </label>
      </div>

      <div
        data-keyboard-grid="true"
        className="hibi-glass flex min-h-0 flex-1 flex-col gap-1.5 p-2.5 select-none sm:gap-2 sm:p-4"
      >
        <div className="flex min-h-[36px] flex-1 gap-1.5">
          {Array.from({ length: 13 }, (_, i) => {
            const c = chAt(i);
            return renderKey(`r1-${i}`, c, () => sendChar(c));
          })}
          {renderKey(
            "bksp",
            "⌫",
            () => void emit("hibi://virtual-key-special", { key: "Backspace" }),
            "flex-[1.7]"
          )}
        </div>

        <div className="flex min-h-[36px] flex-1 gap-1.5">
          {renderKey("tab", "Tab", () => sendChar("\t"), "flex-[1.4]")}
          {[14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 37].map((idx) => {
            const c = chAt(idx);
            return renderKey(`r2-${idx}`, c, () => sendChar(c));
          })}
        </div>

        <div className="flex min-h-[36px] flex-1 gap-1.5">
          {renderKey("caps", "Caps", () => setCapsOn((v) => !v), "flex-[1.7]", capsOn)}
          {Array.from({ length: 11 }, (_, k) => {
            const idx = 26 + k;
            const c = chAt(idx);
            return renderKey(`r3-${idx}`, c, () => sendChar(c));
          })}
          {renderKey("enter", "Enter", () => sendChar("\n"), "flex-[1.9]")}
        </div>

        <div className="flex min-h-[36px] flex-1 gap-1.5">
          {renderKey("shl", "Shift", () => setShiftOn((v) => !v), "flex-[2]", shiftOn)}
          {Array.from({ length: 10 }, (_, k) => {
            const idx = 38 + k;
            const c = chAt(idx);
            return renderKey(`r4-${idx}`, c, () => sendChar(c));
          })}
          {renderKey("shr", "Shift", () => setShiftOn((v) => !v), "flex-[2.2]", shiftOn)}
        </div>

        <div className="flex min-h-[36px] flex-1 gap-1.5">
          {onClose ? renderKey("esc", "Esc", onClose, "flex-[1.3]") : null}
          {renderKey("altgr", "AltGr", () => setAltOn((v) => !v), "flex-[1.5]", altOn)}
          {renderKey("space", t("keyboard.space"), () => sendChar(" "), "flex-[6]")}
          {renderKey(
            "clear",
            t("keyboard.clear_key"),
            () => void emit("hibi://virtual-key-special", { key: "Backspace" }),
            "flex-[1.9]"
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 text-[11px] text-[var(--hibi-text-muted)]">
        <span className="flex items-center gap-1.5">
          <Delete className="h-3.5 w-3.5" />
          <span>
            {shiftOn
              ? t("keyboard.layer_shift")
              : capsOn
                ? t("keyboard.layer_caps")
                : altOn
                  ? t("keyboard.layer_altgr")
                  : t("keyboard.layer_default")}
          </span>
        </span>
        <span className="opacity-75">
          {t("keyboard.layout_label", {
            name:
              layoutOptions.find((l) => l.value === String(layoutLang))?.label ??
              String(layoutLang),
          })}
        </span>
      </div>
    </div>
  );
}
