import { useDeferredValue, useMemo } from "react";
import type {
  SelfTestDiff,
  SelfTestRecord,
  SelfTestSummary,
} from "@/api/self_test";
import { t } from "@/i18n";

function filterStringList(items: string[] | undefined, term: string): string[] {
  const list = items ?? [];
  return term ? list.filter((item) => item.toLowerCase().includes(term)) : list;
}

export function useSelfTestDiffFilters({
  records,
  detail,
  diff,
  listFilter,
  diffFilter,
}: {
  records: SelfTestSummary[];
  detail: SelfTestRecord | null;
  diff: SelfTestDiff | null;
  listFilter: string;
  diffFilter: string;
}) {
  const deferredListFilter = useDeferredValue(listFilter);
  const listTerm = deferredListFilter.trim().toLowerCase();

  const filteredPackages = useMemo(
    () => (detail ? filterStringList(detail.packages, listTerm) : []),
    [detail, listTerm],
  );

  const filteredFeatures = useMemo(
    () => (detail ? filterStringList(detail.features, listTerm) : []),
    [detail, listTerm],
  );

  const compareCandidates = useMemo(() => {
    const model = detail?.model_code || detail?.fields.model || "";
    return records
      .filter((record) => record.id !== detail?.id)
      .sort((left, right) => {
        const leftSame = (left.model_code || left.model) === model ? 0 : 1;
        const rightSame = (right.model_code || right.model) === model ? 0 : 1;
        if (leftSame !== rightSame) return leftSame - rightSame;
        return right.collected_at.localeCompare(left.collected_at);
      });
  }, [records, detail]);

  const diffCounts = diff
    ? {
        fields:
          diff.field_changes.length +
          (diff.launcher_overlay_diffs?.length ?? 0),
        cdd: diff.cdd_prop_diffs?.length ?? 0,
        packages: diff.packages_added.length + diff.packages_removed.length,
        features: diff.features_added.length + diff.features_removed.length,
        drm: diff.drm_facts_added.length + diff.drm_facts_removed.length,
      }
    : { fields: 0, cdd: 0, packages: 0, features: 0, drm: 0 };
  const diffTotal =
    diffCounts.fields +
    diffCounts.cdd +
    diffCounts.packages +
    diffCounts.features +
    diffCounts.drm;

  const diffTerm = diffFilter.trim().toLowerCase();
  const shownFieldChanges = useMemo(
    () =>
      !diff
        ? []
        : !diffTerm
          ? diff.field_changes
          : diff.field_changes.filter((c) =>
              `${t(`selftest.field.${c.key}`, { defaultValue: c.key })} ${c.key} ${c.left} ${c.right}`
                .toLowerCase()
                .includes(diffTerm),
            ),
    [diff, diffTerm],
  );
  const shownDrmAdded = useMemo(
    () => filterStringList(diff?.drm_facts_added, diffTerm),
    [diff, diffTerm],
  );
  const shownDrmRemoved = useMemo(
    () => filterStringList(diff?.drm_facts_removed, diffTerm),
    [diff, diffTerm],
  );
  const shownPkgsAdded = useMemo(
    () => filterStringList(diff?.packages_added, diffTerm),
    [diff, diffTerm],
  );
  const shownPkgsRemoved = useMemo(
    () => filterStringList(diff?.packages_removed, diffTerm),
    [diff, diffTerm],
  );
  const shownFeatsAdded = useMemo(
    () => filterStringList(diff?.features_added, diffTerm),
    [diff, diffTerm],
  );
  const shownFeatsRemoved = useMemo(
    () => filterStringList(diff?.features_removed, diffTerm),
    [diff, diffTerm],
  );
  const shownPkgsSame = useMemo(
    () => filterStringList(diff?.packages_same, diffTerm),
    [diff, diffTerm],
  );
  const shownFeatsSame = useMemo(
    () => filterStringList(diff?.features_same, diffTerm),
    [diff, diffTerm],
  );

  return {
    filteredPackages,
    filteredFeatures,
    compareCandidates,
    diffCounts,
    diffTotal,
    shownFieldChanges,
    shownDrmAdded,
    shownDrmRemoved,
    shownPkgsAdded,
    shownPkgsRemoved,
    shownFeatsAdded,
    shownFeatsRemoved,
    shownPkgsSame,
    shownFeatsSame,
  };
}
