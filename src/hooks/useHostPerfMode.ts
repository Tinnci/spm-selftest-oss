import { useEffect, useRef, useState } from "react";
import {
  hostPerfProfile,
  type HostPerfModePref,
  type HostPerfProfile,
  type HostPerfTier,
} from "@/api/host_perf";

const WINDOW_MS = 5000;
const ENTER_RATIO = 0.25;
const EXIT_RATIO = 0.1;
const ENTER_WINDOWS = 2;
const EXIT_WINDOWS = 3;

export function useHostPerfMode(perfMode: HostPerfModePref): {
  perfTier: HostPerfTier;
  perfProfile: HostPerfProfile | null;
  dynamicLow: boolean;
} {
  const [perfProfile, setPerfProfile] = useState<HostPerfProfile | null>(null);
  const [dynamicLow, setDynamicLow] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  const dynamicLowRef = useRef(false);
  dynamicLowRef.current = dynamicLow;

  useEffect(() => {
    let active = true;
    void hostPerfProfile()
      .then((profile) => {
        if (active) setPerfProfile(profile);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mql.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    mql.addEventListener?.("change", onChange);
    return () => {
      mql.removeEventListener?.("change", onChange);
    };
  }, []);

  useEffect(() => {
    if (
      perfMode !== "auto" ||
      typeof window === "undefined" ||
      typeof PerformanceObserver === "undefined"
    ) {
      return;
    }
    const supported = PerformanceObserver.supportedEntryTypes;
    if (Array.isArray(supported) && !supported.includes("longtask")) {
      return;
    }

    let blockedMs = 0;
    let enterStreak = 0;
    let exitStreak = 0;
    let observer: PerformanceObserver | null = null;

    try {
      observer = new PerformanceObserver((list) => {
        if (document.visibilityState === "hidden") return;
        for (const entry of list.getEntries()) {
          if (entry.duration > 0) {
            blockedMs += entry.duration;
          }
        }
      });
      observer.observe({ type: "longtask", buffered: true });
    } catch {
      observer = null;
      return;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        blockedMs = 0;
        return;
      }
      const ratio = blockedMs / WINDOW_MS;
      blockedMs = 0;
      if (!dynamicLowRef.current) {
        if (ratio > ENTER_RATIO) {
          enterStreak += 1;
          if (enterStreak >= ENTER_WINDOWS) {
            enterStreak = 0;
            exitStreak = 0;
            dynamicLowRef.current = true;
            setDynamicLow(true);
          }
        } else {
          enterStreak = 0;
        }
      } else if (ratio < EXIT_RATIO) {
        exitStreak += 1;
        if (exitStreak >= EXIT_WINDOWS) {
          enterStreak = 0;
          exitStreak = 0;
          dynamicLowRef.current = false;
          setDynamicLow(false);
        }
      } else {
        exitStreak = 0;
      }
    }, WINDOW_MS);

    return () => {
      window.clearInterval(timer);
      observer?.disconnect();
    };
  }, [perfMode]);

  const perfTier: HostPerfTier =
    perfMode === "low"
      ? "low"
      : perfMode === "normal"
        ? "normal"
        : perfProfile?.tier === "low" || dynamicLow || reducedMotion
          ? "low"
          : (perfProfile?.tier ?? "normal");

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.perfTier = perfTier;
    }
  }, [perfTier]);

  return { perfTier, perfProfile, dynamicLow };
}
