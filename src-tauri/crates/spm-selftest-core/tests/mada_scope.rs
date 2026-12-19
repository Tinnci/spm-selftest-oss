use spm_selftest_core::self_test::*;
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;

fn temp_home(label: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "spm-mada-scope-{label}-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn make_record(id: &str, model: &str, device: &str, model_code: &str) -> SelfTestRecord {
    serde_json::from_value(serde_json::json!({
        "id": id,
        "serial": "SER1",
        "collected_at": "2026-12-18T10:00:00Z",
        "adb_path": "",
        "adb_version": "",
        "model_code": model_code,
        "rules_version": 2,
        "patch_reference": "2027-01-10",
        "fields": {
            "model": model,
            "device": device,
            "patch": "2026-10-05",
            "build": "B1",
            "gms": "15_r1",
            "fingerprint": format!("brand/{device}:15/B1/1:user/release-keys"),
            "firstapi": "35",
            "buildtype": "user"
        },
        "drm_facts": [],
        "drm_sections": [],
        "features": [],
        "packages": [],
        "checks": []
    }))
    .unwrap()
}

fn xlsx_contains(path: &std::path::Path, needle: &str) -> bool {
    let file = fs::File::open(path).unwrap();
    let mut zip = zip::ZipArchive::new(file).unwrap();
    for idx in 0..zip.len() {
        let mut entry = zip.by_index(idx).unwrap();
        if !entry.name().unwrap().ends_with(".xml") {
            continue;
        }
        let mut text = String::new();
        if entry.read_to_string(&mut text).is_ok() && text.contains(needle) {
            return true;
        }
    }
    false
}

#[test]
fn mada_scope_uses_hw_key_propagates_to_unlocked_siblings_guards_corrupt_file_and_exports_xlsx() {
    let home = temp_home("flow");
    configure_storage(StorageConfig {
        root_override: Some(home.clone()),
        ..Default::default()
    });

    let mut base = make_record("base", "Demo A", "dev_gms", "SHARED-CODE");
    base.collected_at = "2026-12-10T10:00:00Z".into();
    base.locked_baseline = true;
    let mut cur = make_record("cur", "Demo A", "dev_gms", "SHARED-CODE");
    cur.baseline_id = "base".into();
    let sibling_unlocked = make_record("sib-unlocked", "Demo A", "dev_gms", "SHARED-CODE");
    let mut sibling_frozen = make_record("sib-frozen", "Demo A", "dev_gms", "SHARED-CODE");
    sibling_frozen.verdict = "pass".into();
    let other_hw = make_record("other-hw", "Demo B", "dev_other", "SHARED-CODE");

    let all = [&base, &cur, &sibling_unlocked, &sibling_frozen, &other_hw];
    for rec in all {
        save_record_internal(rec).unwrap();
    }
    let mut summaries: Vec<_> = all.iter().map(|r| summary_of(r)).collect();
    for item in &mut summaries {
        if item.id == "base" {
            item.device.clear();
            item.fingerprint.clear();
            item.model.clear();
        }
    }
    write_index(&summaries).unwrap();

    let updated =
        self_test_set_mada_lock_scope("cur".into(), "not_applicable".into(), true).unwrap();
    assert_eq!(updated.mada_lock_scope, "not_applicable");
    assert_eq!(updated.baseline_id, "base");

    let scopes: BTreeMap<String, String> =
        serde_json::from_slice(&fs::read(home.join(storage::MADA_SCOPES_FILE)).unwrap()).unwrap();
    assert_eq!(
        scopes.get("hw:demo a|dev_gms").map(String::as_str),
        Some("not_applicable")
    );
    assert!(!scopes.contains_key("code:shared-code"));

    assert_eq!(
        self_test_get("sib-unlocked".into())
            .unwrap()
            .mada_lock_scope,
        "not_applicable"
    );
    assert_eq!(
        self_test_get("sib-frozen".into()).unwrap().mada_lock_scope,
        ""
    );
    assert_eq!(self_test_get("base".into()).unwrap().mada_lock_scope, "");
    assert_eq!(
        self_test_get("other-hw".into()).unwrap().mada_lock_scope,
        ""
    );

    let xlsx_na = home.join("na.xlsx");
    write_xlsx_report(&xlsx_na, &updated, false, &XlsxOptions::default()).unwrap();
    assert!(!xlsx_contains(&xlsx_na, "2027-01-28"));

    let mut applicable = updated.clone();
    applicable.mada_lock_scope = "applicable".into();
    let xlsx_app = home.join("app.xlsx");
    write_xlsx_report(&xlsx_app, &applicable, false, &XlsxOptions::default()).unwrap();
    assert!(xlsx_contains(&xlsx_app, "2027-01-28"));

    let locked_err =
        self_test_set_mada_lock_scope("base".into(), "applicable".into(), true).unwrap_err();
    assert_eq!(locked_err.code, "baseline_locked");

    let scopes_path = home.join(storage::MADA_SCOPES_FILE);
    fs::write(&scopes_path, b"{not-json").unwrap();
    let corrupt_err = storage::save_model_mada_scope(&updated, "applicable").unwrap_err();
    assert_eq!(corrupt_err.code, "io_failed");
    assert_eq!(fs::read(&scopes_path).unwrap(), b"{not-json");

    let before_scope = self_test_get("cur".into()).unwrap().mada_lock_scope;
    let sib_before = self_test_get("sib-unlocked".into())
        .unwrap()
        .mada_lock_scope;
    let set_err =
        self_test_set_mada_lock_scope("cur".into(), "applicable".into(), true).unwrap_err();
    assert_eq!(set_err.code, "io_failed");
    assert_eq!(
        self_test_get("cur".into()).unwrap().mada_lock_scope,
        before_scope
    );
    assert_eq!(
        self_test_get("sib-unlocked".into())
            .unwrap()
            .mada_lock_scope,
        sib_before
    );
    assert_eq!(fs::read(&scopes_path).unwrap(), b"{not-json");

    let _ = fs::remove_dir_all(&home);
}
