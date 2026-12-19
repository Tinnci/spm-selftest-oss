import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  isPerfEnabled,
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
  options?: { backendDurationMs?: number },
): Promise<T> {
  if (!isPerfEnabled()) return invokeFn(command, args);
  const started = performance.now();
  return invokeFn(command, args).then(
    (result) => {
      recordIpcTiming({
        command,
        durationMs: performance.now() - started,
        backendDurationMs: options?.backendDurationMs,
        ok: true,
      });
      return result;
    },
    (error) => {
      recordIpcTiming({
        command,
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

export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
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
