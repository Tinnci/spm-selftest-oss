use std::collections::BTreeSet;

use super::*;

fn non_empty_value(value: Option<&str>) -> Option<&str> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty() && *v != "(not set)")
}

fn model_key(raw: &str) -> String {
    raw.split([' ', '_'])
        .filter(|v| !v.is_empty())
        .map(str::to_lowercase)
        .collect::<Vec<_>>()
        .join(" ")
}

fn code_key(raw: Option<&str>) -> Option<String> {
    non_empty_value(raw).map(str::to_ascii_lowercase)
}

fn record_model_key(record: &SelfTestRecord) -> Option<String> {
    non_empty_value(record.fields.get("model").map(String::as_str))
        .map(model_key)
        .filter(|v| !v.is_empty())
}

fn record_device_key(record: &SelfTestRecord) -> Option<String> {
    code_key(record.fields.get("device").map(String::as_str)).or_else(|| {
        code_key(
            record
                .cdd_props
                .get("ro.product.device")
                .map(String::as_str),
        )
    })
}

fn record_soc_key(record: &SelfTestRecord) -> Option<String> {
    code_key(record.fields.get("soc_model").map(String::as_str))
}

fn summary_model_key(item: &SelfTestSummary) -> Option<String> {
    non_empty_value(Some(&item.model))
        .map(model_key)
        .filter(|v| !v.is_empty())
}

