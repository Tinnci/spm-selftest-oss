import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";
import {
  Download,
  GitCompare,
  Inbox,
  Lock,
  Pin,
  RefreshCw,
  Rows2,
  Rows3,
  SearchX,
  ShieldCheck,
  Smartphone,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  SelfTestExportFormat,
  SelfTestRecord,
  SelfTestSummary,
} from "@/api/self_test";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/empty-state";
import { HighlightText } from "@/components/ui/highlight-text";
import { NativeSelect } from "@/components/ui/select";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ContextTarget, type ContextAction } from "@/components/context-menu";
import { locale } from "@/i18n";
import { TEST_TYPES } from "@/selftest/constants";
import { formatIsoTimestamp, formatRelativeTime } from "@/selftest/date";
import {
  formatRecordPrimaryLabel,
  parseRecordIdentity,
} from "@/selftest/record-identity";
import type { RecordTagVisibility } from "@/preferences";
import type { RecordSort } from "@/hooks/useRecordBrowser";
import {
  checkStatusLabel,
  checkStatusTone,
  checkStatusVariant,
} from "@/selftest/checks";

export type RecordGroup = {
  key: string;
  label: string;
  items: SelfTestSummary[];
};

type VirtualRow =
  | { kind: "header"; key: string; label: string }
  | { kind: "item"; key: string; rec: SelfTestSummary };

const VIRTUALIZE_THRESHOLD = 40;
const LIST_GAP = 6;
const OVERSCAN = 6;
const DEFAULT_VIEWPORT_HEIGHT = 900;
const HEADER_HEIGHT_ESTIMATE = 38;
const ITEM_HEIGHT_COMPACT = 68;
const ITEM_HEIGHT_COMFORTABLE = 128;

function estimateRowHeight(
  row: VirtualRow,
  density: "comfortable" | "compact",
): number {
  if (row.kind === "header") return HEADER_HEIGHT_ESTIMATE;
  return density === "compact" ? ITEM_HEIGHT_COMPACT : ITEM_HEIGHT_COMFORTABLE;
}

function findOffsetIndex(offsets: number[], target: number): number {
  let low = 0;
  let high = Math.max(0, offsets.length - 2);
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (offsets[mid] <= target) low = mid;
    else high = mid - 1;
  }
  return low;
}

function measureElementHeight(el: HTMLElement, isHeader: boolean): number {
  const height = el.getBoundingClientRect().height;
  if (!isHeader) return height;
  const style = window.getComputedStyle(el);
  const marginTop = Number.parseFloat(style.marginTop) || 0;
  const marginBottom = Number.parseFloat(style.marginBottom) || 0;
  return height + marginTop + marginBottom;
}

