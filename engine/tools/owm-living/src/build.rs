//! Makes a store out of a PBF file, from nothing. On purpose it shares only the blocks' encoding with `apply`:
//! two ways to the same result are what makes comparing them worth something.
//!
//! A large country has far more than fits into memory. Only the nodes' positions are there all the time, packed;
//! the rest is sorted in files (`Sorter`).

use std::io;
use std::path::Path;

use crate::blocks::{
    INDEX_IDS, Index, Objects, RELATION_IDS, Relations, broken, encode_index, encode_relations, node_home,
    parents_block, way_home,
};
use crate::bytes::{Reader, Writer};
use crate::kv::{Key, Kv, PackWriter, Section};
use crate::model::{Kind, Node, ObjId, Object, Pos, Tags, Way};
use crate::pbf;
use crate::sorter::Sorter;

/// Nodes per packed block.
const BLOCK: usize = 64;
const NOWHERE: Pos = Pos { lon: 0, lat: 0 };

/// Every node's position, by id. Nodes come in this order in a PBF file, and those next to each other are mostly close
/// on the map too: written as differences, each takes 6 to 7 bytes instead of 16.
#[derive(Default)]
struct Positions {
    firsts: Vec<i64>,
    blocks: Vec<Box<[u8]>>,
    /// The block that isn't full yet, and the last node in it.
    open: Writer,
    last: Option<(i64, Pos)>,
    count: usize,
    /// A bit for each node: whether it is an object with tags or in a way.
    used: Vec<u64>,
}

/// The nodes of a block.
struct Nodes<'a>(Reader<'a>, i64, Pos);

impl Iterator for Nodes<'_> {
    type Item = (i64, Pos);

    fn next(&mut self) -> Option<(i64, Pos)> {
        let Nodes(r, id, pos) = self;
        if r.is_empty() {
            return None;
        }
        *id += r.i();
        *pos = Pos { lon: pos.lon.wrapping_add(r.i() as i32), lat: pos.lat.wrapping_add(r.i() as i32) };
        Some((*id, *pos))
    }
}

impl Positions {
    /// False if it isn't after the last one.
    fn push(&mut self, id: i64, pos: Pos, has_tags: bool) -> bool {
        if self.last.is_some_and(|last| last.0 >= id) {
            return false;
        }
        let mut last = self.last.unwrap_or((id, NOWHERE));
        if self.count.is_multiple_of(BLOCK) {
            self.close();
            self.firsts.push(id);
            last = (id, NOWHERE);
            self.used.push(0);
        }
        self.use_it(self.count, has_tags);
        self.open.i(id - last.0);
        self.open.i(pos.lon as i64 - last.1.lon as i64);
        self.open.i(pos.lat as i64 - last.1.lat as i64);
        self.last = Some((id, pos));
        self.count += 1;
        true
    }

    /// Before the first `find`.
    fn close(&mut self) {
        if !self.open.0.is_empty() {
            self.blocks.push(self.open.0.as_slice().into());
            self.open.0.clear();
        }
    }

    fn use_it(&mut self, number: usize, used: bool) {
        self.used[number / BLOCK] |= (used as u64) << (number % BLOCK);
    }

    fn block(&self, block: usize) -> Nodes<'_> {
        Nodes(Reader::new(&self.blocks[block]), self.firsts[block], NOWHERE)
    }

    /// Its number, and where it is.
    fn find(&self, id: i64) -> Option<(usize, Pos)> {
        let block = self.firsts.partition_point(|first| *first <= id).checked_sub(1)?;
        let (at, (_, pos)) = self.block(block).enumerate().find(|(_, node)| node.0 == id)?;
        Some((block * BLOCK + at, pos))
    }

    /// The nodes that no way has, without tags.
    fn alone(&self) -> impl Iterator<Item = (i64, Pos)> {
        self.used.iter().enumerate().flat_map(|(block, used)| {
            self.block(block).enumerate().filter(move |(at, _)| used >> at & 1 == 0).map(|(_, node)| node)
        })
    }

    /// Gives a way's nodes their positions, and remembers that they are in one.
    fn locate(&mut self, way: &mut Way) {
        for (id, pos) in &mut way.nodes {
            let found = self.find(*id);
            *pos = found.map(|f| f.1);
            if let Some((number, _)) = found {
                self.use_it(number, true);
            }
        }
    }
}

/// Builds the store in `dir`, which must be empty, from a PBF file. The caller commits, after `places::build`.
/// `memory`: about how many bytes to use for sorting. The nodes' positions come on top.
pub fn build(pbf_file: &Path, dir: &Path, memory: usize) -> io::Result<Kv> {
    build_from(|wanted, each| pbf::read(pbf_file, wanted, each), dir, memory)
}

