import { useState } from "react";
import { call } from "@/api/transport";
import { t, type Language } from "@/i18n";
import { SettingsGroup } from "@/components/settings-group";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Tools = {
  fastboot: string | null;
  mtk: boolean;
  unisoc: boolean;
  partitions: string[];
};
type Bootloader = { product: string; unlocked: boolean; userspace: boolean };
const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";

export function FlashSettings({
  language,
  collecting,
}: {
  language: Language;
  collecting: boolean;
}) {
  const [tools, setTools] = useState<Tools>();
  const [devices, setDevices] = useState<string[]>([]);
  const [serial, setSerial] = useState("");
  const [device, setDevice] = useState<Bootloader>();
  const [partition, setPartition] = useState("boot");
  const [product, setProduct] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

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
    const found = await call<Tools>("flash_tools");
    setTools(found);
    if (found.fastboot) setDevices(await call<string[]>("flash_devices"));
  }

  async function flash() {
    const output = await call<string | null>("flash_image", {
      serial,
      partition,
      product: product.trim(),
      chinese: language === "zh-CN",
    });
    if (output !== null) setStatus(output || t("flash.completed"));
  }

  async function openVendor(vendor: "mtk" | "unisoc") {
    await call("launch_flash_vendor", { vendor });
    setStatus(t("flash.vendorOpened"));
  }

  return (
    <SettingsGroup title={t("flash.title")}>
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={busy || collecting}
            onClick={() => void run(detect)}
          >
            {t("flash.detect")}
          </Button>
          <Button
            variant="outline"
            disabled={busy || collecting || !tools?.mtk}
            onClick={() => void run(() => openVendor("mtk"))}
          >
            MTK SP Flash Tool
          </Button>
          <Button
            variant="outline"
            disabled={busy || collecting || !tools?.unisoc}
            onClick={() => void run(() => openVendor("unisoc"))}
          >
            UNISOC ResearchDownload
          </Button>
        </div>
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
                      disabled={busy || collecting}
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
                    disabled={!serial || busy || collecting}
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
                        disabled={busy || collecting}
                        onChange={(event) => setProduct(event.target.value)}
                      />
                    </label>
                    <label className="grid gap-1 text-sm">
                      {t("flash.partition")}
                      <select
                        className={selectClass}
                        value={partition}
                        disabled={busy || collecting}
                        onChange={(event) => setPartition(event.target.value)}
                      >
                        {tools.partitions.map((name) => (
                          <option key={name}>{name}</option>
                        ))}
                      </select>
                    </label>
                    <Button
                      variant="outline"
                      className="justify-self-start"
                      disabled={
                        product.trim() !== device.product || busy || collecting
                      }
                      onClick={() => void run(flash)}
                    >
                      {t("flash.chooseImage")}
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
