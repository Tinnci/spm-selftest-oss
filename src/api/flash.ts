import { locale } from "@/i18n";
import { Channel } from "@tauri-apps/api/core";
import { revealPath } from "./shell";
import { call, desktop } from "./transport";

export type FirmwareDownloadPhase =
  | "checking_source"
  | "allocating"
  | "downloading"
  | "verifying"
  | "finalizing"
  | "dlp_encrypting"
  | "saving_cache"
  | "cache_hit"
  | "inspecting";
export type FirmwareDownloadProgress = {
  bytes: number;
  total: number;
  phase?: FirmwareDownloadPhase;
  bytesPerSec?: number | null;
  etaSeconds?: number | null;
};
export type FirmwareDownloadStage =
  "open" | "stat" | "allocate" | "read" | "write" | "verify" | "rename";
export type FirmwareDownloadErrorDetail = {
  stage?: FirmwareDownloadStage;
  win32Code?: number;
  message: string;
};
export type DownloadedFirmware = {
  path: string;
  bytes: number;
  sha256: string;
  cached?: boolean;
};

export function parseFirmwareDownloadError(
  raw: unknown,
): FirmwareDownloadErrorDetail {
  const text = raw instanceof Error ? raw.message : String(raw ?? "");
  const stageMatch = text.match(
    /^\[(open|stat|allocate|read|write|verify|rename)(?: \/ Win32 (\d+))?\] ([\s\S]+)$/,
  );
  if (stageMatch) {
    return {
      stage: stageMatch[1] as FirmwareDownloadStage,
      win32Code: stageMatch[2] ? Number(stageMatch[2]) : undefined,
      message: stageMatch[3],
    };
  }
  const codeMatch = text.match(/^\[Win32 (\d+)\] ([\s\S]+)$/);
  if (codeMatch) {
    return {
      win32Code: Number(codeMatch[1]),
      message: codeMatch[2],
    };
  }
  return { message: text };
}

export type FirmwarePathRouteAction =
  "local" | "remote_download" | "remote_directory" | "remote_unconfigured";
export type FirmwarePathRouteReason =
  "missing_python" | "no_roots_configured" | "unapproved_root";
export type FirmwarePathRoute = {
  action: FirmwarePathRouteAction;
  normalizedPath: string;
  reason?: FirmwarePathRouteReason | null;
  matchedRoot?: string | null;
  suggestedRoot?: string | null;
};
export type DownloaderConfigOverview = {
  pythonPath: string | null;
  resolvedPython: string | null;
  pythonValid: boolean;
  embeddedPython?: boolean;
  approvedRoots: string[];
  configured: boolean;
};

export async function firmwareDownloadEnabled(): Promise<boolean> {
  const tools = await call<{ firmware_download?: boolean }>("flash_tools");
  return Boolean(tools?.firmware_download);
}

export function routeFirmwarePath(
  path: string,
): Promise<FirmwarePathRoute | undefined> {
  return call<FirmwarePathRoute>("flash_route_path", { path });
}

export function getDownloaderConfig(): Promise<DownloaderConfigOverview> {
  return call<DownloaderConfigOverview>("flash_downloader_config_get");
}

export function saveDownloaderConfig(
  pythonPath: string | null,
  approvedRoots: string[],
): Promise<DownloaderConfigOverview> {
  return call<DownloaderConfigOverview>("flash_downloader_config_save", {
    pythonPath,
    approvedRoots,
  });
}

export function downloadFirmware(
  source:
    | { path: string; useCache?: boolean }
    | { folder: string; firmwareName: string; useCache?: boolean },
  onProgress: (progress: FirmwareDownloadProgress) => void,
): Promise<DownloadedFirmware | null> {
  const progress = new Channel<FirmwareDownloadProgress>();
  progress.onmessage = onProgress;
  return call("download_firmware", { ...source, progress });
}

export function cancelFirmwareDownload(): Promise<boolean> {
  return call("cancel_firmware_download");
}

export function cancelFlashPrepare(): Promise<boolean> {
  return call("flash_cancel_prepare");
}

export function abortActiveFlash(): Promise<boolean> {
  return call("flash_abort_active");
}

export type FlashEngine = "unisoc" | "mtk_v5" | "mtk_v6" | "fastboot";

export type FastbootImage = {
  partition: string;
  fileName: string;
  relativePath: string;
};

