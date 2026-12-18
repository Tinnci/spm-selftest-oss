import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronUp,
  History,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CheckLevel, MadaLockScope, SelfTestCheck } from "@/api/self_test";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { checkText } from "@/selftest/checks";

type CheckGroups = Record<CheckLevel, SelfTestCheck[]>;
type View = "auto" | CheckLevel;

const levels = ["error", "warn", "pass"] as const;
const checkIcons = {
  error: XCircle,
  warn: AlertTriangle,
  pass: CheckCircle2,
};
const CDD_CHECK_CODES = new Set([
  "smr_api_level_prop_changed",
  "smr_cdd_prop_changed",
  "smr_kernel_kmi_changed",
  "smr_kernel_regression",
  "smr_kernel_kmi_compatible",
  "smr_features_changed",
  "smr_packages_changed",
  "smr_cdd_frozen_ok",
  "baseos_format_invalid",
  "vendor_baseos_format_invalid",
  "crypto_not_encrypted",
  "verity_not_enforcing",
  "selinux_not_enforcing",
  "preview_sdk_nonzero",
  "lcd_density_changed",
  "kernel_eol_expired",
  "kernel_eol_expiring",
  "kernel_eol_valid",
  "kernel_eol_branch_ref",
  "mainline_regression",
  "mainline_behind_gms_version",
  "mainline_aligned",
  "mainline_missing",
]);

const PATCH_MADA_CHECK_CODES = new Set([
  "patch_expired",
  "patch_mada_grace",
  "patch_expiring",
  "patch_valid",
]);

export type ChecksPanelHandle = {
  focusIssues: (scroll?: ScrollIntoViewOptions) => void;
};

