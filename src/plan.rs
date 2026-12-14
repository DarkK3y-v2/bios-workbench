//! Local plans and offline exports only. A setting is scoped to an exact archive and IFR occurrence.
use crate::{
    Result,
    firmware::Firmware,
    hii::Question,
    library::{self, Library},
    update,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    history: Vec<Revision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reference: Option<Reference>,
    active: usize,
    drafts: Vec<Draft>,
    readings: BTreeMap<String, Reading>,
    favorites: BTreeSet<String>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Reference {
    name: String,
    digest: String,
}
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Revision {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    verification: Option<Verification>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    observation: String,
    time: u64,
    action: String,
    archive: String,
    draft: Draft,
    target: String,
    changes: usize,
}
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Verification {
    profile: Reference,
    matched: usize,
    different: usize,
    unverified: usize,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Draft {
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
    // Image 110 has no IFR question. Keep this intent out of numeric settings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    eco: Option<String>,
    #[serde(deserialize_with = "unique_fields")]
    values: BTreeMap<String, String>,
}
impl Default for Plan {
    fn default() -> Self {
        Self {
            active: 0,
            history: Vec::new(),
            reference: None,
            drafts: vec![Draft {
                name: "My plan".into(),
                base: None,
                origin: None,
                eco: None,
                values: BTreeMap::new(),
            }],
            readings: BTreeMap::new(),
            favorites: BTreeSet::new(),
        }
    }
}

// Read the original section.source map without rewriting it until the first edit.
#[derive(Deserialize)]
#[serde(untagged)]
enum Stored {
    Current(Plan),
    Legacy(BTreeMap<String, Values>),
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Values {
    planned: Option<String>,
    reading: Option<Reading>,
}
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Reading {
    value: String,
    time: u64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    archive: String,
    draft: String,
    action: Action,
    #[serde(default, deserialize_with = "unique_fields")]
    batch: BTreeMap<String, String>,
    #[serde(default)]
    key: String,
    #[serde(default)]
    origin: Option<String>,
    value: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Plan,
    Reading,
    Favorite,
    New,
    Import,
    Eco,
    Copy,
    Batch,
    Reset,
    Merge,
    Reference,
    Recover,
    Checkpoint,
    Verify,
    Migrate,
    Rename,
    Select,
    Delete,
}

fn valid_observation(value: &str) -> bool {
    value.encode_utf16().count() <= 240 && !value.chars().any(char::is_control)
}
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim() == name
        && name.chars().count() <= 40
        && !name.chars().any(char::is_control)
}

pub(crate) fn valid(q: &Question, value: &str) -> bool {
    let Ok(n) = value.parse::<i128>() else {
        return false;
    };
    if q.name.is_empty() || n.to_string() != value {
        return false;
    }
    match q.kind {
        "OneOf" => q.options.iter().any(|o| o.value == value),
        "Checkbox" => matches!(n, 0 | 1),
        "Numeric" => {
            let [lo, hi, step] = q.range.as_slice() else {
                return false;
            };
            let (Ok(lo), Ok(hi), Ok(step)) =
                (lo.parse::<i128>(), hi.parse::<i128>(), step.parse::<i128>())
            else {
                return false;
            };
            (lo..=hi).contains(&n) && (step == 0 || (n - lo) % step == 0)
        }
        _ => false,
    }
}
fn question<'a>(fw: &'a Firmware, key: &str) -> Result<&'a Question> {
    let (a, b) = key.split_once('.').ok_or("Invalid location")?;
    let (section, source) = (a.parse::<usize>()?, b.parse::<usize>()?);
    let mut matches = fw
        .modules
        .iter()
        .filter(|m| m.section == section)
        .flat_map(|m| m.questions.iter())
        .filter(|q| q.source == source);
    let q = matches.next().ok_or("IFR question not found")?;
    if matches.next().is_some() || key != format!("{section}.{source}") {
        return Err("Ambiguous location".into());
    }
    Ok(q)
}

fn eco_intent(fw: &Firmware, value: &str) -> bool {
    fw.archive == library::KNOWN[0].1 && matches!(value, "Auto" | "65 W" | "105 W")
}

fn filename(fw: &Firmware) -> String {
    format!("plan-{}.json", fw.archive)
}

pub fn load(root: &Path, fw: &Firmware) -> Result<Plan> {
    let file = root.join("Database").join(filename(fw));
    if !file.try_exists()? {
        return Ok(Plan::default());
    }
    let bytes = library::read(&file, 10_000_000)?;
    let plan = match serde_json::from_slice(&bytes)? {
        Stored::Current(p) => p,
        Stored::Legacy(entries) => {
            let mut p = Plan::default();
            for (key, values) in entries {
                question(fw, &key)?;
                if let Some(value) = values.planned {
                    p.drafts[0].values.insert(key.clone(), value);
                }
                if let Some(reading) = values.reading {
                    p.readings.insert(key, reading);
                }
            }
            p
        }
    };
    let mut names = BTreeSet::new();
    if plan.active >= plan.drafts.len()
        || plan
            .drafts
            .iter()
            .any(|d| !valid_name(&d.name) || !names.insert(d.name.to_lowercase()))
    {
        return Err("Invalid plan selection or duplicate names".into());
    }
    if plan.history.len() > 30
        || plan.history.iter().any(|r| {
            r.archive != fw.archive
                || !valid_name(&r.draft.name)
                || !valid_name(&r.target)
                || !valid_name(&r.action)
                || !valid_observation(&r.observation)
                || r.verification.as_ref().is_some_and(|v| {
                    !valid_reference(&v.profile)
                        || v.matched
                            .checked_add(v.different)
                            .and_then(|n| n.checked_add(v.unverified))
                            != Some(r.draft.values.len() + usize::from(r.draft.eco.is_some()))
                })
        })
        || plan.reference.as_ref().is_some_and(|r| !valid_reference(r))
    {
        return Err("Invalid reference or foreign history".into());
    }
    for d in plan
        .drafts
        .iter()
        .chain(plan.history.iter().map(|r| &r.draft))
    {
        if d.base
            .as_ref()
            .is_some_and(|s| s.len() != 64 || !s.bytes().all(|c| c.is_ascii_hexdigit()))
            || d.eco.as_deref().is_some_and(|s| !eco_intent(fw, s))
        {
            return Err("Invalid profile base or ECO plan".into());
        }
    }
    for (key, value) in plan
        .drafts
        .iter()
        .chain(plan.history.iter().map(|r| &r.draft))
        .flat_map(|d| &d.values)
        .chain(plan.readings.iter().map(|(k, r)| (k, &r.value)))
    {
        if !valid(question(fw, key)?, value) {
            return Err("Stored value does not match firmware".into());
        }
    }
    for key in &plan.favorites {
        if question(fw, key)?.kind == "Password" {
            return Err("Invalid favorite".into());
        }
    }
    Ok(plan)
}

fn valid_reference(r: &Reference) -> bool {
    !r.name.is_empty() && r.digest.len() == 64 && r.digest.bytes().all(|c| c.is_ascii_hexdigit())
}

