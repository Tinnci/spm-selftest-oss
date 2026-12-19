use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use spm_selftest::app_log;
use spm_selftest::self_test::storage;
use tauri::{PhysicalPosition, PhysicalSize, Position, Size, WebviewWindow, WindowEvent};

pub const DEFAULT_WIDTH: u32 = 1180;
pub const DEFAULT_HEIGHT: u32 = 820;
pub const MIN_WIDTH: u32 = 760;
pub const MIN_HEIGHT: u32 = 560;
const FALLBACK_MAX_WIDTH: u32 = 7680;
const FALLBACK_MAX_HEIGHT: u32 = 4320;
const MIN_OVERLAP_X: i64 = 120;
const MIN_OVERLAP_Y: i64 = 80;
const SAVE_DEBOUNCE: Duration = Duration::from_millis(400);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            maximized: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub fn window_state_path() -> Result<PathBuf, String> {
    storage::data_file_path("window-state.json")
}

pub fn load_window_state_from_with_warn(
    path: &Path,
    mut warn: impl FnMut(&str),
) -> Option<WindowState> {
    if !std::fs::symlink_metadata(path)
        .ok()
        .is_some_and(|m| m.is_file())
    {
        return None;
    }
    let (state, backup): (WindowState, Option<PathBuf>) =
        storage::load_json_or_backup_default(path);
    if let Some(backup_path) = backup {
        warn(&format!(
            "corrupt_window_state_backed_up path={}",
            backup_path.display()
        ));
        return None;
    }
    Some(state)
}

pub fn save_window_state_to(path: &Path, state: &WindowState) -> Result<(), String> {
    storage::save_json_atomic(path, state)
}

fn overlap_len(a_start: i64, a_len: i64, b_start: i64, b_len: i64) -> i64 {
    let start = a_start.max(b_start);
    let end = (a_start + a_len).min(b_start + b_len);
    (end - start).max(0)
}

pub fn sanitize_window_state(raw: WindowState, monitors: &[MonitorRect]) -> WindowState {
    let (max_w, max_h) = if monitors.is_empty() {
        (FALLBACK_MAX_WIDTH, FALLBACK_MAX_HEIGHT)
    } else {
        let mw = monitors
            .iter()
            .map(|m| m.width)
            .max()
            .unwrap_or(DEFAULT_WIDTH)
            .max(MIN_WIDTH);
        let mh = monitors
            .iter()
            .map(|m| m.height)
            .max()
            .unwrap_or(DEFAULT_HEIGHT)
            .max(MIN_HEIGHT);
        (mw, mh)
    };
    let mut width = raw.width.clamp(MIN_WIDTH, max_w);
    let mut height = raw.height.clamp(MIN_HEIGHT, max_h);
    let (Some(x), Some(y)) = (raw.x, raw.y) else {
        return WindowState {
            x: None,
            y: None,
            width,
            height,
            maximized: raw.maximized,
        };
    };
    if monitors.is_empty() {
        return WindowState {
            x: None,
            y: None,
            width,
            height,
            maximized: raw.maximized,
        };
    }
    let matched = monitors.iter().find(|mon| {
        let ox = overlap_len(
            i64::from(x),
            i64::from(width),
            i64::from(mon.x),
            i64::from(mon.width),
        );
        let oy = overlap_len(
            i64::from(y),
            i64::from(height),
            i64::from(mon.y),
            i64::from(mon.height),
        );
        ox >= MIN_OVERLAP_X.min(i64::from(mon.width))
            && oy >= MIN_OVERLAP_Y.min(i64::from(mon.height))
    });
    let Some(mon) = matched else {
        let primary = monitors[0];
        width = width.min(primary.width.max(MIN_WIDTH));
        height = height.min(primary.height.max(MIN_HEIGHT));
        return WindowState {
            x: None,
            y: None,
            width,
            height,
            maximized: raw.maximized,
        };
    };
    width = width.min(mon.width.max(MIN_WIDTH));
    height = height.min(mon.height.max(MIN_HEIGHT));
    let clamped_y = y.max(mon.y);
    WindowState {
        x: Some(x),
        y: Some(clamped_y),
        width,
        height,
        maximized: raw.maximized,
    }
}

