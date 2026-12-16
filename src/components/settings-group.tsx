import { useEffect, useRef, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export function SettingsGroup({
  title,
  defaultOpen,
  focusOnOpen,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  focusOnOpen?: boolean;
  children: ReactNode;
}) {
  const group = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!focusOnOpen) return;
    const frame = requestAnimationFrame(() => {
      const node = group.current;
      if (!node) return;
      node.open = true;
      node.querySelector("summary")?.focus({ preventScroll: true });
      node.scrollIntoView?.({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusOnOpen]);
  return (
    <details ref={group} className="settings-group" open={defaultOpen}>
      <summary>
        <span>{title}</span>
        <ChevronDown className="settings-group-chevron" aria-hidden="true" />
      </summary>
      <div className="settings-group-body">{children}</div>
    </details>
  );
}
