#![cfg(unix)]

use std::{fs, os::unix::fs::PermissionsExt, process::Command, time::SystemTime};

use serde_json::Value;

#[test]
fn capture_tracks_runtime_evidence_and_isolates_property_fallback() {
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let home = std::env::temp_dir().join(format!("spm-capture-{}-{stamp}", std::process::id()));
    fs::create_dir(&home).unwrap();
    let adb = home.join("adb");
    fs::write(&adb, r#"#!/bin/sh
case "$1" in
  version) echo "Android Debug Bridge version 1.0.41"; exit 0 ;;
  devices) printf 'List of devices attached\nTEST\tdevice model:Example\n'; exit 0 ;;
esac
[ "$2" = TEST ] && [ "$3" = shell ] || exit 1
shift 3
case "$*" in
  getprop) cat <<'PROPS'
[ro.build.type]: [user]
[ro.build.display.id]: [ABC]
[ro.build.tags]: [release-keys]
[ro.build.version.sdk]: [36]
[ro.build.version.security_patch]: [2026-11-01]
[ro.build.fingerprint]: [brand/model:16/ABC/user/release-keys]
[ro.product.first_api_level]: [36]
[ro.product.device]: [example_dev]
[ro.product.model]: [Example]
[ro.com.google.gmsversion]: [16_r1]
[ro.drm.widevine.level]: [3]
PROPS
    ;;
  "dumpsys media.drm") printf 'plugin widevine\nsecurityLevel: N/A\n' ;;
  "dumpsys media.metrics | grep"*)
    echo "mediadrm.clearkey security_level=L3"
    echo "mediadrm.widevine security_level=$LEVEL" ;;
  *"probe selinux getenforce"*)
    printf 'A\tselinux\tok\tgetenforce\t%s\n' "$MODE"
    printf 'A\tkernel_release\tok\tuname -r\t6.12.58-android16-0-gabcdef\nA\tmemtotal\tok\t/proc/meminfo\tMemTotal: 4096 kB\n' ;;
  getenforce) touch "$SPM_SELFTEST_HOME/duplicate" ;;
  "pm list package") echo package:com.android.settings ;;
  "pm list features") echo feature:android.hardware.camera ;;
esac
"#).unwrap();
    fs::set_permissions(&adb, fs::Permissions::from_mode(0o700)).unwrap();
    let run = |args: &[&str], level: &str, mode: &str, code: i32| {
        let out = Command::new(env!("CARGO_BIN_EXE_spm-selftest-cli"))
            .args(args)
            .arg("--json")
            .env("SPM_SELFTEST_HOME", &home)
            .env("LEVEL", level)
            .env("MODE", mode)
            .output()
            .unwrap();
        assert_eq!(
            out.status.code(),
            Some(code),
            "{} {}",
            String::from_utf8_lossy(&out.stderr),
            String::from_utf8_lossy(&out.stdout)
        );
        serde_json::from_slice::<Value>(&out.stdout).unwrap()
    };
    let path = adb.to_str().unwrap();
    let doctor = run(&["doctor", "--adb", path], "", "", 0);
    assert_eq!(doctor["devices"][0]["serial"], "TEST");
    let capture = [
        "capture",
        "--serial",
        "TEST",
        "--adb",
        path,
        "--patch-reference",
        "2026-11-10",
    ];
    let first = run(&capture, "L1", "Enforcing", 0);
    assert_eq!(first["fields"]["widevine_source"], "media.metrics");
    assert_eq!(first["fields"]["widevine_level"], "L1");
    assert!(first["fields"]["widevine_inferred_level"].is_null());
    assert_eq!(first["cdd_props"]["cdd.memory.total_mb"], "4");
    assert_eq!(
        first["cdd_props"]["cdd.kernel.release"],
        "6.12.58-android16-0-gabcdef"
    );
    assert!(first["hardware"]["capture_ms"]["total"].is_u64());
    assert_eq!(first["packages"][0], "com.android.settings");
    assert_eq!(first["features"][0], "android.hardware.camera");
    let next = run(&capture, "unknown", "Permissive", 4);
    assert_eq!(next["baseline_id"], first["id"]);
    assert_eq!(next["fields"]["widevine_inferred_level"], "L3");
    assert_eq!(next["fields"]["widevine_level"], "(not set)");
    assert_eq!(next["fields"]["selinux"], "Permissive");
    assert_eq!(next["cdd_props"]["cdd.security.selinux"], "Permissive");
    let errors = next["checks"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["level"] == "error")
        .map(|c| c["code"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(errors, ["selinux_not_enforcing"]);
    assert!(!home.join("duplicate").exists());
    let list = run(&["list"], "", "", 0);
    assert_eq!(list.as_array().unwrap().len(), 2);
    fs::remove_dir_all(home).unwrap();
}
