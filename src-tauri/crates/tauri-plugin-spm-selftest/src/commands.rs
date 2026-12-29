use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Instant;

use spm_selftest_core::review::{self, Artifacts};
use spm_selftest_core::self_test::{
    self, BackupArchiveSummary, LauncherLayout, SelfTestDiff, SelfTestEnv, SelfTestError,
    SelfTestRecord, SelfTestSummary, XlsxOptions,
};
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::{OpEvent, PluginState};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PerfEvent<'a> {
    op: &'static str,
    duration_ms: f64,
    error_code: Option<&'a str>,
    meta: &'a serde_json::Value,
}

fn perf_timing_enabled() -> bool {
    std::env::var_os("SPM_SELFTEST_PERF")
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
}

fn emit_warn(state: &PluginState, scope: &'static str, message: &str) {
    if let Some(hook) = &state.on_warn {
        hook(scope, message);
    } else if cfg!(debug_assertions) {
        eprintln!("WARN [{scope}] {message}");
    }
}

fn emit_warn_hook(hook: Option<&crate::WarnHook>, scope: &'static str, message: &str) {
    if let Some(hook) = hook {
        hook(scope, message);
    } else if cfg!(debug_assertions) {
        eprintln!("WARN [{scope}] {message}");
    }
}

fn emit_perf<R: Runtime>(
    app: Option<&AppHandle<R>>,
    warn: Option<&crate::WarnHook>,
    op: &'static str,
    started: Instant,
    error_code: Option<&str>,
    meta: &serde_json::Value,
) {
    if !perf_timing_enabled() {
        return;
    }
    let payload = PerfEvent {
        op,
        duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        error_code,
        meta,
    };
    if let Ok(line) = serde_json::to_string(&payload) {
        eprintln!("[SPM_PERF] {line}");
    }
    if let Some(app) = app
        && let Err(err) = app.emit("self-test:perf", &payload)
    {
        emit_warn_hook(
            warn,
            "plugin",
            &format!("self-test:perf emit failed: {err}"),
        );
    }
}

fn emit_op<R: Runtime>(
    app: &AppHandle<R>,
    state: &PluginState,
    hook_op: &'static str,
    perf_op: &'static str,
    started: Instant,
    error_code: Option<&str>,
    meta: serde_json::Value,
) {
    emit_perf(
        Some(app),
        state.on_warn.as_ref(),
        perf_op,
        started,
        error_code,
        &meta,
    );
    if let Some(hook) = &state.on_op {
        hook(OpEvent {
            op: hook_op,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error_code: error_code.map(str::to_owned),
            meta,
        });
    }
}

#[tauri::command]
pub async fn self_test_env<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    adb_path: Option<String>,
) -> Result<SelfTestEnv, SelfTestError> {
    let started = Instant::now();
    let (result, timing) = self_test::self_test_env_with_timing(adb_path).await;
    emit_op(
        &app,
        &state,
        "self_test_env",
        "self_test_env",
        started,
        result.error.as_deref(),
        serde_json::json!({
            "devices": result.devices.len(),
            "version_ms": timing.version_ms,
            "devices_ms": timing.devices_ms,
            "transport": timing.transport,
        }),
    );
    Ok(result)
}

#[tauri::command]
pub async fn self_test_adb_restart<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    adb_path: Option<String>,
) -> Result<SelfTestEnv, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_adb_restart(adb_path).await;
    emit_op(
        &app,
        &state,
        "self_test_adb_restart",
        "self_test_adb_restart",
        started,
        result.error.as_deref(),
        serde_json::json!({}),
    );
    Ok(result)
}

