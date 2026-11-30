use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, Url};
use tauri_plugin_dialog::DialogExt;

pub fn directory(value: Option<&str>) -> Result<Option<PathBuf>, String> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let path = if let Some(smb) = value.strip_prefix("smb://") {
        let url = Url::parse(&format!("file://{smb}")).map_err(|error| error.to_string())?;
        if url.host_str().is_none() || url.query().is_some() || url.fragment().is_some() {
            return Err("Enter an SMB server and share without URL options.".into());
        }
        url.to_file_path().map_err(|_| {
            "Use a Windows UNC path or an absolute path to the mounted SMB share.".to_owned()
        })?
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
pub async fn check_firmware_source(folder: String) -> Result<PathBuf, String> {
    let path = directory(Some(&folder))?.ok_or("Enter the firmware folder.")?;
    tauri::async_runtime::spawn_blocking(move || {
        fs::read_dir(&path).map_err(|error| format!("{}: {error}", path.display()))?;
        Ok(path)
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
    let (send, receive) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().add_filter(name, &[extension]);
    if let Some(source) = source {
        dialog = dialog.set_directory(source);
    }
    dialog.pick_file(move |file| {
        let _ = send.send(file.and_then(|path| path.into_path().ok()));
    });
    let Some(path) = receive.await.ok().flatten() else {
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
        Ok(path)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(Some(path))
}

pub fn needs_staging(path: &Path, source: Option<&Path>) -> bool {
    source.is_some_and(|dir| path.starts_with(dir)) || remote(path)
}

#[cfg(windows)]
pub fn remote(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Component, Prefix};
    use windows_sys::Win32::{
        Storage::FileSystem::GetDriveTypeW, System::WindowsProgramming::DRIVE_REMOTE,
    };

    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    match prefix.kind() {
        Prefix::UNC(..) | Prefix::VerbatimUNC(..) => true,
        Prefix::Disk(_) | Prefix::VerbatimDisk(_) => {
            let root: Vec<_> = prefix
                .as_os_str()
                .encode_wide()
                .chain([u16::from(b'\\'), 0])
                .collect();
            unsafe { GetDriveTypeW(root.as_ptr()) == DRIVE_REMOTE }
        }
        _ => false,
    }
}

#[cfg(not(windows))]
pub fn remote(_path: &Path) -> bool {
    false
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

    pub fn copy_file(&self, source: &Path, section: &str) -> Result<PathBuf, String> {
        let path = self
            .0
            .join(section)
            .join(source.file_name().ok_or("Firmware file name is missing.")?);
        fs::create_dir_all(path.parent().ok_or("Missing staging directory.")?)
            .map_err(|error| error.to_string())?;
        copy_file(source, &path)?;
        Ok(path)
    }

    pub fn copy_package(&self, source: &Path) -> Result<PathBuf, String> {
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
        if real_cache.starts_with(real_source) {
            return Err("Choose a firmware folder outside the application's cache tree.".into());
        }
        let target = self.0.join("package");
        copy_tree(source, &target)?;
        Ok(target)
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn copy_file(source: &Path, target: &Path) -> Result<(), String> {
    let check = |error: std::io::Error| format!("Could not stage {}: {error}", source.display());
    let before = fs::metadata(source).map_err(check)?;
    let size = fs::copy(source, target).map_err(check)?;
    let after = fs::metadata(source).map_err(check)?;
    if size != before.len()
        || size != after.len()
        || before.modified().ok() != after.modified().ok()
    {
        return Err(format!(
            "{} changed during staging. Select the firmware again.",
            source.display()
        ));
    }
    #[cfg(windows)]
    {
        let mut permissions = fs::metadata(target).map_err(check)?.permissions();
        if permissions.readonly() {
            permissions.set_readonly(false);
            fs::set_permissions(target, permissions).map_err(check)?;
        }
    }
    Ok(())
}

fn copy_tree(source: &Path, target: &Path) -> Result<(), String> {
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
            copy_tree(&entry.path(), &dest)?;
        } else if kind.is_file() {
            copy_file(&entry.path(), &dest)?;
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
    if !needs_staging(&path, source) {
        return Ok(path);
    }
    let cache = staging.take().map_or_else(|| Staging::new(app), Ok)?;
    let (cache, staged) = tauri::async_runtime::spawn_blocking(move || {
        let staged = cache.copy_file(&path, section);
        (cache, staged)
    })
    .await
    .map_err(|error| error.to_string())?;
    *staging = Some(cache);
    staged
}

pub async fn stage_package(
    app: &AppHandle,
    staging: &mut Option<Staging>,
    folder: PathBuf,
) -> Result<PathBuf, String> {
    let cache = staging.take().map_or_else(|| Staging::new(app), Ok)?;
    let (cache, staged) = tauri::async_runtime::spawn_blocking(move || {
        let staged = cache.copy_package(&folder);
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
    fn staging_preserves_nested_package_files_and_cleans_up_after_use() {
        let base = std::env::temp_dir().join(format!("spm-firmware-source-{}", std::process::id()));
        let bundle = base.join("firmware");
        let images = bundle.join("images");
        let cache = base.join("staged");
        fs::create_dir_all(&images).unwrap();
        fs::create_dir(&cache).unwrap();
        let staging = Staging(cache.clone());
        fs::write(images.join("boot.img"), b"fixture image").unwrap();
        let target = staging.copy_package(&bundle).unwrap();
        let selected = images.join("boot.img");
        assert!(needs_staging(&selected, Some(&bundle)));
        let local = rebase(&selected, &bundle, &target).unwrap();
        assert_eq!(fs::read(local).unwrap(), b"fixture image");
        assert!(rebase(&bundle.join("../outside.img"), &bundle, &target).is_none());
        assert!(staging.copy_package(&base).is_err());
        drop(staging);
        assert!(!cache.exists());
        fs::remove_dir_all(base).unwrap();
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
