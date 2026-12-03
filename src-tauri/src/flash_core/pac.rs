use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use super::types::FirmwarePartitionInfo;

pub(crate) struct PacHeaderInfo {
    pub(crate) product: String,
    pub(crate) version: String,
    pub(crate) entries: u64,
}

impl PacHeaderInfo {
    pub(crate) fn summary(&self) -> String {
        format!(
            "{} · {} · {} entries",
            self.product, self.version, self.entries
        )
    }
}

pub(crate) fn is_supported_pac_version(version: &str) -> bool {
    version.starts_with("BP_R1") || version.starts_with("BP_R2")
}

const PAC_HEADER_LEN: usize = 2124;
const PAC_ENTRY_LEN: u64 = 2580;

fn decode_utf16_le_z(slice: &[u8]) -> String {
    let units: Vec<u16> = slice
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(u16::from_le_bytes)
        .take_while(|code| *code != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

fn is_critical_pac_partition(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "preloader"
            | "userdata"
            | "nvram"
            | "nvdata"
            | "nvcfg"
            | "protect1"
            | "protect2"
            | "sec1"
            | "seccfg"
            | "bootloader"
            | "fdl1"
            | "fdl2"
            | "spl"
            | "splloader"
            | "uboot"
    )
}

pub(crate) fn read_pac_partition_entries(path: &Path) -> Vec<FirmwarePartitionInfo> {
    let Ok(mut file) = File::open(path) else {
        return Vec::new();
    };
    let Ok(metadata) = file.metadata() else {
        return Vec::new();
    };
    let length = metadata.len();
    if length < PAC_HEADER_LEN as u64 {
        return Vec::new();
    }
    let mut header = [0_u8; PAC_HEADER_LEN];
    if file.read_exact(&mut header).is_err() {
        return Vec::new();
    }
    if parse_pac_header(&header, length).is_err() {
        return Vec::new();
    }
    let count = u64::from(u32::from_le_bytes(header[1076..1080].try_into().unwrap()));
    let index = u64::from(u32::from_le_bytes(header[1080..1084].try_into().unwrap()));
    if file.seek(SeekFrom::Start(index)).is_err() {
        return Vec::new();
    }
    let mut entries = Vec::new();
    let mut buf = [0_u8; PAC_ENTRY_LEN as usize];
    for _ in 0..count.min(512) {
        if file.read_exact(&mut buf).is_err() {
            break;
        }
        let dw_size = u32::from_le_bytes(buf[0..4].try_into().unwrap());
        let (id_slice, file_slice) = if dw_size == PAC_ENTRY_LEN as u32 {
            (&buf[4..516], &buf[516..1028])
        } else {
            (&buf[0..512], &buf[512..1024])
        };
        let id = decode_utf16_le_z(id_slice).trim().to_owned();
        let file_name = decode_utf16_le_z(file_slice).trim().to_owned();
        if id.is_empty() && file_name.is_empty() {
            continue;
        }
        let name = if id.is_empty() { file_name.clone() } else { id };
        let file_size = u32::from_le_bytes(buf[1540..1544].try_into().unwrap());
        let size_bytes = (file_size > 0).then(|| u64::from(file_size));
        let critical = is_critical_pac_partition(&name);
        entries.push(FirmwarePartitionInfo {
            name,
            file_name,
            size_bytes,
            default_enabled: true,
            selectable: false,
            critical,
            region: None,
        });
    }
    entries
}

pub(crate) fn parse_pac_header(
    header: &[u8; PAC_HEADER_LEN],
    length: u64,
) -> Result<PacHeaderInfo, String> {
    let text = |start: usize, end: usize| {
        String::from_utf16_lossy(
            &header[start..end]
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(u16::from_le_bytes)
                .take_while(|code| *code != 0)
                .collect::<Vec<_>>(),
        )
    };
    let word = |offset: usize| u32::from_le_bytes(header[offset..offset + 4].try_into().unwrap());
    let count = u64::from(word(1076));
    let index = u64::from(word(1080));
    if !is_supported_pac_version(&text(0, 44))
        || word(2116) != 0xFFFAFFFA
        || count == 0
        || index < PAC_HEADER_LEN as u64
        || index + PAC_ENTRY_LEN * count > length
    {
        return Err("Invalid or unsupported PAC header.".into());
    }
    Ok(PacHeaderInfo {
        product: text(52, 564),
        version: text(564, 1076),
        entries: count,
    })
}

pub(crate) fn read_pac_header_info(
    reader: &mut dyn Read,
    length: u64,
) -> Result<PacHeaderInfo, String> {
    let mut header = [0_u8; PAC_HEADER_LEN];
    reader
        .read_exact(&mut header)
        .map_err(|error| error.to_string())?;
    parse_pac_header(&header, length)
}

pub fn verify_pac_full(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let length = file.metadata().map_err(|error| error.to_string())?.len();
    let mut header = [0_u8; PAC_HEADER_LEN];
    file.read_exact(&mut header)
        .map_err(|error| error.to_string())?;
    let info = parse_pac_header(&header, length)?;
    let table: [u16; 256] = std::array::from_fn(|idx| {
        (0..8).fold(idx as u16, |crc, _| {
            (crc >> 1) ^ if crc & 1 == 1 { 0xa001 } else { 0 }
        })
    });
    let crc16 = |initial: u16, bytes: &[u8]| {
        bytes.iter().fold(initial, |crc, byte| {
            (crc >> 8) ^ table[usize::from((crc as u8) ^ byte)]
        })
    };
    if crc16(0, &header[..2120]) != u16::from_le_bytes([header[2120], header[2121]]) {
        return Err("The PAC header checksum does not match.".into());
    }
    let mut data = vec![0; 1024 * 1024];
    let mut checksum = 0;
    loop {
        let read = file.read(&mut data).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        checksum = crc16(checksum, &data[..read]);
    }
    if checksum != u16::from_le_bytes([header[2122], header[2123]]) {
        return Err("The PAC data checksum does not match.".into());
    }
    Ok(info.summary())
}

#[cfg(test)]
mod tests {
    use super::read_pac_partition_entries;
    use std::fs;

    fn write_utf16_le(buf: &mut [u8], offset: usize, text: &str) {
        for (idx, unit) in text.encode_utf16().enumerate() {
            let pos = offset + idx * 2;
            buf[pos..pos + 2].copy_from_slice(&unit.to_le_bytes());
        }
    }

    #[test]
    fn reads_pac_partition_entries_as_read_only_table() {
        let path = std::env::temp_dir().join(format!("spm-pac-entries-{}.pac", std::process::id()));
        let mut bytes = vec![0_u8; 2124 + 2580 * 2];
        write_utf16_le(&mut bytes, 0, "BP_R1.0.0");
        write_utf16_le(&mut bytes, 52, "DemoPac");
        write_utf16_le(&mut bytes, 564, "V1.0");
        bytes[1076..1080].copy_from_slice(&2_u32.to_le_bytes());
        bytes[1080..1084].copy_from_slice(&2124_u32.to_le_bytes());
        bytes[2116..2120].copy_from_slice(&0xfffafffa_u32.to_le_bytes());

        let e0 = 2124;
        bytes[e0..e0 + 4].copy_from_slice(&2580_u32.to_le_bytes());
        write_utf16_le(&mut bytes, e0 + 4, "FDL1");
        write_utf16_le(&mut bytes, e0 + 516, "fdl1-sign.bin");
        bytes[e0 + 1540..e0 + 1544].copy_from_slice(&65536_u32.to_le_bytes());

        let e1 = 2124 + 2580;
        bytes[e1..e1 + 4].copy_from_slice(&2580_u32.to_le_bytes());
        write_utf16_le(&mut bytes, e1 + 4, "BOOT");
        write_utf16_le(&mut bytes, e1 + 516, "boot.img");
        bytes[e1 + 1540..e1 + 1544].copy_from_slice(&33_554_432_u32.to_le_bytes());

        fs::write(&path, &bytes).unwrap();
        let entries = read_pac_partition_entries(&path);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "FDL1");
        assert_eq!(entries[0].file_name, "fdl1-sign.bin");
        assert_eq!(entries[0].size_bytes, Some(65536));
        assert!(!entries[0].selectable);
        assert!(entries[0].default_enabled);
        assert!(entries[0].critical);

        assert_eq!(entries[1].name, "BOOT");
        assert_eq!(entries[1].file_name, "boot.img");
        assert_eq!(entries[1].size_bytes, Some(33_554_432));
        assert!(!entries[1].selectable);
        assert!(!entries[1].critical);

        let _ = fs::remove_file(&path);
    }
}
