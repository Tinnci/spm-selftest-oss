import type {
  BatchTargetOutcome,
  DeviceMode,
  FlashEngine,
  FlashProgressEvent,
  FlashTarget,
  ModeTransition,
  MtkRebootMode,
  ResolvedFirmware,
  TargetTransport,
} from "@/api/flash";
import { t } from "@/i18n";

export type FlashPipelineStepId =
  "prepare" | "enter_mode" | "connect" | "write" | "post_flash";

export type FlashPipelineStepState =
  "done" | "active" | "upcoming" | "error" | "cancelled";

export type FlashPipelineStep = {
  id: FlashPipelineStepId;
  label: string;
  state: FlashPipelineStepState;
};

export type FlashBatchTargetRef = {
  id: string;
  label: string;
};

export type FlashRunPlan = {
  engine: FlashEngine;
  needsStaging: boolean;
  isArchive: boolean;
  cachedHit: boolean;
  targetTransport: TargetTransport | "auto";
  currentMode: DeviceMode | null;
  requiredMode: DeviceMode | null;
  modeTransition: ModeTransition | null;
  autoEnterMode: boolean;
  mtkRebootMode: MtkRebootMode;
  reset: boolean;
  waitAdb: boolean;
  autoCapture: boolean;
  portLabel: string | null;
  batchTargets: FlashBatchTargetRef[];
  continueOnError: boolean;
};

export type FlashBatchLookahead = {
  currentIndex: number;
  total: number;
  currentTargetId: string | null;
  currentLabel: string | null;
  nextLabel: string | null;
  continueOnError: boolean;
  items: Array<{
    id: string;
    label: string;
    state: "passed" | "failed" | "active" | "skipped" | "pending";
  }>;
};

export type FlashAnticipation = {
  headline: string;
  steps: FlashPipelineStep[];
  stepStates: Partial<Record<FlashPipelineStepId, FlashPipelineStepState>>;
  activeStepId: FlashPipelineStepId | null;
  maxStepReached: number;
  upNext: string | null;
  expectation: string | null;
  actionRequired: string | null;
  batchLookahead: FlashBatchLookahead | null;
  previewSummary: string[];
};

const NON_WRITE_FLASHING_SUBSTAGES = new Set([
  "batch_target_start",
  "prelaunch_tool",
  "vendor_load_pac",
  "target_failed",
]);

const CONNECT_SUBSTAGES = new Set(["brom_handshake", "da_load", "nv_backup"]);

function isMtkEngine(engine: FlashEngine): boolean {
  return engine === "mtk_v5" || engine === "mtk_v6";
}

function isManualEntry(plan: FlashRunPlan): boolean {
  if (plan.batchTargets.length > 0) {
    return isMtkEngine(plan.engine) && plan.mtkRebootMode === "manual";
  }
  if (plan.targetTransport === "auto") return true;
  if (plan.modeTransition === "manual_required") return true;
  if (plan.targetTransport === "adb" && !plan.autoEnterMode) return true;
  if (isMtkEngine(plan.engine) && plan.mtkRebootMode === "manual") {
    return plan.modeTransition !== "already_ready";
  }
  return false;
}

function isAutoRebootEntry(plan: FlashRunPlan): boolean {
  if (isManualEntry(plan)) return false;
  if (plan.modeTransition === "automatic") return true;
  return plan.targetTransport === "adb" && plan.autoEnterMode;
}

function isFastbootdSwitch(plan: FlashRunPlan): boolean {
  return (
    plan.engine === "fastboot" &&
    plan.requiredMode === "fastbootd" &&
    plan.currentMode === "fastboot_bootloader"
  );
}

