use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

use regex::Regex;
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use super::*;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ReleaseDeliverable {
    pub role: String,
    pub status: String,
    pub file_name: String,
    pub size_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zip_entries: Option<usize>,
    pub detail: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PreflightEvidence {
    pub source_path: String,
    pub source_kind: String,
    pub platform_hint: String,
    pub deliverables: Vec<ReleaseDeliverable>,
    pub checks: Vec<SelfTestCheck>,
    pub metadata_ready: bool,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightInput {
    pub path: String,
    pub target_file: Option<String>,
    pub note: Option<String>,
    pub name: Option<String>,
    pub test_type: Option<String>,
    pub model_code: Option<String>,
    pub ota_version: Option<String>,
    pub patch_reference: Option<String>,
    pub patch_valid_days: Option<u32>,
    pub baseline_id: Option<String>,
    #[serde(default)]
    pub verify_integrity: Option<bool>,
}

#[cfg(any(windows, test))]
fn extended_windows_path_str(text: &str) -> String {
    if text.starts_with(r"\\?\") || text.encode_utf16().count() < 240 {
        return text.to_owned();
    }
    let normalized = text.replace('/', r"\");
    if let Some(rest) = normalized.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{rest}")
    } else if normalized.len() >= 3
        && normalized.as_bytes()[0].is_ascii_alphabetic()
        && normalized.as_bytes()[1] == b':'
        && normalized.as_bytes()[2] == b'\\'
    {
        format!(r"\\?\{normalized}")
    } else {
        text.to_owned()
    }
}

#[cfg(windows)]
fn fs_path(path: &Path) -> PathBuf {
    match path.to_str() {
        Some(text) => PathBuf::from(extended_windows_path_str(text)),
        None => path.to_path_buf(),
    }
}

#[cfg(not(windows))]
fn fs_path(path: &Path) -> PathBuf {
    path.to_path_buf()
}

fn is_unc_path_str(text: &str) -> bool {
    let rest = if let Some(r) = text.strip_prefix(r"\\?\UNC\") {
        r
    } else if text.starts_with(r"\\?\") {
        return false;
    } else if let Some(r) = text.strip_prefix(r"\\") {
        r
    } else {
        return false;
    };
    let mut parts = rest.split(['\\', '/']).filter(|part| !part.is_empty());
    parts.next().is_some() && parts.next().is_some()
}

fn is_unc_path(path: &Path) -> bool {
    is_unc_path_str(&path.to_string_lossy())
}

fn classify_source_io_error(err: &std::io::Error) -> &'static str {
    let raw = err.raw_os_error();
    if err.kind() == std::io::ErrorKind::NotFound {
        return "path_not_found";
    }
    if err.kind() == std::io::ErrorKind::PermissionDenied
        || matches!(raw, Some(5 | 1219 | 1312 | 1326 | 1909))
    {
        return "source_access_denied";
    }
    if err.kind() == std::io::ErrorKind::TimedOut
        || matches!(raw, Some(53 | 64 | 67 | 121 | 1203 | 1231 | 1232 | 1460))
    {
        return "source_unreachable";
    }
    "source_io_failed"
}

fn format_source_io_message(
    path: &Path,
    err: &std::io::Error,
    cmd_dir_probe: Option<&str>,
) -> String {
    let os_error = err
        .raw_os_error()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "none".to_owned());
    let mut msg = format!(
        "path={} kind={:?} os_error={} error={}",
        path.display(),
        err.kind(),
        os_error,
        err
    );
    if let Some(probe) = cmd_dir_probe {
        msg.push(' ');
        msg.push_str(probe);
    }
    msg
}

fn probe_unc_with_python_or_win32(path: &Path) -> Option<String> {
    if !is_unc_path(path) {
        return None;
    }
    match crate::cmd_util::list_dir_python(path) {
        Ok(res) => Some(format!(
            "python_helper=ok(entries={},stat_ms={},scandir_ms={},spawn_ms={})",
            res.entries.len(),
            res.stat_ms,
            res.scandir_ms,
            res.spawn_overhead_ms
        )),
        Err(py_err) => match crate::cmd_util::list_dir_win32(path) {
            Ok(entries) => Some(format!("{py_err} find_first=ok(entries={})", entries.len())),
            Err(win_err) => Some(format!("{py_err} {win_err}")),
        },
    }
}

