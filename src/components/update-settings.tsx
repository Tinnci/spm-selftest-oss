import { Download, FolderOpen, RefreshCw } from "lucide-react";
import { revealPath } from "@/api/shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { useDesktopUpdate } from "@/hooks/useDesktopUpdate";
import { t } from "@/i18n";

export function UpdateSettings({
  update,
  collecting,
  version,
}: {
  update: ReturnType<typeof useDesktopUpdate>;
  collecting: boolean;
  version?: string;
}) {
  const {
    status,
    availableVersion,
    portable,
    portableReplace,
    progress,
    installerPath,
  } = update;
  const waiting =
    status === "checking" || status === "installing" || status === "launching";
  const restartRequired = status === "restartRequired";
  const hasUpdate = Boolean(availableVersion) || restartRequired;

  const progressText = (() => {
    if (status !== "installing") return "";
    if (!progress) return t("settings.update.installing");
    if (progress.stage === "downloading") {
      if (progress.total && progress.total > 0) {
        const percent = Math.min(
          100,
          Math.round((progress.downloaded / progress.total) * 100),
        );
        return t("settings.update.stage.downloadingPercent", { percent });
      }
      return t("settings.update.stage.downloading");
    }
    return t(`settings.update.stage.${progress.stage}`);
  })();

  const message =
    status === "installing"
      ? progressText
      : status === "idle" && availableVersion
        ? t("settings.update.available", { version: availableVersion })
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

  const formattedVersion = version ? `v${version.replace(/^v/i, "")}` : null;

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
          variant={availableVersion ? "default" : "outline"}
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
          {t(
            availableVersion
              ? "settings.update.install"
              : "settings.update.check",
          )}
        </Button>
        {status === "manualInstall" && installerPath ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void revealPath(installerPath).catch(() => {})}
          >
            <FolderOpen aria-hidden="true" size={14} />
            {t("settings.update.openInstaller")}
          </Button>
        ) : null}
        <span className="settings-update-live" role="status" aria-live="polite">
          {message ? (
            status === "idle" && availableVersion ? (
              <Badge variant="secondary">{message}</Badge>
            ) : (
              <span className="quiet settings-update-status">{message}</span>
            )
          ) : null}
        </span>
      </div>
      {status === "installing" ? (
        <Progress
          value={progressValue}
          aria-label={progressText || t("settings.update.installing")}
        />
      ) : null}
      {portable && !portableReplace && availableVersion ? (
        <p className="quiet settings-note text-xs">
          {t("settings.update.portableHint")}
        </p>
      ) : null}
    </section>
  );
}
