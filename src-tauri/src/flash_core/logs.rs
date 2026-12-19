use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static LOG_SEQ: AtomicU64 = AtomicU64::new(0);
static ACTIVE_FLASH_LOGS: Mutex<Option<HashSet<String>>> = Mutex::new(None);
static ACTIVE_VENDOR_SESSIONS: Mutex<Option<HashSet<String>>> = Mutex::new(None);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct VendorLogStats {
    pub count: usize,
    pub bytes: u64,
}

pub struct ActiveLogGuard {
    key: String,
    vendor: bool,
}

impl Drop for ActiveLogGuard {
    fn drop(&mut self) {
        let slot = if self.vendor {
            &ACTIVE_VENDOR_SESSIONS
        } else {
            &ACTIVE_FLASH_LOGS
        };
        let mut guard = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(set) = guard.as_mut() {
            set.remove(&self.key);
        }
    }
}

pub fn next_log_seq() -> u64 {
    LOG_SEQ.fetch_add(1, Ordering::Relaxed)
}

pub fn normalize_path_key_case(path: &Path, case_insensitive: bool) -> String {
    let mut normalized = path.to_string_lossy().replace('\\', "/");
    if let Some(rest) = normalized.strip_prefix("//?/UNC/") {
        normalized = format!("//{rest}");
    } else if let Some(rest) = normalized.strip_prefix("//?/") {
        normalized = rest.to_owned();
    }
    while normalized.len() > 1 && normalized.ends_with('/') {
        let bytes = normalized.as_bytes();
        if normalized.len() == 3 && bytes[1] == b':' {
            break;
        }
        normalized.pop();
    }
    if case_insensitive {
        normalized.to_ascii_lowercase()
    } else {
        normalized
    }
}

pub fn normalize_path_key(path: &Path) -> String {
    normalize_path_key_case(path, cfg!(windows))
}

fn register_active(path: &Path, vendor: bool) -> ActiveLogGuard {
    let key = normalize_path_key(path);
    let slot = if vendor {
        &ACTIVE_VENDOR_SESSIONS
    } else {
        &ACTIVE_FLASH_LOGS
    };
    let mut guard = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.get_or_insert_with(HashSet::new).insert(key.clone());
    ActiveLogGuard { key, vendor }
}

pub fn active_flash_log_guard(path: &Path) -> ActiveLogGuard {
    register_active(path, false)
}

pub fn active_vendor_session_guard(path: &Path) -> ActiveLogGuard {
    register_active(path, true)
}

fn active_keys(vendor: bool) -> HashSet<String> {
    let slot = if vendor {
        &ACTIVE_VENDOR_SESSIONS
    } else {
        &ACTIVE_FLASH_LOGS
    };
    let guard = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.clone().unwrap_or_default()
}

pub fn resolve_flash_cache_root_with(
    root_override: Option<PathBuf>,
    env_override: Option<PathBuf>,
    desktop_cache_dir: Option<&Path>,
    platform_base: Option<PathBuf>,
) -> Option<PathBuf> {
    if let Some(root) = root_override {
        return Some(root.join("cache"));
    }
    if let Some(root) = env_override.filter(|value| !value.as_os_str().is_empty()) {
        return Some(root.join("cache"));
    }
    if let Some(base) = platform_base {
        return Some(base.join("SPM-SelfTest").join("cache"));
    }
    desktop_cache_dir.map(Path::to_path_buf)
}

pub fn resolve_flash_cache_root(desktop_cache_dir: Option<&Path>) -> Result<PathBuf, String> {
    let cfg = crate::self_test::storage::storage_config();
    let non_empty = |key: &str| std::env::var_os(key).filter(|value| !value.is_empty());
    let env_override = non_empty("SPM_SELFTEST_HOME")
        .or_else(|| cfg.legacy_env_vars.iter().find_map(|key| non_empty(key)))
        .map(PathBuf::from);
    if let Some(resolved) = resolve_flash_cache_root_with(
        cfg.root_override,
        env_override,
        desktop_cache_dir,
        crate::self_test::storage::platform_base(),
    ) {
        return Ok(resolved);
    }
    crate::self_test::data_dir()
        .map(|dir| dir.join("cache"))
        .map_err(|error| {
            error
                .message
                .unwrap_or_else(|| format!("Storage error: {}", error.code))
        })
}

