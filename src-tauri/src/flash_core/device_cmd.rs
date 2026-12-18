use std::ffi::OsStr;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use crate::{self_test, soc};

use super::resolve::is_token;
use super::types::{FlashProgressEvent, FlashStage, FlashUserAction};

#[derive(Debug, Clone)]
pub struct BootloaderState {
    pub product: String,
    pub unlocked: bool,
    pub userspace: bool,
}

pub fn run_capture(program: &Path, args: &[&OsStr]) -> Result<String, String> {
    let mut cmd = crate::cmd_util::hidden_std_command(program);
    cmd.args(args).stdin(Stdio::null());
    let output = cmd
        .output()
        .map_err(|error| format!("Failed to start {}: {error}", program.display()))?;
    crate::cmd_util::format_command_output(&output, &program.display().to_string())
}

pub fn adb_vendor_sync(adb: &Path, serial: &str) -> Result<String, String> {
    let raw = run_capture(
        adb,
        &[
            OsStr::new("-s"),
            OsStr::new(serial),
            OsStr::new("shell"),
            OsStr::new("getprop"),
        ],
    )?;
    Ok(soc::from_props(&self_test::parse_getprop_map(&raw)).0)
}

pub fn probe_adb_boot_and_build(adb: &Path, serial: &str) -> (Option<bool>, Option<String>) {
    let Ok(raw) = run_capture(
        adb,
        &[
            OsStr::new("-s"),
            OsStr::new(serial),
            OsStr::new("shell"),
            OsStr::new("getprop"),
        ],
    ) else {
        return (None, None);
    };
    let props = self_test::parse_getprop_map(&raw);
    let boot_completed = props
        .get("sys.boot_completed")
        .map(|value| value.trim() == "1");
    let build_id = props
        .get("ro.build.display.id")
        .or_else(|| props.get("ro.build.id"))
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    (boot_completed, build_id)
}

pub fn fastboot_devices_sync(fastboot: &Path) -> Result<Vec<String>, String> {
    let raw = run_capture(fastboot, &[OsStr::new("devices")])?;
    Ok(crate::device_probe::parse_fastboot_devices(&raw))
}

pub fn fastboot_getvar_sync(fastboot: &Path, serial: &str, name: &str) -> Result<String, String> {
    let raw = run_capture(
        fastboot,
        &[
            OsStr::new("-s"),
            OsStr::new(serial),
            OsStr::new("getvar"),
            OsStr::new(name),
        ],
    )?;
    crate::device_probe::parse_fastboot_var(&raw, name)
        .map(str::to_owned)
        .ok_or_else(|| format!("Device did not report {name}."))
}

pub fn fastboot_probe_sync(fastboot: &Path, serial: &str) -> Result<BootloaderState, String> {
    if !is_token(serial) {
        return Err("Invalid Fastboot serial.".into());
    }
    let product = fastboot_getvar_sync(fastboot, serial, "product")?;
    let unlocked = fastboot_getvar_sync(fastboot, serial, "unlocked");
    let userspace = fastboot_getvar_sync(fastboot, serial, "is-userspace");
    Ok(BootloaderState {
        product,
        unlocked: unlocked.is_ok_and(|value| value == "yes"),
        userspace: userspace.is_ok_and(|value| value == "yes"),
    })
}

pub fn wait_for_fastboot_serial(
    fastboot: &Path,
    expected_serial: Option<&str>,
    timeout: Duration,
) -> Result<String, String> {
    wait_for_fastboot_serial_excluding(fastboot, expected_serial, &[], timeout)
}

