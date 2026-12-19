import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/toast";
import { LogSettingsPanel } from "@/components/log-settings-panel";

const getLogOverview = vi.fn();
const updateLogConfig = vi.fn();
const pruneFlashLogsNow = vi.fn();
const exportDiagnosticBundle = vi.fn();
const revealPath = vi.fn();
const appendAppLog = vi.fn(() => Promise.resolve());

vi.mock("@/api/transport", () => ({
  desktop: () => true,
  formatErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
}));

vi.mock("@/api/shell", () => ({
  getLogOverview: () => getLogOverview(),
  updateLogConfig: (config: unknown) => updateLogConfig(config),
  pruneFlashLogsNow: () => pruneFlashLogsNow(),
  exportDiagnosticBundle: (args?: unknown) => exportDiagnosticBundle(args),
  revealPath: (path: string) => revealPath(path),
  appendAppLog: (...args: unknown[]) =>
    (appendAppLog as (...inner: unknown[]) => Promise<void>)(...args),
  runShellAction: (
    scope: string,
    action: () => Promise<unknown>,
    onError?: (msg: string) => void,
  ) => {
    void Promise.resolve()
      .then(action)
      .catch((error) => {
        const msg = error instanceof Error ? error.message : String(error);
        onError?.(msg);
        void (appendAppLog as (...inner: unknown[]) => Promise<void>)(
          "WARN",
          scope,
          msg,
        );
      });
  },
}));

const sampleOverview = {
  config: {
    maxFlashLogFiles: 100,
    maxFlashLogDays: 30,
    maxFlashLogMb: 50,
    maxAppLogMb: 2,
  },
  appLogPath: "/logs/app.log",
  appLogBytes: 1024,
  appLogBackupBytes: 512,
  flashLogDir: "/logs/direct-flash-logs",
  flashLogCount: 3,
  flashLogBytes: 4096,
  otherFlashLogBytes: 256,
  vendorLogCount: 2,
  vendorLogBytes: 8192,
};

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("LogSettingsPanel", () => {
  it("shows error state with retry instead of sticking on loading when overview fails", async () => {
    getLogOverview
      .mockRejectedValueOnce(new Error("overview boom"))
      .mockResolvedValueOnce(sampleOverview);

    render(
      <ToastProvider>
        <LogSettingsPanel />
      </ToastProvider>,
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("overview boom");

    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(screen.getByText(/3 个刷机日志/)).toBeTruthy();
    });
    expect(screen.getByText(/轮转应用日志/)).toBeTruthy();
    expect(screen.getByText(/2 个厂商会话/)).toBeTruthy();
    expect(screen.getByText(/其他文件/)).toBeTruthy();
  });

  it("validates integer ranges without snapping mid-typing, gates save on dirty+valid, refreshes after disabled, and reports prune counts and reveal errors", async () => {
    getLogOverview.mockResolvedValue(sampleOverview);
    updateLogConfig.mockImplementation(async (config) => ({
      ...sampleOverview,
      config,
    }));
    pruneFlashLogsNow.mockResolvedValue({
      overview: { ...sampleOverview, flashLogCount: 1, flashLogBytes: 1024 },
      deletedCount: 2,
      deletedVendorCount: 1,
    });
    revealPath.mockRejectedValueOnce(new Error("missing folder"));

    const { rerender } = render(
      <ToastProvider>
        <LogSettingsPanel disabled />
      </ToastProvider>,
    );

    const filesInput = (await screen.findByLabelText(
      "最多保留刷机日志数",
    )) as HTMLInputElement;
    const saveBtn = screen.getByRole("button", {
      name: "保存",
    }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    rerender(
      <ToastProvider>
        <LogSettingsPanel disabled={false} />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(getLogOverview).toHaveBeenCalledTimes(2);
    });
    expect(saveBtn.disabled).toBe(true);

    await userEvent.clear(filesInput);
    expect(filesInput.value).toBe("");
    expect(saveBtn.disabled).toBe(true);

    await userEvent.type(filesInput, "50");
    expect(filesInput.value).toBe("50");
    expect(saveBtn.disabled).toBe(false);

    await userEvent.clear(filesInput);
    await userEvent.type(filesInput, "1.5");
    expect(saveBtn.disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("10–500");

    await userEvent.clear(filesInput);
    await userEvent.type(filesInput, "60");
    await userEvent.click(saveBtn);
    await waitFor(() => {
      expect(updateLogConfig).toHaveBeenCalledWith({
        maxFlashLogFiles: 60,
        maxFlashLogDays: 30,
        maxFlashLogMb: 50,
        maxAppLogMb: 2,
      });
    });

    await userEvent.click(screen.getByRole("button", { name: "立即清理" }));
    await waitFor(() => {
      expect(screen.getByText(/已清理 3 个过期日志项/)).toBeTruthy();
    });

    await userEvent.click(
      screen.getByRole("button", { name: "打开刷机日志目录" }),
    );
    await waitFor(() => {
      expect(appendAppLog).toHaveBeenCalledWith(
        "WARN",
        "reveal-flash-logs",
        "missing folder",
      );
    });

    exportDiagnosticBundle.mockResolvedValueOnce({
      path: "/tmp/diag.zip",
      sizeBytes: 2048,
      includedFiles: 4,
      hasCrashMarker: true,
    });
    await userEvent.click(
      screen.getByRole("button", { name: "导出诊断包 (.zip)" }),
    );
    await waitFor(() => {
      expect(exportDiagnosticBundle).toHaveBeenCalledWith({ locale: "zh-CN" });
      expect(screen.getByText(/已导出诊断包（4 个文件/)).toBeTruthy();
    });
  });

  it("preserves dirty draft on disabled flip, compares numeric values for dirty, and ignores stale load responses", async () => {
    let resolveStale!: (value: typeof sampleOverview) => void;
    getLogOverview
      .mockResolvedValueOnce(sampleOverview)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockResolvedValueOnce({
        ...sampleOverview,
        flashLogCount: 9,
      });

    const { rerender } = render(
      <ToastProvider>
        <LogSettingsPanel disabled={false} />
      </ToastProvider>,
    );

    const filesInput = (await screen.findByLabelText(
      "最多保留刷机日志数",
    )) as HTMLInputElement;
    const saveBtn = screen.getByRole("button", {
      name: "保存",
    }) as HTMLButtonElement;

    await userEvent.clear(filesInput);
    await userEvent.type(filesInput, "0100");
    expect(saveBtn.disabled).toBe(true);

    await userEvent.clear(filesInput);
    await userEvent.type(filesInput, "120");
    expect(saveBtn.disabled).toBe(false);

    rerender(
      <ToastProvider>
        <LogSettingsPanel disabled />
      </ToastProvider>,
    );
    rerender(
      <ToastProvider>
        <LogSettingsPanel disabled={false} />
      </ToastProvider>,
    );
    rerender(
      <ToastProvider>
        <LogSettingsPanel disabled />
      </ToastProvider>,
    );
    rerender(
      <ToastProvider>
        <LogSettingsPanel disabled={false} />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/9 个刷机日志/)).toBeTruthy();
    });
    expect(filesInput.value).toBe("120");
    expect(saveBtn.disabled).toBe(false);

    resolveStale({ ...sampleOverview, flashLogCount: 1 });
    await waitFor(() => {
      expect(screen.getByText(/9 个刷机日志/)).toBeTruthy();
    });
  });
});
