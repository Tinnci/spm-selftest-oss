use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use tauri::Url;

pub use super::archive::*;
pub use super::pac::verify_pac_full;
pub(crate) use super::pac::{read_pac_header_info, read_pac_partition_entries};
pub use super::vendor_config::*;

use super::types::{
    FastbootImage, FirmwareCandidate, FirmwarePartitionInfo, FlashEngine, ResolvedFirmware,
};

pub const FASTBOOT_PARTITIONS: &[&str] = &[
    "boot",
    "init_boot",
    "vendor_boot",
    "dtbo",
    "recovery",
    "system",
    "system_ext",
    "vendor",
    "product",
    "odm",
];

pub const DYNAMIC_PARTITIONS: &[&str] = &["system", "system_ext", "vendor", "product", "odm"];

struct SingleFileDetails {
    engine: FlashEngine,
    summary: Option<String>,
    package_product: Option<String>,
    package_chip: Option<String>,
    da_path: Option<PathBuf>,
    auth_path: Option<PathBuf>,
    partitions: Vec<FastbootImage>,
    partition_table: Vec<FirmwarePartitionInfo>,
}

fn is_critical_mtk_partition(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "preloader"
            | "preloader_a"
            | "preloader_b"
            | "userdata"
            | "nvram"
            | "nvdata"
            | "nvcfg"
            | "protect1"
            | "protect2"
            | "sec1"
            | "seccfg"
    )
}

pub fn normalize_lexical_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                } else if !out.has_root() {
                    out.push(comp);
                }
            }
            other => out.push(other),
        }
    }
    out
}

fn normalize_zip_relative_path(base_file_rel: &str, target_rel: &str) -> String {
    let base_dir = Path::new(base_file_rel)
        .parent()
        .unwrap_or_else(|| Path::new(""));
    let joined = base_dir.join(target_rel.replace('\\', "/"));
    normalize_lexical_path(&joined)
        .to_string_lossy()
        .replace('\\', "/")
}

fn is_critical_fastboot_partition(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "userdata" | "bootloader"
    )
}

pub fn parse_scatter_partition_table(
    text: &str,
    base_dir: Option<&Path>,
) -> Vec<FirmwarePartitionInfo> {
    let mut table = Vec::new();
    for block in text.split("- partition_index:").skip(1) {
        let Some(file_name) = scatter_partition_field(block, "file_name") else {
            continue;
        };
        if file_name.is_empty() || file_name.eq_ignore_ascii_case("NONE") {
            continue;
        }
        let Some(name) = scatter_partition_field(block, "partition_name") else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let default_enabled = !scatter_partition_field(block, "is_download")
            .is_some_and(|value| value.eq_ignore_ascii_case("false"));
        let region = scatter_partition_field(block, "region")
            .filter(|value| !value.is_empty())
            .map(str::to_owned);
        let size_bytes = base_dir
            .and_then(|dir| fs::metadata(dir.join(file_name)).ok())
            .map(|meta| meta.len());
        table.push(FirmwarePartitionInfo {
            name: name.to_owned(),
            file_name: file_name.to_owned(),
            size_bytes,
            default_enabled,
            selectable: true,
            critical: is_critical_mtk_partition(name),
            region,
        });
    }
    table
}

pub fn parse_v6_partition_table(xml: &str) -> Vec<FirmwarePartitionInfo> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut in_flash_list = false;
    let mut table = Vec::new();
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
                let mut name = String::new();
                let mut file_name = String::new();
                for attr in tag.attributes().flatten() {
                    let Ok(val) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0) else {
                        continue;
                    };
                    match attr.key.as_ref() {
                        "name" => name = val.into_owned(),
                        "file_name" | "file" => file_name = val.into_owned(),
                        _ => {}
                    }
                }
                if name.trim().is_empty() {
                    continue;
                }
                let critical = is_critical_mtk_partition(&name);
                table.push(FirmwarePartitionInfo {
                    name,
                    file_name,
                    size_bytes: None,
                    default_enabled: true,
                    selectable: true,
                    critical,
                    region: None,
                });
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
    }
    table
}

fn fastboot_partition_table(
    images: &[FastbootImage],
    base_path: Option<&Path>,
) -> Vec<FirmwarePartitionInfo> {
    images
        .iter()
        .map(|img| {
            let size_bytes = base_path.and_then(|base| {
                let path = if base.is_file() {
                    base.to_path_buf()
                } else {
                    base.join(&img.relative_path)
                };
                fs::metadata(path).ok().map(|meta| meta.len())
            });
            FirmwarePartitionInfo {
                name: img.partition.clone(),
                file_name: img.file_name.clone(),
                size_bytes,
                default_enabled: true,
                selectable: true,
                critical: is_critical_fastboot_partition(&img.partition),
                region: None,
            }
        })
        .collect()
}

fn read_zip_text_entry(archive_path: &Path, relative_path: &str) -> Option<String> {
    let file = File::open(archive_path).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).ok()?;
        let Some(enclosed) = entry.enclosed_name() else {
            continue;
        };
        let rel = enclosed.to_string_lossy().replace('\\', "/");
        if rel == relative_path {
            let mut text = String::new();
            let _ = (&mut entry).take(2 * 1024 * 1024).read_to_string(&mut text);
            return Some(text);
        }
    }
    None
}

fn extract_path_candidate(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = if (trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2)
        || (trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2)
        || (trimmed.starts_with('<') && trimmed.ends_with('>') && trimmed.len() >= 2)
    {
        trimmed[1..trimmed.len() - 1].trim()
    } else {
        trimmed
    };

    if stripped.starts_with("smb://")
        || stripped.starts_with("file://")
        || stripped.starts_with(r"\\")
        || stripped.starts_with("//")
        || stripped.starts_with('/')
        || regex::Regex::new(r"^[A-Za-z]:[\\/]")
            .expect("static drive pattern")
            .is_match(stripped)
    {
        return stripped.to_owned();
    }

    let snippet_re = regex::Regex::new(
        r#"(?:smb://[^\s"'<>]+|file://[^\s"'<>]+|\\\\[^\\/\r\n"'<>]+\\[^\r\n"'<>]+|[A-Za-z]:[\\/][^\r\n"'<>]+)"#,
    )
    .expect("static snippet pattern");
    if let Some(found) = snippet_re.find(stripped) {
        return found
            .as_str()
            .trim_end_matches(['"', '\'', '>', ',', ';'])
            .to_owned();
    }

    stripped.to_owned()
}

