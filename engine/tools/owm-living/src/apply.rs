//! Takes OSM's changes into the store: only the blocks they touch are read and written.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io;

use crate::blocks::{
    INDEX_IDS, Index, Objects, RELATION_IDS, Relations, encode_index, encode_relations, node_home,
    parents_block, way_home,
};
use crate::cell::Cell;
use crate::kv::Section;
use crate::model::{Kind, Node, ObjId, Object, Pos, Relation, Tags, Way};
use crate::osc::Change;
use crate::store::Store;

/// What a batch of changes did: every object that isn't the same as before, with what it was. A way is
/// here too when only a node of it moved. An untagged node is only here when it is in no way.
#[derive(Default, Debug)]
pub struct Delta {
    pub before: BTreeMap<ObjId, Option<Object>>,
}

/// An open block of objects, with a way from each node to the ways that have it.
struct OpenCell {
    objects: Objects,
    ways_of: HashMap<i64, Vec<i64>>,
    dirty: bool,
}

impl OpenCell {
    fn new(objects: Objects) -> OpenCell {
        let mut ways_of: HashMap<i64, Vec<i64>> = HashMap::new();
        for way in objects.ways.values() {
            for (node, _) in &way.nodes {
                ways_of.entry(*node).or_default().push(way.id);
            }
        }
        OpenCell { objects, ways_of, dirty: false }
    }

    fn insert_way(&mut self, way: Way) {
        for (node, _) in &way.nodes {
            self.ways_of.entry(*node).or_default().push(way.id);
        }
        self.objects.ways.insert(way.id, way);
        self.dirty = true;
    }

    fn take_way(&mut self, id: i64) -> Option<Way> {
        let way = self.objects.ways.remove(&id)?;
        for (node, _) in &way.nodes {
            if let Some(ways) = self.ways_of.get_mut(node) {
                ways.retain(|w| *w != id);
            }
        }
        self.dirty = true;
        Some(way)
    }

    fn has_way_with(&self, node: i64) -> bool {
        self.ways_of.get(&node).is_some_and(|ways| !ways.is_empty())
    }

    fn position(&self, node: i64) -> Option<Pos> {
        if let Some(node) = self.objects.nodes.get(&node) {
            return Some(node.pos);
        }
        let way = self.objects.ways.get(self.ways_of.get(&node)?.first()?)?;
        way.nodes.iter().find(|n| n.0 == node)?.1
    }
}

struct Edit<'a> {
    store: &'a Store,
    cells: BTreeMap<Cell, OpenCell>,
    indexes: BTreeMap<(Section, u64), (Index, bool)>,
    relations: BTreeMap<u64, (Relations, bool)>,
    delta: Delta,
}

impl Edit<'_> {
    fn cell(&mut self, cell: Cell) -> io::Result<&mut OpenCell> {
        match self.cells.entry(cell) {
            std::collections::btree_map::Entry::Occupied(e) => Ok(e.into_mut()),
            std::collections::btree_map::Entry::Vacant(e) => {
                Ok(e.insert(OpenCell::new(self.store.objects(cell)?)))
            }
        }
    }

    fn index(&mut self, section: Section, block: u64) -> io::Result<&mut (Index, bool)> {
        match self.indexes.entry((section, block)) {
            std::collections::btree_map::Entry::Occupied(e) => Ok(e.into_mut()),
            std::collections::btree_map::Entry::Vacant(e) => {
                Ok(e.insert((self.store.index(section, block)?, false)))
            }
        }
    }

    fn list(&mut self, section: Section, block: u64, id: i64) -> io::Result<Vec<u64>> {
        Ok(self.index(section, block)?.0.get(&id).cloned().unwrap_or_default())
    }

    /// Sets an id's list. An empty one removes the id.
    fn set_list(&mut self, section: Section, block: u64, id: i64, list: Vec<u64>) -> io::Result<()> {
        let (index, dirty) = self.index(section, block)?;
        let old = if list.is_empty() { index.remove(&id) } else { index.insert(id, list.clone()) };
        *dirty |= old.unwrap_or_default() != list;
        Ok(())
    }

    fn node_cells(&mut self, id: i64) -> io::Result<Vec<Cell>> {
        Ok(self.list(Section::NodeCells, (id / INDEX_IDS) as u64, id)?.into_iter().map(Cell).collect())
    }

    fn way_cell(&mut self, id: i64) -> io::Result<Option<Cell>> {
        Ok(self.list(Section::WayCells, (id / INDEX_IDS) as u64, id)?.first().map(|c| Cell(*c)))
    }

    fn position(&mut self, node: i64) -> io::Result<Option<Pos>> {
        for cell in self.node_cells(node)? {
            if let Some(pos) = self.cell(cell)?.position(node) {
                return Ok(Some(pos));
            }
        }
        Ok(None)
    }

    fn take_way(&mut self, id: i64) -> io::Result<Option<Way>> {
        match self.way_cell(id)? {
            Some(cell) => Ok(self.cell(cell)?.take_way(id)),
            None => Ok(None),
        }
    }

    fn was(&mut self, id: ObjId, before: Option<Object>) {
        self.delta.before.entry(id).or_insert(before);
    }
}

