import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FolderOpen, Save, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  exportDiagnosticBundle,
  getLogOverview,
  pruneFlashLogsNow,
  revealPath,
  runShellAction,
  updateLogConfig,
  type LogConfig,
  type LogOverview,
} from "@/api/shell";
import { desktop, formatErrorMessage } from "@/api/transport";
import { locale } from "@/i18n";
import { formatLocaleNumber } from "@/lib/format";
import { formatBytes } from "@/selftest/flash-i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { useAsyncAction } from "@/hooks/useAsyncAction";

type DraftFields = Record<keyof LogConfig, string>;

const LIMITS: Record<keyof LogConfig, { min: number; max: number }> = {
  maxFlashLogFiles: { min: 10, max: 500 },
  maxFlashLogDays: { min: 1, max: 365 },
  maxFlashLogMb: { min: 10, max: 500 },
  maxAppLogMb: { min: 1, max: 20 },
};

const FIELD_KEYS: Array<keyof LogConfig> = [
  "maxFlashLogFiles",
  "maxFlashLogDays",
  "maxFlashLogMb",
  "maxAppLogMb",
];

function configToDraft(config: LogConfig): DraftFields {
  return {
    maxFlashLogFiles: String(config.maxFlashLogFiles),
    maxFlashLogDays: String(config.maxFlashLogDays),
    maxFlashLogMb: String(config.maxFlashLogMb),
    maxAppLogMb: String(config.maxAppLogMb),
  };
}

function parseField(raw: string, range: { min: number; max: number }) {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < range.min || num > range.max) {
    return null;
  }
  return num;
}

