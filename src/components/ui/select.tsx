import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const nativeSelectVariants = cva(
  "outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      variant: {
        model: "cal-model-select",
        field:
          "h-9 w-full rounded-md border border-input bg-background px-2 text-sm",
        compact:
          "h-8 rounded-md border border-input bg-background px-2 text-xs",
      },
    },
    defaultVariants: {
      variant: "model",
    },
  },
);

const NativeSelect = React.forwardRef<
  HTMLSelectElement,
  React.ComponentProps<"select"> & VariantProps<typeof nativeSelectVariants>
>(({ className, variant = "model", ...props }, ref) => (
  <select
    ref={ref}
    data-slot="native-select"
    className={cn(nativeSelectVariants({ variant }), className)}
    {...props}
  />
));
NativeSelect.displayName = "NativeSelect";

export { NativeSelect, nativeSelectVariants };
