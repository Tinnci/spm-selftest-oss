import { Fragment, useState } from "react";
import { ExternalLink } from "lucide-react";
import { openReleases, runShellAction } from "@/api/shell";
import { desktop } from "@/api/transport";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

function renderInlineCode(text: string) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        <code key={index} className="settings-update-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}

export function UpdateNotes({
  notes,
  releaseUrl,
}: {
  notes: string;
  releaseUrl?: string | null;
}) {
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const lines = notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const collapsible = lines.length > 6;
  const visible = collapsible && !expanded ? lines.slice(0, 6) : lines;

  return (
    <div className="settings-update-notes">
      <div className="settings-update-notes-header">
        <span className="quiet text-xs">
          {t("settings.update.releaseNotes")}
        </span>
        {releaseUrl ? (
          <a
            className="settings-project-link text-xs"
            href={releaseUrl}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => {
              if (!desktop()) return;
              event.preventDefault();
              runShellAction("open-releases", openReleases, (msg) =>
                toast.error(msg),
              );
            }}
          >
            {t("settings.update.viewChangelog")}
            <ExternalLink aria-hidden="true" size={12} />
          </a>
        ) : null}
      </div>
      <div className="settings-update-notes-body">
        {visible.map((line, index) => {
          if (/^#{2,3}\s+/.test(line)) {
            return (
              <div key={index} className="settings-update-notes-heading">
                {renderInlineCode(line.replace(/^#{2,3}\s+/, ""))}
              </div>
            );
          }
          if (/^[-*]\s+/.test(line)) {
            return (
              <div key={index} className="settings-update-notes-bullet">
                <span>•</span>
                <span>{renderInlineCode(line.replace(/^[-*]\s+/, ""))}</span>
              </div>
            );
          }
          return (
            <p key={index} className="settings-update-notes-line">
              {renderInlineCode(line)}
            </p>
          );
        })}
      </div>
      {collapsible ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="settings-update-notes-toggle"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {t(
            expanded
              ? "settings.update.showLessNotes"
              : "settings.update.showMoreNotes",
          )}
        </Button>
      ) : null}
    </div>
  );
}
