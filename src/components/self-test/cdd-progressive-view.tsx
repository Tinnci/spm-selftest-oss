import { useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CheckLevel } from "@/api/self_test";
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

export function CddProgressiveView({
  recordKey,
  mode,
  rows,
  summaryProps,
  filterQuery = "",
  leftMissing = false,
  rightMissing = false,
  jumpProp,
  jumpLevel = "warn",
  frozenOnly,
  onToggleFrozenOnly,
  onCopy,
}: {
  recordKey: string;
  mode: "diff" | "readonly" | "single";
  rows: CddPropRow[];
  summaryProps: Record<string, string>;
  filterQuery?: string;
  leftMissing?: boolean;
  rightMissing?: boolean;
  jumpProp?: string;
  jumpLevel?: CheckLevel;
  frozenOnly?: boolean;
  onToggleFrozenOnly?: () => void;
  onCopy: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [manualByRecord, setManualByRecord] = useState<{
    key: string;
    open: Partial<Record<CddDomainId, boolean>>;
  }>({ key: recordKey, open: {} });
  const manualOpen =
    manualByRecord.key === recordKey ? manualByRecord.open : {};
  const setGroupManual = (domain: CddDomainId, next: boolean) => {
    setManualByRecord((prev) => ({
      key: recordKey,
      open: {
        ...(prev.key === recordKey ? prev.open : {}),
        [domain]: next,
      },
    }));
  };

  const hasSearch = filterQuery.trim().length > 0;
  const alertKeys =
    mode === "diff" ? new Set(rows.map((row) => row.key)) : undefined;
  const summaryCards = buildCddSummaryStrip(summaryProps, alertKeys);
  const partitionCheck = analyzePartitionConsistency(summaryProps);
  const effectiveFrozenOnly = Boolean(frozenOnly) && mode !== "diff";

  const visibleRows = effectiveFrozenOnly
    ? rows.filter(
        (row) =>
          isFrozenCddProp(row.key) ||
          partitionCheck.mismatchKeys.has(row.key) ||
          row.key === jumpProp,
      )
    : rows;

  const frozenDiffRows =
    mode === "diff"
      ? visibleRows.filter((row) => isFrozenCddProp(row.key))
      : [];
  const groupedSource =
    mode === "diff"
      ? visibleRows.filter((row) => !isFrozenCddProp(row.key))
      : visibleRows;

  const grouped = CDD_DOMAIN_ORDER.map((domain) => {
    const items = groupedSource
      .filter((row) => classifyCddDomain(row.key) === domain)
      .sort((a, b) => {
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
    const defaultOpen =
      mode === "diff"
        ? domain !== "partitions" || mismatchCount > 0 || items.length > 0
        : effectiveFrozenOnly
          ? true
          : domain === "api_vintf" || mismatchCount > 0;
    return { domain, items, mismatchCount, defaultOpen };
  }).filter((group) => group.items.length > 0);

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
        <button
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
        </button>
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
                    {mismatchExpected ? (
                      <span className="selftest-cdd-mismatch-tag">
                        {t("selftest.cddMismatchExpected", {
                          expected: mismatchExpected,
                        })}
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
            {t("selftest.legacy.cddReadonlyFooter", { count: rows.length })}
          </span>
          <Button
            type="button"
            variant={effectiveFrozenOnly ? "secondary" : "outline"}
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

      {grouped.map((group) => {
        const hasJump =
          Boolean(jumpProp) &&
          group.items.some((item) => item.key === jumpProp);
        const isOpen = hasJump
          ? true
          : hasSearch
            ? true
            : manualOpen[group.domain] !== undefined
              ? Boolean(manualOpen[group.domain])
              : group.defaultOpen;

        return (
          <details
            key={group.domain}
            className={`selftest-cdd-group${group.mismatchCount > 0 ? " is-mismatch" : ""}`}
            open={isOpen}
            onToggle={(event) => {
              if (!hasJump && !hasSearch) {
                setGroupManual(group.domain, event.currentTarget.open);
              }
            }}
          >
            <summary className="selftest-cdd-group-summary">
              <span className="selftest-cdd-group-title">
                {t(`selftest.cddDomain.${group.domain}`)}
              </span>
              <span className="selftest-cdd-group-count">
                {t("selftest.legacy.cddCapturedCount", {
                  count: group.items.length,
                })}
              </span>
              {group.domain === "partitions" ? (
                group.mismatchCount > 0 ? (
                  <span className="selftest-cdd-mismatch-tag">
                    {t("selftest.cddPartitionMismatch", {
                      count: group.mismatchCount,
                    })}
                  </span>
                ) : (
                  <span className="selftest-cdd-consistent-tag">
                    {t("selftest.cddPartitionConsistent")}
                  </span>
                )
              ) : null}
            </summary>
            {renderTable(group.items, mode === "diff")}
          </details>
        );
      })}
    </div>
  );
}
