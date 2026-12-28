//! OSM objects out of a store of `owm-living`, in the shape the rules want.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;

use owm_address::geo::{Spot, inside};
use owm_address::thing::{Group, Id, Shape, Tags, Thing};
use owm_living::cell::{Cell, World};
use owm_living::geometry;
use owm_living::kv::Section;
use owm_living::model::{Kind, Member, ObjId, Way};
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
                // (at the edge of an extract points are missing: the line has a gap there)
                let lines: Vec<Vec<Spot>> =
                    geometry::lines(&w).map(|line| line.into_iter().map(spot).collect()).collect();
                if lines.is_empty() {
                    continue;
                }
                let closed = geometry::is_closed(&w) && lines.len() == 1 && lines[0].len() > 3;
                let closed = closed && lines[0].first() == lines[0].last();
                let shape = if closed { Shape::Area(lines) } else { Shape::Lines(lines) };
                things.push(Thing { id: Id::Way(w.id), tags: t, shape }.settle());
            }
            if needed.contains(&w.id) {
                parts.insert(w.id, w);
            }
        }
    }
    for (r, t) in areas {
        let is_line = |m: &&Member| m.object.kind == Kind::Way && m.role != "label" && m.role != "subarea";
        let members = || r.members.iter().filter(is_line);
        let mut ways: Vec<&Way> = members().filter_map(|m| parts.get(&m.object.id)).collect();
        // at the edge of an extract lines are missing, and of a border around everything only an exclave may be left
        let missing = members().any(|m| !parts.contains_key(&m.object.id));
        let holes: BTreeSet<i64> = members().filter(|m| m.role == "inner").map(|m| m.object.id).collect();
        // the result must not depend on the order in the relation, nor on a way listed twice
        ways.sort_by_key(|w| w.id);
        ways.dedup_by_key(|w| w.id);
        let closed = |ways: &[&Way]| -> Vec<Vec<Spot>> {
            geometry::rings(ways)
                .into_iter()
                .filter(|ring| ring.len() > 3 && ring.first() == ring.last())
                .map(|ring| ring.into_iter().map(spot).collect())
                .collect()
        };
        let rings = if missing && !holes.is_empty() {
            let (inner, outer): (Vec<&Way>, Vec<&Way>) =
                ways.iter().copied().partition(|w| holes.contains(&w.id));
            around(closed(&outer), closed(&inner))
        } else {
            closed(&ways)
        };
        if !rings.is_empty() {
            things.push(Thing { id: Id::Relation(r.id), tags: t, shape: Shape::Area(rings) });
        }
    }
    things.sort_by_key(|t| t.id);
    groups.sort_by_key(|g| g.id);
    Ok((things, groups))
}

/// An area of whole outer rings, with only those holes that are in one: a hole whose outside is missing isn't the area.
fn around(outer: Vec<Vec<Spot>>, holes: Vec<Vec<Spot>>) -> Vec<Vec<Spot>> {
    let within: Vec<_> = holes.into_iter().filter(|h| inside(&outer, h[0])).collect();
    outer.into_iter().chain(within).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hole_without_its_outside_is_no_area() {
        let square = |from: u32, to: u32| {
            [(from, from), (to, from), (to, to), (from, to), (from, from)]
                .map(|(x, y)| Spot { x, y })
                .to_vec()
        };
        assert_eq!(around(vec![], vec![square(10, 20)]), Vec::<Vec<Spot>>::new());
        let all = vec![square(0, 30), square(10, 20)];
        assert_eq!(around(vec![square(0, 30)], vec![square(10, 20), square(50, 60)]), all);
    }
}
