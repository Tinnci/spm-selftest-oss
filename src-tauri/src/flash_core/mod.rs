pub mod execute;
pub mod history;
pub mod ports;
pub mod resolve;
pub mod targets;
pub mod types;

pub use execute::{execute_batch, execute_version};
pub use ports::{list_com_ports, parse_pnputil_ports};
pub use resolve::{
    extract_zip_safely, resolve_version, rewrite_v6_port, validate_fastboot_images,
    validate_scatter_images,
};
pub use targets::{discover_targets, score_and_rank_targets};
pub use types::*;

#[cfg(test)]
mod tests {
    use std::fs::{self, File};
    use std::io::Write;
    use std::path::PathBuf;

    use super::*;
    use crate::flash_core::history::{append_history_to, load_history_from};
    use crate::flash_core::targets::RawTarget;
    use crate::soc;

    fn create_test_pac_bytes() -> Vec<u8> {
        let mut bytes = vec![0_u8; 2124 + 2580];
        for (offset, text) in [(0, "BP_R1.0.0"), (52, "DemoProduct"), (564, "V1.0.0")] {
            for (index, character) in text.encode_utf16().enumerate() {
                let start = offset + index * 2;
                bytes[start..start + 2].copy_from_slice(&character.to_le_bytes());
            }
        }
        bytes[1076..1080].copy_from_slice(&1_u32.to_le_bytes());
        bytes[1080..1084].copy_from_slice(&2124_u32.to_le_bytes());
        bytes[2116..2120].copy_from_slice(&0xfffafffa_u32.to_le_bytes());
        bytes
    }

    fn make_resolved(engine: FlashEngine, dynamic: bool) -> ResolvedFirmware {
        ResolvedFirmware {
            input_path: "demo".into(),
            normalized_path: PathBuf::from("demo"),
            is_remote: false,
            is_archive: false,
            engine: Some(engine),
            selected_file: Some("demo".into()),
            summary: None,
            package_product: Some("DemoProduct".into()),
            package_chip: Some("MT6768".into()),
            candidates: Vec::new(),
            da_path: None,
            auth_path: None,
            partitions: if engine == FlashEngine::Fastboot {
                vec![FastbootImage {
                    partition: if dynamic { "system" } else { "boot" }.into(),
                    file_name: if dynamic { "system.img" } else { "boot.img" }.into(),
                    relative_path: if dynamic { "system.img" } else { "boot.img" }.into(),
                }]
            } else {
                Vec::new()
            },
            engine_available: true,
            engine_hint: None,
            needs_staging: false,
        }
    }

