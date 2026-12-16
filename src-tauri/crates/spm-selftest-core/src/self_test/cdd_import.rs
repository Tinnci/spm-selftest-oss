use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde_json::Value;

use super::*;

const MAX_DEVICEINFO_FILE_BYTES: usize = 32 * 1024 * 1024;

#[derive(Default)]
struct ParsedCtsDeviceInfo {
    props: BTreeMap<String, String>,
    features: BTreeSet<String>,
    packages: BTreeSet<String>,
    files_parsed: usize,
}

fn insert_if_non_empty(map: &mut BTreeMap<String, String>, key: &str, value: Option<&str>) {
    if let Some(raw) = value {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            map.insert(key.to_owned(), trimmed.to_owned());
        }
    }
}

fn insert_if_absent(map: &mut BTreeMap<String, String>, key: &str, value: Option<&str>) {
    if !map.contains_key(key) {
        insert_if_non_empty(map, key, value);
    }
}

fn value_as_string(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                Some(t.to_owned())
            }
        }
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn parse_property_array(array: &[Value], props: &mut BTreeMap<String, String>) {
    for item in array {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(name) = obj.get("name").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        if let Some(val) = obj.get("value").and_then(value_as_string) {
            props.insert(name.to_owned(), val);
        }
    }
}

fn parse_property_device_info(root: &Value, parsed: &mut ParsedCtsDeviceInfo) -> bool {
    let Some(obj) = root.as_object() else {
        return false;
    };
    let mut matched = false;
    for array_key in ["ro_property", "property", "properties"] {
        if let Some(arr) = obj.get(array_key).and_then(Value::as_array) {
            parse_property_array(arr, &mut parsed.props);
            matched = true;
        }
    }
    matched
}

fn parse_generic_device_info(root: &Value, parsed: &mut ParsedCtsDeviceInfo) -> bool {
    let Some(obj) = root.as_object() else {
        return false;
    };
    let mappings: &[(&str, &str)] = &[
        ("build_fingerprint", "ro.build.fingerprint"),
        ("build_id", "ro.build.id"),
        ("build_model", "ro.product.model"),
        ("build_brand", "ro.product.brand"),
        ("build_device", "ro.product.device"),
        ("build_manufacturer", "ro.product.manufacturer"),
        ("build_product", "ro.product.name"),
        ("build_board", "ro.product.board"),
        ("build_type", "ro.build.type"),
        ("build_tags", "ro.build.tags"),
        ("build_version_release", "ro.build.version.release"),
        ("build_version_sdk", "ro.build.version.sdk"),
        (
            "build_version_security_patch",
            "ro.build.version.security_patch",
        ),
        ("build_version_base_os", "ro.build.version.base_os"),
        ("build_version_incremental", "ro.build.version.incremental"),
        ("build_abi", "ro.product.cpu.abi"),
    ];
    let mut matched = false;
    for (json_key, prop_key) in mappings {
        if let Some(val) = obj.get(*json_key).and_then(value_as_string) {
            insert_if_absent(&mut parsed.props, prop_key, Some(val.as_str()));
            matched = true;
        }
    }
    if let Some(abis) = obj.get("build_abis").and_then(Value::as_array) {
        let joined = abis
            .iter()
            .filter_map(value_as_string)
            .collect::<Vec<_>>()
            .join(",");
        if !joined.is_empty() {
            insert_if_absent(
                &mut parsed.props,
                "ro.product.cpu.abilist",
                Some(joined.as_str()),
            );
            matched = true;
        }
    }
    if let Some(abis64) = obj.get("build_abis_64").and_then(Value::as_array) {
        let joined = abis64
            .iter()
            .filter_map(value_as_string)
            .collect::<Vec<_>>()
            .join(",");
        if !joined.is_empty() {
            insert_if_absent(
                &mut parsed.props,
                "ro.product.cpu.abilist64",
                Some(joined.as_str()),
            );
            matched = true;
        }
    }
    if let Some(first_api) = obj
        .get("build_first_api_level")
        .or_else(|| obj.get("first_api_level"))
        .and_then(value_as_string)
    {
        insert_if_absent(
            &mut parsed.props,
            "ro.product.first_api_level",
            Some(first_api.as_str()),
        );
        matched = true;
    }
    matched
}

