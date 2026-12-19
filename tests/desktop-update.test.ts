import { createElement } from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { UpdateNotes } from "../src/components/update-notes";
import { UpdateSettings } from "../src/components/update-settings";
import { useDesktopUpdate } from "../src/hooks/useDesktopUpdate";
import { resolveUpdateChannel, type UpdateChannel } from "../src/preferences";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("checks automatically in packaged desktop builds", async () => {
  vi.stubEnv("PROD", false);
  const { unmount } = renderHook(useDesktopUpdate);
  expect(invoke).not.toHaveBeenCalled();
  unmount();

  vi.stubEnv("PROD", true);
  vi.mocked(invoke).mockResolvedValue(null);
  const { result } = renderHook(() => useDesktopUpdate());
  await waitFor(() => expect(result.current.status).toBe("current"));
  expect(invoke).toHaveBeenCalledWith("check_desktop_update", {
    channel: "stable",
  });
});

it("installs only when requested and offers a retry on failure", async () => {
  vi.stubEnv("PROD", true);
  vi.mocked(invoke)
    .mockResolvedValueOnce({ id: 7, version: "0.2.0" })
    .mockRejectedValueOnce(new Error("Download interrupted"))
    .mockResolvedValueOnce({ mode: "inPlace", launched: false });
  vi.mocked(relaunch).mockResolvedValue(undefined);
  const { result } = renderHook(useDesktopUpdate);
  await waitFor(() => expect(result.current.availableVersion).toBe("0.2.0"));
  expect(invoke).toHaveBeenCalledTimes(1);

  await act(() => result.current.install());
  expect(result.current.status).toBe("installFailed");
  expect(result.current.availableVersion).toBe("0.2.0");
  expect(relaunch).not.toHaveBeenCalled();

  await act(() => result.current.install());
  expect(result.current.status).toBe("restartRequired");
  expect(invoke).toHaveBeenLastCalledWith("install_desktop_update", { id: 7 });
  expect(relaunch).toHaveBeenCalledOnce();
});

it("hands off to staged setup.exe on Windows without calling relaunch", async () => {
  vi.stubEnv("PROD", true);
  vi.mocked(invoke)
    .mockResolvedValueOnce({ id: 9, version: "0.2.0", portable: true })
    .mockResolvedValueOnce({
      mode: "installer",
      installerPath:
        "C:\\Users\\test\\SPM-SelfTest\\updates\\v0.2.0\\setup.exe",
      launched: true,
    });
  const { result } = renderHook(useDesktopUpdate);
  await waitFor(() => expect(result.current.availableVersion).toBe("0.2.0"));
  expect(result.current.portable).toBe(true);

  await act(() => result.current.install());
  expect(result.current.status).toBe("launching");
  expect(result.current.installerPath).toContain("setup.exe");
  expect(relaunch).not.toHaveBeenCalled();
});

it("falls back to manualInstall when staged setup.exe fails to auto-launch", async () => {
  vi.stubEnv("PROD", true);
  vi.mocked(invoke)
    .mockResolvedValueOnce({ id: 11, version: "0.2.0", portable: false })
    .mockResolvedValueOnce({
      mode: "installer",
      installerPath:
        "C:\\Users\\test\\SPM-SelfTest\\updates\\v0.2.0\\setup.exe",
      launched: false,
    });
  const { result } = renderHook(useDesktopUpdate);
  await waitFor(() => expect(result.current.availableVersion).toBe("0.2.0"));

  await act(() => result.current.install());
  expect(result.current.status).toBe("manualInstall");
  expect(result.current.installerPath).toContain("setup.exe");
  expect(relaunch).not.toHaveBeenCalled();
});

it("replaces portable executable in place without calling relaunch", async () => {
  vi.stubEnv("PROD", true);
  vi.mocked(invoke)
    .mockResolvedValueOnce({
      id: 12,
      version: "0.2.0",
      portable: true,
      portableReplace: true,
    })
    .mockResolvedValueOnce({
      mode: "portable",
      installerPath: "D:\\Tools\\SPM-SelfTest.exe",
      launched: true,
    });
  const { result } = renderHook(useDesktopUpdate);
  await waitFor(() => expect(result.current.availableVersion).toBe("0.2.0"));
  expect(result.current.portableReplace).toBe(true);

  await act(() => result.current.install());
  expect(result.current.status).toBe("launching");
  expect(result.current.installerPath).toBe("D:\\Tools\\SPM-SelfTest.exe");
  expect(relaunch).not.toHaveBeenCalled();
});

it("resolves default channel from build version unless overridden", () => {
  expect(resolveUpdateChannel(null, "0.1.53")).toBe("stable");
  expect(resolveUpdateChannel(null, "0.1.54-dev.1")).toBe("dev");
  expect(resolveUpdateChannel("stable", "0.1.54-dev.1")).toBe("stable");
  expect(resolveUpdateChannel("dev", "0.1.53")).toBe("dev");
});

