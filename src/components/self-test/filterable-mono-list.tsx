import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronsDown,
  ChevronsUp,
  Copy,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { HighlightText } from "@/components/ui/highlight-text";
import { SearchInput } from "@/components/ui/search-input";
import { useCopyWithToast } from "@/hooks/useCopyWithToast";

type ListSearch = {
  filter: string;
  onFilterChange: (value: string) => void;
  placeholder: string;
  emptyText: string;
  panelId: string;
  tabId: string;
};

export function FilterableMonoList({
  items,
  ...search
}: ListSearch & { items: string[] }) {
  const deferredFilter = useDeferredValue(search.filter);
  const filtered = useMemo(() => {
    const term = deferredFilter.trim().toLowerCase();
    return term
      ? items.filter((entry) => entry.toLowerCase().includes(term))
      : items;
  }, [items, deferredFilter]);

  return <MonoList items={filtered} query={deferredFilter} search={search} />;
}

export function MonoList({
  items: filtered,
  query,
  tone,
  search,
}: {
  items: string[];
  query: string;
  tone?: "add" | "del";
  search?: ListSearch;
}) {
  const listId = useId();
  const { t } = useTranslation();
  const copyWithToast = useCopyWithToast();
  const [copiedEntry, setCopiedEntry] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pageSize =
    typeof document !== "undefined" &&
    document.documentElement.dataset.perfTier === "low"
      ? 100
      : 200;

  const [slice, setSlice] = useState({ filtered, pageSize, visible: pageSize });
  if (slice.filtered !== filtered || slice.pageSize !== pageSize) {
    setSlice({ filtered, pageSize, visible: pageSize });
  }
  const visibleCount = Math.min(filtered.length, slice.visible);
  const hasMore = visibleCount < filtered.length;
  const paneRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLLIElement>(null);
  const autoAppend = typeof IntersectionObserver !== "undefined";

  useEffect(() => {
    const trigger = triggerRef.current;
    if (!autoAppend || !hasMore || !trigger) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setSlice((current) =>
          current === slice
            ? { ...current, visible: visibleCount + pageSize }
            : current,
        );
      },
      { scrollMargin: "0px 0px 320px" },
    );
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [autoAppend, hasMore, slice, visibleCount, pageSize]);

  const scrollToStart = () => {
    const pane = paneRef.current;
    const toolbar = pane?.firstElementChild;
    if (
      pane &&
      toolbar &&
      pane.getBoundingClientRect().top < toolbar.getBoundingClientRect().top
    ) {
      pane.scrollIntoView({ block: "start" });
    }
  };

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
      ref={paneRef}
      className="selftest-list-pane"
      role={search ? "tabpanel" : undefined}
      id={search?.panelId}
      aria-labelledby={search?.tabId}
      tabIndex={search ? 0 : undefined}
    >
      {search || filtered.length > pageSize ? (
        <div className="selftest-list-toolbar">
          {search && (
            <>
              <SearchInput
                value={search.filter}
                placeholder={search.placeholder}
                ariaLabel={search.placeholder}
                onChange={(value) => {
                  scrollToStart();
                  search.onFilterChange(value);
                }}
              />
              <span className="selftest-list-count" role="status">
                {t(
                  query.trim()
                    ? "selftest.list.matches"
                    : "selftest.list.total",
                  { count: filtered.length },
                )}
              </span>
            </>
          )}
          {filtered.length > pageSize ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              aria-controls={listId}
              onClick={() => {
                if (!hasMore) scrollToStart();
                setSlice({
                  ...slice,
                  visible: hasMore ? filtered.length : pageSize,
                });
              }}
            >
              {hasMore ? (
                <ChevronsDown aria-hidden="true" />
              ) : (
                <ChevronsUp aria-hidden="true" />
              )}
              {t(hasMore ? "selftest.list.showAll" : "selftest.list.collapse")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ul className="selftest-mono-list" id={listId}>
        {visibleItems.map((entry, index) => {
          const isCopied = copiedEntry === entry;
          return (
            <li
              key={entry}
              className={tone ? `selftest-diff-${tone}` : undefined}
              ref={
                hasMore && index === visibleCount - 1 ? triggerRef : undefined
              }
            >
              <Button
                variant="plain"
                size="plain"
                type="button"
                className={`selftest-mono-item${isCopied ? " is-copied" : ""}`}
                title={t("selftest.ctxCopyValue")}
                onClick={() => void handleCopy(entry)}
              >
                <span className="selftest-mono-item-text">
                  {tone === "add" ? "+ " : tone === "del" ? "- " : ""}
                  <HighlightText text={entry} query={query} />
                </span>
                <span className="selftest-mono-item-icon" aria-hidden="true">
                  {isCopied ? <Check size={12} /> : <Copy size={12} />}
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      {hasMore && !autoAppend ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() =>
            setSlice({ ...slice, visible: visibleCount + pageSize })
          }
        >
          <ChevronDown aria-hidden="true" />
          {t("selftest.list.showMore", {
            count: Math.min(pageSize, filtered.length - visibleCount),
          })}
        </Button>
      ) : null}
      {search && filtered.length === 0 ? (
        <p className="quiet">{search.emptyText}</p>
      ) : null}
    </div>
  );
}
