use std::collections::BTreeMap;

use std::time::Duration;

use crate::review::{self, Artifacts, ReviewLedger};

mod adb;
mod archive;
mod capture;
mod cdd_import;
pub mod collector;
mod diff;
mod exporter;
mod hardware;
mod launcher;
pub mod preflight;
pub mod storage;
pub use adb::*;
pub use archive::*;
pub use cdd_import::*;
pub use collector::*;
pub use diff::*;
pub use exporter::*;
pub use hardware::*;
pub use launcher::*;
pub use preflight::*;
pub use storage::*;

const ADB_TIMEOUT_SECS: u64 = 20;

#[derive(Debug, Clone, serde::Serialize)]
pub struct SelfTestError {
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl SelfTestError {
    pub fn new(code: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: None,
        }
    }

    pub fn with_message(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: Some(message.into()),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AdbDevice {
    pub serial: String,
    pub state: String,
    pub model: String,
    pub product: String,
    pub device: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SelfTestEnv {
    pub adb_found: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adb_on_path: Option<bool>,
    pub adb_path: String,
    pub adb_version: String,
    pub devices: Vec<AdbDevice>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DrmSection {
    pub name: String,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, serde::Serialize, serde::Deserialize)]
pub struct SelfTestCheck {
    pub level: String,
    pub code: String,
    #[serde(default)]
    pub params: BTreeMap<String, String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SelfTestRecord {
    pub id: String,
    pub collected_at: String,
    #[serde(default)]
    pub name: String,
    pub serial: String,
    pub adb_path: String,
    pub adb_version: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub test_type: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub model_code: String,
    #[serde(default)]
    pub ota_version: String,
    #[serde(default = "default_verdict")]
    pub verdict: String,
    #[serde(default)]
    pub baseline_id: String,
    #[serde(default)]
    pub locked_baseline: bool,
    #[serde(default)]
    pub evaluation_mode: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mada_lock_scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_date_utc: Option<i64>,
    #[serde(default = "default_patch_reference")]
    pub patch_reference: String,
    #[serde(default = "default_patch_valid_days")]
    pub patch_valid_days: u32,
    #[serde(default)]
    pub rules_version: u32,
    #[serde(default)]
    pub checks: Vec<SelfTestCheck>,
    pub fields: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub cdd_props: BTreeMap<String, String>,
    pub drm_facts: Vec<String>,
    pub drm_sections: Vec<DrmSection>,
    pub packages: Vec<String>,
    pub features: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launcher_layout: Option<LauncherLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hardware: Option<HardwareSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preflight: Option<PreflightEvidence>,
    #[serde(default)]
    pub review: ReviewLedger,
    #[serde(default)]
    pub artifacts: Artifacts,
}

fn default_verdict() -> String {
    "pending".to_owned()
}

fn default_patch_reference() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn default_patch_valid_days() -> u32 {
    crate::checks::DEFAULT_PATCH_VALID_DAYS
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct StoredSelfTestRecord {
    pub id: String,
    pub collected_at: String,
    #[serde(default)]
    pub name: String,
    pub serial: String,
    pub adb_path: String,
    pub adb_version: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub test_type: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub model_code: String,
    #[serde(default)]
    pub ota_version: String,
    #[serde(default = "default_verdict")]
    pub verdict: String,
    #[serde(default)]
    pub baseline_id: String,
    #[serde(default)]
    pub locked_baseline: bool,
    #[serde(default)]
    pub evaluation_mode: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mada_lock_scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_date_utc: Option<i64>,
    #[serde(default = "default_patch_reference")]
    pub patch_reference: String,
    #[serde(default = "default_patch_valid_days")]
    pub patch_valid_days: u32,
    #[serde(default)]
    pub rules_version: u32,
    #[serde(default)]
    pub checks: Vec<SelfTestCheck>,
    pub fields: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub cdd_props: BTreeMap<String, String>,
    pub drm_facts: Vec<String>,
    pub drm_sections: Vec<DrmSection>,
    #[serde(default)]
    pub packages_hash: Option<String>,
    #[serde(default)]
    pub features_hash: Option<String>,
    #[serde(default)]
    pub packages: Vec<String>,
    #[serde(default)]
    pub features: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launcher_layout: Option<LauncherLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hardware_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hardware: Option<HardwareSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preflight: Option<PreflightEvidence>,
    #[serde(default)]
    pub review: ReviewLedger,
    #[serde(default)]
    pub artifacts: Artifacts,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SelfTestSummary {
    #[serde(default)]
    pub is_preflight: bool,
    pub id: String,
    pub collected_at: String,
    #[serde(default)]
    pub name: String,
    pub serial: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub test_type: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub model_code: String,
    #[serde(default)]
    pub ota_version: String,
    #[serde(default = "default_verdict")]
    pub verdict: String,
    #[serde(default)]
    pub check_status: String,
    #[serde(default)]
    pub check_errors: usize,
    #[serde(default)]
    pub check_warnings: usize,
    #[serde(default)]
    pub rules_frozen: bool,
    #[serde(default)]
    pub rules_version: u32,
    #[serde(default)]
    pub baseline_id: String,
    #[serde(default)]
    pub locked_baseline: bool,
    #[serde(default)]
    pub evaluation_mode: String,
    #[serde(default)]
    pub patch_reference: String,
    #[serde(default = "default_patch_valid_days")]
    pub patch_valid_days: u32,
    pub model: String,
    pub build: String,
    pub android: String,
    pub gms: String,
    pub patch: String,
    pub package_count: usize,
    pub feature_count: usize,
    #[serde(default)]
    pub review_status: String,
    #[serde(default)]
    pub review_pending: usize,
    #[serde(default)]
    pub reviewer: String,
    #[serde(default)]
    pub reviewed_at: String,
    #[serde(default)]
    pub vendor_boot_debug: String,
    #[serde(default)]
    pub soc_vendor: String,
    #[serde(default)]
    pub soc_model: String,
    #[serde(default)]
    pub fingerprint: String,
    #[serde(default)]
    pub base_os: String,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub build_type: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SelfTestFieldDiff {
    pub key: String,
    pub left: String,
    pub right: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SelfTestDiff {
    #[serde(default)]
    pub mixed_sources: bool,
    pub left_id: String,
    pub right_id: String,
    pub field_changes: Vec<SelfTestFieldDiff>,
    #[serde(default)]
    pub newly_tracked_fields: Vec<SelfTestFieldDiff>,
    pub key_fields: Vec<SelfTestFieldDiff>,
    pub drm_facts_added: Vec<String>,
    pub drm_facts_removed: Vec<String>,
    pub packages_added: Vec<String>,
    pub packages_removed: Vec<String>,
    pub packages_unchanged: usize,
    pub packages_same: Vec<String>,
    pub features_added: Vec<String>,
    pub features_removed: Vec<String>,
    pub features_unchanged: usize,
    pub features_same: Vec<String>,
    #[serde(default)]
    pub launcher_overlay_diffs: Vec<SelfTestFieldDiff>,
    #[serde(default)]
    pub newly_tracked_overlays: Vec<SelfTestFieldDiff>,
    #[serde(default)]
    pub cdd_prop_diffs: Vec<SelfTestFieldDiff>,
    #[serde(default)]
    pub cdd_readonly_props: Vec<SelfTestFieldDiff>,
    #[serde(default)]
    pub cdd_props_left_present: bool,
    #[serde(default)]
    pub cdd_props_right_present: bool,
}

struct CachedAdbVersion {
    path: std::path::PathBuf,
    mtime: Option<std::time::SystemTime>,
    version: String,
}

async fn resolve_adb_version_cached(adb: &std::path::Path) -> Result<String, String> {
    static CACHE: std::sync::LazyLock<std::sync::Mutex<Option<CachedAdbVersion>>> =
        std::sync::LazyLock::new(|| std::sync::Mutex::new(None));

    let mtime = std::fs::metadata(adb)
        .ok()
        .and_then(|meta| meta.modified().ok());
    if let Ok(guard) = CACHE.lock()
        && let Some(cached) = guard.as_ref()
        && cached.path == adb
        && cached.mtime == mtime
    {
        return Ok(cached.version.clone());
    }
    let out = run_adb(adb, &["version"]).await?;
    let version = out.lines().next().unwrap_or("").trim().to_owned();
    if let Ok(mut guard) = CACHE.lock() {
        *guard = Some(CachedAdbVersion {
            path: adb.to_path_buf(),
            mtime,
            version: version.clone(),
        });
    }
    Ok(version)
}

const ADB_TCP_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(300);
const ADB_TCP_MAX_PAYLOAD: usize = 256 * 1024;

pub fn local_adb_server_port() -> Option<u16> {
    let custom_endpoint = ["ADB_SERVER_SOCKET", "ANDROID_ADB_SERVER_ADDRESS"]
        .iter()
        .any(|name| std::env::var_os(name).is_some());
    let port = std::env::var_os("ANDROID_ADB_SERVER_PORT");
    adb_tcp_port(custom_endpoint, port.as_deref())
}

fn adb_tcp_port(custom_endpoint: bool, port: Option<&std::ffi::OsStr>) -> Option<u16> {
    if custom_endpoint {
        return None;
    }
    match port {
        None => Some(5037),
        Some(value) => value
            .to_str()?
            .trim()
            .parse::<u16>()
            .ok()
            .filter(|&port| port > 0),
    }
}

async fn query_adb_devices_long_tcp(port: u16) -> Option<String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    let mut stream = tokio::time::timeout(ADB_TCP_TIMEOUT, TcpStream::connect(("127.0.0.1", port)))
        .await
        .ok()?
        .ok()?;
    tokio::time::timeout(ADB_TCP_TIMEOUT, stream.write_all(b"000ehost:devices-l"))
        .await
        .ok()?
        .ok()?;
    let mut status = [0u8; 4];
    tokio::time::timeout(ADB_TCP_TIMEOUT, stream.read_exact(&mut status))
        .await
        .ok()?
        .ok()?;
    if &status != b"OKAY" {
        return None;
    }
    let mut len_hex = [0u8; 4];
    tokio::time::timeout(ADB_TCP_TIMEOUT, stream.read_exact(&mut len_hex))
        .await
        .ok()?
        .ok()?;
    let len_str = std::str::from_utf8(&len_hex).ok()?;
    let payload_len = usize::from_str_radix(len_str, 16).ok()?;
    if payload_len > ADB_TCP_MAX_PAYLOAD {
        return None;
    }
    let mut buf = vec![0u8; payload_len];
    if payload_len > 0 {
        tokio::time::timeout(ADB_TCP_TIMEOUT, stream.read_exact(&mut buf))
            .await
            .ok()?
            .ok()?;
    }
    let body = String::from_utf8(buf).ok()?;
    Some(format!("List of devices attached\n{body}"))
}

pub async fn self_test_env(adb_path: Option<String>) -> SelfTestEnv {
    let Some(adb) = resolve_adb(adb_path.as_deref()) else {
        return SelfTestEnv {
            adb_found: false,
            adb_on_path: None,
            adb_path: String::new(),
            adb_version: String::new(),
            devices: Vec::new(),
            error: Some("adb not found".to_owned()),
        };
    };

    let adb_str = adb.to_string_lossy().into_owned();
    let version = match resolve_adb_version_cached(&adb).await {
        Ok(version) => version,
        Err(err) => {
            return SelfTestEnv {
                adb_found: false,
                adb_on_path: None,
                adb_path: adb_str,
                adb_version: String::new(),
                devices: Vec::new(),
                error: Some(err),
            };
        }
    };

    let adb_on_path = Some(find_on_path(if cfg!(windows) { "adb.exe" } else { "adb" }).is_some());
    let tcp = match local_adb_server_port() {
        Some(port) => query_adb_devices_long_tcp(port).await,
        None => None,
    };
    let devices_out = match tcp {
        Some(out) => Ok(out),
        None => run_adb(&adb, &["devices", "-l"]).await,
    };
    match devices_out {
        Ok(out) => SelfTestEnv {
            adb_found: true,
            adb_on_path,
            adb_path: adb_str,
            adb_version: version,
            devices: parse_adb_devices(&out),
            error: None,
        },
        Err(err) => SelfTestEnv {
            adb_found: true,
            adb_on_path,
            adb_path: adb_str,
            adb_version: version,
            devices: Vec::new(),
            error: Some(err),
        },
    }
}

fn load_record_with_options(
    id: &str,
    hydrate_hardware: bool,
) -> Result<SelfTestRecord, SelfTestError> {
    let clean = sanitize_id(id).ok_or_else(|| SelfTestError::new("invalid_id"))?;
    let path = records_dir()?.join(format!("{clean}.json"));
    let bytes = std::fs::read(&path).map_err(|_| SelfTestError::new("record_missing"))?;
    let stored = serde_json::from_slice::<StoredSelfTestRecord>(&bytes)
        .map_err(|_| SelfTestError::new("record_missing"))?;
    Ok(stored.into_record_with_options(&blobs_dir()?, hydrate_hardware))
}

fn load_record_raw(id: &str) -> Result<SelfTestRecord, SelfTestError> {
    load_record_with_options(id, true)
}

struct CachedAnalysisRecord {
    len: u64,
    mtime_nanos: u128,
    record: SelfTestRecord,
}

pub(crate) fn load_record_for_analysis(id: &str) -> Result<SelfTestRecord, SelfTestError> {
    static CACHE: std::sync::LazyLock<
        std::sync::Mutex<std::collections::HashMap<std::path::PathBuf, CachedAnalysisRecord>>,
    > = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

    let clean = sanitize_id(id).ok_or_else(|| SelfTestError::new("invalid_id"))?;
    let path = records_dir()?.join(format!("{clean}.json"));
    let stamp = std::fs::metadata(&path).ok().and_then(|meta| {
        let modified = meta.modified().ok()?;
        let nanos = modified
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_nanos();
        Some((meta.len(), nanos))
    });
    if let Some((len, mtime_nanos)) = stamp
        && let Ok(guard) = CACHE.lock()
        && let Some(cached) = guard.get(&path)
        && cached.len == len
        && cached.mtime_nanos == mtime_nanos
    {
        return Ok(cached.record.clone());
    }
    let record = load_record_with_options(id, false)?;
    if let Some((len, mtime_nanos)) = stamp
        && let Ok(mut guard) = CACHE.lock()
    {
        if guard.len() >= 256 && !guard.contains_key(&path) {
            guard.clear();
        }
        guard.insert(
            path,
            CachedAnalysisRecord {
                len,
                mtime_nanos,
                record: record.clone(),
            },
        );
    }
    Ok(record)
}

fn load_records_for_analysis_parallel(ids: &[String]) -> Vec<Option<SelfTestRecord>> {
    if ids.len() <= 4 {
        return ids
            .iter()
            .map(|id| load_record_for_analysis(id).ok())
            .collect();
    }
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 6)
        .min(ids.len());
    let chunk_size = ids.len().div_ceil(workers);
    std::thread::scope(|scope| {
        let handles: Vec<_> = ids
            .chunks(chunk_size)
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .iter()
                        .map(|id| load_record_for_analysis(id).ok())
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        let mut out = Vec::with_capacity(ids.len());
        for handle in handles {
            if let Ok(mut part) = handle.join() {
                out.append(&mut part);
            }
        }
        out
    })
}

fn upsert_index_summary(
    index: &mut Vec<SelfTestSummary>,
    summary: SelfTestSummary,
    insert_if_missing: bool,
) -> Result<(), SelfTestError> {
    *index = storage::mutate_index(|items| {
        if let Some(slot) = items.iter_mut().find(|item| item.id == summary.id) {
            *slot = summary;
        } else if insert_if_missing {
            items.insert(0, summary);
        }
    })?;
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct OutdatedRecordPreview {
    pub id: String,
    pub name: String,
    pub model: String,
    pub build: String,
    pub old_rules_version: u32,
    pub old_status: String,
    pub old_errors: usize,
    pub old_warnings: usize,
    pub new_status: String,
    pub new_errors: usize,
    pub new_warnings: usize,
    pub changed: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PreviewOutdatedResult {
    pub items: Vec<OutdatedRecordPreview>,
    pub skipped_frozen: usize,
    pub current_rules_version: u32,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct RecheckOutdatedResult {
    pub updated_ids: Vec<String>,
    #[serde(default)]
    pub failed_ids: Vec<String>,
    pub skipped_frozen: usize,
    pub current_rules_version: u32,
}

pub fn is_record_frozen(rec: &SelfTestRecord) -> bool {
    rec.locked_baseline
        || rec.evaluation_mode.eq_ignore_ascii_case("build_date")
        || !rec.verdict.eq_ignore_ascii_case("pending")
        || !rec.review.decisions.is_empty()
        || !rec.review.updated_at.trim().is_empty()
}

fn recompute_checks(record: &mut SelfTestRecord, index: &[SelfTestSummary]) {
    normalize_record(record);
    let baseline = diff::resolve_baseline(record, None, index);
    match &baseline {
        Ok(Some(base)) => record.baseline_id = base.id.clone(),
        Err(error) if error.code == "invalid_baseline" => record.baseline_id = "__none__".into(),
        _ if record.baseline_id.trim() == "__auto__" => record.baseline_id.clear(),
        _ => {}
    }
    let baseline = baseline.ok().flatten();
    record.checks = crate::checks::evaluate(record, baseline.as_ref());
    record.rules_version = crate::checks::CHECK_RULES_VERSION;
}

fn record_with_checks(mut record: SelfTestRecord) -> SelfTestRecord {
    normalize_record(&mut record);
    if record.checks.is_empty()
        && !is_record_frozen(&record)
        && let Ok(index) = read_hydrated_index()
    {
        recompute_checks(&mut record, &index);
    }
    record
}

pub async fn self_test_adb_restart(adb_path: Option<String>) -> SelfTestEnv {
    let Some(adb) = resolve_adb(adb_path.as_deref()) else {
        return SelfTestEnv {
            adb_found: false,
            adb_on_path: None,
            adb_path: String::new(),
            adb_version: String::new(),
            devices: Vec::new(),
            error: Some("adb not found".to_owned()),
        };
    };
    let _ = run_adb(&adb, &["kill-server"]).await;
    let adb_for_start = adb.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let mut cmd = std::process::Command::new(&adb_for_start);
        cmd.arg("start-server")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        if let Ok((mut child, _)) = crate::cmd_util::spawn_detached_console(&mut cmd) {
            let _ = child.wait();
        }
    })
    .await;
    self_test_env(adb_path).await
}

pub async fn self_test_wait_device(
    adb_path: Option<String>,
    serial: String,
    timeout_secs: Option<u64>,
) -> Result<SelfTestEnv, SelfTestError> {
    let serial = serial.trim().to_owned();
    if serial.is_empty() {
        return Err(SelfTestError::new("invalid_id"));
    }
    let adb = resolve_adb(adb_path.as_deref()).ok_or_else(|| SelfTestError::new("adb_missing"))?;
    let timeout = timeout_secs.unwrap_or(30).clamp(1, 600);
    let deadline = std::time::Instant::now() + Duration::from_secs(timeout);
    loop {
        if let Ok(raw) = run_adb(&adb, &["devices", "-l"]).await {
            let ready = parse_adb_devices(&raw)
                .into_iter()
                .any(|device| device.serial == serial && device.state == "device");
            if ready {
                return Ok(self_test_env(adb_path).await);
            }
        }
        if std::time::Instant::now() >= deadline {
            return Err(SelfTestError::new("device_timeout"));
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfTestCollectProgress {
    pub step: String,
    pub step_index: usize,
    pub step_total: usize,
    pub percent: u8,
    pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[allow(clippy::too_many_arguments)]
pub async fn self_test_run(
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
    self_test_run_with_progress(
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
        |_| {},
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn self_test_run_with_progress<F>(
    adb_path: Option<String>,
    serial: String,
    note: Option<String>,
    name: Option<String>,
    test_type: Option<String>,
    tags: Option<Vec<String>>,
    model_code: Option<String>,
    ota_version: Option<String>,
    patch_reference: Option<String>,
    _patch_valid_days: Option<u32>,
    mut on_progress: F,
) -> Result<SelfTestRecord, SelfTestError>
where
    F: FnMut(SelfTestCollectProgress),
{
    const STEP_TOTAL: usize = 6;
    let serial = serial.trim().to_owned();
    if serial.is_empty() {
        return Err(SelfTestError::new("collect_failed"));
    }
    let adb = resolve_adb(adb_path.as_deref()).ok_or_else(|| SelfTestError::new("adb_missing"))?;
    let started = std::time::Instant::now();
    let mut emit = |step: &str, step_index: usize, percent: u8, detail: Option<String>| {
        on_progress(SelfTestCollectProgress {
            step: step.to_owned(),
            step_index,
            step_total: STEP_TOTAL,
            percent,
            elapsed_ms: started.elapsed().as_millis() as u64,
            detail,
        });
    };
    let device = capture::Device {
        adb: &adb,
        serial: &serial,
    };
    emit("properties", 1, 6, None);
    let prop_args = ["-s", serial.as_str(), "shell", "getprop"];
    let (version, props) = tokio::join!(run_adb(&adb, &["version"]), run_adb(&adb, &prop_args));
    let adb_version = version
        .unwrap_or_default()
        .lines()
        .next()
        .unwrap_or_default()
        .trim()
        .to_owned();
    let getprop_raw =
        props.map_err(|message| SelfTestError::with_message("adb_failed", message))?;
    let prop_map = parse_getprop_map(&getprop_raw);
    if prop_map.is_empty() {
        return Err(SelfTestError::new("collect_failed"));
    }
    let mut fields = extract_key_fields(&prop_map);
    let properties_ms = started.elapsed().as_millis() as u64;
    let model_hint = fields
        .get("model")
        .filter(|v| v.as_str() != "(not set)")
        .cloned();
    emit("packages", 2, 18, model_hint);
    let ((pkg_raw, feat_raw, lib_raw), packages_ms) = capture::timed(async {
        tokio::join!(
            device.shell("pm list package"),
            device.shell("pm list features"),
            device.shell("pm list libraries")
        )
    })
    .await;
    let packages = clean_list_lines(&pkg_raw, "package:");
    let features = clean_list_lines(&feat_raw, "feature:");
    emit(
        "drm",
        3,
        36,
        Some(format!("{} / {}", packages.len(), features.len())),
    );
    let (
        ((widevine, dumpsys_media_drm, dumpsys_aidl_widevine, dumpsys_media_metrics), svc_raw),
        drm_ms,
    ) = capture::timed(async { tokio::join!(device.drm(&prop_map), device.shell("service list")) })
        .await;
    let mut drm_sections = Vec::new();
    let drm_props = getprop_raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && is_drm_line(l))
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if !drm_props.is_empty() {
        drm_sections.push(DrmSection {
            name: "properties".to_owned(),
            lines: drm_props,
        });
    }

    let drm_features = features
        .iter()
        .filter(|f| f.to_ascii_lowercase().contains("drm"))
        .cloned()
        .collect::<Vec<_>>();
    if !drm_features.is_empty() {
        drm_sections.push(DrmSection {
            name: "features".to_owned(),
            lines: drm_features,
        });
    }

    let mut drm_facts = Vec::new();
    if !svc_raw.is_empty() {
        let drm_svcs = svc_raw
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && is_drm_line(l))
            .map(str::to_owned)
            .collect::<Vec<_>>();
        if !drm_svcs.is_empty() {
            drm_sections.push(DrmSection {
                name: "services".to_owned(),
                lines: drm_svcs,
            });
        }
    }

    if !widevine.source.is_empty() {
        fields.insert("widevine_source".into(), widevine.source.clone());
        drm_facts.push(format!("Widevine source: {}", widevine.source));
    }
    if !widevine.inferred_level.is_empty() {
        fields.insert(
            "widevine_inferred_level".into(),
            widevine.inferred_level.clone(),
        );
        drm_facts.push(format!("Widevine inferred: {}", widevine.inferred_level));
    }
    if !widevine.level.is_empty() {
        drm_facts.push(format!("Widevine securityLevel: {}", widevine.level));
        fields.insert("widevine_level".to_owned(), widevine.level.clone());
    } else {
        fields.insert("widevine_level".to_owned(), "(not set)".to_owned());
    }
    if !widevine.version.is_empty() {
        drm_facts.push(format!("Widevine version: {}", widevine.version));
    }
    if !widevine.vendor.is_empty() {
        drm_facts.push(format!("Widevine vendor: {}", widevine.vendor));
    }
    if !widevine.hdcp_level.is_empty() {
        drm_facts.push(format!("Widevine hdcpLevel: {}", widevine.hdcp_level));
    }
    if !widevine.max_hdcp_level.is_empty() {
        drm_facts.push(format!(
            "Widevine maxHdcpLevel: {}",
            widevine.max_hdcp_level
        ));
    }
    if !widevine.system_id.is_empty() {
        drm_facts.push(format!("Widevine systemId: {}", widevine.system_id));
    }
    if let Some(bsp) = prop_map
        .get("ro.netflix.bsp_rev")
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
    {
        drm_facts.push(format!("Netflix BSP: {bsp}"));
    }

    for (sec_name, raw) in [
        ("dumpsys media.drm", dumpsys_media_drm.as_str()),
        (
            "dumpsys IDrmFactory/widevine",
            dumpsys_aidl_widevine.as_str(),
        ),
    ] {
        let lines = raw
            .lines()
            .map(str::trim_end)
            .filter(|l| !l.trim().is_empty())
            .take(120)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        if !lines.is_empty() {
            drm_sections.push(DrmSection {
                name: sec_name.to_owned(),
                lines,
            });
        }
    }

    let metric_drm_lines = dumpsys_media_metrics
        .lines()
        .map(str::trim_end)
        .filter(|l| {
            let low = l.to_ascii_lowercase();
            low.contains("widevine") || low.contains("edef8ba9")
        })
        .take(60)
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if !metric_drm_lines.is_empty() {
        drm_sections.push(DrmSection {
            name: "dumpsys media.metrics (drm)".to_owned(),
            lines: metric_drm_lines,
        });
    }

    if !lib_raw.is_empty() {
        let drm_libs = lib_raw
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && is_drm_line(l))
            .map(str::to_owned)
            .collect::<Vec<_>>();
        if !drm_libs.is_empty() {
            drm_sections.push(DrmSection {
                name: "libraries".to_owned(),
                lines: drm_libs,
            });
        }
    }

    let drm_hint = if !widevine.level.is_empty() {
        Some(format!("Widevine {}", widevine.level))
    } else if !widevine.inferred_level.is_empty() {
        Some(format!("Widevine {}", widevine.inferred_level))
    } else {
        None
    };
    emit("launcher_cdd", 4, 54, drm_hint);
    let ((launcher, launcher_ms), ((vintf_raw, apex_raw, mainline_raw, ver_raw), cdd_ms)) = tokio::join!(
        capture::timed(collect_launcher_layout(&adb, &serial)),
        capture::timed(async {
            let (vintf, apex, mainline) = tokio::join!(
                    device.shell("cat /vendor/etc/vintf/manifest.xml /odm/etc/vintf/manifest.xml 2>/dev/null; true"),
                    device.shell("pm list packages --apex-only"),
                    device.shell("dumpsys package com.google.android.modulemetadata")
                );
            let versions = device.shell("pm list packages --show-versioncode").await;
            (vintf, apex, mainline, versions)
        })
    );
    let launcher_layout = Some(launcher);
    emit("hardware", 5, 74, None);
    let (mut hardware_snapshot, hardware_ms) =
        capture::timed(collect_hardware(&adb, &serial, &prop_map)).await;
    hardware_snapshot.capture_ms = BTreeMap::from([
        ("properties".into(), properties_ms),
        ("packages".into(), packages_ms),
        ("drm".into(), drm_ms),
        ("launcher".into(), launcher_ms),
        ("cdd".into(), cdd_ms),
        ("hardware".into(), hardware_ms),
        ("total".into(), started.elapsed().as_millis() as u64),
    ]);
    let mut cdd_props = extract_cdd_props(&prop_map);
    if !widevine.level.is_empty() {
        cdd_props.insert("cdd.drm.widevine.level".to_owned(), widevine.level.clone());
    }
    if let Some(layout) = &launcher_layout {
        let size = layout.display_size.trim();
        if !size.is_empty() && size != "(not set)" {
            cdd_props.insert("cdd.display.size".to_owned(), size.to_owned());
        }
        let density = layout.display_density.trim();
        if !density.is_empty() && density != "(not set)" {
            cdd_props.insert("cdd.display.density".to_owned(), density.to_owned());
        }
    }
    capture::system_fields(&hardware_snapshot, &mut fields, &mut cdd_props);
    if let Some(level) = parse_vintf_target_level(&vintf_raw) {
        fields.insert("vintf_fcm".into(), level.clone());
        cdd_props.insert("cdd.vintf.target_fcm_level".into(), level);
    }
    if let Some(mainline) = parse_mainline_version(&mainline_raw) {
        fields.insert("mainline".into(), mainline.clone());
        cdd_props.insert("cdd.mainline.version".into(), mainline);
    }
    let apex_count = clean_list_lines(&apex_raw, "package:").len();
    if apex_count > 0 {
        cdd_props.insert("cdd.apex.count".into(), apex_count.to_string());
    }
    cdd_props.extend(parse_key_package_versions(&ver_raw));
    let hardware = Some(hardware_snapshot);

    let build_date_utc = prop_map
        .get("ro.build.date.utc")
        .and_then(|value| value.trim().parse::<i64>().ok());
    let now = chrono::Local::now();
    let id = now.format("%Y%m%d-%H%M%S-%3f").to_string();
    let collected_at = now.to_rfc3339();
    let mut record = SelfTestRecord {
        id: id.clone(),
        collected_at,
        name: String::new(),
        serial,
        adb_path: adb.to_string_lossy().into_owned(),
        adb_version,
        note: note.unwrap_or_default().trim().to_owned(),
        test_type: normalize_test_type(&test_type.unwrap_or_default()),
        tags: normalize_tags(&tags.unwrap_or_default()),
        model_code: model_code.unwrap_or_default().trim().to_owned(),
        ota_version: ota_version.unwrap_or_default().trim().to_uppercase(),
        verdict: default_verdict(),
        baseline_id: String::new(),
        locked_baseline: false,
        evaluation_mode: String::new(),
        mada_lock_scope: String::new(),
        build_date_utc,
        patch_reference: patch_reference
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| now.format("%Y-%m-%d").to_string()),
        patch_valid_days: crate::checks::DEFAULT_PATCH_VALID_DAYS,
        rules_version: 0,
        checks: Vec::new(),
        fields,
        cdd_props,
        drm_facts,
        drm_sections,
        packages,
        features,
        launcher_layout,
        preflight: None,
        hardware,
        review: ReviewLedger::default(),
        artifacts: Artifacts::default(),
    };

    emit("evaluate_save", 6, 90, None);
    let mut index = read_hydrated_index()?;
    if record.mada_lock_scope.is_empty() {
        record.mada_lock_scope = storage::lookup_model_mada_scope(&record);
    }
    recompute_checks(&mut record, &index);
    let wanted = name
        .map(|value| sanitize_name(&value))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default_name(&record));
    record.name = unique_name(&index, &wanted, &record.id);
    save_record_internal(&record)?;
    index.insert(0, summary_of(&record));
    write_index(&index)?;
    emit("done", 6, 100, None);
    Ok(record)
}

pub async fn self_test_launcher_layout(
    adb_path: Option<String>,
    serial: String,
) -> Result<LauncherLayout, SelfTestError> {
    let serial = serial.trim().to_owned();
    if serial.is_empty() {
        return Err(SelfTestError::new("collect_failed"));
    }
    let adb = resolve_adb(adb_path.as_deref()).ok_or_else(|| SelfTestError::new("adb_missing"))?;
    Ok(collect_launcher_layout(&adb, &serial).await)
}

pub async fn self_test_overlay_lookup(
    serial: String,
    package: String,
    resource: String,
) -> Result<String, String> {
    let adb = resolve_adb(None).ok_or_else(|| "ADB was not found.".to_owned())?;
    lookup_overlay_resource(&adb, &serial, &package, &resource).await
}

fn field_or_cdd(record: &SelfTestRecord, field_key: &str, cdd_key: &str) -> String {
    record
        .fields
        .get(field_key)
        .filter(|value| !value.trim().is_empty() && value.trim() != "(not set)")
        .or_else(|| {
            record
                .cdd_props
                .get(cdd_key)
                .filter(|value| !value.trim().is_empty() && value.trim() != "(not set)")
        })
        .map(|value| value.trim().to_owned())
        .unwrap_or_default()
}

fn record_build_type(record: &SelfTestRecord) -> String {
    record
        .fields
        .get("buildtype")
        .filter(|v| !v.trim().is_empty() && v.as_str() != "(not set)")
        .cloned()
        .unwrap_or_else(|| field_or_cdd(record, "build_type", "ro.build.type"))
}

fn hydrate_summary_identity(item: &mut SelfTestSummary, record: &SelfTestRecord) {
    item.model = field_or_cdd(record, "model", "ro.product.model");
    item.model_code = record.model_code.clone();
    item.is_preflight = record.preflight.is_some();
    item.vendor_boot_debug = record.artifacts.vendor_boot_debug.path.clone();
    item.soc_vendor = record
        .fields
        .get("soc_vendor")
        .filter(|value| value.trim() != "(not set)")
        .cloned()
        .unwrap_or_default();
    item.soc_model = record
        .fields
        .get("soc_model")
        .filter(|value| value.trim() != "(not set)")
        .cloned()
        .unwrap_or_default();
    item.locked_baseline = record.locked_baseline;
    item.evaluation_mode = record.evaluation_mode.clone();
    item.fingerprint = field_or_cdd(record, "fingerprint", "ro.build.fingerprint");
    item.base_os = field_or_cdd(record, "base_os", "ro.build.version.base_os");
    item.device = field_or_cdd(record, "device", "ro.product.device");
    item.build_type = record_build_type(record);
}

fn read_hydrated_index() -> Result<Vec<SelfTestSummary>, SelfTestError> {
    let mut items = read_index()?;
    for item in &mut items {
        if [
            &item.fingerprint,
            &item.device,
            &item.soc_model,
            &item.model,
        ]
        .iter()
        .any(|s| s.trim().is_empty() || s.trim() == "(not set)")
            && let Ok(record) = load_record_for_analysis(&item.id)
        {
            hydrate_summary_identity(item, &record);
        }
    }
    Ok(items)
}

pub fn self_test_list() -> Result<Vec<SelfTestSummary>, SelfTestError> {
    let mut items = read_index()?;
    let ids: Vec<String> = items.iter().map(|item| item.id.clone()).collect();
    let loaded: Vec<Option<SelfTestRecord>> = load_records_for_analysis_parallel(&ids)
        .into_iter()
        .zip(items.iter_mut())
        .map(|(maybe_record, item)| {
            let record = maybe_record?;
            item.rules_frozen = is_record_frozen(&record);
            item.rules_version = record.rules_version;
            let record = record_with_checks(record);
            hydrate_summary_identity(item, &record);
            Some(record)
        })
        .collect();
    let snapshot = items.clone();
    for (item, maybe_record) in items.iter_mut().zip(loaded) {
        let Some(record) = maybe_record else {
            continue;
        };
        let plan = review_plan_for(&record, None, &snapshot);
        let status = review::status_of(&plan);
        item.review_status = status.state;
        item.review_pending = status.pending;
        item.reviewer = record.review.reviewer.clone();
        item.reviewed_at = record.review.updated_at.clone();
    }
    Ok(items)
}

fn merge_review_summary(
    summary: &mut SelfTestSummary,
    record: &SelfTestRecord,
    plan: &review::ReviewPlan,
) {
    summary.review_status = review::status_of(plan).state;
    summary.review_pending = plan.counts.pending;
    summary.reviewer = record.review.reviewer.clone();
    summary.reviewed_at = record.review.updated_at.clone();
    summary.vendor_boot_debug = record.artifacts.vendor_boot_debug.path.clone();
}

pub fn self_test_review_plan(
    id: String,
    baseline_id: Option<String>,
) -> Result<review::ReviewPlan, SelfTestError> {
    let record = record_with_checks(load_record_raw(&id)?);
    let index = read_hydrated_index()?;
    Ok(review_plan_for(&record, baseline_id.as_deref(), &index))
}

pub fn self_test_review_status(
    ids: Vec<String>,
) -> Result<Vec<review::ReviewStatusSummary>, SelfTestError> {
    let index = read_hydrated_index()?;
    let mut out = Vec::new();
    for id in ids {
        let Ok(record) = load_record_raw(&id) else {
            continue;
        };
        let record = record_with_checks(record);
        let plan = review_plan_for(&record, None, &index);
        out.push(review::status_of(&plan));
    }
    Ok(out)
}

pub fn self_test_review_save(
    id: String,
    baseline_id: Option<String>,
    fingerprint: String,
    reviewer: Option<String>,
    decisions: BTreeMap<String, review::ReviewDecision>,
    artifacts: Artifacts,
) -> Result<SelfTestRecord, SelfTestError> {
    let mut record = record_with_checks(load_record_raw(&id)?);
    record.artifacts = review::normalize_artifacts(artifacts);
    let index = read_hydrated_index()?;
    let plan = review_plan_for(&record, baseline_id.as_deref(), &index);
    let ledger = review::validate_and_build_ledger(
        &plan,
        &fingerprint,
        reviewer.as_deref().unwrap_or_default(),
        &decisions,
    )
    .map_err(SelfTestError::new)?;
    record.artifacts.vendor_boot_debug.checked =
        !record.artifacts.vendor_boot_debug.path.is_empty()
            && ledger
                .decisions
                .get("artifact:vendor_boot_debug")
                .is_some_and(|decision| decision.state == "confirmed");
    record.review = ledger;
    save_record_internal(&record)?;

    let current_plan = review_plan_for(&record, baseline_id.as_deref(), &index);
    let mut summary = summary_of(&record);
    merge_review_summary(&mut summary, &record, &current_plan);
    let mut items = index;
    upsert_index_summary(&mut items, summary, true)?;
    Ok(record)
}

pub fn self_test_get(id: String) -> Result<SelfTestRecord, SelfTestError> {
    let mut record = load_record_raw(&id)?;
    normalize_record(&mut record);
    let needs_auto_refresh = !is_record_frozen(&record)
        && (record.checks.is_empty() || record.rules_version < crate::checks::CHECK_RULES_VERSION);
    if needs_auto_refresh && let Ok(mut index) = read_hydrated_index() {
        recompute_checks(&mut record, &index);
        if save_record_internal(&record).is_ok() {
            let _ = upsert_index_summary(&mut index, summary_of(&record), false);
        }
    }
    Ok(record)
}

pub fn normalize_evaluation_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "build_date" => "build_date".to_owned(),
        "current" => "current".to_owned(),
        _ => String::new(),
    }
}

pub fn normalize_mada_lock_scope(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "applicable" => "applicable".to_owned(),
        "not_applicable" => "not_applicable".to_owned(),
        _ => String::new(),
    }
}

pub fn effective_mada_lock_scope(record: &SelfTestRecord) -> &'static str {
    match record.mada_lock_scope.trim().to_ascii_lowercase().as_str() {
        "applicable" => "applicable",
        "not_applicable" => "not_applicable",
        _ => "unknown",
    }
}

pub fn self_test_set_mada_lock_scope(
    id: String,
    scope: String,
    apply_to_model: bool,
) -> Result<SelfTestRecord, SelfTestError> {
    let mut rec = record_with_checks(load_record_raw(&id)?);
    guard_unlocked(&rec)?;
    let normalized = normalize_mada_lock_scope(&scope);
    let mut index = read_hydrated_index()?;
    let snapshot = index.clone();
    rec.mada_lock_scope = normalized.clone();
    recompute_checks(&mut rec, &snapshot);
    save_record_internal(&rec)?;
    upsert_index_summary(&mut index, summary_of(&rec), true)?;
    if apply_to_model {
        storage::save_model_mada_scope(&rec, &normalized)?;
        if let Some(target_key) = storage::primary_mada_scope_key(&rec) {
            let mut updated_summaries = Vec::new();
            for item in &snapshot {
                if item.id == rec.id {
                    continue;
                }
                if storage::summary_primary_mada_scope_key(item).as_deref()
                    != Some(target_key.as_str())
                {
                    continue;
                }
                let Ok(mut other) = load_record_raw(&item.id) else {
                    continue;
                };
                normalize_record(&mut other);
                if is_record_frozen(&other)
                    || storage::primary_mada_scope_key(&other).as_deref()
                        != Some(target_key.as_str())
                    || normalize_mada_lock_scope(&other.mada_lock_scope) == normalized
                {
                    continue;
                }
                other.mada_lock_scope = normalized.clone();
                recompute_checks(&mut other, &snapshot);
                if save_record_internal(&other).is_ok() {
                    updated_summaries.push(summary_of(&other));
                }
            }
            if !updated_summaries.is_empty() {
                let _ = storage::mutate_index(|items| {
                    for summary in updated_summaries {
                        if let Some(slot) = items.iter_mut().find(|item| item.id == summary.id) {
                            *slot = summary;
                        }
                    }
                });
            }
        }
    }
    Ok(rec)
}

pub fn baseline_dependents(id: &str, index: &[SelfTestSummary]) -> Vec<String> {
    let target = id.trim();
    if target.is_empty() {
        return Vec::new();
    }
    index
        .iter()
        .filter(|item| item.id != target && item.baseline_id.trim() == target)
        .map(|item| item.id.clone())
        .collect()
}

pub fn guard_unlocked(rec: &SelfTestRecord) -> Result<(), SelfTestError> {
    if rec.locked_baseline {
        return Err(SelfTestError::with_message(
            "baseline_locked",
            "This record is locked as a compliance baseline. Unlock it before editing, renaming, or deleting.",
        ));
    }
    Ok(())
}

pub fn guard_deletable(
    rec: &SelfTestRecord,
    index: &[SelfTestSummary],
) -> Result<(), SelfTestError> {
    guard_unlocked(rec)?;
    let dependents = baseline_dependents(&rec.id, index);
    if !dependents.is_empty() {
        return Err(SelfTestError::with_message(
            "baseline_in_use",
            format!(
                "This record is referenced as a compliance baseline by {} record(s).",
                dependents.len()
            ),
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn self_test_update_meta(
    id: String,
    note: String,
    name: String,
    test_type: String,
    tags: Vec<String>,
    model_code: String,
    ota_version: String,
    verdict: String,
    patch_reference: String,
    _patch_valid_days: u32,
    baseline_id: Option<String>,
    evaluation_mode: Option<String>,
) -> Result<SelfTestRecord, SelfTestError> {
    let mut rec = record_with_checks(load_record_raw(&id)?);
    guard_unlocked(&rec)?;
    rec.note = note.trim().to_owned();
    rec.model_code = model_code.trim().to_owned();
    rec.ota_version = ota_version.trim().to_uppercase();
    rec.test_type = normalize_test_type(&test_type);
    rec.tags = normalize_tags(&tags);
    rec.verdict = match verdict.trim() {
        "pass" | "fail" | "pending" => verdict.trim().to_owned(),
        _ => "pending".to_owned(),
    };
    if !patch_reference.trim().is_empty() {
        rec.patch_reference = patch_reference.trim().to_owned();
    }
    if let Some(baseline) = baseline_id {
        rec.baseline_id = baseline.trim().to_owned();
    }
    if let Some(mode) = evaluation_mode {
        rec.evaluation_mode = normalize_evaluation_mode(&mode);
    }

    let mut index = read_hydrated_index()?;
    let wanted = if name.trim().is_empty() {
        default_name(&rec)
    } else {
        sanitize_name(&name)
    };
    rec.name = unique_name(&index, &wanted, &rec.id);
    recompute_checks(&mut rec, &index);
    save_record_internal(&rec)?;

    upsert_index_summary(&mut index, summary_of(&rec), true)?;
    Ok(rec)
}

pub fn self_test_rename(id: String, name: String) -> Result<SelfTestRecord, SelfTestError> {
    let mut rec = record_with_checks(load_record_raw(&id)?);
    guard_unlocked(&rec)?;
    let mut index = read_index()?;
    let wanted = if name.trim().is_empty() {
        default_name(&rec)
    } else {
        sanitize_name(&name)
    };
    rec.name = unique_name(&index, &wanted, &rec.id);
    save_record_internal(&rec)?;
    upsert_index_summary(&mut index, summary_of(&rec), false)?;
    Ok(rec)
}

pub fn self_test_set_baseline_lock(
    id: String,
    locked: bool,
) -> Result<SelfTestRecord, SelfTestError> {
    let mut rec = record_with_checks(load_record_raw(&id)?);
    rec.locked_baseline = locked;
    save_record_internal(&rec)?;
    let mut index = read_index()?;
    upsert_index_summary(&mut index, summary_of(&rec), true)?;
    Ok(rec)
}

pub fn self_test_set_compliance_baseline(
    id: String,
    baseline_id: Option<String>,
) -> Result<SelfTestRecord, SelfTestError> {
    let mut rec = record_with_checks(load_record_raw(&id)?);
    guard_unlocked(&rec)?;
    let mut index = read_hydrated_index()?;
    match baseline_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        None | Some("__none__") => {
            rec.baseline_id = "__none__".to_owned();
        }
        Some("__auto__") => {
            rec.baseline_id.clear();
        }
        Some(target) => {
            if target == rec.id {
                return Err(SelfTestError::with_message(
                    "invalid_baseline",
                    "A record cannot be its own compliance baseline.",
                ));
            }
            let mut target_rec = record_with_checks(load_record_raw(target)?);
            if !diff::valid_baseline(&rec, &target_rec, &index) {
                return Err(SelfTestError::with_message(
                    "invalid_baseline",
                    "Baseline record conflicts with this record's model, project, or hardware.",
                ));
            }
            if !target_rec.locked_baseline {
                target_rec.locked_baseline = true;
                save_record_internal(&target_rec)?;
                upsert_index_summary(&mut index, summary_of(&target_rec), false)?;
            }
            rec.baseline_id = target_rec.id;
        }
    }
    recompute_checks(&mut rec, &index);
    save_record_internal(&rec)?;
    upsert_index_summary(&mut index, summary_of(&rec), true)?;
    Ok(rec)
}

pub fn self_test_recheck(
    id: String,
    baseline_id: Option<String>,
) -> Result<SelfTestRecord, SelfTestError> {
    let mut rec = record_with_checks(load_record_raw(&id)?);
    guard_unlocked(&rec)?;
    if let Some(baseline) = baseline_id {
        rec.baseline_id = baseline.trim().to_owned();
    }
    let mut index = read_hydrated_index()?;
    recompute_checks(&mut rec, &index);
    save_record_internal(&rec)?;
    upsert_index_summary(&mut index, summary_of(&rec), false)?;
    Ok(rec)
}

pub fn self_test_preview_recheck(
    id: String,
    baseline_id: Option<String>,
) -> Result<Vec<SelfTestCheck>, SelfTestError> {
    let mut rec = load_record_for_analysis(&id)?;
    normalize_record(&mut rec);
    if let Some(baseline) = baseline_id {
        rec.baseline_id = baseline.trim().to_owned();
    }
    let index = read_hydrated_index()?;
    recompute_checks(&mut rec, &index);
    Ok(rec.checks)
}

fn checks_changed(mut previous: Vec<SelfTestCheck>, current: &[SelfTestCheck]) -> bool {
    previous.sort_unstable();
    let mut sorted = current.iter().collect::<Vec<_>>();
    sorted.sort_unstable();
    !previous.iter().eq(sorted)
}

pub fn self_test_preview_recheck_outdated() -> Result<PreviewOutdatedResult, SelfTestError> {
    let current = crate::checks::CHECK_RULES_VERSION;
    let index = read_hydrated_index()?;
    let outdated: Vec<&SelfTestSummary> = index
        .iter()
        .filter(|item| item.rules_version < current)
        .collect();
    let ids: Vec<String> = outdated.iter().map(|item| item.id.clone()).collect();
    let loaded = load_records_for_analysis_parallel(&ids);
    let mut items = Vec::new();
    let mut skipped_frozen = 0_usize;

    for (item, maybe_rec) in outdated.into_iter().zip(loaded) {
        let Some(mut rec) = maybe_rec else {
            continue;
        };
        normalize_record(&mut rec);
        if rec.rules_version >= current {
            continue;
        }
        if is_record_frozen(&rec) {
            skipped_frozen += 1;
            continue;
        }
        let old_rules_version = rec.rules_version;
        let (old_errors, old_warnings, _) = crate::checks::counts(&rec.checks);
        let old_status = if rec.checks.is_empty() {
            "unknown".to_owned()
        } else {
            crate::checks::status(&rec.checks).to_owned()
        };
        let previous = std::mem::take(&mut rec.checks);
        recompute_checks(&mut rec, &index);
        let (new_errors, new_warnings, _) = crate::checks::counts(&rec.checks);
        let new_status = if rec.checks.is_empty() {
            "unknown".to_owned()
        } else {
            crate::checks::status(&rec.checks).to_owned()
        };
        let changed = checks_changed(previous, &rec.checks);
        items.push(OutdatedRecordPreview {
            id: rec.id,
            name: rec.name,
            model: item.model.clone(),
            build: item.build.clone(),
            old_rules_version,
            old_status,
            old_errors,
            old_warnings,
            new_status,
            new_errors,
            new_warnings,
            changed,
        });
    }

    Ok(PreviewOutdatedResult {
        items,
        skipped_frozen,
        current_rules_version: current,
    })
}

pub fn self_test_recheck_outdated() -> Result<RecheckOutdatedResult, SelfTestError> {
    let current = crate::checks::CHECK_RULES_VERSION;
    let mut index = read_hydrated_index()?;
    let snapshot = index.clone();
    let mut updated_ids = Vec::new();
    let mut failed_ids = Vec::new();
    let mut dirty = false;
    let mut skipped_frozen = 0_usize;

    for item in &mut index {
        if item.rules_version >= current {
            continue;
        }
        let Ok(mut rec) = load_record_raw(&item.id) else {
            failed_ids.push(item.id.clone());
            continue;
        };
        normalize_record(&mut rec);
        if rec.rules_version >= current {
            *item = summary_of(&rec);
            dirty = true;
            continue;
        }
        if is_record_frozen(&rec) {
            skipped_frozen += 1;
            continue;
        }
        recompute_checks(&mut rec, &snapshot);
        if save_record_internal(&rec).is_err() {
            failed_ids.push(item.id.clone());
            continue;
        }
        *item = summary_of(&rec);
        dirty = true;
        updated_ids.push(rec.id);
    }

    if dirty {
        write_index(&index)?;
    }

    Ok(RecheckOutdatedResult {
        updated_ids,
        failed_ids,
        skipped_frozen,
        current_rules_version: current,
    })
}

pub fn self_test_delete(id: String) -> Result<(), SelfTestError> {
    let clean = sanitize_id(&id).ok_or_else(|| SelfTestError::new("invalid_id"))?;
    let index = read_index()?;
    if let Ok(rec) = load_record_raw(&clean) {
        guard_deletable(&rec, &index)?;
    }
    let path = records_dir()?.join(format!("{clean}.json"));
    if path.exists() {
        std::fs::remove_file(&path).map_err(|_| SelfTestError::new("io_failed"))?;
    }
    let _ = storage::mutate_index(|items| items.retain(|s| s.id != clean))?;
    let _ = gc_orphan_blobs();
    Ok(())
}

pub fn self_test_diff(left_id: String, right_id: String) -> Result<SelfTestDiff, SelfTestError> {
    let left = record_with_checks(load_record_for_analysis(&left_id)?);
    let right = record_with_checks(load_record_for_analysis(&right_id)?);
    Ok(compute_diff(&left, &right))
}

pub fn self_test_storage() -> Result<String, SelfTestError> {
    Ok(data_dir()?.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_compares_rules_and_parameters_independently_of_order() {
        let a = SelfTestCheck {
            code: "patch_valid".into(),
            level: "pass".into(),
            params: BTreeMap::from([("expiry".into(), "2026-12-31".into())]),
        };
        let mut b = a.clone();
        b.params.insert("expiry".into(), "2027-01-31".into());
        assert!(checks_changed(vec![a.clone()], std::slice::from_ref(&b)));
        b.code = "another".into();
        assert!(!checks_changed(vec![a.clone(), b.clone()], &[b, a]));
    }

    #[test]
    fn tcp_fast_path_only_queries_a_known_local_endpoint() {
        assert_eq!(adb_tcp_port(false, None), Some(5037));
        assert_eq!(adb_tcp_port(false, Some("5040".as_ref())), Some(5040));
        assert_eq!(adb_tcp_port(true, Some("5040".as_ref())), None);
        assert_eq!(adb_tcp_port(false, Some("invalid".as_ref())), None);
    }

    #[test]
    fn parses_adb_devices_list() {
        let raw = "List of devices attached\nABCDEF123\tdevice product:demo_a1 model:Demo_Phone_A1 device:demo-phone-a1 transport_id:1\nDEAD999\tunauthorized\n";
        let list = parse_adb_devices(raw);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].serial, "ABCDEF123");
        assert_eq!(list[0].state, "device");
        assert_eq!(list[0].model, "Demo Phone A1");
        assert_eq!(list[1].state, "unauthorized");
    }

    #[test]
    fn extracts_key_fields_with_fallbacks() {
        let raw = "[ro.build.version.incremental]: [DEMO-R14-001]\n[ro.build.version.release]: [15]\n[ro.boot.baseband]: [DEMO-BASEBAND]\n[ro.soc.manufacturer]: [Unisoc]\n[ro.soc.model]: [UMS9230]\n";
        let fields = extract_key_fields(&parse_getprop_map(raw));
        assert_eq!(fields["build"], "DEMO-R14-001");
        assert_eq!(fields["soc_vendor"], "Unisoc");
        assert_eq!(fields["soc_model"], "UMS9230");
        assert_eq!(fields["android"], "15");
        assert_eq!(fields["baseband"], "DEMO-BASEBAND");
        assert_eq!(fields["gms"], "(not set)");
        assert_eq!(fields["buildtype"], "(not set)");
        assert_eq!(fields["tags"], "(not set)");
        assert_eq!(fields["firstapi"], "(not set)");
    }

    #[test]
    fn extracts_build_type_tags_and_first_api() {
        let raw = "[ro.build.type]: [userdebug]\n[ro.build.tags]: [test-keys]\n[ro.product.first_api_level]: [34]\n";
        let fields = extract_key_fields(&parse_getprop_map(raw));
        assert_eq!(fields["buildtype"], "userdebug");
        assert_eq!(fields["tags"], "test-keys");
        assert_eq!(fields["firstapi"], "34");
    }

    fn sample_record() -> SelfTestRecord {
        SelfTestRecord {
            id: "20261119-120000-000".into(),
            collected_at: "2026-11-19T12:00:00+08:00".into(),
            name: "DEMO_IR_V14_20261119".into(),
            serial: "ABC123".into(),
            adb_path: "/usr/bin/adb".into(),
            adb_version: "1.0.41".into(),
            note: "pre-test".into(),
            test_type: "IR".into(),
            tags: vec!["internal".into()],
            model_code: "DEMO-A1".into(),
            ota_version: "OTA1".into(),
            verdict: "pass".into(),
            baseline_id: String::new(),
            locked_baseline: false,
            evaluation_mode: String::new(),
            mada_lock_scope: String::new(),
            build_date_utc: None,
            patch_reference: "2026-11-19".into(),
            patch_valid_days: 90,
            rules_version: crate::checks::CHECK_RULES_VERSION,
            checks: vec![],
            fields: BTreeMap::from([
                ("model".into(), "Demo Phone A1".into()),
                ("build".into(), "DEMO-R14-001".into()),
                ("gms".into(), "15_r1".into()),
                ("patch".into(), "2026-11-01".into()),
                ("firstapi".into(), "36".into()),
                ("sdk".into(), "36".into()),
                ("buildtype".into(), "user".into()),
                ("tags".into(), "release-keys".into()),
                ("baseos".into(), "(not set)".into()),
                (
                    "fingerprint".into(),
                    "brand/model:16/V14/user/release-keys".into(),
                ),
            ]),
            cdd_props: BTreeMap::new(),
            drm_facts: vec!["securityLevel=L1".into()],
            drm_sections: vec![DrmSection {
                name: "services".into(),
                lines: vec!["drm.drmManager".into()],
            }],
            packages: vec!["com.a".into()],
            features: vec!["android.hardware.drm".into()],
            launcher_layout: None,
            preflight: None,
            hardware: None,
            review: ReviewLedger::default(),
            artifacts: Artifacts::default(),
        }
    }

    #[test]
    fn xlsx_skips_empty_rows_without_losing_verdict_or_custom_order() {
        use std::io::Read;
        let file =
            std::env::temp_dir().join(format!("spm-xlsx-fields-{}.xlsx", std::process::id()));
        let export = |rec: &SelfTestRecord, zh, options: XlsxOptions| {
            write_xlsx_report(&file, rec, zh, &options).unwrap();
            let bytes = std::fs::read(&file).unwrap();
            std::fs::remove_file(&file).unwrap();
            let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
            let mut strings = String::new();
            archive
                .by_name("xl/sharedStrings.xml")
                .unwrap()
                .read_to_string(&mut strings)
                .unwrap();
            let mut sheet = String::new();
            archive
                .by_name("xl/worksheets/sheet1.xml")
                .unwrap()
                .read_to_string(&mut sheet)
                .unwrap();
            (strings, sheet)
        };
        let mut rec = sample_record();
        rec.fields.insert("device".into(), "demo_a".into());
        let (columns, _) = export(&rec, true, XlsxOptions::default());
        for field in ["设备型号", "设备代号", "项目机型", "DEMO-A1", "demo_a"] {
            assert!(columns.contains(field), "{field}");
        }
        rec.tags = vec![" ".into(), "　".into()];
        rec.model_code.clear();
        rec.ota_version.clear();
        rec.note = "  \n ".into();
        rec.baseline_id = "__none__".into();
        rec.verdict = "pending".into();
        rec.test_type = "SMR".into();
        rec.fields.insert("whitespace".into(), " ".into());
        let (strings, _) = export(&rec, true, XlsxOptions::default());
        for absent in [
            "项目机型",
            "OTA 版本",
            "备注",
            "标签",
            "基线记录 ID",
            "__none__",
            "whitespace",
        ] {
            assert!(!strings.contains(absent), "{absent}");
        }
        for retained in [
            "SMR",
            "待确认",
            "2026-11-19",
            "2027-01-31",
            "2027-02-28",
            "(not set)",
            "release-keys",
        ] {
            assert!(strings.contains(retained), "{retained}");
        }
        assert!(!strings.contains("补丁有效天数"));
        let mut legacy = rec.clone();
        legacy.rules_version = 1;
        legacy.checks = vec![SelfTestCheck {
            level: "warn".into(),
            code: "patch_expiring".into(),
            params: BTreeMap::from([("expiry".into(), "2027-01-30".into())]),
        }];
        let (legacy_strings, _) = export(
            &legacy,
            false,
            XlsxOptions {
                fields: Some(vec!["@patch_valid_days".into()]),
                ..Default::default()
            },
        );
        assert!(legacy_strings.contains("2027-01-30"));
        assert!(!legacy_strings.contains("MADA lock date"));
        rec.note = "QA review".into();
        rec.tags = vec![" ".into(), " QA ".into(), "V1".into()];
        let (strings, sheet) = export(
            &rec,
            false,
            XlsxOptions {
                fields: Some(
                    ["@note", "@model_code", "missing", "@tags", "@verdict"]
                        .map(String::from)
                        .into(),
                ),
                ..Default::default()
            },
        );
        assert!(!strings.contains("Project code") && !strings.contains("missing"));
        assert!(strings.find("QA review").unwrap() < strings.find("QA, V1").unwrap());
        assert!(strings.contains("Pending"));
        assert!(sheet.contains("ref=\"A1:B4\""));
    }

    #[test]
    fn computes_diff_between_records() {
        let left = sample_record();
        let mut right = left.clone();
        right.id = "2".into();
        right.fields.insert("gms".into(), "15_r2".into());
        right.drm_facts = vec!["securityLevel=L3".into()];
        right.packages = vec!["com.b".into(), "com.c".into()];
        right.features = vec!["f1".into(), "f2".into()];

        let diff = compute_diff(&left, &right);
        assert!(!diff.field_changes.is_empty());
        assert_eq!(diff.drm_facts_added, vec!["securityLevel=L3"]);
        assert_eq!(diff.drm_facts_removed, vec!["securityLevel=L1"]);
        assert_eq!(diff.packages_added, vec!["com.b", "com.c"]);
        assert_eq!(diff.packages_removed, vec!["com.a"]);
        assert_eq!(diff.features_added, vec!["f1", "f2"]);
        assert_eq!(diff.features_removed, vec!["android.hardware.drm"]);
    }

    #[test]
    fn newly_tracked_fields_are_separated_from_field_changes_and_review() {
        let left = sample_record();
        let mut right = left.clone();
        right.id = "2".into();
        right.fields.insert("build".into(), "DEMO-R14-002".into());
        right.fields.insert("debuggable".into(), "0".into());
        right.fields.insert("adb_secure".into(), "1".into());

        let diff = compute_diff(&left, &right);
        assert_eq!(diff.field_changes.len(), 1);
        assert_eq!(diff.field_changes[0].key, "build");

        let newly_keys: Vec<&str> = diff
            .newly_tracked_fields
            .iter()
            .map(|item| item.key.as_str())
            .collect();
        assert_eq!(newly_keys, vec!["adb_secure", "debuggable"]);
        assert_eq!(diff.newly_tracked_fields[0].left, "");
        assert_eq!(diff.newly_tracked_fields[0].right, "1");

        let plan = review::build_plan(&right, Some(&left), Some(&diff));
        let diff_field_names: Vec<&str> = plan
            .items
            .iter()
            .filter(|item| item.group == "diff-field")
            .filter_map(|item| item.values.get("name").map(String::as_str))
            .collect();
        assert_eq!(diff_field_names, vec!["build"]);
    }

    #[test]
    fn localizes_markdown_reports() {
        let rec = sample_record();
        let zh = render_markdown_report(&rec, true);
        assert!(zh.starts_with("# 设备自测报告 · Demo Phone A1 · DEMO-R14-001"));
        assert!(zh.contains("- **结论状态**: 通过"));
        assert!(zh.contains("## DRM 信息"));
        assert!(zh.contains("软件包总数: **1**"));

        let en = render_markdown_report(&rec, false);
        assert!(en.starts_with("# Device self-test report · Demo Phone A1"));
        assert!(en.contains("- **Verdict**: Pass"));
        assert!(en.contains("## DRM information"));
        assert!(en.contains("Packages: **1**"));
    }

    #[test]
    fn escapes_csv_fields_and_writes_a_ledger() {
        let mut rec = sample_record();
        rec.note = "a,b \"quoted\"\nnext".into();
        let csv = render_csv_ledger(&[summary_of(&rec)]);
        assert!(csv.starts_with("id,collected_at,serial"));
        assert!(csv.contains("\"a,b \"\"quoted\"\"\nnext\""));
        assert!(csv.contains("DEMO-R14-001"));
    }

    #[test]
    fn accepts_only_safe_record_ids() {
        assert_eq!(
            sanitize_id("20261119-120000-000").as_deref(),
            Some("20261119-120000-000")
        );
        assert_eq!(sanitize_id("abc_def"), Some("abc_def".into()));
        for raw in ["", "../evil", "a/b", "a b", "a.json"] {
            assert_eq!(sanitize_id(raw), None, "accepted {raw:?}");
        }
    }

    #[test]
    fn structured_errors_carry_a_code() {
        let error = SelfTestError::with_message("adb_failed", "device offline");
        assert_eq!(error.code, "adb_failed");
        assert_eq!(error.message.as_deref(), Some("device offline"));
        assert!(
            serde_json::to_string(&SelfTestError::new("io_failed"))
                .unwrap()
                .contains("io_failed")
        );
    }

    #[test]
    fn sanitizes_windows_names_and_avoids_collisions() {
        assert_eq!(
            sanitize_name("  a<b>c:d\"e/f\\g|h?i*j  "),
            "a_b_c_d_e_f_g_h_i_j"
        );
        assert_eq!(sanitize_name("CON"), "_CON");
        assert_eq!(sanitize_name("..."), "record");

        let mut rec = sample_record();
        rec.name = "Same".into();
        let mut other = sample_record();
        other.id = "other".into();
        other.name = "Same".into();
        let index = vec![summary_of(&rec), summary_of(&other)];
        assert_eq!(unique_name(&index, "Same", "new"), "Same-2");
        assert_eq!(unique_name(&index, "Different", "new"), "Different");
    }

    #[test]
    fn default_name_is_semantic() {
        let rec = sample_record();
        assert!(default_name(&rec).starts_with("Demo Phone A1_IR_DEMO-R14-001_20261119"));
    }

    #[test]
    fn encodes_txt_exports_in_three_ways() {
        assert_eq!(encode_text("abc", "utf8"), b"abc");
        assert_eq!(&encode_text("abc", "bom")[..3], &[0xEF, 0xBB, 0xBF]);
        assert_ne!(encode_text("补丁", "gbk"), "补丁".as_bytes());
        assert!(encode_text("补丁", "gbk").len() < "补丁".len());
    }

    #[test]
    fn diff_exposes_unchanged_lists() {
        let left = sample_record();
        let mut right = left.clone();
        right.id = "right".into();
        right.packages = vec!["com.a".into(), "com.c".into()];
        right.features = vec!["android.hardware.drm".into(), "feature.new".into()];
        let diff = compute_diff(&left, &right);
        assert_eq!(diff.packages_same, vec!["com.a"]);
        assert_eq!(diff.packages_added, vec!["com.c"]);
        assert_eq!(diff.features_same, vec!["android.hardware.drm"]);
        assert_eq!(diff.features_added, vec!["feature.new"]);
        assert_eq!(diff.key_fields.len(), 5);
    }

    #[test]
    fn write_atomic_and_gc_orphan_blobs_are_crash_safe() {
        let base = std::env::temp_dir().join(format!("spm-storage-hc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);

        let target = base.join("nested").join("state.json");
        write_atomic(&target, br#"{"v":1}"#).unwrap();
        write_atomic(&target, br#"{"v":2}"#).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), br#"{"v":2}"#);
        let leftovers: Vec<_> = std::fs::read_dir(target.parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty());

        let records = base.join("records");
        let blobs = base.join("blobs");
        std::fs::create_dir_all(&records).unwrap();
        std::fs::create_dir_all(&blobs).unwrap();
        std::fs::write(
            records.join("r1.json"),
            br#"{"packages_hash":"keep-pkg","features_hash":"keep-feat"}"#,
        )
        .unwrap();
        std::fs::write(blobs.join("keep-pkg.json"), b"[]").unwrap();
        std::fs::write(blobs.join("keep-feat.json"), b"[]").unwrap();
        std::fs::write(blobs.join("orphan-old.json"), b"[]").unwrap();

        assert_eq!(gc_orphan_blobs_in(&records, &blobs), 1);
        assert!(blobs.join("keep-pkg.json").is_file());
        assert!(blobs.join("keep-feat.json").is_file());
        assert!(!blobs.join("orphan-old.json").exists());

        std::fs::write(blobs.join("orphan-safe.json"), b"[]").unwrap();
        std::fs::write(records.join("corrupt.json"), b"{bad").unwrap();
        assert_eq!(gc_orphan_blobs_in(&records, &blobs), 0);
        assert!(blobs.join("orphan-safe.json").is_file());

        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn historical_mode_adds_notice_banner_to_markdown_report() {
        let mut rec = sample_record();
        rec.evaluation_mode = "build_date".into();
        rec.build_date_utc = Some(1_718_409_600);
        let en = render_markdown_report(&rec, false);
        assert!(en.contains("Historical evaluation (as of 2024-06-15)"));
        assert!(en.contains("reference only"));

        let zh = render_markdown_report(&rec, true);
        assert!(zh.contains("2024-06-15"));
        assert!(zh.contains("历史参考评估"));
    }

    #[test]
    fn locked_and_referenced_baseline_guards_reject_mutations_and_deletes() {
        let mut base = sample_record();
        base.id = "base-1".into();
        base.locked_baseline = true;
        let err = guard_unlocked(&base).unwrap_err();
        assert_eq!(err.code, "baseline_locked");

        let mut child = sample_record();
        child.id = "child-1".into();
        child.baseline_id = "base-1".into();
        let index = vec![summary_of(&base), summary_of(&child)];

        assert_eq!(baseline_dependents("base-1", &index), vec!["child-1"]);
        assert_eq!(
            guard_deletable(&base, &index).unwrap_err().code,
            "baseline_locked"
        );

        base.locked_baseline = false;
        assert_eq!(
            guard_deletable(&base, &index).unwrap_err().code,
            "baseline_in_use"
        );

        assert!(guard_deletable(&child, &index).is_ok());
    }

    #[test]
    fn auto_baseline_is_chronological_prefers_locked_and_respects_standalone_none() {
        let mut older = sample_record();
        older.id = "rec-older".into();
        older.collected_at = "2026-11-10T10:00:00+08:00".into();
        older.locked_baseline = true;

        let mut mid = sample_record();
        mid.id = "rec-mid".into();
        mid.collected_at = "2026-11-15T10:00:00+08:00".into();
        mid.locked_baseline = false;

        let mut current = sample_record();
        current.id = "rec-current".into();
        current.collected_at = "2026-11-18T10:00:00+08:00".into();

        let mut newer = sample_record();
        newer.id = "rec-newer".into();
        newer.collected_at = "2026-11-25T10:00:00+08:00".into();
        newer.locked_baseline = true;

        let index = vec![
            summary_of(&newer),
            summary_of(&current),
            summary_of(&mid),
            summary_of(&older),
        ];

        assert_eq!(select_auto_baseline_id(&current, &index), Some("rec-older"));

        let mut index_unlocked = index.clone();
        for item in &mut index_unlocked {
            item.locked_baseline = false;
        }
        assert_eq!(
            select_auto_baseline_id(&current, &index_unlocked),
            Some("rec-mid")
        );

        assert_eq!(select_auto_baseline_id(&older, &index_unlocked), None);

        current.baseline_id = "__none__".into();
        assert!(baseline_for(&current, &index).is_none());

        current.baseline_id.clear();
        assert_eq!(select_auto_baseline_id(&current, &index), Some("rec-older"));

        current.baseline_id = "missing-record-id".into();
        recompute_checks(&mut current, &index);
        assert_eq!(current.baseline_id, "missing-record-id");
        assert!(baseline_for(&current, &index).is_none());
    }

    #[test]
    fn baseline_rejects_conflicting_hardware_and_project_codes() {
        let mut rec = sample_record();
        rec.fields.insert("model".into(), "Demo Phone".into());
        rec.fields.insert("device".into(), "demo_a".into());
        rec.fields.insert("soc_model".into(), "chip-a".into());
        let mut old = summary_of(&rec);
        old.id = "previous".into();
        old.collected_at = "2000-01-01".into();
        old.model = "demo_phone".into();
        let matches = |item| select_auto_baseline_id(&rec, &[item]).is_some();
        assert!(matches(old.clone()));
        assert!(!matches(SelfTestSummary {
            device: "demo_b".into(),
            ..old.clone()
        }));
        assert!(!matches(SelfTestSummary {
            soc_model: "chip-b".into(),
            ..old.clone()
        }));
        assert!(!matches(SelfTestSummary {
            model: "Demo Plus".into(),
            ..old.clone()
        }));
        assert!(!matches(SelfTestSummary {
            model_code: "OTHER".into(),
            ..old.clone()
        }));
        old.model_code.clear();
        assert!(matches(old));
    }

    #[test]
    fn auto_baseline_prioritizes_base_os_fingerprint_and_never_falls_back_to_other_models() {
        let mut base_v06_debug = sample_record();
        base_v06_debug.id = "rec-v06-debug".into();
        base_v06_debug.model_code = "DEMO-A1".into();
        base_v06_debug.collected_at = "2026-11-25T10:00:00Z".into();
        base_v06_debug.fields.insert(
            "fingerprint".into(),
            "DemoX/Q01/Q01:16/V06:user/release-keys".into(),
        );
        base_v06_debug
            .fields
            .insert("buildtype".into(), "userdebug".into());

        let mut base_v06_user = sample_record();
        base_v06_user.id = "rec-v06-user".into();
        base_v06_user.model_code = "DEMO-A1".into();
        base_v06_user.collected_at = "2026-11-24T10:00:00Z".into();
        base_v06_user.fields.insert(
            "fingerprint".into(),
            "DemoX/Q01/Q01:16/V06:user/release-keys".into(),
        );
        base_v06_user
            .fields
            .insert("buildtype".into(), "user".into());

        let mut newer_locked = sample_record();
        newer_locked.id = "rec-v07-locked".into();
        newer_locked.model_code = "DEMO-A1".into();
        newer_locked.collected_at = "2026-12-01T10:00:00Z".into();
        newer_locked.locked_baseline = true;
        newer_locked.fields.insert(
            "fingerprint".into(),
            "DemoX/Q01/Q01:16/V07:user/release-keys".into(),
        );

        let mut other_model = sample_record();
        other_model.id = "rec-other-model".into();
        other_model.model_code = "DEMO-B2".into();
        other_model.collected_at = "2026-12-02T10:00:00Z".into();
        other_model.locked_baseline = true;
        other_model
            .fields
            .insert("model".into(), "Other Phone".into());
        other_model.fields.insert(
            "fingerprint".into(),
            "DemoX/Q01/Q01:16/V06:user/release-keys".into(),
        );

        let mut current = sample_record();
        current.id = "rec-v08-smr".into();
        current.model_code = "DEMO-A1".into();
        current.collected_at = "2026-12-16T10:00:00Z".into();
        current.fields.insert(
            "base_os".into(),
            "DemoX/Q01/Q01:16/V06:user/release-keys".into(),
        );

        let index = vec![
            summary_of(&other_model),
            summary_of(&newer_locked),
            summary_of(&base_v06_debug),
            summary_of(&base_v06_user),
            summary_of(&current),
        ];

        assert_eq!(
            select_auto_baseline_id(&current, &index),
            Some("rec-v06-user")
        );

        let mut isolated = sample_record();
        isolated.id = "rec-isolated".into();
        isolated.model_code = "BRAND_NEW_MODEL".into();
        isolated.fields.insert("model".into(), "Brand New".into());
        assert_eq!(select_auto_baseline_id(&isolated, &index), None);
    }

    #[test]
    fn markdown_report_includes_launcher_overlay_defaults_when_present() {
        let mut rec = sample_record();
        rec.launcher_layout = Some(LauncherLayout {
            collected_at: "2026-12-03T12:00:00Z".into(),
            default_launcher: "com.android.launcher3/.Launcher".into(),
            launcher_package: "com.android.launcher3".into(),
            display_size: "720x1600".into(),
            display_density: "320".into(),
            grid_columns: 4,
            grid_rows: 5,
            hotseat_count: 4,
            source: "dumpsys".into(),
            items: Vec::new(),
            notes: Vec::new(),
            overlay_resources: BTreeMap::from([
                ("string/default_home_screen_style".into(), "dual".into()),
                ("integer/grid_folder_page_columns".into(), "3".into()),
            ]),
        });
        let en = render_markdown_report(&rec, false);
        assert!(en.contains("## Launcher overlay defaults"));
        assert!(en.contains("| `string/default_home_screen_style` | `dual` |"));
        assert!(en.contains("| `integer/grid_folder_page_columns` | `3` |"));

        let zh = render_markdown_report(&rec, true);
        assert!(zh.contains("## 桌面覆盖层默认配置"));
        assert!(zh.contains("| `string/default_home_screen_style` | `dual` |"));
    }

    #[test]
    fn compute_diff_reports_launcher_overlay_diffs_sorted() {
        let make_layout = |overlay_resources: BTreeMap<String, String>| LauncherLayout {
            collected_at: "2026-12-03T12:00:00Z".into(),
            default_launcher: "com.android.launcher3/.Launcher".into(),
            launcher_package: "com.android.launcher3".into(),
            display_size: "720x1600".into(),
            display_density: "320".into(),
            grid_columns: 4,
            grid_rows: 5,
            hotseat_count: 4,
            source: "dumpsys".into(),
            items: Vec::new(),
            notes: Vec::new(),
            overlay_resources,
        };
        let mut left = sample_record();
        left.launcher_layout = Some(make_layout(BTreeMap::from([
            ("bool/allow_rotation".into(), "false".into()),
            ("string/default_home_screen_style".into(), "single".into()),
            ("integer/grid_folder_page_columns".into(), "3".into()),
        ])));
        let mut right = sample_record();
        right.id = "right".into();
        right.launcher_layout = Some(make_layout(BTreeMap::from([
            ("bool/allow_rotation".into(), "false".into()),
            ("string/default_home_screen_style".into(), "dual".into()),
            (
                "string/default_pull_down_value".into(),
                "notification".into(),
            ),
        ])));

        let diff = compute_diff(&left, &right);
        assert_eq!(diff.launcher_overlay_diffs.len(), 1);
        assert_eq!(
            diff.launcher_overlay_diffs[0].key,
            "string/default_home_screen_style"
        );
        assert_eq!(diff.launcher_overlay_diffs[0].left, "single");
        assert_eq!(diff.launcher_overlay_diffs[0].right, "dual");

        assert_eq!(diff.newly_tracked_overlays.len(), 2);
        assert_eq!(
            diff.newly_tracked_overlays[0].key,
            "integer/grid_folder_page_columns"
        );
        assert_eq!(diff.newly_tracked_overlays[0].left, "3");
        assert_eq!(diff.newly_tracked_overlays[0].right, "");
        assert_eq!(
            diff.newly_tracked_overlays[1].key,
            "string/default_pull_down_value"
        );
        assert_eq!(diff.newly_tracked_overlays[1].left, "");
        assert_eq!(diff.newly_tracked_overlays[1].right, "notification");
    }

    #[test]
    fn compute_diff_puts_missing_legacy_overlays_into_newly_tracked_overlays() {
        let older = sample_record();
        let mut newer = sample_record();
        newer.id = "newer".into();
        newer.launcher_layout = Some(LauncherLayout {
            collected_at: "2026-12-03T12:00:00Z".into(),
            default_launcher: "com.android.launcher3/.Launcher".into(),
            launcher_package: "com.android.launcher3".into(),
            display_size: "720x1600".into(),
            display_density: "320".into(),
            grid_columns: 4,
            grid_rows: 5,
            hotseat_count: 4,
            source: "dumpsys".into(),
            items: Vec::new(),
            notes: Vec::new(),
            overlay_resources: BTreeMap::from([
                ("bool/allow_rotation".into(), "false".into()),
                ("string/default_home_screen_style".into(), "dual".into()),
            ]),
        });

        let diff = compute_diff(&older, &newer);
        assert!(diff.launcher_overlay_diffs.is_empty());
        assert_eq!(diff.newly_tracked_overlays.len(), 2);
        assert_eq!(diff.newly_tracked_overlays[0].key, "bool/allow_rotation");
        assert_eq!(diff.newly_tracked_overlays[0].left, "");
        assert_eq!(diff.newly_tracked_overlays[0].right, "false");
        assert_eq!(
            diff.newly_tracked_overlays[1].key,
            "string/default_home_screen_style"
        );
        assert_eq!(diff.newly_tracked_overlays[1].left, "");
        assert_eq!(diff.newly_tracked_overlays[1].right, "dual");
    }
}
