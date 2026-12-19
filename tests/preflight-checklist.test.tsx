import { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { PreflightChecklist } from "@/components/self-test/preflight-checklist";
import type { ReleasePrescan } from "@/api/self_test";

const basePrescan: ReleasePrescan = {
  source_path: "D:\\Releases\\DEMO-A1",
  source_kind: "directory",
  platform_hint: "unisoc",
  has_vendor_boot: true,
  deliverables: [
    {
      role: "user_package",
      requirement: "required",
      candidates: [
        { file_name: "DEMO-A1-user.pac", size_bytes: 4_294_967_296 },
      ],
    },
    {
      role: "target_files",
      requirement: "required",
      candidates: [
        {
          file_name: "DEMO-A1-V12-target_files.zip",
          size_bytes: 2_147_483_648,
        },
        {
          file_name: "DEMO-A1-V11-target_files.zip",
          size_bytes: 2_000_000_000,
        },
      ],
    },
    {
      role: "symbols",
      requirement: "required",
      candidates: [
        { file_name: "DEMO-A1-symbols.zip", size_bytes: 1_300_000_000 },
      ],
    },
    {
      role: "ota_package",
      requirement: "required",
      candidates: [{ file_name: "DEMO-A1-ota.zip", size_bytes: 826_000_000 }],
    },
    {
      role: "vmlinux",
      requirement: "required",
      candidates: [{ file_name: "vmlinux.zip", size_bytes: 156_000_000 }],
    },
    {
      role: "vendor_boot_debug",
      requirement: "required",
      candidates: [],
    },
  ],
};

describe("PreflightChecklist", () => {
  afterEach(cleanup);

  it("renders grey expected deliverables before a path is chosen", () => {
    render(
      <PreflightChecklist
        hasPath={false}
        prescan={null}
        prescanning={false}
        prescanError=""
        onRetryPrescan={() => {}}
        collecting={false}
        deliverableProgress={{}}
        preflightPercent={null}
        elapsedSeconds={0}
        targets={[]}
        targetFile=""
        onSelectTarget={() => {}}
        firstTargetRef={createRef()}
      />,
    );
    expect(screen.getByText("待选择目录")).toBeTruthy();
    expect(screen.getByText("user.zip / .pac")).toBeTruthy();
    expect(screen.getByText("target_files.zip")).toBeTruthy();
  });

  it("shows skeleton loading while preserving deliverable labels during prescan", () => {
    render(
      <PreflightChecklist
        hasPath
        prescan={null}
        prescanning
        prescanError=""
        onRetryPrescan={() => {}}
        collecting={false}
        deliverableProgress={{}}
        preflightPercent={null}
        elapsedSeconds={0}
        targets={[]}
        targetFile=""
        onSelectTarget={() => {}}
        firstTargetRef={createRef()}
      />,
    );
    expect(screen.getByText("正在扫描…")).toBeTruthy();
    expect(screen.getByText("刷机包")).toBeTruthy();
    expect(screen.getByText("目标文件包")).toBeTruthy();
  });

  it("renders candidates, missing required warning, and radio selection for multiple target_files", () => {
    const onSelectTarget = vi.fn();
    render(
      <PreflightChecklist
        hasPath
        prescan={basePrescan}
        prescanning={false}
        prescanError=""
        onRetryPrescan={() => {}}
        collecting={false}
        deliverableProgress={{}}
        preflightPercent={null}
        elapsedSeconds={0}
        targets={[
          "DEMO-A1-V12-target_files.zip",
          "DEMO-A1-V11-target_files.zip",
        ]}
        targetFile=""
        onSelectTarget={onSelectTarget}
        firstTargetRef={createRef()}
      />,
    );
    expect(screen.getByText("已找到 5 项 · 缺少 1 项")).toBeTruthy();
    expect(screen.getByText("DEMO-A1-user.pac")).toBeTruthy();
    expect(screen.getByText("发现 2 个候选文件")).toBeTruthy();
    expect(screen.getByText("仅找到 vendor_boot.img")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("radio", { name: /DEMO-A1-V12-target_files\.zip/ }),
    );
    expect(onSelectTarget).toHaveBeenCalledWith("DEMO-A1-V12-target_files.zip");
  });

  it("shows not found when vendor_boot_debug and vendor_boot.img are both absent", () => {
    render(
      <PreflightChecklist
        hasPath
        prescan={{ ...basePrescan, has_vendor_boot: false }}
        prescanning={false}
        prescanError=""
        onRetryPrescan={() => {}}
        collecting={false}
        deliverableProgress={{}}
        preflightPercent={null}
        elapsedSeconds={0}
        targets={[]}
        targetFile=""
        onSelectTarget={() => {}}
        firstTargetRef={createRef()}
      />,
    );
    expect(screen.getByText("未找到")).toBeTruthy();
    expect(screen.queryByText("仅找到 vendor_boot.img")).toBeNull();
  });

  it("updates deliverable statuses in place during full validation", () => {
    render(
      <PreflightChecklist
        hasPath
        prescan={basePrescan}
        prescanning={false}
        prescanError=""
        onRetryPrescan={() => {}}
        collecting
        deliverableProgress={{
          user_package: {
            role: "user_package",
            status: "ok",
            fileName: "DEMO-A1-user.pac",
            detail: "4294967296 bytes",
            completed: 1,
            total: 6,
            percent: 16,
          },
          target_files: {
            role: "target_files",
            status: "ok",
            fileName: "DEMO-A1-V12-target_files.zip",
            detail: "100 entries",
            completed: 2,
            total: 6,
            percent: 33,
          },
          symbols: {
            role: "symbols",
            status: "checking",
            fileName: "DEMO-A1-symbols.zip",
            detail: "",
            completed: 2,
            total: 6,
            percent: 33,
          },
          vendor_boot_debug: {
            role: "vendor_boot_debug",
            status: "missing",
            fileName: "",
            detail: "missing",
            completed: 3,
            total: 6,
            percent: 50,
          },
        }}
        preflightPercent={{ completed: 3, total: 6, percent: 50 }}
        elapsedSeconds={4}
        targets={[]}
        targetFile="DEMO-A1-V12-target_files.zip"
        onSelectTarget={() => {}}
        firstTargetRef={createRef()}
      />,
    );
    expect(screen.getByText("正在校验交付物")).toBeTruthy();
    expect(screen.getByText("可读")).toBeTruthy();
    expect(screen.getByText("已解析")).toBeTruthy();
    expect(screen.getByText("校验中")).toBeTruthy();
    expect(screen.getByText("缺失")).toBeTruthy();
  });
});
