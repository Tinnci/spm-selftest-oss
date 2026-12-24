import { useCallback, useEffect, useRef, useState } from "react";
import { History, RefreshCw, Zap } from "lucide-react";
import { notifyToolScan } from "@/components/tool-setup";
import { useToast } from "@/components/ui/toast";
import {
  firmwareOrigin,
  indexOrigins,
  rememberOrigins,
  pathRisk,
} from "@/selftest/firmware-path";
import {
  appendAppLog,
  readClipboardText,
  reportUiError,
  revealPath,
} from "@/api/shell";
import { desktop, formatErrorMessage } from "@/api/transport";
import {
  cancelFirmwareDownload,
  clearFlashHistory,
  configureFlashToolPath,
  discoverFlashTargets,
  downloadFirmware,
  enterDownloadMode,
  executeDirectFlash,
  executeDirectFlashBatch,
  findCachedFirmwareForSource,
  firmwareDownloadEnabled,
  getDownloaderConfig,
  getFirmwareCacheOverview,
  listFlashHistory,
  pickFlashPath,
  resolveFirmwareVersion,
  routeFirmwarePath,
  saveDownloaderConfig,
  scanFlashTools,
  touchFirmwareCacheEntry,
  type BatchTargetOutcome,
  type BatchTargetSpec,
  type CacheEntry,
  type CachedFirmwareMatch,
  type DirectFlashBatchResult,
  type DirectFlashResult,
  type FlashHistoryEntry,
  type FlashProgressEvent,
  type FirmwareDownloadProgress,
  type FirmwarePathRoute,
  type MtkFlashMode,
  type MtkRebootMode,
  type ResolvedFirmware,
  type TargetDiscovery,
} from "@/api/flash";
import { t, type Language } from "@/i18n";
import { formatExitCode, localizeFlashText } from "@/selftest/flash-i18n";
import { extractLogPathFromError } from "@/selftest/flash-outcome";
import {
  buildFlashRunPlan,
  type FlashRunPlan,
} from "@/selftest/flash-pipeline";
import { useDeviceWatcher } from "@/hooks/useDeviceWatcher";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CurrentAttemptCard,
  type PostFlashPowerState,
} from "@/components/flash/current-attempt-card";
import { FirmwareSourcePicker } from "@/components/flash/firmware-source-picker";
import { FirmwareSummaryCard } from "@/components/flash/firmware-summary-card";
import { FlashHistoryPanel } from "@/components/flash/flash-history-panel";
import { PartitionTablePanel } from "@/components/flash/partition-table-panel";
import { TargetSelector } from "@/components/flash/target-selector";

const RECENT_PATHS_KEY = "spm-direct-flash-recent";

