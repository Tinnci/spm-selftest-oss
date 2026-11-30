use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::Command;
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};

use crate::self_test;

use super::resolve::normalize_path;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum FlashToolKind {
    Adb,
    Fastboot,
    MtkV5,
    MtkV6,
    Unisoc,
}

impl FlashToolKind {
    pub const ALL: [Self; 5] = [
        Self::Adb,
        Self::Fastboot,
        Self::MtkV5,
        Self::MtkV6,
        Self::Unisoc,
    ];

    pub fn env_var(self) -> &'static str {
        match self {
            Self::Adb => "SPM_ADB_PATH",
            Self::Fastboot => "SPM_FASTBOOT_PATH",
            Self::MtkV5 => "SPM_MTK_V5_PATH",
            Self::MtkV6 => "SPM_MTK_V6_PATH",
            Self::Unisoc => "SPM_UNISOC_PATH",
        }
    }

    fn exe_names(self) -> &'static [&'static str] {
        match self {
            Self::Adb => {
                if cfg!(windows) {
                    &["adb.exe"]
                } else {
                    &["adb"]
                }
            }
            Self::Fastboot => {
                if cfg!(windows) {
                    &["fastboot.exe"]
                } else {
                    &["fastboot"]
                }
            }
            Self::MtkV5 => &["flash_tool.exe"],
            Self::MtkV6 => &["SPFlashToolV6.exe"],
            Self::Unisoc => &["CmdDloader.exe"],
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ToolSource {
    Env,
    Custom,
    Bundled,
    Shortcut,
    Auto,
    Missing,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlashToolConfig {
    pub adb: Option<PathBuf>,
    pub fastboot: Option<PathBuf>,
    pub mtk_v5: Option<PathBuf>,
    pub mtk_v6: Option<PathBuf>,
    pub unisoc: Option<PathBuf>,
}

impl FlashToolConfig {
    pub fn get(&self, kind: FlashToolKind) -> Option<&PathBuf> {
        match kind {
            FlashToolKind::Adb => self.adb.as_ref(),
            FlashToolKind::Fastboot => self.fastboot.as_ref(),
            FlashToolKind::MtkV5 => self.mtk_v5.as_ref(),
            FlashToolKind::MtkV6 => self.mtk_v6.as_ref(),
            FlashToolKind::Unisoc => self.unisoc.as_ref(),
        }
    }

    pub fn set(&mut self, kind: FlashToolKind, value: Option<PathBuf>) {
        match kind {
            FlashToolKind::Adb => self.adb = value,
            FlashToolKind::Fastboot => self.fastboot = value,
            FlashToolKind::MtkV5 => self.mtk_v5 = value,
            FlashToolKind::MtkV6 => self.mtk_v6 = value,
            FlashToolKind::Unisoc => self.unisoc = value,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlashToolStatus {
    pub kind: FlashToolKind,
    pub path: Option<PathBuf>,
    pub source: ToolSource,
    pub valid: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlashToolsOverview {
    pub tools: Vec<FlashToolStatus>,
    pub config_path: Option<PathBuf>,
    pub everything_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolScanCandidate {
    pub kind: FlashToolKind,
    pub path: PathBuf,
    pub via: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolScanResult {
    pub method: String,
    pub found: Vec<ToolScanCandidate>,
    pub saved: Vec<FlashToolKind>,
    pub overview: FlashToolsOverview,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolConfigureResult {
    pub matched: Vec<FlashToolKind>,
    pub resolved_from: PathBuf,
    pub overview: FlashToolsOverview,
}

pub fn config_file_path() -> Result<PathBuf, String> {
    let dir = self_test::data_dir().map_err(|error| {
        error
            .message
            .unwrap_or_else(|| format!("Storage error: {}", error.code))
    })?;
    Ok(dir.join("flash-tools.json"))
}

pub fn load_config_from(path: &Path) -> FlashToolConfig {
    let Ok(bytes) = fs::read(path) else {
        return FlashToolConfig::default();
    };
    if bytes.is_empty() {
        return FlashToolConfig::default();
    }
    serde_json::from_slice(&bytes).unwrap_or_default()
}

pub fn save_config_to(path: &Path, cfg: &FlashToolConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_vec_pretty(cfg).map_err(|error| error.to_string())?;
    fs::write(&tmp, json).map_err(|error| error.to_string())?;
    fs::rename(&tmp, path).map_err(|error| error.to_string())
}

pub fn load_config() -> FlashToolConfig {
    config_file_path()
        .map(|path| load_config_from(&path))
        .unwrap_or_default()
}

pub fn save_config(cfg: &FlashToolConfig) -> Result<(), String> {
    let path = config_file_path()?;
    save_config_to(&path, cfg)
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_c_str(bytes: &[u8], offset: usize) -> Option<String> {
    let tail = bytes.get(offset..)?;
    let end = tail.iter().position(|byte| *byte == 0)?;
    let text = String::from_utf8_lossy(&tail[..end]).into_owned();
    (!text.is_empty()).then_some(text)
}

fn read_utf16_c_str(bytes: &[u8], offset: usize) -> Option<String> {
    let tail = bytes.get(offset..)?;
    let mut units = Vec::new();
    for &chunk in tail.as_chunks::<2>().0 {
        let code = u16::from_le_bytes(chunk);
        if code == 0 {
            return (!units.is_empty()).then(|| String::from_utf16_lossy(&units));
        }
        units.push(code);
    }
    None
}

fn join_lnk_parts(base: String, suffix: Option<String>) -> PathBuf {
    match suffix {
        Some(rest) if !rest.is_empty() => PathBuf::from(base).join(rest),
        _ => PathBuf::from(base),
    }
}

pub fn parse_lnk_bytes(bytes: &[u8]) -> Option<PathBuf> {
    if bytes.len() < 76 || read_u32_le(bytes, 0)? != 0x0000_004C {
        return None;
    }
    let link_flags = read_u32_le(bytes, 20)?;
    let mut offset = 76_usize;
    if link_flags & 0x01 != 0 {
        let id_list_size = usize::from(read_u16_le(bytes, offset)?);
        offset = offset.checked_add(2)?.checked_add(id_list_size)?;
    }
    if link_flags & 0x02 == 0 || offset + 28 > bytes.len() {
        return None;
    }
    let info_size = usize::try_from(read_u32_le(bytes, offset)?).ok()?;
    let header_size = usize::try_from(read_u32_le(bytes, offset + 4)?).ok()?;
    let info_flags = read_u32_le(bytes, offset + 8)?;
    let info_end = offset.checked_add(info_size)?.min(bytes.len());
    let info = bytes.get(offset..info_end)?;
    if info_flags & 0x01 == 0 {
        return None;
    }
    if header_size >= 0x24
        && info.len() >= 36
        && let Some(local_off) = read_u32_le(info, 28).and_then(|v| usize::try_from(v).ok())
        && local_off > 0
        && let Some(base) = read_utf16_c_str(info, local_off)
    {
        let suffix = read_u32_le(info, 32)
            .and_then(|v| usize::try_from(v).ok())
            .filter(|v| *v > 0)
            .and_then(|off| read_utf16_c_str(info, off));
        return Some(join_lnk_parts(base, suffix));
    }
    let local_off = usize::try_from(read_u32_le(info, 16)?).ok()?;
    if local_off == 0 {
        return None;
    }
    let base = read_c_str(info, local_off)?;
    let suffix = read_u32_le(info, 24)
        .and_then(|v| usize::try_from(v).ok())
        .filter(|v| *v > 0)
        .and_then(|off| read_c_str(info, off));
    Some(join_lnk_parts(base, suffix))
}

#[cfg(windows)]
fn resolve_lnk_powershell(path: &Path) -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;

    let mut command = Command::new("powershell");
    command
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "(New-Object -ComObject WScript.Shell).CreateShortcut($env:SPM_LNK_PATH).TargetPath",
        ])
        .env("SPM_LNK_PATH", path);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if text.is_empty() {
        return None;
    }
    let candidate = PathBuf::from(text);
    candidate.exists().then_some(candidate)
}

#[cfg(not(windows))]
fn resolve_lnk_powershell(_path: &Path) -> Option<PathBuf> {
    None
}

pub fn resolve_lnk_target(path: &Path) -> Option<PathBuf> {
    let mut bytes = Vec::new();
    let file = fs::File::open(path).ok()?;
    file.take(512 * 1024).read_to_end(&mut bytes).ok()?;
    if let Some(target) = parse_lnk_bytes(&bytes)
        && target.exists()
    {
        return Some(target);
    }
    resolve_lnk_powershell(path)
}

fn push_unique_tool(out: &mut Vec<(FlashToolKind, PathBuf)>, kind: FlashToolKind, path: PathBuf) {
    if path.is_file() && !out.iter().any(|(existing, _)| *existing == kind) {
        out.push((kind, path));
    }
}

fn mtime_of(path: &Path) -> SystemTime {
    fs::metadata(path)
        .and_then(|meta| meta.modified())
        .unwrap_or(SystemTime::UNIX_EPOCH)
}

fn match_cli_filename(name_lower: &str) -> Option<FlashToolKind> {
    match name_lower {
        "adb.exe" | "adb" => Some(FlashToolKind::Adb),
        "fastboot.exe" | "fastboot" => Some(FlashToolKind::Fastboot),
        "flash_tool.exe" => Some(FlashToolKind::MtkV5),
        "spflashtoolv6.exe" => Some(FlashToolKind::MtkV6),
        "cmddloader.exe" => Some(FlashToolKind::Unisoc),
        _ => None,
    }
}

fn detect_tools_in_directory(dir: &Path) -> Vec<(FlashToolKind, PathBuf)> {
    let mut best: HashMap<FlashToolKind, (SystemTime, PathBuf)> = HashMap::new();
    let mut queue = VecDeque::from([(dir.to_path_buf(), 0_usize)]);
    let mut visited = 0_usize;

    while let Some((current, depth)) = queue.pop_front() {
        if visited >= 400 {
            break;
        }
        let Ok(entries) = fs::read_dir(&current) else {
            continue;
        };
        let mut items: Vec<_> = entries.flatten().collect();
        items.sort_by_key(|entry| entry.file_name());
        for entry in items {
            visited += 1;
            if visited > 400 {
                break;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() {
                if depth < 3 {
                    queue.push_back((path, depth + 1));
                }
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if let Some(tool_kind) = match_cli_filename(&lower) {
                let modified = mtime_of(&path);
                let replace = best
                    .get(&tool_kind)
                    .is_none_or(|(prev, _)| modified > *prev);
                if replace {
                    best.insert(tool_kind, (modified, path));
                }
            }
        }
    }

    FlashToolKind::ALL
        .into_iter()
        .filter_map(|kind| best.remove(&kind).map(|(_, path)| (kind, path)))
        .collect()
}

pub fn detect_tools_from_path(
    input: &Path,
) -> Result<(PathBuf, Vec<(FlashToolKind, PathBuf)>), String> {
    let resolved = if input
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
    {
        resolve_lnk_target(input)
            .ok_or_else(|| format!("Could not resolve shortcut target for {}", input.display()))?
    } else {
        input.to_path_buf()
    };

    if resolved.is_dir() {
        let found = detect_tools_in_directory(&resolved);
        if found.is_empty() {
            return Err(format!(
                "No flashing tools (adb, fastboot, flash_tool.exe, SPFlashToolV6.exe, CmdDloader.exe) found in {}.",
                resolved.display()
            ));
        }
        return Ok((resolved, found));
    }

    if !resolved.is_file() {
        return Err(format!("Path does not exist: {}", resolved.display()));
    }

    let name_lower = resolved
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let parent = resolved.parent();
    let mut found = Vec::new();

    match name_lower.as_str() {
        "adb.exe" | "adb" => {
            push_unique_tool(&mut found, FlashToolKind::Adb, resolved.clone());
            if let Some(dir) = parent {
                let sibling = dir.join(if cfg!(windows) {
                    "fastboot.exe"
                } else {
                    "fastboot"
                });
                push_unique_tool(&mut found, FlashToolKind::Fastboot, sibling);
            }
        }
        "fastboot.exe" | "fastboot" => {
            push_unique_tool(&mut found, FlashToolKind::Fastboot, resolved.clone());
            if let Some(dir) = parent {
                let sibling = dir.join(if cfg!(windows) { "adb.exe" } else { "adb" });
                push_unique_tool(&mut found, FlashToolKind::Adb, sibling);
            }
        }
        "flash_tool.exe" => {
            push_unique_tool(&mut found, FlashToolKind::MtkV5, resolved.clone());
            if let Some(dir) = parent
                && dir
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case("SP_Flash_Tool_V5"))
                && let Some(root) = dir.parent()
            {
                push_unique_tool(
                    &mut found,
                    FlashToolKind::MtkV6,
                    root.join("SP_Flash_Tool_V6/SPFlashToolV6.exe"),
                );
            }
        }
        "spflashtoolv6.exe" => {
            push_unique_tool(&mut found, FlashToolKind::MtkV6, resolved.clone());
            if let Some(dir) = parent
                && dir
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case("SP_Flash_Tool_V6"))
                && let Some(root) = dir.parent()
            {
                push_unique_tool(
                    &mut found,
                    FlashToolKind::MtkV5,
                    root.join("SP_Flash_Tool_V5/flash_tool.exe"),
                );
            }
        }
        "flashtoolselector.exe" => {
            if let Some(dir) = parent {
                push_unique_tool(
                    &mut found,
                    FlashToolKind::MtkV5,
                    dir.join("SP_Flash_Tool_V5/flash_tool.exe"),
                );
                push_unique_tool(
                    &mut found,
                    FlashToolKind::MtkV6,
                    dir.join("SP_Flash_Tool_V6/SPFlashToolV6.exe"),
                );
            }
        }
        "cmddloader.exe" => {
            push_unique_tool(&mut found, FlashToolKind::Unisoc, resolved.clone());
        }
        "researchdownload.exe" => {
            if let Some(dir) = parent {
                push_unique_tool(
                    &mut found,
                    FlashToolKind::Unisoc,
                    dir.join("CmdDloader.exe"),
                );
            }
        }
        _ => {}
    }

    if found.is_empty() {
        return Err(
            "Unsupported tool file. Drop adb, fastboot, flash_tool.exe, SPFlashToolV6.exe, FlashToolSelector.exe, CmdDloader.exe, ResearchDownload.exe, a .lnk shortcut, or a tool folder."
                .into(),
        );
    }

    Ok((resolved, found))
}

pub fn validate_tool_warning(kind: FlashToolKind, path: &Path) -> Option<String> {
    if kind == FlashToolKind::Unisoc {
        let Some(parent) = path.parent() else {
            return Some(
                "Companion Setting/ or App/ folder is missing next to CmdDloader.exe.".into(),
            );
        };
        if !parent.join("Setting").is_dir() || !parent.join("App").is_dir() {
            return Some(
                "Companion Setting/ or App/ folder is missing next to CmdDloader.exe.".into(),
            );
        }
    }
    None
}

fn bundled_candidates(kind: FlashToolKind) -> Vec<PathBuf> {
    let Ok(exe) = std::env::current_exe() else {
        return Vec::new();
    };
    let Some(base) = exe.parent() else {
        return Vec::new();
    };
    let tools_dir = base.join("tools");
    let mut out = Vec::new();
    match kind {
        FlashToolKind::Adb => {
            let name = if cfg!(windows) { "adb.exe" } else { "adb" };
            out.push(tools_dir.join("fastboot").join(name));
        }
        FlashToolKind::Fastboot => {
            let name = if cfg!(windows) {
                "fastboot.exe"
            } else {
                "fastboot"
            };
            out.push(tools_dir.join("fastboot").join(name));
        }
        FlashToolKind::MtkV5 => {
            out.push(tools_dir.join("mtk/SP_Flash_Tool_V5/flash_tool.exe"));
            if let Some(found) = mtk_selector_in_dir(&tools_dir, "SP_Flash_Tool_V5/flash_tool.exe")
            {
                out.push(found);
            }
        }
        FlashToolKind::MtkV6 => {
            out.push(tools_dir.join("mtk/SP_Flash_Tool_V6/SPFlashToolV6.exe"));
            if let Some(found) =
                mtk_selector_in_dir(&tools_dir, "SP_Flash_Tool_V6/SPFlashToolV6.exe")
            {
                out.push(found);
            }
        }
        FlashToolKind::Unisoc => {
            out.push(tools_dir.join("unisoc/Bin/CmdDloader.exe"));
            out.push(tools_dir.join("UNISOC download tools/Bin/CmdDloader.exe"));
        }
    }
    out
}

fn mtk_selector_in_dir(root: &Path, relative: &str) -> Option<PathBuf> {
    fs::read_dir(root)
        .ok()?
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("SP_Flash_Tool_Selector_")
        })
        .map(|entry| entry.path().join(relative))
        .filter(|path| path.is_file())
        .max()
}

fn known_vendor_roots(desktop_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(desktop) = desktop_dir {
        roots.push(desktop.to_path_buf());
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home_path = PathBuf::from(home);
        if desktop_dir.is_none() {
            roots.push(home_path.join("Desktop"));
        }
        roots.push(home_path.join("Downloads"));
        roots.push(home_path.join("Documents"));
    }
    if cfg!(windows) {
        roots.push(PathBuf::from(r"C:\Tools"));
        roots.push(PathBuf::from(r"D:\Tools"));
    }
    roots
}

fn auto_detect_builtin(kind: FlashToolKind, desktop_dir: Option<&Path>) -> Option<PathBuf> {
    match kind {
        FlashToolKind::Adb | FlashToolKind::Fastboot => {
            let exe = kind.exe_names()[0];
            let sdk = ["ANDROID_SDK_ROOT", "ANDROID_HOME"]
                .into_iter()
                .filter_map(std::env::var_os)
                .map(|root| PathBuf::from(root).join("platform-tools"));
            let local_sdk = std::env::var_os("LOCALAPPDATA")
                .map(|root| PathBuf::from(root).join("Android/Sdk/platform-tools"));
            let local_plain = (kind == FlashToolKind::Adb)
                .then(|| {
                    std::env::var_os("LOCALAPPDATA")
                        .map(|root| PathBuf::from(root).join("Android/platform-tools"))
                })
                .flatten();
            let paths = std::env::var_os("PATH").unwrap_or_default();
            std::env::split_paths(&paths)
                .chain(sdk)
                .chain(local_sdk)
                .chain(local_plain)
                .filter(|dir| dir.is_absolute())
                .map(|dir| dir.join(exe))
                .find(|path| path.is_file())
        }
        FlashToolKind::MtkV5 => {
            if !cfg!(windows) {
                return None;
            }
            known_vendor_roots(desktop_dir)
                .into_iter()
                .find_map(|root| mtk_selector_in_dir(&root, "SP_Flash_Tool_V5/flash_tool.exe"))
        }
        FlashToolKind::MtkV6 => {
            if !cfg!(windows) {
                return None;
            }
            known_vendor_roots(desktop_dir)
                .into_iter()
                .find_map(|root| mtk_selector_in_dir(&root, "SP_Flash_Tool_V6/SPFlashToolV6.exe"))
        }
        FlashToolKind::Unisoc => {
            if !cfg!(windows) {
                return None;
            }
            known_vendor_roots(desktop_dir)
                .into_iter()
                .map(|root| root.join("UNISOC download tools/Bin/CmdDloader.exe"))
                .find(|path| path.is_file())
        }
    }
}

fn shortcut_dirs(desktop_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(desktop) = desktop_dir {
        dirs.push(desktop.to_path_buf());
    } else if let Some(home) = std::env::var_os("USERPROFILE") {
        dirs.push(PathBuf::from(home).join("Desktop"));
    }
    if let Some(public) = std::env::var_os("PUBLIC") {
        dirs.push(PathBuf::from(public).join("Desktop"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("Microsoft/Windows/Start Menu/Programs"));
    }
    if let Some(program_data) = std::env::var_os("PROGRAMDATA") {
        dirs.push(PathBuf::from(program_data).join("Microsoft/Windows/Start Menu/Programs"));
    }
    dirs
}

fn is_relevant_shortcut_name(name_lower: &str) -> bool {
    const KEYWORDS: &[&str] = &[
        "flash",
        "mtk",
        "unisoc",
        "spd",
        "spreadtrum",
        "research",
        "dloader",
        "download",
        "adb",
        "fastboot",
    ];
    KEYWORDS.iter().any(|keyword| name_lower.contains(keyword))
}

fn detect_via_shortcuts(kind: FlashToolKind, desktop_dir: Option<&Path>) -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    for root in shortcut_dirs(desktop_dir) {
        let mut queue = VecDeque::from([(root, 0_usize)]);
        let mut checked = 0_usize;
        while let Some((dir, depth)) = queue.pop_front() {
            if checked >= 200 {
                break;
            }
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                checked += 1;
                if checked > 200 {
                    break;
                }
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                let path = entry.path();
                if ft.is_dir() {
                    if depth < 2 {
                        queue.push_back((path, depth + 1));
                    }
                    continue;
                }
                if !ft.is_file() {
                    continue;
                }
                let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if !lower.ends_with(".lnk") || !is_relevant_shortcut_name(&lower) {
                    continue;
                }
                if let Ok((_, matched)) = detect_tools_from_path(&path)
                    && let Some((_, resolved)) = matched.into_iter().find(|(k, _)| *k == kind)
                {
                    return Some(resolved);
                }
            }
        }
    }
    None
}

pub fn resolve_tool_with_config(
    kind: FlashToolKind,
    desktop_dir: Option<&Path>,
    config: &FlashToolConfig,
) -> FlashToolStatus {
    if let Some(env_val) = std::env::var_os(kind.env_var()) {
        let env_path = PathBuf::from(env_val);
        if env_path.is_file() {
            return FlashToolStatus {
                kind,
                warning: validate_tool_warning(kind, &env_path),
                path: Some(env_path),
                source: ToolSource::Env,
                valid: true,
            };
        }
    }

    if let Some(custom) = config.get(kind)
        && custom.is_file()
    {
        return FlashToolStatus {
            kind,
            warning: validate_tool_warning(kind, custom),
            path: Some(custom.clone()),
            source: ToolSource::Custom,
            valid: true,
        };
    }

    if let Some(bundled) = bundled_candidates(kind).into_iter().find(|p| p.is_file()) {
        return FlashToolStatus {
            kind,
            warning: validate_tool_warning(kind, &bundled),
            path: Some(bundled),
            source: ToolSource::Bundled,
            valid: true,
        };
    }

    if let Some(auto_path) = auto_detect_builtin(kind, desktop_dir) {
        return FlashToolStatus {
            kind,
            warning: validate_tool_warning(kind, &auto_path),
            path: Some(auto_path),
            source: ToolSource::Auto,
            valid: true,
        };
    }

    if let Some(shortcut_path) = detect_via_shortcuts(kind, desktop_dir) {
        return FlashToolStatus {
            kind,
            warning: validate_tool_warning(kind, &shortcut_path),
            path: Some(shortcut_path),
            source: ToolSource::Shortcut,
            valid: true,
        };
    }

    FlashToolStatus {
        kind,
        path: None,
        source: ToolSource::Missing,
        valid: false,
        warning: None,
    }
}

pub fn resolve_tool(kind: FlashToolKind, desktop_dir: Option<&Path>) -> FlashToolStatus {
    let config = load_config();
    resolve_tool_with_config(kind, desktop_dir, &config)
}

pub fn resolve_vendor_gui(vendor: &str, desktop_dir: Option<&Path>) -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    match vendor {
        "mtk" => {
            for kind in [FlashToolKind::MtkV5, FlashToolKind::MtkV6] {
                if let Some(exe) = resolve_tool(kind, desktop_dir).path
                    && let Some(selector) = exe
                        .parent()
                        .and_then(Path::parent)
                        .map(|root| root.join("FlashToolSelector.exe"))
                    && selector.is_file()
                {
                    return Some(selector);
                }
            }
            known_vendor_roots(desktop_dir)
                .into_iter()
                .find_map(|root| mtk_selector_in_dir(&root, "FlashToolSelector.exe"))
        }
        "unisoc" => {
            if let Some(exe) = resolve_tool(FlashToolKind::Unisoc, desktop_dir).path
                && let Some(gui) = exe.parent().map(|dir| dir.join("ResearchDownload.exe"))
                && gui.is_file()
            {
                return Some(gui);
            }
            known_vendor_roots(desktop_dir)
                .into_iter()
                .map(|root| root.join("UNISOC download tools/Bin/ResearchDownload.exe"))
                .find(|path| path.is_file())
        }
        _ => None,
    }
}

pub fn find_everything_cli() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let path_var = std::env::var_os("PATH").unwrap_or_default();
    if let Some(found) = std::env::split_paths(&path_var)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("es.exe"))
        .find(|path| path.is_file())
    {
        return Some(found);
    }
    let mut candidates = vec![
        PathBuf::from(r"C:\Program Files\Everything\es.exe"),
        PathBuf::from(r"C:\Program Files (x86)\Everything\es.exe"),
    ];
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("Everything/es.exe"));
    }
    candidates.into_iter().find(|path| path.is_file())
}

