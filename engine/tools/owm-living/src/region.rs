//! Picks what belongs to a region out of the changes of the whole planet. OSM publishes minutely changes only for
//! the planet, and a store of one region doesn't know most of what they are about.
//!
//! The rule is that of Geofabrik's extracts, as far as a change file shows it: nodes inside the region, ways with
//! such a node (all of the way), and relations with a member the store has. What the store has stays, even if it moves
//! out. At the border something can be missing: a way that comes in with older nodes from outside, whose
//! positions no change file says. So a store that takes these changes is a fork (`Kv::fork`) of one that takes the
//! region's own daily files, and starts from it again every day.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io;

use crate::blocks::{INDEX_IDS, Index, Objects, RELATION_IDS};
use crate::kv::Section;
use crate::model::{Kind, ObjId, Object, Pos};
use crate::osc::Change;
use crate::store::{Store, position_in};

type Rings = Vec<Vec<Pos>>;

/// One or several outlines, which can overlap. Each is rings, inside by the even-odd rule: a hole is a ring in a ring.
pub struct Region(Vec<Rings>);

impl Region {
    /// Osmosis' polygon format, as Geofabrik publishes it (`luxembourg.poly`). For several countries their files one
    /// after the other.
    pub fn parse(text: &str) -> io::Result<Region> {
        let wrong = |line: &str| {
            io::Error::new(io::ErrorKind::InvalidData, format!("not a region's polygon: {line:?}"))
        };
        let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
        let mut outlines = Vec::new();
        // the first line of each is a name
        while lines.next().is_some() {
            let mut rings = Vec::new();
            // a ring starts with a name too
            while lines.next().ok_or_else(|| wrong("it doesn't end"))? != "END" {
                let mut ring = Vec::new();
                loop {
                    let line = lines.next().ok_or_else(|| wrong("it doesn't end"))?;
                    if line == "END" {
                        break;
                    }
                    let numbers: Vec<f64> = line.split_whitespace().filter_map(|n| n.parse().ok()).collect();
                    let [lon, lat] = numbers[..] else { return Err(wrong(line)) };
                    let at = |degrees: f64| (degrees * 1e7).round() as i32;
                    ring.push(Pos { lon: at(lon), lat: at(lat) });
                }
                rings.push(ring);
            }
            outlines.push(rings);
        }
        if outlines.iter().flatten().next().is_none() {
            return Err(wrong("it has no ring"));
        }
        Ok(Region(outlines))
    }

    pub fn has(&self, p: Pos) -> bool {
        let crosses = |a: Pos, b: Pos| {
            let (a, b) = if a.lat <= b.lat { (a, b) } else { (b, a) };
            let wide = |v: i32| v as i128;
            // the edge is right of the point
            a.lat <= p.lat
                && p.lat < b.lat
                && (wide(p.lon) - wide(a.lon)) * (wide(b.lat) - wide(a.lat))
                    < (wide(p.lat) - wide(a.lat)) * (wide(b.lon) - wide(a.lon))
        };
        self.0.iter().any(|rings| {
            let edges = rings.iter().flat_map(|ring| ring.iter().zip(ring.iter().cycle().skip(1)));
            edges.fold(false, |inside, (a, b)| inside ^ crosses(*a, *b))
        })
    }
}

/// So many blocks of the store are kept decoded, of the indexes and of the objects. An hour of Germany reads up to
/// 19,000 of the indexes' blocks, a day ten times as many.
const MOST_INDEXES: usize = 20_000;
const MOST_CELLS: usize = 2_000;

/// What several change files, one after the other, mean for a region's store. It gives the same as a store that
/// takes them one by one.
pub struct Picked<'a> {
    store: &'a Store,
    region: &'a Region,
    /// Of each object the last change.
    changes: BTreeMap<ObjId, Change>,
    /// Read from the store, which stays as it is: they can go at any time.
    indexes: HashMap<(Section, u64), Index>,
    cells: HashMap<u64, Objects>,
}