pub fn parse_smb_url_to_path(smb: &str) -> Result<PathBuf, String> {
    let url = Url::parse(&format!("file://{smb}")).map_err(|error| error.to_string())?;
    if url.host_str().is_none() || url.query().is_some() || url.fragment().is_some() {
        return Err("Enter an SMB server and share without URL options.".into());
    }
    url.to_file_path().map_err(|_| {
        "Use a Windows UNC path or an absolute path to the mounted SMB share.".to_owned()
    })
}

pub fn normalize_path(raw: &str) -> Result<PathBuf, String> {
    let candidate = extract_path_candidate(raw);
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return Err("Enter a firmware file, folder, or archive path.".into());
    }
    let path = if let Some(smb) = trimmed.strip_prefix("smb://") {
        parse_smb_url_to_path(smb)?
    } else if trimmed.starts_with("file://") {
        let url = Url::parse(trimmed).map_err(|error| error.to_string())?;
        url.to_file_path()
            .map_err(|_| "Enter a valid local or UNC file:// URL.".to_owned())?
    } else if cfg!(windows) && trimmed.starts_with("//") {
        PathBuf::from(trimmed.replace('/', r"\"))
    } else {
        PathBuf::from(trimmed)
    };
    if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
        return Err("Enter an absolute file, folder, UNC, or SMB path.".into());
    }
    #[cfg(windows)]
    if !matches!(
        path.components().next(),
        Some(Component::Prefix(prefix))
            if matches!(
                prefix.kind(),
                std::path::Prefix::UNC(..)
                    | std::path::Prefix::VerbatimUNC(..)
                    | std::path::Prefix::Disk(_)
                    | std::path::Prefix::VerbatimDisk(_)
            )
    ) {
        return Err("Use a normal filesystem path.".into());
    }
    Ok(path)
}

#[cfg(windows)]
pub fn is_remote_path(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Prefix;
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
pub fn is_remote_path(_path: &Path) -> bool {
    false
}

pub fn resolve_fastboot() -> Result<PathBuf, String> {
    super::tools::resolve_tool(super::tools::FlashToolKind::Fastboot, None)
        .path
        .ok_or_else(|| {
            "Fastboot was not found. Use Auto-scan PC, drop platform-tools/fastboot.exe, or add it to PATH.".into()
        })
}

pub use crate::device_probe::is_token;

pub fn resolve_adb() -> Option<PathBuf> {
    crate::device_probe::resolve_adb(None)
}

pub fn resolve_vendor_engine(engine: FlashEngine, desktop_dir: Option<&Path>) -> Option<PathBuf> {
    let kind = match engine {
        FlashEngine::Fastboot => super::tools::FlashToolKind::Fastboot,
        FlashEngine::MtkV5 => super::tools::FlashToolKind::MtkV5,
        FlashEngine::MtkV6 => super::tools::FlashToolKind::MtkV6,
        FlashEngine::Unisoc => super::tools::FlashToolKind::Unisoc,
    };
    super::tools::resolve_tool(kind, desktop_dir).path
}

fn engine_hint(engine: FlashEngine) -> &'static str {
    match engine {
        FlashEngine::Unisoc => {
            "UNISOC CmdDloader.exe was not found. Click Auto-scan PC or drop UNISOC download tools / ResearchDownload.exe / CmdDloader.exe."
        }
        FlashEngine::MtkV5 => {
            "MTK V5 flash_tool.exe was not found. Click Auto-scan PC or drop SP_Flash_Tool_Selector / FlashToolSelector.exe / flash_tool.exe."
        }
        FlashEngine::MtkV6 => {
            "MTK V6 SPFlashToolV6.exe was not found. Click Auto-scan PC or drop SP_Flash_Tool_Selector / FlashToolSelector.exe / SPFlashToolV6.exe."
        }
        FlashEngine::Fastboot => {
            "Fastboot was not found. Click Auto-scan PC, drop platform-tools / fastboot.exe, or add it to PATH."
        }
    }
}

fn partition_from_img_name(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    let stem = lower.strip_suffix(".img")?;
    FASTBOOT_PARTITIONS
        .iter()
        .copied()
        .find(|part| *part == stem)
}

pub fn small_text_file(path: &Path) -> Result<String, String> {
    let mut text = String::new();
    File::open(path)
        .and_then(|file| file.take(2 * 1024 * 1024 + 1).read_to_string(&mut text))
        .map_err(|error| error.to_string())?;
    if text.len() > 2 * 1024 * 1024 {
        return Err("Firmware configuration exceeds 2 MiB.".into());
    }
    Ok(text)
}

fn is_v2_scatter_text(text: &str) -> bool {
    text.lines().any(|line| {
        let Some((key, value)) = line.trim().split_once(':') else {
            return false;
        };
        key.trim().trim_start_matches('-').trim() == "config_version"
            && value
                .trim()
                .trim_matches(['"', '\''])
                .to_ascii_uppercase()
                .starts_with("V2.")
    })
}

