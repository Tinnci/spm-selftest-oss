use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use spm_selftest::{self_test, soc};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::{process::Command, sync::Mutex};

use super::firmware_source;

const PARTITIONS: &[&str] = &[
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
pub(super) static FLASH: Mutex<()> = Mutex::const_new(());

#[derive(Serialize)]
pub struct FlashTools {
    fastboot: Option<PathBuf>,
    adb: bool,
    catalog: bool,
    firmware_download: bool,
    mtk: bool,
    unisoc: bool,
    partitions: &'static [&'static str],
}

#[derive(Serialize)]
pub struct Bootloader {
    product: String,
    unlocked: bool,
    userspace: bool,
}

fn fastboot() -> Result<PathBuf, String> {
    let exe = if cfg!(windows) {
        "fastboot.exe"
    } else {
        "fastboot"
    };
    let sdk = ["ANDROID_SDK_ROOT", "ANDROID_HOME"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|root| PathBuf::from(root).join("platform-tools"));
    let local = std::env::var_os("LOCALAPPDATA")
        .map(|root| PathBuf::from(root).join("Android/Sdk/platform-tools"));
    if let Some(path) = bundled_tool(exe) {
        return Ok(path);
    }
    let paths = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&paths)
        .chain(sdk)
        .chain(local)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(exe))
        .find(|path| path.is_file())
        .ok_or_else(|| {
            "Fastboot was not found. Install Android Platform-Tools or add it to PATH.".into()
        })
}

fn bundled_tool(exe: &str) -> Option<PathBuf> {
    let path = std::env::current_exe()
        .ok()?
        .parent()?
        .join("tools/fastboot")
        .join(exe);
    path.is_file().then_some(path)
}

fn adb() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "adb.exe" } else { "adb" };
    bundled_tool(exe).or_else(|| self_test::resolve_adb_path(None))
}

pub(super) fn mtk_tool(desktop: &Path, relative: &str) -> Option<PathBuf> {
    std::fs::read_dir(desktop)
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

fn vendor_tool(app: &AppHandle, vendor: &str) -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let desktop = app.path().desktop_dir().ok()?;
    match vendor {
        "mtk" => mtk_tool(&desktop, "FlashToolSelector.exe"),
        "unisoc" => {
            let path = desktop.join("UNISOC download tools/Bin/ResearchDownload.exe");
            path.is_file().then_some(path)
        }
        _ => None,
    }
}

#[tauri::command]
pub fn flash_tools(app: AppHandle) -> FlashTools {
    FlashTools {
        fastboot: fastboot().ok(),
        adb: adb().is_some(),
        catalog: super::firmware_catalog::configured(),
        firmware_download: firmware_source::python_download::configured(),
        mtk: vendor_tool(&app, "mtk").is_some(),
        unisoc: vendor_tool(&app, "unisoc").is_some(),
        partitions: PARTITIONS,
    }
}

#[tauri::command]
pub fn launch_flash_vendor(app: AppHandle, vendor: String) -> Result<(), String> {
    let path = vendor_tool(&app, &vendor).ok_or("Vendor flasher was not found on the desktop.")?;
    std::process::Command::new(&path)
        .current_dir(path.parent().ok_or("Missing vendor tool directory.")?)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string())
}

fn is_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

async fn run_fastboot(
    path: &Path,
    args: &[&std::ffi::OsStr],
    read_only: bool,
) -> Result<String, String> {
    let mut command = Command::new(path);
    command.args(args);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = if read_only {
        command.kill_on_drop(true);
        tokio::time::timeout(Duration::from_secs(8), command.output())
            .await
            .map_err(|_| "Fastboot did not respond. Check the USB connection.".to_owned())?
    } else {
        command.output().await
    }
    .map_err(|err| format!("Failed to start Fastboot: {err}"))?;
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
        Err(format!("Fastboot exited with {}", output.status))
    } else {
        Err(text)
    }
}

async fn read_fastboot(path: &Path, args: &[&str]) -> Result<String, String> {
    let args: Vec<_> = args.iter().map(std::ffi::OsStr::new).collect();
    run_fastboot(path, &args, true).await
}

