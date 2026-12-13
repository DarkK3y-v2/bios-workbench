//! Static HII discovery in PE images. Package and opcode offsets are relative to the decompressed section.
use crate::Result;
use memchr::memmem;
use serde::Serialize;

#[derive(Serialize, Default)]
pub struct Module {
    pub name: String,
    pub guid: String,
    pub section: usize,
    pub package: usize,
    pub strings: usize,
    pub stores: Vec<Store>,
    pub forms: Vec<Form>,
    pub questions: Vec<Question>,
}

#[derive(Serialize)]
pub struct Store {
    pub id: u16,
    pub name: String,
    pub size: u16,
    pub guid: String,
}
#[derive(Serialize)]
pub struct Form {
    pub id: u16,
    pub name: String,
    pub links: Vec<Link>,
}
#[derive(Serialize)]
pub struct Link {
    pub id: u16,
    pub name: String,
    pub help: String,
    pub target: Option<u16>,
    pub guid: Option<String>,
    pub conditions: Vec<String>,
    pub source: usize,
}
#[derive(Serialize)]
pub struct Choice {
    pub name: String,
    pub value: String,
    pub flags: u8,
    pub conditions: Vec<String>,
}

#[derive(Serialize)]
pub struct Question {
    pub id: u16,
    pub form: u16,
    pub name: String,
    pub help: String,
    pub kind: &'static str,
    pub store: u16,
    pub offset: u16,
    pub flags: u8,
    pub width: usize,
    pub signed: bool,
    pub source: usize,
    pub range: Vec<String>,
    pub options: Vec<Choice>,
    pub defaults: Vec<(u16, String)>,
    pub conditions: Vec<String>,
    pub raw: String,
}

pub fn length(data: &[u8]) -> usize {
    usize::from(data[0]) | usize::from(data[1]) << 8 | usize::from(data[2]) << 16
}
fn word(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([data[at], data[at + 1]])
}
fn dword(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes(data[at..at + 4].try_into().unwrap()) as usize
}
fn hex(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02X}")).collect()
}
fn guid(data: &[u8]) -> String {
    format!(
        "{:08X}-{:04X}-{:04X}-{}-{}",
        dword(data, 0),
        word(data, 4),
        word(data, 6),
        hex(&data[8..10]),
        hex(&data[10..16])
    )
}
fn number(data: &[u8]) -> String {
    let mut bytes = [0; 8];
    bytes[..data.len()].copy_from_slice(data);
    u64::from_le_bytes(bytes).to_string()
}

fn dictionary(data: &[u8]) -> Result<Vec<String>> {
    if data.len() < 12 {
        return Err("HII string header missing".into());
    }
    let mut words = vec![String::new()];
    let mut i = dword(data, 8);
    while i < data.len() {
        if words.len() > 65536 {
            return Err("Too many HII strings".into());
        }
        let kind = data[i];
        i += 1;
        match kind {
            0 => return Ok(words),
            0x14 => {
                let mut units = Vec::new();
                loop {
                    if i + 2 > data.len() {
                        return Err("UCS-2 string truncated".into());
                    }
                    let unit = word(data, i);
                    i += 2;
                    if unit == 0 {
                        break;
                    }
                    if units.len() >= 8192 {
                        return Err("HII string too long".into());
                    }
                    units.push(unit);
                }
                // AMI embeds presentation directives (e.g. ESC{a1#) in labels.
                let text = String::from_utf16_lossy(&units);
                let mut cleaned = String::new();
                for part in text.split('\x1b') {
                    let part = if part.starts_with('{') {
                        part.split_once('#').map_or(part, |p| p.1)
                    } else {
                        part
                    };
                    cleaned.push_str(part);
                }
                words.push(cleaned.trim().to_owned());
            }
            0x20 if i + 2 <= data.len() => {
                words.push(
                    words
                        .get(word(data, i) as usize)
                        .ok_or("Invalid string reference")?
                        .clone(),
                );
                i += 2;
            }
            0x21 | 0x22 if i + 2 <= data.len() => {
                let skip = if kind == 0x21 {
                    let n = word(data, i);
                    i += 2;
                    n as usize
                } else {
                    i += 1;
                    data[i - 1] as usize
                };
                if words.len() + skip > 65536 {
                    return Err("String limit".into());
                }
                words.resize(words.len() + skip, String::new());
            }
            _ => return Err(format!("Unknown HII string block 0x{kind:02X}").into()),
        }
    }
    Err("HII string end missing".into())
}

