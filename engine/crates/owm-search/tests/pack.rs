//! The formats of a pack, written and read again.
#![cfg(feature = "write")]

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::{BTreeSet, HashMap};
use std::rc::Rc;
use std::sync::Arc;

use owm_search::model::{self, Doc, House, Info, Names, dec_coord};
use owm_search::pack::area::{self, Area, Header, Starts};
<<<<<<< HEAD
use owm_search::pack::houses::Sheet;
use owm_search::pack::houses::write::{SourceHouse, SourceStreet, sheet};
use owm_search::pack::place::write::{FullAddress, Source, Table, put_places};
use owm_search::pack::place::{Parts, Rare, Shared, addresses, places};
=======
use owm_search::pack::details::{self, IN_BLOCK};
use owm_search::pack::houses::Sheet;
use owm_search::pack::houses::write::{SourceHouse, SourceStreet, sheet};
use owm_search::pack::place::write::{FullAddress, Source, Table, put_places};
use owm_search::pack::place::{self, Parts, Place, Rare, Shared, addresses, places};
>>>>>>> t3/search-small-tables
use owm_search::pack::slips;
use owm_search::pack::tree::write::{Builder, Pair, Shape, below, ends, link, pages, top};
use owm_search::pack::tree::{self, Branch, Entry, Page, Pages};
use owm_search::pack::words::{self, Word};
use owm_store::{Link, Reader};

fn names(list: &[(&str, &str)]) -> Names {
    list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

fn shared() -> Shared {
    let list = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    Shared {
        name_keys: list(&["default", "de", "fr"]),
<<<<<<< HEAD
        extra_keys: list(&["cuisine"]),
=======
        extra_keys: list(&["cuisine", "website", "phone"]),
        own_keys: 1,
>>>>>>> t3/search-small-tables
        kv: list(&["highway=residential", "amenity=cafe"]),
        rare: Rare::default(),
        countries: list(&["lu", "de"]),
        country_terms: vec![list(&["luxemburg", "lu"]), list(&["deutschland", "de"])],
        country_words: Arc::new(vec![list(&["luxemburg", "lu"]), list(&["deutschland", "de"])]),
    }
}

fn sources() -> Vec<Source> {
    let address = |city: &str, pc: Option<&str>| FullAddress {
        parts: [Names::new(), Names::new(), names(&[("default", city)]), Names::new(), Names::new()],
        postcode: pc.map(str::to_string),
        country: 0,
        more: if pc.is_some() { "minett sud".into() } else { String::new() },
<<<<<<< HEAD
=======
        around: if pc.is_some() { vec!["zolver".into(), "bieles".into(), "lu".into()] } else { Vec::new() },
>>>>>>> t3/search-small-tables
    };
    vec![
        Source {
            doc: Doc {
                lon: 61_234_560,
                lat: 496_123_450,
                importance: 0.25,
                kv: 0,
                kind: 1,
                flags: 9,
                country: 0,
            },
            info: Info {
                n: names(&[("default", "Rue de l'Église"), ("de", "Kirchstraße")]),
                o: "W17".into(),
                h: Some((70_000, 12)),
                pts: vec![[6.125, 49.625]],
                ..Info::default()
            },
            address: address("Esch-sur-Alzette", Some("4001")),
        },
        Source {
            doc: Doc {
                lon: -61_000_000,
                lat: 496_000_000,
                importance: 0.0,
                kv: 2,
                kind: 8,
                flags: 0,
                country: 0,
            },
            info: Info {
                k: "craft".into(),
                v: "tinsmith".into(),
                n: names(&[("default", "Café Süd")]),
                s: Some(names(&[("default", "Grand-Rue")])),
                hn: Some("12a".into()),
<<<<<<< HEAD
                x: names(&[("cuisine", "coffee_shop")]),
=======
                x: names(&[("cuisine", "coffee_shop"), ("website", "https://cafe.example")]),
>>>>>>> t3/search-small-tables
                e: Some([-6.1001, 49.601, -6.0999, 49.599]),
                ..Info::default()
            },
            address: address("Esch-sur-Alzette", None),
        },
    ]
}

fn block(shared: &Shared, sources: &[Source]) -> Vec<u8> {
    let mut table = Table::default();
    for s in sources {
        table.add(&s.address);
    }
    let list: Vec<(u32, bool, &Source)> =
        sources.iter().enumerate().map(|(i, s)| (i as u32 * 5, i == 0, s)).collect();
    let mut out = Vec::new();
    table.write(&mut out, shared);
    put_places(&mut out, shared, &list, |a| table.id(a));
    out
}

#[test]
fn places_come_back_as_they_were() {
    let (shared, sources) = (shared(), sources());
    let bytes = block(&shared, &sources);
    let mut r = Reader(&bytes);
    let mut parts = Parts::default();
    let table = addresses(&mut r, &shared).unwrap();
    let back = places(&mut r, &shared, 100, &table).unwrap();
    assert!(r.0.is_empty());
    for (i, (p, s)) in back.iter().zip(&sources).enumerate() {
        assert_eq!((p.id, p.primary), (100 + i as u32 * 5, i == 0));
        assert_eq!(p.doc, s.doc);
        let info = p.info(&shared, &mut parts).unwrap();
        assert_eq!((&info.n, &info.s, &info.hn), (&s.info.n, &s.info.s, &s.info.hn));
<<<<<<< HEAD
        assert_eq!((&info.o, &info.x, info.h, &info.pts), (&s.info.o, &s.info.x, s.info.h, &s.info.pts));
=======
        assert_eq!((&info.o, info.h, &info.pts), (&s.info.o, s.info.h, &s.info.pts));
        // (its website stands elsewhere)
        let own = [Names::new(), names(&[("cuisine", "coffee_shop")])];
        assert_eq!((&info.x, p.has_details), (&own[i], i == 1));
>>>>>>> t3/search-small-tables
        assert_eq!(info.pc, s.address.postcode);
        assert_eq!(info.cc, "LU");
        // (the second one's kind isn't in the shared table)
        assert_eq!((&*info.k, &*info.v), [("highway", "residential"), ("craft", "tinsmith")][i]);
        assert_eq!(parts.get(info.a[2]), Some(&s.address.parts[2]));
        match (info.e, s.info.e) {
            (Some(a), Some(b)) => assert!(a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-6)),
            (a, b) => assert_eq!(a, b),
        }
    }
<<<<<<< HEAD
    assert_eq!(back[0].info(&shared, &mut parts).unwrap().r, ["4001", "esch sur alzette", "lu", "luxemburg"]);
=======
    // (then the towns besides its parts, one of them called like the country's code)
    let terms = ["4001", "esch sur alzette", "lu", "luxemburg", "zolver", "bieles", "lu"];
    assert_eq!(back[0].info(&shared, &mut parts).unwrap().r, terms);
>>>>>>> t3/search-small-tables
    // found by its names, in one word too, and by its address
    assert!(
        back[0].named("eglise", false)
            && back[0].named("kirchstr", true)
            && !back[0].named("kirchstr", false)
    );
    assert!(back[0].addressed("esch", false) && back[0].addressed("4001", false));
    // … and by words that no answer shows
    assert!(back[0].addressed("minett", false) && back[0].addressed("sud", false));
<<<<<<< HEAD
=======
    assert!(back[0].addressed("zolver", false) && !back[1].addressed("zolver", false));
>>>>>>> t3/search-small-tables
    // ("ue" is folded to "u", as in "Muenchen")
    assert!(back[1].addressed("grandru", false) && !back[1].named("grandru", true));
}

