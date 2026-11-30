import { describe, expect, it } from "vitest";
import en from "./locales/en.json";
import zh from "./locales/zh-CN.json";
import { setLanguage } from "./i18n";
import { compactPath, localizeFlashText } from "./selftest/flash-i18n";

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
});
