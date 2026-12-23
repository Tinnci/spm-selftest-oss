use std::collections::{BTreeMap, BTreeSet};

use chrono::{Datelike, Local, NaiveDate};

use crate::kernel_lifetimes::{KERNEL_EOL_WARN_DAYS, bundled_db, lookup_eol, parse_kernel_release};
use crate::self_test::{SelfTestCheck, SelfTestRecord};

pub const DEFAULT_PATCH_VALID_DAYS: u32 = 90;
pub const MADA_LOCK_GRACE_DAYS: i64 = 28;
pub const CHECK_RULES_VERSION: u32 = 2;
const EXPIRY_WARN_DAYS: i64 = 30;

fn check(level: &str, code: &str) -> SelfTestCheck {
    SelfTestCheck {
        level: level.to_owned(),
        code: code.to_owned(),
        params: BTreeMap::new(),
    }
}

fn with(
    level: &str,
    code: &str,
    params: impl IntoIterator<Item = (&'static str, String)>,
) -> SelfTestCheck {
    SelfTestCheck {
        level: level.to_owned(),
        code: code.to_owned(),
        params: params.into_iter().map(|(k, v)| (k.to_owned(), v)).collect(),
    }
}

fn field<'a>(record: &'a SelfTestRecord, key: &str) -> &'a str {
    record.fields.get(key).map(String::as_str).unwrap_or("")
}

fn present(value: &str) -> bool {
    !value.trim().is_empty() && value.trim() != "(not set)"
}

pub fn parse_date(value: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(value.trim(), "%Y-%m-%d").ok()
}

pub fn today() -> NaiveDate {
    Local::now().date_naive()
}

pub fn is_historical_mode(record: &SelfTestRecord) -> bool {
    record.evaluation_mode.eq_ignore_ascii_case("build_date")
}

pub fn historical_reference_date(record: &SelfTestRecord) -> NaiveDate {
    if let Some(ts) = record.build_date_utc
        && let Some(dt) = chrono::DateTime::from_timestamp(ts, 0)
    {
        return dt.date_naive();
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&record.collected_at) {
        return dt.date_naive();
    }
    if let Some(prefix) = record.collected_at.get(0..10)
        && let Some(date) = parse_date(prefix)
    {
        return date;
    }
    parse_date(&record.patch_reference).unwrap_or_else(today)
}

pub fn reference_date(record: &SelfTestRecord) -> NaiveDate {
    if is_historical_mode(record) {
        return historical_reference_date(record);
    }
    parse_date(&record.patch_reference).unwrap_or_else(today)
}

pub fn mada_patch_expiry(patch: NaiveDate) -> Option<NaiveDate> {
    let total_months = (patch.year() as i64) * 12 + (patch.month() as i64 - 1) + 3;
    let next_year = i32::try_from(total_months.div_euclid(12)).ok()?;
    let next_month = u32::try_from(total_months.rem_euclid(12) + 1).ok()?;
    NaiveDate::from_ymd_opt(next_year, next_month, 1)?.pred_opt()
}

pub fn patch_expiry(record: &SelfTestRecord) -> Option<NaiveDate> {
    let patch = parse_date(field(record, "patch"))?;
    mada_patch_expiry(patch)
}

pub fn patch_mada_lock_date(record: &SelfTestRecord) -> Option<NaiveDate> {
    patch_expiry(record)?.checked_add_signed(chrono::Duration::days(MADA_LOCK_GRACE_DAYS))
}

fn is_mr(record: &SelfTestRecord) -> bool {
    record.test_type.eq_ignore_ascii_case("MR")
}

fn is_smr(record: &SelfTestRecord) -> bool {
    record.test_type.eq_ignore_ascii_case("SMR")
}

fn is_lr(record: &SelfTestRecord) -> bool {
    record.test_type.eq_ignore_ascii_case("LR")
}

fn is_ir(record: &SelfTestRecord) -> bool {
    record.test_type.eq_ignore_ascii_case("IR")
}