fn classify_worker_error_code(worker_err: &str, fallback: &'static str) -> &'static str {
    if worker_err.contains("winerror=2)") || worker_err.contains("winerror=3)") {
        "path_not_found"
    } else if worker_err.contains("winerror=5)")
        || worker_err.contains("winerror=1326)")
        || worker_err.contains("winerror=1219)")
    {
        "source_access_denied"
    } else {
        fallback
    }
}

pub fn validate_release_source(root: &Path) -> Result<bool, SelfTestError> {
    let target = fs_path(root);
    let metadata = match fs::metadata(&target) {
        Ok(meta) => meta,
        Err(err) => {
            let mut code = classify_source_io_error(&err);
            let probe = if is_unc_path(root) {
                if cfg!(windows) && code == "source_access_denied" {
                    match crate::cmd_util::list_dir_python(root) {
                        Ok(res) => {
                            if res.is_dir {
                                return Ok(true);
                            }
                            if root
                                .extension()
                                .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
                            {
                                return Ok(false);
                            }
                            return Err(SelfTestError::with_message(
                                "invalid_release_source",
                                format!("path={}", root.display()),
                            ));
                        }
                        Err(py_err) => {
                            code = classify_worker_error_code(&py_err, code);
                            match crate::cmd_util::list_dir_win32(root) {
                                Ok(_entries) => return Ok(true),
                                Err(win_err) => Some(format!("{py_err} {win_err}")),
                            }
                        }
                    }
                } else {
                    probe_unc_with_python_or_win32(root)
                }
            } else {
                None
            };
            return Err(SelfTestError::with_message(
                code,
                format_source_io_message(root, &err, probe.as_deref()),
            ));
        }
    };
    if metadata.is_dir() {
        return Ok(true);
    }
    if metadata.is_file()
        && root
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Ok(false);
    }
    Err(SelfTestError::with_message(
        "invalid_release_source",
        format!("path={}", root.display()),
    ))
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PrescanCandidate {
    pub file_name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PrescanDeliverable {
    pub role: String,
    pub requirement: String,
    pub candidates: Vec<PrescanCandidate>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ReleasePrescan {
    pub source_path: String,
    pub source_kind: String,
    pub platform_hint: String,
    pub deliverables: Vec<PrescanDeliverable>,
    pub has_vendor_boot: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightProgressEvent {
    pub role: String,
    pub status: String,
    pub file_name: String,
    pub detail: String,
    pub completed: u32,
    pub total: u32,
    pub percent: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
}

const CHECKLIST_ROLES: [&str; 6] = [
    "user_package",
    "target_files",
    "symbols",
    "ota_package",
    "vmlinux",
    "vendor_boot_debug",
];

pub fn self_test_prescan_release(
    path: &str,
    cancel: impl Fn() -> bool,
) -> Result<ReleasePrescan, SelfTestError> {
    let normalized = normalize_input_path(path);
    if normalized.is_empty() {
        return Err(SelfTestError::with_message(
            "invalid_path",
            "Release path is empty",
        ));
    }
    let root = PathBuf::from(&normalized);
    let directory = validate_release_source(&root)?;
    if !directory {
        let size = fs::metadata(&root).map(|m| m.len()).unwrap_or(0);
        let file_name = root
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("target_files.zip")
            .to_owned();
        let deliverables = CHECKLIST_ROLES
            .into_iter()
            .map(|role| PrescanDeliverable {
                role: role.to_owned(),
                requirement: if role == "target_files" {
                    "required".to_owned()
                } else {
                    "optional".to_owned()
                },
                candidates: if role == "target_files" {
                    vec![PrescanCandidate {
                        file_name: file_name.clone(),
                        size_bytes: size,
                    }]
                } else {
                    Vec::new()
                },
            })
            .collect();
        return Ok(ReleasePrescan {
            source_path: normalized,
            source_kind: "target_files_zip".to_owned(),
            platform_hint: String::new(),
            deliverables,
            has_vendor_boot: false,
        });
    }

    let (files, known_sizes) = collect_release_dir_files_with_sizes(&root, &|_| {
        if cancel() {
            Err(SelfTestError::new("cancelled"))
        } else {
            Ok(())
        }
    })?;
    let mut by_role: BTreeMap<&'static str, Vec<PrescanCandidate>> = BTreeMap::new();
    for p in &files {
        if cancel() {
            return Err(SelfTestError::new("cancelled"));
        }
        if let Some(role) = classify_file_role(p) {
            let file_name = p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if file_name.is_empty() {
                continue;
            }
            let size_bytes = known_sizes
                .get(p)
                .copied()
                .or_else(|| fs::metadata(p).ok().map(|m| m.len()))
                .unwrap_or(0);
            by_role.entry(role).or_default().push(PrescanCandidate {
                file_name,
                size_bytes,
            });
        }
    }
    if !by_role.contains_key("user_package") {
        for p in &files {
            if classify_file_role(p).is_none() && is_fallback_user_zip(p) {
                let file_name = p
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default();
                if file_name.is_empty() {
                    continue;
                }
                let size_bytes = known_sizes
                    .get(p)
                    .copied()
                    .or_else(|| fs::metadata(p).ok().map(|m| m.len()))
                    .unwrap_or(0);
                by_role
                    .entry("user_package")
                    .or_default()
                    .push(PrescanCandidate {
                        file_name,
                        size_bytes,
                    });
            }
        }
    }
    for (role, list) in &mut by_role {
        if *role == "target_files" {
            list.sort_by(|a, b| b.file_name.cmp(&a.file_name));
        }
    }
    let has_vendor_boot = by_role
        .get("vendor_boot")
        .is_some_and(|list| !list.is_empty());
    let platform_hint = detect_platform_hint(&files, &BTreeMap::new(), &BTreeMap::new());
    let deliverables = CHECKLIST_ROLES
        .into_iter()
        .map(|role| {
            let requirement = match role {
                "user_package" | "target_files" | "symbols" => "required",
                _ if platform_hint == "unisoc" => "required",
                _ if platform_hint == "unknown" => "by_platform",
                _ => "optional",
            };
            PrescanDeliverable {
                role: role.to_owned(),
                requirement: requirement.to_owned(),
                candidates: by_role.remove(role).unwrap_or_default(),
            }
        })
        .collect();
    Ok(ReleasePrescan {
        source_path: normalized,
        source_kind: "directory".to_owned(),
        platform_hint: if platform_hint == "unknown" {
            String::new()
        } else {
            platform_hint
        },
        deliverables,
        has_vendor_boot,
    })
}

pub fn self_test_preflight_release(
    input: PreflightInput,
    progress: impl Fn(u8) -> Result<(), SelfTestError>,
) -> Result<SelfTestRecord, SelfTestError> {
    self_test_preflight_release_with_events(input, progress, |_| {})
}

#[derive(Debug)]
struct ResolvedPreflightSource {
    source_kind: String,
    target_files_path: Option<PathBuf>,
    dir_files: Vec<PathBuf>,
    dir_sizes: BTreeMap<PathBuf, u64>,
    deliverables: Vec<ReleaseDeliverable>,
    checks: Vec<SelfTestCheck>,
    target_files_error: Option<(String, String)>,
}

struct PreflightMetadata {
    props: BTreeMap<String, String>,
    kernel_release: Option<String>,
    vintf_level: Option<String>,
    features: Vec<String>,
    packages: Vec<String>,
    apex_count: usize,
    target_files_zip_entries: Option<usize>,
    target_files_error: Option<(String, String)>,
}

struct PreflightRecordInput {
    note: Option<String>,
    name: Option<String>,
    test_type: Option<String>,
    model_code: Option<String>,
    ota_version: Option<String>,
    patch_reference: Option<String>,
    baseline_id: Option<String>,
}

fn resolve_preflight_source(
    root: &Path,
    directory: bool,
    target_file: Option<String>,
    progress: &impl Fn(u8) -> Result<(), SelfTestError>,
) -> Result<ResolvedPreflightSource, SelfTestError> {
    #[cfg(feature = "perf-tracing")]
    let _span = tracing::info_span!("preflight.resolve_source", directory).entered();
    if !directory {
        let size_opt = fs::metadata(root).ok().map(|m| m.len());
        let size = size_opt.unwrap_or(0);
        let file_name = root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "target_files.zip".to_owned());
        let (status, detail) = if size_opt == Some(0) {
            ("corrupt".to_owned(), "empty archive".to_owned())
        } else {
            ("ok".to_owned(), String::new())
        };
        let mut checks = Vec::new();
        let mut target_files_error = None;
        if status == "corrupt" {
            checks.push(preflight_check(
                "error",
                "preflight_archive_corrupt",
                [("file", file_name.clone()), ("detail", detail.clone())],
            ));
            target_files_error = Some((file_name.clone(), detail.clone()));
        }
        let deliverables = vec![ReleaseDeliverable {
            role: "target_files".to_owned(),
            status,
            file_name,
            size_bytes: size,
            zip_entries: None,
            detail,
        }];
        return Ok(ResolvedPreflightSource {
            source_kind: "target_files_zip".to_owned(),
            target_files_path: Some(root.to_path_buf()),
            dir_files: Vec::new(),
            dir_sizes: BTreeMap::new(),
            deliverables,
            checks,
            target_files_error,
        });
    }

    let (mut files, dir_sizes) = collect_release_dir_files_with_sizes(root, progress)?;
    let candidates: Vec<_> = files
        .iter()
        .filter(|p| classify_file_role(p) == Some("target_files"))
        .cloned()
        .collect();
    let tf = if let Some(selection) = target_file {
        Some(
            candidates
                .iter()
                .find(|p| {
                    p.file_name()
                        .is_some_and(|v| v.to_string_lossy() == selection)
                })
                .cloned()
                .ok_or_else(|| SelfTestError::new("invalid_target_file"))?,
        )
    } else if candidates.len() > 1 {
        let names: Vec<String> = candidates
            .iter()
            .filter_map(|p| {
                p.file_name()
                    .map(|name| name.to_string_lossy().into_owned())
            })
            .collect();
        let payload = serde_json::to_string(&names).map_err(|err| {
            SelfTestError::with_message("io_failed", format!("serialize target_files list: {err}"))
        })?;
        return Err(SelfTestError::with_message(
            "multiple_target_files",
            payload,
        ));
    } else {
        candidates.into_iter().next()
    };
    files.retain(|p| classify_file_role(p) != Some("target_files") || Some(p) == tf.as_ref());
    Ok(ResolvedPreflightSource {
        source_kind: "directory".to_owned(),
        target_files_path: tf,
        dir_files: files,
        dir_sizes,
        deliverables: Vec::new(),
        checks: Vec::new(),
        target_files_error: None,
    })
}

fn extract_preflight_metadata(
    source: &ResolvedPreflightSource,
    checks: &mut Vec<SelfTestCheck>,
    progress: &impl Fn(u8) -> Result<(), SelfTestError>,
    on_deliverable: &impl Fn(PreflightProgressEvent),
) -> Result<PreflightMetadata, SelfTestError> {
    #[cfg(feature = "perf-tracing")]
    let _span = tracing::info_span!(
        "preflight.extract_metadata",
        source_kind = source.source_kind.as_str()
    )
    .entered();
    let mut metadata = PreflightMetadata {
        props: BTreeMap::new(),
        kernel_release: None,
        vintf_level: None,
        features: Vec::new(),
        packages: Vec::new(),
        apex_count: 0,
        target_files_zip_entries: None,
        target_files_error: source.target_files_error.clone(),
    };
    let Some(tf_path) = &source.target_files_path else {
        return Ok(metadata);
    };
    let tf_name = tf_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "target_files.zip".to_owned());
    on_deliverable(PreflightProgressEvent {
        role: "target_files".to_owned(),
        status: "checking".to_owned(),
        file_name: tf_name.clone(),
        detail: String::new(),
        completed: 0,
        total: if source.source_kind == "directory" {
            CHECKLIST_ROLES.len() as u32
        } else {
            1
        },
        percent: 15,
        run_id: None,
    });
    if metadata.target_files_error.is_some() {
        return Ok(metadata);
    }
    match extract_target_files_metadata(tf_path, progress) {
        Ok(extracted) => {
            metadata.props = extracted.props;
            metadata.kernel_release = extracted.kernel_release;
            metadata.vintf_level = extracted.vintf_level;
            metadata.features = extracted.features;
            metadata.packages = extracted.packages;
            metadata.apex_count = extracted.apex_count;
            metadata.target_files_zip_entries = Some(extracted.zip_entries);
            if metadata.props.is_empty() {
                checks.push(preflight_check("error", "preflight_no_properties", []));
            } else if metadata.kernel_release.is_none() {
                checks.push(preflight_check("warn", "preflight_kernel_unknown", []));
            }
        }
        Err(e) if e.code == "cancelled" || e.code == "preflight_timeout" => return Err(e),
        Err(e) => {
            let detail = e.message.unwrap_or(e.code);
            checks.push(preflight_check(
                "error",
                "preflight_archive_corrupt",
                [("file", tf_name.clone()), ("detail", detail.clone())],
            ));
            metadata.target_files_error = Some((tf_name, detail));
        }
    }
    Ok(metadata)
}

fn unique_preflight_id(now: chrono::DateTime<chrono::Local>, index: &[SelfTestSummary]) -> String {
    let base = now.format("%Y%m%d-%H%M%S-%3f").to_string();
    if !index.iter().any(|item| item.id == base) {
        return base;
    }
    let mut seq = 2usize;
    loop {
        let candidate = format!("{base}-{seq}");
        if !index.iter().any(|item| item.id == candidate) {
            return candidate;
        }
        seq += 1;
    }
}

fn build_preflight_record(
    input: PreflightRecordInput,
    root: &Path,
    evidence: PreflightEvidence,
    metadata: PreflightMetadata,
    mut fields: BTreeMap<String, String>,
    now: chrono::DateTime<chrono::Local>,
    index: &[SelfTestSummary],
) -> Result<SelfTestRecord, SelfTestError> {
    let mut cdd_props = extract_cdd_props(&metadata.props);
    if let Some(kernel) = &metadata.kernel_release {
        fields
            .entry("kernel".to_owned())
            .or_insert_with(|| kernel.clone());
        cdd_props.insert("cdd.kernel.release".to_owned(), kernel.clone());
    }
    if let Some(level) = &metadata.vintf_level {
        fields
            .entry("vintf_fcm".to_owned())
            .or_insert_with(|| level.clone());
        cdd_props.insert("cdd.vintf.target_fcm_level".to_owned(), level.clone());
    }
    if metadata.apex_count > 0 {
        cdd_props.insert("cdd.apex.count".to_owned(), metadata.apex_count.to_string());
    }
    let build_date_utc = metadata
        .props
        .get("ro.build.date.utc")
        .and_then(|value| value.trim().parse::<i64>().ok());
    let id = unique_preflight_id(now, index);
    let label = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "release".to_owned());
    let mut record = SelfTestRecord {
        id,
        collected_at: now.to_rfc3339(),
        name: String::new(),
        serial: format!("offline:{label}"),
        adb_path: String::new(),
        adb_version: "offline-preflight".to_owned(),
        note: input.note.unwrap_or_default().trim().into(),
        test_type: normalize_test_type(&input.test_type.unwrap_or_else(|| "SMR".to_owned())),
        tags: vec!["preflight".into()],
        model_code: input.model_code.unwrap_or_default().trim().to_owned(),
        ota_version: input.ota_version.unwrap_or_default().trim().to_uppercase(),
        verdict: default_verdict(),
        baseline_id: input.baseline_id.unwrap_or_default(),
        locked_baseline: false,
        evaluation_mode: String::new(),
        mada_lock_scope: String::new(),
        build_date_utc,
        patch_reference: input
            .patch_reference
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| now.format("%Y-%m-%d").to_string()),
        patch_valid_days: crate::checks::DEFAULT_PATCH_VALID_DAYS,
        rules_version: 0,
        checks: Vec::new(),
        fields,
        cdd_props,
        drm_facts: Vec::new(),
        drm_sections: Vec::new(),
        packages: metadata.packages,
        features: metadata.features,
        launcher_layout: None,
        preflight: Some(evidence),
        hardware: None,
        review: ReviewLedger::default(),
        artifacts: Artifacts::default(),
    };
    if !matches!(record.baseline_id.trim(), "" | "__none__" | "__auto__") {
        super::diff::checked_baseline(&record, record.baseline_id.trim(), index)?;
    }
    if record.mada_lock_scope.is_empty() {
        record.mada_lock_scope = super::storage::lookup_model_mada_scope(&record);
    }
    recompute_checks(&mut record, index);
    let wanted = input
        .name
        .map(|value| sanitize_name(&value))
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default_name(&record));
    record.name = unique_name(index, &wanted, &record.id);
    Ok(record)
}

pub fn self_test_preflight_release_with_events(
    input: PreflightInput,
    progress: impl Fn(u8) -> Result<(), SelfTestError>,
    on_deliverable: impl Fn(PreflightProgressEvent),
) -> Result<SelfTestRecord, SelfTestError> {
    let PreflightInput {
        path,
        target_file,
        note,
        name,
        test_type,
        model_code,
        ota_version,
        patch_reference,
        patch_valid_days: _,
        baseline_id,
        verify_integrity,
    } = input;
    let verify_integrity = verify_integrity.unwrap_or(false);
    progress(1)?;
    let normalized = normalize_input_path(&path);
    if normalized.is_empty() {
        return Err(SelfTestError::with_message(
            "invalid_path",
            "Release path is empty",
        ));
    }
    let root = PathBuf::from(&normalized);
    let directory = validate_release_source(&root)?;
    let mut source = resolve_preflight_source(&root, directory, target_file, &progress)?;
    let mut deliverables = std::mem::take(&mut source.deliverables);
    let mut preflight_checks = std::mem::take(&mut source.checks);

    progress(2)?;
    let metadata =
        extract_preflight_metadata(&source, &mut preflight_checks, &progress, &on_deliverable)?;

    let mut fields = extract_key_fields(&metadata.props);
    if let Some(kernel) = &metadata.kernel_release {
        fields.insert("kernel".to_owned(), kernel.clone());
    }
    if let Some(level) = &metadata.vintf_level {
        fields.insert("vintf_fcm".to_owned(), level.clone());
    }

    progress(3)?;
    let platform_hint = detect_platform_hint(&source.dir_files, &fields, &metadata.props);

    if source.source_kind == "directory" {
        evaluate_directory_deliverables(
            &root,
            &source.dir_files,
            &source.dir_sizes,
            &platform_hint,
            &metadata.props,
            metadata.kernel_release.as_deref(),
            metadata.target_files_error.as_ref(),
            metadata.target_files_zip_entries,
            verify_integrity,
            &mut deliverables,
            &mut preflight_checks,
            &progress,
            &on_deliverable,
        )?;
    } else if let Some(tf_item) = deliverables.first_mut() {
        if let Some((err_file, err_detail)) = &metadata.target_files_error
            && err_file == &tf_item.file_name
        {
            tf_item.status = "corrupt".to_owned();
            tf_item.detail = err_detail.clone();
            tf_item.zip_entries = None;
        } else if let Some(count) = metadata.target_files_zip_entries {
            if count == 0 {
                tf_item.status = "corrupt".to_owned();
                tf_item.detail = "empty archive".to_owned();
                tf_item.zip_entries = Some(0);
            } else {
                tf_item.status = "ok".to_owned();
                tf_item.detail = format!("{count} entries");
                tf_item.zip_entries = Some(count);
            }
        }
        if verify_integrity
            && tf_item.status == "ok"
            && let Some(tf_path) = source.target_files_path.as_deref()
            && let Err(err) = verify_zip_crc32(tf_path, &progress)
        {
            tf_item.status = "corrupt".to_owned();
            tf_item.detail = err.clone();
            preflight_checks.push(preflight_check(
                "error",
                "preflight_archive_corrupt",
                [("file", tf_item.file_name.clone()), ("detail", err)],
            ));
        }
        on_deliverable(PreflightProgressEvent {
            role: "target_files".to_owned(),
            status: tf_item.status.clone(),
            file_name: tf_item.file_name.clone(),
            detail: tf_item.detail.clone(),
            completed: 1,
            total: 1,
            percent: 100,
            run_id: None,
        });
    }

    let evidence = PreflightEvidence {
        source_path: normalized,
        source_kind: source.source_kind,
        platform_hint,
        deliverables,
        checks: preflight_checks,
        metadata_ready: !metadata.props.is_empty(),
    };
    let index = read_hydrated_index()?;
    let record = build_preflight_record(
        PreflightRecordInput {
            note,
            name,
            test_type,
            model_code,
            ota_version,
            patch_reference,
            baseline_id,
        },
        &root,
        evidence,
        metadata,
        fields,
        chrono::Local::now(),
        &index,
    )?;
    progress(0)?;
    Ok(record)
}

