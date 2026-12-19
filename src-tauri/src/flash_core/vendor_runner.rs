use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use super::logs::append_flash_log_lines;
use super::types::{FlashEngine, FlashProgressEvent, FlashStage};
use super::vendor_parser::{VendorParsedUpdate, VendorStreamParser, is_vendor_port_search_line};

const MAX_VENDOR_LINE_BYTES: usize = 8192;
const MAX_VENDOR_RAW_LOG_BYTES: u64 = 64 * 1024 * 1024;

struct ChildKillGuard(Option<Child>);

impl ChildKillGuard {
    fn new(child: Child) -> Self {
        Self(Some(child))
    }

    fn as_mut(&mut self) -> Option<&mut Child> {
        self.0.as_mut()
    }

    fn disarm(&mut self) {
        self.0 = None;
    }

    fn kill_and_wait(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        self.kill_and_wait();
    }
}

struct CappedLogWriter {
    file: File,
    written: u64,
    cap: u64,
    truncated: bool,
}

impl CappedLogWriter {
    fn new(file: File, cap: u64) -> Self {
        Self {
            file,
            written: 0,
            cap,
            truncated: false,
        }
    }

    fn write_bytes(&mut self, bytes: &[u8]) {
        if self.truncated {
            return;
        }
        let remaining = self.cap.saturating_sub(self.written);
        if remaining == 0 {
            self.mark_truncated();
            return;
        }
        let take = bytes.len().min(remaining as usize);
        if self.file.write_all(&bytes[..take]).is_ok() {
            self.written = self.written.saturating_add(take as u64);
        }
        if take < bytes.len() {
            self.mark_truncated();
        }
    }

    fn mark_truncated(&mut self) {
        if !self.truncated {
            self.truncated = true;
            let _ = writeln!(
                self.file,
                "\n--- vendor output truncated after {} bytes ---",
                self.cap
            );
            let _ = self.file.flush();
        }
    }

    fn flush(&mut self) {
        let _ = self.file.flush();
    }
}

fn spawn_pipe_pump<R: Read + Send + 'static>(
    mut stream: R,
    writer: Arc<Mutex<CappedLogWriter>>,
    tx: mpsc::Sender<Vec<u8>>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut buf = [0_u8; 4096];
        loop {
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if let Ok(mut guard) = writer.lock() {
                        guard.write_bytes(&buf[..n]);
                    }
                    let _ = tx.send(buf[..n].to_vec());
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    })
}

fn utf8_safe_prefix(bytes: &[u8], max_len: usize) -> &[u8] {
    if bytes.len() <= max_len {
        return bytes;
    }
    let mut end = max_len;
    while end > 0 && (bytes[end] & 0b1100_0000) == 0b1000_0000 {
        end -= 1;
    }
    if end == 0 {
        &bytes[..max_len]
    } else {
        &bytes[..end]
    }
}

pub(crate) fn drain_vendor_lines(buf: &mut Vec<u8>, eof: bool) -> Vec<String> {
    let mut lines = Vec::new();
    loop {
        if let Some(delim) = buf.iter().position(|&b| b == b'\n' || b == b'\r') {
            let chunk: Vec<u8> = buf.drain(..delim).collect();
            let first = buf.remove(0);
            if first == b'\r' && buf.first() == Some(&b'\n') {
                buf.remove(0);
            }
            let capped = utf8_safe_prefix(&chunk, MAX_VENDOR_LINE_BYTES);
            let text = String::from_utf8_lossy(capped).trim().to_owned();
            if !text.is_empty() {
                lines.push(text);
            }
            continue;
        }
        if buf.len() >= MAX_VENDOR_LINE_BYTES {
            let cut = utf8_safe_prefix(buf, MAX_VENDOR_LINE_BYTES).len();
            let chunk: Vec<u8> = buf.drain(..cut).collect();
            let text = String::from_utf8_lossy(&chunk).trim().to_owned();
            if !text.is_empty() {
                lines.push(text);
            }
            continue;
        }
        break;
    }
    if eof && !buf.is_empty() {
        let chunk = std::mem::take(buf);
        let text = String::from_utf8_lossy(&chunk).trim().to_owned();
        if !text.is_empty() {
            lines.push(text);
        }
    }
    lines
}

