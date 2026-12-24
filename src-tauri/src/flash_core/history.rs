use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::types::{AdbReconnectStatus, DirectFlashResult, FlashEngine, FlashHistoryEntry};
use super::vendor_runner::vendor_exit_warning;

const MAX_HISTORY_ENTRIES: usize = 100;
const HISTORY_LOCK_TIMEOUT: Duration = Duration::from_secs(3);
const HISTORY_LOCK_RETRY_MS: u64 = 15;

#[derive(Debug)]
enum HistoryLoadError {
    Io(String),
    Corrupt(String),
}

impl std::fmt::Display for HistoryLoadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(msg) | Self::Corrupt(msg) => f.write_str(msg),
        }
    }
}

struct HistoryLockGuard {
    file: Option<File>,
}

impl Drop for HistoryLockGuard {
    fn drop(&mut self) {
        if let Some(file) = self.file.take() {
            let _ = file.unlock();
        }
    }
}

fn acquire_history_lock(history_path: &Path) -> Result<HistoryLockGuard, String> {
    let parent = history_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    let lock_path = parent.join("flash-history.lock");
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|err| err.to_string())?;
    let deadline = Instant::now() + HISTORY_LOCK_TIMEOUT;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(HistoryLockGuard { file: Some(file) }),
            Err(std::fs::TryLockError::WouldBlock) => {
                if Instant::now() >= deadline {
                    return Err("Timed out waiting for flash-history.lock".to_owned());
                }
                std::thread::sleep(Duration::from_millis(HISTORY_LOCK_RETRY_MS));
            }
            Err(std::fs::TryLockError::Error(err)) => return Err(err.to_string()),
        }
    }
}

pub fn extract_log_path_from_error(err: &str) -> Option<PathBuf> {
    let idx = err.rfind("Log: ")?;
    let candidate = err[idx + 5..].trim();
    if candidate.is_empty() {
        None
    } else {
        Some(PathBuf::from(candidate))
    }
}

pub fn classify_history_outcome_err(err: &str) -> String {
    let lower = err.to_ascii_lowercase();
    if lower.contains("staging cancelled by user")
        || lower.contains("extraction cancelled by user")
        || lower.contains("cancelled by user")
    {
        return "cancelled".into();
    }
    if lower.contains("write outcome unknown") {
        return "write_unknown".into();
    }
    if lower.contains("download port not detected")
        || lower.contains("waiting for a download com port")
        || lower.contains("waiting for fastboot device")
        || lower.contains("unresolved download com port")
        || lower.contains("search usb port timed out")
    {
        return "port_not_detected".into();
    }
    if lower.contains("handshake failed")
        || lower.contains("0xc0010001")
        || lower.contains("s_brom_")
        || lower.contains("status_brom_")
        || lower.contains("connect brom failed")
    {
        return "handshake_failed".into();
    }

    "failed".into()
}

fn attempt_id_from_log_path(log_path: Option<&Path>) -> Option<String> {
    let raw = log_path?.to_str()?;
    let name = raw.rsplit(['/', '\\']).next()?;
    name.strip_prefix("flash-")?
        .strip_suffix(".log")
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

pub fn build_history_entry(
    input_path: &str,
    resolved_file: &str,
    engine: FlashEngine,
    target_label: &str,
    serial: Option<String>,
    port: Option<u16>,
    outcome: Result<&DirectFlashResult, &str>,
) -> FlashHistoryEntry {
    let now = chrono::Utc::now();
    let fallback_id = format!("{}-{}", now.timestamp_millis(), std::process::id());
    match outcome {
        Ok(res) => {
            let id = res
                .attempt_id
                .clone()
                .or_else(|| attempt_id_from_log_path(res.log_path.as_deref()))
                .unwrap_or(fallback_id);
            let outcome_kind = match res.adb_reconnect {
                AdbReconnectStatus::Connected => "written_verified",
                AdbReconnectStatus::Unauthorized => "written_unauthorized",
                AdbReconnectStatus::TimedOut
                | AdbReconnectStatus::AdbMissing
                | AdbReconnectStatus::Skipped => "written_unverified",
            };
            FlashHistoryEntry {
                schema_version: 1,
                id,
                timestamp: now.to_rfc3339(),
                input_path: input_path.to_owned(),
                resolved_file: res.resolved_file.clone(),
                engine: res.engine,
                target_label: target_label.to_owned(),
                serial: res.adb_serial.clone().or(serial),
                port: res.port.or(port),
                status: "passed".into(),
                verified: res.verified,
                error: vendor_exit_warning(res.process_exit_code),
                log_path: res.log_path.clone(),
                adb_reconnect: Some(res.adb_reconnect),
                outcome_kind: Some(outcome_kind.into()),
            }
        }
        Err(err) => {
            let log_path = extract_log_path_from_error(err);
            let id = attempt_id_from_log_path(log_path.as_deref()).unwrap_or(fallback_id);
            FlashHistoryEntry {
                schema_version: 1,
                id,
                timestamp: now.to_rfc3339(),
                input_path: input_path.to_owned(),
                resolved_file: resolved_file.to_owned(),
                engine,
                target_label: target_label.to_owned(),
                serial,
                port,
                status: "failed".into(),
                verified: false,
                error: Some(err.to_owned()),
                log_path,
                adb_reconnect: None,
                outcome_kind: Some(classify_history_outcome_err(err)),
            }
        }
    }
}

pub fn history_file_path() -> Result<PathBuf, String> {
    crate::self_test::storage::data_file_path("flash-history.json")
}

fn load_history_typed(path: &Path) -> Result<Vec<FlashHistoryEntry>, HistoryLoadError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(HistoryLoadError::Io(err.to_string())),
    };
    if !meta.is_file() {
        return Err(HistoryLoadError::Io(format!(
            "History path is not a regular file: {}",
            path.display()
        )));
    }
    let bytes = fs::read(path).map_err(|error| HistoryLoadError::Io(error.to_string()))?;
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_slice(&bytes).map_err(|error| HistoryLoadError::Corrupt(error.to_string()))
}