#[test]
<<<<<<< HEAD
=======
fn further_tags_are_found_by_a_places_number() {
    let shared = shared();
    let tags = |i: u32| {
        names(&[
            ("cuisine", "coffee_shop"),
            ("phone", &format!("+352 {i}")),
            ("website", "https://cafe.example"),
        ])
    };
    // three blocks, the middle one empty
    let places = [3, 31, 64, 70].map(|i| (i, tags(i)));
    let block = |k: u32| {
        let own: Vec<(u32, &Names)> =
            places.iter().filter(|p| p.0 / IN_BLOCK == k).map(|p| (p.0, &p.1)).collect();
        if own.is_empty() { Vec::new() } else { details::write::block(&own, &shared) }
    };
    let blocks = [0, 1, 2].map(block);
    let sizes = [0, 1, 2].map(|i| blocks[i].len() as u32);
    let list = details::write::list(&sizes);
    let (first, last) = (blocks[0].len() as u32, blocks[2].len() as u32);
    let end = 1050 + (first + last) as u64;
    let link_to = |number, end| details::link(&list, Link { at: 1000, len: 50 }, number, end);
    let link = |number| link_to(number, end);
    assert_eq!(link(31), Some(Link { at: 1050, len: first }));
    assert_eq!((link(32), link(96)), (None, None));
    assert_eq!(link(64), Some(Link { at: 1050 + first as u64, len: last }));
    // (the last one reaches into the next area)
    assert!(link_to(31, end - 1).is_some() && link_to(64, end - 1).is_none());
    for (number, tags) in &places {
        let block = &blocks[(number / IN_BLOCK) as usize];
        let mut found = details::tags(block, *number, &shared).unwrap();
        assert_eq!(found.len(), 2);
        found.insert("cuisine".into(), "coffee_shop".into());
        assert_eq!(&found, tags);
        assert_eq!(details::tags(block, number + 1, &shared), None);
    }
    for block in [&blocks[0], &list] {
        for i in 0..block.len() {
            for v in [0, 1, 0x7F, 0x80, 0xFF] {
                let mut b = block.clone();
                b[i] = v;
                for b in [&b[..], &b[..i]] {
                    let _ = (details::tags(b, 31, &shared), details::link(b, Link::default(), 70, 1 << 40));
                }
            }
        }
    }
}

#[test]
>>>>>>> t3/search-small-tables
fn damaged_places_dont_panic() {
    let (shared, sources) = (shared(), sources());
    let bytes = block(&shared, &sources);
    for i in 0..bytes.len() {
        for v in [0, 1, 0x7F, 0x80, 0xFF] {
            let mut b = bytes.clone();
            b[i] = v;
            for b in [&b[..], &b[..i]] {
                let mut r = Reader(b);
                if let Some(t) = addresses(&mut r, &shared) {
                    for p in places(&mut r, &shared, 100, &t).unwrap_or_default() {
                        let _ = (p.named("a", true), p.addressed("a", true));
                        let _ = p.info(&shared, &mut Parts::default());
                    }
                }
                let _ = Page::parse(b);
                let _ = words::parse(b);
            }
        }
    }
}

/// Counts the memory that each thread holds, for the test below.
struct Counted;

thread_local! {
    static HELD: Cell<isize> = const { Cell::new(0) };
    static MOST: Cell<isize> = const { Cell::new(0) };
}

fn count(bytes: isize) {
    HELD.set(HELD.get() + bytes);
    MOST.set(MOST.get().max(HELD.get()));
}

// SAFETY: the system's allocator does the work.
unsafe impl GlobalAlloc for Counted {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        count(l.size() as isize);
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        count(-(l.size() as isize));
        unsafe { System.dealloc(p, l) }
    }
}

