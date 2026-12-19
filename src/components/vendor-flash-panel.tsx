import { useCallback, useEffect, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { listFlashComPorts, type ComPortInfo } from "@/api/flash";
import { appendAppLog } from "@/api/shell";
import { call, desktop, formatErrorMessage } from "@/api/transport";
import { useDeviceWatcher } from "@/hooks/useDeviceWatcher";
import { t, type Language } from "@/i18n";
import { formatExitCode } from "@/selftest/flash-i18n";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";

type Vendor = "mtk_v5" | "mtk_v6" | "unisoc";
export type VendorEngines = Record<Vendor, boolean>;
type Result = {
  verified: boolean;
  log_path: string;
  process_exit_code?: number;
};

const formats: Record<Vendor, string> = {
  mtk_v5: "MTK V5 · Scatter + DA",
  mtk_v6: "MTK V6 · Console XML",
  unisoc: "UNISOC ResearchDownload · PAC",
};
const extensions: Record<Vendor, string> = {
  mtk_v5: ".txt",
  mtk_v6: ".xml",
  unisoc: ".pac",
};

export function VendorFlashPanel({
  engines,
  sourceFolder,
  firmwareName,
  language,
  blocked,
  onBusy,
}: {
  engines: VendorEngines;
  sourceFolder: string;
  firmwareName: string;
  language: Language;
  blocked: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const available = (Object.keys(formats) as Vendor[]).filter(
    (vendor) => engines[vendor],
  );
  const [selected, setSelected] = useState<Vendor>(available[0]);
  const vendor = engines[selected] ? selected : available[0];
  const [port, setPort] = useState("");
  const [useAuth, setUseAuth] = useState(false);
  const [reset, setReset] = useState(true);
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [comPorts, setComPorts] = useState<ComPortInfo[]>([]);

  const refreshComPorts = useCallback(async () => {
    if (!desktop()) return;
    try {
      const ports = await listFlashComPorts();
      setComPorts(Array.isArray(ports) ? ports : []);
    } catch (error) {
      const message = formatErrorMessage(error);
      setStatus(message);
      void appendAppLog("WARN", "vendor-flash", `com_ports_failed: ${message}`);
    }
  }, []);

  useEffect(() => {
    void refreshComPorts();
  }, [refreshComPorts]);

  useDeviceWatcher({
    enabled: desktop(),
    paused: running || blocked,
    onChange: refreshComPorts,
  });
  const normalizedPort = port.trim().replace(/^com/i, "").trim();
  const portNumber = Number(normalizedPort);
  const validPort =
    /^\d{1,5}$/.test(normalizedPort) && portNumber > 0 && portNumber <= 65535;
  const extensionMismatch = Boolean(
    firmwareName && !firmwareName.toLowerCase().endsWith(extensions[vendor]),
  );
  const disabledReason =
    running || blocked
      ? ""
      : extensionMismatch
        ? t("vendorFlash.disabledExtension", {
            ext: extensions[vendor],
            defaultValue:
              "Selected file must end with {{ext}} for this engine.",
          })
        : !validPort
          ? t("vendorFlash.disabledPort", {
              defaultValue: "Enter a valid COM port number (e.g. 5 or COM5).",
            })
          : "";

  async function run() {
    setRunning(true);
    onBusy(true);
    setLines([]);
    setStatus(t("vendorFlash.waiting"));
    try {
      const progress = new Channel<string>();
      progress.onmessage = (line) => {
        if (line) setLines((current) => [...current.slice(-39), line]);
      };
      const result = await call<Result | null>("vendor_flash_run", {
        request: {
          vendor,
          port: portNumber,
          useAuth: vendor === "mtk_v5" && useAuth,
          reset,
          chinese: language === "zh-CN",
          ...(sourceFolder && { sourceFolder }),
          ...(firmwareName && { firmwareName }),
        },
        progress,
      });
      if (result) {
        const status = t(
          result.verified ? "vendorFlash.verified" : "vendorFlash.finished",
          {
            path: result.log_path,
          },
        );
        const exitCode = result.process_exit_code ?? 0;
        const warning = exitCode
          ? t("vendorFlash.abnormalExit", {
              exitCode: formatExitCode(exitCode),
            })
          : "";
        setStatus([status, warning].filter(Boolean).join(" "));
      } else {
        setStatus(t("vendorFlash.cancelled"));
      }
    } catch (error) {
      setStatus(String(error));
    } finally {
      setRunning(false);
      onBusy(false);
    }
  }

  return (
    <div className="grid gap-2 border-b pb-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          {t("vendorFlash.engine")}
          <NativeSelect
            variant="field"
            value={vendor}
            disabled={running || blocked}
            onChange={(event) => setSelected(event.target.value as Vendor)}
          >
            {available.map((engine) => (
              <option key={engine} value={engine}>
                {formats[engine]}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="grid gap-1 text-sm">
          {t("vendorFlash.port")}
          <Input
            inputMode="numeric"
            value={port}
            placeholder="5"
            disabled={running || blocked}
            onChange={(event) => setPort(event.target.value)}
          />
        </label>
      </div>
      {comPorts.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {comPorts.map((item) => (
            <Button
              key={item.port}
              type="button"
              size="xs"
              variant={
                normalizedPort === String(item.port) ? "secondary" : "outline"
              }
              disabled={running || blocked}
              title={item.description || item.name}
              onClick={() => setPort(String(item.port))}
            >
              COM{item.port}
            </Button>
          ))}
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        {t(`vendorFlash.${vendor}`)}
      </p>
      {vendor === "mtk_v5" && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={useAuth}
            disabled={running || blocked}
            onCheckedChange={(checked) => setUseAuth(checked === true)}
          />
          <span>{t("vendorFlash.useAuth")}</span>
        </label>
      )}
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={reset}
          disabled={running || blocked}
          onCheckedChange={(checked) => setReset(checked === true)}
        />
        <span>{t("vendorFlash.reset")}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          className="justify-self-start"
          disabled={!validPort || running || blocked || extensionMismatch}
          onClick={() => void run()}
        >
          {t(
            firmwareName
              ? "vendorFlash.stageAndFlash"
              : "vendorFlash.pickAndFlash",
          )}
        </Button>
        {disabledReason && (
          <span className="text-xs text-muted-foreground">
            {disabledReason}
          </span>
        )}
      </div>
      {status && (
        <p role="status" className="break-words text-sm">
          {status}
        </p>
      )}
      {lines.length > 0 && (
        <pre
          role="log"
          aria-label={t("vendorFlash.log")}
          aria-live="off"
          className="overflow-x-auto whitespace-pre-wrap break-words text-xs"
        >
          {lines.join("\n")}
        </pre>
      )}
    </div>
  );
}
