import React from "react";
import { Tooltip as RadixTooltip } from "radix-ui";
import { useI18n } from "@/lib/i18n/useI18n";
import { resolveLogicalSide } from "@/lib/i18n/rtlEngine";

export function HibiTooltipProvider({ children }: { children: React.ReactNode }) {
  return (
    <RadixTooltip.Provider delayDuration={220} skipDelayDuration={350}>
      {children}
    </RadixTooltip.Provider>
  );
}

interface TooltipProps {
  content: string;
  children: React.ReactElement<Record<string, unknown>>;
  side?: "top" | "bottom" | "left" | "right" | "inline-start" | "inline-end";
}

export function Tooltip({ content, children, side = "bottom" }: TooltipProps) {
  const { dir } = useI18n();
  const physicalSide = resolveLogicalSide(side, dir);
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={physicalSide}
          sideOffset={6}
          collisionPadding={8}
          className="hibi-glass-elevated z-[9995] select-none px-2.5 py-1 text-[11px] font-medium text-[var(--hibi-text)]"
        >
          {content}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}
