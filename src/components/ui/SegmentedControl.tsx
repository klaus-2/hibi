import { SegmentGroup } from "@ark-ui/react/segment-group";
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
    <SegmentGroup.Root
      value={value}
      onValueChange={(details) => {
        if (details.value) onValueChange(details.value as T);
      }}
      aria-label={props["aria-label"]}
      className={cn(
        "relative inline-flex items-center rounded-[var(--hibi-radius-ctrl)] border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)] p-0.5",
        className
      )}
    >
      <SegmentGroup.Indicator className="left-[var(--left)] top-[var(--top)] h-[var(--height)] w-[var(--width)] rounded-[calc(var(--hibi-radius-ctrl)-3px)] border border-[var(--hibi-accent-pill-border)] bg-[var(--hibi-accent-pill-bg)]" />
      {options.map((opt) => (
        <SegmentGroup.Item
          key={opt.value}
          value={opt.value}
          className="relative z-10 cursor-pointer select-none px-2.5 py-1 text-xs font-medium text-[var(--hibi-text-muted)] transition-colors hover:text-[var(--hibi-text)] data-[state=checked]:text-[var(--hibi-text)]"
        >
          <SegmentGroup.ItemText>{opt.label}</SegmentGroup.ItemText>
          <SegmentGroup.ItemControl />
          <SegmentGroup.ItemHiddenInput />
        </SegmentGroup.Item>
      ))}
    </SegmentGroup.Root>
  );
}
