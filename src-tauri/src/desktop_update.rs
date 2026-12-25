#[cfg(windows)]
use std::process::Command;
use std::{
    collections::HashSet,
    fs,
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    sync::{LazyLock, Once},
    time::{Duration, Instant},
};
#[cfg(any(windows, test))]
use std::{fs::File, io::Write};

use futures_util::{StreamExt, stream};
use regex::Regex;
use reqwest::{Client, ClientBuilder, Response, StatusCode, redirect::Policy};
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, Resource, ResourceId, Url, Webview};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tokio::{net::lookup_host, sync::Mutex, time::timeout};

const DIRECTORY: &str = "https://github.akams.cn";
const RELEASES: &str = "/Tinnci/spm-selftest-oss/releases";
const STABLE_MANIFEST: &str =
    "https://github.com/Tinnci/spm-selftest-oss/releases/latest/download/latest.json";
const DEV_MANIFEST: &str =
    "https://github.com/Tinnci/spm-selftest-oss/releases/download/dev-latest/latest.json";
const RULES_URL: &str = "https://github.com/Tinnci/spm-selftest-oss/releases/download/rules-latest/gms-common-checks.json";
const RULES_SHA256_URL: &str = "https://github.com/Tinnci/spm-selftest-oss/releases/download/rules-latest/gms-common-checks.json.sha256";
const CHECK_TIMEOUT: Duration = Duration::from_secs(4);
const READ_TIMEOUT: Duration = Duration::from_secs(12);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_SCRIPT_BYTES: usize = 2_000_000;
const MAX_MANIFEST_BYTES: usize = 128 * 1024;
const MAX_PACKAGE_BYTES: usize = 256 * 1024 * 1024;
const MAX_NODES: usize = 10;
const PROBE_CONCURRENCY: usize = 5;
const DOWNLOAD_ATTEMPTS: usize = 4;
const PROGRESS_STEP_BYTES: u64 = 128 * 1024;
const PROGRESS_EVENT: &str = "desktop-update-progress";
const DEFAULT_MIRRORS: [&str; 2] = ["ghproxy.net", "gh-proxy.com"];

static CHUNK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"/_next/static/chunks/[a-zA-Z0-9_.~-]+\.js").unwrap());
static NODE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"label:\s*"(?:contribute|search)",\s*value:\s*"([a-zA-Z0-9.-]+)""#).unwrap()
});

struct PendingUpdate {
    update: Update,
    mirror: Option<Mirror>,
    #[cfg_attr(not(windows), allow(dead_code))]
    portable: bool,
    #[cfg_attr(not(windows), allow(dead_code))]
    portable_replace: bool,
    install_lock: Mutex<()>,
}

impl Resource for PendingUpdate {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    Stable,
    Dev,
}