pub fn vendor_exit_warning(exit_code: i32) -> Option<String> {
    (exit_code != 0).then(|| {
        format!(
            "Vendor write confirmed, but the tool exited abnormally (0x{:08X}).",
            exit_code as u32
        )
    })
}

pub struct VendorProcessResult {
    pub exit_code: i32,
    pub verified: bool,
    pub detected_port: Option<String>,
}

fn append_abort_footer(writer: &Arc<Mutex<CappedLogWriter>>, err: &str) {
    if let Ok(mut guard) = writer.lock() {
        let _ = writeln!(guard.file, "--- vendor process aborted: {err} ---");
        guard.flush();
    }
}

fn run_vendor_process_inner<F>(
    exe: &Path,
    args: &[OsString],
    engine: FlashEngine,
    log_path: &Path,
    _start_offset: u64,
    partition_plan: &[(String, u64)],
    mut on_tick: F,
) -> Result<VendorProcessResult, String>
where
    F: FnMut(
        Option<(&str, Option<VendorParsedUpdate>)>,
        &mut VendorStreamParser,
    ) -> Result<(), String>,
{
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .map_err(|error| error.to_string())?;
    let writer = Arc::new(Mutex::new(CappedLogWriter::new(
        log,
        MAX_VENDOR_RAW_LOG_BYTES,
    )));
    let mut cmd = crate::cmd_util::hidden_std_command(exe);
    cmd.args(args)
        .current_dir(exe.parent().ok_or("Missing vendor tool directory.")?)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut guard = ChildKillGuard::new(cmd.spawn().map_err(|error| error.to_string())?);
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    let mut pumps = Vec::new();
    if let Some(child) = guard.as_mut() {
        if let Some(stdout) = child.stdout.take() {
            pumps.push(spawn_pipe_pump(stdout, Arc::clone(&writer), tx.clone()));
        }
        if let Some(stderr) = child.stderr.take() {
            pumps.push(spawn_pipe_pump(stderr, Arc::clone(&writer), tx.clone()));
        }
    }
    drop(tx);

    let mut parser = VendorStreamParser::with_partition_plan(engine, partition_plan);
    let mut complete = Vec::new();
    loop {
        let mut saw_eof = false;
        loop {
            match rx.try_recv() {
                Ok(chunk) => complete.extend_from_slice(&chunk),
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    saw_eof = true;
                    break;
                }
            }
        }
        let lines = drain_vendor_lines(&mut complete, saw_eof);
        for text in lines {
            let parsed = parser.observe(&text);
            if let Err(err) = on_tick(Some((&text, parsed)), &mut parser) {
                guard.kill_and_wait();
                append_abort_footer(&writer, &err);
                return Err(err);
            }
        }
        let status = guard
            .as_mut()
            .ok_or("Vendor process handle missing.")?
            .try_wait()
            .map_err(|error| error.to_string())?;
        if let Some(status) = status {
            guard.disarm();
            for handle in pumps.drain(..) {
                let _ = handle.join();
            }
            while let Ok(chunk) = rx.try_recv() {
                complete.extend_from_slice(&chunk);
            }
            for text in drain_vendor_lines(&mut complete, true) {
                let parsed = parser.observe(&text);
                if let Err(err) = on_tick(Some((&text, parsed)), &mut parser) {
                    append_abort_footer(&writer, &err);
                    return Err(err);
                }
            }
            if let Ok(mut log_guard) = writer.lock() {
                log_guard.flush();
            }
            let (exit_code, verified) = parser.complete(status, log_path)?;
            return Ok(VendorProcessResult {
                exit_code,
                verified,
                detected_port: parser.detected_port().map(str::to_owned),
            });
        }
        if let Err(err) = on_tick(None, &mut parser) {
            guard.kill_and_wait();
            append_abort_footer(&writer, &err);
            return Err(err);
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(chunk) => complete.extend_from_slice(&chunk),
            Err(mpsc::RecvTimeoutError::Timeout | mpsc::RecvTimeoutError::Disconnected) => {}
        }
    }
}

