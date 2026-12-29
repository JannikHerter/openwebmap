// The shapes that ways and relations get are ported from Nominatim 5.3.3 (https://nominatim.org), lib-lua/themes/nominatim/init.lua, licensed under the Apache License,
// Version 2.0 (see LICENSE-APACHE; Nominatim's README says so, the file doesn't):
// Copyright (C) 2025 by the Nominatim developer community. For a full list of authors see its git log.
// Changed: another language, and it reads OSM's files itself instead of being called by osm2pgsql.
//! An extract of OSM, brought up to date with change files, and the shapes of its objects.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

use owm_living::model::{Kind, Node, Object, Pos, Relation, Way};
use owm_living::osc::{self, Change};
use owm_living::pbf;

/// One region's objects, as they are after all changes.
#[derive(Default)]
pub struct Region {
    nodes: HashMap<i64, Pos>,
    pub tagged: HashMap<i64, Node>,
    pub ways: HashMap<i64, Way>,
    pub relations: HashMap<i64, Relation>,
    /// where all of it is
    bounds: Option<Bounds>,
}

#[derive(Clone, Copy)]
struct Bounds(Pos, Pos);

impl Bounds {
    fn of<'a>(all: impl Iterator<Item = &'a Pos>) -> Option<Bounds> {
        all.fold(None, |b: Option<Bounds>, p| {
            let Bounds(a, c) = b.unwrap_or(Bounds(*p, *p));
            let min = Pos { lon: a.lon.min(p.lon), lat: a.lat.min(p.lat) };
            Some(Bounds(min, Pos { lon: c.lon.max(p.lon), lat: c.lat.max(p.lat) }))
        })
    }
    fn has(self, p: Pos) -> bool {
        (self.0.lon..=self.1.lon).contains(&p.lon) && (self.0.lat..=self.1.lat).contains(&p.lat)
    }
}

impl Region {
    fn set(&mut self, o: Object) {
        match o {
            Object::Node(n) => {
                self.nodes.insert(n.id, n.pos);
                if n.tags.is_empty() {
                    self.tagged.remove(&n.id);
                } else {
                    self.tagged.insert(n.id, n);
                }
            }
            Object::Way(w) => drop(self.ways.insert(w.id, w)),
            Object::Relation(r) => drop(self.relations.insert(r.id, r)),
        }
    }

    /// Takes what of the planet's changes is about this region: what it has already, and what touches that.
    fn change(&mut self, changes: Vec<Change>) {
        let b = self.bounds;
        for c in changes {
            match c {
                Change::Set(o) => {
                    let ours = match &o {
                        Object::Node(n) => self.nodes.contains_key(&n.id) || b.is_some_and(|b| b.has(n.pos)),
                        Object::Way(w) => {
                            self.ways.contains_key(&w.id)
                                || w.nodes.iter().all(|(n, _)| self.nodes.contains_key(n))
                        }
                        Object::Relation(r) => {
                            self.relations.contains_key(&r.id)
                                || r.members.iter().any(|m| {
                                    m.object.kind == Kind::Way && self.ways.contains_key(&m.object.id)
                                })
                        }
                    };
                    if ours {
                        self.set(o);
                    }
                }
                Change::Delete(id) => match id.kind {
                    Kind::Node => {
                        self.nodes.remove(&id.id);
                        self.tagged.remove(&id.id);
                    }
                    Kind::Way => drop(self.ways.remove(&id.id)),
                    Kind::Relation => drop(self.relations.remove(&id.id)),
                },
            }
        }
    }

    /// An extract, brought up to date with change files.
    pub fn read(extract: &Path, changes: &[PathBuf]) -> io::Result<Region> {
        let mut region = Region::default();
        pbf::read(extract, &[Kind::Node, Kind::Way, Kind::Relation], |o| region.set(o))?;
        region.bounds = Bounds::of(region.nodes.values());
        for c in changes {
            region.change(osc::read(c)?);
        }
        for (id, pos) in region.ways.values_mut().flat_map(|w| &mut w.nodes) {
            *pos = region.nodes.get(id).copied();
        }
        Ok(region)
    }
}

/// The way as a line, without the nodes that aren't there.
pub fn line(way: &Way) -> Option<Vec<Pos>> {
    let mut line: Vec<Pos> = way.nodes.iter().filter_map(|(_, pos)| *pos).collect();
    line.dedup();
    (line.len() > 1).then_some(line)
}

