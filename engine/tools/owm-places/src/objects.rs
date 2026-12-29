// Which relations are read is ported from Nominatim 5.3.3 (https://nominatim.org), lib-lua/themes/nominatim/init.lua,
// licensed under the Apache License, Version 2.0 (see LICENSE-APACHE; Nominatim's README says so, the file doesn't):
// Copyright (C) 2025 by the Nominatim developer community. For a full list of authors see its git log.
//! OSM's objects with their shapes, as the records are made of them.

use std::cmp::Reverse;
use std::collections::HashSet;
use std::io;

use owm_address::geo::{Bounds, Outline, Spot};
use owm_address::thing::{self, Group, Id, Shape, Thing};
use owm_living::cell::World;
use owm_living::model::{Kind, Node, ObjId, Pos, Relation, Tags, Way};

use crate::extract::{is_ring, is_whole, joined, line, rings, rings_over_gaps, whole_rings};
use crate::postcodes::{is_area, position};
use crate::{middle, tags};

pub fn spot(p: &Pos) -> Spot {
    let w = World::from(*p);
    Spot { x: w.x, y: w.y }
}

fn spots(lines: &[Vec<Pos>]) -> Vec<Vec<Spot>> {
    lines.iter().map(|l| l.iter().map(spot).collect()).collect()
}

/// One ring of an area: a part of it, or a hole.
struct Ring {
    line: Vec<Pos>,
    hole: bool,
    spots: Vec<Spot>,
    outline: Outline,
    bounds: Bounds,
}

impl Ring {
    fn new(line: Vec<Pos>, hole: bool) -> Option<Ring> {
        let spots: Vec<Spot> = line.iter().map(spot).collect();
        let outline = Outline::new(std::slice::from_ref(&spots));
        Some(Ring { bounds: Bounds::of(&spots)?, line, hole, spots, outline })
    }

    fn has(&self, p: Spot) -> bool {
        self.bounds.has(p) && self.outline.has(p)
    }

    /// Whether most of these points are in it. Not all: something in it can touch it.
    fn has_most(&self, points: &[Spot]) -> bool {
        2 * points.iter().filter(|p| self.has(**p)).count() > points.len()
    }

    fn is_on_line(&self, p: Spot) -> bool {
        let d = |a: u32, b: u32| i128::from(a) - i128::from(b);
        let on = |a: Spot, b: Spot| {
            Bounds::of([&a, &b]).is_some_and(|line| line.has(p))
                && d(b.x, a.x) * d(p.y, a.y) == d(b.y, a.y) * d(p.x, a.x)
        };
        self.bounds.has(p) && self.spots.windows(2).any(|w| on(w[0], w[1]))
    }

    /// Whether a line without its other lines is in it: any point is enough, also one on its own line.
    fn touches(&self, line: &[Spot]) -> bool {
        line.iter().any(|p| self.has(*p)) || line.iter().any(|p| self.is_on_line(*p))
    }

    /// Whether such a line is surely in it, and not next to it.
    fn surely_has(&self, line: &[Spot]) -> bool {
        self.has_most(line) && line.iter().any(|p| self.has(*p) && !self.is_on_line(*p))
    }
}

/// Those that change something, of rings from the largest to the smallest: a hole where there is land, a part where there
/// is none. A hole in an island that is in a hole counts with the island, and changes nothing without it.
fn that_count<'a>(rings: impl Iterator<Item = &'a Ring>) -> Vec<&'a Ring> {
    let mut all: Vec<&Ring> = vec![];
    for ring in rings {
        // (the last point is the first again)
        let around = all.iter().filter(|other| other.has_most(&ring.spots[1..])).count();
        if ring.hole == (around % 2 == 1) {
            all.push(ring);
        }
    }
    all
}

