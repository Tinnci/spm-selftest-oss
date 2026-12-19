//! Offline micro-benchmark harness for `spm-selftest-core`.
//!
//! `criterion` and `tracing-chrome` are absent from `src-tauri/Cargo.lock` and
//! the local offline Cargo cache, so this bench uses `std::time::Instant` with
//! warmup + measured iterations and an inline `tracing::Subscriber` (enabled
//! with `--features perf-tracing`) that writes Chrome Trace Event JSON when
//! `SPM_TRACE_OUT=<path>` is set.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use spm_selftest_core::checks;
use spm_selftest_core::review::{Artifacts, ReviewLedger};
use spm_selftest_core::self_test::{
    self, PreflightInput, SelfTestRecord, SelfTestSummary, StorageConfig, compute_diff,
    configure_storage, read_hydrated_index, save_record_internal, self_test_preflight_release,
    self_test_recheck_outdated, self_test_set_mada_lock_scope, summary_of, write_index,
};
use zip::ZipWriter;
use zip::write::SimpleFileOptions;

#[derive(Clone, Copy)]
struct TierSpec {
    name: &'static str,
    records: usize,
    packages: usize,
    features: usize,
    overlays: usize,
    zip_entries: usize,
    perm_xmls: usize,
    kernel_bytes: usize,
    vendor_boot_bytes: usize,
    outdated_records: usize,
    mada_siblings: usize,
}

const SMALL: TierSpec = TierSpec {
    name: "small",
    records: 10,
    packages: 50,
    features: 30,
    overlays: 20,
    zip_entries: 100,
    perm_xmls: 5,
    kernel_bytes: 128 * 1024,
    vendor_boot_bytes: 64 * 1024,
    outdated_records: 2,
    mada_siblings: 3,
};

const MEDIUM: TierSpec = TierSpec {
    name: "medium",
    records: 200,
    packages: 300,
    features: 150,
    overlays: 100,
    zip_entries: 1500,
    perm_xmls: 20,
    kernel_bytes: 2 * 1024 * 1024,
    vendor_boot_bytes: 4 * 1024 * 1024,
    outdated_records: 40,
    mada_siblings: 25,
};

const LARGE: TierSpec = TierSpec {
    name: "large",
    records: 2000,
    packages: 800,
    features: 400,
    overlays: 300,
    zip_entries: 8000,
    perm_xmls: 80,
    kernel_bytes: 8 * 1024 * 1024,
    vendor_boot_bytes: 16 * 1024 * 1024,
    outdated_records: 200,
    mada_siblings: 100,
};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchResult {
    tier: String,
    workload: String,
    runs: usize,
    p50_ms: f64,
    p95_ms: f64,
    p99_ms: f64,
    mean_ms: f64,
    min_ms: f64,
    max_ms: f64,
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() - 1) as f64 * p).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

