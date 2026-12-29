import { useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowDown,
  CheckCircle2,
  Copy,
  FileArchive,
  FolderCheck,
  RotateCw,
  XCircle,
} from "lucide-react";
import type { PreflightEvidence, SelfTestCheck } from "@/api/self_test";
import { Button } from "@/components/ui/button";
import { checkText } from "@/selftest/checks";

function clipboardCheck(check: SelfTestCheck) {
  return checkText({
    ...check,
    params: Object.fromEntries(
      Object.entries(check.params).map(([key, value]) => [
        key,
        /[\\/]/.test(value) ? "…" : value,
      ]),
    ),
  });
}

function size(bytes: number) {
  const unit = Math.min(3, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
  return `${(bytes / 1024 ** unit).toFixed(unit ? 1 : 0)} ${["B", "KiB", "MiB", "GiB"][unit]}`;
}

export function PreflightPanel({
  evidence: p,
  onRepeat,
  onCopy,
  repeatDisabled,
}: {
  evidence: PreflightEvidence;
  onRepeat: () => void;
  onCopy: (text: string) => void;
  repeatDisabled: boolean;
}) {
  const { t } = useTranslation();
  const single = p.source_kind === "target_files_zip";
  const SourceIcon = single ? FileArchive : FolderCheck;
  const errors = p.checks.filter((c) => c.level === "error");
  const warnings = p.checks.filter((c) => c.level === "warn");
  const passed = p.checks.filter((c) => c.level === "pass");
  const issues = [...errors, ...warnings];
  const readable = p.deliverables.filter((item) => item.status === "ok").length;
  const files = [...p.deliverables].sort(
    (a, b) => Number(a.status === "ok") - Number(b.status === "ok"),
  );
  const [onlyInvalid, setOnlyInvalid] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);
  const rows = useRef(new Map<string, HTMLTableRowElement>());
  const invalid = files.filter((item) => item.status !== "ok");
  const canFilter = invalid.length > 0 && readable > 0;
  const shown = canFilter && onlyInvalid ? invalid : files;
  const issueRows = issues.map((check) => {
    const file = invalid.find(
      (item) =>
        item.role === check.params.role ||
        (item.file_name && item.file_name === check.params.file),
    );
    const hint =
      check.code === "preflight_deliverable_missing" &&
      file?.status === "missing"
        ? t("selftest.pf.fix." + file.role, { defaultValue: "" })
        : "";
    return { check, file, hint };
  });
  const scope = t(
    single ? "selftest.pf.zipTitle" : "selftest.pf.directoryTitle",
  );
  const copyIssues = () =>
    onCopy(
      [
        scope,
        ...issueRows.map(({ check, hint }) =>
          [
            `[${t("selftest.pf." + check.level)}] ${clipboardCheck(check)}`,
            hint,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ].join("\n"),
    );

  return (
    <section
      className="selftest-drm @container flex min-h-0 flex-col gap-3 overflow-y-auto p-3 text-[13px] [&>*]:shrink-0"
      role="tabpanel"
      id="selftest-panel-preflight"
      aria-labelledby="selftest-tab-preflight"
      tabIndex={0}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <SourceIcon size={18} className="text-primary" aria-hidden="true" />
          {scope}
        </h3>
        <div className="flex flex-wrap gap-1">
          {issues.length > 0 && (
            <Button variant="outline" size="sm" onClick={copyIssues}>
              <Copy aria-hidden="true" />
              {t("selftest.pf.copyIssues")}
            </Button>
          )}
          <Button size="sm" onClick={onRepeat} disabled={repeatDisabled}>
            <RotateCw aria-hidden="true" />
            {t("selftest.pf.repeat")}
          </Button>
        </div>
      </div>
      <div className="overflow-hidden rounded-lg border">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-muted/40 px-3 py-2 font-medium tabular-nums">
          <span className="inline-flex items-center gap-2">
            {t("selftest.pf.readable", { readable, total: files.length })}
            {!single && files.length > 1 && (
              <span aria-hidden="true" className="inline-flex gap-0.5">
                {p.deliverables.map((item) => (
                  <span
                    key={item.role}
                    className={`h-1.5 w-3 rounded-sm ${item.status === "ok" ? "bg-emerald-600" : "bg-destructive"}`}
                  />
                ))}
              </span>
            )}
          </span>
          <span className="inline-flex items-center gap-1">
            {p.metadata_ready ? (
              <CheckCircle2
                size={14}
                className="text-emerald-600 dark:text-emerald-400"
              />
            ) : (
              <AlertTriangle
                size={14}
                className="text-amber-600 dark:text-amber-400"
              />
            )}
            {t(
              p.metadata_ready
                ? "selftest.pf.metadataReady"
                : "selftest.pf.metadataMissing",
            )}
          </span>
          {errors.length > 0 && (
            <span className="text-destructive">
              {t("selftest.pf.errors", { total: errors.length })}
            </span>
          )}
          {warnings.length > 0 && (
            <Button
              variant="plain"
              size="plain"
              type="button"
              aria-expanded={showWarnings}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400"
              onClick={() => setShowWarnings((prev) => !prev)}
            >
              <AlertTriangle size={13} aria-hidden="true" />
              {t("selftest.pf.warnings", { total: warnings.length })}
            </Button>
          )}
        </div>
        {single && (
          <p className="border-t px-3 py-2 text-muted-foreground">
            {t("selftest.pf.single")}
          </p>
        )}
        {issueRows.some(
          ({ check }) => check.level === "error" || showWarnings,
        ) && (
          <ul className="divide-y border-t">
            {issueRows
              .filter(({ check }) => check.level === "error" || showWarnings)
              .map(({ check: c, file, hint }, i) => (
                <li
                  key={i}
                  className={`flex items-start gap-2 px-3 py-2 leading-5 [overflow-wrap:anywhere] ${c.level === "warn" ? "bg-amber-500/10" : "bg-destructive/5"}`}
                >
                  {c.level === "warn" ? (
                    <AlertTriangle
                      className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400"
                      size={15}
                    />
                  ) : (
                    <XCircle
                      className="mt-0.5 shrink-0 text-destructive"
                      size={15}
                    />
                  )}
                  <span className="sr-only">{t("selftest.pf." + c.level)}</span>
                  <div className="min-w-0 flex-1">
                    <span className="font-medium">{checkText(c)}</span>
                    {hint && (
                      <span className="block text-[12px] text-muted-foreground @xl:inline @xl:ml-3">
                        {hint}
                      </span>
                    )}
                  </div>
                  {file && (
                    <Button
                      variant="plain"
                      size="plain"
                      type="button"
                      className="inline-flex shrink-0 cursor-pointer bg-transparent! items-center gap-1 rounded text-xs font-medium text-primary hover:underline focus-visible:ring-2"
                      onClick={() => {
                        const row = rows.current.get(file.role);
                        row?.focus({ preventScroll: true });
                        row?.scrollIntoView?.({ block: "nearest" });
                      }}
                    >
                      {t("selftest.pf.locate")}
                      <ArrowDown size={13} aria-hidden="true" />
                    </Button>
                  )}
                </li>
              ))}
          </ul>
        )}
      </div>
      {canFilter && (
        <div
          className="flex gap-4 border-b"
          role="group"
          aria-label={t("selftest.pf.filter")}
        >
          {[false, true].map((filter) => (
            <Button
              variant="plain"
              size="plain"
              type="button"
              key={String(filter)}
              aria-pressed={onlyInvalid === filter}
              onClick={() => setOnlyInvalid(filter)}
              className="cursor-pointer bg-transparent! rounded-none! border-b-2 border-transparent px-1 pb-2 font-medium text-muted-foreground hover:text-foreground aria-pressed:border-primary aria-pressed:text-primary"
            >
              {filter
                ? t("selftest.pf.invalidFiles", { total: invalid.length })
                : t("selftest.pf.allFiles", { total: files.length })}
            </Button>
          ))}
        </div>
      )}
      <div className="overflow-hidden rounded-lg border">
        <table className="w-full text-left">
          <thead className="bg-muted/50 text-muted-foreground">
            <tr>
              {["role", "status", "filename", "size"].map((k) => (
                <th
                  key={k}
                  className={`px-3 py-2 font-medium ${k === "size" ? "text-right whitespace-nowrap" : ""} ${k === "filename" ? "hidden @lg:table-cell" : ""}`}
                >
                  {k === "size" ? (
                    <>
                      <span className="@lg:hidden">
                        {t("selftest.pf.sizeShort")}
                      </span>
                      <span className="hidden @lg:inline">
                        {t("selftest.pf.size")}
                      </span>
                    </>
                  ) : (
                    t("selftest.pf." + k)
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => {
              const ok = item.status === "ok";
              const Icon = ok ? CheckCircle2 : XCircle;
              return (
                <tr
                  key={item.role}
                  ref={(row) => {
                    if (row) rows.current.set(item.role, row);
                    else rows.current.delete(item.role);
                  }}
                  tabIndex={-1}
                  className={`border-t focus:outline-2 focus:-outline-offset-2 focus:outline-primary ${ok ? "" : "bg-destructive/5"}`}
                >
                  <th scope="row" className="px-3 py-2.5 text-left font-medium">
                    {t("selftest.pf.role." + item.role)}
                    {item.file_name && (
                      <div className="mt-1 font-mono text-xs font-normal text-muted-foreground [overflow-wrap:anywhere] @lg:hidden">
                        {item.file_name}
                      </div>
                    )}
                  </th>
                  <td className="w-px px-2 py-2">
                    <span
                      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium ${ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-destructive/10 text-destructive"}`}
                    >
                      <Icon size={13} aria-hidden="true" />
                      {t("selftest.pf." + item.status)}
                    </span>
                  </td>
                  <td className="hidden max-w-80 px-3 py-2 font-mono text-xs [overflow-wrap:anywhere] @lg:table-cell">
                    {item.file_name || "—"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    {item.status === "missing" ? "—" : size(item.size_bytes)}
                    {item.zip_entries != null && (
                      <div className="text-muted-foreground">
                        {t("selftest.pf.entries", { total: item.zip_entries })}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {passed.length > 0 && (
        <ul className="grid gap-2">
          {passed.map((c, i) => (
            <li
              key={i}
              className="flex items-start gap-2 [overflow-wrap:anywhere]"
            >
              <CheckCircle2
                size={15}
                className="shrink-0 text-emerald-600 dark:text-emerald-400"
              />
              {checkText(c)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