pub fn edit(root: &Path, lib: &mut Library, request: &str) -> Result<String> {
    let edit: Edit = serde_json::from_str(request)?;
    let fw = lib
        .firmware
        .iter()
        .find(|f| f.archive == edit.archive)
        .ok_or("Unknown archive")?;
    let mut plan = load(root, fw)?;
    if lib.plans.get(&fw.archive) != Some(&plan) || plan.drafts[plan.active].name != edit.draft {
        return Err("Plan was changed externally. Please reopen.".into());
    }
    let Edit {
        key, value, action, ..
    } = edit;
    let active = plan.active;
    let mut observation = String::new();
    let reason = match action {
        Action::Checkpoint => "Manually saved",
        Action::Verify => "Export checked",
        Action::Recover => "Restore",
        Action::Merge => "Plans merged",
        Action::Batch => "Multiple import",
        Action::Reset => "Menu reset",
        Action::Migrate => "Version transfer",
        Action::Delete => "Plan deleted",
        Action::Rename => "Renamed",
        Action::Plan => "Value changed",
        Action::Eco => "ECO target changed",
        Action::Import => "Profile imported",
        Action::Copy => "Copy created",
        Action::New => "New plan",
        _ => "",
    };
    let mut verification = None;
    match action {
        Action::Verify => {
            if plan.drafts[active].values.is_empty() && plan.drafts[active].eco.is_none() {
                return Err("The plan has no changes to check.".into());
            }
            let p = lib
                .profiles
                .iter()
                .find(|p| p.name == value && p.digest == key && p.version == fw.version)
                .ok_or("Export is missing or belongs to a different firmware")?;
            let path = root
                .join(if p.imported {
                    "Database/Profiles"
                } else {
                    "Originals/Profiles"
                })
                .join(&p.name);
            if crate::firmware::hash(&library::read(&path, 0xf055)?) != p.digest {
                return Err("Export changed. Please reload.".into());
            }
            verification = Some(verify_changes(fw, p, &plan.drafts[active])?);
        }
        Action::Checkpoint => {
            if !valid_observation(&value) {
                return Err("Note too long or contains control characters".into());
            }
            observation = value.trim().to_owned();
        }
        Action::Reference => {
            plan.reference = if value.is_empty() {
                None
            } else {
                let p = lib
                    .profiles
                    .iter()
                    .find(|p| p.name == value && p.digest == key && p.version == fw.version)
                    .ok_or("No matching reference profile")?;
                Some(Reference {
                    name: p.name.clone(),
                    digest: p.digest.clone(),
                })
            };
        }
        Action::Recover => {
            let mut restored = plan
                .history
                .get(key.parse::<usize>()?)
                .ok_or("State not found")?
                .draft
                .clone();
            base_profile(lib, fw, &restored)?;
            restored.name = fresh_name(&plan, &restored.name);
            plan.active = plan.drafts.len();
            plan.drafts.push(restored);
        }
        Action::New
        | Action::Import
        | Action::Copy
        | Action::Batch
        | Action::Reset
        | Action::Merge
        | Action::Migrate
        | Action::Rename => {
            if !valid_name(&value)
                || plan.drafts.iter().enumerate().any(|(i, d)| {
                    (i != active || !matches!(action, Action::Rename))
                        && d.name.to_lowercase() == value.to_lowercase()
                })
            {
                return Err("Please choose a unique name with 1 to 40 characters.".into());
            }
            if matches!(action, Action::Rename) {
                plan.drafts[active].name = value;
            } else {
                let mut next = if matches!(
                    action,
                    Action::Copy | Action::Batch | Action::Reset | Action::Merge
                ) {
                    plan.drafts[active].clone()
                } else {
                    let base = if matches!(action, Action::Import) {
                        if !lib.profiles.iter().any(|p| {
                            p.version == fw.version
                                && p.digest == key
                                && Some(&p.name) == edit.origin.as_ref()
                                && !p.values.is_empty()
                        }) {
                            return Err("No matching profile base.".into());
                        }
                        Some(key.clone())
                    } else {
                        None
                    };
                    Draft {
                        name: String::new(),
                        origin: if base.is_some() { edit.origin } else { None },
                        base,
                        eco: None,
                        values: BTreeMap::new(),
                    }
                };
                if matches!(action, Action::Merge) {
                    let source = plan
                        .drafts
                        .iter()
                        .find(|d| d.name == key && d.name != edit.draft)
                        .ok_or("Source plan missing")?;
                    let available = resolved(fw, base_profile(lib, fw, source)?, source)?;
                    base_profile(lib, fw, &next)?;
                    if edit.batch.is_empty() {
                        return Err("No differences selected".into());
                    }
                    for (field, raw) in edit.batch {
                        if field == "eco" && source.eco.as_deref() == Some(raw.as_str()) {
                            next.eco = Some(raw);
                        } else if available.get(&field) == Some(&raw)
                            && valid(question(fw, &field)?, &raw)
                        {
                            next.values.insert(field, raw);
                        } else {
                            return Err("Value does not match source plan".into());
                        }
                    }
                } else if matches!(action, Action::Reset) {
                    // Only direct rows of the specified page. Never follow links into child forms.
                    use crate::navigation::Entry;
                    let page = lib
                        .menus
                        .get(&fw.version)
                        .and_then(|b| b.pages.get(key.parse::<usize>().ok()?))
                        .ok_or("Menu not found")?;
                    let module = &fw.modules[page.module];
                    let mut allowed = BTreeSet::new();
                    for row in &page.rows {
                        match &row.entry {
                            Entry::Question(n) => {
                                let q = &module.questions[*n];
                                allowed.insert(format!("{}.{}", module.section, q.source));
                            }
                            Entry::Caption(name)
                                if name == "ECO Mode"
                                    && row.observations.iter().any(|o| o.image == 110) =>
                            {
                                allowed.insert("eco".to_owned());
                            }
                            _ => {}
                        }
                    }
                    if edit.batch.is_empty() {
                        return Err("No changes selected.".into());
                    }
                    for (field, expected) in edit.batch {
                        if !allowed.contains(&field) {
                            return Err("Entry does not belong to this menu.".into());
                        }
                        let old = if field == "eco" {
                            next.eco.take()
                        } else {
                            question(fw, &field)?;
                            next.values.remove(&field)
                        };
                        if old.as_deref() != Some(expected.as_str()) {
                            return Err("Selection has changed. Reopen preview.".into());
                        }
                    }
                } else if matches!(action, Action::Batch | Action::Migrate) {
                    if edit.batch.is_empty() {
                        return Err("No values selected.".into());
                    }
                    for (field, raw) in edit.batch {
                        if !valid(question(fw, &field)?, &raw) {
                            return Err("Invalid value in selection.".into());
                        }
                        next.values.insert(field, raw);
                    }
                }
                next.name = value;
                plan.active = plan.drafts.len();
                plan.drafts.push(next);
            }
        }
        Action::Eco => {
            if !value.is_empty() && !eco_intent(fw, &value) {
                return Err("Invalid ECO target".into());
            }
            plan.drafts[active].eco = (!value.is_empty()).then_some(value);
        }
        Action::Select => {
            plan.active = plan
                .drafts
                .iter()
                .position(|d| d.name == value)
                .ok_or("Plan missing")?
        }
        Action::Delete => {
            if plan.drafts.len() < 2 || value != edit.draft {
                return Err("Plan cannot be removed".into());
            }
            plan.drafts.remove(active);
            plan.active = active.saturating_sub(1);
        }
        Action::Favorite => {
            let q = question(fw, &key)?;
            if q.kind == "Password" || !matches!(value.as_str(), "0" | "1") {
                return Err("Invalid favorite".into());
            }
            if value == "1" {
                plan.favorites.insert(key);
            } else {
                plan.favorites.remove(&key);
            }
        }
        Action::Reading | Action::Plan => {
            let q = question(fw, &key)?;
            if !value.is_empty() && !valid(q, &value) {
                return Err("Value does not match type, selection, range, or step size".into());
            }
            if matches!(action, Action::Reading) {
                if value.is_empty() {
                    plan.readings.remove(&key);
                } else {
                    let time = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
                    plan.readings.insert(key, Reading { value, time });
                }
            } else if value.is_empty() {
                plan.drafts[active].values.remove(&key);
            } else {
                plan.drafts[active].values.insert(key, value);
            }
        }
    }
    commit(
        root,
        lib,
        edit.archive,
        plan,
        reason,
        observation,
        verification,
    )
}

