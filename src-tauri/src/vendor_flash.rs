use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, ipc::Channel};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use super::firmware_source;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Vendor {
    MtkV5,
    MtkV6,
    Unisoc,
}

impl Vendor {
    fn firmware(self) -> (&'static str, &'static str) {
        match self {
            Self::MtkV5 => ("MTK Scatter", "txt"),
            Self::MtkV6 => ("MTK V6 console configuration", "xml"),
            Self::Unisoc => ("UNISOC PAC", "pac"),
        }
    }

    fn engine(self, app: &AppHandle) -> Option<PathBuf> {
        let desktop = app.path().desktop_dir().ok();
        let kind = match self {
            Self::MtkV5 => spm_selftest::flash_core::tools::FlashToolKind::MtkV5,
            Self::MtkV6 => spm_selftest::flash_core::tools::FlashToolKind::MtkV6,
            Self::Unisoc => spm_selftest::flash_core::tools::FlashToolKind::Unisoc,
        };
        spm_selftest::flash_core::tools::resolve_tool(kind, desktop.as_deref()).path
    }
}

#[derive(Serialize)]
pub struct VendorEngines {
    mtk_v5: bool,
    mtk_v6: bool,
    unisoc: bool,
}

#[tauri::command]
pub fn vendor_flash_engines(app: AppHandle) -> VendorEngines {
    VendorEngines {
        mtk_v5: Vendor::MtkV5.engine(&app).is_some(),
        mtk_v6: Vendor::MtkV6.engine(&app).is_some(),
        unisoc: Vendor::Unisoc.engine(&app).is_some(),
    }
}

fn small_text(path: &Path) -> Result<String, String> {
    let mut text = String::new();
    File::open(path)
        .and_then(|file| file.take(2 * 1024 * 1024 + 1).read_to_string(&mut text))
        .map_err(|error| error.to_string())?;
    if text.len() > 2 * 1024 * 1024 {
        return Err("Firmware configuration exceeds 2 MiB.".into());
    }
    Ok(text)
}

fn scatter_info(path: &Path) -> Result<(String, &'static str), String> {
    let text = small_text(path)?;
    let field = |name: &str| {
        text.lines().find_map(|line| {
            let (key, value) = line.trim().split_once(':')?;
            (key == name).then(|| value.trim().trim_matches(['"', '\'']))
        })
    };
    let chip = field("platform").unwrap_or_default();
    if !regex::Regex::new(r"^(MT\d{4}[A-Z]?|ELBRUS)$")
        .expect("static chip pattern")
        .is_match(chip)
    {
        return Err("Unsupported or missing MediaTek platform in the scatter file.".into());
    }
    let storage = match field("storage").unwrap_or_default() {
        "EMMC" | "HW_STORAGE_EMMC" => "EMMC",
        "UFS" | "HW_STORAGE_UFS" => "UFS",
        "NAND" | "HW_STORAGE_NAND" => "NAND",
        _ => return Err("Unsupported or missing storage type in the scatter file.".into()),
    };
    if !text
        .lines()
        .any(|line| line.trim_start().starts_with("partition_name:"))
    {
        return Err("The scatter file has no partitions.".into());
    }
    Ok((chip.into(), storage))
}