pub fn update_bounds_if_normal(
    current: &mut WindowState,
    pos: Option<(i32, i32)>,
    size: Option<(u32, u32)>,
    maximized: bool,
    minimized: bool,
) -> bool {
    if minimized {
        return false;
    }
    let mut changed = current.maximized != maximized;
    current.maximized = maximized;
    if !maximized {
        if let Some((x, y)) = pos
            && (current.x != Some(x) || current.y != Some(y))
        {
            current.x = Some(x);
            current.y = Some(y);
            changed = true;
        }
        if let Some((width, height)) = size
            && width >= MIN_WIDTH
            && height >= MIN_HEIGHT
            && (current.width != width || current.height != height)
        {
            current.width = width;
            current.height = height;
            changed = true;
        }
    }
    changed
}

#[derive(Default)]
struct SharedState {
    path: Option<PathBuf>,
    current: WindowState,
    dirty: bool,
    flushing: bool,
}

#[derive(Clone, Default)]
pub struct WindowStateTracker {
    inner: Arc<Mutex<SharedState>>,
}

impl WindowStateTracker {
    pub fn restore_and_attach(&self, window: &WebviewWindow) {
        let Ok(path) = window_state_path() else {
            return;
        };
        let monitors: Vec<MonitorRect> = window
            .available_monitors()
            .unwrap_or_default()
            .into_iter()
            .map(|mon| {
                let p = mon.position();
                let s = mon.size();
                MonitorRect {
                    x: p.x,
                    y: p.y,
                    width: s.width,
                    height: s.height,
                }
            })
            .collect();
        let initial = load_window_state_from_with_warn(&path, |msg| {
            app_log::log_event("WARN", "window_state", msg);
        })
        .map(|raw| sanitize_window_state(raw, &monitors))
        .unwrap_or_default();

        let _ = window.set_size(Size::Physical(PhysicalSize::new(
            initial.width,
            initial.height,
        )));
        if let (Some(x), Some(y)) = (initial.x, initial.y) {
            let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
        }
        if initial.maximized {
            let _ = window.maximize();
        }
        if let Ok(mut guard) = self.inner.lock() {
            guard.path = Some(path);
            guard.current = initial;
            guard.dirty = false;
        }

        let tracker = self.clone();
        let win_handle = window.clone();
        window.on_window_event(move |event| match event {
            WindowEvent::Moved(pos) => {
                let maximized = win_handle.is_maximized().unwrap_or(false);
                let minimized = win_handle.is_minimized().unwrap_or(false);
                tracker.record(Some((pos.x, pos.y)), None, maximized, minimized);
            }
            WindowEvent::Resized(size) => {
                let maximized = win_handle.is_maximized().unwrap_or(false);
                let minimized = win_handle.is_minimized().unwrap_or(false);
                tracker.record(None, Some((size.width, size.height)), maximized, minimized);
            }
            WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                tracker.flush();
            }
            _ => {}
        });
    }

    fn record(
        &self,
        pos: Option<(i32, i32)>,
        size: Option<(u32, u32)>,
        maximized: bool,
        minimized: bool,
    ) {
        let should_spawn = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            if guard.path.is_none() {
                return;
            }
            if !update_bounds_if_normal(&mut guard.current, pos, size, maximized, minimized) {
                return;
            }
            guard.dirty = true;
            if guard.flushing {
                false
            } else {
                guard.flushing = true;
                true
            }
        };
        if should_spawn {
            let inner = self.inner.clone();
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(SAVE_DEBOUNCE);
                    let snapshot = {
                        let Ok(mut guard) = inner.lock() else {
                            return;
                        };
                        if !guard.dirty {
                            guard.flushing = false;
                            return;
                        }
                        guard.dirty = false;
                        guard
                            .path
                            .as_ref()
                            .map(|path| (path.clone(), guard.current.clone()))
                    };
                    if let Some((path, state)) = snapshot
                        && let Err(err) = save_window_state_to(&path, &state)
                    {
                        app_log::log_event(
                            "WARN",
                            "window_state",
                            &format!("save_failed error={err}"),
                        );
                    }
                }
            });
        }
    }

    pub fn flush(&self) {
        let snapshot = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            if !guard.dirty {
                return;
            }
            guard.dirty = false;
            guard
                .path
                .as_ref()
                .map(|path| (path.clone(), guard.current.clone()))
        };
        if let Some((path, state)) = snapshot
            && let Err(err) = save_window_state_to(&path, &state)
        {
            app_log::log_event("WARN", "window_state", &format!("flush_failed error={err}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "spm-window-state-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn sanitizes_bounds_against_connected_and_disconnected_monitors() {
        let laptop = [MonitorRect {
            x: 0,
            y: 0,
            width: 1440,
            height: 900,
        }];
        let offscreen = WindowState {
            x: Some(3000),
            y: Some(100),
            width: 2400,
            height: 1600,
            maximized: false,
        };
        let restored = sanitize_window_state(offscreen, &laptop);
        assert_eq!(restored.x, None);
        assert_eq!(restored.y, None);
        assert_eq!(restored.width, 1440);
        assert_eq!(restored.height, 900);

        let undersized = WindowState {
            x: Some(100),
            y: Some(-40),
            width: 200,
            height: 100,
            maximized: false,
        };
        let clamped = sanitize_window_state(undersized, &laptop);
        assert_eq!(clamped.x, Some(100));
        assert_eq!(clamped.y, Some(0));
        assert_eq!(clamped.width, MIN_WIDTH);
        assert_eq!(clamped.height, MIN_HEIGHT);

        let empty_monitors = sanitize_window_state(
            WindowState {
                x: Some(100),
                y: Some(100),
                width: 1200,
                height: 800,
                maximized: true,
            },
            &[],
        );
        assert_eq!(empty_monitors.x, None);
        assert_eq!(empty_monitors.y, None);
        assert!(empty_monitors.maximized);
    }

    #[test]
    fn preserves_normal_bounds_when_maximized_or_minimized() {
        let mut state = WindowState::default();
        assert!(update_bounds_if_normal(
            &mut state,
            Some((120, 80)),
            Some((1280, 760)),
            false,
            false
        ));
        assert!(update_bounds_if_normal(
            &mut state,
            Some((0, 0)),
            Some((1920, 1080)),
            true,
            false
        ));
        assert!(state.maximized);
        assert_eq!(state.x, Some(120));
        assert_eq!(state.y, Some(80));
        assert_eq!(state.width, 1280);
        assert_eq!(state.height, 760);
        assert!(!update_bounds_if_normal(
            &mut state,
            Some((-32000, -32000)),
            Some((160, 28)),
            false,
            true
        ));
        assert_eq!(state.width, 1280);
    }

    #[test]
    fn saves_loads_and_backs_up_corrupt_window_state() {
        let dir = temp_dir("io");
        let path = dir.join("window-state.json");
        let expected = WindowState {
            x: Some(40),
            y: Some(60),
            width: 1200,
            height: 860,
            maximized: true,
        };
        save_window_state_to(&path, &expected).unwrap();
        let mut warnings = Vec::new();
        assert_eq!(
            load_window_state_from_with_warn(&path, |msg| warnings.push(msg.to_owned())),
            Some(expected)
        );
        assert!(warnings.is_empty());

        std::fs::write(&path, b"{corrupt").unwrap();
        assert_eq!(
            load_window_state_from_with_warn(&path, |msg| warnings.push(msg.to_owned())),
            None
        );
        assert_eq!(warnings.len(), 1);
        assert!(!path.exists());
        let backups: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
