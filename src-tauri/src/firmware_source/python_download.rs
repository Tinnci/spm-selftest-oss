use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, ipc::Channel};

#[derive(Serialize, Deserialize)]
pub struct DownloadProgress {
    bytes: u64,
    total: u64,
    #[serde(default)]
    phase: Option<String>,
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

#[cfg(windows)]
fn interpreter() -> Option<PathBuf> {
    let path = super::directory(option_env!("SPM_FIRMWARE_PYTHON")).ok()??;
    (!super::remote(&path)
        && path
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("python.exe"))
        && path.is_file())
    .then_some(path)
}

pub fn configured() -> bool {
    #[cfg(windows)]
    {
        option_env!("SPM_FIRMWARE_DOWNLOAD_FOLDERS").is_some_and(|value| !value.trim().is_empty())
            && interpreter().is_some()
    }
    #[cfg(not(windows))]
    false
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
        use tauri_plugin_dialog::DialogExt;

        let python =
            interpreter().ok_or("The configured Windows Python runtime is unavailable.")?;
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
        if !super::remote(&folder)
            || !option_env!("SPM_FIRMWARE_DOWNLOAD_FOLDERS")
                .unwrap_or_default()
                .split(';')
                .filter_map(|value| super::directory(Some(value)).ok().flatten())
                .any(|approved| within_folder(&approved, &folder))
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
            });
            let stat_started = Instant::now();
            let stat = stat_remote(python.clone(), source.clone()).await?;
            let stat_ms = stat_started.elapsed().as_millis() as u64;
            cache::log_event(CacheLogEvent {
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
            let target = partial_guard.path().join("payload").join(name);
            let dl_started = Instant::now();
            let result = copy(python, source, target, progress.clone()).await?;
            let dl_ms = dl_started.elapsed().as_millis() as u64;
            let _ = progress.send(DownloadProgress {
                bytes: result.bytes,
                total: result.bytes,
                phase: Some("saving_cache".into()),
            });
            let now = cache::now_iso();
            let committed = cache::commit_entry(
                &root,
                partial_guard.path(),
                CacheEntry {
                    key,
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
            )?;
            return Ok(Some(DownloadedFirmware {
                path: committed.payload_path,
                bytes: committed.source_size,
                sha256: committed.sha256.unwrap_or_default(),
                cached: false,
                mtime_high: committed.source_mtime_high,
                mtime_low: committed.source_mtime_low,
            }));
        }
        let (send, receive) = tokio::sync::oneshot::channel();
        app.dialog()
            .file()
            .set_title("Firmware download folder")
            .pick_folder(move |folder| {
                let _ = send.send(folder.and_then(|path| path.into_path().ok()));
            });
        let Some(destination) = receive.await.ok().flatten() else {
            return Ok(None);
        };
        if !destination.is_absolute() || super::remote(&destination) || !destination.is_dir() {
            return Err("Choose an existing local download folder.".into());
        }
        let target = destination.join(name);
        if target.exists() {
            return Err("A file with this name already exists in the download folder.".into());
        }
        copy(python, source, target, progress).await.map(Some)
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

#[cfg(windows)]
async fn stat_remote(python: PathBuf, source: PathBuf) -> Result<RemoteStat, String> {
    use std::{os::windows::process::CommandExt, process::Stdio};
    use tokio::io::{AsyncBufReadExt, BufReader};

    #[derive(Deserialize)]
    #[serde(tag = "kind", rename_all = "snake_case")]
    enum StatEvent {
        Stat(RemoteStat),
        Error(HelperError),
    }

    let mut command = std::process::Command::new(python);
    command
        .creation_flags(0x0800_0000)
        .args([
            "-I",
            "-S",
            "-X",
            "utf8",
            "-c",
            include_str!("python_download.py"),
            "--stat-only",
        ])
        .arg(source)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = tokio::process::Command::from(command)
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("Could not start the firmware stat helper: {error}"))?;
    let output = child
        .stdout
        .take()
        .ok_or("Downloader stat output is unavailable.")?;
    let mut lines = BufReader::new(output).lines();
    let mut stat = None;
    let mut failure = None;
    while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
        match serde_json::from_str::<StatEvent>(&line).map_err(|error| error.to_string())? {
            StatEvent::Stat(info) => stat = Some(info),
            StatEvent::Error(error) => failure = Some(error.format_message()),
        }
    }
    if child
        .wait()
        .await
        .map_err(|error| error.to_string())?
        .success()
        && let Some(stat) = stat
    {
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
    use std::{os::windows::process::CommandExt, process::Stdio};
    use tokio::io::{AsyncBufReadExt, BufReader};

    #[derive(Deserialize)]
    #[serde(tag = "kind", rename_all = "snake_case")]
    enum Event {
        Progress(DownloadProgress),
        Result(DownloadedFirmware),
        Error(HelperError),
    }

    let mut command = std::process::Command::new(python);
    command
        .creation_flags(0x0800_0000)
        .args([
            "-I",
            "-S",
            "-X",
            "utf8",
            "-c",
            include_str!("python_download.py"),
        ])
        .args([source, target])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = tokio::process::Command::from(command)
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("Could not start the firmware downloader: {error}"))?;
    let output = child
        .stdout
        .take()
        .ok_or("Downloader output is unavailable.")?;
    let mut lines = BufReader::new(output).lines();
    let mut result = None;
    let mut failure = None;
    while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
        match serde_json::from_str::<Event>(&line).map_err(|error| error.to_string())? {
            Event::Progress(update) => {
                let _ = progress.send(update);
            }
            Event::Result(downloaded) => result = Some(downloaded),
            Event::Error(error) => failure = Some(error.format_message()),
        }
    }
    if child
        .wait()
        .await
        .map_err(|error| error.to_string())?
        .success()
        && let Some(result) = result
    {
        return Ok(result);
    }
    Err(failure
        .unwrap_or_else(|| "Firmware downloader exited before verifying the local file.".into()))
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
}
