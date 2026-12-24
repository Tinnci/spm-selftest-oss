use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlashEngine {
    Unisoc,
    MtkV5,
    MtkV6,
    Fastboot,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MtkFlashMode {
    #[default]
    FirmwareUpgrade,
    DownloadOnly,
}

impl MtkFlashMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FirmwareUpgrade => "firmware_upgrade",
            Self::DownloadOnly => "download_only",
        }
    }

    pub fn display_label(self) -> &'static str {
        match self {
            Self::FirmwareUpgrade => "Firmware Upgrade",
            Self::DownloadOnly => "Download Only",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FastbootImage {
    pub partition: String,
    pub file_name: String,
    pub relative_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FirmwarePartitionInfo {
    pub name: String,
    pub file_name: String,
    pub size_bytes: Option<u64>,
    pub default_enabled: bool,
    pub selectable: bool,
    pub critical: bool,
    pub region: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirmwareCandidate {
    pub name: String,
    pub relative_path: String,
    pub engine: FlashEngine,
    pub bytes: Option<u64>,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedFirmware {
    pub input_path: String,
    pub normalized_path: PathBuf,
    pub is_remote: bool,
    pub is_archive: bool,
    pub engine: Option<FlashEngine>,
    pub selected_file: Option<String>,
    pub summary: Option<String>,
    pub package_product: Option<String>,
    pub package_chip: Option<String>,
    pub candidates: Vec<FirmwareCandidate>,
    pub da_path: Option<PathBuf>,
    pub auth_path: Option<PathBuf>,
    pub partitions: Vec<FastbootImage>,
    pub engine_available: bool,
    pub engine_hint: Option<String>,
    pub needs_staging: bool,
    #[serde(default)]
    pub boot_layout: Vec<String>,
    #[serde(default)]
    pub partition_table: Vec<FirmwarePartitionInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComPortInfo {
    pub port: u16,
    pub name: String,
    pub description: String,
    pub vendor_hint: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlashStage {
    Resolving,
    Staging,
    Extracting,
    Rebooting,
    WaitingPort,
    Flashing,
    Verifying,
    WaitingAdb,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlashUserAction {
    EnterDownloadMode,
    ApproveUsbDebugging,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashProgressEvent {
    pub stage: FlashStage,
    pub message: String,
    pub percent: Option<u8>,
    pub log_line: Option<String>,
    pub target_id: Option<String>,
    pub target_index: Option<usize>,
    pub target_total: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes_per_sec: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eta_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub substage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_required: Option<FlashUserAction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_partition: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partition_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partition_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partition_total: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchTargetSpec {
    pub id: String,
    pub label: String,
    pub adb_serial: Option<String>,
    pub fastboot_serial: Option<String>,
    pub port: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectFlashBatchOptions {
    pub path: String,
    pub candidate: Option<String>,
    pub targets: Vec<BatchTargetSpec>,
    pub expected_product: Option<String>,
    pub partition: Option<String>,
    pub da_path: Option<String>,
    pub auth_path: Option<String>,
    pub reset: bool,
    pub wait_adb: bool,
    pub continue_on_error: bool,
    pub port_timeout_secs: Option<u64>,
    #[serde(default)]
    pub mtk_reboot_mode: Option<String>,
    #[serde(default)]
    pub mtk_flash_mode: Option<MtkFlashMode>,
    #[serde(default)]
    pub selected_partitions: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchTargetOutcome {
    pub target_id: String,
    pub target_label: String,
    pub status: String,
    pub result: Option<DirectFlashResult>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectFlashBatchResult {
    pub engine: FlashEngine,
    pub resolved_file: String,
    pub passed: usize,
    pub failed: usize,
    pub outcomes: Vec<BatchTargetOutcome>,
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashHistoryEntry {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub id: String,
    pub timestamp: String,
    pub input_path: String,
    pub resolved_file: String,
    pub engine: FlashEngine,
    pub target_label: String,
    pub serial: Option<String>,
    pub port: Option<u16>,
    pub status: String,
    pub verified: bool,
    pub error: Option<String>,
    pub log_path: Option<PathBuf>,
    #[serde(default)]
    pub adb_reconnect: Option<AdbReconnectStatus>,
    #[serde(default)]
    pub outcome_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectFlashOptions {
    pub path: String,
    pub candidate: Option<String>,
    pub adb_serial: Option<String>,
    pub fastboot_serial: Option<String>,
    pub expected_product: Option<String>,
    pub partition: Option<String>,
    pub port: Option<u16>,
    pub da_path: Option<String>,
    pub auth_path: Option<String>,
    pub reset: bool,
    pub wait_adb: bool,
    pub port_timeout_secs: Option<u64>,
    #[serde(default)]
    pub mtk_reboot_mode: Option<String>,
    #[serde(default)]
    pub mtk_flash_mode: Option<MtkFlashMode>,
    #[serde(default)]
    pub selected_partitions: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WriteConfirmation {
    Confirmed,
    Unverified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdbReconnectStatus {
    Connected,
    Unauthorized,
    TimedOut,
    AdbMissing,
    Skipped,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectFlashResult {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempt_id: Option<String>,
    pub engine: FlashEngine,
    pub verified: bool,
    pub process_exit_code: i32,
    pub write_confirmation: WriteConfirmation,
    pub adb_reconnect: AdbReconnectStatus,
    pub log_path: Option<PathBuf>,
    pub output: String,
    pub resolved_file: String,
    pub port: Option<u16>,
    pub adb_serial: Option<String>,
    pub adb_boot_completed: Option<bool>,
    pub adb_build_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mtk_flash_mode: Option<MtkFlashMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mtk_fallback_reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetTransport {
    Adb,
    Fastboot,
    ComPort,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetCompatibility {
    Recommended,
    Compatible,
    Warning,
    Incompatible,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceMode {
    AndroidAdb,
    FastbootBootloader,
    Fastbootd,
    UnisocDownload,
    MtkVcom,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModeTransition {
    AlreadyReady,
    Automatic,
    ManualRequired,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadModePlan {
    pub current_mode: DeviceMode,
    pub required_mode: DeviceMode,
    pub transition: ModeTransition,
    pub command_hint: Option<String>,
    pub instruction: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashTarget {
    pub id: String,
    pub transport: TargetTransport,
    pub label: String,
    pub serial: Option<String>,
    pub port: Option<u16>,
    pub model: Option<String>,
    pub product: Option<String>,
    pub soc_vendor: Option<String>,
    pub soc_model: Option<String>,
    pub unlocked: Option<bool>,
    pub userspace: Option<bool>,
    pub compatibility: TargetCompatibility,
    pub score: u16,
    pub reasons: Vec<String>,
    pub mode_plan: DownloadModePlan,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetDiscovery {
    pub targets: Vec<FlashTarget>,
    pub recommended_id: Option<String>,
    pub multiple_matches: bool,
    pub default_mode_guidance: String,
}
