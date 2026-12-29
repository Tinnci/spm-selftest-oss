use std::collections::{BTreeSet, HashSet};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, SystemTime};

use super::*;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
const MIGRATION_SENTINEL: &str = ".maon-migrated-v1";
const INDEX_LOCK_FILE: &str = "index.lock";
const INDEX_LOCK_RETRIES: usize = 60;
const INDEX_LOCK_RETRY_MS: u64 = 25;
const INDEX_LOCK_STALE_SECS: u64 = 30;

#[derive(Debug, Clone)]
pub struct StorageConfig {
    pub root_override: Option<PathBuf>,
    pub legacy_env_vars: Vec<String>,
    pub legacy_import_dir: Option<PathBuf>,
    pub auto_import_legacy: bool,
}

impl Default for StorageConfig {
    fn default() -> Self {
        Self {
            root_override: None,
            legacy_env_vars: Vec::new(),
            legacy_import_dir: None,
            auto_import_legacy: true,
        }
    }
}

static STORAGE_CONFIG: OnceLock<RwLock<StorageConfig>> = OnceLock::new();

fn storage_config_slot() -> &'static RwLock<StorageConfig> {
    STORAGE_CONFIG.get_or_init(|| RwLock::new(StorageConfig::default()))
}

pub fn configure_storage(config: StorageConfig) {
    if let Ok(mut guard) = storage_config_slot().write() {
        *guard = config;
    }
}

pub fn storage_config() -> StorageConfig {
    storage_config_slot()
        .read()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

pub fn try_storage_config() -> Option<StorageConfig> {
    storage_config_slot()
        .try_read()
        .ok()
        .map(|guard| guard.clone())
}

pub fn platform_base() -> Option<PathBuf> {
    let non_empty = |key: &str| std::env::var_os(key).filter(|value| !value.is_empty());
    if let Some(v) = non_empty("LOCALAPPDATA") {
        Some(PathBuf::from(v))
    } else if let Some(v) = non_empty("XDG_DATA_HOME") {
        Some(PathBuf::from(v))
    } else {
        non_empty("HOME").map(|home| PathBuf::from(home).join(".local/share"))
    }
}

pub fn data_dir() -> Result<PathBuf, SelfTestError> {
    let cfg = storage_config();
    let non_empty = |key: &str| std::env::var_os(key).filter(|value| !value.is_empty());
    let mut from_env_or_override = false;
    let dir = if let Some(root) = cfg.root_override.clone() {
        from_env_or_override = true;
        root
    } else if let Some(root) = non_empty("SPM_SELFTEST_HOME") {
        from_env_or_override = true;
        PathBuf::from(root)
    } else if let Some(root) = cfg.legacy_env_vars.iter().find_map(|key| non_empty(key)) {
        from_env_or_override = true;
        PathBuf::from(root)
    } else {
        platform_base()
            .ok_or_else(|| SelfTestError::new("io_failed"))?
            .join("SPM-SelfTest")
    };
    std::fs::create_dir_all(&dir).map_err(|_| SelfTestError::new("io_failed"))?;
    if cfg.auto_import_legacy
        && !from_env_or_override
        && let Some(legacy) = cfg.legacy_import_dir.or_else(legacy_maon_dir)
    {
        ensure_imported_from(&dir, &legacy);
    }
    Ok(dir)
}

pub fn legacy_maon_dir() -> Option<PathBuf> {
    platform_base().map(|base| base.join("Tinnci").join("self-tests"))
}

pub fn dir_has_content(dir: &Path) -> bool {
    std::fs::read_dir(dir)
        .map(|entries| entries.flatten().next().is_some())
        .unwrap_or(false)
}

pub fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

struct IndexLockGuard {
    path: PathBuf,
}

impl Drop for IndexLockGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn is_stale_lock(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    let Ok(modified) = meta.modified() else {
        return false;
    };
    SystemTime::now()
        .duration_since(modified)
        .map(|age| age >= Duration::from_secs(INDEX_LOCK_STALE_SECS))
        .unwrap_or(false)
}

pub fn with_index_lock<T>(
    root: &Path,
    f: impl FnOnce() -> Result<T, SelfTestError>,
) -> Result<T, SelfTestError> {
    std::fs::create_dir_all(root).map_err(|_| SelfTestError::new("io_failed"))?;
    let lock_path = root.join(INDEX_LOCK_FILE);
    let mut acquired = None;
    for _ in 0..INDEX_LOCK_RETRIES {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path)
        {
            Ok(mut file) => {
                let _ = writeln!(file, "pid={}", std::process::id());
                acquired = Some(IndexLockGuard {
                    path: lock_path.clone(),
                });
                break;
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                if is_stale_lock(&lock_path) {
                    let _ = std::fs::remove_file(&lock_path);
                    continue;
                }
                std::thread::sleep(Duration::from_millis(INDEX_LOCK_RETRY_MS));
            }
            Err(_) => return Err(SelfTestError::new("io_failed")),
        }
    }
    let _guard = acquired.ok_or_else(|| {
        SelfTestError::with_message("io_failed", "timed out waiting for index.lock")
    })?;
    f()
}

fn richness_score(rec: &StoredSelfTestRecord) -> usize {
    let mut score = 0usize;
    if rec.hardware.is_some() || rec.hardware_hash.is_some() {
        score += 4;
    }
    if rec.launcher_layout.is_some() {
        score += 4;
    }
    if !rec.review.decisions.is_empty() {
        score += 3;
    }
    if !rec.checks.is_empty() {
        score += 2;
    }
    if rec.locked_baseline {
        score += 2;
    }
    if !rec.note.trim().is_empty() {
        score += 1;
    }
    if !rec.tags.is_empty() {
        score += 1;
    }
    score
}

