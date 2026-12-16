import * as React from "react";
import { Progress as ProgressPrimitive } from "@base-ui/react/progress";
import { cn } from "cn";

type ProgressTone = "default" | "success" | "danger" | "warning" | "muted";
type ProgressSize = "xs" | "sm" | "md";

const TRACK_SIZE_CLASS: Record<ProgressSize, string> = {
  xs: "h-1 bg-muted/80",
  sm: "h-1.5 bg-border",
  md: "h-2.5 bg-muted/90 ring-1 ring-inset ring-border/60",
};

const INDICATOR_TONE_CLASS: Record<ProgressTone, string> = {
  default: "bg-primary",
  success: "bg-emerald-600 dark:bg-emerald-500",
  danger: "bg-destructive",
  warning: "bg-amber-500 dark:bg-amber-400",
  muted: "bg-muted-foreground/60",
};

type ProgressProps = ProgressPrimitive.Root.Props & {
  tone?: ProgressTone;
  size?: ProgressSize;
  noBackwardTransition?: boolean;
};

function Progress({
  className,
  value,
  tone = "default",
  size = "sm",
  noBackwardTransition = false,
  ...props
}: ProgressProps) {
  const isIndeterminate = value === null || value === undefined;
  const prevValueRef = React.useRef<number | null>(
    isIndeterminate ? null : value,
  );
  const isBackward =
    noBackwardTransition &&
    !isIndeterminate &&
    prevValueRef.current !== null &&
    value < prevValueRef.current;

  React.useEffect(() => {
    prevValueRef.current = isIndeterminate ? null : value;
  }, [isIndeterminate, value]);

  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value ?? null}
      className={cn("flex w-full flex-col gap-1", className)}
      {...props}
    >
      <ProgressPrimitive.Track
        data-slot="progress-track"
        className={cn(
          "relative w-full overflow-hidden rounded-full",
          TRACK_SIZE_CLASS[size],
        )}
      >
        <ProgressPrimitive.Indicator
          data-slot="progress-indicator"
          data-indeterminate={isIndeterminate ? "true" : undefined}
          className={cn(
            "h-full rounded-full",
            INDICATOR_TONE_CLASS[tone],
            isBackward
              ? "transition-none"
              : "transition-[width] duration-300 ease-out",
          )}
        />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  );
}

export { Progress };
