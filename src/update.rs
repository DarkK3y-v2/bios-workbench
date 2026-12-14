use crate::{
    Result, firmware,
    library::{KNOWN, version_key},
};
use std::{ffi::c_void, fs, io::Write, path::Path, ptr};
use windows::{
    Win32::Networking::WinHttp::*,
    core::{HSTRING, w},
};

struct Handle(*mut c_void);
impl Handle {
    fn new(raw: *mut c_void) -> Result<Self> {
        if raw.is_null() {
            return Err(windows::core::Error::from_win32().into());
        }
        Ok(Self(raw))
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = WinHttpCloseHandle(self.0);
        }
    }
}

fn get(host: &str, path: &str, limit: usize) -> Result<Vec<u8>> {
    // All handles stay on this worker thread. Requests have no body, credentials or redirects.
    unsafe {
        let session = Handle::new(WinHttpOpen(
            w!("BIOS-Workbench/0.2"),
            WINHTTP_ACCESS_TYPE_NO_PROXY,
            None,
            None,
            0,
        ))?;
        WinHttpSetTimeouts(session.0, 5000, 8000, 8000, 15000)?;
        let connection = Handle::new(WinHttpConnect(session.0, &HSTRING::from(host), 443, 0))?;
        let req = Handle::new(WinHttpOpenRequest(
            connection.0,
            w!("GET"),
            &HSTRING::from(path),
            None,
            None,
            ptr::null(),
            WINHTTP_FLAG_SECURE,
        ))?;
        let disable =
            WINHTTP_DISABLE_AUTHENTICATION | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_REDIRECTS;
        WinHttpSetOption(
            Some(req.0),
            WINHTTP_OPTION_DISABLE_FEATURE,
            Some(&disable.to_ne_bytes()),
        )?;
        WinHttpSendRequest(req.0, None, None, 0, 0, 0)?;
        WinHttpReceiveResponse(req.0, ptr::null_mut())?;
        let mut status = 0u32;
        let mut size = 4;
        WinHttpQueryHeaders(
            req.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            None,
            Some(ptr::from_mut(&mut status).cast()),
            &mut size,
            ptr::null_mut(),
        )?;
        if status != 200 {
            return Err(format!("{host} · HTTP {status}").into());
        }
        let mut bytes = Vec::new();
        let mut buffer = [0; 32768];
        loop {
            let mut n = 0;
            WinHttpReadData(
                req.0,
                buffer.as_mut_ptr().cast(),
                buffer.len() as u32,
                &mut n,
            )?;
            if n == 0 {
                break;
            }
            if bytes.len() + n as usize > limit {
                return Err("ASRock response too large".into());
            }
            bytes.extend_from_slice(&buffer[..n as usize]);
        }
        Ok(bytes)
    }
}

fn catalog(html: &str) -> Result<Vec<(String, String)>> {
    let source = html
        .to_ascii_lowercase()
        .replace("%20", " ")
        .replace("%28", "(")
        .replace("%29", ")");
    let mut versions = Vec::new();
    for row in source.split("</tr>") {
        if row.contains("beta") {
            continue;
        }
        let mut links = row
            .split("x870e nova wifi(")
            .skip(1)
            .filter_map(|s| s.split_once(")rom.zip").map(|(v, _)| v))
            .filter(|v| version_key(v).is_some());
        let Some(version) = links.next() else {
            continue;
        };
        if links.any(|other| other != version) {
            return Err("Multiple versions in the same ASRock row".into());
        }
        let text = row
            .split_once("sha256")
            .or_else(|| row.split_once("sha-256"))
            .map(|(_, t)| t)
            .unwrap_or("");
        let mut hashes = text
            .split(|c: char| !c.is_ascii_hexdigit())
            .filter(|s| s.len() == 64);
        let digest = hashes.next().filter(|_| hashes.next().is_none());
        let Some(digest) = digest else {
            return Err(format!("BIOS {version} without a unique ASRock checksum").into());
        };
        if KNOWN.iter().any(|&(v, h)| (v == version) != (h == digest)) {
            return Err("ASRock checksum contradicts local reference value".into());
        }
        versions.push((version.to_owned(), digest.to_owned()));
    }
    if !versions
        .iter()
        .any(|(v, h)| KNOWN.contains(&(v.as_str(), h.as_str())))
    {
        return Err("ASRock catalog without a verified reference for this board".into());
    }
    versions.sort_by_key(|(v, _)| version_key(v));
    if versions.windows(2).any(|p| p[0].0 == p[1].0) {
        return Err("Duplicate version in ASRock catalog".into());
    }
    Ok(versions)
}