fn is_candidate_preferred(
    candidate: &StoredSelfTestRecord,
    existing: &StoredSelfTestRecord,
) -> bool {
    let cand_rev = candidate.review.updated_at.trim();
    let exist_rev = existing.review.updated_at.trim();
    if cand_rev != exist_rev {
        return cand_rev > exist_rev;
    }
    let cand_score = richness_score(candidate);
    let exist_score = richness_score(existing);
    if cand_score != exist_score {
        return cand_score > exist_score;
    }
    candidate.collected_at > existing.collected_at
}

fn copy_missing_json_files(src_dir: &Path, dst_dir: &Path) {
    if !src_dir.is_dir() {
        return;
    }
    let _ = std::fs::create_dir_all(dst_dir);
    let Ok(entries) = std::fs::read_dir(src_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let target = dst_dir.join(entry.file_name());
        if !target.exists()
            && let Ok(bytes) = std::fs::read(&path)
        {
            let _ = write_atomic(&target, &bytes);
        }
    }
}

fn rebuild_index_in(root: &Path) -> Result<(), SelfTestError> {
    let records_root = root.join("records");
    let blobs_root = root.join("blobs");
    let mut items = Vec::new();
    if records_root.is_dir()
        && let Ok(entries) = std::fs::read_dir(&records_root)
    {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(bytes) = std::fs::read(&path)
                && let Ok(stored) = serde_json::from_slice::<StoredSelfTestRecord>(&bytes)
            {
                let mut rec = stored.into_record(&blobs_root);
                normalize_record(&mut rec);
                items.push(summary_of(&rec));
            }
        }
    }
    items.sort_by(|a, b| b.collected_at.cmp(&a.collected_at));
    let json = serde_json::to_vec_pretty(&items).map_err(|_| SelfTestError::new("io_failed"))?;
    write_atomic(&root.join("index.json"), &json)
}

pub fn ensure_imported_from(target: &Path, legacy: &Path) {
    let sentinel = target.join(MIGRATION_SENTINEL);
    if sentinel.exists() {
        return;
    }
    if legacy == target || !legacy.exists() || !dir_has_content(legacy) {
        return;
    }
    let _ = with_index_lock(target, || {
        if sentinel.exists() {
            return Ok(());
        }
        let target_records = target.join("records");
        let target_blobs = target.join("blobs");
        let target_reviews = target.join("reviews");
        let _ = std::fs::create_dir_all(&target_records);
        let _ = std::fs::create_dir_all(&target_blobs);

        copy_missing_json_files(&legacy.join("blobs"), &target_blobs);
        copy_missing_json_files(&legacy.join("reviews"), &target_reviews);

        let mut legacy_record_files = Vec::new();
        for dir in [legacy.join("records"), legacy.to_path_buf()] {
            if !dir.is_dir() {
                continue;
            }
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("json")
                    {
                        continue;
                    }
                    if path.file_name().and_then(|n| n.to_str()) == Some("index.json") {
                        continue;
                    }
                    legacy_record_files.push(path);
                }
            }
        }

        let mut merged_any = false;
        for src_path in legacy_record_files {
            let Ok(bytes) = std::fs::read(&src_path) else {
                continue;
            };
            let Ok(candidate) = serde_json::from_slice::<StoredSelfTestRecord>(&bytes) else {
                continue;
            };
            let Some(clean_id) = sanitize_id(&candidate.id) else {
                continue;
            };
            let dst_path = target_records.join(format!("{clean_id}.json"));
            let should_write = if dst_path.exists() {
                std::fs::read(&dst_path)
                    .ok()
                    .and_then(|b| serde_json::from_slice::<StoredSelfTestRecord>(&b).ok())
                    .map(|existing| is_candidate_preferred(&candidate, &existing))
                    .unwrap_or(true)
            } else {
                true
            };
            if should_write && write_atomic(&dst_path, &bytes).is_ok() {
                merged_any = true;
            }
        }

        if merged_any || !target.join("index.json").exists() {
            let _ = rebuild_index_in(target);
        }
        let stamp = format!("migrated_at={}\n", chrono::Utc::now().to_rfc3339());
        let _ = write_atomic(&sentinel, stamp.as_bytes());
        Ok(())
    });
}

pub fn ensure_imported(dir: &Path) {
    let Some(legacy) = legacy_maon_dir() else {
        return;
    };
    ensure_imported_from(dir, &legacy);
}

pub fn records_dir() -> Result<PathBuf, SelfTestError> {
    let dir = data_dir()?.join("records");
    std::fs::create_dir_all(&dir).map_err(|_| SelfTestError::new("io_failed"))?;
    Ok(dir)
}

pub fn blobs_dir() -> Result<PathBuf, SelfTestError> {
    let dir = data_dir()?.join("blobs");
    std::fs::create_dir_all(&dir).map_err(|_| SelfTestError::new("io_failed"))?;
    Ok(dir)
}

pub fn index_path() -> Result<PathBuf, SelfTestError> {
    Ok(data_dir()?.join("index.json"))
}

pub fn data_file_path(filename: &str) -> Result<PathBuf, String> {
    let dir = data_dir().map_err(|error| {
        error
            .message
            .unwrap_or_else(|| format!("Storage error: {}", error.code))
    })?;
    Ok(dir.join(filename))
}

fn backup_corrupt_json_file(path: &Path) -> Option<PathBuf> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let name = path.file_name()?.to_string_lossy();
    let stamp = SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let backup = path.with_file_name(format!("{name}.corrupt-{stamp}-{seq}"));
    std::fs::rename(path, &backup).ok().map(|()| backup)
}

pub fn load_json_or_backup_default<T>(path: &Path) -> (T, Option<PathBuf>)
where
    T: serde::de::DeserializeOwned + Default,
{
    const MAX_CONFIG_JSON_BYTES: u64 = 1024 * 1024;
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return (T::default(), None);
    };
    if !meta.is_file() || meta.len() > MAX_CONFIG_JSON_BYTES {
        return (T::default(), None);
    }
    let Ok(bytes) = std::fs::read(path) else {
        return (T::default(), None);
    };
    if bytes.is_empty() {
        return (T::default(), None);
    }
    match serde_json::from_slice(&bytes) {
        Ok(value) => (value, None),
        Err(_) => (T::default(), backup_corrupt_json_file(path)),
    }
}

