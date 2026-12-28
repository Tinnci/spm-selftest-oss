use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Manager};

pub mod python_download;

const COPY_WORKERS: usize = 4;
const SPLIT_FILE_AT: u64 = 32 * 1024 * 1024;

pub fn directory(value: Option<&str>) -> Result<Option<PathBuf>, String> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let path = if let Some(smb) = value.strip_prefix("smb://") {
        spm_selftest::flash_core::resolve::parse_smb_url_to_path(smb)?
    } else {
        PathBuf::from(value)
    };
    if !path.is_absolute()
        || path
            .components()
            .any(|part| part == std::path::Component::ParentDir)
    {
        return Err("Enter an absolute folder path, a UNC path, or an SMB URL.".into());
    }
    #[cfg(windows)]
    if !matches!(
        path.components().next(),
        Some(std::path::Component::Prefix(prefix))
            if matches!(prefix.kind(), std::path::Prefix::UNC(..) | std::path::Prefix::VerbatimUNC(..) | std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_))
    ) {
        return Err("Use a normal filesystem directory.".into());
    }
    Ok(Some(path))
}

#[tauri::command]
pub async fn check_firmware_source(
    folder: String,
    firmware_name: Option<String>,
    list_with_cmd: Option<bool>,
) -> Result<FirmwareSource, String> {
    let path = directory(Some(&folder))?.ok_or("Enter the firmware folder.")?;
    if list_with_cmd.unwrap_or_default() {
        if firmware_name.is_some() {
            return Err("Check a file or list the share directory separately.".into());
        }
        #[cfg(windows)]
        return list_share_with_cmd(path).await;
        #[cfg(not(windows))]
        return Err("CMD directory listing is available on Windows.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(name) = firmware_name {
            if !firmware_candidate(&name) {
                return Err("Choose a PAC, image, ZIP, XML, or scatter file.".into());
            }
            let file_path = path.join(file_name(&name)?);
            let mut file = open_firmware(&file_path)
                .map_err(|error| format!("{}: {error}", file_path.display()))?;
            let metadata = file.metadata().map_err(|error| {
                format!(
                    "Could not read file attributes {}: {error}",
                    file_path.display()
                )
            })?;
            if !metadata.is_file() {
                return Err("Choose a regular firmware file.".into());
            }
            probe_contents(&mut file)
                .map_err(|error| format!("{}: {error}", file_path.display()))?;
            return Ok(FirmwareSource {
                path: file_path,
                files: vec![FirmwareEntry {
                    name,
                    bytes: Some(metadata.len()),
                    error: None,
                }],
                listing_source: "file",
            });
        }
        inspect_source(path)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize)]
pub struct FirmwareSource {
    path: PathBuf,
    files: Vec<FirmwareEntry>,
    #[serde(rename = "listingSource")]
    listing_source: &'static str,
}

#[derive(Serialize)]
struct FirmwareEntry {
    name: String,
    bytes: Option<u64>,
    error: Option<String>,
}

#[cfg(windows)]
fn cmd_directory_argument(path: &Path) -> Result<String, String> {
    let path = path.to_str().ok_or("Use a valid Windows directory name.")?;
    if path
        .chars()
        .any(|c| c.is_control() || "\"%!?*&|<>^".contains(c))
    {
        return Err(
            "Use a directory path without command characters or wildcards for CMD listing.".into(),
        );
    }
    Ok(format!("{}\\*", path.trim_end_matches(['\\', '/'])))
}

#[cfg(windows)]
fn cmd_unicode(bytes: &[u8]) -> Result<String, String> {
    let (words, tail) = bytes.as_chunks::<2>();
    if !tail.is_empty() {
        return Err("CMD returned incomplete Unicode directory output.".into());
    }
    let utf16: Vec<_> = words.iter().copied().map(u16::from_le_bytes).collect();
    String::from_utf16(utf16.strip_prefix(&[0xfeff]).unwrap_or(&utf16))
        .map_err(|_| "CMD returned invalid Unicode directory output.".into())
}

