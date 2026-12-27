// Which relations are read is ported from Nominatim 5.3.3 (https://nominatim.org), lib-lua/themes/nominatim/init.lua,
// licensed under the Apache License, Version 2.0 (see LICENSE-APACHE; Nominatim's README says so, the file doesn't):
// Copyright (C) 2025 by the Nominatim developer community. For a full list of authors see its git log.
//! OSM's objects with their shapes, as the records are made of them.

use std::collections::HashSet;
use std::io;

use owm_address::geo::{Spot, inside};
use owm_address::thing::{self, Group, Id, Shape, Thing};
use owm_living::cell::World;
use owm_living::model::{Kind, Node, ObjId, Pos, Relation, Tags, Way};

use crate::extract::{is_ring, is_whole, joined, line, rings, whole_rings};
use crate::postcodes::{is_area, position};
use crate::{middle, tags};

fn spot(p: &Pos) -> Spot {
    let w = World::from(*p);
    Spot { x: w.x, y: w.y }
}

fn spots(lines: &[Vec<Pos>]) -> Vec<Vec<Spot>> {
    lines.iter().map(|l| l.iter().map(spot).collect()).collect()
}

/// The rings of an area that lacks some of its lines. No extract of Europe has all of France's border: some of it is on
/// other continents. But the mainland is an area. A hole counts only with what is around it, else it would be the area.
/// `broken`: the points that are there of holes' lines that aren't whole.
fn rings_there(outer: Vec<Vec<Pos>>, holes: Vec<Vec<Pos>>, broken: Vec<Vec<Pos>>) -> Option<Vec<Vec<Pos>>> {
    let (mut all, _) = whole_rings(outer);
    let (holes, mut open) = whole_rings(holes);
    open.extend(broken);
    let (parts, taken) = (spots(&all), spots(&holes));
    let points_in = |ring: &Vec<Spot>, points: &[Pos]| {
        points.iter().filter(|p| inside(std::slice::from_ref(ring), spot(p))).count()
    };
    // who knows what an open hole takes away: rather no area than a neighbour's places in it
    if open.iter().any(|line| parts.iter().any(|part| 2 * points_in(part, line) >= line.len())) {
        return None;
    }
    // A hole takes something away only where the area is: in one part more than in other holes. So one in an island that
    // is in a hole counts with the island, and doesn't without it. (Most points, as one can touch the border. The last is
    // the first again.)
    let is_in = |hole: &[Pos], ring| 2 * points_in(ring, &hole[1..]) > hole.len() - 1;
    let counts = |n: usize| {
        let others = taken.iter().enumerate().filter(|(other, _)| *other != n);
        let around = others.filter(|(_, ring)| is_in(&holes[n], ring)).count();
        parts.iter().filter(|part| is_in(&holes[n], part)).count() > around
    };
    let counted: Vec<_> = (0..holes.len()).filter(|&n| counts(n)).collect();
    all.extend(counted.into_iter().map(|n| holes[n].clone()));
    (!all.is_empty()).then_some(all)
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
        // what is whole, the holes apart
        let (mut lines, mut missing) = (vec![], false);
        let (mut outer, mut holes, mut broken, mut seen) = (vec![], vec![], vec![], HashSet::new());
        for member in r.members.iter().filter(|m| m.object.kind == Kind::Way) {
            let way = way(member.object.id)?;
            let whole = way.as_ref().is_some_and(is_whole);
            missing |= !whole;
            let there = way.iter().flat_map(|w| &w.nodes).filter_map(|n| n.1).collect::<Vec<_>>();
            // (a line that is listed twice would be a way there and back: a ring with nothing in it)
            let first = seen.insert(member.object.id);
            let hole = member.role == "inner";
            if first && hole && !whole && !there.is_empty() {
                broken.push(there);
            }
            let Some(line) = way.as_ref().and_then(line) else { continue };
            if first && whole {
                if hole { &mut holes } else { &mut outer }.push(line.clone());
            }
            lines.push(line);
        }
        let rings = match kind {
            "waterway" => None,
            _ if missing => rings_there(outer, holes, broken),
            _ => rings(lines.clone()),
        };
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
    use owm_living::model::Member;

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

    /// The longitude of a point that isn't in the file.
    const UNKNOWN: i32 = i32::MAX;

    /// Whether each place is in a border of these lines, one of which (0) isn't there. A letter before the points: `i` for a hole.
    fn has(lines: &[(char, &[(i32, i32)])], places: &[(i32, i32)]) -> Vec<bool> {
        has_with(lines, &[], places)
    }

    /// The same if the border lists some of the lines (from 1 on) twice.
    fn has_with(lines: &[(char, &[(i32, i32)])], twice: &[usize], places: &[(i32, i32)]) -> Vec<bool> {
        let way = |id: i64| {
            let (_, points) = lines.get(id as usize - 1)?;
            let known = |&(lon, lat): &(i32, i32)| (lon != UNKNOWN).then_some(Pos { lon, lat });
            let nodes = points.iter().map(|p| (0, known(p))).collect();
            Some(Way { id, version: 1, tags: Tags::default(), nodes })
        };
        let role = |id: usize| if id > 0 && lines[id - 1].0 == 'i' { "inner" } else { "outer" };
        let member = |id| Member { object: ObjId { kind: Kind::Way, id: id as i64 }, role: role(id).into() };
        let tags = [("type", "boundary"), ("boundary", "administrative"), ("admin_level", "2")];
        let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
        let members: Vec<Member> = (0..=lines.len()).chain(twice.iter().copied()).map(member).collect();
        let answers = |members: Vec<Member>| {
            let border = Relation { id: 1, version: 1, tags: tags.clone(), members };
            let raw =
                Raw::of_relation(&border, |id| Ok(if id > 0 { way(id) } else { None })).unwrap().unwrap();
            let rings = spots(&raw.lines);
            let at = |&(lon, lat): &(i32, i32)| raw.area && inside(&rings, spot(&Pos { lon, lat }));
            places.iter().map(at).collect::<Vec<bool>>()
        };
        let (all, turned) = (answers(members.clone()), answers(members.into_iter().rev().collect()));
        assert_eq!(all, turned, "the order of the lines says nothing");
        all
    }

    const LAND: [(char, &[(i32, i32)]); 2] =
        [('o', &[(0, 0), (9000, 0), (9000, 9000)]), ('o', &[(9000, 9000), (0, 9000), (0, 0)])];

    fn square<const N: i32>() -> [(i32, i32); 5] {
        let (a, b) = (N, 9000 - N);
        [(a, a), (b, a), (b, b), (a, b), (a, a)]
    }

    #[test]
    fn a_border_that_lacks_lines_is_the_area_of_its_whole_rings() {
        // a mainland of two lines with a hole, an island, and one line of an island that isn't there otherwise
        let hole = ('i', &[(3000, 3000), (4000, 3000), (4000, 4000), (3000, 3000)][..]);
        let island = ('o', &[(20000, 0), (21000, 0), (21000, 1000), (20000, 0)][..]);
        let piece = ('o', &[(50000, 0), (51000, 0)][..]);
        let places = [(1000, 5000), (3700, 3300), (20800, 300), (50500, 10)];
        assert_eq!(has(&[LAND[0], LAND[1], hole, island, piece], &places), [true, false, true, false]);
        assert_eq!(
            has(&[LAND[0], hole, island, piece], &places),
            [false, false, true, false],
            "a hole alone"
        );
        assert_eq!(has(&[LAND[0], hole, piece], &places), [false; 4]);
    }

    #[test]
    fn an_open_hole_says_that_nothing_is_known() {
        // half of an enclave's border: what is in it would be in the wrong country
        let half = ('i', &[(3000, 3000), (4000, 3000), (4000, 4000)][..]);
        assert_eq!(has(&[LAND[0], LAND[1], half], &[(1000, 5000), (3700, 3300)]), [false; 2]);
        assert_eq!(
            has_with(&[LAND[0], LAND[1], half], &[3], &[(1000, 5000), (3700, 3300)]),
            [false; 2],
            "listed twice"
        );
        // on another continent it doesn't matter
        let far = ('i', &[(53000, 3000), (54000, 3000), (54000, 4000)][..]);
        assert_eq!(has(&[LAND[0], LAND[1], far], &[(1000, 5000), (3700, 3300)]), [true; 2]);
        // one known point is enough to know that there is one
        let point = ('i', &[(3000, 3000), (UNKNOWN, 0), (UNKNOWN, 0), (3000, 3000)][..]);
        assert_eq!(has(&[LAND[0], LAND[1], point], &[(1000, 5000)]), [false]);
        let nowhere = ('i', &[(UNKNOWN, 0), (UNKNOWN, 0)][..]);
        assert_eq!(has(&[LAND[0], LAND[1], nowhere], &[(1000, 5000)]), [true]);
    }

    #[test]
    fn a_line_between_two_rings_takes_nothing_else_away() {
        let (a, b) =
            (('o', &[(0, 0), (9, 0), (9, 9), (0, 0)][..]), ('o', &[(90, 0), (99, 0), (99, 9), (90, 0)][..]));
        let between = ('o', &[(0, 0), (90, 0)][..]);
        let island = [('o', &[(200, 0), (290, 0), (290, 90)][..]), ('o', &[(290, 90), (200, 0)][..])];
        assert_eq!(has(&[a, between, b, island[0], island[1]], &[(8, 4), (98, 4), (280, 40)]), [true; 3]);
        // a mainland that hangs on another ring by a line: the island stays
        let hanging = [
            ('o', &[(0, 0), (90, 0)][..]),
            ('o', &[(90, 0), (99, 0), (99, 9)][..]),
            ('o', &[(99, 9), (90, 0)][..]),
        ];
        assert!(has(&[a, hanging[0], hanging[1], hanging[2], island[0], island[1]], &[(280, 40)])[0]);
    }

    #[test]
    fn a_hole_in_a_part_within_a_hole_stays_one() {
        let (one, two, three) = (square::<1000>(), square::<2000>(), square::<3000>());
        let lines = [LAND[0], LAND[1], ('i', &one[..]), ('o', &two[..]), ('i', &three[..])];
        let places = [(500, 4500), (1500, 4500), (2500, 4500), (4500, 4500)];
        assert_eq!(has(&lines, &places), [true, false, true, false]);
        // and if that part is open, its hole doesn't become land
        let lines = [LAND[0], LAND[1], ('i', &one[..]), ('o', &two[..3]), ('i', &three[..])];
        assert_eq!(has(&lines, &places), [true, false, false, false]);
    }

    #[test]
    fn a_hole_that_touches_the_border_is_one() {
        let hole = [
            ('i', &[(9000, 5000), (6000, 3000)][..]),
            ('i', &[(6000, 3000), (6000, 7000), (9000, 5000)][..]),
        ];
        assert_eq!(has(&[LAND[0], LAND[1], hole[0], hole[1]], &[(1000, 5000), (7000, 5000)]), [true, false]);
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
