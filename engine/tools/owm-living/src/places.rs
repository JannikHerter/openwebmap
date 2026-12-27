//! Where relations are: which cells a tile has to look into to find them. Kept up to date with the store.
//!
//! It is worked out from the cells of the member ways alone, not from their shape: so it only changes when a
//! way moves to another cell, and nothing has to be read to know that it doesn't.

use std::collections::{BTreeMap, BTreeSet};
use std::io;

use crate::apply::Delta;
use crate::blocks::{INDEX_IDS, Index, encode_index};
use crate::cell::{Bounds, Cell};
use crate::kv::Section;
use crate::model::{Kind, ObjId, Object, Relation};
use crate::store::Store;

/// Relations whose ways are drawn as one polygon.
pub fn is_area(r: &Relation) -> bool {
    match r.tags.get("type") {
        Some("multipolygon") => true,
        // an administrative area isn't drawn as one, only its border: it can be a whole country
        Some("boundary") => !r.tags.is("boundary", &["administrative"]),
        _ => false,
    }
}

/// Relations that say something about how their ways are drawn, each on its own.
pub fn is_parent(r: &Relation) -> bool {
    match r.tags.get("type") {
        Some("route") => r.tags.is("route", &["road"]),
        Some("boundary") => r.tags.is("boundary", &["administrative", "disputed", "claim"]),
        _ => false,
    }
}

/// An entry in the cell's list: the relation, and whether this is the cell its area is drawn from.
pub fn entry(id: i64, home: bool) -> u64 {
    (id as u64) << 1 | home as u64
}

pub fn from_entry(entry: u64) -> (i64, bool) {
    ((entry >> 1) as i64, entry & 1 == 1)
}

/// The box around everything that can live in a cell.
pub fn reach(cell: Cell) -> Bounds {
    let (level, x, y) = cell.parts();
    let size = 1u64 << (32 - level);
    let end = |v: u32| ((v as u64 + 2) * size - 1).min(u32::MAX as u64) as u32;
    let start = |v: u32| (v as u64 * size) as u32;
    Bounds {
        min: crate::cell::World { x: start(x), y: start(y) },
        max: crate::cell::World { x: end(x), y: end(y) },
    }
}

/// The cells a relation is listed in: `way_cell` gives a way's cell.
pub fn cells_of(
    r: &Relation,
    mut way_cell: impl FnMut(i64) -> io::Result<Option<Cell>>,
) -> io::Result<BTreeSet<(Cell, u64)>> {
    let mut cells = BTreeSet::new();
    if !is_area(r) && !is_parent(r) {
        return Ok(cells);
    }
    let mut around: Option<Bounds> = None;
    for member in r.members.iter().filter(|m| m.object.kind == Kind::Way) {
        let Some(cell) = way_cell(member.object.id)? else { continue };
        if is_parent(r) {
            cells.insert((cell, entry(r.id, false)));
        }
        around = Some(around.map_or(reach(cell), |b| b.with(reach(cell))));
    }
    if is_area(r)
        && let Some(around) = around
    {
        cells.insert((Cell::home(around), entry(r.id, true)));
    }
    Ok(cells)
}

/// Lists every relation: for a new store.
pub fn build(store: &mut Store) -> io::Result<()> {
    let mut by_cell = Index::new();
    let mut by_relation: BTreeMap<u64, Index> = BTreeMap::new();
    let blocks = store.kv.numbers(Section::Relations, 0, u64::MAX);
    // the ways of these relations, a small part of all, with their cells
    let mut ways: Vec<(i64, Option<Cell>)> = Vec::new();
    for block in &blocks {
        for relation in store.relations(*block)?.values().filter(|r| is_area(r) || is_parent(r)) {
            let members = relation.members.iter().filter(|m| m.object.kind == Kind::Way);
            ways.extend(members.map(|m| (m.object.id, None)));
        }
    }
    ways.sort_unstable();
    ways.dedup();
    for same_block in ways.chunk_by_mut(|a, b| a.0 / INDEX_IDS == b.0 / INDEX_IDS) {
        let index = store.index(Section::WayCells, (same_block[0].0 / INDEX_IDS) as u64)?;
        for (way, cell) in same_block {
            *cell = index.get(way).and_then(|c| c.first()).map(|c| Cell(*c));
        }
    }
    for block in blocks {
        for relation in store.relations(block)?.values() {
            let cells = cells_of(relation, |way| {
                Ok(ways.binary_search_by_key(&way, |w| w.0).ok().and_then(|at| ways[at].1))
            })?;
            for (cell, entry) in &cells {
                by_cell.entry(cell.0 as i64).or_default().push(*entry);
            }
            if !cells.is_empty() {
                let list = cells.iter().map(|(cell, e)| cell.0 << 1 | (e & 1)).collect();
                by_relation.entry((relation.id / INDEX_IDS) as u64).or_default().insert(relation.id, list);
            }
        }
    }
    for (cell, mut list) in by_cell {
        list.sort_unstable();
        store.kv.put((Section::CellRelations, cell as u64), encode_index(&Index::from([(0, list)]))?)?;
    }
    for (block, index) in by_relation {
        store.kv.put((Section::RelationCells, block), encode_index(&index)?)?;
    }
    Ok(())
}

