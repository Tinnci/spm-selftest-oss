import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostPerfModePref, HostPerfProfile } from "@/api/host_perf";
import { useHostPerfMode } from "@/hooks/useHostPerfMode";

const mockHostPerfProfile = vi.fn<() => Promise<HostPerfProfile>>();

vi.mock("@/api/host_perf", () => ({
  hostPerfProfile: () => mockHostPerfProfile(),
}));

const LOW_PROFILE: HostPerfProfile = {
  tier: "low",
  staticScore: 22,
  logicalCores: 2,
  totalRamMb: 4096,
  availRamMb: 900,
  memoryLoadPct: 91,
  diskHasSeekPenalty: true,
  reasons: ["low_ram", "few_cores", "hdd_storage"],
};

const HIGH_PROFILE: HostPerfProfile = {
  tier: "high",
  staticScore: 95,
  logicalCores: 16,
  totalRamMb: 32768,
  availRamMb: 20000,
  memoryLoadPct: 38,
  diskHasSeekPenalty: false,
  reasons: [],
};

function Harness({ pref }: { pref: HostPerfModePref }) {
  const { perfTier, perfProfile, dynamicLow } = useHostPerfMode(pref);
  return (
    <div>
      <span data-testid="tier">{perfTier}</span>
      <span data-testid="dynamic">{String(dynamicLow)}</span>
      <span data-testid="cores">{perfProfile?.logicalCores ?? 0}</span>
    </div>
  );
}

describe("useHostPerfMode", () => {
  beforeEach(() => {
    delete document.documentElement.dataset.perfTier;
    mockHostPerfProfile.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("detects low-tier hardware in auto mode and syncs data-perf-tier", async () => {
    mockHostPerfProfile.mockResolvedValue(LOW_PROFILE);
    render(<Harness pref="auto" />);
    await waitFor(() => {
      expect(screen.getByTestId("tier").textContent).toBe("low");
      expect(document.documentElement.dataset.perfTier).toBe("low");
    });
    expect(screen.getByTestId("cores").textContent).toBe("2");
  });

  it("forces low tier when perfMode is low even on high-spec hardware", async () => {
    mockHostPerfProfile.mockResolvedValue(HIGH_PROFILE);
    render(<Harness pref="low" />);
    await waitFor(() => {
      expect(screen.getByTestId("cores").textContent).toBe("16");
      expect(document.documentElement.dataset.perfTier).toBe("low");
    });
    expect(screen.getByTestId("tier").textContent).toBe("low");
  });

  it("forces normal tier when perfMode is normal even on low-spec hardware", async () => {
    mockHostPerfProfile.mockResolvedValue(LOW_PROFILE);
    render(<Harness pref="normal" />);
    await waitFor(() => {
      expect(screen.getByTestId("cores").textContent).toBe("2");
      expect(document.documentElement.dataset.perfTier).toBe("normal");
    });
    expect(screen.getByTestId("tier").textContent).toBe("normal");
  });

  it("applies long-task hysteresis before entering and exiting dynamic low tier", async () => {
    vi.useFakeTimers();
    let observerCallback: PerformanceObserverCallback | null = null;
    class FakePerformanceObserver {
      static supportedEntryTypes = ["longtask"];
      constructor(cb: PerformanceObserverCallback) {
        observerCallback = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("PerformanceObserver", FakePerformanceObserver);
    mockHostPerfProfile.mockResolvedValue(HIGH_PROFILE);

    render(<Harness pref="auto" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("tier").textContent).toBe("high");

    const emitLongTasks = (totalMs: number) => {
      observerCallback?.(
        {
          getEntries: () => [{ duration: totalMs } as PerformanceEntry],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      );
    };

    act(() => {
      emitLongTasks(1500);
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId("dynamic").textContent).toBe("false");

    act(() => {
      emitLongTasks(1500);
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId("dynamic").textContent).toBe("true");
    expect(screen.getByTestId("tier").textContent).toBe("low");
    expect(document.documentElement.dataset.perfTier).toBe("low");

    act(() => {
      vi.advanceTimersByTime(5000);
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId("dynamic").textContent).toBe("true");

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId("dynamic").textContent).toBe("false");
    expect(screen.getByTestId("tier").textContent).toBe("high");
    expect(document.documentElement.dataset.perfTier).toBe("high");
  });
});
