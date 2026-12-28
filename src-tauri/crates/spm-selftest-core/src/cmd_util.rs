use std::ffi::OsStr;
use std::io;
use std::path::Path;
use std::process::{Child, Command};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win32DirEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
}

#[cfg(windows)]
pub fn list_dir_win32(path: &Path) -> Result<Vec<Win32DirEntry>, String> {
    use std::os::windows::ffi::OsStrExt;

    const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const ERROR_NO_MORE_FILES: u32 = 18;
    const INVALID_HANDLE_VALUE: isize = -1;

    #[repr(C)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    #[repr(C)]
    struct Win32FindDataW {
        dw_file_attributes: u32,
        ft_creation_time: FileTime,
        ft_last_access_time: FileTime,
        ft_last_write_time: FileTime,
        n_file_size_high: u32,
        n_file_size_low: u32,
        dw_reserved0: u32,
        dw_reserved1: u32,
        c_file_name: [u16; 260],
        c_alternate_file_name: [u16; 14],
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn FindFirstFileW(
            lp_file_name: *const u16,
            lp_find_file_data: *mut Win32FindDataW,
        ) -> isize;
        fn FindNextFileW(h_find_file: isize, lp_find_file_data: *mut Win32FindDataW) -> i32;
        fn FindClose(h_find_file: isize) -> i32;
        fn GetLastError() -> u32;
    }

    let text = path
        .to_str()
        .ok_or_else(|| "find_first=skipped(non_utf8)".to_owned())?;
    let cleaned = text.trim_end_matches(['\\', '/']);
    let pattern = format!(r"{cleaned}\*");
    let wide: Vec<u16> = OsStr::new(&pattern)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut data = unsafe { std::mem::zeroed::<Win32FindDataW>() };
    let handle = unsafe { FindFirstFileW(wide.as_ptr(), &raw mut data) };
    if handle == INVALID_HANDLE_VALUE {
        let code = unsafe { GetLastError() };
        return Err(format!("find_first=err({code})"));
    }
    let mut entries = Vec::new();
    loop {
        let len = data
            .c_file_name
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(data.c_file_name.len());
        let name = String::from_utf16_lossy(&data.c_file_name[..len]);
        if name != "." && name != ".." {
            let is_dir = (data.dw_file_attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
            let is_reparse = (data.dw_file_attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
            if !is_reparse {
                let size = ((data.n_file_size_high as u64) << 32) | (data.n_file_size_low as u64);
                entries.push(Win32DirEntry { name, is_dir, size });
            }
        }
        let ok = unsafe { FindNextFileW(handle, &raw mut data) };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            unsafe {
                FindClose(handle);
            }
            if code != ERROR_NO_MORE_FILES {
                return Err(format!("find_next=err({code})"));
            }
            break;
        }
    }
    Ok(entries)
}

#[cfg(not(windows))]
pub fn list_dir_win32(_path: &Path) -> Result<Vec<Win32DirEntry>, String> {
    Err("find_first=unsupported".to_owned())
}

#[derive(Debug, Clone)]
pub struct PythonDirResult {
    pub is_dir: bool,
    pub entries: Vec<Win32DirEntry>,
    pub stat_ms: u64,
    pub scandir_ms: u64,
    pub py_internal_ms: u64,
    pub spawn_overhead_ms: u64,
}

#[cfg(windows)]
const PYTHON_LIST_DIR_SCRIPT: &str = r#"
import json, os, sys, time
t_boot = time.monotonic()
path = sys.argv[1]
t0 = time.monotonic()
try:
    os.stat(path)
    is_dir = os.path.isdir(path)
except OSError as e:
    print(json.dumps({"ok": False, "stage": "stat", "winerror": getattr(e, "winerror", None), "message": str(e)}), flush=True)
    sys.exit(1)
stat_ms = int((time.monotonic() - t0) * 1000)
entries = []
t1 = time.monotonic()
if is_dir:
    try:
        with os.scandir(path) as it:
            for e in it:
                try:
                    d = e.is_dir(follow_symlinks=False)
                    sz = 0 if d else e.stat(follow_symlinks=False).st_size
                    entries.append({"name": e.name, "is_dir": d, "size": sz})
                except OSError:
                    continue
    except OSError as e:
        print(json.dumps({"ok": False, "stage": "scandir", "winerror": getattr(e, "winerror", None), "message": str(e)}), flush=True)
        sys.exit(1)
scandir_ms = int((time.monotonic() - t1) * 1000)
py_internal_ms = int((time.monotonic() - t_boot) * 1000)
print(json.dumps({
    "ok": True,
    "is_dir": is_dir,
    "entries": entries,
    "stat_ms": stat_ms,
    "scandir_ms": scandir_ms,
    "py_internal_ms": py_internal_ms,
}), flush=True)
"#;

#[cfg(windows)]
pub fn find_embedded_python() -> Option<std::path::PathBuf> {
    let local_app_data = std::env::var_os("LOCALAPPDATA")?;
    let base = std::path::PathBuf::from(local_app_data);
    for app_dir in ["SPM-SelfTest", "dev.tinnci.selftest"] {
        let runtime_root = base.join(app_dir).join("python-runtime");
        let Ok(entries) = std::fs::read_dir(&runtime_root) else {
            continue;
        };
        let mut candidates: Vec<std::path::PathBuf> = entries
            .flatten()
            .map(|entry| entry.path().join("python.exe"))
            .filter(|exe| exe.is_file())
            .collect();
        candidates.sort();
        if let Some(found) = candidates.pop() {
            return Some(found);
        }
    }
    None
}

#[cfg(windows)]
pub fn list_dir_python(path: &Path) -> Result<PythonDirResult, String> {
    use std::io::Read;
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    #[derive(serde::Deserialize)]
    struct RawEntry {
        name: String,
        is_dir: bool,
        size: u64,
    }

    #[derive(serde::Deserialize)]
    struct RawResponse {
        ok: bool,
        #[serde(default)]
        is_dir: bool,
        #[serde(default)]
        entries: Vec<RawEntry>,
        #[serde(default)]
        stat_ms: u64,
        #[serde(default)]
        scandir_ms: u64,
        #[serde(default)]
        py_internal_ms: u64,
        #[serde(default)]
        stage: Option<String>,
        #[serde(default)]
        winerror: Option<u32>,
        #[serde(default)]
        message: Option<String>,
    }

    let python = find_embedded_python().ok_or_else(|| "python_helper=missing".to_owned())?;
    let started = Instant::now();
    let mut cmd = hidden_std_command(python);
    cmd.args(["-I", "-S", "-X", "utf8", "-c", PYTHON_LIST_DIR_SCRIPT])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd
        .spawn()
        .map_err(|err| format!("python_helper=spawn_err({err})"))?;
    let stdout_pipe = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut out) = stdout_pipe {
            let _ = out.read_to_end(&mut buf);
        }
        buf
    });
    let deadline = Instant::now() + Duration::from_secs(8);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("python_helper=timeout(8s)".to_owned());
            }
            Err(err) => return Err(format!("python_helper=wait_err({err})")),
        }
    };
    let wall_ms = started.elapsed().as_millis() as u64;
    let bytes = reader.join().unwrap_or_default();
    let text = String::from_utf8_lossy(&bytes);
    let Some(line) = text.lines().rev().find(|l| !l.trim().is_empty()) else {
        return Err(format!("python_helper=empty(status={status})"));
    };
    let parsed: RawResponse =
        serde_json::from_str(line).map_err(|err| format!("python_helper=parse_err({err})"))?;
    if !parsed.ok {
        let stage = parsed.stage.as_deref().unwrap_or("unknown");
        let code = parsed
            .winerror
            .map(|c| c.to_string())
            .unwrap_or_else(|| "none".to_owned());
        let msg = parsed.message.unwrap_or_default();
        let detail: String = msg.chars().take(120).collect();
        return Err(format!(
            "python_helper=err({stage},winerror={code}):{detail}"
        ));
    }
    let spawn_overhead_ms = wall_ms.saturating_sub(parsed.py_internal_ms);
    Ok(PythonDirResult {
        is_dir: parsed.is_dir,
        entries: parsed
            .entries
            .into_iter()
            .map(|e| Win32DirEntry {
                name: e.name,
                is_dir: e.is_dir,
                size: e.size,
            })
            .collect(),
        stat_ms: parsed.stat_ms,
        scandir_ms: parsed.scandir_ms,
        py_internal_ms: parsed.py_internal_ms,
        spawn_overhead_ms,
    })
}

