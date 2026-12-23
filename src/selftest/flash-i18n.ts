import {
  parseFirmwareDownloadError,
  type FirmwareDownloadProgress,
} from "@/api/flash";
import { t } from "@/i18n";

const EXACT_MAP: Record<string, string> = {
  "Inspect a firmware path first to see the required download mode and recommended target.":
    "flashCore.guidance.inspectFirst",
  "UNISOC PAC requires Download Mode (SPRD U2S Diag COM port). Connect an ADB-authorized UNISOC device to switch automatically via `adb reboot autodloader`, or power off and hold the download key while plugging in USB.":
    "flashCore.guidance.unisoc",
  "MediaTek Scatter/XML requires BROM / PreLoader VCOM mode. Connect an ADB-authorized MediaTek device to reboot automatically into PreLoader/Download VCOM mode, or power off and reconnect USB.":
    "flashCore.guidance.mtk",
  "Dynamic partitions require unlocked Fastbootd mode (`is-userspace: yes`). An ADB or Bootloader device can switch automatically via `adb reboot fastboot` or `fastboot reboot fastboot`.":
    "flashCore.guidance.fastbootDynamic",
  "Bootloader partitions require unlocked Fastboot mode. An ADB device can switch automatically via `adb reboot bootloader`.":
    "flashCore.guidance.fastbootBootloader",
  "Select a firmware candidate first to evaluate compatible devices and download mode.":
    "flashCore.guidance.selectCandidate",

  "UNISOC CmdDloader.exe was not found. Click Auto-scan PC or drop UNISOC download tools / ResearchDownload.exe / CmdDloader.exe.":
    "flashCore.engineHint.unisoc",
  "MTK V5 flash_tool.exe was not found. Click Auto-scan PC or drop SP_Flash_Tool_Selector / FlashToolSelector.exe / flash_tool.exe.":
    "flashCore.engineHint.mtkV5",
  "MTK V6 SPFlashToolV6.exe was not found. Click Auto-scan PC or drop SP_Flash_Tool_Selector / FlashToolSelector.exe / SPFlashToolV6.exe.":
    "flashCore.engineHint.mtkV6",
  "Fastboot was not found. Click Auto-scan PC, drop platform-tools / fastboot.exe, or add it to PATH.":
    "flashCore.engineHint.fastboot",

  "Companion Setting/ or App/ folder is missing next to CmdDloader.exe.":
    "flashCore.toolWarning.unisocCompanion",

  "Will automatically run `adb reboot autodloader` and wait for the UNISOC COM port.":
    "flashCore.instr.unisocAuto",
  "Not a UNISOC device.": "flashCore.instr.notUnisoc",
  "Verify this is a UNISOC device before flashing.":
    "flashCore.instr.verifyUnisoc",
  "Will automatically reboot via ADB into MediaTek PreLoader/Download VCOM mode for SP Flash Tool (or use Download/Manual mode if required by the board).":
    "flashCore.instr.mtkAuto",
  "Not a MediaTek device.": "flashCore.instr.notMtk",
  "Power off and enter MediaTek BROM/PreLoader mode manually.":
    "flashCore.instr.mtkManual",
  "Select a firmware version to evaluate download mode.":
    "flashCore.instr.selectFirmware",
  "Unlock the bootloader before flashing Fastboot images.":
    "flashCore.instr.unlockBootloader",
  "Already in the required Fastboot mode; ready to flash immediately.":
    "flashCore.instr.fastbootReady",
  "Will automatically run `fastboot reboot fastboot` to enter Fastbootd before flashing dynamic partitions.":
    "flashCore.instr.fastbootRebootFastboot",
  "Reboot out of Fastboot or use a Fastboot image package.":
    "flashCore.instr.rebootOutFastboot",
  "Select a Fastboot firmware image or bundle to flash.":
    "flashCore.instr.selectFastbootImage",
  "Select a UNISOC download port or ADB device.":
    "flashCore.instr.selectUnisocPort",
  "Connect a MediaTek PreLoader/BROM VCOM port.":
    "flashCore.instr.connectMtkPort",
  "Select an ADB or Fastboot target.": "flashCore.instr.selectAdbOrFastboot",
  "Select a firmware version to check port compatibility.":
    "flashCore.instr.selectFirmwarePort",

  "ADB device uses UNISOC SoC": "flashCore.reason.adbUnisoc",
  "Device product/model matches PAC package": "flashCore.reason.matchesPac",
  "Could not determine device SoC from getprop":
    "flashCore.reason.unknownSocGetprop",
  "ADB device uses MediaTek SoC": "flashCore.reason.adbMtk",
  "SoC chip matches scatter platform": "flashCore.reason.matchesScatter",
  "Could not determine device SoC": "flashCore.reason.unknownSoc",
  "ADB device can reboot into Fastboot automatically":
    "flashCore.reason.adbToFastboot",
  "Device product matches firmware": "flashCore.reason.matchesFirmware",
  "Connected via ADB": "flashCore.reason.connectedAdb",
  "Bootloader is locked or unlock state is unknown":
    "flashCore.reason.bootloaderLocked",
  "Unlocked device is already in the required Fastboot mode":
    "flashCore.reason.fastbootReady",
  "Unlocked bootloader can switch to Fastbootd automatically":
    "flashCore.reason.fastbootToFastbootd",
  "COM port does not match UNISOC download interface":
    "flashCore.reason.wrongComUnisoc",
  "COM port does not match MediaTek VCOM": "flashCore.reason.wrongComMtk",

  "Resolving firmware version…": "flashCore.stage.resolving",
  "Resolving firmware version for batch queue…":
    "flashCore.stage.resolvingBatch",
  "Staging firmware locally…": "flashCore.stage.stagingLocal",
  "Extracting firmware archive…": "flashCore.stage.extracting",
  "Firmware path too long.": "fwPath.tooLong",
  "Insufficient space for short path staging.": "fwPath.space",
  "Short path ready.": "fwPath.shortReady",
  "Using cached extracted firmware…": "flashCore.stage.cachedExtracted",
  "Verifying PAC checksums…": "flashCore.stage.verifyingPac",
  "Loading PAC image…": "flashCore.stage.loadingPac",
  "Waiting for UNISOC download COM port…": "flashCore.stage.waitingUnisocPort",
  "Waiting for UNISOC download port…": "flashCore.stage.waitingUnisocDownload",
  "Waiting for MediaTek VCOM / PreLoader COM port…":
    "flashCore.stage.waitingMtkPort",
  "Waiting for MediaTek download port": "flashCore.stage.waitingMtkDownload",
  "BROM connected · Loading Download Agent…": "flashCore.stage.bromLoadingDa",
  "Device connected · Preparing to write":
    "flashCore.stage.connectedPreparingWrite",
  "No new output from flash tool for 60s.": "flashCore.stage.vendorStalled",
  "Flashing was forcibly aborted by user.": "directFlash.abort.abortedError",
  "Connecting (FDL1)…": "flashCore.stage.connectingFdl1",
  "Connecting (FDL2)…": "flashCore.stage.connectingFdl2",
  "Backing up NV…": "flashCore.stage.backingUpNv",
  "Firmware written": "flashCore.stage.firmwareWritten",
  "Rebooting device…": "flashCore.stage.rebootingDevice",
  "Waiting for ADB device after reboot…": "flashCore.stage.waitingAdb",
  "This cache entry is currently in use and cannot be deleted.":
    "flashCache.errorInUse",
  "This configured SMB firmware must be downloaded locally before inspection. Click Download and inspect locally.":
    "directFlash.remoteRequiresDownload",
};