fn opt_conflict(a: Option<&str>, b: Option<&str>) -> bool {
    matches!((a, b), (Some(left), Some(right)) if left != right)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum MatchGrade {
    Conflict = 0,
    Ambiguous = 1,
    Weak = 2,
    Compatible = 3,
    Exact = 4,
    Confirmed = 5,
}

impl MatchGrade {
    fn rank(self) -> u8 {
        match self {
            Self::Conflict | Self::Ambiguous | Self::Weak => 0,
            Self::Compatible => 1,
            Self::Exact => 2,
            Self::Confirmed => 3,
        }
    }
}

struct IdentityContext {
    chips: BTreeSet<String>,
    projects: BTreeSet<String>,
}

fn eligible_summary_candidate(record: &SelfTestRecord, item: &SelfTestSummary) -> bool {
    if item.id == record.id || item.is_preflight != record.preflight.is_some() {
        return false;
    }
    if record.preflight.as_ref().is_some_and(|p| !p.metadata_ready) {
        return false;
    }
    if item.is_preflight
        && non_empty_value(Some(&item.build)).is_none()
        && non_empty_value(Some(&item.fingerprint)).is_none()
    {
        return false;
    }
    true
}

fn build_identity_context(record: &SelfTestRecord, index: &[SelfTestSummary]) -> IdentityContext {
    let rec_model = record_model_key(record);
    let rec_device = record_device_key(record);
    let rec_chip = record_soc_key(record);
    let mut chips = BTreeSet::new();
    let mut projects = BTreeSet::new();

    if let Some(rm) = rec_model.as_deref() {
        for item in index {
            if !eligible_summary_candidate(record, item) {
                continue;
            }
            if summary_model_key(item).as_deref() != Some(rm) {
                continue;
            }
            let item_device = code_key(Some(&item.device));
            if opt_conflict(rec_device.as_deref(), item_device.as_deref()) {
                continue;
            }
            let item_chip = code_key(Some(&item.soc_model));
            if let Some(chip) = &item_chip {
                chips.insert(chip.clone());
            }
            if opt_conflict(rec_chip.as_deref(), item_chip.as_deref()) {
                continue;
            }
            if let Some(project) = code_key(Some(&item.model_code)) {
                projects.insert(project);
            }
        }
    }
    if let Some(chip) = rec_chip {
        chips.insert(chip);
    }
    if let Some(project) = code_key(Some(&record.model_code)) {
        projects.insert(project);
    }
    IdentityContext { chips, projects }
}

fn match_grade(
    record: &SelfTestRecord,
    item: &SelfTestSummary,
    context: Option<&IdentityContext>,
) -> MatchGrade {
    if !eligible_summary_candidate(record, item) {
        return MatchGrade::Conflict;
    }
    let rec_model = record_model_key(record);
    let item_model = summary_model_key(item);
    let rec_device = record_device_key(record);
    let item_device = code_key(Some(&item.device));
    let rec_chip = record_soc_key(record);
    let item_chip = code_key(Some(&item.soc_model));
    let rec_code = code_key(Some(&record.model_code));
    let item_code = code_key(Some(&item.model_code));

    if opt_conflict(rec_model.as_deref(), item_model.as_deref())
        || opt_conflict(rec_device.as_deref(), item_device.as_deref())
        || opt_conflict(rec_chip.as_deref(), item_chip.as_deref())
        || opt_conflict(rec_code.as_deref(), item_code.as_deref())
    {
        return MatchGrade::Conflict;
    }
    if rec_model.is_none() || item_model.is_none() {
        return MatchGrade::Weak;
    }

    let known_chip = rec_chip.is_some() && item_chip.is_some();
    let confirmed = rec_code.is_some() && item_code.is_some();
    if let Some(ctx) = context
        && ((!known_chip && ctx.chips.len() > 1) || (!confirmed && ctx.projects.len() > 1))
    {
        return MatchGrade::Ambiguous;
    }
    let both_devices = rec_device.is_some() && item_device.is_some();
    if !both_devices && !confirmed {
        return MatchGrade::Weak;
    }
    if !both_devices || !known_chip {
        return MatchGrade::Compatible;
    }
    if confirmed {
        MatchGrade::Confirmed
    } else {
        MatchGrade::Exact
    }
}

pub(super) fn records_conflict(record: &SelfTestRecord, baseline: &SelfTestRecord) -> bool {
    if baseline.id == record.id || baseline.preflight.is_some() != record.preflight.is_some() {
        return true;
    }
    if record.preflight.as_ref().is_some_and(|p| !p.metadata_ready)
        || baseline
            .preflight
            .as_ref()
            .is_some_and(|p| !p.metadata_ready)
    {
        return true;
    }
    if baseline.preflight.is_some()
        && non_empty_value(baseline.fields.get("build").map(String::as_str)).is_none()
        && non_empty_value(baseline.fields.get("fingerprint").map(String::as_str)).is_none()
    {
        return true;
    }
    let rec_model = record_model_key(record);
    let base_model = record_model_key(baseline);
    if rec_model.is_none() || base_model.is_none() {
        return true;
    }
    opt_conflict(rec_model.as_deref(), base_model.as_deref())
        || opt_conflict(
            record_device_key(record).as_deref(),
            record_device_key(baseline).as_deref(),
        )
        || opt_conflict(
            record_soc_key(record).as_deref(),
            record_soc_key(baseline).as_deref(),
        )
        || opt_conflict(
            code_key(Some(&record.model_code)).as_deref(),
            code_key(Some(&baseline.model_code)).as_deref(),
        )
}

pub fn select_auto_baseline_id<'a>(
    record: &SelfTestRecord,
    index: &'a [SelfTestSummary],
) -> Option<&'a str> {
    let context = build_identity_context(record, index);
    let scored: Vec<(&SelfTestSummary, u8)> = index
        .iter()
        .filter_map(|item| {
            let rank = match_grade(record, item, Some(&context)).rank();
            (rank > 0).then_some((item, rank))
        })
        .collect();
    if scored.is_empty() {
        return None;
    }

    let record_base_os = [
        record.fields.get("base_os"),
        record.fields.get("baseos"),
        record.cdd_props.get("ro.build.version.base_os"),
    ]
    .into_iter()
    .find_map(|v| non_empty_value(v.map(String::as_str)));
    if let Some(base_os) = record_base_os {
        let base_os_match = scored
            .iter()
            .filter(|(item, _)| non_empty_value(Some(&item.fingerprint)) == Some(base_os))
            .max_by(|(a, a_rank), (b, b_rank)| {
                (
                    a_rank,
                    a.locked_baseline,
                    a.build_type.eq_ignore_ascii_case("user"),
                    a.collected_at.as_str(),
                )
                    .cmp(&(
                        b_rank,
                        b.locked_baseline,
                        b.build_type.eq_ignore_ascii_case("user"),
                        b.collected_at.as_str(),
                    ))
            });
        if let Some((chosen, _)) = base_os_match {
            return Some(chosen.id.as_str());
        }
    }

    let locked = scored
        .iter()
        .filter(|(item, _)| item.locked_baseline && item.collected_at <= record.collected_at)
        .max_by(|(a, a_rank), (b, b_rank)| {
            (a_rank, a.collected_at.as_str()).cmp(&(b_rank, b.collected_at.as_str()))
        });
    if let Some((chosen, _)) = locked {
        return Some(chosen.id.as_str());
    }
    scored
        .iter()
        .filter(|(item, _)| item.collected_at < record.collected_at)
        .max_by(|(a, a_rank), (b, b_rank)| {
            (a_rank, a.collected_at.as_str()).cmp(&(b_rank, b.collected_at.as_str()))
        })
        .map(|(item, _)| item.id.as_str())
}