#[cfg(windows)]
async fn list_share_with_cmd(path: PathBuf) -> Result<FirmwareSource, String> {
    use std::{
        ffi::OsString,
        os::windows::{ffi::OsStringExt, process::CommandExt},
    };
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

    if !remote(&path) {
        return Err("CMD listing accepts Windows network shares and mapped network drives.".into());
    }
    if let Ok(res) = spm_selftest::smb_worker::list_dir(&path, 0) {
        let mut files: Vec<_> = res
            .entries
            .into_iter()
            .filter(|entry| {
                !entry.is_dir && firmware_candidate(&entry.name) && file_name(&entry.name).is_ok()
            })
            .map(|entry| FirmwareEntry {
                name: entry.name,
                bytes: Some(entry.size),
                error: None,
            })
            .collect();
        files.sort_by(|left, right| left.name.cmp(&right.name));
        return Ok(FirmwareSource {
            path,
            files,
            listing_source: "python_worker",
        });
    }
    if let Ok(entries) = spm_selftest::cmd_util::list_dir_win32(&path) {
        let mut files: Vec<_> = entries
            .into_iter()
            .filter(|entry| {
                !entry.is_dir && firmware_candidate(&entry.name) && file_name(&entry.name).is_ok()
            })
            .map(|entry| FirmwareEntry {
                name: entry.name,
                bytes: Some(entry.size),
                error: None,
            })
            .collect();
        files.sort_by(|left, right| left.name.cmp(&right.name));
        return Ok(FirmwareSource {
            path,
            files,
            listing_source: "win32_find",
        });
    }
    let argument = cmd_directory_argument(&path)?;
    let mut system_dir = [0; 260];
    let length =
        unsafe { GetSystemDirectoryW(system_dir.as_mut_ptr(), system_dir.len() as u32) } as usize;
    if length == 0 || length >= system_dir.len() {
        return Err("Could not locate the Windows system directory.".into());
    }
    let system_dir = PathBuf::from(OsString::from_wide(&system_dir[..length]));
    let mut command = spm_selftest::cmd_util::hidden_std_command(system_dir.join("cmd.exe"));
    command
        .current_dir(system_dir)
        .args(["/d", "/u", "/v:off", "/c"])
        .env_remove("DIRCMD")
        .env("SPM_SELFTEST_LIST_PATH", argument)
        .raw_arg("dir /a:-d-l /b \"%SPM_SELFTEST_LIST_PATH%\"");
    let mut command = tokio::process::Command::from(command);
    command.kill_on_drop(true);
    let output = tokio::time::timeout(std::time::Duration::from_secs(12), command.output())
        .await
        .map_err(|_| "CMD share listing timed out.")?
        .map_err(|error| format!("Could not start CMD share listing: {error}"))?;
    if !output.status.success() {
        let diagnostic = cmd_unicode(&output.stderr).unwrap_or_default();
        return Err(format!(
            "Could not list firmware folder {} ({}): {}",
            path.display(),
            output.status,
            diagnostic.trim()
        ));
    }
    let mut files: Vec<_> = cmd_unicode(&output.stdout)?
        .lines()
        .filter(|name| firmware_candidate(name) && file_name(name).is_ok())
        .map(|name| FirmwareEntry {
            name: name.into(),
            bytes: None,
            error: None,
        })
        .collect();
    files.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(FirmwareSource {
        path,
        files,
        listing_source: "cmd_dir",
    })
}