impl<'a> Picked<'a> {
    pub fn new(store: &'a Store, region: &'a Region) -> Picked<'a> {
        Picked { store, region, changes: BTreeMap::new(), indexes: HashMap::new(), cells: HashMap::new() }
    }

    pub fn size(&self) -> String {
        let ids: usize = self.indexes.values().map(|i| i.len()).sum();
        let runs: usize = self.indexes.values().map(|i| { let mut last = None; i.values().filter(|v| { let new = last != Some(*v); last = Some(*v); new }).count() }).sum();
        let nodes: usize = self.cells.values().map(|c| c.nodes.len()).sum();
        let ways: usize = self.cells.values().map(|c| c.ways.len()).sum();
        let refs: usize = self.cells.values().flat_map(|c| c.ways.values()).map(|w| w.nodes.len()).sum();
        format!("changes {} indexes {} ids {ids} runs {runs} cells {} nodes {nodes} ways {ways} refs {refs}", self.changes.len(), self.indexes.len(), self.cells.len())
    }

    pub fn finish(self) -> Vec<Change> {
        self.changes.into_values().collect()
    }

    /// Takes the next file.
    pub fn add(&mut self, file: Vec<Change>) -> io::Result<()> {
        // a file can have several versions of an object, the newest one last
        let mut last: BTreeMap<ObjId, Change> = BTreeMap::new();
        for change in file {
            let id = match &change {
                Change::Set(object) => object.id(),
                Change::Delete(id) => *id,
            };
            last.insert(id, change);
        }
        let mut ours: HashSet<ObjId> = HashSet::new();
        for (id, change) in &last {
            let is_ours = self.is_there(*id)?
                || match change {
                    Change::Delete(_) => false,
                    Change::Set(Object::Node(node)) => self.region.has(node.pos),
                    Change::Set(Object::Way(way)) => {
                        let mut inside = false;
                        for (node, _) in &way.nodes {
                            let pos = match last.get(&ObjId { kind: Kind::Node, id: *node }) {
                                Some(Change::Set(Object::Node(node))) => Some(node.pos),
                                Some(_) => None,
                                None => self.position(*node)?,
                            };
                            inside = inside || pos.is_some_and(|p| self.region.has(p));
                        }
                        inside
                    }
                    // below
                    Change::Set(Object::Relation(_)) => false,
                };
            if !is_ours {
                continue;
            }
            ours.insert(*id);
            if let Change::Set(Object::Way(way)) = change {
                ours.extend(way.nodes.iter().map(|(id, _)| ObjId { kind: Kind::Node, id: *id }));
            }
        }
        // a relation can be a member of another one: until nothing is added any more
        loop {
            let before = ours.len();
            for (id, change) in &last {
                let Change::Set(Object::Relation(relation)) = change else { continue };
                for member in relation.members.iter().map(|m| m.object) {
                    if ours.contains(id) {
                        break;
                    }
                    let there = match last.get(&member) {
                        Some(Change::Delete(_)) => false,
                        Some(_) => ours.contains(&member),
                        None => self.is_there(member)?,
                    };
                    if there {
                        ours.insert(*id);
                    }
                }
            }
            if ours.len() == before {
                break;
            }
        }
        self.changes.extend(last.into_iter().filter(|(id, _)| ours.contains(id)));
        Ok(())
    }

    /// Whether the store has it after the files so far. Of a node: its position.
    fn is_there(&mut self, id: ObjId) -> io::Result<bool> {
        if let Some(change) = self.changes.get(&id) {
            return Ok(matches!(change, Change::Set(_)));
        }
        match id.kind {
            Kind::Node => Ok(self.position(id.id)?.is_some()),
            Kind::Way => Ok(!self.list(Section::WayCells, id.id)?.is_empty()),
            Kind::Relation => {
                // most of the planet's relations are in no block of ours
                let block = (id.id / RELATION_IDS) as u64;
                Ok(self.store.relations(block)?.contains_key(&id.id))
            }
        }
    }

    fn position(&mut self, node: i64) -> io::Result<Option<Pos>> {
        match self.changes.get(&ObjId { kind: Kind::Node, id: node }) {
            Some(Change::Set(Object::Node(node))) => return Ok(Some(node.pos)),
            Some(_) => return Ok(None),
            None => {}
        }
        for cell in self.list(Section::NodeCells, node)? {
            if !self.cells.contains_key(&cell) {
                if self.cells.len() >= crate::mem::knob("CELLS", MOST_CELLS) {
                    self.cells.clear();
                }
                self.cells.insert(cell, self.store.objects(crate::cell::Cell(cell))?);
            }
            let objects = &self.cells[&cell];
            let pos = objects.nodes.get(&node).map(|n| n.pos).or_else(|| position_in(objects, node));
            if pos.is_some() {
                return Ok(pos);
            }
        }
        Ok(None)
    }

    fn list(&mut self, section: Section, id: i64) -> io::Result<Vec<u64>> {
        let block = (section, (id / INDEX_IDS) as u64);
        if !self.indexes.contains_key(&block) {
            if self.indexes.len() >= crate::mem::knob("INDEXES", MOST_INDEXES) {
                self.indexes.clear();
            }
            self.indexes.insert(block, self.store.index(section, block.1)?);
        }
        Ok(self.indexes[&block].get(&id).cloned().unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_region_can_have_a_hole() {
        let text =
            "x\n1\n  0.0E+00 0\n 10 0\n 10 10\n 0 10\n 0 0\nEND\n!2\n 4 4\n 6 4\n 6 6\n 4 6\nEND\nEND\n";
        let region = Region::parse(text).unwrap();
        let has = |lon: f64, lat: f64| region.has(Pos { lon: (lon * 1e7) as i32, lat: (lat * 1e7) as i32 });
        assert!(has(1.0, 1.0) && has(3.9, 5.0) && has(6.1, 5.0) && has(9.9, 9.9));
        assert!(!has(5.0, 5.0) && !has(-0.1, 5.0) && !has(10.1, 5.0) && !has(5.0, 10.1));
        // with a neighbour that overlaps it
        let both = text.to_owned() + "y\n1\n 9 0\n 20 0\n 20 10\n 9 10\nEND\nEND\n";
        let region = Region::parse(&both).unwrap();
        let has = |lon: i32, lat: i32| region.has(Pos { lon: lon * 1_000_000, lat: lat * 1_000_000 });
        assert!(has(10, 10) && has(95, 50) && has(150, 50));
        assert!(!has(50, 50) && !has(201, 50));
        assert!(Region::parse(&both[..both.len() - 4]).is_err());
        assert!(Region::parse("x\n1\n 0 0\n 1 1\n").is_err());
        assert!(Region::parse("<html>").is_err());
    }
}
