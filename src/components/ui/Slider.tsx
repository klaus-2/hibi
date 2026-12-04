import { Slider as RadixSlider } from "radix-ui";
import { cn } from "@/lib/utils";

interface SliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onValueChange: (val: number) => void;
  trackBackground?: string;
  hideRange?: boolean;
  className?: string;
  "aria-label"?: string;
}

export function Slider({
  value,
  min,
  max,
  step = 1,
  onValueChange,
  trackBackground,
  hideRange = false,
  className,
  ...props
}: SliderProps) {
  return (
    <RadixSlider.Root
      value={[value]}
      min={min}
      max={max}
      step={step}
      onValueChange={(arr) => onValueChange(arr[0] ?? min)}
      aria-label={props["aria-label"]}
      className={cn("relative flex h-5 w-full touch-none select-none items-center", className)}
    >
      <RadixSlider.Track
        className="relative h-2 w-full grow overflow-hidden rounded-full border border-[var(--hibi-border)] bg-[var(--hibi-input-bg)]"
        style={trackBackground ? { background: trackBackground } : undefined}
      >
        {!hideRange ? (
          <RadixSlider.Range className="absolute h-full bg-[var(--hibi-accent)]" />
        ) : null}
      </RadixSlider.Track>
      <RadixSlider.Thumb className="block h-4 w-4 rounded-full border-2 border-white bg-[var(--hibi-accent)] shadow-md transition-transform duration-100 hover:scale-110 focus-visible:outline-none" />
    </RadixSlider.Root>
  );
}
