use crate::{
    Result,
    firmware::{self, Firmware},
    navigation::Board,
    profile::{self, Profile},
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::Path,
};

// ZIP SHA-256 published by ASRock for X870E Nova WiFi, checked 2026-12-13.
pub const KNOWN: [(&str, &str); 4] = [
    (
        "4.70",
        "2284986def8e6df49058212c751f8b0e946d4c72222ef6e437033d13bc1eae41",
    ),
    (
        "4.20",
        "71e7d1f2451578d9fd0c4ee9b3e8c3dc27652b33e7eeffa08f97c396b9ac350d",
    ),
    (
        "3.25",
        "20b6acb73ec85705ed376fe1bbd9fcce65d77c0e3602389d5fc71ad35d3c7e18",
    ),
    // Verified via public_archive. This version is not shipped with Originals.
    (
        "4.60",
        "be2b6cd94ab609ddf672b5c586c5d5a9362373dad05a366f4f3afe55631d690c",
    ),
];

#[derive(Default, Serialize)]
pub struct Library {
    pub firmware: Vec<Firmware>,
    pub menus: BTreeMap<String, Board>,
    pub plans: BTreeMap<String, crate::plan::Plan>,
    pub profiles: Vec<Profile>,
    pub warnings: Vec<String>,
    pub local_archives: BTreeSet<String>,
}
pub fn version_key(version: &str) -> Option<(u16, u16)> {
    let (a, b) = version.split_once('.')?;
    if a.len() > 2 || b.len() != 2 || !a.bytes().chain(b.bytes()).all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some((a.parse().ok()?, b.parse().ok()?))
}
pub(crate) fn read(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err("File too large".into());
    }
    Ok(bytes)
}
impl Library {
    pub fn picture(&self, root: &Path, number: usize) -> Result<Vec<u8>> {
        let (file, expected) = self
            .firmware
            .iter()
            .find_map(|fw| crate::navigation::picture(&fw.archive, number))
            .ok_or("No matching image reference")?;
        let bytes = read(&root.join("Screenshots").join(file), 6_220_854)?;
        if firmware::hash(&bytes) != expected {
            return Err("SHA-256 differs from verified original".into());
        }
        Ok(bytes)
    }
}
fn add_profile(lib: &mut Library, name: String, data: &[u8], imported: bool) -> Result<()> {
    let mut p = profile::parse(name, data, &lib.firmware)?;
    if lib
        .profiles
        .iter()
        .any(|old| old.name.eq_ignore_ascii_case(&p.name))
    {
        return Err(
            "Profile name already exists. Please rename the new file before importing.".into(),
        );
    }
    p.imported = imported;
    lib.profiles.push(p);
    Ok(())
}

pub fn import(
    root: &Path,
    lib: &Library,
    path: &Path,
    command: &str,
) -> Result<(String, Option<String>)> {
    use std::io::Write;
    if !path.is_file() {
        return Err("Not a regular file.".into());
    }
    if command != "import-profile" {
        let bytes = read(path, firmware::LIMIT)?;
        let version = crate::update::import_archive(root, lib, &bytes, command == "import-online")?;
        return Ok((version, None));
    }
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.contains(':') && !n.ends_with([' ', '.']))
        .ok_or("Invalid profile name")?;
    let data = read(path, 0xf055)?;
    let p = profile::parse(name.into(), &data, &lib.firmware)?;
    if let Some(old) = lib.profiles.iter().find(|old| old.digest == p.digest) {
        return Err(format!("Identical profile already exists · {}", old.name).into());
    }
    if lib
        .profiles
        .iter()
        .any(|old| old.name.eq_ignore_ascii_case(name))
        || root.join("Originals/Profiles").join(name).try_exists()?
    {
        return Err(
            "Profile name already exists. Please rename the new file before importing.".into(),
        );
    }
    let db = crate::update::database(root)?;
    let dir = db.join("Profiles");
    fs::create_dir_all(&dir)?;
    if dir.canonicalize()? != db.canonicalize()?.join("Profiles") {
        return Err("Redirected profile folder".into());
    }
    let target = dir.join(name);
    let mut file = fs::File::create_new(&target)?;
    let result = file.write_all(&data).and_then(|_| file.sync_all());
    drop(file);
    if let Err(e) = result {
        let _ = fs::remove_file(target);
        return Err(e.into());
    }
    Ok((p.version, Some(p.name)))
}

