//! Read-only board navigation. Page and row indices are local to one archive.
use crate::{
    firmware::Firmware,
    hii::{Module, Question},
};
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Deserialize)]
struct Reference {
    archive: String,
    tabs: Vec<String>,
    screens: Vec<Screen>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
struct Screen {
    file: String,
    sha256: String,
    module: String,
    form: String,
    title: String,
    rows: Vec<String>,
    dimmed: Vec<String>,
    values: std::collections::BTreeMap<String, String>,
}
static REFERENCE: LazyLock<Reference> = LazyLock::new(|| {
    serde_json::from_str(include_str!("screens-4.70.json")).expect("embedded screen index")
});

pub fn picture(archive: &str, number: usize) -> Option<(&'static str, &'static str)> {
    if archive != REFERENCE.archive {
        return None;
    }
    let s = REFERENCE.screens.get(number.checked_sub(1)?)?;
    Some((&s.file, &s.sha256))
}

#[derive(Serialize)]
pub struct Board {
    pub tabs: Vec<(String, Option<usize>)>,
    pub pages: Vec<Page>,
    pub files: Vec<String>,
    pub ordered: Vec<usize>,
}
#[derive(Clone, Copy, Serialize)]
pub struct Step {
    pub id: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    via: Option<usize>,
}
#[derive(Serialize)]
pub struct Page {
    pub module: usize,
    pub form: usize,
    pub rows: Vec<Row>,
    pub images: Vec<usize>,
    pub order: Vec<usize>,
    pub route: Vec<Step>,
    pub local_route: Vec<Step>,
    pub parts: Vec<String>,
    title: String,
    variant_suffix: String,
    category: bool,
}
#[derive(Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Entry {
    Question(usize),
    Link(usize),
    Candidates(Vec<u16>),
    Caption(String),
}
#[derive(Serialize)]
pub struct Row {
    #[serde(flatten)]
    pub entry: Entry,
    pub target: Option<usize>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<usize>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub observations: Vec<Observation>,
    pub dimmed: bool,
}
#[derive(Serialize)]
pub struct Observation {
    pub image: usize,
    pub text: String,
    pub raw: Option<String>,
}

impl Observation {
    fn new(image: usize, text: &str, q: &Question) -> Self {
        // Interpret only an exact, unambiguous label or a plain decimal value.
        let raw = match q.kind {
            "OneOf" => {
                unique(q.options.iter().filter(|o| o.name == text)).map(|o| o.value.as_str())
            }
            "Checkbox" if text == "Enabled" => Some("1"),
            "Checkbox" if text == "Disabled" => Some("0"),
            "Numeric" => Some(text),
            _ => None,
        }
        .filter(|v| crate::plan::valid(q, v))
        .map(str::to_owned);
        Self {
            image,
            text: text.to_owned(),
            raw,
        }
    }
}
impl Row {
    fn new(entry: Entry, target: Option<usize>) -> Self {
        Self {
            entry,
            target,
            images: Vec::new(),
            observations: Vec::new(),
            dimmed: false,
        }
    }
}

fn unique<T>(mut items: impl Iterator<Item = T>) -> Option<T> {
    let first = items.next()?;
    items.next().is_none().then_some(first)
}
fn variant(module: &Module) -> Option<&str> {
    module
        .stores
        .iter()
        .map(|s| s.name.as_str())
        .find(|name| name.starts_with("AmdSetup") || name.starts_with("AodSetup"))
}

impl Board {
    // Measure reconstruction independently of captions and the screenshot order.
    #[cfg(test)]
    pub fn ifr_reach(&self) -> (usize, usize) {
        let mut pending: Vec<_> = self.tabs.iter().filter_map(|t| t.1).collect();
        let mut seen = std::collections::HashSet::new();
        let mut questions = 0;
        while let Some(i) = pending.pop() {
            if seen.insert(i) {
                for row in &self.pages[i].rows {
                    match row.entry {
                        Entry::Link(_) => pending.extend(row.target),
                        Entry::Question(_) => questions += 1,
                        _ => {}
                    }
                }
            }
        }
        (seen.len(), questions)
    }

