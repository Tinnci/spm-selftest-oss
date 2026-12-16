import { useState, type ReactNode } from "react";
import { ChevronRight, History, Info } from "lucide-react";
import { useTranslation } from "react-i18next";
import { HighlightText } from "@/components/ui/highlight-text";

export type NewlyTrackedRow = {
  key: string;
  label: string;
  left: string;
  right: string;
};

export function LegacySectionNotice({
  title,
  description,
  compact = false,
}: {
  title: string;
  description: string;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={
        compact ? "selftest-legacy-notice is-compact" : "selftest-legacy-notice"
      }
      role="note"
    >
      <span className="selftest-legacy-icon" aria-hidden="true">
        <History size={compact ? 14 : 16} />
      </span>
      <div className="selftest-legacy-copy">
        <div className="selftest-legacy-head">
          <span className="selftest-legacy-badge">
            {t("selftest.legacy.badge")}
          </span>
          <strong>{title}</strong>
        </div>
        <p>{description}</p>
      </div>
    </div>
  );
}

export function DiffDisclosure({
  className,
  query,
  title,
  children,
}: {
  className: string;
  query: string;
  title: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const term = query.trim();
  const [search, setSearch] = useState({ term, open: true });
  if (search.term !== term) setSearch({ term, open: true });
  const open = term ? search.open : expanded;
  return (
    <details className={className} open={open}>
      <summary
        className="selftest-diff-disclosure"
        onClick={(event) => {
          event.preventDefault();
          if (term) setSearch({ term, open: !open });
          else setExpanded(!open);
        }}
      >
        <span>{title}</span>
        <ChevronRight
          className="selftest-disclosure-chevron"
          size={16}
          aria-hidden="true"
        />
      </summary>
      {children}
    </details>
  );
}

export function NewlyTrackedDiffGroup({
  items,
  query,
}: {
  items: NewlyTrackedRow[];
  query: string;
}) {
  const { t } = useTranslation();
  if (!items.length) return null;
  const uncapturedLabel = t("selftest.legacy.notInOlder");
  return (
    <DiffDisclosure
      className="selftest-newly-tracked"
      query={query}
      title={
        <>
          <Info
            size={14}
            className="selftest-newly-tracked-icon"
            aria-hidden="true"
          />
          <span className="selftest-legacy-badge">
            {t("selftest.legacy.newlyTrackedBadge", { count: items.length })}
          </span>
          <span className="selftest-newly-tracked-caption">
            {t("selftest.diffNewlyTrackedHint")}
          </span>
        </>
      }
    >
      <dl className="selftest-fields">
        {items.map((item) => (
          <div key={item.key} className="selftest-field-row">
            <dt>
              <HighlightText text={item.label} query={query} />
            </dt>
            <dd className="selftest-legacy-diff-dd">
              {item.left ? (
                <span className="selftest-legacy-chip is-value">
                  <HighlightText text={item.left} query={query} />
                </span>
              ) : (
                <span className="selftest-legacy-chip is-missing">
                  {uncapturedLabel}
                </span>
              )}
              <span className="quiet" aria-hidden="true">
                →
              </span>
              {item.right ? (
                <span className="selftest-legacy-chip is-value">
                  <HighlightText text={item.right} query={query} />
                </span>
              ) : (
                <span className="selftest-legacy-chip is-missing">
                  {uncapturedLabel}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </DiffDisclosure>
  );
}