fn latest_notice() -> Result<String> {
    let bytes = get("www.asrock.com", "/support/index.asp?cat=BIOS", 2_000_000)?;
    let listing = String::from_utf8_lossy(&bytes);
    let version = listing
        .split(">X870E Nova WiFi</a></td><td>")
        .nth(1)
        .and_then(|tail| tail.split('<').next())
        .filter(|v| version_key(v).is_some())
        .ok_or("Support list without a readable message for this board")?;
    Ok(version.to_owned())
}
fn download(version: &str, digest: &str) -> Result<Vec<u8>> {
    if version_key(version).is_none() {
        return Err("Unknown version format".into());
    }
    let path = format!("/BIOS/AM5/X870E%20Nova%20WiFi({version})ROM.zip");
    let bytes = get("download.asrock.com", &path, firmware::LIMIT)?;
    firmware::analyze(&bytes, version, digest)?;
    Ok(bytes)
}
pub(crate) fn database(root: &Path) -> Result<std::path::PathBuf> {
    let dir = root.join("Database");
    fs::create_dir_all(&dir)?;
    if dir.canonicalize()? != root.canonicalize()?.join("Database") {
        return Err("Redirected database path".into());
    }
    Ok(dir)
}
pub(crate) fn receipt_name(version: &str, digest: &str) -> String {
    format!("{version}-{digest}.asrock")
}
pub(crate) fn recorded_checksum(db: &Path, version: &str, digest: &str) -> bool {
    let path = db.join(receipt_name(version, digest));
    fs::symlink_metadata(&path).is_ok_and(|m| m.is_file())
        && crate::library::read(&path, 64).is_ok_and(|bytes| bytes == digest.as_bytes())
}
fn save(root: &Path, version: &str, digest: &str, bytes: &[u8]) -> Result<()> {
    let dir = database(root)?;
    let target = dir.join(format!("{version}-{digest}.zip"));
    let existing = target.try_exists()?;
    let known = KNOWN.iter().any(|&(v, h)| v == version && h == digest);
    if existing
        && (known
            || recorded_checksum(&dir, version, digest)
            || !fs::symlink_metadata(&target)?.is_file()
            || crate::library::read(&target, firmware::LIMIT)? != bytes)
    {
        return Err("Archive already exists".into());
    }
    if !known {
        // The caller validated the manufacturer checksum. Write the receipt first so
        // an interrupted copy cannot leave a newly imported archive without its evidence.
        replace_local(&dir.join(receipt_name(version, digest)), digest.as_bytes())?;
    }
    if existing {
        return Ok(());
    }
    let tmp = dir.join(format!("{digest}-{}.part", std::process::id()));
    let mut file = fs::File::create_new(&tmp)?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    if let Err(e) = result.and_then(|_| fs::rename(&tmp, target)) {
        let _ = fs::remove_file(tmp);
        return Err(e.into());
    }
    Ok(())
}
pub fn replace_local(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension(format!("{}.part", std::process::id()));
    let mut file = fs::File::create_new(&tmp)?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    if let Err(e) = result.and_then(|_| fs::rename(&tmp, path)) {
        let _ = fs::remove_file(tmp);
        return Err(e.into());
    }
    Ok(())
}

pub fn automatic(root: &Path, enabled: bool) -> Result<()> {
    let flag = database(root)?.join("auto-update");
    if enabled && !flag.exists() {
        fs::File::create_new(flag)?;
    } else if !enabled && flag.is_file() && flag.metadata()?.len() == 0 {
        fs::remove_file(flag)?;
    }
    Ok(())
}
fn online_catalog() -> Result<Vec<(String, String)>> {
    get(
        "pg.asrock.com",
        "/mb/amd/X870E%20Nova%20WiFi/bios.html",
        2_000_000,
    )
    .and_then(|body| catalog(&String::from_utf8_lossy(&body)))
}