#[global_allocator]
static COUNTED: Counted = Counted;

#[test]
fn a_small_damaged_block_cant_fill_the_memory() {
    let shared = shared();
    let places_of = |b: &[u8]| {
        let mut r = Reader(b);
        let table = addresses(&mut r, &shared)?;
        places(&mut r, &shared, 100, &table)
    };
<<<<<<< HEAD
    let small = Area { bounds: [0, 0, 1_000_000, 1_000_000], places: 9, ..Area::default() };
=======
    let small = Area { bounds: [0, 0, 1_000_000, 1_000_000], places: 9, end: 1 << 40, ..Area::default() };
>>>>>>> t3/search-small-tables
    let house = |n: u64| SourceHouse {
        house: House {
            lon: 61_000_000,
            lat: 496_000_000,
            osm: n,
            number: "1".into(),
            postcode: Some("4001".into()),
            street: 0,
        },
        parts: [names(&[("default", "Lallange")]), Names::new()],
    };
    let (sources, own) = (sources(), [house(8), house(9)]);
    let street = |id, place| SourceStreet { id, place, houses: &own, before: 0, all: 2 };
    let starts = [(vec!["rue".to_string(), "gare".to_string()], 40)];
<<<<<<< HEAD
    let entry = |key: &str, kind| Entry { key: key.into(), kind, link: Link { at: 0, len: 0, crc: 7 } };
=======
    let entry = |key: &str, kind| Entry { key: key.into(), kind, link: Link { at: 0, len: 0 } };
>>>>>>> t3/search-small-tables
    let entries = [
        entry("ha", tree::Kind::Node { pairs: 9, exact: 1, bytes: 9, small: true }),
        entry("hab\0", tree::Kind::Leaf { to: "habe".into(), pairs: 9 }),
        entry("haupt\0a", tree::Kind::Part { pairs: 9, cut: true, at: Some([1, 2, 3, 4]) }),
    ];
    let page = Page { above: entries[..1].to_vec(), entries: entries[1..].to_vec() };
    let mut pages = Vec::new();
    Pages(vec![("ha".into(), Link::default()), ("haupt".into(), Link::default())]).write(&mut pages);
<<<<<<< HEAD
    let mut all = Vec::new();
    area::write::put_all(&mut all, [0, 0, 2000, 1000], true);
    area::write::put_line(&mut all, [0, 0, 2000, 1000], 0, 1000);
    area::write::put_area(&mut all, &small, 1000);
    area::write::put_area(&mut all, &small, 1000);
=======
    let mut line = Vec::new();
    area::write::put_line(&mut line, [0, 0, 2000, 1000], 0, 1000);
    let all = area::write::areas([0, 0, 2000, 1000], &[(&line, small, 1000), (&[], small, 1000)]).0;
>>>>>>> t3/search-small-tables
    let mut table = Table::default();
    table.add(&sources[0].address);
    let header = area::write::header(
        &small,
        &area::write::Parts {
            points: Link::default(),
            words: Link::default(),
            starts: Link::default(),
<<<<<<< HEAD
=======
            details: Link::default(),
>>>>>>> t3/search-small-tables
            buckets: &[("a".into(), Link::default(), 5), ("ab".into(), Link::default(), 4)],
            first_sheet: 3,
            sheets: &[[0, 0, 1000, 1000]],
            common: &["rue".into()],
            countries: &[(1, 5000, 5000)],
            addresses: &table,
        },
        &shared,
    );
    let word = Word { word: "esch".into(), places: 900, areas: vec![(0, 9), (3, 1)], cut: false };
    let node = Entry { key: "ha".repeat(5000), ..entries[0].clone() };

    // each kind of block: a good one, and what reads it
    type Read<'a> = Box<dyn Fn(&[u8]) -> bool + 'a>;
    let kinds: Vec<(&str, Vec<u8>, Read)> = vec![
        ("areas", all, Box::new(|b| area::areas(&mut Reader(b)).is_some())),
        ("header", header, Box::new(|b| Header::parse(b, &small, &shared).is_some())),
        ("starts", area::write::starts(&[starts.to_vec()]), Box::new(|b| Starts::parse(b, 1).is_some())),
<<<<<<< HEAD
        ("vocabulary", area::write::vocabulary(&["ab", "abc"]), Box::new(|b| area::vocabulary(b).is_some())),
        ("points", vec![2, 0, 2, 2, 1, 2, 2], Box::new(|b| area::points(b, &small).is_some())),
=======
        (
            "details",
            details::write::block(&[(5, &sources[1].info.x)], &shared),
            Box::new(|b| details::tags(b, 5, &shared).is_some()),
        ),
        (
            "links of details",
            details::write::list(&[9, 0]),
            Box::new(|b| details::link(b, Link::default(), 5, 1 << 40).is_some()),
        ),
        ("vocabulary", area::write::vocabulary(&["ab", "abc"]), Box::new(|b| area::vocabulary(b).is_some())),
        (
            "points",
            vec![2, 0, 2, 2, 1, 2, 2, 1, 1, 2, 2],
            Box::new(|b| area::PlacePoints::parse(b, &small).is_some()),
        ),
>>>>>>> t3/search-small-tables
        ("places", block(&shared, &sources), Box::new(|b| places_of(b).is_some())),
        (
            "houses",
            sheet(&[street(900, &sources[0]), street(17, &sources[1])], &shared),
            Box::new(|b| Sheet::parse(b, 3, &shared).is_some()),
        ),
        ("page", page.write(), Box::new(|b| Page::parse(b).is_some())),
        ("pages", pages, Box::new(|b| Pages::parse(&mut Reader(b)).is_some())),
        ("below", vec![0], Box::new(|b| tree::below(&node, b).is_some())),
        ("words", words::write(&[word]), Box::new(|b| words::parse(b).is_some())),
        ("slips", vec![1, 0, 0, 0, 0, 0, 0, 0], Box::new(|b| slips::find(b, &"a".repeat(24)).is_some())),
    ];
    // after any beginning of a good block: a number, maybe a long string (alone, the first of a
    // list, or after a 0), then the same byte or two
    // again and again ("as many bytes of the one before as it has, and none")
    let varint = |v: u64| {
        let mut out = Vec::new();
        owm_store::put_varint(&mut out, v);
        out
    };
    let long = [&varint(10_000)[..], &[b'a'; 10_000]].concat();
    let again = [&varint(10_000)[..], &[0]].concat();
    let mut rest: Vec<Vec<u8>> = Vec::new();
    for n in [1, 1000, 20_000, 60_000] {
        for start in [Vec::new(), long.clone(), [&[0], &long[..]].concat(), [&[1], &long[..]].concat()] {
            for fill in [&[0][..], &[1], &[2], &[0x7F], &again] {
                for len in [5000, 60_000] {
                    let fill = fill.iter().copied().cycle().take(len);
                    rest.push(varint(n).into_iter().chain(start.iter().copied()).chain(fill).collect());
                }
            }
        }
    }
<<<<<<< HEAD
    // (a damaged block takes some hundred times its length at most: what a search keeps is counted by that)
=======
    // (a damaged block takes some hundred times its length at most)
>>>>>>> t3/search-small-tables
    let check = |kind: &str, read: &dyn Fn(&[u8]) -> bool, bad: &[u8]| {
        let before = HELD.get();
        MOST.set(before);
        read(bad);
        let (most, len) = ((MOST.get() - before) as usize, bad.len());
        assert!(most < 256 * len + (4 << 20), "{kind}: {len} bytes take {most}");
    };
    // many streets that all say they have more houses than the sheet has bytes for together
    let many = sheet(
        &(0..600).map(|i| SourceStreet { houses: &[], ..street(i, &sources[0]) }).collect::<Vec<_>>(),
        &shared,
    );
    let counts = varint(50_000).into_iter().cycle().take(60_000);
    let bad: Vec<u8> = many[..many.len() - 602].iter().copied().chain(counts).collect();
    check("houses of many streets", &|b| Sheet::parse(b, 3, &shared).is_some(), &bad);
    for (kind, good, read) in &kinds {
        assert!(read(good), "{kind}");
        for i in 0..=good.len() {
            for rest in &rest {
                check(kind, read, &[&good[..i], rest].concat());
            }
        }
    }
}