pub fn append_flash_log_lines(log_path: &Path, lines: &[String]) -> std::io::Result<()> {
    if let Some(parent) = log_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)?;
    for line in lines {
        writeln!(file, "{line}")?;
    }
    file.flush()
}

fn is_flash_log_file_name(name: &str) -> bool {
    name.starts_with("flash-") && name.ends_with(".log")
}

pub fn other_flash_log_bytes(cache_root: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(cache_root.join("direct-flash-logs")) else {
        return 0;
    };
    let mut total = 0_u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let is_flash_log = path
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(is_flash_log_file_name);
        if !is_flash_log {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

fn dir_bytes_no_symlinks(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0_u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            total = total.saturating_add(dir_bytes_no_symlinks(&path));
        } else if meta.is_file() {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

pub fn vendor_logs_stats(cache_root: &Path) -> VendorLogStats {
    let Ok(entries) = fs::read_dir(cache_root.join("vendor-flash")) else {
        return VendorLogStats::default();
    };
    let mut stats = VendorLogStats::default();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        stats.count += 1;
        stats.bytes = stats.bytes.saturating_add(dir_bytes_no_symlinks(&path));
    }
    stats
}

fn prune_flash_logs_with_keys(
    log_dir: &Path,
    protected_keys: &HashSet<String>,
    max_files: usize,
    max_age: Duration,
    max_bytes: u64,
) -> usize {
    let Ok(entries) = fs::read_dir(log_dir) else {
        return 0;
    };
    let mut files: Vec<(PathBuf, SystemTime, u64)> = Vec::new();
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
        if !is_flash_log_file_name(name) {
            continue;
        }
        let modified = meta.modified().unwrap_or(UNIX_EPOCH);
        files.push((path, modified, meta.len()));
    }
    files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));

    let now = SystemTime::now();
    let mut kept_unprotected_count = 0usize;
    let mut kept_unprotected_bytes = 0u64;
    let mut deleted = 0usize;

    for (path, modified, len) in files {
        if protected_keys.contains(&normalize_path_key(&path)) {
            continue;
        }
        let too_old = now
            .duration_since(modified)
            .map(|age| age > max_age)
            .unwrap_or(false);
        let too_many = kept_unprotected_count > 0 && kept_unprotected_count >= max_files;
        let too_big =
            kept_unprotected_count > 0 && kept_unprotected_bytes.saturating_add(len) > max_bytes;
        if too_old || too_many || too_big {
            if fs::remove_file(&path).is_ok() {
                deleted += 1;
            }
        } else {
            kept_unprotected_count += 1;
            kept_unprotected_bytes = kept_unprotected_bytes.saturating_add(len);
        }
    }
    deleted
}

pub fn prune_flash_logs_with_limits(
    log_dir: &Path,
    protected: &HashSet<PathBuf>,
    max_files: usize,
    max_age: Duration,
    max_bytes: u64,
) -> usize {
    let protected_keys: HashSet<String> = protected.iter().map(|p| normalize_path_key(p)).collect();
    prune_flash_logs_with_keys(log_dir, &protected_keys, max_files, max_age, max_bytes)
}

fn prune_flash_logs_with_history_result(
    log_dir: &Path,
    history_res: Result<Vec<super::FlashHistoryEntry>, String>,
    extra_protected: &[PathBuf],
    cfg: &crate::app_log::LogConfig,
    mut warn: impl FnMut(&str),
) -> usize {
    let mut history = match history_res {
        Ok(entries) => entries,
        Err(err) => {
            warn(&format!("prune_skipped_history_error error={err}"));
            return 0;
        }
    };
    history.sort_by(|a, b| {
        let ta = chrono::DateTime::parse_from_rfc3339(&a.timestamp).ok();
        let tb = chrono::DateTime::parse_from_rfc3339(&b.timestamp).ok();
        match (tb, ta) {
            (Some(b_dt), Some(a_dt)) => b_dt.cmp(&a_dt),
            _ => b.timestamp.cmp(&a.timestamp),
        }
    });
    let mut protected_keys: HashSet<String> = history
        .into_iter()
        .take(20)
        .filter_map(|entry| entry.log_path)
        .map(|path| normalize_path_key(&path))
        .collect();
    for path in extra_protected {
        protected_keys.insert(normalize_path_key(path));
    }
    protected_keys.extend(active_keys(false));
    prune_flash_logs_with_keys(
        log_dir,
        &protected_keys,
        cfg.max_flash_log_files,
        Duration::from_secs(cfg.max_flash_log_days.saturating_mul(24 * 60 * 60)),
        cfg.max_flash_log_mb.saturating_mul(1024 * 1024),
    )
}

