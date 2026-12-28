//! Which tiles look different after a change. One too many costs a little time, one too few would leave a
//! wrong tile on the map for good: in doubt it is in.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::ops::RangeInclusive;

use crate::apply::Delta;
use crate::cell::World;
use crate::draw::{Drawing, Form, Reader, is_kept};
use crate::far;
use crate::feature::Feature;
use crate::geometry::{self, Path, Polygon};
use crate::model::{Kind, ObjId, Object, Relation};
use crate::places::{is_area, relation_id, ways_touched};
use crate::tile::{TileId, buffer_of, is_given_the_same, pixels};

/// Every object that may be drawn differently: the changed ones, areas whose ways changed, and ways
/// of relations that say how to draw them.
pub fn touched(now: &mut Reader, before: &mut Reader, delta: &Delta) -> io::Result<BTreeSet<ObjId>> {
    let mut objects: BTreeSet<ObjId> = delta.before.keys().copied().collect();
    for (id, was) in &delta.before {
        match id.kind {
            Kind::Node => {}
            Kind::Way => {
                let mut parents: BTreeSet<i64> = now.parent_ids(*id)?.into_iter().collect();
                parents.extend(before.parent_ids(*id)?);
                for parent in parents {
                    let area = |r: Option<std::rc::Rc<Relation>>| r.is_some_and(|r| is_area(&r));
                    if area(now.relation(parent)?) || area(before.relation(parent)?) {
                        objects.insert(relation_id(parent));
                    }
                }
            }
            Kind::Relation => {
                let was = was.as_ref().and_then(|o| match o {
                    Object::Relation(r) => Some(r),
                    _ => None,
                });
                let is = now.relation(id.id)?;
                let ways = ways_touched(was, is.as_deref());
                objects.extend(ways.into_iter().map(|id| ObjId { kind: Kind::Way, id }));
            }
        }
    }
    Ok(objects)
}

/// An object that is drawn differently now.
pub struct Changed {
    pub object: ObjId,
    pub old: Vec<Drawing>,
    pub new: Vec<Drawing>,
}

/// Those of the objects that two readers draw differently.
pub fn changed(now: &mut Reader, before: &mut Reader, objects: &BTreeSet<ObjId>) -> io::Result<Vec<Changed>> {
    let mut changed = Vec::new();
    for &object in objects {
        let (old, new) = (before.draw(object)?, now.draw(object)?);
        if now.too_large.contains(&object) {
            eprintln!("{object:?} is too large to be true: it isn't on the map");
        }
        if old != new {
            changed.push(Changed { object, old, new });
        }
    }
    Ok(changed)
}

/// The tiles that show a difference.
pub fn tiles(changed: &[Changed]) -> BTreeSet<TileId> {
    let mut all = BTreeSet::new();
    for c in changed {
        let mut tiles = BTreeSet::new();
        let views = |drawings: &[Drawing]| drawings.iter().flat_map(far::views).collect::<Vec<_>>();
        let (mut old, mut new) = (views(&c.old), views(&c.new));
        // what is there on both sides is no change
        old.retain(|d| match new.iter().position(|n| n == d) {
            Some(at) => {
                new.remove(at);
                false
            }
            None => true,
        });
        for (zooms, was) in old {
            // the same thing in another shape: only where the shape differs
            let same = |n: &(RangeInclusive<u8>, Drawing)| {
                n.0 == zooms && n.1.feature == was.feature && n.1.from_zoom == was.from_zoom
            };
            let is = new.iter().position(same).map(|at| new.remove(at).1);
            mark_between(&was, is.as_ref(), &zooms, &mut tiles);
        }
        new.iter().for_each(|(zooms, d)| mark(d, zooms, &mut tiles));
        // most edits are smaller than a step of the outer zooms' tiles, and those cost the most to draw
        let mut sides = BTreeMap::new();
        for tile in tiles.into_iter().filter(|t| !all.contains(t)).collect::<Vec<_>>() {
            let (old, new) = sides
                .entry(far::band_of(tile.z))
                .or_insert_with(|| (far::at_zoom(&c.old, tile.z), far::at_zoom(&c.new, tile.z)));
            if !is_given_the_same(c.object, old, new, tile) {
                all.insert(tile);
            }
        }
    }
    all
}

/// The tiles of these zooms a drawing is in.
pub fn mark(drawing: &Drawing, zooms: &RangeInclusive<u8>, tiles: &mut BTreeSet<TileId>) {
    mark_between(drawing, None, zooms, tiles);
}

type Edge = (World, World);

/// Marks the tiles where one of two forms of the same feature is and the other isn't.
fn mark_between(a: &Drawing, b: Option<&Drawing>, zooms: &RangeInclusive<u8>, tiles: &mut BTreeSet<TileId>) {
    let (first, last) = (a.from_zoom.max(*zooms.start()), a.feature.max_zoom.min(*zooms.end()));
    if !matches!(a.form, Form::Area(_)) {
        return mark_paths(a, b, &[], first..=last, tiles);
    }
    let mut rings: BTreeMap<&Path, i32> = BTreeMap::new();
    for (drawing, side) in [(Some(a), 1), (b, -1)] {
        if let Some(Form::Area(area)) = drawing.map(|d| &d.form) {
            area.iter().flat_map(Polygon::rings).for_each(|r| *rings.entry(r).or_default() += side);
        }
    }
    rings.retain(|_, n| *n != 0);
    // how large all of a ring is decides if any of it is drawn: a change at its one end can make it appear at the
    // other. So the zooms at which other rings are drawn are looked at one after the other
    let drawn = |z: u8| -> Vec<(&Path, i32)> {
        rings.iter().filter(|(r, _)| is_kept(&a.feature, r, true, z)).map(|(r, n)| (*r, *n)).collect()
    };
    let mut start = first;
    while start <= last {
        let here = drawn(start);
        let end = (start + 1..=last).find(|z| drawn(*z) != here).map_or(last, |z| z - 1);
        mark_paths(a, b, &here, start..=end, tiles);
        start = end + 1;
    }
}