<<<<<<< HEAD
=======
/// A block taken apart, and the bytes it says it takes.
type Taken = (Box<dyn std::any::Any>, usize);

/// `Limits::memory` counts what blocks say they take: the allocator knows how much that is.
#[test]
fn what_blocks_say_they_take_is_what_they_take() {
    let shared = shared();
    let varint = |v: u64| {
        let mut out = Vec::new();
        owm_store::put_varint(&mut out, v);
        out
    };
    let check = |what: &str, bytes: &[u8], read: &dyn Fn(&[u8]) -> Taken| {
        let before = HELD.get();
        let (block, said) = read(bytes);
        let held = (HELD.get() - before) as usize;
        assert!(held > 100_000 && said < 16 * held && held < 4 * said, "{what}: {held} bytes, {said} said");
        drop(block);
    };
    let counted = |places: Vec<Place>| -> (Vec<Rc<Place>>, usize) {
        let places: Vec<Rc<Place>> = places.into_iter().map(Rc::new).collect();
        let said = place::places_memory(&places) + place::addresses_memory(&places);
        (places, said)
    };
    let read_sheet = |b: &[u8]| -> Taken {
        let (sheet, streets) = Sheet::parse(b, 3, &shared).unwrap();
        let (streets, places) = counted(streets);
        let said = sheet.memory() + places;
        (Box::new((sheet, streets)), said)
    };
    let read_places = |b: &[u8]| -> Taken {
        let mut r = Reader(b);
        let table = addresses(&mut r, &shared).unwrap();
        let found = places(&mut r, &shared, 100, &table).unwrap();
        drop(table);
        let (found, said) = counted(found);
        (Box::new(found), said)
    };
    // localities that no house has: a list without names, one with a letter, one with many
    let none = sheet(&[], &shared);
    for (what, list) in [
        ("no name", vec![0]),
        ("a letter", vec![1, 0, 1, b'a']),
        ("names", [&[60][..], &[1, 4, b'a', b'b', b'c', b'd'].repeat(60)].concat()),
    ] {
        let lists = list.iter().copied().cycle().take(5000 * list.len());
        let b: Vec<u8> = none[..none.len() - 1].iter().copied().chain(varint(5000)).chain(lists).collect();
        check(what, &b, &read_sheet);
    }
    // houses, each with a locality of its own, and streets without houses
    let source = &sources()[0];
    let houses: Vec<SourceHouse> = (0..2000)
        .map(|i| SourceHouse {
            house: House { osm: i, number: i.to_string(), postcode: Some("4001".into()), ..House::default() },
            parts: [names(&[("default", &format!("Lallange {i}"))]), Names::new()],
        })
        .collect();
    let street = |id, houses| SourceStreet { id, place: source, houses, before: 0, all: 2000 };
    check("houses", &sheet(&[street(1, &houses)], &shared), &read_sheet);
    check("streets", &sheet(&(0..900).map(|i| street(i, &[])).collect::<Vec<_>>(), &shared), &read_sheet);
    // places with many addresses, names, tags, points
    let many = |change: &dyn Fn(usize, &mut Source)| -> Vec<u8> {
        let mut list = vec![sources().swap_remove(1); 900];
        list.iter_mut().enumerate().for_each(|(i, s)| change(i, s));
        block(&shared, &list)
    };
    check("places", &many(&|_, _| ()), &read_places);
    let towns = |i: usize, s: &mut Source| s.address.parts[2] = names(&[("default", &format!("Esch {i}"))]);
    check("towns", &many(&towns), &read_places);
    check("tags", &many(&|_, s| s.info.x = names(&[("cuisine", &"pizza;".repeat(40))])), &read_places);
    check("points", &many(&|_, s| s.info.pts = vec![[6.1, 49.6]; 50]), &read_places);
    check("numbers", &many(&|_, s| s.info.hn = Some("12a".repeat(300))), &read_places);

    // an area's header: addresses of which each part is an empty list of names (a byte), and one word after
    // the other that begins like the last one, which are a few bytes each too
    let small = Area { bounds: [0, 0, 1_000_000, 1_000_000], places: 9, end: 1 << 40, ..Area::default() };
    let buckets = |list: &[(String, Link, u32)], common: &[String]| {
        let parts = area::write::Parts {
            points: Link::default(),
            words: Link::default(),
            starts: Link::default(),
            details: Link::default(),
            buckets: list,
            first_sheet: 3,
            sheets: &[[0, 0, 1000, 1000]],
            common,
            countries: &[],
            addresses: &Table::default(),
        };
        area::write::header(&small, &parts, &shared)
    };
    let read_header = |b: &[u8]| -> Taken {
        let h = Header::parse(b, &small, &shared).unwrap();
        let said = h.memory();
        (Box::new(h), said)
    };
    let none = buckets(&[], &[]);
    assert!(none.ends_with(&[0, 0]));
    let parts = [varint(50_000), vec![0; 50_001]].concat();
    check("empty parts", &[&none[..none.len() - 2], &parts].concat(), &read_header);
    // a header whose blocks reach into the next area
    let long = buckets(&[("a".into(), Link { at: 0, len: 900 }, 1)], &[]);
    let of = |end| Header::parse(&long, &Area { end, ..small }, &shared).is_some();
    assert!(of(900) && !of(899));
    let words: Vec<String> = (10_000..15_000).map(|i| format!("{}{i}", "a".repeat(100))).collect();
    let list: Vec<_> = words.iter().map(|w| (w.clone(), Link::default(), 0)).collect();
    check("buckets", &buckets(&list, &[]), &read_header);
    check("short buckets", &buckets(&vec![(String::new(), Link::default(), 0); 9000], &[]), &read_header);
    check("common words", &buckets(&[], &words), &read_header);

    // what else stands in blocks
    let vocabulary = area::write::vocabulary(&words.iter().map(String::as_str).collect::<Vec<_>>());
    check("vocabulary", &vocabulary, &|b| {
        let words = area::vocabulary(b).unwrap();
        let said = place::texts_memory(&words);
        (Box::new(words), said)
    });
    for of in [vec![], vec!["rue".to_string(), "gare".to_string()]] {
        check("starts", &area::write::starts(&[vec![(of, 40); 9000]]), &|b| {
            let starts = Starts::parse(b, 1).unwrap();
            let said = starts.memory();
            (Box::new(starts), said)
        });
    }
    let mut points = Vec::new();
    area::write::points(&mut points, &(0..30_000).map(|i| (i, 100, 100)).collect::<Vec<_>>());
    points.push(0);
    let many = Area { places: 30_000, ..small };
    // (the last one is a place of the next area)
    assert!(area::PlacePoints::parse(&points, &Area { places: 29_999, ..small }).is_none());
    check("points of an area", &points, &|b| {
        let points = area::PlacePoints::parse(b, &many).unwrap();
        let said = points.memory();
        (Box::new(points), said)
    });
    let node = tree::Kind::Node { pairs: 9, exact: 1, bytes: 9, small: true };
    for leaf in [false, true] {
        let kind = |w: &String| match leaf {
            true => tree::Kind::Leaf { to: w.clone(), pairs: 9 },
            false => node.clone(),
        };
        let entries = words.iter().map(|w| Entry { key: w.clone(), kind: kind(w), link: Link::default() });
        check("page", &Page { above: Vec::new(), entries: entries.collect() }.write(), &|b| {
            let page = Page::parse(b).unwrap();
            let said = page.memory();
            (Box::new(page), said)
        });
    }
    for areas in [0, 30] {
        let word = |w: &String| Word {
            word: w.clone(),
            places: 9,
            areas: (0..areas).map(|i| (i, 1)).collect(),
            cut: false,
        };
        check("words", &words::write(&words.iter().map(word).collect::<Vec<_>>()), &|b| {
            let words: Vec<Rc<Word>> = words::parse(b).unwrap().into_iter().map(Rc::new).collect();
            let said = words.iter().map(|w| w.memory()).sum();
            (Box::new(words), said)
        });
    }
}

