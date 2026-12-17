use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceTopologyEvent {
    pub com_ports: Vec<u16>,
    pub adb_devices: Vec<String>,
    pub fastboot_serials: Vec<String>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TopologySnapshot {
    pub com_ports: Vec<u16>,
    pub adb_devices: Vec<String>,
    pub fastboot_serials: Vec<String>,
}

impl TopologySnapshot {
    pub fn diff_changed(&self, previous: &Self) -> bool {
        self != previous
    }

    pub fn into_event(self, timestamp_ms: u64) -> DeviceTopologyEvent {
        DeviceTopologyEvent {
            com_ports: self.com_ports,
            adb_devices: self.adb_devices,
            fastboot_serials: self.fastboot_serials,
            timestamp_ms,
        }
    }
}

pub fn format_adb_topology(raw: &str) -> Vec<String> {
    let mut entries: Vec<String> = spm_selftest::self_test::parse_adb_devices(raw)
        .into_iter()
        .map(|device| format!("{}:{}", device.serial, device.state))
        .collect();
    entries.sort();
    entries.dedup();
    entries
}

pub fn format_fastboot_topology(raw: &str) -> Vec<String> {
    let mut serials = spm_selftest::device_probe::parse_fastboot_devices(raw);
    serials.sort();
    serials.dedup();
    serials
}

async fn run_quick_command(program: &Path, args: &[&OsStr]) -> Option<String> {
    let mut command = spm_selftest::cmd_util::hidden_tokio_command(program);
    command.args(args).stdin(Stdio::null()).kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(3), command.output())
        .await
        .ok()?
        .ok()?;
    spm_selftest::cmd_util::format_command_output(&output, "device-watcher").ok()
}

struct ToolPathCache {
    adb: Option<PathBuf>,
    fastboot: Option<PathBuf>,
    refreshed_at: Option<Instant>,
}

impl ToolPathCache {
    fn new() -> Self {
        Self {
            adb: None,
            fastboot: None,
            refreshed_at: None,
        }
    }

    async fn refresh_if_needed(&mut self) {
        let stale = self
            .refreshed_at
            .is_none_or(|instant| instant.elapsed() >= Duration::from_secs(30));
        if !stale && self.adb.is_some() && self.fastboot.is_some() {
            return;
        }
        let (adb, fastboot) = tokio::task::spawn_blocking(|| {
            (
                spm_selftest::flash_core::resolve::resolve_adb(),
                spm_selftest::flash_core::resolve::resolve_fastboot().ok(),
            )
        })
        .await
        .unwrap_or((None, None));
        self.adb = adb;
        self.fastboot = fastboot;
        self.refreshed_at = Some(Instant::now());
    }
}

const ADB_TCP_TIMEOUT: Duration = Duration::from_millis(300);
const ADB_TCP_MAX_PAYLOAD: usize = 256 * 1024;
const ADB_CLI_FALLBACK_COOLDOWN: Duration = Duration::from_secs(30);

async fn query_adb_devices_tcp(port: u16) -> Option<String> {
    let mut stream = tokio::time::timeout(ADB_TCP_TIMEOUT, TcpStream::connect(("127.0.0.1", port)))
        .await
        .ok()?
        .ok()?;
    tokio::time::timeout(ADB_TCP_TIMEOUT, stream.write_all(b"000chost:devices"))
        .await
        .ok()?
        .ok()?;
    let mut status = [0u8; 4];
    tokio::time::timeout(ADB_TCP_TIMEOUT, stream.read_exact(&mut status))
        .await
        .ok()?
        .ok()?;
    if &status != b"OKAY" {
        return None;
    }
    let mut len_hex = [0u8; 4];
    tokio::time::timeout(ADB_TCP_TIMEOUT, stream.read_exact(&mut len_hex))
        .await
        .ok()?
        .ok()?;
    let len_str = std::str::from_utf8(&len_hex).ok()?;
    let payload_len = usize::from_str_radix(len_str, 16).ok()?;
    if payload_len > ADB_TCP_MAX_PAYLOAD {
        return None;
    }
    let mut buf = vec![0u8; payload_len];
    if payload_len > 0 {
        tokio::time::timeout(ADB_TCP_TIMEOUT, stream.read_exact(&mut buf))
            .await
            .ok()?
            .ok()?;
    }
    let body = String::from_utf8(buf).ok()?;
    Some(format!("List of devices attached\n{body}"))
}

