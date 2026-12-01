import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { WorkspaceHeading } from "../workspace-heading";

export function SelfTestWorkspace({
  active = true,
  notice,
  sidebar,
  detail,
  collection,
  checks,
}: {
  active?: boolean;
  notice: ReactNode;
  sidebar: ReactNode;
  detail: ReactNode;
  collection: ReactNode;
  checks: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <main
      id={active ? "main-content" : undefined}
      tabIndex={active ? -1 : undefined}
      className="window-scroll selftest-page"
      aria-label={t("nav.selftest")}
    >
      <div className="selftest-editor">
        <div className="selftest-content">
          <WorkspaceHeading
            title={t("nav.selftest")}
            description={t("selftest.description")}
            actions={collection}
          />
          {notice}
          <div className="selftest-workspace">
            {sidebar}
            <section className="selftest-detail">{detail}</section>
          </div>
        </div>
      </div>
      <div className="selftest-dock">{checks}</div>
    </main>
  );
}
