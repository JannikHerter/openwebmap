// The shapes that ways and relations get are ported from Nominatim 5.3.3 (https://nominatim.org), lib-lua/themes/nominatim/init.lua, licensed under the Apache License,
// Version 2.0 (see LICENSE-APACHE; Nominatim's README says so, the file doesn't):
// Copyright (C) 2025 by the Nominatim developer community. For a full list of authors see its git log.
// Changed: another language, and it reads OSM's files itself instead of being called by osm2pgsql.
//! An extract of OSM, brought up to date with change files, and the shapes of its objects.

use std::collections::{BTreeMap, HashMap};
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

/// The widest gap in a border that is closed, and the share of the border that all of them together can be. Of Europe's
/// administrative borders 134 had all their lines and didn't close (25 December 2026). Those that somebody had broken lacked up
/// to 6 % of their length and 600 m, those that nobody had finished most often more than a fifth.
const GAP_METRES: f64 = 5_000.0;
const GAP_SHARE: f64 = 0.1;

fn metres(a: &Pos, b: &Pos) -> f64 {
    let shorter = libm::cos(f64::from(a.lat) / 1e7 * std::f64::consts::PI / 180.0);
    let (x, y) = (f64::from(a.lon - b.lon) * shorter, f64::from(a.lat - b.lat));
    libm::sqrt(x * x + y * y) / 1e7 * 111_320.0
}

/// Lines that don't close because small pieces are missing, with a straight line in each gap. When somebody splits a way
/// and forgets the new piece in the border, a country has a hole of some hundred metres for some hours, and that must not
/// leave its houses without a country. The ends that are nearest to each other belong together.
///
/// Only for a relation of which all lines are there. Where an extract ends, two ends near each other can be the neck of a
/// neighbour's land, and a line across it would make an area of what is not in it.
pub fn bridged(mut lines: Vec<Vec<Pos>>) -> Option<Vec<Vec<Pos>>> {
    let mut meet: BTreeMap<(i32, i32), usize> = BTreeMap::new();
    for l in lines.iter().filter(|l| l.first() != l.last()) {
        [l[0], l[l.len() - 1]].iter().for_each(|end| *meet.entry((end.lat, end.lon)).or_default() += 1);
    }
    let mut loose: Vec<Pos> =
        meet.into_iter().filter(|(_, n)| n % 2 == 1).map(|((lat, lon), _)| Pos { lon, lat }).collect();
    // (a border in a hundred pieces is no border with a gap, and looking at all pairs would take long)
    if loose.is_empty() || loose.len() > 100 {
        return None;
    }
    let length: f64 = lines.iter().flat_map(|l| l.windows(2)).map(|w| metres(&w[0], &w[1])).sum();
    let mut left = length * GAP_SHARE;
    while !loose.is_empty() {
        let pairs = (0..loose.len()).flat_map(|b| (0..b).map(move |a| (a, b)));
        let (gap, a, b) = pairs
            .map(|(a, b)| (metres(&loose[a], &loose[b]), a, b))
            .min_by(|x, y| x.0.total_cmp(&y.0).then((x.1, x.2).cmp(&(y.1, y.2))))?;
        left -= gap;
        if gap > GAP_METRES || left < 0.0 {
            return None;
        }
        // (b is after a)
        let end = loose.remove(b);
        lines.push(vec![loose.remove(a), end]);
    }
    Some(lines)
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

    #[test]
    fn a_small_gap_in_a_border_is_closed_with_a_straight_line() {
        // a square of 1° (about 111 km), its last side in two pieces with something missing between them
        let deg = 10_000_000;
        let open = |gap: i32| {
            let from = line(&[(0, 0), (deg, 0), (deg, deg), (0, deg), (0, deg / 2 + gap)]);
            vec![from, line(&[(0, deg / 2), (0, 0)])]
        };
        assert_eq!(rings(open(5_000)), None);
        let all = rings(bridged(open(5_000)).unwrap()).unwrap();
        assert_eq!((all.len(), all[0].len()), (1, 7), "56 metres");
        assert_eq!(bridged(open(deg / 10)), None, "11 km is too far");
        let small = |l: Vec<Pos>| l.into_iter().map(|p| Pos { lon: p.lon / 1000, lat: p.lat / 1000 }).collect();
        let field: Vec<Vec<Pos>> = open(deg * 9 / 20).into_iter().map(small).collect();
        assert_eq!(bridged(field), None, "50 metres are too much of a field's border");
        // a way that leads out of the border and was added by mistake
        let ring = line(&[(0, 0), (deg, 0), (deg, deg), (0, deg)]);
        let spur = vec![ring, line(&[(0, deg), (0, 0)]), line(&[(0, 0), (-900, -900), (-900, -5_000)])];
        let all = rings(bridged(spur).unwrap()).unwrap();
        assert!(all.iter().any(|r| r.len() == 5), "{all:?}");
        assert_eq!(bridged(vec![line(&[(0, 0), (deg, 0), (0, deg), (0, 0)])]), None, "nothing is open");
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
