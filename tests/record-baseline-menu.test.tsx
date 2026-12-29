import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RecordBaselineMenu,
  type RecordBaselineOption,
} from "@/components/self-test/record-baseline-menu";

afterEach(cleanup);

const SAMPLE_OPTIONS: RecordBaselineOption[] = [
  {
    id: "rec-smr-new",
    primary: "SW_V_V12_HW_V1.0",
    meta: "SMR · LAVA LZX421",
    testType: "SMR",
    sourceKind: "adb",
    sameModel: true,
    patchDate: "2026-10-05",
    buildDate: "2026-10-02",
    collectedDate: "2026-12-17",
    sortDate: "2026-12-17T10:00:00Z",
    locked: true,
    checkErrors: 0,
    checkWarnings: 0,
  },
  {
    id: "rec-smr-old",
    primary: "SW_V_V11_HW_V1.0",
    meta: "SMR · LAVA LZX421",
    testType: "SMR",
    sourceKind: "adb",
    sameModel: true,
    patchDate: "2026-11-05",
    buildDate: "2026-09-18",
    collectedDate: "2026-12-01",
    sortDate: "2026-12-01T10:00:00Z",
    locked: false,
    checkErrors: 0,
    checkWarnings: 2,
  },
  {
    id: "rec-mr-mid",
    primary: "ALPHA_MR_V10",
    meta: "MR · LAVA LZX421",
    testType: "MR",
    sourceKind: "adb",
    sameModel: true,
    patchDate: "2026-08-05",
    buildDate: "2026-11-25",
    collectedDate: "2026-11-20",
    sortDate: "2026-11-20T10:00:00Z",
    locked: false,
    checkErrors: 1,
    checkWarnings: 0,
  },
  {
    id: "rec-zip-other",
    primary: "E6751SM_A_V06_OTA1",
    meta: "SMR · 离线预检",
    testType: "SMR",
    sourceKind: "zip",
    sameModel: false,
    patchDate: "2026-12-05",
    buildDate: "2026-12-20",
    collectedDate: "2026-12-28",
    sortDate: "2026-12-28T08:00:00Z",
    locked: false,
  },
];

function renderMenu(
  overrides: Partial<Parameters<typeof RecordBaselineMenu>[0]> = {},
) {
  const onSelect = vi.fn();
  const utils = render(
    <RecordBaselineMenu
      selectedId="rec-smr-new"
      onSelect={onSelect}
      options={SAMPLE_OPTIONS}
      extraOptions={[
        { value: "__auto__", label: "自动匹配同来源", selected: false },
        { value: "__none__", label: "不使用基线", selected: false },
      ]}
      prefixLabel="对比基线"
      emptyLabel="不使用基线"
      primaryLabel="SW_V_V12_HW_V1.0"
      typeBadge="SMR"
      dateLabel="2026-10-05"
      dateKind="patch"
      ariaLabel="选择对比基线"
      {...overrides}
    />,
  );
  return { onSelect, ...utils };
}

describe("RecordBaselineMenu", () => {
  it("groups candidates into quick options, same-model, and cross-source sections with semantic date tags", async () => {
    const user = userEvent.setup();
    renderMenu();

    expect(screen.getByText("补丁 2026-10-05")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "选择对比基线" }));

    expect(screen.getByText("快捷选项")).toBeTruthy();
    expect(screen.getByText("同机型记录 (3)")).toBeTruthy();
    expect(screen.getByText("跨来源 / 其他记录 (1)")).toBeTruthy();
    expect(screen.getByText("警告 2")).toBeTruthy();
    expect(screen.getByText("阻断 1")).toBeTruthy();
    expect(screen.getByText("共 4 条匹配")).toBeTruthy();
    const listbox = screen.getByRole("listbox");
    expect(within(listbox).getAllByTitle("安全补丁日期").length).toBe(4);
    expect(within(listbox).getAllByTitle("构建日期").length).toBe(4);
    expect(within(listbox).getAllByTitle("采集时间").length).toBe(4);
  });

  it("filters by search query with highlighted matches and handles empty state", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: "选择对比基线" }));
    const search = screen.getByRole("textbox", { name: "搜索基线记录" });
    await user.type(search, "V11");

    expect(screen.getByText("共 1 条匹配")).toBeTruthy();
    const matchedOption = screen.getByRole("option", {
      name: /SW_V_V11_HW_V1\.0/,
    });
    expect(within(matchedOption).getByText("V11").tagName).toBe("MARK");

    await user.clear(search);
    await user.type(search, "NON_EXISTENT_BUILD");
    expect(screen.getByText("没有匹配的记录")).toBeTruthy();
    expect(screen.getByText("共 0 条匹配")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(screen.getByText("共 4 条匹配")).toBeTruthy();
  });

  it("filters with type, ZIP/ADB source, and locked chips", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: "选择对比基线" }));

    await user.click(screen.getByRole("button", { name: "MR" }));
    expect(screen.getByText("共 1 条匹配")).toBeTruthy();
    expect(screen.getByRole("option", { name: /ALPHA_MR_V10/ })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "ZIP" }));
    expect(screen.getByText("共 1 条匹配")).toBeTruthy();
    expect(
      screen.getByRole("option", { name: /E6751SM_A_V06_OTA1/ }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "已锁定" }));
    expect(screen.getByText("共 1 条匹配")).toBeTruthy();
    expect(
      screen.getByRole("option", { name: /SW_V_V12_HW_V1\.0/ }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "全部" }));
    expect(screen.getByText("共 4 条匹配")).toBeTruthy();
  });

  it("cycles sort order between collected, patch, build, and name", async () => {
    const user = userEvent.setup();
    renderMenu({
      options: SAMPLE_OPTIONS.filter((option) => option.sameModel),
    });

    await user.click(screen.getByRole("button", { name: "选择对比基线" }));

    const listOrder = () =>
      screen
        .getAllByRole("option")
        .slice(2)
        .map((node) => node.textContent);

    expect(listOrder()[0]).toContain("SW_V_V12_HW_V1.0");

    await user.click(screen.getByRole("button", { name: /排序方式：采集/ }));
    expect(listOrder()[0]).toContain("SW_V_V11_HW_V1.0");

    await user.click(screen.getByRole("button", { name: /排序方式：补丁/ }));
    expect(listOrder()[0]).toContain("ALPHA_MR_V10");

    await user.click(screen.getByRole("button", { name: /排序方式：构建/ }));
    expect(listOrder()[0]).toContain("ALPHA_MR_V10");
    expect(listOrder()[1]).toContain("SW_V_V11_HW_V1.0");
    expect(listOrder()[2]).toContain("SW_V_V12_HW_V1.0");
  });

  it("supports arrow key and Enter selection and skips Enter while composing", async () => {
    const user = userEvent.setup();
    const { onSelect } = renderMenu();

    await user.click(screen.getByRole("button", { name: "选择对比基线" }));
    const search = screen.getByRole("textbox", { name: "搜索基线记录" });

    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });

    expect(onSelect).toHaveBeenCalledWith("rec-smr-new", "SW_V_V12_HW_V1.0");
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
