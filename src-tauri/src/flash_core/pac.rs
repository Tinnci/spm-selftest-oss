use std::fs::File;
use std::io::Read;
use std::path::Path;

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

pub(crate) fn read_pac_header_info(
    reader: &mut dyn Read,
    length: u64,
) -> Result<PacHeaderInfo, String> {
    const HEADER: usize = 2124;
    const ENTRY: u64 = 2580;
    let mut header = [0_u8; HEADER];
    reader
        .read_exact(&mut header)
        .map_err(|error| error.to_string())?;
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
        || index < HEADER as u64
        || index + ENTRY * count > length
    {
        return Err("Invalid or unsupported PAC header.".into());
    }
    Ok(PacHeaderInfo {
        product: text(52, 564),
        version: text(564, 1076),
        entries: count,
    })
}

pub fn verify_pac_full(path: &Path) -> Result<String, String> {
    const HEADER: usize = 2124;
    const ENTRY: u64 = 2580;
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let length = file.metadata().map_err(|error| error.to_string())?.len();
    let mut header = [0_u8; HEADER];
    file.read_exact(&mut header)
        .map_err(|error| error.to_string())?;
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
        || index < HEADER as u64
        || index + ENTRY * count > length
    {
        return Err("Invalid or unsupported PAC header.".into());
    }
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
    Ok(format!(
        "{} · {} · {} entries",
        text(52, 564),
        text(564, 1076),
        count
    ))
}
