import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_LOG_MESSAGE_BYTES,
  formatErrorMessage,
  formatErrorWithStack,
  truncateLogText,
} from "@/api/transport";
import { ErrorBoundary } from "@/components/error-boundary";

const appendAppLog = vi.fn(() => Promise.resolve());

vi.mock("@/api/shell", () => ({
  appendAppLog: (...args: unknown[]) =>
    (appendAppLog as (...inner: unknown[]) => Promise<void>)(...args),
}));

function ExplodingChild(): never {
  throw Object.assign(new Error("render exploded"), { code: "ui_boom" });
}

describe("ErrorBoundary and error formatting helpers", () => {
  it("preserves Error.code, includes bounded stack frames, and truncates by UTF-8 bytes", () => {
    const err = Object.assign(new Error("disk full"), { code: "io_failed" });
    err.stack = [
      "Error: disk full",
      "    at writeFile (file:///a.ts:10:2)",
      "    at save (file:///b.ts:20:3)",
      "    at handler (file:///c.ts:30:4)",
      "    at extra (file:///d.ts:40:5)",
    ].join("\n");

    expect(formatErrorMessage(err)).toBe("io_failed: disk full");
    const withStack = formatErrorWithStack(err, 2);
    expect(withStack).toContain("io_failed: disk full");
    expect(withStack).toContain("at writeFile");
    expect(withStack).toContain("at save");
    expect(withStack).not.toContain("at handler");

    const wide = "中".repeat(2000);
    const truncated = truncateLogText(wide, MAX_LOG_MESSAGE_BYTES);
    expect(truncated.endsWith("…")).toBe(true);
    expect(new TextEncoder().encode(truncated).byteLength).toBeLessThanOrEqual(
      MAX_LOG_MESSAGE_BYTES,
    );
  });

  it("renders a reload fallback and logs react crashes via appendAppLog", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    appendAppLog.mockClear();

    render(
      <ErrorBoundary>
        <ExplodingChild />
      </ErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText(/ui_boom: render exploded/)).toBeTruthy();
    expect(screen.getByRole("button")).toBeTruthy();
    expect(appendAppLog).toHaveBeenCalledWith(
      "ERROR",
      "react",
      expect.stringContaining("ui_boom: render exploded"),
    );

    consoleError.mockRestore();
  });
});
