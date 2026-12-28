#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop_update;
mod device_watcher;
mod direct_flash;
mod firmware_catalog;
mod firmware_source;
mod flashing;
mod single_instance;
mod tool_path;
mod vendor_flash;
mod window_state;

use spm_selftest::app_log;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

static SMOKE_MARKED_READY: AtomicBool = AtomicBool::new(false);

fn smoke_test_enabled() -> bool {
    std::env::var("SPM_SELFTEST_SMOKE_TEST").is_ok_and(|value| value == "1")
}

fn install_panic_hook() {
    thread_local! {
        static IN_PANIC_HOOK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }
    std::panic::set_hook(Box::new(|info| {
        if IN_PANIC_HOOK.with(|flag| flag.replace(true)) {
            return;
        }
        struct ResetGuard;
        impl Drop for ResetGuard {
            fn drop(&mut self) {
                IN_PANIC_HOOK.with(|flag| flag.set(false));
            }
        }
        let _reset = ResetGuard;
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
        eprintln!("ERROR [panic] {}", app_log::sanitize_message(&line));
        app_log::append_panic_log(&line);
        app_log::write_crash_marker(&app_log::CrashMarker {
            schema_version: 1,
            version: env!("CARGO_PKG_VERSION").to_owned(),
            os: std::env::consts::OS.to_owned(),
            arch: std::env::consts::ARCH.to_owned(),
            pid: std::process::id(),
            thread: thread_name,
            location,
            message: payload.to_owned(),
            timestamp_utc: chrono::Utc::now().to_rfc3339(),
        });
    }));
}

#[tauri::command]
async fn app_log_append(level: String, scope: String, message: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let valid_level = app_log::validate_log_level(&level)?;
        let path = app_log::app_log_file_path()?;
        match app_log::check_app_log_rate_limit_for_level(valid_level) {
            app_log::RateDecision::Allow => {
                app_log::append_log_to(&path, valid_level, &scope, &message)
            }
            app_log::RateDecision::AllowWithSuppressed(count) => {
                let _ = app_log::append_log_to(
                    &path,
                    "WARN",
                    "app_log",
                    &format!("suppressed {count} log entries due to rate limit"),
                );
                app_log::append_log_to(&path, valid_level, &scope, &message)
            }
            app_log::RateDecision::Suppress => Ok(()),
        }
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
fn smoke_mark_ready(app: tauri::AppHandle) -> Result<(), String> {
    if !smoke_test_enabled() {
        return Ok(());
    }
    if SMOKE_MARKED_READY.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    if let Ok(path) = app_log::app_log_file_path() {
        let _ = app_log::append_log_to(&path, "INFO", "smoke", "passed");
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(100));
        app.exit(0);
    });
    Ok(())
}

fn resolved_cache_root(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let desktop_cache = app.path().app_cache_dir().ok();
    spm_selftest::flash_core::logs::resolve_flash_cache_root(desktop_cache.as_deref())
}

