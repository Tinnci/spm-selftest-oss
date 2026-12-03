import { ArrowLeftRight, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  SelfTestDiff,
  SelfTestRecord,
  SelfTestSummary,
} from "@/api/self_test";
import { Button } from "@/components/ui/button";
import { HighlightText } from "@/components/ui/highlight-text";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import { useCopyWithToast } from "@/hooks/useCopyWithToast";
import { formatIsoTimestamp } from "@/selftest/date";

export type DiffScope = "all" | "fields" | "packages" | "features" | "drm";

type DiffCounts = {
  fields: number;
  packages: number;
  features: number;
  drm: number;
};

function DiffMonoList({
  items,
  query,
  onCopy,
  tone,
  prefix = "",
  keyPrefix = "",
}: {
  items: string[];
  query: string;
  onCopy: (text: string) => void;
  tone?: "add" | "del";
  prefix?: string;
  keyPrefix?: string;
}) {
  const itemClass =
    tone === "add"
      ? "selftest-diff-add"
      : tone === "del"
        ? "selftest-diff-del"
        : undefined;
  return (
    <ul className="selftest-mono-list">
      {items.map((item) => (
        <li key={`${keyPrefix}${item}`} className={itemClass}>
          <button
            type="button"
            className="selftest-mono-item"
            onClick={() => onCopy(item)}
          >
            <span>
              {prefix}
              <HighlightText text={item} query={query} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function DiffPanel({
  detail,
  baselineRecord,
  compareId,
  setCompareId,
  compareCandidates,
  diff,
  diffLoading,
  diffTotal,
  diffCounts,
  diffScope,
  setDiffScope,
  diffFilter,
  setDiffFilter,
  changedOnly = false,
  onToggleChangedOnly,
  shownFieldChanges,
  shownDrmAdded,
  shownDrmRemoved,
  shownPkgsAdded,
  shownPkgsRemoved,
  shownFeatsAdded,
  shownFeatsRemoved,
  shownPkgsSame,
  shownFeatsSame,
  handleSwapDiff,
  handleCopyDiffMarkdown,
}: {
  detail: SelfTestRecord;
  baselineRecord?: SelfTestSummary;
  compareId: string;
  setCompareId: (value: string) => void;
  compareCandidates: SelfTestSummary[];
  diff: SelfTestDiff | null;
  diffLoading: boolean;
  diffTotal: number;
  diffCounts: DiffCounts;
  diffScope: DiffScope;
  setDiffScope: (scope: DiffScope) => void;
  diffFilter: string;
  setDiffFilter: (value: string) => void;
  changedOnly?: boolean;
  onToggleChangedOnly?: () => void;
  shownFieldChanges: SelfTestDiff["field_changes"];
  shownDrmAdded: string[];
  shownDrmRemoved: string[];
  shownPkgsAdded: string[];
  shownPkgsRemoved: string[];
  shownFeatsAdded: string[];
  shownFeatsRemoved: string[];
  shownPkgsSame: string[];
  shownFeatsSame: string[];
  handleSwapDiff: () => void;
  handleCopyDiffMarkdown: () => void;
}) {
  const { t } = useTranslation();
  const copyWithToast = useCopyWithToast();
  const visibleKeyFields = diff
    ? changedOnly
      ? diff.key_fields.filter((f) => f.left !== f.right)
      : diff.key_fields
    : [];
  const showFields = diffScope === "all" || diffScope === "fields";
  const showDrm = diffScope === "all" || diffScope === "drm";
  const showPackages = diffScope === "all" || diffScope === "packages";
  const showFeatures = diffScope === "all" || diffScope === "features";
  const diffTerm = diffFilter.trim().toLowerCase();
  const shownOverlayDiffs = (diff?.launcher_overlay_diffs ?? []).filter((c) =>
    !diffTerm
      ? true
      : `${c.key} ${c.left} ${c.right}`.toLowerCase().includes(diffTerm),
  );
  const shownNewlyTracked = (diff?.newly_tracked_fields ?? []).filter((c) =>
    !diffTerm
      ? true
      : `${t(`selftest.field.${c.key}`, { defaultValue: c.key })} ${c.key} ${c.left} ${c.right}`
          .toLowerCase()
          .includes(diffTerm),
  );
  const hasScopeChanges =
    (showFields &&
      (shownFieldChanges.length > 0 || shownOverlayDiffs.length > 0)) ||
    (showDrm && (shownDrmAdded.length > 0 || shownDrmRemoved.length > 0)) ||
    (showPackages &&
      (shownPkgsAdded.length > 0 || shownPkgsRemoved.length > 0)) ||
    (showFeatures &&
      (shownFeatsAdded.length > 0 || shownFeatsRemoved.length > 0));
  return (
    <div
      className="selftest-diff-pane"
      role="tabpanel"
      id="selftest-panel-diff"
      aria-labelledby="selftest-tab-diff"
      tabIndex={0}
    >
      <div className="selftest-diff-pair">
        <div className="selftest-diff-side">
          <span className="selftest-diff-role">
            {t("selftest.diffCompareRef")}
          </span>
          <strong>{baselineRecord?.name || t("selftest.compareNone")}</strong>
          {baselineRecord ? (
            <span className="quiet">
              {baselineRecord.build} ·{" "}
              {baselineRecord.collected_at.slice(0, 10)}
            </span>
          ) : null}
        </div>
        <ArrowLeftRight className="selftest-diff-arrow" aria-hidden="true" />
        <div className="selftest-diff-side is-target">
          <span className="selftest-diff-role">{t("selftest.diffTarget")}</span>
          <strong>{detail.name || detail.fields.build}</strong>
          <span className="quiet">
            {detail.fields.build} · {detail.collected_at.slice(0, 10)}
          </span>
        </div>
      </div>

      <div className="selftest-diff-controls">
        <select
          className="cal-model-select"
          aria-label={t("selftest.compareWith")}
          value={compareId}
          onChange={(e) => setCompareId(e.target.value)}
        >
          <option value="">{t("selftest.compareNone")}</option>
          {compareCandidates.map((r) => (
            <option key={r.id} value={r.id}>
              {r.model_code || r.model}
              {r.ota_version ? " · " + r.ota_version : ""} · {r.build} (
              {formatIsoTimestamp(r.collected_at, false)})
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          size="sm"
          disabled={!compareId || compareId === detail.id}
          onClick={() => void handleSwapDiff()}
        >
          <ArrowLeftRight aria-hidden="true" />
          {t("selftest.swapDiff")}
        </Button>
        {diff ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleCopyDiffMarkdown()}
          >
            <Copy aria-hidden="true" />
            {t("selftest.copyDiffMarkdown")}
          </Button>
        ) : null}
      </div>

      {!compareId ? (
        <p className="quiet">{t("selftest.chooseBaseline")}</p>
      ) : diffLoading ? (
        <p className="quiet selftest-loading" role="status">
          <Spinner aria-hidden="true" />
          {t("controls.loading")}
        </p>
      ) : diff ? (
        <>
          <div
            className="selftest-diff-scopes"
            role="group"
            aria-label={t("selftest.diffScopeAll")}
          >
            {(
              [
                {
                  key: "all",
                  label: t("selftest.diffScopeAll"),
                  count: diffTotal,
                },
                {
                  key: "fields",
                  label: t("selftest.diffScopeFields"),
                  count: diffCounts.fields,
                },
                {
                  key: "packages",
                  label: t("selftest.diffScopePkgs"),
                  count: diffCounts.packages,
                },
                {
                  key: "features",
                  label: t("selftest.diffScopeFeats"),
                  count: diffCounts.features,
                },
                {
                  key: "drm",
                  label: t("selftest.diffScopeDrm"),
                  count: diffCounts.drm,
                },
              ] as const
            ).map((scope) => (
              <button
                key={scope.key}
                type="button"
                className={diffScope === scope.key ? "is-active" : ""}
                aria-pressed={diffScope === scope.key}
                onClick={() => setDiffScope(scope.key)}
              >
                {scope.label}
                <span>{scope.count}</span>
              </button>
            ))}
          </div>

          <div className="selftest-diff-toolbar">
            <SearchInput
              value={diffFilter}
              placeholder={t("selftest.diffFilterPlaceholder")}
              ariaLabel={t("selftest.diffFilterPlaceholder")}
              onChange={setDiffFilter}
            />
            {onToggleChangedOnly ? (
              <Button
                type="button"
                variant={changedOnly ? "secondary" : "outline"}
                size="sm"
                className="selftest-diff-changed-only"
                aria-pressed={changedOnly}
                onClick={onToggleChangedOnly}
              >
                {t("selftest.diffChangedOnly")}
              </Button>
            ) : null}
          </div>

          {!hasScopeChanges ? (
            <p className="quiet">
              {diffTotal === 0
                ? t("selftest.diffEmpty")
                : t("selftest.diffScopeEmpty")}
            </p>
          ) : (
            <div className="selftest-diff-sections">
              {showFields && visibleKeyFields.length ? (
                <div>
                  <h4>{t("selftest.diffKeyFields")}</h4>
                  <div className="selftest-table-scroll">
                    <table className="selftest-diff-table">
                      <thead>
                        <tr>
                          <th scope="col">{t("selftest.diffFieldColumn")}</th>
                          <th scope="col">{t("selftest.diffCompareRef")}</th>
                          <th scope="col">{t("selftest.diffTarget")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleKeyFields.map((field) => {
                          const changed = field.left !== field.right;
                          return (
                            <tr
                              key={field.key}
                              className={changed ? "is-changed" : ""}
                            >
                              <th scope="row">
                                {t(`selftest.field.${field.key}`, {
                                  defaultValue: field.key,
                                })}
                              </th>
                              <td>{field.left || "-"}</td>
                              <td className={changed ? "is-after" : ""}>
                                {field.right || "-"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "fields") &&
              shownFieldChanges.length ? (
                <div>
                  <h4>
                    {t("selftest.diffFields", {
                      count: shownFieldChanges.length,
                    })}
                  </h4>
                  <dl className="selftest-fields">
                    {shownFieldChanges.map((c) => (
                      <div key={c.key} className="selftest-field-row">
                        <dt>
                          <HighlightText
                            text={t(`selftest.field.${c.key}`, {
                              defaultValue: c.key,
                            })}
                            query={diffFilter}
                          />
                        </dt>
                        <dd>
                          <span className="quiet">
                            <HighlightText text={c.left} query={diffFilter} />
                          </span>{" "}
                          →{" "}
                          <strong>
                            <HighlightText text={c.right} query={diffFilter} />
                          </strong>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : null}

              {showFields && shownOverlayDiffs.length ? (
                <div>
                  <h4>
                    {t("selftest.diffOverlayDefaults", {
                      count: shownOverlayDiffs.length,
                    })}
                  </h4>
                  <dl className="selftest-fields">
                    {shownOverlayDiffs.map((c) => (
                      <div key={c.key} className="selftest-field-row">
                        <dt>
                          <HighlightText text={c.key} query={diffFilter} />
                        </dt>
                        <dd>
                          <span className="quiet">
                            <HighlightText
                              text={c.left || "-"}
                              query={diffFilter}
                            />
                          </span>{" "}
                          →{" "}
                          <strong>
                            <HighlightText
                              text={c.right || "-"}
                              query={diffFilter}
                            />
                          </strong>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "drm") &&
              (shownDrmAdded.length || shownDrmRemoved.length) ? (
                <div>
                  <h4>
                    {t("selftest.diffDrm", {
                      added: shownDrmAdded.length,
                      removed: shownDrmRemoved.length,
                    })}
                  </h4>
                  <ul className="selftest-mono-list">
                    {shownDrmAdded.map((x) => (
                      <li key={`da-${x}`} className="selftest-diff-add">
                        <button
                          type="button"
                          className="selftest-mono-item"
                          onClick={() => void copyWithToast(x)}
                        >
                          <span>
                            + <HighlightText text={x} query={diffFilter} />
                          </span>
                        </button>
                      </li>
                    ))}
                    {shownDrmRemoved.map((x) => (
                      <li key={`dr-${x}`} className="selftest-diff-del">
                        <button
                          type="button"
                          className="selftest-mono-item"
                          onClick={() => void copyWithToast(x)}
                        >
                          <span>
                            - <HighlightText text={x} query={diffFilter} />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "packages") &&
              shownPkgsAdded.length ? (
                <div>
                  <h4>
                    {t("selftest.diffPkgsAdded", {
                      count: shownPkgsAdded.length,
                    })}
                  </h4>
                  <DiffMonoList
                    items={shownPkgsAdded}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                    tone="add"
                    prefix="+ "
                  />
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "packages") &&
              shownPkgsRemoved.length ? (
                <div>
                  <h4>
                    {t("selftest.diffPkgsRemoved", {
                      count: shownPkgsRemoved.length,
                    })}
                  </h4>
                  <DiffMonoList
                    items={shownPkgsRemoved}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                    tone="del"
                    prefix="- "
                  />
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "features") &&
              shownFeatsAdded.length ? (
                <div>
                  <h4>
                    {t("selftest.diffFeatsAdded", {
                      count: shownFeatsAdded.length,
                    })}
                  </h4>
                  <DiffMonoList
                    items={shownFeatsAdded}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                    tone="add"
                    prefix="+ "
                  />
                </div>
              ) : null}

              {(diffScope === "all" || diffScope === "features") &&
              shownFeatsRemoved.length ? (
                <div>
                  <h4>
                    {t("selftest.diffFeatsRemoved", {
                      count: shownFeatsRemoved.length,
                    })}
                  </h4>
                  <DiffMonoList
                    items={shownFeatsRemoved}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                    tone="del"
                    prefix="- "
                  />
                </div>
              ) : null}

              {!changedOnly &&
              (diffScope === "all" || diffScope === "packages") &&
              shownPkgsSame.length ? (
                <details className="selftest-diff-same">
                  <summary>
                    {t("selftest.diffUnchangedPkgs", {
                      count: shownPkgsSame.length,
                    })}
                  </summary>
                  <DiffMonoList
                    items={shownPkgsSame}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                  />
                </details>
              ) : null}

              {!changedOnly &&
              (diffScope === "all" || diffScope === "features") &&
              shownFeatsSame.length ? (
                <details className="selftest-diff-same">
                  <summary>
                    {t("selftest.diffUnchangedFeats", {
                      count: shownFeatsSame.length,
                    })}
                  </summary>
                  <DiffMonoList
                    items={shownFeatsSame}
                    query={diffFilter}
                    onCopy={(text) => void copyWithToast(text)}
                  />
                </details>
              ) : null}
            </div>
          )}
          {showFields && shownNewlyTracked.length ? (
            <details className="selftest-newly-tracked">
              <summary>
                {t("selftest.diffNewlyTracked", {
                  count: shownNewlyTracked.length,
                })}
              </summary>
              <p className="quiet">{t("selftest.diffNewlyTrackedHint")}</p>
              <dl className="selftest-fields">
                {shownNewlyTracked.map((c) => (
                  <div key={c.key} className="selftest-field-row">
                    <dt>
                      <HighlightText
                        text={t(`selftest.field.${c.key}`, {
                          defaultValue: c.key,
                        })}
                        query={diffFilter}
                      />
                    </dt>
                    <dd>
                      <span className="quiet">
                        <HighlightText
                          text={c.left || t("selftest.diffNotCaptured")}
                          query={diffFilter}
                        />
                      </span>{" "}
                      →{" "}
                      <span className="quiet">
                        <HighlightText
                          text={c.right || t("selftest.diffNotCaptured")}
                          query={diffFilter}
                        />
                      </span>
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