/// The rings of an area that lacks some of its lines. No extract of Europe has all of France's border: some of it is on
/// other continents. But the mainland is an area.
/// `broken`: the points that are there of holes' lines that aren't whole.
fn rings_there(outer: Vec<Vec<Pos>>, holes: Vec<Vec<Pos>>, broken: Vec<Vec<Pos>>) -> Option<Vec<Vec<Pos>>> {
    let (parts, _) = whole_rings(outer);
    let (holes, mut open) = whole_rings(holes);
    open.extend(broken);
    let all =
        parts.into_iter().map(|l| Ring::new(l, false)).chain(holes.into_iter().map(|l| Ring::new(l, true)));
    let mut all: Vec<Ring> = all.flatten().collect();
    all.sort_by_cached_key(|r| (Reverse(middle::size(&r.line)), r.hole));
    // Who knows what an open hole takes away from the part it is in: rather no area than a neighbour's places in it. A part
    // around that isn't concerned if the open one is in another of its holes: it is about an island there.
    let open = spots(&open);
    let unknown = |part: &Ring| {
        let holes = || all.iter().filter(|h| h.hole && part.has_most(&h.spots[1..]));
        open.iter().any(|line| part.touches(line) && !holes().any(|h| h.surely_has(line)))
    };
    let known = all.iter().filter(|r| r.hole || !unknown(r));
    let rings: Vec<_> = that_count(known).into_iter().map(|r| r.line.clone()).collect();
    (!rings.is_empty()).then_some(rings)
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
        let ways = || r.members.iter().filter(|m| m.object.kind == Kind::Way);
        // (whatever else it is listed as)
        let inner: HashSet<i64> = ways().filter(|m| m.role == "inner").map(|m| m.object.id).collect();
        for member in ways() {
            let way = way(member.object.id)?;
            let whole = way.as_ref().is_some_and(is_whole);
            missing |= !whole;
            let there = way.iter().flat_map(|w| &w.nodes).filter_map(|n| n.1).collect::<Vec<_>>();
            // (a line that is listed twice would be a way there and back: a ring with nothing in it)
            let first = seen.insert(member.object.id);
            let hole = inner.contains(&member.object.id);
            if first && hole && !whole && !there.is_empty() {
                broken.push(there);
            }
            let Some(line) = way.as_ref().and_then(line) else { continue };
            if first && whole {
                if hole { &mut holes } else { &mut outer }.push(line.clone());
            }
            // (a hole that is listed twice is no hole in a hole, but two areas can have an open line between them)
            if first || line.first() != line.last() {
                lines.push(line);
            }
        }
        let rings = match kind {
            "waterway" => None,
            _ if missing => rings_there(outer, holes, broken),
            // (each line once; listed twice, a line can be the border between two areas, or only a mistake)
            _ => rings([outer.clone(), holes.clone()].concat())
                .or_else(|| r.tags.has("boundary").then(|| rings_over_gaps(outer, holes)).flatten())
                .or_else(|| rings(lines.clone())),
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

    /// Whether anything is written about it: a record of its own, of houses along it, or that it has a postcode. It can have
    /// one without a tag that says it, from the area it is in (`postcodes::stated`).
    pub fn is_asked(&self) -> bool {
        let tags = &self.thing.tags;
        !self.rows.is_empty() || thing::uses(tags).witness || is_area(tags) || has_houses(tags)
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
    use owm_address::geo::inside;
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

    /// Whether each place is in a border of these lines, one of which (0) isn't there. A letter before the points: `i` for a hole,
    /// `b` for a line that is one only where it is listed again.
    fn has(lines: &[(char, &[(i32, i32)])], places: &[(i32, i32)]) -> Vec<bool> {
        has_with(lines, &[], places)
    }

    /// The same if the border lists some of the lines (from 1 on) twice.
    fn has_with(lines: &[(char, &[(i32, i32)])], twice: &[usize], places: &[(i32, i32)]) -> Vec<bool> {
        has_of(lines, (0..=lines.len()).chain(twice.iter().copied()), places)
    }

    /// The same for a border that lists these of the lines.
    fn has_of(
        lines: &[(char, &[(i32, i32)])],
        listed: impl Iterator<Item = usize>,
        places: &[(i32, i32)],
    ) -> Vec<bool> {
        let way = |id: i64| {
            let (_, points) = lines.get(id as usize - 1)?;
            let known = |&(lon, lat): &(i32, i32)| (lon != UNKNOWN).then_some(Pos { lon, lat });
            let nodes = points.iter().map(|p| (0, known(p))).collect();
            Some(Way { id, version: 1, tags: Tags::default(), nodes })
        };
        let role = |id: usize| if id > 0 && lines[id - 1].0 == 'i' { "inner" } else { "outer" };
        let again = |id: usize| if id > 0 && lines[id - 1].0 == 'b' { "inner" } else { role(id) };
        let mut seen = HashSet::new();
        let mut member = |id: usize| {
            let role = if seen.insert(id) { role(id) } else { again(id) };
            Member { object: ObjId { kind: Kind::Way, id: id as i64 }, role: role.into() }
        };
        let tags = [("type", "boundary"), ("boundary", "administrative"), ("admin_level", "2")];
        let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
        let members: Vec<Member> = listed.map(&mut member).collect();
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
    fn a_small_gap_is_closed_only_if_all_lines_are_there() {
        let of = |kind: &str, ids: &[i64], gap: i32| {
            let way = |id: i64| {
                let points = match id {
                    1 => vec![(0, 0), (9000, 0), (9000, 9000)],
                    2 => vec![(9000, 9000 - gap), (0, 9000), (0, 0)],
                    _ => return None,
                };
                let nodes = points.into_iter().map(|(lon, lat)| (0, Some(Pos { lon, lat }))).collect();
                Some(Way { id, version: 1, tags: Tags::default(), nodes })
            };
            let tags = [("type", "multipolygon"), (kind, "administrative")];
            let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
            let member = |&id: &i64| Member { object: ObjId { kind: Kind::Way, id }, role: "outer".into() };
            let border = Relation { id: 1, version: 1, tags, members: ids.iter().map(member).collect() };
            Raw::of_relation(&border, |id| Ok(way(id))).unwrap().unwrap().area
        };
        let with = |ids: &[i64], gap: i32| of("boundary", ids, gap);
        assert!(with(&[1, 2], 0));
        assert!(with(&[1, 2], 90));
        assert!(!with(&[1, 2], 4000), "too wide");
        assert!(!with(&[1, 2, 3], 90), "the extract ends here: what lies behind the gap?");
        assert!(of("natural", &[1, 2], 0) && !of("natural", &[1, 2], 90), "only measured for borders");
    }

    #[test]
    fn a_gap_in_a_border_says_nothing_else_about_its_holes() {
        // all lines are there, and one side of the land has a gap of 200
        let land = ('o', &[(9000, 4600), (9000, 9000), (0, 9000), (0, 0), (9000, 0), (9000, 4400)][..]);
        let hole = ('i', &[(3000, 3000), (4000, 3000), (4000, 4000), (3000, 4000), (3000, 3000)][..]);
        let places = [(1000, 5000), (3500, 3500), (8950, 4500), (9100, 4500)];
        assert_eq!(has_of(&[land, hole], [1, 2].into_iter(), &places), [true, false, true, false]);
        assert_eq!(
            has_of(&[land, hole], [1, 2, 2].into_iter(), &places),
            [true, false, true, false],
            "a hole that is listed twice is one"
        );
        let whole = ('o', &square::<0>()[..]);
        assert_eq!(has_of(&[whole, hole], [1, 2, 2].into_iter(), &places[..2]), [true, false]);
        let open = ('i', &[(3000, 3000), (4000, 3000), (4000, 4000), (3000, 4000), (3000, 3100)][..]);
        assert_eq!(has_of(&[whole, open], [1, 2].into_iter(), &places[..2]), [true, false]);
        assert_eq!(
            has_of(&[whole, open], [1, 2, 2].into_iter(), &places[..2]),
            [true, false],
            "not there and back"
        );
        // one side of a hole that begins where the land has its gap: it isn't the missing piece of the land
        let side = ('i', &[(8900, 4600), (8900, 4400)][..]);
        assert_eq!(has_of(&[land, side], [1, 2].into_iter(), &places), [false; 4]);
        let side = ('b', side.1);
        assert_eq!(has_of(&[land, side], [1, 2, 2].into_iter(), &places), [false; 4]);
    }

    #[test]
    fn two_areas_can_list_the_line_between_them_twice() {
        let lines = [
            ('o', &[(1000, 0), (0, 0), (0, 1000), (1000, 1000)][..]),
            ('o', &[(1000, 0), (1000, 1000)][..]),
            ('o', &[(1000, 0), (2000, 0), (2000, 1000), (1000, 1000)][..]),
        ];
        let places = [(500, 400), (1500, 400), (2500, 400)];
        assert_eq!(has_of(&lines, [1, 2, 3, 2].into_iter(), &places), [true, true, false]);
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
        let island = ('o', &[(20000, 0), (29000, 0), (29000, 9000), (20000, 9000), (20000, 0)][..]);
        let places = [(1000, 5000), (3700, 3300), (24000, 4500)];
        assert_eq!(
            has(&[LAND[0], LAND[1], half, island], &places),
            [false, false, true],
            "the island is known"
        );
        // on another continent it doesn't matter
        let far = ('i', &[(53000, 3000), (54000, 3000), (54000, 4000)][..]);
        assert_eq!(has(&[LAND[0], LAND[1], far], &[(1000, 5000), (3700, 3300)]), [true; 2]);
        // one known point is enough to know that there is one
        let point = ('i', &[(3000, 3000), (UNKNOWN, 0), (UNKNOWN, 0), (3000, 3000)][..]);
        assert_eq!(has(&[LAND[0], LAND[1], point], &[(1000, 5000)]), [false]);
        let edge = ('i', &[(9000, 5000), (UNKNOWN, 0), (UNKNOWN, 0), (9000, 5000)][..]);
        assert_eq!(has(&[LAND[0], LAND[1], edge], &[(7000, 5000)]), [false]);
        // that is on the line of another hole
        let other = ('i', &[(4000, 4000), (6000, 4000), (6000, 6000), (4000, 6000), (4000, 4000)][..]);
        let tip = ('i', &[(4000, 5000), (UNKNOWN, 0), (UNKNOWN, 0), (4000, 5000)][..]);
        assert_eq!(has(&[LAND[0], LAND[1], other, tip], &[(3000, 5000)]), [false]);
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
        // without the land around it the part is an island with a hole
        let lines = [LAND[0], ('i', &one[..]), ('o', &two[..]), ('i', &three[..])];
        assert_eq!(has(&lines, &places), [false, false, true, false]);
        // the same if its line around is there in part, so that nothing is known about the land
        let lines = [LAND[0], LAND[1], ('i', &one[..3]), ('o', &two[..]), ('i', &three[..])];
        assert_eq!(has(&lines, &places), [false, false, true, false]);
        // half a hole in that part says nothing about the land
        let lines = [LAND[0], LAND[1], ('i', &one[..]), ('o', &two[..]), ('i', &three[..3])];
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

    /// A ring of a made up border: a square, or a triangle whose tip touches what is on its left.
    struct Made {
        hole: bool,
        points: Vec<(i32, i32)>,
        /// a place that is in it, but in none of those in it
        place: (i32, i32),
        within: Option<usize>,
    }

    /// One ring in this box (west, north, width, height) and those in it: holes in parts and parts in holes, six deep, two
    /// next to each other. `tip`: a triangle whose tip is on the west side of its box.
    fn make(
        all: &mut Vec<Made>,
        below: &mut impl FnMut(i32) -> i32,
        at: [i32; 4],
        tip: bool,
        within: Option<usize>,
    ) {
        let ([x, y, w, h], own) = (at, all.len());
        let hole = within.is_some_and(|n| !all[n].hole);
        let gap = w / 32;
        let (points, place) = if tip {
            (vec![(x, y + h / 2), (x + w, y), (x + w, y + h), (x, y + h / 2)], (x + w / 2, y + h / 2))
        } else {
            (vec![(x, y), (x + w, y), (x + w, y + h), (x, y + h), (x, y)], (x + gap / 2, y + h / 32))
        };
        all.push(Made { hole, points, place, within });
        if h < 1 << 20 {
            return;
        }
        if tip {
            let there = [x + w * 5 / 8, y + h * 3 / 8, w / 4, h / 4];
            let tip = below(2) == 0;
            return make(all, below, there, tip, Some(own));
        }
        // the left one's tip is on the line around both, the right one's on the line of the left one
        for (from, to) in [(x, x + w / 2), (x + w / 2, x + w - gap)] {
            let tip = below(2) == 0;
            let from = if tip { from } else { from + gap };
            if below(4) > 0 {
                make(all, below, [from, y + h / 8, to - from, h * 3 / 4], tip, Some(own));
            }
        }
    }

    #[test]
    fn whatever_is_missing_no_place_is_in_the_wrong_country() {
        let (mut seed, mut lost, mut kept) = (7u64, 0, 0);
        let mut below = |max: i32| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            ((seed >> 33) % max as u64) as i32
        };
        for case in 0..20_000 {
            let mut all = vec![];
            make(&mut all, &mut below, [0, 0, 1 << 22, 1 << 22], false, None);
            // half of them the other way round, with the tips in the east: what lies on a line counts differently there
            if below(2) == 0 {
                for ring in &mut all {
                    ring.points.iter_mut().chain([&mut ring.place]).for_each(|p| p.0 = (1 << 22) - p.0);
                }
            }
            // each ring in one to three lines, of which some aren't there, or not all their points
            let (mut lines, mut whole) = (vec![], vec![]);
            for ring in &all {
                let last = ring.points.len() - 1;
                let mut cuts = vec![0, last];
                (0..below(3)).for_each(|_| cuts.push(1 + below(last as i32 - 1) as usize));
                cuts.sort_unstable();
                cuts.dedup();
                let good = below(3) > 0;
                let mut own: Vec<Vec<(i32, i32)>> =
                    cuts.windows(2).map(|c| ring.points[c[0]..=c[1]].to_vec()).collect();
                if !good {
                    if own.len() > 1 && below(2) == 0 {
                        own.swap_remove(below(own.len() as i32) as usize);
                    } else {
                        let line = below(own.len() as i32) as usize;
                        let stays = below(own[line].len() as i32) as usize;
                        for n in (0..own[line].len()).filter(|&n| n != stays) {
                            if below(4) > 0 || n == (stays + 1) % own[line].len() {
                                own[line][n].0 = UNKNOWN;
                            }
                        }
                    }
                }
                whole.push(good);
                lines.extend(own.into_iter().map(|line| (if ring.hole { 'i' } else { 'o' }, line)));
            }
            lines.push(('o', vec![(1 << 27, 0), (1 << 27, 9000)]));
            let lines: Vec<(char, &[(i32, i32)])> = lines.iter().map(|(c, l)| (*c, &l[..])).collect();
            let places: Vec<(i32, i32)> = all.iter().map(|r| r.place).collect();
            for (n, is_in) in has(&lines, &places).into_iter().enumerate() {
                let known =
                    whole[n] && all.iter().zip(&whole).all(|(r, whole)| *whole || r.within != Some(n));
                let right = if all[n].hole { !is_in } else { is_in || !known };
                assert!(right, "case {case}: {:?} is in it: {is_in}, {lines:?}", all[n].place);
                (lost, kept) = (lost + (!all[n].hole && !is_in) as i32, kept + is_in as i32);
            }
        }
        assert!(lost > 5000 && kept > 5000, "{lost} and {kept}: this tests nothing");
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
