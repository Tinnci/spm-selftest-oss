import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Layers,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  GitCompare,
  LayoutGrid,
  Lock,
  Pin,
  ShieldCheck,
  Trash2,
  Unlock,
  X,
  XCircle,
  Zap,
} from "lucide-react";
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
import { ElevatedConfirm } from "@/components/elevated-confirm";
import { EmptyState } from "@/components/empty-state";
import { ReviewDialog } from "@/components/review-dialog";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { appendAppLog } from "@/api/shell";
import { formatErrorMessage } from "@/api/transport";
import {
  ContextMenuProvider,
  useHasContextMenuProvider,
  type ContextAction,
} from "./components/context-menu";
import { PerfProfiler } from "@/perf/PerfProfiler";
import { SelfTestWorkspace } from "./components/self-test/workspace";
import { PreflightPanel } from "./components/self-test/preflight-panel";
import { CollectionDialog } from "./components/self-test/collection-dialog";
import {
  ChecksPanel,
  type ChecksPanelHandle,
} from "./components/self-test/checks-panel";
import { DiffPanel } from "./components/self-test/diff-panel";
import { isFrozenCddProp } from "./selftest/cdd-taxonomy";
import { CddProgressiveView } from "./components/self-test/cdd-progressive-view";
import { LauncherLayoutPanel } from "./components/self-test/launcher-panel";
import {
  ScrollableTabs,
  type ScrollableTabItem,
} from "@/components/ui/scrollable-tabs";
import { DrmPanel } from "./components/self-test/drm-panel";
import { FilterableMonoList } from "./components/self-test/filterable-mono-list";
import { HardwarePanel } from "./components/self-test/hardware-panel";
import { KeyValueList } from "./components/self-test/key-value-list";
import { RecordDetailHeader } from "./components/self-test/record-detail-header";
import {
  RecordMetaForm,
  UnsavedSwitchDialog,
} from "./components/self-test/record-meta-form";
import { RecordSidebar } from "./components/self-test/record-sidebar";
import { RulesRefreshDialog } from "./components/self-test/rules-refresh-dialog";
import { ShortcutsDialog } from "./components/shortcuts-dialog";
import { useCopyWithToast } from "./hooks/useCopyWithToast";
import { useRecordMetaEditor } from "./hooks/useRecordMetaEditor";
import { useSelfTestCollection } from "./hooks/useSelfTestCollection";
import { useSelfTestDiffFilters } from "./hooks/useSelfTestDiffFilters";
import { useSelfTestShortcuts } from "./hooks/useSelfTestShortcuts";
import type { HostPerfTier } from "./api/host_perf";
import {
  CURRENT_CHECK_RULES_VERSION,
  type ExportEncoding,
  type LauncherLayout,
  type MadaLockScope,
  type PreviewOutdatedResult,
  type ReviewPlan,
  type SelfTestCheck,
  type SelfTestDiff,
  type SelfTestExportFormat,
  type SelfTestRecord,
  type SelfTestSummary,
} from "./api/self_test";
import {
  SelfTestProvider,
  useSelfTestHost,
  type SelfTestHostAdapter,
} from "./selftest/host-context";
import { locale, t } from "./i18n";
import {
  DEFAULT_RECORD_TAGS,
  DEFAULT_XLSX,
  type RecordTagVisibility,
  type XlsxPreferences,
  type savePreferences,
} from "./preferences";
import {
  CDD_PROP_FIELD_FALLBACK,
  FIELD_ORDER,
  OPTIONAL_EMPTY_FIELDS,
  collectBaseOsReferencedIds,
  diffMarkdown,
  findBaseOsPromotionCandidate,
  formatPageSizeValue,
  complianceCandidates,
  pickSmartBaseline,
  recordMarkdown,
} from "./selftest/report";
import { errorText } from "./selftest/errors";
import { groupedChecks, vendorBootBackupCheck } from "./selftest/checks";
import {
  resolveCheckNavigation,
  type DiffJumpTarget,
} from "./selftest/check-navigation";
import { patchCountdown } from "./selftest/date";
import { formatRecordPrimaryLabel } from "./selftest/record-identity";
import { useRecordBrowser } from "./hooks/useRecordBrowser";

type DetailTab =
  | "preflight"
  | "gms"
  | "drm"
  | "hardware"
  | "packages"
  | "features"
  | "launcher"
  | "diff";

const VALID_TABS = new Set<DetailTab>([
  "gms",
  "drm",
  "hardware",
  "packages",
  "features",
  "launcher",
  "diff",
]);

export interface SelfTestDetailHeaderContext {
  record: SelfTestRecord;
  plan: ReviewPlan | null;
  baseline: SelfTestSummary | null;
  diff: SelfTestDiff | null;
  records: SelfTestSummary[];
}

export interface SelfTestBulkActionsContext {
  selectedIds: string[];
  records: SelfTestSummary[];
}

export interface SelfTestPageProps {
  active?: boolean;
  perfTier?: HostPerfTier;
  onActivity?: (busy: boolean) => void;
  recordTags?: RecordTagVisibility;
  xlsx?: XlsxPreferences;
  pinnedIds?: string[];
  lastDetailTab?: string;
  diffChangedOnly?: boolean;
  sidebarDensity?: "comfortable" | "compact";
  onPreferencesChange?: typeof savePreferences;
  shortcutsOpen?: boolean;
  onShortcutsOpenChange?: (open: boolean) => void;
  onImportBackup?: () => void;
  onOpenDirectFlash?: () => void;
  flashingBusy?: boolean;
  captureRequest?: { serial: string; note?: string; id: number } | null;
  refreshKey?: number;
  renderDetailHeaderActions?: (ctx: SelfTestDetailHeaderContext) => ReactNode;
  renderBulkActions?: (ctx: SelfTestBulkActionsContext) => ReactNode;
  extraRecordContextActions?: (record: SelfTestSummary) => ContextAction[];
}

