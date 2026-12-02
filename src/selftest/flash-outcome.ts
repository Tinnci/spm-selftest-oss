import type {
  DirectFlashResult,
  FlashHistoryEntry,
  FlashOutcomeKind,
  FlashProgressEvent,
} from "@/api/flash";

export type AttemptKind =
  | "idle"
  | "running"
  | "port_not_detected"
  | "handshake_failed"
  | "cancelled"
  | "prewrite_blocked"
  | "write_unknown"
  | "failed"
  | "written";

export type ClassifiedFlashAttempt = {
  kind: AttemptKind;
  portLabel: string | null;
  waitSeconds: number | null;
  errorCode: string | null;
  logPath: string | null;
  isPreloader: boolean;
  activePhaseIndex: number;
};

export function extractLogPathFromError(
  text: string | null | undefined,
): string | null {
  if (!text) return null;
  const idx = text.lastIndexOf("Log: ");
  if (idx < 0) return null;
  const candidate = text.slice(idx + 5).trim();
  return candidate.length > 0 ? candidate : null;
}

export function stripLogPathSuffix(text: string): string {
  const idx = text.lastIndexOf("Log: ");
  if (idx < 0) return text.trim();
  return text
    .slice(0, idx)
    .replace(/[.\s]+$/, "")
    .trim();
}

export function extractErrorCode(text: string): string | null {
  const hexMatch = text.match(/0x[0-9a-fA-F]{6,8}/);
  if (hexMatch) {
    return `0x${hexMatch[0].slice(2).toUpperCase()}`;
  }
  const tokenMatch = text.match(/\b(?:S_BROM|STATUS)_[A-Z0-9_]+\b/);
  if (tokenMatch) return tokenMatch[0];
  const ubMatch = text.match(/\bUB\d{4}\b/);
  return ubMatch ? ubMatch[0] : null;
}

export function extractPortLabel(
  port: number | null | undefined,
  text?: string | null,
): string | null {
  if (typeof port === "number" && Number.isFinite(port) && port > 0) {
    return `COM${port}`;
  }
  if (text) {
    const match = text.match(/\bCOM\d+\b/i);
    if (match) return match[0].toUpperCase();
  }
  return null;
}

export function extractWaitSeconds(text: string): number | null {
  const afterMatch = text.match(/\bafter\s+(\d+)\s*s\b/i);
  if (afterMatch) return Number(afterMatch[1]);
  const waitedMatch = text.match(/\bwaited\s+(\d+)\s*s\b/i);
  if (waitedMatch) return Number(waitedMatch[1]);
  return null;
}

function activePhaseForEvent(event: FlashProgressEvent): number {
  switch (event.stage) {
    case "resolving":
    case "staging":
    case "extracting":
    case "rebooting":
    case "waiting_port":
      return 0;
    case "flashing":
      return event.percent !== null ? 2 : 1;
    case "verifying":
      return 2;
    case "waiting_adb":
    case "done":
      return 3;
  }
}