export interface FirmwarePartitionInfo {
  name: string;
  fileName: string;
  sizeBytes?: number | null;
  defaultEnabled: boolean;
  selectable: boolean;
  critical: boolean;
  region?: string | null;
}

export type FirmwareCandidate = {
  name: string;
  relativePath: string;
  engine: FlashEngine;
  bytes: number | null;
  summary: string | null;
};

export type ResolvedFirmware = {
  inputPath: string;
  normalizedPath: string;
  isRemote: boolean;
  isArchive: boolean;
  engine: FlashEngine | null;
  selectedFile: string | null;
  summary: string | null;
  packageProduct?: string | null;
  packageChip?: string | null;
  candidates: FirmwareCandidate[];
  daPath: string | null;
  authPath: string | null;
  partitions: FastbootImage[];
  partitionTable?: FirmwarePartitionInfo[];
  engineAvailable: boolean;
  engineHint: string | null;
  needsStaging: boolean;
  bootLayout?: string[];
};

export type ComPortInfo = {
  port: number;
  name: string;
  description: string;
  vendorHint: string | null;
};

export type TargetTransport = "adb" | "fastboot" | "com_port";

export type TargetCompatibility =
  "recommended" | "compatible" | "warning" | "incompatible";

export type DeviceMode =
  | "android_adb"
  | "fastboot_bootloader"
  | "fastbootd"
  | "unisoc_download"
  | "mtk_vcom"
  | "unknown";

export type ModeTransition = "already_ready" | "automatic" | "manual_required";

export type DownloadModePlan = {
  currentMode: DeviceMode;
  requiredMode: DeviceMode;
  transition: ModeTransition;
  commandHint: string | null;
  instruction: string;
};

export type FlashTarget = {
  id: string;
  transport: TargetTransport;
  label: string;
  serial: string | null;
  port: number | null;
  model: string | null;
  product: string | null;
  socVendor: string | null;
  socModel: string | null;
  unlocked: boolean | null;
  userspace: boolean | null;
  compatibility: TargetCompatibility;
  score: number;
  reasons: string[];
  modePlan: DownloadModePlan;
};

export type TargetDiscovery = {
  targets: FlashTarget[];
  recommendedId: string | null;
  multipleMatches: boolean;
  defaultModeGuidance: string;
};

export type FlashStage =
  | "resolving"
  | "staging"
  | "extracting"
  | "rebooting"
  | "waiting_port"
  | "flashing"
  | "verifying"
  | "waiting_adb"
  | "done";

export type FlashUserAction = "enter_download_mode" | "approve_usb_debugging";

export type FlashProgressEvent = {
  stage: FlashStage;
  message: string;
  percent: number | null;
  logLine: string | null;
  targetId?: string | null;
  targetIndex?: number | null;
  targetTotal?: number | null;
  bytesPerSec?: number | null;
  etaSeconds?: number | null;
  substage?: string | null;
  actionRequired?: FlashUserAction | null;
  currentPartition?: string | null;
  partitionPercent?: number | null;
  partitionIndex?: number | null;
  partitionTotal?: number | null;
};

export type BatchTargetSpec = {
  id: string;
  label: string;
  adbSerial?: string;
  fastbootSerial?: string;
  port?: number;
};

export type DirectFlashBatchRequest = {
  path: string;
  candidate?: string;
  targets: BatchTargetSpec[];
  expectedProduct?: string;
  partition?: string;
  daPath?: string;
  authPath?: string;
  reset: boolean;
  waitAdb: boolean;
  continueOnError: boolean;
  mtkRebootMode?: MtkRebootMode;
  mtkFlashMode?: MtkFlashMode;
  selectedPartitions?: string[] | null;
  chinese: boolean;
};

export type BatchTargetOutcome = {
  targetId: string;
  targetLabel: string;
  status: "passed" | "failed";
  result: DirectFlashResult | null;
  error: string | null;
};

export type DirectFlashBatchResult = {
  engine: FlashEngine;
  resolvedFile: string;
  passed: number;
  failed: number;
  outcomes: BatchTargetOutcome[];
};

export type FlashOutcomeKind =
  | "written_verified"
  | "written_unverified"
  | "written_unauthorized"
  | "port_not_detected"
  | "handshake_failed"
  | "write_unknown"
  | "cancelled"
  | "failed";