export function buildFlashRunPlan(params: {
  resolved: ResolvedFirmware;
  cachedHit: boolean;
  selectedTarget: FlashTarget | null;
  selectedTargetId: string;
  manualPort: string;
  autoEnterMode: boolean;
  mtkRebootMode: MtkRebootMode;
  reset: boolean;
  waitAdb: boolean;
  autoCapture: boolean;
  batchMode: boolean;
  batchTargets: FlashBatchTargetRef[];
  continueOnError: boolean;
}): FlashRunPlan | null {
  const { resolved } = params;
  if (!resolved.engine) return null;

  const trimmedPort = params.manualPort.trim();
  const parsedPort = trimmedPort ? Number(trimmedPort) : null;
  const effectivePort =
    parsedPort && Number.isFinite(parsedPort) && parsedPort > 0
      ? parsedPort
      : (params.selectedTarget?.port ?? null);

  const targetTransport: TargetTransport | "auto" = params.batchMode
    ? "adb"
    : effectivePort && !params.selectedTarget
      ? "com_port"
      : params.selectedTargetId === "auto" || !params.selectedTarget
        ? "auto"
        : params.selectedTarget.transport;

  const effectiveWaitAdb = params.reset && params.waitAdb;

  return {
    engine: resolved.engine,
    needsStaging: resolved.needsStaging,
    isArchive: resolved.isArchive,
    cachedHit: params.cachedHit,
    targetTransport,
    currentMode: params.selectedTarget?.modePlan.currentMode ?? null,
    requiredMode: params.selectedTarget?.modePlan.requiredMode ?? null,
    modeTransition: params.selectedTarget?.modePlan.transition ?? null,
    autoEnterMode: params.autoEnterMode,
    mtkRebootMode: params.mtkRebootMode,
    reset: params.reset,
    waitAdb: effectiveWaitAdb,
    autoCapture: !params.batchMode && effectiveWaitAdb && params.autoCapture,
    portLabel: effectivePort ? `COM${effectivePort}` : null,
    batchTargets: params.batchMode ? params.batchTargets : [],
    continueOnError: params.continueOnError,
  };
}

function buildStepList(
  plan: FlashRunPlan,
  stageEvent: FlashProgressEvent | null,
): Array<{ id: FlashPipelineStepId; label: string }> {
  const steps: Array<{ id: FlashPipelineStepId; label: string }> = [];
  const substage = stageEvent?.substage ?? null;

  const needsPrepare =
    plan.needsStaging ||
    plan.isArchive ||
    plan.cachedHit ||
    ((stageEvent?.stage === "staging" || stageEvent?.stage === "extracting") &&
      substage !== "vendor_load_pac");

  if (needsPrepare) {
    steps.push({ id: "prepare", label: t("directFlash.step.prepare") });
  }

  const alreadyReady =
    plan.batchTargets.length === 0 &&
    plan.modeTransition === "already_ready" &&
    plan.targetTransport !== "auto" &&
    !isManualEntry(plan);

  const runtimeNeedsEnterMode =
    stageEvent?.stage === "waiting_port" ||
    (stageEvent?.stage === "rebooting" && substage !== "post_flash_reboot") ||
    substage === "adb_reboot" ||
    substage === "fastbootd_switch";

  if (!alreadyReady || runtimeNeedsEnterMode) {
    steps.push({
      id: "enter_mode",
      label: isManualEntry(plan)
        ? t("directFlash.step.waitPort")
        : t("directFlash.step.enterMode"),
    });
  }

  if (plan.engine !== "fastboot") {
    steps.push({ id: "connect", label: t("directFlash.step.connect") });
  }

  steps.push({ id: "write", label: t("directFlash.step.write") });

  const needsPostFlash =
    (plan.reset && plan.waitAdb) ||
    stageEvent?.stage === "waiting_adb" ||
    substage === "adb_unauthorized";

  if (needsPostFlash) {
    steps.push({
      id: "post_flash",
      label: t("directFlash.step.reconnectAdb"),
    });
  }

  return steps;
}

function findStepIndex(
  steps: Array<{ id: FlashPipelineStepId }>,
  id: FlashPipelineStepId,
): number {
  return steps.findIndex((step) => step.id === id);
}