impl UpdateChannel {
    fn manifest_url(self) -> &'static str {
        match self {
            Self::Stable => STABLE_MANIFEST,
            Self::Dev => DEV_MANIFEST,
        }
    }

    fn default_for_version(version: &str) -> Self {
        if version.contains("-dev.") {
            Self::Dev
        } else {
            Self::Stable
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateCheckState {
    UpToDate,
    UpdateAvailable,
    AheadOfChannel,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    id: ResourceId,
    version: String,
    channel: UpdateChannel,
    notes: Option<String>,
    portable: bool,
    portable_replace: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    state: UpdateCheckState,
    channel: UpdateChannel,
    current_version: String,
    latest_version: Option<String>,
    latest_pub_date: Option<String>,
    notes: Option<String>,
    release_url: Option<String>,
    promoted_equivalent: bool,
    update: Option<AvailableUpdate>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallOutcome {
    mode: String,
    installer_path: Option<String>,
    launched: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProgressEvent {
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bytes_per_sec: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eta_seconds: Option<u64>,
}

struct DownloadRateTracker {
    started: Instant,
    last_sample_at: Instant,
    last_sample_bytes: u64,
    smoothed_bps: Option<f64>,
}

impl DownloadRateTracker {
    fn new() -> Self {
        let now = Instant::now();
        Self {
            started: now,
            last_sample_at: now,
            last_sample_bytes: 0,
            smoothed_bps: None,
        }
    }

    fn sample_at(
        &mut self,
        now: Instant,
        downloaded: u64,
        total: Option<u64>,
    ) -> (Option<u64>, Option<u64>) {
        let total_elapsed = now.duration_since(self.started).as_secs_f64();
        if total_elapsed < 0.1 || downloaded == 0 {
            return (None, None);
        }
        let delta_secs = now.duration_since(self.last_sample_at).as_secs_f64();
        let delta_bytes = downloaded.saturating_sub(self.last_sample_bytes);
        let rate = if delta_secs >= 0.25 && delta_bytes > 0 {
            let instant_bps = delta_bytes as f64 / delta_secs;
            let next = match self.smoothed_bps {
                Some(prev) => prev * 0.7 + instant_bps * 0.3,
                None => downloaded as f64 / total_elapsed,
            };
            self.last_sample_at = now;
            self.last_sample_bytes = downloaded;
            self.smoothed_bps = Some(next);
            next
        } else {
            self.smoothed_bps
                .unwrap_or_else(|| downloaded as f64 / total_elapsed)
        };
        let bps = rate.round() as u64;
        if bps == 0 {
            return (None, None);
        }
        let eta = total.and_then(|t| {
            if t == 0 {
                None
            } else if t > downloaded {
                Some(((t - downloaded) as f64 / bps as f64).ceil() as u64)
            } else {
                Some(0)
            }
        });
        (Some(bps), eta)
    }

    fn sample(&mut self, downloaded: u64, total: Option<u64>) -> (Option<u64>, Option<u64>) {
        self.sample_at(Instant::now(), downloaded, total)
    }
}

#[derive(Clone)]
struct Mirror {
    host: String,
    addresses: Vec<SocketAddr>,
}

impl Mirror {
    fn url(&self, github_url: &str) -> Result<Url, String> {
        Url::parse(&format!("https://{}/{github_url}", self.host))
            .map_err(|error| error.to_string())
    }

    fn configure(&self, builder: ClientBuilder) -> ClientBuilder {
        let host = self.host.clone();
        http_client(builder)
            .resolve_to_addrs(&self.host, &self.addresses)
            .redirect(Policy::custom(move |attempt| {
                if attempt.previous().len() >= 5 {
                    return attempt.error("too many redirects");
                }
                if attempt.url().scheme() == "https"
                    && matches!(attempt.url().port(), None | Some(443))
                    && attempt.url().username().is_empty()
                    && attempt.url().password().is_none()
                    && attempt.url().host_str().is_some_and(|target| {
                        target == host
                            || matches!(
                                target,
                                "github.com"
                                    | "release-assets.githubusercontent.com"
                                    | "objects.githubusercontent.com"
                            )
                    })
                {
                    attempt.follow()
                } else {
                    attempt.error("unexpected update redirect")
                }
            }))
    }
}

#[allow(deprecated)]
pub fn ensure_tls_provider() {
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

fn http_client(builder: ClientBuilder) -> ClientBuilder {
    ensure_tls_provider();
    builder
        .https_only(true)
        .connect_timeout(CHECK_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
}

fn unique_matches<'a>(matches: impl Iterator<Item = &'a str>, limit: usize) -> Vec<String> {
    let mut seen = HashSet::new();
    matches
        .filter(|value| seen.insert(*value))
        .take(limit)
        .map(str::to_owned)
        .collect()
}

fn chunk_paths(html: &str) -> Vec<String> {
    unique_matches(CHUNK.find_iter(html).map(|value| value.as_str()), 16)
}

fn mirror_names(source: &str) -> Vec<String> {
    unique_matches(
        NODE.captures_iter(source)
            .map(|entry| entry.get(1).unwrap().as_str())
            .filter(|host| {
                host.contains('.')
                    && host.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
                    && !host.ends_with('.')
                    && !host.ends_with(".localhost")
                    && !host.ends_with(".local")
            }),
        100,
    )
}

fn emit_progress(
    webview: &Webview,
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
    bytes_per_sec: Option<u64>,
    eta_seconds: Option<u64>,
) {
    let _ = webview.emit(
        PROGRESS_EVENT,
        UpdateProgressEvent {
            stage,
            downloaded,
            total,
            bytes_per_sec,
            eta_seconds,
        },
    );
}

async fn bounded_body_with_progress(
    mut response: Response,
    limit: usize,
    mut on_progress: impl FnMut(u64, Option<u64>),
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err("update response is too large".to_owned());
    }
    let total = response
        .content_length()
        .filter(|length| *length <= limit as u64);
    let mut bytes = Vec::new();
    let mut last_reported: u64 = 0;
    let mut last_emitted_at = Instant::now();
    on_progress(0, total);
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        if chunk.len() > limit - bytes.len() {
            return Err("update response is too large".to_owned());
        }
        bytes.extend_from_slice(&chunk);
        let downloaded = bytes.len() as u64;
        if downloaded.saturating_sub(last_reported) >= PROGRESS_STEP_BYTES
            || last_emitted_at.elapsed() >= Duration::from_millis(250)
        {
            last_reported = downloaded;
            last_emitted_at = Instant::now();
            on_progress(downloaded, total);
        }
    }
    let downloaded = bytes.len() as u64;
    if downloaded != last_reported {
        on_progress(downloaded, total);
    }
    Ok(bytes)
}

async fn bounded_body(response: Response, limit: usize) -> Result<Vec<u8>, String> {
    bounded_body_with_progress(response, limit, |_, _| {}).await
}

async fn directory_file(client: &Client, url: String) -> Option<String> {
    let response = client.get(url).send().await.ok()?.error_for_status().ok()?;
    let bytes = bounded_body(response, MAX_SCRIPT_BYTES).await.ok()?;
    String::from_utf8(bytes).ok()
}

async fn discover_mirrors() -> Option<Vec<String>> {
    let client = http_client(Client::builder())
        .timeout(CHECK_TIMEOUT)
        .redirect(Policy::none())
        .build()
        .ok()?;
    let html = directory_file(&client, format!("{DIRECTORY}/")).await?;
    let mut chunks = stream::iter(chunk_paths(&html))
        .map(|path| directory_file(&client, format!("{DIRECTORY}{path}")))
        .buffer_unordered(PROBE_CONCURRENCY);
    while let Some(chunk) = chunks.next().await {
        if let Some(chunk) = chunk {
            let names = mirror_names(&chunk);
            if !names.is_empty() {
                return Some(names);
            }
        }
    }
    None
}

async fn mirror_candidates(preferred: Option<&Mirror>) -> Vec<String> {
    let names = timeout(Duration::from_secs(7), discover_mirrors())
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    unique_matches(
        preferred
            .map(|mirror| mirror.host.as_str())
            .into_iter()
            .chain(DEFAULT_MIRRORS)
            .chain(names.iter().map(String::as_str)),
        MAX_NODES,
    )
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            a > 0
                && a < 224
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 192 && b == 0 && c == 0)
                && !(a == 198 && (18..=19).contains(&b))
                && !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
        }
        IpAddr::V6(ip) => {
            let [first, second, ..] = ip.segments();
            first & 0xe000 == 0x2000 && (first, second) != (0x2001, 0x0db8)
        }
    }
}

async fn resolve_mirror(host: String) -> Option<Mirror> {
    let addresses: Vec<_> = timeout(CHECK_TIMEOUT, lookup_host((host.as_str(), 443)))
        .await
        .ok()?
        .ok()?
        .filter(|address| public_ip(address.ip()))
        .collect();
    (!addresses.is_empty()).then_some(Mirror { host, addresses })
}

fn trusted_asset(url: &Url, version: &str) -> bool {
    let path_prefix = format!("{RELEASES}/download/v{version}/");
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path().strip_prefix(&path_prefix).is_some_and(|name| {
            !name.is_empty()
                && !name.contains('/')
                && !name.eq_ignore_ascii_case("latest.json")
                && !name.eq_ignore_ascii_case("dev.json")
        })
}

fn validate_update(update: Option<Update>) -> Result<Option<Update>, String> {
    if update.as_ref().is_some_and(|update| {
        update.signature.is_empty() || !trusted_asset(&update.download_url, &update.version)
    }) {
        return Err("unexpected update asset".to_owned());
    }
    Ok(update)
}

#[cfg(any(windows, test))]
fn validate_version_segment(version: &str) -> Result<&str, String> {
    let clean = version.trim();
    if clean.is_empty()
        || clean.contains("..")
        || clean.contains('/')
        || clean.contains('\\')
        || !clean
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
    {
        return Err("invalid update version".to_owned());
    }
    Ok(clean)
}

fn is_portable_from_exe(exe_path: &Path) -> bool {
    if cfg!(windows) {
        exe_path
            .parent()
            .is_some_and(|dir| !dir.join("uninstall.exe").is_file())
    } else {
        false
    }
}

#[cfg(any(windows, test))]
fn staged_file_path(root: &Path, version: &str, file_name: &str) -> Result<PathBuf, String> {
    let clean = validate_version_segment(version)?;
    Ok(root.join(format!("v{clean}")).join(file_name))
}

