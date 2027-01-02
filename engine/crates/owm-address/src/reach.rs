//! How far a change can be felt. Both ways of not computing everything rest on it: after an edit only the objects
//! near it are asked again, and a continent is computed in pieces, each from what lies in and around it.

use crate::evidence::{centre, is_name};
use crate::geo::{Bounds, Spot, units};
use crate::thing::{Id, Shape, Tags, Thing, uses};

/// Metres in which roads and objects with an address are looked for.
pub const NEAR: f64 = 500.0;
/// Metres from its middle in which a road's houses are asked.
pub const ALONG: f64 = 5_000.0;
/// Metres in which the village or town is looked for.
pub const FAR: f64 = 15_000.0;
/// Metres from a border's middle in which the settlement is looked for that it is the border of. Half of [`FAR`]: two that could be
/// it are never farther apart than one of them reaches.
pub const SEAT: f64 = FAR / 2.0;
/// Metres in which the middle of a city is looked for inside its border: Berlin is 45 km wide.
pub const CITY: f64 = 40_000.0;

impl Bounds {
    /// Everything within `metres`, and a little more: a metre has more units in the north than in the south, and who asks
    /// measures where it is itself.
    pub fn wider(self, metres: f64) -> Bounds {
        let metres = metres * 1.01;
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

    /// What other objects' addresses can depend on: the object with only the tags the rules read. `None`: nothing.
    ///
    /// An edit that leaves this as it was (a shop's opening hours, a village's population) changes no address but the
    /// object's own, whatever [`Thing::reach`] says.
    pub fn evidence(&self) -> Option<Thing> {
        let tags = Tags::new(self.read());
        uses(&self.tags).any().then(|| Thing { id: self.id, tags, shape: self.shape.clone() })
    }

    /// The tags the rules read.
    fn read(&self) -> impl Iterator<Item = (&str, &str)> {
        let u = uses(&self.tags);
        let named = u.area || u.settlement || u.road;
        let read = move |k: &str| {
            (named && (is_name(k) || k == "name:suffix"))
                || k.starts_with("addr:")
                || k.starts_with("ISO3166-1")
                || matches!(k, "place" | "boundary" | "admin_level" | "highway" | "postal_code" | "ref")
        };
        self.tags.iter().filter(move |(k, _)| read(k))
    }

    /// Whether the tags the rules read are the same.
    pub(crate) fn reads_like(&self, other: &Thing) -> bool {
        self.read().eq(other.read())
    }

    /// Where the addresses of other objects can depend on this one: only objects whose bounds meet it. `None`: nobody's.
    ///
    /// After a change ask again: the object itself, and what meets the reach of its old or its new state. For
    /// a piece of the map take as evidence: everything whose reach meets the piece.
    pub fn reach(&self) -> Option<Bounds> {
        let (u, bounds) = (uses(&self.tags), self.bounds()?);
        if u.settlement {
            Some(bounds.wider(if self.tags.get("place") == Some("city") { CITY } else { FAR }))
        } else if u.road || u.witness {
            Some(bounds.wider(NEAR))
        } else if u.area {
            Some(bounds)
        } else {
            None
        }
    }
}

impl Thing {
    /// Where the object's own answer comes from: only things whose reach meets this can change it, however large the object
    /// is. A place is asked about at its middle, a road along its line up to 5 km from the middle, houses between two others
    /// ([`crate::Evidence::houses_along`]) along the whole line.
    pub fn looks_at(&self) -> Option<Bounds> {
        if self.tags.get("addr:interpolation").is_some() {
            return self.bounds();
        }
        let at = centre(self)?;
        let at = Bounds { min: at, max: at };
        if !uses(&self.tags).road || matches!(self.shape, Shape::Point(_)) {
            return Some(at);
        }
        let (road, near) = (self.bounds()?, at.wider(ALONG + 2.0 * NEAR));
        let min = Spot { x: road.min.x.max(near.min.x), y: road.min.y.max(near.min.y) };
        let max = Spot { x: road.max.x.min(near.max.x), y: road.max.y.min(near.max.y) };
        Bounds::of([&at.min, &min, &max])
    }
}

impl crate::thing::Group {
    /// The objects whose address can depend on this relation, and as they are houses, what is near them. A piece needs the
    /// relations with a member among its evidence or among the objects it asks about.
    pub fn members(&self) -> impl Iterator<Item = Id> {
        self.members.iter().map(|m| m.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_the_rules_read_is_evidence() {
        let shop = |tags: &[(&str, &str)]| Thing {
            id: Id::Node(1),
            tags: Tags::new(tags.iter().copied()),
            shape: Shape::Point(Spot { x: 1, y: 1 }),
        };
        let before = shop(&[("shop", "bakery"), ("name", "Alt"), ("addr:street", "Ring")]);
        let renamed = shop(&[("shop", "books"), ("name", "Neu"), ("addr:street", "Ring")]);
        let moved = shop(&[("shop", "bakery"), ("name", "Alt"), ("addr:street", "Markt")]);
        assert_eq!(before.evidence(), renamed.evidence());
        assert_ne!(before.evidence(), moved.evidence());
        assert_eq!(shop(&[("shop", "bakery"), ("name", "Alt")]).evidence(), None);
    }
}