fn pac_summary(path: &Path) -> Result<String, String> {
    const HEADER: usize = 2124;
    const ENTRY: u64 = 2580;
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let length = file.metadata().map_err(|error| error.to_string())?.len();
    let mut header = [0; HEADER];
    file.read_exact(&mut header)
        .map_err(|error| error.to_string())?;
    let text = |start: usize, end: usize| {
        String::from_utf16_lossy(
            &header[start..end]
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(u16::from_le_bytes)
                .take_while(|code| *code != 0)
                .collect::<Vec<_>>(),
        )
    };
    let word = |offset: usize| u32::from_le_bytes(header[offset..offset + 4].try_into().unwrap());
    let count = u64::from(word(1076));
    let index = u64::from(word(1080));
    let version = text(0, 44);
    if !(version.starts_with("BP_R1") || version.starts_with("BP_R2"))
        || word(2116) != 0xFFFAFFFA
        || count == 0
        || index < HEADER as u64
        || index + ENTRY * count > length
    {
        return Err("Invalid or unsupported PAC header.".into());
    }
    let table: [u16; 256] = std::array::from_fn(|index| {
        (0..8).fold(index as u16, |crc, _| {
            (crc >> 1) ^ if crc & 1 == 1 { 0xa001 } else { 0 }
        })
    });
    let crc16 = |initial: u16, bytes: &[u8]| {
        bytes.iter().fold(initial, |crc, byte| {
            (crc >> 8) ^ table[usize::from((crc as u8) ^ byte)]
        })
    };
    if crc16(0, &header[..2120]) != u16::from_le_bytes([header[2120], header[2121]]) {
        return Err("The PAC header checksum does not match.".into());
    }
    let mut data = vec![0; 1024 * 1024];
    let mut checksum = 0;
    loop {
        let count = file.read(&mut data).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        checksum = crc16(checksum, &data[..count]);
    }
    if checksum != u16::from_le_bytes([header[2122], header[2123]]) {
        return Err("The PAC data checksum does not match.".into());
    }
    Ok(format!(
        "{} · {} · {} entries",
        text(52, 564),
        text(564, 1076),
        count
    ))
}

