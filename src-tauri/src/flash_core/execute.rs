use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::{self_test, soc};

use super::cache::{self, CacheEntry, CacheLogEvent};
use super::ports::{list_com_ports, wait_for_com_port};
use super::resolve::{
    DYNAMIC_PARTITIONS, FASTBOOT_PARTITIONS, V5OptionIniGuard, extract_zip_safely_cancellable,
    find_mtk_companion_files, is_remote_path, is_token, normalize_path, parse_scatter_summary,
    resolve_adb, resolve_fastboot, resolve_vendor_engine, resolve_version, rewrite_v6_port,
    small_text_file, stage_research_tool, v5_config, v6_rebase_paths, v6_reboot,
    validate_fastboot_images, validate_scatter_images, validate_v6, verify_pac_full,
};
use super::types::{
    AdbReconnectStatus, BatchTargetOutcome, BatchTargetSpec, DirectFlashBatchOptions,
    DirectFlashBatchResult, DirectFlashOptions, DirectFlashResult, FlashEngine, FlashProgressEvent,
    FlashStage, ResolvedFirmware, WriteConfirmation,
};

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

#[derive(Debug, Clone)]
struct BootloaderState {
    product: String,
    unlocked: bool,
    userspace: bool,
}

struct StagingDir(PathBuf);

impl StagingDir {
    fn create(cache_root: &Path) -> Result<Self, String> {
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

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn compute_transfer_stats(done: u64, total: u64, started: Instant) -> (Option<u64>, Option<u64>) {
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

fn emit_transfer_event(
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

fn emit_event(
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
    stage: FlashStage,
    message: String,
    percent: Option<u8>,
    log_line: Option<String>,
    ctx: Option<(&str, usize, usize)>,
) {
    on_progress(FlashProgressEvent {
        stage,
        message,
        percent,
        log_line,
        target_id: ctx.map(|(id, _, _)| id.to_owned()),
        target_index: ctx.map(|(_, idx, _)| idx),
        target_total: ctx.map(|(_, _, total)| total),
        bytes_per_sec: None,
        eta_seconds: None,
    });
}

fn run_capture(program: &Path, args: &[&OsStr]) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let output = cmd
        .output()
        .map_err(|error| format!("Failed to start {}: {error}", program.display()))?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
    .trim()
    .to_owned();
    if output.status.success() {
        Ok(text)
    } else if text.is_empty() {
        Err(format!(
            "{} exited with {}",
            program.display(),
            output.status
        ))
    } else {
        Err(text)
    }
}

fn adb_vendor_sync(adb: &Path, serial: &str) -> Result<String, String> {
    let raw = run_capture(
        adb,
        &[
            OsStr::new("-s"),
            OsStr::new(serial),
            OsStr::new("shell"),
            OsStr::new("getprop"),
        ],
    )?;
    Ok(soc::from_props(&self_test::parse_getprop_map(&raw)).0)
}

fn probe_adb_boot_and_build(adb: &Path, serial: &str) -> (Option<bool>, Option<String>) {
    let Ok(raw) = run_capture(
        adb,
        &[
            OsStr::new("-s"),
            OsStr::new(serial),
            OsStr::new("shell"),
            OsStr::new("getprop"),
        ],
    ) else {
        return (None, None);
    };
    let props = self_test::parse_getprop_map(&raw);
    let boot_completed = props
        .get("sys.boot_completed")
        .map(|value| value.trim() == "1");
    let build_id = props
        .get("ro.build.display.id")
        .or_else(|| props.get("ro.build.id"))
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    (boot_completed, build_id)
}

fn fastboot_devices_sync(fastboot: &Path) -> Result<Vec<String>, String> {
    let raw = run_capture(fastboot, &[OsStr::new("devices")])?;
    Ok(raw
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let serial = fields.next()?;
            (fields.next() == Some("fastboot") && is_token(serial)).then(|| serial.to_owned())
        })
        .collect())
}

fn parse_fastboot_var<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
    raw.lines().find_map(|line| {
        let line = line.trim();
        let (key, value) = line
            .strip_prefix("(bootloader) ")
            .unwrap_or(line)
            .split_once(':')?;
        (key == name).then(|| value.trim())
    })
}

fn fastboot_getvar_sync(fastboot: &Path, serial: &str, name: &str) -> Result<String, String> {
    let raw = run_capture(
        fastboot,
        &[
            OsStr::new("-s"),
            OsStr::new(serial),
            OsStr::new("getvar"),
            OsStr::new(name),
        ],
    )?;
    parse_fastboot_var(&raw, name)
        .map(str::to_owned)
        .ok_or_else(|| format!("Device did not report {name}."))
}

fn fastboot_probe_sync(fastboot: &Path, serial: &str) -> Result<BootloaderState, String> {
    if !is_token(serial) {
        return Err("Invalid Fastboot serial.".into());
    }
    let product = fastboot_getvar_sync(fastboot, serial, "product")?;
    let unlocked = fastboot_getvar_sync(fastboot, serial, "unlocked");
    let userspace = fastboot_getvar_sync(fastboot, serial, "is-userspace");
    Ok(BootloaderState {
        product,
        unlocked: unlocked.is_ok_and(|value| value == "yes"),
        userspace: userspace.is_ok_and(|value| value == "yes"),
    })
}