#[tauri::command]
pub async fn self_test_wait_device<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    adb_path: Option<String>,
    serial: String,
    timeout_secs: Option<u64>,
) -> Result<SelfTestEnv, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_wait_device(adb_path, serial, timeout_secs).await;
    emit_op(
        &app,
        &state,
        "self_test_wait_device",
        "self_test_wait_device",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn self_test_run<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    adb_path: Option<String>,
    serial: String,
    note: Option<String>,
    name: Option<String>,
    test_type: Option<String>,
    tags: Option<Vec<String>>,
    model_code: Option<String>,
    ota_version: Option<String>,
    patch_reference: Option<String>,
    patch_valid_days: Option<u32>,
) -> Result<SelfTestRecord, SelfTestError> {
    let started = Instant::now();
    let logged_serial = serial.trim().to_owned();
    let progress_tracker =
        std::sync::Mutex::new((None::<(String, u64)>, None::<(String, u64)>, 0_u32));
    let result = self_test::self_test_run_with_progress(
        adb_path,
        serial,
        note,
        name,
        test_type,
        tags,
        model_code,
        ota_version,
        patch_reference,
        patch_valid_days,
        |progress| {
            if let Ok(mut tracker) = progress_tracker.lock() {
                tracker.2 = tracker.2.saturating_add(1);
                if let Some((prev_step, prev_elapsed)) = tracker.0.take() {
                    let delta = progress.elapsed_ms.saturating_sub(prev_elapsed);
                    let replace = tracker.1.as_ref().is_none_or(|(_, best)| delta >= *best);
                    if replace {
                        tracker.1 = Some((prev_step, delta));
                    }
                }
                tracker.0 = Some((progress.step.clone(), progress.elapsed_ms));
            }
            let _ = app.emit("self-test:collect-progress", &progress);
        },
    )
    .await;
    let total_ms = started.elapsed().as_millis() as u64;
    let mut meta = serde_json::Map::new();
    if !logged_serial.is_empty() {
        meta.insert("serial".into(), serde_json::Value::String(logged_serial));
    }
    if let Ok(mut tracker) = progress_tracker.lock() {
        if let Some((last_step, last_elapsed)) = tracker.0.take() {
            let delta = total_ms.saturating_sub(last_elapsed);
            let replace = tracker.1.as_ref().is_none_or(|(_, best)| delta >= *best);
            if replace {
                tracker.1 = Some((last_step, delta));
            }
        }
        meta.insert("step_count".into(), serde_json::Value::from(tracker.2));
        if let Some((top_step, top_step_ms)) = tracker.1.take() {
            meta.insert("top_step".into(), serde_json::Value::String(top_step));
            meta.insert("top_step_ms".into(), serde_json::Value::from(top_step_ms));
        }
    }
    emit_op(
        &app,
        &state,
        "selftest.collect",
        "self_test_run",
        started,
        result.as_ref().err().map(|e| e.code.as_str()),
        serde_json::Value::Object(meta),
    );
    result
}

#[tauri::command]
pub async fn self_test_launcher_layout<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    adb_path: Option<String>,
    serial: String,
) -> Result<LauncherLayout, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_launcher_layout(adb_path, serial).await;
    emit_op(
        &app,
        &state,
        "self_test_launcher_layout",
        "self_test_launcher_layout",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub async fn self_test_overlay_lookup<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    serial: String,
    package: String,
    resource: String,
) -> Result<String, String> {
    let started = Instant::now();
    let result = self_test::self_test_overlay_lookup(serial, package, resource).await;
    emit_op(
        &app,
        &state,
        "self_test_overlay_lookup",
        "self_test_overlay_lookup",
        started,
        result.as_ref().err().map(|_| "overlay_lookup_failed"),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_list<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
) -> Result<Vec<SelfTestSummary>, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_list();
    emit_op(
        &app,
        &state,
        "self_test_list",
        "self_test_list",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({ "count": result.as_ref().map(Vec::len).unwrap_or(0) }),
    );
    result
}

#[tauri::command]
pub fn self_test_get<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
) -> Result<SelfTestRecord, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_get(id);
    emit_op(
        &app,
        &state,
        "self_test_get",
        "self_test_get",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn self_test_update_meta<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    note: String,
    name: String,
    test_type: String,
    tags: Vec<String>,
    model_code: String,
    ota_version: String,
    verdict: String,
    patch_reference: String,
    patch_valid_days: u32,
    baseline_id: Option<String>,
    evaluation_mode: Option<String>,
) -> Result<SelfTestRecord, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_update_meta(
        id,
        note,
        name,
        test_type,
        tags,
        model_code,
        ota_version,
        verdict,
        patch_reference,
        patch_valid_days,
        baseline_id,
        evaluation_mode,
    );
    emit_op(
        &app,
        &state,
        "self_test_update_meta",
        "self_test_update_meta",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_rename<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    name: String,
) -> Result<SelfTestRecord, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_rename(id, name);
    emit_op(
        &app,
        &state,
        "self_test_rename",
        "self_test_rename",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_recheck<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    baseline_id: Option<String>,
) -> Result<SelfTestRecord, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_recheck(id, baseline_id);
    emit_op(
        &app,
        &state,
        "self_test_recheck",
        "self_test_recheck",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_preview_recheck<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    baseline_id: Option<String>,
) -> Result<Vec<self_test::SelfTestCheck>, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_preview_recheck(id, baseline_id);
    emit_op(
        &app,
        &state,
        "self_test_preview_recheck",
        "self_test_preview_recheck",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_preview_recheck_outdated<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
) -> Result<self_test::PreviewOutdatedResult, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_preview_recheck_outdated();
    emit_op(
        &app,
        &state,
        "self_test_preview_recheck_outdated",
        "self_test_preview_recheck_outdated",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({
            "items": result.as_ref().map(|r| r.items.len()).unwrap_or(0),
            "skipped_frozen": result.as_ref().map(|r| r.skipped_frozen).unwrap_or(0),
        }),
    );
    result
}

