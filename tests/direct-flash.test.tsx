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
import { DirectFlashDialog } from "../src/components/direct-flash-dialog";
import { VendorFlashPanel } from "../src/components/vendor-flash-panel";
import { call } from "../src/api/transport";
import { copyText, revealPath } from "../src/api/shell";
import { setLanguage } from "../src/i18n";
import { formatTransferStats } from "../src/selftest/flash-i18n";
import { setTheme } from "../src/theme";

vi.mock("../src/api/transport", () => ({
  desktop: () => true,
  call: vi.fn(),
  desktopOnly: () => {
    throw new Error("desktop only");
  },
}));

const readClipboardText = vi.fn(() => Promise.resolve(""));

vi.mock("../src/api/shell", () => ({
  SOURCE_REPOSITORY: "https://github.com/Tinnci/spm-selftest-oss",
  openRepository: () => Promise.resolve(),
  appVersion: () => Promise.resolve("0.1.0"),
  revealPath: vi.fn(),
  copyText: vi.fn(),
  readClipboardText: () => readClipboardText(),
  appendAppLog: vi.fn(() => Promise.resolve()),
  getAppLogPath: vi.fn(() => Promise.resolve(String.raw`C:\logs\app.log`)),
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
      flashLogDir: String.raw`C:\logs\direct-flash-logs`,
      flashLogCount: 0,
      flashLogBytes: 0,
    }),
  ),
  updateLogConfig: vi.fn(),
  pruneFlashLogsNow: vi.fn(),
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
  selfTestRecheck: vi.fn(),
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

