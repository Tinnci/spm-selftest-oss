use spm_selftest::flash_core::tools::{self, FlashToolKind, FlashToolsOverview};
use std::path::Path;
use std::sync::Mutex;
use tauri::Manager;

static PATH_WRITE: Mutex<()> = Mutex::new(());

fn tool_directory(kind: FlashToolKind, file: &Path) -> Option<&str> {
    if !file.is_absolute() || !file.is_file() {
        return None;
    }
    let name = file.file_name()?.to_str()?;
    if !kind.exe_names().iter().any(|exe| {
        if cfg!(windows) {
            name.eq_ignore_ascii_case(exe)
        } else {
            name == *exe
        }
    }) {
        return None;
    }
    let dir = file.parent()?.to_str()?;
    if dir.chars().any(char::is_control)
        || file
            .components()
            .any(|c| c == std::path::Component::ParentDir)
        || std::env::join_paths([dir]).is_err()
        || (cfg!(windows) && (dir.starts_with(r"\\") || dir.contains(['%', '"'])))
    {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if file.metadata().ok()?.permissions().mode() & 0o111 == 0
            || file.parent()?.metadata().ok()?.permissions().mode() & 0o002 != 0
        {
            return None;
        }
    }
    Some(dir)
}

#[tauri::command]
pub async fn pick_platform_tools(
    app: tauri::AppHandle,
) -> Result<Option<FlashToolsOverview>, String> {
    let Some(dir) = spm_selftest::dialog_util::pick_folder(&app, |d| d).await else {
        return Ok(None);
    };
    let desktop = app.path().desktop_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let mut config = tools::load_config();
        for kind in [FlashToolKind::Adb, FlashToolKind::Fastboot] {
            let path = dir.join(kind.exe_names()[0]);
            tool_directory(kind, &path).ok_or("invalid_platform_tools")?;
            config.set(kind, Some(path));
        }
        tools::save_config(&config)?;
        Ok(Some(tools::tools_overview(desktop.as_deref())))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn add_tool_to_path(
    app: tauri::AppHandle,
    kind: FlashToolKind,
    path: String,
    zh: bool,
) -> Result<bool, String> {
    let dir = tool_directory(kind, Path::new(&path))
        .ok_or("invalid_tool_directory")?
        .to_owned();
    let prompt = if zh {
        "将以下目录添加到当前用户的 PATH？请确认该目录中的程序可信。"
    } else {
        "Add this folder to your user PATH? Confirm that you trust the programs in this folder."
    };
    if !spm_selftest::dialog_util::confirm_warning(&app, Some("PATH"), format!("{prompt}\n\n{dir}"))
        .await
    {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PATH_WRITE.lock().map_err(|_| "PATH lock")?;
        if tool_directory(kind, Path::new(&path)) != Some(&dir) {
            return Err("invalid_tool_directory".to_owned());
        }
        persist(&dir).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn persist(dir: &str) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
    };
    use winreg::{RegKey, RegValue, enums::*};
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey("Environment")?;
    let (old, vtype) = match key.get_raw_value("Path") {
        Ok(raw) if matches!(raw.vtype, REG_SZ | REG_EXPAND_SZ) && raw.bytes.len() % 2 == 0 => {
            let words: Vec<u16> = raw
                .bytes
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(u16::from_le_bytes)
                .collect();
            let text =
                String::from_utf16(&words).map_err(|_| Error::from(ErrorKind::InvalidData))?;
            (text.trim_end_matches('\0').to_owned(), raw.vtype)
        }
        Ok(_) => return Err(ErrorKind::InvalidData.into()),
        Err(e) if e.kind() == ErrorKind::NotFound => (String::new(), REG_EXPAND_SZ),
        Err(e) => return Err(e),
    };
    let Some(value) = append_windows_path(&old, dir) else {
        return Ok(());
    };
    if value.encode_utf16().count() >= 32767 || value.contains('\0') {
        return Err(ErrorKind::InvalidData.into());
    }
    let bytes = value
        .encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect();
    key.set_raw_value("Path", &RegValue { bytes, vtype })?;
    let environment: Vec<u16> = "Environment\0".encode_utf16().collect();
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            environment.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            2000,
            std::ptr::null_mut(),
        );
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn append_windows_path(old: &str, dir: &str) -> Option<String> {
    let normalize = |s: &str| {
        s.trim()
            .trim_matches('"')
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    };
    if old.split(';').any(|s| normalize(s) == normalize(dir)) {
        return None;
    }
    let sep = if old.is_empty() || old.ends_with(';') {
        ""
    } else {
        ";"
    };
    Some(format!("{old}{sep}{dir}"))
}

#[cfg(unix)]
fn persist(dir: &str) -> std::io::Result<()> {
    let home = std::env::home_dir().ok_or(std::io::ErrorKind::NotFound)?;
    let shell = std::env::var("SHELL").unwrap_or_default();
    let profile = if shell.ends_with("/zsh") {
        std::env::var_os("ZDOTDIR")
            .map(std::path::PathBuf::from)
            .unwrap_or(home)
            .join(".zprofile")
    } else if shell.ends_with("/bash") && home.join(".bash_profile").is_file() {
        home.join(".bash_profile")
    } else if shell.ends_with("/bash") && home.join(".bash_login").is_file() {
        home.join(".bash_login")
    } else {
        home.join(".profile")
    };
    append_profile(&profile, dir)
}

#[cfg(unix)]
fn append_profile(profile: &Path, dir: &str) -> std::io::Result<()> {
    use std::io::{Read, Write};
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .mode(0o600)
        .read(true)
        .append(true)
        .open(profile)?;
    file.lock()?;
    let mut old = String::new();
    file.read_to_string(&mut old)?;
    let quoted = dir.replace('\'', "'\\''");
    let line = format!(
        r#"case ":$PATH:" in *:'{quoted}':*) ;; *) export PATH="$PATH":'{quoted}' ;; esac"#
    );
    if !old.lines().any(|s| s == line) {
        file.write_all(format!("\n# SPM Self-Test\n{line}\n").as_bytes())?;
        file.sync_data()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn validates_executable_and_rejects_shared_writable_directory() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("spm-tools-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let adb = dir.join("adb");
        fs::File::create_new(&adb).unwrap();
        assert_eq!(tool_directory(FlashToolKind::Adb, &adb), None);
        fs::set_permissions(&adb, fs::Permissions::from_mode(0o755)).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(tool_directory(FlashToolKind::Adb, &adb), dir.to_str());
        assert_eq!(tool_directory(FlashToolKind::Fastboot, &adb), None);
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(tool_directory(FlashToolKind::Adb, &adb), None);
        fs::remove_file(adb).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn preserves_windows_variables_and_avoids_duplicates() {
        assert_eq!(
            append_windows_path(r"%LOCALAPPDATA%\bin;", r"C:\SDK").unwrap(),
            r"%LOCALAPPDATA%\bin;C:\SDK"
        );
        assert_eq!(append_windows_path(r#"D:\bin;"c:\sdk\""#, "C:/SDK"), None);
    }

    #[cfg(unix)]
    #[test]
    fn profile_quotes_paths_and_is_idempotent() {
        let file = std::env::temp_dir().join(format!("spm-path-{}", std::process::id()));
        std::fs::File::create_new(&file).unwrap();
        let dir = "/opt/a'b $HOME";
        append_profile(&file, dir).unwrap();
        append_profile(&file, dir).unwrap();
        assert_eq!(
            std::fs::read_to_string(&file)
                .unwrap()
                .matches("# SPM")
                .count(),
            1
        );
        let result = std::process::Command::new("/bin/sh")
            .args(["-c", r#". "$1"; . "$1"; printf %s "$PATH""#, "sh"])
            .arg(&file)
            .env("PATH", "/bin")
            .output()
            .unwrap();
        std::fs::remove_file(file).unwrap();
        assert_eq!(
            String::from_utf8(result.stdout).unwrap(),
            format!("/bin:{dir}")
        );
    }
}
