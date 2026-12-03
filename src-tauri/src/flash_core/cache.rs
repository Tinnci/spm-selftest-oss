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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CacheLogEvent {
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
    pub config: FirmwareCacheConfig,
    pub resolved_dir: PathBuf,
    pub used_bytes: u64,
    pub entry_count: usize,
    pub entries: Vec<CacheEntry>,
    pub log_path: PathBuf,
    pub recent_logs: Vec<CacheLogEvent>,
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
    if fs::create_dir_all(root).is_err() {
        return;
    }
    let path = log_file_path(root);
    if let Ok(meta) = fs::metadata(&path)
        && meta.len() >= MAX_LOG_BYTES
    {
        let prev = root.join("firmware-cache.prev.jsonl");
        let _ = fs::remove_file(&prev);
        let _ = fs::rename(&path, &prev);
    }
    let Ok(line) = serde_json::to_string(&event) else {
        return;
    };
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "{line}");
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

fn entries_dir(root: &Path) -> PathBuf {
    root.join("entries")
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
        if (name.contains(".partial") || !path.join(".ready").is_file())
            && fs::remove_dir_all(&path).is_ok()
        {
            removed += 1;
        }
    }
    if removed > 0 {
        append_log(
            root,
            CacheLogEvent {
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
            dir.join(&entry.key).join(".ready").is_file() && entry.payload_path.exists()
        })
        .collect()
}

pub fn evict_to_budget_in(
    root: &Path,
    incoming_bytes: u64,
    config: &FirmwareCacheConfig,
) -> Result<Vec<String>, String> {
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
        let removed = entries.remove(idx);
        used = used.saturating_sub(removed.cached_bytes);
        let _ = fs::remove_dir_all(dir.join(&removed.key));
        evicted.push(removed.key.clone());
        append_log(
            root,
            CacheLogEvent {
                timestamp: now_iso(),
                event: "evict".into(),
                key: Some(removed.key),
                source_path: Some(removed.source_path),
                bytes: Some(removed.cached_bytes),
                duration_ms: None,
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
    let mut entries = live_entries(root, load_index_from(root));
    let idx = entries.iter().position(|entry| entry.key == key)?;
    entries[idx].hits = entries[idx].hits.saturating_add(1);
    entries[idx].last_used_at = now_iso();
    let hit = entries[idx].clone();
    let _ = save_index_to(root, &entries);
    append_log(
        root,
        CacheLogEvent {
            timestamp: now_iso(),
            event: "cache_hit".into(),
            key: Some(hit.key.clone()),
            source_path: Some(hit.source_path.clone()),
            bytes: Some(hit.cached_bytes),
            duration_ms: None,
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
    let partial = entries_dir(root).join(format!(
        "{key}.partial-{}-{}",
        std::process::id(),
        next_partial_seq()
    ));
    let guard = PartialDirGuard::new(partial.clone());
    if partial.exists() {
        fs::remove_dir_all(&partial).map_err(|error| error.to_string())?;
    }
    fs::create_dir_all(partial.join("payload")).map_err(|error| error.to_string())?;
    Ok(guard)
}

pub fn commit_entry_in(
    root: &Path,
    partial_dir: &Path,
    mut entry: CacheEntry,
    duration_ms: u64,
) -> Result<CacheEntry, String> {
    let final_dir = entries_dir(root).join(&entry.key);
    if final_dir.exists() {
        fs::remove_dir_all(&final_dir).map_err(|error| error.to_string())?;
    }
    fs::rename(partial_dir, &final_dir).map_err(|error| error.to_string())?;
    fs::write(final_dir.join(".ready"), b"ok").map_err(|error| error.to_string())?;
    if let Ok(rel) = entry.payload_path.strip_prefix(partial_dir) {
        entry.payload_path = final_dir.join(rel);
    } else {
        entry.payload_path = final_dir.join("payload");
    }
    let mut entries = live_entries(root, load_index_from(root));
    entries.retain(|existing| existing.key != entry.key);
    entries.insert(0, entry.clone());
    save_index_to(root, &entries)?;
    append_log(
        root,
        CacheLogEvent {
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
    let _ = save_index_to(&root, &entries);
    let used_bytes = entries.iter().map(|entry| entry.cached_bytes).sum();
    let entry_count = entries.len();
    let log_path = log_file_path(&root);
    let recent_logs = read_recent_logs(&root, 40);
    Ok(FirmwareCacheOverview {
        config,
        resolved_dir: root,
        used_bytes,
        entry_count,
        entries,
        log_path,
        recent_logs,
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
    if is_entry_protected(key) {
        return Err("This cache entry is currently in use and cannot be deleted.".into());
    }
    let mut entries = live_entries(root, load_index_from(root));
    entries.retain(|item| item.key != key);
    let _ = fs::remove_dir_all(entries_dir(root).join(key));
    save_index_to(root, &entries)?;
    append_log(
        root,
        CacheLogEvent {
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
    let entries = live_entries(root, load_index_from(root));
    let mut kept = Vec::new();
    let mut cleared = 0_usize;
    for entry in entries {
        if is_entry_protected(&entry.key) || (entry.pinned && !include_pinned) {
            kept.push(entry);
        } else {
            let _ = fs::remove_dir_all(entries_dir(root).join(&entry.key));
            cleared += 1;
        }
    }
    save_index_to(root, &kept)?;
    append_log(
        root,
        CacheLogEvent {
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