pub fn parse_scatter_summary(text: &str) -> Result<(String, &'static str), String> {
    if is_v2_scatter_text(text) {
        return Err(
            "MTK V2.x scatter files require SP Flash Tool V6 (select download_agent/flash.xml or the firmware folder)."
                .into(),
        );
    }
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

pub fn find_mtk_companion_files(
    package_dir: &Path,
    desktop_dir: Option<&Path>,
) -> (Option<PathBuf>, Option<PathBuf>) {
    let mut da_path = None;
    let mut auth_path = None;
    let mut search_dirs = vec![package_dir.to_path_buf()];
    if let Some(parent) = package_dir.parent() {
        search_dirs.push(parent.to_path_buf());
    }
    for dir in &search_dirs {
        let mut names: Vec<PathBuf> = match fs::read_dir(dir) {
            Ok(entries) => entries
                .flatten()
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
                .map(|entry| entry.path())
                .collect(),
            Err(_) if cfg!(windows) && is_remote_path(dir) => {
                if let Ok(res) = crate::cmd_util::list_dir_python(dir) {
                    res.entries
                        .into_iter()
                        .filter(|item| !item.is_dir)
                        .map(|item| dir.join(item.name))
                        .collect()
                } else {
                    match crate::cmd_util::list_dir_win32(dir) {
                        Ok(items) => items
                            .into_iter()
                            .filter(|item| !item.is_dir)
                            .map(|item| dir.join(item.name))
                            .collect(),
                        Err(_) => continue,
                    }
                }
            }
            Err(_) => continue,
        };
        names.sort();
        for file in names {
            let name = file
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            if da_path.is_none()
                && name.ends_with(".bin")
                && (name.contains("da") || name.contains("download_agent"))
            {
                da_path = Some(file.clone());
            }
            if auth_path.is_none() && name.ends_with(".auth") {
                auth_path = Some(file);
            }
        }
    }
    if da_path.is_none()
        && let Some(v5_exe) = resolve_vendor_engine(FlashEngine::MtkV5, desktop_dir)
        && let Some(v5_dir) = v5_exe.parent()
    {
        for candidate in ["MTK_AllInOne_DA.bin", "DA_PL.bin"] {
            let path = v5_dir.join(candidate);
            if path.is_file() {
                da_path = Some(path);
                break;
            }
        }
    }
    (da_path, auth_path)
}

pub struct FlashModeInfo {
    pub project: Option<String>,
    pub dagent: Option<String>,
    pub scatter: Option<String>,
    pub build_version: Option<String>,
}

pub fn is_v6_cflashtool_config_text(text: &str) -> bool {
    text.contains("<cflashtool-config")
}

pub fn is_v6_flash_mode_xml_text(text: &str) -> bool {
    text.contains("<flash-mode") && text.contains("<scatter")
}

fn is_v6_xml_text(text: &str) -> bool {
    is_v6_cflashtool_config_text(text) || is_v6_flash_mode_xml_text(text)
}

pub fn parse_flash_mode_info(xml: &str) -> Result<FlashModeInfo, String> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut current_tag: Option<String> = None;
    let mut in_flash_mode = false;
    let mut info = FlashModeInfo {
        project: None,
        dagent: None,
        scatter: None,
        build_version: None,
    };
    loop {
        match reader.read_event().map_err(|error| error.to_string())? {
            quick_xml::events::Event::Start(tag) => {
                let name = tag.name().as_ref().to_owned();
                if name == "flash-mode" {
                    in_flash_mode = true;
                } else if in_flash_mode {
                    current_tag = Some(name);
                }
            }
            quick_xml::events::Event::End(tag) => {
                if tag.name().as_ref() == "flash-mode" {
                    in_flash_mode = false;
                }
                current_tag = None;
            }
            quick_xml::events::Event::Text(text) if in_flash_mode => {
                let Some(tag) = current_tag.as_deref() else {
                    continue;
                };
                let value = text
                    .xml_content(quick_xml::XmlVersion::Implicit1_0)
                    .trim()
                    .to_owned();
                if value.is_empty() {
                    continue;
                }
                match tag {
                    "project" => info.project = Some(value),
                    "dagent" => info.dagent = Some(value),
                    "scatter" => info.scatter = Some(value),
                    "build_version" => info.build_version = Some(value),
                    _ => {}
                }
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
    }
    if info.scatter.is_none() {
        return Err("MTK V6 flash.xml is missing <scatter>.".into());
    }
    Ok(info)
}

pub fn parse_scatter_xml_summary(xml: &str) -> Result<(String, &'static str), String> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut current_tag: Option<String> = None;
    let mut chip = String::new();
    let mut storage_raw = String::new();
    let mut has_partition = false;
    loop {
        match reader.read_event().map_err(|error| error.to_string())? {
            quick_xml::events::Event::Start(tag) => {
                let name = tag.name().as_ref().to_owned();
                if name == "partition_index" {
                    has_partition = true;
                } else if name == "storage_type" && storage_raw.is_empty() {
                    for attr in tag.attributes().flatten() {
                        if attr.key.as_ref() == "name"
                            && let Ok(val) =
                                attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                        {
                            storage_raw = val.into_owned();
                        }
                    }
                }
                current_tag = Some(name);
            }
            quick_xml::events::Event::End(_) => {
                current_tag = None;
            }
            quick_xml::events::Event::Text(text) => {
                let Some(tag) = current_tag.as_deref() else {
                    continue;
                };
                let value = text
                    .xml_content(quick_xml::XmlVersion::Implicit1_0)
                    .trim()
                    .to_owned();
                match tag {
                    "platform" if chip.is_empty() => chip = value,
                    "storage" if storage_raw.is_empty() => storage_raw = value,
                    _ => {}
                }
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
    }
    if !regex::Regex::new(r"^(MT\d{4}[A-Z]?|ELBRUS)$")
        .expect("static chip pattern")
        .is_match(&chip)
    {
        return Err("Unsupported or missing MediaTek platform in the scatter XML.".into());
    }
    let storage = match storage_raw.as_str() {
        "EMMC" | "HW_STORAGE_EMMC" => "EMMC",
        "UFS" | "HW_STORAGE_UFS" => "UFS",
        "NAND" | "HW_STORAGE_NAND" => "NAND",
        _ => return Err("Unsupported or missing storage type in the scatter XML.".into()),
    };
    if !has_partition {
        return Err("The scatter XML has no partitions.".into());
    }
    Ok((chip, storage))
}

pub fn parse_scatter_xml_partition_table(
    xml: &str,
    base_dir: Option<&Path>,
) -> Vec<FirmwarePartitionInfo> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut table = Vec::new();
    let mut seen_names = HashSet::new();
    let mut in_partition = false;
    let mut current_tag: Option<String> = None;
    let mut name = String::new();
    let mut file_name = String::new();
    let mut is_download = true;
    let mut region: Option<String> = None;

    while let Ok(event) = reader.read_event() {
        match event {
            quick_xml::events::Event::Start(tag) => {
                let tag_name = tag.name().as_ref().to_owned();
                if tag_name == "partition_index" {
                    in_partition = true;
                    name.clear();
                    file_name.clear();
                    is_download = true;
                    region = None;
                } else if in_partition {
                    current_tag = Some(tag_name);
                }
            }
            quick_xml::events::Event::End(tag) => {
                if tag.name().as_ref() == "partition_index" && in_partition {
                    in_partition = false;
                    if !name.is_empty()
                        && !file_name.is_empty()
                        && !file_name.eq_ignore_ascii_case("NONE")
                        && seen_names.insert(name.to_ascii_lowercase())
                    {
                        let size_bytes = base_dir
                            .and_then(|dir| fs::metadata(dir.join(&file_name)).ok())
                            .map(|meta| meta.len());
                        let critical = is_critical_mtk_partition(&name);
                        table.push(FirmwarePartitionInfo {
                            name: name.clone(),
                            file_name: file_name.clone(),
                            size_bytes,
                            default_enabled: is_download,
                            selectable: true,
                            critical,
                            region: region.clone(),
                        });
                    }
                }
                current_tag = None;
            }
            quick_xml::events::Event::Text(text) if in_partition => {
                let Some(tag) = current_tag.as_deref() else {
                    continue;
                };
                let decoded = text.xml_content(quick_xml::XmlVersion::Implicit1_0);
                let val = decoded.trim();
                match tag {
                    "partition_name" => name = val.to_owned(),
                    "file_name" => file_name = val.to_owned(),
                    "is_download" => is_download = !val.eq_ignore_ascii_case("false"),
                    "region" if !val.is_empty() => region = Some(val.to_owned()),
                    _ => {}
                }
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
    }
    table
}

fn inspect_single_file(
    path: &Path,
    desktop_dir: Option<&Path>,
) -> Result<SingleFileDetails, String> {
    crate::flash_core::archive::ensure_not_dlp_encrypted(path)?;
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or("Firmware file name is missing.")?;
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".pac") {
        let mut file = File::open(path).map_err(|error| error.to_string())?;
        let length = file.metadata().map_err(|error| error.to_string())?.len();
        if length < 2124 {
            return Err(
                "PAC firmware file is truncated or invalid (smaller than 2124-byte header).".into(),
            );
        }
        let header = read_pac_header_info(&mut file, length)?;
        let summary = Some(header.summary());
        let package_product = Some(header.product).filter(|value| !value.trim().is_empty());
        let partition_table = read_pac_partition_entries(path);
        return Ok(SingleFileDetails {
            engine: FlashEngine::Unisoc,
            summary,
            package_product,
            package_chip: None,
            da_path: None,
            auth_path: None,
            partitions: Vec::new(),
            partition_table,
        });
    }
    if lower.ends_with("_scatter.txt") || (lower.ends_with(".txt") && lower.contains("scatter")) {
        let text = small_text_file(path)?;
        let (chip, storage) = parse_scatter_summary(&text)?;
        let parent = path.parent().unwrap_or(path);
        let (da_path, auth_path) = find_mtk_companion_files(parent, desktop_dir);
        let partition_table = parse_scatter_partition_table(&text, Some(parent));
        return Ok(SingleFileDetails {
            engine: FlashEngine::MtkV5,
            summary: Some(format!("{chip} · {storage} · Download Only")),
            package_product: None,
            package_chip: Some(chip),
            da_path,
            auth_path,
            partitions: Vec::new(),
            partition_table,
        });
    }
    if lower.ends_with(".xml") {
        let text = small_text_file(path)?;
        if is_v6_cflashtool_config_text(&text) {
            let partition_table = parse_v6_partition_table(&text);
            return Ok(SingleFileDetails {
                engine: FlashEngine::MtkV6,
                summary: Some("MTK V6 · WRITE-PARTITIONS".into()),
                package_product: None,
                package_chip: None,
                da_path: None,
                auth_path: None,
                partitions: Vec::new(),
                partition_table,
            });
        }
        if is_v6_flash_mode_xml_text(&text) {
            let info = parse_flash_mode_info(&text)?;
            let parent = path.parent().unwrap_or(path);
            let scatter_rel = info.scatter.as_deref().unwrap_or_default();
            let scatter_path = normalize_lexical_path(&parent.join(scatter_rel));
            let scatter_text = small_text_file(&scatter_path)?;
            let (chip, storage) = parse_scatter_xml_summary(&scatter_text)?;
            let partition_table =
                parse_scatter_xml_partition_table(&scatter_text, scatter_path.parent());
            let da_path = info
                .dagent
                .as_deref()
                .map(|rel| normalize_lexical_path(&parent.join(rel)))
                .filter(|p| p.is_file());
            let (_, auth_path) = find_mtk_companion_files(parent, desktop_dir);
            return Ok(SingleFileDetails {
                engine: FlashEngine::MtkV6,
                summary: Some(format!("{chip} · {storage} · MTK V6")),
                package_product: info.project,
                package_chip: Some(chip),
                da_path,
                auth_path,
                partitions: Vec::new(),
                partition_table,
            });
        }
        if text.contains("MTK_PLATFORM_CFG") {
            return Err(
                "Scatter XML requires download_agent/flash.xml (MTK V6). Select download_agent/flash.xml or the firmware folder."
                    .into(),
            );
        }
        return Err("XML file is not an MTK V6 flash.xml or cflashtool-config file.".into());
    }
    if lower.ends_with(".img") {
        let partition = partition_from_img_name(file_name).unwrap_or("boot");
        let images = vec![FastbootImage {
            partition: partition.to_owned(),
            file_name: file_name.to_owned(),
            relative_path: file_name.to_owned(),
        }];
        let partition_table = fastboot_partition_table(&images, Some(path));
        return Ok(SingleFileDetails {
            engine: FlashEngine::Fastboot,
            summary: Some(format!("Fastboot · {partition}")),
            package_product: None,
            package_chip: None,
            da_path: None,
            auth_path: None,
            partitions: images,
            partition_table,
        });
    }
    Err("Unsupported firmware file. Choose a .pac, scatter .txt, V6 .xml, .img, or .zip.".into())
}

pub fn detect_boot_layout_from_names<S: AsRef<str>>(names: &[S]) -> Vec<String> {
    const KNOWN: &[&str] = &[
        "boot",
        "init_boot",
        "vendor_boot",
        "boot-debug",
        "init_boot-debug",
        "vendor_boot-debug",
    ];
    let mut found = Vec::new();
    for &label in KNOWN {
        let matched = names.iter().any(|raw| {
            let file = raw
                .as_ref()
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            let Some(stem) = file.strip_suffix(".img") else {
                return false;
            };
            stem == label || stem == format!("{label}_a") || stem == format!("{label}_b")
        });
        if matched {
            found.push(label.to_owned());
        }
    }
    found
}

type InspectedPackageEntries = (Vec<FirmwareCandidate>, Vec<FastbootImage>, Vec<String>);

fn inspect_zip_entries(archive_path: &Path) -> Result<InspectedPackageEntries, String> {
    super::archive::ensure_not_dlp_encrypted(archive_path)?;
    let file = File::open(archive_path).map_err(|error| format!("[io_error] {error}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|error| error.to_string())?;
    let mut candidates = Vec::new();
    let mut images = Vec::new();
    let mut invalid_errors = Vec::new();
    let mut entry_names = Vec::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let Some(rel_path) = entry.enclosed_name() else {
            continue;
        };
        let rel_str = rel_path.to_string_lossy().replace('\\', "/");
        if rel_str.starts_with("__MACOSX/") {
            continue;
        }
        let file_name = rel_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_owned();
        entry_names.push(file_name.clone());
        let lower = file_name.to_ascii_lowercase();
        let size = entry.size();
        if lower.ends_with(".pac") {
            match read_pac_header_info(&mut entry, size) {
                Ok(info) => {
                    candidates.push(FirmwareCandidate {
                        name: file_name,
                        relative_path: rel_str,
                        engine: FlashEngine::Unisoc,
                        bytes: Some(size),
                        summary: Some(info.summary()),
                    });
                }
                Err(error) => invalid_errors.push(format!("{file_name}: {error}")),
            }
        } else if lower.ends_with("_scatter.txt") {
            let mut text = String::new();
            let _ = (&mut entry).take(2 * 1024 * 1024).read_to_string(&mut text);
            match parse_scatter_summary(&text) {
                Ok((chip, storage)) => {
                    candidates.push(FirmwareCandidate {
                        name: file_name,
                        relative_path: rel_str,
                        engine: FlashEngine::MtkV5,
                        bytes: Some(size),
                        summary: Some(format!("{chip} · {storage} · Download Only")),
                    });
                }
                Err(error) => invalid_errors.push(format!("{file_name}: {error}")),
            }
        } else if lower.ends_with(".xml") && size <= 2 * 1024 * 1024 {
            let mut text = String::new();
            if (&mut entry)
                .take(64 * 1024)
                .read_to_string(&mut text)
                .is_ok()
                && is_v6_xml_text(&text)
            {
                let summary = if is_v6_flash_mode_xml_text(&text) {
                    parse_flash_mode_info(&text)
                        .ok()
                        .and_then(|info| info.project)
                        .map(|project| format!("{project} · MTK V6"))
                        .unwrap_or_else(|| "MTK V6 · flash.xml".into())
                } else {
                    "MTK V6 · WRITE-PARTITIONS".into()
                };
                candidates.push(FirmwareCandidate {
                    name: file_name,
                    relative_path: rel_str,
                    engine: FlashEngine::MtkV6,
                    bytes: Some(size),
                    summary: Some(summary),
                });
            }
        } else if let Some(partition) = partition_from_img_name(&file_name) {
            images.push(FastbootImage {
                partition: partition.to_owned(),
                file_name,
                relative_path: rel_str,
            });
        }
    }
    if candidates.is_empty() && images.is_empty() && !invalid_errors.is_empty() {
        return Err(invalid_errors.join("; "));
    }
    candidates.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    images.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    let boot_layout = detect_boot_layout_from_names(&entry_names);
    Ok((candidates, images, boot_layout))
}

fn collect_directory_entries(
    root: &Path,
    depth: usize,
    out: &mut Vec<(PathBuf, String, u64)>,
) -> Result<(), String> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error)
            if cfg!(windows)
                && is_remote_path(root)
                && error.kind() == std::io::ErrorKind::PermissionDenied =>
        {
            if let Ok(res) = crate::cmd_util::list_dir_python(root) {
                for item in res.entries {
                    let path = root.join(&item.name);
                    if item.is_dir && depth == 0 {
                        collect_directory_entries(&path, 1, out)?;
                    } else if !item.is_dir {
                        out.push((path, item.name, item.size));
                    }
                }
                return Ok(());
            }
            if let Ok(items) = crate::cmd_util::list_dir_win32(root) {
                for item in items {
                    let path = root.join(&item.name);
                    if item.is_dir && depth == 0 {
                        collect_directory_entries(&path, 1, out)?;
                    } else if !item.is_dir {
                        out.push((path, item.name, item.size));
                    }
                }
                return Ok(());
            }
            return Err(format!(
                "Could not read directory {}: {error}",
                root.display()
            ));
        }
        Err(error) => {
            return Err(format!(
                "Could not read directory {}: {error}",
                root.display()
            ));
        }
    };
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let kind = entry.file_type().map_err(|error| error.to_string())?;
        let path = entry.path();
        if kind.is_dir() && depth == 0 {
            collect_directory_entries(&path, 1, out)?;
        } else if kind.is_file() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            out.push((path, name, bytes));
        }
    }
    Ok(())
}

