import { readClipboardText } from "./direct-flash-setup";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { DirectFlashDialog } from "../src/components/direct-flash-dialog";
import { call } from "../src/api/transport";
import { copyText, revealPath } from "../src/api/shell";
import { formatTransferStats } from "../src/selftest/flash-i18n";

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
});

it("keeps extracted firmware selectable after inspecting its downloaded ZIP", async () => {
  mockIPC(() => undefined);
  const archive = "D:/cache/a/p/firmware.zip";
  const folder = "D:/cache/b/p";
  const common = {
    fileName: "firmware.zip",
    cachedBytes: 2048,
    lastUsedAt: "2026-12-16T01:01:23Z",
  };
  const entries = [
    {
      ...common,
      key: "a",
      kind: "download",
      sourcePath: "D:/src/firmware.zip",
      payloadPath: archive,
    },
    {
      ...common,
      key: "b",
      kind: "extracted",
      sourcePath: archive,
      payloadPath: folder,
    },
  ];
  const invoke = vi.mocked(call);
  invoke.mockImplementation(
    async <T,>(cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "flash_cache_overview") return { entries } as T;
      if (cmd === "flash_resolve_version")
        return {
          normalizedPath: args?.path,
          isArchive: args?.path === archive,
          candidates: [],
          partitions: [],
          engineAvailable: false,
          summary: args?.path === archive ? "ZIP selected" : "Folder selected",
        } as T;
      if (cmd === "flash_discover_targets")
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
      initialPath={archive}
      initialPathSeq={1}
    />,
  );
  await screen.findByText("ZIP selected");
  const button = (await screen.findByText("Extracted")).closest("button")!;
  expect(button.textContent).toContain("firmware");
  expect(button.textContent).not.toContain(".zip");
  expect(button.title).toContain(folder);
  fireEvent.click(
    within(button.parentElement!).getByRole("button", { name: "Open folder" }),
  );
  expect(invoke).toHaveBeenCalledWith("flash_cache_open_extracted", {
    key: "b",
  });
  vi.mocked(revealPath).mockResolvedValueOnce(undefined);
  const zip = screen
    .getByText("Download", { selector: '[data-slot="badge"]' })
    .closest("button")!;
  fireEvent.click(
    within(zip.parentElement!).getByRole("button", { name: "Open folder" }),
  );
  expect(revealPath).toHaveBeenCalledWith(archive);
  fireEvent.click(button);
  await screen.findByText("Folder selected");
  const previousOpenCalls = invoke.mock.calls.filter(
    ([cmd]) => cmd === "flash_cache_open_extracted",
  ).length;
  expect(
    screen.getByText("firmware", { selector: "span.font-medium" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show in folder" }));
  expect(
    invoke.mock.calls.filter(([cmd]) => cmd === "flash_cache_open_extracted"),
  ).toHaveLength(previousOpenCalls + 1);
  expect(invoke).toHaveBeenCalledWith("flash_resolve_version", {
    path: folder,
  });
  expect(
    invoke.mock.calls.some(([cmd]) => cmd === "flash_execute_version"),
  ).toBe(false);
});
