//! From OSM to records in one go, with the address rules of `owm-address`.

use std::collections::HashMap;
use std::io;

use owm_address::answer::{Kind as What, Rules};
use owm_address::country::Role;
use owm_address::geo::Spot;
use owm_address::thing::{self, Group, Id, Shape, Thing};
use owm_address::{Answer, Evidence, Named};
use owm_living::cell::World;
use owm_living::model::{Kind, ObjId, Pos, Tags};
use serde_json::Value;

use crate::extract::{Region, joined, rings};
use crate::records::{Head, Parts};
use crate::tags;

fn spot(p: &Pos) -> Spot {
    let w = World::from(*p);
    Spot { x: w.x, y: w.y }
}

fn spots(lines: &[Vec<Pos>]) -> Vec<Vec<Spot>> {
    lines.iter().map(|l| l.iter().map(spot).collect()).collect()
}

fn id_of(o: ObjId) -> Id {
    match o.kind {
        Kind::Node => Id::Node(o.id),
        Kind::Way => Id::Way(o.id),
        Kind::Relation => Id::Relation(o.id),
    }
}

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
        Role::Town => "city",
        Role::Suburb => "district",
        Role::Neighbourhood => "locality",
    }
}

/// An object with all that is asked and written about it.
struct Object {
    thing: Thing,
    /// the middle of its bounds
    center: (i32, i32),
    rows: Vec<tags::Row>,
}

fn object(id: Id, all: &Tags, lines: Vec<Vec<Pos>>, area: bool) -> Option<Object> {
    let (way, relation) = (matches!(id, Id::Way(_)), matches!(id, Id::Relation(_)));
    let mut rows = tags::read(all.iter(), way, relation).rows;
    // a way is only a piece of a border, the border is the relation
    rows.retain(|r| relation || r.key != "boundary");
    let tags = thing::Tags::new(all.iter());
    if rows.is_empty() && !thing::uses(&tags).any() {
        return None;
    }
    let points = || lines.iter().flatten();
    let middle = |of: fn(&Pos) -> i32| {
        let (low, high) = (points().map(of).min()?, points().map(of).max()?);
        Some(((low as i64 + high as i64) / 2) as i32)
    };
    let center = (middle(|p| p.lon)?, middle(|p| p.lat)?);
    let shape = match id {
        Id::Node(_) => Shape::Point(spot(points().next()?)),
        _ if area => Shape::Area(spots(&lines)),
        _ => Shape::Lines(spots(&lines)),
    };
    Some(Object { thing: Thing { id, tags, shape }.settle(), center, rows })
}

fn collect(region: &Region) -> (Vec<Object>, Vec<Group>) {
    let (mut all, mut groups) = (vec![], vec![]);
    for n in region.tagged.values() {
        all.extend(object(Id::Node(n.id), &n.tags, vec![vec![n.pos]], false));
    }
    for w in region.ways.values().filter(|w| !w.tags.is_empty()) {
        if let Some(line) = region.line(w) {
            let ring = region.is_ring(w, &line);
            all.extend(object(Id::Way(w.id), &w.tags, vec![line], ring));
        }
    }
    for r in region.relations.values() {
        let id = Id::Relation(r.id);
        match r.tags.get("type") {
            Some("associatedStreet" | "street") => {
                let members = r.members.iter().map(|m| (id_of(m.object), m.role.as_str().into())).collect();
                groups.push(Group { id, tags: thing::Tags::new(r.tags.iter()), members });
            }
            Some(kind @ ("multipolygon" | "boundary" | "waterway")) => {
                let lines = region.lines(r);
                let area = if kind == "waterway" || region.has_gaps(r) { None } else { rings(lines.clone()) };
                all.extend(match area {
                    Some(rings) => object(id, &r.tags, rings, true),
                    None if lines.is_empty() => None,
                    None => object(id, &r.tags, joined(lines), false),
                });
            }
            _ => {}
        }
    }
    all.sort_by_key(|o| o.thing.id);
    groups.sort_by_key(|g| g.id);
    (all, groups)
}

