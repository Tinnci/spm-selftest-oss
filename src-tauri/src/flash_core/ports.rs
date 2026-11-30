use std::time::{Duration, Instant};

use super::types::{ComPortInfo, FlashEngine};

pub fn parse_pnputil_ports(output: &str) -> Vec<ComPortInfo> {
    let com_re = regex::Regex::new(r"\(COM(\d+)\)").expect("static COM pattern");
    let mut ports = Vec::new();
    let mut current_desc = String::new();
    let flush = |desc: &str, ports: &mut Vec<ComPortInfo>| {
        let Some(captures) = com_re.captures(desc) else {
            return;
        };
        let Ok(port) = captures[1].parse::<u16>() else {
            return;
        };
        if port == 0 {
            return;
        }
        let lower = desc.to_ascii_lowercase();
        let vendor_hint =
            if lower.contains("sprd") || lower.contains("unisoc") || lower.contains("sci ") {
                Some("unisoc".to_owned())
            } else if lower.contains("mediatek")
                || lower.contains("mtk")
                || lower.contains("preloader")
                || lower.contains("da usb vcom")
            {
                Some("mtk".to_owned())
            } else {
                None
            };
        if !ports.iter().any(|existing| existing.port == port) {
            ports.push(ComPortInfo {
                port,
                name: format!("COM{port}"),
                description: desc.trim().to_owned(),
                vendor_hint,
            });
        }
    };
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !current_desc.is_empty() {
                flush(&current_desc, &mut ports);
                current_desc.clear();
            }
            continue;
        }
        if let Some((left, value)) = trimmed.split_once(':') {
            let key = left.trim().to_ascii_lowercase();
            if key.contains("device description") || key.contains("设备描述") {
                current_desc = value.trim().to_owned();
            }
        }
    }
    if !current_desc.is_empty() {
        flush(&current_desc, &mut ports);
    }
    ports.sort_by_key(|item| item.port);
    ports
}

#[cfg(windows)]
pub fn list_com_ports() -> Vec<ComPortInfo> {
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    let system_root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let pnputil = system_root.join("System32").join("pnputil.exe");
    let mut cmd = Command::new(pnputil);
    cmd.args(["/enum-devices", "/connected", "/class", "Ports"])
        .creation_flags(0x0800_0000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let Ok(output) = cmd.output() else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    parse_pnputil_ports(&String::from_utf8_lossy(&output.stdout))
}

#[cfg(not(windows))]
pub fn list_com_ports() -> Vec<ComPortInfo> {
    Vec::new()
}

pub fn matches_engine_port(port: &ComPortInfo, engine: FlashEngine) -> bool {
    match engine {
        FlashEngine::Unisoc => port.vendor_hint.as_deref() == Some("unisoc"),
        FlashEngine::MtkV5 | FlashEngine::MtkV6 => port.vendor_hint.as_deref() == Some("mtk"),
        FlashEngine::Fastboot => false,
    }
}

pub fn wait_for_com_port(
    engine: FlashEngine,
    baseline: &[ComPortInfo],
    timeout: Duration,
    prefer_new: bool,
) -> Result<ComPortInfo, String> {
    let deadline = Instant::now() + timeout;
    loop {
        let current = list_com_ports();
        if let Some(found) = current.iter().find(|port| {
            matches_engine_port(port, engine)
                && (!prefer_new || !baseline.iter().any(|old| old.port == port.port))
        }) {
            return Ok(found.clone());
        }
        if !prefer_new
            && let Some(found) = current
                .iter()
                .find(|port| matches_engine_port(port, engine))
        {
            return Ok(found.clone());
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "Timed out after {}s waiting for a download COM port. Close other download tools (ResearchDownload / SP Flash Tool), check USB drivers, and reconnect the cable.",
                timeout.as_secs()
            ));
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}
