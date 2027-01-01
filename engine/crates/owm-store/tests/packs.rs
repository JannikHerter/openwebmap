use std::cell::Cell;

use owm_store::{
    Built, Codec, Dataset, Kind, Link, PackId, PackWriter, Range, SHEET, Stop, Store, TRAILER, Trailer,
    crc32, drive, merge, put_varint, retry,
};

fn block(i: u64) -> Vec<u8> {
    (0..200 + i % 90).flat_map(|k| ((i * 31 + k) as u32).to_le_bytes()).collect()
}

/// A base pack: a dense section, a keyed one with even keys, both with several pages.
fn base() -> (Vec<u8>, Built) {
    let mut file = Vec::new();
    let mut w = PackWriter::new(&mut file);
    w.section("dense", 3, Kind::Dense, Codec::Deflate);
    w.meta(vec![7, 8]);
    for i in 0..3000 {
        w.block(i, &block(i)).unwrap();
    }
    w.section("cells", 1, Kind::Keyed, Codec::Raw);
    for i in 0..3000 {
        w.block(i * 2, &block(i)).unwrap();
    }
    w.section("small", 1, Kind::Dense, Codec::Raw);
    w.block(0, b"small").unwrap();
    let built = w.finish().unwrap();
    (file, built)
}

fn delta() -> (Vec<u8>, Built) {
    let mut file = Vec::new();
    let mut w = PackWriter::new(&mut file);
    w.section("cells", 1, Kind::Keyed, Codec::Raw);
    w.block(4, b"new four").unwrap();
    w.block(5, b"five").unwrap();
    w.removed(6).unwrap();
    let built = w.finish().unwrap();
    (file, built)
}

struct Files(Vec<Vec<u8>>);

impl Files {
    fn read(&self, r: Range) -> Option<Vec<u8>> {
        self.0[r.pack.0 as usize].get(r.offset as usize..r.offset as usize + r.len).map(<[u8]>::to_vec)
    }
}

fn setup() -> (Store, Files, Dataset) {
    let store = Store::new(1 << 20);
    let ((old, a), (new, b)) = (base(), delta());
    let base = store.open(a.len, a.root);
    let top = store.open(b.len, b.root);
    (store, Files(vec![old, new]), Dataset(vec![top, base]))
}

#[test]
fn reads_blocks_through_the_stack() {
    let (store, files, data) = setup();
    let get = |section: &'static str, key: u64| {
        let mut job = retry(|s: &Store| s.block(&data, section, key));
        drive(&store, &mut job, 0, |r| files.read(r)).expect("readable").0.map(|b| b.to_vec())
    };
    for i in [0, 127, 128, 255, 1023, 2999] {
        assert_eq!(get("dense", i), Some(block(i)));
        assert_eq!(get("cells", i * 2), if i == 3 { None } else { Some(block(i)) });
    }
    assert_eq!(get("dense", 3000), None);
    assert_eq!(get("cells", 7), None);
    assert_eq!(get("cells", 1 << 40), None);
    assert_eq!(get("cells", 4), Some(b"new four".to_vec()));
    assert_eq!(get("cells", 5), Some(b"five".to_vec()));
    assert_eq!(get("cells", 6), None);
    assert_eq!(get("small", 0), Some(b"small".to_vec()));
    assert_eq!(get("nothing", 0), None);
    let root = store.root(PackId(0)).unwrap();
    let dense = root.section("dense").unwrap();
    assert_eq!((dense.version, dense.count, &dense.meta[..]), (3, 3000, &[7u8, 8][..]));
}

#[test]
fn all_keys() {
    let (store, files, data) = setup();
    let get = |section: &'static str| {
        let mut job = retry(|s: &Store| s.keys(&data, section));
        drive(&store, &mut job, 0, |r| files.read(r)).expect("readable").0
    };
    // the newer pack has one more and one less
    let mut cells: Vec<u64> = (0..3000).map(|i| i * 2).filter(|&k| k != 6).collect();
    cells.insert(3, 5);
    assert_eq!(get("cells"), cells);
    assert_eq!(get("dense"), (0..3000).collect::<Vec<u64>>());
    assert_eq!(get("nothing"), []);
}

