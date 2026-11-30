use std::ffi::OsStr;
use std::path::Path;
use std::process::{Command, Stdio};

use crate::{self_test, soc};

use super::ports::list_com_ports;
use super::resolve::{DYNAMIC_PARTITIONS, is_token, resolve_adb, resolve_fastboot};
use super::types::{
    ComPortInfo, DeviceMode, DownloadModePlan, FlashEngine, FlashTarget, ModeTransition,
    ResolvedFirmware, TargetCompatibility, TargetDiscovery, TargetTransport,
};

#[derive(Debug, Clone)]
pub enum RawTarget {
    Adb {
        serial: String,
        state: String,
        model: Option<String>,
        product: Option<String>,
        device: Option<String>,
        soc_vendor: Option<String>,
        soc_model: Option<String>,
    },
    Fastboot {
        serial: String,
        product: Option<String>,
        unlocked: Option<bool>,
        userspace: Option<bool>,
    },
    ComPort(ComPortInfo),
}

fn run_probe_capture(program: &Path, args: &[&OsStr]) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let output = cmd.output().map_err(|error| error.to_string())?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
    .trim()
    .to_owned();
    if output.status.success() {
        Ok(text)
    } else {
        Err(text)
    }
}

fn parse_fastboot_var<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
    raw.lines().find_map(|line| {
        let line = line.trim();
        let (key, value) = line
            .strip_prefix("(bootloader) ")
            .unwrap_or(line)
            .split_once(':')?;
        (key == name).then(|| value.trim())
    })
}

fn collect_raw_targets() -> Vec<RawTarget> {
    let mut raw = Vec::new();
    if let Some(adb) = resolve_adb()
        && let Ok(out) = run_probe_capture(&adb, &[OsStr::new("devices"), OsStr::new("-l")])
    {
        for dev in self_test::parse_adb_devices(&out) {
            if !is_token(&dev.serial) {
                continue;
            }
            if dev.state != "device" {
                raw.push(RawTarget::Adb {
                    serial: dev.serial,
                    state: dev.state,
                    model: (!dev.model.trim().is_empty()).then(|| dev.model.trim().to_owned()),
                    product: (!dev.product.trim().is_empty())
                        .then(|| dev.product.trim().to_owned()),
                    device: (!dev.device.trim().is_empty()).then(|| dev.device.trim().to_owned()),
                    soc_vendor: None,
                    soc_model: None,
                });
                continue;
            }
            let mut model = (!dev.model.trim().is_empty()).then(|| dev.model.trim().to_owned());
            let mut product =
                (!dev.product.trim().is_empty()).then(|| dev.product.trim().to_owned());
            let mut device = (!dev.device.trim().is_empty()).then(|| dev.device.trim().to_owned());
            let mut soc_vendor = None;
            let mut soc_model = None;
            if let Ok(props_raw) = run_probe_capture(
                &adb,
                &[
                    OsStr::new("-s"),
                    OsStr::new(&dev.serial),
                    OsStr::new("shell"),
                    OsStr::new("getprop"),
                ],
            ) {
                let props = self_test::parse_getprop_map(&props_raw);
                let (vendor, chip) = soc::from_props(&props);
                if !vendor.is_empty() && vendor != soc::UNKNOWN {
                    soc_vendor = Some(vendor);
                }
                if !chip.is_empty() {
                    soc_model = Some(chip);
                }
                if model.is_none() {
                    model = props
                        .get("ro.product.model")
                        .map(|v| v.trim().to_owned())
                        .filter(|v| !v.is_empty());
                }
                if product.is_none() {
                    product = props
                        .get("ro.product.name")
                        .map(|v| v.trim().to_owned())
                        .filter(|v| !v.is_empty());
                }
                if device.is_none() {
                    device = props
                        .get("ro.product.device")
                        .map(|v| v.trim().to_owned())
                        .filter(|v| !v.is_empty());
                }
            }
            raw.push(RawTarget::Adb {
                serial: dev.serial,
                state: dev.state,
                model,
                product,
                device,
                soc_vendor,
                soc_model,
            });
        }
    }

    if let Ok(fastboot) = resolve_fastboot()
        && let Ok(out) = run_probe_capture(&fastboot, &[OsStr::new("devices")])
    {
        for line in out.lines() {
            let mut fields = line.split_whitespace();
            let Some(serial) = fields.next() else {
                continue;
            };
            if fields.next() != Some("fastboot") || !is_token(serial) {
                continue;
            }
            let get_var = |name: &str| -> Option<String> {
                run_probe_capture(
                    &fastboot,
                    &[
                        OsStr::new("-s"),
                        OsStr::new(serial),
                        OsStr::new("getvar"),
                        OsStr::new(name),
                    ],
                )
                .ok()
                .and_then(|raw_var| parse_fastboot_var(&raw_var, name).map(str::to_owned))
            };
            let product = get_var("product");
            let unlocked = get_var("unlocked").map(|v| v == "yes");
            let userspace = get_var("is-userspace").map(|v| v == "yes");
            raw.push(RawTarget::Fastboot {
                serial: serial.to_owned(),
                product,
                unlocked,
                userspace,
            });
        }
    }

    for port in list_com_ports() {
        raw.push(RawTarget::ComPort(port));
    }

    raw
}

