import {
  Fragment,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ChevronDown,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  GitCompare,
  Inbox,
  LayoutGrid,
  MoreHorizontal,
  Pin,
  RefreshCw,
  SearchX,
  ShieldCheck,
  Smartphone,
  Trash2,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/empty-state";
import { ReviewDialog } from "@/components/review-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { type ContextAction } from "./components/context-menu";
import { SelfTestWorkspace } from "./components/self-test/workspace";
import { CollectionDialog } from "./components/self-test/collection-dialog";
import { Field } from "./components/self-test/field";
import { ChecksPanel } from "./components/self-test/checks-panel";
import { DiffPanel } from "./components/self-test/diff-panel";
import { LauncherLayoutPanel } from "./components/self-test/launcher-panel";
import {
  ScrollableTabs,
  type ScrollableTabItem,
} from "@/components/ui/scrollable-tabs";
import { DrmPanel } from "./components/self-test/drm-panel";
import { FilterableMonoList } from "./components/self-test/filterable-mono-list";
import { HardwarePanel } from "./components/self-test/hardware-panel";
import { KeyValueList } from "./components/self-test/key-value-list";
import { RecordSidebar } from "./components/self-test/record-sidebar";
import { ShortcutsDialog } from "./components/shortcuts-dialog";
import { useCopyWithToast } from "./hooks/useCopyWithToast";
import { useSelfTestCollection } from "./hooks/useSelfTestCollection";
import { revealPath } from "./api/shell";
import { compactPath } from "./selftest/flash-i18n";
import {
  selfTestDelete,
  selfTestDiff,
  selfTestExportFile,
  selfTestGet,
  selfTestLauncherLayout,
  selfTestList,
  selfTestRecheck,
  selfTestReviewPlan,
  selfTestUpdateMeta,
  type ExportEncoding,
  type LauncherLayout,
  type SelfTestCheck,
  type SelfTestDiff,
  type SelfTestExportFormat,
  type ReviewPlan,
  type SelfTestRecord,
  type SelfTestSummary,
  type SelfTestVerdict,
  type TestType,
} from "./api/self_test";
import { desktop } from "./api/transport";
import { locale, t } from "./i18n";
import {
  DEFAULT_RECORD_TAGS,
  DEFAULT_XLSX,
  type RecordTagVisibility,
  type XlsxPreferences,
  type savePreferences,
} from "./preferences";
import {
  FIELD_ORDER,
  diffMarkdown,
  pickSmartBaseline,
  recordMarkdown,
} from "./selftest/report";
import { errorText } from "./selftest/errors";
import { groupedChecks, vendorBootBackupCheck } from "./selftest/checks";
import { TEST_TYPES } from "./selftest/constants";
import { localDate, patchCountdown } from "./selftest/date";
import { useRecordBrowser } from "./hooks/useRecordBrowser";

type DetailTab =
  "gms" | "drm" | "hardware" | "packages" | "features" | "launcher" | "diff";

const VALID_TABS = new Set<DetailTab>([
  "gms",
  "drm",
  "hardware",
  "packages",
  "features",
  "launcher",
  "diff",
]);

const CHECK_FIELD: Record<string, string> = {
  patch_format: "patch",
  patch_valid: "patch",
  patch_expired: "patch",
  patch_regression: "patch",
  patch_mr_exception: "patch",
  baseos_empty: "baseos",
  baseos_required: "baseos",
  baseos_match: "baseos",
  firstapi_lr: "firstapi",
  fingerprint_unchanged_user_build: "fingerprint",
  build_type_user: "buildtype",
  build_tags_release: "tags",
};

function splitTags(value: string): string[] {
  return value
    .split(/[,，;；]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function SelfTestPage({
  active = true,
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
}: {
  active?: boolean;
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
}) {
  useTranslation();
  const toast = useToast();
  const copyWithToast = useCopyWithToast();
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
  const checksRef = useRef<HTMLElement>(null);
  const recordTitleRef = useRef<HTMLHeadingElement>(null);
  const focusAfterCapture = useRef(false);
  const [capturedId, setCapturedId] = useState<string>();

  const [fieldTarget, setFieldTarget] = useState<{
    key: string;
    recordId: string;
  }>();
  const checkFieldRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SelfTestRecord | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>(() =>
    VALID_TABS.has(lastDetailTab as DetailTab)
      ? (lastDetailTab as DetailTab)
      : "gms",
  );
  const selectDetailTab = (next: DetailTab) => {
    setDetailTab(next);
    onPreferencesChange?.({ lastDetailTab: next });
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
  const [pendingDelete, setPendingDelete] = useState<{
    ids: string[];
    label: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  const [editName, setEditName] = useState("");
  const [editTestType, setEditTestType] = useState<TestType>("");
  const [editTags, setEditTags] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editModelCode, setEditModelCode] = useState("");
  const [editOtaVersion, setEditOtaVersion] = useState("");
  const [editVerdict, setEditVerdict] = useState<SelfTestVerdict>("pending");
  const [editPatchReference, setEditPatchReference] = useState(localDate);
  const [editPatchValidDays, setEditPatchValidDays] = useState(90);
  const [savingMeta, setSavingMeta] = useState(false);
  const [checking, setChecking] = useState(false);
  const [liveLauncher, setLiveLauncher] = useState<LauncherLayout | null>(null);
  const [inspectingLauncher, setInspectingLauncher] = useState(false);

  const [compareId, setCompareId] = useState("");
  const [diff, setDiff] = useState<SelfTestDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffFilter, setDiffFilter] = useState("");
  const [diffScope, setDiffScope] = useState<
    "all" | "fields" | "packages" | "features" | "drm"
  >("all");
  const [metaOpen, setMetaOpen] = useState(false);
  const [exportedPath, setExportedPath] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [loadedPlan, setLoadedPlan] = useState<{
    record: SelfTestRecord;
    baselineId: string;
    plan: ReviewPlan;
  } | null>(null);
  const reviewBaselineId = compareId || detail?.baseline_id || "";
  const detailPlan =
    loadedPlan?.record === detail && loadedPlan.baselineId === reviewBaselineId
      ? loadedPlan.plan
      : null;

  const applyDetail = (rec: SelfTestRecord | null) => {
    setDetail(
      rec ? { ...rec, checks: rec.checks ?? [], tags: rec.tags ?? [] } : null,
    );
    setEditName(rec?.name ?? "");
    setEditTestType(rec?.test_type ?? "");
    setEditTags((rec?.tags ?? []).join(", "));
    setEditNote(rec?.note ?? "");
    setEditModelCode(rec?.model_code ?? "");
    setEditOtaVersion(rec?.ota_version ?? "");
    setEditVerdict(rec?.verdict ?? "pending");
    setEditPatchReference(rec?.patch_reference || localDate());
    setEditPatchValidDays(rec?.patch_valid_days || 90);
    setMetaOpen(false);
    setCompareId(
      rec?.baseline_id && rec.baseline_id !== rec.id ? rec.baseline_id : "",
    );
  };

  const refreshList = async (selectId?: string): Promise<SelfTestSummary[]> => {
    try {
      const list = await selfTestList();
      setRecords(list);
      const target = selectId ?? selectedId ?? list[0]?.id ?? null;
      setSelectedId(target);
      if (target) {
        const rec = await selfTestGet(target);
        applyDetail(rec);
      } else {
        applyDetail(null);
      }
      setError("");
      return list;
    } catch (e) {
      if (desktop()) setError(errorText(e));
      return [];
    } finally {
      setLoadingRecords(false);
    }
  };

  const collection = useSelfTestCollection({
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
      selectDetailTab("gms");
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
      const next = await selfTestLauncherLayout(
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
    if (!desktop()) {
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
    collection.adb.setSerial(captureRequest.serial);
    if (captureRequest.note) {
      collection.setDraft((current) => ({
        ...current,
        note: `Flashed: ${captureRequest.note}`,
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
    if (!detail || !compareId || compareId === detail.id) {
      setDiff(null);
      setDiffLoading(false);
      return;
    }
    let active = true;
    setDiffLoading(true);
    selfTestDiff(compareId, detail.id)
      .then((res) => {
        if (active) setDiff(res);
      })
      .catch((e) => {
        if (active) {
          setDiff(null);
          setError(errorText(e));
        }
      })
      .finally(() => {
        if (active) setDiffLoading(false);
      });
    return () => {
      active = false;
    };
  }, [detail, compareId]);

  useEffect(() => {
    if (!detail) return;
    let active = true;
    void selfTestReviewPlan(detail.id, reviewBaselineId || null)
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
  }, [detail, reviewBaselineId]);

  const openRecord = async (id: string) => {
    setSelectedId(id);
    setExportedPath("");
    setListFilter("");
    if (compareId === id) setCompareId("");
    try {
      const rec = await selfTestGet(id);
      applyDetail(rec);
      if (window.innerWidth <= 1040) {
        document
          .querySelector(".selftest-detail")
          ?.scrollIntoView?.({ block: "start", behavior: "smooth" });
      }
    } catch (e) {
      setError(errorText(e));
    }
  };

  const handleSelectRecord = async (id: string) => {
    if (detail && id !== detail.id && metaDirty) {
      setPendingSwitch(id);
      return;
    }
    await openRecord(id);
  };

  const handleSwapDiff = async () => {
    if (!detail || !compareId || compareId === detail.id) return;
    const prevTarget = detail.id;
    const nextTarget = compareId;
    setCompareId(prevTarget);
    setSelectedId(nextTarget);
    try {
      const rec = await selfTestGet(nextTarget);
      applyDetail(rec);
      setCompareId(prevTarget);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const metaDirty =
    detail &&
    (editName !== detail.name ||
      editTestType !== detail.test_type ||
      editTags !== (detail.tags ?? []).join(", ") ||
      editNote !== detail.note ||
      editModelCode !== detail.model_code ||
      editOtaVersion !== detail.ota_version ||
      editVerdict !== detail.verdict ||
      editPatchReference !== detail.patch_reference ||
      editPatchValidDays !== detail.patch_valid_days);

  const saveMetaDraft = async (): Promise<boolean> => {
    if (!detail || savingMeta || !metaDirty) return false;
    setSavingMeta(true);
    setError("");
    try {
      const updated = await selfTestUpdateMeta({
        id: detail.id,
        note: editNote,
        name: editName,
        testType: editTestType,
        tags: splitTags(editTags),
        modelCode: editModelCode,
        otaVersion: editOtaVersion,
        verdict: editVerdict,
        patchReference: editPatchReference,
        patchValidDays: editPatchValidDays,
      });
      applyDetail(updated);
      await refreshList(updated.id);
      toast.success(t("selftest.saved"));
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setSavingMeta(false);
    }
  };

  const handleSaveMeta = () => void saveMetaDraft();

  const handleSaveAndSwitch = async () => {
    const next = pendingSwitch;
    if (!next) return;
    setSwitching(true);
    const saved = await saveMetaDraft();
    setSwitching(false);
    if (!saved) return;
    setPendingSwitch(null);
    await openRecord(next);
  };

  const handleDiscardAndSwitch = async () => {
    const next = pendingSwitch;
    if (!next) return;
    setPendingSwitch(null);
    await openRecord(next);
  };

  const handleQuickVerdict = async (verdict: SelfTestVerdict) => {
    if (!detail || savingMeta || detail.verdict === verdict) return;
    setError("");
    try {
      const updated = await selfTestUpdateMeta({
        id: detail.id,
        note: detail.note,
        name: detail.name,
        testType: detail.test_type,
        tags: detail.tags,
        modelCode: detail.model_code,
        otaVersion: detail.ota_version,
        verdict,
        patchReference: detail.patch_reference,
        patchValidDays: detail.patch_valid_days,
      });
      applyDetail(updated);
      await refreshList(updated.id);
      toast.success(t("selftest.saved"));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const handleResetMeta = () => {
    if (!detail) return;
    setEditName(detail.name);
    setEditTestType(detail.test_type);
    setEditTags((detail.tags ?? []).join(", "));
    setEditNote(detail.note);
    setEditModelCode(detail.model_code);
    setEditOtaVersion(detail.ota_version);
    setEditVerdict(detail.verdict);
    setEditPatchReference(detail.patch_reference || localDate());
    setEditPatchValidDays(detail.patch_valid_days || 90);
  };

  const quickSetVerdict = async (
    rec: SelfTestSummary,
    verdict: SelfTestVerdict,
  ) => {
    setError("");
    try {
      const updated = await selfTestUpdateMeta({
        id: rec.id,
        note: rec.note,
        name: rec.name,
        testType: rec.test_type,
        tags: rec.tags,
        modelCode: rec.model_code,
        otaVersion: rec.ota_version,
        verdict,
        patchReference: rec.patch_reference,
        patchValidDays: rec.patch_valid_days,
      });
      if (detail?.id === updated.id) applyDetail(updated);
      await refreshList(selectedId ?? undefined);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const requestDelete = (id: string, label: string) => {
    setPendingDelete({ ids: [id], label });
  };

  const requestBulkDelete = (ids: string[]) => {
    if (!ids.length) return;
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

  const handleDelete = async () => {
    if (!pendingDelete || deleting) return;
    const targetIds = pendingDelete.ids;
    const deletedSet = new Set(targetIds);
    setDeleting(true);
    setError("");
    try {
      for (const id of targetIds) {
        await selfTestDelete(id);
      }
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
      setPendingDelete(null);
      await refreshList(nextId ?? undefined);
      if (targetIds.length > 1) {
        toast.success(
          t("selftest.bulkDeletedToast", { count: targetIds.length }),
        );
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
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
        ? await selfTestExportFile(
            targetId,
            format,
            locale(),
            encoding,
            xlsxOpts,
            ids,
          )
        : await selfTestExportFile(
            targetId,
            format,
            locale(),
            encoding,
            xlsxOpts,
          );
      if (!outPath) return;
      setExportedPath(outPath);
      await Promise.resolve(revealPath(outPath)).catch(() => undefined);
      toast.success(t("selftest.exportedToast"), {
        description: outPath,
        timeout: 5000,
        action: desktop()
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
      const baseline =
        compareId && compareId !== detail.id
          ? compareId
          : detail.baseline_id || null;
      const updated = await selfTestRecheck(detail.id, baseline);
      setDetail((current) =>
        current?.id === updated.id
          ? {
              ...current,
              checks: updated.checks ?? [],
              baseline_id: updated.baseline_id,
            }
          : current,
      );
      setRecords(await selfTestList());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setChecking(false);
    }
  };

  const handleCopyDiffMarkdown = async () => {
    if (!detail || !diff) return;
    await copyWithToast(diffMarkdown(detail, diff, records));
  };

  const compareSelected = async () => {
    if (selectedIds.length !== 2) return;
    await handleSelectRecord(selectedIds[0]);
    setCompareId(selectedIds[1]);
    selectDetailTab("diff");
  };

  const recordContextActions = (rec: SelfTestSummary): ContextAction[] => {
    const isPinned = pinnedIds.includes(rec.id);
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
          ]
        : [
            {
              id: "set-baseline",
              label: t("selftest.ctxSetBaseline"),
              icon: GitCompare,
              run: () => setCompareId(rec.id),
            },
          ]),
      {
        id: "verdict-pass",
        label: t("selftest.ctxVerdictPass"),
        icon: CheckCircle2,
        separator: true,
        run: () => quickSetVerdict(rec, "pass"),
      },
      {
        id: "verdict-fail",
        label: t("selftest.ctxVerdictFail"),
        icon: XCircle,
        run: () => quickSetVerdict(rec, "fail"),
      },
      {
        id: "verdict-pending",
        label: t("selftest.ctxVerdictPending"),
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
          const full = await selfTestGet(rec.id);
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
        run: () =>
          requestDelete(
            rec.id,
            `${rec.model_code || rec.model} · ${rec.build}`,
          ),
      },
    ];
    return actions;
  };

  const backupCheck =
    detail && detailPlan
      ? vendorBootBackupCheck(detailPlan, detail.test_type)
      : undefined;
  const checkGroups = groupedChecks(detail?.checks ?? []);
  if (backupCheck) checkGroups.warn.unshift(backupCheck);
  const baselineSummary = detail?.baseline_id
    ? records.find((record) => record.id === detail.baseline_id)
    : undefined;
  const baselineRecord = compareId
    ? records.find((record) => record.id === compareId)
    : undefined;

  const deferredListFilter = useDeferredValue(listFilter);

  const filteredPackages = useMemo(() => {
    if (!detail) return [];
    const q = deferredListFilter.trim().toLowerCase();
    return q
      ? detail.packages.filter((p) => p.toLowerCase().includes(q))
      : detail.packages;
  }, [detail, deferredListFilter]);

  const filteredFeatures = useMemo(() => {
    if (!detail) return [];
    const q = deferredListFilter.trim().toLowerCase();
    return q
      ? detail.features.filter((f) => f.toLowerCase().includes(q))
      : detail.features;
  }, [detail, deferredListFilter]);

  const compareCandidates = useMemo(() => {
    const model = detail?.model_code || detail?.fields.model || "";
    return records
      .filter((record) => record.id !== detail?.id)
      .sort((left, right) => {
        const leftSame = (left.model_code || left.model) === model ? 0 : 1;
        const rightSame = (right.model_code || right.model) === model ? 0 : 1;
        if (leftSame !== rightSame) return leftSame - rightSame;
        return right.collected_at.localeCompare(left.collected_at);
      });
  }, [records, detail]);

  const diffCounts = diff
    ? {
        fields: diff.field_changes.length,
        packages: diff.packages_added.length + diff.packages_removed.length,
        features: diff.features_added.length + diff.features_removed.length,
        drm: diff.drm_facts_added.length + diff.drm_facts_removed.length,
      }
    : { fields: 0, packages: 0, features: 0, drm: 0 };
  const diffTotal =
    diffCounts.fields +
    diffCounts.packages +
    diffCounts.features +
    diffCounts.drm;

  const diffTerm = diffFilter.trim().toLowerCase();
  const shownFieldChanges = useMemo(
    () =>
      !diff
        ? []
        : !diffTerm
          ? diff.field_changes
          : diff.field_changes.filter((c) =>
              `${t(`selftest.field.${c.key}`)} ${c.key} ${c.left} ${c.right}`
                .toLowerCase()
                .includes(diffTerm),
            ),
    [diff, diffTerm],
  );
  const shownDrmAdded = useMemo(
    () =>
      (diff?.drm_facts_added ?? []).filter(
        (x) => !diffTerm || x.toLowerCase().includes(diffTerm),
      ),
    [diff, diffTerm],
  );
  const shownDrmRemoved = useMemo(
    () =>
      (diff?.drm_facts_removed ?? []).filter(
        (x) => !diffTerm || x.toLowerCase().includes(diffTerm),
      ),
    [diff, diffTerm],
  );
  const shownPkgsAdded = useMemo(
    () =>
      (diff?.packages_added ?? []).filter(
        (x) => !diffTerm || x.toLowerCase().includes(diffTerm),
      ),
    [diff, diffTerm],
  );
  const shownPkgsRemoved = useMemo(
    () =>
      (diff?.packages_removed ?? []).filter(
        (x) => !diffTerm || x.toLowerCase().includes(diffTerm),
      ),
    [diff, diffTerm],
  );
  const shownFeatsAdded = useMemo(
    () =>
      (diff?.features_added ?? []).filter(
        (x) => !diffTerm || x.toLowerCase().includes(diffTerm),
      ),
    [diff, diffTerm],
  );
  const shownFeatsRemoved = useMemo(
    () =>
      (diff?.features_removed ?? []).filter(
        (x) => !diffTerm || x.toLowerCase().includes(diffTerm),
      ),
    [diff, diffTerm],
  );
  const shownPkgsSame = useMemo(
    () =>
      (diff?.packages_same ?? []).filter(
        (x) => !diffTerm || x.toLowerCase().includes(diffTerm),
      ),
    [diff, diffTerm],
  );
  const shownFeatsSame = useMemo(
    () =>
      (diff?.features_same ?? []).filter(
        (x) => !diffTerm || x.toLowerCase().includes(diffTerm),
      ),
    [diff, diffTerm],
  );

  const checkField = (check: SelfTestCheck) => {
    const key = check.params?.field || CHECK_FIELD[check.code];
    return FIELD_ORDER.find((field) => field === key);
  };

  const jumpToCheck = (check: SelfTestCheck) => {
    const key = checkField(check);
    if (!key || !detail) return;
    setDetailTab("gms");
    setFieldTarget({ key, recordId: detail.id });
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

  const visibleTabs: ScrollableTabItem<DetailTab>[] = detail
    ? [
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
        {
          id: "drm",
          label: t("selftest.tab.drm"),
          tabId: "selftest-tab-drm",
          panelId: "selftest-panel-drm",
        },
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
        {
          id: "launcher",
          icon: <LayoutGrid size={13} aria-hidden="true" />,
          label: t("selftest.tab.launcher", {
            count: activeLauncherLayout?.items.length ?? 0,
          }),
          tabId: "selftest-tab-launcher",
          panelId: "selftest-panel-launcher",
        },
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

  const actionRef = useRef({
    run: collection.run,
    select: handleSelectRecord,
    clear: handleClearFilters,
    recheck: handleRecheck,
    openCollection: () => collection.onOpenChange(true),
    selectTab: selectDetailTab,
    toggleShortcuts: () => setShortcutsOpen(!shortcutsOpen),
    saveMeta: () => {
      if (metaDirty && !savingMeta) void saveMetaDraft();
    },
    exportExcel: () => {
      if (detail) void handleExport(detail.id, "xlsx");
    },
    metaDirty: Boolean(metaDirty),
    visibleTabs,
  });
  actionRef.current = {
    run: collection.run,
    select: handleSelectRecord,
    clear: handleClearFilters,
    recheck: handleRecheck,
    openCollection: () => collection.onOpenChange(true),
    selectTab: selectDetailTab,
    toggleShortcuts: () => setShortcutsOpen(!shortcutsOpen),
    saveMeta: () => {
      if (metaDirty && !savingMeta) void saveMetaDraft();
    },
    exportExcel: () => {
      if (detail) void handleExport(detail.id, "xlsx");
    },
    metaDirty: Boolean(metaDirty),
    visibleTabs,
  };

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (meta && event.key.toLowerCase() === "s") {
        if (actionRef.current.metaDirty) {
          event.preventDefault();
          actionRef.current.saveMeta();
        }
        return;
      }
      if (
        meta &&
        event.key.toLowerCase() === "e" &&
        !event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault();
        actionRef.current.exportExcel();
        return;
      }
      if (meta && event.key === "Enter") {
        event.preventDefault();
        void actionRef.current.run();
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (
        typing ||
        target?.closest(
          '[role="dialog"], .selftest-checks, .selftest-detail [role="tabpanel"]',
        )
      )
        return;
      const lower = event.key.toLowerCase();
      if (
        event.key === "ArrowDown" ||
        lower === "j" ||
        event.key === "ArrowUp" ||
        lower === "k"
      ) {
        if (!filteredRecords.length) return;
        event.preventDefault();
        const index = filteredRecords.findIndex(
          (record) => record.id === selectedId,
        );
        const down = event.key === "ArrowDown" || lower === "j";
        const nextIndex = down
          ? Math.min(index + 1, filteredRecords.length - 1)
          : Math.max(index - 1, 0);
        const next = filteredRecords[Math.max(nextIndex, 0)];
        if (next && next.id !== selectedId)
          void actionRef.current.select(next.id);
        return;
      }
      if (event.key >= "1" && event.key <= "7") {
        const tab = actionRef.current.visibleTabs[Number(event.key) - 1];
        if (tab) {
          event.preventDefault();
          actionRef.current.selectTab(tab.id);
        }
        return;
      }
      if (lower === "n" && !meta && !event.altKey) {
        event.preventDefault();
        actionRef.current.openCollection();
        return;
      }
      if (lower === "r" && !meta && !event.altKey) {
        event.preventDefault();
        void actionRef.current.recheck();
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        actionRef.current.toggleShortcuts();
        return;
      }
      if (event.key === "Escape") actionRef.current.clear();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, filteredRecords, selectedId]);

  const sidebar = (
    <RecordSidebar
      recordTags={recordTags}
      records={records}
      filteredRecords={filteredRecords}
      recordGroups={recordGroups}
      loadingRecords={loadingRecords}
      selectedId={selectedId}
      compareId={compareId}
      detail={detail}
      selectedIds={selectedIds}
      recordQuery={recordQuery}
      typeFilter={typeFilter}
      resultFilter={resultFilter}
      reviewFilter={reviewFilter}
      modelFilter={modelFilter}
      availableModels={availableModels}
      recordSort={recordSort}
      searchRef={searchRef}
      setRecordQuery={setRecordQuery}
      setTypeFilter={setTypeFilter}
      setResultFilter={setResultFilter}
      setReviewFilter={setReviewFilter}
      setModelFilter={setModelFilter}
      setRecordSort={setRecordSort}
      setSelectedIds={setSelectedIds}
      setCompareId={setCompareId}
      showDiff={() => selectDetailTab("diff")}
      toggleSelectAll={toggleSelectAll}
      toggleSelected={toggleSelected}
      handleSelectRecord={(id) => void handleSelectRecord(id)}
      refreshList={(id) => void refreshList(id)}
      clearFilters={handleClearFilters}
      compareSelected={() => void compareSelected()}
      recordContextActions={recordContextActions}
      handleExport={(id, format) => void handleExport(id, format)}
      pinnedIds={pinnedIds}
      capturedId={capturedId}
      sidebarDensity={sidebarDensity}
      onTogglePin={togglePin}
      onToggleDensity={toggleDensity}
      onExportSelected={(ids) =>
        void handleExport("__all__", "csv", "bom", ids)
      }
      onBulkDelete={requestBulkDelete}
      onImportBackup={onImportBackup}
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
          <header className="selftest-detail-header">
            <div>
              <h2
                ref={recordTitleRef}
                className="selftest-detail-title"
                tabIndex={-1}
                title={t("selftest.doubleClickRename")}
                onDoubleClick={() => {
                  setMetaOpen(true);
                  window.setTimeout(() => {
                    nameInputRef.current?.focus();
                    nameInputRef.current?.select();
                  }, 0);
                }}
              >
                {detail.name ||
                  `${detail.fields.model} · ${detail.fields.build}`}
              </h2>
              <p className="quiet">
                {detail.test_type ? `${detail.test_type} · ` : ""}
                {detail.fields.model} ·{" "}
                <button
                  type="button"
                  className="selftest-meta-chip"
                  title={t("selftest.ctxCopyValue")}
                  onClick={() => void copyWithToast(detail.fields.build)}
                >
                  {detail.fields.build}
                </button>{" "}
                ·{" "}
                <button
                  type="button"
                  className="selftest-meta-chip"
                  title={t("selftest.ctxCopyValue")}
                  onClick={() => void copyWithToast(detail.serial)}
                >
                  {detail.serial}
                </button>{" "}
                · {detail.collected_at.slice(0, 19).replace("T", " ")}
              </p>
              <div className="selftest-detail-checks">
                {capturedId === detail.id ? (
                  <span className="selftest-captured-status" role="status">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    {t("selftest.captureSaved")}
                  </span>
                ) : null}

                {detail.fields.soc_vendor &&
                detail.fields.soc_vendor !== "Unknown" &&
                detail.fields.soc_vendor !== "(not set)" ? (
                  <Badge variant="secondary">
                    {detail.fields.soc_vendor}
                    {detail.fields.soc_model &&
                    detail.fields.soc_model !== "(not set)"
                      ? ` · ${detail.fields.soc_model}`
                      : ""}
                  </Badge>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        className={`selftest-verdict-pill is-${detail.verdict}`}
                        aria-label={`${t("selftest.verdictLabel")}: ${t(`selftest.verdict.${detail.verdict}`)}`}
                      >
                        <span>{t(`selftest.verdict.${detail.verdict}`)}</span>
                        <ChevronDown size={11} aria-hidden="true" />
                      </button>
                    }
                  />
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem
                      onClick={() => void handleQuickVerdict("pass")}
                    >
                      <CheckCircle2 aria-hidden="true" />
                      {t("selftest.verdict.pass")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => void handleQuickVerdict("fail")}
                    >
                      <XCircle aria-hidden="true" />
                      {t("selftest.verdict.fail")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => void handleQuickVerdict("pending")}
                    >
                      {t("selftest.verdict.pending")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                {baselineSummary ? (
                  <span className="quiet">
                    {t("selftest.autoBaseline", {
                      name: baselineSummary.name || baselineSummary.id,
                    })}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="settings-actions">
              <Button
                variant={detailPlan?.ready ? "outline" : "secondary"}
                size="sm"
                onClick={() => setReviewOpen(true)}
              >
                <ShieldCheck aria-hidden="true" />
                {t("selftest.review.open")}
                {detailPlan
                  ? ` ${detailPlan.counts.confirmed + detailPlan.counts.waived}/${detailPlan.counts.required}`
                  : null}
              </Button>
              {checkGroups.error.length ? (
                <Button size="sm" onClick={() => checksRef.current?.focus()}>
                  <AlertTriangle aria-hidden="true" />
                  {t("selftest.reviewIssues")}
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleCopyMarkdown()}
              >
                <Copy aria-hidden="true" />
                {t("selftest.copyMarkdown")}
              </Button>
              <div className="selftest-split-btn">
                <Button
                  variant="default"
                  size="sm"
                  className="selftest-export-primary"
                  title={`${t("selftest.exportXlsx")} (Ctrl+E)`}
                  onClick={() => void handleExport(detail.id, "xlsx")}
                >
                  <FileSpreadsheet aria-hidden="true" />
                  {t("selftest.exportExcelShort")}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="default"
                        size="icon-sm"
                        className="selftest-export-caret"
                        aria-label={t("selftest.exportMore")}
                        title={t("selftest.exportMore")}
                      >
                        <ChevronDown aria-hidden="true" />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onClick={() => void handleExport(detail.id, "markdown")}
                    >
                      {t("selftest.exportMd")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => void handleExport(detail.id, "json")}
                    >
                      {t("selftest.exportJson")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => void handleExport(detail.id, "csv")}
                    >
                      {t("selftest.exportCsv")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {(
                      [
                        ["bom", "selftest.encodingBom"],
                        ["utf8", "selftest.encodingUtf8"],
                        ["gbk", "selftest.encodingGbk"],
                      ] as const
                    ).map(([encoding, label]) => (
                      <DropdownMenuItem
                        key={encoding}
                        onClick={() =>
                          void handleExport(detail.id, "txt4", encoding)
                        }
                      >
                        {t("selftest.exportTxt4")} · {t(label)}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("selftest.moreActions")}
                      title={t("selftest.moreActions")}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => void handleCopyMarkdown()}>
                    <Copy aria-hidden="true" />
                    {t("selftest.copyMarkdown")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() =>
                      requestDelete(
                        detail.id,
                        `${detail.model_code || detail.fields.model} · ${detail.fields.build}`,
                      )
                    }
                  >
                    <Trash2 aria-hidden="true" />
                    {t("selftest.delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          {exportedPath ? (
            <p className="quiet break-all" role="status" title={exportedPath}>
              {t("selftest.exported", { path: compactPath(exportedPath, 64) })}
            </p>
          ) : null}

          <div className="selftest-meta-toggle">
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={metaOpen}
              onClick={() => setMetaOpen((open) => !open)}
            >
              <ChevronDown
                className={metaOpen ? "is-open" : ""}
                aria-hidden="true"
              />
              {t("selftest.recordInfo")}
            </Button>
            <span className="quiet">
              {detail.test_type || "-"} ·{" "}
              {t(`selftest.verdict.${detail.verdict}`)}
            </span>
            {metaDirty ? (
              <span className="selftest-unsaved">{t("selftest.unsaved")}</span>
            ) : null}
          </div>

          {metaOpen ? (
            <div className="selftest-meta-bar">
              <div className="selftest-meta-row">
                <Field
                  className="selftest-field-name"
                  label={t("selftest.name")}
                >
                  <Input
                    ref={nameInputRef}
                    aria-label={t("selftest.name")}
                    value={editName}
                    placeholder={t("selftest.namePlaceholder")}
                    onChange={(e) => setEditName(e.target.value)}
                  />
                </Field>
                <Field
                  className="selftest-field-type"
                  label={t("selftest.testType")}
                >
                  <select
                    className="cal-model-select"
                    aria-label={t("selftest.testType")}
                    value={editTestType}
                    onChange={(e) =>
                      setEditTestType(e.target.value as TestType)
                    }
                  >
                    <option value="">{t("selftest.type.NONE")}</option>
                    {TEST_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {t(`selftest.type.${type}`)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  className="selftest-field-verdict"
                  label={t("selftest.verdictLabel")}
                >
                  <select
                    className="cal-model-select"
                    aria-label={t("selftest.verdictLabel")}
                    value={editVerdict}
                    onChange={(e) =>
                      setEditVerdict(e.target.value as SelfTestVerdict)
                    }
                  >
                    <option value="pending">
                      {t("selftest.verdict.pending")}
                    </option>
                    <option value="pass">{t("selftest.verdict.pass")}</option>
                    <option value="fail">{t("selftest.verdict.fail")}</option>
                  </select>
                </Field>
              </div>
              <div className="selftest-meta-row">
                <Field
                  className="selftest-field-tags"
                  label={t("selftest.tags")}
                >
                  <Input
                    aria-label={t("selftest.tags")}
                    value={editTags}
                    placeholder={t("selftest.tagsPlaceholder")}
                    onChange={(e) => setEditTags(e.target.value)}
                  />
                </Field>
                <Field
                  className="selftest-field-date"
                  label={t("selftest.patchReference")}
                >
                  <Input
                    type="date"
                    aria-label={t("selftest.patchReference")}
                    value={editPatchReference}
                    onChange={(e) => setEditPatchReference(e.target.value)}
                  />
                </Field>
                <Field
                  className="selftest-field-days"
                  label={t("selftest.patchValidDays")}
                >
                  <Input
                    type="number"
                    min={1}
                    max={3650}
                    aria-label={t("selftest.patchValidDays")}
                    value={editPatchValidDays}
                    onChange={(e) =>
                      setEditPatchValidDays(Number(e.target.value) || 0)
                    }
                  />
                </Field>
              </div>
              <div className="selftest-meta-row">
                <Field
                  className="selftest-field-short"
                  label={t("selftest.modelCode")}
                >
                  <Input
                    aria-label={t("selftest.modelCode")}
                    value={editModelCode}
                    placeholder={t("selftest.modelCode")}
                    onChange={(e) => setEditModelCode(e.target.value)}
                  />
                </Field>
                <Field
                  className="selftest-field-short"
                  label={t("selftest.otaVersion")}
                >
                  <Input
                    aria-label={t("selftest.otaVersion")}
                    value={editOtaVersion}
                    placeholder={t("selftest.otaVersion")}
                    onChange={(e) => setEditOtaVersion(e.target.value)}
                  />
                </Field>
                <Field
                  className="selftest-field-note"
                  label={t("selftest.note")}
                >
                  <Input
                    aria-label={t("selftest.note")}
                    value={editNote}
                    placeholder={t("selftest.notePlaceholder")}
                    onChange={(e) => setEditNote(e.target.value)}
                  />
                </Field>
                <div className="selftest-field selftest-field-submit">
                  <span
                    className="selftest-field-label selftest-unsaved"
                    aria-live="polite"
                  >
                    {metaDirty ? t("selftest.unsaved") : "\u00a0"}
                  </span>
                  <div className="selftest-submit-actions">
                    {metaDirty ? (
                      <Button
                        variant="ghost"
                        disabled={savingMeta}
                        onClick={handleResetMeta}
                      >
                        {t("selftest.discard")}
                      </Button>
                    ) : null}
                    <Button
                      variant={metaDirty ? "default" : "outline"}
                      disabled={savingMeta || !metaDirty}
                      onClick={() => void handleSaveMeta()}
                    >
                      {savingMeta ? <Spinner aria-hidden="true" /> : null}
                      {t("selftest.saveNote")}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          <ScrollableTabs
            tabs={visibleTabs}
            value={detailTab}
            onChange={selectDetailTab}
            ariaLabel={t("selftest.detailTabs")}
            scrollKey={detail.id}
          />

          {detailTab === "gms" ? (
            <KeyValueList
              role="tabpanel"
              id="selftest-panel-gms"
              labelledBy="selftest-tab-gms"
              tabIndex={0}
              items={FIELD_ORDER.map((key) => {
                const highlighted =
                  fieldTarget?.key === key &&
                  fieldTarget.recordId === detail.id;
                const value = detail.fields[key] ?? "(not set)";
                const countdown =
                  key === "patch"
                    ? patchCountdown(
                        value,
                        detail.patch_reference,
                        detail.patch_valid_days,
                      )
                    : null;
                return {
                  key,
                  label: t(`selftest.field.${key}`),
                  value,
                  badge: countdown ? (
                    <Badge
                      variant="outline"
                      className={`selftest-patch-pill${countdown.expired ? " selftest-tone-error" : countdown.soon ? " selftest-tone-warn" : ""}`}
                    >
                      {countdown.expired
                        ? t("selftest.patchExpiredAgo", {
                            days: Math.abs(countdown.remainingDays),
                          })
                        : t("selftest.patchDaysLeft", {
                            days: countdown.remainingDays,
                          })}
                    </Badge>
                  ) : undefined,
                  highlighted,
                  rowRef: highlighted ? checkFieldRef : undefined,
                };
              })}
            />
          ) : null}

          {detailTab === "drm" ? (
            <DrmPanel facts={detail.drm_facts} sections={detail.drm_sections} />
          ) : null}

          {detailTab === "hardware" && detail.hardware ? (
            <HardwarePanel hardware={detail.hardware} />
          ) : null}

          {detailTab === "packages" || detailTab === "features" ? (
            <FilterableMonoList
              items={
                detailTab === "packages" ? filteredPackages : filteredFeatures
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
              onToggleChangedOnly={toggleChangedOnly}
              shownFieldChanges={shownFieldChanges}
              shownDrmAdded={shownDrmAdded}
              shownDrmRemoved={shownDrmRemoved}
              shownPkgsAdded={shownPkgsAdded}
              shownPkgsRemoved={shownPkgsRemoved}
              shownFeatsAdded={shownFeatsAdded}
              shownFeatsRemoved={shownFeatsRemoved}
              shownPkgsSame={shownPkgsSame}
              shownFeatsSame={shownFeatsSame}
              handleSwapDiff={() => void handleSwapDiff()}
              handleCopyDiffMarkdown={handleCopyDiffMarkdown}
            />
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
    <>
      <SelfTestWorkspace
        active={active}
        notice={
          <>
            {!desktop() ? (
              <p className="selftest-browser-note" role="status">
                {t("app.browserPreview")}
              </p>
            ) : null}

            {error || (collection.error && !collection.open) ? (
              <p role="alert" className="cal-region-error">
                {error || collection.error}
              </p>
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
            recheckDisabled={collection.collecting || savingMeta}
            onRecheck={() => void handleRecheck()}
            getAction={(check) => {
              if (check === backupCheck) {
                return {
                  label: t(
                    check.code === "vendor_boot_backup_pending"
                      ? "selftest.vendorBootReviewAction"
                      : "selftest.vendorBootBackupAction",
                  ),
                  run: () => setReviewOpen(true),
                };
              }
              if (checkField(check)) {
                return {
                  label: t("selftest.jumpToField"),
                  run: () => jumpToCheck(check),
                };
              }
              if (check.code.startsWith("gemini_")) {
                return {
                  label: t("selftest.launcher.viewLayout"),
                  run: () => setDetailTab("launcher"),
                };
              }
            }}
          />
        }
      />

      <Dialog
        open={!!pendingSwitch}
        onOpenChange={(open) => {
          if (!open && !switching) setPendingSwitch(null);
        }}
      >
        <DialogContent className="settings-dialog selftest-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="workspace-dialog-title">
              {t("selftest.unsavedTitle")}
            </DialogTitle>
            <DialogDescription>{t("selftest.unsavedBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={switching}
              onClick={() => setPendingSwitch(null)}
            >
              {t("selftest.cancel")}
            </Button>
            <Button
              variant="ghost"
              disabled={switching}
              onClick={() => void handleDiscardAndSwitch()}
            >
              {t("selftest.discard")}
            </Button>
            <Button
              disabled={switching}
              onClick={() => void handleSaveAndSwitch()}
            >
              {switching ? <Spinner aria-hidden="true" /> : null}
              {t("selftest.saveAndSwitch")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {detail ? (
        <ReviewDialog
          open={reviewOpen}
          record={detail}
          baselineId={compareId || detail.baseline_id || undefined}
          onOpenChange={setReviewOpen}
          onSaved={(updated) => {
            applyDetail(updated);
            void refreshList(updated.id);
          }}
        />
      ) : null}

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
    </>
  );
}