#[test]
fn round_trips() {
    let (store, files, data) = setup();
    let keys = [10u64, 2000, 5998];
    let mut job = retry(|s: &Store| {
        s.prefetch(&data, "cells", keys);
        keys.iter().map(|k| s.block(&data, "cells", *k)).collect::<Result<Vec<_>, _>>()
    });
    // the roots, the directory pages, the blocks
    let (out, t) = drive(&store, &mut job, 0, |r| files.read(r)).unwrap();
    assert!(out.iter().all(Option::is_some));
    assert_eq!((t.round_trips, t.requests), (3, 8));
    let (_, t) = drive(&store, &mut job, 0, |r| files.read(r)).unwrap();
    assert_eq!(t.round_trips, 0);
}

#[test]
fn same_blocks_same_bytes() {
    assert_eq!(base(), base());
    let (file, built) = base();
    assert_eq!(built.len, file.len() as u64);
    assert_eq!(Trailer::parse(&file).unwrap().root, built.root);
    assert_ne!(built.id, delta().1.id);
    // also of blocks whose CRC isn't in the root
    let (a, b) = (two_linked([b"abc", b"abd"]), two_linked([b"abc", b"abe"]));
    assert_eq!((a.1.len, a.1.root), (b.1.len, b.1.root));
    assert_ne!(a.1.id, b.1.id);
    // also of sheets, whose CRC isn't in the root
    let sheet = |data: &[u8]| {
        let mut w = PackWriter::new(Vec::new());
        w.section("sheets", 1, Kind::Sheets, Codec::Raw);
        w.sheet(data).unwrap();
        w.finish().unwrap()
    };
    let (a, b) = (sheet(b"abc"), sheet(b"abd"));
    assert_eq!((a.len, a.root), (b.len, b.root));
    assert_ne!(a.id, b.id);
    // … and of linked blocks
    let linked = |data: &[u8]| {
        let mut w = PackWriter::new(Vec::new());
        w.section("nodes", 1, Kind::Linked, Codec::Raw);
        w.linked(data).unwrap();
        w.finish().unwrap()
    };
    assert_ne!(linked(b"abc").id, linked(b"abd").id);
}

fn two_linked(blocks: [&[u8]; 2]) -> (Vec<u8>, Built, [Link; 2]) {
    let mut file = Vec::new();
    let mut w = PackWriter::new(&mut file);
    w.section("nodes", 1, Kind::Linked, Codec::Raw);
    let links = blocks.map(|b| w.linked(b).unwrap());
    let built = w.finish().unwrap();
    (file, built, links)
}

#[test]
fn another_good_block_is_not_the_one_asked_for() {
    let (file, built, links) = two_linked([b"abc", b"abd"]);
    let store = Store::new(1 << 20);
    let id = store.open(built.len, built.root);
    let ask = |shift: u64| {
        let read = |r: Range| {
            let from = (r.offset + if r.offset < built.root { shift } else { 0 }) as usize;
            Some(file[from..from + r.len].to_vec())
        };
        drive(&store, &mut retry(|s: &Store| s.linked(id, "nodes", links[0])), 0, read).map(|a| a.0.to_vec())
    };
    assert_eq!(ask(links[1].at), None);
    assert_eq!(ask(0), Some(b"abc".to_vec()));
}

#[test]
fn a_block_of_another_section_is_not_the_one_asked_for() {
    let mut file = Vec::new();
    let mut w = PackWriter::new(&mut file);
    let mut links = Vec::new();
    for (name, data) in [("a", b"abc"), ("b", b"abd")] {
        w.section(name, 1, Kind::Linked, Codec::Raw);
        links.push(w.linked(data).unwrap());
    }
    for (name, data) in [("c", b"abc"), ("d", b"abd")] {
        w.section(name, 1, Kind::Sheets, Codec::Raw);
        assert_eq!(w.sheet(data).unwrap(), Some(0));
    }
    let built = w.finish().unwrap();
    // the first blocks of both sections have the same link, the first sheets the same number
    assert_eq!(links[0], links[1]);
    let len = links[0].len as usize;
    assert_eq!(built.root as usize, 2 * (len + SHEET));
    let mut swapped = file.clone();
    swapped[..2 * len].rotate_left(len);
    swapped[2 * len..built.root as usize].rotate_left(SHEET);
    assert_ne!(swapped, file);
    for (bytes, good) in [(&file, true), (&swapped, false)] {
        let read = |r: Range| Some(bytes[r.offset as usize..r.offset as usize + r.len].to_vec());
        for name in ["a", "b", "c", "d"] {
            let store = Store::new(1 << 20);
            let id = store.open(built.len, built.root);
            let block = |s: &Store| match name {
                "a" | "b" => s.linked(id, name, links[0]).map(Some),
                _ => s.sheet(id, name, 0),
            };
            assert_eq!(drive(&store, &mut retry(block), 0, read).is_some(), good, "{name}");
        }
    }
}

