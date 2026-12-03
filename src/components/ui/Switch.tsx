import { Switch as RadixSwitch } from "radix-ui";
import { cn } from "@/lib/utils";

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  "data-testid"?: string;
}

export function Switch({ checked, onCheckedChange, disabled, id, ...props }: SwitchProps) {
  return (
    <RadixSwitch.Root
      id={id}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={props["aria-label"]}
      data-testid={props["data-testid"]}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border p-0.5 transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-45",
        checked
          ? "border-transparent bg-[var(--hibi-accent)]"
          : "border-[var(--hibi-border-strong)] bg-[var(--hibi-input-bg)]"
      )}
    >
      <RadixSwitch.Thumb
        className={cn(
          "block h-3.5 w-3.5 rounded-full bg-white transition-transform duration-150",
          checked ? "translate-x-4 rtl:-translate-x-4" : "translate-x-0"
        )}
      />
    </RadixSwitch.Root>
  );
}