pub fn import_archive(
    root: &Path,
    lib: &crate::library::Library,
    bytes: &[u8],
    online: bool,
) -> Result<String> {
    let digest = firmware::hash(bytes);
    if let Some(fw) = lib.firmware.iter().find(|f| f.archive == digest)
        && !(online && lib.local_archives.contains(&digest))
    {
        return Err(format!("BIOS {} already exists.", fw.version).into());
    }
    let version = if let Some((v, _)) = KNOWN.iter().find(|(_, d)| *d == digest) {
        v.to_string()
    } else if online {
        online_catalog()?
            .into_iter()
            .find(|(_, d)| *d == digest)
            .ok_or("No matching SHA-256 in the ASRock catalog for X870E Nova WiFi.")?
            .0
    } else {
        return Err(
            "ZIP checksum unknown. Enable the ASRock catalog and select again for other versions."
                .into(),
        );
    };
    if lib
        .firmware
        .iter()
        .any(|f| f.version == version && f.archive != digest)
    {
        return Err("This BIOS version already exists with a different checksum.".into());
    }
    firmware::analyze(bytes, &version, &digest)?;
    save(root, &version, &digest, bytes)?;
    Ok(version)
}

fn compare_release(installed: Option<&str>, local: Option<&str>, newest: &str) -> String {
    let (label, current) = if let Some(v) = installed.filter(|v| version_key(v).is_some()) {
        ("Installed BIOS", v)
    } else if let Some(v) = local.filter(|v| version_key(v).is_some()) {
        ("Local archive", v)
    } else {
        return format!("Latest stable BIOS {newest} · installed version unknown");
    };
    match version_key(current).cmp(&version_key(newest)) {
        std::cmp::Ordering::Less => format!("New version available · {newest} · {label} {current}"),
        std::cmp::Ordering::Equal => format!("Up to date · {label} {current}"),
        std::cmp::Ordering::Greater => {
            format!("{label} {current} is newer than the catalog ({newest})")
        }
    }
}

fn offline_status(installed: Option<&str>, local: Option<&str>) -> String {
    // Stable release confirmed on the board-specific ASRock page on 2026-12-13.
    let reference = "4.70";
    let comparison = compare_release(installed, local, reference);
    let status = comparison
        .replace("Up to date", "Matches 4.70")
        .replace("New version available", "Known newer release")
        .replace("Latest stable BIOS", "Last confirmed stable BIOS")
        .replace(
            "newer than the catalog (",
            "newer than the last confirmed release (",
        );
    format!("Live check unavailable · ASRock as of 13 Dec 2026 · {status}")
}

pub fn availability(installed: Option<&str>, local: Option<&str>) -> String {
    if let Ok(rows) = online_catalog()
        && let Some((latest, _)) = rows.last()
    {
        return compare_release(installed, local, latest);
    }
    offline_status(installed, local)
}

pub fn check(root: &Path, current: &str) -> Result<String> {
    let local = version_key(current).ok_or("No local reference version")?;
    let versions = match online_catalog() {
        Ok(v) => v,
        Err(e) => {
            let v = latest_notice()
                .map_err(|why| format!("{e}. {why}. Local data remains available."))?;
            if version_key(&v) <= Some(local) {
                return Ok(format!(
                    "ASRock support list · {v}. {e}. Newer versions not verifiable."
                ));
            }
            let Some((_, digest)) = KNOWN.iter().find(|(version, _)| *version == v) else {
                return Ok(format!("ASRock reports {v}. {e}. Download suspended."));
            };
            vec![(v, digest.to_string())]
        }
    };
    apply_catalog(root, current, local, &versions)
}

