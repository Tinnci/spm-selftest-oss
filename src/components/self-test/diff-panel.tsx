import {
  ArrowLeftRight,
  ArrowUpLeft,
  CheckCircle2,
  Copy,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  SelfTestDiff,
  SelfTestRecord,
  SelfTestSummary,
} from "@/api/self_test";
import type { DiffJumpTarget } from "@/selftest/check-navigation";
import { Button } from "@/components/ui/button";
import { HighlightText } from "@/components/ui/highlight-text";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import { useCopyWithToast } from "@/hooks/useCopyWithToast";
import { formatIsoTimestamp } from "@/selftest/date";
import {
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

const FROZEN_CDD_PROPS = new Set([
  "ro.board.api_level",
  "ro.board.first_api_level",
  "ro.vendor.api_level",
  "ro.product.first_api_level",
  "ro.build.version.sdk",
  "ro.build.version.release",
  "ro.vndk.version",
  "ro.sf.lcd_density",
  "ro.product.brand",
  "ro.product.model",
  "ro.product.device",
  "ro.product.name",
  "ro.product.manufacturer",
  "ro.product.cpu.abi",
  "ro.product.cpu.abilist",
  "ro.product.cpu.abilist64",
  "ro.opengles.version",
  "ro.treble.enabled",
  "ro.boot.dynamic_partitions",
  "ro.build.ab_update",
]);

function isCriticalCddProp(key: string): boolean {
  return (
    FROZEN_CDD_PROPS.has(key) ||
    key.startsWith("ro.board.") ||
    key.startsWith("ro.vendor.api") ||
    key.startsWith("ro.product.first_api")
  );
}

function DiffMonoList({
  items,
  query,
  onCopy,
  tone,
  prefix = "",
  keyPrefix = "",
}: {
  items: string[];
  query: string;
  onCopy: (text: string) => void;
  tone?: "add" | "del";
  prefix?: string;
  keyPrefix?: string;
}) {
  const itemClass =
    tone === "add"
      ? "selftest-diff-add"
      : tone === "del"
        ? "selftest-diff-del"
        : undefined;
  return (
    <ul className="selftest-mono-list">
      {items.map((item) => (
        <li key={`${keyPrefix}${item}`} className={itemClass}>
          <button
            type="button"
            className="selftest-mono-item"
            onClick={() => onCopy(item)}
          >
            <span>
              {prefix}
              <HighlightText text={item} query={query} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function DiffPanel({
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
  const paneRef = useRef<HTMLDivElement>(null);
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
      !isCriticalCddProp(activeJump.highlightProp)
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
  const visibleKeyFields = diff
    ? changedOnly
      ? diff.key_fields.filter((f) => f.left !== f.right)
      : diff.key_fields
    : [];
  const showFields = diffScope === "all" || diffScope === "fields";
  const showCdd = diffScope === "all" || diffScope === "cdd";
  const showDrm = diffScope === "all" || diffScope === "drm";
  const showPackages = diffScope === "all" || diffScope === "packages";
  const showFeatures = diffScope === "all" || diffScope === "features";
  const diffTerm = diffFilter.trim().toLowerCase();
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
    ? (diff?.cdd_readonly_props?.length
        ? diff.cdd_readonly_props
        : cddLeftMissing && !cddRightMissing
          ? Object.entries(detail.cdd_props ?? {}).map(([key, right]) => ({
              key,
              left: "",
              right,
            }))
          : []
      )
        .slice()
        .sort((a, b) => {
          const aCrit = isCriticalCddProp(a.key) ? 0 : 1;
          const bCrit = isCriticalCddProp(b.key) ? 0 : 1;
          return aCrit - bCrit || a.key.localeCompare(b.key);
        })
    : [];
  const shownReadonlyCddProps = rawReadonlyCddProps.filter((c) => {
    if (frozenOnly && !isCriticalCddProp(c.key)) return false;
    if (!diffTerm) return true;
    return `${c.key} ${c.left} ${c.right}`.toLowerCase().includes(diffTerm);
  });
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
          <strong>
            {baselineRecord?.name || t("selftest.diffCompareRef")}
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
          <strong>
            {detail.name || detail.fields.build || t("selftest.diffTarget")}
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
            variant="outline"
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
          <>
            <div className="selftest-cdd-readonly-bar">
              <span className="quiet">
                {t("selftest.legacy.cddReadonlyFooter", {
                  count: rawReadonlyCddProps.length,
                })}
              </span>
              <Button
                type="button"
                variant={frozenOnly ? "secondary" : "outline"}
                size="sm"
                aria-pressed={frozenOnly}
                onClick={() => setFrozenOnly((v) => !v)}
              >
                <CheckCircle2 size={13} aria-hidden="true" />
                {t("selftest.legacy.cddFrozenOnly")}
              </Button>
            </div>
            <div className="selftest-table-scroll">
              <table className="selftest-diff-table selftest-cdd-diff-table is-readonly">
                <thead>
                  <tr>
                    <th scope="col">{t("selftest.diffPropColumn")}</th>
                    <th scope="col">{t("selftest.diffCompareRef")}</th>
                    <th scope="col">{t("selftest.diffTarget")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shownReadonlyCddProps.map((c) => {
                    const frozen = isCriticalCddProp(c.key);
                    const presentVal = c.right || c.left;
                    const jumped = activeJump?.highlightProp === c.key;
                    return (
                      <tr
                        key={c.key}
                        data-cdd-prop={c.key}
                        className={
                          [
                            frozen ? "is-cdd-frozen" : "",
                            jumped
                              ? `is-jump-highlight is-${activeJump.level}`
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" ") || undefined
                        }
                      >
                        <th scope="row">
                          <button
                            type="button"
                            className="selftest-cdd-prop-btn"
                            onClick={() =>
                              copyWithToast(`${c.key}=${presentVal}`)
                            }
                          >
                            <code className="selftest-cdd-prop-name">
                              <HighlightText text={c.key} query={diffFilter} />
                            </code>
                            {frozen ? (
                              <span className="selftest-cdd-frozen-tag">
                                {t("selftest.legacy.cddFrozenBadge")}
                              </span>
                            ) : null}
                          </button>
                        </th>
                        {cddLeftMissing ? (
                          <td className="selftest-cdd-missing-cell">
                            — {t("selftest.legacy.notInOlder")}
                          </td>
                        ) : (
                          <td className="selftest-cdd-val is-after">
                            <HighlightText text={c.left} query={diffFilter} />
                          </td>
                        )}
                        {cddRightMissing ? (
                          <td className="selftest-cdd-missing-cell">
                            — {t("selftest.legacy.notInOlder")}
                          </td>
                        ) : (
                          <td className="selftest-cdd-val is-after">
                            <HighlightText text={c.right} query={diffFilter} />
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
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
  const hasScopeChanges =
    (showFields &&
      (shownFieldChanges.length > 0 || shownOverlayDiffs.length > 0)) ||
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
      <div className="selftest-diff-pair">
        <div className="selftest-diff-side">
          <span className="selftest-diff-role">
            {t("selftest.diffCompareRef")}
          </span>
          <strong>{baselineRecord?.name || t("selftest.compareNone")}</strong>
          {baselineRecord ? (
            <span className="quiet">
              {baselineRecord.build} ·{" "}
              {baselineRecord.collected_at.slice(0, 10)}
            </span>
          ) : null}
        </div>
        <ArrowLeftRight className="selftest-diff-arrow" aria-hidden="true" />
        <div className="selftest-diff-side is-target">
          <span className="selftest-diff-role">{t("selftest.diffTarget")}</span>
          <strong>{detail.name || detail.fields.build}</strong>
          <span className="quiet">
            {detail.fields.build} · {detail.collected_at.slice(0, 10)}
          </span>
        </div>
      </div>

      <div className="selftest-diff-controls">
        <select
          className="cal-model-select"
          aria-label={t("selftest.compareWith")}
          value={compareId}
          onChange={(e) => setCompareId(e.target.value)}
        >
          <option value="">{t("selftest.compareNone")}</option>
          {compareCandidates.map((r) => (
            <option key={r.id} value={r.id}>
              {r.model_code || r.model}
              {r.ota_version ? " · " + r.ota_version : ""} · {r.build} (
              {formatIsoTimestamp(r.collected_at, false)})
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          size="sm"
          disabled={!compareId || compareId === detail.id}
          onClick={() => void handleSwapDiff()}
        >
          <ArrowLeftRight aria-hidden="true" />
          {t("selftest.swapDiff")}
        </Button>
        {diff ? (
          <Button
            variant="outline"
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
              <button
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
              </button>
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
                variant="ghost"
                size="sm"
                className="selftest-jump-return-btn"
                onClick={onReturnToChecks}
              >
                <ArrowUpLeft size={13} aria-hidden="true" />
                {t("selftest.returnToChecks")}
              </Button>
            ) : null}
          </div>

          {!hasScopeChanges ? (
            diffScope === "cdd" && cddUnavailable ? (
              cddReadonlySection
            ) : (
              <>
                <p className="quiet">
                  {diffTotal === 0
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
                                {t(`selftest.field.${field.key}`, {
                                  defaultValue: field.key,
                                })}
                              </th>
                              <td>{field.left || "-"}</td>
                              <td className={changed ? "is-after" : ""}>
                                {field.right || "-"}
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
                  <div className="selftest-table-scroll">
                    <table className="selftest-diff-table selftest-cdd-diff-table">
                      <thead>
                        <tr>
                          <th scope="col">{t("selftest.diffPropColumn")}</th>
                          <th scope="col">{t("selftest.diffCompareRef")}</th>
                          <th scope="col">{t("selftest.diffTarget")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shownCddPropDiffs.map((c) => {
                          const kind = !c.left
                            ? "added"
                            : !c.right
                              ? "removed"
                              : "changed";
                          const critical = isCriticalCddProp(c.key);
                          const jumped = activeJump?.highlightProp === c.key;
                          return (
                            <tr
                              key={c.key}
                              data-cdd-prop={c.key}
                              className={`is-changed${critical ? " is-cdd-critical" : ""}${jumped ? ` is-jump-highlight is-${activeJump.level}` : ""}`}
                            >
                              <th scope="row">
                                <button
                                  type="button"
                                  className="selftest-cdd-prop-btn"
                                  onClick={() =>
                                    copyWithToast(
                                      `${c.key}: ${c.left || "(not set)"} -> ${c.right || "(not set)"}`,
                                    )
                                  }
                                >
                                  <span
                                    className={`selftest-cdd-kind is-${kind}`}
                                  >
                                    {t(
                                      kind === "added"
                                        ? "selftest.diffKindAdded"
                                        : kind === "removed"
                                          ? "selftest.diffKindRemoved"
                                          : "selftest.diffKindChanged",
                                    )}
                                  </span>
                                  <code className="selftest-cdd-prop-name">
                                    <HighlightText
                                      text={c.key}
                                      query={diffFilter}
                                    />
                                  </code>
                                </button>
                              </th>
                              <td className="selftest-cdd-val">
                                <HighlightText
                                  text={c.left || "(not set)"}
                                  query={diffFilter}
                                />
                              </td>
                              <td className="selftest-cdd-val is-after">
                                <HighlightText
                                  text={c.right || "(not set)"}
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
                  <ul className="selftest-mono-list">
                    {shownDrmAdded.map((x) => (
                      <li key={`da-${x}`} className="selftest-diff-add">
                        <button
                          type="button"
                          className="selftest-mono-item"
                          onClick={() => void copyWithToast(x)}
                        >
                          <span>
                            + <HighlightText text={x} query={diffFilter} />
                          </span>
                        </button>
                      </li>
                    ))}
                    {shownDrmRemoved.map((x) => (
                      <li key={`dr-${x}`} className="selftest-diff-del">
                        <button
                          type="button"
                          className="selftest-mono-item"
                          onClick={() => void copyWithToast(x)}
                        >
                          <span>
                            - <HighlightText text={x} query={diffFilter} />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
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
                  <DiffMonoList
                    items={shownPkgsAdded}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                    tone="add"
                    prefix="+ "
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
                  <DiffMonoList
                    items={shownPkgsRemoved}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                    tone="del"
                    prefix="- "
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
                  <DiffMonoList
                    items={shownFeatsAdded}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                    tone="add"
                    prefix="+ "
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
                  <DiffMonoList
                    items={shownFeatsRemoved}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                    tone="del"
                    prefix="- "
                  />
                </div>
              ) : null}

              {!changedOnly &&
              (diffScope === "all" || diffScope === "packages") &&
              shownPkgsSame.length ? (
                <details className="selftest-diff-same">
                  <summary>
                    {t("selftest.diffUnchangedPkgs", {
                      count: shownPkgsSame.length,
                    })}
                  </summary>
                  <DiffMonoList
                    items={shownPkgsSame}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                  />
                </details>
              ) : null}

              {!changedOnly &&
              (diffScope === "all" || diffScope === "features") &&
              shownFeatsSame.length ? (
                <details className="selftest-diff-same">
                  <summary>
                    {t("selftest.diffUnchangedFeats", {
                      count: shownFeatsSame.length,
                    })}
                  </summary>
                  <DiffMonoList
                    items={shownFeatsSame}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                  />
                </details>
              ) : null}
            </div>
          )}
          {showFields && newlyTrackedRows.length ? (
            <NewlyTrackedDiffGroup
              items={newlyTrackedRows}
              query={diffFilter}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