pub fn save_preflight(record: &mut SelfTestRecord) -> Result<(), SelfTestError> {
    let index = read_index()?;
    record.name = unique_name(&index, &record.name, &record.id);
    save_record_internal(record)?;
    let summary = summary_of(record);
    super::storage::mutate_index(|items| {
        items.retain(|item| item.id != summary.id);
        items.insert(0, summary);
    })?;
    Ok(())
}

fn preflight_check(
    level: &str,
    code: &str,
    params: impl IntoIterator<Item = (&'static str, String)>,
) -> SelfTestCheck {
    SelfTestCheck {
        level: level.to_owned(),
        code: code.to_owned(),
        params: params.into_iter().map(|(k, v)| (k.to_owned(), v)).collect(),
    }
}

fn normalize_input_path(raw: &str) -> String {
    raw.trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim()
        .to_owned()
}

fn collect_release_dir_files_with_sizes(
    dir: &Path,
    progress: &impl Fn(u8) -> Result<(), SelfTestError>,
) -> Result<(Vec<PathBuf>, BTreeMap<PathBuf, u64>), SelfTestError> {
    let mut files = Vec::new();
    let mut sizes = BTreeMap::new();
    let target = fs_path(dir);
    let entries = match fs::read_dir(&target) {
        Ok(entries) => entries,
        Err(err) => {
            let probe = if is_unc_path(dir) {
                if cfg!(windows) && classify_source_io_error(&err) == "source_access_denied" {
                    match crate::smb_worker::list_dir(dir, 1) {
                        Ok(res) => {
                            let mut fallback_files = Vec::new();
                            for item in res.entries {
                                let is_top = !item.rel.contains('/');
                                if item.is_dir {
                                    if is_top && item.name.eq_ignore_ascii_case("symbols") {
                                        fallback_files.push(dir.join(&item.name));
                                    }
                                    continue;
                                }
                                let p = dir.join(item.rel.replace('/', r"\"));
                                let keep = is_top
                                    || matches!(
                                        classify_file_role(&p),
                                        Some("vendor_boot_debug" | "vendor_boot")
                                    );
                                if keep {
                                    sizes.insert(p.clone(), item.size);
                                    fallback_files.push(p);
                                }
                            }
                            fallback_files.sort();
                            return Ok((fallback_files, sizes));
                        }
                        Err(py_err) => match crate::cmd_util::list_dir_win32(dir) {
                            Ok(items) => {
                                let mut fallback_files = Vec::new();
                                for item in items {
                                    if !item.is_dir {
                                        let p = dir.join(item.name);
                                        sizes.insert(p.clone(), item.size);
                                        fallback_files.push(p);
                                    } else if item.name.eq_ignore_ascii_case("symbols") {
                                        fallback_files.push(dir.join(item.name));
                                    }
                                }
                                fallback_files.sort();
                                return Ok((fallback_files, sizes));
                            }
                            Err(win_err) => Some(format!("{py_err} {win_err}")),
                        },
                    }
                } else {
                    probe_unc_with_python_or_win32(dir)
                }
            } else {
                None
            };
            return Err(SelfTestError::with_message(
                "read_dir_failed",
                format_source_io_message(dir, &err, probe.as_deref()),
            ));
        }
    };
    for entry in entries {
        progress(0)?;
        let entry = entry.map_err(|err| {
            SelfTestError::with_message(
                "read_dir_failed",
                format_source_io_message(dir, &err, None),
            )
        })?;
        let p = entry.path();
        if p.is_file() {
            if let Ok(meta) = entry.metadata() {
                sizes.insert(p.clone(), meta.len());
            }
            files.push(p);
        } else if p.is_dir() {
            if p.file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case("symbols"))
            {
                files.push(p.clone());
            }
            match fs::read_dir(&p) {
                Ok(sub) => {
                    for sub_entry in sub.flatten() {
                        progress(0)?;
                        let sp = sub_entry.path();
                        if sp.is_file()
                            && let Some(role) = classify_file_role(&sp)
                            && matches!(role, "vendor_boot_debug" | "vendor_boot")
                        {
                            if let Ok(meta) = sub_entry.metadata() {
                                sizes.insert(sp.clone(), meta.len());
                            }
                            files.push(sp);
                        }
                    }
                }
                Err(_) if cfg!(windows) && is_unc_path(&p) => {
                    if let Ok(sub_items) = crate::cmd_util::list_dir_win32(&p) {
                        for item in sub_items {
                            progress(0)?;
                            if !item.is_dir {
                                let sp = p.join(item.name);
                                if let Some(role) = classify_file_role(&sp)
                                    && matches!(role, "vendor_boot_debug" | "vendor_boot")
                                {
                                    sizes.insert(sp.clone(), item.size);
                                    files.push(sp);
                                }
                            }
                        }
                    }
                }
                Err(_) => {}
            }
        }
    }
    files.sort();
    Ok((files, sizes))
}

fn classify_file_role(path: &Path) -> Option<&'static str> {
    let name = path.file_name()?.to_string_lossy().to_ascii_lowercase();
    if name == "vendor_boot-debug.img" || name == "vendor_boot_debug.img" {
        return Some("vendor_boot_debug");
    }
    if name == "vendor_boot.img" {
        return Some("vendor_boot");
    }
    if name.ends_with(".zip") {
        if name.contains("target_files") {
            return Some("target_files");
        }
        if name.contains("symbols") {
            return Some("symbols");
        }
        if name.starts_with("vmlinux") || name.contains("_vmlinux") || name.contains("-vmlinux") {
            return Some("vmlinux");
        }
        if name == "ota.zip"
            || name.contains("-ota-")
            || name.contains("_ota_")
            || name.contains("_ota.")
            || name.contains("-ota.")
        {
            return Some("ota_package");
        }
        if name
            .trim_end_matches(".zip")
            .split(['_', '-', '.'])
            .any(|part| part == "user")
        {
            return Some("user_package");
        }
    }
    if name == "symbols" {
        return Some("symbols");
    }
    if name.ends_with(".pac") {
        return Some("user_package");
    }
    None
}

fn is_fallback_user_zip(path: &Path) -> bool {
    let Some(name) = path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
    else {
        return false;
    };
    let Some(stem) = name.strip_suffix(".zip") else {
        return false;
    };
    let excluded = [
        "userdebug",
        "symbols",
        "target_files",
        "vmlinux",
        "ota",
        "debug",
        "eng",
        "adb_enabled",
        "userroot",
        "patch",
        "test",
        "demo",
    ];
    !excluded.iter().any(|tok| stem.contains(tok))
}

fn has_tsd_encryption_magic(head: &[u8]) -> bool {
    head.starts_with(b"%TSD-Header-")
}

fn is_valid_zip_magic(head: &[u8]) -> bool {
    head.starts_with(b"PK\x03\x04")
        || head.starts_with(b"PK\x05\x06")
        || head.starts_with(b"PK\x07\x08")
}

fn inspect_file_magic(path: &Path, is_zip: bool, role: &str) -> Result<(), String> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(err)
            if cfg!(windows)
                && is_unc_path(path)
                && err.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            let magic = crate::smb_worker::read_magic(path, 16)?;
            if magic.magic == "tsd" {
                return Err("tsd encrypted header detected".to_owned());
            }
            if is_zip && magic.magic != "zip" {
                return Err("invalid zip magic".to_owned());
            }
            if matches!(role, "vendor_boot_debug" | "vendor_boot") && magic.magic != "vndrboot" {
                return Err("invalid vendor_boot magic".to_owned());
            }
            return Ok(());
        }
        Err(err) => return Err(err.to_string()),
    };
    let mut head = [0u8; 16];
    let n = file.read(&mut head).map_err(|e| e.to_string())?;
    let slice = &head[..n];
    if has_tsd_encryption_magic(slice) {
        return Err("tsd encrypted header detected".to_owned());
    }
    if is_zip && !is_valid_zip_magic(slice) {
        return Err("invalid zip magic".to_owned());
    }
    if matches!(role, "vendor_boot_debug" | "vendor_boot")
        && (slice.len() < 8 || &slice[..8] != b"VNDRBOOT")
    {
        return Err("invalid vendor_boot magic".to_owned());
    }
    Ok(())
}

fn read_vendor_boot_header(path: &Path) -> Option<(u32, u32)> {
    let mut file = File::open(path).ok()?;
    let mut buf = [0u8; 20];
    file.read_exact(&mut buf).ok()?;
    if &buf[..8] != b"VNDRBOOT" {
        return None;
    }
    let header_version = u32::from_le_bytes(buf[8..12].try_into().ok()?);
    let page_size = u32::from_le_bytes(buf[12..16].try_into().ok()?);
    Some((header_version, page_size))
}

fn verify_zip_crc32(
    path: &Path,
    progress: &impl Fn(u8) -> Result<(), SelfTestError>,
) -> Result<(), String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(err)
            if cfg!(windows)
                && is_unc_path(path)
                && err.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            let res = crate::smb_worker::zip_inspect(path, false, true)?;
            if res.crc_ok {
                return Ok(());
            }
            let member = res.bad_member.unwrap_or_else(|| "unknown".to_owned());
            return Err(format!("{member}: crc mismatch"));
        }
        Err(err) => return Err(err.to_string()),
    };
    let mut archive = ZipArchive::new(BufReader::new(file)).map_err(|e| e.to_string())?;
    for idx in 0..archive.len() {
        if progress(0).is_err() {
            return Err("cancelled".to_owned());
        }
        let mut entry = archive.by_index(idx).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().map_err(|e| e.to_string())?.into_owned();
        let mut sink = std::io::sink();
        std::io::copy(&mut entry, &mut sink).map_err(|e| format!("{name}: {e}"))?;
    }
    Ok(())
}