pub fn load_history_from(path: &Path) -> Result<Vec<FlashHistoryEntry>, String> {
    load_history_typed(path).map_err(|err| err.to_string())
}

fn append_history_to_inner(
    path: &Path,
    entry: FlashHistoryEntry,
) -> Result<(Vec<FlashHistoryEntry>, Option<String>), String> {
    let _lock = acquire_history_lock(path)?;
    let mut warning = None;
    let mut list = match load_history_typed(path) {
        Ok(items) => items,
        Err(HistoryLoadError::Io(err)) => return Err(err),
        Err(HistoryLoadError::Corrupt(err)) => {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let backup_name = format!(
                "{}.corrupt-{stamp}-{}",
                path.file_name().unwrap_or_default().to_string_lossy(),
                super::logs::next_log_seq()
            );
            let backup_path = path.with_file_name(backup_name);
            fs::rename(path, &backup_path).map_err(|rename_err| {
                format!(
                    "Failed to read flash history ({err}) and failed to back up {}: {rename_err}",
                    backup_path.display()
                )
            })?;
            warning = Some(format!(
                "backed up unreadable history to {} after error: {err}",
                backup_path.display()
            ));
            Vec::new()
        }
    };
    list.insert(0, entry);
    list.truncate(MAX_HISTORY_ENTRIES);
    crate::self_test::storage::save_json_atomic(path, &list)?;
    Ok((list, warning))
}

pub fn append_history_to(
    path: &Path,
    entry: FlashHistoryEntry,
) -> Result<Vec<FlashHistoryEntry>, String> {
    let (list, warning) = append_history_to_inner(path, entry)?;
    if let Some(msg) = warning {
        crate::app_log::log_event("WARN", "flash-history", &msg);
    }
    Ok(list)
}

pub fn enrich_failures(entries: &mut [FlashHistoryEntry], log_dir: &Path) {
    let expected_parent = super::logs::normalize_path_key(log_dir);
    for entry in entries
        .iter_mut()
        .filter(|entry| entry.status == "failed")
        .take(MAX_HISTORY_ENTRIES)
    {
        let Some(error) = entry
            .error
            .as_mut()
            .filter(|e| e.starts_with("The vendor tool did not confirm"))
        else {
            continue;
        };
        let Some(path) = entry.log_path.as_ref().filter(|path| {
            path.parent()
                .is_some_and(|parent| super::logs::normalize_path_key(parent) == expected_parent)
                && path.extension().is_some_and(|s| s == "log")
        }) else {
            continue;
        };
        if !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 2 * 1024 * 1024)
        {
            continue;
        }
        let Ok(raw) = fs::read(path) else { continue };
        let text = String::from_utf8_lossy(&raw);
        let Some((_, stream)) = text.split_once("--- vendor output ---") else {
            continue;
        };
        let output = stream.split("=== Flash").next().unwrap_or_default();
        if let Some(code) = super::vendor_parser::diagnostic_code(output) {
            *error = format!("{code} · {error}");
            if code == "PS2257" || code == "0xC0050003" {
                entry.outcome_kind = Some("write_unknown".into())
            }
        }
    }
}

pub fn load_history() -> Result<Vec<FlashHistoryEntry>, String> {
    let path = history_file_path()?;
    load_history_from(&path)
}

