import type { CheckLevel, SelfTestCheck } from "../api/self_test";
import type { DiffScope } from "../components/self-test/diff-panel";
import { FIELD_ORDER } from "./report";

export type CheckNavTarget =
  | { kind: "preflight" }
  | { kind: "gms_field"; field: string }
  | { kind: "gms_cdd_prop"; prop: string }
  | {
      kind: "diff_scope";
      scope: DiffScope;
      alignBaseline: boolean;
      highlightField?: string;
      highlightProp?: string;
      sectionAnchor?: "packages" | "features";
    }
  | { kind: "header_baseline" }
  | { kind: "meta_test_type" }
  | { kind: "launcher" }
  | { kind: "review" };

export type CheckNavContext = {
  hasComplianceBaseline: boolean;
  hasCddProps: boolean;
  isBackupCheck: boolean;
};

export type ResolvedCheckNav = {
  target: CheckNavTarget;
  labelKey: string;
};

export type DiffJumpTarget = {
  recordId: string;
  expectedLeftId?: string;
  scope: DiffScope;
  highlightField?: string;
  highlightProp?: string;
  sectionAnchor?: "packages" | "features";
  level: CheckLevel;
  nonce: number;
};

const SINGLE_FIELD_BY_CODE: Record<string, string> = {
  patch_format: "patch",
  patch_format_invalid: "patch",
  patch_valid: "patch",
  patch_expired: "patch",
  patch_mada_grace: "patch",
  patch_expiring: "patch",
  patch_mr_exception: "patch",
  baseos_empty: "baseos",
  baseos_must_be_empty: "baseos",
  baseos_must_be_set: "baseos",
  baseos_format_invalid: "baseos",
  build_type_missing: "buildtype",
  selinux_enforcing: "selinux",
  selinux_unavailable: "selinux",
  build_type_user: "buildtype",
  build_userdebug: "buildtype",
  build_unusual_type: "buildtype",
  build_tags_release: "tags",
  build_test_keys: "tags",
  firstapi_matches_sdk: "firstapi",
  firstapi_mismatch: "firstapi",
  selinux_permissive: "selinux",
  verified_boot_not_green: "verified_boot",
  bootloader_unlocked: "flash_locked",
  oem_unlock_enabled: "oem_unlock_allowed",
  verity_not_enforcing: "verity_mode",
};

const BASELINE_DIFF_FIELD_BY_CODE: Record<string, string> = {
  patch_regression: "patch",
  patch_advanced: "patch",
  patch_unchanged: "patch",
  baseos_matches_baseline: "baseos",
  baseos_mismatch: "baseos",
  fingerprint_unchanged_user_build: "fingerprint",
  widevine_downgrade: "widevine_level",
  mainline_regression: "mainline",
};

const SINGLE_CDD_PROP_BY_CODE: Record<string, string> = {
  vendor_baseos_format_invalid: "ro.vendor.build.version.base_os",
  crypto_not_encrypted: "ro.crypto.state",
  selinux_not_enforcing: "cdd.security.selinux",
  preview_sdk_nonzero: "ro.build.version.preview_sdk",
  kernel_eol_expired: "cdd.kernel.release",
  kernel_eol_expiring: "cdd.kernel.release",
  kernel_eol_valid: "cdd.kernel.release",
  kernel_eol_branch_ref: "cdd.kernel.release",
  mainline_behind_gms_version: "cdd.mainline.version",
  mainline_aligned: "cdd.mainline.version",
  mainline_missing: "cdd.mainline.version",
};

const KNOWN_FIELD_SET = new Set<string>(FIELD_ORDER);

export const NON_NAVIGABLE_CHECK_CODES = new Set<string>([
  "required_complete",
  "historical_evaluation",
]);

function validGmsField(key: string | undefined): string | undefined {
  if (!key) return undefined;
  return KNOWN_FIELD_SET.has(key) ? key : undefined;
}

