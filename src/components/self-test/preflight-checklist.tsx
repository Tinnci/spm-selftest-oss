import {
  AlertCircle,
  CheckCircle2,
  Circle,
  FileText,
  Minus,
  RefreshCw,
  XCircle,
} from "lucide-react";
import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import type {
  PreflightProgressEvent,
  PrescanDeliverable,
  ReleasePrescan,
} from "@/api/self_test";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { formatElapsedDuration } from "@/selftest/flash-i18n";

const EXPECTED_ROLES: {
  role: string;
  pattern: string;
  defaultRequirement: "required" | "by_platform";
}[] = [
  {
    role: "user_package",
    pattern: "user.zip / .pac",
    defaultRequirement: "required",
  },
  {
    role: "target_files",
    pattern: "target_files.zip",
    defaultRequirement: "required",
  },
  {
    role: "symbols",
    pattern: "symbols.zip",
    defaultRequirement: "required",
  },
  {
    role: "ota_package",
    pattern: "ota.zip",
    defaultRequirement: "by_platform",
  },
  {
    role: "vmlinux",
    pattern: "vmlinux",
    defaultRequirement: "by_platform",
  },
  {
    role: "vendor_boot_debug",
    pattern: "vendor_boot-debug.img",
    defaultRequirement: "by_platform",
  },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function PreflightChecklist({
  hasPath,
  prescan,
  prescanning,
  prescanError,
  onRetryPrescan,
  collecting,
  deliverableProgress,
  preflightPercent,
  elapsedSeconds,
  targets,
  targetFile,
  onSelectTarget,
  firstTargetRef,
}: {
  hasPath: boolean;
  prescan: ReleasePrescan | null;
  prescanning: boolean;
  prescanError: string;
  onRetryPrescan: () => void;
  collecting: boolean;
  deliverableProgress: Record<string, PreflightProgressEvent>;
  preflightPercent: {
    completed: number;
    total: number;
    percent: number;
  } | null;
  elapsedSeconds: number;
  targets: string[];
  targetFile: string;
  onSelectTarget: (name: string) => void;
  firstTargetRef: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();

  const byRole = new Map<string, PrescanDeliverable>();
  for (const item of prescan?.deliverables ?? []) {
    byRole.set(item.role, item);
  }

  const foundCount = prescan
    ? prescan.deliverables.filter((d) => d.candidates.length > 0).length
    : 0;
  const missingRequiredCount = prescan
    ? prescan.deliverables.filter(
        (d) => d.candidates.length === 0 && d.requirement === "required",
      ).length
    : 0;

  const isSingleZip = prescan?.source_kind === "target_files_zip";

  return (
    <div
      className="grid gap-2 rounded-lg border bg-background/80 p-3"
      aria-busy={prescanning || collecting || undefined}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">
          {collecting
            ? t("selftest.pf.checklist.validating")
            : t("selftest.pf.checklist.title")}
        </span>
        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground">
          {collecting ? (
            <span>
              {[
                preflightPercent
                  ? `${preflightPercent.completed} / ${preflightPercent.total}`
                  : null,
                preflightPercent ? `${preflightPercent.percent}%` : null,
                elapsedSeconds > 0
                  ? formatElapsedDuration(elapsedSeconds)
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : prescanning ? (
            <span className="inline-flex items-center gap-1.5 text-primary">
              <Spinner />
              {t("selftest.pf.checklist.scanning")}
            </span>
          ) : prescanError ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onRetryPrescan}
            >
              <RefreshCw size={12} aria-hidden="true" />
              {t("selftest.pf.checklist.retry")}
            </Button>
          ) : prescan ? (
            <span>
              {isSingleZip
                ? t("selftest.pf.checklist.singleZip")
                : missingRequiredCount > 0
                  ? t("selftest.pf.checklist.summaryMissing", {
                      found: foundCount,
                      missing: missingRequiredCount,
                    })
                  : t("selftest.pf.checklist.summaryFound", {
                      found: foundCount,
                    })}
            </span>
          ) : (
            <span>{t("selftest.pf.checklist.awaitingPath")}</span>
          )}
        </div>
      </div>

      {collecting && (
        <Progress
          value={preflightPercent?.percent ?? null}
          size="md"
          tone={
            preflightPercent && preflightPercent.percent >= 100
              ? "success"
              : "default"
          }
          noBackwardTransition
        />
      )}

      {prescanError && !collecting && (
        <p role="alert" className="cal-region-error">
          {prescanError}
        </p>
      )}

      <ul className="grid gap-1">
        {EXPECTED_ROLES.map(({ role, pattern, defaultRequirement }) => {
          const item = byRole.get(role);
          const candidates = item?.candidates ?? [];
          const requirement = item?.requirement ?? defaultRequirement;
          const live = collecting ? deliverableProgress[role] : undefined;
          const isTargetRole = role === "target_files";
          const multiTargetList =
            isTargetRole && (candidates.length > 1 || targets.length > 1)
              ? candidates.length > 1
                ? candidates
                : targets.map((name) => ({ file_name: name, size_bytes: 0 }))
              : null;

          const primaryCandidate =
            isTargetRole && targetFile
              ? (candidates.find((c) => c.file_name === targetFile) ??
                candidates[0])
              : candidates[0];

          const roleLabel = t(`selftest.pf.role.${role}`, {
            defaultValue: role,
          });

          const renderIcon = () => {
            if (collecting) {
              if (!live) {
                return (
                  <Circle
                    size={13}
                    className="shrink-0 text-muted-foreground/50"
                    aria-hidden="true"
                  />
                );
              }
              if (live.status === "checking") {
                return <Spinner />;
              }
              if (live.status === "ok") {
                return (
                  <CheckCircle2
                    size={14}
                    className="shrink-0 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                );
              }
              if (live.status === "corrupt") {
                return (
                  <XCircle
                    size={14}
                    className="shrink-0 text-destructive"
                    aria-hidden="true"
                  />
                );
              }
              if (live.status === "missing") {
                return (
                  <AlertCircle
                    size={14}
                    className="shrink-0 text-destructive"
                    aria-hidden="true"
                  />
                );
              }
              return (
                <Minus
                  size={13}
                  className="shrink-0 text-muted-foreground/60"
                  aria-hidden="true"
                />
              );
            }

            if (!hasPath || prescanning || !prescan) {
              return (
                <Circle
                  size={13}
                  className="shrink-0 text-muted-foreground/50"
                  aria-hidden="true"
                />
              );
            }

            if (multiTargetList) {
              return (
                <AlertCircle
                  size={14}
                  className="shrink-0 text-amber-600 dark:text-amber-400"
                  aria-hidden="true"
                />
              );
            }

            if (candidates.length > 0) {
              return (
                <FileText
                  size={14}
                  className="shrink-0 text-sky-600 dark:text-sky-400"
                  aria-hidden="true"
                />
              );
            }

            if (requirement === "required") {
              return (
                <AlertCircle
                  size={14}
                  className="shrink-0 text-destructive"
                  aria-hidden="true"
                />
              );
            }

            if (requirement === "by_platform") {
              return (
                <Circle
                  size={13}
                  className="shrink-0 text-muted-foreground/60"
                  aria-hidden="true"
                />
              );
            }

            return (
              <Minus
                size={13}
                className="shrink-0 text-muted-foreground/60"
                aria-hidden="true"
              />
            );
          };

          const renderMiddle = () => {
            if (prescanning && !collecting) {
              return (
                <span className="h-3.5 w-36 animate-pulse rounded bg-muted" />
              );
            }
            if (collecting) {
              const displayName =
                live?.fileName || primaryCandidate?.file_name || "";
              if (displayName) {
                return (
                  <span
                    className="min-w-0 truncate font-mono text-[11px] text-foreground"
                    title={displayName}
                  >
                    {displayName}
                  </span>
                );
              }
              return (
                <span className="text-[11px] text-muted-foreground">
                  {live?.status === "missing"
                    ? t("selftest.pf.checklist.notFound")
                    : "—"}
                </span>
              );
            }
            if (!hasPath || !prescan) {
              return (
                <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground/80">
                  {pattern}
                </span>
              );
            }
            if (multiTargetList) {
              return (
                <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                  {t("selftest.pf.checklist.multipleCandidates", {
                    count: multiTargetList.length,
                  })}
                </span>
              );
            }
            if (primaryCandidate) {
              return (
                <span
                  className="min-w-0 truncate font-mono text-[11px] text-foreground"
                  title={primaryCandidate.file_name}
                >
                  {primaryCandidate.file_name}
                </span>
              );
            }
            if (role === "vendor_boot_debug" && prescan.has_vendor_boot) {
              return (
                <span className="text-[11px] text-muted-foreground">
                  {t("selftest.pf.checklist.vendorBootOnly")}
                </span>
              );
            }
            return (
              <span className="text-[11px] text-muted-foreground">
                {requirement === "optional"
                  ? "—"
                  : t("selftest.pf.checklist.notFound")}
              </span>
            );
          };

          const renderRight = () => {
            if (prescanning && !collecting) {
              return (
                <span className="ml-auto h-3.5 w-12 shrink-0 animate-pulse rounded bg-muted" />
              );
            }
            if (collecting) {
              if (!live) {
                return (
                  <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                    {t("selftest.pf.checklist.waiting")}
                  </span>
                );
              }
              if (live.status === "checking") {
                return (
                  <span className="ml-auto shrink-0 text-[11px] font-medium text-sky-600 dark:text-sky-400">
                    {t("selftest.pf.checklist.checking")}
                  </span>
                );
              }
              if (live.status === "ok") {
                return (
                  <span className="ml-auto shrink-0 text-[11px] text-emerald-700 dark:text-emerald-400">
                    {isTargetRole
                      ? t("selftest.pf.checklist.parsed")
                      : t("selftest.pf.checklist.readable")}
                  </span>
                );
              }
              if (live.status === "corrupt") {
                return (
                  <span className="ml-auto shrink-0 text-[11px] font-medium text-destructive">
                    {t("selftest.pf.checklist.corrupt")}
                  </span>
                );
              }
              if (live.status === "missing") {
                return (
                  <span className="ml-auto shrink-0 text-[11px] font-medium text-destructive">
                    {t("selftest.pf.checklist.missing")}
                  </span>
                );
              }
              return (
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                  {t("selftest.pf.checklist.optional")}
                </span>
              );
            }

            if (!hasPath || !prescan) {
              return (
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground/80">
                  {requirement === "required"
                    ? t("selftest.pf.checklist.required")
                    : t("selftest.pf.checklist.byPlatform")}
                </span>
              );
            }

            if (multiTargetList) {
              return (
                <span className="ml-auto shrink-0 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                  {t("selftest.pf.checklist.selectRequired")}
                </span>
              );
            }

            if (primaryCandidate) {
              return (
                <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {formatBytes(primaryCandidate.size_bytes)}
                </span>
              );
            }

            if (requirement === "required") {
              return (
                <span className="ml-auto shrink-0 text-[11px] font-medium text-destructive">
                  {t("selftest.pf.checklist.required")}
                </span>
              );
            }
            if (requirement === "by_platform") {
              return (
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                  {t("selftest.pf.checklist.byPlatform")}
                </span>
              );
            }
            return (
              <span className="ml-auto shrink-0 text-[11px] text-muted-foreground/70">
                {t("selftest.pf.checklist.optional")}
              </span>
            );
          };

          const rowTone =
            !hasPath || (!prescan && !collecting)
              ? "text-muted-foreground"
              : collecting && live?.status === "checking"
                ? "bg-sky-500/8 text-foreground"
                : "text-foreground";

          return (
            <li key={role} className="grid gap-1">
              <div
                className={`flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-xs ${rowTone}`}
              >
                {renderIcon()}
                <span className="w-24 shrink-0 font-medium">{roleLabel}</span>
                <div className="flex min-w-0 flex-1 items-center">
                  {renderMiddle()}
                </div>
                {renderRight()}
              </div>
              {!collecting && multiTargetList && (
                <RadioGroup
                  name="preflight-target"
                  value={targetFile}
                  onValueChange={(value) => {
                    if (typeof value === "string") onSelectTarget(value);
                  }}
                  aria-label={t("selftest.pf.chooseTarget", {
                    total: multiTargetList.length,
                  })}
                  className="ml-6 max-h-40 overflow-y-auto rounded-md border bg-muted/20 p-1.5"
                >
                  {multiTargetList.map((cand, idx) => (
                    <label
                      key={cand.file_name}
                      className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 font-mono text-[11px] hover:bg-background has-[[data-checked]]:bg-primary/10 has-[[data-checked]]:text-foreground focus-within:ring-2 focus-within:ring-ring"
                    >
                      <RadioGroupItem
                        ref={idx === 0 ? firstTargetRef : undefined}
                        value={cand.file_name}
                      />
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        {cand.file_name}
                      </span>
                      {cand.size_bytes > 0 && (
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {formatBytes(cand.size_bytes)}
                        </span>
                      )}
                    </label>
                  ))}
                </RadioGroup>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
