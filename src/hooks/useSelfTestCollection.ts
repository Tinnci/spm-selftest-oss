import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type {
  AdbDevice,
  PreflightProgressEvent,
  ReleasePrescan,
  SelfTestCollectProgress,
  SelfTestCollectStep,
  SelfTestRecord,
  SelfTestSummary,
  TestType,
} from "@/api/self_test";
import { appendAppLog } from "@/api/shell";
import { formatErrorMessage } from "@/api/transport";
import { listenForPreflightDrop } from "@/selftest/preflight-drop";
import { cleanIdentity, codeKey } from "@/selftest/model-identity";
import { complianceCandidates } from "@/selftest/report";
import { localDate } from "@/selftest/date";
import { errorText } from "@/selftest/errors";
import { useSelfTestHost } from "@/selftest/host-context";
import { useAdbEnv } from "./useAdbEnv";

const emptyDraft = {
  name: "",
  testType: "SMR" as TestType,
  modelCode: "",
  otaVersion: "",
  note: "",
};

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
  records,
  loadingRecords,
  blocked,
  paused = false,
  onCaptured,
  onDeviceConnected,
}: {
  records: SelfTestSummary[];
  loadingRecords: boolean;
  blocked: boolean;
  paused?: boolean;
  onCaptured: (record: SelfTestRecord, fromDialog: boolean) => Promise<void>;
  onDeviceConnected?: (device: AdbDevice) => void;
}) {
  const { client, transport } = useSelfTestHost();
  const [open, setOpen] = useState(false);
  const [offline, setOffline] = useState(false);
  const [pathOverride, setPath] = useState<string | null>(null);
  const [defaultDirectory, setDefaultDirectory] = useState<string | null>(null);
  const [supportsDirectory, setSupportsDirectory] = useState(false);
  const [originalPath, setOriginalPath] = useState<string | null>(null);
  const path = pathOverride ?? defaultDirectory ?? "";
  useEffect(() => {
    if (!open || !offline || supportsDirectory || !transport.isDesktop())
      return;
    let active = true;
    const load = async () => {
      try {
        const value = await client.releaseDirectory();
        if (active) {
          setDefaultDirectory(value ?? null);
          setSupportsDirectory(true);
        }
      } catch {
        if (active) setSupportsDirectory(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [client, transport, open, offline, supportsDirectory]);
  const [targetFile, setTargetFile] = useState("");
  const [targets, setTargets] = useState<string[]>([]);
  const [prescan, setPrescan] = useState<ReleasePrescan | null>(null);
  const [prescanning, setPrescanning] = useState(false);
  const [prescanError, setPrescanError] = useState("");
  const [prescanNonce, setPrescanNonce] = useState(0);
  const prescanSeqRef = useRef(0);
  const immediatePrescanRef = useRef(false);
  const preflightRunSeqRef = useRef(0);
  const activePreflightRunIdRef = useRef<string | null>(null);
  const [deliverableProgress, setDeliverableProgress] = useState<
    Record<string, PreflightProgressEvent>
  >({});
  const [preflightPercent, setPreflightPercent] = useState<{
    completed: number;
    total: number;
    percent: number;
  } | null>(null);
  const [requestedBaseline, setBaselineId] = useState("");
  const [dragging, setDragging] = useState(false);
  const [picking, setPicking] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [collectProgress, setCollectProgress] =
    useState<SelfTestCollectProgress | null>(null);
  const [stepDetails, setStepDetails] = useState<
    Partial<Record<SelfTestCollectStep, string>>
  >({});
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(emptyDraft);
  const project = codeKey(draft.modelCode);
  const baselineOptions = offline
    ? records.filter(
        (r) =>
          r.is_preflight &&
          (cleanIdentity(r.build) || cleanIdentity(r.fingerprint)) &&
          (!project ||
            !codeKey(r.model_code) ||
            codeKey(r.model_code) === project),
      )
    : [];
  const baselineId =
    requestedBaseline &&
    !baselineOptions.some((r) => r.id === requestedBaseline)
      ? "__none__"
      : requestedBaseline;
  const closeCollection = () => {
    prescanSeqRef.current += 1;
    activePreflightRunIdRef.current = null;
    setDraft(emptyDraft);
    setPath(null);
    setTargets([]);
    setTargetFile("");
    setPrescan(null);
    setPrescanning(false);
    setPrescanError("");
    setDeliverableProgress({});
    setPreflightPercent(null);
    setOriginalPath(null);
    setSupportsDirectory(false);
    setDefaultDirectory(null);
    setOpen(false);
    setOffline(false);
    setBaselineId("");
  };
  const adb = useAdbEnv({
    busy: collecting || loadingRecords || paused,
    onError: setError,
    onDeviceConnected,
  });
  useEffect(() => {
    if (!offline) {
      setDraft((current) =>
        current.modelCode || current.otaVersion
          ? { ...current, modelCode: "", otaVersion: "" }
          : current,
      );
    }
  }, [adb.serial, offline]);
  const ready = offline
    ? Boolean(
        path.trim().replace(/^["'\s]+|["'\s]+$/g, "") &&
        (!targets.length || targetFile),
      )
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
        if (
          payload.runId &&
          payload.runId !== activePreflightRunIdRef.current
        ) {
          return;
        }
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
      .catch((err) => {
        console.warn("Failed to listen for self-test:collect-progress", err);
        void appendAppLog(
          "WARN",
          "selftest-collect",
          `collect_progress_listen_failed: ${formatErrorMessage(err)}`,
        );
      });
    return () => {
      active = false;
      safeUnlisten(unlisten);
    };
  }, [listenForProgress, transport]);

  useEffect(() => {
    if (!open || !offline || collecting || !transport.isDesktop()) return;
    const trimmed = path
      .trim()
      .replace(/^["']+|["']+$/g, "")
      .trim();
    if (!trimmed) {
      prescanSeqRef.current += 1;
      setPrescan(null);
      setPrescanning(false);
      setPrescanError("");
      return;
    }
    const isUncPrefix = trimmed.startsWith("\\\\") || trimmed.startsWith("//");
    if (isUncPrefix) {
      const rest = trimmed.replace(/^(\\\\\?\\UNC\\|\\\\|\/\/)/i, "");
      const parts = rest.split(/[\\/]+/).filter(Boolean);
      if (parts.length < 2) {
        prescanSeqRef.current += 1;
        setPrescan(null);
        setPrescanning(false);
        setPrescanError("");
        return;
      }
    }
    const seq = ++prescanSeqRef.current;
    const immediate = immediatePrescanRef.current;
    immediatePrescanRef.current = false;
    setPrescanning(true);
    setPrescanError("");
    const timer = window.setTimeout(
      () => {
        void client
          .prescanRelease(trimmed)
          .then((result) => {
            if (seq !== prescanSeqRef.current) return;
            setPrescan(result);
            setPrescanError("");
            const tf = result.deliverables.find(
              (item) => item.role === "target_files",
            );
            const tfNames = (tf?.candidates ?? []).map((c) => c.file_name);
            if (tfNames.length > 1) {
              setTargets(tfNames);
              setTargetFile((current) =>
                tfNames.includes(current) ? current : "",
              );
            } else {
              setTargets([]);
              setTargetFile((current) =>
                tfNames.length === 1 && current === tfNames[0] ? current : "",
              );
            }
          })
          .catch((err) => {
            if (seq !== prescanSeqRef.current) return;
            const failure = err as { code?: string };
            if (failure?.code === "cancelled") return;
            setPrescan(null);
            setPrescanError(errorText(err));
          })
          .finally(() => {
            if (seq === prescanSeqRef.current) {
              setPrescanning(false);
            }
          });
      },
      immediate ? 0 : isUncPrefix ? 650 : 300,
    );
    return () => {
      window.clearTimeout(timer);
      prescanSeqRef.current += 1;
    };
  }, [open, offline, collecting, path, prescanNonce, client, transport]);

  useEffect(() => {
    if (!listenForProgress || !offline || !transport.isDesktop()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<PreflightProgressEvent>(
      "self-test:preflight-progress",
      (event) => {
        if (!active) return;
        const payload = event.payload;
        if (
          payload.runId &&
          payload.runId !== activePreflightRunIdRef.current
        ) {
          return;
        }
        setDeliverableProgress((prev) => ({
          ...prev,
          [payload.role]: payload,
        }));
        setPreflightPercent({
          completed: payload.completed,
          total: payload.total,
          percent: payload.percent,
        });
      },
    )
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch((err) => {
        console.warn("Failed to listen for self-test:preflight-progress", err);
        void appendAppLog(
          "WARN",
          "selftest-preflight",
          `preflight_progress_listen_failed: ${formatErrorMessage(err)}`,
        );
      });
    return () => {
      active = false;
      try {
        unlisten?.();
      } catch {
        return;
      }
    };
  }, [listenForProgress, offline, transport]);

  const clearAssociation = useCallback(() => {
    setDraft((current) => ({ ...current, modelCode: "", otaVersion: "" }));
    setBaselineId("");
    setOriginalPath(null);
  }, []);
  const changePath = useCallback(
    (value: string) => {
      if (value === path) {
        setError("");
        return;
      }
      if (path.trim()) clearAssociation();
      setPath(value);
      setTargets([]);
      setTargetFile("");
      setError("");
    },
    [path, clearAssociation],
  );
  useEffect(() => {
    if (!open || !offline) return;
    const unlisten = listenForPreflightDrop((payload) => {
      setDragging(payload.type === "enter" && !collecting && !picking);
      if (payload.type !== "drop" || collecting || picking) return;
      if (payload.paths.length !== 1) {
        setError(errorText({ code: "preflight_single_path" }));
        return;
      }
      const dropped = payload.paths[0];
      setPicking(true);
      void client
        .validateReleaseSource(dropped)
        .then(() => {
          immediatePrescanRef.current = true;
          changePath(dropped);
        })
        .catch((e) => setError(errorText(e)))
        .finally(() => setPicking(false));
    });
    return () => {
      unlisten();
      setDragging(false);
    };
  }, [open, offline, collecting, picking, changePath, client]);

  const pick = async (directory: boolean) => {
    setPicking(true);
    try {
      const value = await client.pickRelease(directory);
      if (value) {
        immediatePrescanRef.current = true;
        changePath(value);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPicking(false);
    }
  };
  const run = async () => {
    if (!ready || busy || blocked) return;
    setCollecting(true);
    setDeliverableProgress({});
    setPreflightPercent(
      offline
        ? {
            completed: 0,
            total: prescan?.source_kind === "target_files_zip" ? 1 : 6,
            percent: 10,
          }
        : null,
    );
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
    const runId = offline ? `pf-${++preflightRunSeqRef.current}` : null;
    activePreflightRunIdRef.current = runId;
    try {
      const record = offline
        ? await client.preflight(
            {
              ...draft,
              path: path.trim(),
              targetFile: targetFile || undefined,
              baselineId: baselineId || undefined,
              patchReference: localDate(),
            },
            runId ?? undefined,
          )
        : await client.run({
            ...draft,
            adbPath: adb.adbPath,
            serial: adb.serial,
            patchReference: localDate(),
          });
      await onCaptured(record, open);
      closeCollection();
    } catch (error) {
      const failure = error as { code?: string; message?: string };
      if (failure?.code === "invalid_target_file") {
        clearAssociation();
        setTargets([]);
        setTargetFile("");
      }
      if (failure?.code === "multiple_target_files") {
        try {
          const files: unknown = JSON.parse(failure.message ?? "[]");
          if (Array.isArray(files)) {
            const names = files.filter(
              (x): x is string => typeof x === "string" && x.length > 0,
            );
            if (names.length) {
              setTargets(names);
              setTargetFile("");
              return;
            }
          }
        } catch (parseError) {
          console.warn(
            "Failed to parse multiple_target_files payload",
            parseError,
          );
          void appendAppLog(
            "WARN",
            "selftest-preflight",
            `parse_multiple_target_files_failed: ${formatErrorMessage(parseError)}`,
          );
        }
      }
      if (failure?.code !== "cancelled") setError(errorText(error));
    } finally {
      if (!runId || activePreflightRunIdRef.current === runId) {
        activePreflightRunIdRef.current = null;
      }
      setCollecting(false);
      setCollectProgress(null);
      setDeliverableProgress({});
      setPreflightPercent(null);
    }
  };

  return {
    adb,
    offline,
    dragging,
    repeatPreflight: (record: SelfTestRecord) => {
      if (!record.preflight || collecting || picking || blocked || open) return;
      setPath(record.preflight.source_path);
      setTargetFile("");
      setTargets([]);
      setError("");
      setDraft({
        name: "",
        note: "",
        modelCode: record.model_code,
        otaVersion: record.ota_version,
        testType: record.test_type,
      });
      setOriginalPath(record.preflight.source_path);
      if (record.preflight.source_kind === "directory") {
        const previous = record.preflight.deliverables.find(
          (item) => item.role === "target_files",
        )?.file_name;
        if (previous) setTargetFile(previous);
      }
      setBaselineId(
        !record.baseline_id || record.baseline_id === "__auto__"
          ? ""
          : complianceCandidates(record, records).some(
                (r) => r.id === record.baseline_id,
              )
            ? record.baseline_id
            : "__none__",
      );
      setOffline(true);
      setOpen(true);
    },
    switchMode: (value: boolean) => {
      if (value === offline) return;
      prescanSeqRef.current += 1;
      activePreflightRunIdRef.current = null;
      setDraft(emptyDraft);
      setBaselineId("");
      setOriginalPath(null);
      setTargetFile("");
      setTargets([]);
      setPrescan(null);
      setPrescanning(false);
      setPrescanError("");
      setDeliverableProgress({});
      setPreflightPercent(null);
      setOffline(value);
      setError("");
    },
    path,
    usingOriginalPath: path === originalPath,
    defaultDirectory,
    supportsDirectory,
    saveDirectory: async (value: string | null) => {
      if (picking || collecting) return;
      setPicking(true);
      setError("");
      try {
        const saved = await client.setReleaseDirectory(value);
        setDefaultDirectory(saved);
        setPath(saved ?? path);
      } catch (e) {
        setError(errorText(e));
      } finally {
        setPicking(false);
      }
    },
    changePath,
    pick,
    picking,
    targets,
    targetFile,
    prescan,
    prescanning,
    prescanError,
    retryPrescan: () => {
      immediatePrescanRef.current = true;
      setPrescanNonce((n) => n + 1);
    },
    deliverableProgress,
    preflightPercent,
    setTargetFile: (value: string) => {
      if (targetFile && targetFile !== value) clearAssociation();
      setTargetFile(value);
      setError("");
    },
    baselineOptions,
    baselineId,
    setBaselineId,
    cancelPreflight: () => {
      activePreflightRunIdRef.current = null;
      return client.cancelPreflight().catch((e) => setError(errorText(e)));
    },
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
        setError("");
        if (next) setOpen(true);
        else closeCollection();
      }
    },
    run,
  };
}
