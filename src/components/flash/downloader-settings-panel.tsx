import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, CircleDashed, FolderOpen, Save } from "lucide-react";
import {
  getDownloaderConfig,
  pickFlashPath,
  saveDownloaderConfig,
  type DownloaderConfigOverview,
} from "@/api/flash";
import { formatErrorMessage } from "@/api/transport";
import { t } from "@/i18n";
import { compactPath } from "@/selftest/flash-i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAsyncAction } from "@/hooks/useAsyncAction";

export function DownloaderSettingsPanel({ disabled }: { disabled?: boolean }) {
  const [overview, setOverview] = useState<DownloaderConfigOverview | null>(
    null,
  );
  const [pythonPath, setPythonPath] = useState("");
  const [rootsText, setRootsText] = useState("");
  const [statusTone, setStatusTone] = useState<"ok" | "err">("ok");
  const formatErr = useCallback((error: unknown) => {
    setStatusTone("err");
    return formatErrorMessage(error);
  }, []);
  const { busy, status, setStatus, run } = useAsyncAction(formatErr);

  const load = useCallback(async () => {
    try {
      const data = await getDownloaderConfig();
      if (!data) return;
      setOverview(data);
      setPythonPath(data.pythonPath ?? "");
      setRootsText(data.approvedRoots.join("\n"));
    } catch (error) {
      setStatusTone("err");
      setStatus(formatErrorMessage(error));
    }
  }, [setStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleBrowsePython() {
    const picked = await pickFlashPath("tool");
    if (!picked) return;
    setPythonPath(picked);
    setStatus("");
  }

  async function handleSave() {
    await run(async () => {
      const roots = rootsText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const updated = await saveDownloaderConfig(
        pythonPath.trim() || null,
        roots,
      );
      setOverview(updated);
      setPythonPath(updated.pythonPath ?? "");
      setRootsText(updated.approvedRoots.join("\n"));
      setStatusTone("ok");
      setStatus(t("flashDownloader.saved"));
    });
  }

  const effectiveBusy = Boolean(disabled) || busy;

  return (
    <div className="grid gap-2.5">
      <p className="text-xs text-muted-foreground">
        {t("flashDownloader.description")}
      </p>
      <div className="grid gap-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium">
            {t("flashDownloader.pythonLabel")}
          </span>
          {overview && (
            <Badge variant={overview.pythonValid ? "secondary" : "outline"}>
              {overview.pythonValid ? (
                <CheckCircle2
                  aria-hidden="true"
                  size={12}
                  className="text-emerald-500"
                />
              ) : (
                <CircleDashed
                  aria-hidden="true"
                  size={12}
                  className="text-muted-foreground"
                />
              )}
              {overview.embeddedPython && !pythonPath.trim()
                ? t("flashDownloader.pythonEmbedded")
                : overview.pythonValid
                  ? t("flashDownloader.pythonValid")
                  : t("flashDownloader.pythonMissing")}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Input
            value={pythonPath}
            placeholder={t("flashDownloader.pythonPlaceholder")}
            disabled={effectiveBusy}
            title={pythonPath || undefined}
            className="min-w-0 flex-1 font-mono text-xs"
            onChange={(event) => {
              setPythonPath(event.target.value);
              setStatus("");
            }}
          />
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={effectiveBusy}
            onClick={() => void handleBrowsePython()}
          >
            <FolderOpen aria-hidden="true" size={13} />
            {t("flashTools.browseFile")}
          </Button>
        </div>
        {overview?.resolvedPython && (
          <p
            className="min-w-0 truncate font-mono text-[11px] text-muted-foreground"
            title={overview.resolvedPython}
          >
            {compactPath(overview.resolvedPython, 56)}
          </p>
        )}
      </div>

      <label className="grid gap-1 text-xs">
        <span className="font-medium">{t("flashDownloader.rootsLabel")}</span>
        <Textarea
          value={rootsText}
          placeholder={t("flashDownloader.rootsPlaceholder")}
          disabled={effectiveBusy}
          className="min-h-16 font-mono text-xs"
          onChange={(event) => {
            setRootsText(event.target.value);
            setStatus("");
          }}
        />
      </label>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {t("flashDownloader.sessionNote")}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={effectiveBusy}
          onClick={() => void handleSave()}
        >
          <Save aria-hidden="true" size={13} />
          {t("flashDownloader.save")}
        </Button>
      </div>

      {status && (
        <p
          role="status"
          className={
            statusTone === "err"
              ? "break-words text-xs text-destructive"
              : "break-words text-xs text-muted-foreground"
          }
        >
          {status}
        </p>
      )}
    </div>
  );
}