fn inspect_directory(dir: &Path) -> Result<InspectedPackageEntries, String> {
    let mut files = Vec::new();
    collect_directory_entries(dir, 0, &mut files)?;
    files.sort_by(|left, right| left.0.cmp(&right.0));
    let mut candidates = Vec::new();
    let mut images = Vec::new();
    let mut invalid_errors = Vec::new();
    let mut entry_names = Vec::new();
    for (path, name, bytes) in files {
        entry_names.push(name.clone());
        let rel = path
            .strip_prefix(dir)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".pac") {
            match File::open(&path)
                .map_err(|error| error.to_string())
                .and_then(|mut file| read_pac_header_info(&mut file, bytes))
            {
                Ok(info) => {
                    candidates.push(FirmwareCandidate {
                        name,
                        relative_path: rel,
                        engine: FlashEngine::Unisoc,
                        bytes: Some(bytes),
                        summary: Some(info.summary()),
                    });
                }
                Err(error) => invalid_errors.push(format!("{name}: {error}")),
            }
        } else if lower.ends_with("_scatter.txt") {
            match small_text_file(&path).and_then(|text| parse_scatter_summary(&text)) {
                Ok((chip, storage)) => {
                    candidates.push(FirmwareCandidate {
                        name,
                        relative_path: rel,
                        engine: FlashEngine::MtkV5,
                        bytes: Some(bytes),
                        summary: Some(format!("{chip} · {storage} · Download Only")),
                    });
                }
                Err(error) => invalid_errors.push(format!("{name}: {error}")),
            }
        } else if lower.ends_with(".xml") && bytes <= 2 * 1024 * 1024 {
            if let Ok(text) = small_text_file(&path)
                && is_v6_xml_text(&text)
            {
                let summary = if is_v6_flash_mode_xml_text(&text) {
                    parse_flash_mode_info(&text)
                        .ok()
                        .and_then(|info| info.project)
                        .map(|project| format!("{project} · MTK V6"))
                        .unwrap_or_else(|| "MTK V6 · flash.xml".into())
                } else {
                    "MTK V6 · WRITE-PARTITIONS".into()
                };
                candidates.push(FirmwareCandidate {
                    name,
                    relative_path: rel,
                    engine: FlashEngine::MtkV6,
                    bytes: Some(bytes),
                    summary: Some(summary),
                });
            }
        } else if let Some(partition) = partition_from_img_name(&name) {
            images.push(FastbootImage {
                partition: partition.to_owned(),
                file_name: name,
                relative_path: rel,
            });
        }
    }
    if candidates.is_empty() && images.is_empty() && !invalid_errors.is_empty() {
        return Err(invalid_errors.join("; "));
    }
    let boot_layout = detect_boot_layout_from_names(&entry_names);
    Ok((candidates, images, boot_layout))
}

