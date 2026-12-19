use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use spm_selftest::flash_core::FlashEngine;
use spm_selftest::flash_core::resolve::{
    small_text_file, stage_research_tool, v5_config, v6_rebase_paths, v6_reboot, validate_v6,
    verify_pac_full,
};
use tauri::{AppHandle, Manager, ipc::Channel};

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

fn scatter_info(path: &Path) -> Result<(String, &'static str), String> {
    let text = small_text_file(path)?;
    spm_selftest::flash_core::resolve::parse_scatter_summary(&text)
}

fn scatter_files(scatter: &Path, root: &Path) -> Result<Vec<PathBuf>, String> {
    spm_selftest::flash_core::resolve::collect_scatter_images(scatter, Some(root))
}

fn format_staging_progress(
    done: u64,
    total: u64,
    rate: Option<u64>,
    eta: Option<u64>,
    chinese: bool,
) -> String {
    let pct = done
        .saturating_mul(100)
        .checked_div(total)
        .map(|r| r.min(100))
        .unwrap_or(100);
    let mut parts = vec![if chinese {
        format!("正在创建临时文件（{pct}%）")
    } else {
        format!("Staging temp files ({pct}%)")
    }];
    if let Some(rate) = rate.filter(|&r| r > 0) {
        if rate >= 1024 * 1024 {
            parts.push(format!("{:.1} MB/s", rate as f64 / (1024.0 * 1024.0)));
        } else {
            parts.push(format!("{} KB/s", (rate / 1024).max(1)));
        }
    }
    if let Some(eta) = eta {
        if eta >= 60 {
            parts.push(format!("~{}m {}s", eta / 60, eta % 60));
        } else {
            parts.push(format!("~{eta}s"));
        }
    }
    parts.join(" · ")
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

struct RuntimeDirGuard(PathBuf);

impl Drop for RuntimeDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        let meta = fs::symlink_metadata(&src_path)?;
        if meta.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if meta.is_file() {
            fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

fn move_dir_with_fallback(src: &Path, dst: &Path) -> std::io::Result<()> {
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            if let Err(err) = copy_dir_recursive(src, dst) {
                let _ = fs::remove_dir_all(dst);
                return Err(err);
            }
            if let Err(err) = fs::remove_dir_all(src) {
                spm_selftest::app_log::log_event(
                    "WARN",
                    "vendor-flash",
                    &format!("source_cleanup_failed path={} error={err}", src.display()),
                );
            }
            Ok(())
        }
    }
}

#[derive(Serialize)]
pub struct VendorResult {
    verified: bool,
    log_path: PathBuf,
    process_exit_code: i32,
}

