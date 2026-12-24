use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::checks::parse_date;
use crate::self_test::{SelfTestCheck, SelfTestRecord};

pub const BUNDLED_COMMON_CHECKS_JSON: &str = include_str!("../data/gms-common-checks.json");
pub const COMMON_CHECKS_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CommonChecksFile {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub rules: Vec<CommonCheckRule>,
}

fn default_schema_version() -> u32 {
    COMMON_CHECKS_SCHEMA_VERSION
}

impl Default for CommonChecksFile {
    fn default() -> Self {
        Self {
            schema_version: COMMON_CHECKS_SCHEMA_VERSION,
            updated_at: String::new(),
            rules: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CommonCheckRule {
    pub id: String,
    #[serde(default)]
    pub test_types: Vec<String>,
    #[serde(default)]
    pub android_versions: Vec<u32>,
    #[serde(default)]
    pub soc_vendors: Vec<String>,
    #[serde(default)]
    pub tool_version: String,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default = "default_severity")]
    pub severity: String,
    #[serde(default)]
    pub device_check: Option<DeviceCheck>,
    #[serde(default)]
    pub repo: String,
    #[serde(default)]
    pub change_id: String,
    #[serde(default)]
    pub reference_change: String,
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub note: String,
}

fn default_status() -> String {
    "active".into()
}

fn default_severity() -> String {
    "warn".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DeviceCheck {
    MinWidevineBuild { value: String },
    MinPatch { value: String },
    MinVendorPatch { value: String },
    PropEquals { key: String, value: String },
    PackagePresent { package: String },
    FeaturePresent { feature: String },
    ManualNote,
}

pub fn parse_json(raw: &str) -> Result<CommonChecksFile, String> {
    let parsed: CommonChecksFile =
        serde_json::from_str(raw).map_err(|e| format!("Invalid common checks JSON: {e}"))?;
    if parsed.schema_version != COMMON_CHECKS_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported common checks schema_version: {} (expected {COMMON_CHECKS_SCHEMA_VERSION})",
            parsed.schema_version
        ));
    }
    for rule in &parsed.rules {
        if rule.id.trim().is_empty() {
            return Err("Common check rule is missing a non-empty 'id'.".into());
        }
    }
    Ok(parsed)
}

pub fn bundled() -> &'static CommonChecksFile {
    static BUNDLED: OnceLock<CommonChecksFile> = OnceLock::new();
    BUNDLED.get_or_init(|| parse_json(BUNDLED_COMMON_CHECKS_JSON).unwrap_or_default())
}

pub fn load_from_path(path: &Path) -> Result<CommonChecksFile, String> {
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("Failed to read common checks file {}: {e}", path.display()))?;
    parse_json(&raw)
}

/// Merge layers in priority order: bundled < cache < local.
/// Rules with the same `id` are overridden by higher-priority layers.
pub fn load_merged(
    cache_path: Option<&Path>,
    local_path: Option<&Path>,
) -> Result<CommonChecksFile, String> {
    let mut merged: BTreeMap<String, CommonCheckRule> = BTreeMap::new();
    let mut updated_at = bundled().updated_at.clone();

    for rule in &bundled().rules {
        merged.insert(rule.id.clone(), rule.clone());
    }

    if let Some(path) = cache_path
        && path.is_file()
        && let Ok(cached) = load_from_path(path)
    {
        if !cached.updated_at.is_empty() {
            updated_at = cached.updated_at;
        }
        for rule in cached.rules {
            merged.insert(rule.id.clone(), rule);
        }
    }

    if let Some(path) = local_path {
        let local = load_from_path(path)?;
        if !local.updated_at.is_empty() {
            updated_at = local.updated_at;
        }
        for rule in local.rules {
            merged.insert(rule.id.clone(), rule);
        }
    }

    Ok(CommonChecksFile {
        schema_version: COMMON_CHECKS_SCHEMA_VERSION,
        updated_at,
        rules: merged.into_values().collect(),
    })
}

fn rule_level(severity: &str) -> &'static str {
    match severity.trim().to_ascii_lowercase().as_str() {
        "error" | "fail" | "block" => "error",
        _ => "warn",
    }
}

fn android_major(record: &SelfTestRecord) -> Option<u32> {
    let raw = record.fields.get("android")?.trim();
    raw.split('.').next()?.trim().parse::<u32>().ok()
}

