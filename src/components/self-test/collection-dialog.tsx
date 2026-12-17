import { useRef } from "react";
import { Check, Circle, Play, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SelfTestCollectStep, TestType } from "@/api/self_test";
import { AdbEnableGuide } from "@/components/adb-enable-guide";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import type { useSelfTestCollection } from "@/hooks/useSelfTestCollection";
import { TEST_TYPES } from "@/selftest/constants";
import { formatElapsedDuration } from "@/selftest/flash-i18n";
import { DeviceBar } from "./device-bar";
import { Field } from "./field";

const COLLECT_STEPS: SelfTestCollectStep[] = [
  "properties",
  "packages",
  "drm",
  "launcher_cdd",
  "hardware",
  "evaluate_save",
];

export function CollectionDialog({
  collection,
  finalFocus,
}: {
  finalFocus: () => HTMLElement | true;
  collection: ReturnType<typeof useSelfTestCollection>;
}) {
  const { t } = useTranslation();
  const title = useRef<HTMLHeadingElement>(null);
  const device = useRef<HTMLSelectElement>(null);
  const {
    adb,
    draft,
    setDraft,
    ready,
    busy,
    blocked,
    collecting,
    collectProgress,
    stepDetails,
    elapsedSeconds,
    error,
    open,
    onOpenChange,
    run,
  } = collection;
  const {
    adbPath,
    setAdbPath,
    env,
    scanning,
    serial,
    setSerial,
    adbBusy,
    waiting,
    scanEnv,
    restartAdb,
    waitDevice,
  } = adb;
  const deviceHint = (() => {
    if (!env?.adb_found) return "";
    if (!env.devices.length) return t("selftest.connectDevice");
    const selected = env.devices.find((d) => d.serial === serial);
    if (!selected || selected.state === "device") return "";
    const known = ["unauthorized", "offline", "recovery"].includes(
      selected.state,
    )
      ? selected.state
      : "unknown";
    return t(`selftest.deviceState.${known}`, { state: selected.state });
  })();

  const formatDeviceState = (state: string) => {
    if (state === "device") return t("selftest.deviceState.device");
    if (
      state === "unauthorized" ||
      state === "offline" ||
      state === "recovery"
    ) {
      return t(`selftest.deviceStateLabel.${state}`);
    }
    return state;
  };

  const readyDevices = env?.devices.filter((d) => d.state === "device") ?? [];
  const selectedDevice = env?.devices.find((d) => d.serial === serial);
  const hasUnauthorized = Boolean(
    env?.devices.some((d) => d.state === "unauthorized") ||
    selectedDevice?.state === "unauthorized",
  );
  const noDevices = Boolean(env?.adb_found && env.devices.length === 0);
  const headerBadge = (() => {
    if (!env) return null;
    if (!env.adb_found) {
      return {
        tone: "outline" as const,
        status: "idle" as const,
        label: t("selftest.adbMissing"),
      };
    }
    if (!env.devices.length) {
      return {
        tone: "outline" as const,
        status: "idle" as const,
        label: t("selftest.noDevices"),
      };
    }
    if (!readyDevices.length) {
      return {
        tone: "outline" as const,
        status: "warn" as const,
        label: env.devices[0]?.state
          ? formatDeviceState(env.devices[0].state)
          : t("selftest.noDevices"),
      };
    }
    const label =
      selectedDevice && selectedDevice.state === "device"
        ? selectedDevice.model || selectedDevice.serial
        : `${readyDevices.length} ${t("selftest.adbReady")}`;
    return { tone: "secondary" as const, status: "ready" as const, label };
  })();

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && collecting) return;
        onOpenChange(next);
      }}
    >
      <div className="selftest-header-collect">
        {headerBadge ? (
          <Badge variant={headerBadge.tone}>
            <span
              className={`selftest-status-dot is-${headerBadge.status}`}
              aria-hidden="true"
            />
            {headerBadge.label}
          </Badge>
        ) : null}
        <DialogTrigger
          render={
            <Button
              size="sm"
              className="selftest-collect-trigger"
              disabled={collecting || blocked}
            />
          }
        >
          {collecting ? (
            <Spinner />
          ) : (
            <Plus className="size-4" aria-hidden="true" />
          )}
          {t(collecting ? "selftest.running" : "selftest.newCollect")}
        </DialogTrigger>
      </div>
      <DialogContent
        className="selftest-collect-dialog"
        showCloseButton={false}
        initialFocus={(type) =>
          type === "keyboard" ? device.current : title.current
        }
        finalFocus={finalFocus}
      >
        <DialogHeader>
          <DialogTitle
            ref={title}
            tabIndex={-1}
            className="workspace-dialog-title"
          >
            {t("selftest.newCollect")}
          </DialogTitle>
        </DialogHeader>
        <div className="selftest-collect-body">
          <fieldset className="selftest-collect-fields" disabled={collecting}>
            <DeviceBar
              env={env}
              scanning={scanning}
              adbBusy={adbBusy}
              onScan={() => void scanEnv()}
              onConfigured={() => {
                setAdbPath("");
                void scanEnv("");
              }}
              onRestart={() => void restartAdb()}
            />
            <div className="selftest-collector selftest-collector-primary">
              <Field
                className="selftest-field-device"
                label={t("selftest.deviceLabel")}
              >
                <select
                  className="cal-model-select"
                  ref={device}
                  value={serial}
                  onChange={(e) => setSerial(e.target.value)}
                >
                  {!env?.devices.length ? (
                    <option value="">{t("selftest.noDevices")}</option>
                  ) : (
                    <>
                      {!env.devices.some((d) => d.serial === serial) ? (
                        <option value="">{t("selftest.chooseDevice")}</option>
                      ) : null}
                      {env.devices.map((d) => (
                        <option key={d.serial} value={d.serial}>
                          {d.model ? `${d.model} (${d.serial})` : d.serial} ·{" "}
                          {formatDeviceState(d.state)}
                        </option>
                      ))}
                    </>
                  )}
                </select>
              </Field>
              <Field
                className="selftest-field-type"
                label={t("selftest.testType")}
              >
                <select
                  className="cal-model-select"
                  aria-label={t("selftest.testType")}
                  value={draft.testType}
                  onChange={(e) =>
                    setDraft({ ...draft, testType: e.target.value as TestType })
                  }
                >
                  {TEST_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`selftest.type.${type}`)}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="selftest-collector selftest-collector-secondary">
              <Field className="selftest-field-name" label={t("selftest.name")}>
                <Input
                  value={draft.name}
                  placeholder={t("selftest.namePlaceholder")}
                  aria-label={t("selftest.name")}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </Field>
              <Field
                className="selftest-field-short"
                label={t("selftest.modelCode")}
              >
                <Input
                  value={draft.modelCode}
                  placeholder={t("selftest.modelCode")}
                  aria-label={t("selftest.modelCode")}
                  onChange={(e) =>
                    setDraft({ ...draft, modelCode: e.target.value })
                  }
                />
              </Field>
              <Field
                className="selftest-field-short"
                label={t("selftest.otaVersion")}
              >
                <Input
                  value={draft.otaVersion}
                  placeholder={t("selftest.otaVersion")}
                  aria-label={t("selftest.otaVersion")}
                  onChange={(e) =>
                    setDraft({ ...draft, otaVersion: e.target.value })
                  }
                />
              </Field>
              <Field
                className="selftest-field-adb"
                label={t("selftest.adbPathLabel")}
              >
                <Input
                  value={adbPath}
                  placeholder={t("selftest.adbPath")}
                  onChange={(e) => setAdbPath(e.target.value)}
                />
              </Field>
              <Field className="selftest-field-note" label={t("selftest.note")}>
                <Input
                  value={draft.note}
                  placeholder={t("selftest.notePlaceholder")}
                  onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                />
              </Field>
            </div>
            {deviceHint ? (
              <div className="selftest-device-hint" role="status">
                <span>{deviceHint}</span>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={!serial || waiting}
                  onClick={() => void waitDevice()}
                >
                  {waiting ? <Spinner /> : null}
                  {waiting
                    ? t("selftest.waitingDevice")
                    : t("selftest.waitDevice")}
                </Button>
              </div>
            ) : null}
            {hasUnauthorized ? (
              <AdbEnableGuide mode="unauthorized" watching />
            ) : noDevices ? (
              <AdbEnableGuide mode="enable" collapsible />
            ) : null}
          </fieldset>
          {collecting ? (
            <div
              className="selftest-collect-progress grid gap-2 rounded-lg border bg-muted/25 p-3"
              role="status"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground">
                  {collectProgress
                    ? t(`selftest.collectStepActive.${collectProgress.step}`, {
                        defaultValue: t("selftest.collectProgress"),
                      })
                    : t("selftest.collectProgress")}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {[
                    collectProgress
                      ? `${collectProgress.stepIndex}/${collectProgress.stepTotal}`
                      : null,
                    collectProgress ? `${collectProgress.percent}%` : null,
                    elapsedSeconds > 0
                      ? formatElapsedDuration(elapsedSeconds)
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              <Progress
                value={collectProgress?.percent ?? null}
                size="md"
                tone={collectProgress?.step === "done" ? "success" : "default"}
                noBackwardTransition
              />
              <ol className="grid grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-3">
                {COLLECT_STEPS.map((stepId, idx) => {
                  const stepNum = idx + 1;
                  const curIndex = collectProgress?.stepIndex ?? 1;
                  const isDone =
                    collectProgress?.step === "done" || curIndex > stepNum;
                  const isActive =
                    collectProgress?.step !== "done" && curIndex === stepNum;
                  const detail = stepDetails[stepId];
                  return (
                    <li
                      key={stepId}
                      className={
                        isActive
                          ? "flex min-w-0 items-center gap-1.5 rounded border border-primary/40 bg-primary/8 px-2 py-1 font-medium text-foreground"
                          : isDone
                            ? "flex min-w-0 items-center gap-1.5 rounded border border-border/60 bg-background/70 px-2 py-1 text-foreground"
                            : "flex min-w-0 items-center gap-1.5 rounded border border-transparent px-2 py-1 text-muted-foreground"
                      }
                    >
                      {isDone ? (
                        <Check
                          size={11}
                          className="shrink-0 text-emerald-600 dark:text-emerald-400"
                          aria-hidden="true"
                        />
                      ) : isActive ? (
                        <Spinner />
                      ) : (
                        <Circle
                          size={7}
                          className="shrink-0 opacity-45"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">
                        {t(`selftest.collectStep.${stepId}`)}
                      </span>
                      {isDone && detail ? (
                        <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">
                          {detail}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="cal-region-error">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter className="selftest-collect-footer">
          <Button
            variant="outline"
            disabled={collecting}
            onClick={() => onOpenChange(false)}
          >
            {t("selftest.cancel")}
          </Button>
          <Button
            disabled={!ready || busy || blocked}
            title={!ready ? t("selftest.runNeedsDevice") : undefined}
            onClick={() => void run()}
          >
            {collecting ? <Spinner /> : <Play aria-hidden="true" />}
            {t(collecting ? "selftest.running" : "selftest.run")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
