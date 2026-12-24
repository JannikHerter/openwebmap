//! How far a change can be felt. Both ways of not computing everything rest on it: after an edit only the objects
//! near it are asked again, and a continent is computed in pieces, each from what lies in and around it.

use crate::evidence::middle;
use crate::geo::{Bounds, Spot, units};
use crate::thing::{Id, Shape, Thing, uses};

/// Metres in which roads and objects with an address are looked for.
pub const NEAR: f64 = 500.0;
/// Metres in which the village or town is looked for.
pub const FAR: f64 = 15_000.0;

impl Bounds {
    /// Everything within `metres`, and a little more: a metre has more units in the north than in the south.
    pub fn wider(self, metres: f64) -> Bounds {
        let more = units(self.min, metres).max(units(self.max, metres));
        let far = |y: u32, up: bool| {
            let y = if up { y.saturating_sub(more as u32) } else { y.saturating_add(more as u32) };
            units(Spot { x: 0, y }, metres)
        };
        let more = more.max(far(self.min.y, true)).max(far(self.max.y, false)) as u32 + 2;
        Bounds {
            min: Spot { x: self.min.x.saturating_sub(more), y: self.min.y.saturating_sub(more) },
            max: Spot { x: self.max.x.saturating_add(more), y: self.max.y.saturating_add(more) },
        }
    }

    pub fn meets(self, other: Bounds) -> bool {
        self.min.x <= other.max.x
            && other.min.x <= self.max.x
            && self.min.y <= other.max.y
            && other.min.y <= self.max.y
    }
}

impl Thing {
    pub fn bounds(&self) -> Option<Bounds> {
        match &self.shape {
            Shape::Point(p) => Some(Bounds { min: *p, max: *p }),
            Shape::Lines(lines) | Shape::Area(lines) => Bounds::of(lines.iter().flatten()),
        }
    }

    /// Where the addresses of other objects can depend on this one: only objects whose bounds meet it. `None`: nobody's.
    ///
    /// After a change ask again: the object itself, and what meets the reach of its old or its new state. For
    /// a piece of the map take as evidence: everything whose reach meets the piece.
    pub fn reach(&self) -> Option<Bounds> {
        let (u, bounds) = (uses(&self.tags), self.bounds()?);
        if u.settlement {
            // a village's distance is the one to its middle, but its outline is asked too
            Some(
                middle(&self.shape)
                    .map_or(bounds, |m| Bounds::of([&m, &bounds.min, &bounds.max]).unwrap_or(bounds)),
            )
            .map(|b| b.wider(FAR))
        } else if u.road || u.witness {
            Some(bounds.wider(NEAR))
        } else if u.area {
            Some(bounds)
        } else {
            None
        }
    }
}

impl crate::thing::Group {
    /// The objects whose address can depend on this relation.
    pub fn members(&self) -> impl Iterator<Item = Id> {
        self.members.iter().map(|m| m.0)
    }
}
