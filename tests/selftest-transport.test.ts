// @vitest-environment node
import i18next from "i18next";
import { describe, expect, it, vi } from "vitest";
import {
  SELF_TEST_COMMANDS,
  SELF_TEST_PLUGIN_NAME,
  createSelfTestClient,
  createTauriPluginTransport,
} from "../src/api/self_test";
import {
  en,
  registerSelfTestLocales,
  zhCN,
} from "../packages/selftest-ui/src/locales";

describe("SelfTest plugin transport contract", () => {
  it("routes all commands through plugin:spm-selftest|<cmd> and fires activity hooks", async () => {
    const invoked: string[] = [];
    const started: string[] = [];
    const ended: string[] = [];

    const transport = createTauriPluginTransport(
      SELF_TEST_PLUGIN_NAME,
      {
        onStart: (cmd) => started.push(cmd),
        onEnd: (cmd) => ended.push(cmd),
      },
      {
        invokeFn: async <T>(command: string): Promise<T> => {
          invoked.push(command);
          return undefined as T;
        },
        isDesktop: () => true,
      },
    );

    const client = createSelfTestClient(transport);

    await client.env();
    await client.run({ serial: "SER1" });
    await client.preflight({ path: "release" });
    await client.prescanRelease("release");
    await client.pickRelease(true);
    await client.releaseDirectory();
    await client.validateReleaseSource("release");
    await client.setReleaseDirectory(null);
    await client.cancelPreflight();
    await client.list();
    await client.launcherLayout("SER1");
    await client.overlayLookup("SER1", "com.android.launcher3", "bool/x");
    await client.get("rec-1");
    await client.updateMeta({
      id: "rec-1",
      note: "",
      name: "demo",
      testType: "IR",
      tags: [],
      modelCode: "M1",
      otaVersion: "V1",
      verdict: "pass",
      patchReference: "2026-11-01",
      patchValidDays: 90,
    });
    await client.setBaselineLock("rec-1", true);
    await client.setComplianceBaseline("rec-1", "rec-0");
    await client.setMadaLockScope("rec-1", "applicable", true);
    await client.rename("rec-1", "new-name");
    await client.recheck("rec-1");
    await client.previewRecheck("rec-1");
    await client.previewRecheckOutdated();
    await client.recheckOutdated();
    await client.delete("rec-1");
    await client.reviewPlan("rec-1");
    await client.reviewSave({
      id: "rec-1",
      fingerprint: "fp",
      decisions: {},
      artifacts: {
        vendor_boot_debug: { path: "", sha256: "", note: "", checked: false },
      },
    });
    await client.reviewStatus(["rec-1"]);
    await client.diff("rec-0", "rec-1");
    await client.exportFile("rec-1", "xlsx", "en");
    await client.storage();
    await client.adbRestart();
    await client.backupExport("en");
    await client.backupImport("en");
    await client.importCtsDeviceInfo("en");
    await client.waitDevice(undefined, "SER1", 10);

    expect(SELF_TEST_COMMANDS).toHaveLength(34);
    expect(invoked).toEqual(
      SELF_TEST_COMMANDS.map((cmd) => `plugin:spm-selftest|${cmd}`),
    );
    expect(started).toEqual([...SELF_TEST_COMMANDS]);
    expect(ended).toEqual([...SELF_TEST_COMMANDS]);
  });

  it("calls onEnd even when invoke rejects", async () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const transport = createTauriPluginTransport(
      SELF_TEST_PLUGIN_NAME,
      { onStart, onEnd },
      {
        invokeFn: async () => {
          throw new Error("boom");
        },
        isDesktop: () => true,
      },
    );

    const client = createSelfTestClient(transport);
    await expect(client.list()).rejects.toThrow("boom");
    expect(onStart).toHaveBeenCalledWith("self_test_list");
    expect(onEnd).toHaveBeenCalledWith("self_test_list");
  });

  it("registers selftest locales into a host i18n instance without clobbering host keys or leaking flash keys", async () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zhCN).sort());
    expect(Object.keys(en).some((key) => key.startsWith("selftest."))).toBe(
      true,
    );
    expect(Object.keys(en).some((key) => key.startsWith("flash."))).toBe(false);
    expect(Object.keys(en).some((key) => key.startsWith("app."))).toBe(false);

    const host = i18next.createInstance();
    await host.init({
      lng: "en",
      keySeparator: false,
      resources: {
        en: { translation: { "selftest.copied": "Host override" } },
        "zh-CN": { translation: {} },
      },
    });

    registerSelfTestLocales(host);
    expect(host.t("selftest.copied")).toBe("Host override");
    expect(host.t("selftest.saved")).toBe(en["selftest.saved"]);
    await host.changeLanguage("zh-CN");
    expect(host.t("selftest.saved")).toBe(zhCN["selftest.saved"]);
  });
});
