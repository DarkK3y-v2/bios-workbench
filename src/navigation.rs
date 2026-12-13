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
}
#[derive(Serialize)]
pub struct Page {
    pub module: usize,
    pub form: usize,
    pub rows: Vec<Row>,
    pub images: Vec<usize>,
    pub order: Vec<usize>,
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
                });
            }
        }
        let mut board = Self {
            tabs: vec![],
            pages,
            files: vec![],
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
        board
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