pub fn run_vendor_process<F>(
    exe: &Path,
    args: &[OsString],
    engine: FlashEngine,
    log_path: &Path,
    start_offset: u64,
    mut on_line: F,
) -> Result<VendorProcessResult, String>
where
    F: FnMut(&str, Option<VendorParsedUpdate>, &VendorStreamParser),
{
    run_vendor_process_inner(
        exe,
        args,
        engine,
        log_path,
        start_offset,
        &[],
        |tick, parser| {
            if let Some((text, parsed)) = tick {
                on_line(text, parsed, parser);
            }
            Ok(())
        },
    )
}

pub type ReadyTriggerFn<'a> =
    &'a mut (dyn FnMut(&mut (dyn FnMut(FlashProgressEvent) + Send)) -> Result<(), String> + Send);

#[allow(clippy::too_many_arguments)]
pub fn run_vendor_streaming_with_trigger(
    exe: &Path,
    args: &[OsString],
    engine: FlashEngine,
    log_path: &Path,
    ctx: Option<(&str, usize, usize)>,
    partition_plan: &[(String, u64)],
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
    mut on_ready: Option<ReadyTriggerFn<'_>>,
) -> Result<(i32, bool, String, Option<String>), String> {
    let args_display = args
        .iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join(" ");
    if let Err(err) = append_flash_log_lines(
        log_path,
        &[
            "--- vendor command ---".into(),
            format!("exe: {}", exe.display()),
            format!("args: {args_display}"),
            "--- vendor output ---".into(),
        ],
    ) {
        crate::app_log::log_event(
            "WARN",
            "flash",
            &format!(
                "vendor_header_write_failed path={} error={err}",
                log_path.display()
            ),
        );
    }
    let mut tail = Vec::new();
    let started = Instant::now();
    let mut triggered = false;
    let mut last_emit: Option<Instant> = None;
    let mut last_stage: Option<FlashStage> = None;
    let mut last_substage: Option<Option<String>> = None;
    let fallback_delay = match engine {
        FlashEngine::Unisoc => Duration::from_secs(20),
        _ => Duration::from_secs(5),
    };
    let result = run_vendor_process_inner(
        exe,
        args,
        engine,
        log_path,
        0,
        partition_plan,
        |tick, parser| {
            match tick {
                Some((text, parsed)) => {
                    if tail.len() >= 40 {
                        tail.remove(0);
                    }
                    tail.push(text.to_owned());
                    let event = parsed.unwrap_or_else(|| parser.current_event());
                    let stage = event.stage;
                    let percent = event.percent;
                    let substage = event.substage;
                    let stage_changed =
                        last_stage != Some(stage) || last_substage.as_ref() != Some(&substage);
                    let terminal = percent == Some(100) || stage == FlashStage::Verifying;
                    let due = last_emit
                        .is_none_or(|instant| instant.elapsed() >= Duration::from_millis(100));
                    if stage_changed
                        || terminal
                        || due
                        || (parser.rejected()
                            && (text.contains("Failed")
                                || text.contains("Exception:")
                                || text.contains("supported!")))
                    {
                        last_stage = Some(stage);
                        last_substage = Some(substage.clone());
                        last_emit = Some(Instant::now());
                        on_progress(FlashProgressEvent {
                            stage,
                            message: event.message,
                            percent,
                            log_line: Some(text.to_owned()),
                            target_id: ctx.map(|(id, _, _)| id.to_owned()),
                            target_index: ctx.map(|(_, idx, _)| idx),
                            target_total: ctx.map(|(_, _, total)| total),
                            bytes_per_sec: event.bytes_per_sec,
                            eta_seconds: event.eta_seconds,
                            substage,
                            action_required: None,
                            current_partition: event.current_partition,
                            partition_percent: event.partition_percent,
                            partition_index: event.partition_index,
                            partition_total: event.partition_total,
                        });
                    }
                    if !triggered
                        && !parser.rejected()
                        && is_vendor_port_search_line(engine, text)
                        && let Some(trigger) = on_ready.as_deref_mut()
                    {
                        triggered = true;
                        let mut synced = |event: FlashProgressEvent| {
                            parser.sync_stage(
                                event.stage,
                                event.message.clone(),
                                event.substage.as_deref(),
                            );
                            on_progress(event);
                        };
                        trigger(&mut synced)?;
                    }
                }
                None => {
                    if !triggered
                        && !parser.rejected()
                        && started.elapsed() >= fallback_delay
                        && let Some(trigger) = on_ready.as_deref_mut()
                    {
                        triggered = true;
                        let mut synced = |event: FlashProgressEvent| {
                            parser.sync_stage(
                                event.stage,
                                event.message.clone(),
                                event.substage.as_deref(),
                            );
                            on_progress(event);
                        };
                        trigger(&mut synced)?;
                    }
                }
            }
            Ok(())
        },
    )?;
    if let Some(warning) = vendor_exit_warning(result.exit_code) {
        tail.push(warning);
    }
    Ok((
        result.exit_code,
        result.verified,
        tail.join("\n"),
        result.detected_port,
    ))
}

