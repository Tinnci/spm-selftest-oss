import { useCallback, useEffect, useRef, useState } from "react";

function scrollOffsetForSlide(track: HTMLElement, index: number): number {
  const slide = track.children.item(index);
  if (!(slide instanceof HTMLElement)) return 0;
  return slide.offsetLeft - track.offsetLeft;
}

function nearestSlideIndex(track: HTMLElement): number {
  const count = track.children.length;
  if (count <= 1) return 0;
  const current = track.scrollLeft;
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i += 1) {
    const distance = Math.abs(scrollOffsetForSlide(track, i) - current);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
}

export function useCarouselNavigation({
  open,
  resetKey,
  total,
  getAnnouncement,
  settleDelayMs = 120,
}: {
  open: boolean;
  resetKey: string;
  total: number;
  getAnnouncement: (index: number) => string;
  settleDelayMs?: number;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const rafRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const pendingTargetRef = useRef<number | null>(null);
  const requestedFromLeftRef = useRef<number | null>(null);
  const settledIndexRef = useRef(0);
  const activeIndexRef = useRef(0);
  const getAnnouncementRef = useRef(getAnnouncement);
  const [activeIndex, setActiveIndex] = useState(0);
  const [statusText, setStatusText] = useState("");

  useEffect(() => {
    getAnnouncementRef.current = getAnnouncement;
  }, [getAnnouncement]);

  const setActive = useCallback((nextIndex: number) => {
    if (activeIndexRef.current === nextIndex) return;
    activeIndexRef.current = nextIndex;
    setActiveIndex(nextIndex);
  }, []);

  const redirectDisabledFocus = useCallback(
    (settled: number) => {
      const active = document.activeElement;
      if (settled === 0 && active === prevRef.current) {
        nextRef.current?.focus();
      } else if (settled === total - 1 && active === nextRef.current) {
        prevRef.current?.focus();
      }
    },
    [total],
  );

  const scrollToSlide = useCallback(
    (index: number) => {
      if (total === 0) return;
      const clamped = Math.max(0, Math.min(total - 1, index));
      const track = trackRef.current;
      if (!track) return;
      const targetLeft = scrollOffsetForSlide(track, clamped);
      pendingTargetRef.current = clamped;
      requestedFromLeftRef.current =
        Math.abs(targetLeft - track.scrollLeft) > 1 ? track.scrollLeft : null;
      setActive(clamped);

      const reduceMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior: ScrollBehavior = reduceMotion ? "auto" : "smooth";

      if (typeof track.scrollTo === "function") {
        track.scrollTo({ left: targetLeft, behavior });
      } else {
        track.scrollLeft = targetLeft;
      }

      if (
        Math.abs(targetLeft - track.scrollLeft) <= 1 ||
        typeof track.scrollTo !== "function"
      ) {
        const previous = settledIndexRef.current;
        pendingTargetRef.current = null;
        requestedFromLeftRef.current = null;
        settledIndexRef.current = clamped;
        redirectDisabledFocus(clamped);
        if (previous !== clamped) {
          setStatusText(getAnnouncementRef.current(clamped));
        }
      }
    },
    [redirectDisabledFocus, setActive, total],
  );

  useEffect(() => {
    if (!open) return;
    pendingTargetRef.current = null;
    requestedFromLeftRef.current = null;
    settledIndexRef.current = 0;
    activeIndexRef.current = 0;
    setActiveIndex(0);
    setStatusText("");
    const frame = window.requestAnimationFrame(() => {
      const track = trackRef.current;
      if (track) track.scrollLeft = 0;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, resetKey]);

  useEffect(() => {
    if (total === 0) {
      pendingTargetRef.current = null;
      requestedFromLeftRef.current = null;
      settledIndexRef.current = 0;
      activeIndexRef.current = 0;
      setActiveIndex(0);
      return;
    }
    const maxIndex = total - 1;
    if (activeIndexRef.current > maxIndex) {
      activeIndexRef.current = maxIndex;
      setActiveIndex(maxIndex);
    }
    if (settledIndexRef.current > maxIndex) {
      settledIndexRef.current = maxIndex;
    }
    if (
      pendingTargetRef.current !== null &&
      pendingTargetRef.current > maxIndex
    ) {
      pendingTargetRef.current = maxIndex;
    }
  }, [total]);

  useEffect(() => {
    if (!open || total === 0) return;
    const track = trackRef.current;
    if (!track) return;

    const handleSettled = () => {
      const requestedFrom = requestedFromLeftRef.current;
      if (
        requestedFrom !== null &&
        Math.abs(track.scrollLeft - requestedFrom) <= 1
      ) {
        return;
      }
      const nextSettled = nearestSlideIndex(track);
      const pending = pendingTargetRef.current;
      if (pending !== null && nextSettled !== pending) return;
      pendingTargetRef.current = null;
      requestedFromLeftRef.current = null;
      setActive(nextSettled);
      redirectDisabledFocus(nextSettled);
      if (settledIndexRef.current !== nextSettled) {
        settledIndexRef.current = nextSettled;
        setStatusText(getAnnouncementRef.current(nextSettled));
      }
    };

    const supportsScrollEnd = "onscrollend" in window;
    const onScroll = () => {
      if (pendingTargetRef.current === null && rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          setActive(nearestSlideIndex(track));
        });
      }
      if (!supportsScrollEnd) {
        if (settleTimerRef.current !== null) {
          window.clearTimeout(settleTimerRef.current);
        }
        settleTimerRef.current = window.setTimeout(() => {
          settleTimerRef.current = null;
          handleSettled();
        }, settleDelayMs);
      }
    };

    const onUserInterrupt = () => {
      pendingTargetRef.current = null;
      requestedFromLeftRef.current = null;
    };

    track.addEventListener("scroll", onScroll, { passive: true });
    track.addEventListener("wheel", onUserInterrupt, { passive: true });
    track.addEventListener("pointerdown", onUserInterrupt, { passive: true });
    track.addEventListener("touchstart", onUserInterrupt, { passive: true });
    if (supportsScrollEnd) {
      track.addEventListener("scrollend", handleSettled);
    }
    return () => {
      track.removeEventListener("scroll", onScroll);
      track.removeEventListener("wheel", onUserInterrupt);
      track.removeEventListener("pointerdown", onUserInterrupt);
      track.removeEventListener("touchstart", onUserInterrupt);
      if (supportsScrollEnd) {
        track.removeEventListener("scrollend", handleSettled);
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };
  }, [open, redirectDisabledFocus, setActive, settleDelayMs, total]);

  const safeActiveIndex = total > 0 ? Math.min(activeIndex, total - 1) : 0;

  const handleStep = useCallback(
    (delta: -1 | 1) => {
      const base = pendingTargetRef.current ?? activeIndexRef.current;
      scrollToSlide(base + delta);
    },
    [scrollToSlide],
  );

  return {
    trackRef,
    prevRef,
    nextRef,
    activeIndex: safeActiveIndex,
    statusText,
    isFirst: safeActiveIndex === 0,
    isLast: total === 0 || safeActiveIndex === total - 1,
    scrollToSlide,
    handleStep,
  };
}
