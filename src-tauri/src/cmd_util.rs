use std::ffi::OsStr;
use std::io;
use std::process::{Child, Command};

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
            crate::app_log::log_event(
                "WARN",
                "process",
                "detached spawn breakaway denied (ERROR_ACCESS_DENIED); retrying without breakaway",
            );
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
