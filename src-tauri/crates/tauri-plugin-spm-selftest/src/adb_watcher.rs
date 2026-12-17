use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use spm_selftest_core::cmd_util::{format_command_output, hidden_tokio_command};
use spm_selftest_core::self_test::{parse_adb_devices, resolve_adb};
use tauri::{AppHandle, Emitter, Manager, Runtime};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceTopologyEvent {
    pub com_ports: Vec<u16>,
    pub adb_devices: Vec<String>,
    pub fastboot_serials: Vec<String>,
    pub timestamp_ms: u64,
}

pub fn format_adb_topology(raw: &str) -> Vec<String> {
    let mut entries: Vec<String> = parse_adb_devices(raw)
        .into_iter()
        .map(|device| format!("{}:{}", device.serial, device.state))
        .collect();
    entries.sort();
    entries.dedup();
    entries
}

async fn run_quick_command(program: &Path, args: &[&OsStr]) -> Option<String> {
    let mut command = hidden_tokio_command(program);
    command.args(args).stdin(Stdio::null()).kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(3), command.output())
        .await
        .ok()?
        .ok()?;
    format_command_output(&output, "adb-watcher").ok()
}

struct AdbPathCache {
    adb: Option<PathBuf>,
    refreshed_at: Option<Instant>,
}

impl AdbPathCache {
    fn new() -> Self {
        Self {
            adb: None,
            refreshed_at: None,
        }
    }

    async fn resolve(&mut self) -> Option<&Path> {
        let stale = self
            .refreshed_at
            .is_none_or(|instant| instant.elapsed() >= Duration::from_secs(30));
        if stale || self.adb.is_none() {
            self.adb = tokio::task::spawn_blocking(|| resolve_adb(None))
                .await
                .ok()
                .flatten();
            self.refreshed_at = Some(Instant::now());
        }
        self.adb.as_deref()
    }
}

fn is_main_window_inactive<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let hidden = matches!(window.is_visible(), Ok(false));
    let minimized = matches!(window.is_minimized(), Ok(true));
    hidden || minimized
}

fn current_timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub fn start<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        let mut last_adb: Option<Vec<String>> = None;
        let mut cache = AdbPathCache::new();

        loop {
            let interval = if is_main_window_inactive(&app) {
                Duration::from_millis(5000)
            } else {
                Duration::from_millis(1600)
            };
            tokio::time::sleep(interval).await;

            let Some(adb) = cache.resolve().await else {
                continue;
            };
            let Some(raw) = run_quick_command(adb, &[OsStr::new("devices")]).await else {
                continue;
            };
            let adb_devices = format_adb_topology(&raw);

            if let Some(previous) = &last_adb
                && *previous != adb_devices
            {
                let payload = DeviceTopologyEvent {
                    com_ports: Vec::new(),
                    adb_devices: adb_devices.clone(),
                    fastboot_serials: Vec::new(),
                    timestamp_ms: current_timestamp_ms(),
                };
                let _ = app.emit("device-topology-changed", payload);
            }

            last_adb = Some(adb_devices);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{DeviceTopologyEvent, format_adb_topology};

    #[test]
    fn formats_sorted_adb_topology_and_camel_case_payload() {
        let raw = "List of devices attached\nZ99\tunauthorized\nA01\tdevice\nA01\tdevice\n";
        assert_eq!(
            format_adb_topology(raw),
            vec!["A01:device".to_owned(), "Z99:unauthorized".to_owned()]
        );

        assert!(format_adb_topology("List of devices attached\n").is_empty());

        let payload = DeviceTopologyEvent {
            com_ports: vec![],
            adb_devices: vec!["A01:device".to_owned()],
            fastboot_serials: vec![],
            timestamp_ms: 1_700_000_000_000,
        };
        let json = serde_json::to_value(&payload).expect("serialize topology event");
        assert_eq!(json["comPorts"], serde_json::json!([]));
        assert_eq!(json["adbDevices"], serde_json::json!(["A01:device"]));
        assert_eq!(json["fastbootSerials"], serde_json::json!([]));
        assert_eq!(json["timestampMs"], serde_json::json!(1_700_000_000_000u64));
    }
}