export type FlashHistoryEntry = {
  id: string;
  timestamp: string;
  inputPath: string;
  resolvedFile: string;
  engine: FlashEngine;
  targetLabel: string;
  serial: string | null;
  port: number | null;
  status: "passed" | "failed";
  verified: boolean;
  error: string | null;
  logPath: string | null;
  adbReconnect?: AdbReconnectStatus | null;
  outcomeKind?: FlashOutcomeKind | null;
};

export type MtkRebootMode = "preloader" | "download" | "manual";

export type MtkFlashMode = "firmware_upgrade" | "download_only";

export type DirectFlashRequest = {
  path: string;
  candidate?: string;
  adbSerial?: string;
  fastbootSerial?: string;
  expectedProduct?: string;
  partition?: string;
  port?: number;
  daPath?: string;
  authPath?: string;
  reset: boolean;
  waitAdb: boolean;
  mtkRebootMode?: MtkRebootMode;
  mtkFlashMode?: MtkFlashMode;
  selectedPartitions?: string[] | null;
  chinese: boolean;
};

export type WriteConfirmation = "confirmed" | "unverified";

export type AdbReconnectStatus =
  "connected" | "unauthorized" | "timed_out" | "adb_missing" | "skipped";

export type DirectFlashResult = {
  engine: FlashEngine;
  verified: boolean;
  processExitCode?: number;
  writeConfirmation?: WriteConfirmation;
  adbReconnect?: AdbReconnectStatus;
  logPath: string | null;
  output: string;
  resolvedFile: string;
  port: number | null;
  adbSerial: string | null;
  adbBootCompleted?: boolean | null;
  adbBuildId?: string | null;
  mtkFlashMode?: MtkFlashMode | null;
  mtkFallbackReason?: string | null;
};

export function resolveFirmwareVersion(
  path: string,
  candidate?: string,
): Promise<ResolvedFirmware> {
  return call<ResolvedFirmware>("flash_resolve_version", {
    path,
    ...(candidate ? { candidate } : {}),
  });
}

export function discoverFlashTargets(
  path?: string,
  candidate?: string,
): Promise<TargetDiscovery> {
  return call<TargetDiscovery>("flash_discover_targets", {
    ...(path?.trim() ? { path: path.trim() } : {}),
    ...(candidate?.trim() ? { candidate: candidate.trim() } : {}),
  });
}

export function listFlashComPorts(): Promise<ComPortInfo[]> {
  return call<ComPortInfo[]>("flash_com_ports");
}

export type FlashToolKind = "adb" | "fastboot" | "mtk_v5" | "mtk_v6" | "unisoc";

export type ToolSource =
  "env" | "custom" | "bundled" | "shortcut" | "auto" | "missing";

export type FlashToolStatus = {
  kind: FlashToolKind;
  path: string | null;
  source: ToolSource;
  valid: boolean;
  warning: string | null;
};

export type FlashToolsOverview = {
  tools: FlashToolStatus[];
  missingFromPath?: FlashToolKind[];
  configPath: string | null;
  everythingAvailable: boolean;
};

export type ToolScanCandidate = {
  kind: FlashToolKind;
  path: string;
  via: string;
};

export type ToolScanResult = {
  method: string;
  found: ToolScanCandidate[];
  saved: FlashToolKind[];
  overview: FlashToolsOverview;
};

export type ToolConfigureResult = {
  matched: FlashToolKind[];
  resolvedFrom: string;
  overview: FlashToolsOverview;
};

export function pickFlashPath(
  kind: "file" | "folder" | "da" | "auth" | "tool",
): Promise<string | null> {
  return call<string | null>("flash_pick_path", { kind });
}

export function getFlashToolsOverview(): Promise<FlashToolsOverview> {
  return call<FlashToolsOverview>("flash_tools_overview");
}

export function scanFlashTools(): Promise<ToolScanResult> {
  return call<ToolScanResult>("flash_tools_scan");
}

export function configureFlashToolPath(
  path: string,
  kind?: FlashToolKind,
): Promise<ToolConfigureResult> {
  return call<ToolConfigureResult>("flash_tools_configure_path", {
    path,
    ...(kind ? { kind } : {}),
  });
}

export function resetFlashTools(
  kind?: FlashToolKind,
): Promise<FlashToolsOverview> {
  return call<FlashToolsOverview>("flash_tools_reset", {
    ...(kind ? { kind } : {}),
  });
}

export function executeDirectFlash(
  request: DirectFlashRequest,
  onProgress: (event: FlashProgressEvent) => void,
): Promise<DirectFlashResult | null> {
  const progress = new Channel<FlashProgressEvent>();
  progress.onmessage = onProgress;
  return call<DirectFlashResult | null>("flash_execute_version", {
    request,
    progress,
  });
}