#[test]
fn a_house_with_several_numbers_is_as_high_as_the_last() {
    for (number, highest) in [("12-16", "16"), ("1234/12", "1234"), ("8a-c", "8"), ("315", "315"), ("", "")] {
        assert_eq!(area::write::highest(number), area::height(highest), "{number}");
    }
}

/// A kind of place that the root doesn't have stays in memory until the pack is closed.
#[test]
fn a_rare_kind_has_no_long_name() {
    let shared = shared();
    let kind = |len: usize| {
        let mut s = sources().swap_remove(1);
        s.info.v = "x".repeat(len);
        s
    };
    let read = |b: &[u8]| {
        let mut r = Reader(b);
        let table = addresses(&mut r, &shared).unwrap();
        places(&mut r, &shared, 100, &table).is_some()
    };
    let most = owm_search::pack::TEXT - "craft=".len();
    assert!(read(&block(&shared, &[kind(most)])) && !read(&block(&shared, &[kind(most + 1)])));
}

>>>>>>> t3/search-small-tables
#[test]
fn houses_come_back_as_they_were() {
    let shared = shared();
    let house = |number: &str, osm: u64, pc: Option<&str>, own: &str| SourceHouse {
        house: House {
            lon: 61_000_000 + osm as i32 % 1000 * 10,
            lat: 496_000_000 - osm as i32 % 777 * 10,
            osm,
            number: number.into(),
            postcode: pc.map(str::to_string),
            street: 0,
        },
        parts: [if own.is_empty() { Names::new() } else { names(&[("default", own)]) }, Names::new()],
    };
    let a = [
        house("1", 2 << 62 | 11_000_000_123, Some("4001"), ""),
        house("12 A", 1 << 62 | 5, None, "Lallange"),
        house("2", 2 << 62 | 11_000_000_001, Some("4002"), ""),
        house("3", model::HN_DOC | 42, None, ""),
        house("4", 0, None, ""),
    ];
    let b = [house("7", 3 << 62 | 9, Some("4001"), "Lallange")];
    let places = sources();
    let street = |id, place, houses, before, all| SourceStreet { id, place, houses, before, all };
    let list = [street(900, &places[0], &a, 0, 5), street(17, &places[1], &b, 0, 1)];
    let bytes = sheet(&list, &shared);
    let (s, streets) = Sheet::parse(&bytes, 3, &shared).unwrap();
    let all: Vec<&SourceHouse> = a.iter().chain(&b).collect();
    assert_eq!(s.houses.len(), 6);
    for (i, (h, w)) in s.houses.iter().zip(all).enumerate() {
        assert_eq!(*h, House { street: if i < 5 { 900 } else { 17 }, ..w.house.clone() });
<<<<<<< HEAD
        assert_eq!(s.parts(i).0.unwrap_or_default(), w.parts[0]);
        assert_eq!(s.parts(i).1, None);
=======
        assert_eq!(s.parts(i, &shared).0.unwrap_or_default(), w.parts[0]);
        assert_eq!(s.parts(i, &shared).1, None);
>>>>>>> t3/search-small-tables
    }
    assert_eq!(s.numbers[1], "12a");
    // the streets, with their first houses
    let found: Vec<_> = streets.iter().map(|p| (p.id, p.doc, p.houses)).collect();
    assert_eq!(
        found,
        [(900, places[0].doc, Some((3 << 16, 5))), (17, places[1].doc, Some((3 << 16 | 5, 1)))]
    );
    assert_eq!(s.streets, [(900, true), (17, true)]);
    // the last of a street's three sheets
    let last = sheet(&[street(900, &places[0], &a, 2, 405)], &shared);
    let (s, streets) = Sheet::parse(&last, 12, &shared).unwrap();
    assert_eq!((streets[0].houses, &s.streets[..]), (Some((10 << 16, 405)), &[(900, false)][..]));
    for i in 0..last.len() {
        for v in [0, 1, 0x7F, 0x80, 0xFF] {
            let mut b = last.clone();
            b[i] = v;
            let _ = (Sheet::parse(&b, 1, &shared), Sheet::parse(&b[..i], 1, &shared));
        }
    }
}

