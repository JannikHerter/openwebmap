use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::iter::once;
use std::path::Path;
use std::process::ExitCode;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use address_lab::judge::{ASKED, Register, Score, Table, Truth, best, count, held_back, same_place};
use address_lab::osm;
use address_lab::row::{self, CITY, FIELDS, Row, STREET, Sort};
use owm_address::answer::{Rules, numbers};
use owm_address::change::{changed, felt};
use owm_address::country::Role;
use owm_address::evidence::{Settlement, Size, centre, middle};
use owm_address::geo::{Bounds, Spot, distance2, length, metres_per_unit, units};
use owm_address::importance::importance;
use owm_address::names::{key, titled};
use owm_address::postcodes::{self, Postcodes};
use owm_address::thing::{Id, Shape, Tags, Thing, uses};
use owm_address::{Answer, Evidence, Named};
use serde_json::Value;

const USAGE: &str = "address-lab: addresses for an OSM extract, and how good they are

  score <register.tsv> <dump.jsonl>            Photon's dump against a register
  compare <register.tsv> <store> <country> <dump.jsonl> [<misses>]   our rules and the dump on the same objects;
                                               where we are wrong goes to a file, never from the held-back third
                                               (at the end also rule=value, counts=<file> for `sum`, and
                                               places=<file> with the names of all places if this is a part of a register)
  sum <counts>…                                the scores of several pieces of a country (country.ts) as one
  fit <register.tsv> <store> <country> <dump.jsonl> <rule=value,value,…>…
                                               one rule changed at a time: how often are we right?
  important <dump.jsonl> <qrank.csv>           the dump with our importance, to compare the search with both
  slim <dump.jsonl>                            a dump with only what is read here, each name once: a tenth of the size
  show <store> <country> <id>…                 an object (N1, W2, R3), what is near it, and our answer
  tag <store> <key>                            every object with this tag, and its value
  borders <store>                              each country's border: how much of it the file has, and whether it closes
  lines <store> <country>                      the houses along lines of `addr:interpolation`, with their answers
  pieces <store> <country> <metres>            does the map in pieces of this size give the same answers as at once?
  moves <store> <country> <rounds>             moves pieces of borders: does only change what `felt` says?
  twins <store> <country>                      borders and settlements that are the same place
  towns <store> <country>                      whether addresses name the municipality or the place in it
  level <store> <level> <register.tsv>         are borders of a level the register's places? Only sums, by what else has their name
  spelled <store>                              streets that houses and roads spell differently
  postcodes <store> <country> [<register.tsv>]   the list of postcodes, each at the middle of its houses, with its town;
                                               with a register: how often is that right, and how often the town at
                                               the middle, for all postcodes with 20 addresses or more?
  roads <store>                                which kinds of road houses name as their street";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match args[..] {
        ["score", register, dump] => score(register, dump),
        ["sum", ref files @ ..] => sum(files),
        ["important", dump, views] => important(dump, views),
        ["slim", dump] => slim(dump),
        ["roads", store] => roads(store),
        ["show", store, country, ref ids @ ..] => show(store, country, ids),
        ["twins", store, country] => twins(store, country),
        ["towns", store, country] => towns(store, country),
        ["spelled", store] => spelled(store),
        ["postcodes", store, country] => list_postcodes(store, country, None),
        ["postcodes", store, country, register] => list_postcodes(store, country, Some(register)),
        ["tag", store, key] => tag(store, key),
        ["level", store, level, register] => level_is_place(store, level, register),
        ["borders", store] => {
            osm::borders(Path::new(store)).map(|lines| lines.iter().for_each(|l| println!("{l}")))
        }
        ["lines", store, country] => lines(store, country),
        ["pieces", store, country, metres] => pieces(store, country, metres),
        ["moves", store, country, rounds] => moves(store, country, rounds),
        ["fit", register, store, country, dump, ref rules @ ..] => fit(register, store, country, dump, rules),
        ["compare", register, store, country, dump] => {
            compare(register, store, country, dump, "/dev/null", &[])
        }
        ["compare", register, store, country, dump, misses, ref rules @ ..] => {
            compare(register, store, country, dump, misses, rules)
        }
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

/// A file, or what is piped in ("-"): the dumps are packed with zstd.
fn open(path: &str) -> io::Result<Box<dyn BufRead>> {
    Ok(match path {
        "-" => Box::new(BufReader::with_capacity(1 << 20, io::stdin())),
        path => Box::new(BufReader::with_capacity(1 << 20, File::open(path)?)),
    })
}

fn score(register: &str, dump: &str) -> io::Result<()> {
    let register = Register::read(open(register)?)?;
    let mut tables = [Table::new(), Table::new()];
    row::read_dump(open(dump)?, |row, _| {
        // (there is no map here that says what it is)
        let number: Vec<String> = row.number.iter().cloned().collect();
        let witnesses = register.witnesses(row.sort, row.at, &number, &row.parts[STREET]);
        let verdict = register.judge(&row, &witnesses);
        count(&mut tables[usize::from(held_back(row.at))], row.sort, &verdict);
    })?;
    for (name, table) in ["seen", "held back"].iter().zip(&tables) {
        println!("{name}");
        print(table);
    }
    Ok(())
}

fn print(table: &Table) {
    for ((sort, field), s) in table.iter().filter(|(_, s)| s.all() > 0) {
        println!(
            "  {:6} {:15} {:7.3} %  of {:7}  wrong {:6}  missing {:6}",
            format!("{sort:?}"),
            ASKED[*field],
            100.0 * s.share(),
            s.all(),
            s.wrong,
            s.missing
        );
    }
}

/// Photon's dump with our importance instead of its own, everything else as it was, to compare the search with both.
/// `views` are QRank's lines: `Q64,123456`.
fn important(dump: &str, views: &str) -> io::Result<()> {
    let number = |id: &str| id.strip_prefix('Q')?.parse::<u32>().ok();
    let mut known: Vec<(u32, u32)> = Vec::new();
    for line in open(views)?.lines() {
        let line = line?;
        let (id, n) = line.split_once(',').unwrap_or_default();
        known
            .extend(number(id).zip(n.parse::<u64>().ok()).map(|(id, n)| (id, n.min(u32::MAX.into()) as u32)));
    }
    known.sort_unstable();
    let mut out = BufWriter::new(io::stdout().lock());
    for line in open(dump)?.lines() {
        let line = line?;
        let (Ok(all), Some(at)) = (serde_json::from_str::<Value>(&line), line.find("\"importance\":")) else {
            writeln!(out, "{line}")?;
            continue;
        };
        let c = if all["content"].is_array() { &all["content"][0] } else { &all["content"] };
        let extra = ["wikidata", "population", "admin_level"].map(|k| (k, c["extra"][k].as_str()));
        let mut tags: Vec<(&str, &str)> = extra.iter().filter_map(|(k, v)| Some((*k, (*v)?))).collect();
        tags.extend(c["osm_key"].as_str().zip(c["osm_value"].as_str()));
        tags.push(("name", "."));
        let id = extra[0].1.and_then(number);
        let views =
            id.and_then(|id| known.binary_search_by_key(&id, |k| k.0).ok()).map(|n| known[n].1.into());
        let number = importance(&Tags::new(tags), views);
        let (before, rest) = line.split_at(at + "\"importance\":".len());
        let after = rest.find([',', '}']).map_or("", |end| &rest[end..]);
        writeln!(out, "{before}{number}{after}")?;
    }
    out.flush()
}

