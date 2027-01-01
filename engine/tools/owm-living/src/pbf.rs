//! Reads OSM's PBF files (https://wiki.openstreetmap.org/wiki/PBF_Format): what a store starts from.

use std::fs::File;
use std::io::{self, BufReader, Read};
use std::path::Path;

use crate::bytes::Reader;
use crate::model::{Kind, Member, Node, ObjId, Object, Pos, Relation, Tags, Way};

/// How far the file's data goes: the change file it includes, for the updates that follow.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Header {
    pub sequence: u64,
}

fn broken(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("broken PBF file: {what}"))
}

/// A field of a protobuf message: its number, and its value as a number or as bytes.
enum Field<'a> {
    Number(u32, u64),
    Bytes(u32, &'a [u8]),
}

fn field<'a>(r: &mut Reader<'a>) -> Field<'a> {
    let key = r.u();
    let number = (key >> 3) as u32;
    match key & 7 {
        0 => Field::Number(number, r.u()),
        1 => Field::Bytes(number, r.take(8)),
        2 => Field::Bytes(number, r.bytes()),
        5 => Field::Bytes(number, r.take(4)),
        // unknown: ends the message as broken
        _ => {
            r.take(usize::MAX);
            Field::Number(0, 0)
        }
    }
}

/// Calls `each` with every object of the file, in its order (nodes, ways, relations, each by id).
/// The nodes of ways have no positions yet. `wanted` skips whole kinds.
pub fn read(path: &Path, wanted: &[Kind], mut each: impl FnMut(Object)) -> io::Result<Header> {
    let mut file = BufReader::with_capacity(1 << 20, File::open(path)?);
    let mut header = Header::default();
    let mut unzip = libdeflater::Decompressor::new();
    loop {
        let mut len = [0; 4];
        match file.read_exact(&mut len) {
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(header),
            other => other?,
        }
        let blob_header = read_vec(&mut file, u32::from_be_bytes(len) as usize, 64 << 10)?;
        let (mut kind, mut size) = (&b""[..], 0);
        let mut r = Reader::new(&blob_header);
        while !r.is_empty() {
            match field(&mut r) {
                Field::Bytes(1, v) => kind = v,
                Field::Number(3, v) => size = v as usize,
                _ => {}
            }
        }
        let blob = read_vec(&mut file, size, 32 << 20)?;
        let data = unpack(&blob, &mut unzip)?;
        match kind {
            b"OSMHeader" => header = read_header(&data),
            b"OSMData" => read_block(&data, wanted, &mut each)?,
            _ => {}
        }
    }
}

/// The same for several files as if they were one: an object that more than one of them has comes once, in its newest
/// version. The sequence is theirs if they all have the same, or else unknown.
pub fn read_all(files: &[&Path], wanted: &[Kind], each: impl FnMut(Object)) -> io::Result<Header> {
    match files {
        [one] => read(one, wanted, each),
        _ => together(files.len(), |i, each| read(files[i], wanted, each), each),
    }
}

/// `read` gives the objects of one of the `n` files, sorted. All are read at the same time, each in a thread of its own.
fn together(
    n: usize,
    read: impl Fn(usize, &mut dyn FnMut(Object)) -> io::Result<Header> + Sync,
    mut each: impl FnMut(Object),
) -> io::Result<Header> {
    std::thread::scope(|threads| {
        let read = &read;
        let start = |i| {
            let (send, objects) = std::sync::mpsc::sync_channel(4);
            let reader = threads.spawn(move || {
                let mut some = Vec::new();
                // (nobody takes them any more only if the other side has panicked)
                let header = read(i, &mut |o| {
                    some.push(o);
                    if some.len() == 1000 {
                        send.send(std::mem::take(&mut some)).ok();
                    }
                })?;
                send.send(some).ok();
                Ok(header)
            });
            (objects.into_iter().flatten().peekable(), reader)
        };
        let (mut files, readers): (Vec<_>, Vec<_>) = (0..n).map(start).unzip();
        while let Some(id) = files.iter_mut().filter_map(|f| f.peek().map(Object::id)).min() {
            let same = files.iter_mut().filter_map(|f| f.next_if(|o| o.id() == id));
            // (between equals the first file's)
            each(same.reduce(|a, b| if b.version() > a.version() { b } else { a }).unwrap());
        }
        // (a file that broke off has only ended early up to here)
        let headers = readers.into_iter().map(|r| r.join().unwrap()).collect::<io::Result<Vec<_>>>()?;
        let sequence = headers.first().map_or(0, |h| h.sequence);
        Ok(Header { sequence: if headers.iter().all(|h| h.sequence == sequence) { sequence } else { 0 } })
    })
}

fn read_vec(from: &mut impl Read, size: usize, max: usize) -> io::Result<Vec<u8>> {
    if size > max {
        return Err(broken("a block is too large"));
    }
    let mut data = vec![0; size];
    from.read_exact(&mut data)?;
    Ok(data)
}

