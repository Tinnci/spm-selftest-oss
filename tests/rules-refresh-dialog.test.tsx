import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PreviewOutdatedResult, SelfTestSummary } from "@/api/self_test";
import { RulesRefreshDialog } from "@/components/self-test/rules-refresh-dialog";

function makeSummary(
  overrides: Partial<SelfTestSummary> = {},
): SelfTestSummary {
  return {
    id: "rec-1",
    name: "DEMO_XYZ202_SW_V_V15_HW_V1.0",
    serial: "SERIAL1",
    note: "",
    collected_at: "2026-12-17T06:00:00Z",
    test_type: "SMR",
    tags: [],
    model: "DEMO XYZ202",
    model_code: "XYZ202",
    build: "DEMO_XYZ202_SW_V_V15_HW_V1.0_20261217",
    ota_version: "SW_V_V15_HW_V1.0",
    android: "16",
    gms: "16_202608",
    patch: "2026-12-05",
    patch_reference: "2026-12-17",
    patch_valid_days: 90,
    verdict: "pending",
    check_status: "warn",
    check_errors: 0,
    check_warnings: 1,
    baseline_id: "",
    package_count: 100,
    feature_count: 80,
    rules_version: 0,
    ...overrides,
  };
}

describe("RulesRefreshDialog", () => {
  it("renders translated status badges, cancel label, record meta, and sorts changed items first", () => {
    const records: SelfTestSummary[] = [
      makeSummary({
        id: "unchanged-1",
        test_type: "IR",
        collected_at: "2026-12-10T06:00:00Z",
      }),
      makeSummary({
        id: "changed-1",
        test_type: "SMR",
        collected_at: "2026-12-17T06:00:00Z",
      }),
    ];
    const preview: PreviewOutdatedResult = {
      current_rules_version: 1,
      skipped_frozen: 2,
      items: [
        {
          id: "unchanged-1",
          name: "DEMO_XYZ202_SW_V_V15_HW_V1.0",
          model: "DEMO XYZ202",
          build: "DEMO_XYZ202_SW_V_V15_HW_V1.0_20261210",
          old_rules_version: 0,
          old_status: "pass",
          new_status: "pass",
          old_errors: 0,
          new_errors: 0,
          old_warnings: 0,
          new_warnings: 0,
          changed: false,
        },
        {
          id: "changed-1",
          name: "DEMO_XYZ202_SW_V_V15_HW_V1.0",
          model: "DEMO XYZ202",
          build: "DEMO_XYZ202_SW_V_V15_HW_V1.0_20261217",
          old_rules_version: 0,
          old_status: "error",
          new_status: "warn",
          old_errors: 2,
          new_errors: 0,
          old_warnings: 0,
          new_warnings: 1,
          changed: true,
        },
      ],
    };

    render(
      <RulesRefreshDialog
        open={true}
        loading={false}
        applying={false}
        preview={preview}
        records={records}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "取消" })).toBeTruthy();
    expect(screen.queryByText(/controls\.cancel/)).toBeNull();
    expect(screen.queryByText(/selftest\.checkStatus/)).toBeNull();
    expect(screen.getByText("阻断 2")).toBeTruthy();
    expect(screen.getByText("警告 1")).toBeTruthy();
    expect(screen.getByText("SMR · 2026-12-17")).toBeTruthy();
    expect(screen.getByText("IR · 2026-12-10")).toBeTruthy();

    const metaNodes = screen.getAllByText(/2026-12-/);
    expect(metaNodes[0]?.textContent).toContain("SMR · 2026-12-17");
    expect(metaNodes[1]?.textContent).toContain("IR · 2026-12-10");
  });
});
