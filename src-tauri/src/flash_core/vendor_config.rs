use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use crate::self_test;

use super::resolve::{
    active_scatter_partitions, find_mtk_companion_files, is_remote_path,
    is_v6_cflashtool_config_text, is_v6_flash_mode_xml_text, normalize_lexical_path,
    parse_flash_mode_info, parse_scatter_xml_partition_table, resolve_vendor_engine,
    scatter_partition_field, small_text_file,
};
use super::types::{FlashEngine, MtkFlashMode, ResolvedFirmware};

pub fn rewrite_v6_port(config: &str, port: &str) -> Result<String, String> {
    use quick_xml::{Reader, Writer, XmlVersion, events::Event};

    let mut reader = Reader::from_str(config);
    let mut writer = Writer::new(Vec::with_capacity(config.len() + 32));
    let mut saw_connect = false;
    loop {
        let event = reader.read_event().map_err(|error| error.to_string())?;
        let empty = matches!(event, Event::Empty(_));
        let next = match event {
            Event::Start(mut tag) | Event::Empty(mut tag)
                if tag.name().as_ref() == "connect-args" =>
            {
                saw_connect = true;
                let mut attrs = Vec::new();
                let mut replaced = false;
                for attr in tag.attributes() {
                    let attr = attr.map_err(|error| error.to_string())?;
                    let key = attr.key.as_ref().to_owned();
                    let value = if key == "com_port_name" {
                        replaced = true;
                        port.to_owned()
                    } else {
                        attr.normalized_value(XmlVersion::Implicit1_0)
                            .map_err(|error| error.to_string())?
                            .into_owned()
                    };
                    attrs.push((key, value));
                }
                if !replaced {
                    attrs.push(("com_port_name".to_owned(), port.to_owned()));
                }
                tag.clear_attributes();
                for (key, value) in &attrs {
                    tag.push_attribute((key.as_str(), value.as_str()));
                }
                if empty {
                    Event::Empty(tag)
                } else {
                    Event::Start(tag)
                }
            }
            Event::DocType(_) => return Err("V6 console XML may not contain a DTD.".into()),
            Event::Eof => break,
            other => other,
        };
        writer
            .write_event(next)
            .map_err(|error| error.to_string())?;
    }
    if !saw_connect {
        return Err("V6 configuration is missing <connect-args>.".into());
    }
    String::from_utf8(writer.into_inner()).map_err(|error| error.to_string())
}