#[tauri::command]
pub fn self_test_recheck_outdated<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
) -> Result<self_test::RecheckOutdatedResult, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_recheck_outdated();
    emit_op(
        &app,
        &state,
        "self_test_recheck_outdated",
        "self_test_recheck_outdated",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({
            "updated": result.as_ref().map(|r| r.updated_ids.len()).unwrap_or(0),
            "skipped_frozen": result.as_ref().map(|r| r.skipped_frozen).unwrap_or(0),
        }),
    );
    result
}

#[tauri::command]
pub fn self_test_set_baseline_lock<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    locked: bool,
) -> Result<SelfTestRecord, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_set_baseline_lock(id, locked);
    emit_op(
        &app,
        &state,
        "self_test_set_baseline_lock",
        "self_test_set_baseline_lock",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({ "locked": locked }),
    );
    result
}

#[tauri::command]
pub fn self_test_set_compliance_baseline<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    baseline_id: Option<String>,
) -> Result<SelfTestRecord, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_set_compliance_baseline(id, baseline_id);
    emit_op(
        &app,
        &state,
        "self_test_set_compliance_baseline",
        "self_test_set_compliance_baseline",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_set_mada_lock_scope<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    scope: String,
    apply_to_model: bool,
) -> Result<SelfTestRecord, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_set_mada_lock_scope(id, scope, apply_to_model);
    emit_op(
        &app,
        &state,
        "self_test_set_mada_lock_scope",
        "self_test_set_mada_lock_scope",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({ "applyToModel": apply_to_model }),
    );
    result
}

#[tauri::command]
pub fn self_test_delete<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
) -> Result<(), SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_delete(id);
    emit_op(
        &app,
        &state,
        "self_test_delete",
        "self_test_delete",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_diff<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    left_id: String,
    right_id: String,
) -> Result<SelfTestDiff, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_diff(left_id, right_id);
    emit_op(
        &app,
        &state,
        "self_test_diff",
        "self_test_diff",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_storage<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
) -> Result<String, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_storage();
    emit_op(
        &app,
        &state,
        "self_test_storage",
        "self_test_storage",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_review_plan<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    baseline_id: Option<String>,
) -> Result<review::ReviewPlan, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_review_plan(id, baseline_id);
    emit_op(
        &app,
        &state,
        "self_test_review_plan",
        "self_test_review_plan",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub fn self_test_review_status<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    ids: Vec<String>,
) -> Result<Vec<review::ReviewStatusSummary>, SelfTestError> {
    let started = Instant::now();
    let count = ids.len();
    let result = self_test::self_test_review_status(ids);
    emit_op(
        &app,
        &state,
        "self_test_review_status",
        "self_test_review_status",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({ "count": count }),
    );
    result
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn self_test_review_save<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    baseline_id: Option<String>,
    fingerprint: String,
    reviewer: Option<String>,
    decisions: BTreeMap<String, review::ReviewDecision>,
    artifacts: Artifacts,
) -> Result<SelfTestRecord, SelfTestError> {
    let started = Instant::now();
    let result = self_test::self_test_review_save(
        id,
        baseline_id,
        fingerprint,
        reviewer,
        decisions,
        artifacts,
    );
    emit_op(
        &app,
        &state,
        "selftest.review_save",
        "self_test_review_save",
        started,
        result.as_ref().err().map(|e| e.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub async fn self_test_backup_export<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    locale: Option<String>,
) -> Result<Option<BackupArchiveSummary>, SelfTestError> {
    let started = Instant::now();
    let zh = locale.as_deref() != Some("en");
    let today = chrono::Utc::now().format("%Y%m%d").to_string();
    let title = if zh {
        "导出全部自测数据备份 (ZIP)"
    } else {
        "Export all self-test data (ZIP)"
    };
    let Some(path) = crate::dialog_util::save_file(&app, |dialog| {
        dialog
            .set_title(title)
            .add_filter("ZIP", &["zip"])
            .set_file_name(format!("self-test-backup-{today}.zip"))
    })
    .await
    else {
        return Ok(None);
    };
    let result = tokio::task::spawn_blocking(move || {
        let root = self_test::data_dir()?;
        self_test::export_backup_zip(&root, &path).map(Some)
    })
    .await
    .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))
    .and_then(|res| res);
    emit_op(
        &app,
        &state,
        "self_test_backup_export",
        "self_test_backup_export",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub async fn self_test_backup_import<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    locale: Option<String>,
    overwrite: Option<bool>,
    path: Option<String>,
) -> Result<Option<BackupArchiveSummary>, SelfTestError> {
    let started = Instant::now();
    let path = if let Some(raw) = path.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty()) {
        let candidate = PathBuf::from(&raw);
        let is_zip = candidate
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
        let check_candidate = candidate.clone();
        let exists = tokio::task::spawn_blocking(move || check_candidate.is_file())
            .await
            .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))?;
        if !is_zip || !exists {
            let err = SelfTestError::with_message(
                "io_failed",
                "Expected an existing .zip backup archive",
            );
            emit_op(
                &app,
                &state,
                "self_test_backup_import",
                "self_test_backup_import",
                started,
                Some(err.code.as_str()),
                serde_json::json!({}),
            );
            return Err(err);
        }
        candidate
    } else {
        let zh = locale.as_deref() != Some("en");
        let title = if zh {
            "导入自测数据备份 (ZIP)"
        } else {
            "Import self-test data backup (ZIP)"
        };
        let Some(picked) = crate::dialog_util::pick_file(&app, |dialog| {
            dialog.set_title(title).add_filter("ZIP", &["zip"])
        })
        .await
        else {
            return Ok(None);
        };
        picked
    };
    let overwrite = overwrite.unwrap_or(false);
    let result = tokio::task::spawn_blocking(move || {
        let root = self_test::data_dir()?;
        self_test::import_backup_zip(&root, &path, overwrite).map(Some)
    })
    .await
    .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))
    .and_then(|res| res);
    emit_op(
        &app,
        &state,
        "self_test_backup_import",
        "self_test_backup_import",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({ "overwrite": overwrite }),
    );
    result
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn self_test_import_cts_device_info<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    path: Option<String>,
    name: Option<String>,
    model_code: Option<String>,
    test_type: Option<String>,
    locale: Option<String>,
) -> Result<Option<SelfTestRecord>, SelfTestError> {
    let started = Instant::now();
    let result = import_cts_inner(app.clone(), path, name, model_code, test_type, locale).await;
    emit_op(
        &app,
        &state,
        "selftest.import_cts",
        "self_test_import_cts_device_info",
        started,
        result.as_ref().err().map(|e| e.code.as_str()),
        serde_json::json!({}),
    );
    result
}