#[tauri::command]
async fn app_log_overview(app: tauri::AppHandle) -> Result<app_log::LogOverview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cache_dir = resolved_cache_root(&app)?;
        app_log::log_overview(&cache_dir)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn app_log_update_config(
    app: tauri::AppHandle,
    config: app_log::LogConfig,
) -> Result<app_log::LogOverview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app_log::save_log_config(config)?;
        let cache_dir = resolved_cache_root(&app)?;
        let deleted_flash = spm_selftest::flash_core::execute::prune_flash_logs(&cache_dir);
        let deleted_vendor = spm_selftest::flash_core::logs::prune_vendor_logs(&cache_dir);
        if deleted_flash > 0 || deleted_vendor > 0 {
            app_log::log_event(
                "INFO",
                "app_log",
                &format!("config_prune flash={deleted_flash} vendor={deleted_vendor}"),
            );
        }
        app_log::log_overview(&cache_dir)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn app_log_prune_now(app: tauri::AppHandle) -> Result<app_log::LogPruneResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cache_dir = resolved_cache_root(&app)?;
        let deleted_count = spm_selftest::flash_core::execute::prune_flash_logs(&cache_dir);
        let deleted_vendor_count = spm_selftest::flash_core::logs::prune_vendor_logs(&cache_dir);
        app_log::log_event(
            "INFO",
            "app_log",
            &format!("manual_prune flash={deleted_count} vendor={deleted_vendor_count}"),
        );
        let overview = app_log::log_overview(&cache_dir)?;
        Ok(app_log::LogPruneResponse {
            overview,
            deleted_count,
            deleted_vendor_count,
        })
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn app_log_export_bundle(
    app: tauri::AppHandle,
    locale: Option<String>,
) -> Result<Option<app_log::DiagnosticBundleResult>, String> {
    let zh = locale.as_deref() != Some("en");
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let title = if zh {
        "导出诊断日志包 (ZIP)"
    } else {
        "Export diagnostic bundle (ZIP)"
    };
    let Some(target_path) = spm_selftest::dialog_util::save_file(&app, |dialog| {
        dialog
            .set_title(title)
            .add_filter("ZIP", &["zip"])
            .set_file_name(format!("spm-selftest-diagnostics-{stamp}.zip"))
    })
    .await
    else {
        return Ok(None);
    };
    let desktop_cache = app.path().app_cache_dir().ok();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let data_dir = spm_selftest::self_test::data_dir().map_err(|err| {
            err.message
                .unwrap_or_else(|| format!("Storage error: {}", err.code))
        })?;
        let cache_dir =
            spm_selftest::flash_core::logs::resolve_flash_cache_root(desktop_cache.as_deref())?;
        app_log::export_diagnostic_bundle_to(
            &data_dir,
            &cache_dir,
            &target_path,
            env!("CARGO_PKG_VERSION"),
        )
    })
    .await
    .map_err(|err| err.to_string())??;
    app_log::log_event(
        "INFO",
        "app_log",
        &format!(
            "diagnostic_bundle_exported bytes={} files={} crash_marker={}",
            result.size_bytes, result.included_files, result.has_crash_marker
        ),
    );
    Ok(Some(result))
}

#[tauri::command]
fn app_crash_marker_get() -> Result<Option<app_log::CrashMarker>, String> {
    Ok(app_log::read_crash_marker())
}

#[tauri::command]
fn app_crash_marker_dismiss() -> Result<(), String> {
    app_log::dismiss_crash_marker()
}

#[cfg(any(windows, test))]
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct MemorySnapshot {
    peak_mb: u64,
    total_processes: u32,
    active_processes: u32,
    page_faults: u32,
    self_ws_mb: u64,
    self_private_mb: u64,
    handle_count: u32,
    host_mem_load_pct: u32,
    host_avail_mb: u64,
    host_commit_avail_mb: u64,
    host_commit_total_mb: u64,
}

#[cfg(any(windows, test))]
impl MemorySnapshot {
    #[cfg(windows)]
    fn format_fields(&self) -> String {
        format!(
            "peak_mb={} active_processes={} total_processes={} self_ws_mb={} self_private_mb={} handle_count={} host_mem_load_pct={} host_avail_mb={} host_commit_avail_mb={} page_faults={}",
            self.peak_mb,
            self.active_processes,
            self.total_processes,
            self.self_ws_mb,
            self.self_private_mb,
            self.handle_count,
            self.host_mem_load_pct,
            self.host_avail_mb,
            self.host_commit_avail_mb,
            self.page_faults,
        )
    }

    fn is_high_pressure(&self) -> bool {
        let commit_low = self.host_commit_total_mb > 0
            && self.host_commit_avail_mb.saturating_mul(100)
                <= self.host_commit_total_mb.saturating_mul(12);
        self.host_mem_load_pct >= 88
            || commit_low
            || self.self_private_mb >= 512
            || self.active_processes >= 20
            || self.peak_mb >= 1024
    }

    fn is_recovered(&self) -> bool {
        let commit_ok = self.host_commit_total_mb == 0
            || self.host_commit_avail_mb.saturating_mul(100)
                > self.host_commit_total_mb.saturating_mul(18);
        self.host_mem_load_pct < 82
            && commit_ok
            && self.self_private_mb < 384
            && self.active_processes < 14
    }
}