pub fn extract(data: &[u8], section: usize) -> Result<Vec<Module>> {
    let mut result = Vec::new();
    let mut images = Vec::new();
    for start in memmem::find_iter(data, b"MZ") {
        if start + 64 > data.len() {
            continue;
        }
        let pe = start + dword(data, start + 60);
        if pe + 24 > data.len() || &data[pe..pe + 4] != b"PE\0\0" {
            continue;
        }
        let table = pe + 24 + word(data, pe + 20) as usize;
        let count = word(data, pe + 6) as usize;
        if count > 96 || table + count * 40 > data.len() {
            continue;
        }
        let size = data[table..table + count * 40]
            .as_chunks::<40>()
            .0
            .iter()
            .map(|s| dword(s, 16) + dword(s, 20))
            .max()
            .unwrap_or(0);
        if size > 0 && start + size <= data.len() {
            if images.len() >= 4096 {
                return Err("Too many PE images".into());
            }
            images.push((start, start + size));
        }
    }
    for (begin, end) in images {
        let image = &data[begin..end];
        let mut texts = Vec::new();
        for pos in memmem::find_iter(image, b"en-US\0") {
            if pos < 46 {
                continue;
            }
            let start = pos - 46;
            let size = length(&image[start..]);
            if image[start + 3] == 4
                && dword(image, start + 4) == 52
                && dword(image, start + 8) == 52
                && size >= 53
                && start + size <= image.len()
            {
                texts.push((start, start + size));
            }
        }
        for pos in memmem::find_iter(image, &[2, 0x0e]) {
            if pos < 3
                || pos + 2 >= image.len()
                || !matches!(image[pos + 2], 0x97 | 0xa7 | 0xb7 | 0xc7)
            {
                continue;
            }
            let start = pos - 3;
            let stop = start + length(&image[start..]);
            if stop < start + 27 || stop > image.len() || image[stop - 2..stop] != [0x29, 2] {
                continue;
            }
            // Integrated package list or separately compiled VFR and UNI arrays.
            let mut candidates: Vec<_> = texts
                .iter()
                .filter_map(|&(a, b)| {
                    let gap = if a >= stop {
                        a - stop
                    } else {
                        start.checked_sub(b)?
                    };
                    (gap <= 4096).then_some((gap, a, b))
                })
                .collect();
            candidates.sort_unstable();
            let &(gap, a, b) = candidates
                .first()
                .ok_or("Form without en-US package in PE module")?;
            if candidates.get(1).is_some_and(|other| other.0 == gap) {
                return Err("Ambiguous HII language packages".into());
            }
            if result.len() >= 128 || b - a > 2_000_000 || stop - start > 2_000_000 {
                return Err("HII package limit exceeded".into());
            }
            let words = dictionary(&image[a..b])?;
            let mut module = Module {
                section,
                package: begin + start,
                strings: begin + a,
                ..Default::default()
            };
            module.parse(&image[start..stop], &words)?;
            result.push(module);
        }
    }
    Ok(result)
}

struct Op<'a> {
    at: usize,
    data: &'a [u8],
}
impl Op<'_> {
    fn code(&self) -> u8 {
        self.data[0]
    }
    fn scoped(&self) -> bool {
        self.data[1] & 128 != 0
    }
}
fn instructions(package: &[u8]) -> Result<Vec<Op<'_>>> {
    let mut i = 4;
    let mut ops = Vec::new();
    while i < package.len() {
        let size = (*package.get(i + 1).ok_or("IFR header missing")? & 127) as usize;
        if size < 2 || i + size > package.len() {
            return Err("Invalid IFR length".into());
        }
        if ops.len() >= 65536 {
            return Err("IFR operation limit exceeded".into());
        }
        ops.push(Op {
            at: i,
            data: &package[i..i + size],
        });
        i += size;
    }
    Ok(ops)
}

// Expressions use a stack. Keep the firmware's postfix order and preserve unknown operands.
fn condition(kind: u8, expr: &[Op<'_>]) -> String {
    let label = match kind {
        0x0a => "SuppressIf",
        0x19 => "GrayOutIf",
        _ => "DisableIf",
    };
    let mut tokens = Vec::new();
    let mut depth = 0;
    for op in expr {
        let d = op.data;
        let token = match op.code() {
            0x12 if d.len() == 6 => format!("Q{:04X}={}", word(d, 2), word(d, 4)),
            0x13 if d.len() == 6 => format!("Q{:04X}=Q{:04X}", word(d, 2), word(d, 4)),
            0x14 if d.len() >= 6 && d.len() == 6 + word(d, 4) as usize * 2 => {
                let list = d[6..]
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|p| word(p, 0).to_string())
                    .collect::<Vec<_>>();
                format!("Q{:04X}∈{{{}}}", word(d, 2), list.join(","))
            }
            0x15 => "AND".into(),
            0x16 => "OR".into(),
            0x17 => "NOT".into(),
            0x2f => "==".into(),
            0x30 => "!=".into(),
            0x31 if d.len() == 2 => ">".into(),
            0x32 if d.len() == 2 => ">=".into(),
            0x33 if d.len() == 2 => "<".into(),
            0x34 if d.len() == 2 => "<=".into(),
            0x46 => "TRUE".into(),
            0x47 => "FALSE".into(),
            0x40 if d.len() == 4 => format!("Q{:04X}", word(d, 2)),
            0x42..=0x45 if d.len() == 2 + (1usize << (op.code() - 0x42)) => number(&d[2..]),
            0x29 => {
                depth -= 1;
                String::new()
            }
            _ => format!("IFR[{}]", hex(d)),
        };
        if !token.is_empty() {
            tokens.push(token);
        }
        if op.scoped() {
            depth += 1;
        }
        if depth == 0 {
            break;
        }
    }
    format!("{label}  {}", tokens.join(" "))
}