async fn import_cts_inner<R: Runtime>(
    app: AppHandle<R>,
    path: Option<String>,
    name: Option<String>,
    model_code: Option<String>,
    test_type: Option<String>,
    locale: Option<String>,
) -> Result<Option<SelfTestRecord>, SelfTestError> {
    let selected = if let Some(explicit) = path.filter(|s| !s.trim().is_empty()) {
        explicit
    } else {
        let zh = locale.as_deref() != Some("en");
        let title = if zh {
            "导入 CTS DeviceInfo 基线 (ZIP / JSON)"
        } else {
            "Import CTS DeviceInfo baseline (ZIP / JSON)"
        };
        let Some(picked) = crate::dialog_util::pick_file(&app, |dialog| {
            dialog
                .set_title(title)
                .add_filter("CTS DeviceInfo (ZIP / JSON)", &["zip", "json"])
        })
        .await
        else {
            return Ok(None);
        };
        picked.to_string_lossy().into_owned()
    };
    tokio::task::spawn_blocking(move || {
        self_test::self_test_import_cts_device_info(selected, name, model_code, test_type).map(Some)
    })
    .await
    .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn self_test_export_file<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    id: String,
    format: String,
    locale: Option<String>,
    encoding: Option<String>,
    xlsx_options: Option<XlsxOptions>,
    ids: Option<Vec<String>>,
) -> Result<Option<String>, SelfTestError> {
    let started = Instant::now();
    let format_tag = format.clone();
    let result =
        export_file_inner(app.clone(), id, format, locale, encoding, xlsx_options, ids).await;
    emit_op(
        &app,
        &state,
        "selftest.export",
        "self_test_export_file",
        started,
        result.as_ref().err().map(|e| e.code.as_str()),
        serde_json::json!({ "format": format_tag }),
    );
    result
}