pub fn tools_overview(desktop_dir: Option<&Path>) -> FlashToolsOverview {
    let config = load_config();
    let tools = FlashToolKind::ALL
        .into_iter()
        .map(|kind| resolve_tool_with_config(kind, desktop_dir, &config))
        .collect();
    FlashToolsOverview {
        tools,
        config_path: config_file_path().ok(),
        everything_available: find_everything_cli().is_some(),
    }
}

#[cfg(windows)]
fn scan_with_everything(es: &Path, kinds: &[FlashToolKind]) -> Vec<ToolScanCandidate> {
    use std::os::windows::process::CommandExt;

    let mut results = Vec::new();
    for &kind in kinds {
        let mut best: Option<(SystemTime, PathBuf)> = None;
        for exe in kind.exe_names() {
            let mut command = Command::new(es);
            command
                .creation_flags(CREATE_NO_WINDOW)
                .args(["-n", "10", &format!("exact:{exe}")]);
            let Ok(output) = command.output() else {
                continue;
            };
            if !output.status.success() {
                continue;
            }
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                let candidate = PathBuf::from(line.trim());
                if !candidate.is_file() {
                    continue;
                }
                let modified = mtime_of(&candidate);
                let replace = best.as_ref().is_none_or(|(prev, _)| modified > *prev);
                if replace {
                    best = Some((modified, candidate));
                }
            }
        }
        if let Some((_, path)) = best {
            results.push(ToolScanCandidate {
                kind,
                path,
                via: "everything".into(),
            });
        }
    }
    results
}

