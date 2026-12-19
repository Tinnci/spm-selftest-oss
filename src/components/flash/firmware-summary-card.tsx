import { FolderOpen, Search } from "lucide-react";
import type { FlashEngine, ResolvedFirmware } from "@/api/flash";
import { revealPath, runShellAction } from "@/api/shell";
import { desktop } from "@/api/transport";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { FlashFileDisplay } from "./path-display";
import { localizeFlashText } from "@/selftest/flash-i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";

export const FASTBOOT_PARTITIONS = [
  "boot",
  "init_boot",
  "vendor_boot",
  "dtbo",
  "recovery",
  "system",
  "system_ext",
  "vendor",
  "product",
  "odm",
];

export function flashEngineLabel(engine: FlashEngine): string {
  return t(`directFlash.engine.${engine}`);
}

export function FirmwareSummaryCard({
  resolved,
  candidate,
  onCandidateChange,
  daPath,
  onDaPathChange,
  authPath,
  onAuthPathChange,
  expectedProduct,
  onExpectedProductChange,
  partition,
  onPartitionChange,
  onBrowseDa,
  onBrowseAuth,
  onScanTools,
  onBrowseToolFile,
  onBrowseToolFolder,
  scanningTools = false,
  toolNotice = null,
  cachedHit = false,
  busy,
}: {
  resolved: ResolvedFirmware;
  candidate: string;
  onCandidateChange: (value: string) => void;
  daPath: string;
  onDaPathChange: (value: string) => void;
  authPath: string;
  onAuthPathChange: (value: string) => void;
  expectedProduct: string;
  onExpectedProductChange: (value: string) => void;
  partition: string;
  onPartitionChange: (value: string) => void;
  onBrowseDa: () => void;
  onBrowseAuth: () => void;
  onScanTools?: () => void;
  onBrowseToolFile?: () => void;
  onBrowseToolFolder?: () => void;
  scanningTools?: boolean;
  toolNotice?: { tone: "info" | "error"; text: string } | null;
  cachedHit?: boolean;
  busy: boolean;
}) {
  const toast = useToast();
  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        {resolved.engine ? (
          <Badge variant="secondary">{flashEngineLabel(resolved.engine)}</Badge>
        ) : (
          <Badge variant="outline">{t("directFlash.chooseCandidate")}</Badge>
        )}
        {cachedHit && (
          <Badge variant="secondary">{t("directFlash.cachedBadge")}</Badge>
        )}
        {resolved.isRemote && (
          <Badge variant="outline">{t("directFlash.remoteStaging")}</Badge>
        )}
        {resolved.isArchive && (
          <Badge variant="outline">{t("directFlash.archiveExtract")}</Badge>
        )}
        {resolved.selectedFile && (
          <FlashFileDisplay
            source={resolved.normalizedPath}
            file={resolved.selectedFile}
            archive={resolved.isArchive}
            labeled
          />
        )}
        {desktop() && !resolved.isRemote && resolved.normalizedPath && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto h-6 px-2 text-xs"
            onClick={() =>
              runShellAction(
                "reveal-firmware",
                () => revealPath(resolved.normalizedPath),
                (msg) => toast.error(msg),
              )
            }
          >
            <FolderOpen aria-hidden="true" size={13} />
            {t("directFlash.openFolder")}
          </Button>
        )}
      </div>
      {resolved.summary && (
        <p className="break-words text-muted-foreground">{resolved.summary}</p>
      )}
      {resolved.bootLayout && resolved.bootLayout.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">
            {t("directFlash.bootLayout")}:
          </span>
          {resolved.bootLayout.map((item) => (
            <Badge
              key={item}
              variant={item.endsWith("-debug") ? "destructive" : "outline"}
            >
              {item}
            </Badge>
          ))}
        </div>
      )}
      {!resolved.engineAvailable && resolved.engineHint && (
        <div className="grid gap-2 rounded border border-destructive/40 bg-destructive/5 p-2.5">
          <p className="break-words text-destructive">
            {localizeFlashText(resolved.engineHint)}
          </p>
          {resolved.engine && (
            <div className="flex flex-wrap items-center gap-1.5">
              {onScanTools && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || scanningTools}
                  onClick={onScanTools}
                >
                  <Search aria-hidden="true" size={13} />
                  {scanningTools
                    ? t("flashTools.scanning")
                    : t("flashTools.scanPc")}
                </Button>
              )}
              {onBrowseToolFile && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || scanningTools}
                  onClick={onBrowseToolFile}
                >
                  {t("flashTools.browseFile")}
                </Button>
              )}
              {onBrowseToolFolder && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || scanningTools}
                  onClick={onBrowseToolFolder}
                >
                  <FolderOpen aria-hidden="true" size={13} />
                  {t("flashTools.browseFolder")}
                </Button>
              )}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {t("flashTools.inlineDropHint")}
          </p>
        </div>
      )}
      {toolNotice && (
        <p
          role={toolNotice.tone === "error" ? "alert" : "status"}
          className={
            toolNotice.tone === "error"
              ? "rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive break-words"
              : "rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground break-words"
          }
        >
          {toolNotice.text}
        </p>
      )}
      {resolved.candidates.length > 1 && (
        <label className="grid gap-1">
          {t("directFlash.candidateLabel")}
          <NativeSelect
            variant="field"
            value={candidate}
            disabled={busy}
            onChange={(event) => onCandidateChange(event.target.value)}
          >
            <option value="">{t("directFlash.chooseCandidate")}</option>
            {resolved.candidates.map((item) => (
              <option key={item.relativePath} value={item.relativePath}>
                {item.relativePath} · {flashEngineLabel(item.engine)}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      {resolved.engine === "mtk_v5" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1">
            {t("directFlash.daPath")}
            <div className="flex gap-1">
              <Input
                value={daPath}
                disabled={busy}
                onChange={(event) => onDaPathChange(event.target.value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                aria-label={t("directFlash.browseDa", {
                  defaultValue: "Browse Download Agent file",
                })}
                title={t("directFlash.browseDa", {
                  defaultValue: "Browse Download Agent file",
                })}
                onClick={onBrowseDa}
              >
                …
              </Button>
            </div>
          </label>
          <label className="grid gap-1">
            {t("directFlash.authPath")}
            <div className="flex gap-1">
              <Input
                value={authPath}
                disabled={busy}
                onChange={(event) => onAuthPathChange(event.target.value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                aria-label={t("directFlash.browseAuth", {
                  defaultValue: "Browse OEM Auth file",
                })}
                title={t("directFlash.browseAuth", {
                  defaultValue: "Browse OEM Auth file",
                })}
                onClick={onBrowseAuth}
              >
                …
              </Button>
            </div>
          </label>
        </div>
      )}
      {resolved.engine === "fastboot" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1">
            {t("directFlash.expectedProduct")}
            <Input
              value={expectedProduct}
              disabled={busy}
              placeholder={t("directFlash.optional")}
              onChange={(event) => onExpectedProductChange(event.target.value)}
            />
          </label>
          {resolved.partitions.length === 1 && (
            <label className="grid gap-1">
              {t("flash.partition")}
              <NativeSelect
                variant="field"
                value={partition}
                disabled={busy}
                onChange={(event) => onPartitionChange(event.target.value)}
              >
                {FASTBOOT_PARTITIONS.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
