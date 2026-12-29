import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextMenuProvider } from "../src/components/context-menu";
import {
  ToastApiOverrideProvider,
  type ToastApi,
} from "../src/components/ui/toast";
import { offerPreflightDrop } from "../src/selftest/preflight-drop";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { SelfTestPage } from "../src/SelfTestPage";
import { setLanguage } from "../src/i18n";
import { DEFAULT_RECORD_TAGS, DEFAULT_XLSX } from "../src/preferences";

const selfTestList = vi.fn();
const selfTestGet = vi.fn();
const selfTestEnv = vi.fn();
const selfTestRun = vi.fn();
const selfTestPreflight = vi.fn();
const selfTestPrescanRelease = vi.fn().mockRejectedValue({ code: "cancelled" });
const releaseDirectory = vi.fn();
const validateReleaseSource = vi.fn();
const setReleaseDirectory = vi.fn();
const selfTestUpdateMeta = vi.fn();
const selfTestDelete = vi.fn();
const selfTestDiff = vi.fn();
const selfTestExportFile = vi.fn();
const selfTestReviewPlan = vi.fn();
const selfTestReviewSave = vi.fn();
const selfTestRecheck = vi.fn();
const selfTestPreviewRecheck = vi.fn();
const selfTestPreviewRecheckOutdated = vi.fn();
const selfTestRecheckOutdated = vi.fn();
const selfTestSetBaselineLock = vi.fn();
const selfTestSetComplianceBaseline = vi.fn();
const selfTestSetMadaLockScope = vi.fn();
const selfTestOverlayLookup = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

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

vi.mock("../src/api/self_test", () => ({
  selfTestEnv: (...args: unknown[]) => selfTestEnv(...args),
  selfTestList: (...args: unknown[]) => selfTestList(...args),
  selfTestGet: (...args: unknown[]) => selfTestGet(...args),
  selfTestPreflight: (...args: unknown[]) => selfTestPreflight(...args),
  selfTestPrescanRelease: (...args: unknown[]) =>
    selfTestPrescanRelease(...args),
  selfTestReleaseDirectory: () => releaseDirectory(),
  selfTestValidateReleaseSource: (path: string) => validateReleaseSource(path),
  selfTestSetReleaseDirectory: (path: string | null) =>
    setReleaseDirectory(path),
  selfTestRun: (...args: unknown[]) => selfTestRun(...args),
  selfTestUpdateMeta: (...args: unknown[]) => selfTestUpdateMeta(...args),
  selfTestDelete: (...args: unknown[]) => selfTestDelete(...args),
  selfTestDiff: (...args: unknown[]) => selfTestDiff(...args),
  selfTestExportFile: (...args: unknown[]) => selfTestExportFile(...args),
  selfTestReviewPlan: (...args: unknown[]) => selfTestReviewPlan(...args),
  selfTestReviewSave: (...args: unknown[]) => selfTestReviewSave(...args),
  selfTestSetBaselineLock: (...args: unknown[]) =>
    selfTestSetBaselineLock(...args),
  selfTestSetComplianceBaseline: (...args: unknown[]) =>
    selfTestSetComplianceBaseline(...args),
  selfTestSetMadaLockScope: (...args: unknown[]) =>
    selfTestSetMadaLockScope(...args),
  selfTestOverlayLookup: (...args: unknown[]) => selfTestOverlayLookup(...args),
  selfTestStorage: vi.fn(),
  selfTestRename: vi.fn(),
  CURRENT_CHECK_RULES_VERSION: 2,
  selfTestRecheck: (...args: unknown[]) => selfTestRecheck(...args),
  selfTestPreviewRecheck: (...args: unknown[]) =>
    selfTestPreviewRecheck(...args),
  selfTestPreviewRecheckOutdated: (...args: unknown[]) =>
    selfTestPreviewRecheckOutdated(...args),
  selfTestRecheckOutdated: (...args: unknown[]) =>
    selfTestRecheckOutdated(...args),
  selfTestAdbRestart: vi.fn(),
  selfTestWaitDevice: vi.fn(),
}));