    #[test]
    fn resolves_pac_file_directory_zip_and_ambiguous_folder() {
        let base = std::env::temp_dir().join(format!("spm-resolve-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let pac = base.join("single.pac");
        fs::write(&pac, create_test_pac_bytes()).unwrap();
        let resolved = resolve_version(pac.to_str().unwrap(), None, None).unwrap();
        assert_eq!(resolved.engine, Some(FlashEngine::Unisoc));
        assert_eq!(resolved.package_product.as_deref(), Some("DemoProduct"));

        let zip_path = base.join("bundle.zip");
        {
            let file = File::create(&zip_path).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            writer
                .start_file(
                    "firmware/release.pac",
                    zip::write::SimpleFileOptions::default(),
                )
                .unwrap();
            writer.write_all(&create_test_pac_bytes()).unwrap();
            writer.finish().unwrap();
        }
        let zip_resolved = resolve_version(zip_path.to_str().unwrap(), None, None).unwrap();
        assert_eq!(zip_resolved.engine, Some(FlashEngine::Unisoc));
        assert!(zip_resolved.is_archive);
        assert!(zip_resolved.needs_staging);

        let multi = base.join("multi");
        fs::create_dir_all(&multi).unwrap();
        fs::write(multi.join("user.pac"), create_test_pac_bytes()).unwrap();
        fs::write(multi.join("userdebug.pac"), create_test_pac_bytes()).unwrap();
        let amb = resolve_version(multi.to_str().unwrap(), None, None).unwrap();
        assert_eq!(amb.engine, None);
        assert_eq!(amb.candidates.len(), 2);

        let picked = resolve_version(multi.to_str().unwrap(), Some("userdebug.pac"), None).unwrap();
        assert_eq!(picked.engine, Some(FlashEngine::Unisoc));
        assert_eq!(picked.selected_file.as_deref(), Some("userdebug.pac"));

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn rejects_empty_and_truncated_firmware_and_missing_scatter_images() {
        let base = std::env::temp_dir().join(format!("spm-edge-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let empty_pac = base.join("empty.pac");
        fs::write(&empty_pac, b"").unwrap();
        assert!(resolve_version(empty_pac.to_str().unwrap(), None, None).is_err());

        let short_pac = base.join("short.pac");
        fs::write(&short_pac, b"BP_R1").unwrap();
        assert!(
            resolve_version(short_pac.to_str().unwrap(), None, None)
                .unwrap_err()
                .contains("truncated")
        );

        let scatter = base.join("MT6768_Android_scatter.txt");
        fs::write(
            &scatter,
            "- partition_index: SYS0\n  partition_name: boot\n  file_name: boot.img\n  is_download: true\n",
        )
        .unwrap();
        assert!(validate_scatter_images(&scatter).is_err());
        fs::write(base.join("boot.img"), b"boot-data").unwrap();
        assert!(validate_scatter_images(&scatter).is_ok());

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn resolves_mtk_scatter_and_fastboot_bundles() {
        let base = std::env::temp_dir().join(format!("spm-resolve-mtk-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let mtk = base.join("mtk");
        fs::create_dir_all(&mtk).unwrap();
        fs::write(
            mtk.join("MT6768_Android_scatter.txt"),
            "- general: MTK_PLATFORM_CFG\n  platform: MT6768\n  storage: EMMC\n- partition_index: SYS0\n  partition_name: boot\n",
        )
        .unwrap();
        fs::write(mtk.join("MTK_AllInOne_DA.bin"), b"da").unwrap();
        let mtk_res = resolve_version(mtk.to_str().unwrap(), None, None).unwrap();
        assert_eq!(mtk_res.engine, Some(FlashEngine::MtkV5));
        assert_eq!(mtk_res.package_chip.as_deref(), Some("MT6768"));
        assert!(mtk_res.da_path.is_some());

        let fb = base.join("fb");
        fs::create_dir_all(&fb).unwrap();
        fs::write(fb.join("boot.img"), b"boot").unwrap();
        fs::write(fb.join("vendor_boot.img"), b"vboot").unwrap();
        let fb_res = resolve_version(fb.to_str().unwrap(), None, None).unwrap();
        assert_eq!(fb_res.engine, Some(FlashEngine::Fastboot));
        assert_eq!(fb_res.partitions.len(), 2);

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn zip_extraction_rejects_path_traversal() {
        let base = std::env::temp_dir().join(format!("spm-zip-safe-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let evil_zip = base.join("evil.zip");
        {
            let file = File::create(&evil_zip).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            writer
                .start_file("../escape.txt", zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"bad").unwrap();
            writer.finish().unwrap();
        }
        assert!(extract_zip_safely(&evil_zip, &base.join("out")).is_err());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn rewrites_v6_port_and_parses_pnputil_ports() {
        let xml = r#"<cflashtool-config><general><connect-args com_port_name="COM3"/></general><commands><WRITE-PARTITIONS><source-file file_type="LOCAL_FILE" file_name="x"/></WRITE-PARTITIONS></commands></cflashtool-config>"#;
        let rewritten = rewrite_v6_port(xml, "COM12").unwrap();
        assert!(rewritten.contains(r#"com_port_name="COM12""#));

        let pnputil_sample = "
Instance ID:                USB\\VID_1782&PID_4D00\\1234
Device Description:         SPRD U2S Diag (COM5)
Class Name:                 Ports

Instance ID:                USB\\VID_0E8D&PID_2000\\5678
Device Description:         MediaTek PreLoader USB VCOM (Android) (COM7)
Class Name:                 Ports
";
        let ports = parse_pnputil_ports(pnputil_sample);
        assert_eq!(ports.len(), 2);
        assert_eq!(ports[0].port, 5);
        assert_eq!(ports[0].vendor_hint.as_deref(), Some("unisoc"));
        assert_eq!(ports[1].port, 7);
        assert_eq!(ports[1].vendor_hint.as_deref(), Some("mtk"));
    }

    #[test]
    fn recommends_matching_device_and_surfaces_unauthorized_and_multiple_devices() {
        let unisoc_fw = make_resolved(FlashEngine::Unisoc, false);
        let discovery = score_and_rank_targets(
            Some(&unisoc_fw),
            vec![
                RawTarget::Adb {
                    serial: "MTK001".into(),
                    state: "device".into(),
                    model: Some("MtkPhone".into()),
                    product: None,
                    device: None,
                    soc_vendor: Some(soc::MEDIATEK.into()),
                    soc_model: Some("MT6768".into()),
                },
                RawTarget::Adb {
                    serial: "UNAUTH01".into(),
                    state: "unauthorized".into(),
                    model: None,
                    product: None,
                    device: None,
                    soc_vendor: None,
                    soc_model: None,
                },
                RawTarget::Adb {
                    serial: "UNI001".into(),
                    state: "device".into(),
                    model: Some("DemoProduct".into()),
                    product: Some("DemoProduct".into()),
                    device: None,
                    soc_vendor: Some(soc::UNISOC.into()),
                    soc_model: Some("T606".into()),
                },
            ],
        );
        assert_eq!(discovery.recommended_id.as_deref(), Some("adb:UNI001"));
        assert!(!discovery.multiple_matches);
        assert_eq!(
            discovery.targets[0].mode_plan.transition,
            ModeTransition::Automatic
        );
        assert_eq!(
            discovery.targets[1].compatibility,
            TargetCompatibility::Warning
        );
        assert!(
            discovery.targets[1]
                .mode_plan
                .instruction
                .contains("unauthorized")
        );
        assert_eq!(
            discovery.targets[2].compatibility,
            TargetCompatibility::Incompatible
        );

        let multi = score_and_rank_targets(
            Some(&unisoc_fw),
            vec![
                RawTarget::Adb {
                    serial: "UNI001".into(),
                    state: "device".into(),
                    model: None,
                    product: None,
                    device: None,
                    soc_vendor: Some(soc::UNISOC.into()),
                    soc_model: None,
                },
                RawTarget::Adb {
                    serial: "UNI002".into(),
                    state: "device".into(),
                    model: None,
                    product: None,
                    device: None,
                    soc_vendor: Some(soc::UNISOC.into()),
                    soc_model: None,
                },
            ],
        );
        assert!(multi.multiple_matches);
    }

    #[test]
    fn scores_mtk_and_fastboot_mode_transitions() {
        let mtk_fw = make_resolved(FlashEngine::MtkV5, false);
        let mtk_disc = score_and_rank_targets(
            Some(&mtk_fw),
            vec![
                RawTarget::Adb {
                    serial: "MTK001".into(),
                    state: "device".into(),
                    model: None,
                    product: None,
                    device: None,
                    soc_vendor: Some(soc::MEDIATEK.into()),
                    soc_model: Some("MT6768".into()),
                },
                RawTarget::ComPort(ComPortInfo {
                    port: 7,
                    name: "COM7".into(),
                    description: "MediaTek PreLoader USB VCOM (COM7)".into(),
                    vendor_hint: Some("mtk".into()),
                }),
            ],
        );
        assert_eq!(mtk_disc.recommended_id.as_deref(), Some("com:7"));
        assert_eq!(
            mtk_disc.targets[0].mode_plan.transition,
            ModeTransition::AlreadyReady
        );
        assert_eq!(
            mtk_disc.targets[1].compatibility,
            TargetCompatibility::Recommended
        );
        assert_eq!(
            mtk_disc.targets[1].mode_plan.transition,
            ModeTransition::Automatic
        );

        let fb_fw = make_resolved(FlashEngine::Fastboot, true);
        let fb_disc = score_and_rank_targets(
            Some(&fb_fw),
            vec![
                RawTarget::Fastboot {
                    serial: "FB_LOCKED".into(),
                    product: Some("DemoProduct".into()),
                    unlocked: Some(false),
                    userspace: Some(false),
                },
                RawTarget::Fastboot {
                    serial: "FB_BOOT".into(),
                    product: Some("DemoProduct".into()),
                    unlocked: Some(true),
                    userspace: Some(false),
                },
                RawTarget::Fastboot {
                    serial: "FB_USERSPACE".into(),
                    product: Some("DemoProduct".into()),
                    unlocked: Some(true),
                    userspace: Some(true),
                },
            ],
        );
        assert_eq!(
            fb_disc.recommended_id.as_deref(),
            Some("fastboot:FB_USERSPACE")
        );
        assert_eq!(
            fb_disc.targets[0].mode_plan.transition,
            ModeTransition::AlreadyReady
        );
        assert_eq!(
            fb_disc.targets[1].mode_plan.command_hint.as_deref(),
            Some("fastboot reboot fastboot")
        );
        assert_eq!(
            fb_disc.targets[2].compatibility,
            TargetCompatibility::Incompatible
        );
    }

    #[test]
    fn flash_history_persists_and_caps_at_100_entries() {
        let base = std::env::temp_dir().join(format!("spm-history-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let history_path = base.join("flash-history.json");
        assert!(load_history_from(&history_path).unwrap().is_empty());

        for idx in 0..105 {
            append_history_to(
                &history_path,
                FlashHistoryEntry {
                    id: format!("id-{idx}"),
                    timestamp: "2026-11-30T00:00:00Z".into(),
                    input_path: format!("D:\\fw\\{idx}.pac"),
                    resolved_file: format!("{idx}.pac"),
                    engine: FlashEngine::Unisoc,
                    target_label: "COM5".into(),
                    serial: None,
                    port: Some(5),
                    status: "passed".into(),
                    verified: true,
                    error: None,
                    log_path: None,
                },
            )
            .unwrap();
        }
        let loaded = load_history_from(&history_path).unwrap();
        assert_eq!(loaded.len(), 100);
        assert_eq!(loaded[0].id, "id-104");

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn normalizes_quoted_explorer_paths_file_urls_and_chat_snippets() {
        use crate::flash_core::resolve::normalize_path;

        let quoted = if cfg!(windows) {
            r#""C:\Firmware\V1.2\build.pac""#
        } else {
            r#""/tmp/firmware/V1.2/build.pac""#
        };
        assert!(normalize_path(quoted).is_ok());

        let file_url = if cfg!(windows) {
            "file:///C:/Firmware/V1.2%20Build/build.pac"
        } else {
            "file:///tmp/V1.2%20Build/build.pac"
        };
        assert!(normalize_path(file_url).is_ok());

        let chat = if cfg!(windows) {
            r#"New build ready: "\\nas\Publish\ModelX\build.pac""#
        } else {
            "New build ready: file:///tmp/ModelX/build.pac"
        };
        assert!(normalize_path(chat).is_ok());
    }
}
