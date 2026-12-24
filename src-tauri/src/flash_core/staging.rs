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

pub struct StagingDir {
    dir: PathBuf,
    lease: Option<cache::EntryLeaseGuard>,
}

impl StagingDir {
    pub fn create(cache_root: &Path) -> Result<Self, String> {
        let mut base = cache_root.join("direct-flash");
        if cfg!(windows) {
            let temp = std::env::temp_dir();
            if temp.as_os_str().len() < base.as_os_str().len() {
                base = temp
            }
            if let Ok(dir) = cache::resolve_cache_dir(&cache::load_cache_config())
                && dir.join(".spm-short-v1").is_file()
                && dir.as_os_str().len() < base.as_os_str().len()
            {
                base = dir;
            }
        }
        fs::create_dir_all(&base).map_err(|error| error.to_string())?;
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos();
        let dir = base.join(format!("spm-{:x}-{stamp:x}", std::process::id()));
        fs::create_dir(&dir).map_err(|error| error.to_string())?;
        Ok(Self { dir, lease: None })
    }

    pub fn path(&self) -> &Path {
        &self.dir
    }
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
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
        substage: None,
        action_required: None,
        current_partition: None,
        partition_percent: None,
        partition_index: None,
        partition_total: None,
    });
}

struct StagingProgress {
    started: Instant,
    done: u64,
    total: u64,
    last_percent: u8,
    last_tick: Instant,
}

impl StagingProgress {
    fn new(total: u64) -> Self {
        let now = Instant::now();
        Self {
            started: now,
            done: 0,
            total,
            last_percent: 255,
            last_tick: now,
        }
    }

    fn advance(
        &mut self,
        delta: u64,
        label: &str,
        on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
    ) {
        self.done = self.done.saturating_add(delta);
        let percent = self
            .done
            .saturating_mul(100)
            .checked_div(self.total)
            .map(|r| r.min(100) as u8)
            .unwrap_or(100);
        if (percent != self.last_percent && (percent.is_multiple_of(5) || percent == 100))
            || self.last_tick.elapsed() >= Duration::from_millis(500)
        {
            self.last_percent = percent;
            self.last_tick = Instant::now();
            let (bytes_per_sec, eta_seconds) =
                compute_transfer_stats(self.done, self.total, self.started);
            emit_transfer_event(
                on_progress,
                FlashStage::Staging,
                format!("Staging {label} ({percent}%)"),
                Some(percent),
                bytes_per_sec,
                eta_seconds,
            );
        }
    }
}

fn dir_total_bytes(source: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(source) else {
        return 0;
    };
    let mut total = 0_u64;
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            total = total.saturating_add(dir_total_bytes(&entry.path()));
        } else if kind.is_file()
            && let Ok(meta) = entry.metadata()
        {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

#[cfg(windows)]
pub(crate) fn preallocate_sequential_file(file: &File, total_bytes: u64) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ALLOCATION_INFO, FileAllocationInfo, SetFileInformationByHandle,
    };

    if total_bytes == 0 || total_bytes > i64::MAX as u64 {
        return;
    }
    let info = FILE_ALLOCATION_INFO {
        AllocationSize: total_bytes as i64,
    };
    unsafe {
        let _ = SetFileInformationByHandle(
            file.as_raw_handle(),
            FileAllocationInfo,
            (&raw const info).cast(),
            std::mem::size_of::<FILE_ALLOCATION_INFO>() as u32,
        );
    }
}

#[cfg(not(windows))]
pub(crate) fn preallocate_sequential_file(file: &File, total_bytes: u64) {
    let _ = file.set_len(total_bytes);
}

fn copy_file_tracked(
    source: &Path,
    dest: &Path,
    tracker: &mut StagingProgress,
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
    preallocate_sequential_file(&output, total);
    let mut buffer = vec![0_u8; 1024 * 1024];
    let mut copied = 0_u64;
    let label = source.file_name().unwrap_or_default().to_string_lossy();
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
        tracker.advance(count as u64, &label, on_progress);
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

pub fn copy_file_with_progress(
    source: &Path,
    dest: &Path,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(), String> {
    let total = fs::metadata(source).map(|m| m.len()).unwrap_or(0);
    let mut tracker = StagingProgress::new(total);
    copy_file_tracked(source, dest, &mut tracker, on_progress)
}

fn copy_dir_tree_tracked(
    source: &Path,
    dest: &Path,
    tracker: &mut StagingProgress,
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
            copy_dir_tree_tracked(&src_path, &dst_path, tracker, on_progress)?;
        } else if kind.is_file() {
            copy_file_tracked(&src_path, &dst_path, tracker, on_progress)?;
        }
    }
    Ok(())
}

