import { useEffect, useState } from "react";
import type { AdbDevice, SelfTestRecord, TestType } from "@/api/self_test";
import { localDate } from "@/selftest/date";
import { errorText } from "@/selftest/errors";
import { useSelfTestHost } from "@/selftest/host-context";
import { useAdbEnv } from "./useAdbEnv";

export function useSelfTestCollection({
  loadingRecords,
  blocked,
  paused = false,
  onCaptured,
  onDeviceConnected,
}: {
  loadingRecords: boolean;
  blocked: boolean;
  paused?: boolean;
  onCaptured: (record: SelfTestRecord, fromDialog: boolean) => Promise<void>;
  onDeviceConnected?: (device: AdbDevice) => void;
}) {
  const { client, transport } = useSelfTestHost();
  const [open, setOpen] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState({
    name: "",
    testType: "SMR" as TestType,
    modelCode: "",
    otaVersion: "",
    note: "",
  });
  const adb = useAdbEnv({
    busy: collecting || loadingRecords || paused,
    onError: setError,
    onDeviceConnected,
  });
  const ready = adb.env?.devices.some(
    (device) => device.serial === adb.serial && device.state === "device",
  );
  const busy = collecting || adb.scanning || adb.adbBusy || adb.waiting;

  useEffect(() => {
    if (transport.isDesktop()) void adb.scanEnv("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async () => {
    if (!ready || busy || blocked) return;
    setCollecting(true);
    setError("");
    try {
      const record = await client.run({
        ...draft,
        adbPath: adb.adbPath,
        serial: adb.serial,
        patchReference: localDate(),
        patchValidDays: 90,
      });
      setDraft((current) => ({ ...current, name: "", note: "" }));
      await onCaptured(record, open);
      setOpen(false);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setCollecting(false);
    }
  };

  return {
    adb,
    draft,
    setDraft,
    ready,
    busy,
    blocked,
    collecting,
    error,
    open,
    onOpenChange: (next: boolean) => {
      if (!collecting) setOpen(next);
    },
    run,
  };
}
