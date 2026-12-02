use std::ffi::OsStr;

#[cfg_attr(not(windows), allow(unused_mut))]
pub fn hidden_std_command(program: impl AsRef<OsStr>) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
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