pub fn prune_flash_logs_excluding(cache_root: &Path, extra_protected: &[PathBuf]) -> usize {
    let cfg = crate::app_log::load_log_config();
    prune_flash_logs_with_history_result(
        &cache_root.join("direct-flash-logs"),
        super::history::load_history(),
        extra_protected,
        &cfg,
        |msg| crate::app_log::log_event("WARN", "flash-logs", msg),
    )
}

pub fn prune_flash_logs(cache_root: &Path) -> usize {
    prune_flash_logs_excluding(cache_root, &[])
}

pub fn prune_vendor_logs_with_limits(
    vendor_dir: &Path,
    active_keys: &HashSet<String>,
    max_sessions: usize,
    max_age: Duration,
    max_bytes: u64,
) -> usize {
    let Ok(entries) = fs::read_dir(vendor_dir) else {
        return 0;
    };
    let mut sessions: Vec<(PathBuf, SystemTime, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        let modified = meta.modified().unwrap_or(UNIX_EPOCH);
        let bytes = dir_bytes_no_symlinks(&path);
        sessions.push((path, modified, bytes));
    }
    sessions.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));

    let now = SystemTime::now();
    let mut kept_count = 0usize;
    let mut kept_bytes = 0u64;
    let mut deleted = 0usize;

    for (path, modified, len) in sessions {
        if active_keys.contains(&normalize_path_key(&path)) {
            continue;
        }
        let too_old = now
            .duration_since(modified)
            .map(|age| age > max_age)
            .unwrap_or(false);
        let too_many = kept_count > 0 && kept_count >= max_sessions;
        let too_big = kept_count > 0 && kept_bytes.saturating_add(len) > max_bytes;
        if too_old || too_many || too_big {
            if fs::remove_dir_all(&path).is_ok() {
                deleted += 1;
            }
        } else {
            kept_count += 1;
            kept_bytes = kept_bytes.saturating_add(len);
        }
    }
    deleted
}

