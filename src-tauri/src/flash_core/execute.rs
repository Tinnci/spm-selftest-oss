use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::soc;

use super::device_cmd::{
    AdbWaitOutcome, adb_vendor_sync, fastboot_devices_sync, fastboot_probe_sync,
    probe_adb_boot_and_build, run_capture, wait_for_adb_device, wait_for_fastboot_serial,
    wait_for_fastboot_serial_excluding,
};
use super::logs::{
    ActiveLogGuard, active_flash_log_guard, append_flash_log_lines, next_log_seq,
    normalize_path_key,
};
use super::ports::{list_com_ports, matches_engine_port, wait_for_com_port};
use super::resolve::{
    DYNAMIC_PARTITIONS, FASTBOOT_PARTITIONS, MtkFlashModeDecision, V5OptionIniGuard,
    build_v6_console_config_from_flash_mode, build_v6_firmware_upgrade_args, filter_v5_scatter,
    filter_v6_partitions, find_mtk_companion_files, is_v6_flash_mode_xml_text, normalize_path,
    parse_scatter_summary, resolve_adb, resolve_fastboot, resolve_mtk_flash_mode,
    resolve_vendor_engine, resolve_version, rewrite_v6_port, small_text_file,
    snapshot_existing_v5_dumps, snapshot_new_v5_dump_tail, stage_research_tool,
    v5_config_with_mode, v5_trace_log_root, v6_rebase_paths, v6_reboot, validate_fastboot_images,
    validate_scatter_images, validate_v6,
};
use super::staging::{StagingDir, execution_payload};
use super::types::{
    AdbReconnectStatus, BatchTargetOutcome, BatchTargetSpec, DirectFlashBatchOptions,
    DirectFlashBatchResult, DirectFlashOptions, DirectFlashResult, FastbootImage, FlashEngine,
    FlashProgressEvent, FlashStage, FlashUserAction, MtkFlashMode, ResolvedFirmware,
    WriteConfirmation,
};
use super::vendor_runner::{run_vendor_streaming, run_vendor_streaming_with_trigger};

pub use super::logs::{prune_flash_logs, prune_flash_logs_excluding};

fn write_flash_log(log_path: &Path, lines: &[String]) -> bool {
    match append_flash_log_lines(log_path, lines) {
        Ok(()) => true,
        Err(err) => {
            crate::app_log::log_event(
                "WARN",
                "flash",
                &format!("log_write_failed path={} error={err}", log_path.display()),
            );
            false
        }
    }
}

fn has_exact_log_marker(err: &str, log_path: &Path) -> bool {
    super::history::extract_log_path_from_error(err)
        .is_some_and(|parsed| normalize_path_key(&parsed) == normalize_path_key(log_path))
}
pub use super::staging::{is_prepare_cancelled, request_prepare_cancel, reset_prepare_cancel};
pub use super::vendor_runner::{
    is_vendor_abort_requested, request_vendor_abort, reset_vendor_abort,
};

fn emit_event(
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
    stage: FlashStage,
    message: String,
    percent: Option<u8>,
    substage: Option<&str>,
    action_required: Option<FlashUserAction>,
    ctx: Option<(&str, usize, usize)>,
) {
    on_progress(FlashProgressEvent {
        stage,
        message,
        percent,
        log_line: None,
        target_id: ctx.map(|(id, _, _)| id.to_owned()),
        target_index: ctx.map(|(_, idx, _)| idx),
        target_total: ctx.map(|(_, _, total)| total),
        bytes_per_sec: None,
        eta_seconds: None,
        substage: substage.map(str::to_owned),
        action_required,
        current_partition: None,
        partition_percent: None,
        partition_index: None,
        partition_total: None,
    });
}

fn build_partition_progress_plan(
    resolved: &ResolvedFirmware,
    selected_partitions: Option<&[String]>,
) -> Vec<(String, u64)> {
    resolved
        .partition_table
        .iter()
        .filter(|part| match selected_partitions {
            Some(selected) => selected
                .iter()
                .any(|item| item.eq_ignore_ascii_case(&part.name)),
            None => part.default_enabled,
        })
        .map(|part| (part.name.clone(), part.size_bytes.unwrap_or(0)))
        .collect()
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
    mtk_flash_mode: Option<MtkFlashMode>,
    selected_partitions: Option<&'a [String]>,
    pac_verified: bool,
    ctx: Option<(&'a str, usize, usize)>,
}

pub fn filter_fastboot_images(
    images: Vec<FastbootImage>,
    selected: &[String],
) -> Result<Vec<FastbootImage>, String> {
    if selected.is_empty() {
        return Err("Select at least one partition to flash.".into());
    }
    let filtered: Vec<FastbootImage> = images
        .into_iter()
        .filter(|img| {
            selected
                .iter()
                .any(|item| item.eq_ignore_ascii_case(&img.partition))
        })
        .collect();
    if filtered.is_empty() {
        return Err("None of the selected partitions matched the Fastboot image list.".into());
    }
    Ok(filtered)
}

fn parse_com_port_number(label: &str) -> Option<u16> {
    let trimmed = label.trim();
    if trimmed
        .get(..3)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("COM"))
        && let Some(rest) = trimmed.get(3..)
    {
        rest.parse::<u16>().ok().filter(|&port| port > 0)
    } else {
        None
    }
}