async fn export_file_inner<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    format: String,
    locale: Option<String>,
    encoding: Option<String>,
    xlsx_options: Option<XlsxOptions>,
    ids: Option<Vec<String>>,
) -> Result<Option<String>, SelfTestError> {
    let zh = locale.as_deref() != Some("en");

    if format == "csv" {
        let summaries = tokio::task::spawn_blocking(move || {
            if let Some(filter_ids) = ids.filter(|list| !list.is_empty()) {
                let wanted: std::collections::HashSet<String> = filter_ids.into_iter().collect();
                Ok(self_test::read_index()?
                    .into_iter()
                    .filter(|item| wanted.contains(&item.id))
                    .collect::<Vec<_>>())
            } else if id == "__all__" {
                self_test::read_index()
            } else {
                let rec = self_test::self_test_get(id)?;
                Ok(vec![self_test::summary_of(&rec)])
            }
        })
        .await
        .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))??;
        let title = if zh {
            "导出设备自测台账 (CSV)"
        } else {
            "Export self-test ledger (CSV)"
        };
        let Some(path) = crate::dialog_util::save_file(&app, |dialog| {
            dialog
                .set_title(title)
                .add_filter("CSV", &["csv"])
                .set_file_name("self-test-ledger.csv")
        })
        .await
        else {
            return Ok(None);
        };
        let out_path = path.clone();
        tokio::task::spawn_blocking(move || {
            self_test::write_utf8_bom(&out_path, &self_test::render_csv_ledger(&summaries))
        })
        .await
        .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))??;
        return Ok(Some(path.display().to_string()));
    }

    let rec = tokio::task::spawn_blocking(move || self_test::self_test_get(id))
        .await
        .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))??;
    let base_name = format!(
        "self-test-{}-{}",
        rec.fields
            .get("model")
            .map(String::as_str)
            .unwrap_or("device")
            .replace(' ', "_"),
        rec.id
    );

    if format == "txt4" {
        let title = if zh {
            "选择 4 件套 txt 导出目录"
        } else {
            "Choose the folder for the 4 txt files"
        };
        let Some(dir) =
            crate::dialog_util::pick_folder(&app, |dialog| dialog.set_title(title)).await
        else {
            return Ok(None);
        };
        let out_dir = dir.clone();
        tokio::task::spawn_blocking(move || {
            self_test::write_txt4_bundle(&out_dir, &rec, encoding.as_deref().unwrap_or("bom"))
        })
        .await
        .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))??;
        return Ok(Some(dir.display().to_string()));
    }

    let xlsx_options = xlsx_options.unwrap_or_default();
    let (ext, title) = match format.as_str() {
        "xlsx" => (
            "xlsx",
            if zh {
                "导出 Excel 工作簿 (XLSX)"
            } else {
                "Export Excel workbook (XLSX)"
            },
        ),
        "json" => (
            "json",
            if zh {
                "导出结构化快照 (JSON)"
            } else {
                "Export JSON snapshot"
            },
        ),
        _ => (
            "md",
            if zh {
                "导出自测报告 (Markdown)"
            } else {
                "Export Markdown report"
            },
        ),
    };

    let file_name = if ext == "xlsx" {
        self_test::xlsx_file_name(&base_name, &rec, &xlsx_options.filename)
    } else {
        format!("{base_name}.{ext}")
    };
    let Some(path) = crate::dialog_util::save_file(&app, |dialog| {
        dialog
            .set_title(title)
            .add_filter(ext.to_uppercase(), &[ext])
            .set_file_name(file_name)
    })
    .await
    else {
        return Ok(None);
    };
    let out_path = path.clone();
    tokio::task::spawn_blocking(move || {
        if ext == "xlsx" {
            self_test::write_xlsx_report(&out_path, &rec, zh, &xlsx_options)
        } else {
            let content = if ext == "json" {
                serde_json::to_string_pretty(&rec)
                    .map_err(|_| SelfTestError::new("export_failed"))?
            } else {
                self_test::render_markdown_report(&rec, zh)
            };
            self_test::write_atomic(&out_path, content.as_bytes())
                .map_err(|_| SelfTestError::new("export_failed"))
        }
    })
    .await
    .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))??;
    Ok(Some(path.display().to_string()))
}

const RELEASE_DIRECTORY_FILE: &str = "release-directory.txt";

fn release_directory_value(raw: &str) -> Option<String> {
    let value = raw
        .trim_start_matches('\u{feff}')
        .trim()
        .trim_matches(['"', '\''])
        .trim();
    if !std::path::Path::new(value).is_absolute()
        || value.contains(['\r', '\n', '\0'])
        || value.to_ascii_lowercase().ends_with(".zip")
    {
        return None;
    }
    Some(value.to_owned())
}

fn read_release_directory(root: &std::path::Path) -> Option<String> {
    let raw = std::fs::read_to_string(root.join(RELEASE_DIRECTORY_FILE)).ok()?;
    release_directory_value(&raw)
}

fn save_release_directory(
    root: &std::path::Path,
    path: Option<&str>,
) -> Result<Option<String>, SelfTestError> {
    let file = root.join(RELEASE_DIRECTORY_FILE);
    if let Some(raw) = path {
        let value = release_directory_value(raw)
            .ok_or_else(|| SelfTestError::new("invalid_release_directory"))?;
        if !std::path::Path::new(&value).is_dir() {
            return Err(SelfTestError::new("release_directory_unavailable"));
        }
        self_test::write_atomic(&file, value.as_bytes())?;
        Ok(Some(value))
    } else {
        match std::fs::remove_file(&file) {
            Ok(()) => Ok(None),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(SelfTestError::new("io_failed")),
        }
    }
}

