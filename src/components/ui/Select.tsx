import { Select as RadixSelect } from "radix-ui";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n/useI18n";

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  onValueChange: (val: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  "aria-label"?: string;
  id?: string;
}

export function Select({
  value,
  onValueChange,
  options,
  placeholder,
  className,
  id,
  ...props
}: SelectProps) {
  const { t } = useI18n();
  const resolvedPlaceholder = placeholder ?? t("ui_misc.selecionar");
  return (
    <RadixSelect.Root value={value} onValueChange={onValueChange}>
      <RadixSelect.Trigger
        id={id}
        aria-label={props["aria-label"]}
        className={cn(
          "inline-flex h-8 min-w-0 items-center justify-between gap-1.5 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-surface)] px-2.5 text-xs font-medium text-[var(--hibi-text)] transition-[border-color,background-color] hover:border-[var(--hibi-border-strong)] hover:bg-[var(--hibi-elevated)] outline-none",
          className
        )}
      >
        <span className="min-w-0 truncate">
          <RadixSelect.Value placeholder={resolvedPlaceholder} />
        </span>
        <RadixSelect.Icon>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-65" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={4}
          className="hibi-glass-elevated z-[9990] max-h-64 min-w-[var(--radix-select-trigger-width)] overflow-hidden p-1 shadow-xl"
        >
          <RadixSelect.Viewport className="hibi-scroll max-h-60">
            {options.map((opt) => (
              <RadixSelect.Item
                key={opt.value}
                value={opt.value}
                className="relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-[calc(var(--hibi-radius-ctrl)-3px)] px-2.5 py-1.5 text-xs text-[var(--hibi-text)] outline-none data-[highlighted]:bg-[var(--hibi-accent-soft)]"
              >
                <RadixSelect.ItemText>{opt.label}</RadixSelect.ItemText>
                <RadixSelect.ItemIndicator>
                  <Check className="h-3.5 w-3.5 text-[var(--hibi-accent)]" />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
