use std::path::Path;

use rust_xlsxwriter::{Format, Workbook, XlsxError};

use super::*;

pub fn verdict_label(verdict: &str, zh: bool) -> &str {
    match (verdict, zh) {
        ("pass", true) => "通过",
        ("fail", true) => "不通过",
        ("pending", true) => "待确认",
        ("pass", false) => "Pass",
        ("fail", false) => "Fail",
        _ => {
            if zh {
                "待确认"
            } else {
                "Pending"
            }
        }
    }
}

pub fn render_markdown_report(rec: &SelfTestRecord, zh: bool) -> String {
    let model = rec.fields.get("model").map(String::as_str).unwrap_or("");
    let build = rec.fields.get("build").map(String::as_str).unwrap_or("");
    let (title, collected, serial, link, verdict, note, gms, field, value, drm, packages) = if zh {
        (
            "# 设备自测报告",
            "采集时间",
            "设备序列号",
            "项目机型 / OTA",
            "结论状态",
            "备注",
            "## GMS 与基线信息",
            "字段",
            "值",
            "## DRM 信息",
            "## 软件包与系统特性",
        )
    } else {
        (
            "# Device self-test report",
            "Collected",
            "Serial",
            "Project code / OTA",
            "Verdict",
            "Note",
            "## GMS & build",
            "Field",
            "Value",
            "## DRM information",
            "## Packages & system features",
        )
    };

    let mut lines = vec![format!("{title} · {model} · {build}"), String::new()];
    if crate::checks::is_historical_mode(rec) {
        let eval_date = crate::checks::reference_date(rec).format("%Y-%m-%d");
        lines.push(if zh {
            format!(
                "> **历史参考评估（按编译日期 {eval_date} 评估）** — 仅供历史/参考比对，不可用于当前新 GMS 送测提交。"
            )
        } else {
            format!(
                "> **Historical evaluation (as of {eval_date})** — reference only, not valid for new GMS submission today."
            )
        });
        lines.push(String::new());
    }
    lines.extend([
        format!("- **{collected}**: {}", rec.collected_at),
        format!("- **{serial}**: `{}`", rec.serial),
        format!(
            "- **{link}**: {} / {}",
            if rec.model_code.is_empty() {
                "-"
            } else {
                &rec.model_code
            },
            if rec.ota_version.is_empty() {
                "-"
            } else {
                &rec.ota_version
            }
        ),
        format!("- **{verdict}**: {}", verdict_label(&rec.verdict, zh)),
    ]);
    if let Some(p) = &rec.preflight {
        lines.push(format!(
            "
## {} · {}
",
            if zh {
                "离线预检"
            } else {
                "Offline preflight"
            },
            p.platform_hint
        ));
        lines.push(format!("    {}", p.source_path.replace(['\n', '\r'], " ")));
        for item in &p.deliverables {
            lines.push(format!(
                "- {} [{}] `{}` ({} B)",
                item.role,
                item.status,
                item.file_name.replace(['\n', '\r', '`'], " "),
                item.size_bytes
            ));
        }
        for c in &p.checks {
            lines.push(format!(
                "- [{}] {} `{}`",
                c.level,
                c.code,
                serde_json::to_string(&c.params)
                    .unwrap_or_default()
                    .replace('`', "'")
            ));
        }
    }
    if !rec.note.is_empty() {
        lines.push(format!("- **{note}**: {}", rec.note));
    }
    if !rec.review.updated_at.is_empty() {
        let confirmed = rec
            .review
            .decisions
            .values()
            .filter(|decision| decision.state == "confirmed")
            .count();
        let waived = rec
            .review
            .decisions
            .values()
            .filter(|decision| decision.state == "waived")
            .count();
        lines.push(format!(
            "- **{}**: {} · {} · {} confirmed / {} waived",
            if zh { "SPM 核对" } else { "SPM review" },
            rec.review.reviewer,
            rec.review.updated_at,
            confirmed,
            waived
        ));
    }
    let vendor_boot = &rec.artifacts.vendor_boot_debug;
    if !vendor_boot.path.is_empty() {
        lines.push(format!(
            "- **Vendor boot debug**: `{}`{}",
            vendor_boot.path.replace('`', "\\`"),
            if vendor_boot.sha256.is_empty() {
                String::new()
            } else {
                format!(" · SHA256 `{}`", vendor_boot.sha256)
            }
        ));
    }
    lines.extend([
        String::new(),
        gms.to_owned(),
        String::new(),
        format!("| {field} | {value} |"),
        "| --- | --- |".to_owned(),
    ]);
    for (k, v) in &rec.fields {
        lines.push(format!(
            "| `{k}` | `{}` |",
            v.replace('|', "\\|").replace('`', "\\`")
        ));
    }
    if let Some(layout) = &rec.launcher_layout
        && !layout.overlay_resources.is_empty()
    {
        lines.extend([
            String::new(),
            if zh {
                "## 桌面覆盖层默认配置".to_owned()
            } else {
                "## Launcher overlay defaults".to_owned()
            },
            String::new(),
            if zh {
                "| 资源键 | 值 |".to_owned()
            } else {
                "| Resource | Value |".to_owned()
            },
            "| --- | --- |".to_owned(),
        ]);
        for (k, v) in &layout.overlay_resources {
            lines.push(format!(
                "| `{k}` | `{}` |",
                v.replace('|', "\\|").replace('`', "\\`")
            ));
        }
    }
    if !rec.drm_facts.is_empty() || !rec.drm_sections.is_empty() {
        lines.extend([String::new(), drm.to_owned(), String::new()]);
        for fact in &rec.drm_facts {
            lines.push(format!("- `{fact}`"));
        }
        for sec in &rec.drm_sections {
            lines.push(format!("\n### [{}]\n```text", sec.name));
            lines.extend(sec.lines.iter().cloned());
            lines.push("```".to_owned());
        }
    }
    lines.extend([
        String::new(),
        format!(
            "{packages}\n\n- {}: **{}**\n- {}: **{}**",
            if zh { "软件包总数" } else { "Packages" },
            rec.packages.len(),
            if zh { "系统特性总数" } else { "Features" },
            rec.features.len()
        ),
    ]);
    lines.join("\n")
}

