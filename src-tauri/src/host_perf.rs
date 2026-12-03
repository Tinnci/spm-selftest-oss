use std::path::Path;
use std::sync::OnceLock;

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPerfProfile {
    pub tier: String,
    pub static_score: u8,
    pub logical_cores: usize,
    pub total_ram_mb: u64,
    pub avail_ram_mb: u64,
    pub memory_load_pct: u8,
    pub disk_has_seek_penalty: Option<bool>,
    pub reasons: Vec<String>,
}

pub fn compute_host_perf_profile(
    logical_cores: usize,
    total_ram_mb: u64,
    avail_ram_mb: u64,
    memory_load_pct: u8,
    disk_has_seek_penalty: Option<bool>,
) -> HostPerfProfile {
    let mut reasons = Vec::new();
    let low_ram = total_ram_mb > 0 && total_ram_mb <= 4096;
    let few_cores = logical_cores <= 2;
    let critical_pressure = avail_ram_mb > 0 && avail_ram_mb < 1024 && memory_load_pct >= 90;
    let high_pressure = memory_load_pct >= 88 || (avail_ram_mb > 0 && avail_ram_mb < 1536);

    if low_ram {
        reasons.push("low_ram".to_owned());
    }
    if few_cores {
        reasons.push("few_cores".to_owned());
    }
    if critical_pressure || high_pressure {
        reasons.push("high_memory_pressure".to_owned());
    }
    if disk_has_seek_penalty == Some(true) {
        reasons.push("hdd_storage".to_owned());
    }

    let ram_pts: u8 = if total_ram_mb == 0 {
        20
    } else if total_ram_mb <= 4096 {
        0
    } else if total_ram_mb <= 8192 {
        15
    } else if total_ram_mb <= 16384 {
        28
    } else {
        35
    };

    let core_pts: u8 = if logical_cores <= 2 {
        0
    } else if logical_cores <= 4 {
        15
    } else if logical_cores <= 8 {
        24
    } else {
        30
    };

    let disk_pts: u8 = match disk_has_seek_penalty {
        Some(true) => 0,
        Some(false) => 20,
        None => 12,
    };

    let pressure_pts: u8 = if high_pressure {
        0
    } else if memory_load_pct >= 75 {
        7
    } else {
        15
    };

    let static_score = ram_pts + core_pts + disk_pts + pressure_pts;
    let hard_override = low_ram || few_cores || critical_pressure;
    let tier = if hard_override || static_score < 40 {
        "low"
    } else if static_score >= 75 {
        "high"
    } else {
        "normal"
    };

    HostPerfProfile {
        tier: tier.to_owned(),
        static_score,
        logical_cores,
        total_ram_mb,
        avail_ram_mb,
        memory_load_pct,
        disk_has_seek_penalty,
        reasons,
    }
}

#[cfg(windows)]
fn query_memory_mb() -> (u64, u64, u8) {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
    if ok == 0 {
        return (0, 0, 0);
    }
    let total_mb = status.ullTotalPhys / (1024 * 1024);
    let avail_mb = status.ullAvailPhys / (1024 * 1024);
    let load_pct = status.dwMemoryLoad.min(100) as u8;
    (total_mb, avail_mb, load_pct)
}

#[cfg(windows)]
fn drive_letter_for_path(path: Option<&Path>) -> char {
    use std::path::{Component, Prefix};

    if let Some(target) = path
        && let Some(Component::Prefix(prefix)) = target.components().next()
    {
        match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                return (letter as char).to_ascii_uppercase();
            }
            _ => {}
        }
    }
    std::env::var("LOCALAPPDATA")
        .or_else(|_| std::env::var("SystemDrive"))
        .ok()
        .and_then(|value| value.chars().next())
        .filter(|ch| ch.is_ascii_alphabetic())
        .unwrap_or('C')
        .to_ascii_uppercase()
}

#[cfg(windows)]
fn query_disk_seek_penalty_for_path(path: Option<&Path>) -> Option<bool> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };

    #[repr(C)]
    struct StoragePropertyQuery {
        property_id: u32,
        query_type: u32,
        additional_parameters: [u8; 1],
    }

    #[repr(C)]
    struct DeviceSeekPenaltyDescriptor {
        version: u32,
        size: u32,
        incurs_seek_penalty: u8,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn DeviceIoControl(
            h_device: HANDLE,
            dw_io_control_code: u32,
            lp_in_buffer: *const c_void,
            n_in_buffer_size: u32,
            lp_out_buffer: *mut c_void,
            n_out_buffer_size: u32,
            lp_bytes_returned: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
    }

    const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;
    const STORAGE_DEVICE_SEEK_PENALTY_PROPERTY: u32 = 7;

    let drive_letter = drive_letter_for_path(path);
    let volume = format!(r"\\.\{drive_letter}:");
    let wide: Vec<u16> = std::ffi::OsStr::new(&volume)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(),
            OPEN_EXISTING,
            0,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return None;
    }

    let query = StoragePropertyQuery {
        property_id: STORAGE_DEVICE_SEEK_PENALTY_PROPERTY,
        query_type: 0,
        additional_parameters: [0],
    };
    let mut desc = DeviceSeekPenaltyDescriptor {
        version: 0,
        size: 0,
        incurs_seek_penalty: 0,
    };
    let mut returned = 0_u32;
    let ok = unsafe {
        DeviceIoControl(
            handle,
            IOCTL_STORAGE_QUERY_PROPERTY,
            (&raw const query).cast::<c_void>(),
            std::mem::size_of::<StoragePropertyQuery>() as u32,
            (&raw mut desc).cast::<c_void>(),
            std::mem::size_of::<DeviceSeekPenaltyDescriptor>() as u32,
            &raw mut returned,
            std::ptr::null_mut(),
        )
    };
    unsafe {
        CloseHandle(handle);
    }
    if ok != 0 && returned as usize >= std::mem::size_of::<DeviceSeekPenaltyDescriptor>() {
        Some(desc.incurs_seek_penalty != 0)
    } else {
        None
    }
}

