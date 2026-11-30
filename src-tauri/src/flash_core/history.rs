use std::fs;
use std::path::{Path, PathBuf};

use crate::self_test;

use super::types::FlashHistoryEntry;

const MAX_HISTORY_ENTRIES: usize = 100;

pub fn history_file_path() -> Result<PathBuf, String> {
    let dir = self_test::data_dir().map_err(|error| {
        error
            .message
            .unwrap_or_else(|| format!("Storage error: {}", error.code))
    })?;
    Ok(dir.join("flash-history.json"))
}

pub fn load_history_from(path: &Path) -> Result<Vec<FlashHistoryEntry>, String> {
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_slice(&bytes).map_err(|error| error.to_string())
}

pub fn append_history_to(
    path: &Path,
    entry: FlashHistoryEntry,
) -> Result<Vec<FlashHistoryEntry>, String> {
    let mut list = load_history_from(path).unwrap_or_default();
    list.insert(0, entry);
    list.truncate(MAX_HISTORY_ENTRIES);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_vec_pretty(&list).map_err(|error| error.to_string())?;
    fs::write(&tmp, json).map_err(|error| error.to_string())?;
    fs::rename(&tmp, path).map_err(|error| error.to_string())?;
    Ok(list)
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
