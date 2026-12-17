import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type {
  AdbDevice,
  SelfTestCollectProgress,
  SelfTestCollectStep,
  SelfTestRecord,
  TestType,
} from "@/api/self_test";
import { localDate } from "@/selftest/date";
import { errorText } from "@/selftest/errors";
import { useSelfTestHost } from "@/selftest/host-context";
import { useAdbEnv } from "./useAdbEnv";

const STEP_PREVIOUS: Partial<Record<SelfTestCollectStep, SelfTestCollectStep>> =
  {
    packages: "properties",
    drm: "packages",
    launcher_cdd: "drm",
    hardware: "launcher_cdd",
    evaluate_save: "hardware",
    done: "evaluate_save",
  };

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
  const [offline, setOffline] = useState(false);
  const [path, setPath] = useState("");
  const [targetFile, setTargetFile] = useState("");
  const [targets, setTargets] = useState<string[]>([]);
  const [baselineId, setBaselineId] = useState("");
  const [picking, setPicking] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [collectProgress, setCollectProgress] =
    useState<SelfTestCollectProgress | null>(null);
  const [stepDetails, setStepDetails] = useState<
    Partial<Record<SelfTestCollectStep, string>>
  >({});
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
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
  const ready = offline
    ? Boolean(path.trim() && (!targets.length || targetFile))
    : adb.env?.devices.some(
        (device) => device.serial === adb.serial && device.state === "device",
      );
  const busy =
    collecting ||
    picking ||
    (!offline && (adb.scanning || adb.adbBusy || adb.waiting));

  useEffect(() => {
    if (transport.isDesktop()) void adb.scanEnv("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!collecting) return;
    setElapsedSeconds(0);
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [collecting]);

  const listenForProgress = open || collecting;
  useEffect(() => {
    if (!listenForProgress || !transport.isDesktop()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    const safeUnlisten = (fn: (() => void) | undefined) => {
      if (!fn) return;
      try {
        fn();
      } catch {
        return;
      }
    };
    void listen<SelfTestCollectProgress>(
      "self-test:collect-progress",
      (event) => {
        if (!active) return;
        const payload = event.payload;
        setCollectProgress(payload);
        const prevStep = STEP_PREVIOUS[payload.step];
        if (prevStep && payload.detail) {
          const detailText = payload.detail;
          setStepDetails((prev) => ({ ...prev, [prevStep]: detailText }));
        }
      },
    )
      .then((fn) => {
        if (active) unlisten = fn;
        else safeUnlisten(fn);
      })
      .catch(() => {});
    return () => {
      active = false;
      safeUnlisten(unlisten);
    };
  }, [listenForProgress, transport]);

  const changePath = (value: string) => {
    setPath(value);
    setTargets([]);
    setTargetFile("");
    setError("");
  };
  const pick = async (directory: boolean) => {
    setPicking(true);
    try {
      const value = await client.pickRelease(directory);
      if (value) changePath(value);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPicking(false);
    }
  };
  const run = async () => {
    if (!ready || busy || blocked) return;
    setCollecting(true);
    setCollectProgress(
      offline
        ? {
            step: "scan",
            stepIndex: 1,
            stepTotal: 3,
            percent: 11,
            elapsedMs: 0,
          }
        : null,
    );
    setStepDetails({});
    setError("");
    try {
      const record = offline
        ? await client.preflight({
            ...draft,
            path: path.trim(),
            targetFile: targetFile || undefined,
            baselineId: baselineId || undefined,
            patchReference: localDate(),
            patchValidDays: 90,
          })
        : await client.run({
            ...draft,
            adbPath: adb.adbPath,
            serial: adb.serial,
            patchReference: localDate(),
            patchValidDays: 90,
          });
      setDraft((current) => ({ ...current, name: "", note: "" }));
      await onCaptured(record, open);
      setOpen(false);
      setOffline(false);
      setBaselineId("");
    } catch (error) {
      const failure = error as { code?: string; message?: string };
      if (failure?.code === "multiple_target_files") {
        try {
          const files: unknown = JSON.parse(failure.message ?? "[]");
          if (Array.isArray(files)) {
            setTargets(files.filter((x) => typeof x === "string"));
            setTargetFile("");
          }
        } catch {}
      }
      if (failure?.code !== "cancelled") setError(errorText(error));
    } finally {
      setCollecting(false);
      setCollectProgress(null);
    }
  };

  return {
    adb,
    offline,
    switchMode: (value: boolean) => {
      setOffline(value);
      setError("");
    },
    path,
    changePath,
    pick,
    picking,
    targets,
    targetFile,
    setTargetFile: (value: string) => {
      setTargetFile(value);
      setError("");
    },
    baselineId,
    setBaselineId,
    cancelPreflight: () =>
      client.cancelPreflight().catch((e) => setError(errorText(e))),
    draft,
    setDraft,
    ready,
    busy,
    blocked,
    collecting,
    collectProgress,
    stepDetails,
    elapsedSeconds,
    error,
    open,
    onOpenChange: (next: boolean) => {
      if (!collecting && !picking) {
        setOpen(next);
        setError("");
        if (!next) {
          setOffline(false);
          setBaselineId("");
        }
      }
    },
    run,
  };
}
