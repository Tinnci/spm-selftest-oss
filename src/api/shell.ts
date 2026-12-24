import { isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  call,
  desktop,
  desktopOnly,
  formatErrorMessage,
  formatErrorWithStack,
  truncateLogText,
} from "./transport";

export const SOURCE_REPOSITORY = "https://github.com/Tinnci/spm-selftest-oss";
const MAX_LOG_SCOPE_CHARS = 64;
const LOG_WARN_COOLDOWN_MS = 10_000;
let lastAppLogWarnAt = 0;

export type AppLogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR";

export function openRepository() {
  return openUrl(SOURCE_REPOSITORY);
}

export function openReleases(tag?: string) {
  const target = tag
    ? `${SOURCE_REPOSITORY}/releases/tag/${encodeURIComponent(tag)}`
    : `${SOURCE_REPOSITORY}/releases`;
  return openUrl(target);
}

export async function copyText(text: string) {
  if (isTauri()) await writeText(text);
  else await navigator.clipboard.writeText(text);
}

export async function readClipboardText(): Promise<string> {
  if (isTauri()) return (await readText()) ?? "";
  if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
    return await navigator.clipboard.readText();
  }
  return "";
}

export function revealPath(path: string) {
  if (!isTauri()) return desktopOnly();
  return revealItemInDir(path);
}

export async function appVersion(): Promise<string> {
  const base = isTauri() ? await getVersion() : __APP_VERSION__;
  const build = typeof __APP_GIT_BUILD__ === "string" ? __APP_GIT_BUILD__ : "";
  return build ? `${base} (${build})` : base;
}

export function appendAppLog(
  level: AppLogLevel,
  scope: string,
  message: string,
): Promise<void> {
  if (!desktop()) return Promise.resolve();
  const safeScope = Array.from(scope.trim())
    .slice(0, MAX_LOG_SCOPE_CHARS)
    .join("");
  const safeMessage = truncateLogText(message);
  return Promise.resolve()
    .then(() =>
      call("app_log_append", {
        level,
        scope: safeScope || "app",
        message: safeMessage,
      }),
    )
    .then(() => undefined)
    .catch((error) => {
      if (import.meta.env?.DEV) {
        const now = Date.now();
        if (now - lastAppLogWarnAt >= LOG_WARN_COOLDOWN_MS) {
          lastAppLogWarnAt = now;
          console.warn("app_log_append failed", error);
        }
      }
    });
}

export function reportUiError(
  scope: string,
  error: unknown,
  context?: { errorCode?: string; correlationId?: string },
): Promise<void> {
  const parts: string[] = [];
  if (context?.errorCode) parts.push(`code=${context.errorCode}`);
  if (context?.correlationId) parts.push(`cid=${context.correlationId}`);
  parts.push(formatErrorWithStack(error, 3));
  return appendAppLog("ERROR", scope, parts.join(" "));
}

export function markSmokeReady(): Promise<void> {
  if (!desktop()) return Promise.resolve();
  return Promise.resolve()
    .then(() => call("smoke_mark_ready"))
    .then(() => undefined)
    .catch((error) => {
      void appendAppLog("WARN", "smoke", formatErrorMessage(error));
    });
}

export function runShellAction(
  scope: string,
  action: () => Promise<unknown>,
  onError?: (message: string) => void,
): void {
  void Promise.resolve()
    .then(action)
    .catch((error) => {
      const message = formatErrorMessage(error);
      onError?.(message);
      void appendAppLog("WARN", scope, message);
    });
}

export type LogConfig = {
  maxFlashLogFiles: number;
  maxFlashLogDays: number;
  maxFlashLogMb: number;
  maxAppLogMb: number;
};

export type LogOverview = {
  config: LogConfig;
  appLogPath: string;
  appLogBytes: number;
  appLogBackupBytes: number;
  flashLogDir: string;
  flashLogCount: number;
  flashLogBytes: number;
  otherFlashLogBytes: number;
  vendorLogCount: number;
  vendorLogBytes: number;
};

export type LogPruneResponse = {
  overview: LogOverview;
  deletedCount: number;
  deletedVendorCount: number;
};

export function getLogOverview(): Promise<LogOverview> {
  if (!desktop()) return desktopOnly();
  return call<LogOverview>("app_log_overview") as Promise<LogOverview>;
}

export function updateLogConfig(config: LogConfig): Promise<LogOverview> {
  if (!desktop()) return desktopOnly();
  return call<LogOverview>("app_log_update_config", {
    config,
  }) as Promise<LogOverview>;
}

export function pruneFlashLogsNow(): Promise<LogPruneResponse> {
  if (!desktop()) return desktopOnly();
  return call<LogPruneResponse>(
    "app_log_prune_now",
  ) as Promise<LogPruneResponse>;
}

export type DiagnosticBundleResult = {
  path: string;
  sizeBytes: number;
  includedFiles: number;
  hasCrashMarker: boolean;
};

export function exportDiagnosticBundle(args?: {
  locale?: string;
}): Promise<DiagnosticBundleResult | null> {
  if (!desktop()) return desktopOnly();
  return call<DiagnosticBundleResult | null>(
    "app_log_export_bundle",
    args,
  ) as Promise<DiagnosticBundleResult | null>;
}

export type CrashMarker = {
  version: string;
  os: string;
  arch: string;
  pid: number;
  thread: string;
  location: string;
  message: string;
  timestampUtc: string;
};

export function getCrashMarker(): Promise<CrashMarker | null> {
  if (!desktop()) return Promise.resolve(null);
  return call<CrashMarker | null>(
    "app_crash_marker_get",
  ) as Promise<CrashMarker | null>;
}

export function dismissCrashMarker(): Promise<void> {
  if (!desktop()) return Promise.resolve();
  return call("app_crash_marker_dismiss").then(() => undefined);
}