#[test]
fn damage_is_noticed() {
    let (store, files, data) = setup();
    let mut job = retry(|s: &Store| s.block(&data, "dense", 700));
    let result = drive(&store, &mut job, 0, |r| {
        let mut b = files.read(r)?;
        // the block itself, not the roots or directories
        if r.pack == PackId(0) && r.offset < 1_000_000 {
            b[5] ^= 1;
        }
        Some(b)
    });
    assert!(result.is_none());
    assert_eq!(store.block(&data, "dense", 700), Err(Stop::Damaged));
    // a new job can load it again
    let (b, _) = drive(&store, &mut job, 0, |r| files.read(r)).unwrap();
    assert_eq!(b.unwrap().to_vec(), block(700));
}

#[test]
fn a_damaged_pack_never_panics() {
    let (file, built) = delta();
    for at in 0..file.len() {
        let mut bad = file.clone();
        bad[at] ^= 0xFF;
        let store = Store::new(1 << 20);
        let data = Dataset(vec![store.open(built.len, built.root)]);
        let mut job = retry(|s: &Store| {
            Ok((s.block(&data, "cells", 4)?, s.block(&data, "cells", 5)?, s.block(&data, "cells", 6)?))
        });
        let got = drive(&store, &mut job, 0, |r| {
            bad.get(r.offset as usize..r.offset as usize + r.len).map(<[u8]>::to_vec)
        });
        if let Some(((a, b, c), _)) = got {
            assert_eq!((a.unwrap().to_vec(), b.unwrap().to_vec()), (b"new four".to_vec(), b"five".to_vec()));
            assert!(c.is_none());
        }
    }
}

/// Its checksums fit: whoever wrote it computed them.
#[test]
fn a_block_outside_the_file_is_damage() {
    for offset in [u64::MAX - 3, u64::MAX, 1 << 40] {
        let (file, built) = delta();
        let (blocks, rest) = file.split_at(built.root as usize);
        // the trailer says where the section table starts; before it is the only directory page,
        // and that starts with the place of its first block, 0
        let trailer = rest.len() - TRAILER;
        let table = u64::from_le_bytes(rest[trailer + 16..trailer + 24].try_into().unwrap());
        let (page, rest) = rest.split_at(table as usize - blocks.len());
        let mut bad = Vec::new();
        put_varint(&mut bad, offset);
        bad.extend_from_slice(&page[1..]);
        let mut rest = rest.to_vec();
        let at = rest.windows(4).position(|w| w == crc32(page).to_le_bytes()).unwrap();
        rest[at - 1] = bad.len() as u8;
        rest[at..at + 4].copy_from_slice(&crc32(&bad).to_le_bytes());
        let trailer = rest.len() - TRAILER;
        rest[trailer + 16..trailer + 24].copy_from_slice(&((blocks.len() + bad.len()) as u64).to_le_bytes());
        let mut root = [bad, rest].concat();
        let end = root.len() - 4;
        let crc = crc32(&root[..end]);
        root[end..].copy_from_slice(&crc.to_le_bytes());
        let file = [blocks, &root].concat();
        let built = Built { len: file.len() as u64, ..built };
        let store = Store::new(1 << 20);
        let data = Dataset(vec![store.open(built.len, built.root)]);
        let files = Files(vec![file]);
        let mut job = retry(|s: &Store| s.block(&data, "cells", 5));
        assert!(drive(&store, &mut job, 0, |r| files.read(r)).is_none());
        assert!(store.root(data.0[0]).is_ok());
        assert_eq!(store.block(&data, "cells", 5), Err(Stop::Damaged));
    }
}