pub fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_owned()
    }
}

pub fn render_csv_ledger(summaries: &[SelfTestSummary]) -> String {
    let mut lines = vec![
        "id,collected_at,serial,model_code,ota_version,verdict,model,build,android,gms,patch,soc_vendor,soc_model,packages,features,note,review_status,reviewer,reviewed_at,vendor_boot_debug".to_owned(),
    ];
    for s in summaries {
        lines.push(
            [
                csv_escape(&s.id),
                csv_escape(&s.collected_at),
                csv_escape(&s.serial),
                csv_escape(&s.model_code),
                csv_escape(&s.ota_version),
                csv_escape(&s.verdict),
                csv_escape(&s.model),
                csv_escape(&s.build),
                csv_escape(&s.android),
                csv_escape(&s.gms),
                csv_escape(&s.patch),
                csv_escape(&s.soc_vendor),
                csv_escape(&s.soc_model),
                s.package_count.to_string(),
                s.feature_count.to_string(),
                csv_escape(&s.note),
                csv_escape(&s.review_status),
                csv_escape(&s.reviewer),
                csv_escape(&s.reviewed_at),
                csv_escape(&s.vendor_boot_debug),
            ]
            .join(","),
        );
    }
    lines.join("\r\n")
}

fn add_xlsx_sheet<'a>(
    workbook: &mut Workbook,
    name: &str,
    columns: &[(&str, u16)],
    rows: impl IntoIterator<Item = impl IntoIterator<Item = &'a str>>,
) -> Result<(), XlsxError> {
    let sheet = workbook.add_worksheet().set_name(name)?;
    sheet.set_freeze_panes(1, 0)?;
    let heading = Format::new().set_bold();
    for (col, &(label, width)) in columns.iter().enumerate() {
        sheet.set_column_width(col as u16, width)?;
        sheet.write_string_with_format(0, col as u16, label, &heading)?;
    }
    let mut last_row = 0;
    for (row, values) in (1..).zip(rows) {
        for (col, value) in values.into_iter().enumerate() {
            sheet.write_string(row, col as u16, value)?;
        }
        last_row = row;
    }
    if last_row > 0 {
        sheet.autofilter(0, 0, last_row, columns.len() as u16 - 1)?;
    }
    Ok(())
}

#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct XlsxOptions {
    pub filename: String,
    pub sheet_names: [String; 4],
    pub fields: Option<Vec<String>>,
    pub drm_columns: Option<Vec<DrmColumn>>,
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrmColumn {
    Section,
    Content,
}