fn required_mode_for(firmware: Option<&ResolvedFirmware>) -> Option<DeviceMode> {
    let fw = firmware?;
    let engine = fw.engine?;
    Some(match engine {
        FlashEngine::Unisoc => DeviceMode::UnisocDownload,
        FlashEngine::MtkV5 | FlashEngine::MtkV6 => DeviceMode::MtkVcom,
        FlashEngine::Fastboot => {
            if fw
                .partitions
                .iter()
                .any(|img| DYNAMIC_PARTITIONS.contains(&img.partition.as_str()))
            {
                DeviceMode::Fastbootd
            } else {
                DeviceMode::FastbootBootloader
            }
        }
    })
}

pub fn default_guidance_for(firmware: Option<&ResolvedFirmware>) -> String {
    let Some(fw) = firmware else {
        return "Inspect a firmware path first to see the required download mode and recommended target."
            .into();
    };
    match fw.engine {
        Some(FlashEngine::Unisoc) => "UNISOC PAC requires Download Mode (SPRD U2S Diag COM port). Connect an ADB-authorized UNISOC device to switch automatically via `adb reboot autodloader`, or power off and hold the download key while plugging in USB."
            .into(),
        Some(FlashEngine::MtkV5 | FlashEngine::MtkV6) => "MediaTek Scatter/XML requires BROM / PreLoader VCOM mode. Connect an ADB-authorized MediaTek device to reboot automatically into PreLoader/Download VCOM mode, or power off and reconnect USB."
            .into(),
        Some(FlashEngine::Fastboot) => {
            if fw
                .partitions
                .iter()
                .any(|img| DYNAMIC_PARTITIONS.contains(&img.partition.as_str()))
            {
                "Dynamic partitions require unlocked Fastbootd mode (`is-userspace: yes`). An ADB or Bootloader device can switch automatically via `adb reboot fastboot` or `fastboot reboot fastboot`."
                    .into()
            } else {
                "Bootloader partitions require unlocked Fastboot mode. An ADB device can switch automatically via `adb reboot bootloader`."
                    .into()
            }
        }
        None => "Select a firmware candidate first to evaluate compatible devices and download mode."
            .into(),
    }
}

fn matches_ignore_ascii(left: Option<&str>, right: Option<&str>) -> bool {
    match (left, right) {
        (Some(a), Some(b)) => {
            let a = a.trim();
            let b = b.trim();
            !a.is_empty()
                && !b.is_empty()
                && (a.eq_ignore_ascii_case(b)
                    || a.to_ascii_lowercase().contains(&b.to_ascii_lowercase())
                    || b.to_ascii_lowercase().contains(&a.to_ascii_lowercase()))
        }
        _ => false,
    }
}

