import { useEffect, useRef, useState } from "react";
import { Copy, FolderOpen } from "lucide-react";
import { copyText, revealPath } from "@/api/shell";
import { desktop, formatErrorMessage } from "@/api/transport";
import { t } from "@/i18n";
import { compactPath } from "@/selftest/path";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";

export function PathDisplay({
  path,
  label,
  reveal = false,
  onReveal,
  summary = path,
}: {
  path: string;
  label?: string;
  reveal?: boolean;
  onReveal?: () => Promise<void>;
  summary?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(52);
  const text = useRef<HTMLButtonElement>(null);
  const toast = useToast();
  useEffect(() => {
    const node = text.current;
    const row = node?.parentElement;
    if (!node || !row || typeof ResizeObserver === "undefined") return;
    const siblings = Array.from(row.children).filter((child) => child !== node);
    const measure = () => {
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const available = siblings.reduce(
        (remaining, child) =>
          remaining - child.getBoundingClientRect().width - gap,
        row.clientWidth,
      );
      if (available <= 0) return;
      const context = document.createElement("canvas").getContext("2d");
      if (!context) return;
      const style = getComputedStyle(node);
      context.font = style.font || `${style.fontSize} ${style.fontFamily}`;
      let lo = 1;
      let hi = summary.length;
      while (lo < hi) {
        const mid = Math.ceil((hi + lo) / 2);
        if (
          context.measureText(compactPath(summary, mid)).width <=
          available * 0.94
        )
          lo = mid;
        else hi = mid - 1;
      }
      setWidth(lo);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    siblings.forEach((child) => observer.observe(child));
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [summary, label, reveal]);
  const fail = (err: unknown) => toast.error(formatErrorMessage(err));
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1 text-xs">
      {label && <span className="shrink-0 text-muted-foreground">{label}</span>}
      <Button
        variant="plain"
        size="plain"
        type="button"
        ref={text}
        title={path}
        aria-expanded={expanded}
        aria-label={t("fwPath.expand", { path })}
        onClick={() => setExpanded(!expanded)}
        className={`min-w-0 flex-initial cursor-pointer text-left font-mono hover:underline ${expanded ? "select-text break-all" : "truncate"}`}
      >
        {expanded ? path : compactPath(summary, width)}
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={t("fwPath.copy")}
        title={t("fwPath.copy")}
        onClick={() =>
          void copyText(path)
            .then(() => toast.success(t("fwPath.copied")))
            .catch(fail)
        }
      >
        <Copy aria-hidden="true" />
      </Button>
      {reveal && desktop() && (
        <Button
          size="icon-xs"
          variant="ghost"
          title={t("fwPath.locate")}
          aria-label={t("fwPath.locate")}
          onClick={() =>
            void (onReveal ? onReveal() : revealPath(path)).catch(fail)
          }
        >
          <FolderOpen aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

export function FlashFileDisplay({
  source,
  file,
  archive,
  labeled = false,
}: {
  source: string;
  file: string;
  archive?: boolean;
  labeled?: boolean;
}) {
  if (/^\d+ partition image\(s\)$/.test(file)) return <span>{file}</span>;
  const member = archive ?? /\.zip$/i.test(source);
  const sep = source.includes("\\") ? "\\" : "/";
  const path =
    member || !source || /^(?:[a-z]:|[\\/])/i.test(file)
      ? file
      : source.split(/[\\/]/).at(-1) === file
        ? source
        : source.replace(/[\\/]+$/, "") + sep + file.replace(/[\\/]/g, sep);
  return (
    <PathDisplay
      path={path}
      summary={file}
      label={
        member ? t("fwPath.member") : labeled ? t("fwPath.selected") : undefined
      }
    />
  );
}