fn inspect_source(path: PathBuf) -> Result<FirmwareSource, String> {
    let inspect = |error: std::io::Error| {
        format!("Could not list firmware folder {}: {error}", path.display())
    };
    let mut files = Vec::new();
    let entries = match fs::read_dir(&path) {
        Ok(entries) => entries,
        Err(error)
            if cfg!(windows)
                && remote(&path)
                && error.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            if let Ok(res) = spm_selftest::smb_worker::list_dir(&path, 0) {
                for item in res.entries {
                    if item.is_dir || !firmware_candidate(&item.name) {
                        continue;
                    }
                    let candidate = path.join(&item.name);
                    let error = read_sample(&candidate).err();
                    files.push(FirmwareEntry {
                        name: item.name,
                        bytes: Some(item.size),
                        error,
                    });
                }
                files.sort_by(|left, right| left.name.cmp(&right.name));
                return Ok(FirmwareSource {
                    path,
                    files,
                    listing_source: "python_worker",
                });
            }
            if let Ok(items) = spm_selftest::cmd_util::list_dir_win32(&path) {
                for item in items {
                    if item.is_dir || !firmware_candidate(&item.name) {
                        continue;
                    }
                    let candidate = path.join(&item.name);
                    let error = read_sample(&candidate).err();
                    files.push(FirmwareEntry {
                        name: item.name,
                        bytes: Some(item.size),
                        error,
                    });
                }
                files.sort_by(|left, right| left.name.cmp(&right.name));
                return Ok(FirmwareSource {
                    path,
                    files,
                    listing_source: "win32_find",
                });
            }
            return Err(inspect(error));
        }
        Err(error) => return Err(inspect(error)),
    };
    for entry in entries {
        let entry = entry.map_err(inspect)?;
        let candidate = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if !firmware_candidate(&name) || !entry.file_type().map_err(inspect)?.is_file() {
            continue;
        }
        let metadata = entry.metadata();
        let error = match &metadata {
            Ok(_) => read_sample(&candidate).err(),
            Err(error) => Some(format!("Could not read file attributes: {error}")),
        };
        files.push(FirmwareEntry {
            name,
            bytes: metadata.ok().map(|metadata| metadata.len()),
            error,
        });
    }
    files.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(FirmwareSource {
        path,
        files,
        listing_source: "read_dir",
    })
}

fn firmware_candidate(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".pac", ".img", ".zip", ".xml", "_scatter.txt"]
        .iter()
        .any(|suffix| lower.ends_with(suffix))
}

fn open_firmware(path: &Path) -> Result<fs::File, String> {
    fs::File::open(path).map_err(|error| format!("Could not open firmware file: {error}"))
}

fn probe_contents(file: &mut fs::File) -> Result<(), String> {
    let mut sample = [0];
    file.read_exact(&mut sample)
        .map_err(|error| format!("Could not read firmware data: {error}"))
}

fn read_sample(path: &Path) -> Result<(), String> {
    match fs::File::open(path) {
        Ok(mut file) => probe_contents(&mut file),
        Err(error)
            if cfg!(windows)
                && remote(path)
                && error.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            spm_selftest::smb_worker::read_magic(path, 1).map(|_| ())
        }
        Err(error) => Err(format!("Could not open firmware file: {error}")),
    }
}

fn file_name(selected: &str) -> Result<&Path, String> {
    let relative = Path::new(selected);
    let mut components = relative.components();
    if selected.contains(':')
        || !matches!(components.next(), Some(std::path::Component::Normal(part)) if part == selected)
        || components.next().is_some()
    {
        return Err("Enter only the file name in the firmware directory.".into());
    }
    Ok(relative)
}

pub async fn select(
    app: &AppHandle,
    source: Option<&Path>,
    selected_name: Option<&str>,
    name: &str,
    extension: &'static str,
) -> Result<Option<PathBuf>, String> {
    let Some(selected) = selected_name else {
        return pick(app, source, name, extension).await;
    };
    let relative = file_name(selected)?;
    if !relative
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err(format!(
            "Choose a .{extension} file in the firmware directory."
        ));
    }
    let path = source.ok_or("Enter the firmware folder.")?.join(relative);
    tauri::async_runtime::spawn_blocking(move || {
        if !fs::symlink_metadata(&path)
            .map_err(|error| error.to_string())?
            .is_file()
        {
            return Err("Choose a regular firmware file.".into());
        }
        read_sample(&path).map_err(|error| format!("{}: {error}", path.display()))?;
        Ok(Some(path))
    })
    .await
    .map_err(|error| error.to_string())?
}

