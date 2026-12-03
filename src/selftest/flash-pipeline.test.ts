import { beforeEach, describe, expect, it } from "vitest";
import type {
  FlashProgressEvent,
  FlashTarget,
  ResolvedFirmware,
} from "@/api/flash";
import { setLanguage } from "@/i18n";
import enLocale from "@/locales/en.json";
import zhCnLocale from "@/locales/zh-CN.json";
import { localizeFlashText } from "@/selftest/flash-i18n";
import {
  buildFlashAnticipation,
  buildFlashRunPlan,
} from "@/selftest/flash-pipeline";

function makeResolved(
  overrides: Partial<ResolvedFirmware> = {},
): ResolvedFirmware {
  return {
    inputPath: String.raw`D:\Firmware\V1.pac`,
    normalizedPath: String.raw`D:\Firmware\V1.pac`,
    isRemote: false,
    isArchive: false,
    engine: "unisoc",
    selectedFile: "V1.pac",
    summary: null,
    candidates: [],
    daPath: null,
    authPath: null,
    partitions: [],
    engineAvailable: true,
    engineHint: null,
    needsStaging: false,
    ...overrides,
  };
}

function makeTarget(overrides: Partial<FlashTarget> = {}): FlashTarget {
  return {
    id: "adb:DEV1",
    transport: "adb",
    label: "ADB · DEV1",
    serial: "DEV1",
    port: null,
    model: "Demo",
    product: "Demo",
    socVendor: "Unisoc",
    socModel: "T606",
    unlocked: true,
    userspace: false,
    compatibility: "recommended",
    score: 100,
    reasons: [],
    modePlan: {
      currentMode: "android_adb",
      requiredMode: "unisoc_download",
      transition: "automatic",
      commandHint: "adb reboot autodloader",
      instruction: "Will automatically run `adb reboot autodloader`.",
    },
    ...overrides,
  };
}

function makeEvent(overrides: Partial<FlashProgressEvent>): FlashProgressEvent {
  return {
    stage: "flashing",
    message: "",
    percent: null,
    logLine: null,
    ...overrides,
  };
}

beforeEach(async () => {
  await setLanguage("en");
});