export function isTempFileAllocationError(text: string): boolean {
  return /disk space|win32 (?:error |错误 )?112|\ballocate\b|temporary (?:download )?file|磁盘空间|临时文件/i.test(
    text,
  );
}

export function localizeFlashText(raw: string): string {
  const downloadError = parseFirmwareDownloadError(raw);
  if (downloadError.stage) {
    if (downloadError.stage === "open" && downloadError.win32Code === 5) {
      return t("flash.downloadError.openAccessDenied", {
        message: downloadError.message,
      });
    }
    if (downloadError.stage === "allocate") {
      if (
        downloadError.win32Code === 112 ||
        /disk space|not enough space|no space/i.test(downloadError.message)
      ) {
        return t("flash.downloadError.allocateDiskFull", {
          message: downloadError.message,
          defaultValue:
            "Not enough disk space to create the temporary download file (Win32 error 112). Free space or clear firmware cache in Settings. Details: {{message}}",
        });
      }
      if (
        downloadError.win32Code === 5 ||
        /access is denied|permission denied/i.test(downloadError.message)
      ) {
        return t("flash.downloadError.allocateAccessDenied", {
          message: downloadError.message,
          defaultValue:
            "Permission denied while creating the temporary download file (Win32 error 5). Check cache folder permissions in Settings. Details: {{message}}",
        });
      }
    }
    const stage =
      downloadError.stage === "allocate"
        ? t("flash.downloadStage.allocate", {
            defaultValue: "creating temporary file",
          })
        : t(`flash.downloadStage.${downloadError.stage}`);
    if (downloadError.win32Code !== undefined) {
      return t("flash.downloadError.stageWithCode", {
        stage,
        code: downloadError.win32Code,
        message: downloadError.message,
      });
    }
    return t("flash.downloadError.stageOnly", {
      stage,
      message: downloadError.message,
    });
  }

  const key = EXACT_MAP[raw];
  if (key) return t(key);

  const adbFastboot = raw.match(
    /^Will automatically run `([^`]+)` and wait for Fastboot\.$/,
  );
  if (adbFastboot) {
    return t("flashCore.instr.adbFastbootCmd", { cmd: adbFastboot[1] });
  }

  const readyPort = raw.match(/^Ready to flash directly on (COM\d+)\.$/);
  if (readyPort) {
    return t("flashCore.instr.comReady", { port: readyPort[1] });
  }

  const wrongSoc = raw.match(
    /^Device SoC is (.+), expected (Unisoc|MediaTek)$/,
  );
  if (wrongSoc) {
    return t("flashCore.reason.wrongSoc", {
      actual: wrongSoc[1],
      expected: wrongSoc[2],
    });
  }

  const comUnisoc = raw.match(/^Already in UNISOC download mode on (COM\d+)$/);
  if (comUnisoc) {
    return t("flashCore.reason.comUnisoc", { port: comUnisoc[1] });
  }

  const comMtk = raw.match(/^Already in MediaTek VCOM mode on (COM\d+)$/);
  if (comMtk) {
    return t("flashCore.reason.comMtk", { port: comMtk[1] });
  }

  const adbState = raw.match(
    /^ADB device is (.+); accept USB debugging or reconnect\.$/,
  );
  if (adbState) {
    return t("flashCore.instr.adbState", { state: adbState[1] });
  }

  const stagingPct = raw.match(/^Staging (.+) \((\d+)%\)$/);
  if (stagingPct) {
    return t("flashCore.stage.stagingPct", {
      path: stagingPct[1],
      percent: stagingPct[2],
    });
  }

  const rebootUnisoc = raw.match(/^Rebooting (.+) to UNISOC download mode…$/);
  if (rebootUnisoc) {
    return t("flashCore.stage.rebootingUnisoc", { serial: rebootUnisoc[1] });
  }

  const rebootFastboot = raw.match(
    /^Rebooting (.+) to (bootloader|fastboot)…$/,
  );
  if (rebootFastboot) {
    return t("flashCore.stage.rebootingFastboot", {
      serial: rebootFastboot[1],
      mode: rebootFastboot[2],
    });
  }

  const flashUnisoc = raw.match(/^Flashing UNISOC PAC on (COM\d+)…$/);
  if (flashUnisoc) {
    return t("flashCore.stage.flashingUnisoc", { port: flashUnisoc[1] });
  }

  const flashMtkV5 = raw.match(/^Flashing MTK V5 \((.+)\) on (COM\d+)…$/);
  if (flashMtkV5) {
    return t("flashCore.stage.flashingMtkV5", {
      chip: flashMtkV5[1],
      port: flashMtkV5[2],
    });
  }

  const flashMtkV6 = raw.match(/^Flashing MTK V6 on (COM\d+)…$/);
  if (flashMtkV6) {
    return t("flashCore.stage.flashingMtkV6", { port: flashMtkV6[1] });
  }

  const startingUnisoc = raw.match(/^Starting UNISOC PAC on (.+)…$/);
  if (startingUnisoc) {
    return t("flashCore.stage.startingUnisoc", { target: startingUnisoc[1] });
  }

  const startingMtkV5 = raw.match(/^Starting MTK V5 \((.+)\) on (.+)…$/);
  if (startingMtkV5) {
    return t("flashCore.stage.startingMtkV5", {
      chip: startingMtkV5[1],
      target: startingMtkV5[2],
    });
  }

  const startingMtkV6 = raw.match(/^Starting MTK V6 on (.+)…$/);
  if (startingMtkV6) {
    return t("flashCore.stage.startingMtkV6", { target: startingMtkV6[1] });
  }

  const waitingNamedPort = raw.match(/^Waiting for (COM\d+)$/);
  if (waitingNamedPort) {
    return t("flashCore.stage.waitingPortNamed", { port: waitingNamedPort[1] });
  }

  const portConnecting = raw.match(/^(COM\d+) detected · Connecting…$/);
  if (portConnecting) {
    return t("flashCore.stage.portDetectedConnecting", {
      port: portConnecting[1],
    });
  }

  const writingFirmwarePct = raw.match(/^Writing firmware · (\d+)%$/);
  if (writingFirmwarePct) {
    return t("flashCore.stage.writingFirmwarePct", {
      percent: writingFirmwarePct[1],
    });
  }

  const writingPartitionPct = raw.match(
    /^Writing (.+) · (\d+)% of this image$/,
  );
  if (writingPartitionPct) {
    return t("flashCore.stage.writingPartitionPct", {
      partition: writingPartitionPct[1],
      percent: writingPartitionPct[2],
    });
  }

  const writingPartition = raw.match(/^Writing (.+)…$/);
  if (writingPartition) {
    return t("flashCore.stage.writingPartition", {
      partition: writingPartition[1],
    });
  }

  const flashingPartition = raw.match(/^Flashing (.+) \((\d+)\/(\d+)\)…$/);
  if (flashingPartition) {
    return t("flashCore.stage.flashingPartition", {
      partition: flashingPartition[1],
      current: flashingPartition[2],
      total: flashingPartition[3],
    });
  }

  const flashedPartition = raw.match(/^Flashed (.+) \((\d+)\/(\d+)\)$/);
  if (flashedPartition) {
    return t("flashCore.stage.flashedPartition", {
      partition: flashedPartition[1],
      current: flashedPartition[2],
      total: flashedPartition[3],
    });
  }

  const rebootMtk = raw.match(/^Rebooting (.+) (?:to|into) MediaTek .*…$/);
  if (rebootMtk) {
    return t("flashCore.stage.rebootingMtk", { serial: rebootMtk[1] });
  }

  const switchingFastbootd = raw.match(/^Switching (.+) to Fastbootd…$/i);
  if (switchingFastbootd) {
    return t("flashCore.stage.switchingFastbootd", {
      serial: switchingFastbootd[1],
    });
  }

  const adbUnauthorized = raw.match(
    /^ADB device (.+) detected \(unauthorized/i,
  );
  if (adbUnauthorized) {
    return t("flashCore.stage.adbUnauthorized", { serial: adbUnauthorized[1] });
  }

  const startingBatchTarget = raw.match(/^Starting target (\d+)\/(\d+): (.+)$/);
  if (startingBatchTarget) {
    return t("flashCore.stage.startingBatchTarget", {
      current: startingBatchTarget[1],
      total: startingBatchTarget[2],
      label: startingBatchTarget[3],
    });
  }

  const batchTargetFailed = raw.match(/^Target (\d+)\/(\d+) failed: (.+)$/);
  if (batchTargetFailed) {
    return t("flashCore.stage.batchTargetFailed", {
      current: batchTargetFailed[1],
      total: batchTargetFailed[2],
      label: batchTargetFailed[3],
    });
  }

  return raw;
}

export { compactPath } from "./path";

export function formatDownloadPhase(
  progress: FirmwareDownloadProgress,
): string {
  switch (progress.phase) {
    case "checking_source":
      return t("flash.phase.checkingSource");
    case "allocating":
      return t("directFlash.downloadPhase.allocating", {
        defaultValue: "Creating temp file…",
      });
    case "verifying":
      return t("flash.verifyingDownloaded");
    case "finalizing":
      return t("flash.phase.finalizing");
    case "dlp_encrypting":
      return progress.total > 0
        ? t("flash.phase.dlpEncryptingProgress", {
            percent: Math.min(
              100,
              Math.floor((progress.bytes / progress.total) * 100),
            ),
          })
        : t("flash.phase.dlpEncrypting");
    case "saving_cache":
      return t("flash.phase.savingCache");
    case "cache_hit":
      return t("flash.phase.cacheHit");
    case "inspecting":
      return t("flash.phase.inspecting");
    case "downloading":
      return t("flash.downloading", {
        percent: Math.floor(
          (progress.bytes / Math.max(1, progress.total)) * 100,
        ),
      });
    default:
      return progress.total > 0 && progress.bytes === progress.total
        ? t("flash.verifyingDownloaded")
        : t("flash.downloading", {
            percent: Math.floor(
              (progress.bytes / Math.max(1, progress.total)) * 100,
            ),
          });
  }
}

export function formatTransferStats(
  bytesPerSec?: number | null,
  etaSeconds?: number | null,
): string {
  const parts: string[] = [];
  if (bytesPerSec && bytesPerSec > 0) {
    if (bytesPerSec >= 1024 * 1024) {
      parts.push(`${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`);
    } else {
      parts.push(`${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`);
    }
  }
  if (etaSeconds !== null && etaSeconds !== undefined && etaSeconds >= 0) {
    const rounded = Math.round(etaSeconds);
    if (rounded >= 3600) {
      const hours = Math.floor(rounded / 3600);
      const mins = Math.floor((rounded % 3600) / 60);
      parts.push(`~${hours}h ${mins}m`);
    } else if (rounded >= 60) {
      const mins = Math.floor(rounded / 60);
      const secs = rounded % 60;
      parts.push(`~${mins}m ${secs}s`);
    } else {
      parts.push(`~${rounded}s`);
    }
  }
  return parts.join(" · ");
}

export function formatElapsedDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatExitCode(code: number): string {
  return code < 0 ? `0x${(code >>> 0).toString(16)}` : String(code);
}

export function formatBytes(bytes: number): string {
  const gib = 1024 * 1024 * 1024;
  if (bytes >= gib) return `${(bytes / gib).toFixed(2)} GB`;
  const mib = 1024 * 1024;
  if (bytes >= mib) return `${(bytes / mib).toFixed(1)} MB`;
  const kib = 1024;
  if (bytes >= kib) return `${(bytes / kib).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function vendorAdvice(message: string) {
  const text = message.split("Log: ")[0];
  if (
    /SCATTER_UNSUPPORTED|Scatter file which is loaded is not be supported/i.test(
      text,
    )
  )
    return t("fwPath.scatter");
  if (/0xC0050003|STATUS_DOWNLOAD_EXCEPTION/i.test(text))
    return t("fwPath.interrupted");
  if (/\bPS2257\b/i.test(text)) return t("fwPath.uart");
  if (/\bPS2264\b/i.test(text)) return t("fwPath.port");
  if (/\bUB1132\b/i.test(text)) return t("fwPath.operation");
  if (
    /adb(?:\.exe)?:.*(?:device .*not found|offline)|error: closed/i.test(text)
  )
    return t("fwPath.disconnected");
  if (/vendor tool did not confirm a successful download/i.test(text))
    return t("fwPath.unconfirmed");
  return "";
}