pub async fn pick(
    app: &AppHandle,
    source: Option<&Path>,
    name: &str,
    extension: &'static str,
) -> Result<Option<PathBuf>, String> {
    let source = source.map(Path::to_path_buf);
    let Some(path) = spm_selftest::dialog_util::pick_file(app, |dialog| {
        let dialog = dialog.add_filter(name, &[extension]);
        if let Some(source) = source.as_deref() {
            dialog.set_directory(source)
        } else {
            dialog
        }
    })
    .await
    else {
        return Ok(None);
    };
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err(format!("Choose a .{extension} file."));
    }
    let path = tauri::async_runtime::spawn_blocking(move || {
        let metadata = path
            .metadata()
            .map_err(|error| format!("{}: {error}", path.display()))?;
        if !metadata.is_file() || metadata.len() == 0 {
            return Err(format!("Choose a nonempty .{extension} file."));
        }
        read_sample(&path).map_err(|error| format!("{}: {error}", path.display()))?;
        Ok(path)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(Some(path))
}

pub fn needs_staging(path: &Path, source: Option<&Path>) -> bool {
    source.is_some_and(|dir| path.starts_with(dir)) || remote(path)
}

pub fn remote(path: &Path) -> bool {
    spm_selftest::flash_core::resolve::is_remote_path(path)
}

pub struct Staging(PathBuf);

impl Staging {
    fn new(app: &AppHandle) -> Result<Self, String> {
        let cache = app
            .path()
            .app_cache_dir()
            .map_err(|error| error.to_string())?
            .join("firmware-staging");
        fs::create_dir_all(&cache).map_err(|error| error.to_string())?;
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos();
        let root = cache.join(format!("{}-{stamp}", std::process::id()));
        fs::create_dir(&root).map_err(|error| error.to_string())?;
        Ok(Self(root))
    }

    #[cfg(test)]
    pub fn copy_file(&self, source: &Path, section: &str) -> Result<PathBuf, String> {
        self.copy_file_with_progress(source, section, None)
    }

    pub fn copy_file_with_progress(
        &self,
        source: &Path,
        section: &str,
        on_progress: Option<StagingProgressFn<'_>>,
    ) -> Result<PathBuf, String> {
        let path = self
            .0
            .join(section)
            .join(source.file_name().ok_or("Firmware file name is missing.")?);
        fs::create_dir_all(path.parent().ok_or("Missing staging directory.")?)
            .map_err(|error| error.to_string())?;
        copy_files_with_progress(
            &[Transfer::prepare(source.to_path_buf(), path.clone())?],
            on_progress,
        )?;
        Ok(path)
    }

    #[cfg(test)]
    pub fn copy_package(
        &self,
        source: &Path,
        selected: Option<&[PathBuf]>,
    ) -> Result<PathBuf, String> {
        self.copy_package_with_progress(source, selected, None)
    }

    pub fn copy_package_with_progress(
        &self,
        source: &Path,
        selected: Option<&[PathBuf]>,
        on_progress: Option<StagingProgressFn<'_>>,
    ) -> Result<PathBuf, String> {
        if !source.is_absolute()
            || source.parent().is_none()
            || source
                .components()
                .any(|part| part == std::path::Component::ParentDir)
        {
            return Err(
                "Select a named firmware folder below the share root for MTK packages.".into(),
            );
        }
        let real_source = source.canonicalize().map_err(|error| error.to_string())?;
        let real_cache = self.0.canonicalize().map_err(|error| error.to_string())?;
        if real_cache.starts_with(&real_source) {
            return Err("Choose a firmware folder outside the application's cache tree.".into());
        }
        let target = self.0.join("package");
        let mut files = Vec::new();
        if let Some(selected) = selected {
            for input in selected {
                let dest = rebase(input, &real_source, &target)
                    .ok_or("A firmware image is outside the package folder.")?;
                fs::create_dir_all(dest.parent().ok_or("Missing staging directory.")?)
                    .map_err(|error| error.to_string())?;
                files.push(Transfer::prepare(input.clone(), dest)?);
            }
        } else {
            plan_tree(source, &target, &mut files)?;
        }
        copy_files_with_progress(&files, on_progress)?;
        Ok(target)
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Transfer {
    source: PathBuf,
    target: PathBuf,
    initial: fs::Metadata,
}

pub type StagingProgressFn<'a> = &'a (dyn Fn(u64, u64, Option<u64>, Option<u64>) + Send + Sync);
pub type SharedStagingProgressFn =
    std::sync::Arc<dyn Fn(u64, u64, Option<u64>, Option<u64>) + Send + Sync>;

struct CopyProgressTracker<'a> {
    total: u64,
    done: AtomicU64,
    started: Instant,
    last_emit_ms: AtomicU64,
    on_progress: StagingProgressFn<'a>,
}

impl<'a> CopyProgressTracker<'a> {
    fn new(total: u64, on_progress: StagingProgressFn<'a>) -> Self {
        Self {
            total,
            done: AtomicU64::new(0),
            started: Instant::now(),
            last_emit_ms: AtomicU64::new(0),
            on_progress,
        }
    }

    fn advance(&self, delta: u64) {
        let done = self.done.fetch_add(delta, Ordering::Relaxed) + delta;
        let now_ms = self.started.elapsed().as_millis() as u64;
        let prev_ms = self.last_emit_ms.load(Ordering::Relaxed);
        if done < self.total && now_ms.saturating_sub(prev_ms) < 500 {
            return;
        }
        if self
            .last_emit_ms
            .compare_exchange(prev_ms, now_ms, Ordering::Relaxed, Ordering::Relaxed)
            .is_ok()
            || done >= self.total
        {
            let (rate, eta) = spm_selftest::flash_core::staging::compute_transfer_stats(
                done.min(self.total),
                self.total,
                self.started,
            );
            (self.on_progress)(done.min(self.total), self.total, rate, eta);
        }
    }
}

impl Transfer {
    fn prepare(source: PathBuf, target: PathBuf) -> Result<Self, String> {
        let initial = fs::metadata(&source).map_err(|error| {
            format!(
                "Could not inspect firmware source {}: {error}",
                source.display()
            )
        })?;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .and_then(|file| file.set_len(initial.len()))
            .map_err(|error| {
                format!(
                    "Could not prepare local firmware cache {}: {error}",
                    target.display()
                )
            })?;
        Ok(Self {
            source,
            target,
            initial,
        })
    }

    fn ranges(&self) -> impl Iterator<Item = (u64, u64)> + '_ {
        let size = self.initial.len();
        let stride = if size >= SPLIT_FILE_AT {
            size.div_ceil(COPY_WORKERS as u64)
        } else {
            size.max(1)
        };
        (0..size.div_ceil(stride)).map(move |index| {
            let offset = index * stride;
            (offset, stride.min(size - offset))
        })
    }

    fn copy_range(
        &self,
        offset: u64,
        len: u64,
        tracker: Option<&CopyProgressTracker<'_>>,
    ) -> Result<(), String> {
        use std::io::Write;

        let check =
            |error: std::io::Error| format!("Could not stage {}: {error}", self.source.display());
        let mut input = fs::File::open(&self.source).map_err(check)?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .open(&self.target)
            .map_err(check)?;
        input.seek(SeekFrom::Start(offset)).map_err(check)?;
        output.seek(SeekFrom::Start(offset)).map_err(check)?;
        let mut remaining = len;
        let mut copied = 0_u64;
        let mut buf = vec![0_u8; len.min(1024 * 1024) as usize];
        while remaining > 0 {
            let to_read = remaining.min(buf.len() as u64) as usize;
            let count = input.read(&mut buf[..to_read]).map_err(check)?;
            if count == 0 {
                break;
            }
            output.write_all(&buf[..count]).map_err(check)?;
            copied += count as u64;
            remaining -= count as u64;
            if let Some(tracker) = tracker {
                tracker.advance(count as u64);
            }
        }
        if copied != len {
            return Err(format!(
                "{} ended during staging. Select the firmware again.",
                self.source.display()
            ));
        }
        Ok(())
    }

    fn verify(&self) -> Result<(), String> {
        let after = fs::metadata(&self.source)
            .map_err(|error| format!("Could not verify {}: {error}", self.source.display()))?;
        if self.initial.len() != after.len()
            || self.initial.modified().ok() != after.modified().ok()
        {
            return Err(format!(
                "{} changed during staging. Select the firmware again.",
                self.source.display()
            ));
        }
        Ok(())
    }
}

fn copy_files_with_progress(
    files: &[Transfer],
    on_progress: Option<StagingProgressFn<'_>>,
) -> Result<(), String> {
    let total: u64 = files.iter().map(|file| file.initial.len()).sum();
    let tracker = on_progress.map(|cb| CopyProgressTracker::new(total, cb));
    let tasks: Vec<_> = files
        .iter()
        .flat_map(|file| file.ranges().map(move |(offset, len)| (file, offset, len)))
        .collect();
    if let [(file, offset, len)] = tasks.as_slice() {
        file.copy_range(*offset, *len, tracker.as_ref())?;
    } else if !tasks.is_empty() {
        let next = AtomicUsize::new(0);
        let failed = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let worker = || {
                while !failed.load(Ordering::Relaxed) {
                    let Some((file, offset, len)) = tasks.get(next.fetch_add(1, Ordering::Relaxed))
                    else {
                        break;
                    };
                    if let Err(error) = file.copy_range(*offset, *len, tracker.as_ref()) {
                        failed.store(true, Ordering::Relaxed);
                        return Err(error);
                    }
                }
                Ok(())
            };
            let workers: Vec<_> = (0..tasks.len().min(COPY_WORKERS))
                .map(|_| scope.spawn(worker))
                .collect();
            let mut first_error = None;
            for handle in workers {
                let finished = handle.join().unwrap_or_else(|_| {
                    Err("A firmware download worker stopped unexpectedly.".into())
                });
                if let Err(error) = finished {
                    first_error.get_or_insert(error);
                }
            }
            first_error.map_or(Ok(()), Err)
        })?;
    }
    files.iter().try_for_each(Transfer::verify)
}