async fn poll_adb_devices(
    adb: Option<&Path>,
    last_cli_fallback: &mut Option<Instant>,
) -> Option<Vec<String>> {
    if let Some(port) = spm_selftest::self_test::local_adb_server_port() {
        if let Some(raw) = query_adb_devices_tcp(port).await {
            *last_cli_fallback = None;
            return Some(format_adb_topology(&raw));
        }
        if last_cli_fallback.is_some_and(|instant| instant.elapsed() < ADB_CLI_FALLBACK_COOLDOWN) {
            return None;
        }
        *last_cli_fallback = Some(Instant::now());
    }
    let raw = run_quick_command(adb?, &[OsStr::new("devices")]).await?;
    Some(format_adb_topology(&raw))
}

fn adb_snapshot(result: Option<Vec<String>>, previous: Option<&TopologySnapshot>) -> Vec<String> {
    result.unwrap_or_else(|| previous.map(|p| p.adb_devices.clone()).unwrap_or_default())
}

async fn poll_fastboot_serials(fastboot: Option<&Path>) -> Vec<String> {
    let Some(fastboot) = fastboot else {
        return Vec::new();
    };
    let Some(raw) = run_quick_command(fastboot, &[OsStr::new("devices")]).await else {
        return Vec::new();
    };
    format_fastboot_topology(&raw)
}

fn is_main_window_inactive(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let hidden = matches!(window.is_visible(), Ok(false));
    let minimized = matches!(window.is_minimized(), Ok(true));
    let unfocused = matches!(window.is_focused(), Ok(false));
    hidden || minimized || unfocused
}