pub fn load_json_or_default<T>(path: &Path) -> T
where
    T: serde::de::DeserializeOwned + Default,
{
    load_json_or_backup_default(path).0
}

pub fn save_json_atomic<T>(path: &Path, value: &T) -> Result<(), String>
where
    T: serde::Serialize,
{
    let json = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    write_atomic(path, &json).map_err(|error| error.message.unwrap_or(error.code))
}

pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), SelfTestError> {
    let parent = path
        .parent()
        .ok_or_else(|| SelfTestError::new("io_failed"))?;
    std::fs::create_dir_all(parent).map_err(|_| SelfTestError::new("io_failed"))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("record.json");
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".{name}.tmp-{}-{seq}", std::process::id()));
    let write_res = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return Err(SelfTestError::new("io_failed"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
        };

        let src: Vec<u16> = tmp.as_os_str().encode_wide().chain([0]).collect();
        let dst: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let ok = unsafe {
            MoveFileExW(
                src.as_ptr(),
                dst.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok == 0 {
            let _ = std::fs::remove_file(&tmp);
            return Err(SelfTestError::new("io_failed"));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    std::fs::rename(&tmp, path).map_err(|_| {
        let _ = std::fs::remove_file(&tmp);
        SelfTestError::new("io_failed")
    })
}

pub fn gc_orphan_blobs_in(records_root: &Path, blobs_root: &Path) -> usize {
    #[derive(serde::Deserialize)]
    struct BlobRefs {
        packages_hash: Option<String>,
        features_hash: Option<String>,
        hardware_hash: Option<String>,
    }

    if !blobs_root.is_dir() {
        return 0;
    }
    let mut referenced = HashSet::new();
    if records_root.is_dir() {
        let Ok(entries) = std::fs::read_dir(records_root) else {
            return 0;
        };
        for entry in entries {
            let Ok(entry) = entry else {
                return 0;
            };
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(bytes) = std::fs::read(&path) else {
                return 0;
            };
            let Ok(refs) = serde_json::from_slice::<BlobRefs>(&bytes) else {
                return 0;
            };
            if let Some(hash) = refs.packages_hash {
                referenced.insert(hash);
            }
            if let Some(hash) = refs.features_hash {
                referenced.insert(hash);
            }
            if let Some(hash) = refs.hardware_hash {
                referenced.insert(hash);
            }
        }
    }
    let Ok(blobs) = std::fs::read_dir(blobs_root) else {
        return 0;
    };
    let mut removed = 0_usize;
    for entry in blobs.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !referenced.contains(stem) && std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

pub fn gc_orphan_blobs() -> usize {
    let Ok(root) = data_dir() else {
        return 0;
    };
    with_index_lock(&root, || {
        Ok(gc_orphan_blobs_in(
            &root.join("records"),
            &root.join("blobs"),
        ))
    })
    .unwrap_or(0)
}

pub fn fnv1a_hex(items: &[String]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for item in items {
        for b in item.as_bytes() {
            hash ^= *b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        hash ^= b'\n' as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}-{}", items.len())
}

pub fn write_blob(items: &[String]) -> Result<String, SelfTestError> {
    let hash = fnv1a_hex(items);
    let path = blobs_dir()?.join(format!("{hash}.json"));
    if !path.exists() {
        let json = serde_json::to_vec(items).map_err(|_| SelfTestError::new("io_failed"))?;
        write_atomic(&path, &json)?;
    }
    Ok(hash)
}

pub fn read_blob_from_dir(blobs_dir: &Path, hash: &str) -> Option<Vec<String>> {
    let clean = sanitize_id(hash)?;
    let path = blobs_dir.join(format!("{clean}.json"));
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice::<Vec<String>>(&bytes).ok()
}

pub fn read_blob(hash: &str) -> Option<Vec<String>> {
    read_blob_from_dir(&blobs_dir().ok()?, hash)
}

pub fn write_json_blob<T: serde::Serialize>(
    prefix: &str,
    value: &T,
) -> Result<String, SelfTestError> {
    let json = serde_json::to_vec(value).map_err(|_| SelfTestError::new("io_failed"))?;
    let digest = crate::review::sha256_hex(&json);
    let hash = format!("{prefix}-{}-{}", &digest[..24], json.len());
    let path = blobs_dir()?.join(format!("{hash}.json"));
    if !path.exists() {
        write_atomic(&path, &json)?;
    }
    Ok(hash)
}

pub fn read_json_blob_from_dir<T: serde::de::DeserializeOwned>(
    blobs_dir: &Path,
    hash: &str,
) -> Option<T> {
    let clean = sanitize_id(hash)?;
    let path = blobs_dir.join(format!("{clean}.json"));
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice::<T>(&bytes).ok()
}

#[derive(Clone, Default)]
pub(crate) struct BlobHashes {
    pub packages_hash: Option<String>,
    pub features_hash: Option<String>,
    pub hardware_hash: Option<String>,
}

#[derive(serde::Deserialize)]
pub(crate) struct StoredSummaryFields {
    #[serde(default)]
    pub model_code: String,
    #[serde(default)]
    pub locked_baseline: bool,
    #[serde(default)]
    pub evaluation_mode: String,
    #[serde(default)]
    pub fields: BTreeMap<String, String>,
    #[serde(default)]
    pub cdd_props: BTreeMap<String, String>,
    #[serde(default)]
    pub preflight: Option<PreflightEvidence>,
    #[serde(default)]
    pub artifacts: Artifacts,
}

impl StoredSelfTestRecord {
    pub(crate) fn blob_hashes(&self) -> BlobHashes {
        BlobHashes {
            packages_hash: self.packages_hash.clone(),
            features_hash: self.features_hash.clone(),
            hardware_hash: self.hardware_hash.clone(),
        }
    }

    pub fn into_record(self, blobs_dir: &Path) -> SelfTestRecord {
        self.into_record_with_options(blobs_dir, true)
    }

    pub fn into_record_with_options(
        self,
        blobs_dir: &Path,
        hydrate_hardware: bool,
    ) -> SelfTestRecord {
        self.into_record_with_blob_loader(blobs_dir, hydrate_hardware, |dir, hash| {
            read_blob_from_dir(dir, hash)
        })
    }

    pub(crate) fn into_record_with_blob_loader<F>(
        self,
        blobs_dir: &Path,
        hydrate_hardware: bool,
        mut load_blob: F,
    ) -> SelfTestRecord
    where
        F: FnMut(&Path, &str) -> Option<Vec<String>>,
    {
        let packages = match &self.packages_hash {
            Some(hash) => load_blob(blobs_dir, hash).unwrap_or(self.packages),
            None => self.packages,
        };
        let features = match &self.features_hash {
            Some(hash) => load_blob(blobs_dir, hash).unwrap_or(self.features),
            None => self.features,
        };
        let hardware = if hydrate_hardware {
            match &self.hardware_hash {
                Some(hash) => read_json_blob_from_dir(blobs_dir, hash).or(self.hardware),
                None => self.hardware,
            }
        } else {
            None
        };
        SelfTestRecord {
            id: self.id,
            collected_at: self.collected_at,
            name: self.name,
            serial: self.serial,
            adb_path: self.adb_path,
            adb_version: self.adb_version,
            note: self.note,
            test_type: self.test_type,
            tags: self.tags,
            model_code: self.model_code,
            ota_version: self.ota_version,
            verdict: self.verdict,
            baseline_id: self.baseline_id,
            locked_baseline: self.locked_baseline,
            evaluation_mode: self.evaluation_mode,
            mada_lock_scope: self.mada_lock_scope,
            build_date_utc: self.build_date_utc,
            patch_reference: self.patch_reference,
            patch_valid_days: self.patch_valid_days,
            rules_version: self.rules_version,
            checks: self.checks,
            fields: self.fields,
            cdd_props: self.cdd_props,
            drm_facts: self.drm_facts,
            drm_sections: self.drm_sections,
            packages,
            features,
            launcher_layout: self.launcher_layout,
            preflight: self.preflight,
            hardware,
            review: self.review,
            artifacts: self.artifacts,
        }
    }
}

pub fn sanitize_id(raw: &str) -> Option<String> {
    let clean = raw.trim();
    if clean.is_empty()
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(clean.to_owned())
}

pub fn normalize_test_type(raw: &str) -> String {
    match raw.trim().to_ascii_uppercase().as_str() {
        "IR" | "MR" | "SMR" | "LR" => raw.trim().to_ascii_uppercase(),
        _ => String::new(),
    }
}

pub fn sanitize_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_underscore = false;
    for ch in raw.trim().chars() {
        let invalid =
            ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*');
        let ch = if invalid { '_' } else { ch };
        if ch == '_' {
            if last_underscore {
                continue;
            }
            last_underscore = true;
        } else {
            last_underscore = false;
        }
        out.push(ch);
        if out.chars().count() >= 120 {
            break;
        }
    }
    let trimmed = out.trim().trim_matches('.').trim();
    let clean = if trimmed.is_empty() {
        "record".to_owned()
    } else {
        trimmed.to_owned()
    };
    let upper = clean.to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.len() == 4
            && upper.as_bytes()[3].is_ascii_digit()
            && upper.as_bytes()[3] != b'0');
    if reserved { format!("_{clean}") } else { clean }
}

pub fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for tag in tags {
        let clean = tag.trim();
        if clean.is_empty() {
            continue;
        }
        let key = clean.to_ascii_lowercase();
        if seen.insert(key) {
            out.push(clean.to_owned());
        }
    }
    out
}

pub fn collected_date(rec: &SelfTestRecord) -> String {
    rec.collected_at.get(0..10).unwrap_or("").replace('-', "")
}

fn strip_leading_model_prefix<'a>(build: &'a str, model: &str) -> &'a str {
    let model_tokens: Vec<&str> = model
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect();
    if model_tokens.is_empty() {
        return build;
    }
    let mut rest = build.trim();
    for (idx, token) in model_tokens.iter().enumerate() {
        let matched_len = rest
            .get(..token.len())
            .filter(|prefix| prefix.eq_ignore_ascii_case(token))
            .map(str::len);
        let Some(len) = matched_len else {
            return build;
        };
        rest = &rest[len..];
        let sep_len = rest
            .chars()
            .take_while(|c| matches!(c, ' ' | '_' | '-'))
            .map(char::len_utf8)
            .sum::<usize>();
        if sep_len == 0 && idx + 1 < model_tokens.len() {
            return build;
        }
        if idx + 1 == model_tokens.len() && sep_len == 0 {
            return build;
        }
        rest = &rest[sep_len..];
    }
    let trimmed = rest.trim();
    if trimmed.len() >= 2 { trimmed } else { build }
}

