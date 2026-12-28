use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand, ValueEnum};
use spm_selftest::flash_core::{
    DirectFlashOptions, FlashProgressEvent, discover_targets, execute_version, history,
    resolve_version, tools,
};
use spm_selftest::self_test::{
    SelfTestError, SelfTestRecord, XlsxOptions, compute_diff, data_dir, encode_text,
    export_backup_zip, import_backup_zip, read_hydrated_index, render_csv_ledger,
    render_markdown_report, review_plan_for, self_test_env, self_test_get,
    self_test_launcher_layout, self_test_list, self_test_rename, self_test_run, summary_of,
    write_txt4_bundle, write_xlsx_report, xlsx_file_name,
};

const EXIT_OK: u8 = 0;
const EXIT_ENV: u8 = 2;
const EXIT_CAPTURE: u8 = 3;
const EXIT_BLOCKED: u8 = 4;
const EXIT_USAGE: u8 = 5;

#[derive(Parser)]
#[command(
    name = "spm-selftest-cli",
    version = env!("SELFTEST_DISPLAY_VERSION"),
    about = "SPM Android device self-test: capture, list, diff, rename and export"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    Doctor {
        #[arg(long)]
        adb: Option<String>,
        #[arg(long)]
        json: bool,
    },
    Diagnostics {
        #[arg(long)]
        json: bool,
    },
    Capabilities {
        #[arg(long)]
        json: bool,
    },
    Capture {
        #[arg(long)]
        serial: String,
        #[arg(long)]
        adb: Option<String>,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        note: Option<String>,
        #[arg(long, value_enum, default_value = "ir")]
        r#type: TypeArg,
        #[arg(long)]
        model_code: Option<String>,
        #[arg(long)]
        ota_version: Option<String>,
        #[arg(long)]
        patch_reference: Option<String>,
        #[arg(long)]
        json: bool,
        #[arg(long)]
        no_pause: bool,
    },
    List {
        #[arg(long)]
        json: bool,
        #[arg(long)]
        r#type: Option<String>,
        #[arg(long)]
        result: Option<String>,
        #[arg(long)]
        model: Option<String>,
    },
    Diff {
        left: String,
        right: String,
        #[arg(long)]
        json: bool,
    },
    Rename {
        id: String,
        name: String,
        #[arg(long)]
        json: bool,
    },
    Review {
        id: String,
        #[arg(long)]
        baseline: Option<String>,
        #[arg(long)]
        common_checks: Option<PathBuf>,
        #[arg(long)]
        json: bool,
    },
    CommonChecks {
        id: String,
        #[arg(long)]
        file: Option<PathBuf>,
        #[arg(long)]
        change_id: Vec<String>,
        #[arg(long)]
        json: bool,
    },
    Export {
        id: String,
        #[arg(long, value_enum, default_value = "md")]
        format: FormatArg,
        #[arg(long)]
        out: Option<PathBuf>,
        #[arg(long, value_enum, default_value = "bom")]
        encoding: EncodingArg,
        #[arg(long)]
        locale: Option<String>,
        #[arg(long)]
        force: bool,
        #[arg(long)]
        json: bool,
    },
    Launcher {
        #[arg(long)]
        serial: String,
        #[arg(long)]
        adb: Option<String>,
        #[arg(long)]
        json: bool,
    },
    Backup {
        #[arg(long)]
        out: PathBuf,
        #[arg(long)]
        json: bool,
    },
    Import {
        file: PathBuf,
        #[arg(long)]
        overwrite: bool,
        #[arg(long)]
        json: bool,
    },
    Preflight {
        path: String,
        #[arg(long)]
        target_file: Option<String>,
        #[arg(long, value_enum, default_value = "smr")]
        r#type: TypeArg,
        #[arg(long)]
        baseline: Option<String>,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        model_code: Option<String>,
        #[arg(long)]
        note: Option<String>,
        #[arg(long)]
        ota_version: Option<String>,
        #[arg(long)]
        patch_reference: Option<String>,
        #[arg(long)]
        save: bool,
        #[arg(long)]
        json: bool,
    },
    ImportCts {
        path: PathBuf,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        model_code: Option<String>,
        #[arg(long, value_enum)]
        r#type: Option<TypeArg>,
        #[arg(long)]
        json: bool,
    },
    Flash {
        path: String,
        #[arg(long)]
        candidate: Option<String>,
        #[arg(long)]
        serial: Option<String>,
        #[arg(long)]
        fastboot_serial: Option<String>,
        #[arg(long)]
        port: Option<u16>,
        #[arg(long)]
        product: Option<String>,
        #[arg(long)]
        partition: Option<String>,
        #[arg(long)]
        da: Option<String>,
        #[arg(long)]
        auth: Option<String>,
        #[arg(long)]
        no_reset: bool,
        #[arg(long)]
        wait_adb: bool,
        #[arg(long)]
        mtk_reboot_mode: Option<String>,
        #[arg(long, value_enum)]
        mtk_mode: Option<MtkFlashModeArg>,
        #[arg(long)]
        dry_run: bool,
        #[arg(long)]
        yes: bool,
        #[arg(long)]
        json: bool,
    },
    FlashHistory {
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long)]
        json: bool,
    },
    Tools {
        #[arg(long)]
        scan: bool,
        #[arg(long)]
        set: Option<String>,
        #[arg(long)]
        reset: bool,
        #[arg(long)]
        json: bool,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum MtkFlashModeArg {
    FirmwareUpgrade,
    DownloadOnly,
}

fn cli_mtk_mode(
    engine: Option<spm_selftest::flash_core::FlashEngine>,
    summary: Option<&str>,
    mode: Option<MtkFlashModeArg>,
) -> Option<spm_selftest::flash_core::resolve::MtkFlashModeDecision> {
    use spm_selftest::flash_core::FlashEngine::{MtkV5, MtkV6};
    matches!(engine, Some(MtkV5 | MtkV6)).then(|| {
        spm_selftest::flash_core::resolve::resolve_mtk_flash_mode(
            mode.map(Into::into),
            false,
            engine == Some(MtkV6) && summary.is_some_and(|s| s.contains("WRITE-PARTITIONS")),
        )
    })
}

fn requires_mtk_confirmation(
    mode: Option<MtkFlashModeArg>,
    decision: Option<spm_selftest::flash_core::resolve::MtkFlashModeDecision>,
) -> bool {
    mode.is_none()
        && decision
            .is_some_and(|d| d.effective == spm_selftest::flash_core::MtkFlashMode::FirmwareUpgrade)
}

impl From<MtkFlashModeArg> for spm_selftest::flash_core::MtkFlashMode {
    fn from(arg: MtkFlashModeArg) -> Self {
        match arg {
            MtkFlashModeArg::FirmwareUpgrade => Self::FirmwareUpgrade,
            MtkFlashModeArg::DownloadOnly => Self::DownloadOnly,
        }
    }
}

#[derive(Clone, Copy, ValueEnum)]
enum TypeArg {
    Ir,
    Mr,
    Smr,
    Lr,
}

impl TypeArg {
    fn as_str(self) -> &'static str {
        match self {
            Self::Ir => "IR",
            Self::Mr => "MR",
            Self::Smr => "SMR",
            Self::Lr => "LR",
        }
    }
}

