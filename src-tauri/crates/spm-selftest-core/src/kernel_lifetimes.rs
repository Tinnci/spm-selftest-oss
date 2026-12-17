use std::sync::OnceLock;

use chrono::NaiveDate;
use quick_xml::Reader;
use quick_xml::events::{BytesStart, Event};

const BUNDLED_XML: &str = include_str!("../data/kernel-lifetimes.xml");
pub const KERNEL_EOL_WARN_DAYS: i64 = 60;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KernelReleaseEntry {
    pub version: String,
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
    pub launch: Option<NaiveDate>,
    pub eol: NaiveDate,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KernelBranch {
    pub name: String,
    pub min_android_release: Option<u32>,
    pub major: u32,
    pub minor: u32,
    pub launch: Option<NaiveDate>,
    pub eol: NaiveDate,
    pub releases: Vec<KernelReleaseEntry>,
}

#[derive(Debug, Clone, Default)]
pub struct KernelLifetimesDb {
    pub branches: Vec<KernelBranch>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedKernelRelease {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
    pub android_branch_release: Option<u32>,
    pub kmi_generation: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KernelEolMatch {
    pub branch: String,
    pub matched_version: String,
    pub eol: NaiveDate,
    pub match_kind: &'static str,
}

pub fn bundled_db() -> &'static KernelLifetimesDb {
    static DB: OnceLock<KernelLifetimesDb> = OnceLock::new();
    DB.get_or_init(|| parse_kernel_lifetimes_xml(BUNDLED_XML))
}

fn parse_iso_date(raw: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(raw.trim(), "%Y-%m-%d").ok()
}

fn parse_major_minor(raw: &str) -> Option<(u32, u32)> {
    let mut parts = raw.trim().split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    Some((major, minor))
}

fn parse_major_minor_patch(raw: &str) -> Option<(u32, u32, u32)> {
    let mut parts = raw.trim().split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    let patch_part = parts.next()?;
    let patch_digits: String = patch_part
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if patch_digits.is_empty() {
        return None;
    }
    let patch = patch_digits.parse::<u32>().ok()?;
    Some((major, minor, patch))
}

fn extract_leading_u32(raw: &str) -> Option<u32> {
    let digits: String = raw
        .trim()
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u32>().ok()
    }
}

pub fn parse_kernel_release(raw: &str) -> Option<ParsedKernelRelease> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "(not set)" {
        return None;
    }
    let (major, minor, patch) = parse_major_minor_patch(trimmed)?;
    let lower = trimmed.to_ascii_lowercase();
    let (android_branch_release, kmi_generation) = lower
        .find("-android")
        .map(|idx| {
            let rest = &lower[idx + "-android".len()..];
            let branch = extract_leading_u32(rest);
            let after_branch = rest.trim_start_matches(|c: char| c.is_ascii_digit());
            let kmi = after_branch.strip_prefix('-').and_then(extract_leading_u32);
            (branch, kmi)
        })
        .unwrap_or((None, None));
    Some(ParsedKernelRelease {
        major,
        minor,
        patch,
        android_branch_release,
        kmi_generation,
    })
}

fn attr_value(e: &BytesStart<'_>, key: &str) -> Option<String> {
    for attr in e.attributes().flatten() {
        if attr.key.as_ref() == key {
            return attr
                .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                .ok()
                .map(|v| v.into_owned());
        }
    }
    None
}

fn parse_branch_tag(e: &BytesStart<'_>) -> Option<KernelBranch> {
    let name = attr_value(e, "name")?;
    let version = attr_value(e, "version")?;
    let (major, minor) = parse_major_minor(&version)?;
    let eol = attr_value(e, "eol").and_then(|v| parse_iso_date(&v))?;
    let launch = attr_value(e, "launch").and_then(|v| parse_iso_date(&v));
    let min_android_release =
        attr_value(e, "min_android_release").and_then(|v| v.trim().parse::<u32>().ok());
    Some(KernelBranch {
        name,
        min_android_release,
        major,
        minor,
        launch,
        eol,
        releases: Vec::new(),
    })
}

fn parse_release_tag(e: &BytesStart<'_>) -> Option<KernelReleaseEntry> {
    let version = attr_value(e, "version")?;
    let (major, minor, patch) = parse_major_minor_patch(&version)?;
    let eol = attr_value(e, "eol").and_then(|v| parse_iso_date(&v))?;
    let launch = attr_value(e, "launch").and_then(|v| parse_iso_date(&v));
    Some(KernelReleaseEntry {
        version,
        major,
        minor,
        patch,
        launch,
        eol,
    })
}