#[cfg(test)]
fn copy_files(files: &[Transfer]) -> Result<(), String> {
    copy_files_with_progress(files, None)
}

fn plan_tree(source: &Path, target: &Path, files: &mut Vec<Transfer>) -> Result<(), String> {
    fs::create_dir(target).map_err(|error| error.to_string())?;
    for entry in fs::read_dir(source).map_err(|error| format!("{}: {error}", source.display()))? {
        let entry = entry.map_err(|error| error.to_string())?;
        let kind = entry.file_type().map_err(|error| error.to_string())?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            let metadata = entry.metadata().map_err(|error| error.to_string())?;
            if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(format!(
                    "Unsupported link in firmware folder: {}",
                    entry.path().display()
                ));
            }
        }
        let dest = target.join(entry.file_name());
        if kind.is_dir() {
            plan_tree(&entry.path(), &dest, files)?;
        } else if kind.is_file() {
            files.push(Transfer::prepare(entry.path(), dest)?);
        } else {
            return Err(format!(
                "Unsupported entry in firmware folder: {}",
                entry.path().display()
            ));
        }
    }
    Ok(())
}

pub async fn stage_file(
    app: &AppHandle,
    staging: &mut Option<Staging>,
    path: PathBuf,
    source: Option<&Path>,
    section: &'static str,
) -> Result<PathBuf, String> {
    stage_file_with_progress(app, staging, path, source, section, None).await
}