#[derive(Clone, Copy, ValueEnum)]
enum FormatArg {
    Md,
    Json,
    Csv,
    Xlsx,
    Txt4,
}

#[derive(Clone, Copy, ValueEnum)]
enum EncodingArg {
    Bom,
    Utf8,
    Gbk,
}

impl EncodingArg {
    fn as_str(self) -> &'static str {
        match self {
            Self::Bom => "bom",
            Self::Utf8 => "utf8",
            Self::Gbk => "gbk",
        }
    }
}

static LAST_EXIT_CODE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(EXIT_OK);

fn exit_with(code: u8) -> ExitCode {
    LAST_EXIT_CODE.store(code, std::sync::atomic::Ordering::Relaxed);
    ExitCode::from(code)
}

fn cli_perf_error_tag(code: u8) -> Option<String> {
    (code != EXIT_OK).then(|| format!("exit_{code}"))
}

fn fail(error: SelfTestError, code: u8) -> ExitCode {
    eprintln!(
        "{}",
        serde_json::to_string_pretty(&error).unwrap_or_else(|_| error.code.clone())
    );
    exit_with(code)
}

fn print_json<T: serde::Serialize>(value: &T) -> ExitCode {
    match serde_json::to_string_pretty(value) {
        Ok(json) => {
            println!("{json}");
            exit_with(EXIT_OK)
        }
        Err(error) => fail(
            SelfTestError::with_message("export_failed", error.to_string()),
            EXIT_USAGE,
        ),
    }
}

fn record_line(record: &SelfTestRecord) -> String {
    format!(
        "{}  {}  [{}/{}]  {}  {}",
        record.id,
        record.name,
        record.test_type,
        record.verdict,
        record
            .fields
            .get("build")
            .map(String::as_str)
            .unwrap_or("-"),
        record
            .fields
            .get("patch")
            .map(String::as_str)
            .unwrap_or("-")
    )
}

fn parse_cli() -> Result<Cli, ExitCode> {
    let wants_json = std::env::args_os().any(|arg| arg == "--json");
    match Cli::try_parse() {
        Ok(cli) => Ok(cli),
        Err(error) => {
            let code = match error.kind() {
                clap::error::ErrorKind::DisplayHelp | clap::error::ErrorKind::DisplayVersion => {
                    let _ = error.print();
                    EXIT_OK
                }
                _ if wants_json => {
                    return Err(fail(
                        SelfTestError::with_message("invalid_arguments", error.to_string()),
                        EXIT_USAGE,
                    ));
                }
                _ => {
                    let _ = error.print();
                    EXIT_USAGE
                }
            };
            Err(ExitCode::from(code))
        }
    }
}

fn emit_cli_perf(op: &str, started: std::time::Instant, error_code: Option<&str>) {
    let enabled = std::env::var_os("SPM_SELFTEST_PERF")
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    if !enabled {
        return;
    }
    let payload = serde_json::json!({
        "op": op,
        "durationMs": started.elapsed().as_secs_f64() * 1000.0,
        "errorCode": error_code,
        "meta": {},
    });
    eprintln!("[SPM_PERF] {payload}");
}

fn command_perf_op(command: &Commands) -> &'static str {
    match command {
        Commands::Doctor { .. } => "doctor",
        Commands::Diagnostics { .. } => "diagnostics",
        Commands::Capabilities { .. } => "capabilities",
        Commands::Capture { .. } => "capture",
        Commands::List { .. } => "self_test_list",
        Commands::Diff { .. } => "self_test_diff",
        Commands::Rename { .. } => "self_test_rename",
        Commands::Review { .. } => "self_test_review_plan",
        Commands::CommonChecks { .. } => "common_checks",
        Commands::Export { .. } => "self_test_export_file",
        Commands::Launcher { .. } => "self_test_launcher_layout",
        Commands::Backup { .. } => "self_test_backup_export",
        Commands::Import { .. } => "self_test_backup_import",
        Commands::Preflight { .. } => "self_test_preflight",
        Commands::ImportCts { .. } => "self_test_import_cts_device_info",
        Commands::Flash { .. } => "flash",
        Commands::FlashHistory { .. } => "flash_history",
        Commands::Tools { .. } => "tools",
    }
}

