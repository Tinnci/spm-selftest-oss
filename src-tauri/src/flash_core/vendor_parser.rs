use std::path::Path;
use std::process::ExitStatus;

use super::types::{FlashEngine, FlashStage};

pub fn parse_vendor_progress_percent(line: &str) -> Option<u8> {
    let bytes = line.as_bytes();
    let lower = line.to_ascii_lowercase();
    let trimmed = lower.trim();
    let is_standalone_pct = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed)
        .strip_suffix('%')
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()));
    let has_keyword = is_standalone_pct
        || lower.contains("download")
        || lower.contains("flash")
        || lower.contains("write")
        || lower.contains("writing")
        || lower.contains("progress")
        || lower.contains("send")
        || lower.contains("sent")
        || lower.contains("verify")
        || lower.contains("erase")
        || lower.contains("readback");
    if !has_keyword {
        return None;
    }
    for (idx, &ch) in bytes.iter().enumerate() {
        if ch != b'%' || idx == 0 {
            continue;
        }
        let mut start = idx;
        while start > 0 && bytes[start - 1].is_ascii_digit() {
            start -= 1;
        }
        if start == idx {
            continue;
        }
        if start > 0 && (bytes[start - 1] == b'.' || bytes[start - 1].is_ascii_alphanumeric()) {
            continue;
        }
        if let Ok(val) = line[start..idx].parse::<u16>()
            && val <= 100
        {
            return Some(val as u8);
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VendorParsedUpdate {
    pub stage: FlashStage,
    pub message: String,
    pub percent: Option<u8>,
    pub substage: Option<String>,
}

pub struct VendorStreamParser {
    engine: FlashEngine,
    current_stage: FlashStage,
    current_message: String,
    current_substage: Option<String>,
    last_percent: Option<u8>,
    detected_port: Option<String>,
    port_enumerated: bool,
    brom_connected: bool,
    da_connected: bool,
    writes_started: bool,
    current_partition: Option<String>,
    last_step_label: Option<String>,
    ended: bool,
    passed: bool,
    passed_after_end: bool,
    failed: bool,
    reset_reported: bool,
    saw_port_timeout: bool,
    saw_handshake_fail: bool,
    vendor_error_code: Option<String>,
}

fn extract_v6_sent_partition(line: &str) -> Option<String> {
    let idx = line.find("of [")?;
    let rest = &line[idx + 4..];
    let end = rest.find("] data has been sent")?;
    let inner = rest[..end].trim();
    let name = inner.split_whitespace().next().unwrap_or(inner).trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_owned())
    }
}

fn extract_com_port_label(line: &str) -> Option<String> {
    let upper = line.to_ascii_uppercase();
    let bytes = upper.as_bytes();
    for idx in 0..bytes.len() {
        if bytes[idx..].starts_with(b"COM") {
            let prev_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphanumeric();
            if !prev_ok {
                continue;
            }
            let rest = &upper[idx + 3..];
            let digit_len = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
            if digit_len > 0 {
                let end = idx + 3 + digit_len;
                let next_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
                if next_ok {
                    return Some(upper[idx..end].to_owned());
                }
            }
        }
    }
    None
}

fn extract_bracket_partition(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    let needle = "write to partition";
    let rest = if let Some(pos) = lower.find(needle) {
        let after = &line[pos + needle.len()..];
        let start = after.find('[')?;
        &after[start + 1..]
    } else {
        let start = line.rfind('[')?;
        &line[start + 1..]
    };
    let end = rest.find(']')?;
    let inner = rest[..end].trim();
    if inner.is_empty() {
        None
    } else {
        Some(inner.to_owned())
    }
}

pub fn diagnostic_code(text: &str) -> Option<&'static str> {
    if text.contains("Scatter file which is loaded is not be supported!")
        || text.contains("Unsupported scatter file")
    {
        return Some("SCATTER_UNSUPPORTED");
    }
    ["PS2257", "PS2264", "UB1132", "0xC0050003"]
        .into_iter()
        .find(|code| text.contains(code))
}