pub fn is_ring(way: &Way, line: &[Pos]) -> bool {
    is_closed(way) && line.len() > 3 && line.first() == line.last()
}

/// Whether all of it is there. A member that isn't, or a part of it, leaves a hole in a border.
pub fn is_whole(way: &Way) -> bool {
    line(way).is_some() && way.nodes.iter().all(|(_, pos)| pos.is_some())
}

fn is_closed(way: &Way) -> bool {
    way.nodes.len() > 3 && way.nodes.first() == way.nodes.last()
}

/// Joins lines at their ends to rings. `None` if one stays open.
pub fn rings(lines: Vec<Vec<Pos>>) -> Option<Vec<Vec<Pos>>> {
    let mut at: HashMap<Pos, Vec<usize>> = HashMap::new();
    let (mut out, mut open) = (vec![], vec![]);
    for l in lines {
        if l.first() == l.last() {
            out.push(l);
        } else {
            for end in [l[0], l[l.len() - 1]] {
                at.entry(end).or_default().push(open.len());
            }
            open.push(Some(l));
        }
    }
    if at.values().any(|all| all.len() % 2 == 1) {
        return None;
    }
    for i in 0..open.len() {
        let Some(mut ring) = open[i].take() else { continue };
        while ring.first() != ring.last() {
            let end = ring[ring.len() - 1];
            let next = at[&end].iter().copied().find(|&n| open[n].is_some())?;
            let mut line = open[next].take()?;
            if line[0] != end {
                line.reverse();
            }
            ring.extend(line.into_iter().skip(1));
            // it met itself before it was back: that part is a ring of its own
            if let Some(from) = ring[..ring.len() - 1].iter().position(|p| Some(p) == ring.last()) {
                if from > 0 {
                    let own = ring.split_off(from);
                    ring.push(own[0]);
                    out.push(own);
                }
            }
        }
        if ring.len() > 3 {
            out.push(ring);
        }
    }
    (!out.is_empty()).then_some(out)
}

/// The rings among lines of which some aren't there, and the lines that are in none. What hangs together is looked at
/// for itself: an open island says nothing about the mainland.
pub fn whole_rings(lines: Vec<Vec<Pos>>) -> (Vec<Vec<Pos>>, Vec<Vec<Pos>>) {
    let ends = |l: &[Pos]| [l[0], l[l.len() - 1]];
    let (mut whole, lines): (Vec<_>, Vec<_>) = lines.into_iter().partition(|l| l[0] == l[l.len() - 1]);
    whole.retain(|l| l.len() > 3);
    let mut at: HashMap<Pos, Vec<usize>> = HashMap::new();
    for (n, l) in lines.iter().enumerate() {
        ends(l).iter().for_each(|end| at.entry(*end).or_default().push(n));
    }
    // without the lines that lead nowhere, each from its free end on
    let mut meet: HashMap<Pos, usize> = at.iter().map(|(end, all)| (*end, all.len())).collect();
    let mut left = vec![true; lines.len()];
    for start in 0..lines.len() {
        let mut next = Some(start).filter(|&n| left[n]);
        while let Some(n) = next.take() {
            let [a, b] = ends(&lines[n]);
            if meet[&a] > 1 && meet[&b] > 1 {
                break;
            }
            left[n] = false;
            for end in [a, b] {
                *meet.get_mut(&end).expect("counted above") -= 1;
                if meet[&end] == 1 {
                    next = at[&end].iter().copied().find(|&n| left[n]);
                }
            }
        }
    }
    let mut loose: Vec<Vec<Pos>> =
        lines.iter().zip(&left).filter(|(_, left)| !**left).map(|(l, _)| l.clone()).collect();
    for start in 0..lines.len() {
        let (mut piece, mut next) = (vec![], vec![start]);
        while let Some(n) = next.pop() {
            if std::mem::take(&mut left[n]) {
                next.extend(ends(&lines[n]).iter().flat_map(|end| &at[end]));
                piece.push(lines[n].clone());
            }
        }
        match rings(piece.clone()) {
            Some(all) => whole.extend(all),
            None => loose.extend(piece),
        }
    }
    (whole, loose)
}

