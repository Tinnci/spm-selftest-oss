use std::collections::BTreeMap;

use super::*;

pub struct FieldSpec {
    pub id: &'static str,
    pub keys: &'static [&'static str],
    pub stem_hints: &'static [&'static str],
}

pub struct UnmappedPropCandidate {
    pub field: String,
    pub candidates: Vec<String>,
}

pub const FIELD_SPECS: &[FieldSpec] = &[
    FieldSpec {
        id: "build",
        keys: &[
            "ro.build.display.id",
            "ro.build.version.incremental",
            "ro.build.id",
        ],
        stem_hints: &[],
    },
    FieldSpec {
        id: "buildtype",
        keys: &["ro.build.type"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "tags",
        keys: &["ro.build.tags"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "debuggable",
        keys: &["ro.debuggable"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "adb_secure",
        keys: &["ro.adb.secure"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "android",
        keys: &["ro.build.version.release"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "sdk",
        keys: &["ro.build.version.sdk"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "firstapi",
        keys: &[
            "ro.product.first_api_level",
            "ro.board.first_api_level",
            "ro.vendor.build.version.sdk",
        ],
        stem_hints: &["first_api_level"],
    },
    FieldSpec {
        id: "board_api_level",
        keys: &[
            "ro.board.api_level",
            "ro.board.first_api_level",
            "ro.vendor.api_level",
        ],
        stem_hints: &["board.api_level", "vendor.api_level"],
    },
    FieldSpec {
        id: "baseband",
        keys: &[
            "gsm.version.baseband",
            "ro.build.expect.baseband",
            "ro.vendor.build.version.baseband",
            "ro.baseband",
            "ro.boot.baseband",
        ],
        stem_hints: &["baseband"],
    },
    FieldSpec {
        id: "gms",
        keys: &["ro.com.google.gmsversion"],
        stem_hints: &["gmsversion"],
    },
    FieldSpec {
        id: "patch",
        keys: &["ro.build.version.security_patch"],
        stem_hints: &["build.version.security_patch"],
    },
    FieldSpec {
        id: "vpatch",
        keys: &[
            "ro.vendor.build.security_patch",
            "ro.vendor.build.version.security_patch",
        ],
        stem_hints: &[
            "vendor.build.security_patch",
            "vendor.build.version.security_patch",
        ],
    },
    FieldSpec {
        id: "bpatch",
        keys: &[
            "ro.bootimage.build.security_patch",
            "ro.boot.build.security_patch",
            "ro.boot.security_patch",
            "ro.boot.vbmeta.security_patch",
        ],
        stem_hints: &["bootimage.build.security_patch", "boot.security_patch"],
    },
    FieldSpec {
        id: "fingerprint",
        keys: &["ro.build.fingerprint", "ro.system.build.fingerprint"],
        stem_hints: &["build.fingerprint"],
    },
    FieldSpec {
        id: "vfingerprint",
        keys: &["ro.vendor.build.fingerprint"],
        stem_hints: &["vendor.build.fingerprint"],
    },
    FieldSpec {
        id: "baseos",
        keys: &[
            "ro.build.version.base_os",
            "ro.vendor.build.version.base_os",
        ],
        stem_hints: &[],
    },
    FieldSpec {
        id: "vendor",
        keys: &["ro.vendor.build.version.incremental", "ro.vendor.build.id"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "verified_boot",
        keys: &["ro.boot.verifiedbootstate"],
        stem_hints: &["verifiedboot"],
    },
    FieldSpec {
        id: "flash_locked",
        keys: &["ro.boot.flash.locked"],
        stem_hints: &["flash.locked"],
    },
    FieldSpec {
        id: "vbmeta_state",
        keys: &["ro.boot.vbmeta.device_state"],
        stem_hints: &["vbmeta.device_state"],
    },
    FieldSpec {
        id: "oem_unlock_allowed",
        keys: &["sys.oem_unlock_allowed"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "model",
        keys: &["ro.product.model", "ro.product.vendor.model"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "device",
        keys: &["ro.product.device"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "manufacturer",
        keys: &["ro.product.manufacturer"],
        stem_hints: &[],
    },
    FieldSpec {
        id: "builddate",
        keys: &["ro.build.date"],
        stem_hints: &[],
    },
];

pub fn parse_getprop_map(raw: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let mut pending_key: Option<String> = None;
    let mut pending_val = String::new();

    for line in raw.lines() {
        let trimmed_end = line.trim_end_matches('\r');
        if let Some(key) = pending_key.take() {
            if let Some(prefix) = trimmed_end.strip_suffix(']') {
                pending_val.push('\n');
                pending_val.push_str(prefix);
                map.insert(key, std::mem::take(&mut pending_val));
            } else {
                pending_val.push('\n');
                pending_val.push_str(trimmed_end);
                pending_key = Some(key);
            }
            continue;
        }

        let trimmed = trimmed_end.trim();
        if let Some(rest) = trimmed.strip_prefix('[')
            && let Some((key, val_part)) = rest.split_once("]:")
        {
            let val_trimmed = val_part.trim_start();
            if let Some(after_open) = val_trimmed.strip_prefix('[') {
                if let Some(inner) = after_open.strip_suffix(']') {
                    map.insert(key.to_owned(), inner.to_owned());
                } else {
                    pending_key = Some(key.to_owned());
                    pending_val.clear();
                    pending_val.push_str(after_open);
                }
            }
        }
    }
    map
}

pub fn extract_key_fields(props: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for spec in FIELD_SPECS {
        let val = spec
            .keys
            .iter()
            .find_map(|k| {
                props
                    .get(*k)
                    .map(|v| v.trim())
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| "(not set)".to_owned());
        out.insert(spec.id.to_owned(), val);
    }

    let (soc_vendor, soc_model) = crate::soc::from_props(props);
    out.insert("soc_vendor".to_owned(), soc_vendor);
    out.insert("soc_model".to_owned(), soc_model);
    out
}

pub const CDD_EXACT_PROPS: &[&str] = &[
    "ro.board.api_level",
    "ro.board.first_api_level",
    "ro.vendor.api_level",
    "ro.product.first_api_level",
    "ro.build.version.sdk",
    "ro.build.version.release",
    "ro.build.version.codename",
    "ro.build.version.preview_sdk",
    "ro.build.version.media_performance_class",
    "ro.vndk.version",
    "ro.product.vndk.version",
    "ro.vendor.build.version.sdk",
    "ro.vendor.build.version.release",
    "ro.odm.build.version.sdk",
    "ro.treble.enabled",
    "ro.config.low_ram",
    "ro.build.characteristics",
    "ro.com.google.gmsversion",
    "ro.com.google.clientidbase",
    "ro.soc.manufacturer",
    "ro.soc.model",
    "ro.product.brand",
    "ro.product.model",
    "ro.product.device",
    "ro.product.name",
    "ro.product.manufacturer",
    "ro.product.system.brand",
    "ro.product.system.device",
    "ro.product.system.manufacturer",
    "ro.product.system.model",
    "ro.product.system.name",
    "ro.product.vendor.brand",
    "ro.product.vendor.device",
    "ro.product.vendor.manufacturer",
    "ro.product.vendor.model",
    "ro.product.vendor.name",
    "ro.product.odm.brand",
    "ro.product.odm.device",
    "ro.product.odm.manufacturer",
    "ro.product.odm.model",
    "ro.product.odm.name",
    "ro.product.product.brand",
    "ro.product.product.device",
    "ro.product.product.manufacturer",
    "ro.product.product.model",
    "ro.product.product.name",
    "ro.product.system_ext.brand",
    "ro.product.system_ext.device",
    "ro.product.system_ext.manufacturer",
    "ro.product.system_ext.model",
    "ro.product.system_ext.name",
    "ro.system.build.fingerprint",
    "ro.vendor.build.fingerprint",
    "ro.product.build.fingerprint",
    "ro.odm.build.fingerprint",
    "ro.system_ext.build.fingerprint",
    "ro.bootimage.build.fingerprint",
    "ro.sf.lcd_density",
    "ro.opengles.version",
    "ro.product.cpu.abi",
    "ro.product.cpu.abilist",
    "ro.product.cpu.abilist32",
    "ro.product.cpu.abilist64",
    "ro.product.locale",
    "ro.build.version.base_os",
    "ro.vendor.build.version.base_os",
    "ro.build.version.security_patch",
    "ro.vendor.build.security_patch",
    "ro.bootimage.build.security_patch",
    "ro.crypto.state",
    "ro.crypto.type",
    "ro.boot.dynamic_partitions",
    "ro.build.ab_update",
    "ro.boot.vbmeta.avb_version",
    "ro.boot.verifiedbootstate",
    "ro.boot.flash.locked",
    "ro.boot.veritymode",
    "ro.hardware.keystore",
    "ro.hardware.gatekeeper",
    "ro.build.type",
    "ro.build.tags",
    "ro.debuggable",
    "ro.adb.secure",
];

pub fn is_cdd_tracked_prop(key: &str) -> bool {
    CDD_EXACT_PROPS.contains(&key)
        || key.starts_with("ro.board.")
        || key.starts_with("ro.vendor.api")
        || key.starts_with("ro.product.first_api")
        || key.starts_with("ro.com.google.clientidbase")
        || key.starts_with("cdd.")
}

pub fn parse_vintf_target_level(xml: &str) -> Option<String> {
    let idx = xml.find("target-level=")?;
    let rest = &xml[idx + "target-level=".len()..];
    let quote = rest.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let inner = &rest[1..];
    let end = inner.find(quote)?;
    let val = inner[..end].trim();
    if val.is_empty() {
        None
    } else {
        Some(val.to_owned())
    }
}

pub fn parse_memtotal_mb(meminfo: &str) -> Option<String> {
    for line in meminfo.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            let kb: u64 = rest
                .split_whitespace()
                .next()
                .and_then(|n| n.parse().ok())?;
            return Some((kb / 1024).to_string());
        }
    }
    None
}

pub const CDD_KEY_PACKAGES: &[&str] = &[
    "com.google.android.gms",
    "com.android.vending",
    "com.google.android.webview",
];

pub fn parse_key_package_versions(pm_version_raw: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for line in pm_version_raw.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("package:") else {
            continue;
        };
        let Some((pkg, ver)) = rest.split_once(" versionCode:") else {
            continue;
        };
        let pkg = pkg.trim();
        let ver = ver.trim();
        if CDD_KEY_PACKAGES.contains(&pkg) && !ver.is_empty() {
            out.insert(format!("cdd.pkg.{pkg}"), ver.to_owned());
        }
    }
    out
}

pub fn extract_cdd_props(props: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for (key, value) in props {
        let trimmed = value.trim();
        if !trimmed.is_empty() && is_cdd_tracked_prop(key) {
            out.insert(key.clone(), trimmed.to_owned());
        }
    }
    out
}

pub fn audit_unmapped_props(
    props: &BTreeMap<String, String>,
    fields: &BTreeMap<String, String>,
) -> Vec<UnmappedPropCandidate> {
    let mapped: std::collections::HashSet<&str> = FIELD_SPECS
        .iter()
        .flat_map(|spec| spec.keys.iter().copied())
        .collect();
    let mut findings = Vec::new();
    for spec in FIELD_SPECS {
        if spec.stem_hints.is_empty() {
            continue;
        }
        if fields.get(spec.id).map(String::as_str) != Some("(not set)") {
            continue;
        }
        let candidates = props
            .iter()
            .filter(|(key, val)| {
                !val.trim().is_empty()
                    && !mapped.contains(key.as_str())
                    && spec.stem_hints.iter().any(|hint| key.contains(hint))
            })
            .map(|(key, _)| key.clone())
            .collect::<Vec<_>>();
        if !candidates.is_empty() {
            findings.push(UnmappedPropCandidate {
                field: spec.id.to_owned(),
                candidates,
            });
        }
    }
    findings
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WidevineInfo {
    pub level: String,
    pub version: String,
    pub vendor: String,
    pub hdcp_level: String,
    pub max_hdcp_level: String,
    pub system_id: String,
}

fn normalize_widevine_level(raw: &str) -> String {
    let cleaned = raw
        .trim()
        .trim_matches(|c: char| c == '"' || c == '\'' || c == ',' || c == ';')
        .trim();
    if cleaned.is_empty() {
        return String::new();
    }
    let lower = cleaned.to_ascii_lowercase();
    if lower == "l1"
        || lower == "1"
        || lower.contains("hw_secure_all")
        || lower.contains("hw_secure_crypto")
        || lower.contains("hw_secure_decode")
    {
        return "L1".to_owned();
    }
    if lower == "l2" || lower == "2" {
        return "L2".to_owned();
    }
    if lower == "l3"
        || lower == "3"
        || lower.contains("sw_secure_crypto")
        || lower.contains("sw_secure_decode")
    {
        return "L3".to_owned();
    }
    cleaned.to_owned()
}

fn extract_kv_value(trimmed: &str) -> Option<String> {
    let (_, val) = trimmed.split_once(':').or_else(|| trimmed.split_once('='))?;
    let candidate = val
        .trim()
        .trim_matches(|c: char| c == '"' || c == '\'' || c == ',' || c == ';')
        .trim();
    if candidate.is_empty() || candidate.eq_ignore_ascii_case("unknown") {
        None
    } else {
        Some(candidate.to_owned())
    }
}

fn scan_drm_text(text: &str, assume_widevine: bool, info: &mut WidevineInfo) {
    let mut in_widevine = assume_widevine;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if !assume_widevine {
            if lower.contains("uuid") || lower.contains("plugin") || lower.starts_with("drm") {
                if lower.contains("widevine")
                    || lower.contains("edef8ba9-79d6-4ace-a3c8-27dcd51d21ed")
                {
                    in_widevine = true;
                } else if lower.contains("clearkey") || lower.contains("playready") {
                    in_widevine = false;
                }
            }
            if !in_widevine && lower.contains("widevine") {
                in_widevine = true;
            }
            if !in_widevine {
                continue;
            }
        }

        if lower.contains("securitylevel") || lower.contains("security_level") {
            if info.level.is_empty()
                && let Some(val) = extract_kv_value(trimmed)
            {
                let norm = normalize_widevine_level(&val);
                if !norm.is_empty() {
                    info.level = norm;
                }
            }
        } else if (lower.starts_with("version")
            || lower.contains("plugin version")
            || lower.contains("widevine_version"))
            && info.version.is_empty()
            && let Some(val) = extract_kv_value(trimmed)
        {
            info.version = val;
        } else if lower.contains("maxhdcplevel") || lower.contains("max_hdcp_level") {
            if info.max_hdcp_level.is_empty()
                && let Some(val) = extract_kv_value(trimmed)
            {
                info.max_hdcp_level = val;
            }
        } else if (lower.contains("hdcplevel") || lower.contains("hdcp_level"))
            && info.hdcp_level.is_empty()
            && let Some(val) = extract_kv_value(trimmed)
        {
            info.hdcp_level = val;
        } else if (lower.contains("systemid") || lower.contains("system_id"))
            && info.system_id.is_empty()
            && let Some(val) = extract_kv_value(trimmed)
        {
            info.system_id = val;
        } else if lower.starts_with("vendor")
            && info.vendor.is_empty()
            && let Some(val) = extract_kv_value(trimmed)
        {
            info.vendor = val;
        }
    }
}

fn scan_media_metrics_drm(metrics_raw: &str, info: &mut WidevineInfo) {
    for line in metrics_raw.lines() {
        let lower = line.to_ascii_lowercase();
        if !lower.contains("mediadrm") && !lower.contains("widevine") {
            continue;
        }
        for token in line.split(|c: char| c.is_whitespace() || c == ',' || c == ';') {
            let Some((k, v)) = token.split_once('=') else {
                continue;
            };
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().trim_matches('"').trim();
            if val.is_empty() {
                continue;
            }
            if info.level.is_empty()
                && (key.ends_with("security_level") || key.ends_with("securitylevel"))
            {
                let norm = normalize_widevine_level(val);
                if !norm.is_empty() {
                    info.level = norm;
                }
            } else if info.version.is_empty() && key.ends_with("widevine_version") {
                info.version = val.to_owned();
            } else if info.max_hdcp_level.is_empty() && key.ends_with("max_hdcp_level") {
                info.max_hdcp_level = val.to_owned();
            } else if info.hdcp_level.is_empty() && key.ends_with("hdcp_level") {
                info.hdcp_level = val.to_owned();
            }
        }
    }
}

pub fn parse_widevine_details(
    dumpsys_media_drm: &str,
    dumpsys_aidl_widevine: &str,
    dumpsys_media_metrics: &str,
    props: &BTreeMap<String, String>,
) -> WidevineInfo {
    let mut info = WidevineInfo::default();
    scan_drm_text(dumpsys_media_drm, false, &mut info);
    scan_drm_text(dumpsys_aidl_widevine, true, &mut info);
    scan_media_metrics_drm(dumpsys_media_metrics, &mut info);

    if info.level.is_empty() {
        for key in [
            "ro.vendor.widevine.oemcrypto.level",
            "ro.drm.widevine.level",
            "ro.widevine.level",
            "vendor.drm.widevine.level",
        ] {
            if let Some(val) = props.get(key) {
                let norm = normalize_widevine_level(val);
                if !norm.is_empty() {
                    info.level = norm;
                    break;
                }
            }
        }
    }
    if info.level.is_empty() {
        let is_truthy = |key: &str| {
            props.get(key).is_some_and(|v| {
                let t = v.trim();
                t == "1" || t.eq_ignore_ascii_case("true")
            })
        };
        if is_truthy("ro.vendor.mtk_widevine_drm_l1_support")
            || is_truthy("ro.vendor.widevine.l1")
            || is_truthy("persist.vendor.widevine.l1")
        {
            info.level = "L1".to_owned();
        } else if is_truthy("ro.vendor.mtk_widevine_drm_l3_support") {
            info.level = "L3".to_owned();
        }
    }
    info
}

pub fn parse_widevine_info(
    dumpsys_media_drm: &str,
    props: &BTreeMap<String, String>,
) -> (String, String) {
    let info = parse_widevine_details(dumpsys_media_drm, "", "", props);
    (info.level, info.version)
}

pub fn is_drm_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    [
        "drm",
        "widevine",
        "playready",
        "clearkey",
        "marlin",
        "hdcp",
        "oemcrypto",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

pub fn clean_list_lines(raw: &str, prefix: &str) -> Vec<String> {
    let mut lines = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('*'))
        .filter_map(|l| l.strip_prefix(prefix).map(|rest| rest.trim().to_owned()))
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>();
    lines.sort();
    lines.dedup();
    lines
}

pub fn summary_of(rec: &SelfTestRecord) -> SelfTestSummary {
    let get = |k: &str| {
        rec.fields
            .get(k)
            .cloned()
            .unwrap_or_else(|| "(not set)".to_owned())
    };
    let (errors, warnings, _) = crate::checks::counts(&rec.checks);
    let check_status = if rec.checks.is_empty() {
        "unknown"
    } else {
        crate::checks::status(&rec.checks)
    };
    SelfTestSummary {
        id: rec.id.clone(),
        collected_at: rec.collected_at.clone(),
        name: rec.name.clone(),
        serial: rec.serial.clone(),
        note: rec.note.clone(),
        test_type: rec.test_type.clone(),
        tags: rec.tags.clone(),
        model_code: rec.model_code.clone(),
        ota_version: rec.ota_version.clone(),
        verdict: rec.verdict.clone(),
        check_status: check_status.to_owned(),
        check_errors: errors,
        check_warnings: warnings,
        baseline_id: rec.baseline_id.clone(),
        locked_baseline: rec.locked_baseline,
        evaluation_mode: rec.evaluation_mode.clone(),
        patch_reference: rec.patch_reference.clone(),
        patch_valid_days: rec.patch_valid_days,
        model: get("model"),
        build: get("build"),
        android: get("android"),
        gms: get("gms"),
        patch: get("patch"),
        package_count: rec.packages.len(),
        feature_count: rec.features.len(),
        review_status: if rec.review.updated_at.trim().is_empty() {
            "pending".to_owned()
        } else {
            "reviewed".to_owned()
        },
        review_pending: 0,
        reviewer: rec.review.reviewer.clone(),
        reviewed_at: rec.review.updated_at.clone(),
        vendor_boot_debug: rec.artifacts.vendor_boot_debug.path.clone(),
        soc_vendor: rec
            .fields
            .get("soc_vendor")
            .filter(|value| value.as_str() != "(not set)")
            .cloned()
            .unwrap_or_default(),
        soc_model: rec
            .fields
            .get("soc_model")
            .filter(|value| value.as_str() != "(not set)")
            .cloned()
            .unwrap_or_default(),
        fingerprint: field_or_cdd(rec, "fingerprint", "ro.build.fingerprint"),
        base_os: field_or_cdd(rec, "base_os", "ro.build.version.base_os"),
        device: field_or_cdd(rec, "device", "ro.product.device"),
        build_type: field_or_cdd(rec, "build_type", "ro.build.type"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_standard_vendor_and_boot_security_patches() {
        let raw = "\
[ro.build.version.security_patch]: [2026-11-05]
[ro.vendor.build.security_patch]: [2026-11-05]
[ro.vendor.build.version.security_patch]: [2026-09-01]
[ro.bootimage.build.security_patch]: [2026-11-01]
";
        let props = parse_getprop_map(raw);
        let fields = extract_key_fields(&props);
        assert_eq!(fields.get("patch").map(String::as_str), Some("2026-11-05"));
        assert_eq!(fields.get("vpatch").map(String::as_str), Some("2026-11-05"));
        assert_eq!(fields.get("bpatch").map(String::as_str), Some("2026-11-01"));

        let legacy_only =
            parse_getprop_map("[ro.vendor.build.version.security_patch]: [2026-08-05]\n");
        let legacy_fields = extract_key_fields(&legacy_only);
        assert_eq!(
            legacy_fields.get("vpatch").map(String::as_str),
            Some("2026-08-05")
        );
        assert_eq!(
            legacy_fields.get("bpatch").map(String::as_str),
            Some("(not set)")
        );
    }

    #[test]
    fn parses_widevine_from_aidl_dumpsys_media_metrics_and_vendor_props() {
        let empty_props = BTreeMap::new();
        let aidl = "\
vendor: Google
version: 17.0.0
securityLevel: L1
hdcpLevel: HDCP-2.3
maxHdcpLevel: HDCP-2.3
systemId: 21456
";
        let from_aidl = parse_widevine_details("", aidl, "", &empty_props);
        assert_eq!(from_aidl.level, "L1");
        assert_eq!(from_aidl.version, "17.0.0");
        assert_eq!(from_aidl.vendor, "Google");
        assert_eq!(from_aidl.hdcp_level, "HDCP-2.3");
        assert_eq!(from_aidl.max_hdcp_level, "HDCP-2.3");
        assert_eq!(from_aidl.system_id, "21456");

        let metrics = "mediadrm.widevine security_level=HW_SECURE_ALL widevine_version=16.1.0 hdcp_level=HDCP-2.2 max_hdcp_level=HDCP-2.3";
        let from_metrics = parse_widevine_details("", "", metrics, &empty_props);
        assert_eq!(from_metrics.level, "L1");
        assert_eq!(from_metrics.version, "16.1.0");
        assert_eq!(from_metrics.hdcp_level, "HDCP-2.2");
        assert_eq!(from_metrics.max_hdcp_level, "HDCP-2.3");

        let mtk_props = parse_getprop_map("[ro.vendor.mtk_widevine_drm_l1_support]: [1]\n");
        assert_eq!(parse_widevine_details("", "", "", &mtk_props).level, "L1");

        let l3_props = parse_getprop_map("[ro.vendor.widevine.oemcrypto.level]: [3]\n");
        assert_eq!(parse_widevine_details("", "", "", &l3_props).level, "L3");
    }
}
