import React from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { useI18n } from "@/lib/i18n/useI18n";
import { resolveLogicalSide } from "@/lib/i18n/rtlEngine";

export function HibiTooltipProvider({ children }: { children: React.ReactNode }) {
  return (
    <BaseTooltip.Provider delay={220} timeout={350}>
      {children}
    </BaseTooltip.Provider>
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
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={physicalSide} sideOffset={6} className="z-[9995]">
          <BaseTooltip.Popup className="hibi-glass-elevated px-2.5 py-1 text-[11px] font-medium text-[var(--hibi-text)]">
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