fn slim(dump: &str) -> io::Result<()> {
    let mut out = BufWriter::new(io::stdout().lock());
    row::read_dump(open(dump)?, |mut row, c| {
        let mut address = serde_json::Map::new();
        for (field, names) in FIELDS.iter().zip(&mut row.parts) {
            names.sort();
            names.dedup();
            if !names.is_empty() {
                address.insert(field.to_string(), std::mem::take(names).into());
            }
        }
        let keep = [
            "object_type",
            "object_id",
            "address_type",
            "housenumber",
            "centroid",
            "country_code",
            "postcode",
        ];
        let mut small: serde_json::Map<_, _> = keep.iter().map(|k| (k.to_string(), c[k].clone())).collect();
        small.insert("address".to_string(), address.into());
        let line = serde_json::json!({ "type": "Place", "content": small });
        if let Err(e) = writeln!(out, "{line}") {
            eprintln!("{e}");
        }
    })?;
    out.flush()
}

fn roads(store: &str) -> io::Result<()> {
    let (things, groups) = osm::read(Path::new(store), |_, t| uses(t).any())?;
    for (kind, (right, all)) in Evidence::new(&things, &groups).road_kinds() {
        println!("{kind:16} {:6.1} % of {all:7}", 100.0 * right as f64 / all as f64);
    }
    Ok(())
}

/// Who names the town in addresses: the municipality, or the place in it? Of all objects that state a town and stand
/// nearest to a place of another name than their municipality's.
fn towns(store: &str, country: &str) -> io::Result<()> {
    let (things, groups) = osm::read(Path::new(store), |_, t| uses(t).any())?;
    let evidence = Evidence::new(&things, &groups);
    let mut counts: BTreeMap<&str, u64> = BTreeMap::new();
    for t in &things {
        let (Some(town), Some(at)) = (t.tags.get("addr:city"), middle(&t.shape)) else { continue };
        let parts = evidence.parts(country, &evidence.around(at));
        let named = |keys: &[_]| evidence.words.find(&key(town)).is_some_and(|k| keys.contains(&k));
        let of = |role| parts.iter().rfind(|(r, _)| *r == role).map(|(_, a)| *a);
        let Some(m) = of(Role::Municipality) else { continue };
        let near = evidence.settlements_near(at, 15_000.0);
        let Some((_, place)) = near.iter().find(|(_, s)| s.size <= Size::Hamlet) else { continue };
        // (also of the border "Grad Samobor", which is around the town and its villages)
        let of_town = |name: &str| m.name.is_some_and(|m| titled(evidence.words.text(m), name));
        if place.keys.iter().any(|k| m.keys.contains(k) || of_town(evidence.words.text(*k))) {
            continue;
        }
        let who = match () {
            () if named(&m.keys) || of_town(town) => "municipality",
            () if named(&place.keys) => "place",
            () if of(Role::Section).is_some_and(|s| named(&s.keys)) => "section",
            () => "other",
        };
        *counts.entry(who).or_default() += 1;
    }
    let all: u64 = counts.values().sum();
    for (who, n) in counts {
        println!("{who:14}{:6.1} % of {all}", 100.0 * n as f64 / all as f64);
    }
    Ok(())
}

/// Of the register's addresses in a border of this level, how many are in a place of its name? By what else has the name: a settlement
/// in it at most 7.5 km from its middle, or the houses in it. Whether it lies in a border of the next level is asked at its middle.
fn level_is_place(store: &str, level: &str, register: &str) -> io::Result<()> {
    let level: u8 = level.parse().map_err(|_| io::Error::other("a level is a number"))?;
    let register = Register::read(open(register)?)?;
    let (things, groups) = osm::read(Path::new(store), |_, t| uses(t).any())?;
    let evidence = Evidence::new(&things, &groups);
    let of = |at| {
        evidence
            .around(at)
            .into_iter()
            .filter(|a| a.level == level && a.postcode.is_none())
            .collect::<Vec<_>>()
    };
    // how many houses in each border have an address with a place, and how many of those name the border
    let mut written: BTreeMap<Id, (u64, u64)> = BTreeMap::new();
    for w in &evidence.witnesses {
        let texts: Vec<_> = [w.town, w.part, w.place].into_iter().flatten().collect();
        if texts.is_empty() {
            continue;
        }
        // (a name that nothing on the map has isn't in the list of words)
        let keys: Vec<_> =
            texts.iter().filter_map(|t| evidence.words.find(&key(evidence.words.text(*t)))).collect();
        for a in of(w.at) {
            let n = written.entry(a.id).or_default();
            n.0 += 1;
            n.1 += u64::from(keys.iter().any(|k| a.keys.contains(k)));
        }
    }
    // each border with a name: what kind it is
    let mut kinds: BTreeMap<Id, (&str, &str, &str)> = BTreeMap::new();
    let mut sums: BTreeMap<(&str, &str, &str), [u64; 4]> = BTreeMap::new();
    for a in evidence.areas.iter().filter(|a| a.level == level && a.postcode.is_none() && a.name.is_some()) {
        let inside = |s: &Settlement| {
            s.id != a.id && evidence.is_in(s.at, a) && s.keys.iter().any(|k| a.keys.contains(k))
        };
        let place = evidence.settlements_near(a.middle, 7_500.0).iter().any(|(_, s)| inside(s));
        let (all, its) = written.get(&a.id).copied().unwrap_or_default();
        let named = match its * 100 / all.max(1) {
            _ if its == 0 => "no house names it",
            0..5 => "under 5 % of the houses name it",
            5..50 => "5 to 50 % name it",
            _ => "most name it",
        };
        let larger = evidence.around(a.middle).iter().any(|b| b.level == level - 1 && b.postcode.is_none());
        let within = if larger { "in one of the next level" } else { "in none of the next level" };
        let kind = (if place { "place inside" } else { "no place" }, within, named);
        kinds.insert(a.id, kind);
        let sum = sums.entry(kind).or_default();
        sum[0] += 1;
        sum[1] += all;
    }
    for t in register.list.iter().filter(|t| !t.place.is_empty()) {
        for a in of(t.at) {
            let (Some(kind), Some(name)) = (kinds.get(&a.id), a.name) else { continue };
            let sum = sums.entry(*kind).or_default();
            sum[2] += 1;
            sum[3] += u64::from(same_place(&[evidence.words.text(name).to_string()], &t.place));
        }
    }
    println!(
        "borders  houses that name a place  the register's addresses  in its place of the border's name"
    );
    for ((place, within, named), [borders, houses, all, right]) in sums {
        let share = 100.0 * right as f64 / all.max(1) as f64;
        println!("{borders:7}  {houses:24}  {all:24}  {share:6.2} %  {place}, {within}, {named}");
    }
    Ok(())
}