describe("flash-pipeline", () => {
  it("handles UNISOC pre-launch without jumping to write prematurely", () => {
    const plan = buildFlashRunPlan({
      resolved: makeResolved({ engine: "unisoc" }),
      cachedHit: false,
      selectedTarget: makeTarget(),
      selectedTargetId: "adb:DEV1",
      manualPort: "",
      autoEnterMode: true,
      mtkRebootMode: "preloader",
      reset: true,
      waitAdb: false,
      autoCapture: false,
      batchMode: false,
      batchTargets: [],
      continueOnError: true,
    });
    expect(plan).not.toBeNull();

    const pacVerify = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "verifying",
        substage: "pac_verify",
        message: "Verifying PAC checksums…",
      }),
      0,
    );
    expect(pacVerify?.steps.map((s) => s.id)).toEqual([
      "enter_mode",
      "connect",
      "write",
    ]);
    expect(pacVerify?.activeStepId).toBe("enter_mode");
    expect(pacVerify?.maxStepReached).toBe(0);

    const prelaunch = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "flashing",
        substage: "prelaunch_tool",
        message: "Starting UNISOC PAC on auto USB…",
      }),
      pacVerify!.maxStepReached,
    );
    expect(prelaunch?.activeStepId).toBe("enter_mode");

    const loadPac = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "staging",
        substage: "vendor_load_pac",
        message: "Loading PAC image…",
      }),
      prelaunch!.maxStepReached,
    );
    expect(loadPac?.steps.map((s) => s.id)).toEqual([
      "enter_mode",
      "connect",
      "write",
    ]);
    expect(loadPac?.activeStepId).toBe("enter_mode");

    const reboot = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "rebooting",
        substage: "adb_reboot",
        message: "Rebooting DEV1 to UNISOC download mode…",
      }),
      loadPac!.maxStepReached,
    );
    expect(reboot?.activeStepId).toBe("enter_mode");
    expect(reboot?.expectation).toContain("brief USB disconnect is normal");

    const fdl = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "flashing",
        substage: "brom_handshake",
        message: "Connecting (FDL1)…",
      }),
      reboot!.maxStepReached,
    );
    expect(fdl?.activeStepId).toBe("connect");
    expect(fdl?.stepStates.enter_mode).toBe("done");

    const writing = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "flashing",
        substage: "partition_write",
        percent: 42,
        message: "Writing firmware · 42%",
      }),
      fdl!.maxStepReached,
    );
    expect(writing?.activeStepId).toBe("write");
    expect(writing?.upNext).toBe("Reboot device automatically");
    expect(writing?.expectation).toContain("Keep USB connected");
  });

  it("prevents backward flicker on MTK when percent drops to null between partitions", () => {
    const plan = buildFlashRunPlan({
      resolved: makeResolved({ engine: "mtk_v5" }),
      cachedHit: false,
      selectedTarget: makeTarget({
        socVendor: "MediaTek",
        modePlan: {
          currentMode: "android_adb",
          requiredMode: "mtk_vcom",
          transition: "automatic",
          commandHint: "adb reboot",
          instruction: "Auto reboot",
        },
      }),
      selectedTargetId: "adb:DEV1",
      manualPort: "",
      autoEnterMode: true,
      mtkRebootMode: "preloader",
      reset: true,
      waitAdb: true,
      autoCapture: true,
      batchMode: false,
      batchTargets: [],
      continueOnError: true,
    });

    const writing1 = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "flashing",
        substage: "partition_write",
        percent: 55,
        message: "Writing boot · 55% of this image",
      }),
      0,
    );
    expect(writing1?.activeStepId).toBe("write");
    expect(writing1?.upNext).toBe(
      "Reboot device, reconnect ADB, and open Self-Test",
    );

    const nextPartitionNull = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "flashing",
        percent: null,
        message: "Writing system…",
      }),
      writing1!.maxStepReached,
    );
    expect(nextPartitionNull?.activeStepId).toBe("write");
    expect(nextPartitionNull?.stepStates.connect).toBe("done");
  });

  it("surfaces manual download action cue for manual MTK mode", () => {
    const plan = buildFlashRunPlan({
      resolved: makeResolved({ engine: "mtk_v6" }),
      cachedHit: false,
      selectedTarget: makeTarget({
        socVendor: "MediaTek",
        modePlan: {
          currentMode: "android_adb",
          requiredMode: "mtk_vcom",
          transition: "manual_required",
          commandHint: null,
          instruction: "Manual",
        },
      }),
      selectedTargetId: "adb:DEV1",
      manualPort: "",
      autoEnterMode: true,
      mtkRebootMode: "manual",
      reset: false,
      waitAdb: true,
      autoCapture: true,
      batchMode: false,
      batchTargets: [],
      continueOnError: true,
    });

    expect(plan?.waitAdb).toBe(false);
    expect(plan?.autoCapture).toBe(false);

    const waiting = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "waiting_port",
        actionRequired: "enter_download_mode",
        message: "Waiting for MediaTek VCOM / PreLoader COM port…",
      }),
      0,
    );
    expect(waiting?.steps.map((s) => s.id)).toEqual([
      "enter_mode",
      "connect",
      "write",
    ]);
    expect(waiting?.steps[0]?.label).toBe("Wait port");
    expect(waiting?.actionRequired).toContain("Power off the device");

    const writing = buildFlashAnticipation(
      plan,
      makeEvent({
        stage: "flashing",
        substage: "partition_write",
        percent: 30,
        message: "Writing super · 30% of this image",
      }),
      waiting!.maxStepReached,
    );
    expect(writing?.upNext).toContain("Finish without rebooting");
  });

  it("adapts Fastboot bootloader -> Fastbootd vs already-ready Fastboot", () => {
    const bootloaderPlan = buildFlashRunPlan({
      resolved: makeResolved({ engine: "fastboot" }),
      cachedHit: false,
      selectedTarget: makeTarget({
        id: "fastboot:FB1",
        transport: "fastboot",
        modePlan: {
          currentMode: "fastboot_bootloader",
          requiredMode: "fastbootd",
          transition: "automatic",
          commandHint: "fastboot reboot fastboot",
          instruction: "Switch to Fastbootd",
        },
      }),
      selectedTargetId: "fastboot:FB1",
      manualPort: "",
      autoEnterMode: true,
      mtkRebootMode: "preloader",
      reset: true,
      waitAdb: false,
      autoCapture: false,
      batchMode: false,
      batchTargets: [],
      continueOnError: true,
    });

    const switching = buildFlashAnticipation(
      bootloaderPlan,
      makeEvent({
        stage: "rebooting",
        substage: "fastbootd_switch",
        message: "Switching FB1 to Fastbootd…",
      }),
      0,
    );
    expect(switching?.steps.map((s) => s.id)).toEqual(["enter_mode", "write"]);
    expect(switching?.upNext).toBe(
      "Switch to Fastbootd, then write partitions",
    );

    const readyPlan = buildFlashRunPlan({
      resolved: makeResolved({ engine: "fastboot" }),
      cachedHit: false,
      selectedTarget: makeTarget({
        id: "fastboot:FB2",
        transport: "fastboot",
        modePlan: {
          currentMode: "fastbootd",
          requiredMode: "fastbootd",
          transition: "already_ready",
          commandHint: null,
          instruction: "Ready",
        },
      }),
      selectedTargetId: "fastboot:FB2",
      manualPort: "",
      autoEnterMode: true,
      mtkRebootMode: "preloader",
      reset: true,
      waitAdb: true,
      autoCapture: false,
      batchMode: false,
      batchTargets: [],
      continueOnError: true,
    });

    const preview = buildFlashAnticipation(readyPlan, null, 0);
    expect(preview?.steps.map((s) => s.id)).toEqual(["write", "post_flash"]);

    const adbUnauth = buildFlashAnticipation(
      readyPlan,
      makeEvent({
        stage: "waiting_adb",
        substage: "adb_unauthorized",
        actionRequired: "approve_usb_debugging",
        message: "ADB device FB2 detected (unauthorized)",
      }),
      1,
    );
    expect(adbUnauth?.activeStepId).toBe("post_flash");
    expect(adbUnauth?.actionRequired).toContain("Approve the USB debugging");
  });

  it("includes prepare step for remote/archive/cached firmware and transitions cleanly", () => {
    const archivePlan = buildFlashRunPlan({
      resolved: makeResolved({
        isRemote: true,
        isArchive: true,
        needsStaging: true,
      }),
      cachedHit: false,
      selectedTarget: makeTarget(),
      selectedTargetId: "adb:DEV1",
      manualPort: "",
      autoEnterMode: true,
      mtkRebootMode: "preloader",
      reset: true,
      waitAdb: false,
      autoCapture: false,
      batchMode: false,
      batchTargets: [],
      continueOnError: true,
    });

    const staging = buildFlashAnticipation(
      archivePlan,
      makeEvent({
        stage: "staging",
        percent: 25,
        message: "Staging firmware locally…",
      }),
      0,
    );
    expect(staging?.steps.map((s) => s.id)).toEqual([
      "prepare",
      "enter_mode",
      "connect",
      "write",
    ]);
    expect(staging?.activeStepId).toBe("prepare");
    expect(staging?.upNext).toBe("Extract firmware archive");

    const extracting = buildFlashAnticipation(
      archivePlan,
      makeEvent({
        stage: "extracting",
        percent: 60,
        message: "Extracting firmware archive…",
      }),
      staging!.maxStepReached,
    );
    expect(extracting?.activeStepId).toBe("prepare");
    expect(extracting?.upNext).toBe("Auto-reboot device into download mode");
  });

  it("tracks batch target lookahead and stops remaining items when continueOnError is false", () => {
    const batchPlan = buildFlashRunPlan({
      resolved: makeResolved({ engine: "unisoc" }),
      cachedHit: false,
      selectedTarget: null,
      selectedTargetId: "auto",
      manualPort: "",
      autoEnterMode: true,
      mtkRebootMode: "preloader",
      reset: true,
      waitAdb: false,
      autoCapture: false,
      batchMode: true,
      batchTargets: [
        { id: "adb:D1", label: "Phone A" },
        { id: "adb:D2", label: "Phone B" },
        { id: "adb:D3", label: "Phone C" },
      ],
      continueOnError: false,
    });

    const startTarget1 = buildFlashAnticipation(
      batchPlan,
      makeEvent({
        stage: "flashing",
        substage: "batch_target_start",
        percent: 0,
        targetId: "adb:D1",
        targetIndex: 1,
        targetTotal: 3,
        message: "Starting target 1/3: Phone A",
      }),
      0,
    );
    expect(startTarget1?.activeStepId).toBe("enter_mode");
    expect(startTarget1?.maxStepReached).toBe(0);
    expect(startTarget1?.batchLookahead?.currentIndex).toBe(1);
    expect(startTarget1?.batchLookahead?.nextLabel).toBe("Phone B");

    const failedTarget1 = buildFlashAnticipation(
      batchPlan,
      makeEvent({
        stage: "done",
        substage: "target_failed",
        percent: 33,
        targetId: "adb:D1",
        targetIndex: 1,
        targetTotal: 3,
        message: "Target 1/3 failed: Phone A",
      }),
      1,
    );
    expect(failedTarget1?.batchLookahead?.nextLabel).toBeNull();
    expect(failedTarget1?.batchLookahead?.items.map((i) => i.state)).toEqual([
      "failed",
      "skipped",
      "skipped",
    ]);
  });

  it("keeps en.json and zh-CN.json in 100% key parity and localizes new stage messages", async () => {
    const enKeys = Object.keys(enLocale).sort();
    const zhKeys = Object.keys(zhCnLocale).sort();
    expect(zhKeys).toEqual(enKeys);

    await setLanguage("zh-CN");
    expect(localizeFlashText("Starting UNISOC PAC on auto USB…")).toBe(
      "正在启动 UNISOC PAC（auto USB）…",
    );
    expect(localizeFlashText("Writing boot · 45% of this image")).toBe(
      "正在写入 boot · 当前镜像 45%",
    );
    expect(localizeFlashText("Flashing system (2/5)…")).toBe(
      "正在刷写 system（2/5）…",
    );
    expect(localizeFlashText("Waiting for ADB device after reboot…")).toBe(
      "正在等待设备重启后连接 ADB…",
    );
  });
});
