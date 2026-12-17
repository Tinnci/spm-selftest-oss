use spm_selftest::self_test::*;
use std::{fs, io::Write, path::Path};
use zip::{ZipWriter, write::SimpleFileOptions};

fn archive(path: &Path, props: &str) {
    let mut zip = ZipWriter::new(fs::File::create(path).unwrap());
    zip.start_file("SYSTEM/build.prop", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(props.as_bytes()).unwrap();
    zip.finish().unwrap();
}

#[test]
fn offline_preflight_preserves_evidence_and_keeps_source_inventories_separate() {
    let home = std::env::temp_dir().join(format!(
        "spm-preflight-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap()
    ));
    let dir = home.join("release");
    fs::create_dir_all(&dir).unwrap();
    configure_storage(StorageConfig {
        root_override: Some(home.join("records")),
        ..Default::default()
    });
    let path = dir.to_string_lossy().into_owned();
    let scan = |file: Option<&str>| {
        self_test_preflight_release(
            PreflightInput {
                path: format!("\"{path}\""),
                target_file: file.map(str::to_owned),
                model_code: Some("A1".into()),
                patch_valid_days: Some(365),
                ..Default::default()
            },
            |_| Ok(()),
        )
    };
    let first = "a-target_files.zip";
    let second = "b-target_files.zip";
    archive(
        &dir.join(first),
        "ro.board.platform=mt6765\nro.build.display.id=demo\nro.build.type=user\n",
    );
    let stopped = self_test_preflight_release(
        PreflightInput {
            path: path.clone(),
            ..Default::default()
        },
        |stage| {
            if stage == 2 {
                Err(SelfTestError::new("cancelled"))
            } else {
                Ok(())
            }
        },
    );
    assert_eq!(stopped.unwrap_err().code, "cancelled");
    let single = self_test_preflight_release(
        PreflightInput {
            path: dir.join(first).to_string_lossy().into_owned(),
            ..Default::default()
        },
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(single.preflight.unwrap().deliverables.len(), 1);
    fs::write(dir.join(second), b"truncated").unwrap();
    assert_eq!(scan(None).unwrap_err().code, "multiple_target_files");
    assert_eq!(
        scan(Some("../other.zip")).unwrap_err().code,
        "invalid_target_file"
    );
    let corrupt = scan(Some(second)).unwrap();
    assert_eq!(
        corrupt
            .checks
            .iter()
            .filter(|c| c.code == "preflight_archive_corrupt")
            .count(),
        1
    );
    assert!(
        corrupt
            .checks
            .iter()
            .any(|c| c.code == "preflight_deliverable_missing")
    );
    assert!(self_test_list().unwrap().is_empty());
    let mut record = scan(Some(first)).unwrap();
    assert_eq!(
        record.patch_valid_days,
        spm_selftest::checks::DEFAULT_PATCH_VALID_DAYS
    );
    for kind in ["IR", "MR", "LR"] {
        let mut offline = record.clone();
        offline.test_type = kind.into();
        offline
            .cdd_props
            .insert("cdd.apex.count".into(), "10".into());
        offline.fields.insert("android".into(), "16".into());
        assert!(
            !spm_selftest::checks::evaluate(&offline, None)
                .iter()
                .any(|c| c.code == "mainline_missing")
        );
        offline.preflight = None;
        assert!(
            spm_selftest::checks::evaluate(&offline, None)
                .iter()
                .any(|c| c.code == "mainline_missing")
        );
    }
    assert_eq!(record.preflight.as_ref().unwrap().platform_hint, "mtk");
    let mut invalid_baseline = summary_of(&corrupt);
    invalid_baseline.collected_at = "2000-01-01".into();
    assert!(select_auto_baseline_id(&record, &[invalid_baseline]).is_none());
    save_preflight(&mut record).unwrap();
    let id = record.id.clone();
    fs::remove_dir_all(&dir).unwrap();
    let loaded = self_test_get(id.clone()).unwrap();
    assert_eq!(loaded.preflight.as_ref().unwrap().source_path, path);
    let rechecked = self_test_recheck(id, None).unwrap();
    assert_eq!(
        rechecked
            .checks
            .iter()
            .filter(|c| c.code == "preflight_deliverable_missing")
            .count(),
        2
    );
    assert!(render_markdown_report(&rechecked, false).contains(first));
    let xlsx = home.join("offline.xlsx");
    write_xlsx_report(&xlsx, &rechecked, false, &XlsxOptions::default()).unwrap();
    let mut zip = zip::ZipArchive::new(fs::File::open(xlsx).unwrap()).unwrap();
    let mut xml = String::new();
    std::io::Read::read_to_string(&mut zip.by_name("xl/workbook.xml").unwrap(), &mut xml).unwrap();
    assert!(xml.contains("Deliverables"));
    drop(zip);
    let mut device = record.clone();
    device.preflight = None;
    device.id = "device".into();
    device.collected_at = "2099-01-01".into();
    device.packages = vec!["com.example".into()];
    device.features = vec!["camera".into()];
    record.packages = vec!["SYSTEM/app/Example".into()];
    record.features = vec!["wifi".into()];
    assert!(select_auto_baseline_id(&device, &self_test_list().unwrap()).is_none());
    let diff = compute_diff(&record, &device);
    assert!(
        diff.mixed_sources && diff.packages_added.is_empty() && diff.features_removed.is_empty()
    );
    assert!(
        !spm_selftest::checks::evaluate(&device, Some(&record))
            .iter()
            .any(|c| matches!(
                c.code.as_str(),
                "smr_features_changed" | "smr_packages_changed"
            ))
    );
    fs::remove_dir_all(home).unwrap();
}
