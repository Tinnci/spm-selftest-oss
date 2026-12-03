import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDeviceWatcher, type DeviceTopologyEvent } from "./useDeviceWatcher";

type Listener = (event: { payload: DeviceTopologyEvent }) => void;

let listener: Listener | null = null;
const unlisten = vi.fn<() => void>();
const listenMock = vi.fn<(event: string, cb: Listener) => Promise<() => void>>(
  async (_event: string, cb: Listener) => {
    listener = cb;
    return unlisten;
  },
);
let isDesktop = true;

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, cb: Listener) => listenMock(event, cb),
}));

vi.mock("@/api/transport", () => ({
  desktop: () => isDesktop,
}));

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("useDeviceWatcher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listener = null;
    isDesktop = true;
    setVisibility("visible");
  });

  afterEach(() => {
    vi.useRealTimers();
    setVisibility("visible");
  });

  it("subscribes to device-topology-changed, debounces rapid events, and cleans up on unmount", async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDeviceWatcher({
        enabled: true,
        onChange,
        debounceMs: 200,
        fallbackIntervalMs: 0,
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(listenMock).toHaveBeenCalledWith(
      "device-topology-changed",
      expect.any(Function),
    );
    expect(result.current.watching).toBe(true);

    act(() => {
      listener?.({
        payload: {
          comPorts: [5],
          adbDevices: ["ABC"],
          fastbootSerials: [],
          timestampMs: 1000,
        },
      });
      listener?.({
        payload: {
          comPorts: [5, 6],
          adbDevices: ["ABC"],
          fastbootSerials: [],
          timestampMs: 1050,
        },
      });
    });

    expect(result.current.lastEventAt).toBe(1050);
    expect(onChange).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(onChange).toHaveBeenCalledTimes(1);

    unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("skips events while paused", async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    renderHook(() =>
      useDeviceWatcher({
        enabled: true,
        paused: true,
        onChange,
        debounceMs: 100,
        fallbackIntervalMs: 1000,
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      listener?.({
        payload: {
          comPorts: [3],
          adbDevices: [],
          fastbootSerials: [],
          timestampMs: 2000,
        },
      });
      vi.advanceTimersByTime(2500);
    });

    expect(onChange).not.toHaveBeenCalled();
  });

  it("defers missed events while hidden and triggers once when visible again", async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    renderHook(() =>
      useDeviceWatcher({
        enabled: true,
        onChange,
        debounceMs: 150,
        fallbackIntervalMs: 0,
      }),
    );

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      setVisibility("hidden");
      listener?.({
        payload: {
          comPorts: [7],
          adbDevices: [],
          fastbootSerials: [],
          timestampMs: 3000,
        },
      });
      vi.advanceTimersByTime(500);
    });

    expect(onChange).not.toHaveBeenCalled();

    act(() => {
      setVisibility("visible");
      vi.advanceTimersByTime(150);
    });

    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("runs fallback interval when visible and desktop is false", async () => {
    vi.useFakeTimers();
    isDesktop = false;
    const onChange = vi.fn();
    const { result } = renderHook(() =>
      useDeviceWatcher({
        enabled: true,
        onChange,
        fallbackIntervalMs: 1000,
      }),
    );

    expect(listenMock).not.toHaveBeenCalled();
    expect(result.current.watching).toBe(false);

    act(() => {
      vi.advanceTimersByTime(2100);
    });

    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("unlistens immediately if unmounted before listen resolves", async () => {
    let resolveListen: ((stop: () => void) => void) | undefined;
    const deferredStop = vi.fn();
    listenMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveListen = resolve;
        }),
    );

    const { unmount } = renderHook(() =>
      useDeviceWatcher({
        enabled: true,
        onChange: vi.fn(),
        fallbackIntervalMs: 0,
      }),
    );

    unmount();
    resolveListen?.(deferredStop);

    await waitFor(() => {
      expect(deferredStop).toHaveBeenCalledTimes(1);
    });
  });
});
