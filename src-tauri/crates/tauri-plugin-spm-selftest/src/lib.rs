use std::path::PathBuf;
use std::sync::Arc;

use spm_selftest_core::self_test::{self, AdbResolverFn, StorageConfig};
use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{Manager, Runtime};

mod adb_watcher;
mod commands;
mod dialog_util;

pub use spm_selftest_core::{checks, cmd_util, review, self_test as core, soc};

#[derive(Debug, Clone)]
pub struct OpEvent {
    pub op: &'static str,
    pub elapsed_ms: u64,
    pub error_code: Option<String>,
    pub meta: serde_json::Value,
}

pub type OpHook = Arc<dyn Fn(OpEvent) + Send + Sync>;
pub type WarnHook = Arc<dyn Fn(&'static str, &str) + Send + Sync>;

pub struct PluginState {
    pub(crate) preflight: std::sync::Mutex<Option<Arc<tokio::sync::Notify>>>,
    pub(crate) prescan: std::sync::Mutex<Option<Arc<std::sync::atomic::AtomicBool>>>,
    pub(crate) prescan_gate: Arc<tokio::sync::Semaphore>,
    pub(crate) prescan_seq: Arc<std::sync::atomic::AtomicU64>,
    pub on_op: Option<OpHook>,
    pub on_warn: Option<WarnHook>,
}

impl Default for PluginState {
    fn default() -> Self {
        Self {
            preflight: Default::default(),
            prescan: Default::default(),
            prescan_gate: Arc::new(tokio::sync::Semaphore::new(1)),
            prescan_seq: Arc::new(std::sync::atomic::AtomicU64::new(0)),
            on_op: None,
            on_warn: None,
        }
    }
}

pub struct Builder {
    storage: StorageConfig,
    adb_resolver: Option<AdbResolverFn>,
    on_op: Option<OpHook>,
    on_warn: Option<WarnHook>,
    adb_watcher: bool,
}

impl Default for Builder {
    fn default() -> Self {
        Self {
            storage: StorageConfig::default(),
            adb_resolver: None,
            on_op: None,
            on_warn: None,
            adb_watcher: true,
        }
    }
}

impl Builder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn storage(mut self, config: StorageConfig) -> Self {
        self.storage = config;
        self
    }

    pub fn data_dir(mut self, path: impl Into<PathBuf>) -> Self {
        self.storage.root_override = Some(path.into());
        self
    }

    pub fn legacy_env(mut self, var: impl Into<String>) -> Self {
        self.storage.legacy_env_vars.push(var.into());
        self
    }

    pub fn adb_resolver<F>(mut self, resolver: F) -> Self
    where
        F: Fn(Option<&str>) -> Option<PathBuf> + Send + Sync + 'static,
    {
        self.adb_resolver = Some(Arc::new(resolver));
        self
    }

    pub fn on_op<F>(mut self, hook: F) -> Self
    where
        F: Fn(OpEvent) + Send + Sync + 'static,
    {
        self.on_op = Some(Arc::new(hook));
        self
    }

    pub fn on_warn<F>(mut self, hook: F) -> Self
    where
        F: Fn(&'static str, &str) + Send + Sync + 'static,
    {
        self.on_warn = Some(Arc::new(hook));
        self
    }

    pub fn adb_watcher(mut self, enabled: bool) -> Self {
        self.adb_watcher = enabled;
        self
    }

    pub fn build<R: Runtime>(self) -> TauriPlugin<R> {
        let storage = self.storage;
        let adb_resolver = self.adb_resolver;
        let on_op = self.on_op;
        let on_warn = self.on_warn;
        let adb_watcher = self.adb_watcher;

        PluginBuilder::new("spm-selftest")
            .invoke_handler(tauri::generate_handler![
                commands::self_test_env,
                commands::self_test_adb_restart,
                commands::self_test_wait_device,
                commands::self_test_run,
                commands::self_test_preflight,
                commands::self_test_prescan_release,
                commands::self_test_pick_release,
                commands::self_test_release_directory,
                commands::self_test_validate_release_source,
                commands::self_test_set_release_directory,
                commands::self_test_cancel_preflight,
                commands::self_test_launcher_layout,
                commands::self_test_overlay_lookup,
                commands::self_test_list,
                commands::self_test_get,
                commands::self_test_update_meta,
                commands::self_test_rename,
                commands::self_test_recheck,
                commands::self_test_preview_recheck,
                commands::self_test_preview_recheck_outdated,
                commands::self_test_recheck_outdated,
                commands::self_test_set_baseline_lock,
                commands::self_test_set_compliance_baseline,
                commands::self_test_set_mada_lock_scope,
                commands::self_test_delete,
                commands::self_test_diff,
                commands::self_test_storage,
                commands::self_test_backup_export,
                commands::self_test_backup_import,
                commands::self_test_import_cts_device_info,
                commands::self_test_review_plan,
                commands::self_test_review_status,
                commands::self_test_review_save,
                commands::self_test_export_file,
            ])
            .setup(move |app, _api| {
                self_test::configure_storage(storage);
                if let Some(resolver) = adb_resolver {
                    self_test::set_adb_resolver(resolver);
                }
                if adb_watcher {
                    adb_watcher::start(app.clone());
                }
                app.manage(PluginState {
                    on_op,
                    on_warn,
                    preflight: Default::default(),
                    prescan: Default::default(),
                    prescan_gate: Arc::new(tokio::sync::Semaphore::new(1)),
                    prescan_seq: Arc::new(std::sync::atomic::AtomicU64::new(0)),
                });
                Ok(())
            })
            .build()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new().build()
}