pub fn evaluate(record: &SelfTestRecord, baseline: Option<&SelfTestRecord>) -> Vec<SelfTestCheck> {
    let mut checks = record
        .preflight
        .as_ref()
        .map(|p| p.checks.clone())
        .unwrap_or_default();
    if record.preflight.as_ref().is_some_and(|p| !p.metadata_ready) {
        return checks;
    }
    let reference = reference_date(record);
    if is_historical_mode(record) {
        let date = reference.format("%Y-%m-%d").to_string();
        checks.push(with(
            "info",
            "historical_evaluation",
            [
                ("date", date.clone()),
                (
                    "detail",
                    format!(
                        "Historical evaluation (as of {date}) — reference only, not valid for new GMS submission today"
                    ),
                ),
            ],
        ));
    }
    let required = [
        ("build", field(record, "build")),
        ("gms", field(record, "gms")),
        ("patch", field(record, "patch")),
        ("fingerprint", field(record, "fingerprint")),
        ("firstapi", field(record, "firstapi")),
    ];
    let mut missing = Vec::new();
    for (key, value) in required {
        if present(value) {
            checks.push(with("pass", "required_present", [("field", key.into())]));
        } else {
            missing.push(key);
            checks.push(with("error", "required_missing", [("field", key.into())]));
        }
    }

    let patch_raw = field(record, "patch");
    let patch = if present(patch_raw) {
        match parse_date(patch_raw) {
            Some(date) => {
                checks.push(with("pass", "patch_format", []));
                Some(date)
            }
            None => {
                checks.push(with(
                    "error",
                    "patch_format_invalid",
                    [("patch", patch_raw.to_owned())],
                ));
                None
            }
        }
    } else {
        None
    };

    if let Some(patch) = patch {
        let scope = crate::self_test::effective_mada_lock_scope(record);
        let expiry = mada_patch_expiry(patch).unwrap_or(patch);
        let remaining = (expiry - reference).num_days();
        if scope == "not_applicable" {
            let params = [
                ("patch", patch.format("%Y-%m-%d").to_string()),
                ("reference", reference.format("%Y-%m-%d").to_string()),
                ("expiry", expiry.format("%Y-%m-%d").to_string()),
                ("remaining", remaining.to_string()),
                ("overdue", (-remaining).max(0).to_string()),
                ("mada_scope", scope.to_owned()),
            ];
            if remaining < 0 {
                checks.push(with("error", "patch_expired", params));
            } else if remaining <= EXPIRY_WARN_DAYS {
                checks.push(with("warn", "patch_expiring", params));
            } else {
                checks.push(with("pass", "patch_valid", params));
            }
        } else {
            let lock_date = expiry
                .checked_add_signed(chrono::Duration::days(MADA_LOCK_GRACE_DAYS))
                .unwrap_or(expiry);
            let grace_remaining = (lock_date - reference).num_days();
            let params = [
                ("patch", patch.format("%Y-%m-%d").to_string()),
                ("reference", reference.format("%Y-%m-%d").to_string()),
                ("expiry", expiry.format("%Y-%m-%d").to_string()),
                ("lock_date", lock_date.format("%Y-%m-%d").to_string()),
                ("grace_days", MADA_LOCK_GRACE_DAYS.to_string()),
                ("remaining", remaining.to_string()),
                ("grace_remaining", grace_remaining.to_string()),
                ("overdue", (-remaining).max(0).to_string()),
                ("mada_scope", scope.to_owned()),
            ];
            if grace_remaining < 0 {
                checks.push(with("error", "patch_expired", params));
            } else if remaining < 0 {
                checks.push(with("warn", "patch_mada_grace", params));
            } else if remaining <= EXPIRY_WARN_DAYS {
                checks.push(with("warn", "patch_expiring", params));
            } else {
                checks.push(with("pass", "patch_valid", params));
            }
        }
    }

    let current_patch = patch;
    let baseline_patch = baseline.and_then(|b| parse_date(field(b, "patch")));
    match (current_patch, baseline_patch) {
        (Some(current), Some(previous)) => {
            if current < previous {
                checks.push(with(
                    "error",
                    "patch_regression",
                    [
                        ("current", current.format("%Y-%m-%d").to_string()),
                        ("baseline", previous.format("%Y-%m-%d").to_string()),
                    ],
                ));
            } else if current == previous {
                let baseline_still_valid = baseline
                    .is_some_and(|b| patch_expiry(b).is_some_and(|expiry| expiry >= reference));
                if is_mr(record) && baseline_still_valid {
                    checks.push(with(
                        "pass",
                        "patch_mr_exception",
                        [("patch", current.format("%Y-%m-%d").to_string())],
                    ));
                } else {
                    checks.push(with(
                        "warn",
                        "patch_unchanged",
                        [("patch", current.format("%Y-%m-%d").to_string())],
                    ));
                }
            } else {
                checks.push(with(
                    "pass",
                    "patch_advanced",
                    [
                        ("current", current.format("%Y-%m-%d").to_string()),
                        ("baseline", previous.format("%Y-%m-%d").to_string()),
                    ],
                ));
            }
        }
        (Some(_), None) if baseline.is_none() && is_mr(record) => {
            checks.push(check("warn", "baseline_missing"));
        }
        _ => {}
    }

    let build_type = field(record, "buildtype");
    let tags = field(record, "tags");
    if !present(build_type) {
        checks.push(check("warn", "build_type_missing"));
    } else if build_type.eq_ignore_ascii_case("userdebug") {
        checks.push(check("warn", "build_userdebug"));
    } else if !build_type.eq_ignore_ascii_case("user") {
        checks.push(with(
            "warn",
            "build_unusual_type",
            [("value", build_type.to_owned())],
        ));
    } else {
        checks.push(check("pass", "build_type_user"));
        let mut debug_flags = Vec::new();
        if field(record, "debuggable") == "1" {
            debug_flags.push("ro.debuggable=1");
        }
        if field(record, "adb_secure") == "0" {
            debug_flags.push("ro.adb.secure=0");
        }
        if !debug_flags.is_empty() {
            checks.push(with(
                "warn",
                "user_build_debug_ramdisk",
                [("props", debug_flags.join(", "))],
            ));
        }
    }
    if tags
        .split(',')
        .any(|tag| tag.trim().eq_ignore_ascii_case("test-keys"))
    {
        checks.push(check("warn", "build_test_keys"));
    } else {
        checks.push(check("pass", "build_tags_release"));
    }

    let baseos = field(record, "baseos");
    let firstapi = field(record, "firstapi");
    let sdk = field(record, "sdk");

    if record.test_type.trim().is_empty() {
        checks.push(check("warn", "test_type_missing"));
    }

    if is_ir(record) || is_mr(record) || is_lr(record) {
        if present(baseos) {
            checks.push(with(
                "error",
                "baseos_must_be_empty",
                [("type", record.test_type.to_uppercase())],
            ));
        } else {
            checks.push(check("pass", "baseos_empty"));
        }
    }

    if is_smr(record) {
        if !present(baseos) {
            checks.push(check("error", "baseos_must_be_set"));
        } else {
            match baseline {
                None => checks.push(check("warn", "baseline_missing")),
                Some(base) => {
                    let base_baseos = field(base, "baseos");
                    let base_fp = field(base, "fingerprint");
                    let (expected_baseos, matches) = if present(base_baseos) {
                        (base_baseos, base_baseos.eq_ignore_ascii_case(baseos))
                    } else if present(base_fp) {
                        (base_fp, base_fp.eq_ignore_ascii_case(baseos))
                    } else {
                        ("", false)
                    };
                    if !present(base_baseos) && !present(base_fp) {
                        checks.push(check("warn", "baseline_missing_values"));
                    } else if matches {
                        checks.push(check("pass", "baseos_matches_baseline"));
                    } else {
                        checks.push(with(
                            "error",
                            "baseos_mismatch",
                            [
                                ("current", baseos.to_owned()),
                                ("baseline", expected_baseos.to_owned()),
                            ],
                        ));
                    }
                }
            }
        }
    }

    if is_lr(record) && present(firstapi) && present(sdk) && firstapi != sdk {
        checks.push(with(
            "error",
            "firstapi_mismatch",
            [("firstapi", firstapi.to_owned()), ("sdk", sdk.to_owned())],
        ));
    } else if is_lr(record) && present(firstapi) && present(sdk) {
        checks.push(check("pass", "firstapi_matches_sdk"));
    }

    if missing.is_empty() {
        checks.push(check("pass", "required_complete"));
    }

    if let Some(base) = baseline {
        let current_fp = field(record, "fingerprint").trim();
        let base_fp = field(base, "fingerprint").trim();
        let both_user = build_type.eq_ignore_ascii_case("user")
            && field(base, "buildtype").eq_ignore_ascii_case("user");
        if both_user
            && present(current_fp)
            && present(base_fp)
            && current_fp.eq_ignore_ascii_case(base_fp)
        {
            let current_build = field(record, "build").trim();
            let base_build = field(base, "build").trim();
            let build_changed = present(current_build)
                && present(base_build)
                && !current_build.eq_ignore_ascii_case(base_build);
            let current_ota = record.ota_version.trim();
            let base_ota = base.ota_version.trim();
            let ota_changed = !current_ota.is_empty()
                && !base_ota.is_empty()
                && !current_ota.eq_ignore_ascii_case(base_ota);
            let patch_changed = current_patch.is_some()
                && baseline_patch.is_some()
                && current_patch != baseline_patch;
            if build_changed || ota_changed || patch_changed {
                let current_label = if !current_ota.is_empty() {
                    current_ota.to_owned()
                } else {
                    current_build.to_owned()
                };
                let base_label = if !base_ota.is_empty() {
                    base_ota.to_owned()
                } else {
                    base_build.to_owned()
                };
                checks.push(with(
                    "warn",
                    "fingerprint_unchanged_user_build",
                    [
                        ("current", current_label),
                        ("baseline", base_label),
                        ("fingerprint", current_fp.to_owned()),
                    ],
                ));
            }
        }
    }

    let is_user_build = build_type.eq_ignore_ascii_case("user");
    let verified_boot = field(record, "verified_boot");
    if is_user_build && present(verified_boot) && !verified_boot.eq_ignore_ascii_case("green") {
        checks.push(with(
            "warn",
            "verified_boot_not_green",
            [("value", verified_boot.to_owned())],
        ));
    }
    let flash_locked = field(record, "flash_locked");
    let vbmeta_state = field(record, "vbmeta_state");
    if is_user_build && (flash_locked == "0" || vbmeta_state.eq_ignore_ascii_case("unlocked")) {
        checks.push(check("warn", "bootloader_unlocked"));
    }
    if is_user_build && field(record, "oem_unlock_allowed") == "1" {
        checks.push(check("warn", "oem_unlock_enabled"));
    }
    if let Some(base) = baseline {
        let cur_wv = field(record, "widevine_level");
        let base_wv = field(base, "widevine_level");
        if base_wv.eq_ignore_ascii_case("L1") && cur_wv.eq_ignore_ascii_case("L3") {
            checks.push(with(
                "error",
                "widevine_downgrade",
                [
                    ("baseline", base_wv.to_owned()),
                    ("current", cur_wv.to_owned()),
                ],
            ));
        }
    }

    evaluate_gemini_placement(record, &mut checks);
    evaluate_cdd_checks(record, baseline, &mut checks);
    evaluate_kernel_eol_check(record, reference, &mut checks);
    evaluate_mainline_check(record, baseline, &mut checks);

    checks
}

const MAINLINE_GMS_LAG_WARN_MONTHS: i32 = 2;

fn mainline_version(record: &SelfTestRecord) -> Option<&str> {
    record
        .cdd_props
        .get("cdd.mainline.version")
        .or_else(|| record.fields.get("mainline"))
        .map(String::as_str)
        .map(str::trim)
        .filter(|v| present(v))
}

fn parse_mainline_date(raw: &str) -> Option<NaiveDate> {
    let prefix = raw.trim().get(0..10)?;
    parse_date(prefix)
}

fn parse_gms_year_month(raw: &str) -> Option<(i32, u32)> {
    let (_, rest) = raw.trim().split_once('_')?;
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.len() < 6 {
        return None;
    }
    let year = digits[0..4].parse::<i32>().ok()?;
    let month = digits[4..6].parse::<u32>().ok()?;
    if !(2020..=2100).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    Some((year, month))
}

fn android_major_version(record: &SelfTestRecord) -> Option<u32> {
    let raw = field(record, "android").trim();
    let digits: String = raw.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u32>().ok()
    }
}

