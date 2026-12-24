#[cfg(any(windows, test))]
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(any(windows, test))]
use std::sync::{
    OnceLock,
    atomic::{AtomicBool, Ordering},
};

use serde::{Deserialize, Serialize};
#[cfg(any(windows, test))]
use sha2::{Digest, Sha256};
use tauri::{AppHandle, ipc::Channel};
#[cfg(any(windows, test))]
use tokio::sync::Notify;

include!(concat!(env!("OUT_DIR"), "/embedded_python.rs"));

#[cfg(any(windows, test))]
struct DownloadCancelState {
    cancelled: AtomicBool,
    notify: Notify,
}

#[cfg(any(windows, test))]
impl DownloadCancelState {
    fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            notify: Notify::new(),
        }
    }

    fn reset(&self) {
        self.cancelled.store(false, Ordering::SeqCst);
    }

    fn request(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    async fn wait_cancelled(&self) {
        loop {
            let notified = self.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

#[cfg(any(windows, test))]
fn download_cancel_state() -> &'static DownloadCancelState {
    static STATE: OnceLock<DownloadCancelState> = OnceLock::new();
    STATE.get_or_init(DownloadCancelState::new)
}

#[cfg(windows)]
const DOWNLOAD_CANCELLED: &str = "DOWNLOAD_CANCELLED";

#[tauri::command]
pub fn cancel_firmware_download() -> bool {
    #[cfg(windows)]
    {
        download_cancel_state().request();
        true
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloaderConfig {
    #[serde(default)]
    pub python_path: Option<String>,
    #[serde(default)]
    pub approved_roots: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloaderConfigOverview {
    pub python_path: Option<String>,
    pub resolved_python: Option<String>,
    pub python_valid: bool,
    pub embedded_python: bool,
    pub approved_roots: Vec<String>,
    pub configured: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FirmwarePathRoute {
    pub action: String,
    pub normalized_path: String,
    pub reason: Option<String>,
    pub matched_root: Option<String>,
    pub suggested_root: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DownloadProgress {
    bytes: u64,
    total: u64,
    #[serde(default)]
    phase: Option<String>,
    #[serde(default, rename = "bytesPerSec")]
    bytes_per_sec: Option<u64>,
    #[serde(default, rename = "etaSeconds")]
    eta_seconds: Option<u64>,
}

#[derive(Serialize, Deserialize)]
pub struct DownloadedFirmware {
    path: PathBuf,
    bytes: u64,
    sha256: String,
    #[serde(default)]
    cached: bool,
    #[serde(default)]
    mtime_high: u32,
    #[serde(default)]
    mtime_low: u32,
}

fn downloader_config_file_path() -> Result<PathBuf, String> {
    spm_selftest::self_test::storage::data_file_path("downloader-config.json")
}

pub fn load_downloader_config_from(path: &Path) -> DownloaderConfig {
    spm_selftest::self_test::storage::load_json_or_default(path)
}

pub fn save_downloader_config_to(path: &Path, config: &DownloaderConfig) -> Result<(), String> {
    spm_selftest::self_test::storage::save_json_atomic(path, config)
}

pub fn load_downloader_config() -> DownloaderConfig {
    downloader_config_file_path()
        .map(|path| load_downloader_config_from(&path))
        .unwrap_or_default()
}

fn effective_python_raw(config: &DownloaderConfig) -> Option<String> {
    config
        .python_path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            option_env!("SPM_FIRMWARE_PYTHON")
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        })
}

fn effective_approved_root_strings(config: &DownloaderConfig) -> Vec<String> {
    let configured: Vec<String> = config
        .approved_roots
        .iter()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .collect();
    if !configured.is_empty() {
        return configured;
    }
    option_env!("SPM_FIRMWARE_DOWNLOAD_FOLDERS")
        .unwrap_or_default()
        .split(';')
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .collect()
}

fn effective_approved_roots(config: &DownloaderConfig) -> Vec<PathBuf> {
    effective_approved_root_strings(config)
        .into_iter()
        .filter_map(|value| super::directory(Some(&value)).ok().flatten())
        .collect()
}

fn validate_python_path(raw: Option<&str>) -> Option<PathBuf> {
    let path = super::directory(raw).ok()??;
    (!super::remote(&path)
        && path
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("python.exe"))
        && path.is_file())
    .then_some(path)
}

#[cfg(any(windows, test))]
fn extract_embedded_python_in(
    base_dir: &Path,
    zip_bytes: &[u8],
    version: &str,
) -> Result<PathBuf, String> {
    let digest = Sha256::digest(zip_bytes);
    let short_hash: String = digest
        .iter()
        .take(6)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let runtime_dir = base_dir.join(format!("python-{version}-{short_hash}"));
    let exe = runtime_dir.join("python.exe");
    if runtime_dir.join(".ready").is_file() && exe.is_file() {
        return Ok(exe);
    }

    fs::create_dir_all(base_dir).map_err(|error| error.to_string())?;
    let partial = base_dir.join(format!(
        "python-{version}-{short_hash}.partial-{}",
        std::process::id()
    ));
    if partial.exists() {
        let _ = fs::remove_dir_all(&partial);
    }
    fs::create_dir_all(&partial).map_err(|error| error.to_string())?;

    let result: Result<(), String> = (|| {
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes))
            .map_err(|error| format!("Invalid embedded Python archive: {error}"))?;
        for idx in 0..archive.len() {
            let mut file = archive
                .by_index(idx)
                .map_err(|error| format!("Failed reading embedded Python entry: {error}"))?;
            let Some(rel) = file.enclosed_name().map(|p| p.to_path_buf()) else {
                return Err("Embedded Python archive contains an unsafe path.".into());
            };
            let dest = partial.join(rel);
            if file.is_dir() {
                fs::create_dir_all(&dest).map_err(|error| error.to_string())?;
            } else {
                if let Some(parent) = dest.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                let mut out = fs::File::create(&dest).map_err(|error| error.to_string())?;
                std::io::copy(&mut file, &mut out).map_err(|error| error.to_string())?;
            }
        }
        if !partial.join("python.exe").is_file() {
            return Err("Embedded Python archive is missing python.exe.".into());
        }
        Ok(())
    })();

    if let Err(err) = result {
        let _ = fs::remove_dir_all(&partial);
        return Err(err);
    }

    if runtime_dir.exists() {
        if runtime_dir.join(".ready").is_file() && exe.is_file() {
            let _ = fs::remove_dir_all(&partial);
            return Ok(exe);
        }
        let _ = fs::remove_dir_all(&runtime_dir);
    }
    if let Err(err) = fs::rename(&partial, &runtime_dir) {
        let _ = fs::remove_dir_all(&partial);
        if runtime_dir.join(".ready").is_file() && exe.is_file() {
            return Ok(exe);
        }
        return Err(err.to_string());
    }
    fs::write(runtime_dir.join(".ready"), b"ok").map_err(|error| error.to_string())?;
    Ok(exe)
}

#[cfg(windows)]
fn ensure_embedded_python() -> Result<Option<PathBuf>, String> {
    let Some(zip_bytes) = EMBEDDED_PYTHON_ZIP else {
        return Ok(None);
    };
    let dir = spm_selftest::self_test::data_dir().map_err(|error| {
        error
            .message
            .unwrap_or_else(|| format!("Storage error: {}", error.code))
    })?;
    extract_embedded_python_in(
        &dir.join("python-runtime"),
        zip_bytes,
        EMBEDDED_PYTHON_VERSION,
    )
    .map(Some)
}

#[cfg(windows)]
fn has_python_runtime(config: &DownloaderConfig) -> bool {
    let override_py = config
        .python_path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(raw) = override_py {
        return validate_python_path(Some(raw)).is_some();
    }
    EMBEDDED_PYTHON_ZIP.is_some()
        || validate_python_path(option_env!("SPM_FIRMWARE_PYTHON")).is_some()
}

#[cfg(windows)]
fn resolve_interpreter_for_download() -> Result<PathBuf, String> {
    let config = load_downloader_config();
    let override_py = config
        .python_path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(raw) = override_py {
        return validate_python_path(Some(raw))
            .ok_or_else(|| "The configured Windows Python runtime is unavailable.".into());
    }
    if let Some(embedded) = ensure_embedded_python()? {
        return Ok(embedded);
    }
    validate_python_path(option_env!("SPM_FIRMWARE_PYTHON"))
        .ok_or_else(|| "The configured Windows Python runtime is unavailable.".into())
}

pub fn configured() -> bool {
    #[cfg(windows)]
    {
        let config = load_downloader_config();
        !effective_approved_roots(&config).is_empty() && has_python_runtime(&config)
    }
    #[cfg(not(windows))]
    false
}

#[cfg(windows)]
fn classify_path_with(
    raw_path: &str,
    python_valid: bool,
    approved_roots: &[PathBuf],
) -> Result<FirmwarePathRoute, String> {
    let trimmed = raw_path.trim();
    let normalized = spm_selftest::flash_core::resolve::normalize_path(trimmed)?;
    let normalized_path = normalized.to_string_lossy().into_owned();
    if !super::remote(&normalized) {
        return Ok(FirmwarePathRoute {
            action: "local".into(),
            normalized_path,
            reason: None,
            matched_root: None,
            suggested_root: None,
        });
    }

    let trailing_sep = trimmed.ends_with(['\\', '/']);
    let folder_and_name = normalized
        .parent()
        .zip(normalized.file_name().and_then(|value| value.to_str()));
    let Some((folder, name)) = folder_and_name else {
        return Ok(FirmwarePathRoute {
            action: "remote_directory".into(),
            normalized_path,
            reason: None,
            matched_root: None,
            suggested_root: None,
        });
    };
    let looks_like_firmware = !trailing_sep
        && super::file_name(name).is_ok()
        && super::firmware_candidate(name)
        && !name
            .chars()
            .any(|c| c.is_control() || "<>\"|*?".contains(c));
    if !looks_like_firmware {
        return Ok(FirmwarePathRoute {
            action: "remote_directory".into(),
            normalized_path,
            reason: None,
            matched_root: None,
            suggested_root: None,
        });
    }

    let suggested_root = Some(
        folder
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_owned(),
    );
    if approved_roots.is_empty() {
        return Ok(FirmwarePathRoute {
            action: "remote_unconfigured".into(),
            normalized_path,
            reason: Some("no_roots_configured".into()),
            matched_root: None,
            suggested_root,
        });
    }
    let Some(matched) = approved_roots
        .iter()
        .find(|approved| within_folder(approved, folder))
    else {
        return Ok(FirmwarePathRoute {
            action: "remote_unconfigured".into(),
            normalized_path,
            reason: Some("unapproved_root".into()),
            matched_root: None,
            suggested_root,
        });
    };
    let matched_root = Some(matched.to_string_lossy().into_owned());
    if !python_valid {
        return Ok(FirmwarePathRoute {
            action: "remote_unconfigured".into(),
            normalized_path,
            reason: Some("missing_python".into()),
            matched_root,
            suggested_root: None,
        });
    }
    Ok(FirmwarePathRoute {
        action: "remote_download".into(),
        normalized_path,
        reason: None,
        matched_root,
        suggested_root: None,
    })
}

pub fn is_approved_remote_firmware(raw_path: &str) -> bool {
    #[cfg(windows)]
    {
        let config = load_downloader_config();
        let roots = effective_approved_roots(&config);
        let python_valid = has_python_runtime(&config);
        classify_path_with(raw_path, python_valid, &roots)
            .is_ok_and(|route| route.action == "remote_download")
    }
    #[cfg(not(windows))]
    {
        let _ = raw_path;
        false
    }
}

#[tauri::command]
pub fn flash_route_path(path: String) -> Result<FirmwarePathRoute, String> {
    #[cfg(windows)]
    {
        let config = load_downloader_config();
        let roots = effective_approved_roots(&config);
        let python_valid = has_python_runtime(&config);
        classify_path_with(&path, python_valid, &roots)
    }
    #[cfg(not(windows))]
    {
        let normalized = spm_selftest::flash_core::resolve::normalize_path(&path)?;
        Ok(FirmwarePathRoute {
            action: "local".into(),
            normalized_path: normalized.to_string_lossy().into_owned(),
            reason: None,
            matched_root: None,
            suggested_root: None,
        })
    }
}

fn current_overview() -> DownloaderConfigOverview {
    let config = load_downloader_config();
    let override_py = config
        .python_path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    let embedded_available = EMBEDDED_PYTHON_ZIP.is_some();
    let (python_valid, resolved_python) = if let Some(ref raw) = override_py {
        let valid = validate_python_path(Some(raw));
        (
            valid.is_some(),
            valid.map(|p| p.to_string_lossy().into_owned()),
        )
    } else if embedded_available {
        (
            true,
            Some(format!("Embedded CPython {EMBEDDED_PYTHON_VERSION}")),
        )
    } else {
        let effective_py = effective_python_raw(&config);
        let valid = validate_python_path(effective_py.as_deref());
        (
            valid.is_some(),
            valid.map(|p| p.to_string_lossy().into_owned()),
        )
    };
    let roots = effective_approved_root_strings(&config);
    let configured = python_valid && !effective_approved_roots(&config).is_empty();
    DownloaderConfigOverview {
        python_path: override_py,
        resolved_python,
        python_valid,
        embedded_python: embedded_available,
        approved_roots: roots,
        configured,
    }
}

#[tauri::command]
pub fn flash_downloader_config_get() -> Result<DownloaderConfigOverview, String> {
    Ok(current_overview())
}

#[tauri::command]
pub fn flash_downloader_config_save(
    python_path: Option<String>,
    approved_roots: Vec<String>,
) -> Result<DownloaderConfigOverview, String> {
    let cleaned_py = python_path
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    if let Some(py) = cleaned_py.as_deref()
        && validate_python_path(Some(py)).is_none()
    {
        return Err("Choose a valid local python.exe executable.".into());
    }
    let mut cleaned_roots = Vec::new();
    for raw in approved_roots {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed = super::directory(Some(trimmed))?
            .ok_or_else(|| format!("Invalid SMB root: {trimmed}"))?;
        if !super::remote(&parsed) {
            return Err(format!(
                "Approved root must be a UNC or smb:// share: {trimmed}"
            ));
        }
        if !cleaned_roots
            .iter()
            .any(|existing: &String| existing.eq_ignore_ascii_case(trimmed))
        {
            cleaned_roots.push(trimmed.to_owned());
        }
    }
    let path = downloader_config_file_path()?;
    save_downloader_config_to(
        &path,
        &DownloaderConfig {
            python_path: cleaned_py,
            approved_roots: cleaned_roots,
        },
    )?;
    Ok(current_overview())
}

#[tauri::command]
pub async fn download_firmware(
    app: AppHandle,
    folder: Option<String>,
    firmware_name: Option<String>,
    path: Option<String>,
    use_cache: Option<bool>,
    progress: Channel<DownloadProgress>,
) -> Result<Option<DownloadedFirmware>, String> {
    #[cfg(windows)]
    {
        use spm_selftest::flash_core::cache::{self, CacheEntry, CacheLogEvent};
        use std::time::Instant;

        download_cancel_state().reset();
        let python = resolve_interpreter_for_download()?;
        let auto_cache = use_cache.unwrap_or(path.is_some());
        let (folder, firmware_name) = match (path, folder, firmware_name) {
            (Some(path), None, None) => {
                let path = spm_selftest::flash_core::resolve::normalize_path(&path)?;
                let folder = path.parent().ok_or("Enter a firmware file path.")?;
                let name = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .ok_or("Enter a firmware file path.")?;
                (folder.to_path_buf(), name.to_owned())
            }
            (None, Some(folder), Some(name)) => (
                super::directory(Some(&folder))?.ok_or("Enter the firmware folder.")?,
                name,
            ),
            _ => return Err("Enter a firmware file path or a folder and file name.".into()),
        };
        let config = load_downloader_config();
        let approved_roots = effective_approved_roots(&config);
        if !super::remote(&folder)
            || !approved_roots
                .iter()
                .any(|approved| within_folder(approved, &folder))
        {
            return Err("This folder is outside the configured firmware download folders.".into());
        }
        let name = super::file_name(&firmware_name)?;
        if !super::firmware_candidate(&firmware_name)
            || firmware_name
                .chars()
                .any(|c| c.is_control() || "<>\"|*?".contains(c))
        {
            return Err("Choose a PAC, image, ZIP, XML, or scatter file.".into());
        }
        let source = folder.join(name);
        let source_str = source.to_string_lossy().into_owned();
        if auto_cache && cache::load_cache_config().enabled {
            let _ = progress.send(DownloadProgress {
                bytes: 0,
                total: 0,
                phase: Some("checking_source".into()),
                bytes_per_sec: None,
                eta_seconds: None,
            });
            let stat_started = Instant::now();
            let stat = match stat_remote(python.clone(), source.clone()).await {
                Ok(stat) => stat,
                Err(err) if err == DOWNLOAD_CANCELLED => return Ok(None),
                Err(err) => return Err(err),
            };
            let stat_ms = stat_started.elapsed().as_millis() as u64;
            cache::log_event(CacheLogEvent {
                schema_version: 1,
                timestamp: cache::now_iso(),
                event: "stat_ok".into(),
                key: None,
                source_path: Some(source_str.clone()),
                bytes: Some(stat.bytes),
                duration_ms: Some(stat_ms),
                sha256: None,
                detail: Some("python_download --stat-only".into()),
            });
            let key = cache::compute_cache_key(
                "download",
                &source_str,
                stat.bytes,
                stat.mtime_high,
                stat.mtime_low,
            );
            if let Some(hit) = cache::lookup_entry(&key) {
                let _ = progress.send(DownloadProgress {
                    bytes: hit.source_size,
                    total: hit.source_size,
                    phase: Some("cache_hit".into()),
                    bytes_per_sec: None,
                    eta_seconds: None,
                });
                return Ok(Some(DownloadedFirmware {
                    path: hit.payload_path,
                    bytes: hit.source_size,
                    sha256: hit.sha256.unwrap_or_default(),
                    cached: true,
                    mtime_high: hit.source_mtime_high,
                    mtime_low: hit.source_mtime_low,
                }));
            }
            cache::log_event(CacheLogEvent {
                schema_version: 1,
                timestamp: cache::now_iso(),
                event: "cache_miss".into(),
                key: Some(key.clone()),
                source_path: Some(source_str.clone()),
                bytes: Some(stat.bytes),
                duration_ms: None,
                sha256: None,
                detail: Some("download".into()),
            });
            let (root, partial_guard) = cache::prepare_partial_dir(&key, stat.bytes)?;
            let target = cache::payload_dir(&root, partial_guard.path()).join(name);
            let dl_started = Instant::now();
            let result = match copy(python, source, target.clone(), progress.clone()).await {
                Ok(result) => result,
                Err(err) if err == DOWNLOAD_CANCELLED => {
                    cache::log_event(CacheLogEvent {
                        schema_version: 1,
                        timestamp: cache::now_iso(),
                        event: "download_cancelled".into(),
                        key: Some(key.clone()),
                        source_path: Some(source_str.clone()),
                        bytes: Some(stat.bytes),
                        duration_ms: Some(dl_started.elapsed().as_millis() as u64),
                        sha256: None,
                        detail: Some(
                            if spm_selftest::flash_core::archive::has_tsd_sidecar(&target)
                                || spm_selftest::flash_core::archive::has_tsd_encryption_header(
                                    &target,
                                )
                            {
                                "cancelled_during_dlp_encryption".into()
                            } else {
                                "cancelled".into()
                            },
                        ),
                    });
                    return Ok(None);
                }
                Err(err) => {
                    cache::log_event(CacheLogEvent {
                        schema_version: 1,
                        timestamp: cache::now_iso(),
                        event: "download_failed".into(),
                        key: Some(key.clone()),
                        source_path: Some(source_str.clone()),
                        bytes: Some(stat.bytes),
                        duration_ms: Some(dl_started.elapsed().as_millis() as u64),
                        sha256: None,
                        detail: Some(err.clone()),
                    });
                    return Err(err);
                }
            };
            if download_cancel_state().is_cancelled() {
                return Ok(None);
            }
            let dl_ms = dl_started.elapsed().as_millis() as u64;
            if let Err(err) = verify_landed_payload(&target, result.bytes) {
                cache::log_event(CacheLogEvent {
                    schema_version: 1,
                    timestamp: cache::now_iso(),
                    event: "dlp_detected".into(),
                    key: Some(key.clone()),
                    source_path: Some(source_str.clone()),
                    bytes: fs::metadata(&target).ok().map(|m| m.len()),
                    duration_ms: Some(dl_ms),
                    sha256: Some(result.sha256.clone()),
                    detail: Some(err.clone()),
                });
                return Err(err);
            }
            let _ = progress.send(DownloadProgress {
                bytes: result.bytes,
                total: result.bytes,
                phase: Some("saving_cache".into()),
                bytes_per_sec: None,
                eta_seconds: None,
            });
            let now = cache::now_iso();
            let committed = cache::commit_entry(
                &root,
                partial_guard.path(),
                CacheEntry {
                    key: key.clone(),
                    kind: "download".into(),
                    source_path: source_str,
                    file_name: name.to_string_lossy().into_owned(),
                    payload_path: result.path.clone(),
                    source_size: result.bytes,
                    source_mtime_high: result.mtime_high,
                    source_mtime_low: result.mtime_low,
                    cached_bytes: result.bytes,
                    sha256: Some(result.sha256.clone()),
                    verified: true,
                    pinned: false,
                    created_at: now.clone(),
                    last_used_at: now,
                    hits: 0,
                },
                dl_ms,
            )
            .map_err(|err| {
                spm_selftest::app_log::log_event(
                    "WARN",
                    "firmware-download",
                    &format!("cache_commit_failed key={key} error={err}"),
                );
                err
            })?;
            return Ok(Some(DownloadedFirmware {
                path: committed.payload_path,
                bytes: committed.source_size,
                sha256: committed.sha256.unwrap_or_default(),
                cached: false,
                mtime_high: committed.source_mtime_high,
                mtime_low: committed.source_mtime_low,
            }));
        }
        let Some(destination) = spm_selftest::dialog_util::pick_folder(&app, |dialog| {
            dialog.set_title("Firmware download folder")
        })
        .await
        else {
            return Ok(None);
        };
        if !destination.is_absolute() || super::remote(&destination) || !destination.is_dir() {
            return Err("Choose an existing local download folder.".into());
        }
        let target = destination.join(name);
        if target.exists() {
            return Err("A file with this name already exists in the download folder.".into());
        }
        match copy(python, source, target.clone(), progress).await {
            Ok(result) => {
                if let Err(err) = verify_landed_payload(&target, result.bytes) {
                    let _ = fs::remove_file(&target);
                    return Err(err);
                }
                Ok(Some(result))
            }
            Err(err) if err == DOWNLOAD_CANCELLED => Ok(None),
            Err(err) => Err(err),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (app, folder, firmware_name, path, use_cache, progress);
        Err("The integrated Windows firmware downloader is unavailable on this platform.".into())
    }
}

#[cfg(windows)]
fn within_folder(approved: &std::path::Path, requested: &std::path::Path) -> bool {
    use std::path::Component;

    let mut requested = requested.components();
    approved.components().all(|component| {
        requested.next().is_some_and(|actual| component.as_os_str().eq_ignore_ascii_case(actual.as_os_str()))
    }) && requested.all(|component| {
        matches!(component, Component::Normal(value) if value.to_str().is_some_and(|name| {
            !name.ends_with(['.', ' ']) && !name.chars().any(|c| c.is_control() || ":<>\"|*?".contains(c))
        }))
    })
}

#[cfg(all(test, windows))]
#[test]
fn accepts_firmware_subfolders_but_rejects_siblings_and_parent_traversal() {
    use std::path::Path;

    let root = Path::new(r"\\server\share\Publish");
    assert!(within_folder(root, Path::new(r"\\SERVER\share\publish")));
    assert!(within_folder(
        root,
        Path::new(r"\\server\share\Publish\中文目录\V06")
    ));
    assert!(!within_folder(
        root,
        Path::new(r"\\server\share\Publish-old")
    ));
    assert!(!within_folder(
        root,
        Path::new(r"\\server\share\Publish\..\private")
    ));
    assert!(!within_folder(
        root,
        Path::new(r"\\server\share\Publish\invalid. ")
    ));
    assert!(!within_folder(
        root,
        Path::new(r"\\other\share\Publish\V06")
    ));
}

#[cfg(any(windows, test))]
#[derive(Debug, Deserialize, PartialEq, Eq)]
struct HelperError {
    message: String,
    #[serde(default)]
    stage: Option<String>,
    #[serde(default, rename = "win32Code")]
    win32_code: Option<u32>,
}

#[cfg(any(windows, test))]
impl HelperError {
    fn format_message(&self) -> String {
        if self.stage.as_deref() == Some("allocate") {
            return match self.win32_code {
                Some(112) => format!(
                    "[allocate / Win32 112] Not enough free disk space to create the temporary download file. Free up disk space or clear cached firmware in Settings. ({})",
                    self.message
                ),
                Some(5) => format!(
                    "[allocate / Win32 5] Permission denied while creating the temporary download file. Check folder permissions or antivirus exclusions for the temp download folder. ({})",
                    self.message
                ),
                Some(code) => format!(
                    "[allocate / Win32 {code}] Failed to create temporary download file: {}",
                    self.message
                ),
                None => format!(
                    "[allocate] Failed to create temporary download file: {}",
                    self.message
                ),
            };
        }
        match (self.stage.as_deref(), self.win32_code) {
            (Some(stage), Some(code)) => format!("[{stage} / Win32 {code}] {}", self.message),
            (Some(stage), None) => format!("[{stage}] {}", self.message),
            (None, Some(code)) => format!("[Win32 {code}] {}", self.message),
            (None, None) => self.message.clone(),
        }
    }
}

#[cfg(windows)]
#[derive(Deserialize)]
struct RemoteStat {
    bytes: u64,
    mtime_high: u32,
    mtime_low: u32,
}

#[cfg(any(windows, test))]
fn estimate_dlp_progress(target: &Path, known_total: u64) -> (u64, u64) {
    let mut sidecar = target.as_os_str().to_os_string();
    sidecar.push(".tsdebak");
    let target_size = fs::metadata(target).map(|m| m.len()).unwrap_or(0);
    let sidecar_size = fs::metadata(Path::new(&sidecar))
        .map(|m| m.len())
        .unwrap_or(0);
    if sidecar_size > 0 {
        let total = known_total.max(sidecar_size).max(target_size);
        let bytes = if target_size > 0 && target_size < sidecar_size {
            target_size
        } else {
            sidecar_size.min(total)
        };
        (bytes, total)
    } else if known_total > 0 {
        (target_size.min(known_total), known_total)
    } else {
        (0, 0)
    }
}

#[cfg(windows)]
type DlpStallWatch<'a> = (&'a Path, Box<dyn FnMut() + Send>);

#[cfg(windows)]
async fn run_python_helper_stream<F>(
    python: PathBuf,
    extra_args: &[std::ffi::OsString],
    spawn_error_label: &str,
    stdout_error_label: &str,
    staging_cleanup_dir: Option<&Path>,
    mut on_dlp_stall: Option<DlpStallWatch<'_>>,
    mut on_line: F,
) -> Result<(), String>
where
    F: FnMut(&str) -> Result<(), String>,
{
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, BufReader};

    if download_cancel_state().is_cancelled() {
        return Err(DOWNLOAD_CANCELLED.into());
    }
    let mut command = spm_selftest::cmd_util::hidden_tokio_command(&python);
    command
        .creation_flags(0x0800_4000)
        .args([
            "-I",
            "-S",
            "-X",
            "utf8",
            "-c",
            include_str!("python_download.py"),
        ])
        .args(extra_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .map_err(|error| format!("{spawn_error_label}: {error}"))?;
    let output = child.stdout.take().ok_or(stdout_error_label)?;
    let mut lines = BufReader::new(output).lines();
    let mut dlp_active = false;
    loop {
        let poll_delay = if dlp_active {
            std::time::Duration::from_secs(1)
        } else {
            std::time::Duration::from_secs(15)
        };
        let next = tokio::select! {
            biased;
            _ = download_cancel_state().wait_cancelled() => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                if let Some(dir) = staging_cleanup_dir {
                    let _ = fs::remove_dir_all(dir);
                }
                return Err(DOWNLOAD_CANCELLED.into());
            }
            _ = tokio::time::sleep(poll_delay), if on_dlp_stall.is_some() => {
                if let Some((watch_target, notify)) = on_dlp_stall.as_mut()
                    && (dlp_active
                        || spm_selftest::flash_core::archive::has_tsd_sidecar(watch_target)
                        || spm_selftest::flash_core::archive::has_tsd_encryption_header(
                            watch_target,
                        ))
                {
                    dlp_active = true;
                    notify();
                }
                continue;
            }
            line = lines.next_line() => line.map_err(|error| error.to_string())?,
        };
        let Some(line) = next else {
            break;
        };
        dlp_active = false;
        on_line(&line)?;
    }
    if child
        .wait()
        .await
        .map_err(|error| error.to_string())?
        .success()
    {
        Ok(())
    } else {
        if let Some(dir) = staging_cleanup_dir {
            let _ = fs::remove_dir_all(dir);
        }
        Err(String::new())
    }
}

#[cfg(windows)]
async fn stat_remote(python: PathBuf, source: PathBuf) -> Result<RemoteStat, String> {
    #[derive(Deserialize)]
    #[serde(tag = "kind", rename_all = "snake_case")]
    enum StatEvent {
        Stat(RemoteStat),
        Error(HelperError),
    }

    let mut stat = None;
    let mut failure = None;
    let args = [
        std::ffi::OsString::from("--stat-only"),
        source.as_os_str().to_os_string(),
    ];
    let run_result = run_python_helper_stream(
        python,
        &args,
        "Could not start the firmware stat helper",
        "Downloader stat output is unavailable.",
        None,
        None,
        |line| {
            match serde_json::from_str::<StatEvent>(line).map_err(|error| error.to_string())? {
                StatEvent::Stat(info) => stat = Some(info),
                StatEvent::Error(error) => failure = Some(error.format_message()),
            }
            Ok(())
        },
    )
    .await;
    if let Err(err) = run_result {
        if err == DOWNLOAD_CANCELLED {
            return Err(err);
        }
        if !err.is_empty() && failure.is_none() {
            return Err(err);
        }
    } else if let Some(stat) = stat {
        return Ok(stat);
    }
    Err(failure.unwrap_or_else(|| "Firmware stat helper exited without metadata.".into()))
}

#[cfg(windows)]
async fn copy(
    python: PathBuf,
    source: PathBuf,
    target: PathBuf,
    progress: Channel<DownloadProgress>,
) -> Result<DownloadedFirmware, String> {
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    #[derive(Deserialize)]
    #[serde(tag = "kind", rename_all = "snake_case")]
    enum Event {
        Progress(DownloadProgress),
        Result(DownloadedFirmware),
        Error(HelperError),
    }

    let target_dir = target.parent().unwrap_or_else(|| Path::new("."));
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let staging_dir = target_dir.join(format!(".spm-download-{}-{stamp}", std::process::id()));
    let low_io = spm_selftest::host_perf::is_low_perf_or_hdd_for_path(target_dir);

    let mut result = None;
    let mut failure = None;
    let mut args = vec![
        std::ffi::OsString::from("--staging-dir"),
        staging_dir.as_os_str().to_os_string(),
    ];
    if low_io {
        args.push(std::ffi::OsString::from("--low-io"));
    }
    args.push(source.as_os_str().to_os_string());
    args.push(target.as_os_str().to_os_string());

    let mut last_emit: Option<Instant> = None;
    let mut last_phase: Option<Option<String>> = None;

    let known_total = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let dlp_known_total = std::sync::Arc::clone(&known_total);
    let dlp_target = target.clone();
    let mut dlp_prev: Option<(Instant, u64)> = None;
    let dlp_progress = progress.clone();
    let run_result = run_python_helper_stream(
        python,
        &args,
        "Could not start the firmware downloader",
        "Downloader output is unavailable.",
        Some(&staging_dir),
        Some((
            target.as_path(),
            Box::new(move || {
                let total_hint = dlp_known_total.load(Ordering::Relaxed);
                let (bytes, total) = estimate_dlp_progress(&dlp_target, total_hint);
                let now = Instant::now();
                let (bytes_per_sec, eta_seconds) = match dlp_prev {
                    Some((prev_at, prev_bytes)) if bytes > prev_bytes => {
                        let dt = now.duration_since(prev_at).as_secs_f64();
                        if dt >= 0.25 {
                            let speed = (bytes - prev_bytes) as f64 / dt;
                            let eta = (total > bytes && speed > 1.0)
                                .then(|| ((total - bytes) as f64 / speed).ceil() as u64);
                            dlp_prev = Some((now, bytes));
                            (Some(speed.round() as u64), eta)
                        } else {
                            (None, None)
                        }
                    }
                    _ => {
                        dlp_prev = Some((now, bytes));
                        (None, None)
                    }
                };
                let _ = dlp_progress.send(DownloadProgress {
                    bytes,
                    total,
                    phase: Some("dlp_encrypting".into()),
                    bytes_per_sec,
                    eta_seconds,
                });
            }),
        )),
        |line| {
            match serde_json::from_str::<Event>(line).map_err(|error| error.to_string())? {
                Event::Progress(update) => {
                    if update.total > 0 {
                        known_total.store(update.total, Ordering::Relaxed);
                    }
                    let phase_changed = last_phase.as_ref() != Some(&update.phase);
                    let boundary = update.bytes == 0 || update.bytes >= update.total;
                    let due = last_emit
                        .is_none_or(|instant| instant.elapsed() >= Duration::from_millis(100));
                    if phase_changed || boundary || due {
                        last_phase = Some(update.phase.clone());
                        last_emit = Some(Instant::now());
                        let _ = progress.send(update);
                    }
                }
                Event::Result(downloaded) => result = Some(downloaded),
                Event::Error(error) => failure = Some(error.format_message()),
            }
            Ok(())
        },
    )
    .await;
    let _ = fs::remove_dir_all(&staging_dir);
    if let Err(err) = run_result {
        if err == DOWNLOAD_CANCELLED {
            return Err(err);
        }
        if !err.is_empty() && failure.is_none() {
            return Err(err);
        }
    } else if let Some(result) = result {
        return Ok(result);
    }
    Err(failure
        .unwrap_or_else(|| "Firmware downloader exited before verifying the local file.".into()))
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn verify_landed_payload(target: &Path, expected_bytes: u64) -> Result<(), String> {
    spm_selftest::flash_core::archive::ensure_not_dlp_encrypted(target)?;
    let actual_bytes = std::fs::metadata(target)
        .map_err(|error| format!("Could not stat landed firmware file: {error}"))?
        .len();
    if actual_bytes != expected_bytes {
        return Err(format!(
            "Downloaded firmware size changed after landing ({expected_bytes} -> {actual_bytes} bytes). Endpoint encryption or security software may have modified the file."
        ));
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn formats_helper_errors_with_stage_and_win32_code() {
    let open_err: HelperError = serde_json::from_str(
        r#"{"stage":"open","win32Code":5,"message":"[WinError 5] Access is denied."}"#,
    )
    .unwrap();
    assert_eq!(
        open_err.format_message(),
        "[open / Win32 5] [WinError 5] Access is denied."
    );

    let verify_err: HelperError = serde_json::from_str(
        r#"{"stage":"verify","message":"The saved file differs from the SMB data stream."}"#,
    )
    .unwrap();
    assert_eq!(
        verify_err.format_message(),
        "[verify] The saved file differs from the SMB data stream."
    );

    let legacy_err: HelperError = serde_json::from_str(r#"{"message":"Legacy error"}"#).unwrap();
    assert_eq!(legacy_err.format_message(), "Legacy error");

    let alloc_disk_full: HelperError = serde_json::from_str(
        r#"{"stage":"allocate","win32Code":112,"message":"Not enough free disk space"}"#,
    )
    .unwrap();
    let disk_msg = alloc_disk_full.format_message();
    assert!(disk_msg.contains("Win32 112"));
    assert!(disk_msg.contains("disk space"));
    assert!(disk_msg.contains("Settings"));

    let alloc_denied: HelperError =
        serde_json::from_str(r#"{"stage":"allocate","win32Code":5,"message":"Access is denied"}"#)
            .unwrap();
    let denied_msg = alloc_denied.format_message();
    assert!(denied_msg.contains("Win32 5"));
    assert!(denied_msg.contains("Permission denied"));
    assert!(denied_msg.contains("antivirus"));

    let alloc_generic: HelperError =
        serde_json::from_str(r#"{"stage":"allocate","message":"I/O device error"}"#).unwrap();
    assert_eq!(
        alloc_generic.format_message(),
        "[allocate] Failed to create temporary download file: I/O device error"
    );
}

#[cfg(all(test, windows))]
#[test]
fn routes_local_remote_directory_and_unconfigured_paths_without_smb_io() {
    let roots = vec![
        PathBuf::from(r"\\fileserver\firmware-share"),
        PathBuf::from(r"\\nas\Publish"),
    ];

    let local = classify_path_with(r"D:\Firmware\build.zip", true, &roots).unwrap();
    assert_eq!(local.action, "local");

    let unc_zip = classify_path_with(
        r"\\fileserver\firmware-share\team\sample_build_v1.zip",
        true,
        &roots,
    )
    .unwrap();
    assert_eq!(unc_zip.action, "remote_download");
    assert_eq!(unc_zip.reason, None);
    assert_eq!(
        unc_zip.matched_root.as_deref(),
        Some(r"\\fileserver\firmware-share")
    );

    let smb_zip = classify_path_with("smb://nas/publish/v1/rom.pac", true, &roots).unwrap();
    assert_eq!(smb_zip.action, "remote_download");

    let dir = classify_path_with(r"\\fileserver\firmware-share\team", true, &roots).unwrap();
    assert_eq!(dir.action, "remote_directory");

    let dir_slash = classify_path_with(r"\\fileserver\firmware-share\team\", true, &roots).unwrap();
    assert_eq!(dir_slash.action, "remote_directory");

    let unapproved =
        classify_path_with(r"\\fileserver\firmware-share-old\rom.zip", true, &roots).unwrap();
    assert_eq!(unapproved.action, "remote_unconfigured");
    assert_eq!(unapproved.reason.as_deref(), Some("unapproved_root"));
    assert_eq!(
        unapproved.suggested_root.as_deref(),
        Some(r"\\fileserver\firmware-share-old")
    );

    let missing_py =
        classify_path_with(r"\\fileserver\firmware-share\team\rom.zip", false, &roots).unwrap();
    assert_eq!(missing_py.action, "remote_unconfigured");
    assert_eq!(missing_py.reason.as_deref(), Some("missing_python"));

    let no_roots =
        classify_path_with(r"\\fileserver\firmware-share\team\rom.zip", true, &[]).unwrap();
    assert_eq!(no_roots.action, "remote_unconfigured");
    assert_eq!(no_roots.reason.as_deref(), Some("no_roots_configured"));
    assert_eq!(
        no_roots.suggested_root.as_deref(),
        Some(r"\\fileserver\firmware-share\team")
    );
}

#[cfg(test)]
#[test]
fn downloader_config_persists_round_trip() {
    let dir = std::env::temp_dir().join(format!("spm-dl-cfg-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("downloader-config.json");
    let cfg = DownloaderConfig {
        python_path: Some(r"C:\Python312\python.exe".into()),
        approved_roots: vec![r"\\fileserver\firmware-share".into()],
    };
    save_downloader_config_to(&file, &cfg).unwrap();
    assert_eq!(load_downloader_config_from(&file), cfg);
    let _ = fs::remove_dir_all(&dir);
}

#[cfg(test)]
#[test]
fn extracts_embedded_python_zip_into_versioned_dir_and_reuses_ready_marker() {
    fn minimal_stored_zip(name: &str, payload: &[u8]) -> Vec<u8> {
        let name_bytes = name.as_bytes();
        let mut out = Vec::new();
        out.extend_from_slice(&0x0403_4b50_u32.to_le_bytes());
        out.extend_from_slice(&20_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u32.to_le_bytes());
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(payload);

        let cd_offset = out.len() as u32;
        out.extend_from_slice(&0x0201_4b50_u32.to_le_bytes());
        out.extend_from_slice(&20_u16.to_le_bytes());
        out.extend_from_slice(&20_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u32.to_le_bytes());
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u32.to_le_bytes());
        out.extend_from_slice(&0_u32.to_le_bytes());
        out.extend_from_slice(name_bytes);

        let cd_size = (out.len() as u32) - cd_offset;
        out.extend_from_slice(&0x0605_4b50_u32.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&1_u16.to_le_bytes());
        out.extend_from_slice(&1_u16.to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out
    }

    let base = std::env::temp_dir().join(format!("spm-embed-py-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let zip_bytes = minimal_stored_zip("python.exe", b"");
    let exe1 = extract_embedded_python_in(&base, &zip_bytes, "3.13.17").unwrap();
    assert!(exe1.is_file());
    assert!(exe1.parent().unwrap().join(".ready").is_file());
    let exe2 = extract_embedded_python_in(&base, &zip_bytes, "3.13.17").unwrap();
    assert_eq!(exe1, exe2);
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn download_progress_deserializes_optional_speed_and_eta() {
    let with_stats: DownloadProgress = serde_json::from_str(
        r#"{"bytes":1024,"total":4096,"phase":"downloading","bytesPerSec":40265318,"etaSeconds":75}"#,
    )
    .unwrap();
    assert_eq!(with_stats.bytes_per_sec, Some(40_265_318));
    assert_eq!(with_stats.eta_seconds, Some(75));

    let without_stats: DownloadProgress =
        serde_json::from_str(r#"{"bytes":512,"total":4096,"phase":"verifying"}"#).unwrap();
    assert_eq!(without_stats.bytes_per_sec, None);
    assert_eq!(without_stats.eta_seconds, None);

    let allocating: DownloadProgress = serde_json::from_str(
        r#"{"bytes":268435456,"total":4294967296,"phase":"allocating","bytesPerSec":536870912,"etaSeconds":8}"#,
    )
    .unwrap();
    assert_eq!(allocating.phase.as_deref(), Some("allocating"));
    assert_eq!(allocating.bytes_per_sec, Some(536_870_912));
    assert_eq!(allocating.eta_seconds, Some(8));
}

#[test]
fn download_cancel_state_toggles_and_notifies() {
    let state = download_cancel_state();
    state.reset();
    assert!(!state.is_cancelled());
    state.request();
    assert!(state.is_cancelled());
    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    rt.block_on(state.wait_cancelled());
    state.reset();
    assert!(!state.is_cancelled());
}

#[test]
fn verify_landed_payload_rejects_tsd_header_sidecar_and_size_drift() {
    let base = std::env::temp_dir().join(format!("spm-landed-guard-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();

    let clean = base.join("clean.zip");
    std::fs::write(&clean, b"PK\x03\x04clean-payload").unwrap();
    assert!(verify_landed_payload(&clean, 17).is_ok());

    let drift_err = verify_landed_payload(&clean, 10).unwrap_err();
    assert!(
        drift_err.contains("size changed after landing"),
        "unexpected: {drift_err}"
    );

    let tsd = base.join("tsd.zip");
    let mut bytes = spm_selftest::flash_core::archive::TSD_HEADER_MAGIC.to_vec();
    bytes.extend_from_slice(b"ciphertext");
    std::fs::write(&tsd, &bytes).unwrap();
    let tsd_err = verify_landed_payload(&tsd, bytes.len() as u64).unwrap_err();
    assert!(tsd_err.contains("DLP/TSD"), "unexpected: {tsd_err}");

    std::fs::write(base.join("clean.zip.tsdebak"), b"PK\x03\x04").unwrap();
    let sidecar_err = verify_landed_payload(&clean, 17).unwrap_err();
    assert!(sidecar_err.contains("DLP/TSD"), "unexpected: {sidecar_err}");

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn estimate_dlp_progress_tracks_sidecar_and_target_sizes() {
    let base = std::env::temp_dir().join(format!("spm-dlp-progress-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();

    let target = base.join("fw.zip");
    assert_eq!(estimate_dlp_progress(&target, 0), (0, 0));

    std::fs::write(&target, vec![0_u8; 40]).unwrap();
    assert_eq!(estimate_dlp_progress(&target, 100), (40, 100));

    let sidecar = base.join("fw.zip.tsdebak");
    std::fs::write(&sidecar, vec![0_u8; 120]).unwrap();
    assert_eq!(estimate_dlp_progress(&target, 100), (40, 120));

    let _ = std::fs::remove_dir_all(&base);
}