#[cfg(any(windows, test))]
fn stage_named_file(
    root: &Path,
    version: &str,
    file_name: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    let dest = staged_file_path(root, version, file_name)?;
    let parent = dest
        .parent()
        .ok_or_else(|| "missing installer directory".to_owned())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let tmp = parent.join(format!(".{file_name}.tmp-{}", std::process::id()));
    {
        let mut file = File::create(&tmp).map_err(|error| error.to_string())?;
        if let Err(error) = file.write_all(bytes) {
            let _ = fs::remove_file(&tmp);
            return Err(error.to_string());
        }
        if let Err(error) = file.sync_all() {
            let _ = fs::remove_file(&tmp);
            return Err(error.to_string());
        }
    }
    #[cfg(windows)]
    if dest.exists() {
        let _ = fs::remove_file(&dest);
    }
    fs::rename(&tmp, &dest).map_err(|error| {
        let _ = fs::remove_file(&tmp);
        error.to_string()
    })?;
    Ok(dest)
}

#[cfg(any(windows, test))]
fn stage_installer_bytes(root: &Path, version: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    stage_named_file(root, version, "setup.exe", bytes)
}

fn old_exe_path(exe_path: &Path) -> Result<PathBuf, String> {
    let parent = exe_path
        .parent()
        .ok_or_else(|| "missing executable directory".to_owned())?;
    let name = exe_path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "invalid executable name".to_owned())?;
    Ok(parent.join(format!(".{name}.old")))
}

fn cleanup_old_exe_at(exe_path: &Path) {
    let Ok(old_path) = old_exe_path(exe_path) else {
        return;
    };
    if !old_path.exists() {
        return;
    }
    for attempt in 0..5 {
        if fs::remove_file(&old_path).is_ok() {
            return;
        }
        if attempt < 4 {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

pub fn cleanup_stale_portable_binary() {
    let Ok(exe_path) = std::env::current_exe() else {
        return;
    };
    if !is_portable_from_exe(&exe_path) {
        return;
    }
    std::thread::spawn(move || {
        cleanup_old_exe_at(&exe_path);
    });
}

#[cfg(any(windows, test))]
fn rename_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut last_err = None;
    for attempt in 0..3 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(error) => {
                last_err = Some(error);
                if attempt < 2 {
                    std::thread::sleep(Duration::from_millis(150));
                }
            }
        }
    }
    Err(last_err.expect("retry loop ran at least once"))
}

#[cfg(any(windows, test))]
fn replace_portable_exe(exe_path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = exe_path
        .parent()
        .ok_or_else(|| "missing executable directory".to_owned())?;
    let name = exe_path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "invalid executable name".to_owned())?;
    let new_path = parent.join(format!(".{name}.new-{}", std::process::id()));
    let old_path = old_exe_path(exe_path)?;
    {
        let mut file = File::create(&new_path).map_err(|error| error.to_string())?;
        if let Err(error) = file.write_all(bytes) {
            let _ = fs::remove_file(&new_path);
            return Err(error.to_string());
        }
        if let Err(error) = file.sync_all() {
            let _ = fs::remove_file(&new_path);
            return Err(error.to_string());
        }
    }
    if old_path.exists() {
        let _ = fs::remove_file(&old_path);
    }
    if let Err(error) = rename_with_retry(exe_path, &old_path) {
        let _ = fs::remove_file(&new_path);
        return Err(error.to_string());
    }
    if let Err(error) = rename_with_retry(&new_path, exe_path) {
        let _ = fs::rename(&old_path, exe_path);
        let _ = fs::remove_file(&new_path);
        return Err(error.to_string());
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateHandoffMarker {
    from_version: String,
    target_version: String,
    mode: String,
    installer_path: String,
    launched_at: String,
    pid: u32,
}

#[derive(Debug, PartialEq, Eq)]
enum HandoffOutcome {
    None,
    Completed,
    Incomplete,
    Invalid,
}

#[cfg(any(windows, test))]
fn handoff_marker_path(root: &Path) -> PathBuf {
    root.join("pending-update.json")
}

#[cfg(any(windows, test))]
fn write_handoff_marker(root: &Path, marker: &UpdateHandoffMarker) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|error| error.to_string())?;
    let dest = handoff_marker_path(root);
    let tmp = root.join(format!(".pending-update.json.tmp-{}", std::process::id()));
    let bytes = serde_json::to_vec_pretty(marker).map_err(|error| error.to_string())?;
    {
        let mut file = File::create(&tmp).map_err(|error| error.to_string())?;
        if let Err(error) = file.write_all(&bytes) {
            let _ = fs::remove_file(&tmp);
            return Err(error.to_string());
        }
        if let Err(error) = file.sync_all() {
            let _ = fs::remove_file(&tmp);
            return Err(error.to_string());
        }
    }
    #[cfg(windows)]
    if dest.exists() {
        let _ = fs::remove_file(&dest);
    }
    fs::rename(&tmp, &dest).map_err(|error| {
        let _ = fs::remove_file(&tmp);
        error.to_string()
    })
}

fn reconcile_handoff_marker_with_logger(
    root: &Path,
    current_version: &str,
    mut log: impl FnMut(&str, &str, &str),
) -> HandoffOutcome {
    let marker_path = root.join("pending-update.json");
    if !marker_path.is_file() {
        return HandoffOutcome::None;
    }
    let Ok(bytes) = fs::read(&marker_path) else {
        let _ = fs::remove_file(&marker_path);
        return HandoffOutcome::Invalid;
    };
    let Ok(marker) = serde_json::from_slice::<UpdateHandoffMarker>(&bytes) else {
        log("WARN", "update", "handoff_marker_invalid");
        let _ = fs::remove_file(&marker_path);
        return HandoffOutcome::Invalid;
    };
    let completed = match (
        Version::parse(current_version.trim()),
        Version::parse(marker.target_version.trim()),
    ) {
        (Ok(cur), Ok(target)) => cur >= target,
        _ => current_version.trim() == marker.target_version.trim(),
    };
    let _ = fs::remove_file(&marker_path);
    if completed {
        log(
            "INFO",
            "update",
            &format!(
                "completed from={} to={} target={} mode={} launched_at={}",
                marker.from_version,
                current_version,
                marker.target_version,
                marker.mode,
                marker.launched_at
            ),
        );
        cleanup_old_staged_updates(root, current_version);
        HandoffOutcome::Completed
    } else {
        let staged_exists = Path::new(&marker.installer_path).is_file();
        log(
            "WARN",
            "update",
            &format!(
                "handoff_incomplete from={} target={} current={} mode={} pid={} installer_path={} launched_at={} staged_exists={}",
                marker.from_version,
                marker.target_version,
                current_version,
                marker.mode,
                marker.pid,
                marker.installer_path,
                marker.launched_at,
                staged_exists
            ),
        );
        HandoffOutcome::Incomplete
    }
}

pub fn verify_pending_update_handoff() {
    if let Ok(root) = updates_root_dir() {
        let _ = reconcile_handoff_marker_with_logger(
            &root,
            env!("CARGO_PKG_VERSION"),
            spm_selftest::app_log::log_event,
        );
    }
}

