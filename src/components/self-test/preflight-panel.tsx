import { useTranslation } from "react-i18next";
import { CheckCircle2, AlertTriangle, XCircle } from "lucide-react";
import type { PreflightEvidence } from "@/api/self_test";
import { checkText } from "@/selftest/checks";

function size(bytes: number) {
  const unit = Math.min(3, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
  return `${(bytes / 1024 ** unit).toFixed(unit ? 1 : 0)} ${["B", "KiB", "MiB", "GiB"][unit]}`;
}

export function PreflightPanel({
  evidence: p,
}: {
  evidence: PreflightEvidence;
}) {
  const { t } = useTranslation();
  return (
    <section
      className="selftest-drm flex min-h-0 flex-col gap-3 overflow-y-auto p-3 [&>*]:shrink-0"
      role="tabpanel"
      id="selftest-panel-preflight"
      aria-labelledby="selftest-tab-preflight"
      tabIndex={0}
    >
      {p.source_kind === "target_files_zip" && (
        <span className="text-xs text-muted-foreground">
          {t("selftest.pf.single")}
        </span>
      )}
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-xs">
          <thead className="bg-muted/60">
            <tr>
              {["role", "status", "filename", "size"].map((k) => (
                <th key={k} className="px-3 py-2 font-medium">
                  {t(`selftest.pf.${k}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {p.deliverables.map((item) => (
              <tr key={item.role} className="border-t">
                <th scope="row" className="px-3 py-2 text-left font-medium">
                  {t(`selftest.pf.role.${item.role}`)}
                </th>
                <td className="whitespace-nowrap px-3 py-2">
                  <span
                    className={
                      item.status === "ok"
                        ? "text-emerald-700 dark:text-emerald-400"
                        : "text-destructive"
                    }
                  >
                    {t(`selftest.pf.${item.status}`)}
                  </span>
                </td>
                <td className="max-w-80 px-3 py-2 font-mono [overflow-wrap:anywhere]">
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
            ))}
          </tbody>
        </table>
      </div>
      {p.checks.length > 0 && (
        <ul className="grid gap-2 text-xs">
          {p.checks.map((c, i) => (
            <li
              key={i}
              className="flex items-start gap-2 [overflow-wrap:anywhere]"
            >
              {c.level === "pass" ? (
                <CheckCircle2 size={15} className="shrink-0 text-emerald-600" />
              ) : c.level === "warn" ? (
                <AlertTriangle size={15} className="shrink-0 text-amber-600" />
              ) : (
                <XCircle size={15} className="shrink-0 text-destructive" />
              )}
              <span>{checkText(c)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
