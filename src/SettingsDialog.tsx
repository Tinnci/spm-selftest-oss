import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ClipboardList,
  Download,
  ExternalLink,
  FolderOpen,
  Gauge,
  Heart,
  Languages,
  Search,
  SlidersHorizontal,
  SunMoon,
  Upload,
  Zap,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SearchInput } from "@/components/ui/search-input";
import { XlsxSettings } from "@/components/self-test/xlsx-settings";
import { SettingsGroup } from "@/components/settings-group";
import { FlashSettings } from "@/components/flash-settings";
import { FlashToolsPanel } from "@/components/flash/flash-tools-panel";
import { FirmwareCachePanel } from "@/components/flash/firmware-cache-panel";
import { LogSettingsPanel } from "@/components/log-settings-panel";
import { DownloaderSettingsPanel } from "@/components/flash/downloader-settings-panel";
import { UpdateSettings } from "@/components/update-settings";
import type { useDesktopUpdate } from "@/hooks/useDesktopUpdate";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import type {
  HostPerfModePref,
  HostPerfProfile,
  HostPerfTier,
} from "./api/host_perf";
import {
  exportSelfTestBackup,
  importCtsDeviceInfo,
  importSelfTestBackup,
  selfTestStorage,
} from "./api/self_test";
import {
  appendAppLog,
  openReleases,
  openRepository,
  revealPath,
  runShellAction,
  SOURCE_REPOSITORY,
} from "./api/shell";
import { desktop, formatErrorMessage } from "./api/transport";
import { t, type Language, type LanguagePreference } from "./i18n";
import { formatBackupImportMessage } from "./selftest/report";
import type { Theme } from "./theme";
import {
  parseAppBuildInfo,
  RECORD_TAGS,
  type RecordTagVisibility,
  type UpdateChannel,
  type XlsxPreferences,
  type savePreferences,
} from "./preferences";

