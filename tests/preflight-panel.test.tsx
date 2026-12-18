import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PreflightPanel } from "../src/components/self-test/preflight-panel";
import { setLanguage } from "../src/i18n";
import type { PreflightEvidence } from "../src/api/self_test";

beforeEach(async () => {
  await setLanguage("zh-CN");
});
afterEach(cleanup);

const evidence: PreflightEvidence = {
  source_path: "D:/release",
  source_kind: "directory",
  platform_hint: "mtk",
  metadata_ready: true,
  checks: [
    { level: "pass", code: "preflight_vendor_boot_debug_distinct", params: {} },
    { level: "warn", code: "preflight_kernel_unknown", params: {} },
    {
      level: "error",
      code: "preflight_archive_corrupt",
      params: { file: "symbols.zip", detail: "empty archive" },
    },
  ],
  deliverables: [
    {
      role: "user_package",
      status: "ok",
      file_name: "demo-user.zip",
      size_bytes: 2048,
      zip_entries: 12,
      detail: "",
    },
    {
      role: "symbols",
      status: "corrupt",
      file_name: "symbols.zip",
      size_bytes: 0,
      detail: "empty archive",
    },
  ],
};

it("prioritizes invalid files and copies only the problems in severity order", () => {
  const onCopy = vi.fn();
  render(
    <PreflightPanel
      evidence={evidence}
      onCopy={onCopy}
      onRepeat={vi.fn()}
      repeatDisabled={false}
    />,
  );
  const rows = screen.getAllByRole("row");
  expect(within(rows[1]).getByText("异常")).toBeTruthy();
  expect(within(rows[2]).getByText("12 项")).toBeTruthy();
  expect(screen.getByText("1 项警告")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "复制问题清单" }));
  const text = onCopy.mock.calls[0][0];
  expect(text).not.toContain("D:/release");
  expect(text).toContain("symbols.zip");
  expect(text.indexOf("[错误]")).toBeLessThan(text.indexOf("[警告]"));
  expect(text).not.toContain("哈希不同");
  expect(evidence.deliverables[0].role).toBe("user_package");
});

it("separates single ZIP readability from missing build metadata", () => {
  render(
    <PreflightPanel
      evidence={{
        ...evidence,
        source_kind: "target_files_zip",
        metadata_ready: false,
        checks: [],
        deliverables: [evidence.deliverables[0]],
      }}
      onCopy={vi.fn()}
      onRepeat={vi.fn()}
      repeatDisabled
    />,
  );
  expect(screen.getByText(/仅校验所选 ZIP/)).toBeTruthy();
  expect(screen.getByText("文件可读 1 / 1")).toBeTruthy();
  expect(screen.getByText("未读取到构建属性")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "复制问题清单" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "再次预检" }).hasAttribute("disabled"),
  ).toBe(true);
});

it("filters files independently from checks, locates the missing item and keeps the fix in the copy", () => {
  const copy = vi.fn();
  const missing = {
    ...evidence.deliverables[1],
    status: "missing" as const,
    file_name: "",
  };
  render(
    <PreflightPanel
      evidence={{
        ...evidence,
        deliverables: [evidence.deliverables[0], missing],
        checks: [
          evidence.checks[1],
          {
            code: "preflight_deliverable_missing",
            level: "error",
            params: { role: "symbols" },
          },
        ],
      }}
      onCopy={copy}
      onRepeat={vi.fn()}
      repeatDisabled={false}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "异常文件 1" }));
  expect(screen.queryByText("刷机包")).toBeNull();
  expect(screen.getByText(/未提取到内核版本/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "查看对应行" }));
  expect(document.activeElement).toBe(screen.getByText("符号包").closest("tr"));
  fireEvent.click(screen.getByRole("button", { name: "复制问题清单" }));
  expect(copy.mock.calls[0][0]).toContain("文件名含 symbols");
  fireEvent.click(screen.getByRole("button", { name: "全部 2" }));
  expect(screen.getByText("刷机包")).toBeTruthy();
});

it("omits network locations from both the heading and diagnostic values", () => {
  const onCopy = vi.fn();
  const source = String.raw`\\server.example.invalid\share\Demo`;
  render(
    <PreflightPanel
      evidence={{
        ...evidence,
        source_path: source,
        checks: [
          {
            level: "error",
            code: "preflight_archive_corrupt",
            params: { file: "test.zip", detail: source },
          },
        ],
      }}
      onCopy={onCopy}
      onRepeat={vi.fn()}
      repeatDisabled={false}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "复制问题清单" }));
  expect(onCopy.mock.calls[0][0]).not.toContain("server.example.invalid");
  expect(onCopy.mock.calls[0][0]).toContain("test.zip");
});
