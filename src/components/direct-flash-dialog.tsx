import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  FileArchive,
  FileText,
  FolderOpen,
  History,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Usb,
  XCircle,
  Zap,
} from "lucide-react";
import { readClipboardText, revealPath } from "@/api/shell";
import { desktop } from "@/api/transport";
import {
  cancelFirmwareDownload,
  cancelFlashPrepare,
  clearFlashHistory,
  configureFlashToolPath,
  discoverFlashTargets,
  downloadFirmware,
  enterDownloadMode,
  executeDirectFlash,
  executeDirectFlashBatch,
  firmwareDownloadEnabled,
  getDownloaderConfig,
  listFlashHistory,
  pickFlashPath,
  resolveFirmwareVersion,
  routeFirmwarePath,
  saveDownloaderConfig,
  scanFlashTools,
  type BatchTargetOutcome,
  type BatchTargetSpec,
  type DirectFlashBatchResult,
  type DirectFlashResult,
  type FlashHistoryEntry,
  type FlashProgressEvent,
  type FirmwareDownloadProgress,
  type FirmwarePathRoute,
  type MtkRebootMode,
  type ResolvedFirmware,
  type TargetDiscovery,
} from "@/api/flash";
import { t, type Language } from "@/i18n";
import {
  compactPath,
  formatDownloadPhase,
  formatTransferStats,
  localizeFlashText,
} from "@/selftest/flash-i18n";
import {
  classifyFlashAttempt,
  extractLogPathFromError,
  stripLogPathSuffix,
} from "@/selftest/flash-outcome";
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
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { FirmwareSummaryCard } from "@/components/flash/firmware-summary-card";
import { FlashHistoryPanel } from "@/components/flash/flash-history-panel";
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
}) {
  const [path, setPath] = useState("");
  const [recentPaths, setRecentPaths] = useState<string[]>(loadRecentPaths);
  const [resolving, setResolving] = useState(false);
  const [canDownload, setCanDownload] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [cancellingDownload, setCancellingDownload] = useState(false);
  const [cachedHit, setCachedHit] = useState(false);
  const [downloadProgress, setDownloadProgress] =
    useState<FirmwareDownloadProgress>();
  const [resolved, setResolved] = useState<ResolvedFirmware | null>(null);
  const [candidate, setCandidate] = useState("");
  const [daPath, setDaPath] = useState("");
  const [authPath, setAuthPath] = useState("");
  const [expectedProduct, setExpectedProduct] = useState("");
  const [partition, setPartition] = useState("boot");
  const [discovery, setDiscovery] = useState<TargetDiscovery | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState("auto");
  const [batchMode, setBatchMode] = useState(false);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [continueOnError, setContinueOnError] = useState(true);
  const [batchOutcomes, setBatchOutcomes] = useState<BatchTargetOutcome[]>([]);
  const [manualPort, setManualPort] = useState("");
  const [mtkRebootMode, setMtkRebootMode] =
    useState<MtkRebootMode>("preloader");
  const [reset, setReset] = useState(true);
  const [autoEnterMode, setAutoEnterMode] = useState(true);
  const [waitAdb, setWaitAdb] = useState(false);
  const [autoCapture, setAutoCapture] = useState(false);
  const [flashing, setFlashing] = useState(false);
  const [stageEvent, setStageEvent] = useState<FlashProgressEvent | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [showAllLogs, setShowAllLogs] = useState(false);
  const [inspectError, setInspectError] = useState("");
  const [remoteRoute, setRemoteRoute] = useState<FirmwarePathRoute | null>(
    null,
  );
  const [approvingRoot, setApprovingRoot] = useState(false);
  const [approvedRootBanner, setApprovedRootBanner] = useState(false);
  const [approveRootError, setApproveRootError] = useState("");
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
  const autoStartedSeqRef = useRef(-1);
  const lastInitialKeyRef = useRef<string | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const downloadCancelledRef = useRef(false);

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

  const refreshTargets = useCallback(
    async (
      targetPath?: string,
      selectedCandidate?: string,
    ): Promise<boolean> => {
      if (!desktop()) return false;
      try {
        const result = await discoverFlashTargets(
          targetPath,
          selectedCandidate,
        );
        setDiscovery(result);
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

  const inspect = useCallback(
    async (
      targetPath: string,
      selectedCandidate?: string,
      requestSeq = initialPathSeq,
    ) => {
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      const token = ++inspectTokenRef.current;
      setResolving(true);
      setInspectedState(null);
      setRemoteRoute(null);
      setApprovedRootBanner(false);
      setApproveRootError("");
      setInspectError("");
      setStatus("");
      setCapturedSerial(null);
      try {
        const route = desktop()
          ? await routeFirmwarePath(trimmed).catch(() => undefined)
          : undefined;
        if (token !== inspectTokenRef.current) return;
        if (route && route.action !== "local") {
          setResolved(null);
          setRemoteRoute(route);
          setRecentPaths(saveRecentPath(trimmed));
          return;
        }
        const info = await resolveFirmwareVersion(trimmed, selectedCandidate);
        if (token !== inspectTokenRef.current) return;
        setResolved(info);
        const nextCandidate = selectedCandidate ?? info.selectedFile ?? "";
        setCandidate(nextCandidate);
        setDaPath(info.daPath ?? "");
        setAuthPath(info.authPath ?? "");
        if (info.partitions.length === 1) {
          setPartition(info.partitions[0].partition);
        }
        setRecentPaths(saveRecentPath(trimmed));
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
    [initialPathSeq, refreshTargets],
  );

  useEffect(() => {
    if (!open) return;
    void loadHistoryList();
    const trimmed = initialPath?.trim();
    const initialKey = trimmed ? `${initialPathSeq}:${trimmed}` : null;
    if (trimmed && initialKey !== lastInitialKeyRef.current) {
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
      .catch(() => {
        if (active) setCanDownload(false);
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
    setStatus("");
    setDownloadProgress({ bytes: 0, total: 0, phase: "checking_source" });
    try {
      const downloaded = await downloadFirmware(
        { path: path.trim(), useCache: true },
        setDownloadProgress,
      );
      if (!downloaded) {
        if (downloadCancelledRef.current) {
          setStatus(t("directFlash.downloadCancelled"));
        }
        return;
      }
      setPath(downloaded.path);
      setCandidate("");
      setCachedHit(Boolean(downloaded.cached));
      setDownloadProgress({
        bytes: downloaded.bytes,
        total: downloaded.bytes,
        phase: "inspecting",
      });
      await inspect(downloaded.path, undefined, initialPathSeq);
      if (downloaded.cached) {
        setStatus(
          t("directFlash.cacheHit", {
            file: downloaded.path.split(/[\\/]/).pop() ?? downloaded.path,
          }),
        );
      }
      if (!openRef.current) {
        onBackgroundNotice?.(true, t("directFlash.backgroundDownloadDone"));
      }
    } catch (error) {
      const msg = localizeFlashText(
        error instanceof Error ? error.message : String(error),
      );
      setStatus(msg);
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
    } catch {}
  }

  useEffect(() => {
    if (!open || toolsRevision === 0 || !path.trim()) return;
    void inspect(path, candidate || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolsRevision]);

  async function handleScanTools() {
    setScanningTools(true);
    setStatus("");
    try {
      const result = await scanFlashTools();
      setStatus(
        t("flashTools.scanDone", {
          count: result.found.length,
          saved: result.saved.length,
          method: result.method,
        }),
      );
      if (path.trim()) {
        await inspect(path, candidate || undefined);
      }
    } catch (error) {
      setStatus(
        localizeFlashText(
          error instanceof Error ? error.message : String(error),
        ),
      );
    } finally {
      setScanningTools(false);
    }
  }

  async function handleBrowseTool(pickType: "tool" | "folder") {
    const picked = await pickFlashPath(pickType);
    if (!picked) return;
    setScanningTools(true);
    setStatus("");
    try {
      const result = await configureFlashToolPath(picked);
      setStatus(
        t("flashTools.configured", {
          tools: result.matched
            .map((kind) => t(`flashTools.kind.${kind}`))
            .join(", "),
        }),
      );
      if (path.trim()) {
        await inspect(path, candidate || undefined);
      }
    } catch (error) {
      setStatus(
        localizeFlashText(
          error instanceof Error ? error.message : String(error),
        ),
      );
    } finally {
      setScanningTools(false);
    }
  }

  async function handlePasteLink() {
    try {
      const text = (await readClipboardText()).trim();
      if (!text) return;
      setPath(text);
      await inspect(text);
    } catch {}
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
    setStatus("");
    try {
      const mode = vendor === "MediaTek" ? mtkRebootMode : undefined;
      const sent = await enterDownloadMode(
        serial,
        vendor,
        mode === "manual" ? "preloader" : mode,
        language === "zh-CN",
      );
      if (sent) {
        setStatus(t("directFlash.enterDownloadSent", { serial }));
        window.setTimeout(() => {
          void refreshTargets(path, candidate);
        }, 1500);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleFlash() {
    if (!resolved?.engine) return;
    setFlashing(true);
    setStatus("");
    setLastResult(null);
    setLastBatchResult(null);
    setLastError(null);
    setLastLogPath(null);
    setLogs([]);
    setShowAllLogs(false);
    setStageEvent(null);
    setBatchOutcomes([]);
    setCapturedSerial(null);
    const selectedTarget = discovery?.targets.find(
      (item) => item.id === selectedTargetId,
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
            path: path.trim(),
            ...(candidate && { candidate }),
            targets: specs,
            ...(expectedProduct.trim() && {
              expectedProduct: expectedProduct.trim(),
            }),
            ...(resolved.engine === "fastboot" &&
              resolved.partitions.length === 1 && { partition }),
            ...(daPath.trim() && { daPath: daPath.trim() }),
            ...(authPath.trim() && { authPath: authPath.trim() }),
            reset,
            waitAdb,
            continueOnError,
            mtkRebootMode,
            chinese: language === "zh-CN",
          },
          (event) => {
            setStageEvent(event);
            if (event.logLine) {
              setLogs((current) => [...current.slice(-59), event.logLine!]);
            }
          },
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
          path: path.trim(),
          ...(candidate && { candidate }),
          ...(adbSerial && { adbSerial }),
          ...(fastbootSerial && { fastbootSerial }),
          ...(expectedProduct.trim() && {
            expectedProduct: expectedProduct.trim(),
          }),
          ...(resolved.engine === "fastboot" &&
            resolved.partitions.length === 1 && { partition }),
          ...(port && port > 0 && { port }),
          ...(daPath.trim() && { daPath: daPath.trim() }),
          ...(authPath.trim() && { authPath: authPath.trim() }),
          reset,
          waitAdb,
          mtkRebootMode,
          chinese: language === "zh-CN",
        },
        (event) => {
          setStageEvent(event);
          if (event.logLine) {
            setLogs((current) => [...current.slice(-59), event.logLine!]);
          }
        },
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
        const exitCode = result.processExitCode ?? 0;
        setStatus(
          t("directFlash.completed", {
            file: result.resolvedFile,
            exitCode:
              exitCode < 0 ? `0x${(exitCode >>> 0).toString(16)}` : exitCode,
            writeStatus,
            adbStatus,
            log: result.logPath ?? "—",
          }),
        );
        setLastLogPath(result.logPath ?? null);
        if (result.adbSerial && adbReconnect === "connected") {
          setCapturedSerial(result.adbSerial);
          if (autoCapture && onCaptureDevice) {
            onCaptureDevice(result.adbSerial, result.resolvedFile);
          }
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
    }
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
          : !targetReady
            ? batchMode
              ? t("directFlash.footer.selectBatchTargets")
              : t("directFlash.footer.selectTarget")
            : batchMode
              ? t("directFlash.footer.readyBatch", {
                  file: compactPath(resolved.selectedFile ?? path.trim(), 28),
                  count: batchIds.length,
                })
              : t("directFlash.footer.ready", {
                  file: compactPath(resolved.selectedFile ?? path.trim(), 28),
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
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="direct-flash-path" className="text-sm font-medium">
            {t("directFlash.pathLabel")}
          </label>
          <div className="flex flex-wrap items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={busy}
              onClick={() => void handlePasteLink()}
            >
              <ClipboardPaste aria-hidden="true" size={13} />
              {t("directFlash.pasteLink")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={busy}
              onClick={() => void handleBrowse("file")}
            >
              <FileArchive aria-hidden="true" size={13} />
              {t("directFlash.browseFile")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={busy}
              onClick={() => void handleBrowse("folder")}
            >
              <FolderOpen aria-hidden="true" size={13} />
              {t("directFlash.browseFolder")}
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Input
            id="direct-flash-path"
            className="min-w-[220px] flex-1"
            value={path}
            placeholder={t("directFlash.pathPlaceholder")}
            disabled={busy}
            onChange={(event) => {
              setPath(event.target.value);
              setResolved(null);
              setInspectedState(null);
              setRemoteRoute(null);
              setApprovedRootBanner(false);
              setApproveRootError("");
              setCandidate("");
              setCachedHit(false);
              setInspectError("");
              setStatus("");
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) {
                return;
              }
              if (event.key === "Enter" && !busy && path.trim()) {
                event.preventDefault();
                void inspect(path);
              }
            }}
          />
          <Button
            variant="outline"
            disabled={busy || !path.trim()}
            onClick={() => void inspect(path)}
          >
            {t("directFlash.inspect")}
          </Button>
        </div>
        {inspectError && (
          <p
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive break-words"
          >
            {inspectError}
          </p>
        )}
        {remoteRoute?.action === "remote_download" && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
            <div className="grid min-w-0 flex-1 gap-1">
              {approvedRootBanner && (
                <span className="font-medium text-emerald-700 dark:text-emerald-400">
                  {t("directFlash.trustFolder.added")}
                </span>
              )}
              <span className="min-w-0 break-words text-muted-foreground">
                {t("directFlash.route.downloadReady", {
                  root: remoteRoute.matchedRoot ?? "",
                })}
              </span>
            </div>
            <Button
              variant="default"
              size="sm"
              disabled={busy}
              onClick={() => void downloadAndInspect()}
            >
              <Download aria-hidden="true" size={14} />
              {t("directFlash.downloadAndInspect")}
            </Button>
          </div>
        )}
        {remoteRoute?.action === "remote_directory" && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
            <span className="min-w-0 flex-1 break-words text-muted-foreground">
              {t("directFlash.route.directoryHint")}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void handleBrowse("file")}
            >
              <FileArchive aria-hidden="true" size={14} />
              {t("directFlash.browseFile")}
            </Button>
          </div>
        )}
        {remoteRoute?.action === "remote_unconfigured" &&
          (remoteRoute.reason === "no_roots_configured" ||
            remoteRoute.reason === "unapproved_root") &&
          remoteRoute.suggestedRoot && (
            <div className="grid gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5 text-xs">
              <p className="font-medium">
                {t("directFlash.trustFolder.title")}
              </p>
              <code
                className="min-w-0 max-w-full truncate rounded bg-muted px-2 py-1 font-mono"
                title={remoteRoute.suggestedRoot}
              >
                {compactPath(remoteRoute.suggestedRoot, 64)}
              </code>
              <p className="text-muted-foreground">
                {t("directFlash.trustFolder.body")}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="default"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void handleApproveSuggestedRoot(remoteRoute.suggestedRoot!)
                  }
                >
                  {t("directFlash.trustFolder.add")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setRemoteRoute(null);
                    setApproveRootError("");
                  }}
                >
                  {t("directFlash.trustFolder.cancel")}
                </Button>
                {approveRootError && (
                  <span className="min-w-0 flex-1 break-words text-destructive">
                    {approveRootError}
                  </span>
                )}
              </div>
            </div>
          )}
        {remoteRoute?.action === "remote_unconfigured" &&
          !(
            (remoteRoute.reason === "no_roots_configured" ||
              remoteRoute.reason === "unapproved_root") &&
            remoteRoute.suggestedRoot
          ) && (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive break-words"
            >
              {remoteRoute.reason === "missing_python"
                ? t("directFlash.route.missingPython", {
                    root: remoteRoute.matchedRoot ?? "",
                  })
                : remoteRoute.reason === "no_roots_configured"
                  ? t("directFlash.route.noRootsConfigured")
                  : t("directFlash.route.unapprovedRoot")}
            </p>
          )}
        {!remoteRoute && showDownload && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
            <span className="text-muted-foreground">
              {t("directFlash.downloadCacheHint")}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void downloadAndInspect()}
            >
              <Download aria-hidden="true" size={14} />
              {t("directFlash.downloadAndInspect")}
            </Button>
          </div>
        )}
        {downloadProgress && (
          <div className="grid gap-1.5 rounded-md border p-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span role="status" className="font-medium">
                {formatDownloadPhase(downloadProgress)}
              </span>
              <div className="flex items-center gap-2">
                {downloadProgress.total > 0 &&
                  downloadProgress.phase !== "checking_source" &&
                  downloadProgress.phase !== "inspecting" && (
                    <span className="font-mono text-muted-foreground">
                      {(downloadProgress.bytes / (1024 * 1024)).toFixed(1)} /{" "}
                      {(downloadProgress.total / (1024 * 1024)).toFixed(1)} MB
                      {(() => {
                        const stats = formatTransferStats(
                          downloadProgress.bytesPerSec,
                          downloadProgress.etaSeconds,
                        );
                        return stats ? ` · ${stats}` : "";
                      })()}
                    </span>
                  )}
                {downloading && downloadProgress.phase !== "inspecting" && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    disabled={cancellingDownload}
                    onClick={() => void handleCancelDownload()}
                  >
                    {cancellingDownload
                      ? t("directFlash.cancellingDownload")
                      : t("directFlash.cancelDownload")}
                  </Button>
                )}
              </div>
            </div>
            {downloadProgress.total > 0 &&
              downloadProgress.phase !== "checking_source" &&
              downloadProgress.phase !== "inspecting" && (
                <Progress
                  value={Math.floor(
                    (downloadProgress.bytes /
                      Math.max(1, downloadProgress.total)) *
                      100,
                  )}
                  className="h-1.5"
                />
              )}
          </div>
        )}
        {!resolved && recentPaths.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">
              {t("directFlash.recent")}:
            </span>
            {recentPaths.slice(0, 3).map((recent) => (
              <Button
                key={recent}
                variant="ghost"
                size="sm"
                className="h-6 max-w-64 truncate px-2 text-xs"
                disabled={busy}
                title={recent}
                onClick={() => {
                  setPath(recent);
                  void inspect(recent);
                }}
              >
                {compactPath(recent, 36)}
              </Button>
            ))}
          </div>
        )}
      </div>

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
            cachedHit={cachedHit}
            busy={busy}
          />

          <TargetSelector
            discovery={discovery}
            selectedTargetId={selectedTargetId}
            onSelectTargetId={setSelectedTargetId}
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
            onManualPortChange={setManualPort}
            showMtkRebootMode={
              resolved.engine === "mtk_v5" || resolved.engine === "mtk_v6"
            }
            mtkRebootMode={mtkRebootMode}
            onMtkRebootModeChange={setMtkRebootMode}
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

  const attempt = classifyFlashAttempt({
    flashing,
    stageEvent,
    result: lastResult,
    error: lastError,
    logs,
    port: lastAttemptPort,
    targetLabel: lastAttemptTargetLabel,
  });
  const effectiveLogPath = lastLogPath ?? attempt.logPath;

  const runningPhaseHeadline = (() => {
    switch (attempt.activePhaseIndex) {
      case 0:
        if (
          stageEvent?.stage === "waiting_port" ||
          stageEvent?.stage === "rebooting"
        ) {
          return attempt.portLabel
            ? t("directFlash.phase.waitingPort", { port: attempt.portLabel })
            : t("directFlash.phase.waitingPortGeneric");
        }
        return t("directFlash.phase.preparing");
      case 1:
        return t("directFlash.phase.connecting");
      case 2:
        return t("directFlash.phase.writing");
      default:
        return t("directFlash.phase.checkingAndroid");
    }
  })();

  const phaseLabels = [
    attempt.portLabel
      ? t("directFlash.phase.waitingPort", { port: attempt.portLabel })
      : t("directFlash.phase.waitingPortGeneric"),
    t("directFlash.phase.connecting"),
    t("directFlash.phase.writing"),
    t("directFlash.phase.checkingAndroid"),
  ];

  const writeConfirmation = lastResult
    ? (lastResult.writeConfirmation ??
      (lastResult.verified ? "confirmed" : "unverified"))
    : null;
  const adbReconnect = lastResult
    ? (lastResult.adbReconnect ??
      (lastResult.adbSerial ? "connected" : "skipped"))
    : null;
  const adbConnectedDetail = lastResult
    ? [
        lastResult.adbSerial ?? "—",
        typeof lastResult.adbBootCompleted === "boolean"
          ? t(
              lastResult.adbBootCompleted
                ? "directFlash.adbReconnect.booted"
                : "directFlash.adbReconnect.booting",
            )
          : null,
        lastResult.adbBuildId ?? null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const technicalDetailsBlock =
    attempt.errorCode || effectiveLogPath || logs.length > 0 || lastResult ? (
      <details className="rounded-md border bg-muted/20 px-3 py-2 text-xs">
        <summary className="cursor-pointer select-none font-medium">
          {t("directFlash.technicalDetails")}
        </summary>
        <div className="mt-2.5 grid gap-2">
          {attempt.errorCode && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">
                {t("directFlash.errorCodeLabel")}:
              </span>
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono">
                {attempt.errorCode}
              </code>
            </div>
          )}
          {lastResult && (
            <div className="text-muted-foreground">
              {lastResult.resolvedFile} · Exit{" "}
              {(() => {
                const code = lastResult.processExitCode ?? 0;
                return code < 0 ? `0x${(code >>> 0).toString(16)}` : code;
              })()}
            </div>
          )}
          {effectiveLogPath && (
            <div className="break-all font-mono text-[11px] text-muted-foreground">
              {t("directFlash.logPathLabel")}: {effectiveLogPath}
            </div>
          )}
          {logs.length > 0 && (
            <div className="grid gap-1.5">
              {logs.length > 40 && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowAllLogs((current) => !current)}
                  >
                    {showAllLogs
                      ? t("directFlash.showRecentLogs", { count: 40 })
                      : t("directFlash.showAllLogs", { count: logs.length })}
                  </Button>
                </div>
              )}
              <pre
                role="log"
                aria-label={t("vendorFlash.log")}
                className="overflow-x-auto rounded-md border bg-muted/40 p-2 text-xs whitespace-pre-wrap break-words"
              >
                {(showAllLogs ? logs : logs.slice(-40)).join("\n")}
              </pre>
            </div>
          )}
        </div>
      </details>
    ) : null;

  const activityContent = (
    <div className="grid gap-3">
      {attempt.kind === "running" && (
        <div className="grid gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Zap aria-hidden="true" size={16} className="text-primary" />
              {runningPhaseHeadline}
            </h2>
            {(() => {
              const stats = formatTransferStats(
                stageEvent?.bytesPerSec,
                stageEvent?.etaSeconds,
              );
              return stats ? (
                <span className="font-mono text-xs text-muted-foreground">
                  {stats}
                </span>
              ) : null;
            })()}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {phaseLabels.map((label, idx) => (
              <Badge
                key={label}
                variant={
                  idx === attempt.activePhaseIndex
                    ? "default"
                    : idx < attempt.activePhaseIndex
                      ? "secondary"
                      : "outline"
                }
              >
                {label}
              </Badge>
            ))}
          </div>
          {stageEvent && (
            <p
              className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]"
              role="status"
            >
              {stageEvent.targetIndex && stageEvent.targetTotal
                ? `[${stageEvent.targetIndex}/${stageEvent.targetTotal}] `
                : ""}
              {localizeFlashText(stageEvent.message)}
            </p>
          )}
          {stageEvent?.percent !== null &&
            stageEvent?.percent !== undefined && (
              <Progress value={stageEvent.percent} />
            )}
          {(stageEvent?.stage === "staging" ||
            stageEvent?.stage === "extracting") && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void cancelFlashPrepare()}
              >
                {t("directFlash.cancelPrepare")}
              </Button>
            </div>
          )}
        </div>
      )}

      {attempt.kind === "port_not_detected" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-amber-700 dark:text-amber-300">
            <Usb aria-hidden="true" size={16} />
            {t("directFlash.outcome.portNotDetected")}
          </h2>
          <p className="text-sm text-muted-foreground" role="status">
            {attempt.waitSeconds && attempt.portLabel
              ? t("directFlash.outcome.portNotDetectedDetail", {
                  seconds: attempt.waitSeconds,
                  port: attempt.portLabel,
                })
              : t("directFlash.outcome.portNotDetectedGeneric")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void refreshTargets(path, candidate)}
            >
              <RefreshCw aria-hidden="true" size={14} />
              {t("directFlash.action.refreshPorts")}
            </Button>
            {canFlash && (
              <Button size="sm" onClick={() => void handleFlash()}>
                <RotateCcw aria-hidden="true" size={14} />
                {t("directFlash.action.retry")}
              </Button>
            )}
            {effectiveLogPath && desktop() && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void revealPath(effectiveLogPath)}
              >
                <FileText aria-hidden="true" size={14} />
                {t("directFlash.openLog")}
              </Button>
            )}
          </div>
        </div>
      )}

      {attempt.kind === "handshake_failed" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-destructive">
            <XCircle aria-hidden="true" size={16} />
            {attempt.portLabel
              ? t("directFlash.outcome.handshakeFailedWithPort", {
                  port: attempt.portLabel,
                })
              : t("directFlash.outcome.handshakeFailed")}
          </h2>
          <div
            className="grid gap-0.5 text-sm text-muted-foreground"
            role="status"
          >
            {(attempt.isPreloader || attempt.portLabel) && (
              <p>
                {[
                  attempt.isPreloader ? "MediaTek PreLoader" : null,
                  attempt.portLabel,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            <p>{t("directFlash.outcome.noPartitionsWritten")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void refreshTargets(path, candidate)}
            >
              <RefreshCw aria-hidden="true" size={14} />
              {t("directFlash.action.refreshPorts")}
            </Button>
            {canFlash && (
              <Button size="sm" onClick={() => void handleFlash()}>
                <RotateCcw aria-hidden="true" size={14} />
                {t("directFlash.action.retry")}
              </Button>
            )}
            {effectiveLogPath && desktop() && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void revealPath(effectiveLogPath)}
              >
                <FileText aria-hidden="true" size={14} />
                {t("directFlash.openLog")}
              </Button>
            )}
          </div>
        </div>
      )}

      {attempt.kind === "cancelled" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <AlertTriangle
              aria-hidden="true"
              size={16}
              className="text-muted-foreground"
            />
            {t("directFlash.outcome.cancelled")}
          </h2>
          <p className="text-sm text-muted-foreground" role="status">
            {t("directFlash.outcome.noPartitionsWritten")}
          </p>
          {canFlash && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => void handleFlash()}>
                <RotateCcw aria-hidden="true" size={14} />
                {t("directFlash.action.retry")}
              </Button>
            </div>
          )}
        </div>
      )}

      {attempt.kind === "prewrite_blocked" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-amber-700 dark:text-amber-300">
            <AlertTriangle aria-hidden="true" size={16} />
            {t("directFlash.outcome.prewriteBlocked")}
          </h2>
          <div
            className="grid gap-0.5 text-sm text-muted-foreground"
            role="status"
          >
            <p className="whitespace-pre-wrap break-words">
              {stripLogPathSuffix(lastError ?? status)}
            </p>
            <p>{t("directFlash.outcome.noPartitionsWritten")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void refreshTargets(path, candidate)}
            >
              <RefreshCw aria-hidden="true" size={14} />
              {t("directFlash.action.refreshPorts")}
            </Button>
            {canFlash && (
              <Button size="sm" onClick={() => void handleFlash()}>
                <RotateCcw aria-hidden="true" size={14} />
                {t("directFlash.action.retry")}
              </Button>
            )}
          </div>
        </div>
      )}

      {attempt.kind === "write_unknown" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-amber-700 dark:text-amber-300">
            <AlertTriangle aria-hidden="true" size={16} />
            {t("directFlash.outcome.writeUnknown")}
          </h2>
          <div
            className="grid gap-0.5 text-sm text-muted-foreground"
            role="status"
          >
            <p className="whitespace-pre-wrap break-words">
              {stripLogPathSuffix(lastError ?? status)}
            </p>
            <p>{t("directFlash.outcome.writeUnknownHint")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void refreshTargets(path, candidate)}
            >
              <RefreshCw aria-hidden="true" size={14} />
              {t("directFlash.action.refreshPorts")}
            </Button>
            {canFlash && (
              <Button size="sm" onClick={() => void handleFlash()}>
                <RotateCcw aria-hidden="true" size={14} />
                {t("directFlash.action.retry")}
              </Button>
            )}
            {effectiveLogPath && desktop() && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void revealPath(effectiveLogPath)}
              >
                <FileText aria-hidden="true" size={14} />
                {t("directFlash.openLog")}
              </Button>
            )}
          </div>
        </div>
      )}

      {attempt.kind === "failed" && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-destructive">
            <XCircle aria-hidden="true" size={16} />
            {t("directFlash.outcome.flashFailed")}
          </h2>
          <p
            className="whitespace-pre-wrap break-words text-sm text-muted-foreground"
            role="status"
          >
            {stripLogPathSuffix(lastError ?? status)}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void refreshTargets(path, candidate)}
            >
              <RefreshCw aria-hidden="true" size={14} />
              {t("directFlash.action.refreshPorts")}
            </Button>
            {canFlash && (
              <Button size="sm" onClick={() => void handleFlash()}>
                <RotateCcw aria-hidden="true" size={14} />
                {t("directFlash.action.retry")}
              </Button>
            )}
            {effectiveLogPath && desktop() && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void revealPath(effectiveLogPath)}
              >
                <FileText aria-hidden="true" size={14} />
                {t("directFlash.openLog")}
              </Button>
            )}
          </div>
        </div>
      )}

      {attempt.kind === "written" &&
        lastResult &&
        writeConfirmation &&
        adbReconnect && (
          <div className="grid gap-2.5">
            <h2 className="flex items-center gap-2 text-base font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 aria-hidden="true" size={16} />
              {t("directFlash.outcome.firmwareWritten")}
            </h2>
            <div className="grid gap-1.5 rounded-md border bg-muted/20 p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("directFlash.result.firmwareWriteLabel")}
                </span>
                <span className="font-medium">
                  {t(`directFlash.writeConfirmation.${writeConfirmation}`)}
                  {attempt.portLabel ? ` · ${attempt.portLabel}` : ""}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("directFlash.result.androidReconnectLabel")}
                </span>
                <span
                  className={
                    adbReconnect === "unauthorized"
                      ? "font-medium text-amber-700 dark:text-amber-300"
                      : "font-medium"
                  }
                >
                  {adbReconnect === "connected"
                    ? adbConnectedDetail
                    : adbReconnect === "unauthorized"
                      ? `${t("directFlash.result.approveUsbDebugging")}${
                          lastResult.adbSerial
                            ? ` (${lastResult.adbSerial})`
                            : ""
                        }`
                      : t("directFlash.result.bootUnverified")}
                </span>
              </div>
            </div>
            <p className="sr-only" role="status">
              {status}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {adbReconnect !== "connected" && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void refreshTargets(path, candidate)}
                >
                  <RefreshCw aria-hidden="true" size={14} />
                  {t("directFlash.action.checkAdb")}
                </Button>
              )}
              {capturedSerial && onCaptureDevice && (
                <Button
                  size="sm"
                  onClick={() =>
                    onCaptureDevice(
                      capturedSerial,
                      resolved?.selectedFile ?? path.trim(),
                    )
                  }
                >
                  <Smartphone aria-hidden="true" size={14} />
                  {t("directFlash.captureNow")}
                </Button>
              )}
              {effectiveLogPath && desktop() && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void revealPath(effectiveLogPath)}
                >
                  <FileText aria-hidden="true" size={14} />
                  {t("directFlash.openLog")}
                </Button>
              )}
            </div>
          </div>
        )}

      {attempt.kind === "idle" && lastBatchResult && (
        <div className="grid gap-2.5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            {lastBatchResult.failed === 0 ? (
              <CheckCircle2
                aria-hidden="true"
                size={16}
                className="text-emerald-700 dark:text-emerald-300"
              />
            ) : (
              <AlertTriangle
                aria-hidden="true"
                size={16}
                className="text-amber-700 dark:text-amber-300"
              />
            )}
            {t("directFlash.outcome.batchFinished", {
              passed: lastBatchResult.passed,
              failed: lastBatchResult.failed,
            })}
          </h2>
          <p className="sr-only" role="status">
            {status}
          </p>
          <div className="divide-y rounded-md border bg-muted/20 text-xs">
            {lastBatchResult.outcomes.map((item) => {
              const itemLogPath =
                item.result?.logPath ?? extractLogPathFromError(item.error);
              return (
                <div
                  key={item.targetId}
                  className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2"
                >
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={
                          item.status === "passed" ? "default" : "destructive"
                        }
                      >
                        {t(
                          item.status === "passed"
                            ? "directFlash.historyPassed"
                            : "directFlash.historyFailed",
                        )}
                      </Badge>
                      <span className="font-medium">{item.targetLabel}</span>
                    </div>
                    {item.error && (
                      <span className="break-words text-muted-foreground">
                        {stripLogPathSuffix(localizeFlashText(item.error))}
                      </span>
                    )}
                  </div>
                  {itemLogPath && desktop() && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 shrink-0 px-2 text-xs"
                      onClick={() => void revealPath(itemLogPath)}
                    >
                      <FileText aria-hidden="true" size={12} />
                      {t("directFlash.openLog")}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {attempt.kind === "idle" && !lastBatchResult && status && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="whitespace-pre-wrap break-all text-sm">
            {status}
          </p>
          {effectiveLogPath && desktop() && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void revealPath(effectiveLogPath)}
            >
              <FileText aria-hidden="true" size={14} />
              {t("directFlash.openLog")}
            </Button>
          )}
        </div>
      )}

      {attempt.kind === "idle" && !lastBatchResult && !status && (
        <div className="grid gap-1">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <AlertTriangle
              aria-hidden="true"
              size={14}
              className="text-muted-foreground"
            />
            {t("directFlash.attemptIdleHeadline")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t("directFlash.attemptIdleDetail")}
          </p>
        </div>
      )}

      {technicalDetailsBlock}
    </div>
  );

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
            <Button
              variant="outline"
              size="sm"
              disabled={flashing || downloading}
              onClick={() => onOpenChange(false)}
            >
              {t("guide.returnSelfTest")}
            </Button>
          </div>

          <div className="direct-flash-grid">
            <div className="grid min-w-0 grid-cols-1 gap-4">
              {setupContent}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/20 px-3.5 py-2.5">
                <span
                  className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                  title={footerHint}
                >
                  {footerHint}
                </span>
                {flashButton}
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
          <div className="flex items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2">
              <Zap aria-hidden="true" size={16} />
              {t("directFlash.title")}
            </DialogTitle>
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
          <DialogDescription>{t("directFlash.description")}</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain pr-1">
          {historyOpen ? (
            historyContent
          ) : (
            <>
              {setupContent}
              {activityContent}
            </>
          )}
        </div>

        <DialogFooter className="shrink-0 flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          <span
            className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            title={footerHint}
          >
            {footerHint}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              disabled={flashing || downloading}
              onClick={() => onOpenChange(false)}
            >
              {t("settings.close")}
            </Button>
            {flashButton}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
