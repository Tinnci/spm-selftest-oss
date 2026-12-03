import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { HighlightText } from "@/components/ui/highlight-text";
import { SearchInput } from "@/components/ui/search-input";
import { useCopyWithToast } from "@/hooks/useCopyWithToast";

export function FilterableMonoList({
  items,
  filter,
  onFilterChange,
  placeholder,
  emptyText,
  panelId,
  tabId,
}: {
  items: string[];
  filter: string;
  onFilterChange: (value: string) => void;
  placeholder: string;
  emptyText: string;
  panelId: string;
  tabId: string;
}) {
  const { t } = useTranslation();
  const copyWithToast = useCopyWithToast();
  const [copiedEntry, setCopiedEntry] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const deferredFilter = useDeferredValue(filter);
  const pageSize =
    typeof document !== "undefined" &&
    document.documentElement.dataset.perfTier === "low"
      ? 100
      : 200;

  const filtered = useMemo(() => {
    const term = deferredFilter.trim().toLowerCase();
    return term
      ? items.filter((entry) => entry.toLowerCase().includes(term))
      : items;
  }, [items, deferredFilter]);

  const [sliceState, setSliceState] = useState<{
    items: string[];
    query: string;
    pageSize: number;
    visible: number;
  }>({ items, query: deferredFilter, pageSize, visible: pageSize });

  const visibleCount =
    sliceState.items === items &&
    sliceState.query === deferredFilter &&
    sliceState.pageSize === pageSize
      ? sliceState.visible
      : pageSize;

  const visibleItems = useMemo(
    () => filtered.slice(0, visibleCount),
    [filtered, visibleCount],
  );

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const handleCopy = async (entry: string) => {
    const ok = await copyWithToast(entry);
    if (!ok) return;
    setCopiedEntry(entry);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedEntry(null), 1200);
  };

  return (
    <div
      className="selftest-list-pane"
      role="tabpanel"
      id={panelId}
      aria-labelledby={tabId}
      tabIndex={0}
    >
      <SearchInput
        value={filter}
        placeholder={placeholder}
        ariaLabel={placeholder}
        onChange={onFilterChange}
      />
      <ul className="selftest-mono-list">
        {visibleItems.map((entry) => {
          const isCopied = copiedEntry === entry;
          return (
            <li key={entry}>
              <button
                type="button"
                className={`selftest-mono-item${isCopied ? " is-copied" : ""}`}
                title={t("selftest.ctxCopyValue")}
                onClick={() => void handleCopy(entry)}
              >
                <span className="selftest-mono-item-text">
                  <HighlightText text={entry} query={deferredFilter} />
                </span>
                <span className="selftest-mono-item-icon" aria-hidden="true">
                  {isCopied ? <Check size={12} /> : <Copy size={12} />}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {filtered.length > visibleCount ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
          <span>
            {t("selftest.list.showingCount", {
              shown: visibleCount,
              total: filtered.length,
            })}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() =>
                setSliceState({
                  items,
                  query: deferredFilter,
                  pageSize,
                  visible: Math.min(filtered.length, visibleCount + pageSize),
                })
              }
            >
              {t("selftest.list.showMore", {
                count: Math.min(pageSize, filtered.length - visibleCount),
              })}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() =>
                setSliceState({
                  items,
                  query: deferredFilter,
                  pageSize,
                  visible: filtered.length,
                })
              }
            >
              {t("selftest.list.showAll")}
            </Button>
          </div>
        </div>
      ) : null}
      {filtered.length === 0 ? <p className="quiet">{emptyText}</p> : null}
    </div>
  );
}