fn expected_soc_for_engine(engine: FlashEngine) -> Option<(&'static str, &'static str)> {
    match engine {
        FlashEngine::Unisoc => Some((soc::UNISOC, "Unisoc")),
        FlashEngine::MtkV5 | FlashEngine::MtkV6 => Some((soc::MEDIATEK, "MediaTek")),
        FlashEngine::Fastboot => None,
    }
}

fn prepare_adb_download_reboot(engine: FlashEngine, adb_serial: &str) -> Result<PathBuf, String> {
    let adb = resolve_adb().ok_or("ADB was not found.")?;
    if let Some((expected_soc, label)) = expected_soc_for_engine(engine) {
        let vendor = adb_vendor_sync(&adb, adb_serial)?;
        if vendor != expected_soc {
            return Err(format!(
                "ADB device {adb_serial} reported SoC '{vendor}', expected {label}."
            ));
        }
    }
    Ok(adb)
}

fn trigger_adb_download_reboot(
    engine: FlashEngine,
    adb: &Path,
    adb_serial: &str,
    mtk_reboot_mode: Option<&str>,
    ctx: Option<(&str, usize, usize)>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(), String> {
    match engine {
        FlashEngine::Unisoc => {
            emit_event(
                on_progress,
                FlashStage::Rebooting,
                format!("Rebooting {adb_serial} to UNISOC download mode…"),
                None,
                Some("adb_reboot"),
                None,
                ctx,
            );
            run_capture(
                adb,
                &[
                    OsStr::new("-s"),
                    OsStr::new(adb_serial),
                    OsStr::new("reboot"),
                    OsStr::new("autodloader"),
                ],
            )?;
        }
        FlashEngine::MtkV5 | FlashEngine::MtkV6 => {
            let use_download = mtk_reboot_mode == Some("download");
            emit_event(
                on_progress,
                FlashStage::Rebooting,
                if use_download {
                    format!(
                        "Rebooting {adb_serial} to MediaTek download mode (`adb reboot download`)…"
                    )
                } else {
                    format!("Rebooting {adb_serial} to trigger MediaTek PreLoader VCOM mode…")
                },
                None,
                Some("adb_reboot"),
                None,
                ctx,
            );
            if use_download {
                run_capture(
                    adb,
                    &[
                        OsStr::new("-s"),
                        OsStr::new(adb_serial),
                        OsStr::new("reboot"),
                        OsStr::new("download"),
                    ],
                )?;
            } else {
                run_capture(
                    adb,
                    &[
                        OsStr::new("-s"),
                        OsStr::new(adb_serial),
                        OsStr::new("reboot"),
                    ],
                )?;
            }
        }
        FlashEngine::Fastboot => {}
    }
    Ok(())
}

fn should_prelaunch_for_adb(engine: FlashEngine, params: &TargetExecutionParams<'_>) -> bool {
    let has_adb = params
        .adb_serial
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    if !has_adb {
        return false;
    }
    if matches!(engine, FlashEngine::MtkV5 | FlashEngine::MtkV6)
        && params.mtk_reboot_mode == Some("manual")
    {
        return false;
    }
    if params.port.filter(|&p| p > 0).is_some() {
        return true;
    }
    let single_target = params.ctx.is_none_or(|(_, _, total)| total <= 1);
    single_target
        && !list_com_ports()
            .iter()
            .any(|p| matches_engine_port(p, engine))
}

fn wait_for_download_port(
    engine: FlashEngine,
    params: &TargetExecutionParams<'_>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<u16, String> {
    if let Some(port) = params.port.filter(|&port| port > 0) {
        return Ok(port);
    }
    let baseline = list_com_ports();
    let mut prefer_new = false;
    let manual_mtk = matches!(engine, FlashEngine::MtkV5 | FlashEngine::MtkV6)
        && params.mtk_reboot_mode == Some("manual");
    if !manual_mtk && let Some(serial) = params.adb_serial.map(str::trim).filter(|s| !s.is_empty())
    {
        let adb = prepare_adb_download_reboot(engine, serial)?;
        trigger_adb_download_reboot(
            engine,
            &adb,
            serial,
            params.mtk_reboot_mode,
            params.ctx,
            on_progress,
        )?;
        prefer_new = true;
    }
    let wait_msg = match engine {
        FlashEngine::Unisoc => "Waiting for UNISOC download COM port…",
        _ => "Waiting for MediaTek VCOM / PreLoader COM port…",
    };
    let action_required = (!prefer_new).then_some(FlashUserAction::EnterDownloadMode);
    emit_event(
        on_progress,
        FlashStage::WaitingPort,
        wait_msg.into(),
        None,
        None,
        action_required,
        params.ctx,
    );
    let timeout = Duration::from_secs(params.port_timeout_secs.unwrap_or(60));
    Ok(wait_for_com_port(engine, &baseline, timeout, prefer_new)?.port)
}

#[allow(clippy::too_many_arguments)]
fn run_download_tool_target<F>(
    engine: FlashEngine,
    exe: &Path,
    log_path: &Path,
    used_port: &mut Option<u16>,
    params: &TargetExecutionParams<'_>,
    label: &str,
    partition_plan: &[(String, u64)],
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
    build_args: F,
) -> Result<(i32, bool, String), String>
where
    F: FnOnce(Option<u16>) -> Result<Vec<OsString>, String>,
{
    let explicit_port = params.port.filter(|&port| port > 0);
    let adb_serial = params.adb_serial.map(str::trim).filter(|s| !s.is_empty());

    if should_prelaunch_for_adb(engine, params)
        && let Some(serial) = adb_serial
    {
        let adb = prepare_adb_download_reboot(engine, serial)?;
        if let Some(port) = explicit_port {
            *used_port = Some(port);
        }
        let args = build_args(explicit_port)?;
        let port_label = explicit_port
            .map(|port| format!("COM{port}"))
            .unwrap_or_else(|| "auto USB".to_owned());
        emit_event(
            on_progress,
            FlashStage::Flashing,
            format!("Starting {label} on {port_label}…"),
            None,
            Some("prelaunch_tool"),
            None,
            params.ctx,
        );
        let reboot_mode = params.mtk_reboot_mode;
        let ctx = params.ctx;
        let mut trigger = |progress: &mut (dyn FnMut(FlashProgressEvent) + Send)| {
            trigger_adb_download_reboot(engine, &adb, serial, reboot_mode, ctx, progress)
        };
        let (exit_code, verified, tail, detected_port) = run_vendor_streaming_with_trigger(
            exe,
            &args,
            engine,
            log_path,
            params.ctx,
            partition_plan,
            on_progress,
            Some(&mut trigger),
        )?;
        if used_port.is_none()
            && let Some(port_num) = detected_port.as_deref().and_then(parse_com_port_number)
        {
            *used_port = Some(port_num);
        }
        return Ok((exit_code, verified, tail));
    }

    let port = wait_for_download_port(engine, params, on_progress)?;
    *used_port = Some(port);
    let args = build_args(Some(port))?;
    emit_event(
        on_progress,
        FlashStage::Flashing,
        format!("Flashing {label} on COM{port}…"),
        None,
        None,
        None,
        params.ctx,
    );
    run_vendor_streaming(
        exe,
        &args,
        engine,
        log_path,
        params.ctx,
        partition_plan,
        on_progress,
    )
}

fn resolve_target_file(
    resolved: &ResolvedFirmware,
    local_root: &Path,
    missing_msg: &str,
) -> Result<PathBuf, String> {
    if local_root.is_file() {
        Ok(local_root.to_path_buf())
    } else {
        let rel = resolved.selected_file.as_deref().ok_or(missing_msg)?;
        Ok(local_root.join(rel))
    }
}

fn verify_unisoc_pac_once(
    resolved: &ResolvedFirmware,
    local_root: &Path,
    ctx: Option<(&str, usize, usize)>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(), String> {
    let pac_path = resolve_target_file(resolved, local_root, "Missing PAC file path.")?;
    emit_event(
        on_progress,
        FlashStage::Verifying,
        "Verifying PAC checksums…".into(),
        Some(0),
        Some("pac_verify"),
        None,
        ctx,
    );
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let _ = super::pac::verify_pac_cancellable(
        &pac_path,
        &cancel,
        |done, total, bytes_per_sec, eta_seconds| {
            let pct = done
                .saturating_mul(100)
                .checked_div(total)
                .map(|value| value.min(100) as u8)
                .unwrap_or(100);
            on_progress(FlashProgressEvent {
                stage: FlashStage::Verifying,
                message: format!("Verifying PAC checksums ({pct}%)…"),
                percent: Some(pct),
                log_line: None,
                target_id: ctx.map(|(id, _, _)| id.to_owned()),
                target_index: ctx.map(|(_, idx, _)| idx),
                target_total: ctx.map(|(_, _, total)| total),
                bytes_per_sec,
                eta_seconds,
                substage: Some("pac_verify".to_owned()),
                action_required: None,
                current_partition: None,
                partition_percent: None,
                partition_index: None,
                partition_total: None,
            });
        },
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn execute_unisoc_target(
    resolved: &ResolvedFirmware,
    local_root: &Path,
    staging: &StagingDir,
    suffix: &str,
    log_path: &Path,
    used_port: &mut Option<u16>,
    params: &TargetExecutionParams<'_>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(i32, bool, String), String> {
    if let Some(selected) = params.selected_partitions {
        if selected.is_empty() {
            return Err("Select at least one partition to flash.".into());
        }
        return Err(
            "UNISOC PAC packages flash as a whole and do not support selective partition flashing."
                .into(),
        );
    }
    let pac_path = resolve_target_file(resolved, local_root, "Missing PAC file path.")?;
    if !params.pac_verified {
        verify_unisoc_pac_once(resolved, local_root, params.ctx, on_progress)?;
    }
    let exe = resolve_vendor_engine(FlashEngine::Unisoc, params.desktop_dir)
        .ok_or("CmdDloader.exe was not found.")?;
    let runtime = staging.path().join(format!("research-tool{suffix}"));
    let staged_exe = stage_research_tool(&exe, &runtime, params.reset)?;
    let reset = params.reset;

    run_download_tool_target(
        FlashEngine::Unisoc,
        &staged_exe,
        log_path,
        used_port,
        params,
        "UNISOC PAC",
        &[],
        on_progress,
        move |port| {
            let mut args = vec![
                OsString::from("-Pac"),
                pac_path.into_os_string(),
                OsString::from("-Version"),
                OsString::from("0"),
            ];
            if let Some(port) = port {
                args.push(OsString::from("-Port"));
                args.push(OsString::from(port.to_string()));
            }
            args.push(OsString::from("-Timeout"));
            args.push(OsString::from("60000"));
            args.push(OsString::from(if reset { "-Reset" } else { "-PowerOff" }));
            Ok(args)
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn execute_mtk_v5_target(
    resolved: &ResolvedFirmware,
    local_root: &Path,
    staging: &StagingDir,
    suffix: &str,
    log_path: &Path,
    used_port: &mut Option<u16>,
    mtk_decision: &mut Option<MtkFlashModeDecision>,
    params: &TargetExecutionParams<'_>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(i32, bool, String), String> {
    let scatter_path = resolve_target_file(resolved, local_root, "Missing scatter file path.")?;
    let scatter_text = small_text_file(&scatter_path)?;
    let (chip, storage) = parse_scatter_summary(&scatter_text)?;
    validate_scatter_images(&scatter_path)?;
    let decision = resolve_mtk_flash_mode(
        params.mtk_flash_mode,
        params.selected_partitions.is_some(),
        false,
    );
    *mtk_decision = Some(decision);
    if let Some(reason) = decision.fallback_reason {
        let msg =
            format!("MTK V5 preflight fallback: Firmware Upgrade -> Download Only ({reason}).");
        write_flash_log(log_path, std::slice::from_ref(&msg));
        emit_event(
            on_progress,
            FlashStage::Resolving,
            msg,
            None,
            Some("mtk_mode_fallback"),
            None,
            params.ctx,
        );
    }
    let pkg_dir = scatter_path.parent().unwrap_or(local_root);
    struct TempFileGuard(Option<PathBuf>);
    impl Drop for TempFileGuard {
        fn drop(&mut self) {
            if let Some(path) = self.0.take() {
                let _ = fs::remove_file(path);
            }
        }
    }
    let mut filtered_scatter_guard = TempFileGuard(None);
    let effective_scatter_path = if let Some(selected) = params.selected_partitions {
        let filtered = filter_v5_scatter(&scatter_text, selected)?;
        let filtered_path = pkg_dir.join(format!(
            ".spm-scatter-filtered-{}{suffix}.txt",
            std::process::id()
        ));
        fs::write(&filtered_path, filtered).map_err(|error| error.to_string())?;
        filtered_scatter_guard.0 = Some(filtered_path.clone());
        filtered_path
    } else {
        scatter_path.clone()
    };
    let _filtered_scatter_guard = filtered_scatter_guard;
    let (auto_da, auto_auth) = find_mtk_companion_files(pkg_dir, params.desktop_dir);
    let da_path = params
        .da_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_path)
        .transpose()?
        .or(auto_da)
        .or_else(|| resolved.da_path.clone())
        .ok_or(
            "Missing MTK Download Agent (.bin). Specify --da or place DA in the package folder.",
        )?;
    let auth_path = params
        .auth_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_path)
        .transpose()?
        .or(auto_auth)
        .or_else(|| resolved.auth_path.clone());
    let exe = resolve_vendor_engine(FlashEngine::MtkV5, params.desktop_dir)
        .ok_or("SP Flash Tool V5 was not found.")?;
    let _v5_option_guard = V5OptionIniGuard::apply(&exe, params.reset)?;
    let label = format!("MTK V5 ({chip} · {})", decision.effective.display_label());
    let config_path = staging.path().join(format!("v5-console{suffix}.xml"));
    let effective_mode = decision.effective;

    let partition_plan = build_partition_progress_plan(resolved, params.selected_partitions);
    let trace_root = v5_trace_log_root(&exe);
    let existing_dumps = trace_root
        .as_deref()
        .map(snapshot_existing_v5_dumps)
        .unwrap_or_default();
    let result = run_download_tool_target(
        FlashEngine::MtkV5,
        &exe,
        log_path,
        used_port,
        params,
        &label,
        &partition_plan,
        on_progress,
        move |port| {
            let port_name = port.map(|p| format!("COM{p}")).unwrap_or_default();
            let xml = v5_config_with_mode(
                &chip,
                storage,
                &port_name,
                &effective_scatter_path,
                &da_path,
                auth_path.as_deref(),
                effective_mode,
            );
            fs::write(&config_path, xml).map_err(|error| error.to_string())?;
            Ok(vec![OsString::from("-i"), config_path.into_os_string()])
        },
    );
    let should_capture_native = match &result {
        Err(_) => true,
        Ok((code, verified, _)) => *code != 0 || !*verified,
    };
    if should_capture_native
        && let Some(root) = trace_root.as_deref()
        && let Some((dump_dir, tail_lines)) = snapshot_new_v5_dump_tail(root, &existing_dumps, 80)
    {
        let mut lines = Vec::with_capacity(tail_lines.len() + 1);
        lines.push(format!("native_log_dir: {}", dump_dir.display()));
        lines.extend(tail_lines);
        write_flash_log(log_path, &lines);
        crate::app_log::log_event(
            "WARN",
            "flash",
            &format!("native_log_dir={}", dump_dir.display()),
        );
    }
    result
}

#[allow(clippy::too_many_arguments)]
fn execute_mtk_v6_target(
    resolved: &ResolvedFirmware,
    local_root: &Path,
    staging: &StagingDir,
    suffix: &str,
    log_path: &Path,
    used_port: &mut Option<u16>,
    mtk_decision: &mut Option<MtkFlashModeDecision>,
    params: &TargetExecutionParams<'_>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(i32, bool, String), String> {
    let xml_path = resolve_target_file(resolved, local_root, "Missing MTK V6 XML path.")?;
    let exe = resolve_vendor_engine(FlashEngine::MtkV6, params.desktop_dir)
        .ok_or("SP Flash Tool V6 was not found.")?;
    let raw_xml = small_text_file(&xml_path)?;
    let is_flash_mode = is_v6_flash_mode_xml_text(&raw_xml);
    let decision = resolve_mtk_flash_mode(
        params.mtk_flash_mode,
        params.selected_partitions.is_some(),
        !is_flash_mode,
    );
    *mtk_decision = Some(decision);
    if let Some(reason) = decision.fallback_reason {
        let msg =
            format!("MTK V6 preflight fallback: Firmware Upgrade -> Download Only ({reason}).");
        write_flash_log(log_path, std::slice::from_ref(&msg));
        emit_event(
            on_progress,
            FlashStage::Resolving,
            msg,
            None,
            Some("mtk_mode_fallback"),
            None,
            params.ctx,
        );
    }

    let partition_plan = build_partition_progress_plan(resolved, params.selected_partitions);
    if decision.effective == MtkFlashMode::FirmwareUpgrade {
        let v6_log_dir = staging.path().join(format!("v6-logs{suffix}"));
        fs::create_dir_all(&v6_log_dir).map_err(|error| error.to_string())?;
        let _ = build_v6_console_config_from_flash_mode(&xml_path, &raw_xml, &v6_log_dir, false)?;
        let xml_dir = xml_path.parent().unwrap_or(local_root);
        let (_, auto_auth) = find_mtk_companion_files(xml_dir, params.desktop_dir);
        let auth_path = params
            .auth_path
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(normalize_path)
            .transpose()?
            .or(auto_auth)
            .or_else(|| resolved.auth_path.clone());
        let reset = params.reset;
        return run_download_tool_target(
            FlashEngine::MtkV6,
            &exe,
            log_path,
            used_port,
            params,
            "MTK V6 · Firmware Upgrade",
            &partition_plan,
            on_progress,
            move |port| {
                Ok(build_v6_firmware_upgrade_args(
                    &xml_path,
                    port,
                    auth_path.as_deref(),
                    reset,
                ))
            },
        );
    }

    let console_xml = if is_flash_mode {
        let v6_log_dir = staging.path().join(format!("v6-logs{suffix}"));
        fs::create_dir_all(&v6_log_dir).map_err(|error| error.to_string())?;
        build_v6_console_config_from_flash_mode(
            &xml_path,
            &raw_xml,
            &v6_log_dir,
            params.selected_partitions.is_some(),
        )?
    } else {
        let mapping = if resolved.normalized_path != local_root && resolved.normalized_path.is_dir()
        {
            Some((resolved.normalized_path.as_path(), local_root))
        } else {
            None
        };
        v6_rebase_paths(&raw_xml, mapping)?
    };
    let filtered = if let Some(selected) = params.selected_partitions {
        filter_v6_partitions(&console_xml, selected)?
    } else {
        console_xml
    };
    let command_xml = v6_reboot(&filtered, params.reset)?;
    let preflight_xml = rewrite_v6_port(&command_xml, "COM1")?;
    validate_v6(&preflight_xml, "COM1")?;
    let config_path = staging.path().join(format!("v6-console{suffix}.xml"));

    run_download_tool_target(
        FlashEngine::MtkV6,
        &exe,
        log_path,
        used_port,
        params,
        "MTK V6 · Download Only",
        &partition_plan,
        on_progress,
        move |port| {
            let port_name = port.map(|p| format!("COM{p}")).unwrap_or_default();
            let final_xml = rewrite_v6_port(&command_xml, &port_name)?;
            validate_v6(&final_xml, &port_name)?;
            fs::write(&config_path, final_xml).map_err(|error| error.to_string())?;
            Ok(vec![OsString::from("-i"), config_path.into_os_string()])
        },
    )
}

fn execute_fastboot_target(
    resolved: &ResolvedFirmware,
    local_root: &Path,
    log_path: &Path,
    params: &TargetExecutionParams<'_>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(i32, bool, String), String> {
    let fastboot = resolve_fastboot()?;
    let mut images = resolved.partitions.clone();
    if images.len() == 1
        && let Some(override_part) = params.partition.map(str::trim).filter(|s| !s.is_empty())
    {
        if !FASTBOOT_PARTITIONS.contains(&override_part) {
            return Err(format!("Unsupported Fastboot partition: {override_part}"));
        }
        images[0].partition = override_part.to_owned();
    }
    if let Some(selected) = params.selected_partitions {
        images = filter_fastboot_images(images, selected)?;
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
                    Some("adb_reboot"),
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
                wait_for_fastboot_serial_excluding(&fastboot, Some(adb_serial), &existing, timeout)?
            } else {
                return Err(
                    "Select a Fastboot or ADB device before flashing Fastboot images.".into(),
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
            Some("fastbootd_switch"),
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
        let (start_percent, end_percent) = fastboot_partition_percents(idx, total_images);
        on_progress(FlashProgressEvent {
            stage: FlashStage::Flashing,
            message: format!("Flashing {} ({}/{})…", img.partition, idx + 1, total_images),
            percent: Some(start_percent),
            log_line: None,
            target_id: params.ctx.map(|(id, _, _)| id.to_owned()),
            target_index: params.ctx.map(|(_, i, _)| i),
            target_total: params.ctx.map(|(_, _, total)| total),
            bytes_per_sec: None,
            eta_seconds: None,
            substage: Some("partition_write".into()),
            action_required: None,
            current_partition: Some(img.partition.clone()),
            partition_percent: Some(0),
            partition_index: Some(idx + 1),
            partition_total: Some(total_images),
        });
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
        on_progress(FlashProgressEvent {
            stage: FlashStage::Flashing,
            message: format!("Flashed {} ({}/{})", img.partition, idx + 1, total_images),
            percent: Some(end_percent),
            log_line: None,
            target_id: params.ctx.map(|(id, _, _)| id.to_owned()),
            target_index: params.ctx.map(|(_, i, _)| i),
            target_total: params.ctx.map(|(_, _, total)| total),
            bytes_per_sec: None,
            eta_seconds: None,
            substage: Some("partition_write".into()),
            action_required: None,
            current_partition: Some(img.partition.clone()),
            partition_percent: Some(100),
            partition_index: Some(idx + 1),
            partition_total: Some(total_images),
        });
        if !res.is_empty() {
            outputs.push(res);
        }
    }
    if params.reset {
        emit_event(
            on_progress,
            FlashStage::Rebooting,
            "Rebooting device…".into(),
            None,
            Some("post_flash_reboot"),
            None,
            params.ctx,
        );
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
        write_flash_log(log_path, &["--- fastboot output ---".into()]);
        write_flash_log(log_path, &outputs);
    }
    Ok((0, true, outputs.join("\n")))
}

fn execute_target_with_payload(
    resolved: &ResolvedFirmware,
    engine: FlashEngine,
    local_root: &Path,
    staging: &StagingDir,
    params: TargetExecutionParams<'_>,
    batch_guards: Option<&mut Vec<ActiveLogGuard>>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<DirectFlashResult, String> {
    let started_at = Instant::now();
    let cache_root = params.cache_root;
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
    let attempt_id = format!("{stamp}-{}-{}{suffix}", std::process::id(), next_log_seq());
    let log_path = log_dir.join(format!("flash-{attempt_id}.log"));
    let active_guard = active_flash_log_guard(&log_path);
    let _local_guard = if let Some(guards) = batch_guards {
        guards.push(active_guard);
        None
    } else {
        Some(active_guard)
    };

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

    let header_ok = write_flash_log(
        &log_path,
        &[
            "=== SPM Self-Test Direct Flash Log ===".into(),
            format!("attempt_id: {attempt_id}"),
            format!("timestamp: {}", chrono::Utc::now().to_rfc3339()),
            format!("app_version: {}", env!("CARGO_PKG_VERSION")),
            format!("pid: {}", std::process::id()),
            format!("engine: {engine:?}"),
            format!("input_path: {}", resolved.input_path),
            format!("execution_root: {}", local_root.display()),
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
            format!(
                "mtk_flash_mode: {}",
                params.mtk_flash_mode.unwrap_or_default().as_str()
            ),
        ],
    );

    let mut mtk_decision: Option<MtkFlashModeDecision> = None;
    let run_result = match engine {
        FlashEngine::Unisoc => execute_unisoc_target(
            resolved,
            local_root,
            staging,
            &suffix,
            &log_path,
            &mut used_port,
            &params,
            on_progress,
        ),
        FlashEngine::MtkV5 => execute_mtk_v5_target(
            resolved,
            local_root,
            staging,
            &suffix,
            &log_path,
            &mut used_port,
            &mut mtk_decision,
            &params,
            on_progress,
        ),
        FlashEngine::MtkV6 => execute_mtk_v6_target(
            resolved,
            local_root,
            staging,
            &suffix,
            &log_path,
            &mut used_port,
            &mut mtk_decision,
            &params,
            on_progress,
        ),
        FlashEngine::Fastboot => {
            execute_fastboot_target(resolved, local_root, &log_path, &params, on_progress)
        }
    };

    let (process_exit_code, verified, output) = match run_result {
        Ok(tuple) => tuple,
        Err(err) => {
            let footer_ok = write_flash_log(
                &log_path,
                &[
                    "\n=== Flash Failed ===".into(),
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
            let is_user_abort = {
                let lower = err.to_ascii_lowercase();
                lower.contains("aborted") || err == "Flashing was forcibly aborted by user."
            };
            crate::app_log::log_event(
                if is_user_abort { "WARN" } else { "ERROR" },
                "flash",
                &format!(
                    "failed attempt={attempt_id} elapsed={:.2}s error={err}",
                    started_at.elapsed().as_secs_f64()
                ),
            );
            prune_flash_logs_excluding(cache_root, std::slice::from_ref(&log_path));
            if has_exact_log_marker(&err, &log_path) {
                return Err(err);
            }
            if (header_ok || footer_ok) && log_path.is_file() {
                return Err(format!("{err} Log: {}", log_path.display()));
            }
            return Err(err);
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

    let footer_ok = write_flash_log(
        &log_path,
        &[
            "\n=== Flash Completed ===".into(),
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
    prune_flash_logs_excluding(cache_root, std::slice::from_ref(&log_path));
    let log_available = (header_ok || footer_ok) && log_path.is_file();

    emit_event(
        on_progress,
        FlashStage::Done,
        "Firmware flashing completed.".into(),
        Some(batch_done_percent(params.ctx)),
        None,
        None,
        params.ctx,
    );

    Ok(DirectFlashResult {
        schema_version: 1,
        attempt_id: Some(attempt_id),
        engine,
        verified,
        process_exit_code,
        write_confirmation,
        adb_reconnect,
        log_path: log_available.then_some(log_path),
        output: final_output,
        resolved_file: resolved_label,
        port: used_port,
        adb_serial: final_adb_serial,
        adb_boot_completed,
        adb_build_id,
        mtk_flash_mode: mtk_decision.map(|d| d.effective),
        mtk_fallback_reason: mtk_decision
            .and_then(|d| d.fallback_reason)
            .map(str::to_owned),
    })
}

fn resolve_and_stage_for_execution(
    path: &str,
    candidate: Option<&str>,
    cache_root: &Path,
    desktop_dir: Option<&Path>,
    resolving_msg: &str,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<(ResolvedFirmware, FlashEngine, StagingDir, PathBuf), String> {
    reset_prepare_cancel();
    emit_event(
        on_progress,
        FlashStage::Resolving,
        resolving_msg.to_owned(),
        None,
        None,
        None,
        None,
    );
    let resolved = resolve_version(path, candidate, desktop_dir)?;
    let engine = resolved.engine.ok_or_else(|| {
        "Multiple firmware candidates found; specify which candidate to flash.".to_owned()
    })?;
    if !resolved.engine_available {
        return Err(resolved
            .engine_hint
            .unwrap_or_else(|| "Required flashing engine is not installed.".into()));
    }
    let mut staging = StagingDir::create(cache_root)?;
    let local_root = execution_payload(&resolved, &mut staging, on_progress)?;
    Ok((resolved, engine, staging, local_root))
}

pub fn execute_version(
    options: DirectFlashOptions,
    cache_root: &Path,
    desktop_dir: Option<&Path>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<DirectFlashResult, String> {
    let (resolved, engine, staging, local_root) = resolve_and_stage_for_execution(
        &options.path,
        options.candidate.as_deref(),
        cache_root,
        desktop_dir,
        "Resolving firmware version…",
        on_progress,
    )?;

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
            mtk_flash_mode: options.mtk_flash_mode,
            selected_partitions: options.selected_partitions.as_deref(),
            pac_verified: false,
            ctx: None,
        },
        None,
        on_progress,
    )
}

pub fn execute_batch(
    options: DirectFlashBatchOptions,
    cache_root: &Path,
    desktop_dir: Option<&Path>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> Result<DirectFlashBatchResult, String> {
    if options.targets.is_empty() {
        return Err("Select at least one target device to run a batch flash.".into());
    }
    let (resolved, engine, staging, local_root) = resolve_and_stage_for_execution(
        &options.path,
        options.candidate.as_deref(),
        cache_root,
        desktop_dir,
        "Resolving firmware version for batch queue…",
        on_progress,
    )?;
    let resolved_file = resolved
        .selected_file
        .clone()
        .unwrap_or_else(|| options.path.clone());

    if engine == FlashEngine::Unisoc {
        verify_unisoc_pac_once(&resolved, &local_root, None, on_progress)?;
    }

    let total = options.targets.len();
    let mut outcomes = Vec::with_capacity(total);
    let mut passed = 0_usize;
    let mut failed = 0_usize;

    let mut batch_guards = Vec::with_capacity(total);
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
            Some(((idx * 100) / total) as u8),
            Some("batch_target_start"),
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
                mtk_flash_mode: options.mtk_flash_mode,
                selected_partitions: options.selected_partitions.as_deref(),
                pac_verified: engine == FlashEngine::Unisoc,
                ctx,
            },
            Some(&mut batch_guards),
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
                    Some("target_failed"),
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

fn fastboot_partition_percents(idx: usize, total_images: usize) -> (u8, u8) {
    if total_images == 0 {
        return (0, 100);
    }
    let start = ((idx * 100) / total_images).min(100) as u8;
    let end = (((idx + 1) * 100) / total_images).min(100) as u8;
    (start, end)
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
        FastbootImage, FlashProgressEvent, FlashStage, FlashUserAction, batch_done_percent,
        fastboot_partition_percents, filter_fastboot_images,
    };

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
    fn computes_fastboot_partition_start_and_end_percents() {
        assert_eq!(fastboot_partition_percents(0, 1), (0, 100));
        assert_eq!(fastboot_partition_percents(0, 4), (0, 25));
        assert_eq!(fastboot_partition_percents(1, 4), (25, 50));
        assert_eq!(fastboot_partition_percents(3, 4), (75, 100));
    }

    #[test]
    fn serializes_progress_event_substage_and_action_required_in_camel_case() {
        let event = FlashProgressEvent {
            stage: FlashStage::WaitingPort,
            message: "Waiting for MediaTek VCOM / PreLoader COM port…".into(),
            percent: None,
            log_line: None,
            target_id: None,
            target_index: None,
            target_total: None,
            bytes_per_sec: None,
            eta_seconds: None,
            substage: Some("adb_unauthorized".into()),
            action_required: Some(FlashUserAction::EnterDownloadMode),
            current_partition: None,
            partition_percent: None,
            partition_index: None,
            partition_total: None,
        };
        let json = serde_json::to_value(&event).unwrap();
        assert_eq!(json["substage"], "adb_unauthorized");
        assert_eq!(json["actionRequired"], "enter_download_mode");

        let plain = FlashProgressEvent {
            stage: FlashStage::Flashing,
            message: "Flashing".into(),
            percent: Some(50),
            log_line: None,
            target_id: None,
            target_index: None,
            target_total: None,
            bytes_per_sec: None,
            eta_seconds: None,
            substage: None,
            action_required: None,
            current_partition: None,
            partition_percent: None,
            partition_index: None,
            partition_total: None,
        };
        let plain_json = serde_json::to_value(&plain).unwrap();
        assert!(plain_json.get("substage").is_none());
        assert!(plain_json.get("actionRequired").is_none());
    }

    #[test]
    fn filters_fastboot_images_by_selected_partitions_and_rejects_empty() {
        let images = vec![
            FastbootImage {
                partition: "boot".into(),
                file_name: "boot.img".into(),
                relative_path: "boot.img".into(),
            },
            FastbootImage {
                partition: "vendor_boot".into(),
                file_name: "vendor_boot.img".into(),
                relative_path: "vendor_boot.img".into(),
            },
            FastbootImage {
                partition: "system".into(),
                file_name: "system.img".into(),
                relative_path: "system.img".into(),
            },
        ];

        assert!(filter_fastboot_images(images.clone(), &[]).is_err());
        assert!(filter_fastboot_images(images.clone(), &["recovery".into()]).is_err());

        let filtered =
            filter_fastboot_images(images, &["BOOT".into(), "vendor_boot".into()]).unwrap();
        assert_eq!(filtered.len(), 2);
        assert_eq!(filtered[0].partition, "boot");
        assert_eq!(filtered[1].partition, "vendor_boot");
    }

    #[test]
    fn parse_com_port_number_handles_multibyte_utf8_without_panicking() {
        assert_eq!(super::parse_com_port_number("测COM1"), None);
        assert_eq!(super::parse_com_port_number("固件"), None);
        assert_eq!(super::parse_com_port_number("COM9"), Some(9));
        assert_eq!(super::parse_com_port_number("com14"), Some(14));
        assert_eq!(super::parse_com_port_number("COM0"), None);
    }

    #[test]
    fn exact_log_marker_ignores_unrelated_vendor_log_substring() {
        let actual = std::path::Path::new("/tmp/direct-flash-logs/flash-1-2-0.log");
        assert!(!super::has_exact_log_marker(
            "Vendor tool failed. Log: bogus/output",
            actual
        ));
        assert!(super::has_exact_log_marker(
            "Vendor tool failed. Log: /tmp/direct-flash-logs/flash-1-2-0.log",
            actual
        ));
    }
}