/// Applies a batch: all of it, or on an error nothing (the caller commits). Of several changes to one
/// object only the last counts.
pub fn apply(store: &mut Store, changes: Vec<Change>) -> io::Result<Delta> {
    let mut nodes: BTreeMap<i64, Option<Node>> = BTreeMap::new();
    let mut ways: BTreeMap<i64, Option<Way>> = BTreeMap::new();
    let mut relations: BTreeMap<i64, Option<Relation>> = BTreeMap::new();
    for change in changes {
        match change {
            Change::Set(Object::Node(n)) => drop(nodes.insert(n.id, Some(n))),
            Change::Set(Object::Way(w)) => drop(ways.insert(w.id, Some(w))),
            Change::Set(Object::Relation(r)) => drop(relations.insert(r.id, Some(r))),
            Change::Delete(ObjId { kind: Kind::Node, id }) => drop(nodes.insert(id, None)),
            Change::Delete(ObjId { kind: Kind::Way, id }) => drop(ways.insert(id, None)),
            Change::Delete(ObjId { kind: Kind::Relation, id }) => drop(relations.insert(id, None)),
        }
    }
    let mut edit = Edit {
        store,
        cells: BTreeMap::new(),
        indexes: BTreeMap::new(),
        relations: BTreeMap::new(),
        delta: Delta::default(),
    };
    apply_ways_and_nodes(&mut edit, nodes, ways)?;
    apply_relations(&mut edit, relations)?;

    {
        let ids: usize = edit.indexes.values().map(|i| i.0.len()).sum();
        let refs: usize = edit.cells.values().flat_map(|c| c.objects.ways.values()).map(|w| w.nodes.len()).sum();
        crate::mem::phase(&format!("edit cells {} refs {refs} indexes {} ids {ids} relations {} before {}", edit.cells.len(), edit.indexes.len(), edit.relations.len(), edit.delta.before.len()));
    }
    let Edit { cells, indexes, relations, delta, .. } = edit;
    for (cell, open) in cells.into_iter().filter(|(_, open)| open.dirty) {
        store.kv.put((Section::Objects, cell.0), open.objects.encode()?)?;
    }
    for (key, (index, _)) in indexes.into_iter().filter(|(_, (_, dirty))| *dirty) {
        store.kv.put(key, encode_index(&index)?)?;
    }
    for (block, (relations, _)) in relations.into_iter().filter(|(_, (_, dirty))| *dirty) {
        store.kv.put((Section::Relations, block), encode_relations(&relations)?)?;
    }
    Ok(delta)
}

