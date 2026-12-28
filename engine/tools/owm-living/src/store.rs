//! OSM's current state, readable by place and by id.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use crate::blocks::{self, INDEX_IDS, Index, Objects, RELATION_IDS, Relations, parents_block};
use crate::cell::Cell;
use crate::kv::{Key, Kv, Section};
use crate::model::{Kind, Node, ObjId, Object, Pos, Relation, Way};

pub struct Store {
    pub kv: Kv,
}

impl Store {
    pub fn open(dir: &Path) -> io::Result<Store> {
        Ok(Store { kv: Kv::open(dir)? })
    }

    pub fn objects(&self, cell: Cell) -> io::Result<Objects> {
        match self.kv.get((Section::Objects, cell.0))? {
            Some(data) => Objects::decode(&data),
            None => Ok(Objects::default()),
        }
    }

    pub fn index(&self, section: Section, block: u64) -> io::Result<Index> {
        match self.kv.get((section, block))? {
            Some(data) => blocks::decode_index(&data),
            None => Ok(Index::new()),
        }
    }

    pub fn relations(&self, block: u64) -> io::Result<Relations> {
        match self.kv.get((Section::Relations, block))? {
            Some(data) => blocks::decode_relations(&data),
            None => Ok(Relations::new()),
        }
    }

    pub fn node_cells(&self, id: i64) -> io::Result<Vec<Cell>> {
        let mut index = self.index(Section::NodeCells, (id / INDEX_IDS) as u64)?;
        Ok(index.remove(&id).unwrap_or_default().into_iter().map(Cell).collect())
    }

    pub fn way(&self, id: i64) -> io::Result<Option<Way>> {
        let index = self.index(Section::WayCells, (id / INDEX_IDS) as u64)?;
        let Some(&cell) = index.get(&id).and_then(|cells| cells.first()) else { return Ok(None) };
        Ok(self.objects(Cell(cell))?.ways.remove(&id))
    }

    /// A node, tagged or not. Untagged ones have version 0: the store doesn't keep it.
    pub fn node(&self, id: i64) -> io::Result<Option<Node>> {
        let mut found = None;
        for cell in self.node_cells(id)? {
            let mut objects = self.objects(cell)?;
            if let Some(node) = objects.nodes.remove(&id) {
                return Ok(Some(node));
            }
            found = found.or_else(|| position_in(&objects, id));
        }
        Ok(found.map(|pos| Node { id, version: 0, pos, tags: Default::default() }))
    }

    pub fn relation(&self, id: i64) -> io::Result<Option<Relation>> {
        Ok(self.relations((id / RELATION_IDS) as u64)?.remove(&id))
    }

    pub fn get(&self, id: ObjId) -> io::Result<Option<Object>> {
        Ok(match id.kind {
            Kind::Node => self.node(id.id)?.map(Object::Node),
            Kind::Way => self.way(id.id)?.map(Object::Way),
            Kind::Relation => self.relation(id.id)?.map(Object::Relation),
        })
    }

    /// The relations an object is a direct member of, sorted.
    pub fn parents(&self, id: ObjId) -> io::Result<Vec<i64>> {
        let mut index = self.index(Section::Parents, parents_block(id))?;
        Ok(index.remove(&id.id).unwrap_or_default().into_iter().map(|id| id as i64).collect())
    }
}

/// The position of an untagged node from a way that has it.
pub fn position_in(objects: &Objects, id: i64) -> Option<Pos> {
    objects.ways.values().flat_map(|w| &w.nodes).find(|n| n.0 == id).and_then(|n| n.1)
}

/// What a comparison of two stores found.
#[derive(Default, Debug)]
pub struct Difference {
    pub blocks: usize,
    /// Blocks that aren't equal, or only in one of the two.
    pub different: Vec<Key>,
}

/// The judge: a store that took changes has to be equal, byte by byte, to one built from the data
/// those changes lead to.
pub fn compare(a: &Store, b: &Store) -> io::Result<Difference> {
    let mut keys: BTreeMap<Key, ()> = BTreeMap::new();
    keys.extend(a.kv.keys().into_iter().chain(b.kv.keys()).map(|k| (k, ())));
    let mut difference = Difference { blocks: keys.len(), different: Vec::new() };
    for key in keys.into_keys() {
        if a.kv.get(key)? != b.kv.get(key)? {
            difference.different.push(key);
        }
    }
    Ok(difference)
}

/// The objects in blocks that differ: what each of the two stores has instead. Not the ones that only are in
/// another block.
pub fn different_objects(a: &Store, b: &Store, blocks: &[Key]) -> io::Result<Vec<[Option<Object>; 2]>> {
    let mut objects: BTreeMap<ObjId, [Option<Object>; 2]> = BTreeMap::new();
    for (section, number) in blocks {
        for (side, store) in [a, b].into_iter().enumerate() {
            let mut add = |object: Object| {
                let sides = objects.entry(object.id()).or_default();
                sides[side] = Some(object);
            };
            match section {
                Section::Objects => {
                    let block = store.objects(Cell(*number))?;
                    block.nodes.into_values().for_each(|n| add(Object::Node(n)));
                    block.ways.into_values().for_each(|w| add(Object::Way(w)));
                }
                Section::Relations => {
                    store.relations(*number)?.into_values().for_each(|r| add(Object::Relation(r)));
                }
                _ => {}
            }
        }
    }
    Ok(objects.into_values().filter(|[a, b]| a != b).collect())
}