fn wait_for_fastboot_serial(
    fastboot: &Path,
    expected_serial: Option<&str>,
    timeout: Duration,
) -> Result<String, String> {
    let deadline = Instant::now() + timeout;
    loop {
        let found = fastboot_devices_sync(fastboot)?;
        if let Some(serial) = expected_serial {
            if found.iter().any(|item| item == serial) {
                return Ok(serial.to_owned());
            }
        } else if found.len() == 1 {
            return Ok(found[0].clone());
        } else if found.len() > 1 {
            return Err(format!(
                "Multiple Fastboot devices connected ({}); select a specific target.",
                found.join(", ")
            ));
        }
        if Instant::now() >= deadline {
            return Err("Timed out waiting for Fastboot device.".into());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn copy_file_with_progress(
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

fn copy_dir_tree(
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

pub fn parse_vendor_progress_percent(line: &str) -> Option<u8> {
    let bytes = line.as_bytes();
    let lower = line.to_ascii_lowercase();
    let trimmed = lower.trim();
    let is_standalone_pct = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed)
        .strip_suffix('%')
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()));
    let has_keyword = is_standalone_pct
        || lower.contains("download")
        || lower.contains("flash")
        || lower.contains("write")
        || lower.contains("writing")
        || lower.contains("progress")
        || lower.contains("send")
        || lower.contains("verify")
        || lower.contains("erase")
        || lower.contains("readback");
    if !has_keyword {
        return None;
    }
    for (idx, &ch) in bytes.iter().enumerate() {
        if ch != b'%' || idx == 0 {
            continue;
        }
        let mut start = idx;
        while start > 0 && bytes[start - 1].is_ascii_digit() {
            start -= 1;
        }
        if start == idx {
            continue;
        }
        if start > 0 && (bytes[start - 1] == b'.' || bytes[start - 1].is_ascii_alphanumeric()) {
            continue;
        }
        if let Ok(val) = line[start..idx].parse::<u16>()
            && val <= 100
        {
            return Some(val as u8);
        }
    }
    None
}

pub fn vendor_exit_warning(exit_code: i32) -> Option<String> {
    (exit_code != 0).then(|| {
        format!(
            "Vendor write confirmed, but the tool exited abnormally (0x{:08X}).",
            exit_code as u32
        )
    })
}

fn append_flash_log_lines(log_path: &Path, lines: &[String]) {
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

fn run_vendor_streaming(
    exe: &Path,
    args: &[OsString],
    engine: FlashEngine,
    log_path: &Path,
    ctx: Option<(&str, usize, usize)>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(i32, bool, String), String> {
    let args_display = args
        .iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join(" ");
    append_flash_log_lines(
        log_path,
        &[
            "--- vendor command ---".into(),
            format!("exe: {}", exe.display()),
            format!("args: {args_display}"),
            "--- vendor output ---".into(),
        ],
    );
    let start_offset = fs::metadata(log_path).map(|m| m.len()).unwrap_or(0);
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .map_err(|error| error.to_string())?;
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .current_dir(exe.parent().ok_or("Missing vendor tool directory.")?)
        .stdin(Stdio::null())
        .stdout(Stdio::from(
            log.try_clone().map_err(|error| error.to_string())?,
        ))
        .stderr(Stdio::from(log));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().map_err(|error| error.to_string())?;
    let mut reader_file = File::open(log_path).map_err(|error| error.to_string())?;
    reader_file
        .seek(SeekFrom::Start(start_offset))
        .map_err(|error| error.to_string())?;
    let mut reader = BufReader::new(reader_file);
    let mut parser = super::vendor_parser::VendorStreamParser::new(engine);
    let mut line = Vec::new();
    let mut complete = Vec::new();
    let mut tail = Vec::new();
    loop {
        let status = child.try_wait().map_err(|error| error.to_string())?;
        while reader
            .read_until(b'\n', &mut line)
            .map_err(|error| error.to_string())?
            > 0
            || (status.is_some() && !complete.is_empty())
        {
            complete.append(&mut line);
            if !complete.ends_with(b"\n") && status.is_none() {
                break;
            }
            let text = String::from_utf8_lossy(&complete).trim().to_owned();
            if !text.is_empty() {
                let parsed = parser.observe(&text);
                if tail.len() >= 40 {
                    tail.remove(0);
                }
                tail.push(text.clone());
                let (stage, message, percent) = match parsed {
                    Some(update) => (update.stage, update.message, update.percent),
                    None => parser.current_event(),
                };
                emit_event(on_progress, stage, message, percent, Some(text), ctx);
            }
            complete.clear();
        }
        if let Some(status) = status {
            let (exit_code, verified) = parser.complete(status, log_path)?;
            if let Some(warning) = vendor_exit_warning(exit_code) {
                tail.push(warning);
            }
            return Ok((exit_code, verified, tail.join("\n")));
        }
        std::thread::sleep(Duration::from_millis(350));
    }
}

fn select_adb_device_by_state(
    devices: &[self_test::AdbDevice],
    target_state: &str,
    expected_serial: Option<&str>,
) -> Option<String> {
    let matched: Vec<&str> = devices
        .iter()
        .filter(|dev| dev.state == target_state && is_token(&dev.serial))
        .map(|dev| dev.serial.as_str())
        .collect();
    if let Some(expected) = expected_serial.map(str::trim).filter(|s| !s.is_empty()) {
        return matched
            .into_iter()
            .find(|serial| *serial == expected)
            .map(str::to_owned);
    }
    if matched.len() == 1 {
        return Some(matched[0].to_owned());
    }
    None
}

fn select_reconnected_adb_device(
    devices: &[self_test::AdbDevice],
    expected_serial: Option<&str>,
) -> Option<String> {
    select_adb_device_by_state(devices, "device", expected_serial)
}

fn select_unauthorized_adb_device(
    devices: &[self_test::AdbDevice],
    expected_serial: Option<&str>,
) -> Option<String> {
    select_adb_device_by_state(devices, "unauthorized", expected_serial)
}

enum AdbWaitOutcome {
    Connected(String),
    Unauthorized(String),
    TimedOut(String),
}

fn wait_for_adb_device(
    adb: &Path,
    expected_serial: Option<&str>,
    timeout: Duration,
    ctx: Option<(&str, usize, usize)>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> AdbWaitOutcome {
    let deadline = Instant::now() + timeout;
    let mut last_unauthorized: Option<String> = None;
    let mut notified_unauthorized = false;
    loop {
        if let Ok(raw) = run_capture(adb, &[OsStr::new("devices"), OsStr::new("-l")]) {
            let devices = self_test::parse_adb_devices(&raw);
            if let Some(serial) = select_reconnected_adb_device(&devices, expected_serial) {
                return AdbWaitOutcome::Connected(serial);
            }
            if let Some(serial) = select_unauthorized_adb_device(&devices, expected_serial) {
                if !notified_unauthorized {
                    emit_event(
                        on_progress,
                        FlashStage::WaitingAdb,
                        format!(
                            "ADB device {serial} detected (unauthorized) — approve USB debugging prompt on phone…"
                        ),
                        None,
                        None,
                        ctx,
                    );
                    notified_unauthorized = true;
                }
                last_unauthorized = Some(serial);
            }
        }
        if Instant::now() >= deadline {
            if let Some(serial) = last_unauthorized {
                return AdbWaitOutcome::Unauthorized(serial);
            }
            return AdbWaitOutcome::TimedOut(
                match expected_serial.map(str::trim).filter(|s| !s.is_empty()) {
                    Some(expected) => format!(
                        "Timed out after {}s waiting for ADB device {expected} after flashing.",
                        timeout.as_secs()
                    ),
                    None => format!(
                        "Timed out after {}s waiting for ADB device after flashing.",
                        timeout.as_secs()
                    ),
                },
            );
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

struct TargetExecutionParams<'a> {
    cache_root: &'a Path,
    desktop_dir: Option<&'a Path>,
    adb_serial: Option<&'a str>,
    fastboot_serial: Option<&'a str>,
    port: Option<u16>,
    expected_product: Option<&'a str>,
    partition: Option<&'a str>,
    da_path: Option<&'a str>,
    auth_path: Option<&'a str>,
    reset: bool,
    wait_adb: bool,
    port_timeout_secs: Option<u64>,
    mtk_reboot_mode: Option<&'a str>,
    ctx: Option<(&'a str, usize, usize)>,
}

fn reboot_mtk_adb_for_download(
    adb_serial: &str,
    mtk_reboot_mode: Option<&str>,
    ctx: Option<(&str, usize, usize)>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<bool, String> {
    if mtk_reboot_mode == Some("manual") {
        return Ok(false);
    }
    let adb = resolve_adb().ok_or("ADB was not found.")?;
    let vendor = adb_vendor_sync(&adb, adb_serial)?;
    if vendor != soc::MEDIATEK {
        return Err(format!(
            "ADB device {adb_serial} reported SoC '{vendor}', expected MediaTek."
        ));
    }
    let use_download = mtk_reboot_mode == Some("download");
    emit_event(
        on_progress,
        FlashStage::Rebooting,
        if use_download {
            format!("Rebooting {adb_serial} to MediaTek download mode (`adb reboot download`)…")
        } else {
            format!("Rebooting {adb_serial} to trigger MediaTek PreLoader VCOM mode…")
        },
        None,
        None,
        ctx,
    );
    if use_download {
        run_capture(
            &adb,
            &[
                OsStr::new("-s"),
                OsStr::new(adb_serial),
                OsStr::new("reboot"),
                OsStr::new("download"),
            ],
        )?;
    } else {
        run_capture(
            &adb,
            &[
                OsStr::new("-s"),
                OsStr::new(adb_serial),
                OsStr::new("reboot"),
            ],
        )?;
    }
    Ok(true)
}

fn prepare_local_payload(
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
        emit_event(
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
                emit_event(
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
            emit_event(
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
            let mut last_pct = 255_u8;
            let mut last_tick = started;
            extract_zip_safely_cancellable(
                &local_root,
                &payload_dir,
                &PREPARE_CANCELLED,
                |done, total| {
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
                },
            )?;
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
        emit_event(
            on_progress,
            FlashStage::Extracting,
            "Extracting firmware archive…".into(),
            None,
            None,
            None,
        );
        let extracted = staging.path().join("extracted");
        let extract_started = Instant::now();
        let mut last_pct = 255_u8;
        let mut last_tick = extract_started;
        extract_zip_safely_cancellable(
            &local_root,
            &extracted,
            &PREPARE_CANCELLED,
            |done, total| {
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
                    let (rate, eta) = compute_transfer_stats(done, total, extract_started);
                    emit_transfer_event(
                        on_progress,
                        FlashStage::Extracting,
                        format!("Extracting firmware archive ({pct}%)…"),
                        Some(pct),
                        rate,
                        eta,
                    );
                }
            },
        )?;
        local_root = extracted;
    }

    Ok(local_root)
}

fn execute_target_with_payload(
    resolved: &ResolvedFirmware,
    engine: FlashEngine,
    local_root: &Path,
    staging: &StagingDir,
    params: TargetExecutionParams<'_>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<DirectFlashResult, String> {
    let started_at = Instant::now();
    let cache_root = params.cache_root;
    let desktop_dir = params.desktop_dir;
    let log_dir = cache_root.join("direct-flash-logs");
    fs::create_dir_all(&log_dir).map_err(|error| error.to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis();
    let suffix = params
        .ctx
        .map(|(_, idx, _)| format!("-t{idx}"))
        .unwrap_or_default();
    let attempt_id = format!("{stamp}-{}{suffix}", std::process::id());
    let log_path = log_dir.join(format!("flash-{attempt_id}.log"));

    let mut used_port: Option<u16> = params.port;
    let resolved_label = resolved
        .selected_file
        .clone()
        .unwrap_or_else(|| resolved.input_path.clone());

    crate::app_log::log_event(
        "INFO",
        "flash",
        &format!(
            "start attempt={attempt_id} engine={engine:?} file={resolved_label} port={}",
            params
                .port
                .map(|p| format!("COM{p}"))
                .unwrap_or_else(|| "auto".into())
        ),
    );

    append_flash_log_lines(
        &log_path,
        &[
            "=== SPM Self-Test Direct Flash Log ===".into(),
            format!("attempt_id: {attempt_id}"),
            format!("timestamp: {}", chrono::Utc::now().to_rfc3339()),
            format!("app_version: {}", env!("CARGO_PKG_VERSION")),
            format!("pid: {}", std::process::id()),
            format!("engine: {engine:?}"),
            format!("input_path: {}", resolved.input_path),
            format!("resolved_file: {resolved_label}"),
            format!(
                "requested_port: {}",
                params
                    .port
                    .map(|p| format!("COM{p}"))
                    .unwrap_or_else(|| "auto".into())
            ),
            format!("adb_serial: {}", params.adb_serial.unwrap_or("none")),
            format!(
                "fastboot_serial: {}",
                params.fastboot_serial.unwrap_or("none")
            ),
            format!("reset: {}", params.reset),
            format!("wait_adb: {}", params.wait_adb),
            format!(
                "mtk_reboot_mode: {}",
                params.mtk_reboot_mode.unwrap_or("default")
            ),
        ],
    );

    let run_result: Result<(i32, bool, String), String> = (|| {
        Ok(match engine {
            FlashEngine::Unisoc => {
                let pac_path = if local_root.is_file() {
                    local_root.to_path_buf()
                } else {
                    let rel = resolved
                        .selected_file
                        .as_deref()
                        .ok_or("Missing PAC file path.")?;
                    local_root.join(rel)
                };
                emit_event(
                    on_progress,
                    FlashStage::Verifying,
                    "Verifying PAC checksums…".into(),
                    None,
                    None,
                    params.ctx,
                );
                let _ = verify_pac_full(&pac_path)?;
                let exe = resolve_vendor_engine(FlashEngine::Unisoc, desktop_dir)
                    .ok_or("CmdDloader.exe was not found.")?;
                let runtime = staging.path().join(format!("research-tool{}", suffix));
                let staged_exe = stage_research_tool(&exe, &runtime, params.reset)?;

                let port = match params.port {
                    Some(port) if port > 0 => port,
                    _ => {
                        let baseline = list_com_ports();
                        let mut prefer_new = false;
                        if let Some(serial) =
                            params.adb_serial.map(str::trim).filter(|s| !s.is_empty())
                        {
                            let adb = resolve_adb().ok_or("ADB was not found.")?;
                            let vendor = adb_vendor_sync(&adb, serial)?;
                            if vendor != soc::UNISOC {
                                return Err(format!(
                                    "ADB device {serial} reported SoC '{vendor}', expected Unisoc."
                                ));
                            }
                            emit_event(
                                on_progress,
                                FlashStage::Rebooting,
                                format!("Rebooting {serial} to UNISOC download mode…"),
                                None,
                                None,
                                params.ctx,
                            );
                            run_capture(
                                &adb,
                                &[
                                    OsStr::new("-s"),
                                    OsStr::new(serial),
                                    OsStr::new("reboot"),
                                    OsStr::new("autodloader"),
                                ],
                            )?;
                            prefer_new = true;
                        }
                        emit_event(
                            on_progress,
                            FlashStage::WaitingPort,
                            "Waiting for UNISOC download COM port…".into(),
                            None,
                            None,
                            params.ctx,
                        );
                        let timeout = Duration::from_secs(params.port_timeout_secs.unwrap_or(60));
                        wait_for_com_port(FlashEngine::Unisoc, &baseline, timeout, prefer_new)?.port
                    }
                };
                used_port = Some(port);

                let mut args = vec![
                    OsString::from("-Pac"),
                    pac_path.into_os_string(),
                    OsString::from("-Version"),
                    OsString::from("0"),
                    OsString::from("-Port"),
                    OsString::from(port.to_string()),
                    OsString::from("-Timeout"),
                    OsString::from("60000"),
                ];
                args.push(OsString::from(if params.reset {
                    "-Reset"
                } else {
                    "-PowerOff"
                }));
                emit_event(
                    on_progress,
                    FlashStage::Flashing,
                    format!("Flashing UNISOC PAC on COM{port}…"),
                    None,
                    None,
                    params.ctx,
                );
                run_vendor_streaming(
                    &staged_exe,
                    &args,
                    engine,
                    &log_path,
                    params.ctx,
                    on_progress,
                )?
            }
            FlashEngine::MtkV5 => {
                let scatter_path = if local_root.is_file() {
                    local_root.to_path_buf()
                } else {
                    let rel = resolved
                        .selected_file
                        .as_deref()
                        .ok_or("Missing scatter file path.")?;
                    local_root.join(rel)
                };
                let scatter_text = small_text_file(&scatter_path)?;
                let (chip, storage) = parse_scatter_summary(&scatter_text)?;
                validate_scatter_images(&scatter_path)?;
                let pkg_dir = scatter_path.parent().unwrap_or(local_root);
                let (auto_da, auto_auth) = find_mtk_companion_files(pkg_dir, desktop_dir);
                let da_path = params
                .da_path
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(normalize_path)
                .transpose()?
                .or(auto_da)
                .or_else(|| resolved.da_path.clone())
                .ok_or("Missing MTK Download Agent (.bin). Specify --da or place DA in the package folder.")?;
                let auth_path = params
                    .auth_path
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(normalize_path)
                    .transpose()?
                    .or(auto_auth)
                    .or_else(|| resolved.auth_path.clone());
                let exe = resolve_vendor_engine(FlashEngine::MtkV5, desktop_dir)
                    .ok_or("SP Flash Tool V5 was not found.")?;
                let port = match params.port {
                    Some(port) if port > 0 => port,
                    _ => {
                        let baseline = list_com_ports();
                        let mut prefer_new = false;
                        if let Some(serial) =
                            params.adb_serial.map(str::trim).filter(|s| !s.is_empty())
                        {
                            prefer_new = reboot_mtk_adb_for_download(
                                serial,
                                params.mtk_reboot_mode,
                                params.ctx,
                                on_progress,
                            )?;
                        }
                        emit_event(
                            on_progress,
                            FlashStage::WaitingPort,
                            "Waiting for MediaTek VCOM / PreLoader COM port…".into(),
                            None,
                            None,
                            params.ctx,
                        );
                        let timeout = Duration::from_secs(params.port_timeout_secs.unwrap_or(60));
                        wait_for_com_port(FlashEngine::MtkV5, &baseline, timeout, prefer_new)?.port
                    }
                };
                used_port = Some(port);
                let port_name = format!("COM{port}");
                let xml = v5_config(
                    &chip,
                    storage,
                    &port_name,
                    &scatter_path,
                    &da_path,
                    auth_path.as_deref(),
                );
                let config_path = staging.path().join(format!("v5-console{suffix}.xml"));
                fs::write(&config_path, xml).map_err(|error| error.to_string())?;
                emit_event(
                    on_progress,
                    FlashStage::Flashing,
                    format!("Flashing MTK V5 ({chip}) on {port_name}…"),
                    None,
                    None,
                    params.ctx,
                );
                let _v5_option_guard = V5OptionIniGuard::apply(&exe, params.reset)?;
                let args = vec![OsString::from("-i"), config_path.into_os_string()];
                run_vendor_streaming(&exe, &args, engine, &log_path, params.ctx, on_progress)?
            }
            FlashEngine::MtkV6 => {
                let xml_path = if local_root.is_file() {
                    local_root.to_path_buf()
                } else {
                    let rel = resolved
                        .selected_file
                        .as_deref()
                        .ok_or("Missing MTK V6 XML path.")?;
                    local_root.join(rel)
                };
                let exe = resolve_vendor_engine(FlashEngine::MtkV6, desktop_dir)
                    .ok_or("SP Flash Tool V6 was not found.")?;
                let raw_xml = small_text_file(&xml_path)?;
                let mapping = if resolved.needs_staging && resolved.normalized_path.is_dir() {
                    Some((resolved.normalized_path.as_path(), local_root))
                } else {
                    None
                };
                let rebased = v6_rebase_paths(&raw_xml, mapping)?;
                let command_xml = v6_reboot(&rebased, params.reset)?;
                let preflight_xml = rewrite_v6_port(&command_xml, "COM1")?;
                validate_v6(&preflight_xml, "COM1")?;
                let port = match params.port {
                    Some(port) if port > 0 => port,
                    _ => {
                        let baseline = list_com_ports();
                        let mut prefer_new = false;
                        if let Some(serial) =
                            params.adb_serial.map(str::trim).filter(|s| !s.is_empty())
                        {
                            prefer_new = reboot_mtk_adb_for_download(
                                serial,
                                params.mtk_reboot_mode,
                                params.ctx,
                                on_progress,
                            )?;
                        }
                        emit_event(
                            on_progress,
                            FlashStage::WaitingPort,
                            "Waiting for MediaTek VCOM / PreLoader COM port…".into(),
                            None,
                            None,
                            params.ctx,
                        );
                        let timeout = Duration::from_secs(params.port_timeout_secs.unwrap_or(60));
                        wait_for_com_port(FlashEngine::MtkV6, &baseline, timeout, prefer_new)?.port
                    }
                };
                used_port = Some(port);
                let port_name = format!("COM{port}");
                let final_xml = rewrite_v6_port(&command_xml, &port_name)?;
                validate_v6(&final_xml, &port_name)?;
                let config_path = staging.path().join(format!("v6-console{suffix}.xml"));
                fs::write(&config_path, final_xml).map_err(|error| error.to_string())?;
                emit_event(
                    on_progress,
                    FlashStage::Flashing,
                    format!("Flashing MTK V6 on {port_name}…"),
                    None,
                    None,
                    params.ctx,
                );
                let args = vec![OsString::from("-i"), config_path.into_os_string()];
                run_vendor_streaming(&exe, &args, engine, &log_path, params.ctx, on_progress)?
            }
            FlashEngine::Fastboot => {
                let fastboot = resolve_fastboot()?;
                let mut images = resolved.partitions.clone();
                if images.len() == 1
                    && let Some(override_part) =
                        params.partition.map(str::trim).filter(|s| !s.is_empty())
                {
                    if !FASTBOOT_PARTITIONS.contains(&override_part) {
                        return Err(format!("Unsupported Fastboot partition: {override_part}"));
                    }
                    images[0].partition = override_part.to_owned();
                }
                if images.is_empty() {
                    return Err("No Fastboot partition images found.".into());
                }
                validate_fastboot_images(local_root, &images)?;
                let needs_userspace = images
                    .iter()
                    .any(|img| DYNAMIC_PARTITIONS.contains(&img.partition.as_str()));

                let timeout = Duration::from_secs(params.port_timeout_secs.unwrap_or(45));
                let fb_serial = match params
                    .fastboot_serial
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    Some(serial) => serial.to_owned(),
                    None => {
                        let existing = fastboot_devices_sync(&fastboot)?;
                        if existing.len() == 1 && params.adb_serial.is_none() {
                            existing[0].clone()
                        } else if existing.len() > 1 && params.adb_serial.is_none() {
                            return Err(format!(
                                "Multiple Fastboot devices connected ({}); select a specific target.",
                                existing.join(", ")
                            ));
                        } else if let Some(adb_serial) =
                            params.adb_serial.map(str::trim).filter(|s| !s.is_empty())
                        {
                            let adb = resolve_adb().ok_or("ADB was not found.")?;
                            let target_mode = if needs_userspace {
                                "fastboot"
                            } else {
                                "bootloader"
                            };
                            emit_event(
                                on_progress,
                                FlashStage::Rebooting,
                                format!("Rebooting {adb_serial} to {target_mode}…"),
                                None,
                                None,
                                params.ctx,
                            );
                            run_capture(
                                &adb,
                                &[
                                    OsStr::new("-s"),
                                    OsStr::new(adb_serial),
                                    OsStr::new("reboot"),
                                    OsStr::new(target_mode),
                                ],
                            )?;
                            wait_for_fastboot_serial(&fastboot, None, timeout)?
                        } else {
                            return Err(
                                "Select a Fastboot or ADB device before flashing Fastboot images."
                                    .into(),
                            );
                        }
                    }
                };

                let mut state = fastboot_probe_sync(&fastboot, &fb_serial)?;
                if !state.unlocked {
                    return Err("The device bootloader is locked.".into());
                }
                if let Some(expected) = params
                    .expected_product
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    && state.product != expected
                {
                    return Err(format!(
                        "Connected device product '{}' does not match expected '{expected}'.",
                        state.product
                    ));
                }
                if needs_userspace && !state.userspace {
                    emit_event(
                        on_progress,
                        FlashStage::Rebooting,
                        format!("Switching {fb_serial} to Fastbootd…"),
                        None,
                        None,
                        params.ctx,
                    );
                    run_capture(
                        &fastboot,
                        &[
                            OsStr::new("-s"),
                            OsStr::new(&fb_serial),
                            OsStr::new("reboot"),
                            OsStr::new("fastboot"),
                        ],
                    )?;
                    wait_for_fastboot_serial(&fastboot, Some(&fb_serial), timeout)?;
                    state = fastboot_probe_sync(&fastboot, &fb_serial)?;
                    if !state.userspace {
                        return Err("Device did not enter Fastbootd mode.".into());
                    }
                }

                let mut outputs = Vec::new();
                let total_images = images.len();
                for (idx, img) in images.iter().enumerate() {
                    let image_path = if local_root.is_file() {
                        local_root.to_path_buf()
                    } else {
                        local_root.join(&img.relative_path)
                    };
                    let percent = (((idx + 1) * 100) / total_images) as u8;
                    emit_event(
                        on_progress,
                        FlashStage::Flashing,
                        format!("Flashing {} ({}/{})…", img.partition, idx + 1, total_images),
                        Some(percent),
                        None,
                        params.ctx,
                    );
                    let res = run_capture(
                        &fastboot,
                        &[
                            OsStr::new("-s"),
                            OsStr::new(&fb_serial),
                            OsStr::new("flash"),
                            OsStr::new(&img.partition),
                            image_path.as_os_str(),
                        ],
                    )?;
                    if !res.is_empty() {
                        outputs.push(res);
                    }
                }
                if params.reset {
                    let reboot_res = run_capture(
                        &fastboot,
                        &[
                            OsStr::new("-s"),
                            OsStr::new(&fb_serial),
                            OsStr::new("reboot"),
                        ],
                    )?;
                    if !reboot_res.is_empty() {
                        outputs.push(reboot_res);
                    }
                }
                if !outputs.is_empty() {
                    append_flash_log_lines(&log_path, &["--- fastboot output ---".into()]);
                    append_flash_log_lines(&log_path, &outputs);
                }
                (0, true, outputs.join("\n"))
            }
        })
    })();

    let (process_exit_code, verified, output) = match run_result {
        Ok(tuple) => tuple,
        Err(err) => {
            append_flash_log_lines(
                &log_path,
                &[
                    "=== Flash Failed ===".into(),
                    format!("elapsed_secs: {:.2}", started_at.elapsed().as_secs_f64()),
                    format!(
                        "port: {}",
                        used_port
                            .map(|p| format!("COM{p}"))
                            .unwrap_or_else(|| "none".into())
                    ),
                    format!("error: {err}"),
                ],
            );
            crate::app_log::log_event(
                "WARN",
                "flash",
                &format!(
                    "failed attempt={attempt_id} elapsed={:.2}s error={err}",
                    started_at.elapsed().as_secs_f64()
                ),
            );
            prune_flash_logs(cache_root);
            if err.contains("Log: ") {
                return Err(err);
            }
            return Err(format!("{err} Log: {}", log_path.display()));
        }
    };

    let write_confirmation = if verified {
        WriteConfirmation::Confirmed
    } else {
        WriteConfirmation::Unverified
    };
    let mut final_adb_serial = None;
    let mut adb_boot_completed = None;
    let mut adb_build_id = None;
    let mut final_output = output;
    let mut adb_reconnect = AdbReconnectStatus::Skipped;
    if params.wait_adb && params.reset {
        let expected_serial = params
            .adb_serial
            .or(params.fastboot_serial)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        match resolve_adb() {
            Some(adb) => {
                emit_event(
                    on_progress,
                    FlashStage::WaitingAdb,
                    "Waiting for ADB device to come online…".into(),
                    None,
                    None,
                    params.ctx,
                );
                match wait_for_adb_device(
                    &adb,
                    expected_serial,
                    Duration::from_secs(90),
                    params.ctx,
                    on_progress,
                ) {
                    AdbWaitOutcome::Connected(serial) => {
                        let (booted, build_id) = probe_adb_boot_and_build(&adb, &serial);
                        adb_boot_completed = booted;
                        adb_build_id = build_id;
                        final_adb_serial = Some(serial);
                        adb_reconnect = AdbReconnectStatus::Connected;
                    }
                    AdbWaitOutcome::Unauthorized(serial) => {
                        final_adb_serial = Some(serial.clone());
                        adb_reconnect = AdbReconnectStatus::Unauthorized;
                        if !final_output.is_empty() {
                            final_output.push('\n');
                        }
                        final_output.push_str(&format!(
                            "ADB device {serial} came online in unauthorized state (USB ADB active; waiting for on-phone RSA approval)."
                        ));
                    }
                    AdbWaitOutcome::TimedOut(note) => {
                        adb_reconnect = AdbReconnectStatus::TimedOut;
                        if !final_output.is_empty() {
                            final_output.push('\n');
                        }
                        final_output.push_str(&note);
                    }
                }
            }
            None => {
                adb_reconnect = AdbReconnectStatus::AdbMissing;
                if !final_output.is_empty() {
                    final_output.push('\n');
                }
                final_output.push_str(
                    "Flash succeeded, but ADB was not found for post-flash reconnection.",
                );
            }
        }
    }

    append_flash_log_lines(
        &log_path,
        &[
            "=== Flash Completed ===".into(),
            format!("elapsed_secs: {:.2}", started_at.elapsed().as_secs_f64()),
            format!(
                "port: {}",
                used_port
                    .map(|p| format!("COM{p}"))
                    .unwrap_or_else(|| "none".into())
            ),
            format!("process_exit_code: {process_exit_code}"),
            format!("write_confirmation: {write_confirmation:?}"),
            format!("adb_reconnect: {adb_reconnect:?}"),
            format!(
                "adb_serial: {}",
                final_adb_serial.as_deref().unwrap_or("none")
            ),
            format!(
                "adb_boot_completed: {}",
                adb_boot_completed
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "none".into())
            ),
            format!(
                "adb_build_id: {}",
                adb_build_id.as_deref().unwrap_or("none")
            ),
        ],
    );
    crate::app_log::log_event(
        "INFO",
        "flash",
        &format!(
            "done attempt={attempt_id} elapsed={:.2}s exit={process_exit_code} write={write_confirmation:?} adb={adb_reconnect:?}",
            started_at.elapsed().as_secs_f64()
        ),
    );
    prune_flash_logs(cache_root);

    emit_event(
        on_progress,
        FlashStage::Done,
        "Firmware flashing completed.".into(),
        Some(batch_done_percent(params.ctx)),
        None,
        params.ctx,
    );

    Ok(DirectFlashResult {
        engine,
        verified,
        process_exit_code,
        write_confirmation,
        adb_reconnect,
        log_path: Some(log_path),
        output: final_output,
        resolved_file: resolved_label,
        port: used_port,
        adb_serial: final_adb_serial,
        adb_boot_completed,
        adb_build_id,
    })
}

pub fn execute_version(
    options: DirectFlashOptions,
    cache_root: &Path,
    desktop_dir: Option<&Path>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<DirectFlashResult, String> {
    reset_prepare_cancel();
    emit_event(
        on_progress,
        FlashStage::Resolving,
        "Resolving firmware version…".into(),
        None,
        None,
        None,
    );
    let resolved = resolve_version(&options.path, options.candidate.as_deref(), desktop_dir)?;
    let engine = resolved.engine.ok_or_else(|| {
        "Multiple firmware candidates found; specify which candidate to flash.".to_owned()
    })?;
    if !resolved.engine_available {
        return Err(resolved
            .engine_hint
            .unwrap_or_else(|| "Required flashing engine is not installed.".into()));
    }

    let staging = StagingDir::create(cache_root)?;
    let local_root = prepare_local_payload(&resolved, &staging, on_progress)?;

    execute_target_with_payload(
        &resolved,
        engine,
        &local_root,
        &staging,
        TargetExecutionParams {
            cache_root,
            desktop_dir,
            adb_serial: options.adb_serial.as_deref(),
            fastboot_serial: options.fastboot_serial.as_deref(),
            port: options.port,
            expected_product: options.expected_product.as_deref(),
            partition: options.partition.as_deref(),
            da_path: options.da_path.as_deref(),
            auth_path: options.auth_path.as_deref(),
            reset: options.reset,
            wait_adb: options.wait_adb,
            port_timeout_secs: options.port_timeout_secs,
            mtk_reboot_mode: options.mtk_reboot_mode.as_deref(),
            ctx: None,
        },
        on_progress,
    )
}

pub fn execute_batch(
    options: DirectFlashBatchOptions,
    cache_root: &Path,
    desktop_dir: Option<&Path>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<DirectFlashBatchResult, String> {
    reset_prepare_cancel();
    if options.targets.is_empty() {
        return Err("Select at least one target device to run a batch flash.".into());
    }
    emit_event(
        on_progress,
        FlashStage::Resolving,
        "Resolving firmware version for batch queue…".into(),
        None,
        None,
        None,
    );
    let resolved = resolve_version(&options.path, options.candidate.as_deref(), desktop_dir)?;
    let engine = resolved.engine.ok_or_else(|| {
        "Multiple firmware candidates found; specify which candidate to flash.".to_owned()
    })?;
    if !resolved.engine_available {
        return Err(resolved
            .engine_hint
            .unwrap_or_else(|| "Required flashing engine is not installed.".into()));
    }

    let staging = StagingDir::create(cache_root)?;
    let local_root = prepare_local_payload(&resolved, &staging, on_progress)?;
    let resolved_file = resolved
        .selected_file
        .clone()
        .unwrap_or_else(|| options.path.clone());

    let total = options.targets.len();
    let mut outcomes = Vec::with_capacity(total);
    let mut passed = 0_usize;
    let mut failed = 0_usize;

    for (idx, target) in options.targets.iter().enumerate() {
        let BatchTargetSpec {
            id,
            label,
            adb_serial,
            fastboot_serial,
            port,
        } = target;
        let ctx = Some((id.as_str(), idx + 1, total));
        emit_event(
            on_progress,
            FlashStage::Flashing,
            format!("Starting target {}/{total}: {label}", idx + 1),
            Some((((idx) * 100) / total) as u8),
            None,
            ctx,
        );
        let res = execute_target_with_payload(
            &resolved,
            engine,
            &local_root,
            &staging,
            TargetExecutionParams {
                cache_root,
                desktop_dir,
                adb_serial: adb_serial.as_deref(),
                fastboot_serial: fastboot_serial.as_deref(),
                port: *port,
                expected_product: options.expected_product.as_deref(),
                partition: options.partition.as_deref(),
                da_path: options.da_path.as_deref(),
                auth_path: options.auth_path.as_deref(),
                reset: options.reset,
                wait_adb: options.wait_adb,
                port_timeout_secs: options.port_timeout_secs,
                mtk_reboot_mode: options.mtk_reboot_mode.as_deref(),
                ctx,
            },
            on_progress,
        );
        match res {
            Ok(ok) => {
                passed += 1;
                outcomes.push(BatchTargetOutcome {
                    target_id: id.clone(),
                    target_label: label.clone(),
                    status: "passed".into(),
                    result: Some(ok),
                    error: None,
                });
            }
            Err(err) => {
                failed += 1;
                emit_event(
                    on_progress,
                    FlashStage::Done,
                    format!("Target {}/{total} failed: {label}", idx + 1),
                    Some(batch_done_percent(ctx)),
                    None,
                    ctx,
                );
                outcomes.push(BatchTargetOutcome {
                    target_id: id.clone(),
                    target_label: label.clone(),
                    status: "failed".into(),
                    result: None,
                    error: Some(err),
                });
                if !options.continue_on_error {
                    break;
                }
            }
        }
    }

    Ok(DirectFlashBatchResult {
        engine,
        resolved_file,
        passed,
        failed,
        outcomes,
    })
}

fn batch_done_percent(ctx: Option<(&str, usize, usize)>) -> u8 {
    match ctx {
        Some((_, index, total)) if total > 0 => ((index * 100) / total).min(100) as u8,
        _ => 100,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        batch_done_percent, select_reconnected_adb_device, select_unauthorized_adb_device,
    };
    use crate::self_test::AdbDevice;

    #[test]
    fn computes_monotonic_batch_completion_percent() {
        assert_eq!(batch_done_percent(None), 100);
        assert_eq!(batch_done_percent(Some(("d1", 1, 2))), 50);
        assert_eq!(batch_done_percent(Some(("d2", 2, 2))), 100);
        assert_eq!(batch_done_percent(Some(("d1", 1, 3))), 33);
        assert_eq!(batch_done_percent(Some(("d2", 2, 3))), 66);
        assert_eq!(batch_done_percent(Some(("d3", 3, 3))), 100);
    }

    #[test]
    fn post_flash_adb_selection_binds_to_expected_device() {
        let two_devices = vec![
            AdbDevice {
                serial: "DEV_A".into(),
                state: "device".into(),
                product: String::new(),
                model: "A".into(),
                device: String::new(),
            },
            AdbDevice {
                serial: "DEV_B".into(),
                state: "device".into(),
                product: String::new(),
                model: "B".into(),
                device: String::new(),
            },
        ];
        assert_eq!(
            select_reconnected_adb_device(&two_devices, Some("DEV_B")).as_deref(),
            Some("DEV_B")
        );
        assert_eq!(
            select_reconnected_adb_device(&two_devices, Some("DEV_C")),
            None
        );
        assert_eq!(select_reconnected_adb_device(&two_devices, None), None);
        assert_eq!(
            select_reconnected_adb_device(&two_devices[..1], None).as_deref(),
            Some("DEV_A")
        );
    }

    #[test]
    fn post_flash_adb_selection_detects_unauthorized_devices() {
        let two_unauthorized = vec![
            AdbDevice {
                serial: "UNAUTH_A".into(),
                state: "unauthorized".into(),
                product: String::new(),
                model: String::new(),
                device: String::new(),
            },
            AdbDevice {
                serial: "UNAUTH_B".into(),
                state: "unauthorized".into(),
                product: String::new(),
                model: String::new(),
                device: String::new(),
            },
        ];
        assert_eq!(
            select_unauthorized_adb_device(&two_unauthorized, Some("UNAUTH_B")).as_deref(),
            Some("UNAUTH_B")
        );
        assert_eq!(
            select_unauthorized_adb_device(&two_unauthorized, None),
            None
        );
        assert_eq!(
            select_unauthorized_adb_device(&two_unauthorized[..1], None).as_deref(),
            Some("UNAUTH_A")
        );
    }

    #[test]
    fn parses_vendor_progress_percent_from_output_lines() {
        use super::parse_vendor_progress_percent;
        assert_eq!(
            parse_vendor_progress_percent("Download Flash 45%"),
            Some(45)
        );
        assert_eq!(
            parse_vendor_progress_percent("Downloading... 100%"),
            Some(100)
        );
        assert_eq!(parse_vendor_progress_percent("62%"), Some(62));
        assert_eq!(parse_vendor_progress_percent("Download Flash 150%"), None);
        assert_eq!(parse_vendor_progress_percent("Battery level: 80%"), None);
    }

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

        super::append_flash_log_lines(
            &log_path,
            &[
                "=== SPM Self-Test Direct Flash Log ===".into(),
                "engine: MtkV5".into(),
            ],
        );
        super::append_flash_log_lines(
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

        let deleted = super::prune_flash_logs_with_limits(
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
