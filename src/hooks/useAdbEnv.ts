import { useEffect, useRef, useState } from "react";
import {
  selfTestAdbRestart,
  selfTestEnv,
  selfTestWaitDevice,
  type AdbDevice,
  type SelfTestEnv,
} from "@/api/self_test";
import { desktop } from "@/api/transport";
import { useDeviceWatcher } from "@/hooks/useDeviceWatcher";
import { errorText } from "@/selftest/errors";

const ENV_POLL_MS = 5000;

export function useAdbEnv({
  busy,
  onError,
  onDeviceConnected,
}: {
  busy: boolean;
  onError: (message: string) => void;
  onDeviceConnected?: (device: AdbDevice) => void;
}) {
  const [adbPath, setAdbPath] = useState("");
  const [env, setEnv] = useState<SelfTestEnv | null>(null);
  const [scanning, setScanning] = useState(false);
  const [serial, setSerial] = useState("");
  const [adbBusy, setAdbBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const knownReadyRef = useRef<Set<string> | null>(null);
  const onDeviceConnectedRef = useRef(onDeviceConnected);
  onDeviceConnectedRef.current = onDeviceConnected;

  const applyEnv = (next: SelfTestEnv) => {
    setEnv(next);
    const ready = next.devices.filter((device) => device.state === "device");
    const readySerials = new Set(ready.map((device) => device.serial));
    if (knownReadyRef.current !== null) {
      for (const device of ready) {
        if (!knownReadyRef.current.has(device.serial)) {
          onDeviceConnectedRef.current?.(device);
        }
      }
    }
    knownReadyRef.current = readySerials;
    setSerial((current) => {
      if (!ready.length) return "";
      if (ready.length === 1) {
        return ready.some((device) => device.serial === current)
          ? current
          : ready[0].serial;
      }
      return ready.some((device) => device.serial === current) ? current : "";
    });
  };

  const busyRef = useRef(busy);
  busyRef.current = busy;
  const pollInFlight = useRef(false);
  const silentRefresh = useRef<() => Promise<void>>(async () => {});
  silentRefresh.current = async () => {
    if (
      !desktop() ||
      pollInFlight.current ||
      busyRef.current ||
      scanning ||
      adbBusy ||
      waiting ||
      document.visibilityState !== "visible"
    ) {
      return;
    }
    pollInFlight.current = true;
    try {
      applyEnv(await selfTestEnv(adbPath));
    } catch {
    } finally {
      pollInFlight.current = false;
    }
  };

  useDeviceWatcher({
    enabled: desktop(),
    paused: busy || scanning || adbBusy || waiting,
    onChange: () => silentRefresh.current(),
    fallbackIntervalMs: ENV_POLL_MS,
  });

  useEffect(() => {
    if (!desktop()) {
      setEnv({
        adb_found: false,
        adb_path: "",
        adb_version: "",
        devices: [],
        error: null,
      });
      return;
    }
    const tick = () => void silentRefresh.current();
    const onVisibility = () => {
      if (document.visibilityState === "visible") tick();
    };
    const onFocus = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const scanEnv = async (overridePath?: string) => {
    setScanning(true);
    onError("");
    try {
      applyEnv(await selfTestEnv(overridePath ?? adbPath));
    } catch (e) {
      onError(errorText(e));
    } finally {
      setScanning(false);
    }
  };

  const restartAdb = async () => {
    if (adbBusy) return;
    setAdbBusy(true);
    onError("");
    try {
      applyEnv(await selfTestAdbRestart(adbPath));
    } catch (e) {
      onError(errorText(e));
    } finally {
      setAdbBusy(false);
    }
  };

  const waitDevice = async () => {
    if (waiting || !serial) return;
    setWaiting(true);
    onError("");
    try {
      applyEnv(await selfTestWaitDevice(adbPath, serial, 30));
    } catch (e) {
      onError(errorText(e));
    } finally {
      setWaiting(false);
    }
  };

  return {
    adbPath,
    setAdbPath,
    env,
    scanning,
    serial,
    setSerial,
    adbBusy,
    waiting,
    applyEnv,
    scanEnv,
    restartAdb,
    waitDevice,
  };
}