pub fn baseline_for(record: &SelfTestRecord, index: &[SelfTestSummary]) -> Option<SelfTestRecord> {
    let explicit = record.baseline_id.trim();
    if explicit == "__none__" {
        return None;
    }
    if !explicit.is_empty()
        && let Ok(base) = load_record_for_analysis(explicit)
    {
        return (!records_conflict(record, &base)).then_some(base);
    }
    let candidate_id = select_auto_baseline_id(record, index)?;
    load_record_for_analysis(candidate_id).ok()
}

pub fn baseline_for_review(
    record: &SelfTestRecord,
    baseline_id: Option<&str>,
    index: &[SelfTestSummary],
) -> Option<SelfTestRecord> {
    if let Some(id) = baseline_id.map(str::trim).filter(|value| !value.is_empty()) {
        if id == "__none__" {
            return None;
        }
        if let Ok(base) = load_record_for_analysis(id) {
            return (!records_conflict(record, &base)).then_some(base);
        }
        return baseline_for(record, index);
    }
    baseline_for(record, index)
}

pub fn review_plan_for(
    record: &SelfTestRecord,
    baseline_id: Option<&str>,
    index: &[SelfTestSummary],
) -> review::ReviewPlan {
    let baseline = baseline_for_review(record, baseline_id, index);
    let diff = baseline.as_ref().map(|base| compute_diff(base, record));
    review::build_plan(record, baseline.as_ref(), diff.as_ref())
}

fn inventory(values: &[String], mixed: bool) -> BTreeSet<&str> {
    if mixed {
        BTreeSet::new()
    } else {
        values.iter().map(String::as_str).collect()
    }
}

