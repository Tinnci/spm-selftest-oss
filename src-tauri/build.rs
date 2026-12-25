fn watch_git_refs() {
    let git_dir = std::path::Path::new("../.git");
    if git_dir.is_dir() {
        for name in ["HEAD", "packed-refs"] {
            let candidate = git_dir.join(name);
            if candidate.is_file() {
                println!("cargo:rerun-if-changed={}", candidate.display());
            }
        }
    } else if git_dir.is_file() {
        println!("cargo:rerun-if-changed={}", git_dir.display());
        if let Ok(content) = std::fs::read_to_string(git_dir) {
            if let Some(raw) = content
                .lines()
                .find_map(|line| line.strip_prefix("gitdir:"))
            {
                let target = std::path::Path::new(raw.trim());
                for name in ["HEAD", "packed-refs"] {
                    let candidate = target.join(name);
                    if candidate.is_file() {
                        println!("cargo:rerun-if-changed={}", candidate.display());
                    }
                }
            }
        }
    }
}

fn emit_git_version() {
    watch_git_refs();
    println!("cargo:rerun-if-env-changed=SELFTEST_GIT_SHA");
    println!("cargo:rerun-if-env-changed=SELFTEST_GIT_REV");
    let run_git = |args: &[&str]| -> Option<String> {
        std::process::Command::new("git")
            .args(args)
            .output()
            .ok()
            .filter(|out| out.status.success())
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let env_non_empty = |key: &str| {
        std::env::var(key)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let sha = env_non_empty("SELFTEST_GIT_SHA")
        .or_else(|| run_git(&["rev-parse", "--short=7", "HEAD"]))
        .or_else(|| {
            std::env::var("GITHUB_SHA")
                .ok()
                .map(|s| s.chars().take(7).collect::<String>())
                .filter(|s| !s.is_empty())
        });
    let rev =
        env_non_empty("SELFTEST_GIT_REV").or_else(|| run_git(&["rev-list", "--count", "HEAD"]));
    let pkg = std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.1.0".into());
    let display = match (&rev, &sha) {
        (Some(r), Some(s)) => format!("{pkg} (r{r} · {s})"),
        (None, Some(s)) => format!("{pkg} ({s})"),
        (Some(r), None) => format!("{pkg} (r{r})"),
        (None, None) => pkg,
    };
    println!(
        "cargo:rustc-env=SELFTEST_GIT_SHA={}",
        sha.unwrap_or_default()
    );
    println!(
        "cargo:rustc-env=SELFTEST_GIT_REV={}",
        rev.unwrap_or_default()
    );
    println!("cargo:rustc-env=SELFTEST_DISPLAY_VERSION={display}");
}

fn emit_embedded_python() {
    println!("cargo:rerun-if-env-changed=SPM_EMBEDDED_PYTHON_ZIP");
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR");
    let dest = std::path::Path::new(&out_dir).join("embedded_python.rs");
    let raw_zip = std::env::var("SPM_EMBEDDED_PYTHON_ZIP")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let contents = match raw_zip.map(std::path::PathBuf::from) {
        Some(path) if path.is_file() => {
            let resolved = match path.canonicalize() {
                Ok(canonical) => canonical,
                Err(err) => {
                    println!(
                        "cargo:warning=Failed to canonicalize SPM_EMBEDDED_PYTHON_ZIP ({}): {err}",
                        path.display()
                    );
                    path
                }
            };
            println!("cargo:rerun-if-changed={}", resolved.display());
            format!(
                "pub const EMBEDDED_PYTHON_ZIP: Option<&[u8]> = Some(include_bytes!({:?}));\npub const EMBEDDED_PYTHON_VERSION: &str = \"3.13.17\";\n",
                resolved.to_string_lossy()
            )
        }
        Some(path) => {
            println!(
                "cargo:warning=SPM_EMBEDDED_PYTHON_ZIP points to missing/non-file path: {}",
                path.display()
            );
            "pub const EMBEDDED_PYTHON_ZIP: Option<&[u8]> = None;\npub const EMBEDDED_PYTHON_VERSION: &str = \"3.13.17\";\n".to_owned()
        }
        None => {
            "pub const EMBEDDED_PYTHON_ZIP: Option<&[u8]> = None;\npub const EMBEDDED_PYTHON_VERSION: &str = \"3.13.17\";\n".to_owned()
        }
    };
    std::fs::write(dest, contents).expect("write embedded_python.rs");
}

fn main() {
    println!("cargo:rerun-if-env-changed=SPM_FIRMWARE_CATALOG_URL");
    println!("cargo:rerun-if-env-changed=SPM_FIRMWARE_PYTHON");
    println!("cargo:rerun-if-env-changed=SPM_FIRMWARE_DOWNLOAD_FOLDERS");
    emit_git_version();
    emit_embedded_python();
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "check_desktop_update",
            "install_desktop_update",
            "app_log_append",
            "app_log_overview",
            "app_log_update_config",
            "app_log_prune_now",
            "app_log_export_bundle",
            "app_crash_marker_get",
            "app_crash_marker_dismiss",
            "smoke_mark_ready",
            "host_perf_profile",
            "flash_tools",
            "launch_flash_vendor",
            "flash_devices",
            "flash_probe",
            "flash_image",
            "flash_adb_devices",
            "flash_adb_vendor",
            "flash_reboot",
            "flash_resolve_version",
            "flash_com_ports",
            "flash_discover_targets",
            "flash_pick_path",
            "flash_history_list",
            "flash_history_clear",
            "flash_tools_overview",
            "add_tool_to_path",
            "pick_platform_tools",
            "flash_tools_scan",
            "flash_tools_configure_path",
            "flash_tools_reset",
            "flash_cache_open_extracted",
            "flash_cache_overview",
            "flash_cache_migrate_short",
            "flash_cache_update_config",
            "flash_cache_pin_entry",
            "flash_cache_delete_entry",
            "flash_cache_clear",
            "flash_cache_find_for_source",
            "flash_cache_touch_entry",
            "flash_enter_download_mode",
            "flash_execute_version",
            "flash_execute_batch",
            "flash_cancel_prepare",
            "flash_abort_active",
            "vendor_flash_engines",
            "vendor_flash_run",
            "check_firmware_source",
            "download_firmware",
            "cancel_firmware_download",
            "flash_route_path",
            "flash_downloader_config_get",
            "flash_downloader_config_save",
            "read_firmware_catalog",
        ]),
    ))
    .expect("Tauri build configuration");
}
