import { useState } from "react";
import {
  ArrowRight,
  ClipboardCheck,
  FileSpreadsheet,
  GitCompare,
  Settings,
  Smartphone,
  ShieldCheck,
  ListChecks,
  ScanSearch,
  MonitorSmartphone,
  GitBranch,
  CircleAlert,
  TriangleAlert,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import { t } from "../i18n";

const types = ["ir", "mr", "smr", "lr"] as const;
type Release = (typeof types)[number];

type Overrides = Partial<Record<Release, string>>;
const rules: [
  key: string,
  common: string,
  overrides: Overrides,
  instructions: Overrides,
][] = [
  ["baseos", "empty", { smr: "match" }, { smr: "smrBaseos" }],
  [
    "api",
    "required",
    { smr: "frozen", lr: "sdk" },
    { smr: "smrApi", lr: "lrApi" },
  ],
  ["samePatch", "warn", { mr: "exception" }, { mr: "mrPatch" }],
  ["density", "warn", { smr: "block" }, {}],
  ["cdd", "compare", { smr: "block" }, { smr: "smrCdd" }],
  ["features", "compare", { smr: "block" }, {}],
  ["packages", "compare", { smr: "warn" }, {}],
  ["artifact", "required", { smr: "optional", lr: "recommended" }, {}],
];

function ScopeTable() {
  const [selected, setSelected] = useState<Release | null>(null);
  const columns = selected ? [selected] : types;
  return (
    <section aria-labelledby="selftest-guide-types">
      <div className="guide-heading">
        <h2 id="selftest-guide-types">{t("guide.typesTitle")}</h2>
        <div
          className="guide-switch"
          role="group"
          aria-labelledby="selftest-guide-types"
        >
          {[null, ...types].map((code) => (
            <Button
              key={code ?? "all"}
              size="sm"
              variant={selected === code ? "default" : "ghost"}
              aria-pressed={selected === code}
              aria-controls="guide-matrix"
              onClick={() => setSelected(code)}
            >
              {code?.toUpperCase() ?? t("guide.all")}
            </Button>
          ))}
        </div>
      </div>
      <p className="guide-context">
        <GitBranch size={16} aria-hidden="true" />
        {t("guide.baseline")}
      </p>
      <div className="guide-table-wrap">
        <table
          id="guide-matrix"
          aria-labelledby="selftest-guide-types"
          className={selected ? "guide-focus" : "guide-compare"}
        >
          {selected && (
            <caption>
              {selected.toUpperCase()} · {t("guide.typeTitle." + selected)} ·{" "}
              {t("guide.how")}
            </caption>
          )}
          <thead>
            <tr>
              <th scope="col">{t("guide.rule")}</th>
              {columns.map((code) => (
                <th key={code} scope="col">
                  {code.toUpperCase()}{" "}
                  <span>{t("guide.typeTitle." + code)}</span>
                </th>
              ))}
              {selected && <th scope="col">{t("guide.how")}</th>}
            </tr>
          </thead>
          <tbody>
            {rules.map(([key, common, overrides, instructions]) => (
              <tr key={key}>
                <th scope="row">{t("guide." + key)}</th>
                {columns.map((code) => {
                  const value = overrides[code] ?? common;
                  return (
                    <td key={code} data-rule={value}>
                      <b aria-hidden="true">{code.toUpperCase()}</b>
                      {t("guide." + value)}
                    </td>
                  );
                })}
                {selected && (
                  <td className="guide-method">
                    {t("guide." + (instructions[selected] ?? key + "How"))}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="guide-coverage">{t("guide.coverage")}</p>
      </div>
    </section>
  );
}

const sharedChecks = [
  ["fields", ListChecks],
  ["build", ShieldCheck],
  ["diff", GitCompare],
  ["launcher", MonitorSmartphone],
] as const;
const reviewSteps = [
  ["fix", CircleAlert],
  ["verify", TriangleAlert],
  ["submit", ScanSearch],
] as const;

export function WelcomeGuide({
  onStart,
  onOpenSettings,
}: {
  onStart: () => void;
  onOpenSettings: () => void;
}) {
  useTranslation();

  const steps = [
    {
      num: "1",
      icon: Smartphone,
      title: t("guide.step1Title"),
      body: t("guide.step1Body"),
    },
    {
      num: "2",
      icon: ClipboardCheck,
      title: t("guide.step2Title"),
      body: t("guide.step2Body"),
    },
    {
      num: "3",
      icon: GitCompare,
      title: t("guide.step3Title"),
      body: t("guide.step3Body"),
    },
    {
      num: "4",
      icon: FileSpreadsheet,
      title: t("guide.step4Title"),
      body: t("guide.step4Body"),
    },
  ];

  return (
    <div className="guide-page">
      <section className="guide-hero">
        <div className="guide-hero-head">
          <div className="guide-hero-mark" aria-hidden="true">
            <BrandMark busy={false} />
          </div>
          <div>
            <h1>{t("guide.title")}</h1>
            <p className="quiet">{t("guide.subtitle")}</p>
          </div>
        </div>
        <div className="guide-hero-actions">
          <Button onClick={onStart}>
            {t("guide.startSelfTest")}
            <ArrowRight aria-hidden="true" />
          </Button>
          <Button variant="outline" onClick={onOpenSettings}>
            <Settings aria-hidden="true" />
            {t("nav.settings")}
          </Button>
        </div>
      </section>

      <section aria-labelledby="selftest-guide-workflow">
        <h2 id="selftest-guide-workflow" className="guide-section-title">
          {t("guide.workflowTitle")}
        </h2>
        <div className="guide-steps">
          {steps.map(({ num, icon: Icon, title, body }) => (
            <div key={num} className="guide-step">
              <div className="guide-step-head">
                <span className="guide-step-num">{num}</span>
                <Icon aria-hidden="true" />
                <h3>{title}</h3>
              </div>
              <p className="quiet">{body}</p>
            </div>
          ))}
        </div>
      </section>

      <ScopeTable />
      <section aria-labelledby="guide-common">
        <h2 className="guide-section-title" id="guide-common">
          {t("guide.common")}
        </h2>
        <div className="guide-shared">
          {sharedChecks.map(([key, Icon]) => (
            <article key={key}>
              <Icon aria-hidden="true" />
              <div>
                <h3>{t("guide." + key + "Title")}</h3>
                <p>{t("guide." + key + "Body")}</p>
              </div>
            </article>
          ))}
        </div>
      </section>
      <section aria-labelledby="guide-review">
        <h2 className="guide-section-title" id="guide-review">
          {t("guide.reviewTitle")}
        </h2>
        <ol className="guide-review">
          {reviewSteps.map(([key, Icon]) => (
            <li key={key}>
              <h3>
                <Icon aria-hidden="true" />
                {t("guide." + key + "Title")}
              </h3>
              <p>{t("guide." + key + "Body")}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="guide-tips" aria-labelledby="selftest-guide-tips">
        <div>
          <h2 id="selftest-guide-tips">{t("guide.tipsTitle")}</h2>
          <p className="quiet">{t("guide.tipsBody")}</p>
        </div>
        <Button variant="outline" size="sm" onClick={onStart}>
          <ArrowRight aria-hidden="true" />
          {t("guide.returnSelfTest")}
        </Button>
      </section>
    </div>
  );
}