#[test]
fn areas_are_what_the_lines_cut() {
<<<<<<< HEAD
    let mut out = Vec::new();
    let all = [-20_000, 0, 60_000, 100_000];
    area::write::put_all(&mut out, all, true);
    let link = |len| Link { at: 0, len, crc: 7 };
=======
    let all = [-20_000, 0, 60_000, 100_000];
    let link = |len| Link { at: 0, len };
>>>>>>> t3/search-small-tables
    let one = Area {
        bounds: [-20_000, 0, 11_000, 100_000],
        places: 5,
        country: 3,
        header: link(10),
        top: link(6),
        ..Area::default()
    };
    let two = Area {
        bounds: [11_000, 0, 60_000, 4_000],
        first_id: 5,
        places: 2,
        border: true,
        reach: [0, 24, 300, 1],
        header: link(20),
        ..one
    };
    let three =
        Area { bounds: [11_000, 4_000, 60_000, 100_000], first_id: 7, places: 1, header: link(1), ..one };
<<<<<<< HEAD
    area::write::put_line(&mut out, all, 0, 11_000);
    area::write::put_area(&mut out, &one, 1000);
    area::write::put_line(&mut out, [11_000, 0, 60_000, 100_000], 1, 4_000);
    area::write::put_area(&mut out, &two, 50);
    area::write::put_area(&mut out, &three, 60);
    let back = area::areas(&mut Reader(&out)).unwrap();
    let at = |a: Area, at| {
        let top = Link { at: at + a.header.len as u64, ..a.top };
        Area { header: Link { at, ..a.header }, top, ..a }
    };
    assert_eq!(back, [at(one, 0), at(two, 1000), at(three, 1050)]);
=======
    let mut lines = [Vec::new(), Vec::new()];
    area::write::put_line(&mut lines[0], all, 0, 11_000);
    area::write::put_line(&mut lines[1], [11_000, 0, 60_000, 100_000], 1, 4_000);
    let list = [(&lines[0][..], one, 1000), (&lines[1][..], two, 50), (&[][..], three, 60)];
    let (out, _) = area::write::areas(all, &list);
    let none = area::write::areas(all, &[]).0;
    assert_eq!(area::areas(&mut Reader(&none)), Some(Vec::new()));
    let back = area::areas(&mut Reader(&out)).unwrap();
    let at = |a: Area, at, end| {
        let top = Link { at: at + a.header.len as u64, ..a.top };
        Area { header: Link { at, ..a.header }, top, end, ..a }
    };
    assert_eq!(back, [at(one, 0, 1000), at(two, 1000, 1050), at(three, 1050, 1110)]);
>>>>>>> t3/search-small-tables
    // damaged: no endless cutting, no crash
    for i in 0..out.len() {
        for v in [0, 1, 2, 0x7F, 0x80, 0xFF] {
            let mut b = out.clone();
            b[i] = v;
            let _ = area::areas(&mut Reader(&b));
        }
    }
    let words = ["esch", "eschdorf", "łódź", "łódzka"];
    assert_eq!(area::vocabulary(&area::write::vocabulary(&words)).unwrap(), words);
    assert_eq!([-1001, -1000, -999, 0, 1].map(area::write::line), [-1000, -1000, 0, 0, 1000]);
}

