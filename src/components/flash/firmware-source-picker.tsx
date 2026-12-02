import {
  ClipboardPaste,
  Download,
  FileArchive,
  FolderOpen,
} from "lucide-react";
import type { FirmwareDownloadProgress, FirmwarePathRoute } from "@/api/flash";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { t } from "@/i18n";
import {
  compactPath,
  formatBytes,
  formatDownloadPhase,
  formatTransferStats,
} from "@/selftest/flash-i18n";

export function FirmwareSourcePicker({
  path,
  busy,
  inspectError,
  remoteRoute,
  approvedRootBanner,
  approveRootError,
  showDownload,
  downloadProgress,
  downloading,
  cancellingDownload,
  hasResolved,
  recentPaths,
  onPathChange,
  onInspect,
  onPasteLink,
  onBrowse,
  onDownloadAndInspect,
  onApproveSuggestedRoot,
  onDismissRemoteRoute,
  onCancelDownload,
  onSelectRecent,
}: {
  path: string;
  busy: boolean;
  inspectError: string;
  remoteRoute: FirmwarePathRoute | null;
  approvedRootBanner: boolean;
  approveRootError: string;
  showDownload: boolean;
  downloadProgress: FirmwareDownloadProgress | null;
  downloading: boolean;
  cancellingDownload: boolean;
  hasResolved: boolean;
  recentPaths: string[];
  onPathChange: (nextPath: string) => void;
  onInspect: (targetPath: string) => void;
  onPasteLink: () => void;
  onBrowse: (kind: "file" | "folder") => void;
  onDownloadAndInspect: () => void;
  onApproveSuggestedRoot: (root: string) => void;
  onDismissRemoteRoute: () => void;
  onCancelDownload: () => void;
  onSelectRecent: (recent: string) => void;
}) {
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
      <div className="flex flex-wrap gap-2">
        <Input
          id="direct-flash-path"
          className="min-w-[220px] flex-1"
          value={path}
          placeholder={t("directFlash.pathPlaceholder")}
          disabled={busy}
          onChange={(event) => onPathChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) {
              return;
            }
            if (event.key === "Enter" && !busy && path.trim()) {
              event.preventDefault();
              onInspect(path);
            }
          }}
        />
        <Button
          variant="outline"
          disabled={busy || !path.trim()}
          onClick={() => onInspect(path)}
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
            variant="default"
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
              className="min-w-0 max-w-full truncate rounded bg-muted px-2 py-1 font-mono"
              title={remoteRoute.suggestedRoot}
            >
              {compactPath(remoteRoute.suggestedRoot, 64)}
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
          <p
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive break-words"
          >
            {remoteRoute.reason === "missing_python"
              ? t("directFlash.route.missingPython", {
                  root: remoteRoute.matchedRoot ?? "",
                })
              : remoteRoute.reason === "no_roots_configured"
                ? t("directFlash.route.noRootsConfigured")
                : t("directFlash.route.unapprovedRoot")}
          </p>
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
          {downloadProgress.total > 0 &&
            downloadProgress.phase !== "checking_source" &&
            downloadProgress.phase !== "inspecting" && (
              <Progress
                value={Math.floor(
                  (downloadProgress.bytes /
                    Math.max(1, downloadProgress.total)) *
                    100,
                )}
                className="h-1.5"
              />
            )}
        </div>
      )}
      {!hasResolved && recentPaths.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">
            {t("directFlash.recent")}:
          </span>
          {recentPaths.slice(0, 3).map((recent) => (
            <Button
              key={recent}
              variant="ghost"
              size="sm"
              className="h-6 max-w-64 truncate px-2 text-xs"
              disabled={busy}
              title={recent}
              onClick={() => onSelectRecent(recent)}
            >
              {compactPath(recent, 36)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