fn evaluate_mainline_check(
    record: &SelfTestRecord,
    baseline: Option<&SelfTestRecord>,
    checks: &mut Vec<SelfTestCheck>,
) {
    let is_gms_release = is_ir(record) || is_mr(record) || is_lr(record);
    let is_update_release = is_mr(record) || is_smr(record) || is_lr(record);
    if !is_gms_release && !is_update_release {
        return;
    }

    let Some(cur_raw) = mainline_version(record) else {
        if is_gms_release
            && record.preflight.is_none()
            && record.cdd_props.contains_key("cdd.apex.count")
            && android_major_version(record).is_none_or(|v| v >= 10)
        {
            checks.push(check("warn", "mainline_missing"));
        }
        return;
    };

    let Some(cur_date) = parse_mainline_date(cur_raw) else {
        return;
    };

    let mut regressed = false;
    if is_update_release
        && let Some(base) = baseline
        && let Some(base_raw) = mainline_version(base)
        && let Some(base_date) = parse_mainline_date(base_raw)
        && cur_date < base_date
    {
        regressed = true;
        checks.push(with(
            "error",
            "mainline_regression",
            [
                ("baseline", base_raw.to_owned()),
                ("current", cur_raw.to_owned()),
            ],
        ));
    }

    if is_gms_release {
        let gms_raw = record
            .fields
            .get("gms")
            .or_else(|| record.cdd_props.get("ro.com.google.gmsversion"))
            .map(String::as_str)
            .map(str::trim)
            .filter(|v| present(v));
        if let Some(gms) = gms_raw
            && let Some((gms_y, gms_m)) = parse_gms_year_month(gms)
        {
            let months_behind =
                (gms_y - cur_date.year()) * 12 + (gms_m as i32 - cur_date.month() as i32);
            if months_behind >= MAINLINE_GMS_LAG_WARN_MONTHS {
                checks.push(with(
                    "warn",
                    "mainline_behind_gms_version",
                    [
                        ("mainline", cur_raw.to_owned()),
                        ("gms", gms.to_owned()),
                        ("months", months_behind.to_string()),
                    ],
                ));
            } else if !regressed {
                checks.push(with(
                    "pass",
                    "mainline_aligned",
                    [("mainline", cur_raw.to_owned()), ("gms", gms.to_owned())],
                ));
            }
        }
    }
}

fn evaluate_kernel_eol_check(
    record: &SelfTestRecord,
    reference: NaiveDate,
    checks: &mut Vec<SelfTestCheck>,
) {
    let Some(kernel_raw) = record.cdd_props.get("cdd.kernel.release") else {
        return;
    };
    let kernel = kernel_raw.trim();
    if !present(kernel) {
        return;
    }
    let android_ver = record
        .fields
        .get("android")
        .map(String::as_str)
        .filter(|v| present(v));
    let Some(matched) = lookup_eol(bundled_db(), kernel, android_ver) else {
        return;
    };
    let remaining = (matched.eol - reference).num_days();
    let eol_str = matched.eol.format("%Y-%m-%d").to_string();
    let ref_str = reference.format("%Y-%m-%d").to_string();
    if remaining < 0 {
        checks.push(with(
            "error",
            "kernel_eol_expired",
            [
                ("kernel", kernel.to_owned()),
                ("version", matched.matched_version),
                ("branch", matched.branch),
                ("eol", eol_str),
                ("reference", ref_str),
                ("days_overdue", (-remaining).to_string()),
            ],
        ));
    } else if remaining <= KERNEL_EOL_WARN_DAYS {
        checks.push(with(
            "warn",
            "kernel_eol_expiring",
            [
                ("kernel", kernel.to_owned()),
                ("version", matched.matched_version),
                ("branch", matched.branch),
                ("eol", eol_str),
                ("reference", ref_str),
                ("remaining", remaining.to_string()),
            ],
        ));
    } else if matched.match_kind == "branch" {
        checks.push(with(
            "pass",
            "kernel_eol_branch_ref",
            [
                ("kernel", kernel.to_owned()),
                ("version", matched.matched_version),
                ("branch", matched.branch),
                ("eol", eol_str),
                ("remaining", remaining.to_string()),
            ],
        ));
    } else {
        checks.push(with(
            "pass",
            "kernel_eol_valid",
            [
                ("kernel", kernel.to_owned()),
                ("version", matched.matched_version),
                ("branch", matched.branch),
                ("eol", eol_str),
                ("remaining", remaining.to_string()),
            ],
        ));
    }
}

const SMR_API_LEVEL_PROPS: &[&str] = &[
    "ro.board.api_level",
    "ro.board.first_api_level",
    "ro.vendor.api_level",
    "ro.product.first_api_level",
    "ro.build.version.sdk",
    "ro.build.version.release",
    "ro.vndk.version",
];

const SMR_CDD_FROZEN_PROPS: &[&str] = &[
    "ro.sf.lcd_density",
    "ro.product.brand",
    "ro.product.model",
    "ro.product.device",
    "ro.product.name",
    "ro.product.manufacturer",
    "ro.product.cpu.abi",
    "ro.product.cpu.abilist",
    "ro.product.cpu.abilist64",
    "ro.opengles.version",
    "ro.treble.enabled",
    "ro.boot.dynamic_partitions",
    "ro.build.ab_update",
];

const SMR_CDD_OPTIONAL_FROZEN_PROPS: &[&str] = &[
    "ro.config.low_ram",
    "ro.build.characteristics",
    "ro.build.version.media_performance_class",
    "ro.com.google.clientidbase",
    "cdd.display.size",
    "cdd.display.density",
    "cdd.vintf.target_fcm_level",
];

fn is_valid_baseos_value(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("DEFAULT")
        || trimmed.chars().any(char::is_whitespace)
    {
        return false;
    }
    if trimmed.contains(':') {
        return trimmed.ends_with(":user/release-keys") || trimmed.ends_with("/user/release-keys");
    }
    true
}

fn is_api_level_prop(key: &str) -> bool {
    SMR_API_LEVEL_PROPS.contains(&key)
        || (key.starts_with("ro.board.") && key.contains("api_level"))
        || key.starts_with("ro.vendor.api_level")
        || key.starts_with("ro.product.first_api_level")
}

