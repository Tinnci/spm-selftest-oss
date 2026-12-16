import { useEffect, useSyncExternalStore } from "react";
import { Download, FolderOpen, Plus, Zap } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { type FlashToolKind, type FlashToolsOverview } from "@/api/flash";
import { call } from "@/api/transport";
import { locale, t } from "@/i18n";
import { useAsyncAction } from "@/hooks/useAsyncAction";
import { Button } from "@/components/ui/button";

import { useToast, type ToastApi } from "@/components/ui/toast";
import { compactPath } from "@/selftest/path";

const windows = navigator.platform.startsWith("Win");
const savedDirs = new Set<string>();
const changes = new EventTarget();
function subscribe(update: () => void) {
  changes.addEventListener("change", update);
  return () => changes.removeEventListener("change", update);
}

const directoryKey = (path: string) => {
  const dir = windows ? path.replaceAll("\\", "/").toLowerCase() : path;
  return dir.slice(0, dir.lastIndexOf("/"));
};
const pending = new Set<string>();
const notified = new Set<string>();
async function addDirectory(
  kind: FlashToolKind,
  path: string,
  toast: ToastApi,
) {
  const key = directoryKey(path);
  if (savedDirs.has(key) || pending.has(key)) return;
  pending.add(key);
  try {
    const confirmed = await call<boolean>("add_tool_to_path", {
      kind,
      path,
      zh: locale() === "zh-CN",
    });
    if (confirmed) {
      savedDirs.add(key);
      changes.dispatchEvent(new Event("change"));
      toast.success(
        t(windows ? "toolSetup.savedWindows" : "toolSetup.savedUnix"),
      );
    }
  } finally {
    pending.delete(key);
  }
}

export function notifyToolScan(
  toast: ToastApi,
  overview: FlashToolsOverview,
  open?: () => void,
  passive = false,
) {
  const matches = overview.tools.filter(
    (item) =>
      item.valid &&
      item.path &&
      overview.missingFromPath?.includes(item.kind) &&
      !savedDirs.has(directoryKey(item.path)),
  );
  if (
    matches.length &&
    passive &&
    matches.every((item) => item.path && notified.has(directoryKey(item.path)))
  )
    return;
  if (!matches.length) {
    if (
      overview.tools.some(
        (item) =>
          !item.valid && (item.kind === "adb" || item.kind === "fastboot"),
      )
    ) {
      if (passive && notified.has("missing")) return;
      notified.add("missing");
      toast.warning(t("toolSetup.missing"), {
        timeout: 7000,
        action: open
          ? { label: t("toolSetup.open"), onClick: open }
          : undefined,
      });
    }
    return;
  }
  for (const item of matches)
    if (item.path) notified.add(directoryKey(item.path));
  notifyOutsidePath(toast, matches, open);
}
function notifyOutsidePath(
  toast: ToastApi,
  matches: { kind: FlashToolKind; path: string | null }[],
  open?: () => void,
) {
  const { kind, path } = matches[0];
  if (!path) return;
  const single = matches.every(
    (item) => item.path && directoryKey(item.path) === directoryKey(path),
  );
  toast.info(
    t("flashTools.outsidePath", {
      tools: matches.map((m) => t(`flashTools.kind.${m.kind}`)).join(", "),
    }),
    {
      timeout: 8000,
      description: single ? compactPath(path, 44) : undefined,
      action: single
        ? {
            label: t("toolSetup.add"),
            onClick: () =>
              void addDirectory(kind, path, toast).catch((error) =>
                toast.error(t("toolSetup.failed", { error: String(error) })),
              ),
          }
        : open
          ? { label: t("toolSetup.open"), onClick: open }
          : undefined,
    },
  );
}

export function PathAction({
  kind,
  path,
  disabled,
  showPath = false,
}: {
  kind: FlashToolKind;
  path: string;
  disabled?: boolean;
  showPath?: boolean;
}) {
  const { busy, status, run } = useAsyncAction();
  const toast = useToast();
  const key = directoryKey(path);
  const saved = useSyncExternalStore(subscribe, () => savedDirs.has(key));
  const add = () => run(() => addDirectory(kind, path, toast));
  useEffect(() => {
    if (!showPath || disabled || saved || notified.has(key)) return;
    notified.add(key);
    notifyOutsidePath(toast, [{ kind, path }]);
  }, [disabled, key, kind, path, saved, showPath, toast]);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5">
      <span role="status">
        {saved
          ? t(windows ? "toolSetup.savedWindows" : "toolSetup.savedUnix")
          : t("flashTools.outsidePath", {
              tools: t(`flashTools.kind.${kind}`),
            })}
      </span>
      {!saved && (
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || busy}
          onClick={() => void add()}
        >
          <Plus aria-hidden="true" />
          {t("toolSetup.add")}
        </Button>
      )}
      {showPath && (
        <code className="basis-full select-text break-all text-muted-foreground">
          {path}
        </code>
      )}
      {status && (
        <p role="alert" className="basis-full break-all text-destructive">
          {status === "invalid_tool_directory"
            ? t("toolSetup.invalid")
            : t("toolSetup.failed", { error: status })}
        </p>
      )}
    </div>
  );
}

export function PlatformToolsInstall({
  disabled,
  onConfigured,
}: {
  disabled?: boolean;
  onConfigured: (overview: FlashToolsOverview) => void;
}) {
  const { busy, status, run } = useAsyncAction();
  const download = (mirror: boolean) =>
    run(async () => {
      const host = mirror ? "redirector.gvt1.com/edgedl" : "dl.google.com";
      await openUrl(
        `https://${host}/android/repository/platform-tools-latest-${windows ? "windows" : "linux"}.zip`,
      );
    });
  const choose = () =>
    run(async () => {
      const overview = await call<FlashToolsOverview | null>(
        "pick_platform_tools",
      );
      if (overview) onConfigured(overview);
    });
  return (
    <div className="grid min-w-0 basis-full gap-1.5 rounded-md bg-muted px-3 py-2 text-xs leading-5">
      <strong>
        {t("toolSetup.install", { os: windows ? "Windows" : "Linux" })}
      </strong>
      <p>{t("toolSetup.instructions")}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || disabled}
          onClick={() => void download(false)}
        >
          <Download aria-hidden="true" />
          {t("toolSetup.official")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || disabled}
          onClick={() => void download(true)}
        >
          <Zap aria-hidden="true" />
          {t("toolSetup.mirror")}
        </Button>
        <Button
          size="sm"
          disabled={busy || disabled}
          onClick={() => void choose()}
        >
          <FolderOpen aria-hidden="true" />
          {t("toolSetup.choose")}
        </Button>
      </div>
      {status && (
        <p role="alert" className="break-all text-destructive">
          {status === "invalid_platform_tools"
            ? t("toolSetup.invalidFolder")
            : status}
        </p>
      )}
    </div>
  );
}

export function AdbSetup({
  path,
  disabled,
  onConfigured,
}: {
  path?: string;
  disabled: boolean;
  onConfigured: () => void;
}) {
  return path ? (
    <div className="min-w-0 basis-full rounded-md bg-muted px-3 py-2">
      <PathAction kind="adb" path={path} disabled={disabled} showPath />
    </div>
  ) : (
    <PlatformToolsInstall disabled={disabled} onConfigured={onConfigured} />
  );
}