pub fn copy_dir_tree(
    source: &Path,
    dest: &Path,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(), String> {
    let mut tracker = StagingProgress::new(dir_total_bytes(source));
    copy_dir_tree_tracked(source, dest, &mut tracker, on_progress)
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

fn compatibility_risk(path: &Path, engine: super::types::FlashEngine) -> bool {
    let text = path.to_string_lossy();
    let units = text.encode_utf16().count();
    match engine {
        super::types::FlashEngine::Fastboot => units >= 248,
        _ => units >= 220 || !text.is_ascii(),
    }
}

#[cfg(windows)]
fn short_name(path: &Path) -> Option<PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut output = vec![0u16; 32768];
    let len = unsafe { GetShortPathNameW(wide.as_ptr(), output.as_mut_ptr(), output.len() as u32) }
        as usize;
    if len == 0 || len >= output.len() {
        return None;
    }
    let candidate = PathBuf::from(std::ffi::OsString::from_wide(&output[..len]));
    (candidate != path && candidate.canonicalize().ok()? == path.canonicalize().ok()?)
        .then_some(candidate)
}

fn target_paths(root: &Path, resolved: &ResolvedFirmware) -> Vec<PathBuf> {
    if root.is_file() {
        return vec![root.to_owned()];
    }
    resolved
        .selected_file
        .iter()
        .map(|rel| root.join(rel))
        .chain(
            resolved
                .partitions
                .iter()
                .map(|image| root.join(&image.relative_path)),
        )
        .chain(std::iter::once(root.to_owned()))
        .collect()
}

pub fn execution_payload(
    resolved: &ResolvedFirmware,
    staging: &mut StagingDir,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<PathBuf, String> {
    let _input = cache::protect_path(&resolved.normalized_path);
    let local = prepare_local_payload(resolved, staging, on_progress)?;
    staging.lease = cache::protect_path(&local);
    if !cfg!(windows) {
        return Ok(local);
    }
    let engine = resolved.engine.ok_or("Missing flash engine.")?;
    let paths = target_paths(&local, resolved);
    if !paths.iter().any(|p| compatibility_risk(p, engine)) {
        return Ok(local);
    }
    let single = local.is_file();
    let package = if single {
        local.parent().ok_or("Missing firmware directory.")?
    } else {
        local.as_path()
    };
    #[cfg(windows)]
    let relative = if single {
        Path::new(local.file_name().ok_or("Missing firmware filename.")?)
    } else {
        Path::new("")
    };
    let fits = |root: &Path| {
        paths.iter().all(|p| {
            p.strip_prefix(package)
                .is_ok_and(|rel| root.join(rel).to_string_lossy().encode_utf16().count() < 260)
        })
    };
    let ready = |path: PathBuf, progress: &mut (dyn FnMut(FlashProgressEvent) + Send)| {
        emit_transfer_event(
            progress,
            FlashStage::Staging,
            "Short path ready.".into(),
            Some(100),
            None,
            None,
        );
        Ok(path)
    };
    #[cfg(windows)]
    if let Some(short) = short_name(package)
        && fits(&short)
        && !compatibility_risk(&short, engine)
    {
        return ready(
            if single { short.join(relative) } else { short },
            on_progress,
        );
    }
    let dest = staging.path().join("f");
    let standalone = single
        && matches!(
            engine,
            super::types::FlashEngine::Unisoc | super::types::FlashEngine::Fastboot
        );
    if !standalone && !fits(&dest) {
        return Err("Firmware path too long.".into());
    }
    if !single
        && staging
            .path()
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(package.canonicalize().map_err(|e| e.to_string())?)
    {
        return Err("Choose a staging directory outside the firmware package.".into());
    }
    #[cfg(windows)]
    if !standalone && std::os::windows::fs::symlink_dir(package, &dest).is_ok() {
        return ready(if single { dest.join(relative) } else { dest }, on_progress);
    }
    if single && !standalone {
        return if paths
            .iter()
            .any(|p| p.to_string_lossy().encode_utf16().count() >= 260)
        {
            Err("Firmware path too long.".into())
        } else {
            Ok(local)
        };
    }
    let bytes = if single {
        fs::metadata(&local).map_err(|e| e.to_string())?.len()
    } else {
        dir_total_bytes(&local)
    };
    if cache::available_disk_bytes(staging.path()).is_some_and(|free| free < bytes) {
        return Err("Insufficient space for short path staging.".into());
    }
    let result = if standalone {
        let file = dest.with_extension(if engine == super::types::FlashEngine::Unisoc {
            "pac"
        } else {
            "img"
        });
        copy_file_with_progress(&local, &file, on_progress)?;
        file
    } else {
        copy_dir_tree(&local, &dest, on_progress)?;
        dest
    };
    ready(result, on_progress)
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

    let cache_identity = if resolved.is_archive
        && cache_config.enabled
        && let Ok(meta) = fs::metadata(&resolved.normalized_path)
        && let Ok(modified) = meta.modified()
    {
        let size = meta.len();
        let nanos = modified
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64;
        let mtime_high = (nanos >> 32) as u32;
        let mtime_low = nanos as u32;
        let source_str = resolved.normalized_path.to_string_lossy().into_owned();
        let key = cache::compute_cache_key("extracted", &source_str, size, mtime_high, mtime_low);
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
        Some((key, source_str, size, modified, mtime_high, mtime_low))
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
        let required_extract_bytes = super::archive::zip_uncompressed_total_bytes(&local_root)
            .unwrap_or_else(|_| {
                fs::metadata(&local_root)
                    .map(|m| m.len().saturating_mul(2))
                    .unwrap_or(0)
            });
        if let Some((key, source_str, size, modified, mtime_high, mtime_low)) = cache_identity {
            let after = fs::metadata(&resolved.normalized_path).map_err(|e| e.to_string())?;
            if after.len() != size || after.modified().ok() != Some(modified) {
                return Err(
                    "Firmware archive changed during staging. Inspect and try again.".into(),
                );
            }
            cache::log_event(CacheLogEvent {
                schema_version: 1,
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
            let (root, partial_guard) = cache::prepare_partial_dir(&key, required_extract_bytes)?;
            let payload_dir = cache::payload_dir(&root, partial_guard.path());
            extract_with_progress(&local_root, &payload_dir, started, on_progress)?;
            if is_prepare_cancelled() {
                return Err("Staging cancelled by user.".into());
            }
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
        if required_extract_bytes > 0
            && let Some(avail) = cache::available_disk_bytes(staging.path())
            && avail < required_extract_bytes
        {
            return Err(format!(
                "Insufficient free disk space to extract firmware archive (need {required_extract_bytes} bytes, available {avail} bytes)."
            ));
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

#[cfg(test)]
mod tests {
    use super::{FlashStage, copy_dir_tree};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn checks_utf16_units_and_vendor_specific_path_risks() {
        use crate::flash_core::FlashEngine::*;
        use std::path::Path;
        assert!(!super::compatibility_risk(
            Path::new("D:/test/rom.pac"),
            Unisoc
        ));
        assert!(super::compatibility_risk(
            Path::new("D:/固件/rom.pac"),
            Unisoc
        ));
        assert!(!super::compatibility_risk(
            Path::new("D:/固件/image.img"),
            Fastboot
        ));
        assert!(super::compatibility_risk(
            Path::new(&"a".repeat(220)),
            MtkV6
        ));
        assert!(super::compatibility_risk(
            Path::new(&"🚀".repeat(124)),
            Fastboot
        ));
    }

    #[test]
    fn stages_directory_with_overall_progress_and_eta() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("spm-stage-eta-{}-{stamp}", std::process::id()));
        let src = root.join("src");
        let dst = root.join("dst");
        fs::create_dir_all(src.join("nested")).unwrap();
        fs::write(src.join("one.bin"), vec![1_u8; 4096]).unwrap();
        fs::write(src.join("nested/two.bin"), vec![2_u8; 8192]).unwrap();

        let mut events = Vec::new();
        copy_dir_tree(&src, &dst, &mut |event| events.push(event)).unwrap();

        assert!(events.iter().any(|e| e.stage == FlashStage::Staging));
        assert_eq!(events.last().and_then(|e| e.percent), Some(100));
        assert_eq!(fs::read(dst.join("one.bin")).unwrap(), vec![1_u8; 4096]);
        assert_eq!(
            fs::read(dst.join("nested/two.bin")).unwrap(),
            vec![2_u8; 8192]
        );
        let _ = fs::remove_dir_all(&root);
    }
}