#[cfg(not(windows))]
fn scan_with_everything(_es: &Path, _kinds: &[FlashToolKind]) -> Vec<ToolScanCandidate> {
    Vec::new()
}

#[cfg(windows)]
fn fixed_scan_roots() -> Vec<PathBuf> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    use windows_sys::Win32::System::WindowsProgramming::DRIVE_FIXED;

    let mut roots = Vec::new();
    for letter in b'C'..=b'Z' {
        let drive = format!("{}:\\", char::from(letter));
        let wide: Vec<u16> = Path::new(&drive)
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect();
        if unsafe { GetDriveTypeW(wide.as_ptr()) } == DRIVE_FIXED {
            roots.push(PathBuf::from(drive));
        }
    }
    roots
}

#[cfg(not(windows))]
fn fixed_scan_roots() -> Vec<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .into_iter()
        .collect()
}

fn should_skip_scan_dir(name_lower: &str) -> bool {
    const SKIP: &[&str] = &[
        "windows",
        "program files",
        "program files (x86)",
        "programdata",
        "$recycle.bin",
        "system volume information",
        "recovery",
        "perflogs",
        "node_modules",
        ".git",
        ".cargo",
        "target",
        "appdata",
        "intel",
        "amd",
        "nvidia",
        "msocache",
        "winsxs",
        "boot",
        "efi",
    ];
    SKIP.contains(&name_lower)
}