#[cfg(not(windows))]
fn query_memory_mb() -> (u64, u64, u8) {
    let Ok(raw) = std::fs::read_to_string("/proc/meminfo") else {
        return (0, 0, 0);
    };
    let mut total_kb = 0_u64;
    let mut avail_kb = 0_u64;
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total_kb = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0);
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            avail_kb = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0);
        }
    }
    let total_mb = total_kb / 1024;
    let avail_mb = avail_kb / 1024;
    let load_pct = if total_kb > 0 {
        let used = total_kb.saturating_sub(avail_kb);
        ((used * 100) / total_kb).min(100) as u8
    } else {
        0
    };
    (total_mb, avail_mb, load_pct)
}

#[cfg(not(windows))]
fn query_disk_seek_penalty_for_path(_path: Option<&Path>) -> Option<bool> {
    None
}

pub fn is_path_on_hdd(path: &Path) -> bool {
    query_disk_seek_penalty_for_path(Some(path)) == Some(true)
}

pub fn live_host_perf_profile(path: Option<&Path>) -> HostPerfProfile {
    let logical_cores = std::thread::available_parallelism()
        .map(std::num::NonZeroUsize::get)
        .unwrap_or(2);
    let (total_ram_mb, avail_ram_mb, memory_load_pct) = query_memory_mb();
    let disk_has_seek_penalty = query_disk_seek_penalty_for_path(path);
    compute_host_perf_profile(
        logical_cores,
        total_ram_mb,
        avail_ram_mb,
        memory_load_pct,
        disk_has_seek_penalty,
    )
}

pub fn detect_host_perf_profile() -> HostPerfProfile {
    live_host_perf_profile(None)
}

pub fn cached_host_perf_profile() -> &'static HostPerfProfile {
    static PROFILE: OnceLock<HostPerfProfile> = OnceLock::new();
    PROFILE.get_or_init(detect_host_perf_profile)
}

pub fn is_low_perf_or_hdd_host() -> bool {
    let profile = cached_host_perf_profile();
    profile.tier == "low" || profile.disk_has_seek_penalty == Some(true)
}

pub fn is_low_perf_or_hdd_for_path(path: &Path) -> bool {
    let profile = live_host_perf_profile(Some(path));
    profile.tier == "low" || profile.disk_has_seek_penalty == Some(true)
}

#[tauri::command]
pub fn host_perf_profile() -> HostPerfProfile {
    cached_host_perf_profile().clone()
}

#[cfg(test)]
mod tests {
    use super::compute_host_perf_profile;

    #[test]
    fn hard_overrides_force_low_tier_with_reasons() {
        let low_ram = compute_host_perf_profile(8, 4096, 2048, 50, Some(false));
        assert_eq!(low_ram.tier, "low");
        assert!(low_ram.reasons.contains(&"low_ram".to_owned()));

        let few_cores = compute_host_perf_profile(2, 16384, 8192, 40, Some(false));
        assert_eq!(few_cores.tier, "low");
        assert!(few_cores.reasons.contains(&"few_cores".to_owned()));

        let pressure = compute_host_perf_profile(8, 16384, 800, 95, Some(false));
        assert_eq!(pressure.tier, "low");
        assert!(
            pressure
                .reasons
                .contains(&"high_memory_pressure".to_owned())
        );
    }

    #[test]
    fn classifies_hdd_low_normal_and_high_tiers() {
        let hdd_entry = compute_host_perf_profile(4, 8192, 2048, 78, Some(true));
        assert_eq!(hdd_entry.static_score, 37);
        assert_eq!(hdd_entry.tier, "low");
        assert!(hdd_entry.reasons.contains(&"hdd_storage".to_owned()));

        let normal = compute_host_perf_profile(4, 8192, 4096, 50, Some(false));
        assert_eq!(normal.static_score, 65);
        assert_eq!(normal.tier, "normal");

        let high = compute_host_perf_profile(12, 32768, 20000, 35, Some(false));
        assert_eq!(high.static_score, 100);
        assert_eq!(high.tier, "high");
        assert!(high.reasons.is_empty());
    }

    #[test]
    fn live_host_perf_profile_probes_current_host_and_target_path() {
        let general = super::live_host_perf_profile(None);
        assert!(general.logical_cores >= 1);
        assert!(matches!(general.tier.as_str(), "low" | "normal" | "high"));

        let temp_dir = std::env::temp_dir();
        let targeted = super::live_host_perf_profile(Some(&temp_dir));
        assert!(targeted.logical_cores >= 1);
        assert!(matches!(targeted.tier.as_str(), "low" | "normal" | "high"));
        let _ = super::is_path_on_hdd(&temp_dir);
    }
}
