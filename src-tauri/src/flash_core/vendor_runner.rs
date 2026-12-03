use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use super::logs::append_flash_log_lines;
use super::types::{FlashEngine, FlashProgressEvent};
use super::vendor_parser::{VendorParsedUpdate, VendorStreamParser, is_vendor_port_search_line};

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
    let mut parser = VendorStreamParser::new(engine);
    let mut line = Vec::new();
    let mut complete = Vec::new();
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
                if let Err(err) = on_tick(Some((&text, parsed)), &mut parser) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(err);
                }
            }
            complete.clear();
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
    run_vendor_process_inner(exe, args, engine, log_path, start_offset, |tick, parser| {
        if let Some((text, parsed)) = tick {
            on_line(text, parsed, parser);
        }
        Ok(())
    })
}

pub type ReadyTriggerFn<'a> =
    &'a mut (dyn FnMut(&mut (dyn FnMut(FlashProgressEvent) + Send)) -> Result<(), String> + Send);

pub fn run_vendor_streaming_with_trigger(
    exe: &Path,
    args: &[OsString],
    engine: FlashEngine,
    log_path: &Path,
    ctx: Option<(&str, usize, usize)>,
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
    let fallback_delay = match engine {
        FlashEngine::Unisoc => Duration::from_secs(20),
        _ => Duration::from_secs(5),
    };
    let result =
        run_vendor_process_inner(exe, args, engine, log_path, start_offset, |tick, parser| {
            match tick {
                Some((text, parsed)) => {
                    if tail.len() >= 40 {
                        tail.remove(0);
                    }
                    tail.push(text.to_owned());
                    let (stage, message, percent, substage) = match parsed {
                        Some(update) => (
                            update.stage,
                            update.message,
                            update.percent,
                            update.substage,
                        ),
                        None => parser.current_event(),
                    };
                    on_progress(FlashProgressEvent {
                        stage,
                        message,
                        percent,
                        log_line: Some(text.to_owned()),
                        target_id: ctx.map(|(id, _, _)| id.to_owned()),
                        target_index: ctx.map(|(_, idx, _)| idx),
                        target_total: ctx.map(|(_, _, total)| total),
                        bytes_per_sec: None,
                        eta_seconds: None,
                        substage,
                        action_required: None,
                    });
                    if !triggered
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
        })?;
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
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(i32, bool, String), String> {
    let (exit_code, verified, tail, _) =
        run_vendor_streaming_with_trigger(exe, args, engine, log_path, ctx, on_progress, None)?;
    Ok((exit_code, verified, tail))
}
