import { PathDisplay } from "./path-display";
import {
  cacheDisplayName,
  indexOrigins,
  firmwareOrigin,
  distinctCacheLabel,
} from "@/selftest/firmware-path";
import { useToast } from "@/components/ui/toast";
import { NativeSelect } from "@/components/ui/select";
import { useCallback, useEffect, useState } from "react";
import {
  ChevronRight,
  FileText,
  FolderOpen,
  HardDrive,
  Pin,
  PinOff,
  RotateCcw,
  Trash2,
  Zap,
} from "lucide-react";
import {
  migrateFirmwareCache,
  openFirmwareCacheEntry,
  clearFirmwareCache,
  deleteFirmwareCacheEntry,
  getFirmwareCacheOverview,
  pickFlashPath,
  pinFirmwareCacheEntry,
  updateFirmwareCacheConfig,
  type FirmwareCacheOverview,
} from "@/api/flash";
import { revealPath, runShellAction } from "@/api/shell";
import { desktop, formatErrorMessage } from "@/api/transport";
import { t } from "@/i18n";
import { formatBytes, localizeFlashText } from "@/selftest/flash-i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { useAsyncAction } from "@/hooks/useAsyncAction";

const GIB = 1024 * 1024 * 1024;
const SIZE_OPTIONS_GB = [10, 20, 50, 100];

