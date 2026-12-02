use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use super::logs::append_flash_log_lines;
use super::types::{FlashEngine, FlashProgressEvent, FlashStage};
use super::vendor_parser::{VendorParsedUpdate, VendorStreamParser};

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
                on_line(&text, parsed, &parser);
            }
            complete.clear();
        }
        if let Some(status) = status {
            let (exit_code, verified) = parser.complete(status, log_path)?;
            return Ok(VendorProcessResult {
                exit_code,
                verified,
            });
        }
        std::thread::sleep(Duration::from_millis(350));
    }
}

pub fn run_vendor_streaming(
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
    let mut tail = Vec::new();
    let result = run_vendor_process(
        exe,
        args,
        engine,
        log_path,
        start_offset,
        |text, parsed, parser| {
            if tail.len() >= 40 {
                tail.remove(0);
            }
            tail.push(text.to_owned());
            let (stage, message, percent) = match parsed {
                Some(update) => (update.stage, update.message, update.percent),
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
            });
        },
    )?;
    if let Some(warning) = vendor_exit_warning(result.exit_code) {
        tail.push(warning);
    }
    let _ = FlashStage::Flashing;
    Ok((result.exit_code, result.verified, tail.join("\n")))
}