pub fn xlsx_file_name(base_name: &str, rec: &SelfTestRecord, template: &str) -> String {
    let template = template.trim();
    let name = if template.is_empty() {
        base_name.to_owned()
    } else {
        let model = rec.fields.get("model").map_or("device", String::as_str);
        template
            .split_inclusive('}')
            .map(|part| {
                if let Some(prefix) = part.strip_suffix("{model}") {
                    format!("{prefix}{model}")
                } else if let Some(prefix) = part.strip_suffix("{id}") {
                    format!("{prefix}{}", rec.id)
                } else {
                    part.to_owned()
                }
            })
            .collect::<String>()
    };
    let stem = name
        .rsplit_once('.')
        .filter(|(_, extension)| extension.eq_ignore_ascii_case("xlsx"))
        .map_or(name.as_str(), |(stem, _)| stem);
    format!("{}.xlsx", sanitize_name(stem))
}

pub fn write_xlsx_report(
    path: &Path,
    rec: &SelfTestRecord,
    zh: bool,
    options: &XlsxOptions,
) -> Result<(), SelfTestError> {
    use std::sync::atomic::{AtomicU64, Ordering};

    static XLSX_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    let mut workbook = build_xlsx_workbook(rec, zh, options)
        .map_err(|error| SelfTestError::with_message("export_failed", error.to_string()))?;

    let Some(parent) = path.parent() else {
        return workbook
            .save(path)
            .map_err(|error| SelfTestError::with_message("export_failed", error.to_string()));
    };
    if !parent.as_os_str().is_empty() {
        std::fs::create_dir_all(parent)
            .map_err(|error| SelfTestError::with_message("export_failed", error.to_string()))?;
    }
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("report.xlsx");
    let seq = XLSX_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{name}.tmp-{}-{seq}", std::process::id()));
    if let Err(error) = workbook.save(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(SelfTestError::with_message(
            "export_failed",
            error.to_string(),
        ));
    }

    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_REPLACE_EXISTING, MoveFileExW};

        let src: Vec<u16> = tmp_path.as_os_str().encode_wide().chain([0]).collect();
        let dst: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let ok = unsafe { MoveFileExW(src.as_ptr(), dst.as_ptr(), MOVEFILE_REPLACE_EXISTING) };
        if ok == 0 {
            let err = std::io::Error::last_os_error();
            let _ = std::fs::remove_file(&tmp_path);
            return Err(SelfTestError::with_message(
                "export_failed",
                err.to_string(),
            ));
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        std::fs::rename(&tmp_path, path).map_err(|error| {
            let _ = std::fs::remove_file(&tmp_path);
            SelfTestError::with_message("export_failed", error.to_string())
        })
    }
}

