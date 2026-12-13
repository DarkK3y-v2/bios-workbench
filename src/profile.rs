use crate::{
    Result,
    firmware::{Firmware, hash},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct Profile {
    pub name: String,
    pub details: Details,
    pub imported: bool,
    pub digest: String,
    pub tag: String,
    pub version: String,
    pub blocks: Vec<Block>,
    pub values: Vec<Value>,
}
#[derive(Default, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Details {
    alias: String,
    note: String,
}

impl Details {
    fn validate(&self) -> Result<()> {
        if self.alias.chars().count() > 60
            || self.alias.chars().any(char::is_control)
            || self.note.chars().count() > 2000
            || self.note.chars().any(|c| c.is_control() && c != '\n')
        {
            return Err(
                "Invalid input. Maximum 60 characters in the name and 2,000 in the note.".into(),
            );
        }
        Ok(())
    }
}

impl Profile {
    // Neither equal contents under different names nor a replacement file share notes.
    fn details_path(&self, dir: &Path) -> PathBuf {
        let key = hash(format!("{}:{}:{}", self.imported, self.digest, self.name).as_bytes());
        dir.join(format!("profile-{key}.json"))
    }

    pub fn read_details(&self, dir: &Path) -> Result<Details> {
        let path = self.details_path(dir);
        if !path.try_exists()? {
            return Ok(Details::default());
        }
        let details: Details = serde_json::from_slice(&crate::library::read(&path, 16384)?)?;
        details.validate()?;
        Ok(details)
    }
}

#[derive(Deserialize)]
struct Edit {
    name: String,
    digest: String,
    imported: bool,
    details: Details,
}
pub fn save_details(root: &Path, profiles: &mut [Profile], request: &str) -> Result<()> {
    let edit: Edit = serde_json::from_str(request)?;
    edit.details.validate()?;
    let p = profiles
        .iter_mut()
        .find(|p| p.name == edit.name && p.digest == edit.digest && p.imported == edit.imported)
        .ok_or("The profile has changed. Please open it again.")?;
    let source = root
        .join(if p.imported {
            "Database/Profiles"
        } else {
            "Originals/Profiles"
        })
        .join(&p.name);
    if hash(&crate::library::read(&source, 0xf055)?) != p.digest {
        return Err("The source file has changed.".into());
    }
    let dir = crate::update::database(root)?;
    if p.read_details(&dir)? != p.details {
        return Err("Profile details were changed externally. Please reload.".into());
    }
    crate::update::replace_local(
        &p.details_path(&dir),
        &serde_json::to_vec_pretty(&edit.details)?,
    )?;
    p.details = edit.details;
    Ok(())
}
#[derive(Serialize)]
pub struct Block {
    pub start: usize,
    pub size: usize,
    pub candidate: Option<String>,
    pub scores: Vec<Score>,
}
#[derive(Serialize)]
pub struct Score {
    pub store: String,
    pub matched: usize,
    pub checked: usize,
}
#[derive(Serialize)]
pub struct Value {
    pub module: usize,
    pub question: usize,
    pub address: usize,
    pub value: String,
}

