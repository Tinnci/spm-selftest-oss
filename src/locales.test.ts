import { describe, expect, it } from "vitest";
import en from "./locales/en.json";
import zh from "./locales/zh-CN.json";
import { setLanguage } from "./i18n";
import { parseFirmwareDownloadError } from "./api/flash";
import { formatErrorMessage } from "./api/transport";
import {
  compactPath,
  formatDownloadPhase,
  localizeFlashText,
} from "./selftest/flash-i18n";

describe("translation catalogs", () => {
  it("define the same keys", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  });

  it("do not leave copy empty", () => {
    for (const [key, value] of Object.entries(en)) {
      expect(value.trim(), key).not.toBe("");
    }
    for (const [key, value] of Object.entries(zh)) {
      expect(value.trim(), key).not.toBe("");
    }
  });

  it("localizes backend flash guidance, hints, and parameterized instructions in zh-CN", async () => {
    await setLanguage("zh-CN");
    expect(
      localizeFlashText(
        "Inspect a firmware path first to see the required download mode and recommended target.",
      ),
    ).toBe("请先解析固件路径，以查看所需的下载模式和推荐目标设备。");
    expect(
      localizeFlashText(
        "Companion Setting/ or App/ folder is missing next to CmdDloader.exe.",
      ),
    ).toBe("CmdDloader.exe 同级目录缺少配套的 Setting/ 或 App/ 文件夹。");
    expect(localizeFlashText("Ready to flash directly on COM5.")).toBe(
      "就绪：将直接在 COM5 上刷写。",
    );
    expect(localizeFlashText("Device SoC is MediaTek, expected Unisoc")).toBe(
      "设备 SoC 为 MediaTek，需要 Unisoc",
    );
    await setLanguage("en");
  });

  it("middle-truncates long paths while preserving prefix and trailing segments", () => {
    expect(compactPath("C:\\tools\\adb.exe", 56)).toBe("C:\\tools\\adb.exe");

    const mtkTool =
      "C:\\Users\\engineer\\Downloads\\android-tools\\vendor\\mediatek\\SP_Flash_Tool_V5\\flash_tool.exe";
    const mtkCompacted = compactPath(mtkTool, 56);
    expect(mtkCompacted.length).toBeLessThanOrEqual(56);
    expect(mtkCompacted.startsWith("C:\\…\\")).toBe(true);
    expect(mtkCompacted.endsWith("SP_Flash_Tool_V5\\flash_tool.exe")).toBe(
      true,
    );

    const uncRom =
      "\\\\nas01\\builds\\team\\android\\2026\\q4\\images\\target-rom.zip";
    const uncCompacted = compactPath(uncRom, 48);
    expect(uncCompacted.length).toBeLessThanOrEqual(48);
    expect(uncCompacted.startsWith("\\\\nas01\\builds\\…\\")).toBe(true);
    expect(uncCompacted.endsWith("target-rom.zip")).toBe(true);

    const longSingleName =
      "very_long_firmware_package_filename_without_any_separators_v12345.zip";
    const singleCompacted = compactPath(longSingleName, 32);
    expect(singleCompacted.length).toBe(32);
    expect(singleCompacted).toContain("…");
    expect(singleCompacted.endsWith(".zip")).toBe(true);
  });

  it("parses and localizes staged Win32 download errors", async () => {
    const openDenied = "[open / Win32 5] [WinError 5] Access is denied.";
    expect(parseFirmwareDownloadError(openDenied)).toEqual({
      stage: "open",
      win32Code: 5,
      message: "[WinError 5] Access is denied.",
    });

    const readNetErr =
      "[read / Win32 64] [WinError 64] The specified network name is no longer available.";
    expect(parseFirmwareDownloadError(readNetErr)).toEqual({
      stage: "read",
      win32Code: 64,
      message:
        "[WinError 64] The specified network name is no longer available.",
    });

    const writeNoCode = "[write] Incomplete write to the local firmware file.";
    expect(parseFirmwareDownloadError(writeNoCode)).toEqual({
      stage: "write",
      win32Code: undefined,
      message: "Incomplete write to the local firmware file.",
    });

    const allocateFull =
      "[allocate / Win32 112] There is not enough space on the disk.";
    expect(parseFirmwareDownloadError(allocateFull)).toEqual({
      stage: "allocate",
      win32Code: 112,
      message: "There is not enough space on the disk.",
    });

    const allocateDenied = "[allocate / Win32 5] Access is denied.";
    expect(parseFirmwareDownloadError(allocateDenied)).toEqual({
      stage: "allocate",
      win32Code: 5,
      message: "Access is denied.",
    });

    await setLanguage("en");
    expect(localizeFlashText(openDenied)).toContain("Win32 error 5");
    expect(localizeFlashText(openDenied)).toContain("Windows denied access");
    expect(localizeFlashText(readNetErr)).toContain(
      "reading source stream (Win32 error 64)",
    );
    expect(localizeFlashText(writeNoCode)).toContain("writing local file:");
    expect(localizeFlashText(allocateFull)).toContain("Win32 error 112");
    expect(localizeFlashText(allocateDenied)).toContain("Win32 error 5");

    await setLanguage("zh-CN");
    expect(localizeFlashText(openDenied)).toContain("Win32 错误 5");
    expect(localizeFlashText(openDenied)).toContain("Windows 拒绝读取此文件");
    expect(localizeFlashText(readNetErr)).toContain(
      "读取源数据流阶段失败（Win32 错误 64）",
    );
    expect(localizeFlashText(writeNoCode)).toContain(
      "写入本机临时文件阶段失败",
    );
    await setLanguage("en");
  });

  it("formats explicit firmware download and inspection phases", async () => {
    await setLanguage("en");
    expect(
      formatDownloadPhase({ bytes: 0, total: 0, phase: "checking_source" }),
    ).toBe("Checking remote source…");
    expect(
      formatDownloadPhase({ bytes: 0, total: 1024, phase: "allocating" }),
    ).toBe("Creating temp file…");
    expect(
      formatDownloadPhase({ bytes: 50, total: 100, phase: "downloading" }),
    ).toBe("Downloading firmware 50%");
    expect(
      formatDownloadPhase({ bytes: 100, total: 100, phase: "verifying" }),
    ).toBe("Verifying the local copy…");
    expect(
      formatDownloadPhase({ bytes: 100, total: 100, phase: "finalizing" }),
    ).toBe("Finalizing downloaded file…");
    expect(
      formatDownloadPhase({ bytes: 0, total: 0, phase: "dlp_encrypting" }),
    ).toContain("DLP/TSD");
    expect(
      formatDownloadPhase({ bytes: 42, total: 100, phase: "dlp_encrypting" }),
    ).toContain("42%");
    expect(
      formatDownloadPhase({ bytes: 100, total: 100, phase: "saving_cache" }),
    ).toBe("Saving to firmware cache…");
    expect(
      formatDownloadPhase({ bytes: 100, total: 100, phase: "cache_hit" }),
    ).toBe("Reusing cached firmware…");
    expect(
      formatDownloadPhase({ bytes: 100, total: 100, phase: "inspecting" }),
    ).toBe("Inspecting local firmware…");

    await setLanguage("zh-CN");
    expect(
      formatDownloadPhase({ bytes: 0, total: 0, phase: "checking_source" }),
    ).toBe("正在检查远程源文件…");
    expect(
      formatDownloadPhase({ bytes: 100, total: 100, phase: "inspecting" }),
    ).toBe("正在解析本机固件…");
    await setLanguage("en");
  });

  it("formats structured backend error objects instead of [object Object]", () => {
    expect(
      formatErrorMessage({
        code: "invalid_archive",
        message: "entry exceeds size limit",
      }),
    ).toBe("invalid_archive: entry exceeds size limit");
    expect(formatErrorMessage({ message: "plain message" })).toBe(
      "plain message",
    );
    expect(formatErrorMessage(new Error("boom"))).toBe("boom");
  });
});