pub fn append_history(entry: FlashHistoryEntry) -> Result<Vec<FlashHistoryEntry>, String> {
    let path = history_file_path()?;
    append_history_to(&path, entry)
}

pub fn clear_history() -> Result<(), String> {
    let path = history_file_path()?;
    if path.exists() {
        fs::remove_file(&path).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::{build_history_entry, classify_history_outcome_err, extract_log_path_from_error};
    use crate::flash_core::types::{
        AdbReconnectStatus, DirectFlashResult, FlashEngine, WriteConfirmation,
    };

    #[test]
    fn builds_history_entries_with_outcome_and_log_path() {
        let passed = DirectFlashResult {
            schema_version: 1,
            attempt_id: Some("pass".into()),
            engine: FlashEngine::MtkV5,
            verified: true,
            process_exit_code: 0,
            write_confirmation: WriteConfirmation::Confirmed,
            adb_reconnect: AdbReconnectStatus::Unauthorized,
            log_path: Some(PathBuf::from("C:\\logs\\pass.log")),
            output: String::new(),
            resolved_file: "scatter.txt".into(),
            port: Some(3),
            adb_serial: Some("DEV1".into()),
            adb_boot_completed: None,
            adb_build_id: None,
            mtk_flash_mode: None,
            mtk_fallback_reason: None,
        };
        let ok_entry = build_history_entry(
            "D:\\fw",
            "scatter.txt",
            FlashEngine::MtkV5,
            "COM3",
            None,
            Some(3),
            Ok(&passed),
        );
        assert_eq!(ok_entry.status, "passed");
        assert_eq!(
            ok_entry.outcome_kind.as_deref(),
            Some("written_unauthorized")
        );
        assert_eq!(
            ok_entry.adb_reconnect,
            Some(AdbReconnectStatus::Unauthorized)
        );

        let err_msg = "MediaTek PreLoader handshake failed (0xC0010001). No partitions written. Log: C:\\logs\\fail.log";
        let err_entry = build_history_entry(
            "D:\\fw",
            "scatter.txt",
            FlashEngine::MtkV5,
            "COM3",
            None,
            Some(3),
            Err(err_msg),
        );
        assert_eq!(err_entry.status, "failed");
        assert_eq!(err_entry.outcome_kind.as_deref(), Some("handshake_failed"));
        assert_eq!(
            err_entry.log_path,
            Some(PathBuf::from("C:\\logs\\fail.log"))
        );

        assert_eq!(
            classify_history_outcome_err("Extraction cancelled by user."),
            "cancelled"
        );
        assert_eq!(
            classify_history_outcome_err("Timed out after 120s waiting for a download COM port."),
            "port_not_detected"
        );
        assert_eq!(extract_log_path_from_error("No log here"), None);

        let correlated = build_history_entry(
            "D:\\fw",
            "scatter.txt",
            FlashEngine::MtkV5,
            "COM3",
            None,
            Some(3),
            Err("Timed out. Log: C:\\logs\\flash-12345-99.log"),
        );
        assert_eq!(correlated.id, "12345-99");
    }

    #[test]
    fn append_history_backs_up_corrupt_file_instead_of_silently_discarding() {
        let dir = std::env::temp_dir().join(format!(
            "spm-history-corrupt-{}-{}",
            std::process::id(),
            crate::flash_core::logs::next_log_seq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let history_path = dir.join("flash-history.json");
        std::fs::write(&history_path, b"{not-valid-json").unwrap();

        let entry = build_history_entry(
            "D:\\fw",
            "demo.pac",
            FlashEngine::Unisoc,
            "COM5",
            None,
            Some(5),
            Err("Failed. Log: C:\\logs\\flash-1.log"),
        );
        let (saved, warning) = super::append_history_to_inner(&history_path, entry).unwrap();
        assert_eq!(saved.len(), 1);
        assert!(warning.is_some());

        let backups: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            std::fs::read(backups[0].path()).unwrap(),
            b"{not-valid-json"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn append_history_does_not_wipe_on_io_error() {
        let dir = std::env::temp_dir().join(format!(
            "spm-history-io-{}-{}",
            std::process::id(),
            crate::flash_core::logs::next_log_seq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let history_path = dir.join("flash-history.json");
        std::fs::create_dir(&history_path).unwrap();

        let entry = build_history_entry(
            "D:\\fw",
            "demo.pac",
            FlashEngine::Unisoc,
            "COM5",
            None,
            Some(5),
            Err("Failed. Log: C:\\logs\\flash-1.log"),
        );
        assert!(super::append_history_to_inner(&history_path, entry).is_err());
        assert!(history_path.is_dir());
        let backups: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".corrupt-"))
            .collect();
        assert!(backups.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