/// `rings`: of an area those that count, and how many times more the first form has them than the second one.
fn mark_paths(
    a: &Drawing,
    b: Option<&Drawing>,
    rings: &[(&Path, i32)],
    zooms: RangeInclusive<u8>,
    tiles: &mut BTreeSet<TileId>,
) {
    // What both have is no difference. Of an area the edges count: only what they enclose is drawn
    // (`tile::clip_area`). A line can run through the same edges in another order: there it is also which two
    // neighbours each corner connects. That says it all, unless the line has an edge more than once
    let mut edges: BTreeMap<Edge, i32> = BTreeMap::new();
    let mut corners: BTreeMap<(World, Edge), i32> = BTreeMap::new();
    let filled = matches!(a.form, Form::Area(_));
    for (drawing, side) in [Some(a), b].into_iter().zip([1, -1]).filter_map(|(d, s)| Some((d?, s))) {
        let mut edge = |a: World, b: World| *edges.entry((a, b)).or_default() += side;
        match &drawing.form {
            Form::Point(p) => edge(*p, *p),
            Form::Line(line) => {
                line.windows(2).for_each(|s| edge(s[0], s[1]));
                line.windows(3).for_each(|s| *corners.entry((s[1], (s[0], s[2]))).or_default() += side);
                // where it starts and ends counts too: a closed one can start elsewhere
                line.first().into_iter().chain(line.last()).for_each(|p| edge(*p, *p));
            }
            Form::Area(_) => {}
        }
    }
    for (ring, n) in rings {
        // a ring is the same one in the other direction, a line isn't
        ring.windows(2).for_each(|s| *edges.entry((s[0].min(s[1]), s[0].max(s[1]))).or_default() += n);
    }
    // What is left of an area's edges encloses exactly what one has and the other hasn't, holes and all: a point
    // is inside if a line from it crosses them an odd number of times. Edges that are there twice, there
    // and back, enclose nothing, but where they cross others the overlay rounds
    // (known gap: in a broken area whose rings share an edge that a third one crosses, the rounding also depends on
    // the rings' directions, by a 32nd of a step at zoom 15)
    let odd = |e: &(&Edge, &i32)| filled && e.1 % 2 != 0;
    let outline: Vec<Edge> = edges.iter().filter(odd).map(|(e, _)| *e).collect();
    let any = !filled && [Some(a), b].into_iter().flatten().any(has_an_edge_twice);
    let changed = edges.iter().filter(|(_, n)| any || **n != 0).map(|(e, _)| *e);
    let changed: Vec<Edge> =
        changed.chain(corners.iter().filter(|(_, n)| **n != 0).map(|(c, _)| (c.0, c.0))).collect();
    if changed.is_empty() {
        return;
    }
    let (first, last) = zooms.into_inner();
    let mark = Marker { feature: &a.feature, first, last, outline: &outline };
    mark.tile(TileId { z: 0, x: 0, y: 0 }, &changed, tiles);
}

fn has_an_edge_twice(drawing: &Drawing) -> bool {
    let Form::Line(line) = &drawing.form else { return false };
    let mut edges: Vec<Edge> = line.windows(2).map(|s| (s[0].min(s[1]), s[0].max(s[1]))).collect();
    edges.sort_unstable();
    edges.windows(2).any(|e| e[0] == e[1])
}

struct Marker<'a> {
    feature: &'a Feature,
    first: u8,
    last: u8,
    /// Around what only one of the two forms fills.
    outline: &'a [Edge],
}

impl Marker<'_> {
    /// `near`: the edges that may touch this tile.
    fn tile(&self, tile: TileId, near: &[Edge], tiles: &mut BTreeSet<TileId>) {
        // a step of the tile's grid more than the buffer, for what is rounded
        let buffer = buffer_of(self.feature, tile.z) + pixels(tile.z, 0.25) as i64 + 1;
        let window = tile.window(buffer);
        let here: Vec<Edge> =
            near.iter().copied().filter(|e| geometry::segment_touches(e.0, e.1, &window)).collect();
        if here.is_empty() {
            if self.inside(tile) {
                self.all_below(tile, tiles);
            }
            return;
        }
        if tile.z >= self.first {
            tiles.insert(tile);
        }
        if tile.z < self.last {
            tile.children().into_iter().for_each(|child| self.tile(child, &here, tiles));
        }
    }

    fn all_below(&self, tile: TileId, tiles: &mut BTreeSet<TileId>) {
        if tile.z >= self.first {
            tiles.insert(tile);
        }
        if tile.z < self.last {
            tile.children().into_iter().for_each(|child| self.all_below(child, tiles));
        }
    }

    fn inside(&self, tile: TileId) -> bool {
        let p = tile.window(0).bounds().min;
        self.outline.iter().fold(false, |inside, (a, b)| inside ^ geometry::crosses(*a, *b, p))
    }
}
