//! What is in the store's blocks, and how it is written.
//!
//! Each block has one way to be written: everything in it is sorted. So two stores with the same data
//! have the same bytes, however they came to it.

use std::collections::BTreeMap;
use std::io;

use crate::bytes::{Reader, Writer};
use crate::cell::Cell;
use crate::model::{Kind, Member, Node, ObjId, Pos, Relation, Tags, Way};

/// The objects that live in a cell. An untagged node that is part of a way isn't listed: the way has its
/// id and position, and so it is stored once instead of in a place of its own that nearly
/// every reader of the way would have to look up.
#[derive(Clone, Default, PartialEq, Debug)]
pub struct Objects {
    pub nodes: BTreeMap<i64, Node>,
    pub ways: BTreeMap<i64, Way>,
}

/// Node ids to the cells they appear in, way ids to their cell, objects to their relations: ids of one block
/// to sorted lists of numbers.
pub type Index = BTreeMap<i64, Vec<u64>>;

pub type Relations = BTreeMap<i64, Relation>;

/// Ids per block of an index, and of the relations.
pub const INDEX_IDS: i64 = 1 << 12;
pub const RELATION_IDS: i64 = 1 << 6;

/// The block of a parents index: the kinds one after the other.
pub fn parents_block(o: ObjId) -> u64 {
    (o.kind as u64) << 56 | (o.id / INDEX_IDS) as u64
}

/// Part of the format, like zstd's version: another level gives other bytes.
const ZSTD_LEVEL: i32 = 9;
const MOST_BLOCK: usize = 512 << 20;

pub(crate) fn broken() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "broken block in the store")
}

pub fn pack(data: &[u8]) -> io::Result<Vec<u8>> {
    if data.len() > MOST_BLOCK {
        // nobody could read it again
        return Err(io::Error::other(format!(
            "a block of {} MB is too large for the store",
            data.len() >> 20
        )));
    }
    // (it comes with room for as much as was given, often twenty times what it needs, and many blocks wait to be written)
    let mut packed = zstd::bulk::compress(data, ZSTD_LEVEL)?;
    packed.shrink_to_fit();
    Ok(packed)
}

pub fn unpack(data: &[u8]) -> io::Result<Vec<u8>> {
    let size = zstd::zstd_safe::get_frame_content_size(data).ok().flatten().ok_or_else(broken)?;
    zstd::bulk::decompress(data, (size as usize).min(MOST_BLOCK))
}

/// Unpacks gzip: change files, and tiles.
pub fn gunzip(data: &[u8]) -> io::Result<Vec<u8>> {
    // the size is in the last four bytes (ours are far below 4 GB)
    let size = data.last_chunk().map_or(0, |n: &[u8; 4]| u32::from_le_bytes(*n)) as usize;
    if size > data.len().saturating_mul(1100) {
        return Err(broken());
    }
    let mut out = vec![0; size];
    let unpacked = libdeflater::Decompressor::new().gzip_decompress(data, &mut out).map_err(|_| broken())?;
    // less: there is a second file behind the first one
    if unpacked == size { Ok(out) } else { Err(broken()) }
}

/// The strings of a block, each once and sorted. The objects have their numbers.
pub(crate) struct Strings<'a>(Vec<&'a str>);

