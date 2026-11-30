import { useState } from "react";
import { downloadFirmware, type FirmwareDownloadProgress } from "@/api/flash";
import { call } from "@/api/transport";
import { copyText } from "@/api/shell";
import { t, type Language } from "@/i18n";
import { SettingsGroup } from "@/components/settings-group";
import { Button } from "@/components/ui/button";
import {
  VendorFlashPanel,
  type VendorEngines,
} from "@/components/vendor-flash-panel";
import { FlashToolsPanel } from "@/components/flash/flash-tools-panel";
import { FirmwareCachePanel } from "@/components/flash/firmware-cache-panel";
import { Input } from "@/components/ui/input";

type Tools = {
  fastboot: string | null;
  adb: boolean;
  catalog?: boolean;
  firmware_download?: boolean;
  mtk: boolean;
  unisoc: boolean;
  partitions: string[];
};
type FirmwareCatalog = {
  state: "ready" | "empty" | "blocked";
  links: { name: string; url: string }[];
};
type FirmwareSource = {
  path: string;
  files: { name: string; bytes: number | null; error: string | null }[];
};
type AdbDevice = { serial: string; model: string };
const commonRebootTargets = ["system", "bootloader", "fastbootd", "recovery"];
type Bootloader = { product: string; unlocked: boolean; userspace: boolean };
const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";

