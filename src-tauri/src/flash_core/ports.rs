use std::sync::OnceLock;
use std::time::{Duration, Instant};

use super::types::{ComPortInfo, FlashEngine};

fn com_port_regex() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"\(COM(\d+)\)").expect("static COM pattern"))
}

pub fn classify_vendor_hint(desc: &str, hardware_ids: &[&str]) -> Option<String> {
    for id in hardware_ids {
        let lower = id.to_ascii_lowercase();
        if lower.contains("vid_0e8d") {
            return Some("mtk".to_owned());
        }
        if lower.contains("vid_1782") {
            return Some("unisoc".to_owned());
        }
    }
    let lower = desc.to_ascii_lowercase();
    if lower.contains("sprd") || lower.contains("unisoc") || lower.contains("sci ") {
        Some("unisoc".to_owned())
    } else if lower.contains("mediatek")
        || lower.contains("mtk")
        || lower.contains("preloader")
        || lower.contains("da usb vcom")
    {
        Some("mtk".to_owned())
    } else {
        None
    }
}

pub fn com_port_from_device_info(
    friendly_name: &str,
    hardware_ids: &[&str],
) -> Option<ComPortInfo> {
    let captures = com_port_regex().captures(friendly_name)?;
    let port = captures[1].parse::<u16>().ok()?;
    if port == 0 {
        return None;
    }
    let vendor_hint = classify_vendor_hint(friendly_name, hardware_ids);
    Some(ComPortInfo {
        port,
        name: format!("COM{port}"),
        description: friendly_name.trim().to_owned(),
        vendor_hint,
    })
}

pub fn parse_pnputil_ports(output: &str) -> Vec<ComPortInfo> {
    let mut ports = Vec::new();
    let mut current_desc = String::new();
    let flush = |desc: &str, ports: &mut Vec<ComPortInfo>| {
        let Some(info) = com_port_from_device_info(desc, &[]) else {
            return;
        };
        if !ports.iter().any(|existing| existing.port == info.port) {
            ports.push(info);
        }
    };
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !current_desc.is_empty() {
                flush(&current_desc, &mut ports);
                current_desc.clear();
            }
            continue;
        }
        if let Some((left, value)) = trimmed.split_once(':') {
            let key = left.trim().to_ascii_lowercase();
            if key.contains("device description") || key.contains("设备描述") {
                current_desc = value.trim().to_owned();
            }
        }
    }
    if !current_desc.is_empty() {
        flush(&current_desc, &mut ports);
    }
    ports.sort_by_key(|item| item.port);
    ports
}

#[cfg(test)]
fn parse_pnputil_bytes(output: &[u8]) -> Vec<ComPortInfo> {
    if let Some((encoding, bom_len)) = encoding_rs::Encoding::for_bom(output) {
        return parse_pnputil_ports(&encoding.decode_without_bom_handling(&output[bom_len..]).0);
    }
    match std::str::from_utf8(output) {
        Ok(text) => parse_pnputil_ports(text),
        Err(_) => parse_pnputil_ports(&encoding_rs::GBK.decode_without_bom_handling(output).0),
    }
}

#[cfg(windows)]
struct DevInfoSetGuard(windows_sys::Win32::Devices::DeviceAndDriverInstallation::HDEVINFO);

#[cfg(windows)]
impl Drop for DevInfoSetGuard {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Devices::DeviceAndDriverInstallation::SetupDiDestroyDeviceInfoList(
                self.0,
            );
        }
    }
}

#[cfg(windows)]
fn read_dev_registry_u16(
    hdevinfo: windows_sys::Win32::Devices::DeviceAndDriverInstallation::HDEVINFO,
    dev_info: &windows_sys::Win32::Devices::DeviceAndDriverInstallation::SP_DEVINFO_DATA,
    property: u32,
) -> Option<Vec<u16>> {
    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::SetupDiGetDeviceRegistryPropertyW;

    let mut required = 0_u32;
    unsafe {
        SetupDiGetDeviceRegistryPropertyW(
            hdevinfo,
            dev_info,
            property,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
            &mut required,
        );
    }
    if required == 0 {
        return None;
    }
    let mut buf = vec![0_u16; (required as usize).div_ceil(2)];
    let ok = unsafe {
        SetupDiGetDeviceRegistryPropertyW(
            hdevinfo,
            dev_info,
            property,
            std::ptr::null_mut(),
            buf.as_mut_ptr() as *mut u8,
            required,
            &mut required,
        )
    };
    if ok == 0 {
        return None;
    }
    let len = (required as usize / 2).min(buf.len());
    buf.truncate(len);
    Some(buf)
}