    pub fn build(fw: &Firmware) -> Self {
        let modules = &fw.modules;
        let mut pages = Vec::new();
        for (module, m) in modules.iter().enumerate() {
            for form in 0..m.forms.len() {
                pages.push(Page {
                    module,
                    form,
                    rows: vec![],
                    images: vec![],
                    order: vec![],
                    route: vec![],
                    local_route: vec![],
                    parts: vec![],
                    title: String::new(),
                    variant_suffix: String::new(),
                    category: false,
                });
            }
        }
        let mut board = Self {
            tabs: vec![],
            pages,
            files: vec![],
            ordered: vec![],
        };
        for i in 0..board.pages.len() {
            let page = &board.pages[i];
            let mi = page.module;
            let m = &modules[mi];
            let form = &m.forms[page.form];
            let mut rows = vec![];
            if board.find(modules, mi, form.id) == Some(i) {
                for (qi, q) in m
                    .questions
                    .iter()
                    .enumerate()
                    .filter(|(_, q)| q.form == form.id)
                {
                    rows.push((q.source, Row::new(Entry::Question(qi), None)));
                }
            }
            for (li, link) in form.links.iter().enumerate() {
                let target =
                    link.target.and_then(|id| {
                        let dest =
                            match &link.guid {
                                Some(guid) => unique(modules.iter().enumerate().filter_map(
                                    |(idx, other)| (other.guid == *guid).then_some(idx),
                                ))?,
                                None => mi,
                            };
                        board.find(modules, dest, id).filter(|&p| p != i)
                    });
                rows.push((link.source, Row::new(Entry::Link(li), target)));
            }
            rows.sort_by_key(|r| r.0);
            board.pages[i].rows = rows.into_iter().map(|r| r.1).collect();
        }
        board.tabs = REFERENCE
            .tabs
            .iter()
            .map(|name| (name.clone(), board.tab(modules, name)))
            .collect();
        if fw.archive == REFERENCE.archive {
            for screen in &REFERENCE.screens {
                board.files.push(screen.file.clone());
                board.overlay(modules, screen);
            }
        }
        board.map_paths(modules);
        board
    }

    fn map_paths(&mut self, modules: &[Module]) {
        let mut ordered = Vec::new();
        for (_, id) in &self.tabs {
            let Some(id) = *id else { continue };
            if self.pages[id].route.is_empty() {
                self.pages[id].route.push(Step { id, via: None });
                ordered.push(id);
            }
            let root = &self.pages[id];
            let name = &modules[root.module].forms[root.form].name;
            let categories: Vec<_> = root
                .rows
                .iter()
                .filter_map(|row| {
                    let target = row.target?;
                    let dest = &self.pages[target];
                    let form = &modules[dest.module].forms[dest.form];
                    (dest.module == root.module
                        && form.name == *name
                        && dest.rows.iter().any(|row| {
                            matches!(row.entry, Entry::Link(i)
                        if row.target == Some(id) && form.links[i].name == *name)
                        }))
                    .then_some(target)
                })
                .collect();
            for category in categories {
                self.pages[category].category = true;
            }
        }
        self.follow_paths(&mut ordered, true, None);
        self.follow_paths(&mut ordered, false, None);

        let incoming: std::collections::BTreeSet<_> = self
            .pages
            .iter()
            .flat_map(|page| {
                page.rows.iter().filter_map(|row| {
                    matches!(row.entry, Entry::Link(_) | Entry::Question(_))
                        .then_some(row.target)
                        .flatten()
                })
            })
            .collect();
        for (mi, m) in modules.iter().enumerate() {
            if !variant(m).is_some_and(|s| s.starts_with("AodSetup")) {
                continue;
            }
            let members = || {
                self.pages
                    .iter()
                    .enumerate()
                    .filter(|(_, p)| p.module == mi)
            };
            if members().any(|(_, p)| !p.route.is_empty()) {
                continue;
            }
            if let Some((id, p)) = unique(members().filter(|(id, _)| !incoming.contains(id)))
                && m.forms[p.form].name == "AMD Overclocking Option"
            {
                self.pages[id].local_route.push(Step { id, via: None });
                let mut local = vec![id];
                self.follow_paths(&mut local, false, Some(mi));
                ordered.extend(local);
            }
        }
        self.ordered = ordered;
        for page in &mut self.pages {
            let module = &modules[page.module];
            let name = &module.forms[page.form].name;
            page.title = if page.images.contains(&85) && name == "AMD Overclocking Option" {
                "AMD Overclocking".into()
            } else if page.category {
                format!("{name} · Setup category")
            } else if name.is_empty() {
                "Without form title".into()
            } else {
                name.clone()
            };
            if !page.category
                && page.images.is_empty()
                && let Some(s) = variant(module)
            {
                page.variant_suffix = format!(" · {}", s[8..].to_uppercase());
            }
        }
        for id in 0..self.pages.len() {
            let page = &self.pages[id];
            let mut parts = Vec::new();
            if page.route.is_empty() {
                parts.push("No menu path".into());
            }
            let route = if page.route.is_empty() {
                &page.local_route
            } else {
                &page.route
            };
            if route.is_empty() {
                let m = &modules[page.module];
                parts.push(match variant(m) {
                    Some(s) if s.starts_with("AodSetup") => {
                        format!("AMD OC · {}", s[8..].to_uppercase())
                    }
                    Some(s) => format!("AMD CBS · {}", &s[8..]),
                    None if m.name.is_empty() => "FormSet".into(),
                    None => m.name.clone(),
                });
                parts.push(page.title.clone());
            }
            let mut parent = None;
            for step in route {
                let step = &self.pages[step.id];
                let suffix = if parent == Some(step.module) {
                    ""
                } else {
                    &step.variant_suffix
                };
                parts.push(format!("{}{suffix}", step.title));
                parent = Some(step.module);
            }
            self.pages[id].parts = parts;
        }
    }