function firstTargetStepIndex(
  steps: Array<{ id: FlashPipelineStepId }>,
): number {
  const enterIdx = findStepIndex(steps, "enter_mode");
  if (enterIdx >= 0) return enterIdx;
  const connectIdx = findStepIndex(steps, "connect");
  if (connectIdx >= 0) return connectIdx;
  const writeIdx = findStepIndex(steps, "write");
  return writeIdx >= 0 ? writeIdx : 0;
}

function rawStepIndexForEvent(
  steps: Array<{ id: FlashPipelineStepId }>,
  stageEvent: FlashProgressEvent,
): { index: number; advanceMax: boolean } {
  const { stage, substage, percent } = stageEvent;

  if (substage === "target_failed") {
    return { index: -1, advanceMax: false };
  }

  if (substage === "batch_target_start") {
    return { index: firstTargetStepIndex(steps), advanceMax: false };
  }

  if (substage === "prelaunch_tool" || substage === "vendor_load_pac") {
    const enterIdx = findStepIndex(steps, "enter_mode");
    if (enterIdx >= 0) return { index: enterIdx, advanceMax: true };
    const connectIdx = findStepIndex(steps, "connect");
    if (connectIdx >= 0) return { index: connectIdx, advanceMax: true };
    const prepIdx = findStepIndex(steps, "prepare");
    if (prepIdx >= 0) return { index: prepIdx, advanceMax: true };
    return { index: 0, advanceMax: false };
  }

  if (substage === "pac_verify") {
    const prepIdx = findStepIndex(steps, "prepare");
    if (prepIdx >= 0) return { index: prepIdx, advanceMax: true };
    const enterIdx = findStepIndex(steps, "enter_mode");
    if (enterIdx >= 0) return { index: enterIdx, advanceMax: true };
    return { index: 0, advanceMax: false };
  }

  if (substage === "adb_reboot" || substage === "fastbootd_switch") {
    const enterIdx = findStepIndex(steps, "enter_mode");
    if (enterIdx >= 0) return { index: enterIdx, advanceMax: true };
  }

  if (substage && CONNECT_SUBSTAGES.has(substage)) {
    const connectIdx = findStepIndex(steps, "connect");
    if (connectIdx >= 0) return { index: connectIdx, advanceMax: true };
  }

  if (substage === "partition_write" || substage === "post_flash_reboot") {
    const writeIdx = findStepIndex(steps, "write");
    return { index: Math.max(0, writeIdx), advanceMax: true };
  }

  if (substage === "adb_unauthorized") {
    const postIdx = findStepIndex(steps, "post_flash");
    if (postIdx >= 0) return { index: postIdx, advanceMax: true };
  }

  switch (stage) {
    case "resolving":
    case "staging":
    case "extracting": {
      const prepIdx = findStepIndex(steps, "prepare");
      return { index: prepIdx >= 0 ? prepIdx : 0, advanceMax: true };
    }
    case "rebooting":
    case "waiting_port": {
      const enterIdx = findStepIndex(steps, "enter_mode");
      if (enterIdx >= 0) return { index: enterIdx, advanceMax: true };
      const connectIdx = findStepIndex(steps, "connect");
      if (connectIdx >= 0) return { index: connectIdx, advanceMax: true };
      return { index: 0, advanceMax: true };
    }
    case "flashing": {
      if (
        percent !== null &&
        (!substage || !NON_WRITE_FLASHING_SUBSTAGES.has(substage))
      ) {
        const writeIdx = findStepIndex(steps, "write");
        return { index: Math.max(0, writeIdx), advanceMax: true };
      }
      const connectIdx = findStepIndex(steps, "connect");
      if (connectIdx >= 0) return { index: connectIdx, advanceMax: true };
      const writeIdx = findStepIndex(steps, "write");
      return { index: Math.max(0, writeIdx), advanceMax: true };
    }
    case "verifying": {
      const writeIdx = findStepIndex(steps, "write");
      return { index: Math.max(0, writeIdx), advanceMax: true };
    }
    case "waiting_adb": {
      const postIdx = findStepIndex(steps, "post_flash");
      return {
        index: postIdx >= 0 ? postIdx : steps.length - 1,
        advanceMax: true,
      };
    }
    case "done": {
      return { index: steps.length, advanceMax: true };
    }
  }
}

