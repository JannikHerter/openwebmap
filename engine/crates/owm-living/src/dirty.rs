//! Which tiles look different after a change. One too many costs a little time, one too few would leave a
//! wrong tile on the map for good: in doubt it is in.

use std::collections::{BTreeMap, BTreeSet};
use std::io;

use crate::apply::Delta;
use crate::cell::World;
use crate::draw::{Drawing, Form, MAX_ZOOM, Reader};
use crate::geometry::{self, Polygon};
use crate::model::{Kind, ObjId, Object, Relation};
use crate::places::{is_area, relation_id, ways_touched};
use crate::tile::{TileId, buffer_of, pixels};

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

/// The tiles that show a difference between two readers, among these objects.
pub fn tiles(
    now: &mut Reader,
    before: &mut Reader,
    objects: &BTreeSet<ObjId>,
) -> io::Result<BTreeSet<TileId>> {
    let mut tiles = BTreeSet::new();
    for id in objects {
        let (mut old, mut new) = (before.draw(*id)?, now.draw(*id)?);
        // what is there on both sides is no change
        old.retain(|d| match new.iter().position(|n| n == d) {
            Some(at) => {
                new.remove(at);
                false
            }
            None => true,
        });
        for drawing in old {
            // the same thing in another shape: only where the shape differs
            let same = |n: &Drawing| n.feature == drawing.feature && n.from_zoom == drawing.from_zoom;
            match new.iter().position(same) {
                Some(at) => mark_between(&drawing, Some(&new.remove(at)), &mut tiles),
                None => mark_between(&drawing, None, &mut tiles),
            }
        }
        new.iter().for_each(|d| mark_between(d, None, &mut tiles));
    }
    Ok(tiles)
}

/// All tiles a drawing is in.
pub fn mark(drawing: &Drawing, tiles: &mut BTreeSet<TileId>) {
    mark_between(drawing, None, tiles);
}

type Edge = (World, World);

/// Marks the tiles where one of two forms of the same feature is and the other isn't.
fn mark_between(a: &Drawing, b: Option<&Drawing>, tiles: &mut BTreeSet<TileId>) {
    // Edges both have are no difference. For areas what is left encloses exactly what one has and the other
    // hasn't, holes and all: a point is inside of it if a line from it crosses it an odd number of times
    let mut count: BTreeMap<Edge, i32> = BTreeMap::new();
    let mut filled = false;
    for (drawing, side) in [Some(a), b].into_iter().zip([1, -1]).filter_map(|(d, s)| Some((d?, s))) {
        let mut add = |from: World, to: World| *count.entry((from, to)).or_default() += side;
        match &drawing.form {
            Form::Point(p) => add(*p, *p),
            Form::Line(line) => {
                line.windows(2).for_each(|s| add(s[0], s[1]));
                // where a line starts and ends counts too: a closed one can start elsewhere
                line.first().into_iter().chain(line.last()).for_each(|p| add(*p, *p));
            }
            Form::Area(area) => {
                filled = true;
                for s in area.iter().flat_map(Polygon::rings).flat_map(|r| r.windows(2)) {
                    // the same edge in the other direction is the same edge
                    add(s[0].min(s[1]), s[0].max(s[1]));
                }
            }
        }
    }
    let odd = |n: i32| if filled { n % 2 != 0 } else { n != 0 };
    let edges: Vec<Edge> = count.into_iter().filter(|(_, n)| odd(*n)).map(|(e, _)| e).collect();
    if edges.is_empty() {
        return;
    }
    let mark = Marker { drawing: a, all: &edges, filled };
    mark.tile(TileId { z: 0, x: 0, y: 0 }, &edges, tiles);
}

struct Marker<'a> {
    drawing: &'a Drawing,
    all: &'a [Edge],
    filled: bool,
}

impl Marker<'_> {
    /// `near`: the edges that may touch this tile.
    fn tile(&self, tile: TileId, near: &[Edge], tiles: &mut BTreeSet<TileId>) {
        // a step of the tile's grid more than the buffer, for what is rounded
        let buffer = buffer_of(&self.drawing.feature, tile.z) + pixels(tile.z, 0.25) as i64 + 1;
        let window = tile.window(buffer);
        let here: Vec<Edge> =
            near.iter().copied().filter(|e| geometry::segment_touches(e.0, e.1, &window)).collect();
        if here.is_empty() {
            if self.filled && self.inside(tile) {
                self.all_below(tile, tiles);
            }
            return;
        }
        if tile.z >= self.drawing.from_zoom {
            tiles.insert(tile);
        }
        if tile.z < self.drawing.feature.max_zoom.min(MAX_ZOOM) {
            tile.children().into_iter().for_each(|child| self.tile(child, &here, tiles));
        }
    }

    fn all_below(&self, tile: TileId, tiles: &mut BTreeSet<TileId>) {
        if tile.z >= self.drawing.from_zoom {
            tiles.insert(tile);
        }
        if tile.z < self.drawing.feature.max_zoom.min(MAX_ZOOM) {
            tile.children().into_iter().for_each(|child| self.all_below(child, tiles));
        }
    }

    fn inside(&self, tile: TileId) -> bool {
        let p = tile.window(0).bounds().min;
        self.all.iter().fold(false, |inside, (a, b)| inside ^ geometry::crosses(*a, *b, p))
    }
}