#[test]
fn sheets_that_may_have_a_street_with_the_number() {
    assert_eq!(
        ["", "7", "16a", "17", "18", "31", "32", "315"].map(area::height),
        [0, 7, 16, 16, 17, 23, 24, 49]
    );
    let street = |words: &str, highest: &str| {
        (words.split(' ').map(str::to_string).collect::<Vec<_>>(), area::height(highest))
    };
    let sheets = [
        vec![street("rue de la gare", "40"), street("grand rue", "315")],
        vec![],
        vec![street("beaulieu", "320"), street("rue j", "9")],
    ];
    let bytes = area::write::starts(&sheets);
    let starts = Starts::parse(&bytes, 3).unwrap();
    let (yes, no) = (Some(true), None);
    let find = |words: &[&str], number: &str, other| {
        let forms: Vec<_> = words.iter().enumerate().map(|(i, w)| (i, *w, true)).collect();
        let mut found = starts.sheets(&forms, area::height(number), other);
        found.resize(3, None);
        found
    };
    assert_eq!(find(&["be"], "315", 0), [no, no, yes]);
    assert_eq!(find(&["r"], "", 0), [yes, no, yes]);
    assert_eq!(find(&["rue"], "300", 0), [yes, no, no]);
    assert_eq!(find(&["rue", "gare"], "45", 0), [no, no, no]);
    // "gare" may be the town
    assert_eq!(find(&["rue", "gare"], "9", 2), [yes, no, Some(false)]);
    for i in 0..bytes.len() {
        for v in [0, 1, 0x7F, 0xFF] {
            let mut b = bytes.clone();
            b[i] = v;
            let _ = (Starts::parse(&b, 3), Starts::parse(&b[..i], 3));
        }
    }
}

#[test]
fn address_words() {
    let list = vec![
        Word { word: "esch".into(), places: 900, areas: vec![(0, 9), (3, 1), (400, 15)], cut: false },
        Word { word: "eschdorf".into(), places: 1, areas: vec![(7, 0)], cut: false },
        Word { word: "luxemburg".into(), places: 90_000, areas: Vec::new(), cut: true },
    ];
    assert_eq!(words::parse(&words::write(&list)), Some(list));
}

/// Words with many places, long common starts and letters of several bytes.
fn pairs() -> (Vec<String>, Vec<Pair>) {
    let mut seed = 7u32;
    let mut next = |n: u32| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 8) % n
    };
    let letters = ["a", "b", "ł", "haupt"];
    let mut list: Vec<(String, u32)> = Vec::new();
    for place in 0..3000 {
        for _ in 0..1 + next(3) {
            let mut w = String::new();
            for _ in 0..1 + next(5) {
                w.push_str(letters[(next(4) * next(4) / 3) as usize]);
            }
            list.push((w, place));
        }
        if place % 3 == 0 {
            list.push(("haupt".into(), place));
        }
    }
    let words: Vec<String> = list.iter().map(|l| l.0.clone()).collect::<BTreeSet<_>>().into_iter().collect();
    let mut pairs: Vec<Pair> =
        list.iter().map(|(w, p)| (words.binary_search(w).unwrap() as u32, *p)).collect();
    pairs.sort_unstable();
    pairs.dedup();
    (words, pairs)
}

