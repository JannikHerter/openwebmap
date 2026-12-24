//! Compares our records with a dump, row by row: the share that is equal, by field and by kind, and the differences.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{self, BufRead, Write};

use serde_json::Value;

const FIELDS: [&str; 9] =
    ["name", "address_type", "street", "neighbourhood", "suburb", "city", "county", "state", "postcode"];

/// What is written on a letter, next to the house number.
const LETTER: [&str; 3] = ["street", "city", "postcode"];

#[derive(Default)]
struct Count {
    rows: u64,
    equal: u64,
    missing: u64,
    letter: u64,
    /// by field: the dump has a value and we don't, we have one and it doesn't, both have another
    differ: [[u64; 3]; FIELDS.len()],
    fields: [u64; FIELDS.len()],
}

fn text<'a>(row: &'a Value, field: &str) -> &'a str {
    let v = match field {
        "name" => row["name"].get("name").unwrap_or(&row["name"]),
        "address_type" | "postcode" | "country_code" => &row[field],
        _ => &row["address"][field],
    };
    v.as_str().unwrap_or("")
}

pub struct Score {
    /// by object and house number
    ours: HashMap<(String, String), Vec<Value>>,
}

impl Score {
    pub fn new(records: impl Iterator<Item = Value>) -> Score {
        let mut ours: HashMap<_, Vec<_>> = HashMap::new();
        for r in records {
            let id = r["id"].as_str().unwrap_or("");
            let object = id.split_once('/').map_or(id, |(o, _)| o).to_string();
            ours.entry((object, r["housenumber"].as_str().unwrap_or("").to_string())).or_default().push(r);
        }
        Score { ours }
    }

    /// `dump`: the unpacked dump. Every difference goes to `out` as a line: field, kind, object, theirs, ours.
    pub fn run(mut self, dump: impl BufRead, mut out: impl Write) -> io::Result<()> {
        let mut by_kind: BTreeMap<String, Count> = BTreeMap::new();
        let (mut all, mut postcodes) = (Count::default(), 0);
        let mut countries = BTreeSet::new();
        for line in dump.lines() {
            let line: Value = serde_json::from_str(&line?)?;
            if line["type"] != "Place" {
                continue;
            }
            for theirs in line["content"].as_array().into_iter().flatten() {
                let Some(id) = theirs["object_id"].as_i64() else {
                    postcodes += 1;
                    continue;
                };
                countries.insert(text(theirs, "country_code").to_string());
                let object = format!("{}{id}", theirs["object_type"].as_str().unwrap_or(""));
                let number = theirs["housenumber"].as_str().unwrap_or("").to_string();
                let kind = text(theirs, "address_type").to_string();
                let differs = |ours: &Value| FIELDS.map(|f| text(theirs, f) != text(ours, f));
                let mut best = None;
                if let Some(rows) = self.ours.get_mut(&(object.clone(), number.clone())) {
                    // an object with two main tags has two rows: the one that is most alike
                    let n = (0..rows.len()).min_by_key(|n| differs(&rows[*n]).iter().filter(|d| **d).count());
                    best = n.map(|n| rows.swap_remove(n));
                }
                for count in [&mut all, by_kind.entry(kind.clone()).or_default()] {
                    count.rows += 1;
                    let Some(ours) = &best else {
                        count.missing += 1;
                        continue;
                    };
                    let differs = differs(ours);
                    count.equal += u64::from(!differs.contains(&true));
                    count.letter +=
                        u64::from((0..FIELDS.len()).all(|f| !differs[f] || !LETTER.contains(&FIELDS[f])));
                    for (f, field) in FIELDS.iter().enumerate() {
                        count.fields[f] += u64::from(!differs[f]);
                        if differs[f] {
                            let how = if text(ours, field).is_empty() {
                                0
                            } else if text(theirs, field).is_empty() {
                                1
                            } else {
                                2
                            };
                            count.differ[f][how] += 1;
                        }
                    }
                }
                match &best {
                    None => writeln!(
                        out,
                        "missing\t{kind}\t{object}\t{}={}\t{number}",
                        theirs["osm_key"], theirs["osm_value"]
                    )?,
                    Some(ours) => {
                        for f in FIELDS.iter().filter(|f| text(theirs, f) != text(ours, f)) {
                            writeln!(out, "{f}\t{kind}\t{object}\t{}\t{}", text(theirs, f), text(ours, f))?;
                        }
                    }
                }
            }
        }
        let mut more = 0;
        let ours: BTreeMap<_, _> = self.ours.iter().collect();
        for ((object, number), rows) in ours {
            for r in rows.iter().filter(|r| countries.contains(text(r, "country_code"))) {
                more += 1;
                writeln!(out, "more\t{}\t{object}\t{}\t{number}", text(r, "address_type"), r["id"])?;
            }
        }
        println!(
            "{:<10} {:>8} {:>8} {:>8} {:>8}  {}",
            "kind",
            "rows",
            "equal %",
            "letter %",
            "missing",
            FIELDS.join(" ")
        );
        for (kind, c) in by_kind.iter().chain([(&"all".to_string(), &all)]) {
            let share = |n: u64| format!("{:.2}", 100.0 * n as f64 / c.rows as f64);
            let fields: Vec<_> = c.fields.iter().map(|n| share(*n)).collect();
            let (equal, letter) = (share(c.equal), share(c.letter));
            println!(
                "{kind:<10} {:>8} {equal:>8} {letter:>8} {:>8}  {}",
                c.rows,
                c.missing,
                fields.join(" ")
            );
        }
        println!("letter: {} are equal. Where fields differ:", LETTER.join(", "));
        println!("{:<14} {:>10} {:>10} {:>10}", "", "only dump", "only we", "both");
        for (field, [dump, we, both]) in FIELDS.iter().zip(all.differ) {
            println!("{field:<14} {dump:>10} {we:>10} {both:>10}");
        }
        println!("rows only we have: {more}; the dump's postcode rows, not compared: {postcodes}");
        Ok(())
    }
}