#[cfg(any(windows, test))]
#[derive(Debug, Clone, PartialEq, Eq)]
enum MemoryLogAction {
    None,
    SampleInfo,
    PressureWarn { transition: &'static str },
    RecoveredInfo,
}

#[cfg(any(windows, test))]
#[derive(Debug, Default)]
struct MemoryWatchState {
    in_pressure: bool,
    last_info_at: Option<std::time::Instant>,
    last_warn_at: Option<std::time::Instant>,
    last_self_private_mb: u64,
    last_peak_mb: u64,
}

#[cfg(any(windows, test))]
impl MemoryWatchState {
    fn evaluate(&mut self, snap: &MemorySnapshot, now: std::time::Instant) -> MemoryLogAction {
        let high = snap.is_high_pressure();
        let jump = snap.self_private_mb >= self.last_self_private_mb.saturating_add(128)
            || snap.peak_mb >= self.last_peak_mb.saturating_add(256);
        if high {
            if !self.in_pressure {
                self.in_pressure = true;
                self.last_warn_at = Some(now);
                self.last_self_private_mb = snap.self_private_mb;
                self.last_peak_mb = snap.peak_mb;
                MemoryLogAction::PressureWarn { transition: "high" }
            } else if jump
                || self
                    .last_warn_at
                    .is_none_or(|t| now.duration_since(t) >= std::time::Duration::from_secs(300))
            {
                self.last_warn_at = Some(now);
                self.last_self_private_mb = snap.self_private_mb;
                self.last_peak_mb = snap.peak_mb;
                MemoryLogAction::PressureWarn {
                    transition: if jump { "growth" } else { "sustained" },
                }
            } else {
                MemoryLogAction::None
            }
        } else if self.in_pressure && snap.is_recovered() {
            self.in_pressure = false;
            self.last_info_at = Some(now);
            self.last_self_private_mb = snap.self_private_mb;
            self.last_peak_mb = snap.peak_mb;
            MemoryLogAction::RecoveredInfo
        } else if jump
            || self
                .last_info_at
                .is_none_or(|t| now.duration_since(t) >= std::time::Duration::from_secs(600))
        {
            self.last_info_at = Some(now);
            self.last_self_private_mb = snap.self_private_mb;
            self.last_peak_mb = snap.peak_mb;
            MemoryLogAction::SampleInfo
        } else {
            MemoryLogAction::None
        }
    }
}

#[cfg(windows)]
mod process_job {
    use std::collections::BTreeMap;
    use std::ffi::c_void;
    use std::sync::OnceLock;

    const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION_CLASS: u32 = 1;
    const JOB_OBJECT_BASIC_PROCESS_ID_LIST_CLASS: u32 = 3;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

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

    #[repr(C)]
    #[derive(Default)]
    struct ProcessMemoryCountersEx {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_usage: usize,
    }

    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_page_file: u64,
        ull_avail_page_file: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_avail_extended_virtual: u64,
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
        fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            process: *mut c_void,
            flags: u32,
            exe_name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn GetProcessHandleCount(process: *mut c_void, handle_count: *mut u32) -> i32;
        fn K32GetProcessMemoryInfo(
            process: *mut c_void,
            ppsmem_counters: *mut ProcessMemoryCountersEx,
            cb: u32,
        ) -> i32;
        fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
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

    pub fn memory_snapshot() -> Option<super::MemorySnapshot> {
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
            let current = GetCurrentProcess();
            let mut pmc = ProcessMemoryCountersEx {
                cb: std::mem::size_of::<ProcessMemoryCountersEx>() as u32,
                ..ProcessMemoryCountersEx::default()
            };
            let (self_ws_mb, self_private_mb) =
                if K32GetProcessMemoryInfo(current, &raw mut pmc, pmc.cb) != 0 {
                    (
                        (pmc.working_set_size as u64) / (1024 * 1024),
                        (pmc.private_usage as u64) / (1024 * 1024),
                    )
                } else {
                    (0, 0)
                };
            let mut handle_count = 0_u32;
            let _ = GetProcessHandleCount(current, &raw mut handle_count);
            let mut mem = MemoryStatusEx {
                dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
                ..MemoryStatusEx::default()
            };
            let (host_mem_load_pct, host_avail_mb, host_commit_avail_mb, host_commit_total_mb) =
                if GlobalMemoryStatusEx(&raw mut mem) != 0 {
                    (
                        mem.dw_memory_load,
                        mem.ull_avail_phys / (1024 * 1024),
                        mem.ull_avail_page_file / (1024 * 1024),
                        mem.ull_total_page_file / (1024 * 1024),
                    )
                } else {
                    (0, 0, 0, 0)
                };
            Some(super::MemorySnapshot {
                peak_mb: (ext.peak_job_memory_used as u64) / (1024 * 1024),
                total_processes: if acct_ok != 0 {
                    acct.total_processes
                } else {
                    0
                },
                active_processes: if acct_ok != 0 {
                    acct.active_processes
                } else {
                    0
                },
                page_faults: if acct_ok != 0 {
                    acct.total_page_fault_count
                } else {
                    0
                },
                self_ws_mb,
                self_private_mb,
                handle_count,
                host_mem_load_pct,
                host_avail_mb,
                host_commit_avail_mb,
                host_commit_total_mb,
            })
        }
    }

