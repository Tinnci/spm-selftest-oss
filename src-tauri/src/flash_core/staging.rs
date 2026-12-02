use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::cache::{self, CacheEntry, CacheLogEvent};
use super::resolve::{extract_zip_safely_cancellable, is_remote_path};
use super::types::{FlashProgressEvent, FlashStage, ResolvedFirmware};

static PREPARE_CANCELLED: AtomicBool = AtomicBool::new(false);

pub fn reset_prepare_cancel() {
    PREPARE_CANCELLED.store(false, Ordering::SeqCst);
}

pub fn request_prepare_cancel() {
    PREPARE_CANCELLED.store(true, Ordering::SeqCst);
}

pub fn is_prepare_cancelled() -> bool {
    PREPARE_CANCELLED.load(Ordering::SeqCst)
}

pub struct StagingDir(PathBuf);

impl StagingDir {
    pub fn create(cache_root: &Path) -> Result<Self, String> {
        let base = cache_root.join("direct-flash");
        fs::create_dir_all(&base).map_err(|error| error.to_string())?;
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos();
        let dir = base.join(format!("{}-{stamp}", std::process::id()));
        fs::create_dir(&dir).map_err(|error| error.to_string())?;
        Ok(Self(dir))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn compute_transfer_stats(
    done: u64,
    total: u64,
    started: Instant,
) -> (Option<u64>, Option<u64>) {
    let elapsed = started.elapsed().as_secs_f64();
    if elapsed < 0.05 || done == 0 {
        return (None, None);
    }
    let rate = (done as f64 / elapsed).round() as u64;
    if rate == 0 {
        return (None, None);
    }
    let eta = if total > done {
        Some(((total - done) as f64 / rate as f64).round() as u64)
    } else {
        Some(0)
    };
    (Some(rate), eta)
}

pub fn emit_transfer_event(
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
    stage: FlashStage,
    message: String,
    percent: Option<u8>,
    bytes_per_sec: Option<u64>,
    eta_seconds: Option<u64>,
) {
    on_progress(FlashProgressEvent {
        stage,
        message,
        percent,
        log_line: None,
        target_id: None,
        target_index: None,
        target_total: None,
        bytes_per_sec,
        eta_seconds,
    });
}

pub fn copy_file_with_progress(
    source: &Path,
    dest: &Path,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let mut input = File::open(source)
        .map_err(|error| format!("Could not open {}: {error}", source.display()))?;
    let initial = input
        .metadata()
        .map_err(|error| format!("Could not inspect {}: {error}", source.display()))?;
    let total = initial.len();
    let initial_modified = initial.modified().ok();
    let mut output = File::create(dest)
        .map_err(|error| format!("Could not create {}: {error}", dest.display()))?;
    let _ = output.set_len(total);
    let mut buffer = vec![0_u8; 4 * 1024 * 1024];
    let mut copied = 0_u64;
    let mut last_percent = 255_u8;
    let started = Instant::now();
    loop {
        if is_prepare_cancelled() {
            return Err("Staging cancelled by user.".into());
        }
        let count = input.read(&mut buffer).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        output
            .write_all(&buffer[..count])
            .map_err(|error| error.to_string())?;
        copied += count as u64;
        if let Some(ratio) = copied.saturating_mul(100).checked_div(total) {
            let percent = ratio.min(100) as u8;
            if percent != last_percent && (percent.is_multiple_of(5) || percent == 100) {
                last_percent = percent;
                let (bytes_per_sec, eta_seconds) = compute_transfer_stats(copied, total, started);
                emit_transfer_event(
                    on_progress,
                    FlashStage::Staging,
                    format!("Staging {} ({percent}%)", source.display()),
                    Some(percent),
                    bytes_per_sec,
                    eta_seconds,
                );
            }
        }
    }
    output.flush().map_err(|error| error.to_string())?;
    let after = fs::metadata(source)
        .map_err(|error| format!("Could not verify {}: {error}", source.display()))?;
    if copied != total || after.len() != total || after.modified().ok() != initial_modified {
        return Err(format!(
            "{} changed or ended early during staging. Inspect and try again.",
            source.display()
        ));
    }
    Ok(())
}

pub fn copy_dir_tree(
    source: &Path,
    dest: &Path,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|error| error.to_string())?;
    for entry in fs::read_dir(source)
        .map_err(|error| format!("Could not list {}: {error}", source.display()))?
    {
        let entry = entry.map_err(|error| error.to_string())?;
        let kind = entry.file_type().map_err(|error| error.to_string())?;
        let src_path = entry.path();
        let dst_path = dest.join(entry.file_name());
        if kind.is_dir() {
            copy_dir_tree(&src_path, &dst_path, on_progress)?;
        } else if kind.is_file() {
            copy_file_with_progress(&src_path, &dst_path, on_progress)?;
        }
    }
    Ok(())
}

fn extract_with_progress(
    archive_path: &Path,
    dest: &Path,
    started: Instant,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(), String> {
    let mut last_pct = 255_u8;
    let mut last_tick = started;
    extract_zip_safely_cancellable(archive_path, dest, &PREPARE_CANCELLED, |done, total| {
        let pct = done
            .saturating_mul(100)
            .checked_div(total)
            .map(|r| r.min(100) as u8)
            .unwrap_or(0);
        if (pct != last_pct && (pct.is_multiple_of(5) || pct == 100))
            || last_tick.elapsed() >= Duration::from_millis(500)
        {
            last_pct = pct;
            last_tick = Instant::now();
            let (rate, eta) = compute_transfer_stats(done, total, started);
            emit_transfer_event(
                on_progress,
                FlashStage::Extracting,
                format!("Extracting firmware archive ({pct}%)…"),
                Some(pct),
                rate,
                eta,
            );
        }
    })
}

pub fn prepare_local_payload(
    resolved: &ResolvedFirmware,
    staging: &StagingDir,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<PathBuf, String> {
    let mut local_root = resolved.normalized_path.clone();
    let cache_config = cache::load_cache_config();
    let cached_archive =
        if resolved.is_archive && cache_config.enabled && !is_remote_path(&local_root) {
            cache::resolve_cache_dir(&cache_config)
                .ok()
                .and_then(|root| cache::lease_verified_download(&root, &local_root))
        } else {
            None
        };

    if resolved.needs_staging && cached_archive.is_none() {
        emit_transfer_event(
            on_progress,
            FlashStage::Staging,
            "Staging firmware locally…".into(),
            Some(0),
            None,
            None,
        );
        if resolved.normalized_path.is_file() {
            let file_name = resolved
                .normalized_path
                .file_name()
                .ok_or("Firmware file name is missing.")?;
            let target = staging.path().join("source").join(file_name);
            copy_file_with_progress(&resolved.normalized_path, &target, on_progress)?;
            local_root = target;
        } else {
            let target = staging.path().join("package");
            copy_dir_tree(&resolved.normalized_path, &target, on_progress)?;
            local_root = target;
        }
    }

    if resolved.is_archive {
        if cache_config.enabled
            && let Ok(meta) = fs::metadata(&local_root)
        {
            let size = meta.len();
            let nanos = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(0);
            let mtime_high = (nanos >> 32) as u32;
            let mtime_low = nanos as u32;
            let source_str = local_root.to_string_lossy().into_owned();
            let key =
                cache::compute_cache_key("extracted", &source_str, size, mtime_high, mtime_low);
            if let Some(hit) = cache::lookup_entry(&key)
                && hit.payload_path.is_dir()
            {
                emit_transfer_event(
                    on_progress,
                    FlashStage::Extracting,
                    "Using cached extracted firmware…".into(),
                    None,
                    None,
                    None,
                );
                return Ok(hit.payload_path);
            }
            cache::log_event(CacheLogEvent {
                timestamp: cache::now_iso(),
                event: "cache_miss".into(),
                key: Some(key.clone()),
                source_path: Some(source_str.clone()),
                bytes: Some(size),
                duration_ms: None,
                sha256: None,
                detail: Some("extracted".into()),
            });
            emit_transfer_event(
                on_progress,
                FlashStage::Extracting,
                "Extracting firmware archive…".into(),
                None,
                None,
                None,
            );
            let started = Instant::now();
            let _input_lease = cache::protect_path(&local_root);
            let (root, partial_guard) = cache::prepare_partial_dir(&key, size.saturating_mul(2))?;
            let payload_dir = partial_guard.path().join("payload");
            extract_with_progress(&local_root, &payload_dir, started, on_progress)?;
            let cached_bytes = cache::dir_size_bytes(&payload_dir);
            let file_name = local_root
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("archive.zip")
                .to_owned();
            let now = cache::now_iso();
            let committed = cache::commit_entry(
                &root,
                partial_guard.path(),
                CacheEntry {
                    key,
                    kind: "extracted".into(),
                    source_path: source_str,
                    file_name,
                    payload_path: payload_dir,
                    source_size: size,
                    source_mtime_high: mtime_high,
                    source_mtime_low: mtime_low,
                    cached_bytes,
                    sha256: None,
                    verified: true,
                    pinned: false,
                    created_at: now.clone(),
                    last_used_at: now,
                    hits: 0,
                },
                started.elapsed().as_millis() as u64,
            )?;
            return Ok(committed.payload_path);
        }
        emit_transfer_event(
            on_progress,
            FlashStage::Extracting,
            "Extracting firmware archive…".into(),
            None,
            None,
            None,
        );
        let extracted = staging.path().join("extracted");
        extract_with_progress(&local_root, &extracted, Instant::now(), on_progress)?;
        local_root = extracted;
    }

    Ok(local_root)
}