const summary = {
  id: "20261119-100000-000",
  collected_at: (() => {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${now.getFullYear()}-${month}-${day}T10:00:00+08:00`;
  })(),
  name: "DEMO_IR_V14_20261119",
  serial: "ABC123",
  note: "pre-test",
  test_type: "IR" as const,
  tags: ["internal"],
  model_code: "DEMO-A1",
  ota_version: "OTA2",
  verdict: "pass" as const,
  check_status: "pass" as const,
  check_errors: 0,
  check_warnings: 0,
  baseline_id: "",
  patch_reference: "2026-11-19",
  patch_valid_days: 90,
  model: "Demo Phone A1",
  build: "DEMO-R14-001",
  android: "15",
  gms: "15_r1",
  patch: "2026-11-01",
  package_count: 2,
  feature_count: 1,
  soc_vendor: "Unisoc",
  soc_model: "UMS9230",
};

const detail = {
  id: summary.id,
  collected_at: summary.collected_at,
  name: summary.name,
  serial: summary.serial,
  adb_path: "/usr/bin/adb",
  adb_version: "1.0.41",
  note: summary.note,
  test_type: summary.test_type,
  tags: summary.tags,
  model_code: summary.model_code,
  ota_version: summary.ota_version,
  verdict: summary.verdict,
  baseline_id: "",
  patch_reference: "2026-11-19",
  patch_valid_days: 90,
  checks: [
    {
      level: "pass" as const,
      code: "patch_valid",
      params: { expiry: "2027-01-31", lock_date: "2027-02-28" },
    },
  ],
  fields: {
    model: "Demo Phone A1",
    build: "DEMO-R14-001",
    gms: "15_r1",
    soc_vendor: "Unisoc",
    soc_model: "UMS9230",
  },
  drm_facts: ["securityLevel=L1"],
  drm_sections: [],
  packages: ["com.a", "com.b"],
  features: ["android.hardware.drm"],
};

const reviewPlan = {
  record_id: summary.id,
  baseline_id: "",
  fingerprint: "fingerprint",
  rule_version: "review-rule-v1",
  stale: false,
  ready: true,
  reviewer: "Demo reviewer",
  updated_at: "2026-11-19T10:05:00+08:00",
  vendor_boot_required: false,
  vendor_boot_backup_recommended: false,
  artifacts: {
    vendor_boot_debug: { path: "", sha256: "", note: "", checked: false },
  },
  items: [
    {
      id: "manual:review_attest",
      group: "manual",
      level: "info",
      code: "review_attest",
      params: {},
      values: {},
      required: true,
      can_waive: false,
      state: "confirmed",
      note: "",
    },
  ],
  counts: {
    total: 1,
    required: 1,
    confirmed: 1,
    waived: 0,
    pending: 0,
    stale: 0,
  },
};

afterEach(cleanup);

beforeEach(async () => {
  await setLanguage("zh-CN");
  vi.clearAllMocks();
  releaseDirectory.mockResolvedValue(null);
  validateReleaseSource.mockResolvedValue(undefined);
  setReleaseDirectory.mockImplementation(async (path: string | null) => path);
  selfTestEnv.mockResolvedValue({
    adb_found: true,
    adb_path: "/usr/bin/adb",
    adb_version: "1.0.41",
    devices: [
      {
        serial: "ABC123",
        state: "device",
        model: "Demo Phone A1",
        product: "demo_a1",
        device: "demo-phone-a1",
      },
    ],
    error: null,
  });
  selfTestList.mockResolvedValue([summary]);
  selfTestGet.mockResolvedValue(detail);
  selfTestReviewPlan.mockResolvedValue(reviewPlan);
  selfTestReviewSave.mockResolvedValue(detail);
  selfTestRecheck.mockResolvedValue(detail);
  selfTestPreviewRecheck.mockResolvedValue(detail.checks);
  selfTestPreviewRecheckOutdated.mockResolvedValue({
    items: [],
    skipped_frozen: 0,
    current_rules_version: 2,
  });
  selfTestRecheckOutdated.mockResolvedValue({
    updated_ids: [],
    skipped_frozen: 0,
    current_rules_version: 2,
  });
  selfTestSetBaselineLock.mockResolvedValue({
    ...detail,
    locked_baseline: true,
  });
  selfTestSetComplianceBaseline.mockResolvedValue(detail);
  selfTestDiff.mockResolvedValue({
    left_id: "other",
    right_id: summary.id,
    field_changes: [],
    drm_facts_added: [],
    drm_facts_removed: [],
    packages_added: [],
    packages_removed: [],
    features_added: [],
    features_removed: [],
  });
});

function renderPage(props?: ComponentProps<typeof SelfTestPage>) {
  return render(
    <ContextMenuProvider>
      <SelfTestPage {...props} />
    </ContextMenuProvider>,
  );
}

describe("SelfTestPage", () => {
  it("removes refreshed and reviewed records from the pending count and displays MADA dates", async () => {
    selfTestList.mockResolvedValue([
      { ...summary, rules_version: 1, rules_frozen: false },
      {
        ...summary,
        id: "reviewed",
        name: "Reviewed",
        rules_version: 1,
        rules_frozen: true,
      },
      {
        ...summary,
        id: "other",
        name: "Other",
        rules_version: 1,
        rules_frozen: false,
      },
    ]);
    selfTestGet.mockResolvedValue({
      ...detail,
      rules_version: 2,
      fields: { ...detail.fields, patch: "2026-11-05" },
    });
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    expect(await screen.findByText("1 条待检记录使用旧版规则")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "记录信息" }));
    expect(screen.queryByLabelText("有效天数")).toBeNull();
    const expiry = screen.getByLabelText("补丁截止日") as HTMLInputElement;
    const lock = screen.getByLabelText("锁 MADA 日") as HTMLInputElement;
    expect([expiry.value, lock.value]).toEqual(["2027-01-31", "2027-02-28"]);
    expect(expiry.readOnly && lock.readOnly).toBe(true);
  });

  it("hides configured record tags and exports enabled XLSX fields in their chosen order", async () => {
    selfTestExportFile.mockResolvedValue(null);
    renderPage({
      recordTags: { ...DEFAULT_RECORD_TAGS, tags: false },
      xlsx: {
        ...DEFAULT_XLSX,
        sheetNames: ["构建信息", "", "", ""],
        fields: [
          { key: "gms", enabled: true },
          { key: "model", enabled: false },
          { key: "build", enabled: true },
        ],
      },
    });
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    expect(screen.queryByText("internal")).toBeNull();
    await user.click(screen.getByRole("button", { name: "导出 Excel" }));
    expect(selfTestExportFile).toHaveBeenCalledWith(
      summary.id,
      "xlsx",
      "zh-CN",
      "bom",
      {
        filename: "",
        sheetNames: ["构建信息", "", "", ""],
        fields: ["gms", "build"],
        drmColumns: ["section", "content"],
      },
    );
    selfTestExportFile.mockClear();
    await user.keyboard("{Control>}e{/Control}");
    expect(selfTestExportFile).toHaveBeenCalledWith(
      summary.id,
      "xlsx",
      "zh-CN",
      "bom",
      {
        filename: "",
        sheetNames: ["构建信息", "", "", ""],
        fields: ["gms", "build"],
        drmColumns: ["section", "content"],
      },
    );
    screen.getByRole("button", { name: "更多导出格式" }).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menuitem", { name: "导出 Markdown (.md)" });
  });

  it("loads the environment and the newest record", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", {
        name: "DEMO_IR_V14_20261119",
      }),
    ).toBeTruthy();
    expect(screen.getByText("IR · OTA2 · 2026-11-01")).toBeTruthy();
    expect(selfTestEnv).toHaveBeenCalled();
    expect(selfTestGet).toHaveBeenCalledWith(summary.id);
  });

  it("selects a target in an offline release and opens saved deliverables without ADB", async () => {
    const saved = {
      ...detail,
      id: "offline-rec",
      baseline_id: summary.id,
      name: "Release A",
      serial: "offline:demo",
      preflight: {
        source_path: "D:/release",
        source_kind: "directory",
        platform_hint: "unisoc",
        metadata_ready: true,
        deliverables: [
          {
            role: "target_files",
            file_name: "b-target_files.zip",
            status: "ok",
            size_bytes: 2048,
            detail: "",
          },
          {
            role: "symbols",
            file_name: "",
            status: "missing",
            size_bytes: 0,
            detail: "missing",
          },
        ],
        checks: [
          {
            level: "error",
            code: "preflight_deliverable_missing",
            params: { role: "symbols" },
          },
        ],
      },
    };
    selfTestEnv.mockResolvedValue({ adb_found: false, devices: [] });
    selfTestPreflight
      .mockRejectedValueOnce({
        code: "multiple_target_files",
        message: JSON.stringify(["a-target_files.zip", "b-target_files.zip"]),
      })
      .mockResolvedValueOnce(saved);
    selfTestGet.mockImplementation(async (id: string) =>
      id === saved.id ? saved : detail,
    );
    selfTestList
      .mockResolvedValueOnce([summary])
      .mockResolvedValue([
        { ...summary, id: saved.id, name: saved.name, is_preflight: true },
        summary,
      ]);
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    await user.click(screen.getByRole("button", { name: "新建采集" }));
    await user.click(await screen.findByRole("button", { name: "离线预检" }));
    fireEvent.change(
      screen.getByLabelText("本次检查的发布目录或 target_files ZIP"),
      {
        target: { value: "D:/release" },
      },
    );
    await user.click(screen.getByRole("button", { name: "开始预检" }));
    const target = await screen.findByRole("radio", {
      name: "b-target_files.zip",
    });
    expect(
      screen
        .getByRole("button", { name: "请先选择目标包" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await user.click(target);
    await user.click(screen.getByRole("button", { name: "开始预检" }));
    expect(selfTestPreflight).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "D:/release",
        testType: "SMR",
        targetFile: "b-target_files.zip",
      }),
    );
    const panel = await screen.findByRole("tabpanel", { name: /交付物/ });
    expect(within(panel).getByText("缺少符号包")).toBeTruthy();
    expect(within(panel).getByText("1 项错误")).toBeTruthy();
    expect(within(panel).getByText("文件可读 1 / 2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "D:/release" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /DRM/ })).toBeNull();
    releaseDirectory.mockResolvedValue("D:/pinned");
    await user.click(within(panel).getByRole("button", { name: "再次预检" }));
    const path = (await screen.findByLabelText(
      "本次检查的发布目录或 target_files ZIP",
    )) as HTMLInputElement;
    expect(path.value).toBe("D:/release");
    const baseline = screen.getByRole("button", { name: "对比基线" });
    expect(baseline.textContent).toContain("不使用基线");
    await user.click(baseline);
    expect(screen.queryByRole("option", { name: summary.name })).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByText("沿用原记录")).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(selfTestPreflight).toHaveBeenCalledTimes(2);
    expect(screen.getByText("沿用上次目标包 b-target_files.zip")).toBeTruthy();
    fireEvent.change(path, {
      target: { value: '"D:/release/test-target_files.ZIP"' },
    });
    expect(screen.getByText(/仅校验所选 ZIP/)).toBeTruthy();
    expect(screen.queryByText(/沿用上次目标包/)).toBeNull();
    expect(screen.queryByText(/检查目录根层/)).toBeNull();
    selfTestPreflight.mockRejectedValueOnce({ code: "read_dir_failed" });
    await user.click(screen.getByRole("button", { name: "开始预检" }));
    expect(selfTestPreflight).toHaveBeenLastCalledWith(
      expect.objectContaining({
        modelCode: "",
        otaVersion: "",
        baselineId: undefined,
        targetFile: undefined,
      }),
    );
    await user.click(screen.getByRole("button", { name: "取消" }));
    await user.click(within(panel).getByRole("button", { name: "再次预检" }));
    await user.click(
      await screen.findByRole("button", { name: "实机 ADB 采集" }),
    );
    const dialog = within(screen.getByRole("dialog"));
    expect((dialog.getByLabelText("项目机型") as HTMLInputElement).value).toBe(
      "",
    );
    expect((dialog.getByLabelText("OTA 版本") as HTMLInputElement).value).toBe(
      "",
    );
    expect((dialog.getByLabelText("送测类型") as HTMLSelectElement).value).toBe(
      "SMR",
    );
  });

  it("loads a local default without scanning, supports changing it and keeps ZIPs temporary", async () => {
    const folder = "\\\\server.example.invalid\\share\\Demo";
    releaseDirectory.mockResolvedValue(folder);
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "发布预检" }));
    const input = (await screen.findByDisplayValue(folder)) as HTMLInputElement;
    expect(selfTestPreflight).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "清空路径" }));
    expect(input.value).toBe("");
    expect(setReleaseDirectory).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "D:/demo.zip" } });
    expect(screen.queryByRole("button", { name: "记住此目录" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "本次改用 Demo" }));
    expect(input.value).toBe(folder);
    fireEvent.change(input, { target: { value: "D:/other/Demo" } });
    expect(
      screen.getByRole("button", { name: "本次改用已存目录" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "以后填入当前目录" }),
    ).toBeTruthy();
    fireEvent.change(input, { target: { value: "D:/releases" } });
    expect(
      screen.getByText("下次新建预检时，本机会自动填入 Demo。"),
    ).toBeTruthy();
    expect(screen.getByText(/自动填入 Demo/).textContent).not.toContain(
      "server.example.invalid",
    );
    await user.click(screen.getByRole("button", { name: "以后填入 releases" }));
    expect(setReleaseDirectory).toHaveBeenLastCalledWith("D:/releases");
    await user.click(
      await screen.findByRole("button", { name: "停止自动填入" }),
    );
    expect(setReleaseDirectory).toHaveBeenLastCalledWith(null);
    expect(input.value).toBe("D:/releases");
    expect(selfTestPreflight).not.toHaveBeenCalled();
  });

  it("pins a first directory, discards temporary changes and forgets an unpinned path on close", async () => {
    let saved: string | null = null;
    releaseDirectory.mockImplementation(async () => saved);
    setReleaseDirectory.mockImplementation(
      async (value: string | null) => (saved = value),
    );
    renderPage();
    const user = userEvent.setup();
    const click = async (name: string) =>
      user.click(await screen.findByRole("button", { name }));
    await click("发布预检");
    const input = await screen.findByLabelText(
      "本次检查的发布目录或 target_files ZIP",
    );
    fireEvent.change(input, { target: { value: "relative" } });
    expect(screen.queryByRole("button", { name: "记住此目录" })).toBeNull();
    fireEvent.change(input, { target: { value: "D:/first" } });
    await click("记住此目录");
    expect(
      await screen.findByText("下次新建预检时，本机会自动填入 first。"),
    ).toBeTruthy();
    fireEvent.change(input, { target: { value: "D:/second" } });
    await click("取消");
    await click("发布预检");
    expect(await screen.findByDisplayValue("D:/first")).toBeTruthy();
    await click("停止自动填入");
    await click("取消");
    await click("发布预检");
    expect(
      (
        (await screen.findByLabelText(
          "本次检查的发布目录或 target_files ZIP",
        )) as HTMLInputElement
      ).value,
    ).toBe("");
    expect(setReleaseDirectory).toHaveBeenCalledTimes(2);
    expect(selfTestPreflight).not.toHaveBeenCalled();
  });

  it("keeps the previous default available if a replacement fails", async () => {
    releaseDirectory.mockResolvedValue("D:/old");
    setReleaseDirectory.mockRejectedValueOnce({
      code: "invalid_release_directory",
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "发布预检" }));
    const input = await screen.findByDisplayValue("D:/old");
    fireEvent.change(input, { target: { value: "D:/new" } });
    await user.click(screen.getByRole("button", { name: "以后填入 new" }));
    expect(await screen.findByText(/请填写绝对目录路径/)).toBeTruthy();
    expect(screen.getByDisplayValue("D:/new")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "本次改用 old" }));
    expect(screen.getByDisplayValue("D:/old")).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the typed path when the device preference is read late", async () => {
    let finish!: (value: string) => void;
    releaseDirectory.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "发布预检" }));
    const input = (await screen.findByLabelText(
      "本次检查的发布目录或 target_files ZIP",
    )) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "D:/manual" } });
    await act(async () => finish("D:/pinned"));
    expect(input.value).toBe("D:/manual");
    expect(
      screen.getByRole("button", { name: "本次改用 pinned" }),
    ).toBeTruthy();
  });

  it("accepts drops only in release mode, leaves optional fields collapsed and runs on Enter", async () => {
    selfTestPreflight.mockRejectedValueOnce({ code: "read_dir_failed" });
    renderPage();
    const user = userEvent.setup();
    const drop = (...paths: string[]) =>
      offerPreflightDrop({
        type: "drop",
        paths,
        position: new PhysicalPosition(4, 6),
      });
    expect(drop("D:/other")).toBe(false);
    await user.click(await screen.findByRole("button", { name: "发布预检" }));
    const path = (await screen.findByLabelText(
      "本次检查的发布目录或 target_files ZIP",
    )) as HTMLInputElement;
    const details = screen.getByRole("button", { name: /记录信息（选填）/ });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    await user.click(details);
    expect(screen.getByRole("textbox", { name: "记录名称" })).toBeTruthy();
    act(() => {
      expect(drop("D:/a", "D:/b")).toBe(true);
    });
    expect(path.value).toBe("");
    expect(screen.getByRole("alert").textContent).toContain("一次只能");
    validateReleaseSource.mockRejectedValueOnce({
      code: "invalid_release_source",
    });
    await act(async () => {
      expect(drop("D:/notes.txt")).toBe(true);
    });
    expect(path.value).toBe("");
    expect(screen.getByRole("alert").textContent).toContain("target_files ZIP");
    await act(async () => {
      expect(drop("D:/demo")).toBe(true);
    });
    expect(path.value).toBe("D:/demo");
    expect(selfTestPreflight).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "清空路径" }));
    expect(path.value).toBe("");
    expect(document.activeElement).toBe(path);
    await user.paste("D:/release");
    await user.keyboard("{Enter}");
    expect(selfTestPreflight).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/无法读取发布目录/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "实机 ADB 采集" }));
    expect(drop("D:/other")).toBe(false);
  });
  it("rescans the directory after the selected ZIP disappears", async () => {
    selfTestPreflight
      .mockRejectedValueOnce({
        code: "multiple_target_files",
        message: JSON.stringify(["first.zip", "next.zip"]),
      })
      .mockRejectedValueOnce({ code: "invalid_target_file" })
      .mockRejectedValueOnce({ code: "read_dir_failed" });
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "新建采集" }));
    await user.click(await screen.findByRole("button", { name: "离线预检" }));
    fireEvent.change(
      screen.getByLabelText("本次检查的发布目录或 target_files ZIP"),
      {
        target: { value: "D:/release" },
      },
    );
    const run = () => screen.getByRole("button", { name: "开始预检" });
    await user.click(run());
    await user.click(await screen.findByRole("radio", { name: "next.zip" }));
    await user.click(run());
    expect(await screen.findByText(/所选 ZIP 已不存在/)).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    await user.click(run());
    expect(selfTestPreflight).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: "D:/release", targetFile: undefined }),
    );
    expect(await screen.findByText(/无法读取发布目录/)).toBeTruthy();
  });

  it("enables collection only for a ready device", async () => {
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "新建采集" }));
    const run = await screen.findByRole("button", { name: "采集并记录" });
    await waitFor(() =>
      expect((run as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it("shows and focuses the saved record after collecting from the dialog", async () => {
    const saved = {
      ...detail,
      id: "20261120-100000-000",
      name: "DEMO_IR_V15_20261120",
    };
    selfTestRun.mockResolvedValue(saved);
    selfTestGet.mockImplementation(async (id: string) =>
      id === saved.id ? saved : detail,
    );
    selfTestList
      .mockResolvedValueOnce([summary])
      .mockResolvedValue([
        { ...summary, id: saved.id, name: saved.name },
        summary,
      ]);
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    await user.click(screen.getByRole("button", { name: "新建采集" }));
    await user.click(screen.getByRole("button", { name: "采集并记录" }));
    const heading = await screen.findByRole("heading", { name: saved.name });
    expect(screen.getByText("采集已保存")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("shows the empty state when no record exists", async () => {
    selfTestList.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText(/暂无记录/)).toBeTruthy();
    expect(screen.getByText("从左侧选择一条记录查看详情。")).toBeTruthy();
  });

  it("warns before switching records with unsaved edits", async () => {
    const second = {
      ...summary,
      id: "20261118-090000-000",
      name: "DEMO_IR_V13_20261118",
      build: "V13_20261118",
    };
    selfTestList.mockResolvedValue([summary, second]);
    selfTestGet.mockImplementation((id: string) =>
      Promise.resolve(
        id === summary.id ? detail : { ...detail, id, name: second.name },
      ),
    );

    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "DEMO_IR_V14_20261119" });

    await user.click(screen.getByRole("button", { name: "记录信息" }));
    const note = screen.getAllByLabelText("备注").at(-1);
    expect(note).toBeTruthy();
    await user.type(note as HTMLElement, " 改一下");

    await user.click(
      screen.getByRole("button", { name: /DEMO_IR_V13_20261118/ }),
    );
    expect(
      await screen.findByRole("heading", { name: "有未保存的修改" }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(
      await screen.findByRole("heading", { name: "DEMO_IR_V13_20261118" }),
    ).toBeTruthy();
  });

  it("focuses the record search with Ctrl+K", async () => {
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "DEMO_IR_V14_20261119" });

    await user.keyboard("{Control>}k{/Control}");
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: /搜索机型/ }),
    );
  });

  it("groups records by day", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "DEMO_IR_V14_20261119" });
    expect(screen.getByText("今天")).toBeTruthy();
  });

  it("refreshes adb devices when the window regains focus", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "DEMO_IR_V14_20261119" });
    const before = selfTestEnv.mock.calls.length;
    fireEvent.focus(window);
    await waitFor(() =>
      expect(selfTestEnv.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("shows the collected SoC vendor and model", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "DEMO_IR_V14_20261119" });
    expect(screen.getAllByText("Unisoc · UMS9230").length).toBeGreaterThan(0);
    expect(screen.getByText("SoC 厂商")).toBeTruthy();
    expect(screen.getAllByText("UMS9230").length).toBeGreaterThan(0);
  });

  it("shows all check levels and saves the review without a reviewer name", async () => {
    selfTestReviewPlan.mockResolvedValue({
      ...reviewPlan,
      ready: false,
      counts: { ...reviewPlan.counts, confirmed: 0, required: 4, pending: 4 },
      items: [
        { ...reviewPlan.items[0], state: "pending" },
        {
          ...reviewPlan.items[0],
          id: "blocking",
          state: "pending",
          group: "blocking",
          level: "error",
          code: "patch_format",
        },
        {
          ...reviewPlan.items[0],
          id: "warning",
          state: "pending",
          group: "warning",
          level: "warn",
          code: "patch_mr_exception",
          params: { patch: "2026-11-01" },
        },
        {
          ...reviewPlan.items[0],
          id: "passing",
          state: "pending",
          group: "passing",
          ...detail.checks[0],
        },
      ],
    });
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "DEMO_IR_V14_20261119" });
    await user.click(screen.getByRole("button", { name: /SPM 核对/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByLabelText("核对人")).toBeNull();
    expect(
      await within(dialog).findByText(
        "安全补丁在 MADA 有效期内（至 2027-01-31，锁 MADA 日 2027-02-28）",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByText("阻断")).toBeTruthy();
    expect(within(dialog).getByText("警告")).toBeTruthy();
    expect(within(dialog).getByText("通过")).toBeTruthy();
    for (const confirm of within(dialog).getAllByRole("button", {
      name: "确认",
    })) {
      await user.click(confirm);
    }
    await user.click(within(dialog).getByRole("button", { name: "保存核对" }));
    expect(
      await screen.findByRole("heading", { name: "确认完成 SPM 核对" }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("heading", { name: "确认完成 SPM 核对" }),
    ).toBeTruthy();
    await user.click(
      screen.getByText("我已逐项手动核对以上内容，并确认结果真实有效。"),
    );
    await user.click(screen.getByRole("button", { name: "确认并保存核对" }));
    await waitFor(() => expect(selfTestReviewSave).toHaveBeenCalled());
    const [input] = selfTestReviewSave.mock.calls[0];
    expect(input).not.toHaveProperty("reviewer");
    expect(input.decisions.passing.state).toBe("confirmed");
  });

  it("asks for confirmation before deleting", async () => {
    selfTestDelete.mockResolvedValue(undefined);
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", {
      name: "DEMO_IR_V14_20261119",
    });
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: /删除记录/ }));
    expect(
      await screen.findByRole("heading", { name: "删除记录" }),
    ).toBeTruthy();
    expect(selfTestDelete).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /删除记录/ }));
    await waitFor(() =>
      expect(selfTestDelete).toHaveBeenCalledWith(summary.id),
    );
  });

  it.each(["IR", "MR", "LR"])(
    "shows the Unisoc %s backup reminder in the dock and opens review",
    async (testType) => {
      selfTestGet.mockResolvedValue({ ...detail, test_type: testType });
      selfTestReviewPlan.mockResolvedValue({
        ...reviewPlan,
        vendor_boot_required: testType !== "LR",
        vendor_boot_backup_recommended: testType === "LR",
        items: [
          ...reviewPlan.items,
          {
            ...reviewPlan.items[0],
            id: "artifact:vendor_boot_debug",
            group: "artifact",
            level: "warn",
            code: "vendor_boot_debug",
            required: testType !== "LR",
            state: "pending",
          },
        ],
      });
      renderPage();
      const user = userEvent.setup();
      await screen.findByRole("heading", { name: summary.name });
      const panel = screen.getByRole("region", { name: "校验结果" });
      const action = await within(panel).findByRole("button", {
        name: "登记备份",
      });
      const reminder =
        testType === "LR"
          ? "Unisoc LR 建议备份 vendor_boot_debug，并登记备份路径。"
          : `Unisoc ${testType} 送测前，请备份 vendor_boot_debug、登记路径并完成 SPM 核对。`;
      expect(within(panel).getByText(reminder)).toBeTruthy();
      expect(
        within(panel).getByRole("button", { name: "警告 1" }),
      ).toBeTruthy();
      await user.click(action);
      const dialog = await screen.findByRole("dialog", { name: /SPM 核对/ });
      expect(await within(dialog).findByLabelText("路径")).toBeTruthy();
      expect(within(dialog).getByText(reminder)).toBeTruthy();
    },
  );

  it("clears the backup warning once the registered artifact is confirmed", async () => {
    const savedPlan = {
      ...reviewPlan,
      vendor_boot_required: true,
      artifacts: {
        vendor_boot_debug: {
          ...reviewPlan.artifacts.vendor_boot_debug,
          path: "/backup/vendor_boot-debug.img",
        },
      },
      items: [
        ...reviewPlan.items,
        {
          ...reviewPlan.items[0],
          id: "artifact:vendor_boot_debug",
          code: "vendor_boot_debug",
          state: "pending",
        },
      ],
    };
    selfTestReviewPlan.mockResolvedValue(savedPlan);
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    const panel = screen.getByRole("region", { name: "校验结果" });
    expect(
      await within(panel).findByRole("button", { name: "核对备份" }),
    ).toBeTruthy();
    selfTestReviewPlan.mockResolvedValue({
      ...savedPlan,
      items: savedPlan.items.map((item) => ({ ...item, state: "confirmed" })),
    });
    await user.click(screen.getByRole("button", { name: "刷新记录" }));
    await waitFor(() => {
      expect(
        within(panel).getByRole("button", { name: "警告 0" }),
      ).toBeTruthy();
    });
  });

  it("opens passing checks on demand and keeps them visible across detail tabs", async () => {
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    const panel = screen.getByRole("region", { name: "校验结果" });
    const pass = await within(panel).findByRole("button", { name: "通过 1" });
    const check =
      "安全补丁在 MADA 有效期内（至 2027-01-31，锁 MADA 日 2027-02-28）";
    expect(within(panel).queryByText(check)).toBeNull();
    await user.click(pass);
    expect(within(panel).getByText(check)).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "DRM 信息" }));
    expect(within(panel).getByText(check)).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "重新校验" }),
    ).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "定位字段" }));
    expect(screen.getByRole("tab", { selected: true }).id).toBe(
      "selftest-tab-gms",
    );
    expect(document.activeElement?.getAttribute("data-field")).toBe("patch");
  });

  it("shows issues automatically and reopens the issue list from the record header", async () => {
    selfTestGet.mockResolvedValue({
      ...detail,
      checks: [
        ...detail.checks,
        {
          level: "warn",
          code: "patch_mr_exception",
          params: { patch: "2026-11-01" },
        },
        { level: "error", code: "baseos_required", params: {} },
      ],
    });
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    const panel = screen.getByRole("region", { name: "校验结果" });
    const collapse = await within(panel).findByRole("button", {
      name: "收起校验结果",
    });
    expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
    const warning = within(panel).getByRole("button", { name: "警告 1" });
    await user.click(warning);
    expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
    expect(warning.getAttribute("aria-pressed")).toBe("true");
    await user.click(collapse);
    expect(within(panel).queryByRole("list")).toBeNull();
    expect(within(panel).getByRole("button", { name: "阻断 1" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "查看问题" }));
    expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
  });

  it("moves between detail tabs with the arrow keys", async () => {
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "DEMO_IR_V14_20261119" });
    screen.getByRole("tab", { selected: true }).focus();
    await user.keyboard("{ArrowRight}");
    expect(
      screen
        .getByRole("tab", { name: "DRM 信息" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("labels the capture fields with visible text", async () => {
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "DEMO_IR_V14_20261119" });
    await user.click(screen.getByRole("button", { name: "新建采集" }));
    const dialog = screen.getByRole("dialog", { name: "新建采集" });
    expect(within(dialog).getByText(/adb 就绪/)).toBeTruthy();
    expect(within(dialog).getByLabelText("ADB 路径")).toBeTruthy();
    expect(within(dialog).getByLabelText("设备")).toBeTruthy();
    expect(within(dialog).getByLabelText("备注")).toBeTruthy();
  });

  it("offers a clear action when filters match nothing", async () => {
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "DEMO_IR_V14_20261119" });
    await user.type(
      screen.getByRole("textbox", { name: /搜索机型/ }),
      "no-such-record",
    );
    expect(await screen.findByText("没有匹配的记录")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    await waitFor(() =>
      expect(screen.queryByText("没有匹配的记录")).toBeNull(),
    );
  });

  it("supports double-click rename, discard button, and Ctrl+S save", async () => {
    renderPage();
    const user = userEvent.setup();
    const heading = await screen.findByRole("heading", {
      name: "DEMO_IR_V14_20261119",
    });
    await user.dblClick(heading);
    const nameInput = (await screen.findByLabelText(
      "记录名称",
    )) as HTMLInputElement;
    expect(nameInput.value).toBe("DEMO_IR_V14_20261119");

    await user.clear(nameInput);
    await user.type(nameInput, "RENAMED_RECORD");
    expect(nameInput.value).toBe("RENAMED_RECORD");

    await user.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(nameInput.value).toBe("DEMO_IR_V14_20261119");

    selfTestUpdateMeta.mockResolvedValueOnce({
      ...detail,
      name: "SAVED_BY_SHORTCUT",
    });
    await user.clear(nameInput);
    await user.type(nameInput, "SAVED_BY_SHORTCUT");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() =>
      expect(selfTestUpdateMeta).toHaveBeenCalledWith(
        expect.objectContaining({ name: "SAVED_BY_SHORTCUT" }),
      ),
    );
  });

  it("keeps review decisions intact when saving fails", async () => {
    selfTestReviewPlan.mockResolvedValue({
      ...reviewPlan,
      ready: false,
      counts: { ...reviewPlan.counts, confirmed: 0, required: 1, pending: 1 },
      items: [{ ...reviewPlan.items[0], state: "pending" }],
    });
    selfTestReviewSave.mockRejectedValueOnce(new Error("save failed"));
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    await user.click(screen.getByRole("button", { name: /SPM 核对/ }));
    const dialog = await screen.findByRole("dialog");
    const loadsBeforeSave = selfTestReviewPlan.mock.calls.length;
    const confirmBtn = within(dialog).getByRole("button", { name: "确认" });
    await user.click(confirmBtn);
    expect(confirmBtn.getAttribute("aria-pressed")).toBe("true");
    await user.click(within(dialog).getByRole("button", { name: "保存核对" }));
    await user.click(
      screen.getByText("我已逐项手动核对以上内容，并确认结果真实有效。"),
    );
    await user.click(screen.getByRole("button", { name: "确认并保存核对" }));
    await waitFor(() => expect(selfTestReviewSave).toHaveBeenCalled());
    expect(selfTestReviewPlan.mock.calls.length).toBe(loadsBeforeSave);
    expect(
      within(dialog)
        .getByRole("button", { name: "确认" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("suggests build-date evaluation for expired patches and switches evaluation mode", async () => {
    const expiredDetail = {
      ...detail,
      checks: [
        {
          level: "error" as const,
          code: "patch_expired",
          params: {
            patch: "2025-01-01",
            reference: "2026-11-19",
            expiry: "2025-04-01",
            days: "90",
            remaining: "-597",
          },
        },
      ],
    };
    const historicalDetail = {
      ...expiredDetail,
      evaluation_mode: "build_date",
    };
    selfTestGet
      .mockResolvedValueOnce(expiredDetail)
      .mockResolvedValue(historicalDetail);
    selfTestUpdateMeta.mockResolvedValueOnce(historicalDetail);
    selfTestList
      .mockResolvedValueOnce([summary])
      .mockResolvedValue([{ ...summary, evaluation_mode: "build_date" }]);

    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });

    const useBuildDate = await screen.findByRole("button", {
      name: /按构建日期评估|selftest\.historical\.useBuildDate/,
    });
    await user.click(useBuildDate);
    await waitFor(() =>
      expect(selfTestUpdateMeta).toHaveBeenCalledWith(
        expect.objectContaining({
          id: detail.id,
          evaluationMode: "build_date",
        }),
      ),
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", {
          name: /切换为当前发布标准|selftest\.historical\.switchCurrent/,
        }).length,
      ).toBeGreaterThan(0),
    );
  });

  it("renders locked baselines read-only and requires elevated confirm to unlock", async () => {
    const lockedSummary = { ...summary, locked_baseline: true };
    const dependentSummary = {
      ...summary,
      id: "20261120-120000-000",
      name: "DEMO_MR_V15",
      baseline_id: summary.id,
    };
    const lockedDetail = { ...detail, locked_baseline: true };
    const unlockedDetail = { ...detail, locked_baseline: false };
    selfTestList.mockResolvedValue([lockedSummary, dependentSummary]);
    selfTestGet
      .mockResolvedValueOnce(lockedDetail)
      .mockResolvedValue(unlockedDetail);
    selfTestSetBaselineLock.mockResolvedValueOnce(unlockedDetail);

    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });

    await user.click(screen.getByRole("button", { name: "记录信息" }));
    const nameInput = screen.getByLabelText("记录名称") as HTMLInputElement;
    expect(nameInput.matches(":disabled")).toBe(true);

    await user.click(
      screen.getByRole("button", {
        name: /^解锁$|selftest\.baseline\.unlock$/,
      }),
    );
    const ack = await screen.findByText(
      /我了解解锁基线|selftest\.baseline\.unlockAck/,
    );
    await user.click(ack);
    await user.click(
      screen.getByRole("button", {
        name: /确认解锁基线|selftest\.baseline\.unlockConfirm/,
      }),
    );
    await waitFor(() =>
      expect(selfTestSetBaselineLock).toHaveBeenCalledWith(summary.id, false),
    );
  });

  it("keeps compliance baseline decoupled from ad-hoc diff compare during recheck and review", async () => {
    const baseSummary = {
      ...summary,
      id: "base-001",
      name: "BASE_IR",
      build: "BASE-001",
    };
    const otherSummary = {
      ...summary,
      id: "other-002",
      name: "OTHER_BUILD",
      build: "OTHER-002",
    };
    const currentDetail = {
      ...detail,
      baseline_id: baseSummary.id,
    };
    selfTestList.mockResolvedValue([
      { ...summary, baseline_id: baseSummary.id },
      baseSummary,
      otherSummary,
    ]);
    selfTestGet.mockResolvedValue(currentDetail);
    selfTestRecheck.mockResolvedValue(currentDetail);

    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });

    await user.click(screen.getByRole("tab", { name: /对比/ }));
    await user.click(screen.getByRole("button", { name: "对比基准" }));
    const option = await screen.findByRole("option", {
      name: new RegExp(otherSummary.name),
    });
    await user.click(option);

    selfTestReviewPlan.mockClear();
    await user.click(screen.getByRole("button", { name: "重新校验" }));
    await waitFor(() =>
      expect(selfTestRecheck).toHaveBeenCalledWith(detail.id, baseSummary.id),
    );
    expect(selfTestReviewPlan).not.toHaveBeenCalledWith(
      detail.id,
      otherSummary.id,
    );
  });

  it("renders Launcher3 resolved overlay defaults in the Launcher tab", async () => {
    const detailWithOverlay = {
      ...detail,
      launcher_layout: {
        collected_at: "2026-11-19T10:00:00+08:00",
        default_launcher: "com.android.launcher3/.Launcher",
        launcher_package: "com.android.launcher3",
        display_size: "720x1600",
        display_density: "320",
        grid_columns: 4,
        grid_rows: 5,
        hotseat_count: 4,
        source: "dumpsys",
        items: [],
        notes: [],
        overlay_resources: {
          "string/default_home_screen_style": "dual",
          "string/default_pull_down_value": "notification",
          "integer/grid_folder_page_columns": "3",
          "integer/grid_folder_page_rows": "4",
          "bool/show_home_screen_style_settings": "true",
          "bool/enable_grid_option": "false",
          "array/home_screen_style_values": "single, dual",
        },
      },
    };
    selfTestGet.mockResolvedValue(detailWithOverlay);

    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });

    await user.click(screen.getByRole("tab", { name: /桌面布局/ }));
    expect(await screen.findByText("dual")).toBeTruthy();
    expect(screen.getByText("notification")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.getByText("true")).toBeTruthy();
    expect(screen.getByText("false")).toBeTruthy();
    expect(screen.getByText("single, dual")).toBeTruthy();

    selfTestOverlayLookup.mockResolvedValueOnce("search");
    const lookupInput = screen.getByPlaceholderText(
      "string/default_pull_down_value",
    );
    await user.type(lookupInput, "bool/allow_rotation");
    await user.click(
      screen.getByRole("button", {
        name: /^查询$|^Query$|selftest\.launcher\.overlay\.query/,
      }),
    );
    await waitFor(() =>
      expect(selfTestOverlayLookup).toHaveBeenCalledWith(
        "ABC123",
        "com.android.launcher3",
        "bool/allow_rotation",
      ),
    );
    expect(await screen.findByText("search")).toBeTruthy();
  });

  it("renders launcher_overlay_diffs in DiffPanel", async () => {
    const baseSummary = {
      ...summary,
      id: "base-overlay",
      collected_at: summary.collected_at.replace("T10:", "T09:"),
      name: "BASE_OVERLAY",
      build: "BASE-OVL-001",
    };
    selfTestList.mockResolvedValue([summary, baseSummary]);
    selfTestDiff.mockResolvedValue({
      left_id: baseSummary.id,
      right_id: summary.id,
      field_changes: [],
      key_fields: [],
      launcher_overlay_diffs: [
        {
          key: "string/default_home_screen_style",
          left: "single",
          right: "dual",
        },
      ],
      drm_facts_added: [],
      drm_facts_removed: [],
      packages_added: [],
      packages_removed: [],
      packages_unchanged: 0,
      packages_same: [],
      features_added: [],
      features_removed: [],
      features_unchanged: 0,
      features_same: [],
    });

    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });

    await user.click(screen.getByRole("tab", { name: /对比/ }));
    expect(
      await screen.findByText("string/default_home_screen_style"),
    ).toBeTruthy();
    expect(screen.getByText("single")).toBeTruthy();
    expect(screen.getByText("dual")).toBeTruthy();
  });

  it.each([true, false])(
    "shows the fallback path only when adb_on_path is false (%s)",
    async (onPath) => {
      selfTestEnv.mockResolvedValue({
        adb_found: true,
        adb_on_path: onPath,
        adb_path: "/sdk/platform-tools/adb",
        adb_version: "1.0.41",
        devices: [],
        error: null,
      });
      renderPage();
      const user = userEvent.setup();
      await screen.findByRole("heading", { name: summary.name });
      await user.click(screen.getByRole("button", { name: "新建采集" }));
      const dialog = within(
        await screen.findByRole("dialog", { name: "新建采集" }),
      );
      await dialog.findByText(/adb 就绪/);
      expect(!!dialog.queryByText(/PATH 中未找到 ADB/)).toBe(!onPath);
      expect(!!dialog.queryByText("/sdk/platform-tools/adb")).toBe(!onPath);
    },
  );

  it("shows AdbEnableGuide in CollectionDialog for unauthorized and empty device states", async () => {
    selfTestEnv.mockResolvedValue({
      adb_found: true,
      adb_path: "/usr/bin/adb",
      adb_version: "1.0.41",
      devices: [
        {
          serial: "UNAUTH1",
          state: "unauthorized",
          model: "Demo Phone",
          product: "demo",
          device: "demo",
        },
      ],
      error: null,
    });
    const first = renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    await user.click(screen.getByRole("button", { name: "新建采集" }));
    const dialog = await screen.findByRole("dialog", { name: "新建采集" });
    expect(within(dialog).getByRole("alert")).toBeTruthy();

    first.unmount();

    selfTestEnv.mockResolvedValue({
      adb_found: true,
      adb_path: "/usr/bin/adb",
      adb_version: "1.0.41",
      devices: [],
      error: null,
    });
    renderPage();
    await screen.findByRole("heading", { name: summary.name });
    await user.click(screen.getByRole("button", { name: "新建采集" }));
    const emptyDialog = await screen.findByRole("dialog", { name: "新建采集" });
    expect(emptyDialog.querySelector("details summary")).toBeTruthy();
  });

  it("preserves unsaved meta edits and updates patch MADA UI when changing MADA lock scope", async () => {
    const patchRec = {
      ...detail,
      rules_version: 2,
      patch_reference: "2027-01-10",
      mada_lock_scope: "" as const,
      fields: {
        ...detail.fields,
        patch: "2026-10-05",
      },
      checks: [
        {
          level: "warn" as const,
          code: "patch_mada_grace",
          params: {
            expiry: "2026-12-31",
            lock_date: "2027-01-28",
            grace_days: "28",
            grace_remaining: "18",
            mada_scope: "unknown",
          },
        },
      ],
    };
    const updatedRec = {
      ...patchRec,
      mada_lock_scope: "not_applicable" as const,
      checks: [
        {
          level: "error" as const,
          code: "patch_expired",
          params: {
            expiry: "2026-12-31",
            reference: "2027-01-10",
            remaining: "-10",
            overdue: "10",
            mada_scope: "not_applicable",
          },
        },
      ],
    };
    selfTestList.mockResolvedValue([{ ...summary, rules_version: 2 }]);
    selfTestGet.mockResolvedValue(patchRec);
    selfTestSetMadaLockScope.mockImplementation(async () => {
      selfTestGet.mockResolvedValue(updatedRec);
      return updatedRec;
    });

    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });

    expect(screen.getByText(/宽限期剩 18 天（若锁 MADA）/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "记录信息" }));
    expect(screen.getByLabelText("锁 MADA 日")).toBeTruthy();
    const noteInput = screen.getByLabelText("备注") as HTMLInputElement;
    await user.clear(noteInput);
    await user.type(noteInput, "unsaved draft");

    const scopeSelect = screen.getByLabelText("锁 MADA 范围");
    await user.selectOptions(scopeSelect, "not_applicable");

    await waitFor(() =>
      expect(selfTestSetMadaLockScope).toHaveBeenCalledWith(
        patchRec.id,
        "not_applicable",
        true,
      ),
    );
    expect((screen.getByLabelText("备注") as HTMLInputElement).value).toBe(
      "unsaved draft",
    );
    expect(screen.queryByLabelText("锁 MADA 日")).toBeNull();
    const expiredBadge = screen.getByText("已过期 10 天");
    expect(expiredBadge.textContent).not.toContain("MADA");
  });

  it("clears stale target_files reuse banner when repeat prescan finds no target_files", async () => {
    const pfRecord = {
      ...detail,
      tags: ["preflight"],
      preflight: {
        source_path: "D:/release",
        source_kind: "directory" as const,
        platform_hint: "unisoc",
        metadata_ready: true,
        deliverables: [
          {
            role: "target_files",
            status: "ok" as const,
            file_name: "removed-target_files.zip",
            size_bytes: 100,
            detail: "ok",
          },
        ],
        checks: [],
      },
    };
    selfTestList.mockResolvedValue([{ ...summary, is_preflight: true }]);
    selfTestGet.mockResolvedValue(pfRecord);
    selfTestPrescanRelease.mockResolvedValueOnce({
      source_path: "D:/release",
      source_kind: "directory",
      platform_hint: "unisoc",
      has_vendor_boot: false,
      deliverables: [
        { role: "user_package", requirement: "required", candidates: [] },
        { role: "target_files", requirement: "required", candidates: [] },
        { role: "symbols", requirement: "required", candidates: [] },
        { role: "ota_package", requirement: "required", candidates: [] },
        { role: "vmlinux", requirement: "required", candidates: [] },
        {
          role: "vendor_boot_debug",
          requirement: "required",
          candidates: [],
        },
      ],
    });

    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: summary.name });
    await user.click(screen.getByRole("tab", { name: /交付物/ }));
    const panel = await screen.findByRole("tabpanel", { name: /交付物/ });
    await user.click(within(panel).getByRole("button", { name: "再次预检" }));

    await waitFor(() =>
      expect(selfTestPrescanRelease).toHaveBeenCalledWith("D:/release"),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("沿用上次目标包 removed-target_files.zip"),
      ).toBeNull(),
    );
  });

  it("highlights and jumps to dependent records when baseline delete is blocked", async () => {
    const baseSummary = {
      ...summary,
      id: "base-rec",
      name: "BASE_RECORD",
      baseline_id: "",
      locked_baseline: false,
    };
    const depSummary = {
      ...summary,
      id: "dep-rec",
      name: "DEP_RECORD",
      baseline_id: "base-rec",
      locked_baseline: false,
    };
    const baseDetail = { ...detail, ...baseSummary };
    const depDetail = { ...detail, ...depSummary };

    selfTestList.mockResolvedValue([baseSummary, depSummary]);
    selfTestGet.mockImplementation((id: string) =>
      Promise.resolve(id === "dep-rec" ? depDetail : baseDetail),
    );

    const errorSpy = vi.fn();
    const toastApi: ToastApi = {
      show: vi.fn(),
      success: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
      error: errorSpy,
    };

    render(
      <ToastApiOverrideProvider api={toastApi}>
        <ContextMenuProvider>
          <SelfTestPage />
        </ContextMenuProvider>
      </ToastApiOverrideProvider>,
    );

    const user = userEvent.setup();
    await screen.findByRole("heading", { name: baseSummary.name });

    const sidebar = screen.getByRole("complementary");
    const baseBtn = within(sidebar).getByRole("button", {
      name: /BASE_RECORD/,
    });
    fireEvent.contextMenu(baseBtn);
    const deleteMenuItem = await screen.findByRole("menuitem", {
      name: /删除记录/,
    });
    expect(deleteMenuItem.getAttribute("data-disabled")).toBeNull();
    expect(deleteMenuItem.getAttribute("data-tone")).toBe("warning");
    expect(deleteMenuItem.textContent).toContain("被引用 1");
    await user.click(deleteMenuItem);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [title, options] = errorSpy.mock.calls[0];
    expect(title).toContain("1 条记录");
    expect(options?.description).toContain("DEP_RECORD");
    expect(options?.action?.label).toBe("定位引用记录");

    const depRow = sidebar.querySelector('[data-record-id="dep-rec"]');
    expect(depRow?.classList.contains("is-jump-highlight")).toBe(true);
    expect(depRow?.classList.contains("is-warn")).toBe(true);

    act(() => {
      options.action.onClick();
    });

    await waitFor(() => expect(selfTestGet).toHaveBeenCalledWith("dep-rec"));
    await screen.findByRole("heading", { name: depSummary.name });
    await waitFor(() => {
      const trigger = document.querySelector(".selftest-baseline-trigger");
      expect(trigger?.classList.contains("is-jump-highlight")).toBe(true);
      expect(trigger?.classList.contains("is-warn")).toBe(true);
    });
  });
});
