import { cleanup } from "@testing-library/react";
import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, vi } from "vitest";
import { call } from "../src/api/transport";
import { setLanguage } from "../src/i18n";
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
    throw new Error("desktop only");
  },
}));

export const readClipboardText = vi.fn(() => Promise.resolve(""));

vi.mock("../src/api/shell", () => ({
  SOURCE_REPOSITORY: "https://github.com/Tinnci/spm-selftest-oss",
  openRepository: () => Promise.resolve(),
  appVersion: () => Promise.resolve("0.1.0"),
  revealPath: vi.fn(),
  copyText: vi.fn(),
  readClipboardText: () => readClipboardText(),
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
      devices: [
        {
          serial: "UNI001",
          state: "device",
          model: "DemoProduct",
          product: "DemoProduct",
          device: "demo",
        },
      ],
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

afterEach(() => {
  cleanup();
  clearMocks();
  vi.mocked(call).mockReset();
});

beforeEach(async () => {
  window.localStorage.removeItem("spm.selftest.preferences.v1");
  window.localStorage.removeItem("spm-direct-flash-recent");
  window.localStorage.removeItem("spm-firmware-origins-v1");
  await setLanguage("en");
  setTheme("light");
});