fn read_user_package_props(path: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let file = match File::open(path) {
        Ok(file) => file,
        Err(err)
            if cfg!(windows)
                && is_unc_path(path)
                && err.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            return crate::smb_worker::zip_inspect(path, true, false)
                .map(|r| r.props)
                .unwrap_or_default();
        }
        Err(_) => return out,
    };
    let Ok(mut archive) = ZipArchive::new(BufReader::new(file)) else {
        return out;
    };
    let candidates = [
        "build.prop",
        "META/build.prop",
        "SYSTEM/build.prop",
        "system/build.prop",
        "META/misc_info.txt",
        "android-info.txt",
    ];
    for idx in 0..archive.len() {
        let Ok(entry) = archive.by_index(idx) else {
            continue;
        };
        let Ok(name_cow) = entry.name() else {
            continue;
        };
        let name = name_cow.into_owned();
        if !candidates.iter().any(|c| name.eq_ignore_ascii_case(c))
            && !name.to_ascii_lowercase().ends_with("/build.prop")
        {
            continue;
        }
        let mut text = String::new();
        if entry.take(512 * 1024).read_to_string(&mut text).is_err() {
            continue;
        }
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if let Some((k, v)) = trimmed.split_once('=') {
                out.entry(k.trim().to_owned())
                    .or_insert_with(|| v.trim().to_owned());
            }
        }
    }
    out
}

fn extract_vmlinux_kernel_release(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut archive = ZipArchive::new(BufReader::new(file)).ok()?;
    for idx in 0..archive.len() {
        let entry = archive.by_index(idx).ok()?;
        let lower = entry.name().ok()?.to_ascii_lowercase();
        if entry.is_dir() || !lower.contains("vmlinux") {
            continue;
        }
        let mut buf = Vec::new();
        if entry.take(64 * 1024 * 1024).read_to_end(&mut buf).is_ok()
            && let Some(release) = extract_kernel_release_from_bytes(&buf)
        {
            return Some(release);
        }
    }
    None
}

fn extract_elf_build_id(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 52 || &bytes[..4] != b"\x7fELF" {
        return None;
    }
    let class = bytes[4];
    let data = bytes[5];
    let le = data == 1;
    let rd16 = |off: usize| -> Option<u16> {
        let s: [u8; 2] = bytes.get(off..off + 2)?.try_into().ok()?;
        Some(if le {
            u16::from_le_bytes(s)
        } else {
            u16::from_be_bytes(s)
        })
    };
    let rd32 = |off: usize| -> Option<u32> {
        let s: [u8; 4] = bytes.get(off..off + 4)?.try_into().ok()?;
        Some(if le {
            u32::from_le_bytes(s)
        } else {
            u32::from_be_bytes(s)
        })
    };
    let rd64 = |off: usize| -> Option<u64> {
        let s: [u8; 8] = bytes.get(off..off + 8)?.try_into().ok()?;
        Some(if le {
            u64::from_le_bytes(s)
        } else {
            u64::from_be_bytes(s)
        })
    };
    let (phoff, phentsize, phnum) = match class {
        1 => (rd32(28)? as usize, rd16(42)? as usize, rd16(44)? as usize),
        2 if bytes.len() >= 64 => (rd64(32)? as usize, rd16(54)? as usize, rd16(56)? as usize),
        _ => return None,
    };
    for i in 0..phnum.min(64) {
        let off = phoff.checked_add(i.checked_mul(phentsize)?)?;
        if rd32(off)? != 4 {
            continue;
        }
        let (note_off, note_size) = if class == 1 {
            (rd32(off + 4)? as usize, rd32(off + 16)? as usize)
        } else {
            (rd64(off + 8)? as usize, rd64(off + 32)? as usize)
        };
        let end = note_off.checked_add(note_size)?.min(bytes.len());
        let mut cursor = note_off;
        while cursor + 12 <= end {
            let namesz = rd32(cursor)? as usize;
            let descsz = rd32(cursor + 4)? as usize;
            let ntype = rd32(cursor + 8)?;
            let name_start = cursor + 12;
            let name_end = name_start.checked_add(namesz)?;
            let name_aligned = name_start.checked_add((namesz + 3) & !3)?;
            let desc_end = name_aligned.checked_add(descsz)?;
            if desc_end > end {
                break;
            }
            if ntype == 3 && bytes.get(name_start..name_end) == Some(b"GNU\0") {
                let mut hex = String::with_capacity(descsz * 2);
                for b in &bytes[name_aligned..desc_end] {
                    use std::fmt::Write as _;
                    let _ = write!(&mut hex, "{b:02x}");
                }
                return Some(hex);
            }
            cursor = name_aligned.checked_add((descsz + 3) & !3)?;
        }
    }
    None
}

fn compare_symbols_build_ids(
    target_files_path: &Path,
    symbols_path: &Path,
) -> Option<Result<String, (String, String, String)>> {
    let preferred = [
        "libc.so",
        "liblog.so",
        "libm.so",
        "libcutils.so",
        "linker64",
    ];
    let mut tf_archive =
        ZipArchive::new(BufReader::new(File::open(target_files_path).ok()?)).ok()?;
    let mut sym_archive = ZipArchive::new(BufReader::new(File::open(symbols_path).ok()?)).ok()?;
    let mut sym_index: BTreeMap<String, usize> = BTreeMap::new();
    for i in 0..sym_archive.len() {
        if let Ok(entry) = sym_archive.by_index(i)
            && !entry.is_dir()
            && let Ok(name) = entry.name()
            && let Some(base) = name.rsplit('/').next()
            && preferred.contains(&base)
        {
            sym_index.entry(base.to_owned()).or_insert(i);
        }
    }
    if sym_index.is_empty() {
        return None;
    }
    for i in 0..tf_archive.len() {
        let base = {
            let Ok(entry) = tf_archive.by_index(i) else {
                continue;
            };
            if entry.is_dir() {
                continue;
            }
            let Ok(name) = entry.name() else {
                continue;
            };
            let Some(b) = name.rsplit('/').next() else {
                continue;
            };
            if !sym_index.contains_key(b) {
                continue;
            }
            b.to_owned()
        };
        let mut tf_bytes = Vec::new();
        if tf_archive
            .by_index(i)
            .ok()?
            .take(16 * 1024 * 1024)
            .read_to_end(&mut tf_bytes)
            .is_err()
        {
            continue;
        }
        let Some(tf_id) = extract_elf_build_id(&tf_bytes) else {
            continue;
        };
        let sym_idx = sym_index[&base];
        let mut sym_bytes = Vec::new();
        if sym_archive
            .by_index(sym_idx)
            .ok()?
            .take(16 * 1024 * 1024)
            .read_to_end(&mut sym_bytes)
            .is_err()
        {
            continue;
        }
        let Some(sym_id) = extract_elf_build_id(&sym_bytes) else {
            continue;
        };
        if tf_id != sym_id {
            return Some(Err((base, tf_id, sym_id)));
        }
        return Some(Ok(format!("{base}:{tf_id}")));
    }
    None
}

#[derive(serde::Deserialize)]
struct ManifestFileEntry {
    #[serde(default)]
    name: String,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    sha256: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum BuildManifestFiles {
    List(Vec<ManifestFileEntry>),
    Map(BTreeMap<String, ManifestFileEntry>),
}

#[derive(serde::Deserialize)]
struct BuildManifest {
    files: BuildManifestFiles,
}

fn verify_build_manifest(
    root: &Path,
    verify_hashes: bool,
    checks: &mut Vec<SelfTestCheck>,
    progress: &impl Fn(u8) -> Result<(), SelfTestError>,
) -> Result<(), SelfTestError> {
    let manifest_path = root.join("build-manifest.json");
    if !manifest_path.is_file() {
        return Ok(());
    }
    let text = match fs::read_to_string(&manifest_path) {
        Ok(text) => text,
        Err(err) => {
            checks.push(preflight_check(
                "warn",
                "preflight_manifest_invalid",
                [("detail", err.to_string())],
            ));
            return Ok(());
        }
    };
    let manifest: BuildManifest = match serde_json::from_str(&text) {
        Ok(m) => m,
        Err(err) => {
            checks.push(preflight_check(
                "warn",
                "preflight_manifest_invalid",
                [("detail", err.to_string())],
            ));
            return Ok(());
        }
    };
    let entries: Vec<(String, Option<u64>, Option<String>)> = match manifest.files {
        BuildManifestFiles::List(list) => list
            .into_iter()
            .filter(|e| !e.name.trim().is_empty())
            .map(|e| (e.name, e.size, e.sha256))
            .collect(),
        BuildManifestFiles::Map(map) => map
            .into_iter()
            .map(|(k, e)| (k, e.size, e.sha256))
            .collect(),
    };
    let mut mismatches = Vec::new();
    let mut checked = 0_usize;
    for (name, expected_size, expected_sha) in entries {
        checked += 1;
        let file_path = root.join(&name);
        let Ok(meta) = fs::metadata(&file_path) else {
            mismatches.push(format!("{name}: missing"));
            continue;
        };
        if let Some(exp) = expected_size
            && meta.len() != exp
        {
            mismatches.push(format!("{name}: size {} != {exp}", meta.len()));
            continue;
        }
        if verify_hashes
            && let Some(exp_sha) = expected_sha
            && !exp_sha.trim().is_empty()
        {
            match sha256_file(&file_path, progress)? {
                Some(actual) if actual.eq_ignore_ascii_case(exp_sha.trim()) => {}
                Some(actual) => {
                    mismatches.push(format!(
                        "{name}: sha256 {} != {}",
                        &actual[..actual.len().min(12)],
                        &exp_sha.trim()[..exp_sha.trim().len().min(12)]
                    ));
                }
                None => mismatches.push(format!("{name}: hash unreadable")),
            }
        }
    }
    if mismatches.is_empty() {
        checks.push(preflight_check(
            "pass",
            "preflight_manifest_verified",
            [("count", checked.to_string())],
        ));
    } else {
        checks.push(preflight_check(
            "error",
            "preflight_manifest_mismatch",
            [("detail", mismatches.join(" | "))],
        ));
    }
    Ok(())
}

fn inspect_zip_central_dir(path: &Path) -> Result<usize, String> {
    inspect_file_magic(path, true, "zip")?;
    let file = match File::open(path) {
        Ok(file) => file,
        Err(err)
            if cfg!(windows)
                && is_unc_path(path)
                && err.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            return crate::smb_worker::zip_inspect(path, false, false).map(|r| r.entry_count);
        }
        Err(err) => return Err(err.to_string()),
    };
    let archive = ZipArchive::new(BufReader::new(file)).map_err(|e| e.to_string())?;
    Ok(archive.len())
}