fn display_prop(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        "(not set)".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn sample_changes(added: &[&str], removed: &[&str]) -> String {
    let mut parts = Vec::new();
    for name in added.iter().take(3) {
        parts.push(format!("+{name}"));
    }
    for name in removed.iter().take(3usize.saturating_sub(parts.len())) {
        parts.push(format!("-{name}"));
    }
    parts.join(", ")
}

fn evaluate_cdd_checks(
    record: &SelfTestRecord,
    baseline: Option<&SelfTestRecord>,
    checks: &mut Vec<SelfTestCheck>,
) {
    let build_type = field(record, "buildtype");
    let is_user_build = build_type.eq_ignore_ascii_case("user");
    if is_user_build
        && let Some(crypto_state) = record.cdd_props.get("ro.crypto.state")
        && present(crypto_state)
        && !crypto_state.eq_ignore_ascii_case("encrypted")
    {
        checks.push(with(
            "warn",
            "crypto_not_encrypted",
            [("value", crypto_state.clone())],
        ));
    }
    let verity_mode = record
        .cdd_props
        .get("ro.boot.veritymode")
        .map(String::as_str)
        .filter(|v| present(v))
        .unwrap_or_else(|| field(record, "verity_mode"))
        .trim();
    if is_user_build && present(verity_mode) && !verity_mode.eq_ignore_ascii_case("enforcing") {
        checks.push(with(
            "warn",
            "verity_not_enforcing",
            [("value", verity_mode.to_owned())],
        ));
    }
    let cdd_selinux = record
        .cdd_props
        .get("cdd.security.selinux")
        .map(String::as_str)
        .filter(|mode| present(mode));
    let selinux = cdd_selinux
        .unwrap_or_else(|| field(record, "selinux"))
        .trim();
    if selinux.eq_ignore_ascii_case("enforcing") {
        checks.push(check("pass", "selinux_enforcing"));
    } else if selinux.eq_ignore_ascii_case("permissive") || selinux.eq_ignore_ascii_case("disabled")
    {
        let mut result = with(
            if is_user_build { "error" } else { "warn" },
            "selinux_not_enforcing",
            [("value", selinux.to_owned())],
        );
        if cdd_selinux.is_none() {
            result.params.insert("field".into(), "selinux".into());
        }
        checks.push(result);
    } else if record.preflight.is_none() {
        checks.push(check(
            if is_user_build { "warn" } else { "info" },
            "selinux_unavailable",
        ));
    }

    if is_user_build
        && let Some(preview_sdk) = record.cdd_props.get("ro.build.version.preview_sdk")
        && present(preview_sdk)
        && preview_sdk.trim() != "0"
    {
        checks.push(with(
            "error",
            "preview_sdk_nonzero",
            [("value", preview_sdk.trim().to_owned())],
        ));
    }

    if is_smr(record) {
        let baseos = field(record, "baseos");
        if present(baseos) && !is_valid_baseos_value(baseos) {
            checks.push(with(
                "error",
                "baseos_format_invalid",
                [("value", baseos.trim().to_owned())],
            ));
        }
        if let Some(vbaseos) = record.cdd_props.get("ro.vendor.build.version.base_os")
            && present(vbaseos)
            && !is_valid_baseos_value(vbaseos)
        {
            checks.push(with(
                "error",
                "vendor_baseos_format_invalid",
                [("value", vbaseos.trim().to_owned())],
            ));
        }
    }

    let Some(base) = baseline else {
        return;
    };

    if !is_smr(record)
        && let (Some(left_dpi), Some(right_dpi)) = (
            base.cdd_props.get("ro.sf.lcd_density"),
            record.cdd_props.get("ro.sf.lcd_density"),
        )
        && left_dpi.trim() != right_dpi.trim()
    {
        checks.push(with(
            "warn",
            "lcd_density_changed",
            [
                ("baseline", left_dpi.trim().to_owned()),
                ("current", right_dpi.trim().to_owned()),
            ],
        ));
    }

    if !is_smr(record) {
        return;
    }

    let mixed_sources = base.preflight.is_some() != record.preflight.is_some();
    let mut had_cdd_baseline = false;
    let mut had_smr_violation = false;

    if !base.cdd_props.is_empty() && !record.cdd_props.is_empty() {
        had_cdd_baseline = true;
        let mut api_keys = BTreeSet::new();
        for key in SMR_API_LEVEL_PROPS {
            api_keys.insert((*key).to_owned());
        }
        for key in base.cdd_props.keys().chain(record.cdd_props.keys()) {
            if is_api_level_prop(key) {
                api_keys.insert(key.clone());
            }
        }
        for key in api_keys {
            let left_val = base.cdd_props.get(&key).map(String::as_str).unwrap_or("");
            let right_val = record.cdd_props.get(&key).map(String::as_str).unwrap_or("");
            if left_val != right_val
                && (!mixed_sources || (present(left_val) && present(right_val)))
            {
                had_smr_violation = true;
                checks.push(with(
                    "error",
                    "smr_api_level_prop_changed",
                    [
                        ("prop", key),
                        ("baseline", display_prop(left_val)),
                        ("current", display_prop(right_val)),
                    ],
                ));
            }
        }

        for key in SMR_CDD_FROZEN_PROPS {
            let left_val = base.cdd_props.get(*key).map(String::as_str).unwrap_or("");
            let right_val = record.cdd_props.get(*key).map(String::as_str).unwrap_or("");
            if left_val != right_val
                && (!mixed_sources || (present(left_val) && present(right_val)))
            {
                had_smr_violation = true;
                checks.push(with(
                    "error",
                    "smr_cdd_prop_changed",
                    [
                        ("prop", (*key).to_owned()),
                        ("baseline", display_prop(left_val)),
                        ("current", display_prop(right_val)),
                    ],
                ));
            }
        }

        let mut opt_keys: BTreeSet<String> = SMR_CDD_OPTIONAL_FROZEN_PROPS
            .iter()
            .map(|k| (*k).to_owned())
            .collect();
        for key in base.cdd_props.keys().chain(record.cdd_props.keys()) {
            if key.starts_with("ro.com.google.clientidbase") {
                opt_keys.insert(key.clone());
            }
        }
        for key in opt_keys {
            let left_val = base.cdd_props.get(&key).map(String::as_str).unwrap_or("");
            let right_val = record.cdd_props.get(&key).map(String::as_str).unwrap_or("");
            if !left_val.is_empty() && !right_val.is_empty() && left_val != right_val {
                had_smr_violation = true;
                checks.push(with(
                    "error",
                    "smr_cdd_prop_changed",
                    [
                        ("prop", key),
                        ("baseline", display_prop(left_val)),
                        ("current", display_prop(right_val)),
                    ],
                ));
            }
        }

        let left_kernel = base
            .cdd_props
            .get("cdd.kernel.release")
            .map(String::as_str)
            .unwrap_or("")
            .trim();
        let right_kernel = record
            .cdd_props
            .get("cdd.kernel.release")
            .map(String::as_str)
            .unwrap_or("")
            .trim();
        if !left_kernel.is_empty() && !right_kernel.is_empty() && left_kernel != right_kernel {
            let (level, code) = match (
                parse_kernel_release(left_kernel),
                parse_kernel_release(right_kernel),
            ) {
                (Some(left), Some(right)) => {
                    let branch = left
                        .android_branch_release
                        .zip(right.android_branch_release);
                    let generation = left.kmi_generation.zip(right.kmi_generation);
                    if left.major != right.major
                        || left.minor != right.minor
                        || branch.is_some_and(|(a, b)| a != b)
                        || generation.is_some_and(|(a, b)| a != b)
                    {
                        ("error", "smr_kernel_kmi_changed")
                    } else if right.patch < left.patch {
                        ("error", "smr_kernel_regression")
                    } else if branch.is_none() || generation.is_none() {
                        ("warn", "smr_kernel_kmi_unknown")
                    } else {
                        ("pass", "smr_kernel_kmi_compatible")
                    }
                }
                _ => ("warn", "smr_kernel_kmi_unknown"),
            };
            had_smr_violation |= level != "pass";
            checks.push(with(
                level,
                code,
                [
                    ("prop", "cdd.kernel.release".to_owned()),
                    ("baseline", display_prop(left_kernel)),
                    ("current", display_prop(right_kernel)),
                ],
            ));
        }
    } else {
        for (field_key, prop_name) in [
            ("firstapi", "ro.product.first_api_level"),
            ("board_api_level", "ro.board.api_level"),
            ("sdk", "ro.build.version.sdk"),
        ] {
            let left_val = field(base, field_key);
            let right_val = field(record, field_key);
            if present(left_val) && present(right_val) && left_val.trim() != right_val.trim() {
                had_cdd_baseline = true;
                had_smr_violation = true;
                checks.push(with(
                    "error",
                    "smr_api_level_prop_changed",
                    [
                        ("prop", prop_name.to_owned()),
                        ("baseline", left_val.trim().to_owned()),
                        ("current", right_val.trim().to_owned()),
                    ],
                ));
            }
        }
    }

    if mixed_sources {
        checks.push(check("info", "mixed_inventory_sources"));
        return;
    }
    if !base.features.is_empty() && !record.features.is_empty() {
        had_cdd_baseline = true;
        let left_set: BTreeSet<&str> = base.features.iter().map(String::as_str).collect();
        let right_set: BTreeSet<&str> = record.features.iter().map(String::as_str).collect();
        let added: Vec<&str> = right_set.difference(&left_set).copied().collect();
        let removed: Vec<&str> = left_set.difference(&right_set).copied().collect();
        if !added.is_empty() || !removed.is_empty() {
            had_smr_violation = true;
            checks.push(with(
                "error",
                "smr_features_changed",
                [
                    ("added", added.len().to_string()),
                    ("removed", removed.len().to_string()),
                    ("sample", sample_changes(&added, &removed)),
                ],
            ));
        }
    }

    if !base.packages.is_empty() && !record.packages.is_empty() {
        had_cdd_baseline = true;
        let left_set: BTreeSet<&str> = base.packages.iter().map(String::as_str).collect();
        let right_set: BTreeSet<&str> = record.packages.iter().map(String::as_str).collect();
        let added: Vec<&str> = right_set.difference(&left_set).copied().collect();
        let removed: Vec<&str> = left_set.difference(&right_set).copied().collect();
        if !added.is_empty() || !removed.is_empty() {
            had_smr_violation = true;
            checks.push(with(
                "warn",
                "smr_packages_changed",
                [
                    ("added", added.len().to_string()),
                    ("removed", removed.len().to_string()),
                    ("sample", sample_changes(&added, &removed)),
                ],
            ));
        }
    }

    if had_cdd_baseline && !had_smr_violation {
        checks.push(check("pass", "smr_cdd_frozen_ok"));
    }
}

fn is_gemini_item(item: &crate::self_test::LauncherItem) -> bool {
    item.package
        .eq_ignore_ascii_case("com.google.android.apps.bard")
        || item
            .component
            .to_ascii_lowercase()
            .contains("com.google.android.apps.bard")
        || item.title.trim().eq_ignore_ascii_case("gemini")
}

fn evaluate_gemini_placement(record: &SelfTestRecord, checks: &mut Vec<SelfTestCheck>) {
    if !(is_ir(record) || is_mr(record) || is_smr(record) || is_lr(record)) {
        return;
    }
    let Some(layout) = &record.launcher_layout else {
        return;
    };
    if layout.items.is_empty() {
        return;
    }

    let mut best_ok: Option<String> = None;
    let mut wrong_screen: Option<String> = None;

    for item in layout.items.iter().filter(|i| is_gemini_item(i)) {
        match item.container.as_str() {
            "hotseat" => {
                best_ok.get_or_insert_with(|| "Hotseat".to_owned());
            }
            "workspace" => {
                if item.screen == 0 || item.screen == 1 {
                    best_ok.get_or_insert_with(|| (item.screen + 1).to_string());
                } else {
                    wrong_screen.get_or_insert_with(|| (item.screen + 1).to_string());
                }
            }
            "folder" => {
                let parent = item
                    .folder_id
                    .as_deref()
                    .and_then(|fid| layout.items.iter().find(|p| p.id == fid));
                if let Some(folder) = parent {
                    if folder.container == "hotseat" {
                        best_ok.get_or_insert_with(|| "Hotseat".to_owned());
                    } else if folder.screen == 0 || folder.screen == 1 {
                        let label = if folder.title.trim().is_empty() {
                            (folder.screen + 1).to_string()
                        } else {
                            format!("{} ({})", folder.screen + 1, folder.title.trim())
                        };
                        best_ok.get_or_insert(label);
                    } else {
                        wrong_screen.get_or_insert_with(|| (folder.screen + 1).to_string());
                    }
                }
            }
            _ => {}
        }
    }

    if let Some(screen) = best_ok {
        checks.push(with("pass", "gemini_screen_ok", [("screen", screen)]));
    } else if let Some(screen) = wrong_screen {
        checks.push(with("warn", "gemini_screen_wrong", [("screen", screen)]));
    } else {
        checks.push(check("warn", "gemini_missing_from_launcher"));
    }
}

pub fn status(checks: &[SelfTestCheck]) -> &'static str {
    if checks.iter().any(|check| check.level == "error") {
        "error"
    } else if checks.iter().any(|check| check.level == "warn") {
        "warn"
    } else if checks.is_empty() {
        "unknown"
    } else {
        "pass"
    }
}

