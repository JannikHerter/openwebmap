// Which relations are read is ported from Nominatim 5.3.3 (https://nominatim.org), lib-lua/themes/nominatim/init.lua,
// licensed under the Apache License, Version 2.0 (see LICENSE-APACHE; Nominatim's README says so, the file doesn't):
// Copyright (C) 2025 by the Nominatim developer community. For a full list of authors see its git log.
//! From OSM to a dump in one go, with the address rules of `owm-address`.

use std::collections::HashMap;
use std::io::{self, BufRead};

use owm_address::answer::{Kind as What, Rules};
use owm_address::country::Role;
use owm_address::geo::Spot;
use owm_address::thing::{self, Group, Id, Shape, Thing};
use owm_address::{Answer, Evidence, Named};
use owm_living::cell::World;
use owm_living::model::{Kind, ObjId, Pos, Relation, Tags};
use serde_json::{Value, json};

use crate::extract::{Region, joined, rings};
use crate::importance::{self, Views};
use crate::records::{Head, Parts, country};
use crate::{middle, tags};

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
    center: Pos,
    bounds: (Pos, Pos),
    admin_level: i16,
    rows: Vec<tags::Row>,
}

fn object(id: Id, all: &Tags, lines: Vec<Vec<Pos>>, area: bool) -> Option<Object> {
    let (way, relation) = (matches!(id, Id::Way(_)), matches!(id, Id::Relation(_)));
    let tags::Found { admin_level, mut rows, .. } = tags::read(all.iter(), way, relation);
    // a way is only a piece of a border, the border is the relation
    rows.retain(|r| relation || r.key != "boundary");
    let tags = thing::Tags::new(all.iter());
    if rows.is_empty() && !thing::uses(&tags).any() {
        return None;
    }
    let bounds = middle::bounds(&lines)?;
    let center = if area { middle::of_area(&lines)? } else { middle::of_lines(&lines)? };
    let shape = match id {
        Id::Node(_) => Shape::Point(spot(&bounds.0)),
        _ if area => Shape::Area(spots(&lines)),
        _ => Shape::Lines(spots(&lines)),
    };
    Some(Object { thing: Thing { id, tags, shape }.settle(), center, bounds, admin_level, rows })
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
struct Knowledge<'a> {
    evidence: Evidence,
    rules: Rules,
    /// the country of what lies in no country's border
    home: &'a str,
    by_id: HashMap<Id, &'a thing::Tags>,
    views: Views,
}

/// The lines of an object: one for each of its main tags.
fn lines_of(o: &Object, know: &Knowledge) -> Vec<Value> {
    let Some(answer) = know.evidence.ask(&know.rules, &o.thing, know.home) else { return vec![] };
    let parts = parts(&answer, o.thing.id, &know.by_id);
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
            importance: know.views.importance(word(answer.kind), o.thing.tags.get("wikidata")),
            center: o.center,
            bounds: o.bounds,
            parts: &parts,
        };
        head.line(&answer.numbers)
    };
    rows.into_iter().filter_map(line).collect()
}

/// The names of the countries whose borders are here, whole or not.
fn countries(region: &Region) -> Value {
    let mut all: Vec<_> =
        region.relations.values().filter(|r| r.tags.get("admin_level") == Some("2")).collect();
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
    let (all, groups) = collect(region);
    let took = |what: &str| eprintln!("{:>7} ms: {what}", start.elapsed().as_millis());
    took("collected");
    let useful = all.iter().map(|o| &o.thing).filter(|t| thing::uses(&t.tags).any());
    let evidence = Evidence::new(useful, &groups);
    took("evidence");
    each(json!({"type": "NominatimDumpFile", "content": {"version": "0.1.0", "generator": "owm-places"}}))?;
    each(countries(region))?;
    let items = all.iter().filter_map(|o| importance::first_item(o.thing.tags.get("wikidata")?));
    let views = Views::read(items, views)?;
    took("views");
    let by_id = all.iter().map(|o| (o.thing.id, &o.thing.tags)).collect();
    let know = Knowledge { evidence, rules: Rules::default(), home, by_id, views };
    let asked: Vec<&Object> = all.iter().filter(|o| !o.rows.is_empty()).collect();
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    // some thousand at a time, so that they don't pile up; each thread's part is written in turn: always the same order
    for some in asked.chunks(4096 * cores) {
        let records = std::thread::scope(|threads| {
            let parts = some.chunks(some.len().div_ceil(cores)).map(|part| {
                threads.spawn(|| part.iter().flat_map(|o| lines_of(o, &know)).collect::<Vec<_>>())
            });
            let parts: Vec<_> = parts.collect();
            parts.into_iter().flat_map(|p| p.join().expect("a thread stopped")).collect::<Vec<_>>()
        });
        records.into_iter().try_for_each(&mut each)?;
    }
    took("records");
    Ok(())
}
