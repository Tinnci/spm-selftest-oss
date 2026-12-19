use std::fs::{File, OpenOptions, TryLockError};
use std::io::Read;
use std::path::{Path, PathBuf};

pub struct SingleInstanceGuard {
    file: Option<File>,
    pid_path: Option<PathBuf>,
}

fn pid_sidecar_path(lock_path: &Path) -> PathBuf {
    if lock_path.extension().and_then(|ext| ext.to_str()) == Some("lock") {
        lock_path.with_extension("pid")
    } else {
        let mut name = lock_path
            .file_name()
            .map(|n| n.to_os_string())
            .unwrap_or_default();
        name.push(".pid");
        lock_path.with_file_name(name)
    }
}

fn parse_pid_file(path: &Path) -> Option<u32> {
    let file = File::open(path).ok()?;
    let mut buf = String::new();
    let _ = file.take(64).read_to_string(&mut buf);
    buf.lines()
        .find_map(|line| line.strip_prefix("pid="))
        .and_then(|raw| raw.trim().parse::<u32>().ok())
}

impl SingleInstanceGuard {
    pub fn try_acquire_at(path: &Path) -> Result<Option<Self>, String> {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
            .map_err(|err| err.to_string())?;
        match file.try_lock() {
            Ok(()) => {
                let pid_path = pid_sidecar_path(path);
                let _ = spm_selftest::self_test::storage::write_atomic(
                    &pid_path,
                    format!("pid={}\n", std::process::id()).as_bytes(),
                );
                #[cfg(not(windows))]
                {
                    use std::io::{Seek, SeekFrom, Write};
                    let mut lock_file = &file;
                    let _ = lock_file.set_len(0);
                    let _ = lock_file.seek(SeekFrom::Start(0));
                    let _ = writeln!(lock_file, "pid={}", std::process::id());
                    let _ = lock_file.flush();
                }
                Ok(Some(Self {
                    file: Some(file),
                    pid_path: Some(pid_path),
                }))
            }
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(TryLockError::Error(err)) => Err(err.to_string()),
        }
    }

    pub fn try_acquire_default() -> Result<Option<Self>, String> {
        let path = spm_selftest::self_test::storage::data_file_path("app.instance.lock")?;
        Self::try_acquire_at(&path)
    }

    pub fn read_holder_pid(path: &Path) -> Option<u32> {
        let sidecar = pid_sidecar_path(path);
        if let Some(pid) = parse_pid_file(&sidecar) {
            return Some(pid);
        }
        #[cfg(not(windows))]
        {
            parse_pid_file(path)
        }
        #[cfg(windows)]
        {
            None
        }
    }

    pub fn release(&mut self) {
        if let Some(pid_path) = self.pid_path.take() {
            let _ = std::fs::remove_file(pid_path);
        }
        if let Some(file) = self.file.take() {
            let _ = file.unlock();
        }
    }
}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        self.release();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::path::PathBuf;

    fn temp_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "spm-single-instance-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn advisory_lock_blocks_second_holder_and_releases_on_drop() {
        let dir = temp_dir("acquire");
        let lock_path = dir.join("app.instance.lock");
        let first = SingleInstanceGuard::try_acquire_at(&lock_path)
            .unwrap()
            .expect("first lock acquired");
        assert!(dir.join("app.instance.pid").is_file());
        assert_eq!(
            SingleInstanceGuard::read_holder_pid(&lock_path),
            Some(std::process::id())
        );
        assert!(
            SingleInstanceGuard::try_acquire_at(&lock_path)
                .unwrap()
                .is_none()
        );
        drop(first);
        assert!(!dir.join("app.instance.pid").exists());
        let second = SingleInstanceGuard::try_acquire_at(&lock_path)
            .unwrap()
            .expect("re-acquired after drop");
        drop(second);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn advisory_lock_is_scoped_per_data_dir() {
        let dir_a = temp_dir("a");
        let dir_b = temp_dir("b");
        let _a = SingleInstanceGuard::try_acquire_at(&dir_a.join("app.instance.lock"))
            .unwrap()
            .expect("lock a");
        let _b = SingleInstanceGuard::try_acquire_at(&dir_b.join("app.instance.lock"))
            .unwrap()
            .expect("lock b");
        let _ = std::fs::remove_dir_all(&dir_a);
        let _ = std::fs::remove_dir_all(&dir_b);
    }
}