/// `read` gives every object of the wanted kinds, by id, each time it is asked.
pub fn build_from(
    read: impl Fn(&[Kind], &mut dyn FnMut(Object)) -> io::Result<pbf::Header>,
    dir: &Path,
    memory: usize,
) -> io::Result<Kv> {
    let mut kv = Kv::open(dir)?;
    if !kv.keys().is_empty() {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "there is a store already"));
    }
    let mut writer = kv.start_pack()?;
    let sorter = |share: usize| Sorter::new(dir, memory / share);
    let mut positions = Positions::default();
    // by cell, then nodes before ways, then id
    let mut objects = sorter(2);
    let mut node_cells = sorter(4);
    let mut result = Ok(());
    let header = read(&[Kind::Node], &mut |o| {
        let Object::Node(node) = o else { return };
        then(&mut result, || {
            sorted(positions.push(node.id, node.pos, !node.tags.is_empty()))?;
            if node.tags.is_empty() {
                return Ok(());
            }
            let cell = node_home(node.pos).0;
            node_cells.push((number(node.id)?, cell), &[])?;
            objects.push((cell, order(Kind::Node, node.id)?), &pack_node(&node))
        });
    })?;
    result?;
    positions.close();

    let mut way_cells = sorter(8);
    let (mut result, mut last) = (Ok(()), None);
    read(&[Kind::Way], &mut |o| {
        let Object::Way(mut way) = o else { return };
        then(&mut result, || {
            sorted(last.replace(way.id).is_none_or(|last| last < way.id))?;
            positions.locate(&mut way);
            let cell = way_home(&way).0;
            way_cells.push((number(way.id)?, cell), &[])?;
            for (node, _) in &way.nodes {
                node_cells.push((number(*node)?, cell), &[])?;
            }
            objects.push((cell, order(Kind::Way, way.id)?), &pack_way(&way))
        });
    })?;
    result?;

    // the nodes without tags are objects of their own only if no way has them
    for (id, pos) in positions.alone() {
        let cell = node_home(pos).0;
        node_cells.push((number(id)?, cell), &[])?;
        let node = Node { id, version: 0, pos, tags: Tags::default() };
        objects.push((cell, order(Kind::Node, id)?), &pack_node(&node))?;
    }
    drop(positions);

    let mut open: (u64, Objects) = Default::default();
    for entry in objects.sorted()? {
        let ((cell, id), data) = entry?;
        if cell != open.0 {
            write_objects(&mut writer, &open)?;
            open = (cell, Objects::default());
        }
        match kind_and_id(id) {
            (Kind::Node, id) => drop(open.1.nodes.insert(id, unpack_node(id, &data)?)),
            (_, id) => drop(open.1.ways.insert(id, unpack_way(id, &data)?)),
        }
    }
    write_objects(&mut writer, &open)?;

    let mut parents = sorter(2);
    let mut block: (u64, Relations) = Default::default();
    let (mut result, mut last) = (Ok(()), None);
    read(&[Kind::Relation], &mut |o| {
        let Object::Relation(relation) = o else { return };
        then(&mut result, || {
            sorted(last.replace(relation.id).is_none_or(|last| last < relation.id))?;
            for m in &relation.members {
                // the kind is in the block's number too: it goes in front of the id
                let id = order(m.object.kind, m.object.id)?;
                parents.push((id, relation.id as u64), &[])?;
            }
            let at = (relation.id / RELATION_IDS) as u64;
            if at != block.0 {
                write_relations(&mut writer, &block)?;
                block = (at, Relations::new());
            }
            block.1.insert(relation.id, relation);
            Ok(())
        });
    })?;
    result?;
    write_relations(&mut writer, &block)?;

    let block_of = |id: u64| id / INDEX_IDS as u64;
    write_index(&mut writer, Section::NodeCells, node_cells, |id| (block_of(id), id as i64))?;
    write_index(&mut writer, Section::WayCells, way_cells, |id| (block_of(id), id as i64))?;
    write_index(&mut writer, Section::Parents, parents, |key| {
        let (kind, id) = kind_and_id(key);
        (parents_block(ObjId { kind, id }), id)
    })?;
    kv.sequence = header.sequence;
    kv.finish_first(writer)?;
    Ok(kv)
}

/// The reader of a file calls for each object and can't be stopped: after an error nothing more is done.
fn then(result: &mut io::Result<()>, next: impl FnOnce() -> io::Result<()>) {
    if result.is_ok() {
        *result = next();
    }
}

fn sorted(is: bool) -> io::Result<()> {
    if is { Ok(()) } else { Err(not_sorted()) }
}

fn not_sorted() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "the objects aren't sorted by id")
}

/// An object's place in a list of all kinds.
fn order(kind: Kind, id: i64) -> io::Result<u64> {
    Ok((kind as u64) << 62 | number(id)?)
}

fn number(id: i64) -> io::Result<u64> {
    let number = u64::try_from(id).ok().filter(|id| id >> 62 == 0);
    number.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "an id that OSM can't have"))
}

fn kind_and_id(order: u64) -> (Kind, i64) {
    (
        [Kind::Node, Kind::Way, Kind::Relation, Kind::Relation][(order >> 62) as usize],
        (order << 2 >> 2) as i64,
    )
}

