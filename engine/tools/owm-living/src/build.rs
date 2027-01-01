//! Makes a store out of a PBF file, from nothing. On purpose it shares only the blocks' encoding with `apply`:
//! two ways to the same result are what makes comparing them worth something.
//!
//! A large country has far more than fits into memory: the nodes' positions are in a file (`Positions`), and the rest is
//! sorted in files (`Sorter`).

use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Seek, Write};
use std::ops::Range;
use std::os::unix::fs::FileExt;
use std::path::Path;

use crate::blocks::{
    INDEX_IDS, Index, Objects, RELATION_IDS, Relations, broken, encode_index, encode_relations, node_home,
    parents_block, way_home,
};
use crate::bytes::{Reader, Writer};
use crate::kv::{Key, Kv, PackWriter, Section};
use crate::model::{Kind, Node, ObjId, Object, Pos, Tags, Way};
use crate::pbf;
use crate::sorter::{Sorter, temporary};

/// Nodes per packed block.
const BLOCK: usize = 64;
const NOWHERE: Pos = Pos { lon: 0, lat: 0 };
/// Blocks this close to each other (bytes) are read together, up to so many bytes at once.
const NEAR: u64 = 64 << 10;
const MOST_READ: u64 = 4 << 20;

/// Every node's position, by id, in a file: for a continent they are more than fits into memory. Nodes come in this
/// order in a PBF file, and those next to each other are mostly close on the map too: written as differences, each
/// takes 6 to 7 bytes instead of 16. In memory is only what finds a block, less than half a byte for each node.
struct Positions {
    file: BufWriter<File>,
    /// Of each block: its first node, and where it starts in the file.
    firsts: Vec<i64>,
    starts: Vec<u64>,
    /// How long the file is.
    end: u64,
    /// The last node, and its bytes.
    last: Option<(i64, Pos)>,
    bytes: Writer,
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
    fn new(dir: &Path) -> io::Result<Positions> {
        let file = BufWriter::with_capacity(1 << 20, temporary(dir)?);
        let (firsts, starts, used) = Default::default();
        Ok(Positions { file, firsts, starts, end: 0, last: None, bytes: Writer::default(), count: 0, used })
    }

    /// An error if it isn't after the last one.
    fn push(&mut self, id: i64, pos: Pos, has_tags: bool) -> io::Result<()> {
        sorted(self.last.is_none_or(|last| last.0 < id))?;
        let mut last = self.last.unwrap_or((id, NOWHERE));
        if self.count.is_multiple_of(BLOCK) {
            self.firsts.push(id);
            self.starts.push(self.end);
            self.used.push(0);
            last = (id, NOWHERE);
        }
        self.use_it(self.count, has_tags);
        self.bytes.0.clear();
        self.bytes.i(id - last.0);
        self.bytes.i(pos.lon as i64 - last.1.lon as i64);
        self.bytes.i(pos.lat as i64 - last.1.lat as i64);
        self.file.write_all(&self.bytes.0)?;
        self.end += self.bytes.0.len() as u64;
        self.last = Some((id, pos));
        self.count += 1;
        Ok(())
    }

    fn use_it(&mut self, number: usize, used: bool) {
        self.used[number / BLOCK] |= (used as u64) << (number % BLOCK);
    }

    /// Where a block is in the file.
    fn place(&self, block: usize) -> Range<u64> {
        self.starts[block]..self.starts.get(block + 1).copied().unwrap_or(self.end)
    }

