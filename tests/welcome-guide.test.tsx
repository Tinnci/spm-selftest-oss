import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WelcomeGuide } from "../src/components/welcome-guide";
import App from "../src/App";
import { setLanguage } from "../src/i18n";
import { readPreferences } from "../src/preferences";
import { setTheme } from "../src/theme";

vi.mock("../src/api/transport", () => ({
  desktop: () => true,
  call: vi.fn(),
  formatErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
  formatErrorWithStack: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
  truncateLogText: (text: string) => text,
  desktopOnly: () => {
    throw Object.assign(new Error("desktop only"), { code: "unsupported" });
  },
}));

vi.mock("../src/api/shell", () => ({
  SOURCE_REPOSITORY: "https://github.com/Tinnci/spm-selftest-oss",
  openRepository: vi.fn(),
  appVersion: () => Promise.resolve("0.1.1"),
  revealPath: vi.fn(),
  copyText: vi.fn(),
  appendAppLog: vi.fn(() => Promise.resolve()),
  markSmokeReady: vi.fn(() => Promise.resolve()),
  runShellAction: vi.fn(
    (_scope: string, action: () => Promise<unknown>) => void action(),
  ),
  getLogOverview: vi.fn(() =>
    Promise.resolve({
      config: {
        maxFlashLogFiles: 100,
        maxFlashLogDays: 30,
        maxFlashLogMb: 50,
        maxAppLogMb: 2,
      },
      appLogPath: String.raw`C:\logs\app.log`,
      appLogBytes: 128,
      appLogBackupBytes: 0,
      flashLogDir: String.raw`C:\logs\direct-flash-logs`,
      flashLogCount: 0,
      flashLogBytes: 0,
      otherFlashLogBytes: 0,
      vendorLogCount: 0,
      vendorLogBytes: 0,
    }),
  ),
  updateLogConfig: vi.fn(),
  pruneFlashLogsNow: vi.fn(),
  exportDiagnosticBundle: vi.fn(() => Promise.resolve(null)),
  getCrashMarker: vi.fn(() => Promise.resolve(null)),
  dismissCrashMarker: vi.fn(() => Promise.resolve()),
}));

vi.mock("../src/api/session", () => ({
  onCaptionMax: () => Promise.resolve(() => {}),
  watchWindow: () => () => {},
  minimizeWindow: vi.fn(),
  toggleMaximizeWindow: vi.fn(),
  closeWindow: vi.fn(),
}));

vi.mock("../src/api/self_test", () => ({
  selfTestEnv: () =>
    Promise.resolve({
      adb_found: true,
      adb_path: "/usr/bin/adb",
      adb_version: "1.0.41",
      devices: [],
      error: null,
    }),
  selfTestList: () => Promise.resolve([]),
  selfTestGet: vi.fn(),
  selfTestRun: vi.fn(),
  selfTestUpdateMeta: vi.fn(),
  selfTestDelete: vi.fn(),
  selfTestDiff: vi.fn(),
  selfTestExportFile: vi.fn(),
  selfTestStorage: () => Promise.resolve("/tmp/self-tests"),
  selfTestRename: vi.fn(),
  CURRENT_CHECK_RULES_VERSION: 2,
  selfTestRecheck: vi.fn(),
  selfTestPreviewRecheck: vi.fn(),
  selfTestPreviewRecheckOutdated: vi.fn(),
  selfTestRecheckOutdated: vi.fn(),
  selfTestAdbRestart: vi.fn(),
  selfTestWaitDevice: vi.fn(),
}));

afterEach(cleanup);

beforeEach(async () => {
  window.localStorage.removeItem("spm.selftest.preferences.v1");
  await setLanguage("en");
  setTheme("light");
});

describe("Welcome guide", () => {
  it("distinguishes automatic checks from review and shows release-specific verification steps", async () => {
    await setLanguage("zh-CN");
    const user = userEvent.setup();
    render(<WelcomeGuide onStart={vi.fn()} onOpenSettings={vi.fn()} />);
    const values = (name: string) =>
      Array.from(
        screen
          .getByRole("rowheader", { name })
          .closest("tr")!
          .querySelectorAll("td"),
        (el) => el.dataset.rule,
      );
    expect(values("BaseOS")).toEqual(["empty", "empty", "match", "empty"]);
    expect(values("FirstAPI")).toEqual([
      "required",
      "required",
      "frozen",
      "sdk",
    ]);
    expect(values("补丁日期不变")).toEqual([
      "warn",
      "exception",
      "warn",
      "warn",
    ]);
    expect(values("屏幕密度变化")).toEqual(["warn", "warn", "block", "warn"]);
    expect(values("其他 CDD 冻结项变化")).toEqual([
      "compare",
      "compare",
      "block",
      "compare",
    ]);
    expect(values("系统特性增删")).toEqual([
      "compare",
      "compare",
      "block",
      "compare",
    ]);
    expect(values("软件包增删")).toEqual([
      "compare",
      "compare",
      "warn",
      "compare",
    ]);
    expect(values("Unisoc 交付物")).toEqual([
      "required",
      "required",
      "optional",
      "recommended",
    ]);
    for (const [code, text] of [
      ["IR", "首次发布的 API"],
      ["MR", "基线补丁是否仍有效"],
      ["SMR", "基线系统指纹"],
      ["LR", "不相等会阻断"],
    ]) {
      const button = screen.getByRole("button", { name: code });
      await user.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      const table = screen.getByRole("table");
      expect(table.textContent).toContain(text);
      expect(table.textContent).not.toContain("guide.");
      expect(table.querySelectorAll(".guide-method")).toHaveLength(8);
    }
    await user.click(screen.getByRole("button", { name: "全部对比" }));
    expect(screen.getAllByRole("columnheader")).toHaveLength(5);
  });

  it("opens the guide from rail or strip and persists dismissal", async () => {
    const { unmount } = render(<App />);
    const user = userEvent.setup();

    expect(screen.getByRole("region", { name: "Welcome guide" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Guide" }));
    expect(
      await screen.findByRole("heading", { name: "Welcome to SPM Self-Test" }),
    ).toBeTruthy();
    expect(screen.getByText("Test Type Reference")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Start collecting" }));
    expect(
      await screen.findByRole("heading", { name: "Self-Test" }),
    ).toBeTruthy();
    expect(readPreferences().guideDismissed).toBe(true);
    expect(screen.queryByRole("region", { name: "Welcome guide" })).toBeNull();

    unmount();
    render(<App />);
    expect(screen.queryByRole("region", { name: "Welcome guide" })).toBeNull();
  });
});
