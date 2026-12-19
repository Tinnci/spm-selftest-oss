import { useEffect, useState } from "react";
import { FileText, History, Trash2 } from "lucide-react";
import type { FlashHistoryEntry, FlashOutcomeKind } from "@/api/flash";
import { revealPath, runShellAction } from "@/api/shell";
import { desktop } from "@/api/transport";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { formatIsoTimestamp } from "@/selftest/date";
import { vendorAdvice } from "@/selftest/flash-i18n";
import { FlashFileDisplay, PathDisplay } from "./path-display";
import { firmwareOrigin } from "@/selftest/firmware-path";
import {
  classifyHistoryOutcome,
  stripLogPathSuffix,
} from "@/selftest/flash-outcome";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { flashEngineLabel } from "./firmware-summary-card";

const RECENT_HISTORY_LIMIT = 3;

function historyBadgeProps(outcome: FlashOutcomeKind): {
  variant: "default" | "secondary" | "destructive" | "outline";
  className?: string;
} {
  switch (outcome) {
    case "written_verified":
      return { variant: "default" };
    case "written_unverified":
    case "written_unauthorized":
      return { variant: "secondary" };
    case "port_not_detected":
    case "write_unknown":
      return {
        variant: "outline",
        className:
          "border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300",
      };
    case "cancelled":
      return { variant: "outline" };
    case "handshake_failed":
    case "failed":
      return { variant: "destructive" };
  }
}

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
  const [showAll, setShowAll] = useState(false);
  const toast = useToast();
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  if (entries.length === 0) {
    return (
      <div className="rounded-md border p-3 text-xs text-muted-foreground">
        {t("directFlash.historyEmpty")}
      </div>
    );
  }

  const visibleEntries = showAll
    ? entries
    : entries.slice(0, RECENT_HISTORY_LIMIT);

  return (
    <div className="grid gap-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium text-sm">
          <History aria-hidden="true" size={14} />
          {t("directFlash.historyTitle")}
        </span>
        <div className="flex items-center gap-1">
          {entries.length > RECENT_HISTORY_LIMIT && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowAll((current) => !current)}
            >
              {showAll
                ? t("directFlash.historyShowRecent", {
                    count: RECENT_HISTORY_LIMIT,
                  })
                : t("directFlash.historyShowAll", { count: entries.length })}
            </Button>
          )}
          {confirmClear ? (
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => {
                setConfirmClear(false);
                onClear();
              }}
            >
              {t("directFlash.historyConfirmClear", {
                defaultValue: "Confirm clear?",
              })}
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 aria-hidden="true" size={13} />
              {t("directFlash.historyClear")}
            </Button>
          )}
        </div>
      </div>
      <div className="divide-y overflow-hidden rounded-md border">
        {visibleEntries.map((entry) => {
          const outcome = classifyHistoryOutcome(entry);
          const badgeProps = historyBadgeProps(outcome);
          const advice = vendorAdvice(entry.error ?? "");
          const cleanError = entry.error
            ? stripLogPathSuffix(entry.error)
            : null;
          return (
            <div
              key={entry.id}
              className="grid gap-1 px-3 py-2 hover:bg-muted/30"
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  <Badge
                    variant={badgeProps.variant}
                    className={badgeProps.className}
                  >
                    {t(`directFlash.historyBadge.${outcome}`)}
                  </Badge>
                  <Badge variant="outline">
                    {flashEngineLabel(entry.engine)}
                  </Badge>
                  <FlashFileDisplay
                    source={entry.inputPath}
                    file={entry.resolvedFile}
                  />
                </div>
                <span className="text-muted-foreground">
                  {formatIsoTimestamp(entry.timestamp)}
                </span>
              </div>
              <PathDisplay
                path={firmwareOrigin(entry.inputPath)}
                label={t("fwPath.source")}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 flex-1 break-words text-muted-foreground">
                  {entry.targetLabel}
                  {advice && (
                    <span className="block text-foreground">{advice}</span>
                  )}
                  {cleanError ? ` · ${cleanError}` : ""}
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
                      onClick={() =>
                        runShellAction(
                          "reveal-flash-log",
                          () => revealPath(entry.logPath!),
                          (msg) => toast.error(msg),
                        )
                      }
                    >
                      <FileText aria-hidden="true" size={12} />
                      {t("directFlash.openLog")}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
