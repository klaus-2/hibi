import React from "react";
import { Dialog as RadixDialog } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n/useI18n";

interface ModalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: React.ReactNode;
  className?: string;
}

export function ModalDialog({ open, onOpenChange, title, children, className }: ModalDialogProps) {
  const { t } = useI18n();
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[9500] bg-black/65" />
        <RadixDialog.Content
          aria-describedby={undefined}
          className={cn(
            "hibi-glass-elevated fixed left-1/2 top-1/2 z-[9510] w-[min(92vw,420px)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--hibi-border-strong)] p-5 outline-none",
            className
          )}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <RadixDialog.Title className="text-sm font-semibold text-[var(--hibi-text)]">
              {title}
            </RadixDialog.Title>
            <RadixDialog.Close
              aria-label={t("common.close")}
              className="rounded-full p-1 text-[var(--hibi-text-muted)] transition-colors hover:bg-[var(--hibi-accent-soft)] hover:text-[var(--hibi-text)]"
            >
              <X className="h-4 w-4" />
            </RadixDialog.Close>
          </div>
          {children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
