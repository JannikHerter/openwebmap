//! Compares two dumps, record by record: the share that is equal, by field and by kind, and the differences.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::{self, Write};
use std::rc::Rc;

use serde_json::Value;

use crate::dump;

const N: usize = 18;
/// The first nine count for "equal", the others have numbers of their own. "other" is what else a place is in, "tag"
/// its main tag, "names" all its names and "abroad" those of its street, town and so on in other languages.
const FIELDS: [&str; N] = [
    "name",
    "address_type",
    "street",
    "neighbourhood",
    "suburb",
    "city",
    "county",
    "state",
    "postcode",
    "country_code",
    "other",
    "tag",
    "names",
    "abroad",
    "extra",
    "bbox",
    "importance",
    "position",
];
const EQUAL: usize = 9;

/// What is written on a letter, next to the house number.
const LETTER: [&str; 3] = ["street", "city", "postcode"];

/// Positions are equal up to this distance.
const NEAR_METRES: f64 = 100.0;
const NEAR_IMPORTANCE: f64 = 0.05;

type Fields = [Rc<str>; N];

fn fields(row: &Value) -> Fields {
    let text = |v: &Value| v.as_str().unwrap_or("").to_string();
    // everything below a field, in the order of its keys
    let all = |v: &Value, wanted: fn(&str) -> bool| {
        let map = v.as_object().into_iter().flatten();
        let mut all: Vec<_> = map.filter(|(k, _)| wanted(k)).map(|(k, v)| format!("{k}={v}")).collect();
        all.sort_unstable();
        all.join(" ")
    };
    FIELDS.map(|f| {
        let value = match f {
            "name" => text(&row["name"]["name"]),
            "address_type" | "postcode" | "country_code" => text(&row[f]),
            "tag" => format!("{}={}", text(&row["osm_key"]), text(&row["osm_value"])),
            "names" => all(&row["name"], |_| true),
            "extra" => all(&row["extra"], |_| true),
            "abroad" => all(&row["address"], |k| k.contains(':') && !k.starts_with("other")),
            "bbox" | "importance" if !row[f].is_null() => row[f].to_string(),
            "position" if !row["centroid"].is_null() => row["centroid"].to_string(),
            "bbox" | "importance" | "position" => String::new(),
            "other" => {
                let other = &row["address"]["other"];
                let list = other.as_array().into_iter().flatten().filter_map(Value::as_str);
                let all: BTreeSet<_> = list.chain(other.as_str()).collect();
                all.into_iter().collect::<Vec<_>>().join(" | ")
            }
            _ => text(&row["address"][f]),
        };
        value.into()
    })
}

fn metres(a: &str, b: &str) -> Option<f64> {
    let point = |s: &str| serde_json::from_str::<[f64; 2]>(s).ok();
    let (a, b) = (point(a)?, point(b)?);
    Some(((a[0] - b[0]) * a[1].to_radians().cos()).hypot(a[1] - b[1]) * 111_195.0)
}

fn differ(theirs: &Fields, ours: &Fields) -> [bool; N] {
    std::array::from_fn(|f| {
        let (theirs, ours) = (&theirs[f], &ours[f]);
        theirs != ours
            && match FIELDS[f] {
                "position" => metres(theirs, ours).is_none_or(|m| m > NEAR_METRES),
                "importance" => match (theirs.parse::<f64>(), ours.parse::<f64>()) {
                    (Ok(a), Ok(b)) => (a - b).abs() > NEAR_IMPORTANCE,
                    _ => true,
                },
                _ => true,
            }
    })
}

#[derive(Default)]
struct Count {
    rows: u64,
    equal: u64,
    missing: u64,
    /// rows only we have
    more: u64,
    letter: u64,
    /// by field: the dump has a value and we don't, we have one and it doesn't, both have another
    differ: [[u64; 3]; N],
    fields: [u64; N],
}

#[derive(Default)]
pub struct Score {
    /// by object and house number
    ours: HashMap<(String, String), Vec<Fields>>,
    /// Each text once: a town's names in a hundred languages stand in all of its houses.
    texts: HashSet<Rc<str>>,
}

fn key(row: &Value) -> (String, String) {
    (dump::id(row), row["housenumber"].as_str().unwrap_or("").to_string())
}

impl Score {
    /// A line of our dump, all of them come first.
    pub fn add(&mut self, line: &Value) {
        // (postcodes aren't objects of OSM and aren't compared)
        for row in dump::records(line).filter(|r| !r["object_id"].is_null()) {
            let once = fields(row).map(|text| match self.texts.get(&text) {
                Some(there) => there.clone(),
                None => {
                    self.texts.insert(text.clone());
                    text
                }
            });
            self.ours.entry(key(row)).or_default().push(once);
        }
    }

