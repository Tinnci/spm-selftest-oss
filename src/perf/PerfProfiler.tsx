import { Profiler, type ReactNode } from "react";
import { isPerfEnabled, onProfilerRender } from "./index";

export function PerfProfiler({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  if (!isPerfEnabled()) return children;
  return (
    <Profiler id={id} onRender={onProfilerRender}>
      {children}
    </Profiler>
  );
}
