import { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CheckLevel, SelfTestCheck } from "@/api/self_test";
import { Button } from "@/components/ui/button";
import { HighlightText } from "@/components/ui/highlight-text";
import {
  analyzePartitionConsistency,
  buildCddSummaryStrip,
  CDD_DOMAIN_ORDER,
  cddPropLabelKey,
  classifyCddDomain,
  isFrozenCddProp,
  type CddDomainId,
  type CddPropRow,
} from "@/selftest/cdd-taxonomy";

type GroupExpansion = Partial<Record<CddDomainId, boolean>>;

function useGroupExpansion(query: string, frozen: boolean, jumpProp?: string) {
  const [manual, setManual] = useState<GroupExpansion>(() =>
    jumpProp ? { [classifyCddDomain(jumpProp)]: true } : {},
  );
  const [filtered, setFiltered] = useState<GroupExpansion>({});
  const [previous, setPrevious] = useState({ query, frozen, jumpProp });
  const current =
    query || frozen
      ? ([filtered, setFiltered] as const)
      : ([manual, setManual] as const);
  const filterChanged = previous.query !== query || previous.frozen !== frozen;
  if (filterChanged || previous.jumpProp !== jumpProp) {
    setPrevious({ query, frozen, jumpProp });
    if (filterChanged) setFiltered({});
    if (jumpProp && previous.jumpProp !== jumpProp) {
      const [, setOpen] = current;
      setOpen((prev) => ({ ...prev, [classifyCddDomain(jumpProp)]: true }));
    }
  }
  return current;
}