pub fn extract_vendor_error_code(line: &str) -> Option<String> {
    let bytes = line.as_bytes();
    for idx in 0..bytes.len() {
        if bytes[idx] == b'0'
            && idx + 2 < bytes.len()
            && (bytes[idx + 1] == b'x' || bytes[idx + 1] == b'X')
        {
            let rest = &line[idx + 2..];
            let hex_len = rest.bytes().take_while(|b| b.is_ascii_hexdigit()).count();
            if (6..=8).contains(&hex_len) {
                return Some(format!("0x{}", rest[..hex_len].to_ascii_uppercase()));
            }
        }
    }
    for token in line.split(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
        if (token.starts_with("S_BROM_") || token.starts_with("STATUS_")) && token.len() > 7 {
            return Some(token.to_owned());
        }
        if token == "S_TIMEOUT" {
            return Some(token.to_owned());
        }
        if (token.starts_with("UB") || token.starts_with("PS"))
            && token.len() == 6
            && token[2..].bytes().all(|b| b.is_ascii_digit())
        {
            return Some(token.to_owned());
        }
    }
    None
}

impl VendorStreamParser {
    pub fn new(engine: FlashEngine) -> Self {
        Self {
            engine,
            current_stage: FlashStage::Flashing,
            current_message: "Running vendor flash tool…".into(),
            current_substage: None,
            last_percent: None,
            detected_port: None,
            port_enumerated: false,
            brom_connected: false,
            da_connected: false,
            writes_started: false,
            current_partition: None,
            last_step_label: None,
            ended: false,
            passed: false,
            passed_after_end: false,
            failed: false,
            reset_reported: false,
            saw_port_timeout: false,
            saw_handshake_fail: false,
            vendor_error_code: None,
        }
    }

    pub fn current_event(&self) -> (FlashStage, String, Option<u8>, Option<String>) {
        (
            self.current_stage,
            self.current_message.clone(),
            self.last_percent,
            self.current_substage.clone(),
        )
    }

    pub fn sync_stage(&mut self, stage: FlashStage, message: String, substage: Option<&str>) {
        self.current_stage = stage;
        self.current_message = message;
        self.last_percent = None;
        self.current_substage = substage.map(str::to_owned);
    }

    pub fn reset_reported(&self) -> bool {
        self.reset_reported
    }

    pub fn detected_port(&self) -> Option<&str> {
        self.detected_port.as_deref()
    }

    fn format_write_progress(&self, pct: u8) -> String {
        match &self.current_partition {
            Some(part) => format!("Writing {part} · {pct}% of this image"),
            None => format!("Writing firmware · {pct}%"),
        }
    }

    fn apply_update(
        &mut self,
        stage: FlashStage,
        message: String,
        percent: Option<u8>,
        substage: Option<&str>,
    ) -> VendorParsedUpdate {
        let substage_owned = substage.map(str::to_owned);
        self.current_stage = stage;
        self.current_message = message.clone();
        self.last_percent = percent;
        self.current_substage = substage_owned.clone();
        VendorParsedUpdate {
            stage,
            message,
            percent,
            substage: substage_owned,
        }
    }

    pub fn rejected(&self) -> bool {
        self.failed
    }