/// After `apply`: lists the relations again that changed, or whose ways did.
pub fn update(store: &mut Store, delta: &Delta) -> io::Result<()> {
    let mut relations: BTreeSet<i64> = BTreeSet::new();
    for (id, before) in &delta.before {
        match id.kind {
            Kind::Node => {}
            Kind::Relation => drop(relations.insert(id.id)),
            Kind::Way => {
                let now = store.way_cell(id.id)?;
                let was = before.as_ref().and_then(|o| match o {
                    Object::Way(w) => Some(crate::blocks::way_home(w)),
                    _ => None,
                });
                if now != was {
                    relations.extend(store.parents(*id)?);
                }
            }
        }
    }
    let mut by_cell: BTreeMap<Cell, BTreeSet<u64>> = BTreeMap::new();
    let mut by_relation: BTreeMap<u64, Index> = BTreeMap::new();
    for id in relations {
        let block = (id / INDEX_IDS) as u64;
        if let std::collections::btree_map::Entry::Vacant(e) = by_relation.entry(block) {
            e.insert(store.index(Section::RelationCells, block)?);
        }
        let Some(index) = by_relation.get_mut(&block) else { continue };
        let old: BTreeSet<(Cell, u64)> =
            index.get(&id).into_iter().flatten().map(|c| (Cell(c >> 1), entry(id, c & 1 == 1))).collect();
        let new = match store.relation(id)? {
            Some(relation) => cells_of(&relation, |way| store.way_cell(way))?,
            None => BTreeSet::new(),
        };
        for (cell, entry) in old.symmetric_difference(&new) {
            if !by_cell.contains_key(cell) {
                by_cell.insert(*cell, store.relations_in(*cell)?.into_iter().collect());
            }
            let Some(list) = by_cell.get_mut(cell) else { continue };
            if !list.remove(entry) {
                list.insert(*entry);
            }
        }
        if new.is_empty() {
            index.remove(&id);
        } else {
            index.insert(id, new.iter().map(|(cell, e)| cell.0 << 1 | (e & 1)).collect());
        }
    }
    for (cell, list) in by_cell {
        let index =
            if list.is_empty() { Index::new() } else { Index::from([(0, list.into_iter().collect())]) };
        store.kv.put((Section::CellRelations, cell.0), encode_index(&index)?)?;
    }
    for (block, index) in by_relation {
        store.kv.put((Section::RelationCells, block), encode_index(&index)?)?;
    }
    Ok(())
}

impl Store {
    pub fn way_cell(&self, id: i64) -> io::Result<Option<Cell>> {
        let index = self.index(Section::WayCells, (id / INDEX_IDS) as u64)?;
        Ok(index.get(&id).and_then(|c| c.first()).map(|c| Cell(*c)))
    }

    /// The entries of the relations listed in a cell.
    pub fn relations_in(&self, cell: Cell) -> io::Result<Vec<u64>> {
        Ok(self.index(Section::CellRelations, cell.0)?.remove(&0).unwrap_or_default())
    }
}

/// The ways a changed relation is drawn differently for: all if its tags changed, otherwise those that
/// joined, left or have another role.
pub fn ways_touched(before: Option<&Relation>, after: Option<&Relation>) -> BTreeSet<i64> {
    let members = |r: Option<&Relation>| -> BTreeSet<(i64, String)> {
        r.filter(|r| is_parent(r))
            .iter()
            .flat_map(|r| &r.members)
            .filter(|m| m.object.kind == Kind::Way)
            .map(|m| (m.object.id, m.role.clone()))
            .collect()
    };
    let (old, new) = (members(before), members(after));
    if before.map(|r| &r.tags) != after.map(|r| &r.tags) {
        old.union(&new).map(|m| m.0).collect()
    } else {
        old.symmetric_difference(&new).map(|m| m.0).collect()
    }
}

pub fn relation_id(id: i64) -> ObjId {
    ObjId { kind: Kind::Relation, id }
}