#[test]
fn memory_stays_in_its_budget() {
    let (file, built) = base();
    let store = Store::new(20_000);
    let data = Dataset(vec![store.open(built.len, built.root)]);
    let files = Files(vec![file]);
    for i in 0..500 {
        let mut job = retry(|s: &Store| s.block(&data, "dense", i));
        assert!(drive(&store, &mut job, 0, |r| files.read(r)).unwrap().0.is_some());
        assert!(store.held() <= 20_000 + 8_000, "{} bytes", store.held());
    }
    // one job may need more than the budget
    let mut job = retry(|s: &Store| {
        s.prefetch(&data, "dense", 0..100);
        (0..100).map(|i| s.block(&data, "dense", i)).collect::<Result<Vec<_>, _>>()
    });
    assert_eq!(drive(&store, &mut job, 0, |r| files.read(r)).unwrap().0.len(), 100);
    // … but not without an end
    let store = Store::new(20_000).at_most(60_000);
    let data = Dataset(vec![store.open(built.len, built.root)]);
    let most = Cell::new(0);
    let mut job = retry(|s: &Store| {
        most.set(most.get().max(s.held()));
        (0..100).map(|i| s.block(&data, "dense", i)).collect::<Result<Vec<_>, _>>()
    });
    assert!(drive(&store, &mut job, 0, |r| files.read(r)).is_none());
    assert!((40_000..=60_000).contains(&most.get()), "{} bytes", most.get());
    // the next job isn't concerned
    let mut job = retry(|s: &Store| s.block(&data, "dense", 99));
    assert!(drive(&store, &mut job, 0, |r| files.read(r)).unwrap().0.is_some());
    // what jobs before this one left makes room, also if the limit is below the budget
    let store = Store::new(1 << 20).at_most(20_000);
    let data = Dataset(vec![store.open(built.len, built.root)]);
    for i in 0..100 {
        let mut job = retry(|s: &Store| s.block(&data, "dense", i));
        assert!(drive(&store, &mut job, 0, |r| files.read(r)).unwrap().0.is_some());
        assert!(store.held() <= 20_000, "{} bytes", store.held());
    }
}

/// A patch is small, the block that it makes isn't.
#[test]
fn a_patched_block_stays_in_the_limit() {
    let ((old, a), (new, b)) = (base(), patches());
    let files = Files(vec![old, new]);
    let held = |most: usize| {
        let store = Store::new(1 << 20).at_most(most);
        let ids = [a, b].map(|p| store.open(p.len, p.root));
        let data = Dataset(vec![ids[1], ids[0]]);
        let mut job = retry(|s: &Store| s.block(&data, "dense", 700));
        let got = drive(&store, &mut job, 0, |r| files.read(r)).map(|(b, _)| b.unwrap().to_vec());
        (got, store.held())
    };
    let (got, all) = held(1 << 20);
    assert_eq!(got, Some(changed(700)));
    assert_eq!(held(all), (Some(changed(700)), all));
    let (got, less) = held(all - 1);
    assert!(got.is_none() && less < all, "{less} of {all} bytes");
}

/// Two sections of a crafted pack have one directory page, but not the same first key.
#[test]
fn a_page_of_two_sections_is_read_for_each() {
    let mut file = Vec::new();
    let mut w = PackWriter::new(&mut file);
    for (name, key) in [("a", 10), ("b", 20)] {
        w.section(name, 1, Kind::Keyed, Codec::Raw);
        w.block(key, b"some").unwrap();
    }
    let built = w.finish().unwrap();
    // in the table after a name: version, codec, kind, count, place, length of the meta, then the
    // page's length and CRC
    let place = |name: u8| file.windows(2).rposition(|w| w == [1, name]).unwrap() + 7;
    let (a, b) = (place(b'a'), place(b'b'));
    assert_eq!((file[a] as u64, file[b] as u64), (built.root, built.root + file[a + 2] as u64));
    file.copy_within(a..a + 7, b);
    let end = file.len() - 4;
    let crc = crc32(&file[built.root as usize..end]);
    file[end..].copy_from_slice(&crc.to_le_bytes());
    let store = Store::new(1 << 20);
    let data = Dataset(vec![store.open(built.len, built.root)]);
    let files = Files(vec![file]);
    let mut job = retry(|s: &Store| Ok((s.keys(&data, "a")?, s.keys(&data, "b")?)));
    assert_eq!(drive(&store, &mut job, 0, |r| files.read(r)).unwrap().0, (vec![10], vec![20]));
}