pub fn validate_v6(text: &str, port: &str) -> Result<(), String> {
    use quick_xml::{Reader, events::Event};
    let mut xml = Reader::from_str(text);
    let mut stack = Vec::<String>::new();
    let mut port_ok = None;
    let mut writes = 0;
    let mut commands = 0;
    let mut reboots = 0;
    let mut valid_root = false;
    loop {
        let event = xml.read_event().map_err(|error| error.to_string())?;
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(e) | Event::Empty(e) => {
                let name = e.name().as_ref().to_owned();
                let allowed: &[&str] = match stack.last().map(String::as_str) {
                    None if !valid_root => &["cflashtool-config"],
                    Some("cflashtool-config") => &["general", "commands"],
                    Some("general") => &["connect-args", "runtime-parameter", "log-info"],
                    Some("connect-args") => &[
                        "flash-xml",
                        "auth-file",
                        "cert-file",
                        "fmc-file",
                        "fw-file",
                        "per-device-cert-file",
                        "da-file",
                    ],
                    Some("commands") => &["WRITE-PARTITIONS", "REBOOT"],
                    Some("WRITE-PARTITIONS") => &["source-file", "flash_list"],
                    Some("flash_list") => &["pt"],
                    _ => &[],
                };
                if !allowed.contains(&name.as_str()) {
                    return Err(
                        "Use a V6 console XML with WRITE-PARTITIONS and optional REBOOT only."
                            .into(),
                    );
                }
                if name == "cflashtool-config" {
                    valid_root = true;
                }
                if name == "WRITE-PARTITIONS" {
                    writes += 1;
                }
                if name == "commands" {
                    commands += 1;
                }
                let mut local_file = false;
                let mut existing_file = false;
                let mut reboot_version = false;
                let mut reboot_action = false;
                for attr in e.attributes() {
                    let attr = attr.map_err(|error| error.to_string())?;
                    let value = attr
                        .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                        .map_err(|error| error.to_string())?;
                    if name == "REBOOT" {
                        match attr.key.as_ref() {
                            "version" => {
                                let version = value.trim();
                                let decimal = version.strip_prefix(['+', '-']).unwrap_or(version);
                                reboot_version = decimal.bytes().any(|byte| byte.is_ascii_digit())
                                    && decimal
                                        .bytes()
                                        .all(|byte| byte.is_ascii_digit() || byte == b'.')
                                    && decimal.bytes().filter(|byte| *byte == b'.').count() <= 1;
                            }
                            "action" => {
                                reboot_action = matches!(
                                    value.as_ref(),
                                    "DISCONNECT" | "IMMEDIATE" | "WARM-RESET" | "COLD-RESET"
                                );
                            }
                            _ => return Err("Unexpected attribute on V6 REBOOT.".into()),
                        }
                    }
                    if name == "source-file" && attr.key.as_ref() == "file_type" {
                        local_file = value == "LOCAL_FILE";
                    }
                    if name == "source-file" && attr.key.as_ref() == "file_name" {
                        let source = Path::new(value.as_ref());
                        existing_file = source.is_absolute() && source.is_file();
                    }
                    if name == "connect-args"
                        && attr.key.as_ref() == "com_port_name"
                        && port_ok.replace(value.eq_ignore_ascii_case(port)).is_some()
                    {
                        return Err("The V6 configuration may select only one COM port.".into());
                    }
                }
                if name == "REBOOT" {
                    reboots += 1;
                    if reboots != 1 || !reboot_version || !reboot_action {
                        return Err("V6 REBOOT requires one command with a decimal version and a supported uppercase action.".into());
                    }
                }
                if name == "source-file" && !(local_file && existing_file) {
                    return Err("The V6 configuration must use a local source file.".into());
                }
                if !empty {
                    stack.push(name);
                }
            }
            Event::End(_) => {
                stack.pop().ok_or("Unexpected XML close tag.")?;
            }
            Event::DocType(_) => return Err("V6 console XML may not contain a DTD.".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    if !valid_root || port_ok != Some(true) || writes != 1 || commands != 1 || !stack.is_empty() {
        return Err("V6 configuration must contain one WRITE-PARTITIONS command and match the chosen COM port.".into());
    }
    Ok(())
}

pub fn v6_reboot(config: &str, enabled: bool) -> Result<String, String> {
    use quick_xml::{
        Reader, Writer,
        events::{BytesStart, Event},
    };

    let mut reader = Reader::from_str(config);
    let mut writer = Writer::new(Vec::with_capacity(config.len()));
    let mut reboot = None;
    let mut in_commands = false;
    loop {
        let event = reader.read_event().map_err(|error| error.to_string())?;
        match &event {
            Event::Start(tag) if tag.name().as_ref() == "commands" => in_commands = true,
            Event::Empty(tag) | Event::Start(tag) if tag.name().as_ref() == "REBOOT" => {
                if !in_commands {
                    return Err("V6 REBOOT must appear inside <commands>.".into());
                }
                if matches!(event, Event::Start(_))
                    && !reader
                        .read_text(tag.name())
                        .map_err(|error| error.to_string())?
                        .trim()
                        .is_empty()
                {
                    return Err("V6 REBOOT cannot contain content.".into());
                }
                if enabled && reboot.replace(tag.to_owned()).is_some() {
                    return Err("The V6 configuration may contain only one REBOOT command.".into());
                }
                continue;
            }
            Event::End(tag) if tag.name().as_ref() == "commands" => {
                in_commands = false;
                if enabled {
                    let mut command = reboot.take().unwrap_or_else(|| BytesStart::new("REBOOT"));
                    if command.attributes().next().is_none() {
                        command.push_attribute(("version", "1.0"));
                        command.push_attribute(("action", "WARM-RESET"));
                    }
                    writer
                        .write_event(Event::Empty(command))
                        .map_err(|error| error.to_string())?;
                }
            }
            Event::DocType(_) => return Err("V6 console XML may not contain a DTD.".into()),
            Event::Eof => break,
            _ => {}
        }
        writer
            .write_event(event)
            .map_err(|error| error.to_string())?;
    }
    String::from_utf8(writer.into_inner()).map_err(|error| error.to_string())
}

pub fn v6_effective_reboot_action(xml: &str, enabled: bool) -> Option<String> {
    if !enabled {
        return None;
    }
    let rewritten = v6_reboot(xml, true).ok()?;
    let mut reader = quick_xml::Reader::from_str(&rewritten);
    loop {
        match reader.read_event().ok()? {
            quick_xml::events::Event::Empty(tag) | quick_xml::events::Event::Start(tag)
                if tag.name().as_ref() == "REBOOT" =>
            {
                for attr in tag.attributes().flatten() {
                    if attr.key.as_ref() == "action" {
                        let val = attr
                            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            .ok()?;
                        return Some(val.into_owned());
                    }
                }
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
    }
    None
}

fn resolved_local_package_file(resolved: &ResolvedFirmware) -> Option<PathBuf> {
    if resolved.is_archive || resolved.is_remote {
        return None;
    }
    if resolved.normalized_path.is_file() {
        return Some(resolved.normalized_path.clone());
    }
    let rel = resolved.selected_file.as_deref()?;
    Some(resolved.normalized_path.join(rel))
}

pub fn v6_reboot_action_note(
    resolved: &ResolvedFirmware,
    reset: bool,
    chinese: bool,
) -> Option<String> {
    if resolved.engine != Some(FlashEngine::MtkV6) || !reset {
        return None;
    }
    let xml_path = resolved_local_package_file(resolved)?;
    let xml = small_text_file(&xml_path).ok()?;
    if !is_v6_cflashtool_config_text(&xml) {
        return None;
    }
    let action = v6_effective_reboot_action(&xml, true)?;
    if action == "DISCONNECT" {
        Some(if chinese {
            "MTK V6 REBOOT 动作：DISCONNECT（由固件包指定；仅断开连接，不会自动重启）".into()
        } else {
            "MTK V6 REBOOT action: DISCONNECT (supplied by package; disconnects without rebooting)"
                .into()
        })
    } else {
        Some(if chinese {
            format!("MTK V6 REBOOT 动作：{action}")
        } else {
            format!("MTK V6 REBOOT action: {action}")
        })
    }
}

fn rebase_path(path: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    let relative = path.strip_prefix(from).ok()?;
    relative
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
        .then(|| to.join(relative))
}

pub fn v6_rebase_paths(text: &str, mapping: Option<(&Path, &Path)>) -> Result<String, String> {
    use quick_xml::{
        Reader, Writer, XmlVersion,
        events::{BytesText, Event},
    };
    const PATH_FIELDS: &[&str] = &[
        "flash-xml",
        "auth-file",
        "cert-file",
        "fmc-file",
        "fw-file",
        "per-device-cert-file",
        "da-file",
    ];
    let mut reader = Reader::from_str(text);
    let mut writer = Writer::new(Vec::with_capacity(text.len()));
    let mut path_text: Option<String> = None;
    let map = |original: &str| -> Result<String, String> {
        let trimmed = original.trim();
        if trimmed.is_empty() {
            return Ok(original.into());
        }
        let path = Path::new(trimmed);
        if let Some((from, to)) = mapping
            && let Some(copied) = rebase_path(path, from, to)
        {
            if !copied.is_file() {
                return Err(format!("Missing staged firmware file: {}", path.display()));
            }
            return Ok(copied.to_string_lossy().into_owned());
        }
        if is_remote_path(path) || trimmed.starts_with("smb://") {
            return Err(format!(
                "Remote path in V6 XML could not be mapped locally: {}",
                path.display()
            ));
        }
        Ok(original.into())
    };

    loop {
        let event = reader.read_event().map_err(|error| error.to_string())?;
        let empty = matches!(event, Event::Empty(_));
        let write = match event {
            Event::Start(mut tag) | Event::Empty(mut tag) => {
                let name = tag.name();
                if !empty && PATH_FIELDS.contains(&name.as_ref()) {
                    path_text = Some(String::new());
                }
                if name.as_ref() == "source-file" {
                    let mut attributes = Vec::new();
                    for attribute in tag.attributes() {
                        let attribute = attribute.map_err(|error| error.to_string())?;
                        let key = attribute.key.as_ref().to_owned();
                        let original = attribute
                            .normalized_value(XmlVersion::Implicit1_0)
                            .map_err(|error| error.to_string())?;
                        let value = if key == "file_name" {
                            map(&original)?
                        } else {
                            original.into_owned()
                        };
                        attributes.push((key, value));
                    }
                    tag.clear_attributes();
                    for (name, value) in &attributes {
                        tag.push_attribute((name.as_str(), value.as_str()));
                    }
                }
                if empty {
                    Event::Empty(tag)
                } else {
                    Event::Start(tag)
                }
            }
            Event::Text(value) if path_text.is_some() => {
                if let Some(path) = &mut path_text {
                    path.push_str(&value.xml_content(XmlVersion::Implicit1_0));
                }
                continue;
            }
            Event::GeneralRef(reference) if path_text.is_some() => {
                let raw = format!("&{};", reference.into_inner());
                if let Some(path) = &mut path_text {
                    path.push_str(
                        &quick_xml::escape::unescape(&raw).map_err(|error| error.to_string())?,
                    );
                }
                continue;
            }
            Event::CData(value) if path_text.is_some() => {
                if let Some(path) = &mut path_text {
                    path.push_str(&value.xml_content(XmlVersion::Implicit1_0));
                }
                continue;
            }
            Event::End(end) => {
                if let Some(path) = path_text.take() {
                    let mapped = map(&path)?;
                    writer
                        .write_event(Event::Text(BytesText::new(&mapped)))
                        .map_err(|error| error.to_string())?;
                }
                Event::End(end)
            }
            Event::DocType(_) => return Err("V6 console XML may not contain a DTD.".into()),
            Event::Eof => break,
            other => other,
        };
        writer
            .write_event(write)
            .map_err(|error| error.to_string())?;
    }
    String::from_utf8(writer.into_inner()).map_err(|error| error.to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MtkFlashModeDecision {
    pub requested: MtkFlashMode,
    pub effective: MtkFlashMode,
    pub fallback_reason: Option<&'static str>,
}

pub fn resolve_mtk_flash_mode(
    requested: Option<MtkFlashMode>,
    has_selected_partitions: bool,
    is_v6_console_xml: bool,
) -> MtkFlashModeDecision {
    let requested = requested.unwrap_or_default();
    if requested == MtkFlashMode::DownloadOnly {
        return MtkFlashModeDecision {
            requested,
            effective: MtkFlashMode::DownloadOnly,
            fallback_reason: None,
        };
    }
    if has_selected_partitions {
        return MtkFlashModeDecision {
            requested,
            effective: MtkFlashMode::DownloadOnly,
            fallback_reason: Some("selected_partitions"),
        };
    }
    if is_v6_console_xml {
        return MtkFlashModeDecision {
            requested,
            effective: MtkFlashMode::DownloadOnly,
            fallback_reason: Some("v6_console_xml"),
        };
    }
    MtkFlashModeDecision {
        requested,
        effective: MtkFlashMode::FirmwareUpgrade,
        fallback_reason: None,
    }
}

pub fn mtk_flash_mode_note(decision: MtkFlashModeDecision, chinese: bool) -> String {
    match (decision.effective, decision.fallback_reason) {
        (MtkFlashMode::FirmwareUpgrade, _) => {
            if chinese {
                "MTK 模式：Firmware Upgrade（重建分区布局并清空用户数据）".into()
            } else {
                "MTK Mode: Firmware Upgrade (rebuilds layout and wipes user data)".into()
            }
        }
        (MtkFlashMode::DownloadOnly, Some("selected_partitions")) => {
            if chinese {
                "MTK 模式：Download Only（已勾选指定分区，自动从 Firmware Upgrade 回落）".into()
            } else {
                "MTK Mode: Download Only (auto fallback from Firmware Upgrade for partial partition selection)".into()
            }
        }
        (MtkFlashMode::DownloadOnly, Some("v6_console_xml")) => {
            if chinese {
                "MTK 模式：Download Only（控制台 XML 仅支持 WRITE-PARTITIONS，自动从 Firmware Upgrade 回落）".into()
            } else {
                "MTK Mode: Download Only (auto fallback from Firmware Upgrade for V6 console XML)"
                    .into()
            }
        }
        (MtkFlashMode::DownloadOnly, _) => {
            if chinese {
                "MTK 模式：Download Only（仅写入启用分区）".into()
            } else {
                "MTK Mode: Download Only (writes enabled partitions only)".into()
            }
        }
    }
}

pub fn build_v6_firmware_upgrade_args(
    flash_xml: &Path,
    port: Option<u16>,
    auth: Option<&Path>,
    reset: bool,
) -> Vec<OsString> {
    let mut args = vec![
        OsString::from("-c"),
        OsString::from("firmware-upgrade"),
        OsString::from("-f"),
        flash_xml.as_os_str().to_os_string(),
    ];
    if let Some(p) = port.filter(|&p| p > 0) {
        args.push(OsString::from("-p"));
        args.push(OsString::from(format!("COM{p}")));
    }
    if let Some(auth_path) = auth {
        args.push(OsString::from("-a"));
        args.push(auth_path.as_os_str().to_os_string());
    }
    if reset {
        args.push(OsString::from("-b"));
    }
    args
}

pub fn v5_config(
    chip: &str,
    storage: &str,
    port: &str,
    scatter: &Path,
    da: &Path,
    auth: Option<&Path>,
) -> String {
    v5_config_with_mode(
        chip,
        storage,
        port,
        scatter,
        da,
        auth,
        MtkFlashMode::DownloadOnly,
    )
}

pub fn v5_config_with_mode(
    chip: &str,
    storage: &str,
    port: &str,
    scatter: &Path,
    da: &Path,
    auth: Option<&Path>,
    mode: MtkFlashMode,
) -> String {
    let xml = |path: &Path| quick_xml::escape::escape(path.to_string_lossy()).into_owned();
    let auth = auth
        .map(|path| format!("<authentication>{}</authentication>", xml(path)))
        .unwrap_or_default();
    let port_attr = if port.trim().is_empty() {
        String::new()
    } else {
        format!(" com-port=\"{}\"", quick_xml::escape::escape(port.trim()))
    };
    let command_tag = match mode {
        MtkFlashMode::FirmwareUpgrade => {
            "<firmware-upgrade><scene>FIRMWARE_UPGRADE</scene></firmware-upgrade>"
        }
        MtkFlashMode::DownloadOnly => "<download-only/>",
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<flashtool-config version="2.0"><general>
<chip-name>{chip}</chip-name><storage-type>{storage}</storage-type>
<download-agent>{}</download-agent><scatter>{}</scatter>{auth}
<connection type="BromUSB" high-speed="true" power="AutoDetect"{port_attr} brom_timeout_ms="60000" da_timeout_ms="60000" />
<checksum-level>both</checksum-level></general>
<commands>{command_tag}</commands></flashtool-config>"#,
        xml(da),
        xml(scatter)
    )
}

pub fn update_v5_option_ini(original: &[u8], reset: bool) -> Vec<u8> {
    let desired = if reset {
        b"true".as_slice()
    } else {
        b"false".as_slice()
    };
    let mut updated = Vec::with_capacity(original.len() + 48);
    let mut replaced = false;
    for line in original.split_inclusive(|byte| *byte == b'\n') {
        let trimmed = line.trim_ascii();
        if let Some(equals) = trimmed.iter().position(|byte| *byte == b'=')
            && trimmed[..equals]
                .trim_ascii_end()
                .eq_ignore_ascii_case(b"AutoRebootAfterDL")
        {
            if !replaced {
                let ending: &[u8] = if line.ends_with(b"\r\n") {
                    b"\r\n"
                } else if line.ends_with(b"\n") {
                    b"\n"
                } else {
                    b""
                };
                updated.extend_from_slice(b"AutoRebootAfterDL=");
                updated.extend_from_slice(desired);
                updated.extend_from_slice(ending);
                replaced = true;
            }
            continue;
        }
        updated.extend_from_slice(line);
    }
    if replaced {
        return updated;
    }

    updated.clear();
    for line in original.split_inclusive(|byte| *byte == b'\n') {
        updated.extend_from_slice(line);
        if !replaced && line.trim_ascii().eq_ignore_ascii_case(b"[Download]") {
            if !line.ends_with(b"\n") {
                updated.extend_from_slice(b"\r\n");
            }
            updated.extend_from_slice(b"AutoRebootAfterDL=");
            updated.extend_from_slice(desired);
            updated.extend_from_slice(b"\r\n");
            replaced = true;
        }
    }
    if replaced {
        return updated;
    }

    if !original.is_empty() && !original.ends_with(b"\n") {
        updated.extend_from_slice(b"\r\n");
    }
    updated.extend_from_slice(b"[Download]\r\nAutoRebootAfterDL=");
    updated.extend_from_slice(desired);
    updated.extend_from_slice(b"\r\n");
    updated
}

pub struct V5OptionIniGuard {
    path: PathBuf,
    original: Option<Vec<u8>>,
}

impl V5OptionIniGuard {
    pub fn apply(exe: &Path, reset: bool) -> Result<Self, String> {
        let dir = exe
            .parent()
            .ok_or("Missing SP Flash Tool V5 installation directory.")?;
        let path = dir.join("option.ini");
        let original = match fs::read(&path) {
            Ok(bytes) => Some(bytes),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => {
                return Err(format!(
                    "Could not read {} for AutoRebootAfterDL: {error}",
                    path.display()
                ));
            }
        };
        let next = update_v5_option_ini(original.as_deref().unwrap_or(b""), reset);
        fs::write(&path, next).map_err(|error| {
            format!(
                "Could not update {} for AutoRebootAfterDL: {error}",
                path.display()
            )
        })?;
        Ok(Self { path, original })
    }
}

impl Drop for V5OptionIniGuard {
    fn drop(&mut self) {
        if let Some(bytes) = &self.original {
            let _ = fs::write(&self.path, bytes);
        } else {
            let _ = fs::remove_file(&self.path);
        }
    }
}

const MAX_V5_LOG_TAIL_BYTES: u64 = 128 * 1024;

pub fn v5_trace_log_root(exe: &Path) -> Option<PathBuf> {
    if let Some(dir) = exe.parent() {
        let ini_path = dir.join("option.ini");
        if let Ok(bytes) = fs::read(&ini_path) {
            let text = String::from_utf8_lossy(&bytes);
            let mut in_trace = false;
            for line in text.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with(';') || trimmed.starts_with('#') {
                    continue;
                }
                if trimmed.starts_with('[') && trimmed.ends_with(']') {
                    in_trace = trimmed.eq_ignore_ascii_case("[Trace]");
                    continue;
                }
                if in_trace
                    && let Some((key, value)) = trimmed.split_once('=')
                    && key.trim().eq_ignore_ascii_case("LogPath")
                {
                    let cleaned = value
                        .trim()
                        .trim_matches(|ch| ch == '"' || ch == '\'')
                        .trim();
                    if !cleaned.is_empty() {
                        return Some(PathBuf::from(cleaned));
                    }
                }
            }
        }
    }
    if cfg!(target_os = "windows") {
        Some(PathBuf::from(r"C:\ProgramData\SP_FT_Logs"))
    } else {
        None
    }
}

pub fn snapshot_existing_v5_dumps(log_root: &Path) -> HashSet<String> {
    let mut existing = HashSet::new();
    let Ok(entries) = fs::read_dir(log_root) else {
        return existing;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("SP_FT_Dump_") {
            existing.insert(name);
        }
    }
    existing
}

fn is_v5_dump_log_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    (upper.starts_with("GLB_") && upper.ends_with(".LOG"))
        || upper == "QT_FLASH_TOOL.LOG"
        || upper == "BROM_DLL_V5.LOG"
}

fn read_v5_log_tail_lines(path: &Path, max_lines: usize) -> Option<Vec<String>> {
    if max_lines == 0 {
        return Some(Vec::new());
    }
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let mut file = fs::File::open(path).ok()?;
    let len = meta.len();
    let start = len.saturating_sub(MAX_V5_LOG_TAIL_BYTES);
    if start > 0 {
        file.seek(SeekFrom::Start(start)).ok()?;
    }
    let mut buf = Vec::new();
    file.take(MAX_V5_LOG_TAIL_BYTES)
        .read_to_end(&mut buf)
        .ok()?;
    let text = String::from_utf8_lossy(&buf);
    let content = if start > 0 {
        text.split_once('\n').map_or("", |(_, rest)| rest)
    } else {
        &text
    };
    let mut lines: Vec<String> = content.lines().map(str::to_owned).collect();
    if lines.len() > max_lines {
        let drop_count = lines.len() - max_lines;
        lines.drain(..drop_count);
    }
    Some(lines)
}

pub fn snapshot_new_v5_dump_tail(
    log_root: &Path,
    existing: &HashSet<String>,
    tail_lines: usize,
) -> Option<(PathBuf, Vec<String>)> {
    let entries = fs::read_dir(log_root).ok()?;
    let mut newest: Option<(SystemTime, String, PathBuf)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("SP_FT_Dump_") || existing.contains(&name) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let replace = newest
            .as_ref()
            .is_none_or(|(best_time, best_name, _)| (modified, &name) > (*best_time, best_name));
        if replace {
            newest = Some((modified, name, path));
        }
    }
    let (_, _, dump_dir) = newest?;

    let mut log_files: Vec<(u8, String, PathBuf)> = Vec::new();
    if let Ok(files) = fs::read_dir(&dump_dir) {
        for entry in files.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_v5_dump_log_name(&name) {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let upper = name.to_ascii_uppercase();
            let rank = if upper.starts_with("GLB_") {
                0
            } else if upper == "QT_FLASH_TOOL.LOG" {
                1
            } else {
                2
            };
            log_files.push((rank, name, path));
        }
    }
    log_files.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));

    let mut output = Vec::new();
    for (_, name, path) in log_files {
        let Some(lines) = read_v5_log_tail_lines(&path, tail_lines) else {
            continue;
        };
        if lines.is_empty() {
            continue;
        }
        output.push(format!("--- {name} (tail) ---"));
        output.extend(lines);
    }
    Some((dump_dir, output))
}

pub fn research_profile(original: &[u8], reset: bool) -> Result<Vec<u8>, String> {
    let settings = [
        (b"PowerOff".as_slice(), if reset { b'0' } else { b'1' }),
        (b"Reset".as_slice(), if reset { b'1' } else { b'0' }),
        (b"WriteEfuse".as_slice(), b'0'),
    ];
    let mut seen = [false; 3];
    let mut in_options = false;
    let mut updated = Vec::with_capacity(original.len());
    for line in original.split_inclusive(|byte| *byte == b'\n') {
        let text = line.trim_ascii();
        if text.starts_with(b"[") {
            in_options = text.eq_ignore_ascii_case(b"[Options]");
        }
        if in_options
            && let Some(equals) = text.iter().position(|byte| *byte == b'=')
            && let Some((index, &(key, value))) = settings
                .iter()
                .enumerate()
                .find(|(_, (key, _))| text[..equals].trim_ascii_end().eq_ignore_ascii_case(key))
        {
            if std::mem::replace(&mut seen[index], true) {
                return Err("Duplicate setting in the installed ResearchDownload profile.".into());
            }
            updated.extend_from_slice(key);
            updated.extend_from_slice(&[b'=', value, b'\r', b'\n']);
        } else {
            updated.extend_from_slice(line);
        }
    }
    if !seen.into_iter().all(|found| found) {
        return Err(
            "The installed ResearchDownload profile is missing required device-action settings."
                .into(),
        );
    }
    Ok(updated)
}

pub fn summarize_research_storage(original: &[u8], chinese: bool) -> String {
    let text = String::from_utf8_lossy(original);
    let mut in_options = false;
    let mut erase_all = None;
    let mut repartition = None;
    let mut active_erase_keys: Vec<String> = Vec::new();

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_options = trimmed.eq_ignore_ascii_case("[Options]");
            continue;
        }
        let Some((raw_key, raw_val)) = trimmed.split_once('=') else {
            continue;
        };
        let key = raw_key.trim();
        let val = raw_val.trim();
        if in_options {
            if key.eq_ignore_ascii_case("EraseAll") {
                erase_all = Some(val.to_owned());
            } else if key.eq_ignore_ascii_case("Repartition") {
                repartition = Some(val.to_owned());
            }
        }
        if val == "1" && !key.eq_ignore_ascii_case("EraseAll") {
            let upper = key.to_ascii_uppercase();
            if (upper == "USERDATA" || upper.starts_with("ERASE"))
                && !active_erase_keys
                    .iter()
                    .any(|existing| existing.eq_ignore_ascii_case(key))
            {
                active_erase_keys.push(key.to_owned());
            }
        }
    }

    let erase_all_val = erase_all.as_deref().unwrap_or("?");
    let repartition_val = repartition.as_deref().unwrap_or("?");
    let may_modify =
        erase_all_val == "1" || repartition_val == "1" || !active_erase_keys.is_empty();

    if chinese {
        let mut out = format!("配置摘要：EraseAll={erase_all_val}, Repartition={repartition_val}");
        if !active_erase_keys.is_empty() {
            out.push_str(&format!(
                "，已启用分区/擦除项：{}",
                active_erase_keys.join(", ")
            ));
        }
        out.push_str(if may_modify {
            "（可能重新分区或清除用户数据）"
        } else {
            "（未启用整片擦除或重分区）"
        });
        out
    } else {
        let mut out = format!("Profile: EraseAll={erase_all_val}, Repartition={repartition_val}");
        if !active_erase_keys.is_empty() {
            out.push_str(&format!(
                ", active erase/userdata entries: {}",
                active_erase_keys.join(", ")
            ));
        }
        out.push_str(if may_modify {
            " (may repartition or erase user data)"
        } else {
            " (no full erase or repartition configured)"
        });
        out
    }
}

