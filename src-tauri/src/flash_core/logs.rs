use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub fn append_flash_log_lines(log_path: &Path, lines: &[String]) {
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(log_path) {
        for line in lines {
            let _ = writeln!(file, "{line}");
        }
    }
}

pub fn prune_flash_logs_with_limits(
    log_dir: &Path,
    protected: &std::collections::HashSet<PathBuf>,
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
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.starts_with("flash-") || !name.ends_with(".log") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified = meta.modified().unwrap_or(UNIX_EPOCH);
        files.push((path, modified, meta.len()));
    }
    files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));

    let now = SystemTime::now();
    let mut kept_count = 0usize;
    let mut kept_bytes = 0u64;
    let mut deleted = 0usize;

    for (path, modified, len) in files {
        if protected.contains(&path) {
            kept_count += 1;
            kept_bytes = kept_bytes.saturating_add(len);
            continue;
        }
        let too_old = now
            .duration_since(modified)
            .map(|age| age > max_age)
            .unwrap_or(false);
        let too_many = kept_count >= max_files;
        let too_big = kept_bytes.saturating_add(len) > max_bytes;
        if too_old || too_many || too_big {
            if fs::remove_file(&path).is_ok() {
                deleted += 1;
            }
        } else {
            kept_count += 1;
            kept_bytes = kept_bytes.saturating_add(len);
        }
    }
    deleted
}

pub fn prune_flash_logs(cache_root: &Path) -> usize {
    let cfg = crate::app_log::load_log_config();
    let protected: std::collections::HashSet<PathBuf> = super::history::load_history()
        .unwrap_or_default()
        .into_iter()
        .take(20)
        .filter_map(|entry| entry.log_path)
        .collect();
    prune_flash_logs_with_limits(
        &cache_root.join("direct-flash-logs"),
        &protected,
        cfg.max_flash_log_files,
        Duration::from_secs(cfg.max_flash_log_days.saturating_mul(24 * 60 * 60)),
        cfg.max_flash_log_mb.saturating_mul(1024 * 1024),
    )
}

#[cfg(test)]
mod tests {
    use super::{append_flash_log_lines, prune_flash_logs_with_limits};

    #[test]
    fn append_flash_log_lines_preserves_header_and_footer() {
        let dir = std::env::temp_dir().join(format!(
            "spm-flash-log-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let log_path = dir.join("flash-test.log");

        append_flash_log_lines(
            &log_path,
            &[
                "=== SPM Self-Test Direct Flash Log ===".into(),
                "engine: MtkV5".into(),
            ],
        );
        append_flash_log_lines(
            &log_path,
            &["=== Flash Failed ===".into(), "error: timeout".into()],
        );

        let contents = std::fs::read_to_string(&log_path).unwrap();
        assert!(contents.contains("=== SPM Self-Test Direct Flash Log ==="));
        assert!(contents.contains("engine: MtkV5"));
        assert!(contents.contains("=== Flash Failed ==="));
        assert!(contents.contains("error: timeout"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prunes_flash_logs_by_count_size_and_respects_protected_paths() {
        let dir = std::env::temp_dir().join(format!(
            "spm-prune-logs-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let p1 = dir.join("flash-001-1.log");
        let p2 = dir.join("flash-002-1.log");
        let p3 = dir.join("flash-003-1.log");
        let p4 = dir.join("flash-004-1.log");
        let unrelated = dir.join("notes.txt");

        std::fs::write(&p1, "1234567890").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(15));
        std::fs::write(&p2, "1234567890").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(15));
        std::fs::write(&p3, "1234567890").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(15));
        std::fs::write(&p4, "1234567890").unwrap();
        std::fs::write(&unrelated, "keep me").unwrap();

        let mut protected = std::collections::HashSet::new();
        protected.insert(p1.clone());

        let deleted = prune_flash_logs_with_limits(
            &dir,
            &protected,
            2,
            std::time::Duration::from_secs(3600),
            100,
        );
        assert_eq!(deleted, 1);
        assert!(p4.is_file());
        assert!(p3.is_file());
        assert!(!p2.is_file());
        assert!(p1.is_file());
        assert!(unrelated.is_file());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