pub fn default_name(rec: &SelfTestRecord) -> String {
    let preflight_fallback = rec.preflight.as_ref().and_then(|pf| {
        let parts: Vec<&str> = pf
            .source_path
            .split(['\\', '/'])
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .collect();
        match parts.len() {
            0 => None,
            1 => Some(parts[0].to_owned()),
            n => Some(format!("{}_{}", parts[n - 2], parts[n - 1])),
        }
    });
    let model = rec
        .fields
        .get("model")
        .map(String::as_str)
        .filter(|v| !v.trim().is_empty() && *v != "(not set)")
        .or(preflight_fallback.as_deref())
        .unwrap_or("device");
    let build = rec
        .fields
        .get("build")
        .map(String::as_str)
        .filter(|v| !v.trim().is_empty() && *v != "(not set)")
        .unwrap_or("build");
    let short_build = strip_leading_model_prefix(build, model);
    let test_type = if rec.test_type.is_empty() {
        "NA"
    } else {
        rec.test_type.as_str()
    };
    sanitize_name(&format!(
        "{}_{}_{}_{}",
        model,
        test_type,
        short_build,
        collected_date(rec)
    ))
}

pub fn unique_name(index: &[SelfTestSummary], wanted: &str, id: &str) -> String {
    let base = sanitize_name(wanted);
    let used: BTreeSet<String> = index
        .iter()
        .filter(|item| item.id != id)
        .map(|item| item.name.to_ascii_lowercase())
        .collect();
    if !used.contains(&base.to_ascii_lowercase()) {
        return base;
    }
    for n in 2..10_000 {
        let candidate = format!("{base}-{n}");
        if !used.contains(&candidate.to_ascii_lowercase()) {
            return candidate;
        }
    }
    format!("{base}-{}", std::process::id())
}