    pub fn job_top_processes(max_items: usize) -> String {
        let Some(&raw) = JOB_HANDLE.get() else {
            return String::new();
        };
        if raw == 0 {
            return String::new();
        }
        let job = raw as *mut c_void;
        // Buffer layout: DWORD NumberOfAssignedProcesses; DWORD NumberOfProcessIdsInList; ULONG_PTR ProcessIdList[N]
        const MAX_PIDS: usize = 64;
        let header_bytes = 2 * std::mem::size_of::<u32>();
        let aligned_header =
            header_bytes.div_ceil(std::mem::size_of::<usize>()) * std::mem::size_of::<usize>();
        let total_bytes = aligned_header + MAX_PIDS * std::mem::size_of::<usize>();
        let mut buf = vec![0_usize; total_bytes.div_ceil(std::mem::size_of::<usize>())];
        let mut returned = 0_u32;
        let ok = unsafe {
            QueryInformationJobObject(
                job,
                JOB_OBJECT_BASIC_PROCESS_ID_LIST_CLASS,
                buf.as_mut_ptr().cast::<c_void>(),
                (buf.len() * std::mem::size_of::<usize>()) as u32,
                &raw mut returned,
            )
        };
        if ok == 0 {
            return String::new();
        }
        let header = buf.as_ptr().cast::<u32>();
        let count = unsafe { *header.add(1) } as usize;
        let pids_ptr = unsafe { buf.as_ptr().cast::<u8>().add(aligned_header) }.cast::<usize>();
        let pids_count = count.min(MAX_PIDS);
        let mut grouped: BTreeMap<String, (u64, u32)> = BTreeMap::new();
        for idx in 0..pids_count {
            let pid = unsafe { *pids_ptr.add(idx) } as u32;
            if pid == 0 {
                continue;
            }
            unsafe {
                let proc_handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if proc_handle.is_null() {
                    continue;
                }
                let mut pmc = ProcessMemoryCountersEx {
                    cb: std::mem::size_of::<ProcessMemoryCountersEx>() as u32,
                    ..ProcessMemoryCountersEx::default()
                };
                let mb = if K32GetProcessMemoryInfo(proc_handle, &raw mut pmc, pmc.cb) != 0 {
                    (pmc.private_usage.max(pmc.working_set_size) as u64) / (1024 * 1024)
                } else {
                    0
                };
                let mut name_buf = [0_u16; 260];
                let mut name_len = name_buf.len() as u32;
                let name = if QueryFullProcessImageNameW(
                    proc_handle,
                    0,
                    name_buf.as_mut_ptr(),
                    &raw mut name_len,
                ) != 0
                {
                    let full = String::from_utf16_lossy(&name_buf[..name_len as usize]);
                    full.rsplit(['\\', '/']).next().unwrap_or(&full).to_owned()
                } else {
                    format!("pid:{pid}")
                };
                CloseHandle(proc_handle);
                let entry = grouped.entry(name).or_insert((0, 0));
                entry.0 = entry.0.saturating_add(mb);
                entry.1 = entry.1.saturating_add(1);
            }
        }
        let mut items: Vec<(String, u64, u32)> = grouped
            .into_iter()
            .map(|(name, (mb, cnt))| (name, mb, cnt))
            .collect();
        items.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        items
            .into_iter()
            .take(max_items)
            .map(|(name, mb, cnt)| format!("{name}:{mb}MB({cnt})"))
            .collect::<Vec<_>>()
            .join(",")
    }

