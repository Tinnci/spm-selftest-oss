import { useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { call } from "@/api/transport";
import { t, type Language } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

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
  const portNumber = Number(port);
  const validPort =
    /^\d{1,5}$/.test(port) && portNumber > 0 && portNumber <= 65535;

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
          reset: vendor !== "mtk_v5" && reset,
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
              exitCode: `0x${(exitCode >>> 0).toString(16)}`,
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
          <select
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
            value={vendor}
            disabled={running || blocked}
            onChange={(event) => setSelected(event.target.value as Vendor)}
          >
            {available.map((engine) => (
              <option key={engine} value={engine}>
                {formats[engine]}
              </option>
            ))}
          </select>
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
      <p className="text-sm text-muted-foreground">
        {t(`vendorFlash.${vendor}`)}
      </p>
      {vendor === "mtk_v5" && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={useAuth}
            disabled={running || blocked}
            onChange={(event) => setUseAuth(event.target.checked)}
          />
          {t("vendorFlash.useAuth")}
        </label>
      )}
      {vendor !== "mtk_v5" && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={reset}
            disabled={running || blocked}
            onChange={(event) => setReset(event.target.checked)}
          />
          {t("vendorFlash.reset")}
        </label>
      )}
      <Button
        variant="outline"
        className="justify-self-start"
        disabled={
          !validPort ||
          running ||
          blocked ||
          Boolean(
            firmwareName &&
            !firmwareName.toLowerCase().endsWith(extensions[vendor]),
          )
        }
        onClick={() => void run()}
      >
        {t(
          firmwareName
            ? "vendorFlash.stageAndFlash"
            : "vendorFlash.pickAndFlash",
        )}
      </Button>
      {status && (
        <p role="status" className="break-all text-sm">
          {status}
        </p>
      )}
      {lines.length > 0 && (
        <pre
          role="log"
          aria-label={t("vendorFlash.log")}
          aria-live="off"
          className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs"
        >
          {lines.join("\n")}
        </pre>
      )}
    </div>
  );
}