const RecordRow = memo(function RecordRow({
  rec,
  recordTags,
  recordQuery,
  isSelected,
  isCompare,
  isPinned,
  isCaptured,
  isChecked,
  isBaseOsReferenced,
  isJumpHighlighted,
  hasOtherDetail,
  sidebarDensity,
  shiftKeyRef,
  toggleSelected,
  setCompareId,
  showDiff,
  handleSelectRecord,
  recordContextActions,
  onTogglePin,
  rowKey,
  onMeasureRow,
}: {
  rec: SelfTestSummary;
  recordTags: RecordTagVisibility;
  recordQuery: string;
  isSelected: boolean;
  isCompare: boolean;
  isPinned: boolean;
  isCaptured: boolean;
  isChecked: boolean;
  isBaseOsReferenced: boolean;
  isJumpHighlighted?: boolean;
  hasOtherDetail: boolean;
  sidebarDensity: "comfortable" | "compact";
  shiftKeyRef: RefObject<boolean>;
  toggleSelected: (id: string, shiftKey?: boolean) => void;
  setCompareId: (value: string) => void;
  showDiff: () => void;
  handleSelectRecord: (id: string) => void;
  recordContextActions: (record: SelfTestSummary) => ContextAction[];
  onTogglePin?: (id: string) => void;
  rowKey: string;
  onMeasureRow?: (key: string, el: HTMLLIElement | null) => void;
}) {
  const { t } = useTranslation();
  const refCallback = useCallback(
    (node: HTMLLIElement | null) => {
      onMeasureRow?.(rowKey, node);
    },
    [onMeasureRow, rowKey],
  );
  const identity = parseRecordIdentity(rec);
  const primaryLabel = formatRecordPrimaryLabel(rec);
  const trimmedQuery = recordQuery.trim().toLowerCase();
  const showRawBuildForSearch =
    Boolean(trimmedQuery) &&
    !primaryLabel.toLowerCase().includes(trimmedQuery) &&
    (rec.build.toLowerCase().includes(trimmedQuery) ||
      rec.name.toLowerCase().includes(trimmedQuery));
  const secondaryText = showRawBuildForSearch
    ? [identity.testType, rec.build].filter(Boolean).join(" · ")
    : [
        identity.testType,
        identity.isCustomName ? identity.versionLabel : null,
        identity.patch || identity.buildDate,
        identity.nonUserBuildType,
      ]
        .filter(Boolean)
        .join(" · ");
  const pinLabel = isPinned ? t("selftest.ctxUnpin") : t("selftest.ctxPin");
  const compareLabel = t("selftest.ctxCompareWithCurrent");

  return (
    <li
      ref={onMeasureRow ? refCallback : undefined}
      data-record-id={rec.id}
      data-status={rec.check_status}
      style={onMeasureRow ? { flexShrink: 0 } : undefined}
      className={`selftest-record-item${isSelected ? " is-active" : ""}${isCompare ? " is-baseline" : ""}${isPinned ? " is-pinned" : ""}${isCaptured ? " is-fresh" : ""}${isJumpHighlighted ? " is-jump-highlight is-warn" : ""}`}
    >
      <ContextTarget
        title={`${rec.model_code || rec.model} · ${rec.build}`}
        actions={recordContextActions(rec)}
      >
        <div className="selftest-record-card">
          <span
            className="selftest-record-check-wrap"
            onClickCapture={(e) => {
              shiftKeyRef.current = e.shiftKey;
            }}
          >
            <Checkbox
              className="selftest-record-check"
              checked={isChecked}
              onCheckedChange={() => {
                const shift = shiftKeyRef.current;
                shiftKeyRef.current = false;
                toggleSelected(rec.id, shift);
              }}
              aria-label={`${t("selftest.selectRecordCheckbox")}: ${rec.name || rec.model_code || rec.model}`}
            />
          </span>
          <Button
            variant="plain"
            size="plain"
            type="button"
            className="selftest-record-btn"
            aria-current={isSelected ? "true" : undefined}
            onClick={(e) => {
              if (e.altKey && hasOtherDetail) {
                e.preventDefault();
                setCompareId(rec.id);
                showDiff();
                return;
              }
              void handleSelectRecord(rec.id);
            }}
          >
            <div className="selftest-record-top">
              <strong title={identity.tooltip}>
                <Smartphone size={13} aria-hidden="true" />
                <span>
                  <HighlightText text={primaryLabel} query={recordQuery} />
                </span>
              </strong>
            </div>
            <div className="selftest-record-meta">
              <span
                className="selftest-record-build"
                title={identity.fullBuild || undefined}
              >
                <HighlightText
                  text={secondaryText || rec.build}
                  query={recordQuery}
                />
              </span>
              <time
                className="quiet"
                dateTime={rec.collected_at}
                title={formatIsoTimestamp(rec.collected_at)}
              >
                {formatRelativeTime(rec.collected_at, locale())}
              </time>
            </div>
            <div className="selftest-record-badges">
              {rec.is_preflight && (
                <Badge variant="secondary">{t("selftest.pf.short")}</Badge>
              )}
              {rec.locked_baseline ? (
                <Badge
                  variant="outline"
                  className="selftest-badge-locked-baseline"
                >
                  <Lock size={10} aria-hidden="true" />
                  <ShieldCheck size={11} aria-hidden="true" />
                  {isBaseOsReferenced
                    ? t("selftest.baseline.baseOsLockedBadge")
                    : t("selftest.baseline.lockedBadge")}
                </Badge>
              ) : isBaseOsReferenced ? (
                <Badge variant="outline" className="selftest-cts-badge">
                  {t("selftest.baseline.baseOsBadge")}
                </Badge>
              ) : null}
              {rec.tags?.includes("cts-deviceinfo") ? (
                <Badge variant="outline" className="selftest-cts-badge">
                  CTS
                </Badge>
              ) : null}
              {isCompare ? (
                <Badge variant="secondary" className="selftest-badge-baseline">
                  {t("selftest.diffCompareBadge")}
                </Badge>
              ) : null}
              {recordTags.checks ? (
                <Badge
                  variant={checkStatusVariant(rec.check_status)}
                  className={checkStatusTone(rec.check_status)}
                >
                  {checkStatusLabel(rec.check_status)}
                  {rec.check_errors
                    ? ` ${rec.check_errors}`
                    : rec.check_warnings
                      ? ` ${rec.check_warnings}`
                      : ""}
                </Badge>
              ) : null}
              {recordTags.verdict ? (
                <Badge
                  variant={
                    rec.verdict === "pass"
                      ? "secondary"
                      : rec.verdict === "fail"
                        ? "destructive"
                        : "outline"
                  }
                >
                  {t(`selftest.verdict.${rec.verdict}`)}
                </Badge>
              ) : null}
              {recordTags.review ? (
                <Badge
                  variant="outline"
                  className={
                    rec.review_pending && rec.review_pending > 0
                      ? "selftest-tone-warn"
                      : rec.review_status === "ready"
                        ? "selftest-tone-pass"
                        : rec.review_status === "blocked"
                          ? "selftest-tone-error"
                          : "selftest-tone-warn"
                  }
                >
                  {rec.review_pending && rec.review_pending > 0
                    ? `${t("selftest.review.state.pending")} ${rec.review_pending}`
                    : t(
                        `selftest.review.state.${rec.review_status || "pending"}`,
                      )}
                </Badge>
              ) : null}
            </div>
            {sidebarDensity !== "compact" &&
            ((recordTags.soc &&
              rec.soc_vendor &&
              rec.soc_vendor !== "Unknown" &&
              rec.soc_vendor !== "(not set)") ||
              (recordTags.android && rec.android)) ? (
              <div className="selftest-record-hw">
                {recordTags.soc &&
                rec.soc_vendor &&
                rec.soc_vendor !== "Unknown" &&
                rec.soc_vendor !== "(not set)" ? (
                  <span>
                    {rec.soc_vendor}
                    {rec.soc_model && rec.soc_model !== "(not set)"
                      ? ` · ${rec.soc_model}`
                      : ""}
                  </span>
                ) : null}
                {recordTags.android && rec.android ? (
                  <span>Android {rec.android}</span>
                ) : null}
              </div>
            ) : null}
            {sidebarDensity !== "compact" &&
            recordTags.tags &&
            rec.tags.length ? (
              <p className="selftest-record-tags">{rec.tags.join(" · ")}</p>
            ) : null}
            {sidebarDensity !== "compact" && rec.note ? (
              <p className="selftest-record-note">{rec.note}</p>
            ) : null}
          </Button>
          <div className="selftest-card-actions">
            {onTogglePin ? (
              <Button
                variant="plain"
                size="plain"
                type="button"
                className={`selftest-pin-btn${isPinned ? " is-pinned" : ""}`}
                aria-label={pinLabel}
                title={pinLabel}
                aria-pressed={isPinned}
                onClick={() => onTogglePin(rec.id)}
              >
                <Pin size={12} aria-hidden="true" />
              </Button>
            ) : null}
            {hasOtherDetail ? (
              <Button
                variant="plain"
                size="plain"
                type="button"
                className="selftest-quick-compare"
                aria-label={compareLabel}
                title={compareLabel}
                onClick={() => {
                  setCompareId(rec.id);
                  showDiff();
                }}
              >
                <GitCompare size={13} aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>
      </ContextTarget>
    </li>
  );
});

export const RecordSidebar = memo(function RecordSidebar({
  recordTags,
  records,
  filteredRecords,
  recordGroups,
  loadingRecords,
  selectedId,
  compareId,
  detail,
  detailId,
  selectedIds,
  recordQuery,
  typeFilter,
  resultFilter,
  reviewFilter,
  modelFilter = "all",
  availableModels = [],
  recordSort,
  searchRef,
  setRecordQuery,
  setTypeFilter,
  setResultFilter,
  setReviewFilter,
  setModelFilter,
  setRecordSort,
  setSelectedIds,
  setCompareId,
  showDiff,
  toggleSelectAll,
  toggleSelected,
  handleSelectRecord,
  refreshList,
  clearFilters,
  compareSelected,
  recordContextActions,
  handleExport,
  pinnedIds = [],
  baseOsReferencedIds,
  capturedId,
  jumpTarget,
  sidebarDensity = "comfortable",
  onTogglePin,
  onToggleDensity,
  onExportSelected,
  onBulkDelete,
  onImportBackup,
  onImportCts,
  extraBulkActions,
  outdatedActiveCount = 0,
  onPreviewOutdatedRules,
}: {
  recordTags: RecordTagVisibility;
  records: SelfTestSummary[];
  filteredRecords: SelfTestSummary[];
  recordGroups: RecordGroup[];
  loadingRecords: boolean;
  selectedId: string | null;
  compareId: string;
  detail?: SelfTestRecord | null;
  detailId?: string | null;
  selectedIds: string[];
  recordQuery: string;
  typeFilter: string;
  resultFilter: string;
  reviewFilter: string;
  modelFilter?: string;
  availableModels?: { value: string; label: string }[];
  recordSort: RecordSort;
  searchRef: RefObject<HTMLInputElement | null>;
  setRecordQuery: (value: string) => void;
  setTypeFilter: (value: string) => void;
  setResultFilter: (value: string) => void;
  setReviewFilter: (value: string) => void;
  setModelFilter?: (value: string) => void;
  setRecordSort: (value: RecordSort) => void;
  setSelectedIds: (value: string[]) => void;
  setCompareId: (value: string) => void;
  showDiff: () => void;
  toggleSelectAll: () => void;
  toggleSelected: (id: string, shiftKey?: boolean) => void;
  handleSelectRecord: (id: string) => void;
  refreshList: (id?: string) => void;
  clearFilters: () => void;
  compareSelected: () => void;
  recordContextActions: (record: SelfTestSummary) => ContextAction[];
  handleExport: (id: string, format: SelfTestExportFormat) => void;
  pinnedIds?: string[];
  baseOsReferencedIds?: ReadonlySet<string>;
  capturedId?: string;
  jumpTarget?: { ids: string[]; nonce: number } | null;
  sidebarDensity?: "comfortable" | "compact";
  onTogglePin?: (id: string) => void;
  onToggleDensity?: () => void;
  onExportSelected?: (ids: string[]) => void;
  onBulkDelete?: (ids: string[]) => void;
  onImportBackup?: () => void;
  onImportCts?: () => void;
  extraBulkActions?: ReactNode;
  outdatedActiveCount?: number;
  onPreviewOutdatedRules?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const currentLocale = i18n.resolvedLanguage ?? locale();
  const recordTagsKey = `${Number(recordTags.checks)}${Number(recordTags.soc)}${Number(recordTags.verdict)}${Number(recordTags.android)}${Number(recordTags.review)}${Number(recordTags.tags)}`;
  const filtersId = useId();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const shiftKeyRef = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);
  const rowElementsRef = useRef<Map<string, HTMLLIElement>>(new Map());
  const [measuredHeights, setMeasuredHeights] = useState<Map<string, number>>(
    () => new Map(),
  );
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [widthVersion, setWidthVersion] = useState(0);
  const prevWidthRef = useRef(0);
  const prevSelectedIdRef = useRef<string | null>(null);
  const prevMeasureContextRef = useRef({ recordTagsKey, currentLocale });
  const scrollRafRef = useRef<number | null>(null);
  const currentDetailId =
    detailId !== undefined ? detailId : (detail?.id ?? null);
  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const jumpHighlightSet = useMemo(
    () => (jumpTarget?.ids.length ? new Set(jumpTarget.ids) : null),
    [jumpTarget],
  );
  const virtualRows = useMemo<VirtualRow[]>(() => {
    const out: VirtualRow[] = [];
    for (const group of recordGroups) {
      out.push({
        kind: "header",
        key: `group:${group.key}`,
        label: group.label,
      });
      for (const rec of group.items) {
        out.push({
          kind: "item",
          key: `item:${rec.id}`,
          rec,
        });
      }
    }
    return out;
  }, [recordGroups]);
  const isVirtualized = virtualRows.length > VIRTUALIZE_THRESHOLD;
  const { offsets, totalHeight } = useMemo(() => {
    const nextOffsets = new Array<number>(virtualRows.length + 1);
    nextOffsets[0] = 0;
    for (let i = 0; i < virtualRows.length; i += 1) {
      const row = virtualRows[i];
      const key = `${sidebarDensity}:${row.key}`;
      const height =
        measuredHeights.get(key) ?? estimateRowHeight(row, sidebarDensity);
      nextOffsets[i + 1] = nextOffsets[i] + height + LIST_GAP;
    }
    const lastOffset = nextOffsets[virtualRows.length];
    return {
      offsets: nextOffsets,
      totalHeight: lastOffset > LIST_GAP ? lastOffset - LIST_GAP : 0,
    };
  }, [virtualRows, sidebarDensity, measuredHeights]);

  const effectiveViewport =
    viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
  const effectiveScrollTop = Math.min(
    scrollTop,
    Math.max(0, totalHeight - effectiveViewport),
  );
  const startIndex = isVirtualized
    ? Math.max(0, findOffsetIndex(offsets, effectiveScrollTop) - OVERSCAN)
    : 0;
  const endIndex = isVirtualized
    ? Math.min(
        virtualRows.length,
        findOffsetIndex(offsets, effectiveScrollTop + effectiveViewport) +
          1 +
          OVERSCAN,
      )
    : virtualRows.length;
  const topPad =
    isVirtualized && startIndex > 0
      ? Math.max(0, offsets[startIndex] - LIST_GAP)
      : 0;
  const bottomPad =
    isVirtualized && endIndex < virtualRows.length
      ? Math.max(0, totalHeight - offsets[endIndex])
      : 0;

  const registerRowElement = useCallback(
    (key: string, node: HTMLLIElement | null) => {
      if (node) rowElementsRef.current.set(key, node);
      else rowElementsRef.current.delete(key);
    },
    [],
  );

  useEffect(() => {
    const el = listRef.current;
    if (!isVirtualized) {
      setScrollTop(0);
      return;
    }
    if (!el) return;
    const updateSize = () => {
      const nextHeight = el.clientHeight;
      setViewportHeight((prev) => (prev === nextHeight ? prev : nextHeight));
      const nextWidth = el.clientWidth;
      if (
        prevWidthRef.current > 0 &&
        nextWidth > 0 &&
        Math.abs(prevWidthRef.current - nextWidth) > 1
      ) {
        setMeasuredHeights((prev) => (prev.size ? new Map() : prev));
        setWidthVersion((v) => v + 1);
      }
      if (nextWidth > 0) prevWidthRef.current = nextWidth;
    };
    updateSize();
    setScrollTop(el.scrollTop);
    const onScroll = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        setScrollTop(el.scrollTop);
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const observer =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(updateSize)
        : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      observer?.disconnect();
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [isVirtualized, loadingRecords]);

  useEffect(() => {
    const prev = prevMeasureContextRef.current;
    if (
      prev.recordTagsKey === recordTagsKey &&
      prev.currentLocale === currentLocale
    ) {
      return;
    }
    prevMeasureContextRef.current = { recordTagsKey, currentLocale };
    setMeasuredHeights((current) => (current.size ? new Map() : current));
  }, [recordTagsKey, currentLocale]);

  useEffect(() => {
    const validKeys = new Set<string>();
    for (const rec of records) validKeys.add(`item:${rec.id}`);
    for (const group of recordGroups) validKeys.add(`group:${group.key}`);
    setMeasuredHeights((prev) => {
      if (!prev.size) return prev;
      let next: Map<string, number> | null = null;
      for (const cacheKey of prev.keys()) {
        const sep = cacheKey.indexOf(":");
        const rowKey = sep >= 0 ? cacheKey.slice(sep + 1) : cacheKey;
        if (!validKeys.has(rowKey)) {
          if (!next) next = new Map(prev);
          next.delete(cacheKey);
        }
      }
      return next ?? prev;
    });
  }, [records, recordGroups]);

  useLayoutEffect(() => {
    if (!isVirtualized) return;
    const updates: Array<[string, number]> = [];
    for (const [key, node] of rowElementsRef.current) {
      if (!node.isConnected) continue;
      const measured = measureElementHeight(node, key.startsWith("group:"));
      if (measured <= 0) continue;
      const cacheKey = `${sidebarDensity}:${key}`;
      updates.push([cacheKey, measured]);
    }
    if (!updates.length) return;
    setMeasuredHeights((prev) => {
      let next: Map<string, number> | null = null;
      for (const [cacheKey, measured] of updates) {
        const previous = prev.get(cacheKey);
        if (previous === undefined || Math.abs(previous - measured) > 1) {
          if (!next) next = new Map(prev);
          next.set(cacheKey, measured);
        }
      }
      return next ?? prev;
    });
  }, [
    isVirtualized,
    startIndex,
    endIndex,
    sidebarDensity,
    virtualRows,
    recordTagsKey,
    currentLocale,
    widthVersion,
  ]);

  useEffect(() => {
    if (!selectedId) {
      prevSelectedIdRef.current = null;
      return;
    }
    if (!isVirtualized) {
      prevSelectedIdRef.current = selectedId;
      return;
    }
    if (prevSelectedIdRef.current === selectedId) return;
    const el = listRef.current;
    if (!el || el.clientHeight <= 0) return;
    prevSelectedIdRef.current = selectedId;
    const rowIndex = virtualRows.findIndex(
      (row) => row.kind === "item" && row.rec.id === selectedId,
    );
    if (rowIndex < 0) return;
    const top = offsets[rowIndex];
    const bottom = offsets[rowIndex + 1] - LIST_GAP;
    if (top < el.scrollTop) {
      el.scrollTop = top;
    } else if (bottom > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, bottom - el.clientHeight);
    }
  }, [isVirtualized, selectedId, virtualRows, offsets]);

  const lastJumpNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!jumpTarget || !jumpTarget.ids.length) {
      lastJumpNonceRef.current = null;
      return;
    }
    if (lastJumpNonceRef.current === jumpTarget.nonce) return;
    const el = listRef.current;
    if (!el) return;
    const targetIds = new Set(jumpTarget.ids);
    const rowIndex = virtualRows.findIndex(
      (row) => row.kind === "item" && targetIds.has(row.rec.id),
    );
    if (rowIndex < 0) return;
    lastJumpNonceRef.current = jumpTarget.nonce;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (isVirtualized) {
      const top = offsets[rowIndex];
      const bottom = offsets[rowIndex + 1] - LIST_GAP;
      const desiredTop = Math.max(
        0,
        top - Math.max(0, (el.clientHeight - (bottom - top)) / 2),
      );
      if (typeof el.scrollTo === "function") {
        el.scrollTo({
          top: desiredTop,
          behavior: reduceMotion ? "auto" : "smooth",
        });
      } else {
        el.scrollTop = desiredTop;
      }
      return;
    }
    const firstId = (
      virtualRows[rowIndex] as Extract<VirtualRow, { kind: "item" }>
    ).rec.id;
    const esc = (v: string) => v.replace(/["\\]/g, "\\$&");
    const row = el.querySelector<HTMLElement>(
      `[data-record-id="${esc(firstId)}"]`,
    );
    row?.scrollIntoView?.({
      block: "center",
      behavior: reduceMotion ? "auto" : "smooth",
    });
  }, [isVirtualized, jumpTarget, virtualRows, offsets]);
  const activeFilters: Array<{
    key: "type" | "result" | "review" | "model" | "sort";
    label: string;
    clear: () => void;
  }> = [];
  if (typeFilter !== "all") {
    activeFilters.push({
      key: "type",
      label: t(`selftest.type.${typeFilter}`),
      clear: () => setTypeFilter("all"),
    });
  }
  if (resultFilter !== "all") {
    activeFilters.push({
      key: "result",
      label: t(`selftest.checkStatus.${resultFilter}`),
      clear: () => setResultFilter("all"),
    });
  }
  if (reviewFilter !== "all") {
    activeFilters.push({
      key: "review",
      label: t(`selftest.review.state.${reviewFilter}`),
      clear: () => setReviewFilter("all"),
    });
  }
  if (modelFilter !== "all" && setModelFilter) {
    activeFilters.push({
      key: "model",
      label:
        availableModels.find((m) => m.value === modelFilter)?.label ??
        modelFilter,
      clear: () => setModelFilter("all"),
    });
  }
  if (recordSort !== "newest") {
    activeFilters.push({
      key: "sort",
      label:
        recordSort === "oldest"
          ? t("selftest.sortOldest")
          : t(`selftest.sort.${recordSort}`),
      clear: () => setRecordSort("newest"),
    });
  }
  const hasFilters = activeFilters.length > 0;

  return (
    <aside className="selftest-sidebar" data-density={sidebarDensity}>
      <div className="selftest-sidebar-head">
        <div className="local-row">
          <strong>
            {t("selftest.records", { count: filteredRecords.length })}
          </strong>
          <div className="local-row-actions">
            {records.length ? (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("selftest.exportAllCsv")}
                title={t("selftest.exportAllCsv")}
                onClick={() => void handleExport("__all__", "csv")}
              >
                <Download aria-hidden="true" />
              </Button>
            ) : null}
            {onImportCts ? (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("settings.ctsImport")}
                title={t("settings.ctsImport")}
                disabled={loadingRecords}
                onClick={onImportCts}
              >
                <Upload aria-hidden="true" />
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("selftest.refreshRecords")}
              title={t("selftest.refreshRecords")}
              disabled={loadingRecords}
              onClick={() => void refreshList(selectedId ?? undefined)}
            >
              <RefreshCw aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div className="selftest-record-search">
          <SearchInput
            ref={searchRef}
            value={recordQuery}
            placeholder={t("selftest.searchRecordsShort")}
            ariaLabel={t("selftest.searchRecords")}
            onChange={setRecordQuery}
          />
          <Button
            className="selftest-filter-toggle"
            variant={hasFilters || filtersOpen ? "secondary" : "outline"}
            size="icon-sm"
            aria-label={t("selftest.filtersAndSort")}
            aria-expanded={filtersOpen}
            aria-controls={filtersId}
            title={t("selftest.filtersAndSort")}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <SlidersHorizontal aria-hidden="true" />
            {hasFilters ? (
              <span className="selftest-filter-count" aria-hidden="true">
                {activeFilters.length}
              </span>
            ) : null}
          </Button>
        </div>
        {hasFilters ? (
          <div
            className="selftest-active-filters"
            role="region"
            aria-label={t("selftest.activeFiltersRegion")}
          >
            {activeFilters.map((filter) => (
              <Button
                variant="plain"
                size="plain"
                key={filter.key}
                type="button"
                className="selftest-filter-pill"
                aria-label={t("selftest.activeFilterRemove", {
                  label: filter.label,
                })}
                onClick={filter.clear}
              >
                <span>{filter.label}</span>
                <X size={11} aria-hidden="true" />
              </Button>
            ))}
            {activeFilters.length >= 2 && (
              <Button
                variant="plain"
                size="plain"
                type="button"
                className="selftest-filter-pill"
                onClick={() => {
                  clearFilters();
                  setRecordSort("newest");
                }}
              >
                <span>{t("selftest.clearAllFilters")}</span>
              </Button>
            )}
          </div>
        ) : null}
        <div
          id={filtersId}
          className="selftest-filters"
          data-expanded={filtersOpen}
        >
          <NativeSelect
            aria-label={t("selftest.filterType")}
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
          >
            <option value="all">{t("selftest.allTypes")}</option>
            {TEST_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`selftest.type.${type}`)}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label={t("selftest.filterResult")}
            value={resultFilter}
            onChange={(e) => setResultFilter(e.target.value)}
          >
            <option value="all">{t("selftest.allResults")}</option>
            {["error", "warn", "pass", "unknown"].map((status) => (
              <option key={status} value={status}>
                {t(`selftest.checkStatus.${status}`)}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label={t("selftest.review.filter")}
            value={reviewFilter}
            onChange={(e) => setReviewFilter(e.target.value)}
          >
            <option value="all">{t("selftest.review.filterAll")}</option>
            {["ready", "pending", "stale", "blocked"].map((state) => (
              <option key={state} value={state}>
                {t(`selftest.review.state.${state}`)}
              </option>
            ))}
          </NativeSelect>
          {setModelFilter && availableModels.length > 0 && (
            <NativeSelect
              aria-label={t("selftest.filterModel")}
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
            >
              <option value="all">{t("selftest.allModels")}</option>
              {availableModels.map((model) => (
                <option key={model.value} value={model.value}>
                  {model.label}
                </option>
              ))}
            </NativeSelect>
          )}
          <NativeSelect
            aria-label={t("selftest.sortRecords")}
            value={recordSort}
            onChange={(e) => setRecordSort(e.target.value as RecordSort)}
          >
            <option value="newest">{t("selftest.sortNewest")}</option>
            <option value="oldest">{t("selftest.sortOldest")}</option>
            <option value="severity">{t("selftest.sort.severity")}</option>
            <option value="model">{t("selftest.sort.model")}</option>
            <option value="name">{t("selftest.sort.name")}</option>
          </NativeSelect>
        </div>
        {filteredRecords.length ? (
          <div className="selftest-list-tools">
            <label className="selftest-select-all">
              <Checkbox
                checked={
                  filteredRecords.length > 0 &&
                  filteredRecords.every((record) => selectedSet.has(record.id))
                }
                onCheckedChange={toggleSelectAll}
                aria-label={t("selftest.selectAll")}
              />
              <span>{t("selftest.selectAll")}</span>
            </label>
            {onToggleDensity ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={
                        sidebarDensity === "compact"
                          ? t("selftest.densityComfortable")
                          : t("selftest.densityCompact")
                      }
                      aria-pressed={sidebarDensity === "compact"}
                      onClick={onToggleDensity}
                    >
                      {sidebarDensity === "compact" ? (
                        <Rows2 aria-hidden="true" />
                      ) : (
                        <Rows3 aria-hidden="true" />
                      )}
                    </Button>
                  }
                />
                <TooltipContent>
                  {sidebarDensity === "compact"
                    ? t("selftest.densityComfortable")
                    : t("selftest.densityCompact")}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        ) : null}
        {selectedIds.length ? (
          <div
            className="selftest-bulk"
            role="region"
            aria-label={t("selftest.bulkActionsRegion")}
          >
            <div className="selftest-bulk-head">
              <strong>
                {t("selftest.bulkSelected", {
                  count: selectedIds.length,
                })}
              </strong>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setSelectedIds([])}
              >
                {t("selftest.bulkClear")}
              </Button>
            </div>
            <div className="selftest-bulk-actions">
              <Button
                size="xs"
                variant="outline"
                disabled={selectedIds.length !== 2}
                onClick={() => void compareSelected()}
              >
                <GitCompare aria-hidden="true" />
                {t("selftest.bulkCompare")}
              </Button>
              {onExportSelected ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => onExportSelected(selectedIds)}
                >
                  <Download aria-hidden="true" />
                  {t("selftest.bulkExportCsv")}
                </Button>
              ) : null}
              {extraBulkActions}
              {onBulkDelete ? (
                <Button
                  size="xs"
                  variant="destructive"
                  onClick={() => onBulkDelete(selectedIds)}
                >
                  <Trash2 aria-hidden="true" />
                  {t("selftest.bulkDelete")}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {outdatedActiveCount > 0 && onPreviewOutdatedRules ? (
          <div
            className="mt-2 flex items-center justify-between gap-2 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-xs"
            role="status"
          >
            <span className="min-w-0 truncate text-amber-800 dark:text-amber-300">
              {t("selftest.rules.sidebarOutdated", {
                count: outdatedActiveCount,
              })}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onPreviewOutdatedRules}
            >
              {t("selftest.rules.previewAndUpdate")}
            </Button>
          </div>
        ) : null}
      </div>
      {loadingRecords ? (
        <p className="quiet selftest-loading" role="status">
          <Spinner aria-hidden="true" />
          {t("selftest.loadingRecords")}
        </p>
      ) : !filteredRecords.length ? (
        records.length ? (
          <EmptyState
            icon={SearchX}
            title={t("selftest.noMatchesTitle")}
            description={t("selftest.noMatches")}
            action={
              <Button variant="outline" size="xs" onClick={clearFilters}>
                {t("selftest.clearFilters")}
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Inbox}
            title={t("selftest.emptyRecordsTitle")}
            description={t("selftest.noRecordsShort")}
            action={
              onImportBackup ? (
                <Button variant="outline" size="xs" onClick={onImportBackup}>
                  <Upload aria-hidden="true" />
                  {t("settings.backupImport")}
                </Button>
              ) : undefined
            }
          />
        )
      ) : (
        <ul ref={listRef} className="selftest-record-list">
          {isVirtualized ? (
            <>
              {startIndex > 0 ? (
                <li
                  key="spacer-top"
                  aria-hidden="true"
                  role="presentation"
                  style={{
                    height: topPad,
                    flexShrink: 0,
                    margin: 0,
                    padding: 0,
                    border: 0,
                    listStyle: "none",
                  }}
                />
              ) : null}
              {virtualRows.slice(startIndex, endIndex).map((row) =>
                row.kind === "header" ? (
                  <li
                    key={row.key}
                    ref={(node) => registerRowElement(row.key, node)}
                    className="selftest-group-label"
                    role="presentation"
                    style={{ flexShrink: 0 }}
                  >
                    {row.label}
                  </li>
                ) : (
                  <RecordRow
                    key={row.key}
                    rowKey={row.key}
                    rec={row.rec}
                    recordTags={recordTags}
                    recordQuery={recordQuery}
                    isSelected={selectedId === row.rec.id}
                    isCompare={compareId === row.rec.id}
                    isPinned={pinnedSet.has(row.rec.id)}
                    isCaptured={capturedId === row.rec.id}
                    isChecked={selectedSet.has(row.rec.id)}
                    isBaseOsReferenced={Boolean(
                      baseOsReferencedIds?.has(row.rec.id),
                    )}
                    isJumpHighlighted={Boolean(
                      jumpHighlightSet?.has(row.rec.id),
                    )}
                    hasOtherDetail={
                      Boolean(currentDetailId) && currentDetailId !== row.rec.id
                    }
                    sidebarDensity={sidebarDensity}
                    shiftKeyRef={shiftKeyRef}
                    toggleSelected={toggleSelected}
                    setCompareId={setCompareId}
                    showDiff={showDiff}
                    handleSelectRecord={handleSelectRecord}
                    recordContextActions={recordContextActions}
                    onTogglePin={onTogglePin}
                    onMeasureRow={registerRowElement}
                  />
                ),
              )}
              {endIndex < virtualRows.length ? (
                <li
                  key="spacer-bottom"
                  aria-hidden="true"
                  role="presentation"
                  style={{
                    height: bottomPad,
                    flexShrink: 0,
                    margin: 0,
                    padding: 0,
                    border: 0,
                    listStyle: "none",
                  }}
                />
              ) : null}
            </>
          ) : (
            recordGroups.map((group) => (
              <Fragment key={group.key}>
                <li className="selftest-group-label" role="presentation">
                  {group.label}
                </li>
                {group.items.map((rec) => (
                  <RecordRow
                    key={rec.id}
                    rowKey={`item:${rec.id}`}
                    rec={rec}
                    recordTags={recordTags}
                    recordQuery={recordQuery}
                    isSelected={selectedId === rec.id}
                    isCompare={compareId === rec.id}
                    isPinned={pinnedSet.has(rec.id)}
                    isCaptured={capturedId === rec.id}
                    isChecked={selectedSet.has(rec.id)}
                    isBaseOsReferenced={Boolean(
                      baseOsReferencedIds?.has(rec.id),
                    )}
                    isJumpHighlighted={Boolean(jumpHighlightSet?.has(rec.id))}
                    hasOtherDetail={
                      Boolean(currentDetailId) && currentDetailId !== rec.id
                    }
                    sidebarDensity={sidebarDensity}
                    shiftKeyRef={shiftKeyRef}
                    toggleSelected={toggleSelected}
                    setCompareId={setCompareId}
                    showDiff={showDiff}
                    handleSelectRecord={handleSelectRecord}
                    recordContextActions={recordContextActions}
                    onTogglePin={onTogglePin}
                  />
                ))}
              </Fragment>
            ))
          )}
        </ul>
      )}
    </aside>
  );
});
