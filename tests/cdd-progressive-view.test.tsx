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
});