fn unpack(blob: &[u8], unzip: &mut libdeflater::Decompressor) -> io::Result<Vec<u8>> {
    let (mut raw_size, mut data) = (0, None);
    let mut r = Reader::new(blob);
    while !r.is_empty() {
        match field(&mut r) {
            Field::Bytes(1, raw) => return Ok(raw.to_vec()),
            Field::Number(2, v) => raw_size = v as usize,
            Field::Bytes(3, v) => data = Some(v),
            _ => {}
        }
    }
    let data = data.ok_or_else(|| broken("a compression other than zlib"))?;
    if raw_size > 32 << 20 {
        return Err(broken("a block is too large"));
    }
    let mut out = vec![0; raw_size];
    let n = unzip.zlib_decompress(data, &mut out).map_err(|_| broken("zlib data"))?;
    out.truncate(n);
    Ok(out)
}

fn read_header(data: &[u8]) -> Header {
    let mut header = Header::default();
    let mut r = Reader::new(data);
    while !r.is_empty() {
        if let Field::Number(33, v) = field(&mut r) {
            header.sequence = v
        }
    }
    header
}

/// The strings of a block, and how its positions are written.
struct Block<'a> {
    strings: Vec<&'a [u8]>,
    granularity: i64,
    lat_offset: i64,
    lon_offset: i64,
}

impl Block<'_> {
    fn string(&self, at: u64) -> String {
        String::from_utf8_lossy(self.strings.get(at as usize).copied().unwrap_or_default()).into_owned()
    }

    fn tags(&self, keys: &[u8], values: &[u8]) -> Tags {
        let (mut keys, mut values) = (Reader::new(keys), Reader::new(values));
        let mut tags = Vec::new();
        while !keys.is_empty() && !values.is_empty() {
            tags.push((self.string(keys.u()), self.string(values.u())));
        }
        Tags::new(tags)
    }

    fn pos(&self, lat: i64, lon: i64) -> Pos {
        Pos {
            lat: ((self.lat_offset + self.granularity * lat) / 100) as i32,
            lon: ((self.lon_offset + self.granularity * lon) / 100) as i32,
        }
    }
}

fn read_block(data: &[u8], wanted: &[Kind], each: &mut impl FnMut(Object)) -> io::Result<()> {
    let mut block = Block { strings: Vec::new(), granularity: 100, lat_offset: 0, lon_offset: 0 };
    let mut groups = Vec::new();
    let mut r = Reader::new(data);
    while !r.is_empty() {
        match field(&mut r) {
            Field::Bytes(1, table) => {
                let mut table = Reader::new(table);
                while !table.is_empty() {
                    if let Field::Bytes(1, s) = field(&mut table) {
                        block.strings.push(s);
                    }
                }
            }
            Field::Bytes(2, group) => groups.push(group),
            Field::Number(17, v) => block.granularity = v as i64,
            Field::Number(19, v) => block.lat_offset = v as i64,
            Field::Number(20, v) => block.lon_offset = v as i64,
            _ => {}
        }
    }
    if !r.ok() {
        return Err(broken("a data block"));
    }
    for group in groups {
        let mut r = Reader::new(group);
        while !r.is_empty() {
            match field(&mut r) {
                Field::Bytes(1, node) if wanted.contains(&Kind::Node) => read_node(&block, node, each),
                Field::Bytes(2, dense) if wanted.contains(&Kind::Node) => read_dense(&block, dense, each),
                Field::Bytes(3, way) if wanted.contains(&Kind::Way) => read_way(&block, way, each),
                Field::Bytes(4, rel) if wanted.contains(&Kind::Relation) => read_relation(&block, rel, each),
                _ => {}
            }
        }
        if !r.ok() {
            return Err(broken("a group of objects"));
        }
    }
    Ok(())
}

/// The version out of an object's `Info`.
fn version(info: &[u8]) -> u32 {
    let mut r = Reader::new(info);
    while !r.is_empty() {
        if let Field::Number(1, v) = field(&mut r) {
            return v as u32;
        }
    }
    0
}

fn read_node(block: &Block, data: &[u8], each: &mut impl FnMut(Object)) {
    let zigzag = |v: u64| (v >> 1) as i64 ^ -((v & 1) as i64);
    let (mut id, mut lat, mut lon, mut v, mut keys, mut values) = (0, 0, 0, 0, &b""[..], &b""[..]);
    let mut r = Reader::new(data);
    while !r.is_empty() {
        match field(&mut r) {
            Field::Number(1, n) => id = zigzag(n),
            Field::Bytes(2, b) => keys = b,
            Field::Bytes(3, b) => values = b,
            Field::Bytes(4, b) => v = version(b),
            Field::Number(8, n) => lat = zigzag(n),
            Field::Number(9, n) => lon = zigzag(n),
            _ => {}
        }
    }
    each(Object::Node(Node { id, version: v, pos: block.pos(lat, lon), tags: block.tags(keys, values) }));
}

