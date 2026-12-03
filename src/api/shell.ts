import { isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { call, desktop, desktopOnly } from "./transport";

export const SOURCE_REPOSITORY = "https://github.com/Tinnci/spm-selftest-oss";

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
  level: "INFO" | "WARN" | "ERROR",
  scope: string,
  message: string,
): Promise<void> {
  if (!desktop()) return Promise.resolve();
  return call("app_log_append", { level, scope, message })
    .then(() => undefined)
    .catch(() => {});
}

export function getAppLogPath(): Promise<string> {
  if (!desktop()) return desktopOnly();
  return call<string>("app_log_path") as Promise<string>;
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
  flashLogDir: string;
  flashLogCount: number;
  flashLogBytes: number;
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

export function pruneFlashLogsNow(): Promise<LogOverview> {
  if (!desktop()) return desktopOnly();
  return call<LogOverview>("app_log_prune_now") as Promise<LogOverview>;
}