pub async fn stage_file_with_progress(
    app: &AppHandle,
    staging: &mut Option<Staging>,
    path: PathBuf,
    source: Option<&Path>,
    section: &'static str,
    on_progress: Option<SharedStagingProgressFn>,
) -> Result<PathBuf, String> {
    if !needs_staging(&path, source) {
        return Ok(path);
    }
    let cache = staging.take().map_or_else(|| Staging::new(app), Ok)?;
    let (cache, staged) = tauri::async_runtime::spawn_blocking(move || {
        let cb = on_progress.as_deref().map(|f| f as StagingProgressFn<'_>);
        let staged = cache.copy_file_with_progress(&path, section, cb);
        (cache, staged)
    })
    .await
    .map_err(|error| error.to_string())?;
    *staging = Some(cache);
    staged
}

#[allow(dead_code)]
pub async fn stage_package(
    app: &AppHandle,
    staging: &mut Option<Staging>,
    folder: PathBuf,
    selected: Option<Vec<PathBuf>>,
) -> Result<PathBuf, String> {
    stage_package_with_progress(app, staging, folder, selected, None).await
}

pub async fn stage_package_with_progress(
    app: &AppHandle,
    staging: &mut Option<Staging>,
    folder: PathBuf,
    selected: Option<Vec<PathBuf>>,
    on_progress: Option<SharedStagingProgressFn>,
) -> Result<PathBuf, String> {
    let cache = staging.take().map_or_else(|| Staging::new(app), Ok)?;
    let (cache, staged) = tauri::async_runtime::spawn_blocking(move || {
        let cb = on_progress.as_deref().map(|f| f as StagingProgressFn<'_>);
        let staged = cache.copy_package_with_progress(&folder, selected.as_deref(), cb);
        (cache, staged)
    })
    .await
    .map_err(|error| error.to_string())?;
    *staging = Some(cache);
    staged
}

pub fn rebase(path: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    let relative = path.strip_prefix(from).ok()?;
    relative
        .components()
        .all(|component| matches!(component, std::path::Component::Normal(_)))
        .then(|| to.join(relative))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_listing_distinguishes_a_readable_file_from_an_empty_one() {
        let root = std::env::temp_dir().join(format!("spm-firmware-list-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("a.pac"), b"sample").unwrap();
        fs::write(root.join("b.img"), b"").unwrap();
        fs::write(root.join("c.log"), b"unrelated").unwrap();
        let source = inspect_source(root.clone()).unwrap();
        assert_eq!(source.files.len(), 2);
        assert_eq!(source.files[0].name, "a.pac");
        assert_eq!(source.files[0].bytes, Some(6));
        assert!(source.files[0].error.is_none());
        assert!(
            source.files[1]
                .error
                .as_deref()
                .unwrap()
                .contains("Could not read firmware data")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn staging_preserves_nested_package_files_and_cleans_up_after_use() {
        let base = std::env::temp_dir().join(format!("spm-firmware-source-{}", std::process::id()));
        let bundle = base.join("firmware");
        let images = bundle.join("images");
        let cache = base.join("staged");
        fs::create_dir_all(&images).unwrap();
        fs::create_dir(&cache).unwrap();
        let staging = Staging(cache.clone());
        fs::write(images.join("boot.img"), b"fixture image").unwrap();
        let target = staging.copy_package(&bundle, None).unwrap();
        let selected = images.join("boot.img");
        assert!(needs_staging(&selected, Some(&bundle)));
        let local = rebase(&selected, &bundle, &target).unwrap();
        assert_eq!(fs::read(local).unwrap(), b"fixture image");
        assert!(rebase(&bundle.join("../outside.img"), &bundle, &target).is_none());
        assert!(staging.copy_package(&base, None).is_err());
        drop(staging);
        assert!(!cache.exists());
        fs::create_dir(&cache).unwrap();
        let staging = Staging(cache);
        fs::write(bundle.join("log.txt"), b"omit").unwrap();
        let target = staging
            .copy_package(&bundle, Some(&[selected.canonicalize().unwrap()]))
            .unwrap();
        assert!(target.join("images/boot.img").is_file());
        assert!(!target.join("log.txt").exists());
        drop(staging);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn staging_copies_large_ranges_and_other_package_files_exactly() {
        use sha2::{Digest, Sha256};
        use std::io::Write;

        let base =
            std::env::temp_dir().join(format!("spm-firmware-parallel-{}", std::process::id()));
        let bundle = base.join("firmware");
        let cache = base.join("staged");
        fs::create_dir_all(&bundle).unwrap();
        fs::create_dir(&cache).unwrap();
        let staging = Staging(cache);
        let source = bundle.join("large.pac");
        let mut file = fs::File::create(&source).unwrap();
        let blocks = 33_u8;
        for value in 0..blocks {
            file.write_all(&vec![value; 1024 * 1024]).unwrap();
        }
        file.write_all(b"tail").unwrap();
        drop(file);
        fs::write(bundle.join("small.img"), b"other file").unwrap();
        fs::write(bundle.join("empty.txt"), b"").unwrap();

        let serial_target = staging.0.join("serial.pac");
        let serial = Transfer::prepare(source.clone(), serial_target.clone()).unwrap();
        serial.copy_range(0, serial.initial.len(), None).unwrap();
        serial.verify().unwrap();
        let target = staging.copy_package(&bundle, None).unwrap();
        let destination = target.join("large.pac");
        let fixture = Transfer {
            initial: fs::metadata(&source).unwrap(),
            source: source.clone(),
            target: destination.clone(),
        };
        let ranges: Vec<_> = fixture.ranges().collect();
        assert_eq!(ranges.len(), COPY_WORKERS);
        assert_eq!(ranges[0].0, 0);
        assert!(
            ranges
                .windows(2)
                .all(|pair| pair[0].0 + pair[0].1 == pair[1].0)
        );
        assert_eq!(
            ranges.iter().map(|(_, length)| length).sum::<u64>(),
            fixture.initial.len()
        );
        let hash = |path| Sha256::digest(fs::read(path).unwrap());
        let expected = hash(&source);
        assert_eq!(hash(&destination), expected);
        assert_eq!(hash(&serial_target), expected);
        assert_eq!(fs::read(target.join("small.img")).unwrap(), b"other file");
        assert_eq!(fs::metadata(target.join("empty.txt")).unwrap().len(), 0);

        let single = staging.copy_file(&fixture.source, "pac").unwrap();
        assert_eq!(
            fs::read(single).unwrap(),
            fs::read(&fixture.source).unwrap()
        );
        drop(staging);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_short_range_fails_instead_of_using_an_incomplete_copy() {
        let root = std::env::temp_dir().join(format!("spm-firmware-short-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let cache = root.join("cache");
        fs::create_dir(&cache).unwrap();
        let staging = Staging(cache.clone());
        let source = root.join("source.img");
        fs::write(&source, b"complete").unwrap();
        let file = Transfer::prepare(source.clone(), cache.join("target.img")).unwrap();
        fs::write(source, b"short").unwrap();
        assert!(
            copy_files(&[file])
                .unwrap_err()
                .contains("ended during staging")
        );
        drop(staging);
        assert!(!cache.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn staging_reports_a_changed_source_and_a_local_cache_error() {
        let root =
            std::env::temp_dir().join(format!("spm-firmware-changed-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let source = root.join("source.img");
        fs::write(&source, b"initial").unwrap();
        let target = root.join("target.img");
        let file = Transfer::prepare(source.clone(), target.clone()).unwrap();
        fs::write(&source, b"new firmware image").unwrap();
        assert!(
            copy_files(&[file])
                .unwrap_err()
                .contains("changed during staging")
        );
        let duplicate = Transfer::prepare(source, target).err().unwrap();
        assert!(duplicate.contains("Could not prepare local firmware cache"));
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn cmd_listing_handles_unicode_and_rejects_shell_syntax() {
        let path = Path::new(r"\\server\share\软件 A");
        assert_eq!(
            cmd_directory_argument(path).unwrap(),
            r"\\server\share\软件 A\*"
        );
        assert!(cmd_directory_argument(Path::new(r#"\\server\share\a"&dir"#)).is_err());
        assert!(cmd_directory_argument(Path::new(r"\\server\share\a%PATH%")).is_err());
        let bytes: Vec<_> = "\u{feff}固件 A.pac\r\n"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(cmd_unicode(&bytes).unwrap(), "固件 A.pac\r\n");
        assert!(cmd_unicode(&[1]).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn windows_accepts_smb_uri_and_unc_without_contacting_the_host() {
        let path = directory(Some("smb://server/share/firmware%20folder"))
            .unwrap()
            .unwrap();
        assert_eq!(path, Path::new(r"\\server\share\firmware folder"));
        assert!(remote(&path));
        assert!(directory(Some(r"\\server\share\firmware\..")).is_err());
    }
}
