import {
  ChevronRight,
  Download,
  ExternalLink,
  FolderOpen,
  RefreshCw,
} from "lucide-react";
import { openReleases, revealPath, runShellAction } from "@/api/shell";
import { desktop } from "@/api/transport";
import { useToast } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { UpdateNotes } from "@/components/update-notes";
import type { useDesktopUpdate } from "@/hooks/useDesktopUpdate";
import { t } from "@/i18n";
import { parseAppBuildInfo, type UpdateChannel } from "@/preferences";
import { formatBytes, formatTransferStats } from "@/selftest/flash-i18n";

export function UpdateSettings({
  update,
  collecting,
  version,
  channel,
  onChannelChange,
}: {
  update: ReturnType<typeof useDesktopUpdate>;
  collecting: boolean;
  version?: string;
  channel?: UpdateChannel;
  onChannelChange?: (channel: UpdateChannel) => void;
}) {
  const toast = useToast();
  const {
    status,
    checkState,
    availableVersion,
    latestVersion,
    notes,
    releaseUrl,
    promotedEquivalent,
    portable,
    portableReplace,
    progress,
    installerPath,
  } = update;
  const effectiveChannel = channel ?? update.channel;
  const buildInfo = parseAppBuildInfo(version ?? "");
  const waiting =
    status === "checking" || status === "installing" || status === "launching";
  const restartRequired = status === "restartRequired";
  const hasUpdate = Boolean(availableVersion) || restartRequired;
  const isAhead = checkState === "aheadOfChannel" && !availableVersion;

  const progressText = (() => {
    if (status !== "installing") return "";
    if (!progress) return t("settings.update.installing");
    if (progress.stage === "downloading") {
      const stats = formatTransferStats(
        progress.bytesPerSec,
        progress.etaSeconds,
      );
      if (progress.total && progress.total > 0) {
        const percent = Math.min(
          100,
          Math.round((progress.downloaded / progress.total) * 100),
        );
        const parts = [
          t("settings.update.stage.downloadingPercent", { percent }),
          `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`,
        ];
        if (stats) parts.push(stats);
        return parts.join(" · ");
      }
      const parts = [t("settings.update.stage.downloading")];
      if (progress.downloaded > 0) {
        parts.push(formatBytes(progress.downloaded));
      }
      if (stats) parts.push(stats);
      return parts.join(" · ");
    }
    return t(`settings.update.stage.${progress.stage}`);
  })();

  const message =
    status === "installing"
      ? progressText
      : status === "idle" && availableVersion
        ? t("settings.update.available", { version: availableVersion })
        : isAhead
          ? t("settings.update.aheadOfChannelBadge")
          : status !== "idle"
            ? t(`settings.update.${status}`)
            : "";

  const progressValue =
    status === "installing" &&
    progress?.stage === "downloading" &&
    progress.total &&
    progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  const formattedVersion = buildInfo.version
    ? `v${buildInfo.version.replace(/^v/i, "")}`
    : null;

  const installButtonLabel = promotedEquivalent
    ? t("settings.update.graduateToStable")
    : t("settings.update.install");

  const installButtonVariant =
    availableVersion && !(promotedEquivalent && effectiveChannel === "dev")
      ? "default"
      : "outline";

  return (
    <section
      className="settings-update-card"
      data-available={hasUpdate ? "true" : undefined}
      aria-label={t("settings.update")}
    >
      <div className="settings-update-main">
        <span className="settings-update-title">{t("settings.update")}</span>
        {formattedVersion ? (
          <span className="settings-update-version">{formattedVersion}</span>
        ) : null}
        <Button
          type="button"
          variant={installButtonVariant}
          size="sm"
          disabled={
            waiting ||
            restartRequired ||
            (Boolean(availableVersion) && collecting)
          }
          onClick={() =>
            void (availableVersion ? update.install() : update.checkForUpdate())
          }
        >
          {availableVersion ? (
            <Download aria-hidden="true" size={14} />
          ) : (
            <RefreshCw aria-hidden="true" size={14} />
          )}
          {availableVersion ? installButtonLabel : t("settings.update.check")}
        </Button>
        {isAhead ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              if (desktop())
                runShellAction("open-releases", openReleases, (msg) =>
                  toast.error(msg),
                );
            }}
          >
            <ExternalLink aria-hidden="true" size={14} />
            {t("settings.update.openReleases")}
          </Button>
        ) : null}
        {status === "manualInstall" && installerPath ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              runShellAction(
                "reveal-installer",
                () => revealPath(installerPath),
                (msg) => toast.error(msg),
              )
            }
          >
            <FolderOpen aria-hidden="true" size={14} />
            {t("settings.update.openInstaller")}
          </Button>
        ) : null}
        <span className="settings-update-live" role="status" aria-live="polite">
          {message ? (
            (status === "idle" && availableVersion) || isAhead ? (
              <Badge variant="secondary">{message}</Badge>
            ) : (
              <span className="quiet settings-update-status">{message}</span>
            )
          ) : null}
        </span>
      </div>
      {update.restartError ? (
        <p role="alert" className="text-xs text-destructive">
          {t("app.restartFailed")}
        </p>
      ) : null}
      {status === "installing" ? (
        <Progress
          value={progressValue}
          aria-label={progressText || t("settings.update.installing")}
        />
      ) : null}
      {onChannelChange ? (
        <div className="settings-update-channel">
          <span className="quiet text-xs">
            {t("settings.update.channelLabel")}
          </span>
          <div
            className="settings-actions"
            role="group"
            aria-label={t("settings.update.channelLabel")}
          >
            <Button
              type="button"
              variant={effectiveChannel === "stable" ? "secondary" : "outline"}
              size="sm"
              aria-pressed={effectiveChannel === "stable"}
              disabled={status === "installing" || status === "launching"}
              onClick={() => onChannelChange("stable")}
            >
              {t("settings.update.channelStable")}
            </Button>
            <Button
              type="button"
              variant={effectiveChannel === "dev" ? "secondary" : "outline"}
              size="sm"
              aria-pressed={effectiveChannel === "dev"}
              disabled={status === "installing" || status === "launching"}
              onClick={() => onChannelChange("dev")}
            >
              {t("settings.update.channelDev")}
            </Button>
          </div>
        </div>
      ) : null}
      {promotedEquivalent && availableVersion ? (
        <p className="quiet settings-note text-xs">
          {t(
            effectiveChannel === "dev"
              ? "settings.update.promotedEquivalentDevHint"
              : "settings.update.promotedEquivalentStableHint",
            { version: availableVersion },
          )}
        </p>
      ) : null}
      {isAhead && latestVersion && buildInfo.version ? (
        <p className="quiet settings-note text-xs">
          {t("settings.update.aheadOfChannelSummary", {
            current: buildInfo.version.replace(/^v/i, ""),
            latest: latestVersion.replace(/^v/i, ""),
          })}
        </p>
      ) : null}
      {effectiveChannel === "dev" ? (
        <p className="quiet settings-note text-xs">
          {t("settings.update.devWarning")}
        </p>
      ) : buildInfo.isDevBuild && !availableVersion ? (
        <p className="quiet settings-note text-xs">
          {t("settings.update.waitingForStable")}
        </p>
      ) : null}
      {notes && availableVersion ? (
        <UpdateNotes notes={notes} releaseUrl={releaseUrl} />
      ) : notes && checkState === "upToDate" && buildInfo.version ? (
        <details className="settings-update-whats-new">
          <summary className="quiet text-xs">
            <ChevronRight
              size={14}
              className="settings-disclosure-chevron"
              aria-hidden="true"
            />
            <span>
              {t("settings.update.whatsNew", {
                version: buildInfo.version.replace(/^v/i, ""),
              })}
            </span>
          </summary>
          <UpdateNotes notes={notes} releaseUrl={releaseUrl} />
        </details>
      ) : null}
      {portable && !portableReplace && availableVersion ? (
        <p className="quiet settings-note text-xs">
          {t("settings.update.portableHint")}
        </p>
      ) : null}
    </section>
  );
}
