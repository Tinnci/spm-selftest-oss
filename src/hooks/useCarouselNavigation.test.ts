import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCarouselNavigation } from "./useCarouselNavigation";

function makeTrack(slideCount: number) {
  const track = document.createElement("div");
  Object.defineProperty(track, "offsetLeft", { value: 0, configurable: true });
  let scrollLeft = 0;
  Object.defineProperty(track, "scrollLeft", {
    get: () => scrollLeft,
    set: (value: number) => {
      scrollLeft = value;
    },
    configurable: true,
  });
  Object.defineProperty(track, "scrollTo", {
    value: vi.fn(({ left }: ScrollToOptions) => {
      scrollLeft = left ?? 0;
    }),
    configurable: true,
  });
  for (let i = 0; i < slideCount; i += 1) {
    const slide = document.createElement("div");
    Object.defineProperty(slide, "offsetLeft", {
      value: i * 320,
      configurable: true,
    });
    track.appendChild(slide);
  }
  return {
    track,
    setScrollLeft: (value: number) => {
      scrollLeft = value;
    },
  };
}

const originalOnScrollEnd = Object.getOwnPropertyDescriptor(
  window,
  "onscrollend",
);

afterEach(() => {
  vi.useRealTimers();
  if (originalOnScrollEnd) {
    Object.defineProperty(window, "onscrollend", originalOnScrollEnd);
  } else {
    delete (window as unknown as Record<string, unknown>).onscrollend;
  }
});

describe("useCarouselNavigation", () => {
  it("settles via scrollend, redirects disabled focus, clamps shrinking totals, and keeps listeners across callback updates", () => {
    Object.defineProperty(window, "onscrollend", {
      value: null,
      configurable: true,
    });
    const { track, setScrollLeft } = makeTrack(2);
    const prevBtn = document.createElement("button");
    const nextBtn = document.createElement("button");
    document.body.append(track, prevBtn, nextBtn);

    const addSpy = vi.spyOn(track, "addEventListener");
    const removeSpy = vi.spyOn(track, "removeEventListener");

    const hook = renderHook(
      ({ label, total, open }) => {
        const nav = useCarouselNavigation({
          open,
          resetKey: "v1",
          total,
          getAnnouncement: (index) => `${label} ${index + 1}/${total}`,
        });
        nav.trackRef.current = track;
        nav.prevRef.current = prevBtn;
        nav.nextRef.current = nextBtn;
        return nav;
      },
      { initialProps: { label: "Slide", total: 2, open: true } },
    );

    expect(addSpy).toHaveBeenCalledWith("scrollend", expect.any(Function));
    const addedBefore = addSpy.mock.calls.length;
    hook.rerender({ label: "幻灯片", total: 2, open: true });
    expect(addSpy.mock.calls.length).toBe(addedBefore);
    expect(removeSpy).not.toHaveBeenCalled();

    nextBtn.focus();
    act(() => {
      setScrollLeft(320);
      track.dispatchEvent(new Event("scrollend"));
    });
    expect(hook.result.current.activeIndex).toBe(1);
    expect(hook.result.current.statusText).toBe("幻灯片 2/2");
    expect(document.activeElement).toBe(prevBtn);

    hook.rerender({ label: "幻灯片", total: 1, open: true });
    expect(hook.result.current.activeIndex).toBe(0);
    expect(hook.result.current.isFirst).toBe(true);
    expect(hook.result.current.isLast).toBe(true);

    track.remove();
    prevBtn.remove();
    nextBtn.remove();
  });

  it("falls back to debounced scroll settlement when scrollend is unavailable", () => {
    delete (window as unknown as Record<string, unknown>).onscrollend;
    vi.useFakeTimers();
    const { track, setScrollLeft } = makeTrack(2);
    const prevBtn = document.createElement("button");
    const nextBtn = document.createElement("button");
    document.body.append(track, prevBtn, nextBtn);

    const hook = renderHook(() => {
      const nav = useCarouselNavigation({
        open: true,
        resetKey: "fallback",
        total: 2,
        getAnnouncement: (index) => `Slide ${index + 1} of 2`,
        settleDelayMs: 120,
      });
      nav.trackRef.current = track;
      nav.prevRef.current = prevBtn;
      nav.nextRef.current = nextBtn;
      return nav;
    });

    act(() => {
      vi.advanceTimersByTime(20);
    });

    nextBtn.focus();
    act(() => {
      setScrollLeft(320);
      track.dispatchEvent(new Event("scroll"));
    });
    expect(hook.result.current.statusText).toBe("");

    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(hook.result.current.activeIndex).toBe(1);
    expect(hook.result.current.statusText).toBe("Slide 2 of 2");
    expect(document.activeElement).toBe(prevBtn);

    track.remove();
    prevBtn.remove();
    nextBtn.remove();
  });

  it("clears pendingTargetRef when user interrupts a smooth scroll", () => {
    Object.defineProperty(window, "onscrollend", {
      value: null,
      configurable: true,
    });
    const { track, setScrollLeft } = makeTrack(3);
    Object.defineProperty(track, "scrollTo", {
      value: vi.fn(),
      configurable: true,
    });
    document.body.append(track);

    const hook = renderHook(() => {
      const nav = useCarouselNavigation({
        open: true,
        resetKey: "interrupt",
        total: 3,
        getAnnouncement: (index) => `Slide ${index + 1}/3`,
      });
      nav.trackRef.current = track;
      return nav;
    });

    act(() => {
      hook.result.current.scrollToSlide(2);
    });
    expect(hook.result.current.activeIndex).toBe(2);

    act(() => {
      track.dispatchEvent(new Event("pointerdown"));
      setScrollLeft(320);
      track.dispatchEvent(new Event("scrollend"));
    });
    expect(hook.result.current.activeIndex).toBe(1);

    act(() => {
      hook.result.current.handleStep(-1);
    });
    expect(hook.result.current.activeIndex).toBe(0);

    track.remove();
  });
});
