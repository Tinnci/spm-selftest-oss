import { ArrowLeftRight, ArrowUpLeft, Copy, Upload } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  SelfTestDiff,
  SelfTestRecord,
  SelfTestSummary,
} from "@/api/self_test";
import type { DiffJumpTarget } from "@/selftest/check-navigation";
import { isFrozenCddProp } from "@/selftest/cdd-taxonomy";
import { Button } from "@/components/ui/button";
import { HighlightText } from "@/components/ui/highlight-text";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import { useCopyWithToast } from "@/hooks/useCopyWithToast";
import {
  formatRecordPrimaryLabel,
  formatSelectBaselineOption,
  identityInputFromRecord,
  isSameModelRecord,
  parseRecordIdentity,
} from "@/selftest/record-identity";
import { MonoList } from "./filterable-mono-list";
import { CddProgressiveView } from "./cdd-progressive-view";
import { RecordBaselineMenu, RecordDateTags } from "./record-baseline-menu";
import {
  DiffDisclosure,
  LegacySectionNotice,
  NewlyTrackedDiffGroup,
  type NewlyTrackedRow,
} from "./legacy-capture-notice";

export type DiffScope =
  "all" | "fields" | "cdd" | "packages" | "features" | "drm";

type DiffCounts = {
  fields: number;
  cdd?: number;
  packages: number;
  features: number;
  drm: number;
};

const CANDIDATE_OPTION_LIMIT = 200;

