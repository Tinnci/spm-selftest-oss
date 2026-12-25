use std::collections::HashSet;
use std::path::Path;
use std::process::ExitStatus;
use std::time::Instant;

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
    pub current_partition: Option<String>,
    pub partition_percent: Option<u8>,
    pub partition_index: Option<usize>,
    pub partition_total: Option<usize>,
    pub bytes_per_sec: Option<u64>,
    pub eta_seconds: Option<u64>,
}

pub struct VendorStreamParser {
    engine: FlashEngine,
    current_stage: FlashStage,
    current_message: String,
    current_substage: Option<String>,
    last_percent: Option<u8>,
    last_partition_percent: Option<u8>,
    detected_port: Option<String>,
    port_enumerated: bool,
    brom_connected: bool,
    da_connected: bool,
    writes_started: bool,
    current_partition: Option<String>,
    partition_index: Option<usize>,
    partition_total: Option<usize>,
    last_step_label: Option<String>,
    partition_plan: Vec<(String, u64)>,
    total_plan_bytes: u64,
    completed_partitions: HashSet<String>,
    completed_bytes: u64,
    active_partition_bytes: u64,
    max_overall_percent: u8,
    write_started_at: Option<Instant>,
    last_bytes_per_sec: Option<u64>,
    last_eta_seconds: Option<u64>,
    ended: bool,
    passed: bool,
    passed_after_end: bool,
    failed: bool,
    reset_reported: bool,
    saw_port_timeout: bool,
    saw_handshake_fail: bool,
    saw_usb_disconnect: bool,
    vendor_error_code: Option<String>,
}

