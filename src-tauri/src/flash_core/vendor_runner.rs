use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use super::logs::append_flash_log_lines;
use super::types::{FlashEngine, FlashProgressEvent, FlashStage};
use super::vendor_parser::{VendorParsedUpdate, VendorStreamParser, is_vendor_port_search_line};

const MAX_VENDOR_LINE_BYTES: usize = 8192;
const MAX_VENDOR_RAW_LOG_BYTES: u64 = 64 * 1024 * 1024;
const MAX_VENDOR_QUEUE_CHUNKS: usize = 2048;
const MAX_STALL_LOG_LINE_CHARS: usize = 180;
const PIPE_JOIN_TIMEOUT: Duration = Duration::from_secs(2);
const PIPE_EOF_POLL_INTERVAL: Duration = Duration::from_millis(50);
const VENDOR_STALL_TIMEOUT: Duration = Duration::from_secs(60);

static VENDOR_ABORT_REQUESTED: AtomicBool = AtomicBool::new(false);

pub fn request_vendor_abort() {
    VENDOR_ABORT_REQUESTED.store(true, Ordering::SeqCst);
}

pub fn reset_vendor_abort() {
    VENDOR_ABORT_REQUESTED.store(false, Ordering::SeqCst);
}

pub fn is_vendor_abort_requested() -> bool {
    VENDOR_ABORT_REQUESTED.load(Ordering::SeqCst)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PipeStream {
    Stdout,
    Stderr,
}

struct PipeChunk {
    stream: PipeStream,
    data: Vec<u8>,
}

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
    kind: PipeStream,
    writer: Arc<Mutex<CappedLogWriter>>,
    tx: mpsc::SyncSender<PipeChunk>,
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
                    let _ = tx.try_send(PipeChunk {
                        stream: kind,
                        data: buf[..n].to_vec(),
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    })
}

fn utf8_safe_prefix_inner(bytes: &[u8], max_len: usize, hold_incomplete_tail: bool) -> &[u8] {
    let cap = bytes.len().min(max_len);
    let mut end = cap;
    if bytes.len() > max_len {
        while end > 0 && (bytes[end] & 0b1100_0000) == 0b1000_0000 {
            end -= 1;
        }
        if end == 0 {
            end = cap;
        }
    }
    if hold_incomplete_tail && end > 0 {
        let min_start = end.saturating_sub(4);
        let mut check = end;
        while check > min_start {
            check -= 1;
            let b = bytes[check];
            if (b & 0b1100_0000) != 0b1000_0000 {
                let expected = if b < 0x80 {
                    1
                } else if (b & 0b1110_0000) == 0b1100_0000 {
                    2
                } else if (b & 0b1111_0000) == 0b1110_0000 {
                    3
                } else if (b & 0b1111_1000) == 0b1111_0000 {
                    4
                } else {
                    1
                };
                if end - check < expected {
                    end = check;
                }
                break;
            }
        }
    }
    &bytes[..end]
}

fn utf8_safe_prefix(bytes: &[u8], max_len: usize) -> &[u8] {
    utf8_safe_prefix_inner(bytes, max_len, false)
}