fn read_dense(block: &Block, data: &[u8], each: &mut impl FnMut(Object)) {
    let empty = Reader::new(&[]);
    let (mut ids, mut lats, mut lons, mut tags, mut versions) = (empty, empty, empty, empty, empty);
    let mut r = Reader::new(data);
    while !r.is_empty() {
        match field(&mut r) {
            Field::Bytes(1, b) => ids = Reader::new(b),
            Field::Bytes(5, info) => {
                let mut info = Reader::new(info);
                while !info.is_empty() {
                    if let Field::Bytes(1, b) = field(&mut info) {
                        versions = Reader::new(b);
                    }
                }
            }
            Field::Bytes(8, b) => lats = Reader::new(b),
            Field::Bytes(9, b) => lons = Reader::new(b),
            Field::Bytes(10, b) => tags = Reader::new(b),
            _ => {}
        }
    }
    let (mut id, mut lat, mut lon) = (0, 0, 0);
    while !ids.is_empty() {
        id += ids.i();
        lat += lats.i();
        lon += lons.i();
        // key, value, key, value, 0: the tags of one node after the other
        let mut list = Vec::new();
        while !tags.is_empty() {
            let key = tags.u();
            if key == 0 {
                break;
            }
            list.push((block.string(key), block.string(tags.u())));
        }
        let version = if versions.is_empty() { 0 } else { versions.u() as u32 };
        each(Object::Node(Node { id, version, pos: block.pos(lat, lon), tags: Tags::new(list) }));
    }
}

fn read_way(block: &Block, data: &[u8], each: &mut impl FnMut(Object)) {
    let (mut id, mut v, mut keys, mut values, mut refs) = (0, 0, &b""[..], &b""[..], Reader::new(&[]));
    let mut r = Reader::new(data);
    while !r.is_empty() {
        match field(&mut r) {
            Field::Number(1, n) => id = n as i64,
            Field::Bytes(2, b) => keys = b,
            Field::Bytes(3, b) => values = b,
            Field::Bytes(4, b) => v = version(b),
            Field::Bytes(8, b) => refs = Reader::new(b),
            _ => {}
        }
    }
    let (mut nodes, mut node) = (Vec::new(), 0);
    while !refs.is_empty() {
        node += refs.i();
        nodes.push((node, None));
    }
    each(Object::Way(Way { id, version: v, tags: block.tags(keys, values), nodes }));
}

fn read_relation(block: &Block, data: &[u8], each: &mut impl FnMut(Object)) {
    let empty = Reader::new(&[]);
    let (mut id, mut v, mut keys, mut values) = (0, 0, &b""[..], &b""[..]);
    let (mut roles, mut ids, mut kinds) = (empty, empty, empty);
    let mut r = Reader::new(data);
    while !r.is_empty() {
        match field(&mut r) {
            Field::Number(1, n) => id = n as i64,
            Field::Bytes(2, b) => keys = b,
            Field::Bytes(3, b) => values = b,
            Field::Bytes(4, b) => v = version(b),
            Field::Bytes(8, b) => roles = Reader::new(b),
            Field::Bytes(9, b) => ids = Reader::new(b),
            Field::Bytes(10, b) => kinds = Reader::new(b),
            _ => {}
        }
    }
    let (mut members, mut member) = (Vec::new(), 0);
    while !ids.is_empty() {
        member += ids.i();
        let kind = match kinds.u() {
            0 => Kind::Node,
            1 => Kind::Way,
            _ => Kind::Relation,
        };
        members.push(Member { object: ObjId { kind, id: member }, role: block.string(roles.u()) });
    }
    each(Object::Relation(Relation { id, version: v, tags: block.tags(keys, values), members }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn several_files_are_read_as_one() {
        let node = |id, version| Object::Node(Node { id, version, pos: Pos { lon: version as i32, lat: 0 }, tags: Tags::default() });
        let way = |id, version| Object::Way(Way { id, version, tags: Tags::default(), nodes: Vec::new() });
        let all = |files: &[(u64, Vec<Object>)], broken: Option<usize>| {
            let mut out = Vec::new();
            let read = |i: usize, each: &mut dyn FnMut(Object)| {
                files[i].1.iter().cloned().for_each(each);
                if broken == Some(i) { Err(super::broken("this one")) } else { Ok(Header { sequence: files[i].0 }) }
            };
            together(files.len(), read, |o| out.push(o)).map(|header| (header.sequence, out))
        };
        // more than waits in between, and way 1 after node 9999
        let many: Vec<Object> = (0..10_000).map(|id| node(id, 2)).chain([way(1, 1)]).collect();
        let few = vec![node(5, 1), node(7, 3), node(20_000, 1), way(1, 4), way(2, 1)];
        let mut expected = many.clone();
        expected[7] = node(7, 3);
        expected.splice(10_000.., [node(20_000, 1), way(1, 4), way(2, 1)]);
        let files = [(8, few), (8, many), (8, Vec::new())];
        let (sequence, out) = all(&files, None).unwrap();
        assert!(out == expected);
        assert_eq!(sequence, 8);
        for i in 0..3 {
            assert!(all(&files, Some(i)).is_err());
        }
        let [a, b, _] = files;
        assert_eq!(all(&[a, (9, b.1)], None).unwrap().0, 0);
    }
}
