import type {
  CheckStatus,
  ReviewPlan,
  SelfTestCheck,
  TestType,
} from "../api/self_test";
import { t } from "../i18n";
import { MADA_LOCK_GRACE_DAYS } from "./date";
import { fieldLabel } from "./report";

function addUtcDays(isoDay: string, days: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay.trim());
  if (!match) return null;
  const ms =
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) +
    days * 86_400_000;
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function checkText(check: SelfTestCheck): string {
  const params: Record<string, string> = { ...check.params };
  if (params.role && check.code.startsWith("preflight_"))
    params.role = t(`selftest.pf.role.${params.role}`);
  if (params.field) params.field = fieldLabel(params.field);
  if (
    (check.code === "patch_valid" ||
      check.code === "patch_expiring" ||
      check.code === "patch_mada_grace" ||
      check.code === "patch_expired") &&
    params.expiry &&
    !params.lock_date
  ) {
    const lockDate = addUtcDays(params.expiry, MADA_LOCK_GRACE_DAYS);
    if (lockDate) params.lock_date = lockDate;
  }
  if (check.code === "patch_expired" && !params.grace_days) {
    params.grace_days = String(MADA_LOCK_GRACE_DAYS);
  }
  return t(`selftest.check.${check.code}`, params);
}

export function checkStatusLabel(status: CheckStatus): string {
  return t(`selftest.checkStatus.${status}`);
}

export function checkStatusVariant(
  status: CheckStatus,
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "error") return "destructive";
  if (status === "warn") return "secondary";
  if (status === "pass") return "outline";
  return "outline";
}

export function checkStatusTone(status: CheckStatus): string {
  if (status === "error") return "selftest-tone-error";
  if (status === "warn") return "selftest-tone-warn";
  if (status === "pass") return "selftest-tone-pass";
  return "";
}

export function groupedChecks(checks: SelfTestCheck[]) {
  return {
    error: checks.filter((check) => check.level === "error"),
    warn: checks.filter((check) => check.level === "warn"),
    pass: checks.filter((check) => check.level === "pass"),
  };
}

export function vendorBootBackupCheck(
  plan: ReviewPlan,
  testType: TestType,
): SelfTestCheck | undefined {
  const required = plan.vendor_boot_required;
  if (!required && !plan.vendor_boot_backup_recommended) return;

  const item = plan.items.find((item) => item.code === "vendor_boot_debug");
  const reviewed = item?.state === "confirmed" || item?.state === "waived";
  const path = plan.artifacts.vendor_boot_debug?.path.trim();
  if (!required && reviewed) return;
  if (!path) {
    return {
      level: "warn",
      code: required
        ? "vendor_boot_backup_required"
        : "vendor_boot_backup_recommended",
      params: { testType },
    };
  }

  if (required && !reviewed) {
    return {
      level: "warn",
      code: "vendor_boot_backup_pending",
      params: { testType },
    };
  }
}