function buildHeadline(
  plan: FlashRunPlan,
  stageEvent: FlashProgressEvent | null,
  activeStepId: FlashPipelineStepId | null,
  portLabel: string | null,
): string {
  const substage = stageEvent?.substage ?? null;
  if (stageEvent?.stage === "rebooting" || substage === "post_flash_reboot") {
    return t("directFlash.phase.rebooting");
  }
  if (stageEvent?.stage === "verifying") {
    return t("directFlash.phase.verifying");
  }
  if (stageEvent?.stage === "waiting_port") {
    return portLabel
      ? t("directFlash.phase.waitingPort", { port: portLabel })
      : t("directFlash.phase.waitingPortGeneric");
  }
  switch (activeStepId) {
    case "prepare":
      return t("directFlash.phase.preparing");
    case "enter_mode":
      return isManualEntry(plan)
        ? portLabel
          ? t("directFlash.phase.waitingPort", { port: portLabel })
          : t("directFlash.phase.waitingPortGeneric")
        : t("directFlash.phase.rebooting");
    case "connect":
      return t("directFlash.phase.connecting");
    case "write":
      return t("directFlash.phase.writing");
    case "post_flash":
      return t("directFlash.phase.checkingAndroid");
    default:
      return t("directFlash.phase.preparing");
  }
}

function buildUpNext(
  plan: FlashRunPlan,
  stageEvent: FlashProgressEvent | null,
  activeStepId: FlashPipelineStepId | null,
): string | null {
  if (!stageEvent || !activeStepId) return null;
  if (stageEvent.stage === "done" && stageEvent.substage !== "target_failed") {
    return null;
  }

  switch (activeStepId) {
    case "prepare": {
      if (stageEvent.stage === "staging" && plan.isArchive) {
        return t("directFlash.upNext.extract");
      }
      if (isFastbootdSwitch(plan)) {
        return t("directFlash.upNext.switchFastbootd");
      }
      if (isManualEntry(plan)) {
        return t("directFlash.upNext.manualConnect");
      }
      if (isAutoRebootEntry(plan)) {
        return t("directFlash.upNext.autoReboot");
      }
      return t("directFlash.upNext.connectAndWrite");
    }
    case "enter_mode": {
      if (isFastbootdSwitch(plan)) {
        return t("directFlash.upNext.switchFastbootd");
      }
      return plan.engine === "fastboot"
        ? t("directFlash.upNext.write")
        : t("directFlash.upNext.connectAndWrite");
    }
    case "connect":
      return t("directFlash.upNext.write");
    case "write": {
      if (plan.reset && plan.waitAdb && plan.autoCapture) {
        return t("directFlash.upNext.rebootAdbCapture");
      }
      if (plan.reset && plan.waitAdb) {
        return t("directFlash.upNext.rebootAndAdb");
      }
      if (plan.reset) {
        return t("directFlash.upNext.rebootOnly");
      }
      return t("directFlash.upNext.finishNoReboot");
    }
    case "post_flash":
      return plan.autoCapture
        ? t("directFlash.upNext.openCapture")
        : t("directFlash.upNext.finish");
  }
}