pub fn prune_vendor_logs(cache_root: &Path) -> usize {
    let cfg = crate::app_log::load_log_config();
    let active = active_keys(true);
    prune_vendor_logs_with_limits(
        &cache_root.join("vendor-flash"),
        &active,
        cfg.max_flash_log_files,
        Duration::from_secs(cfg.max_flash_log_days.saturating_mul(24 * 60 * 60)),
        cfg.max_flash_log_mb.saturating_mul(1024 * 1024),
    )
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::path::Path;
    use std::time::Duration;

    use super::{
        active_flash_log_guard, active_vendor_session_guard, append_flash_log_lines,
        normalize_path_key_case, other_flash_log_bytes, prune_flash_logs_with_keys,
        prune_flash_logs_with_limits, prune_vendor_logs_with_limits, resolve_flash_cache_root_with,
        vendor_logs_stats,
    };

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "spm-logs-test-{label}-{}-{}",
            std::process::id(),
            super::next_log_seq()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn append_flash_log_lines_preserves_header_and_footer() {
        let dir = temp_dir("append");
        let log_path = dir.join("flash-test.log");

        append_flash_log_lines(
            &log_path,
            &[
                "=== SPM Self-Test Direct Flash Log ===".into(),
                "engine: MtkV5".into(),
            ],
        )
        .unwrap();
        append_flash_log_lines(
            &log_path,
            &["=== Flash Failed ===".into(), "error: timeout".into()],
        )
        .unwrap();

        let contents = std::fs::read_to_string(&log_path).unwrap();
        assert!(contents.contains("=== SPM Self-Test Direct Flash Log ==="));
        assert!(contents.contains("engine: MtkV5"));
        assert!(contents.contains("=== Flash Failed ==="));
        assert!(contents.contains("error: timeout"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prunes_flash_logs_by_count_size_and_respects_protected_paths() {
        let dir = temp_dir("prune");
        let p1 = dir.join("flash-001-1.log");
        let p2 = dir.join("flash-002-1.log");
        let p3 = dir.join("flash-003-1.log");
        let p4 = dir.join("flash-004-1.log");
        let unrelated = dir.join("notes.txt");

        std::fs::write(&p1, "1234567890").unwrap();
        std::thread::sleep(Duration::from_millis(15));
        std::fs::write(&p2, "1234567890").unwrap();
        std::thread::sleep(Duration::from_millis(15));
        std::fs::write(&p3, "1234567890").unwrap();
        std::thread::sleep(Duration::from_millis(15));
        std::fs::write(&p4, "1234567890").unwrap();
        std::fs::write(&unrelated, "keep me").unwrap();

        let mut protected = HashSet::new();
        protected.insert(p1.clone());

        let deleted =
            prune_flash_logs_with_limits(&dir, &protected, 2, Duration::from_secs(3600), 100);
        assert_eq!(deleted, 1);
        assert!(p4.is_file());
        assert!(p3.is_file());
        assert!(!p2.is_file());
        assert!(p1.is_file());
        assert!(unrelated.is_file());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn spares_newest_oversized_log_and_separates_protected_budget() {
        let dir = temp_dir("budget");
        let p1 = dir.join("flash-1.log");
        let p2 = dir.join("flash-2.log");
        std::fs::write(&p1, vec![b'a'; 50]).unwrap();
        std::thread::sleep(Duration::from_millis(15));
        std::fs::write(&p2, vec![b'b'; 80]).unwrap();

        let mut protected = HashSet::new();
        protected.insert(super::normalize_path_key(&p1));
        let deleted =
            prune_flash_logs_with_keys(&dir, &protected, 1, Duration::from_secs(3600), 10);
        assert_eq!(deleted, 0);
        assert!(p1.is_file());
        assert!(p2.is_file());

        let mut newest_protected = HashSet::new();
        newest_protected.insert(super::normalize_path_key(&p2));
        let deleted_with_newest_protected =
            prune_flash_logs_with_keys(&dir, &newest_protected, 1, Duration::from_secs(3600), 10);
        assert_eq!(deleted_with_newest_protected, 0);
        assert!(p1.is_file());
        assert!(p2.is_file());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalizes_windows_prefixes_separators_and_case() {
        let a = normalize_path_key_case(Path::new(r"\\?\C:\Users\Alice\direct-flash-logs\"), true);
        let b = normalize_path_key_case(Path::new("c:/users/alice/direct-flash-logs"), true);
        assert_eq!(a, b);
        assert_eq!(
            normalize_path_key_case(Path::new(r"\\?\UNC\server\share\dir\"), false),
            "//server/share/dir"
        );
    }

    #[test]
    fn resolve_cache_root_prefers_overrides_then_desktop_then_platform_base() {
        let override_root = Path::new("/override-root").to_path_buf();
        let env_root = Path::new("/env-root").to_path_buf();
        let desktop = Path::new("/desktop-cache");
        let base = Path::new("/platform-base").to_path_buf();

        assert_eq!(
            resolve_flash_cache_root_with(
                Some(override_root.clone()),
                Some(env_root.clone()),
                Some(desktop),
                Some(base.clone())
            ),
            Some(override_root.join("cache"))
        );
        assert_eq!(
            resolve_flash_cache_root_with(
                None,
                Some(env_root.clone()),
                Some(desktop),
                Some(base.clone())
            ),
            Some(env_root.join("cache"))
        );
        assert_eq!(
            resolve_flash_cache_root_with(None, None, Some(desktop), Some(base.clone())),
            Some(base.join("SPM-SelfTest").join("cache"))
        );
        assert_eq!(
            resolve_flash_cache_root_with(None, None, Some(desktop), None),
            Some(desktop.to_path_buf())
        );
    }

    #[test]
    fn active_guards_register_and_unregister_and_vendor_prune_skips_active() {
        let root = temp_dir("vendor");
        let flash_log = root.join("direct-flash-logs/flash-active.log");
        {
            let _guard = active_flash_log_guard(&flash_log);
            assert!(super::active_keys(false).contains(&super::normalize_path_key(&flash_log)));
        }
        assert!(!super::active_keys(false).contains(&super::normalize_path_key(&flash_log)));

        let vendor_dir = root.join("vendor-flash");
        let s1 = vendor_dir.join("1-1-0");
        let s2 = vendor_dir.join("2-1-1");
        let s3 = vendor_dir.join("3-1-2");
        for (dir, bytes) in [(&s1, 30), (&s2, 30), (&s3, 30)] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("console.log"), vec![b'x'; bytes]).unwrap();
            std::thread::sleep(Duration::from_millis(15));
        }

        let stats = vendor_logs_stats(&root);
        assert_eq!(stats.count, 3);
        assert_eq!(stats.bytes, 90);

        let deleted = {
            let _vguard = active_vendor_session_guard(&s1);
            let active = super::active_keys(true);
            prune_vendor_logs_with_limits(&vendor_dir, &active, 1, Duration::from_secs(3600), 100)
        };
        assert_eq!(deleted, 1);
        assert!(s1.is_dir());
        assert!(!s2.is_dir());
        assert!(s3.is_dir());

        let flash_dir = root.join("direct-flash-logs");
        std::fs::create_dir_all(&flash_dir).unwrap();
        std::fs::write(flash_dir.join("flash-1.log"), b"1234").unwrap();
        std::fs::write(flash_dir.join("stray.tmp"), b"1234567").unwrap();
        assert_eq!(other_flash_log_bytes(&root), 7);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn pruner_and_stats_skip_symlinks() {
        let root = temp_dir("symlinks");
        let flash_dir = root.join("direct-flash-logs");
        let vendor_dir = root.join("vendor-flash");
        std::fs::create_dir_all(&flash_dir).unwrap();
        std::fs::create_dir_all(&vendor_dir).unwrap();
        let target_file = root.join("target.log");
        let target_dir = root.join("target-dir");
        std::fs::write(&target_file, vec![b'z'; 64]).unwrap();
        std::fs::create_dir_all(&target_dir).unwrap();
        std::fs::write(target_dir.join("a.log"), vec![b'y'; 32]).unwrap();

        std::os::unix::fs::symlink(&target_file, flash_dir.join("flash-link.log")).unwrap();
        std::os::unix::fs::symlink(&target_file, flash_dir.join("other-link.tmp")).unwrap();
        std::os::unix::fs::symlink(&target_dir, vendor_dir.join("link-session")).unwrap();

        assert_eq!(
            prune_flash_logs_with_keys(&flash_dir, &HashSet::new(), 0, Duration::ZERO, 0),
            0
        );
        assert!(target_file.is_file());
        assert_eq!(other_flash_log_bytes(&root), 0);
        assert_eq!(vendor_logs_stats(&root).count, 0);
        assert_eq!(
            prune_vendor_logs_with_limits(&vendor_dir, &HashSet::new(), 0, Duration::ZERO, 0),
            0
        );
        assert!(target_dir.is_dir());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_skips_deletion_when_history_load_errors() {
        let dir = temp_dir("history-err");
        let p1 = dir.join("flash-1.log");
        let p2 = dir.join("flash-2.log");
        std::fs::write(&p1, vec![b'a'; 50]).unwrap();
        std::fs::write(&p2, vec![b'b'; 50]).unwrap();
        let mut warnings = Vec::new();
        let cfg = crate::app_log::LogConfig {
            max_flash_log_files: 0,
            max_flash_log_days: 0,
            max_flash_log_mb: 0,
            max_app_log_mb: 1,
        };
        let deleted = super::prune_flash_logs_with_history_result(
            &dir,
            Err("corrupt history".into()),
            &[],
            &cfg,
            |msg| warnings.push(msg.to_owned()),
        );
        assert_eq!(deleted, 0);
        assert_eq!(warnings.len(), 1);
        assert!(p1.is_file());
        assert!(p2.is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