/// The widest gap in a border that is closed, and how much longer than its gaps together a ring has to be. Of Europe's
/// administrative borders 133 had all their lines and didn't close (25 December 2026). Those that somebody had broken lacked up
/// to 6 % of their length and 600 m, those that nobody had finished most often more than a fifth.
const GAP_MM: u64 = 5_000_000;
const RING_TO_GAPS: u64 = 10;
/// A line that is twice as long as the way back from its end goes most of the way around something. In Slovakia's border
/// the pieces between two gaps were 1.2 and 1.5 times as long.
const RING_TO_WAY_BACK: u64 = 2;
/// In more pieces than this it is no border with some gaps. There are 105 ways to join four.
const MOST_PIECES: usize = 4;

/// In whole millimetres, and the same in both directions: sums don't depend on the order.
/// Across the date line it is the long way around, so nothing is closed there.
fn millimetres(a: &Pos, b: &Pos) -> u64 {
    let degrees = |v: i64| v as f64 / 1e7;
    let middle = degrees(i64::from(a.lat) + i64::from(b.lat)) / 2.0;
    let x = degrees(i64::from(a.lon) - i64::from(b.lon)) * libm::cos(middle * std::f64::consts::PI / 180.0);
    let y = degrees(i64::from(a.lat) - i64::from(b.lat));
    (libm::sqrt(x * x + y * y) * 111_320_000.0) as u64
}

/// Lines that hang together, with two ends where nothing goes on.
struct Piece {
    ends: [Pos; 2],
    length: u64,
}

/// Those of the lines that aren't closed yet, in an order that says nothing about that of the lines. `None` where more than
/// two meet in one that is open: what is a ring there is one more question, and the length of a ring that only touches says
/// nothing.
fn pieces(lines: &[Vec<Pos>]) -> Option<Vec<Piece>> {
    let ends = |l: &[Pos]| [l[0], l[l.len() - 1]];
    let lines: Vec<_> = lines.iter().filter(|l| l.first() != l.last()).collect();
    let mut at: HashMap<Pos, Vec<usize>> = HashMap::new();
    for (n, l) in lines.iter().enumerate() {
        ends(l).iter().for_each(|end| at.entry(*end).or_default().push(n));
    }
    let (mut left, mut out) = (vec![true; lines.len()], vec![]);
    for start in 0..lines.len() {
        let (mut loose, mut length, mut meet, mut next) = (vec![], 0, 0, vec![start]);
        while let Some(n) = next.pop() {
            if !std::mem::take(&mut left[n]) {
                continue;
            }
            length += lines[n].windows(2).map(|w| millimetres(&w[0], &w[1])).sum::<u64>();
            for end in ends(lines[n]) {
                next.extend(&at[&end]);
                meet = meet.max(at[&end].len());
                loose.extend((at[&end].len() % 2 == 1).then_some(end));
            }
        }
        if !loose.is_empty() && meet > 2 {
            return None;
        }
        loose.sort_by_key(|p| (p.lat, p.lon));
        if let [a, b] = loose[..] {
            out.push(Piece { ends: [a, b], length });
        }
    }
    out.sort_by_key(|p| p.ends.map(|e| (e.lat, e.lon)));
    Some(out)
}

/// All ways to make pairs of these.
fn pairings(of: &[usize]) -> Vec<Vec<[usize; 2]>> {
    let Some((first, rest)) = of.split_first() else { return vec![vec![]] };
    let with = |n: usize| {
        let others: Vec<usize> = rest.iter().copied().filter(|o| *o != rest[n]).collect();
        pairings(&others).into_iter().map(move |mut all| {
            all.push([*first, rest[n]]);
            all
        })
    };
    (0..rest.len()).flat_map(with).collect()
}

/// What pairs of ends make of the pieces.
struct Closed {
    rings: usize,
    gaps: u64,
    /// No gap is too wide, for itself or for its ring.
    small: bool,
}

