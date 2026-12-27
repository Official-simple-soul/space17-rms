import { cva, type VariantProps } from "class-variance-authority";
import { LoaderCircle } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const variants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control text-sm font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        primary: "bg-ink text-canvas shadow-xs hover:bg-ink/85",
        brand: "bg-brand text-white shadow-xs hover:bg-brand-strong dark:hover:bg-brand/85",
        outline: "border border-line bg-paper shadow-xs hover:bg-ink/[0.04]",
        ghost: "hover:bg-ink/[0.05]",
        danger: "border border-brand/25 bg-paper text-brand hover:bg-brand-soft",
      },
      size: { sm: "h-8 px-3", md: "h-10 px-4", icon: "size-9" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

type StyleOptions = Pick<VariantProps<typeof variants>, "variant" | "size"> & {
  className?: string;
};

export function buttonStyles({ className, variant, size }: StyleOptions = {}) {
  return cn(variants({ variant, size }), className);
}

type Props = ComponentProps<"button"> & VariantProps<typeof variants> & { loading?: boolean };

export function Button({ className, variant, size, loading, disabled, children, ...props }: Props) {
  return (
    <button
      className={cn(variants({ variant, size }), className)}
      disabled={disabled || loading}
      {...props}
    >
      {loading && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}
