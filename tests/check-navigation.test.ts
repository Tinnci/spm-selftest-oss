// @vitest-environment node
import { describe, expect, it } from "vitest";
import zhCN from "@/locales/zh-CN.json";
import {
  NON_NAVIGABLE_CHECK_CODES,
  resolveCheckNavigation,
} from "@/selftest/check-navigation";
import { FIELD_ORDER } from "@/selftest/report";

const KNOWN_FIELDS = new Set<string>(FIELD_ORDER);

describe("check-navigation contract", () => {
  it("navigates to the original SELinux field for legacy captures", () => {
    const resolved = resolveCheckNavigation(
      {
        level: "error",
        code: "selinux_not_enforcing",
        params: { field: "selinux" },
      },
      { hasComplianceBaseline: false, hasCddProps: true, isBackupCheck: false },
    );
    expect(resolved?.target).toEqual({ kind: "gms_field", field: "selinux" });
  });

  it("resolves every localized selftest.check.* code except non-navigable summaries", () => {
    const checkCodes = Object.keys(zhCN)
      .filter((key) => key.startsWith("selftest.check."))
      .map((key) => key.slice("selftest.check.".length));

    expect(checkCodes.length).toBeGreaterThan(40);

    for (const code of checkCodes) {
      const params: Record<string, string> = {};
      if (code === "required_missing" || code === "required_present") {
        params.field = "build";
      }
      if (
        code === "smr_api_level_prop_changed" ||
        code === "smr_cdd_prop_changed" ||
        code === "lcd_density_changed"
      ) {
        params.prop = "ro.board.api_level";
      }

      const resolved = resolveCheckNavigation(
        { level: "warn", code, params },
        {
          hasComplianceBaseline: true,
          hasCddProps: true,
          isBackupCheck: false,
        },
      );

      if (NON_NAVIGABLE_CHECK_CODES.has(code)) {
        expect(resolved).toBeUndefined();
        continue;
      }

      expect(resolved, `missing route for check code: ${code}`).toBeDefined();
      expect(zhCN).toHaveProperty(resolved!.labelKey);
      if (resolved!.target.kind === "gms_field") {
        expect(
          KNOWN_FIELDS.has(resolved!.target.field),
          `unknown GMS field ${resolved!.target.field} for ${code}`,
        ).toBe(true);
      }
    }
  });

  it("routes cross-baseline checks to diff when baseline exists and falls back to GMS without baseline", () => {
    const withBase = resolveCheckNavigation(
      { level: "error", code: "baseos_mismatch", params: {} },
      { hasComplianceBaseline: true, hasCddProps: true, isBackupCheck: false },
    );
    expect(withBase?.target).toEqual({
      kind: "diff_scope",
      scope: "fields",
      alignBaseline: true,
      highlightField: "baseos",
    });

    const withoutBase = resolveCheckNavigation(
      { level: "error", code: "baseos_mismatch", params: {} },
      { hasComplianceBaseline: false, hasCddProps: true, isBackupCheck: false },
    );
    expect(withoutBase?.target).toEqual({
      kind: "gms_field",
      field: "baseos",
    });
  });

  it("routes standalone CDD prop checks to GMS CDD snapshot when cdd_props exist", () => {
    const resolved = resolveCheckNavigation(
      { level: "warn", code: "crypto_not_encrypted", params: {} },
      { hasComplianceBaseline: false, hasCddProps: true, isBackupCheck: false },
    );
    expect(resolved?.target).toEqual({
      kind: "gms_cdd_prop",
      prop: "ro.crypto.state",
    });
  });

  it("routes SMR CDD prop changes to diff CDD scope with highlightProp and baseline alignment", () => {
    const resolved = resolveCheckNavigation(
      {
        level: "error",
        code: "smr_api_level_prop_changed",
        params: { prop: "ro.board.api_level" },
      },
      { hasComplianceBaseline: true, hasCddProps: true, isBackupCheck: false },
    );
    expect(resolved?.target).toEqual({
      kind: "diff_scope",
      scope: "cdd",
      alignBaseline: true,
      highlightProp: "ro.board.api_level",
    });
  });

  it("picks adb_secure when user_build_debug_ramdisk only flags ro.adb.secure", () => {
    const resolved = resolveCheckNavigation(
      {
        level: "warn",
        code: "user_build_debug_ramdisk",
        params: { props: "ro.adb.secure=0" },
      },
      {
        hasComplianceBaseline: false,
        hasCddProps: false,
        isBackupCheck: false,
      },
    );
    expect(resolved?.target).toEqual({
      kind: "gms_field",
      field: "adb_secure",
    });
  });
});
