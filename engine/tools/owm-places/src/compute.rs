//! From OSM to a dump in one go, with the address rules of `owm-address`.

use std::collections::{BTreeMap, HashMap};
use std::io::{self, BufRead};

use owm_address::answer::{Kind as What, Rules};
use owm_address::country::Role;
use owm_address::thing::{self, Group, Id};
use owm_address::{Answer, Evidence, Named};
use owm_living::model::{Relation, Tags};
use serde_json::{Value, json};

use crate::extract::Region;
use crate::importance::{self, Views};
use crate::objects::{Object, Raw, group};
use crate::postcodes::{self, Sum, position};
use crate::records::{self, Head, Parts, country};
use crate::tags;

/// What a dump calls it.
fn word(kind: What) -> &'static str {
    match kind {
        What::House => "house",
        What::Street => "street",
        What::Locality => "locality",
        What::District => "district",
        What::City => "city",
        What::County => "county",
        What::State => "state",
        What::Country => "country",
        What::Other => "other",
    }
}

/// Which part of a dump's address a role is.
fn part(role: &Role) -> &'static str {
    match role {
        Role::Country => "country",
        Role::State => "state",
        Role::County => "county",
        Role::Municipality | Role::Section => "other",
        Role::Suburb => "district",
        Role::Neighbourhood => "locality",
    }
}

fn collect(region: &Region) -> io::Result<(Vec<Object>, Vec<Group>)> {
    let (mut all, mut groups) = (vec![], vec![]);
    all.extend(region.tagged.values().filter_map(|n| Raw::of_node(n).object()));
    all.extend(region.ways.values().filter_map(|w| Raw::of_way(w)?.object()));
    for r in region.relations.values() {
        groups.extend(group(r));
        let raw = Raw::of_relation(r, |way| Ok(region.ways.get(&way).cloned()))?;
        all.extend(raw.and_then(|raw| raw.object()));
    }
    all.sort_by_key(|o| o.thing.id);
    groups.sort_by_key(|g| g.id);
    Ok((all, groups))
}

fn parts(answer: &Answer, own: Id, by_id: &HashMap<Id, &thing::Tags>) -> Parts {
    let what = word(answer.kind);
    let mut parts = Parts::default();
    // the tags of an object, or a name that is only written somewhere
    let mut add = |kind: &str, object: Option<Id>, name: Option<&str>| {
        let tags = object.and_then(|o| by_id.get(&o)).into_iter().flat_map(|t| t.iter());
        // (of two that are the same the last counts)
        parts.add(what, kind, &tags.chain(name.map(|n| ("name", n))).collect::<Vec<_>>());
    };
    if let Some((street, _)) = &answer.street {
        add("street", street.road, Some(&street.name));
    }
    let town = answer.town.iter().map(|(n, _)| ("city", n));
    for (kind, n) in town.clone().chain(answer.parts.iter().map(|(r, n)| (part(r), n))) {
        // (the town can be one of the parts, and an object isn't a part of itself)
        let again = kind == "city" && town.clone().any(|(_, t)| t == n && !std::ptr::eq(t, n));
        if *n != Named::Object(own) && !again {
            match n {
                Named::Object(id) => add(kind, Some(*id), None),
                Named::Text(text) => add(kind, None, Some(text)),
            }
        }
    }
    parts
}

fn object_id(id: Id) -> (&'static str, i64) {
    match id {
        Id::Node(n) => ("N", n),
        Id::Way(n) => ("W", n),
        Id::Relation(n) => ("R", n),
    }
}

/// What has to be known to write about an object.
pub struct Knowledge<'a> {
    pub evidence: Evidence,
    pub rules: Rules,
    /// the country of what lies in no country's border
    pub home: &'a str,
    pub by_id: HashMap<Id, &'a thing::Tags>,
    pub views: &'a Views,
}