pub fn load(root: &Path) -> Library {
    let mut lib = Library::default();
    for dir in [
        "Originals/BIOS-Firmware",
        "Database",
        "Originals/Profiles",
        "Database/Profiles",
    ] {
        let path = root.join(dir);
        let entries = match fs::read_dir(path) {
            Ok(e) => e,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => {
                lib.warnings.push(format!("{dir} · {e}"));
                continue;
            }
        };
        for file in entries {
            let item = match file {
                Ok(f) => f,
                Err(e) => {
                    lib.warnings.push(e.to_string());
                    continue;
                }
            };
            if !item.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let name = item.file_name().to_string_lossy().to_string();
            let path = item.path();
            let result = if dir.ends_with("/Profiles") {
                read(&path, 0xf055).and_then(|b| {
                    add_profile(&mut lib, name.clone(), &b, dir == "Database/Profiles")
                })
            } else {
                if !name.to_ascii_lowercase().ends_with(".zip") {
                    continue;
                }
                read(&path, firmware::LIMIT).and_then(|bytes| {
                    let digest = firmware::hash(&bytes);
                    let version = if let Some((v, _)) = KNOWN.iter().find(|(_, d)| *d == digest) {
                        *v
                    } else if dir == "Database" {
                        let v = name
                            .strip_suffix(&format!("-{digest}.zip"))
                            .ok_or("SHA-256 of database file does not match")?;
                        if version_key(v).is_none()
                            || KNOWN.iter().any(|(version, _)| *version == v)
                        {
                            return Err("Version conflict".into());
                        }
                        v
                    } else {
                        return Err("Unknown ZIP checksum".into());
                    };
                    if lib.firmware.iter().any(|f| f.version == version) {
                        return Err("Version already exists".into());
                    }
                    let fw = firmware::analyze(&bytes, version, &digest)?;
                    if !KNOWN.iter().any(|&(v, h)| v == version && h == digest)
                        && !crate::update::recorded_checksum(
                            &root.join("Database"),
                            version,
                            &digest,
                        )
                    {
                        lib.local_archives.insert(digest);
                    }
                    lib.firmware.push(fw);
                    Ok(())
                })
            };
            if let Err(e) = result {
                lib.warnings.push(format!("{name} · {e}"));
            }
        }
        lib.firmware
            .sort_by_key(|f| std::cmp::Reverse(version_key(&f.version)));
    }
    for fw in &lib.firmware {
        match crate::plan::load(root, fw) {
            Ok(plan) => {
                lib.plans.insert(fw.archive.clone(), plan);
            }
            Err(e) => lib
                .warnings
                .push(format!("Plan for {} not loaded · {e}", fw.version)),
        }
        lib.menus.insert(fw.version.clone(), Board::build(fw));
    }
    lib.profiles.sort_by(|a, b| a.name.cmp(&b.name));
    for p in &mut lib.profiles {
        match p.read_details(&root.join("Database")) {
            Ok(details) => p.details = details,
            Err(e) => lib
                .warnings
                .push(format!("{} · Profile details unreadable · {e}", p.name)),
        }
    }
    lib
}