/// `None` if one of the rings is hardly there. The ends of piece n are 2n and 2n + 1.
fn closed_by(pairs: &[[usize; 2]], pieces: &[Piece]) -> Option<Closed> {
    let mut other = vec![(0, 0); 2 * pieces.len()];
    let mut all = Closed { rings: 0, gaps: 0, small: true };
    for [a, b] in pairs {
        let gap = millimetres(&pieces[a / 2].ends[a % 2], &pieces[b / 2].ends[b % 2]);
        (other[*a], other[*b]) = ((*b, gap), (*a, gap));
        all.gaps += gap;
        all.small &= gap <= GAP_MM;
    }
    let mut seen = vec![false; pieces.len()];
    for start in 0..pieces.len() {
        if seen[start] {
            continue;
        }
        let (mut end, mut length, mut gaps) = (2 * start, 0, 0);
        while !std::mem::replace(&mut seen[end / 2], true) {
            length += pieces[end / 2].length;
            let (next, gap) = other[end ^ 1];
            gaps += gap;
            end = next;
        }
        if gaps * RING_TO_WAY_BACK > length {
            return None;
        }
        all.rings += 1;
        all.small &= gaps * RING_TO_GAPS <= length;
    }
    Some(all)
}

/// The rings of a border that doesn't close because small pieces are missing, with a straight line in each gap. When
/// somebody splits a way and forgets the new piece in the border, a country has a hole of some hundred metres for some hours,
/// and that must not leave its houses without a country.
///
/// Its holes are looked at for themselves: a line between a hole and the border around it would make something else of both.
///
/// Only for a relation of which all lines are there. Where an extract ends, two ends near each other can be the neck of a
/// neighbour's land, and a line across it would make an area of what is not in it.
pub fn rings_over_gaps(outer: Vec<Vec<Pos>>, holes: Vec<Vec<Pos>>) -> Option<Vec<Vec<Pos>>> {
    let mut all = without_gaps(outer)?;
    if !holes.is_empty() {
        all.extend(without_gaps(holes)?);
    }
    Some(all)
}

/// Of all ways to join the pieces it is the one with the shortest gaps. `None` if the pieces could also be more rings than that
/// makes: two islands, each with a gap, can be nearer to each other than their gaps are wide, and between them lies
/// something else.
fn without_gaps(mut lines: Vec<Vec<Pos>>) -> Option<Vec<Vec<Pos>>> {
    let pieces = pieces(&lines).filter(|p| p.len() <= MOST_PIECES)?;
    let ends: Vec<usize> = (0..2 * pieces.len()).collect();
    let ways = pairings(&ends).into_iter().filter_map(|pairs| Some((closed_by(&pairs, &pieces)?, pairs)));
    let ways: Vec<_> = ways.collect();
    let (best, pairs) = ways.iter().min_by_key(|(all, pairs)| (all.gaps, pairs))?;
    if !best.small || ways.iter().any(|(all, _)| all.rings > best.rings) {
        return None;
    }
    lines.extend(pairs.iter().map(|pair| pair.map(|e| pieces[e / 2].ends[e % 2]).to_vec()));
    rings(lines)
}

/// (trial) The ends where lines don't go on, and the shortest ways between two of them, in metres: greedily, each end once.
pub fn gaps(lines: &[Vec<Pos>]) -> (usize, f64, Vec<f64>) {
    let metres = |a: &Pos, b: &Pos| {
        let k = libm::cos(f64::from(a.lat) / 1e7 * std::f64::consts::PI / 180.0);
        let (x, y) = (f64::from(a.lon - b.lon) * k, f64::from(a.lat - b.lat));
        (x * x + y * y).sqrt() / 1e7 * 111_320.0
    };
    let mut meet: std::collections::BTreeMap<(i32, i32), usize> = Default::default();
    for l in lines.iter().filter(|l| l.first() != l.last()) {
        for end in [l[0], l[l.len() - 1]] {
            *meet.entry((end.lon, end.lat)).or_default() += 1;
        }
    }
    let loose: Vec<Pos> =
        meet.into_iter().filter(|(_, n)| n % 2 == 1).map(|((lon, lat), _)| Pos { lon, lat }).collect();
    let length = lines.iter().flat_map(|l| l.windows(2)).map(|w| metres(&w[0], &w[1])).sum();
    let mut pairs = vec![];
    if loose.len() <= 2000 {
        for i in 0..loose.len() {
            for j in i + 1..loose.len() {
                pairs.push((metres(&loose[i], &loose[j]), i, j));
            }
        }
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0).then((a.1, a.2).cmp(&(b.1, b.2))));
    let (mut used, mut out) = (vec![false; loose.len()], vec![]);
    for (d, i, j) in pairs {
        if !used[i] && !used[j] {
            (used[i], used[j]) = (true, true);
            out.push(d);
        }
    }
    (loose.len(), length, out)
}