export function executeDirectFlashBatch(
  request: DirectFlashBatchRequest,
  onProgress: (event: FlashProgressEvent) => void,
): Promise<DirectFlashBatchResult | null> {
  const progress = new Channel<FlashProgressEvent>();
  progress.onmessage = onProgress;
  return call<DirectFlashBatchResult | null>("flash_execute_batch", {
    request,
    progress,
  });
}

export function listFlashHistory(): Promise<FlashHistoryEntry[]> {
  return call<FlashHistoryEntry[]>("flash_history_list");
}

export function clearFlashHistory(): Promise<void> {
  return call<void>("flash_history_clear");
}

export function enterDownloadMode(
  serial: string,
  vendor: string,
  mode: string | undefined,
  chinese: boolean,
): Promise<boolean> {
  return call<boolean>("flash_enter_download_mode", {
    serial,
    vendor,
    ...(mode ? { mode } : {}),
    chinese,
  });
}

export type FirmwareCacheConfig = {
  enabled: boolean;
  cacheDir: string | null;
  maxBytes: number;
  minFreeBytes: number;
};

export type CacheEntry = {
  key: string;
  kind: string;
  sourcePath: string;
  fileName: string;
  payloadPath: string;
  sourceSize: number;
  sourceMtimeHigh: number;
  sourceMtimeLow: number;
  cachedBytes: number;
  sha256: string | null;
  verified: boolean;
  pinned: boolean;
  createdAt: string;
  lastUsedAt: string;
  hits: number;
};

export type CacheLogEvent = {
  timestamp: string;
  event: string;
  key: string | null;
  sourcePath: string | null;
  bytes: number | null;
  durationMs: number | null;
  sha256: string | null;
  detail: string | null;
};

export type FirmwareCacheOverview = {
  shortPaths?: boolean;
  origins?: [string, string][];
  config: FirmwareCacheConfig;
  resolvedDir: string;
  usedBytes: number;
  entryCount: number;
  entries: CacheEntry[];
  logPath: string;
  recentLogs: CacheLogEvent[];
};

export function openFirmwareCacheEntry(entry: CacheEntry): Promise<void> {
  return entry.kind === "extracted"
    ? call<void>("flash_cache_open_extracted", { key: entry.key })
    : revealPath(entry.payloadPath);
}

export function getFirmwareCacheOverview(): Promise<FirmwareCacheOverview> {
  return call<FirmwareCacheOverview>("flash_cache_overview");
}

export function migrateFirmwareCache(): Promise<FirmwareCacheOverview | null> {
  return call<FirmwareCacheOverview | null>("flash_cache_migrate_short", {
    zh: locale() === "zh-CN",
  });
}

export function updateFirmwareCacheConfig(
  enabled: boolean,
  cacheDir: string | null,
  maxGb: number,
): Promise<FirmwareCacheOverview> {
  return call<FirmwareCacheOverview>("flash_cache_update_config", {
    enabled,
    cacheDir,
    maxGb,
  });
}

export function pinFirmwareCacheEntry(
  key: string,
  pinned: boolean,
): Promise<FirmwareCacheOverview> {
  return call<FirmwareCacheOverview>("flash_cache_pin_entry", { key, pinned });
}

export function deleteFirmwareCacheEntry(
  key: string,
): Promise<FirmwareCacheOverview> {
  return call<FirmwareCacheOverview>("flash_cache_delete_entry", { key });
}

export type CachedFirmwareMatch = {
  download: CacheEntry | null;
  extracted: CacheEntry | null;
};

export function clearFirmwareCache(
  includePinned: boolean,
): Promise<FirmwareCacheOverview> {
  return call<FirmwareCacheOverview>("flash_cache_clear", { includePinned });
}

export function findCachedFirmwareForSource(
  path: string,
): Promise<CachedFirmwareMatch> {
  if (!desktop()) {
    return Promise.resolve({ download: null, extracted: null });
  }
  return call<CachedFirmwareMatch>("flash_cache_find_for_source", { path });
}

export function touchFirmwareCacheEntry(
  key: string,
): Promise<CacheEntry | null> {
  if (!desktop()) {
    return Promise.resolve(null);
  }
  return call<CacheEntry | null>("flash_cache_touch_entry", { key });
}