fn cleanup_old_staged_updates(root: &Path, current_version: &str) {
    let Ok(current) = Version::parse(current_version.trim()) else {
        return;
    };
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let current_tmp = format!(".pending-update.json.tmp-{}", std::process::id());
    let stale_tmp_cutoff = Duration::from_secs(3600);
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if path.is_file() && name.starts_with(".pending-update.json.tmp-") && name != current_tmp {
            let stale = entry
                .metadata()
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|modified| modified.elapsed().ok())
                .is_some_and(|age| age > stale_tmp_cutoff);
            if stale {
                let _ = fs::remove_file(path);
            }
            continue;
        }
        if !path.is_dir() {
            continue;
        }
        let Some(ver) = name.strip_prefix('v') else {
            continue;
        };
        if let Ok(parsed) = Version::parse(ver)
            && parsed <= current
        {
            let _ = fs::remove_dir_all(path);
        }
    }
}

fn updates_root_dir() -> Result<PathBuf, String> {
    spm_selftest::self_test::data_dir()
        .map(|dir| dir.join("updates"))
        .map_err(|error| error.message.unwrap_or(error.code))
}

fn trusted_release_url(raw: Option<&str>) -> Option<String> {
    let url = Url::parse(raw?.trim()).ok()?;
    let valid = url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && (url.path() == RELEASES || url.path().starts_with(&format!("{RELEASES}/")));
    valid.then(|| url.to_string())
}

fn is_promoted_equivalent(
    current_version: &str,
    current_git_sha: Option<&str>,
    remote_version: &str,
    promoted_from: Option<&str>,
    promoted_from_sha: Option<&str>,
) -> bool {
    let current_is_dev = current_version.contains("-dev.");
    let remote_is_dev = remote_version.contains("-dev.");
    if !current_is_dev || remote_is_dev {
        return false;
    }
    let version_match = promoted_from.is_some_and(|from| from.trim() == current_version.trim());
    let sha_match = current_git_sha
        .map(str::trim)
        .filter(|sha| !sha.is_empty())
        .is_some_and(|sha| {
            promoted_from_sha
                .map(str::trim)
                .is_some_and(|from_sha| from_sha.eq_ignore_ascii_case(sha))
        });
    version_match || sha_match
}

fn classify_check_state(
    has_update: bool,
    current_version: &str,
    latest_version: Option<&str>,
) -> UpdateCheckState {
    if has_update {
        return UpdateCheckState::UpdateAvailable;
    }
    if let (Ok(current), Some(Ok(remote))) = (
        Version::parse(current_version.trim()),
        latest_version.map(|v| Version::parse(v.trim())),
    ) && remote < current
    {
        return UpdateCheckState::AheadOfChannel;
    }
    UpdateCheckState::UpToDate
}

async fn fetch_direct_manifest(
    channel: UpdateChannel,
) -> Result<Option<serde_json::Value>, String> {
    let client = http_client(Client::builder())
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(channel.manifest_url())
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if response.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let response = response
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let bytes = bounded_body(response, MAX_MANIFEST_BYTES).await?;
    let manifest: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    Ok(Some(manifest))
}

async fn probe_mirror(
    channel: UpdateChannel,
    host: String,
) -> Option<(Mirror, Option<serde_json::Value>)> {
    let mirror = resolve_mirror(host).await?;
    let client = mirror
        .configure(Client::builder())
        .timeout(CHECK_TIMEOUT)
        .build()
        .ok()?;
    let response = client
        .get(mirror.url(channel.manifest_url()).ok()?)
        .send()
        .await
        .ok()?;
    if response.status() == StatusCode::NOT_FOUND && channel == UpdateChannel::Dev {
        return Some((mirror, None));
    }
    let response = response.error_for_status().ok()?;
    let bytes = bounded_body(response, MAX_MANIFEST_BYTES).await.ok()?;
    let manifest = serde_json::from_slice(&bytes).ok()?;
    Some((mirror, Some(manifest)))
}

fn normalize_notes(body: Option<&str>) -> Option<String> {
    body.map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn empty_check_result(channel: UpdateChannel) -> UpdateCheckResult {
    UpdateCheckResult {
        state: UpdateCheckState::UpToDate,
        channel,
        current_version: env!("CARGO_PKG_VERSION").to_owned(),
        latest_version: None,
        latest_pub_date: None,
        notes: None,
        release_url: None,
        promoted_equivalent: false,
        update: None,
    }
}

fn store_update(
    webview: &Webview,
    update: Update,
    channel: UpdateChannel,
    mirror: Option<Mirror>,
    portable: bool,
    portable_replace: bool,
) -> AvailableUpdate {
    let version = update.version.clone();
    let notes = normalize_notes(update.body.as_deref());
    let id = webview.resources_table().add(PendingUpdate {
        update,
        mirror,
        portable,
        portable_replace,
        install_lock: Mutex::new(()),
    });
    AvailableUpdate {
        id,
        version,
        channel,
        notes,
        portable,
        portable_replace,
    }
}

fn evaluate_manifest(
    webview: &Webview,
    updater: &Updater,
    manifest: serde_json::Value,
    channel: UpdateChannel,
    mirror: Option<Mirror>,
    portable: bool,
    portable_replace: bool,
) -> Result<UpdateCheckResult, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_owned();
    let latest_version = manifest
        .get("version")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    let latest_pub_date = manifest
        .get("pub_date")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    let notes = normalize_notes(manifest.get("notes").and_then(|v| v.as_str()));
    let release_url = trusted_release_url(manifest.get("release_url").and_then(|v| v.as_str()));
    let promoted_from = manifest.get("promoted_from").and_then(|v| v.as_str());
    let promoted_from_sha = manifest.get("promoted_from_sha").and_then(|v| v.as_str());
    let promoted_equivalent = latest_version.as_deref().is_some_and(|remote_ver| {
        is_promoted_equivalent(
            &current_version,
            option_env!("SELFTEST_GIT_SHA"),
            remote_ver,
            promoted_from,
            promoted_from_sha,
        )
    });

    let restored = updater
        .restore_update(manifest)
        .map_err(|error| error.to_string())?;
    let validated = validate_update(restored)?;
    let update = validated.map(|u| {
        let mut available = store_update(webview, u, channel, mirror, portable, portable_replace);
        if available.notes.is_none() {
            available.notes = notes.clone();
        }
        available
    });
    let state = classify_check_state(
        update.is_some(),
        &current_version,
        latest_version.as_deref(),
    );

    Ok(UpdateCheckResult {
        state,
        channel,
        current_version,
        latest_version,
        latest_pub_date,
        notes,
        release_url,
        promoted_equivalent,
        update,
    })
}