    pub fn peak_memory_mb() -> Option<(u64, u32)> {
        memory_snapshot().map(|snap| (snap.peak_mb, snap.total_processes))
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
fn job_memory_snapshot() -> Option<MemorySnapshot> {
    process_job::memory_snapshot()
}

#[cfg(windows)]
fn job_top_processes(max_items: usize) -> String {
    process_job::job_top_processes(max_items)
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
    #[cfg(windows)]
    if let Some(snap) = job_memory_snapshot() {
        app_log::log_event(
            "INFO",
            "app",
            &format!("job_memory stage={stage} {}", snap.format_fields()),
        );
    }
    #[cfg(not(windows))]
    let _ = stage;
}

#[cfg(windows)]
fn spawn_memory_watchdog() {
    std::thread::Builder::new()
        .name("memory-watchdog".into())
        .spawn(|| {
            let mut state = MemoryWatchState::default();
            loop {
                std::thread::sleep(std::time::Duration::from_secs(60));
                let Some(snap) = job_memory_snapshot() else {
                    continue;
                };
                match state.evaluate(&snap, std::time::Instant::now()) {
                    MemoryLogAction::None => {}
                    MemoryLogAction::SampleInfo => {
                        app_log::log_event(
                            "INFO",
                            "memory",
                            &format!("memory_sample {}", snap.format_fields()),
                        );
                    }
                    MemoryLogAction::RecoveredInfo => {
                        app_log::log_event(
                            "INFO",
                            "memory",
                            &format!(
                                "memory_pressure transition=recovered {}",
                                snap.format_fields()
                            ),
                        );
                    }
                    MemoryLogAction::PressureWarn { transition } => {
                        let top = job_top_processes(5);
                        let top_part = if top.is_empty() {
                            String::new()
                        } else {
                            format!(" top={top}")
                        };
                        app_log::log_event(
                            "WARN",
                            "memory",
                            &format!(
                                "memory_pressure transition={transition} {}{top_part}",
                                snap.format_fields()
                            ),
                        );
                    }
                }
            }
        })
        .ok();
}

#[cfg(not(windows))]
fn spawn_memory_watchdog() {}

fn is_webview_busy_error_message(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("0x800700aa")
        || lower.contains("error_busy")
        || lower.contains("requested resource is in use")
        || message.contains("请求的资源在使用中")
}

fn cleanup_stale_webview_fallback_dirs(base_dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(base_dir) else {
        return;
    };
    let current_name = format!("EBWebView-recovery-{}", std::process::id());
    let cutoff = std::time::Duration::from_secs(300);
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if !name_str.starts_with("EBWebView-recovery-") || name_str == current_name {
            continue;
        }
        let stale = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > cutoff);
        if stale {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

fn create_main_window_resilient(app: &tauri::App) -> Result<(), tauri::Error> {
    let Some(win_cfg) = app.config().app.windows.first() else {
        return Ok(());
    };
    if let Ok(local_data) = app.path().app_local_data_dir() {
        std::thread::spawn(move || cleanup_stale_webview_fallback_dirs(&local_data));
    }

    let delays_ms = [250_u64, 500];
    let mut last_err = match tauri::WebviewWindowBuilder::from_config(app, win_cfg)?.build() {
        Ok(_) => return Ok(()),
        Err(err) => err,
    };

    if !is_webview_busy_error_message(&last_err.to_string()) {
        app_log::log_event(
            "ERROR",
            "app",
            &format!("window_build_failed error={last_err}"),
        );
        return Err(last_err);
    }

    let pending_update = app
        .path()
        .app_local_data_dir()
        .map(|dir| dir.join(".pending-update.json").exists())
        .unwrap_or(false);
    for (idx, delay_ms) in delays_ms.iter().enumerate() {
        app_log::log_event(
            "WARN",
            "app",
            &format!(
                "webview2_busy_retry attempt={} delay_ms={} pending_update={} error={}",
                idx + 1,
                delay_ms,
                pending_update,
                last_err
            ),
        );
        std::thread::sleep(std::time::Duration::from_millis(*delay_ms));
        match tauri::WebviewWindowBuilder::from_config(app, win_cfg)?.build() {
            Ok(_) => {
                app_log::log_event(
                    "INFO",
                    "app",
                    &format!("webview2_busy_recovered attempt={}", idx + 1),
                );
                return Ok(());
            }
            Err(err) => {
                if !is_webview_busy_error_message(&err.to_string()) {
                    app_log::log_event(
                        "ERROR",
                        "app",
                        &format!("window_build_retry_failed attempt={} error={err}", idx + 1),
                    );
                    return Err(err);
                }
                last_err = err;
            }
        }
    }

    let fallback_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join(format!("EBWebView-recovery-{}", std::process::id()));
    app_log::log_event(
        "WARN",
        "app",
        &format!(
            "webview2_busy_fallback path={} error={}",
            fallback_dir.display(),
            last_err
        ),
    );
    match tauri::WebviewWindowBuilder::from_config(app, win_cfg)?
        .data_directory(fallback_dir.clone())
        .build()
    {
        Ok(_) => {
            app_log::log_event(
                "INFO",
                "app",
                &format!("webview2_fallback_built path={}", fallback_dir.display()),
            );
            Ok(())
        }
        Err(err) => {
            app_log::log_event(
                "ERROR",
                "app",
                &format!(
                    "webview2_fallback_failed path={} error={}",
                    fallback_dir.display(),
                    err
                ),
            );
            Err(err)
        }
    }
}

fn main() {
    let startup_instant = std::time::Instant::now();
    app_log::cache_app_log_path();
    install_panic_hook();
    desktop_update::ensure_tls_provider();
    let mut single_instance_guard = if smoke_test_enabled() {
        None
    } else {
        match single_instance::SingleInstanceGuard::try_acquire_default() {
            Ok(Some(guard)) => {
                app_log::log_event(
                    "INFO",
                    "app",
                    &format!(
                        "single_instance ms_since_start={}",
                        startup_instant.elapsed().as_millis()
                    ),
                );
                Some(guard)
            }
            Ok(None) => {
                let holder = spm_selftest::self_test::storage::data_file_path("app.instance.lock")
                    .ok()
                    .and_then(|path| single_instance::SingleInstanceGuard::read_holder_pid(&path));
                app_log::log_event(
                    "WARN",
                    "app",
                    &format!("instance_already_running holder_pid={holder:?}"),
                );
                eprintln!("SPM Self-Test is already running.");
                return;
            }
            Err(err) => {
                app_log::log_event("WARN", "app", &format!("instance_lock_failed error={err}"));
                None
            }
        }
    };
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
    let crash_marker = app_log::read_crash_marker();
    if let Some(marker) = &crash_marker {
        app_log::log_event(
            "WARN",
            "app",
            &format!(
                "previous_crash_detected version={} timestamp={} location={}",
                marker.version, marker.timestamp_utc, marker.location
            ),
        );
    }
    if !smoke_test_enabled() {
        if let Some(prev) = app_log::take_unclean_session_sentinel()
            && crash_marker.is_none()
        {
            app_log::log_event(
                "WARN",
                "app",
                &format!(
                    "unclean_exit_detected prev_pid={} prev_version={} started_at={}",
                    prev.pid, prev.version, prev.started_at
                ),
            );
        }
        let _ = app_log::write_session_sentinel(&app_log::SessionSentinel {
            pid: std::process::id(),
            version: env!("CARGO_PKG_VERSION").to_owned(),
            started_at: chrono::Utc::now().to_rfc3339(),
        });
    }
    log_job_memory("startup");
    if !smoke_test_enabled() {
        spawn_memory_watchdog();
        desktop_update::verify_pending_update_handoff();
        desktop_update::cleanup_stale_portable_binary();
    }
    struct SelfTestEnvLogState {
        was_slow: bool,
        last_summary_at: Option<std::time::Instant>,
        suppressed_count: u64,
    }
    let self_test_env_state = std::sync::Mutex::new(SelfTestEnvLogState {
        was_slow: false,
        last_summary_at: None,
        suppressed_count: 0,
    });
    let context = tauri::generate_context!();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_spm_selftest::Builder::new()
                .adb_resolver(spm_selftest::device_probe::resolve_adb)
                .adb_watcher(false)
                .on_warn(|scope, msg| {
                    match app_log::check_internal_log_rate_limit_for_level("WARN") {
                        app_log::RateDecision::Allow => app_log::log_event("WARN", scope, msg),
                        app_log::RateDecision::AllowWithSuppressed(count) => {
                            app_log::log_event(
                                "WARN",
                                "app_log",
                                &format!(
                                    "suppressed {count} internal log entries due to rate limit"
                                ),
                            );
                            app_log::log_event("WARN", scope, msg);
                        }
                        app_log::RateDecision::Suppress => {}
                    }
                })
                .on_op(move |event| {
                    let is_error = event.error_code.is_some();
                    let mut is_slow = event.elapsed_ms >= 1000;
                    let mut extra_note: Option<String> = None;
                    if event.op == "self_test_env" {
                        let now = std::time::Instant::now();
                        let mut state = self_test_env_state
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        is_slow = if state.was_slow {
                            event.elapsed_ms >= 1500
                        } else {
                            event.elapsed_ms >= 2500
                        };
                        let transitioned = is_slow != state.was_slow;
                        if is_error {
                            state.was_slow = is_slow;
                            let suppressed = std::mem::take(&mut state.suppressed_count);
                            if suppressed > 0 {
                                extra_note = Some(format!("suppressed={suppressed}"));
                            }
                        } else if transitioned {
                            state.was_slow = is_slow;
                            state.last_summary_at = Some(now);
                            let suppressed = std::mem::take(&mut state.suppressed_count);
                            let tag = if is_slow { "slow" } else { "recovered" };
                            extra_note = Some(if suppressed > 0 {
                                format!("transition={tag} suppressed={suppressed}")
                            } else {
                                format!("transition={tag}")
                            });
                        } else if event.elapsed_ms < 250 {
                            return;
                        } else if state.last_summary_at.is_none_or(|t| {
                            now.duration_since(t) >= std::time::Duration::from_secs(60)
                        }) {
                            state.last_summary_at = Some(now);
                            let suppressed = std::mem::take(&mut state.suppressed_count);
                            if suppressed > 0 {
                                extra_note = Some(format!("suppressed={suppressed}"));
                            }
                        } else {
                            state.suppressed_count = state.suppressed_count.saturating_add(1);
                            return;
                        }
                    } else if event.elapsed_ms < 250 && !is_error {
                        return;
                    }
                    let level = if is_error {
                        "ERROR"
                    } else if is_slow {
                        "WARN"
                    } else {
                        "INFO"
                    };
                    let mut line = format!("op={} elapsed_ms={}", event.op, event.elapsed_ms);
                    if let Some(code) = event.error_code.as_deref() {
                        line.push_str(&format!(" error={code}"));
                    }
                    if let Some(note) = extra_note {
                        line.push(' ');
                        line.push_str(&note);
                    }
                    if let Some(obj) = event.meta.as_object()
                        && !obj.is_empty()
                    {
                        line.push_str(&format!(" meta={}", event.meta));
                    }
                    match app_log::check_internal_log_rate_limit_for_level(level) {
                        app_log::RateDecision::Allow => app_log::log_event(level, "perf", &line),
                        app_log::RateDecision::AllowWithSuppressed(count) => {
                            app_log::log_event(
                                "WARN",
                                "app_log",
                                &format!(
                                    "suppressed {count} internal log entries due to rate limit"
                                ),
                            );
                            app_log::log_event(level, "perf", &line);
                        }
                        app_log::RateDecision::Suppress => {}
                    }
                })
                .build(),
        );
    let builder = if context.config().plugins.0.contains_key("updater") {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    let window_tracker = window_state::WindowStateTracker::default();
    let window_tracker_setup = window_tracker.clone();
    builder
        .setup(move |app| {
            create_main_window_resilient(app)?;
            app_log::log_event(
                "INFO",
                "app",
                &format!(
                    "webview_created ms_since_start={}",
                    startup_instant.elapsed().as_millis()
                ),
            );
            if !smoke_test_enabled()
                && let Some(window) = app.get_webview_window("main")
            {
                window_tracker_setup.restore_and_attach(&window);
            }
            if !smoke_test_enabled()
                && let Ok(cache_dir) = resolved_cache_root(app.handle())
            {
                std::thread::spawn(move || {
                    spm_selftest::flash_core::execute::prune_flash_logs(&cache_dir);
                    spm_selftest::flash_core::logs::prune_vendor_logs(&cache_dir);
                });
            }
            device_watcher::start(app.handle().clone());
            if smoke_test_enabled() {
                let handle = app.handle().clone();
                let timeout_secs = std::env::var("SPM_SELFTEST_SMOKE_TIMEOUT_SECS")
                    .ok()
                    .and_then(|v| v.parse::<u64>().ok())
                    .filter(|&v| v > 0)
                    .unwrap_or(45);
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(timeout_secs));
                    app_log::log_event("ERROR", "smoke", "timeout waiting for ui_ready");
                    handle.exit(2);
                });
            }
            app_log::log_event(
                "INFO",
                "app",
                &format!(
                    "setup_done ms_since_start={}",
                    startup_instant.elapsed().as_millis()
                ),
            );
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
            tool_path::add_tool_to_path,
            tool_path::pick_platform_tools,
            direct_flash::flash_tools_scan,
            direct_flash::flash_tools_configure_path,
            direct_flash::flash_tools_reset,
            direct_flash::flash_cache_open_extracted,
            direct_flash::flash_cache_overview,
            direct_flash::flash_cache_migrate_short,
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
            direct_flash::flash_abort_active,
            vendor_flash::vendor_flash_engines,
            vendor_flash::vendor_flash_run,
            firmware_source::check_firmware_source,
            firmware_source::python_download::download_firmware,
            firmware_source::python_download::cancel_firmware_download,
            firmware_source::python_download::flash_route_path,
            firmware_source::python_download::flash_downloader_config_get,
            firmware_source::python_download::flash_downloader_config_save,
            firmware_catalog::read_firmware_catalog,
            app_log_append,
            app_log_overview,
            app_log_update_config,
            app_log_prune_now,
            app_log_export_bundle,
            app_crash_marker_get,
            app_crash_marker_dismiss,
            smoke_mark_ready,
            spm_selftest::host_perf::host_perf_profile,
        ])
        .build(context)
        .expect("SPM self-test runtime")
        .run(move |_app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app_log::log_event("INFO", "app", "shutdown_clean");
                if !smoke_test_enabled() {
                    let _ = app_log::clear_session_sentinel();
                }
                log_job_memory("shutdown");
                if let Some(guard) = single_instance_guard.as_mut() {
                    guard.release();
                }
                window_tracker.flush();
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

#[cfg(test)]
mod webview_recovery_tests {
    use super::is_webview_busy_error_message;

    #[test]
    fn detects_webview2_error_busy_hresult_and_localized_messages() {
        assert!(is_webview_busy_error_message(
            "failed to create webview: WebView2 error: WindowsError(Error { code: HRESULT(0x800700AA), message: \"请求的资源在使用中。\" })"
        ));
        assert!(is_webview_busy_error_message(
            "WebView2 failed with ERROR_BUSY"
        ));
        assert!(is_webview_busy_error_message(
            "The requested resource is in use."
        ));
        assert!(!is_webview_busy_error_message(
            "WebView2 runtime not found (0x80070002)"
        ));
    }
}

#[cfg(test)]
mod memory_watch_tests {
    use super::{MemoryLogAction, MemorySnapshot, MemoryWatchState};
    use std::time::{Duration, Instant};

    fn sample(host_mem_load_pct: u32, self_private_mb: u64, peak_mb: u64) -> MemorySnapshot {
        MemorySnapshot {
            peak_mb,
            total_processes: 10,
            active_processes: 4,
            page_faults: 1234,
            self_ws_mb: self_private_mb + 20,
            self_private_mb,
            handle_count: 300,
            host_mem_load_pct,
            host_avail_mb: 4096,
            host_commit_avail_mb: 8192,
            host_commit_total_mb: 24576,
        }
    }

    #[test]
    fn memory_watch_emits_edge_throttle_growth_and_hysteresis_recovery() {
        let mut state = MemoryWatchState::default();
        let t0 = Instant::now();

        let calm = sample(55, 120, 180);
        assert_eq!(state.evaluate(&calm, t0), MemoryLogAction::SampleInfo);
        assert_eq!(
            state.evaluate(&calm, t0 + Duration::from_secs(60)),
            MemoryLogAction::None
        );
        assert_eq!(
            state.evaluate(&calm, t0 + Duration::from_secs(601)),
            MemoryLogAction::SampleInfo
        );

        let high = sample(91, 140, 200);
        assert_eq!(
            state.evaluate(&high, t0 + Duration::from_secs(660)),
            MemoryLogAction::PressureWarn { transition: "high" }
        );
        assert_eq!(
            state.evaluate(&high, t0 + Duration::from_secs(720)),
            MemoryLogAction::None
        );
        let growth = sample(91, 300, 320);
        assert_eq!(
            state.evaluate(&growth, t0 + Duration::from_secs(780)),
            MemoryLogAction::PressureWarn {
                transition: "growth"
            }
        );
        assert_eq!(
            state.evaluate(&growth, t0 + Duration::from_secs(1081)),
            MemoryLogAction::PressureWarn {
                transition: "sustained"
            }
        );

        let borderline = sample(84, 300, 320);
        assert_eq!(
            state.evaluate(&borderline, t0 + Duration::from_secs(1140)),
            MemoryLogAction::None
        );
        let recovered = sample(70, 200, 320);
        assert_eq!(
            state.evaluate(&recovered, t0 + Duration::from_secs(1200)),
            MemoryLogAction::RecoveredInfo
        );
    }
}