#[tauri::command]
pub fn self_test_release_directory<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
) -> Option<String> {
    let started = Instant::now();
    let result = self_test::data_dir()
        .ok()
        .and_then(|root| read_release_directory(&root));
    emit_op(
        &app,
        &state,
        "self_test_release_directory",
        "self_test_release_directory",
        started,
        None,
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub async fn self_test_validate_release_source<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    path: String,
) -> Result<(), SelfTestError> {
    let started = Instant::now();
    let logged_path = path.clone();
    let result = tokio::task::spawn_blocking(move || {
        self_test::validate_release_source(std::path::Path::new(&path)).map(|_| ())
    })
    .await
    .map_err(|err| SelfTestError::with_message("source_io_failed", err.to_string()))
    .and_then(|res| res);
    let meta = match &result {
        Ok(()) => serde_json::json!({}),
        Err(err) => {
            let mut obj = serde_json::Map::new();
            obj.insert("path".into(), serde_json::Value::String(logged_path));
            if let Some(message) = &err.message {
                obj.insert(
                    "error_message".into(),
                    serde_json::Value::String(message.clone()),
                );
            }
            serde_json::Value::Object(obj)
        }
    };
    emit_op(
        &app,
        &state,
        "self_test_validate_release_source",
        "self_test_validate_release_source",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        meta,
    );
    result
}

#[tauri::command]
pub async fn self_test_set_release_directory<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    path: Option<String>,
) -> Result<Option<String>, SelfTestError> {
    let started = Instant::now();
    let result = tokio::task::spawn_blocking(move || {
        save_release_directory(&self_test::data_dir()?, path.as_deref())
    })
    .await
    .map_err(|_| SelfTestError::new("io_failed"))
    .and_then(|res| res);
    emit_op(
        &app,
        &state,
        "self_test_set_release_directory",
        "self_test_set_release_directory",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        serde_json::json!({}),
    );
    result
}

#[tauri::command]
pub async fn self_test_pick_release<R: Runtime>(
    app: AppHandle<R>,
    directory: bool,
) -> Option<String> {
    let initial_dir = tokio::task::spawn_blocking(|| {
        self_test::data_dir()
            .ok()
            .and_then(|root| read_release_directory(&root))
    })
    .await
    .ok()
    .flatten();
    let configure = move |dialog: tauri_plugin_dialog::FileDialogBuilder<R>| {
        if let Some(folder) = initial_dir {
            dialog.set_directory(folder)
        } else {
            dialog
        }
    };
    let path = if directory {
        crate::dialog_util::pick_folder(&app, configure).await
    } else {
        crate::dialog_util::pick_file(&app, |dialog| {
            configure(dialog).add_filter("Target files", &["zip"])
        })
        .await
    };
    path.map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn self_test_cancel_preflight(state: State<'_, PluginState>) {
    let slot = match state.preflight.lock() {
        Ok(slot) => slot,
        Err(err) => {
            emit_warn(
                &state,
                "plugin",
                "self_test_cancel_preflight: recovering poisoned preflight mutex",
            );
            err.into_inner()
        }
    };
    if let Some(cancel) = slot.as_ref() {
        cancel.notify_one();
    }
}

#[tauri::command]
pub async fn self_test_prescan_release<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    path: String,
) -> Result<self_test::ReleasePrescan, SelfTestError> {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };
    let started = Instant::now();
    let ticket = state.prescan_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = state.prescan.lock().unwrap_or_else(|err| {
            emit_warn(
                &state,
                "plugin",
                "self_test_prescan_release: recovering poisoned prescan mutex",
            );
            err.into_inner()
        });
        if let Some(prev) = slot.replace(cancel.clone()) {
            prev.store(true, Ordering::Relaxed);
        }
    }
    let gate_started = Instant::now();
    let _permit = state
        .prescan_gate
        .acquire()
        .await
        .map_err(|err| SelfTestError::with_message("source_io_failed", err.to_string()))?;
    let queue_wait_ms = gate_started.elapsed().as_millis() as u64;
    if state.prescan_seq.load(Ordering::SeqCst) != ticket {
        emit_op(
            &app,
            &state,
            "self_test_prescan_release",
            "self_test_prescan_release",
            started,
            Some("cancelled"),
            serde_json::json!({
                "coalesced": true,
                "queue_wait_ms": queue_wait_ms,
            }),
        );
        return Err(SelfTestError::new("cancelled"));
    }
    let stop = cancel.clone();
    let logged_path = path.clone();
    let worker = tokio::task::spawn_blocking(move || {
        self_test::self_test_prescan_release(&path, || stop.load(Ordering::Relaxed))
    });
    let result = tokio::select! {
        biased;
        _ = tokio::time::sleep(std::time::Duration::from_secs(15)) => {
            cancel.store(true, Ordering::Relaxed);
            Err(SelfTestError::new("preflight_timeout"))
        }
        res = worker => res.unwrap_or_else(|e| {
            Err(SelfTestError::with_message("source_io_failed", e.to_string()))
        }),
    };
    {
        let mut slot = state.prescan.lock().unwrap_or_else(|err| {
            emit_warn(
                &state,
                "plugin",
                "self_test_prescan_release: recovering poisoned prescan mutex",
            );
            err.into_inner()
        });
        if slot.as_ref().is_some_and(|cur| Arc::ptr_eq(cur, &cancel)) {
            *slot = None;
        }
    }
    let meta = match &result {
        Ok(_) => serde_json::json!({ "queue_wait_ms": queue_wait_ms }),
        Err(err) => {
            let mut obj = serde_json::Map::new();
            obj.insert("path".into(), serde_json::Value::String(logged_path));
            obj.insert(
                "queue_wait_ms".into(),
                serde_json::Value::from(queue_wait_ms),
            );
            if let Some(message) = &err.message {
                obj.insert(
                    "error_message".into(),
                    serde_json::Value::String(message.clone()),
                );
            }
            serde_json::Value::Object(obj)
        }
    };
    emit_op(
        &app,
        &state,
        "self_test_prescan_release",
        "self_test_prescan_release",
        started,
        result.as_ref().err().map(|err| err.code.as_str()),
        meta,
    );
    result
}