#[cfg(windows)]
pub fn list_com_ports() -> Vec<ComPortInfo> {
    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
        DIGCF_PRESENT, GUID_DEVCLASS_PORTS, SP_DEVINFO_DATA, SPDRP_FRIENDLYNAME, SPDRP_HARDWAREID,
        SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
    };
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;

    let hdevinfo = unsafe {
        SetupDiGetClassDevsW(
            &GUID_DEVCLASS_PORTS,
            std::ptr::null(),
            std::ptr::null_mut(),
            DIGCF_PRESENT,
        )
    };
    if hdevinfo == INVALID_HANDLE_VALUE as isize {
        return Vec::new();
    }
    let guard = DevInfoSetGuard(hdevinfo);
    let mut ports = Vec::new();
    let mut index = 0_u32;
    loop {
        let mut dev_info = SP_DEVINFO_DATA {
            cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32,
            ClassGuid: unsafe { std::mem::zeroed() },
            DevInst: 0,
            Reserved: 0,
        };
        let ok = unsafe { SetupDiEnumDeviceInfo(guard.0, index, &mut dev_info) };
        if ok == 0 {
            break;
        }
        index += 1;
        let Some(friendly_u16) = read_dev_registry_u16(guard.0, &dev_info, SPDRP_FRIENDLYNAME)
        else {
            continue;
        };
        let end = friendly_u16
            .iter()
            .position(|&ch| ch == 0)
            .unwrap_or(friendly_u16.len());
        let friendly = String::from_utf16_lossy(&friendly_u16[..end]);
        let hw_raw = read_dev_registry_u16(guard.0, &dev_info, SPDRP_HARDWAREID)
            .map(|buf| String::from_utf16_lossy(&buf))
            .unwrap_or_default();
        let hw_ids: Vec<&str> = hw_raw.split('\0').filter(|s| !s.is_empty()).collect();
        if let Some(info) = com_port_from_device_info(&friendly, &hw_ids)
            && !ports
                .iter()
                .any(|existing: &ComPortInfo| existing.port == info.port)
        {
            ports.push(info);
        }
    }
    ports.sort_by_key(|item| item.port);
    ports
}

#[cfg(not(windows))]
pub fn list_com_ports() -> Vec<ComPortInfo> {
    Vec::new()
}

pub fn parse_dos_com_ports(raw: &str) -> Vec<u16> {
    let mut ports = Vec::new();
    for entry in raw.split('\0') {
        let trimmed = entry.trim();
        if trimmed
            .get(..3)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("COM"))
            && let Some(rest) = trimmed.get(3..)
            && let Ok(port) = rest.parse::<u16>()
            && port > 0
            && !ports.contains(&port)
        {
            ports.push(port);
        }
    }
    ports.sort_unstable();
    ports
}

#[cfg(windows)]
pub fn list_com_port_numbers() -> Vec<u16> {
    use windows_sys::Win32::Storage::FileSystem::QueryDosDeviceW;

    let mut capacity = 64 * 1024_usize;
    for _ in 0..2 {
        let mut buf = vec![0_u16; capacity];
        let written =
            unsafe { QueryDosDeviceW(std::ptr::null(), buf.as_mut_ptr(), capacity as u32) };
        if written > 0 {
            let text = String::from_utf16_lossy(&buf[..written as usize]);
            return parse_dos_com_ports(&text);
        }
        if std::io::Error::last_os_error().raw_os_error() == Some(122) {
            capacity *= 4;
            continue;
        }
        break;
    }
    Vec::new()
}

#[cfg(not(windows))]
pub fn list_com_port_numbers() -> Vec<u16> {
    Vec::new()
}

pub fn matches_engine_port(port: &ComPortInfo, engine: FlashEngine) -> bool {
    match engine {
        FlashEngine::Unisoc => port.vendor_hint.as_deref() == Some("unisoc"),
        FlashEngine::MtkV5 | FlashEngine::MtkV6 => port.vendor_hint.as_deref() == Some("mtk"),
        FlashEngine::Fastboot => false,
    }
}

pub fn select_com_port_candidate(
    engine: FlashEngine,
    current: &[ComPortInfo],
    baseline: &[ComPortInfo],
    prefer_new: bool,
) -> Result<Option<ComPortInfo>, String> {
    let matching: Vec<&ComPortInfo> = current
        .iter()
        .filter(|port| matches_engine_port(port, engine))
        .collect();
    if prefer_new {
        let new_ports: Vec<&ComPortInfo> = matching
            .into_iter()
            .filter(|port| !baseline.iter().any(|old| old.port == port.port))
            .collect();
        return match new_ports.as_slice() {
            [] => Ok(None),
            [only] => Ok(Some((*only).clone())),
            many => {
                let list: Vec<&str> = many.iter().map(|port| port.name.as_str()).collect();
                Err(format!(
                    "Multiple new download COM ports appeared ({}). Specify an explicit COM port to avoid flashing the wrong device.",
                    list.join(", ")
                ))
            }
        };
    }
    match matching.as_slice() {
        [] => Ok(None),
        [only] => Ok(Some((*only).clone())),
        many => {
            let list: Vec<&str> = many.iter().map(|port| port.name.as_str()).collect();
            Err(format!(
                "Multiple matching download COM ports detected ({}). Specify an explicit COM port to avoid flashing the wrong device.",
                list.join(", ")
            ))
        }
    }
}

