#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop_update;
mod device_watcher;
mod direct_flash;
mod firmware_catalog;
mod firmware_source;
mod flashing;
mod vendor_flash;

use spm_selftest::{app_log, self_test};
use std::fs::{self, OpenOptions};
use std::io::Write;
use tauri::Manager;

fn smoke_test_enabled() -> bool {
    std::env::var("SPM_SELFTEST_SMOKE_TEST").is_ok_and(|value| value == "1")
}

fn install_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| info.payload().downcast_ref::<String>().map(String::as_str))
            .unwrap_or("unknown panic");
        let thread_name = std::thread::current()
            .name()
            .unwrap_or("unnamed")
            .to_owned();
        let location = info
            .location()
            .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
            .unwrap_or_else(|| "unknown".to_owned());
        let line = format!(
            "version={} thread={} location={} message={}",
            env!("CARGO_PKG_VERSION"),
            thread_name,
            location,
            payload
        );
        eprintln!("ERROR [panic] {line}");
        if let Ok(path) = app_log::app_log_file_path()
            && app_log::append_log_to(&path, "ERROR", "panic", &line).is_err()
        {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
                let _ = writeln!(file, "ERROR [panic] {line}");
                let _ = file.flush();
            }
        }
    }));
}

#[tauri::command]
fn app_log_append(
    app: tauri::AppHandle,
    level: String,
    scope: String,
    message: String,
) -> Result<(), String> {
    let path = app_log::app_log_file_path()?;
    let result = app_log::append_log_to(&path, &level, &scope, &message);
    if smoke_test_enabled() && scope == "app" && message.starts_with("ui_ready") {
        let _ = app_log::append_log_to(&path, "INFO", "smoke", "passed");
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(100));
            app.exit(0);
        });
    }
    result
}

#[tauri::command]
fn app_log_path() -> Result<String, String> {
    app_log::ensure_app_log_file()
}

#[tauri::command]
fn app_log_overview(app: tauri::AppHandle) -> Result<app_log::LogOverview, String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;
    app_log::log_overview(&cache_dir)
}

#[tauri::command]
fn app_log_update_config(
    app: tauri::AppHandle,
    config: app_log::LogConfig,
) -> Result<app_log::LogOverview, String> {
    app_log::save_log_config(config)?;
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;
    spm_selftest::flash_core::execute::prune_flash_logs(&cache_dir);
    app_log::log_overview(&cache_dir)
}

#[tauri::command]
fn app_log_prune_now(app: tauri::AppHandle) -> Result<app_log::LogOverview, String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;
    spm_selftest::flash_core::execute::prune_flash_logs(&cache_dir);
    app_log::log_overview(&cache_dir)
}

#[cfg(windows)]
mod process_job {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION_CLASS: u32 = 1;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicAccountingInformation {
        total_user_time: i64,
        total_kernel_time: i64,
        this_period_total_user_time: i64,
        this_period_total_kernel_time: i64,
        total_page_fault_count: u32,
        total_processes: u32,
        active_processes: u32,
        total_terminated_processes: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(job_attributes: *const c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            info_class: u32,
            info: *const c_void,
            info_length: u32,
        ) -> i32;
        fn QueryInformationJobObject(
            job: *mut c_void,
            info_class: u32,
            info: *mut c_void,
            info_length: u32,
            return_length: *mut u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        fn GetCurrentProcess() -> *mut c_void;
        fn GetLastError() -> u32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    static JOB_HANDLE: OnceLock<usize> = OnceLock::new();

    pub fn attach() {
        let _ = JOB_HANDLE.get_or_init(|| unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                crate::app_log::log_event(
                    "WARN",
                    "app",
                    &format!("process_job_create_failed err={}", GetLastError()),
                );
                return 0;
            }
            let mut info = JobObjectExtendedLimitInformation::default();
            info.basic_limit_information.limit_flags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            let configured = SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                (&raw const info).cast::<c_void>(),
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
            );
            if configured == 0 {
                crate::app_log::log_event(
                    "WARN",
                    "app",
                    &format!("process_job_configure_failed err={}", GetLastError()),
                );
                CloseHandle(job);
                return 0;
            }
            let assigned = AssignProcessToJobObject(job, GetCurrentProcess());
            if assigned == 0 {
                crate::app_log::log_event(
                    "WARN",
                    "app",
                    &format!("process_job_assign_failed err={}", GetLastError()),
                );
                CloseHandle(job);
                return 0;
            }
            job as usize
        });
    }

    pub fn disarm_kill_on_close() -> bool {
        let Some(&raw) = JOB_HANDLE.get() else {
            return false;
        };
        if raw == 0 {
            return false;
        }
        let job = raw as *mut c_void;
        unsafe {
            let info = JobObjectExtendedLimitInformation::default();
            SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                (&raw const info).cast::<c_void>(),
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
            ) != 0
        }
    }

    pub fn peak_memory_mb() -> Option<(u64, u32)> {
        let raw = *JOB_HANDLE.get()?;
        if raw == 0 {
            return None;
        }
        let job = raw as *mut c_void;
        unsafe {
            let mut ext = JobObjectExtendedLimitInformation::default();
            let mut returned = 0_u32;
            let ext_ok = QueryInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                (&raw mut ext).cast::<c_void>(),
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                &raw mut returned,
            );
            if ext_ok == 0 {
                return None;
            }
            let mut acct = JobObjectBasicAccountingInformation::default();
            let mut acct_returned = 0_u32;
            let acct_ok = QueryInformationJobObject(
                job,
                JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION_CLASS,
                (&raw mut acct).cast::<c_void>(),
                std::mem::size_of::<JobObjectBasicAccountingInformation>() as u32,
                &raw mut acct_returned,
            );
            let total_processes = if acct_ok != 0 {
                acct.total_processes
            } else {
                0
            };
            let peak_mb = (ext.peak_job_memory_used as u64) / (1024 * 1024);
            Some((peak_mb, total_processes))
        }
    }
}