fn detect_platform_hint(
    files: &[PathBuf],
    fields: &BTreeMap<String, String>,
    props: &BTreeMap<String, String>,
) -> String {
    let soc = fields
        .get("soc_vendor")
        .map(String::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if soc.contains("qualcomm") || soc.contains("qcom") {
        return "qualcomm".into();
    }
    if soc.contains("unisoc") || soc.contains("sprd") {
        return "unisoc".to_owned();
    }
    if soc.contains("mediatek") || soc.contains("mtk") {
        return "mtk".to_owned();
    }
    let board = props
        .get("ro.board.platform")
        .map(String::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if board.starts_with("ums") || board.starts_with("ud") || board.contains("sprd") {
        return "unisoc".to_owned();
    }
    if board.starts_with("mt") {
        return "mtk".to_owned();
    }
    for p in files {
        let lower = p
            .file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if lower.ends_with(".pac") || lower.starts_with("ums") || lower.contains("unisoc") {
            return "unisoc".to_owned();
        }
        if lower.contains("scatter") {
            return "mtk".to_owned();
        }
    }
    "unknown".to_owned()
}

#[allow(clippy::too_many_arguments)]
fn evaluate_directory_deliverables(
    root: &Path,
    files: &[PathBuf],
    known_sizes: &BTreeMap<PathBuf, u64>,
    platform_hint: &str,
    prop_map: &BTreeMap<String, String>,
    kernel_release: Option<&str>,
    target_files_error: Option<&(String, String)>,
    target_files_zip_entries: Option<usize>,
    verify_integrity: bool,
    deliverables: &mut Vec<ReleaseDeliverable>,
    checks: &mut Vec<SelfTestCheck>,
    progress: &impl Fn(u8) -> Result<(), SelfTestError>,
    on_deliverable: &impl Fn(PreflightProgressEvent),
) -> Result<(), SelfTestError> {
    #[cfg(feature = "perf-tracing")]
    let _span = tracing::info_span!(
        "preflight.evaluate_directory_deliverables",
        file_count = files.len(),
        platform_hint
    )
    .entered();
    let mut by_role: BTreeMap<&'static str, PathBuf> = BTreeMap::new();
    for p in files {
        if let Some(role) = classify_file_role(p) {
            if by_role.contains_key(role) {
                checks.push(preflight_check(
                    "error",
                    "preflight_duplicate_role",
                    [("role", role.into())],
                ));
            }
            by_role.entry(role).or_insert_with(|| p.clone());
        }
    }
    if !by_role.contains_key("user_package") {
        for p in files {
            if classify_file_role(p).is_none() && is_fallback_user_zip(p) {
                if by_role.contains_key("user_package") {
                    checks.push(preflight_check(
                        "error",
                        "preflight_duplicate_role",
                        [("role", "user_package".into())],
                    ));
                }
                by_role.entry("user_package").or_insert_with(|| p.clone());
            }
        }
    }

    let required_roles: Vec<&'static str> = if platform_hint == "unisoc" {
        vec![
            "user_package",
            "target_files",
            "symbols",
            "ota_package",
            "vmlinux",
            "vendor_boot_debug",
        ]
    } else {
        vec!["user_package", "target_files", "symbols"]
    };

    let all_roles = [
        "user_package",
        "target_files",
        "symbols",
        "ota_package",
        "vmlinux",
        "vendor_boot_debug",
        "vendor_boot",
    ];

    let mut date_tokens: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let total_checklist = CHECKLIST_ROLES.len() as u32;
    let mut completed_checklist = 0_u32;

    for role in all_roles {
        progress(0)?;
        let is_checklist_role = CHECKLIST_ROLES.contains(&role);
        let is_required = required_roles.contains(&role);
        if let Some(path) = by_role.get(role) {
            let size_opt = known_sizes
                .get(path)
                .copied()
                .or_else(|| fs::metadata(path).ok().map(|m| m.len()));
            let size = size_opt.unwrap_or(0);
            let file_name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if is_checklist_role {
                let percent = ((completed_checklist * 100) / total_checklist).clamp(15, 95) as u8;
                on_deliverable(PreflightProgressEvent {
                    role: role.to_owned(),
                    status: "checking".to_owned(),
                    file_name: file_name.clone(),
                    detail: String::new(),
                    completed: completed_checklist,
                    total: total_checklist,
                    percent,
                    run_id: None,
                });
            }
            let is_zip = file_name.to_ascii_lowercase().ends_with(".zip");
            let is_symbols_dir =
                role == "symbols" && !is_zip && file_name.eq_ignore_ascii_case("symbols");
            let (status, detail, zip_entries) = if role == "target_files"
                && let Some((err_file, err_detail)) = target_files_error
                && err_file == &file_name
            {
                ("corrupt".to_owned(), err_detail.clone(), None)
            } else if is_symbols_dir {
                ("ok".to_owned(), "directory".to_owned(), None)
            } else if size_opt == Some(0) {
                ("corrupt".to_owned(), "0 bytes".to_owned(), None)
            } else if let Err(err) = inspect_file_magic(path, is_zip, role) {
                ("corrupt".to_owned(), err, None)
            } else if role == "target_files"
                && let Some(count) = target_files_zip_entries
            {
                if count == 0 {
                    ("corrupt".into(), "empty archive".into(), Some(0))
                } else if verify_integrity {
                    match verify_zip_crc32(path, progress) {
                        Ok(()) => (
                            "ok".to_owned(),
                            format!("{count} entries (crc ok)"),
                            Some(count),
                        ),
                        Err(err) => ("corrupt".to_owned(), err, None),
                    }
                } else {
                    ("ok".to_owned(), format!("{count} entries"), Some(count))
                }
            } else if is_zip {
                match inspect_zip_central_dir(path) {
                    Ok(0) => ("corrupt".into(), "empty archive".into(), Some(0)),
                    Ok(count) if verify_integrity => match verify_zip_crc32(path, progress) {
                        Ok(()) => (
                            "ok".to_owned(),
                            format!("{count} entries (crc ok)"),
                            Some(count),
                        ),
                        Err(err) => ("corrupt".to_owned(), err, None),
                    },
                    Ok(count) => ("ok".to_owned(), format!("{count} entries"), Some(count)),
                    Err(err) => ("corrupt".to_owned(), err, None),
                }
            } else {
                ("ok".to_owned(), format!("{size} bytes"), None)
            };
            if status == "corrupt"
                && !checks.iter().any(|c| {
                    c.code == "preflight_archive_corrupt"
                        && c.params.get("file") == Some(&file_name)
                })
            {
                checks.push(preflight_check(
                    "error",
                    "preflight_archive_corrupt",
                    [("file", file_name.clone()), ("detail", detail.clone())],
                ));
            }
            if matches!(
                role,
                "user_package" | "target_files" | "symbols" | "vmlinux" | "ota_package"
            ) && let Some(token) = extract_date_stamp(&file_name)
            {
                date_tokens
                    .entry(token)
                    .or_default()
                    .push(file_name.clone());
            }
            if is_checklist_role {
                completed_checklist += 1;
                let percent = ((completed_checklist * 100) / total_checklist).min(100) as u8;
                on_deliverable(PreflightProgressEvent {
                    role: role.to_owned(),
                    status: status.clone(),
                    file_name: file_name.clone(),
                    detail: detail.clone(),
                    completed: completed_checklist,
                    total: total_checklist,
                    percent,
                    run_id: None,
                });
            }
            deliverables.push(ReleaseDeliverable {
                role: role.to_owned(),
                status,
                file_name,
                size_bytes: size,
                zip_entries,
                detail,
            });
        } else if is_required {
            checks.push(preflight_check(
                "error",
                "preflight_deliverable_missing",
                [("role", role.to_owned())],
            ));
            if is_checklist_role {
                completed_checklist += 1;
                let percent = ((completed_checklist * 100) / total_checklist).min(100) as u8;
                on_deliverable(PreflightProgressEvent {
                    role: role.to_owned(),
                    status: "missing".to_owned(),
                    file_name: String::new(),
                    detail: "missing".to_owned(),
                    completed: completed_checklist,
                    total: total_checklist,
                    percent,
                    run_id: None,
                });
            }
            deliverables.push(ReleaseDeliverable {
                role: role.to_owned(),
                status: "missing".to_owned(),
                file_name: String::new(),
                size_bytes: 0,
                zip_entries: None,
                detail: "missing".to_owned(),
            });
        } else if is_checklist_role {
            completed_checklist += 1;
            let percent = ((completed_checklist * 100) / total_checklist).min(100) as u8;
            on_deliverable(PreflightProgressEvent {
                role: role.to_owned(),
                status: "optional_missing".to_owned(),
                file_name: String::new(),
                detail: String::new(),
                completed: completed_checklist,
                total: total_checklist,
                percent,
                run_id: None,
            });
        }
    }

    if date_tokens.len() > 1 {
        let summary = date_tokens
            .iter()
            .map(|(tok, names)| format!("{tok}: {}", names.join(", ")))
            .collect::<Vec<_>>()
            .join(" | ");
        checks.push(preflight_check(
            "warn",
            "preflight_version_mismatch",
            [("detail", summary)],
        ));
    }

    if let (Some(dbg_path), Some(rel_path)) =
        (by_role.get("vendor_boot_debug"), by_role.get("vendor_boot"))
    {
        let hashes = (
            sha256_file(dbg_path, progress)?,
            sha256_file(rel_path, progress)?,
        );
        if let (Some(h_dbg), Some(h_rel)) = hashes {
            if h_dbg == h_rel {
                checks.push(preflight_check(
                    "error",
                    "preflight_vendor_boot_debug_identical",
                    [("sha256", h_dbg[..12].to_owned())],
                ));
            } else {
                checks.push(preflight_check(
                    "pass",
                    "preflight_vendor_boot_debug_distinct",
                    [],
                ));
            }
        } else {
            checks.push(preflight_check("warn", "preflight_hash_unavailable", []));
        }
        if let (Some(hdr_dbg), Some(hdr_rel)) = (
            read_vendor_boot_header(dbg_path),
            read_vendor_boot_header(rel_path),
        ) && hdr_dbg != hdr_rel
        {
            checks.push(preflight_check(
                "error",
                "preflight_vendor_boot_header_mismatch",
                [
                    ("debug", format!("v{}/p{}", hdr_dbg.0, hdr_dbg.1)),
                    ("release", format!("v{}/p{}", hdr_rel.0, hdr_rel.1)),
                ],
            ));
        }
    }
    if by_role.contains_key("vendor_boot_debug") && !by_role.contains_key("vendor_boot") {
        checks.push(preflight_check("warn", "preflight_hash_unavailable", []));
    }
    if let Some(user_path) = by_role.get("user_package")
        && user_path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        let user_props = read_user_package_props(user_path);
        let tf_fp = prop_map
            .get("ro.build.fingerprint")
            .or_else(|| prop_map.get("ro.system.build.fingerprint"))
            .map(|v| v.trim())
            .unwrap_or("");
        let tf_ts = prop_map
            .get("ro.build.date.utc")
            .map(|v| v.trim())
            .unwrap_or("");
        let user_fp = user_props
            .get("ro.build.fingerprint")
            .or_else(|| user_props.get("ro.system.build.fingerprint"))
            .map(|v| v.trim())
            .unwrap_or("");
        let user_ts = user_props
            .get("ro.build.date.utc")
            .map(|v| v.trim())
            .unwrap_or("");
        let fp_mismatch = !tf_fp.is_empty() && !user_fp.is_empty() && tf_fp != user_fp;
        let ts_mismatch = !tf_ts.is_empty() && !user_ts.is_empty() && tf_ts != user_ts;
        if fp_mismatch || ts_mismatch {
            checks.push(preflight_check(
                "error",
                "preflight_user_package_metadata_mismatch",
                [
                    ("user_build", user_fp.to_owned()),
                    ("target_build", tf_fp.to_owned()),
                ],
            ));
        } else if !tf_fp.is_empty() && !user_fp.is_empty() {
            checks.push(preflight_check(
                "pass",
                "preflight_user_package_metadata_match",
                [("build", tf_fp.to_owned())],
            ));
        }
    }
    if let (Some(vmlinux_path), Some(tf_kernel)) = (by_role.get("vmlinux"), kernel_release)
        && !tf_kernel.trim().is_empty()
        && let Some(vm_kernel) = extract_vmlinux_kernel_release(vmlinux_path)
    {
        if vm_kernel.trim() != tf_kernel.trim() {
            checks.push(preflight_check(
                "error",
                "preflight_vmlinux_kernel_mismatch",
                [
                    ("vmlinux_kernel", vm_kernel),
                    ("target_kernel", tf_kernel.to_owned()),
                ],
            ));
        } else {
            checks.push(preflight_check(
                "pass",
                "preflight_vmlinux_kernel_match",
                [("kernel", tf_kernel.to_owned())],
            ));
        }
    }
    if let (Some(tf_path), Some(sym_path)) = (by_role.get("target_files"), by_role.get("symbols")) {
        match compare_symbols_build_ids(tf_path, sym_path) {
            Some(Ok(detail)) => {
                checks.push(preflight_check(
                    "pass",
                    "preflight_symbols_build_id_match",
                    [("detail", detail)],
                ));
            }
            Some(Err((file, target_id, sym_id))) => {
                checks.push(preflight_check(
                    "error",
                    "preflight_symbols_build_id_mismatch",
                    [
                        ("file", file),
                        ("target_id", target_id),
                        ("symbols_id", sym_id),
                    ],
                ));
            }
            None => {}
        }
    }
    verify_build_manifest(root, verify_integrity, checks, progress)?;
    if let Some(ota_path) = by_role.get("ota_package") {
        let meta = read_ota_metadata(ota_path).unwrap_or_default();
        let tf_fp = prop_map
            .get("ro.build.fingerprint")
            .or_else(|| prop_map.get("ro.system.build.fingerprint"))
            .map(|v| v.trim())
            .unwrap_or("");
        let tf_ts = prop_map
            .get("ro.build.date.utc")
            .map(|v| v.trim())
            .unwrap_or("");
        let ota_fp = meta.get("post-build").map(String::as_str).unwrap_or("");
        let ota_ts = meta.get("post-timestamp").map(String::as_str).unwrap_or("");
        let fp_mismatch = !tf_fp.is_empty() && !ota_fp.is_empty() && tf_fp != ota_fp;
        let ts_mismatch = !tf_ts.is_empty() && !ota_ts.is_empty() && tf_ts != ota_ts;
        if fp_mismatch || ts_mismatch {
            checks.push(preflight_check(
                "error",
                "preflight_ota_metadata_mismatch",
                [
                    ("ota_build", ota_fp.to_owned()),
                    ("target_build", tf_fp.to_owned()),
                    ("ota_ts", ota_ts.to_owned()),
                    ("target_ts", tf_ts.to_owned()),
                ],
            ));
        } else if [ota_fp, tf_fp, ota_ts, tf_ts].iter().all(|s| !s.is_empty()) {
            checks.push(preflight_check(
                "pass",
                "preflight_ota_metadata_match",
                [("build", tf_fp.to_owned())],
            ));
        } else {
            checks.push(preflight_check("warn", "preflight_ota_incomplete", []));
        }
    }
    Ok(())
}

