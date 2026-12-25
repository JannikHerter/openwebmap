// Which relations are read is ported from Nominatim 5.3.3 (https://nominatim.org), lib-lua/themes/nominatim/init.lua,
// licensed under the Apache License, Version 2.0 (see LICENSE-APACHE; Nominatim's README says so, the file doesn't):
// Copyright (C) 2025 by the Nominatim developer community. For a full list of authors see its git log.
//! OSM's objects with their shapes, as the records are made of them.

use std::io;

use owm_address::geo::Spot;
use owm_address::thing::{self, Group, Id, Shape, Thing};
use owm_living::cell::World;
use owm_living::model::{Kind, Node, ObjId, Pos, Relation, Tags, Way};

use crate::extract::{is_ring, is_whole, joined, line, rings};
use crate::postcodes::{is_area, position};
use crate::{middle, tags};

fn spot(p: &Pos) -> Spot {
    let w = World::from(*p);
    Spot { x: w.x, y: w.y }
}

fn spots(lines: &[Vec<Pos>]) -> Vec<Vec<Spot>> {
    lines.iter().map(|l| l.iter().map(spot).collect()).collect()
}

pub fn id_of(o: ObjId) -> Id {
    match o.kind {
        Kind::Node => Id::Node(o.id),
        Kind::Way => Id::Way(o.id),
        Kind::Relation => Id::Relation(o.id),
    }
}

/// An object with its shape: a node has one line with one position.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Raw {
    pub id: ObjId,
    pub tags: Tags,
    pub lines: Vec<Vec<Pos>>,
    pub area: bool,
}

impl Raw {
    pub fn of_node(n: &Node) -> Raw {
        let id = ObjId { kind: Kind::Node, id: n.id };
        Raw { id, tags: n.tags.clone(), lines: vec![vec![n.pos]], area: false }
    }

    pub fn of_way(w: &Way) -> Option<Raw> {
        let line = line(w).filter(|_| !w.tags.is_empty())?;
        let area = is_ring(w, &line);
        Some(Raw { id: ObjId { kind: Kind::Way, id: w.id }, tags: w.tags.clone(), lines: vec![line], area })
    }

    /// `way`: gives a way by its id.
    pub fn of_relation(
        r: &Relation,
        mut way: impl FnMut(i64) -> io::Result<Option<Way>>,
    ) -> io::Result<Option<Raw>> {
        let Some(kind @ ("multipolygon" | "boundary" | "waterway")) = r.tags.get("type") else {
            return Ok(None);
        };
        let (mut lines, mut whole) = (vec![], true);
        for member in r.members.iter().filter(|m| m.object.kind == Kind::Way) {
            let way = way(member.object.id)?;
            whole &= way.as_ref().is_some_and(is_whole);
            lines.extend(way.as_ref().and_then(line));
        }
        let rings = if kind == "waterway" || !whole { None } else { rings(lines.clone()) };
        let (lines, area) = match rings {
            Some(rings) => (rings, true),
            None if lines.is_empty() => return Ok(None),
            None => (joined(lines), false),
        };
        let id = ObjId { kind: Kind::Relation, id: r.id };
        Ok(Some(Raw { id, tags: r.tags.clone(), lines, area }))
    }

    /// `None` if it is of no use, neither for a record nor for others' addresses.
    pub fn object(&self) -> Option<Object> {
        let (way, relation) = (self.id.kind == Kind::Way, self.id.kind == Kind::Relation);
        let tags::Found { admin_level, mut rows, .. } = tags::read(self.tags.iter(), way, relation);
        // an open way is only a piece of a border, the border is the relation; a closed one can be a whole park
        rows.retain(|r| relation || self.area || r.key != "boundary");
        let tags = thing::Tags::new(self.tags.iter());
        if rows.is_empty() && !thing::uses(&tags).any() && !has_houses(&tags) {
            return None;
        }
        // "Blankenburg (Harz)" is on the map in two tags; people search for both together
        if let Some(full) = tags.full_name() {
            rows.iter_mut().filter(|r| r.is_place()).for_each(|row| row.also_called(&full));
        }
        let lines = &self.lines;
        let bounds = middle::bounds(lines)?;
        let center = if self.area { middle::of_area(lines)? } else { middle::of_lines(lines)? };
        Some(Object { thing: self.shaped(tags)?, center, bounds, admin_level, rows })
    }