fn parse_feature_device_info(root: &Value, parsed: &mut ParsedCtsDeviceInfo) -> bool {
    let Some(obj) = root.as_object() else {
        return false;
    };
    let Some(arr) = obj.get("feature").and_then(Value::as_array) else {
        return false;
    };
    for item in arr {
        if let Some(name) = item
            .as_object()
            .and_then(|o| o.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            parsed.features.insert(name.to_owned());
        }
    }
    true
}

fn parse_package_device_info(root: &Value, parsed: &mut ParsedCtsDeviceInfo) -> bool {
    let Some(obj) = root.as_object() else {
        return false;
    };
    let Some(arr) = obj.get("package").and_then(Value::as_array) else {
        return false;
    };
    for item in arr {
        if let Some(name) = item
            .as_object()
            .and_then(|o| o.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            parsed.packages.insert(name.to_owned());
        }
    }
    true
}

fn parse_device_info_json(file_name: &str, bytes: &[u8], parsed: &mut ParsedCtsDeviceInfo) {
    let Ok(root) = serde_json::from_slice::<Value>(bytes) else {
        return;
    };
    let lower = file_name.to_ascii_lowercase();
    let mut hit = false;
    if lower.contains("propertydeviceinfo") {
        hit |= parse_property_device_info(&root, parsed);
    } else if lower.contains("genericdeviceinfo") {
        hit |= parse_generic_device_info(&root, parsed);
    } else if lower.contains("featuredeviceinfo") {
        hit |= parse_feature_device_info(&root, parsed);
    } else if lower.contains("packagedeviceinfo") {
        hit |= parse_package_device_info(&root, parsed);
    } else {
        hit |= parse_property_device_info(&root, parsed);
        hit |= parse_generic_device_info(&root, parsed);
        hit |= parse_feature_device_info(&root, parsed);
        hit |= parse_package_device_info(&root, parsed);
    }
    if hit {
        parsed.files_parsed += 1;
    }
}

fn collect_json_files_from_dir(dir: &Path, depth: usize, parsed: &mut ParsedCtsDeviceInfo) {
    if depth > 3 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            collect_json_files_from_dir(&path, depth + 1, parsed);
        } else if path.is_file() {
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.to_ascii_lowercase().ends_with(".json") {
                continue;
            }
            if let Ok(meta) = std::fs::metadata(&path)
                && meta.len() as usize <= MAX_DEVICEINFO_FILE_BYTES
                && let Ok(bytes) = std::fs::read(&path)
            {
                parse_device_info_json(name, &bytes, parsed);
            }
        }
    }
}

fn collect_json_files_from_zip(
    zip_path: &Path,
    parsed: &mut ParsedCtsDeviceInfo,
) -> Result<(), SelfTestError> {
    let file = File::open(zip_path).map_err(|_| SelfTestError::new("io_failed"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| SelfTestError::new("invalid_cts_device_info"))?;
    let mut matched_indices = Vec::new();
    for i in 0..archive.len() {
        let Ok(entry) = archive.by_index(i) else {
            continue;
        };
        if entry.is_dir() {
            continue;
        }
        let Ok(raw_name) = entry.name() else {
            continue;
        };
        let name = raw_name.into_owned();
        if name.contains("..") || name.starts_with("__MACOSX/") {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".deviceinfo.json") || lower.ends_with("deviceinfo.json") {
            let priority = if lower.contains("propertydeviceinfo") {
                0
            } else {
                1
            };
            matched_indices.push((priority, i, name));
        }
    }
    matched_indices.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.2.cmp(&b.2)));
    for (_, idx, name) in matched_indices {
        let Ok(mut entry) = archive.by_index(idx) else {
            continue;
        };
        if entry.size() as usize > MAX_DEVICEINFO_FILE_BYTES {
            continue;
        }
        let mut buf = Vec::new();
        if entry.read_to_end(&mut buf).is_ok() {
            let file_name = Path::new(&name)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&name);
            parse_device_info_json(file_name, &buf, parsed);
        }
    }
    Ok(())
}

