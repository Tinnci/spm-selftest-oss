const COMMANDS: &[&str] = &[
    "self_test_env",
    "self_test_adb_restart",
    "self_test_wait_device",
    "self_test_run",
    "self_test_preflight",
    "self_test_pick_release",
    "self_test_cancel_preflight",
    "self_test_launcher_layout",
    "self_test_overlay_lookup",
    "self_test_list",
    "self_test_get",
    "self_test_update_meta",
    "self_test_rename",
    "self_test_recheck",
    "self_test_set_baseline_lock",
    "self_test_set_compliance_baseline",
    "self_test_delete",
    "self_test_diff",
    "self_test_storage",
    "self_test_backup_export",
    "self_test_backup_import",
    "self_test_import_cts_device_info",
    "self_test_review_plan",
    "self_test_review_status",
    "self_test_review_save",
    "self_test_export_file",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