    /// The nodes of a block. `data`: a piece of the file with all of it, `from` where the piece starts.
    fn nodes<'a>(&self, block: usize, data: &'a [u8], from: u64) -> Nodes<'a> {
        let Range { start, end } = self.place(block);
        Nodes(Reader::new(&data[(start - from) as usize..(end - from) as usize]), self.firsts[block], NOWHERE)
    }

    /// The positions of the nodes that ways want, by their numbers in `Ways`, and remembers that they are in one. The file
    /// is read from the front to the back, once for all of them: looking for each by itself would read all over it.
    fn locate(&mut self, wanted: &mut [Wanted]) -> io::Result<Vec<Option<Pos>>> {
        self.file.flush()?;
        let mut positions = vec![None; wanted.len()];
        wanted.sort_unstable();
        // before the first node there is nothing
        let known =
            wanted.partition_point(|w| self.firsts.first().is_none_or(|first| w.id() < *first as u64));
        let mut wanted = &wanted[known..];
        let (mut data, mut blocks) = (Vec::new(), Vec::new());
        let mut last = 0;
        while !wanted.is_empty() {
            // the blocks to read at once, and how many of the nodes are in them
            last = self.block_of(wanted[0].id(), last);
            let mut piece = self.place(last);
            blocks.clear();
            blocks.push(last);
            let mut here = 1;
            while let Some(w) = wanted.get(here) {
                let block = self.block_of(w.id(), last);
                if block != last {
                    let place = self.place(block);
                    if place.start > piece.end + NEAR || place.end > piece.start + MOST_READ {
                        break;
                    }
                    piece.end = place.end;
                    blocks.push(block);
                    last = block;
                }
                here += 1;
            }
            data.resize((piece.end - piece.start) as usize, 0);
            self.file.get_ref().read_exact_at(&mut data, piece.start)?;
            let (found, rest) = wanted.split_at(here);
            wanted = rest;
            let mut found = found.iter().peekable();
            for block in &blocks {
                for (at, (id, pos)) in self.nodes(*block, &data, piece.start).enumerate() {
                    while found.next_if(|w| w.id() < id as u64).is_some() {}
                    while let Some(w) = found.next_if(|w| w.id() == id as u64) {
                        positions[w.2 as usize] = Some(pos);
                        self.use_it(block * BLOCK + at, true);
                    }
                }
            }
        }
        Ok(positions)
    }

    /// The block a node would be in. `from`: it isn't in one before this.
    fn block_of(&self, id: u64, from: usize) -> usize {
        // mostly it is close: steps that double, then between the last two
        let mut step = 1;
        while self.firsts.get(from + step).is_some_and(|first| *first as u64 <= id) {
            step *= 2;
        }
        let end = (from + step).min(self.firsts.len());
        from + self.firsts[from..end].partition_point(|first| *first as u64 <= id).saturating_sub(1)
    }

    /// The nodes that no way has, without tags.
    fn alone(mut self, mut each: impl FnMut(i64, Pos) -> io::Result<()>) -> io::Result<()> {
        self.file.flush()?;
        let mut from = 0;
        let mut data = Vec::new();
        while from < self.firsts.len() {
            let start = self.starts[from];
            let to = self.starts.partition_point(|s| *s <= start + MOST_READ).max(from + 1);
            data.resize((self.place(to - 1).end - start) as usize, 0);
            self.file.get_ref().read_exact_at(&mut data, start)?;
            for block in from..to {
                let used = self.used[block];
                for (_, (id, pos)) in
                    self.nodes(block, &data, start).enumerate().filter(|(at, _)| used >> at & 1 == 0)
                {
                    each(id, pos)?;
                }
            }
            from = to;
        }
        Ok(())
    }
}

/// A node of a way: its id in two halves, so that it takes 12 bytes instead of 16, and its number among all in `Ways`.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Wanted(u32, u32, u32);

impl Wanted {
    fn new(id: u64, at: u32) -> Wanted {
        Wanted((id >> 32) as u32, id as u32, at)
    }

    fn id(self) -> u64 {
        (self.0 as u64) << 32 | self.1 as u64
    }
}

/// Ways that wait for the positions of their nodes. Each time all positions are read, so as many as possible wait
/// together: in memory are only the ids of their nodes, and the ways themselves in a file.
struct Ways {
    file: BufWriter<File>,
    count: usize,
    wanted: Vec<Wanted>,
    /// So many nodes at once.
    most: usize,
}

impl Ways {
    fn new(dir: &Path, memory: usize) -> io::Result<Ways> {
        let most = (memory / (size_of::<Wanted>() + size_of::<Option<Pos>>())).min(u32::MAX as usize);
        let file = BufWriter::with_capacity(1 << 20, temporary(dir)?);
        Ok(Ways { file, count: 0, wanted: Vec::new(), most })
    }