fn evaluate(fw: &Firmware, start: usize, data: &[u8]) -> (Block, Vec<Value>) {
    let size = data.len();
    let mut block = Block {
        start,
        size,
        candidate: None,
        scores: Vec::new(),
    };
    let mut eligible = Vec::new();
    for (module, m) in fw.modules.iter().enumerate() {
        for store in &m.stores {
            if store.size as usize != size
                || !matches!(
                    store.name.as_str(),
                    "Setup"
                        | "UsbSupport"
                        | "AmdSetupRPL"
                        | "AmdSetupPHX"
                        | "AmdSetupSTXKRK"
                        | "AMD_PBS_SETUP"
                        | "AodSetupRpl"
                        | "AodSetupPhx"
                        | "AodSetupStx"
                )
            {
                continue;
            }
            let mut fields = BTreeMap::new();
            let mut values = Vec::new();
            for (question, q) in m.questions.iter().enumerate() {
                let offset = q.offset as usize;
                if q.store != store.id || q.width == 0 || offset + q.width > size {
                    continue;
                }
                let mut raw = [0; 8];
                raw[..q.width].copy_from_slice(&data[offset..offset + q.width]);
                let value = u64::from_le_bytes(raw).to_string();
                // Several prompts may address the same bytes with different option lists.
                if q.kind == "OneOf" && !q.options.is_empty() {
                    let matches = q.options.iter().any(|o| o.value == value);
                    *fields.entry((offset, q.width)).or_insert(false) |= matches;
                }
                values.push(Value {
                    module,
                    question,
                    address: start + offset,
                    value,
                });
            }
            let checked = fields.len();
            let matched = fields.values().filter(|&&valid| valid).count();
            block.scores.push(Score {
                store: store.name.clone(),
                checked,
                matched,
            });
            // Only a unique fully compatible candidate is shown. This is still a hypothesis.
            if checked > 0 && matched == checked {
                eligible.push((store.name.clone(), values));
            }
        }
    }
    if eligible.len() == 1
        && let Some((name, values)) = eligible.pop()
    {
        block.candidate = Some(name);
        return (block, values);
    }
    (block, Vec::new())
}

// The tags are opaque profile metadata, not firmware version numbers.
// Only the two witnessed layouts are eligible for provisional interpretation.
pub fn parse(name: String, data: &[u8], firmwares: &[Firmware]) -> Result<Profile> {
    if data.len() != 0xf055 || !data.starts_with(b"A25\0") || data[56..58] != [2, 0] {
        return Err("No known A25 profile".into());
    }
    let tag = std::str::from_utf8(&data[32..37])?.trim().to_owned();
    let (version, sizes): (&str, &[usize]) = match tag.as_str() {
        "4.14" => (
            "4.70",
            &[519, 49, 81, 1, 8, 0, 0, 0, 0, 2016, 2111, 2245, 256, 800],
        ),
        "0.56" => (
            "3.25",
            &[508, 49, 81, 1, 8, 0, 0, 0, 0, 2016, 2111, 256, 800],
        ),
        _ => return Err("Unknown A25 identifier".into()),
    };
    let end = 0x55 + u32::from_le_bytes(data[58..62].try_into()?) as usize;
    let mut profile = Profile {
        name,
        details: Details::default(),
        imported: false,
        digest: hash(data),
        tag,
        version: version.into(),
        blocks: vec![],
        values: vec![],
    };
    let mut cursor = 0x55;
    let fw = firmwares
        .iter()
        .find(|f| f.version == version)
        .ok_or_else(|| format!("Please import BIOS {version} first."))?;
    for &size in sizes {
        let stored = u32::from_le_bytes(data[cursor..cursor + 4].try_into()?) as usize;
        if stored != size {
            return Err("Unknown A25 block sequence".into());
        }
        let start = cursor + 4;
        cursor = start + size;
        let (block, values) = evaluate(fw, start, &data[start..cursor]);
        profile.values.extend(values);
        profile.blocks.push(block);
    }
    if cursor != end || data[end..].iter().any(|b| *b != 0) {
        return Err("Unknown A25 payload".into());
    }
    Ok(profile)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_damaged_profile() {
        let mut data = std::fs::read("Originals/Profiles/userdefault1-4.70").unwrap();
        let reference = [Firmware {
            version: "4.70".into(),
            archive: String::new(),
            rom: String::new(),
            modules: vec![],
        }];
        assert!(parse(String::new(), &data, &reference).is_ok());
        for offset in [0, 32, 58, 85, 0xf054] {
            data[offset] ^= 1;
            assert!(parse(String::new(), &data, &reference).is_err());
            data[offset] ^= 1;
        }
        assert!(parse(String::new(), &data[..50], &[]).is_err());
    }
}
