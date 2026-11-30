import { RefreshCw } from "lucide-react";
import type {
  BatchTargetOutcome,
  ModeTransition,
  TargetCompatibility,
  TargetDiscovery,
} from "@/api/flash";
import { t } from "@/i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

function compatVariant(
  compat: TargetCompatibility,
): "default" | "secondary" | "outline" | "destructive" {
  switch (compat) {
    case "recommended":
      return "default";
    case "compatible":
      return "secondary";
    case "warning":
      return "outline";
    case "incompatible":
      return "destructive";
  }
}

function transitionKey(transition: ModeTransition): string {
  switch (transition) {
    case "already_ready":
      return "directFlash.modeReady";
    case "automatic":
      return "directFlash.modeAuto";
    case "manual_required":
      return "directFlash.modeManual";
  }
}

export function TargetSelector({
  discovery,
  selectedTargetId,
  onSelectTargetId,
  batchMode,
  onBatchModeChange,
  batchIds,
  onToggleBatchId,
  continueOnError,
  onContinueOnErrorChange,
  batchOutcomes,
  activeTargetId,
  manualPort,
  onManualPortChange,
  reset,
  onResetChange,
  waitAdb,
  onWaitAdbChange,
  autoCapture,
  onAutoCaptureChange,
  onRefresh,
  busy,
}: {
  discovery: TargetDiscovery | null;
  selectedTargetId: string;
  onSelectTargetId: (id: string) => void;
  batchMode: boolean;
  onBatchModeChange: (value: boolean) => void;
  batchIds: string[];
  onToggleBatchId: (id: string) => void;
  continueOnError: boolean;
  onContinueOnErrorChange: (value: boolean) => void;
  batchOutcomes: BatchTargetOutcome[];
  activeTargetId: string | null;
  manualPort: string;
  onManualPortChange: (value: string) => void;
  reset: boolean;
  onResetChange: (value: boolean) => void;
  waitAdb: boolean;
  onWaitAdbChange: (value: boolean) => void;
  autoCapture: boolean;
  onAutoCaptureChange: (value: boolean) => void;
  onRefresh: () => void;
  busy: boolean;
}) {
  const targets = discovery?.targets ?? [];

  return (
    <div className="grid gap-2.5 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{t("directFlash.targetLabel")}</span>
        <div className="flex flex-wrap items-center gap-2">
          {targets.length >= 2 && (
            <label className="flex items-center gap-1.5 text-xs">
              <Checkbox
                checked={batchMode}
                disabled={busy}
                onCheckedChange={(checked) =>
                  onBatchModeChange(checked === true)
                }
              />
              <span>{t("directFlash.batchMode")}</span>
            </label>
          )}
          {!batchMode && (
            <Input
              className="h-8 w-28 text-xs"
              inputMode="numeric"
              aria-label={t("directFlash.manualPort")}
              placeholder={t("directFlash.manualPort")}
              value={manualPort}
              disabled={busy}
              onChange={(event) => onManualPortChange(event.target.value)}
            />
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            aria-label={t("directFlash.refreshTargets")}
            title={t("directFlash.refreshTargets")}
            onClick={onRefresh}
          >
            <RefreshCw aria-hidden="true" size={14} />
          </Button>
        </div>
      </div>

      {discovery?.defaultModeGuidance && (
        <p className="rounded bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
          {discovery.defaultModeGuidance}
        </p>
      )}

      {discovery?.multipleMatches && !batchMode && (
        <p className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs">
          {t("directFlash.multipleDevicesWarning")}
        </p>
      )}

      <div
        className="grid max-h-56 gap-2 overflow-auto"
        role={batchMode ? "group" : "radiogroup"}
        aria-label={t("directFlash.targetLabel")}
      >
        {targets.map((item) => {
          const selected = batchMode
            ? batchIds.includes(item.id)
            : selectedTargetId === item.id;
          const outcome = batchOutcomes.find(
            (entry) => entry.targetId === item.id,
          );
          const isRunning = activeTargetId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role={batchMode ? "checkbox" : "radio"}
              aria-checked={selected}
              disabled={busy}
              onClick={() =>
                batchMode ? onToggleBatchId(item.id) : onSelectTargetId(item.id)
              }
              className={`grid gap-1 rounded-md border p-2.5 text-left transition-colors ${
                selected
                  ? "border-primary bg-primary/5"
                  : "border-border hover:bg-muted/40"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-medium">{item.label}</span>
                <div className="flex flex-wrap items-center gap-1">
                  {isRunning && (
                    <Badge variant="secondary">
                      {t("directFlash.batchRunning")}
                    </Badge>
                  )}
                  {outcome && (
                    <Badge
                      variant={
                        outcome.status === "passed" ? "default" : "destructive"
                      }
                    >
                      {t(
                        outcome.status === "passed"
                          ? "directFlash.historyPassed"
                          : "directFlash.historyFailed",
                      )}
                    </Badge>
                  )}
                  <Badge variant={compatVariant(item.compatibility)}>
                    {t(`directFlash.compat.${item.compatibility}`)}
                  </Badge>
                  <Badge variant="outline">
                    {t(transitionKey(item.modePlan.transition))}
                  </Badge>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                {item.modePlan.instruction}
                {item.modePlan.commandHint ? (
                  <>
                    {" "}
                    <code className="rounded bg-muted px-1 py-0.5 font-mono">
                      {item.modePlan.commandHint}
                    </code>
                  </>
                ) : null}
              </p>
              {item.reasons.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {item.reasons.join(" · ")}
                </p>
              )}
              {outcome?.error && (
                <p className="text-xs text-destructive">{outcome.error}</p>
              )}
            </button>
          );
        })}

        {!batchMode && (
          <button
            type="button"
            role="radio"
            aria-checked={selectedTargetId === "auto"}
            disabled={busy}
            onClick={() => onSelectTargetId("auto")}
            className={`grid gap-0.5 rounded-md border p-2 text-left text-xs transition-colors ${
              selectedTargetId === "auto"
                ? "border-primary bg-primary/5"
                : "border-border hover:bg-muted/40"
            }`}
          >
            <span className="font-medium">{t("directFlash.targetAuto")}</span>
            <span className="text-muted-foreground">
              {t("directFlash.targetAutoHint")}
            </span>
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-4 pt-1">
        <label className="flex items-center gap-2">
          <Checkbox
            checked={reset}
            disabled={busy}
            onCheckedChange={(checked) => onResetChange(checked === true)}
          />
          <span>{t("directFlash.resetAfter")}</span>
        </label>
        <label className="flex items-center gap-2">
          <Checkbox
            checked={waitAdb}
            disabled={busy || !reset}
            onCheckedChange={(checked) => onWaitAdbChange(checked === true)}
          />
          <span>{t("directFlash.waitAdb")}</span>
        </label>
        {!batchMode && (
          <label className="flex items-center gap-2">
            <Checkbox
              checked={autoCapture}
              disabled={busy || !reset || !waitAdb}
              onCheckedChange={(checked) =>
                onAutoCaptureChange(checked === true)
              }
            />
            <span>{t("directFlash.autoCapture")}</span>
          </label>
        )}
        {batchMode && (
          <label className="flex items-center gap-2">
            <Checkbox
              checked={continueOnError}
              disabled={busy}
              onCheckedChange={(checked) =>
                onContinueOnErrorChange(checked === true)
              }
            />
            <span>{t("directFlash.continueOnError")}</span>
          </label>
        )}
      </div>
    </div>
  );
}