async fn check_with_updater(
    webview: &Webview,
    updater: &Updater,
    channel: UpdateChannel,
    portable: bool,
    portable_replace: bool,
) -> Result<UpdateCheckResult, String> {
    let direct_err = match fetch_direct_manifest(channel).await {
        Ok(Some(manifest)) => {
            return evaluate_manifest(
                webview,
                updater,
                manifest,
                channel,
                None,
                portable,
                portable_replace,
            );
        }
        Ok(None) if channel == UpdateChannel::Dev => return Ok(empty_check_result(channel)),
        Ok(None) => "direct_not_found".to_owned(),
        Err(err) => err,
    };

    let candidates = mirror_candidates(None).await;
    let mirror_count = candidates.len();
    let mut probes = stream::iter(candidates)
        .map(|host| probe_mirror(channel, host))
        .buffer_unordered(PROBE_CONCURRENCY);
    let mut reachable = false;
    while let Some(result) = probes.next().await {
        if let Some((mirror, manifest)) = result {
            if let Some(manifest) = manifest {
                return evaluate_manifest(
                    webview,
                    updater,
                    manifest,
                    channel,
                    Some(mirror),
                    portable,
                    portable_replace,
                );
            }
            reachable = true;
        }
    }
    if reachable && channel == UpdateChannel::Dev {
        Ok(empty_check_result(channel))
    } else {
        spm_selftest::app_log::log_event(
            "WARN",
            "updater",
            &format!(
                "update_feed_unreachable channel={channel:?} direct={direct_err} mirrors_tried={mirror_count}"
            ),
        );
        Err("the update feed is unreachable".to_owned())
    }
}

#[cfg(windows)]
fn portable_target_name() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "windows-aarch64-portable"
    } else {
        "windows-x86_64-portable"
    }
}

fn smoke_test_enabled() -> bool {
    std::env::var("SPM_SELFTEST_SMOKE_TEST").is_ok_and(|value| value == "1")
}

#[tauri::command]
pub async fn check_desktop_update(
    webview: Webview,
    channel: Option<UpdateChannel>,
) -> Result<UpdateCheckResult, String> {
    let resolved_channel =
        channel.unwrap_or_else(|| UpdateChannel::default_for_version(env!("CARGO_PKG_VERSION")));
    if !webview.config().plugins.0.contains_key("updater") {
        return Ok(empty_check_result(resolved_channel));
    }
    let endpoint =
        Url::parse(resolved_channel.manifest_url()).map_err(|error| error.to_string())?;

    if smoke_test_enabled() {
        ensure_tls_provider();
        let _client = http_client(Client::builder())
            .timeout(CHECK_TIMEOUT)
            .build()
            .map_err(|error| error.to_string())?;
        let updater = webview
            .updater_builder()
            .endpoints(vec![endpoint])
            .map_err(|error| error.to_string())?
            .configure_client(http_client)
            .build()
            .map_err(|error| error.to_string())?;
        let synthetic_manifest = serde_json::json!({
            "version": env!("CARGO_PKG_VERSION"),
            "notes": "",
            "pub_date": "2026-01-01T00:00:00Z",
            "platforms": {}
        });
        let _ = updater.restore_update(synthetic_manifest);
        return Ok(empty_check_result(resolved_channel));
    }

    if let Ok(root) = updates_root_dir() {
        cleanup_old_staged_updates(&root, env!("CARGO_PKG_VERSION"));
    }
    let portable = std::env::current_exe()
        .ok()
        .is_some_and(|path| is_portable_from_exe(&path));

    #[cfg(windows)]
    if portable
        && let Ok(builder) = webview.updater_builder().endpoints(vec![endpoint.clone()])
        && let Ok(portable_updater) = builder
            .configure_client(http_client)
            .target(portable_target_name())
            .build()
        && let Ok(result) = check_with_updater(
            &webview,
            &portable_updater,
            resolved_channel,
            portable,
            true,
        )
        .await
    {
        return Ok(result);
    }

    let updater = webview
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|error| error.to_string())?
        .configure_client(http_client)
        .build()
        .map_err(|error| error.to_string())?;
    check_with_updater(&webview, &updater, resolved_channel, portable, false).await
}

async fn fetch_from_mirror(
    update: &Update,
    mirror: &Mirror,
    webview: &Webview,
) -> Result<Vec<u8>, String> {
    let client = mirror
        .configure(Client::builder())
        .timeout(DOWNLOAD_TIMEOUT)
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(mirror.url(update.download_url.as_str())?)
        .send()
        .await
        .and_then(Response::error_for_status)
        .map_err(|error| error.to_string())?;
    let mut rate = DownloadRateTracker::new();
    let bytes = bounded_body_with_progress(response, MAX_PACKAGE_BYTES, |downloaded, total| {
        let (bytes_per_sec, eta_seconds) = rate.sample(downloaded, total);
        emit_progress(
            webview,
            "downloading",
            downloaded,
            total,
            bytes_per_sec,
            eta_seconds,
        );
    })
    .await?;
    emit_progress(webview, "verifying", bytes.len() as u64, None, None, None);
    update.verify(&bytes).map_err(|error| error.to_string())?;
    Ok(bytes)
}

async fn download_update(pending: &PendingUpdate, webview: &Webview) -> Result<Vec<u8>, String> {
    let update = &pending.update;
    if let Some(mirror) = &pending.mirror
        && let Ok(bytes) = fetch_from_mirror(update, mirror, webview).await
    {
        return Ok(bytes);
    }

    let mut downloaded_total: u64 = 0;
    let mut last_reported: u64 = 0;
    let mut last_emitted_at = Instant::now();
    let mut rate = DownloadRateTracker::new();
    if let Ok(Ok(bytes)) = timeout(
        DOWNLOAD_TIMEOUT,
        update.download(
            |chunk_len, total| {
                downloaded_total = downloaded_total.saturating_add(chunk_len as u64);
                if downloaded_total.saturating_sub(last_reported) >= PROGRESS_STEP_BYTES
                    || last_emitted_at.elapsed() >= Duration::from_millis(250)
                {
                    last_reported = downloaded_total;
                    last_emitted_at = Instant::now();
                    let (bytes_per_sec, eta_seconds) = rate.sample(downloaded_total, total);
                    emit_progress(
                        webview,
                        "downloading",
                        downloaded_total,
                        total,
                        bytes_per_sec,
                        eta_seconds,
                    );
                }
            },
            || {
                emit_progress(webview, "verifying", 0, None, None, None);
            },
        ),
    )
    .await
    {
        emit_progress(webview, "verifying", bytes.len() as u64, None, None, None);
        update.verify(&bytes).map_err(|error| error.to_string())?;
        return Ok(bytes);
    }

    let candidates = mirror_candidates(pending.mirror.as_ref()).await;
    let preferred = pending.mirror.as_ref().map(|mirror| mirror.host.as_str());
    for host in candidates
        .into_iter()
        .filter(|host| Some(host.as_str()) != preferred)
        .take(DOWNLOAD_ATTEMPTS)
    {
        if let Some(mirror) = resolve_mirror(host).await
            && let Ok(bytes) = fetch_from_mirror(update, &mirror, webview).await
        {
            return Ok(bytes);
        }
    }
    Err("no verified update package could be downloaded".to_owned())
}