/// Portable copy of the active installation. Never follow links or include earlier exports.
pub fn portable(root: &Path, lib: &Library, exe: &Path) -> Result<String> {
    use std::{
        io::Write,
        time::{SystemTime, UNIX_EPOCH},
    };
    use zip::{ZipWriter, write::SimpleFileOptions};
    if !lib.warnings.is_empty() || lib.firmware.is_empty() {
        return Err("Please check the messages under Sources first. Backup incomplete.".into());
    }
    let db = crate::update::database(root)?;
    for fw in &lib.firmware {
        if lib.plans.get(&fw.archive) != Some(&crate::plan::load(root, fw)?) {
            return Err("Plans changed externally. Please reload.".into());
        }
    }
    let dir = db.join("Sicherungen");
    fs::create_dir_all(&dir)?;
    if dir.canonicalize()? != db.canonicalize()?.join("Sicherungen") {
        return Err("Redirected backup folder".into());
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    let name = format!("Workbench-{stamp}.zip");
    let file = dir.join(&name);
    let temp = dir.join(format!("{name}.part"));
    let out = fs::File::create_new(&temp)?;
    let result = (|| -> Result<()> {
        let mut zip = ZipWriter::new(out);
        let mut sums = BTreeMap::new();
        let compressed =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let stored =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.add_directory("Originals/", stored)?;
        let mut archives = std::collections::BTreeSet::new();
        let mut profiles = 0;
        for folder in [
            "Originals/BIOS-Firmware",
            "Originals/Profiles",
            "Database",
            "Database/Profiles",
            "Screenshots",
        ] {
            let path = root.join(folder);
            if !path.try_exists()? {
                continue;
            }
            if path.canonicalize()? != root.canonicalize()?.join(folder) {
                return Err("Redirected source folder".into());
            }
            zip.add_directory(format!("{folder}/"), stored)?;
            for item in fs::read_dir(path)? {
                let item = item?;
                let kind = item.file_type()?;
                if kind.is_dir() {
                    continue;
                }
                let leaf = item
                    .file_name()
                    .into_string()
                    .map_err(|_| "Invalid file name")?;
                let lower = leaf.to_ascii_lowercase();
                let archive = lower.ends_with(".zip")
                    && matches!(folder, "Database" | "Originals/BIOS-Firmware");
                let profile = folder.ends_with("/Profiles");
                let image = folder == "Screenshots" && lower.ends_with(".bmp");
                let receipt = folder == "Database"
                    && lower.ends_with(".asrock")
                    && lib.firmware.iter().any(|fw| {
                        !lib.local_archives.contains(&fw.archive)
                            && crate::update::receipt_name(&fw.version, &fw.archive) == leaf
                    });
                let metadata = folder == "Database"
                    && (matches!(
                        leaf.as_str(),
                        "appearance" | "hardware.json" | "auto-update"
                    ) || (lower.ends_with(".json")
                        && (lower.starts_with("profile-") || lower.starts_with("plan-"))));
                if !(archive || profile || image || metadata || receipt) {
                    continue;
                }
                if !kind.is_file()
                    || item.path().canonicalize()? != root.canonicalize()?.join(folder).join(&leaf)
                {
                    return Err("Redirected or invalid file".into());
                }
                let bytes = read(
                    &item.path(),
                    if archive {
                        firmware::LIMIT
                    } else if profile {
                        0xf055
                    } else if receipt {
                        64
                    } else {
                        10_000_000
                    },
                )?;
                if receipt
                    && !leaf.ends_with(&format!("-{}.asrock", String::from_utf8_lossy(&bytes)))
                {
                    return Err("Firmware checksum receipt has changed".into());
                }
                let hash = firmware::hash(&bytes);
                if archive {
                    if !lib.firmware.iter().any(|fw| fw.archive == hash) {
                        return Err("Archive has changed".into());
                    }
                    archives.insert(hash.clone());
                }
                if profile {
                    if !lib.profiles.iter().any(|p| {
                        p.name == leaf
                            && p.digest == hash
                            && p.imported == (folder == "Database/Profiles")
                    }) {
                        return Err("Profile has changed".into());
                    }
                    profiles += 1;
                }
                let key = format!("{folder}/{leaf}");
                zip.start_file(&key, if archive { stored } else { compressed })?;
                zip.write_all(&bytes)?;
                sums.insert(key, hash);
            }
        }
        if archives.len() != lib.firmware.len() || profiles != lib.profiles.len() {
            return Err("Sources missing. Please reload.".into());
        }
        let binary = read(exe, 100_000_000)?;
        zip.start_file("bios-workbench.exe", compressed)?;
        zip.write_all(&binary)?;
        sums.insert("bios-workbench.exe".to_owned(), firmware::hash(&binary));
        zip.start_file("SHA256.json", compressed)?;
        zip.write_all(&serde_json::to_vec_pretty(&sums)?)?;
        zip.finish()?.sync_all()?;
        let mut check = zip::ZipArchive::new(fs::File::open(&temp)?)?;
        if !check.by_name("Originals/")?.is_dir() {
            return Err("Workspace directory missing from backup".into());
        }
        for (entry, expected) in sums {
            let mut bytes = Vec::new();
            check.by_name(&entry)?.read_to_end(&mut bytes)?;
            if firmware::hash(&bytes) != expected {
                return Err("Backup differs from source data".into());
            }
        }
        drop(check);
        fs::rename(&temp, &file)?;
        Ok(())
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(temp);
        return Err(e);
    }
    Ok(format!("Database/Sicherungen/{name}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::navigation::Entry;
    use std::collections::HashSet;

    #[test]
    fn profile_details_stay_with_source() {
        let root = Path::new("target/v0.2").join(format!("details-check-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let dir = root.join("Originals/Profiles");
        fs::create_dir_all(&dir).unwrap();
        let mut lib = load(Path::new("."));
        let source = dir.join("No User-4.70");
        fs::copy("Originals/Profiles/No User-4.70", &source).unwrap();
        let p = lib
            .profiles
            .iter()
            .find(|p| p.name == "No User-4.70")
            .unwrap();
        let mut req = serde_json::json!({"name":p.name,"digest":p.digest,"imported":false,"details":{"alias":"Quiet","note":"Zeile 1\nGrün"}});
        let save = |l: &mut Library, r: &serde_json::Value| {
            profile::save_details(&root, &mut l.profiles, &r.to_string())
        };
        save(&mut lib, &req).unwrap();
        let db = root.join("Database");
        for p in &lib.profiles {
            let actual = serde_json::to_value(p.read_details(&db).unwrap()).unwrap();
            if p.name == req["name"] {
                assert_eq!(actual, req["details"]);
            } else {
                assert_eq!(actual["alias"], "");
            }
        }
        let twin = lib
            .profiles
            .iter()
            .find(|p| p.name == "No User-copy-4.70")
            .unwrap();
        assert_eq!(twin.digest, req["digest"]);
        assert_eq!(twin.read_details(&db).unwrap(), profile::Details::default());
        req["details"]["note"] = "x".repeat(2001).into();
        assert!(save(&mut lib, &req).is_err());
        req["details"]["note"] = "neu".into();
        let path = fs::read_dir(&db).unwrap().next().unwrap().unwrap().path();
        fs::write(&path, b"broken").unwrap();
        assert!(save(&mut lib, &req).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"broken");
        assert_eq!(firmware::hash(&fs::read(&source).unwrap()), req["digest"]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn imports_are_verified_and_do_not_replace_sources() {
        let root = Path::new("target/v0.2").join(format!("import-check-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("Originals")).unwrap();
        let archive = Path::new("Originals/BIOS-Firmware/X870E Nova WiFi(4.70)ROM.zip");
        let p = Path::new("Originals/Profiles/userdefault1x-4.70");
        let lib = load(&root);
        assert!(lib.warnings.is_empty());
        assert!(import(&root, &lib, p, "import-profile").is_err());
        assert!(import(&root, &lib, p, "import-bios").is_err());
        assert!(!root.join("Database").exists());
        assert_eq!(
            import(&root, &lib, archive, "import-bios").unwrap(),
            ("4.70".into(), None)
        );
        let lib = load(&root);
        assert!(import(&root, &lib, archive, "import-bios").is_err());
        assert!(import(&root, &lib, archive, "import-profile").is_err());
        let (_, name) = import(&root, &lib, p, "import-profile").unwrap();
        let mut lib = load(&root);
        assert!(lib.warnings.is_empty());
        assert!(lib.profiles[0].imported);
        assert_eq!(Some(&lib.profiles[0].name), name.as_ref());
        assert!(!lib.profiles[0].values.is_empty());
        assert!(import(&root, &lib, p, "import-profile").is_err());
        let renamed = root.join("renamed-same-profile");
        fs::copy(p, &renamed).unwrap();
        assert!(import(&root, &lib, &renamed, "import-profile").is_err());
        fs::remove_file(renamed).unwrap();
        let second = root.join(p.file_name().unwrap());
        fs::copy("Originals/Profiles/userdefault1-4.70", &second).unwrap();
        assert!(import(&root, &lib, &second, "import-profile").is_err());
        assert_eq!(
            fs::read(root.join("Database/Profiles").join(name.unwrap())).unwrap(),
            fs::read(p).unwrap()
        );
        assert_eq!(fs::read_dir(root.join("Originals")).unwrap().count(), 0);
        let profile = &lib.profiles[0];
        let request = serde_json::json!({
            "archive": KNOWN[0].1, "draft": "My plan", "action": "import",
            "value": "Portable test", "origin": profile.name, "key": profile.digest
        });
        crate::plan::edit(&root, &mut lib, &request.to_string()).unwrap();
        let checkpoint = serde_json::json!({
            "archive": KNOWN[0].1, "draft": "Portable test", "action": "checkpoint",
            "value": "Keep this stability note"
        });
        crate::plan::edit(&root, &mut lib, &checkpoint.to_string()).unwrap();
        let image = crate::navigation::picture(KNOWN[0].1, 110).unwrap().0;
        fs::create_dir(root.join("Screenshots")).unwrap();
        fs::copy(
            Path::new("Screenshots").join(image),
            root.join("Screenshots").join(image),
        )
        .unwrap();
        let backup = root.join(portable(&root, &lib, &std::env::current_exe().unwrap()).unwrap());
        let mut zip = zip::ZipArchive::new(fs::File::open(&backup).unwrap()).unwrap();
        assert!(zip.by_name("SHA256.json").is_ok());
        assert!(zip.by_name("bios-workbench.exe").is_ok());
        assert!(
            zip.by_name(&format!("Database/4.70-{}.zip", KNOWN[0].1))
                .is_ok()
        );
        let mut bytes = Vec::new();
        zip.by_name("Database/Profiles/userdefault1x-4.70")
            .unwrap()
            .read_to_end(&mut bytes)
            .unwrap();
        assert_eq!(bytes, fs::read(p).unwrap());
        let restored = root.join("restored");
        zip.extract(&restored).unwrap();
        drop(zip);
        let exe = restored.join("bios-workbench.exe");
        assert!(restored.join("Originals").is_dir());
        let resolved = crate::workspace_root(Some(&exe), root.clone());
        assert_eq!(resolved, restored);
        let recovered = load(&resolved);
        fs::remove_dir(restored.join("Originals")).unwrap();
        assert_eq!(crate::workspace_root(Some(&exe), root.clone()), restored);
        assert!(recovered.warnings.is_empty());
        assert!(recovered.plans[KNOWN[0].1] == lib.plans[KNOWN[0].1]);
        assert_eq!(recovered.profiles[0].digest, lib.profiles[0].digest);
        assert_eq!(
            recovered.picture(&restored, 110).unwrap(),
            lib.picture(&root, 110).unwrap()
        );
        fs::remove_file(
            restored
                .join("Database/Profiles")
                .join(p.file_name().unwrap()),
        )
        .unwrap();
        assert!(portable(&restored, &recovered, &restored.join("bios-workbench.exe")).is_err());
        fs::remove_dir_all(&restored).unwrap();
        fs::remove_file(&backup).unwrap();
        let dir = root.join("Database/Sicherungen");
        assert!(portable(&root, &lib, &root.join("missing.exe")).is_err());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        fs::remove_dir(&dir).unwrap();
        fs::write(&dir, b"occupied").unwrap();
        assert!(portable(&root, &lib, &std::env::current_exe().unwrap()).is_err());
        assert_eq!(fs::read(&dir).unwrap(), b"occupied");
        fs::remove_file(&dir).unwrap();
        fs::remove_file(second).unwrap();
        fs::remove_file(root.join("Database/Profiles").join(p.file_name().unwrap())).unwrap();
        fs::remove_file(root.join(format!("Database/4.70-{}.zip", KNOWN[0].1))).unwrap();
        fs::remove_file(root.join(format!("Database/plan-{}.json", KNOWN[0].1))).unwrap();
        fs::remove_file(root.join("Screenshots").join(image)).unwrap();
        for dir in ["Database/Profiles", "Database", "Originals", "Screenshots"] {
            fs::remove_dir(root.join(dir)).unwrap();
        }
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn screenshot_references() {
        let corpus: serde_json::Value =
            serde_json::from_str(include_str!("screens-4.70.json")).unwrap();
        let lib = load(Path::new("."));
        for (version, hash) in KNOWN {
            if version == "4.60" && !lib.menus.contains_key(version) {
                continue;
            }
            let fw = lib.firmware.iter().find(|f| f.archive == hash).unwrap();
            let board = &lib.menus[version];
            let roots: Vec<_> = board
                .tabs
                .iter()
                .map(|(name, target)| {
                    let i = target.expect(name);
                    let p = &board.pages[i];
                    let m = &fw.modules[p.module];
                    assert_eq!(m.name, "Setup");
                    assert_eq!(&m.forms[p.form].name, name);
                    i
                })
                .collect();
            assert_eq!(roots.len(), 8);
            let expected = match version {
                "4.70" => (394, 3572),
                "4.60" => (394, 3571),
                "4.20" => (400, 3578),
                "3.25" => (274, 2482),
                _ => unreachable!(),
            };
            assert_eq!(board.ifr_reach(), expected, "BIOS {version}");
            println!(
                "BIOS {version} · Tab {:x?}",
                roots
                    .iter()
                    .map(|&i| {
                        let p = &board.pages[i];
                        fw.modules[p.module].forms[p.form].id
                    })
                    .collect::<Vec<_>>()
            );
            for (i, p) in board.pages.iter().enumerate() {
                assert!(p.rows.iter().all(|r| r.target != Some(i)));
            }
            if fw.archive != corpus["archive"] {
                assert!(board.files.is_empty());
                assert!(board.pages.iter().all(|p| {
                    p.images.is_empty()
                        && p.order.is_empty()
                        && p.rows.iter().all(|r| {
                            r.observations.is_empty()
                                && matches!(r.entry, Entry::Question(_) | Entry::Link(_))
                        })
                }));
                continue;
            }

            let pages = &board.pages;
            let screens = corpus["screens"].as_array().unwrap();
            assert_eq!(screens.len(), 124);
            assert_eq!(board.files.len(), 124);
            let help: BTreeMap<usize, Vec<serde_json::Value>> =
                serde_json::from_str(include_str!("historical-help-4.70.json")).unwrap();
            assert_eq!(help.values().map(Vec::len).sum::<usize>(), 92);
            let mut matching_help = 0;
            let normalize = |text: &str| {
                text.bytes()
                    .filter(u8::is_ascii_alphanumeric)
                    .map(|byte| byte.to_ascii_lowercase())
                    .collect::<Vec<_>>()
            };
            for (image, entries) in help {
                assert!((1..=screens.len()).contains(&image));
                let page = pages.iter().find(|p| p.images.contains(&image)).unwrap();
                let module = &fw.modules[page.module];
                for entry in entries {
                    let mut matches = page
                        .rows
                        .iter()
                        .filter_map(|row| {
                            if !row.images.contains(&image) {
                                return None;
                            }
                            Some(match &row.entry {
                                Entry::Question(i) => {
                                    (format!("q{i}"), module.questions[*i].help.as_str())
                                }
                                Entry::Link(i) => (
                                    format!("l{i}"),
                                    module.forms[page.form].links[*i].help.as_str(),
                                ),
                                Entry::Caption(label) => (format!("c{label}"), ""),
                                Entry::Candidates(_) => return None,
                            })
                        })
                        .filter(|(key, _)| Some(key.as_str()) == entry["row"].as_str());
                    let (_, original) = matches
                        .next()
                        .unwrap_or_else(|| panic!("Image {image}: {entry}"));
                    assert!(matches.next().is_none());
                    if entry["firmwareMatch"] == true {
                        assert_eq!(
                            normalize(original),
                            normalize(entry["text"].as_str().unwrap())
                        );
                        matching_help += 1;
                    }
                }
            }
            assert_eq!(matching_help, 78);
            let mut files = HashSet::new();
            let mut observed = HashSet::new();
            let mut display_only = HashSet::new();
            for (index, s) in screens.iter().enumerate() {
                let file = s["file"].as_str().unwrap();
                assert!(files.insert(file));
                assert_eq!(board.files[index], file);
                let bytes = lib.picture(Path::new("."), index + 1).unwrap();
                assert_eq!(firmware::hash(&bytes), s["sha256"], "{file}");
                if let Some(view) = s["view"].as_str() {
                    assert!(matches!(view, "Easy Mode" | "Fan-tastic"));
                    continue;
                }
                let mut matches = pages.iter().filter(|p| p.images.contains(&(index + 1)));
                let page = matches.next().expect(file);
                assert!(matches.next().is_none());
                let m = &fw.modules[page.module];
                let form = &m.forms[page.form];
                assert_eq!(form.name, s["title"], "{file}");
                assert_eq!(format!("{:x}", form.id), s["form"]);
                let key = s["module"].as_str().unwrap();
                assert!(m.name == key || m.stores.iter().any(|v| v.name == key));
                let mut source = 0;
                let mut actual = vec![];
                for &n in &page.order {
                    let row = &page.rows[n];
                    if !row.images.contains(&(index + 1)) {
                        continue;
                    }
                    let mut single = |at, id| {
                        assert!(at > source, "{file} IFR order");
                        source = at;
                        format!("{id:x}")
                    };
                    let token = match &row.entry {
                        Entry::Question(q) => {
                            let q = &m.questions[*q];
                            assert_eq!(q.form, form.id);
                            let id = format!("{:x}", q.id);
                            let observation =
                                row.observations.iter().find(|v| v.image == index + 1);
                            assert_eq!(
                                observation.map(|v| v.text.as_str()),
                                s["values"][&id].as_str()
                            );
                            if let Some(value) = observation {
                                observed.insert((page.module, q.source));
                                // The right-hand display can contain Auto, decimal volts
                                // or a shortened EXPO label without a known numeric encoding.
                                let text_only = match q.kind {
                                    "Numeric" => value.text == "Auto" || value.text.contains('.'),
                                    "OneOf" => value.text.ends_with("..."),
                                    _ => false,
                                };
                                assert_eq!(
                                    value.raw.is_none(),
                                    text_only,
                                    "{file} · {} · {}",
                                    q.name,
                                    value.text
                                );
                                if text_only {
                                    display_only.insert((page.module, q.source));
                                }
                                assert!(
                                    row.observations
                                        .iter()
                                        .all(|other| other.text == value.text),
                                    "Divergent captures for {}",
                                    q.name
                                );
                            }
                            single(q.source, q.id)
                        }
                        Entry::Link(l) => {
                            let l = &form.links[*l];
                            if let Some(target) = l.target
                                && (l.guid.is_some() || target != form.id)
                            {
                                let dest = &pages[row.target.expect(file)];
                                let module = &fw.modules[dest.module];
                                assert_eq!(
                                    module.guid,
                                    l.guid.as_ref().unwrap_or(&m.guid).as_str()
                                );
                                assert_eq!(module.forms[dest.form].id, target);
                            }
                            single(l.source, l.id)
                        }
                        Entry::Candidates(ids) => {
                            assert!(row.target.is_none() && ids.len() > 1);
                            for id in ids {
                                let fields = m
                                    .questions
                                    .iter()
                                    .filter(|q| q.form == form.id && q.id == *id)
                                    .count();
                                let links = form.links.iter().filter(|l| l.id == *id).count();
                                assert_eq!(fields + links, 1, "{file}");
                            }
                            ids.iter()
                                .map(|id| format!("{id:x}"))
                                .collect::<Vec<_>>()
                                .join("/")
                        }
                        Entry::Caption(name) => {
                            if name == "AMD Overclocking" {
                                assert_eq!((key, form.id), ("Setup", 0x2722));
                                let dest = &pages[row.target.unwrap()];
                                let module = &fw.modules[dest.module];
                                assert!(module.stores.iter().any(|v| v.name == "AodSetupRpl"));
                                assert_eq!(module.forms[dest.form].id, 0x98);
                                assert_eq!(dest.images, [85]);
                            } else {
                                assert!(row.target.is_none());
                            }
                            format!("@{}", name.replace(' ', "_"))
                        }
                    };
                    assert_eq!(
                        row.dimmed,
                        s["dimmed"]
                            .as_array()
                            .is_some_and(|ids| ids.iter().any(|id| *id == token))
                    );
                    if !matches!(row.entry, Entry::Question(_)) {
                        let found = row.observations.iter().find(|v| v.image == index + 1);
                        assert_eq!(found.map(|v| v.text.as_str()), s["values"][&token].as_str());
                        assert!(found.is_none_or(|v| v.raw.is_none()));
                        if index + 1 == 110 {
                            assert_eq!(token, "@ECO_Mode");
                            assert_eq!(found.unwrap().text, "Auto");
                            assert!(form.links.is_empty());
                            assert!(!m.questions.iter().any(|q| q.form == form.id));
                        }
                    }
                    actual.push(token);
                }
                assert_eq!(serde_json::json!(actual), s["rows"], "{file}");
                assert_eq!(
                    s["values"].as_object().map_or(0, |v| v.len()),
                    page.rows
                        .iter()
                        .flat_map(|r| &r.observations)
                        .filter(|v| v.image == index + 1)
                        .count(),
                    "{file}"
                );
            }
            assert_eq!(observed.len(), 542);
            assert_eq!(display_only.len(), 36);
            let rows = pages.iter().flat_map(|p| &p.rows);
            assert_eq!(
                rows.clone().map(|r| r.observations.len()).sum::<usize>(),
                720
            );
            assert!(
                rows.filter(|r| !r.observations.is_empty())
                    .all(|r| !matches!(r.entry, Entry::Link(_))
                        && r.observations.iter().all(|v| r.images.contains(&v.image)))
            );
            let mut counts = [0; 5];
            for page in pages {
                for &n in &page.order {
                    let row = &page.rows[n];
                    counts[match row.entry {
                        Entry::Question(_) => 0,
                        Entry::Link(_) => 1,
                        Entry::Candidates(_) => 2,
                        Entry::Caption(_) => 3,
                    }] += 1;
                    counts[4] += usize::from(row.dimmed);
                }
            }
            assert_eq!(counts, [544, 117, 8, 8, 12]);
            // A back reference (Decline) must not grow the path indefinitely.
            let walk = |extra| {
                let mut pending = roots.clone();
                let mut seen = HashSet::new();
                let mut missing = HashSet::new();
                while let Some(i) = pending.pop() {
                    let page = &pages[i];
                    if page.images.is_empty() {
                        missing.insert(i);
                        continue;
                    }
                    if !seen.insert(i) {
                        continue;
                    }
                    for &n in &page.order {
                        let row = &page.rows[n];
                        if extra || matches!(row.entry, Entry::Link(_)) {
                            pending.extend(row.target);
                        }
                    }
                }
                (seen, missing)
            };
            let (reached, _) = walk(false);
            let (all, missing) = walk(true);
            assert_eq!((reached.len(), all.len(), missing.len()), (74, 99, 8));
            assert_eq!(
                all.len(),
                pages.iter().filter(|p| !p.images.is_empty()).count()
            );
            assert!(all.difference(&reached).all(|&i| {
                fw.modules[pages[i].module]
                    .stores
                    .iter()
                    .any(|s| s.name == "AodSetupRpl")
            }));
            println!("74 forms via IFR, 25 more via AMD entry, 8 targets without image");
        }
    }

    #[test]
    fn uncertain_navigation() {
        use crate::hii::{Form, Module};
        assert!(
            super::Library::default()
                .picture(Path::new("."), 1)
                .is_err()
        );
        assert!(crate::navigation::picture(KNOWN[0].1, 0).is_none());
        assert!(crate::navigation::picture(KNOWN[0].1, 125).is_none());
        assert!(crate::navigation::picture(KNOWN[1].1, 1).is_none());
        let mut fw = load(Path::new("."))
            .firmware
            .into_iter()
            .find(|f| f.version == "4.70")
            .unwrap();
        // Change only the in-memory fixture. Neither a version string nor a matching
        // form ID in one of two same-GUID modules is enough to infer a destination.
        fw.archive.clear();
        let reconstructed = Board::build(&fw);
        assert!(reconstructed.files.is_empty());
        assert_eq!(reconstructed.ifr_reach(), (394, 3572));
        let guid = fw
            .modules
            .iter()
            .find(|m| m.name == "AMD PBS")
            .unwrap()
            .guid
            .clone();
        fw.modules.push(Module {
            guid,
            ..Default::default()
        });
        let setup = fw.modules.iter_mut().find(|m| m.name == "Setup").unwrap();
        setup.forms.iter_mut().find(|f| f.id == 0x2710).unwrap().id = 0x5abc;
        setup.forms.push(Form {
            id: 0x2b31,
            name: "Main".into(),
            links: vec![],
        });
        let board = Board::build(&fw);
        assert!(board.files.is_empty());
        assert!(
            board
                .pages
                .iter()
                .flat_map(|p| &p.rows)
                .all(|r| r.observations.is_empty())
        );
        assert_eq!(board.tabs[0].1, None);
        let advanced = &board.pages[board.tabs[2].1.unwrap()];
        assert!(advanced.images.is_empty());
        let form = &fw.modules[advanced.module].forms[advanced.form];
        let target = |id| {
            advanced
                .rows
                .iter()
                .find(|r| matches!(r.entry,Entry::Link(n) if form.links[n].id==id))
                .unwrap()
                .target
        };
        assert_eq!(target(0x51), None);
        assert!(target(0x52).is_some());
        assert!(
            advanced
                .rows
                .iter()
                .all(|r| !matches!(r.entry, Entry::Caption(_)))
        );
    }

    #[test]
    fn original_corpus() {
        let lib = load(Path::new("."));
        for f in &lib.firmware {
            println!(
                "{}: {} modules, {} forms, {} questions",
                f.version,
                f.modules.len(),
                f.modules.iter().map(|m| m.forms.len()).sum::<usize>(),
                f.modules.iter().map(|m| m.questions.len()).sum::<usize>()
            );
        }
        for p in &lib.profiles {
            println!("{}: {} mapped fields", p.name, p.values.len());
        }
        assert!(lib.warnings.is_empty(), "{:?}", lib.warnings);
        for (version, expected) in [("3.25", 3682), ("4.20", 4880), ("4.70", 4931)] {
            let f = lib.firmware.iter().find(|f| f.version == version).unwrap();
            assert_eq!(
                f.modules.iter().map(|m| m.questions.len()).sum::<usize>(),
                expected
            );
        }
        let fw = lib.firmware.iter().find(|f| f.version == "4.70").unwrap();
        let profile = |file: &str| lib.profiles.iter().find(|p| p.name == file).unwrap();
        let base = profile("userdefault1-4.70");
        for (sample, expected, aod_expected) in [(base, 196, 171), (profile("Old_v3.25"), 192, 138)]
        {
            let setup = &sample.blocks[0];
            assert_eq!(setup.candidate.as_deref(), Some("Setup"));
            assert_eq!(
                (setup.scores[0].checked, setup.scores[0].matched),
                (expected, expected)
            );
            let aod = sample.blocks.last().unwrap();
            assert_eq!(aod.candidate.as_deref(), Some("AodSetupRpl"));
            let rpl = aod
                .scores
                .iter()
                .find(|s| s.store == "AodSetupRpl")
                .unwrap();
            assert_eq!((rpl.checked, rpl.matched), (aod_expected, aod_expected));
        }
        assert_eq!(base.digest, profile("No User-4.70").digest);
        assert_eq!(base.digest, profile("No User-copy-4.70").digest);
        let other = profile("userdefault1x-4.70");
        let board = &lib.menus["4.70"];
        // The photographed AOD entry is separate from the static CBS question.
        let aod_eco = board
            .pages
            .iter()
            .find(|p| p.images.contains(&110))
            .unwrap();
        let aod = &fw.modules[aod_eco.module];
        assert!(aod.stores.iter().any(|s| s.name == "AodSetupRpl"));
        let aod_form = &aod.forms[aod_eco.form];
        assert_eq!(aod_form.id, 0x0133);
        assert!(!aod.questions.iter().any(|q| q.form == aod_form.id));
        let aod_row = aod_eco
            .rows
            .iter()
            .find(|row| row.entry == Entry::Caption("ECO Mode".into()))
            .unwrap();
        let [reading] = aod_row.observations.as_slice() else {
            panic!("Expected one observation for AOD ECO Mode");
        };
        assert_eq!((reading.image, reading.text.as_str()), (110, "Auto"));
        assert!(reading.raw.is_none());

        let cbs_eco = board.pages.iter().find(|p| p.images.contains(&68)).unwrap();
        let cbs = &fw.modules[cbs_eco.module];
        assert!(cbs.stores.iter().any(|s| s.name == "AmdSetupRPL"));
        assert_eq!(cbs.forms[cbs_eco.form].id, 0x7006);
        let (qi, q) = cbs
            .questions
            .iter()
            .enumerate()
            .find(|(_, q)| q.form == 0x7006 && q.id == 0x704b)
            .unwrap();
        assert_eq!((q.name.as_str(), q.kind), ("ECO Mode", "OneOf"));
        let cbs_row = cbs_eco
            .rows
            .iter()
            .find(|row| row.entry == Entry::Question(qi))
            .unwrap();
        let reading = cbs_row.observations.iter().find(|r| r.image == 68).unwrap();
        assert_eq!(reading.text, "Disable");
        let value = reading.raw.as_deref().unwrap();
        assert!(
            cbs_row
                .observations
                .iter()
                .all(|r| r.text == reading.text && r.raw.as_deref() == Some(value))
        );
        for sample in [base, other] {
            let field = sample
                .values
                .iter()
                .find(|v| v.module == cbs_eco.module && v.question == qi)
                .unwrap();
            assert_eq!(field.value, value);
        }
        let led = &board
            .pages
            .iter()
            .find(|p| p.images.contains(&112))
            .unwrap();
        let readings: Vec<_> = led
            .rows
            .iter()
            .filter_map(|row| {
                let Entry::Question(qi) = row.entry else {
                    return None;
                };
                let name = fw.modules[led.module].questions[qi].name.as_str();
                let value = row.observations.first().map(|o| (o.image, o.text.as_str()));
                Some((name, value))
            })
            .collect();
        assert_eq!(
            readings,
            [
                ("LED Mode", Some((112, "Static"))),
                ("Red", Some((112, "0"))),
                ("Green", Some((112, "128"))),
                ("Blue", Some((112, "255"))),
                ("Speed", None),
                ("Brightness", Some((112, "85")))
            ]
        );
        let mut compared = 0;
        let mut differences = Vec::new();
        for page in &board.pages {
            for row in &page.rows {
                let (Entry::Question(qi), Some(image)) = (&row.entry, row.observations.first())
                else {
                    continue;
                };
                let q = &fw.modules[page.module].questions[*qi];
                let sample = |p: &Profile| {
                    p.values
                        .iter()
                        .find(|v| v.module == page.module && v.question == *qi)
                        .map(|v| v.value.clone())
                };
                if let (Some(value), Some(raw)) = (sample(base), &image.raw) {
                    compared += 1;
                    assert_eq!(raw, &value, "{}", q.name);
                    if sample(other) != image.raw {
                        differences.push((image.image, q.name.as_str(), image.text.as_str()));
                    }
                }
            }
        }
        assert_eq!(compared, 497);
        assert_eq!(
            differences,
            [(112, "Green", "128"), (112, "Brightness", "85")]
        );
        let pictured: HashSet<_> = lib.menus["4.70"]
            .pages
            .iter()
            .flat_map(|page| {
                page.rows.iter().filter_map(move |row| {
                    if let Entry::Question(index) = row.entry
                        && !row.images.is_empty()
                    {
                        Some((page.module, index))
                    } else {
                        None
                    }
                })
            })
            .collect();
        assert_eq!(pictured.len(), 544);
        for sample in [base, other] {
            let mapped: HashSet<_> = sample
                .values
                .iter()
                .map(|v| (v.module, v.question))
                .collect();
            assert_eq!(mapped.len(), sample.values.len());
            assert_eq!(pictured.intersection(&mapped).count(), 533);
            assert!(
                mapped
                    .iter()
                    .all(|&(m, q)| fw.modules[m].questions[q].kind != "Password")
            );
        }
        let delta: Vec<_> = base
            .values
            .iter()
            .zip(&other.values)
            .filter(|(a, b)| a.value != b.value)
            .map(|(a, b)| {
                (
                    a.address,
                    fw.modules[a.module].questions[a.question].name.as_str(),
                    a.value.as_str(),
                    b.value.as_str(),
                )
            })
            .collect();
        assert_eq!(
            delta,
            [
                (0x197, "Green", "128", "100"),
                (0x199, "Speed", "51", "128"),
                (0x19a, "Brightness", "85", "150")
            ]
        );
    }
}
