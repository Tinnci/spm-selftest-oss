import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  isPerfEnabled,
  nextIpcReqId,
  recordBackendTiming,
  recordIpcTiming,
  type BackendTimingPayload,
} from "../perf";

export const desktop = isTauri;
export const IPC_TIMING_EVENT = "self-test:perf";

let timingUnlistenAttached = false;

export function desktopOnly(): never {
  throw Object.assign(new Error("unsupported"), { code: "unsupported" });
}

export function attachBackendTimingListener(
  listenFn: (
    event: string,
    handler: (event: { payload: BackendTimingPayload }) => void,
  ) => Promise<() => void>,
  eventName = IPC_TIMING_EVENT,
): Promise<() => void> | null {
  if (!isPerfEnabled() || timingUnlistenAttached) return null;
  timingUnlistenAttached = true;
  return listenFn(eventName, (event) => {
    recordBackendTiming(event.payload);
  }).catch((error) => {
    timingUnlistenAttached = false;
    throw error;
  });
}

export function resetBackendTimingListenerState(): void {
  timingUnlistenAttached = false;
}

export function timedInvoke<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  invokeFn: (command: string, args?: Record<string, unknown>) => Promise<T>,
  options?: { backendDurationMs?: number; reqId?: number },
): Promise<T> {
  if (!isPerfEnabled()) return invokeFn(command, args);
  const reqId = options?.reqId ?? nextIpcReqId();
  const started = performance.now();
  return invokeFn(command, args).then(
    (result) => {
      recordIpcTiming({
        command,
        reqId,
        durationMs: performance.now() - started,
        backendDurationMs: options?.backendDurationMs,
        ok: true,
      });
      return result;
    },
    (error) => {
      recordIpcTiming({
        command,
        reqId,
        durationMs: performance.now() - started,
        backendDurationMs: options?.backendDurationMs,
        ok: false,
      });
      throw error;
    },
  );
}

export function call<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (isPerfEnabled() && desktop() && !timingUnlistenAttached) {
    timingUnlistenAttached = true;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<BackendTimingPayload>(IPC_TIMING_EVENT, (event) => {
          recordBackendTiming(event.payload);
        }),
      )
      .catch(() => {
        timingUnlistenAttached = false;
      });
  }
  return timedInvoke<T>(command, args, invoke);
}

export const MAX_LOG_MESSAGE_BYTES = 4096;

const utf8Encoder = new TextEncoder();

export function truncateLogText(
  text: string,
  maxBytes = MAX_LOG_MESSAGE_BYTES,
): string {
  if (maxBytes <= 0) return "";
  if (utf8Encoder.encode(text).byteLength <= maxBytes) return text;
  const suffix = "…";
  const budget = Math.max(0, maxBytes - utf8Encoder.encode(suffix).byteLength);
  let out = "";
  let used = 0;
  for (const ch of text) {
    const len = utf8Encoder.encode(ch).byteLength;
    if (used + len > budget) break;
    out += ch;
    used += len;
  }
  return out + suffix;
}

export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const coded = error as Error & { code?: unknown };
    const code = typeof coded.code === "string" ? coded.code.trim() : "";
    const message = error.message.trim();
    if (code && message && !message.startsWith(`${code}:`)) {
      return `${code}: ${message}`;
    }
    if (message) return message;
    if (code) return code;
    return error.name || "Error";
  }
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as { code?: unknown; message?: unknown };
    const code = typeof record.code === "string" ? record.code.trim() : "";
    const message =
      typeof record.message === "string" ? record.message.trim() : "";
    if (code && message) return `${code}: ${message}`;
    if (message) return message;
    if (code) return code;
  }
  return String(error);
}

export function formatErrorWithStack(
  error: unknown,
  maxStackLines = 3,
): string {
  const message = formatErrorMessage(error);
  if (!(error instanceof Error) || !error.stack || maxStackLines <= 0) {
    return truncateLogText(message);
  }
  const lines = error.stack
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const frames = lines
    .filter((line) => line !== message && line !== error.message.trim())
    .filter((line) => !line.startsWith(`${error.name}:`))
    .slice(0, maxStackLines);
  const combined = frames.length
    ? `${message} | ${frames.join(" <- ")}`
    : message;
  return truncateLogText(combined);
}
