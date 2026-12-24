import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";
import { appendAppLog, reportUiError } from "@/api/shell";
import { call, formatErrorMessage } from "@/api/transport";
import type { UpdateChannel } from "@/preferences";

export type UpdateCheckState =
  "upToDate" | "updateAvailable" | "aheadOfChannel";

type Update = {
  id: number;
  version: string;
  channel?: UpdateChannel;
  notes?: string | null;
  portable?: boolean;
  portableReplace?: boolean;
};

type UpdateCheckResult = {
  state: UpdateCheckState;
  channel: UpdateChannel;
  currentVersion: string;
  latestVersion?: string | null;
  latestPubDate?: string | null;
  notes?: string | null;
  releaseUrl?: string | null;
  promotedEquivalent?: boolean;
  update?: Update | null;
};

export type UpdateProgress = {
  stage: "downloading" | "verifying" | "staging" | "launching";
  downloaded: number;
  total?: number | null;
  bytesPerSec?: number | null;
  etaSeconds?: number | null;
};

type InstallOutcome = {
  mode: "installer" | "portable" | "inPlace";
  installerPath?: string | null;
  launched: boolean;
};

type UpdateStatus =
  | "idle"
  | "checking"
  | "current"
  | "checkFailed"
  | "installing"
  | "launching"
  | "manualInstall"
  | "installFailed"
  | "restartRequired";

export function useDesktopUpdate(channel: UpdateChannel = "stable") {
  const enabled = import.meta.env.PROD && isTauri();
  const [status, setStatus] = useState<UpdateStatus>("idle");
  const [checkState, setCheckState] = useState<UpdateCheckState | null>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const [latestPubDate, setLatestPubDate] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const [releaseUrl, setReleaseUrl] = useState<string | null>(null);
  const [promotedEquivalent, setPromotedEquivalent] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [installerPath, setInstallerPath] = useState<string | null>(null);
  const [restartError, setRestartError] = useState("");
  const installing = useRef(false);
  const checkSeqRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    const safeUnlisten = (fn: (() => void) | undefined) => {
      if (!fn) return;
      try {
        fn();
      } catch {}
    };
    void listen<UpdateProgress>("desktop-update-progress", (event) => {
      if (active) setProgress(event.payload);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else safeUnlisten(fn);
      })
      .catch((error) => {
        void appendAppLog(
          "WARN",
          "updater",
          `progress_listen_failed: ${formatErrorMessage(error)}`,
        );
      });
    return () => {
      active = false;
      safeUnlisten(unlisten);
    };
  }, [enabled]);

  const checkForUpdate = useCallback(
    async (overrideChannel?: UpdateChannel) => {
      if (!enabled || installing.current) return;
      const targetChannel = overrideChannel ?? channel;
      const seq = ++checkSeqRef.current;
      setStatus("checking");
      try {
        const raw = await call<UpdateCheckResult | Update | null>(
          "check_desktop_update",
          {
            channel: targetChannel,
          },
        );
        if (seq !== checkSeqRef.current) return;
        const normalized: UpdateCheckResult =
          raw && "state" in raw
            ? raw
            : {
                state: raw ? "updateAvailable" : "upToDate",
                channel: targetChannel,
                currentVersion: "",
                latestVersion: raw?.version ?? null,
                notes: raw?.notes ?? null,
                promotedEquivalent: false,
                update: raw ?? null,
              };
        const available = normalized.update ?? null;
        setUpdate(available);
        setCheckState(normalized.state);
        setLatestVersion(
          normalized.latestVersion ?? available?.version ?? null,
        );
        setLatestPubDate(normalized.latestPubDate ?? null);
        setNotes(normalized.notes ?? available?.notes ?? null);
        setReleaseUrl(normalized.releaseUrl ?? null);
        setPromotedEquivalent(Boolean(normalized.promotedEquivalent));
        setInstallerPath(null);
        setProgress(null);
        setStatus(available ? "idle" : "current");
      } catch (error) {
        void reportUiError("updater", error);
        if (seq !== checkSeqRef.current) return;
        setUpdate(null);
        setCheckState(null);
        setLatestVersion(null);
        setLatestPubDate(null);
        setNotes(null);
        setReleaseUrl(null);
        setPromotedEquivalent(false);
        setStatus("checkFailed");
      }
    },
    [enabled, channel],
  );

  useEffect(() => {
    void checkForUpdate();
  }, [checkForUpdate]);

  const install = async () => {
    if (!update || installing.current) return;
    installing.current = true;
    checkSeqRef.current += 1;
    setProgress(null);
    setStatus("installing");
    try {
      const outcome = await call<InstallOutcome | undefined>(
        "install_desktop_update",
        { id: update.id },
      );
      setUpdate(null);
      if (outcome?.mode === "installer" || outcome?.mode === "portable") {
        setInstallerPath(outcome.installerPath ?? null);
        setStatus(outcome.launched ? "launching" : "manualInstall");
        return;
      }
      setStatus("restartRequired");
      setRestartError("");
      await relaunch().catch((error) => {
        const message = formatErrorMessage(error);
        setRestartError(message);
        void appendAppLog("ERROR", "updater", `relaunch_failed: ${message}`);
      });
    } catch (error) {
      void reportUiError("updater", error);
      setProgress(null);
      setStatus("installFailed");
    } finally {
      installing.current = false;
    }
  };

  return {
    enabled,
    status,
    checkState,
    channel,
    availableVersion: update?.version,
    availableChannel: update?.channel,
    latestVersion,
    latestPubDate,
    notes,
    releaseUrl,
    promotedEquivalent,
    portable: Boolean(update?.portable),
    portableReplace: Boolean(update?.portableReplace),
    progress,
    installerPath,
    restartError,
    checkForUpdate,
    install,
  };
}
