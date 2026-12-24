//! OSM objects out of a store of `owm-living`, in the shape the rules want.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;

use owm_address::geo::Spot;
use owm_address::thing::{Group, Id, Shape, Tags, Thing};
use owm_living::cell::{Cell, World};
use owm_living::geometry;
use owm_living::kv::Section;
use owm_living::model::{Kind, ObjId, Way};
use owm_living::store::Store;

fn spot(w: World) -> Spot {
    Spot { x: w.x, y: w.y }
}

fn id(o: ObjId) -> Id {
    match o.kind {
        Kind::Node => Id::Node(o.id),
        Kind::Way => Id::Way(o.id),
        Kind::Relation => Id::Relation(o.id),
    }
}

fn tags(t: &owm_living::model::Tags) -> Tags {
    Tags::new(t.iter())
}

/// Whether a closed way is a line all the same: a roundabout, a circular path
/// (https://wiki.openstreetmap.org/wiki/Area#Tags_implying_area_status).
fn is_line(t: &owm_living::model::Tags) -> bool {
    match t.get("area") {
        Some("yes") => false,
        Some("no") => true,
        _ => ["highway", "barrier", "railway", "waterway"].iter().any(|k| t.has(k)) && !t.has("building"),
    }
}

/// Everything tagged, with its shape. `wanted` sees the tags first, so that a country fits into memory.
pub fn read(dir: &Path, wanted: impl Fn(Id, &Tags) -> bool) -> io::Result<(Vec<Thing>, Vec<Group>)> {
    let store = Store::open(dir)?;
    let mut things = Vec::new();
    let mut groups = Vec::new();
    let mut areas = Vec::new();
    let mut needed = BTreeSet::new();
    for block in store.kv.numbers(Section::Relations, 0, u64::MAX) {
        for (_, r) in store.relations(block)? {
            let t = tags(&r.tags);
            if r.tags.is("type", &["associatedStreet", "street"]) {
                let members = r.members.iter().map(|m| (id(m.object), m.role.as_str().into())).collect();
                groups.push(Group { id: Id::Relation(r.id), tags: t, members });
            } else if r.tags.is("type", &["multipolygon", "boundary"]) && wanted(Id::Relation(r.id), &t) {
                needed.extend(r.members.iter().filter(|m| m.object.kind == Kind::Way).map(|m| m.object.id));
                areas.push((r, t));
            }
        }
    }
    let mut parts: BTreeMap<i64, Way> = BTreeMap::new();
    for cell in store.kv.numbers(Section::Objects, 0, u64::MAX) {
        let objects = store.objects(Cell(cell))?;
        for n in objects.nodes.values().filter(|n| !n.tags.is_empty()) {
            let t = tags(&n.tags);
            if wanted(Id::Node(n.id), &t) {
                things.push(Thing { id: Id::Node(n.id), tags: t, shape: Shape::Point(spot(n.pos.into())) });
            }
        }
        for (_, w) in objects.ways {
            let t = tags(&w.tags);
            if !w.tags.is_empty() && wanted(Id::Way(w.id), &t) {
                let line: Vec<Spot> = geometry::line(&w).into_iter().map(spot).collect();
                if line.is_empty() {
                    continue;
                }
                let closed = geometry::is_closed(&w) && line.len() > 3 && !is_line(&w.tags);
                let shape = if closed { Shape::Area(vec![line]) } else { Shape::Line(line) };
                things.push(Thing { id: Id::Way(w.id), tags: t, shape });
            }
            if needed.contains(&w.id) {
                parts.insert(w.id, w);
            }
        }
    }
    for (r, t) in areas {
        let mut ways: Vec<&Way> = r
            .members
            .iter()
            .filter(|m| m.object.kind == Kind::Way && m.role != "label" && m.role != "subarea")
            .filter_map(|m| parts.get(&m.object.id))
            .collect();
        // the result must not depend on the order in the relation, nor on a way listed twice
        ways.sort_by_key(|w| w.id);
        ways.dedup_by_key(|w| w.id);
        let rings: Vec<Vec<Spot>> = geometry::rings(&ways)
            .into_iter()
            .filter(|ring| ring.len() > 3 && ring.first() == ring.last())
            .map(|ring| ring.into_iter().map(spot).collect())
            .collect();
        if !rings.is_empty() {
            things.push(Thing { id: Id::Relation(r.id), tags: t, shape: Shape::Area(rings) });
        }
    }
    things.sort_by_key(|t| t.id);
    groups.sort_by_key(|g| g.id);
    Ok((things, groups))
}