fn extract_date_stamp(name: &str) -> Option<String> {
    let re = Regex::new(r"(20\d{6})(?:\d{2,4})?").ok()?;
    re.captures(name)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_owned())
}

fn sha256_file(
    path: &Path,
    progress: &impl Fn(u8) -> Result<(), SelfTestError>,
) -> Result<Option<String>, SelfTestError> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(err)
            if cfg!(windows)
                && is_unc_path(path)
                && err.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            return Ok(crate::smb_worker::sha256(path).ok().map(|r| r.sha256));
        }
        Err(_) => return Ok(None),
    };

    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        progress(0)?;
        let n = match file.read(&mut buf) {
            Ok(n) => n,
            Err(_) => return Ok(None),
        };
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(Some(hex))
}

fn read_ota_metadata(path: &Path) -> Result<BTreeMap<String, String>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(err)
            if cfg!(windows)
                && is_unc_path(path)
                && err.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            return crate::smb_worker::zip_inspect(path, true, false).map(|r| r.props);
        }
        Err(err) => return Err(err.to_string()),
    };
    let mut archive = ZipArchive::new(BufReader::new(file)).map_err(|e| e.to_string())?;
    let entry = archive
        .by_name("META-INF/com/android/metadata")
        .map_err(|e| e.to_string())?;
    if entry.size() > 1024 * 1024 {
        return Err("metadata too large".into());
    }
    let mut text = String::new();
    entry
        .take(1024 * 1024)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    let mut out = BTreeMap::new();
    for line in text.lines() {
        if let Some((k, v)) = line.split_once('=') {
            let k = k.trim();
            let v = v.trim();
            if !k.is_empty() && !v.is_empty() {
                out.insert(k.to_owned(), v.to_owned());
            }
        }
    }
    Ok(out)
}

struct ExtractedTargetFiles {
    props: BTreeMap<String, String>,
    kernel_release: Option<String>,
    vintf_level: Option<String>,
    features: Vec<String>,
    packages: Vec<String>,
    apex_count: usize,
    zip_entries: usize,
}

fn extract_target_files_metadata(
    path: &Path,
    progress: &impl Fn(u8) -> Result<(), SelfTestError>,
) -> Result<ExtractedTargetFiles, SelfTestError> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(err)
            if cfg!(windows)
                && is_unc_path(path)
                && err.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            let inspected = crate::smb_worker::zip_inspect(path, true, false).map_err(|e| {
                SelfTestError::with_message(
                    "archive_open_failed",
                    format!("{}: {e}", path.display()),
                )
            })?;
            if inspected.entry_count == 0 {
                return Err(SelfTestError::with_message(
                    "archive_corrupt",
                    "empty archive",
                ));
            }
            return Ok(ExtractedTargetFiles {
                props: inspected.props,
                kernel_release: None,
                vintf_level: None,
                features: Vec::new(),
                packages: Vec::new(),
                apex_count: 0,
                zip_entries: inspected.entry_count,
            });
        }
        Err(err) => {
            return Err(SelfTestError::with_message(
                "archive_open_failed",
                format!("{}: {err}", path.display()),
            ));
        }
    };
    let mut archive = ZipArchive::new(BufReader::new(file)).map_err(|err| {
        SelfTestError::with_message("archive_corrupt", format!("{}: {err}", path.display()))
    })?;

    if archive.is_empty() {
        return Err(SelfTestError::with_message(
            "archive_corrupt",
            "empty archive",
        ));
    }
    let names: Vec<String> = archive
        .file_names()
        .map(|name| name.map(|v| v.into_owned()))
        .collect::<Result<_, _>>()
        .map_err(|err| SelfTestError::with_message("archive_corrupt", err.to_string()))?;

    let prop_paths = [
        "INIT_BOOT/RAMDISK/prop.default",
        "INIT_BOOT/RAMDISK/system/etc/ramdisk/build.prop",
        "BOOT/RAMDISK/prop.default",
        "ODM/etc/build.prop",
        "ODM/build.prop",
        "VENDOR/build.prop",
        "VENDOR/etc/build.prop",
        "PRODUCT/etc/build.prop",
        "PRODUCT/build.prop",
        "SYSTEM_EXT/etc/build.prop",
        "SYSTEM_EXT/build.prop",
        "SYSTEM/etc/build.prop",
        "SYSTEM/build.prop",
    ];
    let mut props = BTreeMap::new();
    for candidate in prop_paths {
        if let Some(exact) = find_zip_entry_ci(&names, candidate)
            && let Some(text) = read_zip_text_limited(&mut archive, &exact, 1024 * 1024)
        {
            parse_build_prop_into(&text, &mut props);
        }
    }

    for field in ["brand", "device", "manufacturer", "model", "name"] {
        let key = format!("ro.product.{field}");
        if !props.contains_key(&key) {
            let order = props
                .get("ro.product.property_source_order")
                .map_or("product,odm,vendor,system_ext,system", String::as_str);
            if let Some(value) = order.split(',').find_map(|part| {
                props
                    .get(&format!("ro.product.{}.{field}", part.trim()))
                    .cloned()
            }) {
                props.insert(key, value);
            }
        }
    }

    let mut vintf_level = None;
    for candidate in [
        "VENDOR/etc/vintf/manifest.xml",
        "ODM/etc/vintf/manifest.xml",
    ] {
        if let Some(exact) = find_zip_entry_ci(&names, candidate)
            && let Some(xml) = read_zip_text_limited(&mut archive, &exact, 1024 * 1024)
            && let Some(level) = parse_vintf_target_level(&xml)
        {
            vintf_level = Some(level);
            break;
        }
    }

    let mut kernel_release = None;
    for candidate in ["BOOT/kernel", "IMAGES/boot.img", "PREBUILT_IMAGES/boot.img"] {
        if let Some(exact) = find_zip_entry_ci(&names, candidate)
            && let Some(ver) = extract_kernel_release_from_zip_entry(&mut archive, &exact)
        {
            kernel_release = Some(ver);
            break;
        }
    }

    let mut unavailable = BTreeSet::new();
    let mut feature_set = BTreeSet::new();
    let mut pkg_set = BTreeSet::new();
    let mut apex_set = BTreeSet::new();

    for entry_name in &names {
        progress(0)?;
        let lower = entry_name.to_ascii_lowercase();
        if lower.ends_with(".xml")
            && (lower.contains("/etc/permissions/") || lower.contains("/etc/sysconfig/"))
            && let Some(xml) = read_zip_text_limited(&mut archive, entry_name, 512 * 1024)
        {
            use quick_xml::{Reader, events::Event};
            let mut reader = Reader::from_str(&xml);
            while let Ok(event) = reader.read_event() {
                match event {
                    Event::Start(node) | Event::Empty(node)
                        if matches!(node.name().as_ref(), "feature" | "unavailable-feature") =>
                    {
                        if let Ok(Some(attr)) = node.try_get_attribute("name")
                            && let Ok(name) =
                                attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            && !name.trim().is_empty()
                        {
                            let set = if node.name().as_ref() == "feature" {
                                &mut feature_set
                            } else {
                                &mut unavailable
                            };
                            set.insert(name.trim().to_owned());
                        }
                    }
                    Event::Eof => break,
                    _ => {}
                }
            }
        }
        if lower.ends_with(".apk")
            && let Some(app_id) = extract_preloaded_apk_id(entry_name)
        {
            pkg_set.insert(app_id);
        }
        if (lower.ends_with(".apex") || lower.ends_with(".capex"))
            && lower.contains("/apex/")
            && let Some(fname) = entry_name.rsplit('/').next()
        {
            apex_set.insert(fname.to_owned());
        }
    }

    feature_set.retain(|name| !unavailable.contains(name));
    Ok(ExtractedTargetFiles {
        props,
        kernel_release,
        vintf_level,
        features: feature_set.into_iter().collect(),
        packages: pkg_set.into_iter().collect(),
        apex_count: apex_set.len(),
        zip_entries: names.len(),
    })
}

fn find_zip_entry_ci(names: &[String], target: &str) -> Option<String> {
    names
        .iter()
        .find(|n| n.eq_ignore_ascii_case(target))
        .cloned()
}

fn read_zip_text_limited(
    archive: &mut ZipArchive<BufReader<File>>,
    name: &str,
    limit: usize,
) -> Option<String> {
    let entry = archive.by_name(name).ok()?;
    if entry.size() > limit as u64 {
        return None;
    }
    let mut buf = Vec::new();
    entry.take(limit as u64).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn parse_build_prop_into(raw: &str, out: &mut BTreeMap<String, String>) {
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim();
            let val = v.trim();
            if !key.is_empty() && !val.is_empty() {
                out.insert(key.to_owned(), val.to_owned());
            }
        }
    }
}

pub fn extract_kernel_release_from_bytes(bytes: &[u8]) -> Option<String> {
    scan_kernel_release(bytes, true)
}

