//! Makes a store out of a PBF file, from nothing. On purpose it shares only the blocks' encoding with `apply`:
//! two ways to the same result are what makes comparing them worth something.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use crate::blocks::{
    INDEX_IDS, Index, Objects, RELATION_IDS, Relations, encode_index, encode_relations, node_home,
    parents_block, way_home,
};
use crate::cell::Cell;
use crate::kv::{Key, Kv, PackWriter, Section};
use crate::model::{Kind, Node, Object, Pos, Way};
use crate::pbf;

/// Every node's position, by id. Nodes come in this order in a PBF file.
#[derive(Default)]
struct Positions {
    ids: Vec<i64>,
    positions: Vec<Pos>,
    /// Whether a way has the node.
    used: Vec<bool>,
}

impl Positions {
    fn find(&self, id: i64) -> Option<usize> {
        self.ids.binary_search(&id).ok()
    }
}

/// Builds the store in `dir`, which must be empty, from a PBF file. The caller commits, after `places::build`. Ways are read in `parts` rounds: more
/// take longer and less memory.
pub fn build(pbf_file: &Path, dir: &Path, parts: usize) -> io::Result<Kv> {
    build_from(|wanted, each| pbf::read(pbf_file, wanted, each), dir, parts)
}

/// `read` gives every object of the wanted kinds, by id, each time it is asked.
pub fn build_from(
    read: impl Fn(&[Kind], &mut dyn FnMut(Object)) -> io::Result<pbf::Header>,
    dir: &Path,
    parts: usize,
) -> io::Result<Kv> {
    let mut kv = Kv::open(dir)?;
    if !kv.keys().is_empty() {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "there is a store already"));
    }
    let mut positions = Positions::default();
    let mut tagged: Vec<Node> = Vec::new();
    let mut unsorted = false;
    let header = read(&[Kind::Node], &mut |o| {
        let Object::Node(node) = o else { return };
        unsorted |= positions.ids.last().is_some_and(|last| *last >= node.id);
        positions.ids.push(node.id);
        positions.positions.push(node.pos);
        if !node.tags.is_empty() {
            tagged.push(node);
        }
    })?;
    if unsorted {
        return Err(not_sorted());
    }
    positions.used = vec![false; positions.ids.len()];

    // where every way goes, and which nodes are in ways
    let mut way_cells: Vec<(i64, Cell)> = Vec::new();
    read(&[Kind::Way], &mut |o| {
        let Object::Way(mut way) = o else { return };
        unsorted |= way_cells.last().is_some_and(|last| last.0 >= way.id);
        locate(&mut way, &positions);
        for (id, _) in &way.nodes {
            if let Some(at) = positions.find(*id) {
                positions.used[at] = true;
            }
        }
        way_cells.push((way.id, way_home(&way)));
    })?;
    if unsorted {
        return Err(not_sorted());
    }

    // the nodes that are objects of their own: tagged, or in no way
    let mut points: Vec<(Cell, Node)> = tagged.into_iter().map(|n| (node_home(n.pos), n)).collect();
    let mut is_tagged = points.iter().map(|(_, n)| n.id).collect::<Vec<_>>().into_iter().peekable();
    for (at, id) in positions.ids.iter().enumerate() {
        let tagged = is_tagged.next_if_eq(id).is_some();
        if !tagged && !positions.used[at] {
            let pos = positions.positions[at];
            points.push((node_home(pos), Node { id: *id, version: 0, pos, tags: Default::default() }));
        }
    }
    points.sort_by_key(|(cell, n)| (*cell, n.id));

    let mut writer = kv.start_pack()?;
    let mut node_cells: Vec<(i64, Cell)> = points.iter().map(|(cell, n)| (n.id, *cell)).collect();
    let mut points = points.into_iter().peekable();
    let bounds = part_bounds(&way_cells, &points.clone().map(|p| p.0).collect::<Vec<_>>(), parts);
    for (from, to) in bounds {
        let mut cells: BTreeMap<Cell, Objects> = BTreeMap::new();
        while let Some((cell, node)) = points.next_if(|(cell, _)| *cell < to) {
            cells.entry(cell).or_default().nodes.insert(node.id, node);
        }
        read(&[Kind::Way], &mut |o| {
            let Object::Way(mut way) = o else { return };
            let cell = match way_cells.binary_search_by_key(&way.id, |w| w.0) {
                Ok(at) => way_cells[at].1,
                Err(_) => return,
            };
            if from <= cell && cell < to {
                locate(&mut way, &positions);
                cells.entry(cell).or_default().ways.insert(way.id, way);
            }
        })?;
        for (cell, objects) in cells {
            node_cells.extend(objects.ways.values().flat_map(|w| &w.nodes).map(|n| (n.0, cell)));
            writer.add((Section::Objects, cell.0), &objects.encode()?)?;
        }
    }
    drop(positions);

    let mut parents: Vec<((u64, i64), u64)> = Vec::new();
    let mut block: (u64, Relations) = Default::default();
    let mut result = Ok(());
    read(&[Kind::Relation], &mut |o| {
        let Object::Relation(relation) = o else { return };
        parents.extend(
            relation.members.iter().map(|m| ((parents_block(m.object), m.object.id), relation.id as u64)),
        );
        let at = (relation.id / RELATION_IDS) as u64;
        if at != block.0 && result.is_ok() {
            result = write_relations(&mut writer, &block);
            block = (at, Relations::new());
        }
        block.1.insert(relation.id, relation);
    })?;
    result?;
    write_relations(&mut writer, &block)?;

    node_cells.sort_unstable();
    let node_cells = node_cells.into_iter().map(|(id, cell)| (((id / INDEX_IDS) as u64, id), cell.0));
    write_index(&mut writer, Section::NodeCells, node_cells)?;
    let way_cells = way_cells.into_iter().map(|(id, cell)| (((id / INDEX_IDS) as u64, id), cell.0));
    write_index(&mut writer, Section::WayCells, way_cells)?;
    parents.sort_unstable();
    write_index(&mut writer, Section::Parents, parents.into_iter())?;
    kv.sequence = header.sequence;
    kv.finish_first(writer)?;
    Ok(kv)
}