export function CddProgressiveView({
  mode,
  rows,
  summaryProps,
  filterQuery = "",
  leftMissing = false,
  rightMissing = false,
  jumpProp,
  jumpLevel = "warn",
  checks,
  frozenOnly,
  onToggleFrozenOnly,
  onCopy,
}: {
  mode: "diff" | "readonly" | "single";
  rows: CddPropRow[];
  summaryProps: Record<string, string>;
  filterQuery?: string;
  leftMissing?: boolean;
  rightMissing?: boolean;
  jumpProp?: string;
  jumpLevel?: CheckLevel;
  checks?: SelfTestCheck[];
  frozenOnly?: boolean;
  onToggleFrozenOnly?: () => void;
  onCopy: (text: string) => void;
}) {
  const { t } = useTranslation();
  const alertKeys =
    mode === "diff" ? new Set(rows.map((row) => row.key)) : undefined;
  const summaryCards = buildCddSummaryStrip(summaryProps, alertKeys);
  const partitionCheck = analyzePartitionConsistency(summaryProps);
  const effectiveFrozenOnly = Boolean(frozenOnly) && mode !== "diff";

  const kernelEolBadge = (() => {
    if (!checks || checks.length === 0) return null;
    const expired = checks.find((c) => c.code === "kernel_eol_expired");
    if (expired) {
      return {
        tone: "error" as const,
        label: t("selftest.cddKernelEolExpired", {
          eol: expired.params?.eol ?? "",
          days: expired.params?.days_overdue ?? "",
        }),
      };
    }
    const expiring = checks.find((c) => c.code === "kernel_eol_expiring");
    if (expiring) {
      return {
        tone: "warn" as const,
        label: t("selftest.cddKernelEolExpiring", {
          eol: expiring.params?.eol ?? "",
          days: expiring.params?.remaining ?? "",
        }),
      };
    }
    if (checks.some((c) => c.code === "kernel_eol_valid")) {
      return null;
    }
    const branchRef = checks.find((c) => c.code === "kernel_eol_branch_ref");
    if (branchRef) {
      return {
        tone: "muted" as const,
        label: t("selftest.cddKernelEolBranchRef", {
          eol: branchRef.params?.eol ?? "",
        }),
      };
    }
    return {
      tone: "muted" as const,
      label: t("selftest.cddKernelEolUnknown"),
    };
  })();

  const visibleRows = effectiveFrozenOnly
    ? rows.filter(
        (row) =>
          isFrozenCddProp(row.key) ||
          partitionCheck.mismatchKeys.has(row.key) ||
          row.key === jumpProp,
      )
    : rows;

  const frozenDiffRows: CddPropRow[] = [];
  const byDomain = new Map<CddDomainId, CddPropRow[]>();
  for (const row of visibleRows) {
    if (mode === "diff" && isFrozenCddProp(row.key)) {
      frozenDiffRows.push(row);
      continue;
    }
    const domain = classifyCddDomain(row.key);
    const items = byDomain.get(domain) ?? [];
    items.push(row);
    byDomain.set(domain, items);
  }

  const grouped = CDD_DOMAIN_ORDER.map((domain) => {
    const items = (byDomain.get(domain) ?? []).sort((a, b) => {
      const aMis = partitionCheck.mismatchKeys.has(a.key) ? 0 : 1;
      const bMis = partitionCheck.mismatchKeys.has(b.key) ? 0 : 1;
      if (aMis !== bMis) return aMis - bMis;
      const aFroz = isFrozenCddProp(a.key) ? 0 : 1;
      const bFroz = isFrozenCddProp(b.key) ? 0 : 1;
      return aFroz - bFroz || a.key.localeCompare(b.key);
    });
    const mismatchCount =
      domain === "partitions"
        ? items.filter((item) => partitionCheck.mismatchKeys.has(item.key))
            .length
        : 0;
    const comparedCount =
      domain === "partitions"
        ? items.filter((item) => partitionCheck.comparedKeys.has(item.key))
            .length
        : 0;
    const defaultOpen =
      mode === "diff" || domain === "api_vintf" || mismatchCount > 0;
    return { domain, items, mismatchCount, comparedCount, defaultOpen };
  }).filter((group) => group.items.length > 0);

  const filtering = Boolean(filterQuery.trim()) || effectiveFrozenOnly;
  const [open, setOpen] = useGroupExpansion(
    filterQuery.trim(),
    effectiveFrozenOnly,
    jumpProp,
  );

  const renderPropCell = (row: CddPropRow, showDiffKind: boolean) => {
    const kind = !row.left ? "added" : !row.right ? "removed" : "changed";
    const frozen = isFrozenCddProp(row.key);
    const labelKey = cddPropLabelKey(row.key);
    const copyText =
      mode === "diff"
        ? `${row.key}: ${row.left || "(not set)"} -> ${row.right || "(not set)"}`
        : `${row.key}=${row.right || row.left}`;
    return (
      <th scope="row">
        <Button
          variant="plain"
          size="plain"
          type="button"
          className="selftest-cdd-prop-btn"
          onClick={() => onCopy(copyText)}
        >
          {showDiffKind ? (
            <span className={`selftest-cdd-kind is-${kind}`}>
              {t(
                kind === "added"
                  ? "selftest.diffKindAdded"
                  : kind === "removed"
                    ? "selftest.diffKindRemoved"
                    : "selftest.diffKindChanged",
              )}
            </span>
          ) : null}
          <span className="selftest-cdd-prop-stack">
            {labelKey ? (
              <span className="selftest-cdd-prop-label">{t(labelKey)}</span>
            ) : null}
            <code className="selftest-cdd-prop-name">
              <HighlightText text={row.key} query={filterQuery} />
            </code>
          </span>
          {!showDiffKind && frozen ? (
            <span className="selftest-cdd-frozen-tag">
              {t("selftest.legacy.cddFrozenBadge")}
            </span>
          ) : null}
        </Button>
      </th>
    );
  };

  const renderTable = (tableRows: CddPropRow[], isDiffTable: boolean) => (
    <div className="selftest-table-scroll">
      <table
        className={`selftest-diff-table selftest-cdd-diff-table${!isDiffTable ? " is-readonly" : ""}`}
      >
        <thead>
          <tr>
            <th scope="col">{t("selftest.diffPropColumn")}</th>
            {mode !== "single" ? (
              <th scope="col">{t("selftest.diffCompareRef")}</th>
            ) : null}
            <th scope="col">{t("selftest.diffTarget")}</th>
          </tr>
        </thead>
        <tbody>
          {tableRows.map((row) => {
            const frozen = isFrozenCddProp(row.key);
            const jumped = jumpProp === row.key;
            const mismatchExpected = partitionCheck.expectedByKey[row.key];
            const mismatchTag = mismatchExpected ? (
              <span className="selftest-cdd-mismatch-tag">
                {t("selftest.cddMismatchExpected", {
                  expected: mismatchExpected,
                })}
              </span>
            ) : null;
            const rowClasses = [
              isDiffTable ? "is-changed" : "",
              isDiffTable && frozen ? "is-cdd-critical" : "",
              !isDiffTable && (frozen || mismatchExpected)
                ? "is-cdd-frozen"
                : "",
              jumped ? `is-jump-highlight is-${jumpLevel}` : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <tr
                key={row.key}
                data-cdd-prop={row.key}
                className={rowClasses || undefined}
              >
                {renderPropCell(row, isDiffTable)}
                {mode === "single" ? null : mode === "readonly" &&
                  leftMissing ? (
                  <td className="selftest-cdd-missing-cell">
                    — {t("selftest.legacy.notInOlder")}
                  </td>
                ) : (
                  <td className="selftest-cdd-val">
                    <HighlightText
                      text={row.left || "(not set)"}
                      query={filterQuery}
                    />
                    {rightMissing && mismatchTag}
                  </td>
                )}
                {mode === "readonly" && rightMissing ? (
                  <td className="selftest-cdd-missing-cell">
                    — {t("selftest.legacy.notInOlder")}
                  </td>
                ) : (
                  <td className="selftest-cdd-val is-after">
                    <HighlightText
                      text={row.right || "(not set)"}
                      query={filterQuery}
                    />
                    {!rightMissing && mismatchTag}
                    {!rightMissing &&
                    row.key === "cdd.kernel.release" &&
                    row.right &&
                    kernelEolBadge ? (
                      <span
                        className={`selftest-cdd-mismatch-tag${kernelEolBadge.tone === "warn" ? "" : ` is-${kernelEolBadge.tone}`}`}
                      >
                        {kernelEolBadge.label}
                      </span>
                    ) : null}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="selftest-cdd-progressive">
      {summaryCards.length > 0 ? (
        <div className="selftest-cdd-summary-strip">
          {summaryCards.map((card) => (
            <div
              key={card.id}
              className={`selftest-cdd-summary-card${card.alert ? " is-alert" : ""}`}
            >
              <span className="selftest-cdd-summary-label">
                {t(card.labelKey)}
                {card.alert ? (
                  <i className="selftest-cdd-alert-dot" aria-hidden="true" />
                ) : null}
              </span>
              <strong className="selftest-cdd-summary-val">{card.value}</strong>
            </div>
          ))}
        </div>
      ) : null}

      {onToggleFrozenOnly && mode !== "diff" ? (
        <div className="selftest-cdd-readonly-bar">
          <span className="quiet">
            {mode === "single" || filtering
              ? t("selftest.legacy.cddCapturedCount", {
                  count: visibleRows.length,
                })
              : t("selftest.legacy.cddReadonlyFooter", { count: rows.length })}
          </span>
          <Button
            type="button"
            variant={effectiveFrozenOnly ? "default" : "secondary"}
            size="sm"
            aria-pressed={effectiveFrozenOnly}
            onClick={onToggleFrozenOnly}
          >
            <CheckCircle2 size={13} aria-hidden="true" />
            {t("selftest.legacy.cddFrozenOnly")}
          </Button>
        </div>
      ) : null}

      {mode === "diff" && frozenDiffRows.length > 0 ? (
        <div className="selftest-cdd-frozen-card">
          <div className="selftest-cdd-frozen-card-head">
            <AlertTriangle size={14} aria-hidden="true" />
            <strong>
              {t("selftest.cddFrozenChangesTitle", {
                count: frozenDiffRows.length,
              })}
            </strong>
          </div>
          {renderTable(frozenDiffRows, true)}
        </div>
      ) : null}

      {!visibleRows.length ? (
        <p className="quiet" role="status">
          {t("selftest.cddNoMatches")}
        </p>
      ) : null}
      {grouped.length > 0 ? (
        <div className="selftest-cdd-groups">
          {grouped.map((group) => {
            const isOpen =
              open[group.domain] ?? (filtering || group.defaultOpen);
            return (
              <details
                key={group.domain}
                className={`selftest-cdd-group${group.mismatchCount > 0 ? " is-mismatch" : ""}`}
                open={isOpen}
              >
                <summary
                  className="selftest-cdd-group-summary"
                  onClick={(event) => {
                    event.preventDefault();
                    setOpen((prev) => ({ ...prev, [group.domain]: !isOpen }));
                  }}
                >
                  <span className="selftest-cdd-group-title">
                    {t(`selftest.cddDomain.${group.domain}`)}
                  </span>
                  {group.comparedCount > 0 ? (
                    group.mismatchCount > 0 ? (
                      <span className="selftest-cdd-mismatch-tag">
                        {t("selftest.cddPartitionMismatch", {
                          count: group.mismatchCount,
                        })}
                      </span>
                    ) : (
                      <span className="selftest-cdd-consistent-tag">
                        {t("selftest.cddPartitionConsistent", {
                          count: group.comparedCount,
                        })}
                      </span>
                    )
                  ) : null}
                  <span className="selftest-cdd-group-count">
                    {t("selftest.legacy.cddCapturedCount", {
                      count: group.items.length,
                    })}
                  </span>
                  <ChevronRight
                    className="selftest-disclosure-chevron"
                    size={16}
                    aria-hidden="true"
                  />
                </summary>
                {renderTable(group.items, mode === "diff")}
              </details>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
