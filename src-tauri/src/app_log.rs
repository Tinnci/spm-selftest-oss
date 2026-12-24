use std::collections::HashMap;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock, TryLockError};
use std::time::{Duration, Instant, SystemTime};

use regex::{NoExpand, Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::self_test;

const MAX_LOG_MESSAGE_BYTES: usize = 4096;
const MAX_LOG_SCOPE_CHARS: usize = 64;
const MAX_CRASH_MARKER_BYTES: u64 = 64 * 1024;
const MAX_BUNDLE_APP_LOG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_BUNDLE_CONFIG_BYTES: u64 = 64 * 1024;
const MAX_BUNDLE_FLASH_LOG_BYTES: u64 = 64 * 1024;
const MAX_BUNDLE_FLASH_LOGS: usize = 5;
const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(1);
const RATE_LIMIT_MAX_PER_WINDOW: u32 = 60;
const ROTATE_LOCK_RETRIES: usize = 5;
const ROTATE_LOCK_RETRY_MS: u64 = 15;

#[derive(Debug, Clone)]
struct CachedLogConfig {
    config: LogConfig,
    stamp: Option<(u64, SystemTime)>,
}

#[derive(Debug, Default)]
struct LogConfigCache {
    generation: u64,
    entries: HashMap<PathBuf, CachedLogConfig>,
}

static APP_LOG_LOCK: Mutex<()> = Mutex::new(());
static CACHED_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
static CACHED_APP_LOG_PATH: OnceLock<PathBuf> = OnceLock::new();
static LOG_CONFIG_CACHE: Mutex<Option<LogConfigCache>> = Mutex::new(None);
static APP_LOG_RATE_STATE: Mutex<Option<RateWindow>> = Mutex::new(None);
static INTERNAL_LOG_RATE_STATE: Mutex<Option<RateWindow>> = Mutex::new(None);
static BUNDLE_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
static LOG_ERROR_COUNT: AtomicU64 = AtomicU64::new(0);
static ROTATION_ERROR_COUNT: AtomicU64 = AtomicU64::new(0);
static SERIAL_KV_RE: OnceLock<Regex> = OnceLock::new();
static CLI_SERIAL_RE: OnceLock<Regex> = OnceLock::new();
static DEVICE_SERIAL_RE: OnceLock<Regex> = OnceLock::new();
static HOME_UNIX_RE: OnceLock<Regex> = OnceLock::new();
static HOME_WIN_RE: OnceLock<Regex> = OnceLock::new();

#[derive(Debug, Clone)]
struct RateWindow {
    window_start: Instant,
    count: u32,
    suppressed: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RateDecision {
    Allow,
    AllowWithSuppressed(u32),
    Suppress,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogConfig {
    pub max_flash_log_files: usize,
    pub max_flash_log_days: u64,
    pub max_flash_log_mb: u64,
    pub max_app_log_mb: u64,
}

impl Default for LogConfig {
    fn default() -> Self {
        Self {
            max_flash_log_files: 100,
            max_flash_log_days: 30,
            max_flash_log_mb: 50,
            max_app_log_mb: 2,
        }
    }
}

impl LogConfig {
    pub fn clamped(self) -> Self {
        Self {
            max_flash_log_files: self.max_flash_log_files.clamp(10, 500),
            max_flash_log_days: self.max_flash_log_days.clamp(1, 365),
            max_flash_log_mb: self.max_flash_log_mb.clamp(10, 500),
            max_app_log_mb: self.max_app_log_mb.clamp(1, 20),
        }
    }
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLevelCounts {
    pub debug: u64,
    pub info: u64,
    pub warn: u64,
    pub error: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSentinel {
    pub pid: u32,
    pub version: String,
    pub started_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogOverview {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub config: LogConfig,
    pub app_log_path: String,
    pub app_log_bytes: u64,
    pub app_log_backup_bytes: u64,
    pub flash_log_dir: String,
    pub flash_log_count: usize,
    pub flash_log_bytes: u64,
    pub other_flash_log_bytes: u64,
    pub vendor_log_count: usize,
    pub vendor_log_bytes: u64,
    pub health: String,
    pub anomalies: Vec<String>,
    pub has_crash_marker: bool,
    pub log_error_count: u64,
    pub rotation_error_count: u64,
    pub level_counts: Option<LogLevelCounts>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogPruneResponse {
    pub overview: LogOverview,
    pub deleted_count: usize,
    pub deleted_vendor_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashMarker {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub version: String,
    pub os: String,
    pub arch: String,
    pub pid: u32,
    pub thread: String,
    pub location: String,
    pub message: String,
    pub timestamp_utc: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticBundleResult {
    pub path: String,
    pub size_bytes: u64,
    pub included_files: usize,
    pub has_crash_marker: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BundleFlashLogEntry {
    name: String,
    size_bytes: u64,
    truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticBundleMetadata {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    app_version: String,
    os: String,
    arch: String,
    exported_at_utc: String,
    data_dir: String,
    cache_dir: String,
    app_log_bytes: u64,
    app_log_backup_bytes: u64,
    flash_log_count: usize,
    flash_log_bytes: u64,
    other_flash_log_bytes: u64,
    vendor_log_count: usize,
    vendor_log_bytes: u64,
    health: String,
    anomalies: Vec<String>,
    has_crash_marker: bool,
    log_error_count: u64,
    rotation_error_count: u64,
    level_counts: Option<LogLevelCounts>,
    recent_flash_logs: Vec<BundleFlashLogEntry>,
    entries: Vec<String>,
}

pub fn log_config_path() -> Result<PathBuf, String> {
    crate::self_test::storage::data_file_path("log-config.json")
}

fn file_stamp(path: &Path) -> Option<(u64, SystemTime)> {
    fs::symlink_metadata(path)
        .ok()
        .filter(|meta| meta.is_file())
        .and_then(|meta| Some((meta.len(), meta.modified().ok()?)))
}

fn load_log_config_with_cache(
    cache: &Mutex<Option<LogConfigCache>>,
    path: &Path,
    mut warn: impl FnMut(&str),
) -> LogConfig {
    let disk_stamp = file_stamp(path);
    let start_gen = {
        let guard = cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let state = guard.as_ref();
        if let Some(entry) = state.and_then(|s| s.entries.get(path))
            && entry.stamp == disk_stamp
        {
            return entry.config.clone();
        }
        state.map(|s| s.generation).unwrap_or(0)
    };
    let (loaded, backup): (LogConfig, Option<PathBuf>) =
        crate::self_test::storage::load_json_or_backup_default(path);
    if let Some(backup_path) = backup {
        warn(&format!(
            "corrupt_log_config_backed_up path={}",
            backup_path.display()
        ));
    }
    let loaded = loaded.clamped();
    let after_stamp = file_stamp(path);
    let mut guard = cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = guard.get_or_insert_with(LogConfigCache::default);
    if state.generation == start_gen {
        if state.entries.len() >= 64 && !state.entries.contains_key(path) {
            state.entries.clear();
        }
        state.entries.insert(
            path.to_path_buf(),
            CachedLogConfig {
                config: loaded.clone(),
                stamp: after_stamp,
            },
        );
    }
    loaded
}

pub fn load_log_config_from_with_warn(path: &Path, warn: impl FnMut(&str)) -> LogConfig {
    load_log_config_with_cache(&LOG_CONFIG_CACHE, path, warn)
}

pub fn load_log_config_from(path: &Path) -> LogConfig {
    load_log_config_from_with_warn(path, |_| {})
}

pub fn load_log_config() -> LogConfig {
    let mut warning = None;
    let cfg = log_config_path()
        .map(|path| {
            load_log_config_from_with_warn(&path, |msg| {
                warning = Some(msg.to_owned());
            })
        })
        .unwrap_or_default();
    if let Some(msg) = warning {
        log_event("WARN", "app_log", &msg);
    }
    cfg
}

fn save_log_config_to_with_cache(
    cache: &Mutex<Option<LogConfigCache>>,
    path: &Path,
    config: LogConfig,
) -> Result<LogConfig, String> {
    let clamped = config.clamped();
    crate::self_test::storage::save_json_atomic(path, &clamped)?;
    let stamp = file_stamp(path);
    let mut guard = cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = guard.get_or_insert_with(LogConfigCache::default);
    state.generation = state.generation.saturating_add(1);
    if state.entries.len() >= 64 && !state.entries.contains_key(path) {
        state.entries.clear();
    }
    state.entries.insert(
        path.to_path_buf(),
        CachedLogConfig {
            config: clamped.clone(),
            stamp,
        },
    );
    Ok(clamped)
}

pub fn save_log_config_to(path: &Path, config: LogConfig) -> Result<LogConfig, String> {
    save_log_config_to_with_cache(&LOG_CONFIG_CACHE, path, config)
}

pub fn save_log_config(config: LogConfig) -> Result<LogConfig, String> {
    let path = log_config_path()?;
    save_log_config_to(&path, config)
}

pub fn app_log_file_path() -> Result<PathBuf, String> {
    let dir = self_test::data_dir().map_err(|error| {
        error
            .message
            .unwrap_or_else(|| format!("Storage error: {}", error.code))
    })?;
    Ok(dir.join("logs").join("app.log"))
}

pub fn cache_app_log_path() {
    if let Ok(dir) = self_test::data_dir() {
        let _ = CACHED_DATA_DIR.set(dir.clone());
        let _ = CACHED_APP_LOG_PATH.set(dir.join("logs").join("app.log"));
    }
}

pub fn try_data_dir_nonblocking() -> Option<PathBuf> {
    if let Some(cached) = CACHED_DATA_DIR.get() {
        return Some(cached.clone());
    }
    let cfg = self_test::storage::try_storage_config()?;
    let non_empty = |key: &str| std::env::var_os(key).filter(|value| !value.is_empty());
    let dir = if let Some(root) = cfg.root_override {
        root
    } else if let Some(root) = non_empty("SPM_SELFTEST_HOME") {
        PathBuf::from(root)
    } else if let Some(root) = cfg.legacy_env_vars.iter().find_map(|key| non_empty(key)) {
        PathBuf::from(root)
    } else {
        self_test::storage::platform_base()?.join("SPM-SelfTest")
    };
    Some(dir)
}

pub fn try_app_log_file_path_nonblocking() -> Option<PathBuf> {
    if let Some(cached) = CACHED_APP_LOG_PATH.get() {
        return Some(cached.clone());
    }
    Some(try_data_dir_nonblocking()?.join("logs").join("app.log"))
}

pub fn crash_marker_path_in(data_dir: &Path) -> PathBuf {
    data_dir.join("crash-marker.json")
}

pub fn crash_marker_path() -> Result<PathBuf, String> {
    self_test::storage::data_file_path("crash-marker.json")
}

pub fn try_crash_marker_path_nonblocking() -> Option<PathBuf> {
    Some(crash_marker_path_in(&try_data_dir_nonblocking()?))
}

pub fn write_crash_marker_to(path: &Path, marker: &CrashMarker) {
    let sanitized = CrashMarker {
        schema_version: marker.schema_version.max(1),
        version: sanitize_scope(&marker.version),
        os: sanitize_scope(&marker.os),
        arch: sanitize_scope(&marker.arch),
        pid: marker.pid,
        thread: sanitize_scope(&marker.thread),
        location: sanitize_message(&marker.location),
        message: sanitize_message(&marker.message),
        timestamp_utc: sanitize_scope(&marker.timestamp_utc),
    };
    let Ok(bytes) = serde_json::to_vec_pretty(&sanitized) else {
        return;
    };
    let target = if path
        .parent()
        .is_some_and(|parent| parent.as_os_str().is_empty())
    {
        Path::new(".").join(path)
    } else {
        path.to_path_buf()
    };
    let _ = crate::self_test::storage::write_atomic(&target, &bytes);
}

pub fn write_crash_marker(marker: &CrashMarker) {
    if let Some(path) = try_crash_marker_path_nonblocking() {
        write_crash_marker_to(&path, marker);
    }
}

pub fn read_crash_marker_from(path: &Path) -> Option<CrashMarker> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_CRASH_MARKER_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn read_crash_marker() -> Option<CrashMarker> {
    let path = crash_marker_path().ok()?;
    read_crash_marker_from(&path)
}

pub fn dismiss_crash_marker_from(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

pub fn dismiss_crash_marker() -> Result<(), String> {
    let path = crash_marker_path()?;
    dismiss_crash_marker_from(&path)
}

pub fn session_sentinel_path_in(data_dir: &Path) -> PathBuf {
    data_dir.join("session.json")
}

pub fn session_sentinel_path() -> Result<PathBuf, String> {
    self_test::storage::data_file_path("session.json")
}

pub fn write_session_sentinel_to(path: &Path, sentinel: &SessionSentinel) -> Result<(), String> {
    let sanitized = SessionSentinel {
        pid: sentinel.pid,
        version: sanitize_scope(&sentinel.version),
        started_at: sanitize_scope(&sentinel.started_at),
    };
    let bytes = serde_json::to_vec_pretty(&sanitized).map_err(|err| err.to_string())?;
    let target = if path
        .parent()
        .is_some_and(|parent| parent.as_os_str().is_empty())
    {
        Path::new(".").join(path)
    } else {
        path.to_path_buf()
    };
    crate::self_test::storage::write_atomic(&target, &bytes).map_err(|error| {
        error
            .message
            .unwrap_or_else(|| format!("Storage error: {}", error.code))
    })
}

pub fn write_session_sentinel(sentinel: &SessionSentinel) -> Result<(), String> {
    let path = session_sentinel_path()?;
    write_session_sentinel_to(&path, sentinel)
}

pub fn clear_session_sentinel_from(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

pub fn clear_session_sentinel() -> Result<(), String> {
    let path = session_sentinel_path()?;
    clear_session_sentinel_from(&path)
}

pub fn take_unclean_session_sentinel_from(path: &Path) -> Option<SessionSentinel> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let parsed = if meta.len() <= MAX_CRASH_MARKER_BYTES {
        fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<SessionSentinel>(&bytes).ok())
    } else {
        None
    };
    let _ = fs::remove_file(path);
    parsed
}

pub fn take_unclean_session_sentinel() -> Option<SessionSentinel> {
    let path = session_sentinel_path().ok()?;
    take_unclean_session_sentinel_from(&path)
}

pub fn validate_log_level(level: &str) -> Result<&'static str, String> {
    match level.trim().to_ascii_uppercase().as_str() {
        "DEBUG" => Ok("DEBUG"),
        "INFO" => Ok("INFO"),
        "WARN" => Ok("WARN"),
        "ERROR" => Ok("ERROR"),
        other => Err(format!("invalid log level: {}", sanitize_scope(other))),
    }
}

fn normalize_log_level(level: &str) -> &'static str {
    validate_log_level(level).unwrap_or("INFO")
}

fn strip_ansi_sequences(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{009b}' {
            for next in chars.by_ref() {
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
            continue;
        }
        if matches!(
            ch,
            '\u{0090}' | '\u{0098}' | '\u{009d}' | '\u{009e}' | '\u{009f}'
        ) {
            let mut prev_esc = false;
            for next in chars.by_ref() {
                if next == '\x07' || next == '\u{009c}' || (prev_esc && next == '\\') {
                    break;
                }
                prev_esc = next == '\x1b';
            }
            continue;
        }
        if ch == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                    continue;
                }
                Some(']') | Some('P') | Some('X') | Some('^') | Some('_') => {
                    chars.next();
                    let mut prev_esc = false;
                    for next in chars.by_ref() {
                        if next == '\x07' || (prev_esc && next == '\\') {
                            break;
                        }
                        prev_esc = next == '\x1b';
                    }
                    continue;
                }
                Some(_) => {
                    chars.next();
                    continue;
                }
                None => continue,
            }
        }
        out.push(ch);
    }
    out
}

fn is_bidi_or_line_sep(ch: char) -> bool {
    matches!(
        ch,
        '\u{0085}'
            | '\u{061c}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}'
    )
}

fn clean_control_chars(input: &str) -> String {
    let stripped = strip_ansi_sequences(input);
    let mut out = String::with_capacity(stripped.len());
    for ch in stripped.chars() {
        if ch == '\r' || ch == '\n' || ch == '\t' || is_bidi_or_line_sep(ch) {
            if matches!(
                ch,
                '\r' | '\n' | '\t' | '\u{0085}' | '\u{2028}' | '\u{2029}'
            ) {
                out.push(' ');
            }
            continue;
        }
        if (ch as u32) < 0x20 || ch == '\x7f' || ('\u{0080}'..='\u{009f}').contains(&ch) {
            continue;
        }
        out.push(ch);
    }
    out
}

fn truncate_utf8_bytes(input: &str, max_bytes: usize) -> String {
    if input.len() <= max_bytes {
        return input.to_owned();
    }
    let ellipsis = '…';
    let budget = max_bytes.saturating_sub(ellipsis.len_utf8());
    let mut end = budget.min(input.len());
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    let mut truncated = input[..end].to_owned();
    truncated.push(ellipsis);
    truncated
}

pub fn sanitize_message(message: &str) -> String {
    let cleaned = clean_control_chars(message);
    let trimmed = cleaned.trim();
    truncate_utf8_bytes(trimmed, MAX_LOG_MESSAGE_BYTES)
}

pub fn sanitize_scope(scope: &str) -> String {
    let cleaned = clean_control_chars(scope);
    let mapped: String = cleaned
        .trim()
        .chars()
        .map(|ch| if ch == '[' || ch == ']' { '_' } else { ch })
        .take(MAX_LOG_SCOPE_CHARS)
        .collect();
    let trimmed = mapped.trim();
    if trimmed.is_empty() {
        "app".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn check_rate_limit_at(
    state: &mut Option<RateWindow>,
    now: Instant,
    max_per_window: u32,
) -> RateDecision {
    match state {
        Some(win) if now.duration_since(win.window_start) < RATE_LIMIT_WINDOW => {
            if win.count < max_per_window {
                win.count += 1;
                RateDecision::Allow
            } else {
                win.suppressed = win.suppressed.saturating_add(1);
                RateDecision::Suppress
            }
        }
        _ => {
            let prev_suppressed = state.as_ref().map(|w| w.suppressed).unwrap_or(0);
            *state = Some(RateWindow {
                window_start: now,
                count: 1,
                suppressed: 0,
            });
            if prev_suppressed > 0 {
                RateDecision::AllowWithSuppressed(prev_suppressed)
            } else {
                RateDecision::Allow
            }
        }
    }
}

fn check_rate_limit_for_level_at(
    state: &mut Option<RateWindow>,
    level: &str,
    now: Instant,
    max_per_window: u32,
) -> RateDecision {
    if normalize_log_level(level) == "ERROR" {
        return RateDecision::Allow;
    }
    check_rate_limit_at(state, now, max_per_window)
}

pub fn check_app_log_rate_limit() -> RateDecision {
    let mut guard = APP_LOG_RATE_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    check_rate_limit_at(&mut guard, Instant::now(), RATE_LIMIT_MAX_PER_WINDOW)
}

pub fn check_app_log_rate_limit_for_level(level: &str) -> RateDecision {
    let mut guard = APP_LOG_RATE_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    check_rate_limit_for_level_at(&mut guard, level, Instant::now(), RATE_LIMIT_MAX_PER_WINDOW)
}

pub fn check_internal_log_rate_limit() -> RateDecision {
    let mut guard = INTERNAL_LOG_RATE_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    check_rate_limit_at(&mut guard, Instant::now(), RATE_LIMIT_MAX_PER_WINDOW)
}

pub fn check_internal_log_rate_limit_for_level(level: &str) -> RateDecision {
    let mut guard = INTERNAL_LOG_RATE_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    check_rate_limit_for_level_at(&mut guard, level, Instant::now(), RATE_LIMIT_MAX_PER_WINDOW)
}

fn replace_file_atomic(tmp: &Path, dest: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
        };

        let src: Vec<u16> = tmp.as_os_str().encode_wide().chain([0]).collect();
        let dst: Vec<u16> = dest.as_os_str().encode_wide().chain([0]).collect();
        let ok = unsafe {
            MoveFileExW(
                src.as_ptr(),
                dst.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok == 0 {
            Err(std::io::Error::last_os_error().to_string())
        } else {
            Ok(())
        }
    }
    #[cfg(not(windows))]
    {
        fs::rename(tmp, dest).map_err(|err| err.to_string())
    }
}

pub fn rotated_log_path(path: &Path) -> PathBuf {
    let mut name: OsString = path
        .file_name()
        .map(OsString::from)
        .unwrap_or_else(|| OsString::from("app.log"));
    name.push(".1");
    match path.parent() {
        Some(parent) => parent.join(name),
        None => PathBuf::from(name),
    }
}

struct RotateLockGuard {
    file: Option<File>,
}

impl Drop for RotateLockGuard {
    fn drop(&mut self) {
        if let Some(file) = self.file.take() {
            let _ = file.unlock();
        }
    }
}

fn acquire_rotate_lock(path: &Path) -> Option<RotateLockGuard> {
    let mut name: OsString = path
        .file_name()
        .map(OsString::from)
        .unwrap_or_else(|| OsString::from("app.log"));
    name.push(".lock");
    let lock_path = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.join(&name))
        .unwrap_or_else(|| PathBuf::from(&name));
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .ok()?;
    for attempt in 0..ROTATE_LOCK_RETRIES {
        match file.try_lock() {
            Ok(()) => return Some(RotateLockGuard { file: Some(file) }),
            Err(std::fs::TryLockError::WouldBlock) => {
                if attempt + 1 < ROTATE_LOCK_RETRIES {
                    std::thread::sleep(Duration::from_millis(ROTATE_LOCK_RETRY_MS));
                }
            }
            Err(std::fs::TryLockError::Error(_)) => return None,
        }
    }
    None
}

fn try_rotate_log(path: &Path, max_bytes: u64) {
    if max_bytes == 0 {
        return;
    }
    let Ok(meta) = fs::symlink_metadata(path) else {
        return;
    };
    if !meta.is_file() || meta.len() < max_bytes {
        return;
    }
    let Some(_lock) = acquire_rotate_lock(path) else {
        ROTATION_ERROR_COUNT.fetch_add(1, Ordering::Relaxed);
        if cfg!(debug_assertions) {
            eprintln!(
                "WARN [app_log] rotation lock acquisition failed for {}",
                path.display()
            );
        }
        return;
    };
    let Ok(meta_locked) = fs::symlink_metadata(path) else {
        return;
    };
    if !meta_locked.is_file() || meta_locked.len() < max_bytes {
        return;
    }
    let backup = rotated_log_path(path);
    let mut rotated = false;
    for attempt in 0..3 {
        if replace_file_atomic(path, &backup).is_ok() {
            rotated = true;
            break;
        }
        if attempt < 2 {
            std::thread::sleep(Duration::from_millis(ROTATE_LOCK_RETRY_MS));
        }
    }
    if !rotated {
        ROTATION_ERROR_COUNT.fetch_add(1, Ordering::Relaxed);
        if cfg!(debug_assertions) {
            eprintln!("WARN [app_log] rotation failed for {}", path.display());
        }
    }
}

fn format_log_line(level: &str, scope: &str, message: &str) -> String {
    format!(
        "[{}] [{}] [{}] {}",
        chrono::Utc::now().to_rfc3339(),
        normalize_log_level(level),
        sanitize_scope(scope),
        sanitize_message(message)
    )
}

fn write_log_line(
    path: &Path,
    level: &str,
    scope: &str,
    message: &str,
    max_bytes: u64,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    try_rotate_log(path, max_bytes);
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| error.to_string())?;
    let line = format_log_line(level, scope, message);
    writeln!(file, "{line}").map_err(|error| error.to_string())
}

pub fn append_log_to_with_limit(
    path: &Path,
    level: &str,
    scope: &str,
    message: &str,
    max_bytes: u64,
) -> Result<(), String> {
    let _guard = APP_LOG_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    write_log_line(path, level, scope, message, max_bytes)
}

pub fn append_log_to(path: &Path, level: &str, scope: &str, message: &str) -> Result<(), String> {
    let max_bytes = load_log_config().max_app_log_mb.saturating_mul(1024 * 1024);
    append_log_to_with_limit(path, level, scope, message, max_bytes)
}

pub fn append_panic_log_to(path: &Path, message: &str, max_bytes: u64) {
    let sanitized = format_log_line("ERROR", "panic", message);
    let guard = match APP_LOG_LOCK.try_lock() {
        Ok(guard) => Some(guard),
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    };
    let written = if let Some(_guard) = guard {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            let _ = fs::create_dir_all(parent);
        }
        try_rotate_log(path, max_bytes);
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .and_then(|mut file| {
                writeln!(file, "{sanitized}")?;
                file.flush()?;
                let _ = file.sync_data();
                Ok(())
            })
            .is_ok()
    } else {
        false
    };
    if !written {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{sanitized}");
            let _ = file.flush();
            let _ = file.sync_data();
        }
    }
}

pub fn append_panic_log(message: &str) {
    if let Some(path) = try_app_log_file_path_nonblocking() {
        let cfg_path = try_data_dir_nonblocking().map(|dir| dir.join("log-config.json"));
        let max_bytes = LOG_CONFIG_CACHE
            .try_lock()
            .ok()
            .and_then(|guard| {
                let state = guard.as_ref()?;
                let key = cfg_path.as_ref()?;
                state
                    .entries
                    .get(key)
                    .map(|entry| entry.config.max_app_log_mb)
            })
            .unwrap_or_else(|| LogConfig::default().max_app_log_mb)
            .saturating_mul(1024 * 1024);
        append_panic_log_to(&path, message, max_bytes);
    }
}

pub fn log_event(level: &str, scope: &str, message: &str) {
    let result = app_log_file_path().and_then(|path| append_log_to(&path, level, scope, message));
    if let Err(err) = result {
        LOG_ERROR_COUNT.fetch_add(1, Ordering::Relaxed);
        if cfg!(debug_assertions) {
            eprintln!("WARN [app_log] failed writing log ({level}/{scope}): {err}");
        }
    }
}

pub fn log_error_count() -> u64 {
    LOG_ERROR_COUNT.load(Ordering::Relaxed)
}

pub fn ensure_app_log_file() -> Result<String, String> {
    let path = app_log_file_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    if !path.exists() {
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(|error| error.to_string())?;
    }
    Ok(path.to_string_lossy().into_owned())
}

fn non_symlink_file_len(path: &Path) -> u64 {
    fs::symlink_metadata(path)
        .ok()
        .filter(|meta| meta.is_file())
        .map(|meta| meta.len())
        .unwrap_or(0)
}

fn collect_redaction_patterns() -> Vec<(String, &'static str)> {
    let mut patterns = Vec::new();
    for (var, token) in [
        ("LOCALAPPDATA", "<LOCALAPPDATA>"),
        ("APPDATA", "<APPDATA>"),
        ("USERPROFILE", "<USERPROFILE>"),
        ("HOME", "<HOME>"),
    ] {
        let Some(raw) = std::env::var_os(var) else {
            continue;
        };
        let value = raw.to_string_lossy();
        let trimmed = value.trim_end_matches(['/', '\\']);
        if trimmed.len() < 3 {
            continue;
        }
        patterns.push((trimmed.to_owned(), token));
        let forward = trimmed.replace('\\', "/");
        if forward != trimmed {
            patterns.push((forward, token));
        }
        let backward = trimmed.replace('/', "\\");
        if backward != trimmed {
            patterns.push((backward, token));
        }
    }
    patterns.sort_by_key(|(pat, _)| std::cmp::Reverse(pat.len()));
    patterns.dedup_by(|a, b| a.0 == b.0);
    patterns
}

fn replace_env_pattern(input: &str, needle: &str, token: &str, case_insensitive: bool) -> String {
    if !case_insensitive {
        return input.replace(needle, token);
    }
    RegexBuilder::new(&regex::escape(needle))
        .case_insensitive(true)
        .build()
        .map(|re| re.replace_all(input, NoExpand(token)).into_owned())
        .unwrap_or_else(|_| input.replace(needle, token))
}

fn redact_diagnostic_text_with_case(
    input: &str,
    patterns: &[(String, &'static str)],
    case_insensitive_paths: bool,
) -> String {
    let mut out = input.to_owned();
    for (needle, token) in patterns {
        if needle.len() >= 3 {
            out = replace_env_pattern(&out, needle.as_str(), token, case_insensitive_paths);
        }
    }
    let home_unix =
        HOME_UNIX_RE.get_or_init(|| Regex::new(r"(/(?:home|Users)/)[^/\s:,;\x22\x27\]]+").unwrap());
    let home_win = HOME_WIN_RE.get_or_init(|| {
        Regex::new(r"(?i)([A-Z]:[\\/]+Users[\\/]+)[^\\/\s:,;\x22\x27\]]+").unwrap()
    });
    let serial_kv = SERIAL_KV_RE.get_or_init(|| {
        Regex::new(
            r"(?i)(^|[^A-Za-z0-9_])((?:fastboot_serial|adb_serial|device_serial|serial))([\x22\x27]?\s*[:=]\s*[\x22\x27]?)([^\s,;\]\}\x22\x27]+)",
        )
        .unwrap()
    });
    let cli_serial = CLI_SERIAL_RE.get_or_init(|| {
        Regex::new(r"(?i)\b((?:adb|fastboot)(?:\.exe)?\s+-s\s+[\x22\x27]?)([^\s\x22\x27]+)")
            .unwrap()
    });
    let device_serial =
        DEVICE_SERIAL_RE.get_or_init(|| Regex::new(r"(?i)\b(device\s+')[^']+(')").unwrap());
    let out = home_unix.replace_all(&out, "${1}<USER>");
    let out = home_win.replace_all(&out, "${1}<USER>");
    let out = serial_kv.replace_all(&out, "${1}${2}${3}<REDACTED>");
    let out = cli_serial.replace_all(&out, "${1}<REDACTED>");
    device_serial
        .replace_all(&out, "${1}<serial>${2}")
        .into_owned()
}

pub fn redact_diagnostic_text(input: &str, patterns: &[(String, &'static str)]) -> String {
    redact_diagnostic_text_with_case(input, patterns, cfg!(windows))
}

fn read_non_symlink_tail(path: &Path, max_bytes: u64) -> Option<(String, u64, bool)> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let total_len = meta.len();
    let mut file = fs::File::open(path).ok()?;
    let truncated = total_len > max_bytes;
    let mut buf = Vec::new();
    if truncated {
        file.seek(SeekFrom::Start(total_len - max_bytes)).ok()?;
    }
    file.take(max_bytes).read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    let trimmed = if truncated && let Some(pos) = text.find('\n') {
        &text[pos + 1..]
    } else {
        text.as_ref()
    };
    Some((trimmed.to_owned(), total_len, truncated))
}

fn scan_app_log_level_counts(path: &Path) -> Option<LogLevelCounts> {
    let (text, _, _) = read_non_symlink_tail(path, 512 * 1024)?;
    let mut counts = LogLevelCounts::default();
    for line in text.lines() {
        if line.contains("] [ERROR] ") {
            counts.error = counts.error.saturating_add(1);
        } else if line.contains("] [WARN] ") {
            counts.warn = counts.warn.saturating_add(1);
        } else if line.contains("] [INFO] ") {
            counts.info = counts.info.saturating_add(1);
        } else if line.contains("] [DEBUG] ") {
            counts.debug = counts.debug.saturating_add(1);
        }
    }
    Some(counts)
}

fn compute_log_health(
    has_crash_marker: bool,
    log_error_count: u64,
    rotation_error_count: u64,
    level_counts: Option<&LogLevelCounts>,
) -> (String, Vec<String>) {
    let mut anomalies = Vec::new();
    if has_crash_marker {
        anomalies.push("crash_marker_present".to_owned());
    }
    if log_error_count > 0 {
        anomalies.push(format!("log_write_errors:{log_error_count}"));
    }
    if rotation_error_count > 0 {
        anomalies.push(format!("log_rotation_errors:{rotation_error_count}"));
    }
    let error_lines = level_counts.map(|c| c.error).unwrap_or(0);
    if error_lines > 0 {
        anomalies.push(format!("app_log_error_lines:{error_lines}"));
    }
    let health = if has_crash_marker || log_error_count > 0 {
        "broken"
    } else if rotation_error_count > 0 || error_lines > 0 {
        "degraded"
    } else {
        "healthy"
    };
    (health.to_owned(), anomalies)
}

fn collect_recent_flash_logs(
    cache_root: &Path,
    limit: usize,
) -> (Vec<(String, PathBuf)>, usize, u64) {
    let flash_dir = cache_root.join("direct-flash-logs");
    let Ok(entries) = fs::read_dir(&flash_dir) else {
        return (Vec::new(), 0, 0);
    };
    let mut files: Vec<(SystemTime, String, PathBuf)> = Vec::new();
    let mut count = 0usize;
    let mut total_bytes = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.starts_with("flash-") || !name.ends_with(".log") {
            continue;
        }
        count += 1;
        total_bytes = total_bytes.saturating_add(meta.len());
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        files.push((modified, name.to_owned(), path));
    }
    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    let recent = files
        .into_iter()
        .take(limit)
        .map(|(_, name, path)| (name, path))
        .collect();
    (recent, count, total_bytes)
}

pub fn export_diagnostic_bundle_to(
    data_dir: &Path,
    cache_root: &Path,
    out_path: &Path,
    app_version: &str,
) -> Result<DiagnosticBundleResult, String> {
    let firmware_cache_log =
        crate::flash_core::cache::resolve_cache_dir(&crate::flash_core::cache::load_cache_config())
            .map(|dir| dir.join("firmware-cache.jsonl"))
            .unwrap_or_else(|_| data_dir.join("firmware-cache").join("firmware-cache.jsonl"));
    export_diagnostic_bundle_with_cache_log(
        data_dir,
        cache_root,
        &firmware_cache_log,
        out_path,
        app_version,
    )
}

fn export_diagnostic_bundle_with_cache_log(
    data_dir: &Path,
    cache_root: &Path,
    firmware_cache_log: &Path,
    out_path: &Path,
    app_version: &str,
) -> Result<DiagnosticBundleResult, String> {
    let is_zip = out_path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
    if !is_zip {
        return Err("Diagnostic bundle path must end with .zip".to_owned());
    }
    if let Ok(meta) = fs::symlink_metadata(out_path)
        && meta.file_type().is_symlink()
    {
        return Err("Refusing to overwrite symlink destination".to_owned());
    }
    let parent = out_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    let seq = BUNDLE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = out_path.with_file_name(format!(
        ".{}.tmp-{}-{seq}",
        out_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("diagnostics.zip"),
        std::process::id()
    ));
    let patterns = collect_redaction_patterns();
    let app_log = data_dir.join("logs").join("app.log");
    let app_log_backup = rotated_log_path(&app_log);
    let config_path = data_dir.join("log-config.json");
    let crash_path = crash_marker_path_in(data_dir);
    let (recent_logs, flash_log_count, flash_log_bytes) =
        collect_recent_flash_logs(cache_root, MAX_BUNDLE_FLASH_LOGS);
    let other_flash_log_bytes = crate::flash_core::logs::other_flash_log_bytes(cache_root);
    let vendor_stats = crate::flash_core::logs::vendor_logs_stats(cache_root);

    let write_res = (|| -> Result<(usize, bool), String> {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|err| err.to_string())?;
        let mut writer = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let mut entries = Vec::new();
        let mut add_entry = |name: &str, text: &str| -> Result<(), String> {
            writer
                .start_file(name, opts)
                .map_err(|err| err.to_string())?;
            writer
                .write_all(text.as_bytes())
                .map_err(|err| err.to_string())?;
            entries.push(name.to_owned());
            Ok(())
        };

        if let Some((text, _, truncated)) =
            read_non_symlink_tail(&app_log, MAX_BUNDLE_APP_LOG_BYTES)
        {
            let body = if truncated {
                format!("[truncated to last {MAX_BUNDLE_APP_LOG_BYTES} bytes]\n{text}")
            } else {
                text
            };
            add_entry("app.log", &redact_diagnostic_text(&body, &patterns))?;
        }
        if let Some((text, _, truncated)) =
            read_non_symlink_tail(&app_log_backup, MAX_BUNDLE_APP_LOG_BYTES)
        {
            let body = if truncated {
                format!("[truncated to last {MAX_BUNDLE_APP_LOG_BYTES} bytes]\n{text}")
            } else {
                text
            };
            add_entry("app.log.1", &redact_diagnostic_text(&body, &patterns))?;
        }
        if let Some((text, _, _)) = read_non_symlink_tail(&config_path, MAX_BUNDLE_CONFIG_BYTES) {
            add_entry("log-config.json", &redact_diagnostic_text(&text, &patterns))?;
        }
        for (name, path, cap) in [
            (
                "session.json",
                data_dir.join("session.json"),
                MAX_BUNDLE_CONFIG_BYTES,
            ),
            (
                "pending-update.json",
                data_dir.join("updates").join("pending-update.json"),
                MAX_BUNDLE_CONFIG_BYTES,
            ),
            (
                "window-state.json",
                data_dir.join("window-state.json"),
                MAX_BUNDLE_CONFIG_BYTES,
            ),
            (
                "firmware-cache.jsonl",
                firmware_cache_log.to_path_buf(),
                MAX_BUNDLE_FLASH_LOG_BYTES,
            ),
            (
                "flash-history.json",
                data_dir.join("flash-history.json"),
                MAX_BUNDLE_FLASH_LOG_BYTES,
            ),
        ] {
            if let Some((text, _, truncated)) = read_non_symlink_tail(&path, cap) {
                let body = if truncated {
                    format!("[truncated to last {cap} bytes]\n{text}")
                } else {
                    text
                };
                add_entry(name, &redact_diagnostic_text(&body, &patterns))?;
            }
        }
        let mut has_crash_marker = false;
        if let Some(marker) = read_crash_marker_from(&crash_path) {
            has_crash_marker = true;
            let raw = serde_json::to_string_pretty(&marker).map_err(|err| err.to_string())?;
            add_entry(
                "crash-marker.json",
                &redact_diagnostic_text(&raw, &patterns),
            )?;
        }
        let mut recent_meta = Vec::new();
        for (name, path) in recent_logs {
            if let Some((text, size_bytes, truncated)) =
                read_non_symlink_tail(&path, MAX_BUNDLE_FLASH_LOG_BYTES)
            {
                let entry_name = format!("flash-logs/{name}");
                let body = if truncated {
                    format!("[truncated to last {MAX_BUNDLE_FLASH_LOG_BYTES} bytes]\n{text}")
                } else {
                    text
                };
                add_entry(&entry_name, &redact_diagnostic_text(&body, &patterns))?;
                recent_meta.push(BundleFlashLogEntry {
                    name,
                    size_bytes,
                    truncated,
                });
            }
        }
        drop(add_entry);
        entries.push("metadata.json".to_owned());
        let included_files = entries.len();
        let log_error_count = LOG_ERROR_COUNT.load(Ordering::Relaxed);
        let rotation_error_count = ROTATION_ERROR_COUNT.load(Ordering::Relaxed);
        let level_counts = scan_app_log_level_counts(&app_log);
        let (health, anomalies) = compute_log_health(
            has_crash_marker,
            log_error_count,
            rotation_error_count,
            level_counts.as_ref(),
        );
        let metadata = DiagnosticBundleMetadata {
            schema_version: 1,
            app_version: app_version.to_owned(),
            os: std::env::consts::OS.to_owned(),
            arch: std::env::consts::ARCH.to_owned(),
            exported_at_utc: chrono::Utc::now().to_rfc3339(),
            data_dir: redact_diagnostic_text(&data_dir.to_string_lossy(), &patterns),
            cache_dir: redact_diagnostic_text(&cache_root.to_string_lossy(), &patterns),
            app_log_bytes: non_symlink_file_len(&app_log),
            app_log_backup_bytes: non_symlink_file_len(&app_log_backup),
            flash_log_count,
            flash_log_bytes,
            other_flash_log_bytes,
            vendor_log_count: vendor_stats.count,
            vendor_log_bytes: vendor_stats.bytes,
            health,
            anomalies,
            has_crash_marker,
            log_error_count,
            rotation_error_count,
            level_counts,
            recent_flash_logs: recent_meta,
            entries,
        };
        let meta_json = serde_json::to_string_pretty(&metadata).map_err(|err| err.to_string())?;
        writer
            .start_file("metadata.json", opts)
            .map_err(|err| err.to_string())?;
        writer
            .write_all(meta_json.as_bytes())
            .map_err(|err| err.to_string())?;
        let file = writer.finish().map_err(|err| err.to_string())?;
        file.sync_all().map_err(|err| err.to_string())?;
        Ok((included_files, has_crash_marker))
    })();

    let (included_files, has_crash_marker) = match write_res {
        Ok(res) => res,
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
    };
    if let Ok(meta) = fs::symlink_metadata(out_path)
        && meta.file_type().is_symlink()
    {
        let _ = fs::remove_file(&tmp_path);
        return Err("Refusing to overwrite symlink destination".to_owned());
    }
    replace_file_atomic(&tmp_path, out_path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp_path);
    })?;
    let size_bytes = non_symlink_file_len(out_path);
    Ok(DiagnosticBundleResult {
        path: out_path.to_string_lossy().into_owned(),
        size_bytes,
        included_files,
        has_crash_marker,
    })
}

pub fn log_overview(cache_root: &Path) -> Result<LogOverview, String> {
    let config = load_log_config();
    let app_log_path = ensure_app_log_file()?;
    let active_path = Path::new(&app_log_path);
    let app_log_bytes = non_symlink_file_len(active_path);
    let app_log_backup_bytes = non_symlink_file_len(&rotated_log_path(active_path));
    let flash_dir = cache_root.join("direct-flash-logs");
    fs::create_dir_all(&flash_dir).map_err(|error| error.to_string())?;
    let mut flash_log_count = 0usize;
    let mut flash_log_bytes = 0u64;
    if let Ok(entries) = fs::read_dir(&flash_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.is_file()
                && path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|name| name.starts_with("flash-") && name.ends_with(".log"))
            {
                flash_log_count += 1;
                flash_log_bytes = flash_log_bytes.saturating_add(meta.len());
            }
        }
    }
    let other_flash_log_bytes = crate::flash_core::logs::other_flash_log_bytes(cache_root);
    let vendor_stats = crate::flash_core::logs::vendor_logs_stats(cache_root);
    let has_crash_marker = crash_marker_path()
        .ok()
        .and_then(|path| read_crash_marker_from(&path))
        .is_some();
    let log_error_count = LOG_ERROR_COUNT.load(Ordering::Relaxed);
    let rotation_error_count = ROTATION_ERROR_COUNT.load(Ordering::Relaxed);
    let level_counts = scan_app_log_level_counts(active_path);
    let (health, anomalies) = compute_log_health(
        has_crash_marker,
        log_error_count,
        rotation_error_count,
        level_counts.as_ref(),
    );
    Ok(LogOverview {
        schema_version: 1,
        config,
        app_log_path,
        app_log_bytes,
        app_log_backup_bytes,
        flash_log_dir: flash_dir.to_string_lossy().into_owned(),
        flash_log_count,
        flash_log_bytes,
        other_flash_log_bytes,
        vendor_log_count: vendor_stats.count,
        vendor_log_bytes: vendor_stats.bytes,
        health,
        anomalies,
        has_crash_marker,
        log_error_count,
        rotation_error_count,
        level_counts,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "spm-app-log-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn formats_sanitizes_and_rotates_app_log() {
        let dir = temp_dir("rotate");
        let log_path = dir.join("app.log");

        append_log_to_with_limit(&log_path, "warn", "close-guard", "line1\nline2\r\n", 120)
            .unwrap();
        let first = std::fs::read_to_string(&log_path).unwrap();
        assert!(first.contains("[WARN] [close-guard] line1 line2"));
        assert_eq!(first.lines().count(), 1);

        append_log_to_with_limit(
            &log_path,
            "error",
            "updater",
            "second entry triggering rotation after exceeding limit",
            120,
        )
        .unwrap();
        append_log_to_with_limit(&log_path, "info", "app", "third entry", 120).unwrap();

        let rotated = dir.join("app.log.1");
        assert!(rotated.is_file());
        let active = std::fs::read_to_string(&log_path).unwrap();
        assert!(active.contains("[INFO] [app] third entry"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn blocks_log_injection_ansi_control_chars_and_bounds_utf8_bytes() {
        assert!(validate_log_level("ERROR\n[INFO] [fake] hi").is_err());
        assert_eq!(validate_log_level("warn").unwrap(), "WARN");
        assert_eq!(normalize_log_level("BOGUS\r\n[ERROR]"), "INFO");
        assert_eq!(sanitize_scope("a[b]c\x1b[31m\x00"), "a_b_c");
        assert_eq!(sanitize_scope(&"x".repeat(90)).chars().count(), 64);

        let dirty = "ok\x1b[31mred\x1b[0m\x1b]0;title\x07\x1bPsecret\x1b\\\x00\u{202e}\u{200f}\u{009b}31m\u{009d}0;osc\u{009c}\u{0085}\u{2028}end";
        assert_eq!(sanitize_message(dirty), "okred  end");

        let multibyte = "中".repeat(2000);
        let truncated = sanitize_message(&multibyte);
        assert!(truncated.len() <= MAX_LOG_MESSAGE_BYTES);
        assert!(truncated.ends_with('…'));
    }

    #[test]
    fn rotation_skips_zero_limit_and_appends_dot_one_backup() {
        let dir = temp_dir("zero-limit");
        let log_path = dir.join("custom.txt");
        append_log_to_with_limit(&log_path, "INFO", "app", "first", 0).unwrap();
        append_log_to_with_limit(&log_path, "INFO", "app", "second", 0).unwrap();
        assert!(!rotated_log_path(&log_path).exists());
        assert_eq!(rotated_log_path(&log_path), dir.join("custom.txt.1"));
        let content = fs::read_to_string(&log_path).unwrap();
        assert_eq!(content.lines().count(), 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clamps_round_trips_and_caches_log_config() {
        let dir = temp_dir("cfg");
        fs::create_dir_all(&dir).unwrap();
        let cfg_path = dir.join("log-config.json");
        let other_path = dir.join("other-log-config.json");
        let local_cache: Mutex<Option<LogConfigCache>> = Mutex::new(None);

        let saved = save_log_config_to_with_cache(
            &local_cache,
            &cfg_path,
            LogConfig {
                max_flash_log_files: 1,
                max_flash_log_days: 999,
                max_flash_log_mb: 2,
                max_app_log_mb: 99,
            },
        )
        .unwrap();
        assert_eq!(saved.max_flash_log_files, 10);
        assert_eq!(saved.max_flash_log_days, 365);
        assert_eq!(saved.max_flash_log_mb, 10);
        assert_eq!(saved.max_app_log_mb, 20);

        save_log_config_to_with_cache(&local_cache, &other_path, LogConfig::default()).unwrap();
        assert_eq!(
            load_log_config_with_cache(&local_cache, &cfg_path, |_| {}),
            saved
        );

        let stale = LogConfig {
            max_app_log_mb: 3,
            ..saved.clone()
        };
        if let Ok(mut guard) = local_cache.lock()
            && let Some(state) = guard.as_mut()
        {
            state.generation = state.generation.saturating_add(1);
            state.entries.insert(
                cfg_path.clone(),
                CachedLogConfig {
                    config: saved.clone(),
                    stamp: file_stamp(&cfg_path),
                },
            );
        }
        let stale_gen = {
            let guard = local_cache.lock().unwrap();
            guard.as_ref().unwrap().generation.saturating_sub(1)
        };
        {
            let mut guard = local_cache.lock().unwrap();
            let state = guard.as_mut().unwrap();
            if state.generation == stale_gen {
                state.entries.insert(
                    cfg_path.clone(),
                    CachedLogConfig {
                        config: stale,
                        stamp: None,
                    },
                );
            }
        }
        assert_eq!(
            load_log_config_with_cache(&local_cache, &cfg_path, |_| {}),
            saved
        );

        fs::write(&cfg_path, b"{not-json").unwrap();
        let mut warnings = Vec::new();
        assert_eq!(
            load_log_config_with_cache(&local_cache, &cfg_path, |msg| warnings
                .push(msg.to_owned())),
            LogConfig::default()
        );
        assert_eq!(warnings.len(), 1);

        let updated = save_log_config_to_with_cache(
            &local_cache,
            &cfg_path,
            LogConfig {
                max_app_log_mb: 5,
                ..saved
            },
        )
        .unwrap();
        assert_eq!(
            load_log_config_with_cache(&local_cache, &cfg_path, |_| {}),
            updated
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rate_limiter_suppresses_bursts_and_reports_count() {
        let mut state = None;
        let t0 = Instant::now();
        assert_eq!(check_rate_limit_at(&mut state, t0, 2), RateDecision::Allow);
        assert_eq!(check_rate_limit_at(&mut state, t0, 2), RateDecision::Allow);
        assert_eq!(
            check_rate_limit_at(&mut state, t0, 2),
            RateDecision::Suppress
        );
        assert_eq!(
            check_rate_limit_at(&mut state, t0 + Duration::from_millis(500), 2),
            RateDecision::Suppress
        );
        assert_eq!(
            check_rate_limit_at(&mut state, t0 + Duration::from_secs(2), 2),
            RateDecision::AllowWithSuppressed(2)
        );
    }

    #[test]
    fn append_panic_log_does_not_deadlock_while_app_log_lock_is_held() {
        let dir = temp_dir("panic");
        let log_path = dir.join("app.log");
        let guard = APP_LOG_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        append_panic_log_to(&log_path, "panic line\n\x1b[31minjected", 1024);
        drop(guard);
        let text = fs::read_to_string(&log_path).unwrap();
        assert!(text.contains("[ERROR] [panic] panic line injected"));
        assert_eq!(text.lines().count(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_log_config_is_backed_up_with_warning() {
        let dir = temp_dir("corrupt-cfg");
        fs::create_dir_all(&dir).unwrap();
        let cfg_path = dir.join("log-config.json");
        fs::write(&cfg_path, b"{broken").unwrap();
        let mut warnings = Vec::new();
        let loaded = load_log_config_from_with_warn(&cfg_path, |msg| warnings.push(msg.to_owned()));
        assert_eq!(loaded, LogConfig::default());
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("corrupt_log_config_backed_up"));
        let backups: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(backups[0].path()).unwrap(), b"{broken");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn crash_marker_round_trips_sanitizes_and_dismisses_without_lock() {
        let dir = temp_dir("crash-marker");
        let path = crash_marker_path_in(&dir);
        let marker = CrashMarker {
            schema_version: 1,
            version: "0.1.70-dev.1".to_owned(),
            os: "linux".to_owned(),
            arch: "x86_64".to_owned(),
            pid: 42,
            thread: "worker[1]".to_owned(),
            location: "src/main.rs:10:5\n".to_owned(),
            message: "boom\x1b[31m\nnext".to_owned(),
            timestamp_utc: "2026-12-19T00:00:00Z".to_owned(),
        };
        let guard = APP_LOG_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        write_crash_marker_to(&path, &marker);
        drop(guard);
        let loaded = read_crash_marker_from(&path).expect("crash marker");
        assert_eq!(loaded.thread, "worker_1_");
        assert_eq!(loaded.message, "boom next");
        dismiss_crash_marker_from(&path).unwrap();
        assert!(read_crash_marker_from(&path).is_none());
        dismiss_crash_marker_from(&path).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn diagnostic_bundle_redacts_paths_serials_skips_symlinks_and_caps_flash_logs() {
        let dir = temp_dir("bundle");
        let data_dir = dir.join("data");
        let cache_dir = dir.join("cache");
        let logs_dir = data_dir.join("logs");
        let flash_dir = cache_dir.join("direct-flash-logs");
        fs::create_dir_all(&logs_dir).unwrap();
        fs::create_dir_all(&flash_dir).unwrap();
        fs::write(
            logs_dir.join("app.log"),
            "cmd adb -s ABC123456 serial=ZYX987 path=/home/alice/secret/file\n",
        )
        .unwrap();
        fs::write(
            logs_dir.join("app.log.1"),
            "backup line C:\\Users\\bob\\foo\n",
        )
        .unwrap();
        let updates_dir = data_dir.join("updates");
        let fw_cache_dir = data_dir.join("firmware-cache");
        fs::create_dir_all(&updates_dir).unwrap();
        fs::create_dir_all(&fw_cache_dir).unwrap();
        fs::write(
            updates_dir.join("pending-update.json"),
            r#"{"version":"0.1.71"}"#,
        )
        .unwrap();
        let fw_cache_log = fw_cache_dir.join("firmware-cache.jsonl");
        fs::write(&fw_cache_log, "{\"event\":\"cache_hit\"}\n").unwrap();
        save_log_config_to(&data_dir.join("log-config.json"), LogConfig::default()).unwrap();
        write_crash_marker_to(
            &crash_marker_path_in(&data_dir),
            &CrashMarker {
                schema_version: 1,
                version: "0.1.70-dev.1".to_owned(),
                os: "linux".to_owned(),
                arch: "x86_64".to_owned(),
                pid: 7,
                thread: "main".to_owned(),
                location: "/home/alice/repo/src/main.rs:1:1".to_owned(),
                message: "serial: XYZ111222".to_owned(),
                timestamp_utc: "2026-12-19T00:00:00Z".to_owned(),
            },
        );
        for i in 0..7 {
            let content = if i == 6 {
                "x".repeat((MAX_BUNDLE_FLASH_LOG_BYTES as usize) + 200)
            } else {
                format!("flash log {i} serial=DEV{i}\n")
            };
            fs::write(flash_dir.join(format!("flash-20261219-0{i}.log")), content).unwrap();
            std::thread::sleep(Duration::from_millis(5));
        }
        #[cfg(unix)]
        {
            let target = dir.join("outside.txt");
            fs::write(&target, "TOP-SECRET").unwrap();
            std::os::unix::fs::symlink(&target, flash_dir.join("flash-20261219-99.log")).unwrap();
        }
        let bad_out = dir.join("bundle.txt");
        assert!(export_diagnostic_bundle_to(&data_dir, &cache_dir, &bad_out, "0.1.70").is_err());

        let out_zip = dir.join("diagnostics.zip");
        let res = export_diagnostic_bundle_with_cache_log(
            &data_dir,
            &cache_dir,
            &fw_cache_log,
            &out_zip,
            "0.1.70",
        )
        .unwrap();
        assert!(res.has_crash_marker);
        assert!(res.size_bytes > 0);
        assert_eq!(res.included_files, 12);

        let mut archive = zip::ZipArchive::new(fs::File::open(&out_zip).unwrap()).unwrap();
        let mut names = Vec::new();
        for i in 0..archive.len() {
            names.push(archive.by_index(i).unwrap().name().unwrap().into_owned());
        }
        assert!(names.contains(&"metadata.json".to_owned()));
        assert!(names.contains(&"app.log".to_owned()));
        assert!(names.contains(&"app.log.1".to_owned()));
        assert!(names.contains(&"log-config.json".to_owned()));
        assert!(names.contains(&"pending-update.json".to_owned()));
        assert!(names.contains(&"firmware-cache.jsonl".to_owned()));
        assert!(names.contains(&"crash-marker.json".to_owned()));
        assert!(!names.iter().any(|n| n.ends_with("flash-20261219-99.log")));
        assert_eq!(
            names
                .iter()
                .filter(|n| n.starts_with("flash-logs/"))
                .count(),
            MAX_BUNDLE_FLASH_LOGS
        );

        let mut app_log_text = String::new();
        archive
            .by_name("app.log")
            .unwrap()
            .read_to_string(&mut app_log_text)
            .unwrap();
        assert!(!app_log_text.contains("ABC123456"));
        assert!(!app_log_text.contains("ZYX987"));
        assert!(!app_log_text.contains("/home/alice"));
        assert!(app_log_text.contains("<REDACTED>"));
        assert!(app_log_text.contains("/home/<USER>"));

        let mut backup_text = String::new();
        archive
            .by_name("app.log.1")
            .unwrap()
            .read_to_string(&mut backup_text)
            .unwrap();
        assert!(!backup_text.contains("C:\\Users\\bob"));
        assert!(backup_text.contains("C:\\Users\\<USER>"));

        let mut newest_flash = String::new();
        archive
            .by_name("flash-logs/flash-20261219-06.log")
            .unwrap()
            .read_to_string(&mut newest_flash)
            .unwrap();
        assert!(newest_flash.starts_with("[truncated to last "));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn redacts_fastboot_serial_quoted_json_and_case_insensitive_env_paths() {
        let patterns = vec![(
            r"D:\Profiles\Alice\AppData\Local".to_owned(),
            "<LOCALAPPDATA>",
        )];
        let input = r#"fastboot_serial: FB998877 adb_serial: ADB111 "serial": "JSON222" serial="QUOTED333" adb -s "CLI444" path=d:\profiles\alice\appdata\local\logs"#;
        let redacted = redact_diagnostic_text_with_case(input, &patterns, true);
        assert!(!redacted.contains("FB998877"));
        assert!(!redacted.contains("ADB111"));
        assert!(!redacted.contains("JSON222"));
        assert!(!redacted.contains("QUOTED333"));
        assert!(!redacted.contains("CLI444"));
        assert!(!redacted.to_ascii_lowercase().contains("alice"));
        assert!(redacted.contains("<LOCALAPPDATA>"));
    }

    #[test]
    fn append_panic_log_recovers_poisoned_app_log_lock() {
        let dir = temp_dir("panic-poisoned");
        let log_path = dir.join("app.log");
        let _ = std::panic::catch_unwind(|| {
            let _guard = APP_LOG_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            panic!("poison test lock");
        });
        append_panic_log_to(&log_path, "after poison", 1024);
        let text = fs::read_to_string(&log_path).unwrap();
        assert!(text.contains("[ERROR] [panic] after poison"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn redacts_adb_device_single_quoted_serial() {
        let input = "adb.exe: device 'E6765GDL20260813054' not found";
        let redacted = redact_diagnostic_text(input, &[]);
        assert_eq!(redacted, "adb.exe: device '<serial>' not found");
    }

    #[test]
    fn error_level_bypasses_rate_limit_window() {
        let mut state = None;
        let t0 = Instant::now();
        assert_eq!(
            check_rate_limit_for_level_at(&mut state, "INFO", t0, 1),
            RateDecision::Allow
        );
        assert_eq!(
            check_rate_limit_for_level_at(&mut state, "WARN", t0, 1),
            RateDecision::Suppress
        );
        assert_eq!(
            check_rate_limit_for_level_at(&mut state, "ERROR", t0, 1),
            RateDecision::Allow
        );
    }

    #[test]
    fn session_sentinel_round_trips_and_clears() {
        let dir = temp_dir("session");
        let path = session_sentinel_path_in(&dir);
        let sentinel = SessionSentinel {
            pid: 1234,
            version: "0.1.70-dev.1".to_owned(),
            started_at: "2026-12-24T00:00:00Z".to_owned(),
        };
        write_session_sentinel_to(&path, &sentinel).unwrap();
        let taken = take_unclean_session_sentinel_from(&path).expect("session sentinel");
        assert_eq!(taken, sentinel);
        assert!(!path.exists());
        assert!(take_unclean_session_sentinel_from(&path).is_none());

        write_session_sentinel_to(&path, &sentinel).unwrap();
        clear_session_sentinel_from(&path).unwrap();
        assert!(!path.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
