import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { call } from "../src/api/transport";
import { setLanguage } from "../src/i18n";
import {
  AdbSetup,
  PathAction,
  notifyToolScan,
} from "../src/components/tool-setup";
import { ToastProvider } from "../src/components/ui/toast";
import { DeviceBar } from "../src/components/self-test/device-bar";
import { SelfTestProvider } from "../src/selftest/host-context";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../src/api/transport", () => ({
  call: vi.fn(),
  desktop: () => true,
  formatErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
  formatErrorWithStack: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
  truncateLogText: (text: string) => text,
}));
beforeEach(async () => {
  await setLanguage("zh-CN");
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("offers both download routes and refreshes ADB after a valid folder selection", async () => {
  const user = userEvent.setup();
  const configured = vi.fn();
  render(
    <SelfTestProvider adapter={{ adbSetup: AdbSetup }}>
      <DeviceBar
        env={{
          adb_found: false,
          adb_path: "",
          adb_version: "",
          error: "adb not found",
          devices: [],
        }}
        scanning={false}
        adbBusy={false}
        onScan={vi.fn()}
        onRestart={vi.fn()}
        onConfigured={configured}
      />
    </SelfTestProvider>,
  );
  await user.click(screen.getByText("Google 官方下载"));
  await user.click(screen.getByText(/镜像加速/));
  const os = navigator.platform.startsWith("Win") ? "windows" : "linux";
  expect(openUrl).toHaveBeenCalledWith(
    `https://dl.google.com/android/repository/platform-tools-latest-${os}.zip`,
  );
  expect(openUrl).toHaveBeenCalledWith(
    `https://redirector.gvt1.com/edgedl/android/repository/platform-tools-latest-${os}.zip`,
  );
  vi.mocked(call)
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce("invalid_platform_tools")
    .mockResolvedValueOnce({ tools: [] });
  const pick = screen.getByText("选择已解压目录");
  await user.click(pick);
  await user.click(pick);
  expect(screen.getByRole("alert").textContent).toMatch(/platform-tools/);
  expect(configured).not.toHaveBeenCalled();
  await user.click(pick);
  expect(call).toHaveBeenCalledWith("pick_platform_tools");
  expect(configured).toHaveBeenCalledOnce();
});

it("keeps cancellation and failure retryable and shares a saved directory across tools", async () => {
  const user = userEvent.setup();
  vi.mocked(call)
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce("denied")
    .mockResolvedValueOnce(true);
  render(
    <>
      <AdbSetup
        path="/opt/platform-tools/adb"
        onConfigured={vi.fn()}
        disabled={false}
      />
      <PathAction kind="fastboot" path="/opt/platform-tools/fastboot" />
    </>,
  );
  const button = screen.getAllByText("添加到用户 PATH")[0];
  await user.click(button);
  expect(call).toHaveBeenCalledWith("add_tool_to_path", {
    kind: "adb",
    path: "/opt/platform-tools/adb",
    zh: true,
  });
  await user.click(button);
  expect(screen.getByRole("alert").textContent).toContain("denied");
  await user.click(button);
  expect(screen.queryByText("添加到用户 PATH")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.getAllByText(/已写入用户登录配置|已加入用户 PATH/),
  ).toHaveLength(2);
});

it("groups tools in one directory and waits for the toast action before requesting PATH", async () => {
  const toast = {
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    show: vi.fn(),
  };
  const kinds = ["adb", "fastboot"] as const;
  const overview = {
    tools: kinds.map((kind) => ({
      kind,
      path: "/sdk/platform-tools/" + kind,
      source: "auto" as const,
      valid: true,
      warning: null,
    })),
    missingFromPath: [...kinds],
    configPath: null,
    everythingAvailable: false,
  };
  notifyToolScan(toast, overview);
  expect(toast.info).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
  vi.mocked(call).mockResolvedValueOnce(true);
  toast.info.mock.calls[0][1].action.onClick();
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
  expect(call).toHaveBeenCalledWith("add_tool_to_path", {
    kind: "adb",
    path: "/sdk/platform-tools/adb",
    zh: true,
  });
  notifyToolScan(toast, overview);
  expect(toast.info).toHaveBeenCalledOnce();
});

it("groups separate directories into one passive reminder and lets users choose the tool", () => {
  const toast = {
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    show: vi.fn(),
  };
  const open = vi.fn();
  const kinds = ["adb", "fastboot"] as const;
  const overview = {
    tools: kinds.map((kind) => ({
      kind,
      path: "/tools/" + kind + "/" + kind,
      source: "auto" as const,
      valid: true,
      warning: null,
    })),
    missingFromPath: [...kinds],
    configPath: null,
    everythingAvailable: false,
  };
  notifyToolScan(toast, overview, open, true);
  notifyToolScan(toast, overview, open, true);
  expect(toast.info).toHaveBeenCalledOnce();
  toast.info.mock.calls[0][1].action.onClick();
  expect(open).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
});

it("keeps the panel action usable after dismissing the proactive toast", async () => {
  const user = userEvent.setup();
  const path = "/another-sdk/platform-tools/adb";
  render(
    <ToastProvider>
      <AdbSetup path={path} disabled={false} onConfigured={vi.fn()} />
    </ToastProvider>,
  );
  const close = await screen.findByLabelText("关闭通知");
  expect(screen.getAllByText("添加到用户 PATH")).toHaveLength(2);
  await user.click(close);
  await waitFor(() => expect(screen.queryByLabelText("关闭通知")).toBeNull());
  expect(call).not.toHaveBeenCalled();
  vi.mocked(call).mockResolvedValueOnce(true);
  await user.click(screen.getByText("添加到用户 PATH"));
  expect(call).toHaveBeenCalledWith("add_tool_to_path", {
    kind: "adb",
    path,
    zh: true,
  });
  expect(await screen.findByLabelText("关闭通知")).toBeTruthy();
  expect(screen.queryByText("添加到用户 PATH")).toBeNull();
});