fn not_sorted() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "the objects aren't sorted by id")
}

fn locate(way: &mut Way, positions: &Positions) {
    for (id, pos) in &mut way.nodes {
        *pos = positions.find(*id).map(|at| positions.positions[at]);
    }
}

/// Cuts the cells into ranges with about as many ways.
fn part_bounds(ways: &[(i64, Cell)], points: &[Cell], parts: usize) -> Vec<(Cell, Cell)> {
    let mut cells: Vec<Cell> = ways.iter().map(|w| w.1).chain(points.iter().copied()).collect();
    cells.sort_unstable();
    let mut cuts: Vec<Cell> =
        (1..parts).filter_map(|p| cells.get(cells.len() * p / parts).copied()).collect();
    cuts.push(Cell(u64::MAX));
    cuts.dedup();
    let mut from = Cell(0);
    cuts.into_iter().map(|to| (std::mem::replace(&mut from, to), to)).collect()
}

fn write_relations(writer: &mut PackWriter, (at, relations): &(u64, Relations)) -> io::Result<()> {
    if relations.is_empty() {
        return Ok(());
    }
    writer.add((Section::Relations, *at), &encode_relations(relations)?)
}

/// `entries`: block and id, and one value of its list; sorted.
fn write_index(
    writer: &mut PackWriter,
    section: Section,
    entries: impl Iterator<Item = ((u64, i64), u64)>,
) -> io::Result<()> {
    let (mut key, mut index): (Option<Key>, Index) = (None, Index::new());
    for ((block, id), value) in entries {
        if key != Some((section, block)) {
            if let Some(key) = key {
                writer.add(key, &encode_index(&index)?)?;
            }
            key = Some((section, block));
            index.clear();
        }
        let list = index.entry(id).or_default();
        if list.last() != Some(&value) {
            list.push(value);
        }
    }
    match key {
        Some(key) => writer.add(key, &encode_index(&index)?),
        None => Ok(()),
    }
}
