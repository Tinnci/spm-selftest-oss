import { Fragment, useId, useRef, useState } from "react";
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

export function RecordSidebar({
  recordTags,
  records,
  filteredRecords,
  recordGroups,
  loadingRecords,
  selectedId,
  compareId,
  detail,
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
  detail: SelfTestRecord | null;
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
  const { t } = useTranslation();
  const filtersId = useId();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const shiftKeyRef = useRef(false);
  const pinnedSet = new Set(pinnedIds);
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
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("selftest.exportAllCsv")}
                      onClick={() => void handleExport("__all__", "csv")}
                    >
                      <Download aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>{t("selftest.exportAllCsv")}</TooltipContent>
              </Tooltip>
            ) : null}
            {onImportCts ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("settings.ctsImport")}
                      disabled={loadingRecords}
                      onClick={onImportCts}
                    >
                      <Upload aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>{t("settings.ctsImport")}</TooltipContent>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("selftest.refreshRecords")}
                    disabled={loadingRecords}
                    onClick={() => void refreshList(selectedId ?? undefined)}
                  >
                    <RefreshCw aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>{t("selftest.refreshRecords")}</TooltipContent>
            </Tooltip>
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
                  filteredRecords.every((record) =>
                    selectedIds.includes(record.id),
                  )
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
        <ul className="selftest-record-list">
          {recordGroups.map((group) => (
            <Fragment key={group.key}>
              <li className="selftest-group-label" role="presentation">
                {group.label}
              </li>
              {group.items.map((rec) => {
                const isPinned = pinnedSet.has(rec.id);
                return (
                  <li
                    key={rec.id}
                    data-status={rec.check_status}
                    className={`selftest-record-item${selectedId === rec.id ? " is-active" : ""}${compareId === rec.id ? " is-baseline" : ""}${isPinned ? " is-pinned" : ""}${capturedId === rec.id ? " is-fresh" : ""}`}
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
                            checked={selectedIds.includes(rec.id)}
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
                          aria-current={
                            selectedId === rec.id ? "true" : undefined
                          }
                          onClick={(e) => {
                            if (e.altKey && detail && detail.id !== rec.id) {
                              e.preventDefault();
                              setCompareId(rec.id);
                              showDiff();
                              return;
                            }
                            void handleSelectRecord(rec.id);
                          }}
                        >
                          {(() => {
                            const identity = parseRecordIdentity(rec);
                            const primaryLabel = formatRecordPrimaryLabel(rec);
                            const trimmedQuery = recordQuery
                              .trim()
                              .toLowerCase();
                            const showRawBuildForSearch =
                              Boolean(trimmedQuery) &&
                              !primaryLabel
                                .toLowerCase()
                                .includes(trimmedQuery) &&
                              (rec.build.toLowerCase().includes(trimmedQuery) ||
                                rec.name.toLowerCase().includes(trimmedQuery));
                            const secondaryText = showRawBuildForSearch
                              ? [identity.testType, rec.build]
                                  .filter(Boolean)
                                  .join(" · ")
                              : [
                                  identity.testType,
                                  identity.isCustomName
                                    ? identity.versionLabel
                                    : null,
                                  identity.patch || identity.buildDate,
                                  identity.nonUserBuildType,
                                ]
                                  .filter(Boolean)
                                  .join(" · ");
                            return (
                              <>
                                <div className="selftest-record-top">
                                  <strong title={identity.tooltip}>
                                    <Smartphone size={13} aria-hidden="true" />
                                    <span>
                                      <HighlightText
                                        text={primaryLabel}
                                        query={recordQuery}
                                      />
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
                                    {formatRelativeTime(
                                      rec.collected_at,
                                      locale(),
                                    )}
                                  </time>
                                </div>
                              </>
                            );
                          })()}
                          <div className="selftest-record-badges">
                            {rec.is_preflight && (
                              <Badge variant="secondary">
                                {t("selftest.pf.short")}
                              </Badge>
                            )}
                            {rec.locked_baseline ? (
                              <Badge
                                variant="outline"
                                className="selftest-badge-locked-baseline"
                              >
                                <Lock size={10} aria-hidden="true" />
                                <ShieldCheck size={11} aria-hidden="true" />
                                {baseOsReferencedIds?.has(rec.id)
                                  ? t("selftest.baseline.baseOsLockedBadge")
                                  : t("selftest.baseline.lockedBadge")}
                              </Badge>
                            ) : baseOsReferencedIds?.has(rec.id) ? (
                              <Badge
                                variant="outline"
                                className="selftest-cts-badge"
                              >
                                {t("selftest.baseline.baseOsBadge")}
                              </Badge>
                            ) : null}
                            {rec.tags?.includes("cts-deviceinfo") ? (
                              <Badge
                                variant="outline"
                                className="selftest-cts-badge"
                              >
                                CTS
                              </Badge>
                            ) : null}
                            {compareId === rec.id ? (
                              <Badge
                                variant="secondary"
                                className="selftest-badge-baseline"
                              >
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
                                  rec.review_status === "ready"
                                    ? "selftest-tone-pass"
                                    : rec.review_status === "blocked"
                                      ? "selftest-tone-error"
                                      : "selftest-tone-warn"
                                }
                              >
                                {t(
                                  `selftest.review.state.${rec.review_status || "pending"}`,
                                )}
                                {rec.review_pending
                                  ? " " + rec.review_pending
                                  : ""}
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
                                  {rec.soc_model &&
                                  rec.soc_model !== "(not set)"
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
                            <p className="selftest-record-tags">
                              {rec.tags.join(" · ")}
                            </p>
                          ) : null}
                          {sidebarDensity !== "compact" && rec.note ? (
                            <p className="selftest-record-note">{rec.note}</p>
                          ) : null}
                        </Button>
                        <div className="selftest-card-actions">
                          {onTogglePin ? (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    variant="plain"
                                    size="plain"
                                    type="button"
                                    className={`selftest-pin-btn${isPinned ? " is-pinned" : ""}`}
                                    aria-label={
                                      isPinned
                                        ? t("selftest.ctxUnpin")
                                        : t("selftest.ctxPin")
                                    }
                                    aria-pressed={isPinned}
                                    onClick={() => onTogglePin(rec.id)}
                                  >
                                    <Pin size={12} aria-hidden="true" />
                                  </Button>
                                }
                              />
                              <TooltipContent>
                                {isPinned
                                  ? t("selftest.ctxUnpin")
                                  : t("selftest.ctxPin")}
                              </TooltipContent>
                            </Tooltip>
                          ) : null}
                          {detail && detail.id !== rec.id ? (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    variant="plain"
                                    size="plain"
                                    type="button"
                                    className="selftest-quick-compare"
                                    aria-label={t(
                                      "selftest.ctxCompareWithCurrent",
                                    )}
                                    onClick={() => {
                                      setCompareId(rec.id);
                                      showDiff();
                                    }}
                                  >
                                    <GitCompare size={13} aria-hidden="true" />
                                  </Button>
                                }
                              />
                              <TooltipContent>
                                {t("selftest.ctxCompareWithCurrent")}
                              </TooltipContent>
                            </Tooltip>
                          ) : null}
                        </div>
                      </div>
                    </ContextTarget>
                  </li>
                );
              })}
            </Fragment>
          ))}
        </ul>
      )}
    </aside>
  );
}