pub fn com_port_timeout_error(
    engine: FlashEngine,
    current: &[ComPortInfo],
    baseline: &[ComPortInfo],
    prefer_new: bool,
    timeout: Duration,
) -> String {
    if prefer_new {
        let reused: Vec<&str> = current
            .iter()
            .filter(|port| {
                matches_engine_port(port, engine)
                    && baseline.iter().any(|old| old.port == port.port)
            })
            .map(|port| port.name.as_str())
            .collect();
        if !reused.is_empty() {
            return format!(
                "Unresolved download COM port handoff after {}s: matching port(s) ({}) were already present before reboot (or the device reused a COM number) and could not be tied to the selected phone. Reconnect the device or specify an explicit COM port.",
                timeout.as_secs(),
                reused.join(", ")
            );
        }
    }
    format!(
        "Timed out after {}s waiting for a download COM port. Close other download tools (ResearchDownload / SP Flash Tool), check USB drivers, and reconnect the cable.",
        timeout.as_secs()
    )
}

pub fn wait_for_com_port(
    engine: FlashEngine,
    baseline: &[ComPortInfo],
    timeout: Duration,
    prefer_new: bool,
) -> Result<ComPortInfo, String> {
    let deadline = Instant::now() + timeout;
    let initial_nums = {
        let fast = list_com_port_numbers();
        if fast.is_empty() {
            baseline.iter().map(|item| item.port).collect::<Vec<_>>()
        } else {
            fast
        }
    };
    let mut last_nums = initial_nums;
    let mut last_pnp = Instant::now() - Duration::from_secs(1);
    let mut last_current = Vec::new();

    loop {
        let now_nums = list_com_port_numbers();
        let should_query_pnp =
            now_nums != last_nums || last_pnp.elapsed() >= Duration::from_millis(500);

        if should_query_pnp {
            let current = list_com_ports();
            last_nums = now_nums;
            last_pnp = Instant::now();
            if let Some(found) = select_com_port_candidate(engine, &current, baseline, prefer_new)?
            {
                return Ok(found);
            }
            last_current = current;
        }
        if Instant::now() >= deadline {
            return Err(com_port_timeout_error(
                engine,
                &last_current,
                baseline,
                prefer_new,
                timeout,
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_download_ports_in_simplified_chinese_pnputil_output() {
        let sample = "设备描述:         SPRD U2S Diag (COM28)\r\n\r\n设备描述:         MediaTek PreLoader USB VCOM (COM7)\r\n";
        let (gbk, _, _) = encoding_rs::GBK.encode(sample);
        assert!(std::str::from_utf8(&gbk).is_err());

        let ports = parse_pnputil_bytes(&gbk);
        assert_eq!(ports, parse_pnputil_bytes(sample.as_bytes()));
        assert_eq!(ports.len(), 2);
        assert_eq!(ports[0].port, 7);
        assert!(matches_engine_port(&ports[0], FlashEngine::MtkV6));
        assert_eq!(ports[1].port, 28);
        assert!(matches_engine_port(&ports[1], FlashEngine::Unisoc));
    }

    #[test]
    fn classifies_ports_by_hardware_id_and_friendly_name() {
        let mtk = com_port_from_device_info(
            "USB Serial Device (COM3)",
            &[r"USB\VID_0E8D&PID_2000&REV_0100", r"USB\VID_0E8D&PID_2000"],
        )
        .unwrap();
        assert_eq!(mtk.port, 3);
        assert_eq!(mtk.name, "COM3");
        assert_eq!(mtk.vendor_hint.as_deref(), Some("mtk"));
        assert!(matches_engine_port(&mtk, FlashEngine::MtkV5));

        let unisoc =
            com_port_from_device_info("USB Serial Device (COM11)", &[r"USB\VID_1782&PID_4D00"])
                .unwrap();
        assert_eq!(unisoc.port, 11);
        assert_eq!(unisoc.vendor_hint.as_deref(), Some("unisoc"));
        assert!(matches_engine_port(&unisoc, FlashEngine::Unisoc));

        let fallback =
            com_port_from_device_info("MediaTek DA USB VCOM (Android) (COM14)", &[]).unwrap();
        assert_eq!(fallback.port, 14);
        assert_eq!(fallback.vendor_hint.as_deref(), Some("mtk"));
    }

    #[test]
    fn parse_dos_com_ports_handles_multibyte_utf8_entries() {
        assert_eq!(
            parse_dos_com_ports("测COM1\0固件\0COM7\0com12"),
            vec![7, 12]
        );
    }
}
