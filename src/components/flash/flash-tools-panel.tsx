import { useCallback, useEffect, useState } from "react";
import { FolderOpen, RotateCcw, Search, Wrench } from "lucide-react";
import {
  configureFlashToolPath,
  getFlashToolsOverview,
  pickFlashPath,
  resetFlashTools,
  scanFlashTools,
  type FlashToolKind,
  type FlashToolsOverview,
} from "@/api/flash";
import { t } from "@/i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

function toolLabel(kind: FlashToolKind): string {
  return t(`flashTools.kind.${kind}`);
}

export function FlashToolsPanel({
  toolsRevision = 0,
  disabled = false,
  onChanged,
}: {
  toolsRevision?: number;
  disabled?: boolean;
  onChanged?: () => void;
}) {
  const [overview, setOverview] = useState<FlashToolsOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const load = useCallback(async () => {
    try {
      setOverview(await getFlashToolsOverview());
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, toolsRevision]);

  async function handleScan() {
    setBusy(true);
    setStatus("");
    try {
      const result = await scanFlashTools();
      setOverview(result.overview);
      setStatus(
        t("flashTools.scanDone", {
          count: result.found.length,
          saved: result.saved.length,
          method: result.method,
        }),
      );
      onChanged?.();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleBrowse(
    kind?: FlashToolKind,
    pickType: "tool" | "folder" = "tool",
  ) {
    const picked = await pickFlashPath(pickType);
    if (!picked) return;
    setBusy(true);
    setStatus("");
    try {
      const result = await configureFlashToolPath(picked, kind);
      setOverview(result.overview);
      setStatus(
        t("flashTools.configured", {
          tools: result.matched.map(toolLabel).join(", "),
        }),
      );
      onChanged?.();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleReset(kind?: FlashToolKind) {
    setBusy(true);
    setStatus("");
    try {
      setOverview(await resetFlashTools(kind));
      setStatus(t("flashTools.resetDone"));
      onChanged?.();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const effectiveBusy = disabled || busy;

  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium">
          <Wrench aria-hidden="true" size={14} />
          <span>{t("flashTools.title")}</span>
          {overview?.everythingAvailable && (
            <Badge variant="outline">{t("flashTools.everythingReady")}</Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            disabled={effectiveBusy}
            onClick={() => void handleScan()}
          >
            <Search aria-hidden="true" size={13} />
            {busy ? t("flashTools.scanning") : t("flashTools.scanPc")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={effectiveBusy}
            onClick={() => void handleBrowse(undefined, "folder")}
          >
            <FolderOpen aria-hidden="true" size={13} />
            {t("flashTools.browseFolder")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={effectiveBusy}
            onClick={() => void handleReset()}
          >
            <RotateCcw aria-hidden="true" size={13} />
            {t("flashTools.resetAll")}
          </Button>
        </div>
      </div>

      {overview && (
        <div className="grid gap-1.5">
          {overview.tools.map((item) => (
            <div
              key={item.kind}
              className="flex flex-wrap items-center justify-between gap-2 rounded border px-2.5 py-1.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="w-24 shrink-0 font-medium">
                  {toolLabel(item.kind)}
                </span>
                <Badge variant={item.valid ? "secondary" : "outline"}>
                  {t(`flashTools.source.${item.source}`)}
                </Badge>
                <span
                  className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
                  title={item.path ?? undefined}
                >
                  {item.path ?? "—"}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={effectiveBusy}
                  onClick={() => void handleBrowse(item.kind, "tool")}
                >
                  {t("flashTools.browseFile")}
                </Button>
                {item.source === "custom" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={effectiveBusy}
                    onClick={() => void handleReset(item.kind)}
                  >
                    {t("flashTools.resetOne")}
                  </Button>
                )}
              </div>
              {item.warning && (
                <p className="w-full text-xs text-amber-600 dark:text-amber-400">
                  {item.warning}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      <p className="rounded border border-dashed px-2.5 py-1.5 text-xs text-muted-foreground">
        {t("flashTools.dropHint")}
      </p>

      {status && (
        <p role="status" className="text-xs text-muted-foreground">
          {status}
        </p>
      )}
    </div>
  );
}