pub fn rule_applies(rule: &CommonCheckRule, record: &SelfTestRecord) -> bool {
    if !rule.status.eq_ignore_ascii_case("active") {
        return false;
    }
    if !rule.test_types.is_empty() {
        let tt = record.test_type.trim();
        if tt.is_empty()
            || !rule
                .test_types
                .iter()
                .any(|item| item.eq_ignore_ascii_case(tt))
        {
            return false;
        }
    }
    if !rule.android_versions.is_empty() {
        match android_major(record) {
            Some(ver) if rule.android_versions.contains(&ver) => {}
            _ => return false,
        }
    }
    if !rule.soc_vendors.is_empty() {
        let vendor = record
            .fields
            .get("soc_vendor")
            .map(String::as_str)
            .unwrap_or("")
            .trim();
        if vendor.is_empty()
            || !rule.soc_vendors.iter().any(|item| {
                vendor
                    .to_ascii_lowercase()
                    .contains(&item.to_ascii_lowercase())
            })
        {
            return false;
        }
    }
    true
}

/// Extract a Widevine build string like `AV1A.251022.001` from arbitrary DRM text.
pub fn extract_widevine_build(text: &str) -> Option<String> {
    for token in text.split(|c: char| !c.is_ascii_alphanumeric() && c != '.') {
        let trimmed = token.trim_matches('.');
        if is_widevine_build_id(trimmed) {
            return Some(trimmed.to_ascii_uppercase());
        }
    }
    None
}