fn scan_fixed_drives_bounded(kinds: &[FlashToolKind]) -> Vec<ToolScanCandidate> {
    if kinds.is_empty() {
        return Vec::new();
    }
    let max_depth = if cfg!(windows) { 4_usize } else { 3_usize };
    let started = Instant::now();
    let deadline = Duration::from_secs(4);
    let mut visited_dirs = 0_usize;
    let mut best: HashMap<FlashToolKind, (SystemTime, PathBuf)> = HashMap::new();
    let mut queue: VecDeque<(PathBuf, usize)> = fixed_scan_roots()
        .into_iter()
        .map(|root| (root, 0))
        .collect();

    while let Some((dir, depth)) = queue.pop_front() {
        if visited_dirs >= 15_000 || started.elapsed() >= deadline {
            break;
        }
        visited_dirs += 1;
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if ft.is_dir() {
                if depth < max_depth && !should_skip_scan_dir(&lower) {
                    queue.push_back((path, depth + 1));
                }
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            if let Some(kind) = match_cli_filename(&lower)
                && kinds.contains(&kind)
            {
                let modified = mtime_of(&path);
                let replace = best.get(&kind).is_none_or(|(prev, _)| modified > *prev);
                if replace {
                    best.insert(kind, (modified, path));
                }
            }
        }
    }

    kinds
        .iter()
        .filter_map(|kind| {
            best.remove(kind).map(|(_, path)| ToolScanCandidate {
                kind: *kind,
                path,
                via: "drive_scan".into(),
            })
        })
        .collect()
}