fn extract_v6_sent_partition(line: &str) -> Option<(String, Option<(usize, usize)>)> {
    let idx = line.find("of [")?;
    let rest = &line[idx + 4..];
    let end = rest.find("] data has been sent")?;
    let inner = rest[..end].trim();
    let mut parts = inner.split_whitespace();
    let name = parts.next()?.trim();
    if name.is_empty() {
        return None;
    }
    let counter = parts.next().and_then(|token| {
        let stripped = token.trim_matches(|c| c == '[' || c == ']');
        let (cur, total) = stripped.split_once('/')?;
        let cur_num = cur.parse::<usize>().ok()?;
        let total_num = total.parse::<usize>().ok()?;
        if cur_num > 0 && total_num > 0 {
            Some((cur_num, total_num))
        } else {
            None
        }
    });
    Some((name.to_owned(), counter))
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

fn parse_unisoc_step_progress(line: &str) -> Option<(String, u8)> {
    let lower = line.to_ascii_lowercase();
    let rest = lower.strip_prefix("no.")?;
    let digit_len = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digit_len == 0 {
        return None;
    }
    let after_num = &line[3 + digit_len..];
    let trimmed_after_num = after_num.trim_start();
    if trimmed_after_num.len() == after_num.len() {
        return None;
    }
    let marker = "progress:";
    let after_num_lower = trimmed_after_num.to_ascii_lowercase();
    let marker_idx = after_num_lower.find(marker)?;
    let name = trimmed_after_num[..marker_idx].trim();
    if name.is_empty() {
        return None;
    }
    let pct_str = trimmed_after_num[marker_idx + marker.len()..].trim_start();
    let pct_len = pct_str.bytes().take_while(|b| b.is_ascii_digit()).count();
    if pct_len == 0 || !pct_str[pct_len..].starts_with('%') {
        return None;
    }
    let pct = pct_str[..pct_len].parse::<u16>().ok()?;
    if pct > 100 {
        return None;
    }
    Some((name.to_owned(), pct as u8))
}

fn is_unisoc_write_step(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !(lower.contains("fdl")
        || lower.contains("read")
        || lower.contains("backup")
        || lower.contains("_integrity_check_")
        || lower.contains("checkbaud"))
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
        Self::with_partition_plan(engine, &[])
    }

    pub fn with_partition_plan(engine: FlashEngine, plan: &[(String, u64)]) -> Self {
        let normalized_plan: Vec<(String, u64)> = plan
            .iter()
            .filter(|(name, _)| !name.trim().is_empty())
            .map(|(name, size)| (name.trim().to_ascii_lowercase(), *size))
            .collect();
        let total_plan_bytes = normalized_plan.iter().map(|(_, size)| *size).sum();
        let partition_total = (!normalized_plan.is_empty()).then_some(normalized_plan.len());
        Self {
            engine,
            current_stage: FlashStage::Flashing,
            current_message: "Running vendor flash tool…".into(),
            current_substage: None,
            last_percent: None,
            last_partition_percent: None,
            detected_port: None,
            port_enumerated: false,
            brom_connected: false,
            da_connected: false,
            writes_started: false,
            current_partition: None,
            partition_index: None,
            partition_total,
            last_step_label: None,
            partition_plan: normalized_plan,
            total_plan_bytes,
            completed_partitions: HashSet::new(),
            completed_bytes: 0,
            active_partition_bytes: 0,
            max_overall_percent: 0,
            write_started_at: None,
            last_bytes_per_sec: None,
            last_eta_seconds: None,
            ended: false,
            passed: false,
            passed_after_end: false,
            failed: false,
            reset_reported: false,
            saw_port_timeout: false,
            saw_handshake_fail: false,
            saw_usb_disconnect: false,
            vendor_error_code: None,
        }
    }

    pub fn current_event(&self) -> VendorParsedUpdate {
        VendorParsedUpdate {
            stage: self.current_stage,
            message: self.current_message.clone(),
            percent: self.last_percent,
            substage: self.current_substage.clone(),
            current_partition: self.current_partition.clone(),
            partition_percent: self.last_partition_percent,
            partition_index: self.partition_index,
            partition_total: self.partition_total,
            bytes_per_sec: self.last_bytes_per_sec,
            eta_seconds: self.last_eta_seconds,
        }
    }

    pub fn sync_stage(&mut self, stage: FlashStage, message: String, substage: Option<&str>) {
        self.current_stage = stage;
        self.current_message = message;
        self.last_percent = None;
        self.last_partition_percent = None;
        self.current_substage = substage.map(str::to_owned);
    }

    fn set_active_partition(&mut self, name: &str, reported_counter: Option<(usize, usize)>) {
        if let Some(prev) = self.current_partition.clone() {
            let prev_key = prev.to_ascii_lowercase();
            if prev_key != name.to_ascii_lowercase() && self.completed_partitions.insert(prev_key) {
                self.completed_bytes = self
                    .completed_bytes
                    .saturating_add(self.active_partition_bytes);
            }
        }
        let key = name.to_ascii_lowercase();
        let matched = self
            .partition_plan
            .iter()
            .enumerate()
            .find(|(_, (plan_name, _))| plan_name == &key);
        if let Some((idx, (_, size))) = matched {
            self.active_partition_bytes = *size;
            self.partition_index = Some(idx + 1);
            self.partition_total = Some(self.partition_plan.len());
        } else {
            self.active_partition_bytes = 0;
            if let Some((cur, total)) = reported_counter {
                self.partition_index = Some(cur);
                self.partition_total = Some(total);
            }
        }
        if self.write_started_at.is_none() {
            self.write_started_at = Some(Instant::now());
        }
        self.current_partition = Some(name.to_owned());
        self.last_step_label = Some(name.to_owned());
        self.last_partition_percent = None;
    }

    fn compute_write_metrics(&mut self, part_pct: u8) -> (u8, Option<u64>, Option<u64>) {
        self.last_partition_percent = Some(part_pct);
        if self.total_plan_bytes == 0 {
            return (part_pct, None, None);
        }
        let sent_in_active = self
            .active_partition_bytes
            .saturating_mul(u64::from(part_pct))
            / 100;
        let overall_sent = self
            .completed_bytes
            .saturating_add(sent_in_active)
            .min(self.total_plan_bytes);
        let raw_overall =
            ((u128::from(overall_sent) * 100) / u128::from(self.total_plan_bytes)).min(100) as u8;
        let overall_pct = raw_overall.max(self.max_overall_percent);
        self.max_overall_percent = overall_pct;

        let (bps, eta) = if let Some(started) = self.write_started_at {
            let elapsed = started.elapsed().as_secs_f64();
            if elapsed >= 0.5 && overall_sent > 0 {
                let speed = (overall_sent as f64 / elapsed).round() as u64;
                let remaining = self.total_plan_bytes.saturating_sub(overall_sent);
                let eta_secs = remaining.checked_div(speed);
                (Some(speed), eta_secs)
            } else {
                (self.last_bytes_per_sec, self.last_eta_seconds)
            }
        } else {
            (None, None)
        };
        self.last_bytes_per_sec = bps;
        self.last_eta_seconds = eta;
        (overall_pct, bps, eta)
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
            current_partition: self.current_partition.clone(),
            partition_percent: self.last_partition_percent,
            partition_index: self.partition_index,
            partition_total: self.partition_total,
            bytes_per_sec: self.last_bytes_per_sec,
            eta_seconds: self.last_eta_seconds,
        }
    }

    pub fn rejected(&self) -> bool {
        self.failed
    }

    pub fn passed(&self) -> bool {
        self.passed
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

        if lower.contains("formatting flash") {
            return Some(self.apply_update(
                FlashStage::Flashing,
                "Formatting flash storage…".into(),
                None,
                Some("flash_format"),
            ));
        }

        if let Some((part, counter)) = extract_v6_sent_partition(line) {
            let changed = self.current_partition.as_deref() != Some(part.as_str());
            if changed {
                self.set_active_partition(&part, counter);
            }
            self.writes_started = true;
            if let Some(part_pct) = parse_vendor_progress_percent(line) {
                if self.last_partition_percent == Some(part_pct) && !changed {
                    return None;
                }
                let (overall_pct, _, _) = self.compute_write_metrics(part_pct);
                let msg = self.format_write_progress(part_pct);
                return Some(self.apply_update(
                    FlashStage::Flashing,
                    msg,
                    Some(overall_pct),
                    Some("partition_write"),
                ));
            }
            if changed {
                let msg = format!(
                    "Writing {}…",
                    self.current_partition.as_deref().unwrap_or("firmware")
                );
                let overall = (self.total_plan_bytes > 0).then_some(self.max_overall_percent);
                return Some(self.apply_update(
                    FlashStage::Flashing,
                    msg,
                    overall,
                    Some("partition_write"),
                ));
            }
            return None;
        }

        if lower.contains("write to partition") {
            self.writes_started = true;
            let part = extract_bracket_partition(line);
            if let Some(ref name) = part {
                self.set_active_partition(name, None);
            } else {
                self.current_partition = None;
                self.last_partition_percent = None;
            }
            let msg = match part {
                Some(name) => format!("Writing {name}…"),
                None => "Writing firmware…".into(),
            };
            let overall = (self.total_plan_bytes > 0).then_some(self.max_overall_percent);
            return Some(self.apply_update(
                FlashStage::Flashing,
                msg,
                overall,
                Some("partition_write"),
            ));
        }

        if lower.contains("download succeeded")
            || lower.contains("firmware upgrade succeeded")
            || lower.contains("upgrade succeeded")
            || lower.contains("all command exec done")
            || lower.contains("cmd:write-partitions command execute successed")
            || lower.contains("cmd:write-flash command execute successed")
            || lower.contains("cmd:flash-update command execute successed")
            || lower.contains("cmd:firmware-upgrade command execute successed")
            || lower.contains("cmd:flash-all command execute successed")
        {
            self.passed = true;
            self.last_partition_percent = Some(100);
            self.max_overall_percent = 100;
            self.last_eta_seconds = Some(0);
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

        if let Some(part_pct) = parse_vendor_progress_percent(line) {
            if self.last_partition_percent == Some(part_pct) {
                return None;
            }
            if !self.brom_connected && !self.da_connected && self.current_partition.is_none() {
                return None;
            }
            self.writes_started = true;
            let (overall_pct, _, _) = self.compute_write_metrics(part_pct);
            let msg = self.format_write_progress(part_pct);
            return Some(self.apply_update(
                FlashStage::Flashing,
                msg,
                Some(overall_pct),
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
        if lower.starts_with("remove device;") {
            self.saw_usb_disconnect = true;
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

        if let Some((step_name, pct)) = parse_unisoc_step_progress(line) {
            self.port_enumerated = true;
            let is_write = is_unisoc_write_step(&step_name);
            let changed = self.current_partition.as_deref() != Some(step_name.as_str());
            if is_write {
                self.writes_started = true;
                if changed {
                    self.set_active_partition(&step_name, None);
                }
                if self.last_partition_percent == Some(pct) && !changed {
                    return None;
                }
                let (overall_pct, _, _) = self.compute_write_metrics(pct);
                let msg = self.format_write_progress(pct);
                return Some(self.apply_update(
                    FlashStage::Flashing,
                    msg,
                    Some(overall_pct),
                    Some("partition_write"),
                ));
            }
            self.last_step_label = Some(step_name);
            if self.last_percent == Some(pct) {
                return None;
            }
            let substage = self.current_substage.clone();
            let msg = self.format_write_progress(pct);
            return Some(self.apply_update(
                FlashStage::Flashing,
                msg,
                Some(pct),
                substage.as_deref(),
            ));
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
        if self.saw_usb_disconnect && self.writes_started {
            let step_part = self
                .last_step_label
                .as_deref()
                .or(self.current_partition.as_deref())
                .map(|step| format!(" during {step}"))
                .unwrap_or_default();
            let code_part = self
                .vendor_error_code
                .as_deref()
                .map(|code| format!(" ({code})"))
                .unwrap_or_default();
            return Err(format!(
                "USB device disconnected{step_part}{code_part}. Write outcome unknown. Log: {log_display}"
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
        let event = mtk.current_event();
        assert_eq!(event.stage, FlashStage::Rebooting);
        assert!(event.message.contains("SER1"));
        assert_eq!(event.percent, None);
        assert_eq!(event.substage.as_deref(), Some("adb_reboot"));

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

    #[test]
    fn computes_monotonic_byte_weighted_overall_progress_across_partitions() {
        let plan = vec![
            ("boot_a".to_owned(), 100_000_000_u64),
            ("super".to_owned(), 800_000_000_u64),
            ("userdata".to_owned(), 100_000_000_u64),
        ];
        let mut parser = VendorStreamParser::with_partition_plan(FlashEngine::MtkV6, &plan);
        parser.observe("enter 2nd DA mode successed.");

        let b50 = parser
            .observe("50% of [boot_a [1/3]] data has been sent (about 50.00M)")
            .unwrap();
        assert_eq!(b50.percent, Some(5));
        assert_eq!(b50.partition_percent, Some(50));
        assert_eq!(b50.current_partition.as_deref(), Some("boot_a"));
        assert_eq!(b50.partition_index, Some(1));
        assert_eq!(b50.partition_total, Some(3));

        let b100 = parser
            .observe("100% of [boot_a [1/3]] data has been sent (about 100.00M)")
            .unwrap();
        assert_eq!(b100.percent, Some(10));
        assert_eq!(b100.partition_percent, Some(100));

        let s10 = parser
            .observe("10% of [super [2/3]] data has been sent (about 80.00M)")
            .unwrap();
        assert_eq!(s10.percent, Some(18));
        assert_eq!(s10.partition_percent, Some(10));
        assert_eq!(s10.current_partition.as_deref(), Some("super"));
        assert_eq!(s10.partition_index, Some(2));
        assert_eq!(s10.partition_total, Some(3));

        let s50 = parser
            .observe("50% of [super [2/3]] data has been sent (about 400.00M)")
            .unwrap();
        assert_eq!(s50.percent, Some(50));
        assert_eq!(s50.partition_percent, Some(50));

        let u50 = parser
            .observe("50% of [userdata [3/3]] data has been sent (about 50.00M)")
            .unwrap();
        assert_eq!(u50.percent, Some(95));
        assert_eq!(u50.partition_percent, Some(50));
        assert_eq!(u50.partition_index, Some(3));
    }

    #[test]
    fn replays_mtk_v5_formatting_flash_substage() {
        let mut parser = VendorStreamParser::new(FlashEngine::MtkV5);
        assert_eq!(
            parser.observe("DA Connected").unwrap().substage.as_deref(),
            Some("da_load")
        );
        let fmt = parser
            .observe("Formatting Flash(2)... addr(0x0), len(0x0)")
            .unwrap();
        assert_eq!(fmt.stage, FlashStage::Flashing);
        assert_eq!(fmt.message, "Formatting flash storage…");
        assert_eq!(fmt.substage.as_deref(), Some("flash_format"));
    }

    #[test]
    fn replays_unisoc_partition_progress_and_usb_disconnect_after_writes() {
        let log_path = Path::new("C:\\logs\\flash-uni-disconnect.log");
        let mut parser = VendorStreamParser::new(FlashEngine::Unisoc);

        let nv = parser.observe("No.7 NV_NR Progress: 100%").unwrap();
        assert_eq!(nv.stage, FlashStage::Flashing);
        assert_eq!(nv.substage.as_deref(), Some("partition_write"));
        assert_eq!(nv.current_partition.as_deref(), Some("NV_NR"));
        assert_eq!(nv.partition_percent, Some(100));

        let vb = parser.observe("No.11 VBMETA Progress: 50%").unwrap();
        assert_eq!(vb.stage, FlashStage::Flashing);
        assert_eq!(vb.substage.as_deref(), Some("partition_write"));
        assert_eq!(vb.current_partition.as_deref(), Some("VBMETA"));
        assert_eq!(vb.partition_percent, Some(50));

        assert!(
            parser
                .observe("Remove Device; COM43; SPRD U2S Diag;")
                .is_none()
        );
        assert!(parser.observe("[UB1142]Wait input time out;").is_none());

        let err = parser.complete(failed_exit(), log_path).unwrap_err();
        assert!(err.contains("USB device disconnected"), "err={err}");
        assert!(err.contains("VBMETA"), "err={err}");
        assert!(err.contains("Write outcome unknown"), "err={err}");
        assert!(!err.contains("No partitions written"), "err={err}");
    }
}