fn commit(
    root: &Path,
    lib: &mut Library,
    archive: String,
    mut plan: Plan,
    reason: &str,
    observation: String,
    verification: Option<Verification>,
) -> Result<String> {
    let fw = lib
        .firmware
        .iter()
        .find(|f| f.archive == archive)
        .ok_or("Firmware missing")?;
    if lib.plans.get(&archive) != Some(&load(root, fw)?) {
        return Err("Plan was changed externally.".into());
    }
    let previous = &lib.plans[&archive];
    let old = &previous.drafts[previous.active];
    let current = &plan.drafts[plan.active];
    if !reason.is_empty()
        && (previous != &plan || reason == "Manually saved" || verification.is_some())
    {
        let changes = old
            .values
            .iter()
            .filter(|(k, v)| current.values.get(*k) != Some(*v))
            .count()
            + current
                .values
                .keys()
                .filter(|k| !old.values.contains_key(*k))
                .count()
            + usize::from(old.eco != current.eco);
        plan.history.push(Revision {
            verification,
            observation,
            archive: archive.clone(),
            draft: old.clone(),
            action: reason.into(),
            time: SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs(),
            target: current.name.clone(),
            changes,
        });
    }
    if plan.history.len() > 30 {
        plan.history.remove(0);
    }
    let history = std::mem::take(&mut plan.history);
    if serde_json::to_vec_pretty(&plan)?.len() > 2_000_000 {
        return Err("Plan too large".into());
    }
    plan.history = history;
    let bytes = loop {
        let bytes = serde_json::to_vec_pretty(&plan)?;
        if bytes.len() <= 10_000_000 {
            break bytes;
        }
        plan.history.remove(0);
    };
    let dir = update::database(root)?;
    let path = dir.join(filename(fw));
    update::replace_local(&path, &bytes)?;
    lib.plans.insert(archive.clone(), plan);
    Ok(archive)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    archive: String,
    draft: String,
    format: String,
}

fn native_profile(
    root: &Path,
    fw: &Firmware,
    profile: &crate::profile::Profile,
    d: &Draft,
) -> Result<Vec<u8>> {
    // Limit this experiment to the exact reference pair and the three isolated LED bytes.
    if fw.archive != library::KNOWN[0].1
        || d.eco.is_some()
        || !matches!(
            profile.digest.as_str(),
            "ccf13ee972ab05b2fdc349d896b6bda11ba9adc56256c955bf35e131d1c35300"
                | "2db3c88e1d64c768e82fb300ad031eecf9a47999b2b0afabc144333d0dc02576"
        )
    {
        return Err("A25 requires a verified 4.70 template without image-based changes.".into());
    }
    let file = root
        .join(if profile.imported {
            "Database/Profiles"
        } else {
            "Originals/Profiles"
        })
        .join(&profile.name);
    let mut bytes = library::read(&file, 0xf055)?;
    if crate::firmware::hash(&bytes) != profile.digest {
        return Err("Profile source has changed.".into());
    }
    for (key, value) in &d.values {
        let q = question(fw, key)?;
        let address = match (q.form, q.id, q.name.as_str(), q.width) {
            (0x2ae5, 0xda, "Green", 1) => 0x197,
            (0x2ae5, 0xdc, "Speed", 1) => 0x199,
            (0x2ae5, 0xdd, "Brightness", 1) => 0x19a,
            _ => {
                return Err(format!(
                    "{} is not assigned for A25. Please select Workbench JSON.",
                    q.name
                )
                .into());
            }
        };
        if !valid(q, value)
            || !profile.values.iter().any(|v| {
                v.address == address && std::ptr::eq(q, &fw.modules[v.module].questions[v.question])
            })
        {
            return Err("Profile field not unambiguously confirmed.".into());
        }
        bytes[address] = value.parse()?;
    }
    let check = crate::profile::parse(String::new(), &bytes, std::slice::from_ref(fw))?;
    if check.values.len() != profile.values.len()
        || check.values.iter().zip(&profile.values).any(|(a, b)| {
            let m = &fw.modules[a.module];
            let key = format!("{}.{}", m.section, m.questions[a.question].source);
            (a.module, a.question, a.address) != (b.module, b.question, b.address)
                || &a.value != d.values.get(&key).unwrap_or(&b.value)
        })
    {
        return Err("Read-back verification of profile copy failed.".into());
    }
    Ok(bytes)
}

fn base_profile<'a>(
    lib: &'a Library,
    fw: &Firmware,
    d: &Draft,
) -> Result<Option<&'a crate::profile::Profile>> {
    let base = d
        .base
        .as_ref()
        .map(|hash| {
            lib.profiles
                .iter()
                .filter(|p| p.digest == *hash && p.version == fw.version)
                .max_by_key(|p| Some(&p.name) == d.origin.as_ref())
                .ok_or("Profile base missing")
        })
        .transpose()?;

    Ok(base)
}

fn profile_number(q: &Question, value: &str) -> Result<String> {
    if q.signed {
        let shift = 64 - q.width * 8;
        Ok((((value.parse::<u64>()? << shift) as i64) >> shift).to_string())
    } else {
        Ok(value.to_owned())
    }
}

fn verify_changes(fw: &Firmware, p: &crate::profile::Profile, d: &Draft) -> Result<Verification> {
    let mut samples = BTreeMap::new();
    for v in &p.values {
        let m = &fw.modules[v.module];
        let q = &m.questions[v.question];
        let key = format!("{}.{}", m.section, q.source);
        if !d.values.contains_key(&key) {
            continue;
        }
        let value = profile_number(q, &v.value)?;
        samples
            .entry(key)
            .and_modify(|sample| *sample = None)
            .or_insert_with(|| valid(q, &value).then_some(value));
    }
    let mut result = Verification {
        profile: Reference {
            name: p.name.clone(),
            digest: p.digest.clone(),
        },
        matched: 0,
        different: 0,
        unverified: usize::from(d.eco.is_some()),
    };
    for (key, value) in &d.values {
        match samples.get(key).and_then(Option::as_ref) {
            Some(found) if found == value => result.matched += 1,
            Some(_) => result.different += 1,
            None => result.unverified += 1,
        }
    }
    Ok(result)
}

