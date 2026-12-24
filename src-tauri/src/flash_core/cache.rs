use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::self_test;

const DEFAULT_MAX_BYTES: u64 = 20 * 1024 * 1024 * 1024;
const DEFAULT_MIN_FREE_BYTES: u64 = 5 * 1024 * 1024 * 1024;
static INDEX_WRITE: Mutex<()> = Mutex::new(());
static CACHE_LOG_LOCK: Mutex<()> = Mutex::new(());
const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Default)]
struct ActiveCacheRegistry {
    partials: HashMap<PathBuf, usize>,
    protected_entries: HashMap<String, usize>,
}

fn registry() -> &'static Mutex<ActiveCacheRegistry> {
    static REGISTRY: OnceLock<Mutex<ActiveCacheRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(ActiveCacheRegistry::default()))
}

fn next_partial_seq() -> u64 {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    SEQ.fetch_add(1, Ordering::Relaxed)
}

pub struct PartialDirGuard {
    path: PathBuf,
}

impl PartialDirGuard {
    fn new(path: PathBuf) -> Self {
        if let Ok(mut guard) = registry().lock() {
            *guard.partials.entry(path.clone()).or_insert(0) += 1;
        }
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for PartialDirGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = registry().lock()
            && let Some(count) = guard.partials.get_mut(&self.path)
        {
            if *count <= 1 {
                guard.partials.remove(&self.path);
            } else {
                *count -= 1;
            }
        }
    }
}

pub struct EntryLeaseGuard {
    key: String,
}

impl EntryLeaseGuard {
    fn new(key: String) -> Self {
        if let Ok(mut guard) = registry().lock() {
            *guard.protected_entries.entry(key.clone()).or_insert(0) += 1;
        }
        Self { key }
    }
}

impl Drop for EntryLeaseGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = registry().lock()
            && let Some(count) = guard.protected_entries.get_mut(&self.key)
        {
            if *count <= 1 {
                guard.protected_entries.remove(&self.key);
            } else {
                *count -= 1;
            }
        }
    }
}

fn is_partial_active(path: &Path) -> bool {
    registry()
        .lock()
        .map(|guard| guard.partials.contains_key(path))
        .unwrap_or(false)
}

fn is_entry_protected(key: &str) -> bool {
    registry()
        .lock()
        .map(|guard| guard.protected_entries.contains_key(key))
        .unwrap_or(false)
}

pub fn entry_key_for_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(entries_dir(root)).ok()?;
    match rel.components().next()? {
        Component::Normal(name) => Some(name.to_string_lossy().into_owned()),
        _ => None,
    }
}

pub fn protect_path_in(root: &Path, path: &Path) -> Option<EntryLeaseGuard> {
    entry_key_for_path(root, path).map(EntryLeaseGuard::new)
}

pub fn protect_path(path: &Path) -> Option<EntryLeaseGuard> {
    let config = load_cache_config();
    let root = resolve_cache_dir(&config).ok()?;
    protect_path_in(&root, path)
}