    pub fn observe(&mut self, line: &str) -> Option<VendorParsedUpdate> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return None;
        }
        let lower = trimmed.to_ascii_lowercase();

        if let Some(code) = extract_vendor_error_code(trimmed)
            && (self.vendor_error_code.is_none()
                || lower.contains("err_msg[")
                || lower.starts_with("download result = failed;"))
        {
            self.vendor_error_code = Some(code);
        }

        if let Some(port) = extract_com_port_label(trimmed)
            && self.detected_port.is_none()
        {
            self.detected_port = Some(port);
        }

        match self.engine {
            FlashEngine::MtkV5 | FlashEngine::MtkV6 => self.observe_mtk(trimmed, &lower),
            FlashEngine::Unisoc => self.observe_unisoc(trimmed, &lower),
            FlashEngine::Fastboot => None,
        }
    }

    fn observe_mtk(&mut self, line: &str, lower: &str) -> Option<VendorParsedUpdate> {
        if lower.contains("scatter file which is loaded is not be supported")
            || lower.contains("unsupported scatter file")
        {
            self.failed = true;
            self.vendor_error_code = Some("SCATTER_UNSUPPORTED".into());
            return None;
        }
        if lower.starts_with("download failed")
            || lower.contains("status_download_exception")
            || lower.contains("command execute failed")
        {
            self.failed = true;
        }
        if lower.contains("searching user specified com port")
            || lower.contains("searching usb port")
            || lower.contains("scan device start")
        {
            let msg = match &self.detected_port {
                Some(port) => format!("Waiting for {port}"),
                None => "Waiting for MediaTek download port".into(),
            };
            return Some(self.apply_update(FlashStage::WaitingPort, msg, None, None));
        }

        if lower.contains("searchusbportpool failed")
            || lower.contains("search usb port timed out")
            || lower.contains("failed to find usb port")
            || lower.contains("scan device com port failed")
            || lower.contains("open com port failed")
            || lower.contains("s_com_port_open_fail")
            || lower.contains("com port not found")
            || (lower.contains("s_timeout") && !self.port_enumerated)
        {
            if !self.port_enumerated {
                self.saw_port_timeout = true;
            }
            return None;
        }

        if lower.contains("usb port is obtained")
            || lower.contains("com port is obtained")
            || lower.contains("scan device succeed")
        {
            self.port_enumerated = true;
            let msg = match &self.detected_port {
                Some(port) => format!("{port} detected · Connecting…"),
                None => "Port detected · Connecting…".into(),
            };
            return Some(self.apply_update(
                FlashStage::Flashing,
                msg,
                None,
                Some("brom_handshake"),
            ));
        }

        if lower.contains("0xc0010001")
            || lower.contains("s_brom_cmd_startcmd_fail")
            || lower.contains("status_brom_cmd_startcmd_fail")
            || lower.contains("connect brom failed")
            || lower.contains("handshake failed")
            || (lower.contains("preloader") && lower.contains("fail"))
        {
            self.saw_handshake_fail = true;
            return None;
        }

        if lower.contains("brom connected") || lower.contains("connect brom successed") {
            self.port_enumerated = true;
            self.brom_connected = true;
            return Some(self.apply_update(
                FlashStage::Flashing,
                "BROM connected · Loading Download Agent…".into(),
                None,
                Some("da_load"),
            ));
        }

        if lower.contains("da connected")
            || lower.contains("enter 1st da mode successed")
            || lower.contains("enter 2nd da mode successed")
        {
            self.port_enumerated = true;
            self.da_connected = true;
            return Some(self.apply_update(
                FlashStage::Flashing,
                "Device connected · Preparing to write".into(),
                None,
                Some("da_load"),
            ));
        }

        if let Some(part) = extract_v6_sent_partition(line) {
            let changed = self.current_partition.as_deref() != Some(part.as_str());
            if changed {
                self.current_partition = Some(part.clone());
                self.last_step_label = Some(part);
                self.last_percent = None;
            }
            self.writes_started = true;
            if let Some(pct) = parse_vendor_progress_percent(line) {
                if self.last_percent == Some(pct) {
                    return None;
                }
                let msg = self.format_write_progress(pct);
                return Some(self.apply_update(
                    FlashStage::Flashing,
                    msg,
                    Some(pct),
                    Some("partition_write"),
                ));
            }
            if changed {
                let msg = format!(
                    "Writing {}…",
                    self.current_partition.as_deref().unwrap_or("firmware")
                );
                return Some(self.apply_update(
                    FlashStage::Flashing,
                    msg,
                    None,
                    Some("partition_write"),
                ));
            }
            return None;
        }

        if lower.contains("write to partition") {
            self.writes_started = true;
            self.last_percent = None;
            let part = extract_bracket_partition(line);
            if let Some(ref name) = part {
                self.last_step_label = Some(name.clone());
            }
            self.current_partition = part.clone();
            let msg = match part {
                Some(name) => format!("Writing {name}…"),
                None => "Writing firmware…".into(),
            };
            return Some(self.apply_update(
                FlashStage::Flashing,
                msg,
                None,
                Some("partition_write"),
            ));
        }

        if lower.contains("download succeeded")
            || lower.contains("all command exec done")
            || lower.contains("cmd:write-partitions command execute successed")
            || lower.contains("cmd:write-flash command execute successed")
        {
            self.passed = true;
            return Some(self.apply_update(
                FlashStage::Verifying,
                "Firmware written".into(),
                Some(100),
                None,
            ));
        }

        if (lower.contains("watchdog")
            && (lower.contains("succeed") || lower.contains("ok") || lower.contains("pass")))
            || lower.contains("cmd:reboot command execute successed")
        {
            self.reset_reported = true;
            return None;
        }

        if let Some(pct) = parse_vendor_progress_percent(line) {
            if self.last_percent == Some(pct) {
                return None;
            }
            if !self.brom_connected && !self.da_connected && self.current_partition.is_none() {
                return None;
            }
            self.writes_started = true;
            let msg = self.format_write_progress(pct);
            return Some(self.apply_update(
                FlashStage::Flashing,
                msg,
                Some(pct),
                Some("partition_write"),
            ));
        }

        None
    }

    fn observe_unisoc(&mut self, line: &str, lower: &str) -> Option<VendorParsedUpdate> {
        if lower == "end download." {
            self.ended = true;
            return None;
        }
        if lower.starts_with("download result = passed;") {
            self.passed = true;
            self.passed_after_end |= self.ended;
            return Some(self.apply_update(
                FlashStage::Verifying,
                "Firmware written".into(),
                Some(100),
                None,
            ));
        }
        if lower.starts_with("download result = failed;") {
            self.failed = true;
            return None;
        }

        if lower.contains("insert device") || lower.contains("waiting for device") {
            return Some(self.apply_update(
                FlashStage::WaitingPort,
                "Waiting for UNISOC download port…".into(),
                None,
                None,
            ));
        }

        if lower.contains("loading pac") || lower.contains("load pac") {
            let pct = parse_vendor_progress_percent(line);
            if pct.is_some() && self.last_percent == pct {
                return None;
            }
            self.last_step_label = Some("PAC loading".into());
            return Some(self.apply_update(
                FlashStage::Staging,
                "Loading PAC image…".into(),
                pct,
                Some("vendor_load_pac"),
            ));
        }

        if lower.contains("fdl2") {
            self.port_enumerated = true;
            self.last_step_label = Some("FDL2".into());
            return Some(self.apply_update(
                FlashStage::Flashing,
                "Connecting (FDL2)…".into(),
                None,
                Some("brom_handshake"),
            ));
        }
        if lower.contains("fdl1") {
            self.port_enumerated = true;
            self.last_step_label = Some("FDL1".into());
            return Some(self.apply_update(
                FlashStage::Flashing,
                "Connecting (FDL1)…".into(),
                None,
                Some("brom_handshake"),
            ));
        }

        if lower.contains("backup nv") || lower.contains("readnv") || lower.contains("nv backup") {
            self.port_enumerated = true;
            self.last_step_label = Some("NV backup".into());
            return Some(self.apply_update(
                FlashStage::Flashing,
                "Backing up NV…".into(),
                None,
                Some("nv_backup"),
            ));
        }

        if lower.contains("reset") && (lower.contains("succeed") || lower.contains("pass")) {
            self.reset_reported = true;
            return None;
        }

        if let Some(pct) = parse_vendor_progress_percent(line) {
            if self.last_percent == Some(pct) {
                return None;
            }
            let in_prep = matches!(
                self.last_step_label.as_deref(),
                Some("PAC loading" | "FDL1" | "FDL2" | "NV backup")
            ) && !lower.contains("download")
                && !lower.contains("flash")
                && !lower.contains("write");
            let substage = if in_prep {
                self.current_substage.clone()
            } else {
                self.writes_started = true;
                Some("partition_write".into())
            };
            let msg = self.format_write_progress(pct);
            return Some(self.apply_update(
                FlashStage::Flashing,
                msg,
                Some(pct),
                substage.as_deref(),
            ));
        }

        None
    }

    pub fn successful(&self, exit_code: Option<i32>) -> bool {
        let unisoc = self.engine == FlashEngine::Unisoc;
        let confirmed_before_crash =
            unisoc && self.passed_after_end && exit_code == Some(0xc000_0409_u32 as i32);
        (exit_code == Some(0) || confirmed_before_crash) && !self.failed && (!unisoc || self.passed)
    }

    pub fn complete(&self, status: ExitStatus, log_path: &Path) -> Result<(i32, bool), String> {
        let exit_code = status.code();
        if self.successful(exit_code) {
            return Ok((exit_code.unwrap_or(0), self.passed));
        }
        let log_display = log_path.display();
        if self.vendor_error_code.as_deref() == Some("SCATTER_UNSUPPORTED") && !self.writes_started
        {
            return Err(format!(
                "MTK rejected the scatter file (SCATTER_UNSUPPORTED). No partitions written. Log: {log_display}"
            ));
        }
        if self.saw_port_timeout && !self.port_enumerated && !self.writes_started {
            let port_part = self
                .detected_port
                .as_deref()
                .map(|port| format!(" (waited for {port})"))
                .unwrap_or_default();
            return Err(format!(
                "Download port not detected{port_part}. No partitions written. Log: {log_display}"
            ));
        }
        if self.saw_handshake_fail && !self.writes_started {
            let code_part = self
                .vendor_error_code
                .as_deref()
                .map(|code| format!(" ({code})"))
                .unwrap_or_default();
            let port_prefix = self
                .detected_port
                .as_deref()
                .map(|port| format!("{port} detected · "))
                .unwrap_or_default();
            return Err(format!(
                "{port_prefix}MediaTek PreLoader handshake failed{code_part}. No partitions written. Log: {log_display}"
            ));
        }
        if let Some(code) = self.vendor_error_code.as_deref() {
            let step_part = self
                .last_step_label
                .as_deref()
                .map(|step| format!(" during {step}"))
                .unwrap_or_default();
            let write_note = if self.writes_started || code == "PS2257" || code == "0xC0050003" {
                "Write outcome unknown."
            } else {
                "No partitions written."
            };
            return Err(format!(
                "Vendor tool failed{step_part} ({code}). {write_note} Log: {log_display}"
            ));
        }
        if self.engine == FlashEngine::Unisoc && self.failed {
            return Err(format!(
                "UNISOC reported a download failure ({status}). Write outcome unknown. Log: {log_display}"
            ));
        }
        if self.writes_started && !self.passed {
            return Err(format!(
                "Vendor tool exited before confirming write completion ({status}). Write outcome unknown. Log: {log_display}"
            ));
        }
        Err(format!(
            "The vendor tool did not confirm a successful download ({status}). Log: {log_display}"
        ))
    }
}