pub fn compute_diff(left: &SelfTestRecord, right: &SelfTestRecord) -> SelfTestDiff {
    let mixed_sources = left.preflight.is_some() != right.preflight.is_some();
    let mut keys = BTreeSet::new();
    keys.extend(left.fields.keys().cloned());
    keys.extend(right.fields.keys().cloned());

    let mut field_changes = Vec::new();
    let mut newly_tracked_fields = Vec::new();
    for key in keys {
        if mixed_sources
            && [left, right]
                .iter()
                .any(|rec| non_empty_value(rec.fields.get(&key).map(String::as_str)).is_none())
        {
            continue;
        }
        match (left.fields.get(&key), right.fields.get(&key)) {
            (Some(l), Some(r)) if l != r => {
                field_changes.push(SelfTestFieldDiff {
                    key,
                    left: l.clone(),
                    right: r.clone(),
                });
            }
            (None, Some(r)) => {
                newly_tracked_fields.push(SelfTestFieldDiff {
                    key,
                    left: String::new(),
                    right: r.clone(),
                });
            }
            (Some(l), None) => {
                newly_tracked_fields.push(SelfTestFieldDiff {
                    key,
                    left: l.clone(),
                    right: String::new(),
                });
            }
            _ => {}
        }
    }

    let left_drm: BTreeSet<&str> = inventory(&left.drm_facts, mixed_sources);
    let right_drm: BTreeSet<&str> = inventory(&right.drm_facts, mixed_sources);
    let drm_facts_added = right_drm
        .difference(&left_drm)
        .map(|s| (*s).to_owned())
        .collect();
    let drm_facts_removed = left_drm
        .difference(&right_drm)
        .map(|s| (*s).to_owned())
        .collect();

    let left_pkgs: BTreeSet<&str> = inventory(&left.packages, mixed_sources);
    let right_pkgs: BTreeSet<&str> = inventory(&right.packages, mixed_sources);
    let packages_added: Vec<String> = right_pkgs
        .difference(&left_pkgs)
        .map(|s| (*s).to_owned())
        .collect();
    let packages_removed: Vec<String> = left_pkgs
        .difference(&right_pkgs)
        .map(|s| (*s).to_owned())
        .collect();
    let packages_same: Vec<String> = left_pkgs
        .intersection(&right_pkgs)
        .map(|s| (*s).to_owned())
        .collect();
    let packages_unchanged = packages_same.len();

    let left_feats: BTreeSet<&str> = inventory(&left.features, mixed_sources);
    let right_feats: BTreeSet<&str> = inventory(&right.features, mixed_sources);
    let features_added: Vec<String> = right_feats
        .difference(&left_feats)
        .map(|s| (*s).to_owned())
        .collect();
    let features_removed: Vec<String> = left_feats
        .difference(&right_feats)
        .map(|s| (*s).to_owned())
        .collect();
    let features_same: Vec<String> = left_feats
        .intersection(&right_feats)
        .map(|s| (*s).to_owned())
        .collect();
    let features_unchanged = features_same.len();

    let key_fields = ["build", "gms", "patch", "baseos", "fingerprint"]
        .iter()
        .map(|key| SelfTestFieldDiff {
            key: (*key).to_owned(),
            left: left.fields.get(*key).cloned().unwrap_or_default(),
            right: right.fields.get(*key).cloned().unwrap_or_default(),
        })
        .collect();

    let mut overlay_keys = BTreeSet::new();
    if let Some(layout) = &left.launcher_layout {
        overlay_keys.extend(layout.overlay_resources.keys().cloned());
    }
    if let Some(layout) = &right.launcher_layout {
        overlay_keys.extend(layout.overlay_resources.keys().cloned());
    }
    let mut launcher_overlay_diffs = Vec::new();
    let mut newly_tracked_overlays = Vec::new();
    for key in overlay_keys {
        let left_val = left
            .launcher_layout
            .as_ref()
            .and_then(|layout| layout.overlay_resources.get(&key));
        let right_val = right
            .launcher_layout
            .as_ref()
            .and_then(|layout| layout.overlay_resources.get(&key));
        match (left_val, right_val) {
            (Some(l), Some(r)) if l != r => {
                launcher_overlay_diffs.push(SelfTestFieldDiff {
                    key,
                    left: l.clone(),
                    right: r.clone(),
                });
            }
            (None, Some(r)) => {
                newly_tracked_overlays.push(SelfTestFieldDiff {
                    key,
                    left: String::new(),
                    right: r.clone(),
                });
            }
            (Some(l), None) => {
                newly_tracked_overlays.push(SelfTestFieldDiff {
                    key,
                    left: l.clone(),
                    right: String::new(),
                });
            }
            _ => {}
        }
    }

    let cdd_props_left_present = !left.cdd_props.is_empty();
    let cdd_props_right_present = !right.cdd_props.is_empty();
    let mut cdd_prop_diffs = Vec::new();
    let mut cdd_readonly_props = Vec::new();
    if cdd_props_left_present && cdd_props_right_present {
        let mut prop_keys = BTreeSet::new();
        prop_keys.extend(left.cdd_props.keys().cloned());
        prop_keys.extend(right.cdd_props.keys().cloned());
        for key in prop_keys {
            let l = left.cdd_props.get(&key).map(String::as_str).unwrap_or("");
            let r = right.cdd_props.get(&key).map(String::as_str).unwrap_or("");
            if l != r && (!mixed_sources || (!l.is_empty() && !r.is_empty())) {
                cdd_prop_diffs.push(SelfTestFieldDiff {
                    key,
                    left: l.to_owned(),
                    right: r.to_owned(),
                });
            }
        }
    } else if cdd_props_left_present {
        for (key, val) in &left.cdd_props {
            cdd_readonly_props.push(SelfTestFieldDiff {
                key: key.clone(),
                left: val.clone(),
                right: String::new(),
            });
        }
    } else if cdd_props_right_present {
        for (key, val) in &right.cdd_props {
            cdd_readonly_props.push(SelfTestFieldDiff {
                key: key.clone(),
                left: String::new(),
                right: val.clone(),
            });
        }
    }

    SelfTestDiff {
        mixed_sources,
        left_id: left.id.clone(),
        right_id: right.id.clone(),
        field_changes,
        newly_tracked_fields,
        key_fields,
        drm_facts_added,
        drm_facts_removed,
        packages_added,
        packages_removed,
        packages_unchanged,
        packages_same,
        features_added,
        features_removed,
        features_unchanged,
        features_same,
        launcher_overlay_diffs,
        newly_tracked_overlays,
        cdd_prop_diffs,
        cdd_readonly_props,
        cdd_props_left_present,
        cdd_props_right_present,
    }
}

