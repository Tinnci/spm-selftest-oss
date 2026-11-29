use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::{process::Command, sync::Mutex};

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
static FLASH: Mutex<()> = Mutex::const_new(());

#[derive(Serialize)]
pub struct FlashTools {
    fastboot: Option<PathBuf>,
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
    let bundled = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|dir| dir.join("tools/fastboot")));
    let paths = std::env::var_os("PATH").unwrap_or_default();
    bundled
        .into_iter()
        .chain(std::env::split_paths(&paths))
        .chain(sdk)
        .chain(local)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(exe))
        .find(|path| path.is_file())
        .ok_or_else(|| {
            "Fastboot was not found. Install Android Platform-Tools or add it to PATH.".into()
        })
}

fn vendor_tool(app: &AppHandle, vendor: &str) -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let desktop = app.path().desktop_dir().ok()?;
    match vendor {
        "mtk" => std::fs::read_dir(desktop)
            .ok()?
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("SP_Flash_Tool_Selector_")
            })
            .map(|entry| entry.path().join("FlashToolSelector.exe"))
            .filter(|path| path.is_file())
            .max(),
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

#[tauri::command]
pub async fn flash_image(
    app: AppHandle,
    serial: String,
    product: String,
    partition: String,
    chinese: bool,
) -> Result<Option<String>, String> {
    let _guard = FLASH
        .try_lock()
        .map_err(|_| "A flash operation is already open.")?;
    if !is_token(&product) || !PARTITIONS.contains(&partition.as_str()) {
        return Err("Choose a supported partition and enter the firmware's device product.".into());
    }
    let path = fastboot()?;
    validate_target(&probe(&path, &serial).await?, &product, &partition)?;
    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Android image", &["img"])
        .pick_file(move |file| {
            let _ = send.send(file);
        });
    let Some(image) = receive
        .await
        .ok()
        .flatten()
        .and_then(|file| file.into_path().ok())
    else {
        return Ok(None);
    };
    if !image.is_absolute()
        || !image.is_file()
        || !image
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("img"))
    {
        return Err("Choose a local .img file.".into());
    }
    let message = if chinese {
        format!(
            "确认将镜像写入设备 {serial} 的 {partition} 分区？\n产品：{product}\n镜像：{}",
            image.display()
        )
    } else {
        format!(
            "Write this image to the {partition} partition on {serial}?\nProduct: {product}\nImage: {}",
            image.display()
        )
    };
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
    let mut args: Vec<_> = ["-s", &serial, "flash", &partition]
        .into_iter()
        .map(std::ffi::OsStr::new)
        .collect();
    args.push(image.as_os_str());
    run_fastboot(&path, &args, false).await.map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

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
