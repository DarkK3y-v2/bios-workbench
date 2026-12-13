use crate::{Result, hii};
use lzma_rust2::LzmaReader;
use memchr::memmem;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::{Cursor, Read};

pub const LIMIT: usize = 32 * 1024 * 1024;
const LZMA_GUID: &[u8] = &[
    0x98, 0x58, 0x4e, 0xee, 0x14, 0x39, 0x59, 0x42, 0x9d, 0x6e, 0xdc, 0x7b, 0xd7, 0x94, 0x03, 0xcf,
];

#[derive(Serialize)]
pub struct Firmware {
    pub version: String,
    pub archive: String,
    pub rom: String,
    pub modules: Vec<hii::Module>,
}

pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn analyze(bytes: &[u8], version: &str, digest: &str) -> Result<Firmware> {
    if bytes.len() > LIMIT || hash(bytes) != digest {
        return Err("Archive size or SHA-256 does not match ASRock".into());
    }
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
    if zip.len() != 1 {
        return Err("Exactly one ROM expected in archive".into());
    }
    let entry = zip.by_index(0)?;
    if entry.name() != format!("X870ENA{version}.ROM") || entry.size() != LIMIT as u64 {
        return Err("Board, version ID, or ROM size mismatch".into());
    }
    let mut rom = Vec::with_capacity(LIMIT);
    entry.take(LIMIT as u64 + 1).read_to_end(&mut rom)?;
    if rom.len() != LIMIT {
        return Err("Invalid ROM length".into());
    }
    let mut modules = Vec::new();
    let mut budget = 96 * 1024 * 1024;
    for pos in memmem::find_iter(&rom, LZMA_GUID) {
        let Some(start) = pos.checked_sub(4) else {
            continue;
        };
        let header = &rom[start..];
        if header.len() < 37 || header[3] != 2 || header[20..22] != [24, 0] {
            continue;
        }
        let size = hii::length(header);
        let stream = header
            .get(24..size)
            .filter(|s| s.len() >= 13)
            .ok_or("Invalid LZMA bounds")?;
        let expected = u64::from_le_bytes(stream[5..13].try_into()?);
        if expected > budget {
            return Err("LZMA limit exceeded".into());
        }
        budget -= expected;
        let mut data = Vec::new();
        LzmaReader::new_mem_limit(stream, 65536, None)?
            .take(expected + 1)
            .read_to_end(&mut data)?;
        if data.len() as u64 != expected {
            return Err("Incomplete LZMA section".into());
        }
        modules.extend(hii::extract(&data, start)?);
    }
    if !modules
        .iter()
        .any(|m| m.name == "Setup" && !m.questions.is_empty())
    {
        return Err("No readable setup form".into());
    }
    modules.sort_by_key(|m| match m.name.as_str() {
        "Setup" => 0,
        "AMD CBS" => 1,
        "AMD PBS" => 2,
        "AMD Overclocking" => 3,
        _ => 4,
    });
    Ok(Firmware {
        version: version.into(),
        archive: digest.into(),
        rom: hash(&rom),
        modules,
    })
}