fn apply_catalog(
    root: &Path,
    current: &str,
    local: (u16, u16),
    versions: &[(String, String)],
) -> Result<String> {
    let (newest, _) = versions.last().ok_or("Empty catalog")?;
    let mut added = Vec::new();
    for (v, digest) in versions {
        if version_key(v) <= Some(local) {
            continue;
        }
        let bytes = download(v, digest)?;
        save(root, v, digest, &bytes)?;
        added.push(v.as_str());
    }
    if version_key(newest) < Some(local) {
        Ok(format!(
            "Catalog ends at {newest}. Local BIOS archive {current} is newer."
        ))
    } else if added.is_empty() {
        Ok(format!("ASRock verified · {current} is up to date"))
    } else {
        Ok(format!("Added locally · {}", added.join(", ")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_provenance_survives_reload_and_backup() {
        use std::io::Cursor;
        use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

        let root = Path::new("target").join(format!("provenance-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let db = database(&root).unwrap();
        let version = "9.99";
        // A test ZIP with an unlisted version and unchanged ROM bytes.
        let original =
            fs::File::open("Originals/BIOS-Firmware/X870E Nova WiFi(4.70)ROM.zip").unwrap();
        let mut original = ZipArchive::new(original).unwrap();
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            format!("X870ENA{version}.ROM"),
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
        std::io::copy(&mut original.by_index(0).unwrap(), &mut zip).unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        let digest = firmware::hash(&bytes);
        fs::write(db.join(format!("{version}-{digest}.zip")), &bytes).unwrap();
        let local = crate::library::load(&root);
        assert!(local.warnings.is_empty());
        assert!(local.local_archives.contains(&digest));
        assert!(import_archive(&root, &local, &bytes, false).is_err());
        fs::write(db.join(receipt_name("9.98", &digest)), &digest).unwrap();
        assert!(!recorded_checksum(&db, version, &digest));
        // Same persistence operation used after a successful catalog match.
        save(&root, version, &digest, &bytes).unwrap();
        let verified = crate::library::load(&root);
        assert!(verified.warnings.is_empty());
        assert!(verified.local_archives.is_empty());
        let backup =
            crate::library::portable(&root, &verified, &std::env::current_exe().unwrap()).unwrap();
        let restored = root.join("restored");
        ZipArchive::new(fs::File::open(root.join(backup)).unwrap())
            .unwrap()
            .extract(&restored)
            .unwrap();
        assert!(recorded_checksum(
            &restored.join("Database"),
            version,
            &digest
        ));
        fs::write(db.join(receipt_name(version, &digest)), "wrong digest").unwrap();
        assert!(crate::library::load(&root).local_archives.contains(&digest));
        fs::remove_dir_all(&root).unwrap();
    }
    #[test]
    fn release_comparison() {
        let cases = [
            (Some("4.70"), None, "Matches 4.70 · Installed BIOS 4.70"),
            (
                Some("4.20"),
                None,
                "Known newer release · 4.70 · Installed BIOS 4.20",
            ),
            (None, Some("4.70"), "Matches 4.70 · Local archive 4.70"),
            (
                None,
                None,
                "Last confirmed stable BIOS 4.70 · installed version unknown",
            ),
            (
                Some("4.80"),
                None,
                "Installed BIOS 4.80 is newer than the last confirmed release (4.70)",
            ),
        ];
        for (installed, local, expected) in cases {
            assert_eq!(
                offline_status(installed, local),
                format!("Live check unavailable · ASRock as of 13 Dec 2026 · {expected}")
            );
        }
        assert_eq!(
            compare_release(Some("4.70"), Some("4.20"), "4.70"),
            "Up to date · Installed BIOS 4.70"
        );
        assert!(compare_release(Some("4.20"), Some("4.70"), "4.70").starts_with("New version"));
        assert!(compare_release(None, Some("4.70"), "4.70").contains("Local archive"));
        assert!(compare_release(None, None, "4.70").contains("unknown"));
        assert!(compare_release(Some("4.80"), None, "4.70").contains("newer than"));
    }
    #[test]
    fn rejects_wrong_checksums_and_incomplete_catalog() {
        let row = format!(
            "<tr><td>SHA256: {}<a href='X870E%20Nova%20WiFi(4.70)ROM.zip'></a></td></tr>",
            KNOWN[0].1
        );
        assert!(catalog(&row).is_ok());
        let next = format!(
            "<tr><td>SHA-256: {}<a href='X870E%20Nova%20WiFi%284.80%29ROM.zip'></a></td></tr>",
            "f".repeat(64)
        );
        let both = format!("{next}{row}");
        let older = row.replace("4.70", "4.20").replace(KNOWN[0].1, KNOWN[1].1);
        assert_eq!(
            catalog(&format!("{next}{older}"))
                .unwrap()
                .iter()
                .map(|(v, _)| v.as_str())
                .collect::<Vec<_>>(),
            ["4.20", "4.80"]
        );
        assert!(catalog(&next).is_err());
        assert!(catalog(&format!("{older}{}", row.replace("2284", "9984"))).is_err());
        assert!(catalog(&format!("{older}{}", row.replace("4.70", "4.80"))).is_err());
        assert_eq!(catalog(&both).unwrap()[1].0, "4.80");
        assert_eq!(
            catalog(&both.replace("SHA-256", "[Beta] SHA-256"))
                .unwrap()
                .len(),
            1
        );
        assert!(catalog(&both.replace("SHA-256", "unbekannt")).is_err());
        assert!(catalog(&both.replace("</tr>", "")).is_err());
        assert!(catalog(&row.replace("2284", "9984")).is_err());
        assert!(catalog(&row.repeat(2)).is_err());
        assert!(catalog("interstitial").is_err());
        assert!(version_key("../4.70").is_none());
    }
    #[test]
    #[ignore = "public ASRock archive outside Originals"]
    fn public_archive() {
        let (_, digest) = KNOWN.into_iter().find(|(v, _)| *v == "4.60").unwrap();
        let bytes = download("4.60", digest).unwrap();
        let root = Path::new("target").join(format!("archive-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        assert_eq!(
            import_archive(&root, &crate::library::Library::default(), &bytes, false).unwrap(),
            "4.60"
        );
        let lib = crate::library::load(&root);
        let dir = root.join("Database");
        fs::remove_file(dir.join(format!("4.60-{digest}.zip"))).unwrap();
        fs::remove_dir(dir).unwrap();
        fs::remove_dir(root).unwrap();
        let menu = &lib.menus["4.60"];
        assert!(menu.files.is_empty());
        assert_eq!(menu.tabs.iter().filter(|(_, id)| id.is_some()).count(), 8);
        assert_eq!(menu.pages.len(), 568);
        assert_eq!(menu.ifr_reach(), (394, 3571));
        let firmware = &lib.firmware[0];
        for variant in ["Rpl", "Phx", "Stx"] {
            let store = format!("AodSetup{variant}");
            let mut matching = firmware.modules.iter().enumerate().filter(|(_, module)| {
                module
                    .stores
                    .iter()
                    .any(|entry| entry.name.eq_ignore_ascii_case(&store))
            });
            let (module_index, module) = matching.next().expect(&store);
            assert!(
                matching.next().is_none(),
                "{store} must identify one module"
            );
            let entry = module
                .forms
                .iter()
                .position(|form| {
                    ["Accept", "Decline"]
                        .iter()
                        .all(|label| form.links.iter().any(|link| link.name == *label))
                })
                .expect("AMD Overclocking entry with Accept and Decline");
            assert!(
                menu.pages
                    .iter()
                    .any(|page| page.module == module_index && page.form == entry)
            );
            println!(
                "{store} · entry {:04X} · {} forms",
                module.forms[entry].id,
                module.forms.len()
            );
        }
        println!("4.60 · 568 forms, 8 tabs, 394 forms and 3571 questions reachable via IFR");
    }

    #[test]
    #[ignore = "explicit public ASRock catalog and archive check"]
    fn public_sources() {
        let versions = online_catalog().expect("Verified board-specific ASRock catalog");
        let reference = versions
            .iter()
            .rev()
            .find(|(v, h)| KNOWN.contains(&(v.as_str(), h.as_str())))
            .expect("At least one known release");
        let (version, hash) = reference;
        let current = "0.00";
        let root = Path::new("target").join(format!("bios-workbench-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let result = apply_catalog(
            &root,
            current,
            version_key(current).unwrap(),
            std::slice::from_ref(reference),
        );
        let files = fs::read_dir(root.join("Database"))
            .into_iter()
            .flatten()
            .flatten()
            .collect::<Vec<_>>();
        let parsed = crate::library::load(&root);
        for file in files {
            fs::remove_file(file.path()).unwrap();
        }
        if root.join("Database").exists() {
            fs::remove_dir(root.join("Database")).unwrap();
        }
        fs::remove_dir(&root).unwrap();
        println!("Catalog: {result:?}");
        result.unwrap();
        assert!(
            parsed
                .firmware
                .iter()
                .any(|f| &f.version == version && &f.archive == hash)
        );
    }
}
