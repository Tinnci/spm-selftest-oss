import { useCallback, useEffect, useState } from "react";
import { FolderOpen, Save, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  getLogOverview,
  pruneFlashLogsNow,
  revealPath,
  updateLogConfig,
  type LogConfig,
  type LogOverview,
} from "@/api/shell";
import { desktop } from "@/api/transport";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function LogSettingsPanel({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [overview, setOverview] = useState<LogOverview | null>(null);
  const [draft, setDraft] = useState<LogConfig>({
    maxFlashLogFiles: 100,
    maxFlashLogDays: 30,
    maxFlashLogMb: 50,
    maxAppLogMb: 2,
  });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!desktop()) return;
    try {
      const next = await getLogOverview();
      setOverview(next);
      setDraft(next.config);
    } catch {}
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSave() {
    setBusy(true);
    try {
      const next = await updateLogConfig(draft);
      setOverview(next);
      setDraft(next.config);
      toast.success(t("logSettings.saved"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function handlePrune() {
    setBusy(true);
    try {
      const next = await pruneFlashLogsNow();
      setOverview(next);
      toast.success(t("logSettings.pruned"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const effectiveDisabled = Boolean(disabled) || busy;

  if (!overview) {
    return (
      <p className="text-xs text-muted-foreground">
        {t("logSettings.loading")}
      </p>
    );
  }

  return (
    <div className="grid gap-3 text-xs">
      <p className="text-muted-foreground">
        {t("logSettings.summary", {
          count: overview.flashLogCount,
          flashSize: formatSize(overview.flashLogBytes),
          appSize: formatSize(overview.appLogBytes),
        })}
      </p>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="grid gap-1">
          <span className="text-muted-foreground">
            {t("logSettings.maxFlashFiles")}
          </span>
          <Input
            type="number"
            min={10}
            max={500}
            disabled={effectiveDisabled}
            value={draft.maxFlashLogFiles}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                maxFlashLogFiles: Number(event.target.value) || 10,
              }))
            }
          />
        </label>
        <label className="grid gap-1">
          <span className="text-muted-foreground">
            {t("logSettings.maxFlashDays")}
          </span>
          <Input
            type="number"
            min={1}
            max={365}
            disabled={effectiveDisabled}
            value={draft.maxFlashLogDays}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                maxFlashLogDays: Number(event.target.value) || 1,
              }))
            }
          />
        </label>
        <label className="grid gap-1">
          <span className="text-muted-foreground">
            {t("logSettings.maxFlashMb")}
          </span>
          <Input
            type="number"
            min={10}
            max={500}
            disabled={effectiveDisabled}
            value={draft.maxFlashLogMb}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                maxFlashLogMb: Number(event.target.value) || 10,
              }))
            }
          />
        </label>
        <label className="grid gap-1">
          <span className="text-muted-foreground">
            {t("logSettings.maxAppMb")}
          </span>
          <Input
            type="number"
            min={1}
            max={20}
            disabled={effectiveDisabled}
            value={draft.maxAppLogMb}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                maxAppLogMb: Number(event.target.value) || 1,
              }))
            }
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={effectiveDisabled}
          onClick={() => void handleSave()}
        >
          <Save aria-hidden="true" size={14} />
          {t("logSettings.save")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={effectiveDisabled}
          onClick={() => void handlePrune()}
        >
          <Trash2 aria-hidden="true" size={14} />
          {t("logSettings.pruneNow")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void revealPath(overview.flashLogDir).catch(() => {})}
        >
          <FolderOpen aria-hidden="true" size={14} />
          {t("logSettings.openFlashDir")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void revealPath(overview.appLogPath).catch(() => {})}
        >
          <FolderOpen aria-hidden="true" size={14} />
          {t("settings.openAppLog")}
        </Button>
      </div>
    </div>
  );
}