fn sanitize_stall_log_line(line: &str) -> String {
    line.trim()
        .chars()
        .map(|ch| {
            if ch.is_control() || ch == '"' || ch == '\\' {
                ' '
            } else {
                ch
            }
        })
        .take(MAX_STALL_LOG_LINE_CHARS)
        .collect::<String>()
        .trim()
        .to_owned()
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
            let cut = utf8_safe_prefix_inner(buf, MAX_VENDOR_LINE_BYTES, !eof).len();
            if cut == 0 {
                break;
            }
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

fn push_stream_chunk(stdout_buf: &mut Vec<u8>, stderr_buf: &mut Vec<u8>, chunk: PipeChunk) {
    let target = match chunk.stream {
        PipeStream::Stdout => stdout_buf,
        PipeStream::Stderr => stderr_buf,
    };
    let cap = MAX_VENDOR_LINE_BYTES.saturating_mul(8);
    if target.len() < cap {
        let take = chunk.data.len().min(cap - target.len());
        target.extend_from_slice(&chunk.data[..take]);
    }
}

fn join_pumps_bounded(mut pumps: Vec<thread::JoinHandle<()>>, timeout: Duration) {
    let deadline = Instant::now() + timeout;
    while pumps.iter().any(|handle| !handle.is_finished()) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    for handle in pumps.drain(..) {
        if handle.is_finished() {
            let _ = handle.join();
        }
    }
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
    let (tx, rx) = mpsc::sync_channel::<PipeChunk>(MAX_VENDOR_QUEUE_CHUNKS);
    let mut pumps = Vec::new();
    if let Some(child) = guard.as_mut() {
        if let Some(stdout) = child.stdout.take() {
            pumps.push(spawn_pipe_pump(
                stdout,
                PipeStream::Stdout,
                Arc::clone(&writer),
                tx.clone(),
            ));
        }
        if let Some(stderr) = child.stderr.take() {
            pumps.push(spawn_pipe_pump(
                stderr,
                PipeStream::Stderr,
                Arc::clone(&writer),
                tx.clone(),
            ));
        }
    }
    drop(tx);

    let mut parser = VendorStreamParser::with_partition_plan(engine, partition_plan);
    let mut stdout_buf = Vec::new();
    let mut stderr_buf = Vec::new();
    let mut saw_eof = false;
    loop {
        if !saw_eof {
            loop {
                match rx.try_recv() {
                    Ok(chunk) => push_stream_chunk(&mut stdout_buf, &mut stderr_buf, chunk),
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => {
                        saw_eof = true;
                        break;
                    }
                }
            }
        }
        let mut lines = drain_vendor_lines(&mut stdout_buf, saw_eof);
        lines.extend(drain_vendor_lines(&mut stderr_buf, saw_eof));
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
            join_pumps_bounded(pumps, PIPE_JOIN_TIMEOUT);
            while let Ok(chunk) = rx.try_recv() {
                push_stream_chunk(&mut stdout_buf, &mut stderr_buf, chunk);
            }
            let mut tail_lines = drain_vendor_lines(&mut stdout_buf, true);
            tail_lines.extend(drain_vendor_lines(&mut stderr_buf, true));
            for text in tail_lines {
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
        if saw_eof {
            thread::sleep(PIPE_EOF_POLL_INTERVAL);
        } else {
            match rx.recv_timeout(PIPE_EOF_POLL_INTERVAL) {
                Ok(chunk) => push_stream_chunk(&mut stdout_buf, &mut stderr_buf, chunk),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    saw_eof = true;
                }
            }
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
    reset_vendor_abort();
    let mut tail = Vec::new();
    let started = Instant::now();
    let mut last_output_at = started;
    let mut stalled_emitted = false;
    let mut last_vendor_line = String::new();
    let mut stall_port: Option<String> = None;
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
            if is_vendor_abort_requested() {
                return Err("Flashing was forcibly aborted by user.".into());
            }
            match tick {
                Some((text, parsed)) => {
                    last_output_at = Instant::now();
                    stalled_emitted = false;
                    if !text.is_empty() {
                        let cleaned = sanitize_stall_log_line(text);
                        if !cleaned.is_empty() {
                            last_vendor_line = cleaned;
                        }
                    }
                    if let Some(port) = parser.detected_port() {
                        stall_port = Some(port.to_owned());
                    }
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
                    if !stalled_emitted
                        && !parser.rejected()
                        && !parser.passed()
                        && last_output_at.elapsed() >= VENDOR_STALL_TIMEOUT
                    {
                        stalled_emitted = true;
                        let event = parser.current_event();
                        let elapsed_ms = started.elapsed().as_millis();
                        let silence_ms = last_output_at.elapsed().as_millis();
                        let substage = event.substage.as_deref().unwrap_or("unknown");
                        let port = stall_port
                            .as_deref()
                            .or_else(|| parser.detected_port())
                            .unwrap_or("unknown");
                        let safe_last = last_vendor_line.as_str();
                        crate::app_log::log_event(
                            "WARN",
                            "flash",
                            &format!(
                                "vendor_stalled engine={engine:?} port={port} substage={substage} elapsed_ms={elapsed_ms} silence_ms={silence_ms} last_line=\"{safe_last}\""
                            ),
                        );
                        on_progress(FlashProgressEvent {
                            stage: FlashStage::Flashing,
                            message: "No new output from flash tool for 60s.".into(),
                            percent: event.percent,
                            log_line: (!last_vendor_line.is_empty())
                                .then(|| last_vendor_line.clone()),
                            target_id: ctx.map(|(id, _, _)| id.to_owned()),
                            target_index: ctx.map(|(_, idx, _)| idx),
                            target_total: ctx.map(|(_, _, total)| total),
                            bytes_per_sec: None,
                            eta_seconds: None,
                            substage: Some("vendor_stalled".into()),
                            action_required: None,
                            current_partition: event.current_partition,
                            partition_percent: event.partition_percent,
                            partition_index: event.partition_index,
                            partition_total: event.partition_total,
                        });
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
    use super::{
        CappedLogWriter, MAX_STALL_LOG_LINE_CHARS, MAX_VENDOR_LINE_BYTES, PipeChunk, PipeStream,
        drain_vendor_lines, push_stream_chunk, sanitize_stall_log_line,
    };

    #[test]
    fn sanitize_stall_log_line_caps_utf8_and_strips_control_and_quotes() {
        let raw = format!("  line\twith\n\"quotes\"\\and {}  ", "中".repeat(200));
        let cleaned = sanitize_stall_log_line(&raw);
        assert_eq!(cleaned.chars().count(), MAX_STALL_LOG_LINE_CHARS);
        assert!(!cleaned.contains('"'));
        assert!(!cleaned.contains('\\'));
        assert!(!cleaned.chars().any(char::is_control));
        assert!(cleaned.starts_with("line with  quotes  and "));
    }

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

    #[test]
    fn holds_incomplete_trailing_utf8_at_exact_line_limit() {
        let mut buf = vec![b'a'; MAX_VENDOR_LINE_BYTES - 1];
        buf.push("中".as_bytes()[0]);
        let lines = drain_vendor_lines(&mut buf, false);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].len(), MAX_VENDOR_LINE_BYTES - 1);
        assert_eq!(buf, vec!["中".as_bytes()[0]]);

        buf.extend_from_slice(&"中".as_bytes()[1..]);
        let rest = drain_vendor_lines(&mut buf, true);
        assert_eq!(rest, vec!["中"]);
        assert!(buf.is_empty());
    }

    #[test]
    fn keeps_stdout_and_stderr_lines_separated() {
        let mut stdout_buf = Vec::new();
        let mut stderr_buf = Vec::new();
        push_stream_chunk(
            &mut stdout_buf,
            &mut stderr_buf,
            PipeChunk {
                stream: PipeStream::Stdout,
                data: b"Download Result = ".to_vec(),
            },
        );
        push_stream_chunk(
            &mut stdout_buf,
            &mut stderr_buf,
            PipeChunk {
                stream: PipeStream::Stderr,
                data: b"warning: transient\n".to_vec(),
            },
        );
        push_stream_chunk(
            &mut stdout_buf,
            &mut stderr_buf,
            PipeChunk {
                stream: PipeStream::Stdout,
                data: b"Passed;\n".to_vec(),
            },
        );
        assert_eq!(
            drain_vendor_lines(&mut stdout_buf, false),
            vec!["Download Result = Passed;"]
        );
        assert_eq!(
            drain_vendor_lines(&mut stderr_buf, false),
            vec!["warning: transient"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn child_kill_guard_terminates_process_on_drop() {
        use super::ChildKillGuard;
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