pub fn score_and_rank_targets(
    firmware: Option<&ResolvedFirmware>,
    raw_targets: Vec<RawTarget>,
) -> TargetDiscovery {
    let req_mode = required_mode_for(firmware);
    let engine = firmware.and_then(|fw| fw.engine);
    let pkg_product = firmware.and_then(|fw| fw.package_product.as_deref());
    let pkg_chip = firmware.and_then(|fw| fw.package_chip.as_deref());

    let mut targets: Vec<FlashTarget> = raw_targets
        .into_iter()
        .map(|raw| match raw {
            RawTarget::Adb {
                serial,
                state,
                model,
                product,
                device,
                soc_vendor,
                soc_model,
            } => {
                let id = format!("adb:{serial}");
                let label = match &model {
                    Some(m) => format!("ADB · {serial} · {m}"),
                    None => format!("ADB · {serial}"),
                };
                if state != "device" {
                    let (compat, instruction, reason) = if state == "unauthorized" {
                        (
                            TargetCompatibility::Warning,
                            "Device is unauthorized. Unlock the screen and accept the USB debugging prompt.".to_owned(),
                            "ADB authorization pending".to_owned(),
                        )
                    } else {
                        (
                            TargetCompatibility::Incompatible,
                            format!("ADB device is in '{state}' state. Reconnect the USB cable or restart ADB."),
                            format!("ADB state: {state}"),
                        )
                    };
                    return FlashTarget {
                        id,
                        transport: TargetTransport::Adb,
                        label,
                        serial: Some(serial),
                        port: None,
                        model,
                        product: product.or(device),
                        soc_vendor,
                        soc_model,
                        unlocked: None,
                        userspace: None,
                        compatibility: compat,
                        score: 20,
                        reasons: vec![reason],
                        mode_plan: DownloadModePlan {
                            current_mode: DeviceMode::Unknown,
                            required_mode: req_mode.unwrap_or(DeviceMode::Unknown),
                            transition: ModeTransition::ManualRequired,
                            command_hint: None,
                            instruction,
                        },
                    };
                }
                let (compatibility, score, reasons, mode_plan) = match (engine, req_mode) {
                    (Some(FlashEngine::Unisoc), Some(required_mode)) => {
                        if soc_vendor.as_deref() == Some(soc::UNISOC) {
                            let mut score = 90;
                            let mut reasons = vec!["ADB device uses UNISOC SoC".to_owned()];
                            if matches_ignore_ascii(product.as_deref(), pkg_product)
                                || matches_ignore_ascii(model.as_deref(), pkg_product)
                                || matches_ignore_ascii(device.as_deref(), pkg_product)
                            {
                                score += 10;
                                reasons.push("Device product/model matches PAC package".to_owned());
                            }
                            (
                                TargetCompatibility::Recommended,
                                score,
                                reasons,
                                DownloadModePlan {
                                    current_mode: DeviceMode::AndroidAdb,
                                    required_mode,
                                    transition: ModeTransition::Automatic,
                                    command_hint: Some("adb reboot autodloader".into()),
                                    instruction: "Will automatically run `adb reboot autodloader` and wait for the UNISOC COM port."
                                        .into(),
                                },
                            )
                        } else if let Some(vendor) = soc_vendor.as_deref() {
                            (
                                TargetCompatibility::Incompatible,
                                5,
                                vec![format!("Device SoC is {vendor}, expected Unisoc")],
                                DownloadModePlan {
                                    current_mode: DeviceMode::AndroidAdb,
                                    required_mode,
                                    transition: ModeTransition::ManualRequired,
                                    command_hint: None,
                                    instruction: "Not a UNISOC device.".into(),
                                },
                            )
                        } else {
                            (
                                TargetCompatibility::Warning,
                                40,
                                vec!["Could not determine device SoC from getprop".to_owned()],
                                DownloadModePlan {
                                    current_mode: DeviceMode::AndroidAdb,
                                    required_mode,
                                    transition: ModeTransition::Automatic,
                                    command_hint: Some("adb reboot autodloader".into()),
                                    instruction: "Verify this is a UNISOC device before flashing."
                                        .into(),
                                },
                            )
                        }
                    }
                    (Some(FlashEngine::MtkV5 | FlashEngine::MtkV6), Some(required_mode)) => {
                        if soc_vendor.as_deref() == Some(soc::MEDIATEK) {
                            let mut score = 85;
                            let mut reasons = vec!["ADB device uses MediaTek SoC".to_owned()];
                            if matches_ignore_ascii(soc_model.as_deref(), pkg_chip) {
                                score += 10;
                                reasons.push("SoC chip matches scatter platform".to_owned());
                            }
                            (
                                TargetCompatibility::Recommended,
                                score,
                                reasons,
                                DownloadModePlan {
                                    current_mode: DeviceMode::AndroidAdb,
                                    required_mode,
                                    transition: ModeTransition::Automatic,
                                    command_hint: Some("adb reboot (PreLoader VCOM)".into()),
                                    instruction: "Will automatically reboot via ADB into MediaTek PreLoader/Download VCOM mode for SP Flash Tool (or use Download/Manual mode if required by the board)."
                                        .into(),
                                },
                            )
                        } else if let Some(vendor) = soc_vendor.as_deref() {
                            (
                                TargetCompatibility::Incompatible,
                                5,
                                vec![format!("Device SoC is {vendor}, expected MediaTek")],
                                DownloadModePlan {
                                    current_mode: DeviceMode::AndroidAdb,
                                    required_mode,
                                    transition: ModeTransition::ManualRequired,
                                    command_hint: None,
                                    instruction: "Not a MediaTek device.".into(),
                                },
                            )
                        } else {
                            (
                                TargetCompatibility::Warning,
                                35,
                                vec!["Could not determine device SoC".to_owned()],
                                DownloadModePlan {
                                    current_mode: DeviceMode::AndroidAdb,
                                    required_mode,
                                    transition: ModeTransition::ManualRequired,
                                    command_hint: None,
                                    instruction: "Power off and enter MediaTek BROM/PreLoader mode manually."
                                        .into(),
                                },
                            )
                        }
                    }
                    (Some(FlashEngine::Fastboot), Some(required_mode)) => {
                        let cmd = if required_mode == DeviceMode::Fastbootd {
                            "adb reboot fastboot"
                        } else {
                            "adb reboot bootloader"
                        };
                        let mut score = 70;
                        let mut reasons =
                            vec!["ADB device can reboot into Fastboot automatically".to_owned()];
                        if matches_ignore_ascii(product.as_deref(), pkg_product) {
                            score += 10;
                            reasons.push("Device product matches firmware".to_owned());
                        }
                        (
                            TargetCompatibility::Compatible,
                            score,
                            reasons,
                            DownloadModePlan {
                                current_mode: DeviceMode::AndroidAdb,
                                required_mode,
                                transition: ModeTransition::Automatic,
                                command_hint: Some(cmd.into()),
                                instruction: format!(
                                    "Will automatically run `{cmd}` and wait for Fastboot."
                                ),
                            },
                        )
                    }
                    _ => (
                        TargetCompatibility::Compatible,
                        50,
                        vec!["Connected via ADB".to_owned()],
                        DownloadModePlan {
                            current_mode: DeviceMode::AndroidAdb,
                            required_mode: DeviceMode::Unknown,
                            transition: ModeTransition::ManualRequired,
                            command_hint: None,
                            instruction: "Select a firmware version to evaluate download mode."
                                .into(),
                        },
                    ),
                };

                FlashTarget {
                    id,
                    transport: TargetTransport::Adb,
                    label,
                    serial: Some(serial),
                    port: None,
                    model,
                    product: product.or(device),
                    soc_vendor,
                    soc_model,
                    unlocked: None,
                    userspace: None,
                    compatibility,
                    score,
                    reasons,
                    mode_plan,
                }
            }
            RawTarget::Fastboot {
                serial,
                product,
                unlocked,
                userspace,
            } => {
                let id = format!("fastboot:{serial}");
                let current_mode = if userspace == Some(true) {
                    DeviceMode::Fastbootd
                } else {
                    DeviceMode::FastbootBootloader
                };
                let label = match (&product, userspace) {
                    (Some(prod), Some(true)) => format!("Fastbootd · {serial} · {prod}"),
                    (Some(prod), _) => format!("Fastboot · {serial} · {prod}"),
                    (None, Some(true)) => format!("Fastbootd · {serial}"),
                    _ => format!("Fastboot · {serial}"),
                };

                let (compatibility, score, reasons, mode_plan) = match (engine, req_mode) {
                    (Some(FlashEngine::Fastboot), Some(required_mode)) => {
                        if unlocked != Some(true) {
                            (
                                TargetCompatibility::Incompatible,
                                15,
                                vec!["Bootloader is locked or unlock state is unknown".to_owned()],
                                DownloadModePlan {
                                    current_mode,
                                    required_mode,
                                    transition: ModeTransition::ManualRequired,
                                    command_hint: None,
                                    instruction:
                                        "Unlock the bootloader before flashing Fastboot images."
                                            .into(),
                                },
                            )
                        } else if current_mode == required_mode {
                            let mut score = 95;
                            let mut reasons = vec![
                                "Unlocked device is already in the required Fastboot mode"
                                    .to_owned(),
                            ];
                            if matches_ignore_ascii(product.as_deref(), pkg_product) {
                                score += 5;
                                reasons.push("Device product matches firmware".to_owned());
                            }
                            (
                                TargetCompatibility::Recommended,
                                score,
                                reasons,
                                DownloadModePlan {
                                    current_mode,
                                    required_mode,
                                    transition: ModeTransition::AlreadyReady,
                                    command_hint: None,
                                    instruction: "Already in the required Fastboot mode; ready to flash immediately."
                                        .into(),
                                },
                            )
                        } else {
                            (
                                TargetCompatibility::Recommended,
                                85,
                                vec![
                                    "Unlocked bootloader can switch to Fastbootd automatically"
                                        .to_owned(),
                                ],
                                DownloadModePlan {
                                    current_mode,
                                    required_mode,
                                    transition: ModeTransition::Automatic,
                                    command_hint: Some("fastboot reboot fastboot".into()),
                                    instruction:
                                        "Will automatically run `fastboot reboot fastboot` to enter Fastbootd before flashing dynamic partitions."
                                            .into(),
                                },
                            )
                        }
                    }
                    (Some(_), Some(required_mode)) => (
                        TargetCompatibility::Incompatible,
                        10,
                        vec!["Fastboot device cannot be flashed with vendor PAC/Scatter/XML engine".to_owned()],
                        DownloadModePlan {
                            current_mode,
                            required_mode,
                            transition: ModeTransition::ManualRequired,
                            command_hint: None,
                            instruction: "Reboot out of Fastboot or use a Fastboot image package."
                                .into(),
                        },
                    ),
                    _ => (
                        TargetCompatibility::Compatible,
                        45,
                        vec!["Connected via Fastboot".to_owned()],
                        DownloadModePlan {
                            current_mode,
                            required_mode: DeviceMode::Unknown,
                            transition: ModeTransition::AlreadyReady,
                            command_hint: None,
                            instruction: "Select a Fastboot firmware image or bundle to flash."
                                .into(),
                        },
                    ),
                };

                FlashTarget {
                    id,
                    transport: TargetTransport::Fastboot,
                    label,
                    serial: Some(serial),
                    port: None,
                    model: None,
                    product,
                    soc_vendor: None,
                    soc_model: None,
                    unlocked,
                    userspace,
                    compatibility,
                    score,
                    reasons,
                    mode_plan,
                }
            }
            RawTarget::ComPort(port_info) => {
                let id = format!("com:{}", port_info.port);
                let label = format!("{} · {}", port_info.name, port_info.description);
                let current_mode = match port_info.vendor_hint.as_deref() {
                    Some("unisoc") => DeviceMode::UnisocDownload,
                    Some("mtk") => DeviceMode::MtkVcom,
                    _ => DeviceMode::Unknown,
                };
                let (compatibility, score, reasons, mode_plan) = match (engine, req_mode) {
                    (Some(FlashEngine::Unisoc), Some(required_mode)) => {
                        if port_info.vendor_hint.as_deref() == Some("unisoc") {
                            (
                                TargetCompatibility::Recommended,
                                100,
                                vec![format!(
                                    "Already in UNISOC download mode on {}",
                                    port_info.name
                                )],
                                DownloadModePlan {
                                    current_mode,
                                    required_mode,
                                    transition: ModeTransition::AlreadyReady,
                                    command_hint: None,
                                    instruction: format!(
                                        "Ready to flash directly on {}.",
                                        port_info.name
                                    ),
                                },
                            )
                        } else {
                            (
                                TargetCompatibility::Incompatible,
                                10,
                                vec!["COM port does not match UNISOC download interface".to_owned()],
                                DownloadModePlan {
                                    current_mode,
                                    required_mode,
                                    transition: ModeTransition::ManualRequired,
                                    command_hint: None,
                                    instruction: "Select a UNISOC download port or ADB device."
                                        .into(),
                                },
                            )
                        }
                    }
                    (Some(FlashEngine::MtkV5 | FlashEngine::MtkV6), Some(required_mode)) => {
                        if port_info.vendor_hint.as_deref() == Some("mtk") {
                            (
                                TargetCompatibility::Recommended,
                                100,
                                vec![format!(
                                    "Already in MediaTek VCOM mode on {}",
                                    port_info.name
                                )],
                                DownloadModePlan {
                                    current_mode,
                                    required_mode,
                                    transition: ModeTransition::AlreadyReady,
                                    command_hint: None,
                                    instruction: format!(
                                        "Ready to flash directly on {}.",
                                        port_info.name
                                    ),
                                },
                            )
                        } else {
                            (
                                TargetCompatibility::Incompatible,
                                10,
                                vec!["COM port does not match MediaTek VCOM".to_owned()],
                                DownloadModePlan {
                                    current_mode,
                                    required_mode,
                                    transition: ModeTransition::ManualRequired,
                                    command_hint: None,
                                    instruction: "Connect a MediaTek PreLoader/BROM VCOM port."
                                        .into(),
                                },
                            )
                        }
                    }
                    (Some(FlashEngine::Fastboot), Some(required_mode)) => (
                        TargetCompatibility::Incompatible,
                        5,
                        vec!["Fastboot flashing uses USB Fastboot, not COM ports".to_owned()],
                        DownloadModePlan {
                            current_mode,
                            required_mode,
                            transition: ModeTransition::ManualRequired,
                            command_hint: None,
                            instruction: "Select an ADB or Fastboot target.".into(),
                        },
                    ),
                    _ => (
                        TargetCompatibility::Warning,
                        25,
                        vec!["Serial COM port".to_owned()],
                        DownloadModePlan {
                            current_mode,
                            required_mode: DeviceMode::Unknown,
                            transition: ModeTransition::AlreadyReady,
                            command_hint: None,
                            instruction: "Select a firmware version to check port compatibility."
                                .into(),
                        },
                    ),
                };

                FlashTarget {
                    id,
                    transport: TargetTransport::ComPort,
                    label,
                    serial: None,
                    port: Some(port_info.port),
                    model: None,
                    product: None,
                    soc_vendor: port_info.vendor_hint,
                    soc_model: None,
                    unlocked: None,
                    userspace: None,
                    compatibility,
                    score,
                    reasons,
                    mode_plan,
                }
            }
        })
        .collect();

    targets.sort_by(|left, right| {
        right
            .score
            .cmp(&left.score)
            .then_with(|| left.id.cmp(&right.id))
    });

    let eligible_count = targets
        .iter()
        .filter(|item| {
            matches!(
                item.compatibility,
                TargetCompatibility::Recommended | TargetCompatibility::Compatible
            )
        })
        .count();

    let recommended_id = targets
        .iter()
        .find(|item| item.compatibility == TargetCompatibility::Recommended)
        .map(|item| item.id.clone());

    TargetDiscovery {
        targets,
        recommended_id,
        multiple_matches: eligible_count > 1,
        default_mode_guidance: default_guidance_for(firmware),
    }
}

pub fn discover_targets(firmware: Option<&ResolvedFirmware>) -> TargetDiscovery {
    let raw = collect_raw_targets();
    score_and_rank_targets(firmware, raw)
}
