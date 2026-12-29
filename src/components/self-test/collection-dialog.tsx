import { useEffect, useRef, useState } from "react";
import {
  Check,
  Circle,
  ChevronDown,
  FolderCheck,
  X,
  Play,
  Plus,
  FileArchive,
  FolderOpen,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  SelfTestCollectStep,
  SelfTestSummary,
  TestType,
} from "@/api/self_test";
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
import { NativeSelect } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import type { useSelfTestCollection } from "@/hooks/useSelfTestCollection";
import { TEST_TYPES } from "@/selftest/constants";
import { formatElapsedDuration } from "@/selftest/flash-i18n";
import { DeviceBar } from "./device-bar";
import {
  formatRecordPrimaryLabel,
  parseRecordIdentity,
} from "@/selftest/record-identity";
import { RecordBaselineMenu } from "./record-baseline-menu";
import { PreflightChecklist } from "./preflight-checklist";
import { ProjectAssociation } from "./project-association";
import { Field } from "./field";

const COLLECT_STEPS: SelfTestCollectStep[] = [
  "properties",
  "packages",
  "drm",
  "launcher_cdd",
  "hardware",
  "evaluate_save",
];

function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? "/";
}

export function CollectionDialog({
  collection,
  records = [],
  finalFocus,
}: {
  records?: SelfTestSummary[];
  finalFocus: () => HTMLElement | true;
  collection: ReturnType<typeof useSelfTestCollection>;
}) {
  const { t } = useTranslation();
  const title = useRef<HTMLHeadingElement>(null);
  const device = useRef<HTMLSelectElement>(null);
  const releasePath = useRef<HTMLInputElement>(null);
  const {
    adb,
    offline,
    dragging,
    switchMode,
    path,
    usingOriginalPath,
    defaultDirectory,
    supportsDirectory,
    saveDirectory,
    changePath,
    pick,
    picking,
    targets,
    targetFile,
    prescan,
    prescanning,
    prescanError,
    retryPrescan,
    deliverableProgress,
    preflightPercent,
    setTargetFile,
    baselineOptions,
    baselineId,
    setBaselineId,
    cancelPreflight,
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
  const [more, setMore] = useState(false);
  const firstTarget = useRef<HTMLElement>(null);
  const waitingForTarget = offline && targets.length > 0 && !targetFile;
  const hasDetails = [
    draft.name,
    draft.modelCode,
    draft.otaVersion,
    draft.note,
  ].some((value) => value.trim());
  useEffect(() => {
    if (!open) setMore(false);
    else if (offline && !collecting && !picking) {
      if (targets.length) firstTarget.current?.focus();
      else releasePath.current?.focus();
    }
  }, [open, offline, targets.length, collecting, picking]);
  const location = path
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim();
  const isDefault = Boolean(defaultDirectory && location === defaultDirectory);
  const zipPath = /\.zip$/i.test(location);
  const PathIcon = zipPath ? FileArchive : FolderOpen;
  const canPin =
    supportsDirectory &&
    !zipPath &&
    (isDefault || /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+|\/)/.test(location));
  const savedFolder = folderName(defaultDirectory ?? "");
  const currentFolder = folderName(location);
  const distinctFolders = savedFolder !== currentFolder;
  const restoreLabel =
    distinctFolders && savedFolder.length <= 10
      ? t("selftest.pf.restoreNamed", { folder: savedFolder })
      : t("selftest.pf.restoreDefault");
  const replaceLabel =
    distinctFolders && currentFolder.length <= 10
      ? t("selftest.pf.replaceNamed", { folder: currentFolder })
      : t("selftest.pf.replace");
  const showPreference = Boolean(defaultDirectory || canPin);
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
        <Button
          variant="outline"
          size="sm"
          disabled={collecting || blocked || picking}
          onClick={() => {
            switchMode(true);
            onOpenChange(true);
          }}
        >
          <FolderCheck aria-hidden="true" />
          {t("selftest.pf.entry")}
        </Button>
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
          offline
            ? releasePath.current
            : type === "keyboard"
              ? device.current
              : title.current
        }
        finalFocus={finalFocus}
      >
        <DialogHeader>
          <DialogTitle
            ref={title}
            tabIndex={-1}
            className="workspace-dialog-title"
          >
            {t(offline ? "selftest.pf.title" : "selftest.newCollect")}
          </DialogTitle>
        </DialogHeader>
        <div className="selftest-collect-body">
          <fieldset
            className={
              offline && collecting ? "hidden" : "selftest-collect-fields"
            }
            disabled={collecting || picking}
          >
            <div className="flex gap-1 rounded-lg border bg-muted/50 p-1">
              {[false, true].map((mode) => (
                <Button
                  key={String(mode)}
                  size="sm"
                  className={
                    offline === mode
                      ? "flex-1 shadow-xs"
                      : "flex-1 text-muted-foreground hover:text-foreground"
                  }
                  variant={offline === mode ? "default" : "ghost"}
                  aria-pressed={offline === mode}
                  onClick={() => switchMode(mode)}
                >
                  {t(mode ? "selftest.pf.mode" : "selftest.pf.adb")}
                </Button>
              ))}
            </div>
            {offline ? (
              <div
                className={`grid min-w-0 gap-2 rounded-lg border border-dashed p-3 ${dragging ? "border-primary bg-primary/10 ring-2 ring-primary/30" : "bg-muted/20"}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    className="selftest-field-label"
                    htmlFor="preflight-path"
                  >
                    {t("selftest.pf.path")}
                  </label>
                  {usingOriginalPath && (
                    <Badge variant="secondary">
                      {t("selftest.pf.original")}
                    </Badge>
                  )}
                </div>
                <div className="relative min-w-0">
                  <PathIcon
                    aria-hidden="true"
                    className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    id="preflight-path"
                    ref={releasePath}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.nativeEvent.isComposing &&
                        !event.ctrlKey &&
                        !event.metaKey
                      ) {
                        event.preventDefault();
                        if (waitingForTarget) firstTarget.current?.focus();
                        else void run();
                      }
                    }}
                    spellCheck={false}
                    className="bg-background px-8 font-mono text-xs"
                    aria-describedby={
                      showPreference
                        ? "preflight-scope preflight-preference"
                        : "preflight-scope"
                    }
                    value={path}
                    onChange={(e) => changePath(e.target.value)}
                    placeholder={t("selftest.pf.placeholder")}
                  />
                  {path && (
                    <Button
                      className="absolute right-1 top-1/2 -translate-y-1/2"
                      aria-label={t("selftest.pf.clear")}
                      title={t("selftest.pf.clear")}
                      size="icon-xs"
                      variant="ghost"
                      onClick={() => {
                        changePath("");
                        releasePath.current?.focus();
                      }}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1 sm:gap-2 max-sm:[&>button]:px-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void pick(true)}
                  >
                    <FolderOpen aria-hidden="true" />
                    {t("selftest.pf.folder")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void pick(false)}
                  >
                    <FileArchive aria-hidden="true" />
                    {t("selftest.pf.file")}
                  </Button>
                </div>
                <p
                  id="preflight-scope"
                  className="text-xs leading-5 text-muted-foreground"
                  aria-live="polite"
                >
                  {t(
                    dragging
                      ? "selftest.pf.dropHere"
                      : zipPath
                        ? "selftest.pf.single"
                        : !location
                          ? "selftest.pf.chooseScope"
                          : "selftest.pf.directoryHint",
                  )}
                </p>
                {showPreference && (
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pt-0.5 text-xs text-muted-foreground">
                    <p
                      id="preflight-preference"
                      role="status"
                      className="min-w-0 flex-[1_1_13rem] leading-5 [overflow-wrap:anywhere]"
                    >
                      {defaultDirectory
                        ? t("selftest.pf.saved", { folder: savedFolder })
                        : t("selftest.pf.pinHint")}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {defaultDirectory && !isDefault && (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            changePath(defaultDirectory);
                            releasePath.current?.focus();
                          }}
                        >
                          {restoreLabel}
                        </Button>
                      )}
                      {canPin && (
                        <Button
                          size="xs"
                          variant="ghost"
                          className="bg-transparent text-primary hover:bg-primary/10"
                          onClick={() =>
                            void saveDirectory(isDefault ? null : path)
                          }
                        >
                          {isDefault
                            ? t("selftest.pf.unpin")
                            : defaultDirectory
                              ? replaceLabel
                              : t("selftest.pf.pin")}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
                {!targets.length && targetFile ? (
                  <div className="flex items-center gap-2 rounded-md border bg-background p-2 text-xs">
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {t("selftest.pf.reuse", { file: targetFile })}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => setTargetFile("")}
                    >
                      {t("selftest.pf.rescan")}
                    </Button>
                  </div>
                ) : null}
                <PreflightChecklist
                  hasPath={Boolean(location)}
                  prescan={prescan}
                  prescanning={prescanning}
                  prescanError={prescanError}
                  onRetryPrescan={retryPrescan}
                  collecting={collecting}
                  deliverableProgress={deliverableProgress}
                  preflightPercent={preflightPercent}
                  elapsedSeconds={elapsedSeconds}
                  targets={targets}
                  targetFile={targetFile}
                  onSelectTarget={setTargetFile}
                  firstTargetRef={firstTarget}
                />
                {error && (
                  <p role="alert" className="cal-region-error">
                    {error}
                  </p>
                )}
              </div>
            ) : (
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
            )}
            <div className="selftest-collector selftest-collector-primary">
              {offline ? (
                <Field
                  className="selftest-field-device"
                  label={t("selftest.pf.baseline")}
                >
                  {(() => {
                    const selectedBaseline =
                      baselineId && baselineId !== "__none__"
                        ? baselineOptions.find((r) => r.id === baselineId)
                        : undefined;
                    const selectedIdentity = selectedBaseline
                      ? parseRecordIdentity(selectedBaseline)
                      : null;
                    const emptyText =
                      baselineId === "__none__"
                        ? t("selftest.pf.none")
                        : t("selftest.pf.auto");
                    return (
                      <RecordBaselineMenu
                        selectedId={selectedBaseline?.id ?? null}
                        onSelect={(value) => setBaselineId(value)}
                        options={baselineOptions.map((r) => {
                          const identity = parseRecordIdentity(r);
                          return {
                            id: r.id,
                            primary: formatRecordPrimaryLabel(r),
                            meta: [identity.testType, identity.nonUserBuildType]
                              .filter(Boolean)
                              .join(" · "),
                            tooltip: identity.tooltip,
                            locked: Boolean(r.locked_baseline),
                            testType: identity.testType,
                            sourceKind: identity.sourceKind,
                            patchDate: identity.patch || undefined,
                            buildDate: identity.buildDate || undefined,
                            collectedDate: identity.collectedDate || undefined,
                            sortDate: r.collected_at,
                            searchText: `${r.model} ${r.model_code} ${r.build} ${r.id}`,
                            checkErrors: r.check_errors,
                            checkWarnings: r.check_warnings,
                          };
                        })}
                        extraOptions={[
                          {
                            value: "",
                            label: t("selftest.pf.auto"),
                            selected: !baselineId,
                          },
                          {
                            value: "__none__",
                            label: t("selftest.pf.none"),
                            selected: baselineId === "__none__",
                          },
                        ]}
                        emptyLabel={emptyText}
                        typeBadge={selectedIdentity?.testType}
                        primaryLabel={
                          selectedBaseline
                            ? formatRecordPrimaryLabel(selectedBaseline)
                            : null
                        }
                        dateLabel={
                          selectedIdentity
                            ? selectedIdentity.patch ||
                              selectedIdentity.buildDate ||
                              selectedIdentity.collectedDate
                            : null
                        }
                        dateKind={
                          selectedIdentity?.patch
                            ? "patch"
                            : selectedIdentity?.buildDate
                              ? "build"
                              : "collected"
                        }
                        dateTime={
                          selectedIdentity?.patch ||
                          selectedIdentity?.buildDate ||
                          selectedBaseline?.collected_at
                        }
                        ariaLabel={t("selftest.pf.baseline")}
                        title={selectedIdentity?.tooltip}
                        compact
                      />
                    );
                  })()}
                </Field>
              ) : (
                <Field
                  className="selftest-field-device"
                  label={t("selftest.deviceLabel")}
                >
                  <NativeSelect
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
                  </NativeSelect>
                </Field>
              )}
              <Field
                className="selftest-field-type"
                label={t("selftest.testType")}
              >
                <NativeSelect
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
                </NativeSelect>
              </Field>
            </div>
            {offline && (
              <Button
                variant="plain"
                size="plain"
                type="button"
                className="flex items-center gap-2 rounded-md px-2 py-2 text-left text-sm"
                aria-expanded={more}
                aria-controls="preflight-details"
                onClick={() => setMore(!more)}
              >
                <ChevronDown
                  size={15}
                  className={more ? "rotate-180" : ""}
                  aria-hidden="true"
                />
                {t("selftest.pf.details")}
                {hasDetails && !more && (
                  <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
                    {[draft.modelCode, draft.otaVersion, draft.name, draft.note]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                )}
              </Button>
            )}
            {open && (
              <ProjectAssociation
                key={offline ? "offline" : serial}
                records={records}
                identity={offline ? {} : (selectedDevice ?? {})}
                path={offline ? path : ""}
                value={draft.modelCode}
                onSelect={(code) => {
                  setDraft({ ...draft, modelCode: code });
                  setMore(true);
                }}
              />
            )}
            <div
              id="preflight-details"
              className={
                offline && !more
                  ? "hidden"
                  : "selftest-collector selftest-collector-secondary"
              }
            >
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
                  placeholder={t("selftest.project.placeholder")}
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
              {!offline && (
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
              )}
              <Field className="selftest-field-note" label={t("selftest.note")}>
                <Input
                  value={draft.note}
                  placeholder={t("selftest.notePlaceholder")}
                  onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                />
              </Field>
            </div>
            {!offline && deviceHint ? (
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
            {offline ? null : hasUnauthorized ? (
              <AdbEnableGuide mode="unauthorized" watching />
            ) : noDevices ? (
              <AdbEnableGuide mode="enable" collapsible />
            ) : null}
          </fieldset>
          {offline && collecting && (
            <div
              className="selftest-collect-progress grid gap-2 rounded-lg border bg-muted/25 p-3"
              role="status"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground">
                  {t("selftest.pf.running")}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {[
                    preflightPercent
                      ? `${preflightPercent.completed}/${preflightPercent.total}`
                      : null,
                    preflightPercent ? `${preflightPercent.percent}%` : null,
                    elapsedSeconds > 0
                      ? formatElapsedDuration(elapsedSeconds)
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              <Progress
                value={preflightPercent?.percent ?? null}
                size="md"
                tone="default"
                noBackwardTransition
              />
              <p
                className="truncate font-mono text-xs text-muted-foreground"
                title={path}
              >
                {targetFile || path}
              </p>
              {Object.keys(deliverableProgress).length > 0 ? (
                <ul className="grid grid-cols-2 gap-1 text-[11px] sm:grid-cols-3">
                  {Object.values(deliverableProgress).map((item) => (
                    <li
                      key={item.role}
                      className="flex min-w-0 items-center gap-1.5 rounded border border-border/60 bg-background/70 px-2 py-1"
                    >
                      {item.status === "ok" ? (
                        <Check
                          size={11}
                          className="shrink-0 text-emerald-600 dark:text-emerald-400"
                          aria-hidden="true"
                        />
                      ) : item.status === "checking" ? (
                        <Spinner />
                      ) : (
                        <Circle
                          size={7}
                          className="shrink-0 opacity-45"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate font-mono">{item.role}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
          {collecting && !offline ? (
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

          {error && !offline ? (
            <p role="alert" className="cal-region-error">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter className="selftest-collect-footer">
          <Button
            variant="outline"
            disabled={(collecting && !offline) || picking}
            onClick={() =>
              collecting ? void cancelPreflight() : onOpenChange(false)
            }
          >
            {t("selftest.cancel")}
          </Button>
          <Button
            disabled={!ready || busy || blocked}
            title={
              !ready && !offline ? t("selftest.runNeedsDevice") : undefined
            }
            onClick={() => void run()}
          >
            {collecting ? <Spinner /> : <Play aria-hidden="true" />}
            {t(
              collecting
                ? offline
                  ? "selftest.pf.running"
                  : "selftest.running"
                : offline
                  ? waitingForTarget
                    ? "selftest.pf.selectFirst"
                    : "selftest.pf.run"
                  : "selftest.run",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
