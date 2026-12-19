import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BookOpen,
  ArrowDownToLine,
  Keyboard,
  Languages,
  Moon,
  Settings,
  Sparkles,
  Sun,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { BrandMark } from "@/components/brand-mark";
import { WindowControls } from "@/components/window-controls";
import { ContextMenuProvider } from "@/components/context-menu";
import { ToastProvider, useToast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AdbSetup, notifyToolScan } from "./components/tool-setup";
import { offerPreflightDrop } from "./selftest/preflight-drop";
import { SelfTestPlugin } from "./SelfTestPage";
import { SettingsDialog } from "./SettingsDialog";
import { DirectFlashDialog } from "./components/direct-flash-dialog";
import { WelcomeGuide } from "./components/welcome-guide";
import {
  CURRENT_ANNOUNCEMENT_ID,
  WhatsNewDialog,
} from "./components/whats-new-dialog";
import { importSelfTestBackup } from "./api/self_test";
import {
  configureFlashToolPath,
  getFlashToolsOverview,
  resolveFirmwareVersion,
  routeFirmwarePath,
} from "./api/flash";
import { desktop, formatErrorMessage } from "./api/transport";
import { useDesktopUpdate } from "./hooks/useDesktopUpdate";
import { useHostPerfMode } from "./hooks/useHostPerfMode";
import { appendAppLog, appVersion } from "./api/shell";
import { locale, setLanguage, t, type LanguagePreference } from "./i18n";
import {
  readPreferences,
  resolveUpdateChannel,
  savePreferences,
} from "./preferences";
import { setTheme, themePreference, type Theme } from "./theme";
import { formatBackupImportMessage } from "./selftest/report";