pub(super) fn lease_verified_download(root: &Path, path: &Path) -> Option<EntryLeaseGuard> {
    let key = entry_key_for_path(root, path)?;
    let lease = EntryLeaseGuard::new(key.clone());
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    live_entries(root, load_index_from(root))
        .iter()
        .any(|entry| {
            entry.key == key
                && entry.kind == "download"
                && entry.verified
                && entry.payload_path == path
                && entry.source_size == meta.len()
        })
        .then_some(lease)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FirmwareCacheConfig {
    pub enabled: bool,
    pub cache_dir: Option<PathBuf>,
    pub max_bytes: u64,
    pub min_free_bytes: u64,
}

impl Default for FirmwareCacheConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            cache_dir: None,
            max_bytes: DEFAULT_MAX_BYTES,
            min_free_bytes: DEFAULT_MIN_FREE_BYTES,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CacheEntry {
    pub key: String,
    pub kind: String,
    pub source_path: String,
    pub file_name: String,
    pub payload_path: PathBuf,
    pub source_size: u64,
    pub source_mtime_high: u32,
    pub source_mtime_low: u32,
    pub cached_bytes: u64,
    pub sha256: Option<String>,
    pub verified: bool,
    pub pinned: bool,
    pub created_at: String,
    pub last_used_at: String,
    pub hits: u64,
}

fn default_cache_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CacheLogEvent {
    #[serde(default = "default_cache_schema_version")]
    pub schema_version: u32,
    pub timestamp: String,
    pub event: String,
    pub key: Option<String>,
    pub source_path: Option<String>,
    pub bytes: Option<u64>,
    pub duration_ms: Option<u64>,
    pub sha256: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FirmwareCacheOverview {
    #[serde(default)]
    pub short_paths: bool,
    pub config: FirmwareCacheConfig,
    pub resolved_dir: PathBuf,
    pub used_bytes: u64,
    pub entry_count: usize,
    pub entries: Vec<CacheEntry>,
    pub log_path: PathBuf,
    pub recent_logs: Vec<CacheLogEvent>,
    #[serde(default)]
    pub origins: Vec<(PathBuf, String)>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CachedFirmwareMatch {
    pub download: Option<CacheEntry>,
    pub extracted: Option<CacheEntry>,
}

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

pub fn config_file_path() -> Result<PathBuf, String> {
    crate::self_test::storage::data_file_path("flash-cache-config.json")
}

pub fn load_cache_config_from(path: &Path) -> FirmwareCacheConfig {
    crate::self_test::storage::load_json_or_default(path)
}

pub fn save_cache_config_to(path: &Path, config: &FirmwareCacheConfig) -> Result<(), String> {
    crate::self_test::storage::save_json_atomic(path, config)
}

pub fn load_cache_config() -> FirmwareCacheConfig {
    config_file_path()
        .map(|path| load_cache_config_from(&path))
        .unwrap_or_default()
}

pub fn save_cache_config(config: &FirmwareCacheConfig) -> Result<(), String> {
    let path = config_file_path()?;
    save_cache_config_to(&path, config)
}

pub fn resolve_cache_dir(config: &FirmwareCacheConfig) -> Result<PathBuf, String> {
    if let Some(custom) = config.cache_dir.as_ref()
        && custom.is_absolute()
        && !custom.as_os_str().is_empty()
    {
        return Ok(custom.clone());
    }
    let dir = self_test::data_dir().map_err(|error| {
        error
            .message
            .unwrap_or_else(|| format!("Storage error: {}", error.code))
    })?;
    Ok(dir.join("firmware-cache"))
}

pub fn log_file_path(root: &Path) -> PathBuf {
    root.join("firmware-cache.jsonl")
}

pub fn append_log(root: &Path, event: CacheLogEvent) {
    let _guard = CACHE_LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(err) = fs::create_dir_all(root) {
        crate::app_log::log_event(
            "WARN",
            "firmware-cache",
            &format!("append_log create_dir_all failed: {err}"),
        );
        return;
    }
    let path = log_file_path(root);
    if let Ok(meta) = fs::metadata(&path)
        && meta.len() >= MAX_LOG_BYTES
    {
        let prev = root.join("firmware-cache.prev.jsonl");
        if let Err(err) = fs::remove_file(&prev)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            crate::app_log::log_event(
                "WARN",
                "firmware-cache",
                &format!("append_log remove previous log failed: {err}"),
            );
        }
        if let Err(err) = fs::rename(&path, &prev) {
            crate::app_log::log_event(
                "WARN",
                "firmware-cache",
                &format!("append_log rotate rename failed: {err}"),
            );
        }
    }
    let line = match serde_json::to_string(&event) {
        Ok(line) => line,
        Err(err) => {
            crate::app_log::log_event(
                "WARN",
                "firmware-cache",
                &format!("append_log serialize failed: {err}"),
            );
            return;
        }
    };
    match OpenOptions::new().create(true).append(true).open(&path) {
        Ok(mut file) => {
            if let Err(err) = writeln!(file, "{line}") {
                crate::app_log::log_event(
                    "WARN",
                    "firmware-cache",
                    &format!("append_log write failed: {err}"),
                );
            }
        }
        Err(err) => {
            crate::app_log::log_event(
                "WARN",
                "firmware-cache",
                &format!("append_log open failed: {err}"),
            );
        }
    }
}

pub fn read_recent_logs(root: &Path, limit: usize) -> Vec<CacheLogEvent> {
    let path = log_file_path(root);
    let Ok(file) = File::open(&path) else {
        return Vec::new();
    };
    let reader = BufReader::new(file);
    let mut events = Vec::new();
    for line in reader.lines().map_while(Result::ok) {
        if let Ok(parsed) = serde_json::from_str::<CacheLogEvent>(&line) {
            events.push(parsed);
        }
    }
    events.reverse();
    events.truncate(limit);
    events
}

pub fn compute_cache_key(
    kind: &str,
    source: &str,
    size: u64,
    mtime_high: u32,
    mtime_low: u32,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!(
        "{kind}|{}|{size}|{mtime_high}|{mtime_low}",
        source.to_ascii_lowercase()
    ));
    let digest = hasher.finalize();
    digest[..12]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn dir_size_bytes(path: &Path) -> u64 {
    if path.is_file() {
        return fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    }
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0_u64;
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let entry_path = entry.path();
        if kind.is_dir() {
            total = total.saturating_add(dir_size_bytes(&entry_path));
        } else if kind.is_file() {
            total = total.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
        }
    }
    total
}

#[cfg(windows)]
pub fn available_disk_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let probe = path.ancestors().find(|ancestor| ancestor.exists())?;
    let wide: Vec<u16> = probe.as_os_str().encode_wide().chain([0]).collect();
    let mut free_for_caller = 0_u64;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_for_caller,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free_for_caller)
}

#[cfg(not(windows))]
pub fn available_disk_bytes(_path: &Path) -> Option<u64> {
    None
}

fn short_layout(root: &Path) -> bool {
    root.join(".spm-short-v1").is_file()
}

pub fn payload_dir(root: &Path, entry: &Path) -> PathBuf {
    entry.join(if short_layout(root) { "p" } else { "payload" })
}