#[tauri::command]
pub async fn self_test_preflight<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PluginState>,
    input: self_test::PreflightInput,
    run_id: Option<String>,
) -> Result<SelfTestRecord, SelfTestError> {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    };
    static PREFLIGHT_RUN_SEQ: AtomicU64 = AtomicU64::new(0);
    let active_run_id = run_id
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            format!(
                "pf-{}-{}",
                std::process::id(),
                PREFLIGHT_RUN_SEQ.fetch_add(1, Ordering::Relaxed)
            )
        });
    let cancel = Arc::new(tokio::sync::Notify::new());
    {
        let mut slot = state.preflight.lock().unwrap_or_else(|err| {
            emit_warn(
                &state,
                "plugin",
                "self_test_preflight: recovering poisoned preflight mutex",
            );
            err.into_inner()
        });
        if slot.is_some() {
            return Err(SelfTestError::new("preflight_busy"));
        }
        *slot = Some(cancel.clone());
    }
    {
        let mut prescan_slot = state.prescan.lock().unwrap_or_else(|err| {
            emit_warn(
                &state,
                "plugin",
                "self_test_preflight: recovering poisoned prescan mutex",
            );
            err.into_inner()
        });
        if let Some(prev) = prescan_slot.take() {
            prev.store(true, Ordering::Relaxed);
        }
    }
    let started = Instant::now();
    let emit_handle = app.clone();
    let warn_hook = state.on_warn.clone();
    let progress_warn = warn_hook.clone();
    let collect_emit_warned = Arc::new(AtomicBool::new(false));
    let preflight_emit_warned = Arc::new(AtomicBool::new(false));
    let collect_run_id = active_run_id.clone();
    let deliverable_run_id = active_run_id;
    let cancelled = Arc::new(AtomicBool::new(false));
    let stop = cancelled.clone();
    let role_timings: Arc<std::sync::Mutex<std::collections::BTreeMap<String, u64>>> =
        Arc::new(std::sync::Mutex::new(std::collections::BTreeMap::new()));
    let role_timings_cb = role_timings.clone();
    let last_event_at: Arc<std::sync::Mutex<std::time::Instant>> =
        Arc::new(std::sync::Mutex::new(started));
    let last_event_cb = last_event_at.clone();
    let worker = tokio::task::spawn_blocking(move || {
        let emit_app = app.clone();
        self_test::self_test_preflight_release_with_events(
            input,
            |stage| {
                if stop.load(Ordering::Relaxed) {
                    return Err(SelfTestError::new("cancelled"));
                }
                if stage > 0 {
                    let step = match stage {
                        1 => "scan",
                        2 => "metadata",
                        _ => "verify",
                    };
                    if let Err(err) = app.emit(
                        "self-test:collect-progress",
                        self_test::SelfTestCollectProgress {
                            step: step.into(),
                            step_index: stage.into(),
                            step_total: 3,
                            percent: stage * 33 - 22,
                            elapsed_ms: started.elapsed().as_millis() as u64,
                            detail: None,
                            run_id: Some(collect_run_id.clone()),
                        },
                    ) && !collect_emit_warned.swap(true, Ordering::Relaxed)
                    {
                        emit_warn_hook(
                            warn_hook.as_ref(),
                            "plugin",
                            &format!("self-test:collect-progress emit failed: {err}"),
                        );
                    }
                }
                Ok(())
            },
            move |mut event| {
                let now = std::time::Instant::now();
                let delta_ms = if let Ok(mut prev) = last_event_cb.lock() {
                    let ms = now.duration_since(*prev).as_millis() as u64;
                    *prev = now;
                    ms
                } else {
                    0
                };
                if let Ok(mut map) = role_timings_cb.lock() {
                    let entry = map.entry(event.role.clone()).or_insert(0);
                    *entry = entry.saturating_add(delta_ms);
                }
                event.run_id = Some(deliverable_run_id.clone());
                if let Err(err) = emit_app.emit("self-test:preflight-progress", &event)
                    && !preflight_emit_warned.swap(true, Ordering::Relaxed)
                {
                    emit_warn_hook(
                        progress_warn.as_ref(),
                        "plugin",
                        &format!("self-test:preflight-progress emit failed: {err}"),
                    );
                }
            },
        )
    });
    let result = tokio::select! {
        biased;
        _ = cancel.notified() => Err(SelfTestError::new("cancelled")),
        _ = tokio::time::sleep(std::time::Duration::from_secs(120)) => Err(SelfTestError::new("preflight_timeout")),
        result = worker => result.unwrap_or_else(|e| {
            Err(SelfTestError::with_message("io_failed", e.to_string()))
        }),
    };
    cancelled.store(true, Ordering::Relaxed);
    {
        let mut slot = state.preflight.lock().unwrap_or_else(|err| {
            emit_warn(
                &state,
                "plugin",
                "self_test_preflight: recovering poisoned preflight mutex",
            );
            err.into_inner()
        });
        *slot = None;
    }
    let save_started = std::time::Instant::now();
    let final_result = match result {
        Ok(mut record) => tokio::task::spawn_blocking(move || {
            self_test::save_preflight(&mut record)?;
            Ok(record)
        })
        .await
        .map_err(|e| SelfTestError::with_message("io_failed", e.to_string()))
        .and_then(|res| res),
        Err(err) => Err(err),
    };
    let save_ms = save_started.elapsed().as_millis() as u64;
    let perf_meta = role_timings
        .lock()
        .ok()
        .map(|map| {
            let (top_role, top_role_ms) = map
                .iter()
                .max_by_key(|(_, ms)| **ms)
                .map(|(role, ms)| (role.as_str(), *ms))
                .unwrap_or(("", 0));
            serde_json::json!({
                "role_count": map.len(),
                "top_role": top_role,
                "top_role_ms": top_role_ms,
                "save_ms": save_ms,
            })
        })
        .unwrap_or_else(|| serde_json::json!({ "save_ms": save_ms }));
    emit_op(
        &emit_handle,
        &state,
        "self_test_preflight",
        "self_test_preflight",
        started,
        final_result.as_ref().err().map(|err| err.code.as_str()),
        perf_meta,
    );
    final_result
}