fn run() -> ExitCode {
    spm_selftest::self_test::set_adb_resolver(std::sync::Arc::new(
        spm_selftest::device_probe::resolve_adb,
    ));
    let cli = match parse_cli() {
        Ok(cli) => cli,
        Err(code) => return code,
    };
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            return fail(
                SelfTestError::with_message("io_failed", error.to_string()),
                EXIT_ENV,
            );
        }
    };
    let perf_op = command_perf_op(&cli.command);
    let perf_started = std::time::Instant::now();
    LAST_EXIT_CODE.store(EXIT_OK, std::sync::atomic::Ordering::Relaxed);
    let code = run_command(cli.command, &runtime);
    let err_tag = cli_perf_error_tag(LAST_EXIT_CODE.load(std::sync::atomic::Ordering::Relaxed));
    emit_cli_perf(perf_op, perf_started, err_tag.as_deref());
    code
}

fn run_command(command: Commands, runtime: &tokio::runtime::Runtime) -> ExitCode {
    match command {
        Commands::Doctor { adb, json } => {
            let env = runtime.block_on(self_test_env(adb));
            let code = if env.adb_found && env.error.is_none() {
                EXIT_OK
            } else {
                EXIT_ENV
            };
            if json {
                println!("{}", serde_json::to_string_pretty(&env).unwrap_or_default());
                exit_with(code)
            } else {
                println!(
                    "adb: {}",
                    if env.adb_found {
                        &env.adb_path
                    } else {
                        "not found"
                    }
                );
                if !env.adb_version.is_empty() {
                    println!("version: {}", env.adb_version);
                }
                if env.devices.is_empty() {
                    println!("devices: none");
                } else {
                    for device in &env.devices {
                        println!(
                            "device: {}  {}  {}",
                            device.serial, device.state, device.model
                        );
                    }
                }
                exit_with(code)
            }
        }
        Commands::Diagnostics { json } => {
            let cache_root = match spm_selftest::flash_core::logs::resolve_flash_cache_root(None) {
                Ok(dir) => dir,
                Err(msg) => {
                    return fail(
                        SelfTestError::with_message("diagnostics", msg),
                        EXIT_CAPTURE,
                    );
                }
            };
            let overview = match spm_selftest::app_log::log_overview(&cache_root) {
                Ok(v) => v,
                Err(msg) => {
                    return fail(
                        SelfTestError::with_message("diagnostics", msg),
                        EXIT_CAPTURE,
                    );
                }
            };
            let crash_marker = spm_selftest::app_log::read_crash_marker();
            if json {
                let payload = serde_json::json!({
                    "schemaVersion": overview.schema_version,
                    "health": overview.health,
                    "anomalies": overview.anomalies,
                    "hasCrashMarker": overview.has_crash_marker,
                    "logErrorCount": overview.log_error_count,
                    "rotationErrorCount": overview.rotation_error_count,
                    "levelCounts": overview.level_counts,
                    "appLogPath": overview.app_log_path,
                    "crashMarker": crash_marker,
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).unwrap_or_default()
                );
            } else {
                println!("health: {}", overview.health);
                println!("hasCrashMarker: {}", overview.has_crash_marker);
                println!("logErrorCount: {}", overview.log_error_count);
                println!("rotationErrorCount: {}", overview.rotation_error_count);
                if let Some(counts) = &overview.level_counts {
                    println!(
                        "levels: ERROR={} WARN={} INFO={} DEBUG={}",
                        counts.error, counts.warn, counts.info, counts.debug
                    );
                }
                if !overview.anomalies.is_empty() {
                    println!("anomalies:");
                    for a in &overview.anomalies {
                        println!("  - {a}");
                    }
                }
                println!("appLog: {}", overview.app_log_path);
            }
            if overview.health == "broken" {
                exit_with(EXIT_CAPTURE)
            } else {
                exit_with(EXIT_OK)
            }
        }
        Commands::Capabilities { json } => {
            let payload = serde_json::json!({
                "schemaVersion": 1,
                "cliVersion": env!("CARGO_PKG_VERSION"),
                "engines": ["unisoc", "mtk_v5", "mtk_v6", "fastboot"],
                "exitCodes": {
                    "ok": EXIT_OK,
                    "env": EXIT_ENV,
                    "execution": EXIT_CAPTURE,
                    "complianceOrGate": EXIT_BLOCKED,
                    "usageOrAmbiguous": EXIT_USAGE
                },
                "commands": [
                    "doctor",
                    "diagnostics",
                    "capabilities",
                    "capture",
                    "list",
                    "diff",
                    "rename",
                    "review",
                    "export",
                    "backup",
                    "import",
                    "import-cts",
                    "preflight",
                    "launcher",
                    "flash",
                    "flash-history",
                    "tools"
                ]
            });
            if json {
                print_json(&payload)
            } else {
                println!("schema=1 cli={}", env!("CARGO_PKG_VERSION"));
                println!("engines=unisoc,mtk_v5,mtk_v6,fastboot");
                println!("exit_codes=0:ok,2:env,3:execution,4:gate,5:usage");
                ExitCode::from(EXIT_OK)
            }
        }
        Commands::Capture {
            serial,
            adb,
            name,
            note,
            r#type,
            model_code,
            ota_version,
            patch_reference,
            json,
            no_pause: _,
        } => {
            let result = runtime.block_on(self_test_run(
                adb,
                serial,
                note,
                name,
                Some(r#type.as_str().to_owned()),
                None,
                model_code,
                ota_version,
                patch_reference,
                None,
            ));
            match result {
                Ok(record) => {
                    let blocked = spm_selftest::checks::has_blocking(&record.checks);
                    if json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&record).unwrap_or_default()
                        );
                    } else {
                        println!("{}", record_line(&record));
                        for check in &record.checks {
                            if check.level != "pass" {
                                println!("  [{}] {}", check.level.to_uppercase(), check.code);
                            }
                        }
                    }
                    if blocked {
                        exit_with(EXIT_BLOCKED)
                    } else {
                        exit_with(EXIT_OK)
                    }
                }
                Err(error) => fail(error, EXIT_CAPTURE),
            }
        }
        Commands::List {
            json,
            r#type,
            result,
            model,
        } => match self_test_list() {
            Ok(items) => {
                let filtered: Vec<_> = items
                    .into_iter()
                    .filter(|item| {
                        r#type
                            .as_deref()
                            .map(|value| item.test_type.eq_ignore_ascii_case(value))
                            .unwrap_or(true)
                            && result
                                .as_deref()
                                .map(|value| item.check_status.eq_ignore_ascii_case(value))
                                .unwrap_or(true)
                            && model
                                .as_deref()
                                .map(|value| {
                                    item.model
                                        .to_ascii_lowercase()
                                        .contains(&value.to_ascii_lowercase())
                                        || item
                                            .model_code
                                            .to_ascii_lowercase()
                                            .contains(&value.to_ascii_lowercase())
                                })
                                .unwrap_or(true)
                    })
                    .collect();
                if json {
                    print_json(&filtered)
                } else {
                    for item in filtered {
                        println!(
                            "{}  {}  [{}/{}]  {}  {}",
                            item.id,
                            item.name,
                            item.test_type,
                            item.check_status,
                            item.build,
                            item.patch
                        );
                    }
                    ExitCode::from(EXIT_OK)
                }
            }
            Err(error) => fail(error, EXIT_USAGE),
        },
        Commands::Diff { left, right, json } => match (self_test_get(left), self_test_get(right)) {
            (Ok(a), Ok(b)) => {
                let diff = compute_diff(&a, &b);
                if json {
                    print_json(&diff)
                } else {
                    println!(
                        "fields {}  packages +{} / -{} / ={}  features +{} / -{} / ={}",
                        diff.field_changes.len(),
                        diff.packages_added.len(),
                        diff.packages_removed.len(),
                        diff.packages_unchanged,
                        diff.features_added.len(),
                        diff.features_removed.len(),
                        diff.features_unchanged
                    );
                    for change in &diff.field_changes {
                        println!("  {}: {} -> {}", change.key, change.left, change.right);
                    }
                    ExitCode::from(EXIT_OK)
                }
            }
            (Err(error), _) | (_, Err(error)) => fail(error, EXIT_USAGE),
        },
        Commands::Rename { id, name, json } => match self_test_rename(id, name) {
            Ok(record) => {
                if json {
                    print_json(&record)
                } else {
                    println!("{}", record_line(&record));
                    ExitCode::from(EXIT_OK)
                }
            }
            Err(error) => fail(error, EXIT_USAGE),
        },
        Commands::Review {
            id,
            baseline,
            common_checks,
            json,
        } => {
            let record = match self_test_get(id) {
                Ok(record) => record,
                Err(error) => return fail(error, EXIT_USAGE),
            };
            let list = match read_hydrated_index() {
                Ok(list) => list,
                Err(error) => return fail(error, EXIT_USAGE),
            };
            let plan = review_plan_for(&record, baseline.as_deref(), &list);
            let extra_checks = if let Some(path) = common_checks.as_deref() {
                let cache = data_dir()
                    .ok()
                    .map(|d| d.join("gms-common-checks.cache.json"));
                match spm_selftest::common_checks::load_merged(cache.as_deref(), Some(path)) {
                    Ok(rules) => spm_selftest::common_checks::evaluate(&record, &rules, None),
                    Err(msg) => {
                        return fail(
                            SelfTestError::with_message("common_checks", msg),
                            EXIT_USAGE,
                        );
                    }
                }
            } else {
                Vec::new()
            };
            let common_blocked = spm_selftest::checks::has_blocking(&extra_checks);
            if json {
                let _ = print_json(&plan);
            } else {
                println!(
                    "ready: {}  stale: {}  required: {}  pending: {}",
                    plan.ready, plan.stale, plan.counts.required, plan.counts.pending
                );
                println!(
                    "reviewer: {}",
                    if plan.reviewer.is_empty() {
                        "-"
                    } else {
                        &plan.reviewer
                    }
                );
                for item in &plan.items {
                    println!("  [{}] {}  {}", item.state, item.group, item.id);
                }
                for check in &extra_checks {
                    let rule_id = check.params.get("id").map(String::as_str).unwrap_or("-");
                    let actual = check.params.get("actual").map(String::as_str).unwrap_or("");
                    let expected = check
                        .params
                        .get("expected")
                        .map(String::as_str)
                        .unwrap_or("");
                    println!(
                        "  [common:{}] {}  {}  (actual={}, expected={})",
                        check.level, rule_id, check.code, actual, expected
                    );
                }
            }
            exit_with(if plan.ready && !common_blocked {
                EXIT_OK
            } else {
                EXIT_BLOCKED
            })
        }
        Commands::CommonChecks {
            id,
            file,
            change_id,
            json,
        } => {
            let record = match self_test_get(id) {
                Ok(record) => record,
                Err(error) => return fail(error, EXIT_USAGE),
            };
            let cache = data_dir()
                .ok()
                .map(|d| d.join("gms-common-checks.cache.json"));
            let default_local = data_dir()
                .ok()
                .map(|d| d.join("gms-common-checks.local.json"));
            let local_path = file
                .as_deref()
                .or_else(|| default_local.as_deref().filter(|p| p.is_file()));
            let rules = match spm_selftest::common_checks::load_merged(cache.as_deref(), local_path)
            {
                Ok(rules) => rules,
                Err(msg) => {
                    return fail(
                        SelfTestError::with_message("common_checks", msg),
                        EXIT_USAGE,
                    );
                }
            };
            let change_ids = (!change_id.is_empty()).then_some(change_id.as_slice());
            let results = spm_selftest::common_checks::evaluate(&record, &rules, change_ids);
            let blocked = spm_selftest::checks::has_blocking(&results);
            if json {
                let _ = print_json(&results);
            } else {
                for check in &results {
                    let rule_id = check.params.get("id").map(String::as_str).unwrap_or("-");
                    let actual = check.params.get("actual").map(String::as_str).unwrap_or("");
                    let expected = check
                        .params
                        .get("expected")
                        .map(String::as_str)
                        .unwrap_or("");
                    println!(
                        "[{}] {}  {}  actual={}  expected={}",
                        check.level.to_uppercase(),
                        rule_id,
                        check.code,
                        actual,
                        expected
                    );
                }
            }
            exit_with(if blocked { EXIT_BLOCKED } else { EXIT_OK })
        }
        Commands::Export {
            id,
            format,
            out,
            encoding,
            locale,
            force,
            json,
        } => {
            let record = match self_test_get(id) {
                Ok(record) => record,
                Err(error) => return fail(error, EXIT_USAGE),
            };
            if !force {
                let list = read_hydrated_index().unwrap_or_default();
                let plan = review_plan_for(&record, None, &list);
                if !plan.ready {
                    return fail(SelfTestError::new("review_incomplete"), EXIT_BLOCKED);
                }
            }
            let zh = locale.as_deref() != Some("en");
            let out = out.unwrap_or_else(|| {
                let base_name = format!(
                    "self-test-{}-{}",
                    record
                        .fields
                        .get("model")
                        .map(String::as_str)
                        .unwrap_or("device")
                        .replace(' ', "_"),
                    record.id
                );
                PathBuf::from(match format {
                    FormatArg::Xlsx => xlsx_file_name(&base_name, &record, ""),
                    _ => base_name,
                })
            });
            let result = match format {
                FormatArg::Txt4 => write_txt4_bundle(&out, &record, encoding.as_str()),
                FormatArg::Xlsx => write_xlsx_report(&out, &record, zh, &XlsxOptions::default()),
                FormatArg::Md => std::fs::write(
                    &out,
                    encode_text(&render_markdown_report(&record, zh), encoding.as_str()),
                )
                .map_err(|error| SelfTestError::with_message("export_failed", error.to_string())),
                FormatArg::Json => {
                    std::fs::write(&out, serde_json::to_vec_pretty(&record).unwrap_or_default())
                        .map_err(|error| {
                            SelfTestError::with_message("export_failed", error.to_string())
                        })
                }
                FormatArg::Csv => std::fs::write(
                    &out,
                    encode_text(
                        &render_csv_ledger(&[summary_of(&record)]),
                        encoding.as_str(),
                    ),
                )
                .map_err(|error| SelfTestError::with_message("export_failed", error.to_string())),
            };
            match result {
                Ok(()) => {
                    if json {
                        print_json(&serde_json::json!({ "path": out }))
                    } else {
                        println!("{}", out.display());
                        ExitCode::from(EXIT_OK)
                    }
                }
                Err(error) => fail(error, EXIT_USAGE),
            }
        }
        Commands::Launcher { serial, adb, json } => {
            let result = runtime.block_on(self_test_launcher_layout(adb, serial));
            match result {
                Ok(layout) => {
                    if json {
                        print_json(&layout)
                    } else {
                        println!(
                            "launcher={} ({}x{}, hotseat={}, source={})",
                            layout.launcher_package,
                            layout.grid_columns,
                            layout.grid_rows,
                            layout.hotseat_count,
                            layout.source
                        );
                        println!("items={}", layout.items.len());
                        ExitCode::from(EXIT_OK)
                    }
                }
                Err(error) => fail(error, EXIT_CAPTURE),
            }
        }
        Commands::Backup { out, json } => {
            let result = data_dir().and_then(|root| export_backup_zip(&root, &out));
            match result {
                Ok(summary) => {
                    if json {
                        print_json(&summary)
                    } else {
                        println!(
                            "exported={} records={} blobs={} reviews={}",
                            summary.path, summary.records, summary.blobs, summary.reviews
                        );
                        ExitCode::from(EXIT_OK)
                    }
                }
                Err(error) => fail(error, EXIT_CAPTURE),
            }
        }
        Commands::Import {
            file,
            overwrite,
            json,
        } => {
            let result = data_dir().and_then(|root| import_backup_zip(&root, &file, overwrite));
            match result {
                Ok(summary) => {
                    if json {
                        print_json(&summary)
                    } else {
                        println!(
                            "imported={} skipped={} overwritten={} records={} blobs={} reviews={}",
                            summary.imported,
                            summary.skipped,
                            summary.overwritten,
                            summary.records,
                            summary.blobs,
                            summary.reviews
                        );
                        ExitCode::from(EXIT_OK)
                    }
                }
                Err(error) => fail(error, EXIT_CAPTURE),
            }
        }
        Commands::Preflight {
            path,
            target_file,
            r#type,
            baseline,
            name,
            model_code,
            note,
            ota_version,
            patch_reference,
            save,
            json,
        } => {
            use spm_selftest::self_test::{
                PreflightInput, save_preflight, self_test_preflight_release,
            };
            let input = PreflightInput {
                path,
                target_file,
                test_type: Some(r#type.as_str().into()),
                baseline_id: baseline,
                name,
                model_code,
                note,
                ota_version,
                patch_reference,
                patch_valid_days: None,
                verify_integrity: None,
            };
            let mut record = match self_test_preflight_release(input, |_| Ok(())) {
                Ok(record) => record,
                Err(err) => {
                    let code = match err.code.as_str() {
                        "multiple_target_files"
                        | "invalid_target_file"
                        | "invalid_path"
                        | "path_not_found"
                        | "record_not_found" => EXIT_USAGE,
                        _ => EXIT_CAPTURE,
                    };
                    return fail(err, code);
                }
            };
            if save && let Err(err) = save_preflight(&mut record) {
                return fail(err, EXIT_CAPTURE);
            }
            let blocked = spm_selftest::checks::has_blocking(&record.checks);
            if json {
                println!("{}", serde_json::json!({"saved":save,"record":record}));
            } else {
                println!("{} saved={save}", record_line(&record));
                if let Some(p) = &record.preflight {
                    for item in &p.deliverables {
                        println!("{} [{}] {}", item.role, item.status, item.file_name);
                    }
                }
                for c in &record.checks {
                    if c.level != "pass" {
                        println!("[{}] {} {:?}", c.level, c.code, c.params);
                    }
                }
            }
            exit_with(if blocked { EXIT_BLOCKED } else { EXIT_OK })
        }
        Commands::ImportCts {
            path,
            name,
            model_code,
            r#type,
            json,
        } => {
            let result = spm_selftest_core::self_test::self_test_import_cts_device_info(
                path.to_string_lossy().into_owned(),
                name,
                model_code,
                r#type.map(|t| t.as_str().to_owned()),
            );
            match result {
                Ok(record) => {
                    if json {
                        print_json(&record)
                    } else {
                        println!(
                            "id={} name={} type={} cdd_props={} features={} packages={}",
                            record.id,
                            record.name,
                            record.test_type,
                            record.cdd_props.len(),
                            record.features.len(),
                            record.packages.len()
                        );
                        ExitCode::from(EXIT_OK)
                    }
                }
                Err(error) => fail(error, EXIT_CAPTURE),
            }
        }
        Commands::Flash {
            path,
            candidate,
            serial,
            fastboot_serial,
            port,
            product,
            partition,
            da,
            auth,
            no_reset,
            wait_adb,
            mtk_reboot_mode,
            mtk_mode,
            dry_run,
            yes,
            json,
        } => {
            let desktop = std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(|home| PathBuf::from(home).join("Desktop"));
            let resolved = match resolve_version(&path, candidate.as_deref(), desktop.as_deref()) {
                Ok(resolved) => resolved,
                Err(error) => {
                    let trimmed = path.trim();
                    let is_remote_smb = trimmed.starts_with(r"\\") || trimmed.starts_with("smb://");
                    let (code, message) = if is_remote_smb {
                        (
                            "remote_smb_unsupported",
                            format!(
                                "spm-selftest-cli requires a local or cached firmware file for direct inspection ({error}). Download the SMB firmware in the SPM Self-Test desktop app first, then pass the cached local path."
                            ),
                        )
                    } else {
                        ("flash_resolve", error)
                    };
                    return fail(SelfTestError::with_message(code, message), EXIT_USAGE);
                }
            };
            let decision = cli_mtk_mode(resolved.engine, resolved.summary.as_deref(), mtk_mode);
            if dry_run {
                let discovery = discover_targets(Some(&resolved));
                let storage_summary = spm_selftest::flash_core::resolve::package_storage_summary(
                    &resolved,
                    desktop.as_deref(),
                    false,
                );
                let v6_reboot_action = spm_selftest::flash_core::resolve::v6_reboot_action_note(
                    &resolved, !no_reset, false,
                );
                let mtk_mode_note = decision.map(|mode| {
                    spm_selftest::flash_core::resolve::mtk_flash_mode_note(mode, false)
                });
                if json {
                    return print_json(&serde_json::json!({
                        "firmware": resolved,
                        "discovery": discovery,
                        "storageSummary": storage_summary,
                        "mtkMode": mtk_mode_note,
                        "v6RebootAction": v6_reboot_action,
                    }));
                }
                println!(
                    "path={} engine={:?} file={} remote={} archive={} available={}",
                    resolved.normalized_path.display(),
                    resolved.engine,
                    resolved.selected_file.as_deref().unwrap_or("-"),
                    resolved.is_remote,
                    resolved.is_archive,
                    resolved.engine_available
                );
                if let Some(summary) = resolved.summary {
                    println!("summary={summary}");
                }
                if let Some(storage) = storage_summary {
                    println!("storage={storage}");
                }
                if let Some(mode_note) = mtk_mode_note {
                    println!("mtk_mode={mode_note}");
                }
                if let Some(reboot_note) = v6_reboot_action {
                    println!("v6_reboot={reboot_note}");
                }
                for item in resolved.candidates {
                    println!("candidate={} ({:?})", item.relative_path, item.engine);
                }
                println!("guidance={}", discovery.default_mode_guidance);
                if let Some(recommended) = &discovery.recommended_id {
                    println!("recommended={recommended}");
                }
                for target in &discovery.targets {
                    println!(
                        "target={} compat={:?} transition={:?} {}",
                        target.id,
                        target.compatibility,
                        target.mode_plan.transition,
                        target.mode_plan.instruction
                    );
                }
                return ExitCode::from(EXIT_OK);
            }
            if !yes {
                return fail(
                    SelfTestError::with_message(
                        "confirmation_required",
                        "Pass --yes to confirm flashing (inspect first with --dry-run).",
                    ),
                    EXIT_USAGE,
                );
            }
            if requires_mtk_confirmation(mtk_mode, decision) {
                return fail(
                    SelfTestError::with_message(
                        "mtk_mode_required",
                        "Choose --mtk-mode download-only or explicitly select --mtk-mode firmware-upgrade (repartitions and may erase user data).",
                    ),
                    EXIT_USAGE,
                );
            }
            if serial.is_none() && fastboot_serial.is_none() && port.is_none() {
                let discovery = discover_targets(Some(&resolved));
                if discovery.multiple_matches {
                    let ids: Vec<_> = discovery
                        .targets
                        .iter()
                        .map(|target| target.id.as_str())
                        .collect();
                    return fail(
                        SelfTestError::with_message(
                            "multiple_targets",
                            format!(
                                "Multiple compatible targets detected ({}); pass --serial, --fastboot-serial, or --port.",
                                ids.join(", ")
                            ),
                        ),
                        EXIT_USAGE,
                    );
                }
            }
            let cache_root = match spm_selftest::flash_core::logs::resolve_flash_cache_root(None) {
                Ok(path) => path,
                Err(error) => {
                    return fail(SelfTestError::with_message("io_failed", error), EXIT_ENV);
                }
            };
            let input_path = path.clone();
            let resolved_file = resolved
                .selected_file
                .clone()
                .unwrap_or_else(|| path.clone());
            let engine = resolved.engine;
            let serial_copy = serial.clone().or_else(|| fastboot_serial.clone());
            let target_label = port
                .map(|p| format!("COM{p}"))
                .or_else(|| serial_copy.clone())
                .unwrap_or_else(|| "auto".into());
            let options = DirectFlashOptions {
                path,
                candidate,
                adb_serial: serial,
                fastboot_serial,
                expected_product: product,
                partition,
                port,
                da_path: da,
                auth_path: auth,
                reset: !no_reset,
                wait_adb,
                port_timeout_secs: Some(60),
                mtk_reboot_mode,
                mtk_flash_mode: Some(
                    mtk_mode
                        .map(Into::into)
                        .unwrap_or(spm_selftest::flash_core::MtkFlashMode::DownloadOnly),
                ),
                selected_partitions: None,
            };
            let mut emit = |event: FlashProgressEvent| {
                if json {
                    if let Ok(line) = serde_json::to_string(&event) {
                        eprintln!("{line}");
                    }
                } else {
                    eprintln!("[{:?}] {}", event.stage, event.message);
                }
            };
            match execute_version(options, &cache_root, desktop.as_deref(), &mut emit) {
                Ok(result) => {
                    let _ = history::append_history(history::build_history_entry(
                        &input_path,
                        &result.resolved_file,
                        result.engine,
                        &target_label,
                        serial_copy,
                        port,
                        Ok(&result),
                    ));
                    if json {
                        print_json(&result)
                    } else {
                        let boot = result
                            .adb_boot_completed
                            .map(|v| format!(" boot={v}"))
                            .unwrap_or_default();
                        let build = result
                            .adb_build_id
                            .as_deref()
                            .map(|v| format!(" build={v}"))
                            .unwrap_or_default();
                        println!(
                            "flashed={} engine={:?} exit={} write={:?} adb={:?} port={}{boot}{build}",
                            result.resolved_file,
                            result.engine,
                            result.process_exit_code,
                            result.write_confirmation,
                            result.adb_reconnect,
                            result
                                .port
                                .map(|p| format!("COM{p}"))
                                .unwrap_or_else(|| "-".into())
                        );
                        if let Some(log_path) = result.log_path {
                            println!("log={}", log_path.display());
                        }
                        ExitCode::from(EXIT_OK)
                    }
                }
                Err(error) => {
                    if let Some(eng) = engine {
                        let _ = history::append_history(history::build_history_entry(
                            &input_path,
                            &resolved_file,
                            eng,
                            &target_label,
                            serial_copy,
                            port,
                            Err(error.as_str()),
                        ));
                    }
                    fail(
                        SelfTestError::with_message("flash_failed", error),
                        EXIT_CAPTURE,
                    )
                }
            }
        }
        Commands::FlashHistory { limit, json } => match history::load_history() {
            Ok(mut entries) => {
                if let Some(max) = limit {
                    entries.truncate(max);
                }
                if json {
                    print_json(&entries)
                } else {
                    for entry in entries {
                        println!(
                            "{} | {} | {:?} | {} | {}",
                            entry.timestamp,
                            entry.status,
                            entry.engine,
                            entry.resolved_file,
                            entry.target_label
                        );
                    }
                    ExitCode::from(EXIT_OK)
                }
            }
            Err(error) => fail(
                SelfTestError::with_message("flash_history", error),
                EXIT_CAPTURE,
            ),
        },
        Commands::Tools {
            scan,
            set,
            reset,
            json,
        } => {
            let desktop = std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(|home| PathBuf::from(home).join("Desktop"));
            if reset {
                match tools::reset_tools(None, desktop.as_deref()) {
                    Ok(overview) => {
                        if json {
                            return print_json(&overview);
                        }
                        for tool in overview.tools {
                            println!("{:?}: {:?} {:?}", tool.kind, tool.source, tool.path);
                        }
                        return ExitCode::from(EXIT_OK);
                    }
                    Err(error) => {
                        return fail(
                            SelfTestError::with_message("tools_reset", error),
                            EXIT_USAGE,
                        );
                    }
                }
            }
            if let Some(target_path) = set {
                match tools::configure_from_path(&target_path, None, desktop.as_deref()) {
                    Ok(result) => {
                        if json {
                            return print_json(&result);
                        }
                        println!(
                            "configured={:?} from={}",
                            result.matched,
                            result.resolved_from.display()
                        );
                        return ExitCode::from(EXIT_OK);
                    }
                    Err(error) => {
                        return fail(
                            SelfTestError::with_message("tools_configure", error),
                            EXIT_USAGE,
                        );
                    }
                }
            }
            if scan {
                match tools::scan_for_tools(desktop.as_deref(), true) {
                    Ok(result) => {
                        if json {
                            return print_json(&result);
                        }
                        println!("method={} saved={:?}", result.method, result.saved);
                        for tool in result.overview.tools {
                            println!("{:?}: {:?} {:?}", tool.kind, tool.source, tool.path);
                        }
                        return ExitCode::from(EXIT_OK);
                    }
                    Err(error) => {
                        return fail(
                            SelfTestError::with_message("tools_scan", error),
                            EXIT_CAPTURE,
                        );
                    }
                }
            }
            let overview = tools::tools_overview(desktop.as_deref());
            if json {
                print_json(&overview)
            } else {
                println!(
                    "everything={} config={}",
                    overview.everything_available,
                    overview
                        .config_path
                        .as_deref()
                        .map(|p| p.display().to_string())
                        .unwrap_or_else(|| "-".into())
                );
                for tool in overview.tools {
                    println!(
                        "{:?}: {:?} {}",
                        tool.kind,
                        tool.source,
                        tool.path
                            .as_deref()
                            .map(|p| p.display().to_string())
                            .unwrap_or_else(|| "-".into())
                    );
                }
                ExitCode::from(EXIT_OK)
            }
        }
    }
}