#[tauri::command]
pub async fn install_desktop_update(
    webview: Webview,
    id: ResourceId,
) -> Result<InstallOutcome, String> {
    let pending = webview
        .resources_table()
        .get::<PendingUpdate>(id)
        .map_err(|error| error.to_string())?;
    let _guard = pending
        .install_lock
        .try_lock()
        .map_err(|error| error.to_string())?;
    let bytes = download_update(&pending, &webview).await?;

    #[cfg(windows)]
    {
        emit_progress(&webview, "staging", bytes.len() as u64, None, None, None);
        let version = pending.update.version.clone();
        if pending.portable_replace
            && let Ok(exe_path) = std::env::current_exe()
        {
            let root = updates_root_dir()?;
            let fallback_name = format!("SPM-SelfTest-v{version}.exe");
            let target_exe = exe_path.clone();
            let result = tokio::task::spawn_blocking(move || {
                if replace_portable_exe(&target_exe, &bytes).is_ok() {
                    Ok((target_exe, true))
                } else {
                    stage_named_file(&root, &version, &fallback_name, &bytes)
                        .map(|staged| (staged, false))
                }
            })
            .await
            .map_err(|error| error.to_string())??;

            let (result_path, swapped) = result;
            let result_path_str = result_path.display().to_string();
            let mut launched = false;
            let mut broke_away = true;
            if swapped {
                emit_progress(&webview, "launching", 0, None, None, None);
                let mut cmd = Command::new(&result_path);
                match spm_selftest::cmd_util::spawn_detached_gui(&mut cmd) {
                    Ok((child, detached)) => {
                        launched = true;
                        broke_away = detached;
                        let pid = child.id();
                        spm_selftest::app_log::log_event(
                            "INFO",
                            "update",
                            &format!(
                                "handoff_launched from={} target={} mode=portable pid={} broke_away={} path={}",
                                env!("CARGO_PKG_VERSION"),
                                pending.update.version,
                                pid,
                                detached,
                                result_path_str
                            ),
                        );
                        if let Ok(updates_root) = updates_root_dir() {
                            let marker = UpdateHandoffMarker {
                                from_version: env!("CARGO_PKG_VERSION").to_owned(),
                                target_version: pending.update.version.clone(),
                                mode: "portable".to_owned(),
                                installer_path: result_path_str.clone(),
                                launched_at: chrono::Utc::now().to_rfc3339(),
                                pid,
                            };
                            if let Err(err) = write_handoff_marker(&updates_root, &marker) {
                                spm_selftest::app_log::log_event(
                                    "WARN",
                                    "update",
                                    &format!("handoff_marker_write_failed error={err}"),
                                );
                            }
                        }
                    }
                    Err(err) => {
                        spm_selftest::app_log::log_event(
                            "ERROR",
                            "update",
                            &format!(
                                "handoff_spawn_failed mode=portable path={result_path_str} error={err}"
                            ),
                        );
                    }
                }
            }
            webview
                .resources_table()
                .close(id)
                .map_err(|error| error.to_string())?;
            if launched {
                let app = webview.app_handle().clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    for window in app.webview_windows().values() {
                        let _ = window.destroy();
                    }
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    if !broke_away {
                        let disarmed = crate::disarm_process_job_kill_on_close();
                        spm_selftest::app_log::log_event(
                            "WARN",
                            "update",
                            &format!("breakaway_denied_disarmed_job={disarmed}"),
                        );
                    }
                    app.exit(0);
                });
            }
            return Ok(InstallOutcome {
                mode: "portable".to_owned(),
                installer_path: Some(result_path_str),
                launched,
            });
        }

        let root = updates_root_dir()?;
        let target_version = version.clone();
        let installer_path =
            tokio::task::spawn_blocking(move || stage_installer_bytes(&root, &version, &bytes))
                .await
                .map_err(|error| error.to_string())??;
        let path_string = installer_path.display().to_string();
        emit_progress(&webview, "launching", 0, None, None, None);
        let mut command = Command::new(&installer_path);
        if !pending.portable {
            command.args(["/P", "/UPDATE", "/R"]);
        }
        let mut launched = false;
        let mut broke_away = true;
        match spm_selftest::cmd_util::spawn_detached_gui(&mut command) {
            Ok((child, detached)) => {
                launched = true;
                broke_away = detached;
                let pid = child.id();
                spm_selftest::app_log::log_event(
                    "INFO",
                    "update",
                    &format!(
                        "handoff_launched from={} target={} mode=installer pid={} broke_away={} path={}",
                        env!("CARGO_PKG_VERSION"),
                        target_version,
                        pid,
                        detached,
                        path_string
                    ),
                );
                if let Ok(updates_root) = updates_root_dir() {
                    let marker = UpdateHandoffMarker {
                        from_version: env!("CARGO_PKG_VERSION").to_owned(),
                        target_version,
                        mode: "installer".to_owned(),
                        installer_path: path_string.clone(),
                        launched_at: chrono::Utc::now().to_rfc3339(),
                        pid,
                    };
                    if let Err(err) = write_handoff_marker(&updates_root, &marker) {
                        spm_selftest::app_log::log_event(
                            "WARN",
                            "update",
                            &format!("handoff_marker_write_failed error={err}"),
                        );
                    }
                }
            }
            Err(err) => {
                spm_selftest::app_log::log_event(
                    "ERROR",
                    "update",
                    &format!("handoff_spawn_failed mode=installer path={path_string} error={err}"),
                );
            }
        }
        webview
            .resources_table()
            .close(id)
            .map_err(|error| error.to_string())?;
        if launched {
            let app = webview.app_handle().clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(250)).await;
                for window in app.webview_windows().values() {
                    let _ = window.destroy();
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
                if !broke_away {
                    let disarmed = crate::disarm_process_job_kill_on_close();
                    spm_selftest::app_log::log_event(
                        "WARN",
                        "update",
                        &format!("breakaway_denied_disarmed_job={disarmed}"),
                    );
                }
                app.exit(0);
            });
        }
        Ok(InstallOutcome {
            mode: "installer".to_owned(),
            installer_path: Some(path_string),
            launched,
        })
    }

    #[cfg(not(windows))]
    {
        pending
            .update
            .install(bytes)
            .map_err(|error| error.to_string())?;
        webview
            .resources_table()
            .close(id)
            .map_err(|error| error.to_string())?;
        Ok(InstallOutcome {
            mode: "inPlace".to_owned(),
            installer_path: None,
            launched: false,
        })
    }
}

fn parse_sha256_text(text: &str) -> Option<String> {
    let hex = text.split_whitespace().next()?.trim().to_ascii_lowercase();
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then_some(hex)
}