/// A link of a crafted pack names the first part of another block, with the right checksum.
#[test]
fn overlapping_blocks_are_counted_once() {
    let mut long = block(3);
    let mut file = Vec::new();
    let mut w = PackWriter::new(&mut file);
    w.section("nodes", 1, Kind::Linked, Codec::Raw);
    let at = w.linked(&block(1)).unwrap().len as u64;
    // (its CRC as a linked block has it: mixed with its place in the file, `own_crc`)
    let crc = crc32(&long[4..54]) ^ (at.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32) as u32;
    long[..4].copy_from_slice(&crc.to_le_bytes());
    w.section("all", 1, Kind::Dense, Codec::Raw);
    w.block(0, &long).unwrap();
    let built = w.finish().unwrap();
    let part = Link { at, len: 54 };
    let files = Files(vec![file]);
    let store = Store::new(1 << 20);
    let id = store.open(built.len, built.root);
    let data = Dataset(vec![id]);
    let mut job = retry(|s: &Store| Ok((s.linked(id, "nodes", part), s.block(&data, "all", 0)?)));
    drive(&store, &mut job, 0, |r| files.read(r));
    assert!((1..=long.len()).contains(&store.held()), "{} bytes", store.held());
}

#[test]
fn merges_near_ranges() {
    let r = |pack, offset, len| Range { pack: PackId(pack), offset, len };
    let ranges = [r(0, 0, 10), r(0, 15, 10), r(0, 100, 10), r(1, 111, 10)];
    assert_eq!(merge(&ranges, 5, 1000), [r(0, 0, 25), r(0, 100, 10), r(1, 111, 10)]);
    assert_eq!(merge(&ranges, 5, 20).len(), 4);
}

#[test]
fn links_and_sheets_need_no_directory() {
    let mut file = Vec::new();
    let mut w = PackWriter::new(&mut file);
    w.section("before", 1, Kind::Dense, Codec::Raw);
    w.block(0, &block(0)).unwrap();
    w.section("nodes", 1, Kind::Linked, Codec::Deflate);
    let links: Vec<Link> = (0..20).map(|i| w.linked(&block(i)).unwrap()).collect();
    w.section("sheets", 1, Kind::Sheets, Codec::Deflate);
    for i in 0..20 {
        assert_eq!(w.sheet(&block(i)).unwrap(), Some(i as u32));
    }
    // (random bytes don't get smaller)
    let mut seed = 1u32;
    let noise: Vec<u8> = (0..SHEET)
        .map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 24) as u8
        })
        .collect();
    assert_eq!(w.sheet(&noise).unwrap(), None);
    // (zeros do, but a reader unpacks only so much of a block)
    assert_eq!(w.sheet(&vec![0; 1 << 16]).unwrap(), Some(20));
    assert_eq!(w.sheet(&vec![0; (1 << 16) + 1]).unwrap(), None);
    let built = w.finish().unwrap();

    let store = Store::new(1 << 20);
    let id = store.open(built.len, built.root);
    let read = |file: &[u8], r: Range| Some(file[r.offset as usize..r.offset as usize + r.len].to_vec());
    let mut job = retry(|s: &Store| {
        let a = s.linked(id, "nodes", links[7]);
        let b = s.sheet(id, "sheets", 11);
        assert_eq!(s.sheet(id, "sheets", 21).unwrap_or(None), None);
        Ok((a?, b?.unwrap()))
    });
    let ((a, b), t) = drive(&store, &mut job, 0, |r| read(&file, r)).unwrap();
    assert_eq!((&a[..], &b[..block(11).len()]), (&block(7)[..], &block(11)[..]));
    // the root, then both
    assert_eq!(t.round_trips, 2);