pub fn run_vendor_streaming(
    exe: &Path,
    args: &[OsString],
    engine: FlashEngine,
    log_path: &Path,
    ctx: Option<(&str, usize, usize)>,
    partition_plan: &[(String, u64)],
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(i32, bool, String), String> {
    let (exit_code, verified, tail, _) = run_vendor_streaming_with_trigger(
        exe,
        args,
        engine,
        log_path,
        ctx,
        partition_plan,
        on_progress,
        None,
    )?;
    Ok((exit_code, verified, tail))
}

#[cfg(test)]
mod tests {
    use super::{CappedLogWriter, ChildKillGuard, MAX_VENDOR_LINE_BYTES, drain_vendor_lines};

    #[test]
    fn drains_cr_lf_lines_and_caps_unbounded_line_length_at_8_kib() {
        let mut buf = b"10% sent\r20% sent\r\n30% sent\npartial".to_vec();
        let lines = drain_vendor_lines(&mut buf, false);
        assert_eq!(lines, vec!["10% sent", "20% sent", "30% sent"]);
        assert_eq!(buf, b"partial");

        let tail = drain_vendor_lines(&mut buf, true);
        assert_eq!(tail, vec!["partial"]);
        assert!(buf.is_empty());

        let mut huge = vec![b'x'; MAX_VENDOR_LINE_BYTES + 256];
        let capped = drain_vendor_lines(&mut huge, false);
        assert_eq!(capped.len(), 1);
        assert_eq!(capped[0].len(), MAX_VENDOR_LINE_BYTES);
        assert_eq!(huge.len(), 256);
    }

    #[test]
    fn drains_multibyte_utf8_without_splitting_codepoints_at_limit() {
        let mut buf = vec![b'a'; MAX_VENDOR_LINE_BYTES - 1];
        buf.extend_from_slice("中".as_bytes());
        let lines = drain_vendor_lines(&mut buf, false);
        assert_eq!(lines.len(), 1);
        assert!(!lines[0].contains('\u{FFFD}'));
        assert_eq!(lines[0].len(), MAX_VENDOR_LINE_BYTES - 1);
        assert_eq!(buf, "中".as_bytes());
        let rest = drain_vendor_lines(&mut buf, true);
        assert_eq!(rest, vec!["中"]);
    }

    #[test]
    fn capped_log_writer_stops_growing_and_writes_truncation_marker() {
        let path = std::env::temp_dir().join(format!(
            "spm-capped-writer-{}-{}.log",
            std::process::id(),
            crate::flash_core::logs::next_log_seq()
        ));
        let file = std::fs::File::create(&path).unwrap();
        let mut writer = CappedLogWriter::new(file, 10);
        writer.write_bytes(b"123456");
        writer.write_bytes(b"7890abcdef");
        writer.write_bytes(b"more");
        writer.flush();

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("1234567890"));
        assert!(!text.contains("abcdef"));
        assert!(text.contains("truncated after 10 bytes"));
        let _ = std::fs::remove_file(&path);
    }

    #[cfg(unix)]
    #[test]
    fn child_kill_guard_terminates_process_on_drop() {
        let child = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .unwrap();
        let pid = child.id();
        {
            let _guard = ChildKillGuard::new(child);
            assert!(
                std::process::Command::new("kill")
                    .args(["-0", &pid.to_string()])
                    .status()
                    .unwrap()
                    .success()
            );
        }
        assert!(
            !std::process::Command::new("kill")
                .args(["-0", &pid.to_string()])
                .status()
                .unwrap()
                .success()
        );
    }
}