pub fn normalize_record(record: &mut SelfTestRecord) {
    record.test_type = normalize_test_type(&record.test_type);
    record.tags = normalize_tags(&record.tags);
    if record.patch_reference.trim().is_empty() {
        record.patch_reference = record
            .collected_at
            .get(0..10)
            .map(str::to_owned)
            .unwrap_or_else(default_patch_reference);
    }
    if record.patch_valid_days == 0 {
        record.patch_valid_days = default_patch_valid_days();
    }
    if record.name.trim().is_empty() {
        record.name = default_name(record);
    }
}

pub fn normalize_summary(item: &mut SelfTestSummary) {
    item.test_type = normalize_test_type(&item.test_type);
    item.tags = normalize_tags(&item.tags);
    if item.patch_reference.trim().is_empty() {
        item.patch_reference = item
            .collected_at
            .get(0..10)
            .map(str::to_owned)
            .unwrap_or_else(default_patch_reference);
    }
    if item.patch_valid_days == 0 {
        item.patch_valid_days = default_patch_valid_days();
    }
    if item.name.trim().is_empty() {
        let date = item.collected_at.get(0..10).unwrap_or("").replace('-', "");
        let test_type = if item.test_type.is_empty() {
            "NA"
        } else {
            &item.test_type
        };
        item.name = sanitize_name(&format!(
            "{}_{}_{}_{}",
            item.model, test_type, item.build, date
        ));
    }
    if item.check_status.is_empty() {
        item.check_status = "unknown".to_owned();
    }
    if item.review_status.is_empty() {
        item.review_status = "pending".to_owned();
    }
}

pub fn upgrade_summaries(items: &mut [SelfTestSummary]) -> bool {
    let snapshot = items.to_vec();
    let mut dirty = false;
    for item in items.iter_mut() {
        if item.check_status != "unknown" && !item.check_status.is_empty() {
            continue;
        }
        let Ok(mut record) = load_record_raw(&item.id) else {
            continue;
        };
        if is_record_frozen(&record) && record.checks.is_empty() {
            continue;
        }
        let persisted_version = record.rules_version;
        if record.checks.is_empty() {
            recompute_checks(&mut record, &snapshot);
        }
        *item = summary_of(&record);
        item.rules_version = persisted_version;
        dirty = true;
    }
    dirty
}

pub(crate) fn read_index_unlocked(root: &Path) -> Result<Vec<SelfTestSummary>, SelfTestError> {
    let idx = root.join("index.json");
    if idx.exists() {
        let bytes = std::fs::read(&idx).map_err(|_| SelfTestError::new("io_failed"))?;
        let mut items = serde_json::from_slice::<Vec<SelfTestSummary>>(&bytes)
            .map_err(|_| SelfTestError::new("io_failed"))?;
        for item in &mut items {
            normalize_summary(item);
        }
        let dirty = upgrade_summaries(&mut items);
        items.sort_by(|a, b| b.collected_at.cmp(&a.collected_at));
        if dirty {
            let json = serde_json::to_vec(&items).map_err(|_| SelfTestError::new("io_failed"))?;
            write_atomic(&idx, &json)?;
        }
        return Ok(items);
    }

    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if path.file_name().and_then(|s| s.to_str()) == Some("index.json") {
                continue;
            }
            if let Ok(bytes) = std::fs::read(&path)
                && let Ok(rec) = serde_json::from_slice::<SelfTestRecord>(&bytes)
            {
                let _ = save_record_unlocked(&rec);
                let _ = std::fs::remove_file(&path);
            }
        }
    }

    let records_root = root.join("records");
    let blobs_root = root.join("blobs");
    let mut items = Vec::new();
    if records_root.is_dir()
        && let Ok(entries) = std::fs::read_dir(&records_root)
    {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(bytes) = std::fs::read(&path)
                && let Ok(stored) = serde_json::from_slice::<StoredSelfTestRecord>(&bytes)
            {
                let mut rec = stored.into_record(&blobs_root);
                normalize_record(&mut rec);
                items.push(summary_of(&rec));
            }
        }
    }
    for item in &mut items {
        normalize_summary(item);
    }
    upgrade_summaries(&mut items);
    items.sort_by(|a, b| b.collected_at.cmp(&a.collected_at));
    let json = serde_json::to_vec(&items).map_err(|_| SelfTestError::new("io_failed"))?;
    write_atomic(&idx, &json)?;
    Ok(items)
}

pub fn read_index() -> Result<Vec<SelfTestSummary>, SelfTestError> {
    let root = data_dir()?;
    let idx = root.join("index.json");
    if idx.exists() {
        let bytes = std::fs::read(&idx).map_err(|_| SelfTestError::new("io_failed"))?;
        let mut items = serde_json::from_slice::<Vec<SelfTestSummary>>(&bytes)
            .map_err(|_| SelfTestError::new("io_failed"))?;
        for item in &mut items {
            normalize_summary(item);
        }
        let dirty = upgrade_summaries(&mut items);
        items.sort_by(|a, b| b.collected_at.cmp(&a.collected_at));
        if dirty {
            write_index(&items)?;
        }
        return Ok(items);
    }
    with_index_lock(&root, || read_index_unlocked(&root))
}