export function resolveCheckNavigation(
  check: SelfTestCheck,
  ctx: CheckNavContext,
): ResolvedCheckNav | undefined {
  if (check.code.startsWith("preflight_"))
    return { target: { kind: "preflight" }, labelKey: "selftest.pf.jump" };
  if (check.code === "mixed_inventory_sources")
    return {
      target: { kind: "diff_scope", scope: "features", alignBaseline: true },
      labelKey: "selftest.jumpToFeatureDiff",
    };
  if (NON_NAVIGABLE_CHECK_CODES.has(check.code)) {
    return undefined;
  }

  if (
    ctx.isBackupCheck ||
    check.code === "vendor_boot_backup_pending" ||
    check.code === "vendor_boot_backup_required" ||
    check.code === "vendor_boot_backup_recommended"
  ) {
    return {
      target: { kind: "review" },
      labelKey:
        check.code === "vendor_boot_backup_pending"
          ? "selftest.vendorBootReviewAction"
          : "selftest.vendorBootBackupAction",
    };
  }

  if (check.code === "test_type_missing") {
    return {
      target: { kind: "meta_test_type" },
      labelKey: "selftest.jumpToTestType",
    };
  }

  if (
    check.code === "baseline_missing" ||
    check.code === "baseline_missing_values"
  ) {
    return {
      target: { kind: "header_baseline" },
      labelKey: "selftest.jumpToBaseline",
    };
  }

  if (check.code.startsWith("gemini_")) {
    return {
      target: { kind: "launcher" },
      labelKey: "selftest.launcher.viewLayout",
    };
  }

  if (
    check.code === "smr_api_level_prop_changed" ||
    check.code === "smr_cdd_prop_changed" ||
    check.code === "smr_kernel_kmi_unknown" ||
    check.code === "smr_kernel_kmi_changed" ||
    check.code === "smr_kernel_regression" ||
    check.code === "smr_kernel_kmi_compatible" ||
    check.code === "lcd_density_changed"
  ) {
    return {
      target: {
        kind: "diff_scope",
        scope: "cdd",
        alignBaseline: true,
        highlightProp: check.params?.prop,
      },
      labelKey: "selftest.jumpToCddDiff",
    };
  }

  if (check.code === "smr_cdd_frozen_ok") {
    return {
      target: {
        kind: "diff_scope",
        scope: "cdd",
        alignBaseline: true,
      },
      labelKey: "selftest.jumpToCddDiff",
    };
  }

  if (check.code === "smr_features_changed") {
    return {
      target: {
        kind: "diff_scope",
        scope: "features",
        alignBaseline: true,
        sectionAnchor: "features",
      },
      labelKey: "selftest.jumpToFeatureDiff",
    };
  }

  if (check.code === "smr_packages_changed") {
    return {
      target: {
        kind: "diff_scope",
        scope: "packages",
        alignBaseline: true,
        sectionAnchor: "packages",
      },
      labelKey: "selftest.jumpToPackageDiff",
    };
  }

  if (
    check.code === "selinux_not_enforcing" &&
    (!ctx.hasCddProps || check.params?.field === "selinux")
  ) {
    return {
      target: { kind: "gms_field", field: "selinux" },
      labelKey: "selftest.jumpToField",
    };
  }

  const singleCddProp = SINGLE_CDD_PROP_BY_CODE[check.code];
  if (singleCddProp) {
    if (ctx.hasCddProps) {
      return {
        target: { kind: "gms_cdd_prop", prop: singleCddProp },
        labelKey: "selftest.jumpToCddProp",
      };
    }
    return {
      target: {
        kind: "diff_scope",
        scope: "cdd",
        alignBaseline: true,
        highlightProp: singleCddProp,
      },
      labelKey: "selftest.jumpToCddProp",
    };
  }

  if (check.code === "user_build_debug_ramdisk") {
    const props = check.params?.props ?? "";
    const field = props.includes("ro.debuggable")
      ? "debuggable"
      : props.includes("ro.adb.secure")
        ? "adb_secure"
        : "debuggable";
    return {
      target: { kind: "gms_field", field },
      labelKey: "selftest.jumpToField",
    };
  }

  const diffField = BASELINE_DIFF_FIELD_BY_CODE[check.code];
  if (diffField) {
    if (ctx.hasComplianceBaseline) {
      return {
        target: {
          kind: "diff_scope",
          scope: "fields",
          alignBaseline: true,
          highlightField: diffField,
        },
        labelKey: "selftest.jumpToDiff",
      };
    }
    const valid = validGmsField(diffField);
    if (valid) {
      return {
        target: { kind: "gms_field", field: valid },
        labelKey: "selftest.jumpToField",
      };
    }
  }

  const paramField = validGmsField(check.params?.field);
  if (paramField) {
    return {
      target: { kind: "gms_field", field: paramField },
      labelKey: "selftest.jumpToField",
    };
  }

  const directField = validGmsField(SINGLE_FIELD_BY_CODE[check.code]);
  if (directField) {
    return {
      target: { kind: "gms_field", field: directField },
      labelKey: "selftest.jumpToField",
    };
  }

  return undefined;
}