function buildCues(
  plan: FlashRunPlan,
  stageEvent: FlashProgressEvent | null,
  activeStepId: FlashPipelineStepId | null,
): { actionRequired: string | null; expectation: string | null } {
  if (!stageEvent) {
    return { actionRequired: null, expectation: null };
  }

  if (stageEvent.actionRequired === "enter_download_mode") {
    return {
      actionRequired: t("directFlash.action.enterDownloadMode"),
      expectation: null,
    };
  }

  if (
    stageEvent.actionRequired === "approve_usb_debugging" ||
    stageEvent.substage === "adb_unauthorized"
  ) {
    return {
      actionRequired: t("directFlash.action.approveUsbDebugging"),
      expectation: null,
    };
  }

  if (stageEvent.stage === "waiting_port" && isManualEntry(plan)) {
    return {
      actionRequired: t("directFlash.action.enterDownloadMode"),
      expectation: null,
    };
  }

  if (
    activeStepId === "enter_mode" &&
    (isAutoRebootEntry(plan) ||
      stageEvent.stage === "rebooting" ||
      stageEvent.substage === "adb_reboot" ||
      stageEvent.substage === "fastbootd_switch")
  ) {
    return {
      actionRequired: null,
      expectation: t("directFlash.expect.autoReboot"),
    };
  }

  if (activeStepId === "connect" || activeStepId === "write") {
    return {
      actionRequired: null,
      expectation: t("directFlash.expect.keepUsb"),
    };
  }

  if (activeStepId === "post_flash") {
    return {
      actionRequired: null,
      expectation: t("directFlash.expect.waitAdb"),
    };
  }

  return { actionRequired: null, expectation: null };
}

function buildBatchLookahead(
  plan: FlashRunPlan,
  stageEvent: FlashProgressEvent | null,
  batchOutcomes: BatchTargetOutcome[],
): FlashBatchLookahead | null {
  if (plan.batchTargets.length === 0) return null;

  const total = stageEvent?.targetTotal ?? plan.batchTargets.length;
  const activeId = stageEvent?.targetId ?? null;
  const indexById = activeId
    ? plan.batchTargets.findIndex((item) => item.id === activeId)
    : -1;
  const currentIndex =
    stageEvent?.targetIndex && stageEvent.targetIndex > 0
      ? stageEvent.targetIndex
      : indexById >= 0
        ? indexById + 1
        : Math.min(plan.batchTargets.length, batchOutcomes.length + 1);

  const zeroIndex = Math.max(0, currentIndex - 1);
  const currentTarget = plan.batchTargets[zeroIndex] ?? null;
  const nextTarget = plan.batchTargets[zeroIndex + 1] ?? null;

  const outcomeMap = new Map(
    batchOutcomes.map((item) => [item.targetId, item.status]),
  );
  const hasFailure =
    batchOutcomes.some((item) => item.status === "failed") ||
    stageEvent?.substage === "target_failed";
  const stoppedAfterFailure = !plan.continueOnError && hasFailure;

  const items = plan.batchTargets.map((target, idx) => {
    const outcome = outcomeMap.get(target.id);
    if (outcome === "passed") {
      return { id: target.id, label: target.label, state: "passed" as const };
    }
    if (outcome === "failed") {
      return { id: target.id, label: target.label, state: "failed" as const };
    }
    if (idx === zeroIndex && stageEvent?.substage === "target_failed") {
      return { id: target.id, label: target.label, state: "failed" as const };
    }
    if (idx < zeroIndex) {
      return { id: target.id, label: target.label, state: "passed" as const };
    }
    if (idx === zeroIndex) {
      return { id: target.id, label: target.label, state: "active" as const };
    }
    if (stoppedAfterFailure) {
      return { id: target.id, label: target.label, state: "skipped" as const };
    }
    return { id: target.id, label: target.label, state: "pending" as const };
  });

  return {
    currentIndex,
    total,
    currentTargetId: currentTarget?.id ?? activeId,
    currentLabel: currentTarget?.label ?? null,
    nextLabel: stoppedAfterFailure ? null : (nextTarget?.label ?? null),
    continueOnError: plan.continueOnError,
    items,
  };
}