pub fn wait_for_fastboot_serial_excluding(
    fastboot: &Path,
    expected_serial: Option<&str>,
    excluded_serials: &[String],
    timeout: Duration,
) -> Result<String, String> {
    let deadline = Instant::now() + timeout;
    loop {
        let found = fastboot_devices_sync(fastboot)?;
        if let Some(serial) = expected_serial
            && found.iter().any(|item| item == serial)
        {
            return Ok(serial.to_owned());
        }
        if expected_serial.is_none() || !excluded_serials.is_empty() {
            let new_found: Vec<&String> = found
                .iter()
                .filter(|item| !excluded_serials.iter().any(|old| old == *item))
                .collect();
            if new_found.len() == 1 {
                return Ok(new_found[0].clone());
            } else if new_found.len() > 1 {
                let joined = new_found
                    .iter()
                    .map(|s| s.as_str())
                    .collect::<Vec<_>>()
                    .join(", ");
                return Err(format!(
                    "Multiple Fastboot devices connected ({joined}); select a specific target."
                ));
            }
        }
        if Instant::now() >= deadline {
            return Err("Timed out waiting for Fastboot device.".into());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

pub fn select_adb_device_by_state(
    devices: &[self_test::AdbDevice],
    target_state: &str,
    expected_serial: Option<&str>,
) -> Option<String> {
    let matched: Vec<&str> = devices
        .iter()
        .filter(|dev| dev.state == target_state && is_token(&dev.serial))
        .map(|dev| dev.serial.as_str())
        .collect();
    if let Some(expected) = expected_serial.map(str::trim).filter(|s| !s.is_empty()) {
        return matched
            .into_iter()
            .find(|serial| *serial == expected)
            .map(str::to_owned);
    }
    if matched.len() == 1 {
        return Some(matched[0].to_owned());
    }
    None
}

pub fn select_reconnected_adb_device(
    devices: &[self_test::AdbDevice],
    expected_serial: Option<&str>,
) -> Option<String> {
    select_adb_device_by_state(devices, "device", expected_serial)
}

pub fn select_unauthorized_adb_device(
    devices: &[self_test::AdbDevice],
    expected_serial: Option<&str>,
) -> Option<String> {
    select_adb_device_by_state(devices, "unauthorized", expected_serial)
}

pub enum AdbWaitOutcome {
    Connected(String),
    Unauthorized(String),
    TimedOut(String),
}

pub fn wait_for_adb_device(
    adb: &Path,
    expected_serial: Option<&str>,
    timeout: Duration,
    ctx: Option<(&str, usize, usize)>,
    on_progress: &mut (dyn FnMut(FlashProgressEvent) + Send),
) -> AdbWaitOutcome {
    let deadline = Instant::now() + timeout;
    let mut last_unauthorized: Option<String> = None;
    let mut notified_unauthorized = false;
    loop {
        if let Ok(raw) = run_capture(adb, &[OsStr::new("devices"), OsStr::new("-l")]) {
            let devices = self_test::parse_adb_devices(&raw);
            if let Some(serial) = select_reconnected_adb_device(&devices, expected_serial) {
                return AdbWaitOutcome::Connected(serial);
            }
            if let Some(serial) = select_unauthorized_adb_device(&devices, expected_serial) {
                if !notified_unauthorized {
                    on_progress(FlashProgressEvent {
                        stage: FlashStage::WaitingAdb,
                        message: format!(
                            "ADB device {serial} detected (unauthorized) — approve USB debugging prompt on phone…"
                        ),
                        percent: None,
                        log_line: None,
                        target_id: ctx.map(|(id, _, _)| id.to_owned()),
                        target_index: ctx.map(|(_, idx, _)| idx),
                        target_total: ctx.map(|(_, _, total)| total),
                        bytes_per_sec: None,
                        eta_seconds: None,
                        substage: Some("adb_unauthorized".into()),
                        action_required: Some(FlashUserAction::ApproveUsbDebugging),
                        current_partition: None,
                        partition_percent: None,
                        partition_index: None,
                        partition_total: None,
                    });
                    notified_unauthorized = true;
                }
                last_unauthorized = Some(serial);
            }
        }
        if Instant::now() >= deadline {
            if let Some(serial) = last_unauthorized {
                return AdbWaitOutcome::Unauthorized(serial);
            }
            return AdbWaitOutcome::TimedOut(
                match expected_serial.map(str::trim).filter(|s| !s.is_empty()) {
                    Some(expected) => format!(
                        "Timed out after {}s waiting for ADB device {expected} after flashing.",
                        timeout.as_secs()
                    ),
                    None => format!(
                        "Timed out after {}s waiting for ADB device after flashing.",
                        timeout.as_secs()
                    ),
                },
            );
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

#[cfg(test)]
mod tests {
    use super::{select_reconnected_adb_device, select_unauthorized_adb_device};
    use crate::self_test::AdbDevice;

    #[test]
    fn post_flash_adb_selection_binds_to_expected_device() {
        let two_devices = vec![
            AdbDevice {
                serial: "DEV_A".into(),
                state: "device".into(),
                product: String::new(),
                model: "A".into(),
                device: String::new(),
            },
            AdbDevice {
                serial: "DEV_B".into(),
                state: "device".into(),
                product: String::new(),
                model: "B".into(),
                device: String::new(),
            },
        ];
        assert_eq!(
            select_reconnected_adb_device(&two_devices, Some("DEV_B")).as_deref(),
            Some("DEV_B")
        );
        assert_eq!(
            select_reconnected_adb_device(&two_devices, Some("DEV_C")),
            None
        );
        assert_eq!(select_reconnected_adb_device(&two_devices, None), None);
        assert_eq!(
            select_reconnected_adb_device(&two_devices[..1], None).as_deref(),
            Some("DEV_A")
        );
    }

    #[test]
    fn post_flash_adb_selection_detects_unauthorized_devices() {
        let two_unauthorized = vec![
            AdbDevice {
                serial: "UNAUTH_A".into(),
                state: "unauthorized".into(),
                product: String::new(),
                model: String::new(),
                device: String::new(),
            },
            AdbDevice {
                serial: "UNAUTH_B".into(),
                state: "unauthorized".into(),
                product: String::new(),
                model: String::new(),
                device: String::new(),
            },
        ];
        assert_eq!(
            select_unauthorized_adb_device(&two_unauthorized, Some("UNAUTH_B")).as_deref(),
            Some("UNAUTH_B")
        );
        assert_eq!(
            select_unauthorized_adb_device(&two_unauthorized, None),
            None
        );
        assert_eq!(
            select_unauthorized_adb_device(&two_unauthorized[..1], None).as_deref(),
            Some("UNAUTH_A")
        );
    }
}