#[cfg(not(windows))]
pub fn list_dir_python(_path: &Path) -> Result<PythonDirResult, String> {
    Err("python_helper=unsupported".to_owned())
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

#[cfg_attr(not(windows), allow(unused_mut))]
pub fn hidden_std_command(program: impl AsRef<OsStr>) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[cfg(windows)]
fn spawn_detached_windows(cmd: &mut Command, base_flags: u32) -> io::Result<(Child, bool)> {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(base_flags | CREATE_BREAKAWAY_FROM_JOB | CREATE_NEW_PROCESS_GROUP);
    match cmd.spawn() {
        Ok(child) => Ok((child, true)),
        Err(err) if err.raw_os_error() == Some(5) => {
            cmd.creation_flags(base_flags | CREATE_NEW_PROCESS_GROUP);
            cmd.spawn().map(|child| (child, false))
        }
        Err(err) => Err(err),
    }
}

pub fn spawn_detached_gui(cmd: &mut Command) -> io::Result<(Child, bool)> {
    #[cfg(windows)]
    {
        spawn_detached_windows(cmd, 0)
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
        cmd.spawn().map(|child| (child, true))
    }
}

pub fn spawn_detached_console(cmd: &mut Command) -> io::Result<(Child, bool)> {
    #[cfg(windows)]
    {
        spawn_detached_windows(cmd, CREATE_NO_WINDOW)
    }
    #[cfg(not(windows))]
    {
        cmd.spawn().map(|child| (child, true))
    }
}

#[cfg_attr(not(windows), allow(unused_mut))]
pub fn hidden_tokio_command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

pub fn format_command_output(output: &std::process::Output, label: &str) -> Result<String, String> {
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
    .trim()
    .to_owned();
    if output.status.success() {
        Ok(text)
    } else if text.is_empty() {
        Err(format!("{label} exited with {}", output.status))
    } else {
        Err(text)
    }
}
