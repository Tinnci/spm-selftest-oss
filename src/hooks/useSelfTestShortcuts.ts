import { useEffect, useRef, type RefObject } from "react";
import type { SelfTestRecord, SelfTestSummary } from "@/api/self_test";
import type { ScrollableTabItem } from "@/components/ui/scrollable-tabs";

export const SHORTCUT_DEFINITIONS = [
  { keys: ["Ctrl/⌘", "K"], labelKey: "selftest.shortcuts.search" },
  { keys: ["Ctrl/⌘", "S"], labelKey: "selftest.shortcuts.saveMeta" },
  { keys: ["Ctrl/⌘", "Z / ⇧+Z"], labelKey: "selftest.shortcuts.undoRedo" },
  { keys: ["Ctrl/⌘", "E"], labelKey: "selftest.shortcuts.exportExcel" },
  { keys: ["Ctrl/⌘", "Enter"], labelKey: "selftest.shortcuts.collect" },
  { keys: ["Alt + ← / →"], labelKey: "selftest.shortcuts.history" },
  { keys: ["↑ / ↓", "J / K"], labelKey: "selftest.shortcuts.navigate" },
  { keys: ["1 – 7"], labelKey: "selftest.shortcuts.tabs" },
  { keys: ["N"], labelKey: "selftest.shortcuts.newCollect" },
  { keys: ["R"], labelKey: "selftest.shortcuts.recheck" },
  { keys: ["Esc"], labelKey: "selftest.shortcuts.clear" },
  { keys: ["?"], labelKey: "selftest.shortcuts.help" },
  { keys: ["Alt + Click"], labelKey: "selftest.shortcuts.altCompare" },
  { keys: ["Shift + Click"], labelKey: "selftest.shortcuts.shiftSelect" },
] as const;

export function useSelfTestShortcuts<T extends string>({
  active,
  filteredRecords,
  selectedId,
  searchRef,
  metaDirty,
  savingMeta,
  detail,
  visibleTabs,
  onRun,
  onSelect,
  onClear,
  onRecheck,
  onOpenCollection,
  onSelectTab,
  onToggleShortcuts,
  onSaveMeta,
  onExportExcel,
  onHistoryBack,
  onHistoryForward,
}: {
  active: boolean;
  filteredRecords: SelfTestSummary[];
  selectedId: string | null;
  searchRef: RefObject<HTMLInputElement | null>;
  metaDirty: boolean;
  savingMeta: boolean;
  detail: SelfTestRecord | null;
  visibleTabs: ScrollableTabItem<T>[];
  onRun: () => Promise<void> | void;
  onSelect: (id: string) => Promise<void> | void;
  onClear: () => void;
  onRecheck: () => Promise<void> | void;
  onOpenCollection: () => void;
  onSelectTab: (id: T) => void;
  onToggleShortcuts: () => void;
  onSaveMeta: () => Promise<boolean> | void;
  onExportExcel: (id: string) => Promise<void> | void;
  onHistoryBack?: () => void;
  onHistoryForward?: () => void;
}) {
  const actions = {
    run: onRun,
    select: onSelect,
    clear: onClear,
    recheck: onRecheck,
    openCollection: onOpenCollection,
    selectTab: onSelectTab,
    toggleShortcuts: onToggleShortcuts,
    saveMeta: () => {
      if (metaDirty && !savingMeta) void onSaveMeta();
    },
    exportExcel: () => {
      if (detail) void onExportExcel(detail.id);
    },
    historyBack: onHistoryBack,
    historyForward: onHistoryForward,
    metaDirty,
    visibleTabs,
  };
  const actionRef = useRef(actions);
  actionRef.current = actions;

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const element = event.target instanceof Element ? event.target : null;
      const target = element as HTMLElement | null;
      const dialogOpen =
        Boolean(document.querySelector('[role="dialog"]')) ||
        Boolean(element?.closest('[role="dialog"]'));
      if (dialogOpen) return;

      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (meta && event.key.toLowerCase() === "s") {
        if (actionRef.current.metaDirty) {
          event.preventDefault();
          actionRef.current.saveMeta();
        }
        return;
      }
      if (
        meta &&
        event.key.toLowerCase() === "e" &&
        !event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault();
        actionRef.current.exportExcel();
        return;
      }
      if (meta && event.key === "Enter") {
        event.preventDefault();
        void actionRef.current.run();
        return;
      }
      const tag = target?.tagName ?? "";
      const typing =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (typing) return;

      if (event.altKey && !meta && event.key === "ArrowLeft") {
        if (actionRef.current.historyBack) {
          event.preventDefault();
          actionRef.current.historyBack();
        }
        return;
      }
      if (event.altKey && !meta && event.key === "ArrowRight") {
        if (actionRef.current.historyForward) {
          event.preventDefault();
          actionRef.current.historyForward();
        }
        return;
      }

      if (
        element?.closest('.selftest-checks, .selftest-detail [role="tabpanel"]')
      )
        return;
      const lower = event.key.toLowerCase();
      if (
        event.key === "ArrowDown" ||
        lower === "j" ||
        event.key === "ArrowUp" ||
        lower === "k"
      ) {
        if (!filteredRecords.length) return;
        event.preventDefault();
        const index = filteredRecords.findIndex(
          (record) => record.id === selectedId,
        );
        const down = event.key === "ArrowDown" || lower === "j";
        const nextIndex = down
          ? Math.min(index + 1, filteredRecords.length - 1)
          : Math.max(index - 1, 0);
        const next = filteredRecords[Math.max(nextIndex, 0)];
        if (next && next.id !== selectedId)
          void actionRef.current.select(next.id);
        return;
      }
      if (event.key >= "1" && event.key <= "7") {
        const tab = actionRef.current.visibleTabs[Number(event.key) - 1];
        if (tab) {
          event.preventDefault();
          actionRef.current.selectTab(tab.id);
        }
        return;
      }
      if (lower === "n" && !meta && !event.altKey) {
        event.preventDefault();
        actionRef.current.openCollection();
        return;
      }
      if (lower === "r" && !meta && !event.altKey) {
        event.preventDefault();
        void actionRef.current.recheck();
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        actionRef.current.toggleShortcuts();
        return;
      }
      if (event.key === "Escape") actionRef.current.clear();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, filteredRecords, searchRef, selectedId]);
}