#[tauri::command]
pub async fn flash_devices() -> Result<Vec<String>, String> {
    let raw = read_fastboot(&fastboot()?, &["devices"]).await?;
    Ok(raw
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let serial = fields.next()?;
            (fields.next() == Some("fastboot") && is_token(serial)).then(|| serial.to_owned())
        })
        .collect())
}

fn parse_var<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
    raw.lines().find_map(|line| {
        let line = line.trim();
        let (key, value) = line
            .strip_prefix("(bootloader) ")
            .unwrap_or(line)
            .split_once(':')?;
        (key == name).then(|| value.trim())
    })
}

async fn get_var(path: &Path, serial: &str, name: &str) -> Result<String, String> {
    let raw = read_fastboot(path, &["-s", serial, "getvar", name]).await?;
    parse_var(&raw, name)
        .map(str::to_owned)
        .ok_or_else(|| format!("Device did not report {name}."))
}

async fn probe(path: &Path, serial: &str) -> Result<Bootloader, String> {
    if !is_token(serial) {
        return Err("Invalid Fastboot serial.".into());
    }
    let product = get_var(path, serial, "product").await?;
    let unlocked = get_var(path, serial, "unlocked").await;
    let userspace = get_var(path, serial, "is-userspace").await;
    Ok(Bootloader {
        product,
        unlocked: unlocked.is_ok_and(|value| value == "yes"),
        userspace: userspace.is_ok_and(|value| value == "yes"),
    })
}

#[tauri::command]
pub async fn flash_probe(serial: String) -> Result<Bootloader, String> {
    probe(&fastboot()?, &serial).await
}