fn kind(code: u8) -> Option<&'static str> {
    Some(match code {
        5 => "OneOf",
        6 => "Checkbox",
        7 => "Numeric",
        8 => "Password",
        0x1a => "Date",
        0x1b => "Time",
        0x1c => "String",
        0x23 => "OrderedList",
        _ => return None,
    })
}
fn typed(data: &[u8]) -> String {
    match data {
        [5, h, m, s] => return format!("{h:02}:{m:02}:{s:02}"),
        [6, lo, hi, m, d] => return format!("{:04}-{m:02}-{d:02}", u16::from_le_bytes([*lo, *hi])),
        _ => {}
    }
    let width = match data[0] {
        0..=3 => 1 << data[0],
        4 => 1,
        _ => 0,
    };
    if width > 0 && data.len() == 1 + width {
        number(&data[1..])
    } else {
        format!("IFR[{}]", hex(data))
    }
}
#[derive(Default)]
struct Scope {
    form: Option<u16>,
    question: Option<usize>,
    condition: Option<String>,
}
fn conditions(stack: &[Scope]) -> Vec<String> {
    stack.iter().filter_map(|s| s.condition.clone()).collect()
}
impl Module {
    fn parse(&mut self, package: &[u8], words: &[String]) -> Result<()> {
        let text = |id: u16| {
            words
                .get(id as usize)
                .cloned()
                .unwrap_or_else(|| format!("[String 0x{id:04X}]"))
        };
        let ops = instructions(package)?;
        if ops.iter().filter(|op| op.code() == 0x0e).nth(1).is_some() {
            return Err("Multiple FormSets in the same HII package".into());
        }
        let mut stack: Vec<Scope> = Vec::new();
        for (i, op) in ops.iter().enumerate() {
            let d = op.data;
            let mut scope = Scope::default();
            let parent = stack.iter().rev().find_map(|s| s.question);
            match op.code() {
                0x0e if d.len() >= 23 => {
                    self.guid = guid(&d[2..18]);
                    self.name = text(word(d, 18));
                }
                1 if d.len() == 6 => {
                    let id = word(d, 2);
                    scope.form = Some(id);
                    self.forms.push(Form {
                        id,
                        name: text(word(d, 4)),
                        links: Vec::new(),
                    });
                }
                0x0f | 0x0c if d.len() >= 13 => {
                    if let Some(form) = self.forms.last_mut()
                        && stack.iter().rev().find_map(|s| s.form) == Some(form.id)
                    {
                        // REF, REF2 and REF3. Never follow device paths or execute actions.
                        let target =
                            (d[0] == 0x0f && matches!(d.len(), 15 | 17 | 33)).then(|| word(d, 13));
                        form.links.push(Link {
                            id: word(d, 6),
                            name: text(word(d, 2)),
                            help: text(word(d, 4)),
                            target,
                            guid: (d.len() == 33 && d[17..33] != [0; 16]).then(|| guid(&d[17..33])),
                            conditions: conditions(&stack),
                            source: self.package + op.at,
                        });
                    }
                }
                0x24 if d.len() > 22 => {
                    let name = std::str::from_utf8(&d[22..])?
                        .trim_end_matches('\0')
                        .to_owned();
                    self.stores.push(Store {
                        id: word(d, 18),
                        size: word(d, 20),
                        guid: guid(&d[2..18]),
                        name,
                    });
                }
                0x26 if d.len() > 26 => {
                    self.stores.push(Store {
                        id: word(d, 2),
                        guid: guid(&d[4..20]),
                        size: word(d, 24),
                        name: std::str::from_utf8(&d[26..])?
                            .trim_end_matches('\0')
                            .to_owned(),
                    });
                }
                0x0a | 0x19 | 0x1e => scope.condition = Some(condition(d[0], &ops[i + 1..])),
                code if kind(code).is_some() && d.len() >= 14 => {
                    let form = stack
                        .iter()
                        .rev()
                        .find_map(|s| s.form)
                        .ok_or("Question outside a form")?;
                    let width = match code {
                        5 | 7 => 1 << (d[13] & 3),
                        6 => 1,
                        _ => 0,
                    };
                    let mut range = Vec::new();
                    let signed = code == 7 && d[13] & 0x30 == 0;
                    if matches!(code, 5 | 7) && d.len() == 14 + width * 3 {
                        range = d[14..].chunks_exact(width).map(number).collect();
                        if signed {
                            // Signed decimal min/max, unsigned increment (EFI_IFR_NUMERIC).
                            for bound in &mut range[..2] {
                                let n = bound.parse::<i128>()?;
                                let modulus = 1i128 << (8 * width);
                                if n >= modulus / 2 {
                                    *bound = (n - modulus).to_string();
                                }
                            }
                        }
                    }
                    let mut defaults = Vec::new();
                    if code == 6 {
                        for class in 0..=1 {
                            if d[13] & (1 << class) != 0 {
                                defaults.push((class, "1".into()));
                            }
                        }
                    }
                    scope.question = Some(self.questions.len());
                    self.questions.push(Question {
                        id: word(d, 6),
                        form,
                        name: text(word(d, 2)),
                        help: text(word(d, 4)),
                        kind: kind(code).unwrap(),
                        store: word(d, 8),
                        offset: word(d, 10),
                        flags: d[12],
                        width,
                        signed,
                        source: self.package + op.at,
                        range,
                        options: Vec::new(),
                        defaults,
                        conditions: conditions(&stack),
                        raw: hex(d),
                    });
                }
                9 if d.len() >= 7 && parent.is_some() => {
                    let q = &mut self.questions[parent.unwrap()];
                    let value = typed(&d[5..]);
                    let local = stack
                        .iter()
                        .skip_while(|s| s.question != parent)
                        .skip(1)
                        .filter_map(|s| s.condition.clone())
                        .collect::<Vec<_>>();
                    for class in 0..=1 {
                        if d[4] & (0x10 << class) != 0 && local.is_empty() {
                            q.defaults.push((class, value.clone()));
                        }
                    }
                    q.options.push(Choice {
                        name: text(word(d, 2)),
                        value,
                        flags: d[4],
                        conditions: local,
                    });
                }
                0x5b if d.len() >= 5 && parent.is_some() => {
                    let q = &mut self.questions[parent.unwrap()];
                    let value = if op.scoped() {
                        "dynamic".into()
                    } else {
                        typed(&d[4..])
                    };
                    q.defaults.push((word(d, 2), value));
                }
                0x29 => {
                    stack.pop().ok_or("IFR end without scope")?;
                }
                _ => {}
            }
            if op.scoped() {
                stack.push(scope);
            }
            if stack.len() > 128 {
                return Err("IFR depth exceeded".into());
            }
        }
        if !stack.is_empty() {
            return Err("Incomplete IFR form".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_packages_fail_closed() {
        for data in [
            &[0, 0, 0, 2, 1][..],
            &[0, 0, 0, 2, 1, 0],
            &[0, 0, 0, 2, 1, 8, 1],
        ] {
            assert!(instructions(data).is_err());
        }
        assert!(
            Module::default()
                .parse(&[0, 0, 0, 2, 0x29, 2], &[])
                .is_err()
        );
        assert!(
            Module::default()
                .parse(&[0, 0, 0, 2, 0x01, 0x86, 1, 0, 1, 0], &[])
                .is_err()
        );
        assert!(dictionary(&[0; 4]).is_err());
    }
    #[test]
    fn reject_mixed_formsets() {
        let mut package = vec![0, 0, 0, 2];
        let mut formset = vec![0x0e, 0x97];
        formset.resize(23, 0);
        formset.extend([0x29, 2]);
        package.extend(&formset);
        Module::default().parse(&package, &[]).unwrap();
        formset[2] = 1;
        package.extend(formset);
        assert!(
            Module::default()
                .parse(&package, &[])
                .unwrap_err()
                .to_string()
                .contains("Multiple FormSets")
        );
    }
    #[test]
    fn expression_ends_before_next_question() {
        let package = [
            0, 0, 0, 2, 0x12, 0x86, 0xd8, 0, 5, 0, 0x12, 6, 0xd8, 0, 7, 0, 0x16, 2, 0x29, 2, 0x46,
            2,
        ];
        let ops = instructions(&package).unwrap();
        assert_eq!(condition(0x0a, &ops), "SuppressIf  Q00D8=5 Q00D8=7 OR");
        for (opcode, sign) in [(0x31, ">"), (0x32, ">="), (0x33, "<"), (0x34, "<=")] {
            let package = [
                0, 0, 0, 2, 0x40, 0x84, 0xd8, 0, 0x43, 4, 0, 1, opcode, 2, 0x29, 2,
            ];
            let ops = instructions(&package).unwrap();
            assert_eq!(
                condition(0x19, &ops),
                format!("GrayOutIf  Q00D8 256 {sign}")
            );
        }
    }
}
