import "./direct-flash-setup";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it, vi } from "vitest";
import { DirectFlashDialog } from "../src/components/direct-flash-dialog";
import { VendorFlashPanel } from "../src/components/vendor-flash-panel";
import { call } from "../src/api/transport";

describe("Direct version flashing", () => {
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
});