export function LogSettingsPanel({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const toast = useToast();
  const containerRef = useRef<HTMLDivElement>(null);
  const loadedOnceRef = useRef(false);
  const loadSeqRef = useRef(0);
  const dirtyRef = useRef(false);
  const prevDisabledRef = useRef(Boolean(disabled));
  const [overview, setOverview] = useState<LogOverview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<DraftFields>(() =>
    configToDraft({
      maxFlashLogFiles: 100,
      maxFlashLogDays: 30,
      maxFlashLogMb: 50,
      maxAppLogMb: 2,
    }),
  );
  const formatErr = useCallback(
    (error: unknown) => {
      const msg = formatErrorMessage(error);
      toast.error(msg);
      return msg;
    },
    [toast],
  );
  const {
    busy,
    status: actionError,
    setStatus: setActionError,
    run,
  } = useAsyncAction(formatErr);

  const load = useCallback(
    async (options?: { preserveDirtyDraft?: boolean }) => {
      if (!desktop()) return;
      const seq = ++loadSeqRef.current;
      loadedOnceRef.current = true;
      setLoading(true);
      setLoadError("");
      try {
        const next = await getLogOverview();
        if (seq !== loadSeqRef.current) return;
        setOverview(next);
        if (!options?.preserveDirtyDraft || !dirtyRef.current) {
          setDraft(configToDraft(next.config));
        }
      } catch (error) {
        if (seq !== loadSeqRef.current) return;
        setLoadError(formatErrorMessage(error));
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const details = containerRef.current?.closest("details");
    if (!details) {
      void load();
      return;
    }
    const sync = () => {
      if (details.open && !loadedOnceRef.current) {
        void load();
      }
    };
    sync();
    details.addEventListener("toggle", sync);
    return () => {
      details.removeEventListener("toggle", sync);
    };
  }, [load]);

  useEffect(() => {
    const wasDisabled = prevDisabledRef.current;
    prevDisabledRef.current = Boolean(disabled);
    if (wasDisabled && !disabled && loadedOnceRef.current) {
      void load({ preserveDirtyDraft: true });
    }
  }, [disabled, load]);

  const parsed = useMemo(() => {
    const result: Partial<LogConfig> = {};
    const errors: Partial<Record<keyof LogConfig, string>> = {};
    for (const key of FIELD_KEYS) {
      const value = parseField(draft[key], LIMITS[key]);
      if (value === null) {
        errors[key] = t("logSettings.invalidRange", LIMITS[key]);
      } else {
        result[key] = value;
      }
    }
    return {
      valid: Object.keys(errors).length === 0,
      errors,
      config: result as LogConfig,
    };
  }, [draft, t]);

  const dirty = useMemo(() => {
    if (!overview) return false;
    return FIELD_KEYS.some((key) => {
      const value = parseField(draft[key], LIMITS[key]);
      if (value !== null) {
        return value !== overview.config[key];
      }
      return draft[key].trim() !== String(overview.config[key]);
    });
  }, [draft, overview]);
  dirtyRef.current = dirty;

  async function handleSave() {
    if (!parsed.valid || !dirty) return;
    await run(async () => {
      const next = await updateLogConfig(parsed.config);
      setOverview(next);
      setDraft(configToDraft(next.config));
      toast.success(t("logSettings.saved"));
    });
  }

  async function handlePrune() {
    await run(async () => {
      const result = await pruneFlashLogsNow();
      setOverview(result.overview);
      const totalDeleted =
        (result.deletedCount ?? 0) + (result.deletedVendorCount ?? 0);
      toast.success(
        totalDeleted > 0
          ? t("logSettings.prunedCount", {
              count: formatLocaleNumber(totalDeleted),
            })
          : t("logSettings.prunedNone"),
      );
    });
  }

  async function handleExportBundle() {
    await run(async () => {
      try {
        const result = await exportDiagnosticBundle({ locale: locale() });
        if (!result) return;
        toast.success(
          t("logSettings.exportedBundle", {
            count: formatLocaleNumber(result.includedFiles),
            size: formatBytes(result.sizeBytes),
          }),
          {
            description: result.path,
            timeout: 5000,
            action: {
              label: t("settings.reveal"),
              onClick: () =>
                runShellAction(
                  "reveal-bundle",
                  () => revealPath(result.path),
                  (msg) => toast.error(msg),
                ),
            },
          },
        );
      } catch (error) {
        throw new Error(
          t("logSettings.exportBundleFailed", {
            message: formatErrorMessage(error),
          }),
          { cause: error },
        );
      }
    });
  }

  const effectiveDisabled = Boolean(disabled) || busy;
  const fieldLabels: Record<keyof LogConfig, string> = {
    maxFlashLogFiles: t("logSettings.maxFlashFiles"),
    maxFlashLogDays: t("logSettings.maxFlashDays"),
    maxFlashLogMb: t("logSettings.maxFlashMb"),
    maxAppLogMb: t("logSettings.maxAppMb"),
  };

  if (!overview) {
    return (
      <div ref={containerRef} className="grid gap-2 text-xs">
        {loadError ? (
          <div role="alert" className="grid gap-2">
            <p className="text-destructive">
              {t("logSettings.loadFailed", { message: loadError })}
            </p>
            <div>
              <Button
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => void load()}
              >
                {t("logSettings.retry")}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-muted-foreground">{t("logSettings.loading")}</p>
        )}
      </div>
    );
  }

  const backupBytes = overview.appLogBackupBytes ?? 0;
  const otherBytes = overview.otherFlashLogBytes ?? 0;
  const vendorCount = overview.vendorLogCount ?? 0;
  const vendorBytes = overview.vendorLogBytes ?? 0;

  return (
    <div ref={containerRef} className="grid gap-3 text-xs">
      <div className="grid gap-0.5 text-muted-foreground">
        <p>
          {t("logSettings.summary", {
            count: formatLocaleNumber(overview.flashLogCount),
            flashSize: formatBytes(overview.flashLogBytes),
            appSize: formatBytes(overview.appLogBytes),
          })}
        </p>
        {backupBytes > 0 ? (
          <p>
            {t("logSettings.backupSummary", { size: formatBytes(backupBytes) })}
          </p>
        ) : null}
        {vendorCount > 0 || vendorBytes > 0 ? (
          <p>
            {t("logSettings.vendorSummary", {
              count: formatLocaleNumber(vendorCount),
              size: formatBytes(vendorBytes),
            })}
          </p>
        ) : null}
        {otherBytes > 0 ? (
          <p>
            {t("logSettings.otherSummary", { size: formatBytes(otherBytes) })}
          </p>
        ) : null}
      </div>

      {actionError ? (
        <p role="alert" className="text-destructive">
          {actionError}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {FIELD_KEYS.map((key) => {
          const range = LIMITS[key];
          const fieldError = parsed.errors[key];
          return (
            <label key={key} className="grid gap-1">
              <span className="text-muted-foreground">{fieldLabels[key]}</span>
              <Input
                type="number"
                inputMode="numeric"
                step={1}
                min={range.min}
                max={range.max}
                disabled={effectiveDisabled}
                aria-invalid={Boolean(fieldError) || undefined}
                value={draft[key]}
                onChange={(event) => {
                  setActionError("");
                  setDraft((current) => ({
                    ...current,
                    [key]: event.target.value,
                  }));
                }}
              />
              {fieldError ? (
                <span role="alert" className="text-destructive">
                  {fieldError}
                </span>
              ) : null}
            </label>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={effectiveDisabled || !dirty || !parsed.valid}
          onClick={() => void handleSave()}
        >
          <Save aria-hidden="true" size={14} />
          {t("logSettings.save")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={effectiveDisabled}
          onClick={() => void handlePrune()}
        >
          <Trash2 aria-hidden="true" size={14} />
          {t("logSettings.pruneNow")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={effectiveDisabled}
          onClick={() => void handleExportBundle()}
        >
          <Download aria-hidden="true" size={14} />
          {t("logSettings.exportBundle")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            runShellAction(
              "reveal-flash-logs",
              () => revealPath(overview.flashLogDir),
              (msg) => toast.error(msg),
            )
          }
        >
          <FolderOpen aria-hidden="true" size={14} />
          {t("logSettings.openFlashDir")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            runShellAction(
              "reveal-app-log",
              () => revealPath(overview.appLogPath),
              (msg) => toast.error(msg),
            )
          }
        >
          <FolderOpen aria-hidden="true" size={14} />
          {t("settings.openAppLog")}
        </Button>
      </div>
    </div>
  );
}
