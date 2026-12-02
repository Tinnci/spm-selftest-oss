use std::path::PathBuf;

use serde::Deserialize;
use spm_selftest::flash_core::{
    self, BatchTargetSpec, ComPortInfo, DirectFlashBatchOptions, DirectFlashBatchResult,
    DirectFlashOptions, DirectFlashResult, FirmwareCacheOverview, FlashEngine, FlashHistoryEntry,
    FlashProgressEvent, FlashToolKind, FlashToolsOverview, ResolvedFirmware, TargetDiscovery,
    ToolConfigureResult, ToolScanResult,
};
use tauri::{AppHandle, Manager, ipc::Channel};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectFlashCommandRequest {
    path: String,
    candidate: Option<String>,
    adb_serial: Option<String>,
    fastboot_serial: Option<String>,
    expected_product: Option<String>,
    partition: Option<String>,
    port: Option<u16>,
    da_path: Option<String>,
    auth_path: Option<String>,
    reset: bool,
    wait_adb: bool,
    mtk_reboot_mode: Option<String>,
    chinese: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectFlashBatchCommandRequest {
    path: String,
    candidate: Option<String>,
    targets: Vec<BatchTargetSpec>,
    expected_product: Option<String>,
    partition: Option<String>,
    da_path: Option<String>,
    auth_path: Option<String>,
    reset: bool,
    wait_adb: bool,
    continue_on_error: bool,
    mtk_reboot_mode: Option<String>,
    chinese: bool,
}

#[tauri::command]
pub async fn flash_resolve_version(
    app: AppHandle,
    path: String,
    candidate: Option<String>,
) -> Result<ResolvedFirmware, String> {
    if crate::firmware_source::python_download::is_approved_remote_firmware(&path) {
        return Err(
            "This configured SMB firmware must be downloaded locally before inspection. Click Download and inspect locally."
                .into(),
        );
    }
    let desktop = app.path().desktop_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        flash_core::resolve_version(&path, candidate.as_deref(), desktop.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_com_ports() -> Result<Vec<ComPortInfo>, String> {
    tauri::async_runtime::spawn_blocking(flash_core::list_com_ports)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn flash_discover_targets(
    app: AppHandle,
    path: Option<String>,
    candidate: Option<String>,
) -> Result<TargetDiscovery, String> {
    let desktop = app.path().desktop_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved = path
            .as_deref()
            .map(str::trim)
            .filter(|s| {
                !s.is_empty()
                    && !crate::firmware_source::python_download::is_approved_remote_firmware(s)
            })
            .and_then(|p| {
                flash_core::resolve_version(p, candidate.as_deref(), desktop.as_deref()).ok()
            });
        flash_core::discover_targets(resolved.as_ref())
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn flash_pick_path(app: AppHandle, kind: String) -> Result<Option<String>, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    match kind.as_str() {
        "folder" => {
            app.dialog().file().pick_folder(move |folder| {
                let _ = send.send(
                    folder
                        .and_then(|path| path.into_path().ok())
                        .map(|path| path.to_string_lossy().into_owned()),
                );
            });
        }
        "da" => {
            app.dialog()
                .file()
                .add_filter("Download Agent", &["bin"])
                .pick_file(move |file| {
                    let _ = send.send(
                        file.and_then(|path| path.into_path().ok())
                            .map(|path| path.to_string_lossy().into_owned()),
                    );
                });
        }
        "auth" => {
            app.dialog()
                .file()
                .add_filter("OEM Auth", &["auth"])
                .pick_file(move |file| {
                    let _ = send.send(
                        file.and_then(|path| path.into_path().ok())
                            .map(|path| path.to_string_lossy().into_owned()),
                    );
                });
        }
        "tool" => {
            app.dialog()
                .file()
                .add_filter("Flashing tool", &["exe", "lnk"])
                .pick_file(move |file| {
                    let _ = send.send(
                        file.and_then(|path| path.into_path().ok())
                            .map(|path| path.to_string_lossy().into_owned()),
                    );
                });
        }
        _ => {
            app.dialog()
                .file()
                .add_filter("Firmware package", &["pac", "zip", "img", "xml", "txt"])
                .pick_file(move |file| {
                    let _ = send.send(
                        file.and_then(|path| path.into_path().ok())
                            .map(|path| path.to_string_lossy().into_owned()),
                    );
                });
        }
    }
    Ok(receive.await.ok().flatten())
}

#[tauri::command]
pub async fn flash_history_list() -> Result<Vec<FlashHistoryEntry>, String> {
    tauri::async_runtime::spawn_blocking(flash_core::history::load_history)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_history_clear() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(flash_core::history::clear_history)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_tools_overview(app: AppHandle) -> Result<FlashToolsOverview, String> {
    let desktop = app.path().desktop_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        flash_core::tools::tools_overview(desktop.as_deref())
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn flash_tools_scan(app: AppHandle) -> Result<ToolScanResult, String> {
    let desktop = app.path().desktop_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        flash_core::tools::scan_for_tools(desktop.as_deref(), true)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_tools_configure_path(
    app: AppHandle,
    path: String,
    kind: Option<FlashToolKind>,
) -> Result<ToolConfigureResult, String> {
    let desktop = app.path().desktop_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        flash_core::tools::configure_from_path(&path, kind, desktop.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_tools_reset(
    app: AppHandle,
    kind: Option<FlashToolKind>,
) -> Result<FlashToolsOverview, String> {
    let desktop = app.path().desktop_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        flash_core::tools::reset_tools(kind, desktop.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_cache_overview() -> Result<FirmwareCacheOverview, String> {
    tauri::async_runtime::spawn_blocking(flash_core::cache::cache_overview)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_cache_update_config(
    enabled: bool,
    cache_dir: Option<String>,
    max_gb: u64,
) -> Result<FirmwareCacheOverview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        flash_core::cache::update_cache_config(enabled, cache_dir, max_gb)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_cache_pin_entry(
    key: String,
    pinned: bool,
) -> Result<FirmwareCacheOverview, String> {
    tauri::async_runtime::spawn_blocking(move || flash_core::cache::set_entry_pinned(&key, pinned))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_cache_delete_entry(key: String) -> Result<FirmwareCacheOverview, String> {
    tauri::async_runtime::spawn_blocking(move || flash_core::cache::delete_entry(&key))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_cache_clear(include_pinned: bool) -> Result<FirmwareCacheOverview, String> {
    tauri::async_runtime::spawn_blocking(move || flash_core::cache::clear_cache(include_pinned))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn flash_enter_download_mode(
    app: AppHandle,
    serial: String,
    vendor: String,
    mode: Option<String>,
    chinese: bool,
) -> Result<bool, String> {
    let _guard = super::flashing::FLASH
        .try_lock()
        .map_err(|_| "A device operation is already running.")?;
    if !flash_core::resolve::is_token(&serial) {
        return Err("Invalid USB device serial.".into());
    }
    let adb = flash_core::resolve::resolve_adb().ok_or("ADB was not found.")?;
    let props =
        spm_selftest::self_test::run_adb(&adb, &["-s", &serial, "shell", "getprop"]).await?;
    let actual_vendor =
        spm_selftest::soc::from_props(&spm_selftest::self_test::parse_getprop_map(&props)).0;
    if actual_vendor != vendor {
        return Err(format!(
            "Device {serial} reported SoC '{actual_vendor}', expected '{vendor}'."
        ));
    }
    let args: Vec<&str> = match vendor.as_str() {
        "Unisoc" => vec!["-s", &serial, "reboot", "autodloader"],
        "MediaTek" => {
            if mode.as_deref() == Some("download") {
                vec!["-s", &serial, "reboot", "download"]
            } else {
                vec!["-s", &serial, "reboot"]
            }
        }
        _ => {
            return Err(
                "Download mode reboot is supported for UNISOC and MediaTek ADB devices.".into(),
            );
        }
    };
    let command = format!("adb {}", args.join(" "));
    let message = if chinese {
        format!("确认重启设备 {serial} 进入下载模式？\n{command}")
    } else {
        format!("Reboot {serial} into download mode?\n{command}")
    };
    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(message)
        .title(if chinese {
            "确认进入下载模式"
        } else {
            "Enter download mode"
        })
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |confirmed| {
            let _ = send.send(confirmed);
        });
    if !receive.await.unwrap_or(false) {
        return Ok(false);
    }
    spm_selftest::self_test::run_adb(&adb, &args).await?;
    Ok(true)
}

fn engine_label(engine: FlashEngine) -> &'static str {
    match engine {
        FlashEngine::Unisoc => "UNISOC CmdDloader (PAC)",
        FlashEngine::MtkV5 => "MTK SP Flash Tool V5",
        FlashEngine::MtkV6 => "MTK SP Flash Tool V6",
        FlashEngine::Fastboot => "Android Fastboot",
    }
}

fn extract_log_path_from_error(err: &str) -> Option<PathBuf> {
    let idx = err.rfind("Log: ")?;
    let candidate = err[idx + 5..].trim();
    if candidate.is_empty() {
        None
    } else {
        Some(PathBuf::from(candidate))
    }
}

fn classify_history_outcome_err(err: &str) -> String {
    let lower = err.to_ascii_lowercase();
    if lower.contains("download port not detected")
        || lower.contains("waiting for a download com port")
        || lower.contains("waiting for fastboot device")
        || lower.contains("unresolved download com port")
        || lower.contains("search usb port timed out")
    {
        return "port_not_detected".into();
    }
    if lower.contains("handshake failed")
        || lower.contains("0xc0010001")
        || lower.contains("s_brom_")
        || lower.contains("status_brom_")
        || lower.contains("connect brom failed")
    {
        return "handshake_failed".into();
    }
    "failed".into()
}

fn make_history_entry(
    input_path: &str,
    resolved_file: &str,
    engine: FlashEngine,
    target_label: &str,
    serial: Option<String>,
    port: Option<u16>,
    outcome: Result<&DirectFlashResult, &str>,
) -> FlashHistoryEntry {
    let now = chrono::Utc::now();
    let id = format!("{}-{}", now.timestamp_millis(), std::process::id());
    match outcome {
        Ok(res) => {
            let outcome_kind = match res.adb_reconnect {
                flash_core::AdbReconnectStatus::Connected => "written_verified",
                flash_core::AdbReconnectStatus::Unauthorized => "written_unauthorized",
                flash_core::AdbReconnectStatus::TimedOut
                | flash_core::AdbReconnectStatus::AdbMissing
                | flash_core::AdbReconnectStatus::Skipped => "written_unverified",
            };
            FlashHistoryEntry {
                id,
                timestamp: now.to_rfc3339(),
                input_path: input_path.to_owned(),
                resolved_file: res.resolved_file.clone(),
                engine: res.engine,
                target_label: target_label.to_owned(),
                serial: res.adb_serial.clone().or(serial),
                port: res.port.or(port),
                status: "passed".into(),
                verified: res.verified,
                error: flash_core::execute::vendor_exit_warning(res.process_exit_code),
                log_path: res.log_path.clone(),
                adb_reconnect: Some(res.adb_reconnect),
                outcome_kind: Some(outcome_kind.into()),
            }
        }
        Err(err) => FlashHistoryEntry {
            id,
            timestamp: now.to_rfc3339(),
            input_path: input_path.to_owned(),
            resolved_file: resolved_file.to_owned(),
            engine,
            target_label: target_label.to_owned(),
            serial,
            port,
            status: "failed".into(),
            verified: false,
            error: Some(err.to_owned()),
            log_path: extract_log_path_from_error(err),
            adb_reconnect: None,
            outcome_kind: Some(classify_history_outcome_err(err)),
        },
    }
}

#[tauri::command]
pub async fn flash_execute_version(
    app: AppHandle,
    request: DirectFlashCommandRequest,
    progress: Channel<FlashProgressEvent>,
) -> Result<Option<DirectFlashResult>, String> {
    let guard = super::flashing::FLASH
        .try_lock()
        .map_err(|_| "A device operation is already running.")?;

    let desktop = app.path().desktop_dir().ok();
    let cache_root = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;

    let path_for_resolve = request.path.clone();
    let candidate_for_resolve = request.candidate.clone();
    let desktop_for_resolve = desktop.clone();
    let resolved = tauri::async_runtime::spawn_blocking(move || {
        flash_core::resolve_version(
            &path_for_resolve,
            candidate_for_resolve.as_deref(),
            desktop_for_resolve.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())??;

    let engine = resolved.engine.ok_or_else(|| {
        "Multiple firmware candidates found; select a specific firmware file first.".to_owned()
    })?;
    if !resolved.engine_available {
        return Err(resolved
            .engine_hint
            .unwrap_or_else(|| "Required flashing tool is not installed.".into()));
    }

    let file_label = resolved
        .selected_file
        .clone()
        .unwrap_or_else(|| request.path.clone());
    let target_label = if let Some(port) = request.port {
        format!("COM{port}")
    } else if let Some(serial) = request.fastboot_serial.as_deref().filter(|s| !s.is_empty()) {
        format!("Fastboot: {serial}")
    } else if let Some(serial) = request.adb_serial.as_deref().filter(|s| !s.is_empty()) {
        format!("ADB: {serial}")
    } else if request.chinese {
        "自动检测下载端口".to_owned()
    } else {
        "Auto-detect download COM port".to_owned()
    };

    let storage_note = flash_core::resolve::package_storage_summary(
        &resolved,
        desktop.as_deref(),
        request.chinese,
    );
    let reboot_action_note =
        flash_core::resolve::v6_reboot_action_note(&resolved, request.reset, request.chinese);

    let heading = if request.chinese {
        "确认直接刷写该版本固件？"
    } else {
        "Confirm direct firmware version flash?"
    };
    let mut message = if request.chinese {
        format!(
            "{heading}\n引擎：{}\n版本：{}\n目标：{}\n刷写后重启：{}",
            engine_label(engine),
            file_label,
            target_label,
            if request.reset { "是" } else { "否" }
        )
    } else {
        format!(
            "{heading}\nEngine: {}\nFirmware: {}\nTarget: {}\nReboot after flash: {}",
            engine_label(engine),
            file_label,
            target_label,
            if request.reset { "Yes" } else { "No" }
        )
    };
    if let Some(note) = reboot_action_note {
        message.push('\n');
        message.push_str(&note);
    }
    if let Some(note) = storage_note {
        message.push('\n');
        message.push_str(&note);
    }

    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(message)
        .title(if request.chinese {
            "确认刷写版本"
        } else {
            "Confirm version flash"
        })
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |confirmed| {
            let _ = send.send(confirmed);
        });
    if !receive.await.unwrap_or(false) {
        return Ok(None);
    }

    let input_path = request.path.clone();
    let serial_copy = request
        .adb_serial
        .clone()
        .or_else(|| request.fastboot_serial.clone());
    let port_copy = request.port;
    let options = DirectFlashOptions {
        path: request.path,
        candidate: request.candidate,
        adb_serial: request.adb_serial,
        fastboot_serial: request.fastboot_serial,
        expected_product: request.expected_product,
        partition: request.partition,
        port: request.port,
        da_path: request.da_path,
        auth_path: request.auth_path,
        reset: request.reset,
        wait_adb: request.wait_adb,
        port_timeout_secs: Some(60),
        mtk_reboot_mode: request.mtk_reboot_mode,
    };

    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let mut emit = |event: FlashProgressEvent| {
            let _ = progress.send(event);
        };
        let outcome =
            flash_core::execute_version(options, &cache_root, desktop.as_deref(), &mut emit);
        let entry = match &outcome {
            Ok(res) => make_history_entry(
                &input_path,
                &file_label,
                engine,
                &target_label,
                serial_copy,
                port_copy,
                Ok(res),
            ),
            Err(err) => make_history_entry(
                &input_path,
                &file_label,
                engine,
                &target_label,
                serial_copy,
                port_copy,
                Err(err.as_str()),
            ),
        };
        let _ = flash_core::history::append_history(entry);
        outcome
    })
    .await
    .map_err(|error| error.to_string())??;

    Ok(Some(result))
}

#[tauri::command]
pub async fn flash_execute_batch(
    app: AppHandle,
    request: DirectFlashBatchCommandRequest,
    progress: Channel<FlashProgressEvent>,
) -> Result<Option<DirectFlashBatchResult>, String> {
    let guard = super::flashing::FLASH
        .try_lock()
        .map_err(|_| "A device operation is already running.")?;
    if request.targets.is_empty() {
        return Err("Select at least one target device to run a batch flash.".into());
    }

    let desktop = app.path().desktop_dir().ok();
    let cache_root = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;

    let path_for_resolve = request.path.clone();
    let candidate_for_resolve = request.candidate.clone();
    let desktop_for_resolve = desktop.clone();
    let resolved = tauri::async_runtime::spawn_blocking(move || {
        flash_core::resolve_version(
            &path_for_resolve,
            candidate_for_resolve.as_deref(),
            desktop_for_resolve.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())??;

    let engine = resolved.engine.ok_or_else(|| {
        "Multiple firmware candidates found; select a specific firmware file first.".to_owned()
    })?;
    if !resolved.engine_available {
        return Err(resolved
            .engine_hint
            .unwrap_or_else(|| "Required flashing tool is not installed.".into()));
    }

    let file_label = resolved
        .selected_file
        .clone()
        .unwrap_or_else(|| request.path.clone());
    let target_list: Vec<_> = request
        .targets
        .iter()
        .map(|item| item.label.as_str())
        .collect();
    let message = if request.chinese {
        format!(
            "确认按队列依次刷写 {} 台设备？\n引擎：{}\n版本：{}\n目标：\n- {}",
            request.targets.len(),
            engine_label(engine),
            file_label,
            target_list.join("\n- ")
        )
    } else {
        format!(
            "Confirm sequential batch flash to {} devices?\nEngine: {}\nFirmware: {}\nTargets:\n- {}",
            request.targets.len(),
            engine_label(engine),
            file_label,
            target_list.join("\n- ")
        )
    };

    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(message)
        .title(if request.chinese {
            "确认批量刷写"
        } else {
            "Confirm batch flash"
        })
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |confirmed| {
            let _ = send.send(confirmed);
        });
    if !receive.await.unwrap_or(false) {
        return Ok(None);
    }

    let input_path = request.path.clone();
    let targets_copy = request.targets.clone();
    let options = DirectFlashBatchOptions {
        path: request.path,
        candidate: request.candidate,
        targets: request.targets,
        expected_product: request.expected_product,
        partition: request.partition,
        da_path: request.da_path,
        auth_path: request.auth_path,
        reset: request.reset,
        wait_adb: request.wait_adb,
        continue_on_error: request.continue_on_error,
        port_timeout_secs: Some(60),
        mtk_reboot_mode: request.mtk_reboot_mode,
    };

    let batch = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let mut emit = |event: FlashProgressEvent| {
            let _ = progress.send(event);
        };
        let result =
            flash_core::execute_batch(options, &cache_root, desktop.as_deref(), &mut emit)?;
        for outcome in &result.outcomes {
            let spec = targets_copy
                .iter()
                .find(|item| item.id == outcome.target_id);
            let serial =
                spec.and_then(|s| s.adb_serial.clone().or_else(|| s.fastboot_serial.clone()));
            let port = spec.and_then(|s| s.port);
            let entry = match (&outcome.result, &outcome.error) {
                (Some(res), _) => make_history_entry(
                    &input_path,
                    &result.resolved_file,
                    result.engine,
                    &outcome.target_label,
                    serial,
                    port,
                    Ok(res),
                ),
                (None, Some(err)) => make_history_entry(
                    &input_path,
                    &result.resolved_file,
                    result.engine,
                    &outcome.target_label,
                    serial,
                    port,
                    Err(err.as_str()),
                ),
                _ => continue,
            };
            let _ = flash_core::history::append_history(entry);
        }
        Ok::<DirectFlashBatchResult, String>(result)
    })
    .await
    .map_err(|error| error.to_string())??;

    Ok(Some(batch))
}

#[tauri::command]
pub fn flash_cancel_prepare() -> bool {
    flash_core::execute::request_prepare_cancel();
    true
}