pub fn is_vendor_port_search_line(engine: FlashEngine, line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    match engine {
        FlashEngine::MtkV5 | FlashEngine::MtkV6 => {
            lower.contains("search usb")
                || lower.contains("searching usb port")
                || lower.contains("searching user specified com port")
                || lower.contains("scan device start")
        }
        FlashEngine::Unisoc => {
            lower.contains("insert device") || lower.contains("waiting for device")
        }
        FlashEngine::Fastboot => false,
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{FlashEngine, FlashStage, VendorStreamParser};

    fn failed_exit() -> std::process::ExitStatus {
        #[cfg(windows)]
        {
            use std::os::windows::process::ExitStatusExt;
            std::process::ExitStatus::from_raw(1)
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            std::process::ExitStatus::from_raw(256)
        }
    }

    fn ok_exit() -> std::process::ExitStatus {
        #[cfg(windows)]
        {
            use std::os::windows::process::ExitStatusExt;
            std::process::ExitStatus::from_raw(0)
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            std::process::ExitStatus::from_raw(0)
        }
    }

    #[test]
    fn replays_windows_scatter_and_serial_failures() {
        let log = Path::new("flash.log");
        let mut mtk = VendorStreamParser::new(FlashEngine::MtkV5);
        mtk.observe("加载路径 固件\\版本 COM3");
        mtk.observe("Scatter file which is loaded is not be supported!");
        assert!(
            mtk.complete(ok_exit(), log)
                .unwrap_err()
                .contains("SCATTER_UNSUPPORTED")
        );
        for code in ["PS2257", "PS2264", "UB1132"] {
            let mut parser = VendorStreamParser::new(FlashEngine::Unisoc);
            parser.observe(&format!(
                "Download Result = Failed; Error Messag = [{code}]Uart send error;"
            ));
            parser.observe("Everything is Ok");
            assert!(parser.complete(ok_exit(), log).unwrap_err().contains(code));
        }
        let mut parser = VendorStreamParser::new(FlashEngine::MtkV5);
        parser.observe("WRITE TO PARTITION [ preloader ]");
        parser.observe("Download failed.");
        parser.observe("Exception: err_code[-1073414141], err_msg[ ERROR : STATUS_DOWNLOAD_EXCEPTION (0xC0050003)");
        let err = parser.complete(ok_exit(), log).unwrap_err();
        assert!(err.contains("during preloader (0xC0050003). Write outcome unknown"));
    }

    #[test]
    fn replays_mtk_v5_port_timeout_and_handshake_failure() {
        let log_path = Path::new("C:\\logs\\flash-mtk.log");

        let mut timeout_parser = VendorStreamParser::new(FlashEngine::MtkV5);
        let u1 = timeout_parser
            .observe("Searching user specified com port COM3")
            .unwrap();
        assert_eq!(u1.stage, FlashStage::WaitingPort);
        assert_eq!(u1.message, "Waiting for COM3");
        timeout_parser.observe("SearchUSBPortPool failed");
        timeout_parser.observe("S_TIMEOUT");
        let err = timeout_parser
            .complete(failed_exit(), log_path)
            .unwrap_err();
        assert!(err.contains("Download port not detected (waited for COM3)."));
        assert!(err.contains("No partitions written."));

        let mut handshake_parser = VendorStreamParser::new(FlashEngine::MtkV5);
        handshake_parser.observe("Searching user specified com port COM3");
        let u2 = handshake_parser.observe("USB port is obtained").unwrap();
        assert_eq!(u2.stage, FlashStage::Flashing);
        assert!(u2.message.contains("COM3 detected"));
        handshake_parser.observe("Connect BROM failed: S_BROM_CMD_STARTCMD_FAIL (0xC0010001)");
        let err = handshake_parser
            .complete(failed_exit(), log_path)
            .unwrap_err();
        assert!(err.contains("COM3 detected · MediaTek PreLoader handshake failed (0xC0010001)."));
        assert!(err.contains("No partitions written."));
    }

    #[test]
    fn replays_mtk_v5_write_success_and_mid_write_crash() {
        let log_path = Path::new("C:\\logs\\flash-ok.log");

        let mut parser = VendorStreamParser::new(FlashEngine::MtkV5);
        assert_eq!(
            parser.observe("BROM connected").unwrap().message,
            "BROM connected · Loading Download Agent…"
        );
        assert_eq!(
            parser.observe("DA Connected").unwrap().message,
            "Device connected · Preparing to write"
        );
        assert_eq!(
            parser
                .observe("WRITE TO PARTITION [ super ]")
                .unwrap()
                .message,
            "Writing super…"
        );
        let pct = parser.observe("Download Flash 79%").unwrap();
        assert_eq!(pct.percent, Some(79));
        assert_eq!(pct.message, "Writing super · 79% of this image");
        assert!(parser.observe("Download Flash 79%").is_none());
        let done = parser.observe("Download Succeeded.").unwrap();
        assert_eq!(done.stage, FlashStage::Verifying);
        parser.observe("Watchdog reset succeeded");
        assert!(parser.reset_reported());
        assert_eq!(parser.complete(ok_exit(), log_path).unwrap(), (0, true));

        let mut crashed = VendorStreamParser::new(FlashEngine::MtkV5);
        crashed.observe("DA Connected");
        crashed.observe("WRITE TO PARTITION [ super ]");
        let err = crashed.complete(failed_exit(), log_path).unwrap_err();
        assert!(err.contains("Write outcome unknown."));
    }

    #[test]
    fn replays_unisoc_ub1132_failure_and_fail_fast_success() {
        let log_path = Path::new("C:\\logs\\flash-uni.log");

        let mut failed_parser = VendorStreamParser::new(FlashEngine::Unisoc);
        assert_eq!(
            failed_parser.observe("Insert Device").unwrap().stage,
            FlashStage::WaitingPort
        );
        assert_eq!(
            failed_parser.observe("Backup NV...").unwrap().message,
            "Backing up NV…"
        );
        failed_parser.observe("Error: UB1132");
        failed_parser.observe("End Download.");
        failed_parser.observe("Download Result = Failed;");
        let err = failed_parser.complete(failed_exit(), log_path).unwrap_err();
        assert!(err.contains("during NV backup (UB1132)"));
        assert!(err.contains("No partitions written."));

        let mut pass_parser = VendorStreamParser::new(FlashEngine::Unisoc);
        pass_parser.observe("SW2276 baud retry");
        pass_parser.observe("End Download.");
        pass_parser.observe("Download Result = Passed;");
        #[cfg(windows)]
        let crash_exit = {
            use std::os::windows::process::ExitStatusExt;
            std::process::ExitStatus::from_raw(0xc000_0409)
        };
        #[cfg(unix)]
        let crash_exit = ok_exit();
        assert_eq!(
            pass_parser.complete(crash_exit, log_path).unwrap(),
            (crash_exit.code().unwrap_or(0), true)
        );
    }

    #[test]
    fn parses_vendor_progress_percent_from_output_lines() {
        use super::parse_vendor_progress_percent;
        assert_eq!(
            parse_vendor_progress_percent("Download Flash 45%"),
            Some(45)
        );
        assert_eq!(
            parse_vendor_progress_percent("Downloading... 100%"),
            Some(100)
        );
        assert_eq!(parse_vendor_progress_percent("62%"), Some(62));
        assert_eq!(parse_vendor_progress_percent("Download Flash 150%"), None);
        assert_eq!(parse_vendor_progress_percent("Battery level: 80%"), None);
    }

    #[test]
    fn detects_vendor_port_search_lines_and_detected_port() {
        assert!(super::is_vendor_port_search_line(
            FlashEngine::MtkV5,
            "Search usb, timeout set as 120000 ms"
        ));
        assert!(super::is_vendor_port_search_line(
            FlashEngine::MtkV6,
            "Searching user specified com port COM3"
        ));
        assert!(super::is_vendor_port_search_line(
            FlashEngine::MtkV5,
            "Searching USB port..."
        ));
        assert!(!super::is_vendor_port_search_line(
            FlashEngine::MtkV5,
            "Load DA 100%"
        ));
        assert!(super::is_vendor_port_search_line(
            FlashEngine::Unisoc,
            "Insert Device"
        ));
        assert!(super::is_vendor_port_search_line(
            FlashEngine::Unisoc,
            "Waiting for device..."
        ));
        assert!(!super::is_vendor_port_search_line(
            FlashEngine::Unisoc,
            "Loading PAC 50%"
        ));

        let mut parser = VendorStreamParser::new(FlashEngine::MtkV5);
        assert_eq!(parser.detected_port(), None);
        parser.observe("Searching user specified com port COM3");
        assert_eq!(parser.detected_port(), Some("COM3"));
    }

    #[test]
    fn emits_substages_and_preserves_synced_reboot_stage_across_unparsed_lines() {
        let mut mtk = VendorStreamParser::new(FlashEngine::MtkV5);
        assert_eq!(mtk.observe("Searching USB port...").unwrap().substage, None);
        mtk.sync_stage(
            FlashStage::Rebooting,
            "Rebooting SER1 to trigger MediaTek PreLoader VCOM mode…".into(),
            Some("adb_reboot"),
        );
        assert!(mtk.observe("still polling usb pool").is_none());
        let (stage, msg, pct, substage) = mtk.current_event();
        assert_eq!(stage, FlashStage::Rebooting);
        assert!(msg.contains("SER1"));
        assert_eq!(pct, None);
        assert_eq!(substage.as_deref(), Some("adb_reboot"));

        assert_eq!(
            mtk.observe("USB port is obtained")
                .unwrap()
                .substage
                .as_deref(),
            Some("brom_handshake")
        );
        assert_eq!(
            mtk.observe("BROM connected").unwrap().substage.as_deref(),
            Some("da_load")
        );
        assert_eq!(
            mtk.observe("DA Connected").unwrap().substage.as_deref(),
            Some("da_load")
        );
        assert_eq!(
            mtk.observe("WRITE TO PARTITION [ super ]")
                .unwrap()
                .substage
                .as_deref(),
            Some("partition_write")
        );
        assert_eq!(
            mtk.observe("Download Flash 50%")
                .unwrap()
                .substage
                .as_deref(),
            Some("partition_write")
        );
        assert_eq!(mtk.observe("Download Succeeded.").unwrap().substage, None);

        let mut unisoc = VendorStreamParser::new(FlashEngine::Unisoc);
        assert_eq!(
            unisoc
                .observe("Loading PAC 20%")
                .unwrap()
                .substage
                .as_deref(),
            Some("vendor_load_pac")
        );
        assert_eq!(
            unisoc
                .observe("Downloading FDL1")
                .unwrap()
                .substage
                .as_deref(),
            Some("brom_handshake")
        );
        assert_eq!(
            unisoc
                .observe("Downloading FDL2")
                .unwrap()
                .substage
                .as_deref(),
            Some("brom_handshake")
        );
        assert_eq!(
            unisoc.observe("Backup NV...").unwrap().substage.as_deref(),
            Some("nv_backup")
        );
        assert_eq!(
            unisoc
                .observe("Download Flash 40%")
                .unwrap()
                .substage
                .as_deref(),
            Some("partition_write")
        );
    }

    #[test]
    fn replays_mtk_v5_indexed_partition_and_sent_percent_lines() {
        let mut parser = VendorStreamParser::new(FlashEngine::MtkV5);
        parser.observe("DA Connected");

        let part = parser.observe("[47] WRITE TO PARTITION [ super ]").unwrap();
        assert_eq!(part.stage, FlashStage::Flashing);
        assert_eq!(part.message, "Writing super…");
        assert_eq!(part.substage.as_deref(), Some("partition_write"));

        let p47 = parser
            .observe("47% of image data has been sent (2.47G of 5.27G)")
            .unwrap();
        assert_eq!(p47.percent, Some(47));
        assert_eq!(p47.message, "Writing super · 47% of this image");

        let p67 = parser
            .observe("67% of image data has been sent (3.53G of 5.27G)")
            .unwrap();
        assert_eq!(p67.percent, Some(67));
        assert_eq!(p67.message, "Writing super · 67% of this image");
    }

    #[test]
    fn replays_mtk_v6_console_mode_end_to_end_and_confirms_success() {
        let log = Path::new("v6.log");
        let mut parser = VendorStreamParser::new(FlashEngine::MtkV6);
        let scan_line = "scan device START, timeout set as 60000 ms.";
        assert!(super::is_vendor_port_search_line(
            FlashEngine::MtkV6,
            scan_line
        ));
        assert_eq!(
            parser.observe(scan_line).unwrap().stage,
            FlashStage::WaitingPort
        );

        let port_line = "scan device succeed, symbolic_link: COM://\\\\?\\usb#vid_0e8d&pid_2000@MediaTek PreLoader USB VCOM (Android) (COM46)";
        let port_evt = parser.observe(port_line).unwrap();
        assert_eq!(port_evt.substage.as_deref(), Some("brom_handshake"));
        assert_eq!(parser.detected_port(), Some("COM46"));

        assert_eq!(
            parser
                .observe("connect brom successed.")
                .unwrap()
                .substage
                .as_deref(),
            Some("da_load")
        );
        assert_eq!(
            parser
                .observe("enter 1st DA mode successed.")
                .unwrap()
                .substage
                .as_deref(),
            Some("da_load")
        );
        assert_eq!(
            parser
                .observe("enter 2nd DA mode successed.")
                .unwrap()
                .substage
                .as_deref(),
            Some("da_load")
        );

        let super_evt = parser
            .observe("88% of [super [24/25]] data has been sent (about 4.46G)")
            .unwrap();
        assert_eq!(super_evt.percent, Some(88));
        assert_eq!(super_evt.message, "Writing super · 88% of this image");
        assert_eq!(super_evt.substage.as_deref(), Some("partition_write"));

        let ud_evt = parser
            .observe("100% of [userdata [25/25]] data has been sent (about 9.26M)")
            .unwrap();
        assert_eq!(ud_evt.percent, Some(100));
        assert_eq!(ud_evt.message, "Writing userdata · 100% of this image");

        let done_evt = parser
            .observe("CMD:WRITE-PARTITIONS command execute successed.")
            .unwrap();
        assert_eq!(done_evt.stage, FlashStage::Verifying);
        assert_eq!(done_evt.percent, Some(100));

        assert!(
            parser
                .observe("CMD:REBOOT command execute successed.")
                .is_none()
        );
        assert!(parser.reset_reported());
        assert_eq!(
            parser.observe("All command exec done!").unwrap().stage,
            FlashStage::Verifying
        );
        assert!(parser.complete(ok_exit(), log).is_ok());
    }
}