pub fn resolve_version(
    raw_path: &str,
    candidate: Option<&str>,
    desktop_dir: Option<&Path>,
) -> Result<ResolvedFirmware, String> {
    let normalized = normalize_path(raw_path)?;
    let is_remote = is_remote_path(&normalized);
    let metadata = fs::metadata(&normalized).map_err(|error| {
        format!(
            "[io_error] Could not access {}: {error}",
            normalized.display()
        )
    })?;

    if metadata.is_file() {
        if metadata.len() == 0 {
            return Err("Firmware file is empty (0 bytes).".into());
        }
        let lower = normalized
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if lower.ends_with(".zip") {
            let (candidates, images, boot_layout) = inspect_zip_entries(&normalized)?;
            return build_bundle_resolution(
                raw_path,
                normalized,
                is_remote,
                true,
                candidates,
                images,
                boot_layout,
                candidate,
                desktop_dir,
            );
        }
        let details = inspect_single_file(&normalized, desktop_dir)?;
        let selected_file = normalized
            .file_name()
            .and_then(|value| value.to_str())
            .map(str::to_owned);
        let boot_layout = selected_file
            .as_deref()
            .map(|name| detect_boot_layout_from_names(&[name]))
            .unwrap_or_default();
        let available = resolve_vendor_engine(details.engine, desktop_dir).is_some();
        return Ok(ResolvedFirmware {
            input_path: raw_path.trim().to_owned(),
            normalized_path: normalized,
            is_remote,
            is_archive: false,
            engine: Some(details.engine),
            selected_file,
            summary: details.summary,
            package_product: details.package_product,
            package_chip: details.package_chip,
            candidates: Vec::new(),
            da_path: details.da_path,
            auth_path: details.auth_path,
            partitions: details.partitions,
            engine_available: available,
            engine_hint: (!available).then(|| engine_hint(details.engine).to_owned()),
            needs_staging: is_remote,
            boot_layout,
            partition_table: details.partition_table,
        });
    }

    if metadata.is_dir() {
        let (candidates, images, boot_layout) = inspect_directory(&normalized)?;
        return build_bundle_resolution(
            raw_path,
            normalized,
            is_remote,
            false,
            candidates,
            images,
            boot_layout,
            candidate,
            desktop_dir,
        );
    }

    Err("Choose a regular firmware file, archive, or directory.".into())
}

