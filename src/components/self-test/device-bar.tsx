import { useSelfTestHost } from "@/selftest/host-context";
import { Info, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SelfTestEnv } from "@/api/self_test";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export function DeviceBar({
  env,
  scanning,
  adbBusy,
  onScan,
  onRestart,
  onConfigured,
}: {
  env: SelfTestEnv | null;
  scanning: boolean;
  adbBusy: boolean;
  onScan: () => void;
  onRestart: () => void;
  onConfigured: () => void;
}) {
  const { t } = useTranslation();
  const { adbSetup: Setup } = useSelfTestHost();
  const outside = env?.adb_found && env.adb_on_path === false && env.adb_path;
  return (
    <div className="settings-actions">
      <Badge
        variant={env?.adb_found ? "secondary" : "outline"}
        title={t("selftest.adbAutoRefresh")}
      >
        {env?.adb_found
          ? `${t("selftest.adbReady")} · ${env.adb_version}`
          : t("selftest.adbMissing")}
      </Badge>
      <Button
        variant="outline"
        size="sm"
        disabled={scanning || adbBusy}
        onClick={onScan}
      >
        {scanning ? <Spinner /> : <RefreshCw aria-hidden="true" />}
        {t("selftest.refreshEnv")}
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={adbBusy}
        onClick={onRestart}
      >
        {adbBusy ? <Spinner /> : <RefreshCw aria-hidden="true" />}
        {t("selftest.adbRestart")}
      </Button>
      {Setup && env && (!env.adb_found || outside) && (
        <Setup
          path={outside || undefined}
          disabled={scanning || adbBusy}
          onConfigured={onConfigured}
        />
      )}
      {!Setup && outside && (
        <div
          className="flex min-w-0 basis-full gap-2 rounded-md bg-muted px-3 py-2 text-xs leading-5"
          role="status"
        >
          <Info
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <p>{t("selftest.adbOutsidePath")}</p>
            <code className="block select-text break-all text-muted-foreground">
              {env.adb_path}
            </code>
          </div>
        </div>
      )}
    </div>
  );
}
