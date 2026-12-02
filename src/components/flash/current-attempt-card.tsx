import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Usb,
  XCircle,
  Zap,
} from "lucide-react";
import {
  cancelFlashPrepare,
  type DirectFlashBatchResult,
  type DirectFlashResult,
  type FlashProgressEvent,
} from "@/api/flash";
import { revealPath } from "@/api/shell";
import { desktop } from "@/api/transport";
import { t } from "@/i18n";
import { formatTransferStats, localizeFlashText } from "@/selftest/flash-i18n";
import {
  classifyFlashAttempt,
  extractLogPathFromError,
  stripLogPathSuffix,
} from "@/selftest/flash-outcome";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

export function CurrentAttemptCard({
  flashing,
  busy,
  canFlash,
  stageEvent,
  lastResult,
  lastBatchResult,
  lastError,
  status,
  logs,
  lastAttemptPort,
  lastAttemptTargetLabel,
  lastLogPath,
  capturedSerial,
  resolvedFile,
  onRefreshTargets,
  onRetry,
  onCaptureDevice,
}: {
  flashing: boolean;
  busy: boolean;
  canFlash: boolean;
  stageEvent: FlashProgressEvent | null;
  lastResult: DirectFlashResult | null;
  lastBatchResult: DirectFlashBatchResult | null;
  lastError: string | null;
  status: string;
  logs: string[];
  lastAttemptPort: number | null;
  lastAttemptTargetLabel: string | null;
  lastLogPath: string | null;
  capturedSerial: string | null;
  resolvedFile: string;
  onRefreshTargets: () => void;
  onRetry: () => void;
  onCaptureDevice?: (serial: string, note?: string) => void;
}) {
  const [showAllLogs, setShowAllLogs] = useState(false);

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
  const effectiveLogPath = lastLogPath ?? attempt.logPath;

  const runningPhaseHeadline = (() => {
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

  const phaseLabels = [
    attempt.portLabel
      ? t("directFlash.phase.waitingPort", { port: attempt.portLabel })
      : t("directFlash.phase.waitingPortGeneric"),
    t("directFlash.phase.connecting"),
    t("directFlash.phase.writing"),
    t("directFlash.phase.checkingAndroid"),
  ];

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
      <details className="rounded-md border bg-muted/20 px-3 py-2 text-xs">
        <summary className="cursor-pointer select-none font-medium">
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
              {lastResult.resolvedFile} · Exit{" "}
              {(() => {
                const code = lastResult.processExitCode ?? 0;
                return code < 0 ? `0x${(code >>> 0).toString(16)}` : code;
              })()}
            </div>
          )}
          {effectiveLogPath && (
            <div className="break-all font-mono text-[11px] text-muted-foreground">
              {t("directFlash.logPathLabel")}: {effectiveLogPath}
            </div>
          )}
          {logs.length > 0 && (
            <div className="grid gap-1.5">
              {logs.length > 40 && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="ghost"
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
        <div className="grid gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Zap aria-hidden="true" size={16} className="text-primary" />
              {runningPhaseHeadline}
            </h2>
            {(() => {
              const stats = formatTransferStats(
                stageEvent?.bytesPerSec,
                stageEvent?.etaSeconds,
              );
              return stats ? (
                <span className="font-mono text-xs text-muted-foreground">
                  {stats}
                </span>
              ) : null;
            })()}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {phaseLabels.map((label, idx) => (
              <Badge
                key={label}
                variant={
                  idx === attempt.activePhaseIndex
                    ? "default"
                    : idx < attempt.activePhaseIndex
                      ? "secondary"
                      : "outline"
                }
              >
                {label}
              </Badge>
            ))}
          </div>
          {stageEvent && (
            <p
              className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]"
              role="status"
            >
              {stageEvent.targetIndex && stageEvent.targetTotal
                ? `[${stageEvent.targetIndex}/${stageEvent.targetTotal}] `
                : ""}
              {localizeFlashText(stageEvent.message)}
            </p>
          )}
          {stageEvent?.percent !== null &&
            stageEvent?.percent !== undefined && (
              <Progress value={stageEvent.percent} />
            )}
          {(stageEvent?.stage === "staging" ||
            stageEvent?.stage === "extracting") && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void cancelFlashPrepare()}
              >
                {t("directFlash.cancelPrepare")}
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
          <p className="text-sm text-muted-foreground" role="status">
            {attempt.waitSeconds && attempt.portLabel
              ? t("directFlash.outcome.portNotDetectedDetail", {
                  seconds: attempt.waitSeconds,
                  port: attempt.portLabel,
                })
              : t("directFlash.outcome.portNotDetectedGeneric")}
          </p>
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
            {effectiveLogPath && desktop() && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void revealPath(effectiveLogPath)}
              >
                <FileText aria-hidden="true" size={14} />
                {t("directFlash.openLog")}
              </Button>
            )}
          </div>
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
          <div
            className="grid gap-0.5 text-sm text-muted-foreground"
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
          </div>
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
            {effectiveLogPath && desktop() && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void revealPath(effectiveLogPath)}
              >
                <FileText aria-hidden="true" size={14} />
                {t("directFlash.openLog")}
              </Button>
            )}
          </div>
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
          <div
            className="grid gap-0.5 text-sm text-muted-foreground"
            role="status"
          >
            <p className="whitespace-pre-wrap break-words">
              {stripLogPathSuffix(lastError ?? status)}
            </p>
            <p>{t("directFlash.outcome.noPartitionsWritten")}</p>
          </div>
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
          </div>
        </div>
      )}

      {attempt.kind === "write_unknown" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-amber-700 dark:text-amber-300">
            <AlertTriangle aria-hidden="true" size={16} />
            {t("directFlash.outcome.writeUnknown")}
          </h2>
          <div
            className="grid gap-0.5 text-sm text-muted-foreground"
            role="status"
          >
            <p className="whitespace-pre-wrap break-words">
              {stripLogPathSuffix(lastError ?? status)}
            </p>
            <p>{t("directFlash.outcome.writeUnknownHint")}</p>
          </div>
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
            {effectiveLogPath && desktop() && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void revealPath(effectiveLogPath)}
              >
                <FileText aria-hidden="true" size={14} />
                {t("directFlash.openLog")}
              </Button>
            )}
          </div>
        </div>
      )}

      {attempt.kind === "failed" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-destructive">
            <XCircle aria-hidden="true" size={16} />
            {t("directFlash.outcome.flashFailed")}
          </h2>
          <p
            className="whitespace-pre-wrap break-words text-sm text-muted-foreground"
            role="status"
          >
            {stripLogPathSuffix(lastError ?? status)}
          </p>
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
            {effectiveLogPath && desktop() && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void revealPath(effectiveLogPath)}
              >
                <FileText aria-hidden="true" size={14} />
                {t("directFlash.openLog")}
              </Button>
            )}
          </div>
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
                    adbReconnect === "unauthorized"
                      ? "font-medium text-amber-700 dark:text-amber-300"
                      : "font-medium"
                  }
                >
                  {adbReconnect === "connected"
                    ? adbConnectedDetail
                    : adbReconnect === "unauthorized"
                      ? `${t("directFlash.result.approveUsbDebugging")}${
                          lastResult.adbSerial
                            ? ` (${lastResult.adbSerial})`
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
              {adbReconnect !== "connected" && (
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
              {capturedSerial && onCaptureDevice && (
                <Button
                  size="sm"
                  onClick={() => onCaptureDevice(capturedSerial, resolvedFile)}
                >
                  <Smartphone aria-hidden="true" size={14} />
                  {t("directFlash.captureNow")}
                </Button>
              )}
              {effectiveLogPath && desktop() && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void revealPath(effectiveLogPath)}
                >
                  <FileText aria-hidden="true" size={14} />
                  {t("directFlash.openLog")}
                </Button>
              )}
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
                      onClick={() => void revealPath(itemLogPath)}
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
          <p role="status" className="whitespace-pre-wrap break-all text-sm">
            {status}
          </p>
          {effectiveLogPath && desktop() && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void revealPath(effectiveLogPath)}
            >
              <FileText aria-hidden="true" size={14} />
              {t("directFlash.openLog")}
            </Button>
          )}
        </div>
      )}

      {attempt.kind === "idle" && !lastBatchResult && !status && (
        <div className="grid gap-1">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <AlertTriangle
              aria-hidden="true"
              size={14}
              className="text-muted-foreground"
            />
            {t("directFlash.attemptIdleHeadline")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t("directFlash.attemptIdleDetail")}
          </p>
        </div>
      )}

      {technicalDetailsBlock}
    </div>
  );
}
