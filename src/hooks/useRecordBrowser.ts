import {
  cleanIdentity,
  codeKey,
  modelKey,
  modelLabel,
} from "@/selftest/model-identity";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SelfTestSummary } from "@/api/self_test";
import { localDate } from "@/selftest/date";

export type RecordSort = "newest" | "oldest" | "severity" | "model" | "name";

export type FilterSnapshot = {
  recordQuery: string;
  typeFilter: string;
  resultFilter: string;
  reviewFilter: string;
  modelFilter: string;
};

function severityRank(status: string): number {
  switch (status) {
    case "error":
      return 0;
    case "warn":
      return 1;
    case "unknown":
      return 2;
    case "pass":
      return 3;
    default:
      return 4;
  }
}

export function useRecordBrowser(
  records: SelfTestSummary[],
  pinnedIds: string[] = [],
) {
  const { t } = useTranslation();
  const [recordQuery, setRecordQuery] = useState("");
  const deferredQuery = useDeferredValue(recordQuery);
  const [recordSort, setRecordSort] = useState<RecordSort>("newest");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [typeFilter, setTypeFilter] = useState("all");
  const [resultFilter, setResultFilter] = useState("all");
  const [reviewFilter, setReviewFilter] = useState("all");
  const [modelFilter, setModelFilter] = useState("all");
  const lastSelectedIdRef = useRef<string | null>(null);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const availableModels = useMemo(() => {
    const projectMap = new Map<string, string>();
    const hardwareMap = new Map<string, string>();
    for (const record of records) {
      const project = cleanIdentity(record.model_code);
      if (project) {
        const pk = codeKey(project);
        if (!projectMap.has(pk)) projectMap.set(pk, project);
      }
      const hw = cleanIdentity(record.model);
      if (hw) {
        const hk = modelKey(hw);
        if (!hardwareMap.has(hk)) hardwareMap.set(hk, hw);
      }
    }
    const merged = new Set<string>([
      ...projectMap.values(),
      ...hardwareMap.values(),
    ]);
    return Array.from(merged).sort((a, b) => a.localeCompare(b));
  }, [records]);

  const knownProjectKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const record of records) {
      const pk = codeKey(record.model_code);
      if (pk) keys.add(pk);
    }
    return keys;
  }, [records]);

  const filteredRecords = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const filterCodeKey = modelFilter !== "all" ? codeKey(modelFilter) : "";
    const filterModelKey = modelFilter !== "all" ? modelKey(modelFilter) : "";
    const filterMatchesProject =
      Boolean(filterCodeKey) && knownProjectKeys.has(filterCodeKey);
    return records
      .filter((record) => {
        if (typeFilter !== "all" && record.test_type !== typeFilter)
          return false;
        if (resultFilter !== "all" && record.check_status !== resultFilter)
          return false;
        if (reviewFilter !== "all" && record.review_status !== reviewFilter)
          return false;
        if (modelFilter !== "all") {
          const recProject = codeKey(record.model_code);
          const recModel = modelKey(record.model);
          const matched = filterMatchesProject
            ? recProject === filterCodeKey ||
              (!recProject && recModel === filterModelKey)
            : recModel === filterModelKey || recProject === filterCodeKey;
          if (!matched) return false;
        }
        if (!q) return true;
        if (modelKey(q) && modelKey(record.model).includes(modelKey(q)))
          return true;
        return `${record.name} ${record.device ?? ""} ${record.soc_model ?? ""} ${record.model} ${record.model_code} ${record.ota_version} ${record.build} ${record.serial} ${record.note} ${record.gms} ${record.patch} ${record.test_type} ${record.tags.join(" ")}`
          .toLowerCase()
          .includes(q);
      })
      .sort((left, right) => {
        const leftPinned = pinnedSet.has(left.id) ? 0 : 1;
        const rightPinned = pinnedSet.has(right.id) ? 0 : 1;
        if (leftPinned !== rightPinned) return leftPinned - rightPinned;
        if (recordSort === "oldest") {
          return left.collected_at.localeCompare(right.collected_at);
        }
        if (recordSort === "severity") {
          const rankDiff =
            severityRank(left.check_status) - severityRank(right.check_status);
          if (rankDiff !== 0) return rankDiff;
          return right.collected_at.localeCompare(left.collected_at);
        }
        if (recordSort === "model") {
          const modelDiff =
            modelLabel(left).localeCompare(modelLabel(right)) ||
            left.model.localeCompare(right.model);
          if (modelDiff !== 0) return modelDiff;
          return right.collected_at.localeCompare(left.collected_at);
        }
        if (recordSort === "name") {
          const nameDiff = left.name.localeCompare(right.name);
          if (nameDiff !== 0) return nameDiff;
          return right.collected_at.localeCompare(left.collected_at);
        }
        return right.collected_at.localeCompare(left.collected_at);
      });
  }, [
    records,
    deferredQuery,
    typeFilter,
    resultFilter,
    reviewFilter,
    modelFilter,
    knownProjectKeys,
    recordSort,
    pinnedSet,
  ]);

  const recordGroups = useMemo(() => {
    const pinnedItems: SelfTestSummary[] = [];
    if (
      recordSort === "severity" ||
      recordSort === "model" ||
      recordSort === "name"
    ) {
      const sortedItems: SelfTestSummary[] = [];
      for (const record of filteredRecords) {
        if (pinnedSet.has(record.id)) {
          pinnedItems.push(record);
        } else {
          sortedItems.push(record);
        }
      }
      const result = [];
      if (pinnedItems.length > 0) {
        result.push({
          key: "pinned",
          label: t("selftest.groupPinned"),
          items: pinnedItems,
        });
      }
      if (sortedItems.length > 0) {
        result.push({
          key: "sorted",
          label: t(`selftest.sort.${recordSort}`),
          items: sortedItems,
        });
      }
      return result;
    }
    const today = localDate();
    const yesterday = localDate(-1);
    const weekAgo = localDate(-6);
    const groups = [
      {
        key: "today",
        label: t("selftest.groupToday"),
        items: [] as SelfTestSummary[],
      },
      {
        key: "yesterday",
        label: t("selftest.groupYesterday"),
        items: [] as SelfTestSummary[],
      },
      {
        key: "week",
        label: t("selftest.groupWeek"),
        items: [] as SelfTestSummary[],
      },
      {
        key: "earlier",
        label: t("selftest.groupEarlier"),
        items: [] as SelfTestSummary[],
      },
    ];
    for (const record of filteredRecords) {
      if (pinnedSet.has(record.id)) {
        pinnedItems.push(record);
        continue;
      }
      const day = record.collected_at.slice(0, 10);
      const index =
        day === today ? 0 : day === yesterday ? 1 : day >= weekAgo ? 2 : 3;
      groups[index].items.push(record);
    }
    if (recordSort === "oldest") {
      groups.reverse();
    }
    const nonEmpty = groups.filter((group) => group.items.length > 0);
    if (pinnedItems.length > 0) {
      return [
        {
          key: "pinned",
          label: t("selftest.groupPinned"),
          items: pinnedItems,
        },
        ...nonEmpty,
      ];
    }
    return nonEmpty;
  }, [filteredRecords, pinnedSet, recordSort, t]);

  const toggleSelected = (id: string, shiftKey = false) => {
    const anchor = lastSelectedIdRef.current;
    if (shiftKey && anchor && anchor !== id) {
      const ids = filteredRecords.map((r) => r.id);
      const from = ids.indexOf(anchor);
      const to = ids.indexOf(id);
      if (from !== -1 && to !== -1) {
        const start = Math.min(from, to);
        const end = Math.max(from, to);
        const range = ids.slice(start, end + 1);
        setSelectedIds((prev) => Array.from(new Set([...prev, ...range])));
        lastSelectedIdRef.current = id;
        return;
      }
    }
    lastSelectedIdRef.current = id;
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const toggleSelectAll = () => {
    const visible = filteredRecords.map((record) => record.id);
    const allSelected =
      visible.length > 0 && visible.every((id) => selectedIds.includes(id));
    setSelectedIds(allSelected ? [] : visible);
  };

  const clearFilters = (): FilterSnapshot | null => {
    const hasActive =
      recordQuery !== "" ||
      typeFilter !== "all" ||
      resultFilter !== "all" ||
      reviewFilter !== "all" ||
      modelFilter !== "all";
    const snapshot: FilterSnapshot = {
      recordQuery,
      typeFilter,
      resultFilter,
      reviewFilter,
      modelFilter,
    };
    setRecordQuery("");
    setTypeFilter("all");
    setResultFilter("all");
    setReviewFilter("all");
    setModelFilter("all");
    return hasActive ? snapshot : null;
  };

  const restoreFilters = (snapshot: FilterSnapshot) => {
    setRecordQuery(snapshot.recordQuery);
    setTypeFilter(snapshot.typeFilter);
    setResultFilter(snapshot.resultFilter);
    setReviewFilter(snapshot.reviewFilter);
    setModelFilter(snapshot.modelFilter);
  };

  return {
    recordQuery,
    setRecordQuery,
    recordSort,
    setRecordSort,
    selectedIds,
    setSelectedIds,
    typeFilter,
    setTypeFilter,
    resultFilter,
    setResultFilter,
    reviewFilter,
    setReviewFilter,
    modelFilter,
    setModelFilter,
    availableModels,
    filteredRecords,
    recordGroups,
    toggleSelected,
    toggleSelectAll,
    clearFilters,
    restoreFilters,
  };
}
