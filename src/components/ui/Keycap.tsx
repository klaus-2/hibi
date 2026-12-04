import React from "react";
import { cn } from "@/lib/utils";

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function Keycap({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <kbd dir="ltr" className={cn("hibi-keycap", className)}>
      {children}
    </kbd>
  );
}

/**
 * Splits a hotkey label like "Double Ctrl + Shift + Q" or "Ctrl + J" into
 * individual physical tactile keycaps while preserving readable separator spacing.
 */
export function KeycapCombo({
  combo,
  compact = false,
  className,
}: {
  combo: string;
  compact?: boolean;
  className?: string;
}) {
  const parts = combo
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) return null;

  return (
    <span dir="ltr" className={cn("inline-flex flex-wrap items-center gap-1", className)}>
      {parts.map((part, idx) => (
        <React.Fragment key={`${part}-${idx}`}>
          {idx > 0 ? (
            <span className="select-none text-[10px] font-medium text-[var(--hibi-text-muted)] opacity-60">
              {" + "}
            </span>
          ) : null}
          <Keycap className={compact ? "px-1 py-0.5 text-[10px]" : undefined}>
            {part}
          </Keycap>
        </React.Fragment>
      ))}
    </span>
  );
}