fn main() -> ExitCode {
    run()
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    #[test]
    fn legacy_yes_cannot_select_an_implicit_upgrade() {
        use spm_selftest::flash_core::FlashEngine::{MtkV5, MtkV6};
        for engine in [MtkV5, MtkV6] {
            assert!(requires_mtk_confirmation(
                None,
                cli_mtk_mode(Some(engine), None, None)
            ));
            for mode in [
                MtkFlashModeArg::DownloadOnly,
                MtkFlashModeArg::FirmwareUpgrade,
            ] {
                assert!(!requires_mtk_confirmation(
                    Some(mode),
                    cli_mtk_mode(Some(engine), None, Some(mode))
                ));
            }
        }
        assert!(!requires_mtk_confirmation(
            None,
            cli_mtk_mode(Some(MtkV6), Some("WRITE-PARTITIONS"), None)
        ));
        assert!(!requires_mtk_confirmation(
            None,
            cli_mtk_mode(None, None, None)
        ));
        assert!(!requires_mtk_confirmation(
            None,
            Some(spm_selftest::flash_core::resolve::resolve_mtk_flash_mode(
                None, true, false
            ))
        ));
    }

    #[test]
    fn obsolete_patch_duration_is_rejected() {
        assert!(Cli::try_parse_from(["cli", "capture", "--patch-valid-days", "365"]).is_err());
    }

    #[test]
    fn cli_perf_error_tag_preserves_exit_code() {
        assert_eq!(cli_perf_error_tag(EXIT_OK), None);
        assert_eq!(cli_perf_error_tag(EXIT_ENV).as_deref(), Some("exit_2"));
        assert_eq!(cli_perf_error_tag(EXIT_CAPTURE).as_deref(), Some("exit_3"));
        assert_eq!(cli_perf_error_tag(EXIT_BLOCKED).as_deref(), Some("exit_4"));
        assert_eq!(cli_perf_error_tag(EXIT_USAGE).as_deref(), Some("exit_5"));
    }

    #[test]
    fn skill_doc_matches_cli_commands_and_exit_codes() {
        let skill_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../.agents/skills/spm-selftest-cli/SKILL.md");
        let skill = std::fs::read_to_string(&skill_path).expect("read SKILL.md");
        for sub in Cli::command().get_subcommands() {
            let name = sub.get_name();
            if name == "help" {
                continue;
            }
            assert!(
                skill.contains(name),
                "SKILL.md is missing CLI subcommand '{name}'"
            );
        }
        for required in [
            "`0`",
            "`2`",
            "`3`",
            "`4`",
            "`5`",
            "--json",
            "--dry-run",
            "storageSummary",
            "v6RebootAction",
            "processExitCode",
            "writeConfirmation",
            "adbReconnect",
            "adbBootCompleted",
            "adbBuildId",
            "bytesPerSec",
            "etaSeconds",
        ] {
            assert!(
                skill.contains(required),
                "SKILL.md is missing documented contract token '{required}'"
            );
        }

        for argv in [
            vec!["spm-selftest-cli", "doctor", "--json"],
            vec!["spm-selftest-cli", "capabilities", "--json"],
            vec![
                "spm-selftest-cli",
                "flash",
                "demo.pac",
                "--dry-run",
                "--json",
            ],
            vec![
                "spm-selftest-cli",
                "flash-history",
                "--limit",
                "20",
                "--json",
            ],
            vec!["spm-selftest-cli", "tools", "--scan", "--json"],
            vec![
                "spm-selftest-cli",
                "capture",
                "--serial",
                "SN1",
                "--type",
                "ir",
                "--json",
            ],
            vec!["spm-selftest-cli", "list", "--json"],
            vec!["spm-selftest-cli", "rename", "ID1", "NEW_NAME", "--json"],
            vec!["spm-selftest-cli", "review", "ID1", "--json"],
            vec![
                "spm-selftest-cli",
                "export",
                "ID1",
                "--format",
                "md",
                "--json",
            ],
        ] {
            assert!(
                Cli::try_parse_from(&argv).is_ok(),
                "Failed to parse documented CLI invocation: {:?}",
                argv
            );
        }
    }
}
