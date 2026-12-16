import { useEffect, useRef } from "react";

export function useHorizontalScroll<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let rafId = 0;
    const syncScrollState = () => {
      const hasOverflow = el.scrollWidth > el.clientWidth + 2;
      if (!hasOverflow && el.scrollLeft !== 0) {
        el.scrollLeft = 0;
      }
      const canLeft = hasOverflow && el.scrollLeft > 2;
      const canRight =
        hasOverflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      el.dataset.scrollLeft = canLeft ? "true" : "false";
      el.dataset.scrollRight = canRight ? "true" : "false";
    };

    const scheduleSync = () => {
      syncScrollState();
      if (
        typeof window !== "undefined" &&
        typeof window.requestAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(syncScrollState);
      }
    };

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      if (
        event.deltaY === 0 ||
        Math.abs(event.deltaY) <= Math.abs(event.deltaX)
      ) {
        return;
      }
      if (el.scrollWidth <= el.clientWidth + 1) return;

      const delta =
        event.deltaMode === 1
          ? event.deltaY * 16
          : event.deltaMode === 2
            ? event.deltaY * el.clientWidth
            : event.deltaY;

      const atStart = el.scrollLeft <= 0 && delta < 0;
      const atEnd =
        el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 && delta > 0;
      if (atStart || atEnd) return;

      event.preventDefault();
      el.scrollLeft += delta;
      syncScrollState();
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("scroll", syncScrollState, { passive: true });
    window.addEventListener("resize", scheduleSync);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleSync)
        : null;
    resizeObserver?.observe(el);

    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(scheduleSync)
        : null;
    mutationObserver?.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    scheduleSync();

    return () => {
      if (rafId && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", syncScrollState);
      window.removeEventListener("resize", scheduleSync);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, []);

  return ref;
}