#[allow(clippy::too_many_arguments)]
fn build_bundle_resolution(
    raw_path: &str,
    normalized: PathBuf,
    is_remote: bool,
    is_archive: bool,
    candidates: Vec<FirmwareCandidate>,
    images: Vec<FastbootImage>,
    boot_layout: Vec<String>,
    candidate_filter: Option<&str>,
    desktop_dir: Option<&Path>,
) -> Result<ResolvedFirmware, String> {
    if candidates.is_empty() && !images.is_empty() {
        let available = resolve_vendor_engine(FlashEngine::Fastboot, desktop_dir).is_some();
        let names: Vec<_> = images.iter().map(|img| img.partition.as_str()).collect();
        let summary = Some(format!(
            "Fastboot · {} image(s): {}",
            images.len(),
            names.join(", ")
        ));
        let partition_table =
            fastboot_partition_table(&images, (!is_archive).then_some(normalized.as_path()));
        return Ok(ResolvedFirmware {
            input_path: raw_path.trim().to_owned(),
            normalized_path: normalized,
            is_remote,
            is_archive,
            engine: Some(FlashEngine::Fastboot),
            selected_file: Some(format!("{} partition image(s)", images.len())),
            summary,
            package_product: None,
            package_chip: None,
            candidates: Vec::new(),
            da_path: None,
            auth_path: None,
            partitions: images,
            engine_available: available,
            engine_hint: (!available).then(|| engine_hint(FlashEngine::Fastboot).to_owned()),
            needs_staging: is_remote || is_archive,
            boot_layout,
            partition_table,
        });
    }

    if candidates.is_empty() {
        return Err(
            "No supported firmware (.pac, *_scatter.txt, V6 .xml, or .img) was found.".into(),
        );
    }

    let picked = if let Some(filter) = candidate_filter.map(str::trim).filter(|s| !s.is_empty()) {
        Some(
            candidates
                .iter()
                .find(|item| item.relative_path == filter || item.name == filter)
                .ok_or_else(|| format!("Firmware candidate '{filter}' was not found."))?
                .clone(),
        )
    } else if candidates.len() == 1 {
        Some(candidates[0].clone())
    } else {
        None
    };

    if let Some(mut chosen) = picked {
        let mut package_product = None;
        let mut package_chip = None;
        if let Some(summary) = &chosen.summary {
            if chosen.engine == FlashEngine::Unisoc {
                package_product = summary
                    .split(" · ")
                    .next()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
            } else if chosen.engine == FlashEngine::MtkV5 {
                package_chip = summary
                    .split(" · ")
                    .next()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
            }
        }
        let (mut da_path, auth_path) = if chosen.engine == FlashEngine::MtkV5 && !is_archive {
            let pkg_dir = normalized
                .join(&chosen.relative_path)
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| normalized.clone());
            find_mtk_companion_files(&pkg_dir, desktop_dir)
        } else {
            (None, None)
        };
        let partition_table = match chosen.engine {
            FlashEngine::MtkV5 => {
                if is_archive {
                    read_zip_text_entry(&normalized, &chosen.relative_path)
                        .map(|text| parse_scatter_partition_table(&text, None))
                        .unwrap_or_default()
                } else {
                    let scatter_path = normalized.join(&chosen.relative_path);
                    small_text_file(&scatter_path)
                        .map(|text| parse_scatter_partition_table(&text, scatter_path.parent()))
                        .unwrap_or_default()
                }
            }
            FlashEngine::MtkV6 => {
                let xml_text = if is_archive {
                    read_zip_text_entry(&normalized, &chosen.relative_path)
                } else {
                    small_text_file(&normalized.join(&chosen.relative_path)).ok()
                };
                match xml_text {
                    Some(text) if is_v6_flash_mode_xml_text(&text) => {
                        if let Ok(info) = parse_flash_mode_info(&text) {
                            package_product = info.project.clone();
                            let scatter_rel = info.scatter.as_deref().unwrap_or_default();
                            if is_archive {
                                let scatter_zip_rel =
                                    normalize_zip_relative_path(&chosen.relative_path, scatter_rel);
                                if let Some(scatter_text) =
                                    read_zip_text_entry(&normalized, &scatter_zip_rel)
                                {
                                    if let Ok((chip, storage)) =
                                        parse_scatter_xml_summary(&scatter_text)
                                    {
                                        package_chip = Some(chip.clone());
                                        chosen.summary =
                                            Some(format!("{chip} · {storage} · MTK V6"));
                                    }
                                    parse_scatter_xml_partition_table(&scatter_text, None)
                                } else {
                                    Vec::new()
                                }
                            } else {
                                let flash_xml_path = normalized.join(&chosen.relative_path);
                                let flash_dir = flash_xml_path.parent().unwrap_or(&normalized);
                                if let Some(dagent) = info.dagent.as_deref() {
                                    let candidate_da =
                                        normalize_lexical_path(&flash_dir.join(dagent));
                                    if candidate_da.is_file() {
                                        da_path = Some(candidate_da);
                                    }
                                }
                                let scatter_path =
                                    normalize_lexical_path(&flash_dir.join(scatter_rel));
                                if let Ok(scatter_text) = small_text_file(&scatter_path) {
                                    if let Ok((chip, storage)) =
                                        parse_scatter_xml_summary(&scatter_text)
                                    {
                                        package_chip = Some(chip.clone());
                                        chosen.summary =
                                            Some(format!("{chip} · {storage} · MTK V6"));
                                    }
                                    parse_scatter_xml_partition_table(
                                        &scatter_text,
                                        scatter_path.parent(),
                                    )
                                } else {
                                    Vec::new()
                                }
                            }
                        } else {
                            Vec::new()
                        }
                    }
                    Some(text) => parse_v6_partition_table(&text),
                    None => Vec::new(),
                }
            }
            FlashEngine::Unisoc => {
                if is_archive {
                    Vec::new()
                } else {
                    read_pac_partition_entries(&normalized.join(&chosen.relative_path))
                }
            }
            FlashEngine::Fastboot => Vec::new(),
        };
        let available = resolve_vendor_engine(chosen.engine, desktop_dir).is_some();
        return Ok(ResolvedFirmware {
            input_path: raw_path.trim().to_owned(),
            normalized_path: normalized,
            is_remote,
            is_archive,
            engine: Some(chosen.engine),
            selected_file: Some(chosen.relative_path),
            summary: chosen.summary,
            package_product,
            package_chip,
            candidates,
            da_path,
            auth_path,
            partitions: Vec::new(),
            engine_available: available,
            engine_hint: (!available).then(|| engine_hint(chosen.engine).to_owned()),
            needs_staging: is_remote || is_archive,
            boot_layout,
            partition_table,
        });
    }

    Ok(ResolvedFirmware {
        input_path: raw_path.trim().to_owned(),
        normalized_path: normalized,
        is_remote,
        is_archive,
        engine: None,
        selected_file: None,
        summary: Some(format!(
            "Found {} firmware candidates; select one to continue.",
            candidates.len()
        )),
        package_product: None,
        package_chip: None,
        candidates,
        da_path: None,
        auth_path: None,
        partitions: Vec::new(),
        engine_available: true,
        engine_hint: None,
        needs_staging: is_remote || is_archive,
        boot_layout,
        partition_table: Vec::new(),
    })
}

