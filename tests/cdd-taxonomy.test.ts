// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  analyzePartitionConsistency,
  buildCddSummaryStrip,
  classifyCddDomain,
  isFrozenCddProp,
} from "@/selftest/cdd-taxonomy";

describe("cdd-taxonomy", () => {
  it("classifies domains and frozen props accurately", () => {
    expect(classifyCddDomain("ro.board.api_level")).toBe("api_vintf");
    expect(classifyCddDomain("cdd.vintf.target_fcm_level")).toBe("api_vintf");
    expect(classifyCddDomain("cdd.display.size")).toBe("display_hw");
    expect(classifyCddDomain("ro.com.google.clientidbase.ms")).toBe(
      "identity_channel",
    );
    expect(classifyCddDomain("ro.crypto.state")).toBe("security");
    expect(classifyCddDomain("ro.vendor.build.version.security_patch")).toBe(
      "security",
    );
    expect(classifyCddDomain("ro.vendor.build.version.base_os")).toBe(
      "security",
    );
    expect(classifyCddDomain("cdd.pkg.com.google.android.gms")).toBe(
      "gms_mainline",
    );
    expect(classifyCddDomain("ro.product.vendor.model")).toBe("partitions");
    expect(isFrozenCddProp("ro.com.google.clientidbase.ms")).toBe(true);
    expect(isFrozenCddProp("cdd.vintf.target_fcm_level")).toBe(true);
    expect(isFrozenCddProp("ro.crypto.state")).toBe(false);
  });

  it("detects multi-partition identity mismatches against primary ro.product.*", () => {
    const res = analyzePartitionConsistency({
      "ro.product.model": "Y32",
      "ro.product.system.model": "Y32",
      "ro.product.vendor.model": "Y32_PRO",
    });
    expect(res.comparedKeys.size).toBe(2);
    expect(res.mismatchKeys.has("ro.product.vendor.model")).toBe(true);
    expect(res.mismatchKeys.has("ro.product.system.model")).toBe(false);
    expect(res.expectedByKey["ro.product.vendor.model"]).toBe("Y32");
  });

  it("builds a 5-card core CDD summary strip with alert flags", () => {
    const cards = buildCddSummaryStrip(
      {
        "ro.build.version.sdk": "36",
        "ro.product.first_api_level": "35",
        "ro.board.api_level": "33",
        "cdd.display.size": "720x1600",
        "cdd.display.density": "320",
        "cdd.vintf.target_fcm_level": "8",
        "cdd.kernel.release": "6.1.75-android14",
        "cdd.memory.total_mb": "4096",
        "ro.config.low_ram": "false",
        "ro.com.google.clientidbase": "android-gdl",
      },
      new Set(["ro.board.api_level"]),
    );
    expect(cards.length).toBe(5);
    expect(cards[0].alert).toBe(true);
    expect(cards[0].value).toContain("Board 33");
    expect(cards[1].value).toBe("720x1600 · 320 dpi");
    expect(cards[2].value).toBe("FCM 8 · 6.1.75");
  });
});