    // Visit observed links first, then the remaining IFR links in their original order.
    fn follow_paths(&mut self, queue: &mut Vec<usize>, observed: bool, local: Option<usize>) {
        let mut next = 0;
        while let Some(&id) = queue.get(next) {
            next += 1;
            let page = &self.pages[id];
            let targets: Vec<_> = if observed && !page.images.is_empty() {
                page.order
                    .iter()
                    .filter_map(|&i| Some((i, page.rows[i].target?)))
                    .collect()
            } else {
                page.rows
                    .iter()
                    .enumerate()
                    .filter_map(|(i, row)| {
                        matches!(row.entry, Entry::Link(_) | Entry::Question(_))
                            .then_some((i, row.target?))
                    })
                    .collect()
            };
            for (via, target) in targets {
                let path = if let Some(module) = local {
                    if self.pages[target].module != module
                        || !self.pages[target].local_route.is_empty()
                    {
                        continue;
                    }
                    &self.pages[id].local_route
                } else {
                    if !self.pages[target].route.is_empty() {
                        continue;
                    }
                    &self.pages[id].route
                };
                let mut path = path.clone();
                path.push(Step {
                    id: target,
                    via: Some(via),
                });
                if local.is_some() {
                    self.pages[target].local_route = path;
                } else {
                    self.pages[target].route = path;
                }
                queue.push(target);
            }
        }
    }

    fn find(&self, modules: &[Module], mi: usize, id: u16) -> Option<usize> {
        unique(self.pages.iter().enumerate().filter_map(|(i, p)| {
            (p.module == mi && modules[mi].forms[p.form].id == id).then_some(i)
        }))
    }

    // Board tabs sit one level below the generic Setup categories. Their IDs move.
    fn tab(&self, modules: &[Module], name: &str) -> Option<usize> {
        let mi = unique(
            modules
                .iter()
                .enumerate()
                .filter_map(|(i, m)| (m.name == "Setup").then_some(i)),
        )?;
        let forms = &modules[mi].forms;
        let setup = unique(forms.iter().filter(|form| form.name == "Setup"))?;
        let root = &self.pages[self.find(modules, mi, setup.id)?];
        let mut targets = vec![];
        for category in &root.rows {
            let (Entry::Link(index), Some(page)) = (&category.entry, category.target) else {
                continue;
            };
            if forms[root.form].links[*index].guid.is_some() {
                continue;
            }
            let category = &self.pages[page];
            for row in &category.rows {
                let Entry::Link(index) = row.entry else {
                    continue;
                };
                let link = &forms[category.form].links[index];
                if link.guid.is_none() && link.name == name {
                    let dest = row.target?;
                    if forms[self.pages[dest].form].name != name {
                        return None;
                    }
                    targets.push(dest);
                }
            }
        }
        unique(targets.into_iter())
    }

