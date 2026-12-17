use spm_selftest_core::{checks::CHECK_RULES_VERSION, self_test::*};
use std::fs;

#[test]
fn migration_preserves_frozen_evidence_and_indexes_partial_writes() {
    let home = std::env::temp_dir().join(format!(
        "spm-rules-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap()
    ));
    configure_storage(StorageConfig {
        root_override: Some(home.clone()),
        ..Default::default()
    });
    let old = |id: &str| -> SelfTestRecord {
        serde_json::from_value(serde_json::json!({
            "id":id,"serial":"demo","collected_at":"2026-12-17T00:00:00Z","adb_path":"","adb_version":"",
            "rules_version":1,"patch_reference":"2027-01-10","fields":{"patch":"2026-10-05","buildtype":"userdebug"},
            "drm_facts":[],"drm_sections":[],"features":[],"packages":[],
            "checks":[{"code":"patch_expired","level":"error","params":{"expiry":"2027-01-03"}}]
        })).unwrap()
    };
    let mut locked = old("locked");
    locked.locked_baseline = true;
    locked.checks.clear();
    locked.rules_version = 0;
    let mut reviewed = old("reviewed");
    reviewed
        .review
        .decisions
        .insert("patch".into(), Default::default());
    let mut historical = old("historical");
    historical.evaluation_mode = "build_date".into();
    historical.checks.clear();
    let records = [
        old("first"),
        old("second"),
        old("read"),
        locked,
        reviewed,
        historical,
    ];
    for rec in &records {
        save_record_internal(rec).unwrap();
    }
    write_index(&records.iter().map(summary_of).collect::<Vec<_>>()).unwrap();
    let dir = records_dir().unwrap();
    let read_locked = || fs::read(dir.join("locked.json")).unwrap();
    let original = read_locked();
    for id in ["locked", "historical", "reviewed"] {
        let path = dir.join(format!("{id}.json"));
        let before = fs::read(&path).unwrap();
        let frozen = self_test_get(id.into()).unwrap();
        assert_eq!(frozen.checks.is_empty(), id != "reviewed");
        self_test_preview_recheck(id.into(), None).unwrap();
        write_xlsx_report(
            &home.join(format!("{id}.xlsx")),
            &frozen,
            true,
            &XlsxOptions::default(),
        )
        .unwrap();
        assert_eq!(before, fs::read(path).unwrap());
    }
    assert_eq!(
        self_test_recheck("locked".into(), None).unwrap_err().code,
        "baseline_locked"
    );
    let upgraded = self_test_get("read".into()).unwrap();
    assert_eq!(upgraded.rules_version, CHECK_RULES_VERSION);
    assert!(upgraded.checks.iter().any(|c| c.code == "patch_mada_grace"));
    let list = self_test_list().unwrap();
    assert!(list.iter().all(|item| item.build_type == "userdebug"));
    let preview = self_test_preview_recheck_outdated().unwrap();
    assert_eq!(preview.skipped_frozen, 3);
    assert_eq!(preview.items.len(), 2);
    assert_eq!(
        list.iter()
            .filter(|item| !item.rules_frozen && item.rules_version < CHECK_RULES_VERSION)
            .count(),
        preview.items.len()
    );
    let blockers: Vec<_> = (0..64)
        .map(|seq| dir.join(format!(".second.json.tmp-{}-{seq}", std::process::id())))
        .collect();
    for path in &blockers {
        fs::create_dir(path).unwrap();
    }
    let result = self_test_recheck_outdated().unwrap();
    assert_eq!(result.updated_ids, ["first"]);
    assert_eq!(result.failed_ids, ["second"]);
    assert_eq!(result.skipped_frozen, 3);
    for item in read_index().unwrap() {
        let file: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join(format!("{}.json", item.id))).unwrap())
                .unwrap();
        assert_eq!(file["rules_version"], item.rules_version);
    }
    for path in blockers {
        fs::remove_dir(path).unwrap();
    }
    assert_eq!(
        self_test_recheck_outdated().unwrap().updated_ids,
        ["second"]
    );
    assert_eq!(original, read_locked());
    fs::remove_dir_all(home).unwrap();
}