fn validate_target(bootloader: &Bootloader, product: &str, partition: &str) -> Result<(), String> {
    if bootloader.product != product || !bootloader.unlocked {
        return Err(
            "The device must report an unlocked bootloader and the expected firmware product."
                .into(),
        );
    }
    if ["system", "system_ext", "vendor", "product", "odm"].contains(&partition)
        && !bootloader.userspace
    {
        return Err("Use the device's Fastbootd mode for this partition.".into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashImageRequest {
    serial: String,
    product: String,
    partition: String,
    reboot_after: bool,
    chinese: bool,
    source_folder: Option<String>,
    firmware_name: Option<String>,
}

#[tauri::command]
pub async fn flash_image(
    app: AppHandle,
    request: FlashImageRequest,
) -> Result<Option<String>, String> {
    let FlashImageRequest {
        serial,
        product,
        partition,
        reboot_after,
        chinese,
        source_folder,
        firmware_name,
    } = request;
    let guard = FLASH
        .try_lock()
        .map_err(|_| "A flash operation is already open.")?;
    if !is_token(&product) || !PARTITIONS.contains(&partition.as_str()) {
        return Err("Choose a supported partition and enter the firmware's device product.".into());
    }
    let path = fastboot()?;
    validate_target(&probe(&path, &serial).await?, &product, &partition)?;
    let source = firmware_source::directory(source_folder.as_deref())?;
    let Some(selected_image) = firmware_source::select(
        &app,
        source.as_deref(),
        firmware_name.as_deref(),
        "Android image",
        "img",
    )
    .await?
    else {
        return Ok(None);
    };
    let mut staging = None;
    let image = firmware_source::stage_file(
        &app,
        &mut staging,
        selected_image.clone(),
        source.as_deref(),
        "image",
    )
    .await?;
    let mut message = if chinese {
        format!(
            "确认将镜像写入设备 {serial} 的 {partition} 分区？\n产品：{product}\n镜像：{}",
            selected_image.display()
        )
    } else {
        format!(
            "Write this image to the {partition} partition on {serial}?\nProduct: {product}\nImage: {}",
            selected_image.display()
        )
    };
    if reboot_after {
        message.push_str(if chinese {
            "\n刷写成功后重启到 Android。"
        } else {
            "\nReboot into Android after a successful flash."
        });
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(message)
        .title(if chinese {
            "确认刷写"
        } else {
            "Confirm flash"
        })
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |confirmed| {
            let _ = send.send(confirmed);
        });
    if !receive.await.unwrap_or(false) {
        return Ok(None);
    }
    validate_target(&probe(&path, &serial).await?, &product, &partition)?;
    tauri::async_runtime::spawn(async move {
        let _guard = guard;
        let _staging = staging;
        write_fastboot_image(&path, &serial, &partition, &image, reboot_after, chinese)
            .await
            .map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn write_fastboot_image(
    tool: &Path,
    serial: &str,
    partition: &str,
    image: &Path,
    reboot_after: bool,
    chinese: bool,
) -> Result<String, String> {
    let mut args: Vec<_> = ["-s", serial, "flash", partition]
        .into_iter()
        .map(std::ffi::OsStr::new)
        .collect();
    args.push(image.as_os_str());
    let output = run_fastboot(tool, &args, false).await?;
    if !reboot_after {
        return Ok(output);
    }
    match read_fastboot(tool, &["-s", serial, "reboot"]).await {
        Ok(reboot_output) => Ok(format!("{output}\n{reboot_output}").trim().to_owned()),
        Err(error) => Err(if chinese {
            format!("{output}\n刷写成功，但重启失败：{error}")
        } else {
            format!("{output}\nFlash completed, but reboot failed: {error}")
        }),
    }
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum RebootTransport {
    Adb,
    Fastboot,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RebootTarget {
    System,
    Bootloader,
    Fastbootd,
    Recovery,
    Autodloader,
    MtkDownload,
    MtkPreloader,
}

impl RebootTarget {
    fn argument(&self) -> Option<&'static str> {
        match self {
            Self::System | Self::MtkPreloader => None,
            Self::Bootloader => Some("bootloader"),
            Self::Fastbootd => Some("fastboot"),
            Self::Recovery => Some("recovery"),
            Self::Autodloader => Some("autodloader"),
            Self::MtkDownload => Some("download"),
        }
    }

    fn validate(&self, transport: &RebootTransport, vendor: &str) -> Result<(), String> {
        if matches!(self, Self::Autodloader)
            && (*transport != RebootTransport::Adb || vendor != soc::UNISOC)
        {
            return Err("Autodloader requires an authorized UNISOC ADB device.".into());
        }
        if matches!(self, Self::MtkDownload | Self::MtkPreloader)
            && (*transport != RebootTransport::Adb || vendor != soc::MEDIATEK)
        {
            return Err(
                "MediaTek download reboot requires an authorized MediaTek ADB device.".into(),
            );
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn flash_adb_devices() -> Result<Vec<self_test::AdbDevice>, String> {
    let path = adb().ok_or("ADB was not found.")?;
    let raw = self_test::run_adb(&path, &["devices", "-l"]).await?;
    Ok(self_test::parse_adb_devices(&raw)
        .into_iter()
        .filter(|device| device.state == "device" && is_token(&device.serial))
        .collect())
}

async fn adb_vendor(path: &Path, serial: &str) -> Result<String, String> {
    if !is_token(serial) {
        return Err("Invalid USB device serial.".into());
    }
    let props = self_test::run_adb(path, &["-s", serial, "shell", "getprop"]).await?;
    Ok(soc::from_props(&self_test::parse_getprop_map(&props)).0)
}

#[tauri::command]
pub async fn flash_adb_vendor(serial: String) -> Result<String, String> {
    adb_vendor(&adb().ok_or("ADB was not found.")?, &serial).await
}

#[tauri::command]
pub async fn flash_reboot(
    app: AppHandle,
    transport: RebootTransport,
    serial: String,
    target: RebootTarget,
    chinese: bool,
) -> Result<bool, String> {
    let _guard = FLASH
        .try_lock()
        .map_err(|_| "A device operation is already open.")?;
    if !is_token(&serial) {
        return Err("Invalid USB device serial.".into());
    }
    let path = match transport {
        RebootTransport::Adb => adb().ok_or("ADB was not found.")?,
        RebootTransport::Fastboot => fastboot()?,
    };
    let vendor = if transport == RebootTransport::Adb {
        adb_vendor(&path, &serial).await?
    } else {
        String::new()
    };
    target.validate(&transport, &vendor)?;

    let mut args = vec!["-s", &serial, "reboot"];
    args.extend(target.argument());
    let tool = if transport == RebootTransport::Adb {
        "adb"
    } else {
        "fastboot"
    };
    let command = format!("{tool} {}", args.join(" "));
    let message = if chinese {
        format!("确认重启所选设备？\n{command}")
    } else {
        format!("Reboot the selected device?\n{command}")
    };
    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(message)
        .title(if chinese {
            "确认重启"
        } else {
            "Confirm reboot"
        })
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |confirmed| {
            let _ = send.send(confirmed);
        });
    if !receive.await.unwrap_or(false) {
        return Ok(false);
    }

    match transport {
        RebootTransport::Adb => {
            target.validate(&transport, &adb_vendor(&path, &serial).await?)?;
            self_test::run_adb(&path, &args).await?;
        }
        RebootTransport::Fastboot => {
            let devices = read_fastboot(&path, &["devices"]).await?;
            if !devices.lines().any(|line| {
                let mut fields = line.split_whitespace();
                fields.next() == Some(serial.as_str()) && fields.next() == Some("fastboot")
            }) {
                return Err("The selected Fastboot device disconnected.".into());
            }
            read_fastboot(&path, &args).await?;
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn fastboot_reboots_only_after_flash_succeeds_on_the_same_device() {
        use std::{fs, os::unix::fs::PermissionsExt};

        let root = std::env::temp_dir().join(format!("spm-fastboot-flow-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let cli = root.join("fastboot");
        let log = root.join("commands");
        fs::write(&cli, "#!/bin/sh\necho \"$2 $3\" >> \"${0%/*}/commands\"\n[ \"$3\" != flash ] || [ \"$4\" = boot ]\n").unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let image = root.join("boot.img");
        assert!(
            write_fastboot_image(&cli, "test-device", "vendor", &image, true, false)
                .await
                .is_err()
        );
        assert_eq!(fs::read_to_string(&log).unwrap(), "test-device flash\n");
        fs::write(&log, "").unwrap();
        write_fastboot_image(&cli, "test-device", "boot", &image, true, false)
            .await
            .unwrap();
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            "test-device flash\ntest-device reboot\n"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reboot_target_requires_unisoc_adb_for_autodloader() {
        assert!(
            RebootTarget::Autodloader
                .validate(&RebootTransport::Adb, soc::UNISOC)
                .is_ok()
        );
        assert!(
            RebootTarget::Autodloader
                .validate(&RebootTransport::Adb, soc::MEDIATEK)
                .is_err()
        );
        assert!(
            RebootTarget::Autodloader
                .validate(&RebootTransport::Fastboot, soc::UNISOC)
                .is_err()
        );
        assert_eq!(RebootTarget::System.argument(), None);
        assert_eq!(RebootTarget::Fastbootd.argument(), Some("fastboot"));
        assert!(
            RebootTarget::MtkPreloader
                .validate(&RebootTransport::Adb, soc::MEDIATEK)
                .is_ok()
        );
        assert!(
            RebootTarget::MtkDownload
                .validate(&RebootTransport::Adb, soc::MEDIATEK)
                .is_ok()
        );
        assert!(
            RebootTarget::MtkDownload
                .validate(&RebootTransport::Adb, soc::UNISOC)
                .is_err()
        );
        assert!(
            RebootTarget::MtkPreloader
                .validate(&RebootTransport::Fastboot, soc::MEDIATEK)
                .is_err()
        );
        assert_eq!(RebootTarget::MtkPreloader.argument(), None);
        assert_eq!(RebootTarget::MtkDownload.argument(), Some("download"));
    }

    #[test]
    fn reads_fastboot_values_and_enforces_device_state() {
        assert_eq!(
            parse_var("(bootloader) product: demo\nFinished", "product"),
            Some("demo")
        );
        assert!(!is_token("--force"));
        assert!(!is_token("demo extra"));
        let mut bootloader = Bootloader {
            product: "demo".into(),
            unlocked: true,
            userspace: false,
        };
        assert!(validate_target(&bootloader, "demo", "boot").is_ok());
        assert!(validate_target(&bootloader, "wrong", "boot").is_err());
        assert!(validate_target(&bootloader, "demo", "system").is_err());
        bootloader.userspace = true;
        assert!(validate_target(&bootloader, "demo", "system").is_ok());
        bootloader.unlocked = false;
        assert!(validate_target(&bootloader, "demo", "boot").is_err());
    }
}