    /// `each`: calls back with every line of the dump. Every difference goes to `out` as a line: field, kind, object,
    /// theirs, ours.
    pub fn run(
        mut self,
        each: impl FnOnce(&mut dyn FnMut(Value) -> io::Result<()>) -> io::Result<()>,
        mut out: impl Write,
    ) -> io::Result<()> {
        let kind_at = 1;
        let country_at = FIELDS.iter().position(|f| *f == "country_code").unwrap_or_default();
        let mut by_kind: BTreeMap<String, Count> = BTreeMap::new();
        let (mut all, mut postcodes) = (Count::default(), 0);
        let mut countries = BTreeSet::new();
        let mut away: Vec<f64> = vec![];
        let mut missing: Vec<((String, String), Fields)> = vec![];
        each(&mut |line| {
            for row in dump::records(&line) {
                if row["object_id"].is_null() {
                    postcodes += 1;
                    continue;
                }
                let (id, theirs) = (key(row), fields(row));
                countries.insert(theirs[country_at].clone());
                let mut best = None;
                if let Some(rows) = self.ours.get_mut(&id) {
                    // an object with two main tags has two rows: the one that is most alike
                    let far = |ours: &Fields| differ(&theirs, ours).iter().filter(|d| **d).count();
                    let n = (0..rows.len()).min_by_key(|n| far(&rows[*n]));
                    best = n.map(|n| rows.swap_remove(n));
                }
                let kind = &theirs[kind_at];
                for count in [&mut all, by_kind.entry(kind.to_string()).or_default()] {
                    count.rows += 1;
                    let Some(ours) = &best else {
                        count.missing += 1;
                        continue;
                    };
                    let differ = differ(&theirs, ours);
                    count.equal += u64::from(!differ[..EQUAL].contains(&true));
                    count.letter += u64::from((0..N).all(|f| !differ[f] || !LETTER.contains(&FIELDS[f])));
                    for f in 0..N {
                        count.fields[f] += u64::from(!differ[f]);
                        if differ[f] {
                            let how = if ours[f].is_empty() {
                                0
                            } else if theirs[f].is_empty() {
                                1
                            } else {
                                2
                            };
                            count.differ[f][how] += 1;
                        }
                    }
                }
                match &best {
                    None => missing.push((id, theirs)),
                    Some(ours) => {
                        let object = &id.0;
                        away.extend(metres(&theirs[N - 1], &ours[N - 1]));
                        for (f, _) in differ(&theirs, ours).iter().enumerate().filter(|(_, d)| **d) {
                            writeln!(out, "{}\t{kind}\t{object}\t{}\t{}", FIELDS[f], theirs[f], ours[f])?;
                        }
                    }
                }
            }
            Ok(())
        })?;
        // the object can be there with another number
        let mut left: HashMap<&str, Vec<&str>> = HashMap::new();
        for ((object, number), _) in self.ours.iter().filter(|(_, rows)| !rows.is_empty()) {
            left.entry(object).or_default().push(number);
        }
        // the dump has a number and we don't, we have one and it doesn't, both have another
        let mut numbers = [0; 3];
        for ((object, number), theirs) in &missing {
            let what = match left.get_mut(&**object) {
                None => "missing",
                Some(ours) => {
                    ours.sort_unstable();
                    let how = if ours[0].is_empty() { 0 } else { 1 + usize::from(!number.is_empty()) };
                    numbers[how] += 1;
                    "number"
                }
            };
            let ours = left.get(&**object).map(|n| n.join(";")).unwrap_or_default();
            writeln!(out, "{what}\t{}\t{object}\t{number}\t{ours}\t{}", theirs[kind_at], theirs[11])?;
        }
        let mut elsewhere = 0;
        let ours: BTreeMap<_, _> = self.ours.iter().collect();
        for ((object, number), rows) in ours {
            for r in rows {
                if !countries.contains(&r[country_at]) {
                    elsewhere += 1;
                    continue;
                }
                all.more += 1;
                by_kind.entry(r[kind_at].to_string()).or_default().more += 1;
                writeln!(out, "more\t{}\t{object}\t{}\t{number}", r[kind_at], r[11])?;
            }
        }
        println!(
            "{:<10} {:>8} {:>8} {:>8} {:>8} {:>8}",
            "kind", "rows", "equal %", "letter %", "missing", "only we"
        );
        for (kind, c) in by_kind.iter().chain([(&"all".to_string(), &all)]) {
            let share = |n: u64| format!("{:.2}", 100.0 * n as f64 / c.rows.max(1) as f64);
            println!(
                "{kind:<10} {:>8} {:>8} {:>8} {:>8} {:>8}",
                c.rows,
                share(c.equal),
                share(c.letter),
                c.missing,
                c.more
            );
        }
        println!("equal: {} are equal", FIELDS[..EQUAL].join(", "));
        println!("letter: {} are equal", LETTER.join(", "));
        println!();
        let kinds: Vec<_> = by_kind.keys().map(|k| format!("{k:>8.8}")).collect();
        println!(
            "{:<14} {:>8} {} {:>10} {:>10} {:>10}",
            "equal %",
            "all",
            kinds.join(" "),
            "only dump",
            "only we",
            "both"
        );
        for (f, field) in FIELDS.iter().enumerate() {
            let share = |c: &Count| format!("{:>8.2}", 100.0 * c.fields[f] as f64 / c.rows.max(1) as f64);
            let kinds: Vec<_> = by_kind.values().map(share).collect();
            let [dump, we, both] = all.differ[f];
            println!("{field:<14} {} {} {dump:>10} {we:>10} {both:>10}", share(&all), kinds.join(" "));
        }
        away.sort_by(f64::total_cmp);
        let part = |share: f64| away.get((away.len() as f64 * share) as usize).copied().unwrap_or_default();
        println!(
            "position: equal within {NEAR_METRES} m; half are within {:.1} m, 90 % within {:.1} m, 99 % within {:.1} m",
            part(0.5),
            part(0.9),
            part(0.99)
        );
        println!("importance: equal within {NEAR_IMPORTANCE}");
        println!(
            "of the missing rows {} are there with another number: {} only the dump has one, {} only we, {} both",
            numbers.iter().sum::<u64>(),
            numbers[0],
            numbers[1],
            numbers[2]
        );
        println!(
            "besides, {elsewhere} rows only we have lie in no country or one that the dump doesn't have"
        );
        println!("the dump's postcode rows, not compared: {postcodes}");
        out.flush()
    }
}