pub fn mutate_index<F>(mutate: F) -> Result<Vec<SelfTestSummary>, SelfTestError>
where
    F: FnOnce(&mut Vec<SelfTestSummary>),
{
    #[cfg(feature = "perf-tracing")]
    let _span = tracing::info_span!("storage.mutate_index").entered();
    let root = data_dir()?;
    with_index_lock(&root, || {
        let mut items = read_index_unlocked(&root)?;
        mutate(&mut items);
        items.sort_by(|a, b| b.collected_at.cmp(&a.collected_at));
        write_index_unlocked(&root, &items)?;
        Ok(items)
    })
}

pub(crate) fn write_index_unlocked(
    root: &Path,
    items: &[SelfTestSummary],
) -> Result<(), SelfTestError> {
    let json = serde_json::to_vec(items).map_err(|_| SelfTestError::new("io_failed"))?;
    write_atomic(&root.join("index.json"), &json)
}

pub fn write_index(items: &[SelfTestSummary]) -> Result<(), SelfTestError> {
    let root = data_dir()?;
    let idx = root.join("index.json");
    let json = serde_json::to_vec(items).map_err(|_| SelfTestError::new("io_failed"))?;
    with_index_lock(&root, || write_atomic(&idx, &json))
}

pub(crate) fn save_record_unlocked(rec: &SelfTestRecord) -> Result<(), SelfTestError> {
    save_record_unlocked_with_hashes(rec, None)
}

pub(crate) fn save_record_unlocked_with_hashes(
    rec: &SelfTestRecord,
    preserved: Option<&BlobHashes>,
) -> Result<(), SelfTestError> {
    let packages_hash = match preserved.and_then(|h| h.packages_hash.as_ref()) {
        Some(hash) => Some(hash.clone()),
        None => Some(write_blob(&rec.packages)?),
    };
    let features_hash = match preserved.and_then(|h| h.features_hash.as_ref()) {
        Some(hash) => Some(hash.clone()),
        None => Some(write_blob(&rec.features)?),
    };
    let hardware_hash = match preserved.and_then(|h| h.hardware_hash.as_ref()) {
        Some(hash) => Some(hash.clone()),
        None => match &rec.hardware {
            Some(hw) => Some(write_json_blob("hw", hw)?),
            None => None,
        },
    };
    let stored = StoredSelfTestRecord {
        id: rec.id.clone(),
        collected_at: rec.collected_at.clone(),
        name: rec.name.clone(),
        serial: rec.serial.clone(),
        adb_path: rec.adb_path.clone(),
        adb_version: rec.adb_version.clone(),
        note: rec.note.clone(),
        test_type: rec.test_type.clone(),
        tags: rec.tags.clone(),
        model_code: rec.model_code.clone(),
        ota_version: rec.ota_version.clone(),
        verdict: rec.verdict.clone(),
        baseline_id: rec.baseline_id.clone(),
        locked_baseline: rec.locked_baseline,
        evaluation_mode: rec.evaluation_mode.clone(),
        mada_lock_scope: rec.mada_lock_scope.clone(),
        build_date_utc: rec.build_date_utc,
        patch_reference: rec.patch_reference.clone(),
        patch_valid_days: rec.patch_valid_days,
        rules_version: rec.rules_version,
        checks: rec.checks.clone(),
        fields: rec.fields.clone(),
        cdd_props: rec.cdd_props.clone(),
        drm_facts: rec.drm_facts.clone(),
        drm_sections: rec.drm_sections.clone(),
        packages_hash,
        features_hash,
        packages: Vec::new(),
        features: Vec::new(),
        launcher_layout: rec.launcher_layout.clone(),
        preflight: rec.preflight.clone(),
        hardware_hash,
        hardware: None,
        review: rec.review.clone(),
        artifacts: rec.artifacts.clone(),
    };
    let path = records_dir()?.join(format!("{}.json", rec.id));
    let json = serde_json::to_vec(&stored).map_err(|_| SelfTestError::new("io_failed"))?;
    write_atomic(&path, &json)
}

pub fn save_record_internal(rec: &SelfTestRecord) -> Result<(), SelfTestError> {
    let root = data_dir()?;
    with_index_lock(&root, || save_record_unlocked(rec))
}

pub const MADA_SCOPES_FILE: &str = "mada-scopes.json";

fn normalize_mada_model(raw: &str) -> Option<String> {
    let normalized = raw
        .trim()
        .to_ascii_lowercase()
        .split([' ', '_'])
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    (!normalized.is_empty() && normalized != "(not set)").then_some(normalized)
}

fn normalize_mada_token(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    (!trimmed.is_empty() && trimmed != "(not set)").then(|| trimmed.to_ascii_lowercase())
}

fn mada_scope_keys_from_parts(
    model: Option<&str>,
    device: Option<&str>,
    model_code: &str,
) -> Vec<String> {
    let mut keys = Vec::new();
    let model = model.and_then(normalize_mada_model);
    let device = device.and_then(normalize_mada_token);
    if let (Some(m), Some(d)) = (model, device) {
        keys.push(format!("hw:{m}|{d}"));
    }
    if let Some(code) = normalize_mada_token(model_code) {
        keys.push(format!("code:{code}"));
    }
    keys
}

fn mada_scope_keys(rec: &SelfTestRecord) -> Vec<String> {
    let model = rec.fields.get("model").map(String::as_str);
    let device = rec
        .fields
        .get("device")
        .map(String::as_str)
        .filter(|v| normalize_mada_token(v).is_some())
        .or_else(|| rec.cdd_props.get("ro.product.device").map(String::as_str));
    mada_scope_keys_from_parts(model, device, &rec.model_code)
}