pub fn counts(checks: &[SelfTestCheck]) -> (usize, usize, usize) {
    let errors = checks.iter().filter(|c| c.level == "error").count();
    let warnings = checks.iter().filter(|c| c.level == "warn").count();
    let passes = checks.iter().filter(|c| c.level == "pass").count();
    (errors, warnings, passes)
}

pub fn has_blocking(checks: &[SelfTestCheck]) -> bool {
    checks.iter().any(|check| check.level == "error")
}

pub fn evaluate_with_common_checks(
    record: &SelfTestRecord,
    baseline: Option<&SelfTestRecord>,
    rules: &crate::common_checks::CommonChecksFile,
    change_ids: Option<&[String]>,
) -> Vec<SelfTestCheck> {
    let mut checks = evaluate(record, baseline);
    checks.extend(crate::common_checks::evaluate(record, rules, change_ids));
    checks
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn record(test_type: &str) -> SelfTestRecord {
        SelfTestRecord {
            id: "r1".into(),
            collected_at: "2026-11-19T10:00:00+08:00".into(),
            name: "Demo_IR_BUILD_20261119".into(),
            serial: "S1".into(),
            adb_path: "adb".into(),
            adb_version: "1".into(),
            note: String::new(),
            test_type: test_type.into(),
            tags: vec![],
            model_code: "DEMO-A".into(),
            ota_version: String::new(),
            verdict: "pending".into(),
            baseline_id: String::new(),
            locked_baseline: false,
            evaluation_mode: String::new(),
            mada_lock_scope: String::new(),
            build_date_utc: None,
            patch_reference: "2026-11-19".into(),
            patch_valid_days: 90,
            rules_version: CHECK_RULES_VERSION,
            fields: BTreeMap::from([
                ("build".into(), "B1".into()),
                ("android".into(), "16".into()),
                ("sdk".into(), "36".into()),
                ("firstapi".into(), "36".into()),
                ("gms".into(), "16_r1".into()),
                ("patch".into(), "2026-11-01".into()),
                (
                    "fingerprint".into(),
                    "brand/model:16/B1/user/release-keys".into(),
                ),
                ("buildtype".into(), "user".into()),
                ("selinux".into(), "Enforcing".into()),
                ("tags".into(), "release-keys".into()),
                ("baseos".into(), "(not set)".into()),
                ("model".into(), "Demo".into()),
            ]),
            cdd_props: BTreeMap::new(),
            drm_facts: vec![],
            drm_sections: vec![],
            packages: vec![],
            features: vec![],
            launcher_layout: None,
            preflight: None,
            hardware: None,
            checks: vec![],
            review: crate::review::ReviewLedger::default(),
            artifacts: crate::review::Artifacts::default(),
        }
    }

    fn has(checks: &[SelfTestCheck], code: &str, level: &str) -> bool {
        checks
            .iter()
            .any(|check| check.code == code && check.level == level)
    }

    #[test]
    fn ir_passes_with_empty_baseos_and_fresh_patch() {
        let checks = evaluate(&record("IR"), None);
        assert_eq!(status(&checks), "pass");
        assert_eq!(counts(&checks).0, 0);
    }

    #[test]
    fn userdebug_and_test_keys_warn() {
        let mut rec = record("IR");
        rec.fields.insert("buildtype".into(), "userdebug".into());
        rec.fields.insert("tags".into(), "test-keys".into());
        let checks = evaluate(&rec, None);
        assert_eq!(status(&checks), "warn");
        assert!(has(&checks, "build_userdebug", "warn"));
        assert!(has(&checks, "build_test_keys", "warn"));
    }

    #[test]
    fn ir_rejects_baseos() {
        let mut rec = record("IR");
        rec.fields.insert("baseos".into(), "BO1".into());
        assert!(has(&evaluate(&rec, None), "baseos_must_be_empty", "error"));
    }

    #[test]
    fn smr_requires_matching_baseos() {
        let mut rec = record("SMR");
        rec.fields.insert("baseos".into(), "BO1".into());
        let mut baseline = record("SMR");
        baseline.id = "r0".into();
        baseline.fields.insert("baseos".into(), "BO2".into());
        assert!(has(
            &evaluate(&rec, Some(&baseline)),
            "baseos_mismatch",
            "error"
        ));
    }

    #[test]
    fn expired_patch_blocks_and_short_window_warns() {
        let mut rec = record("IR");
        rec.fields.insert("patch".into(), "2026-01-01".into());
        assert!(has(&evaluate(&rec, None), "patch_expired", "error"));

        rec.fields.insert("patch".into(), "2026-09-01".into());
        assert!(has(&evaluate(&rec, None), "patch_expiring", "warn"));
    }

    #[test]
    fn patch_regression_blocks_and_mr_carry_over_is_allowed() {
        let current = record("MR");
        let mut baseline = record("IR");
        baseline.id = "r0".into();
        baseline.fields.insert("patch".into(), "2026-11-01".into());
        assert!(has(
            &evaluate(&current, Some(&baseline)),
            "patch_mr_exception",
            "pass"
        ));

        let mut older = current.clone();
        older.fields.insert("patch".into(), "2026-09-01".into());
        assert!(has(
            &evaluate(&older, Some(&baseline)),
            "patch_regression",
            "error"
        ));
    }

    #[test]
    fn lr_requires_first_api_to_match_sdk() {
        let mut rec = record("LR");
        rec.fields.insert("firstapi".into(), "34".into());
        assert!(has(&evaluate(&rec, None), "firstapi_mismatch", "error"));
    }

    #[test]
    fn missing_required_fields_block() {
        let mut rec = record("IR");
        rec.fields.insert("gms".into(), "(not set)".into());
        rec.fields.insert("fingerprint".into(), "(not set)".into());
        assert!(has_blocking(&evaluate(&rec, None)));
    }

    #[test]
    fn gemini_placement_requires_screen_1_or_2_for_all_gms_types() {
        use crate::self_test::{LauncherItem, LauncherLayout};

        let make_layout = |items: Vec<LauncherItem>| LauncherLayout {
            collected_at: "2026-11-25T00:00:00Z".into(),
            default_launcher: "com.android.launcher3/.Launcher".into(),
            launcher_package: "com.android.launcher3".into(),
            display_size: "1080x2340".into(),
            display_density: "440".into(),
            grid_columns: 4,
            grid_rows: 6,
            hotseat_count: 4,
            source: "dumpsys".into(),
            items,
            notes: vec![],
            overlay_resources: BTreeMap::new(),
        };
        let gemini_item = |container: &str, screen: i32| LauncherItem {
            id: "23".into(),
            container: container.into(),
            folder_id: None,
            screen,
            cell_x: 1,
            cell_y: 0,
            span_x: 1,
            span_y: 1,
            rank: 0,
            item_type: "app".into(),
            title: "Gemini".into(),
            package: "com.google.android.apps.bard".into(),
            component: "com.google.android.apps.bard/.BardEntryPointActivity".into(),
        };

        for ttype in ["IR", "MR", "SMR", "LR"] {
            let mut rec = record(ttype);
            rec.launcher_layout = Some(make_layout(vec![gemini_item("workspace", 1)]));
            assert!(has(&evaluate(&rec, None), "gemini_screen_ok", "pass"));
        }

        let mut wrong = record("IR");
        wrong.launcher_layout = Some(make_layout(vec![gemini_item("workspace", 2)]));
        assert!(has(&evaluate(&wrong, None), "gemini_screen_wrong", "warn"));

        let mut missing = record("MR");
        missing.launcher_layout = Some(make_layout(vec![LauncherItem {
            id: "1".into(),
            container: "workspace".into(),
            folder_id: None,
            screen: 0,
            cell_x: 0,
            cell_y: 0,
            span_x: 1,
            span_y: 1,
            rank: 0,
            item_type: "app".into(),
            title: "Clock".into(),
            package: "com.google.android.deskclock".into(),
            component: "com.google.android.deskclock/.DeskClock".into(),
        }]));
        assert!(has(
            &evaluate(&missing, None),
            "gemini_missing_from_launcher",
            "warn"
        ));
    }

    #[test]
    fn warns_when_user_build_fingerprint_stays_identical_across_versions() {
        let mut base = record("IR");
        base.fields.insert("build".into(), "V1.0.0".into());
        base.fields.insert("buildtype".into(), "user".into());
        base.fields.insert(
            "fingerprint".into(),
            "Brand/Product/Device:15/AP3A/100:user/release-keys".into(),
        );

        let mut same_fp = record("MR");
        same_fp.fields.insert("build".into(), "V1.1.0".into());
        same_fp.fields.insert("buildtype".into(), "user".into());
        same_fp.fields.insert(
            "fingerprint".into(),
            "Brand/Product/Device:15/AP3A/100:user/release-keys".into(),
        );
        assert!(has(
            &evaluate(&same_fp, Some(&base)),
            "fingerprint_unchanged_user_build",
            "warn"
        ));

        let mut changed_fp = same_fp.clone();
        changed_fp.fields.insert(
            "fingerprint".into(),
            "Brand/Product/Device:15/AP3A/101:user/release-keys".into(),
        );
        assert!(!has(
            &evaluate(&changed_fp, Some(&base)),
            "fingerprint_unchanged_user_build",
            "warn"
        ));

        let mut userdebug = same_fp;
        userdebug
            .fields
            .insert("buildtype".into(), "userdebug".into());
        assert!(!has(
            &evaluate(&userdebug, Some(&base)),
            "fingerprint_unchanged_user_build",
            "warn"
        ));
    }

    #[test]
    fn warns_when_user_build_has_debug_ramdisk_properties() {
        let mut rec = record("IR");
        rec.fields.insert("buildtype".into(), "user".into());
        rec.fields.insert("debuggable".into(), "1".into());
        rec.fields.insert("adb_secure".into(), "0".into());
        let checks = evaluate(&rec, None);
        assert!(has(&checks, "user_build_debug_ramdisk", "warn"));

        let mut clean = record("IR");
        clean.fields.insert("buildtype".into(), "user".into());
        clean.fields.insert("debuggable".into(), "0".into());
        clean.fields.insert("adb_secure".into(), "1".into());
        let clean_checks = evaluate(&clean, None);
        assert!(!has(&clean_checks, "user_build_debug_ramdisk", "warn"));
    }

    #[test]
    fn historical_build_date_mode_evaluates_patch_against_build_date_and_keeps_structural_checks() {
        let mut rec = record("IR");
        rec.fields.insert("patch".into(), "2024-06-05".into());
        rec.patch_reference = "2026-11-19".into();
        rec.build_date_utc = Some(1_718_409_600);
        assert!(has(&evaluate(&rec, None), "patch_expired", "error"));

        rec.evaluation_mode = "build_date".into();
        let checks = evaluate(&rec, None);
        assert!(has(&checks, "patch_valid", "pass"));
        assert!(!has(&checks, "patch_expired", "error"));
        let info = checks
            .iter()
            .find(|item| item.code == "historical_evaluation" && item.level == "info")
            .expect("historical_evaluation info check");
        assert_eq!(
            info.params.get("date").map(String::as_str),
            Some("2024-06-15")
        );
        assert!(
            info.params
                .get("detail")
                .is_some_and(|detail| detail.contains("reference only"))
        );
        assert_eq!(status(&checks), "pass");

        rec.fields.insert("baseos".into(), "UNEXPECTED".into());
        let structural = evaluate(&rec, None);
        assert!(has(&structural, "baseos_must_be_empty", "error"));
        assert_eq!(status(&structural), "error");
    }

    #[test]
    fn non_ascii_collected_at_never_panics_in_historical_reference_date() {
        let mut rec = record("IR");
        rec.build_date_utc = None;
        rec.collected_at = "2026年11月19日".into();
        rec.patch_reference = "2026-11-19".into();
        assert_eq!(
            historical_reference_date(&rec),
            NaiveDate::from_ymd_opt(2026, 11, 19).expect("valid date")
        );
    }

    #[test]
    fn smr_baseos_compares_against_baseline_fingerprint_and_flags_p0_regressions() {
        let mut base = record("IR");
        base.fields
            .insert("fingerprint".into(), "brand/dev/rel1".into());
        base.fields.insert("widevine_level".into(), "L1".into());

        let mut valid_smr = record("SMR");
        valid_smr
            .fields
            .insert("fingerprint".into(), "brand/dev/smr1".into());
        valid_smr
            .fields
            .insert("baseos".into(), "brand/dev/rel1".into());
        let valid_checks = evaluate(&valid_smr, Some(&base));
        assert!(has(&valid_checks, "baseos_matches_baseline", "pass"));

        let mut broken_smr = record("SMR");
        broken_smr
            .fields
            .insert("fingerprint".into(), "brand/dev/rel1".into());
        broken_smr
            .fields
            .insert("baseos".into(), "brand/dev/wrong".into());
        broken_smr
            .fields
            .insert("selinux".into(), "Permissive".into());
        broken_smr
            .fields
            .insert("verified_boot".into(), "orange".into());
        broken_smr.fields.insert("flash_locked".into(), "0".into());
        broken_smr
            .fields
            .insert("oem_unlock_allowed".into(), "1".into());
        broken_smr
            .fields
            .insert("widevine_level".into(), "L3".into());
        let broken_checks = evaluate(&broken_smr, Some(&base));
        let mismatch = broken_checks
            .iter()
            .find(|c| c.code == "baseos_mismatch")
            .unwrap();
        assert_eq!(
            mismatch.params.get("baseline").map(String::as_str),
            Some("brand/dev/rel1")
        );
        for expected in [
            "selinux_not_enforcing",
            "verified_boot_not_green",
            "bootloader_unlocked",
            "oem_unlock_enabled",
            "widevine_downgrade",
        ] {
            assert!(
                broken_checks.iter().any(|c| c.code == expected),
                "missing {expected}"
            );
        }
    }

    #[test]
    fn smr_flags_added_board_api_level_while_mr_allows_it() {
        let mut base = record("IR");
        base.cdd_props
            .insert("ro.vendor.api_level".into(), "33".into());
        base.cdd_props
            .insert("ro.sf.lcd_density".into(), "320".into());

        let mut smr = record("SMR");
        smr.fields.insert(
            "baseos".into(),
            "brand/model/dev:16/B1/1:user/release-keys".into(),
        );
        smr.cdd_props
            .insert("ro.vendor.api_level".into(), "33".into());
        smr.cdd_props
            .insert("ro.board.api_level".into(), "33".into());
        smr.cdd_props
            .insert("ro.sf.lcd_density".into(), "320".into());

        let smr_checks = evaluate(&smr, Some(&base));
        let api_err = smr_checks
            .iter()
            .find(|c| c.code == "smr_api_level_prop_changed")
            .unwrap();
        assert_eq!(api_err.level, "error");
        assert_eq!(
            api_err.params.get("prop").map(String::as_str),
            Some("ro.board.api_level")
        );
        assert_eq!(
            api_err.params.get("baseline").map(String::as_str),
            Some("(not set)")
        );
        assert_eq!(
            api_err.params.get("current").map(String::as_str),
            Some("33")
        );

        let mut mr = record("MR");
        mr.cdd_props = smr.cdd_props.clone();
        let mr_checks = evaluate(&mr, Some(&base));
        assert!(
            !mr_checks
                .iter()
                .any(|c| c.code == "smr_api_level_prop_changed")
        );
    }

    #[test]
    fn smr_checks_baseos_typo_features_packages_and_passes_when_frozen() {
        let mut base = record("IR");
        base.fields.insert(
            "fingerprint".into(),
            "DEMO/Demo_2_Max/Demo_2_Max:16/BP2A.250605.031.A3/253:user/release-keys".into(),
        );
        base.cdd_props
            .insert("ro.vendor.api_level".into(), "33".into());
        base.cdd_props
            .insert("ro.sf.lcd_density".into(), "320".into());
        base.features = vec!["android.hardware.camera".into()];
        base.packages = vec!["com.android.settings".into()];

        let mut clean_smr = record("SMR");
        clean_smr.fields.insert(
            "baseos".into(),
            "DEMO/Demo_2_Max/Demo_2_Max:16/BP2A.250605.031.A3/253:user/release-keys".into(),
        );
        clean_smr.cdd_props = base.cdd_props.clone();
        clean_smr.features = base.features.clone();
        clean_smr.packages = base.packages.clone();
        assert!(has(
            &evaluate(&clean_smr, Some(&base)),
            "smr_cdd_frozen_ok",
            "pass"
        ));

        let mut bad_smr = clean_smr.clone();
        bad_smr.fields.insert(
            "baseos".into(),
            "DEMO/Demo_2_Max/Demo_2_Max:16/BP2A.250605.031.A3/253:user/release-keyss".into(),
        );
        bad_smr
            .cdd_props
            .insert("ro.sf.lcd_density".into(), "360".into());
        bad_smr.features.push("android.hardware.nfc".into());
        bad_smr.packages.push("com.comm.sys.push".into());
        let bad_checks = evaluate(&bad_smr, Some(&base));
        assert!(has(&bad_checks, "baseos_format_invalid", "error"));
        assert!(has(&bad_checks, "smr_cdd_prop_changed", "error"));
        assert!(has(&bad_checks, "smr_features_changed", "error"));
        assert!(has(&bad_checks, "smr_packages_changed", "warn"));
        assert!(!bad_checks.iter().any(|c| c.code == "smr_cdd_frozen_ok"));
    }

    #[test]
    fn kernel_eol_reports_expired_expiring_and_valid() {
        let mut expired = record("SMR");
        expired.patch_reference = "2026-12-16".into();
        expired.cdd_props.insert(
            "cdd.kernel.release".into(),
            "5.15.185-android14-11-g1234".into(),
        );
        let expired_checks = evaluate(&expired, None);
        assert!(has(&expired_checks, "kernel_eol_expired", "error"));

        let mut expiring = record("SMR");
        expiring.patch_reference = "2026-12-16".into();
        expiring.cdd_props.insert(
            "cdd.kernel.release".into(),
            "6.1.145-android14-11-4k".into(),
        );
        let expiring_checks = evaluate(&expiring, None);
        let warn = expiring_checks
            .iter()
            .find(|c| c.code == "kernel_eol_expiring")
            .unwrap();
        assert_eq!(warn.level, "warn");
        assert_eq!(
            warn.params.get("eol").map(String::as_str),
            Some("2027-01-01")
        );
        assert_eq!(warn.params.get("remaining").map(String::as_str), Some("16"));

        let mut valid = record("MR");
        valid.patch_reference = "2026-12-16".into();
        valid.cdd_props.insert(
            "cdd.kernel.release".into(),
            "6.12.58-android16-0-gabcdef".into(),
        );
        let valid_checks = evaluate(&valid, None);
        assert!(has(&valid_checks, "kernel_eol_valid", "pass"));
    }

    #[test]
    fn flags_non_enforcing_selinux_as_error_on_user_and_warn_on_userdebug() {
        let mut user_rec = record("SMR");
        user_rec
            .cdd_props
            .insert("cdd.security.selinux".into(), "Permissive".into());
        let user_checks = evaluate(&user_rec, None);
        assert!(has(&user_checks, "selinux_not_enforcing", "error"));

        let mut debug_rec = record("SMR");
        debug_rec
            .fields
            .insert("buildtype".into(), "userdebug".into());
        debug_rec
            .cdd_props
            .insert("cdd.security.selinux".into(), "Permissive".into());
        let debug_checks = evaluate(&debug_rec, None);
        assert!(has(&debug_checks, "selinux_not_enforcing", "warn"));

        let mut ok_rec = record("SMR");
        ok_rec
            .cdd_props
            .insert("cdd.security.selinux".into(), "Enforcing".into());
        let ok_checks = evaluate(&ok_rec, None);
        assert!(!ok_checks.iter().any(|c| c.code == "selinux_not_enforcing"));
    }

    #[test]
    fn missing_or_unusual_build_is_never_reported_as_user() {
        for build in ["", "(not set)", "eng", "custom", "userdebug"] {
            let mut rec = record("IR");
            rec.fields.insert("buildtype".into(), build.into());
            let checks = evaluate(&rec, None);
            assert!(!has(&checks, "build_type_user", "pass"));
            if !present(build) {
                assert!(has(&checks, "build_type_missing", "warn"));
            }
        }
    }

    #[test]
    fn selinux_has_one_result_with_cdd_priority_and_legacy_fallback() {
        for (build, mode, level) in [
            ("user", "Permissive", "error"),
            ("user", "Disabled", "error"),
            ("userdebug", "Disabled", "warn"),
            ("eng", "Permissive", "warn"),
            ("user", "(not set)", "warn"),
            ("userdebug", "", "info"),
            ("user", "Enforcing", "pass"),
        ] {
            let mut rec = record("IR");
            rec.fields.insert("buildtype".into(), build.into());
            rec.fields.insert("selinux".into(), mode.into());
            for cdd in [false, true] {
                if cdd {
                    rec.cdd_props
                        .insert("cdd.security.selinux".into(), mode.into());
                }
                let checks = evaluate(&rec, None);
                let modes = checks
                    .iter()
                    .filter(|c| c.code.starts_with("selinux_"))
                    .collect::<Vec<_>>();
                assert_eq!(modes.len(), 1);
                assert_eq!(modes[0].level, level);
            }
        }
    }

    #[test]
    fn verity_mode_warns_when_not_enforcing_on_user_build() {
        let mut rec = record("SMR");
        rec.cdd_props
            .insert("ro.boot.veritymode".into(), "logging".into());
        let checks = evaluate(&rec, None);
        assert!(has(&checks, "verity_not_enforcing", "warn"));

        let mut ok = record("SMR");
        ok.cdd_props
            .insert("ro.boot.veritymode".into(), "enforcing".into());
        let ok_checks = evaluate(&ok, None);
        assert!(!ok_checks.iter().any(|c| c.code == "verity_not_enforcing"));
    }

    #[test]
    fn non_api_ro_board_props_do_not_trigger_api_level_smr_error() {
        let mut base = record("MR");
        base.cdd_props
            .insert("ro.board.hw_rev".into(), "EVT1".into());
        let mut cur = record("SMR");
        cur.cdd_props
            .insert("ro.board.hw_rev".into(), "DVT1".into());
        let checks = evaluate(&cur, Some(&base));
        assert!(
            !checks
                .iter()
                .any(|c| c.code == "smr_api_level_prop_changed")
        );
    }

    #[test]
    fn uncatalogued_newer_minor_kernel_reports_branch_reference_eol() {
        let mut rec = record("SMR");
        rec.patch_reference = "2026-12-17".into();
        rec.cdd_props.insert(
            "cdd.kernel.release".into(),
            "5.15.206-android13-8-00017-g91eb7ccd3875-ab15936213".into(),
        );
        let checks = evaluate(&rec, None);
        assert!(has(&checks, "kernel_eol_branch_ref", "pass"));
        assert!(!checks.iter().any(|c| c.code == "kernel_eol_valid"));
    }

    #[test]
    fn unknown_kmi_is_never_a_compatibility_pass() {
        for (old, new) in [
            ("6.1.50-vendorA", "6.1.51-vendorB"),
            ("6.1.50-android14-1", "6.1.51-android14"),
            ("unknown", "6.1.51"),
        ] {
            let mut base = record("MR");
            let mut current = record("SMR");
            base.cdd_props
                .insert("cdd.kernel.release".into(), old.into());
            current
                .cdd_props
                .insert("cdd.kernel.release".into(), new.into());
            let checks = evaluate(&current, Some(&base));
            assert!(has(&checks, "smr_kernel_kmi_unknown", "warn"));
            assert!(!has(&checks, "smr_kernel_kmi_compatible", "pass"));
            assert!(!has(&checks, "smr_cdd_frozen_ok", "pass"));
        }
    }

    #[test]
    fn smr_kernel_upgrade_within_same_kmi_passes_and_cross_kmi_or_regression_blocks() {
        let mut base = record("MR");
        base.cdd_props.insert(
            "cdd.kernel.release".into(),
            "5.15.185-android13-8-gcbd446aedda5-dirty-ab72".into(),
        );

        let mut same_kmi = record("SMR");
        same_kmi.cdd_props.insert(
            "cdd.kernel.release".into(),
            "5.15.206-android13-8-00017-g91eb7ccd3875-ab15936213".into(),
        );
        let ok_checks = evaluate(&same_kmi, Some(&base));
        assert!(has(&ok_checks, "smr_kernel_kmi_compatible", "pass"));
        assert!(!ok_checks.iter().any(|c| c.code == "smr_cdd_prop_changed"));
        assert!(!ok_checks.iter().any(|c| c.code == "smr_kernel_kmi_changed"));

        let mut cross_kmi = record("SMR");
        cross_kmi.cdd_props.insert(
            "cdd.kernel.release".into(),
            "5.15.206-android13-9-g1234567890-ab999".into(),
        );
        assert!(has(
            &evaluate(&cross_kmi, Some(&base)),
            "smr_kernel_kmi_changed",
            "error"
        ));

        let mut regressed = record("SMR");
        regressed.cdd_props.insert(
            "cdd.kernel.release".into(),
            "5.15.178-android13-8-g1234567890-ab111".into(),
        );
        assert!(has(
            &evaluate(&regressed, Some(&base)),
            "smr_kernel_regression",
            "error"
        ));
    }

    #[test]
    fn mainline_checks_regression_gms_alignment_and_missing_without_smr_false_positive() {
        let mut base = record("MR");
        base.cdd_props
            .insert("cdd.mainline.version".into(), "2026-10-01S+".into());

        let mut smr_old_same = record("SMR");
        smr_old_same.fields.insert("gms".into(), "16_202612".into());
        smr_old_same
            .cdd_props
            .insert("cdd.mainline.version".into(), "2026-10-01S+".into());
        let smr_ok = evaluate(&smr_old_same, Some(&base));
        assert!(!smr_ok.iter().any(|c| c.code == "mainline_regression"));
        assert!(
            !smr_ok
                .iter()
                .any(|c| c.code == "mainline_behind_gms_version")
        );

        let mut smr_regressed = record("SMR");
        smr_regressed
            .cdd_props
            .insert("cdd.mainline.version".into(), "2026-08-01S+".into());
        assert!(has(
            &evaluate(&smr_regressed, Some(&base)),
            "mainline_regression",
            "error"
        ));

        let mut mr_lagging = record("MR");
        mr_lagging.fields.insert("gms".into(), "16_202608".into());
        mr_lagging
            .cdd_props
            .insert("cdd.mainline.version".into(), "2026-05-01S+".into());
        let lag_checks = evaluate(&mr_lagging, None);
        let warn = lag_checks
            .iter()
            .find(|c| c.code == "mainline_behind_gms_version")
            .unwrap();
        assert_eq!(warn.level, "warn");
        assert_eq!(warn.params.get("months").map(String::as_str), Some("3"));

        let mut ir_aligned = record("IR");
        ir_aligned.fields.insert("gms".into(), "16_202608".into());
        ir_aligned
            .cdd_props
            .insert("cdd.mainline.version".into(), "2026-07-01S+".into());
        assert!(has(
            &evaluate(&ir_aligned, None),
            "mainline_aligned",
            "pass"
        ));

        let mut ir_missing = record("IR");
        ir_missing.fields.insert("android".into(), "16".into());
        ir_missing
            .cdd_props
            .insert("cdd.apex.count".into(), "35".into());
        assert!(has(
            &evaluate(&ir_missing, None),
            "mainline_missing",
            "warn"
        ));
    }

    #[test]
    fn mada_patch_expiry_uses_month_plus_two_month_end() {
        assert_eq!(
            mada_patch_expiry(NaiveDate::from_ymd_opt(2026, 9, 5).unwrap()),
            NaiveDate::from_ymd_opt(2026, 11, 30)
        );
        assert_eq!(
            mada_patch_expiry(NaiveDate::from_ymd_opt(2026, 10, 5).unwrap()),
            NaiveDate::from_ymd_opt(2026, 12, 31)
        );
        assert_eq!(
            mada_patch_expiry(NaiveDate::from_ymd_opt(2026, 11, 5).unwrap()),
            NaiveDate::from_ymd_opt(2027, 1, 31)
        );
        assert_eq!(
            mada_patch_expiry(NaiveDate::from_ymd_opt(2026, 12, 5).unwrap()),
            NaiveDate::from_ymd_opt(2027, 2, 28)
        );
        assert_eq!(
            mada_patch_expiry(NaiveDate::from_ymd_opt(2027, 12, 5).unwrap()),
            NaiveDate::from_ymd_opt(2028, 2, 29)
        );
    }

    #[test]
    fn mada_28_day_grace_period_and_lock_boundaries() {
        let mut rec = record("IR");
        rec.fields.insert("patch".into(), "2026-10-05".into());
        assert_eq!(patch_expiry(&rec), NaiveDate::from_ymd_opt(2026, 12, 31));
        assert_eq!(
            patch_mada_lock_date(&rec),
            NaiveDate::from_ymd_opt(2027, 1, 28)
        );

        rec.patch_reference = "2026-11-30".into();
        assert!(has(&evaluate(&rec, None), "patch_valid", "pass"));

        rec.patch_reference = "2026-12-31".into();
        let on_expiry = evaluate(&rec, None);
        let expiring = on_expiry
            .iter()
            .find(|c| c.code == "patch_expiring")
            .expect("patch_expiring on expiry day");
        assert_eq!(expiring.level, "warn");
        assert_eq!(
            expiring.params.get("remaining").map(String::as_str),
            Some("0")
        );
        assert_eq!(
            expiring.params.get("lock_date").map(String::as_str),
            Some("2027-01-28")
        );

        rec.patch_reference = "2027-01-01".into();
        let grace_start = evaluate(&rec, None);
        let grace = grace_start
            .iter()
            .find(|c| c.code == "patch_mada_grace")
            .expect("patch_mada_grace on day after expiry");
        assert_eq!(grace.level, "warn");
        assert_eq!(
            grace.params.get("grace_remaining").map(String::as_str),
            Some("27")
        );
        assert_eq!(grace.params.get("overdue").map(String::as_str), Some("1"));

        rec.patch_reference = "2027-01-28".into();
        let grace_last = evaluate(&rec, None);
        let last = grace_last
            .iter()
            .find(|c| c.code == "patch_mada_grace")
            .expect("patch_mada_grace on lock date");
        assert_eq!(last.level, "warn");
        assert_eq!(
            last.params.get("grace_remaining").map(String::as_str),
            Some("0")
        );

        rec.patch_reference = "2027-01-29".into();
        let locked = evaluate(&rec, None);
        let expired = locked
            .iter()
            .find(|c| c.code == "patch_expired")
            .expect("patch_expired day after MADA lock");
        assert_eq!(expired.level, "error");
        assert_eq!(
            expired.params.get("lock_date").map(String::as_str),
            Some("2027-01-28")
        );
    }

    #[test]
    fn not_applicable_mada_scope_omits_lock_date_and_grace_period() {
        let mut rec = record("SMR");
        rec.fields.insert("patch".into(), "2026-10-05".into());
        rec.patch_reference = "2027-01-05".into();
        rec.mada_lock_scope = "not_applicable".into();
        let checks = evaluate(&rec, None);
        let expired = checks
            .iter()
            .find(|c| c.code == "patch_expired")
            .expect("patch_expired immediately after expiry when not MADA-locked");
        assert_eq!(expired.level, "error");
        assert!(!expired.params.contains_key("lock_date"));
        assert_eq!(
            expired.params.get("mada_scope").map(String::as_str),
            Some("not_applicable")
        );
        assert!(!checks.iter().any(|c| c.code == "patch_mada_grace"));
    }
}