impl Knowledge<'_> {
    pub fn answer(&self, o: &Object) -> Option<Answer> {
        self.evidence.ask(&self.rules, &o.thing, self.home)
    }

    /// The lines of an object: one for each of its main tags.
    pub fn lines(&self, o: &Object, answer: &Answer) -> Vec<Value> {
        let parts = parts(answer, o.thing.id, &self.by_id);
        let mut rows: Vec<&tags::Row> = o.rows.iter().collect();
        rows.sort_by(|a, b| (&a.key, &a.value).cmp(&(&b.key, &b.value)));
        let line = |row| {
            let head = Head {
                object: object_id(o.thing.id),
                row,
                admin_level: o.admin_level,
                kind: word(answer.kind),
                country: &answer.country,
                postcode: answer.postcode.as_ref().map(|p| &*p.0),
                importance: self.views.importance(word(answer.kind), o.thing.tags.get("wikidata")),
                center: o.center,
                bounds: o.bounds,
                parts: &parts,
            };
            head.line(&answer.numbers)
        };
        rows.into_iter().filter_map(line).collect()
    }

    /// The line of a postcode.
    pub fn postcode(&self, (country, code): &postcodes::Key, houses: &Sum) -> Option<Value> {
        let place = owm_address::postcodes::place(code, houses.middle()?);
        let parts = match self.evidence.ask(&self.rules, &place, country) {
            Some(answer) => parts(&answer, place.id, &self.by_id),
            None => Parts::default(),
        };
        let (center, b) = (position(houses.middle()?), houses.bounds()?);
        let importance = self.views.importance("other", None);
        Some(records::postcode(code, country, center, (position(b.min), position(b.max)), &parts, importance))
    }
}

/// What a dump starts with. `time`: how old the data is, empty if nobody said it.
pub fn first_line(time: &str) -> Value {
    let mut content = json!({"version": "0.1.0", "generator": "owm-places"});
    if !time.is_empty() {
        content["data_timestamp"] = time.into();
    }
    json!({"type": "NominatimDumpFile", "content": content})
}

/// The names of the countries whose borders are here, whole or not.
pub fn countries<'a>(relations: impl Iterator<Item = &'a Relation>) -> Value {
    let mut all: Vec<_> = relations.filter(|r| r.tags.get("admin_level") == Some("2")).collect();
    all.sort_by_key(|r| r.id);
    let code = |t: &Tags| Some(t.get("ISO3166-1:alpha2").or(t.get("ISO3166-1"))?.to_string());
    let line = |r: &&Relation| {
        let code =
            code(&r.tags).filter(|c| c.len() == 2 && r.tags.get("boundary") == Some("administrative"))?;
        Some(country(&code, r.tags.iter()))
    };
    json!({"type": "CountryInfo", "content": all.iter().filter_map(line).collect::<Vec<_>>()})
}

/// `home`: the country of what lies in no country's border. Empty if the extract has the border of its country.
/// `views`: QRank's lines.
pub fn run(
    region: &Region,
    home: &str,
    views: impl BufRead,
    mut each: impl FnMut(Value) -> io::Result<()>,
) -> io::Result<()> {
    let start = std::time::Instant::now();
    let (all, groups) = collect(region)?;
    let took = |what: &str| eprintln!("{:>7} ms: {what}", start.elapsed().as_millis());
    took("collected");
    let useful = all.iter().map(|o| &o.thing).filter(|t| thing::uses(&t.tags).any());
    let evidence = Evidence::new(useful, &groups);
    took("evidence");
    each(first_line(""))?;
    each(countries(region.relations.values()))?;
    let items = all.iter().filter_map(|o| importance::first_item(o.thing.tags.get("wikidata")?));
    let views = Views::read(items, views)?;
    took("views");
    let by_id = all.iter().map(|o| (o.thing.id, &o.thing.tags)).collect();
    let know = Knowledge { evidence, rules: Rules::default(), home, by_id, views: &views };
    let asked: Vec<&Object> = all.iter().filter(|o| o.is_asked()).collect();
    let mut sums: BTreeMap<postcodes::Key, Sum> = BTreeMap::new();
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    // some thousand at a time, so that they don't pile up; each thread's part is written in turn: always the same order
    for some in asked.chunks(4096 * cores) {
        let records = std::thread::scope(|threads| {
            let ask = |o: &&Object| {
                let answer = know.answer(o)?;
                Some((know.lines(o, &answer), postcodes::stated(&o.thing, &answer.country)))
            };
            let parts = some
                .chunks(some.len().div_ceil(cores))
                .map(|part| threads.spawn(move || part.iter().filter_map(ask).collect::<Vec<_>>()));
            let parts: Vec<_> = parts.collect();
            parts.into_iter().flat_map(|p| p.join().expect("a thread stopped")).collect::<Vec<_>>()
        });
        for (lines, stated) in records {
            lines.into_iter().try_for_each(&mut each)?;
            if let Some((key, at)) = stated {
                sums.entry(key).or_default().add(at);
            }
        }
    }
    took("records");
    sums.iter().filter_map(|(key, houses)| know.postcode(key, houses)).try_for_each(&mut each)?;
    took("postcodes");
    Ok(())
}