    fn has_room(&self, way: &Way) -> bool {
        self.count == 0 || self.wanted.len() + way.nodes.len() <= self.most
    }

    fn push(&mut self, way: &Way) -> io::Result<()> {
        for (id, _) in &way.nodes {
            // now, because `pack_way` has no room for others: they could come back as another node
            self.wanted.push(Wanted::new(number(*id)?, self.wanted.len() as u32));
        }
        let data = pack_way(way);
        self.file.write_all(&way.id.to_le_bytes())?;
        self.file.write_all(&(data.len() as u64).to_le_bytes())?;
        self.file.write_all(&data)?;
        self.count += 1;
        Ok(())
    }

    /// Gives them all back, in the same order and with positions.
    fn locate(
        &mut self,
        positions: &mut Positions,
        mut each: impl FnMut(Way) -> io::Result<()>,
    ) -> io::Result<()> {
        let mut found = positions.locate(&mut self.wanted)?.into_iter();
        self.wanted.clear();
        self.file.rewind()?;
        let mut file = BufReader::with_capacity(1 << 20, self.file.get_ref());
        for _ in 0..std::mem::take(&mut self.count) {
            let (mut id, mut len) = ([0; 8], [0; 8]);
            file.read_exact(&mut id)?;
            file.read_exact(&mut len)?;
            let mut data = vec![0; u64::from_le_bytes(len) as usize];
            file.read_exact(&mut data)?;
            let mut way = unpack_way(i64::from_le_bytes(id), &data)?;
            for (node, pos) in way.nodes.iter_mut().zip(&mut found) {
                node.1 = pos;
            }
            each(way)?;
        }
        self.file.rewind()
    }
}

