import "./direct-flash-setup";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { DirectFlashDialog } from "../src/components/direct-flash-dialog";
import { call } from "../src/api/transport";
import { revealPath } from "../src/api/shell";

describe("Direct version flashing", () => {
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