fn pack_tags(tags: &Tags, out: &mut Writer) {
    out.u(tags.len() as u64);
    tags.iter().flat_map(|(k, v)| [k, v]).for_each(|s| out.bytes(s.as_bytes()));
}

fn unpack_tags(r: &mut Reader) -> io::Result<Tags> {
    let n = r.count();
    let mut text = || String::from_utf8(r.bytes().to_vec()).map_err(|_| broken());
    (0..n).map(|_| Ok((text()?, text()?))).collect::<io::Result<_>>().map(Tags::new)
}

fn pack_node(node: &Node) -> Vec<u8> {
    let mut out = Writer::default();
    out.u(node.version as u64);
    out.i(node.pos.lon as i64);
    out.i(node.pos.lat as i64);
    pack_tags(&node.tags, &mut out);
    out.0
}

fn unpack_node(id: i64, data: &[u8]) -> io::Result<Node> {
    let mut r = Reader::new(data);
    let version = r.u() as u32;
    let pos = Pos { lon: r.i() as i32, lat: r.i() as i32 };
    let node = Node { id, version, pos, tags: unpack_tags(&mut r)? };
    if r.ok() { Ok(node) } else { Err(broken()) }
}

fn pack_way(way: &Way) -> Vec<u8> {
    let mut out = Writer::default();
    out.u(way.version as u64);
    pack_tags(&way.tags, &mut out);
    let mut last = (0, NOWHERE);
    for (id, pos) in &way.nodes {
        // the lowest bit: whether the position is known
        out.i((id - last.0) << 1 | pos.is_some() as i64);
        last.0 = *id;
        if let Some(pos) = pos {
            out.i(pos.lon as i64 - last.1.lon as i64);
            out.i(pos.lat as i64 - last.1.lat as i64);
            last.1 = *pos;
        }
    }
    out.0
}

fn unpack_way(id: i64, data: &[u8]) -> io::Result<Way> {
    let mut r = Reader::new(data);
    let mut way = Way { id, version: r.u() as u32, tags: unpack_tags(&mut r)?, nodes: Vec::new() };
    let mut last = (0, NOWHERE);
    while !r.is_empty() {
        let step = r.i();
        last.0 += step >> 1;
        let known = step & 1 == 1;
        if known {
            last.1.lon = last.1.lon.wrapping_add(r.i() as i32);
            last.1.lat = last.1.lat.wrapping_add(r.i() as i32);
        }
        way.nodes.push((last.0, known.then_some(last.1)));
    }
    if r.ok() { Ok(way) } else { Err(broken()) }
}

fn write_objects(writer: &mut PackWriter, (cell, objects): &(u64, Objects)) -> io::Result<()> {
    if objects.is_empty() {
        return Ok(());
    }
    writer.add((Section::Objects, *cell), &objects.encode()?)
}

fn write_relations(writer: &mut PackWriter, (at, relations): &(u64, Relations)) -> io::Result<()> {
    if relations.is_empty() {
        return Ok(());
    }
    writer.add((Section::Relations, *at), &encode_relations(relations)?)
}

/// `entries`: by the first number of their keys, which `place` turns into block and id; the second is a value of its list.
fn write_index(
    writer: &mut PackWriter,
    section: Section,
    entries: Sorter,
    place: impl Fn(u64) -> (u64, i64),
) -> io::Result<()> {
    let (mut key, mut index): (Option<Key>, Index) = (None, Index::new());
    for entry in entries.sorted()? {
        let ((first, value), _) = entry?;
        let (block, id) = place(first);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_are_found_again() {
        let mut positions = Positions::default();
        let node = |i: i64| (i * i * 7 + 3, Pos { lon: (i * 91_337) as i32, lat: i32::MIN + i as i32 });
        for i in 0..1_000 {
            let (id, pos) = node(i);
            assert!(positions.push(id, pos, i % 10 == 0));
        }
        assert!(!positions.push(node(999).0, NOWHERE, false));
        positions.close();
        for i in 0..1_000 {
            assert_eq!(positions.find(node(i).0), Some((i as usize, node(i).1)));
        }
        assert!([0, 4, i64::MAX].into_iter().all(|id| positions.find(id).is_none()));
        let nodes = [3, 5, 77].map(|i| (node(i).0, None)).to_vec();
        let mut way = Way { id: 1, version: 1, tags: Tags::default(), nodes };
        way.nodes.push((4, None));
        positions.locate(&mut way);
        assert_eq!(way.nodes[2].1, Some(node(77).1));
        assert_eq!(way.nodes[3].1, None);
        assert_eq!(unpack_way(1, &pack_way(&way)).unwrap(), way);
        let alone: Vec<_> = positions.alone().collect();
        let expected = (0..1_000).filter(|i| i % 10 > 0 && ![3, 5, 77].contains(i)).map(node);
        assert_eq!(alone, expected.collect::<Vec<_>>());
    }
}
