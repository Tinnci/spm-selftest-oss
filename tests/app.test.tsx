import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { call } from "../src/api/transport";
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
    throw new Error("desktop only");
  },
}));

const openRepository = vi.fn(() => Promise.resolve());
const getCrashMarker = vi.fn<() => Promise<unknown>>(() =>
  Promise.resolve(null),
);
const dismissCrashMarker = vi.fn(() => Promise.resolve());
const exportDiagnosticBundle = vi.fn<() => Promise<unknown>>(() =>
  Promise.resolve(null),
);

vi.mock("../src/api/shell", () => ({
  SOURCE_REPOSITORY: "https://github.com/Tinnci/spm-selftest-oss",
  openRepository: () => openRepository(),
  appVersion: () => Promise.resolve("0.1.0"),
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
  exportDiagnosticBundle: () => exportDiagnosticBundle(),
  getCrashMarker: () => getCrashMarker(),
  dismissCrashMarker: () => dismissCrashMarker(),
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

afterEach(() => {
  cleanup();
  clearMocks();
});

beforeEach(async () => {
  window.localStorage.removeItem("spm.selftest.preferences.v1");
  await setLanguage("en");
  setTheme("light");
});

describe("App shell", () => {
  it("opens the tool group from a missing Android tools reminder and keeps the installation choices", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_tools_overview")
        return {
          tools: [
            {
              kind: "adb",
              valid: false,
              source: "missing",
              path: null,
              warning: null,
            },
          ],
          missingFromPath: [],
        } as T;
      return undefined as T;
    });
    render(<App />);
    const action = await screen.findByText(
      "Set up tools",
      {},
      { timeout: 5000 },
    );
    expect(
      invoke.mock.calls.some(([name]) => name === "add_tool_to_path"),
    ).toBe(false);
    await userEvent.setup().click(action);
    const dialog = within(
      await screen.findByRole("dialog", { name: "Settings" }),
    );
    const download = await dialog.findByText("Google download");
    await waitFor(() => expect(download.closest("details")?.open).toBe(true));
    expect(dialog.getByText(/Google CDN/)).toBeTruthy();
    expect(
      invoke.mock.calls.some(([name]) => name === "add_tool_to_path"),
    ).toBe(false);
  });
  it("routes Fastboot flashing, UNISOC reboot, and the vendor tool", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    const responses: Record<string, unknown> = {
      flash_tools_overview: {
        tools: [
          {
            kind: "adb",
            valid: true,
            source: "auto",
            path: "/sdk/platform-tools/adb",
            warning: null,
          },
          {
            kind: "fastboot",
            valid: true,
            source: "auto",
            path: "/usr/bin/fastboot",
            warning: null,
          },
        ],
        missingFromPath: ["adb"],
        configPath: null,
        everythingAvailable: false,
      },
      flash_cache_overview: {
        config: {
          enabled: true,
          cacheDir: null,
          maxBytes: 21474836480,
          minFreeBytes: 5368709120,
        },
        resolvedDir: "C:\\cache",
        usedBytes: 0,
        entryCount: 0,
        entries: [],
        logPath: "C:\\cache\\firmware-cache.jsonl",
        recentLogs: [],
      },
      flash_tools: {
        fastboot: "fastboot",
        adb: true,
        catalog: true,
        mtk: true,
        unisoc: true,
        partitions: ["boot"],
      },
      vendor_flash_engines: { mtk_v5: true, mtk_v6: true, unisoc: true },
      check_firmware_source: {
        path: "smb://server/share/fw",
        files: [
          { name: "test.pac", bytes: 512, error: null },
          { name: "boot.img", bytes: 1024, error: null },
          { name: "denied.pac", bytes: 512, error: "Access denied" },
        ],
      },
      vendor_flash_run: null,
      read_firmware_catalog: { state: "blocked", links: [] },
      flash_devices: ["DEMO001"],
      flash_adb_devices: [{ serial: "TEST002", model: "Unisoc test" }],
      flash_adb_vendor: "Unisoc",
      flash_reboot: true,
      flash_probe: { product: "demo", unlocked: true, userspace: false },
      flash_image: null,
    };
    invoke.mockImplementation(
      async <T,>(command: string) => responses[command] as T,
    );
    try {
      render(<App />);
      const user = userEvent.setup();
      await user.click(screen.getAllByRole("button", { name: "Settings" })[0]);
      const dialog = within(
        await screen.findByRole("dialog", { name: "Settings" }),
      );
      await user.click(dialog.getByText("Firmware flashing"));
      expect(await dialog.findByText(/^ADB found outside PATH/)).toBeTruthy();
      expect(dialog.getByText("/sdk/platform-tools/adb")).toBeTruthy();
      await user.click(
        dialog.getByRole("button", { name: "Detect tools and devices" }),
      );
      fireEvent.change(
        dialog.getByLabelText("Firmware folder or SMB share (optional)"),
        { target: { value: "smb://server/share/fw" } },
      );
      await user.click(dialog.getByRole("button", { name: "Check folder" }));
      await dialog.findByText(/Firmware folder listed/);
      expect(invoke).toHaveBeenCalledWith("check_firmware_source", {
        folder: "smb://server/share/fw",
      });
      await user.click(
        dialog.getByRole("button", { name: "Check firmware catalog" }),
      );
      await dialog.findByText(
        "The catalog redirected or network access was blocked.",
      );
      expect(invoke).toHaveBeenCalledWith("read_firmware_catalog");
      await user.selectOptions(
        await dialog.findByLabelText("Vendor package engine"),
        "unisoc",
      );
      const vendorFlash = dialog.getByRole("button", {
        name: "Select package and confirm flashing",
      });
      expect(vendorFlash).toHaveProperty("disabled", true);
      await user.type(dialog.getByLabelText("COM port number"), "5");
      expect(vendorFlash).toHaveProperty("disabled", false);
      expect(dialog.getByRole("option", { name: /denied.pac/ })).toHaveProperty(
        "disabled",
        true,
      );
      await user.selectOptions(
        dialog.getByLabelText("Firmware file"),
        "test.pac",
      );
      await user.click(
        dialog.getByRole("button", { name: "Stage package and confirm flash" }),
      );
      expect(invoke).toHaveBeenCalledWith(
        "vendor_flash_run",
        expect.objectContaining({
          request: {
            vendor: "unisoc",
            port: 5,
            useAuth: false,
            reset: true,
            chinese: false,
            sourceFolder: "smb://server/share/fw",
            firmwareName: "test.pac",
          },
        }),
      );
      await user.selectOptions(
        dialog.getByLabelText("Firmware file"),
        "boot.img",
      );
      await user.selectOptions(
        await dialog.findByLabelText("Device serial"),
        "DEMO001",
      );
      await user.click(
        dialog.getByRole("button", { name: "Read device info" }),
      );
      const confirm = await dialog.findByRole("button", {
        name: "Stage and confirm flash",
      });
      expect(confirm).toHaveProperty("disabled", true);
      await user.type(
        dialog.getByLabelText("Product name supported by the image"),
        "demo",
      );
      await user.click(confirm);
      expect(invoke).toHaveBeenCalledWith("flash_image", {
        request: {
          serial: "DEMO001",
          partition: "boot",
          product: "demo",
          rebootAfter: false,
          chinese: false,
          sourceFolder: "smb://server/share/fw",
          firmwareName: "boot.img",
        },
      });
      const rebootDevice = dialog.getByLabelText("Device to reboot");
      await user.selectOptions(rebootDevice, "fastboot:DEMO001");
      expect(dialog.queryByRole("option", { name: /autodloader/ })).toBeNull();
      await user.selectOptions(rebootDevice, "adb:TEST002");
      await dialog.findByRole("option", { name: /autodloader/ });
      await user.selectOptions(
        dialog.getByLabelText("Reboot to"),
        "autodloader",
      );
      await user.click(dialog.getByRole("button", { name: "Reboot device" }));
      expect(invoke).toHaveBeenCalledWith("flash_reboot", {
        transport: "adb",
        serial: "TEST002",
        target: "autodloader",
        chinese: false,
      });
      await dialog.findByText(/Reboot request sent/);
      await user.click(
        dialog.getByRole("button", { name: "UNISOC ResearchDownload" }),
      );
      expect(invoke).toHaveBeenCalledWith("launch_flash_vendor", {
        vendor: "unisoc",
      });
    } finally {
      invoke.mockReset();
    }
  }, 15_000);

  it("switches theme from the appbar", async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Switch to dark" }));
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );
    expect(
      screen.getByRole("button", { name: "Switch to light" }),
    ).toBeTruthy();
  });

  it("starts with groups collapsed and opens them on click", async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button", { name: "Settings" })[0]);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(dialog.querySelectorAll("details[open]")).toHaveLength(0);

    const appearance = within(dialog).getByText("Appearance");
    const appearanceGroup = appearance.closest("details");
    await user.hover(appearance);
    expect(appearanceGroup?.open).toBe(false);
    await user.click(appearance);
    expect(appearanceGroup?.open).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Light" })).toBeTruthy();
    await user.click(appearance);
    expect(appearanceGroup?.open).toBe(false);

    const data = within(dialog).getByText("Data");
    await user.click(data);
    expect(await within(dialog).findByText("/tmp/self-tests")).toBeTruthy();
    expect(data.closest("details")?.open).toBe(true);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getAllByRole("button", { name: "Settings" })[0]);
    expect(
      (await screen.findByRole("dialog")).querySelectorAll("details[open]"),
    ).toHaveLength(0);
  });

  it("links to the open-source repository in About", async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button", { name: "Settings" })[0]);
    await user.click(await screen.findByText("About"));
    const repository = await screen.findByRole("link", {
      name: "GitHub repository",
    });
    expect(repository.getAttribute("href")).toBe(
      "https://github.com/Tinnci/spm-selftest-oss",
    );
    expect(screen.getByText("Apache-2.0")).toBeTruthy();
    expect(screen.getByText("Made with love in Shanghai")).toBeTruthy();
    await user.click(repository);
    expect(openRepository).toHaveBeenCalledOnce();
  });

  it("switches language from the appbar", async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Switch language" }));
    expect(
      await screen.findByRole("heading", { name: "设备自测" }),
    ).toBeTruthy();
  });

  it("persists record badge visibility", async () => {
    const { unmount } = render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button", { name: "Settings" })[0]);
    await user.click(screen.getByText("Record card badges"));
    await user.click(await screen.findByRole("checkbox", { name: "Chipset" }));
    unmount();
    render(<App />);
    await user.click(screen.getAllByRole("button", { name: "Settings" })[0]);
    await user.click(screen.getByText("Record card badges"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Chipset",
        })
      ).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("persists workbook and sheet names", async () => {
    const { unmount } = render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button", { name: "Settings" })[0]);
    await user.click(screen.getByText("Excel export"));
    await user.type(
      screen.getByRole("textbox", { name: "Filename template" }),
      "QA report",
    );
    await user.type(
      screen.getByRole("textbox", { name: "GMS & Baseline" }),
      "Build",
    );
    await user.click(
      screen.getByRole("button", { name: "Save export settings" }),
    );
    expect(readPreferences().xlsx).toMatchObject({
      filename: "QA report",
      sheetNames: ["Build", "", "", ""],
    });
    unmount();
    render(<App />);
    await user.click(screen.getAllByRole("button", { name: "Settings" })[0]);
    await user.click(screen.getByText("Excel export"));
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "GMS & Baseline" })
        .value,
    ).toBe("Build");
  });

  it("saves export field order and visibility", async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button", { name: "Settings" })[0]);
    await user.click(screen.getByText("Excel export"));
    const gms = screen.getByText("GMS & Baseline · Fields and order");
    await user.click(gms);
    expect(gms.closest("details")?.open).toBe(true);
    await user.click(
      screen.getByRole("button", { name: "Move Record name up" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Record ID" }));
    await user.click(
      screen.getByRole("button", { name: "Save export settings" }),
    );
    expect(readPreferences().xlsx.fields.slice(0, 2)).toEqual([
      { key: "@name", enabled: true },
      { key: "@id", enabled: false },
    ]);
  });

  it("preserves Self-Test state and pauses shortcuts when switching modes", async () => {
    render(<App />);
    const user = userEvent.setup();
    const search = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Filter by model / build / serial / note",
    });
    await user.type(search, "helio");
    expect(search.value).toBe("helio");

    await user.click(screen.getByRole("button", { name: "Guide" }));
    await screen.findByRole("heading", { name: "Welcome to SPM Self-Test" });
    await user.keyboard("n");
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "SPM Self-Test" }));
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Filter by model / build / serial / note",
      }).value,
    ).toBe("helio");
  });

  it("shows a dismissible crash-recovery banner with export and dismiss actions", async () => {
    getCrashMarker.mockResolvedValueOnce({
      version: "0.1.70",
      os: "linux",
      arch: "x86_64",
      pid: 1234,
      thread: "main",
      location: "src/main.rs:42",
      message: "panic test",
      timestampUtc: "2026-12-19T10:00:00Z",
    });
    exportDiagnosticBundle.mockResolvedValueOnce({
      path: "/tmp/bundle.zip",
      sizeBytes: 1024,
      includedFiles: 3,
      hasCrashMarker: true,
    });
    render(<App />);
    const user = userEvent.setup();
    const banner = await screen.findByRole("alert", {
      name: "Previous session ended unexpectedly",
    });
    expect(banner.textContent).toContain("src/main.rs:42");

    await user.click(
      screen.getByRole("button", { name: "Export diagnostics" }),
    );
    expect(exportDiagnosticBundle).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismissCrashMarker).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("alert", {
        name: "Previous session ended unexpectedly",
      }),
    ).toBeNull();
  });

  it("restores crash-recovery banner and shows toast when dismissCrashMarker fails", async () => {
    getCrashMarker.mockResolvedValueOnce({
      version: "0.1.70",
      os: "linux",
      arch: "x86_64",
      pid: 1234,
      thread: "main",
      location: "src/main.rs:99",
      message: "panic test",
      timestampUtc: "2026-12-19T10:00:00Z",
    });
    dismissCrashMarker.mockRejectedValueOnce(new Error("permission denied"));
    render(<App />);
    const user = userEvent.setup();
    await screen.findByRole("alert", {
      name: "Previous session ended unexpectedly",
    });

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => {
      expect(
        screen.getByRole("alert", {
          name: "Previous session ended unexpectedly",
        }),
      ).toBeTruthy();
      expect(screen.getAllByText("permission denied").length).toBeGreaterThan(
        0,
      );
    });
  });
});