describe("Direct version flashing", () => {
  it("restores an evicted cache entry without starting a flash", async () => {
    mockIPC(() => undefined);
    const expired = "D:/cache/e/expired/p/build.zip";
    const origin = "D:/original/build.zip";
    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_cache_overview")
          return { entries: [], origins: [[expired, origin]] } as T;
        if (command === "flash_resolve_version") {
          if (args?.path === expired)
            throw new Error("Could not access build.zip (os error 2)");
          return {
            normalizedPath: origin,
            candidates: [],
            partitions: [],
            engineAvailable: false,
            summary: "Original firmware",
          } as T;
        }
        if (command === "flash_discover_targets")
          return { targets: [], multipleMatches: false } as T;
        return undefined as T;
      },
    );
    render(
      <DirectFlashDialog
        open
        onOpenChange={() => {}}
        language="en"
        collecting={false}
        initialPath={expired}
        initialPathSeq={1}
        autoStart
      />,
    );
    await screen.findByText("Original firmware");
    expect(invoke).toHaveBeenCalledWith("flash_resolve_version", {
      path: origin,
    });
    expect(
      invoke.mock.calls.some(
        ([command]) => command === "flash_execute_version",
      ),
    ).toBe(false);
  });

  it("downloads an approved remote file and inspects only the local copy after access is denied", async () => {
    mockIPC(() => undefined);
    const remote = String.raw`\\nas\Publish\build.zip`;
    const local = String.raw`D:\Firmware\build.zip`;
    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_tools") return { firmware_download: true } as T;
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_discover_targets") {
          return { targets: [], multipleMatches: false } as T;
        }
        if (command === "flash_resolve_version") {
          if (args?.path === remote)
            throw new Error("Access denied (os error 5)");
          return {
            normalizedPath: local,
            candidates: [],
            partitions: [],
            engineAvailable: false,
          } as T;
        }
        if (command === "download_firmware")
          return { path: local, bytes: 42, sha256: "digest" } as T;
        return undefined as T;
      },
    );
    render(<App />);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Direct flash by path" }),
    );
    const dialog = within(
      await screen.findByRole("main", { name: "Direct version flashing" }),
    );
    const input = dialog.getByLabelText("Firmware version path");
    await user.type(input, remote);
    await user.click(dialog.getByRole("button", { name: "Inspect" }));
    await dialog.findByText("Access denied (os error 5)");
    expect(invoke).not.toHaveBeenCalledWith(
      "download_firmware",
      expect.anything(),
    );
    await user.click(
      await dialog.findByRole("button", {
        name: "Download and inspect locally",
      }),
    );
    expect(invoke).toHaveBeenCalledWith(
      "download_firmware",
      expect.objectContaining({ path: remote }),
    );
    expect(invoke).toHaveBeenCalledWith("flash_resolve_version", {
      path: local,
    });
    expect(input).toHaveProperty("value", local);
    expect(await dialog.findByTitle(remote)).toBeTruthy();
    vi.mocked(copyText).mockResolvedValue(undefined);
    await user.click(dialog.getAllByLabelText("Copy full path")[0]);
    expect(copyText).toHaveBeenCalledWith(remote);
    await user.click(dialog.getByText("Edit path"));
    expect(dialog.getByLabelText("Firmware version path")).toHaveProperty(
      "value",
      local,
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "flash_execute_version",
      expect.anything(),
    );
  });

  it("auto-selects a single recommended UNISOC device, flashes, and offers Self-Test capture chaining", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_discover_targets") {
          const hasPath = Boolean(args?.path);
          return {
            targets: [
              {
                id: "adb:UNI001",
                transport: "adb",
                label: "ADB · UNI001 · DemoProduct",
                serial: "UNI001",
                port: null,
                model: "DemoProduct",
                product: "DemoProduct",
                socVendor: "Unisoc",
                socModel: "T606",
                unlocked: null,
                userspace: null,
                compatibility: hasPath ? "recommended" : "compatible",
                score: hasPath ? 100 : 50,
                reasons: hasPath
                  ? ["ADB device uses UNISOC SoC"]
                  : ["Connected via ADB"],
                modePlan: {
                  currentMode: "android_adb",
                  requiredMode: hasPath ? "unisoc_download" : "unknown",
                  transition: hasPath ? "automatic" : "manual_required",
                  commandHint: hasPath ? "adb reboot autodloader" : null,
                  instruction: hasPath
                    ? "Will automatically run `adb reboot autodloader` and wait for the UNISOC COM port."
                    : "Select a firmware version to evaluate download mode.",
                },
              },
            ],
            recommendedId: hasPath ? "adb:UNI001" : null,
            multipleMatches: false,
            defaultModeGuidance: "UNISOC PAC requires Download Mode.",
          } as T;
        }
        if (command === "flash_resolve_version") {
          return {
            inputPath: "D:\\Firmware\\V1.2.pac",
            normalizedPath: "D:\\Firmware\\V1.2.pac",
            isRemote: false,
            isArchive: false,
            engine: "unisoc",
            selectedFile: "V1.2.pac",
            summary: "DemoProduct · V1.2 · 12 entries",
            packageProduct: "DemoProduct",
            packageChip: null,
            candidates: [],
            daPath: null,
            authPath: null,
            partitions: [],
            engineAvailable: true,
            engineHint: null,
            needsStaging: false,
          } as T;
        }
        if (command === "flash_execute_version") {
          return {
            engine: "unisoc",
            verified: true,
            logPath: "C:\\cache\\flash.log",
            output: "Download Result = Passed;",
            resolvedFile: "V1.2.pac",
            port: 5,
            adbSerial: "UNI001",
          } as T;
        }
        return undefined as T;
      },
    );

    render(<App />);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Direct flash by path" }),
    );
    const dialog = within(
      await screen.findByRole("main", { name: "Direct version flashing" }),
    );
    await user.type(
      dialog.getByLabelText("Firmware version path"),
      "D:\\Firmware\\V1.2.pac",
    );
    await user.click(dialog.getByRole("button", { name: "Inspect" }));
    await dialog.findByText("UNISOC · PAC");
    await dialog.findByText("Recommended");
    await dialog.findByText("Auto download mode");
    await dialog.findByText("adb reboot autodloader");

    await user.click(dialog.getByRole("button", { name: "Flash version" }));

    expect(invoke).toHaveBeenCalledWith(
      "flash_execute_version",
      expect.objectContaining({
        request: expect.objectContaining({
          path: "D:\\Firmware\\V1.2.pac",
          adbSerial: "UNI001",
          reset: true,
          waitAdb: false,
          chinese: false,
        }),
      }),
    );
    await dialog.findByText(/Flashed V1\.2\.pac/);
    const captureBtn = await dialog.findByRole("button", {
      name: "Capture Self-Test Now",
    });
    await user.click(captureBtn);
    await screen.findByDisplayValue("Flashed: V1.2.pac");
  });

  it("supports sequential multi-device batch queue and requires explicit choice in single mode", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_discover_targets") {
        return {
          targets: [
            {
              id: "adb:UNI001",
              transport: "adb",
              label: "ADB · UNI001 · DeviceA",
              serial: "UNI001",
              port: null,
              model: "DeviceA",
              product: "DeviceA",
              socVendor: "Unisoc",
              socModel: "T606",
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 90,
              reasons: ["ADB device uses UNISOC SoC"],
              modePlan: {
                currentMode: "android_adb",
                requiredMode: "unisoc_download",
                transition: "automatic",
                commandHint: "adb reboot autodloader",
                instruction: "Will automatically run `adb reboot autodloader`.",
              },
            },
            {
              id: "adb:UNI002",
              transport: "adb",
              label: "ADB · UNI002 · DeviceB",
              serial: "UNI002",
              port: null,
              model: "DeviceB",
              product: "DeviceB",
              socVendor: "Unisoc",
              socModel: "T606",
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 90,
              reasons: ["ADB device uses UNISOC SoC"],
              modePlan: {
                currentMode: "android_adb",
                requiredMode: "unisoc_download",
                transition: "automatic",
                commandHint: "adb reboot autodloader",
                instruction: "Will automatically run `adb reboot autodloader`.",
              },
            },
          ],
          recommendedId: "adb:UNI001",
          multipleMatches: true,
          defaultModeGuidance: "UNISOC PAC requires Download Mode.",
        } as T;
      }
      if (command === "flash_resolve_version") {
        return {
          inputPath: "D:\\Firmware\\V1.2.pac",
          normalizedPath: "D:\\Firmware\\V1.2.pac",
          isRemote: false,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "V1.2.pac",
          summary: "Demo · V1.2",
          packageProduct: null,
          packageChip: null,
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_execute_batch") {
        return {
          engine: "unisoc",
          resolvedFile: "V1.2.pac",
          passed: 2,
          failed: 0,
          outcomes: [
            {
              targetId: "adb:UNI001",
              targetLabel: "ADB · UNI001 · DeviceA",
              status: "passed",
              result: null,
              error: null,
            },
            {
              targetId: "adb:UNI002",
              targetLabel: "ADB · UNI002 · DeviceB",
              status: "passed",
              result: null,
              error: null,
            },
          ],
        } as T;
      }
      return undefined as T;
    });

    render(<App />);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Direct flash by path" }),
    );
    const dialog = within(
      await screen.findByRole("main", { name: "Direct version flashing" }),
    );
    await user.type(
      dialog.getByLabelText("Firmware version path"),
      "D:\\Firmware\\V1.2.pac",
    );
    await user.click(dialog.getByRole("button", { name: "Inspect" }));
    await dialog.findByText(/Multiple compatible devices are connected/);
    expect(
      dialog.getByRole("button", { name: "Flash version" }),
    ).toHaveProperty("disabled", true);

    await user.click(dialog.getByRole("checkbox", { name: "Batch queue" }));
    await user.click(dialog.getByRole("checkbox", { name: /ADB · UNI001/ }));
    await user.click(dialog.getByRole("checkbox", { name: /ADB · UNI002/ }));
    await user.click(dialog.getByRole("button", { name: "Flash queue (2)" }));

    expect(invoke).toHaveBeenCalledWith(
      "flash_execute_batch",
      expect.objectContaining({
        request: expect.objectContaining({
          path: "D:\\Firmware\\V1.2.pac",
          targets: [
            expect.objectContaining({ id: "adb:UNI001", adbSerial: "UNI001" }),
            expect.objectContaining({ id: "adb:UNI002", adbSerial: "UNI002" }),
          ],
        }),
      }),
    );
    await dialog.findByText(
      /Batch finished for V1\.2\.pac: 2 passed, 0 failed/,
    );
  });

  it("loads flash history and allows reusing a historical path", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") {
        return [
          {
            id: "hist-1",
            timestamp: "2026-11-30T10:00:00Z",
            inputPath: "\\\\nas\\fw\\SMR.pac",
            resolvedFile: "SMR.pac",
            engine: "unisoc",
            targetLabel: "COM5",
            serial: null,
            port: 5,
            status: "passed",
            verified: true,
            error: null,
            logPath: null,
          },
        ] as T;
      }
      if (command === "flash_discover_targets") {
        return {
          targets: [],
          recommendedId: null,
          multipleMatches: false,
          defaultModeGuidance: "Select a firmware version.",
        } as T;
      }
      if (command === "flash_resolve_version") {
        return {
          inputPath: "\\\\nas\\fw\\SMR.pac",
          normalizedPath: "\\\\nas\\fw\\SMR.pac",
          isRemote: true,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "SMR.pac",
          summary: "Restored SMR.pac",
          packageProduct: null,
          packageChip: null,
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: true,
        } as T;
      }
      return undefined as T;
    });

    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Direct Flash" }));
    const dialog = within(
      await screen.findByRole("main", { name: "Direct version flashing" }),
    );
    await dialog.findByText("SMR.pac");
    await user.click(dialog.getByRole("button", { name: "Use path" }));
    await dialog.findByText("Restored SMR.pac");
  });

  it("pastes a quoted Windows Explorer path from clipboard and inspects it", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    readClipboardText.mockResolvedValueOnce('"D:\\Firmware\\Quoted.pac"');
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_discover_targets") {
        return {
          targets: [],
          recommendedId: null,
          multipleMatches: false,
          defaultModeGuidance: "UNISOC PAC requires Download Mode.",
        } as T;
      }
      if (command === "flash_resolve_version") {
        return {
          inputPath: '"D:\\Firmware\\Quoted.pac"',
          normalizedPath: "D:\\Firmware\\Quoted.pac",
          isRemote: false,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "Quoted.pac",
          summary: "Quoted Demo · V1.0",
          packageProduct: null,
          packageChip: null,
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      return undefined as T;
    });

    render(<App />);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Direct flash by path" }),
    );
    const dialog = within(
      await screen.findByRole("main", { name: "Direct version flashing" }),
    );
    await user.click(dialog.getByRole("button", { name: "Paste link" }));
    expect(invoke).toHaveBeenCalledWith("flash_resolve_version", {
      path: '"D:\\Firmware\\Quoted.pac"',
    });
    await dialog.findByText("Quoted Demo · V1.0");
  });

  it("reboots a MediaTek ADB device into download mode and passes mtkRebootMode on flash", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_enter_download_mode") return true as T;
      if (command === "flash_discover_targets") {
        return {
          targets: [
            {
              id: "adb:MTK001",
              transport: "adb",
              label: "ADB · MTK001 · MtkPhone",
              serial: "MTK001",
              port: null,
              model: "MtkPhone",
              product: "MtkPhone",
              socVendor: "MediaTek",
              socModel: "MT6768",
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 95,
              reasons: ["ADB device uses MediaTek SoC"],
              modePlan: {
                currentMode: "android_adb",
                requiredMode: "mtk_vcom",
                transition: "automatic",
                commandHint: "adb reboot (PreLoader VCOM)",
                instruction:
                  "Will automatically reboot via ADB into MediaTek PreLoader/Download VCOM mode.",
              },
            },
          ],
          recommendedId: "adb:MTK001",
          multipleMatches: false,
          defaultModeGuidance: "MediaTek Scatter requires VCOM mode.",
        } as T;
      }
      if (command === "flash_resolve_version") {
        return {
          inputPath: "D:\\Firmware\\MT6768_Android_scatter.txt",
          normalizedPath: "D:\\Firmware\\MT6768_Android_scatter.txt",
          isRemote: false,
          isArchive: false,
          engine: "mtk_v5",
          selectedFile: "MT6768_Android_scatter.txt",
          summary: "MT6768 · EMMC · Download Only",
          packageProduct: null,
          packageChip: "MT6768",
          candidates: [],
          daPath: "D:\\Firmware\\MTK_AllInOne_DA.bin",
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_execute_version") {
        return {
          engine: "mtk_v5",
          verified: true,
          logPath: null,
          output: "OK",
          resolvedFile: "MT6768_Android_scatter.txt",
          port: 7,
          adbSerial: null,
        } as T;
      }
      return undefined as T;
    });

    render(<App />);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Direct flash by path" }),
    );
    const dialog = within(
      await screen.findByRole("main", { name: "Direct version flashing" }),
    );
    await user.type(
      dialog.getByLabelText("Firmware version path"),
      "D:\\Firmware\\MT6768_Android_scatter.txt",
    );
    await user.click(dialog.getByRole("button", { name: "Inspect" }));
    await dialog.findByText("MTK V5 · Scatter");

    await user.selectOptions(
      dialog.getByLabelText("MTK ADB download entry"),
      "download",
    );
    await user.click(
      dialog.getByRole("button", { name: "Enter download mode" }),
    );
    expect(invoke).toHaveBeenCalledWith("flash_enter_download_mode", {
      serial: "MTK001",
      vendor: "MediaTek",
      mode: "download",
      chinese: false,
    });
    await dialog.findByText(/Download mode reboot sent to MTK001/);

    await user.click(dialog.getByRole("button", { name: "Flash version" }));
    expect(invoke).toHaveBeenCalledWith(
      "flash_execute_version",
      expect.objectContaining({
        request: expect.objectContaining({
          adbSerial: "MTK001",
          mtkRebootMode: "download",
        }),
      }),
    );
  });

  it("does not auto-flash the previous firmware when reopened with a new path while inspection is pending", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    const firmwareA = "C:\\cache\\firmware-a.pac";
    const firmwareB = "C:\\cache\\firmware-b.pac";
    let resolveFirmwareB!: (value: unknown) => void;
    const firmwareBPending = new Promise((resolve) => {
      resolveFirmwareB = resolve;
    });

    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_tools") return { firmware_download: true } as T;
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_resolve_version") {
          const requestedPath = String(args?.path ?? "");
          if (requestedPath === firmwareB) {
            return (await firmwareBPending) as T;
          }
          return {
            inputPath: firmwareA,
            normalizedPath: firmwareA,
            isRemote: false,
            isArchive: false,
            engine: "unisoc",
            selectedFile: "firmware-a.pac",
            summary: "Firmware A",
            packageProduct: null,
            packageChip: null,
            candidates: [],
            daPath: null,
            authPath: null,
            partitions: [],
            engineAvailable: true,
            engineHint: null,
            needsStaging: false,
          } as T;
        }
        if (command === "flash_discover_targets") {
          return {
            targets: [
              {
                id: "adb:DEV1",
                transport: "adb",
                label: "DEV1",
                serial: "DEV1",
                port: null,
                model: "Phone",
                product: "phone",
                socVendor: "Unisoc",
                socModel: "T606",
                unlocked: null,
                userspace: null,
                compatibility: "recommended",
                score: 100,
                reasons: [],
                modePlan: {
                  currentMode: "android_adb",
                  requiredMode: "unisoc_download",
                  transition: "automatic",
                  commandHint: "adb reboot autodloader",
                  instruction: "Auto reboot",
                },
              },
            ],
            recommendedId: "adb:DEV1",
            multipleMatches: false,
            defaultModeGuidance: "UNISOC",
          } as T;
        }
        if (command === "flash_execute_version") {
          return {
            engine: "unisoc",
            verified: true,
            logPath: "C:\\cache\\flash.log",
            output: "Passed",
            resolvedFile: "firmware-b.pac",
            port: 5,
            adbSerial: null,
          } as T;
        }
        return undefined as T;
      },
    );

    const view = render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
        initialPath={firmwareA}
        initialPathSeq={1}
        autoStart={false}
      />,
    );

    await screen.findByText("Firmware A");
    expect(invoke).not.toHaveBeenCalledWith(
      "flash_execute_version",
      expect.anything(),
    );

    view.rerender(
      <DirectFlashDialog
        open={false}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
        initialPath={firmwareA}
        initialPathSeq={1}
        autoStart={false}
      />,
    );

    view.rerender(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
        initialPath={firmwareB}
        initialPathSeq={2}
        autoStart={true}
      />,
    );

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "flash_resolve_version",
        expect.objectContaining({ path: firmwareB }),
      );
    });
    expect(invoke).not.toHaveBeenCalledWith(
      "flash_execute_version",
      expect.anything(),
    );

    resolveFirmwareB({
      inputPath: firmwareB,
      normalizedPath: firmwareB,
      isRemote: false,
      isArchive: false,
      engine: "unisoc",
      selectedFile: "firmware-b.pac",
      summary: "Firmware B",
      packageProduct: null,
      packageChip: null,
      candidates: [],
      daPath: null,
      authPath: null,
      partitions: [],
      engineAvailable: true,
      engineHint: null,
      needsStaging: false,
    });

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "flash_execute_version",
        expect.objectContaining({
          request: expect.objectContaining({
            path: firmwareB,
          }),
        }),
      );
    });
    expect(invoke).not.toHaveBeenCalledWith(
      "flash_execute_version",
      expect.objectContaining({
        request: expect.objectContaining({
          path: firmwareA,
        }),
      }),
    );
  });

  it("routes an approved SMB ZIP to Download and inspect locally without calling flash_resolve_version on the UNC path", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    const remote = String.raw`\\fileserver\firmware-share\team\sample_build_v1.zip`;
    const local = String.raw`D:\Cache\sample_build_v1.zip`;

    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_tools") return { firmware_download: true } as T;
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_discover_targets") {
          return { targets: [], multipleMatches: false } as T;
        }
        if (command === "flash_route_path") {
          const p = String(args?.path ?? "");
          if (p === remote) {
            return {
              action: "remote_download",
              normalizedPath: remote,
              reason: null,
              matchedRoot: String.raw`\\fileserver\firmware-share`,
            } as T;
          }
          return {
            action: "local",
            normalizedPath: p,
            reason: null,
            matchedRoot: null,
          } as T;
        }
        if (command === "download_firmware") {
          return { path: local, bytes: 4653897015, sha256: "digest" } as T;
        }
        if (command === "flash_resolve_version") {
          return {
            inputPath: local,
            normalizedPath: local,
            isRemote: false,
            isArchive: true,
            engine: "unisoc",
            selectedFile: "build.pac",
            summary: "USERDEBUG",
            candidates: [],
            partitions: [],
            engineAvailable: true,
            needsStaging: false,
          } as T;
        }
        return undefined as T;
      },
    );

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
      />,
    );

    const input = screen.getByLabelText("Firmware version path");
    await user.type(input, remote);
    await user.click(screen.getByRole("button", { name: "Inspect" }));

    await screen.findByText(/Remote firmware matched approved root/);
    expect(invoke).not.toHaveBeenCalledWith(
      "flash_resolve_version",
      expect.objectContaining({ path: remote }),
    );

    await user.click(
      await screen.findByRole("button", {
        name: "Download and inspect locally",
      }),
    );

    expect(invoke).toHaveBeenCalledWith(
      "download_firmware",
      expect.objectContaining({ path: remote }),
    );
    expect(invoke).toHaveBeenCalledWith("flash_resolve_version", {
      path: local,
    });
  });

  it("offers inline SMB folder approval and shows Download and inspect locally after saving", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    const remote = String.raw`\\fileserver\firmware-share\project_a\sample_build_v1.zip`;
    const suggestedRoot = String.raw`\\fileserver\firmware-share\project_a`;
    const approvedRoots: string[] = [];

    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_tools") return { firmware_download: false } as T;
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_discover_targets") {
          return { targets: [], multipleMatches: false } as T;
        }
        if (command === "flash_downloader_config_get") {
          return {
            pythonPath: null,
            resolvedPython: "Embedded CPython 3.13.17",
            pythonValid: true,
            embeddedPython: true,
            approvedRoots: [...approvedRoots],
            configured: approvedRoots.length > 0,
          } as T;
        }
        if (command === "flash_downloader_config_save") {
          const roots = (args?.approvedRoots as string[] | undefined) ?? [];
          approvedRoots.splice(0, approvedRoots.length, ...roots);
          return {
            pythonPath: null,
            resolvedPython: "Embedded CPython 3.13.17",
            pythonValid: true,
            embeddedPython: true,
            approvedRoots: [...approvedRoots],
            configured: approvedRoots.length > 0,
          } as T;
        }
        if (command === "flash_route_path") {
          const p = String(args?.path ?? "");
          if (p === remote) {
            if (approvedRoots.includes(suggestedRoot)) {
              return {
                action: "remote_download",
                normalizedPath: remote,
                reason: null,
                matchedRoot: suggestedRoot,
                suggestedRoot: null,
              } as T;
            }
            return {
              action: "remote_unconfigured",
              normalizedPath: remote,
              reason: "no_roots_configured",
              matchedRoot: null,
              suggestedRoot,
            } as T;
          }
        }
        return undefined as T;
      },
    );

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
      />,
    );

    const input = screen.getByLabelText("Firmware version path");
    await user.type(input, remote);
    await user.click(screen.getByRole("button", { name: "Inspect" }));

    await screen.findByText(
      "Add this folder as a trusted SMB firmware source?",
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "flash_resolve_version",
      expect.anything(),
    );

    await user.click(screen.getByRole("button", { name: "Add this folder" }));

    await screen.findByText("Trusted folder added");
    await screen.findByRole("button", { name: "Download and inspect locally" });
    expect(invoke).toHaveBeenCalledWith("flash_downloader_config_save", {
      pythonPath: null,
      approvedRoots: [suggestedRoot],
    });
    expect(invoke).not.toHaveBeenCalledWith(
      "download_firmware",
      expect.anything(),
    );
  });

  it("keeps post-flash reboot enabled for MTK V5 and displays separated result statuses", async () => {
    mockIPC(() => undefined);
    const scatterPath = String.raw`D:\Firmware\MT6768_Android_scatter.txt`;
    const pacPath = String.raw`D:\Firmware\sample_build.pac`;
    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_tools") return { firmware_download: false } as T;
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_discover_targets") {
          return {
            targets: [
              {
                id: "com:COM7",
                transport: "com_port",
                label: "Download COM7",
                serial: null,
                port: 7,
                model: null,
                product: null,
                socVendor: null,
                socModel: null,
                unlocked: null,
                userspace: null,
                compatibility: "compatible",
                score: 80,
                reasons: [],
                modePlan: {
                  currentMode: "mtk_vcom",
                  requiredMode: "mtk_vcom",
                  transition: "already_ready",
                  commandHint: null,
                  instruction: "Ready to flash directly on COM7.",
                },
              },
            ],
            recommendedId: "com:COM7",
            multipleMatches: false,
            defaultModeGuidance: "",
          } as T;
        }
        if (command === "flash_resolve_version") {
          const p = String(args?.path ?? "");
          const isMtkV5 = p === scatterPath;
          return {
            inputPath: p,
            normalizedPath: p,
            isRemote: false,
            isArchive: false,
            engine: isMtkV5 ? "mtk_v5" : "unisoc",
            selectedFile: isMtkV5
              ? "MT6768_Android_scatter.txt"
              : "sample_build.pac",
            summary: isMtkV5 ? "MT6768 · EMMC" : "UNISOC PAC",
            candidates: [],
            daPath: isMtkV5
              ? String.raw`D:\Firmware\MTK_AllInOne_DA.bin`
              : null,
            authPath: null,
            partitions: [],
            engineAvailable: true,
            engineHint: null,
            needsStaging: false,
          } as T;
        }
        if (command === "flash_execute_version") {
          return {
            engine: "unisoc",
            verified: true,
            processExitCode: 0,
            writeConfirmation: "confirmed",
            adbReconnect: "timed_out",
            logPath: String.raw`C:\logs\flash.log`,
            output: "Download Result = Passed;",
            resolvedFile: "sample_build.pac",
            port: 7,
            adbSerial: null,
          } as T;
        }
        return undefined as T;
      },
    );

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
      />,
    );

    const input = screen.getByLabelText("Firmware version path");
    await user.type(input, scatterPath);
    await user.click(screen.getByRole("button", { name: "Inspect" }));

    await screen.findByText("MT6768 · EMMC");
    await waitFor(() => {
      const rebootCheckbox = screen.getByRole("checkbox", {
        name: "Reboot device after flashing",
      });
      expect(rebootCheckbox.getAttribute("aria-disabled")).not.toBe("true");
      expect(rebootCheckbox.getAttribute("aria-checked")).toBe("true");
      expect(
        (
          screen.getByRole("button", {
            name: "Flash version",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });

    await user.click(screen.getByRole("button", { name: "Flash version" }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "flash_execute_version",
        expect.objectContaining({
          request: expect.objectContaining({
            reset: true,
            waitAdb: false,
          }),
        }),
      );
    });

    await user.clear(input);
    await user.type(input, pacPath);
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await waitFor(() => {
      expect(screen.getByText("UNISOC PAC")).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Flash version" }));
    await screen.findByText(
      /Flashed sample_build\.pac · Process exit: 0 · Vendor write confirmed · ADB reconnect timed out/,
    );
  });

  it("ignores Enter during IME composition and inspects on normal Enter", async () => {
    mockIPC(() => undefined);
    const samplePath = String.raw`D:\Firmware\sample_build.pac`;
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_tools") return { firmware_download: false } as T;
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_discover_targets") {
        return {
          targets: [],
          recommendedId: null,
          multipleMatches: false,
          defaultModeGuidance: "",
        } as T;
      }
      if (command === "flash_resolve_version") {
        return {
          inputPath: samplePath,
          normalizedPath: samplePath,
          isRemote: false,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "sample_build.pac",
          summary: "UNISOC PAC",
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
      />,
    );

    const input = screen.getByLabelText("Firmware version path");
    await user.type(input, samplePath);

    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(invoke).not.toHaveBeenCalledWith(
      "flash_resolve_version",
      expect.anything(),
    );

    fireEvent.keyDown(input, { key: "Enter", isComposing: false });
    await screen.findByText("UNISOC PAC");
    expect(invoke).toHaveBeenCalledWith("flash_resolve_version", {
      path: samplePath,
    });
  });

  it("displays post-flash ADB boot completion and build ID when connected", async () => {
    mockIPC(() => undefined);
    const pacPath = String.raw`D:\Firmware\sample_build.pac`;
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_tools") return { firmware_download: false } as T;
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_discover_targets") {
        return {
          targets: [
            {
              id: "com:COM7",
              transport: "com_port",
              label: "Download COM7",
              serial: null,
              port: 7,
              model: null,
              product: null,
              socVendor: null,
              socModel: null,
              unlocked: null,
              userspace: null,
              compatibility: "compatible",
              score: 80,
              reasons: [],
              modePlan: {
                currentMode: "unisoc_download",
                requiredMode: "unisoc_download",
                transition: "already_ready",
                commandHint: null,
                instruction: "Ready to flash directly on COM7.",
              },
            },
          ],
          recommendedId: "com:COM7",
          multipleMatches: false,
          defaultModeGuidance: "",
        } as T;
      }
      if (command === "flash_resolve_version") {
        return {
          inputPath: pacPath,
          normalizedPath: pacPath,
          isRemote: false,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "sample_build.pac",
          summary: "UNISOC PAC",
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_execute_version") {
        return {
          engine: "unisoc",
          verified: true,
          processExitCode: 0,
          writeConfirmation: "confirmed",
          adbReconnect: "connected",
          logPath: String.raw`C:\logs\flash.log`,
          output: "Download Result = Passed;",
          resolvedFile: "sample_build.pac",
          port: 7,
          adbSerial: "DEV12345",
          adbBootCompleted: true,
          adbBuildId: "DEMO_BUILD_V1",
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
      />,
    );

    const input = screen.getByLabelText("Firmware version path");
    await user.type(input, pacPath);
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC PAC");

    await user.click(screen.getByRole("button", { name: "Flash version" }));
    await screen.findByText(
      /ADB reconnected \(DEV12345 · booted · DEMO_BUILD_V1\)/,
    );
  });

  it("reports unauthorized post-flash ADB without triggering auto-capture", async () => {
    const pacPath = String.raw`C:\fw\clean_build.pac`;
    const onCaptureDevice = vi.fn();
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_tools") return { firmware_download: false } as T;
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_discover_targets") {
        return {
          targets: [
            {
              id: "com:7",
              transport: "com_port",
              label: "SPRD U2S Diag (COM7)",
              serial: null,
              port: 7,
              model: null,
              product: null,
              socVendor: "unisoc",
              socModel: null,
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 90,
              reasons: ["COM7 ready"],
              modePlan: {
                currentMode: "unisoc_download",
                requiredMode: "unisoc_download",
                transition: "already_ready",
                commandHint: null,
                instruction: "Ready",
              },
            },
          ],
          recommendedId: "com:7",
          multipleMatches: false,
          defaultModeGuidance: "Ready",
        } as T;
      }
      if (command === "flash_resolve_version") {
        return {
          inputPath: pacPath,
          normalizedPath: pacPath,
          isRemote: false,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "clean_build.pac",
          summary: "UNISOC PAC",
          packageProduct: null,
          packageChip: null,
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_execute_version") {
        return {
          engine: "unisoc",
          verified: true,
          processExitCode: 0,
          writeConfirmation: "confirmed",
          adbReconnect: "unauthorized",
          logPath: String.raw`C:\logs\flash.log`,
          output: "Download Result = Passed;",
          resolvedFile: "clean_build.pac",
          port: 7,
          adbSerial: "DEV999",
          adbBootCompleted: null,
          adbBuildId: null,
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
        onCaptureDevice={onCaptureDevice}
      />,
    );

    const input = screen.getByLabelText("Firmware version path");
    await user.type(input, pacPath);
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC PAC");

    await user.click(screen.getByRole("button", { name: "Flash version" }));
    await screen.findByText(
      /ADB detected \(DEV999 · unauthorized — approve USB debugging on phone\)/,
    );
    expect(onCaptureDevice).not.toHaveBeenCalled();
  });

  it("formats transfer speed and ETA cleanly", () => {
    expect(formatTransferStats(40_265_318, 102)).toBe("38.4 MB/s · ~1m 42s");
    expect(formatTransferStats(524_288, 12)).toBe("512 KB/s · ~12s");
    expect(formatTransferStats(null, null)).toBe("");
  });

  it("lets the user stop an in-progress firmware download", async () => {
    const uncPath = String.raw`\\files.example.com\Publish\V09\package.zip`;
    let resolveDownload!: (value: unknown) => void;
    const downloadPending = new Promise((resolve) => {
      resolveDownload = resolve;
    });

    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_tools") return { firmware_download: true } as T;
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_discover_targets") {
        return {
          targets: [],
          recommendedId: null,
          multipleMatches: false,
          defaultModeGuidance: "Connect device",
        } as T;
      }
      if (command === "flash_route_path") {
        return {
          action: "download_then_inspect",
          normalizedPath: uncPath,
          reason: null,
          matchedRoot: String.raw`\\files.example.com\Publish`,
          suggestedRoot: null,
        } as T;
      }
      if (command === "download_firmware") {
        return (await downloadPending) as T;
      }
      if (command === "cancel_firmware_download") {
        return true as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        language="en"
        collecting={false}
      />,
    );

    const input = screen.getByLabelText("Firmware version path");
    await user.type(input, uncPath);
    await user.click(
      await screen.findByRole("button", {
        name: "Download and inspect locally",
      }),
    );

    const stopBtn = await screen.findByRole("button", {
      name: "Stop download",
    });
    await user.click(stopBtn);
    expect(invoke).toHaveBeenCalledWith("cancel_firmware_download");

    resolveDownload(null);
    await screen.findByText("Firmware download stopped.");
    expect(screen.queryByRole("button", { name: "Stop download" })).toBeNull();
  });

  it("renders distinct outcomes for port timeout, BROM handshake failure, and unverified ADB", async () => {
    const scatterPath = String.raw`D:\MTK\MT6768_Android_scatter.txt`;
    const logPath = String.raw`C:\logs\flash-mtk-1.log`;
    let flashAttempt = 0;

    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_tools") return { firmware_download: false } as T;
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_resolve_version") {
        return {
          inputPath: scatterPath,
          normalizedPath: scatterPath,
          isRemote: false,
          isArchive: false,
          engine: "mtk_v5",
          selectedFile: "MT6768_Android_scatter.txt",
          summary: "MT6768 · EMMC",
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_discover_targets") {
        return {
          targets: [
            {
              id: "com:3",
              transport: "com_port",
              label: "COM3 · MediaTek PreLoader USB VCOM",
              serial: null,
              port: 3,
              model: null,
              product: null,
              socVendor: "MediaTek",
              socModel: null,
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 90,
              reasons: [],
              modePlan: {
                currentMode: "mtk_vcom",
                requiredMode: "mtk_vcom",
                transition: "already_ready",
                commandHint: null,
                instruction: "Ready on COM3",
              },
            },
          ],
          recommendedId: "com:3",
          multipleMatches: false,
          defaultModeGuidance: "Connect MediaTek VCOM",
        } as T;
      }
      if (command === "flash_execute_version") {
        flashAttempt += 1;
        if (flashAttempt === 1) {
          throw new Error(
            "Timed out after 120s waiting for a download COM port.",
          );
        }
        if (flashAttempt === 2) {
          throw new Error(
            `MediaTek PreLoader handshake failed (0xC0010001). No partitions written. Log: ${logPath}`,
          );
        }
        return {
          engine: "mtk_v5",
          verified: true,
          processExitCode: 0,
          writeConfirmation: "confirmed",
          adbReconnect: "skipped",
          logPath,
          output: "Download Result = Passed;",
          resolvedFile: "MT6768_Android_scatter.txt",
          port: 3,
          adbSerial: null,
          adbBootCompleted: null,
          adbBuildId: null,
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    const input = screen.getByLabelText("Firmware version path");
    await user.type(input, scatterPath);
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("MT6768 · EMMC");

    await user.click(screen.getByRole("button", { name: "Flash version" }));
    await screen.findByRole("heading", { name: "Download port not detected" });
    expect(
      screen.getByText("Waited 120 s for COM3 · No partitions written"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh ports" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", {
      name: "COM3 detected · Handshake failed",
    });
    expect(screen.getByText("MediaTek PreLoader · COM3")).toBeTruthy();
    expect(screen.getByText("No partitions were written.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open log" })).toBeTruthy();
    const detailsEl = screen
      .getByText("Technical details")
      .closest("details") as HTMLDetailsElement;
    expect(detailsEl.open).toBe(false);
    expect(within(detailsEl).getByText("0xC0010001")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { name: "Firmware written" });
    expect(screen.getByText("Firmware write")).toBeTruthy();
    expect(screen.getByText("Android reconnect")).toBeTruthy();
    expect(screen.getByText("Android boot unverified")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check ADB" })).toBeTruthy();
  });

  it("shows 3 recent history rows by default with stage-specific failure badges and Open log", async () => {
    const entries = [
      {
        id: "h1",
        timestamp: "2026-12-02T11:00:00Z",
        inputPath: String.raw`D:\fw\1`,
        resolvedFile: "scatter_1.txt",
        engine: "mtk_v5",
        targetLabel: "COM3",
        serial: null,
        port: 3,
        status: "failed",
        verified: false,
        error: "MediaTek PreLoader handshake failed (0xC0010001).",
        logPath: String.raw`C:\logs\h1.log`,
        outcomeKind: "handshake_failed",
      },
      {
        id: "h2",
        timestamp: "2026-12-02T10:00:00Z",
        inputPath: String.raw`D:\fw\2`,
        resolvedFile: "scatter_2.txt",
        engine: "mtk_v5",
        targetLabel: "COM3",
        serial: null,
        port: 3,
        status: "failed",
        verified: false,
        error: "Timed out after 120s waiting for a download COM port.",
        logPath: null,
        outcomeKind: "port_not_detected",
      },
      {
        id: "h3",
        timestamp: "2026-12-02T09:00:00Z",
        inputPath: String.raw`D:\fw\3`,
        resolvedFile: "scatter_3.txt",
        engine: "mtk_v5",
        targetLabel: "COM3",
        serial: null,
        port: 3,
        status: "passed",
        verified: true,
        error: null,
        logPath: String.raw`C:\logs\h3.log`,
        adbReconnect: "skipped",
        outcomeKind: "written_unverified",
      },
      {
        id: "h4",
        timestamp: "2026-12-02T08:00:00Z",
        inputPath: String.raw`D:\fw\4`,
        resolvedFile: "scatter_4.txt",
        engine: "mtk_v5",
        targetLabel: "ADB: DEV4",
        serial: "DEV4",
        port: null,
        status: "passed",
        verified: true,
        error: null,
        logPath: null,
        adbReconnect: "connected",
        outcomeKind: "written_verified",
      },
    ];

    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_tools") return { firmware_download: false } as T;
      if (command === "flash_history_list") return entries as T;
      if (command === "flash_discover_targets") {
        return {
          targets: [],
          recommendedId: null,
          multipleMatches: false,
          defaultModeGuidance: "Connect device",
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    await screen.findByText("Handshake failed");
    expect(screen.getByText("Port not detected")).toBeTruthy();
    expect(screen.getByText("Written · Boot unverified")).toBeTruthy();
    expect(screen.queryByText("scatter_4.txt")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Open log" }).length).toBe(2);

    await user.click(
      screen.getByRole("button", { name: "Show all 4 attempts" }),
    );
    expect(screen.getByText("scatter_4.txt")).toBeTruthy();
    expect(screen.getByText("Written · ADB verified")).toBeTruthy();
  });

  it("renders cancelled, prewrite-blocked, and structured batch summary outcomes", async () => {
    const pacPath = String.raw`D:\UNISOC\sample_build.pac`;
    let attemptIndex = 0;

    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_tools") return { firmware_download: false } as T;
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_resolve_version") {
        return {
          inputPath: pacPath,
          normalizedPath: pacPath,
          isRemote: false,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "sample_build.pac",
          summary: "UNISOC PAC",
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_discover_targets") {
        return {
          targets: [
            {
              id: "adb:UNI001",
              transport: "adb",
              label: "ADB · UNI001",
              serial: "UNI001",
              port: null,
              model: null,
              product: null,
              socVendor: "Unisoc",
              socModel: null,
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 90,
              reasons: [],
              modePlan: {
                currentMode: "android_adb",
                requiredMode: "unisoc_download",
                transition: "automatic",
                commandHint: null,
                instruction: "Reboot to download mode",
              },
            },
            {
              id: "adb:UNI002",
              transport: "adb",
              label: "ADB · UNI002",
              serial: "UNI002",
              port: null,
              model: null,
              product: null,
              socVendor: "Unisoc",
              socModel: null,
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 90,
              reasons: [],
              modePlan: {
                currentMode: "android_adb",
                requiredMode: "unisoc_download",
                transition: "automatic",
                commandHint: null,
                instruction: "Reboot to download mode",
              },
            },
          ],
          recommendedId: "adb:UNI001",
          multipleMatches: true,
          defaultModeGuidance: "Select target",
        } as T;
      }
      if (command === "flash_execute_version") {
        attemptIndex += 1;
        if (attemptIndex === 1) {
          throw new Error("Extraction cancelled by user.");
        }
        throw new Error("The device bootloader is locked.");
      }
      if (command === "flash_execute_batch") {
        return {
          engine: "unisoc",
          resolvedFile: "sample_build.pac",
          passed: 1,
          failed: 1,
          outcomes: [
            {
              targetId: "adb:UNI001",
              targetLabel: "ADB · UNI001",
              status: "passed",
              result: {
                engine: "unisoc",
                verified: true,
                processExitCode: 0,
                writeConfirmation: "confirmed",
                adbReconnect: "connected",
                logPath: String.raw`C:\logs\uni1.log`,
                output: "",
                resolvedFile: "sample_build.pac",
                port: 5,
                adbSerial: "UNI001",
                adbBootCompleted: true,
                adbBuildId: "BUILD1",
              },
              error: null,
            },
            {
              targetId: "adb:UNI002",
              targetLabel: "ADB · UNI002",
              status: "failed",
              result: null,
              error: String.raw`Timed out after 60s waiting for a download COM port. Log: C:\logs\uni2.log`,
            },
          ],
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    const input = screen.getByLabelText("Firmware version path");
    await user.type(input, pacPath);
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC PAC");

    await user.click(screen.getByRole("radio", { name: /ADB · UNI001/ }));
    await user.click(screen.getByRole("button", { name: "Flash version" }));
    await screen.findByRole("heading", { name: "Flash cancelled" });
    expect(screen.getByText("No partitions were written.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { name: "Pre-write check failed" });
    expect(screen.getByText("No partitions were written.")).toBeTruthy();

    await user.click(screen.getByRole("checkbox", { name: "Batch queue" }));
    await user.click(screen.getByRole("checkbox", { name: /ADB · UNI001/ }));
    await user.click(screen.getByRole("checkbox", { name: /ADB · UNI002/ }));
    await user.click(screen.getByRole("button", { name: "Flash queue (2)" }));

    await screen.findByRole("heading", {
      name: "Batch finished · 1 written, 1 failed",
    });
    expect(screen.getAllByRole("button", { name: "Open log" }).length).toBe(2);
  });

  it("shows idle preview, adaptive stepper, anticipation strip, action-required cue, and batch lookahead", async () => {
    mockIPC(() => undefined);
    const pacPath = String.raw`D:\Firmware\sample_build.pac`;
    let emitProgress: ((event: Record<string, unknown>) => void) | null = null;
    let resolveFlash: ((value: unknown) => void) | null = null;
    let emitBatchProgress: ((event: Record<string, unknown>) => void) | null =
      null;
    let resolveBatch: ((value: unknown) => void) | null = null;

    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_cache_overview") return { entries: [] } as T;
        if (command === "flash_route_path") {
          return { action: "local", normalizedPath: pacPath } as T;
        }
        if (command === "flash_resolve_version") {
          return {
            inputPath: pacPath,
            normalizedPath: pacPath,
            isRemote: false,
            isArchive: false,
            engine: "unisoc",
            selectedFile: "sample_build.pac",
            summary: "UNISOC PAC",
            packageProduct: "Demo",
            packageChip: null,
            candidates: [],
            daPath: null,
            authPath: null,
            partitions: [],
            engineAvailable: true,
            engineHint: null,
            needsStaging: false,
          } as T;
        }
        if (command === "flash_discover_targets") {
          return {
            targets: [
              {
                id: "adb:UNI001",
                transport: "adb",
                label: "ADB · UNI001",
                serial: "UNI001",
                port: null,
                model: "Demo",
                product: "Demo",
                socVendor: "Unisoc",
                socModel: "T606",
                unlocked: null,
                userspace: null,
                compatibility: "recommended",
                score: 100,
                reasons: [],
                modePlan: {
                  currentMode: "android_adb",
                  requiredMode: "unisoc_download",
                  transition: "automatic",
                  commandHint: "adb reboot autodloader",
                  instruction: "Auto reboot",
                },
              },
              {
                id: "adb:UNI002",
                transport: "adb",
                label: "ADB · UNI002",
                serial: "UNI002",
                port: null,
                model: "Demo",
                product: "Demo",
                socVendor: "Unisoc",
                socModel: "T606",
                unlocked: null,
                userspace: null,
                compatibility: "compatible",
                score: 90,
                reasons: [],
                modePlan: {
                  currentMode: "android_adb",
                  requiredMode: "unisoc_download",
                  transition: "automatic",
                  commandHint: "adb reboot autodloader",
                  instruction: "Auto reboot",
                },
              },
            ],
            recommendedId: null,
            multipleMatches: true,
            defaultModeGuidance: "Connect a UNISOC device.",
          } as T;
        }
        if (command === "flash_execute_version") {
          const channel = args?.progress as
            | { onmessage?: (event: Record<string, unknown>) => void }
            | undefined;
          emitProgress = (event) => channel?.onmessage?.(event);
          return (await new Promise<unknown>((resolve) => {
            resolveFlash = resolve;
          })) as T;
        }
        if (command === "flash_execute_batch") {
          const channel = args?.progress as
            | { onmessage?: (event: Record<string, unknown>) => void }
            | undefined;
          emitBatchProgress = (event) => channel?.onmessage?.(event);
          return (await new Promise<unknown>((resolve) => {
            resolveBatch = resolve;
          })) as T;
        }
        return undefined as T;
      },
    );

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    await user.type(screen.getByLabelText("Firmware version path"), pacPath);
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC PAC");

    await user.click(screen.getByRole("radio", { name: /ADB · UNI001/ }));

    const previewStepper = await screen.findByRole("list", {
      name: "Flashing steps",
    });
    expect(within(previewStepper).getByText("Enter mode")).toBeTruthy();
    expect(within(previewStepper).getByText("Connect")).toBeTruthy();
    expect(within(previewStepper).getByText("Write")).toBeTruthy();
    expect(within(previewStepper).queryByText("Check ADB")).toBeNull();
    expect(
      screen.getByText("Auto-reboot into flash mode · Reboot after write"),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Flash version" }));

    await waitFor(() => expect(emitProgress).not.toBeNull());
    emitProgress!({
      stage: "waiting_port",
      substage: null,
      actionRequired: "enter_download_mode",
      message: "Waiting for UNISOC download COM port…",
      percent: null,
      logLine: null,
    });

    const alertCue = await screen.findByRole("alert");
    expect(alertCue.textContent).toContain("Power off the device");
    expect(screen.getByText("Connect and write firmware")).toBeTruthy();

    emitProgress!({
      stage: "flashing",
      substage: "partition_write",
      message: "Writing firmware · 45%",
      percent: 45,
      logLine: null,
    });

    await screen.findByText("Reboot device automatically");
    expect(screen.getByText(/Keep USB connected/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    resolveFlash!({
      engine: "unisoc",
      verified: true,
      processExitCode: 0,
      writeConfirmation: "confirmed",
      adbReconnect: "skipped",
      logPath: null,
      output: "",
      resolvedFile: "sample_build.pac",
      port: 5,
      adbSerial: null,
    });
    await screen.findByRole("heading", { name: "Firmware written" });

    await user.click(screen.getByRole("checkbox", { name: "Batch queue" }));
    await user.click(screen.getByRole("checkbox", { name: /ADB · UNI001/ }));
    await user.click(screen.getByRole("checkbox", { name: /ADB · UNI002/ }));
    await user.click(screen.getByRole("button", { name: "Flash queue (2)" }));

    await waitFor(() => expect(emitBatchProgress).not.toBeNull());
    emitBatchProgress!({
      stage: "flashing",
      substage: "batch_target_start",
      targetId: "adb:UNI001",
      targetIndex: 1,
      targetTotal: 2,
      percent: 0,
      message: "Starting target 1/2: ADB · UNI001",
      logLine: null,
    });

    await screen.findByText("Device 1/2");
    expect(screen.getByText("Next in queue: ADB · UNI002")).toBeTruthy();

    resolveBatch!({
      engine: "unisoc",
      resolvedFile: "sample_build.pac",
      passed: 2,
      failed: 0,
      outcomes: [],
    });
    await screen.findByRole("heading", {
      name: "Batch finished · 2 written, 0 failed",
    });
  });

  it("shows Not ready headline when idle without target, swaps Dialog footer in history view, and confirms Clear history", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") {
        return [
          {
            id: "hist-1",
            timestamp: "2026-12-01T10:00:00Z",
            inputPath: "D:\\Firmware\\V1.pac",
            resolvedFile: "V1.pac",
            engine: "unisoc",
            targetLabel: "COM5",
            serial: null,
            port: 5,
            status: "passed",
            verified: true,
            error: null,
            logPath: null,
          },
        ] as T;
      }
      if (command === "flash_history_clear") return undefined as T;
      if (command === "flash_discover_targets") {
        return {
          targets: [],
          recommendedId: null,
          multipleMatches: false,
          defaultModeGuidance: "Inspect a firmware path first.",
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="dialog"
        language="en"
        collecting={false}
      />,
    );

    expect(
      await screen.findByRole("heading", { name: "Not ready to flash" }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Flash history" }));
    expect(screen.queryByRole("button", { name: "Flash version" })).toBeNull();
    expect(screen.getByRole("button", { name: "Back to setup" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Clear history" }));
    expect(invoke).not.toHaveBeenCalledWith("flash_history_clear");
    await user.click(screen.getByRole("button", { name: "Confirm clear?" }));
    expect(invoke).toHaveBeenCalledWith("flash_history_clear");

    await user.click(screen.getByRole("button", { name: "Back to setup" }));
    expect(screen.getByRole("button", { name: "Flash version" })).toBeTruthy();
  });

  it("keeps manual COM port mutually exclusive with target rows, hides auto-port on multiple matches, and wires Open Settings on remote_unconfigured", async () => {
    mockIPC(() => undefined);
    const onOpenSettings = vi.fn();
    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_route_path") {
          const p = String(args?.path ?? "");
          if (p.startsWith("\\\\nas\\")) {
            return {
              action: "remote_unconfigured",
              reason: "missing_python",
              matchedRoot: "\\\\nas\\fw",
              suggestedRoot: null,
            } as T;
          }
          return { action: "local", reason: null } as T;
        }
        if (command === "flash_resolve_version") {
          return {
            inputPath: "D:\\Firmware\\V1.pac",
            normalizedPath: "D:\\Firmware\\V1.pac",
            isRemote: false,
            isArchive: false,
            engine: "unisoc",
            selectedFile: "V1.pac",
            summary: "V1.pac",
            packageProduct: null,
            packageChip: null,
            candidates: [],
            daPath: null,
            authPath: null,
            partitions: [],
            engineAvailable: true,
            engineHint: null,
            needsStaging: false,
          } as T;
        }
        if (command === "flash_discover_targets") {
          return {
            targets: [
              {
                id: "adb:U1",
                transport: "adb",
                label: "ADB · U1",
                serial: "U1",
                port: null,
                model: "P1",
                product: "P1",
                socVendor: "Unisoc",
                socModel: "T606",
                unlocked: null,
                userspace: null,
                compatibility: "recommended",
                score: 90,
                reasons: [],
                modePlan: {
                  currentMode: "android_adb",
                  requiredMode: "unisoc_download",
                  transition: "automatic",
                  commandHint: null,
                  instruction: "Auto reboot.",
                },
              },
              {
                id: "adb:U2",
                transport: "adb",
                label: "ADB · U2",
                serial: "U2",
                port: null,
                model: "P2",
                product: "P2",
                socVendor: "Unisoc",
                socModel: "T606",
                unlocked: null,
                userspace: null,
                compatibility: "recommended",
                score: 90,
                reasons: [],
                modePlan: {
                  currentMode: "android_adb",
                  requiredMode: "unisoc_download",
                  transition: "automatic",
                  commandHint: null,
                  instruction: "Auto reboot.",
                },
              },
            ],
            recommendedId: "adb:U1",
            multipleMatches: true,
            defaultModeGuidance: "UNISOC",
          } as T;
        }
        return undefined as T;
      },
    );

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
        onOpenSettings={onOpenSettings}
      />,
    );

    const pathInput = screen.getByLabelText("Firmware version path");
    await user.type(pathInput, "\\\\nas\\fw\\V1.pac");
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await user.click(
      await screen.findByRole("button", { name: "Open Settings" }),
    );
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    await user.clear(pathInput);
    await user.type(pathInput, "D:\\Firmware\\V1.pac");
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC · PAC");

    expect(
      screen.queryByRole("radio", { name: /Auto-detect download COM port/ }),
    ).toBeNull();

    const targetRadio = screen.getByRole("radio", { name: /ADB · U1/ });
    await user.click(targetRadio);
    expect(targetRadio.getAttribute("aria-checked")).toBe("true");

    const manualPortInput = screen.getByLabelText("COM override");
    await user.type(manualPortInput, "9");
    expect(targetRadio.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("COM9")).toBeTruthy();

    await user.click(targetRadio);
    expect(targetRadio.getAttribute("aria-checked")).toBe("true");
    expect(manualPortInput).toHaveProperty("value", "");
  });

  it("strips leading COM prefix in VendorFlashPanel and shows inline disabled reasons", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_com_ports") return [] as T;
      return undefined as T;
    });
    const user = userEvent.setup();
    render(
      <VendorFlashPanel
        engines={{ mtk_v5: true, mtk_v6: false, unisoc: true }}
        sourceFolder=""
        firmwareName="demo.pac"
        language="en"
        blocked={false}
        onBusy={() => {}}
      />,
    );

    const flashBtn = screen.getByRole("button", {
      name: "Stage package and confirm flash",
    });
    expect(flashBtn).toHaveProperty("disabled", true);
    expect(
      screen.getByText("Selected file must end with .txt for this engine."),
    ).toBeTruthy();

    await user.selectOptions(
      screen.getByLabelText("Vendor package engine"),
      "unisoc",
    );
    expect(
      screen.getByText("Enter a valid COM port number (e.g. 5 or COM5)."),
    ).toBeTruthy();

    await user.type(screen.getByLabelText("COM port number"), "COM12");
    expect(flashBtn).toHaveProperty("disabled", false);
  });

  it("hides partition selection in Standard mode and passes selectedPartitions in Expert mode", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_resolve_version") {
        return {
          inputPath: "D:\\Firmware\\MT6768_Android_scatter.txt",
          normalizedPath: "D:\\Firmware\\MT6768_Android_scatter.txt",
          isRemote: false,
          isArchive: false,
          engine: "mtk_v5",
          selectedFile: "MT6768_Android_scatter.txt",
          summary: "MT6768 · EMMC",
          packageProduct: null,
          packageChip: "MT6768",
          candidates: [],
          daPath: "D:\\Firmware\\MTK_AllInOne_DA.bin",
          authPath: null,
          partitions: [],
          partitionTable: [
            {
              name: "preloader",
              fileName: "preloader.bin",
              sizeBytes: 262144,
              defaultEnabled: true,
              selectable: true,
              critical: true,
              region: "EMMC_BOOT_1",
            },
            {
              name: "boot",
              fileName: "boot.img",
              sizeBytes: 33554432,
              defaultEnabled: true,
              selectable: true,
              critical: false,
              region: "EMMC_USER",
            },
            {
              name: "userdata",
              fileName: "userdata.img",
              sizeBytes: 1073741824,
              defaultEnabled: true,
              selectable: true,
              critical: true,
              region: "EMMC_USER",
            },
          ],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_discover_targets") {
        return {
          targets: [
            {
              id: "adb:MTK1",
              transport: "adb",
              label: "ADB · MTK1",
              serial: "MTK1",
              port: null,
              model: "MtkPhone",
              product: "MtkPhone",
              socVendor: "MediaTek",
              socModel: "MT6768",
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 95,
              reasons: [],
              modePlan: {
                currentMode: "android_adb",
                requiredMode: "mtk_vcom",
                transition: "automatic",
                commandHint: null,
                instruction: "Auto reboot",
              },
            },
          ],
          recommendedId: "adb:MTK1",
          multipleMatches: false,
          defaultModeGuidance: "MTK VCOM",
        } as T;
      }
      if (command === "flash_execute_version") {
        return {
          engine: "mtk_v5",
          verified: true,
          logPath: null,
          output: "OK",
          resolvedFile: "MT6768_Android_scatter.txt",
          port: 7,
          adbSerial: null,
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    await user.type(
      screen.getByLabelText("Firmware version path"),
      "D:\\Firmware\\MT6768_Android_scatter.txt",
    );
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("MTK V5 · Scatter");

    expect(screen.queryByText("Partitions")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Flash version" }));
    const standardCall = invoke.mock.calls.find(
      ([cmd]) => cmd === "flash_execute_version",
    );
    expect(
      (standardCall?.[1] as { request?: Record<string, unknown> })?.request
        ?.selectedPartitions,
    ).toBeUndefined();

    await user.click(screen.getByRole("button", { name: "Expert" }));
    expect(await screen.findByText("3 / 3 selected")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Boot only" }));
    expect(screen.getByText("Custom: 1/3 partitions")).toBeTruthy();

    await user.click(screen.getByRole("checkbox", { name: "boot" }));
    expect(
      screen.getByText("Select at least one partition in Expert mode"),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Flash version" }),
    ).toHaveProperty("disabled", true);

    await user.click(screen.getByRole("button", { name: "Boot only" }));
    await user.click(screen.getByRole("button", { name: "Flash version" }));
    const expertCalls = invoke.mock.calls.filter(
      ([cmd]) => cmd === "flash_execute_version",
    );
    expect(
      (expertCalls[1]?.[1] as { request?: Record<string, unknown> })?.request
        ?.selectedPartitions,
    ).toEqual(["boot"]);
  });

  it("shows read-only partition table for UNISOC PAC and No-Device Guided Recovery card for MTK", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_resolve_version") {
          const isPac = String(args?.path ?? "").endsWith(".pac");
          return {
            inputPath: String(args?.path ?? ""),
            normalizedPath: String(args?.path ?? ""),
            isRemote: false,
            isArchive: false,
            engine: isPac ? "unisoc" : "mtk_v5",
            selectedFile: isPac ? "demo.pac" : "scatter.txt",
            summary: isPac ? "UNISOC PAC" : "MTK Scatter",
            packageProduct: null,
            packageChip: null,
            candidates: [],
            daPath: null,
            authPath: null,
            partitions: [],
            partitionTable: isPac
              ? [
                  {
                    name: "FDL1",
                    fileName: "fdl1-sign.bin",
                    sizeBytes: 65536,
                    defaultEnabled: true,
                    selectable: false,
                    critical: true,
                    region: null,
                  },
                ]
              : [],
            engineAvailable: true,
            engineHint: null,
            needsStaging: false,
          } as T;
        }
        if (command === "flash_discover_targets") {
          return {
            targets: [],
            recommendedId: null,
            multipleMatches: false,
            defaultModeGuidance: "Connect a device.",
          } as T;
        }
        return undefined as T;
      },
    );

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    const pathInput = screen.getByLabelText("Firmware version path");
    await user.type(pathInput, "D:\\Firmware\\demo.pac");
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC · PAC");

    await user.click(screen.getByRole("button", { name: "Expert" }));
    expect(await screen.findByText("Whole package")).toBeTruthy();
    expect(
      screen.getByText(/flashes as a complete image|complete image/),
    ).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "FDL1" })).toBeNull();

    await user.clear(pathInput);
    await user.type(pathInput, "D:\\Firmware\\scatter.txt");
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("MTK V5 · Scatter");

    expect(
      screen.getByRole("region", { name: "No compatible device detected" }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Switch to Manual VCOM mode" }),
    );
    expect(screen.getByLabelText("MTK ADB download entry")).toHaveProperty(
      "value",
      "manual",
    );
  });

  it("shows Rebooting automatically chip after reset=true flash and upgrades to Back online when ADB reconnects", async () => {
    mockIPC(() => undefined);
    const onCaptureDevice = vi.fn();
    let reconnected = false;
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_resolve_version") {
        return {
          inputPath: "D:\\Firmware\\reboot.pac",
          normalizedPath: "D:\\Firmware\\reboot.pac",
          isRemote: false,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "reboot.pac",
          summary: "UNISOC PAC",
          packageProduct: null,
          packageChip: null,
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_discover_targets") {
        return {
          targets: reconnected
            ? [
                {
                  id: "adb:UNI009",
                  transport: "adb",
                  label: "ADB · UNI009 · Phone",
                  serial: "UNI009",
                  port: null,
                  model: "Phone",
                  product: "Phone",
                  socVendor: "Unisoc",
                  socModel: "T606",
                  unlocked: null,
                  userspace: null,
                  compatibility: "recommended",
                  score: 100,
                  reasons: ["ADB device uses UNISOC SoC"],
                  modePlan: {
                    currentMode: "android_adb",
                    requiredMode: "unisoc_download",
                    transition: "automatic",
                    commandHint: null,
                    instruction: "Auto reboot.",
                  },
                },
              ]
            : [
                {
                  id: "com:5",
                  transport: "com_port",
                  label: "COM5 · SPRD U2S Diag",
                  serial: null,
                  port: 5,
                  model: null,
                  product: null,
                  socVendor: "Unisoc",
                  socModel: null,
                  unlocked: null,
                  userspace: null,
                  compatibility: "recommended",
                  score: 100,
                  reasons: [],
                  modePlan: {
                    currentMode: "unisoc_download",
                    requiredMode: "unisoc_download",
                    transition: "already_ready",
                    commandHint: null,
                    instruction: "Ready on COM5.",
                  },
                },
              ],
          recommendedId: reconnected ? "adb:UNI009" : "com:5",
          multipleMatches: false,
          defaultModeGuidance: "UNISOC",
        } as T;
      }
      if (command === "flash_execute_version") {
        return {
          engine: "unisoc",
          verified: true,
          writeConfirmation: "confirmed",
          adbReconnect: "skipped",
          logPath: null,
          output: "Passed",
          resolvedFile: "reboot.pac",
          port: 5,
          adbSerial: null,
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
        onCaptureDevice={onCaptureDevice}
      />,
    );

    await user.type(
      screen.getByLabelText("Firmware version path"),
      "D:\\Firmware\\reboot.pac",
    );
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC · PAC");

    await user.click(screen.getByRole("button", { name: "Flash version" }));
    expect(await screen.findByText("Rebooting automatically…")).toBeTruthy();
    expect(
      screen.getByText(/rebooting into Android \(typically 20–60 s\)/),
    ).toBeTruthy();

    reconnected = true;
    await user.click(screen.getByRole("button", { name: "Check ADB" }));
    expect(await screen.findByText("Back online (ADB: UNI009)")).toBeTruthy();

    const captureBtn = screen.getByRole("button", {
      name: "Capture Self-Test Now",
    });
    await user.click(captureBtn);
    expect(onCaptureDevice).toHaveBeenCalledWith("UNI009", "reboot.pac");
  });

  it("shows Powered off / Disconnected chip when reset=false", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_resolve_version") {
        return {
          inputPath: "D:\\Firmware\\noreboot.pac",
          normalizedPath: "D:\\Firmware\\noreboot.pac",
          isRemote: false,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "noreboot.pac",
          summary: "UNISOC PAC",
          packageProduct: null,
          packageChip: null,
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_discover_targets") {
        return {
          targets: [
            {
              id: "com:5",
              transport: "com_port",
              label: "COM5 · SPRD U2S Diag",
              serial: null,
              port: 5,
              model: null,
              product: null,
              socVendor: "Unisoc",
              socModel: null,
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 100,
              reasons: [],
              modePlan: {
                currentMode: "unisoc_download",
                requiredMode: "unisoc_download",
                transition: "already_ready",
                commandHint: null,
                instruction: "Ready on COM5.",
              },
            },
          ],
          recommendedId: "com:5",
          multipleMatches: false,
          defaultModeGuidance: "UNISOC",
        } as T;
      }
      if (command === "flash_execute_version") {
        return {
          engine: "unisoc",
          verified: true,
          writeConfirmation: "confirmed",
          adbReconnect: "skipped",
          logPath: null,
          output: "Passed",
          resolvedFile: "noreboot.pac",
          port: 5,
          adbSerial: null,
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    await user.type(
      screen.getByLabelText("Firmware version path"),
      "D:\\Firmware\\noreboot.pac",
    );
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC · PAC");

    await user.click(
      screen.getByRole("checkbox", { name: "Reboot device after flashing" }),
    );
    await user.click(screen.getByRole("button", { name: "Flash version" }));

    expect(await screen.findByText("Powered off / Disconnected")).toBeTruthy();
    expect(
      screen.getByText(
        "Firmware written. Press the power button to boot the device.",
      ),
    ).toBeTruthy();
  });

  it("shows temp-file allocation progress (indeterminate at 0%, determinate + ETA > 0%) and recovery actions on disk-full error", async () => {
    mockIPC(() => undefined);
    const onOpenSettings = vi.fn();
    const remote = String.raw`\\nas\Publish\huge.pac`;
    let emitProgress: ((event: Record<string, unknown>) => void) | null = null;
    let rejectDownload!: (error: Error) => void;
    let downloadCalls = 0;
    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_tools") return { firmware_download: true } as T;
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_route_path") {
          return {
            action: "remote_download",
            normalizedPath: remote,
            matchedRoot: String.raw`\\nas\Publish`,
          } as T;
        }
        if (command === "flash_discover_targets") {
          return {
            targets: [],
            recommendedId: null,
            multipleMatches: false,
            defaultModeGuidance: "UNISOC",
          } as T;
        }
        if (command === "download_firmware") {
          downloadCalls += 1;
          const channel = args?.progress as
            | { onmessage?: (event: Record<string, unknown>) => void }
            | undefined;
          emitProgress = (event) => channel?.onmessage?.(event);
          return (await new Promise<unknown>((_resolve, reject) => {
            rejectDownload = reject;
          })) as T;
        }
        return undefined as T;
      },
    );

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
        onOpenSettings={onOpenSettings}
      />,
    );

    await user.type(screen.getByLabelText("Firmware version path"), remote);
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await user.click(
      await screen.findByRole("button", {
        name: "Download and inspect locally",
      }),
    );

    await waitFor(() => expect(emitProgress).not.toBeNull());
    emitProgress!({
      bytes: 0,
      total: 1024 * 1024 * 1024,
      phase: "allocating",
      bytesPerSec: null,
      etaSeconds: null,
    });

    expect(await screen.findByText("Creating temp file…")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Stop download" }),
    ).toHaveProperty("disabled", false);
    const indeterminateBar = document.querySelector(
      '[data-slot="progress-indicator"][data-indeterminate="true"]',
    );
    expect(indeterminateBar).not.toBeNull();

    emitProgress!({
      bytes: 512 * 1024 * 1024,
      total: 1024 * 1024 * 1024,
      phase: "allocating",
      bytesPerSec: 128 * 1024 * 1024,
      etaSeconds: 4,
    });

    expect(
      await screen.findByText(/512\.0 MB \/ 1\.00 GB · 128\.0 MB\/s · ~4s/),
    ).toBeTruthy();
    expect(
      document.querySelector(
        '[data-slot="progress-indicator"][data-indeterminate="true"]',
      ),
    ).toBeNull();

    rejectDownload(
      new Error(
        "[allocate / Win32 112] There is not enough space on the disk.",
      ),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Win32 error 112");
    await user.click(
      within(alert).getByRole("button", { name: "Manage cache in Settings" }),
    );
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    await user.click(
      within(alert).getByRole("button", { name: "Retry download" }),
    );
    await waitFor(() => expect(downloadCalls).toBe(2));
  });

  it("does not show wrong-SoC banner when a compatible device and generic COM1 coexist, but shows it when only a wrong-SoC phone is connected", async () => {
    mockIPC(() => undefined);
    let onlyWrongSoc = false;
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_resolve_version") {
        return {
          inputPath: "D:\\Firmware\\MT6768_Android_scatter.txt",
          normalizedPath: "D:\\Firmware\\MT6768_Android_scatter.txt",
          isRemote: false,
          isArchive: false,
          engine: "mtk_v5",
          selectedFile: "MT6768_Android_scatter.txt",
          summary: "MT6768 · EMMC",
          packageProduct: null,
          packageChip: "MT6768",
          candidates: [],
          daPath: "D:\\Firmware\\MTK_AllInOne_DA.bin",
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_discover_targets") {
        return {
          targets: onlyWrongSoc
            ? [
                {
                  id: "adb:UNI999",
                  transport: "adb",
                  label: "ADB · UNI999 · UnisocPhone",
                  serial: "UNI999",
                  port: null,
                  model: "UnisocPhone",
                  product: "UnisocPhone",
                  socVendor: "Unisoc",
                  socModel: "T606",
                  unlocked: null,
                  userspace: null,
                  compatibility: "incompatible",
                  score: 0,
                  reasons: ["Device SoC is unisoc, expected MediaTek"],
                  modePlan: {
                    currentMode: "android_adb",
                    requiredMode: "mtk_vcom",
                    transition: "manual_required",
                    commandHint: null,
                    instruction: "Not a MediaTek device.",
                  },
                },
              ]
            : [
                {
                  id: "adb:MTK123",
                  transport: "adb",
                  label: "ADB · MTK123 · MtkPhone",
                  serial: "MTK123",
                  port: null,
                  model: "MtkPhone",
                  product: "MtkPhone",
                  socVendor: "MediaTek",
                  socModel: "MT6768",
                  unlocked: null,
                  userspace: null,
                  compatibility: "recommended",
                  score: 95,
                  reasons: ["ADB device uses MediaTek SoC"],
                  modePlan: {
                    currentMode: "android_adb",
                    requiredMode: "mtk_vcom",
                    transition: "automatic",
                    commandHint: null,
                    instruction: "Auto reboot",
                  },
                },
                {
                  id: "com:1",
                  transport: "com_port",
                  label: "COM1 · Communications Port",
                  serial: null,
                  port: 1,
                  model: null,
                  product: null,
                  socVendor: null,
                  socModel: null,
                  unlocked: null,
                  userspace: null,
                  compatibility: "incompatible",
                  score: 0,
                  reasons: ["COM port is not a MediaTek VCOM interface"],
                  modePlan: {
                    currentMode: "unknown",
                    requiredMode: "mtk_vcom",
                    transition: "manual_required",
                    commandHint: null,
                    instruction: "Connect a MediaTek PreLoader/BROM VCOM port.",
                  },
                },
              ],
          recommendedId: onlyWrongSoc ? null : "adb:MTK123",
          multipleMatches: false,
          defaultModeGuidance: "MTK VCOM",
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    await user.type(
      screen.getByLabelText("Firmware version path"),
      "D:\\Firmware\\MT6768_Android_scatter.txt",
    );
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("MTK V5 · Scatter");

    expect(
      screen.queryByText(/different SoC or incompatible interface/i),
    ).toBeNull();

    onlyWrongSoc = true;
    await user.click(
      screen.getByRole("button", { name: "Refresh devices and COM ports" }),
    );
    expect(
      await screen.findByText(/different SoC or incompatible interface/i),
    ).toBeTruthy();
  });

  it("renders AdbEnableGuide for no-device enable walkthrough, unauthorized ADB, and post-wipe reboot", async () => {
    mockIPC(() => undefined);
    let targetMode: "empty" | "unauthorized" | "com" = "empty";
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_resolve_version") {
        return {
          inputPath: "D:\\Firmware\\wipe.pac",
          normalizedPath: "D:\\Firmware\\wipe.pac",
          isRemote: false,
          isArchive: false,
          engine: "unisoc",
          selectedFile: "wipe.pac",
          summary: "UNISOC PAC",
          packageProduct: null,
          packageChip: null,
          candidates: [],
          daPath: null,
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_discover_targets") {
        if (targetMode === "empty") {
          return {
            targets: [],
            recommendedId: null,
            multipleMatches: false,
            defaultModeGuidance: "UNISOC",
          } as T;
        }
        if (targetMode === "unauthorized") {
          return {
            targets: [
              {
                id: "adb:UNAUTH1",
                transport: "adb",
                label: "ADB · UNAUTH1",
                serial: "UNAUTH1",
                port: null,
                model: null,
                product: null,
                socVendor: null,
                socModel: null,
                unlocked: null,
                userspace: null,
                compatibility: "warning",
                score: 10,
                reasons: ["ADB device is unauthorized"],
                modePlan: {
                  currentMode: "android_adb",
                  requiredMode: "unisoc_download",
                  transition: "manual_required",
                  commandHint: null,
                  instruction:
                    "ADB device is unauthorized; approve USB debugging.",
                },
              },
            ],
            recommendedId: null,
            multipleMatches: false,
            defaultModeGuidance: "UNISOC",
          } as T;
        }
        return {
          targets: [
            {
              id: "com:5",
              transport: "com_port",
              label: "COM5 · SPRD U2S Diag",
              serial: null,
              port: 5,
              model: null,
              product: null,
              socVendor: "Unisoc",
              socModel: null,
              unlocked: null,
              userspace: null,
              compatibility: "recommended",
              score: 100,
              reasons: [],
              modePlan: {
                currentMode: "unisoc_download",
                requiredMode: "unisoc_download",
                transition: "already_ready",
                commandHint: null,
                instruction: "Ready on COM5.",
              },
            },
          ],
          recommendedId: "com:5",
          multipleMatches: false,
          defaultModeGuidance: "UNISOC",
        } as T;
      }
      if (command === "flash_execute_version") {
        return {
          engine: "unisoc",
          verified: true,
          writeConfirmation: "confirmed",
          adbReconnect: "skipped",
          logPath: null,
          output: "Passed",
          resolvedFile: "wipe.pac",
          port: 5,
          adbSerial: null,
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    await user.type(
      screen.getByLabelText("Firmware version path"),
      "D:\\Firmware\\wipe.pac",
    );
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC · PAC");

    expect(screen.getByText("How to enable USB Debugging")).toBeTruthy();

    targetMode = "unauthorized";
    await user.click(
      screen.getByRole("button", { name: "Refresh devices and COM ports" }),
    );
    expect(
      await screen.findByText("Approve USB debugging on the phone"),
    ).toBeTruthy();

    targetMode = "com";
    await user.click(
      screen.getByRole("button", { name: "Refresh devices and COM ports" }),
    );
    await user.click(screen.getByRole("button", { name: "Flash version" }));

    expect(await screen.findByText(/If userdata was wiped/i)).toBeTruthy();
  });

  it("prioritizes ADB devices over generic COM1 and shows ADB enable guide when only generic COM1 exists", async () => {
    mockIPC(() => undefined);
    let onlyGenericCom = false;
    const invoke = vi.mocked(call);
    invoke.mockImplementation(async <T,>(command: string) => {
      if (command === "flash_history_list") return [] as T;
      if (command === "flash_resolve_version") {
        return {
          inputPath: "D:\\Firmware\\MT6768_Android_scatter.txt",
          normalizedPath: "D:\\Firmware\\MT6768_Android_scatter.txt",
          isRemote: false,
          isArchive: false,
          engine: "mtk_v5",
          selectedFile: "MT6768_Android_scatter.txt",
          summary: "MT6768 · EMMC",
          packageProduct: null,
          packageChip: "MT6768",
          candidates: [],
          daPath: "D:\\Firmware\\MTK_AllInOne_DA.bin",
          authPath: null,
          partitions: [],
          engineAvailable: true,
          engineHint: null,
          needsStaging: false,
        } as T;
      }
      if (command === "flash_discover_targets") {
        const genericCom1 = {
          id: "com:1",
          transport: "com_port",
          label: "COM1 · Communications Port",
          serial: null,
          port: 1,
          model: null,
          product: null,
          socVendor: null,
          socModel: null,
          unlocked: null,
          userspace: null,
          compatibility: "incompatible",
          score: 0,
          reasons: ["COM port is not a MediaTek VCOM interface"],
          modePlan: {
            currentMode: "unknown",
            requiredMode: "mtk_vcom",
            transition: "manual_required",
            commandHint: null,
            instruction: "Connect a MediaTek PreLoader/BROM VCOM port.",
          },
        };
        return {
          targets: onlyGenericCom
            ? [genericCom1]
            : [
                {
                  id: "adb:MTK888",
                  transport: "adb",
                  label: "ADB · MTK888 · MtkPhone",
                  serial: "MTK888",
                  port: null,
                  model: "MtkPhone",
                  product: "MtkPhone",
                  socVendor: "MediaTek",
                  socModel: "MT6768",
                  unlocked: null,
                  userspace: null,
                  compatibility: "recommended",
                  score: 95,
                  reasons: ["ADB device uses MediaTek SoC"],
                  modePlan: {
                    currentMode: "android_adb",
                    requiredMode: "mtk_vcom",
                    transition: "automatic",
                    commandHint: null,
                    instruction: "Auto reboot",
                  },
                },
                genericCom1,
              ],
          recommendedId: onlyGenericCom ? null : "adb:MTK888",
          multipleMatches: false,
          defaultModeGuidance: "MTK VCOM",
        } as T;
      }
      return undefined as T;
    });

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    await user.type(
      screen.getByLabelText("Firmware version path"),
      "D:\\Firmware\\MT6768_Android_scatter.txt",
    );
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("MTK V5 · Scatter");

    const primaryList = screen.getByRole("radiogroup", {
      name: "Target device or COM port",
    });
    expect(
      within(primaryList).getByText("ADB · MTK888 · MtkPhone"),
    ).toBeTruthy();
    expect(
      within(primaryList).queryByText("COM1 · Communications Port"),
    ).toBeNull();

    const fallbackSummary = screen.getByText("COM port / Manual fallback");
    const fallbackDetails = fallbackSummary.closest("details");
    expect(fallbackDetails).not.toBeNull();
    expect(fallbackDetails?.hasAttribute("open")).toBe(false);
    expect(
      within(fallbackDetails!).getByText("COM1 · Communications Port"),
    ).toBeTruthy();
    expect(
      within(fallbackDetails!).getByText("Auto-detect download COM port"),
    ).toBeTruthy();

    onlyGenericCom = true;
    await user.click(
      screen.getByRole("button", { name: "Refresh devices and COM ports" }),
    );
    const noDeviceCard = await screen.findByRole("region", {
      name: "No compatible device detected",
    });
    expect(
      within(noDeviceCard).getByText("How to enable USB Debugging"),
    ).toBeTruthy();
  });

  it("clears pending enter-download-mode refresh timer on close and uses latest firmware path when still open", async () => {
    mockIPC(() => undefined);
    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_history_list") return [] as T;
        if (command === "flash_enter_download_mode") return true as T;
        if (command === "flash_resolve_version") {
          const p = String(args?.path ?? "");
          return {
            inputPath: p,
            normalizedPath: p,
            isRemote: false,
            isArchive: false,
            engine: "mtk_v5",
            selectedFile: p.split("\\").pop() ?? p,
            summary: p,
            packageProduct: null,
            packageChip: "MT6768",
            candidates: [],
            daPath: null,
            authPath: null,
            partitions: [],
            engineAvailable: true,
            engineHint: null,
            needsStaging: false,
          } as T;
        }
        if (command === "flash_discover_targets") {
          return {
            targets: [
              {
                id: "adb:MTK555",
                transport: "adb",
                label: "ADB · MTK555",
                serial: "MTK555",
                port: null,
                model: "Phone",
                product: "Phone",
                socVendor: "MediaTek",
                socModel: "MT6768",
                unlocked: null,
                userspace: null,
                compatibility: "recommended",
                score: 95,
                reasons: [],
                modePlan: {
                  currentMode: "android_adb",
                  requiredMode: "mtk_vcom",
                  transition: "automatic",
                  commandHint: null,
                  instruction: "Auto reboot",
                },
              },
            ],
            recommendedId: "adb:MTK555",
            multipleMatches: false,
            defaultModeGuidance: "MTK VCOM",
          } as T;
        }
        return undefined as T;
      },
    );

    const scheduled: Array<{ fn: () => void; ms: number; id: number }> = [];
    const cleared: number[] = [];
    const origSetTimeout = window.setTimeout;
    const origClearTimeout = window.clearTimeout;
    const setTimeoutSpy = vi.spyOn(window, "setTimeout").mockImplementation(((
      cb: TimerHandler,
      ms?: number,
    ) => {
      if (ms === 1500 && typeof cb === "function") {
        const id = 9000 + scheduled.length;
        scheduled.push({ fn: cb as () => void, ms, id });
        return id as unknown as ReturnType<typeof setTimeout>;
      }
      return origSetTimeout(cb, ms);
    }) as typeof window.setTimeout);
    const clearTimeoutSpy = vi
      .spyOn(window, "clearTimeout")
      .mockImplementation(((id?: number) => {
        if (typeof id === "number" && id >= 9000) {
          cleared.push(id);
          return;
        }
        origClearTimeout(id);
      }) as typeof window.clearTimeout);

    try {
      const user = userEvent.setup();
      const view = render(
        <DirectFlashDialog
          open={true}
          onOpenChange={() => {}}
          mode="workspace"
          language="en"
          collecting={false}
        />,
      );

      const input = screen.getByLabelText("Firmware version path");
      await user.type(input, "D:\\Firmware\\old_scatter.txt");
      await user.click(screen.getByRole("button", { name: "Inspect" }));
      await screen.findByText("MTK V5 · Scatter");

      await user.click(
        screen.getByRole("button", { name: "Enter download mode" }),
      );
      expect(scheduled.length).toBe(1);

      await user.clear(input);
      await user.type(input, "D:\\Firmware\\new_scatter.txt");
      invoke.mockClear();

      scheduled[0].fn();
      await waitFor(() => {
        expect(invoke).toHaveBeenCalledWith("flash_discover_targets", {
          path: "D:\\Firmware\\new_scatter.txt",
        });
      });

      await user.click(screen.getByRole("button", { name: "Inspect" }));
      await screen.findByText("MTK V5 · Scatter");
      await user.click(
        screen.getByRole("button", { name: "Enter download mode" }),
      );
      expect(scheduled.length).toBe(2);
      const secondTimerId = scheduled[1].id;

      view.rerender(
        <DirectFlashDialog
          open={false}
          onOpenChange={() => {}}
          mode="workspace"
          language="en"
          collecting={false}
        />,
      );
      expect(cleared).toContain(secondTimerId);
    } finally {
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
    }
  });

  it("shows disabling Stop button during pac_verify and swallows rejected revealPath on Open log", async () => {
    mockIPC(() => undefined);
    let emitProgress: ((event: Record<string, unknown>) => void) | null = null;
    let resolveFlash!: (value: unknown) => void;
    const invoke = vi.mocked(call);
    invoke.mockImplementation(
      async <T,>(command: string, args?: Record<string, unknown>) => {
        if (command === "flash_history_list") {
          return [
            {
              id: "hist-pruned",
              timestamp: "2026-12-03T10:00:00Z",
              inputPath: "D:\\Firmware\\pac_verify.pac",
              resolvedFile: "pac_verify.pac",
              engine: "unisoc",
              targetLabel: "COM5",
              serial: null,
              port: 5,
              status: "passed",
              verified: true,
              error: null,
              logPath: "C:\\logs\\missing-history.log",
            },
          ] as T;
        }
        if (command === "flash_cancel_prepare") return true as T;
        if (command === "flash_resolve_version") {
          return {
            inputPath: "D:\\Firmware\\pac_verify.pac",
            normalizedPath: "D:\\Firmware\\pac_verify.pac",
            isRemote: false,
            isArchive: false,
            engine: "unisoc",
            selectedFile: "pac_verify.pac",
            summary: "UNISOC PAC",
            packageProduct: null,
            packageChip: null,
            candidates: [],
            daPath: null,
            authPath: null,
            partitions: [],
            engineAvailable: true,
            engineHint: null,
            needsStaging: false,
          } as T;
        }
        if (command === "flash_discover_targets") {
          return {
            targets: [
              {
                id: "com:5",
                transport: "com_port",
                label: "COM5 · SPRD U2S Diag",
                serial: null,
                port: 5,
                model: null,
                product: null,
                socVendor: "Unisoc",
                socModel: null,
                unlocked: null,
                userspace: null,
                compatibility: "recommended",
                score: 100,
                reasons: [],
                modePlan: {
                  currentMode: "unisoc_download",
                  requiredMode: "unisoc_download",
                  transition: "already_ready",
                  commandHint: null,
                  instruction: "Ready on COM5.",
                },
              },
            ],
            recommendedId: "com:5",
            multipleMatches: false,
            defaultModeGuidance: "UNISOC",
          } as T;
        }
        if (command === "flash_execute_version") {
          const channel = args?.progress as
            | { onmessage?: (event: Record<string, unknown>) => void }
            | undefined;
          emitProgress = (event) => channel?.onmessage?.(event);
          return (await new Promise<unknown>((resolve) => {
            resolveFlash = resolve;
          })) as T;
        }
        return undefined as T;
      },
    );

    vi.mocked(revealPath).mockRejectedValue(new Error("log file pruned"));

    const user = userEvent.setup();
    render(
      <DirectFlashDialog
        open={true}
        onOpenChange={() => {}}
        mode="workspace"
        language="en"
        collecting={false}
      />,
    );

    const historyOpenLog = await screen.findByRole("button", {
      name: "Open log",
    });
    await user.click(historyOpenLog);
    expect(revealPath).toHaveBeenCalledWith("C:\\logs\\missing-history.log");

    await user.type(
      screen.getByLabelText("Firmware version path"),
      "D:\\Firmware\\pac_verify.pac",
    );
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    await screen.findByText("UNISOC PAC");

    await user.click(screen.getByRole("button", { name: "Flash version" }));
    await waitFor(() => expect(emitProgress).not.toBeNull());
    emitProgress!({
      stage: "verifying",
      substage: "pac_verify",
      message: "Verifying PAC checksums…",
      percent: 25,
      logLine: null,
    });

    const stopBtn = await screen.findByRole("button", { name: "Stop" });
    await user.click(stopBtn);
    expect(invoke).toHaveBeenCalledWith("flash_cancel_prepare");
    expect(screen.getByRole("button", { name: "Stopping…" })).toHaveProperty(
      "disabled",
      true,
    );

    resolveFlash({
      engine: "unisoc",
      verified: true,
      writeConfirmation: "confirmed",
      adbReconnect: "skipped",
      logPath: "C:\\logs\\missing-attempt.log",
      output: "Passed",
      resolvedFile: "pac_verify.pac",
      port: 5,
      adbSerial: null,
    });
    await screen.findByRole("heading", { name: "Firmware written" });
    const openLogButtons = screen.getAllByRole("button", { name: "Open log" });
    await user.click(openLogButtons[0]);
    expect(revealPath).toHaveBeenCalledWith("C:\\logs\\missing-attempt.log");
  });
});