pub fn scan_for_tools(
    desktop_dir: Option<&Path>,
    save_missing: bool,
) -> Result<ToolScanResult, String> {
    let mut config = load_config();
    let initial: Vec<_> = FlashToolKind::ALL
        .into_iter()
        .map(|kind| resolve_tool_with_config(kind, desktop_dir, &config))
        .collect();
    let missing: Vec<_> = initial
        .iter()
        .filter(|status| !status.valid)
        .map(|status| status.kind)
        .collect();
    let targets: Vec<_> = if missing.is_empty() {
        FlashToolKind::ALL.to_vec()
    } else {
        missing.clone()
    };

    let mut found = Vec::new();
    let mut used_everything = false;
    let mut used_drive_scan = false;

    if let Some(es) = find_everything_cli() {
        used_everything = true;
        found = scan_with_everything(&es, &targets);
    }

    let remaining: Vec<_> = targets
        .iter()
        .copied()
        .filter(|kind| !found.iter().any(|item| item.kind == *kind))
        .collect();
    if !remaining.is_empty() {
        used_drive_scan = true;
        found.extend(scan_fixed_drives_bounded(&remaining));
    }

    let mut saved = Vec::new();
    if save_missing && !found.is_empty() {
        for candidate in &found {
            let currently_valid = initial
                .iter()
                .find(|status| status.kind == candidate.kind)
                .is_some_and(|status| status.valid);
            if !currently_valid {
                config.set(candidate.kind, Some(candidate.path.clone()));
                saved.push(candidate.kind);
            }
        }
        if !saved.is_empty() {
            save_config(&config)?;
        }
    }

    let method = match (used_everything, used_drive_scan) {
        (true, true) => "everything+drive_scan",
        (true, false) => "everything",
        _ => "drive_scan",
    }
    .to_owned();

    Ok(ToolScanResult {
        method,
        found,
        saved,
        overview: tools_overview(desktop_dir),
    })
}