fn current_timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut last_snapshot: Option<TopologySnapshot> = None;
        let mut last_adb_poll: Option<Instant> = None;
        let mut last_fastboot_poll: Option<Instant> = None;
        let mut last_adb_cli_fallback: Option<Instant> = None;
        let mut tool_paths = ToolPathCache::new();

        loop {
            let low_perf = spm_selftest::host_perf::is_low_perf_or_hdd_host();
            let inactive = is_main_window_inactive(&app);
            let com_interval = if inactive {
                Duration::from_millis(6000)
            } else if low_perf {
                Duration::from_millis(2000)
            } else {
                Duration::from_millis(600)
            };
            let adb_interval = if inactive {
                Duration::from_millis(6000)
            } else if low_perf {
                Duration::from_millis(4000)
            } else {
                Duration::from_millis(1600)
            };
            let fastboot_interval = if inactive {
                Duration::from_millis(15000)
            } else if low_perf {
                Duration::from_millis(10000)
            } else {
                Duration::from_millis(6000)
            };

            tokio::time::sleep(com_interval).await;

            let Ok(guard) = crate::flashing::FLASH.try_lock() else {
                continue;
            };
            drop(guard);

            let com_ports =
                tokio::task::spawn_blocking(spm_selftest::flash_core::ports::list_com_port_numbers)
                    .await
                    .unwrap_or_default();
            let com_changed = last_snapshot
                .as_ref()
                .is_some_and(|previous| previous.com_ports != com_ports);
            let should_poll_adb = last_adb_poll
                .is_none_or(|instant| instant.elapsed() >= adb_interval)
                || com_changed;
            let should_poll_fastboot = last_fastboot_poll
                .is_none_or(|instant| instant.elapsed() >= fastboot_interval)
                || com_changed;

            if should_poll_adb || should_poll_fastboot {
                tool_paths.refresh_if_needed().await;
            }

            let poll = if should_poll_adb {
                last_adb_poll = Some(Instant::now());
                poll_adb_devices(tool_paths.adb.as_deref(), &mut last_adb_cli_fallback).await
            } else {
                None
            };
            let adb_devices = adb_snapshot(poll, last_snapshot.as_ref());

            let adb_changed = last_snapshot
                .as_ref()
                .is_some_and(|previous| previous.adb_devices != adb_devices);

            let fastboot_serials = if should_poll_fastboot || adb_changed {
                last_fastboot_poll = Some(Instant::now());
                poll_fastboot_serials(tool_paths.fastboot.as_deref()).await
            } else {
                last_snapshot
                    .as_ref()
                    .map(|previous| previous.fastboot_serials.clone())
                    .unwrap_or_default()
            };

            let current = TopologySnapshot {
                com_ports,
                adb_devices,
                fastboot_serials,
            };

            if let Some(previous) = &last_snapshot
                && current.diff_changed(previous)
            {
                let payload = current.clone().into_event(current_timestamp_ms());
                let _ = app.emit("device-topology-changed", payload);
            }

            last_snapshot = Some(current);
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn failed_or_deferred_poll_preserves_devices_until_confirmed_empty() {
        let previous = TopologySnapshot {
            adb_devices: vec!["demo:device".into()],
            ..Default::default()
        };
        assert_eq!(
            super::adb_snapshot(None, Some(&previous)),
            previous.adb_devices
        );
        assert!(super::adb_snapshot(Some(vec![]), Some(&previous)).is_empty());
    }

    use super::{
        DeviceTopologyEvent, TopologySnapshot, format_adb_topology, format_fastboot_topology,
    };

    #[test]
    fn topology_snapshot_diff_detects_all_transport_changes() {
        let base = TopologySnapshot {
            com_ports: vec![3, 7],
            adb_devices: vec!["ABC123:device".into()],
            fastboot_serials: vec!["FB01".into()],
        };
        assert!(!base.diff_changed(&base.clone()));

        let mut com_changed = base.clone();
        com_changed.com_ports.push(12);
        assert!(com_changed.diff_changed(&base));

        let mut adb_changed = base.clone();
        adb_changed.adb_devices = vec!["ABC123:unauthorized".into()];
        assert!(adb_changed.diff_changed(&base));

        let mut fb_changed = base.clone();
        fb_changed.fastboot_serials.clear();
        assert!(fb_changed.diff_changed(&base));
    }

    #[test]
    fn formats_sorted_adb_and_fastboot_topology_and_camel_case_payload() {
        let adb_raw = "List of devices attached\nZ99\tunauthorized\nA01\tdevice\nA01\tdevice\n";
        assert_eq!(
            format_adb_topology(adb_raw),
            vec!["A01:device".to_owned(), "Z99:unauthorized".to_owned()]
        );

        let fb_raw = "FB_B\tfastboot\nFB_A\tfastboot\nFB_A\tfastboot\n";
        assert_eq!(
            format_fastboot_topology(fb_raw),
            vec!["FB_A".to_owned(), "FB_B".to_owned()]
        );

        let event: DeviceTopologyEvent = TopologySnapshot {
            com_ports: vec![5],
            adb_devices: vec!["A01:device".into()],
            fastboot_serials: vec!["FB_A".into()],
        }
        .into_event(1_700_000_000_000);
        let json = serde_json::to_value(&event).unwrap();
        assert_eq!(json["comPorts"], serde_json::json!([5]));
        assert_eq!(json["adbDevices"], serde_json::json!(["A01:device"]));
        assert_eq!(json["fastbootSerials"], serde_json::json!(["FB_A"]));
        assert_eq!(
            json["timestampMs"],
            serde_json::json!(1_700_000_000_000_u64)
        );
    }

    #[tokio::test]
    async fn queries_adb_devices_directly_over_tcp_without_spawning() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut req = [0u8; 16];
            socket.read_exact(&mut req).await.unwrap();
            assert_eq!(&req, b"000chost:devices");
            let body = "Z99\tunauthorized\nA01\tdevice\n";
            let resp = format!("OKAY{:04x}{body}", body.len());
            socket.write_all(resp.as_bytes()).await.unwrap();
        });

        let raw = super::query_adb_devices_tcp(port).await.unwrap();
        server.await.unwrap();
        assert_eq!(
            format_adb_topology(&raw),
            vec!["A01:device".to_owned(), "Z99:unauthorized".to_owned()]
        );
    }
}
