// Which relations are read, the shapes they and ways get, and the longest line that counts are ported from
// Nominatim 5.3.3 (https://nominatim.org), lib-lua/themes/nominatim/init.lua, licensed under the Apache License,
// Version 2.0 (see LICENSE-APACHE; Nominatim's README says so, the file doesn't):
// Copyright (C) 2025 by the Nominatim developer community. For a full list of authors see its git log.
// Changed: another language, and it reads OSM's files itself instead of being called by osm2pgsql.
//! Which OSM objects are places, and their shapes: the first of the files between the programs.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

use owm_living::model::{Kind, Node, Object, Pos, Relation, Tags, Way};
use owm_living::osc::{self, Change};
use owm_living::pbf;
use serde_json::{Value, json};

use crate::tags;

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
        Ok(region)
    }

    /// The way as a line, without the nodes that aren't there.
    pub fn line(&self, way: &Way) -> Option<Vec<Pos>> {
        let mut line: Vec<Pos> = way.nodes.iter().filter_map(|(n, _)| self.nodes.get(n).copied()).collect();
        line.dedup();
        (line.len() > 1).then_some(line)
    }

    pub fn is_ring(&self, way: &Way, line: &[Pos]) -> bool {
        is_closed(way) && line.len() > 3 && line.first() == line.last()
    }

    /// The ways of a relation.
    pub fn lines(&self, r: &Relation) -> Vec<Vec<Pos>> {
        let ways = r.members.iter().filter(|m| m.object.kind == Kind::Way);
        ways.filter_map(|m| self.line(self.ways.get(&m.object.id)?)).collect()
    }

    /// A member that isn't there, or a part of it, leaves a hole in a border.
    pub fn has_gaps(&self, r: &Relation) -> bool {
        let whole =
            |w: &Way| self.line(w).is_some() && w.nodes.iter().all(|(n, _)| self.nodes.contains_key(n));
        let mut ways = r.members.iter().filter(|m| m.object.kind == Kind::Way);
        !ways.all(|m| self.ways.get(&m.object.id).is_some_and(whole))
    }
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

fn points(line: &[Pos]) -> Value {
    line.iter().map(|p| json!([p.lon, p.lat])).collect()
}

fn lines(all: &[Vec<Pos>]) -> Value {
    all.iter().map(|l| points(l)).collect()
}

fn degrees(line: &[Pos]) -> f64 {
    line.windows(2)
        .map(|s| (s[0].lon as f64 - s[1].lon as f64).hypot(s[0].lat as f64 - s[1].lat as f64) / 1e7)
        .sum()
}

fn places(id: &str, tags: &Tags, way: bool, relation: bool, shape: impl Fn() -> Option<Value>) -> Vec<Value> {
    let found = tags::read(tags.iter(), way, relation);
    let postcode = found.postcode_area.as_ref().or(found.postcode_point.as_ref());
    if found.rows.is_empty() && postcode.is_none() && found.interpolation.is_none() {
        return vec![];
    }
    let Some(shape) = shape() else { return vec![] };
    let mut out = vec![];
    if let Some((value, address)) = &found.interpolation {
        out.push(
            json!({"is": "interpolation", "id": id, "value": value, "address": address, "shape": shape}),
        );
    }
    if let Some(p) = postcode {
        let area = found.postcode_area.is_some();
        out.push(json!({"is": "postcode", "id": id, "postcode": p, "area": area, "shape": shape}));
    }
    for r in found.rows {
        let mut one = json!({
            "is": "place", "id": format!("{id}/{}", r.key), "key": r.key, "value": r.value, "name": r.name,
            "address": r.address, "extra": r.extra, "shape": shape,
        });
        if found.admin_level != 15 {
            one["admin_level"] = found.admin_level.into();
        }
        out.push(one);
    }
    out
}

pub fn run(region: &Region, mut each: impl FnMut(Value) -> io::Result<()>) -> io::Result<()> {
    let mut ids: Vec<i64> = region.tagged.keys().copied().collect();
    ids.sort_unstable();
    for id in ids {
        let n = &region.tagged[&id];
        let shape = || Some(json!({"point": [n.pos.lon, n.pos.lat]}));
        places(&format!("N{id}"), &n.tags, false, false, shape).into_iter().try_for_each(&mut each)?;
    }
    let mut ids: Vec<i64> = region.ways.keys().copied().collect();
    ids.sort_unstable();
    for id in ids {
        let w = &region.ways[&id];
        let shape = || {
            let line = region.line(w)?;
            if region.is_ring(w, &line) {
                return Some(json!({"area": lines(&[line])}));
            }
            (degrees(&line) <= 30.0).then(|| json!({"line": lines(&[line])}))
        };
        places(&format!("W{id}"), &w.tags, true, false, shape).into_iter().try_for_each(&mut each)?;
    }
    let mut ids: Vec<i64> = region.relations.keys().copied().collect();
    ids.sort_unstable();
    for id in ids {
        let r = &region.relations[&id];
        let name = format!("R{id}");
        let of = |role: &str, kinds: &[Kind]| -> Vec<String> {
            let all = r.members.iter().filter(|m| m.role == role && kinds.contains(&m.object.kind));
            all.map(|m| format!("{}{}", ["N", "W", "R"][m.object.kind as usize], m.object.id)).collect()
        };
        match r.tags.get("type") {
            Some("associatedStreet") => {
                let streets = of("street", &[Kind::Way, Kind::Relation]);
                if !streets.is_empty() {
                    let houses = of("house", &[Kind::Node, Kind::Way, Kind::Relation]);
                    each(json!({"is": "street", "id": name, "streets": streets, "houses": houses}))?;
                }
            }
            Some("multipolygon" | "boundary") => {
                let shape = || {
                    let all = if region.has_gaps(r) { None } else { rings(region.lines(r)) };
                    Some(json!({"area": lines(&all?)}))
                };
                places(&name, &r.tags, false, true, shape).into_iter().try_for_each(&mut each)?;
            }
            Some("waterway") => {
                let shape = || {
                    let all = region.lines(r);
                    (!all.is_empty()).then(|| json!({"line": lines(&joined(all))}))
                };
                places(&name, &r.tags, false, true, shape).into_iter().try_for_each(&mut each)?;
            }
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(all: &[(i32, i32)]) -> Vec<Pos> {
        all.iter().map(|&(lon, lat)| Pos { lon, lat }).collect()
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