fn run_vendor(
    exe: &Path,
    args: &[OsString],
    vendor: Vendor,
    log_path: PathBuf,
    progress: Channel<String>,
) -> Result<VendorResult, String> {
    let engine = if matches!(vendor, Vendor::Unisoc) {
        FlashEngine::Unisoc
    } else {
        FlashEngine::MtkV5
    };
    let start_offset = fs::metadata(&log_path).map(|m| m.len()).unwrap_or(0);
    let result = spm_selftest::flash_core::vendor_runner::run_vendor_process(
        exe,
        args,
        engine,
        &log_path,
        start_offset,
        |text, _, _| {
            let _ = progress.send(text.to_owned());
        },
    )?;
    Ok(VendorResult {
        verified: result.verified,
        log_path,
        process_exit_code: result.exit_code,
    })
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
            let stage_progress: firmware_source::SharedStagingProgressFn = {
                let progress = progress.clone();
                std::sync::Arc::new(move |done, total, rate, eta| {
                    let _ = progress.send(format_staging_progress(done, total, rate, eta, chinese));
                })
            };
            if firmware_source::needs_staging(&firmware, source.as_deref()) {
                let root = package_root(&firmware, source.as_deref())?;
                let scatter = firmware.clone();
                let folder = root.clone();
                let inputs =
                    tauri::async_runtime::spawn_blocking(move || scatter_files(&scatter, &folder))
                        .await
                        .map_err(|error| error.to_string())??;
                let staged = firmware_source::stage_package_with_progress(
                    &app,
                    &mut staging,
                    root.clone(),
                    Some(inputs),
                    Some(stage_progress.clone()),
                )
                .await?;
                firmware = firmware_source::rebase(&firmware, &root, &staged)
                    .ok_or("Could not locate the staged scatter file.")?;
                let fw_check = firmware.clone();
                tauri::async_runtime::spawn_blocking(move || scatter_files(&fw_check, &staged))
                    .await
                    .map_err(|error| error.to_string())??;
            }
            let fw_meta = firmware.clone();
            let (chip, storage, scatter_text) = tauri::async_runtime::spawn_blocking(move || {
                let (chip, storage) = scatter_info(&fw_meta)?;
                let text = small_text_file(&fw_meta)?;
                Ok::<_, String>((chip, storage, text))
            })
            .await
            .map_err(|error| error.to_string())??;
            let da = firmware_source::stage_file_with_progress(
                &app,
                &mut staging,
                da,
                source.as_deref(),
                "agent",
                Some(stage_progress.clone()),
            )
            .await?;
            let auth = match auth {
                Some(auth) => Some(
                    firmware_source::stage_file_with_progress(
                        &app,
                        &mut staging,
                        auth,
                        source.as_deref(),
                        "auth",
                        Some(stage_progress),
                    )
                    .await?,
                ),
                None => None,
            };
            let storage_note = spm_selftest::flash_core::resolve::summarize_v5_scatter_storage(
                &scatter_text,
                chinese,
            );
            (
                Some(v5_config(
                    &chip,
                    storage,
                    &port_name,
                    &firmware,
                    &da,
                    auth.as_deref(),
                )),
                format!("{chip} · {storage} · Download Only\n{storage_note}"),
            )
        }
        Vendor::MtkV6 => {
            let fw_cfg = firmware.clone();
            let config = tauri::async_runtime::spawn_blocking(move || small_text_file(&fw_cfg))
                .await
                .map_err(|error| error.to_string())??;
            let root = if firmware_source::needs_staging(&firmware, source.as_deref()) {
                Some(package_root(&firmware, source.as_deref())?)
            } else {
                source.clone()
            };
            let config = if let Some(root) = root {
                let stage_progress: firmware_source::SharedStagingProgressFn = {
                    let progress = progress.clone();
                    std::sync::Arc::new(move |done, total, rate, eta| {
                        let _ =
                            progress.send(format_staging_progress(done, total, rate, eta, chinese));
                    })
                };
                let staged = firmware_source::stage_package_with_progress(
                    &app,
                    &mut staging,
                    root.clone(),
                    None,
                    Some(stage_progress),
                )
                .await?;
                v6_rebase_paths(&config, Some((&root, &staged)))?
            } else {
                v6_rebase_paths(&config, None)?
            };
            let config = v6_reboot(&config, reset)?;
            validate_v6(&config, &port_name)?;
            let storage_note =
                spm_selftest::flash_core::resolve::summarize_v6_xml_storage(&config, chinese);
            let action =
                spm_selftest::flash_core::resolve::v6_effective_reboot_action(&config, reset);
            let summary = match action {
                Some(act) => format!("MTK V6 · WRITE-PARTITIONS · REBOOT={act}\n{storage_note}"),
                None => format!("MTK V6 · WRITE-PARTITIONS\n{storage_note}"),
            };
            (Some(config), summary)
        }
        Vendor::Unisoc => {
            let stage_progress: firmware_source::SharedStagingProgressFn = {
                let progress = progress.clone();
                std::sync::Arc::new(move |done, total, rate, eta| {
                    let _ = progress.send(format_staging_progress(done, total, rate, eta, chinese));
                })
            };
            firmware = firmware_source::stage_file_with_progress(
                &app,
                &mut staging,
                firmware,
                source.as_deref(),
                "pac",
                Some(stage_progress),
            )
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
            let summary = tauri::async_runtime::spawn_blocking(move || verify_pac_full(&path))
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
        Vendor::MtkV5 if reset => "\nAutoRebootAfterDL=true",
        Vendor::MtkV5 => "\nAutoRebootAfterDL=false",
        Vendor::MtkV6 if reset => "\nREBOOT",
        _ => "",
    };
    let message = format!(
        "{heading}\n{port_name}\n{summary}\n{}{restart}",
        selected_firmware.display()
    );
    if !spm_selftest::dialog_util::confirm_warning(&app, None, message).await {
        return Ok(None);
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis();
    let cache_root = spm_selftest::flash_core::logs::resolve_flash_cache_root(
        app.path().app_cache_dir().ok().as_deref(),
    )?;
    let session = cache_root.join("vendor-flash").join(format!(
        "{stamp}-{}-{}",
        std::process::id(),
        spm_selftest::flash_core::logs::next_log_seq()
    ));
    let session_init = session.clone();
    let config_path = tauri::async_runtime::spawn_blocking(move || {
        fs::create_dir_all(&session_init).map_err(|error| error.to_string())?;
        if let Some(xml) = operation {
            let config = session_init.join("console.xml");
            fs::write(&config, xml).map_err(|error| error.to_string())?;
            Ok::<_, String>(Some(config))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(|error| error.to_string())??;
    let args = if let Some(config) = config_path {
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
        let _active_session = spm_selftest::flash_core::logs::active_vendor_session_guard(&session);
        let outcome = if matches!(vendor, Vendor::Unisoc) {
            let runtime = session.join("research-tool");
            let _runtime_guard = RuntimeDirGuard(runtime.clone());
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
            if tool_log.is_dir()
                && let Err(err) = move_dir_with_fallback(&tool_log, &session.join("research-log"))
            {
                spm_selftest::app_log::log_event(
                    "WARN",
                    "vendor-flash",
                    &format!(
                        "research_log_move_failed session={} error={err}",
                        session.display()
                    ),
                );
            }
            result
        } else {
            let _v5_option_guard = if matches!(vendor, Vendor::MtkV5) {
                Some(spm_selftest::flash_core::resolve::V5OptionIniGuard::apply(
                    &exe, reset,
                )?)
            } else {
                None
            };
            run_vendor(&exe, &args, vendor, session.join("console.log"), progress)
        };
        spm_selftest::flash_core::logs::prune_vendor_logs(&cache_root);
        outcome
    })
    .await
    .map_err(|error| error.to_string())?;
    result.map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use spm_selftest::flash_core::resolve::research_profile;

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
        let rewritten = v6_rebase_paths(&config, Some((&source, &target))).unwrap();
        assert!(validate_v6(&rewritten, "COM5").is_ok());
        assert_eq!(rewritten.matches("OEM &amp; Co.xml").count(), 2);
        assert!(!rewritten.contains(&original));
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn v6_accepts_only_the_selected_port_and_write_commands() {
        let path = std::env::temp_dir().join(format!("spm-v6-{}.xml", std::process::id()));
        let source = quick_xml::escape::escape(path.to_string_lossy()).into_owned();
        let reboot = r#"<REBOOT version="2.0" action="COLD-RESET"/>"#;
        let config = format!(
            r#"<cflashtool-config><general><connect-args com_port_name="COM5"/></general><commands><WRITE-PARTITIONS><source-file file_type="LOCAL_FILE" file_name="{source}"/><flash_list><pt name="boot"/></flash_list></WRITE-PARTITIONS>{reboot}</commands></cflashtool-config>"#
        );
        fs::write(&path, &config).unwrap();
        assert!(validate_v6(&small_text_file(&path).unwrap(), "COM5").is_ok());
        let without_reboot = config.replace(reboot, "");
        let moved = without_reboot.replace("<commands>", &format!("<commands>{reboot}"));
        assert_eq!(v6_reboot(&moved, true).unwrap(), config);
        assert_eq!(v6_reboot(&config, false).unwrap(), without_reboot);
        let generated = v6_reboot(&without_reboot, true).unwrap();
        assert!(generated.contains(r#"<REBOOT version="1.0" action="WARM-RESET"/>"#));
        assert!(validate_v6(&generated, "COM5").is_ok());
        for invalid in [
            "<REBOOT/>",
            r#"<REBOOT version="1.0" action="warm-reset"/>"#,
        ] {
            assert!(validate_v6(&config.replace(reboot, invalid), "COM5").is_err());
        }
        assert!(validate_v6(&small_text_file(&path).unwrap(), "COM7").is_err());
        fs::write(&path, config.replace(reboot, "<ERASE-FLASH/>")).unwrap();
        assert!(validate_v6(&small_text_file(&path).unwrap(), "COM5").is_err());
        fs::write(&path, config.replace("LOCAL_FILE", "REMOTE_FILE")).unwrap();
        assert!(validate_v6(&small_text_file(&path).unwrap(), "COM5").is_err());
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
        assert_eq!(verify_pac_full(&path).unwrap(), "Demo · Test · 1 entries");
        *bytes.last_mut().unwrap() = 18;
        fs::write(&path, &bytes).unwrap();
        assert!(
            verify_pac_full(&path)
                .unwrap_err()
                .contains("data checksum")
        );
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
        assert_eq!(verify_pac_full(&path).unwrap(), "DemoR2 · V2.0 · 1 entries");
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

    #[test]
    fn runtime_guard_removes_dir_and_move_dir_fallback_copies_content() {
        let base = std::env::temp_dir().join(format!(
            "spm-vendor-guard-{}-{}",
            std::process::id(),
            spm_selftest::flash_core::logs::next_log_seq()
        ));
        let runtime = base.join("runtime");
        let dst = base.join("research-log");
        fs::create_dir_all(runtime.join("Log")).unwrap();
        fs::write(runtime.join("Log").join("session.txt"), b"ok").unwrap();
        {
            let _guard = RuntimeDirGuard(runtime.clone());
            move_dir_with_fallback(&runtime.join("Log"), &dst).unwrap();
        }
        assert!(!runtime.exists());
        assert_eq!(fs::read(dst.join("session.txt")).unwrap(), b"ok");
        fs::remove_dir_all(&base).unwrap();
    }
}