fn verify_sha256(bytes: &[u8], expected_hex: &str) -> bool {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    let actual: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    actual.eq_ignore_ascii_case(expected_hex.trim())
}

async fn fetch_rules_via_client(
    client: &Client,
    rules_url: &str,
    sha_url: &str,
) -> Result<Vec<u8>, String> {
    let response = client
        .get(rules_url)
        .send()
        .await
        .map_err(|error| error.to_string())?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let bytes = bounded_body(response, MAX_MANIFEST_BYTES).await?;

    let sha_response = client
        .get(sha_url)
        .send()
        .await
        .map_err(|error| error.to_string())?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let sha_bytes = bounded_body(sha_response, 4096).await?;
    let sha_text = String::from_utf8(sha_bytes).map_err(|error| error.to_string())?;
    let expected =
        parse_sha256_text(&sha_text).ok_or_else(|| "invalid rules sha256 file".to_owned())?;
    if !verify_sha256(&bytes, &expected) {
        return Err("rules sha256 checksum mismatch".to_owned());
    }
    Ok(bytes)
}

#[allow(dead_code)]
pub async fn refresh_common_checks(cache_path: &Path) -> Result<usize, String> {
    let direct = http_client(Client::builder())
        .timeout(READ_TIMEOUT)
        .build()
        .map_err(|error| error.to_string())?;
    let mut fetched = fetch_rules_via_client(&direct, RULES_URL, RULES_SHA256_URL).await;

    if fetched.is_err() {
        for host in mirror_candidates(None).await {
            let Some(mirror) = resolve_mirror(host).await else {
                continue;
            };
            let Ok(client) = mirror
                .configure(Client::builder())
                .timeout(READ_TIMEOUT)
                .build()
            else {
                continue;
            };
            let Ok(rules_url) = mirror.url(RULES_URL) else {
                continue;
            };
            let Ok(sha_url) = mirror.url(RULES_SHA256_URL) else {
                continue;
            };
            if let Ok(bytes) =
                fetch_rules_via_client(&client, rules_url.as_str(), sha_url.as_str()).await
            {
                fetched = Ok(bytes);
                break;
            }
        }
    }

    let bytes = fetched?;
    let text = String::from_utf8(bytes).map_err(|error| error.to_string())?;
    let parsed = spm_selftest_core::common_checks::parse_json(&text)?;
    let count = parsed.rules.len();

    if let Some(parent) = cache_path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let tmp_path = cache_path.with_extension("json.tmp");
    fs::write(&tmp_path, text.as_bytes()).map_err(|error| error.to_string())?;
    fs::rename(&tmp_path, cache_path).map_err(|error| {
        let _ = fs::remove_file(&tmp_path);
        error.to_string()
    })?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_unique_directory_chunks_and_named_https_nodes() {
        assert_eq!(
            chunk_paths(
                r#"<script src="/_next/static/chunks/abcd.js"></script><link href="/_next/static/chunks/abcd.js">"#
            ),
            ["/_next/static/chunks/abcd.js"]
        );
        assert_eq!(
            mirror_names(
                r#"{label:"contribute",value:"node.example.com"},{label:"search",value:"node.example.com"},{label:"search",value:"other.example.org"},{label:"search",value:"127.0.0.1"},{label:"search",value:"fake.localhost"},{label:"other",value:"ignored.example.net"}"#
            ),
            ["node.example.com", "other.example.org"]
        );
    }

    #[test]
    fn accepts_only_the_current_projects_tagged_release_assets() {
        for (url, accepted) in [
            (
                "https://github.com/Tinnci/spm-selftest-oss/releases/download/v0.1.1/App.AppImage",
                true,
            ),
            (
                "https://github.com/Tinnci/spm-selftest-oss/releases/download/v0.1.0/App.AppImage",
                false,
            ),
            (
                "https://github.com/Tinnci/spm-selftest-oss/releases/download/v0.1.1/latest.json",
                false,
            ),
            (
                "https://github.com/other/repo/releases/download/v0.1.1/App.AppImage",
                false,
            ),
            (
                "http://github.com/Tinnci/spm-selftest-oss/releases/download/v0.1.1/App.AppImage",
                false,
            ),
            (
                "https://node.example.com/https://github.com/Tinnci/spm-selftest-oss/releases/download/v0.1.1/App.AppImage",
                false,
            ),
        ] {
            assert_eq!(trusted_asset(&Url::parse(url).unwrap(), "0.1.1"), accepted);
        }
        assert!("1.1.1.1".parse().is_ok_and(public_ip));
        for local in [
            "127.0.0.1",
            "169.254.169.254",
            "10.0.0.1",
            "::1",
            "fc00::1",
            "::ffff:127.0.0.1",
        ] {
            assert!(!local.parse().is_ok_and(public_ip));
        }
    }

    #[test]
    fn stages_setup_exe_and_cleans_old_versions() {
        let root = std::env::temp_dir().join(format!("spm_update_stage_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);

        assert!(stage_installer_bytes(&root, "../evil", b"MZ").is_err());
        assert!(stage_installer_bytes(&root, "0.1.6/foo", b"MZ").is_err());

        let staged = stage_installer_bytes(&root, "0.1.6", b"MZ-installer").unwrap();
        assert_eq!(
            staged.file_name().and_then(|n| n.to_str()),
            Some("setup.exe")
        );
        assert_eq!(fs::read(&staged).unwrap(), b"MZ-installer");

        let old = stage_installer_bytes(&root, "0.1.4", b"old").unwrap();
        assert!(old.is_file());
        cleanup_old_staged_updates(&root, "0.1.5");
        assert!(!old.exists());
        assert!(staged.is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn detects_portable_mode_from_sibling_uninstaller() {
        let dir = std::env::temp_dir().join(format!("spm_update_portable_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("spm-selftest.exe");
        fs::write(&exe, b"").unwrap();

        #[cfg(windows)]
        assert!(is_portable_from_exe(&exe));

        fs::write(dir.join("uninstall.exe"), b"").unwrap();
        assert!(!is_portable_from_exe(&exe));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replaces_portable_exe_and_cleans_old_binary() {
        let dir = std::env::temp_dir().join(format!("spm_update_replace_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("SPM-SelfTest.exe");
        fs::write(&exe, b"old-binary").unwrap();

        replace_portable_exe(&exe, b"new-binary").unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"new-binary");
        let old = old_exe_path(&exe).unwrap();
        assert_eq!(fs::read(&old).unwrap(), b"old-binary");

        cleanup_old_exe_at(&exe);
        assert!(!old.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_update_channel_and_prerelease_cleanup() {
        assert_eq!(
            UpdateChannel::default_for_version("0.1.53"),
            UpdateChannel::Stable
        );
        assert_eq!(
            UpdateChannel::default_for_version("0.1.54-dev.1"),
            UpdateChannel::Dev
        );
        assert_eq!(UpdateChannel::Stable.manifest_url(), STABLE_MANIFEST);
        assert_eq!(UpdateChannel::Dev.manifest_url(), DEV_MANIFEST);
        assert!(!trusted_asset(
            &Url::parse("https://github.com/Tinnci/spm-selftest-oss/releases/download/v0.1.54-dev.1/dev.json").unwrap(),
            "0.1.54-dev.1"
        ));
        assert!(trusted_asset(
            &Url::parse("https://github.com/Tinnci/spm-selftest-oss/releases/download/v0.1.54-dev.1/SPM-SelfTest.exe").unwrap(),
            "0.1.54-dev.1"
        ));

        let root = std::env::temp_dir().join(format!("spm_update_semver_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let older_stable = stage_installer_bytes(&root, "0.1.53", b"old").unwrap();
        let current_dev = stage_installer_bytes(&root, "0.1.54-dev.1", b"cur").unwrap();
        let newer_dev = stage_installer_bytes(&root, "0.1.54-dev.2", b"new-dev").unwrap();
        let promoted_stable = stage_installer_bytes(&root, "0.1.54", b"stable").unwrap();

        cleanup_old_staged_updates(&root, "0.1.54-dev.1");
        assert!(!older_stable.exists());
        assert!(!current_dev.exists());
        assert!(newer_dev.is_file());
        assert!(promoted_stable.is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn evaluates_promoted_equivalence_ahead_of_channel_and_release_urls() {
        assert!(is_promoted_equivalent(
            "0.1.54-dev.5",
            Some("abc1234"),
            "0.1.54",
            Some("0.1.54-dev.5"),
            Some("abc1234"),
        ));
        assert!(is_promoted_equivalent(
            "0.1.54-dev.5",
            Some("ABC1234"),
            "0.1.54",
            None,
            Some("abc1234"),
        ));
        assert!(!is_promoted_equivalent(
            "0.1.54-dev.2",
            Some("9999999"),
            "0.1.54",
            Some("0.1.54-dev.5"),
            Some("abc1234"),
        ));
        assert!(!is_promoted_equivalent(
            "0.1.53",
            Some("abc1234"),
            "0.1.54",
            Some("0.1.54-dev.5"),
            Some("abc1234"),
        ));
        assert!(!is_promoted_equivalent(
            "0.1.54-dev.5",
            Some("abc1234"),
            "0.1.54-dev.6",
            Some("0.1.54-dev.5"),
            Some("abc1234"),
        ));

        assert_eq!(
            classify_check_state(true, "0.1.54-dev.5", Some("0.1.54")),
            UpdateCheckState::UpdateAvailable
        );
        assert_eq!(
            classify_check_state(false, "0.1.54-dev.5", Some("0.1.53")),
            UpdateCheckState::AheadOfChannel
        );
        assert_eq!(
            classify_check_state(false, "0.1.54", Some("0.1.54")),
            UpdateCheckState::UpToDate
        );

        assert_eq!(
            trusted_release_url(Some(
                "https://github.com/Tinnci/spm-selftest-oss/releases/tag/v0.1.54"
            )),
            Some("https://github.com/Tinnci/spm-selftest-oss/releases/tag/v0.1.54".to_owned())
        );
        assert_eq!(
            trusted_release_url(Some("https://evil.example.com/releases/tag/v0.1.54")),
            None
        );
    }

    #[test]
    fn builds_https_client_with_rustls_crypto_provider() {
        ensure_tls_provider();
        assert!(
            http_client(Client::builder())
                .timeout(CHECK_TIMEOUT)
                .build()
                .is_ok()
        );
        let mirror = Mirror {
            host: "ghproxy.net".to_owned(),
            addresses: vec!["1.1.1.1:443".parse().unwrap()],
        };
        assert!(
            mirror
                .configure(Client::builder())
                .timeout(CHECK_TIMEOUT)
                .build()
                .is_ok()
        );
    }

    #[test]
    fn reconciles_update_handoff_markers_across_outcomes() {
        let root = std::env::temp_dir().join(format!("spm_handoff_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let mut logs = Vec::new();
        let mut capture = |level: &str, scope: &str, message: &str| {
            logs.push((level.to_owned(), scope.to_owned(), message.to_owned()));
        };

        assert_eq!(
            reconcile_handoff_marker_with_logger(&root, "0.1.56", &mut capture),
            HandoffOutcome::None
        );

        let staged = stage_installer_bytes(&root, "0.1.57", b"MZ-setup").unwrap();
        let marker = UpdateHandoffMarker {
            from_version: "0.1.56".to_owned(),
            target_version: "0.1.57".to_owned(),
            mode: "installer".to_owned(),
            installer_path: staged.display().to_string(),
            launched_at: "2026-12-04T03:00:00Z".to_owned(),
            pid: 4242,
        };
        write_handoff_marker(&root, &marker).unwrap();
        assert_eq!(
            reconcile_handoff_marker_with_logger(&root, "0.1.56", &mut capture),
            HandoffOutcome::Incomplete
        );
        assert!(!handoff_marker_path(&root).exists());
        assert!(staged.is_file());

        write_handoff_marker(&root, &marker).unwrap();
        assert_eq!(
            reconcile_handoff_marker_with_logger(&root, "0.1.57", &mut capture),
            HandoffOutcome::Completed
        );
        assert!(!handoff_marker_path(&root).exists());
        assert!(!staged.exists());

        fs::create_dir_all(&root).unwrap();
        fs::write(handoff_marker_path(&root), b"{not-json").unwrap();
        assert_eq!(
            reconcile_handoff_marker_with_logger(&root, "0.1.57", &mut capture),
            HandoffOutcome::Invalid
        );
        assert!(!handoff_marker_path(&root).exists());
        assert_eq!(logs.len(), 3);
        assert!(logs[0].2.starts_with("handoff_incomplete "));
        assert!(logs[1].2.starts_with("completed "));
        assert_eq!(logs[2].2, "handoff_marker_invalid");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn download_rate_tracker_estimates_speed_and_eta() {
        let mut tracker = DownloadRateTracker::new();
        let start = tracker.started;
        assert_eq!(tracker.sample_at(start, 0, Some(10_000_000)), (None, None));

        let t1 = start + Duration::from_secs(2);
        let (bps1, eta1) = tracker.sample_at(t1, 4_000_000, Some(10_000_000));
        assert_eq!(bps1, Some(2_000_000));
        assert_eq!(eta1, Some(3));

        let t2 = t1 + Duration::from_secs(1);
        let (bps2, eta2) = tracker.sample_at(t2, 10_000_000, Some(10_000_000));
        assert!(bps2.is_some_and(|rate| rate > 2_000_000));
        assert_eq!(eta2, Some(0));
    }
}