fn is_widevine_build_id(token: &str) -> bool {
    let mut parts = token.split('.');
    let (Some(prefix), Some(date), Some(seq), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    prefix.len() == 4
        && prefix.chars().all(|c| c.is_ascii_alphanumeric())
        && prefix.starts_with("AV")
        && date.len() == 6
        && date.chars().all(|c| c.is_ascii_digit())
        && seq.len() == 3
        && seq.chars().all(|c| c.is_ascii_digit())
}

fn parse_widevine_build_tuple(build: &str) -> Option<(u32, u32)> {
    let trimmed = build.trim();
    if !is_widevine_build_id(trimmed) {
        return None;
    }
    let mut parts = trimmed.split('.');
    let _prefix = parts.next()?;
    let date = parts.next()?.parse::<u32>().ok()?;
    let seq = parts.next()?.parse::<u32>().ok()?;
    Some((date, seq))
}

fn record_widevine_build(record: &SelfTestRecord) -> Option<String> {
    for key in ["widevine_build", "widevine_version"] {
        if let Some(val) = record.fields.get(key)
            && let Some(found) = extract_widevine_build(val)
        {
            return Some(found);
        }
    }
    for line in &record.drm_facts {
        if line.to_ascii_lowercase().contains("widevine")
            && let Some(found) = extract_widevine_build(line)
        {
            return Some(found);
        }
    }
    for section in &record.drm_sections {
        if !section.name.to_ascii_lowercase().contains("widevine") {
            continue;
        }
        for line in &section.lines {
            if let Some(found) = extract_widevine_build(line) {
                return Some(found);
            }
        }
    }
    None
}

fn make_check(
    rule: &CommonCheckRule,
    level: &str,
    code: &str,
    actual: &str,
    expected: &str,
) -> SelfTestCheck {
    let mut params = BTreeMap::new();
    params.insert("id".into(), rule.id.clone());
    if !rule.tool_version.is_empty() {
        params.insert("tool_version".into(), rule.tool_version.clone());
    }
    if !actual.is_empty() {
        params.insert("actual".into(), actual.into());
    }
    if !expected.is_empty() {
        params.insert("expected".into(), expected.into());
    }
    if !rule.repo.is_empty() {
        params.insert("repo".into(), rule.repo.clone());
    }
    if !rule.reference_change.is_empty() {
        params.insert("reference_change".into(), rule.reference_change.clone());
    }
    if !rule.owner.is_empty() {
        params.insert("owner".into(), rule.owner.clone());
    }
    if !rule.note.is_empty() {
        params.insert("note".into(), rule.note.clone());
    }
    SelfTestCheck {
        level: level.into(),
        code: code.into(),
        params,
    }
}

pub fn evaluate(
    record: &SelfTestRecord,
    rules: &CommonChecksFile,
    change_ids: Option<&[String]>,
) -> Vec<SelfTestCheck> {
    let mut checks = Vec::new();
    for rule in &rules.rules {
        if !rule_applies(rule, record) {
            continue;
        }

        // 1. Optional Change-Id presence check (when caller supplies a change list / ReleaseNote)
        if !rule.change_id.is_empty()
            && let Some(ids) = change_ids
        {
            let found = ids
                .iter()
                .any(|id| id.trim().eq_ignore_ascii_case(rule.change_id.trim()));
            if found {
                checks.push(make_check(
                    rule,
                    "pass",
                    "common_check_pass",
                    rule.change_id.trim(),
                    rule.change_id.trim(),
                ));
                continue;
            }
            checks.push(make_check(
                rule,
                rule_level(&rule.severity),
                "common_check_missing_change",
                "missing",
                rule.change_id.trim(),
            ));
            continue;
        }

        // 2. Device snapshot check
        let Some(ref dc) = rule.device_check else {
            checks.push(make_check(rule, "warn", "common_check_manual", "", ""));
            continue;
        };

        match dc {
            DeviceCheck::MinWidevineBuild { value } => {
                let Some(min_tuple) = parse_widevine_build_tuple(value) else {
                    checks.push(make_check(rule, "warn", "common_check_manual", "", value));
                    continue;
                };
                match record_widevine_build(record) {
                    Some(actual) => match parse_widevine_build_tuple(&actual) {
                        Some(act_tuple) if act_tuple >= min_tuple => {
                            checks.push(make_check(
                                rule,
                                "pass",
                                "common_check_pass",
                                &actual,
                                value,
                            ));
                        }
                        _ => {
                            checks.push(make_check(
                                rule,
                                rule_level(&rule.severity),
                                "common_check_fail",
                                &actual,
                                value,
                            ));
                        }
                    },
                    None => {
                        checks.push(make_check(
                            rule,
                            "warn",
                            "common_check_unavailable",
                            "unknown",
                            value,
                        ));
                    }
                }
            }
            DeviceCheck::MinPatch { value } => {
                let actual = record
                    .fields
                    .get("patch")
                    .map(String::as_str)
                    .unwrap_or("")
                    .trim();
                match (parse_date(actual), parse_date(value)) {
                    (Some(act), Some(min)) if act >= min => {
                        checks.push(make_check(rule, "pass", "common_check_pass", actual, value));
                    }
                    (Some(_), Some(_)) => {
                        checks.push(make_check(
                            rule,
                            rule_level(&rule.severity),
                            "common_check_fail",
                            actual,
                            value,
                        ));
                    }
                    _ => {
                        checks.push(make_check(
                            rule,
                            "warn",
                            "common_check_unavailable",
                            actual,
                            value,
                        ));
                    }
                }
            }
            DeviceCheck::MinVendorPatch { value } => {
                let actual = record
                    .fields
                    .get("vpatch")
                    .map(String::as_str)
                    .unwrap_or("")
                    .trim();
                match (parse_date(actual), parse_date(value)) {
                    (Some(act), Some(min)) if act >= min => {
                        checks.push(make_check(rule, "pass", "common_check_pass", actual, value));
                    }
                    (Some(_), Some(_)) => {
                        checks.push(make_check(
                            rule,
                            rule_level(&rule.severity),
                            "common_check_fail",
                            actual,
                            value,
                        ));
                    }
                    _ => {
                        checks.push(make_check(
                            rule,
                            "warn",
                            "common_check_unavailable",
                            actual,
                            value,
                        ));
                    }
                }
            }
            DeviceCheck::PropEquals { key, value } => {
                let actual = record
                    .fields
                    .get(key)
                    .or_else(|| record.cdd_props.get(key))
                    .map(String::as_str)
                    .unwrap_or("")
                    .trim();
                if actual == value.trim() {
                    checks.push(make_check(rule, "pass", "common_check_pass", actual, value));
                } else {
                    checks.push(make_check(
                        rule,
                        rule_level(&rule.severity),
                        "common_check_fail",
                        actual,
                        value,
                    ));
                }
            }
            DeviceCheck::PackagePresent { package } => {
                let found = record
                    .packages
                    .iter()
                    .any(|p| p.trim().eq_ignore_ascii_case(package.trim()));
                if found {
                    checks.push(make_check(
                        rule,
                        "pass",
                        "common_check_pass",
                        package,
                        package,
                    ));
                } else {
                    checks.push(make_check(
                        rule,
                        rule_level(&rule.severity),
                        "common_check_fail",
                        "missing",
                        package,
                    ));
                }
            }
            DeviceCheck::FeaturePresent { feature } => {
                let found = record
                    .features
                    .iter()
                    .any(|f| f.trim().eq_ignore_ascii_case(feature.trim()));
                if found {
                    checks.push(make_check(
                        rule,
                        "pass",
                        "common_check_pass",
                        feature,
                        feature,
                    ));
                } else {
                    checks.push(make_check(
                        rule,
                        rule_level(&rule.severity),
                        "common_check_fail",
                        "missing",
                        feature,
                    ));
                }
            }
            DeviceCheck::ManualNote => {
                checks.push(make_check(rule, "warn", "common_check_manual", "", ""));
            }
        }
    }
    checks
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::self_test::DrmSection;

    fn sample_record(test_type: &str, android: &str) -> SelfTestRecord {
        let mut fields = BTreeMap::new();
        fields.insert("android".into(), android.into());
        fields.insert("soc_vendor".into(), "MediaTek".into());
        SelfTestRecord {
            id: "test-1".into(),
            collected_at: "2026-12-23T00:00:00+08:00".into(),
            name: "test".into(),
            serial: "SER".into(),
            adb_path: "adb".into(),
            adb_version: "1".into(),
            note: String::new(),
            test_type: test_type.into(),
            tags: Vec::new(),
            model_code: String::new(),
            ota_version: String::new(),
            verdict: "pending".into(),
            baseline_id: String::new(),
            locked_baseline: false,
            evaluation_mode: String::new(),
            mada_lock_scope: String::new(),
            build_date_utc: None,
            patch_reference: "2026-12-23".into(),
            patch_valid_days: 90,
            rules_version: crate::checks::CHECK_RULES_VERSION,
            fields,
            cdd_props: BTreeMap::new(),
            drm_facts: Vec::new(),
            drm_sections: Vec::new(),
            packages: Vec::new(),
            features: Vec::new(),
            launcher_layout: None,
            hardware: None,
            preflight: None,
            review: Default::default(),
            checks: Vec::new(),
            artifacts: Default::default(),
        }
    }

    #[test]
    fn bundled_json_parses_cleanly() {
        let file = bundled();
        assert_eq!(file.schema_version, 1);
        assert!(!file.rules.is_empty());
    }

    #[test]
    fn widevine_build_check_pass_fail_and_unavailable() {
        let rules = bundled();

        let mut failing = sample_record("MR", "16");
        failing.drm_sections.push(DrmSection {
            name: "widevine".into(),
            lines: vec!["build_number: AV1A.250627.001".into()],
        });
        let res = evaluate(&failing, rules, None);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].level, "error");
        assert_eq!(res[0].code, "common_check_fail");
        assert_eq!(
            res[0].params.get("actual").map(String::as_str),
            Some("AV1A.250627.001")
        );

        let mut passing = sample_record("MR", "16");
        passing
            .fields
            .insert("widevine_build".into(), "AV1A.251022.001".into());
        let res = evaluate(&passing, rules, None);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].level, "pass");
        assert_eq!(res[0].code, "common_check_pass");

        let missing = sample_record("MR", "16");
        let res = evaluate(&missing, rules, None);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].level, "warn");
        assert_eq!(res[0].code, "common_check_unavailable");

        let smr = sample_record("SMR", "16");
        assert!(evaluate(&smr, rules, None).is_empty());
    }

    #[test]
    fn change_id_match_overrides_device_check_when_provided() {
        let rules = parse_json(
            r#"{
              "schema_version": 1,
              "rules": [{
                "id": "ISSUE-001",
                "test_types": ["MR"],
                "android_versions": [16],
                "status": "active",
                "severity": "error",
                "change_id": "I0000000000000000000000000000000000000001",
                "reference_change": "12345"
              }]
            }"#,
        )
        .unwrap();
        let rec = sample_record("MR", "16");
        let miss = evaluate(&rec, &rules, Some(&[]));
        assert_eq!(miss[0].code, "common_check_missing_change");
        assert_eq!(miss[0].level, "error");

        let hit = evaluate(
            &rec,
            &rules,
            Some(&["I0000000000000000000000000000000000000001".into()]),
        );
        assert_eq!(hit[0].code, "common_check_pass");
        assert_eq!(hit[0].level, "pass");
    }

    #[test]
    fn load_merged_overrides_by_id() {
        let tmp = std::env::temp_dir().join(format!(
            "spm-common-checks-test-{}.json",
            std::process::id()
        ));
        fs::write(
            &tmp,
            r#"{
              "schema_version": 1,
              "rules": [{
                "id": "gts-14r3-widevine-min-build",
                "status": "retired"
              }]
            }"#,
        )
        .unwrap();
        let merged = load_merged(None, Some(&tmp)).unwrap();
        let _ = fs::remove_file(&tmp);
        let rule = merged
            .rules
            .iter()
            .find(|r| r.id == "gts-14r3-widevine-min-build")
            .unwrap();
        assert_eq!(rule.status, "retired");
    }
}