fn resolved(
    fw: &Firmware,
    base: Option<&crate::profile::Profile>,
    d: &Draft,
) -> Result<BTreeMap<String, String>> {
    let mut fields = BTreeMap::new();
    if let Some(p) = base {
        for v in &p.values {
            let m = &fw.modules[v.module];
            let q = &m.questions[v.question];
            let value = profile_number(q, &v.value)?;
            if valid(q, &value) {
                let key = format!("{}.{}", m.section, q.source);
                if fields.insert(key, value).is_some() {
                    return Err("Ambiguous profile base".into());
                }
            }
        }
    }
    fields.extend(d.values.clone());

    Ok(fields)
}

// Reject duplicate keys instead of letting the last value silently win.
fn unique_fields<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> std::result::Result<BTreeMap<String, String>, D::Error> {
    struct Fields;
    impl<'de> serde::de::Visitor<'de> for Fields {
        type Value = BTreeMap<String, String>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("unique BIOS fields")
        }
        fn visit_map<A: serde::de::MapAccess<'de>>(
            self,
            mut map: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            let mut fields = BTreeMap::new();
            while let Some((key, value)) = map.next_entry::<String, String>()? {
                if fields.insert(key, value).is_some() {
                    return Err(serde::de::Error::custom("Duplicate field key"));
                }
            }
            Ok(fields)
        }
    }
    de.deserialize_map(Fields)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Backup {
    format: String,
    archive: String,
    version: String,
    draft: Draft,
    #[serde(deserialize_with = "unique_fields")]
    resolved: BTreeMap<String, String>,
}
fn fresh_name(plan: &Plan, name: &str) -> String {
    let mut candidate = name.to_owned();
    for n in 2.. {
        if !plan
            .drafts
            .iter()
            .any(|d| d.name.to_lowercase() == candidate.to_lowercase())
        {
            break;
        }
        let suffix = format!(" ({n})");
        candidate = name.chars().take(40 - suffix.len()).collect::<String>() + &suffix;
    }
    candidate
}
pub fn restore(root: &Path, lib: &mut Library, path: &Path) -> Result<(String, String)> {
    let b: Backup = serde_json::from_slice(&library::read(path, 4_000_000)?)?;
    if b.format != "BIOS Workbench 1" {
        return Err("Unknown Workbench format.".into());
    }
    let fw = lib
        .firmware
        .iter()
        .find(|f| f.archive == b.archive && f.version == b.version)
        .ok_or("Exact BIOS archive missing.")?;
    let mut plan = load(root, fw)?;
    let mut d = b.draft;
    if !valid_name(&d.name)
        || d.eco.as_deref().is_some_and(|s| !eco_intent(fw, s))
        || d.origin.is_some() && d.base.is_none()
    {
        return Err("Invalid plan data.".into());
    }
    let base = base_profile(lib, fw, &d)?;
    for (key, value) in &d.values {
        if !valid(question(fw, key)?, value) {
            return Err("Plan value does not match archive.".into());
        }
    }
    if resolved(fw, base, &d)? != b.resolved {
        return Err("Resolved values do not match plan and base.".into());
    }
    d.origin = base.map(|p| p.name.clone());
    let name = fresh_name(&plan, &d.name);
    d.name = name.clone();
    plan.active = plan.drafts.len();
    plan.drafts.push(d);
    commit(
        root,
        lib,
        b.archive,
        plan,
        "JSON imported",
        String::new(),
        None,
    )?;
    Ok((b.version, name))
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn checklist_value(q: &Question, v: &str) -> String {
    if q.kind == "Checkbox" {
        return if v == "1" {
            "Enabled (1)"
        } else {
            "Disabled (0)"
        }
        .into();
    }
    let mut names = q
        .options
        .iter()
        .filter(|o| o.value == v && !o.name.is_empty());
    if let Some(o) = names.next()
        && names.next().is_none()
    {
        if o.name.contains("%d") {
            format!("Code {v} (dynamic text)")
        } else {
            format!("{} ({v})", o.name)
        }
    } else {
        v.into()
    }
}

fn checklist(
    lib: &Library,
    fw: &Firmware,
    d: &Draft,
    base: Option<&crate::profile::Profile>,
) -> Result<Vec<u8>> {
    use crate::navigation::Entry;
    let board = lib.menus.get(&fw.version).ok_or("Menu data missing")?;
    let count = d.values.len() + usize::from(d.eco.is_some());
    if count == 0 {
        return Err("No own entries for the checklist.".into());
    }
    let mut blank = d.clone();
    blank.values.clear();
    let inherited = resolved(fw, base, &blank)?;
    let mut html = String::from(
        r#"<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>BIOS checklist</title><style>
body{max-width:780px;margin:auto;padding:20px;font:16px/1.5 system-ui;color:#17212b;overflow-wrap:anywhere}
h1{font-size:24px}h2{font-size:16px;margin-top:24px;color:#126761;break-after:avoid}
label{display:flex;gap:12px;padding:12px 0;border-top:1px solid #ccd5da;break-inside:avoid}
input{width:20px;height:20px;flex:none;accent-color:#126761}
label>span{min-width:0}input:checked+span{color:#556777}input:checked+span:before{content:"Verified · ";font-weight:bold}
@media(max-width:480px){body{padding:12px}label{gap:8px;min-height:44px}input{width:24px;height:24px}}
small{display:block;color:#556777}strong{color:#126761}
@media print{body{font-size:10pt;padding:0}h2{margin-top:12px;font-size:12pt}label{padding:3px 0}h1{font-size:16pt}h2,small,strong{color:black}h2{break-after:avoid-page}input{width:13pt;height:13pt}}
</style>"#,
    );
    html.push_str(&format!("<h1>{} · BIOS {}</h1><p>Planned changes: {count} · Check each setting manually. Availability and compatibility are unknown. Checkmarks are temporary. Compare a fresh export in Review plan.</p><small>Archive {} · Base {}</small>",escape_html(&d.name),escape_html(&fw.version),escape_html(&fw.archive),escape_html(base.map_or("none",|p|p.name.as_str()))));
    let mut queue = board.ordered.clone();
    queue.sort_by_key(|&id| {
        board.pages[id]
            .route
            .first()
            .and_then(|step| board.tabs.iter().position(|(_, tab)| *tab == Some(step.id)))
            .unwrap_or(board.tabs.len())
    });
    queue.extend((0..board.pages.len()).filter(|id| {
        let page = &board.pages[*id];
        page.route.is_empty() && page.local_route.is_empty()
    }));
    let mut remaining = d.values.clone();
    for id in queue {
        let page = &board.pages[id];
        let m = &fw.modules[page.module];
        let mut heading = false;
        for n in page.order.iter().copied().chain(0..page.rows.len()) {
            let Entry::Question(index) = page.rows[n].entry else {
                continue;
            };
            let q = &m.questions[index];
            let key = format!("{}.{}", m.section, q.source);
            let Some(v) = remaining.remove(&key) else {
                continue;
            };
            if !heading {
                let path = page.parts.join(" › ");
                html.push_str(&format!("<h2>{}</h2>", escape_html(&path)));
                heading = true;
            }
            let old = inherited
                .get(&key)
                .map(|x| checklist_value(q, x))
                .unwrap_or_else(|| "—".into());
            let title = q
                .name
                .split_once("[1;37;m")
                .filter(|(name, tail)| !name.trim().is_empty() && tail.ends_with("[;;m"))
                .map_or(q.name.as_str(), |(name, _)| name.trim());
            html.push_str(&format!("<label><input type=checkbox><span><b>{}</b><small>Base {} · Field {key}</small>Custom <strong>{}</strong></span></label>",escape_html(title),escape_html(&old),escape_html(&checklist_value(q,&v))));
        }
    }
    if !remaining.is_empty() {
        return Err("Incomplete menu mapping. Please use JSON.".into());
    }
    if let Some(eco) = &d.eco {
        let page = board
            .pages
            .iter()
            .find(|page| {
                page.rows.iter().any(|row| {
                    matches!(&row.entry, Entry::Caption(name) if name == "ECO Mode")
                        && row.observations.iter().any(|o| o.image == 110)
                })
            })
            .ok_or("ECO Mode image reference missing")?;
        html.push_str(&format!("<h2>{} · Image 110 · Planning goal only, no firmware field</h2><label><input type=checkbox><span>ECO Mode · {}</span></label>",escape_html(&page.parts.join(" › ")),escape_html(eco)));
    }
    html.push_str("</html>");
    Ok(html.into_bytes())
}

struct PreparedExport<'a> {
    version: &'a str,
    bytes: Vec<u8>,
    ext: &'static str,
    fields: Option<usize>,
}

// Preview and export share source checks and serialization. Only export writes to disk.
fn prepare_export<'a>(root: &Path, lib: &'a Library, request: &str) -> Result<PreparedExport<'a>> {
    let args: Export = serde_json::from_str(request)?;
    let fw = lib
        .firmware
        .iter()
        .find(|f| f.archive == args.archive)
        .ok_or("Firmware missing")?;
    let plan = load(root, fw)?;
    let d = &plan.drafts[plan.active];
    if lib.plans.get(&fw.archive) != Some(&plan) || d.name != args.draft {
        return Err("Plan has changed. Please reopen.".into());
    }
    let base = base_profile(lib, fw, d)?;
    let (bytes, ext, fields) = match args.format.as_str() {
        "html" => (
            checklist(lib, fw, d, base)?,
            "html",
            Some(d.values.len() + usize::from(d.eco.is_some())),
        ),
        "a25" => (
            native_profile(root, fw, base.ok_or("Profile base missing")?, d)?,
            "A25",
            None,
        ),
        "json" => {
            let fields = resolved(fw, base, d)?;
            let data = serde_json::json!({"format":"BIOS Workbench 1","archive":fw.archive,"version":fw.version,
                "draft":d,"resolved":fields});
            (
                serde_json::to_vec_pretty(&data)?,
                "json",
                Some(fields.len()),
            )
        }
        _ => return Err("Unknown format".into()),
    };
    Ok(PreparedExport {
        version: &fw.version,
        bytes,
        ext,
        fields,
    })
}

pub fn preview(root: &Path, lib: &Library, request: &str) -> Result<String> {
    let candidate = prepare_export(root, lib, request)?;
    if candidate.ext == "html" {
        return Ok(format!(
            "Entries in checklist: {}",
            candidate.fields.unwrap_or_default()
        ));
    }
    Ok(match candidate.fields {
        Some(0) => "No resolved fields in JSON.".into(),
        Some(1) => "1 resolved field in JSON.".into(),
        Some(n) => format!("{n} resolved fields in JSON."),
        None => "A25 copy successfully read back from memory.".into(),
    })
}

pub fn export(root: &Path, lib: &Library, request: &str) -> Result<String> {
    let PreparedExport {
        version,
        bytes,
        ext,
        ..
    } = prepare_export(root, lib, request)?;
    let dir = update::database(root)?;
    let file = format!(
        "Custom-{}-{}.{}",
        version,
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis(),
        ext
    );
    let path = dir.join(&file);
    let mut out = fs::File::create_new(&path)?;
    if let Err(e) = out.write_all(&bytes).and_then(|_| out.sync_all()) {
        drop(out);
        let _ = fs::remove_file(path);
        return Err(e.into());
    }
    Ok(format!("Database/{file}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn verification_records_an_exact_plan_snapshot() {
        let mut lib = library::load(Path::new("."));
        let fw = lib.firmware.iter().find(|f| f.version == "4.70").unwrap();
        let archive = fw.archive.clone();
        let profile = lib
            .profiles
            .iter()
            .find(|p| p.name == "userdefault1x-4.70")
            .unwrap();
        let root = Path::new("target").join(format!("verification-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let sources = root.join("Originals/Profiles");
        fs::create_dir_all(&sources).unwrap();
        let source = sources.join(&profile.name);
        fs::copy(Path::new("Originals/Profiles").join(&profile.name), &source).unwrap();
        let db = root.join("Database");
        fs::create_dir(&db).unwrap();
        let planfile = db.join(filename(fw));
        let key = |id| {
            let m = &fw.modules[0];
            let q = m
                .questions
                .iter()
                .find(|q| q.id == id && q.form == 0x2ae5)
                .unwrap();
            format!("{}.{}", m.section, q.source)
        };
        let green = key(0xda);
        let mut plan = Plan::default();
        plan.drafts[0].values =
            BTreeMap::from([(green.clone(), "100".into()), (key(0xdd), "85".into())]);
        plan.drafts[0].eco = Some("105 W".into());
        fs::write(&planfile, serde_json::to_vec(&plan).unwrap()).unwrap();
        lib.plans.insert(archive.clone(), plan);
        let mut request = json!({"archive":archive,"draft":"My plan","action":"verify","key":profile.digest,"value":profile.name});
        let previous = fs::read(&planfile).unwrap();
        let digest = request["key"].clone();
        request["key"] = json!("invalid");
        assert!(edit(&root, &mut lib, &request.to_string()).is_err());
        assert_eq!(fs::read(&planfile).unwrap(), previous);
        request["key"] = digest;
        edit(&root, &mut lib, &request.to_string()).unwrap();
        let change =
            json!({"archive":archive,"draft":"My plan","action":"plan","key":green,"value":"101"});
        edit(&root, &mut lib, &change.to_string()).unwrap();
        let p = load(
            &root,
            lib.firmware.iter().find(|f| f.archive == archive).unwrap(),
        )
        .unwrap();
        let r = &p.history[0];
        let verified = r.verification.as_ref().unwrap();
        assert_eq!(
            (verified.matched, verified.different, verified.unverified),
            (1, 1, 1)
        );
        assert_eq!(r.draft.values[&green], "100");
        assert_eq!(p.drafts[0].values[&green], "101");
        let previous = fs::read(&planfile).unwrap();
        fs::write(&source, b"changed").unwrap();
        assert!(edit(&root, &mut lib, &request.to_string()).is_err());
        assert_eq!(fs::read(&planfile).unwrap(), previous);
        fs::remove_file(source).unwrap();
        fs::remove_file(planfile).unwrap();
        for dir in [sources, root.join("Originals"), db, root] {
            fs::remove_dir(dir).unwrap();
        }
    }

    #[test]
    fn exact_profile_roundtrip() {
        let mut lib = library::load(Path::new("."));
        let fw = lib.firmware.iter().find(|f| f.version == "4.70").unwrap();
        let base = lib
            .profiles
            .iter()
            .find(|p| p.name == "userdefault1-4.70")
            .unwrap();
        let mut d = Draft {
            name: "RGB".into(),
            base: Some(base.digest.clone()),
            origin: Some(base.name.clone()),
            eco: None,
            values: BTreeMap::new(),
        };
        let key = |id| {
            let m = &fw.modules[0];
            let q = m
                .questions
                .iter()
                .find(|q| q.id == id && q.form == 0x2ae5)
                .unwrap();
            format!("{}.{}", m.section, q.source)
        };
        for (id, v) in [(0xda, "100"), (0xdc, "128"), (0xdd, "150")] {
            d.values.insert(key(id), v.into());
        }
        let archive = fw.archive.clone();
        lib.plans.insert(
            archive.clone(),
            Plan {
                drafts: vec![d.clone()],
                ..Plan::default()
            },
        );
        let request = json!({"archive":archive,"draft":"RGB","format":"a25"});
        let root = Path::new("target").join(format!("a25-preview-test-{}", std::process::id()));
        let sources = root.join("Originals/Profiles");
        let database = root.join("Database");
        fs::create_dir_all(&sources).unwrap();
        fs::create_dir(&database).unwrap();
        let source = sources.join(&base.name);
        fs::copy(Path::new("Originals/Profiles").join(&base.name), &source).unwrap();
        let file = database.join(filename(fw));
        fs::write(&file, serde_json::to_vec(&lib.plans[&archive]).unwrap()).unwrap();
        assert_eq!(
            preview(&root, &lib, &request.to_string()).unwrap(),
            "A25 copy successfully read back from memory."
        );
        assert_eq!(fs::read_dir(&database).unwrap().count(), 1);
        fs::remove_file(source).unwrap();
        fs::remove_file(file).unwrap();
        for dir in [sources, root.join("Originals"), database, root] {
            fs::remove_dir(dir).unwrap();
        }
        let result = || native_profile(Path::new("."), fw, base, &d);
        assert_eq!(
            result().unwrap(),
            fs::read("Originals/Profiles/userdefault1x-4.70").unwrap()
        );
        let reverse = lib
            .profiles
            .iter()
            .find(|p| p.name == "userdefault1x-4.70")
            .unwrap();
        for (profile, expected) in [(base, (0, 3, 0)), (reverse, (3, 0, 0))] {
            let verified = verify_changes(fw, profile, &d).unwrap();
            assert_eq!(
                (verified.matched, verified.different, verified.unverified),
                expected
            );
            assert_eq!(verified.profile.digest, profile.digest);
        }
        let checklist = String::from_utf8(checklist(&lib, fw, &d, Some(base)).unwrap()).unwrap();
        assert!(checklist.contains("<h2>Tool › ASR USB LED test form</h2>"));
        assert_eq!(checklist.matches("<input type=checkbox>").count(), 3);
        for (title, old, planned) in [
            ("Green", "128", "100"),
            ("Speed", "51", "128"),
            ("Brightness", "85", "150"),
        ] {
            let (_, row) = checklist.split_once(&format!("<b>{title}</b>")).unwrap();
            let (row, _) = row.split_once("</label>").unwrap();
            assert!(row.contains(&format!("Base {old} ·")));
            assert!(row.contains(&format!("<strong>{planned}</strong>")));
        }
        let mut copy = d.clone();
        copy.base = Some(reverse.digest.clone());
        copy.origin = Some(reverse.name.clone());
        for (id, v) in [(0xda, "128"), (0xdc, "51"), (0xdd, "85")] {
            copy.values.insert(key(id), v.into());
        }
        assert_eq!(
            native_profile(Path::new("."), fw, reverse, &copy).unwrap(),
            fs::read("Originals/Profiles/userdefault1-4.70").unwrap()
        );
        d.eco = Some("65 W".into());
        assert!(native_profile(Path::new("."), fw, base, &d).is_err());
        d.eco = None;
        d.values.insert(key(0xd9), "1".into());
        assert!(native_profile(Path::new("."), fw, base, &d).is_err());
    }
    #[test]
    fn profile_base_survives_reload_and_export() {
        let mut lib = library::load(Path::new("."));
        let fw = lib.firmware.iter().find(|f| f.version == "4.70").unwrap();
        let archive = fw.archive.clone();
        let profile = lib
            .profiles
            .iter()
            .find(|p| p.name == "userdefault1-4.70")
            .unwrap();
        let source = profile.name.clone();
        let digest = profile.digest.clone();
        let root = Path::new("target").join(format!("custom-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        lib.plans.insert(archive.clone(), Plan::default());
        let mut request = json!({"archive":archive,"draft":"My plan","action":"import","key":digest,"origin":"userdefault1x-4.70","value":"Test"});
        assert!(edit(&root, &mut lib, &request.to_string()).is_err());
        request["origin"] = json!(source);
        edit(&root, &mut lib, &request.to_string()).unwrap();
        let intent = json!({"archive":archive,"draft":"Test","action":"eco","value":"105 W"});
        edit(&root, &mut lib, &intent.to_string()).unwrap();
        let fw = lib.firmware.iter().find(|f| f.archive == archive).unwrap();
        let reloaded = load(&root, fw).unwrap();
        let draft = &reloaded.drafts[reloaded.active];
        assert_eq!(draft.origin.as_ref(), Some(&source));
        assert_eq!(draft.base.as_ref(), Some(&digest));
        assert_eq!(draft.eco.as_deref(), Some("105 W"));
        let mut export_request = json!({"archive":archive,"draft":"Test","format":"a25"});
        assert!(preview(&root, &lib, &export_request.to_string()).is_err());
        assert!(export(&root, &lib, &export_request.to_string()).is_err());
        export_request["format"] = json!("json");
        let preview_request = export_request.to_string();
        let original = fs::read(root.join("Database").join(filename(fw))).unwrap();
        assert_eq!(
            preview(&root, &lib, &preview_request).unwrap(),
            "3661 resolved fields in JSON."
        );
        assert_eq!(fs::read_dir(root.join("Database")).unwrap().count(), 1);
        assert_eq!(
            fs::read(root.join("Database").join(filename(fw))).unwrap(),
            original
        );
        let mut stale = export_request.clone();
        stale["draft"] = json!("Other plan");
        assert!(preview(&root, &lib, &stale.to_string()).is_err());
        let output = root.join(export(&root, &lib, &export_request.to_string()).unwrap());
        let payload: serde_json::Value =
            serde_json::from_slice(&fs::read(&output).unwrap()).unwrap();
        assert_eq!(payload["resolved"].as_object().unwrap().len(), 3661);
        assert_eq!(payload["draft"]["eco"], "105 W");
        let planfile = root.join("Database").join(filename(fw));
        let original = fs::read(&output).unwrap();
        let mut bad = payload.clone();
        bad["resolved"] = json!({});
        fs::write(&output, bad.to_string()).unwrap();
        assert!(restore(&root, &mut lib, &output).is_err());
        let mut missing = payload.clone();
        missing["draft"]["base"] = json!("0".repeat(64));
        fs::write(&output, missing.to_string()).unwrap();
        assert!(restore(&root, &mut lib, &output).is_err());
        let mut wrong = payload.clone();
        wrong["archive"] = json!("0".repeat(64));
        fs::write(&output, wrong.to_string()).unwrap();
        assert!(restore(&root, &mut lib, &output).is_err());
        let duplicate =
            payload
                .to_string()
                .replacen("\"values\":{}", r#""values":{"1.2":"0","1.2":"1"}"#, 1);
        assert!(serde_json::from_str::<Backup>(&duplicate).is_err());
        assert_eq!(
            fs::read(&planfile).unwrap(),
            serde_json::to_vec_pretty(&lib.plans[&archive]).unwrap()
        );
        fs::write(&output, original).unwrap();
        assert_eq!(restore(&root, &mut lib, &output).unwrap().1, "Test (2)");
        assert_eq!(
            lib.plans[&archive].drafts.last().unwrap().eco.as_deref(),
            Some("105 W")
        );
        let reference = json!({"archive":archive,"draft":"Test (2)","action":"reference","value":source,"key":digest});
        edit(&root, &mut lib, &reference.to_string()).unwrap();
        let mut checkpoint = json!({"archive":archive,"draft":"Test (2)","action":"checkpoint","value":"x".repeat(241)});
        let unchanged = fs::read(&planfile).unwrap();
        assert!(edit(&root, &mut lib, &checkpoint.to_string()).is_err());
        assert_eq!(fs::read(&planfile).unwrap(), unchanged);
        checkpoint["value"] = json!("Cold boot verified");
        edit(&root, &mut lib, &checkpoint.to_string()).unwrap();
        let saved = &lib.plans[&archive];
        assert_eq!(saved.reference.as_ref().unwrap().name, source);
        assert_eq!(
            saved.history.last().unwrap().observation,
            "Cold boot verified"
        );
        let recover = json!({"archive":archive,"draft":"Test (2)","action":"recover","value":"","key":(saved.history.len()-1).to_string()});
        let before = fs::read(&planfile).unwrap();
        let profiles = std::mem::take(&mut lib.profiles);
        assert!(edit(&root, &mut lib, &recover.to_string()).is_err());
        assert_eq!(fs::read(&planfile).unwrap(), before);
        lib.profiles = profiles;
        edit(&root, &mut lib, &recover.to_string()).unwrap();
        let plan = load(
            &root,
            lib.firmware.iter().find(|f| f.archive == archive).unwrap(),
        )
        .unwrap();
        assert_eq!(plan.drafts[plan.active].name, "Test (2) (2)");
        assert_eq!(plan.drafts[plan.active].base.as_ref(), Some(&digest));
        assert_eq!(plan.reference.unwrap().name, source);
        let mut invalid = serde_json::to_value(&lib.plans[&archive]).unwrap();
        invalid["history"][0]["archive"] = json!("wrong");
        fs::write(&planfile, invalid.to_string()).unwrap();
        assert!(
            load(
                &root,
                lib.firmware.iter().find(|f| f.archive == archive).unwrap()
            )
            .is_err()
        );
        fs::remove_file(output).unwrap();
        fs::remove_file(planfile).unwrap();
        fs::remove_dir(root.join("Database")).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn separate_readings_and_plans() {
        let mut lib = library::load(Path::new("."));
        let fw = lib.firmware.iter().find(|f| f.version == "4.70").unwrap();
        let archive = fw.archive.clone();
        let module = &fw.modules[0];
        let offset = fw
            .modules
            .iter()
            .flat_map(|m| &m.questions)
            .find(|q| q.signed && q.range.first().is_some_and(|lo| lo == "-100"))
            .unwrap();
        assert!(valid(offset, "-95"));
        assert!(!valid(offset, "-94"));
        assert!(!valid(offset, "-105"));
        let key = |id| {
            format!(
                "{}.{}",
                module.section,
                module.questions.iter().find(|q| q.id == id).unwrap().source
            )
        };
        let green_index = module.questions.iter().position(|q| q.id == 0xda).unwrap();
        let green = key(0xda);
        let password = key(0x11f);
        let mode = key(0xd8);
        let root = Path::new("target").join(format!("plan-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        lib.plans.insert(archive.clone(), Plan::default());
        let set = |lib: &mut Library, key: &str, value: &str, reading: bool| {
            edit(
                &root,
                lib,
                &json!({
                    "archive":archive,"draft":"My plan","key":key,"value":value,"action":if reading {"reading"}else{"plan"}
                })
                .to_string(),
            )
        };
        assert!(set(&mut lib, &password, "123", false).is_err());
        assert!(set(&mut lib, &green, "256", false).is_err());
        assert!(set(&mut lib, &mode, "9999", false).is_err());
        let batch = json!({"archive":archive,"draft":"My plan","action":"batch","value":"Test","batch":{(green.clone()):"42",(mode.clone()):"9999"}});
        assert!(edit(&root, &mut lib, &batch.to_string()).is_err());
        assert!(!root.join("Database").exists());
        set(&mut lib, &green, "100", true).unwrap();
        set(&mut lib, &green, "128", false).unwrap();
        let get = |lib: &Library| {
            load(
                &root,
                lib.firmware.iter().find(|f| f.archive == archive).unwrap(),
            )
            .unwrap()
        };
        assert_eq!(get(&lib).drafts[0].values[&green], "128");
        assert!(
            load(
                &root,
                lib.firmware.iter().find(|f| f.version == "4.20").unwrap()
            )
            .unwrap()
            .drafts[0]
                .values
                .is_empty()
        );
        set(&mut lib, &green, "", false).unwrap();
        let saved = get(&lib);
        assert!(!saved.drafts[0].values.contains_key(&green));
        assert_eq!(saved.readings[&green].value, "100");
        set(&mut lib, &green, "", true).unwrap();
        let mut cleared = get(&lib);
        assert_eq!(cleared.history.len(), 2);
        assert_eq!(cleared.history.last().unwrap().draft.values[&green], "128");
        cleared.history.clear();
        assert!(cleared == Plan::default());
        let path = root.join("Database").join(format!("plan-{archive}.json"));
        let legacy = json!({green.clone():{"planned":"147","reading":{"value":"126","time":100}}});
        fs::write(&path, legacy.to_string()).unwrap();
        assert!(set(&mut lib, &green, "5", false).is_err());
        let imported = get(&lib);
        lib.plans.insert(archive.clone(), imported);
        let manage = |lib: &mut Library, draft: &str, action: &str, value: &str| {
            edit(
                &root,
                lib,
                &json!({"archive":archive,"draft":draft,"action":action,"value":value,"key":green})
                    .to_string(),
            )
        };
        assert!(manage(&mut lib, "My plan", "delete", "My plan").is_err());
        manage(&mut lib, "My plan", "favorite", "1").unwrap();
        manage(&mut lib, "My plan", "copy", "Test").unwrap();
        assert!(manage(&mut lib, "Test", "new", "test").is_err());
        assert!(set(&mut lib, &green, "99", false).is_err());
        manage(&mut lib, "Test", "plan", "99").unwrap();
        manage(&mut lib, "Test", "rename", "Quiet").unwrap();
        manage(&mut lib, "Quiet", "new", "Empty").unwrap();
        assert!(get(&lib).drafts[2].values.is_empty());
        manage(&mut lib, "Empty", "select", "Quiet").unwrap();
        let data = get(&lib);
        assert_eq!(data.active, 1);
        assert_eq!(data.drafts[0].values[&green], "147");
        assert_eq!(data.drafts[1].values[&green], "99");
        assert!(data.favorites.contains(&green));
        assert_eq!(data.readings[&green].time, 100);
        manage(&mut lib, "Quiet", "delete", "Quiet").unwrap();
        assert_eq!(get(&lib).drafts.len(), 2);
        let batch = json!({"archive":archive,"draft":"My plan","action":"batch","value":"Test","batch":{(green.clone()):"42",(mode.clone()):"1"}});
        edit(&root, &mut lib, &batch.to_string()).unwrap();
        let data = get(&lib);
        assert_eq!(data.drafts[0].values[&green], "147");
        assert_eq!(data.drafts[data.active].values[&green], "42");
        let req = json!({"draft":"Test","archive":archive,"format":"html"});
        let page = String::from_utf8(prepare_export(&root, &lib, &req.to_string()).unwrap().bytes)
            .unwrap();
        assert_eq!(page.matches("<input type=checkbox>").count(), 2);
        assert!(page.contains("<h2>Tool › ASR USB LED test form</h2>"));
        assert!(page.contains("Green") && page.contains("42") && !page.contains("<script"));
        assert_eq!(escape_html("<&>"), "&lt;&amp;&gt;");
        let req = json!({"draft":"Test","archive":archive,"format":"json"});
        let path = root.join(export(&root, &lib, &req.to_string()).unwrap());
        assert_eq!(restore(&root, &mut lib, &path).unwrap().1, "Test (2)");
        assert_eq!(
            get(&lib).drafts.last().unwrap().values,
            data.drafts[data.active].values
        );
        let transfer = json!({"archive":archive,"draft":"Test (2)","action":"migrate","value":"Transfer","batch":{(green.clone()):"33"}});
        edit(&root, &mut lib, &transfer.to_string()).unwrap();
        let data = get(&lib);
        let fresh = &data.drafts[data.active];
        assert_eq!(fresh.values.len(), 1);
        assert_eq!(fresh.values[&green], "33");
        assert!(fresh.base.is_none());
        let board = &lib.menus["4.70"];
        let page=board.pages.iter().position(|page|page.module==0 && page.rows.iter().any(|r|matches!(r.entry,crate::navigation::Entry::Question(n) if n==green_index))).unwrap();
        let mut reset = json!({"archive":archive,"draft":"Transfer","action":"reset","value":"Without Green","key":page.to_string(),"batch":{(green.clone()):"33"}});
        let file = root.join("Database").join(format!("plan-{archive}.json"));
        let previous = fs::read(&file).unwrap();
        for (prop, bad) in [
            ("archive", json!("unknown")),
            ("draft", json!("Test")),
            ("key", json!("999999")),
            ("batch", json!({})),
            ("batch", json!({(green.clone()):"34"})),
            ("batch", json!({(green.clone()):"33","eco":"105 W"})),
        ] {
            let mut request = reset.clone();
            request[prop] = bad;
            assert!(edit(&root, &mut lib, &request.to_string()).is_err());
            assert_eq!(fs::read(&file).unwrap(), previous);
        }
        let duplicate = reset.to_string().replace(
            &format!(r#""{green}":"33""#),
            &format!(r#""{green}":"33","{green}":"33""#),
        );
        assert!(edit(&root, &mut lib, &duplicate).is_err());
        assert_eq!(fs::read(&file).unwrap(), previous);
        edit(&root, &mut lib, &reset.to_string()).unwrap();
        let saved = get(&lib);
        assert!(saved.drafts[saved.active].values.is_empty());
        assert_eq!(saved.drafts[data.active].values[&green], "33");
        assert_eq!(saved.favorites, data.favorites);
        assert_eq!(saved.readings[&green].value, "126");
        reset["draft"] = json!("Without Green");
        reset["value"] = json!("One more copy");
        assert!(edit(&root, &mut lib, &reset.to_string()).is_err());
        let mut merge = json!({"archive":archive,"draft":"Without Green","action":"merge","value":"Mix","key":"Test","batch":{(green.clone()):"88"}});
        assert!(edit(&root, &mut lib, &merge.to_string()).is_err());
        merge["batch"][&green] = json!("42");
        edit(&root, &mut lib, &merge.to_string()).unwrap();
        let merged = get(&lib);
        assert_eq!(merged.drafts[merged.active].values.len(), 1);
        assert_eq!(merged.drafts[merged.active].values[&green], "42");
        assert!(merged.drafts[saved.active].values.is_empty());
        for _ in 0..31 {
            manage(&mut lib, "Mix", "checkpoint", "").unwrap();
        }
        assert_eq!(get(&lib).history.len(), 30);
        fs::remove_file(path).unwrap();
        fs::remove_file(root.join("Database").join(format!("plan-{archive}.json"))).unwrap();
        fs::remove_dir(root.join("Database")).unwrap();
        fs::remove_dir(root).unwrap();
    }
    #[test]
    fn checklist_uses_canonical_paths_for_setup_category_and_eco_mode() {
        let lib = library::load(Path::new("."));
        let fw = lib.firmware.iter().find(|fw| fw.version == "4.70").unwrap();
        let board = &lib.menus["4.70"];
        let (page, key, raw) = board
            .ordered
            .iter()
            .find_map(|&id| {
                let page = &board.pages[id];
                if !page
                    .parts
                    .iter()
                    .any(|part| part == "Advanced · Setup category")
                {
                    return None;
                }
                let m = &fw.modules[page.module];
                page.rows.iter().find_map(|row| {
                    let crate::navigation::Entry::Question(index) = row.entry else {
                        return None;
                    };
                    let q = &m.questions[index];
                    let (_, value) = q.defaults.iter().find(|(_, value)| valid(q, value))?;
                    Some((page, format!("{}.{}", m.section, q.source), value.clone()))
                })
            })
            .expect("4.70 contains an editable setting below Advanced · Setup category");
        assert_eq!(page.parts[0], "Advanced");
        let draft = Draft {
            name: "Category".into(),
            origin: None,
            base: None,
            eco: Some("105 W".into()),
            values: BTreeMap::from([(key, raw)]),
        };
        let html = String::from_utf8(checklist(&lib, fw, &draft, None).unwrap()).unwrap();
        assert!(html.contains(&format!(
            "<h2>{}</h2>",
            escape_html(&page.parts.join(" › "))
        )));
        assert!(
            html.contains(
                "<h2>Advanced › AMD Overclocking › AMD Overclocking › ECO Mode · Image 110"
            )
        );
        assert!(html.contains("<span>ECO Mode · 105 W</span>"));
    }
}
