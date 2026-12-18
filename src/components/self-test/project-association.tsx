import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SelfTestSummary } from "@/api/self_test";
import { Button } from "@/components/ui/button";
import { useSelfTestHost } from "@/selftest/host-context";
import {
  resolveMapping,
  suggestProject,
  type ModelIdentity,
} from "@/selftest/model-identity";

type AssociationProps = {
  identity: ModelIdentity;
  records: SelfTestSummary[];
  path?: string;
  value: string;
  onSelect: (code: string) => void;
  manage?: boolean;
};

export function ProjectAssociation(props: AssociationProps) {
  const { storageKeyPrefix } = useSelfTestHost();
  const resolved = resolveMapping(
    storageKeyPrefix,
    props.identity,
    props.records,
  );
  return (
    <AssociationControls
      key={`${resolved.key}:${resolved.writeKey}:${resolved.code ?? ""}`}
      {...props}
      storageKey={resolved.key}
      writeKey={resolved.writeKey}
      ambiguous={Boolean(resolved.ambiguous)}
      initialSaved={resolved.code}
    />
  );
}

function AssociationControls({
  identity,
  records,
  path = "",
  value,
  onSelect,
  manage = false,
  storageKey,
  writeKey,
  ambiguous,
  initialSaved,
}: AssociationProps & {
  storageKey: string;
  writeKey: string;
  ambiguous: boolean;
  initialSaved: string | null;
}) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState<string | null>(initialSaved);
  const [failed, setFailed] = useState(false);
  const project = identity.model_code?.trim();
  const suggestion =
    !ambiguous && !value.trim()
      ? suggestProject(identity, records, path, saved)
      : null;
  const canRemember =
    manage &&
    writeKey &&
    project &&
    project !== saved &&
    project === value.trim();
  const update = (code: string | null) => {
    try {
      if (code) {
        localStorage.setItem(writeKey, code);
        if (storageKey && storageKey !== writeKey) {
          localStorage.removeItem(storageKey);
        }
      } else {
        if (storageKey) localStorage.removeItem(storageKey);
        if (writeKey && writeKey !== storageKey) {
          localStorage.removeItem(writeKey);
        }
      }
      setSaved(code);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  if (!manage && !suggestion && (!ambiguous || value.trim())) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs [overflow-wrap:anywhere]">
      {manage && (
        <span className="text-muted-foreground">
          {t("selftest.project.identity", {
            model: identity.model || "—",
            device: identity.device || "—",
          })}
        </span>
      )}
      {ambiguous && !value.trim() && (
        <span>{t("selftest.project.ambiguous")}</span>
      )}
      {suggestion && (
        <>
          <span>{t("selftest.project." + suggestion.source)}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-auto min-h-6 max-w-full whitespace-normal"
            onClick={() => onSelect(suggestion.code)}
          >
            {t("selftest.project.apply", { code: suggestion.code })}
          </Button>
        </>
      )}
      {manage && saved && (
        <>
          <span>{t("selftest.project.saved", { code: saved })}</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => update(null)}
          >
            {t("selftest.project.forget")}
          </Button>
        </>
      )}
      {canRemember && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="h-auto min-h-6 max-w-full whitespace-normal"
          onClick={() => update(project)}
        >
          {t(saved ? "selftest.project.replace" : "selftest.project.remember", {
            code: project,
          })}
        </Button>
      )}
      {failed && <span role="alert">{t("selftest.project.failed")}</span>}
    </div>
  );
}