<<<<<<< HEAD

    // a link that points elsewhere, a sheet with a wrong byte
    let wrong = Link { at: links[7].at + 1, ..links[7] };
    assert!(
        drive(&store, &mut retry(|s: &Store| s.linked(id, "nodes", wrong)), 0, |r| read(&file, r)).is_none()
    );
    let far = Link { at: u64::MAX, ..links[7] };
    assert_eq!(store.linked(id, "nodes", far), Err(Stop::Damaged));
=======
    // (their blocks have numbers and places, not keys)
    let all = Dataset(vec![id]);
    assert_eq!((store.keys(&all, "nodes"), store.keys(&all, "sheets")), (Ok(vec![]), Ok(vec![])));

    // a link that points elsewhere, a block and a sheet with a wrong byte
    let wrong = Link { at: links[7].at + 1, len: links[7].len };
    assert!(
        drive(&store, &mut retry(|s: &Store| s.linked(id, "nodes", wrong)), 0, |r| read(&file, r)).is_none()
    );
    let far = Link { at: u64::MAX, len: links[7].len };
    assert_eq!(store.linked(id, "nodes", far), Err(Stop::Damaged));
    // a link to a sheet: the sheet that is loaded isn't taken for the block
    let first = drive(&store, &mut retry(|s: &Store| s.sheet(id, "sheets", 0)), 0, |r| read(&file, r));
    assert!(first.is_some());
    let start = |name| store.root(id).unwrap().section(name).unwrap().start();
    let sheet = Link { at: start("sheets") - start("nodes"), len: SHEET as u32 };
    assert_eq!(store.linked(id, "nodes", sheet), Err(Stop::Damaged));
>>>>>>> t3/search-small-tables
    let store = Store::new(1 << 20);
    let id = store.open(built.len, built.root);
    let mut hurt = |r: Range| {
        let mut b = read(&file, r)?;
        if r.offset != built.root {
            b[100] ^= 1;
        }
        Some(b)
    };
    assert!(drive(&store, &mut retry(|s: &Store| s.sheet(id, "sheets", 3)), 0, &mut hurt).is_none());
<<<<<<< HEAD
=======
    assert!(drive(&store, &mut retry(|s: &Store| s.linked(id, "nodes", links[7])), 0, &mut hurt).is_none());
}

#[test]
fn columns_get_their_own_tables_of_codes() {
    // names, numbers, names: no text is there twice
    let mut seed = 1u32;
    let mut next = |of: &[u8]| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        of[(seed >> 16) as usize % of.len()]
    };
    let mut data: Vec<u8> = (0..9000).map(|_| next(b"aeinrst")).collect();
    data.extend((0..9000).map(|_| next(&[200, 201, 202, 203, 204, 205, 206])));
    data.extend((0..9000).map(|_| next(b"AEINRST")));

    let mut file = Vec::new();
    let mut w = PackWriter::new(&mut file);
    w.section("nodes", 1, Kind::Linked, Codec::Deflate);
    let whole = w.packed(&data).unwrap().into_owned();
    let borders: [&[usize]; 4] = [&[], &[9000, 18000], &[0, 9000, 9000, 18000, 27000], &[1, 2, 3, 4]];
    let packed = borders.map(|b| w.packed_columns(&data, b).unwrap().into_owned());
    assert!(packed.iter().all(|p| p.len() <= whole.len()));
    assert!(packed[1].len() * 100 < whole.len() * 99, "{} of {}", packed[1].len(), whole.len());
    assert_eq!(w.packed_columns(&[], &[0]).unwrap(), w.packed(&[]).unwrap());
    let links = packed.map(|p| w.linked_packed(&p).unwrap());
    let built = w.finish().unwrap();

    let store = Store::new(1 << 20);
    let id = store.open(built.len, built.root);
    for link in links {
        let mut job = retry(|s: &Store| s.linked(id, "nodes", link));
        let read = |r: Range| Some(file[r.offset as usize..r.offset as usize + r.len].to_vec());
        assert_eq!(drive(&store, &mut job, 0, read).unwrap().0[..], data[..]);
    }
}