/// Streets that houses name and no road within 500 m has, and the road within 150 m that is spelled most alike: which
/// spellings do people mix? Not from the held-back third.
fn spelled(store: &str) -> io::Result<()> {
    let (things, groups) = osm::read(Path::new(store), |_, t| uses(t).any())?;
    let evidence = Evidence::new(&things, &groups);
    let pairs = |s: &str| {
        let c: Vec<char> = key(s).chars().collect();
        c.windows(2).map(|w| (w[0], w[1])).collect::<BTreeSet<_>>()
    };
    let mut found: BTreeMap<(&str, &str), (u64, f64)> = BTreeMap::new();
    let (mut all, mut without) = (0_u64, 0_u64);
    for w in evidence.witnesses.iter().filter(|w| !held_back(w.at)) {
        let (Some(street), Some(key)) = (w.street, w.street_key) else { continue };
        all += 1;
        let near = evidence.roads_near(w.at, 500.0);
        if near.iter().any(|(_, r)| r.keys.contains(&key)) {
            continue;
        }
        without += 1;
        let (street, metres) = (evidence.words.text(street), metres_per_unit(w.at));
        let own = pairs(street);
        let like = near.iter().filter(|(d, _)| d * metres < 150.0).map(|(_, r)| {
            let road = evidence.words.text(r.name);
            let of = pairs(road);
            (2.0 * own.intersection(&of).count() as f64 / (own.len() + of.len()).max(1) as f64, road)
        });
        if let Some((like, road)) = like.max_by(|a, b| a.0.total_cmp(&b.0)) {
            found.entry((street, road)).or_insert((0, like)).0 += 1;
        }
    }
    eprintln!("{without} of {all} houses name a street that no road near has");
    let mut out = BufWriter::new(io::stdout().lock());
    for ((street, road), (n, like)) in found {
        writeln!(out, "{n}\t{like:.2}\t{street}\t{road}")?;
    }
    out.flush()
}

/// How many answers are held at once: they are bigger than what is asked about.
const BATCH: usize = 100_000;

/// The list of postcodes: country, postcode, x, y, the names of its town and of what is around. With a register: how often the
/// town is the municipality or the village most of the register's addresses with the postcode are in, by our rule (where most of its
/// objects are) and by the simple one (at its middle).
fn list_postcodes(store: &str, country: &str, register: Option<&str>) -> io::Result<()> {
    let (things, groups) = osm::read(Path::new(store), |_, t| uses(t).any())?;
    let (evidence, rules) = (Evidence::new(&things, &groups), Rules::default());
    let by_id: HashMap<Id, &Tags> = things.iter().map(|t| (t.id, &t.tags)).collect();
    let all = count_postcodes(&things, &evidence, &rules, country);
    let names = |n: &Named| match n {
        Named::Object(id) => row::shown(by_id[id]),
        Named::Text(text) => vec![text.clone()],
    };
    let town = |a: &Answer| a.town.as_ref().map_or(Vec::new(), |t| names(&t.0));
    let list = all.iter(|id| by_id[&id].get("name"));
    let mut out = BufWriter::new(io::stdout().lock());
    let Some(register) = register else {
        for (Spot { x, y }, answer) in list {
            let around: Vec<_> = answer.parts.iter().map(|p| names(&p.1).join("|")).collect();
            let (town, around) = (town(&answer).join("|"), around.join("\t"));
            let code = answer.postcode.map_or(String::new(), |p| p.0);
            writeln!(out, "{}\t{code}\t{x}\t{y}\t{town}\t{around}", answer.country)?;
        }
        return out.flush();
    };
    // (the same digits are another postcode abroad)
    let list = list.filter(|(_, a)| a.country == country).filter_map(|(at, a)| {
        let code = a.postcode.as_ref()?.0.clone();
        let own = Tags::new([("boundary", "postal_code"), ("postal_code", &*code)]);
        let middle = Thing { id: Id::Node(0), tags: own, shape: Shape::Point(at) };
        let simple = evidence.ask(&rules, &middle, country).map_or(Vec::new(), |a| town(&a));
        Some((code.replace(' ', ""), (at, [town(&a), simple])))
    });
    let list: BTreeMap<String, (Spot, [Vec<String>; 2])> = list.collect();
    let register = Register::read(open(register)?)?;
    let kinds = ["both right", "only where most are", "only at the middle", "both wrong", "not in the list"];
    let mut counts = [[0; 5]; 2];
    // (typos, but also what is true and beyond the end of the register or missing in it)
    let known: BTreeSet<&str> = register.list.iter().map(|t| &*t.postcode).collect();
    let mut ours = [[0; 2]; 2];
    for (code, (at, _)) in &list {
        let [all, unknown] = &mut ours[usize::from(held_back(*at))];
        (*all, *unknown) = (*all + 1, *unknown + u32::from(!known.contains(&**code)));
    }
    let mut far = [Vec::new(), Vec::new()];
    for (code, (at, right)) in register.postcode_towns() {
        if let Some((ours, _)) = list.get(code) {
            let km = distance2(*ours, at).sqrt() * metres_per_unit(at) / 1000.0;
            far[usize::from(held_back(at))].push(km);
        }
        let kind = list.get(code).map_or(4, |(_, towns)| {
            let [most, middle] = [0, 1].map(|n| same_place(&towns[n], &right));
            usize::from(!most) * 2 + usize::from(!middle)
        });
        // (0 both, 1 only most, 2 only middle, 3 none)
        counts[usize::from(held_back(at))][kind] += 1;
        if kind > 0 && !held_back(at) {
            let towns =
                list.get(code).map_or(String::new(), |t| t.1.iter().map(|t| t.join("|") + "\t").collect());
            writeln!(out, "{code}\t{}\t{towns}{}", kinds[kind], right.join("|"))?;
        }
    }
    for (((name, counts), mut far), [all, unknown]) in
        ["seen", "held back"].iter().zip(counts).zip(far).zip(ours)
    {
        let counts: Vec<String> = kinds.iter().zip(counts).map(|(kind, n)| format!("{kind} {n}")).collect();
        writeln!(out, "{name}: {}", counts.join(", "))?;
        writeln!(out, "  {unknown} of the list's {all} are no address's in the register")?;
        far.sort_by(f64::total_cmp);
        if far.is_empty() {
            continue;
        }
        let share = |part: usize| far[(far.len() * part).div_ceil(100) - 1];
        let over = |km: f64| far.iter().filter(|f| **f > km).count();
        let (half, most) = (share(50), share(90));
        let (two, five) = (over(2.0), over(5.0));
        writeln!(
            out,
            "  from the middle of the register's: half within {half:.2} km, 90 % within {most:.2}, over 2 km {two}, over 5 km {five}"
        )?;
    }
    out.flush()
}