impl<'a> Strings<'a> {
    pub(crate) fn new(all: impl Iterator<Item = &'a str>) -> Strings<'a> {
        let mut strings: Vec<&str> = all.collect();
        strings.sort_unstable();
        strings.dedup();
        Strings(strings)
    }

    pub(crate) fn number(&self, s: &str) -> u64 {
        self.0.binary_search(&s).unwrap_or_default() as u64
    }

    pub(crate) fn write(&self, out: &mut Writer) {
        out.u(self.0.len() as u64);
        self.0.iter().for_each(|s| out.bytes(s.as_bytes()));
    }

    pub(crate) fn read(r: &mut Reader<'a>) -> io::Result<Strings<'a>> {
        let n = r.count();
        (0..n).map(|_| str::from_utf8(r.bytes()).map_err(|_| broken())).collect::<Result<_, _>>().map(Strings)
    }

    pub(crate) fn get(&self, number: u64) -> String {
        self.0.get(number as usize).copied().unwrap_or_default().to_owned()
    }

    fn write_tags(&self, tags: &Tags, out: &mut Writer) {
        out.u(tags.len() as u64);
        for (k, v) in tags.iter() {
            out.u(self.number(k));
            out.u(self.number(v));
        }
    }

    fn read_tags(&self, r: &mut Reader) -> Tags {
        let n = r.count();
        Tags::new((0..n).map(|_| (self.get(r.u()), self.get(r.u()))).collect())
    }
}

fn tag_strings(tags: &Tags) -> impl Iterator<Item = &str> {
    tags.iter().flat_map(|(k, v)| [k, v])
}

/// Writes each column on its own, so that alike numbers are next to each other: they pack better.
pub(crate) fn columns(columns: &[Writer]) -> Vec<u8> {
    let mut out = Writer::default();
    columns.iter().for_each(|c| out.bytes(&c.0));
    out.0
}

impl Objects {
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty() && self.ways.is_empty()
    }

    /// An empty block has no bytes: it isn't there.
    pub fn encode(&self) -> io::Result<Vec<u8>> {
        if self.is_empty() {
            return Ok(Vec::new());
        }
        let strings = Strings::new(
            self.nodes
                .values()
                .flat_map(|n| tag_strings(&n.tags))
                .chain(self.ways.values().flat_map(|w| tag_strings(&w.tags))),
        );
        // every node of the block once, by id. The ways refer to them by their number here
        let mut table: Vec<(i64, Option<Pos>)> =
            self.ways.values().flat_map(|w| w.nodes.iter().copied()).collect();
        table.extend(self.nodes.values().map(|n| (n.id, Some(n.pos))));
        table.sort_unstable();
        table.dedup_by_key(|n| n.0);

        let [mut head, mut ids, mut lons, mut lats, mut node_list, mut way_list, mut tags, mut refs] =
            std::array::from_fn(|_| Writer::default());
        strings.write(&mut head);
        head.u(table.len() as u64);
        head.u(self.nodes.len() as u64);
        head.u(self.ways.len() as u64);
        let (mut last_id, mut last) = (0, Pos { lon: 0, lat: 0 });
        for (id, pos) in &table {
            // the lowest bit: whether the position is known
            ids.i((id - last_id) << 1 | pos.is_some() as i64);
            last_id = *id;
            if let Some(pos) = pos {
                lons.i(pos.lon as i64 - last.lon as i64);
                lats.i(pos.lat as i64 - last.lat as i64);
                last = *pos;
            }
        }
        let number = |id: i64| table.binary_search_by_key(&id, |n| n.0).unwrap_or_default() as i64;
        let mut last = 0;
        for node in self.nodes.values() {
            let at = number(node.id);
            node_list.i(at - last);
            node_list.u(node.version as u64);
            strings.write_tags(&node.tags, &mut tags);
            last = at;
        }
        let (mut last_way, mut last) = (0, 0);
        for way in self.ways.values() {
            way_list.i(way.id - last_way);
            way_list.u(way.version as u64);
            way_list.u(way.nodes.len() as u64);
            strings.write_tags(&way.tags, &mut tags);
            last_way = way.id;
            for (id, _) in &way.nodes {
                let at = number(*id);
                refs.i(at - last);
                last = at;
            }
        }
        pack(&columns(&[head, ids, lons, lats, node_list, way_list, tags, refs]))
    }

    pub fn decode(data: &[u8]) -> io::Result<Objects> {
        let data = unpack(data)?;
        let mut all = Reader::new(&data);
        let mut parts: [Reader; 8] = std::array::from_fn(|_| Reader::new(all.bytes()));
        let [head, ids, lons, lats, node_list, way_list, tags, refs] = &mut parts;
        let strings = Strings::read(head)?;
        let (table_len, nodes, ways) = (head.u() as usize, head.u(), head.u());
        let mut table = Vec::with_capacity(table_len.min(data.len()));
        let (mut id, mut pos) = (0, Pos { lon: 0, lat: 0 });
        while !ids.is_empty() {
            let step = ids.i();
            id += step >> 1;
            if step & 1 == 1 {
                pos.lon = pos.lon.wrapping_add(lons.i() as i32);
                pos.lat = pos.lat.wrapping_add(lats.i() as i32);
                table.push((id, Some(pos)));
            } else {
                table.push((id, None));
            }
        }
        let mut objects = Objects::default();
        let mut at = 0;
        for _ in 0..nodes {
            at += node_list.i();
            let version = node_list.u() as u32;
            let (id, pos) = *table.get(at as usize).ok_or_else(broken)?;
            let tags = strings.read_tags(tags);
            objects.nodes.insert(id, Node { id, version, pos: pos.ok_or_else(broken)?, tags });
        }
        let (mut id, mut at) = (0, 0);
        for _ in 0..ways {
            id += way_list.i();
            let (version, n) = (way_list.u() as u32, way_list.u());
            if n > data.len() as u64 {
                return Err(broken());
            }
            let mut nodes = Vec::with_capacity(n as usize);
            for _ in 0..n {
                at += refs.i();
                nodes.push(*table.get(at as usize).ok_or_else(broken)?);
            }
            objects.ways.insert(id, Way { id, version, tags: strings.read_tags(tags), nodes });
        }
        if table.len() != table_len || !all.ok() || !parts.iter().all(|p| p.ok()) {
            return Err(broken());
        }
        Ok(objects)
    }
}

/// Ids in a row often have the same list (the nodes of a new way), so a list is written with how many ids
/// have it.
pub fn encode_index(index: &Index) -> io::Result<Vec<u8>> {
    if index.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Writer::default();
    let (mut entries, mut next_id, mut last) = (index.iter().peekable(), 0, 0u64);
    while let Some((&first, list)) = entries.next() {
        let mut run = 1;
        while entries.next_if(|(id, l)| **id == first + run && *l == list).is_some() {
            run += 1;
        }
        out.i(first - next_id);
        out.u(run as u64);
        out.u(list.len() as u64);
        for &v in list {
            out.i(v.wrapping_sub(last) as i64);
            last = v;
        }
        next_id = first + run;
    }
    pack(&out.0)
}

pub fn decode_index(data: &[u8]) -> io::Result<Index> {
    let data = unpack(data)?;
    let mut r = Reader::new(&data);
    let (mut index, mut next_id, mut last) = (Index::new(), 0, 0u64);
    while !r.is_empty() {
        let first = next_id + r.i();
        let run = r.u().min(INDEX_IDS as u64) as i64;
        let n = r.count();
        let mut list = Vec::with_capacity(n);
        for _ in 0..n {
            last = last.wrapping_add(r.i() as u64);
            list.push(last);
        }
        index.extend((first..first + run).map(|id| (id, list.clone())));
        next_id = first + run;
    }
    if r.ok() { Ok(index) } else { Err(broken()) }
}

pub fn encode_relations(relations: &Relations) -> io::Result<Vec<u8>> {
    if relations.is_empty() {
        return Ok(Vec::new());
    }
    let strings = Strings::new(
        relations
            .values()
            .flat_map(|r| tag_strings(&r.tags).chain(r.members.iter().map(|m| m.role.as_str()))),
    );
    let [mut head, mut list, mut tags, mut ids, mut roles] = std::array::from_fn(|_| Writer::default());
    strings.write(&mut head);
    let mut last_id = 0;
    for r in relations.values() {
        list.i(r.id - last_id);
        last_id = r.id;
        list.u(r.version as u64);
        list.u(r.members.len() as u64);
        strings.write_tags(&r.tags, &mut tags);
        let mut last = [0; 3];
        for m in &r.members {
            let kind = m.object.kind as usize;
            ids.i(m.object.id - last[kind]);
            last[kind] = m.object.id;
            roles.u(strings.number(&m.role) * 3 + kind as u64);
        }
    }
    pack(&columns(&[head, list, tags, ids, roles]))
}

pub fn decode_relations(data: &[u8]) -> io::Result<Relations> {
    let data = unpack(data)?;
    let mut all = Reader::new(&data);
    let mut parts: [Reader; 5] = std::array::from_fn(|_| Reader::new(all.bytes()));
    let [head, list, tags, ids, roles] = &mut parts;
    let strings = Strings::read(head)?;
    let (mut relations, mut id) = (Relations::new(), 0);
    while !list.is_empty() {
        id += list.i();
        let (version, n) = (list.u() as u32, list.u());
        if n > data.len() as u64 {
            return Err(broken());
        }
        let (mut members, mut last) = (Vec::with_capacity(n as usize), [0; 3]);
        for _ in 0..n {
            let role = roles.u();
            let kind = [Kind::Node, Kind::Way, Kind::Relation][(role % 3) as usize];
            last[kind as usize] += ids.i();
            let object = ObjId { kind, id: last[kind as usize] };
            members.push(Member { object, role: strings.get(role / 3) });
        }
        relations.insert(id, Relation { id, version, tags: strings.read_tags(tags), members });
    }
    if !all.ok() || !parts.iter().all(|p| p.ok()) {
        return Err(broken());
    }
    Ok(relations)
}

/// The cell a way lives in. One without any known position goes to the cell of the whole world.
pub fn way_home(way: &Way) -> Cell {
    let bounds = crate::cell::Bounds::of(way.nodes.iter().filter_map(|n| n.1).map(Into::into));
    bounds.map_or(Cell::new(0, 0, 0), Cell::home)
}

pub fn node_home(pos: Pos) -> Cell {
    let at = pos.into();
    Cell::home(crate::cell::Bounds { min: at, max: at })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tags(list: &[(&str, &str)]) -> Tags {
        Tags::new(list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
    }

    #[test]
    fn what_could_not_be_read_again_is_not_written() {
        assert_eq!(unpack(&pack(&[7; 3000]).unwrap()).unwrap(), [7; 3000]);
        assert!(pack(&vec![0; MOST_BLOCK + 1]).is_err());
    }

    #[test]
    fn objects_come_back() {
        let pos = |lon, lat| Some(Pos { lon, lat });
        let mut o = Objects::default();
        o.nodes.insert(
            5,
            Node { id: 5, version: 2, pos: Pos { lon: 1, lat: -2 }, tags: tags(&[("shop", "bakery")]) },
        );
        o.ways.insert(
            9,
            Way {
                id: 9,
                version: 1,
                tags: tags(&[("highway", "service"), ("name", "")]),
                nodes: vec![(7, pos(10, 20)), (5, pos(1, -2)), (1 << 40, None), (7, pos(10, 20))],
            },
        );
        o.ways.insert(10, Way { id: 10, version: 0, tags: Tags::default(), nodes: vec![] });
        assert_eq!(Objects::decode(&o.encode().unwrap()).unwrap(), o);
        assert!(Objects::default().encode().unwrap().is_empty());
    }

    #[test]
    fn indexes_come_back() {
        let mut index = Index::new();
        (100..200).for_each(|i| drop(index.insert(i, vec![4, 77])));
        index.insert(200, vec![4]);
        index.insert(300, vec![u64::MAX]);
        assert_eq!(decode_index(&encode_index(&index).unwrap()).unwrap(), index);
    }

    #[test]
    fn relations_come_back() {
        let member = |kind, id, role: &str| Member { object: ObjId { kind, id }, role: role.to_owned() };
        let members = vec![
            member(Kind::Way, 5, "outer"),
            member(Kind::Node, 3, "label"),
            member(Kind::Way, 4, ""),
            member(Kind::Relation, 1 << 50, "subarea"),
        ];
        let r = Relation { id: 7, version: 3, tags: tags(&[("type", "boundary")]), members };
        let relations = Relations::from([(7, r)]);
        assert_eq!(decode_relations(&encode_relations(&relations).unwrap()).unwrap(), relations);
    }
}
