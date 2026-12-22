import { deviceIdentity } from "@/selftest/model-identity";
import { Fragment, type ReactNode, type RefObject } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  FileSpreadsheet,
  History,
  Lock,
  MoreHorizontal,
  Pencil,
  ShieldCheck,
  Trash2,
  Unlock,
  XCircle,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  ExportEncoding,
  ReviewPlan,
  SelfTestExportFormat,
  SelfTestRecord,
  SelfTestSummary,
  SelfTestVerdict,
} from "@/api/self_test";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatIsoTimestamp } from "@/selftest/date";
import {
  formatRecordPrimaryLabel,
  isSameModelRecord,
  parseRecordIdentity,
} from "@/selftest/record-identity";

function baselineName(
  record: SelfTestSummary,
  options?: { omitModel?: boolean },
) {
  return formatRecordPrimaryLabel(record, options);
}

function BaselineName({ name }: { name: string }) {
  return (
    <strong className="selftest-baseline-name">
      {name.split("_").map((part, index) => (
        <Fragment key={index}>
          {index > 0 && (
            <>
              _<wbr />
            </>
          )}
          {part}
        </Fragment>
      ))}
    </strong>
  );
}

export function RecordDetailHeader({
  detail,
  detailPlan,
  baselineSummary,
  baselineRef,
  baselineHighlighted = false,
  capturedId,
  hasErrors,
  exportedPath,
  recordTitleRef,
  onStartRename,
  onCopy,
  onQuickVerdict,
  onOpenReview,
  onFocusIssues,
  onCopyMarkdown,
  onExport,
  onRequestDelete,
  lockedBaseline = false,
  referencedCount = 0,
  isHistoricalMode = false,
  showHistoricalSuggestion = false,
  switchingEvalMode = false,
  onSetEvaluationMode,
  onToggleBaselineLock,
  baselineCandidates = [],
  updatingBaseline = false,
  onSelectComplianceBaseline,
  extraActions,
}: {
  detail: SelfTestRecord;
  detailPlan: ReviewPlan | null;
  baselineSummary: SelfTestSummary | null;
  baselineRef?: RefObject<HTMLButtonElement | null>;
  baselineHighlighted?: boolean;
  capturedId: string | null;
  hasErrors: boolean;
  exportedPath: string;
  recordTitleRef: RefObject<HTMLHeadingElement | null>;
  onStartRename: () => void;
  onCopy: (text: string) => void;
  onQuickVerdict: (verdict: SelfTestVerdict) => void;
  onOpenReview: () => void;
  onFocusIssues: () => void;
  onCopyMarkdown: () => void;
  onExport: (
    id: string,
    format: SelfTestExportFormat,
    encoding?: ExportEncoding,
  ) => void;
  onRequestDelete: (id: string, label: string) => void;
  lockedBaseline?: boolean;
  referencedCount?: number;
  isHistoricalMode?: boolean;
  showHistoricalSuggestion?: boolean;
  switchingEvalMode?: boolean;
  onSetEvaluationMode?: (mode: "current" | "build_date") => void;
  onToggleBaselineLock?: () => void;
  baselineCandidates?: SelfTestSummary[];
  updatingBaseline?: boolean;
  onSelectComplianceBaseline?: (
    baselineId: string | null,
    label: string,
  ) => void;
  extraActions?: ReactNode;
}) {
  const { t } = useTranslation();
  const detailModelRef = deviceIdentity(detail);
  const baselineIdentity = baselineSummary
    ? parseRecordIdentity(baselineSummary)
    : null;
  const baselineSameModel = baselineSummary
    ? isSameModelRecord(baselineSummary, detailModelRef)
    : false;
  const baselineTriggerLabel = baselineSummary
    ? baselineName(baselineSummary, { omitModel: baselineSameModel })
    : "";
  const baselineControl = onSelectComplianceBaseline ? (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="plain"
            size="plain"
            ref={baselineRef}
            type="button"
            disabled={lockedBaseline || updatingBaseline}
            className={`selftest-baseline-trigger${baselineSummary ? "" : " is-empty"}${baselineHighlighted ? " is-jump-highlight is-warn" : ""}`}
            aria-label={[
              t("selftest.baseline.selectAria"),
              baselineSummary
                ? baselineName(baselineSummary)
                : t("selftest.noBaseline"),
            ].join(" · ")}
            title={
              lockedBaseline
                ? t("selftest.baseline.readOnlyHint")
                : baselineIdentity?.tooltip
            }
          >
            {baselineSummary && baselineIdentity ? (
              <>
                <span className="selftest-baseline-label">
                  {t("selftest.baseline.label")}
                </span>
                <span className="selftest-baseline-main">
                  {baselineIdentity.testType ? (
                    <span className="selftest-baseline-type">
                      {baselineIdentity.testType}
                    </span>
                  ) : null}
                  <BaselineName name={baselineTriggerLabel} />
                </span>
                <time
                  dateTime={
                    baselineIdentity.patch || baselineSummary.collected_at
                  }
                >
                  {baselineIdentity.patch || baselineIdentity.collectedDate}
                </time>
              </>
            ) : (
              t("selftest.noBaseline")
            )}
            <ChevronDown size={14} aria-hidden="true" />
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="selftest-baseline-menu">
        <DropdownMenuItem
          onClick={() =>
            onSelectComplianceBaseline(
              "__auto__",
              t("selftest.baseline.autoOption"),
            )
          }
        >
          {t("selftest.baseline.autoOption")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() =>
            onSelectComplianceBaseline(null, t("selftest.noBaseline"))
          }
        >
          {!baselineSummary ? <Check size={13} aria-hidden="true" /> : null}
          {t("selftest.noBaseline")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {baselineCandidates.length === 0 ? (
          <DropdownMenuItem disabled>
            {t("selftest.baseline.noCandidates")}
          </DropdownMenuItem>
        ) : (
          baselineCandidates.map((candidate) => {
            const candidateIdentity = parseRecordIdentity(candidate);
            const candidateSameModel = isSameModelRecord(
              candidate,
              detailModelRef,
            );
            const candidateLabel = baselineName(candidate, {
              omitModel: candidateSameModel,
            });
            const metadata = [
              candidateIdentity.testType,
              candidateIdentity.isCustomName
                ? candidateIdentity.versionLabel
                : null,
              !candidateSameModel && candidateIdentity.isCustomName
                ? candidateIdentity.modelLabel
                : null,
              candidateIdentity.patch,
              candidate.android ? `Android ${candidate.android}` : null,
              candidateIdentity.nonUserBuildType,
              formatIsoTimestamp(candidate.collected_at, false),
            ].filter(
              (value, index, fields): value is string =>
                Boolean(value) && fields.indexOf(value) === index,
            );
            const isCurrent = candidate.id === baselineSummary?.id;
            return (
              <DropdownMenuItem
                key={candidate.id}
                title={candidateIdentity.tooltip}
                onClick={() =>
                  onSelectComplianceBaseline(
                    candidate.id,
                    baselineName(candidate),
                  )
                }
              >
                <span className="selftest-baseline-option">
                  <BaselineName name={candidateLabel} />
                  <span className="selftest-baseline-meta">
                    {metadata.join(" · ")}
                  </span>
                </span>
                <span className="selftest-baseline-icons" aria-hidden="true">
                  {candidate.locked_baseline ? <Lock size={12} /> : null}
                  {isCurrent ? <Check size={13} /> : null}
                </span>
              </DropdownMenuItem>
            );
          })
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : baselineSummary ? (
    <span className="quiet" title={baselineIdentity?.tooltip}>
      {t("selftest.autoBaseline", {
        name: baselineTriggerLabel,
      })}
    </span>
  ) : null;

  return (
    <>
      <header className="selftest-detail-header">
        <div>
          <h2
            ref={recordTitleRef}
            className="selftest-detail-title"
            tabIndex={-1}
            title={
              lockedBaseline
                ? t("selftest.baseline.readOnlyHint")
                : t("selftest.doubleClickRename")
            }
            onDoubleClick={lockedBaseline ? undefined : onStartRename}
          >
            {detail.name || `${detail.fields.model} · ${detail.fields.build}`}
          </h2>
          <p className="quiet">
            {detail.test_type ? `${detail.test_type} · ` : ""}
            {detail.fields.model} ·{" "}
            <Button
              variant="plain"
              size="plain"
              type="button"
              className="selftest-meta-chip"
              title={t("selftest.ctxCopyValue")}
              onClick={() => onCopy(detail.fields.build)}
            >
              {detail.fields.build}
            </Button>{" "}
            ·{" "}
            <Button
              variant="plain"
              size="plain"
              type="button"
              className="selftest-meta-chip max-w-64 truncate align-bottom"
              title={
                detail.preflight?.source_path ?? t("selftest.ctxCopyValue")
              }
              onClick={() =>
                onCopy(detail.preflight?.source_path ?? detail.serial)
              }
            >
              {detail.preflight?.source_path ?? detail.serial}
            </Button>{" "}
            ·{" "}
            <time className="whitespace-nowrap" dateTime={detail.collected_at}>
              {formatIsoTimestamp(detail.collected_at)}
            </time>
          </p>
          <div className="selftest-detail-checks">
            {detail.preflight && (
              <Badge variant="outline">
                {t("selftest.pf.mode")} ·{" "}
                {detail.preflight.platform_hint === "unknown"
                  ? t("selftest.pf.unknown")
                  : detail.preflight.platform_hint.toUpperCase()}
              </Badge>
            )}
            {capturedId === detail.id ? (
              <span className="selftest-captured-status" role="status">
                <CheckCircle2 size={14} aria-hidden="true" />
                {t("selftest.captureSaved")}
              </span>
            ) : null}

            {lockedBaseline ? (
              <Badge
                variant="outline"
                className="selftest-badge-locked-baseline"
              >
                <Lock size={11} aria-hidden="true" />
                <ShieldCheck size={12} aria-hidden="true" />
                {t("selftest.baseline.lockedBadge")}
              </Badge>
            ) : null}

            {isHistoricalMode ? (
              <span className="selftest-historical-inline">
                <Badge variant="outline" className="selftest-tone-warn">
                  <History size={11} aria-hidden="true" />
                  {t("selftest.historical.badge")}
                </Badge>
                {onSetEvaluationMode ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={switchingEvalMode || lockedBaseline}
                    onClick={() => onSetEvaluationMode("current")}
                  >
                    {t("selftest.historical.switchCurrent")}
                  </Button>
                ) : null}
              </span>
            ) : null}

            {detail.fields.soc_vendor &&
            detail.fields.soc_vendor !== "Unknown" &&
            detail.fields.soc_vendor !== "(not set)" ? (
              <Badge variant="secondary">
                {detail.fields.soc_vendor}
                {detail.fields.soc_model &&
                detail.fields.soc_model !== "(not set)"
                  ? ` · ${detail.fields.soc_model}`
                  : ""}
              </Badge>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="plain"
                    size="plain"
                    type="button"
                    disabled={lockedBaseline}
                    className={`selftest-verdict-pill is-${detail.verdict}`}
                    aria-label={`${t("selftest.verdictLabel")}: ${t(`selftest.verdict.${detail.verdict}`)}`}
                  >
                    <span>{t(`selftest.verdict.${detail.verdict}`)}</span>
                    <ChevronDown size={11} aria-hidden="true" />
                  </Button>
                }
              />
              <DropdownMenuContent align="start">
                <DropdownMenuItem onClick={() => onQuickVerdict("pass")}>
                  <CheckCircle2 aria-hidden="true" />
                  {t("selftest.verdict.pass")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onQuickVerdict("fail")}>
                  <XCircle aria-hidden="true" />
                  {t("selftest.verdict.fail")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onQuickVerdict("pending")}>
                  {t("selftest.verdict.pending")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {!baselineSummary && baselineControl}
          </div>
        </div>
        <div className="settings-actions">
          <Button
            variant={detailPlan?.ready ? "outline" : "secondary"}
            size="sm"
            onClick={onOpenReview}
          >
            <ShieldCheck aria-hidden="true" />
            {t("selftest.review.open")}
            {detailPlan
              ? ` ${detailPlan.counts.confirmed + detailPlan.counts.waived}/${detailPlan.counts.required}`
              : null}
          </Button>
          {hasErrors ? (
            <Button
              variant="outline"
              size="sm"
              className="selftest-tone-error"
              onClick={onFocusIssues}
            >
              <AlertTriangle aria-hidden="true" />
              {t("selftest.reviewIssues")}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={onCopyMarkdown}>
            <Copy aria-hidden="true" />
            {t("selftest.copyMarkdown")}
          </Button>
          {extraActions}
          <span className="selftest-toolbar-sep" aria-hidden="true" />
          <div className="selftest-split-btn">
            <Button
              variant={detailPlan && !detailPlan.ready ? "outline" : "default"}
              size="sm"
              className="selftest-export-primary"
              title={`${t("selftest.exportXlsx")} (Ctrl+E)`}
              onClick={() => onExport(detail.id, "xlsx")}
            >
              <FileSpreadsheet aria-hidden="true" />
              {t("selftest.exportExcelShort")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant={
                      detailPlan && !detailPlan.ready ? "outline" : "default"
                    }
                    size="icon-sm"
                    className="selftest-export-caret"
                    aria-label={t("selftest.exportMore")}
                    title={t("selftest.exportMore")}
                  >
                    <ChevronDown aria-hidden="true" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={() => onExport(detail.id, "markdown")}
                >
                  {t("selftest.exportMd")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onExport(detail.id, "json")}>
                  {t("selftest.exportJson")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onExport(detail.id, "csv")}>
                  {t("selftest.exportCsv")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {(
                  [
                    ["bom", "selftest.encodingBom"],
                    ["utf8", "selftest.encodingUtf8"],
                    ["gbk", "selftest.encodingGbk"],
                  ] as const
                ).map(([encoding, label]) => (
                  <DropdownMenuItem
                    key={encoding}
                    onClick={() => onExport(detail.id, "txt4", encoding)}
                  >
                    {t("selftest.exportTxt4")} · {t(label)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("selftest.moreActions")}
                  title={t("selftest.moreActions")}
                >
                  <MoreHorizontal aria-hidden="true" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={lockedBaseline}
                onClick={onStartRename}
              >
                <Pencil aria-hidden="true" />
                {t("selftest.rename")}
              </DropdownMenuItem>
              {onToggleBaselineLock ? (
                <DropdownMenuItem onClick={onToggleBaselineLock}>
                  {lockedBaseline ? (
                    <Unlock aria-hidden="true" />
                  ) : (
                    <Lock aria-hidden="true" />
                  )}
                  {t(
                    lockedBaseline
                      ? "selftest.baseline.unlockAction"
                      : "selftest.baseline.lockAction",
                  )}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant={
                  !lockedBaseline && referencedCount > 0
                    ? "default"
                    : "destructive"
                }
                disabled={lockedBaseline}
                className={
                  !lockedBaseline && referencedCount > 0
                    ? "text-[var(--warning-strong)] focus:bg-[var(--warning-surface)] focus:text-[var(--warning-strong)] *:[svg]:text-[var(--warning-strong)]"
                    : undefined
                }
                data-baseline-referenced={
                  !lockedBaseline && referencedCount > 0 ? "true" : undefined
                }
                onClick={() =>
                  onRequestDelete(
                    detail.id,
                    `${detail.model_code || detail.fields.model} · ${detail.fields.build}`,
                  )
                }
              >
                <Trash2 aria-hidden="true" />
                <span>{t("selftest.delete")}</span>
                {!lockedBaseline && referencedCount > 0 ? (
                  <span className="ml-auto pl-3 text-[11px] tabular-nums opacity-85">
                    {t("selftest.baseline.deleteBlockedHint", {
                      count: referencedCount,
                    })}
                  </span>
                ) : null}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      {baselineSummary && baselineControl}

      {showHistoricalSuggestion && onSetEvaluationMode ? (
        <div className="selftest-historical-banner" role="status">
          <span className="selftest-historical-banner-copy">
            <History size={14} aria-hidden="true" />
            {t("selftest.historical.suggest")}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={switchingEvalMode || lockedBaseline}
            onClick={() => onSetEvaluationMode("build_date")}
          >
            {t("selftest.historical.useBuildDate")}
          </Button>
        </div>
      ) : null}

      {exportedPath ? (
        <p className="quiet break-all" role="status" title={exportedPath}>
          {t("selftest.exported", { path: exportedPath })}
        </p>
      ) : null}
    </>
  );
}