/// Builds the store in `dir`, which must be empty, from one or several PBF files. The caller commits, after `places::build`.
/// `memory`: about how many bytes to use, for sorting and for the ways whose nodes are looked up together (with twice as
/// much the positions are read half as often). What finds a node's position comes on top, less than half a byte for each.
pub fn build(pbf_files: &[&Path], dir: &Path, memory: usize) -> io::Result<Kv> {
    build_from(|wanted, each| pbf::read_all(pbf_files, wanted, each), dir, memory)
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
    // (changes can have removed everything from one that had them)
    (kv.tiles, kv.records, kv.prepared) = (None, None, None);
    let mut writer = kv.start_pack()?;
    let sorter = |share: usize| Sorter::new(dir, memory / share);
    let mut positions = Positions::new(dir)?;
    // by cell, then nodes before ways, then id
    let mut objects = sorter(4);
    let mut node_cells = sorter(8);
    let mut result = Ok(());
    let header = read(&[Kind::Node], &mut |o| {
        let Object::Node(node) = o else { return };
        then(&mut result, || {
            positions.push(node.id, node.pos, !node.tags.is_empty())?;
            if node.tags.is_empty() {
                return Ok(());
            }
            let cell = node_home(node.pos).0;
            node_cells.push((number(node.id)?, cell), &[])?;
            objects.push((cell, order(Kind::Node, node.id)?), &pack_node(&node))
        });
    })?;
    result?;

    let mut way_cells = sorter(8);
    let mut take = |ways: &mut Ways| {
        ways.locate(&mut positions, |way| {
            let cell = way_home(&way).0;
            way_cells.push((number(way.id)?, cell), &[])?;
            for (node, _) in &way.nodes {
                node_cells.push((number(*node)?, cell), &[])?;
            }
            objects.push((cell, order(Kind::Way, way.id)?), &pack_way(&way))
        })
    };
    let mut ways = Ways::new(dir, memory / 2)?;
    let (mut result, mut last) = (Ok(()), None);
    read(&[Kind::Way], &mut |o| {
        let Object::Way(way) = o else { return };
        then(&mut result, || {
            sorted(last.replace(way.id).is_none_or(|last| last < way.id))?;
            if !ways.has_room(&way) {
                take(&mut ways)?;
            }
            ways.push(&way)
        });
    })?;
    result?;
    take(&mut ways)?;
    drop(ways);

    // the nodes without tags are objects of their own only if no way has them
    positions.alone(|id, pos| {
        let cell = node_home(pos).0;
        node_cells.push((number(id)?, cell), &[])?;
        let node = Node { id, version: 0, pos, tags: Tags::default() };
        objects.push((cell, order(Kind::Node, id)?), &pack_node(&node))
    })?;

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
        let node = |i: i64| (i * i * 7 + 3, Pos { lon: (i * 91_337) as i32, lat: i32::MIN + i as i32 });
        let filled = || {
            let mut positions = Positions::new(&std::env::temp_dir()).unwrap();
            for i in 0..100_000 {
                let (id, pos) = node(i);
                positions.push(id, pos, i % 10 == 0).unwrap();
            }
            positions
        };
        assert!(filled().push(node(99_999).0, NOWHERE, false).is_err());
        let way = |ids: Vec<i64>| Way {
            id: 1,
            version: 1,
            tags: Tags::default(),
            nodes: ids.into_iter().map(|id| (id, None)).collect(),
        };
        // close together, far apart, the same one twice, the first and the last, and some that aren't there
        let numbers = [77, 3, 5, 3, 64, 0, 99_999, 50_000, 127, 128];
        let mut ways = [
            way(numbers.iter().map(|i| node(*i).0).collect()),
            way(vec![]),
            way(vec![4, 1, 0, node(5).0, i64::MAX >> 2, node(50_000).0 + 1]),
        ];
        // what a way brings with it doesn't count
        ways[2].nodes[0].1 = Some(node(9).1);
        // all together, and each time only a few
        let locate = |ways: &[Way], memory: usize| {
            let (mut positions, mut waiting) = (filled(), Ways::new(&std::env::temp_dir(), memory).unwrap());
            let mut located = Vec::new();
            let mut keep = |way| {
                located.push(way);
                Ok(())
            };
            for way in ways {
                if !waiting.has_room(way) {
                    waiting.locate(&mut positions, &mut keep).unwrap();
                }
                waiting.push(way).unwrap();
            }
            waiting.locate(&mut positions, &mut keep).unwrap();
            (positions, located)
        };
        assert!(locate(&ways, 1).1 == locate(&ways, 1 << 20).1);
        let (positions, ways) = locate(&ways, 200);
        let found = |way: &Way| way.nodes.iter().map(|n| n.1).collect::<Vec<_>>();
        assert_eq!(found(&ways[0]), numbers.map(|i| Some(node(i).1)));
        assert_eq!(found(&ways[2]), [None, None, None, Some(node(5).1), None, None]);
        assert_eq!(unpack_way(1, &pack_way(&ways[2])).unwrap(), ways[2]);
        let mut waiting = Ways::new(&std::env::temp_dir(), 1 << 20).unwrap();
        assert!(waiting.push(&way(vec![i64::MIN + 5, i64::MIN + 6])).is_err());
        assert!(waiting.push(&way(vec![-1])).is_err());
        let mut alone = Vec::new();
        let mut keep = |id, pos| {
            alone.push((id, pos));
            Ok(())
        };
        positions.alone(&mut keep).unwrap();
        let expected = (0..100_000).filter(|i| i % 10 > 0 && !numbers.contains(i)).map(node);
        assert!(alone == expected.collect::<Vec<_>>());

        // all of them, in the wrong order
        let all = [way((0..100_000).rev().map(|i| node(i).0).collect())];
        let (positions, all) = locate(&all, 1 << 20);
        assert!(all[0].nodes.iter().rev().zip(0..).all(|(n, i)| n.1 == Some(node(i).1)));
        positions.alone(|_, _| panic!("each one is in a way")).unwrap();
    }

    #[test]
    fn without_nodes_no_way_has_a_position() {
        let mut positions = Positions::new(&std::env::temp_dir()).unwrap();
        assert_eq!(positions.locate(&mut [Wanted::new(5, 0)]).unwrap(), [None]);
        positions.alone(|_, _| panic!("there is none")).unwrap();
    }
}