function loadRecentPaths(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_PATHS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function saveRecentPath(path: string): string[] {
  const next = [
    path,
    ...loadRecentPaths().filter((item) => item !== path),
  ].slice(0, 5);
  try {
    localStorage.setItem(RECENT_PATHS_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function DirectFlashDialog({
  open,
  onOpenChange,
  mode = "dialog",
  language,
  collecting,
  initialPath,
  initialPathSeq = 0,
  autoStart = false,
  toolsRevision = 0,
  onEngineMissingChange,
  onFlashBusyChange,
  onBackgroundNotice,
  onFlashed,
  onCaptureDevice,
  onOpenSettings,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "dialog" | "workspace";
  language: Language;
  collecting: boolean;
  initialPath?: string;
  initialPathSeq?: number;
  autoStart?: boolean;
  toolsRevision?: number;
  onEngineMissingChange?: (missing: boolean) => void;
  onFlashBusyChange?: (
    busy: boolean,
    kind?: "downloading" | "flashing",
  ) => void;
  onBackgroundNotice?: (ok: boolean, message: string) => void;
  onFlashed?: () => void;
  onCaptureDevice?: (serial: string, note?: string) => void;
  onOpenSettings?: (group: "tools" | "cache" | "download") => void;
}) {
  const toast = useToast();
  const [path, setPath] = useState("");
  const [recentPaths, setRecentPaths] = useState<string[]>(loadRecentPaths);
  const [resolving, setResolving] = useState(false);
  const [canDownload, setCanDownload] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [cancellingDownload, setCancellingDownload] = useState(false);
  const [cachedHit, setCachedHit] = useState(false);
  const [cachedEntries, setCachedEntries] = useState<CacheEntry[]>([]);
  const [cachedMatch, setCachedMatch] = useState<CachedFirmwareMatch | null>(
    null,
  );
  const [downloadProgress, setDownloadProgress] =
    useState<FirmwareDownloadProgress>();
  const [resolved, setResolved] = useState<ResolvedFirmware | null>(null);
  const [candidate, setCandidate] = useState("");
  const [daPath, setDaPath] = useState("");
  const [authPath, setAuthPath] = useState("");
  const [expectedProduct, setExpectedProduct] = useState("");
  const [partition, setPartition] = useState("boot");
  const [flashMode, setFlashMode] = useState<"standard" | "expert">("standard");
  const [selectedPartitions, setSelectedPartitions] = useState<string[]>([]);
  const [discovery, setDiscovery] = useState<TargetDiscovery | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState("auto");
  const [batchMode, setBatchMode] = useState(false);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [continueOnError, setContinueOnError] = useState(true);
  const [batchOutcomes, setBatchOutcomes] = useState<BatchTargetOutcome[]>([]);
  const [manualPort, setManualPort] = useState("");
  const [mtkRebootMode, setMtkRebootMode] =
    useState<MtkRebootMode>("preloader");
  const [mtkFlashMode, setMtkFlashMode] =
    useState<MtkFlashMode>("firmware_upgrade");
  const [reset, setReset] = useState(true);
  const [autoEnterMode, setAutoEnterMode] = useState(true);
  const [waitAdb, setWaitAdb] = useState(false);
  const [autoCapture, setAutoCapture] = useState(false);
  const [flashing, setFlashing] = useState(false);
  const [activeRunPlan, setActiveRunPlan] = useState<FlashRunPlan | null>(null);
  const [stageEvent, setStageEvent] = useState<FlashProgressEvent | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [inspectError, setInspectError] = useState("");
  const [remoteRoute, setRemoteRoute] = useState<FirmwarePathRoute | null>(
    null,
  );
  const [approvingRoot, setApprovingRoot] = useState(false);
  const [approvedRootBanner, setApprovedRootBanner] = useState(false);
  const [approveRootError, setApproveRootError] = useState("");
  const [sourceNotice, setSourceNotice] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  const [toolNotice, setToolNotice] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  const [targetNotice, setTargetNotice] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  const [status, setStatus] = useState("");
  const [lastResult, setLastResult] = useState<DirectFlashResult | null>(null);
  const [lastBatchResult, setLastBatchResult] =
    useState<DirectFlashBatchResult | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastAttemptPort, setLastAttemptPort] = useState<number | null>(null);
  const [lastAttemptTargetLabel, setLastAttemptTargetLabel] = useState<
    string | null
  >(null);
  const [lastLogPath, setLastLogPath] = useState<string | null>(null);
  const [capturedSerial, setCapturedSerial] = useState<string | null>(null);
  const [postFlashState, setPostFlashState] =
    useState<PostFlashPowerState | null>(null);
  const [lastAttemptWipedUserdata, setLastAttemptWipedUserdata] =
    useState(false);
  const [discoverySeq, setDiscoverySeq] = useState(0);
  const discoverySeqRef = useRef(0);
  discoverySeqRef.current = discoverySeq;
  const postFlashSinceSeqRef = useRef(0);
  const preFlashAdbSerialsRef = useRef<Set<string>>(new Set());
  const attemptCardRef = useRef<HTMLDivElement | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<FlashHistoryEntry[]>([]);
  const [scanningTools, setScanningTools] = useState(false);
  const [inspectedState, setInspectedState] = useState<{
    seq: number;
    path: string;
    discoveryReady: boolean;
  } | null>(null);
  const inspectTokenRef = useRef(0);
  const cacheRequestRef = useRef(0);
  const refreshTargetsTokenRef = useRef(0);
  const autoStartedSeqRef = useRef(-1);
  const lastInitialKeyRef = useRef<string | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const pathRef = useRef(path);
  pathRef.current = path;
  const candidateRef = useRef(candidate);
  candidateRef.current = candidate;
  const enterDownloadTimerRef = useRef<number | null>(null);
  const downloadCancelledRef = useRef(false);

  const clearEnterDownloadTimer = useCallback(() => {
    if (enterDownloadTimerRef.current !== null) {
      window.clearTimeout(enterDownloadTimerRef.current);
      enterDownloadTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      clearEnterDownloadTimer();
    }
    return clearEnterDownloadTimer;
  }, [open, clearEnterDownloadTimer]);

  useEffect(() => {
    onFlashBusyChange?.(
      flashing || downloading,
      flashing ? "flashing" : downloading ? "downloading" : undefined,
    );
  }, [flashing, downloading, onFlashBusyChange]);

  useEffect(() => {
    onEngineMissingChange?.(
      Boolean(resolved?.engine && !resolved.engineAvailable),
    );
  }, [resolved, onEngineMissingChange]);

  const loadHistoryList = useCallback(async () => {
    if (!desktop()) return;
    try {
      const items = await listFlashHistory();
      setHistory(Array.isArray(items) ? items : []);
    } catch {}
  }, []);

  const loadCachedEntries = useCallback(async () => {
    if (!desktop()) return;
    try {
      const request = ++cacheRequestRef.current;
      const overview = await getFirmwareCacheOverview();
      if (request === cacheRequestRef.current && overview?.entries) {
        indexOrigins(overview);
        setCachedEntries(overview.entries);
      }
    } catch {}
  }, []);

  const refreshTargets = useCallback(
    async (
      targetPath?: string,
      selectedCandidate?: string,
    ): Promise<boolean> => {
      if (!desktop()) return false;
      const token = ++refreshTargetsTokenRef.current;
      try {
        const result = await discoverFlashTargets(
          targetPath,
          selectedCandidate,
        );
        if (token !== refreshTargetsTokenRef.current) return false;
        setDiscovery(result);
        setDiscoverySeq((current) => current + 1);
        setSelectedTargetId((current) => {
          if (
            current &&
            current !== "auto" &&
            result.targets.some((item) => item.id === current)
          ) {
            return current;
          }
          if (!result.multipleMatches && result.recommendedId) {
            return result.recommendedId;
          }
          if (result.multipleMatches) {
            return "";
          }
          return "auto";
        });
        setBatchIds((current) =>
          current.filter((id) => result.targets.some((item) => item.id === id)),
        );
        return true;
      } catch {
        return false;
      }
    },
    [],
  );

  const lookupCachedMatch = useCallback(
    async (source: string, token: number) => {
      if (!desktop()) return;
      const matched = await findCachedFirmwareForSource(source).catch(
        () => null,
      );
      if (token === inspectTokenRef.current) setCachedMatch(matched ?? null);
    },
    [],
  );

  const inspect = useCallback(
    async function inspectPath(
      targetPath: string,
      selectedCandidate?: string,
      requestSeq = initialPathSeq,
      recovered = false,
    ): Promise<void> {
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      const token = ++inspectTokenRef.current;
      setResolving(true);
      setInspectedState(null);
      setRemoteRoute(null);
      setApprovedRootBanner(false);
      setApproveRootError("");
      setInspectError("");
      setSourceNotice(null);
      setToolNotice(null);
      setCachedMatch(null);
      setStatus("");
      setCapturedSerial(null);
      setPostFlashState(null);
      setLastAttemptWipedUserdata(false);
      try {
        const route = desktop()
          ? await routeFirmwarePath(trimmed).catch(() => undefined)
          : undefined;
        if (token !== inspectTokenRef.current) return;
        if (route && route.action !== "local") {
          setResolved(null);
          setRemoteRoute(route);
          setRecentPaths(saveRecentPath(trimmed));
          await lookupCachedMatch(trimmed, token);
          return;
        }
        const info = await resolveFirmwareVersion(trimmed, selectedCandidate);
        if (token !== inspectTokenRef.current) return;
        setResolved(info);
        if (
          !selectedCandidate &&
          pathRisk(info.normalizedPath, info.selectedFile)
        ) {
          toast.warning(t("fwPath.long"), {
            description: t("fwPath.auto"),
            timeout: 7000,
            action: onOpenSettings
              ? {
                  label: t("fwPath.settings"),
                  onClick: () => onOpenSettings("cache"),
                }
              : undefined,
          });
        }
        const nextTable = info.partitionTable ?? [];
        const defaultSelected = nextTable
          .filter((item) => item.selectable && item.defaultEnabled)
          .map((item) => item.name);
        setSelectedPartitions(
          defaultSelected.length > 0
            ? defaultSelected
            : nextTable
                .filter((item) => item.selectable)
                .map((item) => item.name),
        );
        if (info.isArchive) {
          await lookupCachedMatch(trimmed, token);
          if (token !== inspectTokenRef.current) return;
        }
        const nextCandidate = selectedCandidate ?? info.selectedFile ?? "";
        setCandidate(nextCandidate);
        setDaPath(info.daPath ?? "");
        setAuthPath(info.authPath ?? "");
        if (info.partitions.length === 1) {
          setPartition(info.partitions[0].partition);
        }
        setRecentPaths(saveRecentPath(firmwareOrigin(trimmed)));
        const discoveryReady = await refreshTargets(trimmed, nextCandidate);
        if (token !== inspectTokenRef.current) return;
        setInspectedState({
          seq: requestSeq,
          path: trimmed,
          discoveryReady,
        });
      } catch (error) {
        if (token !== inspectTokenRef.current) return;
        setResolved(null);
        setInspectedState(null);
        const missing =
          !recovered &&
          /os error [23]\b|does not exist|^file not found/i.test(String(error));
        let origin = firmwareOrigin(trimmed);
        if (missing && origin === trimmed && desktop()) {
          await loadCachedEntries();
          if (token !== inspectTokenRef.current) return;
          origin = firmwareOrigin(trimmed);
        }
        if (missing && origin !== trimmed) {
          setPath(origin);
          setCandidate("");
          setCachedHit(false);
          toast.warning(t("fwPath.expired"), {
            description: t("fwPath.restored"),
          });
          await inspectPath(origin, undefined, requestSeq, true);
          if (inspectTokenRef.current === token + 1)
            setSourceNotice({ tone: "info", text: t("fwPath.restored") });
          return;
        }
        setInspectError(
          localizeFlashText(
            error instanceof Error ? error.message : String(error),
          ),
        );
      } finally {
        if (token === inspectTokenRef.current) {
          setResolving(false);
        }
      }
    },
    [
      initialPathSeq,
      refreshTargets,
      toast,
      onOpenSettings,
      loadCachedEntries,
      lookupCachedMatch,
    ],
  );

  useEffect(() => {
    if (!open) return;
    void loadHistoryList();
    void loadCachedEntries();
    const trimmed = initialPath?.trim();
    const initialKey = trimmed ? `${initialPathSeq}:${trimmed}` : null;
    if (trimmed && initialKey !== lastInitialKeyRef.current) {
      if (flashing || downloading) return;
      lastInitialKeyRef.current = initialKey;
      setPath(trimmed);
      setResolved(null);
      setDiscovery(null);
      setInspectedState(null);
      setRemoteRoute(null);
      setApprovedRootBanner(false);
      setApproveRootError("");
      setCandidate("");
      setInspectError("");
      setStatus("");
      void inspect(trimmed, undefined, initialPathSeq);
    } else {
      void refreshTargets(path, candidate);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialPath, initialPathSeq]);

  useEffect(() => {
    if (!open || !desktop()) return;
    let active = true;
    void firmwareDownloadEnabled()
      .then((enabled) => {
        if (active) setCanDownload(enabled);
      })
      .catch((error) => {
        if (active) setCanDownload(false);
        void appendAppLog(
          "WARN",
          "direct-flash",
          `downloader_enabled_check_failed: ${formatErrorMessage(error)}`,
        );
      });
    return () => {
      active = false;
    };
  }, [open]);

  async function downloadAndInspect() {
    downloadCancelledRef.current = false;
    setCancellingDownload(false);
    setDownloading(true);
    setCachedHit(false);
    setRemoteRoute(null);
    setApprovedRootBanner(false);
    setApproveRootError("");
    setInspectError("");
    setSourceNotice(null);
    setStatus("");
    setDownloadProgress({ bytes: 0, total: 0, phase: "checking_source" });
    try {
      const downloaded = await downloadFirmware(
        { path: path.trim(), useCache: true },
        (next) => {
          setDownloadProgress((prev) =>
            prev &&
            prev.phase === next.phase &&
            prev.bytes === next.bytes &&
            prev.total === next.total &&
            prev.bytesPerSec === next.bytesPerSec &&
            prev.etaSeconds === next.etaSeconds
              ? prev
              : next,
          );
        },
      );
      if (!downloaded) {
        if (downloadCancelledRef.current) {
          setSourceNotice({
            tone: "info",
            text: t("directFlash.downloadCancelled"),
          });
        }
        return;
      }
      rememberOrigins([[downloaded.path, path.trim()]]);
      setPath(downloaded.path);
      setCandidate("");
      setCachedHit(Boolean(downloaded.cached));
      setDownloadProgress({
        bytes: downloaded.bytes,
        total: downloaded.bytes,
        phase: "inspecting",
      });
      await inspect(downloaded.path, undefined, initialPathSeq);
      void loadCachedEntries();
      if (openRef.current)
        toast.success(
          t(downloaded.cached ? "fwPath.reused" : "fwPath.downloaded"),
          {
            timeout: 5000,
            action: {
              label: t("fwPath.locate"),
              onClick: () =>
                void revealPath(downloaded.path).catch(() =>
                  toast.error(t("fwPath.openError")),
                ),
            },
          },
        );
      if (downloaded.cached) {
        setSourceNotice({
          tone: "info",
          text: t("directFlash.cacheHit", {
            file: downloaded.path.split(/[\\/]/).pop() ?? downloaded.path,
          }),
        });
      }
      if (!openRef.current) {
        onBackgroundNotice?.(true, t("directFlash.backgroundDownloadDone"));
      }
    } catch (error) {
      const msg = localizeFlashText(
        error instanceof Error ? error.message : String(error),
      );
      setSourceNotice({ tone: "error", text: msg });
      if (!openRef.current) {
        onBackgroundNotice?.(
          false,
          t("directFlash.backgroundFailed", { message: msg }),
        );
      }
    } finally {
      setDownloadProgress(undefined);
      setCancellingDownload(false);
      setDownloading(false);
    }
  }

  async function handleCancelDownload() {
    downloadCancelledRef.current = true;
    setCancellingDownload(true);
    try {
      await cancelFirmwareDownload();
    } catch (error) {
      void reportUiError("flash", error);
    }
  }

  useEffect(() => {
    if (!open || toolsRevision === 0 || !path.trim()) return;
    void inspect(path, candidate || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolsRevision]);

  async function runToolUpdate(action: () => Promise<string>) {
    setScanningTools(true);
    setToolNotice(null);
    try {
      const msg = await action();
      setToolNotice({ tone: "info", text: msg });
      if (path.trim()) {
        await inspect(path, candidate || undefined);
      }
    } catch (error) {
      const msg = localizeFlashText(
        error instanceof Error ? error.message : String(error),
      );
      setToolNotice({ tone: "error", text: msg });
    } finally {
      setScanningTools(false);
    }
  }

  async function handleScanTools() {
    await runToolUpdate(async () => {
      const result = await scanFlashTools();
      notifyToolScan(
        toast,
        result.overview,
        onOpenSettings ? () => onOpenSettings("tools") : undefined,
      );
      return t("flashTools.scanDone", {
        count: result.found.length,
        saved: result.saved.length,
        method: result.method,
      });
    });
  }

  async function handleBrowseTool(pickType: "tool" | "folder") {
    const picked = await pickFlashPath(pickType);
    if (!picked) return;
    await runToolUpdate(async () => {
      const result = await configureFlashToolPath(picked);
      return t("flashTools.configured", {
        tools: result.matched
          .map((kind) => t(`flashTools.kind.${kind}`))
          .join(", "),
      });
    });
  }

  async function handlePasteLink() {
    try {
      const text = (await readClipboardText()).trim();
      if (!text) return;
      setPath(text);
      await inspect(text);
    } catch (error) {
      void reportUiError("flash", error);
    }
  }

  async function handleBrowse(kind: "file" | "folder" | "da" | "auth") {
    const picked = await pickFlashPath(kind);
    if (!picked) return;
    if (kind === "da") {
      setDaPath(picked);
      return;
    }
    if (kind === "auth") {
      setAuthPath(picked);
      return;
    }
    setPath(picked);
    await inspect(picked);
  }

  function toggleBatchId(id: string) {
    setBatchIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  async function handleEnterDownloadMode(serial: string, vendor: string) {
    setTargetNotice(null);
    clearEnterDownloadTimer();
    try {
      const mode = vendor === "MediaTek" ? mtkRebootMode : undefined;
      const sent = await enterDownloadMode(
        serial,
        vendor,
        mode === "manual" ? "preloader" : mode,
        language === "zh-CN",
      );
      if (sent) {
        setTargetNotice({
          tone: "info",
          text: t("directFlash.enterDownloadSent", { serial }),
        });
        clearEnterDownloadTimer();
        enterDownloadTimerRef.current = window.setTimeout(() => {
          enterDownloadTimerRef.current = null;
          if (!openRef.current) return;
          void refreshTargets(
            pathRef.current,
            candidateRef.current || undefined,
          );
        }, 1500);
      }
    } catch (error) {
      setTargetNotice({
        tone: "error",
        text: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function handleFlash() {
    if (!resolved?.engine) return;
    const flashToken = inspectTokenRef.current;
    clearEnterDownloadTimer();
    setFlashing(true);
    setTargetNotice(null);
    setStatus("");
    setLastResult(null);
    setLastBatchResult(null);
    setLastError(null);
    setLastLogPath(null);
    setLogs([]);
    setStageEvent(null);
    setBatchOutcomes([]);
    setCapturedSerial(null);
    setPostFlashState(null);
    const userdataEntry = (resolved.partitionTable ?? []).find((item) =>
      /^userdata$/i.test(item.name),
    );
    const isMtkEngine =
      resolved.engine === "mtk_v5" || resolved.engine === "mtk_v6";
    const isV6ConsoleXml =
      resolved.engine === "mtk_v6" &&
      Boolean(resolved.summary?.includes("WRITE-PARTITIONS"));
    const effectiveMtkFirmwareUpgrade =
      isMtkEngine &&
      mtkFlashMode === "firmware_upgrade" &&
      !isCustomPartitionSubset &&
      !isV6ConsoleXml;
    const willWipeUserdata =
      resolved.engine === "unisoc" ||
      effectiveMtkFirmwareUpgrade ||
      Boolean(
        userdataEntry &&
        (flashMode === "expert" && userdataEntry.selectable
          ? selectedPartitions.some((name) => /^userdata$/i.test(name))
          : userdataEntry.defaultEnabled),
      );
    setLastAttemptWipedUserdata(willWipeUserdata);
    preFlashAdbSerialsRef.current = new Set(
      (discovery?.targets ?? [])
        .filter((item) => item.transport === "adb" && item.serial)
        .map((item) => item.serial!),
    );
    const selectedTarget =
      discovery?.targets.find((item) => item.id === selectedTargetId) ?? null;
    const selectedBatchTargets = (discovery?.targets ?? [])
      .filter((item) => batchIds.includes(item.id))
      .map((item) => ({ id: item.id, label: item.label }));
    setActiveRunPlan(
      buildFlashRunPlan({
        resolved,
        cachedHit,
        selectedTarget,
        selectedTargetId,
        manualPort,
        autoEnterMode,
        mtkRebootMode,
        reset,
        waitAdb,
        autoCapture,
        batchMode,
        batchTargets: selectedBatchTargets,
        continueOnError,
      }),
    );
    const parsedPortSnapshot = manualPort.trim()
      ? Number(manualPort.trim())
      : null;
    const snapPort =
      parsedPortSnapshot && parsedPortSnapshot > 0
        ? parsedPortSnapshot
        : (selectedTarget?.port ?? null);
    setLastAttemptPort(snapPort);
    setLastAttemptTargetLabel(
      selectedTarget?.label ?? (snapPort ? `COM${snapPort}` : null),
    );
    if (typeof attemptCardRef.current?.scrollIntoView === "function") {
      attemptCardRef.current.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      });
    }
    const baseOptions = {
      path: path.trim(),
      ...(candidate && { candidate }),
      ...(expectedProduct.trim() && {
        expectedProduct: expectedProduct.trim(),
      }),
      ...(resolved.engine === "fastboot" &&
        resolved.partitions.length === 1 && { partition }),
      ...(daPath.trim() && { daPath: daPath.trim() }),
      ...(authPath.trim() && { authPath: authPath.trim() }),
      reset,
      waitAdb,
      mtkRebootMode,
      ...(isMtkEngine && { mtkFlashMode }),
      ...(isCustomPartitionSubset && { selectedPartitions }),
      chinese: language === "zh-CN",
    };
    let extracting = false;
    const onFlashProgress = (event: FlashProgressEvent) => {
      if (extracting && event.stage !== "extracting") {
        void loadCachedEntries();
        if (flashToken === inspectTokenRef.current)
          void lookupCachedMatch(path.trim(), flashToken);
      }
      extracting = event.stage === "extracting";
      if (event.message === "Using cached extracted firmware…")
        toast.info(t("flashCore.stage.cachedExtracted"));
      if (event.message === "Short path ready.")
        toast.success(t("fwPath.shortReady"));
      setStageEvent((prev) =>
        prev &&
        prev.stage === event.stage &&
        prev.substage === event.substage &&
        prev.message === event.message &&
        prev.percent === event.percent &&
        prev.targetId === event.targetId &&
        prev.targetIndex === event.targetIndex &&
        prev.targetTotal === event.targetTotal &&
        prev.bytesPerSec === event.bytesPerSec &&
        prev.etaSeconds === event.etaSeconds &&
        prev.actionRequired === event.actionRequired
          ? prev
          : event,
      );
      if (event.logLine) {
        setLogs((current) => [...current.slice(-59), event.logLine!]);
      }
    };
    try {
      if (batchMode) {
        const specs: BatchTargetSpec[] = (discovery?.targets ?? [])
          .filter((item) => batchIds.includes(item.id))
          .map((item) => ({
            id: item.id,
            label: item.label,
            ...(item.transport === "adb" &&
              item.serial && { adbSerial: item.serial }),
            ...(item.transport === "fastboot" &&
              item.serial && { fastbootSerial: item.serial }),
            ...(item.transport === "com_port" &&
              item.port && { port: item.port }),
          }));
        const batch = await executeDirectFlashBatch(
          {
            ...baseOptions,
            targets: specs,
            continueOnError,
          },
          onFlashProgress,
        );
        if (batch) {
          setLastBatchResult(batch);
          setBatchOutcomes(batch.outcomes);
          setStatus(
            t("directFlash.batchCompleted", {
              passed: batch.passed,
              failed: batch.failed,
              file: batch.resolvedFile,
            }),
          );
          onFlashed?.();
          if (!openRef.current) {
            onBackgroundNotice?.(true, t("directFlash.backgroundFlashDone"));
          }
        } else {
          setStatus(t("directFlash.cancelled"));
        }
        return;
      }

      const parsedManualPort = manualPort.trim()
        ? Number(manualPort.trim())
        : undefined;
      let adbSerial: string | undefined;
      let fastbootSerial: string | undefined;
      let port = parsedManualPort;
      if (selectedTargetId.startsWith("adb:")) {
        if (autoEnterMode) {
          adbSerial = selectedTargetId.slice(4);
        }
      } else if (selectedTargetId.startsWith("fastboot:")) {
        fastbootSerial = selectedTargetId.slice(9);
      } else if (selectedTargetId.startsWith("com:") && !port) {
        port = Number(selectedTargetId.slice(4));
      }
      const result = await executeDirectFlash(
        {
          ...baseOptions,
          ...(adbSerial && { adbSerial }),
          ...(fastbootSerial && { fastbootSerial }),
          ...(port && port > 0 && { port }),
        },
        onFlashProgress,
      );
      if (result) {
        setLastResult(result);
        const writeConfirmation =
          result.writeConfirmation ??
          (result.verified ? "confirmed" : "unverified");
        const adbReconnect =
          result.adbReconnect ?? (result.adbSerial ? "connected" : "skipped");
        const writeStatus = t(
          `directFlash.writeConfirmation.${writeConfirmation}`,
        );
        const adbConnectedDetail = [
          result.adbSerial ?? "—",
          typeof result.adbBootCompleted === "boolean"
            ? t(
                result.adbBootCompleted
                  ? "directFlash.adbReconnect.booted"
                  : "directFlash.adbReconnect.booting",
              )
            : null,
          result.adbBuildId ?? null,
        ]
          .filter(Boolean)
          .join(" · ");
        const adbStatus =
          adbReconnect === "connected"
            ? t("directFlash.adbReconnect.connected", {
                serial: adbConnectedDetail,
              })
            : adbReconnect === "unauthorized"
              ? t("directFlash.adbReconnect.unauthorized", {
                  serial: result.adbSerial ?? "—",
                })
              : t(`directFlash.adbReconnect.${adbReconnect}`);
        setStatus(
          t("directFlash.completed", {
            file: result.resolvedFile,
            exitCode: formatExitCode(result.processExitCode ?? 0),
            writeStatus,
            adbStatus,
            log: result.logPath ?? "—",
          }),
        );
        setLastLogPath(result.logPath ?? null);
        const rebootExpected =
          reset &&
          !(
            result.engine === "mtk_v6" && /\bDISCONNECT\b/i.test(result.output)
          );
        if (result.adbSerial && adbReconnect === "connected") {
          setCapturedSerial(result.adbSerial);
          setPostFlashState({ kind: "online", serial: result.adbSerial });
          if (autoCapture && onCaptureDevice) {
            onCaptureDevice(result.adbSerial, result.resolvedFile);
          }
        } else if (adbReconnect === "unauthorized") {
          setPostFlashState({
            kind: "unauthorized",
            serial: result.adbSerial ?? null,
          });
        } else if (rebootExpected) {
          postFlashSinceSeqRef.current = discoverySeqRef.current;
          setPostFlashState({
            kind: "rebooting",
            expectedSerial: adbSerial ?? result.adbSerial ?? null,
          });
        } else {
          setPostFlashState({ kind: "powered_off" });
        }
        onFlashed?.();
        if (!openRef.current) {
          onBackgroundNotice?.(true, t("directFlash.backgroundFlashDone"));
        }
      } else {
        setStatus(t("directFlash.cancelled"));
      }
    } catch (error) {
      const rawMsg = error instanceof Error ? error.message : String(error);
      if (
        /adb(?:\.exe)?:.*(?:device .*not found|offline)|error: closed/i.test(
          rawMsg,
        )
      ) {
        setDiscovery(null);
        setSelectedTargetId("");
        setInspectedState(null);
        void refreshTargets(pathRef.current, candidateRef.current || undefined);
      }
      const extractedLog = extractLogPathFromError(rawMsg);
      if (extractedLog) {
        setLastLogPath(extractedLog);
      }
      const msg = localizeFlashText(rawMsg);
      setLastError(msg);
      setStatus(msg);
      if (!openRef.current) {
        onBackgroundNotice?.(
          false,
          t("directFlash.backgroundFailed", { message: msg }),
        );
      }
    } finally {
      setFlashing(false);
      void loadHistoryList();
      void loadCachedEntries();
      if (resolved.isArchive && flashToken === inspectTokenRef.current) {
        void lookupCachedMatch(path.trim(), flashToken);
      }
    }
  }

  function handleUseCachedEntry(entry: CacheEntry) {
    void touchFirmwareCacheEntry(entry.key)
      .then(() => loadCachedEntries())
      .catch((error) => {
        void appendAppLog(
          "WARN",
          "firmware-cache",
          `touch_failed: ${formatErrorMessage(error)}`,
        );
      });
    rememberOrigins([
      [entry.payloadPath, firmwareOrigin(entry.sourcePath, cachedEntries)],
    ]);
    toast.info(
      t(
        entry.kind === "extracted"
          ? "flashCore.stage.cachedExtracted"
          : "fwPath.reused",
      ),
    );
    setPath(entry.payloadPath);
    setCandidate("");
    setCachedHit(true);
    setCachedMatch(null);
    void inspect(entry.payloadPath);
  }

  async function handleApproveSuggestedRoot(suggestedRoot: string) {
    setApprovingRoot(true);
    setApproveRootError("");
    try {
      const current = await getDownloaderConfig();
      const mergedRoots = current.approvedRoots.includes(suggestedRoot)
        ? current.approvedRoots
        : [...current.approvedRoots, suggestedRoot];
      await saveDownloaderConfig(current.pythonPath ?? null, mergedRoots);
      setCanDownload(true);
      const nextRoute = await routeFirmwarePath(path.trim());
      if (nextRoute) {
        setRemoteRoute(nextRoute);
      }
      setApprovedRootBanner(true);
    } catch (error) {
      setApproveRootError(
        localizeFlashText(
          error instanceof Error ? error.message : String(error),
        ),
      );
    } finally {
      setApprovingRoot(false);
    }
  }

  const busy =
    resolving || downloading || flashing || collecting || approvingRoot;
  const { watching } = useDeviceWatcher({
    enabled: open && !flashing,
    paused: flashing || busy,
    onChange: () =>
      void refreshTargets(pathRef.current, candidateRef.current || undefined),
  });
  useEffect(() => {
    if (
      !postFlashState ||
      (postFlashState.kind !== "rebooting" &&
        postFlashState.kind !== "unauthorized")
    ) {
      return;
    }
    if (discoverySeq <= postFlashSinceSeqRef.current) {
      return;
    }
    const adbTargets = (discovery?.targets ?? []).filter(
      (item) => item.transport === "adb" && item.serial,
    );
    if (adbTargets.length === 0) return;
    const expected =
      postFlashState.kind === "rebooting"
        ? postFlashState.expectedSerial
        : postFlashState.serial;
    const matched = expected
      ? adbTargets.find((item) => item.serial === expected)
      : (adbTargets.find(
          (item) => !preFlashAdbSerialsRef.current.has(item.serial!),
        ) ?? (adbTargets.length === 1 ? adbTargets[0] : undefined));
    if (!matched?.serial) return;
    const unauthorized = [
      matched.modePlan.instruction,
      ...matched.reasons,
    ].some((text) => /unauthorized/i.test(text));
    if (unauthorized) {
      if (
        postFlashState.kind !== "unauthorized" ||
        postFlashState.serial !== matched.serial
      ) {
        setPostFlashState({ kind: "unauthorized", serial: matched.serial });
      }
      return;
    }
    setPostFlashState({ kind: "online", serial: matched.serial });
    setCapturedSerial(matched.serial);
  }, [postFlashState, discovery, discoverySeq]);
  const partitionTable = resolved?.partitionTable ?? [];
  const selectablePartitions = partitionTable.filter((item) => item.selectable);
  const hasSelectablePartitions = selectablePartitions.length > 0;
  const defaultSelectableNames = (() => {
    const enabled = selectablePartitions
      .filter((item) => item.defaultEnabled)
      .map((item) => item.name);
    return enabled.length > 0
      ? enabled
      : selectablePartitions.map((item) => item.name);
  })();
  const expertZeroSelected =
    flashMode === "expert" &&
    hasSelectablePartitions &&
    selectedPartitions.length === 0;
  const isCustomPartitionSubset =
    flashMode === "expert" &&
    hasSelectablePartitions &&
    !expertZeroSelected &&
    (selectedPartitions.length !== defaultSelectableNames.length ||
      selectedPartitions.some(
        (name) => !defaultSelectableNames.includes(name),
      ));
  const showDownload =
    canDownload && /(?:\\\\|\/\/)[^\\/]+[\\/]/.test(path) && !resolved;
  const targetReady = batchMode
    ? batchIds.length > 0
    : discovery?.multipleMatches
      ? Boolean(
          (selectedTargetId && selectedTargetId !== "auto") ||
          manualPort.trim(),
        )
      : Boolean(selectedTargetId || manualPort.trim());
  const canFlash =
    Boolean(resolved?.engine) &&
    Boolean(resolved?.engineAvailable) &&
    targetReady &&
    !expertZeroSelected &&
    !busy;
  const activeTargetLabel = manualPort.trim()
    ? `COM${manualPort.trim()}`
    : selectedTargetId === "auto"
      ? t("directFlash.targetAuto")
      : (discovery?.targets.find((item) => item.id === selectedTargetId)
          ?.label ?? selectedTargetId);
  const footerHint = flashing
    ? stageEvent
      ? localizeFlashText(stageEvent.message)
      : t("flash.working")
    : !resolved
      ? t("directFlash.footer.inspectFirst")
      : !resolved.engine
        ? t("directFlash.footer.chooseCandidate")
        : !resolved.engineAvailable
          ? t("directFlash.footer.missingEngine")
          : expertZeroSelected
            ? t("directFlash.footer.selectPartitions", {
                defaultValue: "Select at least one partition in Expert mode",
              })
            : !targetReady
              ? batchMode
                ? t("directFlash.footer.selectBatchTargets")
                : t("directFlash.footer.selectTarget")
              : batchMode
                ? t("directFlash.footer.readyBatch", {
                    file: resolved.selectedFile ?? path.trim(),
                    count: batchIds.length,
                  })
                : t("directFlash.footer.ready", {
                    file: resolved.selectedFile ?? path.trim(),
                    target: activeTargetLabel,
                  });

  useEffect(() => {
    const currentTrimmed = path.trim();
    const initialTrimmed = initialPath?.trim();
    const inspectionCurrent =
      inspectedState !== null &&
      inspectedState.seq === initialPathSeq &&
      inspectedState.discoveryReady &&
      inspectedState.path === currentTrimmed &&
      (!initialTrimmed || inspectedState.path === initialTrimmed);
    if (
      !open ||
      !autoStart ||
      !canFlash ||
      !inspectionCurrent ||
      batchMode ||
      discovery?.multipleMatches ||
      autoStartedSeqRef.current === initialPathSeq
    ) {
      return;
    }
    autoStartedSeqRef.current = initialPathSeq;
    void handleFlash();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    open,
    autoStart,
    canFlash,
    inspectedState,
    path,
    initialPath,
    batchMode,
    discovery?.multipleMatches,
    initialPathSeq,
  ]);

  const historyContent = (
    <FlashHistoryPanel
      entries={history}
      busy={busy}
      onUsePath={(historyPath) => {
        setPath(historyPath);
        setHistoryOpen(false);
        void inspect(historyPath);
      }}
      onClear={() =>
        void clearFlashHistory()
          .then(() => setHistory([]))
          .catch(() => {})
      }
    />
  );

  const setupContent = (
    <>
      <FirmwareSourcePicker
        path={path}
        origin={firmwareOrigin(path, cachedEntries)}
        fileName={
          cachedEntries.find((item) => item.payloadPath === path)?.fileName
        }
        busy={busy}
        inspectError={inspectError}
        sourceNotice={sourceNotice}
        remoteRoute={remoteRoute}
        approvedRootBanner={approvedRootBanner}
        approveRootError={approveRootError}
        showDownload={showDownload}
        downloadProgress={downloadProgress ?? null}
        downloading={downloading}
        cancellingDownload={cancellingDownload}
        hasResolved={Boolean(resolved)}
        recentPaths={recentPaths}
        cachedEntries={cachedEntries}
        cachedMatch={cachedMatch}
        onPathChange={(nextPath) => {
          ++inspectTokenRef.current;
          setPath(nextPath);
          setResolved(null);
          setInspectedState(null);
          setRemoteRoute(null);
          setApprovedRootBanner(false);
          setApproveRootError("");
          setCandidate("");
          setCachedHit(false);
          setCachedMatch(null);
          setInspectError("");
          setSourceNotice(null);
          setToolNotice(null);
          setPostFlashState(null);
          setLastAttemptWipedUserdata(false);
          setStatus("");
        }}
        onInspect={(targetPath) => void inspect(targetPath)}
        onPasteLink={() => void handlePasteLink()}
        onBrowse={(kind) => void handleBrowse(kind)}
        onDownloadAndInspect={() => void downloadAndInspect()}
        onApproveSuggestedRoot={(root) => void handleApproveSuggestedRoot(root)}
        onDismissRemoteRoute={() => {
          setRemoteRoute(null);
          setApproveRootError("");
        }}
        onCancelDownload={() => void handleCancelDownload()}
        onSelectRecent={(recent) => {
          setPath(recent);
          void inspect(recent);
        }}
        onUseCachedEntry={handleUseCachedEntry}
        onOpenSettings={onOpenSettings}
      />

      {resolved ? (
        <>
          <FirmwareSummaryCard
            resolved={resolved}
            candidate={candidate}
            onCandidateChange={(next) => {
              setCandidate(next);
              if (next) void inspect(path, next);
            }}
            daPath={daPath}
            onDaPathChange={setDaPath}
            authPath={authPath}
            onAuthPathChange={setAuthPath}
            expectedProduct={expectedProduct}
            onExpectedProductChange={setExpectedProduct}
            partition={partition}
            onPartitionChange={setPartition}
            onBrowseDa={() => void handleBrowse("da")}
            onBrowseAuth={() => void handleBrowse("auth")}
            onScanTools={() => void handleScanTools()}
            onBrowseToolFile={() => void handleBrowseTool("tool")}
            onBrowseToolFolder={() => void handleBrowseTool("folder")}
            scanningTools={scanningTools}
            toolNotice={toolNotice}
            cachedHit={cachedHit}
            busy={busy}
          />

          {flashMode === "expert" && (
            <PartitionTablePanel
              partitions={partitionTable}
              selectedNames={selectedPartitions}
              onSelectedNamesChange={setSelectedPartitions}
              busy={busy}
            />
          )}

          <TargetSelector
            discovery={discovery}
            selectedTargetId={selectedTargetId}
            onSelectTargetId={(id) => {
              setSelectedTargetId(id);
              setManualPort("");
            }}
            batchMode={batchMode}
            onBatchModeChange={(next) => {
              setBatchMode(next);
              setBatchOutcomes([]);
            }}
            batchIds={batchIds}
            onToggleBatchId={toggleBatchId}
            continueOnError={continueOnError}
            onContinueOnErrorChange={setContinueOnError}
            batchOutcomes={batchOutcomes}
            activeTargetId={flashing ? (stageEvent?.targetId ?? null) : null}
            manualPort={manualPort}
            onManualPortChange={(val) => {
              setManualPort(val);
              if (val.trim()) {
                setSelectedTargetId("");
              }
            }}
            showMtkRebootMode={
              resolved.engine === "mtk_v5" || resolved.engine === "mtk_v6"
            }
            showAutoPort={
              resolved.engine !== "fastboot" && !discovery?.multipleMatches
            }
            engine={resolved.engine}
            watching={watching}
            targetNotice={targetNotice}
            mtkRebootMode={mtkRebootMode}
            onMtkRebootModeChange={setMtkRebootMode}
            mtkFlashMode={mtkFlashMode}
            onMtkFlashModeChange={setMtkFlashMode}
            mtkFlashModeFallbackReason={
              mtkFlashMode === "firmware_upgrade"
                ? isCustomPartitionSubset
                  ? "selected_partitions"
                  : resolved.engine === "mtk_v6" &&
                      resolved.summary?.includes("WRITE-PARTITIONS")
                    ? "v6_console_xml"
                    : null
                : null
            }
            onEnterDownloadMode={(serial, vendor) =>
              void handleEnterDownloadMode(serial, vendor)
            }
            autoEnterMode={autoEnterMode}
            onAutoEnterModeChange={setAutoEnterMode}
            reset={reset}
            onResetChange={setReset}
            waitAdb={waitAdb}
            onWaitAdbChange={setWaitAdb}
            autoCapture={autoCapture}
            onAutoCaptureChange={setAutoCapture}
            onRefresh={() => void refreshTargets(path, candidate)}
            busy={busy}
          />
        </>
      ) : (
        <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
          <span>
            {(discovery?.targets.length ?? 0) > 0
              ? t("directFlash.devicesDetected", {
                  count: discovery!.targets.length,
                })
              : t("directFlash.noDevicesDetected")}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2"
            disabled={busy}
            aria-label={t("directFlash.refreshTargets")}
            title={t("directFlash.refreshTargets")}
            onClick={() => void refreshTargets(path, candidate)}
          >
            <RefreshCw aria-hidden="true" size={14} />
          </Button>
        </div>
      )}
    </>
  );

  const selectedTargetForPreview =
    discovery?.targets.find((item) => item.id === selectedTargetId) ?? null;
  const batchTargetsForPreview = (discovery?.targets ?? [])
    .filter((item) => batchIds.includes(item.id))
    .map((item) => ({ id: item.id, label: item.label }));
  const previewPlan =
    resolved?.engine && canFlash
      ? buildFlashRunPlan({
          resolved,
          cachedHit,
          selectedTarget: selectedTargetForPreview,
          selectedTargetId,
          manualPort,
          autoEnterMode,
          mtkRebootMode,
          reset,
          waitAdb,
          autoCapture,
          batchMode,
          batchTargets: batchTargetsForPreview,
          continueOnError,
        })
      : null;

  const activityContent = (
    <CurrentAttemptCard
      flashing={flashing}
      busy={busy}
      canFlash={canFlash}
      stageEvent={stageEvent}
      runPlan={flashing || lastError ? activeRunPlan : previewPlan}
      batchOutcomes={batchOutcomes}
      continueOnError={continueOnError}
      lastResult={lastResult}
      lastBatchResult={lastBatchResult}
      lastError={lastError}
      status={status}
      logs={logs}
      lastAttemptPort={lastAttemptPort}
      lastAttemptTargetLabel={lastAttemptTargetLabel}
      lastLogPath={lastLogPath}
      capturedSerial={capturedSerial}
      postFlashState={postFlashState}
      wipedUserdata={lastAttemptWipedUserdata}
      resolvedFile={resolved?.selectedFile ?? path.trim()}
      onRefreshTargets={() => void refreshTargets(path, candidate)}
      onRetry={() => void handleFlash()}
      onCaptureDevice={onCaptureDevice}
    />
  );

  const flashModeToggle = (
    <div
      className="flash-mode-toggle"
      role="group"
      aria-label={t("directFlash.modeLabel", { defaultValue: "Flashing mode" })}
    >
      <Button
        variant="plain"
        size="plain"
        type="button"
        className="flash-mode-toggle-btn"
        aria-pressed={flashMode === "standard"}
        disabled={flashing}
        onClick={() => setFlashMode("standard")}
      >
        {t("directFlash.mode.standard", { defaultValue: "Standard" })}
      </Button>
      <Button
        variant="plain"
        size="plain"
        type="button"
        className="flash-mode-toggle-btn"
        aria-pressed={flashMode === "expert"}
        disabled={flashing}
        onClick={() => setFlashMode("expert")}
      >
        {t("directFlash.mode.expert", { defaultValue: "Expert" })}
      </Button>
    </div>
  );

  const customPartitionsBadge = isCustomPartitionSubset ? (
    <Badge variant="secondary" className="shrink-0">
      {t("directFlash.partitions.customBadge", {
        selected: selectedPartitions.length,
        total: selectablePartitions.length,
        defaultValue: "Custom: {{selected}}/{{total}} partitions",
      })}
    </Badge>
  ) : null;

  const flashButton = (
    <Button disabled={!canFlash} onClick={() => void handleFlash()}>
      <Zap aria-hidden="true" size={14} />
      {flashing
        ? t("flash.working")
        : batchMode
          ? t("directFlash.flashBatchAction", {
              count: batchIds.length,
            })
          : t("directFlash.flashAction")}
    </Button>
  );

  if (mode === "workspace") {
    return (
      <div
        className={
          open
            ? "window-scroll app-mode-view"
            : "window-scroll app-mode-view is-inactive"
        }
        aria-hidden={!open || undefined}
        inert={!open}
      >
        <main
          id={open ? "main-content" : undefined}
          tabIndex={open ? -1 : undefined}
          className="page-content grid gap-6"
          aria-label={t("directFlash.title")}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="grid gap-1">
              <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
                <Zap aria-hidden="true" size={20} />
                {t("directFlash.title")}
              </h1>
              <p className="text-sm text-muted-foreground">
                {t("directFlash.description")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {flashModeToggle}
              <Button
                variant="outline"
                size="sm"
                disabled={flashing || downloading}
                onClick={() => onOpenChange(false)}
              >
                {t("guide.returnSelfTest")}
              </Button>
            </div>
          </div>

          <div className="direct-flash-grid">
            <div className="grid min-w-0 grid-cols-1 gap-4">
              {setupContent}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/20 px-3.5 py-2.5">
                <span
                  className={
                    !canFlash && !flashing
                      ? "min-w-0 flex-auto basis-52 wrap-anywhere text-xs text-amber-700 dark:text-amber-300"
                      : "min-w-0 flex-auto basis-52 wrap-anywhere text-xs text-muted-foreground"
                  }
                  title={footerHint}
                >
                  {footerHint}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  {customPartitionsBadge}
                  {flashButton}
                </div>
              </div>
            </div>

            <div
              ref={attemptCardRef}
              aria-live="polite"
              aria-atomic="false"
              className="grid min-w-0 grid-cols-1 gap-3 rounded-md border p-3.5"
            >
              <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t("directFlash.attemptTitle")}
              </span>
              {activityContent}
            </div>
          </div>

          {historyContent}
        </main>
      </div>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!flashing && !downloading) onOpenChange(next);
      }}
    >
      <DialogContent className="settings-dialog app-settings-dialog direct-flash-dialog">
        <DialogHeader className="shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2">
              <Zap aria-hidden="true" size={16} />
              {t("directFlash.title")}
            </DialogTitle>
            <div className="flex items-center gap-2">
              {!historyOpen && flashModeToggle}
              <Button
                variant={historyOpen ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={historyOpen}
                disabled={busy}
                onClick={() => setHistoryOpen((current) => !current)}
              >
                <History aria-hidden="true" size={14} />
                {t("directFlash.historyTitle")}
              </Button>
            </div>
          </div>
          <DialogDescription>{t("directFlash.description")}</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain pr-1">
          {historyOpen ? (
            historyContent
          ) : (
            <>
              {setupContent}
              <div ref={attemptCardRef}>{activityContent}</div>
            </>
          )}
        </div>

        <DialogFooter className="shrink-0 flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          {historyOpen ? (
            <span className="min-w-0 flex-1" />
          ) : (
            <span
              className={
                !canFlash && !flashing
                  ? "min-w-0 flex-auto basis-52 wrap-anywhere text-xs text-amber-700 dark:text-amber-300"
                  : "min-w-0 flex-auto basis-52 wrap-anywhere text-xs text-muted-foreground"
              }
              title={footerHint}
            >
              {footerHint}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-2">
            {!historyOpen && customPartitionsBadge}
            <Button
              variant="outline"
              disabled={flashing || downloading}
              onClick={() => onOpenChange(false)}
            >
              {t("settings.close")}
            </Button>
            {historyOpen ? (
              <Button onClick={() => setHistoryOpen(false)}>
                {t("directFlash.backToSetup", {
                  defaultValue: "Back to setup",
                })}
              </Button>
            ) : (
              flashButton
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