fn named(tags: Option<&thing::Tags>) -> tags::Tags {
    tags.into_iter().flat_map(|t| t.iter()).map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

fn parts(answer: &Answer, own: Id, by_id: &HashMap<Id, &thing::Tags>) -> Parts {
    let what = word(answer.kind);
    let mut parts = Parts::default();
    let names = |n: &Named| match n {
        Named::Object(id) => named(by_id.get(id).copied()),
        Named::Text(text) => tags::Tags::from([("name".to_string(), text.clone())]),
    };
    if let Some((street, _)) = &answer.street {
        let mut all = named(street.road.and_then(|r| by_id.get(&r).copied()));
        all.insert("name".into(), street.name.clone());
        parts.add(what, "street", &all);
    }
    let town = answer.town.iter().map(|(n, _)| ("city", n));
    for (kind, n) in town.clone().chain(answer.parts.iter().map(|(r, n)| (part(r), n))) {
        // (the town can be one of the parts, and an object isn't a part of itself)
        let again = kind == "city" && town.clone().any(|(_, t)| t == n && !std::ptr::eq(t, n));
        if *n != Named::Object(own) && !again {
            parts.add(what, kind, &names(n));
        }
    }
    parts
}

/// All records of an object.
fn records(
    o: &Object,
    evidence: &Evidence,
    rules: &Rules,
    home: &str,
    by_id: &HashMap<Id, &thing::Tags>,
) -> Vec<Value> {
    let Some(answer) = evidence.ask(rules, &o.thing, home) else { return vec![] };
    let parts = parts(&answer, o.thing.id, by_id);
    let mut rows: Vec<&tags::Row> = o.rows.iter().collect();
    rows.sort_by(|a, b| (&a.key, &a.value).cmp(&(&b.key, &b.value)));
    let mut out = vec![];
    for row in rows {
        let head = Head {
            id: &format!("{}/{}", o.thing.id, row.key),
            kind: word(answer.kind),
            center: o.center,
            name: &row.name,
            country: Some(&answer.country),
            postcode: answer.postcode.as_ref().map(|p| &*p.0),
        };
        out.extend(answer.numbers.iter().map(|n| head.record(Some(n), &parts, None)));
        if answer.numbers.is_empty() && row.name.keys().any(|k| k.contains("name")) {
            out.push(head.record(None, &parts, None));
        }
    }
    out
}

/// `home`: the country of what lies in no country's border. Empty if the extract has the border of its country.
pub fn run(region: &Region, home: &str, mut each: impl FnMut(Value) -> io::Result<()>) -> io::Result<()> {
    let start = std::time::Instant::now();
    let (all, groups) = collect(region);
    let took = |what: &str| eprintln!("{:>7} ms: {what}", start.elapsed().as_millis());
    took("collected");
    let useful = all.iter().map(|o| &o.thing).filter(|t| thing::uses(&t.tags).any());
    let evidence = Evidence::new(useful, &groups);
    took("evidence");
    let by_id: HashMap<Id, &thing::Tags> = all.iter().map(|o| (o.thing.id, &o.thing.tags)).collect();
    let rules = Rules::default();
    let asked: Vec<&Object> = all.iter().filter(|o| !o.rows.is_empty()).collect();
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    // some thousand at a time, so that they don't pile up; each thread's part is written in turn: always the same order
    for some in asked.chunks(4096 * cores) {
        let records = std::thread::scope(|threads| {
            let parts = some.chunks(some.len().div_ceil(cores)).map(|part| {
                threads.spawn(|| {
                    part.iter().flat_map(|o| records(o, &evidence, &rules, home, &by_id)).collect::<Vec<_>>()
                })
            });
            let parts: Vec<_> = parts.collect();
            parts.into_iter().flat_map(|p| p.join().expect("a thread stopped")).collect::<Vec<_>>()
        });
        records.into_iter().try_for_each(&mut each)?;
    }
    took("records");
    Ok(())
}