pub(crate) fn scatter_partition_field<'a>(partition: &'a str, name: &str) -> Option<&'a str> {
    partition.lines().find_map(|line| {
        let (key, value) = line.trim().split_once(':')?;
        (key == name).then(|| value.trim().trim_matches(['"', '\'']))
    })
}

pub(crate) fn active_scatter_partitions(text: &str) -> impl Iterator<Item = (&str, &str)> {
    text.split("- partition_index:")
        .skip(1)
        .filter_map(|partition| {
            if scatter_partition_field(partition, "is_download")
                .is_some_and(|value| value.eq_ignore_ascii_case("false"))
            {
                return None;
            }
            let file_name = scatter_partition_field(partition, "file_name")?;
            if file_name.is_empty() || file_name.eq_ignore_ascii_case("NONE") {
                return None;
            }
            Some((partition, file_name))
        })
}

pub fn collect_scatter_images(
    scatter_path: &Path,
    confined_root: Option<&Path>,
) -> Result<Vec<PathBuf>, String> {
    let parent = scatter_path
        .parent()
        .ok_or("Missing scatter package directory.")?;
    let canonical_root = confined_root
        .map(|root| root.canonicalize().map_err(|error| error.to_string()))
        .transpose()?;
    let text = small_text_file(scatter_path)?;
    let mut files = vec![
        scatter_path
            .canonicalize()
            .unwrap_or_else(|_| scatter_path.to_path_buf()),
    ];
    for (_, value) in active_scatter_partitions(&text) {
        let relative = Path::new(value);
        if relative.is_absolute()
            || value.contains(':')
            || relative
                .components()
                .any(|part| part == Component::ParentDir)
        {
            return Err(format!(
                "Scatter partition references an invalid file path: {value}"
            ));
        }
        let image = parent.join(relative);
        if let Some(root) = canonical_root.as_ref() {
            let resolved = image
                .canonicalize()
                .map_err(|error| format!("{}: {error}", image.display()))?;
            if !resolved.starts_with(root) || !resolved.is_file() {
                return Err(format!(
                    "Scatter image is outside the staged package: {value}"
                ));
            }
            if !image
                .symlink_metadata()
                .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0)
            {
                return Err(format!(
                    "Scatter partition image must be a non-empty file: {value}"
                ));
            }
            files.push(resolved);
        } else {
            let metadata = fs::symlink_metadata(&image)
                .map_err(|_| format!("Missing scatter partition image: {value}"))?;
            if !metadata.is_file() || metadata.len() == 0 {
                return Err(format!(
                    "Scatter partition image must be a non-empty file: {value}"
                ));
            }
            files.push(image);
        }
    }
    files.sort_unstable();
    files.dedup();
    Ok(files)
}

