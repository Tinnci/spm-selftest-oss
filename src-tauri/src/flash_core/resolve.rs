use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use tauri::Url;

use crate::self_test;

use super::types::{FastbootImage, FirmwareCandidate, FlashEngine, ResolvedFirmware};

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

const MAX_ZIP_ENTRIES: usize = 512;
const MAX_ZIP_TOTAL_BYTES: u64 = 32 * 1024 * 1024 * 1024;

struct SingleFileDetails {
    engine: FlashEngine,
    summary: Option<String>,
    package_product: Option<String>,
    package_chip: Option<String>,
    da_path: Option<PathBuf>,
    auth_path: Option<PathBuf>,
    partitions: Vec<FastbootImage>,
}

struct PacHeaderInfo {
    product: String,
    version: String,
    entries: u64,
}

impl PacHeaderInfo {
    fn summary(&self) -> String {
        format!(
            "{} · {} · {} entries",
            self.product, self.version, self.entries
        )
    }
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

pub fn normalize_path(raw: &str) -> Result<PathBuf, String> {
    let candidate = extract_path_candidate(raw);
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return Err("Enter a firmware file, folder, or archive path.".into());
    }
    let path = if let Some(smb) = trimmed.strip_prefix("smb://") {
        let url = Url::parse(&format!("file://{smb}")).map_err(|error| error.to_string())?;
        if url.host_str().is_none() || url.query().is_some() || url.fragment().is_some() {
            return Err("Enter an SMB server and share without URL options.".into());
        }
        url.to_file_path().map_err(|_| {
            "Use a Windows UNC path or an absolute path to the mounted SMB share.".to_owned()
        })?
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

pub fn resolve_adb() -> Option<PathBuf> {
    super::tools::resolve_tool(super::tools::FlashToolKind::Adb, None)
        .path
        .or_else(|| self_test::resolve_adb_path(None))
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

pub fn is_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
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

pub fn parse_scatter_summary(text: &str) -> Result<(String, &'static str), String> {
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

fn is_supported_pac_version(version: &str) -> bool {
    version.starts_with("BP_R1") || version.starts_with("BP_R2")
}

fn read_pac_header_info(reader: &mut dyn Read, length: u64) -> Result<PacHeaderInfo, String> {
    const HEADER: usize = 2124;
    const ENTRY: u64 = 2580;
    let mut header = [0_u8; HEADER];
    reader
        .read_exact(&mut header)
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
    if !is_supported_pac_version(&text(0, 44))
        || word(2116) != 0xFFFAFFFA
        || count == 0
        || index < HEADER as u64
        || index + ENTRY * count > length
    {
        return Err("Invalid or unsupported PAC header.".into());
    }
    Ok(PacHeaderInfo {
        product: text(52, 564),
        version: text(564, 1076),
        entries: count,
    })
}

pub fn verify_pac_full(path: &Path) -> Result<String, String> {
    const HEADER: usize = 2124;
    const ENTRY: u64 = 2580;
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let length = file.metadata().map_err(|error| error.to_string())?.len();
    let mut header = [0_u8; HEADER];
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
    if !is_supported_pac_version(&text(0, 44))
        || word(2116) != 0xFFFAFFFA
        || count == 0
        || index < HEADER as u64
        || index + ENTRY * count > length
    {
        return Err("Invalid or unsupported PAC header.".into());
    }
    let table: [u16; 256] = std::array::from_fn(|idx| {
        (0..8).fold(idx as u16, |crc, _| {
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
        let read = file.read(&mut data).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        checksum = crc16(checksum, &data[..read]);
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
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        let mut names: Vec<_> = entries
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
            .map(|entry| entry.path())
            .collect();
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

fn is_v6_xml_text(text: &str) -> bool {
    text.contains("<cflashtool-config")
}

fn inspect_single_file(
    path: &Path,
    desktop_dir: Option<&Path>,
) -> Result<SingleFileDetails, String> {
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
        return Ok(SingleFileDetails {
            engine: FlashEngine::Unisoc,
            summary,
            package_product,
            package_chip: None,
            da_path: None,
            auth_path: None,
            partitions: Vec::new(),
        });
    }
    if lower.ends_with("_scatter.txt") || (lower.ends_with(".txt") && lower.contains("scatter")) {
        let text = small_text_file(path)?;
        let (chip, storage) = parse_scatter_summary(&text)?;
        let parent = path.parent().unwrap_or(path);
        let (da_path, auth_path) = find_mtk_companion_files(parent, desktop_dir);
        return Ok(SingleFileDetails {
            engine: FlashEngine::MtkV5,
            summary: Some(format!("{chip} · {storage} · Download Only")),
            package_product: None,
            package_chip: Some(chip),
            da_path,
            auth_path,
            partitions: Vec::new(),
        });
    }
    if lower.ends_with(".xml") {
        let text = small_text_file(path)?;
        if !is_v6_xml_text(&text) {
            return Err("XML file is not an MTK V6 cflashtool-config file.".into());
        }
        return Ok(SingleFileDetails {
            engine: FlashEngine::MtkV6,
            summary: Some("MTK V6 · WRITE-PARTITIONS".into()),
            package_product: None,
            package_chip: None,
            da_path: None,
            auth_path: None,
            partitions: Vec::new(),
        });
    }
    if lower.ends_with(".img") {
        let partition = partition_from_img_name(file_name).unwrap_or("boot");
        let images = vec![FastbootImage {
            partition: partition.to_owned(),
            file_name: file_name.to_owned(),
            relative_path: file_name.to_owned(),
        }];
        return Ok(SingleFileDetails {
            engine: FlashEngine::Fastboot,
            summary: Some(format!("Fastboot · {partition}")),
            package_product: None,
            package_chip: None,
            da_path: None,
            auth_path: None,
            partitions: images,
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
    let file = File::open(archive_path).map_err(|error| error.to_string())?;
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
                candidates.push(FirmwareCandidate {
                    name: file_name,
                    relative_path: rel_str,
                    engine: FlashEngine::MtkV6,
                    bytes: Some(size),
                    summary: Some("MTK V6 · WRITE-PARTITIONS".into()),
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
    let entries = fs::read_dir(root)
        .map_err(|error| format!("Could not read directory {}: {error}", root.display()))?;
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
                candidates.push(FirmwareCandidate {
                    name,
                    relative_path: rel,
                    engine: FlashEngine::MtkV6,
                    bytes: Some(bytes),
                    summary: Some("MTK V6 · WRITE-PARTITIONS".into()),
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
    let metadata = fs::metadata(&normalized)
        .map_err(|error| format!("Could not access {}: {error}", normalized.display()))?;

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

    if let Some(chosen) = picked {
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
        let (da_path, auth_path) = if chosen.engine == FlashEngine::MtkV5 && !is_archive {
            let pkg_dir = normalized
                .join(&chosen.relative_path)
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| normalized.clone());
            find_mtk_companion_files(&pkg_dir, desktop_dir)
        } else {
            (None, None)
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
    })
}

pub fn extract_zip_safely(archive_path: &Path, dest: &Path) -> Result<(), String> {
    extract_zip_safely_with_progress(archive_path, dest, |_, _| {})
}

pub fn extract_zip_safely_with_progress<F>(
    archive_path: &Path,
    dest: &Path,
    on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64),
{
    let never_cancel = std::sync::atomic::AtomicBool::new(false);
    extract_zip_safely_cancellable(archive_path, dest, &never_cancel, on_progress)
}

pub fn extract_zip_safely_cancellable<F>(
    archive_path: &Path,
    dest: &Path,
    cancel: &std::sync::atomic::AtomicBool,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64),
{
    use std::io::{BufReader, Read, Write};
    use std::sync::{
        Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    };

    let file = File::open(archive_path).map_err(|error| error.to_string())?;
    let mut archive = zip::ZipArchive::new(BufReader::with_capacity(2 * 1024 * 1024, file))
        .map_err(|error| error.to_string())?;
    if archive.is_empty() {
        return Err("Firmware archive is empty.".into());
    }
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "Firmware archive has too many entries ({}; max {MAX_ZIP_ENTRIES}).",
            archive.len()
        ));
    }
    fs::create_dir_all(dest).map_err(|error| error.to_string())?;
    let mut total_bytes = 0_u64;
    let mut jobs: Vec<(usize, PathBuf, u64)> = Vec::new();
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|error| error.to_string())?;
        if entry
            .unix_mode()
            .is_some_and(|mode| (mode & 0o170000) == 0o120000)
        {
            return Err(format!(
                "Archive contains an unsupported symbolic link: {:?}",
                entry.name()
            ));
        }
        let Some(relative) = entry.enclosed_name() else {
            return Err(format!(
                "Archive entry has an unsafe path: {:?}",
                entry.name()
            ));
        };
        let entry_size = entry.size();
        total_bytes = total_bytes
            .checked_add(entry_size)
            .ok_or("Firmware archive total size overflow.")?;
        if total_bytes > MAX_ZIP_TOTAL_BYTES {
            return Err("Firmware archive uncompressed size exceeds 32 GiB safety limit.".into());
        }
        let target = dest.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&target).map_err(|error| error.to_string())?;
        } else {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            jobs.push((index, target, entry_size));
        }
    }

    if jobs.len() <= 1 {
        let mut extracted_bytes = 0_u64;
        let mut buffer = vec![0_u8; 4 * 1024 * 1024];
        for (index, target, entry_size) in jobs {
            let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
            let mut out = File::create(&target).map_err(|error| error.to_string())?;
            let _ = out.set_len(entry_size);
            loop {
                if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                    return Err("Extraction cancelled by user.".into());
                }
                let count = entry.read(&mut buffer).map_err(|error| error.to_string())?;
                if count == 0 {
                    break;
                }
                out.write_all(&buffer[..count])
                    .map_err(|error| error.to_string())?;
                extracted_bytes = extracted_bytes.saturating_add(count as u64);
                on_progress(extracted_bytes, total_bytes);
            }
        }
        return Ok(());
    }

    jobs.sort_unstable_by_key(|a| std::cmp::Reverse(a.2));
    let worker_count = jobs.len().min(
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2)
            .clamp(1, 4),
    );
    let next_index = AtomicUsize::new(0);
    let aborted = AtomicBool::new(false);
    let first_error: Mutex<Option<String>> = Mutex::new(None);
    let (tx, rx) = mpsc::channel::<u64>();
    let jobs_ref = &jobs;

    std::thread::scope(|scope| {
        for _ in 0..worker_count {
            let tx = tx.clone();
            let next_ref = &next_index;
            let aborted_ref = &aborted;
            let error_ref = &first_error;
            scope.spawn(move || {
                let run: Result<(), String> = (|| {
                    let f = File::open(archive_path).map_err(|error| error.to_string())?;
                    let mut local_archive =
                        zip::ZipArchive::new(BufReader::with_capacity(1024 * 1024, f))
                            .map_err(|error| error.to_string())?;
                    let mut buffer = vec![0_u8; 2 * 1024 * 1024];
                    while !aborted_ref.load(Ordering::Relaxed) && !cancel.load(Ordering::Relaxed) {
                        let job_idx = next_ref.fetch_add(1, Ordering::Relaxed);
                        let Some((entry_index, target, entry_size)) = jobs_ref.get(job_idx) else {
                            break;
                        };
                        let mut entry = local_archive
                            .by_index(*entry_index)
                            .map_err(|error| error.to_string())?;
                        let mut out = File::create(target).map_err(|error| error.to_string())?;
                        let _ = out.set_len(*entry_size);
                        loop {
                            if aborted_ref.load(Ordering::Relaxed) || cancel.load(Ordering::Relaxed)
                            {
                                return Err("Extraction cancelled by user.".into());
                            }
                            let count =
                                entry.read(&mut buffer).map_err(|error| error.to_string())?;
                            if count == 0 {
                                break;
                            }
                            out.write_all(&buffer[..count])
                                .map_err(|error| error.to_string())?;
                            let _ = tx.send(count as u64);
                        }
                    }
                    Ok(())
                })();
                if let Err(err) = run {
                    aborted_ref.store(true, Ordering::Relaxed);
                    if let Ok(mut guard) = error_ref.lock()
                        && guard.is_none()
                    {
                        *guard = Some(err);
                    }
                }
            });
        }
        drop(tx);
        let mut extracted_bytes = 0_u64;
        for delta in rx {
            extracted_bytes = extracted_bytes.saturating_add(delta);
            on_progress(extracted_bytes, total_bytes);
        }
    });

    if let Ok(mut guard) = first_error.lock()
        && let Some(err) = guard.take()
    {
        return Err(err);
    }
    Ok(())
}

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

pub fn v5_config(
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
    for partition in scatter_text.split("- partition_index:").skip(1) {
        let field = |name: &str| {
            partition.lines().find_map(|line| {
                let (key, value) = line.trim().split_once(':')?;
                (key == name).then(|| value.trim().trim_matches(['"', '\'']))
            })
        };
        if field("is_download").is_some_and(|value| value.eq_ignore_ascii_case("false")) {
            continue;
        }
        let Some(file_name) = field("file_name") else {
            continue;
        };
        if file_name.is_empty() || file_name.eq_ignore_ascii_case("NONE") {
            continue;
        }
        if let Some(name) = field("partition_name") {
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
            Some(summarize_v6_xml_storage(&text, chinese))
        }
        _ => None,
    }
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

pub fn validate_scatter_images(scatter_path: &Path) -> Result<(), String> {
    let parent = scatter_path
        .parent()
        .ok_or("Missing scatter package directory.")?;
    let text = small_text_file(scatter_path)?;
    for partition in text.split("- partition_index:").skip(1) {
        let field = |name: &str| {
            partition.lines().find_map(|line| {
                let (key, value) = line.trim().split_once(':')?;
                (key == name).then(|| value.trim().trim_matches(['"', '\'']))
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
        let metadata = fs::symlink_metadata(&image)
            .map_err(|_| format!("Missing scatter partition image: {value}"))?;
        if !metadata.is_file() || metadata.len() == 0 {
            return Err(format!(
                "Scatter partition image must be a non-empty file: {value}"
            ));
        }
    }
    Ok(())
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
    use super::extract_zip_safely_with_progress;
    use std::fs::{self, File};
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    #[test]
    fn extracts_multi_entry_zip_in_parallel_with_monotonic_progress() {
        let base = std::env::temp_dir().join(format!("spm-zip-par-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let archive_path = base.join("firmware.zip");
        let dest = base.join("out");

        let boot_bytes = vec![0xAB_u8; 256 * 1024];
        let system_bytes = vec![0xCD_u8; 512 * 1024];
        let meta_bytes = b"product=demo\n".to_vec();
        {
            let f = File::create(&archive_path).unwrap();
            let mut writer = zip::ZipWriter::new(f);
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            writer.add_directory("images/", opts).unwrap();
            writer.start_file("images/boot.img", opts).unwrap();
            writer.write_all(&boot_bytes).unwrap();
            writer.start_file("images/system.img", opts).unwrap();
            writer.write_all(&system_bytes).unwrap();
            writer.start_file("meta.txt", opts).unwrap();
            writer.write_all(&meta_bytes).unwrap();
            writer.finish().unwrap();
        }

        let mut last_done = 0_u64;
        let mut final_total = 0_u64;
        extract_zip_safely_with_progress(&archive_path, &dest, |done, total| {
            assert!(done >= last_done);
            last_done = done;
            final_total = total;
        })
        .unwrap();

        let expected_total = (boot_bytes.len() + system_bytes.len() + meta_bytes.len()) as u64;
        assert_eq!(last_done, expected_total);
        assert_eq!(final_total, expected_total);
        assert_eq!(fs::read(dest.join("images/boot.img")).unwrap(), boot_bytes);
        assert_eq!(
            fs::read(dest.join("images/system.img")).unwrap(),
            system_bytes
        );
        assert_eq!(fs::read(dest.join("meta.txt")).unwrap(), meta_bytes);
        let _ = fs::remove_dir_all(&base);
    }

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
}