    /// Only what others' addresses can depend on, if they do.
    pub fn evidence(&self) -> Option<Thing> {
        let tags = thing::Tags::new(self.tags.iter());
        if thing::uses(&tags).any() { self.shaped(tags) } else { None }
    }

    fn shaped(&self, tags: thing::Tags) -> Option<Thing> {
        let (lines, id) = (&self.lines, id_of(self.id));
        let shape = match id {
            Id::Node(_) => Shape::Point(spot(lines.first()?.first()?)),
            _ if self.area => Shape::Area(spots(lines)),
            _ => Shape::Lines(spots(lines)),
        };
        Some(Thing { id, tags, shape }.settle())
    }
}

/// An object with all that is asked and written about it.
#[derive(PartialEq)]
pub struct Object {
    pub thing: Thing,
    pub center: Pos,
    pub bounds: (Pos, Pos),
    pub admin_level: i16,
    pub rows: Vec<tags::Row>,
}

impl Object {
    /// A house that is on the map only as a number on a line between two others.
    pub fn between(thing: Thing, at: Spot) -> Object {
        let tags::Found { admin_level, rows, .. } = tags::read(thing.tags.iter(), false, false);
        let center = position(at);
        Object { thing, center, bounds: (center, center), admin_level, rows }
    }

    /// Whether anything is written about it: a record of its own, of houses along it, or that its postcode exists.
    pub fn is_asked(&self) -> bool {
        let tags = &self.thing.tags;
        !self.rows.is_empty() || tags.get("addr:postcode").is_some() || is_area(tags) || has_houses(tags)
    }
}

/// Whether it is a line from one house to another, with more houses between them.
fn has_houses(tags: &thing::Tags) -> bool {
    tags.get("addr:interpolation").is_some()
}

/// What a relation says about its members, if it is about a street.
pub fn group(r: &Relation) -> Option<Group> {
    matches!(r.tags.get("type"), Some("associatedStreet" | "street")).then(|| Group {
        id: Id::Relation(r.id),
        tags: thing::Tags::new(r.tags.iter()),
        members: r.members.iter().map(|m| (id_of(m.object), m.role.as_str().into())).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_in_two_tags_can_be_searched_for_as_one() {
        let alt = |tags: &[(&str, &str)]| {
            let raw = Raw {
                id: ObjId { kind: Kind::Node, id: 1 },
                tags: Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()),
                lines: vec![vec![Pos { lon: 0, lat: 0 }]],
                area: false,
            };
            raw.object().unwrap().rows[0].name.get("alt_name").cloned()
        };
        let town = [("place", "town"), ("name", "Blankenburg"), ("name:suffix", "(Harz)")];
        assert_eq!(alt(&town).unwrap(), "Blankenburg (Harz)");
        let other = [&town[..], &[("alt_name", "Blankenburg am Harz")]].concat();
        assert_eq!(alt(&other).unwrap(), "Blankenburg am Harz;Blankenburg (Harz)");
        let same = [&town[..], &[("alt_name", "Blankenburg (Harz)")]].concat();
        assert_eq!(alt(&same).unwrap(), "Blankenburg (Harz)");
        assert_eq!(alt(&[("shop", "bakery"), ("name", "Krone"), ("name:suffix", "am Markt")]), None);
    }

    #[test]
    fn a_closed_way_with_a_boundary_is_an_area_an_open_one_a_piece() {
        let of = |area| {
            let tags = [("boundary", "protected_area"), ("name", "Old Quarters"), ("tourism", "attraction")];
            let pos = |lon, lat| Pos { lon, lat };
            Raw {
                id: ObjId { kind: Kind::Way, id: 1 },
                tags: Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()),
                lines: vec![vec![pos(0, 0), pos(9000, 0), pos(9000, 9000), pos(0, 0)]],
                area,
            }
        };
        assert_eq!(of(true).object().unwrap().rows.len(), 1);
        assert!(of(false).object().is_none_or(|o| o.rows.is_empty()));
    }
}