#[cfg(test)]
mod baseline_identity_tests {
    use super::*;

    fn sample_summary(id: &str, code: &str, soc: &str, ts: &str) -> SelfTestSummary {
        super::super::summary_of(&sample_record(id, code, "demo_a", soc, ts))
    }

    fn sample_record(id: &str, code: &str, device: &str, soc: &str, ts: &str) -> SelfTestRecord {
        let mut fields = BTreeMap::new();
        fields.insert("model".into(), "Demo_Phone".into());
        fields.insert("device".into(), device.into());
        fields.insert("soc_model".into(), soc.into());
        fields.insert("build".into(), "B1".into());
        fields.insert("buildtype".into(), "user".into());
        fields.insert("fingerprint".into(), "fp/1".into());
        SelfTestRecord {
            id: id.into(),
            collected_at: ts.into(),
            name: "Demo".into(),
            serial: "ser".into(),
            adb_path: String::new(),
            adb_version: String::new(),
            note: String::new(),
            test_type: "SMR".into(),
            tags: Vec::new(),
            model_code: code.into(),
            ota_version: String::new(),
            verdict: "pending".into(),
            baseline_id: String::new(),
            locked_baseline: false,
            evaluation_mode: String::new(),
            build_date_utc: None,
            patch_reference: String::new(),
            patch_valid_days: 90,
            rules_version: crate::checks::CHECK_RULES_VERSION,
            checks: Vec::new(),
            fields,
            cdd_props: BTreeMap::new(),
            drm_facts: Vec::new(),
            drm_sections: Vec::new(),
            packages: Vec::new(),
            features: Vec::new(),
            launcher_layout: None,
            preflight: None,
            hardware: None,
            review: super::super::ReviewLedger::default(),
            artifacts: super::super::Artifacts::default(),
        }
    }

    #[test]
    fn refuses_auto_baseline_when_multiple_projects_exist_for_unlabelled_record() {
        let cur = sample_record("cur", "", "demo_a", "chip-a", "2026-03-01");
        let a = sample_summary("a", "PROJECT-A", "chip-a", "2026-01-01");
        let mut b = sample_summary("b", "PROJECT-B", "chip-a", "2026-02-01");
        b.locked_baseline = true;
        assert_eq!(select_auto_baseline_id(&cur, &[a, b]), None);
    }

    #[test]
    fn ranks_complete_hardware_match_above_newer_missing_chip_record() {
        let cur = sample_record("cur", "PROJECT-A", "demo_a", "chip-a", "2026-03-01");
        let complete = sample_summary("complete", "PROJECT-A", "chip-a", "2026-01-01");
        let partial = sample_summary("partial", "PROJECT-A", "", "2026-02-01");
        assert_eq!(
            select_auto_baseline_id(&cur, &[complete, partial]),
            Some("complete")
        );
    }

    #[test]
    fn falls_back_to_cdd_device_when_fields_device_is_not_set() {
        let mut cur = sample_record("cur", "PROJECT-A", "(not set)", "chip-a", "2026-03-01");
        cur.cdd_props
            .insert("ro.product.device".into(), "demo_b".into());
        let a = sample_summary("a", "PROJECT-A", "chip-a", "2026-01-01");
        assert_eq!(select_auto_baseline_id(&cur, &[a]), None);
    }

    #[test]
    fn records_conflict_detects_changed_project_or_hardware_on_saved_baseline() {
        let cur = sample_record("cur", "PROJECT-B", "demo_a", "chip-a", "2026-03-01");
        let base_a = sample_record("a", "PROJECT-A", "demo_a", "chip-a", "2026-01-01");
        let base_b = sample_record("b", "PROJECT-B", "demo_a", "chip-a", "2026-01-01");
        assert!(records_conflict(&cur, &base_a));
        assert!(!records_conflict(&cur, &base_b));
    }
}