fn tag(store: &str, key: &str) -> io::Result<()> {
    let mut out = BufWriter::new(io::stdout().lock());
    for t in osm::read(Path::new(store), |_, t| t.get(key).is_some())?.0 {
        writeln!(out, "{}\t{}", t.id, t.tags.get(key).unwrap_or(""))?;
    }
    out.flush()
}

fn lines(store: &str, country: &str) -> io::Result<()> {
    let key = "addr:interpolation";
    let (things, groups) = osm::read(Path::new(store), |_, t| uses(t).any() || t.get(key).is_some())?;
    let evidence = Evidence::new(&things, &groups);
    let mut out = BufWriter::new(io::stdout().lock());
    for line in things.iter().filter(|t| t.tags.get(key).is_some()) {
        let houses = evidence.houses_along(line);
        writeln!(out, "{}\t{}\t{} houses", line.id, line.tags.get(key).unwrap_or(""), houses.len())?;
        for house in houses {
            let (Some(at), Some(answer)) =
                (middle(&house.shape), evidence.ask(&Rules::default(), &house, country))
            else {
                continue;
            };
            let street = answer.street.map_or(String::new(), |s| s.0.name);
            let postcode = answer.postcode.map_or(String::new(), |p| p.0);
            writeln!(out, "\t{}\t{}\t{}\t{street}\t{postcode}", at.x, at.y, answer.numbers.join(";"))?;
        }
    }
    out.flush()
}

fn twins(store: &str, country: &str) -> io::Result<()> {
    let mut out = BufWriter::new(io::stdout().lock());
    let (things, groups) = osm::read(Path::new(store), |_, t| uses(t).any())?;
    let evidence = Evidence::new(&things, &groups);
    for t in things.iter().filter(|t| t.tags.get("place").or(t.tags.get("admin_level")).is_some()) {
        let Some(a) = evidence.ask(&Rules::default(), t, country) else { continue };
        let [same, seat] = [a.same_as, a.seat].map(|id| id.map_or(String::new(), |id| id.to_string()));
        writeln!(out, "{}\t{same}\t{seat}\t{:?}\t{}", t.id, a.kind, t.tags.get("name").unwrap_or(""))?;
    }
    out.flush()
}

fn show(store: &str, country: &str, ids: &[&str]) -> io::Result<()> {
    let ids: Vec<Id> = ids.iter().filter_map(|i| id(i)).collect();
    let (things, groups) = osm::read(Path::new(store), |id, t| uses(t).any() || ids.contains(&id))?;
    let evidence = Evidence::new(&things, &groups);
    for t in things.iter().filter(|t| ids.contains(&t.id)) {
        let tags: Vec<String> = t.tags.iter().map(|(k, v)| format!("{k}={v}")).collect();
        println!("{} {}\n  {:?}", t.id, tags.join(" "), evidence.ask(&Rules::default(), t, country));
        let Some(at) = middle(&t.shape) else { continue };
        let (text, metres) = (|w| evidence.words.text(w), metres_per_unit(at));
        for (d, w) in evidence.witnesses_near(at, 100.0, None).into_iter().take(8) {
            let says: Vec<&str> =
                [w.number, w.street, w.place, w.town, w.postcode].into_iter().flatten().map(text).collect();
            let outline = if w.rings.is_empty() { "" } else { " outline" };
            println!("  {:5.0} m {}{outline} {}", d * metres, w.id, says.join(", "));
        }
        for (d, r) in evidence.roads_near(at, 100.0).into_iter().take(6) {
            println!("  {:5.0} m {} {} {}", d * metres, r.id, text(r.class), text(r.name));
        }
    }
    Ok(())
}

/// Every named or addressed object's answer from all evidence, and again from only what its piece of the map needs. They have to be equal: that
/// shows both that pieces have no seams, and that nothing beyond `Thing::reach` and `Thing::evidence` can change an answer.
fn pieces(store: &str, country: &str, metres: &str) -> io::Result<()> {
    let (things, groups) = osm::read(Path::new(store), |_, t| {
        uses(t).any() || t.get("name").or(t.get("addr:interpolation")).is_some()
    })?;
    let (rules, all) = (Rules::default(), Evidence::new(&things, &groups));
    let mut squares: BTreeMap<(u32, u32), Vec<&Thing>> = BTreeMap::new();
    let first = things.iter().find_map(|t| t.bounds()).ok_or_else(|| io::Error::other("empty"))?;
    let wide = units(first.min, metres.parse().map_err(io::Error::other)?) as u32;
    for t in &things {
        let Some(at) = middle(&t.shape) else { continue };
        squares.entry((at.x / wide, at.y / wide)).or_default().push(t);
    }
    let squares: Vec<_> = squares.into_values().collect();
    let different = in_parallel(&squares, |asked| {
        let corners: Vec<_> =
            asked.iter().filter_map(|t| t.looks_at()).flat_map(|b| [b.min, b.max]).collect();
        let Some(piece) = Bounds::of(&corners) else { return Vec::new() };
        // the other way round, so that an order that matters shows
        let needed = things.iter().rev().filter(|t| t.reach().is_some_and(|r| r.meets(piece)));
        let needed: Vec<Thing> = needed.filter_map(Thing::evidence).collect();
        let here: BTreeSet<Id> = needed.iter().map(|t| t.id).chain(asked.iter().map(|t| t.id)).collect();
        let groups: Vec<_> =
            groups.iter().filter(|g| g.members().any(|m| here.contains(&m))).cloned().collect();
        let part = Evidence::new(&needed, &groups);
        // (of a line also the houses along it)
        let answers = |e: &Evidence, t: &Thing| {
            let houses = e.houses_along(t);
            let along: Vec<_> = houses.iter().map(|h| e.ask(&rules, h, country)).collect();
            (e.ask(&rules, t, country), houses, along)
        };
        let both = asked.iter().map(|t| (t.id, answers(&all, t), answers(&part, t)));
        // (only those that differ are kept: a country's answers are big)
        let seams = both.map(|(id, all, part)| {
            let houses = all.1.len();
            (houses, (all != part).then_some((id, all, part)))
        });
        seams.collect::<Vec<_>>()
    });
    let houses: usize = different.iter().flatten().map(|t| t.0).sum();
    let different: Vec<_> = different.into_iter().flatten().filter_map(|t| t.1).collect();
    for (id, all, part) in different.iter().take(10) {
        println!("{id}\n  {all:?}\n  {part:?}");
    }
    let counts = (things.len(), houses, squares.len(), different.len());
    println!(
        "{} objects and {} houses along lines in {} pieces, {} different",
        counts.0, counts.1, counts.2, counts.3
    );
    if different.is_empty() { Ok(()) } else { Err(io::Error::other("seams")) }
}