export const SelfTestPage = memo(function SelfTestPage({
  active = true,
  perfTier = "normal",
  onActivity,
  recordTags = DEFAULT_RECORD_TAGS,
  xlsx = DEFAULT_XLSX,
  pinnedIds: controlledPinnedIds,
  lastDetailTab = "gms",
  diffChangedOnly: controlledChangedOnly,
  sidebarDensity: controlledDensity,
  onPreferencesChange,
  shortcutsOpen: controlledShortcutsOpen,
  onShortcutsOpenChange,
  onImportBackup,
  onOpenDirectFlash,
  flashingBusy = false,
  captureRequest,
  refreshKey = 0,
  renderDetailHeaderActions,
  renderBulkActions,
  extraRecordContextActions,
}: SelfTestPageProps) {
  useTranslation();
  const toast = useToast();
  const copyWithToast = useCopyWithToast();
  const { client, transport, revealPath } = useSelfTestHost();
  const isDesktop = transport.isDesktop;
  const [error, setError] = useState("");
  const [localPinnedIds, setLocalPinnedIds] = useState<string[]>(
    controlledPinnedIds ?? [],
  );
  const pinnedIds = controlledPinnedIds ?? localPinnedIds;
  const [localChangedOnly, setLocalChangedOnly] = useState(
    controlledChangedOnly ?? false,
  );
  const diffChangedOnly = controlledChangedOnly ?? localChangedOnly;
  const [localDensity, setLocalDensity] = useState<"comfortable" | "compact">(
    controlledDensity ?? "comfortable",
  );
  const sidebarDensity = controlledDensity ?? localDensity;
  const [localShortcutsOpen, setLocalShortcutsOpen] = useState(false);
  const shortcutsOpen = controlledShortcutsOpen ?? localShortcutsOpen;
  const setShortcutsOpen = onShortcutsOpenChange ?? setLocalShortcutsOpen;

  const [records, setRecords] = useState<SelfTestSummary[]>([]);
  const {
    recordQuery,
    setRecordQuery,
    recordSort,
    setRecordSort,
    selectedIds,
    setSelectedIds,
    typeFilter,
    setTypeFilter,
    resultFilter,
    setResultFilter,
    reviewFilter,
    setReviewFilter,
    modelFilter,
    setModelFilter,
    availableModels,
    filteredRecords,
    recordGroups,
    toggleSelected,
    toggleSelectAll,
    clearFilters,
    restoreFilters,
  } = useRecordBrowser(records, pinnedIds);
  const checksRef = useRef<ChecksPanelHandle>(null);
  const recordTitleRef = useRef<HTMLHeadingElement>(null);
  const focusAfterCapture = useRef(false);
  const [capturedId, setCapturedId] = useState<string>();

  const [fieldTarget, setFieldTarget] = useState<{
    key: string;
    recordId: string;
    nonce: number;
  }>();
  const [diffJumpTarget, setDiffJumpTarget] = useState<DiffJumpTarget | null>(
    null,
  );
  const [gmsCddPropTarget, setGmsCddPropTarget] = useState<{
    prop: string;
    recordId: string;
    nonce: number;
  } | null>(null);
  const [gmsCddOpen, setGmsCddOpen] = useState(false);
  const [gmsCddFrozenOnly, setGmsCddFrozenOnly] = useState(false);
  const gmsCddWrapRef = useRef<HTMLDetailsElement>(null);
  const [headerBaselineTarget, setHeaderBaselineTarget] = useState<{
    recordId: string;
    nonce: number;
  } | null>(null);
  const [sidebarJumpTarget, setSidebarJumpTarget] = useState<{
    ids: string[];
    nonce: number;
  } | null>(null);
  const [metaTestTypeTarget, setMetaTestTypeTarget] = useState<{
    recordId: string;
    nonce: number;
  } | null>(null);
  const jumpNonceRef = useRef(0);
  const checkFieldRef = useRef<HTMLDivElement>(null);
  const baselineBtnRef = useRef<HTMLButtonElement>(null);
  const testTypeSelectRef = useRef<HTMLSelectElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const openSeqRef = useRef(0);
  const navHistoryRef = useRef<{ stack: string[]; index: number }>({
    stack: [],
    index: -1,
  });
  const renameTimerRef = useRef<number | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SelfTestRecord | null>(null);
  const recordsRef = useRef<SelfTestSummary[]>([]);
  recordsRef.current = records;
  const pendingSwitchHistoryIndexRef = useRef<number | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const detailIdRef = useRef<string | null>(null);
  detailIdRef.current = detail?.id ?? null;
  const [requestedTab, setDetailTab] = useState<DetailTab>(() =>
    VALID_TABS.has(lastDetailTab as DetailTab)
      ? (lastDetailTab as DetailTab)
      : "gms",
  );
  const detailTab =
    (requestedTab === "preflight" && !detail?.preflight) ||
    (detail?.preflight &&
      (requestedTab === "launcher" || requestedTab === "drm")) ||
    (requestedTab === "hardware" && !detail?.hardware)
      ? "gms"
      : requestedTab;
  const selectDetailTab = (next: DetailTab) => {
    setDetailTab(next);
    if (next !== "preflight") onPreferencesChange?.({ lastDetailTab: next });
  };
  const togglePin = (id: string) => {
    const next = pinnedIds.includes(id)
      ? pinnedIds.filter((item) => item !== id)
      : [...pinnedIds, id];
    setLocalPinnedIds(next);
    onPreferencesChange?.({ pinnedIds: next });
    toast.info(
      t(next.includes(id) ? "selftest.pinnedToast" : "selftest.unpinnedToast"),
    );
  };
  const toggleChangedOnly = () => {
    const next = !diffChangedOnly;
    setLocalChangedOnly(next);
    onPreferencesChange?.({ diffChangedOnly: next });
  };
  const toggleDensity = () => {
    const next = sidebarDensity === "compact" ? "comfortable" : "compact";
    setLocalDensity(next);
    onPreferencesChange?.({ sidebarDensity: next });
  };
  const handleClearFilters = () => {
    const prev = clearFilters();
    if (!prev) return;
    toast.info(t("selftest.filtersCleared"), {
      timeout: 5000,
      action: {
        label: t("selftest.undo"),
        onClick: () => restoreFilters(prev),
      },
    });
  };
  const [listFilter, setListFilter] = useState("");
  const [loadingRecords, setLoadingRecords] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [dismissedCollectionError, setDismissedCollectionError] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{
    ids: string[];
    label: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [previewChecks, setPreviewChecks] = useState<{
    recordId: string;
    checks: SelfTestCheck[];
  } | null>(null);
  const [loadingRulePreview, setLoadingRulePreview] = useState(false);
  const [rulesDialogOpen, setRulesDialogOpen] = useState(false);
  const [rulesPreviewLoading, setRulesPreviewLoading] = useState(false);
  const [rulesPreview, setRulesPreview] =
    useState<PreviewOutdatedResult | null>(null);
  const [applyingRulesUpdate, setApplyingRulesUpdate] = useState(false);
  const [liveLauncher, setLiveLauncher] = useState<LauncherLayout | null>(null);
  const [inspectingLauncher, setInspectingLauncher] = useState(false);

  const [compareId, setCompareId] = useState("");
  const [diff, setDiff] = useState<SelfTestDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffFilter, setDiffFilter] = useState("");
  const [diffScope, setDiffScope] = useState<
    "all" | "fields" | "cdd" | "packages" | "features" | "drm"
  >("all");
  const [exportedPath, setExportedPath] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [switchingEvalMode, setSwitchingEvalMode] = useState(false);
  const [pendingUnlock, setPendingUnlock] = useState<{
    id: string;
    label: string;
    dependentCount: number;
  } | null>(null);
  const [unlockingBaseline, setUnlockingBaseline] = useState(false);
  const [pendingBaselineChange, setPendingBaselineChange] = useState<{
    baselineId: string | null;
    label: string;
  } | null>(null);
  const [updatingBaseline, setUpdatingBaseline] = useState(false);
  const [updatingMadaScope, setUpdatingMadaScope] = useState(false);
  const [loadedPlan, setLoadedPlan] = useState<{
    record: SelfTestRecord;
    baselineId: string;
    plan: ReviewPlan;
  } | null>(null);
  const eligibleBaselines = useMemo(
    () => complianceCandidates(detail, records),
    [detail, records],
  );
  const savedBaselineSummary = eligibleBaselines.find(
    (record) => record.id === detail?.baseline_id,
  );
  const complianceBaselineId = savedBaselineSummary?.id ?? "";
  const recheckBaselineId =
    detail?.baseline_id && detail.baseline_id !== "__auto__"
      ? complianceBaselineId || "__none__"
      : null;
  const reviewBaselineId = complianceBaselineId;
  const detailPlan =
    loadedPlan?.record === detail && loadedPlan.baselineId === reviewBaselineId
      ? loadedPlan.plan
      : null;

  const refreshListRef = useRef<
    (selectId?: string) => Promise<SelfTestSummary[]>
  >(async () => []);
  const openRecordRef = useRef<
    (id: string, options?: { skipHistory?: boolean }) => Promise<boolean>
  >(async () => false);
  const promptedBaseOsIdsRef = useRef<Set<string>>(new Set());
  const baseOsReferencedIds = useMemo(
    () => collectBaseOsReferencedIds(records),
    [records],
  );

  const metaEditor = useRecordMetaEditor({
    detail,
    selectedId,
    onApplyDetail: (rec) => applyDetail(rec),
    onRefreshList: (selectId) => refreshListRef.current(selectId),
    onOpenRecord: async (id) => {
      const historyIndex = pendingSwitchHistoryIndexRef.current;
      pendingSwitchHistoryIndexRef.current = null;
      if (historyIndex !== null) {
        const ok = await openRecordRef.current(id, { skipHistory: true });
        if (ok && navHistoryRef.current.stack[historyIndex] === id) {
          navHistoryRef.current.index = historyIndex;
        }
        return;
      }
      await openRecordRef.current(id);
    },
    onError: setError,
    onSavedToast: () => toast.success(t("selftest.saved")),
  });
  const {
    pendingSwitch,
    setPendingSwitch,
    switching,
    savingMeta,
    metaOpen,
    setMetaOpen,
    metaDirty,
    resetMetaFields,
    saveMetaDraft,
    handleSaveMeta,
    handleSaveAndSwitch,
    handleDiscardAndSwitch,
    handleQuickVerdict,
    handleResetMeta,
    quickSetVerdict,
  } = metaEditor;

  const applyDetail = (
    rec: SelfTestRecord | null,
    list = records,
    options?: { preserveMeta?: boolean },
  ) => {
    if (rec?.rules_version) {
      const checks = rec.checks ?? [];
      const errors = checks.filter((check) => check.level === "error").length;
      const warnings = checks.filter((check) => check.level === "warn").length;
      setRecords((items) =>
        items.map((item) =>
          item.id === rec.id &&
          (item.rules_version ?? 0) < (rec.rules_version ?? 0)
            ? {
                ...item,
                rules_version: rec.rules_version,
                check_errors: errors,
                check_warnings: warnings,
                check_status: errors
                  ? "error"
                  : warnings
                    ? "warn"
                    : checks.length
                      ? "pass"
                      : "unknown",
              }
            : item,
        ),
      );
    }
    setDetail(
      rec ? { ...rec, checks: rec.checks ?? [], tags: rec.tags ?? [] } : null,
    );
    setLiveLauncher(null);
    if (!options?.preserveMeta) {
      resetMetaFields(rec, true);
    }
    setCompareId(
      rec?.baseline_id &&
        rec.baseline_id !== "__none__" &&
        complianceCandidates(rec, list).some(
          (item) => item.id === rec.baseline_id,
        )
        ? rec.baseline_id
        : "",
    );
  };

  const refreshList = async (
    selectId?: string,
    options?: { preserveMeta?: boolean },
  ): Promise<SelfTestSummary[]> => {
    const seq = ++openSeqRef.current;
    try {
      const list = await client.list();
      setRecords(list);
      if (seq !== openSeqRef.current) return list;
      const wanted = selectId ?? selectedIdRef.current;
      const target =
        wanted && list.some((item) => item.id === wanted)
          ? wanted
          : (list[0]?.id ?? null);
      setSelectedId(target);
      if (target) {
        const rec = await client.get(target);
        if (seq !== openSeqRef.current) return list;
        pushHistory(rec.id);
        applyDetail(
          rec,
          list,
          options?.preserveMeta && target === detailIdRef.current
            ? { preserveMeta: true }
            : undefined,
        );
      } else {
        applyDetail(null);
      }
      setError("");
      return list;
    } catch (e) {
      if (seq === openSeqRef.current && isDesktop()) setError(errorText(e));
      return [];
    } finally {
      setLoadingRecords(false);
    }
  };

  const collection = useSelfTestCollection({
    records,
    loadingRecords,
    blocked: savingMeta || checking,
    paused: !active || Boolean(flashingBusy),
    onDeviceConnected: (device) => {
      toast.info(
        t("selftest.deviceConnected", {
          device: device.model || device.serial,
        }),
      );
    },
    onCaptured: async (record, fromDialog) => {
      focusAfterCapture.current = fromDialog;
      setCapturedId(record.id);
      setExportedPath("");
      setError("");
      setListFilter("");
      applyDetail(record);
      setSelectedId(record.id);
      selectDetailTab(record.preflight ? "preflight" : "gms");
      const list = await refreshList(record.id);
      const smart = pickSmartBaseline(record, list);
      toast.success(t("selftest.captureSaved"), {
        timeout: 6000,
        action: smart
          ? {
              label: t("selftest.compareWithPrevious"),
              onClick: () => {
                setCompareId(smart);
                selectDetailTab("diff");
              },
            }
          : undefined,
      });
      const baseOsCandidate = findBaseOsPromotionCandidate(
        record,
        list,
        promptedBaseOsIdsRef.current,
      );
      if (baseOsCandidate) {
        promptedBaseOsIdsRef.current.add(baseOsCandidate.id);
        const candidateName =
          baseOsCandidate.name ||
          `${baseOsCandidate.model} · ${baseOsCandidate.build}`;
        toast.info(t("selftest.baseline.promoteTitle"), {
          description: t("selftest.baseline.promoteDesc", {
            name: candidateName,
          }),
          timeout: 12000,
          action: {
            label: t("selftest.baseline.promoteAction"),
            onClick: () => {
              void requestToggleBaselineLock(
                baseOsCandidate.id,
                candidateName,
                false,
              );
            },
          },
        });
      }
    },
  });
  const busy = collection.busy || loadingRecords;
  const collectionFinalFocus = () => {
    if (!focusAfterCapture.current) return true;
    focusAfterCapture.current = false;
    const title = recordTitleRef.current;
    title?.scrollIntoView?.({ block: "nearest" });
    return title ?? true;
  };

  const activeLauncherLayout = liveLauncher ?? detail?.launcher_layout ?? null;
  const handleInspectLauncher = async () => {
    if (!collection.adb.serial || inspectingLauncher) return;
    setInspectingLauncher(true);
    try {
      const next = await client.launcherLayout(
        collection.adb.serial,
        collection.adb.adbPath,
      );
      setLiveLauncher(next);
      toast.success(t("selftest.tab.launcher", { count: next.items.length }));
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setInspectingLauncher(false);
    }
  };

  useEffect(() => {
    onActivity?.(busy);
  }, [busy, onActivity]);

  useEffect(() => {
    if (!isDesktop()) {
      setLoadingRecords(false);
      return;
    }
    void refreshList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (refreshKey > 0) {
      void refreshList();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  useEffect(() => {
    if (!captureRequest) return;
    collection.switchMode(false);
    collection.adb.setSerial(captureRequest.serial);
    if (captureRequest.note) {
      collection.setDraft((current) => ({
        ...current,
        note: t("selftest.flashedNote", { note: captureRequest.note }),
      }));
    }
    collection.onOpenChange(true);
    void collection.adb.scanEnv("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureRequest]);

  useEffect(() => {
    if (
      detailTab === "diff" &&
      detail &&
      (!compareId || compareId === detail.id)
    ) {
      const smart = pickSmartBaseline(detail, records);
      if (smart) setCompareId(smart);
    }
  }, [detailTab, detail, compareId, records]);

  useEffect(() => {
    if (!detail || records.length < 2) return;
    const baseOsCandidate = findBaseOsPromotionCandidate(
      detail,
      records,
      promptedBaseOsIdsRef.current,
    );
    if (!baseOsCandidate) return;
    promptedBaseOsIdsRef.current.add(baseOsCandidate.id);
    const candidateName =
      baseOsCandidate.name ||
      `${baseOsCandidate.model} · ${baseOsCandidate.build}`;
    toast.info(t("selftest.baseline.promoteTitle"), {
      description: t("selftest.baseline.promoteDesc", {
        name: candidateName,
      }),
      timeout: 12000,
      action: {
        label: t("selftest.baseline.promoteAction"),
        onClick: () => {
          void requestToggleBaselineLock(
            baseOsCandidate.id,
            candidateName,
            false,
          );
        },
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id, records]);

  useEffect(() => {
    if (!active && perfTier === "low") {
      setLiveLauncher(null);
    }
  }, [active, perfTier]);

  useEffect(() => {
    if (
      (!active && perfTier === "low") ||
      !detail ||
      !compareId ||
      compareId === detail.id
    ) {
      setDiff(null);
      setDiffLoading(false);
      return;
    }
    let current = true;
    setDiffLoading(true);
    client
      .diff(compareId, detail.id)
      .then((res) => {
        if (current) setDiff(res);
      })
      .catch((e) => {
        if (current) {
          setDiff(null);
          setError(errorText(e));
        }
      })
      .finally(() => {
        if (current) setDiffLoading(false);
      });
    return () => {
      current = false;
    };
  }, [active, perfTier, detail, compareId, client]);

  useEffect(() => {
    if (!detail) return;
    let active = true;
    void client
      .reviewPlan(detail.id, reviewBaselineId || null)
      .then((plan) => {
        if (active)
          setLoadedPlan({ record: detail, baselineId: reviewBaselineId, plan });
      })
      .catch(() => {
        if (active) setLoadedPlan(null);
      });
    return () => {
      active = false;
    };
  }, [detail, reviewBaselineId, client]);

  useEffect(
    () => () => {
      if (renameTimerRef.current !== undefined) {
        window.clearTimeout(renameTimerRef.current);
      }
    },
    [],
  );

  const pushHistory = (id: string) => {
    const h = navHistoryRef.current;
    if (h.stack[h.index] === id) return;
    const nextStack = h.stack.slice(0, h.index + 1);
    nextStack.push(id);
    if (nextStack.length > 50) nextStack.shift();
    navHistoryRef.current = {
      stack: nextStack,
      index: nextStack.length - 1,
    };
  };

  const openRecord = async (
    id: string,
    options?: { skipHistory?: boolean },
  ): Promise<boolean> => {
    const seq = ++openSeqRef.current;
    setSelectedId(id);
    setExportedPath("");
    setListFilter("");
    if (compareId === id) setCompareId("");
    setLoadingDetail(true);
    try {
      const rec = await client.get(id);
      if (seq !== openSeqRef.current) return false;
      if (!options?.skipHistory) pushHistory(rec.id);
      applyDetail(rec);
      if (window.innerWidth <= 620) {
        document
          .querySelector(".selftest-detail")
          ?.scrollIntoView?.({ block: "start", behavior: "smooth" });
      }
      return true;
    } catch (e) {
      if (seq === openSeqRef.current) setError(errorText(e));
      return false;
    } finally {
      if (seq === openSeqRef.current) setLoadingDetail(false);
    }
  };

  const stepHistory = (delta: -1 | 1) => {
    const h = navHistoryRef.current;
    const existingIds = new Set(recordsRef.current.map((r) => r.id));
    let nextIndex = h.index + delta;
    while (nextIndex >= 0 && nextIndex < h.stack.length) {
      const candidate = h.stack[nextIndex];
      if (candidate && existingIds.has(candidate) && candidate !== selectedId) {
        break;
      }
      nextIndex += delta;
    }
    if (nextIndex < 0 || nextIndex >= h.stack.length) return;
    const targetId = h.stack[nextIndex];
    if (!targetId) return;
    if (detail && metaDirty) {
      pendingSwitchHistoryIndexRef.current = nextIndex;
      setPendingSwitch(targetId);
      return;
    }
    void openRecord(targetId, { skipHistory: true }).then((ok) => {
      if (ok && navHistoryRef.current.stack[nextIndex] === targetId) {
        navHistoryRef.current.index = nextIndex;
      }
    });
  };

  const handleSelectRecord = async (id: string) => {
    if (detail && id !== detail.id && metaDirty) {
      pendingSwitchHistoryIndexRef.current = null;
      setPendingSwitch(id);
      return;
    }
    await openRecord(id);
  };

  const handleSwapDiff = async () => {
    if (!detail || !compareId || compareId === detail.id) return;
    if (metaDirty) {
      pendingSwitchHistoryIndexRef.current = null;
      setPendingSwitch(compareId);
      return;
    }
    const seq = ++openSeqRef.current;
    const prevTarget = detail.id;
    const nextTarget = compareId;
    setCompareId(prevTarget);
    setSelectedId(nextTarget);
    setLoadingDetail(true);
    try {
      const rec = await client.get(nextTarget);
      if (seq !== openSeqRef.current) return;
      applyDetail(rec);
      setCompareId(prevTarget);
    } catch (e) {
      if (seq === openSeqRef.current) setError(errorText(e));
    } finally {
      if (seq === openSeqRef.current) setLoadingDetail(false);
    }
  };

  refreshListRef.current = refreshList;
  openRecordRef.current = openRecord;

  const getBaselineDependents = (targetIds: readonly string[]) => {
    const blocked = new Set(targetIds);
    return records.filter(
      (r) => !blocked.has(r.id) && r.baseline_id && blocked.has(r.baseline_id),
    );
  };

  const countDependents = (id: string) => getBaselineDependents([id]).length;

  const notifyBaselineDeleteBlocked = (dependents: SelfTestSummary[]) => {
    const depIds = dependents.map((r) => r.id);
    const firstLabel = formatRecordPrimaryLabel(dependents[0]);
    const description =
      dependents.length === 1
        ? t("selftest.baseline.deleteBlockedInUseDetail", { name: firstLabel })
        : t("selftest.baseline.deleteBlockedInUseDetailMany", {
            name: firstLabel,
            count: dependents.length - 1,
          });
    const highlightNonce = (jumpNonceRef.current += 1);
    setSidebarJumpTarget({ ids: depIds, nonce: highlightNonce });
    toast.error(
      t("selftest.baseline.deleteBlockedInUse", { count: dependents.length }),
      {
        description,
        action: {
          label: t("selftest.baseline.viewDependentsAction"),
          onClick: () => {
            const visibleIds = new Set(filteredRecords.map((r) => r.id));
            if (depIds.some((depId) => !visibleIds.has(depId))) {
              clearFilters();
            }
            const nonce = (jumpNonceRef.current += 1);
            setSidebarJumpTarget({ ids: depIds, nonce });
            setHeaderBaselineTarget({ recordId: depIds[0], nonce });
            void handleSelectRecord(depIds[0]);
          },
        },
      },
    );
  };

  const requestDelete = (id: string, label: string) => {
    const rec = records.find((r) => r.id === id);
    if (rec?.locked_baseline || (detail?.id === id && detail.locked_baseline)) {
      toast.error(t("selftest.baseline.deleteBlockedLocked"));
      return;
    }
    const dependents = getBaselineDependents([id]);
    if (dependents.length > 0) {
      notifyBaselineDeleteBlocked(dependents);
      return;
    }
    setPendingDelete({ ids: [id], label });
  };

  const requestBulkDelete = (ids: string[]) => {
    if (!ids.length) return;
    const blockedLocked = ids.some((id) =>
      records.some((r) => r.id === id && r.locked_baseline),
    );
    if (blockedLocked) {
      toast.error(t("selftest.baseline.deleteBlockedLocked"));
      return;
    }
    const dependents = getBaselineDependents(ids);
    if (dependents.length > 0) {
      notifyBaselineDeleteBlocked(dependents);
      return;
    }
    if (ids.length === 1) {
      const rec = records.find((r) => r.id === ids[0]);
      setPendingDelete({
        ids,
        label: rec ? `${rec.model_code || rec.model} · ${rec.build}` : ids[0],
      });
      return;
    }
    setPendingDelete({ ids, label: String(ids.length) });
  };

  const handleSetEvaluationMode = async (mode: "current" | "build_date") => {
    if (!detail || switchingEvalMode) return;
    const targetId = detail.id;
    setSwitchingEvalMode(true);
    setError("");
    try {
      const updated = await client.updateMeta({
        id: targetId,
        note: detail.note,
        name: detail.name,
        testType: detail.test_type,
        tags: detail.tags,
        modelCode: detail.model_code,
        otaVersion: detail.ota_version,
        verdict: detail.verdict,
        patchReference: detail.patch_reference,
        patchValidDays: detail.patch_valid_days,
        evaluationMode: mode,
      });
      if (detailIdRef.current === targetId) {
        applyDetail(updated);
      }
      await refreshList(
        detailIdRef.current === targetId ? updated.id : undefined,
      );
      toast.success(
        t(
          mode === "build_date"
            ? "selftest.historical.switchedBuildDateToast"
            : "selftest.historical.switchedCurrentToast",
        ),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSwitchingEvalMode(false);
    }
  };

  const requestToggleBaselineLock = async (
    id: string,
    label: string,
    currentlyLocked: boolean,
  ) => {
    if (currentlyLocked) {
      setPendingUnlock({
        id,
        label,
        dependentCount: countDependents(id),
      });
      return;
    }
    setError("");
    try {
      const updated = await client.setBaselineLock(id, true);
      if (detail?.id === updated.id) applyDetail(updated);
      await refreshList(selectedId ?? updated.id);
      toast.success(t("selftest.baseline.lockedToast"));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const confirmUnlockBaseline = async () => {
    if (!pendingUnlock || unlockingBaseline) return;
    setUnlockingBaseline(true);
    setError("");
    try {
      const updated = await client.setBaselineLock(pendingUnlock.id, false);
      setPendingUnlock(null);
      if (detail?.id === updated.id) applyDetail(updated);
      await refreshList(selectedId ?? updated.id);
      toast.success(t("selftest.baseline.unlockedToast"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setUnlockingBaseline(false);
    }
  };

  const handleSetMadaLockScope = async (scope: MadaLockScope) => {
    if (!detail || updatingMadaScope) return;
    const targetId = detail.id;
    setUpdatingMadaScope(true);
    setError("");
    try {
      const updated = await client.setMadaLockScope(targetId, scope, true);
      if (detailIdRef.current === targetId) {
        applyDetail(updated, records, { preserveMeta: true });
      }
      await refreshList(
        detailIdRef.current === targetId ? updated.id : undefined,
        detailIdRef.current === targetId ? { preserveMeta: true } : undefined,
      );
      toast.success(t("selftest.madaScope.updatedToast"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setUpdatingMadaScope(false);
    }
  };

  const applyComplianceBaseline = async (baselineId: string | null) => {
    if (!detail || updatingBaseline) return;
    const targetId = detail.id;
    setUpdatingBaseline(true);
    setError("");
    try {
      const updated = await client.setComplianceBaseline(targetId, baselineId);
      if (detailIdRef.current === targetId) {
        applyDetail(updated);
      }
      await refreshList(
        detailIdRef.current === targetId ? updated.id : undefined,
      );
      toast.success(t("selftest.baseline.updatedToast"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setUpdatingBaseline(false);
    }
  };

  const requestSetComplianceBaseline = (
    baselineId: string | null,
    label: string,
  ) => {
    if (!detail) return;
    if (detailPlan?.ready || Boolean(detail.review?.updated_at)) {
      setPendingBaselineChange({ baselineId, label });
      return;
    }
    void applyComplianceBaseline(baselineId);
  };

  const handleDelete = async () => {
    if (!pendingDelete || deleting) return;
    const targetIds = pendingDelete.ids;
    const deletedSet = new Set<string>();
    setDeleting(true);
    setError("");
    let failedError: unknown = null;
    try {
      for (const id of targetIds) {
        await client.delete(id);
        deletedSet.add(id);
      }
    } catch (e) {
      failedError = e;
    } finally {
      if (deletedSet.size > 0) {
        const h = navHistoryRef.current;
        let nextHistIndex = h.index;
        const nextStack: string[] = [];
        for (let i = 0; i < h.stack.length; i += 1) {
          const histId = h.stack[i];
          if (deletedSet.has(histId)) {
            if (i <= h.index) nextHistIndex -= 1;
          } else {
            nextStack.push(histId);
          }
        }
        navHistoryRef.current = {
          stack: nextStack,
          index: nextStack.length
            ? Math.max(0, Math.min(nextHistIndex, nextStack.length - 1))
            : -1,
        };
        const remaining = records.filter((r) => !deletedSet.has(r.id));
        const nextId =
          selectedId && deletedSet.has(selectedId)
            ? (remaining[0]?.id ?? null)
            : selectedId;
        if (compareId && deletedSet.has(compareId)) setCompareId("");
        setSelectedIds((prev) => prev.filter((id) => !deletedSet.has(id)));
        const nextPinned = pinnedIds.filter((id) => !deletedSet.has(id));
        if (nextPinned.length !== pinnedIds.length) {
          setLocalPinnedIds(nextPinned);
          onPreferencesChange?.({ pinnedIds: nextPinned });
        }
        setSelectedId(nextId);
        await refreshList(nextId ?? undefined);
      }
      if (failedError) {
        const remainingTargetIds = targetIds.filter(
          (id) => !deletedSet.has(id),
        );
        setPendingDelete(
          remainingTargetIds.length > 0
            ? { ...pendingDelete, ids: remainingTargetIds }
            : null,
        );
        setError(errorText(failedError));
      } else {
        setPendingDelete(null);
        if (targetIds.length > 1) {
          toast.success(
            t("selftest.bulkDeletedToast", { count: targetIds.length }),
          );
        }
      }
      setDeleting(false);
    }
  };

  const handleExport = async (
    targetId: string,
    format: SelfTestExportFormat,
    encoding: ExportEncoding = "bom",
    ids?: string[],
  ) => {
    setError("");
    try {
      const xlsxOpts =
        format === "xlsx"
          ? {
              filename: xlsx.filename,
              sheetNames: xlsx.sheetNames,
              fields: xlsx.fields
                .filter((field) => field.enabled)
                .map((field) => field.key),
              drmColumns: xlsx.drmColumns
                .filter((field) => field.enabled)
                .map((field) => field.key),
            }
          : undefined;
      const outPath = ids?.length
        ? await client.exportFile(
            targetId,
            format,
            locale(),
            encoding,
            xlsxOpts,
            ids,
          )
        : await client.exportFile(
            targetId,
            format,
            locale(),
            encoding,
            xlsxOpts,
          );
      if (!outPath) return;
      setExportedPath(outPath);
      await Promise.resolve(revealPath(outPath)).catch((error) => {
        void appendAppLog("WARN", "reveal-export", formatErrorMessage(error));
      });
      toast.success(t("selftest.exportedToast"), {
        description: outPath,
        timeout: 5000,
        action: isDesktop()
          ? {
              label: t("settings.reveal"),
              onClick: () => void revealPath(outPath),
            }
          : undefined,
      });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const handleCopyMarkdown = async (targetRec?: SelfTestRecord) => {
    const rec = targetRec ?? detail;
    if (!rec) return;
    await copyWithToast(recordMarkdown(rec));
  };

  const handleRecheck = async () => {
    if (!detail || checking) return;
    setChecking(true);
    setError("");
    try {
      const baseline = recheckBaselineId;
      const updated = await client.recheck(detail.id, baseline);
      setDetail((current) =>
        current?.id === updated.id
          ? {
              ...current,
              checks: updated.checks ?? [],
              rules_version: updated.rules_version,
              baseline_id: updated.baseline_id,
            }
          : current,
      );
      setPreviewChecks(null);
      setRecords(await client.list());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setChecking(false);
    }
  };

  const handleTogglePreviewRules = async () => {
    if (!detail || loadingRulePreview) return;
    if (previewChecks?.recordId === detail.id) {
      setPreviewChecks(null);
      return;
    }
    setLoadingRulePreview(true);
    try {
      const checks = await client.previewRecheck(detail.id, recheckBaselineId);
      setPreviewChecks({ recordId: detail.id, checks });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoadingRulePreview(false);
    }
  };

  const handleOpenRulesPreview = async () => {
    setRulesDialogOpen(true);
    setRulesPreview(null);
    setRulesPreviewLoading(true);
    try {
      setRulesPreview(await client.previewRecheckOutdated());
    } catch (e) {
      setError(errorText(e));
      setRulesDialogOpen(false);
    } finally {
      setRulesPreviewLoading(false);
    }
  };

  const handleApplyRulesUpdate = async () => {
    if (applyingRulesUpdate) return;
    setApplyingRulesUpdate(true);
    try {
      const res = await client.recheckOutdated();
      const nextList = await client.list();
      setRecords(nextList);
      const currentId = detailIdRef.current;
      if (currentId && res.updated_ids.includes(currentId)) {
        const seq = ++openSeqRef.current;
        const refreshed = await client.get(currentId);
        if (seq === openSeqRef.current && detailIdRef.current === currentId) {
          applyDetail(refreshed);
        }
      }
      setRulesDialogOpen(false);
      setRulesPreview(null);
      if (res.failed_ids?.length) {
        toast.error(
          t("selftest.rules.partial", {
            count: res.updated_ids.length,
            ids: res.failed_ids.join(", "),
          }),
        );
      } else {
        toast.success(
          t("selftest.rules.updatedToast", { count: res.updated_ids.length }),
        );
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setApplyingRulesUpdate(false);
    }
  };

  const handleCopyDiffMarkdown = async () => {
    if (!detail || !diff) return;
    await copyWithToast(diffMarkdown(detail, diff, records));
  };

  const compareSelected = async () => {
    if (selectedIds.length !== 2) return;
    if (detail && selectedIds[0] !== detail.id && metaDirty) {
      pendingSwitchHistoryIndexRef.current = null;
      setPendingSwitch(selectedIds[0]);
      return;
    }
    await openRecord(selectedIds[0]);
    setCompareId(selectedIds[1]);
    selectDetailTab("diff");
  };

  const recordContextActions = (rec: SelfTestSummary): ContextAction[] => {
    const isPinned = pinnedIds.includes(rec.id);
    const isLocked = Boolean(rec.locked_baseline);
    const isReferenced = countDependents(rec.id) > 0;
    const label = rec.name || `${rec.model_code || rec.model} · ${rec.build}`;
    const actions: ContextAction[] = [
      {
        id: "open",
        label: t("selftest.ctxOpen"),
        icon: FileText,
        run: () => handleSelectRecord(rec.id),
      },
      {
        id: "pin",
        label: isPinned ? t("selftest.ctxUnpin") : t("selftest.ctxPin"),
        icon: Pin,
        run: () => togglePin(rec.id),
      },
      ...(detail && detail.id !== rec.id
        ? [
            {
              id: "compare-current",
              label: t("selftest.ctxCompareWithCurrent"),
              icon: GitCompare,
              run: () => {
                setCompareId(rec.id);
                selectDetailTab("diff");
              },
            },
            {
              id: "set-compliance-baseline",
              label: t("selftest.baseline.setAsCompliance"),
              icon: ShieldCheck,
              disabled: Boolean(detail.locked_baseline),
              run: () => requestSetComplianceBaseline(rec.id, label),
            },
          ]
        : []),
      {
        id: "toggle-baseline-lock",
        label: t(
          isLocked
            ? "selftest.baseline.unlockAction"
            : "selftest.baseline.lockAction",
        ),
        icon: isLocked ? Unlock : Lock,
        run: () => requestToggleBaselineLock(rec.id, label, isLocked),
      },
      {
        id: "verdict-pass",
        label: t("selftest.ctxVerdictPass"),
        icon: CheckCircle2,
        separator: true,
        disabled: isLocked,
        run: () => quickSetVerdict(rec, "pass"),
      },
      {
        id: "verdict-fail",
        label: t("selftest.ctxVerdictFail"),
        icon: XCircle,
        disabled: isLocked,
        run: () => quickSetVerdict(rec, "fail"),
      },
      {
        id: "verdict-pending",
        label: t("selftest.ctxVerdictPending"),
        disabled: isLocked,
        run: () => quickSetVerdict(rec, "pending"),
      },
      {
        id: "copy-build",
        label: t("selftest.ctxCopyBuild", { build: rec.build }),
        icon: Copy,
        separator: true,
        run: () => copyWithToast(rec.build),
      },
      {
        id: "copy-md",
        label: t("selftest.copyMarkdown"),
        icon: Copy,
        run: async () => {
          const full = await client.get(rec.id);
          await handleCopyMarkdown(full);
        },
      },
      {
        id: "export-xlsx",
        label: t("selftest.exportXlsx"),
        icon: FileSpreadsheet,
        separator: true,
        run: () => handleExport(rec.id, "xlsx"),
      },
      {
        id: "export-md",
        label: t("selftest.exportMd"),
        icon: Download,
        separator: true,
        run: () => handleExport(rec.id, "markdown"),
      },
      {
        id: "export-json",
        label: t("selftest.exportJson"),
        icon: Download,
        run: () => handleExport(rec.id, "json"),
      },
      {
        id: "export-txt4",
        label: t("selftest.exportTxt4"),
        icon: Download,
        run: () => handleExport(rec.id, "txt4"),
      },
      {
        id: "delete",
        label: t("selftest.delete"),
        icon: Trash2,
        separator: true,
        disabled: isLocked,
        tone: !isLocked && isReferenced ? "warning" : undefined,
        hint:
          !isLocked && isReferenced
            ? t("selftest.baseline.deleteBlockedHint", {
                count: countDependents(rec.id),
              })
            : undefined,
        run: () =>
          requestDelete(
            rec.id,
            `${rec.model_code || rec.model} · ${rec.build}`,
          ),
      },
    ];
    const extra = extraRecordContextActions?.(rec);
    if (extra?.length) {
      actions.push(...extra);
    }
    return actions;
  };

  const backupCheck =
    detail && detailPlan
      ? vendorBootBackupCheck(detailPlan, detail.test_type)
      : undefined;
  const previewingRules = Boolean(
    detail && previewChecks?.recordId === detail.id,
  );
  const displayedChecks =
    previewingRules && previewChecks
      ? previewChecks.checks
      : (detail?.checks ?? []);
  const checkGroups = groupedChecks(displayedChecks);
  if (backupCheck) checkGroups.warn.unshift(backupCheck);
  const detailRulesOutdated = Boolean(
    detail && (detail.rules_version ?? 0) < CURRENT_CHECK_RULES_VERSION,
  );
  const outdatedActiveCount = useMemo(
    () =>
      records.filter(
        (rec) =>
          (rec.rules_version ?? 0) < CURRENT_CHECK_RULES_VERSION &&
          !(
            rec.rules_frozen ??
            (rec.locked_baseline ||
              rec.evaluation_mode === "build_date" ||
              rec.verdict !== "pending" ||
              Boolean(rec.reviewed_at?.trim()))
          ),
      ).length,
    [records],
  );
  const baselineSummary =
    complianceBaselineId && savedBaselineSummary
      ? savedBaselineSummary
      : undefined;
  const baselineRecord = compareId
    ? records.find((record) => record.id === compareId)
    : undefined;
  const isHistoricalMode = detail?.evaluation_mode === "build_date";
  const showHistoricalSuggestion = Boolean(
    detail &&
    !isHistoricalMode &&
    (detail.checks.some(
      (check) =>
        check.code === "patch_expired" || check.code === "patch_mada_grace",
    ) ||
      Boolean(
        (() => {
          if ((detail.rules_version ?? 0) < 2) return false;
          const countdown = patchCountdown(
            detail.fields.patch ?? "",
            detail.patch_reference,
          );
          return countdown?.expired || countdown?.inGrace;
        })(),
      )),
  );
  const detailLocked = Boolean(detail?.locked_baseline);
  const detailDependentCount = detail ? countDependents(detail.id) : 0;

  const {
    compareCandidates,
    diffCounts,
    diffTotal,
    shownFieldChanges,
    shownDrmAdded,
    shownDrmRemoved,
    shownPkgsAdded,
    shownPkgsRemoved,
    shownFeatsAdded,
    shownFeatsRemoved,
    shownPkgsSame,
    shownFeatsSame,
  } = useSelfTestDiffFilters({
    records,
    detail,
    diff,
    diffFilter,
  });

  const returnToChecks = () => {
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    checksRef.current?.focusIssues({
      block: "nearest",
      behavior: reduceMotion ? "auto" : "smooth",
    });
  };

  const executeCheckNavigation = (check: SelfTestCheck) => {
    if (!detail) return;
    const resolved = resolveCheckNavigation(check, {
      hasComplianceBaseline: Boolean(reviewBaselineId),
      hasCddProps: Object.keys(detail.cdd_props ?? {}).length > 0,
      isBackupCheck: check === backupCheck,
    });
    if (!resolved) return;
    const nonce = ++jumpNonceRef.current;
    const { target } = resolved;
    if (target.kind === "preflight") {
      selectDetailTab("preflight");
      return;
    }
    if (target.kind === "review") {
      setReviewOpen(true);
      return;
    }
    if (target.kind === "launcher") {
      selectDetailTab("launcher");
      return;
    }
    if (target.kind === "gms_field") {
      selectDetailTab("gms");
      setFieldTarget({ key: target.field, recordId: detail.id, nonce });
      return;
    }
    if (target.kind === "gms_cdd_prop") {
      selectDetailTab("gms");
      if (!isFrozenCddProp(target.prop)) setGmsCddFrozenOnly(false);
      setGmsCddOpen(true);
      setGmsCddPropTarget({ prop: target.prop, recordId: detail.id, nonce });
      return;
    }
    if (target.kind === "header_baseline") {
      setHeaderBaselineTarget({ recordId: detail.id, nonce });
      return;
    }
    if (target.kind === "meta_test_type") {
      setMetaOpen(true);
      setMetaTestTypeTarget({ recordId: detail.id, nonce });
      return;
    }
    if (target.kind === "diff_scope") {
      const nextLeftId =
        target.alignBaseline && reviewBaselineId
          ? reviewBaselineId
          : compareId || undefined;
      if (
        target.alignBaseline &&
        reviewBaselineId &&
        compareId !== reviewBaselineId
      ) {
        setCompareId(reviewBaselineId);
      }
      if (diffFilter) {
        setDiffFilter("");
      }
      if (diffChangedOnly && target.highlightField) {
        toggleChangedOnly();
      }
      selectDetailTab("diff");
      setDiffScope(target.scope);
      setDiffJumpTarget({
        recordId: detail.id,
        expectedLeftId: nextLeftId,
        scope: target.scope,
        highlightField: target.highlightField,
        highlightProp: target.highlightProp,
        sectionAnchor: target.sectionAnchor,
        level: check.level,
        nonce,
      });
    }
  };

  useEffect(() => {
    if (!fieldTarget || !checkFieldRef.current) return;
    const row = checkFieldRef.current;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({
      block: "center",
      behavior: reduceMotion ? "auto" : "smooth",
    });
    const timeout = window.setTimeout(() => setFieldTarget(undefined), 2400);
    return () => window.clearTimeout(timeout);
  }, [fieldTarget]);

  useEffect(() => {
    if (!gmsCddPropTarget || !gmsCddOpen || !gmsCddWrapRef.current) return;
    const esc = (v: string) => v.replace(/["\\]/g, "\\$&");
    const row = gmsCddWrapRef.current.querySelector<HTMLElement>(
      `[data-cdd-prop="${esc(gmsCddPropTarget.prop)}"]`,
    );
    if (row) {
      const reduceMotion = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      row.scrollIntoView?.({
        block: "center",
        behavior: reduceMotion ? "auto" : "smooth",
      });
    }
    const timeout = window.setTimeout(() => setGmsCddPropTarget(null), 2400);
    return () => window.clearTimeout(timeout);
  }, [gmsCddPropTarget, gmsCddOpen]);

  useEffect(() => {
    if (
      !headerBaselineTarget ||
      headerBaselineTarget.recordId !== detail?.id ||
      !baselineBtnRef.current
    ) {
      return;
    }
    const btn = baselineBtnRef.current;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    btn.scrollIntoView?.({
      block: "center",
      behavior: reduceMotion ? "auto" : "smooth",
    });
    btn.focus({ preventScroll: true });
    const timeout = window.setTimeout(
      () => setHeaderBaselineTarget(null),
      2400,
    );
    return () => window.clearTimeout(timeout);
  }, [headerBaselineTarget, detail?.id]);

  useEffect(() => {
    if (!sidebarJumpTarget) return;
    const timeout = window.setTimeout(() => setSidebarJumpTarget(null), 2400);
    return () => window.clearTimeout(timeout);
  }, [sidebarJumpTarget]);

  useEffect(() => {
    if (!metaTestTypeTarget || !metaOpen || !testTypeSelectRef.current) return;
    const select = testTypeSelectRef.current;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    select.scrollIntoView?.({
      block: "center",
      behavior: reduceMotion ? "auto" : "smooth",
    });
    select.focus({ preventScroll: true });
    const timeout = window.setTimeout(() => setMetaTestTypeTarget(null), 2400);
    return () => window.clearTimeout(timeout);
  }, [metaTestTypeTarget, metaOpen]);

  const visibleTabs: ScrollableTabItem<DetailTab>[] = detail
    ? [
        ...(detail.preflight
          ? [
              {
                id: "preflight",
                label: t("selftest.pf.tab", {
                  total: detail.preflight.deliverables.length,
                }),
                tabId: "selftest-tab-preflight",
                panelId: "selftest-panel-preflight",
                dot: detail.preflight.checks.some((c) => c.level === "error")
                  ? "error"
                  : detail.preflight.checks.some((c) => c.level === "warn")
                    ? "warn"
                    : undefined,
              } satisfies ScrollableTabItem<DetailTab>,
            ]
          : []),
        {
          id: "gms",
          label: t("selftest.tab.gms"),
          tabId: "selftest-tab-gms",
          panelId: "selftest-panel-gms",
          dot: checkGroups.error.length
            ? ("error" as const)
            : checkGroups.warn.length
              ? ("warn" as const)
              : undefined,
        },
        ...(detail.preflight
          ? []
          : [
              {
                id: "drm",
                label: t("selftest.tab.drm"),
                tabId: "selftest-tab-drm",
                panelId: "selftest-panel-drm",
              } satisfies ScrollableTabItem<DetailTab>,
            ]),
        ...(detail.hardware
          ? [
              {
                id: "hardware",
                label: t("selftest.hardware.tab"),
                tabId: "selftest-tab-hardware",
                panelId: "selftest-panel-hardware",
              } satisfies ScrollableTabItem<DetailTab>,
            ]
          : []),
        {
          id: "packages",
          label: t("selftest.tab.packages", {
            count: detail.packages.length,
          }),
          tabId: "selftest-tab-packages",
          panelId: "selftest-panel-packages",
        },
        {
          id: "features",
          label: t("selftest.tab.features", {
            count: detail.features.length,
          }),
          tabId: "selftest-tab-features",
          panelId: "selftest-panel-features",
        },
        ...(detail.preflight
          ? []
          : [
              {
                id: "launcher",
                icon: <LayoutGrid size={13} aria-hidden="true" />,
                label: t("selftest.tab.launcher", {
                  count: activeLauncherLayout?.items.length ?? 0,
                }),
                tabId: "selftest-tab-launcher",
                panelId: "selftest-panel-launcher",
              } satisfies ScrollableTabItem<DetailTab>,
            ]),
        ...(records.length > 1
          ? [
              {
                id: "diff",
                icon: <GitCompare size={13} aria-hidden="true" />,
                label: t("selftest.tab.diff"),
                tabId: "selftest-tab-diff",
                panelId: "selftest-panel-diff",
                dot: diffTotal > 0 ? ("info" as const) : undefined,
              } satisfies ScrollableTabItem<DetailTab>,
            ]
          : []),
      ]
    : [];

  const hasJumpHighlight = Boolean(
    fieldTarget ||
    diffJumpTarget ||
    gmsCddPropTarget ||
    headerBaselineTarget ||
    metaTestTypeTarget,
  );

  useSelfTestShortcuts({
    active,
    filteredRecords,
    selectedId,
    searchRef,
    metaDirty,
    savingMeta,
    detail,
    visibleTabs,
    onRun: collection.run,
    onSelect: handleSelectRecord,
    onClear: handleClearFilters,
    onRecheck: handleRecheck,
    onOpenCollection: () => collection.onOpenChange(true),
    onSelectTab: selectDetailTab,
    onToggleShortcuts: () => setShortcutsOpen(!shortcutsOpen),
    onSaveMeta: saveMetaDraft,
    onExportExcel: (id) => handleExport(id, "xlsx"),
    onHistoryBack: hasJumpHighlight ? returnToChecks : () => stepHistory(-1),
    onHistoryForward: () => stepHistory(1),
  });

  const diffActionsRef = useRef({
    toggleChangedOnly: () => {},
    handleSwapDiff: () => {},
    handleCopyDiffMarkdown: () => {},
    clearJumpTarget: () => {},
    returnToChecks: () => {},
    importCtsBaseline: () => {},
  });
  diffActionsRef.current = {
    toggleChangedOnly,
    handleSwapDiff: () => void handleSwapDiff(),
    handleCopyDiffMarkdown: () => void handleCopyDiffMarkdown(),
    clearJumpTarget: () => setDiffJumpTarget(null),
    returnToChecks,
    importCtsBaseline: () => {
      const targetDetailId = detailIdRef.current;
      if (!targetDetailId) return;
      void client
        .importCtsDeviceInfo(locale())
        .then((record) => {
          if (!record) return;
          toast.success(
            t("settings.ctsImported", {
              name: record.name,
              props: Object.keys(record.cdd_props ?? {}).length,
            }),
            { timeout: 5000 },
          );
          void refreshListRef.current(targetDetailId).then(() => {
            setCompareId(record.id);
          });
        })
        .catch((error) => {
          toast.error(
            t("settings.backupFailed", {
              message: errorText(error),
            }),
          );
        });
    },
  };
  const onDiffToggleChangedOnly = useCallback(
    () => diffActionsRef.current.toggleChangedOnly(),
    [],
  );
  const onDiffSwap = useCallback(
    () => diffActionsRef.current.handleSwapDiff(),
    [],
  );
  const onDiffCopyMarkdown = useCallback(
    () => diffActionsRef.current.handleCopyDiffMarkdown(),
    [],
  );
  const onDiffClearJumpTarget = useCallback(
    () => diffActionsRef.current.clearJumpTarget(),
    [],
  );
  const onDiffReturnToChecks = useCallback(
    () => diffActionsRef.current.returnToChecks(),
    [],
  );
  const onDiffImportCtsBaseline = useCallback(
    () => diffActionsRef.current.importCtsBaseline(),
    [],
  );

  const sidebarActionsRef = useRef({
    setRecordQuery,
    setTypeFilter,
    setResultFilter,
    setReviewFilter,
    setModelFilter,
    setRecordSort,
    setSelectedIds,
    setCompareId,
    showDiff: () => {},
    toggleSelectAll,
    toggleSelected,
    handleSelectRecord: (_id: string) => {},
    refreshList: (_id?: string) => {},
    clearFilters: () => {},
    compareSelected: () => {},
    recordContextActions: (_record: SelfTestSummary): ContextAction[] => [],
    handleExport: (_id: string, _format: SelfTestExportFormat) => {},
    onTogglePin: (_id: string) => {},
    onToggleDensity: () => {},
    onExportSelected: (_ids: string[]) => {},
    onBulkDelete: (_ids: string[]) => {},
    onPreviewOutdatedRules: () => {},
    onImportCts: () => {},
  });
  sidebarActionsRef.current = {
    setRecordQuery,
    setTypeFilter,
    setResultFilter,
    setReviewFilter,
    setModelFilter,
    setRecordSort,
    setSelectedIds,
    setCompareId,
    showDiff: () => selectDetailTab("diff"),
    toggleSelectAll,
    toggleSelected,
    handleSelectRecord: (id) => void handleSelectRecord(id),
    refreshList: (id) => void refreshList(id),
    clearFilters: handleClearFilters,
    compareSelected: () => void compareSelected(),
    recordContextActions,
    handleExport: (id, format) => void handleExport(id, format),
    onTogglePin: togglePin,
    onToggleDensity: toggleDensity,
    onExportSelected: (ids) => void handleExport("__all__", "csv", "bom", ids),
    onBulkDelete: requestBulkDelete,
    onPreviewOutdatedRules: () => void handleOpenRulesPreview(),
    onImportCts: () => {
      void client
        .importCtsDeviceInfo(locale())
        .then((record) => {
          if (!record) return;
          toast.success(
            t("settings.ctsImported", {
              name: record.name,
              props: Object.keys(record.cdd_props ?? {}).length,
            }),
            { timeout: 5000 },
          );
          void refreshList(record.id);
        })
        .catch((error) => {
          toast.error(
            t("settings.backupFailed", {
              message: errorText(error),
            }),
          );
        });
    },
  };
  const onSidebarSetQuery = useCallback(
    (value: string) => sidebarActionsRef.current.setRecordQuery(value),
    [],
  );
  const onSidebarSetType = useCallback(
    (value: string) => sidebarActionsRef.current.setTypeFilter(value),
    [],
  );
  const onSidebarSetResult = useCallback(
    (value: string) => sidebarActionsRef.current.setResultFilter(value),
    [],
  );
  const onSidebarSetReview = useCallback(
    (value: string) => sidebarActionsRef.current.setReviewFilter(value),
    [],
  );
  const onSidebarSetModel = useCallback(
    (value: string) => sidebarActionsRef.current.setModelFilter(value),
    [],
  );
  const onSidebarSetSort = useCallback(
    (value: Parameters<typeof setRecordSort>[0]) =>
      sidebarActionsRef.current.setRecordSort(value),
    [],
  );
  const onSidebarSetSelectedIds = useCallback(
    (value: string[]) => sidebarActionsRef.current.setSelectedIds(value),
    [],
  );
  const onSidebarSetCompareId = useCallback(
    (value: string) => sidebarActionsRef.current.setCompareId(value),
    [],
  );
  const onSidebarShowDiff = useCallback(
    () => sidebarActionsRef.current.showDiff(),
    [],
  );
  const onSidebarToggleSelectAll = useCallback(
    () => sidebarActionsRef.current.toggleSelectAll(),
    [],
  );
  const onSidebarToggleSelected = useCallback(
    (id: string, shiftKey?: boolean) =>
      sidebarActionsRef.current.toggleSelected(id, shiftKey),
    [],
  );
  const onSidebarSelectRecord = useCallback(
    (id: string) => sidebarActionsRef.current.handleSelectRecord(id),
    [],
  );
  const onSidebarRefreshList = useCallback(
    (id?: string) => sidebarActionsRef.current.refreshList(id),
    [],
  );
  const onSidebarClearFilters = useCallback(
    () => sidebarActionsRef.current.clearFilters(),
    [],
  );
  const onSidebarCompareSelected = useCallback(
    () => sidebarActionsRef.current.compareSelected(),
    [],
  );
  const onSidebarContextActions = useCallback(
    (record: SelfTestSummary) =>
      sidebarActionsRef.current.recordContextActions(record),
    [],
  );
  const onSidebarExport = useCallback(
    (id: string, format: SelfTestExportFormat) =>
      sidebarActionsRef.current.handleExport(id, format),
    [],
  );
  const onSidebarTogglePin = useCallback(
    (id: string) => sidebarActionsRef.current.onTogglePin(id),
    [],
  );
  const onSidebarToggleDensity = useCallback(
    () => sidebarActionsRef.current.onToggleDensity(),
    [],
  );
  const onSidebarExportSelected = useCallback(
    (ids: string[]) => sidebarActionsRef.current.onExportSelected(ids),
    [],
  );
  const onSidebarBulkDelete = useCallback(
    (ids: string[]) => sidebarActionsRef.current.onBulkDelete(ids),
    [],
  );
  const onSidebarPreviewOutdated = useCallback(
    () => sidebarActionsRef.current.onPreviewOutdatedRules(),
    [],
  );
  const onSidebarImportCts = useCallback(
    () => sidebarActionsRef.current.onImportCts(),
    [],
  );
  const extraBulkActions = useMemo(
    () => renderBulkActions?.({ selectedIds, records }),
    [renderBulkActions, selectedIds, records],
  );
  const sidebar = (
    <RecordSidebar
      recordTags={recordTags}
      records={records}
      filteredRecords={filteredRecords}
      recordGroups={recordGroups}
      loadingRecords={loadingRecords}
      selectedId={selectedId}
      compareId={compareId}
      detailId={detail?.id ?? null}
      selectedIds={selectedIds}
      recordQuery={recordQuery}
      typeFilter={typeFilter}
      resultFilter={resultFilter}
      reviewFilter={reviewFilter}
      modelFilter={modelFilter}
      availableModels={availableModels}
      recordSort={recordSort}
      searchRef={searchRef}
      setRecordQuery={onSidebarSetQuery}
      setTypeFilter={onSidebarSetType}
      setResultFilter={onSidebarSetResult}
      setReviewFilter={onSidebarSetReview}
      setModelFilter={onSidebarSetModel}
      setRecordSort={onSidebarSetSort}
      setSelectedIds={onSidebarSetSelectedIds}
      setCompareId={onSidebarSetCompareId}
      showDiff={onSidebarShowDiff}
      toggleSelectAll={onSidebarToggleSelectAll}
      toggleSelected={onSidebarToggleSelected}
      handleSelectRecord={onSidebarSelectRecord}
      refreshList={onSidebarRefreshList}
      clearFilters={onSidebarClearFilters}
      compareSelected={onSidebarCompareSelected}
      recordContextActions={onSidebarContextActions}
      handleExport={onSidebarExport}
      pinnedIds={pinnedIds}
      baseOsReferencedIds={baseOsReferencedIds}
      capturedId={capturedId}
      jumpTarget={sidebarJumpTarget}
      sidebarDensity={sidebarDensity}
      onTogglePin={onSidebarTogglePin}
      onToggleDensity={onSidebarToggleDensity}
      onExportSelected={onSidebarExportSelected}
      onBulkDelete={onSidebarBulkDelete}
      outdatedActiveCount={outdatedActiveCount}
      onPreviewOutdatedRules={onSidebarPreviewOutdated}
      onImportBackup={onImportBackup}
      onImportCts={isDesktop() ? onSidebarImportCts : undefined}
      extraBulkActions={extraBulkActions}
    />
  );
  const recordDetail = (
    <>
      {loadingRecords && !detail ? (
        <p className="quiet selftest-loading" role="status">
          <Spinner aria-hidden="true" />
          {t("selftest.loadingRecords")}
        </p>
      ) : !detail ? (
        <div className="selftest-empty-detail">
          <EmptyState
            icon={ClipboardCheck}
            title={t("selftest.emptyDetailTitle")}
            description={t("selftest.selectRecord")}
            steps={
              records.length ? undefined : (
                <ol className="selftest-empty-steps">
                  <li>{t("selftest.emptyStepConnect")}</li>
                  <li>{t("selftest.emptyStepCapture")}</li>
                  <li>{t("selftest.emptyStepReview")}</li>
                </ol>
              )
            }
          />
        </div>
      ) : (
        <>
          {loadingDetail ? (
            <p className="quiet selftest-detail-loading" role="status">
              <Spinner aria-hidden="true" />
              {t("selftest.loadingDetail")}
            </p>
          ) : null}
          <RecordDetailHeader
            detail={detail}
            detailPlan={detailPlan}
            baselineSummary={baselineSummary ?? null}
            baselineRef={baselineBtnRef}
            baselineHighlighted={headerBaselineTarget?.recordId === detail.id}
            baselineCandidates={eligibleBaselines}
            updatingBaseline={updatingBaseline}
            onSelectComplianceBaseline={requestSetComplianceBaseline}
            capturedId={capturedId ?? null}
            hasErrors={checkGroups.error.length > 0}
            exportedPath={exportedPath}
            recordTitleRef={recordTitleRef}
            lockedBaseline={detailLocked}
            referencedCount={detailDependentCount}
            isHistoricalMode={isHistoricalMode}
            showHistoricalSuggestion={showHistoricalSuggestion}
            switchingEvalMode={switchingEvalMode}
            onSetEvaluationMode={(mode) => void handleSetEvaluationMode(mode)}
            onToggleBaselineLock={() =>
              void requestToggleBaselineLock(
                detail.id,
                detail.name ||
                  `${detail.model_code || detail.fields.model} · ${detail.fields.build}`,
                detailLocked,
              )
            }
            onStartRename={() => {
              if (detailLocked) return;
              setMetaOpen(true);
              if (renameTimerRef.current !== undefined) {
                window.clearTimeout(renameTimerRef.current);
              }
              renameTimerRef.current = window.setTimeout(() => {
                renameTimerRef.current = undefined;
                nameInputRef.current?.focus();
                nameInputRef.current?.select();
              }, 0);
            }}
            onCopy={(text) => void copyWithToast(text)}
            onQuickVerdict={(verdict) => void handleQuickVerdict(verdict)}
            extraActions={renderDetailHeaderActions?.({
              record: detail,
              plan: detailPlan,
              baseline: baselineSummary ?? null,
              diff,
              records,
            })}
            onOpenReview={() => setReviewOpen(true)}
            onFocusIssues={() => checksRef.current?.focusIssues()}
            onCopyMarkdown={() => void handleCopyMarkdown()}
            onExport={(id, format, encoding) =>
              void handleExport(id, format, encoding)
            }
            onRequestDelete={requestDelete}
          />

          <RecordMetaForm
            records={records}
            detail={detail}
            nameInputRef={nameInputRef}
            testTypeSelectRef={testTypeSelectRef}
            testTypeHighlighted={metaTestTypeTarget?.recordId === detail.id}
            metaOpen={metaOpen}
            setMetaOpen={setMetaOpen}
            metaDirty={metaDirty}
            savingMeta={savingMeta}
            lockedBaseline={detailLocked}
            onRequestUnlock={() =>
              void requestToggleBaselineLock(
                detail.id,
                detail.name ||
                  `${detail.model_code || detail.fields.model} · ${detail.fields.build}`,
                true,
              )
            }
            editName={metaEditor.editName}
            setEditName={metaEditor.setEditName}
            editTestType={metaEditor.editTestType}
            setEditTestType={metaEditor.setEditTestType}
            editVerdict={metaEditor.editVerdict}
            setEditVerdict={metaEditor.setEditVerdict}
            editTags={metaEditor.editTags}
            setEditTags={metaEditor.setEditTags}
            editPatchReference={metaEditor.editPatchReference}
            setEditPatchReference={metaEditor.setEditPatchReference}
            editModelCode={metaEditor.editModelCode}
            setEditModelCode={metaEditor.setEditModelCode}
            editOtaVersion={metaEditor.editOtaVersion}
            setEditOtaVersion={metaEditor.setEditOtaVersion}
            editNote={metaEditor.editNote}
            setEditNote={metaEditor.setEditNote}
            onResetMeta={handleResetMeta}
            onSaveMeta={handleSaveMeta}
            canUndo={metaEditor.canUndo}
            canRedo={metaEditor.canRedo}
            onUndoMeta={metaEditor.undoMeta}
            onRedoMeta={metaEditor.redoMeta}
            updatingMadaScope={updatingMadaScope}
            onSetMadaLockScope={(scope) => void handleSetMadaLockScope(scope)}
          />

          <ScrollableTabs
            tabs={visibleTabs}
            value={detailTab}
            onChange={selectDetailTab}
            ariaLabel={t("selftest.detailTabs")}
            scrollKey={detail.id}
          />

          {detailTab === "preflight" && detail.preflight ? (
            <PreflightPanel
              key={detail.id}
              evidence={detail.preflight}
              onCopy={(value) => void copyWithToast(value)}
              onRepeat={() => collection.repeatPreflight(detail)}
              repeatDisabled={
                collection.collecting ||
                collection.picking ||
                collection.blocked ||
                metaDirty
              }
            />
          ) : null}
          {detailTab === "gms" ? (
            <>
              <KeyValueList
                role="tabpanel"
                id="selftest-panel-gms"
                labelledBy="selftest-tab-gms"
                tabIndex={0}
                items={(() => {
                  const baseItems = FIELD_ORDER.flatMap((key) => {
                    const highlighted =
                      fieldTarget?.key === key &&
                      fieldTarget.recordId === detail.id;
                    const rawField = detail.fields[key]?.trim();
                    const fallbackKey = CDD_PROP_FIELD_FALLBACK[key];
                    const rawFallback = fallbackKey
                      ? detail.cdd_props?.[fallbackKey]?.trim()
                      : undefined;
                    const resolved =
                      rawField && rawField !== "(not set)"
                        ? rawField
                        : rawFallback && rawFallback !== "(not set)"
                          ? rawFallback
                          : "";
                    if (!resolved && OPTIONAL_EMPTY_FIELDS.has(key)) {
                      return [];
                    }
                    const value = resolved
                      ? key === "page_size"
                        ? formatPageSizeValue(resolved)
                        : resolved
                      : t("selftest.notSet");
                    const countdown =
                      key === "patch" && (detail.rules_version ?? 0) >= 2
                        ? patchCountdown(resolved, detail.patch_reference)
                        : null;
                    const madaScope = detail.mada_lock_scope || "unknown";
                    const patchExpired =
                      madaScope === "not_applicable"
                        ? Boolean(countdown && countdown.remainingDays < 0)
                        : Boolean(countdown?.expired);
                    const patchWarn =
                      madaScope === "not_applicable"
                        ? Boolean(countdown && !patchExpired && countdown.soon)
                        : Boolean(
                            countdown && (countdown.inGrace || countdown.soon),
                          );
                    const patchBadgeLabel = countdown
                      ? madaScope === "not_applicable"
                        ? patchExpired
                          ? t("selftest.patchExpiredAgo", {
                              days: Math.abs(countdown.remainingDays),
                            })
                          : t("selftest.patchDaysLeft", {
                              days: countdown.remainingDays,
                            })
                        : countdown.expired
                          ? t(
                              madaScope === "applicable"
                                ? "selftest.patchMadaLockedAgo"
                                : "selftest.patchMadaLockedAgoIfMada",
                              { days: Math.abs(countdown.graceRemainingDays) },
                            )
                          : countdown.inGrace
                            ? t(
                                madaScope === "applicable"
                                  ? "selftest.patchGraceLeft"
                                  : "selftest.patchGraceLeftIfMada",
                                { days: countdown.graceRemainingDays },
                              )
                            : t("selftest.patchDaysLeft", {
                                days: countdown.remainingDays,
                              })
                      : "";
                    return [
                      {
                        key: key as string,
                        label: t(`selftest.field.${key}`, {
                          defaultValue: key,
                        }),
                        value,
                        badge: countdown ? (
                          <Badge
                            variant="outline"
                            className={`selftest-patch-pill${patchExpired ? " selftest-tone-error" : patchWarn ? " selftest-tone-warn" : ""}`}
                          >
                            {patchBadgeLabel}
                          </Badge>
                        ) : undefined,
                        highlighted,
                        rowRef: highlighted ? checkFieldRef : undefined,
                      },
                    ];
                  });
                  const kernelRelease = (
                    detail.cdd_props?.["cdd.kernel.release"] ??
                    detail.fields.kernel ??
                    ""
                  ).trim();
                  if (kernelRelease && kernelRelease !== "(not set)") {
                    const expired = detail.checks.find(
                      (c) => c.code === "kernel_eol_expired",
                    );
                    const expiring = detail.checks.find(
                      (c) => c.code === "kernel_eol_expiring",
                    );
                    const valid = detail.checks.find(
                      (c) => c.code === "kernel_eol_valid",
                    );
                    const branchRef = detail.checks.find(
                      (c) => c.code === "kernel_eol_branch_ref",
                    );
                    const eolCheck = expired ?? expiring ?? valid ?? branchRef;
                    const eolTitle = eolCheck
                      ? t("selftest.kernelEolTitle", {
                          branch: eolCheck.params?.branch ?? "",
                          version: eolCheck.params?.version ?? "",
                          eol: eolCheck.params?.eol ?? "",
                        })
                      : undefined;
                    const kernelBadge = expired ? (
                      <Badge
                        variant="outline"
                        title={eolTitle}
                        className="selftest-patch-pill selftest-tone-error"
                      >
                        {t("selftest.cddKernelEolExpired", {
                          eol: expired.params?.eol ?? "",
                          days: expired.params?.days_overdue ?? "",
                        })}
                      </Badge>
                    ) : expiring ? (
                      <Badge
                        variant="outline"
                        title={eolTitle}
                        className="selftest-patch-pill selftest-tone-warn"
                      >
                        {t("selftest.cddKernelEolExpiring", {
                          eol: expiring.params?.eol ?? "",
                          days: expiring.params?.remaining ?? "",
                        })}
                      </Badge>
                    ) : valid ? (
                      <Badge
                        variant="outline"
                        title={eolTitle}
                        className="selftest-patch-pill"
                      >
                        {t("selftest.cddKernelEolExpiring", {
                          eol: valid.params?.eol ?? "",
                          days: valid.params?.remaining ?? "",
                        })}
                      </Badge>
                    ) : branchRef ? (
                      <Badge
                        variant="outline"
                        title={eolTitle}
                        className="selftest-patch-pill"
                      >
                        {t("selftest.cddKernelEolBranchRef", {
                          eol: branchRef.params?.eol ?? "",
                        })}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="selftest-patch-pill">
                        {t("selftest.cddKernelEolUnknown")}
                      </Badge>
                    );
                    const kernelHighlighted =
                      fieldTarget?.key === "kernel" &&
                      fieldTarget.recordId === detail.id;
                    const anchorIdx = baseItems.findIndex(
                      (item) => item.key === "mainline",
                    );
                    const bpatchIdx =
                      anchorIdx >= 0
                        ? anchorIdx
                        : baseItems.findIndex((item) => item.key === "bpatch");
                    const insertAt =
                      bpatchIdx >= 0 ? bpatchIdx + 1 : baseItems.length;
                    baseItems.splice(insertAt, 0, {
                      key: "kernel",
                      label: t("selftest.field.kernel"),
                      value: kernelRelease,
                      badge: kernelBadge,
                      highlighted: kernelHighlighted,
                      rowRef: kernelHighlighted ? checkFieldRef : undefined,
                    });
                  }
                  return baseItems;
                })()}
              />
              {Object.keys(detail.cdd_props ?? {}).length > 0 ? (
                <details
                  ref={gmsCddWrapRef}
                  className="selftest-gms-cdd-details"
                  open={gmsCddOpen}
                  onToggle={(event) => setGmsCddOpen(event.currentTarget.open)}
                >
                  <summary className="selftest-gms-cdd-summary">
                    <Layers size={16} aria-hidden="true" />
                    <span className="selftest-cdd-group-title">
                      {t("selftest.gmsCddSnapshot")}
                    </span>
                    <span className="selftest-cdd-group-count">
                      {t("selftest.legacy.cddCapturedCount", {
                        count: Object.keys(detail.cdd_props ?? {}).length,
                      })}
                    </span>
                    <ChevronRight
                      className="selftest-disclosure-chevron"
                      size={16}
                      aria-hidden="true"
                    />
                  </summary>
                  <CddProgressiveView
                    key={`${detail.id}:gms`}
                    mode="single"
                    rows={Object.entries(detail.cdd_props ?? {}).map(
                      ([key, right]) => ({
                        key,
                        left: "",
                        right,
                      }),
                    )}
                    summaryProps={detail.cdd_props ?? {}}
                    checks={detail.checks}
                    jumpProp={
                      gmsCddPropTarget?.recordId === detail.id
                        ? gmsCddPropTarget.prop
                        : undefined
                    }
                    jumpLevel="warn"
                    frozenOnly={gmsCddFrozenOnly}
                    onToggleFrozenOnly={() => setGmsCddFrozenOnly((v) => !v)}
                    onCopy={(text) => void copyWithToast(text)}
                  />
                </details>
              ) : null}
            </>
          ) : null}

          {detailTab === "drm" ? (
            <DrmPanel facts={detail.drm_facts} sections={detail.drm_sections} />
          ) : null}

          {detailTab === "hardware" && detail.hardware ? (
            <HardwarePanel hardware={detail.hardware} />
          ) : null}

          {detailTab === "packages" || detailTab === "features" ? (
            <FilterableMonoList
              key={`${detail.id}:${detailTab}`}
              items={
                detailTab === "packages" ? detail.packages : detail.features
              }
              filter={listFilter}
              onFilterChange={setListFilter}
              placeholder={t("selftest.filterList")}
              emptyText={t("selftest.emptyList")}
              panelId={`selftest-panel-${detailTab}`}
              tabId={`selftest-tab-${detailTab}`}
            />
          ) : null}

          {detailTab === "diff" ? (
            <PerfProfiler id="DiffPanel">
              <DiffPanel
                detail={detail}
                baselineRecord={baselineRecord}
                compareId={compareId}
                setCompareId={setCompareId}
                compareCandidates={compareCandidates}
                diff={diff}
                diffLoading={diffLoading}
                diffTotal={diffTotal}
                diffCounts={diffCounts}
                diffScope={diffScope}
                setDiffScope={setDiffScope}
                diffFilter={diffFilter}
                setDiffFilter={setDiffFilter}
                changedOnly={diffChangedOnly}
                onToggleChangedOnly={onDiffToggleChangedOnly}
                shownFieldChanges={shownFieldChanges}
                shownDrmAdded={shownDrmAdded}
                shownDrmRemoved={shownDrmRemoved}
                shownPkgsAdded={shownPkgsAdded}
                shownPkgsRemoved={shownPkgsRemoved}
                shownFeatsAdded={shownFeatsAdded}
                shownFeatsRemoved={shownFeatsRemoved}
                shownPkgsSame={shownPkgsSame}
                shownFeatsSame={shownFeatsSame}
                handleSwapDiff={onDiffSwap}
                handleCopyDiffMarkdown={onDiffCopyMarkdown}
                jumpTarget={diffJumpTarget}
                onClearJumpTarget={onDiffClearJumpTarget}
                onReturnToChecks={onDiffReturnToChecks}
                onImportCtsBaseline={
                  isDesktop() ? onDiffImportCtsBaseline : undefined
                }
              />
            </PerfProfiler>
          ) : null}

          {detailTab === "launcher" ? (
            <LauncherLayoutPanel
              layout={activeLauncherLayout}
              serial={collection.adb.serial}
              inspecting={inspectingLauncher}
              onInspectLive={handleInspectLauncher}
            />
          ) : null}
        </>
      )}
    </>
  );

  return (
    <PerfProfiler id="SelfTestPage">
      <SelfTestWorkspace
        active={active}
        notice={
          <>
            {!isDesktop() ? (
              <p className="selftest-browser-note" role="status">
                {t("app.browserPreview")}
              </p>
            ) : null}

            {error ||
            (collection.error &&
              !collection.open &&
              collection.error !== dismissedCollectionError) ? (
              <div
                role="alert"
                className="cal-region-error selftest-error-banner"
              >
                <span>{error || collection.error}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("selftest.dismissError")}
                  onClick={() => {
                    if (error) setError("");
                    else if (collection.error)
                      setDismissedCollectionError(collection.error);
                  }}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            ) : null}
          </>
        }
        sidebar={sidebar}
        detail={recordDetail}
        collection={
          <div className="selftest-header-collect">
            {onOpenDirectFlash ? (
              <Button
                variant="secondary"
                size="sm"
                className="selftest-collect-trigger"
                disabled={collection.collecting || flashingBusy}
                onClick={onOpenDirectFlash}
              >
                <Zap className="size-4" aria-hidden="true" />
                {t("directFlash.open")}
              </Button>
            ) : null}
            <CollectionDialog
              records={records}
              collection={collection}
              finalFocus={collectionFinalFocus}
            />
          </div>
        }
        checks={
          <ChecksPanel
            key={detail?.id}
            ref={checksRef}
            recordId={detail?.id}
            groups={checkGroups}
            loading={loadingRecords}
            checking={checking}
            recheckDisabled={
              collection.collecting || savingMeta || detailLocked
            }
            evaluationMode={detail?.evaluation_mode}
            switchingEvalMode={switchingEvalMode}
            lockedBaseline={detailLocked}
            onSetEvaluationMode={(mode) => void handleSetEvaluationMode(mode)}
            rulesOutdated={detailRulesOutdated}
            recordRulesVersion={detail?.rules_version ?? 0}
            currentRulesVersion={CURRENT_CHECK_RULES_VERSION}
            previewingRules={previewingRules}
            loadingPreview={loadingRulePreview}
            onTogglePreviewRules={() => void handleTogglePreviewRules()}
            madaLockScope={detail?.mada_lock_scope}
            updatingMadaScope={updatingMadaScope}
            hasGms={Boolean(
              (detail?.fields.gms && detail.fields.gms !== "(not set)") ||
              (detail?.cdd_props?.["ro.com.google.gmsversion"] &&
                detail.cdd_props["ro.com.google.gmsversion"] !== "(not set)"),
            )}
            onSetMadaLockScope={(scope) => void handleSetMadaLockScope(scope)}
            onRecheck={() => void handleRecheck()}
            getAction={(check) => {
              const resolved = resolveCheckNavigation(check, {
                hasComplianceBaseline: Boolean(reviewBaselineId),
                hasCddProps: Object.keys(detail?.cdd_props ?? {}).length > 0,
                isBackupCheck: check === backupCheck,
              });
              if (!resolved) return undefined;
              return {
                label: t(resolved.labelKey),
                run: () => executeCheckNavigation(check),
              };
            }}
          />
        }
      />

      <UnsavedSwitchDialog
        open={!!pendingSwitch}
        switching={switching}
        onCancel={() => {
          pendingSwitchHistoryIndexRef.current = null;
          setPendingSwitch(null);
        }}
        onDiscard={() => void handleDiscardAndSwitch()}
        onSaveAndSwitch={() => void handleSaveAndSwitch()}
      />

      <RulesRefreshDialog
        open={rulesDialogOpen}
        loading={rulesPreviewLoading}
        applying={applyingRulesUpdate}
        preview={rulesPreview}
        records={records}
        onClose={() => {
          setRulesDialogOpen(false);
          setRulesPreview(null);
        }}
        onConfirm={() => void handleApplyRulesUpdate()}
      />

      {detail ? (
        <ReviewDialog
          open={reviewOpen}
          record={detail}
          baselineId={reviewBaselineId || undefined}
          onOpenChange={setReviewOpen}
          onSaved={(updated) => {
            applyDetail(updated);
            void refreshList(updated.id);
          }}
        />
      ) : null}

      <ElevatedConfirm
        open={!!pendingUnlock}
        tone="warning"
        title={t("selftest.baseline.unlockTitle")}
        description={t("selftest.baseline.unlockBody", {
          name: pendingUnlock?.label ?? "",
          count: pendingUnlock?.dependentCount ?? 0,
        })}
        ack={t("selftest.baseline.unlockAck")}
        confirmLabel={t("selftest.baseline.unlockConfirm")}
        cancelLabel={t("selftest.cancel")}
        busy={unlockingBaseline}
        onCancel={() => {
          if (!unlockingBaseline) setPendingUnlock(null);
        }}
        onConfirm={() => void confirmUnlockBaseline()}
        details={
          pendingUnlock ? (
            <div className="elevated-summary">
              <div>
                <span>{t("selftest.baseline.unlockRecordLabel")}</span>
                <strong>{pendingUnlock.label}</strong>
              </div>
              <div>
                <span>{t("selftest.baseline.unlockDependentsLabel")}</span>
                <strong>{pendingUnlock.dependentCount}</strong>
              </div>
            </div>
          ) : null
        }
      />

      <Dialog
        open={!!pendingBaselineChange}
        onOpenChange={(open) => {
          if (!open && !updatingBaseline) setPendingBaselineChange(null);
        }}
      >
        <DialogContent className="settings-dialog selftest-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="workspace-dialog-title">
              {t("selftest.baseline.changeReviewTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("selftest.baseline.changeReviewBody", {
                name: pendingBaselineChange?.label ?? "",
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={updatingBaseline}
              onClick={() => setPendingBaselineChange(null)}
            >
              {t("selftest.cancel")}
            </Button>
            <Button
              disabled={updatingBaseline}
              onClick={() => {
                const target = pendingBaselineChange;
                setPendingBaselineChange(null);
                if (target) void applyComplianceBaseline(target.baselineId);
              }}
            >
              {updatingBaseline ? <Spinner aria-hidden="true" /> : null}
              {t("selftest.baseline.changeReviewConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!pendingDelete}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <DialogContent className="settings-dialog selftest-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="workspace-dialog-title">
              {pendingDelete && pendingDelete.ids.length > 1
                ? t("selftest.bulkDeleteTitle", {
                    count: pendingDelete.ids.length,
                  })
                : t("selftest.deleteTitle")}
            </DialogTitle>
            <DialogDescription>
              {pendingDelete && pendingDelete.ids.length > 1
                ? t("selftest.bulkDeleteBody", {
                    count: pendingDelete.ids.length,
                  })
                : t("selftest.deleteBody", {
                    name: pendingDelete?.label ?? "",
                  })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleting}
              onClick={() => setPendingDelete(null)}
            >
              {t("selftest.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleDelete()}
            >
              {deleting ? (
                <Spinner aria-hidden="true" />
              ) : (
                <Trash2 aria-hidden="true" />
              )}
              {t("selftest.confirmDelete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </PerfProfiler>
  );
});

export interface SelfTestPluginProps extends SelfTestPageProps {
  adapter?: SelfTestHostAdapter;
  className?: string;
}

function SelfTestPluginInner({
  className,
  ...pageProps
}: Omit<SelfTestPluginProps, "adapter">) {
  const hasContextMenu = useHasContextMenuProvider();
  const rootClass = className ? `selftest-root ${className}` : "selftest-root";
  const body = (
    <div className={rootClass} data-selftest-plugin="">
      <SelfTestPage {...pageProps} />
    </div>
  );
  return hasContextMenu ? (
    body
  ) : (
    <ContextMenuProvider>{body}</ContextMenuProvider>
  );
}

export const SelfTestPlugin = memo(function SelfTestPlugin({
  adapter,
  ...props
}: SelfTestPluginProps) {
  return (
    <SelfTestProvider adapter={adapter}>
      <SelfTestPluginInner {...props} />
    </SelfTestProvider>
  );
});
