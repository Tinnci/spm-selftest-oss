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
  const vendorCode = text.match(
    /\b(?:PS\d{4}|UB\d{4}|SCATTER_UNSUPPORTED|0xC0050003)\b/i,
  );
  if (vendorCode) return vendorCode[0].replace(/^0X/, "0x");
  const hexMatch = text.match(/0x[0-9a-fA-F]{6,8}/);
  if (hexMatch) {
    return `0x${hexMatch[0].slice(2).toUpperCase()}`;
  }
  const tokenMatch = text.match(/\b(?:S_BROM|STATUS)_[A-Z0-9_]+\b/);
  if (tokenMatch) return tokenMatch[0];
  return null;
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

type FlashErrorClassification = {
  kind:
    | "cancelled"
    | "port_not_detected"
    | "handshake_failed"
    | "prewrite_blocked"
    | "write_unknown"
    | "failed";
  isPreloader: boolean;
  activePhaseIndex: number;
};

export function classifyFlashErrorText(text: string): FlashErrorClassification {
  const lower = text.toLowerCase();
  const isCancelled =
    lower.includes("staging cancelled by user") ||
    lower.includes("extraction cancelled by user") ||
    lower.includes("cancelled by user");
  if (isCancelled) {
    return {
      kind: "cancelled",
      isPreloader: false,
      activePhaseIndex: 0,
    };
  }

  if (
    lower.includes("write outcome unknown") ||
    lower.includes("0xc0050003") ||
    lower.includes("ps2257")
  ) {
    return {
      kind: "write_unknown",
      isPreloader: false,
      activePhaseIndex: 2,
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
    /preloader (?:connect(?:ion)?|handshake) fail|failed to connect to (?:the )?preloader/.test(
      lower,
    );
  if (isHandshakeFailed) {
    return {
      kind: "handshake_failed",
      isPreloader: /preloader|brom|mtk_v5|mtk_v6|0xc0010001/i.test(text),
      activePhaseIndex: 1,
    };
  }

  const isPrewriteBlocked =
    lower.includes("scatter_unsupported") ||
    lower.includes("bootloader is locked") ||
    lower.includes("does not match expected") ||
    lower.includes("did not enter fastbootd") ||
    lower.includes("pac header checksum") ||
    lower.includes("pac data checksum") ||
    lower.includes("invalid or unsupported pac");
  if (isPrewriteBlocked) {
    return {
      kind: "prewrite_blocked",
      isPreloader: false,
      activePhaseIndex: 0,
    };
  }

  return {
    kind: "failed",
    isPreloader: /preloader/i.test(text),
    activePhaseIndex: 2,
  };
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
    const classified = classifyFlashErrorText(combinedText);
    return {
      kind: classified.kind,
      portLabel,
      waitSeconds:
        classified.kind === "port_not_detected"
          ? extractWaitSeconds(combinedText)
          : null,
      errorCode: classified.kind === "cancelled" ? null : errorCode,
      logPath,
      isPreloader: classified.isPreloader,
      activePhaseIndex: classified.activePhaseIndex,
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
  if (
    entry.status === "failed" &&
    entry.error &&
    classifyFlashErrorText(entry.error).kind === "write_unknown"
  )
    return "write_unknown";
  if (entry.outcomeKind) {
    return entry.outcomeKind;
  }
  if (entry.status === "passed") {
    if (entry.adbReconnect === "unauthorized") {
      return "written_unauthorized";
    }
    if (entry.adbReconnect === "connected") {
      return "written_verified";
    }
    return "written_unverified";
  }
  const { kind } = classifyFlashErrorText(entry.error ?? "");
  return kind === "prewrite_blocked" ? "failed" : kind;
}
