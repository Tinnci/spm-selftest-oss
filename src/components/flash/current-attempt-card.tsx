import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  FileText,
  Loader2,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Usb,
  XCircle,
  Zap,
} from "lucide-react";
import {
  abortActiveFlash,
  cancelFlashPrepare,
  type BatchTargetOutcome,
  type DirectFlashBatchResult,
  type DirectFlashResult,
  type FlashProgressEvent,
} from "@/api/flash";
import { vendorAdvice } from "@/selftest/flash-i18n";
import { PathDisplay } from "./path-display";
import { reportUiError, revealPath, runShellAction } from "@/api/shell";
import { desktop, formatErrorMessage } from "@/api/transport";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import {
  formatElapsedDuration,
  formatExitCode,
  formatTransferStats,
  localizeFlashText,
} from "@/selftest/flash-i18n";
import {
  classifyFlashAttempt,
  extractLogPathFromError,
  stripLogPathSuffix,
} from "@/selftest/flash-outcome";
import {
  buildFlashAnticipation,
  type FlashBatchLookahead,
  type FlashPipelineStep,
  type FlashRunPlan,
} from "@/selftest/flash-pipeline";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { AdbEnableGuide } from "@/components/adb-enable-guide";

function PipelineStepper({ steps }: { steps: FlashPipelineStep[] }) {
  if (steps.length === 0) return null;
  return (
    <ol className="flash-stepper" aria-label={t("directFlash.pipelineAria")}>
      {steps.map((step, idx) => (
        <li key={step.id} className="flash-stepper-item">
          <span
            className="flash-stepper-pill"
            data-state={step.state}
            aria-current={step.state === "active" ? "step" : undefined}
          >
            {step.state === "done" && <Check aria-hidden="true" size={11} />}
            {step.state === "error" && <XCircle aria-hidden="true" size={11} />}
            {step.state === "cancelled" && (
              <AlertTriangle aria-hidden="true" size={11} />
            )}
            <span>{step.label}</span>
          </span>
          {idx < steps.length - 1 && (
            <span
              className="flash-stepper-connector"
              data-done={step.state === "done" ? "true" : undefined}
              aria-hidden="true"
            />
          )}
        </li>
      ))}
    </ol>
  );
}

function BatchLookaheadStrip({
  lookahead,
}: {
  lookahead: FlashBatchLookahead;
}) {
  const passedCount = lookahead.items.filter(
    (item) => item.state === "passed",
  ).length;
  const failedCount = lookahead.items.filter(
    (item) => item.state === "failed",
  ).length;
  const skippedCount = lookahead.items.filter(
    (item) => item.state === "skipped",
  ).length;
  const pendingCount = lookahead.items.filter(
    (item) => item.state === "pending" || item.state === "active",
  ).length;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-1.5 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="font-medium text-foreground">
          {t("directFlash.batch.progress", {
            current: lookahead.currentIndex,
            total: lookahead.total,
          })}
        </span>
        <span className="text-muted-foreground">·</span>
        <span className="wrap-anywhere text-muted-foreground">
          {lookahead.nextLabel
            ? t("directFlash.batch.nextDevice", { target: lookahead.nextLabel })
            : t("directFlash.batch.lastDevice")}
        </span>
        {!lookahead.continueOnError && (
          <>
            <span className="text-muted-foreground">·</span>
            <span className="text-muted-foreground">
              {t("directFlash.batch.stopOnError")}
            </span>
          </>
        )}
      </div>
      <span className="sr-only">
        {t("directFlash.batch.summarySr", {
          passed: passedCount,
          failed: failedCount,
          skipped: skippedCount,
          pending: pendingCount,
          defaultValue:
            "{{passed}} passed, {{failed}} failed, {{skipped}} skipped, {{pending}} remaining",
        })}
      </span>
      <div className="flex shrink-0 items-center gap-1" aria-hidden="true">
        {lookahead.items.map((item) => (
          <span
            key={item.id}
            title={item.label}
            data-state={item.state}
            className={
              item.state === "passed"
                ? "size-2 rounded-full bg-emerald-600 dark:bg-emerald-400"
                : item.state === "failed"
                  ? "size-2 rounded-full bg-destructive"
                  : item.state === "active"
                    ? "size-2.5 rounded-full bg-primary"
                    : item.state === "skipped"
                      ? "size-2 rounded-full border border-dashed border-amber-500/70 bg-transparent"
                      : "size-2 rounded-full bg-border"
            }
          />
        ))}
      </div>
    </div>
  );
}

