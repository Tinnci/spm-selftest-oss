import {
  ArrowUpDown,
  Ban,
  Check,
  ChevronDown,
  Clock,
  Lock,
  Package,
  Search,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Button } from "@/components/ui/button";
import { HighlightText } from "@/components/ui/highlight-text";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";

export type RecordDateKind = "patch" | "build" | "collected";

export type RecordBaselineOption = {
  id: string;
  primary: string;
  meta?: string;
  tooltip?: string;
  locked?: boolean;
  testType?: string;
  sourceKind?: string;
  sameModel?: boolean;
  patchDate?: string;
  buildDate?: string;
  collectedDate?: string;
  sortDate?: string;
  searchText?: string;
  checkErrors?: number;
  checkWarnings?: number;
};

export type RecordBaselineExtraOption = {
  value: string;
  label: string;
  selected?: boolean;
};

type BaselineFilterChip = {
  id: string;
  label: string;
  lockedIcon?: boolean;
};

type BaselineSortMode = "collected" | "patch" | "build" | "name";

type RecordBaselineMenuProps = {
  id?: string;
  selectedId: string | null;
  onSelect: (value: string, label: string) => void;
  options: RecordBaselineOption[];
  extraOptions?: RecordBaselineExtraOption[];
  prefixLabel?: string;
  emptyLabel: string;
  noCandidatesLabel?: string;
  typeBadge?: string | null;
  sourceBadge?: string | null;
  primaryLabel?: string | null;
  dateLabel?: string | null;
  dateKind?: RecordDateKind;
  dateTime?: string;
  ariaLabel?: string;
  title?: string;
  disabled?: boolean;
  compact?: boolean;
  highlighted?: boolean;
  triggerRef?: RefObject<HTMLButtonElement | null>;
};

const SORT_LABELS: Record<BaselineSortMode, string> = {
  collected: "采集 ↓",
  patch: "补丁 ↓",
  build: "构建 ↓",
  name: "名称",
};

const SORT_ORDER: BaselineSortMode[] = ["collected", "patch", "build", "name"];

const DATE_META: Record<RecordDateKind, { label: string; title: string }> = {
  patch: { label: "补丁", title: "安全补丁日期" },
  build: { label: "构建", title: "构建日期" },
  collected: { label: "采集", title: "采集时间" },
};

