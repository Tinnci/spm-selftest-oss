import "./direct-flash-setup";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it, vi } from "vitest";
import { DirectFlashDialog } from "../src/components/direct-flash-dialog";
import { call } from "../src/api/transport";

describe("Direct version flashing", () => {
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
});
