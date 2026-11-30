import { FolderOpen, History, Trash2 } from "lucide-react";
import type { FlashHistoryEntry } from "@/api/flash";
import { revealPath } from "@/api/shell";
import { desktop } from "@/api/transport";
import { t } from "@/i18n";
import { compactPath } from "@/selftest/flash-i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { flashEngineLabel } from "./firmware-summary-card";

export function FlashHistoryPanel({
  entries,
  onUsePath,
  onClear,
  busy,
}: {
  entries: FlashHistoryEntry[];
  onUsePath: (path: string) => void;
  onClear: () => void;
  busy: boolean;
}) {
  if (entries.length === 0) {
    return (
      <div className="rounded-md border p-3 text-xs text-muted-foreground">
        {t("directFlash.historyEmpty")}
      </div>
    );
  }

  return (
    <div className="grid gap-2 rounded-md border p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium text-sm">
          <History aria-hidden="true" size={14} />
          {t("directFlash.historyTitle")}
        </span>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClear}>
          <Trash2 aria-hidden="true" size={13} />
          {t("directFlash.historyClear")}
        </Button>
      </div>
      <div className="grid max-h-48 gap-1.5 overflow-auto">
        {entries.map((entry) => (
          <div
            key={entry.id}
            className="grid gap-1 rounded border bg-muted/20 p-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge
                  variant={
                    entry.status === "passed" ? "default" : "destructive"
                  }
                >
                  {t(
                    entry.status === "passed"
                      ? "directFlash.historyPassed"
                      : "directFlash.historyFailed",
                  )}
                </Badge>
                <Badge variant="outline">
                  {flashEngineLabel(entry.engine)}
                </Badge>
                <span
                  className="min-w-0 max-w-full truncate font-mono"
                  title={entry.resolvedFile}
                >
                  {compactPath(entry.resolvedFile, 48)}
                </span>
              </div>
              <span className="text-muted-foreground">
                {entry.timestamp.replace("T", " ").slice(0, 19)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 flex-1 break-words text-muted-foreground">
                {entry.targetLabel}
                {entry.error ? ` · ${entry.error}` : ""}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  disabled={busy}
                  onClick={() => onUsePath(entry.inputPath)}
                >
                  {t("directFlash.historyUsePath")}
                </Button>
                {entry.logPath && desktop() && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    disabled={busy}
                    onClick={() => void revealPath(entry.logPath!)}
                  >
                    <FolderOpen aria-hidden="true" size={12} />
                    {t("settings.reveal")}
                  </Button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
