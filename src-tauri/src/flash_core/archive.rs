use std::fs::{self, File};
use std::path::{Path, PathBuf};

const MAX_ZIP_ENTRIES: usize = 512;
const MAX_ZIP_TOTAL_BYTES: u64 = 32 * 1024 * 1024 * 1024;
pub const TSD_HEADER_MAGIC: &[u8] = b"%TSD-Header-###%";

pub fn has_tsd_encryption_header(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut header = [0_u8; 16];
    matches!(file.read_exact(&mut header), Ok(()) if header == TSD_HEADER_MAGIC)
}

pub fn has_tsd_sidecar(target: &Path) -> bool {
    let mut os = target.as_os_str().to_os_string();
    os.push(".tsdebak");
    PathBuf::from(os).exists()
}

pub fn ensure_not_dlp_encrypted(path: &Path) -> Result<(), String> {
    if has_tsd_encryption_header(path) || has_tsd_sidecar(path) {
        return Err(
            "Firmware package is encrypted by endpoint DLP/TSD (%TSD-Header-###%). Use a plaintext release source or export plaintext via the authorized DLP workflow."
                .into(),
        );
    }
    Ok(())
}

pub fn zip_uncompressed_total_bytes(path: &Path) -> Result<u64, String> {
    ensure_not_dlp_encrypted(path)?;
    let file = File::open(path).map_err(|error| error.to_string())?;
    let mut archive =
        zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(|error| error.to_string())?;
    if archive.is_empty() {
        return Err("Firmware archive is empty.".into());
    }
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "Firmware archive has too many entries ({}; max {MAX_ZIP_ENTRIES}).",
            archive.len()
        ));
    }
    let mut total_bytes = 0_u64;
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|error| error.to_string())?;
        total_bytes = total_bytes
            .checked_add(entry.size())
            .ok_or("Firmware archive total size overflow.")?;
        if total_bytes > MAX_ZIP_TOTAL_BYTES {
            return Err("Firmware archive uncompressed size exceeds 32 GiB safety limit.".into());
        }
    }
    Ok(total_bytes)
}

pub fn extract_zip_safely(archive_path: &Path, dest: &Path) -> Result<(), String> {
    extract_zip_safely_with_progress(archive_path, dest, |_, _| {})
}

pub fn extract_zip_safely_with_progress<F>(
    archive_path: &Path,
    dest: &Path,
    on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64),
{
    let never_cancel = std::sync::atomic::AtomicBool::new(false);
    extract_zip_safely_cancellable(archive_path, dest, &never_cancel, on_progress)
}