/// Moves some corners of a tenth of the borders and settlements' outlines and asks everything again, as often as `rounds` says.
/// Whoever answers differently has to be where `felt` says.
fn moves(store: &str, country: &str, rounds: &str) -> io::Result<()> {
    let (mut things, groups) = osm::read(Path::new(store), |_, t| uses(t).any() || t.get("name").is_some())?;
    let answers = |things: &[Thing]| {
        let e = Evidence::new(things, &groups);
        in_parallel(things, |t| e.ask(&Rules::default(), t, country))
    };
    let mut before = answers(&things);
    let mut dice = 1_u64;
    let mut roll = |n: usize| {
        dice = dice.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (dice >> 33) as usize % n
    };
    let (mut edits, mut missed) = (0, 0);
    for round in 1..=rounds.parse().map_err(io::Error::other)? {
        let far = [5.0, 50.0, 500.0][round % 3];
        let mut edited = things.clone();
        let mut own = Vec::new();
        for (n, t) in edited.iter_mut().enumerate() {
            let (u, tags) = (uses(&t.tags), t.tags.clone());
            let Shape::Area(rings) = &mut t.shape else { continue };
            if !(u.area || u.settlement) || tags.get("admin_level") == Some("2") || roll(10) > 0 {
                continue;
            }
            let ring = roll(rings.len());
            let ring = &mut rings[ring];
            let (from, end) = (1 + roll(ring.len() - 2), ring.len() - 1);
            let far = units(ring[0], far) as u32;
            for corner in ring[..end].iter_mut().skip(from).take(1 + roll(5)) {
                corner.x = corner.x - far + roll(2 * far as usize) as u32;
                corner.y = corner.y - far + roll(2 * far as usize) as u32;
            }
            own.push(n);
        }
        let (felt, reach): (Vec<_>, Vec<_>) = in_parallel(&own, |n| {
            let (old, new) = (Some(&things[*n]), Some(&edited[*n]));
            let strip = changed(old, new);
            let there =
                things.iter().filter(|t| t.bounds().is_some_and(|b| strip.iter().any(|s| s.meets(b))));
            let reach = [old, new].into_iter().flatten().filter_map(Thing::reach);
            (felt(old, new, there), reach.collect::<Vec<_>>())
        })
        .into_iter()
        .unzip();
        let after = answers(&edited);
        let meets =
            |t: &Thing, boxes: &[Bounds]| t.looks_at().is_some_and(|l| boxes.iter().any(|b| b.meets(l)));
        let numbers: Vec<usize> = (0..edited.len()).collect();
        let asked = in_parallel(&numbers, |n| {
            let t = &edited[*n];
            let count = |boxes: &[Vec<Bounds>]| boxes.iter().filter(|b| meets(t, b)).count();
            (count(&felt), count(&reach))
        });
        let different: Vec<usize> = numbers.iter().filter(|n| before[**n] != after[**n]).copied().collect();
        let wrong = different.iter().filter(|n| asked[**n].0 == 0 && !own.contains(n));
        for n in wrong {
            missed += 1;
            println!("{}\n  {:?}\n  {:?}", edited[*n].id, before[*n], after[*n]);
        }
        let middle = own.iter().filter(|n| centre(&things[**n]) != centre(&edited[**n])).count();
        println!("middle of {middle} elsewhere");
        edits += own.len();
        let sum = |of: fn(&(usize, usize)) -> usize| asked.iter().map(of).sum::<usize>() / own.len().max(1);
        println!(
            "{round}: {} moved by up to {far} m, {} answer differently; asked again per move: {}, by reach {}, of {}",
            own.len(),
            different.len(),
            sum(|a| a.0),
            sum(|a| a.1),
            edited.len()
        );
        (things, before) = (edited, after);
    }
    println!("{edits} moved, {missed} different where nothing was felt");
    if missed == 0 { Ok(()) } else { Err(io::Error::other("felt too little")) }
}

/// A row in one line, for reading.
fn line(row: &Row) -> String {
    let mut out = format!("pc={}", row.postcode.as_deref().unwrap_or(""));
    for (name, values) in
        FIELDS.iter().zip(&row.parts).filter(|(n, v)| !v.is_empty() && !["county", "state"].contains(n))
    {
        let mut values = values.clone();
        values.sort();
        values.dedup();
        out += &format!(" {name}={}", values[..values.len().min(3)].join("|"));
    }
    out
}

struct Case {
    register: Register,
    /// What the dump says about the objects the register knows something about.
    rows: BTreeMap<Id, Row>,
    /// Its further rows about the same object: a house in Czechia has one with its street and one with its village.
    more: BTreeMap<Id, Vec<Row>>,
    /// How many objects of the dump there are of each sort, and how many of them the register can't judge. Of [`Sort::Other`],
    /// which aren't asked about: how many aren't on the map.
    alone: BTreeMap<Sort, [u64; 2]>,
    things: Vec<Thing>,
    evidence: Evidence,
}

/// The register's addresses that can say something about an object.
fn speak<'a>(register: &'a Register, row: &Row, thing: &Thing) -> Vec<&'a Truth> {
    register.witnesses(row.sort, row.at, &numbers(&thing.tags), &row::shown(&thing.tags))
}

fn load(register: &str, places: Option<&str>, store: &str, dump: &str) -> io::Result<Case> {
    let start = Instant::now();
    let step = |name: &str| eprintln!("{:6.1} s: {name}", start.elapsed().as_secs_f64());
    let mut register = Register::read(open(register)?)?;
    places.map(|p| register.add_places(open(p)?)).transpose()?;
    step("the register");
    let mut read: BTreeMap<Id, Vec<Row>> = BTreeMap::new();
    // (those far from any address are only counted)
    let mut far: BTreeSet<Id> = BTreeSet::new();
    row::read_dump(open(dump)?, |row, _| {
        let Some(id) = id(&row.id) else { return };
        if register.is_near(row.at) {
            read.entry(id).or_default().push(row);
        } else {
            far.insert(id);
        }
    })?;
    far.retain(|id| !read.contains_key(id));
    let (mut rows, mut more) = (BTreeMap::new(), BTreeMap::new());
    for (id, all) in read {
        let (first, others) = one_place(all);
        rows.insert(id, first);
        if !others.is_empty() {
            more.insert(id, others);
        }
    }
    step("the dump");
    // what an object is decides what it is asked about, so that has to be the map's word, not the dump's: there a shop in a
    // building has the building's number
    let sorts = RefCell::new(BTreeMap::new());
    let (things, groups) = osm::read(Path::new(store), |id, t| {
        if rows.contains_key(&id) || far.contains(&id) {
            sorts.borrow_mut().insert(id, row::sort(t));
        }
        uses(t).any() || rows.contains_key(&id)
    })?;
    step("the store");
    let (sorts, by_id) = (sorts.into_inner(), things.iter().map(|t| (t.id, t)).collect::<HashMap<_, _>>());
    let mut alone: BTreeMap<Sort, [u64; 2]> = BTreeMap::new();
    // (an outline without its lines, at the edge of an extract, is no object either)
    let gone = rows
        .keys()
        .filter(|id| !by_id.contains_key(id))
        .chain(far.iter().filter(|id| !sorts.contains_key(id)));
    let gone = gone.count() as u64;
    alone.insert(Sort::Other, [gone; 2]);
    for sort in far.iter().filter_map(|id| sorts.get(id)) {
        let [all, left] = alone.entry(*sort).or_default();
        (*all, *left) = (*all + 1, *left + u64::from(*sort != Sort::Other));
    }
    rows.retain(|id, row| {
        let (Some(sort), Some(thing)) = (sorts.get(id), by_id.get(id)) else { return false };
        row.sort = *sort;
        let judged = !speak(&register, row, thing).is_empty();
        let [all, left] = alone.entry(*sort).or_default();
        // (of what isn't asked about, `left` are those that aren't on the map)
        (*all, *left) = (*all + 1, *left + u64::from(!judged && *sort != Sort::Other));
        judged
    });
    more.retain(|id, others| {
        let Some(row) = rows.get(id) else { return false };
        others.iter_mut().for_each(|r| r.sort = row.sort);
        true
    });
    step("which rows to judge");
    let evidence = Evidence::new(&things, &groups);
    step("the evidence");
    Ok(Case { register, rows, more, alone, things, evidence })
}

