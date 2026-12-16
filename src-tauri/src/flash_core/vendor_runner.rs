use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use super::logs::append_flash_log_lines;
use super::types::{FlashEngine, FlashProgressEvent, FlashStage};
use super::vendor_parser::{VendorParsedUpdate, VendorStreamParser, is_vendor_port_search_line};

const MAX_VENDOR_LINE_BYTES: usize = 8192;

pub(crate) fn drain_vendor_lines(buf: &mut Vec<u8>, eof: bool) -> Vec<String> {
    let mut lines = Vec::new();
    loop {
        if let Some(delim) = buf.iter().position(|&b| b == b'\n' || b == b'\r') {
            let chunk: Vec<u8> = buf.drain(..delim).collect();
            let first = buf.remove(0);
            if first == b'\r' && buf.first() == Some(&b'\n') {
                buf.remove(0);
            }
            let capped = if chunk.len() > MAX_VENDOR_LINE_BYTES {
                &chunk[..MAX_VENDOR_LINE_BYTES]
            } else {
                &chunk
            };
            let text = String::from_utf8_lossy(capped).trim().to_owned();
            if !text.is_empty() {
                lines.push(text);
            }
            continue;
        }
        if buf.len() >= MAX_VENDOR_LINE_BYTES {
            let chunk: Vec<u8> = buf.drain(..MAX_VENDOR_LINE_BYTES).collect();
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

fn run_vendor_process_inner<F>(
    exe: &Path,
    args: &[OsString],
    engine: FlashEngine,
    log_path: &Path,
    start_offset: u64,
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
    let mut cmd = crate::cmd_util::hidden_std_command(exe);
    cmd.args(args)
        .current_dir(exe.parent().ok_or("Missing vendor tool directory.")?)
        .stdin(Stdio::null())
        .stdout(Stdio::from(
            log.try_clone().map_err(|error| error.to_string())?,
        ))
        .stderr(Stdio::from(log));
    let mut child = cmd.spawn().map_err(|error| error.to_string())?;
    let mut reader_file = File::open(log_path).map_err(|error| error.to_string())?;
    if start_offset > 0 {
        reader_file
            .seek(SeekFrom::Start(start_offset))
            .map_err(|error| error.to_string())?;
    }
    let mut reader = BufReader::new(reader_file);
    let mut parser = VendorStreamParser::with_partition_plan(engine, partition_plan);
    let mut chunk = [0_u8; 4096];
    let mut complete = Vec::new();
    loop {
        let status = child.try_wait().map_err(|error| error.to_string())?;
        loop {
            let read = reader.read(&mut chunk).map_err(|error| error.to_string())?;
            if read > 0 {
                complete.extend_from_slice(&chunk[..read]);
            }
            let lines = drain_vendor_lines(&mut complete, read == 0 && status.is_some());
            for text in lines {
                let parsed = parser.observe(&text);
                if let Err(err) = on_tick(Some((&text, parsed)), &mut parser) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(err);
                }
            }
            if read == 0 {
                break;
            }
        }
        if let Some(status) = status {
            let (exit_code, verified) = parser.complete(status, log_path)?;
            return Ok(VendorProcessResult {
                exit_code,
                verified,
                detected_port: parser.detected_port().map(str::to_owned),
            });
        }
        if let Err(err) = on_tick(None, &mut parser) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(err);
        }
        std::thread::sleep(Duration::from_millis(50));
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
        start_offset,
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
    use super::{MAX_VENDOR_LINE_BYTES, drain_vendor_lines};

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
}
