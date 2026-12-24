pub mod archive;
pub mod cache;
pub mod device_cmd;
pub mod execute;
pub mod history;
pub mod logs;
pub mod pac;
pub mod ports;
pub mod resolve;
pub mod staging;
pub mod targets;
pub mod tools;
pub mod types;
pub mod vendor_config;
pub mod vendor_parser;
pub mod vendor_runner;

pub use cache::{
    CacheEntry, CacheLogEvent, CachedFirmwareMatch, FirmwareCacheConfig, FirmwareCacheOverview,
};
pub use execute::{execute_batch, execute_version};
pub use ports::{list_com_ports, parse_dos_com_ports, parse_pnputil_ports};
pub use resolve::{
    extract_zip_safely, resolve_version, rewrite_v6_port, validate_fastboot_images,
    validate_scatter_images,
};
pub use targets::{discover_targets, score_and_rank_targets};
pub use tools::{FlashToolKind, FlashToolsOverview, ToolConfigureResult, ToolScanResult};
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

    #[test]
    fn resolves_and_verifies_bp_r2_pac_headers() {
        let path = std::env::temp_dir().join(format!("spm-core-r2-{}.pac", std::process::id()));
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
        let resolved = resolve_version(path.to_str().unwrap(), None, None).unwrap();
        assert_eq!(resolved.engine, Some(FlashEngine::Unisoc));
        assert_eq!(
            crate::flash_core::resolve::verify_pac_full(&path).unwrap(),
            "DemoR2 · V2.0 · 1 entries"
        );
        fs::remove_file(path).unwrap();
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
            boot_layout: Vec::new(),
            partition_table: Vec::new(),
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
        assert_eq!(
            parse_dos_com_ports("COM3\0COM12\0COM0\0USB#1\0com3\0"),
            vec![3, 12]
        );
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
        assert_eq!(mtk_disc.recommended_id.as_deref(), Some("adb:MTK001"));
        assert_eq!(mtk_disc.targets[0].id, "adb:MTK001");
        assert_eq!(mtk_disc.targets[0].score, 110);
        assert_eq!(
            mtk_disc.targets[0].compatibility,
            TargetCompatibility::Recommended
        );
        assert_eq!(
            mtk_disc.targets[0].mode_plan.transition,
            ModeTransition::Automatic
        );
        assert_eq!(mtk_disc.targets[1].id, "com:7");
        assert_eq!(mtk_disc.targets[1].score, 85);
        assert_eq!(
            mtk_disc.targets[1].compatibility,
            TargetCompatibility::Recommended
        );
        assert_eq!(
            mtk_disc.targets[1].mode_plan.transition,
            ModeTransition::AlreadyReady
        );

        let unisoc_fw = make_resolved(FlashEngine::Unisoc, false);
        let unisoc_disc = score_and_rank_targets(
            Some(&unisoc_fw),
            vec![
                RawTarget::ComPort(ComPortInfo {
                    port: 5,
                    name: "COM5".into(),
                    description: "SPRD U2S Diag (COM5)".into(),
                    vendor_hint: Some("unisoc".into()),
                }),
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
        assert_eq!(unisoc_disc.recommended_id.as_deref(), Some("adb:UNI001"));
        assert_eq!(unisoc_disc.targets[0].id, "adb:UNI001");
        assert_eq!(unisoc_disc.targets[0].score, 110);
        assert_eq!(unisoc_disc.targets[1].id, "com:5");
        assert_eq!(unisoc_disc.targets[1].score, 85);

        let unisoc_com_only = score_and_rank_targets(
            Some(&unisoc_fw),
            vec![RawTarget::ComPort(ComPortInfo {
                port: 5,
                name: "COM5".into(),
                description: "SPRD U2S Diag (COM5)".into(),
                vendor_hint: Some("unisoc".into()),
            })],
        );
        assert_eq!(unisoc_com_only.recommended_id.as_deref(), Some("com:5"));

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
                    schema_version: 1,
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
                    adb_reconnect: None,
                    outcome_kind: None,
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

    #[test]
    fn flash_tools_config_round_trip_and_lnk_parser() {
        use crate::flash_core::tools::{
            FlashToolConfig, FlashToolKind, load_config_from, parse_lnk_bytes, save_config_to,
        };

        let base = std::env::temp_dir().join(format!("spm-tools-cfg-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let cfg_path = base.join("flash-tools.json");

        let mut cfg = FlashToolConfig::default();
        cfg.set(
            FlashToolKind::Unisoc,
            Some(PathBuf::from("D:/Tools/CmdDloader.exe")),
        );
        cfg.set(
            FlashToolKind::MtkV5,
            Some(PathBuf::from("D:/Tools/flash_tool.exe")),
        );
        save_config_to(&cfg_path, &cfg).unwrap();

        let loaded = load_config_from(&cfg_path);
        assert_eq!(loaded, cfg);

        let mut lnk = vec![0_u8; 76];
        lnk[0..4].copy_from_slice(&0x0000_004C_u32.to_le_bytes());
        lnk[20..24].copy_from_slice(&0x0000_0002_u32.to_le_bytes());

        let base_str = b"D:\\Tools\\UNISOC\0";
        let suffix_str = b"Bin\\CmdDloader.exe\0";
        let info_header = 28_u32;
        let local_off = info_header;
        let suffix_off = local_off + base_str.len() as u32;
        let info_size = suffix_off + suffix_str.len() as u32;

        let mut info = vec![0_u8; info_header as usize];
        info[0..4].copy_from_slice(&info_size.to_le_bytes());
        info[4..8].copy_from_slice(&info_header.to_le_bytes());
        info[8..12].copy_from_slice(&0x0000_0001_u32.to_le_bytes());
        info[16..20].copy_from_slice(&local_off.to_le_bytes());
        info[24..28].copy_from_slice(&suffix_off.to_le_bytes());
        lnk.extend_from_slice(&info);
        lnk.extend_from_slice(base_str);
        lnk.extend_from_slice(suffix_str);

        let parsed = parse_lnk_bytes(&lnk).unwrap();
        assert_eq!(
            parsed,
            PathBuf::from("D:\\Tools\\UNISOC").join("Bin\\CmdDloader.exe")
        );

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn normalizes_gui_binaries_and_tool_folders() {
        use crate::flash_core::tools::{FlashToolKind, detect_tools_from_path};

        let base = std::env::temp_dir().join(format!("spm-tools-norm-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);

        let unisoc_bin = base.join("UNISOC download tools").join("Bin");
        fs::create_dir_all(&unisoc_bin).unwrap();
        let gui_unisoc = unisoc_bin.join("ResearchDownload.exe");
        let cli_unisoc = unisoc_bin.join("CmdDloader.exe");
        fs::write(&gui_unisoc, b"gui").unwrap();
        fs::write(&cli_unisoc, b"cli").unwrap();

        let (_, found_gui) = detect_tools_from_path(&gui_unisoc).unwrap();
        assert_eq!(found_gui, vec![(FlashToolKind::Unisoc, cli_unisoc.clone())]);

        let (_, found_dir) = detect_tools_from_path(&base.join("UNISOC download tools")).unwrap();
        assert_eq!(found_dir, vec![(FlashToolKind::Unisoc, cli_unisoc)]);

        let mtk_root = base.join("SP_Flash_Tool_Selector_v1");
        fs::create_dir_all(mtk_root.join("SP_Flash_Tool_V5")).unwrap();
        fs::create_dir_all(mtk_root.join("SP_Flash_Tool_V6")).unwrap();
        let selector = mtk_root.join("FlashToolSelector.exe");
        let v5 = mtk_root.join("SP_Flash_Tool_V5").join("flash_tool.exe");
        let v6 = mtk_root.join("SP_Flash_Tool_V6").join("SPFlashToolV6.exe");
        fs::write(&selector, b"sel").unwrap();
        fs::write(&v5, b"v5").unwrap();
        fs::write(&v6, b"v6").unwrap();

        let (_, found_mtk) = detect_tools_from_path(&selector).unwrap();
        assert_eq!(
            found_mtk,
            vec![(FlashToolKind::MtkV5, v5), (FlashToolKind::MtkV6, v6)]
        );

        let pt = base.join("platform-tools");
        fs::create_dir_all(&pt).unwrap();
        let adb_name = if cfg!(windows) { "adb.exe" } else { "adb" };
        let fb_name = if cfg!(windows) {
            "fastboot.exe"
        } else {
            "fastboot"
        };
        let adb_path = pt.join(adb_name);
        let fb_path = pt.join(fb_name);
        fs::write(&adb_path, b"adb").unwrap();
        fs::write(&fb_path, b"fb").unwrap();

        let (_, found_pt) = detect_tools_from_path(&pt).unwrap();
        assert_eq!(
            found_pt,
            vec![
                (FlashToolKind::Adb, adb_path),
                (FlashToolKind::Fastboot, fb_path),
            ]
        );

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn firmware_cache_commits_hits_evicts_lru_and_logs_jsonl() {
        use crate::flash_core::cache::{
            CacheEntry, FirmwareCacheConfig, commit_entry_in, compute_cache_key, lookup_entry_in,
            prepare_partial_dir_in, read_recent_logs, sweep_stale_entries_in,
        };

        let base = std::env::temp_dir().join(format!("spm-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let key1 = compute_cache_key("download", r"\\nas\Share\build1.zip", 100, 1, 2);
        let key2 = compute_cache_key("download", r"\\nas\Share\build2.zip", 100, 1, 3);
        assert_ne!(key1, key2);
        assert_eq!(
            key1,
            compute_cache_key("download", r"\\NAS\share\build1.zip", 100, 1, 2)
        );

        let config = FirmwareCacheConfig {
            enabled: true,
            cache_dir: Some(base.clone()),
            max_bytes: 150,
            min_free_bytes: 0,
        };

        let partial1 = prepare_partial_dir_in(&base, &key1, 100, &config).unwrap();
        let file1 = partial1.path().join("payload").join("build1.zip");
        fs::write(&file1, vec![1_u8; 100]).unwrap();
        let committed1 = commit_entry_in(
            &base,
            partial1.path(),
            CacheEntry {
                key: key1.clone(),
                kind: "download".into(),
                source_path: r"\\nas\Share\build1.zip".into(),
                file_name: "build1.zip".into(),
                payload_path: file1,
                source_size: 100,
                source_mtime_high: 1,
                source_mtime_low: 2,
                cached_bytes: 100,
                sha256: Some("abc".into()),
                verified: true,
                pinned: false,
                created_at: "2026-11-30T00:00:00Z".into(),
                last_used_at: "2026-11-30T00:00:00Z".into(),
                hits: 0,
            },
            42,
        )
        .unwrap();
        assert!(committed1.payload_path.is_file());

        let hit1 = lookup_entry_in(&base, &key1).unwrap();
        assert_eq!(hit1.hits, 1);

        fs::create_dir_all(base.join("entries").join("stale.partial")).unwrap();
        assert_eq!(sweep_stale_entries_in(&base), 1);

        let partial2 = prepare_partial_dir_in(&base, &key2, 100, &config).unwrap();
        assert!(lookup_entry_in(&base, &key1).is_none());
        let file2 = partial2.path().join("payload").join("build2.zip");
        fs::write(&file2, vec![2_u8; 100]).unwrap();
        let _ = commit_entry_in(
            &base,
            partial2.path(),
            CacheEntry {
                key: key2.clone(),
                kind: "download".into(),
                source_path: r"\\nas\Share\build2.zip".into(),
                file_name: "build2.zip".into(),
                payload_path: file2,
                source_size: 100,
                source_mtime_high: 1,
                source_mtime_low: 3,
                cached_bytes: 100,
                sha256: Some("def".into()),
                verified: true,
                pinned: true,
                created_at: "2026-11-30T00:01:00Z".into(),
                last_used_at: "2026-11-30T00:01:00Z".into(),
                hits: 0,
            },
            15,
        )
        .unwrap();

        let logs = read_recent_logs(&base, 10);
        assert!(logs.iter().any(|item| item.event == "cache_commit"));
        assert!(logs.iter().any(|item| item.event == "cache_hit"));
        assert!(logs.iter().any(|item| item.event == "evict"));
        assert!(logs.iter().any(|item| item.event == "sweep"));

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn summarizes_research_storage_repartition_and_erase_flags() {
        let ini = b"[Options]\r\nEraseAll=0\r\nRepartition=1\r\n[Selection]\r\nUSERDATA=1\r\nERASEMETADATA=1\r\n";
        let en = crate::flash_core::resolve::summarize_research_storage(ini, false);
        assert!(en.contains("EraseAll=0"));
        assert!(en.contains("Repartition=1"));
        assert!(en.contains("USERDATA"));
        assert!(en.contains("ERASEMETADATA"));
        assert!(en.contains("may repartition"));

        let zh = crate::flash_core::resolve::summarize_research_storage(ini, true);
        assert!(zh.contains("EraseAll=0"));
        assert!(zh.contains("Repartition=1"));
        assert!(zh.contains("USERDATA"));
    }

    #[test]
    fn zip_with_invalid_pac_or_scatter_fails_inspection() {
        fn stored_zip(name: &str, payload: &[u8]) -> Vec<u8> {
            let name_bytes = name.as_bytes();
            let mut out = Vec::new();
            out.extend_from_slice(&0x0403_4b50_u32.to_le_bytes());
            out.extend_from_slice(&20_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u32.to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(name_bytes);
            out.extend_from_slice(payload);

            let cd_offset = out.len() as u32;
            out.extend_from_slice(&0x0201_4b50_u32.to_le_bytes());
            out.extend_from_slice(&20_u16.to_le_bytes());
            out.extend_from_slice(&20_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u32.to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u32.to_le_bytes());
            out.extend_from_slice(&0_u32.to_le_bytes());
            out.extend_from_slice(name_bytes);

            let cd_size = (out.len() as u32) - cd_offset;
            out.extend_from_slice(&0x0605_4b50_u32.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&1_u16.to_le_bytes());
            out.extend_from_slice(&1_u16.to_le_bytes());
            out.extend_from_slice(&cd_size.to_le_bytes());
            out.extend_from_slice(&cd_offset.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out
        }

        let dir = std::env::temp_dir().join(format!("spm-bad-zip-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let bad_pac_zip = dir.join("bad-pac.zip");
        fs::write(&bad_pac_zip, stored_zip("broken.pac", b"NOT_A_PAC")).unwrap();
        assert!(resolve_version(bad_pac_zip.to_str().unwrap(), None, None).is_err());

        let bad_scatter_zip = dir.join("bad-scatter.zip");
        fs::write(
            &bad_scatter_zip,
            stored_zip("MT6768_Android_scatter.txt", b"invalid"),
        )
        .unwrap();
        assert!(resolve_version(bad_scatter_zip.to_str().unwrap(), None, None).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn v6_reboot_synthesizes_and_validates_schema_attributes() {
        let path = std::env::temp_dir().join(format!("spm-core-v6-{}.xml", std::process::id()));
        let source = quick_xml::escape::escape(path.to_string_lossy()).into_owned();
        let base = format!(
            r#"<cflashtool-config><general><connect-args com_port_name="COM5"/></general><commands><WRITE-PARTITIONS><source-file file_type="LOCAL_FILE" file_name="{source}"/><flash_list><pt name="boot"/></flash_list></WRITE-PARTITIONS></commands></cflashtool-config>"#
        );
        fs::write(&path, &base).unwrap();

        let synthesized = resolve::v6_reboot(&base, true).unwrap();
        assert!(synthesized.contains(r#"<REBOOT version="1.0" action="WARM-RESET"/>"#));
        assert!(resolve::validate_v6(&synthesized, "COM5").is_ok());

        let custom = base.replace(
            "</commands>",
            r#"<REBOOT version="2.0" action="COLD-RESET"/></commands>"#,
        );
        let preserved = resolve::v6_reboot(&custom, true).unwrap();
        assert!(preserved.contains(r#"<REBOOT version="2.0" action="COLD-RESET"/>"#));
        assert!(resolve::validate_v6(&preserved, "COM5").is_ok());

        let stripped = resolve::v6_reboot(&custom, false).unwrap();
        assert_eq!(stripped, base);
        assert!(resolve::validate_v6(&stripped, "COM5").is_ok());

        let bare_reboot = base.replace("</commands>", "<REBOOT/></commands>");
        assert!(resolve::validate_v6(&bare_reboot, "COM5").is_err());
        let lowercase_action = base.replace(
            "</commands>",
            r#"<REBOOT version="1.0" action="warm-reset"/></commands>"#,
        );
        assert!(resolve::validate_v6(&lowercase_action, "COM5").is_err());
        let bad_version = base.replace(
            "</commands>",
            r#"<REBOOT version="abc" action="WARM-RESET"/></commands>"#,
        );
        assert!(resolve::validate_v6(&bad_version, "COM5").is_err());

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn com_port_selection_rejects_ambiguous_ports_and_reports_unresolved_handoff() {
        let port = |num: u16, hint: &str| ComPortInfo {
            port: num,
            name: format!("COM{num}"),
            description: format!("Demo {hint} Port (COM{num})"),
            vendor_hint: Some(hint.to_owned()),
        };

        let single = vec![port(11, "unisoc")];
        assert_eq!(
            ports::select_com_port_candidate(FlashEngine::Unisoc, &single, &[], false)
                .unwrap()
                .unwrap()
                .port,
            11
        );

        let multiple = vec![port(11, "unisoc"), port(12, "unisoc")];
        let err = ports::select_com_port_candidate(FlashEngine::Unisoc, &multiple, &[], false)
            .unwrap_err();
        assert!(err.contains("COM11") && err.contains("COM12"));

        let baseline = vec![port(11, "mtk")];
        let after_reboot_ambiguous = vec![port(11, "mtk"), port(14, "mtk"), port(15, "mtk")];
        let new_err = ports::select_com_port_candidate(
            FlashEngine::MtkV6,
            &after_reboot_ambiguous,
            &baseline,
            true,
        )
        .unwrap_err();
        assert!(new_err.contains("COM14") && new_err.contains("COM15"));

        let single_new = vec![port(11, "mtk"), port(14, "mtk")];
        assert_eq!(
            ports::select_com_port_candidate(FlashEngine::MtkV6, &single_new, &baseline, true)
                .unwrap()
                .unwrap()
                .port,
            14
        );

        let reused_only = vec![port(11, "mtk")];
        assert!(
            ports::select_com_port_candidate(FlashEngine::MtkV6, &reused_only, &baseline, true)
                .unwrap()
                .is_none()
        );
        let timeout_msg = ports::com_port_timeout_error(
            FlashEngine::MtkV6,
            &reused_only,
            &baseline,
            true,
            std::time::Duration::from_secs(60),
        );
        assert!(timeout_msg.contains("Unresolved download COM port handoff"));
        assert!(timeout_msg.contains("COM11"));
    }

    #[test]
    fn v5_option_ini_sets_and_restores_auto_reboot() {
        let initial = b"[General]\r\nShowWelcome=false\r\n[Download]\r\nAutoRebootAfterDL=false\r\nBaudRate=921600\r\n";
        let enabled = resolve::update_v5_option_ini(initial, true);
        assert_eq!(
            enabled,
            b"[General]\r\nShowWelcome=false\r\n[Download]\r\nAutoRebootAfterDL=true\r\nBaudRate=921600\r\n"
        );
        let disabled = resolve::update_v5_option_ini(&enabled, false);
        assert_eq!(disabled, initial);

        let without_key = b"[Download]\r\nBaudRate=921600\r\n";
        let inserted = resolve::update_v5_option_ini(without_key, true);
        assert_eq!(
            inserted,
            b"[Download]\r\nAutoRebootAfterDL=true\r\nBaudRate=921600\r\n"
        );

        let dir = std::env::temp_dir().join(format!("spm-v5-option-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("flash_tool.exe");
        fs::write(&exe, b"").unwrap();
        let option_ini = dir.join("option.ini");

        fs::write(&option_ini, initial).unwrap();
        {
            let _guard = resolve::V5OptionIniGuard::apply(&exe, true).unwrap();
            let active = fs::read_to_string(&option_ini).unwrap();
            assert!(active.contains("AutoRebootAfterDL=true"));
        }
        assert_eq!(fs::read(&option_ini).unwrap(), initial);

        fs::remove_file(&option_ini).unwrap();
        {
            let _guard = resolve::V5OptionIniGuard::apply(&exe, true).unwrap();
            let active = fs::read_to_string(&option_ini).unwrap();
            assert!(active.contains("[Download]\r\nAutoRebootAfterDL=true"));
        }
        assert!(!option_ini.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn v6_effective_reboot_action_and_mtk_storage_summaries_work() {
        let base = r#"<cflashtool-config><general><connect-args com_port_name="COM5"/></general><commands><WRITE-PARTITIONS><source-file file_type="LOCAL_FILE" file_name="C:\fw\flash.xml"/><flash_list><pt name="boot"/><pt name="userdata"/></flash_list></WRITE-PARTITIONS></commands></cflashtool-config>"#;
        assert_eq!(
            resolve::v6_effective_reboot_action(base, true).as_deref(),
            Some("WARM-RESET")
        );
        assert_eq!(resolve::v6_effective_reboot_action(base, false), None);

        let disconnect_xml = base.replace(
            "</commands>",
            r#"<REBOOT version="1.0" action="DISCONNECT"/></commands>"#,
        );
        assert_eq!(
            resolve::v6_effective_reboot_action(&disconnect_xml, true).as_deref(),
            Some("DISCONNECT")
        );

        let v6_with_userdata = resolve::summarize_v6_xml_storage(base, false);
        assert!(v6_with_userdata.contains("userdata"));
        let v6_no_userdata =
            resolve::summarize_v6_xml_storage(&base.replace(r#"<pt name="userdata"/>"#, ""), false);
        assert!(v6_no_userdata.contains("does not list userdata/metadata"));
        let v6_empty_list = resolve::summarize_v6_xml_storage(
            r#"<cflashtool-config><commands><WRITE-PARTITIONS/></commands></cflashtool-config>"#,
            false,
        );
        assert!(v6_empty_list.contains("flash-xml"));

        let scatter_with_userdata = "- partition_index: SYS1\n  partition_name: userdata\n  file_name: userdata.img\n  is_download: true\n";
        assert!(
            resolve::summarize_v5_scatter_storage(scatter_with_userdata, false)
                .contains("userdata")
        );
        let scatter_without_userdata = "- partition_index: SYS1\n  partition_name: userdata\n  file_name: userdata.img\n  is_download: false\n";
        assert!(
            resolve::summarize_v5_scatter_storage(scatter_without_userdata, false)
                .contains("does not enable userdata/metadata")
        );
    }

    #[test]
    fn mtk_v6_flash_mode_package_resolves_and_builds_valid_console_xml() {
        let base = std::env::temp_dir().join(format!("spm-v6-flash-mode-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let da_dir = base.join("download_agent");
        fs::create_dir_all(&da_dir).unwrap();
        fs::write(da_dir.join("DA_BR.bin"), b"da").unwrap();
        fs::write(base.join("boot.img"), b"boot").unwrap();
        fs::write(base.join("userdata.img"), b"userdata").unwrap();
        fs::write(
            base.join("MT6835_Android_scatter.txt"),
            "- general: MTK_PLATFORM_CFG\n  info:\n    - config_version: V2.2.0\n      platform: MT6835\n      project: P6720SKA17\n- storage_type: EMMC\n  description:\n    - general: MTK_STORAGE_CFG\n      info:\n        - storage: EMMC\n  - partition_index: SYS0\n    partition_name: boot_a\n    file_name: boot.img\n    is_download: true\n",
        )
        .unwrap();
        fs::write(
            base.join("MT6835_Android_scatter.xml"),
            r#"<?xml version="1.0" encoding="utf-8"?>
<root>
  <general name="MTK_PLATFORM_CFG">
    <config_version name="V2.2.0">
      <platform>MT6835</platform>
      <project>P6720SKA17</project>
    </config_version>
  </general>
  <storage_type name="EMMC">
    <partition_index name="SYS0">
      <partition_name>boot_a</partition_name>
      <file_name>boot.img</file_name>
      <is_download>true</is_download>
      <region>EMMC_USER</region>
    </partition_index>
    <partition_index name="SYS1">
      <partition_name>userdata</partition_name>
      <file_name>userdata.img</file_name>
      <is_download>true</is_download>
      <region>EMMC_USER</region>
    </partition_index>
  </storage_type>
</root>"#,
        )
        .unwrap();
        let flash_xml_path = da_dir.join("flash.xml");
        let flash_xml_text = r#"<?xml version="1.0" encoding="UTF-8" ?>
<flash-mode>
  <project>P6720SKA17</project>
  <dagent>DA_BR.bin</dagent>
  <scatter>../MT6835_Android_scatter.xml</scatter>
</flash-mode>"#;
        fs::write(&flash_xml_path, flash_xml_text).unwrap();

        let resolved = resolve::resolve_version(&base.to_string_lossy(), None, None).unwrap();
        assert_eq!(resolved.engine, Some(FlashEngine::MtkV6));
        assert_eq!(
            resolved.selected_file.as_deref(),
            Some("download_agent/flash.xml")
        );
        assert_eq!(resolved.package_chip.as_deref(), Some("MT6835"));
        assert_eq!(resolved.package_product.as_deref(), Some("P6720SKA17"));
        assert_eq!(resolved.partition_table.len(), 2);

        let v2_err = resolve::resolve_version(
            &base.join("MT6835_Android_scatter.txt").to_string_lossy(),
            None,
            None,
        )
        .unwrap_err();
        assert!(v2_err.contains("SP Flash Tool V6"));

        let log_dir = base.join("v6-logs");
        fs::create_dir_all(&log_dir).unwrap();
        let console = resolve::build_v6_console_config_from_flash_mode(
            &flash_xml_path,
            flash_xml_text,
            &log_dir,
            false,
        )
        .unwrap();
        let with_reboot = resolve::v6_reboot(&console, true).unwrap();
        let with_port = resolve::rewrite_v6_port(&with_reboot, "COM4").unwrap();
        resolve::validate_v6(&with_port, "COM4").unwrap();
        let filtered = resolve::filter_v6_partitions(&with_port, &["boot_a".into()]).unwrap();
        resolve::validate_v6(&filtered, "COM4").unwrap();
        assert!(filtered.contains(r#"<cflashtool-config version="1.0">"#));
        assert!(filtered.contains(r#"conn_stage="2nd DA""#));
        assert!(!filtered.contains(r#"version="2.0""#));
        assert!(filtered.contains(r#"name="boot_a""#));
        assert!(!filtered.contains(r#"name="userdata""#));

        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn scatter_xml_with_dual_storage_types_deduplicates_partitions() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<root>
  <general name="MT6835">
    <storage_type name="EMMC">
      <partition_index name="SYS0">
        <partition_name>boot_a</partition_name>
        <file_name>boot.img</file_name>
        <is_download>true</is_download>
      </partition_index>
      <partition_index name="SYS1">
        <partition_name>super</partition_name>
        <file_name>super.img</file_name>
        <is_download>true</is_download>
      </partition_index>
    </storage_type>
    <storage_type name="UFS">
      <partition_index name="SYS0">
        <partition_name>boot_a</partition_name>
        <file_name>boot.img</file_name>
        <is_download>true</is_download>
      </partition_index>
      <partition_index name="SYS1">
        <partition_name>super</partition_name>
        <file_name>super.img</file_name>
        <is_download>true</is_download>
      </partition_index>
    </storage_type>
  </general>
</root>"#;
        let table = resolve::parse_scatter_xml_partition_table(xml, None);
        let names: Vec<&str> = table.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["boot_a", "super"]);
    }
}