/// Joins lines where exactly two of them meet.
pub fn joined(mut lines: Vec<Vec<Pos>>) -> Vec<Vec<Pos>> {
    let mut meet: HashMap<Pos, usize> = HashMap::new();
    for l in &lines {
        for end in [l[0], l[l.len() - 1]] {
            *meet.entry(end).or_default() += 1;
        }
    }
    let mut out: Vec<Vec<Pos>> = vec![];
    while let Some(mut line) = lines.pop() {
        for _ in 0..2 {
            while let Some(end) = line.last().copied().filter(|e| meet[e] == 2 && line[0] != *e) {
                let Some(n) = lines.iter().position(|l| l[0] == end || l[l.len() - 1] == end) else { break };
                let mut next = lines.swap_remove(n);
                if next[0] != end {
                    next.reverse();
                }
                line.extend(next.into_iter().skip(1));
            }
            line.reverse();
        }
        out.push(line);
    }
    out.sort();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(all: &[(i32, i32)]) -> Vec<Pos> {
        all.iter().map(|&(lon, lat)| Pos { lon, lat }).collect()
    }

    /// 0.001° each: about 111 m.
    fn far(all: &[(i32, i32)]) -> Vec<Pos> {
        all.iter().map(|&(lon, lat)| Pos { lon: lon * 10_000, lat: lat * 10_000 }).collect()
    }

    /// The same for each order and direction of the lines.
    fn closed(lines: &[Vec<Pos>]) -> Option<Vec<Vec<Pos>>> {
        // which points are next to each other in the rings
        let steps = |all: &Option<Vec<Vec<Pos>>>| {
            let step = |w: &[Pos]| {
                let mut step = [(w[0].lon, w[0].lat), (w[1].lon, w[1].lat)];
                step.sort();
                step
            };
            let mut steps: Vec<_> = all.iter().flatten().flat_map(|r| r.windows(2).map(step)).collect();
            steps.sort();
            steps
        };
        let all = rings_over_gaps(lines.to_vec(), vec![]);
        let turned = |l: &Vec<Pos>| l.iter().rev().copied().collect::<Vec<Pos>>();
        for n in 0..lines.len() {
            let mut other = lines.to_vec();
            other.rotate_left(n);
            assert_eq!(steps(&all), steps(&rings_over_gaps(other.clone(), vec![])));
            other[0] = turned(&other[0]);
            assert_eq!(steps(&all), steps(&rings_over_gaps(other.clone(), vec![])));
            other.reverse();
            assert_eq!(steps(&all), steps(&rings_over_gaps(other, vec![])));
        }
        all
    }

    #[test]
    fn a_small_gap_in_a_border_is_closed_with_a_straight_line() {
        // a square of 111 km, with something missing in its last side
        let open = |gap: i32| {
            vec![far(&[(0, 0), (1000, 0), (1000, 1000), (0, 1000), (0, 500 + gap)]), far(&[(0, 500), (0, 0)])]
        };
        assert_eq!(rings(open(5)), None);
        let all = closed(&open(5)).unwrap();
        assert_eq!((all.len(), all[0].len()), (1, 7));
        assert_eq!(closed(&open(50)), None, "5.6 km is too far");
        let field = [far(&[(0, 0), (2, 0), (2, 2), (0, 2), (0, 1)])];
        assert_eq!(closed(&field), None, "111 metres are too much of a field's border");
        assert_eq!(closed(&[field[0].clone(), far(&[(2, 2), (3, 3)])]), None, "nothing is made of a line");
        // three gaps, two of them nearer to each other than one of them is to being small
        let broken = [
            far(&[(0, 0), (1000, 0), (1000, 1000), (0, 1000), (0, 520)]),
            far(&[(0, 515), (0, 501)]),
            far(&[(0, 500), (0, 300)]),
            far(&[(0, 299), (0, 0)]),
        ];
        assert_eq!(closed(&broken[1..]), None);
        assert_eq!(closed(&broken).unwrap()[0].len(), 11, "each point once, and the first again");
        // a way that leads out of the border and was added by mistake
        let spur = [
            far(&[(0, 0), (1000, 0), (1000, 1000), (0, 0)]),
            far(&[(0, 0), (-1, -1)]),
            far(&[(-1, -1), (-2, -3)]),
        ];
        assert_eq!(closed(&spur), None, "alone it is no border");
        let spur = [
            far(&[(0, 0), (1000, 0), (1000, 1000)]),
            far(&[(1000, 1000), (0, 0)]),
            far(&[(0, 0), (9, 1), (3, 1)]),
        ];
        assert_eq!(closed(&spur), None, "and three meet in one point");
        // two islands of two lines each that touch in a point say nothing about a gap elsewhere
        let islands = [
            far(&[(2000, 0), (2000, 9), (2009, 9)]),
            far(&[(2009, 9), (2009, 0), (2000, 0)]),
            far(&[(2009, 9), (2009, 18), (2018, 18)]),
            far(&[(2018, 18), (2018, 9), (2009, 9)]),
        ];
        assert_eq!(closed(&[&open(5)[..], &islands[..]].concat()).unwrap().len(), 3);
    }

    #[test]
    fn a_border_whose_gaps_can_mean_two_things_stays_open() {
        // two islands, each with a gap on the side of the other
        let islands = |apart: i32, (from, to): (i32, i32)| {
            let island = |a: i32, b: i32| far(&[(a, to), (a, 40), (b, 40), (b, 0), (a, 0), (a, from)]);
            [island(40, 0), island(40 + apart, 80 + apart)]
        };
        assert_eq!(closed(&islands(2, (16, 24))), None);
        assert_eq!(closed(&islands(2, (12, 28))), None, "too wide for an island, but it is one");
        assert_eq!(closed(&islands(20, (16, 24))).unwrap().len(), 2, "far enough from each other");
        // two sides of an enclave in a whole border: they say nothing about where it is
        let around = far(&[(0, 0), (180, 0), (180, 180), (0, 180), (0, 0)]);
        let sides = [far(&[(50, 50), (50, 59)]), far(&[(68, 50), (68, 59)])];
        assert_eq!(closed(&[&[around.clone()], &sides[..]].concat()), None);
        // but one that has nearly all of its border is known
        let enclave = far(&[(50, 50), (50, 68), (68, 68), (68, 50), (52, 50)]);
        assert_eq!(closed(&[around, enclave]).unwrap().len(), 2);
    }

    #[test]
    fn no_line_goes_around_the_world() {
        let east = Pos { lon: 1_799_990_000, lat: 0 };
        let west = Pos { lon: -1_799_990_000, lat: 0 };
        assert!(millimetres(&east, &west) > GAP_MM);
        let (a, b) = (Pos { lon: 1_700_000_000, lat: 5 }, Pos { lon: -1_700_000_000, lat: 5 });
        assert_eq!(rings_over_gaps(vec![vec![east, a], vec![b, west]], vec![]), None);
    }

    #[test]
    fn a_border_is_joined_from_its_pieces() {
        let pieces = vec![line(&[(0, 0), (9, 0)]), line(&[(9, 9), (9, 0)]), line(&[(9, 9), (0, 9), (0, 0)])];
        let all = rings(pieces.clone()).unwrap();
        assert_eq!((all.len(), all[0].len()), (1, 5));
        assert_eq!(all[0].first(), all[0].last());
        assert_eq!(rings(pieces[..2].to_vec()), None, "an open border is no area");
    }

    #[test]
    fn rings_that_touch_in_a_point_stay_two() {
        let one = [line(&[(0, 0), (9, 0), (9, 9)]), line(&[(9, 9), (0, 9), (0, 0)])];
        let two = [line(&[(9, 9), (20, 9), (20, 20)]), line(&[(20, 20), (9, 20), (9, 9)])];
        let mut all = rings([one, two].concat()).unwrap();
        all.iter_mut().for_each(|r| r.sort());
        assert_eq!(all.len(), 2);
        assert!(all.iter().all(|r| r.len() == 5), "{all:?}");
    }

    #[test]
    fn a_river_is_joined_where_two_lines_meet() {
        let all = joined(vec![line(&[(0, 0), (1, 0)]), line(&[(2, 0), (1, 0)]), line(&[(2, 0), (3, 1)])]);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].len(), 4);
    }
}