export const DiffPanel = memo(function DiffPanel({
  detail,
  baselineRecord,
  compareId,
  setCompareId,
  compareCandidates,
  diff,
  diffLoading,
  diffTotal,
  diffCounts,
  diffScope,
  setDiffScope,
  diffFilter,
  setDiffFilter,
  changedOnly = false,
  onToggleChangedOnly,
  shownFieldChanges,
  shownDrmAdded,
  shownDrmRemoved,
  shownPkgsAdded,
  shownPkgsRemoved,
  shownFeatsAdded,
  shownFeatsRemoved,
  shownPkgsSame,
  shownFeatsSame,
  handleSwapDiff,
  handleCopyDiffMarkdown,
  onImportCtsBaseline,
  jumpTarget,
  onClearJumpTarget,
  onReturnToChecks,
}: {
  detail: SelfTestRecord;
  baselineRecord?: SelfTestSummary;
  compareId: string;
  setCompareId: (value: string) => void;
  compareCandidates: SelfTestSummary[];
  diff: SelfTestDiff | null;
  diffLoading: boolean;
  diffTotal: number;
  diffCounts: DiffCounts;
  diffScope: DiffScope;
  setDiffScope: (scope: DiffScope) => void;
  diffFilter: string;
  setDiffFilter: (value: string) => void;
  changedOnly?: boolean;
  onToggleChangedOnly?: () => void;
  shownFieldChanges: SelfTestDiff["field_changes"];
  shownDrmAdded: string[];
  shownDrmRemoved: string[];
  shownPkgsAdded: string[];
  shownPkgsRemoved: string[];
  shownFeatsAdded: string[];
  shownFeatsRemoved: string[];
  shownPkgsSame: string[];
  shownFeatsSame: string[];
  handleSwapDiff: () => void;
  handleCopyDiffMarkdown: () => void;
  onImportCtsBaseline?: () => void;
  jumpTarget?: DiffJumpTarget | null;
  onClearJumpTarget?: () => void;
  onReturnToChecks?: () => void;
}) {
  const { t } = useTranslation();
  const copyWithToast = useCopyWithToast();
  const [frozenOnly, setFrozenOnly] = useState(false);
  const [candidateFilter, setCandidateFilter] = useState<{
    recordId: string;
    query: string;
  }>({ recordId: detail.id, query: "" });
  const paneRef = useRef<HTMLDivElement>(null);
  const detailIdentityInput = useMemo(
    () => identityInputFromRecord(detail),
    [detail],
  );
  const showCandidateFilter = compareCandidates.length > CANDIDATE_OPTION_LIMIT;
  const candidateQuery =
    showCandidateFilter && candidateFilter.recordId === detail.id
      ? candidateFilter.query
      : "";
  useEffect(() => {
    if (
      (!showCandidateFilter || candidateFilter.recordId !== detail.id) &&
      candidateFilter.query
    ) {
      setCandidateFilter({ recordId: detail.id, query: "" });
    }
  }, [
    showCandidateFilter,
    candidateFilter.recordId,
    candidateFilter.query,
    detail.id,
  ]);
  const candidateOptions = useMemo(() => {
    const query = candidateQuery.trim().toLowerCase();
    let pool = compareCandidates;
    if (showCandidateFilter && query) {
      pool = compareCandidates.filter((r) =>
        `${r.id} ${r.name} ${r.model} ${r.model_code} ${r.build} ${r.collected_at}`
          .toLowerCase()
          .includes(query),
      );
    }
    let selected: SelfTestSummary[];
    if (pool.length <= CANDIDATE_OPTION_LIMIT) {
      selected = pool;
    } else {
      const pinned: SelfTestSummary[] = [];
      const locked: SelfTestSummary[] = [];
      const sameModel: SelfTestSummary[] = [];
      const rest: SelfTestSummary[] = [];
      for (const r of pool) {
        if (r.id === compareId || r.id === detail.baseline_id) {
          pinned.push(r);
        } else if (r.locked_baseline) {
          locked.push(r);
        } else if (isSameModelRecord(r, detailIdentityInput)) {
          sameModel.push(r);
        } else {
          rest.push(r);
        }
      }
      selected = [...pinned, ...locked, ...sameModel, ...rest].slice(
        0,
        CANDIDATE_OPTION_LIMIT,
      );
    }
    if (
      compareId &&
      !selected.some((r) => r.id === compareId) &&
      baselineRecord
    ) {
      selected = [
        baselineRecord,
        ...selected.slice(0, CANDIDATE_OPTION_LIMIT - 1),
      ];
    }
    return selected.map((r) => {
      const identity = parseRecordIdentity(r);
      const sameModel = isSameModelRecord(r, detailIdentityInput);
      return {
        id: r.id,
        record: r,
        label: formatSelectBaselineOption(r),
        primary: formatRecordPrimaryLabel(r, { omitModel: sameModel }),
        identity,
        meta: [
          identity.testType,
          sameModel ? null : identity.modelLabel,
          identity.patch || identity.collectedDate,
          identity.nonUserBuildType,
          identity.sourceKind.toUpperCase(),
        ]
          .filter(Boolean)
          .join(" · "),
      };
    });
  }, [
    compareCandidates,
    showCandidateFilter,
    candidateQuery,
    compareId,
    baselineRecord,
    detail.baseline_id,
    detailIdentityInput,
  ]);
  const activeJump =
    jumpTarget &&
    jumpTarget.recordId === detail.id &&
    !diffLoading &&
    diff &&
    (!jumpTarget.expectedLeftId || diff.left_id === jumpTarget.expectedLeftId)
      ? jumpTarget
      : null;

  useEffect(() => {
    if (!activeJump) return;
    if (
      activeJump.highlightProp &&
      frozenOnly &&
      !isFrozenCddProp(activeJump.highlightProp)
    ) {
      setFrozenOnly(false);
      return;
    }
    const root = paneRef.current;
    if (root) {
      const esc = (value: string) => value.replace(/["\\]/g, "\\$&");
      const selector = activeJump.highlightProp
        ? `[data-cdd-prop="${esc(activeJump.highlightProp)}"]`
        : activeJump.highlightField
          ? `[data-diff-field="${esc(activeJump.highlightField)}"]`
          : activeJump.sectionAnchor
            ? `[data-diff-section="${esc(activeJump.sectionAnchor)}"]`
            : "";
      const targetEl = selector
        ? root.querySelector<HTMLElement>(selector)
        : null;
      if (targetEl) {
        const reduceMotion = window.matchMedia?.(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        targetEl.scrollIntoView?.({
          block: "center",
          behavior: reduceMotion ? "auto" : "smooth",
        });
      }
    }
    if (!onClearJumpTarget) return;
    const timer = window.setTimeout(() => onClearJumpTarget(), 2400);
    return () => window.clearTimeout(timer);
  }, [activeJump, frozenOnly, onClearJumpTarget]);
  const showFields = diffScope === "all" || diffScope === "fields";
  const showCdd = diffScope === "all" || diffScope === "cdd";
  const showDrm = diffScope === "all" || diffScope === "drm";
  const showPackages = diffScope === "all" || diffScope === "packages";
  const showFeatures = diffScope === "all" || diffScope === "features";
  const diffTerm = diffFilter.trim().toLowerCase();
  const visibleKeyFields = (diff?.key_fields ?? []).filter((field) => {
    if (changedOnly && field.left === field.right) return false;
    if (!diffTerm) return true;
    const label = t(`selftest.field.${field.key}`, { defaultValue: field.key });
    return `${label} ${field.key} ${field.left} ${field.right}`
      .toLowerCase()
      .includes(diffTerm);
  });
  const shownOverlayDiffs = (diff?.launcher_overlay_diffs ?? []).filter((c) =>
    !diffTerm
      ? true
      : `${c.key} ${c.left} ${c.right}`.toLowerCase().includes(diffTerm),
  );
  const shownCddPropDiffs = (diff?.cdd_prop_diffs ?? []).filter((c) =>
    !diffTerm
      ? true
      : `${c.key} ${c.left} ${c.right}`.toLowerCase().includes(diffTerm),
  );
  const detailInput = identityInputFromRecord(detail);
  const detailIdentity = parseRecordIdentity(detailInput);
  const baselineIdentity = baselineRecord
    ? parseRecordIdentity(baselineRecord)
    : null;
  const pairSameModel = baselineRecord
    ? isSameModelRecord(baselineRecord, detailInput)
    : false;
  const baselinePrimary = baselineRecord
    ? formatRecordPrimaryLabel(baselineRecord, { omitModel: pairSameModel })
    : "";
  const detailPrimary = formatRecordPrimaryLabel(detailInput, {
    omitModel: pairSameModel,
  });
  const cddLeftMissing = diff?.cdd_props_left_present === false;
  const cddRightMissing = diff?.cdd_props_right_present === false;
  const cddUnavailable = cddLeftMissing || cddRightMissing;
  const cddLegacyDesc =
    cddLeftMissing && cddRightMissing
      ? t("selftest.legacy.cddDescBoth")
      : cddLeftMissing
        ? t("selftest.legacy.cddDescLeft")
        : t("selftest.legacy.cddDescRight");
  const rawReadonlyCddProps = cddUnavailable
    ? diff?.cdd_readonly_props?.length
      ? diff.cdd_readonly_props
      : cddLeftMissing && !cddRightMissing
        ? Object.entries(detail.cdd_props ?? {}).map(([key, right]) => ({
            key,
            left: "",
            right,
          }))
        : []
    : [];
  const shownReadonlyCddProps = rawReadonlyCddProps.filter((c) => {
    if (!diffTerm) return true;
    return `${c.key} ${c.left} ${c.right}`.toLowerCase().includes(diffTerm);
  });
  const readonlySummaryProps = Object.fromEntries(
    rawReadonlyCddProps.map((row) => [row.key, row.right || row.left]),
  );
  const leftCddCount = cddLeftMissing ? 0 : rawReadonlyCddProps.length;
  const rightCddCount = cddRightMissing ? 0 : rawReadonlyCddProps.length;
  const cddCoverageStrip = cddUnavailable ? (
    <div className="selftest-cdd-coverage-strip" role="note">
      <div className="selftest-cdd-coverage-sides">
        <span className="selftest-cdd-coverage-side">
          <i
            className={`selftest-cdd-side-dot ${cddLeftMissing ? "is-missing" : "is-present"}`}
            aria-hidden="true"
          />
          <strong title={baselineIdentity?.tooltip}>
            {baselinePrimary || t("selftest.diffCompareRef")}
          </strong>
          <span className="quiet">
            ·{" "}
            {cddLeftMissing
              ? t("selftest.legacy.cddMissingSide")
              : t("selftest.legacy.cddCapturedCount", { count: leftCddCount })}
          </span>
        </span>
        <span className="selftest-diff-sep" aria-hidden="true">
          →
        </span>
        <span className="selftest-cdd-coverage-side">
          <i
            className={`selftest-cdd-side-dot ${cddRightMissing ? "is-missing" : "is-present"}`}
            aria-hidden="true"
          />
          <strong title={detailIdentity.tooltip}>
            {detailPrimary || t("selftest.diffTarget")}
          </strong>
          <span className="quiet">
            ·{" "}
            {cddRightMissing
              ? t("selftest.legacy.cddMissingSide")
              : t("selftest.legacy.cddCapturedCount", { count: rightCddCount })}
          </span>
        </span>
      </div>
      <div className="selftest-cdd-coverage-actions">
        {diffScope === "all" && rawReadonlyCddProps.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDiffScope("cdd")}
          >
            {t("selftest.legacy.cddViewReadonly", {
              count: rawReadonlyCddProps.length,
            })}
          </Button>
        ) : null}
        {onImportCtsBaseline ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onImportCtsBaseline}
          >
            <Upload size={13} aria-hidden="true" />
            {t("settings.ctsImport")}
          </Button>
        ) : null}
      </div>
    </div>
  ) : null;
  const cddReadonlySection =
    cddUnavailable && diffScope === "cdd" ? (
      <div className="selftest-cdd-readonly-wrap">
        {cddCoverageStrip}
        {rawReadonlyCddProps.length > 0 ? (
          <CddProgressiveView
            key={`${detail.id}:${compareId}:readonly`}
            mode="readonly"
            rows={shownReadonlyCddProps}
            summaryProps={readonlySummaryProps}
            filterQuery={diffFilter}
            leftMissing={cddLeftMissing}
            rightMissing={cddRightMissing}
            jumpProp={activeJump?.highlightProp}
            jumpLevel={activeJump?.level}
            frozenOnly={frozenOnly}
            onToggleFrozenOnly={() => setFrozenOnly((v) => !v)}
            onCopy={(text) => void copyWithToast(text)}
          />
        ) : (
          <LegacySectionNotice
            title={t("selftest.legacy.cddTitle")}
            description={cddLegacyDesc}
          />
        )}
      </div>
    ) : null;
  const shownNewlyTracked = (diff?.newly_tracked_fields ?? []).filter((c) =>
    !diffTerm
      ? true
      : `${t(`selftest.field.${c.key}`, { defaultValue: c.key })} ${c.key} ${c.left} ${c.right}`
          .toLowerCase()
          .includes(diffTerm),
  );
  const shownNewlyTrackedOverlays = (diff?.newly_tracked_overlays ?? []).filter(
    (c) =>
      !diffTerm
        ? true
        : `${c.key} ${c.left} ${c.right}`.toLowerCase().includes(diffTerm),
  );
  const newlyTrackedRows: NewlyTrackedRow[] = [
    ...shownNewlyTracked.map((c) => ({
      key: `field:${c.key}`,
      label: t(`selftest.field.${c.key}`, { defaultValue: c.key }),
      left: c.left,
      right: c.right,
    })),
    ...shownNewlyTrackedOverlays.map((c) => ({
      key: `overlay:${c.key}`,
      label: c.key,
      left: c.left,
      right: c.right,
    })),
  ];
  const showSamePackages =
    !changedOnly && showPackages && shownPkgsSame.length > 0;
  const showSameFeatures =
    !changedOnly && showFeatures && shownFeatsSame.length > 0;
  const hasScopeRows =
    showSamePackages ||
    showSameFeatures ||
    (showFields &&
      (visibleKeyFields.length > 0 ||
        newlyTrackedRows.length > 0 ||
        shownFieldChanges.length > 0 ||
        shownOverlayDiffs.length > 0)) ||
    (showCdd && shownCddPropDiffs.length > 0) ||
    (showDrm && (shownDrmAdded.length > 0 || shownDrmRemoved.length > 0)) ||
    (showPackages &&
      (shownPkgsAdded.length > 0 || shownPkgsRemoved.length > 0)) ||
    (showFeatures &&
      (shownFeatsAdded.length > 0 || shownFeatsRemoved.length > 0));
  return (
    <div
      ref={paneRef}
      className="selftest-diff-pane"
      role="tabpanel"
      id="selftest-panel-diff"
      aria-labelledby="selftest-tab-diff"
      tabIndex={0}
    >
      {diff?.mixed_sources && (
        <p className="quiet">{t("selftest.check.mixed_inventory_sources")}</p>
      )}
      <div className="selftest-diff-pair">
        <div className="selftest-diff-side" title={baselineIdentity?.tooltip}>
          <span className="selftest-diff-role">
            {t("selftest.diffCompareRef")}
          </span>
          <strong>{baselinePrimary || t("selftest.compareNone")}</strong>
          {baselineIdentity ? (
            <span className="quiet selftest-diff-meta-line">
              {[
                baselineIdentity.testType,
                pairSameModel ? baselineIdentity.modelLabel : null,
                baselineIdentity.nonUserBuildType,
              ]
                .filter(Boolean)
                .join(" · ")}
              <RecordDateTags
                patchDate={baselineIdentity.patch}
                buildDate={baselineIdentity.buildDate}
                collectedDate={baselineIdentity.collectedDate}
              />
            </span>
          ) : null}
        </div>
        <ArrowLeftRight className="selftest-diff-arrow" aria-hidden="true" />
        <div
          className="selftest-diff-side is-target"
          title={detailIdentity.tooltip}
        >
          <span className="selftest-diff-role">{t("selftest.diffTarget")}</span>
          <strong>{detailPrimary}</strong>
          <span className="quiet selftest-diff-meta-line">
            {[
              detailIdentity.testType,
              pairSameModel ? detailIdentity.modelLabel : null,
              detailIdentity.nonUserBuildType,
            ]
              .filter(Boolean)
              .join(" · ")}
            <RecordDateTags
              patchDate={detailIdentity.patch}
              buildDate={detailIdentity.buildDate}
              collectedDate={detailIdentity.collectedDate}
            />
          </span>
        </div>
      </div>

      <div className="selftest-diff-controls">
        {showCandidateFilter ? (
          <SearchInput
            value={candidateQuery}
            placeholder={t("selftest.compareFilterPlaceholder")}
            ariaLabel={t("selftest.compareFilterPlaceholder")}
            onChange={(query) =>
              setCandidateFilter({ recordId: detail.id, query })
            }
          />
        ) : null}
        <RecordBaselineMenu
          selectedId={compareId || null}
          onSelect={(value) => setCompareId(value)}
          options={candidateOptions.map((option) => ({
            id: option.id,
            primary: option.primary,
            meta: [option.identity.testType, option.identity.nonUserBuildType]
              .filter(Boolean)
              .join(" · "),
            tooltip: option.identity.tooltip,
            locked: Boolean(option.record.locked_baseline),
            testType: option.identity.testType,
            sourceKind: option.identity.sourceKind,
            sameModel: isSameModelRecord(option.record, detailIdentityInput),
            patchDate: option.identity.patch || undefined,
            buildDate: option.identity.buildDate || undefined,
            collectedDate: option.identity.collectedDate || undefined,
            sortDate: option.record.collected_at,
            searchText: `${option.record.model} ${option.record.model_code} ${option.record.build} ${option.id}`,
            checkErrors: option.record.check_errors,
            checkWarnings: option.record.check_warnings,
          }))}
          extraOptions={[
            {
              value: "",
              label: t("selftest.compareNone"),
              selected: !compareId,
            },
          ]}
          emptyLabel={t("selftest.compareNone")}
          typeBadge={compareId ? baselineIdentity?.testType : null}
          sourceBadge={
            compareId && diff?.mixed_sources && baselineIdentity?.sourceKind
              ? baselineIdentity.sourceKind.toUpperCase()
              : null
          }
          primaryLabel={
            compareId ? baselinePrimary || t("selftest.compareNone") : null
          }
          dateLabel={
            compareId
              ? baselineIdentity?.patch ||
                baselineIdentity?.buildDate ||
                baselineIdentity?.collectedDate
              : null
          }
          dateKind={
            baselineIdentity?.patch
              ? "patch"
              : baselineIdentity?.buildDate
                ? "build"
                : "collected"
          }
          dateTime={
            baselineIdentity?.patch ||
            baselineIdentity?.buildDate ||
            baselineRecord?.collected_at
          }
          ariaLabel={t("selftest.compareWith")}
          title={baselineIdentity?.tooltip}
          compact
        />
        {showCandidateFilter ? (
          <span className="quiet text-xs" role="status">
            {t("selftest.compareFilteredHint", {
              shown: candidateOptions.length,
              total: compareCandidates.length,
            })}
          </span>
        ) : null}
        <span className="selftest-toolbar-sep" aria-hidden="true" />
        <Button
          variant="ghost"
          size="sm"
          disabled={!compareId || compareId === detail.id}
          onClick={() => void handleSwapDiff()}
        >
          <ArrowLeftRight aria-hidden="true" />
          {t("selftest.swapDiff")}
        </Button>
        {diff ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void handleCopyDiffMarkdown()}
          >
            <Copy aria-hidden="true" />
            {t("selftest.copyDiffMarkdown")}
          </Button>
        ) : null}
      </div>

      {!compareId ? (
        <p className="quiet">{t("selftest.chooseBaseline")}</p>
      ) : diffLoading ? (
        <p className="quiet selftest-loading" role="status">
          <Spinner aria-hidden="true" />
          {t("controls.loading")}
        </p>
      ) : diff ? (
        <>
          <div
            className="selftest-diff-scopes"
            role="group"
            aria-label={t("selftest.diffScopeAll")}
          >
            {(
              [
                {
                  key: "all",
                  label: t("selftest.diffScopeAll"),
                  count: diffTotal,
                },
                {
                  key: "fields",
                  label: t("selftest.diffScopeFields"),
                  count: diffCounts.fields,
                },
                {
                  key: "cdd",
                  label: t("selftest.diffScopeCdd"),
                  count: cddUnavailable
                    ? t("selftest.legacy.cddUncompared")
                    : (diffCounts.cdd ?? 0),
                  title: cddUnavailable ? cddLegacyDesc : undefined,
                  uncompared: cddUnavailable,
                },
                {
                  key: "packages",
                  label: t("selftest.diffScopePkgs"),
                  count: diffCounts.packages,
                },
                {
                  key: "features",
                  label: t("selftest.diffScopeFeats"),
                  count: diffCounts.features,
                },
                {
                  key: "drm",
                  label: t("selftest.diffScopeDrm"),
                  count: diffCounts.drm,
                },
              ] as const
            ).map((scope) => (
              <Button
                variant="plain"
                size="plain"
                key={scope.key}
                type="button"
                className={diffScope === scope.key ? "is-active" : ""}
                aria-pressed={diffScope === scope.key}
                title={"title" in scope ? scope.title : undefined}
                onClick={() => setDiffScope(scope.key)}
              >
                {scope.label}
                <span
                  className={
                    "uncompared" in scope && scope.uncompared
                      ? "is-cdd-uncompared"
                      : undefined
                  }
                >
                  {"uncompared" in scope && scope.uncompared ? (
                    <i className="selftest-cdd-dot" aria-hidden="true" />
                  ) : null}
                  {scope.count}
                </span>
              </Button>
            ))}
          </div>

          <div className="selftest-diff-toolbar">
            <SearchInput
              value={diffFilter}
              placeholder={t("selftest.diffFilterPlaceholder")}
              ariaLabel={t("selftest.diffFilterPlaceholder")}
              onChange={setDiffFilter}
            />
            {onToggleChangedOnly ? (
              <Button
                type="button"
                variant={changedOnly ? "secondary" : "outline"}
                size="sm"
                className="selftest-diff-changed-only"
                aria-pressed={changedOnly}
                onClick={onToggleChangedOnly}
              >
                {t("selftest.diffChangedOnly")}
              </Button>
            ) : null}
            {activeJump && onReturnToChecks ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="selftest-jump-return-btn"
                onClick={onReturnToChecks}
              >
                <ArrowUpLeft size={13} aria-hidden="true" />
                {t("selftest.returnToChecks")}
              </Button>
            ) : null}
          </div>

          {!hasScopeRows ? (
            diffScope === "cdd" && cddUnavailable ? (
              cddReadonlySection
            ) : (
              <>
                <p className="quiet">
                  {diffTerm
                    ? t("selftest.diffNoMatches")
                    : diffTotal === 0
                      ? t("selftest.diffEmpty")
                      : t("selftest.diffScopeEmpty")}
                </p>
                {showCdd && cddUnavailable ? cddCoverageStrip : null}
              </>
            )
          ) : (
            <div className="selftest-diff-sections">
              {showFields && visibleKeyFields.length ? (
                <div>
                  <h4>{t("selftest.diffKeyFields")}</h4>
                  <div className="selftest-table-scroll">
                    <table className="selftest-diff-table">
                      <thead>
                        <tr>
                          <th scope="col">{t("selftest.diffFieldColumn")}</th>
                          <th scope="col">{t("selftest.diffCompareRef")}</th>
                          <th scope="col">{t("selftest.diffTarget")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleKeyFields.map((field) => {
                          const changed = field.left !== field.right;
                          const jumped =
                            activeJump?.highlightField === field.key;
                          return (
                            <tr
                              key={field.key}
                              data-diff-field={field.key}
                              className={[
                                changed ? "is-changed" : "",
                                jumped
                                  ? `is-jump-highlight is-${activeJump.level}`
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" ")}
                            >
                              <th scope="row">
                                <HighlightText
                                  text={t(`selftest.field.${field.key}`, {
                                    defaultValue: field.key,
                                  })}
                                  query={diffFilter}
                                />
                              </th>
                              <td>
                                <HighlightText
                                  text={field.left || "-"}
                                  query={diffFilter}
                                />
                              </td>
                              <td className={changed ? "is-after" : ""}>
                                <HighlightText
                                  text={field.right || "-"}
                                  query={diffFilter}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "fields") &&
              shownFieldChanges.length ? (
                <div>
                  <h4>
                    {t("selftest.diffFields", {
                      count: shownFieldChanges.length,
                    })}
                  </h4>
                  <dl className="selftest-fields">
                    {shownFieldChanges.map((c) => {
                      const jumped = activeJump?.highlightField === c.key;
                      return (
                        <div
                          key={c.key}
                          data-diff-field={c.key}
                          className={`selftest-field-row${jumped ? ` is-jump-highlight is-${activeJump.level}` : ""}`}
                        >
                          <dt>
                            <HighlightText
                              text={t(`selftest.field.${c.key}`, {
                                defaultValue: c.key,
                              })}
                              query={diffFilter}
                            />
                          </dt>
                          <dd className="selftest-diff-dd">
                            <span className="quiet">
                              <HighlightText text={c.left} query={diffFilter} />
                            </span>
                            <span
                              className="selftest-diff-sep"
                              aria-hidden="true"
                            >
                              →
                            </span>
                            <strong>
                              <HighlightText
                                text={c.right}
                                query={diffFilter}
                              />
                            </strong>
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </div>
              ) : null}

              {showCdd && cddUnavailable ? (
                diffScope === "cdd" ? (
                  cddReadonlySection
                ) : (
                  cddCoverageStrip
                )
              ) : showCdd && shownCddPropDiffs.length ? (
                <div>
                  <h4>
                    {t("selftest.diffCddProps", {
                      count: shownCddPropDiffs.length,
                    })}
                  </h4>
                  <CddProgressiveView
                    key={`${detail.id}:${compareId}:diff`}
                    mode="diff"
                    rows={shownCddPropDiffs}
                    summaryProps={detail.cdd_props ?? {}}
                    filterQuery={diffFilter}
                    jumpProp={activeJump?.highlightProp}
                    jumpLevel={activeJump?.level}
                    onCopy={(text) => void copyWithToast(text)}
                  />
                </div>
              ) : null}

              {showFields && shownOverlayDiffs.length ? (
                <div>
                  <h4>
                    {t("selftest.diffOverlayDefaults", {
                      count: shownOverlayDiffs.length,
                    })}
                  </h4>
                  <dl className="selftest-fields">
                    {shownOverlayDiffs.map((c) => (
                      <div key={c.key} className="selftest-field-row">
                        <dt>
                          <HighlightText text={c.key} query={diffFilter} />
                        </dt>
                        <dd className="selftest-diff-dd">
                          <span className="quiet">
                            <HighlightText
                              text={c.left || "-"}
                              query={diffFilter}
                            />
                          </span>
                          <span
                            className="selftest-diff-sep"
                            aria-hidden="true"
                          >
                            →
                          </span>
                          <strong>
                            <HighlightText
                              text={c.right || "-"}
                              query={diffFilter}
                            />
                          </strong>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "drm") &&
              (shownDrmAdded.length || shownDrmRemoved.length) ? (
                <div>
                  <h4>
                    {t("selftest.diffDrm", {
                      added: shownDrmAdded.length,
                      removed: shownDrmRemoved.length,
                    })}
                  </h4>
                  {shownDrmAdded.length > 0 && (
                    <MonoList
                      items={shownDrmAdded}
                      query={diffFilter}
                      tone="add"
                    />
                  )}
                  {shownDrmRemoved.length > 0 && (
                    <MonoList
                      items={shownDrmRemoved}
                      query={diffFilter}
                      tone="del"
                    />
                  )}
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "packages") &&
              shownPkgsAdded.length ? (
                <div
                  data-diff-section="packages"
                  className={
                    activeJump?.sectionAnchor === "packages"
                      ? `is-jump-highlight is-${activeJump.level}`
                      : undefined
                  }
                >
                  <h4>
                    {t("selftest.diffPkgsAdded", {
                      count: shownPkgsAdded.length,
                    })}
                  </h4>
                  <MonoList
                    items={shownPkgsAdded}
                    query={diffFilter}
                    tone="add"
                  />
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "packages") &&
              shownPkgsRemoved.length ? (
                <div
                  data-diff-section="packages"
                  className={
                    activeJump?.sectionAnchor === "packages"
                      ? `is-jump-highlight is-${activeJump.level}`
                      : undefined
                  }
                >
                  <h4>
                    {t("selftest.diffPkgsRemoved", {
                      count: shownPkgsRemoved.length,
                    })}
                  </h4>
                  <MonoList
                    items={shownPkgsRemoved}
                    query={diffFilter}
                    tone="del"
                  />
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "features") &&
              shownFeatsAdded.length ? (
                <div
                  data-diff-section="features"
                  className={
                    activeJump?.sectionAnchor === "features"
                      ? `is-jump-highlight is-${activeJump.level}`
                      : undefined
                  }
                >
                  <h4>
                    {t("selftest.diffFeatsAdded", {
                      count: shownFeatsAdded.length,
                    })}
                  </h4>
                  <MonoList
                    items={shownFeatsAdded}
                    query={diffFilter}
                    tone="add"
                  />
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "features") &&
              shownFeatsRemoved.length ? (
                <div
                  data-diff-section="features"
                  className={
                    activeJump?.sectionAnchor === "features"
                      ? `is-jump-highlight is-${activeJump.level}`
                      : undefined
                  }
                >
                  <h4>
                    {t("selftest.diffFeatsRemoved", {
                      count: shownFeatsRemoved.length,
                    })}
                  </h4>
                  <MonoList
                    items={shownFeatsRemoved}
                    query={diffFilter}
                    tone="del"
                  />
                </div>
              ) : null}

              {showSamePackages ? (
                <DiffDisclosure
                  key={`${detail.id}:${compareId}:Pkgs`}
                  query={diffFilter}
                  className="selftest-diff-same"
                  title={t("selftest.diffUnchangedPkgs", {
                    count: shownPkgsSame.length,
                  })}
                >
                  <MonoList items={shownPkgsSame} query={diffFilter} />
                </DiffDisclosure>
              ) : null}

              {showSameFeatures ? (
                <DiffDisclosure
                  key={`${detail.id}:${compareId}:Feats`}
                  query={diffFilter}
                  className="selftest-diff-same"
                  title={t("selftest.diffUnchangedFeats", {
                    count: shownFeatsSame.length,
                  })}
                >
                  <MonoList items={shownFeatsSame} query={diffFilter} />
                </DiffDisclosure>
              ) : null}
            </div>
          )}
          {showFields && newlyTrackedRows.length ? (
            <NewlyTrackedDiffGroup
              key={`${detail.id}:${compareId}`}
              items={newlyTrackedRows}
              query={diffFilter}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
});
