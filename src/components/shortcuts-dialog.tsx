import { useTranslation } from "react-i18next";
import { SHORTCUT_DEFINITIONS } from "@/hooks/useSelfTestShortcuts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="settings-dialog selftest-shortcuts-dialog">
        <DialogHeader>
          <DialogTitle className="workspace-dialog-title">
            {t("selftest.shortcuts.title")}
          </DialogTitle>
          <DialogDescription>
            {t("selftest.shortcuts.description")}
          </DialogDescription>
        </DialogHeader>
        <dl className="shortcuts-grid">
          {SHORTCUT_DEFINITIONS.map((item) => (
            <div key={item.labelKey} className="shortcuts-row">
              <dt className="shortcuts-keys">
                {item.keys.map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </dt>
              <dd>{t(item.labelKey)}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