#[cfg(windows)]
fn attach_process_job_object() {
    process_job::attach();
}

#[cfg(not(windows))]
fn attach_process_job_object() {}

#[cfg(windows)]
pub fn job_peak_memory_mb() -> Option<(u64, u32)> {
    process_job::peak_memory_mb()
}

#[cfg(not(windows))]
pub fn job_peak_memory_mb() -> Option<(u64, u32)> {
    None
}

#[cfg(windows)]
pub fn disarm_process_job_kill_on_close() -> bool {
    process_job::disarm_kill_on_close()
}

#[cfg(not(windows))]
pub fn disarm_process_job_kill_on_close() -> bool {
    false
}

fn log_job_memory(stage: &str) {
    if let Some((peak_mb, total_processes)) = job_peak_memory_mb() {
        app_log::log_event(
            "INFO",
            "app",
            &format!(
                "job_memory stage={stage} peak_mb={peak_mb} total_processes={total_processes}"
            ),
        );
    }
}

fn main() {
    install_panic_hook();
    desktop_update::ensure_tls_provider();
    attach_process_job_object();
    app_log::log_event(
        "INFO",
        "app",
        &format!(
            "startup version={} os={} pid={}",
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
            std::process::id()
        ),
    );
    log_job_memory("startup");
    desktop_update::verify_pending_update_handoff();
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
        .setup(|app| {
            if let Ok(cache_dir) = app.path().app_cache_dir() {
                std::thread::spawn(move || {
                    spm_selftest::flash_core::execute::prune_flash_logs(&cache_dir);
                });
            }
            device_watcher::start(app.handle().clone());
            if smoke_test_enabled() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(25));
                    app_log::log_event("ERROR", "smoke", "timeout waiting for ui_ready");
                    handle.exit(2);
                });
            }
            Ok(())
        })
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
            direct_flash::flash_cache_find_for_source,
            direct_flash::flash_cache_touch_entry,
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
            self_test::self_test_overlay_lookup,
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
            self_test::self_test_set_baseline_lock,
            self_test::self_test_set_compliance_baseline,
            self_test::self_test_review_plan,
            self_test::self_test_review_save,
            self_test::self_test_review_status,
            self_test::self_test_adb_restart,
            self_test::self_test_wait_device,
            app_log_append,
            app_log_path,
            app_log_overview,
            app_log_update_config,
            app_log_prune_now,
            spm_selftest::host_perf::host_perf_profile,
        ])
        .build(context)
        .expect("SPM self-test runtime")
        .run(|_app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                log_job_memory("shutdown");
            }
        });
}

#[cfg(all(test, windows))]
mod job_tests {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const WAIT_TIMEOUT: u32 = 258;

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(job_attributes: *const c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            info_class: u32,
            info: *const c_void,
            info_length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        fn WaitForSingleObject(handle: *mut c_void, milliseconds: u32) -> u32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    #[test]
    fn disarming_kill_on_job_close_preserves_assigned_child_process() {
        let mut child = Command::new("cmd")
            .args(["/C", "ping -n 15 127.0.0.1 >nul"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .expect("spawn ping child");

        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            assert!(!job.is_null());

            let mut info = JobObjectExtendedLimitInformation::default();
            info.basic_limit_information.limit_flags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            assert_ne!(
                SetInformationJobObject(
                    job,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    (&raw const info).cast::<c_void>(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                ),
                0
            );
            assert_ne!(
                AssignProcessToJobObject(job, child.as_raw_handle().cast::<c_void>()),
                0
            );

            let disarmed = JobObjectExtendedLimitInformation::default();
            assert_ne!(
                SetInformationJobObject(
                    job,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    (&raw const disarmed).cast::<c_void>(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                ),
                0
            );
            CloseHandle(job);

            assert_eq!(
                WaitForSingleObject(child.as_raw_handle().cast::<c_void>(), 300),
                WAIT_TIMEOUT
            );
        }

        let _ = child.kill();
        let _ = child.wait();
    }
}
