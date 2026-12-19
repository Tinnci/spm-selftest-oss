import {
  AlertTriangle,
  Check,
  ChevronRight,
  RefreshCw,
  Usb,
} from "lucide-react";
import type {
  BatchTargetOutcome,
  FlashEngine,
  FlashTarget,
  ModeTransition,
  MtkFlashMode,
  MtkRebootMode,
  TargetCompatibility,
  TargetDiscovery,
  TargetTransport,
} from "@/api/flash";
import { t } from "@/i18n";
import { localizeFlashText } from "@/selftest/flash-i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { AdbEnableGuide } from "@/components/adb-enable-guide";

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
  showMtkRebootMode,
  showAutoPort = true,
  engine = null,
  watching = false,
  targetNotice = null,
  mtkRebootMode,
  onMtkRebootModeChange,
  mtkFlashMode = "firmware_upgrade",
  onMtkFlashModeChange,
  mtkFlashModeFallbackReason = null,
  onEnterDownloadMode,
  autoEnterMode = true,
  onAutoEnterModeChange,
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
  showMtkRebootMode: boolean;
  showAutoPort?: boolean;
  engine?: FlashEngine | null;
  watching?: boolean;
  targetNotice?: { tone: "info" | "error"; text: string } | null;
  mtkRebootMode: MtkRebootMode;
  onMtkRebootModeChange: (mode: MtkRebootMode) => void;
  mtkFlashMode?: MtkFlashMode;
  onMtkFlashModeChange?: (mode: MtkFlashMode) => void;
  mtkFlashModeFallbackReason?: "selected_partitions" | "v6_console_xml" | null;
  onEnterDownloadMode?: (serial: string, vendor: string) => void;
  autoEnterMode?: boolean;
  onAutoEnterModeChange?: (value: boolean) => void;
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
  const transportRank = (transport: TargetTransport): number =>
    transport === "adb" ? 0 : transport === "fastboot" ? 1 : 2;
  const primaryTargets = targets
    .filter(
      (item) =>
        item.transport === "adb" ||
        item.transport === "fastboot" ||
        (item.transport === "com_port" &&
          item.compatibility !== "incompatible"),
    )
    .sort((a, b) => transportRank(a.transport) - transportRank(b.transport));
  const secondaryComTargets = targets.filter(
    (item) =>
      item.transport === "com_port" && item.compatibility === "incompatible",
  );
  const selectedIsSecondaryCom = secondaryComTargets.some(
    (item) => item.id === selectedTargetId,
  );
  const hasAutoPortOption = !batchMode && showAutoPort;
  const hasComFallback = secondaryComTargets.length > 0 || hasAutoPortOption;
  const comFallbackAutoOpen =
    selectedTargetId === "auto" || selectedIsSecondaryCom;
  const hasUnauthorizedAdb = targets.some(
    (item) =>
      item.transport === "adb" &&
      [item.modePlan.instruction, ...item.reasons].some((text) =>
        /unauthorized/i.test(text),
      ),
  );
  const hasCompatibleTarget = targets.some(
    (item) => item.compatibility !== "incompatible",
  );
  const hasWrongSoc =
    !hasCompatibleTarget &&
    targets.some(
      (item) =>
        item.compatibility === "incompatible" &&
        item.transport !== "com_port" &&
        [item.modePlan.instruction, ...item.reasons].some((text) =>
          /device soc is|not a unisoc|not a mediatek|expected (?:unisoc|mediatek)/i.test(
            text,
          ),
        ),
    );
  const recoverySteps: string[] = (() => {
    if (engine === "mtk_v5" || engine === "mtk_v6") {
      return [
        t("directFlash.noDeviceCard.mtkStep1", {
          defaultValue:
            "Connect an ADB-authorized MediaTek phone, or power the phone completely off.",
        }),
        t("directFlash.noDeviceCard.mtkStep2", {
          defaultValue:
            "Hold Volume Up / Down (if required by the board) and plug in USB to expose the PreLoader / BROM VCOM port.",
        }),
        t("directFlash.noDeviceCard.mtkStep3", {
          defaultValue:
            "Close SP Flash Tool or other serial monitors that may hold the COM port.",
        }),
      ];
    }
    if (engine === "unisoc") {
      return [
        t("directFlash.noDeviceCard.unisocStep1", {
          defaultValue:
            "Connect an ADB-authorized UNISOC phone to reboot automatically via autodloader.",
        }),
        t("directFlash.noDeviceCard.unisocStep2", {
          defaultValue:
            "Or power off, hold the download key (usually Volume Down), and plug in USB for SPRD U2S Diag COM port.",
        }),
        t("directFlash.noDeviceCard.unisocStep3", {
          defaultValue:
            "Close ResearchDownload / UpgradeDownload if another tool is holding the port.",
        }),
      ];
    }
    if (engine === "fastboot") {
      return [
        t("directFlash.noDeviceCard.fastbootStep1", {
          defaultValue:
            "Connect an ADB-authorized device or boot the phone into Bootloader / Fastbootd mode.",
        }),
        t("directFlash.noDeviceCard.fastbootStep2", {
          defaultValue:
            "Ensure the bootloader is unlocked and Android Fastboot USB drivers are installed.",
        }),
      ];
    }
    return [];
  })();
  const optionSummary = [
    !batchMode && selectedTargetId.startsWith("adb:") && autoEnterMode
      ? t("directFlash.autoEnterMode")
      : null,
    reset ? t("directFlash.resetAfter") : null,
    reset && waitAdb ? t("directFlash.waitAdb") : null,
    !batchMode && reset && waitAdb && autoCapture
      ? t("directFlash.autoCapture")
      : null,
    !batchMode && manualPort.trim() ? `COM${manualPort.trim()}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const renderTargetRow = (item: FlashTarget) => {
    const selected = batchMode
      ? batchIds.includes(item.id)
      : selectedTargetId === item.id;
    const outcome = batchOutcomes.find((entry) => entry.targetId === item.id);
    const isRunning = activeTargetId === item.id;
    const canEnterDownload =
      Boolean(onEnterDownloadMode) &&
      item.transport === "adb" &&
      Boolean(item.serial) &&
      (item.socVendor === "Unisoc" || item.socVendor === "MediaTek");
    return (
      <div
        key={item.id}
        className={`flex items-start justify-between gap-2 border-l-2 px-3 py-2 transition-colors ${
          selected
            ? "border-l-primary bg-primary/5"
            : "border-l-transparent hover:bg-muted/40"
        }`}
      >
        <Button
          variant="plain"
          size="plain"
          type="button"
          role={batchMode ? "checkbox" : "radio"}
          aria-checked={selected}
          disabled={busy}
          onClick={() =>
            batchMode ? onToggleBatchId(item.id) : onSelectTargetId(item.id)
          }
          className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
        >
          {batchMode ? (
            <span
              aria-hidden="true"
              className={
                selected
                  ? "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-primary bg-primary text-primary-foreground"
                  : "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input bg-background"
              }
            >
              {selected ? <Check size={11} /> : null}
            </span>
          ) : (
            <span
              aria-hidden="true"
              className={
                selected
                  ? "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-primary"
                  : "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-input bg-background"
              }
            >
              {selected ? (
                <span className="size-2 rounded-full bg-primary" />
              ) : null}
            </span>
          )}
          <div className="grid min-w-0 flex-1 gap-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium">{item.label}</span>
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
            <p className="text-xs text-muted-foreground">
              {localizeFlashText(item.modePlan.instruction)}
              {item.modePlan.commandHint ? (
                <>
                  {" "}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono break-all">
                    {item.modePlan.commandHint}
                  </code>
                </>
              ) : null}
              {item.compatibility !== "recommended" &&
                item.reasons.length > 0 && (
                  <> · {item.reasons.map(localizeFlashText).join(" · ")}</>
                )}
            </p>
            {outcome?.error && (
              <p className="break-words text-xs text-destructive">
                {outcome.error}
              </p>
            )}
          </div>
        </Button>
        {canEnterDownload && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            disabled={busy}
            onClick={() => onEnterDownloadMode?.(item.serial!, item.socVendor!)}
          >
            {t("directFlash.enterDownloadMode")}
          </Button>
        )}
      </div>
    );
  };

  return (
    <div className="grid gap-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{t("directFlash.targetLabel")}</span>
          {batchMode && batchIds.length > 0 && (
            <Badge variant="secondary">
              {t("directFlash.batchSelectedCount", {
                count: batchIds.length,
                defaultValue: "{{count}} selected",
              })}
            </Badge>
          )}
          {!batchMode && manualPort.trim() && (
            <Badge variant="secondary">COM{manualPort.trim()}</Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(targets.length >= 2 || batchMode) && (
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

      {showMtkRebootMode && (
        <div className="grid gap-1.5">
          {onMtkFlashModeChange && (
            <div className="grid gap-1">
              <label className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">
                  {t("directFlash.mtkFlashMode")}
                </span>
                <NativeSelect
                  variant="compact"
                  aria-label={t("directFlash.mtkFlashMode")}
                  value={mtkFlashMode}
                  disabled={busy}
                  onChange={(event) =>
                    onMtkFlashModeChange(event.target.value as MtkFlashMode)
                  }
                >
                  <option value="firmware_upgrade">
                    {t("directFlash.mtkFlash.firmwareUpgrade")}
                  </option>
                  <option value="download_only">
                    {t("directFlash.mtkFlash.downloadOnly")}
                  </option>
                </NativeSelect>
              </label>
              {mtkFlashModeFallbackReason && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400">
                  {mtkFlashModeFallbackReason === "selected_partitions"
                    ? t("directFlash.mtkFlash.fallbackSelectedPartitions")
                    : t("directFlash.mtkFlash.fallbackV6ConsoleXml")}
                </p>
              )}
            </div>
          )}
          <label className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              {t("directFlash.mtkRebootMode")}
            </span>
            <NativeSelect
              variant="compact"
              aria-label={t("directFlash.mtkRebootMode")}
              value={mtkRebootMode}
              disabled={busy}
              onChange={(event) =>
                onMtkRebootModeChange(event.target.value as MtkRebootMode)
              }
            >
              <option value="preloader">
                {t("directFlash.mtkReboot.preloader")}
              </option>
              <option value="download">
                {t("directFlash.mtkReboot.download")}
              </option>
              <option value="manual">
                {t("directFlash.mtkReboot.manual")}
              </option>
            </NativeSelect>
          </label>
        </div>
      )}

      {primaryTargets.length === 0 && (
        <div
          className="grid gap-2.5 rounded-md border bg-muted/30 p-3 text-xs"
          role="region"
          aria-label={t("directFlash.noDeviceCard.title", {
            defaultValue: "No compatible device detected",
          })}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              <Usb
                aria-hidden="true"
                size={14}
                className="text-muted-foreground"
              />
              {t("directFlash.noDeviceCard.title", {
                defaultValue: "No compatible device detected",
              })}
            </span>
            {watching && (
              <span className="flash-watch-pill">
                <span className="flash-watch-dot" aria-hidden="true" />
                {t("directFlash.watchingForDevice", {
                  defaultValue: "Watching for device…",
                })}
              </span>
            )}
          </div>
          <AdbEnableGuide mode="enable" defaultOpen />
          {recoverySteps.length > 0 ? (
            <ol className="grid list-decimal gap-1 pl-4 text-muted-foreground">
              {recoverySteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          ) : discovery?.defaultModeGuidance ? (
            <p className="text-muted-foreground">
              {localizeFlashText(discovery.defaultModeGuidance)}
            </p>
          ) : null}
          {showMtkRebootMode && mtkRebootMode !== "manual" && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={() => onMtkRebootModeChange("manual")}
              >
                {t("directFlash.noDeviceCard.switchMtkManual", {
                  defaultValue: "Switch to Manual VCOM mode",
                })}
              </Button>
            </div>
          )}
        </div>
      )}

      {hasUnauthorizedAdb && (
        <AdbEnableGuide mode="unauthorized" watching={watching} />
      )}

      {hasWrongSoc && (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive"
        >
          <AlertTriangle
            aria-hidden="true"
            size={13}
            className="mt-0.5 shrink-0"
          />
          <span>
            {t("directFlash.targetWarning.wrongSoc", {
              defaultValue:
                "A connected device uses a different SoC or incompatible interface for this firmware.",
            })}
          </span>
        </div>
      )}

      {discovery?.multipleMatches && !batchMode && (
        <p className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs">
          {t("directFlash.multipleDevicesWarning")}
        </p>
      )}

      {primaryTargets.length > 0 && (
        <div
          className="divide-y overflow-hidden rounded-md border"
          role={batchMode ? "group" : "radiogroup"}
          aria-label={t("directFlash.targetLabel")}
        >
          {primaryTargets.map(renderTargetRow)}
        </div>
      )}

      {hasComFallback && (
        <details
          className="group rounded-md border bg-muted/15"
          open={comFallbackAutoOpen || undefined}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-2.5 py-2 text-xs font-medium text-muted-foreground select-none">
            <span className="flex items-center gap-1.5">
              <ChevronRight
                aria-hidden="true"
                size={14}
                className="shrink-0 transition-transform group-open:rotate-90"
              />
              {t("directFlash.comFallbackToggle", {
                defaultValue: "COM port / Manual fallback",
              })}
            </span>
            {secondaryComTargets.length > 0 && (
              <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                {secondaryComTargets.length}
              </Badge>
            )}
          </summary>
          <div
            className="divide-y border-t"
            role={batchMode ? "group" : "radiogroup"}
            aria-label={t("directFlash.comFallbackToggle", {
              defaultValue: "COM port / Manual fallback",
            })}
          >
            {secondaryComTargets.map(renderTargetRow)}
            {hasAutoPortOption && (
              <Button
                variant="plain"
                size="plain"
                type="button"
                role="radio"
                aria-checked={selectedTargetId === "auto"}
                disabled={busy}
                onClick={() => onSelectTargetId("auto")}
                className={`flex w-full items-start gap-2.5 border-l-2 px-3 py-2 text-left text-xs transition-colors ${
                  selectedTargetId === "auto"
                    ? "border-l-primary bg-primary/5"
                    : "border-l-transparent hover:bg-muted/40"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={
                    selectedTargetId === "auto"
                      ? "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-primary"
                      : "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-input bg-background"
                  }
                >
                  {selectedTargetId === "auto" ? (
                    <span className="size-2 rounded-full bg-primary" />
                  ) : null}
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <span className="font-medium">
                    {t("directFlash.targetAuto")}
                  </span>
                  <span className="text-muted-foreground">
                    {t("directFlash.targetAutoHint")}
                  </span>
                </div>
              </Button>
            )}
          </div>
        </details>
      )}

      {targetNotice && (
        <p
          role={targetNotice.tone === "error" ? "alert" : "status"}
          className={
            targetNotice.tone === "error"
              ? "rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive break-words"
              : "rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground break-words"
          }
        >
          {targetNotice.text}
        </p>
      )}

      <details className="group rounded border bg-muted/20 px-2.5 py-2">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium">
          <span className="flex shrink-0 items-center gap-1.5">
            <ChevronRight
              aria-hidden="true"
              size={14}
              className="text-muted-foreground transition-transform group-open:rotate-90"
            />
            {t("directFlash.advancedOptions")}
          </span>
          <span
            className="min-w-0 wrap-anywhere font-normal text-muted-foreground"
            title={optionSummary || undefined}
          >
            {optionSummary || t("directFlash.optionsNone")}
          </span>
        </summary>
        <div className="mt-2.5 grid gap-2.5">
          {!batchMode && (
            <label className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                {t("directFlash.manualPort")}
              </span>
              <Input
                className="h-8 w-28 text-xs"
                inputMode="numeric"
                aria-label={t("directFlash.manualPort")}
                placeholder={t("directFlash.manualPort")}
                value={manualPort}
                disabled={busy}
                onChange={(event) => onManualPortChange(event.target.value)}
              />
            </label>
          )}
          <div className="flex flex-wrap gap-4">
            {!batchMode &&
              selectedTargetId.startsWith("adb:") &&
              onAutoEnterModeChange && (
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={autoEnterMode}
                    disabled={busy}
                    onCheckedChange={(checked) =>
                      onAutoEnterModeChange(checked === true)
                    }
                  />
                  <span>{t("directFlash.autoEnterMode")}</span>
                </label>
              )}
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
      </details>
    </div>
  );
}
