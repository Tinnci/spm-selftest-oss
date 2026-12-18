use spm_selftest::checks;
use spm_selftest::self_test::SelfTestRecord;
use spm_selftest::self_test::collector::{
    FIELD_SPECS, audit_unmapped_props, clean_list_lines, extract_key_fields, parse_getprop_map,
    parse_widevine_info,
};
use std::collections::{BTreeMap, HashSet};

fn build_record(fields: BTreeMap<String, String>) -> SelfTestRecord {
    SelfTestRecord {
        id: "fixture-1".into(),
        collected_at: "2026-12-01T10:00:00Z".into(),
        name: "Fixture".into(),
        serial: "SERIAL123".into(),
        adb_path: "adb".into(),
        adb_version: "35.0.0".into(),
        note: String::new(),
        test_type: "IR".into(),
        tags: vec![],
        model_code: "DEV1".into(),
        ota_version: "1.0.0".into(),
        verdict: Default::default(),
        baseline_id: String::new(),
        locked_baseline: false,
        evaluation_mode: String::new(),
        mada_lock_scope: String::new(),
        build_date_utc: None,
        patch_reference: "2026-12-01".into(),
        patch_valid_days: 90,
        rules_version: 0,
        checks: vec![],
        fields,
        cdd_props: BTreeMap::new(),
        drm_facts: vec![],
        drm_sections: vec![],
        packages: vec![],
        features: vec![],
        launcher_layout: None,
        preflight: None,
        hardware: None,
        review: Default::default(),
        artifacts: Default::default(),
    }
}

#[test]
fn field_specs_have_valid_sysprop_names_and_unique_keys() {
    let mut seen_ids = HashSet::new();
    let mut seen_keys = HashSet::new();
    for spec in FIELD_SPECS {
        assert!(seen_ids.insert(spec.id), "duplicate field id {}", spec.id);
        assert!(!spec.keys.is_empty(), "empty keys for {}", spec.id);
        for key in spec.keys {
            assert!(
                key.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')),
                "invalid sysprop syntax: {key}"
            );
            if spec.id != "board_api_level" {
                assert!(seen_keys.insert(*key), "duplicate key {key} on {}", spec.id);
            }
        }
    }
}

