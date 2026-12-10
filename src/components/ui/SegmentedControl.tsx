import { ToggleGroup as RadixToggleGroup } from "radix-ui";
import { cn } from "@/lib/utils";

export interface SegmentOption<T extends string = string> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string = string> {
  value: T;
  onValueChange: (val: T) => void;
  options: SegmentOption<T>[];
  className?: string;
  "aria-label"?: string;
}

export function SegmentedControl<T extends string = string>({
  value,
  onValueChange,
  options,
  className,
  ...props
}: SegmentedControlProps<T>) {
  return (
    <RadixToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(nextValue) => {
        if (nextValue) onValueChange(nextValue as T);
      }}
      aria-label={props["aria-label"]}
      className={cn(
        "relative inline-flex items-center gap-0.5 rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5",
        className
      )}
    >
      {options.map((opt) => (
        <RadixToggleGroup.Item
          key={opt.value}
          value={opt.value}
          className="relative z-10 cursor-pointer select-none rounded-[calc(var(--hibi-radius-ctrl)-3px)] border border-transparent px-2.5 py-1 text-xs font-medium text-[var(--hibi-text-muted)] transition-colors hover:text-[var(--hibi-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--hibi-accent)] data-[state=on]:border-[var(--hibi-accent-pill-border)] data-[state=on]:bg-[var(--hibi-accent-pill-bg)] data-[state=on]:text-[var(--hibi-text)]"
        >
          {opt.label}
        </RadixToggleGroup.Item>
      ))}
    </RadixToggleGroup.Root>
  );
}