/// The dump's rows about one object, which can be in any order: all at the same place, and none twice.
fn one_place(mut rows: Vec<Row>) -> (Row, Vec<Row>) {
    let at = rows.iter().map(|r| (r.at.x, r.at.y)).min().unwrap_or_default();
    rows.iter_mut().for_each(|r| r.at = Spot { x: at.0, y: at.1 });
    rows.sort_by(|a, b| a.content().cmp(&b.content()));
    rows.dedup_by(|a, b| a.content() == b.content());
    let others = rows.split_off(1);
    (rows.remove(0), others)
}

fn change(rules: &mut Rules, rule: &str) -> io::Result<()> {
    let (name, value) =
        rule.split_once('=').ok_or_else(|| io::Error::other(format!("no value in {rule}")))?;
    let value: f64 = value.parse().map_err(io::Error::other)?;
    match name {
        "asked" => rules.asked = value as usize,
        "road_weight" => rules.road_weight = value,
        "unknown" => rules.unknown = value,
        "next" => rules.next = value,
        "taken" => rules.taken = value,
        "house_road" => rules.house_road = value,
        "silent" => rules.silent = value,
        "along" => rules.along = value as usize,
        "denied" => rules.denied = value,
        "city" => rules.radius[0] = value,
        "town" => rules.radius[1] = value,
        "village" => rules.radius[2] = value,
        "hamlet" => rules.radius[3] = value,
        "suburb" => rules.radius[4] = value,
        "quarter" => rules.radius[5] = value,
        "neighbourhood" => rules.radius[6] = value,
        "path_farther" => rules.path_farther = value,
        _ => return Err(io::Error::other(format!("no rule {name}"))),
    }
    Ok(())
}

fn fit(register: &str, store: &str, country: &str, dump: &str, set: &[&str]) -> io::Result<()> {
    let Case { register, rows, things, evidence, .. } = load(register, None, store, dump)?;
    let by_id: HashMap<Id, &Thing> = things.iter().map(|t| (t.id, t)).collect();
    // houses mostly say themselves where they are: a tenth of them is plenty
    let few = |n: usize, row: &Row| !held_back(row.at) && (row.sort != Sort::House || n.is_multiple_of(10));
    let list: Vec<(&Id, &Row)> = rows.iter().enumerate().filter(|(n, r)| few(*n, r.1)).map(|r| r.1).collect();
    let mut settings = vec!["asked=5".to_string()];
    for rule in set {
        let (name, values) = rule.split_once('=').unwrap_or((rule, ""));
        settings.extend(values.split(',').map(|v| format!("{name}={v}")));
    }
    for setting in settings {
        let mut rules = Rules::default();
        change(&mut rules, &setting)?;
        let judged = in_parallel(&list, |(id, theirs)| {
            let answer = evidence.ask(&rules, by_id.get(id)?, country)?;
            let ours = row::ours(theirs, by_id[id], &answer, &by_id);
            Some(register.judge(&ours, &speak(&register, theirs, by_id[id])))
        });
        let mut table = Table::new();
        for ((_, row), verdict) in list.iter().zip(judged) {
            count(&mut table, row.sort, &verdict.unwrap_or_default());
        }
        print!("{setting:18}");
        for ((sort, field), s) in table.iter().filter(|(k, s)| s.all() > 0 && [0, 1, 3, 5, 6].contains(&k.1))
        {
            print!(" {}{:.7} {:6.2}", &format!("{sort:?}")[..1], ASKED[*field], 100.0 * s.share());
        }
        println!();
    }
    Ok(())
}

/// The postcodes of everything on the map.
fn count_postcodes(things: &[Thing], evidence: &Evidence, rules: &Rules, country: &str) -> Postcodes {
    let asked: Vec<_> = things.iter().filter(|t| uses(&t.tags).witness || uses(&t.tags).area).collect();
    let mut all = Postcodes::default();
    for batch in asked.chunks(BATCH) {
        let answers = in_parallel(batch, |t| evidence.ask(rules, t, country));
        batch.iter().zip(answers).for_each(|(t, a)| a.iter().for_each(|a| all.add(t, a)));
    }
    all
}