fn copy_cache_tree(from: &Path, to: &Path) -> Result<u64, String> {
    fn copy(from: &Path, to: &Path) -> std::io::Result<u64> {
        let meta = fs::symlink_metadata(from)?;
        if meta.is_symlink() {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(std::io::ErrorKind::InvalidInput.into());
            }
        }
        if meta.is_dir() {
            fs::create_dir(to)?;
            let mut total = 0;
            for item in fs::read_dir(from)? {
                let item = item?;
                total += copy(&item.path(), &to.join(item.file_name()))?;
            }
            return Ok(total);
        }
        if !meta.is_file() {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        let mut src = File::open(from)?;
        let mut dest = File::create_new(to)?;
        let count = std::io::copy(&mut src, &mut dest)?;
        if count != meta.len() || src.metadata()?.modified()? != meta.modified()? {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        dest.set_modified(meta.modified()?)?;
        dest.sync_all()?;
        fs::set_permissions(to, meta.permissions())?;
        Ok(count)
    }
    copy(from, to).map_err(|e| format!("{}: {e}", from.display()))
}

fn migrate_into(old: &Path, new: &Path, mut entries: Vec<CacheEntry>) -> Result<(), String> {
    fs::write(new.join(".spm-short-v1"), b"1").map_err(|e| e.to_string())?;
    fs::create_dir(entries_dir(new)).map_err(|e| e.to_string())?;
    entries.sort_by_key(|e| e.kind != "download");
    let mut moved = HashMap::new();
    for entry in &mut entries {
        let original = entry.payload_path.clone();
        if entry.key.len() != 24
            || !entry.key.bytes().all(|c| c.is_ascii_hexdigit())
            || !original.starts_with(payload_dir(old, &entries_dir(old).join(&entry.key)))
            || original.components().any(|c| c == Component::ParentDir)
            || !original
                .canonicalize()
                .map_err(|e| e.to_string())?
                .starts_with(old.canonicalize().map_err(|e| e.to_string())?)
        {
            return Err("Invalid cache entry.".into());
        }
        if entry.kind == "extracted"
            && let Some(source) = moved.get(&entry.source_path)
        {
            entry.source_path = String::clone(source);
            entry.key = compute_cache_key(
                "extracted",
                &entry.source_path,
                entry.source_size,
                entry.source_mtime_high,
                entry.source_mtime_low,
            );
        }
        let folder = entries_dir(new).join(&entry.key);
        fs::create_dir(&folder).map_err(|e| e.to_string())?;
        let mut target = payload_dir(new, &folder);
        if entry.kind == "download" {
            fs::create_dir(&target).map_err(|e| e.to_string())?;
            target.push(original.file_name().ok_or("Missing cache filename.")?);
        }
        if copy_cache_tree(&original, &target)? != entry.cached_bytes {
            return Err("Cache size changed during migration.".into());
        }
        if entry.kind == "download"
            && let Some(expected) = entry.sha256.as_ref()
        {
            let mut hash = Sha256::new();
            let mut input = File::open(&target).map_err(|e| e.to_string())?;
            let mut buffer = vec![0u8; 1024 * 1024];
            loop {
                let n = std::io::Read::read(&mut input, &mut buffer).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                hash.update(&buffer[..n]);
            }
            if !hash
                .finalize()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
                .eq_ignore_ascii_case(expected)
            {
                return Err("Cache SHA-256 mismatch.".into());
            }
        }
        moved.insert(
            original.to_string_lossy().into_owned(),
            target.to_string_lossy().into_owned(),
        );
        entry.payload_path = target;
        fs::write(folder.join(".ready"), b"ok").map_err(|e| e.to_string())?;
        append_log(
            new,
            CacheLogEvent {
                schema_version: 1,
                timestamp: now_iso(),
                event: "cache_commit".into(),
                key: Some(entry.key.clone()),
                source_path: Some(entry.source_path.clone()),
                bytes: Some(entry.cached_bytes),
                duration_ms: None,
                sha256: entry.sha256.clone(),
                detail: Some(entry.kind.clone()),
            },
        );
    }
    save_index_to(new, &entries)
}

pub fn migrate_short(new: &Path) -> Result<FirmwareCacheOverview, String> {
    let mut config = load_cache_config();
    let old = resolve_cache_dir(&config)?;
    let parent = new.parent().ok_or("Invalid cache directory.")?;
    if !new.is_absolute()
        || super::resolve::is_remote_path(new)
        || new.exists()
        || (old.exists()
            && parent
                .canonicalize()
                .map_err(|e| e.to_string())?
                .starts_with(old.canonicalize().map_err(|e| e.to_string())?))
    {
        return Err(
            "Select a local folder outside the current cache. The SPM subfolder must not exist."
                .into(),
        );
    }
    let snapshot = if index_file_path(&old).exists() {
        let bytes = fs::read(index_file_path(&old)).map_err(|e| e.to_string())?;
        serde_json::from_slice::<Vec<CacheEntry>>(&bytes).map_err(|e| e.to_string())?
    } else {
        Vec::new()
    };
    let entries = live_entries(&old, snapshot.clone());
    let size = entries
        .iter()
        .fold(0u64, |n, e| n.saturating_add(e.cached_bytes));
    if available_disk_bytes(parent)
        .is_some_and(|free| free < size.saturating_add(config.min_free_bytes))
    {
        return Err("Insufficient free disk space for firmware cache.".into());
    }
    let _leases: Vec<_> = entries
        .iter()
        .map(|e| EntryLeaseGuard::new(e.key.clone()))
        .collect();
    fs::create_dir(new).map_err(|e| e.to_string())?;
    let result = migrate_into(&old, new, entries).and_then(|()| {
        if config != load_cache_config()
            || snapshot != load_index_from(&old)
            || registry()
                .lock()
                .map_err(|_| "Cache lock")?
                .partials
                .keys()
                .any(|p| p.starts_with(&old))
        {
            return Err(
                "Cache changed during migration. Retry after active transfers finish.".into(),
            );
        }
        config.cache_dir = Some(new.to_owned());
        save_cache_config(&config)
    });
    if let Err(error) = result {
        let _ = fs::remove_dir_all(new);
        return Err(error);
    }
    cache_overview()
}

fn entries_dir(root: &Path) -> PathBuf {
    root.join(if short_layout(root) { "e" } else { "entries" })
}

fn index_file_path(root: &Path) -> PathBuf {
    root.join("index.json")
}

pub fn load_index_from(root: &Path) -> Vec<CacheEntry> {
    let path = index_file_path(root);
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    if bytes.is_empty() {
        return Vec::new();
    }
    serde_json::from_slice(&bytes).unwrap_or_default()
}

pub fn save_index_to(root: &Path, entries: &[CacheEntry]) -> Result<(), String> {
    let path = index_file_path(root);
    let json = serde_json::to_vec_pretty(entries).map_err(|error| error.to_string())?;
    self_test::write_atomic(&path, &json).map_err(|error| error.message.unwrap_or(error.code))
}

fn partial_owner_pid(name: &str) -> Option<u32> {
    let rest = name.split_once(".partial-")?.1;
    let pid_str = rest.split('-').next()?;
    pid_str.parse::<u32>().ok()
}

fn is_other_process_alive(pid: u32) -> bool {
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    #[cfg(unix)]
    {
        Path::new(&format!("/proc/{pid}")).exists()
    }
    #[cfg(windows)]
    {
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const STILL_ACTIVE: u32 = 259;
        unsafe extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut core::ffi::c_void;
            fn GetExitCodeProcess(handle: *mut core::ffi::c_void, code: *mut u32) -> i32;
            fn CloseHandle(handle: *mut core::ffi::c_void) -> i32;
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut exit_code = 0_u32;
            let ok = GetExitCodeProcess(handle, &mut exit_code);
            let _ = CloseHandle(handle);
            ok != 0 && exit_code == STILL_ACTIVE
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = pid;
        false
    }
}

pub fn sweep_stale_entries_in(root: &Path) -> usize {
    let dir = entries_dir(root);
    let Ok(items) = fs::read_dir(&dir) else {
        return 0;
    };
    let mut removed = 0_usize;
    for item in items.flatten() {
        let Ok(kind) = item.file_type() else {
            continue;
        };
        if !kind.is_dir() {
            continue;
        }
        let path = item.path();
        if is_partial_active(&path) {
            continue;
        }
        let name = item.file_name().to_string_lossy().into_owned();
        if partial_owner_pid(&name).is_some_and(is_other_process_alive) {
            continue;
        }
        let is_partial = name.contains(".partial");
        let has_ready = path.join(".ready").is_file();
        if (is_partial || !has_ready) && fs::remove_dir_all(&path).is_ok() {
            if is_partial && has_ready {
                crate::app_log::log_event(
                    "WARN",
                    "firmware-cache",
                    &format!("sweep_removed_ready_partial path={}", path.display()),
                );
            }
            removed += 1;
        }
    }
    if removed > 0 {
        append_log(
            root,
            CacheLogEvent {
                schema_version: 1,
                timestamp: now_iso(),
                event: "sweep".into(),
                key: None,
                source_path: None,
                bytes: None,
                duration_ms: None,
                sha256: None,
                detail: Some(format!("Removed {removed} incomplete cache directories")),
            },
        );
    }
    removed
}

fn live_entries(root: &Path, raw: Vec<CacheEntry>) -> Vec<CacheEntry> {
    let dir = entries_dir(root);
    raw.into_iter()
        .filter(|entry| {
            if !matches!(
                Path::new(&entry.key)
                    .components()
                    .collect::<Vec<_>>()
                    .as_slice(),
                [Component::Normal(_)]
            ) {
                return false;
            }
            let folder = dir.join(&entry.key);
            folder.join(".ready").is_file()
                && entry.payload_path.starts_with(&folder)
                && !entry
                    .payload_path
                    .components()
                    .any(|part| part == Component::ParentDir)
                && entry
                    .payload_path
                    .metadata()
                    .is_ok_and(|meta| match entry.kind.as_str() {
                        "download" => meta.is_file() && meta.len() == entry.cached_bytes,
                        "extracted" => meta.is_dir(),
                        _ => false,
                    })
        })
        .collect()
}

pub fn evict_to_budget_in(
    root: &Path,
    incoming_bytes: u64,
    config: &FirmwareCacheConfig,
) -> Result<Vec<String>, String> {
    let _write = INDEX_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut entries = live_entries(root, load_index_from(root));
    let mut used: u64 = entries.iter().map(|entry| entry.cached_bytes).sum();
    let mut evicted = Vec::new();
    let dir = entries_dir(root);

    loop {
        let over_quota =
            config.max_bytes > 0 && used.saturating_add(incoming_bytes) > config.max_bytes;
        let low_disk = available_disk_bytes(root)
            .is_some_and(|free| free < incoming_bytes.saturating_add(config.min_free_bytes));
        if !over_quota && !low_disk {
            break;
        }
        let candidate_idx = entries
            .iter()
            .enumerate()
            .filter(|(_, entry)| !entry.pinned && !is_entry_protected(&entry.key))
            .min_by(|(_, left), (_, right)| left.last_used_at.cmp(&right.last_used_at))
            .map(|(idx, _)| idx);
        let Some(idx) = candidate_idx else {
            if low_disk {
                return Err("Insufficient free disk space for firmware cache.".into());
            }
            break;
        };
        let evict_started = std::time::Instant::now();
        fs::remove_dir_all(dir.join(&entries[idx].key)).map_err(|error| error.to_string())?;
        let evict_ms = evict_started.elapsed().as_millis() as u64;
        let removed = entries.remove(idx);
        used = used.saturating_sub(removed.cached_bytes);
        evicted.push(removed.key.clone());
        append_log(
            root,
            CacheLogEvent {
                schema_version: 1,
                timestamp: now_iso(),
                event: "evict".into(),
                key: Some(removed.key),
                source_path: Some(removed.source_path),
                bytes: Some(removed.cached_bytes),
                duration_ms: Some(evict_ms),
                sha256: removed.sha256,
                detail: Some(if low_disk {
                    "Evicted for low disk space".into()
                } else {
                    "Evicted by LRU quota".into()
                }),
            },
        );
    }

    save_index_to(root, &entries)?;
    Ok(evicted)
}

pub fn lookup_entry_in(root: &Path, key: &str) -> Option<CacheEntry> {
    let lookup_started = std::time::Instant::now();
    let _write = INDEX_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut entries = live_entries(root, load_index_from(root));
    let idx = entries.iter().position(|entry| entry.key == key)?;
    entries[idx].hits = entries[idx].hits.saturating_add(1);
    entries[idx].last_used_at = now_iso();
    let hit = entries[idx].clone();
    let _ = save_index_to(root, &entries);
    append_log(
        root,
        CacheLogEvent {
            schema_version: 1,
            timestamp: now_iso(),
            event: "cache_hit".into(),
            key: Some(hit.key.clone()),
            source_path: Some(hit.source_path.clone()),
            bytes: Some(hit.cached_bytes),
            duration_ms: Some(lookup_started.elapsed().as_millis() as u64),
            sha256: hit.sha256.clone(),
            detail: Some(hit.kind.clone()),
        },
    );
    Some(hit)
}

pub fn prepare_partial_dir_in(
    root: &Path,
    key: &str,
    incoming_bytes: u64,
    config: &FirmwareCacheConfig,
) -> Result<PartialDirGuard, String> {
    fs::create_dir_all(entries_dir(root)).map_err(|error| error.to_string())?;
    let _ = sweep_stale_entries_in(root);
    let _ = evict_to_budget_in(root, incoming_bytes, config)?;
    let name = if short_layout(root) {
        format!("t{:x}-{:x}.partial", std::process::id(), next_partial_seq())
    } else {
        format!(
            "{key}.partial-{}-{}",
            std::process::id(),
            next_partial_seq()
        )
    };
    let partial = entries_dir(root).join(name);
    let guard = PartialDirGuard::new(partial.clone());
    if partial.exists() {
        fs::remove_dir_all(&partial).map_err(|error| error.to_string())?;
    }
    fs::create_dir_all(payload_dir(root, &partial)).map_err(|error| error.to_string())?;
    Ok(guard)
}

fn is_transient_fs_lock_error(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::PermissionDenied
        || matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

fn rename_dir_with_retry(from: &Path, to: &Path) -> Result<usize, std::io::Error> {
    const DELAYS_MS: [u64; 8] = [150, 300, 500, 800, 1200, 1500, 2000, 2500];
    let mut attempts = 0;
    loop {
        match fs::rename(from, to) {
            Ok(()) => return Ok(attempts),
            Err(err) if is_transient_fs_lock_error(&err) && attempts < DELAYS_MS.len() => {
                let delay_ms = DELAYS_MS[attempts];
                attempts += 1;
                crate::app_log::log_event(
                    "WARN",
                    "firmware-cache",
                    &format!(
                        "rename_retry attempt={} delay_ms={} os_error={:?} from={} to={} error={err}",
                        attempts,
                        delay_ms,
                        err.raw_os_error(),
                        from.display(),
                        to.display(),
                    ),
                );
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            }
            Err(err) => return Err(err),
        }
    }
}

fn remove_dir_all_with_retry(path: &Path) -> Result<(), std::io::Error> {
    const DELAYS_MS: [u64; 5] = [100, 200, 400, 800, 1200];
    let mut attempts = 0;
    loop {
        match fs::remove_dir_all(path) {
            Ok(()) => return Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(err) if is_transient_fs_lock_error(&err) && attempts < DELAYS_MS.len() => {
                let delay_ms = DELAYS_MS[attempts];
                attempts += 1;
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            }
            Err(err) => return Err(err),
        }
    }
}

pub fn commit_entry_in(
    root: &Path,
    partial_dir: &Path,
    mut entry: CacheEntry,
    duration_ms: u64,
) -> Result<CacheEntry, String> {
    let lock_started = std::time::Instant::now();
    let _write = INDEX_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let lock_wait_ms = lock_started.elapsed().as_millis() as u64;
    let final_dir = entries_dir(root).join(&entry.key);
    if final_dir.exists() {
        if is_entry_protected(&entry.key) {
            return Err("This cache entry is currently in use and cannot be deleted.".into());
        }
        remove_dir_all_with_retry(&final_dir).map_err(|error| {
            let msg = error.to_string();
            append_log(
                root,
                CacheLogEvent {
                    schema_version: 1,
                    timestamp: now_iso(),
                    event: "cache_commit_failed".into(),
                    key: Some(entry.key.clone()),
                    source_path: Some(entry.source_path.clone()),
                    bytes: Some(entry.cached_bytes),
                    duration_ms: Some(duration_ms),
                    sha256: entry.sha256.clone(),
                    detail: Some(format!("remove_existing_failed: {msg}")),
                },
            );
            crate::app_log::log_event(
                "WARN",
                "firmware-cache",
                &format!(
                    "commit_remove_existing_failed key={} path={} error={msg}",
                    entry.key,
                    final_dir.display()
                ),
            );
            msg
        })?;
    }
    fs::write(partial_dir.join(".ready"), b"ok").map_err(|error| error.to_string())?;
    let rename_started = std::time::Instant::now();
    let retries = rename_dir_with_retry(partial_dir, &final_dir).map_err(|error| {
        let msg = error.to_string();
        append_log(
            root,
            CacheLogEvent {
                schema_version: 1,
                timestamp: now_iso(),
                event: "cache_commit_failed".into(),
                key: Some(entry.key.clone()),
                source_path: Some(entry.source_path.clone()),
                bytes: Some(entry.cached_bytes),
                duration_ms: Some(duration_ms),
                sha256: entry.sha256.clone(),
                detail: Some(format!("rename_failed: {msg}")),
            },
        );
        crate::app_log::log_event(
            "WARN",
            "firmware-cache",
            &format!(
                "commit_rename_failed key={} from={} to={} os_error={:?} error={msg}",
                entry.key,
                partial_dir.display(),
                final_dir.display(),
                error.raw_os_error(),
            ),
        );
        msg
    })?;
    let rename_ms = rename_started.elapsed().as_millis() as u64;
    if retries > 0 {
        crate::app_log::log_event(
            "INFO",
            "firmware-cache",
            &format!(
                "commit_rename_recovered key={} retries={retries}",
                entry.key
            ),
        );
    }
    if let Ok(rel) = entry.payload_path.strip_prefix(partial_dir) {
        entry.payload_path = final_dir.join(rel);
    } else {
        entry.payload_path = payload_dir(root, &final_dir);
    }
    let mut entries = live_entries(root, load_index_from(root));
    entries.retain(|existing| existing.key != entry.key);
    entries.insert(0, entry.clone());
    let index_save_started = std::time::Instant::now();
    save_index_to(root, &entries)?;
    let index_save_ms = index_save_started.elapsed().as_millis() as u64;
    crate::app_log::log_event(
        "INFO",
        "firmware-cache",
        &format!(
            "commit key={} kind={} bytes={} duration_ms={duration_ms} lock_wait_ms={lock_wait_ms} rename_ms={rename_ms} index_save_ms={index_save_ms} retries={retries}",
            entry.key, entry.kind, entry.cached_bytes,
        ),
    );
    append_log(
        root,
        CacheLogEvent {
            schema_version: 1,
            timestamp: now_iso(),
            event: "cache_commit".into(),
            key: Some(entry.key.clone()),
            source_path: Some(entry.source_path.clone()),
            bytes: Some(entry.cached_bytes),
            duration_ms: Some(duration_ms),
            sha256: entry.sha256.clone(),
            detail: Some(entry.kind.clone()),
        },
    );
    Ok(entry)
}

pub fn lookup_entry(key: &str) -> Option<CacheEntry> {
    let config = load_cache_config();
    if !config.enabled {
        return None;
    }
    let root = resolve_cache_dir(&config).ok()?;
    lookup_entry_in(&root, key)
}

fn normalize_source_key(raw: &str) -> String {
    let mut cleaned = raw.trim().trim_matches(['"', '\'']).trim().to_owned();
    if cleaned
        .get(..6)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("smb://"))
        && let Some(rest) = cleaned.get(6..)
    {
        cleaned = format!(r"\\{}", rest.replace('/', r"\"));
    }
    #[cfg(windows)]
    {
        cleaned = cleaned.replace('/', r"\");
        while cleaned.len() > 3 && cleaned.ends_with('\\') {
            cleaned.pop();
        }
        cleaned.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        while cleaned.len() > 1 && cleaned.ends_with('/') {
            cleaned.pop();
        }
        cleaned
    }
}

pub fn find_for_source_in(root: &Path, source_path: &str) -> CachedFirmwareMatch {
    let target = normalize_source_key(source_path);
    if target.is_empty() {
        return CachedFirmwareMatch::default();
    }
    let mut entries = live_entries(root, load_index_from(root));
    entries.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));

    let download = entries
        .iter()
        .find(|entry| {
            entry.kind == "download"
                && (normalize_source_key(&entry.source_path) == target
                    || normalize_source_key(&entry.payload_path.to_string_lossy()) == target)
        })
        .cloned();
    let download_payload_key = download
        .as_ref()
        .map(|entry| normalize_source_key(&entry.payload_path.to_string_lossy()));

    let extracted = entries
        .iter()
        .find(|entry| {
            if entry.kind != "extracted" {
                return false;
            }
            let src_key = normalize_source_key(&entry.source_path);
            let payload_key = normalize_source_key(&entry.payload_path.to_string_lossy());
            src_key == target
                || payload_key == target
                || download_payload_key
                    .as_deref()
                    .is_some_and(|key| src_key == key)
        })
        .cloned();

    CachedFirmwareMatch {
        download,
        extracted,
    }
}

pub fn find_for_source(source_path: &str) -> CachedFirmwareMatch {
    let config = load_cache_config();
    if !config.enabled {
        return CachedFirmwareMatch::default();
    }
    let Ok(root) = resolve_cache_dir(&config) else {
        return CachedFirmwareMatch::default();
    };
    find_for_source_in(&root, source_path)
}

fn extracted_dir_in(root: &Path, key: &str) -> Result<PathBuf, String> {
    let entry = live_entries(root, load_index_from(root))
        .into_iter()
        .find(|entry| entry.key == key && entry.kind == "extracted")
        .ok_or("Extracted firmware is no longer cached.")?;
    let expected = payload_dir(root, &entries_dir(root).join(key));
    if entry.payload_path != expected {
        return Err("Invalid extracted firmware path.".into());
    }
    Ok(expected)
}

pub fn extracted_dir(key: &str) -> Result<PathBuf, String> {
    extracted_dir_in(&resolve_cache_dir(&load_cache_config())?, key)
}

pub fn touch_entry(key: &str) -> Option<CacheEntry> {
    lookup_entry(key)
}

pub fn prepare_partial_dir(
    key: &str,
    incoming_bytes: u64,
) -> Result<(PathBuf, PartialDirGuard), String> {
    let config = load_cache_config();
    let root = resolve_cache_dir(&config)?;
    let partial = prepare_partial_dir_in(&root, key, incoming_bytes, &config)?;
    Ok((root, partial))
}

pub fn commit_entry(
    root: &Path,
    partial_dir: &Path,
    entry: CacheEntry,
    duration_ms: u64,
) -> Result<CacheEntry, String> {
    commit_entry_in(root, partial_dir, entry, duration_ms)
}

pub fn log_event(event: CacheLogEvent) {
    let config = load_cache_config();
    if let Ok(root) = resolve_cache_dir(&config) {
        append_log(&root, event);
    }
}

pub fn cache_overview() -> Result<FirmwareCacheOverview, String> {
    let config = load_cache_config();
    let root = resolve_cache_dir(&config)?;
    let _ = sweep_stale_entries_in(&root);
    let mut entries = live_entries(&root, load_index_from(&root));
    entries.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
    let used_bytes = entries.iter().map(|entry| entry.cached_bytes).sum();
    let entry_count = entries.len();
    let log_path = log_file_path(&root);
    let mut recent_logs = read_recent_logs(&root, usize::MAX);
    let entries_root = entries_dir(&root);
    let payload_name = payload_dir(&root, Path::new(""));
    let origins = recent_logs
        .iter()
        .filter_map(|event| {
            if event.event != "cache_commit" {
                return None;
            }
            let key = event.key.as_ref()?;
            let source = event.source_path.as_ref()?;
            let mut payload = entries_root.join(key).join(&payload_name);
            match event.detail.as_deref()? {
                "download" => payload.push(Path::new(source).file_name()?),
                "extracted" => {}
                _ => return None,
            }
            Some((payload, source.clone()))
        })
        .take(256)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    recent_logs.truncate(40);
    Ok(FirmwareCacheOverview {
        short_paths: short_layout(&root),
        config,
        resolved_dir: root,
        used_bytes,
        entry_count,
        entries,
        log_path,
        recent_logs,
        origins,
    })
}

pub fn update_cache_config(
    enabled: bool,
    cache_dir: Option<String>,
    max_gb: u64,
) -> Result<FirmwareCacheOverview, String> {
    let mut config = load_cache_config();
    config.enabled = enabled;
    config.cache_dir = cache_dir
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    if let Some(dir) = config.cache_dir.as_ref()
        && !dir.is_absolute()
    {
        return Err("Choose an absolute cache directory path.".into());
    }
    config.max_bytes = max_gb.max(1).saturating_mul(1024 * 1024 * 1024);
    save_cache_config(&config)?;
    let root = resolve_cache_dir(&config)?;
    let _ = evict_to_budget_in(&root, 0, &config);
    cache_overview()
}

pub fn set_entry_pinned(key: &str, pinned: bool) -> Result<FirmwareCacheOverview, String> {
    let _write = INDEX_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let config = load_cache_config();
    let root = resolve_cache_dir(&config)?;
    let mut entries = live_entries(&root, load_index_from(&root));
    let Some(entry) = entries.iter_mut().find(|item| item.key == key) else {
        return Err("Cache entry not found.".into());
    };
    entry.pinned = pinned;
    save_index_to(&root, &entries)?;
    cache_overview()
}

pub fn delete_entry_in(root: &Path, key: &str) -> Result<(), String> {
    let _write = INDEX_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    if is_entry_protected(key) {
        return Err("This cache entry is currently in use and cannot be deleted.".into());
    }
    let mut entries = live_entries(root, load_index_from(root));
    if !matches!(
        Path::new(key).components().collect::<Vec<_>>().as_slice(),
        [Component::Normal(_)]
    ) || !entries.iter().any(|entry| entry.key == key)
    {
        return Err("Invalid cache key.".into());
    }
    entries.retain(|item| item.key != key);
    fs::remove_dir_all(entries_dir(root).join(key)).map_err(|e| e.to_string())?;
    save_index_to(root, &entries)?;
    append_log(
        root,
        CacheLogEvent {
            schema_version: 1,
            timestamp: now_iso(),
            event: "delete".into(),
            key: Some(key.to_owned()),
            source_path: None,
            bytes: None,
            duration_ms: None,
            sha256: None,
            detail: Some("Deleted manually".into()),
        },
    );
    Ok(())
}

pub fn delete_entry(key: &str) -> Result<FirmwareCacheOverview, String> {
    let config = load_cache_config();
    let root = resolve_cache_dir(&config)?;
    delete_entry_in(&root, key)?;
    cache_overview()
}

pub fn clear_cache_in(root: &Path, include_pinned: bool) -> Result<usize, String> {
    let _write = INDEX_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let entries = live_entries(root, load_index_from(root));
    let mut kept = Vec::new();
    let mut cleared = 0_usize;
    for entry in entries {
        if is_entry_protected(&entry.key) || (entry.pinned && !include_pinned) {
            kept.push(entry);
        } else {
            fs::remove_dir_all(entries_dir(root).join(&entry.key)).map_err(|e| e.to_string())?;
            cleared += 1;
        }
    }
    save_index_to(root, &kept)?;
    append_log(
        root,
        CacheLogEvent {
            schema_version: 1,
            timestamp: now_iso(),
            event: "clear".into(),
            key: None,
            source_path: None,
            bytes: None,
            duration_ms: None,
            sha256: None,
            detail: Some(format!("Cleared {cleared} cache entries")),
        },
    );
    Ok(cleared)
}

pub fn clear_cache(include_pinned: bool) -> Result<FirmwareCacheOverview, String> {
    let config = load_cache_config();
    let root = resolve_cache_dir(&config)?;
    let _ = clear_cache_in(&root, include_pinned)?;
    cache_overview()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sweep_skips_active_partial_dir() {
        let base = std::env::temp_dir().join(format!("spm-cache-sweep-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let config = FirmwareCacheConfig {
            enabled: true,
            cache_dir: Some(base.clone()),
            max_bytes: 1024,
            min_free_bytes: 0,
        };

        let active_guard = prepare_partial_dir_in(&base, "active_key", 100, &config).unwrap();
        let stale = entries_dir(&base).join("stale.partial");
        fs::create_dir_all(&stale).unwrap();

        let removed = sweep_stale_entries_in(&base);
        assert_eq!(removed, 1);
        assert!(active_guard.path().is_dir());
        assert!(!stale.exists());

        drop(active_guard);
        let removed_after_drop = sweep_stale_entries_in(&base);
        assert_eq!(removed_after_drop, 1);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn eviction_skips_protected_input_entry() {
        let base = std::env::temp_dir().join(format!("spm-cache-evict-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let config = FirmwareCacheConfig {
            enabled: true,
            cache_dir: Some(base.clone()),
            max_bytes: 150,
            min_free_bytes: 0,
        };

        let partial1 = prepare_partial_dir_in(&base, "entry1", 100, &config).unwrap();
        let file1 = partial1.path().join("payload").join("rom1.zip");
        fs::write(&file1, vec![1_u8; 100]).unwrap();
        let committed1 = commit_entry_in(
            &base,
            partial1.path(),
            CacheEntry {
                key: "entry1".into(),
                kind: "download".into(),
                source_path: r"\\nas\Share\rom1.zip".into(),
                file_name: "rom1.zip".into(),
                payload_path: file1,
                source_size: 100,
                source_mtime_high: 1,
                source_mtime_low: 1,
                cached_bytes: 100,
                sha256: Some("abc".into()),
                verified: true,
                pinned: false,
                created_at: "2026-11-30T00:00:00Z".into(),
                last_used_at: "2026-11-30T00:00:00Z".into(),
                hits: 0,
            },
            10,
        )
        .unwrap();
        drop(partial1);

        assert!(
            lease_verified_download(&base, &committed1.payload_path.with_extension("pac"))
                .is_none()
        );
        let _lease = lease_verified_download(&base, &committed1.payload_path).unwrap();
        let partial2 = prepare_partial_dir_in(&base, "entry2", 100, &config).unwrap();
        assert!(committed1.payload_path.is_file());
        drop(partial2);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn delete_and_clear_skip_protected_active_entry() {
        let base = std::env::temp_dir().join(format!("spm-cache-delete-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let config = FirmwareCacheConfig {
            enabled: true,
            cache_dir: Some(base.clone()),
            max_bytes: 1024,
            min_free_bytes: 0,
        };

        let partial = prepare_partial_dir_in(&base, "delete_test_entry1", 100, &config).unwrap();
        let file = partial.path().join("payload").join("rom1.zip");
        fs::write(&file, vec![1_u8; 100]).unwrap();
        let committed = commit_entry_in(
            &base,
            partial.path(),
            CacheEntry {
                key: "delete_test_entry1".into(),
                kind: "download".into(),
                source_path: r"\\nas\Share\rom1.zip".into(),
                file_name: "rom1.zip".into(),
                payload_path: file,
                source_size: 100,
                source_mtime_high: 1,
                source_mtime_low: 1,
                cached_bytes: 100,
                sha256: Some("abc".into()),
                verified: true,
                pinned: false,
                created_at: "2026-11-30T00:00:00Z".into(),
                last_used_at: "2026-11-30T00:00:00Z".into(),
                hits: 0,
            },
            10,
        )
        .unwrap();
        drop(partial);

        let lease = protect_path_in(&base, &committed.payload_path).unwrap();
        assert!(delete_entry_in(&base, "delete_test_entry1").is_err());
        assert!(committed.payload_path.is_file());
        assert_eq!(clear_cache_in(&base, true).unwrap(), 0);
        assert!(committed.payload_path.is_file());

        drop(lease);
        assert!(delete_entry_in(&base, "delete_test_entry1").is_ok());
        assert!(!committed.payload_path.exists());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn short_layout_migrates_and_validates_downloads() {
        let base = std::env::temp_dir().join(format!("spm-short-{}", std::process::id()));
        fs::create_dir(&base).unwrap();
        let old = base.join("old");
        let new = base.join("new");
        fs::create_dir(&new).unwrap();
        let key = "0123456789abcdef01234567";
        let archive = entries_dir(&old).join(key).join("payload/a.zip");
        fs::create_dir_all(archive.parent().unwrap()).unwrap();
        fs::write(&archive, b"abc").unwrap();
        let mut entry = CacheEntry {
            key: key.into(),
            kind: "download".into(),
            source_path: "//share/a.zip".into(),
            file_name: "a.zip".into(),
            payload_path: archive.clone(),
            source_size: 3,
            source_mtime_high: 0,
            source_mtime_low: 0,
            cached_bytes: 3,
            sha256: Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into()),
            verified: true,
            pinned: true,
            created_at: String::new(),
            last_used_at: String::new(),
            hits: 7,
        };
        let mut extracted = entry.clone();
        extracted.key = "abcdef0123456789abcdef01".into();
        extracted.kind = "extracted".into();
        extracted.source_path = archive.to_string_lossy().into_owned();
        extracted.payload_path = entries_dir(&old).join(&extracted.key).join("payload");
        fs::create_dir_all(&extracted.payload_path).unwrap();
        fs::write(extracted.payload_path.join("a.img"), b"abc").unwrap();
        migrate_into(&old, &new, vec![extracted, entry.clone()]).unwrap();
        let matches = find_for_source_in(&new, &entry.source_path);
        let hit = matches.download.unwrap();
        assert!(hit.pinned && archive.exists());
        assert!(hit.payload_path.ends_with(format!("e/{key}/p/a.zip")));
        assert_eq!(
            matches.extracted.unwrap().source_path,
            hit.payload_path.to_string_lossy()
        );
        let bad = base.join("bad");
        fs::create_dir(&bad).unwrap();
        entry.sha256 = Some("bad".into());
        assert!(migrate_into(&old, &bad, vec![entry]).is_err());
        assert!(load_index_from(&bad).is_empty());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn finds_chained_download_and_extracted_entries_for_source() {
        let base = std::env::temp_dir().join(format!("spm-cache-match-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let config = FirmwareCacheConfig {
            enabled: true,
            cache_dir: Some(base.clone()),
            max_bytes: 1024 * 1024,
            min_free_bytes: 0,
        };

        let partial_dl = prepare_partial_dir_in(&base, "dl_entry", 100, &config).unwrap();
        let dl_file = partial_dl.path().join("payload").join("rom.zip");
        fs::write(&dl_file, vec![1_u8; 100]).unwrap();
        let committed_dl = commit_entry_in(
            &base,
            partial_dl.path(),
            CacheEntry {
                key: "dl_entry".into(),
                kind: "download".into(),
                source_path: r"\\nas\Share\Builds\rom.zip".into(),
                file_name: "rom.zip".into(),
                payload_path: dl_file,
                source_size: 100,
                source_mtime_high: 1,
                source_mtime_low: 1,
                cached_bytes: 100,
                sha256: Some("abc".into()),
                verified: true,
                pinned: false,
                created_at: "2026-12-01T00:00:00Z".into(),
                last_used_at: "2026-12-01T00:00:00Z".into(),
                hits: 0,
            },
            10,
        )
        .unwrap();
        drop(partial_dl);

        let partial_ex = prepare_partial_dir_in(&base, "ex_entry", 200, &config).unwrap();
        let ex_dir = partial_ex.path().join("payload");
        fs::write(ex_dir.join("scatter.txt"), b"scatter").unwrap();
        let committed_ex = commit_entry_in(
            &base,
            partial_ex.path(),
            CacheEntry {
                key: "ex_entry".into(),
                kind: "extracted".into(),
                source_path: committed_dl.payload_path.to_string_lossy().into_owned(),
                file_name: "rom.zip".into(),
                payload_path: ex_dir,
                source_size: 100,
                source_mtime_high: 1,
                source_mtime_low: 1,
                cached_bytes: 200,
                sha256: None,
                verified: true,
                pinned: false,
                created_at: "2026-12-01T00:01:00Z".into(),
                last_used_at: "2026-12-01T00:01:00Z".into(),
                hits: 0,
            },
            20,
        )
        .unwrap();
        drop(partial_ex);

        assert_eq!(
            extracted_dir_in(&base, "ex_entry").unwrap(),
            committed_ex.payload_path
        );
        assert!(extracted_dir_in(&base, "dl_entry").is_err());
        assert!(extracted_dir_in(&base, "../ex_entry").is_err());
        let found_smb = find_for_source_in(&base, "smb://nas/Share/Builds/rom.zip");
        assert_eq!(
            found_smb.download.as_ref().map(|e| e.key.as_str()),
            Some("dl_entry")
        );
        assert_eq!(
            found_smb.extracted.as_ref().map(|e| e.key.as_str()),
            Some("ex_entry")
        );

        let found_local = find_for_source_in(&base, &committed_ex.payload_path.to_string_lossy());
        assert_eq!(
            found_local.extracted.as_ref().map(|e| e.key.as_str()),
            Some("ex_entry")
        );

        fs::remove_dir_all(&committed_ex.payload_path).unwrap();
        assert!(extracted_dir_in(&base, "ex_entry").is_err());
        let after_delete = find_for_source_in(&base, r"\\nas\Share\Builds\rom.zip");
        assert!(after_delete.download.is_some());
        assert!(after_delete.extracted.is_none());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn normalize_source_key_handles_multibyte_utf8_without_panicking() {
        let normalized = super::normalize_source_key(r"a固件\rom.pac");
        assert!(normalized.contains("rom.pac"));
        let smb = super::normalize_source_key("SMB://nas/固件/rom.pac");
        assert!(smb.starts_with(r"\\nas"));
    }
}