pub fn primary_mada_scope_key(rec: &SelfTestRecord) -> Option<String> {
    mada_scope_keys(rec).into_iter().next()
}

pub fn summary_primary_mada_scope_key(summary: &SelfTestSummary) -> Option<String> {
    mada_scope_keys_from_parts(
        Some(&summary.model),
        Some(&summary.device),
        &summary.model_code,
    )
    .into_iter()
    .next()
}

pub fn read_mada_scopes_map(path: &Path) -> Result<BTreeMap<String, String>, SelfTestError> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<BTreeMap<String, String>>(&bytes).map_err(|err| {
            SelfTestError::with_message("io_failed", format!("invalid {MADA_SCOPES_FILE}: {err}"))
        }),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(err) => Err(SelfTestError::with_message(
            "io_failed",
            format!("failed reading {MADA_SCOPES_FILE}: {err}"),
        )),
    }
}

pub fn lookup_model_mada_scope(rec: &SelfTestRecord) -> String {
    let Ok(root) = data_dir() else {
        return String::new();
    };
    let Ok(map) = read_mada_scopes_map(&root.join(MADA_SCOPES_FILE)) else {
        return String::new();
    };
    for key in mada_scope_keys(rec) {
        if let Some(value) = map.get(&key) {
            let normalized = normalize_mada_lock_scope(value);
            if !normalized.is_empty() {
                return normalized;
            }
        }
    }
    String::new()
}

pub(crate) fn save_model_mada_scope_unlocked(
    path: &Path,
    key: &str,
    scope: &str,
) -> Result<Option<Vec<u8>>, SelfTestError> {
    let prev_bytes = match std::fs::read(path) {
        Ok(bytes) => Some(bytes),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => {
            return Err(SelfTestError::with_message(
                "io_failed",
                format!("failed reading {MADA_SCOPES_FILE}: {err}"),
            ));
        }
    };
    let mut map = match &prev_bytes {
        Some(bytes) => {
            serde_json::from_slice::<BTreeMap<String, String>>(bytes).map_err(|err| {
                SelfTestError::with_message(
                    "io_failed",
                    format!("invalid {MADA_SCOPES_FILE}: {err}"),
                )
            })?
        }
        None => BTreeMap::new(),
    };
    let normalized = normalize_mada_lock_scope(scope);
    if normalized.is_empty() {
        map.remove(key);
    } else {
        map.insert(key.to_owned(), normalized);
    }
    let json = serde_json::to_vec_pretty(&map).map_err(|_| SelfTestError::new("io_failed"))?;
    write_atomic(path, &json)?;
    Ok(prev_bytes)
}

pub fn save_model_mada_scope(rec: &SelfTestRecord, scope: &str) -> Result<(), SelfTestError> {
    let Some(key) = primary_mada_scope_key(rec) else {
        return Ok(());
    };
    let root = data_dir()?;
    let path = root.join(MADA_SCOPES_FILE);
    with_index_lock(&root, || {
        save_model_mada_scope_unlocked(&path, &key, scope).map(|_| ())
    })
}

#[cfg(test)]
pub(crate) struct TestStorageGuard {
    _lock: std::sync::MutexGuard<'static, ()>,
    previous: StorageConfig,
    dir: PathBuf,
}

#[cfg(test)]
impl Drop for TestStorageGuard {
    fn drop(&mut self) {
        configure_storage(self.previous.clone());
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(test)]
pub(crate) fn test_storage(label: &str) -> TestStorageGuard {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let previous = storage_config();
    let dir = std::env::temp_dir().join(format!(
        "spm_selftest_store_{label}_{}_{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    configure_storage(StorageConfig {
        root_override: Some(dir.clone()),
        auto_import_legacy: false,
        ..Default::default()
    });
    TestStorageGuard {
        _lock: lock,
        previous,
        dir,
    }
}

#[cfg(test)]
mod migration_tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::sync::{Arc, Barrier};

    fn make_stored(
        id: &str,
        collected_at: &str,
        note: &str,
        reviewed_at: &str,
        with_hardware: bool,
    ) -> StoredSelfTestRecord {
        let review = crate::review::ReviewLedger {
            updated_at: reviewed_at.to_owned(),
            ..Default::default()
        };
        StoredSelfTestRecord {
            id: id.to_owned(),
            collected_at: collected_at.to_owned(),
            name: format!("name-{id}"),
            serial: "SER1".to_owned(),
            adb_path: "adb".to_owned(),
            adb_version: "1.0.41".to_owned(),
            note: note.to_owned(),
            test_type: "IR".to_owned(),
            tags: Vec::new(),
            model_code: "M1".to_owned(),
            ota_version: "OTA1".to_owned(),
            verdict: "pending".to_owned(),
            baseline_id: String::new(),
            locked_baseline: false,
            evaluation_mode: String::new(),
            mada_lock_scope: String::new(),
            build_date_utc: None,
            patch_reference: "2026-11-01".to_owned(),
            patch_valid_days: 90,
            rules_version: 0,
            checks: Vec::new(),
            fields: BTreeMap::from([
                ("model".to_owned(), "Demo".to_owned()),
                ("build".to_owned(), "B1".to_owned()),
            ]),
            cdd_props: BTreeMap::new(),
            drm_facts: Vec::new(),
            drm_sections: Vec::new(),
            packages_hash: None,
            features_hash: None,
            packages: vec!["com.demo".to_owned()],
            features: vec!["android.hardware.wifi".to_owned()],
            launcher_layout: None,
            preflight: None,
            hardware_hash: None,
            hardware: if with_hardware {
                Some(HardwareSnapshot::default())
            } else {
                None
            },
            review,
            artifacts: crate::review::Artifacts::default(),
        }
    }