/// Asks our rules about every object of the dump the register knows something about, and scores both.
fn compare(
    register: &str,
    store: &str,
    country: &str,
    dump: &str,
    misses: &str,
    set: &[&str],
) -> io::Result<()> {
    let start = Instant::now();
    let option = |name: &str| set.iter().find_map(|r| r.strip_prefix(name));
    let Case { register, rows, more, alone, things, evidence } =
        load(register, option("places="), store, dump)?;
    let by_id: HashMap<Id, &Thing> = things.iter().map(|t| (t.id, t)).collect();
    let mut rules = Rules::default();
    for rule in set.iter().filter(|r| !r.starts_with("counts=") && !r.starts_with("places=")) {
        change(&mut rules, rule)?;
    }
    let towns = count_postcodes(&things, &evidence, &rules, country).of_towns();
    let mut misses = BufWriter::new(File::create(misses)?);
    let [road, area] = widest(&things);
    let widest = [road, area, elsewhere(&rows, &by_id)];
    let mut result = Tables { alone, widest, ..Tables::default() };
    let Tables { tables, whys, in_places, .. } = &mut result;
    let list: Vec<(&Id, &Row)> = rows.iter().collect();
    // (an answer is bigger than what is asked about)
    let judged = list.chunks(BATCH).flat_map(|batch| {
        in_parallel(batch, |(id, row)| {
            let (thing, theirs) = (by_id[id], *row);
            let mut answer = evidence.ask(&rules, thing, country).unwrap_or_default();
            postcodes::fill(&mut answer, &towns);
            let ours = row::ours(theirs, thing, &answer, &by_id);
            let witnesses = speak(&register, theirs, thing);
            // (whatever it is found by, it is found: the dump is right if one of its rows is)
            let others = more.get(*id).into_iter().flatten();
            let theirs = others.fold(register.judge(theirs, &witnesses), |verdict, row| {
                best(verdict, register.judge(row, &witnesses))
            });
            let second = in_place(
                &witnesses,
                thing,
                &answer,
                once(*row).chain(more.get(*id).into_iter().flatten()),
                &by_id,
            );
            (answer, theirs, register.judge(&ours, &witnesses), ours, second)
        })
    });
    for ((id, theirs), (answer, a, b, ours, second)) in list.iter().zip(judged) {
        let back = usize::from(held_back(theirs.at));
        if let Some(([dump, right], why)) = second {
            let [theirs, ours] = in_places.entry((back, why)).or_default();
            theirs.add(dump);
            ours.add(right);
        }
        count(&mut tables[back][0], theirs.sort, &a);
        count(&mut tables[back][1], theirs.sort, &b);
        let why = [
            (0, answer.street.as_ref().map_or("none", |s| s.1)),
            (1, answer.postcode.as_ref().map_or("none", |s| s.1)),
            (3, answer.town.as_ref().map_or("none", |s| s.1)),
        ];
        for (f, why) in why {
            let s = whys.entry((theirs.sort, f, why.to_string())).or_default();
            match b[f] {
                Some(Ok(())) => s.right += 1,
                Some(Err(false)) => s.wrong += 1,
                Some(Err(true)) => s.missing += 1,
                None => {}
            }
        }
        if back == 1 {
            continue;
        }
        let mut wrong = Vec::new();
        let witnesses = speak(&register, theirs, by_id[id]);
        if b[5] == Some(Err(false)) {
            for field in register.false_places(&ours, &witnesses) {
                wrong.push(if field == CITY { format!("city: {}", why[2].1) } else { FIELDS[field].into() });
            }
            whys.entry((theirs.sort, 5, wrong.join(" + "))).or_default().wrong += 1;
        }
        for (f, _) in b.iter().enumerate().filter(|(_, v)| matches!(v, Some(Err(_)))) {
            let t = witnesses[0];
            let known = why.iter().find(|w| w.0 == f).map_or("", |w| w.1);
            let why = if f == 5 { &wrong.join(" + ") } else { known };
            // one line: field, sort, whether the dump has it right, and the three answers
            writeln!(
                misses,
                "{} {:?}\t{} {id} {} [{why}]\t    ours   {}\t    dump   {}\t    truth  {} {} | {} | {} | {}",
                ASKED[f],
                theirs.sort,
                if a[f] == Some(Ok(())) { "LOST" } else { "both" },
                ours.number.as_deref().unwrap_or("-"),
                line(&ours),
                line(theirs),
                t.street.join("|"),
                t.numbers.join("/"),
                t.postcode,
                t.place.join("|"),
                t.municipality.join("|")
            )?;
        }
    }
    eprintln!("{:6.1} s: the answers", start.elapsed().as_secs_f64());
    if let Some(file) = option("counts=") {
        result.write(file)?;
    }
    result.print();
    Ok(())
}

/// Whether the dump and we have the other address of a house on a street, and by which rule.
fn in_place<'a>(
    witnesses: &[&Truth],
    thing: &Thing,
    answer: &Answer,
    mut rows: impl Iterator<Item = &'a Row>,
    by_id: &HashMap<Id, &Thing>,
) -> Option<([Result<(), bool>; 2], String)> {
    thing.tags.get("addr:street")?;
    let truth = Register::in_place(witnesses)?;
    let right = |numbers: &[String], place: &[String]| Register::is_in_place(truth, numbers, place);
    let theirs = rows.any(|r| right(r.number.as_slice(), &r.parts[STREET]));
    let theirs = if theirs { Ok(()) } else { Err(true) };
    let Some(ours) = &answer.in_place else { return Some(([theirs, Err(true)], "none".into())) };
    let place = match &ours.place {
        Named::Object(id) => by_id.get(id).map_or(Vec::new(), |t| row::shown(&t.tags)),
        Named::Text(text) => vec![text.clone()],
    };
    let ours_right = if right(&ours.numbers, &place) { Ok(()) } else { Err(false) };
    Some(([theirs, ours_right], ours.why.to_string()))
}

/// What `compare` counts.
#[derive(Default)]
struct Tables {
    /// The part of the map that may be looked at and the one held back, each for the dump and for us.
    tables: [[Table; 2]; 2],
    /// How often each rule is right.
    whys: BTreeMap<(Sort, usize, String), Score>,
    /// The other address of a house on a street, "village number", for the dump and for us: by the part of the map and our rule.
    in_places: BTreeMap<(usize, String), [Score; 2]>,
    /// As in [`Case`].
    alone: BTreeMap<Sort, [u64; 2]>,
    /// Kilometres: the longest piece of a road between two points, and the widest border or settlement that a piece of a country only
    /// gets if one of its points is near (`country.ts`), and the farthest from the dump's place for an object to the map's.
    widest: [f64; 3],
}

/// See [`Tables::widest`]: a piece has the objects that the dump has in it, and our rules ask from the map's middle.
fn elsewhere(rows: &BTreeMap<Id, Row>, by_id: &HashMap<Id, &Thing>) -> f64 {
    let km = rows.iter().filter_map(|(id, row)| {
        let middle = centre(by_id[id])?;
        Some(distance2(row.at, middle).sqrt() * metres_per_unit(middle) / 1000.0)
    });
    km.fold(0.0, f64::max)
}

/// See [`Tables::widest`].
fn widest(things: &[Thing]) -> [f64; 2] {
    let mut widest = [0.0_f64; 2];
    for t in things {
        let (Shape::Lines(lines) | Shape::Area(lines)) = &t.shape else { continue };
        let (u, Some(first)) = (uses(&t.tags), lines.iter().flatten().next()) else { continue };
        let km = metres_per_unit(*first) / 1000.0;
        let large = t.tags.get("admin_level").and_then(|l| l.parse::<u8>().ok()).is_some_and(|l| l <= 7);
        if u.road || u.witness {
            let pieces = lines.iter().flat_map(|l| l.windows(2));
            let longest = pieces.map(|w| distance2(w[0], w[1])).fold(0.0, f64::max).sqrt();
            widest[0] = widest[0].max(longest * km);
        }
        if (u.area && !large) || u.settlement {
            widest[1] = widest[1].max(length(lines) * km);
        }
    }
    widest
}

