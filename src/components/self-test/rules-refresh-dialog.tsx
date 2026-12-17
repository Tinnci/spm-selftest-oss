import { ArrowRight, CheckCircle2, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  CheckStatus,
  PreviewOutdatedResult,
  SelfTestSummary,
} from "@/api/self_test";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { formatRecordPrimaryLabel } from "@/selftest/record-identity";

function statusLabel(
  status: CheckStatus,
  errors: number,
  warnings: number,
  t: (key: string) => string,
): string {
  const base =
    status === "error"
      ? t("selftest.checkStatusError")
      : status === "warn"
        ? t("selftest.checkStatusWarn")
        : status === "pass"
          ? t("selftest.checkStatusPass")
          : t("selftest.checkStatusUnknown");
  const count = status === "error" ? errors : status === "warn" ? warnings : 0;
  return count > 0 ? `${base} ${count}` : base;
}

function statusClass(status: CheckStatus): string {
  if (status === "error") return "selftest-tone-error";
  if (status === "warn") return "selftest-tone-warn";
  if (status === "pass") return "selftest-tone-pass";
  return "";
}

export function RulesRefreshDialog({
  open,
  loading,
  applying,
  preview,
  records,
  onClose,
  onConfirm,
}: {
  open: boolean;
  loading: boolean;
  applying: boolean;
  preview: PreviewOutdatedResult | null;
  records: SelfTestSummary[];
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const byId = new Map(records.map((item) => [item.id, item]));
  const items = preview?.items ?? [];
  const changedCount = items.filter((item) => item.changed).length;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && !applying && onClose()}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("selftest.rules.previewTitle")}</DialogTitle>
          <DialogDescription>
            {preview
              ? t("selftest.rules.previewSummary", {
                  total: items.length,
                  changed: changedCount,
                  version: preview.current_rules_version,
                })
              : t("selftest.rules.previewLoading")}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
            <Spinner aria-hidden="true" />
            <span>{t("selftest.rules.previewLoading")}</span>
          </div>
        ) : items.length === 0 ? (
          <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{t("selftest.rules.previewEmpty")}</span>
          </div>
        ) : (
          <div className="grid max-h-72 gap-1.5 overflow-y-auto pr-1">
            {items.map((item) => {
              const summary = byId.get(item.id);
              const label = summary
                ? formatRecordPrimaryLabel(summary)
                : item.name || item.build || item.id;
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                >
                  <span
                    className="min-w-0 truncate font-medium"
                    title={item.build}
                  >
                    {label}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {item.changed ? (
                      <>
                        <Badge
                          variant="outline"
                          className={statusClass(item.old_status)}
                        >
                          {statusLabel(
                            item.old_status,
                            item.old_errors,
                            item.old_warnings,
                            t,
                          )}
                        </Badge>
                        <ArrowRight
                          size={12}
                          className="text-muted-foreground"
                          aria-hidden="true"
                        />
                        <Badge
                          variant="outline"
                          className={statusClass(item.new_status)}
                        >
                          {statusLabel(
                            item.new_status,
                            item.new_errors,
                            item.new_warnings,
                            t,
                          )}
                        </Badge>
                      </>
                    ) : (
                      <span className="text-muted-foreground">
                        {t("selftest.rules.unchanged", {
                          status: statusLabel(
                            item.new_status,
                            item.new_errors,
                            item.new_warnings,
                            t,
                          ),
                        })}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {preview && preview.skipped_frozen > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("selftest.rules.skippedFrozen", {
              count: preview.skipped_frozen,
            })}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={applying}
            onClick={onClose}
          >
            {t("controls.cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={loading || applying || items.length === 0}
            onClick={onConfirm}
          >
            <RefreshCw aria-hidden="true" size={14} />
            {applying
              ? t("selftest.rules.applying")
              : t("selftest.rules.confirmApply", { count: items.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