    fn temp_pair(label: &str) -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "spm-mig-{label}-{}-{}",
            std::process::id(),
            TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&root);
        let legacy = root.join("legacy");
        let target = root.join("target");
        std::fs::create_dir_all(legacy.join("records")).unwrap();
        std::fs::create_dir_all(legacy.join("blobs")).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        (root, legacy, target)
    }

    #[test]
    fn migrates_into_empty_target_and_writes_sentinel_leaving_legacy_intact() {
        let (root, legacy, target) = temp_pair("empty");
        let mut rec = make_stored("rec-1", "2026-11-01T10:00:00Z", "legacy note", "", false);
        rec.packages_hash = Some("pkg-blob-1".to_owned());
        std::fs::write(
            legacy.join("blobs").join("pkg-blob-1.json"),
            br#"["com.a","com.b"]"#,
        )
        .unwrap();
        std::fs::write(
            legacy.join("records").join("rec-1.json"),
            serde_json::to_vec(&rec).unwrap(),
        )
        .unwrap();

        ensure_imported_from(&target, &legacy);

        assert!(target.join(MIGRATION_SENTINEL).is_file());
        assert!(target.join("records").join("rec-1.json").is_file());
        assert!(target.join("blobs").join("pkg-blob-1.json").is_file());
        assert!(target.join("index.json").is_file());
        assert!(legacy.join("records").join("rec-1.json").is_file());

        let index: Vec<SelfTestSummary> =
            serde_json::from_slice(&std::fs::read(target.join("index.json")).unwrap()).unwrap();
        assert_eq!(index.len(), 1);
        assert_eq!(index[0].id, "rec-1");
        assert_eq!(index[0].package_count, 2);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn split_brain_merge_and_id_collision_keep_newer_richer_record() {
        let (root, legacy, target) = temp_pair("split");
        std::fs::create_dir_all(target.join("records")).unwrap();
        std::fs::create_dir_all(target.join("blobs")).unwrap();

        let legacy_only = make_stored(
            "rec-legacy",
            "2026-11-01T10:00:00Z",
            "only legacy",
            "",
            false,
        );
        let target_only = make_stored(
            "rec-target",
            "2026-11-05T10:00:00Z",
            "only target",
            "",
            false,
        );

        let shared_target_richer = make_stored(
            "rec-keep-target",
            "2026-11-03T10:00:00Z",
            "target richer",
            "2026-11-04T10:00:00Z",
            true,
        );
        let shared_legacy_older = make_stored(
            "rec-keep-target",
            "2026-11-03T10:00:00Z",
            "legacy older",
            "",
            false,
        );

        let shared_target_stale = make_stored(
            "rec-take-legacy",
            "2026-11-02T10:00:00Z",
            "target stale",
            "",
            false,
        );
        let shared_legacy_reviewed = make_stored(
            "rec-take-legacy",
            "2026-11-02T10:00:00Z",
            "legacy reviewed",
            "2026-11-06T10:00:00Z",
            false,
        );

        for (dir, rec) in [
            (&legacy, &legacy_only),
            (&legacy, &shared_legacy_older),
            (&legacy, &shared_legacy_reviewed),
            (&target, &target_only),
            (&target, &shared_target_richer),
            (&target, &shared_target_stale),
        ] {
            std::fs::write(
                dir.join("records").join(format!("{}.json", rec.id)),
                serde_json::to_vec(rec).unwrap(),
            )
            .unwrap();
        }

        ensure_imported_from(&target, &legacy);

        let keep_target: StoredSelfTestRecord = serde_json::from_slice(
            &std::fs::read(target.join("records").join("rec-keep-target.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(keep_target.note, "target richer");

        let take_legacy: StoredSelfTestRecord = serde_json::from_slice(
            &std::fs::read(target.join("records").join("rec-take-legacy.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(take_legacy.note, "legacy reviewed");

        let index: Vec<SelfTestSummary> =
            serde_json::from_slice(&std::fs::read(target.join("index.json")).unwrap()).unwrap();
        assert_eq!(index.len(), 4);

        let added_later = make_stored(
            "rec-after-sentinel",
            "2026-11-09T10:00:00Z",
            "late",
            "",
            false,
        );
        std::fs::write(
            legacy.join("records").join("rec-after-sentinel.json"),
            serde_json::to_vec(&added_later).unwrap(),
        )
        .unwrap();
        ensure_imported_from(&target, &legacy);
        assert!(
            !target
                .join("records")
                .join("rec-after-sentinel.json")
                .exists()
        );

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn index_lock_serializes_concurrent_writers() {
        let (root, _, target) = temp_pair("lock");
        let barrier = Arc::new(Barrier::new(2));
        let counter_path = target.join("counter.txt");
        std::fs::write(&counter_path, "0").unwrap();

        let mut handles = Vec::new();
        for _ in 0..2 {
            let dir = target.clone();
            let b = barrier.clone();
            let cp = counter_path.clone();
            handles.push(std::thread::spawn(move || {
                b.wait();
                for _ in 0..5 {
                    with_index_lock(&dir, || {
                        let current: usize = std::fs::read_to_string(&cp)
                            .unwrap()
                            .trim()
                            .parse()
                            .unwrap();
                        std::thread::sleep(Duration::from_millis(5));
                        std::fs::write(&cp, format!("{}", current + 1)).unwrap();
                        Ok(())
                    })
                    .unwrap();
                }
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }
        assert_eq!(std::fs::read_to_string(&counter_path).unwrap().trim(), "10");
        assert!(!target.join(INDEX_LOCK_FILE).exists());

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn strip_leading_model_prefix_deduplicates_build_ids() {
        assert_eq!(
            strip_leading_model_prefix("DEMO_ABC101_SW_V_V04_HW_V1.0_20250912", "DEMO ABC101"),
            "SW_V_V04_HW_V1.0_20250912"
        );
        assert_eq!(
            strip_leading_model_prefix("AP3A.240905.015.A2", "Pixel 9"),
            "AP3A.240905.015.A2"
        );
    }
}