pub fn configure_from_path(
    raw_path: &str,
    expected_kind: Option<FlashToolKind>,
    desktop_dir: Option<&Path>,
) -> Result<ToolConfigureResult, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Select or drop a flashing tool executable, shortcut, or folder.".into());
    }
    let normalized = normalize_path(trimmed).unwrap_or_else(|_| PathBuf::from(trimmed));
    let (resolved_from, detected) = detect_tools_from_path(&normalized)?;

    if let Some(expected) = expected_kind
        && !detected.iter().any(|(kind, _)| *kind == expected)
    {
        return Err(format!(
            "Selected path does not contain the requested {:?} binary.",
            expected
        ));
    }

    let mut config = load_config();
    let mut matched = Vec::new();
    for (kind, tool_path) in detected {
        config.set(kind, Some(tool_path));
        matched.push(kind);
    }
    save_config(&config)?;

    Ok(ToolConfigureResult {
        matched,
        resolved_from,
        overview: tools_overview(desktop_dir),
    })
}

pub fn reset_tools(
    kind: Option<FlashToolKind>,
    desktop_dir: Option<&Path>,
) -> Result<FlashToolsOverview, String> {
    let mut config = load_config();
    match kind {
        Some(target) => config.set(target, None),
        None => config = FlashToolConfig::default(),
    }
    save_config(&config)?;
    Ok(tools_overview(desktop_dir))
}