fn measure(
    tier: &str,
    workload: &str,
    warmup: usize,
    runs: usize,
    mut f: impl FnMut(),
) -> BenchResult {
    for _ in 0..warmup {
        f();
    }
    let mut samples = Vec::with_capacity(runs);
    for _ in 0..runs {
        let start = Instant::now();
        f();
        samples.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    samples.sort_by(|a, b| a.total_cmp(b));
    let mean_ms = samples.iter().sum::<f64>() / samples.len().max(1) as f64;
    BenchResult {
        tier: tier.to_owned(),
        workload: workload.to_owned(),
        runs,
        p50_ms: percentile(&samples, 0.50),
        p95_ms: percentile(&samples, 0.95),
        p99_ms: percentile(&samples, 0.99),
        mean_ms,
        min_ms: *samples.first().unwrap_or(&0.0),
        max_ms: *samples.last().unwrap_or(&0.0),
    }
}

fn read_vm_hwm_kb() -> Option<u64> {
    let status = fs::read_to_string("/proc/self/status").ok()?;
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmHWM:") {
            return rest.split_whitespace().next()?.parse::<u64>().ok();
        }
    }
    None
}

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "spm-perf-bench-{label}-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn make_record(
    id: &str,
    spec: TierSpec,
    model: &str,
    device: &str,
    rules_version: u32,
    variant: usize,
) -> SelfTestRecord {
    let fp = format!("DEMO/{device}/{device}:15/AP3A.240905.015.A2/{variant}:user/release-keys");
    let packages: Vec<String> = (0..spec.packages)
        .map(|i| {
            format!(
                "com.demo.pkg{i:04}{}",
                if i % 25 == variant % 25 { ".alt" } else { "" }
            )
        })
        .collect();
    let features: Vec<String> = (0..spec.features)
        .map(|i| format!("android.hardware.feat{i:03}"))
        .collect();
    let overlay_resources: BTreeMap<String, String> = (0..spec.overlays)
        .map(|i| {
            (
                format!("bool/overlay_{i:03}"),
                if (i + variant).is_multiple_of(7) {
                    "true"
                } else {
                    "false"
                }
                .to_owned(),
            )
        })
        .collect();
    let fields = BTreeMap::from([
        ("model".to_owned(), model.to_owned()),
        ("device".to_owned(), device.to_owned()),
        ("brand".to_owned(), "DEMO".to_owned()),
        ("build".to_owned(), format!("DEMO-B{variant:03}")),
        ("android".to_owned(), "15".to_owned()),
        ("patch".to_owned(), "2026-10-05".to_owned()),
        ("gms".to_owned(), "15_r1".to_owned()),
        ("soc_vendor".to_owned(), "Unisoc".to_owned()),
        ("soc_model".to_owned(), "UMS9230".to_owned()),
        ("fingerprint".to_owned(), fp.clone()),
        ("firstapi".to_owned(), "35".to_owned()),
        ("buildtype".to_owned(), "user".to_owned()),
        ("tags".to_owned(), "release-keys".to_owned()),
        ("kernel".to_owned(), "6.1.58-android14-2-gabc".to_owned()),
    ]);
    let cdd_props = BTreeMap::from([
        ("ro.product.model".to_owned(), model.to_owned()),
        ("ro.product.device".to_owned(), device.to_owned()),
        ("ro.build.fingerprint".to_owned(), fp),
        ("ro.build.type".to_owned(), "user".to_owned()),
        ("ro.product.first_api_level".to_owned(), "35".to_owned()),
        (
            "cdd.kernel.release".to_owned(),
            "6.1.58-android14-2-gabc".to_owned(),
        ),
        ("cdd.apex.count".to_owned(), "32".to_owned()),
    ]);
    let ts_day = 1 + (variant % 28);
    let ts_hour = variant % 24;
    let ts_min = variant % 60;
    SelfTestRecord {
        id: id.to_owned(),
        collected_at: format!("2026-11-{ts_day:02}T{ts_hour:02}:{ts_min:02}:00Z"),
        name: format!("{model}_{id}"),
        serial: format!("SER-{variant:04}"),
        adb_path: String::new(),
        adb_version: "1.0.41".to_owned(),
        note: String::new(),
        test_type: "SMR".to_owned(),
        tags: vec!["bench".to_owned()],
        model_code: format!("CODE-{}", variant % 10),
        ota_version: "OTA1".to_owned(),
        verdict: "pending".to_owned(),
        baseline_id: String::new(),
        locked_baseline: false,
        evaluation_mode: String::new(),
        mada_lock_scope: String::new(),
        build_date_utc: Some(1_760_000_000 + variant as i64 * 3600),
        patch_reference: "2026-11-15".to_owned(),
        patch_valid_days: checks::DEFAULT_PATCH_VALID_DAYS,
        rules_version,
        checks: Vec::new(),
        fields,
        cdd_props,
        drm_facts: Vec::new(),
        drm_sections: Vec::new(),
        packages,
        features,
        launcher_layout: Some(self_test::LauncherLayout {
            collected_at: "2026-11-19T12:00:00Z".to_owned(),
            default_launcher: "com.android.launcher3/.Launcher".to_owned(),
            launcher_package: "com.android.launcher3".to_owned(),
            display_size: "1080x2400".to_owned(),
            display_density: "420".to_owned(),
            grid_columns: 4,
            grid_rows: 5,
            hotseat_count: 4,
            source: "dumpsys".to_owned(),
            items: Vec::new(),
            notes: Vec::new(),
            overlay_resources,
        }),
        preflight: None,
        hardware: None,
        review: ReviewLedger::default(),
        artifacts: Artifacts::default(),
    }
}

