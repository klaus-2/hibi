import React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 font-medium select-none rounded-[var(--hibi-radius-ctrl)] transition-colors duration-100 disabled:opacity-45 disabled:pointer-events-none cursor-pointer",
  {
    variants: {
      variant: {
        primary: "hibi-btn-primary",
        secondary:
          "bg-[var(--hibi-elevated)] text-[var(--hibi-text)] border border-[var(--hibi-border)] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] hover:border-[var(--hibi-border-strong)] hover:brightness-110",
        ghost:
          "bg-transparent text-[var(--hibi-text-muted)] border border-transparent hover:bg-[var(--hibi-elevated)] hover:text-[var(--hibi-text)]",
        accentSoft:
          "bg-[var(--hibi-accent-pill-bg)] text-[var(--hibi-text)] border border-[var(--hibi-accent-pill-border)] hover:brightness-110",
        danger:
          "bg-transparent text-[var(--hibi-danger)] border border-[var(--hibi-danger)]/35 hover:bg-[var(--hibi-danger)]/15",
      },
      size: {
        sm: "h-7 px-2.5 text-xs",
        md: "h-8 px-3 text-xs",
        lg: "h-9 px-4 text-sm",
        icon: "h-7 w-7 p-0",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "md",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = "button", ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
