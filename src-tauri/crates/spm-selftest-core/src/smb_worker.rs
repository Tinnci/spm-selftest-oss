use std::collections::BTreeMap;

use serde::Deserialize;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct WorkerDirEntry {
    pub name: String,
    #[serde(default)]
    pub rel: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, Clone)]
pub struct WorkerStatResult {
    pub is_dir: bool,
    pub is_file: bool,
    pub size: u64,
    pub mtime_ns: u64,
    pub stat_ms: u64,
    pub py_internal_ms: u64,
    pub reused: bool,
}

#[derive(Debug, Clone)]
pub struct WorkerListDirResult {
    pub is_dir: bool,
    pub entries: Vec<WorkerDirEntry>,
    pub stat_ms: u64,
    pub scandir_ms: u64,
    pub py_internal_ms: u64,
    pub spawn_overhead_ms: u64,
    pub reused: bool,
}

#[derive(Debug, Clone)]
pub struct WorkerMagicResult {
    pub hex: String,
    pub magic: String,
    pub size: usize,
    pub py_internal_ms: u64,
    pub reused: bool,
}

#[derive(Debug, Clone)]
pub struct WorkerZipInspectResult {
    pub entry_count: usize,
    pub props: BTreeMap<String, String>,
    pub crc_ok: bool,
    pub bad_member: Option<String>,
    pub py_internal_ms: u64,
    pub reused: bool,
}

#[derive(Debug, Clone)]
pub struct WorkerSha256Result {
    pub sha256: String,
    pub bytes: u64,
    pub py_internal_ms: u64,
    pub reused: bool,
}

#[cfg(windows)]
mod imp {
    use std::io::{BufRead, BufReader, Write};
    use std::path::Path;
    use std::process::{Child, ChildStdin, ChildStdout, Stdio};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    use serde::Deserialize;

    use super::*;

    const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
    const WORKER_SCRIPT: &str = include_str!("smb_worker.py");

    struct WorkerHandle {
        child: Child,
        stdin: ChildStdin,
        stdout: BufReader<ChildStdout>,
        last_used: Instant,
        next_id: u64,
    }

    impl WorkerHandle {
        fn spawn() -> Result<Self, String> {
            let python = crate::cmd_util::find_embedded_python()
                .ok_or_else(|| "python_worker=missing".to_owned())?;
            let mut cmd = crate::cmd_util::hidden_std_command(python);
            cmd.args(["-I", "-S", "-X", "utf8", "-c", WORKER_SCRIPT])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            let mut child = cmd
                .spawn()
                .map_err(|err| format!("python_worker=spawn_err({err})"))?;
            let stdin = child
                .stdin
                .take()
                .ok_or_else(|| "python_worker=no_stdin".to_owned())?;
            let stdout = child
                .stdout
                .take()
                .ok_or_else(|| "python_worker=no_stdout".to_owned())?;
            Ok(Self {
                child,
                stdin,
                stdout: BufReader::new(stdout),
                last_used: Instant::now(),
                next_id: 1,
            })
        }

        fn shutdown(mut self) {
            drop(self.stdin);
            let _ = self.child.kill();
            let _ = self.child.wait();
        }

        fn is_alive(&mut self) -> bool {
            self.last_used.elapsed() < IDLE_TIMEOUT && matches!(self.child.try_wait(), Ok(None))
        }