export function ChecksPanel({
  ref,
  recordId,
  groups,
  loading,
  checking,
  recheckDisabled,
  onRecheck,
  getAction,
  evaluationMode,
  switchingEvalMode = false,
  lockedBaseline = false,
  onSetEvaluationMode,
  rulesOutdated = false,
  recordRulesVersion = 0,
  currentRulesVersion,
  previewingRules = false,
  loadingPreview = false,
  onTogglePreviewRules,
  madaLockScope,
  updatingMadaScope = false,
  hasGms = true,
  onSetMadaLockScope,
}: {
  ref: Ref<ChecksPanelHandle>;
  recordId: string | undefined;
  groups: CheckGroups;
  loading: boolean;
  checking: boolean;
  recheckDisabled: boolean;
  onRecheck: () => void;
  getAction: (
    check: SelfTestCheck,
  ) => { label: string; run: () => void } | undefined;
  evaluationMode?: string;
  switchingEvalMode?: boolean;
  lockedBaseline?: boolean;
  onSetEvaluationMode?: (mode: "current" | "build_date") => void;
  rulesOutdated?: boolean;
  recordRulesVersion?: number;
  currentRulesVersion?: number;
  previewingRules?: boolean;
  loadingPreview?: boolean;
  onTogglePreviewRules?: () => void;
  madaLockScope?: MadaLockScope;
  updatingMadaScope?: boolean;
  hasGms?: boolean;
  onSetMadaLockScope?: (scope: "applicable" | "not_applicable") => void;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const { t } = useTranslation();
  const { error, warn, pass } = groups;
  const hasIssues = error.length + warn.length > 0;
  const hasResults = hasIssues || pass.length > 0;
  const scope = `${recordId ?? ""}:${error.length}:${warn.length}:${pass.length}`;
  const [selection, setSelection] = useState<{
    scope: string;
    view: View;
    collapsed: boolean;
  }>();
  const current = selection?.scope === scope ? selection : undefined;
  const view = current?.view ?? "auto";
  const selectView = (next: View) =>
    setSelection({ scope, view: next, collapsed: false });
  useImperativeHandle(ref, () => ({
    focusIssues(scroll) {
      selectView("auto");
      const section = sectionRef.current;
      if (scroll) section?.scrollIntoView?.(scroll);
      section?.focus({ preventScroll: !!scroll });
    },
  }));
  const collapse = () => setSelection({ scope, view, collapsed: true });
  const visibleLevels =
    view === "auto"
      ? levels.filter((level) => level !== "pass" && groups[level].length > 0)
      : [view];
  const expanded = !current?.collapsed && visibleLevels.length > 0;
  const changeExpanded = (open: boolean) => {
    if (open) selectView(visibleLevels.length ? view : "pass");
    else collapse();
  };
  const expandLabel = t(
    expanded ? "selftest.checksCollapse" : "selftest.checksExpand",
  );

  return (
    <section
      ref={sectionRef}
      className="selftest-checks"
      aria-labelledby="selftest-checks-title"
      tabIndex={-1}
    >
      <Collapsible.Root open={expanded} onOpenChange={changeExpanded}>
        <div className="selftest-checks-toolbar">
          <div className="selftest-checks-title">
            <h2 id="selftest-checks-title">{t("selftest.checksTitle")}</h2>
            {evaluationMode === "build_date" ? (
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
            {rulesOutdated ? (
              <span className="selftest-historical-inline">
                <Badge
                  variant="outline"
                  className={
                    previewingRules
                      ? "selftest-tone-pass"
                      : "selftest-tone-warn"
                  }
                  title={t("selftest.rules.outdatedTooltip", {
                    oldVersion: recordRulesVersion,
                    newVersion: currentRulesVersion ?? 1,
                  })}
                >
                  {previewingRules
                    ? t("selftest.rules.previewingBadge", {
                        version: currentRulesVersion ?? 1,
                      })
                    : t("selftest.rules.outdatedBadge")}
                </Badge>
                {onTogglePreviewRules ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={loadingPreview}
                    onClick={onTogglePreviewRules}
                  >
                    {loadingPreview
                      ? t("selftest.checksRunning")
                      : previewingRules
                        ? t("selftest.rules.exitPreview")
                        : t("selftest.rules.previewNew")}
                  </Button>
                ) : null}
              </span>
            ) : null}
            {hasResults ? (
              <span className="sr-only" role="status">
                {checking
                  ? t("selftest.checksRunning")
                  : t("selftest.checkSummary", {
                      errors: error.length,
                      warnings: warn.length,
                    })}
              </span>
            ) : (
              <span className="selftest-checks-message" role="status">
                {t(
                  checking
                    ? "selftest.checksRunning"
                    : loading
                      ? "selftest.loadingRecords"
                      : recordId
                        ? "selftest.checksNone"
                        : "selftest.checksSelectRecord",
                )}
              </span>
            )}
          </div>
          {hasResults ? (
            <div
              className="selftest-check-filters"
              role="group"
              aria-label={t("selftest.checksFilter")}
            >
              {levels.map((level) => {
                const Icon = checkIcons[level];
                return (
                  <Button
                    key={level}
                    variant="ghost"
                    size="xs"
                    className={`selftest-check-filter is-${level}`}
                    disabled={!groups[level].length}
                    aria-controls="selftest-check-results"
                    aria-pressed={expanded && view === level}
                    onClick={() => {
                      if (!expanded || view !== level) selectView(level);
                      else if (hasIssues) selectView("auto");
                      else collapse();
                    }}
                  >
                    <Icon aria-hidden="true" />
                    {t(`selftest.checkStatus.${level}`)}{" "}
                    <span className="selftest-check-count">
                      {groups[level].length}
                    </span>
                  </Button>
                );
              })}
            </div>
          ) : null}
          <div className="selftest-checks-actions">
            <Button
              variant="ghost"
              size="sm"
              disabled={!recordId || loading || checking || recheckDisabled}
              onClick={onRecheck}
            >
              {checking ? <Spinner /> : <RefreshCw aria-hidden="true" />}
              {t(checking ? "selftest.checksRunning" : "selftest.recheck")}
            </Button>
            {hasResults ? (
              <Collapsible.Trigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="selftest-checks-toggle"
                  />
                }
                aria-controls="selftest-check-results"
                aria-label={expandLabel}
                title={expandLabel}
              >
                <ChevronUp aria-hidden="true" />
              </Collapsible.Trigger>
            ) : null}
          </div>
        </div>
        <Collapsible.Panel
          id="selftest-check-results"
          className="selftest-checks-disclosure"
          inert={!expanded}
          aria-hidden={expanded ? undefined : true}
          keepMounted
        >
          {visibleLevels.length ? (
            <ul
              key={`${scope}:${view}`}
              className="selftest-checks-results"
              aria-label={t("selftest.checksTitle")}
              tabIndex={0}
            >
              {visibleLevels.flatMap((level) => {
                const Icon = checkIcons[level];
                return groups[level].map((check, index) => {
                  const action = getAction(check);
                  const isCdd = CDD_CHECK_CODES.has(check.code);
                  const propName = check.params.prop;
                  const showMadaConfirm =
                    PATCH_MADA_CHECK_CODES.has(check.code) &&
                    (!madaLockScope || madaLockScope === "unknown") &&
                    !lockedBaseline &&
                    Boolean(onSetMadaLockScope);
                  return (
                    <li
                      key={`${level}-${check.code}-${index}`}
                      className={`selftest-check-row is-${level}${isCdd ? " is-cdd" : ""}`}
                    >
                      <Icon size={14} aria-hidden="true" />
                      <span className="selftest-check-text">
                        {isCdd ? (
                          <Badge
                            variant="outline"
                            className={`selftest-cdd-tag is-${level}`}
                          >
                            CDD
                          </Badge>
                        ) : null}
                        {propName ? (
                          <code className="selftest-cdd-prop-chip">
                            {propName}
                          </code>
                        ) : null}
                        <span className="sr-only">
                          {t(`selftest.checkStatus.${level}`)}{" "}
                        </span>
                        {checkText(check)}
                        {showMadaConfirm ? (
                          <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span>
                              {hasGms
                                ? t("selftest.madaScope.prompt")
                                : t("selftest.madaScope.promptNoGms")}
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={updatingMadaScope}
                              onClick={() => onSetMadaLockScope?.("applicable")}
                            >
                              {t("selftest.madaScope.applicable")}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={updatingMadaScope}
                              onClick={() =>
                                onSetMadaLockScope?.("not_applicable")
                              }
                            >
                              {t("selftest.madaScope.notApplicable")}
                            </Button>
                          </span>
                        ) : null}
                      </span>
                      {action ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          className="selftest-check-jump-btn"
                          onClick={action.run}
                        >
                          {action.label}
                          <ArrowUpRight aria-hidden="true" />
                        </Button>
                      ) : null}
                    </li>
                  );
                });
              })}
            </ul>
          ) : null}
        </Collapsible.Panel>
      </Collapsible.Root>
    </section>
  );
}
