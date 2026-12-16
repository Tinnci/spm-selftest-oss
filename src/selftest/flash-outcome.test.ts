import { expect, it } from "vitest";
import { classifyFlashErrorText, extractErrorCode } from "./flash-outcome";

it("preserves the unknown outcome of a preloader partition write", () => {
  expect(
    classifyFlashErrorText(
      "Vendor tool failed during preloader (0xC0050003). Write outcome unknown.",
    ).kind,
  ).toBe("write_unknown");
  expect(
    classifyFlashErrorText(
      "MediaTek PreLoader handshake failed (0xC0010001). No partitions written.",
    ).kind,
  ).toBe("handshake_failed");
  expect(classifyFlashErrorText("Failed to read preloader.img").kind).toBe(
    "failed",
  );
  expect(
    classifyFlashErrorText(
      "MTK rejected the scatter file (SCATTER_UNSUPPORTED).",
    ).kind,
  ).toBe("prewrite_blocked");
});
it("retains UNISOC error codes over process exit codes", () => {
  expect(
    extractErrorCode(
      "Download Result = Failed; Error Messag = [PS2257]Uart send error; 0xC0000409",
    ),
  ).toBe("PS2257");
  expect(extractErrorCode("[PS2264]Open port fail;")).toBe("PS2264");
});
