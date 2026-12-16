import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SelfTestRecord } from "@/api/self_test";
import { CopyPre } from "@/components/ui/copy-pre";
import { KeyValueList } from "./key-value-list";
import { LegacySectionNotice } from "./legacy-capture-notice";

export function HardwarePanel({
  hardware,
}: {
  hardware?: SelfTestRecord["hardware"];
}) {
  const { t } = useTranslation();

  const isEmpty =
    !hardware ||
    (Object.keys(hardware.active).length === 0 &&
      Object.keys(hardware.mmi).length === 0 &&
      Object.keys(hardware.inventory_sources).length === 0 &&
      hardware.issues.length === 0);

  if (isEmpty) {
    return (
      <div
        className="selftest-drm"
        role="tabpanel"
        id="selftest-panel-hardware"
        aria-labelledby="selftest-tab-hardware"
        tabIndex={0}
      >
        <LegacySectionNotice
          title={t("selftest.legacy.hardwareTitle")}
          description={t("selftest.legacy.hardwareDesc")}
        />
      </div>
    );
  }

  const activeItems = Object.entries(hardware.active).map(([key, read]) => ({
    key: `hw-active-${key}`,
    label: t(`selftest.hardware.field.${key}`, { defaultValue: key }),
    value: read.values.length
      ? read.values.join(" · ")
      : t(`selftest.hardware.status.${read.status}`),
    title: read.source,
  }));

  const mmiItems = Object.entries(hardware.mmi).map(([key, value]) => ({
    key: `hw-mmi-${key}`,
    label: t(`selftest.hardware.field.${key}`, { defaultValue: key }),
    value: value.replaceAll("\n", " · "),
  }));

  return (
    <div
      className="selftest-drm"
      role="tabpanel"
      id="selftest-panel-hardware"
      aria-labelledby="selftest-tab-hardware"
      tabIndex={0}
    >
      {hardware.issues.map((issue) => (
        <p className="quiet" key={issue}>
          {t("selftest.hardware.issue", {
            section: t(`selftest.hardware.${issue}`),
          })}
        </p>
      ))}
      <section className="selftest-drm-section">
        <h4>{t("selftest.hardware.active")}</h4>
        <KeyValueList items={activeItems} />
      </section>
      <section className="selftest-drm-section">
        <h4>
          {t("selftest.hardware.mmi")} ·{" "}
          {t(`selftest.hardware.status.${hardware.mmi_status}`)}
        </h4>
        <KeyValueList items={mmiItems} />
      </section>
      <section className="selftest-drm-section">
        <h4>{t("selftest.hardware.inventory")}</h4>
        {Object.entries(hardware.inventory_sources).map(([group, sources]) => {
          const paths = hardware.inventory[group] ?? [];
          const sourcesText = Object.entries(sources)
            .map(
              ([path, status]) =>
                `${path} · ${t(`selftest.hardware.status.${status}`)}`,
            )
            .join("\n");
          const pathsText = paths.join("\n");
          return (
            <details key={group} className="selftest-diff-same">
              <summary className="selftest-diff-disclosure">
                <span>
                  {t(`selftest.hardware.group.${group}`)} ({paths.length})
                </span>
                <ChevronRight
                  className="selftest-disclosure-chevron"
                  size={16}
                  aria-hidden="true"
                />
              </summary>
              <CopyPre text={sourcesText} />
              {paths.length ? <CopyPre text={pathsText} /> : null}
            </details>
          );
        })}
      </section>
    </div>
  );
}
