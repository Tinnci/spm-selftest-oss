import * as React from "react";
import { Progress as ProgressPrimitive } from "@base-ui/react/progress";
import { cn } from "cn";

function Progress({
  className,
  value,
  ...props
}: ProgressPrimitive.Root.Props) {
  const isIndeterminate = value === null || value === undefined;
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value ?? null}
      className={cn("flex w-full flex-col gap-1", className)}
      {...props}
    >
      <ProgressPrimitive.Track
        data-slot="progress-track"
        className="relative h-1.5 w-full overflow-hidden rounded-full bg-border"
      >
        <ProgressPrimitive.Indicator
          data-slot="progress-indicator"
          data-indeterminate={isIndeterminate ? "true" : undefined}
          className="h-full rounded-full bg-primary transition-[width] duration-500"
        />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  );
}

export { Progress };
