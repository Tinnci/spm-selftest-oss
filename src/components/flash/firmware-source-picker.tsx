import { useState } from "react";
import { PathDisplay } from "./path-display";
import {
  filename,
  distinctCacheLabel,
  cacheVersionGroups,
  cacheDisplayName,
} from "@/selftest/firmware-path";
import {
  ClipboardPaste,
  Download,
  FileArchive,
  FolderOpen,
} from "lucide-react";
import type {
  CacheEntry,
  CachedFirmwareMatch,
  FirmwareDownloadProgress,
  FirmwarePathRoute,
} from "@/api/flash";
import { openFirmwareCacheEntry } from "@/api/flash";
import { useToast } from "@/components/ui/toast";
import { desktop } from "@/api/transport";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { locale, t } from "@/i18n";
import { formatRelativeTime } from "@/selftest/date";
import {
  formatBytes,
  formatDownloadPhase,
  formatTransferStats,
  isTempFileAllocationError,
} from "@/selftest/flash-i18n";

export function FirmwareSourcePicker({
  path,
  origin,
  fileName,
  busy,
  inspectError,
  sourceNotice = null,
  remoteRoute,
  approvedRootBanner,
  approveRootError,
  showDownload,
  downloadProgress,
  downloading,
  cancellingDownload,
  hasResolved,
  recentPaths,
  cachedEntries = [],
  cachedMatch = null,
  onPathChange,
  onInspect,
  onPasteLink,
  onBrowse,
  onDownloadAndInspect,
  onApproveSuggestedRoot,
  onDismissRemoteRoute,
  onCancelDownload,
  onSelectRecent,
  onUseCachedEntry,
  onOpenSettings,
}: {
  path: string;
  origin?: string;
  fileName?: string;
  busy: boolean;
  inspectError: string;
  sourceNotice?: { tone: "info" | "error"; text: string } | null;
  remoteRoute: FirmwarePathRoute | null;
  approvedRootBanner: boolean;
  approveRootError: string;
  showDownload: boolean;
  downloadProgress: FirmwareDownloadProgress | null;
  downloading: boolean;
  cancellingDownload: boolean;
  hasResolved: boolean;
  recentPaths: string[];
  cachedEntries?: CacheEntry[];
  cachedMatch?: CachedFirmwareMatch | null;
  onPathChange: (nextPath: string) => void;
  onInspect: (targetPath: string) => void;
  onPasteLink: () => void;
  onBrowse: (kind: "file" | "folder") => void;
  onDownloadAndInspect: () => void;
  onApproveSuggestedRoot: (root: string) => void;
  onDismissRemoteRoute: () => void;
  onCancelDownload: () => void;
  onSelectRecent: (recent: string) => void;
  onUseCachedEntry?: (entry: CacheEntry) => void;
  onOpenSettings?: (group: "tools" | "cache" | "download") => void;
}) {
  const toast = useToast();
  const openEntry = (entry: CacheEntry) => {
    void openFirmwareCacheEntry(entry).catch(() =>
      toast.error(t("fwPath.openError")),
    );
  };
  const [editing, setEditing] = useState("");
  const summary =
    hasResolved &&
    editing !== path &&
    (origin !== path || path.length > 52 || !!fileName);
  const trimmedPath = path.trim();
  const selected = cachedEntries.find(
    (entry) => entry.payloadPath === trimmedPath,
  );
  const SourceIcon = selected?.kind === "extracted" ? FolderOpen : FileArchive;
  const matchedExtracted =
    cachedMatch?.extracted && cachedMatch.extracted.payloadPath !== trimmedPath
      ? cachedMatch.extracted
      : null;
  const matchedDownload =
    cachedMatch?.download && cachedMatch.download.payloadPath !== trimmedPath
      ? cachedMatch.download
      : null;
  const primaryMatch = matchedExtracted ?? matchedDownload;
  const [allCached, setAllCached] = useState(false);
  const versions = cacheVersionGroups(cachedEntries);
  const shownCachedEntries = (
    allCached ? versions : versions.slice(0, 5)
  ).flat();
  const cachedPathSet = new Set(
    cachedEntries.flatMap((entry) => [
      entry.payloadPath.trim().toLowerCase(),
      entry.sourcePath.trim().toLowerCase(),
    ]),
  );
  const visibleRecentPaths = recentPaths.filter(
    (recent) => !cachedPathSet.has(recent.trim().toLowerCase()),
  );

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor="direct-flash-path" className="text-sm font-medium">
          {t("directFlash.pathLabel")}
        </label>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={busy}
            onClick={onPasteLink}
          >
            <ClipboardPaste aria-hidden="true" size={13} />
            {t("directFlash.pasteLink")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={busy}
            onClick={() => onBrowse("file")}
          >
            <FileArchive aria-hidden="true" size={13} />
            {t("directFlash.browseFile")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={busy}
            onClick={() => onBrowse("folder")}
          >
            <FolderOpen aria-hidden="true" size={13} />
            {t("directFlash.browseFolder")}
          </Button>
        </div>
      </div>
      {summary && (
        <div className="grid min-w-0 gap-1 rounded-md border bg-muted/30 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <SourceIcon
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 break-all text-sm font-medium">
              {selected
                ? cacheDisplayName(selected)
                : fileName || filename(origin || path)}
            </span>
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => {
                setEditing(path);
                requestAnimationFrame(() =>
                  document.getElementById("direct-flash-path")?.focus(),
                );
              }}
            >
              {t("fwPath.edit")}
            </Button>
          </div>
          {origin && origin !== path && (
            <PathDisplay path={origin} label={t("fwPath.source")} />
          )}
          <PathDisplay
            path={path}
            label={t("fwPath.local")}
            reveal
            onReveal={
              selected ? () => openFirmwareCacheEntry(selected) : undefined
            }
          />
        </div>
      )}
      <div className={summary ? "hidden" : "flex flex-wrap gap-2"}>
        <Input
          id="direct-flash-path"
          className="min-w-[220px] flex-1"
          value={path}
          placeholder={t("directFlash.pathPlaceholder")}
          disabled={busy}
          onChange={(event) => {
            setEditing("");
            onPathChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) {
              return;
            }
            if (event.key === "Enter" && !busy && path.trim()) {
              event.preventDefault();
              setEditing("");
              onInspect(path);
            }
          }}
        />
        <Button
          variant="outline"
          disabled={busy || !path.trim()}
          onClick={() => {
            setEditing("");
            onInspect(path);
          }}
        >
          {t("directFlash.inspect")}
        </Button>
      </div>
      {inspectError && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive break-words"
        >
          {inspectError}
        </p>
      )}
      {sourceNotice &&
        (sourceNotice.tone === "error" &&
        isTempFileAllocationError(sourceNotice.text) ? (
          <div
            role="alert"
            className="grid gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs text-destructive"
          >
            <p className="break-words">{sourceNotice.text}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={onDownloadAndInspect}
              >
                <Download aria-hidden="true" size={13} />
                {t("directFlash.retryDownload", {
                  defaultValue: "Retry download",
                })}
              </Button>
              {onOpenSettings && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => onOpenSettings("cache")}
                >
                  {t("directFlash.manageCacheSettings", {
                    defaultValue: "Manage cache in Settings",
                  })}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <p
            role={sourceNotice.tone === "error" ? "alert" : "status"}
            className={
              sourceNotice.tone === "error"
                ? "rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive break-words"
                : "rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground break-words"
            }
          >
            {sourceNotice.text}
          </p>
        ))}
      {remoteRoute?.action === "remote_download" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
          <div className="grid min-w-0 flex-1 gap-1">
            {approvedRootBanner && (
              <span className="font-medium text-emerald-700 dark:text-emerald-400">
                {t("directFlash.trustFolder.added")}
              </span>
            )}
            <span className="min-w-0 break-words text-muted-foreground">
              {t("directFlash.route.downloadReady", {
                root: remoteRoute.matchedRoot ?? "",
              })}
            </span>
          </div>
          <Button
            variant={primaryMatch ? "outline" : "default"}
            size="sm"
            disabled={busy}
            onClick={onDownloadAndInspect}
          >
            <Download aria-hidden="true" size={14} />
            {t("directFlash.downloadAndInspect")}
          </Button>
        </div>
      )}
      {remoteRoute?.action === "remote_directory" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
          <span className="min-w-0 flex-1 break-words text-muted-foreground">
            {t("directFlash.route.directoryHint")}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onBrowse("file")}
          >
            <FileArchive aria-hidden="true" size={14} />
            {t("directFlash.browseFile")}
          </Button>
        </div>
      )}
      {remoteRoute?.action === "remote_unconfigured" &&
        (remoteRoute.reason === "no_roots_configured" ||
          remoteRoute.reason === "unapproved_root") &&
        remoteRoute.suggestedRoot && (
          <div className="grid gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5 text-xs">
            <p className="font-medium">{t("directFlash.trustFolder.title")}</p>
            <code
              className="min-w-0 max-w-full wrap-anywhere rounded bg-muted px-2 py-1 font-mono"
              title={remoteRoute.suggestedRoot}
            >
              {remoteRoute.suggestedRoot}
            </code>
            <p className="text-muted-foreground">
              {t("directFlash.trustFolder.body")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="default"
                size="sm"
                disabled={busy}
                onClick={() =>
                  onApproveSuggestedRoot(remoteRoute.suggestedRoot!)
                }
              >
                {t("directFlash.trustFolder.add")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={onDismissRemoteRoute}
              >
                {t("directFlash.trustFolder.cancel")}
              </Button>
              {approveRootError && (
                <span className="min-w-0 flex-1 break-words text-destructive">
                  {approveRootError}
                </span>
              )}
            </div>
          </div>
        )}
      {remoteRoute?.action === "remote_unconfigured" &&
        !(
          (remoteRoute.reason === "no_roots_configured" ||
            remoteRoute.reason === "unapproved_root") &&
          remoteRoute.suggestedRoot
        ) && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive break-words"
          >
            <span className="min-w-0 flex-1 break-words">
              {remoteRoute.reason === "missing_python"
                ? t("directFlash.route.missingPython", {
                    root: remoteRoute.matchedRoot ?? "",
                  })
                : remoteRoute.reason === "no_roots_configured"
                  ? t("directFlash.route.noRootsConfigured")
                  : t("directFlash.route.unapprovedRoot")}
            </span>
            {onOpenSettings && (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={busy}
                onClick={() => onOpenSettings("download")}
              >
                {t("directFlash.openSettings", {
                  defaultValue: "Open Settings",
                })}
              </Button>
            )}
          </div>
        )}
      {!remoteRoute && showDownload && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            {t("directFlash.downloadCacheHint")}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onDownloadAndInspect}
          >
            <Download aria-hidden="true" size={14} />
            {t("directFlash.downloadAndInspect")}
          </Button>
        </div>
      )}
      {downloadProgress && (
        <div className="grid gap-1.5 rounded-md border p-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span role="status" className="font-medium">
              {formatDownloadPhase(downloadProgress)}
            </span>
            <div className="flex items-center gap-2">
              {downloadProgress.total > 0 &&
                downloadProgress.phase !== "checking_source" &&
                downloadProgress.phase !== "inspecting" && (
                  <span className="font-mono text-muted-foreground">
                    {formatBytes(downloadProgress.bytes)} /{" "}
                    {formatBytes(downloadProgress.total)}
                    {(() => {
                      const stats = formatTransferStats(
                        downloadProgress.bytesPerSec,
                        downloadProgress.etaSeconds,
                      );
                      return stats ? ` · ${stats}` : "";
                    })()}
                  </span>
                )}
              {downloading && downloadProgress.phase !== "inspecting" && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  disabled={cancellingDownload}
                  onClick={onCancelDownload}
                >
                  {cancellingDownload
                    ? t("directFlash.cancellingDownload")
                    : t("directFlash.cancelDownload")}
                </Button>
              )}
            </div>
          </div>
          {((downloadProgress.total > 0 &&
            downloadProgress.phase !== "checking_source" &&
            downloadProgress.phase !== "inspecting") ||
            downloadProgress.phase === "allocating") && (
            <Progress
              value={
                downloadProgress.phase === "allocating" &&
                downloadProgress.bytes === 0
                  ? null
                  : Math.floor(
                      (downloadProgress.bytes /
                        Math.max(1, downloadProgress.total)) *
                        100,
                    )
              }
              className="h-1.5"
            />
          )}
        </div>
      )}
      {primaryMatch && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs">
          <div className="grid min-w-0 flex-1 gap-0.5">
            <span className="font-medium break-words text-foreground">
              {t("directFlash.cachedAvailable")}
            </span>
            <span className="break-words text-muted-foreground">
              {t("directFlash.cachedAvailableOffline", {
                size: formatBytes(primaryMatch.cachedBytes),
                age: formatRelativeTime(primaryMatch.lastUsedAt, locale()),
              })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {matchedExtracted && (
              <div className="flex items-center gap-1">
                <Button
                  variant="default"
                  size="sm"
                  disabled={busy}
                  onClick={() => onUseCachedEntry?.(matchedExtracted)}
                >
                  {t("directFlash.useExtracted")}
                </Button>
                {desktop() && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="px-2"
                    disabled={busy}
                    aria-label={t("directFlash.openFolder")}
                    title={t("directFlash.openFolder")}
                    onClick={() => openEntry(matchedExtracted)}
                  >
                    <FolderOpen aria-hidden="true" size={13} />
                  </Button>
                )}
              </div>
            )}
            {matchedDownload && (
              <div className="flex items-center gap-1">
                <Button
                  variant={matchedExtracted ? "outline" : "default"}
                  size="sm"
                  disabled={busy}
                  onClick={() => onUseCachedEntry?.(matchedDownload)}
                >
                  {t("directFlash.useDownloaded")}
                </Button>
                {desktop() && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="px-2"
                    disabled={busy}
                    aria-label={t("directFlash.openFolder")}
                    title={t("directFlash.openFolder")}
                    onClick={() => openEntry(matchedDownload)}
                  >
                    <FolderOpen aria-hidden="true" size={13} />
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {!hasResolved && visibleRecentPaths.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">
            {t("directFlash.recent")}:
          </span>
          {visibleRecentPaths.map((recent) => (
            <Button
              key={recent}
              variant="ghost"
              size="sm"
              className="h-auto max-w-full px-2 py-1 text-left text-xs whitespace-normal wrap-anywhere"
              disabled={busy}
              title={recent}
              onClick={() => onSelectRecent(recent)}
            >
              {recent}
            </Button>
          ))}
        </div>
      )}
      {shownCachedEntries.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">
            {t("directFlash.cachedSection")}:
          </span>
          {versions.length > 5 && (
            <Button
              variant="secondary"
              size="xs"
              aria-expanded={allCached}
              onClick={() => setAllCached((v) => !v)}
            >
              {allCached
                ? t("selftest.list.collapse")
                : t("selftest.list.showAll") + " (" + versions.length + ")"}
            </Button>
          )}
          {shownCachedEntries.map((entry) => (
            <div key={entry.key} className="flex max-w-full items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                className="h-auto min-w-0 shrink flex-wrap justify-start gap-1.5 px-2 py-1 text-left text-xs whitespace-normal"
                disabled={busy}
                title={`${entry.sourcePath}\n${entry.payloadPath}`}
                onClick={() => onUseCachedEntry?.(entry)}
              >
                <Badge
                  variant="secondary"
                  className="min-h-4 px-1 py-0 text-[10px] leading-tight"
                >
                  {t(
                    entry.kind === "extracted"
                      ? "flashCache.kind.extracted"
                      : "flashCache.kind.download",
                  )}
                </Badge>
                <span className="min-w-0 wrap-anywhere">
                  {cacheDisplayName(entry)}{" "}
                  {distinctCacheLabel(entry, cachedEntries)}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {formatBytes(entry.cachedBytes)} ·{" "}
                  {formatRelativeTime(entry.lastUsedAt, locale())}
                </span>
              </Button>
              {desktop() && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 w-6 px-0"
                  disabled={busy}
                  aria-label={t("directFlash.openFolder")}
                  title={t("directFlash.openFolder")}
                  onClick={() => openEntry(entry)}
                >
                  <FolderOpen aria-hidden="true" size={12} />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