impl Tables {
    /// As lines "table, sort, field, rule, right, wrong, missing", for [`Tables::add`].
    fn write(&self, file: &str) -> io::Result<()> {
        let mut out = BufWriter::new(File::create(file)?);
        let mut line = |table: usize, sort: Sort, field: usize, why: &str, s: &Score| {
            let sort = sort as usize;
            writeln!(out, "{table}\t{sort}\t{field}\t{why}\t{}\t{}\t{}", s.right, s.wrong, s.missing)
        };
        for (n, table) in self.tables.iter().flatten().enumerate() {
            table.iter().try_for_each(|((sort, field), s)| line(n, *sort, *field, "", s))?;
        }
        self.whys.iter().try_for_each(|((sort, field, why), s)| line(4, *sort, *field, why, s))?;
        self.alone.iter().try_for_each(|(sort, [all, left])| {
            line(5, *sort, 0, "", &Score { right: all - left, wrong: 0, missing: *left })
        })?;
        self.in_places
            .iter()
            .flat_map(|(k, s)| s.iter().enumerate().map(move |(n, s)| (k, n, s)))
            .try_for_each(|((back, why), n, s)| line(7 + 2 * back + n, Sort::House, 0, why, s))?;
        let metres = self.widest.map(|km| (km * 1000.0) as u64);
        line(6, Sort::Other, 0, "", &Score { right: metres[0], wrong: metres[1], missing: metres[2] })?;
        out.flush()
    }

    fn add(&mut self, file: &str) -> io::Result<()> {
        for line in open(file)?.lines() {
            let line = line?;
            let f: Vec<&str> = line.split('\t').collect();
            let n = |at: usize| f.get(at).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
            let (table, field) = (n(0) as usize, n(2) as usize);
            let sort = [Sort::House, Sort::Poi, Sort::Street, Sort::Other][n(1) as usize % 4];
            if table == 6 {
                self.widest = std::array::from_fn(|i| self.widest[i].max(n(4 + i) as f64 / 1000.0));
                continue;
            }
            if table == 5 {
                let [all, left] = self.alone.entry(sort).or_default();
                (*all, *left) = (*all + n(4) + n(6), *left + n(6));
                continue;
            }
            let score = match table {
                7..11 => &mut self.in_places.entry(((table - 7) / 2, f[3].to_string())).or_default()
                    [(table - 7) % 2],
                0..4 => self.tables[table / 2][table % 2].entry((sort, field)).or_default(),
                _ => self.whys.entry((sort, field, f[3].to_string())).or_default(),
            };
            score.right += n(4);
            score.wrong += n(5);
            score.missing += n(6);
        }
        Ok(())
    }

    fn print(&self) {
        for (name, [theirs, ours]) in ["seen", "held back"].iter().zip(&self.tables) {
            println!("{name:24}      n     dump %     ours %");
            for ((sort, field), a) in theirs.iter().filter(|(_, s)| s.all() > 0) {
                let b = ours.get(&(*sort, *field)).copied().unwrap_or_default();
                let sign = if b.right < a.right { "  <<" } else { "" };
                println!(
                    "  {:6} {:15} {:7} {:10.2} {:10.2}{sign}",
                    format!("{sort:?}"),
                    ASKED[*field],
                    a.all(),
                    100.0 * a.share(),
                    100.0 * b.share()
                );
            }
        }
        println!("not judged, because no address of the register can be meant");
        for (sort, [all, left]) in self.alone.iter().filter(|(sort, _)| **sort != Sort::Other) {
            let share = 100.0 * *left as f64 / (*all).max(1) as f64;
            println!("  {:6} {left:9} of {all:9} {share:7.2} %", format!("{sort:?}"));
        }
        let [all, gone] = self.alone.get(&Sort::Other).copied().unwrap_or_default();
        println!("  not asked about: {} places, land and water, {gone} not in the extract", all - gone);
        let [road, area, middle] = self.widest;
        println!(
            "  the dump's place for an object is at most {middle:.1} km from the map's middle of it (has to be under 0.7)"
        );
        println!(
            "  a road has a point every {road:.1} km (has to be under 14), a border below the counties or a settlement is {area:.1} km wide (under 80)"
        );
        for (back, name) in ["seen", "held back"].iter().enumerate() {
            let rows: Vec<_> = self.in_places.iter().filter(|((b, _), _)| *b == back).collect();
            if rows.is_empty() {
                continue;
            }
            println!("houses on a street, asked as \"village number\": {name}, dump %, ours %");
            let mut all = [Score::default(); 2];
            for ((_, why), [a, b]) in rows {
                println!("  {why:28} {:9} {:7.2} {:7.2}", a.all(), 100.0 * a.share(), 100.0 * b.share());
                all.iter_mut().zip([a, b]).for_each(|(all, s)| all.sum(s));
            }
            let [a, b] = all;
            println!("  {:28} {:9} {:7.2} {:7.2}", "all", a.all(), 100.0 * a.share(), 100.0 * b.share());
        }
        println!("which rule is how often right");
        for ((sort, field, why), s) in self.whys.iter().filter(|w| w.1.all() > 0) {
            println!(
                "  {:6} {:9} {why:18} {:9} {:7.2} %",
                format!("{sort:?}"),
                ASKED[*field],
                s.all(),
                100.0 * s.share()
            );
        }
    }
}

fn sum(files: &[&str]) -> io::Result<()> {
    let mut all = Tables::default();
    files.iter().try_for_each(|f| all.add(f))?;
    all.print();
    Ok(())
}

/// `f` of everything, in the same order, on two threads: the machine is shared.
fn in_parallel<T: Sync, R: Send>(all: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let piece = (all.len() / 64).clamp(1, 1000);
    let mut done: Vec<(usize, Vec<R>)> = std::thread::scope(|scope| {
        let work = || {
            let mut done = Vec::new();
            loop {
                let from = next.fetch_add(piece, Ordering::Relaxed);
                if from >= all.len() {
                    return done;
                }
                done.push((from, all[from..all.len().min(from + piece)].iter().map(&f).collect()));
            }
        };
        let threads: Vec<_> = (0..2).map(|_| scope.spawn(work)).collect();
        threads.into_iter().flat_map(|t| t.join().expect("a rule panicked")).collect()
    });
    done.sort_by_key(|d| d.0);
    done.into_iter().flat_map(|d| d.1).collect()
}

fn id(text: &str) -> Option<Id> {
    let number = text.get(1..)?.parse().ok()?;
    Some(match text.as_bytes().first()? {
        b'N' => Id::Node(number),
        b'W' => Id::Way(number),
        b'R' => Id::Relation(number),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_about_one_object_are_the_same_in_any_order() {
        let row = |x: u32, postcode: &str| Row {
            id: "N42".into(),
            sort: Sort::House,
            at: Spot { x, y: 5 },
            country: "cz".into(),
            number: Some("7".into()),
            postcode: Some(postcode.into()),
            parts: Default::default(),
            places: Vec::new(),
        };
        let mut rows = [row(3, "12346"), row(3, "12345"), row(9, "12345")];
        for _ in 0..3 {
            rows.rotate_left(1);
            let (first, others) = one_place(rows.to_vec());
            let all: Vec<_> = [first].into_iter().chain(others).map(|r| (r.at.x, r.postcode)).collect();
            assert_eq!(all, [(3, Some("12345".to_string())), (3, Some("12346".to_string()))]);
        }
    }
}