pub fn self_test_import_cts_device_info(
    path: String,
    name: Option<String>,
    model_code: Option<String>,
    test_type: Option<String>,
) -> Result<SelfTestRecord, SelfTestError> {
    let source = Path::new(path.trim());
    if !source.exists() {
        return Err(SelfTestError::new("file_not_found"));
    }

    let mut parsed = ParsedCtsDeviceInfo::default();
    if source.is_dir() {
        collect_json_files_from_dir(source, 0, &mut parsed);
    } else if source
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        collect_json_files_from_zip(source, &mut parsed)?;
    } else if source.is_file() {
        let file_name = source
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("deviceinfo.json");
        let bytes = std::fs::read(source).map_err(|_| SelfTestError::new("io_failed"))?;
        parse_device_info_json(file_name, &bytes, &mut parsed);
    }

    if parsed.files_parsed == 0
        || (parsed.props.is_empty() && parsed.features.is_empty() && parsed.packages.is_empty())
    {
        return Err(SelfTestError::new("invalid_cts_device_info"));
    }

    let fields = extract_key_fields(&parsed.props);
    let cdd_props = extract_cdd_props(&parsed.props);
    let features: Vec<String> = parsed.features.into_iter().collect();
    let packages: Vec<String> = parsed.packages.into_iter().collect();
    let build_date_utc = parsed
        .props
        .get("ro.build.date.utc")
        .and_then(|v| v.trim().parse::<i64>().ok());

    let normalized_type = test_type
        .as_deref()
        .map(normalize_test_type)
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "IR".to_owned());

    let now = chrono::Local::now();
    let id = now.format("%Y%m%d-%H%M%S-%3f").to_string();
    let collected_at = now.to_rfc3339();

    let mut record = SelfTestRecord {
        id: id.clone(),
        collected_at,
        name: String::new(),
        serial: "CTS-DEVICEINFO".to_owned(),
        adb_path: "cts-deviceinfo".to_owned(),
        adb_version: format!("imported ({} files)", parsed.files_parsed),
        note: format!("Imported from CTS DeviceInfo: {}", source.display()),
        test_type: normalized_type,
        tags: vec!["cts-deviceinfo".to_owned()],
        model_code: model_code.unwrap_or_default().trim().to_owned(),
        ota_version: String::new(),
        verdict: "pass".to_owned(),
        baseline_id: "__none__".to_owned(),
        locked_baseline: true,
        evaluation_mode: "build_date".to_owned(),
        build_date_utc,
        patch_reference: now.format("%Y-%m-%d").to_string(),
        patch_valid_days: crate::checks::DEFAULT_PATCH_VALID_DAYS,
        checks: Vec::new(),
        fields,
        cdd_props,
        drm_facts: Vec::new(),
        drm_sections: Vec::new(),
        packages,
        features,
        launcher_layout: None,
        hardware: None,
        review: ReviewLedger::default(),
        artifacts: Artifacts::default(),
    };

    let mut index = read_index()?;
    recompute_checks(&mut record, &index);
    let wanted = name
        .map(|value| sanitize_name(&value))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("CTS_{}", default_name(&record)));
    record.name = unique_name(&index, &wanted, &record.id);
    save_record_internal(&record)?;
    index.retain(|item| item.id != record.id);
    index.push(summary_of(&record));
    index.sort_by(|a, b| b.collected_at.cmp(&a.collected_at));
    write_index(&index)?;
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::Mutex;

    static TEST_LOCK: Mutex<()> = Mutex::new(());

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "spm_selftest_cts_import_{label}_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn imports_cts_device_info_directory_and_catches_smr_board_api_level_addition() {
        let _guard = TEST_LOCK.lock().unwrap();
        let store_dir = temp_dir("store_dir");
        let cts_dir = temp_dir("cts_dir");
        configure_storage(StorageConfig {
            root_override: Some(store_dir.clone()),
            auto_import_legacy: false,
            ..Default::default()
        });

        let prop_json = r#"{
          "ro_property": [
            {"name": "ro.product.model", "value": "Nova_2_Neo"},
            {"name": "ro.product.brand", "value": "AIPLUS"},
            {"name": "ro.product.device", "value": "Nova_2_Neo"},
            {"name": "ro.build.type", "value": "user"},
            {"name": "ro.build.tags", "value": "release-keys"},
            {"name": "ro.build.version.release", "value": "16"},
            {"name": "ro.build.version.sdk", "value": "36"},
            {"name": "ro.product.first_api_level", "value": "35"},
            {"name": "ro.vendor.api_level", "value": "33"},
            {"name": "ro.sf.lcd_density", "value": "320"},
            {"name": "ro.build.version.security_patch", "value": "2026-10-05"},
            {"name": "ro.com.google.gmsversion", "value": "16_202603"},
            {"name": "ro.build.fingerprint", "value": "AIPLUS/Nova_2_Neo/Nova_2_Neo:16/BP2A.250605.031.A3/253:user/release-keys"}
          ]
        }"#;
        let feat_json = r#"{"feature": [{"name": "android.hardware.camera"}, {"name": "android.hardware.wifi"}]}"#;
        let pkg_json = r#"{"package": [{"name": "com.android.settings"}, {"name": "com.google.android.gms"}]}"#;

        std::fs::write(cts_dir.join("PropertyDeviceInfo.deviceinfo.json"), prop_json).unwrap();
        std::fs::write(cts_dir.join("FeatureDeviceInfo.deviceinfo.json"), feat_json).unwrap();
        std::fs::write(cts_dir.join("PackageDeviceInfo.deviceinfo.json"), pkg_json).unwrap();

        let imported = self_test_import_cts_device_info(
            cts_dir.to_string_lossy().into_owned(),
            Some("P6711AI_IR_Baseline".into()),
            Some("P6711AI".into()),
            Some("IR".into()),
        )
        .unwrap();

        assert!(imported.locked_baseline);
        assert_eq!(imported.test_type, "IR");
        assert_eq!(imported.cdd_props.get("ro.vendor.api_level").map(String::as_str), Some("33"));
        assert!(!imported.cdd_props.contains_key("ro.board.api_level"));
        assert_eq!(imported.features.len(), 2);
        assert_eq!(imported.packages.len(), 2);

        let mut smr = imported.clone();
        smr.id = "20261216-120000-001".into();
        smr.test_type = "SMR".into();
        smr.fields.insert(
            "baseos".into(),
            "AIPLUS/Nova_2_Neo/Nova_2_Neo:16/BP2A.250605.031.A3/253:user/release-keys".into(),
        );
        smr.cdd_props.insert("ro.board.api_level".into(), "33".into());

        let checks = crate::checks::evaluate(&smr, Some(&imported));
        assert!(checks.iter().any(|c| {
            c.code == "smr_api_level_prop_changed"
                && c.level == "error"
                && c.params.get("prop").map(String::as_str) == Some("ro.board.api_level")
        }));

        let _ = std::fs::remove_dir_all(&store_dir);
        let _ = std::fs::remove_dir_all(&cts_dir);
    }

    #[test]
    fn imports_cts_device_info_from_zip_archive() {
        let _guard = TEST_LOCK.lock().unwrap();
        let store_dir = temp_dir("store_zip");
        let work_dir = temp_dir("work_zip");
        configure_storage(StorageConfig {
            root_override: Some(store_dir.clone()),
            auto_import_legacy: false,
            ..Default::default()
        });

        let zip_path = work_dir.join("cts_results.zip");
        let file = File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        writer
            .start_file("2026.12.01/device-info-files/GenericDeviceInfo.deviceinfo.json", options)
            .unwrap();
        writer
            .write_all(
                br#"{
                  "build_model": "GigaX_Y32",
                  "build_brand": "GDL",
                  "build_fingerprint": "GDL/Y32/Y32:16/BP2A/1:user/release-keys",
                  "build_version_sdk": "36",
                  "build_version_security_patch": "2026-10-05"
                }"#,
            )
            .unwrap();
        writer.finish().unwrap();

        let imported = self_test_import_cts_device_info(
            zip_path.to_string_lossy().into_owned(),
            None,
            Some("E6765GDL".into()),
            None,
        )
        .unwrap();

        assert_eq!(imported.fields.get("model").map(String::as_str), Some("GigaX_Y32"));
        assert_eq!(
            imported.cdd_props.get("ro.build.version.sdk").map(String::as_str),
            Some("36")
        );

        let _ = std::fs::remove_dir_all(&store_dir);
        let _ = std::fs::remove_dir_all(&work_dir);
    }
}