        fn request<T>(&mut self, mut payload: serde_json::Value) -> Result<(T, u64), String>
        where
            T: for<'de> Deserialize<'de>,
        {
            let id = self.next_id;
            self.next_id = self.next_id.saturating_add(1);
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("id".into(), serde_json::Value::from(id));
            }
            let started = Instant::now();
            let mut line = serde_json::to_string(&payload)
                .map_err(|err| format!("python_worker=encode_err({err})"))?;
            line.push('\n');
            self.stdin
                .write_all(line.as_bytes())
                .and_then(|_| self.stdin.flush())
                .map_err(|err| format!("python_worker=write_err({err})"))?;
            let mut resp = String::new();
            let n = self
                .stdout
                .read_line(&mut resp)
                .map_err(|err| format!("python_worker=read_err({err})"))?;
            if n == 0 {
                return Err("python_worker=eof".to_owned());
            }
            self.last_used = Instant::now();
            let wall_ms = started.elapsed().as_millis() as u64;
            let raw: serde_json::Value = serde_json::from_str(&resp)
                .map_err(|err| format!("python_worker=parse_err({err})"))?;
            if !raw.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                let code = raw
                    .get("winerror")
                    .and_then(|v| v.as_u64())
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "none".to_owned());
                let msg = raw
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown error");
                let detail: String = msg.chars().take(120).collect();
                return Err(format!("python_worker=err(winerror={code}):{detail}"));
            }
            let parsed: T = serde_json::from_value(raw)
                .map_err(|err| format!("python_worker=decode_err({err})"))?;
            Ok((parsed, wall_ms))
        }
    }

    fn slot() -> &'static Mutex<Option<WorkerHandle>> {
        static SLOT: OnceLock<Mutex<Option<WorkerHandle>>> = OnceLock::new();
        SLOT.get_or_init(|| Mutex::new(None))
    }

    pub fn call<T>(payload: serde_json::Value) -> Result<(T, u64, bool), String>
    where
        T: for<'de> Deserialize<'de>,
    {
        let mut guard = slot().lock().unwrap_or_else(|e| e.into_inner());
        let mut reused = false;
        if let Some(handle) = guard.as_mut() {
            if handle.is_alive() {
                reused = true;
            } else if let Some(dead) = guard.take() {
                dead.shutdown();
            }
        }
        if guard.is_none() {
            *guard = Some(WorkerHandle::spawn()?);
        }
        let result = guard
            .as_mut()
            .ok_or_else(|| "python_worker=unavailable".to_owned())?
            .request::<T>(payload);
        match result {
            Ok((parsed, wall_ms)) => Ok((parsed, wall_ms, reused)),
            Err(err) => {
                if !err.starts_with("python_worker=err(")
                    && let Some(dead) = guard.take()
                {
                    dead.shutdown();
                }
                Err(err)
            }
        }
    }

    pub fn call_oneshot<T>(payload: serde_json::Value) -> Result<(T, u64, bool), String>
    where
        T: for<'de> Deserialize<'de>,
    {
        let python = crate::cmd_util::find_embedded_python()
            .ok_or_else(|| "python_worker=missing".to_owned())?;
        let req = serde_json::to_string(&payload)
            .map_err(|err| format!("python_worker=encode_err({err})"))?;
        let started = Instant::now();
        let mut cmd = crate::cmd_util::hidden_std_command(python);
        cmd.args(["-I", "-S", "-X", "utf8", "-c", WORKER_SCRIPT, "--oneshot"])
            .arg(req)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let output = cmd
            .output()
            .map_err(|err| format!("python_worker=spawn_err({err})"))?;
        let wall_ms = started.elapsed().as_millis() as u64;
        let text = String::from_utf8_lossy(&output.stdout);
        let Some(line) = text.lines().rev().find(|l| !l.trim().is_empty()) else {
            return Err(format!("python_worker=empty(status={})", output.status));
        };
        let raw: serde_json::Value =
            serde_json::from_str(line).map_err(|err| format!("python_worker=parse_err({err})"))?;
        if !raw.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            let code = raw
                .get("winerror")
                .and_then(|v| v.as_u64())
                .map(|c| c.to_string())
                .unwrap_or_else(|| "none".to_owned());
            let msg = raw
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown error");
            let detail: String = msg.chars().take(120).collect();
            return Err(format!("python_worker=err(winerror={code}):{detail}"));
        }
        let parsed: T = serde_json::from_value(raw)
            .map_err(|err| format!("python_worker=decode_err({err})"))?;
        Ok((parsed, wall_ms, false))
    }

    pub fn warm_up() {
        std::thread::Builder::new()
            .name("smb-worker-warmup".into())
            .spawn(|| {
                let _ = call::<serde_json::Value>(serde_json::json!({ "op": "ping" }));
            })
            .ok();
    }

    pub fn stat(path: &Path) -> Result<WorkerStatResult, String> {
        #[derive(Deserialize)]
        struct Raw {
            is_dir: bool,
            is_file: bool,
            size: u64,
            #[serde(default)]
            mtime_ns: u64,
            #[serde(default)]
            stat_ms: u64,
            #[serde(default)]
            py_internal_ms: u64,
        }
        let (r, _wall, reused): (Raw, u64, bool) = call(serde_json::json!({
            "op": "stat",
            "path": path.to_string_lossy(),
        }))?;
        Ok(WorkerStatResult {
            is_dir: r.is_dir,
            is_file: r.is_file,
            size: r.size,
            mtime_ns: r.mtime_ns,
            stat_ms: r.stat_ms,
            py_internal_ms: r.py_internal_ms,
            reused,
        })
    }

    pub fn list_dir(path: &Path, max_depth: u8) -> Result<WorkerListDirResult, String> {
        #[derive(Deserialize)]
        struct Raw {
            is_dir: bool,
            entries: Vec<WorkerDirEntry>,
            #[serde(default)]
            stat_ms: u64,
            #[serde(default)]
            scandir_ms: u64,
            #[serde(default)]
            py_internal_ms: u64,
        }
        let (r, wall, reused): (Raw, u64, bool) = call(serde_json::json!({
            "op": "list_dir",
            "path": path.to_string_lossy(),
            "max_depth": max_depth,
        }))?;
        Ok(WorkerListDirResult {
            is_dir: r.is_dir,
            entries: r.entries,
            stat_ms: r.stat_ms,
            scandir_ms: r.scandir_ms,
            py_internal_ms: r.py_internal_ms,
            spawn_overhead_ms: wall.saturating_sub(r.py_internal_ms),
            reused,
        })
    }

    pub fn read_magic(path: &Path, bytes: usize) -> Result<WorkerMagicResult, String> {
        #[derive(Deserialize)]
        struct Raw {
            hex: String,
            magic: String,
            size: usize,
            #[serde(default)]
            py_internal_ms: u64,
        }
        let (r, _wall, reused): (Raw, u64, bool) = call(serde_json::json!({
            "op": "read_magic",
            "path": path.to_string_lossy(),
            "bytes": bytes,
        }))?;
        Ok(WorkerMagicResult {
            hex: r.hex,
            magic: r.magic,
            size: r.size,
            py_internal_ms: r.py_internal_ms,
            reused,
        })
    }

    pub fn read_small_file(path: &Path, max_bytes: usize) -> Result<String, String> {
        #[derive(Deserialize)]
        struct Raw {
            text: String,
        }
        let (r, _wall, _reused): (Raw, u64, bool) = call(serde_json::json!({
            "op": "read_small_file",
            "path": path.to_string_lossy(),
            "max_bytes": max_bytes,
        }))?;
        Ok(r.text)
    }

    pub fn zip_inspect(
        path: &Path,
        read_props: bool,
        check_crc: bool,
    ) -> Result<WorkerZipInspectResult, String> {
        #[derive(Deserialize)]
        struct Raw {
            entry_count: usize,
            #[serde(default)]
            props: BTreeMap<String, String>,
            #[serde(default)]
            crc_ok: bool,
            #[serde(default)]
            bad_member: Option<String>,
            #[serde(default)]
            py_internal_ms: u64,
        }
        let payload = serde_json::json!({
            "op": "zip_inspect",
            "path": path.to_string_lossy(),
            "read_props": read_props,
            "check_crc": check_crc,
        });
        let (r, _wall, reused): (Raw, u64, bool) = if check_crc {
            call_oneshot(payload)?
        } else {
            call(payload)?
        };
        Ok(WorkerZipInspectResult {
            entry_count: r.entry_count,
            props: r.props,
            crc_ok: r.crc_ok,
            bad_member: r.bad_member,
            py_internal_ms: r.py_internal_ms,
            reused,
        })
    }

    pub fn sha256(path: &Path) -> Result<WorkerSha256Result, String> {
        #[derive(Deserialize)]
        struct Raw {
            sha256: String,
            bytes: u64,
            #[serde(default)]
            py_internal_ms: u64,
        }
        let (r, _wall, reused): (Raw, u64, bool) = call_oneshot(serde_json::json!({
            "op": "sha256",
            "path": path.to_string_lossy(),
        }))?;
        Ok(WorkerSha256Result {
            sha256: r.sha256,
            bytes: r.bytes,
            py_internal_ms: r.py_internal_ms,
            reused,
        })
    }
}

#[cfg(not(windows))]
mod imp {
    use std::path::Path;

    use super::*;

    pub fn warm_up() {}

    pub fn stat(_path: &Path) -> Result<WorkerStatResult, String> {
        Err("python_worker=unsupported".to_owned())
    }

    pub fn list_dir(_path: &Path, _max_depth: u8) -> Result<WorkerListDirResult, String> {
        Err("python_worker=unsupported".to_owned())
    }

    pub fn read_magic(_path: &Path, _bytes: usize) -> Result<WorkerMagicResult, String> {
        Err("python_worker=unsupported".to_owned())
    }

    pub fn read_small_file(_path: &Path, _max_bytes: usize) -> Result<String, String> {
        Err("python_worker=unsupported".to_owned())
    }

    pub fn zip_inspect(
        _path: &Path,
        _read_props: bool,
        _check_crc: bool,
    ) -> Result<WorkerZipInspectResult, String> {
        Err("python_worker=unsupported".to_owned())
    }

    pub fn sha256(_path: &Path) -> Result<WorkerSha256Result, String> {
        Err("python_worker=unsupported".to_owned())
    }
}

pub use imp::{list_dir, read_magic, read_small_file, sha256, stat, warm_up, zip_inspect};
