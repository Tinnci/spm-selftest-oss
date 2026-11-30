import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BookOpen,
  ArrowDownToLine,
  Keyboard,
  Languages,
  Moon,
  Settings,
  Sun,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/brand-mark";
import { WindowControls } from "@/components/window-controls";
import { ContextMenuProvider } from "@/components/context-menu";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SelfTestPage } from "./SelfTestPage";
import { SettingsDialog } from "./SettingsDialog";
import { DirectFlashDialog } from "./components/direct-flash-dialog";
import { WelcomeGuide } from "./components/welcome-guide";
import { importSelfTestBackup } from "./api/self_test";
import { desktop } from "./api/transport";
import { useDesktopUpdate } from "./hooks/useDesktopUpdate";
import { appVersion } from "./api/shell";
import { locale, setLanguage, t, type LanguagePreference } from "./i18n";
import { readPreferences, savePreferences } from "./preferences";
import { setTheme, themePreference, type Theme } from "./theme";

function AppShell() {
  useTranslation();
  const toast = useToast();
  const [settings, setSettings] = useState(false);
  const [directFlashOpen, setDirectFlashOpen] = useState(false);
  const [directFlashPath, setDirectFlashPath] = useState<string>();
  const [directFlashSeq, setDirectFlashSeq] = useState(0);
  const [flashingBusy, setFlashingBusy] = useState(false);
  const [pendingCapture, setPendingCapture] = useState<{
    serial: string;
    note?: string;
    id: number;
  } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [view, setView] = useState<"selftest" | "guide">("selftest");
  const [currentTheme, setCurrentTheme] = useState(themePreference);
  const [preferences, setPreferences] = useState(readPreferences);
  const [version, setVersion] = useState("");
  const [busy, setBusy] = useState(false);
  const [recordsRevision, setRecordsRevision] = useState(0);
  const [dropKind, setDropKind] = useState<"backup" | "firmware" | null>(null);
  const update = useDesktopUpdate();

  const updatePreferences = useCallback(
    (changes: Parameters<typeof savePreferences>[0]) => {
      savePreferences(changes);
      setPreferences((current) => ({ ...current, ...changes }));
    },
    [],
  );

  useEffect(() => {
    void appVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);

  const chooseTheme = useCallback((theme: Theme) => {
    setTheme(theme);
    setCurrentTheme(theme);
  }, []);

  const chooseLanguage = useCallback((value: LanguagePreference) => {
    void setLanguage(value);
  }, []);

  const language = locale();
  const otherLanguage = language === "zh-CN" ? "en" : "zh-CN";

  const handleImportPath = useCallback(
    async (path?: string) => {
      try {
        const res = await importSelfTestBackup(language, false, path);
        if (!res) return;
        const message =
          res.overwritten > 0
            ? t("settings.backupImportedWithOverwrite", {
                imported: res.imported,
                overwritten: res.overwritten,
                skipped: res.skipped,
              })
            : t("settings.backupImported", {
                imported: res.imported,
                skipped: res.skipped,
              });
        toast.success(message);
        setRecordsRevision((n) => n + 1);
      } catch (error) {
        toast.error(
          t("settings.backupFailed", {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    },
    [language, toast],
  );

  useEffect(() => {
    if (!desktop()) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    const isFirmwareDrop = (path: string) => {
      const lower = path.toLowerCase();
      if (
        lower.endsWith(".pac") ||
        lower.endsWith(".img") ||
        lower.endsWith("_scatter.txt") ||
        lower.endsWith(".xml")
      ) {
        return true;
      }
      if (directFlashOpen) return true;
      const base = path.split(/[\\/]/).pop() ?? "";
      return base !== "" && !base.includes(".");
    };
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (event.payload.type === "enter") {
            const paths = event.payload.paths;
            if (paths.some(isFirmwareDrop)) {
              setDropKind("firmware");
            } else if (paths.some((p) => p.toLowerCase().endsWith(".zip"))) {
              setDropKind("backup");
            }
          } else if (event.payload.type === "leave") {
            setDropKind(null);
          } else if (event.payload.type === "drop") {
            setDropKind(null);
            const paths = event.payload.paths;
            const firmwarePath = paths.find(isFirmwareDrop);
            if (firmwarePath) {
              setDirectFlashPath(firmwarePath);
              setDirectFlashSeq((n) => n + 1);
              setDirectFlashOpen(true);
              return;
            }
            const zipPath = paths.find((p) => p.toLowerCase().endsWith(".zip"));
            if (zipPath) void handleImportPath(zipPath);
          }
        }),
      )
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [handleImportPath, directFlashOpen]);

  return (
    <div className="app-shell">
      <SettingsDialog
        open={settings}
        onOpenChange={setSettings}
        theme={currentTheme}
        onTheme={chooseTheme}
        language={language}
        onLanguage={chooseLanguage}
        version={version}
        update={update}
        collecting={busy || flashingBusy}
        recordTags={preferences.recordTags}
        xlsx={preferences.xlsx}
        onPreferencesChange={updatePreferences}
        onBackupImported={() => setRecordsRevision((n) => n + 1)}
        onOpenDirectFlash={(initialPath) => {
          setSettings(false);
          setDirectFlashPath(initialPath);
          setDirectFlashOpen(true);
        }}
      />

      {desktop() ? (
        <DirectFlashDialog
          open={directFlashOpen}
          onOpenChange={(next) => {
            setDirectFlashOpen(next);
            if (!next) setDirectFlashPath(undefined);
          }}
          language={language}
          collecting={busy}
          initialPath={directFlashPath}
          initialPathSeq={directFlashSeq}
          onFlashBusyChange={setFlashingBusy}
          onCaptureDevice={(serial, note) => {
            setDirectFlashOpen(false);
            setDirectFlashPath(undefined);
            setView("selftest");
            setPendingCapture({ serial, note, id: Date.now() });
          }}
        />
      ) : null}

      <header className="appbar" data-tauri-drag-region>
        <button
          type="button"
          className="wordmark"
          aria-label={t("app.name")}
          onClick={() => {
            setSettings(false);
            setView("selftest");
          }}
        >
          <BrandMark busy={busy || flashingBusy} />
          <span className="wordmark-label">{t("app.name")}</span>
        </button>
        <div className="appbar-center" data-tauri-drag-region>
          <span className="appbar-scope">{t("app.scope")}</span>
        </div>
        <div className="appbar-actions">
          {update.availableVersion ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSettings(true)}
            >
              <ArrowDownToLine aria-hidden="true" />
              {t("settings.update.available", {
                version: update.availableVersion,
              })}
            </Button>
          ) : null}
          {desktop() ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("directFlash.open")}
              title={t("directFlash.open")}
              onClick={() => setDirectFlashOpen(true)}
            >
              <Zap aria-hidden="true" />
            </Button>
          ) : null}
          <Button
            variant={view === "guide" ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label={t("nav.guide")}
            aria-pressed={view === "guide"}
            title={t("nav.guide")}
            onClick={() =>
              setView((current) => (current === "guide" ? "selftest" : "guide"))
            }
          >
            <BookOpen aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("selftest.shortcuts.title")}
            title={t("selftest.shortcuts.title")}
            onClick={() => setShortcutsOpen(true)}
          >
            <Keyboard aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("language.switch")}
            title={t("language.switch")}
            onClick={() => chooseLanguage(otherLanguage)}
          >
            <Languages aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={
              currentTheme === "dark" ? t("theme.light") : t("theme.dark")
            }
            title={currentTheme === "dark" ? t("theme.light") : t("theme.dark")}
            onClick={() =>
              chooseTheme(currentTheme === "dark" ? "light" : "dark")
            }
          >
            {currentTheme === "dark" ? (
              <Sun aria-hidden="true" />
            ) : (
              <Moon aria-hidden="true" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("nav.settings")}
            title={t("nav.settings")}
            onClick={() => setSettings(true)}
          >
            <Settings aria-hidden="true" />
          </Button>
        </div>
        {desktop() ? <WindowControls /> : null}
      </header>

      {view === "selftest" && !preferences.guideDismissed ? (
        <div
          className="welcome-strip"
          role="region"
          aria-label={t("guide.welcomeBannerLabel")}
        >
          <div className="welcome-strip-text">
            <strong>{t("guide.title")}</strong>
            <span className="quiet">{t("guide.welcomeStrip")}</span>
          </div>
          <div className="welcome-strip-actions">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setView("guide")}
            >
              {t("guide.openGuide")}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("guide.dismiss")}
              onClick={() => updatePreferences({ guideDismissed: true })}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}

      <div className="app-body">
        {view === "guide" ? (
          <div className="window-scroll">
            <main className="page-content">
              <WelcomeGuide
                onStart={() => {
                  updatePreferences({ guideDismissed: true });
                  setView("selftest");
                }}
                onOpenSettings={() => setSettings(true)}
              />
            </main>
          </div>
        ) : (
          <SelfTestPage
            onActivity={setBusy}
            recordTags={preferences.recordTags}
            xlsx={preferences.xlsx}
            pinnedIds={preferences.pinnedIds}
            lastDetailTab={preferences.lastDetailTab}
            diffChangedOnly={preferences.diffChangedOnly}
            sidebarDensity={preferences.sidebarDensity}
            onPreferencesChange={updatePreferences}
            shortcutsOpen={shortcutsOpen}
            onShortcutsOpenChange={setShortcutsOpen}
            onImportBackup={() => void handleImportPath()}
            captureRequest={pendingCapture}
            refreshKey={recordsRevision}
          />
        )}
      </div>

      {dropKind ? (
        <div className="app-drop-overlay" role="status" aria-live="polite">
          <div className="app-drop-card">
            <Upload size={24} aria-hidden="true" />
            <strong>
              {t(
                dropKind === "firmware"
                  ? "directFlash.dropTitle"
                  : "settings.backupDropTitle",
              )}
            </strong>
            <span className="quiet">
              {t(
                dropKind === "firmware"
                  ? "directFlash.dropHint"
                  : "settings.backupDropHint",
              )}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <ContextMenuProvider>
        <TooltipProvider>
          <AppShell />
        </TooltipProvider>
      </ContextMenuProvider>
    </ToastProvider>
  );
}