/// The second delta on `base`: blocks that differ a little, one that is new, one that is gone.
fn patches() -> (Vec<u8>, Built) {
    let mut file = Vec::new();
    let mut w = PackWriter::new(&mut file);
    let ((old, built), data) = (base(), Dataset(vec![PackId(0)]));
    let store = Store::new(1 << 20);
    store.open(built.len, built.root);
    let files = Files(vec![old]);
    let patch = |w: &mut PackWriter<_>, section: &'static str, key, new: &[u8]| {
        let mut job =
            retry(|s: &Store| Ok((s.block(&data, section, key)?, s.block_crc(&data, section, key)?)));
        let ((old, crc), _) = drive(&store, &mut job, 0, |r| files.read(r)).unwrap();
        w.block_against(key, new, &old.unwrap(), crc.unwrap()).unwrap();
    };
    w.section("cells", 1, Kind::Keyed, Codec::Patch);
    patch(&mut w, "cells", 4, &changed(2));
    w.block(5, b"five").unwrap();
    w.removed(6).unwrap();
    patch(&mut w, "cells", 8, b"nothing of the old one");
    w.section("dense", 3, Kind::Keyed, Codec::Patch);
    patch(&mut w, "dense", 700, &changed(700));
    let built = w.finish().unwrap();
    (file, built)
}

fn changed(i: u64) -> Vec<u8> {
    let old = block(i);
    [&old[..300], b"put in", &old[300..600], &old[640..]].concat()
}

#[test]
fn a_patched_block_comes_with_its_old_one() {
    let ((old, a), (new, b)) = (base(), patches());
    let files = Files(vec![old, delta().0, new]);
    let open = || {
        let store = Store::new(1 << 20);
        let ids = [a, delta().1, b].map(|p| store.open(p.len, p.root));
        (store, ids)
    };
    let keys = [("cells", 4), ("dense", 700)];
    let (store, [bottom, middle, top]) = open();
    let data = Dataset(vec![top, middle, bottom]);
    let mut job = retry(|s: &Store| {
        keys.iter().for_each(|(section, key)| s.prefetch(&data, section, [*key]));
        keys.iter().map(|(section, key)| s.block(&data, section, *key)).collect::<Result<Vec<_>, _>>()
    });
    // the roots, the old blocks' directory pages (and the patches), the old blocks
    let (got, t) = drive(&store, &mut job, 0, |r| files.read(r)).unwrap();
    assert_eq!(t.round_trips, 3);
    let got: Vec<_> = got.into_iter().map(|b| b.unwrap().to_vec()).collect();
    assert_eq!(got, [changed(2), changed(700)]);
    assert_eq!(drive(&store, &mut job, 0, |r| files.read(r)).unwrap().1.round_trips, 0);
    let get = |key| {
        let mut job = retry(|s: &Store| s.block(&data, "cells", key));
        drive(&store, &mut job, 0, |r| files.read(r)).map(|(b, _)| b.map(|b| b.to_vec()))
    };
    assert_eq!(get(5), Some(Some(b"five".to_vec())));
    assert_eq!(get(6), Some(None));
    assert_eq!(get(8), Some(Some(b"nothing of the old one".to_vec())));
    assert_eq!(get(10), Some(Some(block(5))));

    // without the pack it belongs to, or on another one: also when the new block is in memory already
    for wrong in [vec![top], vec![top, middle]] {
        let data = Dataset(wrong);
        for store in [&store, &open().0] {
            let mut job = retry(|s: &Store| s.block(&data, "cells", 4));
            assert!(drive(store, &mut job, 0, |r| files.read(r)).is_none());
            assert_eq!(store.block(&data, "cells", 4), Err(Stop::Damaged));
        }
    }
    assert_eq!(get(4), Some(Some(changed(2))));
}

#[test]
fn a_damaged_patch_never_panics() {
    let ((old, a), (new, b)) = (base(), patches());
    let mut files = Files(vec![old, new]);
    for at in 0..files.0[1].len() {
        files.0[1][at] ^= 0xFF;
        let store = Store::new(1 << 20);
        let ids = [a, b].map(|p| store.open(p.len, p.root));
        let data = Dataset(vec![ids[1], ids[0]]);
        let mut job = retry(|s: &Store| s.block(&data, "cells", 4));
        if let Some((got, _)) = drive(&store, &mut job, 0, |r| files.read(r)) {
            assert_eq!(got.unwrap().to_vec(), changed(2));
        }
        files.0[1][at] ^= 0xFF;
    }
>>>>>>> t3/search-small-tables
}