function AppShell() {
  useTranslation();
  const toast = useToast();
  const selfTestAdapter = useMemo(
    () => ({
      toast,
      adbSetup: desktop() ? AdbSetup : undefined,
    }),
    [toast],
  );
  const [settings, setSettings] = useState(false);
  const [focusGroup, setFocusGroup] = useState<
    "tools" | "cache" | "download"
  >();
  const openGroup = useCallback((group: "tools" | "cache" | "download") => {
    setFocusGroup(group);
    setSettings(true);
  }, []);
  const openTools = useCallback(() => openGroup("tools"), [openGroup]);
  const checkedTools = useRef(false);
  useEffect(() => {
    if (!desktop() || checkedTools.current || settings) return;
    let active = true;
    const check = async () => {
      const overview = await getFlashToolsOverview();
      if (!active || !overview?.tools) return;
      checkedTools.current = true;
      notifyToolScan(toast, overview, openTools, true);
    };
    const timer = window.setTimeout(() => void check().catch(() => {}), 750);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [toast, openTools, settings]);
  useEffect(() => {
    if (!settings) setFocusGroup(undefined);
  }, [settings]);
  const [directFlashPath, setDirectFlashPath] = useState<string>();
  const [directFlashSeq, setDirectFlashSeq] = useState(0);
  const [directFlashAutoStart, setDirectFlashAutoStart] = useState(false);
  const [flashingBusy, setFlashingBusy] = useState(false);
  const [flashBusyKind, setFlashBusyKind] = useState<
    "downloading" | "flashing" | null
  >(null);
  const [pendingCapture, setPendingCapture] = useState<{
    serial: string;
    note?: string;
    id: number;
  } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [view, setView] = useState<"selftest" | "flash" | "guide">("selftest");
  const [currentTheme, setCurrentTheme] = useState(themePreference);
  const [preferences, setPreferences] = useState(readPreferences);
  const onboardedBeforeLaunchRef = useRef(preferences.guideDismissed);
  const autoShownAnnouncementRef = useRef(false);
  const hasUnreadAnnouncement =
    preferences.lastSeenAnnouncement !== CURRENT_ANNOUNCEMENT_ID;
  const [closePromptKey, setClosePromptKey] = useState<string | null>(null);
  const [version, setVersion] = useState("");
  const [busy, setBusy] = useState(false);
  const [recordsRevision, setRecordsRevision] = useState(0);
  const [toolsRevision, setToolsRevision] = useState(0);
  const [directFlashMissingTool, setDirectFlashMissingTool] = useState(false);
  const [dropKind, setDropKind] = useState<
    "backup" | "firmware" | "tool" | null
  >(null);
  const updateChannel = resolveUpdateChannel(
    preferences.updateChannel,
    version,
  );
  const update = useDesktopUpdate(updateChannel);
  const { perfTier, perfProfile } = useHostPerfMode(preferences.perfMode);
  const activeWorkRef = useRef<{
    busy: boolean;
    flashingBusy: boolean;
    flashKind: "downloading" | "flashing" | null;
  }>({ busy: false, flashingBusy: false, flashKind: null });
  activeWorkRef.current = {
    busy,
    flashingBusy,
    flashKind: flashBusyKind,
  };

  useEffect(() => {
    let lastError = "";
    let lastTime = 0;
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const msg = formatErrorMessage(event.reason);
      if (!msg) return;
      const now = Date.now();
      if (msg === lastError && now - lastTime < 3000) return;
      lastError = msg;
      lastTime = now;
      toast.error(msg);
      void appendAppLog("ERROR", "unhandledrejection", msg);
    };
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const { busy: b, flashingBusy: fb } = activeWorkRef.current;
      if (!b && !fb) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    let unlisten: (() => void) | undefined;
    let active = true;
    if (desktop()) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => {
          const win = getCurrentWindow();
          return win.onCloseRequested((event) => {
            const {
              busy: b,
              flashingBusy: fb,
              flashKind,
            } = activeWorkRef.current;
            if (!b && !fb) return;
            const key =
              fb && flashKind === "flashing"
                ? "app.confirmCloseFlashing"
                : fb && flashKind === "downloading"
                  ? "app.confirmCloseDownloading"
                  : b
                    ? "app.confirmCloseCapturing"
                    : "app.confirmCloseBusy";
            event.preventDefault();
            void appendAppLog(
              "WARN",
              "close-guard",
              `blocked key=${key} busy=${b} flashingBusy=${fb} flashKind=${flashKind ?? "none"}`,
            );
            setClosePromptKey(key);
          });
        })
        .then((fn) => {
          if (active) unlisten = fn;
          else fn();
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
      window.removeEventListener("beforeunload", onBeforeUnload);
      unlisten?.();
    };
  }, [toast]);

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

  useEffect(() => {
    if (
      autoShownAnnouncementRef.current ||
      !onboardedBeforeLaunchRef.current ||
      !hasUnreadAnnouncement ||
      !version ||
      view !== "selftest" ||
      settings ||
      shortcutsOpen ||
      closePromptKey !== null ||
      flashingBusy ||
      busy
    ) {
      return;
    }
    autoShownAnnouncementRef.current = true;
    setWhatsNewOpen(true);
  }, [
    hasUnreadAnnouncement,
    version,
    view,
    settings,
    shortcutsOpen,
    closePromptKey,
    flashingBusy,
    busy,
  ]);

  const handleWhatsNewOpenChange = useCallback(
    (next: boolean) => {
      setWhatsNewOpen(next);
      if (!next) {
        updatePreferences({ lastSeenAnnouncement: CURRENT_ANNOUNCEMENT_ID });
      }
    },
    [updatePreferences],
  );

  const uiReadyLoggedRef = useRef(false);
  useEffect(() => {
    if (uiReadyLoggedRef.current || !version) return;
    const settled =
      !update.enabled ||
      update.checkState !== null ||
      update.status === "current" ||
      update.status === "checkFailed";
    if (!settled) return;
    uiReadyLoggedRef.current = true;
    void appendAppLog("INFO", "app", "ui_ready");
  }, [version, update.enabled, update.checkState, update.status]);

  const chooseTheme = useCallback((theme: Theme) => {
    setTheme(theme);
    setCurrentTheme(theme);
  }, []);

  const chooseLanguage = useCallback((value: LanguagePreference) => {
    void setLanguage(value);
  }, []);

  const language = locale();
  const otherLanguage = language === "zh-CN" ? "en" : "zh-CN";

  useEffect(() => {
    const appTitle = t("app.name");
    document.title =
      view === "flash"
        ? `${t("directFlash.title")} | ${appTitle}`
        : view === "guide"
          ? `${t("guide.title")} | ${appTitle}`
          : appTitle;
  }, [view, language]);

  const handleImportPath = useCallback(
    async (path?: string) => {
      try {
        const res = await importSelfTestBackup(language, false, path);
        if (!res) return;
        toast.success(formatBackupImportMessage(res));
        setRecordsRevision((n) => n + 1);
      } catch (error) {
        toast.error(
          t("settings.backupFailed", {
            message: formatErrorMessage(error),
          }),
        );
      }
    },
    [language, toast],
  );

  const handleImportBackup = useCallback(() => {
    void handleImportPath();
  }, [handleImportPath]);

  const handleOpenDirectFlash = useCallback(() => {
    setView("flash");
  }, []);

  const handleToolDrop = useCallback(
    async (droppedPath: string): Promise<boolean> => {
      try {
        const result = await configureFlashToolPath(droppedPath);
        setToolsRevision((n) => n + 1);
        toast.success(
          t("flashTools.configured", {
            tools: result.matched
              .map((kind) => t(`flashTools.kind.${kind}`))
              .join(", "),
          }),
        );
        return true;
      } catch (error) {
        toast.error(formatErrorMessage(error));
        return false;
      }
    },
    [toast],
  );

  useEffect(() => {
    if (!desktop()) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    const isToolDrop = (path: string) => {
      const lower = path.toLowerCase();
      return lower.endsWith(".exe") || lower.endsWith(".lnk");
    };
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
      if (view === "flash") return true;
      const base = path.split(/[\\/]/).pop() ?? "";
      return base !== "" && !base.includes(".");
    };
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (!active) return;
          if (
            !settings &&
            view === "selftest" &&
            offerPreflightDrop(event.payload)
          ) {
            setDropKind(null);
            return;
          }
          if (event.payload.type === "enter") {
            const paths = event.payload.paths;
            if (settings || paths.some(isToolDrop)) {
              setDropKind("tool");
            } else if (paths.some(isFirmwareDrop)) {
              setDropKind("firmware");
            } else if (paths.some((p) => p.toLowerCase().endsWith(".zip"))) {
              setDropKind("backup");
            }
          } else if (event.payload.type === "leave") {
            setDropKind(null);
          } else if (event.payload.type === "drop") {
            setDropKind(null);
            const paths = event.payload.paths;
            const first = paths[0];
            if (!first) return;
            if (settings) {
              void handleToolDrop(first);
              return;
            }
            const toolFile = paths.find(isToolDrop);
            if (toolFile) {
              void handleToolDrop(toolFile);
              return;
            }
            if (view === "flash" && directFlashMissingTool) {
              void configureFlashToolPath(first)
                .then((result) => {
                  setToolsRevision((n) => n + 1);
                  toast.success(
                    t("flashTools.configured", {
                      tools: result.matched
                        .map((kind) => t(`flashTools.kind.${kind}`))
                        .join(", "),
                    }),
                  );
                })
                .catch(() => {
                  if (flashingBusy) return;
                  setDirectFlashAutoStart(false);
                  setDirectFlashPath(first);
                  setDirectFlashSeq((n) => n + 1);
                });
              return;
            }
            const firmwarePath = paths.find(isFirmwareDrop);
            if (firmwarePath) {
              if (flashingBusy) return;
              setDirectFlashAutoStart(false);
              setDirectFlashPath(firmwarePath);
              setDirectFlashSeq((n) => n + 1);
              setView("flash");
              return;
            }
            const zipPath = paths.find((p) => p.toLowerCase().endsWith(".zip"));
            if (zipPath) {
              void (async () => {
                const route = await routeFirmwarePath(zipPath).catch(
                  () => undefined,
                );
                if (route && route.action !== "local") {
                  if (flashingBusy) return;
                  setDirectFlashAutoStart(false);
                  setDirectFlashPath(zipPath);
                  setDirectFlashSeq((n) => n + 1);
                  setView("flash");
                  return;
                }
                try {
                  await resolveFirmwareVersion(zipPath);
                  if (flashingBusy) return;
                  setDirectFlashAutoStart(false);
                  setDirectFlashPath(zipPath);
                  setDirectFlashSeq((n) => n + 1);
                  setView("flash");
                } catch {
                  await handleImportPath(zipPath);
                }
              })();
            }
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
  }, [
    handleImportPath,
    handleToolDrop,
    view,
    directFlashMissingTool,
    flashingBusy,
    settings,
    toast,
  ]);

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link visually-hidden">
        {t("a11y.skipToContent")}
      </a>
      <SettingsDialog
        open={settings}
        focusGroup={focusGroup}
        onOpenChange={setSettings}
        theme={currentTheme}
        onTheme={chooseTheme}
        language={language}
        onLanguage={chooseLanguage}
        version={version}
        update={update}
        collecting={busy || flashingBusy}
        toolsRevision={toolsRevision}
        recordTags={preferences.recordTags}
        xlsx={preferences.xlsx}
        perfMode={preferences.perfMode}
        perfTier={perfTier}
        perfProfile={perfProfile}
        updateChannel={updateChannel}
        onUpdateChannel={(channel) =>
          updatePreferences({ updateChannel: channel })
        }
        onPreferencesChange={updatePreferences}
        onBackupImported={() => setRecordsRevision((n) => n + 1)}
        onOpenDirectFlash={(initialPath, autoStart) => {
          setSettings(false);
          setDirectFlashPath(initialPath);
          setDirectFlashAutoStart(Boolean(autoStart));
          setDirectFlashSeq((n) => n + 1);
          setView("flash");
        }}
      />

      <header className="appbar" data-tauri-drag-region>
        <Button
          type="button"
          variant="plain"
          size="plain"
          className="wordmark"
          aria-label={t("app.name")}
          onClick={() => {
            setSettings(false);
            setDirectFlashAutoStart(false);
            setView("selftest");
          }}
        >
          <BrandMark busy={busy || flashingBusy} />
          <span className="wordmark-label">{t("app.name")}</span>
          {version.includes("-dev.") || updateChannel === "dev" ? (
            <Badge variant="secondary" className="appbar-dev-badge">
              {t("app.channel.devBadge")}
            </Badge>
          ) : null}
        </Button>
        <div className="appbar-center" data-tauri-drag-region>
          <span className="appbar-scope">{t("app.scope")}</span>
        </div>
        <div className="appbar-actions">
          {update.availableVersion &&
          !(update.promotedEquivalent && updateChannel === "dev") ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSettings(true)}
            >
              <ArrowDownToLine aria-hidden="true" />
              {t(
                update.promotedEquivalent
                  ? "settings.update.graduateToStablePill"
                  : "settings.update.available",
                {
                  version: update.availableVersion,
                },
              )}
            </Button>
          ) : null}
          {desktop() ? (
            <Button
              variant={view === "flash" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={view === "flash"}
              title={t("directFlash.title")}
              onClick={() =>
                setView((current) => {
                  if (current === "flash") {
                    setDirectFlashAutoStart(false);
                    return "selftest";
                  }
                  return "flash";
                })
              }
            >
              {flashingBusy ? (
                <Spinner aria-hidden="true" />
              ) : (
                <Zap aria-hidden="true" />
              )}
              {t("directFlash.navLabel")}
            </Button>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant={view === "guide" ? "secondary" : "ghost"}
                  size="icon-sm"
                  aria-label={t("nav.guide")}
                  aria-pressed={view === "guide"}
                  onClick={() => {
                    setDirectFlashAutoStart(false);
                    setView((current) =>
                      current === "guide" ? "selftest" : "guide",
                    );
                  }}
                >
                  <BookOpen aria-hidden="true" />
                </Button>
              }
            />
            <TooltipContent>{t("nav.guide")}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant={whatsNewOpen ? "secondary" : "ghost"}
                  size="icon-sm"
                  className="whats-new-trigger"
                  aria-label={t(
                    hasUnreadAnnouncement
                      ? "whatsNew.triggerUnread"
                      : "whatsNew.trigger",
                  )}
                  aria-haspopup="dialog"
                  aria-expanded={whatsNewOpen}
                  onClick={() => setWhatsNewOpen(true)}
                >
                  <Sparkles aria-hidden="true" />
                  {hasUnreadAnnouncement ? (
                    <span className="whats-new-unread-dot" aria-hidden="true" />
                  ) : null}
                </Button>
              }
            />
            <TooltipContent>{t("whatsNew.trigger")}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("selftest.shortcuts.title")}
                  aria-haspopup="dialog"
                  aria-expanded={shortcutsOpen}
                  onClick={() => setShortcutsOpen(true)}
                >
                  <Keyboard aria-hidden="true" />
                </Button>
              }
            />
            <TooltipContent>{t("selftest.shortcuts.title")}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("language.switch")}
                  onClick={() => chooseLanguage(otherLanguage)}
                >
                  <Languages aria-hidden="true" />
                </Button>
              }
            />
            <TooltipContent>{t("language.switch")}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={
                    currentTheme === "dark" ? t("theme.light") : t("theme.dark")
                  }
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
              }
            />
            <TooltipContent>
              {currentTheme === "dark" ? t("theme.light") : t("theme.dark")}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("nav.settings")}
                  aria-haspopup="dialog"
                  aria-expanded={settings}
                  onClick={() => setSettings(true)}
                >
                  <Settings aria-hidden="true" />
                </Button>
              }
            />
            <TooltipContent>{t("nav.settings")}</TooltipContent>
          </Tooltip>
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
        {desktop() ? (
          <DirectFlashDialog
            mode="workspace"
            open={view === "flash"}
            onOpenChange={(next) => {
              if (!next) {
                setView("selftest");
                setDirectFlashPath(undefined);
                setDirectFlashAutoStart(false);
              }
            }}
            language={language}
            collecting={busy}
            initialPath={directFlashPath}
            initialPathSeq={directFlashSeq}
            autoStart={directFlashAutoStart}
            toolsRevision={toolsRevision}
            onEngineMissingChange={setDirectFlashMissingTool}
            onFlashBusyChange={(nextBusy, kind) => {
              setFlashingBusy(nextBusy);
              setFlashBusyKind(nextBusy ? (kind ?? null) : null);
            }}
            onBackgroundNotice={(ok, message) => {
              (ok ? toast.success : toast.error)(message, {
                timeout: 6000,
                action: {
                  label: t("directFlash.viewProgress"),
                  onClick: () => setView("flash"),
                },
              });
            }}
            onCaptureDevice={(serial, note) => {
              setDirectFlashAutoStart(false);
              setDirectFlashPath(undefined);
              setView("selftest");
              setPendingCapture({ serial, note, id: Date.now() });
            }}
            onOpenSettings={openGroup}
          />
        ) : null}
        <div
          className={
            view === "selftest" ? "app-mode-view" : "app-mode-view is-inactive"
          }
          aria-hidden={view !== "selftest" || undefined}
          inert={view !== "selftest"}
        >
          <SelfTestPlugin
            adapter={selfTestAdapter}
            active={view === "selftest"}
            perfTier={perfTier}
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
            onImportBackup={handleImportBackup}
            onOpenDirectFlash={desktop() ? handleOpenDirectFlash : undefined}
            flashingBusy={flashingBusy}
            captureRequest={pendingCapture}
            refreshKey={recordsRevision}
          />
        </div>
        {view === "guide" ? (
          <div className="window-scroll app-mode-view">
            <main id="main-content" tabIndex={-1} className="page-content">
              <WelcomeGuide
                onStart={() => {
                  updatePreferences({ guideDismissed: true });
                  setView("selftest");
                }}
                onOpenSettings={() => setSettings(true)}
              />
            </main>
          </div>
        ) : null}
      </div>

      {dropKind ? (
        <div className="app-drop-overlay" role="status" aria-live="polite">
          <div className="app-drop-card">
            <Upload size={24} aria-hidden="true" />
            <strong>
              {t(
                dropKind === "tool"
                  ? "flashTools.dropTitle"
                  : dropKind === "firmware"
                    ? "directFlash.dropTitle"
                    : "settings.backupDropTitle",
              )}
            </strong>
            <span className="quiet">
              {t(
                dropKind === "tool"
                  ? "flashTools.dropHint"
                  : dropKind === "firmware"
                    ? "directFlash.dropHint"
                    : "settings.backupDropHint",
              )}
            </span>
          </div>
        </div>
      ) : null}

      <WhatsNewDialog
        open={whatsNewOpen}
        onOpenChange={handleWhatsNewOpenChange}
        version={version ? `v${version.replace(/^v/i, "")}` : undefined}
      />

      <Dialog
        open={closePromptKey !== null}
        onOpenChange={(next) => {
          if (!next) setClosePromptKey(null);
        }}
      >
        <DialogContent size="md" className="settings-dialog">
          <DialogHeader>
            <DialogTitle>{t("app.confirmCloseTitle")}</DialogTitle>
            <DialogDescription>
              {closePromptKey ? t(closePromptKey) : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                void appendAppLog("INFO", "close-guard", "keep_open");
                setClosePromptKey(null);
              }}
            >
              {t("app.keepOpen")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                void appendAppLog("WARN", "close-guard", "close_anyway");
                setClosePromptKey(null);
                void import("@tauri-apps/api/window").then(
                  ({ getCurrentWindow }) => getCurrentWindow().destroy(),
                );
              }}
            >
              {t("app.closeAnyway")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