fn apply_ways_and_nodes(
    edit: &mut Edit,
    nodes: BTreeMap<i64, Option<Node>>,
    mut ways: BTreeMap<i64, Option<Way>>,
) -> io::Result<()> {
    // ways that aren't in the batch, but one of their nodes is
    let mut moved: BTreeSet<i64> = BTreeSet::new();
    for id in nodes.keys() {
        for cell in edit.node_cells(*id)? {
            moved.extend(edit.cell(cell)?.ways_of.get(id).into_iter().flatten());
        }
    }
    moved.retain(|id| !ways.contains_key(id));

    // every position that is needed, looked up while the old ways are still there
    let mut positions: HashMap<i64, Option<Pos>> =
        nodes.iter().map(|(id, node)| (*id, node.as_ref().map(|n| n.pos))).collect();
    for way in ways.values().flatten() {
        for (id, _) in &way.nodes {
            if !positions.contains_key(id) {
                let pos = edit.position(*id)?;
                positions.insert(*id, pos);
            }
        }
    }

    // out with the old ways
    let mut affected: BTreeSet<i64> = nodes.keys().copied().collect();
    let mut new_ways: Vec<Way> = Vec::new();
    for id in ways.keys().copied().chain(moved.iter().copied()).collect::<Vec<_>>() {
        let old = edit.take_way(id)?;
        for (node, pos) in old.iter().flat_map(|w| &w.nodes) {
            affected.insert(*node);
            positions.entry(*node).or_insert(*pos);
        }
        match ways.remove(&id) {
            Some(new) => new_ways.extend(new),
            None => new_ways.extend(old.clone()),
        }
        edit.was(ObjId { kind: Kind::Way, id }, old.map(Object::Way));
        edit.set_list(Section::WayCells, (id / INDEX_IDS) as u64, id, Vec::new())?;
    }

    // in with the new ones
    let mut also_in: HashMap<i64, Vec<Cell>> = HashMap::new();
    for mut way in new_ways {
        for (id, pos) in &mut way.nodes {
            *pos = positions.get(id).copied().flatten();
        }
        let cell = way_home(&way);
        for (id, _) in &way.nodes {
            affected.insert(*id);
            also_in.entry(*id).or_default().push(cell);
        }
        edit.set_list(Section::WayCells, (way.id / INDEX_IDS) as u64, way.id, vec![cell.0])?;
        edit.cell(cell)?.insert_way(way);
    }

    // which nodes are objects of their own now, and where each node is found
    for id in affected {
        let mut cells = edit.node_cells(id)?;
        let mut old = None;
        for cell in &cells {
            old = old.or(edit.cell(*cell)?.objects.nodes.get(&id).map(|n| (*cell, n.clone())));
        }
        cells.extend(also_in.remove(&id).unwrap_or_default());
        let mut in_ways = Vec::new();
        for cell in cells {
            if edit.cell(cell)?.has_way_with(id) {
                in_ways.push(cell.0);
            }
        }
        let now = match nodes.get(&id) {
            Some(node) => node.clone(),
            None => old.as_ref().map(|(_, n)| n.clone()).or_else(|| {
                let pos = positions.get(&id).copied().flatten()?;
                Some(Node { id, version: 0, pos, tags: Tags::default() })
            }),
        };
        let now = now.filter(|n| !n.tags.is_empty() || in_ways.is_empty()).map(|mut n| {
            if n.tags.is_empty() {
                n.version = 0;
            }
            (node_home(n.pos), n)
        });
        if let Some((cell, _)) = &now {
            in_ways.push(cell.0);
        }
        in_ways.sort_unstable();
        in_ways.dedup();
        edit.set_list(Section::NodeCells, (id / INDEX_IDS) as u64, id, in_ways)?;
        if old != now {
            if let Some((cell, _)) = &old {
                let cell = edit.cell(*cell)?;
                cell.objects.nodes.remove(&id);
                cell.dirty = true;
            }
            if let Some((cell, node)) = now {
                let cell = edit.cell(cell)?;
                cell.objects.nodes.insert(id, node);
                cell.dirty = true;
            }
            edit.was(ObjId { kind: Kind::Node, id }, old.map(|(_, n)| Object::Node(n)));
        }
    }
    Ok(())
}

fn apply_relations(edit: &mut Edit, relations: BTreeMap<i64, Option<Relation>>) -> io::Result<()> {
    for (id, new) in relations {
        let block = (id / RELATION_IDS) as u64;
        if !edit.relations.contains_key(&block) {
            let relations = edit.store.relations(block)?;
            edit.relations.insert(block, (relations, false));
        }
        let Some((relations, dirty)) = edit.relations.get_mut(&block) else { continue };
        *dirty = true;
        let members = |r: &Option<Relation>| -> BTreeSet<ObjId> {
            r.iter().flat_map(|r| &r.members).map(|m| m.object).collect()
        };
        let new_members = members(&new);
        let old = match new {
            Some(new) => relations.insert(id, new),
            None => relations.remove(&id),
        };
        let old_members = members(&old);
        for member in old_members.symmetric_difference(&new_members) {
            let mut parents = edit.list(Section::Parents, parents_block(*member), member.id)?;
            parents.retain(|p| *p != id as u64);
            if new_members.contains(member) {
                parents.push(id as u64);
                parents.sort_unstable();
            }
            edit.set_list(Section::Parents, parents_block(*member), member.id, parents)?;
        }
        edit.was(ObjId { kind: Kind::Relation, id }, old.map(Object::Relation));
    }
    Ok(())
}
