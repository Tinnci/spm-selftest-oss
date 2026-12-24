import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { DeviceTopologyEvent } from "@/api/self_test";
import { appendAppLog } from "@/api/shell";
import { desktop, formatErrorMessage } from "@/api/transport";

export type { DeviceTopologyEvent };

export interface UseDeviceWatcherOptions {
  enabled: boolean;
  paused?: boolean;
  onChange: () => void | Promise<void>;
  fallbackIntervalMs?: number;
  debounceMs?: number;
  listenDeviceTopology?: (
    cb: (event: DeviceTopologyEvent) => void,
  ) => Promise<() => void>;
}

export interface UseDeviceWatcherResult {
  watching: boolean;
  lastEventAt: number | null;
}

function isLowPerfHost(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.dataset.perfTier === "low"
  );
}

export function useDeviceWatcher({
  enabled,
  paused = false,
  onChange,
  fallbackIntervalMs = 5000,
  debounceMs = 250,
  listenDeviceTopology,
}: UseDeviceWatcherOptions): UseDeviceWatcherResult {
  const [watching, setWatching] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const debounceMsRef = useRef(debounceMs);
  debounceMsRef.current = isLowPerfHost()
    ? Math.max(debounceMs, 500)
    : debounceMs;
  const effectiveFallbackIntervalMs =
    fallbackIntervalMs <= 0
      ? 0
      : watching
        ? Math.max(fallbackIntervalMs, isLowPerfHost() ? 60_000 : 30_000)
        : isLowPerfHost()
          ? Math.max(fallbackIntervalMs, 15_000)
          : fallbackIntervalMs;
  const missedWhileHiddenRef = useRef(false);
  const debounceTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const clearDebounce = () => {
      if (debounceTimerRef.current !== undefined) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = undefined;
      }
    };

    if (!enabled) {
      setWatching(false);
      missedWhileHiddenRef.current = false;
      clearDebounce();
      return;
    }

    const triggerDebounced = () => {
      clearDebounce();
      const delay = Math.max(0, debounceMsRef.current);
      if (delay === 0) {
        if (!pausedRef.current && document.visibilityState === "visible") {
          void onChangeRef.current();
        }
        return;
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = undefined;
        if (!pausedRef.current && document.visibilityState === "visible") {
          void onChangeRef.current();
        }
      }, delay);
    };

    let cancelled = false;
    let unlisten: (() => void) | undefined;

    const safeUnlisten = (fn?: () => void) => {
      if (!fn) return;
      try {
        void Promise.resolve(fn()).catch(() => undefined);
      } catch {
        return;
      }
    };

    const handleTopologyEvent = (payload?: DeviceTopologyEvent) => {
      if (cancelled) return;
      setLastEventAt(payload?.timestampMs ?? Date.now());
      if (pausedRef.current) return;
      if (document.visibilityState !== "visible") {
        missedWhileHiddenRef.current = true;
        return;
      }
      triggerDebounced();
    };

    const subscribe = listenDeviceTopology
      ? listenDeviceTopology((payload) => handleTopologyEvent(payload))
      : desktop()
        ? listen<DeviceTopologyEvent>("device-topology-changed", (event) => {
            handleTopologyEvent(event.payload);
          })
        : null;

    if (subscribe) {
      void subscribe
        .then((stop) => {
          if (cancelled) {
            safeUnlisten(stop);
          } else {
            unlisten = stop;
            setWatching(true);
          }
        })
        .catch((error) => {
          void appendAppLog(
            "WARN",
            "device-watcher",
            formatErrorMessage(error),
          );
          if (!cancelled) setWatching(false);
        });
    } else {
      setWatching(false);
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        if (missedWhileHiddenRef.current && !pausedRef.current) {
          missedWhileHiddenRef.current = false;
          triggerDebounced();
        }
      } else {
        clearDebounce();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      setWatching(false);
      clearDebounce();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      safeUnlisten(unlisten);
    };
  }, [enabled, listenDeviceTopology]);

  useEffect(() => {
    if (!enabled || paused || effectiveFallbackIntervalMs <= 0) return;
    let timer: number | undefined;
    const start = () => {
      if (timer === undefined) {
        timer = window.setInterval(() => {
          if (!pausedRef.current && document.visibilityState === "visible") {
            void onChangeRef.current();
          }
        }, effectiveFallbackIntervalMs);
      }
    };
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") start();
      else stop();
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, paused, effectiveFallbackIntervalMs]);

  return { watching, lastEventAt };
}
