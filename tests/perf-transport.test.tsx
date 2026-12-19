import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IPC_TIMING_EVENT,
  attachBackendTimingListener,
  resetBackendTimingListenerState,
  timedInvoke,
} from "../src/api/transport";
import {
  IPC_OVERHEAD_THRESHOLD_MS,
  getPerfSnapshot,
  isPerfEnabled,
  recordBackendTiming,
  resetPerfMetrics,
  type BackendTimingPayload,
} from "../src/perf";
import { PerfProfiler } from "../src/perf/PerfProfiler";

const perfGlobal = globalThis as typeof globalThis & {
  __SPM_PERF__?: boolean;
  __SPM_PERF_STORE__?: unknown;
};

afterEach(() => {
  resetPerfMetrics();
  resetBackendTimingListenerState();
  delete perfGlobal.__SPM_PERF__;
  delete perfGlobal.__SPM_PERF_STORE__;
  vi.restoreAllMocks();
});

describe("IPC timing and React profiler helpers", () => {
  it("stays silent and records nothing when perf mode is disabled", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(isPerfEnabled()).toBe(false);

    const value = await timedInvoke(
      "plugin:spm-selftest|self_test_list",
      undefined,
      async () => ["a"],
      { backendDurationMs: 0 },
    );
    expect(value).toEqual(["a"]);
    expect(getPerfSnapshot().ipc).toEqual([]);
    expect(warn).not.toHaveBeenCalled();

    const { container } = render(
      <PerfProfiler id="DisabledView">
        <span>ok</span>
      </PerfProfiler>,
    );
    expect(container.textContent).toBe("ok");
    expect(getPerfSnapshot().components).toEqual({});
  });

  it("records round-trip duration and flags IPC overhead above 15ms", async () => {
    perfGlobal.__SPM_PERF__ = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const nowValues = [100, 125.5, 200, 215];
    vi.spyOn(performance, "now").mockImplementation(
      () => nowValues.shift() ?? 300,
    );

    await timedInvoke(
      "plugin:spm-selftest|self_test_list",
      undefined,
      async () => [],
      { backendDurationMs: 8 },
    );
    await timedInvoke(
      "plugin:spm-selftest|self_test_get",
      { id: "r1" },
      async () => ({}),
      { backendDurationMs: 0 },
    );

    const snapshot = getPerfSnapshot();
    expect(snapshot.ipcThresholdMs).toBe(IPC_OVERHEAD_THRESHOLD_MS);
    expect(snapshot.ipc).toHaveLength(2);
    expect(snapshot.ipc[0]).toMatchObject({
      command: "self_test_list",
      durationMs: 25.5,
      backendDurationMs: 8,
      overheadMs: 17.5,
      overheadWarning: true,
      ok: true,
    });
    expect(snapshot.ipc[1]).toMatchObject({
      command: "self_test_get",
      durationMs: 15,
      backendDurationMs: 0,
      overheadMs: 15,
      overheadWarning: false,
      ok: true,
    });
    expect(snapshot.ipcOverheadWarnings).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("correlates backend timing events arriving before or after invoke resolution", async () => {
    perfGlobal.__SPM_PERF__ = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const nowValues = [10, 32, 50, 74];
    vi.spyOn(performance, "now").mockImplementation(
      () => nowValues.shift() ?? 100,
    );

    recordBackendTiming({
      op: "self_test_diff",
      durationMs: 4,
      errorCode: null,
      meta: {},
    });
    await timedInvoke(
      "plugin:spm-selftest|self_test_diff",
      { leftId: "a", rightId: "b" },
      async () => ({}),
    );

    await expect(
      timedInvoke("plugin:spm-selftest|self_test_preflight", {}, async () => {
        throw new Error("bad zip");
      }),
    ).rejects.toThrow("bad zip");

    recordBackendTiming({
      op: "self_test_preflight",
      durationMs: 20,
      errorCode: "invalid_zip",
      meta: {},
    });

    const snapshot = getPerfSnapshot();
    expect(snapshot.ipc[0]).toMatchObject({
      command: "self_test_diff",
      durationMs: 22,
      backendDurationMs: 4,
      overheadMs: 18,
      overheadWarning: true,
      ok: true,
    });
    expect(snapshot.ipc[1]).toMatchObject({
      command: "self_test_preflight",
      durationMs: 24,
      backendDurationMs: 20,
      overheadMs: 4,
      overheadWarning: false,
      ok: false,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("subscribes once to self-test:perf when enabled and collects Profiler stats", async () => {
    perfGlobal.__SPM_PERF__ = true;
    const captured: {
      handler?: (event: { payload: BackendTimingPayload }) => void;
    } = {};
    const listenFn = vi.fn(
      async (
        _event: string,
        cb: (event: { payload: BackendTimingPayload }) => void,
      ) => {
        captured.handler = cb;
        return () => {};
      },
    );

    await attachBackendTimingListener(listenFn);
    expect(attachBackendTimingListener(listenFn)).toBeNull();
    expect(listenFn).toHaveBeenCalledTimes(1);
    expect(listenFn).toHaveBeenCalledWith(
      IPC_TIMING_EVENT,
      expect.any(Function),
    );

    const nowValues = [0, 30];
    vi.spyOn(performance, "now").mockImplementation(
      () => nowValues.shift() ?? 30,
    );
    await timedInvoke(
      "plugin:spm-selftest|self_test_storage",
      undefined,
      async () => ({}),
    );
    captured.handler?.({ payload: { op: "self_test_storage", durationMs: 2 } });

    const { rerender } = render(
      <PerfProfiler id="HeavyPanel">
        <div>v1</div>
      </PerfProfiler>,
    );
    rerender(
      <PerfProfiler id="HeavyPanel">
        <div>v2</div>
      </PerfProfiler>,
    );

    const snapshot = getPerfSnapshot();
    expect(snapshot.ipc[0].overheadWarning).toBe(true);
    expect(snapshot.components.HeavyPanel).toMatchObject({
      renderCount: 2,
      mountCount: 1,
      updateCount: 1,
    });
    expect(snapshot.components.HeavyPanel.commits).toHaveLength(2);
    expect(
      snapshot.components.HeavyPanel.actualDuration,
    ).toBeGreaterThanOrEqual(0);
    expect(snapshot.components.HeavyPanel.baseDuration).toBeGreaterThanOrEqual(
      0,
    );
  });
});
