#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop_update;
mod direct_flash;
mod firmware_catalog;
mod firmware_source;
mod flashing;
mod vendor_flash;

use spm_selftest::self_test;

fn main() {
    desktop_update::cleanup_stale_portable_binary();
    let context = tauri::generate_context!();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init());
    let builder = if context.config().plugins.0.contains_key("updater") {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    builder
        .invoke_handler(tauri::generate_handler![
            desktop_update::check_desktop_update,
            desktop_update::install_desktop_update,
            flashing::flash_tools,
            flashing::launch_flash_vendor,
            flashing::flash_devices,
            flashing::flash_probe,
            flashing::flash_image,
            flashing::flash_adb_devices,
            flashing::flash_adb_vendor,
            flashing::flash_reboot,
            direct_flash::flash_resolve_version,
            direct_flash::flash_com_ports,
            direct_flash::flash_discover_targets,
            direct_flash::flash_pick_path,
            direct_flash::flash_history_list,
            direct_flash::flash_history_clear,
            direct_flash::flash_tools_overview,
            direct_flash::flash_tools_scan,
            direct_flash::flash_tools_configure_path,
            direct_flash::flash_tools_reset,
            direct_flash::flash_cache_overview,
            direct_flash::flash_cache_update_config,
            direct_flash::flash_cache_pin_entry,
            direct_flash::flash_cache_delete_entry,
            direct_flash::flash_cache_clear,
            direct_flash::flash_enter_download_mode,
            direct_flash::flash_execute_version,
            direct_flash::flash_execute_batch,
            direct_flash::flash_cancel_prepare,
            vendor_flash::vendor_flash_engines,
            vendor_flash::vendor_flash_run,
            firmware_source::check_firmware_source,
            firmware_source::python_download::download_firmware,
            firmware_source::python_download::cancel_firmware_download,
            firmware_source::python_download::flash_route_path,
            firmware_source::python_download::flash_downloader_config_get,
            firmware_source::python_download::flash_downloader_config_save,
            firmware_catalog::read_firmware_catalog,
            self_test::self_test_env,
            self_test::self_test_run,
            self_test::self_test_launcher_layout,
            self_test::self_test_list,
            self_test::self_test_get,
            self_test::self_test_update_meta,
            self_test::self_test_delete,
            self_test::self_test_diff,
            self_test::self_test_export_file,
            self_test::self_test_storage,
            self_test::self_test_backup_export,
            self_test::self_test_backup_import,
            self_test::self_test_rename,
            self_test::self_test_recheck,
            self_test::self_test_review_plan,
            self_test::self_test_review_save,
            self_test::self_test_review_status,
            self_test::self_test_adb_restart,
            self_test::self_test_wait_device,
        ])
        .run(context)
        .expect("SPM self-test runtime");
}