function formatDuration(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${ms}ms`;
}

export function FirmwareCachePanel({
  disabled = false,
  onUsePath,
}: {
  disabled?: boolean;
  onUsePath?: (path: string) => void;
}) {
  const toast = useToast();
  const [overview, setOverview] = useState<FirmwareCacheOverview | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const formatErr = useCallback(
    (error: unknown) => localizeFlashText(formatErrorMessage(error)),
    [],
  );
  const { busy, status, setStatus, run } = useAsyncAction(formatErr);

  const load = useCallback(async () => {
    try {
      setOverview(await getFirmwareCacheOverview());
    } catch (error) {
      setStatus(formatErr(error));
    }
  }, [formatErr, setStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!confirmDeleteKey) return;
    const timer = window.setTimeout(() => setConfirmDeleteKey(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteKey]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  useEffect(() => {
    if (overview) indexOrigins(overview);
  }, [overview]);
  if (!overview) {
    return (
      <div className="rounded-md border p-3 text-xs text-muted-foreground">
        {status || t("flashCache.loading")}
      </div>
    );
  }

  const maxGb = Math.max(1, Math.round(overview.config.maxBytes / GIB));
  const usedPercent = Math.min(
    100,
    Math.round(
      (overview.usedBytes / Math.max(1, overview.config.maxBytes)) * 100,
    ),
  );
  const effectiveBusy = disabled || busy;

  async function runAction(action: () => Promise<FirmwareCacheOverview>) {
    await run(async () => {
      setOverview(await action());
    });
  }

  async function handleBrowseDir() {
    const picked = await pickFlashPath("folder");
    if (!picked) return;
    await runAction(() =>
      updateFirmwareCacheConfig(overview!.config.enabled, picked, maxGb),
    );
  }

  return (
    <div className="grid gap-2.5 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium">
          <HardDrive aria-hidden="true" size={14} />
          <span>{t("flashCache.title")}</span>
          <Badge variant="outline">
            {formatBytes(overview.usedBytes)} / {maxGb} GB · {usedPercent}%
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs">
            <Checkbox
              checked={overview.config.enabled}
              disabled={effectiveBusy}
              onCheckedChange={(checked) =>
                void runAction(() =>
                  updateFirmwareCacheConfig(
                    checked === true,
                    overview.config.cacheDir,
                    maxGb,
                  ),
                )
              }
            />
            <span>{t("flashCache.enabled")}</span>
          </label>
          <NativeSelect
            variant="compact"
            aria-label={t("flashCache.maxSize")}
            value={maxGb}
            disabled={effectiveBusy}
            onChange={(event) =>
              void runAction(() =>
                updateFirmwareCacheConfig(
                  overview.config.enabled,
                  overview.config.cacheDir,
                  Number(event.target.value),
                ),
              )
            }
          >
            {SIZE_OPTIONS_GB.map((gb) => (
              <option key={gb} value={gb}>
                {gb} GB
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>

      <Progress value={usedPercent} className="h-1.5" />

      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <div className="min-w-0 basis-full">
          <PathDisplay path={overview.resolvedDir} label={t("fwPath.cache")} />
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={effectiveBusy}
          onClick={() =>
            void run(async () => {
              const next = await migrateFirmwareCache();
              if (next) {
                setOverview(next);
                toast.success(t("fwPath.migrated"));
              }
            })
          }
        >
          {t("fwPath.migrate")}
        </Button>
        {overview.shortPaths && (
          <Badge variant="secondary">{t("fwPath.short")}</Badge>
        )}
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={effectiveBusy}
          onClick={() => void handleBrowseDir()}
        >
          <FolderOpen aria-hidden="true" size={13} />
          {t("flashCache.browseDir")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0"
          disabled={effectiveBusy}
          onClick={() =>
            runShellAction(
              "reveal-cache-dir",
              () => revealPath(overview.resolvedDir),
              (msg) => toast.error(msg),
            )
          }
        >
          {t("flashCache.openDir")}
        </Button>
        {overview.config.cacheDir && (
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            disabled={effectiveBusy}
            onClick={() =>
              void runAction(() =>
                updateFirmwareCacheConfig(overview.config.enabled, null, maxGb),
              )
            }
          >
            <RotateCcw aria-hidden="true" size={13} />
            {t("flashCache.resetDir")}
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            disabled={effectiveBusy}
            onClick={() => setLogsOpen((current) => !current)}
          >
            <FileText aria-hidden="true" size={13} />
            {t("flashCache.logs")} ({overview.recentLogs.length})
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={effectiveBusy}
            onClick={() =>
              runShellAction(
                "reveal-cache-log",
                () => revealPath(overview.logPath),
                (msg) => toast.error(msg),
              )
            }
          >
            {t("flashCache.openLog")}
          </Button>
        </div>
        {confirmClear ? (
          <Button
            variant="destructive"
            size="sm"
            disabled={effectiveBusy}
            onClick={() => {
              setConfirmClear(false);
              void runAction(() => clearFirmwareCache(false));
            }}
          >
            {t("flashCache.confirmClear", { defaultValue: "Confirm clear?" })}
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={effectiveBusy || overview.entryCount === 0}
            onClick={() => setConfirmClear(true)}
          >
            <Trash2 aria-hidden="true" size={13} />
            {t("flashCache.clear")}
          </Button>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        {t(busy ? "fwPath.busy" : "fwPath.migrationHint")}
      </p>
      {overview.entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("flashCache.empty")}</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-md border">
          {overview.entries.map((entry) => {
            const tooltip = entry.sha256
              ? `${entry.sourcePath} · SHA-256: ${entry.sha256.slice(0, 12)}`
              : entry.sourcePath;
            return (
              <li
                key={entry.key}
                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0 flex-1 basis-60">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">
                      {t(
                        entry.kind === "extracted"
                          ? "flashCache.kind.extracted"
                          : "flashCache.kind.download",
                      )}
                    </Badge>
                    {entry.pinned && (
                      <Badge variant="secondary">
                        {t("flashCache.pinned")}
                      </Badge>
                    )}
                    <span className="wrap-anywhere font-medium" title={tooltip}>
                      {cacheDisplayName(entry)}
                    </span>
                    <span className="max-w-full wrap-anywhere text-muted-foreground">
                      {distinctCacheLabel(entry, overview.entries)}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {formatBytes(entry.cachedBytes)} · {entry.hits}{" "}
                      {t("flashCache.hits")}
                    </span>
                  </div>
                  <details className="group mt-1 min-w-0 text-muted-foreground">
                    <summary className="inline-flex cursor-pointer list-none items-center gap-1 select-none [&::-webkit-details-marker]:hidden">
                      <ChevronRight
                        className="size-3.5 shrink-0 transition-transform group-open:rotate-90"
                        aria-hidden="true"
                      />
                      <span>{t("fwPath.details")}</span>
                    </summary>
                    <PathDisplay
                      label={t("fwPath.source")}
                      path={firmwareOrigin(entry.sourcePath, overview.entries)}
                    />
                    <PathDisplay
                      label={t("fwPath.local")}
                      path={entry.payloadPath}
                      onReveal={() => openFirmwareCacheEntry(entry)}
                      reveal
                    />
                  </details>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {onUsePath && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={effectiveBusy}
                      aria-label={t("flashCache.useCached")}
                      title={t("flashCache.useCached")}
                      onClick={() => onUsePath(entry.payloadPath)}
                    >
                      <Zap aria-hidden="true" size={13} />
                    </Button>
                  )}
                  {desktop() && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={effectiveBusy}
                      aria-label={t("flashCache.openFolder")}
                      title={t("flashCache.openFolder")}
                      onClick={() =>
                        void openFirmwareCacheEntry(entry).catch(() =>
                          toast.error(t("fwPath.openError")),
                        )
                      }
                    >
                      <FolderOpen aria-hidden="true" size={13} />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={effectiveBusy}
                    aria-label={
                      entry.pinned ? t("flashCache.unpin") : t("flashCache.pin")
                    }
                    title={
                      entry.pinned ? t("flashCache.unpin") : t("flashCache.pin")
                    }
                    onClick={() =>
                      void runAction(() =>
                        pinFirmwareCacheEntry(entry.key, !entry.pinned),
                      )
                    }
                  >
                    {entry.pinned ? (
                      <PinOff aria-hidden="true" size={13} />
                    ) : (
                      <Pin aria-hidden="true" size={13} />
                    )}
                  </Button>
                  <div className="ml-1 border-l pl-1">
                    {confirmDeleteKey === entry.key ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={effectiveBusy}
                        onClick={() => {
                          setConfirmDeleteKey(null);
                          void runAction(() =>
                            deleteFirmwareCacheEntry(entry.key),
                          );
                        }}
                      >
                        {t("flashCache.confirmDelete")}
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={effectiveBusy}
                        aria-label={t("flashCache.delete")}
                        title={t("flashCache.delete")}
                        onClick={() => setConfirmDeleteKey(entry.key)}
                      >
                        <Trash2 aria-hidden="true" size={13} />
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {logsOpen && (
        <div className="space-y-1 overflow-x-auto rounded bg-muted/40 p-2 font-mono text-[11px]">
          {overview.recentLogs.length === 0 ? (
            <p className="text-muted-foreground">{t("flashCache.logsEmpty")}</p>
          ) : (
            overview.recentLogs.map((log, index) => {
              const rawDetail = log.detail ?? log.sourcePath ?? log.key ?? "";
              return (
                <div
                  key={`${log.timestamp}-${index}`}
                  className="flex items-center gap-1.5"
                >
                  <span className="shrink-0 text-muted-foreground">
                    {log.timestamp.slice(11, 19)}
                  </span>
                  <Badge variant="outline" className="px-1 py-0 text-[10px]">
                    {log.event}
                  </Badge>
                  {log.bytes !== null && (
                    <span className="shrink-0">{formatBytes(log.bytes)}</span>
                  )}
                  {log.durationMs !== null && (
                    <span className="shrink-0 text-muted-foreground">
                      {formatDuration(log.durationMs)}
                    </span>
                  )}
                  {log.sourcePath ? (
                    <PathDisplay path={log.sourcePath} />
                  ) : (
                    <span
                      className="min-w-0 flex-1 wrap-anywhere text-muted-foreground"
                      title={rawDetail || undefined}
                    >
                      {rawDetail}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {status && (
        <p role="status" className="break-words text-xs text-destructive">
          {status}
        </p>
      )}
    </div>
  );
}