fn write_release_fixture(dir: &Path, spec: TierSpec) -> PathBuf {
    fs::create_dir_all(dir).expect("create release dir");
    let fp = "DEMO/DEV1/DEV1:15/AP3A.240905.015.A2/100:user/release-keys";
    let tf_path = dir.join("DEMO-target_files-20261218.zip");
    {
        let mut zip = ZipWriter::new(File::create(&tf_path).expect("create target_files"));
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        let props = format!(
            "ro.product.model=DemoBench\nro.product.device=dev1\nro.product.brand=DEMO\n\
             ro.board.platform=ums9230\nro.build.type=user\nro.build.tags=release-keys\n\
             ro.build.fingerprint={fp}\nro.build.date.utc=1760000000\nro.build.version.release=15\n\
             ro.build.version.security_patch=2026-10-05\nro.product.first_api_level=35\n"
        );
        zip.start_file("SYSTEM/build.prop", opts).unwrap();
        zip.write_all(props.as_bytes()).unwrap();
        zip.start_file("VENDOR/etc/vintf/manifest.xml", opts)
            .unwrap();
        zip.write_all(br#"<manifest version="1.0" type="device" target-level="8"></manifest>"#)
            .unwrap();

        let mut kernel = vec![0u8; spec.kernel_bytes];
        let banner = b"Linux version 6.1.58-android14-2-gabc (build@host)\0";
        let pos = kernel.len().saturating_sub(banner.len() + 64);
        kernel[pos..pos + banner.len()].copy_from_slice(banner);
        zip.start_file("BOOT/kernel", opts).unwrap();
        zip.write_all(&kernel).unwrap();

        for i in 0..spec.perm_xmls {
            let xml = format!(
                "<permissions><feature name=\"android.hardware.bench_{i:03}\"/>\
                 <feature name=\"android.software.bench_{i:03}\"/></permissions>"
            );
            zip.start_file(format!("SYSTEM/etc/permissions/bench_{i:03}.xml"), opts)
                .unwrap();
            zip.write_all(xml.as_bytes()).unwrap();
        }
        for i in 0..spec.zip_entries.saturating_sub(spec.perm_xmls + 3) {
            let name = if i % 4 == 0 {
                format!("SYSTEM/priv-app/App{i:04}/App{i:04}.apk")
            } else if i % 10 == 0 {
                format!("SYSTEM/apex/com.demo.apex{i:04}.apex")
            } else {
                format!("SYSTEM/lib64/libbench_{i:04}.so")
            };
            zip.start_file(name, opts).unwrap();
            zip.write_all(b"stub").unwrap();
        }
        zip.finish().unwrap();
    }

    let ota_path = dir.join("DEMO-ota-20261218.zip");
    {
        let mut zip = ZipWriter::new(File::create(&ota_path).unwrap());
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file("META-INF/com/android/metadata", opts)
            .unwrap();
        zip.write_all(format!("post-build={fp}\npost-timestamp=1760000000\n").as_bytes())
            .unwrap();
        zip.finish().unwrap();
    }

    for fname in [
        "DEMO-user-20261218.zip",
        "DEMO-symbols-20261218.zip",
        "DEMO-vmlinux-20261218.zip",
    ] {
        let mut zip = ZipWriter::new(File::create(dir.join(fname)).unwrap());
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file("entry.txt", opts).unwrap();
        zip.write_all(b"ok").unwrap();
        zip.finish().unwrap();
    }

    let mut vb_rel = vec![0x42u8; spec.vendor_boot_bytes];
    let mut vb_dbg = vec![0x42u8; spec.vendor_boot_bytes];
    if let Some(last) = vb_dbg.last_mut() {
        *last = 0x43;
    }
    vb_rel[0] = 0x56;
    fs::write(dir.join("vendor_boot.img"), &vb_rel).unwrap();
    fs::write(dir.join("vendor_boot-debug.img"), &vb_dbg).unwrap();
    tf_path
}

fn seed_store(
    store: &Path,
    spec: TierSpec,
    cold_index: bool,
) -> (Vec<SelfTestSummary>, String, String) {
    let _ = fs::remove_dir_all(store);
    fs::create_dir_all(store).unwrap();
    configure_storage(StorageConfig {
        root_override: Some(store.to_path_buf()),
        auto_import_legacy: false,
        ..Default::default()
    });
    let mut summaries = Vec::with_capacity(spec.records);
    let mut first_mada = String::new();
    let mut diff_right = String::new();
    for i in 0..spec.records {
        let id = format!("rec-{i:04}");
        let is_mada_group = i < spec.mada_siblings;
        let model = if is_mada_group {
            "DemoMada".to_owned()
        } else {
            format!("DemoModel{}", i % 20)
        };
        let device = if is_mada_group {
            "mada_dev".to_owned()
        } else {
            format!("dev{}", i % 20)
        };
        let rules_ver = if i < spec.outdated_records {
            1
        } else {
            checks::CHECK_RULES_VERSION
        };
        let mut rec = make_record(&id, spec, &model, &device, rules_ver, i);
        rec.checks = checks::evaluate(&rec, None);
        save_record_internal(&rec).expect("save seeded record");
        let mut summary = summary_of(&rec);
        if cold_index {
            summary.device.clear();
            summary.fingerprint.clear();
        }
        if i == 0 {
            first_mada = id.clone();
        } else if i == 1 {
            diff_right = id;
        }
        summaries.push(summary);
    }
    write_index(&summaries).expect("write seeded index");
    (summaries, first_mada, diff_right)
}

#[cfg(feature = "perf-tracing")]
mod tracer {
    use std::collections::BTreeMap;
    use std::fs::File;
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    use tracing::span::{Attributes, Id, Record};
    use tracing::{Event, Metadata, Subscriber};

    #[derive(serde::Serialize)]
    pub struct TraceEvent {
        name: &'static str,
        cat: &'static str,
        ph: &'static str,
        ts: f64,
        dur: f64,
        pid: u32,
        tid: u64,
    }

    #[derive(Default)]
    pub struct SpanStats {
        pub count: usize,
        pub total_ms: f64,
        pub max_ms: f64,
    }

    struct OpenSpan {
        name: &'static str,
        start_us: f64,
    }

    struct TraceState {
        next_tid: u64,
        thread_ids: std::collections::HashMap<std::thread::ThreadId, u64>,
        names: BTreeMap<u64, &'static str>,
        open: BTreeMap<(u64, u64), OpenSpan>,
    }

    pub struct MiniTraceSubscriber {
        origin: Instant,
        next_id: AtomicU64,
        state: Mutex<TraceState>,
        events: Arc<Mutex<Vec<TraceEvent>>>,
    }

    impl MiniTraceSubscriber {
        pub fn new() -> (Self, Arc<Mutex<Vec<TraceEvent>>>) {
            let events = Arc::new(Mutex::new(Vec::new()));
            (
                Self {
                    origin: Instant::now(),
                    next_id: AtomicU64::new(1),
                    state: Mutex::new(TraceState {
                        next_tid: 1,
                        thread_ids: std::collections::HashMap::new(),
                        names: BTreeMap::new(),
                        open: BTreeMap::new(),
                    }),
                    events: events.clone(),
                },
                events,
            )
        }
    }

    fn thread_num(state: &mut TraceState) -> u64 {
        let key = std::thread::current().id();
        if let Some(&tid) = state.thread_ids.get(&key) {
            return tid;
        }
        let tid = state.next_tid;
        state.next_tid += 1;
        state.thread_ids.insert(key, tid);
        tid
    }

    impl Subscriber for MiniTraceSubscriber {
        fn enabled(&self, _metadata: &Metadata<'_>) -> bool {
            true
        }

        fn new_span(&self, attrs: &Attributes<'_>) -> Id {
            let id = self.next_id.fetch_add(1, Ordering::Relaxed);
            if let Ok(mut state) = self.state.lock() {
                state.names.insert(id, attrs.metadata().name());
            }
            Id::from_u64(id)
        }

        fn record(&self, _span: &Id, _values: &Record<'_>) {}
        fn record_follows_from(&self, _span: &Id, _follows: &Id) {}
        fn event(&self, _event: &Event<'_>) {}

        fn enter(&self, span: &Id) {
            let start_us = self.origin.elapsed().as_secs_f64() * 1_000_000.0;
            if let Ok(mut state) = self.state.lock() {
                let tid = thread_num(&mut state);
                let name = state
                    .names
                    .get(&span.into_u64())
                    .copied()
                    .unwrap_or("unknown");
                state
                    .open
                    .insert((tid, span.into_u64()), OpenSpan { name, start_us });
            }
        }

        fn exit(&self, span: &Id) {
            let end_us = self.origin.elapsed().as_secs_f64() * 1_000_000.0;
            let closed = self.state.lock().ok().and_then(|mut state| {
                let tid = thread_num(&mut state);
                state
                    .open
                    .remove(&(tid, span.into_u64()))
                    .map(|open| (tid, open))
            });
            if let Some((tid, open)) = closed
                && let Ok(mut events) = self.events.lock()
            {
                events.push(TraceEvent {
                    name: open.name,
                    cat: "spm-selftest-core",
                    ph: "X",
                    ts: open.start_us,
                    dur: (end_us - open.start_us).max(0.0),
                    pid: std::process::id(),
                    tid,
                });
            }
        }

        fn try_close(&self, span: Id) -> bool {
            if let Ok(mut state) = self.state.lock() {
                state.names.remove(&span.into_u64());
            }
            true
        }
    }

    pub fn write_and_summarize(events: &Arc<Mutex<Vec<TraceEvent>>>, out_path: Option<&str>) {
        let Ok(list) = events.lock() else {
            return;
        };
        let mut stats: BTreeMap<&'static str, SpanStats> = BTreeMap::new();
        for ev in list.iter() {
            let ms = ev.dur / 1000.0;
            let entry = stats.entry(ev.name).or_default();
            entry.count += 1;
            entry.total_ms += ms;
            if ms > entry.max_ms {
                entry.max_ms = ms;
            }
        }
        eprintln!("\nTracing spans summary:");
        for (name, st) in &stats {
            let avg = st.total_ms / st.count.max(1) as f64;
            eprintln!(
                "  {name:<40} count={:<5} total={:>8.3}ms avg={:>7.3}ms max={:>7.3}ms",
                st.count, st.total_ms, avg, st.max_ms
            );
        }
        if let Some(path) = out_path {
            let out = std::path::Path::new(path);
            if let Some(parent) = out.parent()
                && !parent.as_os_str().is_empty()
                && let Err(err) = std::fs::create_dir_all(parent)
            {
                eprintln!(
                    "Failed creating trace output directory {}: {err}",
                    parent.display()
                );
                return;
            }
            let payload = serde_json::json!({ "traceEvents": *list });
            match File::create(out).and_then(|mut file| {
                let bytes = serde_json::to_vec(&payload).map_err(std::io::Error::other)?;
                file.write_all(&bytes)
            }) {
                Ok(()) => eprintln!("Wrote Chrome trace JSON to {path} ({} events)", list.len()),
                Err(err) => eprintln!("Failed writing trace JSON to {path}: {err}"),
            }
        }
    }
}

fn run_tier(spec: TierSpec, runs: usize) -> Vec<BenchResult> {
    let root = temp_dir(spec.name);
    let release_dir = root.join("release");
    let tf_zip = write_release_fixture(&release_dir, spec);
    let store_warm = root.join("store_warm");
    let (_, mada_id, diff_right_id) = seed_store(&store_warm, spec, false);

    let left_rec = make_record(
        "diff-left",
        spec,
        "DemoA",
        "dev_a",
        checks::CHECK_RULES_VERSION,
        1,
    );
    let right_rec = make_record(
        "diff-right",
        spec,
        "DemoA",
        "dev_a",
        checks::CHECK_RULES_VERSION,
        2,
    );
    let mut results = Vec::new();

    results.push(measure(spec.name, "diff.compute_diff", 1, runs, || {
        let diff = compute_diff(&left_rec, &right_rec);
        std::hint::black_box(diff.packages_unchanged);
    }));

    results.push(measure(spec.name, "checks.evaluate", 1, runs, || {
        let evaluated = checks::evaluate(&right_rec, Some(&left_rec));
        std::hint::black_box(evaluated.len());
    }));

    let preflight_dir_path = release_dir.to_string_lossy().into_owned();
    results.push(measure(spec.name, "preflight.directory", 1, runs, || {
        let rec = self_test_preflight_release(
            PreflightInput {
                path: preflight_dir_path.clone(),
                ..Default::default()
            },
            |_| Ok(()),
        )
        .expect("preflight dir");
        std::hint::black_box(rec.packages.len());
    }));

    let preflight_zip_path = tf_zip.to_string_lossy().into_owned();
    results.push(measure(spec.name, "preflight.single_zip", 1, runs, || {
        let rec = self_test_preflight_release(
            PreflightInput {
                path: preflight_zip_path.clone(),
                ..Default::default()
            },
            |_| Ok(()),
        )
        .expect("preflight zip");
        std::hint::black_box(rec.packages.len());
    }));

    configure_storage(StorageConfig {
        root_override: Some(store_warm.clone()),
        auto_import_legacy: false,
        ..Default::default()
    });
    results.push(measure(
        spec.name,
        "index.read_hydrated_warm",
        1,
        runs,
        || {
            let items = read_hydrated_index().expect("read warm index");
            std::hint::black_box(items.len());
        },
    ));

    results.push(measure(spec.name, "self_test.list", 1, runs.min(5), || {
        let items = self_test::self_test_list().expect("list records");
        std::hint::black_box(items.len());
    }));

    let store_cold = root.join("store_cold");
    seed_store(&store_cold, spec, true);
    results.push(measure(
        spec.name,
        "index.read_hydrated_cold",
        1,
        runs.min(5),
        || {
            let items = read_hydrated_index().expect("read cold index");
            std::hint::black_box(items.len());
        },
    ));

    configure_storage(StorageConfig {
        root_override: Some(store_warm.clone()),
        auto_import_legacy: false,
        ..Default::default()
    });
    results.push(measure(spec.name, "storage.mutate_index", 1, runs, || {
        let items = self_test::storage::mutate_index(|list| {
            if let Some(first) = list.first_mut() {
                first.note = "bench".to_owned();
            }
        })
        .expect("mutate index");
        std::hint::black_box(items.len());
    }));

    let mut toggle = false;
    results.push(measure(
        spec.name,
        "mada_scope.set_propagate",
        1,
        runs.min(5),
        || {
            toggle = !toggle;
            let scope = if toggle {
                "not_applicable"
            } else {
                "applicable"
            };
            let rec = self_test_set_mada_lock_scope(mada_id.clone(), scope.to_owned(), true)
                .expect("set mada lock scope");
            std::hint::black_box(rec.mada_lock_scope);
        },
    ));

    let outdated_runs = if spec.name == "large" { 2 } else { runs.min(5) };
    let mut outdated_samples = Vec::with_capacity(outdated_runs);
    for run_idx in 0..outdated_runs {
        let store_out = root.join(format!("store_outdated_{run_idx}"));
        seed_store(&store_out, spec, false);
        let start = Instant::now();
        let res = self_test_recheck_outdated().expect("recheck outdated");
        outdated_samples.push(start.elapsed().as_secs_f64() * 1000.0);
        std::hint::black_box(res.updated_ids.len());
        let _ = fs::remove_dir_all(&store_out);
    }
    outdated_samples.sort_by(|a, b| a.total_cmp(b));
    results.push(BenchResult {
        tier: spec.name.to_owned(),
        workload: "recheck_outdated".to_owned(),
        runs: outdated_runs,
        p50_ms: percentile(&outdated_samples, 0.50),
        p95_ms: percentile(&outdated_samples, 0.95),
        p99_ms: percentile(&outdated_samples, 0.99),
        mean_ms: outdated_samples.iter().sum::<f64>() / outdated_samples.len().max(1) as f64,
        min_ms: *outdated_samples.first().unwrap_or(&0.0),
        max_ms: *outdated_samples.last().unwrap_or(&0.0),
    });

    let _ = diff_right_id;
    let _ = fs::remove_dir_all(&root);
    results
}

fn main() {
    #[cfg(feature = "perf-tracing")]
    let trace_events = {
        let (sub, events) = tracer::MiniTraceSubscriber::new();
        tracing::subscriber::set_global_default(sub).expect("set tracing subscriber");
        events
    };

    let tiers_env = std::env::var("SPM_BENCH_TIERS").unwrap_or_else(|_| "small,medium".to_owned());
    let runs = std::env::var("SPM_BENCH_RUNS")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(9);

    let specs: Vec<TierSpec> = tiers_env
        .split(',')
        .filter_map(|name| match name.trim().to_ascii_lowercase().as_str() {
            "small" => Some(SMALL),
            "medium" => Some(MEDIUM),
            "large" => Some(LARGE),
            _ => None,
        })
        .collect();
    assert!(
        !specs.is_empty(),
        "No valid tiers in SPM_BENCH_TIERS={tiers_env}"
    );

    let mut all_results = Vec::new();
    for spec in specs {
        eprintln!("Running tier={} (runs={runs})...", spec.name);
        all_results.extend(run_tier(spec, runs));
    }

    let peak_rss_kb = read_vm_hwm_kb();
    let payload = serde_json::json!({
        "runs": runs,
        "peakRssKb": peak_rss_kb,
        "tracingEnabled": cfg!(feature = "perf-tracing"),
        "results": all_results,
    });
    println!("{}", serde_json::to_string_pretty(&payload).unwrap());

    #[cfg(feature = "perf-tracing")]
    {
        let out_path = std::env::var("SPM_TRACE_OUT").ok();
        tracer::write_and_summarize(&trace_events, out_path.as_deref());
    }
}
