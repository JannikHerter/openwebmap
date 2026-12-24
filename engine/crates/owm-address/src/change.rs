//! Where a change to the map can be felt. [`Thing::reach`] says it for an object alone; for a border that is all that is
//! in it. Mostly only a piece of its outline has moved, and then only the strip between the old and the new line counts.
//!
//! What an answer reads of a border, besides its tags:
//! - whether the object is in it: felt in the strip;
//! - whether a house or a settlement near the object is in it: felt within the reach of those that are in the strip;
//! - its middle, for finding the settlement it is the border of (`seat` and `same_as` of the places with its name).
//!
//! And of a settlement drawn as an area: whether the object is in it, and its middle.

use crate::evidence::centre;
use crate::geo::{Bounds, Outline, Spot};
use crate::reach::{FAR, NEAR};
use crate::thing::{Shape, Thing, uses};

/// The strip is given in boxes of about 800 m in Europe, or of a 64th of its length if that is more.
const SMALL: u32 = 1 << 17;

/// What was added to an area or taken from it.
struct Strip {
    /// The edges that only one of the two outlines has: they are the outline of what is in only one of the two areas.
    outline: Outline,
    boxes: Vec<Bounds>,
}

/// The strip between two states of an object, if nothing but the outline of an area has changed.
fn strip(old: &Thing, new: &Thing) -> Option<Strip> {
    let u = uses(&new.tags);
    let (Shape::Area(before), Shape::Area(after)) = (&old.shape, &new.shape) else { return None };
    if !(u.area || u.settlement) || u.road || u.witness || !old.reads_like(new) {
        return None;
    }
    let ends = |w: &[Spot]| if w[0] < w[1] { [w[0], w[1]] } else { [w[1], w[0]] };
    let mut edges: Vec<[Spot; 2]> =
        before.iter().chain(after).flat_map(|r| r.windows(2)).map(ends).filter(|e| e[0] != e[1]).collect();
    edges.sort_unstable();
    let edges: Vec<Vec<Spot>> = edges
        .chunk_by(|a, b| a == b)
        .filter(|same| same.len() % 2 == 1)
        .map(|same| same[0].to_vec())
        .collect();
    let outline = Outline::new(&edges);
    let mut boxes = Vec::new();
    if let Some(all) = Bounds::of(edges.iter().flatten()) {
        let small = SMALL.max(all.size() / 64);
        divide(all, &edges.iter().collect::<Vec<_>>(), &outline, small, &mut boxes);
    }
    Some(Strip { outline, boxes })
}

/// Halves a box until its pieces are small, or no edge runs through them; keeps those with a part of the strip.
fn divide(all: Bounds, edges: &[&Vec<Spot>], outline: &Outline, small: u32, boxes: &mut Vec<Bounds>) {
    let here: Vec<&Vec<Spot>> = edges.iter().filter(|e| all.touches(e[0], e[1])).copied().collect();
    if here.is_empty() {
        boxes.extend(outline.has(all.min).then_some(all));
    } else if all.size() <= small {
        boxes.push(all);
    } else {
        let Bounds { min, max } = all;
        let (mut first, mut second) = (all, all);
        if max.x - min.x >= max.y - min.y {
            first.max.x = min.x.midpoint(max.x);
            second.min.x = first.max.x + 1;
        } else {
            first.max.y = min.y.midpoint(max.y);
            second.min.y = first.max.y + 1;
        }
        divide(first, &here, outline, small, boxes);
        divide(second, &here, outline, small, boxes);
    }
}

/// Where [`felt`] has to know what is there: it wants all evidence whose bounds meet one of these boxes. More does no harm.
pub fn changed(old: Option<&Thing>, new: Option<&Thing>) -> Vec<Bounds> {
    old.zip(new).and_then(|(old, new)| strip(old, new)).map_or(Vec::new(), |s| s.boxes)
}

/// Where the answers of other objects can differ after `old` became `new`: those whose [`Thing::looks_at`] meets one of
/// these boxes. The object itself has to be asked again too.
///
/// `there` is what lies where the outline has [`changed`]. If more than one object changes at a time: for all of them as it was
/// before, or for all as it is after.
pub fn felt<'a>(
    old: Option<&Thing>,
    new: Option<&Thing>,
    there: impl IntoIterator<Item = &'a Thing>,
) -> Vec<Bounds> {
    let everywhere = || [old, new].into_iter().flatten().filter_map(Thing::reach).collect();
    let Some((old, new)) = old.zip(new) else { return everywhere() };
    let Some(strip) = strip(old, new) else {
        return if old.evidence() == new.evidence() { Vec::new() } else { everywhere() };
    };
    let (Some(was), Some(is)) = (centre(old), centre(new)) else { return everywhere() };
    let moved = was != is;
    if moved && uses(&new.tags).settlement {
        // the village next to it may now be the nearer one
        return everywhere();
    }
    // (100 m more, and most houses in the strip are in a box with all of their reach)
    let mut felt: Vec<Bounds> = strip.boxes.iter().map(|b| b.wider(NEAR + 100.0)).collect();
    // only what is in a border itself asks whether a house or a settlement near it is in there too
    let whole = [old, new].into_iter().filter_map(Thing::bounds).reduce(Bounds::and);
    let within = |b: Bounds| whole.and_then(|w| w.common(b));
    let asked_about = |t: &Thing| uses(&new.tags).area && (uses(&t.tags).witness || uses(&t.tags).settlement);
    for t in there {
        if asked_about(t) && centre(t).is_some_and(|m| strip.outline.has(m)) {
            let reach = t.reach().and_then(within);
            felt.extend(reach.filter(|r| !felt.iter().any(|f| f.and(*r) == *f)));
        }
    }
    if moved {
        // its settlement is within `SEAT`, a smaller border with the same settlement within `SEAT` of that
        felt.extend([was, is].into_iter().filter_map(|m| within(Bounds { min: m, max: m }.wider(FAR))));
    }
    felt
}