pub fn extract_zip_safely_cancellable<F>(
    archive_path: &Path,
    dest: &Path,
    cancel: &std::sync::atomic::AtomicBool,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64),
{
    use std::io::{BufReader, Read, Write};
    use std::sync::{
        Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    };

    ensure_not_dlp_encrypted(archive_path)?;
    let file = File::open(archive_path).map_err(|error| error.to_string())?;
    let mut archive = zip::ZipArchive::new(BufReader::with_capacity(2 * 1024 * 1024, file))
        .map_err(|error| error.to_string())?;
    if archive.is_empty() {
        return Err("Firmware archive is empty.".into());
    }
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "Firmware archive has too many entries ({}; max {MAX_ZIP_ENTRIES}).",
            archive.len()
        ));
    }
    fs::create_dir_all(dest).map_err(|error| error.to_string())?;
    let mut total_bytes = 0_u64;
    let mut jobs: Vec<(usize, PathBuf, u64)> = Vec::new();
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|error| error.to_string())?;
        if entry
            .unix_mode()
            .is_some_and(|mode| (mode & 0o170000) == 0o120000)
        {
            return Err(format!(
                "Archive contains an unsupported symbolic link: {:?}",
                entry.name()
            ));
        }
        let Some(relative) = entry.enclosed_name() else {
            return Err(format!(
                "Archive entry has an unsafe path: {:?}",
                entry.name()
            ));
        };
        let entry_size = entry.size();
        total_bytes = total_bytes
            .checked_add(entry_size)
            .ok_or("Firmware archive total size overflow.")?;
        if total_bytes > MAX_ZIP_TOTAL_BYTES {
            return Err("Firmware archive uncompressed size exceeds 32 GiB safety limit.".into());
        }
        let target = dest.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&target).map_err(|error| error.to_string())?;
        } else {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            jobs.push((index, target, entry_size));
        }
    }

    fn copy_zip_entry(
        entry: &mut impl Read,
        target: &Path,
        entry_size: u64,
        buffer: &mut [u8],
        is_cancelled: impl Fn() -> bool,
        mut on_chunk: impl FnMut(u64),
    ) -> Result<(), String> {
        let mut out = File::create(target).map_err(|error| error.to_string())?;
        super::staging::preallocate_sequential_file(&out, entry_size);
        loop {
            if is_cancelled() {
                return Err("Extraction cancelled by user.".into());
            }
            let count = entry.read(buffer).map_err(|error| error.to_string())?;
            if count == 0 {
                break;
            }
            out.write_all(&buffer[..count])
                .map_err(|error| error.to_string())?;
            on_chunk(count as u64);
        }
        Ok(())
    }

    let low_perf_or_hdd = crate::host_perf::is_low_perf_or_hdd_for_path(dest);
    if jobs.len() <= 1 || low_perf_or_hdd {
        let mut extracted_bytes = 0_u64;
        let buf_len = if low_perf_or_hdd {
            512 * 1024
        } else {
            4 * 1024 * 1024
        };
        let mut buffer = vec![0_u8; buf_len];
        for (index, target, entry_size) in jobs {
            let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
            copy_zip_entry(
                &mut entry,
                &target,
                entry_size,
                &mut buffer,
                || cancel.load(Ordering::Relaxed),
                |chunk| {
                    extracted_bytes = extracted_bytes.saturating_add(chunk);
                    on_progress(extracted_bytes, total_bytes);
                },
            )?;
        }
        return Ok(());
    }

    jobs.sort_unstable_by_key(|a| std::cmp::Reverse(a.2));
    let worker_count = jobs.len().min(
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2)
            .clamp(1, 4),
    );
    let next_index = AtomicUsize::new(0);
    let aborted = AtomicBool::new(false);
    let first_error: Mutex<Option<String>> = Mutex::new(None);
    let (tx, rx) = mpsc::channel::<u64>();
    let jobs_ref = &jobs;

    std::thread::scope(|scope| {
        for _ in 0..worker_count {
            let tx = tx.clone();
            let next_ref = &next_index;
            let aborted_ref = &aborted;
            let error_ref = &first_error;
            scope.spawn(move || {
                let run: Result<(), String> = (|| {
                    let f = File::open(archive_path).map_err(|error| error.to_string())?;
                    let mut local_archive =
                        zip::ZipArchive::new(BufReader::with_capacity(1024 * 1024, f))
                            .map_err(|error| error.to_string())?;
                    let mut buffer = vec![0_u8; 2 * 1024 * 1024];
                    while !aborted_ref.load(Ordering::Relaxed) && !cancel.load(Ordering::Relaxed) {
                        let job_idx = next_ref.fetch_add(1, Ordering::Relaxed);
                        let Some((entry_index, target, entry_size)) = jobs_ref.get(job_idx) else {
                            break;
                        };
                        let mut entry = local_archive
                            .by_index(*entry_index)
                            .map_err(|error| error.to_string())?;
                        copy_zip_entry(
                            &mut entry,
                            target,
                            *entry_size,
                            &mut buffer,
                            || {
                                aborted_ref.load(Ordering::Relaxed)
                                    || cancel.load(Ordering::Relaxed)
                            },
                            |chunk| {
                                let _ = tx.send(chunk);
                            },
                        )?;
                    }
                    Ok(())
                })();
                if let Err(err) = run {
                    aborted_ref.store(true, Ordering::Relaxed);
                    if let Ok(mut guard) = error_ref.lock()
                        && guard.is_none()
                    {
                        *guard = Some(err);
                    }
                }
            });
        }
        drop(tx);
        let mut extracted_bytes = 0_u64;
        for delta in rx {
            extracted_bytes = extracted_bytes.saturating_add(delta);
            on_progress(extracted_bytes, total_bytes);
        }
    });

    if let Ok(mut guard) = first_error.lock()
        && let Some(err) = guard.take()
    {
        return Err(err);
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("Extraction cancelled by user.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::extract_zip_safely_with_progress;
    use std::fs::{self, File};
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    #[test]
    fn extracts_multi_entry_zip_in_parallel_with_monotonic_progress() {
        let base = std::env::temp_dir().join(format!("spm-zip-par-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let archive_path = base.join("firmware.zip");
        let dest = base.join("out");

        let boot_bytes = vec![0xAB_u8; 256 * 1024];
        let system_bytes = vec![0xCD_u8; 512 * 1024];
        let meta_bytes = b"product=demo\n".to_vec();
        {
            let f = File::create(&archive_path).unwrap();
            let mut writer = zip::ZipWriter::new(f);
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            writer.add_directory("images/", opts).unwrap();
            writer.start_file("images/boot.img", opts).unwrap();
            writer.write_all(&boot_bytes).unwrap();
            writer.start_file("images/system.img", opts).unwrap();
            writer.write_all(&system_bytes).unwrap();
            writer.start_file("meta.txt", opts).unwrap();
            writer.write_all(&meta_bytes).unwrap();
            writer.finish().unwrap();
        }

        let mut last_done = 0_u64;
        let mut final_total = 0_u64;
        extract_zip_safely_with_progress(&archive_path, &dest, |done, total| {
            assert!(done >= last_done);
            last_done = done;
            final_total = total;
        })
        .unwrap();

        let expected_total = (boot_bytes.len() + system_bytes.len() + meta_bytes.len()) as u64;
        assert_eq!(last_done, expected_total);
        assert_eq!(final_total, expected_total);
        assert_eq!(fs::read(dest.join("images/boot.img")).unwrap(), boot_bytes);
        assert_eq!(
            fs::read(dest.join("images/system.img")).unwrap(),
            system_bytes
        );
        assert_eq!(fs::read(dest.join("meta.txt")).unwrap(), meta_bytes);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn reads_zip_uncompressed_total_bytes_without_extracting() {
        let base = std::env::temp_dir().join(format!("spm-zip-size-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let archive_path = base.join("sizes.zip");
        {
            let f = File::create(&archive_path).unwrap();
            let mut writer = zip::ZipWriter::new(f);
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            writer.start_file("a.bin", opts).unwrap();
            writer.write_all(&vec![0_u8; 64 * 1024]).unwrap();
            writer.start_file("b.bin", opts).unwrap();
            writer.write_all(&vec![1_u8; 128 * 1024]).unwrap();
            writer.finish().unwrap();
        }
        let total = super::zip_uncompressed_total_bytes(&archive_path).unwrap();
        assert_eq!(total, (64 + 128) * 1024);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn detects_and_rejects_tsd_encrypted_header_and_sidecar() {
        let base = std::env::temp_dir().join(format!("spm-tsd-guard-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let encrypted = base.join("encrypted.zip");
        let mut payload = super::TSD_HEADER_MAGIC.to_vec();
        payload.extend_from_slice(&[0_u8; 64]);
        fs::write(&encrypted, &payload).unwrap();
        assert!(super::has_tsd_encryption_header(&encrypted));
        let err = super::zip_uncompressed_total_bytes(&encrypted).unwrap_err();
        assert!(err.contains("DLP/TSD"), "unexpected error: {err}");

        let plain = base.join("plain.zip");
        fs::write(&plain, b"PK\x03\x04plain").unwrap();
        assert!(!super::has_tsd_encryption_header(&plain));
        assert!(super::ensure_not_dlp_encrypted(&plain).is_ok());

        let sidecar = base.join("plain.zip.tsdebak");
        fs::write(&sidecar, b"PK\x03\x04bak").unwrap();
        assert!(super::has_tsd_sidecar(&plain));
        let sidecar_err = super::ensure_not_dlp_encrypted(&plain).unwrap_err();
        assert!(
            sidecar_err.contains("DLP/TSD"),
            "unexpected error: {sidecar_err}"
        );

        let _ = fs::remove_dir_all(&base);
    }
}