fn validate_v6(text: &str, port: &str) -> Result<(), String> {
    use quick_xml::{Reader, events::Event};
    let mut xml = Reader::from_str(text);
    let mut stack = Vec::<String>::new();
    let mut port_ok = None;
    let mut writes = 0;
    let mut commands = 0;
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
                for attr in e.attributes() {
                    let attr = attr.map_err(|error| error.to_string())?;
                    let value = attr
                        .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                        .map_err(|error| error.to_string())?;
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

fn v6_reboot(config: &str, enabled: bool) -> Result<String, String> {
    use quick_xml::{
        Reader, Writer,
        events::{BytesStart, Event},
    };

    let mut reader = Reader::from_str(config);
    let mut writer = Writer::new(Vec::with_capacity(config.len()));
    loop {
        let event = reader.read_event().map_err(|error| error.to_string())?;
        match &event {
            Event::Empty(tag) if tag.name().as_ref() == "REBOOT" => continue,
            Event::Start(tag) if tag.name().as_ref() == "REBOOT" => {
                reader
                    .read_to_end(tag.name())
                    .map_err(|error| error.to_string())?;
                continue;
            }
            Event::End(tag) if enabled && tag.name().as_ref() == "commands" => {
                writer
                    .write_event(Event::Empty(BytesStart::new("REBOOT")))
                    .map_err(|error| error.to_string())?;
            }
            Event::Eof => break,
            _ => {}
        }
        writer
            .write_event(event)
            .map_err(|error| error.to_string())?;
    }
    String::from_utf8(writer.into_inner()).map_err(|error| error.to_string())
}

fn scatter_files(scatter: &Path, root: &Path) -> Result<Vec<PathBuf>, String> {
    let parent = scatter
        .parent()
        .ok_or("Missing staged scatter directory.")?;
    let root = root.canonicalize().map_err(|error| error.to_string())?;
    let text = small_text(scatter)?;
    let mut files = vec![scatter.canonicalize().map_err(|error| error.to_string())?];
    for partition in text.split("- partition_index:").skip(1) {
        let field = |name: &str| {
            partition.lines().find_map(|line| {
                let (key, value) = line.trim().split_once(':')?;
                (key == name).then(|| value.trim().trim_matches(['"', char::from(39)]))
            })
        };
        if field("is_download").is_some_and(|value| value.eq_ignore_ascii_case("false")) {
            continue;
        }
        let Some(value) = field("file_name") else {
            continue;
        };
        if value.is_empty() || value.eq_ignore_ascii_case("NONE") {
            continue;
        }
        let relative = Path::new(value);
        if relative.is_absolute() || value.contains(':') {
            return Err(
                "A shared scatter package must reference images with relative file names.".into(),
            );
        }
        let image = parent.join(relative);
        let resolved = image
            .canonicalize()
            .map_err(|error| format!("{}: {error}", image.display()))?;
        if !resolved.starts_with(&root) || !resolved.is_file() {
            return Err(format!(
                "Scatter image is outside the staged package: {value}"
            ));
        }
        if !image
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0)
        {
            return Err(format!(
                "Scatter image must be a nonempty regular file: {value}"
            ));
        }
        files.push(resolved);
    }
    files.sort_unstable();
    files.dedup();
    Ok(files)
}

fn package_root(path: &Path, source: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(source) =
        source.filter(|source| path.starts_with(source) && source.parent().is_some())
    {
        return Ok(source.to_path_buf());
    }
    path.parent()
        .map(Path::to_path_buf)
        .ok_or("The package has no parent folder.".into())
}

fn v6_paths(text: &str, mapping: Option<(&Path, &Path)>) -> Result<String, String> {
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
            && let Some(copied) = firmware_source::rebase(path, from, to)
        {
            if !copied.is_file() {
                return Err(format!("Missing staged firmware file: {}", path.display()));
            }
            return Ok(copied.to_string_lossy().into_owned());
        }
        if firmware_source::remote(path) || trimmed.starts_with("smb://") {
            return Err(format!(
                "Select the SMB firmware folder containing {} before flashing.",
                path.display()
            ));
        }
        if mapping.is_some() && !path.is_absolute() {
            return Err(format!(
                "Use an absolute path in the V6 console XML: {}",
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

fn v5_config(
    chip: &str,
    storage: &str,
    port: &str,
    scatter: &Path,
    da: &Path,
    auth: Option<&Path>,
) -> String {
    let xml = |path: &Path| quick_xml::escape::escape(path.to_string_lossy()).into_owned();
    let auth = auth
        .map(|path| format!("<authentication>{}</authentication>", xml(path)))
        .unwrap_or_default();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<flashtool-config version="2.0"><general>
<chip-name>{chip}</chip-name><storage-type>{storage}</storage-type>
<download-agent>{}</download-agent><scatter>{}</scatter>{auth}
<connection type="BromUSB" high-speed="true" power="AutoDetect" com-port="{port}" brom_timeout_ms="60000" da_timeout_ms="60000" />
<checksum-level>both</checksum-level></general>
<commands><download-only/></commands></flashtool-config>"#,
        xml(da),
        xml(scatter)
    )
}

fn research_profile(original: &[u8], reset: bool) -> Result<Vec<u8>, String> {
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

fn stage_research_tool(exe: &Path, runtime: &Path, reset: bool) -> Result<PathBuf, String> {
    let source = exe
        .parent()
        .ok_or("Missing ResearchDownload installation directory.")?;
    for folder in ["App", "System", "Setting"] {
        spm_selftest::self_test::copy_tree(&source.join(folder), &runtime.join(folder))
            .map_err(|error| error.to_string())?;
    }
    let profile = runtime.join("Setting/ResearchDownload.ini");
    let original = fs::read(&profile).map_err(|error| error.to_string())?;
    fs::write(profile, research_profile(&original, reset)?).map_err(|error| error.to_string())?;
    let staged = runtime.join("CmdDloader.exe");
    fs::copy(exe, &staged).map_err(|error| error.to_string())?;
    Ok(staged)
}

#[derive(Serialize)]
pub struct VendorResult {
    verified: bool,
    log_path: PathBuf,
}

fn run_vendor(
    exe: &Path,
    args: &[OsString],
    vendor: Vendor,
    log_path: PathBuf,
    progress: Channel<String>,
) -> Result<VendorResult, String> {
    let log = File::create(&log_path).map_err(|error| error.to_string())?;
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .current_dir(exe.parent().ok_or("Missing vendor tool directory.")?)
        .stdin(Stdio::null())
        .stdout(Stdio::from(
            log.try_clone().map_err(|error| error.to_string())?,
        ))
        .stderr(Stdio::from(log));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().map_err(|error| error.to_string())?;
    let mut reader = BufReader::new(File::open(&log_path).map_err(|error| error.to_string())?);
    let mut verified = false;
    let mut failed = false;
    let mut line = Vec::new();
    let mut complete = Vec::new();
    loop {
        let status = child.try_wait().map_err(|error| error.to_string())?;
        while reader
            .read_until(b'\n', &mut line)
            .map_err(|error| error.to_string())?
            > 0
            || (status.is_some() && !complete.is_empty())
        {
            complete.append(&mut line);
            if !complete.ends_with(b"\n") && status.is_none() {
                break;
            }
            let text = String::from_utf8_lossy(&complete).trim().to_owned();
            if text.starts_with("Download Result = Passed;") {
                verified = true;
            }
            if text.starts_with("Download Result = Failed;") {
                failed = true;
            }
            let _ = progress.send(text);
            complete.clear();
        }
        if let Some(status) = status {
            if !status.success() || failed || (matches!(vendor, Vendor::Unisoc) && !verified) {
                return Err(format!(
                    "The vendor tool did not confirm a successful download ({status}). Log: {}",
                    log_path.display()
                ));
            }
            return Ok(VendorResult { verified, log_path });
        }
        std::thread::sleep(std::time::Duration::from_millis(350));
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VendorFlashRequest {
    vendor: Vendor,
    port: u16,
    reset: bool,
    use_auth: bool,
    chinese: bool,
    source_folder: Option<String>,
    firmware_name: Option<String>,
}

#[tauri::command]
pub async fn vendor_flash_run(
    app: AppHandle,
    request: VendorFlashRequest,
    progress: Channel<String>,
) -> Result<Option<VendorResult>, String> {
    let VendorFlashRequest {
        vendor,
        port,
        reset,
        use_auth,
        chinese,
        source_folder,
        firmware_name,
    } = request;
    let guard = super::flashing::FLASH
        .try_lock()
        .map_err(|_| "A device operation is already running.")?;
    let exe = vendor
        .engine(&app)
        .ok_or("The selected vendor console engine was not found on this Windows desktop.")?;
    if port == 0 {
        return Err("Enter the exact COM port for the test device.".into());
    }
    let source = firmware_source::directory(source_folder.as_deref())?;
    let (name, extension) = vendor.firmware();
    let Some(selected_firmware) = firmware_source::select(
        &app,
        source.as_deref(),
        firmware_name.as_deref(),
        name,
        extension,
    )
    .await?
    else {
        return Ok(None);
    };
    let port_name = format!("COM{port}");
    let mut staging = None;
    let mut firmware = selected_firmware.clone();
    if firmware_source::needs_staging(&firmware, source.as_deref())
        || (matches!(vendor, Vendor::MtkV6) && source.is_some())
    {
        let label = if chinese {
            "正在把共享固件暂存到本机…"
        } else {
            "Staging firmware from the share…"
        };
        let _ = progress.send(label.into());
    }
    let (operation, summary) = match vendor {
        Vendor::MtkV5 => {
            let Some(da) =
                firmware_source::pick(&app, source.as_deref(), "OEM Download Agent", "bin").await?
            else {
                return Ok(None);
            };
            let auth = if use_auth {
                let Some(path) = firmware_source::pick(
                    &app,
                    source.as_deref(),
                    "OEM authorization file",
                    "auth",
                )
                .await?
                else {
                    return Ok(None);
                };
                Some(path)
            } else {
                None
            };
            if firmware_source::needs_staging(&firmware, source.as_deref()) {
                let root = package_root(&firmware, source.as_deref())?;
                let scatter = firmware.clone();
                let folder = root.clone();
                let inputs =
                    tauri::async_runtime::spawn_blocking(move || scatter_files(&scatter, &folder))
                        .await
                        .map_err(|error| error.to_string())??;
                let staged =
                    firmware_source::stage_package(&app, &mut staging, root.clone(), Some(inputs))
                        .await?;
                firmware = firmware_source::rebase(&firmware, &root, &staged)
                    .ok_or("Could not locate the staged scatter file.")?;
                scatter_files(&firmware, &staged)?;
            }
            let (chip, storage) = scatter_info(&firmware)?;
            let da =
                firmware_source::stage_file(&app, &mut staging, da, source.as_deref(), "agent")
                    .await?;
            let auth = match auth {
                Some(auth) => Some(
                    firmware_source::stage_file(
                        &app,
                        &mut staging,
                        auth,
                        source.as_deref(),
                        "auth",
                    )
                    .await?,
                ),
                None => None,
            };
            (
                Some(v5_config(
                    &chip,
                    storage,
                    &port_name,
                    &firmware,
                    &da,
                    auth.as_deref(),
                )),
                format!("{chip} · {storage} · Download Only"),
            )
        }
        Vendor::MtkV6 => {
            let config = small_text(&firmware)?;
            let root = if firmware_source::needs_staging(&firmware, source.as_deref()) {
                Some(package_root(&firmware, source.as_deref())?)
            } else {
                source.clone()
            };
            let config = if let Some(root) = root {
                let staged =
                    firmware_source::stage_package(&app, &mut staging, root.clone(), None).await?;
                v6_paths(&config, Some((&root, &staged)))?
            } else {
                v6_paths(&config, None)?
            };
            validate_v6(&config, &port_name)?;
            (
                Some(v6_reboot(&config, reset)?),
                "MTK V6 · WRITE-PARTITIONS".into(),
            )
        }
        Vendor::Unisoc => {
            firmware =
                firmware_source::stage_file(&app, &mut staging, firmware, source.as_deref(), "pac")
                    .await?;
            let path = firmware.clone();
            let _ = progress.send(
                if chinese {
                    "正在检查 PAC 校验和…"
                } else {
                    "Verifying PAC checksums…"
                }
                .into(),
            );
            let summary = tauri::async_runtime::spawn_blocking(move || pac_summary(&path))
                .await
                .map_err(|error| error.to_string())??;
            (None, summary)
        }
    };
    let heading = if chinese {
        "确认使用厂商工具刷写所选 COM 口的测试设备？"
    } else {
        "Flash the test device on the selected COM port with the vendor engine?"
    };
    let restart = match vendor {
        Vendor::Unisoc if reset => "\nReset to Normal",
        Vendor::Unisoc => "\nPower Off",
        Vendor::MtkV6 if reset => "\nREBOOT",
        _ => "",
    };
    let message = format!(
        "{heading}\n{port_name}\n{summary}\n{}{restart}",
        selected_firmware.display()
    );
    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(message)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |confirmed| {
            let _ = send.send(confirmed);
        });
    if !receive.await.unwrap_or(false) {
        return Ok(None);
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis();
    let session = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?
        .join("vendor-flash")
        .join(format!("{stamp}-{}", std::process::id()));
    fs::create_dir_all(&session).map_err(|error| error.to_string())?;
    let args = if let Some(xml) = operation {
        let config = session.join("console.xml");
        fs::write(&config, xml).map_err(|error| error.to_string())?;
        vec!["-i".into(), config.into_os_string()]
    } else {
        let mut args = vec![
            "-Pac".into(),
            firmware.into_os_string(),
            "-Version".into(),
            "0".into(),
            "-Port".into(),
            port.to_string().into(),
            "-Timeout".into(),
            "60000".into(),
        ];
        args.push(if reset { "-Reset" } else { "-PowerOff" }.into());
        args
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let _staging = staging;
        if matches!(vendor, Vendor::Unisoc) {
            let runtime = session.join("research-tool");
            let result = stage_research_tool(&exe, &runtime, reset).and_then(|staged| {
                run_vendor(
                    &staged,
                    &args,
                    vendor,
                    session.join("console.log"),
                    progress,
                )
            });
            let tool_log = runtime.join("Log");
            if tool_log.is_dir() {
                fs::rename(tool_log, session.join("research-log"))
                    .map_err(|error| error.to_string())?;
            }
            let _ = fs::remove_dir_all(runtime);
            result
        } else {
            run_vendor(&exe, &args, vendor, session.join("console.log"), progress)
        }
    })
    .await
    .map_err(|error| error.to_string())?;
    result.map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mtk_staging_requires_enabled_scatter_images() {
        let root = std::env::temp_dir().join(format!("spm-mtk-scatter-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let scatter = root.join("MT6768_Android_scatter.txt");
        fs::write(&scatter, "- partition_index: SYS0\n  file_name: boot.img\n  is_download: true\n- partition_index: SYS1\n  file_name: skipped.img\n  is_download: false\n").unwrap();
        assert!(
            scatter_files(&scatter, &root)
                .unwrap_err()
                .contains("boot.img")
        );
        fs::write(root.join("boot.img"), b"demo image").unwrap();
        assert_eq!(scatter_files(&scatter, &root).unwrap().len(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn v6_rebases_only_paths_and_preserves_relative_payload_layout() {
        let base = std::env::temp_dir().join(format!("spm-v6-source-{}", std::process::id()));
        let source = base.join("share");
        let target = base.join("cache");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir(&target).unwrap();
        let file = "OEM & Co.xml";
        fs::write(target.join(file), "fixture").unwrap();
        let original = quick_xml::escape::escape(source.join(file).to_string_lossy()).into_owned();
        let config = format!(
            r#"<cflashtool-config><general><connect-args com_port_name="COM5"><flash-xml>{original}</flash-xml></connect-args></general><commands><WRITE-PARTITIONS><source-file file_type="LOCAL_FILE" file_name="{original}"/><flash_list><pt name="boot"/></flash_list></WRITE-PARTITIONS></commands></cflashtool-config>"#
        );
        let rewritten = v6_paths(&config, Some((&source, &target))).unwrap();
        assert!(validate_v6(&rewritten, "COM5").is_ok());
        assert_eq!(rewritten.matches("OEM &amp; Co.xml").count(), 2);
        assert!(!rewritten.contains(&original));
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn v6_accepts_only_the_selected_port_and_write_commands() {
        let path = std::env::temp_dir().join(format!("spm-v6-{}.xml", std::process::id()));
        let source = quick_xml::escape::escape(path.to_string_lossy()).into_owned();
        let config = format!(
            r#"<cflashtool-config><general><connect-args com_port_name="COM5"/></general><commands><WRITE-PARTITIONS><source-file file_type="LOCAL_FILE" file_name="{source}"/><flash_list><pt name="boot"/></flash_list></WRITE-PARTITIONS><REBOOT/></commands></cflashtool-config>"#
        );
        fs::write(&path, &config).unwrap();
        assert!(validate_v6(&small_text(&path).unwrap(), "COM5").is_ok());
        let moved = config
            .replace("<REBOOT/>", "")
            .replace("<commands>", "<commands><REBOOT/>");
        assert_eq!(v6_reboot(&moved, true).unwrap(), config);
        assert_eq!(
            v6_reboot(&config, false).unwrap(),
            config.replace("<REBOOT/>", "")
        );
        assert!(validate_v6(&small_text(&path).unwrap(), "COM7").is_err());
        fs::write(&path, config.replace("<REBOOT/>", "<ERASE-FLASH/>")).unwrap();
        assert!(validate_v6(&small_text(&path).unwrap(), "COM5").is_err());
        fs::write(&path, config.replace("LOCAL_FILE", "REMOTE_FILE")).unwrap();
        assert!(validate_v6(&small_text(&path).unwrap(), "COM5").is_err());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn research_profile_sets_one_post_flash_action_and_preserves_vendor_config() {
        let original =
            b"[Options]\r\nPowerOff=1\r\nReset=0\r\nWriteEfuse=1\r\n[Auth]\r\nEnabled=1\r\n";
        let updated = research_profile(original, true).unwrap();
        assert_eq!(
            updated,
            b"[Options]\r\nPowerOff=0\r\nReset=1\r\nWriteEfuse=0\r\n[Auth]\r\nEnabled=1\r\n"
        );
        assert!(research_profile(b"[Options]\nReset=1\n", true).is_err());
    }

    #[test]
    fn pac_checks_header_and_data_crcs() {
        let path = std::env::temp_dir().join(format!("spm-pac-{}.pac", std::process::id()));
        let mut bytes = vec![0_u8; 2124 + 2580];
        for (offset, text) in [(0, "BP_R1.0.0"), (52, "Demo"), (564, "Test")] {
            for (index, character) in text.encode_utf16().enumerate() {
                let start = offset + index * 2;
                bytes[start..start + 2].copy_from_slice(&character.to_le_bytes());
            }
        }
        bytes[1076..1080].copy_from_slice(&1_u32.to_le_bytes());
        bytes[1080..1084].copy_from_slice(&2124_u32.to_le_bytes());
        bytes[2116..2120].copy_from_slice(&0xfffafffa_u32.to_le_bytes());
        bytes[2120..2122].copy_from_slice(&32871_u16.to_le_bytes());
        bytes[2122..2124].copy_from_slice(&3264_u16.to_le_bytes());
        *bytes.last_mut().unwrap() = 17;
        fs::write(&path, &bytes).unwrap();
        assert_eq!(pac_summary(&path).unwrap(), "Demo · Test · 1 entries");
        *bytes.last_mut().unwrap() = 18;
        fs::write(&path, &bytes).unwrap();
        assert!(pac_summary(&path).unwrap_err().contains("data checksum"));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn pac_accepts_bp_r2_headers_with_valid_crcs() {
        let path = std::env::temp_dir().join(format!("spm-pac-r2-{}.pac", std::process::id()));
        let mut bytes = vec![0_u8; 2124 + 2580];
        for (offset, text) in [(0, "BP_R2.0.1"), (52, "DemoR2"), (564, "V2.0")] {
            for (index, character) in text.encode_utf16().enumerate() {
                let start = offset + index * 2;
                bytes[start..start + 2].copy_from_slice(&character.to_le_bytes());
            }
        }
        bytes[1076..1080].copy_from_slice(&1_u32.to_le_bytes());
        bytes[1080..1084].copy_from_slice(&2124_u32.to_le_bytes());
        bytes[2116..2120].copy_from_slice(&0xfffafffa_u32.to_le_bytes());
        *bytes.last_mut().unwrap() = 23;
        let table: [u16; 256] = std::array::from_fn(|idx| {
            (0..8).fold(idx as u16, |crc, _| {
                (crc >> 1) ^ if crc & 1 == 1 { 0xa001 } else { 0 }
            })
        });
        let crc16 = |slice: &[u8]| {
            slice.iter().fold(0_u16, |crc, byte| {
                (crc >> 8) ^ table[usize::from((crc as u8) ^ byte)]
            })
        };
        let hdr_crc = crc16(&bytes[..2120]);
        bytes[2120..2122].copy_from_slice(&hdr_crc.to_le_bytes());
        let data_crc = crc16(&bytes[2124..]);
        bytes[2122..2124].copy_from_slice(&data_crc.to_le_bytes());
        fs::write(&path, &bytes).unwrap();
        assert_eq!(pac_summary(&path).unwrap(), "DemoR2 · V2.0 · 1 entries");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn v5_console_config_preserves_oem_auth_and_download_only() {
        let xml = v5_config(
            "MT6765",
            "EMMC",
            "COM9",
            Path::new("a & b.txt"),
            Path::new("factory.bin"),
            Some(Path::new("factory.auth")),
        );
        assert!(xml.contains("<scatter>a &amp; b.txt</scatter>"));
        assert!(xml.contains("<authentication>factory.auth</authentication>"));
        assert!(xml.contains("com-port=\"COM9\""));
        assert!(xml.contains("<commands><download-only/></commands>"));
    }

    #[cfg(unix)]
    #[test]
    fn unisoc_requires_the_explicit_success_line() {
        let log = std::env::temp_dir().join(format!("spm-vendor-{}.log", std::process::id()));
        let run = |body: &str| {
            run_vendor(
                Path::new("/bin/sh"),
                &["-c".into(), body.into()],
                Vendor::Unisoc,
                log.clone(),
                Channel::new(|_| Ok(())),
            )
        };
        assert!(run("printf 'loading\\n'").is_err());
        assert!(run("printf 'Download Result = Failed;\\n'").is_err());
        let result = run("printf 'Download Result = Passed;'").unwrap();
        assert!(result.verified);
        fs::remove_file(log).unwrap();
    }
}