fn scan_kernel_release(bytes: &[u8], eof: bool) -> Option<String> {
    let needle = b"Linux version ";
    let mut offset = 0usize;
    while let Some(pos) = find_subsequence(&bytes[offset..], needle) {
        let start = offset + pos + needle.len();
        let rest = &bytes[start..];
        let end = rest
            .iter()
            .position(|b| *b == b' ' || *b == b'\t' || *b == b'\n' || *b == b'\r' || *b == 0)
            .or_else(|| eof.then_some(rest.len()))?;
        if (4..=128).contains(&end)
            && let Ok(candidate) = std::str::from_utf8(&rest[..end])
            && candidate.chars().next().is_some_and(|c| c.is_ascii_digit())
            && candidate.contains('.')
        {
            return Some(candidate.to_owned());
        }
        offset = start;
    }
    None
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn extract_kernel_release_from_zip_entry(
    archive: &mut ZipArchive<BufReader<File>>,
    name: &str,
) -> Option<String> {
    let entry = archive.by_name(name).ok()?;
    let size = entry.size();
    let mut reader = entry.take(64 * 1024 * 1024);
    let mut consumed = 0;
    let mut carry = Vec::new();
    let mut chunk = vec![0u8; 512 * 1024];
    loop {
        let n = reader.read(&mut chunk).ok()?;
        if n == 0 {
            break;
        }
        carry.extend_from_slice(&chunk[..n]);
        consumed += n as u64;
        if let Some(found) = scan_kernel_release(&carry, consumed == size) {
            return Some(found);
        }
        if carry.len() > 256 {
            let keep_from = carry.len() - 256;
            carry.drain(..keep_from);
        }
    }
    None
}

fn extract_preloaded_apk_id(entry_name: &str) -> Option<String> {
    let parts: Vec<&str> = entry_name.split('/').collect();
    if parts.len() < 3 {
        return None;
    }
    let part_upper = parts[0].to_ascii_uppercase();
    if !matches!(
        part_upper.as_str(),
        "SYSTEM" | "VENDOR" | "PRODUCT" | "ODM" | "SYSTEM_EXT"
    ) {
        return None;
    }
    let bucket = parts[1].to_ascii_lowercase();
    if bucket != "app" && bucket != "priv-app" {
        return None;
    }
    let app = if parts.len() == 3 {
        parts[2].rsplit_once('.')?.0
    } else {
        parts[2]
    };
    Some(format!("{part_upper}/{bucket}/{app}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        for (name, data) in entries {
            writer.start_file(*name, opts).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn regular_non_zip_files_cannot_be_preflighted() {
        let root = std::env::temp_dir().join(format!("release-check-{}.v1", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        assert!(validate_release_source(&root).unwrap());
        let file = root.join("demo.txt");
        write_zip(&file, &[("payload", b"demo")]);
        let err = self_test_preflight_release(
            PreflightInput {
                path: file.to_string_lossy().into_owned(),
                ..Default::default()
            },
            |_| Ok(()),
        )
        .unwrap_err();
        assert_eq!(err.code, "invalid_release_source");
        let zip = root.join("demo.ZIP");
        fs::rename(file, &zip).unwrap();
        assert!(!validate_release_source(&zip).unwrap());
        fs::remove_file(zip).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn only_complete_user_tokens_match() {
        for name in [
            "demo-userdebug.zip",
            "test_username.zip",
            "debuguser_1.zip",
            "userdebug.zip",
        ] {
            assert_eq!(classify_file_role(Path::new(name)), None);
        }
        for name in ["demo-USER.zip", "test_user_20261217.zip", "user.zip"] {
            assert_eq!(classify_file_role(Path::new(name)), Some("user_package"));
        }
    }

    #[test]
    fn kernel_release_waits_for_delimiter_or_real_eof() {
        let text = b"Linux version 6.1.58-android14-2-gabc";
        for end in 0..=text.len() {
            assert_eq!(scan_kernel_release(&text[..end], false), None);
        }
        assert_eq!(
            scan_kernel_release(text, true).as_deref(),
            Some("6.1.58-android14-2-gabc")
        );
        let path = std::env::temp_dir().join(format!("kernel-split-{}.zip", std::process::id()));
        let mut bytes = vec![0; 512 * 1024 - b"Linux version 6.1.5".len()];
        bytes.extend_from_slice(text);
        bytes.push(0);
        write_zip(&path, &[("BOOT/kernel", &bytes)]);
        let mut zip = ZipArchive::new(BufReader::new(File::open(&path).unwrap())).unwrap();
        assert_eq!(
            extract_kernel_release_from_zip_entry(&mut zip, "BOOT/kernel").as_deref(),
            Some("6.1.58-android14-2-gabc")
        );
        drop(zip);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn extracts_kernel_release_from_raw_image_bytes() {
        let mut blob = vec![0u8; 64];
        blob.extend_from_slice(
            b"Linux version 5.15.206-android13-8-00017-g91eb7ccd3875-ab15936213 (build@host)\0",
        );
        assert_eq!(
            extract_kernel_release_from_bytes(&blob).as_deref(),
            Some("5.15.206-android13-8-00017-g91eb7ccd3875-ab15936213")
        );
    }

    #[test]
    fn preflight_directory_detects_deliverables_ota_mismatch_and_identical_vendor_boot() {
        let _store = super::super::storage::test_storage("preflight_dir");
        let dir = std::env::temp_dir().join(format!("spm_preflight_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let fp = "DEMO/ABC101/ABC101:15/AP3A.240905.015.A2/161:user/release-keys";
        write_zip(
            &dir.join("ABC101-target_files-20261215.zip"),
            &[
                (
                    "SYSTEM/build.prop",
                    format!(
                        "ro.build.display.id=ABC101_V12\n\
                         ro.build.type=user\n\
                         ro.build.tags=release-keys\n\
                         ro.build.version.release=15\n\
                         ro.build.version.sdk=35\n\
                         ro.build.version.security_patch=2026-11-05\n\
                         ro.build.fingerprint={fp}\n\
                         ro.build.date.utc=1797300000\n\
                         ro.com.google.gmsversion=15_202611\n\
                         ro.product.model=DEMO ABC101\n"
                    )
                    .as_bytes(),
                ),
                (
                    "VENDOR/build.prop",
                    b"ro.product.first_api_level=35\nro.board.api_level=35\nro.board.platform=ums9621\n",
                ),
                (
                    "VENDOR/etc/vintf/manifest.xml",
                    br#"<manifest version="1.0" type="device" target-level="8"></manifest>"#,
                ),
                (
                    "BOOT/kernel",
                    b"\x00\x00Linux version 5.15.206-android13-8-g12345-ab999 (gcc)\x00",
                ),
                (
                    "SYSTEM/etc/permissions/handheld_core_hardware.xml",
                    br#"<permissions><feature name="android.hardware.wifi" /></permissions>"#,
                ),
                ("SYSTEM/priv-app/GmsCore/GmsCore.apk", b"apk"),
            ],
        );
        write_zip(
            &dir.join("ABC101_20261215_user.zip"),
            &[("readme.txt", b"ok")],
        );
        write_zip(
            &dir.join("ABC101_20261215_symbols.zip"),
            &[("sym.txt", b"ok")],
        );
        write_zip(&dir.join("vmlinux_20261215.zip"), &[("vmlinux", b"ok")]);
        write_zip(
            &dir.join("ABC101-ota-20261215.zip"),
            &[(
                "META-INF/com/android/metadata",
                b"post-build=DEMO/ABC101/ABC101:15/AP3A.240905.015.A2/999:user/release-keys\npost-timestamp=1797300000\n",
            )],
        );
        fs::write(dir.join("vendor_boot.img"), b"same-image-bytes").unwrap();
        fs::write(dir.join("vendor_boot-debug.img"), b"same-image-bytes").unwrap();

        let record = self_test_preflight_release(
            PreflightInput {
                path: dir.to_string_lossy().into_owned(),
                test_type: Some("IR".into()),
                patch_reference: Some("2026-12-17".into()),
                ..Default::default()
            },
            |_| Ok(()),
        )
        .unwrap();
        let report = record.preflight.as_ref().unwrap();
        assert_eq!(report.platform_hint, "unisoc");
        assert_eq!(
            record.fields.get("kernel").map(String::as_str),
            Some("5.15.206-android13-8-g12345-ab999")
        );
        assert_eq!(
            record.fields.get("vintf_fcm").map(String::as_str),
            Some("8")
        );
        assert!(
            record
                .features
                .contains(&"android.hardware.wifi".to_owned())
        );
        assert!(
            record
                .packages
                .contains(&"SYSTEM/priv-app/GmsCore".to_owned())
        );
        assert!(
            report
                .checks
                .iter()
                .any(|c| c.code == "preflight_vendor_boot_debug_identical" && c.level == "error")
        );
        assert!(
            report
                .checks
                .iter()
                .any(|c| c.code == "preflight_ota_metadata_mismatch" && c.level == "error")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prescan_lists_candidates_without_opening_zips_and_handles_single_zip() {
        let dir = std::env::temp_dir().join(format!(
            "spm-prescan-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("DEMO-A1-user.pac"), b"pac-bytes").unwrap();
        fs::write(dir.join("DEMO-A1-V12-target_files.zip"), b"not-a-zip-yet").unwrap();
        fs::write(dir.join("DEMO-A1-V11-target_files.zip"), b"not-a-zip-yet").unwrap();
        fs::write(dir.join("DEMO-A1-symbols.zip"), b"symbols-bytes").unwrap();

        let scan = self_test_prescan_release(dir.to_str().unwrap(), || false).unwrap();
        assert_eq!(scan.source_kind, "directory");
        assert_eq!(scan.platform_hint, "unisoc");
        assert_eq!(scan.deliverables.len(), 6);
        let tf = scan
            .deliverables
            .iter()
            .find(|d| d.role == "target_files")
            .unwrap();
        assert_eq!(tf.candidates.len(), 2);
        assert_eq!(tf.candidates[0].file_name, "DEMO-A1-V12-target_files.zip");
        assert_eq!(tf.candidates[1].file_name, "DEMO-A1-V11-target_files.zip");

        let single = self_test_prescan_release(
            dir.join("DEMO-A1-V12-target_files.zip").to_str().unwrap(),
            || false,
        )
        .unwrap();
        assert_eq!(single.source_kind, "target_files_zip");
        let single_tf = single
            .deliverables
            .iter()
            .find(|d| d.role == "target_files")
            .unwrap();
        assert_eq!(single_tf.candidates.len(), 1);
        assert_eq!(single_tf.requirement, "required");

        let cancelled = self_test_prescan_release(dir.to_str().unwrap(), || true).unwrap_err();
        assert_eq!(cancelled.code, "cancelled");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prescan_keeps_ascending_order_for_non_target_duplicates_and_corrupt_target_emits_corrupt() {
        let _store = super::super::storage::test_storage("preflight_order");
        let dir = std::env::temp_dir().join(format!(
            "spm-prescan-order-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("A-user.zip"), b"not-a-zip-a").unwrap();
        fs::write(dir.join("Z-user.zip"), b"not-a-zip-z").unwrap();
        fs::write(dir.join("DEMO-target_files.zip"), b"not-a-zip").unwrap();
        fs::write(dir.join("DEMO-symbols.zip"), b"not-a-zip").unwrap();

        let scan = self_test_prescan_release(dir.to_str().unwrap(), || false).unwrap();
        let user = scan
            .deliverables
            .iter()
            .find(|d| d.role == "user_package")
            .unwrap();
        assert_eq!(user.candidates[0].file_name, "A-user.zip");
        assert_eq!(user.candidates[1].file_name, "Z-user.zip");

        let events = std::cell::RefCell::new(Vec::new());
        let record = self_test_preflight_release_with_events(
            PreflightInput {
                path: dir.to_string_lossy().into_owned(),
                target_file: None,
                note: None,
                name: None,
                test_type: None,
                model_code: None,
                ota_version: None,
                patch_reference: None,
                patch_valid_days: None,
                baseline_id: None,
                verify_integrity: None,
            },
            |_| Ok(()),
            |evt| events.borrow_mut().push(evt),
        )
        .unwrap();
        let events = events.into_inner();
        let tf_events: Vec<_> = events
            .iter()
            .filter(|e| e.role == "target_files" && e.status != "checking")
            .collect();
        assert!(!tf_events.is_empty());
        assert!(tf_events.iter().all(|e| e.status == "corrupt"));
        let report = record.preflight.unwrap();
        let user_item = report
            .deliverables
            .iter()
            .find(|d| d.role == "user_package")
            .unwrap();
        assert_eq!(user_item.file_name, "A-user.zip");

        let single_events = std::cell::RefCell::new(Vec::new());
        self_test_preflight_release_with_events(
            PreflightInput {
                path: dir
                    .join("DEMO-target_files.zip")
                    .to_string_lossy()
                    .into_owned(),
                target_file: None,
                note: None,
                name: None,
                test_type: None,
                model_code: None,
                ota_version: None,
                patch_reference: None,
                patch_valid_days: None,
                baseline_id: None,
                verify_integrity: None,
            },
            |_| Ok(()),
            |evt| single_events.borrow_mut().push(evt),
        )
        .unwrap();
        let single_events = single_events.into_inner();
        let single_tf: Vec<_> = single_events
            .iter()
            .filter(|e| e.role == "target_files" && e.status != "checking")
            .collect();
        assert_eq!(single_tf.len(), 1);
        assert_eq!(single_tf[0].status, "corrupt");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unique_preflight_id_appends_suffix_on_collision() {
        let make_summary = |id: &str| -> SelfTestSummary {
            serde_json::from_value(serde_json::json!({
                "id": id,
                "collected_at": "2026-12-19T12:00:00Z",
                "serial": "offline:demo",
                "model": "DEMO",
                "build": "B1",
                "android": "15",
                "gms": "15_r1",
                "patch": "2026-11-05",
                "package_count": 0,
                "feature_count": 0
            }))
            .unwrap()
        };
        let now = chrono::Local::now();
        let base = now.format("%Y%m%d-%H%M%S-%3f").to_string();
        assert_eq!(unique_preflight_id(now, &[]), base);

        let first = make_summary(&base);
        assert_eq!(
            unique_preflight_id(now, std::slice::from_ref(&first)),
            format!("{base}-2")
        );

        let second = make_summary(&format!("{base}-2"));
        assert_eq!(
            unique_preflight_id(now, &[first, second]),
            format!("{base}-3")
        );
    }

    #[test]
    fn metadata_extraction_returns_entry_count_for_directory_deliverables() {
        let _store = super::super::storage::test_storage("preflight_single_open");
        let dir = std::env::temp_dir().join(format!(
            "spm-preflight-entries-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&dir).unwrap();
        let tf_path = dir.join("DEMO-target_files.zip");
        write_zip(
            &tf_path,
            &[
                ("SYSTEM/build.prop", b"ro.product.model=DEMO\n"),
                ("VENDOR/build.prop", b"ro.board.platform=mt6765\n"),
            ],
        );

        let source = resolve_preflight_source(&dir, true, None, &|_| Ok(())).unwrap();
        let mut checks = Vec::new();
        let meta = extract_preflight_metadata(&source, &mut checks, &|_| Ok(()), &|_| {}).unwrap();
        assert_eq!(meta.target_files_zip_entries, Some(2));
        assert!(meta.target_files_error.is_none());

        let mut deliverables = Vec::new();
        evaluate_directory_deliverables(
            &dir,
            &source.dir_files,
            &source.dir_sizes,
            "mtk",
            &meta.props,
            meta.kernel_release.as_deref(),
            meta.target_files_error.as_ref(),
            meta.target_files_zip_entries,
            false,
            &mut deliverables,
            &mut checks,
            &|_| Ok(()),
            &|_| {},
        )
        .unwrap();
        let tf = deliverables
            .iter()
            .find(|item| item.role == "target_files")
            .unwrap();
        assert_eq!(tf.status, "ok");
        assert_eq!(tf.zip_entries, Some(2));
        assert_eq!(tf.detail, "2 entries");

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn resolve_preflight_source_preserves_non_utf8_multiple_target_names() {
        use std::ffi::OsString;
        use std::os::unix::ffi::OsStringExt;

        let dir = std::env::temp_dir().join(format!(
            "spm-preflight-nonutf8-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&dir).unwrap();
        let first = dir.join("A-target_files.zip");
        let second = dir.join(OsString::from_vec(b"B-\xff-target_files.zip".to_vec()));
        fs::write(&first, b"zip-a").unwrap();
        fs::write(&second, b"zip-b").unwrap();

        let err = resolve_preflight_source(&dir, true, None, &|_| Ok(())).unwrap_err();
        assert_eq!(err.code, "multiple_target_files");
        let names: Vec<String> = serde_json::from_str(err.message.as_deref().unwrap()).unwrap();
        assert_eq!(names.len(), 2);
        assert!(names.contains(&"A-target_files.zip".to_owned()));
        assert!(
            names
                .iter()
                .any(|name| name.contains("B-\u{fffd}-target_files.zip"))
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extended_windows_path_adds_verbatim_prefix_for_long_paths() {
        let short = r"\\192.168.11.66\share\release";
        assert_eq!(extended_windows_path_str(short), short);

        let long_unc = format!(r"\\192.168.11.66\share\{}", "a".repeat(250));
        assert_eq!(
            extended_windows_path_str(&long_unc),
            format!(r"\\?\UNC\192.168.11.66\share\{}", "a".repeat(250))
        );

        let already = format!(r"\\?\UNC\192.168.11.66\share\{}", "a".repeat(250));
        assert_eq!(extended_windows_path_str(&already), already);

        let long_disk = format!(r"C:\releases\{}", "b".repeat(250));
        assert_eq!(
            extended_windows_path_str(&long_disk),
            format!(r"\\?\C:\releases\{}", "b".repeat(250))
        );
    }

    #[test]
    fn classify_source_io_error_splits_codes_and_formats_diagnostics() {
        let not_found = std::io::Error::from(std::io::ErrorKind::NotFound);
        assert_eq!(classify_source_io_error(&not_found), "path_not_found");

        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert_eq!(classify_source_io_error(&denied), "source_access_denied");

        let win_logon = std::io::Error::from_raw_os_error(1326);
        assert_eq!(classify_source_io_error(&win_logon), "source_access_denied");

        let timed_out = std::io::Error::from(std::io::ErrorKind::TimedOut);
        assert_eq!(classify_source_io_error(&timed_out), "source_unreachable");

        let msg = format_source_io_message(
            Path::new(r"\\192.168.11.66\share\E6751SM_A"),
            &win_logon,
            Some("cmd_dir=err(exit=1):Access is denied"),
        );
        assert!(msg.contains(r"path=\\192.168.11.66\share\E6751SM_A"));
        assert!(msg.contains("os_error=1326"));
        assert!(msg.contains("cmd_dir=err(exit=1):Access is denied"));
    }

    #[test]
    fn is_unc_path_requires_server_and_share() {
        assert!(!is_unc_path_str(r"\\"));
        assert!(!is_unc_path_str(r"\\192.168.11.66"));
        assert!(!is_unc_path_str(r"\\192.168.11.66\"));
        assert!(is_unc_path_str(r"\\192.168.11.66\share"));
        assert!(is_unc_path_str(r"\\192.168.11.66\share\sub"));
        assert!(is_unc_path_str(r"\\?\UNC\192.168.11.66\share\sub"));
        assert!(!is_unc_path_str(r"\\?\C:\local"));
        assert_eq!(
            classify_worker_error_code(
                "python_worker=err(winerror=2):missing",
                "source_access_denied"
            ),
            "path_not_found"
        );
        assert_eq!(
            classify_worker_error_code("python_worker=err(winerror=5):denied", "source_io_failed"),
            "source_access_denied"
        );
    }

    #[test]
    fn inspect_file_magic_rejects_tsd_header_and_invalid_vendor_boot() {
        let dir = std::env::temp_dir().join(format!(
            "spm-preflight-magic-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&dir).unwrap();
        let tsd = dir.join("enc_target_files.zip");
        fs::write(&tsd, b"%TSD-Header-###%payload").unwrap();
        let err = inspect_file_magic(&tsd, true, "target_files").unwrap_err();
        assert!(err.contains("tsd encrypted"));

        let bad_zip = dir.join("bad.zip");
        fs::write(&bad_zip, b"not a zip file").unwrap();
        assert!(inspect_file_magic(&bad_zip, true, "symbols").is_err());

        let bad_img = dir.join("vendor_boot-debug.img");
        fs::write(&bad_img, b"BADIMAGE12345678").unwrap();
        assert!(inspect_file_magic(&bad_img, false, "vendor_boot_debug").is_err());

        let good_img = dir.join("vendor_boot.img");
        let mut header = vec![0u8; 32];
        header[..8].copy_from_slice(b"VNDRBOOT");
        header[8..12].copy_from_slice(&4u32.to_le_bytes());
        header[12..16].copy_from_slice(&4096u32.to_le_bytes());
        fs::write(&good_img, &header).unwrap();
        assert!(inspect_file_magic(&good_img, false, "vendor_boot").is_ok());
        assert_eq!(read_vendor_boot_header(&good_img), Some((4, 4096)));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extract_elf_build_id_parses_minimal_elf64_note() {
        let mut elf = vec![0u8; 160];
        elf[..4].copy_from_slice(b"\x7fELF");
        elf[4] = 2;
        elf[5] = 1;
        elf[32..40].copy_from_slice(&64u64.to_le_bytes());
        elf[54..56].copy_from_slice(&56u16.to_le_bytes());
        elf[56..58].copy_from_slice(&1u16.to_le_bytes());
        elf[64..68].copy_from_slice(&4u32.to_le_bytes());
        elf[72..80].copy_from_slice(&120u64.to_le_bytes());
        elf[96..104].copy_from_slice(&20u64.to_le_bytes());
        elf[120..124].copy_from_slice(&4u32.to_le_bytes());
        elf[124..128].copy_from_slice(&4u32.to_le_bytes());
        elf[128..132].copy_from_slice(&3u32.to_le_bytes());
        elf[132..136].copy_from_slice(b"GNU\0");
        elf[136..140].copy_from_slice(&[0xde, 0xad, 0xbe, 0xef]);
        assert_eq!(extract_elf_build_id(&elf).as_deref(), Some("deadbeef"));
    }

    #[test]
    fn verify_build_manifest_checks_size_and_sha256() {
        let dir = std::env::temp_dir().join(format!(
            "spm-preflight-manifest-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("sample.bin");
        fs::write(&file, b"hello").unwrap();
        let sha = sha256_file(&file, &|_| Ok(())).unwrap().unwrap();
        let manifest = serde_json::json!({
            "files": [{ "name": "sample.bin", "size": 5, "sha256": sha }]
        });
        fs::write(dir.join("build-manifest.json"), manifest.to_string()).unwrap();

        let mut checks = Vec::new();
        verify_build_manifest(&dir, true, &mut checks, &|_| Ok(())).unwrap();
        assert!(
            checks
                .iter()
                .any(|c| c.code == "preflight_manifest_verified")
        );

        let bad_manifest = serde_json::json!({
            "files": [{ "name": "sample.bin", "size": 999, "sha256": "0000" }]
        });
        fs::write(dir.join("build-manifest.json"), bad_manifest.to_string()).unwrap();
        checks.clear();
        verify_build_manifest(&dir, true, &mut checks, &|_| Ok(())).unwrap();
        assert!(
            checks
                .iter()
                .any(|c| c.code == "preflight_manifest_mismatch")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn matches_symbols_dir_and_fallback_user_zip_excluding_userdebug() {
        assert_eq!(
            classify_file_role(Path::new("/rel/symbols")),
            Some("symbols")
        );
        assert!(is_fallback_user_zip(Path::new(
            "GigaX_Y32_SW_V06_20261223.zip"
        )));
        assert!(is_fallback_user_zip(Path::new(
            "GigaX_Y41_SW_V03_20261223.zip"
        )));
        assert!(!is_fallback_user_zip(Path::new(
            "GigaX_Y41_SW_V03_Daily_20261224_USERDEBUG.zip"
        )));
        assert!(!is_fallback_user_zip(Path::new(
            "E6765GDL_2026_12_23_symbols.zip"
        )));
    }
}