export function SettingsDialog({
  open,
  onOpenChange,
  theme,
  onTheme,
  language,
  onLanguage,
  version,
  update,
  collecting,
  toolsRevision = 0,
  focusGroup,
  recordTags,
  xlsx,
  perfMode = "auto",
  perfTier = "normal",
  perfProfile = null,
  updateChannel = "stable",
  onUpdateChannel,
  onPreferencesChange,
  onBackupImported,
  onOpenDirectFlash,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  language: Language;
  onLanguage: (language: LanguagePreference) => void;
  version: string;
  update: ReturnType<typeof useDesktopUpdate>;
  collecting: boolean;
  toolsRevision?: number;
  focusGroup?: "tools" | "cache" | "download";
  recordTags: RecordTagVisibility;
  xlsx: XlsxPreferences;
  perfMode?: HostPerfModePref;
  perfTier?: HostPerfTier;
  perfProfile?: HostPerfProfile | null;
  updateChannel?: UpdateChannel;
  onUpdateChannel?: (channel: UpdateChannel) => void;
  onPreferencesChange: typeof savePreferences;
  onBackupImported?: () => void;
  onOpenDirectFlash?: (initialPath?: string, autoStart?: boolean) => void;
}) {
  const toast = useToast();
  const [storage, setStorage] = useState("");
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [backupAction, setBackupAction] = useState<
    "export" | "import" | "importCts" | null
  >(null);
  const [backupOverwrite, setBackupOverwrite] = useState(false);
  const [backupStatus, setBackupStatus] = useState("");
  const [activeCategory, setActiveCategory] = useState<
    "general" | "selfTest" | "flashing" | "diagnostics"
  >("general");
  const [searchQuery, setSearchQuery] = useState("");
  const isDesktop = desktop();
  const buildInfo = useMemo(() => parseAppBuildInfo(version), [version]);
  const categories = useMemo(() => {
    const items: Array<{
      id: "general" | "selfTest" | "flashing" | "diagnostics";
      label: string;
      keywords: string;
      icon: typeof SlidersHorizontal;
    }> = [
      {
        id: "general",
        label: t("settings.category.general"),
        keywords: `${t("settings.appearance")} ${t("settings.theme")} ${t("settings.language")} ${t("settings.data")} ${t("settings.storage")} ${t("settings.backup")} performance 性能 主题 语言 备份 数据 存储`,
        icon: SlidersHorizontal,
      },
      {
        id: "selfTest",
        label: t("settings.category.selfTest"),
        keywords: `${t("settings.recordTags")} ${t("settings.xlsx")} gms drm cdd 标签 导出 表格`,
        icon: ClipboardList,
      },
    ];
    if (isDesktop) {
      items.push({
        id: "flashing",
        label: t("settings.category.flashing"),
        keywords: `${t("flashTools.title")} ${t("flashDownloader.title")} ${t("flashCache.title")} ${t("flash.title")} 刷写 工具 下载 缓存 固件`,
        icon: Zap,
      });
    }
    items.push({
      id: "diagnostics",
      label: t("settings.category.diagnostics"),
      keywords: `${t("logSettings.title")} ${t("settings.about")} ${t("settings.version")} 日志 诊断 关于 版本 更新`,
      icon: Activity,
    });
    return items;
  }, [isDesktop]);
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleCategoryIds = useMemo(() => {
    if (!normalizedQuery) return new Set([activeCategory]);
    return new Set(
      categories
        .filter((item) =>
          `${item.label} ${item.keywords}`
            .toLowerCase()
            .includes(normalizedQuery),
        )
        .map((item) => item.id),
    );
  }, [activeCategory, categories, normalizedQuery]);
  const showCategory = (
    id: "general" | "selfTest" | "flashing" | "diagnostics",
  ) => visibleCategoryIds.has(id);

  async function handleExportBackup() {
    setBackupAction("export");
    setBackupStatus("");
    try {
      const res = await exportSelfTestBackup(language);
      if (res) {
        const message = t("settings.backupExported", {
          records: res.records,
          reviews: res.reviews,
          path: res.path,
        });
        setBackupStatus(message);
        toast.success(message, {
          timeout: 5000,
          action: desktop()
            ? {
                label: t("settings.reveal"),
                onClick: () => void revealPath(res.path),
              }
            : undefined,
        });
      }
    } catch (error) {
      const message = t("settings.backupFailed", {
        message: formatErrorMessage(error),
      });
      setBackupStatus(message);
      toast.error(message);
    } finally {
      setBackupAction(null);
    }
  }

  async function handleImportBackup() {
    setBackupAction("import");
    setBackupStatus("");
    try {
      const res = await importSelfTestBackup(language, backupOverwrite);
      if (res) {
        const message = formatBackupImportMessage(res);
        setBackupStatus(message);
        toast.success(message, {
          timeout: 5000,
          action: desktop()
            ? {
                label: t("settings.reveal"),
                onClick: () => void revealPath(res.path),
              }
            : undefined,
        });
        if (res.imported > 0) {
          onBackupImported?.();
        }
      }
    } catch (error) {
      const message = t("settings.backupFailed", {
        message: formatErrorMessage(error),
      });
      setBackupStatus(message);
      toast.error(message);
    } finally {
      setBackupAction(null);
    }
  }

  async function handleImportCts() {
    setBackupAction("importCts");
    setBackupStatus("");
    try {
      const record = await importCtsDeviceInfo(language);
      if (record) {
        const message = t("settings.ctsImported", {
          name: record.name,
          props: Object.keys(record.cdd_props ?? {}).length,
        });
        setBackupStatus(message);
        toast.success(message, { timeout: 5000 });
        onBackupImported?.();
      }
    } catch (error) {
      const message = t("settings.backupFailed", {
        message: formatErrorMessage(error),
      });
      setBackupStatus(message);
      toast.error(message);
    } finally {
      setBackupAction(null);
    }
  }

  useEffect(() => {
    if (!open) {
      setBackupStatus("");
      setSearchQuery("");
      return;
    }
    if (focusGroup && isDesktop) {
      setActiveCategory("flashing");
    }
    if (!isDesktop) return;
    let active = true;
    setLoadingStorage(true);
    selfTestStorage()
      .then((path) => {
        if (active) setStorage(path);
      })
      .catch((error) => {
        if (active) setStorage("");
        void appendAppLog(
          "WARN",
          "settings",
          `storage_lookup_failed: ${formatErrorMessage(error)}`,
        );
      })
      .finally(() => {
        if (active) setLoadingStorage(false);
      });
    return () => {
      active = false;
    };
  }, [focusGroup, isDesktop, open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="settings-dialog app-settings-dialog">
        <DialogHeader>
          <DialogTitle className="workspace-dialog-title">
            {t("settings.title")}
          </DialogTitle>
          <DialogDescription>{t("settings.description")}</DialogDescription>
        </DialogHeader>

        <div className="settings-shell">
          <aside className="settings-nav" aria-label={t("settings.title")}>
            <div className="settings-nav-search">
              <Search size={13} aria-hidden="true" />
              <SearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder={t("settings.searchPlaceholder", {
                  defaultValue: "搜索设置…",
                })}
                ariaLabel={t("settings.searchPlaceholder", {
                  defaultValue: "搜索设置…",
                })}
              />
            </div>
            <div className="settings-nav-brand">
              <span className="settings-nav-brand-name">SPM Self-Test</span>
              <span className="quiet text-xs">
                {buildInfo.version
                  ? `v${buildInfo.version.replace(/^v/i, "")}`
                  : "—"}
              </span>
            </div>
            <nav className="settings-nav-list">
              {categories.map((item) => {
                const Icon = item.icon;
                const active = !normalizedQuery && activeCategory === item.id;
                return (
                  <Button
                    key={item.id}
                    variant="plain"
                    size="plain"
                    type="button"
                    aria-current={active ? "page" : undefined}
                    className={`settings-nav-item${active ? " is-active" : ""}`}
                    onClick={() => {
                      setSearchQuery("");
                      setActiveCategory(item.id);
                    }}
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span className="truncate">{item.label}</span>
                  </Button>
                );
              })}
            </nav>
          </aside>

          <div className="settings-pane">
            <div className="settings-groups">
              {(showCategory("general") ||
                showCategory("diagnostics") ||
                Boolean(normalizedQuery)) &&
              (update.enabled ||
                update.availableVersion ||
                update.status === "restartRequired") ? (
                <UpdateSettings
                  update={update}
                  collecting={collecting}
                  version={version}
                  channel={updateChannel}
                  onChannelChange={onUpdateChannel}
                />
              ) : null}

              {visibleCategoryIds.size === 0 ? (
                <p className="quiet py-8 text-center text-sm">
                  {t("settings.searchEmpty", {
                    defaultValue: "没有匹配的设置项",
                  })}
                </p>
              ) : null}

              {showCategory("general") ? (
                <section
                  className="settings-category"
                  aria-labelledby="settings-cat-general"
                >
                  <h3
                    id="settings-cat-general"
                    className="settings-category-heading"
                  >
                    {t("settings.category.general")}
                  </h3>
                  <SettingsGroup defaultOpen title={t("settings.appearance")}>
                    <div className="settings-row">
                      <span>
                        <SunMoon aria-hidden="true" size={14} />{" "}
                        {t("settings.theme")}
                      </span>
                      <div className="settings-actions">
                        <Button
                          variant={theme === "light" ? "secondary" : "outline"}
                          size="sm"
                          aria-pressed={theme === "light"}
                          onClick={() => onTheme("light")}
                        >
                          {t("settings.theme.light")}
                        </Button>
                        <Button
                          variant={theme === "dark" ? "secondary" : "outline"}
                          size="sm"
                          aria-pressed={theme === "dark"}
                          onClick={() => onTheme("dark")}
                        >
                          {t("settings.theme.dark")}
                        </Button>
                      </div>
                    </div>
                    <div className="settings-row">
                      <span>
                        <Languages aria-hidden="true" size={14} />{" "}
                        {t("settings.language")}
                      </span>
                      <div className="settings-actions">
                        <Button
                          variant={
                            language === "zh-CN" ? "secondary" : "outline"
                          }
                          size="sm"
                          aria-pressed={language === "zh-CN"}
                          onClick={() => onLanguage("zh-CN")}
                        >
                          {t("language.zh")}
                        </Button>
                        <Button
                          variant={language === "en" ? "secondary" : "outline"}
                          size="sm"
                          aria-pressed={language === "en"}
                          onClick={() => onLanguage("en")}
                        >
                          {t("language.en")}
                        </Button>
                      </div>
                    </div>
                    <div className="settings-row">
                      <span>
                        <Gauge aria-hidden="true" size={14} />{" "}
                        {t("settings.perfMode", {
                          defaultValue: "Performance mode",
                        })}
                      </span>
                      <div className="settings-path">
                        <div className="settings-actions">
                          {(["auto", "low", "normal"] as const).map(
                            (option) => (
                              <Button
                                key={option}
                                variant={
                                  perfMode === option ? "secondary" : "outline"
                                }
                                size="sm"
                                aria-pressed={perfMode === option}
                                onClick={() =>
                                  onPreferencesChange({ perfMode: option })
                                }
                              >
                                {t(`settings.perfMode.${option}`, {
                                  defaultValue:
                                    option === "auto"
                                      ? "Auto"
                                      : option === "low"
                                        ? "Low-performance"
                                        : "Standard",
                                })}
                              </Button>
                            ),
                          )}
                        </div>
                        {perfProfile ? (
                          <p className="quiet settings-note text-xs">
                            {[
                              t(`settings.perfMode.tier.${perfTier}`, {
                                defaultValue:
                                  perfTier === "low"
                                    ? "Active: Low-performance"
                                    : perfTier === "high"
                                      ? "Active: High"
                                      : "Active: Standard",
                              }),
                              perfProfile.logicalCores > 0
                                ? t("settings.perfMode.cores", {
                                    count: perfProfile.logicalCores,
                                    defaultValue: `${perfProfile.logicalCores} threads`,
                                  })
                                : null,
                              perfProfile.totalRamMb > 0
                                ? t("settings.perfMode.ram", {
                                    gb: Math.max(
                                      1,
                                      Math.round(perfProfile.totalRamMb / 1024),
                                    ),
                                    defaultValue: `${Math.max(1, Math.round(perfProfile.totalRamMb / 1024))} GB RAM`,
                                  })
                                : null,
                              perfProfile.diskHasSeekPenalty === true
                                ? t("settings.perfMode.hdd", {
                                    defaultValue: "HDD",
                                  })
                                : perfProfile.diskHasSeekPenalty === false
                                  ? t("settings.perfMode.ssd", {
                                      defaultValue: "SSD",
                                    })
                                  : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </SettingsGroup>

                  <SettingsGroup defaultOpen title={t("settings.data")}>
                    <div className="settings-row settings-storage-row">
                      <span>{t("settings.storage")}</span>
                      <div className="settings-path">
                        <code title={storage || undefined}>
                          {loadingStorage ? "…" : storage ? storage : "—"}
                        </code>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!storage || !desktop()}
                          onClick={() =>
                            runShellAction(
                              "reveal-storage",
                              () => revealPath(storage),
                              (msg) => toast.error(msg),
                            )
                          }
                        >
                          {loadingStorage ? (
                            <Spinner aria-hidden="true" />
                          ) : (
                            <FolderOpen aria-hidden="true" />
                          )}
                          {t("settings.reveal")}
                        </Button>
                      </div>
                    </div>
                    <div className="settings-row">
                      <span>{t("settings.backup")}</span>
                      <div className="settings-path">
                        <div className="settings-actions">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={
                              backupAction !== null || collecting || !desktop()
                            }
                            onClick={() => void handleExportBackup()}
                          >
                            {backupAction === "export" ? (
                              <Spinner aria-hidden="true" />
                            ) : (
                              <Download aria-hidden="true" />
                            )}
                            {t("settings.backupExport")}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={
                              backupAction !== null || collecting || !desktop()
                            }
                            onClick={() => void handleImportBackup()}
                          >
                            {backupAction === "import" ? (
                              <Spinner aria-hidden="true" />
                            ) : (
                              <Upload aria-hidden="true" />
                            )}
                            {t("settings.backupImport")}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={
                              backupAction !== null || collecting || !desktop()
                            }
                            onClick={() => void handleImportCts()}
                          >
                            {backupAction === "importCts" ? (
                              <Spinner aria-hidden="true" />
                            ) : (
                              <Upload aria-hidden="true" />
                            )}
                            {t("settings.ctsImport")}
                          </Button>
                        </div>
                        <label className="settings-check">
                          <Checkbox
                            checked={backupOverwrite}
                            disabled={backupAction !== null || !desktop()}
                            onCheckedChange={(checked) =>
                              setBackupOverwrite(checked === true)
                            }
                          />
                          <span>{t("settings.backupOverwrite")}</span>
                        </label>
                      </div>
                    </div>
                    <p
                      className={
                        backupStatus
                          ? "quiet settings-note break-all"
                          : "visually-hidden"
                      }
                      role="status"
                      aria-live="polite"
                    >
                      {backupStatus}
                    </p>
                    <p className="quiet settings-note">
                      {t("settings.shared")}
                    </p>
                  </SettingsGroup>
                </section>
              ) : null}

              {showCategory("selfTest") ? (
                <section
                  className="settings-category"
                  aria-labelledby="settings-cat-selftest"
                >
                  <h3
                    id="settings-cat-selftest"
                    className="settings-category-heading"
                  >
                    {t("settings.category.selfTest")}
                  </h3>
                  <SettingsGroup defaultOpen title={t("settings.recordTags")}>
                    <div className="settings-record-tags">
                      {RECORD_TAGS.map((key) => (
                        <label className="settings-check" key={key}>
                          <Checkbox
                            checked={recordTags[key]}
                            onCheckedChange={(checked) =>
                              onPreferencesChange({
                                recordTags: {
                                  ...recordTags,
                                  [key]: checked === true,
                                },
                              })
                            }
                          />
                          <span>{t(`settings.recordTags.${key}`)}</span>
                        </label>
                      ))}
                    </div>
                  </SettingsGroup>

                  <SettingsGroup defaultOpen title={t("settings.xlsx")}>
                    <XlsxSettings
                      value={xlsx}
                      onSave={(value) => onPreferencesChange({ xlsx: value })}
                    />
                  </SettingsGroup>
                </section>
              ) : null}

              {desktop() && showCategory("flashing") ? (
                <section
                  className="settings-category"
                  aria-labelledby="settings-cat-flashing"
                >
                  <h3
                    id="settings-cat-flashing"
                    className="settings-category-heading"
                  >
                    {t("settings.category.flashing")}
                  </h3>
                  <SettingsGroup
                    defaultOpen
                    focusOnOpen={open && focusGroup === "tools"}
                    title={t("flashTools.title")}
                  >
                    <FlashToolsPanel
                      toolsRevision={toolsRevision}
                      disabled={collecting}
                    />
                  </SettingsGroup>
                  <SettingsGroup
                    focusOnOpen={open && focusGroup === "download"}
                    title={t("flashDownloader.title")}
                  >
                    <DownloaderSettingsPanel disabled={collecting} />
                  </SettingsGroup>
                  <SettingsGroup
                    focusOnOpen={open && focusGroup === "cache"}
                    title={t("flashCache.title")}
                  >
                    <FirmwareCachePanel
                      disabled={collecting}
                      onUsePath={
                        onOpenDirectFlash
                          ? (cachedPath) => onOpenDirectFlash(cachedPath)
                          : undefined
                      }
                    />
                  </SettingsGroup>
                  <FlashSettings
                    language={language}
                    collecting={collecting}
                    onOpenDirectFlash={onOpenDirectFlash}
                  />
                </section>
              ) : null}

              {showCategory("diagnostics") ? (
                <section
                  className="settings-category"
                  aria-labelledby="settings-cat-diagnostics"
                >
                  <h3
                    id="settings-cat-diagnostics"
                    className="settings-category-heading"
                  >
                    {t("settings.category.diagnostics")}
                  </h3>
                  {desktop() ? (
                    <SettingsGroup defaultOpen title={t("logSettings.title")}>
                      <LogSettingsPanel disabled={collecting} />
                    </SettingsGroup>
                  ) : null}

                  <SettingsGroup defaultOpen title={t("settings.about")}>
                    {(() => {
                      const buildInfo = parseAppBuildInfo(version);
                      const channelLabel = t(
                        buildInfo.isDevBuild
                          ? "settings.update.channelDev"
                          : "settings.update.channelStable",
                      );
                      return (
                        <div className="settings-row">
                          <span>{t("settings.version")}</span>
                          <span className="settings-version">
                            {buildInfo.version
                              ? `v${buildInfo.version.replace(/^v/i, "")} · ${channelLabel}`
                              : "—"}
                            {buildInfo.gitBuild ? (
                              <span className="quiet">
                                {" "}
                                · {buildInfo.gitBuild}
                              </span>
                            ) : null}
                          </span>
                        </div>
                      );
                    })()}
                    <div className="settings-row">
                      <span>{t("settings.update.aboutChannel")}</span>
                      <span className="settings-version">
                        {t(
                          updateChannel === "dev"
                            ? "settings.update.channelDev"
                            : "settings.update.channelStable",
                        )}
                      </span>
                    </div>
                    <div className="settings-row">
                      <span>{t("settings.openSource")}</span>
                      <div className="settings-actions">
                        <a
                          className="settings-project-link"
                          href={`${SOURCE_REPOSITORY}/releases`}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(event) => {
                            if (!desktop()) return;
                            event.preventDefault();
                            runShellAction(
                              "open-releases",
                              openReleases,
                              (msg) => toast.error(msg),
                            );
                          }}
                        >
                          {t("settings.update.changelogLink")}
                          <ExternalLink aria-hidden="true" size={13} />
                        </a>
                        <a
                          className="settings-project-link"
                          href={SOURCE_REPOSITORY}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(event) => {
                            if (!desktop()) return;
                            event.preventDefault();
                            runShellAction(
                              "open-repository",
                              openRepository,
                              (msg) => toast.error(msg),
                            );
                          }}
                        >
                          {t("settings.repository")}
                          <ExternalLink aria-hidden="true" size={13} />
                        </a>
                        <span className="quiet">Apache-2.0</span>
                      </div>
                    </div>
                    <p className="quiet settings-note">
                      <Heart aria-hidden="true" size={13} />
                      {t("settings.madeWithLove")}
                    </p>
                  </SettingsGroup>
                </section>
              ) : null}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("settings.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
