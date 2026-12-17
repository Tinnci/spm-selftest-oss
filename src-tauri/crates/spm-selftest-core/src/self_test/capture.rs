use super::*;
use std::{path::Path, time::Instant};

pub(super) struct Device<'a> {
    pub adb: &'a Path,
    pub serial: &'a str,
}

impl Device<'_> {
    pub async fn shell(&self, command: &str) -> String {
        run_adb(self.adb, &["-s", self.serial, "shell", command])
            .await
            .unwrap_or_default()
    }

    pub async fn drm(
        &self,
        props: &BTreeMap<String, String>,
    ) -> (WidevineInfo, String, String, String) {
        let (mut media, mut aidl) = tokio::join!(
            self.shell("dumpsys media.drm"),
            self.shell("dumpsys android.hardware.drm.IDrmFactory/widevine"),
        );
        for dump in [&mut media, &mut aidl] {
            if dump.contains("Can't find service") {
                dump.clear();
            }
        }
        let mut info = parse_widevine_details(&media, &aidl, "", props);
        let mut metrics = String::new();
        if info.level.is_empty()
            || info.version.is_empty()
            || info.hdcp_level.is_empty()
            || info.max_hdcp_level.is_empty()
        {
            metrics = self
                .shell("dumpsys media.metrics | grep -iE 'widevine|edef8ba9'")
                .await;
            info.add_metrics(&metrics);
        }
        (info, media, aidl, metrics)
    }
}

pub(super) async fn timed<T>(task: impl Future<Output = T>) -> (T, u64) {
    let start = Instant::now();
    (task.await, start.elapsed().as_millis() as u64)
}

pub(super) fn system_fields(
    snapshot: &HardwareSnapshot,
    fields: &mut BTreeMap<String, String>,
    cdd: &mut BTreeMap<String, String>,
) {
    let value = |key: &str| {
        snapshot
            .active
            .get(key)
            .filter(|read| read.status == "ok")
            .and_then(|read| read.values.first())
            .map(|v| v.trim())
            .filter(|v| !v.is_empty())
    };
    if let Some(kernel) = value("kernel_release") {
        cdd.insert("cdd.kernel.release".into(), kernel.into());
    }
    if let Some(mb) = value("memtotal").and_then(parse_memtotal_mb) {
        cdd.insert("cdd.memory.total_mb".into(), mb);
    }
    if let Some(page_size) = value("page_size").filter(|v| v.chars().all(|c| c.is_ascii_digit())) {
        cdd.insert("cdd.memory.page_size".into(), page_size.into());
        fields.insert("page_size".into(), page_size.into());
    }
    let mode = value("selinux").filter(|m| {
        ["Enforcing", "Permissive", "Disabled"]
            .iter()
            .any(|v| v.eq_ignore_ascii_case(m))
    });
    if let Some(mode) = mode {
        cdd.insert("cdd.security.selinux".into(), mode.into());
    }
    fields.insert("selinux".into(), mode.unwrap_or("(not set)").into());
}