function OpenLogButton({ logPath }: { logPath: string | null }) {
  const toast = useToast();
  if (!logPath || !desktop()) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() =>
        runShellAction(
          "reveal-flash-log",
          () => revealPath(logPath),
          (msg) => toast.error(msg),
        )
      }
    >
      <FileText aria-hidden="true" size={14} />
      {t("directFlash.openLog")}
    </Button>
  );
}

function FailureActions({
  busy,
  canFlash,
  logPath,
  onRefreshTargets,
  onRetry,
}: {
  busy: boolean;
  canFlash: boolean;
  logPath: string | null;
  onRefreshTargets: () => void;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={onRefreshTargets}
      >
        <RefreshCw aria-hidden="true" size={14} />
        {t("directFlash.action.refreshPorts")}
      </Button>
      {canFlash && (
        <Button size="sm" onClick={onRetry}>
          <RotateCcw aria-hidden="true" size={14} />
          {t("directFlash.action.retry")}
        </Button>
      )}
      <OpenLogButton logPath={logPath} />
    </div>
  );
}

export type PostFlashPowerState =
  | { kind: "rebooting"; expectedSerial: string | null }
  | { kind: "powered_off" }
  | { kind: "online"; serial: string }
  | { kind: "unauthorized"; serial: string | null };

export function CurrentAttemptCard({
  flashing,
  busy,
  canFlash,
  stageEvent,
  runPlan = null,
  batchOutcomes = [],
  continueOnError = true,
  lastResult,
  lastBatchResult,
  lastError,
  status,
  logs,
  lastAttemptPort,
  lastAttemptTargetLabel,
  lastLogPath,
  capturedSerial,
  postFlashState = null,
  wipedUserdata = false,
  resolvedFile,
  onRefreshTargets,
  onRetry,
  onCaptureDevice,
}: {
  flashing: boolean;
  busy: boolean;
  canFlash: boolean;
  stageEvent: FlashProgressEvent | null;
  runPlan?: FlashRunPlan | null;
  batchOutcomes?: BatchTargetOutcome[];
  continueOnError?: boolean;
  lastResult: DirectFlashResult | null;
  lastBatchResult: DirectFlashBatchResult | null;
  lastError: string | null;
  status: string;
  logs: string[];
  lastAttemptPort: number | null;
  lastAttemptTargetLabel: string | null;
  lastLogPath: string | null;
  capturedSerial: string | null;
  postFlashState?: PostFlashPowerState | null;
  wipedUserdata?: boolean;
  resolvedFile: string;
  onRefreshTargets: () => void;
  onRetry: () => void;
  onCaptureDevice?: (serial: string, note?: string) => void;
}) {
  const toast = useToast();
  const [showAllLogs, setShowAllLogs] = useState(false);
  const [cancellingPrepare, setCancellingPrepare] = useState(false);
  const [confirmingAbort, setConfirmingAbort] = useState(false);
  const [abortingActive, setAbortingActive] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [lastKnownPercent, setLastKnownPercent] = useState<number | null>(null);
  const [stepTracker, setStepTracker] = useState<{
    targetKey: string;
    maxStep: number;
  }>({ targetKey: "", maxStep: 0 });

  useEffect(() => {
    setCancellingPrepare(false);
  }, [stageEvent?.stage, flashing]);

  useEffect(() => {
    if (!flashing || stageEvent?.substage !== "vendor_stalled") {
      setConfirmingAbort(false);
      setAbortingActive(false);
    }
  }, [flashing, stageEvent?.substage]);

  useEffect(() => {
    if (!flashing) return;
    setElapsedSeconds(0);
    setLastKnownPercent(null);
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [flashing]);

  useEffect(() => {
    if (
      flashing &&
      stageEvent?.percent !== null &&
      stageEvent?.percent !== undefined
    ) {
      setLastKnownPercent(Math.round(stageEvent.percent));
    }
  }, [flashing, stageEvent?.percent]);

  useEffect(() => {
    if (logs.length === 0) {
      setShowAllLogs(false);
    }
  }, [logs.length]);

  const attempt = classifyFlashAttempt({
    flashing,
    stageEvent,
    result: lastResult,
    error: lastError,
    logs,
    port: lastAttemptPort,
    targetLabel: lastAttemptTargetLabel,
  });
  const advice = vendorAdvice(lastError ?? "");
  const effectiveLogPath = lastLogPath ?? attempt.logPath;

  const effectiveRunPlan = runPlan ? { ...runPlan, continueOnError } : null;
  const currentTargetKey = flashing
    ? `${stageEvent?.targetIndex ?? 0}:${stageEvent?.targetId ?? ""}`
    : "";
  const effectivePrevMaxStep =
    flashing && stepTracker.targetKey === currentTargetKey
      ? stepTracker.maxStep
      : 0;
  const terminalState =
    attempt.kind === "cancelled"
      ? "cancelled"
      : attempt.kind === "port_not_detected" ||
          attempt.kind === "handshake_failed" ||
          attempt.kind === "prewrite_blocked" ||
          attempt.kind === "write_unknown" ||
          attempt.kind === "failed"
        ? "error"
        : null;

  const anticipation = buildFlashAnticipation(
    effectiveRunPlan,
    attempt.kind === "idle" ? null : stageEvent,
    effectivePrevMaxStep,
    {
      batchOutcomes,
      portLabel: attempt.portLabel,
      terminalState,
    },
  );

  useEffect(() => {
    if (!flashing) {
      setStepTracker((prev) =>
        prev.maxStep === 0 && prev.targetKey === ""
          ? prev
          : { targetKey: "", maxStep: 0 },
      );
      return;
    }
    const nextMax = anticipation?.maxStepReached ?? 0;
    setStepTracker((prev) =>
      prev.targetKey === currentTargetKey && prev.maxStep === nextMax
        ? prev
        : { targetKey: currentTargetKey, maxStep: nextMax },
    );
  }, [flashing, currentTargetKey, anticipation?.maxStepReached]);

  const runningPhaseHeadline =
    anticipation?.headline ??
    (() => {
      switch (attempt.activePhaseIndex) {
        case 0:
          if (
            stageEvent?.stage === "waiting_port" ||
            stageEvent?.stage === "rebooting"
          ) {
            return attempt.portLabel
              ? t("directFlash.phase.waitingPort", { port: attempt.portLabel })
              : t("directFlash.phase.waitingPortGeneric");
          }
          return t("directFlash.phase.preparing");
        case 1:
          return t("directFlash.phase.connecting");
        case 2:
          return t("directFlash.phase.writing");
        default:
          return t("directFlash.phase.checkingAndroid");
      }
    })();

  const fallbackSteps: FlashPipelineStep[] = [
    {
      id: "enter_mode",
      label: attempt.portLabel
        ? t("directFlash.phase.waitingPort", { port: attempt.portLabel })
        : t("directFlash.step.waitPort"),
      state:
        attempt.activePhaseIndex > 0
          ? "done"
          : attempt.activePhaseIndex === 0
            ? "active"
            : "upcoming",
    },
    {
      id: "connect",
      label: t("directFlash.step.connect"),
      state:
        attempt.activePhaseIndex > 1
          ? "done"
          : attempt.activePhaseIndex === 1
            ? "active"
            : "upcoming",
    },
    {
      id: "write",
      label: t("directFlash.step.write"),
      state:
        attempt.activePhaseIndex > 2
          ? "done"
          : attempt.activePhaseIndex === 2
            ? "active"
            : "upcoming",
    },
  ];
  const activeSteps = anticipation?.steps ?? fallbackSteps;

  const writeConfirmation = lastResult
    ? (lastResult.writeConfirmation ??
      (lastResult.verified ? "confirmed" : "unverified"))
    : null;
  const adbReconnect = lastResult
    ? (lastResult.adbReconnect ??
      (lastResult.adbSerial ? "connected" : "skipped"))
    : null;
  const adbConnectedDetail = lastResult
    ? [
        lastResult.adbSerial ?? "—",
        typeof lastResult.adbBootCompleted === "boolean"
          ? t(
              lastResult.adbBootCompleted
                ? "directFlash.adbReconnect.booted"
                : "directFlash.adbReconnect.booting",
            )
          : null,
        lastResult.adbBuildId ?? null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const technicalDetailsBlock =
    attempt.errorCode || effectiveLogPath || logs.length > 0 || lastResult ? (
      <details className="group rounded-md border bg-muted/20 px-3 py-2 text-xs">
        <summary className="flex cursor-pointer list-none select-none items-center gap-1.5 font-medium">
          <ChevronRight
            aria-hidden="true"
            size={14}
            className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
          />
          {t("directFlash.technicalDetails")}
        </summary>
        <div className="mt-2.5 grid gap-2">
          {attempt.errorCode && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">
                {t("directFlash.errorCodeLabel")}:
              </span>
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono">
                {attempt.errorCode}
              </code>
            </div>
          )}
          {lastResult && (
            <div className="text-muted-foreground">
              {lastResult.resolvedFile} ·{" "}
              {t("directFlash.exitCodeLabel", {
                code: formatExitCode(lastResult.processExitCode ?? 0),
                defaultValue: "Exit {{code}}",
              })}
            </div>
          )}
          {effectiveLogPath && (
            <div className="break-all font-mono text-[11px] text-muted-foreground">
              <PathDisplay
                label={t("directFlash.logPathLabel")}
                path={effectiveLogPath}
                reveal
              />
            </div>
          )}
          {logs.length > 0 && (
            <div className="grid gap-1.5">
              {logs.length > 40 && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowAllLogs((current) => !current)}
                  >
                    {showAllLogs
                      ? t("directFlash.showRecentLogs", { count: 40 })
                      : t("directFlash.showAllLogs", { count: logs.length })}
                  </Button>
                </div>
              )}
              <pre
                role="log"
                aria-label={t("vendorFlash.log")}
                className="overflow-x-auto rounded-md border bg-muted/40 p-2 text-xs whitespace-pre-wrap break-words"
              >
                {(showAllLogs ? logs : logs.slice(-40)).join("\n")}
              </pre>
            </div>
          )}
        </div>
      </details>
    ) : null;

  return (
    <div className="grid gap-3">
      {attempt.kind === "running" && (
        <div className="grid gap-3">
          <PipelineStepper steps={activeSteps} />
          {(() => {
            const overallPct =
              stageEvent?.percent !== null && stageEvent?.percent !== undefined
                ? Math.round(stageEvent.percent)
                : null;
            const partName = stageEvent?.currentPartition ?? null;
            const partPct =
              stageEvent?.partitionPercent !== null &&
              stageEvent?.partitionPercent !== undefined
                ? Math.round(stageEvent.partitionPercent)
                : null;
            const partCounter =
              stageEvent?.partitionIndex && stageEvent?.partitionTotal
                ? `${stageEvent.partitionIndex}/${stageEvent.partitionTotal}`
                : null;
            const showPartBar =
              partName !== null && partPct !== null && partPct !== overallPct;
            const stats = formatTransferStats(
              stageEvent?.bytesPerSec,
              stageEvent?.etaSeconds,
            );
            const telemetryRight = [
              elapsedSeconds > 0 ? formatElapsedDuration(elapsedSeconds) : null,
              stats || null,
            ]
              .filter(Boolean)
              .join(" · ");
            const progressTone =
              stageEvent?.stage === "verifying" || stageEvent?.stage === "done"
                ? "success"
                : "default";

            return (
              <div className="grid gap-2.5 rounded-lg border bg-card/70 p-3.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
                    <Zap
                      aria-hidden="true"
                      size={15}
                      className="shrink-0 text-primary"
                    />
                    <span className="truncate">{runningPhaseHeadline}</span>
                    {stageEvent?.targetIndex && stageEvent?.targetTotal ? (
                      <span className="shrink-0 font-mono text-xs font-normal text-muted-foreground">
                        [{stageEvent.targetIndex}/{stageEvent.targetTotal}]
                      </span>
                    ) : null}
                  </h2>
                  {overallPct !== null ? (
                    <span className="font-mono text-2xl font-semibold leading-none tabular-nums text-foreground">
                      {overallPct}%
                    </span>
                  ) : elapsedSeconds > 0 ? (
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {formatElapsedDuration(elapsedSeconds)}
                    </span>
                  ) : null}
                </div>
                <Progress
                  value={overallPct}
                  size="md"
                  tone={progressTone}
                  noBackwardTransition
                />
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                  {partName ? (
                    <div
                      className="flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground"
                      role="status"
                    >
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
                        {partName}
                      </code>
                      {partCounter && (
                        <span className="font-mono text-[11px] tabular-nums">
                          {partCounter}
                        </span>
                      )}
                      {partPct !== null && (
                        <span className="font-mono text-[11px] tabular-nums">
                          · {partPct}%
                        </span>
                      )}
                    </div>
                  ) : stageEvent ? (
                    <p
                      className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]"
                      role="status"
                    >
                      {localizeFlashText(stageEvent.message)}
                    </p>
                  ) : (
                    <span />
                  )}
                  {telemetryRight && (
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {telemetryRight}
                    </span>
                  )}
                </div>
                {showPartBar && (
                  <Progress
                    value={partPct}
                    size="xs"
                    tone="muted"
                    noBackwardTransition
                  />
                )}
              </div>
            );
          })()}
          {(anticipation?.actionRequired ||
            anticipation?.upNext ||
            anticipation?.expectation) && (
            <div className="grid gap-1.5 text-xs">
              {anticipation.actionRequired && (
                <div className="flash-anticipation-warning" role="alert">
                  <AlertTriangle
                    aria-hidden="true"
                    size={13}
                    className="mt-0.5 shrink-0"
                  />
                  <span>{anticipation.actionRequired}</span>
                </div>
              )}
              {(anticipation.upNext ||
                (!anticipation.actionRequired && anticipation.expectation)) && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-0.5 text-muted-foreground">
                  {anticipation.upNext && (
                    <span>
                      <span className="font-medium text-foreground">
                        {t("directFlash.upNextLabel")}
                      </span>{" "}
                      <span>{anticipation.upNext}</span>
                    </span>
                  )}
                  {!anticipation.actionRequired && anticipation.expectation && (
                    <>
                      {anticipation.upNext && <span aria-hidden="true">·</span>}
                      <span>{anticipation.expectation}</span>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          {(stageEvent?.actionRequired === "approve_usb_debugging" ||
            stageEvent?.substage === "adb_unauthorized") && (
            <AdbEnableGuide mode="unauthorized" watching />
          )}
          {anticipation?.batchLookahead && (
            <BatchLookaheadStrip lookahead={anticipation.batchLookahead} />
          )}
          {stageEvent?.stage === "flashing" &&
            stageEvent?.substage === "vendor_stalled" &&
            (() => {
              const lastStallLine =
                stageEvent.logLine?.trim() ||
                logs[logs.length - 1]?.trim() ||
                null;
              const isFormattingStall =
                lastStallLine !== null &&
                /formatting flash/i.test(lastStallLine);
              return (
                <div className="grid gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
                  <div
                    className="flex items-start gap-1.5 text-amber-800 dark:text-amber-200"
                    role="alert"
                  >
                    <AlertTriangle
                      aria-hidden="true"
                      size={13}
                      className="mt-0.5 shrink-0"
                    />
                    <span>{t("directFlash.stall.warning")}</span>
                  </div>
                  {lastStallLine && (
                    <code
                      className="block truncate rounded bg-background/60 px-1.5 py-0.5 font-mono text-[11px] text-foreground/80"
                      title={lastStallLine}
                    >
                      {lastStallLine}
                    </code>
                  )}
                  {isFormattingStall && (
                    <p className="text-amber-800 dark:text-amber-200">
                      {t("directFlash.stall.formatHint")}
                    </p>
                  )}
                  {confirmingAbort ? (
                    <div className="grid gap-2">
                      <p className="text-muted-foreground">
                        {t("directFlash.abort.confirmWarning")}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={abortingActive}
                          onClick={() => {
                            setAbortingActive(true);
                            void abortActiveFlash().catch((error) => {
                              void reportUiError("flash", error);
                              toast.error(formatErrorMessage(error));
                              setAbortingActive(false);
                            });
                          }}
                        >
                          {abortingActive
                            ? t("directFlash.abort.stopping")
                            : t("directFlash.abort.confirmAction")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={abortingActive}
                          onClick={() => setConfirmingAbort(false)}
                        >
                          {t("directFlash.abort.keepWaiting")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setConfirmingAbort(true)}
                      >
                        {t("directFlash.abort.action")}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })()}
          {(stageEvent?.stage === "staging" ||
            stageEvent?.stage === "extracting" ||
            (stageEvent?.stage === "verifying" &&
              stageEvent?.substage === "pac_verify")) && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={cancellingPrepare}
                onClick={() => {
                  setCancellingPrepare(true);
                  void cancelFlashPrepare().catch((error) => {
                    void reportUiError("flash", error);
                    toast.error(formatErrorMessage(error));
                    setCancellingPrepare(false);
                  });
                }}
              >
                {cancellingPrepare
                  ? t("directFlash.cancellingDownload")
                  : t("directFlash.cancelPrepare")}
              </Button>
            </div>
          )}
        </div>
      )}

      {attempt.kind === "port_not_detected" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-amber-700 dark:text-amber-300">
            <Usb aria-hidden="true" size={16} />
            {t("directFlash.outcome.portNotDetected")}
          </h2>
          {anticipation && stageEvent && (
            <PipelineStepper steps={anticipation.steps} />
          )}
          {lastKnownPercent !== null && (
            <Progress value={lastKnownPercent} size="md" tone="danger" />
          )}
          <div
            className="grid gap-1 text-sm text-muted-foreground"
            role="status"
          >
            <p>
              {attempt.waitSeconds && attempt.portLabel
                ? t("directFlash.outcome.portNotDetectedDetail", {
                    seconds: attempt.waitSeconds,
                    port: attempt.portLabel,
                  })
                : t("directFlash.outcome.portNotDetectedGeneric")}
            </p>
            <p className="text-xs">
              {t("directFlash.recovery.portNotDetected", {
                defaultValue:
                  "Power off the device, hold the download key if needed, reconnect USB, or check Device Manager drivers.",
              })}
            </p>
          </div>
          <FailureActions
            busy={busy}
            canFlash={canFlash}
            logPath={effectiveLogPath}
            onRefreshTargets={onRefreshTargets}
            onRetry={onRetry}
          />
        </div>
      )}

      {attempt.kind === "handshake_failed" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-destructive">
            <XCircle aria-hidden="true" size={16} />
            {attempt.portLabel
              ? t("directFlash.outcome.handshakeFailedWithPort", {
                  port: attempt.portLabel,
                })
              : t("directFlash.outcome.handshakeFailed")}
          </h2>
          {anticipation && stageEvent && (
            <PipelineStepper steps={anticipation.steps} />
          )}
          {lastKnownPercent !== null && (
            <Progress value={lastKnownPercent} size="md" tone="danger" />
          )}
          <div
            className="grid gap-1 text-sm text-muted-foreground"
            role="status"
          >
            {(attempt.isPreloader || attempt.portLabel) && (
              <p>
                {[
                  attempt.isPreloader ? "MediaTek PreLoader" : null,
                  attempt.portLabel,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            <p>{t("directFlash.outcome.noPartitionsWritten")}</p>
            <p className="text-xs">
              {t("directFlash.recovery.handshakeFailed", {
                defaultValue:
                  "Reconnect with a direct USB port/cable, verify the DA/Auth file, and close other tools using this COM port.",
              })}
            </p>
          </div>
          <FailureActions
            busy={busy}
            canFlash={canFlash}
            logPath={effectiveLogPath}
            onRefreshTargets={onRefreshTargets}
            onRetry={onRetry}
          />
        </div>
      )}

      {attempt.kind === "cancelled" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <AlertTriangle
              aria-hidden="true"
              size={16}
              className="text-muted-foreground"
            />
            {t("directFlash.outcome.cancelled")}
          </h2>
          {anticipation && stageEvent && (
            <PipelineStepper steps={anticipation.steps} />
          )}
          {lastKnownPercent !== null && (
            <Progress value={lastKnownPercent} size="md" tone="danger" />
          )}
          <p className="text-sm text-muted-foreground" role="status">
            {t("directFlash.outcome.noPartitionsWritten")}
          </p>
          {canFlash && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={onRetry}>
                <RotateCcw aria-hidden="true" size={14} />
                {t("directFlash.action.retry")}
              </Button>
            </div>
          )}
        </div>
      )}

      {attempt.kind === "prewrite_blocked" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-amber-700 dark:text-amber-300">
            <AlertTriangle aria-hidden="true" size={16} />
            {t("directFlash.outcome.prewriteBlocked")}
          </h2>
          {advice && <p className="text-sm">{advice}</p>}
          {anticipation && stageEvent && (
            <PipelineStepper steps={anticipation.steps} />
          )}
          {lastKnownPercent !== null && (
            <Progress value={lastKnownPercent} size="md" tone="danger" />
          )}
          <div
            className="grid gap-0.5 text-sm text-muted-foreground"
            role="status"
          >
            <p className="whitespace-pre-wrap break-words">
              {stripLogPathSuffix(lastError ?? status)}
            </p>
            <p>{t("directFlash.outcome.noPartitionsWritten")}</p>
          </div>
          <FailureActions
            busy={busy}
            canFlash={canFlash}
            logPath={effectiveLogPath}
            onRefreshTargets={onRefreshTargets}
            onRetry={onRetry}
          />
        </div>
      )}

      {attempt.kind === "write_unknown" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-amber-700 dark:text-amber-300">
            <AlertTriangle aria-hidden="true" size={16} />
            {t("directFlash.outcome.writeUnknown")}
          </h2>
          {advice && <p className="text-sm">{advice}</p>}
          {anticipation && stageEvent && (
            <PipelineStepper steps={anticipation.steps} />
          )}
          {lastKnownPercent !== null && (
            <Progress value={lastKnownPercent} size="md" tone="danger" />
          )}
          <div
            className="grid gap-0.5 text-sm text-muted-foreground"
            role="status"
          >
            <p className="whitespace-pre-wrap break-words">
              {stripLogPathSuffix(lastError ?? status)}
            </p>
            <p>{t("directFlash.outcome.writeUnknownHint")}</p>
          </div>
          <FailureActions
            busy={busy}
            canFlash={canFlash}
            logPath={effectiveLogPath}
            onRefreshTargets={onRefreshTargets}
            onRetry={onRetry}
          />
        </div>
      )}

      {attempt.kind === "failed" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-destructive">
            <XCircle aria-hidden="true" size={16} />
            {t("directFlash.outcome.flashFailed")}
          </h2>
          {advice && <p className="text-sm">{advice}</p>}
          {anticipation && stageEvent && (
            <PipelineStepper steps={anticipation.steps} />
          )}
          {lastKnownPercent !== null && (
            <Progress value={lastKnownPercent} size="md" tone="danger" />
          )}
          <p
            className="whitespace-pre-wrap break-words text-sm text-muted-foreground"
            role="status"
          >
            {stripLogPathSuffix(lastError ?? status)}
          </p>
          <FailureActions
            busy={busy}
            canFlash={canFlash}
            logPath={effectiveLogPath}
            onRefreshTargets={onRefreshTargets}
            onRetry={onRetry}
          />
        </div>
      )}

      {attempt.kind === "written" &&
        lastResult &&
        writeConfirmation &&
        adbReconnect && (
          <div className="grid gap-2.5">
            <h2 className="flex items-center gap-2 text-base font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 aria-hidden="true" size={16} />
              {t("directFlash.outcome.firmwareWritten")}
            </h2>
            {postFlashState && (
              <div className="grid gap-1.5 rounded-md border bg-muted/25 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  {postFlashState.kind === "rebooting" && (
                    <Badge
                      variant="secondary"
                      className="inline-flex items-center gap-1.5"
                    >
                      <Loader2
                        aria-hidden="true"
                        size={12}
                        className="flash-spin text-primary"
                      />
                      {t("directFlash.postFlash.rebootingChip", {
                        defaultValue: "Rebooting automatically…",
                      })}
                    </Badge>
                  )}
                  {postFlashState.kind === "powered_off" && (
                    <Badge
                      variant="outline"
                      className="inline-flex items-center gap-1.5"
                    >
                      <PowerOff aria-hidden="true" size={12} />
                      {t("directFlash.postFlash.poweredOffChip", {
                        defaultValue: "Powered off / Disconnected",
                      })}
                    </Badge>
                  )}
                  {postFlashState.kind === "online" && (
                    <Badge
                      variant="secondary"
                      className="inline-flex items-center gap-1.5 border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    >
                      <CheckCircle2 aria-hidden="true" size={12} />
                      {t("directFlash.postFlash.backOnlineChip", {
                        serial: postFlashState.serial,
                        defaultValue: "Back online (ADB: {{serial}})",
                      })}
                    </Badge>
                  )}
                  {postFlashState.kind === "unauthorized" && (
                    <Badge
                      variant="outline"
                      className="inline-flex items-center gap-1.5 border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                    >
                      <AlertTriangle aria-hidden="true" size={12} />
                      {t("directFlash.postFlash.unauthorizedChip", {
                        defaultValue: "USB debugging authorization required",
                      })}
                    </Badge>
                  )}
                </div>
                {postFlashState.kind === "rebooting" && (
                  <p className="text-muted-foreground">
                    {t("directFlash.postFlash.rebootingDetail", {
                      defaultValue:
                        "Firmware written. The device is rebooting into Android (typically 20–60 s) — keep USB connected if you plan to run Self-Test.",
                    })}
                  </p>
                )}
                {postFlashState.kind === "powered_off" && (
                  <p className="text-muted-foreground">
                    {t("directFlash.postFlash.poweredOffDetail", {
                      defaultValue:
                        "Firmware written. Press the power button to boot the device.",
                    })}
                  </p>
                )}
              </div>
            )}
            {(adbReconnect === "unauthorized" ||
              postFlashState?.kind === "unauthorized") && (
              <AdbEnableGuide mode="unauthorized" watching />
            )}
            {postFlashState?.kind === "rebooting" &&
              adbReconnect !== "connected" &&
              wipedUserdata && <AdbEnableGuide mode="postWipe" collapsible />}
            <div className="grid gap-1.5 rounded-md border bg-muted/20 p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("directFlash.result.firmwareWriteLabel")}
                </span>
                <span className="font-medium">
                  {t(`directFlash.writeConfirmation.${writeConfirmation}`)}
                  {attempt.portLabel ? ` · ${attempt.portLabel}` : ""}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("directFlash.result.androidReconnectLabel")}
                </span>
                <span
                  className={
                    adbReconnect === "unauthorized" ||
                    postFlashState?.kind === "unauthorized"
                      ? "font-medium text-amber-700 dark:text-amber-300"
                      : "font-medium"
                  }
                >
                  {adbReconnect === "connected"
                    ? adbConnectedDetail
                    : postFlashState?.kind === "online"
                      ? postFlashState.serial
                      : adbReconnect === "unauthorized" ||
                          postFlashState?.kind === "unauthorized"
                        ? `${t("directFlash.result.approveUsbDebugging")}${
                            (lastResult.adbSerial ??
                            (postFlashState?.kind === "unauthorized"
                              ? postFlashState.serial
                              : null))
                              ? ` (${
                                  lastResult.adbSerial ??
                                  (postFlashState?.kind === "unauthorized"
                                    ? postFlashState.serial
                                    : "")
                                })`
                              : ""
                          }`
                        : t("directFlash.result.bootUnverified")}
                </span>
              </div>
            </div>
            <p className="sr-only" role="status">
              {status}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {adbReconnect !== "connected" &&
                postFlashState?.kind !== "online" && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={onRefreshTargets}
                  >
                    <RefreshCw aria-hidden="true" size={14} />
                    {t("directFlash.action.checkAdb")}
                  </Button>
                )}
              {(capturedSerial ??
                (postFlashState?.kind === "online"
                  ? postFlashState.serial
                  : null)) &&
                onCaptureDevice && (
                  <Button
                    size="sm"
                    onClick={() =>
                      onCaptureDevice(
                        (capturedSerial ??
                          (postFlashState?.kind === "online"
                            ? postFlashState.serial
                            : ""))!,
                        resolvedFile,
                      )
                    }
                  >
                    <Smartphone aria-hidden="true" size={14} />
                    {t("directFlash.captureNow")}
                  </Button>
                )}
              <OpenLogButton logPath={effectiveLogPath} />
            </div>
          </div>
        )}

      {attempt.kind === "idle" && lastBatchResult && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            {lastBatchResult.failed === 0 ? (
              <CheckCircle2
                aria-hidden="true"
                size={16}
                className="text-emerald-700 dark:text-emerald-300"
              />
            ) : (
              <AlertTriangle
                aria-hidden="true"
                size={16}
                className="text-amber-700 dark:text-amber-300"
              />
            )}
            {t("directFlash.outcome.batchFinished", {
              passed: lastBatchResult.passed,
              failed: lastBatchResult.failed,
            })}
          </h2>
          <p className="sr-only" role="status">
            {status}
          </p>
          <div className="divide-y rounded-md border bg-muted/20 text-xs">
            {lastBatchResult.outcomes.map((item) => {
              const itemLogPath =
                item.result?.logPath ?? extractLogPathFromError(item.error);
              return (
                <div
                  key={item.targetId}
                  className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2"
                >
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={
                          item.status === "passed" ? "default" : "destructive"
                        }
                      >
                        {t(
                          item.status === "passed"
                            ? "directFlash.historyPassed"
                            : "directFlash.historyFailed",
                        )}
                      </Badge>
                      <span className="font-medium">{item.targetLabel}</span>
                    </div>
                    {item.error && (
                      <span className="break-words text-muted-foreground">
                        {stripLogPathSuffix(localizeFlashText(item.error))}
                      </span>
                    )}
                  </div>
                  {itemLogPath && desktop() && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 shrink-0 px-2 text-xs"
                      onClick={() =>
                        runShellAction(
                          "reveal-flash-log",
                          () => revealPath(itemLogPath),
                          (msg) => toast.error(msg),
                        )
                      }
                    >
                      <FileText aria-hidden="true" size={12} />
                      {t("directFlash.openLog")}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {attempt.kind === "idle" && !lastBatchResult && status && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="whitespace-pre-wrap break-words text-sm">
            {status}
          </p>
          <OpenLogButton logPath={effectiveLogPath} />
        </div>
      )}

      {attempt.kind === "idle" && !lastBatchResult && !status && (
        <div className="grid gap-2">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            {canFlash && anticipation ? (
              <>
                <Zap aria-hidden="true" size={14} className="text-primary" />
                {t("directFlash.attemptIdleHeadline")}
              </>
            ) : (
              <>
                <CircleDashed
                  aria-hidden="true"
                  size={14}
                  className="text-muted-foreground"
                />
                {t("directFlash.attemptNotReadyHeadline", {
                  defaultValue: "Not ready to flash",
                })}
              </>
            )}
          </h2>
          {canFlash && anticipation ? (
            <>
              <PipelineStepper steps={anticipation.steps} />
              {anticipation.previewSummary.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {anticipation.previewSummary.join(" · ")}
                </p>
              )}
              {anticipation.batchLookahead && (
                <BatchLookaheadStrip lookahead={anticipation.batchLookahead} />
              )}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t("directFlash.attemptIdleDetail")}
            </p>
          )}
        </div>
      )}

      {technicalDetailsBlock}
    </div>
  );
}