pub fn validate_scatter_images(scatter_path: &Path) -> Result<(), String> {
    collect_scatter_images(scatter_path, None).map(|_| ())
}

pub fn validate_fastboot_images(local_root: &Path, images: &[FastbootImage]) -> Result<(), String> {
    for img in images {
        let path = if local_root.is_file() {
            local_root.to_path_buf()
        } else {
            local_root.join(&img.relative_path)
        };
        let metadata = fs::symlink_metadata(&path).map_err(|_| {
            format!(
                "Missing Fastboot partition image for '{}': {}",
                img.partition, img.relative_path
            )
        })?;
        if !metadata.is_file() || metadata.len() == 0 {
            return Err(format!(
                "Fastboot image for '{}' must be a non-empty file: {}",
                img.partition, img.relative_path
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    #[test]
    fn detects_gki_and_debug_boot_layout_from_names() {
        let layout = super::detect_boot_layout_from_names(&[
            "images/boot.img",
            "images/init_boot.img",
            "images/vendor_boot-debug.img",
            "images/system.img",
        ]);
        assert_eq!(layout, vec!["boot", "init_boot", "vendor_boot-debug"]);
    }

    #[test]
    fn parses_scatter_and_v6_partition_tables_with_critical_flags_and_sizes() {
        let dir = std::env::temp_dir().join(format!("spm-pt-table-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("boot.img"), vec![0_u8; 4096]).unwrap();

        let scatter = "- general: MTK_PLATFORM_CFG\n  platform: MT6768\n  storage: EMMC\n- partition_index: SYS0\n  partition_name: preloader\n  file_name: preloader.bin\n  is_download: true\n  region: EMMC_BOOT_1\n- partition_index: SYS1\n  partition_name: boot\n  file_name: boot.img\n  is_download: true\n  region: EMMC_USER\n- partition_index: SYS2\n  partition_name: userdata\n  file_name: userdata.img\n  is_download: false\n  region: EMMC_USER\n- partition_index: SYS3\n  partition_name: pgpt\n  file_name: NONE\n  is_download: false\n";
        let table = super::parse_scatter_partition_table(scatter, Some(&dir));
        assert_eq!(table.len(), 3);
        assert_eq!(table[0].name, "preloader");
        assert!(table[0].critical);
        assert!(table[0].default_enabled);
        assert!(table[0].selectable);
        assert_eq!(table[0].region.as_deref(), Some("EMMC_BOOT_1"));

        assert_eq!(table[1].name, "boot");
        assert!(!table[1].critical);
        assert_eq!(table[1].size_bytes, Some(4096));

        assert_eq!(table[2].name, "userdata");
        assert!(table[2].critical);
        assert!(!table[2].default_enabled);

        let v6_xml = r#"<cflashtool-config><commands><WRITE-PARTITIONS><flash_list><pt name="boot" file_name="boot.img"/><pt name="nvram"/></flash_list></WRITE-PARTITIONS></commands></cflashtool-config>"#;
        let v6_table = super::parse_v6_partition_table(v6_xml);
        assert_eq!(v6_table.len(), 2);
        assert_eq!(v6_table[0].name, "boot");
        assert_eq!(v6_table[0].file_name, "boot.img");
        assert!(!v6_table[0].critical);
        assert!(v6_table[0].selectable);
        assert_eq!(v6_table[1].name, "nvram");
        assert!(v6_table[1].critical);

        let _ = fs::remove_dir_all(&dir);
    }
}