fn build_xlsx_workbook(
    rec: &SelfTestRecord,
    zh: bool,
    options: &XlsxOptions,
) -> Result<Workbook, XlsxError> {
    let label = |chinese, english| if zh { chinese } else { english };
    let sheet_name = |index: usize, chinese, english| {
        let custom = options.sheet_names[index].trim();
        if custom.is_empty() {
            label(chinese, english)
        } else {
            custom
        }
    };
    let mut workbook = Workbook::new();
    let tags = rec
        .tags
        .iter()
        .map(|tag| tag.trim())
        .filter(|tag| !tag.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    let baseline_id = match rec.baseline_id.trim() {
        "__none__" | "__auto__" => "",
        id => id,
    };
    let (expiry, lock) = if rec.rules_version < 2 {
        let expiry = rec
            .checks
            .iter()
            .find(|check| {
                matches!(
                    check.code.as_str(),
                    "patch_valid" | "patch_expiring" | "patch_expired"
                )
            })
            .and_then(|check| check.params.get("expiry"))
            .cloned()
            .unwrap_or_default();
        (expiry, String::new())
    } else {
        let lock = if crate::self_test::effective_mada_lock_scope(rec) == "not_applicable" {
            String::new()
        } else {
            crate::checks::patch_mada_lock_date(rec)
                .map(|day| day.to_string())
                .unwrap_or_default()
        };
        (
            crate::checks::patch_expiry(rec)
                .map(|day| day.to_string())
                .unwrap_or_default(),
            lock,
        )
    };
    let evaluation_banner = if crate::checks::is_historical_mode(rec) {
        let eval_date = crate::checks::reference_date(rec).format("%Y-%m-%d");
        if zh {
            format!(
                "历史参考评估（按编译日期 {eval_date} 评估）— 仅供历史/参考比对，不可用于当前新 GMS 送测提交"
            )
        } else {
            format!(
                "Historical evaluation (as of {eval_date}) — reference only, not valid for new GMS submission today"
            )
        }
    } else if zh {
        "当前送测标准".to_owned()
    } else {
        "Current release".to_owned()
    };
    let metadata = [
        ("@id", label("记录 ID", "Record ID"), rec.id.as_str()),
        ("@name", label("记录名称", "Record name"), &rec.name),
        (
            "@evaluation_mode",
            label("评估模式", "Evaluation mode"),
            &evaluation_banner,
        ),
        (
            "@collected_at",
            label("采集时间", "Collected"),
            &rec.collected_at,
        ),
        ("@serial", label("设备序列号", "Serial"), &rec.serial),
        ("@test_type", label("送测类型", "Test type"), &rec.test_type),
        (
            "@model_code",
            label("项目机型", "Project code"),
            &rec.model_code,
        ),
        (
            "@ota_version",
            label("OTA 版本", "OTA version"),
            &rec.ota_version,
        ),
        (
            "@baseline_id",
            label("基线记录 ID", "Baseline record ID"),
            baseline_id,
        ),
        (
            "@patch_reference",
            label("补丁基准日", "Patch reference date"),
            &rec.patch_reference,
        ),
        (
            "@patch_expiry",
            label("补丁截止日", "Patch expiry date"),
            &expiry,
        ),
        (
            "@patch_lock_date",
            label("锁 MADA 日", "MADA lock date"),
            &lock,
        ),
        (
            "@verdict",
            label("结论状态", "Verdict"),
            verdict_label(&rec.verdict, zh),
        ),
        ("@tags", label("标签", "Tags"), &tags),
        ("@note", label("备注", "Note"), &rec.note),
    ];
    let mut rows: Vec<_> = match &options.fields {
        Some(fields) => fields
            .iter()
            .flat_map(|key| {
                if key == "@patch_valid_days" {
                    vec!["@patch_expiry", "@patch_lock_date"]
                } else {
                    vec![key.as_str()]
                }
            })
            .map(|key| {
                metadata
                    .iter()
                    .find(|(id, _, _)| *id == key)
                    .map(|&(_, name, value)| [name, value])
                    .unwrap_or_else(|| [key, rec.fields.get(key).map_or("", String::as_str)])
            })
            .collect(),
        None => metadata
            .iter()
            .map(|&(_, name, value)| [name, value])
            .chain(
                rec.fields
                    .iter()
                    .map(|(key, value)| [key.as_str(), value.as_str()]),
            )
            .collect(),
    };
    rows.retain(|[_, value]| !value.trim().is_empty());
    for [field, _] in &mut rows {
        *field = match *field {
            "model" => label("设备型号", "Device model"),
            "device" => label("设备代号", "Device code"),
            _ => *field,
        };
    }
    add_xlsx_sheet(
        &mut workbook,
        sheet_name(0, "GMS 与基线", "GMS & Baseline"),
        &[(label("字段", "Field"), 30), (label("值", "Value"), 85)],
        rows,
    )?;

    if let Some(p) = &rec.preflight {
        let mut rows = vec![[
            label("来源", "Source").to_owned(),
            p.platform_hint.clone(),
            p.source_path.clone(),
            String::new(),
            String::new(),
        ]];
        rows.extend(p.deliverables.iter().map(|d| {
            [
                d.role.clone(),
                d.status.clone(),
                d.file_name.clone(),
                d.size_bytes.to_string(),
                d.zip_entries.map(|v| v.to_string()).unwrap_or_default(),
            ]
        }));
        rows.extend(p.checks.iter().map(|c| {
            [
                c.code.clone(),
                c.level.clone(),
                serde_json::to_string(&c.params).unwrap_or_default(),
                String::new(),
                String::new(),
            ]
        }));
        let title = label("交付物", "Deliverables");
        let mut name = title.to_owned();
        let mut suffix = 2;
        while options
            .sheet_names
            .iter()
            .any(|s| s.trim().eq_ignore_ascii_case(&name))
        {
            name = format!("{title} {suffix}");
            suffix += 1;
        }
        add_xlsx_sheet(
            &mut workbook,
            &name,
            &[
                (label("项目", "Item"), 35),
                (label("状态", "Status"), 16),
                (label("文件或详情", "File or details"), 78),
                (label("字节", "Bytes"), 16),
                (label("条目", "Entries"), 12),
            ],
            rows.iter().map(|row| row.each_ref().map(String::as_str)),
        )?;
    } else {
        let facts = rec
            .drm_facts
            .iter()
            .map(|fact| [label("关键项", "Key facts"), fact.as_str()]);
        let sections = rec.drm_sections.iter().flat_map(|section| {
            section
                .lines
                .iter()
                .map(|line| [section.name.as_str(), line.as_str()])
        });
        let drm_columns = options
            .drm_columns
            .as_deref()
            .filter(|columns| !columns.is_empty())
            .unwrap_or(&[DrmColumn::Section, DrmColumn::Content]);
        let columns: Vec<_> = drm_columns
            .iter()
            .map(|column| match column {
                DrmColumn::Section => (label("分组", "Section"), 30),
                DrmColumn::Content => (label("内容", "Content"), 100),
            })
            .collect();
        add_xlsx_sheet(
            &mut workbook,
            sheet_name(1, "DRM 信息", "DRM Information"),
            &columns,
            facts
                .chain(sections)
                .filter(|[_, content]| !content.trim().is_empty())
                .map(|[section, content]| {
                    drm_columns.iter().map(move |column| match column {
                        DrmColumn::Section => section,
                        DrmColumn::Content => content,
                    })
                }),
        )?;
    }
    add_xlsx_sheet(
        &mut workbook,
        sheet_name(2, "软件包", "Packages"),
        &[(
            if rec.preflight.is_some() {
                label("预置应用路径", "Preload path")
            } else {
                label("包名", "Package name")
            },
            70,
        )],
        rec.packages
            .iter()
            .filter(|package| !package.trim().is_empty())
            .map(|package| [package.as_str()]),
    )?;
    add_xlsx_sheet(
        &mut workbook,
        sheet_name(3, "系统特性", "System Features"),
        &[(label("特性", "Feature"), 70)],
        rec.features
            .iter()
            .filter(|feature| !feature.trim().is_empty())
            .map(|feature| [feature.as_str()]),
    )?;
    Ok(workbook)
}

pub fn write_utf8_bom(path: &Path, content: &str) -> Result<(), SelfTestError> {
    write_encoded(path, content, "bom")
}

pub fn encode_text(content: &str, encoding: &str) -> Vec<u8> {
    match encoding {
        "utf8" | "utf-8" => content.as_bytes().to_vec(),
        "gbk" | "gb18030" => encoding_rs::GBK.encode(content).0.into_owned(),
        _ => {
            let mut bytes = vec![0xEF, 0xBB, 0xBF];
            bytes.extend_from_slice(content.as_bytes());
            bytes
        }
    }
}

pub fn write_encoded(path: &Path, content: &str, encoding: &str) -> Result<(), SelfTestError> {
    write_atomic(path, &encode_text(content, encoding))
        .map_err(|_| SelfTestError::new("export_failed"))
}

pub fn write_txt4_bundle(
    out_dir: &Path,
    rec: &SelfTestRecord,
    encoding: &str,
) -> Result<(), SelfTestError> {
    std::fs::create_dir_all(out_dir).map_err(|_| SelfTestError::new("export_failed"))?;
    let mut gms = vec![
        "SPM Self-Test - gms.txt".to_owned(),
        format!("Generated: {}", rec.collected_at),
        format!("Device:    {}", rec.serial),
        format!("adb:       {}", rec.adb_version),
        String::new(),
    ];
    for (k, v) in &rec.fields {
        gms.push(format!("{k:<14}: {v}"));
    }
    write_encoded(&out_dir.join("gms.txt"), &gms.join("\r\n"), encoding)?;

    let mut drm = vec![
        "SPM Self-Test - drm.txt".to_owned(),
        format!("Generated: {}", rec.collected_at),
        format!("Device:    {}", rec.serial),
        String::new(),
    ];
    if !rec.drm_facts.is_empty() {
        drm.push("[key facts]".to_owned());
        drm.extend(rec.drm_facts.iter().cloned());
        drm.push(String::new());
    }
    for sec in &rec.drm_sections {
        drm.push(format!("[{}]", sec.name));
        drm.extend(sec.lines.iter().cloned());
        drm.push(String::new());
    }
    write_encoded(&out_dir.join("drm.txt"), &drm.join("\r\n"), encoding)?;
    write_encoded(
        &out_dir.join("package.txt"),
        &rec.packages.join("\r\n"),
        encoding,
    )?;
    write_encoded(
        &out_dir.join("features.txt"),
        &rec.features.join("\r\n"),
        encoding,
    )?;
    Ok(())
}
