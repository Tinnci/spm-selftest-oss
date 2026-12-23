use std::path::PathBuf;

use serde::Deserialize;
use spm_selftest::flash_core::{
    self, BatchTargetSpec, CacheEntry, CachedFirmwareMatch, ComPortInfo, DirectFlashBatchOptions,
    DirectFlashBatchResult, DirectFlashOptions, DirectFlashResult, FirmwareCacheOverview,
    FlashEngine, FlashHistoryEntry, FlashProgressEvent, FlashToolKind, FlashToolsOverview,
    MtkFlashMode, ResolvedFirmware, TargetDiscovery, ToolConfigureResult, ToolScanResult,
};
use tauri::{AppHandle, Manager, ipc::Channel};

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
    #[serde(default)]
    mtk_flash_mode: Option<MtkFlashMode>,
    #[serde(default)]
    selected_partitions: Option<Vec<String>>,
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
    #[serde(default)]
    mtk_flash_mode: Option<MtkFlashMode>,
    #[serde(default)]
    selected_partitions: Option<Vec<String>>,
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
            "[remote_smb_unsupported] This configured SMB firmware must be downloaded locally before inspection. Click Download and inspect locally."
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
    let picked = if kind == "folder" {
        spm_selftest::dialog_util::pick_folder(&app, |dialog| dialog).await
    } else {
        let (title, exts): (&str, &[&str]) = match kind.as_str() {
            "da" => ("Download Agent", &["bin"]),
            "auth" => ("OEM Auth", &["auth"]),
            "tool" => ("Flashing tool", &["exe", "lnk"]),
            _ => ("Firmware package", &["pac", "zip", "img", "xml", "txt"]),
        };
        spm_selftest::dialog_util::pick_file(&app, |dialog| dialog.add_filter(title, exts)).await
    };
    Ok(picked.map(|path| path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn flash_history_list(app: AppHandle) -> Result<Vec<FlashHistoryEntry>, String> {
    let dir =
        flash_core::logs::resolve_flash_cache_root(app.path().app_cache_dir().ok().as_deref()).ok();
    tauri::async_runtime::spawn_blocking(move || {
        let mut entries = flash_core::history::load_history()?;
        if let Some(dir) = dir {
            flash_core::history::enrich_failures(&mut entries, &dir.join("direct-flash-logs"))
        }
        Ok(entries)
    })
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
pub async fn flash_cache_open_extracted(app: AppHandle, key: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    tauri::async_runtime::spawn_blocking(move || {
        let path = flash_core::cache::extracted_dir(&key)?;
        app.opener()
            .open_path(path.to_string_lossy(), None::<String>)
            .map_err(|e| e.to_string())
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
pub async fn flash_cache_migrate_short(
    app: AppHandle,
    zh: bool,
) -> Result<Option<FirmwareCacheOverview>, String> {
    let Some(parent) = spm_selftest::dialog_util::pick_folder(&app, |d| d).await else {
        return Ok(None);
    };
    let new = parent.join("SPM");
    let prompt = if zh {
        "将缓存复制到以下新目录并切换？原文件会保留。"
    } else {
        "Copy the firmware cache here and switch to it? Original files will be retained."
    };
    if !spm_selftest::dialog_util::confirm_warning(
        &app,
        None,
        format!("{prompt}\n{}", new.display()),
    )
    .await
    {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || flash_core::cache::migrate_short(&new).map(Some))
        .await
        .map_err(|e| e.to_string())?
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
pub async fn flash_cache_find_for_source(path: String) -> Result<CachedFirmwareMatch, String> {
    tauri::async_runtime::spawn_blocking(move || flash_core::cache::find_for_source(&path))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn flash_cache_touch_entry(key: String) -> Result<Option<CacheEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || flash_core::cache::touch_entry(&key))
        .await
        .map_err(|error| error.to_string())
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
    if !spm_selftest::dialog_util::confirm_warning(
        &app,
        Some(if chinese {
            "确认进入下载模式"
        } else {
            "Enter download mode"
        }),
        message,
    )
    .await
    {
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

struct FlashCommandContext {
    desktop: Option<PathBuf>,
    cache_root: PathBuf,
    resolved: flash_core::ResolvedFirmware,
    engine: FlashEngine,
    file_label: String,
}

async fn resolve_flash_command_context(
    app: &AppHandle,
    path: &str,
    candidate: Option<&str>,
) -> Result<FlashCommandContext, String> {
    let desktop = app.path().desktop_dir().ok();
    let cache_root =
        flash_core::logs::resolve_flash_cache_root(app.path().app_cache_dir().ok().as_deref())?;
    let path_for_resolve = path.to_owned();
    let candidate_for_resolve = candidate.map(str::to_owned);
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
        .unwrap_or_else(|| path.to_owned());
    Ok(FlashCommandContext {
        desktop,
        cache_root,
        resolved,
        engine,
        file_label,
    })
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

    let FlashCommandContext {
        desktop,
        cache_root,
        resolved,
        engine,
        file_label,
    } = resolve_flash_command_context(&app, &request.path, request.candidate.as_deref()).await?;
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
    let mtk_mode_note = if matches!(engine, FlashEngine::MtkV5 | FlashEngine::MtkV6) {
        let is_v6_console_xml = engine == FlashEngine::MtkV6
            && resolved
                .summary
                .as_deref()
                .is_some_and(|s| s.contains("WRITE-PARTITIONS"));
        let decision = flash_core::resolve::resolve_mtk_flash_mode(
            request.mtk_flash_mode,
            request
                .selected_partitions
                .as_ref()
                .is_some_and(|list| !list.is_empty()),
            is_v6_console_xml,
        );
        Some(flash_core::resolve::mtk_flash_mode_note(
            decision,
            request.chinese,
        ))
    } else {
        None
    };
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
    if let Some(note) = mtk_mode_note {
        message.push('\n');
        message.push_str(&note);
    }
    if let Some(note) = reboot_action_note {
        message.push('\n');
        message.push_str(&note);
    }
    if let Some(note) = storage_note {
        message.push('\n');
        message.push_str(&note);
    }

    if !spm_selftest::dialog_util::confirm_warning(
        &app,
        Some(if request.chinese {
            "确认刷写版本"
        } else {
            "Confirm version flash"
        }),
        message,
    )
    .await
    {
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
        mtk_flash_mode: request.mtk_flash_mode,
        selected_partitions: request.selected_partitions,
    };

    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let mut emit = |event: FlashProgressEvent| {
            let _ = progress.send(event);
        };
        let outcome =
            flash_core::execute_version(options, &cache_root, desktop.as_deref(), &mut emit);
        let entry = match &outcome {
            Ok(res) => flash_core::history::build_history_entry(
                &input_path,
                &file_label,
                engine,
                &target_label,
                serial_copy,
                port_copy,
                Ok(res),
            ),
            Err(err) => flash_core::history::build_history_entry(
                &input_path,
                &file_label,
                engine,
                &target_label,
                serial_copy,
                port_copy,
                Err(err.as_str()),
            ),
        };
        if let Err(err) = flash_core::history::append_history(entry) {
            spm_selftest::app_log::log_event("WARN", "flash-history", &err);
        }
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

    let FlashCommandContext {
        desktop,
        cache_root,
        resolved,
        engine,
        file_label,
    } = resolve_flash_command_context(&app, &request.path, request.candidate.as_deref()).await?;
    let target_list: Vec<_> = request
        .targets
        .iter()
        .map(|item| item.label.as_str())
        .collect();
    let mtk_mode_note = if matches!(engine, FlashEngine::MtkV5 | FlashEngine::MtkV6) {
        let is_v6_console_xml = engine == FlashEngine::MtkV6
            && resolved
                .summary
                .as_deref()
                .is_some_and(|s| s.contains("WRITE-PARTITIONS"));
        let decision = flash_core::resolve::resolve_mtk_flash_mode(
            request.mtk_flash_mode,
            request
                .selected_partitions
                .as_ref()
                .is_some_and(|list| !list.is_empty()),
            is_v6_console_xml,
        );
        Some(flash_core::resolve::mtk_flash_mode_note(
            decision,
            request.chinese,
        ))
    } else {
        None
    };
    let mut message = if request.chinese {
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
    if let Some(note) = mtk_mode_note {
        message.push('\n');
        message.push_str(&note);
    }

    if !spm_selftest::dialog_util::confirm_warning(
        &app,
        Some(if request.chinese {
            "确认批量刷写"
        } else {
            "Confirm batch flash"
        }),
        message,
    )
    .await
    {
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
        mtk_flash_mode: request.mtk_flash_mode,
        selected_partitions: request.selected_partitions,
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
                (Some(res), _) => flash_core::history::build_history_entry(
                    &input_path,
                    &result.resolved_file,
                    result.engine,
                    &outcome.target_label,
                    serial,
                    port,
                    Ok(res),
                ),
                (None, Some(err)) => flash_core::history::build_history_entry(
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
            if let Err(err) = flash_core::history::append_history(entry) {
                spm_selftest::app_log::log_event("WARN", "flash-history", &err);
            }
        }
        flash_core::logs::prune_flash_logs(&cache_root);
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

#[tauri::command]
pub fn flash_abort_active() -> bool {
    flash_core::execute::request_vendor_abort();
    true
}