pub fn research_storage_summary(desktop_dir: Option<&Path>, chinese: bool) -> Option<String> {
    let exe = resolve_vendor_engine(FlashEngine::Unisoc, desktop_dir)?;
    let profile = exe.parent()?.join("Setting").join("ResearchDownload.ini");
    let bytes = fs::read(profile).ok()?;
    Some(summarize_research_storage(&bytes, chinese))
}

pub fn summarize_v5_scatter_storage(scatter_text: &str, chinese: bool) -> String {
    let mut active: Vec<String> = Vec::new();
    for (partition, _) in active_scatter_partitions(scatter_text) {
        if let Some(name) = scatter_partition_field(partition, "partition_name") {
            let lower = name.to_ascii_lowercase();
            if (lower == "userdata" || lower == "metadata")
                && !active.iter().any(|item| item.eq_ignore_ascii_case(name))
            {
                active.push(name.to_owned());
            }
        }
    }
    if active.is_empty() {
        if chinese {
            "存储摘要：MTK V5 Download Only 未启用 userdata/metadata 下载".into()
        } else {
            "Storage: MTK V5 Download Only does not enable userdata/metadata".into()
        }
    } else if chinese {
        format!(
            "存储摘要：MTK V5 Download Only 包含 {}（可能覆盖用户数据）",
            active.join(", ")
        )
    } else {
        format!(
            "Storage: MTK V5 Download Only includes {} (may overwrite user data)",
            active.join(", ")
        )
    }
}