function parseDateValue(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function optionSortTimestamp(
  option: RecordBaselineOption,
  mode: BaselineSortMode,
): number {
  if (mode === "patch") return parseDateValue(option.patchDate);
  if (mode === "build") return parseDateValue(option.buildDate);
  return parseDateValue(option.sortDate || option.collectedDate);
}

function formatSourceChip(sourceKind: string): string {
  const normalized = sourceKind.trim().toLowerCase();
  if (normalized === "zip") return "ZIP";
  if (normalized === "cts") return "CTS";
  if (normalized === "adb") return "ADB";
  return sourceKind.toUpperCase();
}

function nextSortMode(current: BaselineSortMode): BaselineSortMode {
  const index = SORT_ORDER.indexOf(current);
  return SORT_ORDER[(index + 1) % SORT_ORDER.length];
}

function extraOptionIcon(value: string) {
  if (value === "__auto__" || value === "") {
    return <Sparkles size={13} aria-hidden="true" />;
  }
  return <Ban size={13} aria-hidden="true" />;
}

function DateIcon({ kind }: { kind: RecordDateKind }) {
  if (kind === "patch") return <ShieldCheck size={11} aria-hidden="true" />;
  if (kind === "build") return <Package size={11} aria-hidden="true" />;
  return <Clock size={11} aria-hidden="true" />;
}

export function RecordDateTags({
  patchDate,
  buildDate,
  collectedDate,
  highlight,
}: {
  patchDate?: string | null;
  buildDate?: string | null;
  collectedDate?: string | null;
  highlight?: RecordDateKind | null;
}) {
  const items: Array<{ kind: RecordDateKind; value: string }> = [];
  if (patchDate) items.push({ kind: "patch", value: patchDate });
  if (buildDate) items.push({ kind: "build", value: buildDate });
  if (collectedDate) items.push({ kind: "collected", value: collectedDate });
  if (items.length === 0) return null;

  return (
    <span className="selftest-date-tags">
      {items.map((item) => (
        <span
          key={item.kind}
          className={`selftest-date-tag is-${item.kind}${highlight === item.kind ? " is-highlighted" : ""}`}
          title={DATE_META[item.kind].title}
        >
          <DateIcon kind={item.kind} />
          <span className="selftest-date-value">{item.value}</span>
        </span>
      ))}
    </span>
  );
}

export function RecordBaselineMenu({
  id,
  selectedId,
  onSelect,
  options,
  extraOptions = [],
  prefixLabel,
  emptyLabel,
  noCandidatesLabel,
  typeBadge,
  sourceBadge,
  primaryLabel,
  dateLabel,
  dateKind = "collected",
  dateTime,
  ariaLabel,
  title,
  disabled,
  compact,
  highlighted,
  triggerRef,
}: RecordBaselineMenuProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState("all");
  const [sortMode, setSortMode] = useState<BaselineSortMode>("collected");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const hasSelection = Boolean(primaryLabel);
  const triggerClass = [
    "selftest-baseline-trigger",
    compact ? "is-compact" : "",
    hasSelection ? "" : "is-empty",
    highlighted ? "is-jump-highlight is-warn" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const filterChips = useMemo<BaselineFilterChip[]>(() => {
    const chips: BaselineFilterChip[] = [{ id: "all", label: "全部" }];
    const types = new Set<string>();
    const sources = new Set<string>();
    let hasLocked = false;
    for (const option of options) {
      if (option.testType) types.add(option.testType.toUpperCase());
      if (option.sourceKind) sources.add(option.sourceKind.toLowerCase());
      if (option.locked) hasLocked = true;
    }
    if (types.size > 1) {
      for (const type of Array.from(types).sort()) {
        chips.push({ id: `type:${type}`, label: type });
      }
    }
    if (sources.size > 1) {
      for (const source of Array.from(sources).sort()) {
        chips.push({
          id: `source:${source}`,
          label: formatSourceChip(source),
        });
      }
    }
    if (hasLocked) {
      chips.push({ id: "locked", label: "已锁定", lockedIcon: true });
    }
    return chips;
  }, [options]);

  const effectiveFilter = filterChips.some((chip) => chip.id === activeFilter)
    ? activeFilter
    : "all";

  const filteredOptions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = options.filter((option) => {
      if (effectiveFilter === "locked" && !option.locked) return false;
      if (
        effectiveFilter.startsWith("type:") &&
        (option.testType ?? "").toUpperCase() !== effectiveFilter.slice(5)
      ) {
        return false;
      }
      if (
        effectiveFilter.startsWith("source:") &&
        (option.sourceKind ?? "").toLowerCase() !== effectiveFilter.slice(7)
      ) {
        return false;
      }
      if (!needle) return true;
      const haystack = [
        option.primary,
        option.meta,
        option.tooltip,
        option.testType,
        option.sourceKind,
        option.patchDate,
        option.buildDate,
        option.collectedDate,
        option.searchText,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
    const sorted = [...matched];
    sorted.sort((a, b) => {
      if (sortMode === "name") {
        return a.primary.localeCompare(b.primary);
      }
      const diff =
        optionSortTimestamp(a, sortMode) - optionSortTimestamp(b, sortMode);
      if (diff !== 0) return -diff;
      const fallbackDiff =
        optionSortTimestamp(a, "collected") -
        optionSortTimestamp(b, "collected");
      if (fallbackDiff !== 0) return -fallbackDiff;
      return a.primary.localeCompare(b.primary);
    });
    return sorted;
  }, [effectiveFilter, options, query, sortMode]);

  const grouped = useMemo(() => {
    const hasSame = filteredOptions.some((o) => o.sameModel === true);
    const hasOther = filteredOptions.some((o) => o.sameModel === false);
    if (hasSame && hasOther) {
      return {
        split: true,
        sameModel: filteredOptions.filter((o) => o.sameModel === true),
        other: filteredOptions.filter((o) => o.sameModel !== true),
      };
    }
    return {
      split: false,
      sameModel: filteredOptions,
      other: [] as RecordBaselineOption[],
    };
  }, [filteredOptions]);

  const navigableItems = useMemo(() => {
    const items: Array<{ key: string; value: string; label: string }> = [];
    for (const extra of extraOptions) {
      items.push({
        key: `extra:${extra.value}`,
        value: extra.value,
        label: extra.label,
      });
    }
    for (const option of grouped.sameModel) {
      items.push({
        key: `opt:${option.id}`,
        value: option.id,
        label: option.primary,
      });
    }
    for (const option of grouped.other) {
      items.push({
        key: `opt:${option.id}`,
        value: option.id,
        label: option.primary,
      });
    }
    return items;
  }, [extraOptions, grouped.other, grouped.sameModel]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      searchRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const resolvedActiveKey = navigableItems.some(
    (item) => item.key === activeKey,
  )
    ? activeKey
    : (navigableItems[0]?.key ?? null);

  useEffect(() => {
    if (!open || !resolvedActiveKey || !listRef.current) return;
    const node = listRef.current.querySelector<HTMLElement>(
      `[data-nav-key="${CSS.escape(resolvedActiveKey)}"]`,
    );
    node?.scrollIntoView?.({ block: "nearest" });
  }, [open, resolvedActiveKey]);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery("");
      setActiveFilter("all");
      setActiveKey(null);
    }
  };

  const commitSelection = (value: string, label: string) => {
    onSelect(value, label);
    handleOpenChange(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || navigableItems.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const currentIndex = navigableItems.findIndex(
        (item) => item.key === resolvedActiveKey,
      );
      const nextIndex = (currentIndex + 1) % navigableItems.length;
      setActiveKey(navigableItems[nextIndex].key);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const currentIndex = navigableItems.findIndex(
        (item) => item.key === resolvedActiveKey,
      );
      const prevIndex =
        currentIndex <= 0 ? navigableItems.length - 1 : currentIndex - 1;
      setActiveKey(navigableItems[prevIndex].key);
    } else if (event.key === "Enter") {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".selftest-baseline-toolbar-chip")) return;
      const current = navigableItems.find(
        (item) => item.key === resolvedActiveKey,
      );
      if (current) {
        event.preventDefault();
        commitSelection(current.value, current.label);
      }
    }
  };

  const activeDateHighlight: RecordDateKind | null =
    sortMode === "name" ? null : sortMode;

  const renderOptionRow = (option: RecordBaselineOption) => {
    const navKey = `opt:${option.id}`;
    const isCurrent = selectedId === option.id;
    const isActive = resolvedActiveKey === navKey;
    const badgeLabel =
      option.testType?.toUpperCase() ||
      (option.sourceKind ? formatSourceChip(option.sourceKind) : null);
    const hasStructuredDates = Boolean(
      option.patchDate || option.buildDate || option.collectedDate,
    );
    const statusText =
      option.checkErrors && option.checkErrors > 0
        ? `阻断 ${option.checkErrors}`
        : option.checkWarnings && option.checkWarnings > 0
          ? `警告 ${option.checkWarnings}`
          : null;
    const statusTone =
      option.checkErrors && option.checkErrors > 0
        ? "is-error"
        : option.checkWarnings && option.checkWarnings > 0
          ? "is-warn"
          : "";

    return (
      <Button
        key={option.id}
        variant="plain"
        size="plain"
        role="option"
        aria-selected={isCurrent}
        data-nav-key={navKey}
        title={option.tooltip}
        className={`selftest-baseline-row${isCurrent ? " is-selected" : ""}${isActive ? " is-active" : ""}`}
        onMouseEnter={() => setActiveKey(navKey)}
        onClick={() => commitSelection(option.id, option.primary)}
      >
        {badgeLabel ? (
          <span className="selftest-baseline-type is-row">{badgeLabel}</span>
        ) : null}
        <span className="selftest-baseline-option">
          <span className="selftest-baseline-name">
            <HighlightText text={option.primary} query={query} />
          </span>
          {option.meta || hasStructuredDates || statusText ? (
            <span className="selftest-baseline-meta-row">
              {option.meta ? (
                <span className="selftest-baseline-meta">
                  <HighlightText text={option.meta} query={query} />
                </span>
              ) : null}
              <RecordDateTags
                patchDate={option.patchDate}
                buildDate={option.buildDate}
                collectedDate={option.collectedDate}
                highlight={activeDateHighlight}
              />
              {statusText ? (
                <span className={`selftest-baseline-status ${statusTone}`}>
                  {statusText}
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
        <span className="selftest-baseline-icons" aria-hidden="true">
          {option.locked ? <Lock size={12} /> : null}
          {isCurrent ? <Check size={14} /> : null}
        </span>
      </Button>
    );
  };

  const showToolbar = options.length > 0;
  const showChipsRow =
    options.length > 1 && (filterChips.length > 1 || options.length >= 3);

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        disabled={disabled}
        render={
          <Button
            ref={triggerRef}
            id={id}
            variant="plain"
            size="plain"
            disabled={disabled}
            className={triggerClass}
            aria-label={ariaLabel}
            title={title}
          >
            {hasSelection ? (
              <>
                {prefixLabel ? (
                  <span className="selftest-baseline-label">{prefixLabel}</span>
                ) : null}
                <span className="selftest-baseline-main">
                  {typeBadge ? (
                    <span className="selftest-baseline-type">{typeBadge}</span>
                  ) : null}
                  {sourceBadge ? (
                    <span className="selftest-baseline-type">
                      {sourceBadge}
                    </span>
                  ) : null}
                  <span className="selftest-baseline-name">{primaryLabel}</span>
                </span>
                {dateLabel ? (
                  <time
                    className={`selftest-baseline-date is-${dateKind}`}
                    dateTime={dateTime}
                    title={DATE_META[dateKind].title}
                  >
                    <DateIcon kind={dateKind} />
                    <span>
                      {DATE_META[dateKind].label} {dateLabel}
                    </span>
                  </time>
                ) : null}
              </>
            ) : (
              <span className="selftest-baseline-name">{emptyLabel}</span>
            )}
            <ChevronDown size={14} aria-hidden="true" />
          </Button>
        }
      />
      <PopoverContent
        align="start"
        className="selftest-baseline-menu"
        onKeyDown={handleKeyDown}
      >
        {showToolbar ? (
          <div className="selftest-baseline-toolbar">
            <div className="selftest-baseline-search">
              <Search size={14} aria-hidden="true" />
              <SearchInput
                ref={searchRef}
                value={query}
                onChange={(value) => {
                  setQuery(value);
                  setActiveKey(null);
                }}
                placeholder="搜索版本、机型或日期…"
                ariaLabel="搜索基线记录"
                clearLabel="清除搜索"
              />
            </div>
            {showChipsRow ? (
              <div className="selftest-baseline-filters">
                <div
                  className="selftest-baseline-chip-group"
                  role="group"
                  aria-label="筛选基线"
                >
                  {filterChips.map((chip) => {
                    const selected = effectiveFilter === chip.id;
                    return (
                      <Button
                        key={chip.id}
                        variant="plain"
                        size="plain"
                        aria-pressed={selected}
                        className={`selftest-filter-pill selftest-baseline-toolbar-chip${selected ? " is-active" : ""}`}
                        onClick={() => {
                          setActiveFilter(chip.id);
                          setActiveKey(null);
                        }}
                      >
                        {chip.lockedIcon ? (
                          <Lock size={11} aria-hidden="true" />
                        ) : null}
                        {chip.label}
                      </Button>
                    );
                  })}
                </div>
                <Button
                  variant="plain"
                  size="plain"
                  className="selftest-filter-pill selftest-baseline-toolbar-chip selftest-baseline-sort"
                  aria-label={`排序方式：${SORT_LABELS[sortMode]}`}
                  title="切换排序方式"
                  onClick={() => setSortMode((prev) => nextSortMode(prev))}
                >
                  <ArrowUpDown size={11} aria-hidden="true" />
                  {SORT_LABELS[sortMode]}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        <div
          ref={listRef}
          className="selftest-baseline-list"
          role="listbox"
          aria-label={ariaLabel ?? prefixLabel ?? emptyLabel}
        >
          {extraOptions.length > 0 ? (
            <div className="selftest-baseline-section">
              <div className="selftest-baseline-section-label">快捷选项</div>
              {extraOptions.map((item) => {
                const navKey = `extra:${item.value}`;
                const isActive = resolvedActiveKey === navKey;
                return (
                  <Button
                    key={item.value}
                    variant="plain"
                    size="plain"
                    role="option"
                    aria-selected={Boolean(item.selected)}
                    data-nav-key={navKey}
                    className={`selftest-baseline-row is-extra${item.selected ? " is-selected" : ""}${isActive ? " is-active" : ""}`}
                    onMouseEnter={() => setActiveKey(navKey)}
                    onClick={() => commitSelection(item.value, item.label)}
                  >
                    <span className="selftest-baseline-extra-icon">
                      {extraOptionIcon(item.value)}
                    </span>
                    <span className="selftest-baseline-option">
                      <span className="selftest-baseline-name">
                        {item.label}
                      </span>
                    </span>
                    <span
                      className="selftest-baseline-icons"
                      aria-hidden="true"
                    >
                      {item.selected ? <Check size={14} /> : null}
                    </span>
                  </Button>
                );
              })}
            </div>
          ) : null}

          {filteredOptions.length === 0 ? (
            <div className="selftest-baseline-empty">
              {options.length === 0 && noCandidatesLabel
                ? noCandidatesLabel
                : "没有匹配的记录"}
            </div>
          ) : grouped.split ? (
            <>
              <div className="selftest-baseline-section">
                <div className="selftest-baseline-section-label">
                  同机型记录 ({grouped.sameModel.length})
                </div>
                {grouped.sameModel.map(renderOptionRow)}
              </div>
              <div className="selftest-baseline-section">
                <div className="selftest-baseline-section-label">
                  跨来源 / 其他记录 ({grouped.other.length})
                </div>
                {grouped.other.map(renderOptionRow)}
              </div>
            </>
          ) : (
            <div className="selftest-baseline-section">
              {showToolbar ? (
                <div className="selftest-baseline-section-label">
                  候选记录 ({grouped.sameModel.length})
                </div>
              ) : null}
              {grouped.sameModel.map(renderOptionRow)}
            </div>
          )}
        </div>

        {showToolbar ? (
          <div className="selftest-baseline-footer">
            <span>共 {filteredOptions.length} 条匹配</span>
            <span className="selftest-baseline-hints" aria-hidden="true">
              <kbd>↑↓</kbd>
              <kbd>↵</kbd>
              <kbd>Esc</kbd>
            </span>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