export function FlashSettings({
  language,
  collecting,
  toolsRevision = 0,
  onOpenDirectFlash,
}: {
  language: Language;
  collecting: boolean;
  toolsRevision?: number;
  onOpenDirectFlash?: (initialPath?: string, autoStart?: boolean) => void;
}) {
  const [tools, setTools] = useState<Tools>();
  const [engines, setEngines] = useState<VendorEngines>();
  const [vendorBusy, setVendorBusy] = useState(false);
  const [devices, setDevices] = useState<string[]>([]);
  const [adbDevices, setAdbDevices] = useState<AdbDevice[]>([]);
  const [rebootDevice, setRebootDevice] = useState("");
  const [rebootTarget, setRebootTarget] = useState("system");
  const [rebootVendor, setRebootVendor] = useState("");
  const [rebootTransport, rebootSerial] = rebootDevice.split(":");
  const [serial, setSerial] = useState("");
  const [device, setDevice] = useState<Bootloader>();
  const [partition, setPartition] = useState("boot");
  const [rebootAfter, setRebootAfter] = useState(false);
  const [product, setProduct] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [sourceFolder, setSourceFolder] = useState("");
  const [sourceFileName, setSourceFileName] = useState("");
  const [sourceFiles, setSourceFiles] = useState<FirmwareSource>();
  const [listedWithCmd, setListedWithCmd] = useState(false);
  const [firmwareName, setFirmwareName] = useState("");
  const [catalog, setCatalog] = useState<FirmwareCatalog>();
  const [downloadProgress, setDownloadProgress] =
    useState<FirmwareDownloadProgress>();
  const [downloadedPath, setDownloadedPath] = useState("");
  const [autoFlashDownloaded, setAutoFlashDownloaded] = useState(false);
  const downloadName = sourceFileName.trim() || firmwareName;

  function combinedSourcePath(): string | undefined {
    const folder = sourceFolder.trim().replace(/[\\/]+$/, "");
    const file = (firmwareName || sourceFileName).trim();
    if (folder && file) {
      const sep = folder.includes("\\") ? "\\" : "/";
      return `${folder}${sep}${file}`;
    }
    return folder || undefined;
  }

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setStatus("");
    try {
      await operation();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function detect() {
    setDevice(undefined);
    setSerial("");
    setDevices([]);
    setAdbDevices([]);
    setRebootDevice("");
    setRebootTarget("system");
    setRebootVendor("");
    const [found, detected] = await Promise.all([
      call<Tools>("flash_tools"),
      call<VendorEngines>("vendor_flash_engines"),
    ]);
    setEngines(detected);
    setTools(found);
    const [fastboot, adb] = await Promise.allSettled([
      found.fastboot ? call<string[]>("flash_devices") : Promise.resolve([]),
      found.adb ? call<AdbDevice[]>("flash_adb_devices") : Promise.resolve([]),
    ]);
    if (fastboot.status === "fulfilled") setDevices(fastboot.value);
    if (adb.status === "fulfilled") setAdbDevices(adb.value);
    const errors = [fastboot, adb].flatMap((result) =>
      result.status === "rejected" ? [String(result.reason)] : [],
    );
    if (errors.length) setStatus(errors.join("\n"));
  }

  function selectRebootDevice(value: string) {
    setRebootDevice(value);
    setRebootTarget("system");
    setRebootVendor("");
    const [transport, deviceSerial] = value.split(":");
    if (transport === "adb") {
      void run(async () =>
        setRebootVendor(
          await call<string>("flash_adb_vendor", { serial: deviceSerial }),
        ),
      );
    }
  }

  async function reboot() {
    const sent = await call<boolean>("flash_reboot", {
      transport: rebootTransport,
      serial: rebootSerial,
      target: rebootTarget,
      chinese: language === "zh-CN",
    });
    if (sent) {
      setDevices((current) => current.filter((id) => id !== rebootSerial));
      setAdbDevices((current) =>
        current.filter(({ serial }) => serial !== rebootSerial),
      );
      if (serial === rebootSerial) {
        setSerial("");
        setDevice(undefined);
        setProduct("");
      }
      selectRebootDevice("");
      setStatus(t("flash.rebootSent"));
    }
  }

  async function flash() {
    const output = await call<string | null>("flash_image", {
      request: {
        serial,
        partition,
        product: product.trim(),
        rebootAfter,
        ...(sourceFolder.trim() && { sourceFolder: sourceFolder.trim() }),
        ...(firmwareName && { firmwareName }),
        chinese: language === "zh-CN",
      },
    });
    if (output !== null) {
      setStatus(output || t("flash.completed"));
      if (rebootAfter) {
        setDevices((current) => current.filter((id) => id !== serial));
        if (rebootDevice === `fastboot:${serial}`) selectRebootDevice("");
        setSerial("");
        setDevice(undefined);
        setProduct("");
      }
    }
  }

  async function checkSource(useCmd = false) {
    setSourceFiles(undefined);
    setFirmwareName("");
    setListedWithCmd(false);
    const result = await call<FirmwareSource>("check_firmware_source", {
      folder: sourceFolder.trim(),
      ...(useCmd
        ? { listWithCmd: true }
        : sourceFileName.trim() && { firmwareName: sourceFileName.trim() }),
    });
    if (!useCmd && sourceFileName.trim()) {
      const file = result.files[0];
      if (file && !file.name.toLowerCase().endsWith(".zip")) {
        setFirmwareName(file.name);
      }
      setStatus(t("flash.sourceFileReady", { path: result.path }));
      return;
    }
    setSourceFiles(result);
    setListedWithCmd(useCmd);
    setStatus(
      t(
        result.files.length
          ? useCmd
            ? "flash.sourceCmdListed"
            : "flash.sourceReady"
          : "flash.sourceEmpty",
        {
          path: result.path,
        },
      ),
    );
  }

  async function readCatalog() {
    setCatalog(undefined);
    const result = await call<FirmwareCatalog>("read_firmware_catalog");
    setCatalog(result);
    setStatus(
      t(`flash.catalog.${result.state}`, { count: result.links.length }),
    );
  }

  async function handleDownloadFirmware() {
    try {
      const result = await downloadFirmware(
        {
          folder: sourceFolder.trim(),
          firmwareName: downloadName,
        },
        setDownloadProgress,
      );
      if (result) {
        setDownloadedPath(result.path);
        setStatus(t("flash.downloaded", result));
        if (autoFlashDownloaded && onOpenDirectFlash) {
          onOpenDirectFlash(result.path, true);
        }
      }
    } finally {
      setDownloadProgress(undefined);
    }
  }

  async function openVendor(vendor: "mtk" | "unisoc") {
    await call("launch_flash_vendor", { vendor });
    setStatus(t("flash.vendorOpened"));
  }

  return (
    <SettingsGroup title={t("flash.title")}>
      <div className="grid gap-3">
        <FlashToolsPanel
          toolsRevision={toolsRevision}
          disabled={busy || vendorBusy || collecting}
          onChanged={() => void run(detect)}
        />
        <FirmwareCachePanel
          disabled={busy || vendorBusy || collecting}
          onUsePath={
            onOpenDirectFlash
              ? (cachedPath) => onOpenDirectFlash(cachedPath)
              : undefined
          }
        />
        <div className="flex flex-wrap items-center gap-2">
          {onOpenDirectFlash && (
            <Button
              variant="default"
              disabled={busy || vendorBusy || collecting}
              onClick={() => onOpenDirectFlash(combinedSourcePath())}
            >
              {t("directFlash.open")}
            </Button>
          )}
          <Button
            variant="outline"
            disabled={busy || vendorBusy || collecting}
            onClick={() => void run(detect)}
          >
            {t("flash.detect")}
          </Button>
          <Button
            variant="outline"
            disabled={busy || vendorBusy || collecting || !tools?.mtk}
            onClick={() => void run(() => openVendor("mtk"))}
          >
            MTK SP Flash Tool
          </Button>
          <Button
            variant="outline"
            disabled={busy || vendorBusy || collecting || !tools?.unisoc}
            onClick={() => void run(() => openVendor("unisoc"))}
          >
            UNISOC ResearchDownload
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid flex-1 gap-1 text-sm">
            {t("flash.sourceFolder")}
            <Input
              value={sourceFolder}
              placeholder="smb://server/share/firmware"
              disabled={busy || vendorBusy || collecting}
              onChange={(event) => {
                setSourceFolder(event.target.value);
                setSourceFiles(undefined);
                setFirmwareName("");
                setStatus("");
              }}
            />
          </label>
          <label className="grid flex-1 gap-1 text-sm">
            {t("flash.sourceFileName")}
            <Input
              value={sourceFileName}
              disabled={
                !sourceFolder.trim() || busy || vendorBusy || collecting
              }
              onChange={(event) => {
                setSourceFileName(event.target.value);
                setSourceFiles(undefined);
                setFirmwareName("");
                setStatus("");
              }}
            />
          </label>
          <Button
            variant="outline"
            disabled={!sourceFolder.trim() || busy || vendorBusy || collecting}
            onClick={() => void run(checkSource)}
          >
            {t(
              sourceFileName.trim()
                ? "flash.checkSourceFile"
                : "flash.checkSource",
            )}
          </Button>
          {/^(?:smb:\/\/|\\\\|[a-z]:[\\/])/i.test(sourceFolder.trim()) &&
            !sourceFileName.trim() && (
              <Button
                variant="outline"
                disabled={busy || vendorBusy || collecting}
                onClick={() => void run(() => checkSource(true))}
              >
                {t("flash.sourceCmd")}
              </Button>
            )}
        </div>
        {sourceFiles && sourceFiles.files.length > 0 && (
          <label className="grid gap-1 text-sm">
            {t("flash.sourceFile")}
            <select
              className={selectClass}
              value={listedWithCmd ? sourceFileName : firmwareName}
              disabled={busy || vendorBusy || collecting}
              onChange={(event) => {
                if (listedWithCmd) {
                  setSourceFileName(event.target.value);
                } else {
                  setFirmwareName(event.target.value);
                }
              }}
            >
              <option value="">
                {t(
                  listedWithCmd
                    ? "flash.sourceChooseToCheck"
                    : "flash.sourcePicker",
                )}
              </option>
              {sourceFiles.files.map(({ name, bytes, error }) => (
                <option
                  key={name}
                  disabled={
                    Boolean(error) ||
                    (!listedWithCmd && name.toLowerCase().endsWith(".zip"))
                  }
                  value={name}
                >
                  {name}
                  {bytes !== null && ` · ${bytes.toLocaleString(language)} B`}
                  {error ? ` · ${error}` : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {tools?.firmware_download && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={
                !sourceFolder.trim() ||
                !downloadName ||
                busy ||
                vendorBusy ||
                collecting
              }
              onClick={() => void run(handleDownloadFirmware)}
            >
              {t("flash.downloadFirmware")}
            </Button>
            {onOpenDirectFlash && (
              <label className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={autoFlashDownloaded}
                  disabled={busy || vendorBusy || collecting}
                  onChange={(event) =>
                    setAutoFlashDownloaded(event.target.checked)
                  }
                />
                {t("flash.autoFlashDownloaded")}
              </label>
            )}
            {downloadedPath && onOpenDirectFlash && (
              <Button
                variant="outline"
                disabled={busy || vendorBusy || collecting}
                onClick={() => onOpenDirectFlash(downloadedPath)}
              >
                {t("directFlash.flashDownloaded")}
              </Button>
            )}
          </div>
        )}
        {downloadProgress && (
          <p role="status" className="text-sm">
            {downloadProgress.bytes === downloadProgress.total
              ? t("flash.verifyingDownloaded")
              : t("flash.downloading", {
                  percent: Math.floor(
                    (downloadProgress.bytes / downloadProgress.total) * 100,
                  ),
                })}
          </p>
        )}
        {tools?.catalog && (
          <Button
            variant="outline"
            className="justify-self-start"
            disabled={busy || vendorBusy || collecting}
            onClick={() => void run(readCatalog)}
          >
            {t("flash.catalog.read")}
          </Button>
        )}
        {catalog && catalog.links.length > 0 && (
          <ul className="max-h-56 space-y-1 overflow-auto">
            {catalog.links.map(({ name, url }) => (
              <li key={url} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm" title={url}>
                  {name}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    void run(async () => {
                      await copyText(url);
                      setStatus(t("flash.catalog.copied"));
                    })
                  }
                >
                  {t("flash.catalog.copy")}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {engines && Object.values(engines).some(Boolean) && (
          <VendorFlashPanel
            engines={engines}
            sourceFolder={sourceFolder.trim()}
            firmwareName={firmwareName}
            language={language}
            blocked={busy || collecting}
            onBusy={setVendorBusy}
          />
        )}
        {tools && (
          <div className="grid gap-2 border-b pb-3">
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid flex-1 gap-1 text-sm">
                {t("flash.rebootDevice")}
                <select
                  className={selectClass}
                  value={rebootDevice}
                  disabled={busy || vendorBusy || collecting}
                  onChange={(event) => selectRebootDevice(event.target.value)}
                >
                  <option value="">{t("flash.chooseDevice")}</option>
                  {adbDevices.map(({ serial, model }) => (
                    <option key={serial} value={`adb:${serial}`}>
                      ADB · {serial}
                      {model ? ` · ${model}` : ""}
                    </option>
                  ))}
                  {devices.map((id) => (
                    <option key={id} value={`fastboot:${id}`}>
                      Fastboot · {id}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid flex-1 gap-1 text-sm">
                {t("flash.rebootTarget")}
                <select
                  className={selectClass}
                  value={rebootTarget}
                  disabled={!rebootSerial || busy || vendorBusy || collecting}
                  onChange={(event) => setRebootTarget(event.target.value)}
                >
                  {commonRebootTargets.map((target) => (
                    <option key={target} value={target}>
                      {t(`flash.reboot.${target}`)}
                    </option>
                  ))}
                  {rebootVendor === "Unisoc" && (
                    <option value="autodloader">
                      {t("flash.reboot.autodloader")}
                    </option>
                  )}
                  {rebootVendor === "MediaTek" && (
                    <>
                      <option value="mtkpreloader">
                        {t("flash.reboot.mtkpreloader")}
                      </option>
                      <option value="mtkdownload">
                        {t("flash.reboot.mtkdownload")}
                      </option>
                    </>
                  )}
                </select>
              </label>
              <Button
                variant="outline"
                disabled={!rebootSerial || busy || vendorBusy || collecting}
                onClick={() => void run(reboot)}
              >
                {t("flash.rebootAction")}
              </Button>
            </div>
            {rebootVendor === "MediaTek" && (
              <p className="text-sm text-muted-foreground">
                {t("flash.mtkDownload")}
              </p>
            )}
            {rebootTarget === "autodloader" && (
              <p className="text-sm text-muted-foreground">
                {t("flash.unisocDownload")}
              </p>
            )}
          </div>
        )}
        {tools && !tools.fastboot && (
          <p className="text-sm text-muted-foreground">
            {t("flash.fastbootMissing")}
          </p>
        )}
        {tools?.fastboot && (
          <>
            {devices.length === 0 && (
              <p className="text-sm text-muted-foreground">
                {t("flash.noDevice")}
              </p>
            )}
            {devices.length > 0 && (
              <>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="grid flex-1 gap-1 text-sm">
                    {t("flash.device")}
                    <select
                      className={selectClass}
                      value={serial}
                      disabled={busy || vendorBusy || collecting}
                      onChange={(event) => {
                        setSerial(event.target.value);
                        setDevice(undefined);
                        setProduct("");
                      }}
                    >
                      <option value="">{t("flash.chooseDevice")}</option>
                      {devices.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Button
                    variant="outline"
                    disabled={!serial || busy || vendorBusy || collecting}
                    onClick={() =>
                      void run(async () => {
                        setDevice(undefined);
                        setDevice(
                          await call<Bootloader>("flash_probe", { serial }),
                        );
                      })
                    }
                  >
                    {t("flash.readDevice")}
                  </Button>
                </div>
                {device && (
                  <p className="text-sm text-muted-foreground">
                    {device.product} ·{" "}
                    {device.userspace ? "Fastbootd" : "Fastboot"} ·{" "}
                    {t(device.unlocked ? "flash.unlocked" : "flash.locked")}
                  </p>
                )}
                {device?.unlocked && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="grid gap-1 text-sm">
                      {t("flash.expectedProduct")}
                      <Input
                        value={product}
                        disabled={busy || vendorBusy || collecting}
                        onChange={(event) => setProduct(event.target.value)}
                      />
                    </label>
                    <label className="grid gap-1 text-sm">
                      {t("flash.partition")}
                      <select
                        className={selectClass}
                        value={partition}
                        disabled={busy || vendorBusy || collecting}
                        onChange={(event) => setPartition(event.target.value)}
                      >
                        {tools.partitions.map((name) => (
                          <option key={name}>{name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-2 text-sm sm:col-span-2">
                      <input
                        type="checkbox"
                        checked={rebootAfter}
                        disabled={busy || vendorBusy || collecting}
                        onChange={(event) =>
                          setRebootAfter(event.target.checked)
                        }
                      />
                      {t("flash.rebootAfter")}
                    </label>
                    <Button
                      variant="outline"
                      className="justify-self-start"
                      disabled={
                        product.trim() !== device.product ||
                        Boolean(
                          firmwareName &&
                          !firmwareName.toLowerCase().endsWith(".img"),
                        ) ||
                        busy ||
                        vendorBusy ||
                        collecting
                      }
                      onClick={() => void run(flash)}
                    >
                      {t(
                        firmwareName
                          ? "flash.stageAndFlash"
                          : "flash.chooseImage",
                      )}
                    </Button>
                  </div>
                )}
              </>
            )}
          </>
        )}
        <div
          role="status"
          className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-sm"
        >
          {busy ? t("flash.working") : status}
        </div>
      </div>
    </SettingsGroup>
  );
}