pub fn summarize_v6_xml_storage(xml: &str, chinese: bool) -> String {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut in_flash_list = false;
    let mut total_pts = 0_usize;
    let mut active: Vec<String> = Vec::new();
    while let Ok(event) = reader.read_event() {
        match event {
            quick_xml::events::Event::Start(tag) if tag.name().as_ref() == "flash_list" => {
                in_flash_list = true;
            }
            quick_xml::events::Event::End(tag) if tag.name().as_ref() == "flash_list" => {
                in_flash_list = false;
            }
            quick_xml::events::Event::Empty(tag) | quick_xml::events::Event::Start(tag)
                if in_flash_list && tag.name().as_ref() == "pt" =>
            {
                total_pts += 1;
                for attr in tag.attributes().flatten() {
                    if attr.key.as_ref() == "name"
                        && let Ok(val) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                    {
                        let name = val.into_owned();
                        let lower = name.to_ascii_lowercase();
                        if (lower == "userdata" || lower == "metadata")
                            && !active.iter().any(|item| item.eq_ignore_ascii_case(&name))
                        {
                            active.push(name);
                        }
                    }
                }
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
    }
    if !active.is_empty() {
        if chinese {
            format!(
                "存储摘要：MTK V6 WRITE-PARTITIONS 包含 {}（可能覆盖用户数据）",
                active.join(", ")
            )
        } else {
            format!(
                "Storage: MTK V6 WRITE-PARTITIONS includes {} (may overwrite user data)",
                active.join(", ")
            )
        }
    } else if total_pts > 0 {
        if chinese {
            "存储摘要：MTK V6 WRITE-PARTITIONS 未列出 userdata/metadata".into()
        } else {
            "Storage: MTK V6 WRITE-PARTITIONS does not list userdata/metadata".into()
        }
    } else if chinese {
        "存储摘要：MTK V6 分区列表由 flash-xml 决定（请确认是否包含 userdata）".into()
    } else {
        "Storage: MTK V6 partition list comes from flash-xml (verify whether userdata is included)"
            .into()
    }
}

pub fn package_storage_summary(
    resolved: &ResolvedFirmware,
    desktop_dir: Option<&Path>,
    chinese: bool,
) -> Option<String> {
    match resolved.engine {
        Some(FlashEngine::Unisoc) => research_storage_summary(desktop_dir, chinese),
        Some(FlashEngine::MtkV5) => {
            let scatter = resolved_local_package_file(resolved)?;
            let text = small_text_file(&scatter).ok()?;
            Some(summarize_v5_scatter_storage(&text, chinese))
        }
        Some(FlashEngine::MtkV6) => {
            let xml_path = resolved_local_package_file(resolved)?;
            let text = small_text_file(&xml_path).ok()?;
            if is_v6_flash_mode_xml_text(&text) {
                let info = parse_flash_mode_info(&text).ok()?;
                let scatter_rel = info.scatter.as_deref()?;
                let scatter_path = normalize_lexical_path(
                    &xml_path
                        .parent()
                        .unwrap_or(xml_path.as_path())
                        .join(scatter_rel),
                );
                let scatter_text = small_text_file(&scatter_path).ok()?;
                let parts = parse_scatter_xml_partition_table(&scatter_text, scatter_path.parent());
                let active: Vec<String> = parts
                    .into_iter()
                    .filter(|p| p.default_enabled)
                    .filter(|p| {
                        let lower = p.name.to_ascii_lowercase();
                        lower == "userdata" || lower == "metadata"
                    })
                    .map(|p| p.name)
                    .collect();
                return Some(if !active.is_empty() {
                    if chinese {
                        format!(
                            "存储摘要：MTK V6 包含 {}（可能覆盖用户数据）",
                            active.join(", ")
                        )
                    } else {
                        format!(
                            "Storage: MTK V6 includes {} (may overwrite user data)",
                            active.join(", ")
                        )
                    }
                } else if chinese {
                    "存储摘要：MTK V6 未启用 userdata/metadata".into()
                } else {
                    "Storage: MTK V6 does not enable userdata/metadata".into()
                });
            }
            Some(summarize_v6_xml_storage(&text, chinese))
        }
        _ => None,
    }
}

pub fn filter_v5_scatter(scatter_text: &str, selected: &[String]) -> Result<String, String> {
    if selected.is_empty() {
        return Err("Select at least one partition to flash.".into());
    }
    let mut parts = scatter_text.split("- partition_index:");
    let Some(header) = parts.next() else {
        return Err("Scatter file is empty.".into());
    };
    let mut output = String::with_capacity(scatter_text.len() + 64);
    output.push_str(header);
    let mut matched = 0_usize;

    for block in parts {
        output.push_str("- partition_index:");
        let partition_name = scatter_partition_field(block, "partition_name");
        let file_name = scatter_partition_field(block, "file_name");
        let has_file = file_name.is_some_and(|f| !f.is_empty() && !f.eq_ignore_ascii_case("NONE"));
        let is_selected = has_file
            && partition_name
                .is_some_and(|name| selected.iter().any(|item| item.eq_ignore_ascii_case(name)));
        if is_selected {
            matched += 1;
        }
        let target_val = if is_selected { "true" } else { "false" };
        let mut saw_is_download = false;
        for line in block.split_inclusive('\n') {
            let trimmed = line.trim();
            if let Some((key, _)) = trimmed.split_once(':')
                && key.trim() == "is_download"
            {
                saw_is_download = true;
                let indent_len = line.len() - line.trim_start().len();
                let indent = &line[..indent_len];
                let ending = if line.ends_with("\r\n") {
                    "\r\n"
                } else if line.ends_with('\n') {
                    "\n"
                } else {
                    ""
                };
                output.push_str(indent);
                output.push_str("is_download: ");
                output.push_str(target_val);
                output.push_str(ending);
            } else {
                output.push_str(line);
            }
        }
        if !saw_is_download && has_file {
            if !output.ends_with('\n') {
                output.push('\n');
            }
            output.push_str("  is_download: ");
            output.push_str(target_val);
            output.push('\n');
        }
    }

    if matched == 0 {
        return Err("None of the selected partitions matched the scatter file.".into());
    }
    Ok(output)
}

pub fn build_v6_console_config_from_flash_mode(
    flash_xml_path: &Path,
    flash_xml_text: &str,
    v6_log_dir: &Path,
    include_disabled_with_file: bool,
) -> Result<String, String> {
    use quick_xml::{
        Writer,
        events::{BytesDecl, BytesEnd, BytesStart, BytesText, Event},
    };

    let info = parse_flash_mode_info(flash_xml_text)?;
    let flash_dir = flash_xml_path
        .parent()
        .ok_or("MTK V6 flash.xml has no parent directory.")?;
    let scatter_rel = info
        .scatter
        .as_deref()
        .ok_or("MTK V6 flash.xml is missing <scatter>.")?;
    let scatter_path = normalize_lexical_path(&flash_dir.join(scatter_rel));
    if !scatter_path.is_file() {
        return Err(format!(
            "MTK V6 scatter XML referenced by flash.xml was not found: {}",
            scatter_path.display()
        ));
    }
    let scatter_dir = scatter_path
        .parent()
        .ok_or("MTK V6 scatter XML has no parent directory.")?;
    let scatter_text = small_text_file(&scatter_path)?;
    let partitions = parse_scatter_xml_partition_table(&scatter_text, Some(scatter_dir));
    let mut pt_entries: Vec<(String, PathBuf)> = Vec::new();
    for part in partitions {
        if !include_disabled_with_file && !part.default_enabled {
            continue;
        }
        let img_path = normalize_lexical_path(&scatter_dir.join(&part.file_name));
        if !img_path.is_file() {
            if part.default_enabled {
                return Err(format!(
                    "Missing image '{}' for partition '{}' in {}",
                    part.file_name,
                    part.name,
                    scatter_dir.display()
                ));
            }
            continue;
        }
        pt_entries.push((part.name, img_path));
    }
    if pt_entries.is_empty() {
        return Err("No downloadable partitions found in MTK V6 scatter XML.".into());
    }

    let (_, auth_path) = find_mtk_companion_files(flash_dir, None);
    let auth_str = auth_path
        .map(|p| normalize_lexical_path(&p).to_string_lossy().into_owned())
        .unwrap_or_default();
    let flash_xml_str = normalize_lexical_path(flash_xml_path)
        .to_string_lossy()
        .into_owned();
    let scatter_str = scatter_path.to_string_lossy().into_owned();
    let log_dir_str = normalize_lexical_path(v6_log_dir)
        .to_string_lossy()
        .into_owned();
    let system_os = if cfg!(target_os = "windows") {
        "WINDOWS"
    } else {
        "LINUX"
    };

    let mut writer = Writer::new_with_indent(Vec::with_capacity(2048), b' ', 2);
    writer
        .write_event(Event::Decl(BytesDecl::new("1.0", Some("utf-8"), None)))
        .map_err(|e| e.to_string())?;

    let mut root = BytesStart::new("cflashtool-config");
    root.push_attribute(("version", "1.0"));
    writer
        .write_event(Event::Start(root))
        .map_err(|e| e.to_string())?;

    writer
        .write_event(Event::Start(BytesStart::new("general")))
        .map_err(|e| e.to_string())?;

    let mut connect = BytesStart::new("connect-args");
    connect.push_attribute(("version", "1.0"));
    connect.push_attribute(("com_port_name", ""));
    connect.push_attribute(("com_port_type", "USB-PCIE"));
    connect.push_attribute(("timeout_ms", "60000"));
    connect.push_attribute(("conn_stage", "2nd DA"));
    writer
        .write_event(Event::Start(connect))
        .map_err(|e| e.to_string())?;

    for (tag, val) in [
        ("flash-xml", flash_xml_str.as_str()),
        ("auth-file", auth_str.as_str()),
        ("cert-file", ""),
    ] {
        writer
            .write_event(Event::Start(BytesStart::new(tag)))
            .map_err(|e| e.to_string())?;
        if !val.is_empty() {
            writer
                .write_event(Event::Text(BytesText::new(val)))
                .map_err(|e| e.to_string())?;
        }
        writer
            .write_event(Event::End(BytesEnd::new(tag)))
            .map_err(|e| e.to_string())?;
    }
    writer
        .write_event(Event::End(BytesEnd::new("connect-args")))
        .map_err(|e| e.to_string())?;

    let mut runtime = BytesStart::new("runtime-parameter");
    runtime.push_attribute(("version", "1.0"));
    runtime.push_attribute(("da_log_level", "INFO"));
    runtime.push_attribute(("system_os", system_os));
    runtime.push_attribute(("battery_status", "0"));
    runtime.push_attribute(("log_channel", "UART"));
    runtime.push_attribute(("checksum_level", "1"));
    writer
        .write_event(Event::Empty(runtime))
        .map_err(|e| e.to_string())?;

    let mut log_info = BytesStart::new("log-info");
    log_info.push_attribute(("version", "1.0"));
    log_info.push_attribute(("log_path", log_dir_str.as_str()));
    log_info.push_attribute(("clean_hours", "2"));
    writer
        .write_event(Event::Empty(log_info))
        .map_err(|e| e.to_string())?;

    writer
        .write_event(Event::End(BytesEnd::new("general")))
        .map_err(|e| e.to_string())?;

    writer
        .write_event(Event::Start(BytesStart::new("commands")))
        .map_err(|e| e.to_string())?;

    let mut write_parts = BytesStart::new("WRITE-PARTITIONS");
    write_parts.push_attribute(("version", "1.0"));
    writer
        .write_event(Event::Start(write_parts))
        .map_err(|e| e.to_string())?;

    let mut source_file = BytesStart::new("source-file");
    source_file.push_attribute(("version", "1.0"));
    source_file.push_attribute(("file_type", "LOCAL_FILE"));
    source_file.push_attribute(("file_name", scatter_str.as_str()));
    writer
        .write_event(Event::Empty(source_file))
        .map_err(|e| e.to_string())?;

    writer
        .write_event(Event::Start(BytesStart::new("flash_list")))
        .map_err(|e| e.to_string())?;
    for (name, img_path) in pt_entries {
        let mut pt = BytesStart::new("pt");
        pt.push_attribute(("name", name.as_str()));
        writer
            .write_event(Event::Start(pt))
            .map_err(|e| e.to_string())?;
        writer
            .write_event(Event::Text(BytesText::new(&img_path.to_string_lossy())))
            .map_err(|e| e.to_string())?;
        writer
            .write_event(Event::End(BytesEnd::new("pt")))
            .map_err(|e| e.to_string())?;
    }
    writer
        .write_event(Event::End(BytesEnd::new("flash_list")))
        .map_err(|e| e.to_string())?;

    writer
        .write_event(Event::End(BytesEnd::new("WRITE-PARTITIONS")))
        .map_err(|e| e.to_string())?;
    writer
        .write_event(Event::End(BytesEnd::new("commands")))
        .map_err(|e| e.to_string())?;
    writer
        .write_event(Event::End(BytesEnd::new("cflashtool-config")))
        .map_err(|e| e.to_string())?;

    String::from_utf8(writer.into_inner()).map_err(|e| e.to_string())
}

pub fn filter_v6_partitions(xml: &str, selected: &[String]) -> Result<String, String> {
    use quick_xml::{Reader, Writer, XmlVersion, events::Event};

    if selected.is_empty() {
        return Err("Select at least one partition to flash.".into());
    }
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Vec::with_capacity(xml.len()));
    let mut in_flash_list = false;
    let mut skip_depth = 0_usize;
    let mut kept = 0_usize;

    loop {
        let event = reader.read_event().map_err(|error| error.to_string())?;
        if skip_depth > 0 {
            match event {
                Event::Start(_) => skip_depth += 1,
                Event::End(_) => skip_depth -= 1,
                Event::DocType(_) => return Err("V6 console XML may not contain a DTD.".into()),
                Event::Eof => break,
                _ => {}
            }
            continue;
        }
        match &event {
            Event::Start(tag) if tag.name().as_ref() == "flash_list" => {
                in_flash_list = true;
            }
            Event::End(tag) if tag.name().as_ref() == "flash_list" => {
                in_flash_list = false;
            }
            Event::Empty(tag) | Event::Start(tag)
                if in_flash_list && tag.name().as_ref() == "pt" =>
            {
                let mut matched = false;
                for attr in tag.attributes() {
                    let attr = attr.map_err(|error| error.to_string())?;
                    if attr.key.as_ref() == "name" {
                        let val = attr
                            .normalized_value(XmlVersion::Implicit1_0)
                            .map_err(|error| error.to_string())?;
                        if selected.iter().any(|item| item.eq_ignore_ascii_case(&val)) {
                            matched = true;
                        }
                    }
                }
                if matched {
                    kept += 1;
                } else {
                    if matches!(event, Event::Start(_)) {
                        skip_depth = 1;
                    }
                    continue;
                }
            }
            Event::DocType(_) => return Err("V6 console XML may not contain a DTD.".into()),
            Event::Eof => break,
            _ => {}
        }
        writer
            .write_event(event)
            .map_err(|error| error.to_string())?;
    }

    if kept == 0 {
        return Err("None of the selected partitions matched the MTK V6 XML flash_list.".into());
    }
    String::from_utf8(writer.into_inner()).map_err(|error| error.to_string())
}

pub fn stage_research_tool(exe: &Path, runtime: &Path, reset: bool) -> Result<PathBuf, String> {
    let source = exe
        .parent()
        .ok_or("Missing ResearchDownload installation directory.")?;
    for folder in ["App", "System", "Setting"] {
        self_test::copy_tree(&source.join(folder), &runtime.join(folder))
            .map_err(|error| error.to_string())?;
    }
    let profile = runtime.join("Setting/ResearchDownload.ini");
    let original = fs::read(&profile).map_err(|error| error.to_string())?;
    fs::write(profile, research_profile(&original, reset)?).map_err(|error| error.to_string())?;
    let staged = runtime.join("CmdDloader.exe");
    fs::copy(exe, &staged).map_err(|error| error.to_string())?;
    Ok(staged)
}

#[cfg(test)]
mod tests {
    use super::{filter_v5_scatter, filter_v6_partitions, rewrite_v6_port, v5_config, validate_v6};
    use std::path::Path;

    #[test]
    fn v5_config_handles_explicit_and_auto_port() {
        let explicit = v5_config(
            "MT6765",
            "EMMC",
            "COM9",
            Path::new("scatter.txt"),
            Path::new("da.bin"),
            None,
        );
        assert!(explicit.contains(r#"power="AutoDetect" com-port="COM9" brom_timeout_ms="60000""#));

        let auto = v5_config(
            "MT6765",
            "EMMC",
            "",
            Path::new("scatter.txt"),
            Path::new("da.bin"),
            None,
        );
        assert!(!auto.contains("com-port="));
        assert!(auto.contains(r#"power="AutoDetect" brom_timeout_ms="60000""#));
    }

    #[test]
    fn v6_port_rewrite_and_validation_allow_auto_empty_port() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<cflashtool-config version="2.0">
  <general>
    <connect-args com_port_name="COM5"/>
  </general>
  <commands>
    <WRITE-PARTITIONS/>
  </commands>
</cflashtool-config>"#;
        let rewritten = rewrite_v6_port(xml, "").unwrap();
        assert!(rewritten.contains(r#"com_port_name="""#));
        assert!(validate_v6(&rewritten, "").is_ok());
        assert!(validate_v6(&rewritten, "COM3").is_err());
    }

    #[test]
    fn filter_v5_scatter_enables_only_selected_partitions_and_rejects_empty() {
        let scatter = "- general: MTK_PLATFORM_CFG\n  platform: MT6768\n  storage: EMMC\n- partition_index: SYS0\n  partition_name: preloader\n  file_name: preloader.bin\n  is_download: true\n- partition_index: SYS1\n  partition_name: boot\n  file_name: boot.img\n  is_download: true\n- partition_index: SYS2\n  partition_name: userdata\n  file_name: userdata.img\n  is_download: false\n- partition_index: SYS3\n  partition_name: pgpt\n  file_name: NONE\n  is_download: false\n";
        assert!(filter_v5_scatter(scatter, &[]).is_err());
        assert!(filter_v5_scatter(scatter, &["nonexistent".into()]).is_err());

        let filtered = filter_v5_scatter(scatter, &["boot".into(), "userdata".into()]).unwrap();
        let active: Vec<&str> = crate::flash_core::resolve::active_scatter_partitions(&filtered)
            .filter_map(|(block, _)| {
                crate::flash_core::resolve::scatter_partition_field(block, "partition_name")
            })
            .collect();
        assert_eq!(active, vec!["boot", "userdata"]);
    }

    #[test]
    fn filter_v6_partitions_keeps_only_selected_pt_nodes_and_rejects_empty() {
        let xml = r#"<cflashtool-config><general><connect-args com_port_name="COM5"/></general><commands><WRITE-PARTITIONS><flash_list><pt name="preloader"/><pt name="boot"/><pt name="userdata"/></flash_list></WRITE-PARTITIONS></commands></cflashtool-config>"#;
        assert!(filter_v6_partitions(xml, &[]).is_err());
        assert!(filter_v6_partitions(xml, &["missing".into()]).is_err());

        let filtered = filter_v6_partitions(xml, &["boot".into()]).unwrap();
        assert!(filtered.contains(r#"name="boot""#));
        assert!(!filtered.contains(r#"name="preloader""#));
        assert!(!filtered.contains(r#"name="userdata""#));
    }

    #[test]
    fn v5_config_with_mode_switches_firmware_upgrade_and_download_only() {
        let upgrade = super::v5_config_with_mode(
            "MT6768",
            "EMMC",
            "COM5",
            Path::new("scatter.txt"),
            Path::new("da.bin"),
            None,
            super::MtkFlashMode::FirmwareUpgrade,
        );
        assert!(
            upgrade.contains(
                "<commands><firmware-upgrade><scene>FIRMWARE_UPGRADE</scene></firmware-upgrade></commands>"
            )
        );

        let dl = super::v5_config_with_mode(
            "MT6768",
            "EMMC",
            "COM5",
            Path::new("scatter.txt"),
            Path::new("da.bin"),
            None,
            super::MtkFlashMode::DownloadOnly,
        );
        assert!(dl.contains("<commands><download-only/></commands>"));
    }

    #[test]
    fn resolve_mtk_flash_mode_defaults_to_firmware_upgrade_with_preflight_fallbacks() {
        let default_full = super::resolve_mtk_flash_mode(None, false, false);
        assert_eq!(default_full.effective, super::MtkFlashMode::FirmwareUpgrade);
        assert_eq!(default_full.fallback_reason, None);

        let partial = super::resolve_mtk_flash_mode(None, true, false);
        assert_eq!(partial.effective, super::MtkFlashMode::DownloadOnly);
        assert_eq!(partial.fallback_reason, Some("selected_partitions"));

        let v6_console = super::resolve_mtk_flash_mode(None, false, true);
        assert_eq!(v6_console.effective, super::MtkFlashMode::DownloadOnly);
        assert_eq!(v6_console.fallback_reason, Some("v6_console_xml"));

        let explicit_dl =
            super::resolve_mtk_flash_mode(Some(super::MtkFlashMode::DownloadOnly), false, false);
        assert_eq!(explicit_dl.effective, super::MtkFlashMode::DownloadOnly);
        assert_eq!(explicit_dl.fallback_reason, None);
    }

    #[test]
    fn build_v6_firmware_upgrade_args_formats_cli_flags() {
        let args = super::build_v6_firmware_upgrade_args(
            Path::new(r"C:\fw\flash.xml"),
            Some(7),
            Some(Path::new(r"C:\fw\oem.auth")),
            true,
        );
        let strings: Vec<String> = args
            .iter()
            .map(|item| item.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            strings,
            vec![
                "-c",
                "firmware-upgrade",
                "-f",
                r"C:\fw\flash.xml",
                "-p",
                "COM7",
                "-a",
                r"C:\fw\oem.auth",
                "-b",
            ]
        );

        let minimal =
            super::build_v6_firmware_upgrade_args(Path::new("flash.xml"), None, None, false);
        let min_strings: Vec<String> = minimal
            .iter()
            .map(|item| item.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            min_strings,
            vec!["-c", "firmware-upgrade", "-f", "flash.xml"]
        );
    }

    #[test]
    fn v5_trace_log_root_and_new_dump_tail_extract_expected_lines() {
        use std::collections::HashSet;
        use std::fs;

        let base = std::env::temp_dir().join(format!(
            "spm-v5-trace-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let tool_dir = base.join("tool");
        let logs_dir = base.join("logs");
        let dump_dir = logs_dir.join("SP_FT_Dump_12-24-2026-18-07-19");
        fs::create_dir_all(&tool_dir).unwrap();
        fs::create_dir_all(&dump_dir).unwrap();

        let ini_content = format!(
            "[Download]\r\nAutoRebootAfterDL=true\r\n[trace]\r\nlogpath = \"{}\" \r\n",
            logs_dir.display()
        );
        fs::write(tool_dir.join("option.ini"), ini_content).unwrap();
        fs::write(
            dump_dir.join("GLB_test.log"),
            "line1\n@Tx Timeout.\nline3\n",
        )
        .unwrap();
        fs::write(
            dump_dir.join("QT_FLASH_TOOL.log"),
            "init\nCDLProxyImpl::DoFormat\ndone\n",
        )
        .unwrap();

        let resolved_root = super::v5_trace_log_root(&tool_dir.join("flash_tool.exe"));
        assert_eq!(resolved_root.as_deref(), Some(logs_dir.as_path()));

        let existing = HashSet::new();
        let (found_dir, tail) = super::snapshot_new_v5_dump_tail(&logs_dir, &existing, 50).unwrap();
        assert_eq!(found_dir, dump_dir);
        let joined = tail.join("\n");
        assert!(joined.contains("--- GLB_test.log (tail) ---"));
        assert!(joined.contains("@Tx Timeout."));
        assert!(joined.contains("--- QT_FLASH_TOOL.log (tail) ---"));
        assert!(joined.contains("CDLProxyImpl::DoFormat"));

        let _ = fs::remove_dir_all(&base);
    }
}