#[cfg(test)]
mod release_directory_tests {
    use super::*;

    #[test]
    fn local_setting_is_optional_persistent_and_clearable() {
        let root = std::env::temp_dir().join(format!(
            "spm-release-setting-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        std::fs::create_dir_all(&root).unwrap();
        assert_eq!(read_release_directory(&root), None);
        let path = root.join("Demo Release").to_string_lossy().into_owned();
        assert!(save_release_directory(&root, Some(&path)).is_err());
        std::fs::create_dir(&path).unwrap();
        let quoted = format!("\u{feff} \"{path}\" \r\n");
        assert_eq!(
            save_release_directory(&root, Some(&quoted)).unwrap(),
            Some(path.clone())
        );
        for invalid in [
            "",
            "relative",
            &format!("{path}.ZIP"),
            &format!("{path}\nsecond"),
        ] {
            assert!(save_release_directory(&root, Some(invalid)).is_err());
        }
        let file = root.join("regular.txt");
        std::fs::write(&file, b"demo").unwrap();
        assert!(save_release_directory(&root, Some(&file.to_string_lossy())).is_err());
        assert_eq!(read_release_directory(&root), Some(path));
        save_release_directory(&root, None).unwrap();
        assert_eq!(read_release_directory(&root), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn unc_preference_requires_no_network_probe() {
        let example = r"\\server.example.invalid\share\Demo";
        assert_eq!(release_directory_value(example).as_deref(), Some(example));
    }

    #[test]
    fn perf_event_serializes_expected_camel_case_shape() {
        let meta = serde_json::json!({ "count": 12 });
        let event = PerfEvent {
            op: "self_test_list",
            duration_ms: 4.25,
            error_code: None,
            meta: &meta,
        };
        let value = serde_json::to_value(&event).unwrap();
        assert_eq!(value["op"], "self_test_list");
        assert_eq!(value["durationMs"], 4.25);
        assert!(value["errorCode"].is_null());
        assert_eq!(value["meta"]["count"], 12);
    }
}