#[test]
fn the_tree_finds_what_a_look_at_every_word_finds() {
    let (words, pairs) = pairs();
    // less important with a higher number, many alike
    let rank = |p: u32| (p / 10) as u64 * 10_000 + p as u64;
    let place_at = |p: u32| ((p * 7919 % 3000) as i32 * 100_000, (p * 104_729 % 2900) as i32 * 100_000);
    for (flat, leaf, part, word) in [(0, 20, 30, 100_000), (300, 20, 30, 100_000), (300, 128, 128, 300)] {
        let shape = Shape { node: 64, flat, leaf, part, word };
        let mut b = Builder::build(&words, shape, &rank, &place_at, pairs.clone());
        assert!(b.entries.windows(2).all(|e| e[0].key < e[1].key));
        // the last block first, as in the file; `below`: what each block says is below it
        let ends = ends(&b.entries);
        let (mut at, mut block_at) = (0u64, HashMap::new());
        let mut below_of: HashMap<u64, Vec<u8>> = HashMap::new();
        for i in (0..b.entries.len()).rev() {
            below_of.insert(at, below(&b.entries, &ends, i, at));
            let len = 1000 + i as u32 * 37 % 3000;
<<<<<<< HEAD
            link(&mut b.entries, &ends, i, Link { at, len, crc: 0 });
=======
            link(&mut b.entries, &ends, i, Link { at, len });
>>>>>>> t3/search-small-tables
            block_at.insert(at, i);
            at += len as u64;
        }
        let root = top(&b.entries, 2);
        assert_eq!(root.iter().map(|e| e.key.as_str()).collect::<Vec<_>>(), ["a", "h"]);
        let pages: Vec<(String, Page)> = pages(&b.entries, 400)
            .into_iter()
            .map(|(k, p)| {
                let back = Page::parse(&p.write()).unwrap();
                assert_eq!((&back.above, &back.entries), (&p.above, &p.entries));
                (k, back)
            })
            .collect();
        let index = Pages(pages.iter().map(|(k, _)| (k.clone(), Link::default())).collect());
        let mut asked: BTreeSet<&str> = words.iter().map(String::as_str).collect();
        for w in &words {
            asked.extend(w.char_indices().skip(1).map(|(i, _)| &w[..i]));
        }
        asked.insert("zzz");
        asked.insert("hauptx");
<<<<<<< HEAD
=======
        // (words that aren't there, some between two pages)
        let others: Vec<String> = words.iter().flat_map(|w| [format!("{w}a"), format!("{w}z")]).collect();
        asked.extend(others.iter().map(String::as_str));
>>>>>>> t3/search-small-tables
        let (mut by_nodes, mut large, mut cells) = (0, 0, 0);
        for word in asked {
            for prefix in [false, true] {
                let fits = |w: &str| w == word || prefix && w.starts_with(word);
                let mut want: Vec<u32> =
                    pairs.iter().filter(|p| fits(&words[p.0 as usize])).map(|p| p.1).collect();
                want.sort_unstable();
                want.dedup();
                let (i, more) = index.of_word(word).unwrap();
                let mut found = pages[i].1.branch(word, prefix);
                let is_large = prefix && found.is_large(word);
                for (_, page) in pages[i + 1..].iter().take(if prefix && !is_large { more } else { 0 }) {
                    found.go_on(page.branch(word, prefix));
                }
                // a part's places are where it says
                for e in &found.below {
                    for p in &b.blocks[block_at[&e.link.at]] {
                        let (lon, lat) = place_at(*p);
                        let km = e.distance(dec_coord(lon), dec_coord(lat));
                        assert!(km.is_none_or(|km| km == 0.0), "{word:?} {km:?}");
                        cells += km.is_some() as usize;
                    }
                }
                // the nodes say the same as the pages, with all of them loaded
                let load =
                    |e: &Entry| Ok::<_, ()>(Some(Rc::new(tree::below(e, &below_of[&e.link.at]).unwrap())));
                if let Some(b) = Branch::from_nodes(Rc::new(root.clone()), word, prefix, load).unwrap() {
                    assert_eq!(b, found, "{word:?} {prefix}");
                    by_nodes += 1;
                }
                let of = |entries: &[Entry]| -> BTreeSet<u32> {
                    let places = entries.iter().flat_map(|e| &b.blocks[block_at[&e.link.at]]).copied();
                    // (as the reader does: by the place's own words)
                    places.filter(|p| want.binary_search(p).is_ok()).collect()
                };
                let mut all = of(&found.chain);
                // the best known ones are in the nodes
                let own_node = found.chain.last().is_some_and(|e| e.key == word);
                if prefix && own_node {
                    let best: Vec<u32> = want.iter().copied().take(64).collect();
                    // (a place may have two words that start alike: fewer places than pairs)
                    assert!(best[..best.len().min(20)].iter().all(|p| all.contains(p)), "{word}");
                }
                all.extend(of(&found.below));
                if found.complete {
                    assert_eq!(all, want.iter().copied().collect(), "{word:?} {prefix}");
                } else {
                    // some words have too many places for the second shape, some prefixes too much below
                    assert!(shape.word == 300 || is_large);
                }
                large += is_large as usize;
                if let Some(n) = found.pairs {
                    let all = pairs.iter().filter(|p| fits(&words[p.0 as usize])).count();
                    assert_eq!(n as usize, all, "{word:?} {prefix}");
                }
                if own_node && !is_large {
                    assert_eq!(
                        found.bytes,
                        found.below.iter().map(|e| e.link.len as u64).sum::<u64>(),
                        "{word:?}"
                    );
                }
            }
        }
        // (one-letter words' own blocks aren't in the root's list, but in the node's)
        assert!(by_nodes > 500 && large > 0 && (part > 100 || cells > 1000), "{by_nodes} {large} {cells}");
    }
}

#[test]
fn a_node_isnt_below_itself() {
    let node = |key: &str, at, len| Entry {
        key: key.into(),
        kind: tree::Kind::Node { pairs: 1, exact: 1, bytes: 0, small: false },
<<<<<<< HEAD
        link: Link { at, len, crc: 0 },
=======
        link: Link { at, len },
>>>>>>> t3/search-small-tables
    };
    let list = |key: &str, len: u32| {
        let mut out = Vec::new();
        tree::write_entries(&mut out, &[node(key, 100 - len as u64, len)], 100);
        tree::below(&node("h", 100, 10), &out)
    };
    assert_eq!(list("a", 10).unwrap()[0].key, "ha");
    assert_eq!(list("", 10), None);
    // "ha" where "h" is
    assert_eq!(list("a", 0), None);
}