it("drops stale channel check responses and preserves latest release notes", async () => {
  vi.stubEnv("PROD", true);
  let resolveStable!: (value: unknown) => void;
  let resolveDev!: (value: unknown) => void;
  vi.mocked(invoke)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStable = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDev = resolve;
        }),
    );

  const { result, rerender } = renderHook(
    ({ channel }: { channel: UpdateChannel }) => useDesktopUpdate(channel),
    { initialProps: { channel: "stable" } },
  );

  rerender({ channel: "dev" });
  expect(invoke).toHaveBeenNthCalledWith(1, "check_desktop_update", {
    channel: "stable",
  });
  expect(invoke).toHaveBeenNthCalledWith(2, "check_desktop_update", {
    channel: "dev",
  });

  await act(async () => {
    resolveDev({
      id: 21,
      version: "0.1.54-dev.2",
      channel: "dev",
      notes: "Fix PAC verify",
    });
  });
  await waitFor(() =>
    expect(result.current.availableVersion).toBe("0.1.54-dev.2"),
  );
  expect(result.current.notes).toBe("Fix PAC verify");

  await act(async () => {
    resolveStable({
      id: 20,
      version: "0.1.53",
      channel: "stable",
      notes: "Stale stable",
    });
  });
  expect(result.current.availableVersion).toBe("0.1.54-dev.2");
  expect(result.current.notes).toBe("Fix PAC verify");
});

it("handles aheadOfChannel and promotedEquivalent states in UpdateCheckResult and UpdateSettings", async () => {
  vi.stubEnv("PROD", true);
  vi.mocked(invoke).mockResolvedValueOnce({
    state: "aheadOfChannel",
    channel: "stable",
    currentVersion: "0.1.54-dev.5",
    latestVersion: "0.1.53",
    notes: "### Fixes\n- Earlier fix",
    releaseUrl:
      "https://github.com/Tinnci/spm-selftest-oss/releases/tag/v0.1.53",
    promotedEquivalent: false,
    update: null,
  });

  const { result: aheadResult } = renderHook(() => useDesktopUpdate("stable"));
  await waitFor(() =>
    expect(aheadResult.current.checkState).toBe("aheadOfChannel"),
  );
  expect(aheadResult.current.latestVersion).toBe("0.1.53");

  const { unmount } = render(
    createElement(UpdateSettings, {
      update: aheadResult.current,
      collecting: false,
      version: "0.1.54-dev.5",
      channel: "stable",
      onChannelChange: () => {},
    }),
  );
  expect(screen.getByText(/Ahead of Stable|领先于稳定版/)).toBeTruthy();
  expect(screen.getByText(/0\.1\.54-dev\.5.*0\.1\.53/)).toBeTruthy();
  unmount();

  vi.mocked(invoke).mockResolvedValueOnce({
    state: "updateAvailable",
    channel: "stable",
    currentVersion: "0.1.54-dev.5",
    latestVersion: "0.1.54",
    notes: "### Features\n- Dual channel",
    releaseUrl:
      "https://github.com/Tinnci/spm-selftest-oss/releases/tag/v0.1.54",
    promotedEquivalent: true,
    update: {
      id: 31,
      version: "0.1.54",
      channel: "stable",
      notes: "### Features\n- Dual channel",
    },
  });

  const { result: eqResult } = renderHook(() => useDesktopUpdate("stable"));
  await waitFor(() => expect(eqResult.current.promotedEquivalent).toBe(true));

  render(
    createElement(UpdateSettings, {
      update: eqResult.current,
      collecting: false,
      version: "0.1.54-dev.5",
      channel: "stable",
      onChannelChange: () => {},
    }),
  );
  expect(
    screen.getByRole("button", { name: /Graduate to Stable|切换至稳定版/ }),
  ).toBeTruthy();
  expect(screen.getByText(/Dual channel/)).toBeTruthy();
});

it("renders markdown release notes and toggles long notes", () => {
  const longNotes = [
    "### Features",
    "- Item 1 with `inline_code`",
    "- Item 2",
    "- Item 3",
    "- Item 4",
    "- Item 5",
    "- Item 6",
    "- Item 7",
  ].join("\n");

  render(
    createElement(UpdateNotes, {
      notes: longNotes,
      releaseUrl:
        "https://github.com/Tinnci/spm-selftest-oss/releases/tag/v0.1.54",
    }),
  );
  expect(screen.getByText("inline_code").tagName).toBe("CODE");
  expect(screen.queryByText("Item 7")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Show more|展开全部/ }));
  expect(screen.getByText("Item 7")).toBeTruthy();
});

it("displays downloaded size, speed, and ETA during desktop update download", () => {
  const { container } = render(
    createElement(UpdateSettings, {
      update: {
        enabled: true,
        status: "installing",
        checkState: "updateAvailable",
        channel: "dev",
        availableVersion: "0.1.67-dev.1",
        availableChannel: "dev",
        latestVersion: "0.1.67-dev.1",
        latestPubDate: null,
        notes: null,
        releaseUrl: null,
        promotedEquivalent: false,
        portable: false,
        portableReplace: false,
        progress: {
          stage: "downloading",
          downloaded: 18 * 1024 * 1024,
          total: 30 * 1024 * 1024,
          bytesPerSec: Math.round(2.5 * 1024 * 1024),
          etaSeconds: 5,
        },
        installerPath: null,
        restartError: "",
        checkForUpdate: vi.fn(),
        install: vi.fn(),
      },
      collecting: false,
      version: "0.1.66",
    }),
  );

  const statusNode = container.querySelector('[role="status"]');
  expect(statusNode?.textContent).toContain("60%");
  expect(statusNode?.textContent).toContain("18.0 MB / 30.0 MB");
  expect(statusNode?.textContent).toContain("2.5 MB/s");
  expect(statusNode?.textContent).toContain("~5s");
});