#[test]
fn golden_fixtures_extract_mandatory_fields_without_unmapped_candidates() {
    let aosp_pixel = "\
[ro.build.display.id]: [AP4A.250105.002]
[ro.build.type]: [user]
[ro.build.tags]: [release-keys]
[ro.debuggable]: [0]
[ro.adb.secure]: [1]
[ro.build.version.release]: [15]
[ro.build.version.sdk]: [35]
[ro.product.first_api_level]: [34]
[ro.board.api_level]: [202404]
[gsm.version.baseband]: [g5300q-240919-241108-B-12625982]
[ro.com.google.gmsversion]: [15_202501]
[ro.build.version.security_patch]: [2026-11-05]
[ro.vendor.build.security_patch]: [2026-11-05]
[ro.bootimage.build.security_patch]: [2026-11-05]
[ro.build.fingerprint]: [google/husky/husky:15/AP4A/1:user/release-keys]
[ro.vendor.build.fingerprint]: [google/husky/husky:15/AP4A/1:user/release-keys]
[ro.vendor.build.version.incremental]: [12625982]
[ro.boot.verifiedbootstate]: [green]
[ro.boot.flash.locked]: [1]
[ro.boot.vbmeta.device_state]: [locked]
[sys.oem_unlock_allowed]: [0]
[ro.product.model]: [Pixel 8 Pro]
[ro.product.device]: [husky]
[ro.product.manufacturer]: [Google]
[ro.build.date]: [Tue Nov 5 00:00:00 UTC 2026]
[ro.soc.manufacturer]: [Google]
[ro.soc.model]: [Tensor G3]
";

    let unisoc_t760 = "\
[ro.build.display.id]: [T760_14_V1]
[ro.build.type]: [user]
[ro.build.tags]: [release-keys]
[ro.build.version.release]: [14]
[ro.build.version.sdk]: [34]
[ro.product.first_api_level]: [34]
[ro.build.version.security_patch]: [2026-11-01]
[ro.vendor.build.security_patch]: [2026-11-01]
[ro.build.fingerprint]: [brand/t760/t760:14/UP1A/1:user/release-keys]
[ro.boot.verifiedbootstate]: [green]
[ro.boot.flash.locked]: [1]
[ro.product.model]: [T760Phone]
[ro.product.device]: [t760]
[ro.product.manufacturer]: [DemoOEM]
[ro.board.platform]: [ums9620]
[ro.soc.model]: [t760]
";

    let mtk_multiline = "\
[ro.build.display.id]: [MT6765_14_V2]
[ro.build.type]: [user]
[ro.build.tags]: [release-keys]
[ro.build.version.release]: [14]
[ro.build.version.sdk]: [34]
[ro.product.first_api_level]: [33]
[persist.sys.boot.reason.history]: [reboot,userrequested
reboot,normal]
[ro.build.version.security_patch]: [2026-11-05]
[ro.vendor.build.security_patch]: [2026-11-05]
[ro.build.fingerprint]: [brand/mt6765/mt6765:14/UP1A/2:user/release-keys]
[ro.boot.verifiedbootstate]: [green]
[ro.boot.flash.locked]: [1]
[ro.product.model]: [MtkPhone]
[ro.product.device]: [mt6765]
[ro.product.manufacturer]: [DemoOEM]
[ro.mediatek.platform]: [MT6765]
";

    let qcom_sm8650 = "\
[ro.build.display.id]: [SM8650_15_V1]
[ro.build.type]: [user]
[ro.build.tags]: [release-keys]
[ro.build.version.release]: [15]
[ro.build.version.sdk]: [35]
[ro.product.first_api_level]: [35]
[ro.build.version.security_patch]: [2026-11-05]
[ro.vendor.build.security_patch]: [2026-11-05]
[ro.build.fingerprint]: [brand/qcom/qcom:15/AP3A/1:user/release-keys]
[ro.boot.verifiedbootstate]: [green]
[ro.boot.flash.locked]: [1]
[ro.product.model]: [QcomPhone]
[ro.product.device]: [qcom]
[ro.product.manufacturer]: [DemoOEM]
[ro.vendor.qti.soc_model]: [SM8650]
";

    for (name, raw) in [
        ("aosp_pixel", aosp_pixel),
        ("unisoc_t760", unisoc_t760),
        ("mtk_multiline", mtk_multiline),
        ("qcom_sm8650", qcom_sm8650),
    ] {
        let props = parse_getprop_map(raw);
        let fields = extract_key_fields(&props);
        for mandatory in [
            "build",
            "buildtype",
            "tags",
            "android",
            "sdk",
            "firstapi",
            "patch",
            "vpatch",
            "fingerprint",
            "model",
            "device",
            "manufacturer",
            "soc_vendor",
            "soc_model",
            "verified_boot",
            "flash_locked",
        ] {
            assert_ne!(
                fields.get(mandatory).map(String::as_str),
                Some("(not set)"),
                "{name}: mandatory field {mandatory} was (not set)"
            );
        }
        assert!(
            audit_unmapped_props(&props, &fields).is_empty(),
            "{name}: unexpected unmapped candidates"
        );
    }

    let mtk_props = parse_getprop_map(mtk_multiline);
    assert_eq!(
        mtk_props
            .get("persist.sys.boot.reason.history")
            .map(String::as_str),
        Some("reboot,userrequested\nreboot,normal")
    );
}

#[test]
fn widevine_parser_handles_long_dumpsys_and_pm_filters_warnings() {
    let mut lines = vec!["DrmPlugin ClearKey".to_owned()];
    for i in 0..135 {
        lines.push(format!("  metric[{i}]: 0"));
    }
    lines.push("Widevine CDM plugin:".to_owned());
    lines.push("  version: 18.0.0".to_owned());
    lines.push("  securityLevel: L1".to_owned());
    let dumpsys = lines.join("\n");

    let (level, version) = parse_widevine_info(&dumpsys, &BTreeMap::new());
    assert_eq!(level, "L1");
    assert_eq!(version, "18.0.0");

    let mut base_fields = BTreeMap::new();
    base_fields.insert("buildtype".into(), "user".into());
    base_fields.insert("widevine_level".into(), "L1".into());
    let base = build_record(base_fields);

    let mut cur_fields = BTreeMap::new();
    cur_fields.insert("buildtype".into(), "user".into());
    cur_fields.insert("widevine_level".into(), "L3".into());
    let cur = build_record(cur_fields);
    assert!(
        checks::evaluate(&cur, Some(&base))
            .iter()
            .any(|c| c.code == "widevine_downgrade")
    );

    let pkgs = clean_list_lines(
        "WARNING: linker warning\npackage:com.android.settings\npackage:com.google.android.gms\n",
        "package:",
    );
    assert_eq!(
        pkgs,
        vec![
            "com.android.settings".to_owned(),
            "com.google.android.gms".to_owned()
        ]
    );
}
