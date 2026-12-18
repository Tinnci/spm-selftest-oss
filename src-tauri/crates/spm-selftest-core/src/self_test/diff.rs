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

fn same_model_record(record: &SelfTestRecord, item: &SelfTestSummary) -> bool {
    if item.id == record.id || item.is_preflight != record.preflight.is_some() {
        return false;
    }
    if item.is_preflight
        && (record.preflight.as_ref().is_some_and(|p| !p.metadata_ready)
            || (non_empty_value(Some(&item.build)).is_none()
                && non_empty_value(Some(&item.fingerprint)).is_none()))
    {
        return false;
    }
    let rec_code = non_empty_value(Some(&record.model_code));
    let item_code = non_empty_value(Some(&item.model_code));
    if let (Some(a), Some(b)) = (rec_code, item_code)
        && !a.eq_ignore_ascii_case(b)
    {
        return false;
    }
    if let (Some(a), Some(b)) = (
        non_empty_value(record.fields.get("soc_model").map(String::as_str)),
        non_empty_value(Some(&item.soc_model)),
    ) && !a.eq_ignore_ascii_case(b)
    {
        return false;
    }
    let rec_model = non_empty_value(record.fields.get("model").map(String::as_str));
    let item_model = non_empty_value(Some(&item.model));
    let Some((rm, im)) = rec_model.zip(item_model) else {
        return false;
    };
    if model_key(rm).is_empty() || model_key(rm) != model_key(im) {
        return false;
    }
    let rec_device = non_empty_value(
        record
            .fields
            .get("device")
            .or_else(|| record.cdd_props.get("ro.product.device"))
            .map(String::as_str),
    );
    let item_device = non_empty_value(Some(&item.device));
    match (rec_device, item_device) {
        (Some(rd), Some(id)) => rd.eq_ignore_ascii_case(id),
        _ => true,
    }
}

pub fn select_auto_baseline_id<'a>(
    record: &SelfTestRecord,
    index: &'a [SelfTestSummary],
) -> Option<&'a str> {
    let record_base_os = [
        record.fields.get("base_os"),
        record.fields.get("baseos"),
        record.cdd_props.get("ro.build.version.base_os"),
    ]
    .into_iter()
    .find_map(|v| non_empty_value(v.map(String::as_str)));
    if let Some(base_os) = record_base_os {
        let base_os_match = index
            .iter()
            .filter(|item| {
                same_model_record(record, item)
                    && non_empty_value(Some(&item.fingerprint)) == Some(base_os)
            })
            .max_by(|a, b| {
                (
                    a.locked_baseline,
                    a.build_type.eq_ignore_ascii_case("user"),
                    a.collected_at.as_str(),
                )
                    .cmp(&(
                        b.locked_baseline,
                        b.build_type.eq_ignore_ascii_case("user"),
                        b.collected_at.as_str(),
                    ))
            });
        if let Some(chosen) = base_os_match {
            return Some(chosen.id.as_str());
        }
    }

    let locked = index
        .iter()
        .filter(|item| {
            same_model_record(record, item)
                && item.locked_baseline
                && item.collected_at <= record.collected_at
        })
        .max_by(|a, b| a.collected_at.cmp(&b.collected_at));
    if let Some(chosen) = locked {
        return Some(chosen.id.as_str());
    }
    index
        .iter()
        .filter(|item| same_model_record(record, item) && item.collected_at < record.collected_at)
        .max_by(|a, b| a.collected_at.cmp(&b.collected_at))
        .map(|item| item.id.as_str())
}

pub fn baseline_for(record: &SelfTestRecord, index: &[SelfTestSummary]) -> Option<SelfTestRecord> {
    let explicit = record.baseline_id.trim();
    if explicit == "__none__" {
        return None;
    }
    if !explicit.is_empty() {
        return load_record_for_analysis(explicit).ok();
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
        return load_record_for_analysis(id).ok();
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
