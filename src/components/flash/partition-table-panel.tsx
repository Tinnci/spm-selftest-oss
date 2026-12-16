import { useMemo, useState } from "react";
import { AlertTriangle, Layers, Search } from "lucide-react";
import type { FirmwarePartitionInfo } from "@/api/flash";
import { t } from "@/i18n";
import { formatBytes } from "@/selftest/flash-i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

const BOOT_PARTITION_RE = /^(boot|init_boot|vendor_boot|dtbo|vbmeta)(_[ab])?$/i;

export function PartitionTablePanel({
  partitions,
  selectedNames,
  onSelectedNamesChange,
  busy,
}: {
  partitions: FirmwarePartitionInfo[];
  selectedNames: string[];
  onSelectedNamesChange: (next: string[]) => void;
  busy: boolean;
}) {
  const [query, setQuery] = useState("");
  const selectablePartitions = useMemo(
    () => partitions.filter((item) => item.selectable),
    [partitions],
  );
  const isSelectable = selectablePartitions.length > 0;
  const selectedSet = useMemo(() => new Set(selectedNames), [selectedNames]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return partitions;
    return partitions.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.fileName.toLowerCase().includes(q) ||
        (item.region ?? "").toLowerCase().includes(q),
    );
  }, [partitions, query]);

  const defaultSelected = useMemo(() => {
    const enabled = selectablePartitions
      .filter((item) => item.defaultEnabled)
      .map((item) => item.name);
    return enabled.length > 0
      ? enabled
      : selectablePartitions.map((item) => item.name);
  }, [selectablePartitions]);

  const bootOnlySelected = useMemo(
    () =>
      selectablePartitions
        .filter((item) => BOOT_PARTITION_RE.test(item.name))
        .map((item) => item.name),
    [selectablePartitions],
  );

  const skipUserdataSelected = useMemo(
    () => defaultSelected.filter((name) => !/^userdata$/i.test(name)),
    [defaultSelected],
  );

  function togglePartition(name: string) {
    if (selectedSet.has(name)) {
      onSelectedNamesChange(selectedNames.filter((item) => item !== name));
    } else {
      onSelectedNamesChange([...selectedNames, name]);
    }
  }

  return (
    <div className="grid gap-2 rounded-md border p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <Layers aria-hidden="true" size={14} />
            {t("directFlash.partitions.title", { defaultValue: "Partitions" })}
          </span>
          {isSelectable ? (
            <Badge variant="secondary">
              {t("directFlash.partitions.selectedCount", {
                selected: selectedNames.length,
                total: selectablePartitions.length,
                defaultValue: "{{selected}} / {{total}} selected",
              })}
            </Badge>
          ) : (
            <Badge variant="outline">
              {t("directFlash.partitions.readOnlyBadge", {
                defaultValue: "Whole package",
              })}
            </Badge>
          )}
        </div>
        {partitions.length > 0 && (
          <div className="relative min-w-[160px] flex-1 sm:max-w-[220px]">
            <Search
              aria-hidden="true"
              size={12}
              className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              disabled={busy}
              aria-label={t("directFlash.partitions.filterPlaceholder", {
                defaultValue: "Filter partitions",
              })}
              placeholder={t("directFlash.partitions.filterPlaceholder", {
                defaultValue: "Filter partitions",
              })}
              className="h-7 pl-7 text-xs"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        )}
      </div>

      {!isSelectable && partitions.length > 0 && (
        <p className="rounded bg-muted/40 px-2.5 py-1.5 text-muted-foreground">
          {t("directFlash.partitions.readOnlyNote", {
            defaultValue:
              "UNISOC PAC packages flash as a complete image; individual partition selection is not supported.",
          })}
        </p>
      )}

      {isSelectable && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => onSelectedNamesChange(defaultSelected)}
          >
            {t("directFlash.partitions.presetDefault", {
              defaultValue: "All default",
            })}
          </Button>
          {bootOnlySelected.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => onSelectedNamesChange(bootOnlySelected)}
            >
              {t("directFlash.partitions.presetBootOnly", {
                defaultValue: "Boot only",
              })}
            </Button>
          )}
          {skipUserdataSelected.length < defaultSelected.length && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => onSelectedNamesChange(skipUserdataSelected)}
            >
              {t("directFlash.partitions.presetSkipUserdata", {
                defaultValue: "Skip userdata",
              })}
            </Button>
          )}
        </div>
      )}

      {isSelectable && selectedNames.length === 0 && (
        <div
          role="alert"
          className="flex items-center gap-1.5 rounded border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-destructive"
        >
          <AlertTriangle aria-hidden="true" size={13} className="shrink-0" />
          <span>
            {t("directFlash.partitions.noneSelectedWarning", {
              defaultValue:
                "Select at least one partition to flash in Expert mode.",
            })}
          </span>
        </div>
      )}

      {partitions.length === 0 ? (
        <p className="text-muted-foreground">
          {t("directFlash.partitions.empty", {
            defaultValue:
              "No partition table metadata reported for this firmware.",
          })}
        </p>
      ) : filtered.length === 0 ? (
        <p className="text-muted-foreground">
          {t("directFlash.partitions.noFilterMatches", {
            defaultValue: "No matching partitions.",
          })}
        </p>
      ) : (
        <div className="max-h-56 overflow-y-auto rounded-md border">
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 bg-muted/80 text-[11px] text-muted-foreground backdrop-blur-xs">
              <tr className="border-b">
                {isSelectable && (
                  <th
                    className="w-8 px-2 py-1.5 font-medium"
                    aria-label="Select"
                  />
                )}
                <th className="px-2 py-1.5 font-medium">
                  {t("directFlash.partitions.colName", {
                    defaultValue: "Partition",
                  })}
                </th>
                <th className="px-2 py-1.5 font-medium">
                  {t("directFlash.partitions.colFile", {
                    defaultValue: "File",
                  })}
                </th>
                <th className="px-2 py-1.5 text-right font-medium">
                  {t("directFlash.partitions.colSize", {
                    defaultValue: "Size",
                  })}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {filtered.map((item) => {
                const checked = selectedSet.has(item.name);
                return (
                  <tr
                    key={`${item.name}-${item.fileName}`}
                    className={checked ? "bg-primary/5" : "hover:bg-muted/30"}
                  >
                    {isSelectable && (
                      <td className="px-2 py-1.5">
                        <Checkbox
                          checked={checked}
                          disabled={busy || !item.selectable}
                          aria-label={item.name}
                          onCheckedChange={() => togglePartition(item.name)}
                        />
                      </td>
                    )}
                    <td className="px-2 py-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-medium">
                          {item.name}
                        </span>
                        {item.critical && (
                          <Badge
                            variant="destructive"
                            className="min-h-4 px-1 py-0 text-[10px] leading-tight"
                          >
                            {t("directFlash.partitions.critical", {
                              defaultValue: "Critical",
                            })}
                          </Badge>
                        )}
                        {item.region && (
                          <Badge
                            variant="outline"
                            className="min-h-4 px-1 py-0 text-[10px] leading-tight"
                          >
                            {item.region}
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td
                      className="max-w-[180px] wrap-anywhere px-2 py-1.5 font-mono text-muted-foreground"
                      title={item.fileName}
                    >
                      {item.fileName || "—"}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-muted-foreground">
                      {typeof item.sizeBytes === "number" && item.sizeBytes >= 0
                        ? formatBytes(item.sizeBytes)
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
