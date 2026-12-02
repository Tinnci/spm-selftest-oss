use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::self_test;

const MAX_LOG_MESSAGE_CHARS: usize = 4096;

static APP_LOG_LOCK: Mutex<()> = Mutex::new(());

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogOverview {
    pub config: LogConfig,
    pub app_log_path: String,
    pub app_log_bytes: u64,
    pub flash_log_dir: String,
    pub flash_log_count: usize,
    pub flash_log_bytes: u64,
}

pub fn log_config_path() -> Result<PathBuf, String> {
    let dir = self_test::data_dir().map_err(|error| {
        error
            .message
            .unwrap_or_else(|| format!("Storage error: {}", error.code))
    })?;
    Ok(dir.join("log-config.json"))
}

pub fn load_log_config_from(path: &Path) -> LogConfig {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<LogConfig>(&bytes).ok())
        .map(LogConfig::clamped)
        .unwrap_or_default()
}

pub fn load_log_config() -> LogConfig {
    log_config_path()
        .map(|path| load_log_config_from(&path))
        .unwrap_or_default()
}

pub fn save_log_config_to(path: &Path, config: LogConfig) -> Result<LogConfig, String> {
    let clamped = config.clamped();
    let json = serde_json::to_vec_pretty(&clamped).map_err(|error| error.to_string())?;
    self_test::write_atomic(path, &json).map_err(|error| error.message.unwrap_or(error.code))?;
    Ok(clamped)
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

fn sanitize_message(message: &str) -> String {
    let cleaned: String = message
        .chars()
        .map(|ch| if ch == '\r' || ch == '\n' { ' ' } else { ch })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.chars().count() <= MAX_LOG_MESSAGE_CHARS {
        trimmed.to_owned()
    } else {
        let mut truncated: String = trimmed.chars().take(MAX_LOG_MESSAGE_CHARS).collect();
        truncated.push('…');
        truncated
    }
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
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    if let Ok(meta) = fs::metadata(path)
        && meta.len() >= max_bytes
    {
        let backup = path.with_extension("log.1");
        let _ = fs::remove_file(&backup);
        fs::rename(path, &backup).map_err(|error| error.to_string())?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| error.to_string())?;
    let level_upper = level.trim().to_ascii_uppercase();
    let level_label = if level_upper.is_empty() {
        "INFO"
    } else {
        level_upper.as_str()
    };
    let scope_clean = sanitize_message(scope);
    let msg_clean = sanitize_message(message);
    writeln!(
        file,
        "[{}] [{}] [{}] {}",
        chrono::Utc::now().to_rfc3339(),
        level_label,
        if scope_clean.is_empty() {
            "app"
        } else {
            scope_clean.as_str()
        },
        msg_clean
    )
    .map_err(|error| error.to_string())
}

pub fn append_log_to(path: &Path, level: &str, scope: &str, message: &str) -> Result<(), String> {
    let max_bytes = load_log_config().max_app_log_mb.saturating_mul(1024 * 1024);
    append_log_to_with_limit(path, level, scope, message, max_bytes)
}

pub fn log_event(level: &str, scope: &str, message: &str) {
    if let Ok(path) = app_log_file_path() {
        let _ = append_log_to(&path, level, scope, message);
    }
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

pub fn log_overview(cache_root: &Path) -> Result<LogOverview, String> {
    let config = load_log_config();
    let app_log_path = ensure_app_log_file()?;
    let app_log_bytes = fs::metadata(&app_log_path).map(|m| m.len()).unwrap_or(0);
    let flash_dir = cache_root.join("direct-flash-logs");
    fs::create_dir_all(&flash_dir).map_err(|error| error.to_string())?;
    let mut flash_log_count = 0usize;
    let mut flash_log_bytes = 0u64;
    if let Ok(entries) = fs::read_dir(&flash_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file()
                && path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|name| name.starts_with("flash-") && name.ends_with(".log"))
            {
                flash_log_count += 1;
                flash_log_bytes =
                    flash_log_bytes.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
            }
        }
    }
    Ok(LogOverview {
        config,
        app_log_path,
        app_log_bytes,
        flash_log_dir: flash_dir.to_string_lossy().into_owned(),
        flash_log_count,
        flash_log_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::{LogConfig, append_log_to_with_limit, load_log_config_from, save_log_config_to};

    #[test]
    fn formats_sanitizes_and_rotates_app_log() {
        let dir = std::env::temp_dir().join(format!(
            "spm-app-log-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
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
    fn clamps_and_round_trips_log_config() {
        let dir = std::env::temp_dir().join(format!(
            "spm-log-cfg-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let cfg_path = dir.join("log-config.json");

        let saved = save_log_config_to(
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

        let loaded = load_log_config_from(&cfg_path);
        assert_eq!(loaded, saved);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