export function classifyFlashAttempt(params: {
  flashing: boolean;
  stageEvent: FlashProgressEvent | null;
  result: DirectFlashResult | null;
  error: string | null;
  logs: string[];
  port: number | null;
  targetLabel?: string | null;
}): ClassifiedFlashAttempt {
  const combinedLogs = params.logs.join("\n");
  const combinedText = [params.error ?? "", combinedLogs]
    .filter(Boolean)
    .join("\n");
  const portLabel =
    extractPortLabel(params.result?.port ?? params.port, params.targetLabel) ??
    extractPortLabel(null, combinedText) ??
    extractPortLabel(null, params.stageEvent?.message);
  const errorCode = extractErrorCode(combinedText);
  const logPath =
    params.result?.logPath ?? extractLogPathFromError(params.error);

  if (params.flashing) {
    return {
      kind: "running",
      portLabel,
      waitSeconds: null,
      errorCode,
      logPath,
      isPreloader: /preloader/i.test(combinedText),
      activePhaseIndex: params.stageEvent
        ? activePhaseForEvent(params.stageEvent)
        : 0,
    };
  }

  if (params.result) {
    return {
      kind: "written",
      portLabel,
      waitSeconds: null,
      errorCode: null,
      logPath: params.result.logPath,
      isPreloader: false,
      activePhaseIndex: 3,
    };
  }

  if (params.error) {
    const lower = combinedText.toLowerCase();
    const isCancelled =
      lower.includes("staging cancelled by user") ||
      lower.includes("extraction cancelled by user") ||
      lower.includes("cancelled by user");
    if (isCancelled) {
      return {
        kind: "cancelled",
        portLabel,
        waitSeconds: null,
        errorCode: null,
        logPath,
        isPreloader: false,
        activePhaseIndex: 0,
      };
    }

    const isPortNotDetected =
      lower.includes("download port not detected") ||
      lower.includes("waiting for a download com port") ||
      lower.includes("waiting for fastboot device") ||
      lower.includes("unresolved download com port") ||
      lower.includes("search usb port timed out") ||
      lower.includes("failed to find usb port");
    if (isPortNotDetected) {
      return {
        kind: "port_not_detected",
        portLabel,
        waitSeconds: extractWaitSeconds(combinedText),
        errorCode,
        logPath,
        isPreloader: false,
        activePhaseIndex: 0,
      };
    }

    const isHandshakeFailed =
      lower.includes("handshake failed") ||
      lower.includes("0xc0010001") ||
      lower.includes("s_brom_") ||
      lower.includes("status_brom_") ||
      lower.includes("connect brom failed") ||
      (lower.includes("preloader") && lower.includes("fail"));
    if (isHandshakeFailed) {
      return {
        kind: "handshake_failed",
        portLabel,
        waitSeconds: null,
        errorCode,
        logPath,
        isPreloader: /preloader|brom|mtk_v5|mtk_v6|0xc0010001/i.test(
          combinedText,
        ),
        activePhaseIndex: 1,
      };
    }

    const isPrewriteBlocked =
      lower.includes("bootloader is locked") ||
      lower.includes("does not match expected") ||
      lower.includes("did not enter fastbootd") ||
      lower.includes("pac header checksum") ||
      lower.includes("pac data checksum") ||
      lower.includes("invalid or unsupported pac");
    if (isPrewriteBlocked) {
      return {
        kind: "prewrite_blocked",
        portLabel,
        waitSeconds: null,
        errorCode,
        logPath,
        isPreloader: false,
        activePhaseIndex: 0,
      };
    }

    if (lower.includes("write outcome unknown")) {
      return {
        kind: "write_unknown",
        portLabel,
        waitSeconds: null,
        errorCode,
        logPath,
        isPreloader: false,
        activePhaseIndex: 2,
      };
    }

    return {
      kind: "failed",
      portLabel,
      waitSeconds: null,
      errorCode,
      logPath,
      isPreloader: /preloader/i.test(combinedText),
      activePhaseIndex: 2,
    };
  }

  return {
    kind: "idle",
    portLabel,
    waitSeconds: null,
    errorCode: null,
    logPath: null,
    isPreloader: false,
    activePhaseIndex: 0,
  };
}

export function classifyHistoryOutcome(
  entry: FlashHistoryEntry,
): FlashOutcomeKind {
  if (entry.outcomeKind) {
    return entry.outcomeKind;
  }
  if (entry.status === "passed") {
    if (entry.adbReconnect === "unauthorized") {
      return "written_unauthorized";
    }
    if (entry.adbReconnect === "connected" || entry.serial) {
      return "written_verified";
    }
    return "written_unverified";
  }
  const lower = (entry.error ?? "").toLowerCase();
  if (
    lower.includes("staging cancelled by user") ||
    lower.includes("extraction cancelled by user") ||
    lower.includes("cancelled by user")
  ) {
    return "cancelled";
  }
  if (
    lower.includes("download port not detected") ||
    lower.includes("waiting for a download com port") ||
    lower.includes("waiting for fastboot device") ||
    lower.includes("unresolved download com port") ||
    lower.includes("search usb port timed out")
  ) {
    return "port_not_detected";
  }
  if (
    lower.includes("handshake failed") ||
    lower.includes("0xc0010001") ||
    lower.includes("s_brom_") ||
    lower.includes("status_brom_") ||
    lower.includes("connect brom failed")
  ) {
    return "handshake_failed";
  }
  if (lower.includes("write outcome unknown")) {
    return "write_unknown";
  }
  return "failed";
}