    fn overlay(&mut self, modules: &[Module], screen: &Screen) -> Option<()> {
        let id = u16::from_str_radix(&screen.form, 16).ok()?;
        // Recovery also has a store called Setup. Only AMD variant keys name a store.
        let module = |key: &str| {
            unique(modules.iter().enumerate().filter_map(|(i, m)| {
                let matches = if key.starts_with("AmdSetup") || key.starts_with("AodSetup") {
                    m.stores.iter().any(|s| s.name == key)
                } else {
                    m.name == key
                };
                matches.then_some(i)
            }))
        };
        let mi = module(&screen.module)?;
        let index = self.find(modules, mi, id)?;
        let m = &modules[mi];
        let form = &m.forms[self.pages[index].form];
        if form.name != screen.title {
            return None;
        }
        let image = self.files.len();
        self.pages[index].images.push(image);
        for token in &screen.rows {
            let page = &self.pages[index];
            let (entry, target) = if let Some(title) = token.strip_prefix('@') {
                // Screen 13 supplies the label, screen 85 the candidate entry form.
                let extra = if title == "AMD_Overclocking" && m.name == "Setup" && id == 0x2722 {
                    module("AodSetupRpl").and_then(|amd| self.find(modules, amd, 0x98))
                } else {
                    None
                };
                (Entry::Caption(title.replace('_', " ")), extra)
            } else {
                let ids: Vec<_> = token
                    .split('/')
                    .map(|s| u16::from_str_radix(s, 16))
                    .collect::<Result<_, _>>()
                    .ok()?;
                if ids.len() == 1 {
                    let row = unique(page.rows.iter().enumerate().filter_map(|(n, r)| {
                        let found = match r.entry {
                            Entry::Question(q) => m.questions[q].id,
                            Entry::Link(l) => form.links[l].id,
                            _ => return None,
                        };
                        (found == ids[0]).then_some(n)
                    }));
                    if let Some(n) = row {
                        // Keep the literal screen text and its source, even on overlapping captures.
                        if let Entry::Question(q) = page.rows[n].entry
                            && matches!(m.questions[q].kind, "OneOf" | "Checkbox" | "Numeric")
                            && let Some(value) = screen.values.get(token)
                        {
                            self.pages[index].rows[n]
                                .observations
                                .push(Observation::new(image, value, &m.questions[q]));
                        }
                        self.pages[index].observe(n, image, screen.dimmed.contains(token));
                        continue;
                    }
                }
                (Entry::Candidates(ids), None)
            };
            let page = &mut self.pages[index];
            let n = page
                .rows
                .iter()
                .position(|r| r.entry == entry)
                .unwrap_or_else(|| {
                    page.rows.push(Row::new(entry, target));
                    page.rows.len() - 1
                });
            // A visible value does not imply a known question, default or encoding.
            if let Some(value) = screen.values.get(token) {
                page.rows[n].observations.push(Observation {
                    image,
                    text: value.clone(),
                    raw: None,
                });
            }
            page.observe(n, image, screen.dimmed.contains(token));
        }
        Some(())
    }
}

impl Page {
    fn observe(&mut self, n: usize, image: usize, dimmed: bool) {
        let row = &mut self.rows[n];
        if row.images.is_empty() {
            self.order.push(n);
        }
        row.images.push(image);
        row.dimmed |= dimmed;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uncertain_image_value_keeps_only_the_label() {
        let mut fw = crate::library::load(std::path::Path::new("."))
            .firmware
            .into_iter()
            .find(|fw| fw.version == "4.70")
            .unwrap();
        let setup = fw.modules.iter_mut().find(|m| m.name == "Setup").unwrap();
        let mode = setup
            .questions
            .iter_mut()
            .find(|q| q.form == 0x2ae5 && q.id == 0xd8)
            .unwrap();
        assert_eq!(
            Observation::new(112, "Static", mode).raw.as_deref(),
            Some("1")
        );
        assert!(Observation::new(112, "Stat", mode).raw.is_none());
        mode.options
            .iter_mut()
            .find(|o| o.name != "Static")
            .unwrap()
            .name = "Static".into();
        let ambiguous = Observation::new(112, "Static", mode);
        assert_eq!(ambiguous.text, "Static");
        assert!(ambiguous.raw.is_none());
        let green = setup
            .questions
            .iter()
            .find(|q| q.form == 0x2ae5 && q.id == 0xda)
            .unwrap();
        assert!(Observation::new(112, "256", green).raw.is_none());
    }
}
