import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  FolderOpen,
  RotateCcw,
  Search,
  Wrench,
} from "lucide-react";
import {
  configureFlashToolPath,
  getFlashToolsOverview,
  pickFlashPath,
  resetFlashTools,
  scanFlashTools,
  type FlashToolKind,
  type FlashToolsOverview,
} from "@/api/flash";
import { useToast } from "@/components/ui/toast";
import {
  notifyToolScan,
  PathAction,
  PlatformToolsInstall,
} from "@/components/tool-setup";
import { revealPath, runShellAction } from "@/api/shell";
import { t } from "@/i18n";
import { localizeFlashText } from "@/selftest/flash-i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAsyncAction } from "@/hooks/useAsyncAction";

function toolLabel(kind: FlashToolKind): string {
  return t(`flashTools.kind.${kind}`);
}

export function FlashToolsPanel({
  toolsRevision = 0,
  disabled = false,
  onChanged,
}: {
  toolsRevision?: number;
  disabled?: boolean;
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [overview, setOverview] = useState<FlashToolsOverview | null>(null);
  const { busy, status, setStatus, run } = useAsyncAction();

  const load = useCallback(async () => {
    try {
      setOverview(await getFlashToolsOverview());
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }, [setStatus]);

  useEffect(() => {
    void load();
  }, [load, toolsRevision]);

  async function handleScan() {
    await run(async () => {
      const result = await scanFlashTools();
      notifyToolScan(toast, result.overview);
      setOverview(result.overview);
      setStatus(
        t("flashTools.scanDone", {
          count: result.found.length,
          saved: result.saved.length,
          method: result.method,
        }),
      );
      onChanged?.();
    });
  }

  async function handleBrowse(
    kind?: FlashToolKind,
    pickType: "tool" | "folder" = "tool",
  ) {
    const picked = await pickFlashPath(pickType);
    if (!picked) return;
    await run(async () => {
      const result = await configureFlashToolPath(picked, kind);
      setOverview(result.overview);
      setStatus(
        t("flashTools.configured", {
          tools: result.matched.map(toolLabel).join(", "),
        }),
      );
      onChanged?.();
    });
  }

  async function handleReset(kind?: FlashToolKind) {
    await run(async () => {
      setOverview(await resetFlashTools(kind));
      setStatus(t("flashTools.resetDone"));
      onChanged?.();
    });
  }

  const missingAndroid = overview?.tools.some(
    (item) => !item.valid && (item.kind === "adb" || item.kind === "fastboot"),
  );
  const effectiveBusy = disabled || busy;
  const readyCount = overview?.tools.filter((item) => item.valid).length ?? 0;
  const totalCount = overview?.tools.length ?? 0;
  const hasCustom =
    overview?.tools.some((item) => item.source === "custom") ?? false;

  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-medium">
          <Wrench aria-hidden="true" size={14} />
          <span>{t("flashTools.title")}</span>
          {overview && (
            <Badge variant="outline">
              {t("flashTools.readyCount", {
                ready: readyCount,
                total: totalCount,
              })}
            </Badge>
          )}
          {overview?.everythingAvailable && (
            <Badge variant="outline">{t("flashTools.everythingReady")}</Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            disabled={effectiveBusy}
            onClick={() => void handleScan()}
          >
            <Search aria-hidden="true" size={13} />
            {busy ? t("flashTools.scanning") : t("flashTools.scanPc")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={effectiveBusy}
            onClick={() => void handleBrowse(undefined, "folder")}
          >
            <FolderOpen aria-hidden="true" size={13} />
            {t("flashTools.browseFolder")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={effectiveBusy || !hasCustom}
            onClick={() => void handleReset()}
          >
            <RotateCcw aria-hidden="true" size={13} />
            {t("flashTools.resetAll")}
          </Button>
        </div>
      </div>

      {missingAndroid && (
        <PlatformToolsInstall
          disabled={effectiveBusy}
          onConfigured={(next) => {
            setOverview(next);
            onChanged?.();
          }}
        />
      )}
      {overview && (
        <div className="grid min-w-0 gap-1.5">
          {overview.tools.map((item) => (
            <div
              key={item.kind}
              className="grid min-w-0 gap-1 rounded border px-2.5 py-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {item.warning ? (
                    <AlertTriangle
                      aria-hidden="true"
                      size={14}
                      className="shrink-0 text-amber-500"
                    />
                  ) : item.valid ? (
                    <CheckCircle2
                      aria-hidden="true"
                      size={14}
                      className="shrink-0 text-emerald-500"
                    />
                  ) : (
                    <CircleDashed
                      aria-hidden="true"
                      size={14}
                      className="shrink-0 text-muted-foreground"
                    />
                  )}
                  <span className="font-medium">{toolLabel(item.kind)}</span>
                  <Badge variant={item.valid ? "secondary" : "outline"}>
                    {t(`flashTools.source.${item.source}`)}
                  </Badge>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {item.path && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={effectiveBusy}
                      aria-label={t("flashTools.openPath")}
                      title={t("flashTools.openPath")}
                      onClick={() =>
                        runShellAction(
                          "reveal-tool-path",
                          () => revealPath(item.path!),
                          (msg) => toast.error(msg),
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
                    onClick={() => void handleBrowse(item.kind, "tool")}
                  >
                    {t("flashTools.browseFile")}
                  </Button>
                  {item.source === "custom" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={effectiveBusy}
                      onClick={() => void handleReset(item.kind)}
                    >
                      {t("flashTools.resetOne")}
                    </Button>
                  )}
                </div>
              </div>
              <p
                className="min-w-0 select-text break-all pl-5 font-mono text-xs text-muted-foreground"
                title={item.path ?? undefined}
              >
                {item.path ?? "—"}
              </p>
              {item.path &&
                item.valid &&
                overview.missingFromPath?.includes(item.kind) && (
                  <div className="pl-5">
                    <PathAction
                      kind={item.kind}
                      path={item.path}
                      disabled={effectiveBusy}
                    />
                  </div>
                )}
              {item.warning && (
                <p className="pl-5 text-xs text-amber-600 dark:text-amber-400">
                  {localizeFlashText(item.warning)}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      <p className="rounded border border-dashed px-2.5 py-1.5 text-xs text-muted-foreground">
        {t("flashTools.dropHint")}
      </p>

      {status && (
        <p role="status" className="text-xs text-muted-foreground">
          {status}
        </p>
      )}
    </div>
  );
}
