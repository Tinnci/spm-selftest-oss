use std::path::PathBuf;

pub fn is_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

pub fn parse_fastboot_devices(raw: &str) -> Vec<String> {
    raw.lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let serial = fields.next()?;
            (fields.next() == Some("fastboot") && is_token(serial)).then(|| serial.to_owned())
        })
        .collect()
}

pub fn parse_fastboot_var<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
    raw.lines().find_map(|line| {
        let line = line.trim();
        let (key, value) = line
            .strip_prefix("(bootloader) ")
            .unwrap_or(line)
            .split_once(':')?;
        (key == name).then(|| value.trim())
    })
}

pub fn resolve_adb(custom: Option<&str>) -> Option<PathBuf> {
    if let Some(raw) = custom.map(str::trim).filter(|s| !s.is_empty()) {
        let path = PathBuf::from(raw);
        return path.is_file().then_some(path);
    }
    crate::flash_core::tools::resolve_tool(crate::flash_core::tools::FlashToolKind::Adb, None)
        .path
        .or_else(|| crate::self_test::resolve_adb_path(None))
}

#[cfg(test)]
mod tests {
    use super::{is_token, parse_fastboot_devices, parse_fastboot_var};

    #[test]
    fn validates_tokens_and_parses_fastboot_outputs() {
        assert!(is_token("ABC_123-xyz.0"));
        assert!(!is_token(""));
        assert!(!is_token("-bad"));
        assert!(!is_token("bad serial"));

        let devices = parse_fastboot_devices(
            "DEV001\tfastboot\nDEV002\trecovery\n-bad\tfastboot\nDEV003 fastboot\n",
        );
        assert_eq!(devices, vec!["DEV001".to_owned(), "DEV003".to_owned()]);

        let var = parse_fastboot_var(
            "(bootloader) product: demo\n(bootloader) unlocked: yes\n",
            "product",
        );
        assert_eq!(var, Some("demo"));
        assert_eq!(
            parse_fastboot_var("is-userspace: yes\n", "is-userspace"),
            Some("yes")
        );
    }
}