function buildPreviewSummary(plan: FlashRunPlan): string[] {
  const summary: string[] = [];
  if (isAutoRebootEntry(plan)) {
    summary.push(t("directFlash.previewSummary.autoReboot"));
  } else if (isManualEntry(plan)) {
    summary.push(t("directFlash.previewSummary.manualMode"));
  } else {
    summary.push(t("directFlash.previewSummary.readyDirect"));
  }

  if (plan.reset && plan.waitAdb) {
    summary.push(t("directFlash.previewSummary.rebootAndAdb"));
  } else if (plan.reset) {
    summary.push(t("directFlash.previewSummary.rebootOnly"));
  } else {
    summary.push(t("directFlash.previewSummary.noReboot"));
  }

  if (plan.autoCapture) {
    summary.push(t("directFlash.previewSummary.autoCapture"));
  }
  return summary;
}

export function buildFlashAnticipation(
  plan: FlashRunPlan | null,
  stageEvent: FlashProgressEvent | null,
  maxStepReached = 0,
  options?: {
    batchOutcomes?: BatchTargetOutcome[];
    portLabel?: string | null;
    terminalState?: "error" | "cancelled" | null;
  },
): FlashAnticipation | null {
  if (!plan) return null;

  const baseSteps = buildStepList(plan, stageEvent);
  const clampedPrev = Math.max(0, Math.min(maxStepReached, baseSteps.length));

  if (!stageEvent) {
    const steps: FlashPipelineStep[] = baseSteps.map((step) => ({
      ...step,
      state: "upcoming",
    }));
    const stepStates: Partial<
      Record<FlashPipelineStepId, FlashPipelineStepState>
    > = {};
    for (const step of steps) {
      stepStates[step.id] = step.state;
    }
    return {
      headline: t("directFlash.attemptIdleHeadline"),
      steps,
      stepStates,
      activeStepId: null,
      maxStepReached: 0,
      upNext: null,
      expectation: null,
      actionRequired: null,
      batchLookahead: buildBatchLookahead(
        plan,
        null,
        options?.batchOutcomes ?? [],
      ),
      previewSummary: buildPreviewSummary(plan),
    };
  }

  const raw = rawStepIndexForEvent(baseSteps, stageEvent);
  const effectiveIndex =
    raw.index < 0
      ? Math.min(clampedPrev, baseSteps.length - 1)
      : raw.advanceMax
        ? Math.max(clampedPrev, raw.index)
        : Math.max(0, Math.min(raw.index, baseSteps.length - 1));

  const nextMaxStepReached = raw.advanceMax
    ? Math.max(clampedPrev, raw.index)
    : clampedPrev;

  const isCompleted =
    stageEvent.stage === "done" && stageEvent.substage !== "target_failed";
  const terminalState = options?.terminalState ?? null;

  const steps: FlashPipelineStep[] = baseSteps.map((step, idx) => {
    if (isCompleted) {
      return { ...step, state: "done" };
    }
    if (idx < effectiveIndex) {
      return { ...step, state: "done" };
    }
    if (idx === effectiveIndex) {
      return {
        ...step,
        state:
          terminalState === "error"
            ? "error"
            : terminalState === "cancelled"
              ? "cancelled"
              : "active",
      };
    }
    return { ...step, state: "upcoming" };
  });

  const stepStates: Partial<
    Record<FlashPipelineStepId, FlashPipelineStepState>
  > = {};
  for (const step of steps) {
    stepStates[step.id] = step.state;
  }

  const activeStepId = isCompleted ? null : (steps[effectiveIndex]?.id ?? null);
  const cues = buildCues(plan, stageEvent, activeStepId);

  return {
    headline: buildHeadline(
      plan,
      stageEvent,
      activeStepId,
      options?.portLabel ?? plan.portLabel,
    ),
    steps,
    stepStates,
    activeStepId,
    maxStepReached: nextMaxStepReached,
    upNext: buildUpNext(plan, stageEvent, activeStepId),
    expectation: cues.expectation,
    actionRequired: cues.actionRequired,
    batchLookahead: buildBatchLookahead(
      plan,
      stageEvent,
      options?.batchOutcomes ?? [],
    ),
    previewSummary: buildPreviewSummary(plan),
  };
}