pub fn parse_kernel_lifetimes_xml(xml: &str) -> KernelLifetimesDb {
    let mut reader = Reader::from_str(xml);
    let mut branches = Vec::new();
    let mut active_branch: Option<usize> = None;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => match e.name().as_ref() {
                "branch" => {
                    if let Some(branch) = parse_branch_tag(&e) {
                        branches.push(branch);
                        active_branch = Some(branches.len() - 1);
                    } else {
                        active_branch = None;
                    }
                }
                "release" => {
                    if let (Some(idx), Some(rel)) = (active_branch, parse_release_tag(&e)) {
                        branches[idx].releases.push(rel);
                    }
                }
                _ => {}
            },
            Ok(Event::Empty(e)) => match e.name().as_ref() {
                "branch" => {
                    if let Some(branch) = parse_branch_tag(&e) {
                        branches.push(branch);
                    }
                }
                "release" => {
                    if let (Some(idx), Some(rel)) = (active_branch, parse_release_tag(&e)) {
                        branches[idx].releases.push(rel);
                    }
                }
                _ => {}
            },
            Ok(Event::End(e)) => {
                if e.name().as_ref() == "branch" {
                    active_branch = None;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    KernelLifetimesDb { branches }
}

fn match_within_branch(branch: &KernelBranch, patch: u32) -> KernelEolMatch {
    if let Some(exact) = branch.releases.iter().find(|r| r.patch == patch) {
        return KernelEolMatch {
            branch: branch.name.clone(),
            matched_version: exact.version.clone(),
            eol: exact.eol,
            match_kind: "exact",
        };
    }
    if let Some(next_release) = branch
        .releases
        .iter()
        .filter(|r| r.patch > patch)
        .min_by_key(|r| r.patch)
    {
        return KernelEolMatch {
            branch: branch.name.clone(),
            matched_version: next_release.version.clone(),
            eol: next_release.eol,
            match_kind: "inferred_lts",
        };
    }
    KernelEolMatch {
        branch: branch.name.clone(),
        matched_version: format!("{}.{}", branch.major, branch.minor),
        eol: branch.eol,
        match_kind: "branch",
    }
}

pub fn lookup_eol(
    db: &KernelLifetimesDb,
    raw_kernel: &str,
    android_version: Option<&str>,
) -> Option<KernelEolMatch> {
    let parsed = parse_kernel_release(raw_kernel)?;
    let candidates: Vec<&KernelBranch> = db
        .branches
        .iter()
        .filter(|b| b.major == parsed.major && b.minor == parsed.minor)
        .collect();
    if candidates.is_empty() {
        return None;
    }

    let preferred_android = parsed
        .android_branch_release
        .or_else(|| android_version.and_then(extract_leading_u32));

    if let Some(rel) = preferred_android
        && let Some(branch) = candidates
            .iter()
            .copied()
            .find(|b| b.min_android_release == Some(rel))
    {
        return Some(match_within_branch(branch, parsed.patch));
    }

    let exact_matches: Vec<KernelEolMatch> = candidates
        .iter()
        .filter_map(|b| {
            b.releases
                .iter()
                .find(|r| r.patch == parsed.patch)
                .map(|r| KernelEolMatch {
                    branch: b.name.clone(),
                    matched_version: r.version.clone(),
                    eol: r.eol,
                    match_kind: "exact",
                })
        })
        .collect();
    if let Some(earliest) = exact_matches.into_iter().min_by_key(|m| m.eol) {
        return Some(earliest);
    }

    let fallback = candidates
        .iter()
        .copied()
        .max_by_key(|b| b.min_android_release.unwrap_or(0))?;
    Some(match_within_branch(fallback, parsed.patch))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_xml_contains_known_gki_releases() {
        let db = bundled_db();
        assert!(!db.branches.is_empty());

        let m515 = lookup_eol(db, "5.15.185-android14-11-g1234567", Some("15")).unwrap();
        assert_eq!(m515.branch, "android14-5.15");
        assert_eq!(m515.matched_version, "5.15.185");
        assert_eq!(m515.eol, NaiveDate::from_ymd_opt(2026, 11, 1).unwrap());
        assert_eq!(m515.match_kind, "exact");

        let m61 = lookup_eol(db, "6.1.145-android14-11-4k", Some("15")).unwrap();
        assert_eq!(m61.branch, "android14-6.1");
        assert_eq!(m61.matched_version, "6.1.145");
        assert_eq!(m61.eol, NaiveDate::from_ymd_opt(2027, 1, 1).unwrap());
        assert_eq!(m61.match_kind, "exact");
    }

    #[test]
    fn older_unlisted_patch_infers_next_lts_eol() {
        let db = bundled_db();
        let m = lookup_eol(db, "5.15.140-android14-11", Some("14")).unwrap();
        assert_eq!(m.branch, "android14-5.15");
        assert_eq!(m.matched_version, "5.15.144");
        assert_eq!(m.eol, NaiveDate::from_ymd_opt(2024, 11, 1).unwrap());
        assert_eq!(m.match_kind, "inferred_lts");
    }

    #[test]
    fn non_gki_and_newer_branches_fall_back_to_branch_eol() {
        let db = bundled_db();
        let m54 = lookup_eol(db, "5.4.254-gdeadbeef", Some("12")).unwrap();
        assert_eq!(m54.branch, "android12-5.4");
        assert_eq!(m54.eol, NaiveDate::from_ymd_opt(2026, 1, 1).unwrap());
        assert_eq!(m54.match_kind, "branch");

        let m612 = lookup_eol(db, "6.12.99-android16-0-gabcdef", Some("16")).unwrap();
        assert_eq!(m612.branch, "android16-6.12");
        assert_eq!(m612.eol, NaiveDate::from_ymd_opt(2029, 7, 1).unwrap());
        assert_eq!(m612.match_kind, "branch");
    }
}
