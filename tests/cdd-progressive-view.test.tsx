import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CddProgressiveView } from "@/components/self-test/cdd-progressive-view";

afterEach(cleanup);

function snapshot(filterQuery = "", frozenOnly = false, jumpProp?: string) {
  const summaryProps = {
    "ro.board.api_level": "33",
    "ro.crypto.state": "encrypted",
    "ro.vendor.build.fingerprint": "sample",
  };
  return (
    <CddProgressiveView
      mode="single"
      rows={Object.entries(summaryProps).map(([key, right]) => ({
        key,
        right,
        left: "",
      }))}
      summaryProps={summaryProps}
      filterQuery={filterQuery}
      frozenOnly={frozenOnly}
      jumpProp={jumpProp}
      onToggleFrozenOnly={() => {}}
      onCopy={() => {}}
    />
  );
}

describe("CDD snapshot groups", () => {
  it("restores manual expansion after search and frozen filters", () => {
    const { rerender } = render(snapshot());
    const api = () => screen.getByText("API & VINTF").closest("details")!;
    expect(api().open).toBe(true);
    fireEvent.click(screen.getByText("API & VINTF"));
    expect(api().open).toBe(false);
    rerender(snapshot("33"));
    expect(api().open).toBe(true);
    fireEvent.click(screen.getByText("API & VINTF"));
    expect(api().open).toBe(false);
    rerender(snapshot("", true));
    expect(api().open).toBe(true);
    rerender(snapshot());
    expect(api().open).toBe(false);
  });

  it("keeps the destination visible when the jump highlight expires", () => {
    const { rerender } = render(snapshot());
    const security = screen.getByText("安全与签名").closest("details")!;
    expect(security.open).toBe(false);
    rerender(snapshot("", false, "ro.crypto.state"));
    expect(security.open).toBe(true);
    rerender(snapshot());
    expect(security.open).toBe(true);
  });

  it("does not claim missing sides or consistency for a standalone fingerprint", () => {
    render(snapshot());
    expect(screen.queryByText(/单侧缺失/)).toBeNull();
    expect(screen.queryByText(/全部一致|项一致/)).toBeNull();
  });

  it("shows partition mismatches on the available baseline side", () => {
    render(
      <CddProgressiveView
        mode="readonly"
        rightMissing
        rows={[{ key: "ro.product.vendor.model", left: "Y32_PRO", right: "" }]}
        summaryProps={{
          "ro.product.model": "Y32",
          "ro.product.vendor.model": "Y32_PRO",
        }}
        onCopy={() => {}}
      />,
    );
    expect(
      screen.getByText("与 Y32 不一致").closest("td")?.textContent,
    ).toContain("Y32_PRO");
    expect(screen.getByText("1 项不一致").closest("details")?.open).toBe(true);
  });

  it("renders kernel EOL badge only for expired, expiring, or uncatalogued kernels", () => {
    const baseProps = {
      mode: "single" as const,
      rows: [
        {
          key: "cdd.kernel.release",
          left: "",
          right: "5.15.185-android14-11-g1234",
        },
      ],
      summaryProps: {
        "cdd.kernel.release": "5.15.185-android14-11-g1234",
      },
      onCopy: () => {},
    };

    const { rerender } = render(
      <CddProgressiveView
        {...baseProps}
        checks={[
          {
            level: "error",
            code: "kernel_eol_expired",
            params: { eol: "2026-06-30", days_overdue: "12" },
          },
        ]}
      />,
    );
    expect(screen.getByText("EOL 2026-06-30 · 已超期 12 天")).toBeTruthy();

    rerender(
      <CddProgressiveView
        {...baseProps}
        checks={[
          {
            level: "warn",
            code: "kernel_eol_expiring",
            params: { eol: "2027-01-31", remaining: "45" },
          },
        ]}
      />,
    );
    expect(screen.getByText("EOL 2027-01-31 · 剩 45 天")).toBeTruthy();

    rerender(
      <CddProgressiveView
        {...baseProps}
        checks={[
          {
            level: "pass",
            code: "kernel_eol_valid",
            params: { eol: "2028-07-01", remaining: "500" },
          },
        ]}
      />,
    );
    expect(screen.queryByText(/EOL/)).toBeNull();

    rerender(
      <CddProgressiveView
        {...baseProps}
        checks={[
          {
            level: "pass",
            code: "patch_ok",
            params: {},
          },
        ]}
      />,
    );
    expect(screen.getByText("未收录 EOL")).toBeTruthy();
  });
});
